import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  CircleDashed,
  Clock,
  FileCode2,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Rocket,
  Workflow,
  XCircle,
} from 'lucide-react';
import { useView } from '../../contexts/ViewContext';
import { ApiError, requirementsApi, type RequirementTraceabilityResponse } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';

interface TraceabilityTimelineProps {
  requirementId: string;
}

const STAGE_STATUS_META: Record<
  string,
  { label: string; border: string; badge: string; icon: React.FC<{ className?: string }> }
> = {
  pass: {
    label: '已通过',
    border: 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-500/30 dark:bg-emerald-500/10',
    badge: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
    icon: CheckCircle2,
  },
  fail: {
    label: '存在阻断',
    border: 'border-rose-200 bg-rose-50/60 dark:border-rose-500/30 dark:bg-rose-500/10',
    badge: 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
    icon: XCircle,
  },
  in_progress: {
    label: '进行中',
    border: 'border-indigo-200 bg-indigo-50/60 dark:border-indigo-500/30 dark:bg-indigo-500/10',
    badge: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300',
    icon: Clock,
  },
  not_run: {
    label: '未触发',
    border: 'border-slate-200 bg-slate-50/70 dark:border-zinc-800 dark:bg-zinc-900/60',
    badge: 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400',
    icon: CircleDashed,
  },
};

function kindIcon(kind: string) {
  switch (kind) {
    case 'workspace_file':
      return <FileCode2 className="h-3.5 w-3.5 text-sky-500" />;
    case 'review':
      return <GitPullRequest className="h-3.5 w-3.5 text-violet-500" />;
    case 'issue':
      return <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />;
    case 'deployment':
      return <Rocket className="h-3.5 w-3.5 text-emerald-500" />;
    default:
      return <Workflow className="h-3.5 w-3.5 text-indigo-500" />;
  }
}

export const TraceabilityTimeline: React.FC<TraceabilityTimelineProps> = ({ requirementId }) => {
  const { view } = useView();
  const [data, setData] = useState<RequirementTraceabilityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stageFilter, setStageFilter] = useState<string>('all');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await requirementsApi.traceability(view, requirementId);
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载全生命周期追溯图失败');
    } finally {
      setLoading(false);
    }
  }, [view, requirementId]);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredTimeline = (data?.timeline || []).filter(
    (item) => stageFilter === 'all' || item.stage === stageFilter,
  );

  return (
    <div
      data-testid="requirement-traceability-panel"
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-zinc-100">
            <Workflow className="h-4 w-4 text-indigo-500" />
            需求全生命周期追溯图（Traceability Timeline）
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
            正反向打通 需求 → TDD 任务 → 源码产物 → AI 审查 → 缺陷修复 → 部署上线；未触发阶段显式标灰，不伪装通过
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
          刷新链路
        </button>
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          正在聚合需求全链路节点...
        </div>
      ) : data ? (
        <div className="mt-4 space-y-4">
          {/* 6-Stage Coverage Ribbon */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {data.stages.map((st) => {
              const meta = STAGE_STATUS_META[st.status] || STAGE_STATUS_META.not_run;
              const Icon = meta.icon;
              const selected = stageFilter === st.key;
              return (
                <button
                  key={st.key}
                  type="button"
                  onClick={() => setStageFilter((prev) => (prev === st.key ? 'all' : st.key))}
                  data-testid={`trace-stage-${st.key}`}
                  className={[
                    'flex flex-col gap-1 rounded-lg border p-2.5 text-left transition-all',
                    meta.border,
                    selected ? 'ring-2 ring-indigo-500' : 'hover:border-indigo-300',
                  ].join(' ')}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[11px] font-semibold text-slate-800 dark:text-zinc-100">
                      {st.label}
                    </span>
                    <Icon className="h-3.5 w-3.5 shrink-0 opacity-80" />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${meta.badge}`}>
                      {meta.label}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500 dark:text-zinc-400">
                      ×{st.count}
                    </span>
                  </div>
                  <div className="truncate text-[10px] text-slate-500 dark:text-zinc-400" title={st.summary}>
                    {st.summary}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Chronological Timeline */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-zinc-400">
              <span>
                全链路事件流（共 {filteredTimeline.length} 个节点
                {stageFilter !== 'all' ? '，已按上方阶段筛选' : ''}）
              </span>
              {stageFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setStageFilter('all')}
                  className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  显示全部阶段
                </button>
              )}
            </div>

            {filteredTimeline.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 py-6 text-center text-xs text-slate-400 dark:border-zinc-800">
                该阶段暂无已关联事件记录
              </div>
            ) : (
              <div className="relative space-y-2 border-l-2 border-slate-200 pl-4 dark:border-zinc-800">
                {filteredTimeline.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`trace-node-${item.kind}`}
                    className="relative flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/60"
                  >
                    <span className="absolute -left-[22px] flex h-3 w-3 items-center justify-center rounded-full border-2 border-white bg-indigo-500 dark:border-[#18181b]" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {kindIcon(item.kind)}
                        <span className="font-medium text-slate-800 dark:text-zinc-100">{item.title}</span>
                        <span className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
                          {item.status}
                        </span>
                      </div>
                      {item.detail && (
                        <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-zinc-400">
                          {item.detail}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="font-mono text-[10px] text-slate-400 dark:text-zinc-500">
                        {formatDateTime(item.timestamp)}
                      </span>
                      <Link
                        to={item.route}
                        className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-indigo-400 dark:hover:bg-zinc-800"
                      >
                        追踪
                        <ArrowUpRight className="h-3 w-3" />
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
};
