import { MongoClient, type Db } from 'mongodb';
import { config } from '../config.ts';

let client: MongoClient | null = null;
let db: Db | null = null;

export type MongoConnectionState = 'connected' | 'not_configured' | 'disconnected';

let connectionState: MongoConnectionState = 'disconnected';

function sanitizeMongoError(error: unknown): string {
  const raw = error instanceof Error ? error.message : 'Unknown MongoDB connection error';
  // Redact any embedded URI credentials (user:pass@host) before logging
  return raw.replace(/mongodb(\+srv)?:\/\/[^@\s]+@/gi, 'mongodb$1://***:***@');
}

export async function connectToMongodb(): Promise<Db> {
  if (db && client) {
    return db;
  }

  const uri = config.mongodbUri?.trim();
  if (!uri) {
    connectionState = 'not_configured';
    throw new Error('MONGODB_URI is missing from environment variables.');
  }

  const nextClient = new MongoClient(uri, {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
  });

  try {
    await nextClient.connect();
    await nextClient.db('admin').command({ ping: 1 });

    client = nextClient;
    db = nextClient.db(config.databaseName);
    connectionState = 'connected';

    console.log(`MongoDB connected successfully to database "${config.databaseName}".`);
    return db;
  } catch (error) {
    connectionState = 'disconnected';
    await nextClient.close().catch(() => {});
    console.error(`MongoDB connection failed: ${sanitizeMongoError(error)}`);
    throw error;
  }
}

export function getDatabase(): Db {
  if (!db) {
    throw new Error('MongoDB is not connected. Call connectToMongodb() first.');
  }
  return db;
}

export function getMongoConnectionState(): MongoConnectionState {
  return connectionState;
}

export async function pingMongo(): Promise<boolean> {
  if (!client || !db) {
    return false;
  }
  try {
    await client.db('admin').command({ ping: 1 });
    connectionState = 'connected';
    return true;
  } catch {
    connectionState = 'disconnected';
    return false;
  }
}

export async function closeMongodbConnection(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
  connectionState = config.mongodbUri?.trim() ? 'disconnected' : 'not_configured';
}
