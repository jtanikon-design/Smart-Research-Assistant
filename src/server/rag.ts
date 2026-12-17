import crypto from 'node:crypto';
import { extractText } from 'unpdf';
import type {
  DocumentChunk,
  ResearchDocument,
  ResearchSession,
  RetrievalMetadata,
  RetrievalMode,
  RetrievedCitation,
} from '../shared/types.ts';
import { embedTexts, extractStructuredPaperSummary } from './gemini.ts';
import {
  MAX_KEYWORD_CANDIDATES,
  getChunksForUser,
  normalizeDocumentIds,
  saveDocumentWithChunks,
  searchKeywordCandidateChunks,
  tryAtlasVectorSearch,
  type AtlasVectorSearchHit,
  type ChunkCandidate,
} from './store.ts';

export interface ExtractedPage {
  pageNumber: number;
  text: string;
}

export const MAX_CHUNKS_PER_DOCUMENT = 600;
export const CHUNK_SIZE = 950;
export const CHUNK_OVERLAP = 180;

export class DocumentTooLargeError extends Error {
  readonly maxChunks: number;
  readonly pageCount: number;
  readonly exceededAtPage: number;

  constructor(params: { maxChunks: number; pageCount: number; exceededAtPage: number }) {
    super(
      `This document is too large to process completely (exceeded the ${params.maxChunks}-chunk limit at page ${params.exceededAtPage} of ${params.pageCount}). Split the document into smaller parts and upload them separately so no content is lost.`
    );
    this.name = 'DocumentTooLargeError';
    this.maxChunks = params.maxChunks;
    this.pageCount = params.pageCount;
    this.exceededAtPage = params.exceededAtPage;
  }
}

export async function extractPagesFromUpload(params: {
  buffer: Buffer;
  filename: string;
  mimeType: string;
}): Promise<ExtractedPage[]> {
  const lower = params.filename.toLowerCase();
  const isPdf = params.mimeType === 'application/pdf' || lower.endsWith('.pdf');

  if (isPdf) {
    const headerSlice = params.buffer
      .subarray(0, Math.min(params.buffer.length, 1024))
      .toString('latin1');
    if (!headerSlice.includes('%PDF-')) {
      throw new Error('The uploaded file does not appear to be a valid PDF document.');
    }

    const result = await extractText(new Uint8Array(params.buffer), {
      mergePages: false,
    });
    const rawPages = Array.isArray(result.text) ? result.text : [String(result.text ?? '')];
    const pages: ExtractedPage[] = rawPages
      .map((text, idx) => ({
        pageNumber: idx + 1,
        text: cleanText(text),
      }))
      .filter((p) => p.text.length > 0);

    if (pages.length === 0) {
      throw new Error(
        'No extractable text was found in this PDF. Scanned image-only PDFs require OCR first.'
      );
    }
    return pages;
  }

  const rawText = cleanText(params.buffer.toString('utf8'));
  return splitRawTextIntoPages(rawText);
}

export function splitRawTextIntoPages(rawText: string): ExtractedPage[] {
  const cleaned = cleanText(rawText);
  if (!cleaned) {
    throw new Error('The document text is empty.');
  }
  const pageSize = 2600;
  const pages: ExtractedPage[] = [];
  let cursor = 0;
  let pageNumber = 1;

  while (cursor < cleaned.length) {
    let end = Math.min(cursor + pageSize, cleaned.length);
    if (end < cleaned.length) {
      const boundary = cleaned.lastIndexOf('\n', end);
      if (boundary > cursor + pageSize * 0.6) {
        end = boundary;
      }
    }
    const slice = cleaned.slice(cursor, end).trim();
    if (slice) {
      pages.push({ pageNumber, text: slice });
      pageNumber++;
    }
    cursor = end;
  }

  return pages;
}

