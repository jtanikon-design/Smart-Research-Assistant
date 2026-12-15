import { GoogleGenAI, Type } from '@google/genai';
import type {
  ChatMessage,
  PaperSummary,
  ResearchTaskMode,
  RetrievedCitation,
} from '../shared/types.ts';

let cachedClient: GoogleGenAI | null = null;
let cachedKey: string | undefined;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.'
    );
  }
  if (!cachedClient || cachedKey !== apiKey) {
    cachedKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      const isTransient =
        msg.includes('503') ||
        msg.includes('500') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('DEADLINE_EXCEEDED');
      if (!isTransient || attempt === maxAttempts) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 400 * Math.pow(2, attempt - 1)));
    }
  }
  throw lastError;
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const ai = getGeminiClient();
  const vectors: number[][] = [];
  const batchSize = 24;

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const response = await withRetry(() =>
      ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: batch,
      })
    );

    const embeddings = response.embeddings ?? [];
    if (embeddings.length !== batch.length) {
      throw new Error('Embedding service returned an unexpected number of vectors.');
    }

    for (const item of embeddings) {
      vectors.push(item.values ?? []);
    }
  }

  return vectors;
}

export interface ExtractedPaperMetadata {
  title: string;
  authors: string[];
  year: string;
  summary: PaperSummary;
}

export async function extractStructuredPaperSummary(
  sampleText: string,
  fallbackFilename: string
): Promise<ExtractedPaperMetadata> {
  const ai = getGeminiClient();
  const truncated = sampleText.slice(0, 18000);

  const response = await withRetry(() =>
    ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Analyze the following research document excerpt and extract structured bibliographic metadata and a concise scholarly breakdown. Only state facts grounded in the text. If authors or year are absent, return ["Unknown Author"] or "${new Date().getFullYear()}".

Filename: ${fallbackFilename}

Document Text:
${truncated}`,
      config: {
        systemInstruction:
          'You are a scholarly research librarian. Extract accurate structured metadata and summaries strictly grounded in the provided document text.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Full paper title.' },
            authors: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'List of author names.',
            },
            year: { type: Type.STRING, description: 'Four-digit publication year.' },
            abstract: {
              type: Type.STRING,
              description: '2-3 sentence summary of the paper objective and contribution.',
            },
            keyFindings: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '3 to 5 concrete key findings or empirical results.',
            },
            methodology: {
              type: Type.STRING,
              description: 'Concise summary of methods, models, or datasets used.',
            },
            limitations: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '2 to 4 limitations, constraints, or future work noted.',
            },
            keywords: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '4 to 6 concise research keywords.',
            },
          },
          required: [
            'title',
            'authors',
            'year',
            'abstract',
            'keyFindings',
            'methodology',
            'limitations',
            'keywords',
          ],
        },
      },
    })
  );

  const raw = (response.text ?? '').trim();
  const parsed = JSON.parse(raw) as {
    title?: string;
    authors?: string[];
    year?: string;
    abstract?: string;
    keyFindings?: string[];
    methodology?: string;
    limitations?: string[];
    keywords?: string[];
  };

  return {
    title: parsed.title?.trim() || fallbackFilename.replace(/\.[^.]+$/, ''),
    authors:
      Array.isArray(parsed.authors) && parsed.authors.length > 0
        ? parsed.authors.map((a) => String(a).trim()).filter(Boolean)
        : ['Unknown Author'],
    year: parsed.year?.trim() || String(new Date().getFullYear()),
    summary: {
      abstract: parsed.abstract?.trim() || 'No abstract could be extracted.',
      keyFindings: Array.isArray(parsed.keyFindings)
        ? parsed.keyFindings.map((s) => String(s).trim()).filter(Boolean)
        : [],
      methodology: parsed.methodology?.trim() || 'Not specified in the extracted text.',
      limitations: Array.isArray(parsed.limitations)
        ? parsed.limitations.map((s) => String(s).trim()).filter(Boolean)
        : [],
      keywords: Array.isArray(parsed.keywords)
        ? parsed.keywords.map((s) => String(s).trim()).filter(Boolean)
        : [],
    },
  };
}

function formatSourcesBlock(citations: RetrievedCitation[]): string {
  return citations
    .map(
      (c) =>
        `[${c.citationIndex}] Document: "${c.documentTitle}" (${c.filename}, p. ${c.pageNumber})\nExcerpt:\n${c.snippet}`
    )
    .join('\n\n---\n\n');
}

const TASK_MODE_ADDENDUM: Record<ResearchTaskMode, string> = {
  search:
    'Focus on directly answering the researcher’s question with concise, evidence-backed paragraphs and bullet points.',
  summarize:
    'Structure your answer as a scholarly summary with clear sections: ## Core Objective, ## Methodology, ## Key Findings, and ## Limitations, citing exact source numbers [1], [2].',
  citation:
    'Focus on bibliographic precision: provide cleanly formatted APA 7th, IEEE, and BibTeX citation entries alongside exact grounded quotes and page references [1], [2] from the retrieved sources.',
  report:
    'Produce a comprehensive, publication-ready Research Report with structured headings (## Executive Overview, ## Evidence & Methods, ## Comparative Analysis, ## Limitations & Gaps, ## Key Takeaways) citing every claim inline [1], [2].',
};

export async function streamGroundedAnswer(params: {
  question: string;
  citations: RetrievedCitation[];
  history: ChatMessage[];
  taskMode?: ResearchTaskMode;
  onDelta: (chunk: string) => void;
}): Promise<string> {
  const ai = getGeminiClient();
  const taskMode: ResearchTaskMode = params.taskMode ?? 'search';

  const recentHistory = params.history
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'Researcher' : 'Assistant'}: ${m.content.slice(0, 600)}`)
    .join('\n\n');

  const sourcesText = formatSourcesBlock(params.citations);

  const prompt = `${recentHistory ? `Prior Conversation Context:\n${recentHistory}\n\n` : ''}Retrieved Source Excerpts:
${sourcesText}

Researcher Request:
${params.question}`;

  const stream = await withRetry(() =>
    ai.models.generateContentStream({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        systemInstruction: `You are a rigorous academic research assistant answering questions strictly from the provided retrieved source excerpts.
Rules:
1. Ground every factual claim directly in the retrieved excerpts and cite them inline using square-bracket numbers like [1] or [2] immediately after the claim.
2. Never invent citations, numbers, datasets, or findings that are not present in the excerpts.
3. If the retrieved excerpts do not contain enough evidence to answer part or all of the question, state clearly: "The uploaded papers do not contain sufficient evidence to answer this."
4. Use crisp Markdown structure suited for an academic researcher.
5. Mode directive: ${TASK_MODE_ADDENDUM[taskMode]}`,
      },
    })
  );

  let fullText = '';
  for await (const chunk of stream) {
    const delta = chunk.text ?? '';
    if (delta) {
      fullText += delta;
      params.onDelta(delta);
    }
  }

  return fullText;
}

