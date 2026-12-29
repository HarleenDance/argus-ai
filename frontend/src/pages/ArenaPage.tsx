import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Trophy,
} from 'lucide-react';
import { useView } from '../contexts/ViewContext';
import { ApiError, evalApi } from '../lib/api';
import { formatRelativeTime } from '../lib/utils';
import { AgentTraceReplayPanel } from '../components/arena/AgentTraceReplayPanel';
import { ReviewMetrics, VerificationSetup } from '../components/reviews/VerificationPanel';
import { VerificationOptions, EvalCase, EvalLeaderboardEntry, EvalRun, EvalStats } from '../types';

const PIPELINE_META: Record<string, { label: string; hint: string; className: string }> = {
  sdd: {
    label: '需求拆解',
    hint: '输入需求描述，期望任务分解与验收标准',
    className: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/10 dark:text-violet-400 dark:border-violet-500/25',
  },
  tests: {
    label: '测试生成',
    hint: '输入任务描述，期望可直接运行的 pytest 套件',
    className: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
  },
  impl: {
    label: '代码实现',
    hint: '输入任务 + 测试，期望通过测试的实现（沙盒真实执行判分）',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
  },
  review: {
    label: '代码审查',
    hint: '输入 diff，期望结论与问题分类与黄金样本一致',
    className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
  },
};

const PIPELINE_KEYS = ['sdd', 'tests', 'impl', 'review'] as const;

