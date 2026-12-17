import { MongoClient, ServerApiVersion, type Db } from 'mongodb';
import { config } from '../config.ts';

let client: MongoClient | null = null;
let db: Db | null = null;
let connectPromise: Promise<Db> | null = null;

export type MongoConnectionState = 'connected' | 'not_configured' | 'disconnected';

let connectionState: MongoConnectionState = 'disconnected';
let lastSanitizedError: string | null = null;

export function sanitizeMongoError(error: unknown): string {
  let raw = '';
  if (error instanceof Error) {
    raw = error.message?.trim() || '';
    if (!raw && 'errors' in error && Array.isArray((error as { errors?: unknown[] }).errors)) {
      const sub = (error as { errors: unknown[] }).errors
        .map((e) => (e instanceof Error ? e.message || e.name : String(e)))
        .filter(Boolean)
        .slice(0, 2)
        .join('; ');
      raw = sub;
    }
    if (!raw && 'cause' in error && error.cause instanceof Error) {
      raw = error.cause.message || error.cause.name;
    }
    if (!raw) {
      raw = error.name || 'MongoDB connection failed';
    }
  } else if (typeof error === 'string' && error.trim()) {
    raw = error.trim();
  } else {
    raw = 'Unknown MongoDB connection error';
  }
  // Redact full MongoDB connection strings and embedded credentials before logging or rethrowing
  return raw
    .replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_MONGODB_URI]')
    .replace(/([a-zA-Z0-9._%+-]+):([^@\s]+)@/g, '***:***@');
}

function isNodeVersionAtLeast(majorMin: number, minorMin: number): boolean {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  return major > majorMin || (major === majorMin && minor >= minorMin);
}

function getUriScheme(uri: string): 'mongodb+srv:' | 'mongodb:' | 'invalid' {
  if (/^mongodb\+srv:\/\//i.test(uri)) return 'mongodb+srv:';
  if (/^mongodb:\/\//i.test(uri)) return 'mongodb:';
  return 'invalid';
}

function logSafeConnectionDiagnostics(error: unknown, uri: string): void {
  const errObj = error as {
    name?: string;
    code?: string | number;
    library?: string;
    reason?: unknown;
  };

  const serverErrors: string[] = [];
  if (
    errObj?.reason &&
    typeof errObj.reason === 'object' &&
    'servers' in errObj.reason &&
    (errObj.reason as { servers?: unknown }).servers instanceof Map
  ) {
    const serversMap = (errObj.reason as { servers: Map<string, { error?: unknown }> }).servers;
    for (const [, desc] of serversMap.entries()) {
      if (desc?.error) {
        serverErrors.push(sanitizeMongoError(desc.error));
      }
    }
  }

  const diagnostics: Record<string, unknown> = {
    node: process.version,
    nodeMeetsDriverRequirement: isNodeVersionAtLeast(20, 19),
    openssl: process.versions.openssl,
    platform: process.platform,
    uriScheme: getUriScheme(uri),
    database: config.databaseName,
    errorName: errObj?.name || 'Error',
    ...(errObj?.code !== undefined ? { errorCode: String(errObj.code) } : {}),
    ...(typeof errObj?.library === 'string'
      ? { tlsLibrary: sanitizeMongoError(errObj.library) }
      : {}),
    ...(typeof errObj?.reason === 'string'
      ? { tlsReason: sanitizeMongoError(errObj.reason) }
      : {}),
    ...(serverErrors.length > 0 ? { serverErrorCount: serverErrors.length, serverErrors: [...new Set(serverErrors)].slice(0, 3) } : {}),
    message: sanitizeMongoError(error),
  };

  console.warn('[MongoDB Diagnostics]', JSON.stringify(diagnostics));
}

function normalizeMongoUri(rawUri: string | undefined): string {
  if (!rawUri) return '';
  let cleaned = rawUri.trim();
  cleaned = cleaned.replace(/^MONGODB_URI\s*=\s*/i, '').trim();
  cleaned = cleaned.replace(/^['"]|['"]$/g, '').trim();
  return cleaned;
}

export async function connectToMongodb(): Promise<Db> {
  if (db && client && connectionState === 'connected') {
    return db;
  }
  if (connectPromise) {
    return connectPromise;
  }

  const uri = normalizeMongoUri(config.mongodbUri || process.env.MONGODB_URI);
  if (!uri) {
    connectionState = 'not_configured';
    lastSanitizedError = 'MONGODB_URI is missing from environment variables.';
    throw new Error(lastSanitizedError);
  }

  connectPromise = (async () => {
    let nextClient: MongoClient | null = null;

    try {
      nextClient = new MongoClient(uri, {
        serverSelectionTimeoutMS: 12000,
        connectTimeoutMS: 12000,
        serverApi: {
          version: ServerApiVersion.v1,
          strict: false,
          deprecationErrors: false,
        },
      });
      await nextClient.connect();
      await nextClient.db('admin').command({ ping: 1 });

      client = nextClient;
      db = nextClient.db(config.databaseName);
      connectionState = 'connected';
      lastSanitizedError = null;

      console.log(`MongoDB connected successfully to database "${config.databaseName}".`);
      return db;
    } catch (error) {
      connectionState = 'disconnected';
      if (nextClient) {
        await nextClient.close().catch(() => {});
      }
      logSafeConnectionDiagnostics(error, uri);
      const safeMessage = sanitizeMongoError(error);
      lastSanitizedError = safeMessage;
      throw new Error(safeMessage);
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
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

export function getLastMongoError(): string | null {
  return lastSanitizedError;
}

export async function pingMongo(): Promise<boolean> {
  if (!client || !db) {
    return false;
  }
  try {
    await client.db('admin').command({ ping: 1 });
    connectionState = 'connected';
    lastSanitizedError = null;
    return true;
  } catch (error) {
    connectionState = 'disconnected';
    lastSanitizedError = sanitizeMongoError(error);
    return false;
  }
}

export async function closeMongodbConnection(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
  connectionState = normalizeMongoUri(config.mongodbUri || process.env.MONGODB_URI)
    ? 'disconnected'
    : 'not_configured';
}