function cleanText(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function buildOverlappingChunks(params: {
  pages: ExtractedPage[];
  documentId: string;
  userId: string;
  documentTitle: string;
  filename: string;
  maxChunks?: number;
}): Omit<DocumentChunk, 'embedding'>[] {
  const maxChunks = params.maxChunks ?? MAX_CHUNKS_PER_DOCUMENT;
  const chunks: Omit<DocumentChunk, 'embedding'>[] = [];
  let chunkIndex = 0;

  for (const page of params.pages) {
    const text = page.text.trim();
    if (!text) continue;
    let start = 0;

    while (start < text.length) {
      let end = Math.min(start + CHUNK_SIZE, text.length);

      if (end < text.length) {
        const sentenceBreak = Math.max(
          text.lastIndexOf('. ', end),
          text.lastIndexOf('.\n', end),
          text.lastIndexOf('? ', end),
          text.lastIndexOf('! ', end)
        );
        if (sentenceBreak > start + CHUNK_SIZE * 0.55) {
          end = sentenceBreak + 1;
        }
      }

      const slice = text.slice(start, end).trim();
      if (slice.length > 0) {
        if (chunks.length >= maxChunks) {
          throw new DocumentTooLargeError({
            maxChunks,
            pageCount: params.pages.length,
            exceededAtPage: page.pageNumber,
          });
        }
        chunks.push({
          id: crypto.randomUUID(),
          documentId: params.documentId,
          userId: params.userId,
          documentTitle: params.documentTitle,
          filename: params.filename,
          pageNumber: page.pageNumber,
          chunkIndex,
          text: slice,
        });
        chunkIndex++;
      }

      if (end >= text.length) break;
      start = Math.max(end - CHUNK_OVERLAP, start + 1);
    }
  }

  if (chunks.length === 0) {
    throw new Error('No indexable text chunks could be extracted from this document.');
  }

  return chunks;
}

export interface DocumentIngestionDeps {
  extractSummary?: typeof extractStructuredPaperSummary;
  embed?: typeof embedTexts;
  persist?: typeof saveDocumentWithChunks;
}

export async function ingestDocumentPages(params: {
  userId: string;
  filename: string;
  pages: ExtractedPage[];
  overrideTitle?: string;
  maxChunks?: number;
  deps?: DocumentIngestionDeps;
}): Promise<ResearchDocument> {
  const validPages = params.pages
    .map((p) => ({ pageNumber: p.pageNumber, text: cleanText(p.text) }))
    .filter((p) => p.text.length > 0);

  if (validPages.length === 0) {
    throw new Error('No extractable text was found in this document.');
  }

  const documentId = `doc_${crypto.randomUUID()}`;
  const provisionalTitle = params.overrideTitle?.trim() || params.filename;

  // Build and validate all chunks before invoking external AI services or writing to storage.
  // Throws DocumentTooLargeError if the document exceeds the safe chunk limit.
  const rawChunks = buildOverlappingChunks({
    pages: validPages,
    documentId,
    userId: params.userId,
    documentTitle: provisionalTitle,
    filename: params.filename,
    maxChunks: params.maxChunks,
  });

  const combinedText = validPages.map((p) => p.text).join('\n\n');
  const wordCount = combinedText.split(/\s+/).filter(Boolean).length;

  const extractSummary = params.deps?.extractSummary ?? extractStructuredPaperSummary;
  const embed = params.deps?.embed ?? embedTexts;
  const persist = params.deps?.persist ?? saveDocumentWithChunks;

  const extracted = await extractSummary(combinedText, params.filename);
  const title = params.overrideTitle?.trim() || extracted.title;

  const vectors = await embed(rawChunks.map((c) => c.text));
  if (vectors.length !== rawChunks.length) {
    throw new Error('Embedding generation failed: chunk and vector counts do not match.');
  }

  const chunks: DocumentChunk[] = rawChunks.map((chunk, i) => {
    const embedding = vectors[i];
    if (!Array.isArray(embedding) || embedding.length === 0) {
      throw new Error(`Embedding generation returned an empty vector for chunk ${i + 1}.`);
    }
    return {
      ...chunk,
      documentTitle: title,
      embedding,
    };
  });

  const bibtex = buildBibtexEntry({
    title,
    authors: extracted.authors,
    year: extracted.year,
    filename: params.filename,
  });

  const storedPageCount = new Set(chunks.map((c) => c.pageNumber)).size;
  const doc: ResearchDocument = {
    id: documentId,
    userId: params.userId,
    filename: params.filename,
    title,
    authors: extracted.authors,
    year: extracted.year,
    pageCount: storedPageCount,
    wordCount,
    chunkCount: chunks.length,
    status: 'indexed',
    summary: extracted.summary,
    bibtex,
    createdAt: new Date().toISOString(),
  };

  await persist(doc, chunks);
  return doc;
}

// --- Vector & BM25 Hybrid Scoring ---

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'with',
  'this',
  'from',
  'are',
  'was',
  'were',
  'have',
  'has',
  'what',
  'which',
  'when',
  'where',
  'how',
  'about',
  'into',
  'their',
  'there',
  'these',
  'those',
  'does',
  'between',
  'across',
  'paper',
  'papers',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

function computeBm25Scores(query: string, chunks: ChunkCandidate[]): Map<string, number> {
  const scores = new Map<string, number>();
  const queryTerms = tokenize(query);
  if (queryTerms.length === 0 || chunks.length === 0) {
    return scores;
  }

  const docTokens = chunks.map((c) => ({
    id: c.id,
    tokens: tokenize(`${c.documentTitle} ${c.text}`),
  }));

  const avgDocLen =
    docTokens.reduce((acc, d) => acc + d.tokens.length, 0) / Math.max(docTokens.length, 1);

  const docFreq = new Map<string, number>();
  for (const term of new Set(queryTerms)) {
    let df = 0;
    for (const d of docTokens) {
      if (d.tokens.includes(term)) df++;
    }
    docFreq.set(term, df);
  }

  const k1 = 1.5;
  const b = 0.75;
  const N = chunks.length;

  let maxScore = 0;
  for (const d of docTokens) {
    const tfMap = new Map<string, number>();
    for (const token of d.tokens) {
      tfMap.set(token, (tfMap.get(token) ?? 0) + 1);
    }

    let score = 0;
    for (const term of queryTerms) {
      const tf = tfMap.get(term) ?? 0;
      if (tf === 0) continue;
      const df = docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const numerator = tf * (k1 + 1);
      const denominator = tf + k1 * (1 - b + b * (d.tokens.length / Math.max(avgDocLen, 1)));
      score += idf * (numerator / denominator);
    }

    if (score > maxScore) maxScore = score;
    scores.set(d.id, score);
  }

  if (maxScore > 0) {
    for (const [id, score] of scores.entries()) {
      scores.set(id, score / maxScore);
    }
  }

  return scores;
}

export const MAX_VECTOR_CANDIDATES = 100;

export interface RetrievalDiagnosticEvent {
  event: 'atlas_vector_search_fallback';
  mode: RetrievalMode;
  status: 'error';
  reason: string;
  hasDocumentFilter: boolean;
}

export interface RetrievalDeps {
  embed?: typeof embedTexts;
  vectorSearch?: typeof tryAtlasVectorSearch;
  keywordSearch?: typeof searchKeywordCandidateChunks;
  loadAllChunks?: typeof getChunksForUser;
  onDiagnostic?: (event: RetrievalDiagnosticEvent) => void;
}

function defaultDiagnosticLogger(event: RetrievalDiagnosticEvent): void {
  console.warn(
    `[RAG Retrieval Diagnostics] Atlas $vectorSearch failed (mode=${event.mode}, hasDocumentFilter=${event.hasDocumentFilter}): ${event.reason}. Falling back to local cosine retrieval.`
  );
}

export async function retrieveRelevantChunks(params: {
  userId: string;
  query: string;
  documentIds?: string[];
  mode: RetrievalMode;
  topK?: number;
  ensurePerDocument?: boolean;
  deps?: RetrievalDeps;
}): Promise<{ citations: RetrievedCitation[]; metadata: RetrievalMetadata }> {
  const startedAt = Date.now();
  const topK = params.topK ?? 6;
  const scopedDocIds = normalizeDocumentIds(params.documentIds) ?? undefined;
  const perDocQuota =
    params.ensurePerDocument && scopedDocIds && scopedDocIds.length > 1
      ? Math.max(2, Math.floor(topK / scopedDocIds.length))
      : 0;

  const embed = params.deps?.embed ?? embedTexts;
  const vectorSearch = params.deps?.vectorSearch ?? tryAtlasVectorSearch;
  const keywordSearch = params.deps?.keywordSearch ?? searchKeywordCandidateChunks;
  const loadAllChunks = params.deps?.loadAllChunks ?? getChunksForUser;
  const onDiagnostic = params.deps?.onDiagnostic ?? defaultDiagnosticLogger;

  const vectorLimit = Math.min(
    MAX_VECTOR_CANDIDATES,
    Math.max(
      topK * 3,
      scopedDocIds && perDocQuota > 0 ? scopedDocIds.length * perDocQuota * 2 : 0,
      18
    )
  );
  const keywordLimit = Math.min(
    MAX_KEYWORD_CANDIDATES,
    Math.max(
      topK * 4,
      scopedDocIds && perDocQuota > 0 ? scopedDocIds.length * perDocQuota * 2 : 0,
      24
    )
  );

  const semanticMap = new Map<string, number>();
  let usedAtlasVectorSearch = false;
  let fallbackReason: string | undefined;
  let candidateChunks: ChunkCandidate[] = [];

  if (params.mode === 'keyword') {
    const queryTerms = tokenize(params.query);
    const candidateMap = new Map<string, ChunkCandidate>();

    const keywordHits = await keywordSearch({
      userId: params.userId,
      terms: queryTerms,
      documentIds: scopedDocIds,
      limit: keywordLimit,
    });
    for (const hit of keywordHits) {
      candidateMap.set(hit.id, hit);
    }

    if (perDocQuota > 0 && scopedDocIds) {
      for (const docId of scopedDocIds) {
        let count = 0;
        for (const chunk of candidateMap.values()) {
          if (chunk.documentId === docId) count++;
        }
        if (count < perDocQuota) {
          const extraHits = await keywordSearch({
            userId: params.userId,
            terms: queryTerms,
            documentIds: [docId],
            limit: perDocQuota,
          });
          for (const hit of extraHits) {
            if (!candidateMap.has(hit.id)) {
              candidateMap.set(hit.id, hit);
            }
          }
        }
      }
    }

    candidateChunks = Array.from(candidateMap.values());
  } else {
    // Execute Atlas Vector Search directly without loading the full chunk collection first.
    const [queryEmbedding] = await embed([params.query]);
    const atlasResult = await vectorSearch({
      userId: params.userId,
      queryEmbedding: queryEmbedding ?? [],
      documentIds: scopedDocIds,
      limit: vectorLimit,
    });

    if (atlasResult.status === 'ok') {
      usedAtlasVectorSearch = true;
      const candidateMap = new Map<string, ChunkCandidate>();

      const recordAtlasHits = (hits: AtlasVectorSearchHit[]) => {
        for (const hit of hits) {
          const existingScore = semanticMap.get(hit.id);
          if (existingScore === undefined || hit.vectorScore > existingScore) {
            semanticMap.set(hit.id, hit.vectorScore);
          }
          if (!candidateMap.has(hit.id)) {
            candidateMap.set(hit.id, hit);
          }
        }
      };

      recordAtlasHits(atlasResult.hits);

      // Preserve per-document coverage for multi-paper synthesis without loading all chunks.
      if (perDocQuota > 0 && scopedDocIds) {
        for (const docId of scopedDocIds) {
          let count = 0;
          for (const chunk of candidateMap.values()) {
            if (chunk.documentId === docId) count++;
          }
          if (count < perDocQuota) {
            const perDocResult = await vectorSearch({
              userId: params.userId,
              queryEmbedding: queryEmbedding ?? [],
              documentIds: [docId],
              limit: perDocQuota,
            });
            if (perDocResult.status === 'ok') {
              recordAtlasHits(perDocResult.hits);
            }
          }
        }
      }

      if (params.mode === 'hybrid') {
        const queryTerms = tokenize(params.query);
        if (queryTerms.length > 0) {
          const keywordHits = await keywordSearch({
            userId: params.userId,
            terms: queryTerms,
            documentIds: scopedDocIds,
            limit: keywordLimit,
          });
          for (const hit of keywordHits) {
            if (!candidateMap.has(hit.id)) {
              candidateMap.set(hit.id, hit);
            }
          }
        }
      }

      candidateChunks = Array.from(candidateMap.values());
    } else {
      // Explicit fallback when Atlas Vector Search is unconfigured or errored.
      if (atlasResult.status === 'error') {
        fallbackReason = atlasResult.reason || 'Atlas vector search failed.';
        onDiagnostic({
          event: 'atlas_vector_search_fallback',
          mode: params.mode,
          status: 'error',
          reason: fallbackReason,
          hasDocumentFilter: Boolean(scopedDocIds && scopedDocIds.length > 0),
        });
      }

      const localChunks = await loadAllChunks(params.userId, scopedDocIds);
      for (const chunk of localChunks) {
        const sim = cosineSimilarity(queryEmbedding ?? [], chunk.embedding);
        semanticMap.set(chunk.id, Math.max(0, sim));
      }
      candidateChunks = localChunks;
    }
  }

  if (candidateChunks.length === 0) {
    return {
      citations: [],
      metadata: {
        mode: params.mode,
        latencyMs: Date.now() - startedAt,
        searchedChunks: 0,
        usedAtlasVectorSearch,
        ...(fallbackReason ? { fallbackReason } : {}),
      },
    };
  }

  const keywordMap =
    params.mode === 'hybrid' || params.mode === 'keyword'
      ? computeBm25Scores(params.query, candidateChunks)
      : new Map<string, number>();

  const scored = candidateChunks.map((chunk) => {
    const semanticScore = semanticMap.get(chunk.id) ?? 0;
    const keywordScore = keywordMap.get(chunk.id) ?? 0;

    let combined = 0;
    if (params.mode === 'hybrid') {
      combined = 0.68 * semanticScore + 0.32 * keywordScore;
    } else if (params.mode === 'semantic') {
      combined = semanticScore;
    } else {
      combined = keywordScore;
    }

    return {
      chunk,
      score: combined,
      semanticScore,
      keywordScore,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  let selected: typeof scored = [];

  if (perDocQuota > 0 && scopedDocIds) {
    // Guarantee balanced coverage across every selected paper for comparison
    const seen = new Set<string>();

    for (const docId of scopedDocIds) {
      const docHits = scored.filter((item) => item.chunk.documentId === docId).slice(0, perDocQuota);
      for (const hit of docHits) {
        if (!seen.has(hit.chunk.id)) {
          seen.add(hit.chunk.id);
          selected.push(hit);
        }
      }
    }

    for (const hit of scored) {
      if (selected.length >= topK) break;
      if (!seen.has(hit.chunk.id)) {
        seen.add(hit.chunk.id);
        selected.push(hit);
      }
    }
  } else {
    selected = scored.slice(0, topK);
  }

  const citations: RetrievedCitation[] = selected.map((item, idx) => ({
    citationIndex: idx + 1,
    chunkId: item.chunk.id,
    documentId: item.chunk.documentId,
    documentTitle: item.chunk.documentTitle,
    filename: item.chunk.filename,
    pageNumber: item.chunk.pageNumber,
    snippet: item.chunk.text,
    score: Number(item.score.toFixed(3)),
    semanticScore: Number(item.semanticScore.toFixed(3)),
    keywordScore: Number(item.keywordScore.toFixed(3)),
  }));

  return {
    citations,
    metadata: {
      mode: params.mode,
      latencyMs: Date.now() - startedAt,
      searchedChunks: candidateChunks.length,
      usedAtlasVectorSearch,
      ...(fallbackReason ? { fallbackReason } : {}),
    },
  };
}

export function buildBibtexEntry(params: {
  title: string;
  authors: string[];
  year: string;
  filename: string;
}): string {
  const firstAuthorLast = (params.authors[0] ?? 'research')
    .split(/\s+/)
    .pop()
    ?.toLowerCase()
    .replace(/[^a-z0-9]/g, '') || 'paper';
  const titleWord =
    params.title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .split(/\s+/)
      .find((w) => w.length > 3) || 'study';
  const citeKey = `${firstAuthorLast}${params.year.replace(/[^0-9]/g, '') || '2026'}${titleWord}`;

  return `@article{${citeKey},
  title = {${params.title}},
  author = {${params.authors.join(' and ')}},
  year = {${params.year}},
  note = {Indexed from ${params.filename}}
}`;
}

export function formatSessionAsMarkdown(
  session: ResearchSession,
  documents: ResearchDocument[]
): string {
  const lines: string[] = [];
  lines.push(`# ${session.title}`);
  lines.push('');
  lines.push(`Exported on ${new Date().toISOString()}`);
  lines.push('');

  const scopedDocs =
    session.documentIds.length > 0
      ? documents.filter((d) => session.documentIds.includes(d.id))
      : documents;

  if (scopedDocs.length > 0) {
    lines.push('## Scope Papers');
    lines.push('');
    for (const doc of scopedDocs) {
      lines.push(`- **${doc.title}** (${doc.authors.join(', ')}, ${doc.year}) — ${doc.pageCount} pages`);
    }
    lines.push('');
  }

  lines.push('## Research Notes & Q&A');
  lines.push('');

  for (const msg of session.messages) {
    lines.push(msg.role === 'user' ? '### Question' : '### Grounded Answer');
    lines.push('');
    lines.push(msg.content);
    lines.push('');

    if (msg.citations && msg.citations.length > 0) {
      lines.push('**Sources Cited:**');
      for (const c of msg.citations) {
        lines.push(`- [${c.citationIndex}] ${c.documentTitle} (${c.filename}, p. ${c.pageNumber})`);
      }
      lines.push('');
    }
  }

  if (scopedDocs.length > 0) {
    lines.push('## BibTeX References');
    lines.push('');
    lines.push('```bibtex');
    lines.push(scopedDocs.map((d) => d.bibtex).join('\n\n'));
    lines.push('```');
    lines.push('');
  }

  return lines.join('\n');
}
