import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CHUNK_OVERLAP,
  CHUNK_SIZE,
  DocumentTooLargeError,
  MAX_CHUNKS_PER_DOCUMENT,
  buildOverlappingChunks,
  extractPagesFromUpload,
  ingestDocumentPages,
} from './rag.ts';
import { persistDocumentAndChunks, type DocumentPersistenceCollections } from './store.ts';
import type { DocumentChunk, ResearchDocument } from '../shared/types.ts';

/**
 * Generates a valid, minimal multi-page PDF 1.4 buffer containing selectable text per page
 * so tests exercise real `unpdf` extraction without external fixture files.
 */
function buildSyntheticPdfBuffer(pageLines: string[][]): Buffer {
  const objects: string[] = [];
  const addObject = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const escapePdfText = (line: string): string =>
    line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

  // 1: Catalog, 2: Pages, 3: Font (Helvetica)
  const catalogId = addObject('');
  const pagesId = addObject('');
  const fontId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  const pageIds: number[] = [];

  for (const lines of pageLines) {
    const streamCommands: string[] = ['BT', '/F1 10 Tf', '36 760 Td', '12 TL'];
    for (let i = 0; i < lines.length; i++) {
      const escaped = escapePdfText(lines[i]);
      streamCommands.push(i === 0 ? `(${escaped}) Tj` : `T* (${escaped}) Tj`);
    }
    streamCommands.push('ET');
    const contentStream = streamCommands.join('\n');
    const contentId = addObject(
      `<< /Length ${Buffer.byteLength(contentStream, 'latin1')} >>\nstream\n${contentStream}\nendstream`
    );
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const offsets: number[] = [0];
  let byteOffset = chunks[0].length;

  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteOffset);
    const entry = Buffer.from(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`, 'latin1');
    chunks.push(entry);
    byteOffset += entry.length;
  }

  const xrefStart = byteOffset;
  const xrefLines = [`xref`, `0 ${objects.length + 1}`, `0000000000 65535 f `];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n `);
  }
  const trailer = [
    ...xrefLines,
    `trailer`,
    `<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>`,
    `startxref`,
    `${xrefStart}`,
    `%%EOF\n`,
  ].join('\n');

  chunks.push(Buffer.from(trailer, 'latin1'));
  return Buffer.concat(chunks);
}

function makeFakeSummaryExtractor() {
  let callCount = 0;
  const fn = async (_sampleText: string, filename: string) => {
    callCount++;
    return {
      title: `Title for ${filename}`,
      authors: ['Ada Lovelace'],
      year: '2026',
      summary: {
        abstract: 'Test abstract.',
        keyFindings: ['Finding 1'],
        methodology: 'Controlled evaluation.',
        limitations: ['Synthetic corpus'],
        keywords: ['testing', 'rag'],
      },
    };
  };
  return { fn, getCalls: () => callCount };
}

function makeFakeEmbedder() {
  let callCount = 0;
  const fn = async (texts: string[]) => {
    callCount++;
    return texts.map((_, i) => [0.1, 0.2, (i + 1) * 0.01]);
  };
  return { fn, getCalls: () => callCount };
}

function createInMemoryCollections(options?: {
  failChunkInsertAfter?: number;
  failDocumentInsert?: boolean;
}) {
  const docs: ResearchDocument[] = [];
  const chunks: DocumentChunk[] = [];

  const collections: DocumentPersistenceCollections = {
    documents: {
      async insertOne(doc) {
        if (options?.failDocumentInsert) {
          throw new Error('Simulated documents.insertOne failure');
        }
        docs.push(doc);
      },
      async deleteOne(filter) {
        for (let i = docs.length - 1; i >= 0; i--) {
          if (docs[i].userId === filter.userId && docs[i].id === filter.id) {
            docs.splice(i, 1);
          }
        }
      },
    },
    chunks: {
      async insertMany(batch) {
        if (typeof options?.failChunkInsertAfter === 'number') {
          chunks.push(...batch.slice(0, options.failChunkInsertAfter));
          throw new Error('Simulated partial chunks.insertMany failure');
        }
        chunks.push(...batch);
      },
      async deleteMany(filter) {
        for (let i = chunks.length - 1; i >= 0; i--) {
          if (chunks[i].userId === filter.userId && chunks[i].documentId === filter.documentId) {
            chunks.splice(i, 1);
          }
        }
      },
    },
  };

  return { collections, docs, chunks };
}

