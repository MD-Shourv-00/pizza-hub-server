import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import Stripe from "stripe";

const app = express();
const port = process.env.PORT || 5000;

//stripe
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

//middleware
app.use(express.json());
app.use(cors());

const client = new MongoClient(
  process.env.MONGODB_CONNECTION_URI,
);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const connectedClient = await connectToMongoDB();
const db = connectedClient.db("pizza-hub");
const menuItems = db.collection("menuItems");
const orders = db.collection("orders");
const users = db.collection("user");
const payment = db.collection("payment");
const session = db.collection("session");

// authenticate the request -> returns { user } or { error }
async function authenticate(req) {
  const authToken = req.headers.authorization;

  if (!authToken || !authToken.startsWith("Bearer ")) {
    return { error: "Unauthorized: Token missing" };
  }

  const token = authToken.split(" ")[1];
  if (!token) {
    return { error: "Unauthorized: Token missing" };
  }

  const authSession = await session.findOne({ token });
  if (!authSession) {
    return { error: "Invalid or expired session" };
  }

  const user = await users.findOne({
    _id: new ObjectId(authSession.userId),
  });
  if (!user) {
    return { error: "Invalid or expired session" };
  }

  return { user };
}

// any logged in user
const verifyToken = async (req, res, next) => {
  try {
    const { user, error } = await authenticate(req);

    if (error) {
      return res
        .status(401)
        .send({ success: false, message: error });
    }

    req.user = user;
    next();
  } catch (error) {
    return res.status(401).send({
      success: false,
      message: "Session verification failed",
    });
  }
};

// role based guard -> verifyRole("admin") or verifyRole("vendor", "admin")
const verifyRole =
  (...allowedRoles) =>
  async (req, res, next) => {
    try {
      let user = req.user;

      // no user yet -> verify the token first
      if (!user) {
        const result = await authenticate(req);

        if (result.error) {
          return res.status(401).send({
            success: false,
            message: result.error,
          });
        }

        user = result.user;
        req.user = user;
      }

      if (!allowedRoles.includes(user.role)) {
        return res.status(403).send({
          success: false,
          message: `Forbidden: ${allowedRoles.join(" or ")} role required`,
        });
      }

      next();
    } catch (error) {
      return res.status(401).send({
        success: false,
        message: "Session verification failed",
      });
    }
  };

const verifyAdmin = verifyRole("admin");
const verifyVendor = verifyRole("vendor");
const verifyCustomer = verifyRole("customer");

app.get("/", (req, res) => {
  res.send("welcome to pizza hub server......");
});

/*========= common api ============*/
app.get("/menuItems/:id", async (req, res) => {
  const id = req.params.id;

  const result = await menuItems.findOne({
    _id: new ObjectId(id),
  });
  res.send(result);
});

//orderCreat api (only customer can order)
app.post(
  "/orderItems",
  verifyCustomer,
  async (req, res) => {
    const orderData = req.body;

    const result = await orders.insertOne(orderData);

    res.send(result);
  },
);

// all menu item api
app.get("/all-menuItems", async (req, res) => {
  const { selectedCategory, limit } = req.query;

  const limitNum = Number(limit);
  const filter = {};

  if (selectedCategory !== "null") {
    filter.category = selectedCategory;
  }

  // only approved and active data show
  filter.status = "approved";
  filter.active = true;

  const result = await menuItems
    .find(filter)
    .limit(limitNum)
    .toArray();

  res.send(result);
});

//update order status (customer cancel / vendor accept-reject)
app.patch(
  "/orderItemsNewStatus",
  verifyRole("customer", "vendor"),
  async (req, res) => {
    const { orderId } = req.query;
    const updatedOrder = req.body;

    const result = await orders.updateOne(
      { _id: new ObjectId(orderId) },
      {
        $set: {
          status: updatedOrder.newStatus,
        },
      },
    );

    res.send(result);
  },
);

