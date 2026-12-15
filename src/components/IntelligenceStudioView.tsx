import { useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  Columns2,
  Compass,
  Copy,
  Download,
  FilePenLine,
  GitCompareArrows,
  Lightbulb,
  Plus,
  Scale,
  Table2,
  Upload,
  X,
} from 'lucide-react';
import {
  downloadTextFile,
  generateLiteratureMatrix,
  runCorpusAnalysis,
  streamReviewOrDraft,
} from '../lib/api.ts';
import type {
  CorpusAnalysisResult,
  LiteratureMatrixResult,
  LiteratureMatrixRow,
  MatrixCell,
  ResearchDocument,
  RetrievalMetadata,
  RetrievedCitation,
} from '../shared/types.ts';
import { CompareView } from './CompareView.tsx';
import { MarkdownRenderer } from './MarkdownRenderer.tsx';
import { ResearchOrb } from './ResearchOrb.tsx';
import { SourceInspector } from './SourceInspector.tsx';

interface IntelligenceStudioViewProps {
  documents: ResearchDocument[];
  onOpenUpload: () => void;
  onOpenDiscover: () => void;
}

type StudioTab = 'matrix' | 'analysis' | 'compare' | 'review';

const DEFAULT_MATRIX_COLUMNS = [
  'Method / Model',
  'Dataset',
  'Primary Metric',
  'Sample / Scale',
  'Key Limitation',
];

