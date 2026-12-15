import { getDatabase, getMongoConnectionState } from '../database/mongodb.ts';
import type {
  ChatMessage,
  DocumentChunk,
  ResearchDocument,
  ResearchSession,
} from '../shared/types.ts';

export interface StoredUserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
}

// In-memory mirror used automatically when MongoDB TCP is unreachable (e.g., preview sandbox)
const memoryUsers = new Map<string, StoredUserRecord>();
const memoryDocuments = new Map<string, ResearchDocument>();
const memoryChunks = new Map<string, DocumentChunk>();
const memorySessions = new Map<string, ResearchSession>();

let indexesInitialized = false;

function getActiveMongoDb() {
  if (getMongoConnectionState() !== 'connected') {
    return null;
  }
  try {
    const db = getDatabase();
    if (!indexesInitialized) {
      indexesInitialized = true;
      void db
        .collection('users')
        .createIndex({ email: 1 }, { unique: true })
        .catch(() => {});
      void db
        .collection('documents')
        .createIndex({ userId: 1, createdAt: -1 })
        .catch(() => {});
      void db
        .collection('chunks')
        .createIndex({ userId: 1, documentId: 1 })
        .catch(() => {});
      void db
        .collection('sessions')
        .createIndex({ userId: 1, updatedAt: -1 })
        .catch(() => {});
    }
    return db;
  } catch {
    return null;
  }
}

export function getActiveStorageBackend(): 'mongodb' | 'memory-fallback' {
  return getActiveMongoDb() ? 'mongodb' : 'memory-fallback';
}

// --- Users ---

export async function findUserByEmail(email: string): Promise<StoredUserRecord | null> {
  const normalized = email.trim().toLowerCase();
  const db = getActiveMongoDb();
  if (db) {
    const doc = await db.collection<StoredUserRecord>('users').findOne({ email: normalized });
    return doc ? { ...doc } : null;
  }
  for (const u of memoryUsers.values()) {
    if (u.email === normalized) return u;
  }
  return null;
}

export async function createUser(record: StoredUserRecord): Promise<StoredUserRecord> {
  const normalizedRecord: StoredUserRecord = {
    ...record,
    email: record.email.trim().toLowerCase(),
  };
  const db = getActiveMongoDb();
  if (db) {
    await db.collection<StoredUserRecord>('users').insertOne(normalizedRecord);
    return normalizedRecord;
  }
  memoryUsers.set(normalizedRecord.id, normalizedRecord);
  return normalizedRecord;
}

// --- Documents ---

