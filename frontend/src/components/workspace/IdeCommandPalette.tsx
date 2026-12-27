import React, { useEffect, useMemo, useState } from 'react';
import { Command, FolderOpen, Search, X } from 'lucide-react';

export interface IdeCommandItem {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  detail?: string;
  run: () => void;
}

interface IdeCommandPaletteProps {
  open: boolean;
  commands: IdeCommandItem[];
  onClose: () => void;
}

export const IdeCommandPalette: React.FC<IdeCommandPaletteProps> = ({
  open,
  commands,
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands.slice(0, 40);
    const terms = q.split(/\s+/).filter(Boolean);
    return commands
      .filter((c) => {
        const hay = `${c.category} ${c.label} ${c.detail || ''} ${c.shortcut || ''}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 40);
  }, [commands, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-16 backdrop-blur-[1px]"
      onClick={onClose}
      data-testid="ide-command-palette"
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-[#14151a]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2.5 dark:border-zinc-800">
          <Command className="h-4 w-4 text-indigo-500" />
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
                const cmd = filtered[activeIdx];
                onClose();
                cmd.run();
              }
            }}
            placeholder="输入 IDE 命令或历史项目名（Ctrl+Shift+P）..."
            data-testid="ide-command-palette-input"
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

        <div className="max-h-96 overflow-y-auto py-1">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center gap-1 py-8 text-xs text-slate-400">
              <Search className="h-4 w-4 opacity-50" />
              <span>未找到匹配的命令</span>
            </div>
          ) : (
            filtered.map((cmd, idx) => {
              const selected = idx === activeIdx;
              const isProject = cmd.category === '最近项目';
              return (
                <button
                  key={cmd.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => {
                    onClose();
                    cmd.run();
                  }}
                  className={[
                    'flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors',
                    selected
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800/70',
                  ].join(' ')}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {isProject && (
                      <FolderOpen className={`h-3.5 w-3.5 shrink-0 ${selected ? 'text-white' : 'text-emerald-500'}`} />
                    )}
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        selected
                          ? 'bg-indigo-500 text-white'
                          : 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400'
                      }`}
                    >
                      {cmd.category}
                    </span>
                    <span className="truncate font-medium">{cmd.label}</span>
                    {cmd.detail && (
                      <span
                        className={`truncate font-mono text-[10px] ${
                          selected ? 'text-indigo-100' : 'text-slate-400 dark:text-zinc-500'
                        }`}
                      >
                        {cmd.detail}
                      </span>
                    )}
                  </div>
                  {cmd.shortcut && (
                    <kbd
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                        selected
                          ? 'bg-indigo-500 text-white'
                          : 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400'
                      }`}
                    >
                      {cmd.shortcut}
                    </kbd>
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
