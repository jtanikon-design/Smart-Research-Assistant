import type { ArxivPaper } from '../shared/types.ts';

// Hardcoded allowlisted arXiv API endpoint (prevents SSRF)
const ARXIV_API_ENDPOINT = 'https://export.arxiv.org/api/query';

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block: string, tagName: string): string {
  const regex = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = block.match(regex);
  return match ? decodeXmlEntities(match[1]) : '';
}

function extractAllTags(block: string, tagName: string): string[] {
  const regex = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  const values: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(block)) !== null) {
    const cleaned = decodeXmlEntities(match[1]);
    if (cleaned) values.push(cleaned);
  }
  return values;
}

export async function searchArxivPapers(query: string, maxResults = 8): Promise<ArxivPaper[]> {
  const sanitizedQuery = query.trim().slice(0, 200);
  if (!sanitizedQuery) return [];

  const boundedLimit = Math.min(Math.max(Math.floor(maxResults), 1), 15);
  const url = new URL(ARXIV_API_ENDPOINT);
  url.searchParams.set('search_query', `all:${sanitizedQuery}`);
  url.searchParams.set('start', '0');
  url.searchParams.set('max_results', String(boundedLimit));
  url.searchParams.set('sortBy', 'relevance');
  url.searchParams.set('sortOrder', 'descending');

  const response = await fetch(url.toString(), {
    headers: {
      'User-Agent': 'SmartResearchAssistant/1.0 (academic-rag-workspace)',
      Accept: 'application/atom+xml',
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(`arXiv search failed with status ${response.status}.`);
  }

  const xml = await response.text();
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) ?? [];

  const papers: ArxivPaper[] = [];

  for (const entry of entries) {
    const idUrl = extractTag(entry, 'id');
    const arxivIdMatch = idUrl.match(/abs\/([0-9]+\.[0-9]+(?:v\d+)?|[a-z-]+\/\d+(?:v\d+)?)/i);
    const arxivId = arxivIdMatch?.[1] ?? '';
    const title = extractTag(entry, 'title');
    const summary = extractTag(entry, 'summary');
    const published = extractTag(entry, 'published');
    const year = published.slice(0, 4) || String(new Date().getFullYear());

    const authorBlocks = entry.match(/<author>[\s\S]*?<\/author>/gi) ?? [];
    const authors = authorBlocks
      .map((b) => extractTag(b, 'name'))
      .filter(Boolean);

    const categoryMatches = [...entry.matchAll(/<category[^>]*term="([^"]+)"/gi)].map((m) => m[1]);
    const categories = Array.from(new Set(categoryMatches)).slice(0, 4);

    if (!arxivId || !title) continue;

    papers.push({
      arxivId,
      title,
      authors: authors.length > 0 ? authors : ['Unknown Author'],
      year,
      published: published.slice(0, 10),
      summary,
      categories,
      absUrl: `https://arxiv.org/abs/${arxivId}`,
      pdfUrl: `https://arxiv.org/pdf/${arxivId}.pdf`,
    });
  }

  return papers;
}

export async function fetchArxivPaperPdfBuffer(arxivId: string): Promise<Buffer | null> {
  // Strict validation of arXiv ID format to prevent SSRF or path traversal
  const cleaned = arxivId.trim();
  if (!/^(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+\/\d{7}(?:v\d+)?)$/i.test(cleaned)) {
    throw new Error('Invalid arXiv paper identifier.');
  }

  const pdfUrl = `https://arxiv.org/pdf/${cleaned}.pdf`;
  try {
    const res = await fetch(pdfUrl, {
      headers: {
        'User-Agent': 'SmartResearchAssistant/1.0 (academic-rag-workspace)',
      },
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) return null;
    const contentLength = Number(res.headers.get('content-length') || '0');
    if (contentLength > 15 * 1024 * 1024) return null;

    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > 15 * 1024 * 1024) {
      return null;
    }
    return Buffer.from(arrayBuf);
  } catch {
    return null;
  }
}

export function extractArxivMetadataFallbackText(paper: ArxivPaper): string {
  return `Title: ${paper.title}
Authors: ${paper.authors.join(', ')}
Published: ${paper.published} (arXiv:${paper.arxivId})
Categories: ${paper.categories.join(', ')}

Abstract:
${paper.summary}

Source: ${paper.absUrl}`;
}

export { extractAllTags };
