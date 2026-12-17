import type { Db, Document } from 'mongodb';
import { getDatabase, getMongoConnectionState, sanitizeMongoError } from '../database/mongodb.ts';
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

let indexesInitialized = false;

function requireMongoDb(): Db {
  if (getMongoConnectionState() !== 'connected') {
    throw new Error('MongoDB is not connected. Cannot perform database operations.');
  }
  return getDatabase();
}

export async function ensureStoreIndexes(): Promise<void> {
  if (indexesInitialized) {
    return;
  }
  const db = requireMongoDb();
  await Promise.all([
    db.collection('users').createIndex({ email: 1 }, { unique: true }),
    db.collection('documents').createIndex({ userId: 1, createdAt: -1 }),
    db.collection('chunks').createIndex({ userId: 1, documentId: 1 }),
    db.collection('sessions').createIndex({ userId: 1, updatedAt: -1 }),
  ]);
  indexesInitialized = true;
}

export function getActiveStorageBackend(): 'mongodb' | 'unavailable' {
  if (getMongoConnectionState() !== 'connected') {
    return 'unavailable';
  }
  try {
    getDatabase();
    return 'mongodb';
  } catch {
    return 'unavailable';
  }
}

// --- Users ---

export async function findUserByEmail(email: string): Promise<StoredUserRecord | null> {
  const normalized = email.trim().toLowerCase();
  const db = requireMongoDb();
  const doc = await db.collection<StoredUserRecord>('users').findOne({ email: normalized });
  return doc ? { ...doc } : null;
}

export async function createUser(record: StoredUserRecord): Promise<StoredUserRecord> {
  const normalizedRecord: StoredUserRecord = {
    ...record,
    email: record.email.trim().toLowerCase(),
  };
  const db = requireMongoDb();
  await db.collection<StoredUserRecord>('users').insertOne(normalizedRecord);
  return normalizedRecord;
}

// --- Documents ---

export async function listDocuments(userId: string): Promise<ResearchDocument[]> {
  const db = requireMongoDb();
  return db
    .collection<ResearchDocument>('documents')
    .find({ userId })
    .sort({ createdAt: -1 })
    .toArray();
}

export async function getDocumentById(
  userId: string,
  documentId: string
): Promise<ResearchDocument | null> {
  const db = requireMongoDb();
  return db.collection<ResearchDocument>('documents').findOne({ userId, id: documentId });
}

export interface DocumentPersistenceCollections {
  documents: {
    insertOne(doc: ResearchDocument): Promise<unknown>;
    deleteOne(filter: { userId: string; id: string }): Promise<unknown>;
  };
  chunks: {
    insertMany(chunks: DocumentChunk[]): Promise<unknown>;
    deleteMany(filter: { userId: string; documentId: string }): Promise<unknown>;
  };
}

export async function persistDocumentAndChunks(
  collections: DocumentPersistenceCollections,
  doc: ResearchDocument,
  chunks: DocumentChunk[]
): Promise<void> {
  if (chunks.length === 0) {
    throw new Error('Cannot save a document without extracted text chunks.');
  }

  try {
    // Insert chunks before the document record so readers never observe an incomplete document.
    await collections.chunks.insertMany(chunks);
    await collections.documents.insertOne(doc);
  } catch (error) {
    await Promise.allSettled([
      collections.documents.deleteOne({ userId: doc.userId, id: doc.id }),
      collections.chunks.deleteMany({ userId: doc.userId, documentId: doc.id }),
    ]);
    throw error;
  }
}

export async function saveDocumentWithChunks(
  doc: ResearchDocument,
  chunks: DocumentChunk[]
): Promise<void> {
  const db = requireMongoDb();
  await persistDocumentAndChunks(
    {
      documents: db.collection<ResearchDocument>('documents'),
      chunks: db.collection<DocumentChunk>('chunks'),
    },
    doc,
    chunks
  );
}

export interface DocumentDeletionCollections {
  documents: {
    findOne(filter: { userId: string; id: string }): Promise<ResearchDocument | null>;
    deleteOne(filter: { userId: string; id: string }): Promise<{ deletedCount: number }>;
  };
  chunks: {
    deleteMany(filter: { userId: string; documentId: string }): Promise<unknown>;
  };
  sessions: {
    updateMany(
      filter: { userId: string; documentIds: string },
      update: { $pull: { documentIds: string } }
    ): Promise<unknown>;
  };
}

