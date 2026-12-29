import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  GitMerge,
  Layers,
  Loader2,
  Sparkles,
} from 'lucide-react';
import type { ConflictResolutionChoice, GitConflictBlock } from '../../lib/gitConflict';

interface ConflictResolverBarProps {
  relPath: string;
  conflicts: GitConflictBlock[];
  /** True if this file had unresolved conflicts in the current session and is now clean. */
  justCleared: boolean;
  /** True when local Git mode is available so we can offer one-click save + git add. */
  canStageResolved: boolean;
  stagingResolved?: boolean;
  onJumpToConflict: (block: GitConflictBlock) => void;
  onResolveOne: (index: number, choice: ConflictResolutionChoice) => void;
  onResolveAll: (choice: 'current' | 'incoming' | 'both') => void;
  onAskAiMerge: (block: GitConflictBlock) => void;
  onSaveAndMarkResolved?: () => void;
  onDismissCleared?: () => void;
}

export const ConflictResolverBar: React.FC<ConflictResolverBarProps> = ({
  relPath,
  conflicts,
  justCleared,
  canStageResolved,
  stagingResolved = false,
  onJumpToConflict,
  onResolveOne,
  onResolveAll,
  onAskAiMerge,
  onSaveAndMarkResolved,
  onDismissCleared,
}) => {
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (conflicts.length === 0) {
      setActiveIdx(0);
    } else if (activeIdx >= conflicts.length) {
      setActiveIdx(conflicts.length - 1);
    }
  }, [conflicts.length, activeIdx]);

  if (conflicts.length === 0 && !justCleared) return null;

  if (conflicts.length === 0 && justCleared) {
    return (
      <div
        data-testid="conflict-cleared-bar"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50/90 px-3 py-1.5 text-xs dark:border-emerald-500/30 dark:bg-emerald-500/12"
      >
        <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-200">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span className="font-semibold">
            当前文件（{relPath}）的所有冲突标记已清空
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {canStageResolved && onSaveAndMarkResolved && (
            <button
              type="button"
              data-testid="conflict-mark-resolved-btn"
              disabled={stagingResolved}
              onClick={onSaveAndMarkResolved}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {stagingResolved ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Check className="h-3 w-3" />
              )}
              保存并标记已解决 (git add)
            </button>
          )}
          {onDismissCleared && (
            <button
              type="button"
              onClick={onDismissCleared}
              className="rounded-md border border-emerald-300/70 px-2 py-1 text-[11px] text-emerald-700 hover:bg-emerald-100/70 dark:border-emerald-500/30 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
            >
              收起
            </button>
          )}
        </div>
      </div>
    );
  }

  const current = conflicts[Math.min(activeIdx, conflicts.length - 1)];

  const goTo = (nextIndex: number) => {
    const safe = ((nextIndex % conflicts.length) + conflicts.length) % conflicts.length;
    setActiveIdx(safe);
    onJumpToConflict(conflicts[safe]);
  };

  return (
    <div
      data-testid="conflict-resolver-bar"
      className="flex shrink-0 flex-col gap-1.5 border-b border-amber-300/80 bg-amber-50/95 px-3 py-2 text-xs dark:border-amber-500/35 dark:bg-[#191b26]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full border border-rose-300 bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:border-rose-500/45 dark:bg-rose-500/20 dark:text-rose-200">
            <AlertTriangle className="h-3 w-3 shrink-0" />
            检测到 {conflicts.length} 处 Git 合并冲突
          </span>
          <span className="truncate font-mono text-[11px] text-slate-600 dark:text-zinc-300">
            冲突 {activeIdx + 1}/{conflicts.length} · L{current.startLine}–L{current.endLine}
            <span className="mx-1.5 text-slate-400">·</span>
            <span className="text-emerald-700 dark:text-emerald-300">{current.currentLabel}</span>
            <span className="mx-1 text-slate-400">↔</span>
            <span className="text-sky-700 dark:text-sky-300">{current.incomingLabel}</span>
          </span>
        </div>

        <div className="flex items-center gap-1">
          {conflicts.length > 1 && (
            <>
              <button
                type="button"
                data-testid="conflict-prev-btn"
                onClick={() => goTo(activeIdx - 1)}
                title="上一处冲突"
                className="inline-flex items-center rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                data-testid="conflict-next-btn"
                onClick={() => goTo(activeIdx + 1)}
                title="下一处冲突"
                className="inline-flex items-center rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => onJumpToConflict(current)}
            className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            定位行号
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="conflict-accept-current"
            onClick={() => onResolveOne(activeIdx, 'current')}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-sm hover:bg-emerald-500"
            title={`保留当前分支（${current.currentLabel}）的代码，移除冲突标记`}
          >
            <Check className="h-3 w-3" />
            采用当前 ({current.currentLabel})
          </button>
          <button
            type="button"
            data-testid="conflict-accept-incoming"
            onClick={() => onResolveOne(activeIdx, 'incoming')}
            className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-sm hover:bg-sky-500"
            title={`采用传入分支（${current.incomingLabel}）的代码，移除冲突标记`}
          >
            <GitMerge className="h-3 w-3" />
            采用传入 ({current.incomingLabel})
          </button>
          <button
            type="button"
            data-testid="conflict-accept-both"
            onClick={() => onResolveOne(activeIdx, 'both')}
            className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-sm hover:bg-indigo-500"
            title="同时保留当前和传入两边的代码"
          >
            <Layers className="h-3 w-3" />
            保留两者
          </button>
          <button
            type="button"
            data-testid="conflict-ai-merge"
            onClick={() => onAskAiMerge(current)}
            className="inline-flex items-center gap-1 rounded-md bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-sm hover:bg-violet-500"
            title="把此冲突块和上下文交给右侧 AI 助手智能合并"
          >
            <Sparkles className="h-3 w-3" />
            AI 智能合并
          </button>
        </div>

        {conflicts.length > 1 && (
          <div className="flex items-center gap-1.5 text-[10.5px]">
            <span className="text-slate-400 dark:text-zinc-500">批量：</span>
            <button
              type="button"
              data-testid="conflict-accept-all-current"
              onClick={() => onResolveAll('current')}
              className="rounded border border-emerald-300/80 bg-white/80 px-2 py-0.5 font-medium text-emerald-700 hover:bg-emerald-50 dark:border-emerald-500/35 dark:bg-zinc-900/70 dark:text-emerald-300 dark:hover:bg-emerald-500/15"
            >
              全部采用当前
            </button>
            <button
              type="button"
              data-testid="conflict-accept-all-incoming"
              onClick={() => onResolveAll('incoming')}
              className="rounded border border-sky-300/80 bg-white/80 px-2 py-0.5 font-medium text-sky-700 hover:bg-sky-50 dark:border-sky-500/35 dark:bg-zinc-900/70 dark:text-sky-300 dark:hover:bg-sky-500/15"
            >
              全部采用传入
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
