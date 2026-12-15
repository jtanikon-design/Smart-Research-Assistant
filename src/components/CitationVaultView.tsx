import { useState } from 'react';
import { Check, Copy, Download, Quote, Upload } from 'lucide-react';
import { downloadTextFile } from '../lib/api.ts';
import type { ResearchDocument } from '../shared/types.ts';

type CitationStyle = 'apa' | 'ieee' | 'mla' | 'bibtex';

interface CitationVaultViewProps {
  documents: ResearchDocument[];
  onOpenUpload: () => void;
}

function formatCitation(doc: ResearchDocument, style: CitationStyle): string {
  const authors = doc.authors.length > 0 ? doc.authors : ['Unknown Author'];
  const year = doc.year || String(new Date().getFullYear());

  if (style === 'bibtex') {
    return doc.bibtex;
  }

  if (style === 'apa') {
    const formattedAuthors =
      authors.length === 1
        ? authors[0]
        : authors.length === 2
          ? `${authors[0]} & ${authors[1]}`
          : `${authors.slice(0, -1).join(', ')}, & ${authors[authors.length - 1]}`;
    return `${formattedAuthors} (${year}). ${doc.title}. Indexed Research Document (${doc.filename}, ${doc.pageCount} pp.).`;
  }

  if (style === 'ieee') {
    const formattedAuthors =
      authors.length <= 3 ? authors.join(', ') : `${authors[0]} et al.`;
    return `${formattedAuthors}, "${doc.title}," ${year}. [Source file: ${doc.filename}].`;
  }

  // MLA 9th
  const mlaAuthor =
    authors.length === 1
      ? authors[0]
      : authors.length === 2
        ? `${authors[0]}, and ${authors[1]}`
        : `${authors[0]}, et al.`;
  return `${mlaAuthor}. "${doc.title}." ${year}. ${doc.filename}.`;
}

export function CitationVaultView({ documents, onOpenUpload }: CitationVaultViewProps) {
  const [style, setStyle] = useState<CitationStyle>('apa');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      downloadTextFile(`citation.${style === 'bibtex' ? 'bib' : 'txt'}`, text, 'text/plain');
    }
  };

  const handleExportAll = () => {
    if (documents.length === 0) return;
    const body = documents.map((d) => formatCitation(d, style)).join('\n\n');
    const ext = style === 'bibtex' ? 'bib' : 'txt';
    downloadTextFile(`citations_${style}.${ext}`, body, 'text/plain');
  };

  if (documents.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-6 py-16 text-center">
        <Quote className="w-8 h-8 text-slate-300 mb-3" />
        <h2 className="text-lg font-semibold text-[#111318]">Citation vault is empty</h2>
        <p className="text-sm text-slate-500 mt-1.5 max-w-md leading-relaxed">
          Upload papers to automatically generate ready-to-paste APA 7th, IEEE, MLA 9th, and BibTeX
          references for your literature review.
        </p>
        <button
          type="button"
          onClick={onOpenUpload}
          className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
        >
          <Upload className="w-4 h-4" />
          Upload First Paper
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
      <div className="max-w-4xl mx-auto space-y-5 sm:space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-semibold text-[#111318] tracking-tight">
              Citation &amp; Bibliography Vault
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
              {documents.length} indexed {documents.length === 1 ? 'reference' : 'references'} ·
              Switch format or export your full bibliography
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div
              className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl overflow-x-auto no-scrollbar max-w-full"
              role="group"
              aria-label="Citation format"
            >
              {(
                [
                  { id: 'apa', label: 'APA 7th' },
                  { id: 'ieee', label: 'IEEE' },
                  { id: 'mla', label: 'MLA' },
                  { id: 'bibtex', label: 'BibTeX' },
                ] as { id: CitationStyle; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStyle(opt.id)}
                  className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    style === opt.id
                      ? 'bg-white text-[#111318] shadow-xs'
                      : 'text-slate-600 hover:text-[#111318]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleExportAll}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export All
            </button>
          </div>
        </div>

        <div className="space-y-3">
          {documents.map((doc) => {
            const formatted = formatCitation(doc, style);
            return (
              <article
                key={doc.id}
                className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-[#111318] leading-snug break-words">
                      {doc.title}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5 break-words">
                      {doc.authors.join(', ')} ·{' '}
                      <span className="font-mono tabular-nums">{doc.year}</span> ·{' '}
                      <span className="font-mono tabular-nums">{doc.pageCount} pp.</span>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(doc.id, formatted)}
                    className="self-start min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 hover:border-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedId === doc.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy
                      </>
                    )}
                  </button>
                </div>

                {style === 'bibtex' ? (
                  <pre className="p-3.5 text-xs font-mono text-slate-700 bg-[#FAFBFD] border border-slate-200/80 rounded-xl overflow-x-auto leading-relaxed">
                    {formatted}
                  </pre>
                ) : (
                  <p className="text-sm text-slate-700 leading-relaxed bg-[#FAFBFD] border border-slate-200/80 rounded-xl px-4 py-3 break-words">
                    {formatted}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