function escapeCsvCell(value: string): string {
  const sanitized = value.replace(/\r?\n/g, ' ').trim();
  if (/[",]/.test(sanitized)) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

export function IntelligenceStudioView({
  documents,
  onOpenUpload,
  onOpenDiscover,
}: IntelligenceStudioViewProps) {
  const [activeTab, setActiveTab] = useState<StudioTab>('matrix');

  // --- Shared Paper Selection State ---
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);

  useEffect(() => {
    setSelectedDocIds((prev) => {
      const valid = prev.filter((id) => documents.some((d) => d.id === id));
      if (valid.length > 0) return valid;
      return documents.slice(0, Math.min(6, documents.length)).map((d) => d.id);
    });
  }, [documents]);

  const toggleDoc = (id: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  // --- Tab 1: Literature Matrix State ---
  const [matrixColumns, setMatrixColumns] = useState<string[]>(DEFAULT_MATRIX_COLUMNS);
  const [newColumnName, setNewColumnName] = useState('');
  const [matrixResult, setMatrixResult] = useState<LiteratureMatrixResult | null>(null);
  const [isExtractingMatrix, setIsExtractingMatrix] = useState(false);
  const [matrixError, setMatrixError] = useState<string | null>(null);
  const [inspectedCell, setInspectedCell] = useState<{
    row: LiteratureMatrixRow;
    cell: MatrixCell;
  } | null>(null);

  // --- Tab 2: Consensus, Contradictions & Research Gaps State ---
  const [analysisFocus, setAnalysisFocus] = useState('');
  const [analysisResult, setAnalysisResult] = useState<CorpusAnalysisResult | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [analysisActiveCitation, setAnalysisActiveCitation] = useState<number | null>(null);
  const [isAnalysisSourcesOpen, setIsAnalysisSourcesOpen] = useState(false);

  // --- Tab 4: Related Work & Peer Review State ---
  const [reviewMode, setReviewMode] = useState<'related_work' | 'peer_review'>('related_work');
  const [topicOrDraft, setTopicOrDraft] = useState('');
  const [reviewOutput, setReviewOutput] = useState('');
  const [reviewCitations, setReviewCitations] = useState<RetrievedCitation[]>([]);
  const [reviewRetrieval, setReviewRetrieval] = useState<RetrievalMetadata | undefined>();
  const [reviewActiveCitation, setReviewActiveCitation] = useState<number | null>(null);
  const [isReviewSourcesOpen, setIsReviewSourcesOpen] = useState(false);
  const [isStreamingReview, setIsStreamingReview] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [copiedReview, setCopiedReview] = useState(false);

  // --- Matrix Handlers ---
  const addMatrixColumn = () => {
    const trimmed = newColumnName.trim();
    if (!trimmed || matrixColumns.includes(trimmed) || matrixColumns.length >= 8) return;
    setMatrixColumns((prev) => [...prev, trimmed]);
    setNewColumnName('');
  };

  const removeMatrixColumn = (col: string) => {
    if (matrixColumns.length <= 1) return;
    setMatrixColumns((prev) => prev.filter((c) => c !== col));
  };

  const handleExtractMatrix = async () => {
    if (selectedDocIds.length === 0 || matrixColumns.length === 0 || isExtractingMatrix) return;
    setMatrixError(null);
    setInspectedCell(null);
    setIsExtractingMatrix(true);
    try {
      const result = await generateLiteratureMatrix({
        documentIds: selectedDocIds,
        columns: matrixColumns,
      });
      setMatrixResult(result);
    } catch (err) {
      setMatrixError(err instanceof Error ? err.message : 'Failed to extract literature matrix.');
    } finally {
      setIsExtractingMatrix(false);
    }
  };

  const handleExportMatrixCsv = () => {
    if (!matrixResult) return;
    const header = [
      'Paper',
      'Authors',
      'Year',
      ...matrixResult.columns.flatMap((col) => [col, `${col} (Page)`, `${col} (Evidence Quote)`]),
    ];
    const lines = [header.map(escapeCsvCell).join(',')];

    for (const row of matrixResult.rows) {
      const cols: string[] = [row.documentTitle, row.authors.join('; '), row.year];
      for (const colName of matrixResult.columns) {
        const cell = row.cells.find((c) => c.column === colName);
        cols.push(cell?.value ?? 'Not reported');
        cols.push(cell?.pageNumber ? `p. ${cell.pageNumber}` : '');
        cols.push(cell?.evidenceQuote ?? '');
      }
      lines.push(cols.map(escapeCsvCell).join(','));
    }

    downloadTextFile('literature_matrix.csv', lines.join('\n'), 'text/csv');
  };

  // --- Consensus & Gaps Handlers ---
  const handleRunAnalysis = async () => {
    if (selectedDocIds.length < 2 || isAnalyzing) return;
    setAnalysisError(null);
    setAnalysisActiveCitation(null);
    setIsAnalyzing(true);
    try {
      const result = await runCorpusAnalysis({
        documentIds: selectedDocIds,
        focusTopic: analysisFocus.trim() || undefined,
      });
      setAnalysisResult(result);
    } catch (err) {
      setAnalysisError(err instanceof Error ? err.message : 'Failed to analyze corpus.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleExportAnalysis = () => {
    if (!analysisResult) return;
    const sections: string[] = ['# Consensus, Contradictions & Research Gaps\n'];

    sections.push('## Points of Consensus\n');
    for (const item of analysisResult.consensus) {
      const refs = item.citationNumbers.map((n) => `[${n}]`).join(' ');
      sections.push(`### ${item.topic} ${refs}\n${item.summary}\n`);
      if (item.supportingPapers.length > 0) {
        sections.push(`Supporting papers: ${item.supportingPapers.join(', ')}\n`);
      }
    }

    sections.push('\n## Contradictions & Methodological Tensions\n');
    for (const item of analysisResult.contradictions) {
      const refs = item.citationNumbers.map((n) => `[${n}]`).join(' ');
      sections.push(
        `### ${item.topic} ${refs}\n- **${item.paperA}**: ${item.claimA}\n- **${item.paperB}**: ${item.claimB}\n- **Why they diverge**: ${item.possibleReason}\n`
      );
    }

    sections.push('\n## Research Gaps & Testable Hypotheses\n');
    for (const item of analysisResult.gaps) {
      const refs = item.citationNumbers.map((n) => `[${n}]`).join(' ');
      sections.push(
        `### ${item.title} ${refs}\n${item.gapDescription}\n\n- **Proposed Hypothesis**: ${item.proposedHypothesis}\n- **Suggested Experiment**: ${item.suggestedExperiment}\n`
      );
    }

    if (analysisResult.citations.length > 0) {
      sections.push('\n## Cited Passages\n');
      for (const c of analysisResult.citations) {
        sections.push(`- [${c.citationIndex}] ${c.documentTitle} (${c.filename}, p. ${c.pageNumber})`);
      }
    }

    downloadTextFile('corpus_consensus_and_gaps.md', sections.join('\n'));
  };

  // --- Review & Draft Handlers ---
  const handleRunReviewOrDraft = async () => {
    if (selectedDocIds.length === 0 || isStreamingReview) return;
    setReviewError(null);
    setReviewOutput('');
    setReviewCitations([]);
    setReviewRetrieval(undefined);
    setReviewActiveCitation(null);
    setIsStreamingReview(true);

    try {
      await streamReviewOrDraft({
        mode: reviewMode,
        documentIds: selectedDocIds,
        topicOrDraft: topicOrDraft.trim(),
        onSources: (data) => {
          setReviewCitations(data.citations);
          setReviewRetrieval(data.retrieval);
        },
        onDelta: (delta) => {
          setReviewOutput((prev) => prev + delta);
        },
        onDone: (data) => {
          setReviewOutput(data.content);
          setReviewCitations(data.citations);
          setReviewRetrieval(data.retrieval);
        },
        onError: (msg) => {
          setReviewError(msg);
        },
      });
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : 'Generation failed.');
    } finally {
      setIsStreamingReview(false);
    }
  };

  const handleCopyReview = async () => {
    if (!reviewOutput) return;
    try {
      await navigator.clipboard.writeText(reviewOutput);
      setCopiedReview(true);
      setTimeout(() => setCopiedReview(false), 1800);
    } catch {
      // Clipboard blocked in some iframe contexts
    }
  };

  const handleExportReview = () => {
    if (!reviewOutput) return;
    const filename =
      reviewMode === 'related_work' ? 'related_work_draft.md' : 'peer_reviewer_critique.md';
    downloadTextFile(filename, reviewOutput);
  };

  const tabs: { id: StudioTab; label: string; icon: typeof Table2 }[] = [
    { id: 'matrix', label: 'Literature Matrix', icon: Table2 },
    { id: 'analysis', label: 'Consensus & Gaps', icon: Scale },
    { id: 'compare', label: 'Compare Papers', icon: Columns2 },
    { id: 'review', label: 'Review & Draft', icon: FilePenLine },
  ];

  const renderEmptyState = (minRequired: number, heading: string, description: string) => (
    <div className="flex-1 flex flex-col items-center justify-center px-6 py-16 text-center">
      <Table2 className="w-8 h-8 text-slate-300 mb-3" />
      <h2 className="text-lg font-semibold text-[#111318]">{heading}</h2>
      <p className="text-sm text-slate-500 mt-1.5 max-w-md leading-relaxed">{description}</p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={onOpenUpload}
          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
        >
          <Upload className="w-4 h-4" />
          Upload Paper ({documents.length}/{minRequired})
        </button>
        <button
          type="button"
          onClick={onOpenDiscover}
          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-[#111318] bg-white border border-slate-200 hover:border-slate-300 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
        >
          <Compass className="w-4 h-4 text-[#E5482E]" />
          Discover on arXiv
        </button>
      </div>
    </div>
  );

  const renderPaperSelector = (subtitle: string) => (
    <div>
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-[#111318]">Select Library Papers</h2>
          <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() =>
            setSelectedDocIds(
              selectedDocIds.length === documents.length ? [] : documents.map((d) => d.id)
            )
          }
          className="text-xs font-medium text-[#E5482E] hover:underline whitespace-nowrap cursor-pointer"
        >
          {selectedDocIds.length === documents.length ? 'Clear all' : 'Select all'}
        </button>
      </div>
      <div className="mt-3 divide-y divide-slate-100 border border-slate-200/90 rounded-xl overflow-hidden max-h-56 overflow-y-auto">
        {documents.map((doc) => {
          const checked = selectedDocIds.includes(doc.id);
          return (
            <label
              key={doc.id}
              className={`flex items-center justify-between gap-3 px-3.5 sm:px-4 py-2.5 text-sm cursor-pointer transition-colors ${
                checked ? 'bg-[#FFF5F2]' : 'hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleDoc(doc.id)}
                  className="w-4 h-4 accent-[#E5482E] rounded cursor-pointer shrink-0"
                />
                <span className="font-medium text-[#111318] truncate">{doc.title}</span>
              </div>
              <span className="text-xs font-mono text-slate-500 tabular-nums shrink-0">
                {doc.year} · {doc.pageCount}p
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );

  const renderCellEvidenceBody = (
    inspected: { row: LiteratureMatrixRow; cell: MatrixCell },
    onClose?: () => void
  ) => (
    <aside className="flex flex-col h-full bg-white border-l border-slate-200/90">
      <div className="flex items-center justify-between px-5 h-14 border-b border-slate-200/80 shrink-0">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[#111318]">Cell Evidence</h2>
          <p className="text-[11px] font-mono text-slate-500 tabular-nums truncate mt-0.5">
            {inspected.cell.column} · p. {inspected.cell.pageNumber || 1}
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cell inspector"
            className="p-1.5 text-slate-400 hover:text-[#111318] rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        <div>
          <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400">Paper</p>
          <h3 className="text-sm font-semibold text-[#111318] mt-1 leading-snug">
            {inspected.row.documentTitle}
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            {inspected.row.authors.slice(0, 3).join(', ')}
            {inspected.row.authors.length > 3 ? ' et al.' : ''} · {inspected.row.year}
          </p>
        </div>

        <div className="pt-4 border-t border-slate-100">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
              Extracted Value
            </p>
            <span
              className={`text-[11px] font-mono ${
                inspected.cell.confidence === 'Direct'
                  ? 'text-emerald-700'
                  : inspected.cell.confidence === 'Inferred'
                    ? 'text-amber-700'
                    : 'text-slate-400'
              }`}
            >
              {inspected.cell.confidence}
            </span>
          </div>
          <p className="text-sm font-medium text-[#111318] mt-1.5 leading-relaxed">
            {inspected.cell.value}
          </p>
        </div>

        <div className="pt-4 border-t border-slate-100">
          <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400 mb-2">
            Verbatim Quote · Page {inspected.cell.pageNumber || 1}
          </p>
          <div className="bg-slate-50/90 border border-slate-200/80 rounded-xl p-4 text-[13px] leading-relaxed text-slate-700 whitespace-pre-wrap">
            “{inspected.cell.evidenceQuote || 'No direct passage quote found.'}”
          </div>
        </div>
      </div>
    </aside>
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Studio Sub-Navigation Bar */}
      <div className="px-4 sm:px-6 bg-white/90 border-b border-slate-200/80 shrink-0">
        <div
          className="flex items-center gap-1 overflow-x-auto no-scrollbar py-2"
          role="tablist"
          aria-label="Research Studio tools"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[38px] inline-flex items-center gap-2 px-3.5 py-1.5 text-xs sm:text-[13px] font-medium rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-[#FFF3F0] text-[#C8371E]'
                    : 'text-slate-500 hover:text-[#111318] hover:bg-slate-100/80'
                }`}
              >
                <Icon
                  className={`w-3.5 h-3.5 shrink-0 ${
                    isActive ? 'text-[#E5482E]' : 'text-slate-400'
                  }`}
                />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab 1: Auto-Populated Literature Extraction Matrix */}
      {activeTab === 'matrix' &&
        (documents.length === 0 ? (
          renderEmptyState(
            1,
            'Add papers to build a Literature Matrix',
            'Automatically extract structured methods, datasets, metrics, sample sizes, and limitations into an auditable table with clickable page-level quotes.'
          )
        ) : (
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
            <div className="flex-1 min-w-0 overflow-y-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-6">
              <div className="max-w-5xl mx-auto space-y-6">
                <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 space-y-5 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                  {renderPaperSelector(
                    'Extract structured rows across up to 8 papers with verbatim evidence quotes.'
                  )}

                  <div>
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <h3 className="text-xs font-semibold text-[#111318]">
                        Extraction Columns ({matrixColumns.length}/8)
                      </h3>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {matrixColumns.map((col) => (
                        <div
                          key={col}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-700 bg-slate-100 rounded-lg"
                        >
                          <span>{col}</span>
                          {matrixColumns.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeMatrixColumn(col)}
                              aria-label={`Remove ${col}`}
                              className="text-slate-400 hover:text-[#111318] cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center gap-2 mt-2.5 max-w-md">
                      <input
                        type="text"
                        value={newColumnName}
                        onChange={(e) => setNewColumnName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addMatrixColumn();
                          }
                        }}
                        placeholder="Add custom column (e.g., Baseline, Compute Budget)"
                        className="flex-1 min-w-0 min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-[#111318]"
                      />
                      <button
                        type="button"
                        onClick={addMatrixColumn}
                        disabled={matrixColumns.length >= 8}
                        className="min-h-[38px] inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl whitespace-nowrap cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add
                      </button>
                    </div>
                  </div>

                  {matrixError && (
                    <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl">
                      {matrixError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {selectedDocIds.length} {selectedDocIds.length === 1 ? 'paper' : 'papers'} ·{' '}
                      {matrixColumns.length} columns
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {matrixResult && !isExtractingMatrix && (
                        <button
                          type="button"
                          onClick={handleExportMatrixCsv}
                          className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 rounded-xl whitespace-nowrap cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Export CSV
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={selectedDocIds.length === 0 || isExtractingMatrix}
                        onClick={handleExtractMatrix}
                        className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        {isExtractingMatrix ? 'Extracting...' : 'Extract Matrix'}
                      </button>
                    </div>
                  </div>
                </div>

                {isExtractingMatrix && (
                  <div className="bg-white border border-slate-200/90 rounded-2xl p-6 flex items-center gap-3.5 text-sm text-slate-600 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                    <ResearchOrb size="sm" />
                    <span>
                      Extracting structured claims and verbatim page quotes across{' '}
                      {selectedDocIds.length} papers...
                    </span>
                  </div>
                )}

                {matrixResult && !isExtractingMatrix && (
                  <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6 py-3.5 border-b border-slate-200/80">
                      <div>
                        <h3 className="text-sm font-semibold text-[#111318]">
                          Extracted Literature Matrix
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Click any cell to verify the exact verbatim quote and source page.
                        </p>
                      </div>
                      <span className="text-xs font-mono text-slate-400 tabular-nums">
                        {matrixResult.rows.length} rows × {matrixResult.columns.length} cols
                      </span>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse min-w-[680px]">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50/70">
                            <th className="py-3 px-4 text-[11px] font-mono uppercase tracking-wider text-slate-500 font-semibold w-56 sm:sticky sm:left-0 sm:bg-slate-50/95 sm:z-10">
                              Paper
                            </th>
                            {matrixResult.columns.map((col) => (
                              <th
                                key={col}
                                className="py-3 px-4 text-[11px] font-mono uppercase tracking-wider text-slate-500 font-semibold min-w-[160px]"
                              >
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/80">
                          {matrixResult.rows.map((row) => (
                            <tr key={row.documentId} className="align-top">
                              <td className="py-3.5 px-4 sm:sticky sm:left-0 sm:bg-white sm:z-10 border-r border-slate-100">
                                <p className="text-xs font-semibold text-[#111318] leading-snug line-clamp-2">
                                  {row.documentTitle}
                                </p>
                                <p className="text-[11px] text-slate-500 mt-1 truncate">
                                  {row.authors[0] || 'Unknown'}
                                  {row.authors.length > 1 ? ' et al.' : ''} ·{' '}
                                  <span className="font-mono tabular-nums">{row.year}</span>
                                </p>
                              </td>
                              {matrixResult.columns.map((colName) => {
                                const cell = row.cells.find((c) => c.column === colName) ?? {
                                  column: colName,
                                  value: 'Not reported',
                                  evidenceQuote: '',
                                  pageNumber: 0,
                                  confidence: 'Not Reported' as const,
                                };
                                const isSelected =
                                  inspectedCell?.row.documentId === row.documentId &&
                                  inspectedCell?.cell.column === colName;

                                return (
                                  <td
                                    key={colName}
                                    onClick={() => setInspectedCell({ row, cell })}
                                    className={`py-3.5 px-4 text-xs leading-relaxed cursor-pointer transition-colors ${
                                      isSelected
                                        ? 'bg-[#FFF3F0] text-[#111318]'
                                        : 'hover:bg-slate-50 text-slate-700'
                                    }`}
                                  >
                                    <p
                                      className={
                                        cell.confidence === 'Not Reported'
                                          ? 'text-slate-400 italic'
                                          : 'text-[#111318]'
                                      }
                                    >
                                      {cell.value}
                                    </p>
                                    <p className="text-[10px] font-mono text-slate-400 tabular-nums mt-1.5">
                                      {cell.pageNumber > 0 ? `p. ${cell.pageNumber} · ` : ''}
                                      <span
                                        className={
                                          cell.confidence === 'Direct'
                                            ? 'text-emerald-700'
                                            : cell.confidence === 'Inferred'
                                              ? 'text-amber-700'
                                              : 'text-slate-400'
                                        }
                                      >
                                        {cell.confidence}
                                      </span>
                                    </p>
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Desktop Cell Evidence Inspector */}
            {inspectedCell && (
              <div className="hidden lg:block w-[340px] xl:w-[380px] shrink-0 h-full">
                {renderCellEvidenceBody(inspectedCell, () => setInspectedCell(null))}
              </div>
            )}

            {/* Mobile / Tablet Cell Evidence Drawer */}
            {inspectedCell && (
              <div className="fixed inset-0 z-40 flex justify-end lg:hidden">
                <div
                  className="flex-1 bg-[#111318]/30"
                  onClick={() => setInspectedCell(null)}
                />
                <div className="w-[340px] max-w-[90vw] h-full shadow-xl">
                  {renderCellEvidenceBody(inspectedCell, () => setInspectedCell(null))}
                </div>
              </div>
            )}
          </div>
        ))}

      {/* Tab 2: Contradiction, Consensus & Research Gap Analysis */}
      {activeTab === 'analysis' &&
        (documents.length < 2 ? (
          renderEmptyState(
            2,
            'Add at least 2 papers to detect consensus & gaps',
            'Cross-reference multiple papers to surface agreements, direct contradictions, and grounded research gaps with testable hypotheses.'
          )
        ) : (
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
            <div className="flex-1 min-w-0 overflow-y-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-6">
              <div className="max-w-3xl mx-auto space-y-6">
                <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 space-y-5 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                  {renderPaperSelector(
                    'Choose 2 or more indexed papers to map agreements, contradictions, and open research gaps.'
                  )}

                  <div>
                    <label
                      htmlFor="analysis-focus"
                      className="block text-xs font-semibold text-[#111318] mb-1.5"
                    >
                      Optional Focus Area
                    </label>
                    <input
                      id="analysis-focus"
                      type="text"
                      value={analysisFocus}
                      onChange={(e) => setAnalysisFocus(e.target.value)}
                      placeholder="e.g., Retrieval accuracy vs latency, scaling limits, or evaluation validity"
                      className="w-full min-h-[40px] px-3.5 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-[#111318]"
                    />
                  </div>

                  {analysisError && (
                    <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl">
                      {analysisError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {selectedDocIds.length} papers selected
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {analysisResult && !isAnalyzing && (
                        <>
                          <button
                            type="button"
                            onClick={() => setIsAnalysisSourcesOpen(true)}
                            className="lg:hidden min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#E5482E] bg-[#FFF3F0] rounded-xl whitespace-nowrap cursor-pointer"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            Sources ({analysisResult.citations.length})
                          </button>
                          <button
                            type="button"
                            onClick={handleExportAnalysis}
                            className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 rounded-xl whitespace-nowrap cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Export Markdown
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={selectedDocIds.length < 2 || isAnalyzing}
                        onClick={handleRunAnalysis}
                        className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        {isAnalyzing ? 'Analyzing...' : 'Analyze Consensus & Gaps'}
                      </button>
                    </div>
                  </div>
                </div>

                {isAnalyzing && (
                  <div className="bg-white border border-slate-200/90 rounded-2xl p-6 flex items-center gap-3.5 text-sm text-slate-600 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                    <ResearchOrb size="sm" />
                    <span>
                      Cross-referencing findings, contradictions, and research gaps across your
                      corpus...
                    </span>
                  </div>
                )}

                {analysisResult && !isAnalyzing && (
                  <div className="space-y-6">
                    {/* 1. Consensus */}
                    <section className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 space-y-4 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                      <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <Scale className="w-4 h-4 text-emerald-700" />
                          <h3 className="text-sm font-semibold text-[#111318]">
                            Points of Consensus
                          </h3>
                        </div>
                        <span className="text-xs font-mono text-slate-400 tabular-nums">
                          {analysisResult.consensus.length} findings
                        </span>
                      </div>

                      {analysisResult.consensus.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          No clear points of agreement were detected across the selected papers.
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {analysisResult.consensus.map((item, idx) => (
                            <div key={`${item.topic}-${idx}`} className="py-3.5 first:pt-0 last:pb-0">
                              <div className="flex flex-wrap items-baseline gap-2">
                                <h4 className="text-sm font-semibold text-[#111318]">
                                  {item.topic}
                                </h4>
                                <div className="inline-flex items-center gap-1">
                                  {item.citationNumbers.map((num) => (
                                    <button
                                      key={num}
                                      type="button"
                                      onClick={() => {
                                        setAnalysisActiveCitation(num);
                                        setIsAnalysisSourcesOpen(true);
                                      }}
                                      className="font-mono text-xs font-medium text-[#E5482E] hover:underline cursor-pointer"
                                    >
                                      [{num}]
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <p className="text-[13px] leading-relaxed text-slate-700 mt-1.5">
                                {item.summary}
                              </p>
                              {item.supportingPapers.length > 0 && (
                                <p className="text-xs text-slate-500 mt-2">
                                  Supported by: {item.supportingPapers.join(' · ')}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* 2. Contradictions & Tensions */}
                    <section className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 space-y-4 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                      <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <GitCompareArrows className="w-4 h-4 text-[#E5482E]" />
                          <h3 className="text-sm font-semibold text-[#111318]">
                            Contradictions &amp; Methodological Tensions
                          </h3>
                        </div>
                        <span className="text-xs font-mono text-slate-400 tabular-nums">
                          {analysisResult.contradictions.length} tensions
                        </span>
                      </div>

                      {analysisResult.contradictions.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          No direct contradictions were found across the retrieved evidence.
                        </p>
                      ) : (
                        <div className="space-y-4">
                          {analysisResult.contradictions.map((item, idx) => (
                            <div
                              key={`${item.topic}-${idx}`}
                              className="border border-slate-200/80 rounded-xl p-4 space-y-3 bg-slate-50/40"
                            >
                              <div className="flex flex-wrap items-baseline gap-2">
                                <h4 className="text-sm font-semibold text-[#111318]">
                                  {item.topic}
                                </h4>
                                <div className="inline-flex items-center gap-1">
                                  {item.citationNumbers.map((num) => (
                                    <button
                                      key={num}
                                      type="button"
                                      onClick={() => {
                                        setAnalysisActiveCitation(num);
                                        setIsAnalysisSourcesOpen(true);
                                      }}
                                      className="font-mono text-xs font-medium text-[#E5482E] hover:underline cursor-pointer"
                                    >
                                      [{num}]
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <div className="bg-white border border-slate-200/80 rounded-xl p-3.5">
                                  <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400 truncate">
                                    {item.paperA}
                                  </p>
                                  <p className="text-xs leading-relaxed text-slate-700 mt-1.5">
                                    {item.claimA}
                                  </p>
                                </div>
                                <div className="bg-white border border-slate-200/80 rounded-xl p-3.5">
                                  <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400 truncate">
                                    {item.paperB}
                                  </p>
                                  <p className="text-xs leading-relaxed text-slate-700 mt-1.5">
                                    {item.claimB}
                                  </p>
                                </div>
                              </div>

                              <p className="text-xs leading-relaxed text-slate-600">
                                <strong className="font-semibold text-[#111318]">
                                  Likely source of divergence:
                                </strong>{' '}
                                {item.possibleReason}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* 3. Research Gaps & Hypotheses */}
                    <section className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 space-y-4 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                      <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <Lightbulb className="w-4 h-4 text-[#E5482E]" />
                          <h3 className="text-sm font-semibold text-[#111318]">
                            Research Gaps &amp; Testable Hypotheses
                          </h3>
                        </div>
                        <span className="text-xs font-mono text-slate-400 tabular-nums">
                          {analysisResult.gaps.length} gaps
                        </span>
                      </div>

                      {analysisResult.gaps.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          No specific open gaps were extracted from the current selection.
                        </p>
                      ) : (
                        <div className="space-y-4">
                          {analysisResult.gaps.map((gap, idx) => (
                            <div
                              key={`${gap.title}-${idx}`}
                              className="border border-slate-200/80 rounded-xl p-4 space-y-2.5"
                            >
                              <div className="flex flex-wrap items-baseline gap-2">
                                <h4 className="text-sm font-semibold text-[#111318]">
                                  {gap.title}
                                </h4>
                                <div className="inline-flex items-center gap-1">
                                  {gap.citationNumbers.map((num) => (
                                    <button
                                      key={num}
                                      type="button"
                                      onClick={() => {
                                        setAnalysisActiveCitation(num);
                                        setIsAnalysisSourcesOpen(true);
                                      }}
                                      className="font-mono text-xs font-medium text-[#E5482E] hover:underline cursor-pointer"
                                    >
                                      [{num}]
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <p className="text-[13px] leading-relaxed text-slate-700">
                                {gap.gapDescription}
                              </p>
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                                <div className="bg-[#FFF5F2]/70 border border-[#F8D6CC] rounded-xl p-3">
                                  <p className="text-[11px] font-mono uppercase tracking-wider text-[#C8371E]">
                                    Proposed Hypothesis
                                  </p>
                                  <p className="text-xs leading-relaxed text-[#111318] mt-1">
                                    {gap.proposedHypothesis}
                                  </p>
                                </div>
                                <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3">
                                  <p className="text-[11px] font-mono uppercase tracking-wider text-slate-500">
                                    Suggested Experiment
                                  </p>
                                  <p className="text-xs leading-relaxed text-slate-700 mt-1">
                                    {gap.suggestedExperiment}
                                  </p>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                )}
              </div>
            </div>

            {/* Desktop Source Evidence Inspector */}
            <div className="hidden lg:block w-[360px] xl:w-[400px] shrink-0 h-full">
              <SourceInspector
                citations={analysisResult?.citations ?? []}
                retrieval={analysisResult?.retrieval}
                activeCitationIndex={analysisActiveCitation}
                onSelectCitation={setAnalysisActiveCitation}
              />
            </div>

            {/* Mobile / Tablet Source Evidence Drawer */}
            {isAnalysisSourcesOpen && analysisResult && (
              <div className="fixed inset-0 z-40 flex justify-end lg:hidden">
                <div
                  className="flex-1 bg-[#111318]/30"
                  onClick={() => setIsAnalysisSourcesOpen(false)}
                />
                <div className="w-[340px] max-w-[90vw] h-full shadow-xl">
                  <SourceInspector
                    citations={analysisResult.citations}
                    retrieval={analysisResult.retrieval}
                    activeCitationIndex={analysisActiveCitation}
                    onSelectCitation={setAnalysisActiveCitation}
                    onClose={() => setIsAnalysisSourcesOpen(false)}
                  />
                </div>
              </div>
            )}
          </div>
        ))}

      {/* Tab 3: Multi-Paper Comparison */}
      {activeTab === 'compare' && (
        <CompareView documents={documents} onOpenUpload={onOpenUpload} />
      )}

      {/* Tab 4: Related Work Drafter & Conference Peer Reviewer */}
      {activeTab === 'review' &&
        (documents.length === 0 ? (
          renderEmptyState(
            1,
            'Add papers to draft Related Work or run Peer Review',
            'Generate publication-ready Related Work sections with LaTeX \\cite{} keys or rigorous NeurIPS/ICLR-style peer reviewer critiques grounded in your library.'
          )
        ) : (
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
            <div className="flex-1 min-w-0 overflow-y-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-6">
              <div className="max-w-3xl mx-auto space-y-6">
                <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 space-y-5 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                  {/* Mode Toggle */}
                  <div className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-xl w-fit">
                    <button
                      type="button"
                      onClick={() => setReviewMode('related_work')}
                      className={`min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                        reviewMode === 'related_work'
                          ? 'bg-white text-[#111318] shadow-xs'
                          : 'text-slate-500 hover:text-[#111318]'
                      }`}
                    >
                      Related Work (LaTeX)
                    </button>
                    <button
                      type="button"
                      onClick={() => setReviewMode('peer_review')}
                      className={`min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                        reviewMode === 'peer_review'
                          ? 'bg-white text-[#111318] shadow-xs'
                          : 'text-slate-500 hover:text-[#111318]'
                      }`}
                    >
                      Conference Peer Review
                    </button>
                  </div>

                  {renderPaperSelector(
                    reviewMode === 'related_work'
                      ? 'Selected papers will be synthesized thematically using their exact BibTeX keys.'
                      : 'Selected papers serve as the benchmark context and critique target.'
                  )}

                  <div>
                    <label
                      htmlFor="review-topic-input"
                      className="block text-xs font-semibold text-[#111318] mb-1.5"
                    >
                      {reviewMode === 'related_work'
                        ? 'Paper Topic / Research Positioning'
                        : 'Draft Abstract or Claims to Critique (Optional)'}
                    </label>
                    <textarea
                      id="review-topic-input"
                      rows={3}
                      value={topicOrDraft}
                      onChange={(e) => setTopicOrDraft(e.target.value)}
                      placeholder={
                        reviewMode === 'related_work'
                          ? 'e.g., Hybrid retrieval and citation verification for scientific literature synthesis'
                          : 'Paste your own draft abstract or methodology notes to critique against the selected papers, or leave blank to review the selected papers directly...'
                      }
                      className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-[#111318] resize-y"
                    />
                  </div>

                  {reviewError && (
                    <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl">
                      {reviewError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {selectedDocIds.length} {selectedDocIds.length === 1 ? 'paper' : 'papers'}{' '}
                      selected
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {reviewOutput && !isStreamingReview && (
                        <>
                          <button
                            type="button"
                            onClick={handleCopyReview}
                            className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 rounded-xl whitespace-nowrap cursor-pointer"
                          >
                            {copiedReview ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-700" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                Copy
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={handleExportReview}
                            className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 rounded-xl whitespace-nowrap cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Export
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={selectedDocIds.length === 0 || isStreamingReview}
                        onClick={handleRunReviewOrDraft}
                        className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        {isStreamingReview
                          ? 'Generating...'
                          : reviewMode === 'related_work'
                            ? 'Draft Related Work'
                            : 'Generate Peer Review'}
                      </button>
                    </div>
                  </div>
                </div>

                {(reviewOutput || isStreamingReview) && (
                  <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-4 border-b border-slate-200/80">
                      <h3 className="text-sm font-semibold text-[#111318]">
                        {reviewMode === 'related_work'
                          ? 'Related Work Draft (LaTeX \\cite{} + Grounded Evidence)'
                          : 'Peer Reviewer Evaluation'}
                      </h3>
                      <div className="flex items-center gap-3">
                        {reviewRetrieval && (
                          <span className="text-xs font-mono text-slate-500 tabular-nums">
                            {reviewCitations.length} excerpts · {reviewRetrieval.latencyMs}ms
                          </span>
                        )}
                        {reviewCitations.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setIsReviewSourcesOpen(true)}
                            className="lg:hidden inline-flex items-center gap-1 text-xs font-medium text-[#E5482E] cursor-pointer whitespace-nowrap"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            Sources ({reviewCitations.length})
                          </button>
                        )}
                      </div>
                    </div>

                    {reviewOutput ? (
                      <MarkdownRenderer
                        content={reviewOutput}
                        citations={reviewCitations}
                        activeCitationIndex={reviewActiveCitation}
                        onSelectCitation={(idx) => {
                          setReviewActiveCitation(idx);
                          setIsReviewSourcesOpen(true);
                        }}
                      />
                    ) : (
                      <div className="flex items-center gap-3 text-sm text-slate-600 py-4">
                        <ResearchOrb size="sm" />
                        <span>
                          {reviewMode === 'related_work'
                            ? 'Synthesizing thematic related work with BibTeX citations...'
                            : 'Evaluating methodology, baselines, and evidence gaps...'}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Desktop Source Evidence Inspector */}
            <div className="hidden lg:block w-[360px] xl:w-[400px] shrink-0 h-full">
              <SourceInspector
                citations={reviewCitations}
                retrieval={reviewRetrieval}
                activeCitationIndex={reviewActiveCitation}
                onSelectCitation={setReviewActiveCitation}
              />
            </div>

            {/* Mobile / Tablet Source Evidence Drawer */}
            {isReviewSourcesOpen && (
              <div className="fixed inset-0 z-40 flex justify-end lg:hidden">
                <div
                  className="flex-1 bg-[#111318]/30"
                  onClick={() => setIsReviewSourcesOpen(false)}
                />
                <div className="w-[340px] max-w-[90vw] h-full shadow-xl">
                  <SourceInspector
                    citations={reviewCitations}
                    retrieval={reviewRetrieval}
                    activeCitationIndex={reviewActiveCitation}
                    onSelectCitation={setReviewActiveCitation}
                    onClose={() => setIsReviewSourcesOpen(false)}
                  />
                </div>
              </div>
            )}
          </div>
        ))}
    </div>
  );
}
