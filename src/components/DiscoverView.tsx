import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Check,
  Compass,
  ExternalLink,
  Plus,
  Search,
} from 'lucide-react';
import { importArxivPaper, searchArxiv } from '../lib/api.ts';
import type { ArxivPaper, ResearchDocument } from '../shared/types.ts';
import { ResearchOrb } from './ResearchOrb.tsx';

interface DiscoverViewProps {
  documents: ResearchDocument[];
  onImported: (doc: ResearchDocument) => void;
  onAskAboutDocument: (docId: string) => void;
}

const SUGGESTED_TOPICS = [
  'Retrieval-Augmented Generation',
  'Long-Context Transformers',
  'Multimodal Vision Language Models',
  'LLM Reasoning Verification',
  'Efficient Fine-Tuning LoRA',
];

function isSafeArxivUrl(url: string): boolean {
  return /^https?:\/\/(export\.)?arxiv\.org\//i.test(url);
}

export function DiscoverView({
  documents,
  onImported,
  onAskAboutDocument,
}: DiscoverViewProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ArxivPaper[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [importingId, setImportingId] = useState<string | null>(null);
  const [importedMap, setImportedMap] = useState<
    Record<string, { docId: string; importedFullPdf: boolean; pageCount: number; chunkCount: number }>
  >({});
  const [importError, setImportError] = useState<string | null>(null);
  const [expandedSummaries, setExpandedSummaries] = useState<Record<string, boolean>>({});

  const runSearch = async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed || isSearching) return;
    setQuery(trimmed);
    setSearchError(null);
    setImportError(null);
    setIsSearching(true);
    setHasSearched(true);

    try {
      const papers = await searchArxiv(trimmed);
      setResults(papers);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Failed to search arXiv.');
      setResults([]);
    } finally {
      setIsSearching(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runSearch(query);
  };

  const handleImport = async (paper: ArxivPaper) => {
    if (importingId) return;
    setImportError(null);
    setImportingId(paper.arxivId);

    try {
      const res = await importArxivPaper(paper);
      onImported(res.document);
      setImportedMap((prev) => ({
        ...prev,
        [paper.arxivId]: {
          docId: res.document.id,
          importedFullPdf: res.importedFullPdf,
          pageCount: res.document.pageCount,
          chunkCount: res.document.chunkCount,
        },
      }));
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : `Failed to import ${paper.title}.`
      );
    } finally {
      setImportingId(null);
    }
  };

  const findExistingDocId = (paper: ArxivPaper): string | null => {
    const fromSession = importedMap[paper.arxivId]?.docId;
    if (fromSession) return fromSession;
    const normalized = paper.title.trim().toLowerCase();
    const match = documents.find(
      (d) =>
        d.filename === `arxiv_${paper.arxivId}.pdf` ||
        d.title.trim().toLowerCase() === normalized
    );
    return match?.id ?? null;
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Search Card */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 space-y-4 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-[#111318]">
              Discover Live arXiv Papers
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5 leading-relaxed">
              Search arXiv preprints and import full PDFs straight into your vector + BM25 library
              with automatic chunking, summaries, and BibTeX generation.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by topic, method, author, or paper title..."
                className="w-full min-h-[44px] pl-10 pr-3.5 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-[#111318]"
              />
            </div>
            <button
              type="submit"
              disabled={isSearching || !query.trim()}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2 text-sm font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {isSearching ? 'Searching...' : 'Search arXiv'}
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-xs text-slate-400">Try:</span>
            {SUGGESTED_TOPICS.map((topic) => (
              <button
                key={topic}
                type="button"
                onClick={() => void runSearch(topic)}
                className="min-h-[34px] px-3 py-1 text-xs font-medium text-slate-600 hover:text-[#111318] bg-slate-50 hover:bg-slate-100 border border-slate-200/80 rounded-xl transition-colors cursor-pointer"
              >
                {topic}
              </button>
            ))}
          </div>

          {searchError && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl">
              {searchError}
            </div>
          )}

          {importError && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl">
              {importError}
            </div>
          )}
        </div>

        {/* Loading State */}
        {isSearching && (
          <div className="bg-white border border-slate-200/90 rounded-2xl p-6 flex items-center gap-3.5 text-sm text-slate-600 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
            <ResearchOrb size="sm" />
            <span>Querying arXiv archive for “{query}”...</span>
          </div>
        )}

        {/* Results */}
        {!isSearching && hasSearched && results.length === 0 && !searchError && (
          <div className="bg-white border border-slate-200/90 rounded-2xl p-10 text-center">
            <Compass className="w-7 h-7 text-slate-300 mx-auto mb-2.5" />
            <p className="text-sm font-medium text-[#111318]">No matching preprints found</p>
            <p className="text-xs text-slate-500 mt-1">
              Try broader research keywords or a specific author name.
            </p>
          </div>
        )}

        {!isSearching && results.length > 0 && (
          <div className="space-y-3.5">
            <div className="flex items-center justify-between px-1 text-xs text-slate-500">
              <span className="font-mono tabular-nums">{results.length} preprints found</span>
              <span>One-click full PDF ingestion &amp; indexing</span>
            </div>

            {results.map((paper) => {
              const existingDocId = findExistingDocId(paper);
              const importMeta = importedMap[paper.arxivId];
              const isImporting = importingId === paper.arxivId;
              const isExpanded = Boolean(expandedSummaries[paper.arxivId]);

              return (
                <article
                  key={paper.arxivId}
                  className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 space-y-3 shadow-[0_2px_10px_rgba(17,19,24,0.025)]"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-500 tabular-nums">
                        <span className="text-[#E5482E] font-medium">arXiv:{paper.arxivId}</span>
                        <span aria-hidden="true">·</span>
                        <span>{paper.year}</span>
                        {paper.categories.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{paper.categories.slice(0, 3).join(', ')}</span>
                          </>
                        )}
                      </div>
                      <h3 className="text-sm sm:text-[15px] font-semibold text-[#111318] leading-snug">
                        {paper.title}
                      </h3>
                      <p className="text-xs text-slate-500">
                        {paper.authors.slice(0, 5).join(', ')}
                        {paper.authors.length > 5
                          ? ` +${paper.authors.length - 5} more`
                          : ''}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isSafeArxivUrl(paper.absUrl) && (
                        <a
                          href={paper.absUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-[#111318] bg-white border border-slate-200 hover:border-slate-300 rounded-xl whitespace-nowrap transition-colors"
                        >
                          <span>arXiv</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}

                      {existingDocId ? (
                        <button
                          type="button"
                          onClick={() => onAskAboutDocument(existingDocId)}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl whitespace-nowrap transition-colors cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Ask Paper</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(importingId)}
                          onClick={() => void handleImport(paper)}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {isImporting ? (
                            <>
                              <ResearchOrb size="sm" />
                              <span>Indexing PDF...</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3.5 h-3.5" />
                              <span>Add to Library</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {paper.summary && (
                    <div>
                      <p
                        className={`text-xs sm:text-[13px] leading-relaxed text-slate-600 ${
                          isExpanded ? '' : 'line-clamp-3'
                        }`}
                      >
                        {paper.summary}
                      </p>
                      {paper.summary.length > 260 && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSummaries((prev) => ({
                              ...prev,
                              [paper.arxivId]: !prev[paper.arxivId],
                            }))
                          }
                          className="text-xs font-medium text-[#E5482E] hover:underline mt-1 cursor-pointer"
                        >
                          {isExpanded ? 'Show less' : 'Read full abstract'}
                        </button>
                      )}
                    </div>
                  )}

                  {importMeta && (
                    <p className="text-[11px] font-mono text-emerald-700 tabular-nums pt-1 border-t border-slate-100">
                      {importMeta.importedFullPdf
                        ? `Full arXiv PDF indexed · ${importMeta.pageCount} pages · ${importMeta.chunkCount} chunks embedded`
                        : `Abstract indexed · ${importMeta.chunkCount} chunks embedded (PDF unavailable)`}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
