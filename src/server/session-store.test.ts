import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Document } from 'mongodb';
import {
  appendSessionMessages,
  appendSessionMessagesInCollection,
  buildAppendSessionMessagesPipeline,
  deleteDocumentAndChunks,
  deleteDocumentFromCollections,
  deleteSessionInCollection,
  getSessionByIdInCollection,
  listSessionsInCollection,
  saveSessionInCollection,
  type DocumentDeletionCollections,
  type SessionStoreCollection,
} from './store.ts';
import type { ChatMessage, DocumentChunk, ResearchDocument, ResearchSession } from '../shared/types.ts';

function makeMessage(id: string, role: 'user' | 'assistant', content: string): ChatMessage {
  return {
    id,
    role,
    content,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Simulates a MongoDB collection with atomic document-level `findOneAndUpdate` pipeline execution
 * plus artificial async scheduling jitter before each write to expose any non-atomic read-modify-write race.
 */
function createSimulatedAtomicSessionCollection(options?: { failOnUpdate?: boolean }) {
  const rows = new Map<string, ResearchSession>();
  const keyFor = (userId: string, id: string) => `${userId}::${id}`;
  let findOneCallsDuringUpdate = 0;
  let replaceOneCalls = 0;
  let findOneAndUpdateCalls = 0;

  const applyUpdatePipelineAtomically = (
    current: ResearchSession,
    pipeline: Document[]
  ): ResearchSession => {
    const next: ResearchSession = {
      ...current,
      documentIds: [...current.documentIds],
      messages: [...current.messages],
    };

    for (const stage of pipeline) {
      const setSpec = stage.$set as Record<string, Record<string, unknown>> | undefined;
      if (!setSpec) continue;

      if (setSpec.documentIds && '$concatArrays' in setSpec.documentIds) {
        const concat = setSpec.documentIds.$concatArrays as [
          unknown,
          { $filter: { input: { $literal: string[] } } },
        ];
        const incomingDocIds = concat[1].$filter.input.$literal;
        const existingDocIds = new Set(next.documentIds);
        for (const docId of incomingDocIds) {
          if (!existingDocIds.has(docId)) {
            existingDocIds.add(docId);
            next.documentIds.push(docId);
          }
        }
      }

      if (setSpec.updatedAt && '$cond' in setSpec.updatedAt) {
        const cond = setSpec.updatedAt.$cond as {
          then: { $literal: string };
        };
        const candidate = cond.then.$literal;
        if (candidate > (next.updatedAt || '')) {
          next.updatedAt = candidate;
        }
      }

      if (setSpec.title && '$cond' in setSpec.title) {
        const cond = setSpec.title.$cond as {
          if: { $eq: [string, string] };
          then: { $literal: string };
        };
        if (next.title === cond.if.$eq[1]) {
          next.title = cond.then.$literal;
        }
      }

      if (setSpec.messages && '$concatArrays' in setSpec.messages) {
        const concat = setSpec.messages.$concatArrays as [
          unknown,
          { $filter: { input: { $literal: ChatMessage[] } } },
        ];
        const incoming = concat[1].$filter.input.$literal;
        const existingIds = new Set(next.messages.map((m) => m.id));
        for (const msg of incoming) {
          if (!existingIds.has(msg.id)) {
            existingIds.add(msg.id);
            next.messages.push(msg);
          }
        }
      }
    }

    return next;
  };

  const collection: SessionStoreCollection = {
    find(filter) {
      return {
        sort(sortSpec) {
          return {
            async toArray() {
              const matched = Array.from(rows.values())
                .filter((s) => s.userId === filter.userId)
                .map((s) => ({ ...s, messages: [...s.messages], documentIds: [...s.documentIds] }));
              if (sortSpec.updatedAt === -1) {
                matched.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
              }
              return matched;
            },
          };
        },
      };
    },
    async findOne(filter) {
      findOneCallsDuringUpdate++;
      const found = rows.get(keyFor(filter.userId, filter.id));
      return found
        ? { ...found, messages: [...found.messages], documentIds: [...found.documentIds] }
        : null;
    },
    async replaceOne(filter, replacement, opts) {
      replaceOneCalls++;
      const key = keyFor(filter.userId, filter.id);
      if (rows.has(key) || opts?.upsert) {
        rows.set(key, {
          ...replacement,
          messages: [...replacement.messages],
          documentIds: [...replacement.documentIds],
        });
      }
    },
    async findOneAndUpdate(filter, update, opts) {
      findOneAndUpdateCalls++;
      assert.equal(opts.returnDocument, 'after');
      // Yield to event loop so concurrent callers overlap before the atomic commit runs.
      await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 15)));
      if (options?.failOnUpdate) {
        throw new Error('Simulated MongoDB write failure during findOneAndUpdate');
      }
      const key = keyFor(filter.userId, filter.id);
      const current = rows.get(key);
      if (!current) return null;

      // Single-document atomic update commit
      const updated = applyUpdatePipelineAtomically(current, update);
      rows.set(key, updated);
      return {
        ...updated,
        messages: [...updated.messages],
        documentIds: [...updated.documentIds],
      };
    },
    async deleteOne(filter) {
      const key = keyFor(filter.userId, filter.id);
      const existed = rows.delete(key);
      return { deletedCount: existed ? 1 : 0 };
    },
  };

  return {
    collection,
    getStats: () => ({ findOneCallsDuringUpdate, replaceOneCalls, findOneAndUpdateCalls }),
  };
}

