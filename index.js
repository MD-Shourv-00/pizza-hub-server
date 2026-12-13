import express, { application } from "express";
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

//orderCreat api
app.post("/orderItems", async (req, res) => {
  const orderData = req.body;

  const result = await orders.insertOne(orderData);

  res.send(result);
});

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

//update order status
app.patch("/orderItemsNewStatus", async (req, res) => {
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
});

//payment collection
app.post("/payment/checkout-verify", async (req, res) => {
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
  } = await stripe.checkout.sessions.retrieve(session_id, {
    expand: ["line_items", "payment_intent"],
  });

  if (status === "complete" && payment_status === "paid") {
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
    const query = { _id: new ObjectId(metadata.vendorId) };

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
});

// get subscription field for vendor
app.get("/vendor/sub-and-block", async (req, res) => {
  const { vendorId } = req.query;

  const result = await users.findOne(
    { _id: new ObjectId(vendorId) },
    { projection: { subscription: 1, isBlocked: 1 } },
  );

  res.send(result);
});

/*========= api for vendor ========*/

app.post("/menuItems", async (req, res) => {
  const data = await req.body;
  const result = await menuItems.insertOne(data);
  res.send(result);
});

// get menuItems for all.
app.get("/menuItems", async (req, res) => {
  const { status, query, vendorId } = req.query;

  const filter = {};

  if(vendorId){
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
});

app.get("/count-my-menuItems", async (req, res) => {
  const { vendorId } = req.query;

  console.log(vendorId);

  const result = await menuItems.countDocuments({
    vendorId,
  });

  res.send(result);
});

// patch for menu item available or not
app.patch("/menuItems", async (req, res) => {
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
app.delete("/menuItems", async (req, res) => {
  const { id, vendorEmail } = req.query;

  const query = {
    _id: new ObjectId(id),
    vendorEmail,
  };
  const result = await menuItems.deleteOne(query);

  res.send(result);
});

// patch for update some value of menu Item by vendor
app.patch("/updateMenuItems", async (req, res) => {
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
});

/*========== api for admin ==========*/
app.patch("/menuItemsUpdateStatus", async (req, res) => {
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
});

// get all user of pizza-hub
app.get("/all-user", async (req, res) => {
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

//update users field
app.patch("/update-user", async (req, res) => {
  const { id } = req.query;
  const { updatedField } = req.body;

  const result = await users.updateOne(
    { _id: new ObjectId(id) },
    { $set: updatedField },
  );

  res.send(result);
});

// delete account
app.delete("/delete-user", async (req, res) => {
  const { id } = req.query;

  const result = await users.deleteOne({
    _id: new ObjectId(id),
  });

  res.send(result);
});

/*========== api for customer ==========*/
app.get("/orderItems", async (req, res) => {
  const { status, customerId } = req.query;

  const filter = {};

  if (customerId) {
    filter._id = new ObjectId(customerId);
  }
  if (status !== "all") {
    filter.status = status;
  }

  const result = await orders.find(filter).toArray();
  res.send(result);
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});