export async function deleteDocumentFromCollections(
  collections: DocumentDeletionCollections,
  userId: string,
  documentId: string
): Promise<boolean> {
  if (
    typeof userId !== 'string' ||
    userId.trim().length === 0 ||
    typeof documentId !== 'string' ||
    documentId.trim().length === 0
  ) {
    return false;
  }

  const existing = await collections.documents.findOne({ userId, id: documentId });
  if (!existing) {
    return false;
  }

  // Clean up session references and chunks before removing the document record so a partial
  // failure does not leave a deleted document's stale references behind.
  await collections.sessions.updateMany(
    { userId, documentIds: documentId },
    { $pull: { documentIds: documentId } }
  );
  await collections.chunks.deleteMany({ userId, documentId });
  const result = await collections.documents.deleteOne({ userId, id: documentId });
  return result.deletedCount > 0;
}

export async function deleteDocumentAndChunks(
  userId: string,
  documentId: string
): Promise<boolean> {
  const db = requireMongoDb();
  return deleteDocumentFromCollections(
    {
      documents: db.collection<ResearchDocument>('documents'),
      chunks: db.collection<DocumentChunk>('chunks'),
      sessions: db.collection<ResearchSession>('sessions'),
    },
    userId,
    documentId
  );
}

// --- Chunks & Atlas Vector Search ---

export const MAX_KEYWORD_CANDIDATES = 60;
const MAX_KEYWORD_TERMS = 12;
const MAX_KEYWORD_TERM_LENGTH = 64;

export type ChunkCandidate = Omit<DocumentChunk, 'embedding'> & {
  embedding?: number[];
};

export type AtlasVectorSearchHit = ChunkCandidate & {
  vectorScore: number;
};

export type AtlasVectorSearchStatus = 'ok' | 'not_configured' | 'error';

export interface AtlasVectorSearchResult {
  status: AtlasVectorSearchStatus;
  hits: AtlasVectorSearchHit[];
  reason?: string;
}

export function normalizeDocumentIds(documentIds?: string[]): string[] | null {
  if (!Array.isArray(documentIds) || documentIds.length === 0) {
    return null;
  }
  const unique = Array.from(
    new Set(
      documentIds
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id.length <= 128)
    )
  );
  return unique.length > 0 ? unique : null;
}

export function buildChunkScopeFilter(
  userId: string,
  documentIds?: string[]
): Record<string, unknown> {
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    throw new Error('A valid userId is required for chunk retrieval.');
  }
  const filter: Record<string, unknown> = { userId };
  const filterIds = normalizeDocumentIds(documentIds);
  if (filterIds) {
    filter.documentId = { $in: filterIds };
  }
  return filter;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildKeywordCandidateFilter(params: {
  userId: string;
  terms: string[];
  documentIds?: string[];
}): Record<string, unknown> {
  const filter = buildChunkScopeFilter(params.userId, params.documentIds);
  const cleanTerms = Array.from(
    new Set(
      params.terms
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim())
        .filter((t) => t.length >= 2)
        .map((t) => t.slice(0, MAX_KEYWORD_TERM_LENGTH))
    )
  ).slice(0, MAX_KEYWORD_TERMS);

  if (cleanTerms.length > 0) {
    const pattern = cleanTerms.map(escapeRegExp).join('|');
    const regex = new RegExp(pattern, 'i');
    filter.$or = [{ text: regex }, { documentTitle: regex }];
  }

  return filter;
}

export interface KeywordChunkCollection {
  find(
    filter: Record<string, unknown>,
    options?: { projection?: Record<string, 0 | 1> }
  ): {
    limit(count: number): {
      toArray(): Promise<ChunkCandidate[]>;
    };
  };
}

export async function queryKeywordCandidateChunks(
  collection: KeywordChunkCollection,
  params: {
    userId: string;
    terms: string[];
    documentIds?: string[];
    limit: number;
  }
): Promise<ChunkCandidate[]> {
  const boundedLimit = Math.max(1, Math.min(Math.floor(params.limit), MAX_KEYWORD_CANDIDATES));
  const filter = buildKeywordCandidateFilter({
    userId: params.userId,
    terms: params.terms,
    documentIds: params.documentIds,
  });

  return collection
    .find(filter, { projection: { embedding: 0 } })
    .limit(boundedLimit)
    .toArray();
}

export async function searchKeywordCandidateChunks(params: {
  userId: string;
  terms: string[];
  documentIds?: string[];
  limit: number;
}): Promise<ChunkCandidate[]> {
  const db = requireMongoDb();
  return queryKeywordCandidateChunks(db.collection<DocumentChunk>('chunks'), params);
}

export async function getChunksForUser(
  userId: string,
  documentIds?: string[]
): Promise<DocumentChunk[]> {
  const db = requireMongoDb();
  const filter = buildChunkScopeFilter(userId, documentIds);
  return db.collection<DocumentChunk>('chunks').find(filter).toArray();
}

