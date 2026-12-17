import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_VECTOR_CANDIDATES,
  retrieveRelevantChunks,
  type RetrievalDiagnosticEvent,
} from './rag.ts';
import {
  MAX_KEYWORD_CANDIDATES,
  buildChunkScopeFilter,
  executeAtlasVectorSearch,
  queryKeywordCandidateChunks,
  type AtlasVectorSearchHit,
  type ChunkCandidate,
  type KeywordChunkCollection,
  type VectorSearchChunkCollection,
} from './store.ts';
import type { DocumentChunk } from '../shared/types.ts';

function makeChunk(overrides: Partial<DocumentChunk> & { id: string }): DocumentChunk {
  return {
    id: overrides.id,
    documentId: overrides.documentId ?? 'doc_1',
    userId: overrides.userId ?? 'usr_alpha',
    documentTitle: overrides.documentTitle ?? 'Attention Mechanisms Study',
    filename: overrides.filename ?? 'attention.pdf',
    pageNumber: overrides.pageNumber ?? 1,
    chunkIndex: overrides.chunkIndex ?? 0,
    text: overrides.text ?? 'Transformer attention layers improve sequence modeling accuracy.',
    embedding: overrides.embedding ?? [1, 0, 0],
  };
}

describe('RAG retrieval performance, Atlas Vector Search, and fallback behavior', () => {
  it('executes Atlas Vector Search directly in hybrid mode without calling loadAllChunks and preserves 68/32 hybrid scoring', async () => {
    let loadAllCalls = 0;
    let vectorSearchCalls = 0;
    let keywordSearchCalls = 0;
    let observedKeywordLimit = 0;
    let observedVectorLimit = 0;

    const atlasHits: AtlasVectorSearchHit[] = [
      {
        id: 'chunk_vec_1',
        documentId: 'doc_1',
        userId: 'usr_alpha',
        documentTitle: 'Paper One',
        filename: 'paper1.pdf',
        pageNumber: 3,
        chunkIndex: 2,
        text: 'Neural retrieval with dense vector representations achieves strong recall.',
        vectorScore: 0.9,
      },
      {
        id: 'chunk_vec_2',
        documentId: 'doc_1',
        userId: 'usr_alpha',
        documentTitle: 'Paper One',
        filename: 'paper1.pdf',
        pageNumber: 5,
        chunkIndex: 4,
        text: 'Contrastive quantization reduces memory usage during evaluation.',
        vectorScore: 0.6,
      },
    ];

    const keywordHits: ChunkCandidate[] = [
      {
        id: 'chunk_kw_only',
        documentId: 'doc_1',
        userId: 'usr_alpha',
        documentTitle: 'Paper One',
        filename: 'paper1.pdf',
        pageNumber: 7,
        chunkIndex: 6,
        text: 'Quantization quantization benchmark achieves exact lexical match for quantization.',
      },
    ];

    const result = await retrieveRelevantChunks({
      userId: 'usr_alpha',
      query: 'quantization recall',
      documentIds: ['doc_1'],
      mode: 'hybrid',
      topK: 3,
      deps: {
        embed: async () => [[0.9, 0.1, 0]],
        vectorSearch: async (params) => {
          vectorSearchCalls++;
          observedVectorLimit = params.limit;
          assert.equal(params.userId, 'usr_alpha');
          assert.deepEqual(params.documentIds, ['doc_1']);
          return { status: 'ok', hits: atlasHits };
        },
        keywordSearch: async (params) => {
          keywordSearchCalls++;
          observedKeywordLimit = params.limit;
          assert.equal(params.userId, 'usr_alpha');
          assert.deepEqual(params.documentIds, ['doc_1']);
          return keywordHits;
        },
        loadAllChunks: async () => {
          loadAllCalls++;
          throw new Error('loadAllChunks must not be called when Atlas Vector Search succeeds');
        },
      },
    });

    assert.equal(loadAllCalls, 0);
    assert.equal(vectorSearchCalls, 1);
    assert.equal(keywordSearchCalls, 1);
    assert.ok(observedVectorLimit > 0 && observedVectorLimit <= MAX_VECTOR_CANDIDATES);
    assert.ok(observedKeywordLimit > 0 && observedKeywordLimit <= MAX_KEYWORD_CANDIDATES);

    assert.equal(result.metadata.usedAtlasVectorSearch, true);
    assert.equal(result.metadata.fallbackReason, undefined);
    assert.equal(result.metadata.searchedChunks, 3);
    assert.equal(result.citations.length, 3);

    // Verify 68% semantic + 32% keyword formula on each returned citation
    for (const citation of result.citations) {
      const expected = Number(
        (0.68 * citation.semanticScore + 0.32 * citation.keywordScore).toFixed(3)
      );
      assert.ok(
        Math.abs(citation.score - expected) <= 0.002,
        `Expected score ~${expected} for ${citation.chunkId}, got ${citation.score}`
      );
    }

    // Verify metadata and snippets are intact
    const topCitation = result.citations[0];
    assert.equal(topCitation.chunkId, 'chunk_vec_1');
    assert.equal(topCitation.pageNumber, 3);
    assert.equal(topCitation.filename, 'paper1.pdf');
    assert.ok(topCitation.snippet.includes('dense vector representations'));
  });

  it('bounds keyword candidates, excludes embeddings, escapes regex chars, and enforces userId/documentId filters', async () => {
    let capturedFilter: Record<string, unknown> | undefined;
    let capturedProjection: Record<string, 0 | 1> | undefined;
    let capturedLimit = 0;

    const fakeCollection: KeywordChunkCollection = {
      find(filter, options) {
        capturedFilter = filter;
        capturedProjection = options?.projection;
        return {
          limit(count) {
            capturedLimit = count;
            return {
              async toArray() {
                return [
                  {
                    id: 'kw_1',
                    documentId: 'doc_2',
                    userId: 'usr_strict',
                    documentTitle: 'Regular Expressions (C++)',
                    filename: 'regex.pdf',
                    pageNumber: 2,
                    chunkIndex: 1,
                    text: 'Benchmarking C++ (v2) syntax safely.',
                  },
                ];
              },
            };
          },
        };
      },
    };

    const hits = await queryKeywordCandidateChunks(fakeCollection, {
      userId: 'usr_strict',
      terms: ['C++', '(v2)', 'a+b*', 'C++'],
      documentIds: ['doc_2', '  ', 'doc_2'],
      limit: 5000, // deliberately excessive to verify hard upper bound
    });

    assert.equal(hits.length, 1);
    assert.equal(capturedLimit, MAX_KEYWORD_CANDIDATES);
    assert.deepEqual(capturedProjection, { embedding: 0 });
    assert.equal(capturedFilter?.userId, 'usr_strict');
    assert.deepEqual(capturedFilter?.documentId, { $in: ['doc_2'] });
    assert.ok(Array.isArray(capturedFilter?.$or));

    // Verify invalid userId is rejected
    assert.throws(() => buildChunkScopeFilter('', ['doc_1']), /valid userId/i);
  });

  it('preserves userId and documentId filters and excludes embeddings inside executeAtlasVectorSearch', async () => {
    let capturedPipeline: Record<string, unknown>[] = [];

    const fakeCollection: VectorSearchChunkCollection = {
      aggregate<T>(pipeline: Record<string, unknown>[]) {
        capturedPipeline = pipeline;
        return {
          async toArray() {
            return [
              {
                id: 'atlas_1',
                documentId: 'doc_a',
                userId: 'usr_isolated',
                documentTitle: 'Isolated Paper',
                filename: 'iso.pdf',
                pageNumber: 4,
                chunkIndex: 3,
                text: 'Scoped result.',
                vectorScore: 0.88,
              },
            ] as T[];
          },
        };
      },
    };

    const res = await executeAtlasVectorSearch(fakeCollection, {
      indexName: 'vector_index',
      userId: 'usr_isolated',
      queryEmbedding: [0.2, 0.8],
      documentIds: ['doc_a', 'doc_b'],
      limit: 12,
    });

    assert.equal(res.status, 'ok');
    assert.equal(res.hits.length, 1);

    const vectorStage = capturedPipeline[0]?.$vectorSearch as Record<string, unknown>;
    assert.equal(vectorStage.index, 'vector_index');
    assert.equal(vectorStage.limit, 12);
    assert.deepEqual(vectorStage.filter, {
      userId: 'usr_isolated',
      documentId: { $in: ['doc_a', 'doc_b'] },
    });
    assert.deepEqual(capturedPipeline[2], { $project: { embedding: 0 } });
  });

  it('falls back cleanly to local cosine + BM25 retrieval when Atlas Vector Search is not configured', async () => {
    let loadAllCalls = 0;
    const diagnostics: RetrievalDiagnosticEvent[] = [];

    const localChunks: DocumentChunk[] = [
      makeChunk({
        id: 'local_best',
        documentId: 'doc_local',
        userId: 'usr_local',
        pageNumber: 2,
        text: 'LoRA fine-tuning adapts frozen transformer weights efficiently.',
        embedding: [1, 0, 0],
      }),
      makeChunk({
        id: 'local_other',
        documentId: 'doc_local',
        userId: 'usr_local',
        pageNumber: 9,
        text: 'Unrelated appendix notes about formatting.',
        embedding: [0, 1, 0],
      }),
    ];

    const result = await retrieveRelevantChunks({
      userId: 'usr_local',
      query: 'LoRA fine-tuning weights',
      documentIds: ['doc_local'],
      mode: 'hybrid',
      topK: 2,
      deps: {
        embed: async () => [[1, 0, 0]],
        vectorSearch: async () => ({
          status: 'not_configured',
          hits: [],
          reason: 'MONGODB_VECTOR_INDEX is not configured.',
        }),
        loadAllChunks: async (userId, docIds) => {
          loadAllCalls++;
          assert.equal(userId, 'usr_local');
          assert.deepEqual(docIds, ['doc_local']);
          return localChunks;
        },
        onDiagnostic: (evt) => diagnostics.push(evt),
      },
    });

    assert.equal(loadAllCalls, 1);
    assert.equal(diagnostics.length, 0); // unconfigured is not an error
    assert.equal(result.metadata.usedAtlasVectorSearch, false);
    assert.equal(result.metadata.fallbackReason, undefined);
    assert.equal(result.metadata.searchedChunks, 2);
    assert.equal(result.citations[0].chunkId, 'local_best');
    assert.equal(result.citations[0].semanticScore, 1);
    assert.equal(result.citations[0].keywordScore, 1);
    assert.equal(result.citations[0].score, 1);
  });

  it('triggers observable sanitized fallback diagnostics when Atlas Vector Search errors', async () => {
    // 1. Verify executeAtlasVectorSearch sanitizes credentials in thrown errors
    const failingCollection: VectorSearchChunkCollection = {
      aggregate() {
        return {
          async toArray() {
            throw new Error(
              'Index vector_index missing on mongodb+srv://alice:supersecret@cluster0.example.mongodb.net/smart_research_assistant'
            );
          },
        };
      },
    };

    const atlasErr = await executeAtlasVectorSearch(failingCollection, {
      indexName: 'vector_index',
      userId: 'usr_err',
      queryEmbedding: [0.5, 0.5],
      limit: 10,
    });

    assert.equal(atlasErr.status, 'error');
    assert.equal(atlasErr.hits.length, 0);
    assert.ok(atlasErr.reason);
    assert.ok(!atlasErr.reason.includes('supersecret'));
    assert.ok(!atlasErr.reason.includes('alice'));
    assert.ok(!atlasErr.reason.includes('mongodb+srv://'));

    // 2. Verify retrieveRelevantChunks logs safe diagnostic and falls back to local cosine similarity
    const diagnostics: RetrievalDiagnosticEvent[] = [];
    let loadAllCalls = 0;

    const result = await retrieveRelevantChunks({
      userId: 'usr_err',
      query: 'retrieval latency',
      documentIds: ['doc_err'],
      mode: 'semantic',
      topK: 1,
      deps: {
        embed: async () => [[0, 1, 0]],
        vectorSearch: async () => atlasErr,
        loadAllChunks: async () => {
          loadAllCalls++;
          return [
            makeChunk({
              id: 'fallback_chunk',
              documentId: 'doc_err',
              userId: 'usr_err',
              pageNumber: 6,
              text: 'Measured retrieval latency across benchmark workloads.',
              embedding: [0, 1, 0],
            }),
          ];
        },
        onDiagnostic: (evt) => diagnostics.push(evt),
      },
    });

    assert.equal(loadAllCalls, 1);
    assert.equal(result.metadata.usedAtlasVectorSearch, false);
    assert.ok(result.metadata.fallbackReason);
    assert.ok(!result.metadata.fallbackReason.includes('supersecret'));
    assert.equal(result.citations.length, 1);
    assert.equal(result.citations[0].chunkId, 'fallback_chunk');

    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].event, 'atlas_vector_search_fallback');
    assert.equal(diagnostics[0].status, 'error');
    assert.equal(diagnostics[0].mode, 'semantic');
    assert.equal(diagnostics[0].hasDocumentFilter, true);
    assert.ok(!diagnostics[0].reason.includes('supersecret'));
  });

  it('preserves per-document balancing in Atlas Vector Search without calling loadAllChunks', async () => {
    let loadAllCalls = 0;
    const vectorQueries: Array<string[] | undefined> = [];

    const docAHits: AtlasVectorSearchHit[] = [
      { ...makeChunk({ id: 'a1', documentId: 'doc_a', pageNumber: 1, text: 'Paper A method.' }), vectorScore: 0.95 },
      { ...makeChunk({ id: 'a2', documentId: 'doc_a', pageNumber: 2, text: 'Paper A results.' }), vectorScore: 0.92 },
      { ...makeChunk({ id: 'a3', documentId: 'doc_a', pageNumber: 3, text: 'Paper A discussion.' }), vectorScore: 0.89 },
    ];
    const docBHits: AtlasVectorSearchHit[] = [
      { ...makeChunk({ id: 'b1', documentId: 'doc_b', pageNumber: 1, text: 'Paper B method.' }), vectorScore: 0.72 },
      { ...makeChunk({ id: 'b2', documentId: 'doc_b', pageNumber: 4, text: 'Paper B results.' }), vectorScore: 0.7 },
    ];

    const result = await retrieveRelevantChunks({
      userId: 'usr_compare',
      query: 'method results',
      documentIds: ['doc_a', 'doc_b'],
      mode: 'semantic',
      topK: 4,
      ensurePerDocument: true,
      deps: {
        embed: async () => [[1, 0, 0]],
        vectorSearch: async (params) => {
          vectorQueries.push(params.documentIds);
          if (params.documentIds?.length === 1 && params.documentIds[0] === 'doc_b') {
            return { status: 'ok', hits: docBHits };
          }
          // Global search returns only doc_a hits to test targeted per-document fill
          return { status: 'ok', hits: docAHits };
        },
        loadAllChunks: async () => {
          loadAllCalls++;
          throw new Error('loadAllChunks must not be called');
        },
      },
    });

    assert.equal(loadAllCalls, 0);
    assert.equal(result.metadata.usedAtlasVectorSearch, true);
    assert.equal(result.citations.filter((c) => c.documentId === 'doc_a').length, 2);
    assert.equal(result.citations.filter((c) => c.documentId === 'doc_b').length, 2);
    assert.deepEqual(vectorQueries, [['doc_a', 'doc_b'], ['doc_b']]);
  });
});
