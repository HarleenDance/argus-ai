import { PatchCheck } from './PatchCheck';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BadgeCheck,
  Check,
  Copy,
  FileCode,
  Loader2,
  RefreshCw,
  Wand2,
  X,
} from 'lucide-react';
import { useView } from '../../contexts/ViewContext';
import { ApiError, issuesApi } from '../../lib/api';
import { copyToClipboard, formatDateTime } from '../../lib/utils';
import { IssueAutoFix, ReviewIssue } from '../../types';

interface AutoFixDrawerProps {
  issue: ReviewIssue | null;
  onIssueResolved?: (issue: ReviewIssue) => void;
  onClose: () => void;
}

const POLL_INTERVAL_MS = 2000;

const CONFIDENCE_META: Record<string, { label: string; className: string }> = {
  high: {
    label: '高置信度',
    className:
      'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400',
  },
  medium: {
    label: '中置信度',
    className:
      'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400',
  },
  low: {
    label: '低置信度',
    className:
      'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400',
  },
};

const REVIEW_STATUS_META: Record<string, { label: string; className: string }> = {
  unreviewed: {
    label: '待人工审核',
    className:
      'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400',
  },
  approved: {
    label: '人工已批准',
    className:
      'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400',
  },
  rejected: {
    label: '人工已拒绝',
    className:
      'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400',
  },
};