export interface VectorSearchChunkCollection {
  aggregate<T extends Document = Document>(pipeline: Record<string, unknown>[]): {
    toArray(): Promise<T[]>;
  };
}

export async function executeAtlasVectorSearch(
  collection: VectorSearchChunkCollection,
  params: {
    indexName?: string;
    userId: string;
    queryEmbedding: number[];
    documentIds?: string[];
    limit: number;
  }
): Promise<AtlasVectorSearchResult> {
  const indexName = params.indexName?.trim();
  if (!indexName) {
    return {
      status: 'not_configured',
      hits: [],
      reason: 'MONGODB_VECTOR_INDEX is not configured.',
    };
  }
  if (!Array.isArray(params.queryEmbedding) || params.queryEmbedding.length === 0) {
    return {
      status: 'not_configured',
      hits: [],
      reason: 'Query embedding is empty.',
    };
  }

  const boundedLimit = Math.max(1, Math.min(Math.floor(params.limit), 100));
  const filter = buildChunkScopeFilter(params.userId, params.documentIds);

  try {
    const pipeline: Record<string, unknown>[] = [
      {
        $vectorSearch: {
          index: indexName,
          path: 'embedding',
          queryVector: params.queryEmbedding,
          numCandidates: Math.max(boundedLimit * 10, 50),
          limit: boundedLimit,
          filter,
        },
      },
      {
        $addFields: {
          vectorScore: { $meta: 'vectorSearchScore' },
        },
      },
      {
        $project: {
          embedding: 0,
        },
      },
    ];

    const results = await collection
      .aggregate<AtlasVectorSearchHit>(pipeline)
      .toArray();
    return {
      status: 'ok',
      hits: results,
    };
  } catch (error) {
    return {
      status: 'error',
      hits: [],
      reason: sanitizeMongoError(error),
    };
  }
}

export async function tryAtlasVectorSearch(params: {
  userId: string;
  queryEmbedding: number[];
  documentIds?: string[];
  limit: number;
}): Promise<AtlasVectorSearchResult> {
  const indexName = process.env.MONGODB_VECTOR_INDEX?.trim();
  if (!indexName) {
    return {
      status: 'not_configured',
      hits: [],
      reason: 'MONGODB_VECTOR_INDEX is not configured.',
    };
  }
  const db = requireMongoDb();
  return executeAtlasVectorSearch(db.collection<DocumentChunk>('chunks'), {
    indexName,
    userId: params.userId,
    queryEmbedding: params.queryEmbedding,
    documentIds: params.documentIds,
    limit: params.limit,
  });
}

// --- Sessions ---

export interface SessionStoreCollection {
  find(filter: { userId: string }): {
    sort(sortSpec: Record<string, 1 | -1>): {
      toArray(): Promise<ResearchSession[]>;
    };
  };
  findOne(filter: { userId: string; id: string }): Promise<ResearchSession | null>;
  replaceOne(
    filter: { userId: string; id: string },
    replacement: ResearchSession,
    options?: { upsert?: boolean }
  ): Promise<unknown>;
  findOneAndUpdate(
    filter: { userId: string; id: string },
    update: Document[],
    options: { returnDocument: 'after' }
  ): Promise<ResearchSession | null>;
  deleteOne(filter: { userId: string; id: string }): Promise<{ deletedCount: number }>;
}

function deduplicateMessagesById(messages: ChatMessage[]): ChatMessage[] {
  const seen = new Set<string>();
  const unique: ChatMessage[] = [];
  for (const msg of messages) {
    if (!msg || typeof msg.id !== 'string' || !msg.id.trim()) continue;
    if (seen.has(msg.id)) continue;
    seen.add(msg.id);
    unique.push(msg);
  }
  return unique;
}

