import type { ReactNode } from 'react';
import type { RetrievedCitation } from '../shared/types.ts';

interface MarkdownRendererProps {
  content: string;
  citations?: RetrievedCitation[];
  activeCitationIndex?: number | null;
  onSelectCitation?: (citationIndex: number) => void;
}

function renderInline(
  text: string,
  citations: RetrievedCitation[] | undefined,
  activeCitationIndex: number | null | undefined,
  onSelectCitation: ((citationIndex: number) => void) | undefined
): ReactNode[] {
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\[\d+(?:\s*,\s*\d+)*\])/g;
  const parts = text.split(tokenRegex);

  return parts.map((part, idx) => {
    if (!part) return null;

    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[#111318]">
          {part.slice(2, -2)}
        </strong>
      );
    }

    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="font-mono text-[13px] bg-slate-100 text-slate-800 px-1.5 py-0.5 rounded"
        >
          {part.slice(1, -1)}
        </code>
      );
    }

    if (/^\[\d+(?:\s*,\s*\d+)*\]$/.test(part)) {
      const nums = part
        .slice(1, -1)
        .split(',')
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isFinite(n));

      return (
        <span key={idx} className="inline-flex items-baseline gap-0.5 mx-0.5">
          {nums.map((num) => {
            const matched = citations?.find((c) => c.citationIndex === num);
            const isActive = activeCitationIndex === num;
            return (
              <button
                key={num}
                type="button"
                onClick={() => onSelectCitation?.(num)}
                title={
                  matched
                    ? `${matched.documentTitle} (p. ${matched.pageNumber})`
                    : `Source ${num}`
                }
                className={`font-mono text-[11px] font-medium px-1.5 py-0.5 rounded transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5482E] ${
                  isActive
                    ? 'bg-[#E5482E] text-white'
                    : 'bg-[#FFF3F0] text-[#C8371E] hover:bg-[#FFE4DE]'
                }`}
              >
                [{num}]
              </button>
            );
          })}
        </span>
      );
    }

    return <span key={idx}>{part}</span>;
  });
}

export function MarkdownRenderer({
  content,
  citations,
  activeCitationIndex,
  onSelectCitation,
}: MarkdownRendererProps) {
  const lines = content.split('\n');
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];
  let orderedItems: string[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];

  const flushLists = (keyPrefix: string) => {
    if (listItems.length > 0) {
      blocks.push(
        <ul
          key={`${keyPrefix}-ul`}
          className="list-disc pl-5 space-y-1.5 text-[15px] leading-relaxed text-slate-700 my-2.5"
        >
          {listItems.map((item, idx) => (
            <li key={idx}>
              {renderInline(item, citations, activeCitationIndex, onSelectCitation)}
            </li>
          ))}
        </ul>
      );
      listItems = [];
    }
    if (orderedItems.length > 0) {
      blocks.push(
        <ol
          key={`${keyPrefix}-ol`}
          className="list-decimal pl-5 space-y-1.5 text-[15px] leading-relaxed text-slate-700 my-2.5"
        >
          {orderedItems.map((item, idx) => (
            <li key={idx}>
              {renderInline(item, citations, activeCitationIndex, onSelectCitation)}
            </li>
          ))}
        </ol>
      );
      orderedItems = [];
    }
  };

  lines.forEach((rawLine, index) => {
    const trimmed = rawLine.trim();

    if (trimmed.startsWith('```')) {
      flushLists(`code-${index}`);
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLines = [];
      } else {
        inCodeBlock = false;
        blocks.push(
          <pre
            key={`pre-${index}`}
            className="my-3 p-3.5 text-xs font-mono text-slate-800 bg-[#F7F8FA] border border-slate-200/80 rounded-xl overflow-x-auto leading-relaxed"
          >
            {codeLines.join('\n')}
          </pre>
        );
        codeLines = [];
      }
      return;
    }

    if (inCodeBlock) {
      codeLines.push(rawLine);
      return;
    }

    if (!trimmed) {
      flushLists(`line-${index}`);
      return;
    }

    if (trimmed.startsWith('### ')) {
      flushLists(`line-${index}`);
      blocks.push(
        <h4
          key={`h4-${index}`}
          className="text-sm font-semibold text-[#111318] mt-4 mb-1.5 tracking-tight"
        >
          {renderInline(trimmed.slice(4), citations, activeCitationIndex, onSelectCitation)}
        </h4>
      );
      return;
    }

    if (trimmed.startsWith('## ')) {
      flushLists(`line-${index}`);
      blocks.push(
        <h3
          key={`h3-${index}`}
          className="text-[15px] font-semibold text-[#111318] mt-5 mb-2 pb-1.5 border-b border-slate-200/80 tracking-tight"
        >
          {renderInline(trimmed.slice(3), citations, activeCitationIndex, onSelectCitation)}
        </h3>
      );
      return;
    }

    if (trimmed.startsWith('# ')) {
      flushLists(`line-${index}`);
      blocks.push(
        <h2
          key={`h2-${index}`}
          className="text-lg font-semibold text-[#111318] mt-4 mb-2 tracking-tight"
        >
          {renderInline(trimmed.slice(2), citations, activeCitationIndex, onSelectCitation)}
        </h2>
      );
      return;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      if (orderedItems.length > 0) flushLists(`line-${index}`);
      listItems.push(trimmed.replace(/^[-*]\s+/, ''));
      return;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      if (listItems.length > 0) flushLists(`line-${index}`);
      orderedItems.push(trimmed.replace(/^\d+\.\s+/, ''));
      return;
    }

    flushLists(`line-${index}`);
    blocks.push(
      <p key={`p-${index}`} className="text-[15px] leading-7 text-slate-700 my-2">
        {renderInline(trimmed, citations, activeCitationIndex, onSelectCitation)}
      </p>
    );
  });

  if (inCodeBlock && codeLines.length > 0) {
    blocks.push(
      <pre
        key="pre-final"
        className="my-3 p-3.5 text-xs font-mono text-slate-800 bg-[#F7F8FA] border border-slate-200/80 rounded-xl overflow-x-auto leading-relaxed"
      >
        {codeLines.join('\n')}
      </pre>
    );
  }

  flushLists('end');

  return <div className="max-w-[72ch]">{blocks}</div>;
}
