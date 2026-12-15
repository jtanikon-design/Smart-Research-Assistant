import { useEffect, useRef } from 'react';
import { BookOpen, X } from 'lucide-react';
import type { RetrievalMetadata, RetrievedCitation } from '../shared/types.ts';

interface SourceInspectorProps {
  citations: RetrievedCitation[];
  retrieval?: RetrievalMetadata;
  activeCitationIndex: number | null;
  onSelectCitation: (index: number | null) => void;
  onClose?: () => void;
}

export function SourceInspector({
  citations,
  retrieval,
  activeCitationIndex,
  onSelectCitation,
  onClose,
}: SourceInspectorProps) {
  const itemRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    if (activeCitationIndex != null) {
      const target = itemRefs.current[activeCitationIndex];
      target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [activeCitationIndex]);

  return (
    <aside className="flex flex-col h-full bg-white border-l border-slate-200/90">
      <div className="flex items-center justify-between px-5 h-14 border-b border-slate-200/80 shrink-0">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[#111318]">Source Evidence</h2>
          {retrieval && (
            <p className="text-[11px] font-mono text-slate-500 tabular-nums mt-0.5 truncate">
              {retrieval.mode} · {retrieval.latencyMs}ms · {retrieval.searchedChunks} chunks
              {retrieval.usedAtlasVectorSearch ? ' · Atlas' : ''}
            </p>
          )}
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close source panel"
            className="p-1.5 text-slate-400 hover:text-[#111318] rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {citations.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-12">
          <BookOpen className="w-6 h-6 text-slate-300 mb-3" />
          <p className="text-sm font-medium text-slate-700">No citations selected</p>
          <p className="text-xs text-slate-500 mt-1 max-w-[26ch] leading-relaxed">
            Click any inline citation number to inspect the exact passage, page number, and
            relevance scores.
          </p>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200/80">
          {citations.map((citation) => {
            const isHighlighted = activeCitationIndex === citation.citationIndex;
            return (
              <div
                key={citation.chunkId}
                ref={(el) => {
                  itemRefs.current[citation.citationIndex] = el;
                }}
                onClick={() => onSelectCitation(citation.citationIndex)}
                className={`p-5 transition-colors cursor-pointer ${
                  isHighlighted ? 'bg-[#FFF5F2]' : 'hover:bg-slate-50/80'
                }`}
              >
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span
                    className={`font-mono font-medium ${
                      isHighlighted ? 'text-[#E5482E]' : 'text-[#111318]'
                    }`}
                  >
                    [{citation.citationIndex}]
                  </span>
                  <span className="truncate">{citation.filename}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums whitespace-nowrap">
                    p. {citation.pageNumber}
                  </span>
                </div>
                <h3 className="text-sm font-medium text-[#111318] mt-1 leading-snug">
                  {citation.documentTitle}
                </h3>

                <p className="text-[13px] leading-relaxed text-slate-700 mt-2.5 whitespace-pre-wrap">
                  {citation.snippet}
                </p>

                <div className="flex items-center gap-2.5 mt-3 text-[11px] font-mono text-slate-500 tabular-nums">
                  <span>Score {citation.score.toFixed(2)}</span>
                  <span aria-hidden="true">·</span>
                  <span>Semantic {citation.semanticScore.toFixed(2)}</span>
                  <span aria-hidden="true">·</span>
                  <span>BM25 {citation.keywordScore.toFixed(2)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
