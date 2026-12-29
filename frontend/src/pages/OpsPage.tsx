import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Check,
  ClipboardList,
  Cpu,
  Dna,
  FileSearch,
  Loader2,
  RefreshCw,
  Sparkles,
  TerminalSquare,
  Trash2,
  X,
} from 'lucide-react';
import { useView } from '../contexts/ViewContext';
import { ApiError, insightsApi, opsApi } from '../lib/api';
import { formatRelativeTime } from '../lib/utils';
import { AiOpsDiagnosePanel } from '../components/ops/AiOpsDiagnosePanel';
import { OpsInsightResponse, OpsOverviewData, PromptInsight } from '../types';

interface KpiCardProps {
  label: string;
  value: string;
  sub: string;
  icon: React.FC<{ className?: string }>;
  iconClassName: string;
}

const KpiCard: React.FC<KpiCardProps> = ({ label, value, sub, icon: Icon, iconClassName }) => (
  <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
    <div className="flex items-center justify-between">
      <span className="text-xs text-slate-500 dark:text-zinc-400">{label}</span>
      <Icon className={`h-4 w-4 ${iconClassName}`} />
    </div>
    <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-50">
      {value}
    </div>
    <div className="mt-1 text-[11px] text-slate-400 dark:text-zinc-500">{sub}</div>
  </div>
);

