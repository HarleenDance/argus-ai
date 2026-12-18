import React, { useEffect, useState } from 'react';
import { BadgeCheck, Check, Loader2, ShieldCheck, X } from 'lucide-react';
import { useView } from '../../contexts/ViewContext';
import { ApiError, reviewsApi } from '../../lib/api';
import { formatDateTime, getVerdictMeta } from '../../lib/utils';
import { ManualReviewStatus, ReviewDetail } from '../../types';

interface ManualReviewModalProps {
  review: ReviewDetail | null;
  onReviewed: (detail: ReviewDetail) => void;
  onClose: () => void;
}

export const ManualReviewModal: React.FC<ManualReviewModalProps> = ({
  review,
  onReviewed,
  onClose,
}) => {
  const { view } = useView();
  const [verdict, setVerdict] = useState<ManualReviewStatus>('approved');
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset the form whenever a new report is opened for review.
  useEffect(() => {
    if (review) {
      setVerdict(review.manual_review_status ?? 'approved');
      setComment(review.manual_review_comment ?? '');
      setError(null);
      setSubmitting(false);
    }
  }, [review]);

  useEffect(() => {
    if (!review) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [review, onClose]);

  if (!review) {
    return null;
  }

  const verdictMeta = review.verdict ? getVerdictMeta(review.verdict) : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const detail = await reviewsApi.manualReview(view, review.id, {
        verdict,
        comment: comment.trim() || null,
      });
      onReviewed(detail);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '提交人工复核失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="人工复核审查报告"
        data-testid="manual-review-modal"
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#18181b]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-violet-600 dark:text-violet-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-50">
              人工复核审查报告
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* AI verdict reference */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/60">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-700 dark:text-zinc-300">
                AI 审查结论：
              </span>
              {verdictMeta && (
                <span
                  className={`inline-block rounded-md border px-2 py-0.5 font-medium ${verdictMeta.className}`}
                >
                  {verdictMeta.label}
                </span>
              )}
              {review.score !== null && review.score !== undefined && (
                <span className="font-mono text-slate-500 dark:text-zinc-400">
                  评分 {review.score} · 问题 {review.issues.length} 个
                </span>
              )}
            </div>
            {review.summary && (
              <p className="mt-2 line-clamp-3 leading-relaxed text-slate-600 dark:text-zinc-400">
                {review.summary}
              </p>
            )}
          </div>

          {review.manual_review_status && (
            <div className="flex items-start gap-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs text-violet-800 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300">
              <BadgeCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                已有复核结论（
                {review.manual_review_status === 'approved' ? '通过' : '驳回'}）
                {review.manual_reviewed_at && ` · ${formatDateTime(review.manual_reviewed_at)}`}
                ，本次提交将覆盖之前的记录。
              </span>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}

          {/* Verdict selection */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setVerdict('approved')}
              data-testid="manual-review-approve-option"
              className={`flex flex-col items-center gap-1.5 rounded-xl border p-3.5 transition-colors ${
                verdict === 'approved'
                  ? 'border-emerald-400 bg-emerald-50 text-emerald-700 dark:border-emerald-500/60 dark:bg-emerald-500/10 dark:text-emerald-400'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-emerald-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400'
              }`}
            >
              <Check className="h-5 w-5" />
              <span className="text-sm font-medium">复核通过</span>
              <span className="text-[11px] opacity-70">认可 AI 审查结论</span>
            </button>
            <button
              type="button"
              onClick={() => setVerdict('rejected')}
              data-testid="manual-review-reject-option"
              className={`flex flex-col items-center gap-1.5 rounded-xl border p-3.5 transition-colors ${
                verdict === 'rejected'
                  ? 'border-rose-400 bg-rose-50 text-rose-700 dark:border-rose-500/60 dark:bg-rose-500/10 dark:text-rose-400'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-rose-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400'
              }`}
            >
              <X className="h-5 w-5" />
              <span className="text-sm font-medium">复核驳回</span>
              <span className="text-[11px] opacity-70">结论有误或需重审</span>
            </button>
          </div>

          {/* Comment */}
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
              复核意见（可选，2000 字内）
            </label>
            <textarea
              rows={4}
              maxLength={2000}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              data-testid="manual-review-comment"
              placeholder="例如：结论合理，SQL 注入定位准确；或：第 2 条属于误报，实际已做参数化..."
              className="w-full resize-none rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-900 placeholder-slate-400 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-[#0d0d10] dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:bg-[#0d0d10]"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4 dark:border-zinc-800">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              data-testid="manual-review-submit-btn"
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                verdict === 'approved'
                  ? 'bg-emerald-600 hover:bg-emerald-500 dark:bg-emerald-500 dark:hover:bg-emerald-400'
                  : 'bg-rose-600 hover:bg-rose-500 dark:bg-rose-500 dark:hover:bg-rose-400'
              }`}
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              <span>提交复核结论</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
