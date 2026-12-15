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
import { embedTexts } from './gemini.ts';
import { getChunksForUser, tryAtlasVectorSearch } from './store.ts';

export interface ExtractedPage {
  pageNumber: number;
  text: string;
}

const MAX_CHUNKS_PER_DOCUMENT = 120;
const CHUNK_SIZE = 950;
const CHUNK_OVERLAP = 180;

export async function extractPagesFromUpload(params: {
  buffer: Buffer;
  filename: string;
  mimeType: string;
}): Promise<ExtractedPage[]> {
  const lower = params.filename.toLowerCase();
  const isPdf = params.mimeType === 'application/pdf' || lower.endsWith('.pdf');

  if (isPdf) {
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
}): Omit<DocumentChunk, 'embedding'>[] {
  const chunks: Omit<DocumentChunk, 'embedding'>[] = [];
  let chunkIndex = 0;

  for (const page of params.pages) {
    const text = page.text;
    let start = 0;

    while (start < text.length && chunks.length < MAX_CHUNKS_PER_DOCUMENT) {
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
      if (slice.length >= 40 || (chunks.length === 0 && slice.length > 0)) {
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

  return chunks;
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

function computeBm25Scores(query: string, chunks: DocumentChunk[]): Map<string, number> {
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

export async function retrieveRelevantChunks(params: {
  userId: string;
  query: string;
  documentIds?: string[];
  mode: RetrievalMode;
  topK?: number;
  ensurePerDocument?: boolean;
}): Promise<{ citations: RetrievedCitation[]; metadata: RetrievalMetadata }> {
  const startedAt = Date.now();
  const topK = params.topK ?? 6;
  const chunks = await getChunksForUser(params.userId, params.documentIds);

  if (chunks.length === 0) {
    return {
      citations: [],
      metadata: {
        mode: params.mode,
        latencyMs: Date.now() - startedAt,
        searchedChunks: 0,
        usedAtlasVectorSearch: false,
      },
    };
  }

  const semanticMap = new Map<string, number>();
  let usedAtlasVectorSearch = false;

  if (params.mode === 'hybrid' || params.mode === 'semantic') {
    const [queryEmbedding] = await embedTexts([params.query]);

    const atlasHits = await tryAtlasVectorSearch({
      userId: params.userId,
      queryEmbedding,
      documentIds: params.documentIds,
      limit: Math.max(topK * 3, 18),
    });

    if (atlasHits && atlasHits.length > 0) {
      usedAtlasVectorSearch = true;
      for (const hit of atlasHits) {
        semanticMap.set(hit.id, hit.vectorScore);
      }
    } else {
      for (const chunk of chunks) {
        const sim = cosineSimilarity(queryEmbedding, chunk.embedding);
        semanticMap.set(chunk.id, Math.max(0, sim));
      }
    }
  }

  const keywordMap =
    params.mode === 'hybrid' || params.mode === 'keyword'
      ? computeBm25Scores(params.query, chunks)
      : new Map<string, number>();

  const scored = chunks.map((chunk) => {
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

  if (params.ensurePerDocument && params.documentIds && params.documentIds.length > 1) {
    // Guarantee balanced coverage across every selected paper for comparison
    const perDocQuota = Math.max(2, Math.floor(topK / params.documentIds.length));
    const seen = new Set<string>();

    for (const docId of params.documentIds) {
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
      searchedChunks: chunks.length,
      usedAtlasVectorSearch,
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