//payment collection (vendor buys premium)
app.post(
  "/payment/checkout-verify",
  verifyVendor,
  async (req, res) => {
    const { session_id } = req.body;

    if (!session_id) {
      res.send({
        status: "sorry!",
        message: "You have no session Id",
      });
      return;
    }

    const {
      status,
      customer_details,
      customer_email,
      payment_status,
      metadata,
      payment_intent,
    } = await stripe.checkout.sessions.retrieve(
      session_id,
      {
        expand: ["line_items", "payment_intent"],
      },
    );

    if (
      status === "complete" &&
      payment_status === "paid"
    ) {
      const checkPaymentCollection = await payment.findOne({
        session_id,
      });
      if (checkPaymentCollection) {
        res.send({ message: "You are a premium persion" });
        return;
      }

      const paymentData = {
        session_id,
        status,
        customer_details,
        vendorEmail: customer_email,
        payment_status,
        vendorId: metadata.vendorId,
        payment_intent,
      };

      const result = await payment.insertOne(paymentData);

      // update vendor subscription field
      const query = {
        _id: new ObjectId(metadata.vendorId),
      };

      const updatedField = {
        $set: {
          subscription: "premium",
        },
      };

      const updatedResult = await users.updateOne(
        query,
        updatedField,
      );

      res.send({ success: true, result, updatedResult });
      return;
    }

    res.send({
      success: false,
      message: "Payment varification failed",
    });
  },
);

// get subscription field for vendor
// any logged in user can read their own subscription / isBlocked status,
// admins can read anyone's (the proxy needs this to block every role)
app.get(
  "/vendor/sub-and-block",
  verifyToken,
  async (req, res) => {
    const { vendorId } = req.query;

    if (!vendorId) {
      return res
        .status(400)
        .send({
          success: false,
          message: "vendorId is required",
        });
    }

    if (
      req.user.role !== "admin" &&
      String(req.user._id) !== String(vendorId)
    ) {
      return res.status(403).send({
        success: false,
        message:
          "Forbidden: you can only view your own subscription status",
      });
    }

    const result = await users.findOne(
      { _id: new ObjectId(vendorId) },
      { projection: { subscription: 1, isBlocked: 1 } },
    );

    res.send(result);
  },
);

/*========= api for vendor ========*/

app.post("/menuItems", verifyVendor, async (req, res) => {
  const data = await req.body;
  const result = await menuItems.insertOne(data);
  res.send(result);
});

// get menuItems for vendor and admin both.
app.get(
  "/menuItems",
  verifyRole("vendor", "admin"),
  async (req, res) => {
    const { status, query, vendorId } = req.query;

    const filter = {};

    if (vendorId !== "undefiend") {
      filter.vendorId = vendorId;
    }

    if (query) {
      filter.itemName = {
        $regex: query,
        $options: "i",
      };
    }
    if (status !== "all") {
      if (status === "inactive") {
        filter.active = false;
      } else {
        filter.status = status;
        filter.active = true;
      }
    }
    const result = await menuItems.find(filter).toArray();
    res.send(result);
  },
);

app.get(
  "/count-my-menuItems",
  verifyVendor,
  async (req, res) => {
    const { vendorId } = req.query;

    console.log(vendorId);

    const result = await menuItems.countDocuments({
      vendorId,
    });

    res.send(result);
  },
);

// patch for menu item available or not
app.patch("/menuItems", verifyVendor, async (req, res) => {
  const { id, isActive } = req.body;

  const query = {
    _id: new ObjectId(id),
  };

  const updatedData = {
    $set: {
      active: isActive,
    },
  };
  const result = await menuItems.updateOne(
    query,
    updatedData,
    { upsert: true },
  );

  res.send(result);
});

// delete menu Item (access: vendor + admin)
app.delete(
  "/menuItems",
  verifyRole("vendor", "admin"),
  async (req, res) => {
    const { id, vendorEmail } = req.query;

    const query = {
      _id: new ObjectId(id),
      vendorEmail,
    };
    const result = await menuItems.deleteOne(query);

    res.send(result);
  },
);

// patch for update some value of menu Item by vendor
app.patch(
  "/updateMenuItems",
  verifyVendor,
  async (req, res) => {
    const { id } = req.query;
    const updatedData = req.body;

    const query = {
      _id: new ObjectId(id),
    };

    const result = await menuItems.updateOne(query, {
      $set: {
        ...updatedData,
      },
    });

    res.send(result);
  },
);