export async function streamPaperComparison(params: {
  paperTitles: string[];
  criteria: string[];
  focusQuestion: string;
  citations: RetrievedCitation[];
  onDelta: (chunk: string) => void;
}): Promise<string> {
  const ai = getGeminiClient();
  const sourcesText = formatSourcesBlock(params.citations);

  const prompt = `Papers Selected for Comparison:
${params.paperTitles.map((t, i) => `${i + 1}. ${t}`).join('\n')}

Comparison Criteria:
${params.criteria.map((c) => `- ${c}`).join('\n')}

${params.focusQuestion ? `Additional Focus: ${params.focusQuestion}\n\n` : ''}Retrieved Source Excerpts:
${sourcesText}`;

  const stream = await withRetry(() =>
    ai.models.generateContentStream({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        systemInstruction: `You are an expert research synthesis assistant comparing multiple academic papers strictly from the retrieved excerpts.
Rules:
1. Organize your synthesis clearly by each requested criterion using Markdown headings (## Criterion Name).
2. Contrast each paper explicitly under each criterion, highlighting agreements, trade-offs, and methodological differences.
3. Cite every claim inline with bracketed citation numbers like [1], [2].
4. End with a brief "## Synthesis & Takeaways" section.
5. Never fabricate data not present in the excerpts; note explicitly if a paper's excerpts omit a criterion.`,
      },
    })
  );

  let fullText = '';
  for await (const chunk of stream) {
    const delta = chunk.text ?? '';
    if (delta) {
      fullText += delta;
      params.onDelta(delta);
    }
  }

  return fullText;
}
