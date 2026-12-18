import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Circle, Loader2, Radio, XCircle } from 'lucide-react';
import { useStatus } from '../../contexts/StatusContext';
import { useView } from '../../contexts/ViewContext';
import { ApiError, reviewsApi, streamReviewEvents } from '../../lib/api';
import { isActiveReviewStatus } from '../../lib/utils';
import {
  ReviewDetail,
  ReviewStepKey,
  SseCompletedPayload,
  SseFailedPayload,
  SseStagePayload,
  StepExecutionStatus,
} from '../../types';

interface ReviewProcessMatrixProps {
  review: ReviewDetail;
  onReviewRefresh: () => Promise<void> | void;
  onSseMetaUpdate?: (meta: SseCompletedPayload['meta']) => void;
}

interface StepDefinition {
  key: 'parsing' | 'llm_review' | 'persisting' | 'completed';
  title: string;
  description: string;
}

const STEPS: StepDefinition[] = [
  { key: 'parsing', title: '1. Diff 解析', description: '过滤 lock/min.js 与字符上限检查' },
  { key: 'llm_review', title: '2. AI 审查', description: '结构化漏洞分析与评分推理' },
  { key: 'persisting', title: '3. 结果落库', description: '持久化审查结论、问题与用量统计' },
  { key: 'completed', title: '4. 生成报告', description: '发布报告并通知关联渠道' },
];

const STEP_ORDER: Record<ReviewStepKey, number> = {
  parsing: 0,
  llm_review: 1,
  persisting: 2,
  completed: 3,
  failed: 3,
};

function computeInitialStepStates(
  review: ReviewDetail,
): Record<StepDefinition['key'], StepExecutionStatus> {
  if (review.status === 'completed') {
    return {
      parsing: 'completed',
      llm_review: 'completed',
      persisting: 'completed',
      completed: 'completed',
    };
  }
  if (review.status === 'failed') {
    return {
      parsing: 'completed',
      llm_review: 'completed',
      persisting: 'completed',
      completed: 'failed',
    };
  }
  if (review.status === 'parsing') {
    return {
      parsing: 'running',
      llm_review: 'pending',
      persisting: 'pending',
      completed: 'pending',
    };
  }
  if (review.status === 'llm_review') {
    return {
      parsing: 'completed',
      llm_review: 'running',
      persisting: 'pending',
      completed: 'pending',
    };
  }
  if (review.status === 'persisting') {
    return {
      parsing: 'completed',
      llm_review: 'completed',
      persisting: 'running',
      completed: 'pending',
    };
  }
  return {
    parsing: 'pending',
    llm_review: 'pending',
    persisting: 'pending',
    completed: 'pending',
  };
}

function computeInitialProgress(review: ReviewDetail): number {
  switch (review.status) {
    case 'completed':
    case 'failed':
      return 100;
    case 'persisting':
      return 75;
    case 'llm_review':
      return 45;
    case 'parsing':
      return 15;
    default:
      return 5;
  }
}