export const AutoFixDrawer: React.FC<AutoFixDrawerProps> = ({
  issue,
  onIssueResolved,
  onClose,
}) => {
  const { view } = useView();
  const [fix, setFix] = useState<IssueAutoFix | null>(null);
  const [kicking, setKicking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [reviewing, setReviewing] = useState<'approved' | 'rejected' | null>(null);
  const [reviewCommentInput, setReviewCommentInput] = useState('');
  const [appliedInfo, setAppliedInfo] = useState<{ filename: string; created: boolean } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [copied, setCopied] = useState(false);
  const pollRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const poll = useCallback(
    async (issueId: string) => {
      try {
        const res = await issuesApi.getAutoFix(view, issueId);
        setFix(res.fix);
        setNotFound(false);
        if (res.fix.status === 'completed' || res.fix.status === 'failed') {
          stopPolling();
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
          stopPolling();
          return;
        }
        setError(err instanceof ApiError ? err.message : '查询自动修复状态失败');
      }
    },
    [view, stopPolling],
  );

  // Reset state whenever a new issue is opened.
  useEffect(() => {
    stopPolling();
    setFix(null);
    setKicking(false);
    setApplying(false);
    setReviewing(null);
    setReviewCommentInput('');
    setAppliedInfo(null);
    setError(null);
    setNotFound(false);
    setCopied(false);

    if (issue) {
      void poll(issue.id);
    }
    return stopPolling;
  }, [issue, poll, stopPolling]);

  // Poll while pending/running.
  useEffect(() => {
    if (!issue || !fix) return;
    if (fix.status !== 'pending' && fix.status !== 'running') return;
    stopPolling();
    pollRef.current = window.setInterval(() => void poll(issue.id), POLL_INTERVAL_MS);
    return stopPolling;
  }, [issue, fix, poll, stopPolling]);

  useEffect(() => {
    if (!issue) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [issue, onClose]);

  const handleGenerate = async () => {
    if (!issue || kicking) return;
    setKicking(true);
    setError(null);
    setAppliedInfo(null);
    setCopied(false);
    try {
      const res = await issuesApi.generateAutoFix(view, issue.id);
      setFix(res.fix);
      setNotFound(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '发起自动修复失败，请稍后重试');
    } finally {
      setKicking(false);
    }
  };

  const handleReview = async (verdict: 'approved' | 'rejected') => {
    if (!issue || !fix || reviewing) return;
    setReviewing(verdict);
    setError(null);
    try {
      const res = await issuesApi.reviewAutoFix(view, issue.id, {
        verdict,
        comment: reviewCommentInput.trim() || null,
      });
      setFix(res.fix);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '提交人工审核失败，请稍后重试');
    } finally {
      setReviewing(null);
    }
  };

  const handleApply = async () => {
    if (!issue || !fix || applying) return;
    setApplying(true);
    setError(null);
    try {
      const res = await issuesApi.applyAutoFix(view, issue.id);
      setFix(res.fix);
      setAppliedInfo({ filename: res.filename, created: res.created });
      if (res.issue.status === 'resolved') {
        onIssueResolved?.(res.issue);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '应用修复失败，请稍后重试');
    } finally {
      setApplying(false);
    }
  };

  const handleCopy = async () => {
    if (!fix?.patch_code) return;
    const ok = await copyToClipboard(fix.patch_code);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  };

  if (!issue) {
    return null;
  }

  const isRunning = fix?.status === 'running' || fix?.status === 'pending' || kicking;
  const confidenceMeta = fix?.confidence ? CONFIDENCE_META[fix.confidence] : null;
  const canApply =
    fix?.status === 'completed' &&
    !!fix.patch_code &&
    !fix.applied_at &&
    fix.review_status === 'approved';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="AI 自动修复"
        data-testid="auto-fix-drawer"
        className="flex h-full w-full max-w-2xl flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#18181b]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-zinc-800">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Wand2 className="h-4 w-4 shrink-0 text-violet-500" />
              <h3 className="text-base font-semibold text-slate-900 dark:text-zinc-50">
                AI 自动修复代码
              </h3>
            </div>
            <p className="mt-1 truncate text-xs text-slate-500 dark:text-zinc-400">
              {issue.title} · <span className="font-mono">{issue.file_path}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭抽屉"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}

          {/* Empty state: no fix generated yet */}
          {notFound && !fix && (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Wand2 className="mb-3 h-8 w-8 text-violet-400" />
              <p className="text-sm font-medium text-slate-700 dark:text-zinc-300">
                尚未生成自动修复
              </p>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
                AI 将读取问题上下文（优先匹配工作区中的同名文件）生成修复代码，
                审核通过后可写回工作区。只有完整文件通过修复验证才自动关闭问题。
              </p>
              <button
                type="button"
                onClick={() => void handleGenerate()}
                data-testid="auto-fix-generate-btn"
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-violet-500 dark:bg-violet-500 dark:hover:bg-violet-400"
              >
                <Wand2 className="h-3.5 w-3.5" />
                <span>生成 AI 修复</span>
              </button>
            </div>
          )}

          {/* Running state */}
          {isRunning && fix && (
            <div className="flex flex-col items-center justify-center py-16 text-sm text-slate-500 dark:text-zinc-400">
              <Loader2 className="mb-2 h-6 w-6 animate-spin text-violet-500" />
              <span>AI 正在分析问题并生成修复代码...</span>
              <span className="mt-1 text-[11px] text-slate-400 dark:text-zinc-500">
                状态：{fix.status === 'running' ? '生成中' : '排队中'} · 自动轮询每 2 秒
              </span>
            </div>
          )}

          {/* Failed state */}
          {fix?.status === 'failed' && (
            <div className="space-y-3">
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                <p className="font-medium">生成失败</p>
                <p className="mt-1 break-all font-mono text-[11px] opacity-80">
                  {fix.error_message || '未知错误'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleGenerate()}
                data-testid="auto-fix-regenerate-btn"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>重新生成</span>
              </button>
            </div>
          )}

          {/* Completed state */}
          {fix?.status === 'completed' && fix.patch_code && (
            <>
              {/* Metadata badges */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                    {fix.model_used || 'unknown'}
                  </span>
                  <span
                    className={
                      fix.is_fallback
                        ? 'rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400'
                        : 'rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400'
                    }
                  >
                    {fix.is_fallback ? '确定性降级模板' : 'AI 模型生成'}
                  </span>
                  {confidenceMeta && (
                    <span
                      data-testid="auto-fix-confidence"
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${confidenceMeta.className}`}
                    >
                      {confidenceMeta.label}
                    </span>
                  )}
                  {fix.review_status && (
                    <span
                      data-testid="auto-fix-review-status"
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                        REVIEW_STATUS_META[fix.review_status].className
                      }`}
                    >
                      {REVIEW_STATUS_META[fix.review_status].label}
                    </span>
                  )}
                  <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
                    {fix.context_mode === 'full_file' ? '完整文件上下文' : '缺陷片段上下文'}
                  </span>
                  <span className="text-[11px] text-slate-400 dark:text-zinc-500">
                    {formatDateTime(fix.created_at)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>复制代码</span>
                    </>
                  )}
                </button>
              </div>

              {/* Applied banner */}
              {fix.applied_at && appliedInfo === null && (
                <div
                  data-testid="auto-fix-applied-banner"
                  className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400"
                >
                  <BadgeCheck className="h-4 w-4 shrink-0" />
                  <span>该修复已于 {formatDateTime(fix.applied_at)} 写入工作区。</span>
                </div>
              )}

              {/* Explanation */}
              {fix.explanation && (
                <div className="rounded-lg border border-violet-100 bg-violet-50/60 px-3 py-2 text-xs leading-relaxed text-slate-700 dark:border-violet-500/20 dark:bg-violet-500/5 dark:text-zinc-300">
                  <span className="font-semibold text-violet-700 dark:text-violet-400">
                    修复说明：
                  </span>
                  {fix.explanation}
                </div>
              )}

              {/* Original evidence vs patch */}
              {issue.evidence_snippet && (
                <div>
                  <div className="mb-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-300">
                    原缺陷代码
                  </div>
                  <pre
                    data-testid="auto-fix-original-code"
                    className="max-h-40 overflow-auto rounded-xl border border-rose-200 bg-rose-50/50 p-3 font-mono text-xs leading-relaxed text-slate-800 dark:border-rose-500/20 dark:bg-rose-500/5 dark:text-zinc-200"
                  >
                    <code>{issue.evidence_snippet}</code>
                  </pre>
                </div>
              )}

              <div>
                <div className="mb-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  修复后代码
                  {fix.context_mode === 'full_file' && (
                    <span className="ml-1 font-normal text-slate-400 dark:text-zinc-500">
                      （完整文件，将整体覆盖工作区文件）
                    </span>
                  )}
                </div>
                <pre
                  data-testid="auto-fix-patch-code"
                  className="max-h-[42vh] overflow-auto rounded-xl border border-emerald-200 bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-800 dark:border-emerald-500/30 dark:bg-[#0d0d10] dark:text-zinc-200"
                >
                  <code>{fix.patch_code}</code>
                </pre>
              </div>

              {!fix.applied_at && fix.context_mode === 'full_file' && issue.file_path.endsWith('.py') &&
                <PatchCheck key={fix.completed_at} fix={fix} update={setFix}/>}
              {/* Human review gate (v0.19.0) */}
              {!fix.applied_at && (
                <div
                  data-testid="auto-fix-review-panel"
                  className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-zinc-700 dark:bg-zinc-800/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                      人工审核
                    </span>
                    <span className="text-[11px] text-slate-400 dark:text-zinc-500">
                      只有审核通过的补丁才能应用到工作区
                    </span>
                  </div>

                  {fix.review_comment && (
                    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs leading-relaxed text-slate-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                      <span className="font-semibold">上次审核意见：</span>
                      {fix.review_comment}
                      {fix.reviewed_at && (
                        <span className="ml-1 text-[11px] text-slate-400 dark:text-zinc-500">
                          （{formatDateTime(fix.reviewed_at)}）
                        </span>
                      )}
                    </div>
                  )}

                  <textarea
                    value={reviewCommentInput}
                    onChange={(e) => setReviewCommentInput(e.target.value)}
                    maxLength={2000}
                    rows={2}
                    data-testid="auto-fix-review-comment"
                    placeholder="审核意见（可选）：通过原因 / 拒绝原因..."
                    className="w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs leading-relaxed text-slate-900 placeholder-slate-400 focus:border-violet-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
                  />

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleReview('approved')}
                      disabled={reviewing !== null}
                      data-testid="auto-fix-approve-btn"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-emerald-500 dark:hover:bg-emerald-400"
                    >
                      {reviewing === 'approved' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      <span>审核通过</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReview('rejected')}
                      disabled={reviewing !== null}
                      data-testid="auto-fix-reject-btn"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400"
                    >
                      {reviewing === 'rejected' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <X className="h-3.5 w-3.5" />
                      )}
                      <span>审核拒绝</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Apply / Re-generate actions */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {canApply && (
                  <button
                    type="button"
                    onClick={() => void handleApply()}
                    disabled={applying}
                    data-testid="auto-fix-apply-btn"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:opacity-50 dark:bg-emerald-500 dark:hover:bg-emerald-400"
                  >
                    {applying ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileCode className="h-3.5 w-3.5" />
                    )}
                    <span>{fix.applied_file_id ? '重新应用' : '应用到工作区'}</span>
                  </button>
                )}
                {fix.applied_at && !applying && (
                  <button
                    type="button"
                    onClick={() => void handleApply()}
                    data-testid="auto-fix-apply-btn"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400"
                  >
                    <FileCode className="h-3.5 w-3.5" />
                    <span>再次应用</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleGenerate()}
                  data-testid="auto-fix-regenerate-btn"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>重新生成</span>
                </button>
              </div>

              {/* Apply result */}
              {appliedInfo && (
                <div
                  data-testid="auto-fix-apply-result"
                  className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs leading-relaxed text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400"
                >
                  <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    修复已{appliedInfo.created ? '写入新文件' : '覆盖原文件'}：
                    <span className="font-mono">
                      {appliedInfo.created ? 'autofix/' : ''}
                      {appliedInfo.filename}
                    </span>
                    {fix.validation?.state === 'verified' ? '，回归验证通过，已处理。' : '，尚未通过验证，问题状态不变。'}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
};