export function buildAppendSessionMessagesPipeline(params: {
  messagesToAppend: ChatMessage[];
  documentIds: string[];
  titleIfUntitled?: string;
  updatedAt?: string;
}): Document[] {
  const uniqueMessages = deduplicateMessagesById(params.messagesToAppend);
  const normalizedDocIds = normalizeDocumentIds(params.documentIds) ?? [];
  const cleanTitle =
    typeof params.titleIfUntitled === 'string' && params.titleIfUntitled.trim().length > 0
      ? params.titleIfUntitled.trim().slice(0, 120)
      : undefined;
  const now = params.updatedAt ?? new Date().toISOString();

  const setStage: Record<string, unknown> = {
    documentIds: {
      $concatArrays: [
        { $ifNull: ['$documentIds', []] },
        {
          $filter: {
            input: { $literal: normalizedDocIds },
            as: 'incomingDocId',
            cond: {
              $not: {
                $in: ['$$incomingDocId', { $ifNull: ['$documentIds', []] }],
              },
            },
          },
        },
      ],
    },
    updatedAt: {
      $cond: {
        if: { $gt: [{ $literal: now }, { $ifNull: ['$updatedAt', ''] }] },
        then: { $literal: now },
        else: '$updatedAt',
      },
    },
    messages: {
      $concatArrays: [
        { $ifNull: ['$messages', []] },
        {
          $filter: {
            input: { $literal: uniqueMessages },
            as: 'incoming',
            cond: {
              $not: {
                $in: [
                  '$$incoming.id',
                  {
                    $map: {
                      input: { $ifNull: ['$messages', []] },
                      as: 'existing',
                      in: '$$existing.id',
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    },
  };

  if (cleanTitle) {
    setStage.title = {
      $cond: {
        if: { $eq: ['$title', 'New Research Session'] },
        then: { $literal: cleanTitle },
        else: '$title',
      },
    };
  }

  return [{ $set: setStage }];
}

export async function listSessionsInCollection(
  collection: SessionStoreCollection,
  userId: string
): Promise<ResearchSession[]> {
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    throw new Error('A valid userId is required.');
  }
  return collection.find({ userId }).sort({ updatedAt: -1 }).toArray();
}

export async function getSessionByIdInCollection(
  collection: SessionStoreCollection,
  userId: string,
  sessionId: string
): Promise<ResearchSession | null> {
  if (!userId || !sessionId) return null;
  return collection.findOne({ userId, id: sessionId });
}

export async function saveSessionInCollection(
  collection: SessionStoreCollection,
  session: ResearchSession
): Promise<ResearchSession> {
  await collection.replaceOne({ userId: session.userId, id: session.id }, session, {
    upsert: true,
  });
  return session;
}

export async function appendSessionMessagesInCollection(
  collection: SessionStoreCollection,
  userId: string,
  sessionId: string,
  messagesToAppend: ChatMessage[],
  documentIds: string[],
  titleIfUntitled?: string
): Promise<ResearchSession | null> {
  if (
    typeof userId !== 'string' ||
    userId.trim().length === 0 ||
    typeof sessionId !== 'string' ||
    sessionId.trim().length === 0
  ) {
    return null;
  }

  const pipeline = buildAppendSessionMessagesPipeline({
    messagesToAppend,
    documentIds,
    titleIfUntitled,
  });

  return collection.findOneAndUpdate({ userId, id: sessionId }, pipeline, {
    returnDocument: 'after',
  });
}

export async function deleteSessionInCollection(
  collection: SessionStoreCollection,
  userId: string,
  sessionId: string
): Promise<boolean> {
  if (!userId || !sessionId) return false;
  const res = await collection.deleteOne({ userId, id: sessionId });
  return res.deletedCount > 0;
}

export async function listSessions(userId: string): Promise<ResearchSession[]> {
  const db = requireMongoDb();
  return listSessionsInCollection(db.collection<ResearchSession>('sessions'), userId);
}

export async function getSessionById(
  userId: string,
  sessionId: string
): Promise<ResearchSession | null> {
  const db = requireMongoDb();
  return getSessionByIdInCollection(db.collection<ResearchSession>('sessions'), userId, sessionId);
}

export async function saveSession(session: ResearchSession): Promise<ResearchSession> {
  const db = requireMongoDb();
  return saveSessionInCollection(db.collection<ResearchSession>('sessions'), session);
}

export async function appendSessionMessages(
  userId: string,
  sessionId: string,
  messagesToAppend: ChatMessage[],
  documentIds: string[],
  titleIfUntitled?: string
): Promise<ResearchSession | null> {
  const db = requireMongoDb();
  return appendSessionMessagesInCollection(
    db.collection<ResearchSession>('sessions'),
    userId,
    sessionId,
    messagesToAppend,
    documentIds,
    titleIfUntitled
  );
}

export async function deleteSession(userId: string, sessionId: string): Promise<boolean> {
  const db = requireMongoDb();
  return deleteSessionInCollection(db.collection<ResearchSession>('sessions'), userId, sessionId);
}

// --- Guest to Authenticated Account Migration ---

export async function migrateGuestWorkspace(
  guestUserId: string,
  targetUserId: string
): Promise<void> {
  if (!guestUserId || !targetUserId || guestUserId === targetUserId) return;

  const db = requireMongoDb();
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
}
