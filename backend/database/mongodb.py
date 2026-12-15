
from pymongo import MongoClient
from pymongo.errors import ConnectionFailure

from config import Config


client = None
db = None


def connect_to_mongodb():
    global client, db

    if not Config.MONGODB_URI:
        raise ValueError("MONGODB_URI is missing from the .env file.")

    try:
        client = MongoClient(
            Config.MONGODB_URI,
            serverSelectionTimeoutMS=5000
        )

        # Verify the Atlas connection
        client.admin.command("ping")

        db = client[Config.DATABASE_NAME]

        print("MongoDB Atlas connected successfully!")

        return db

    except ConnectionFailure as error:
        print(f"MongoDB connection failed: {error}")
        raise


def get_database():
    if db is None:
        raise RuntimeError("MongoDB is not connected. Connect first.")

    return db


def close_mongodb_connection():
    global client, db

    if client is not None:
        client.close()
        client = None
        db = None
