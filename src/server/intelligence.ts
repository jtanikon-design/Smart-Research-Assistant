import { Type } from '@google/genai';
import type {
  ConsensusPoint,
  ContradictionPoint,
  DocumentChunk,
  LiteratureMatrixRow,
  MatrixCell,
  ResearchDocument,
  ResearchGap,
  RetrievedCitation,
} from '../shared/types.ts';
import { getGeminiClient } from './gemini.ts';

export async function extractMatrixRowForDocument(params: {
  doc: ResearchDocument;
  chunks: DocumentChunk[];
  columns: string[];
}): Promise<LiteratureMatrixRow> {
  const ai = getGeminiClient();

  const excerptBlock = params.chunks
    .slice(0, 14)
    .map((c) => `[Page ${c.pageNumber}] ${c.text}`)
    .join('\n\n')
    .slice(0, 20000);

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Extract concise structured values for each requested column from the following academic paper excerpts.
Every value MUST be grounded strictly in the provided text. If a column is not mentioned in the excerpts, set value to "Not reported" and confidence to "Not Reported".

Paper Title: ${params.doc.title}
Authors: ${params.doc.authors.join(', ')} (${params.doc.year})

Requested Columns:
${params.columns.map((c, idx) => `${idx + 1}. ${c}`).join('\n')}

Excerpts:
${excerptBlock}`,
    config: {
      systemInstruction:
        'You are a precision academic data extraction assistant. Extract short, scannable table cell values (under 22 words each) paired with the verbatim supporting quote and exact 1-based page number from the excerpts.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          cells: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                column: { type: Type.STRING },
                value: {
                  type: Type.STRING,
                  description: 'Concise table cell value (1-22 words) or "Not reported".',
                },
                evidenceQuote: {
                  type: Type.STRING,
                  description: 'Short verbatim quote from the paper supporting this cell.',
                },
                pageNumber: {
                  type: Type.INTEGER,
                  description: '1-based page number where the quote appears (1 if unknown).',
                },
                confidence: {
                  type: Type.STRING,
                  description: 'One of: Direct, Inferred, Not Reported',
                },
              },
              required: ['column', 'value', 'evidenceQuote', 'pageNumber', 'confidence'],
            },
          },
        },
        required: ['cells'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    cells?: Array<{
      column?: string;
      value?: string;
      evidenceQuote?: string;
      pageNumber?: number;
      confidence?: string;
    }>;
  };

  const rawCells = Array.isArray(parsed.cells) ? parsed.cells : [];

  const normalizedCells: MatrixCell[] = params.columns.map((col) => {
    const match = rawCells.find(
      (c) => (c.column ?? '').trim().toLowerCase() === col.toLowerCase()
    );
    const rawConf = match?.confidence ?? 'Not Reported';
    const confidence: MatrixCell['confidence'] =
      rawConf === 'Direct' || rawConf === 'Inferred' ? rawConf : 'Not Reported';

    return {
      column: col,
      value: match?.value?.trim() || 'Not reported',
      evidenceQuote: match?.evidenceQuote?.trim() || 'No verbatim excerpt located for this column.',
      pageNumber:
        typeof match?.pageNumber === 'number' && match.pageNumber >= 1
          ? Math.floor(match.pageNumber)
          : 1,
      confidence,
    };
  });

  return {
    documentId: params.doc.id,
    documentTitle: params.doc.title,
    authors: params.doc.authors,
    year: params.doc.year,
    cells: normalizedCells,
  };
}

export async function analyzeCorpusConsensusAndGaps(params: {
  docs: ResearchDocument[];
  citations: RetrievedCitation[];
  focusTopic?: string;
}): Promise<{
  consensus: ConsensusPoint[];
  contradictions: ContradictionPoint[];
  gaps: ResearchGap[];
}> {
  const ai = getGeminiClient();

  const docsOverview = params.docs
    .map(
      (d) =>
        `- "${d.title}" (${d.authors.slice(0, 2).join(', ')}, ${d.year})\n  Methodology: ${d.summary.methodology}\n  Limitations: ${d.summary.limitations.join('; ')}`
    )
    .join('\n');

  const excerpts = params.citations
    .map(
      (c) =>
        `[${c.citationIndex}] "${c.documentTitle}" (${c.filename}, p. ${c.pageNumber}):\n${c.snippet}`
    )
    .join('\n\n---\n\n');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Analyze these academic papers to identify:
1. Points of Consensus (where 2+ papers agree or reinforce a finding)
2. Contradictions & Tensions (where papers report conflicting findings, trade-offs, or divergent assumptions)
3. Research Gaps & Testable Hypotheses (concrete open problems left unanswered across these papers, with a specific follow-up hypothesis and experiment design)

${params.focusTopic ? `Research Focus Area: ${params.focusTopic}\n\n` : ''}Papers Included:
${docsOverview}

Numbered Evidence Excerpts:
${excerpts}`,
    config: {
      systemInstruction:
        'You are a senior scientific meta-analyst. Ground every consensus point, contradiction, and research gap strictly in the provided papers and numbered excerpts. Always reference valid citationNumbers from the excerpt list.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          consensus: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                topic: { type: Type.STRING },
                summary: { type: Type.STRING },
                supportingPapers: { type: Type.ARRAY, items: { type: Type.STRING } },
                citationNumbers: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              },
              required: ['topic', 'summary', 'supportingPapers', 'citationNumbers'],
            },
          },
          contradictions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                topic: { type: Type.STRING },
                paperA: { type: Type.STRING },
                claimA: { type: Type.STRING },
                paperB: { type: Type.STRING },
                claimB: { type: Type.STRING },
                possibleReason: { type: Type.STRING },
                citationNumbers: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              },
              required: [
                'topic',
                'paperA',
                'claimA',
                'paperB',
                'claimB',
                'possibleReason',
                'citationNumbers',
              ],
            },
          },
          gaps: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                gapDescription: { type: Type.STRING },
                proposedHypothesis: { type: Type.STRING },
                suggestedExperiment: { type: Type.STRING },
                sourcePapers: { type: Type.ARRAY, items: { type: Type.STRING } },
                citationNumbers: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              },
              required: [
                'title',
                'gapDescription',
                'proposedHypothesis',
                'suggestedExperiment',
                'sourcePapers',
                'citationNumbers',
              ],
            },
          },
        },
        required: ['consensus', 'contradictions', 'gaps'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    consensus?: ConsensusPoint[];
    contradictions?: ContradictionPoint[];
    gaps?: ResearchGap[];
  };

  return {
    consensus: Array.isArray(parsed.consensus) ? parsed.consensus : [],
    contradictions: Array.isArray(parsed.contradictions) ? parsed.contradictions : [],
    gaps: Array.isArray(parsed.gaps) ? parsed.gaps : [],
  };
}

