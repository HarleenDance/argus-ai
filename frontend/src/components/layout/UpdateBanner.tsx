import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Sparkles, X } from 'lucide-react';
import { useStatus } from '../../contexts/StatusContext';

export const UpdateBanner: React.FC = () => {
  const { simulatedRelease, bannerDismissed, dismissBanner } = useStatus();

  if (!simulatedRelease || bannerDismissed) {
    return null;
  }

  const isMajor = simulatedRelease.isMajor;

  return (
    <div
      data-testid="update-banner"
      className={
        isMajor
          ? 'flex flex-wrap items-center justify-between gap-3 border-b border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900 md:px-6 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-200'
          : 'flex flex-wrap items-center justify-between gap-3 border-b border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs text-indigo-900 md:px-6 dark:border-indigo-800/60 dark:bg-indigo-950/40 dark:text-indigo-200'
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="h-4 w-4 shrink-0" />
        <span
          className={
            isMajor
              ? 'rounded-md bg-emerald-600 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white'
              : 'rounded-md bg-indigo-600 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white'
          }
        >
          {simulatedRelease.version}
        </span>
        <span className="rounded border border-current/25 px-1.5 py-0.5 text-[11px] font-medium">
          {isMajor ? '大版本发布' : '小版本发布'}
        </span>
        <span className="font-medium">{simulatedRelease.title}</span>
        <span className="hidden opacity-80 lg:inline">— {simulatedRelease.summary}</span>
      </div>

      <div className="flex items-center gap-3">
        <Link
          to="/changelog"
          className="inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline"
        >
          <span>查看详情</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
        <button
          type="button"
          onClick={dismissBanner}
          data-testid="update-banner-dismiss"
          aria-label="关闭更新提醒"
          className="rounded p-1 hover:bg-black/5 dark:hover:bg-white/10"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};