describe('PDF extraction, chunking, and document ingestion safeguards', () => {
  it('processes a multi-page PDF exceeding the old 120-chunk cap without discarding any later pages', async () => {
    // 45 pages * ~2,400 chars/page => ~150-180 chunks (exceeds old 120 cap, well under 600 limit)
    const totalPages = 45;
    const pdfPageLines: string[][] = [];
    for (let page = 1; page <= totalPages; page++) {
      const lines: string[] = [`PAGE_${page}_START_MARKER: Section ${page} empirical analysis.`];
      for (let s = 1; s <= 24; s++) {
        lines.push(
          `Page ${page} sentence ${s} reports reproducible benchmark measurements across transformer architectures.`
        );
      }
      lines.push(`PAGE_${page}_END_MARKER: Concluding observation for page ${page}.`);
      pdfPageLines.push(lines);
    }

    const pdfBuffer = buildSyntheticPdfBuffer(pdfPageLines);
    const pages = await extractPagesFromUpload({
      buffer: pdfBuffer,
      filename: 'long_survey.pdf',
      mimeType: 'application/pdf',
    });

    assert.equal(pages.length, totalPages);

    const summary = makeFakeSummaryExtractor();
    const embedder = makeFakeEmbedder();
    const store = createInMemoryCollections();

    const doc = await ingestDocumentPages({
      userId: 'usr_researcher_1',
      filename: 'long_survey.pdf',
      pages,
      deps: {
        extractSummary: summary.fn,
        embed: embedder.fn,
        persist: (d, c) => persistDocumentAndChunks(store.collections, d, c),
      },
    });

    assert.equal(doc.status, 'indexed');
    assert.equal(doc.pageCount, totalPages);
    assert.equal(doc.chunkCount, store.chunks.length);
    assert.ok(
      doc.chunkCount > 120 && doc.chunkCount <= MAX_CHUNKS_PER_DOCUMENT,
      `Expected chunkCount between 121 and ${MAX_CHUNKS_PER_DOCUMENT}, got ${doc.chunkCount}`
    );

    const expectedWordCount = pages
      .map((p) => p.text)
      .join('\n\n')
      .split(/\s+/)
      .filter(Boolean).length;
    assert.equal(doc.wordCount, expectedWordCount);
    assert.equal(store.docs.length, 1);

    // Confirm no later pages were silently discarded and page numbers are preserved
    for (let page = 1; page <= totalPages; page++) {
      const pageChunks = store.chunks.filter((c) => c.pageNumber === page);
      assert.ok(pageChunks.length >= 1, `Missing chunks for page ${page}`);
      const pageJoined = pageChunks.map((c) => c.text).join('\n');
      assert.ok(pageJoined.includes(`PAGE_${page}_START_MARKER`), `Missing start marker on page ${page}`);
      assert.ok(pageJoined.includes(`PAGE_${page}_END_MARKER`), `Missing end marker on page ${page}`);
    }

    // Confirm chunk overlap and sequential indexing are preserved on multi-chunk pages
    const page1Chunks = store.chunks.filter((c) => c.pageNumber === 1);
    assert.ok(page1Chunks.length >= 2, 'Expected multiple chunks on page 1');
    const tailOfFirst = page1Chunks[0].text.slice(-Math.min(80, CHUNK_OVERLAP));
    assert.ok(
      page1Chunks[1].text.includes(tailOfFirst.slice(0, 40)),
      'Expected overlapping text between consecutive chunks on the same page'
    );
    store.chunks.forEach((chunk, idx) => {
      assert.equal(chunk.chunkIndex, idx);
      assert.equal(chunk.userId, 'usr_researcher_1');
      assert.equal(chunk.documentId, doc.id);
      assert.ok(chunk.text.length <= CHUNK_SIZE);
    });
  });

  it('preserves short later pages instead of silently dropping slices under 40 characters', async () => {
    const pdfBuffer = buildSyntheticPdfBuffer([
      [
        'Page 1 introduces a full methodology paragraph with more than enough characters to span a normal chunk.',
      ],
      ['Appendix B: End.'],
    ]);

    const pages = await extractPagesFromUpload({
      buffer: pdfBuffer,
      filename: 'short_appendix.pdf',
      mimeType: 'application/pdf',
    });

    assert.equal(pages.length, 2);

    const chunks = buildOverlappingChunks({
      pages,
      documentId: 'doc_short',
      userId: 'usr_1',
      documentTitle: 'Short Appendix Paper',
      filename: 'short_appendix.pdf',
    });

    assert.equal(chunks.length, 2);
    assert.equal(chunks[1].pageNumber, 2);
    assert.ok(chunks[1].text.includes('Appendix B: End.'));
  });

  it('rejects a PDF exceeding MAX_CHUNKS_PER_DOCUMENT without calling AI services or saving partial records', async () => {
    // 170 pages * ~3,000 chars/page => >600 chunks (exceeds MAX_CHUNKS_PER_DOCUMENT)
    const totalPages = 170;
    const pdfPageLines: string[][] = [];
    for (let page = 1; page <= totalPages; page++) {
      const lines: string[] = [];
      for (let s = 1; s <= 32; s++) {
        lines.push(
          `Oversized PDF page ${page} sentence ${s} contains detailed experimental evaluation metrics and ablation results.`
        );
      }
      pdfPageLines.push(lines);
    }

    const pdfBuffer = buildSyntheticPdfBuffer(pdfPageLines);
    const pages = await extractPagesFromUpload({
      buffer: pdfBuffer,
      filename: 'massive_thesis.pdf',
      mimeType: 'application/pdf',
    });

    assert.equal(pages.length, totalPages);

    const summary = makeFakeSummaryExtractor();
    const embedder = makeFakeEmbedder();
    const store = createInMemoryCollections();

    await assert.rejects(
      () =>
        ingestDocumentPages({
          userId: 'usr_researcher_2',
          filename: 'massive_thesis.pdf',
          pages,
          deps: {
            extractSummary: summary.fn,
            embed: embedder.fn,
            persist: (d, c) => persistDocumentAndChunks(store.collections, d, c),
          },
        }),
      (error: unknown) => {
        assert.ok(error instanceof DocumentTooLargeError);
        assert.equal(error.maxChunks, MAX_CHUNKS_PER_DOCUMENT);
        assert.equal(error.pageCount, totalPages);
        assert.ok(error.message.includes(`${MAX_CHUNKS_PER_DOCUMENT}-chunk limit`));
        assert.ok(error.message.includes('too large to process completely'));
        return true;
      }
    );

    assert.equal(summary.getCalls(), 0, 'Summary model must not be called for oversized documents');
    assert.equal(embedder.getCalls(), 0, 'Embeddings must not be called for oversized documents');
    assert.equal(store.docs.length, 0, 'No document record may be saved');
    assert.equal(store.chunks.length, 0, 'No chunks may be saved');
  });

  it('rejects non-PDF files masquerading with a .pdf extension', async () => {
    const fakePdf = Buffer.from('Not actually a PDF file at all.', 'utf8');
    await assert.rejects(
      () =>
        extractPagesFromUpload({
          buffer: fakePdf,
          filename: 'spoofed.pdf',
          mimeType: 'application/pdf',
        }),
      /valid PDF document/i
    );
  });

  it('leaves no partial records when embedding generation fails or returns empty vectors', async () => {
    const pdfBuffer = buildSyntheticPdfBuffer([
      ['Page 1 discusses neural retrieval benchmarks and citation accuracy across datasets.'],
      ['Page 2 discusses error analysis and reproducibility protocols.'],
    ]);
    const pages = await extractPagesFromUpload({
      buffer: pdfBuffer,
      filename: 'embed_fail.pdf',
      mimeType: 'application/pdf',
    });

    const summary = makeFakeSummaryExtractor();
    const store = createInMemoryCollections();

    await assert.rejects(
      () =>
        ingestDocumentPages({
          userId: 'usr_fail_embed',
          filename: 'embed_fail.pdf',
          pages,
          deps: {
            extractSummary: summary.fn,
            embed: async () => [[0.1, 0.2], []],
            persist: (d, c) => persistDocumentAndChunks(store.collections, d, c),
          },
        }),
      /empty vector/i
    );

    assert.equal(store.docs.length, 0);
    assert.equal(store.chunks.length, 0);
  });

  it('rolls back partially inserted chunks when chunks.insertMany fails without touching other users', async () => {
    const store = createInMemoryCollections({ failChunkInsertAfter: 2 });

    // Pre-existing data belonging to another user must remain untouched on rollback
    store.docs.push({
      id: 'doc_other_user',
      userId: 'usr_other',
      filename: 'other.pdf',
      title: 'Other Paper',
      authors: ['Author'],
      year: '2026',
      pageCount: 1,
      wordCount: 20,
      chunkCount: 1,
      status: 'indexed',
      summary: {
        abstract: 'Other',
        keyFindings: [],
        methodology: 'Other',
        limitations: [],
        keywords: [],
      },
      bibtex: '@article{other2026}',
      createdAt: new Date().toISOString(),
    });
    store.chunks.push({
      id: 'chunk_other',
      documentId: 'doc_other_user',
      userId: 'usr_other',
      documentTitle: 'Other Paper',
      filename: 'other.pdf',
      pageNumber: 1,
      chunkIndex: 0,
      text: 'Other user chunk.',
      embedding: [0.5],
    });

    const pdfBuffer = buildSyntheticPdfBuffer([
      ['Page 1 text about retrieval.'],
      ['Page 2 text about ranking.'],
      ['Page 3 text about evaluation.'],
    ]);
    const pages = await extractPagesFromUpload({
      buffer: pdfBuffer,
      filename: 'partial_chunk_fail.pdf',
      mimeType: 'application/pdf',
    });

    await assert.rejects(
      () =>
        ingestDocumentPages({
          userId: 'usr_target',
          filename: 'partial_chunk_fail.pdf',
          pages,
          deps: {
            extractSummary: makeFakeSummaryExtractor().fn,
            embed: makeFakeEmbedder().fn,
            persist: (d, c) => persistDocumentAndChunks(store.collections, d, c),
          },
        }),
      /Simulated partial chunks\.insertMany failure/
    );

    assert.equal(store.docs.filter((d) => d.userId === 'usr_target').length, 0);
    assert.equal(store.chunks.filter((c) => c.userId === 'usr_target').length, 0);
    assert.equal(store.docs.filter((d) => d.userId === 'usr_other').length, 1);
    assert.equal(store.chunks.filter((c) => c.userId === 'usr_other').length, 1);
  });

  it('rolls back all inserted chunks when documents.insertOne fails', async () => {
    const store = createInMemoryCollections({ failDocumentInsert: true });

    const pdfBuffer = buildSyntheticPdfBuffer([
      ['Page 1 text for atomic rollback test.'],
      ['Page 2 text for atomic rollback test.'],
    ]);
    const pages = await extractPagesFromUpload({
      buffer: pdfBuffer,
      filename: 'doc_insert_fail.pdf',
      mimeType: 'application/pdf',
    });

    await assert.rejects(
      () =>
        ingestDocumentPages({
          userId: 'usr_target_2',
          filename: 'doc_insert_fail.pdf',
          pages,
          deps: {
            extractSummary: makeFakeSummaryExtractor().fn,
            embed: makeFakeEmbedder().fn,
            persist: (d, c) => persistDocumentAndChunks(store.collections, d, c),
          },
        }),
      /Simulated documents\.insertOne failure/
    );

    assert.equal(store.docs.length, 0, 'No document record may remain after insertOne failure');
    assert.equal(store.chunks.length, 0, 'No orphaned chunks may remain after insertOne failure');
  });
});
