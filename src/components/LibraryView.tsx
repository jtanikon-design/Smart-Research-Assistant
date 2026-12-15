import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  FileText,
  MessageSquare,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { downloadTextFile } from '../lib/api.ts';
import type { ResearchDocument } from '../shared/types.ts';

interface LibraryViewProps {
  documents: ResearchDocument[];
  isLoading: boolean;
  onOpenUpload: () => void;
  onDeleteDocument: (id: string) => Promise<void>;
  onAskAboutDocument: (id: string) => void;
}

export function LibraryView({
  documents,
  isLoading,
  onOpenUpload,
  onDeleteDocument,
  onAskAboutDocument,
}: LibraryViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isMobileDetailOpen, setIsMobileDetailOpen] = useState(false);
  const [copiedBibtexId, setCopiedBibtexId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter(
      (doc) =>
        doc.title.toLowerCase().includes(q) ||
        doc.filename.toLowerCase().includes(q) ||
        doc.authors.some((a) => a.toLowerCase().includes(q)) ||
        doc.summary.keywords.some((k) => k.toLowerCase().includes(q))
    );
  }, [documents, searchQuery]);

  const activeDoc =
    filteredDocs.find((d) => d.id === selectedId) ?? filteredDocs[0] ?? null;

  const handleCopyBibtex = async (doc: ResearchDocument) => {
    try {
      await navigator.clipboard.writeText(doc.bibtex);
      setCopiedBibtexId(doc.id);
      setTimeout(() => setCopiedBibtexId(null), 1800);
    } catch {
      downloadTextFile(`${doc.filename.replace(/\.[^.]+$/, '')}.bib`, doc.bibtex, 'text/plain');
    }
  };

  const handleExportAllBibtex = () => {
    if (documents.length === 0) return;
    const content = documents.map((d) => d.bibtex).join('\n\n');
    downloadTextFile('research_library.bib', content, 'text/plain');
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await onDeleteDocument(id);
      if (selectedId === id) {
        setSelectedId(null);
        setIsMobileDetailOpen(false);
      }
    } finally {
      setDeletingId(null);
    }
  };

  if (isLoading) {
    return (
      <div className="p-4 sm:p-8 space-y-4">
        <div className="h-9 w-64 max-w-full bg-slate-200/70 rounded-xl animate-pulse" />
        <div className="border border-slate-200 rounded-2xl bg-white divide-y divide-slate-200">
          {[1, 2, 3].map((row) => (
            <div key={row} className="h-14 px-5 flex items-center justify-between gap-4">
              <div className="h-4 w-52 max-w-[65%] bg-slate-200/70 rounded animate-pulse" />
              <div className="h-4 w-16 bg-slate-100 rounded animate-pulse" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (documents.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-6 py-16 text-center">
        <FileText className="w-8 h-8 text-slate-300 mb-3" />
        <h2 className="text-lg font-semibold text-[#111318]">Your paper library is empty</h2>
        <p className="text-sm text-slate-500 mt-1.5 max-w-md leading-relaxed">
          Upload PDF papers or paste research text to automatically extract page-level chunks,
          vector embeddings, structured paper breakdowns, and BibTeX citations.
        </p>
        <button
          type="button"
          onClick={onOpenUpload}
          className="mt-5 min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
        >
          <Upload className="w-4 h-4" />
          Upload First Paper
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row relative overflow-hidden">
      {/* Paper Table / List (hidden on < lg when viewing a paper detail) */}
      <div
        className={`flex-1 min-w-0 min-h-0 flex-col lg:border-r border-slate-200/90 bg-white ${
          isMobileDetailOpen ? 'hidden lg:flex' : 'flex'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200/80 shrink-0">
          <div className="relative flex-1 min-w-0 sm:max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by title, author, or keyword..."
              className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#111318]"
            />
          </div>
          <div className="flex items-center justify-between sm:justify-end gap-4 text-xs text-slate-500 shrink-0">
            <span className="font-mono tabular-nums">
              {filteredDocs.length} of {documents.length} papers
            </span>
            <button
              type="button"
              onClick={handleExportAllBibtex}
              className="min-h-[36px] inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-[#E5482E] transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export All BibTeX
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          <table className="w-full text-left border-collapse table-fixed">
            <thead>
              <tr className="border-b border-slate-200/80 text-xs font-medium text-slate-500 bg-slate-50/70">
                <th className="py-2.5 px-4 sm:px-6 w-auto">Paper</th>
                <th className="hidden sm:table-cell py-2.5 px-3 text-right w-20 whitespace-nowrap">
                  Pages
                </th>
                <th className="hidden md:table-cell py-2.5 px-3 text-right w-20 whitespace-nowrap">
                  Chunks
                </th>
                <th className="py-2.5 px-4 sm:px-6 text-right w-20 sm:w-24 whitespace-nowrap">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {filteredDocs.map((doc) => {
                const isSelected = activeDoc?.id === doc.id;
                return (
                  <tr
                    key={doc.id}
                    onClick={() => {
                      setSelectedId(doc.id);
                      setIsMobileDetailOpen(true);
                    }}
                    className={`transition-colors cursor-pointer ${
                      isSelected ? 'bg-[#FFF5F2]' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="py-3.5 px-4 sm:px-6 min-w-0">
                      <p className="text-sm font-medium text-[#111318] truncate">{doc.title}</p>
                      <p className="text-xs text-slate-500 truncate mt-0.5">
                        {doc.authors.slice(0, 2).join(', ')}
                        {doc.authors.length > 2 ? ' et al.' : ''} · {doc.year}
                        <span className="sm:hidden font-mono tabular-nums">
                          {' '}
                          · {doc.pageCount}p · {doc.chunkCount} chunks
                        </span>
                      </p>
                    </td>
                    <td className="hidden sm:table-cell py-3.5 px-3 text-right text-xs font-mono text-slate-600 tabular-nums whitespace-nowrap">
                      {doc.pageCount}
                    </td>
                    <td className="hidden md:table-cell py-3.5 px-3 text-right text-xs font-mono text-slate-600 tabular-nums whitespace-nowrap">
                      {doc.chunkCount}
                    </td>
                    <td className="py-3.5 px-4 sm:px-6 text-right text-xs font-medium text-emerald-700 whitespace-nowrap">
                      Indexed
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {filteredDocs.length === 0 && (
            <div className="px-6 py-12 text-center text-sm text-slate-500">
              No papers match &ldquo;{searchQuery}&rdquo;.
            </div>
          )}
        </div>
      </div>

      {/* Structured Paper Breakdown Panel (Full view on < lg when selected; split-pane on lg+) */}
      {activeDoc && (
        <div
          className={`w-full lg:w-[440px] xl:w-[500px] shrink-0 overflow-y-auto bg-[#FCFCFD] p-5 sm:p-6 space-y-6 ${
            isMobileDetailOpen ? 'block flex-1 lg:flex-none' : 'hidden lg:block'
          }`}
        >
          <button
            type="button"
            onClick={() => setIsMobileDetailOpen(false)}
            className="lg:hidden min-h-[40px] inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-[#111318] -mt-1 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Paper Library
          </button>

          <div className="space-y-2 pb-5 border-b border-slate-200/80">
            <h2 className="text-base sm:text-lg font-semibold text-[#111318] leading-snug break-words">
              {activeDoc.title}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
              <span className="break-words">{activeDoc.authors.join(', ')}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{activeDoc.year}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{activeDoc.pageCount} pages</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {activeDoc.wordCount.toLocaleString()} words
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-3">
              <button
                type="button"
                onClick={() => onAskAboutDocument(activeDoc.id)}
                className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Query This Paper
              </button>
              <button
                type="button"
                onClick={() => handleCopyBibtex(activeDoc)}
                className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
              >
                {copiedBibtexId === activeDoc.id ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    Copied BibTeX
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy BibTeX
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={deletingId === activeDoc.id}
                onClick={() => handleDelete(activeDoc.id)}
                className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-slate-200 hover:border-red-300 hover:bg-red-50 rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {deletingId === activeDoc.id ? 'Removing...' : 'Delete'}
              </button>
            </div>
          </div>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[#111318]">Abstract Summary</h3>
            <p className="text-sm leading-relaxed text-slate-700">{activeDoc.summary.abstract}</p>
          </section>

          {activeDoc.summary.keyFindings.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-[#111318]">Key Findings</h3>
              <ol className="space-y-2 text-sm leading-relaxed text-slate-700">
                {activeDoc.summary.keyFindings.map((finding, idx) => (
                  <li key={idx} className="flex gap-2.5">
                    <span className="font-mono text-xs text-[#E5482E] tabular-nums pt-0.5 shrink-0">
                      0{idx + 1}.
                    </span>
                    <span>{finding}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[#111318]">Methodology</h3>
            <p className="text-sm leading-relaxed text-slate-700">
              {activeDoc.summary.methodology}
            </p>
          </section>

          {activeDoc.summary.limitations.length > 0 && (
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold text-[#111318]">Limitations</h3>
              <ul className="list-disc pl-5 space-y-1.5 text-sm leading-relaxed text-slate-700">
                {activeDoc.summary.limitations.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </section>
          )}

          {activeDoc.summary.keywords.length > 0 && (
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold text-[#111318]">Keywords</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                {activeDoc.summary.keywords.join(' · ')}
              </p>
            </section>
          )}

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#111318]">BibTeX Citation</h3>
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(
                    `${activeDoc.filename.replace(/\.[^.]+$/, '')}.bib`,
                    activeDoc.bibtex,
                    'text/plain'
                  )
                }
                className="text-xs font-medium text-[#E5482E] hover:underline cursor-pointer"
              >
                Download .bib
              </button>
            </div>
            <pre className="p-3.5 text-xs font-mono text-slate-700 bg-white border border-slate-200/80 rounded-xl overflow-x-auto leading-relaxed">
              {activeDoc.bibtex}
            </pre>
          </section>
        </div>
      )}
    </div>
  );
}