export async function listDocuments(userId: string): Promise<ResearchDocument[]> {
  const db = getActiveMongoDb();
  if (db) {
    return db
      .collection<ResearchDocument>('documents')
      .find({ userId })
      .sort({ createdAt: -1 })
      .toArray();
  }
  return Array.from(memoryDocuments.values())
    .filter((d) => d.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getDocumentById(
  userId: string,
  documentId: string
): Promise<ResearchDocument | null> {
  const db = getActiveMongoDb();
  if (db) {
    return db.collection<ResearchDocument>('documents').findOne({ userId, id: documentId });
  }
  const doc = memoryDocuments.get(documentId);
  return doc && doc.userId === userId ? doc : null;
}

export async function saveDocumentWithChunks(
  doc: ResearchDocument,
  chunks: DocumentChunk[]
): Promise<void> {
  const db = getActiveMongoDb();
  if (db) {
    await db.collection<ResearchDocument>('documents').insertOne(doc);
    if (chunks.length > 0) {
      await db.collection<DocumentChunk>('chunks').insertMany(chunks);
    }
    return;
  }
  memoryDocuments.set(doc.id, doc);
  for (const chunk of chunks) {
    memoryChunks.set(chunk.id, chunk);
  }
}

export async function deleteDocumentAndChunks(
  userId: string,
  documentId: string
): Promise<boolean> {
  const db = getActiveMongoDb();
  if (db) {
    const result = await db
      .collection<ResearchDocument>('documents')
      .deleteOne({ userId, id: documentId });
    await db.collection<DocumentChunk>('chunks').deleteMany({ userId, documentId });
    return result.deletedCount > 0;
  }
  const existing = memoryDocuments.get(documentId);
  if (!existing || existing.userId !== userId) return false;
  memoryDocuments.delete(documentId);
  for (const [key, chunk] of memoryChunks.entries()) {
    if (chunk.userId === userId && chunk.documentId === documentId) {
      memoryChunks.delete(key);
    }
  }
  return true;
}

// --- Chunks & Atlas Vector Search ---

export async function getChunksForUser(
  userId: string,
  documentIds?: string[]
): Promise<DocumentChunk[]> {
  const filterIds =
    Array.isArray(documentIds) && documentIds.length > 0
      ? documentIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
      : null;

  const db = getActiveMongoDb();
  if (db) {
    const filter: Record<string, unknown> = { userId };
    if (filterIds) {
      filter.documentId = { $in: filterIds };
    }
    return db.collection<DocumentChunk>('chunks').find(filter).toArray();
  }

  return Array.from(memoryChunks.values()).filter(
    (c) => c.userId === userId && (!filterIds || filterIds.includes(c.documentId))
  );
}

export async function tryAtlasVectorSearch(params: {
  userId: string;
  queryEmbedding: number[];
  documentIds?: string[];
  limit: number;
}): Promise<Array<DocumentChunk & { vectorScore: number }> | null> {
  const indexName = process.env.MONGODB_VECTOR_INDEX?.trim();
  const db = getActiveMongoDb();
  if (!db || !indexName || params.queryEmbedding.length === 0) {
    return null;
  }

  const filter: Record<string, unknown> = { userId: params.userId };
  if (params.documentIds && params.documentIds.length > 0) {
    filter.documentId = { $in: params.documentIds };
  }

  try {
    const pipeline = [
      {
        $vectorSearch: {
          index: indexName,
          path: 'embedding',
          queryVector: params.queryEmbedding,
          numCandidates: Math.max(params.limit * 10, 50),
          limit: params.limit,
          filter,
        },
      },
      {
        $addFields: {
          vectorScore: { $meta: 'vectorSearchScore' },
        },
      },
    ];

    const results = await db
      .collection<DocumentChunk>('chunks')
      .aggregate<DocumentChunk & { vectorScore: number }>(pipeline)
      .toArray();
    return results;
  } catch {
    // Atlas vector index may not exist yet; gracefully fall back to in-app hybrid retrieval
    return null;
  }
}

// --- Sessions ---

export async function listSessions(userId: string): Promise<ResearchSession[]> {
  const db = getActiveMongoDb();
  if (db) {
    return db
      .collection<ResearchSession>('sessions')
      .find({ userId })
      .sort({ updatedAt: -1 })
      .toArray();
  }
  return Array.from(memorySessions.values())
    .filter((s) => s.userId === userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getSessionById(
  userId: string,
  sessionId: string
): Promise<ResearchSession | null> {
  const db = getActiveMongoDb();
  if (db) {
    return db.collection<ResearchSession>('sessions').findOne({ userId, id: sessionId });
  }
  const session = memorySessions.get(sessionId);
  return session && session.userId === userId ? session : null;
}

export async function saveSession(session: ResearchSession): Promise<ResearchSession> {
  const db = getActiveMongoDb();
  if (db) {
    await db
      .collection<ResearchSession>('sessions')
      .replaceOne({ userId: session.userId, id: session.id }, session, { upsert: true });
    return session;
  }
  memorySessions.set(session.id, session);
  return session;
}

export async function appendSessionMessages(
  userId: string,
  sessionId: string,
  messagesToAppend: ChatMessage[],
  documentIds: string[],
  titleIfUntitiled?: string
): Promise<ResearchSession | null> {
  const existing = await getSessionById(userId, sessionId);
  if (!existing) return null;

  const updated: ResearchSession = {
    ...existing,
    title:
      existing.title === 'New Research Session' && titleIfUntitiled
        ? titleIfUntitiled
        : existing.title,
    documentIds,
    messages: [...existing.messages, ...messagesToAppend],
    updatedAt: new Date().toISOString(),
  };

  return saveSession(updated);
}

export async function deleteSession(userId: string, sessionId: string): Promise<boolean> {
  const db = getActiveMongoDb();
  if (db) {
    const res = await db
      .collection<ResearchSession>('sessions')
      .deleteOne({ userId, id: sessionId });
    return res.deletedCount > 0;
  }
  const existing = memorySessions.get(sessionId);
  if (!existing || existing.userId !== userId) return false;
  memorySessions.delete(sessionId);
  return true;
}

// --- Guest to Authenticated Account Migration ---

export async function migrateGuestWorkspace(
  guestUserId: string,
  targetUserId: string
): Promise<void> {
  if (!guestUserId || !targetUserId || guestUserId === targetUserId) return;

  const db = getActiveMongoDb();
  if (db) {
    await Promise.all([
      db
        .collection('documents')
        .updateMany({ userId: guestUserId }, { $set: { userId: targetUserId } }),
      db
        .collection('chunks')
        .updateMany({ userId: guestUserId }, { $set: { userId: targetUserId } }),
      db
        .collection('sessions')
        .updateMany({ userId: guestUserId }, { $set: { userId: targetUserId } }),
    ]);
    return;
  }

  for (const doc of memoryDocuments.values()) {
    if (doc.userId === guestUserId) doc.userId = targetUserId;
  }
  for (const chunk of memoryChunks.values()) {
    if (chunk.userId === guestUserId) chunk.userId = targetUserId;
  }
  for (const session of memorySessions.values()) {
    if (session.userId === guestUserId) session.userId = targetUserId;
  }
}