// overview data for vendor dashboard
app.get(
  "/vendor-overview",
  verifyVendor,
  async (req, res) => {
    const { vendorId } = req.query;

    if (!vendorId || !ObjectId.isValid(vendorId)) {
      res.send({ message: "vendorId is required" });
      return;
    }

    // vendor subscription (free / premium)
    const vendor = await users.findOne(
      { _id: new ObjectId(vendorId) },
      { projection: { subscription: 1 } },
    );

    // menu item counts
    const totalItems = await menuItems.countDocuments({
      vendorId,
    });
    const activeItems = await menuItems.countDocuments({
      vendorId,
      active: true,
    });

    // order counts
    const pendingOrders = await orders.countDocuments({
      vendorId,
      status: "pending",
    });
    const acceptedOrders = await orders.countDocuments({
      vendorId,
      status: "accepted",
    });

    // today's pending + accepted orders (need attention), newest first
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const todayOrders = await orders
      .find({
        vendorId,
        status: { $in: ["pending", "accepted"] },
        createdAt: { $gte: startOfToday },
      })
      .sort({ createdAt: -1 })
      .limit(10)
      .toArray();

    res.send({
      subscription: vendor?.subscription || "free",
      stats: {
        totalItems,
        activeItems,
        pendingOrders,
        acceptedOrders,
      },
      todayOrders,
    });
  },
);

/*========== api for admin ==========*/
app.patch(
  "/menuItemsUpdateStatus",
  verifyAdmin,
  async (req, res) => {
    const { nextStatus } = req.body;

    const query = {
      _id: new ObjectId(req.query.id),
    };

    const updatedData = {
      $set: {
        status: nextStatus,
      },
    };
    const result = await menuItems.updateOne(
      query,
      updatedData,
      { upsert: true },
    );

    res.send(result);
  },
);

// get all user of pizza-hub
app.get("/all-user", verifyAdmin, async (req, res) => {
  const { role, q } = req.query;

  const filter = {};

  if (role) {
    filter.role = role;
  }
  if (q) {
    filter.$or = [
      {
        name: { $regex: q, $options: "i" },
      },
      {
        email: { $regex: q, $options: "i" },
      },
    ];
  }
  const result = await users.find(filter).toArray();
  res.send(result);
});

// map a mongo payment doc to the transaction shape used by admin dashboard
function mapTransaction(doc) {
  const intent = doc.payment_intent || {};
  const presentment = intent.presentment_details;

  // prefer bdt presentment amount, fallback to original stripe amount
  const amountMinor =
    presentment?.presentment_amount ?? intent.amount ?? 0;
  const currency = (
    presentment?.presentment_currency ??
    intent.currency ??
    "usd"
  ).toUpperCase();

  // stripe checkout payment_status -> dashboard PaymentStatus
  let status = "pending";
  if (doc.payment_status === "paid") {
    status = "paid";
  } else if (doc.payment_status === "refunded") {
    status = "refunded";
  } else if (intent.status === "canceled") {
    status = "failed";
  }

  return {
    _id: String(doc._id),
    vendorId: doc.vendorId,
    vendorName: doc.customer_details?.name,
    vendorEmail:
      doc.vendorEmail || doc.customer_details?.email,
    plan: doc.plan || "pro",
    amount: amountMinor / 100,
    currency,
    stripeSessionId: doc.session_id,
    status,
    createdAt: intent.created
      ? new Date(intent.created * 1000).toISOString()
      : new Date(doc._id.getTimestamp()).toISOString(),
  };
}