export const OpsPage: React.FC = () => {
  const { view } = useView();
  const [overview, setOverview] = useState<OpsOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [insight, setInsight] = useState<OpsInsightResponse | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // v0.25.0 prompt self-evolution state
  const [evolutionInsights, setEvolutionInsights] = useState<PromptInsight[]>([]);
  const [evolutionLoading, setEvolutionLoading] = useState(false);
  const [evolutionGenerating, setEvolutionGenerating] = useState(false);
  const [evolutionDays, setEvolutionDays] = useState(14);
  const [evolutionError, setEvolutionError] = useState<string | null>(null);
  const [evolutionMessage, setEvolutionMessage] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await opsApi.overview(view);
      setOverview(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载运维总览失败');
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleGenerateInsight = async () => {
    if (generating) return;
    setGenerating(true);
    setError(null);
    try {
      const res = await opsApi.insight(view);
      setInsight(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '生成 AI 洞察失败');
    } finally {
      setGenerating(false);
    }
  };

  // v0.25.0 prompt self-evolution handlers
  const loadEvolution = useCallback(async () => {
    setEvolutionLoading(true);
    try {
      const res = await insightsApi.list(view);
      setEvolutionInsights(res.items);
    } catch (err) {
      setEvolutionError(err instanceof ApiError ? err.message : '加载 Prompt 进化建议失败');
    } finally {
      setEvolutionLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void loadEvolution();
  }, [loadEvolution]);

  const flashEvolution = (message: string) => {
    setEvolutionMessage(message);
    window.setTimeout(() => setEvolutionMessage(null), 3500);
  };

  const handleGenerateEvolution = async () => {
    if (evolutionGenerating) return;
    setEvolutionGenerating(true);
    setEvolutionError(null);
    try {
      await insightsApi.generate(view, evolutionDays);
      await loadEvolution();
      flashEvolution('已生成新的 Prompt 改进建议');
    } catch (err) {
      setEvolutionError(err instanceof ApiError ? err.message : '生成建议失败');
    } finally {
      setEvolutionGenerating(false);
    }
  };

  const handleAdopt = async (target: PromptInsight) => {
    setEvolutionError(null);
    try {
      const res = await insightsApi.adopt(view, target.id);
      setEvolutionInsights((prev) => prev.map((i) => (i.id === res.insight.id ? res.insight : i)));
      flashEvolution(`已采纳并写入团队知识库：${res.knowledge_title}`);
    } catch (err) {
      setEvolutionError(err instanceof ApiError ? err.message : '采纳失败');
    }
  };

  const handleDismiss = async (target: PromptInsight) => {
    setEvolutionError(null);
    try {
      const res = await insightsApi.dismiss(view, target.id);
      setEvolutionInsights((prev) => prev.map((i) => (i.id === res.id ? res : i)));
      flashEvolution('已忽略该建议');
    } catch (err) {
      setEvolutionError(err instanceof ApiError ? err.message : '操作失败');
    }
  };

  const handleDelete = async (target: PromptInsight) => {
    if (!window.confirm('确定删除该建议记录？')) return;
    setEvolutionError(null);
    try {
      await insightsApi.remove(view, target.id);
      setEvolutionInsights((prev) => prev.filter((i) => i.id !== target.id));
      flashEvolution('已删除建议记录');
    } catch (err) {
      setEvolutionError(err instanceof ApiError ? err.message : '删除失败');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            运维洞察
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            汇聚审查、问题、SDD、部署与 LLM 调用遥测，一键生成 AI 运维分析报告
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>刷新总览</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* KPI grid */}
      <section
        data-testid="ops-kpi-grid"
        className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6"
      >
        <KpiCard
          label="代码审查"
          value={loading && !overview ? '--' : String(overview?.reviews.total ?? 0)}
          sub={`完成 ${overview?.reviews.completed ?? 0} · 失败 ${overview?.reviews.failed ?? 0} · 进行中 ${overview?.reviews.running ?? 0}`}
          icon={FileSearch}
          iconClassName="text-indigo-500"
        />
        <KpiCard
          label="未处理问题"
          value={loading && !overview ? '--' : String(overview?.issues.open ?? 0)}
          sub={`累计问题 ${overview?.issues.total ?? 0} 个`}
          icon={AlertTriangle}
          iconClassName="text-amber-500"
        />
        <KpiCard
          label="SDD 任务"
          value={loading && !overview ? '--' : String(overview?.sdd.total_tasks ?? 0)}
          sub={`完成 ${overview?.sdd.completed_tasks ?? 0} · 待推进 ${overview?.sdd.pending_tasks ?? 0} · 失败 ${overview?.sdd.failed_tasks ?? 0}`}
          icon={ClipboardList}
          iconClassName="text-sky-500"
        />
        <KpiCard
          label="部署管道"
          value={loading && !overview ? '--' : String(overview?.deployments.total ?? 0)}
          sub={`成功 ${overview?.deployments.succeeded ?? 0} · 失败 ${overview?.deployments.failed ?? 0} · 进行中 ${overview?.deployments.running ?? 0}`}
          icon={Activity}
          iconClassName="text-emerald-500"
        />
        <KpiCard
          label="LLM 调用"
          value={loading && !overview ? '--' : String(overview?.llm.total_calls ?? 0)}
          sub={`Token ${Number(overview?.llm.total_tokens ?? 0).toLocaleString()} · 降级率 ${Math.round((overview?.llm.is_fallback_ratio ?? 0) * 100)}%`}
          icon={Cpu}
          iconClassName="text-violet-500"
        />
        <KpiCard
          label="智能终端"
          value={loading && !overview ? '--' : String(overview?.terminal.hosts ?? 0)}
          sub={`在线主机 ${overview?.terminal.online_hosts ?? 0} · 会话 ${overview?.terminal.sessions ?? 0} · 拦截高危 ${overview?.terminal.blocked_commands ?? 0}`}
          icon={TerminalSquare}
          iconClassName="text-cyan-500"
        />
      </section>

      {/* AIOps Closed-Loop Alert Root-Cause Diagnosis */}
      <AiOpsDiagnosePanel recentDeployments={overview?.recent_deployments} />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_340px]">
        {/* AI insight */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-50">
              <Sparkles className="h-4 w-4 text-indigo-500" />
              AI 运维分析报告
            </h2>
            <button
              type="button"
              data-testid="ops-insight-btn"
              disabled={generating}
              onClick={() => void handleGenerateInsight()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-500 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {generating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>{insight ? '重新生成洞察' : '生成 AI 洞察'}</span>
            </button>
          </div>

          {insight ? (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2 text-[11px] text-slate-400 dark:text-zinc-500">
                <span>分析引擎：{insight.model}</span>
                {insight.is_fallback && (
                  <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-400">
                    确定性降级引擎
                  </span>
                )}
              </div>
              <pre className="max-h-[60vh] overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-slate-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
                {insight.report_markdown}
              </pre>
            </>
          ) : (
            <div className="flex flex-col items-center gap-2 py-14 text-xs text-slate-400 dark:text-zinc-500">
              <Sparkles className="h-6 w-6" />
              <span>点击「生成 AI 洞察」，AI 将基于当前遥测给出健康度与行动建议</span>
            </div>
          )}
        </section>

        {/* Recent deployments */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <h2 className="mb-4 text-sm font-semibold text-slate-900 dark:text-zinc-50">
            最近部署
          </h2>
          {!overview || overview.recent_deployments.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
              暂无部署记录
            </div>
          ) : (
            <div className="space-y-3">
              {overview.recent_deployments.map((deployment) => (
                <Link
                  key={deployment.id}
                  to={`/deployments/${deployment.id}`}
                  className="block rounded-lg border border-slate-100 p-3 transition-colors hover:border-indigo-200 hover:bg-slate-50 dark:border-zinc-800 dark:hover:border-indigo-500/30 dark:hover:bg-zinc-800/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-slate-800 dark:text-zinc-200">
                      {deployment.title}
                    </span>
                    <span
                      className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                        deployment.status === 'succeeded'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25'
                          : deployment.status === 'failed'
                            ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25'
                            : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700'
                      }`}
                    >
                      {deployment.status}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 dark:text-zinc-500">
                    <span className="font-mono uppercase">{deployment.environment}</span>
                    <span>{formatRelativeTime(deployment.created_at)}</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
          <Link
            to="/deployments"
            className="mt-4 block text-center text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
          >
            查看全部部署 →
          </Link>
        </section>
      </div>

      {/* v0.25.0 Prompt self-evolution */}
      <section
        data-testid="ops-evolution-panel"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-50">
              <Dna className="h-4 w-4 text-emerald-500" />
              Prompt 自进化建议
            </h2>
            <p className="mt-1 text-[11px] text-slate-400 dark:text-zinc-500">
              聚合 LLM 调用失败遥测 → AI 生成 Prompt 改进建议 → 采纳后写入团队知识库并注入后续生成
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg border border-slate-200 p-0.5 dark:border-zinc-700">
              {[7, 14, 30].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setEvolutionDays(d)}
                  data-testid={`ops-evolution-days-${d}`}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                    evolutionDays === d
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-500 hover:bg-slate-50 dark:text-zinc-400 dark:hover:bg-zinc-800'
                  }`}
                >
                  {d} 天
                </button>
              ))}
            </div>
            <button
              type="button"
              data-testid="ops-evolution-generate"
              disabled={evolutionGenerating}
              onClick={() => void handleGenerateEvolution()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-emerald-500 disabled:opacity-50 dark:bg-emerald-500 dark:hover:bg-emerald-400"
            >
              {evolutionGenerating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>分析失败并生成建议</span>
            </button>
          </div>
        </div>

        {evolutionError && (
          <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            {evolutionError}
          </div>
        )}
        {evolutionMessage && (
          <div className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
            {evolutionMessage}
          </div>
        )}

        {evolutionLoading && evolutionInsights.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400 dark:text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            加载 Prompt 进化建议...
          </div>
        ) : evolutionInsights.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-12 text-xs text-slate-400 dark:text-zinc-500">
            <Dna className="h-6 w-6" />
            <span>暂无建议。出现 LLM 调用失败后点击「分析失败并生成建议」开启自进化循环</span>
          </div>
        ) : (
          <div className="space-y-4">
            {evolutionInsights.map((item) => (
              <div
                key={item.id}
                data-testid="ops-evolution-card"
                className="rounded-lg border border-slate-200 dark:border-zinc-800"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5 dark:border-zinc-800/70">
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 dark:text-zinc-500">
                    <span
                      className={`rounded-full px-2 py-0.5 font-medium ${
                        item.status === 'adopted'
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                          : item.status === 'dismissed'
                            ? 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400'
                            : 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                      }`}
                    >
                      {item.status === 'adopted' ? '已采纳' : item.status === 'dismissed' ? '已忽略' : '待处理'}
                    </span>
                    <span className="font-mono">{item.model_used}</span>
                    {item.is_fallback && (
                      <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-400">
                        确定性降级引擎
                      </span>
                    )}
                    <span>{formatRelativeTime(item.created_at)}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {item.status === 'pending' && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleAdopt(item)}
                          data-testid="ops-evolution-adopt"
                          title="采纳并写入团队知识库（将注入后续 SDD/TDD/审查提示词）"
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 px-2 py-1 text-[11px] font-medium text-emerald-600 hover:bg-emerald-50 dark:border-emerald-500/30 dark:text-emerald-300 dark:hover:bg-emerald-500/10"
                        >
                          <Check className="h-3 w-3" />
                          采纳进知识库
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDismiss(item)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                        >
                          <X className="h-3 w-3" />
                          忽略
                        </button>
                      </>
                    )}
                    {item.status !== 'adopted' && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(item)}
                        title="删除记录"
                        className="inline-flex items-center rounded-lg border border-rose-200 px-2 py-1 text-[11px] text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-rose-500/10"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                {item.failure_digest && item.failure_digest.operations.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 px-4 py-2 dark:border-zinc-800/70">
                    <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                      失败聚合（{item.failure_digest.window_days} 天窗口）：
                    </span>
                    {item.failure_digest.operations.map((op) => (
                      <span
                        key={op.operation}
                        className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-zinc-800 dark:text-zinc-400"
                      >
                        {op.operation} ×{op.total_failures}
                      </span>
                    ))}
                  </div>
                )}

                <pre className="max-h-72 overflow-auto px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-slate-800 dark:text-zinc-200">
                  {item.suggestion_text}
                </pre>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
