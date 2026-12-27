import React, { useEffect, useMemo, useState } from 'react';
import { FileCode2, Search, X } from 'lucide-react';
import type { IdeTreeFile } from './IdeFileTree';

interface QuickOpenModalProps {
  open: boolean;
  files: IdeTreeFile[];
  onClose: () => void;
  onSelect: (file: IdeTreeFile) => void;
}

export const QuickOpenModal: React.FC<QuickOpenModalProps> = ({
  open,
  files,
  onClose,
  onSelect,
}) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
    }
  }, [open]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return files.slice(0, 40);
    const terms = q.split(/\s+/).filter(Boolean);
    return files
      .filter((f) => {
        const hay = `${f.path ? `${f.path}/` : ''}${f.filename}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 40);
  }, [files, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-20 backdrop-blur-[1px]"
      onClick={onClose}
      data-testid="quick-open-modal"
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-[#14151a]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2.5 dark:border-zinc-800">
          <Search className="h-4 w-4 text-indigo-500" />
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
                setActiveIdx((i) => Math.min(Math.max(0, matches.length - 1), i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && matches[activeIdx]) {
                e.preventDefault();
                onSelect(matches[activeIdx]);
                onClose();
              }
            }}
            placeholder="快速打开文件（输入文件名或路径，↑↓ 选择，Enter 打开）..."
            className="flex-1 bg-transparent font-mono text-xs text-slate-900 outline-none placeholder:text-slate-400 dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto py-1">
          {matches.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">没有匹配的文件</div>
          ) : (
            matches.map((f, idx) => {
              const selected = idx === activeIdx;
              return (
                <button
                  key={f.key}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => {
                    onSelect(f);
                    onClose();
                  }}
                  className={[
                    'flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors',
                    selected
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800/70',
                  ].join(' ')}
                >
                  <FileCode2 className={`h-3.5 w-3.5 shrink-0 ${selected ? 'text-white' : 'text-indigo-500'}`} />
                  <span className="font-mono font-medium">{f.filename}</span>
                  {f.path && (
                    <span className={`truncate font-mono text-[11px] ${selected ? 'text-indigo-100' : 'text-slate-400 dark:text-zinc-500'}`}>
                      {f.path}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
