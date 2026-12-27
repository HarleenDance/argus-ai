import React, { useEffect, useMemo, useState } from 'react';
import { Braces, Code2, Hash, ListTree, X } from 'lucide-react';

export interface OutlineSymbol {
  name: string;
  kind: 'class' | 'function' | 'interface' | 'type' | 'heading' | 'const';
  line: number;
  detail: string;
}

interface OutlineModalProps {
  open: boolean;
  filename: string;
  language: string;
  content: string;
  onSelectLine: (line: number) => void;
  onClose: () => void;
}

export function extractOutlineSymbols(content: string, language: string): OutlineSymbol[] {
  const lines = (content || '').split(/\r?\n/);
  const symbols: OutlineSymbol[] = [];
  const lang = (language || '').toLowerCase();

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (lang === 'markdown' || lang === 'md') {
      const m = /^(#{1,6})\s+(.+)$/.exec(trimmed);
      if (m) {
        symbols.push({
          name: m[2].trim(),
          kind: 'heading',
          line: i + 1,
          detail: m[1],
        });
      }
      continue;
    }

    if (lang === 'python' || lang === 'py') {
      const cls = /^class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
      if (cls) {
        symbols.push({ name: cls[1], kind: 'class', line: i + 1, detail: 'class' });
        continue;
      }
      const fn = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(trimmed);
      if (fn) {
        symbols.push({ name: fn[1], kind: 'function', line: i + 1, detail: raw.startsWith(' ') ? 'method' : 'def' });
        continue;
      }
      continue;
    }

    if (lang === 'go') {
      const fn = /^func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(trimmed);
      if (fn) {
        symbols.push({ name: fn[1], kind: 'function', line: i + 1, detail: 'func' });
        continue;
      }
      const tp = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)/.exec(trimmed);
      if (tp) {
        symbols.push({
          name: tp[1],
          kind: tp[2] === 'interface' ? 'interface' : 'class',
          line: i + 1,
          detail: tp[2],
        });
        continue;
      }
      continue;
    }

    if (lang === 'rust' || lang === 'rs') {
      const fn = /^(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
      if (fn) {
        symbols.push({ name: fn[1], kind: 'function', line: i + 1, detail: 'fn' });
        continue;
      }
      const st = /^(?:pub\s+)?(struct|enum|trait|impl)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
      if (st) {
        symbols.push({ name: st[2], kind: 'class', line: i + 1, detail: st[1] });
        continue;
      }
      continue;
    }

    // TypeScript / JavaScript / Java / C# / C++ / generic fallback
    const cls = /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:public\s+|private\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
      trimmed,
    );
    if (cls) {
      symbols.push({ name: cls[1], kind: 'class', line: i + 1, detail: 'class' });
      continue;
    }
    const iface = /^(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(trimmed);
    if (iface) {
      symbols.push({ name: iface[1], kind: 'interface', line: i + 1, detail: 'interface' });
      continue;
    }
    const tp = /^(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/.exec(trimmed);
    if (tp) {
      symbols.push({ name: tp[1], kind: 'type', line: i + 1, detail: 'type' });
      continue;
    }
    const fn = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*[<(]/.exec(trimmed);
    if (fn) {
      symbols.push({ name: fn[1], kind: 'function', line: i + 1, detail: 'function' });
      continue;
    }
    const arrow =
      /^(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)(?::\s*[^=]+)?\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/.exec(
        trimmed,
      );
    if (arrow) {
      symbols.push({ name: arrow[1], kind: 'const', line: i + 1, detail: 'const =>' });
      continue;
    }
    const fc = /^(?:export\s+)?const\s+([A-Z][A-Za-z0-9_$]*)\s*:\s*React\.FC/.exec(trimmed);
    if (fc) {
      symbols.push({ name: fc[1], kind: 'const', line: i + 1, detail: 'React.FC' });
      continue;
    }
  }
  return symbols;
}

const KIND_BADGE: Record<OutlineSymbol['kind'], { label: string; cls: string }> = {
  class: { label: 'C', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-300' },
  function: { label: 'ƒ', cls: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300' },
  interface: { label: 'I', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-300' },
  type: { label: 'T', cls: 'bg-violet-500/15 text-violet-600 dark:text-violet-300' },
  const: { label: 'λ', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' },
  heading: { label: '#', cls: 'bg-slate-500/15 text-slate-600 dark:text-zinc-300' },
};

export const OutlineModal: React.FC<OutlineModalProps> = ({
  open,
  filename,
  language,
  content,
  onSelectLine,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
    }
  }, [open]);

  const allSymbols = useMemo(() => extractOutlineSymbols(content, language), [content, language]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allSymbols;
    return allSymbols.filter(
      (s) => s.name.toLowerCase().includes(q) || s.detail.toLowerCase().includes(q),
    );
  }, [allSymbols, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-16 backdrop-blur-[1px]"
      onClick={onClose}
      data-testid="ide-outline-modal"
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-[#14151a]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2.5 dark:border-zinc-800">
          <ListTree className="h-4 w-4 text-indigo-500" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => Math.min(Math.max(0, filtered.length - 1), i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && filtered[activeIdx]) {
                e.preventDefault();
                onSelectLine(filtered[activeIdx].line);
                onClose();
              }
            }}
            placeholder={`跳转当前文件符号 · ${filename || '未打开文件'} (Ctrl+Shift+O)...`}
            data-testid="ide-outline-input"
            className="flex-1 bg-transparent font-mono text-xs text-slate-900 outline-none placeholder:text-slate-400 dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
            {filtered.length}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto py-1">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center gap-1.5 py-8 text-xs text-slate-400">
              {allSymbols.length === 0 ? (
                <>
                  <Code2 className="h-4 w-4 opacity-50" />
                  <span>当前文件未解析出函数、类或标题符号</span>
                </>
              ) : (
                <>
                  <Braces className="h-4 w-4 opacity-50" />
                  <span>未找到匹配「{query}」的符号</span>
                </>
              )}
            </div>
          ) : (
            filtered.map((sym, idx) => {
              const selected = idx === activeIdx;
              const badge = KIND_BADGE[sym.kind];
              return (
                <button
                  key={`${sym.name}-${sym.line}-${idx}`}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => {
                    onSelectLine(sym.line);
                    onClose();
                  }}
                  className={[
                    'flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors',
                    selected
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800/70',
                  ].join(' ')}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded font-mono text-[10px] font-bold ${
                        selected ? 'bg-indigo-500 text-white' : badge.cls
                      }`}
                    >
                      {sym.kind === 'heading' ? <Hash className="h-2.5 w-2.5" /> : badge.label}
                    </span>
                    <span className="truncate font-mono font-medium">{sym.name}</span>
                    <span
                      className={`shrink-0 text-[10px] ${
                        selected ? 'text-indigo-100' : 'text-slate-400 dark:text-zinc-500'
                      }`}
                    >
                      {sym.detail}
                    </span>
                  </div>
                  <span
                    className={`shrink-0 font-mono text-[10px] ${
                      selected ? 'text-indigo-100' : 'text-slate-400 dark:text-zinc-500'
                    }`}
                  >
                    :{sym.line}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
