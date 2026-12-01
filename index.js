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

app.get("/", (req, res) => {
  res.send("welcome to pizza hub server......")
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});