export const ArenaPage: React.FC = () => {
  const { view } = useView();

  const [stats, setStats] = useState<EvalStats | null>(null);
  const [cases, setCases] = useState<EvalCase[]>([]);
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [board, setBoard] = useState<EvalLeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [pipelineFilter, setPipelineFilter] = useState<string>('');
  const [expandedCaseId, setExpandedCaseId] = useState<string | null>(null);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const [runPipeline, setRunPipeline] = useState<string>('review');
  const [includeUnconfirmed, setIncludeUnconfirmed] = useState(false);
  const [verification, setVerification] = useState<VerificationOptions>();
  const [sampleLimit, setSampleLimit] = useState(1);
  const [useProvider, setUseProvider] = useState(false);
  const [providerForm, setProviderForm] = useState({ base_url: '', api_key: '', model: '' });
  const [running, setRunning] = useState(false);
  const [latestRun, setLatestRun] = useState<EvalRun | null>(null);

  const [exportPipeline, setExportPipeline] = useState<string>('');
  const [exporting, setExporting] = useState(false);
  const [activeTab, setActiveTab] = useState<'arena' | 'traces'>('arena');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [statsRes, caseRes, runRes, boardRes] = await Promise.all([
        evalApi.stats(view),
        evalApi.listCases(view),
        evalApi.listRuns(view),
        evalApi.leaderboard(view),
      ]);
      setStats(statsRes);
      setCases(caseRes.items);
      setRuns(runRes.items);
      setBoard(boardRes.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载竞技场数据失败');
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredCases = useMemo(
    () => (pipelineFilter ? cases.filter((c) => c.pipeline === pipelineFilter) : cases),
    [cases, pipelineFilter],
  );

  const confirmedCount = useMemo(() => cases.filter((c) => c.confirmed).length, [cases]);

  const handleConfirm = async (id: string, confirmed: boolean, revised?: string) => {
    try {
      const updated = await evalApi.confirmCase(view, id, confirmed, revised === undefined ? undefined : JSON.parse(revised));
      setCases((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '更新确认状态失败');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await evalApi.deleteCase(view, id);
      setCases((prev) => prev.filter((c) => c.id !== id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除黄金样本失败');
    }
  };

  const handleRun = async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      const run = await evalApi.createRun(view, {
        pipeline: runPipeline,
        verification,
        max_cases: verification ? sampleLimit : undefined,
        include_unconfirmed: includeUnconfirmed,
        provider:
          useProvider && providerForm.base_url.trim() && providerForm.api_key.trim() && providerForm.model.trim()
            ? {
                base_url: providerForm.base_url.trim(),
                api_key: providerForm.api_key.trim(),
                model: providerForm.model.trim(),
              }
            : null,
      });
      setLatestRun(run);
      setExpandedRunId(run.id);
      const [runRes, boardRes, statsRes] = await Promise.all([
        evalApi.listRuns(view),
        evalApi.leaderboard(view),
        evalApi.stats(view),
      ]);
      setRuns(runRes.items);
      setBoard(boardRes.items);
      setStats(statsRes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '竞技场运行失败');
    } finally {
      setRunning(false);
    }
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    setError(null);
    try {
      await evalApi.exportFintuneJsonl(view, exportPipeline || undefined);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '导出微调数据集失败');
    } finally {
      setExporting(false);
    }
  };

  const passRateColor = (rate: number) =>
    rate >= 80
      ? 'bg-emerald-500'
      : rate >= 50
        ? 'bg-amber-500'
        : 'bg-rose-500';

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-800 dark:text-zinc-100">
            <Trophy className="h-5 w-5 text-amber-500" />
            模型竞技场
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-zinc-400">
            从真实使用中沉淀黄金样本 → 人工确认 → 跨模型竞技评测 → 排行榜驱动模型选型
          </p>
        </div>
        <button
          type="button"
          data-testid="arena-refresh-btn"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          刷新
        </button>
      </header>

      {/* Tab Switcher: Model Arena | Agent Execution Replay & Bad Case Eval Loop */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2.5 dark:border-zinc-800">
        <button
          type="button"
          onClick={() => setActiveTab('arena')}
          data-testid="arena-tab-eval"
          className={[
            'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
            activeTab === 'arena'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-600 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800',
          ].join(' ')}
        >
          <Trophy className="h-3.5 w-3.5" />
          模型竞技场与黄金集 ({cases.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('traces')}
          data-testid="arena-tab-traces"
          className={[
            'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
            activeTab === 'traces'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-600 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800',
          ].join(' ')}
        >
          <Activity className="h-3.5 w-3.5" />
          Agent 执行回放与 Bad Case 闭环
        </button>
      </div>

      {activeTab === 'traces' ? (
        <AgentTraceReplayPanel onPromotedToEval={() => void load()} />
      ) : (
        <>
      {error && (
        <div
          data-testid="arena-error"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-16 text-sm text-slate-400 dark:text-zinc-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          正在加载竞技场数据...
        </div>
      ) : (
        <>
          {/* Stats overview */}
          <section
            data-testid="arena-stats"
            className="grid grid-cols-2 gap-3 sm:grid-cols-4"
          >
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="text-2xl font-semibold text-slate-800 dark:text-zinc-100" data-testid="arena-stat-total">
                {stats?.cases_total ?? 0}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-zinc-400">黄金样本总数</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="text-2xl font-semibold text-emerald-600 dark:text-emerald-400" data-testid="arena-stat-confirmed">
                {stats?.cases_confirmed ?? 0}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-zinc-400">已人工确认</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="text-2xl font-semibold text-sky-600 dark:text-sky-400" data-testid="arena-stat-runs">
                {stats?.runs_total ?? 0}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-zinc-400">竞技场运行次数</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="text-2xl font-semibold text-amber-600 dark:text-amber-400" data-testid="arena-stat-models">
                {board.length}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-zinc-400">上榜模型数</div>
            </div>
          </section>

          {/* Fine-tune dataset export */}
          <section
            data-testid="arena-export"
            className="flex flex-wrap items-center gap-3 rounded-xl border border-violet-200 bg-violet-50/60 p-4 dark:border-violet-500/25 dark:bg-violet-500/5"
          >
            <div className="min-w-0 flex-1">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-zinc-200">
                <Download className="h-4 w-4 text-violet-500" />
                微调数据集导出
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                已确认黄金样本按 OpenAI JSONL 格式（system/user/assistant，真实管线提示词）打包，可直接用于微调自有模型
              </p>
            </div>
            <select
              data-testid="arena-export-pipeline"
              value={exportPipeline}
              onChange={(e) => setExportPipeline(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            >
              <option value="">全部管线</option>
              {PIPELINE_KEYS.map((p) => (
                <option key={p} value={p}>
                  {PIPELINE_META[p].label}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="arena-export-btn"
              disabled={exporting || confirmedCount === 0}
              onClick={() => void handleExport()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-500 px-4 py-2 text-sm font-medium text-white hover:bg-violet-600 disabled:opacity-50"
            >
              {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {exporting ? '导出中...' : `导出 ${confirmedCount} 个样本`}
            </button>
          </section>

          <div className="grid gap-6 lg:grid-cols-5">
            {/* Left: golden cases */}
            <section
              data-testid="arena-cases"
              className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 lg:col-span-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">黄金样本库</h2>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setPipelineFilter('')}
                    className={`rounded-md px-2 py-1 text-xs ${pipelineFilter === '' ? 'bg-slate-800 text-white dark:bg-zinc-200 dark:text-zinc-900' : 'text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}
                  >
                    全部 {cases.length}
                  </button>
                  {PIPELINE_KEYS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPipelineFilter(p)}
                      className={`rounded-md px-2 py-1 text-xs ${pipelineFilter === p ? 'bg-slate-800 text-white dark:bg-zinc-200 dark:text-zinc-900' : 'text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}
                    >
                      {PIPELINE_META[p].label} {cases.filter((c) => c.pipeline === p).length}
                    </button>
                  ))}
                </div>
              </div>

              <p className="mt-2 text-xs text-slate-400 dark:text-zinc-500">
                样本在真实流水线达标时自动沉淀（TDD 全绿 + 覆盖率达标 / 真实 LLM 审查与拆解输出），确认后进入竞技场。
              </p>

              <div className="mt-3 space-y-2">
                {filteredCases.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-400 dark:border-zinc-700 dark:text-zinc-500">
                    暂无黄金样本。去「需求工厂」完成一次 TDD 全绿任务，或让 AI 审查跑一次，样本会自动沉淀到这里。
                  </div>
                ) : (
                  filteredCases.map((c) => (
                    <div
                      key={c.id}
                      data-testid={`arena-case-${c.id}`}
                      className="rounded-lg border border-slate-200 p-3 dark:border-zinc-700"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setExpandedCaseId(expandedCaseId === c.id ? null : c.id)}
                          className="flex items-center gap-1 text-xs text-slate-400"
                        >
                          {expandedCaseId === c.id ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${PIPELINE_META[c.pipeline]?.className || ''}`}>
                          {PIPELINE_META[c.pipeline]?.label || c.pipeline}
                        </span>
                        <span className="flex-1 truncate text-sm font-medium text-slate-700 dark:text-zinc-200">
                          {c.name}
                        </span>
                        <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                          {formatRelativeTime(c.created_at)}
                        </span>
                        <button
                          type="button"
                          data-testid={`arena-confirm-${c.id}`}
                          onClick={() => void handleConfirm(c.id, !c.confirmed)}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ${
                            c.confirmed
                              ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-400'
                              : 'border border-slate-200 text-slate-500 hover:bg-slate-50 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800'
                          }`}
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          {c.confirmed ? '已确认' : '确认'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(c.id)}
                          className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-500 dark:hover:bg-rose-500/10"
                          title="删除样本"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      {expandedCaseId === c.id && (
                        <div className="mt-2 grid gap-2 md:grid-cols-2">
                          <div>
                            <div className="text-[10px] font-medium text-slate-400 dark:text-zinc-500">输入（管线真实提示）</div>
                            <pre className="mt-1 max-h-40 overflow-auto rounded bg-slate-50 p-2 text-[10px] leading-relaxed text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
                              {c.input_text.slice(0, 1200)}
                            </pre>
                          </div>
                          <div>
                            <div className="text-[10px] font-medium text-slate-400 dark:text-zinc-500">期望输出（黄金答案）</div>
                            <pre className="mt-1 max-h-40 overflow-auto rounded bg-slate-50 p-2 text-[10px] leading-relaxed text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
                              {c.expected_text.slice(0, 1200) || '（运行时沙盒判分）'}
                            </pre>
                            {c.pipeline === 'review' && <details className="mt-2 text-xs text-slate-600 dark:text-zinc-300">
                              <summary className="cursor-pointer text-indigo-600 dark:text-indigo-300">修订人工标注</summary>
                              <form onSubmit={e => {
                                e.preventDefault();
                                void handleConfirm(c.id, true, String(new FormData(e.currentTarget).get('review')));
                              }}>
                                <textarea key={c.expected_text} aria-label="人工标注 JSON" name="review" required rows={9}
                                  defaultValue={c.expected_text} className="mt-2 w-full rounded border bg-transparent p-2 font-mono text-xs" />
                                <button type="submit" className="rounded bg-indigo-600 px-2 py-1 text-white">保存并确认标注</button>
                              </form>
                            </details>}
                          </div>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Right: arena run panel */}
            <section
              data-testid="arena-run-panel"
              className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 lg:col-span-2"
            >
              <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">发起竞技评测</h2>
              <p className="mt-1 text-xs text-slate-400 dark:text-zinc-500">
                对已确认的 {confirmedCount} 个样本逐条重放真实管线提示并自动判分。
              </p>

              <div className="mt-3 space-y-3">
                <div>
                  <label className="text-xs font-medium text-slate-600 dark:text-zinc-300">评测管线</label>
                  <select
                    data-testid="arena-pipeline-select"
                    value={runPipeline}
                    onChange={(e) => { setRunPipeline(e.target.value); setVerification(undefined); }}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    {PIPELINE_KEYS.map((p) => (
                      <option key={p} value={p}>
                        {PIPELINE_META[p].label} — {PIPELINE_META[p].hint}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-300">
                  <input
                    type="checkbox"
                    disabled={!!verification}
                    checked={includeUnconfirmed}
                    onChange={(e) => setIncludeUnconfirmed(e.target.checked)}
                    className="h-3.5 w-3.5"
                  />
                  包含未确认样本（快速试用）
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-300">
                  <input
                    type="checkbox"
                    disabled={!!verification}
                    checked={useProvider}
                    onChange={(e) => setUseProvider(e.target.checked)}
                    className="h-3.5 w-3.5"
                  />
                  使用自定义模型参战（不勾选则用当前激活模型）
                </label>

                {useProvider && (
                  <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-zinc-700">
                    <input
                      data-testid="arena-provider-model"
                      value={providerForm.model}
                      onChange={(e) => setProviderForm((f) => ({ ...f, model: e.target.value }))}
                      placeholder="模型名，如 glm-4.7"
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                    />
                    <input
                      value={providerForm.base_url}
                      onChange={(e) => setProviderForm((f) => ({ ...f, base_url: e.target.value }))}
                      placeholder="Base URL，如 https://open.bigmodel.cn/api/paas/v4"
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                    />
                    <input
                      type="password"
                      value={providerForm.api_key}
                      onChange={(e) => setProviderForm((f) => ({ ...f, api_key: e.target.value }))}
                      placeholder="API Key（仅本次运行使用，不保存）"
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                    />
                  </div>
                )}

                {runPipeline === 'review' && !includeUnconfirmed && !useProvider && <>
                  <VerificationSetup value={verification} onChange={setVerification} />
                  {verification && <label className="block text-xs text-slate-600 dark:text-zinc-300">
                    对照按创建时间倒序的已确认审查样本，主审结果同时作为 A 组和 B 组的起点
                    <select aria-label="对照样本上限" className="ml-2 rounded border p-1 dark:bg-zinc-900" value={sampleLimit} onChange={e => setSampleLimit(+e.target.value)}>
                      {[1, 3, 5].map(n => <option key={n} value={n}>最多 {n} 条</option>)}
                    </select>
                  </label>}
                </>}
                <button
                  type="button"
                  data-testid="arena-run-btn"
                  disabled={running || (!!verification && (!verification.provider_id ||
                    (verification.debate && !verification.workspace_folder?.trim())))}
                  onClick={() => void handleRun()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-sm font-medium text-white hover:bg-amber-600 disabled:opacity-50"
                >
                  {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                  {running ? '竞技进行中...' : '运行竞技场'}
                </button>
              </div>

              {latestRun && (
                <div
                  data-testid="arena-latest-run"
                  className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-500/25 dark:bg-amber-500/10"
                >
                  <div className="flex items-center justify-between text-xs text-amber-700 dark:text-amber-400">
                    <span className="font-medium">{latestRun.model_used || '未知模型'}</span>
                    <span>
                      {latestRun.passed}/{latestRun.total} 通过 · {latestRun.pass_rate}%
                    </span>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-amber-200/50 dark:bg-amber-500/20">
                    <div
                      className={`h-full ${passRateColor(latestRun.pass_rate)}`}
                      style={{ width: `${Math.max(2, latestRun.pass_rate)}%` }}
                    />
                  </div>
                  <div className="mt-2 space-y-1">
                    <ReviewMetrics run={latestRun} />
                    {latestRun.results.map((r) => (
                      <div key={r.case_id} className="flex items-center gap-2 text-[10px] text-amber-800 dark:text-amber-300">
                        {r.passed ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />
                        ) : (
                          <span className="text-rose-500">✕</span>
                        )}
                        <span className="flex-1 truncate">{r.name}</span>
                        <span className="shrink-0 text-amber-600/70 dark:text-amber-400/70">{r.duration_ms}ms</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Leaderboard */}
          <section
            data-testid="arena-leaderboard"
            className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
          >
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-zinc-200">
              <Trophy className="h-4 w-4 text-amber-500" />
              模型排行榜
            </h2>
            {board.length === 0 ? (
              <div className="mt-3 rounded-lg border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-400 dark:border-zinc-700 dark:text-zinc-500">
                还没有完成的竞技记录。确认黄金样本后运行一次竞技场即可上榜。
              </div>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-slate-400 dark:text-zinc-500">
                    <tr>
                      <th className="px-2 py-2 font-medium">#</th>
                      <th className="px-2 py-2 font-medium">模型</th>
                      <th className="px-2 py-2 font-medium">运行次数</th>
                      <th className="px-2 py-2 font-medium">平均通过率</th>
                      <th className="px-2 py-2 font-medium">最佳通过率</th>
                      <th className="px-2 py-2 font-medium">评测样本数</th>
                      <th className="px-2 py-2 font-medium">平均耗时</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                    {board.map((e, i) => (
                      <tr key={`${e.model}-${e.is_fallback}`} data-testid="arena-leaderboard-row">
                        <td className="px-2 py-2 text-slate-400 dark:text-zinc-500">
                          {i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : i + 1}
                        </td>
                        <td className="px-2 py-2 font-medium text-slate-700 dark:text-zinc-200">
                          {e.model}
                          {e.is_fallback && (
                            <span className="ml-1 rounded border border-slate-200 px-1 text-[10px] text-slate-400 dark:border-zinc-600">
                              基线
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-2 text-slate-500 dark:text-zinc-400">{e.runs}</td>
                        <td className="px-2 py-2">
                          <span className="font-medium text-slate-700 dark:text-zinc-200">{e.avg_pass_rate}%</span>
                        </td>
                        <td className="px-2 py-2 text-slate-500 dark:text-zinc-400">{e.best_pass_rate}%</td>
                        <td className="px-2 py-2 text-slate-500 dark:text-zinc-400">{e.total_cases}</td>
                        <td className="px-2 py-2 text-slate-500 dark:text-zinc-400">
                          {(e.avg_duration_ms / 1000).toFixed(1)}s
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Recent runs */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">历史运行</h2>
            {runs.length === 0 ? (
              <div className="mt-3 text-xs text-slate-400 dark:text-zinc-500">暂无运行记录。</div>
            ) : (
              <div className="mt-3 space-y-2">
                {runs.map((r) => (
                  <div key={r.id} data-testid="arena-run-row" className="rounded-lg border border-slate-200 p-3 dark:border-zinc-700">
                    <button
                      type="button"
                      onClick={() => setExpandedRunId(expandedRunId === r.id ? null : r.id)}
                      className="flex w-full flex-wrap items-center gap-2 text-left"
                    >
                      {expandedRunId === r.id ? (
                        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                      )}
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${PIPELINE_META[r.pipeline]?.className || ''}`}>
                        {PIPELINE_META[r.pipeline]?.label || r.pipeline}
                      </span>
                      <span className="flex-1 truncate text-sm font-medium text-slate-700 dark:text-zinc-200">
                        {r.model_used}
                      </span>
                      <span className="text-xs text-slate-400 dark:text-zinc-500">
                        {r.passed}/{r.total} · {formatRelativeTime(r.created_at)}
                      </span>
                    </button>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
                      <div
                        className={`h-full ${passRateColor(r.pass_rate)}`}
                        style={{ width: `${Math.max(2, r.pass_rate)}%` }}
                      />
                    </div>
                    {expandedRunId === r.id && (
                      <div className="mt-2 space-y-1">
                        <ReviewMetrics run={r} />
                        {r.results.map((res) => (
                          <div key={res.case_id} className="flex items-start gap-2 text-[10px] text-slate-500 dark:text-zinc-400">
                            {res.passed ? (
                              <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500" />
                            ) : (
                              <span className="mt-0.5 text-rose-500">✕</span>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-slate-600 dark:text-zinc-300">{res.name}</div>
                              <div className="truncate text-slate-400 dark:text-zinc-500">{res.detail}</div>
                              {res.verification_status && <span>复核 · {res.verification_status}</span>}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
        </>
      )}
    </div>
  );
};