describe('Atomic session message persistence and session CRUD', () => {
  it('preserves every message across multiple concurrent appends without read-modify-write overwrites', async () => {
    const { collection, getStats } = createSimulatedAtomicSessionCollection();
    const initialTime = '2026-12-15T10:00:00.000Z';

    await saveSessionInCollection(collection, {
      id: 'ses_concurrent',
      userId: 'usr_1',
      title: 'New Research Session',
      documentIds: ['doc_1'],
      messages: [],
      createdAt: initialTime,
      updatedAt: initialTime,
    });

    const statsBeforeAppends = getStats();
    assert.equal(statsBeforeAppends.replaceOneCalls, 1);

    // Fire 8 concurrent message appends (16 messages total) to the same session
    const concurrentAppends = Array.from({ length: 8 }, (_, idx) =>
      appendSessionMessagesInCollection(
        collection,
        'usr_1',
        'ses_concurrent',
        [
          makeMessage(`msg_u_${idx}`, 'user', `Question ${idx} ($100 budget & $set literal test)`),
          makeMessage(`msg_a_${idx}`, 'assistant', `Grounded answer ${idx}`),
        ],
        ['doc_1'],
        `Session Title ${idx}`
      )
    );

    const results = await Promise.all(concurrentAppends);
    for (const res of results) {
      assert.ok(res, 'Every concurrent append should return the updated session');
    }

    const statsAfterAppends = getStats();
    assert.equal(statsAfterAppends.findOneAndUpdateCalls, 8);
    assert.equal(
      statsAfterAppends.replaceOneCalls,
      1,
      'appendSessionMessages must not use replaceOne read-modify-write'
    );
    assert.equal(
      statsAfterAppends.findOneCallsDuringUpdate,
      0,
      'appendSessionMessages must not perform a separate read before update'
    );

    const finalSession = await getSessionByIdInCollection(collection, 'usr_1', 'ses_concurrent');
    assert.ok(finalSession);
    assert.equal(finalSession.messages.length, 16);

    const storedIds = new Set(finalSession.messages.map((m) => m.id));
    for (let idx = 0; idx < 8; idx++) {
      assert.ok(storedIds.has(`msg_u_${idx}`), `Missing user message ${idx}`);
      assert.ok(storedIds.has(`msg_a_${idx}`), `Missing assistant message ${idx}`);
    }

    assert.ok(finalSession.updatedAt > initialTime, 'updatedAt should advance after appends');
    assert.notEqual(
      finalSession.title,
      'New Research Session',
      'Untitled session should be renamed atomically on first append'
    );
  });

  it('prevents duplicate messages when identical message IDs are submitted concurrently or retried', async () => {
    const { collection } = createSimulatedAtomicSessionCollection();
    await saveSessionInCollection(collection, {
      id: 'ses_dedup',
      userId: 'usr_1',
      title: 'Existing Title',
      documentIds: ['doc_1'],
      messages: [],
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    });

    const pair = [
      makeMessage('msg_same_u', 'user', 'Repeated question'),
      makeMessage('msg_same_a', 'assistant', 'Repeated answer'),
    ];

    await Promise.all([
      appendSessionMessagesInCollection(collection, 'usr_1', 'ses_dedup', pair, ['doc_1'], 'Ignored'),
      appendSessionMessagesInCollection(collection, 'usr_1', 'ses_dedup', pair, ['doc_1'], 'Ignored'),
    ]);

    const finalSession = await getSessionByIdInCollection(collection, 'usr_1', 'ses_dedup');
    assert.ok(finalSession);
    assert.equal(finalSession.messages.length, 2);
    assert.equal(finalSession.title, 'Existing Title');
  });

  it('uses $literal in the MongoDB update pipeline so $-prefixed content cannot inject expressions', () => {
    const pipeline = buildAppendSessionMessagesPipeline({
      messagesToAppend: [makeMessage('m1', 'user', '$set $messages $100')],
      documentIds: ['doc_1'],
      titleIfUntitled: '$literal title check',
      updatedAt: '2026-12-15T12:00:00.000Z',
    });

    const setStage = pipeline[0].$set as Record<string, unknown>;
    const messagesExpr = setStage.messages as {
      $concatArrays: [unknown, { $filter: { input: { $literal: ChatMessage[] } } }];
    };
    assert.equal(messagesExpr.$concatArrays[1].$filter.input.$literal[0].content, '$set $messages $100');

    const docIdsExpr = setStage.documentIds as {
      $concatArrays: [unknown, { $filter: { input: { $literal: string[] } } }];
    };
    assert.deepEqual(docIdsExpr.$concatArrays[1].$filter.input.$literal, ['doc_1']);
  });

  it('merges concurrent appends with different and duplicate documentIds without overwriting scope', async () => {
    const { collection } = createSimulatedAtomicSessionCollection();
    await saveSessionInCollection(collection, {
      id: 'ses_doc_merge',
      userId: 'usr_1',
      title: 'Scoped Session',
      documentIds: ['doc_initial'],
      messages: [],
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    });

    await Promise.all([
      appendSessionMessagesInCollection(
        collection,
        'usr_1',
        'ses_doc_merge',
        [makeMessage('m_a', 'user', 'Question A')],
        [' doc_a ', 'doc_shared', 'doc_a', '', 'x'.repeat(129)]
      ),
      appendSessionMessagesInCollection(
        collection,
        'usr_1',
        'ses_doc_merge',
        [makeMessage('m_b', 'user', 'Question B')],
        ['doc_b', 'doc_shared', 'doc_initial']
      ),
    ]);

    const finalSession = await getSessionByIdInCollection(collection, 'usr_1', 'ses_doc_merge');
    assert.ok(finalSession);
    assert.equal(finalSession.messages.length, 2);
    assert.equal(
      new Set(finalSession.documentIds).size,
      finalSession.documentIds.length,
      'Merged documentIds must not contain duplicates'
    );
    assert.deepEqual(new Set(finalSession.documentIds), new Set(['doc_initial', 'doc_a', 'doc_shared', 'doc_b']));
  });

  it('preserves existing session documentIds when incoming documentIds array is explicitly empty', async () => {
    const { collection } = createSimulatedAtomicSessionCollection();
    await saveSessionInCollection(collection, {
      id: 'ses_doc_empty',
      userId: 'usr_1',
      title: 'Preserved Scope',
      documentIds: ['doc_1', 'doc_2'],
      messages: [],
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    });

    const updated = await appendSessionMessagesInCollection(
      collection,
      'usr_1',
      'ses_doc_empty',
      [makeMessage('m_1', 'user', 'Follow-up without explicit doc filter')],
      []
    );

    assert.ok(updated);
    assert.deepEqual(updated.documentIds, ['doc_1', 'doc_2']);
  });

  it('blocks appending messages to another user’s session', async () => {
    const { collection } = createSimulatedAtomicSessionCollection();
    await saveSessionInCollection(collection, {
      id: 'ses_private',
      userId: 'usr_owner',
      title: 'Private Research',
      documentIds: ['doc_1'],
      messages: [makeMessage('m_owner', 'user', 'Owner question')],
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    });

    const crossUserResult = await appendSessionMessagesInCollection(
      collection,
      'usr_attacker',
      'ses_private',
      [makeMessage('m_intruder', 'user', 'Injected message')],
      ['doc_2']
    );

    assert.equal(crossUserResult, null);

    const ownerSession = await getSessionByIdInCollection(collection, 'usr_owner', 'ses_private');
    assert.ok(ownerSession);
    assert.equal(ownerSession.messages.length, 1);
    assert.equal(ownerSession.messages[0].id, 'm_owner');
  });

  it('returns null when appending to a nonexistent session', async () => {
    const { collection } = createSimulatedAtomicSessionCollection();

    const result = await appendSessionMessagesInCollection(
      collection,
      'usr_1',
      'ses_does_not_exist',
      [makeMessage('m1', 'user', 'Hello')],
      []
    );

    assert.equal(result, null);
  });

  it('propagates database write failures instead of swallowing them and refuses memory fallback when MongoDB is disconnected', async () => {
    const { collection } = createSimulatedAtomicSessionCollection({ failOnUpdate: true });
    await saveSessionInCollection(collection, {
      id: 'ses_fail',
      userId: 'usr_1',
      title: 'Failure Test',
      documentIds: [],
      messages: [],
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    });

    await assert.rejects(
      () =>
        appendSessionMessagesInCollection(
          collection,
          'usr_1',
          'ses_fail',
          [makeMessage('m1', 'user', 'Test')],
          []
        ),
      /Simulated MongoDB write failure/
    );

    // Direct store call without an active MongoDB connection must fail explicitly (no memory fallback)
    await assert.rejects(
      () =>
        appendSessionMessages(
          'usr_1',
          'ses_fail',
          [makeMessage('m1', 'user', 'Test')],
          []
        ),
      /MongoDB is not connected/i
    );
  });

  it('supports session creation, sorted listing, retrieval, and user-scoped deletion', async () => {
    const { collection } = createSimulatedAtomicSessionCollection();

    await saveSessionInCollection(collection, {
      id: 'ses_older',
      userId: 'usr_crud',
      title: 'Older Session',
      documentIds: ['doc_a'],
      messages: [],
      createdAt: '2026-12-15T09:00:00.000Z',
      updatedAt: '2026-12-15T09:00:00.000Z',
    });
    await saveSessionInCollection(collection, {
      id: 'ses_newer',
      userId: 'usr_crud',
      title: 'Newer Session',
      documentIds: ['doc_b'],
      messages: [],
      createdAt: '2026-12-15T11:00:00.000Z',
      updatedAt: '2026-12-15T11:00:00.000Z',
    });

    const list = await listSessionsInCollection(collection, 'usr_crud');
    assert.deepEqual(
      list.map((s) => s.id),
      ['ses_newer', 'ses_older']
    );

    const fetched = await getSessionByIdInCollection(collection, 'usr_crud', 'ses_older');
    assert.equal(fetched?.title, 'Older Session');

    // Another user cannot delete usr_crud's session
    assert.equal(await deleteSessionInCollection(collection, 'usr_other', 'ses_older'), false);
    assert.equal(await deleteSessionInCollection(collection, 'usr_crud', 'ses_older'), true);
    assert.equal(await getSessionByIdInCollection(collection, 'usr_crud', 'ses_older'), null);
  });
});

