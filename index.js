import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient } from "mongodb";

const app = express();
const port = process.env.PORT || 5000;

//stripe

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

app.get("/", (req, res) => {
  res.send("welcome to pizza hub server......");
});

/*========= api for vendor ========*/

app.post("/menuItems", async (req, res) => {
  const data = await req.body;
  const result = await menuItems.insertOne(data);
  res.send(result);
});

app.get("/menuItems", async (req, res) => {
const {status, query} = req.query;

  const filter = {};

  if (query) {
    filter.itemName = {
      $regex: query,
      $options: "i",
    };
  }

  if(status){
    filter.status = status;
  }
  const result = await menuItems.find(filter).toArray();
  res.send(result);
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});
