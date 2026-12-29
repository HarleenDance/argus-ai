import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FlaskConical,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useView } from '../../contexts/ViewContext';
import {
  ApiError,
  agentTracesApi,
  type AgentTraceItem,
  type AgentTraceSummaryMetrics,
} from '../../lib/api';
import { formatDateTime } from '../../lib/utils';

interface AgentTraceReplayPanelProps {
  onPromotedToEval?: () => void;
}

const DECISION_META: Record<string, { label: string; cls: string }> = {
  accepted: {
    label: '已采纳',
    cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  },
  rejected: {
    label: '已拒绝 (Bad Case)',
    cls: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
  },
  rolled_back: {
    label: '时光机回滚 (Bad Case)',
    cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  },
  pending: {
    label: '待确认',
    cls: 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300',
  },
};

export const AgentTraceReplayPanel: React.FC<AgentTraceReplayPanelProps> = ({ onPromotedToEval }) => {
  const { view } = useView();
  const [items, setItems] = useState<AgentTraceItem[]>([]);
  const [metrics, setMetrics] = useState<AgentTraceSummaryMetrics | null>(null);
  const [filter, setFilter] = useState<string>('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await agentTracesApi.list(view, {
        decision: filter || undefined,
        limit: 80,
      });
      setItems(res.items);
      setMetrics(res.metrics);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载 Agent 执行轨迹失败');
    } finally {
      setLoading(false);
    }
  }, [view, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDecision = async (traceId: string, decision: 'accepted' | 'rejected' | 'rolled_back') => {
    setBusyId(traceId);
    setError(null);
    try {
      await agentTracesApi.updateDecision(view, traceId, { decision });
      await load();
      setNotice(`已更新人类反馈状态为「${DECISION_META[decision]?.label || decision}」`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '更新状态失败');
    } finally {
      setBusyId(null);
    }
  };

  const handlePromoteEval = async (traceId: string) => {
    setBusyId(traceId);
    setError(null);
    try {
      const res = await agentTracesApi.promoteToEval(view, traceId);
      await load();
      onPromotedToEval?.();
      setNotice(
        res.already_promoted
          ? `该轨迹已入库至 Eval 评测集（${res.name}）`
          : `已沉淀为 Eval ${res.quality === 'failure' ? 'Bad Case 反向回归用例' : '黄金样本'}：${res.name}`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '入库 Eval 评测集失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (traceId: string) => {
    setBusyId(traceId);
    try {
      await agentTracesApi.remove(view, traceId);
      setItems((prev) => prev.filter((item) => item.id !== traceId));
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除轨迹失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4" data-testid="agent-trace-replay-panel">
      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-[#18181b]">
          <div className="text-[11px] text-slate-500 dark:text-zinc-400">Agent 采纳率</div>
          <div
            data-testid="agent-trace-acceptance-kpi"
            className="mt-1 font-mono text-2xl font-bold text-emerald-600 dark:text-emerald-400"
          >
            {metrics?.acceptance_rate_pct !== null && metrics?.acceptance_rate_pct !== undefined
              ? `${metrics.acceptance_rate_pct}%`
              : '--'}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            采纳 {metrics?.accepted ?? 0} / 总轨迹 {metrics?.total ?? 0}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-[#18181b]">
          <div className="text-[11px] text-slate-500 dark:text-zinc-400">Bad Cases（拒绝 + 回滚）</div>
          <div
            data-testid="agent-trace-badcase-kpi"
            className="mt-1 font-mono text-2xl font-bold text-rose-600 dark:text-rose-400"
          >
            {metrics?.bad_cases ?? 0}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            拒绝 {metrics?.rejected ?? 0} · 时光机回滚 {metrics?.rolled_back ?? 0}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-[#18181b]">
          <div className="text-[11px] text-slate-500 dark:text-zinc-400">回滚率</div>
          <div className="mt-1 font-mono text-2xl font-bold text-amber-600 dark:text-amber-400">
            {metrics?.rollback_rate_pct !== null && metrics?.rollback_rate_pct !== undefined
              ? `${metrics.rollback_rate_pct}%`
              : '--'}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400">回滚占已应用写入比例</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-[#18181b]">
          <div className="text-[11px] text-slate-500 dark:text-zinc-400">累计 Token / 平均耗时</div>
          <div className="mt-1 font-mono text-xl font-bold text-slate-800 dark:text-zinc-100">
            {(metrics?.total_tokens ?? 0).toLocaleString()}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            {metrics?.avg_latency_ms ? `均耗 ${metrics.avg_latency_ms}ms` : '暂无耗时数据'} · \$
            {(metrics?.total_cost_usd ?? 0).toFixed(4)}
          </div>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {[
            { key: '', label: '全部轨迹' },
            { key: 'bad_case', label: 'Bad Cases（拒绝/回滚）' },
            { key: 'accepted', label: '已采纳' },
            { key: 'pending', label: '待确认' },
          ].map((f) => (
            <button
              key={f.key || 'all'}
              type="button"
              onClick={() => setFilter(f.key)}
              data-testid={`trace-filter-${f.key || 'all'}`}
              className={[
                'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                filter === f.key
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300',
              ].join(' ')}
            >
              {f.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
        >
          {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
          刷新
        </button>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Trace Replay List */}
      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-12 text-xs text-slate-400 dark:border-zinc-800 dark:bg-[#18181b]">
          <Loader2 className="h-4 w-4 animate-spin" />
          正在加载 Agent 执行回放...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white py-12 text-center text-xs text-slate-400 dark:border-zinc-700 dark:bg-[#18181b] dark:text-zinc-500">
          <Activity className="mx-auto mb-2 h-6 w-6 opacity-50" />
          暂无 Agent 执行回放记录。当你在 AI 工作区接受/拒绝 Agent 写文件、使用 Composer 或触发「时光机回滚」时，轨迹会自动落库（密钥写入前已自动脱敏）。
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((trace) => {
            const expanded = expandedId === trace.id;
            const badge = DECISION_META[trace.decision] || DECISION_META.pending;
            const isBusy = busyId === trace.id;
            return (
              <div
                key={trace.id}
                data-testid={`agent-trace-row-${trace.id}`}
                className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : trace.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    {expanded ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-slate-900 dark:text-zinc-100">
                          {trace.title}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                          {trace.source}
                        </span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                          {badge.label}
                        </span>
                        {trace.eval_case_id && (
                          <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
                            已入 Eval 集
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-400 dark:text-zinc-500">
                        <span>{formatDateTime(trace.created_at)}</span>
                        <span>步骤 {trace.steps.length}</span>
                        {trace.model_used && <span className="font-mono">{trace.model_used}</span>}
                        {trace.latency_ms > 0 && <span>{trace.latency_ms}ms</span>}
                        {trace.total_tokens > 0 && <span>{trace.total_tokens} tok</span>}
                      </div>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handlePromoteEval(trace.id)}
                      data-testid={`trace-promote-eval-${trace.id}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"
                      title="沉淀为 Eval 评测用例（拒绝/回滚轨迹会自动标记为 Bad Case 反向回归）"
                    >
                      <FlaskConical className="h-3 w-3" />
                      {trace.eval_case_id ? '已在 Eval 集' : '收入 Eval 集'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDelete(trace.id)}
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10"
                      title="删除轨迹"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="space-y-3 border-t border-slate-100 bg-slate-50/60 px-4 py-3 text-xs dark:border-zinc-800 dark:bg-zinc-950/60">
                    {trace.prompt_preview && (
                      <div>
                        <div className="mb-1 text-[10px] font-semibold text-slate-400 uppercase">
                          Prompt 脱敏摘要
                        </div>
                        <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
                          {trace.prompt_preview}
                        </pre>
                      </div>
                    )}

                    {/* Step-by-step replay */}
                    <div>
                      <div className="mb-1.5 text-[10px] font-semibold text-slate-400 uppercase">
                        执行步骤回放 ({trace.steps.length})
                      </div>
                      <div className="space-y-1.5">
                        {trace.steps.map((st, idx) => (
                          <div
                            key={idx}
                            className="rounded-lg border border-slate-200 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-900"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                {st.ok ? (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                                ) : (
                                  <XCircle className="h-3.5 w-3.5 text-rose-500" />
                                )}
                                <span className="font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                                  Step #{st.step} · {st.tool || st.kind}
                                </span>
                                {st.target && (
                                  <span className="font-mono text-[11px] text-slate-600 dark:text-zinc-300">
                                    {st.target}
                                  </span>
                                )}
                              </div>
                              {st.latency_ms > 0 && (
                                <span className="inline-flex items-center gap-0.5 font-mono text-[10px] text-slate-400">
                                  <Clock className="h-2.5 w-2.5" />
                                  {st.latency_ms}ms
                                </span>
                              )}
                            </div>
                            {st.summary && (
                              <p className="mt-1 text-[11px] text-slate-600 dark:text-zinc-400">{st.summary}</p>
                            )}
                            {st.diff_preview && (
                              <pre className="mt-1.5 max-h-36 overflow-auto rounded bg-slate-950 p-2 font-mono text-[10px] text-emerald-300">
                                {st.diff_preview}
                              </pre>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Human feedback actions */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-2.5 dark:border-zinc-800">
                      <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                        人工标定本次执行质量：
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDecision(trace.id, 'accepted')}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          标为采纳
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDecision(trace.id, 'rejected')}
                          className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
                        >
                          <AlertTriangle className="h-3 w-3" />
                          标为 Bad Case（拒绝）
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDecision(trace.id, 'rolled_back')}
                          className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-700 hover:bg-amber-100 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
                        >
                          <RotateCcw className="h-3 w-3" />
                          标为已回滚
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
