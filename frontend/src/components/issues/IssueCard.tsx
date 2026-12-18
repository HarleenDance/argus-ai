import React, { useState } from 'react';
import { Check, CheckCircle2, FileCode, RotateCcw, Sparkles, Wand2 } from 'lucide-react';
import {
  getCategoryMeta,
  getIssueStatusMeta,
  getSeverityMeta,
} from '../../lib/utils';
import { IssueStatus, ReviewIssue } from '../../types';

interface IssueCardProps {
  issue: ReviewIssue;
  onToggleStatus: (issue: ReviewIssue, nextStatus: IssueStatus) => Promise<void> | void;
  onOpenFixPrompt: (issue: ReviewIssue) => void;
  onOpenAutoFix: (issue: ReviewIssue) => void;
}

export const IssueCard: React.FC<IssueCardProps> = ({
  issue,
  onToggleStatus,
  onOpenFixPrompt,
  onOpenAutoFix,
}) => {
  const [updating, setUpdating] = useState(false);

  const severityMeta = getSeverityMeta(issue.severity);
  const categoryMeta = getCategoryMeta(issue.category);
  const statusMeta = getIssueStatusMeta(issue.status);
  const isResolved = issue.status === 'resolved';

  const handleToggle = async () => {
    setUpdating(true);
    try {
      await onToggleStatus(issue, isResolved ? 'open' : 'resolved');
    } finally {
      setUpdating(false);
    }
  };

  return (
    <article
      data-testid={`issue-card-${issue.id}`}
      className={[
        'rounded-xl border bg-white p-4 shadow-sm transition-colors dark:bg-[#18181b] dark:shadow-none',
        isResolved
          ? 'border-slate-200/80 opacity-85 dark:border-zinc-800/80'
          : 'border-slate-200 dark:border-zinc-800',
      ].join(' ')}
    >
      {/* Header Badges & Title */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${severityMeta.className}`}
            >
              {severityMeta.label}
            </span>
            <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              {categoryMeta.label}
            </span>
            <span
              className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${statusMeta.className}`}
            >
              {statusMeta.label}
            </span>
            {issue.needs_manual_confirmation && (
              <span
                data-testid="issue-manual-badge"
                className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400"
              >
                待人工确认
              </span>
            )}
          </div>
          <h4 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
            {issue.title}
          </h4>
        </div>

        {/* Actions */}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={updating}
            onClick={handleToggle}
            data-testid={`issue-resolve-btn-${issue.id}`}
            className={
              isResolved
                ? 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                : 'inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/20'
            }
          >
            {isResolved ? (
              <>
                <RotateCcw className="h-3.5 w-3.5" />
                <span>重新打开</span>
              </>
            ) : (
              <>
                {updating ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                <span>标记已处理</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => onOpenFixPrompt(issue)}
            data-testid={`issue-fix-prompt-btn-${issue.id}`}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>生成 AI 修复提示词</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenAutoFix(issue)}
            data-testid={`issue-autofix-btn-${issue.id}`}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-violet-500 dark:bg-violet-500 dark:hover:bg-violet-400"
          >
            <Wand2 className="h-3.5 w-3.5" />
            <span>AI 自动修复</span>
          </button>
        </div>
      </div>

      {/* File Path & Line Number */}
      <div className="mt-2.5 flex items-center gap-1.5 font-mono text-xs text-slate-600 dark:text-zinc-400">
        <FileCode className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-zinc-500" />
        <span className="truncate">
          {issue.file_path}
          {issue.line_number !== null && issue.line_number !== undefined
            ? `:${issue.line_number}`
            : ''}
        </span>
      </div>

      {/* Evidence Snippet */}
      {issue.evidence_snippet && (
        <pre className="mt-2.5 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800 dark:border-zinc-800 dark:bg-[#0d0d10] dark:text-zinc-200">
          <code>{issue.evidence_snippet}</code>
        </pre>
      )}

      {/* Description & Suggestion */}
      <div className="mt-3 space-y-2 text-xs leading-relaxed">
        <p className="text-slate-700 dark:text-zinc-300">{issue.description}</p>
        {issue.suggestion && (
          <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 px-3 py-2 text-slate-700 dark:border-indigo-500/20 dark:bg-indigo-500/5 dark:text-zinc-300">
            <span className="font-semibold text-indigo-700 dark:text-indigo-400">修复建议：</span>
            {issue.suggestion}
          </div>
        )}
      </div>
    </article>
  );
};