export const ReviewProcessMatrix: React.FC<ReviewProcessMatrixProps> = ({
  review,
  onReviewRefresh,
  onSseMetaUpdate,
}) => {
  const { view } = useView();
  const { markStreamActive, markStreamInactive, refreshStatus } = useStatus();

  const [stepStates, setStepStates] = useState<Record<StepDefinition['key'], StepExecutionStatus>>(
    () => computeInitialStepStates(review),
  );
  const [progress, setProgress] = useState<number>(() => computeInitialProgress(review));
  const [liveMessage, setLiveMessage] = useState<string>(() => {
    if (review.status === 'completed') return '代码审查已完成';
    if (review.status === 'failed') return review.error_message || '审查执行失败';
    return '正在连接实时事件流...';
  });
  const [streamConnected, setStreamConnected] = useState(false);

  const onRefreshRef = useRef(onReviewRefresh);
  onRefreshRef.current = onReviewRefresh;
  const onMetaRef = useRef(onSseMetaUpdate);
  onMetaRef.current = onSseMetaUpdate;

  // Sync state when review object updates from server
  useEffect(() => {
    setStepStates(computeInitialStepStates(review));
    setProgress(computeInitialProgress(review));
    if (review.status === 'completed') {
      setLiveMessage('代码审查已完成');
    } else if (review.status === 'failed') {
      setLiveMessage(review.error_message || '审查执行失败');
    }
  }, [review.id, review.status, review.error_message]);

  const active = isActiveReviewStatus(review.status);

  useEffect(() => {
    if (!active) {
      markStreamInactive(review.id, true);
      setStreamConnected(false);
      return;
    }

    let cancelled = false;
    let retryCount = 0;
    let pollTimer: number | null = null;
    let retryTimer: number | null = null;
    let activeController: AbortController | null = null;

    markStreamActive(review.id);

    const handleStage = (payload: SseStagePayload) => {
      if (cancelled) return;
      setProgress((prev) => Math.max(prev, payload.progress ?? 0));
      if (payload.message) {
        setLiveMessage(payload.message);
      }

      const targetIdx = STEP_ORDER[payload.step] ?? 0;
      setStepStates((prev) => {
        const next = { ...prev };
        STEPS.forEach((stepDef, idx) => {
          if (idx < targetIdx) {
            next[stepDef.key] = 'completed';
          } else if (idx === targetIdx) {
            const st = payload.step_status;
            if (st === 'completed' || st === 'failed' || st === 'running' || st === 'pending') {
              next[stepDef.key] = st;
            } else {
              next[stepDef.key] = 'running';
            }
          }
        });
        return next;
      });
    };

    const handleCompleted = (payload: SseCompletedPayload) => {
      if (cancelled) return;
      setProgress(100);
      setLiveMessage(payload.message || '代码审查已完成');
      setStepStates({
        parsing: 'completed',
        llm_review: 'completed',
        persisting: 'completed',
        completed: 'completed',
      });
      setStreamConnected(false);
      markStreamInactive(review.id, true);
      if (payload.meta) {
        onMetaRef.current?.(payload.meta);
      }
      void refreshStatus();
      void onRefreshRef.current();
    };

    const handleFailed = (payload: SseFailedPayload) => {
      if (cancelled) return;
      setProgress(100);
      setLiveMessage(payload.error || payload.message || '审查执行失败');
      setStepStates((prev) => ({
        ...prev,
        completed: 'failed',
      }));
      setStreamConnected(false);
      markStreamInactive(review.id, true);
      void refreshStatus();
      void onRefreshRef.current();
    };

    const startPollingFallback = () => {
      if (cancelled || pollTimer !== null) return;
      pollTimer = window.setInterval(async () => {
        if (cancelled) return;
        try {
          const latest = await reviewsApi.get(view, review.id);
          if (!isActiveReviewStatus(latest.status)) {
            if (pollTimer !== null) {
              window.clearInterval(pollTimer);
              pollTimer = null;
            }
            markStreamInactive(review.id, true);
            void refreshStatus();
            void onRefreshRef.current();
          }
        } catch (err) {
          if (cancelled) return;
          if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
            if (pollTimer !== null) {
              window.clearInterval(pollTimer);
              pollTimer = null;
            }
            if (err.status === 401) {
              markStreamInactive(review.id, false);
              return;
            }
            markStreamInactive(review.id, true);
            void onRefreshRef.current();
            return;
          }
          // Ignore transient poll errors
        }
      }, 2000);
    };

    const connectStream = async () => {
      if (cancelled) return;
      const controller = new AbortController();
      activeController = controller;
      let terminalReceived = false;
      setStreamConnected(true);

      try {
        await streamReviewEvents(
          review.id,
          view,
          {
            onStage: handleStage,
            onCompleted: (p) => {
              terminalReceived = true;
              handleCompleted(p);
            },
            onFailed: (p) => {
              terminalReceived = true;
              handleFailed(p);
            },
          },
          controller.signal,
        );
        if (!cancelled && !terminalReceived) {
          // Stream ended before terminal event; refresh and fall back if still running
          await onRefreshRef.current();
          if (cancelled) return;
          setStreamConnected(false);
          if (retryCount < 3) {
            retryCount += 1;
            if (retryTimer !== null) {
              window.clearTimeout(retryTimer);
            }
            retryTimer = window.setTimeout(() => {
              retryTimer = null;
              void connectStream();
            }, 1000 * retryCount);
          } else {
            startPollingFallback();
          }
        }
      } catch (err) {
        if (cancelled) return;
        setStreamConnected(false);
        if (err instanceof ApiError && err.status === 401) {
          markStreamInactive(review.id, false);
          return;
        }
        if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
          markStreamInactive(review.id, true);
          void onRefreshRef.current();
          return;
        }
        if (retryCount < 3) {
          retryCount += 1;
          if (retryTimer !== null) {
            window.clearTimeout(retryTimer);
          }
          retryTimer = window.setTimeout(() => {
            retryTimer = null;
            void connectStream();
          }, 1000 * retryCount);
        } else {
          startPollingFallback();
        }
      }
    };

    void connectStream();

    return () => {
      cancelled = true;
      activeController?.abort();
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      markStreamInactive(review.id, false);
    };
  }, [active, markStreamActive, markStreamInactive, refreshStatus, review.id, view]);

  const progressBarColor = useMemo(() => {
    if (stepStates.completed === 'failed') return 'bg-rose-500';
    if (stepStates.completed === 'completed') return 'bg-emerald-500';
    return 'bg-indigo-600 dark:bg-indigo-500';
  }, [stepStates.completed]);

  return (
    <section
      data-testid="process-matrix"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Radio
            className={
              active && streamConnected
                ? 'h-4 w-4 animate-pulse text-emerald-500'
                : 'h-4 w-4 text-slate-400 dark:text-zinc-500'
            }
          />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
            审查过程矩阵
          </h3>
          <span className="text-xs text-slate-500 dark:text-zinc-400">{liveMessage}</span>
        </div>
        <span className="font-mono text-xs font-medium tabular-nums text-slate-600 dark:text-zinc-300">
          {Math.min(100, Math.max(0, Math.round(progress)))}%
        </span>
      </div>

      {/* Overall Progress Bar */}
      <div className="mb-4 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
        <div
          className={`h-full rounded-full transition-all duration-500 ${progressBarColor}`}
          style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
        />
      </div>

      {/* 4-Step Grid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map((step) => {
          const status = stepStates[step.key];
          const containerClass =
            status === 'completed'
              ? 'border-emerald-200 bg-emerald-50/50 dark:border-emerald-500/30 dark:bg-emerald-500/10'
              : status === 'running'
                ? 'border-indigo-300 bg-indigo-50/60 dark:border-indigo-500/40 dark:bg-indigo-500/10'
                : status === 'failed'
                  ? 'border-rose-300 bg-rose-50/60 dark:border-rose-500/40 dark:bg-rose-500/10'
                  : 'border-slate-200 bg-slate-50/50 dark:border-zinc-800 dark:bg-zinc-900/50';

          return (
            <div
              key={step.key}
              data-testid={`process-step-${step.key}`}
              data-step-status={status}
              className={`rounded-lg border p-3 transition-colors ${containerClass}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                  {step.title}
                </span>
                {status === 'completed' && (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                )}
                {status === 'running' && (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" />
                )}
                {status === 'failed' && (
                  <XCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                )}
                {status === 'pending' && (
                  <Circle className="h-4 w-4 shrink-0 text-slate-300 dark:text-zinc-600" />
                )}
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">
                {step.description}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
};
