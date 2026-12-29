import React, { useMemo, useState } from 'react';
import { Check, Copy, Eye, Replace } from 'lucide-react';

interface RichMarkdownViewProps {
  content: string;
  /** Optional workspace code-block actions (highlight in editor / apply). */
  onHighlightCode?: (code: string, lang: string) => void;
  onApplyCode?: (code: string) => void;
  compact?: boolean;
}

type Segment =
  | { type: 'text'; value: string }
  | { type: 'code'; lang: string; value: string };

function splitCodeFences(raw: string): Segment[] {
  const segments: Segment[] = [];
  const fenceRegex = /```([a-zA-Z0-9_+#.-]*)\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: raw.slice(lastIndex, match.index) });
    }
    segments.push({
      type: 'code',
      lang: (match[1] || 'text').toLowerCase(),
      value: match[2].replace(/\n$/, ''),
    });
    lastIndex = fenceRegex.lastIndex;
  }
  if (lastIndex < raw.length) {
    segments.push({ type: 'text', value: raw.slice(lastIndex) });
  }
  return segments;
}

function renderInline(text: string): React.ReactNode[] {
  // Handle inline `code`, **bold**, and *italic* cleanly without dangerouslySetInnerHTML
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={i}
          className="mx-0.5 rounded bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[11px] text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={i} className="font-semibold text-slate-900 dark:text-zinc-50">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={i}>{tok}</React.Fragment>;
  });
}

const CodeBlockCard: React.FC<{
  lang: string;
  code: string;
  onHighlightCode?: (code: string, lang: string) => void;
  onApplyCode?: (code: string) => void;
}> = ({ lang, code, onHighlightCode, onApplyCode }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  };

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-slate-200/90 bg-[#0d1117] text-zinc-100 shadow-sm dark:border-zinc-700/80">
      <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-[#161b22] px-3 py-1.5">
        <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-zinc-400">
          {lang || 'code'}
        </span>
        <div className="flex items-center gap-1.5">
          {onHighlightCode && (
            <button
              type="button"
              onClick={() => onHighlightCode(code, lang)}
              title="在编辑器中高亮预览变更位置"
              className="inline-flex items-center gap-1 rounded-md bg-indigo-500/20 px-2 py-0.5 text-[10px] font-medium text-indigo-300 transition-colors hover:bg-indigo-500/35"
            >
              <Eye className="h-3 w-3" />
              高亮预览
            </button>
          )}
          {onApplyCode && (
            <button
              type="button"
              onClick={() => onApplyCode(code)}
              title="将此代码块应用到编辑器"
              className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-300 transition-colors hover:bg-emerald-500/35"
            >
              <Replace className="h-3 w-3" />
              应用
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      </div>
      <pre className="argus-slim-scroll max-h-64 overflow-auto px-3 py-2.5 font-mono text-[11px] leading-relaxed text-zinc-200">
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const RichMarkdownView: React.FC<RichMarkdownViewProps> = ({
  content,
  onHighlightCode,
  onApplyCode,
  compact = false,
}) => {
  const segments = useMemo(() => splitCodeFences(content || ''), [content]);

  return (
    <div className={compact ? 'space-y-1.5 text-[12px] leading-relaxed' : 'space-y-2 text-[12.5px] leading-relaxed'}>
      {segments.map((seg, segIdx) => {
        if (seg.type === 'code') {
          return (
            <CodeBlockCard
              key={segIdx}
              lang={seg.lang}
              code={seg.value}
              onHighlightCode={onHighlightCode}
              onApplyCode={onApplyCode}
            />
          );
        }

        const lines = seg.value.split(/\r?\n/);
        const nodes: React.ReactNode[] = [];
        let listItems: { ordered: boolean; text: string }[] = [];

        const flushList = (keyBase: string) => {
          if (listItems.length === 0) return;
          const ordered = listItems[0].ordered;
          const ListTag = ordered ? 'ol' : 'ul';
          nodes.push(
            <ListTag
              key={keyBase}
              className={
                ordered
                  ? 'my-1 list-decimal space-y-1 pl-4 text-slate-700 dark:text-zinc-200'
                  : 'my-1 list-disc space-y-1 pl-4 text-slate-700 dark:text-zinc-200'
              }
            >
              {listItems.map((it, idx) => (
                <li key={idx} className="break-words">
                  {renderInline(it.text)}
                </li>
              ))}
            </ListTag>,
          );
          listItems = [];
        };

        lines.forEach((line, idx) => {
          const trimmed = line.trim();
          const key = `${segIdx}-${idx}`;
          if (!trimmed) {
            flushList(`fl-${key}`);
            return;
          }

          const ulMatch = /^[-*•]\s+(.*)$/.exec(trimmed);
          const olMatch = /^\d+\.\s+(.*)$/.exec(trimmed);
          if (ulMatch) {
            if (listItems.length > 0 && listItems[0].ordered) flushList(`fl-${key}`);
            listItems.push({ ordered: false, text: ulMatch[1] });
            return;
          }
          if (olMatch) {
            if (listItems.length > 0 && !listItems[0].ordered) flushList(`fl-${key}`);
            listItems.push({ ordered: true, text: olMatch[1] });
            return;
          }

          flushList(`fl-${key}`);

          if (trimmed.startsWith('### ')) {
            nodes.push(
              <h4 key={key} className="pt-1 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                {renderInline(trimmed.slice(4))}
              </h4>,
            );
          } else if (trimmed.startsWith('## ')) {
            nodes.push(
              <h3 key={key} className="pt-1.5 text-[13px] font-semibold text-slate-900 dark:text-zinc-50">
                {renderInline(trimmed.slice(3))}
              </h3>,
            );
          } else if (trimmed.startsWith('# ')) {
            nodes.push(
              <h2 key={key} className="pt-1.5 text-sm font-bold text-slate-900 dark:text-zinc-50">
                {renderInline(trimmed.slice(2))}
              </h2>,
            );
          } else if (trimmed.startsWith('> ')) {
            nodes.push(
              <blockquote
                key={key}
                className="my-1 border-l-2 border-indigo-400/70 bg-indigo-50/40 py-1 pl-2.5 text-[11.5px] text-slate-600 dark:bg-indigo-500/10 dark:text-zinc-300"
              >
                {renderInline(trimmed.slice(2))}
              </blockquote>,
            );
          } else if (/^---+$/.test(trimmed)) {
            nodes.push(<hr key={key} className="my-2 border-slate-200/80 dark:border-zinc-700/70" />);
          } else {
            nodes.push(
              <p key={key} className="break-words text-slate-700 dark:text-zinc-200">
                {renderInline(line)}
              </p>,
            );
          }
        });

        flushList(`fl-end-${segIdx}`);
        return <React.Fragment key={segIdx}>{nodes}</React.Fragment>;
      })}
    </div>
  );
};

export default RichMarkdownView;