function createSimulatedDeletionEnvironment(options?: {
  failOnSessionCleanup?: boolean;
  failOnChunkDelete?: boolean;
  failOnDocumentDelete?: boolean;
}) {
  const docs: ResearchDocument[] = [];
  const chunks: DocumentChunk[] = [];
  const sessions: ResearchSession[] = [];
  const operationLog: string[] = [];

  const collections: DocumentDeletionCollections = {
    documents: {
      async findOne(filter) {
        operationLog.push(`documents.findOne(${filter.userId},${filter.id})`);
        return docs.find((d) => d.userId === filter.userId && d.id === filter.id) ?? null;
      },
      async deleteOne(filter) {
        operationLog.push(`documents.deleteOne(${filter.userId},${filter.id})`);
        if (options?.failOnDocumentDelete) {
          throw new Error('Simulated documents.deleteOne failure');
        }
        const before = docs.length;
        for (let i = docs.length - 1; i >= 0; i--) {
          if (docs[i].userId === filter.userId && docs[i].id === filter.id) {
            docs.splice(i, 1);
          }
        }
        return { deletedCount: before - docs.length };
      },
    },
    chunks: {
      async deleteMany(filter) {
        operationLog.push(`chunks.deleteMany(${filter.userId},${filter.documentId})`);
        if (options?.failOnChunkDelete) {
          throw new Error('Simulated chunks.deleteMany failure');
        }
        for (let i = chunks.length - 1; i >= 0; i--) {
          if (chunks[i].userId === filter.userId && chunks[i].documentId === filter.documentId) {
            chunks.splice(i, 1);
          }
        }
      },
    },
    sessions: {
      async updateMany(filter, update) {
        operationLog.push(`sessions.updateMany(${filter.userId},${filter.documentIds})`);
        if (options?.failOnSessionCleanup) {
          throw new Error('Simulated sessions.updateMany failure');
        }
        assert.equal(update.$pull.documentIds, filter.documentIds);
        for (const session of sessions) {
          if (
            session.userId === filter.userId &&
            session.documentIds.includes(filter.documentIds)
          ) {
            session.documentIds = session.documentIds.filter(
              (id) => id !== update.$pull.documentIds
            );
          }
        }
      },
    },
  };

  return { collections, docs, chunks, sessions, operationLog };
}

