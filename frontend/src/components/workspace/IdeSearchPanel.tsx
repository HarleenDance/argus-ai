import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, FileCode2, Loader2, Replace, Search } from 'lucide-react';
import { getDesktopBridge } from '../../lib/desktopBridge';
import { IdeInputModal, type IdePromptDialogState } from './IdeInputModal';

export interface IdeSearchHit {
  path: string;
  filename: string;
  language: string;
  line: number;
  column: number;
  preview: string;
}

interface IdeSearchPanelProps {
  isLocalMode: boolean;
  localRootPath?: string;
  cloudFiles: Array<{ path: string; filename: string; language: string; content: string }>;
  onJumpToMatch: (hit: IdeSearchHit) => void;
  replaceOpen?: boolean;
  onToggleReplace?: (open: boolean) => void;
  onReplaceCloud?: (
    query: string,
    replacement: string,
    caseSensitive: boolean,
  ) => Promise<{ filesChanged: number; replacements: number; files: string[] }>;
  onAfterReplace?: (changedFiles: string[]) => Promise<void> | void;
}

export const IdeSearchPanel: React.FC<IdeSearchPanelProps> = ({
  isLocalMode,
  localRootPath,
  cloudFiles,
  onJumpToMatch,
  replaceOpen,
  onToggleReplace,
  onReplaceCloud,
  onAfterReplace,
}) => {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [internalReplaceOpen, setInternalReplaceOpen] = useState(Boolean(replaceOpen));
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [searching, setSearching] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [matches, setMatches] = useState<IdeSearchHit[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [searched, setSearched] = useState(false);
  const [replaceNotice, setReplaceNotice] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<IdePromptDialogState | null>(null);

  useEffect(() => {
    if (typeof replaceOpen === 'boolean') {
      setInternalReplaceOpen(replaceOpen);
    }
  }, [replaceOpen]);

  const showReplace = typeof replaceOpen === 'boolean' ? replaceOpen : internalReplaceOpen;
  const setShowReplace = (next: boolean) => {
    setInternalReplaceOpen(next);
    onToggleReplace?.(next);
  };

  const runSearch = useCallback(async (opts?: { preserveNotice?: boolean }) => {
    const q = query.trim();
    if (!q) {
      setMatches([]);
      setSearched(false);
      return;
    }
    setSearching(true);
    setSearched(true);
    if (!opts?.preserveNotice) {
      setReplaceNotice(null);
    }
    try {
      const desktop = getDesktopBridge();
      if (isLocalMode && desktop && localRootPath) {
        const res = await desktop.fs.searchContent(localRootPath, q, {
          maxMatches: 120,
          caseSensitive,
        });
        setMatches(res.matches);
        setTruncated(res.truncated);
      } else {
        const needle = caseSensitive ? q : q.toLowerCase();
        const found: IdeSearchHit[] = [];
        let cut = false;
        for (const f of cloudFiles) {
          const lines = (f.content || '').split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            const hay = caseSensitive ? lines[i] : lines[i].toLowerCase();
            const col = hay.indexOf(needle);
            if (col !== -1) {
              found.push({
                path: f.path || '',
                filename: f.filename,
                language: f.language,
                line: i + 1,
                column: col + 1,
                preview: lines[i].trim().slice(0, 160),
              });
              if (found.length >= 120) {
                cut = true;
                break;
              }
            }
          }
          if (cut) break;
        }
        setMatches(found);
        setTruncated(cut);
      }
    } finally {
      setSearching(false);
    }
  }, [query, caseSensitive, isLocalMode, localRootPath, cloudFiles]);

  const triggerReplaceAll = () => {
    const q = query;
    if (!q) return;
    const desktop = getDesktopBridge();
    if (isLocalMode && (!desktop || !localRootPath)) {
      setReplaceNotice('当前模式暂不支持磁盘批量替换，请使用桌面客户端');
      return;
    }
    const distinctFiles = new Set(matches.map((m) => (m.path ? `${m.path}/${m.filename}` : m.filename))).size;
    setConfirmDialog({
      mode: 'confirm',
      title: '确认全局批量替换',
      description: `将工作区中所有「${q}」替换为「${replacement}」${
        distinctFiles > 0 ? `（当前检索至少命中 ${distinctFiles} 个文件）` : ''
      }。区分大小写：${caseSensitive ? '是' : '否'}。`,
      confirmLabel: '全部替换',
      danger: true,
      onConfirm: async () => {
        setReplacing(true);
        setReplaceNotice(null);
        try {
          let result: { filesChanged: number; replacements: number; files: string[] };
          if (isLocalMode && desktop && localRootPath) {
            result = await desktop.fs.replaceInWorkspace(localRootPath, q, replacement, {
              caseSensitive,
              maxFiles: 300,
            });
          } else if (onReplaceCloud) {
            result = await onReplaceCloud(q, replacement, caseSensitive);
          } else {
            throw new Error('当前环境未启用云端批量替换');
          }
          setReplaceNotice(
            result.replacements > 0
              ? `已替换 ${result.replacements} 处（更新 ${result.filesChanged} 个文件）`
              : '未发现需要替换的匹配项',
          );
          if (result.files.length > 0 && onAfterReplace) {
            await onAfterReplace(result.files);
          }
          await runSearch({ preserveNotice: true });
        } catch (err) {
          setReplaceNotice(err instanceof Error ? `替换失败：${err.message}` : '批量替换失败');
        } finally {
          setReplacing(false);
        }
      },
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2 border-b border-slate-100 p-2.5 dark:border-zinc-800">
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => setShowReplace(!showReplace)}
            data-testid="ide-search-toggle-replace"
            title="展开/收起全局替换 (Ctrl+Shift+H)"
            className="flex items-center justify-center rounded-md border border-slate-200 px-1 text-slate-500 hover:bg-slate-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            {showReplace ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runSearch();
              }}
              placeholder="全局搜索代码内容 (Enter)..."
              data-testid="ide-global-search-input"
              className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-2 pl-7 text-xs text-slate-800 outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>
          <button
            type="button"
            onClick={() => setCaseSensitive((v) => !v)}
            title="区分大小写"
            className={[
              'rounded-md border px-2 font-mono text-[11px] font-semibold transition-colors',
              caseSensitive
                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300'
                : 'border-slate-200 text-slate-500 hover:bg-slate-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800',
            ].join(' ')}
          >
            Aa
          </button>
        </div>

        {showReplace && (
          <div className="flex gap-1 pl-6">
            <div className="relative flex-1">
              <Replace className="pointer-events-none absolute top-2 left-2 h-3.5 w-3.5 text-slate-400" />
              <input
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && query) triggerReplaceAll();
                }}
                placeholder="替换为..."
                data-testid="ide-global-replace-input"
                className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-2 pl-7 text-xs text-slate-800 outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <button
              type="button"
              disabled={replacing || !query}
              onClick={triggerReplaceAll}
              data-testid="ide-global-replace-btn"
              className="shrink-0 rounded-md bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
              title="在整个工作区中批量替换匹配项"
            >
              {replacing ? '替换中...' : '全部替换'}
            </button>
          </div>
        )}

        {replaceNotice && (
          <div
            data-testid="ide-global-replace-notice"
            className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
          >
            {replaceNotice}
          </div>
        )}

        <div className="flex items-center justify-between text-[10px] text-slate-400 dark:text-zinc-500">
          <span>
            {searching
              ? '正在搜索...'
              : searched
                ? `命中 ${matches.length} 处${truncated ? '（已截断前 120 条）' : ''}`
                : isLocalMode && !getDesktopBridge()
                  ? '浏览器模式暂不支持全文检索，请使用桌面端'
                  : '按 Enter 开始检索工作区'}
          </span>
          <button
            type="button"
            onClick={() => void runSearch()}
            disabled={searching || !query.trim()}
            className="font-medium text-indigo-600 hover:underline disabled:opacity-40 dark:text-indigo-400"
          >
            搜索
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {searching ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            检索中...
          </div>
        ) : matches.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
            {searched ? '未找到匹配内容' : '输入关键字搜索函数、变量或错误文案'}
          </div>
        ) : (
          matches.map((hit, idx) => {
            const rel = hit.path ? `${hit.path}/${hit.filename}` : hit.filename;
            return (
              <button
                key={`${rel}:${hit.line}:${idx}`}
                type="button"
                onClick={() => onJumpToMatch(hit)}
                className="flex w-full flex-col gap-0.5 border-b border-slate-100/70 px-2.5 py-1.5 text-left transition-colors hover:bg-slate-100/80 dark:border-zinc-800/60 dark:hover:bg-zinc-800/70"
              >
                <div className="flex items-center gap-1.5 text-[11px]">
                  <FileCode2 className="h-3 w-3 shrink-0 text-indigo-500" />
                  <span className="truncate font-mono font-medium text-slate-700 dark:text-zinc-200">{rel}</span>
                  <span className="shrink-0 rounded bg-slate-100 px-1 font-mono text-[10px] text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                    :{hit.line}
                  </span>
                </div>
                <div className="truncate pl-4 font-mono text-[11px] text-slate-500 dark:text-zinc-400">
                  {hit.preview}
                </div>
              </button>
            );
          })
        )}
      </div>

      <IdeInputModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
    </div>
  );
};