// get all transactions (payment records) for admin dashboard
app.get(
  "/all-transactions",
  verifyAdmin,
  async (req, res) => {
    const { status, plan, from, to } = req.query;

    const filter = {};

    if (status && status !== "all") {
      if (status === "paid") {
        filter.payment_status = "paid";
      } else if (status === "refunded") {
        filter.payment_status = "refunded";
      } else if (status === "failed") {
        filter["payment_intent.status"] = "canceled";
      } else {
        // pending = anything not paid yet
        filter.payment_status = { $ne: "paid" };
      }
    }

    if (plan && plan !== "all") {
      if (plan === "pro") {
        // old payment docs have no plan field, they are pro by default
        filter.$or = [
          { plan: "pro" },
          { plan: { $exists: false } },
        ];
      } else {
        filter.plan = plan;
      }
    }

    if (from || to) {
      const range = {};
      if (from)
        range.$gte = Math.floor(
          new Date(from).setUTCHours(0, 0, 0, 0) / 1000,
        );
      if (to)
        range.$lte = Math.floor(
          new Date(to).setUTCHours(23, 59, 59, 999) / 1000,
        );
      filter["payment_intent.created"] = range;
    }

    const result = await payment.find(filter).toArray();
    const transactions = result.map(mapTransaction);

    // total paid revenue of whole platform (filters ignored)
    const paidDocs = await payment
      .find({ payment_status: "paid" })
      .toArray();
    const totalRevenue = paidDocs.reduce(
      (sum, doc) => sum + mapTransaction(doc).amount,
      0,
    );

    res.send({ transactions, totalRevenue });
  },
);

// overview data for admin dashboard (stats + recent transactions)
app.get(
  "/admin-overview",
  verifyAdmin,
  async (req, res) => {
    // count users
    const totalUsers = await users.countDocuments();
    const totalVendors = await users.countDocuments({
      role: "vendor",
    });
    const totalCustomers = await users.countDocuments({
      role: "customer",
    });

    // count menu items
    const totalMenuItems = await menuItems.countDocuments();
    const pendingMenuItems = await menuItems.countDocuments(
      {
        status: "pending",
      },
    );

    // count payments
    const totalTransactions =
      await payment.countDocuments();

    // last 5 transactions (newest first)
    const recentDocs = await payment
      .find()
      .sort({ _id: -1 })
      .limit(5)
      .toArray();
    const recentTransactions =
      recentDocs.map(mapTransaction);

    res.send({
      stats: {
        users: totalUsers,
        vendors: totalVendors,
        customers: totalCustomers,
        menuItems: totalMenuItems,
        pendingItems: pendingMenuItems,
        transactions: totalTransactions,
      },
      recentTransactions,
    });
  },
);

//update users field (admin only)
app.patch("/update-user", verifyAdmin, async (req, res) => {
  const { id } = req.query;
  const { updatedField } = req.body;

  const result = await users.updateOne(
    { _id: new ObjectId(id) },
    { $set: updatedField },
  );

  res.send(result);
});

// delete account (admin only)
app.delete(
  "/delete-user",
  verifyAdmin,
  async (req, res) => {
    const { id } = req.query;

    const result = await users.deleteOne({
      _id: new ObjectId(id),
    });

    res.send(result);
  },
);

/*========== api for customer ==========*/
app.get(
  "/orderItems",
  verifyRole("customer", "vendor"),
  async (req, res) => {
    const { status, id, customerId } = req.query;

    const filter = {};

    // customers fetch their own orders, vendors fetch orders placed on their menu
    if (customerId) {
      filter.customerId = customerId;
    } else if (id) {
      filter.vendorId = id;
    }
    if (status !== "all") {
      filter.status = status;
    }

    const result = await orders.find(filter).toArray();
    res.send(result);
  },
);

// overview data for customer dashboard
app.get(
  "/customer-overview",
  verifyCustomer,
  async (req, res) => {
    const { customerId } = req.query;

    if (!customerId) {
      res.send({ message: "customerId is required" });
      return;
    }

    // order counts
    const total = await orders.countDocuments({
      customerId,
    });
    const pending = await orders.countDocuments({
      customerId,
      status: "pending",
    });
    const accepted = await orders.countDocuments({
      customerId,
      status: "accepted",
    });
    const rejected = await orders.countDocuments({
      customerId,
      status: "rejected",
    });

    // latest order (newest first)
    const latest = await orders
      .find({ customerId })
      .sort({ createdAt: -1 })
      .limit(1)
      .toArray();

    res.send({
      stats: { total, pending, accepted, rejected },
      latestOrder: latest[0] || null,
    });
  },
);

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});


export default app;