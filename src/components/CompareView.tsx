import { useEffect, useState } from 'react';
import { Columns2, Download, Plus, Upload, X } from 'lucide-react';
import { downloadTextFile, streamComparison } from '../lib/api.ts';
import type {
  ResearchDocument,
  RetrievalMetadata,
  RetrievedCitation,
} from '../shared/types.ts';
import { MarkdownRenderer } from './MarkdownRenderer.tsx';
import { ResearchOrb } from './ResearchOrb.tsx';
import { SourceInspector } from './SourceInspector.tsx';

interface CompareViewProps {
  documents: ResearchDocument[];
  onOpenUpload: () => void;
}

const DEFAULT_CRITERIA = [
  'Research Objective',
  'Methodology & Architecture',
  'Datasets & Evaluation Metrics',
  'Key Findings',
  'Limitations',
];

export function CompareView({ documents, onOpenUpload }: CompareViewProps) {
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [criteria, setCriteria] = useState<string[]>(DEFAULT_CRITERIA);
  const [newCriterion, setNewCriterion] = useState('');
  const [focusQuestion, setFocusQuestion] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [output, setOutput] = useState('');
  const [citations, setCitations] = useState<RetrievedCitation[]>([]);
  const [retrieval, setRetrieval] = useState<RetrievalMetadata | undefined>();
  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedDocIds((prev) => {
      const valid = prev.filter((id) => documents.some((d) => d.id === id));
      if (valid.length >= 2) return valid;
      return documents.slice(0, Math.min(3, documents.length)).map((d) => d.id);
    });
  }, [documents]);

  const toggleDoc = (id: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const addCriterion = () => {
    const trimmed = newCriterion.trim();
    if (!trimmed || criteria.includes(trimmed)) return;
    setCriteria((prev) => [...prev, trimmed]);
    setNewCriterion('');
  };

  const removeCriterion = (item: string) => {
    setCriteria((prev) => prev.filter((c) => c !== item));
  };

  const handleRunComparison = async () => {
    if (selectedDocIds.length < 2 || isStreaming) return;
    setError(null);
    setOutput('');
    setCitations([]);
    setRetrieval(undefined);
    setActiveCitationIndex(null);
    setIsStreaming(true);

    try {
      await streamComparison({
        documentIds: selectedDocIds,
        criteria,
        focusQuestion: focusQuestion.trim(),
        onSources: (data) => {
          setCitations(data.citations);
          setRetrieval(data.retrieval);
        },
        onDelta: (delta) => {
          setOutput((prev) => prev + delta);
        },
        onDone: (data) => {
          setOutput(data.content);
          setCitations(data.citations);
          setRetrieval(data.retrieval);
        },
        onError: (msg) => {
          setError(msg);
        },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Comparison failed.');
    } finally {
      setIsStreaming(false);
    }
  };

  const handleExportComparison = () => {
    if (!output) return;
    const comparedDocs = documents.filter((d) => selectedDocIds.includes(d.id));
    const header = `# Multi-Paper Comparison\n\nPapers:\n${comparedDocs
      .map((d) => `- ${d.title} (${d.year})`)
      .join('\n')}\n\n`;
    const sourcesBlock =
      citations.length > 0
        ? `\n\n## Cited Excerpts\n\n${citations
            .map(
              (c) => `- [${c.citationIndex}] ${c.documentTitle} (${c.filename}, p. ${c.pageNumber})`
            )
            .join('\n')}\n`
        : '';
    downloadTextFile('paper_comparison.md', `${header}${output}${sourcesBlock}`);
  };

  if (documents.length < 2) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-6 py-16 text-center">
        <Columns2 className="w-8 h-8 text-slate-300 mb-3" />
        <h2 className="text-lg font-semibold text-[#111318]">
          Upload at least 2 papers to compare
        </h2>
        <p className="text-sm text-slate-500 mt-1.5 max-w-md leading-relaxed">
          Multi-paper synthesis retrieves evidence across each selected paper and compares
          objectives, methods, datasets, results, and limitations with inline citations.
        </p>
        <button
          type="button"
          onClick={onOpenUpload}
          className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
        >
          <Upload className="w-4 h-4" />
          Upload Paper ({documents.length}/2 indexed)
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
      <div className="flex-1 min-w-0 overflow-y-auto px-6 py-6 space-y-6">
        <div className="max-w-3xl mx-auto space-y-6">
          <div className="bg-white border border-slate-200/90 rounded-2xl p-6 space-y-5 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
            <div>
              <h2 className="text-base font-semibold text-[#111318]">
                Select Papers to Compare
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Choose 2 or more indexed papers for balanced cross-document retrieval.
              </p>
              <div className="mt-3 divide-y divide-slate-100 border border-slate-200/90 rounded-xl overflow-hidden">
                {documents.map((doc) => {
                  const checked = selectedDocIds.includes(doc.id);
                  return (
                    <label
                      key={doc.id}
                      className={`flex items-center justify-between gap-3 px-4 py-2.5 text-sm cursor-pointer transition-colors ${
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

            <div>
              <h3 className="text-xs font-semibold text-[#111318] mb-2">Comparison Criteria</h3>
              <div className="flex flex-wrap gap-2">
                {criteria.map((item) => (
                  <div
                    key={item}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-700 bg-slate-100 rounded-lg"
                  >
                    <span>{item}</span>
                    <button
                      type="button"
                      onClick={() => removeCriterion(item)}
                      aria-label={`Remove ${item}`}
                      className="text-slate-400 hover:text-[#111318] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2 mt-2.5 max-w-md">
                <input
                  type="text"
                  value={newCriterion}
                  onChange={(e) => setNewCriterion(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCriterion();
                    }
                  }}
                  placeholder="Add custom criterion (e.g., Compute Cost)"
                  className="flex-1 px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-[#111318]"
                />
                <button
                  type="button"
                  onClick={addCriterion}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="compare-focus"
                className="block text-xs font-semibold text-[#111318] mb-1.5"
              >
                Optional Research Focus
              </label>
              <input
                id="compare-focus"
                type="text"
                value={focusQuestion}
                onChange={(e) => setFocusQuestion(e.target.value)}
                placeholder="e.g., Emphasize trade-offs in latency and benchmark accuracy"
                className="w-full px-3.5 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-[#111318]"
              />
            </div>

            {error && (
              <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl">
                {error}
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-100">
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {selectedDocIds.length} papers selected
              </span>
              <div className="flex items-center gap-2.5">
                {output && !isStreaming && (
                  <button
                    type="button"
                    onClick={handleExportComparison}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 rounded-xl whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export Markdown
                  </button>
                )}
                <button
                  type="button"
                  disabled={selectedDocIds.length < 2 || isStreaming}
                  onClick={handleRunComparison}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  {isStreaming ? 'Synthesizing...' : 'Run Comparison'}
                </button>
              </div>
            </div>
          </div>

          {(output || isStreaming) && (
            <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
              <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-200/80">
                <h3 className="text-sm font-semibold text-[#111318]">
                  Grounded Cross-Paper Synthesis
                </h3>
                {retrieval && (
                  <span className="text-xs font-mono text-slate-500 tabular-nums">
                    {citations.length} excerpts · {retrieval.latencyMs}ms
                  </span>
                )}
              </div>
              {output ? (
                <MarkdownRenderer
                  content={output}
                  citations={citations}
                  activeCitationIndex={activeCitationIndex}
                  onSelectCitation={setActiveCitationIndex}
                />
              ) : (
                <div className="flex items-center gap-3 text-sm text-slate-600 py-4">
                  <ResearchOrb size="sm" />
                  <span>Retrieving balanced passages across selected papers...</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="hidden lg:block w-[360px] xl:w-[400px] shrink-0 h-full">
        <SourceInspector
          citations={citations}
          retrieval={retrieval}
          activeCitationIndex={activeCitationIndex}
          onSelectCitation={setActiveCitationIndex}
        />
      </div>
    </div>
  );
}