function makeDoc(id: string, userId: string): ResearchDocument {
  return {
    id,
    userId,
    filename: `${id}.pdf`,
    title: `Title ${id}`,
    authors: ['Author'],
    year: '2026',
    pageCount: 2,
    wordCount: 100,
    chunkCount: 1,
    status: 'indexed',
    summary: {
      abstract: 'Abstract',
      keyFindings: [],
      methodology: 'Method',
      limitations: [],
      keywords: [],
    },
    bibtex: `@article{${id}}`,
    createdAt: '2026-12-15T10:00:00.000Z',
  };
}

function makeChunk(id: string, documentId: string, userId: string): DocumentChunk {
  return {
    id,
    documentId,
    userId,
    documentTitle: `Title ${documentId}`,
    filename: `${documentId}.pdf`,
    pageNumber: 1,
    chunkIndex: 0,
    text: 'Sample chunk text',
    embedding: [0.1, 0.2],
  };
}

describe('Document deletion and session reference cleanup', () => {
  it('removes deleted documentId from all same-user sessions while preserving other doc IDs, messages, titles, and timestamps', async () => {
    const env = createSimulatedDeletionEnvironment();
    env.docs.push(makeDoc('doc_target', 'usr_1'), makeDoc('doc_keep', 'usr_1'));
    env.chunks.push(
      makeChunk('chk_1', 'doc_target', 'usr_1'),
      makeChunk('chk_2', 'doc_keep', 'usr_1')
    );

    const msgA = makeMessage('m1', 'user', 'Compare papers');
    const msgB = makeMessage('m2', 'assistant', 'Comparison result');
    env.sessions.push(
      {
        id: 'ses_1',
        userId: 'usr_1',
        title: 'Multi-Paper Synthesis',
        documentIds: ['doc_target', 'doc_keep'],
        messages: [msgA, msgB],
        createdAt: '2026-12-15T08:00:00.000Z',
        updatedAt: '2026-12-15T09:30:00.000Z',
      },
      {
        id: 'ses_2',
        userId: 'usr_1',
        title: 'Single-Paper Review',
        documentIds: ['doc_target'],
        messages: [makeMessage('m3', 'user', 'Summarize')],
        createdAt: '2026-12-15T10:00:00.000Z',
        updatedAt: '2026-12-15T10:15:00.000Z',
      }
    );

    const deleted = await deleteDocumentFromCollections(env.collections, 'usr_1', 'doc_target');
    assert.equal(deleted, true);

    assert.deepEqual(
      env.docs.map((d) => d.id),
      ['doc_keep']
    );
    assert.deepEqual(
      env.chunks.map((c) => c.id),
      ['chk_2']
    );

    // Session 1: doc_target removed, doc_keep, messages, title, and timestamps preserved
    assert.deepEqual(env.sessions[0].documentIds, ['doc_keep']);
    assert.equal(env.sessions[0].title, 'Multi-Paper Synthesis');
    assert.deepEqual(env.sessions[0].messages, [msgA, msgB]);
    assert.equal(env.sessions[0].createdAt, '2026-12-15T08:00:00.000Z');
    assert.equal(env.sessions[0].updatedAt, '2026-12-15T09:30:00.000Z');

    // Session 2: doc_target removed cleanly
    assert.deepEqual(env.sessions[1].documentIds, []);
    assert.equal(env.sessions[1].title, 'Single-Paper Review');
    assert.equal(env.sessions[1].updatedAt, '2026-12-15T10:15:00.000Z');

    // Verify cleanup runs before deleting the parent document record
    assert.deepEqual(env.operationLog, [
      'documents.findOne(usr_1,doc_target)',
      'sessions.updateMany(usr_1,doc_target)',
      'chunks.deleteMany(usr_1,doc_target)',
      'documents.deleteOne(usr_1,doc_target)',
    ]);
  });

  it('never modifies another user’s sessions, documents, or chunks', async () => {
    const env = createSimulatedDeletionEnvironment();
    env.docs.push(makeDoc('doc_shared_name', 'usr_1'), makeDoc('doc_shared_name', 'usr_2'));
    env.chunks.push(
      makeChunk('chk_u1', 'doc_shared_name', 'usr_1'),
      makeChunk('chk_u2', 'doc_shared_name', 'usr_2')
    );
    env.sessions.push(
      {
        id: 'ses_u1',
        userId: 'usr_1',
        title: 'User 1 Session',
        documentIds: ['doc_shared_name'],
        messages: [],
        createdAt: '2026-12-15T10:00:00.000Z',
        updatedAt: '2026-12-15T10:00:00.000Z',
      },
      {
        id: 'ses_u2',
        userId: 'usr_2',
        title: 'User 2 Session',
        documentIds: ['doc_shared_name', 'doc_u2_other'],
        messages: [],
        createdAt: '2026-12-15T10:00:00.000Z',
        updatedAt: '2026-12-15T10:00:00.000Z',
      }
    );

    // Deleting usr_1's document must leave usr_2's matching doc, chunk, and session untouched
    assert.equal(
      await deleteDocumentFromCollections(env.collections, 'usr_1', 'doc_shared_name'),
      true
    );
    assert.deepEqual(env.sessions[0].documentIds, []);
    assert.deepEqual(env.sessions[1].documentIds, ['doc_shared_name', 'doc_u2_other']);
    assert.equal(env.docs.length, 1);
    assert.equal(env.docs[0].userId, 'usr_2');
    assert.equal(env.chunks.length, 1);
    assert.equal(env.chunks[0].userId, 'usr_2');

    // Unauthorized deletion attempt for a doc only owned by usr_2 must return false and mutate nothing
    assert.equal(
      await deleteDocumentFromCollections(env.collections, 'usr_1', 'doc_shared_name'),
      false
    );
    assert.deepEqual(env.sessions[1].documentIds, ['doc_shared_name', 'doc_u2_other']);
  });

  it('leaves sessions without the deleted document completely unchanged', async () => {
    const env = createSimulatedDeletionEnvironment();
    env.docs.push(makeDoc('doc_del', 'usr_1'), makeDoc('doc_unrelated', 'usr_1'));
    const unrelatedMessage = makeMessage('m1', 'user', 'Question');
    env.sessions.push({
      id: 'ses_unrelated',
      userId: 'usr_1',
      title: 'Unrelated Session',
      documentIds: ['doc_unrelated'],
      messages: [unrelatedMessage],
      createdAt: '2026-12-15T07:00:00.000Z',
      updatedAt: '2026-12-15T07:30:00.000Z',
    });

    const deleted = await deleteDocumentFromCollections(env.collections, 'usr_1', 'doc_del');
    assert.equal(deleted, true);
    assert.deepEqual(env.sessions[0], {
      id: 'ses_unrelated',
      userId: 'usr_1',
      title: 'Unrelated Session',
      documentIds: ['doc_unrelated'],
      messages: [unrelatedMessage],
      createdAt: '2026-12-15T07:00:00.000Z',
      updatedAt: '2026-12-15T07:30:00.000Z',
    });
  });

  it('propagates cleanup and deletion failures without leaving a deleted document’s references behind', async () => {
    const sessionFailEnv = createSimulatedDeletionEnvironment({ failOnSessionCleanup: true });
    sessionFailEnv.docs.push(makeDoc('doc_fail', 'usr_1'));
    sessionFailEnv.chunks.push(makeChunk('chk_fail', 'doc_fail', 'usr_1'));
    sessionFailEnv.sessions.push({
      id: 'ses_fail',
      userId: 'usr_1',
      title: 'Fail Session',
      documentIds: ['doc_fail'],
      messages: [],
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    });

    await assert.rejects(
      () => deleteDocumentFromCollections(sessionFailEnv.collections, 'usr_1', 'doc_fail'),
      /Simulated sessions\.updateMany failure/
    );
    // Document and chunks remain intact so the user can retry without orphaned references
    assert.equal(sessionFailEnv.docs.length, 1);
    assert.equal(sessionFailEnv.chunks.length, 1);
    assert.deepEqual(sessionFailEnv.sessions[0].documentIds, ['doc_fail']);

    const chunkFailEnv = createSimulatedDeletionEnvironment({ failOnChunkDelete: true });
    chunkFailEnv.docs.push(makeDoc('doc_chunk_fail', 'usr_1'));
    chunkFailEnv.chunks.push(makeChunk('chk_cf', 'doc_chunk_fail', 'usr_1'));
    chunkFailEnv.sessions.push({
      id: 'ses_cf',
      userId: 'usr_1',
      title: 'Chunk Fail Session',
      documentIds: ['doc_chunk_fail'],
      messages: [],
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    });

    await assert.rejects(
      () => deleteDocumentFromCollections(chunkFailEnv.collections, 'usr_1', 'doc_chunk_fail'),
      /Simulated chunks\.deleteMany failure/
    );
    assert.equal(chunkFailEnv.docs.length, 1);
    assert.deepEqual(chunkFailEnv.sessions[0].documentIds, []);

    // Direct store call without an active MongoDB connection must fail explicitly (no memory fallback)
    await assert.rejects(
      () => deleteDocumentAndChunks('usr_1', 'doc_fail'),
      /MongoDB is not connected/i
    );
  });
});
