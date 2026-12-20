import React from 'react';
import { Clock, Cpu, DollarSign, Hash } from 'lucide-react';
import {
  formatDuration,
  formatScore,
  formatUsd,
  getVerdictMeta,
  toNumber,
} from '../../lib/utils';
import { ReviewDetail } from '../../types';

interface ReviewConclusionCardProps {
  review: ReviewDetail;
}

export const ReviewConclusionCard: React.FC<ReviewConclusionCardProps> = ({ review }) => {
  const verdictMeta = getVerdictMeta(review.verdict);
  const scoreValue = review.score;
  const scoreColor =
    scoreValue === null || scoreValue === undefined
      ? 'text-slate-500 dark:text-zinc-400'
      : scoreValue >= 80
        ? 'text-emerald-600 dark:text-emerald-400'
        : scoreValue >= 60
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-rose-600 dark:text-rose-400';

  return (
    <section
      data-testid="conclusion-card"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
    >
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              AI 审查结论
            </h3>
            <span
              data-testid="conclusion-verdict"
              className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${verdictMeta.className}`}
            >
              {review.verdict === 'approve' && !review.issues.length ? '未保留告警' : verdictMeta.label}
            </span>
            {review.is_fallback && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
                规则降级引擎
              </span>
            )}
            {review.github_comment_posted && (
              <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400">
                已回写 GitHub PR 评论
              </span>
            )}
          </div>
          <p className="text-sm leading-relaxed text-slate-700 dark:text-zinc-300">
            {review.summary || '本次审查未生成额外文字摘要。'}
          </p>
        </div>

        {/* Score Tile */}
        <div className="flex shrink-0 flex-col items-start rounded-xl border border-slate-200 bg-slate-50 px-5 py-3 sm:items-center dark:border-zinc-800 dark:bg-zinc-900/70">
          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
            代码质量评分
          </span>
          <div className="mt-0.5 flex items-baseline gap-1">
            <span
              data-testid="conclusion-score"
              className={`font-mono text-3xl font-bold tabular-nums ${scoreColor}`}
            >
              {formatScore(scoreValue)}
            </span>
            <span className="text-xs text-slate-400 dark:text-zinc-500">/ 100</span>
          </div>
        </div>
      </div>

      {/* Telemetry Strip */}
      <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-4 dark:border-zinc-800">
        <div className="rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-zinc-900/60">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
            <Cpu className="h-3.5 w-3.5" />
            <span>审查模型</span>
          </div>
          <div className="mt-1 truncate font-mono text-xs font-medium text-slate-900 dark:text-zinc-100">
            {review.model_used || 'rule-fallback'}
          </div>
        </div>

        <div className="rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-zinc-900/60">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
            <Hash className="h-3.5 w-3.5" />
            <span>Token 消耗</span>
          </div>
          <div className="mt-1 font-mono text-xs font-medium tabular-nums text-slate-900 dark:text-zinc-100">
            {toNumber(review.total_tokens, 0).toLocaleString()}
          </div>
        </div>

        <div className="rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-zinc-900/60">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
            <DollarSign className="h-3.5 w-3.5" />
            <span>估算费用</span>
          </div>
          <div className="mt-1 font-mono text-xs font-medium tabular-nums text-slate-900 dark:text-zinc-100">
            {formatUsd(review.estimated_cost_usd, 6)}
          </div>
        </div>

        <div className="rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-zinc-900/60">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
            <Clock className="h-3.5 w-3.5" />
            <span>总耗时</span>
          </div>
          <div className="mt-1 font-mono text-xs font-medium tabular-nums text-slate-900 dark:text-zinc-100">
            {formatDuration(review.duration_ms)}
          </div>
        </div>
      </div>
    </section>
  );
};