export async function streamRelatedWorkOrReview(params: {
  mode: 'related_work' | 'peer_review';
  docs: ResearchDocument[];
  citations: RetrievedCitation[];
  topicOrDraft: string;
  onDelta: (delta: string) => void;
}): Promise<string> {
  const ai = getGeminiClient();

  const bibKeys = params.docs.map((d) => {
    const match = d.bibtex.match(/@\w+\{([^,]+),/);
    return `- "${d.title}" (${d.year}) -> LaTeX key: \\cite{${match?.[1] ?? 'ref'}}`;
  });

  const excerpts = params.citations
    .map(
      (c) =>
        `[${c.citationIndex}] "${c.documentTitle}" (${c.filename}, p. ${c.pageNumber}):\n${c.snippet}`
    )
    .join('\n\n---\n\n');

  const systemInstruction =
    params.mode === 'related_work'
      ? `You are an academic co-author writing a publication-grade Related Work section.
Rules:
1. Synthesize the selected papers thematically (group by approach/paradigm rather than paper-by-paper laundry lists).
2. Cite papers inline using BOTH their LaTeX key (e.g., \`\\cite{key}\`) and numbered evidence index (e.g., [1]).
3. Contrast prior work cleanly and end with a paragraph positioning the research gap.
4. Ground every claim strictly in the provided excerpts.`
      : `You are a rigorous top-tier conference peer reviewer (NeurIPS / ACL / ICML caliber).
Rules:
1. Evaluate the provided paper or draft critically and constructively across clear sections:
   - ## Summary & Contribution
   - ## Strengths
   - ## Major Weaknesses & Unsupported Claims
   - ## Missing Baselines & Literature Context
   - ## Actionable Revisions
2. Cross-reference claims against the numbered evidence excerpts from the library using inline citations [1], [2].
3. Be concrete, specific, and strictly grounded in the text.`;

  const prompt =
    params.mode === 'related_work'
      ? `Target Paper / Research Topic:\n${params.topicOrDraft || 'Synthesize the selected literature into a cohesive Related Work section.'}\n\nAvailable BibTeX Keys:\n${bibKeys.join('\n')}\n\nRetrieved Evidence Excerpts:\n${excerpts}`
      : `Target Draft / Review Focus:\n${params.topicOrDraft || 'Conduct a thorough peer review of the selected paper(s).'}\n\nLibrary Papers:\n${bibKeys.join('\n')}\n\nRetrieved Evidence Excerpts:\n${excerpts}`;

  const stream = await ai.models.generateContentStream({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: { systemInstruction },
  });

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
