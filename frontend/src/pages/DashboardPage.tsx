import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CheckSquare,
  ClipboardList,
  Cpu,
  Loader2,
  Newspaper,
  Plus,
  RefreshCw,
  Rocket,
} from 'lucide-react';
import { NewReviewModal } from '../components/reviews/NewReviewModal';
import { useModelStatus } from '../contexts/ModelStatusContext';
import { useStatus } from '../contexts/StatusContext';
import { useView } from '../contexts/ViewContext';
import { ApiError, dashboardApi, opsApi, reportsApi, requirementsApi, statsApi } from '../lib/api';
import {
  formatDateTime,
  formatRelativeTime,
  formatScore,
  formatShortDate,
  getReviewStatusMeta,
  getSourceLabel,
  getVerdictMeta,
  toNumber,
} from '../lib/utils';
import { DashboardData, MyTaskItem, OpsOverviewData, RecentScoreItem, ReportItem, UsageDashboardData } from '../types';

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

export const DashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const { view } = useView();
  const { activeCount } = useStatus();
  const { modelStatus, unconfigured } = useModelStatus();

  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [hoveredScore, setHoveredScore] = useState<RecentScoreItem | null>(null);
  // Whether the current view already owns requirements (onboarding step 2).
  const [hasRequirements, setHasRequirements] = useState<boolean | null>(null);

  // v0.26.0 今日聚焦（WorkBuddy parity）：待办 + 配额 + 失败洞察 + 日报入口
  const [focusTasks, setFocusTasks] = useState<MyTaskItem[] | null>(null);
  const [focusUsage, setFocusUsage] = useState<UsageDashboardData | null>(null);
  const [focusOps, setFocusOps] = useState<OpsOverviewData | null>(null);
  const [focusReport, setFocusReport] = useState<ReportItem | null>(null);
  const [focusLoading, setFocusLoading] = useState(true);
  const [generatingReport, setGeneratingReport] = useState(false);

  const loadFocus = useCallback(async () => {
    setFocusLoading(true);
    const [tasksRes, usageRes, opsRes, reportsRes] = await Promise.allSettled([
      requirementsApi.myTasks(view),
      statsApi.usage(view, 30),
      opsApi.overview(view),
      reportsApi.list(view, 'daily', 1),
    ]);
    setFocusTasks(tasksRes.status === 'fulfilled' ? tasksRes.value.items : null);
    setFocusUsage(usageRes.status === 'fulfilled' ? usageRes.value : null);
    setFocusOps(opsRes.status === 'fulfilled' ? opsRes.value : null);
    const latest =
      reportsRes.status === 'fulfilled' && reportsRes.value.items.length > 0
        ? reportsRes.value.items[0]
        : null;
    setFocusReport(latest && latest.report_date === todayStr() ? latest : null);
    setFocusLoading(false);
  }, [view]);

  useEffect(() => {
    void loadFocus();
  }, [loadFocus]);

  const handleGenerateDailyReport = async () => {
    if (generatingReport) return;
    setGeneratingReport(true);
    setError(null);
    try {
      await reportsApi.generate(view, { period: 'daily' });
      navigate('/daily-reports');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '生成今日日报失败');
    } finally {
      setGeneratingReport(false);
    }
  };

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await dashboardApi.get(view);
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载工作台数据失败');
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard, activeCount]);

  // Detect whether any requirement exists so the onboarding card can mark
  // step 2 as done and only render for genuinely new users.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await requirementsApi.list(view, { limit: 1 });
        if (!cancelled) setHasRequirements(res.items.length > 0);
      } catch {
        // Keep null (unknown) — the card simply won't show for this case.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [view]);

  const openCount = toNumber(data?.open_issues_count, 0);
  const resolvedCount = toNumber(data?.resolved_issues_count, 0);
  const totalCount = toNumber(data?.total_issues_count, 0);
  const isZeroOpen = openCount === 0;
  const progressPercent = isZeroOpen
    ? 100
    : totalCount > 0
      ? Math.min(100, Math.max(0, Math.round((resolvedCount / totalCount) * 100)))
      : 0;

  const recentScores = useMemo(() => {
    const raw = data?.recent_scores ?? [];
    return raw.slice(-10);
  }, [data?.recent_scores]);

  const recentActivities = useMemo(() => {
    return data?.recent_activities ?? [];
  }, [data?.recent_activities]);

  // 今日聚焦派生统计
  const focusOverdue = (focusTasks ?? []).filter((t) => t.is_overdue).length;
  const focusDueToday = (focusTasks ?? []).filter(
    (t) => !t.is_overdue && t.due_date === todayStr(),
  ).length;
  const focusOpenTotal = focusTasks?.length ?? 0;
  const focusFailedReviews = toNumber(focusOps?.reviews?.failed, 0);
  const focusFailedTasks = toNumber(focusOps?.sdd?.failed_tasks, 0);
  const focusFallbackCalls = toNumber(focusOps?.llm?.fallback_calls, 0);
  const focusQuota = focusUsage?.quota ?? null;
  const focusQuotaUsed = toNumber(focusUsage?.quota_used, 0);
  const focusQuotaRemaining = focusUsage?.quota_remaining ?? null;
  const focusMonthCalls = toNumber(focusUsage?.month_calls, 0);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
              工作台
            </h1>
            <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
              {view === 'admin' ? '管理视角 · 全量数据' : '用户视角 · 个人数据'}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            实时掌握代码审查任务进度、历史评分趋势与未处理问题清零状态
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDashboard()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            data-testid="new-review-btn"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建审查</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Onboarding: three-step quick start for new / unconfigured users */}
      {!loading && (unconfigured || hasRequirements === false) && (
        <section
          data-testid="dashboard-onboarding"
          className="rounded-xl border border-amber-200 bg-amber-50/60 p-5 shadow-sm dark:border-amber-500/30 dark:bg-amber-500/5 dark:shadow-none"
        >
          <div className="flex items-center gap-2.5">
            <Rocket className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                快速上手 · 三步开启 AI 研发流水线
              </h2>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
                {unconfigured
                  ? '当前未配置 AI 模型，所有 AI 能力正以降级模式运行（占位脚手架、规则化审查）。先完成第一步，即可解锁真实能力。'
                  : '按顺序完成以下三步，体验从需求到代码、测试、上线的完整一体化流水线。'}
              </p>
            </div>
          </div>

          <ol className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
            {/* Step 1: configure an AI model */}
            <li className="rounded-lg border border-slate-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900">
              <div className="flex items-center gap-2">
                {modelStatus?.configured ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                ) : (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-white">
                    1
                  </span>
                )}
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                  <Cpu className="h-3.5 w-3.5 text-slate-400 dark:text-zinc-500" />
                  配置 AI 模型
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
                在「模型服务」页填入任一兼容服务的 API Key（OpenAI / DeepSeek / 通义千问等）。未配置时需求拆解、TDD 生成、AI 审查均为降级占位产物。
              </p>
              <button
                type="button"
                onClick={() => navigate('/models')}
                data-testid="onboarding-configure-model"
                className={`mt-3 inline-flex items-center gap-1 text-xs font-medium ${
                  modelStatus?.configured
                    ? 'text-slate-500 hover:underline dark:text-zinc-400'
                    : 'text-amber-700 hover:underline dark:text-amber-400'
                }`}
              >
                {modelStatus?.configured ? '已配置，前往管理' : '立即配置模型'}
                <ArrowRight className="h-3 w-3" />
              </button>
            </li>

            {/* Step 2: create a requirement */}
            <li className="rounded-lg border border-slate-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900">
              <div className="flex items-center gap-2">
                {hasRequirements ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                ) : (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-white">
                    2
                  </span>
                )}
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                  <ClipboardList className="h-3.5 w-3.5 text-slate-400 dark:text-zinc-500" />
                  创建需求
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
                在「需求」页用自然语言登记一条软件需求，AI 会自动拆解为 SDD 设计与 TDD 任务清单。
              </p>
              <button
                type="button"
                onClick={() => navigate('/requirements')}
                data-testid="onboarding-create-requirement"
                className={`mt-3 inline-flex items-center gap-1 text-xs font-medium ${
                  hasRequirements
                    ? 'text-slate-500 hover:underline dark:text-zinc-400'
                    : 'text-amber-700 hover:underline dark:text-amber-400'
                }`}
              >
                {hasRequirements ? '已有需求，前往查看' : '去创建需求'}
                <ArrowRight className="h-3 w-3" />
              </button>
            </li>

            {/* Step 3: run the one-click pipeline */}
            <li
              className={`rounded-lg border border-slate-200 bg-white p-4 transition-opacity dark:border-zinc-700 dark:bg-zinc-900 ${
                hasRequirements ? '' : 'opacity-60'
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-white">
                  3
                </span>
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                  <Rocket className="h-3.5 w-3.5 text-slate-400 dark:text-zinc-500" />
                  运行一键流水线
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
                进入需求详情页，点击「一键流水线」：自动完成 SDD → TDD → 实现 → 测试 → AI 审查，人工门禁批准后即可发布版本。
              </p>
              <button
                type="button"
                onClick={() => navigate('/requirements')}
                data-testid="onboarding-run-pipeline"
                className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline dark:text-amber-400"
              >
                运行流水线
                <ArrowRight className="h-3 w-3" />
              </button>
            </li>
          </ol>
        </section>
      )}

      {/* Widget 0: v0.26.0 今日聚焦 —— 待办 / 配额 / 失败洞察 / 日报入口一页聚合 */}
      <section data-testid="dashboard-today-focus" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-sky-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              今日聚焦
              <span className="ml-1.5 rounded-md border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-600 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-400">
                v0.26.0
              </span>
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void loadFocus()}
            className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
          >
            重新加载
          </button>
        </div>

        {focusLoading ? (
          <div className="flex items-center justify-center py-8 text-xs text-slate-400">
            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            正在汇总今日待办、配额与失败洞察...
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {/* 卡1：我的待办 */}
            <Link
              to="/my-tasks"
              data-testid="dashboard-focus-my-tasks"
              className="group rounded-lg border border-slate-200 bg-slate-50/50 p-4 transition-colors hover:border-indigo-300 hover:bg-indigo-50/40 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/5"
            >
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200">
                  <CheckSquare className="h-4 w-4 text-indigo-500" />
                  我的待办
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-300 transition-transform group-hover:translate-x-0.5 dark:text-zinc-600" />
              </div>
              <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-zinc-50">
                {focusTasks === null ? '-' : focusOpenTotal}
                <span className="ml-1 text-xs font-normal text-slate-400">条待处理</span>
              </p>
              <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                {focusTasks === null
                  ? '加载失败'
                  : focusOverdue > 0
                    ? `${focusOverdue} 条已逾期`
                    : focusDueToday > 0
                      ? `${focusDueToday} 条今日到期`
                      : focusOpenTotal > 0
                        ? '均未逾期，按优先级推进'
                        : '暂无分配给你的任务'}
              </p>
            </Link>

            {/* 卡2：LLM 配额 */}
            <Link
              to="/stats"
              data-testid="dashboard-focus-quota"
              className="group rounded-lg border border-slate-200 bg-slate-50/50 p-4 transition-colors hover:border-sky-300 hover:bg-sky-50/40 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-sky-500/40 dark:hover:bg-sky-500/5"
            >
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200">
                  <Cpu className="h-4 w-4 text-sky-500" />
                  LLM 配额
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-300 transition-transform group-hover:translate-x-0.5 dark:text-zinc-600" />
              </div>
              <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-zinc-50">
                {focusUsage === null
                  ? '-'
                  : focusQuota !== null
                    ? focusQuotaRemaining ?? 0
                    : focusMonthCalls}
                <span className="ml-1 text-xs font-normal text-slate-400">
                  {focusQuota !== null ? '次剩余' : '次调用（不限额）'}
                </span>
              </p>
              {focusQuota !== null && focusUsage !== null ? (
                <>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
                    <div
                      className={`h-full rounded-full ${
                        focusQuota > 0 && focusQuotaUsed / focusQuota >= 0.9
                          ? 'bg-rose-500'
                          : 'bg-sky-500'
                      }`}
                      style={{
                        width: `${focusQuota > 0 ? Math.min(100, Math.round((focusQuotaUsed / focusQuota) * 100)) : 0}%`,
                      }}
                    />
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                    本月已用 {focusQuotaUsed} / {focusQuota} 次
                  </p>
                </>
              ) : (
                <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                  {focusUsage === null ? '加载失败' : `本月累计 ${focusMonthCalls} 次调用`}
                </p>
              )}
            </Link>

            {/* 卡3：失败洞察 */}
            <Link
              to="/ops"
              data-testid="dashboard-focus-failures"
              className="group rounded-lg border border-slate-200 bg-slate-50/50 p-4 transition-colors hover:border-rose-300 hover:bg-rose-50/40 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/5"
            >
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200">
                  <AlertTriangle className="h-4 w-4 text-rose-500" />
                  失败洞察
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-300 transition-transform group-hover:translate-x-0.5 dark:text-zinc-600" />
              </div>
              <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-zinc-50">
                {focusOps === null ? '-' : focusFailedReviews + focusFailedTasks}
                <span className="ml-1 text-xs font-normal text-slate-400">个失败项</span>
              </p>
              <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                {focusOps === null
                  ? '加载失败'
                  : `审查失败 ${focusFailedReviews} · 任务失败 ${focusFailedTasks} · 降级调用 ${focusFallbackCalls}`}
              </p>
            </Link>

            {/* 卡4：今日日报 */}
            <div
              data-testid="dashboard-focus-daily-report"
              className="rounded-lg border border-slate-200 bg-slate-50/50 p-4 dark:border-zinc-800 dark:bg-zinc-900/50"
            >
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200">
                  <Newspaper className="h-4 w-4 text-emerald-500" />
                  今日日报
                </span>
                {focusReport ? (
                  <Link
                    to="/daily-reports"
                    className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                  >
                    查看
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                ) : (
                  <button
                    type="button"
                    data-testid="dashboard-focus-generate-report"
                    disabled={generatingReport}
                    onClick={() => void handleGenerateDailyReport()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/20"
                  >
                    {generatingReport ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Newspaper className="h-3 w-3" />
                    )}
                    一键生成
                  </button>
                )}
              </div>
              <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-zinc-50">
                {focusReport ? '已生成' : '未生成'}
                <span className="ml-1 text-xs font-normal text-slate-400">
                  {focusReport ? `· ${focusReport.report_date}` : '· AI 汇总当日活动'}
                </span>
              </p>
              <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                {focusReport
                  ? `${focusReport.is_fallback ? '统计降级版' : focusReport.model_used || 'AI 生成'} · 可在日报页导出 Markdown`
                  : '点击右上角「一键生成」，LLM 汇总今日需求/任务/审查/对话活动'}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Widget 1: Unified Open-Issues Progress Bar */}
      <section
        data-testid="dashboard-progress-card"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {isZeroOpen ? (
              <CheckCircle2
                data-testid="dashboard-zero-check"
                className="h-5 w-5 shrink-0 text-emerald-500"
              />
            ) : (
              <span className="h-2.5 w-2.5 rounded-full bg-indigo-500" />
            )}
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                统一未处理问题进度
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                {loading && !data
                  ? '正在计算问题解决进度...'
                  : isZeroOpen
                    ? totalCount > 0
                      ? '全部问题已清零'
                      : '当前无待处理问题'
                    : `剩余 ${openCount} 个未处理问题 (已解决 ${resolvedCount}/${totalCount})`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-4 text-xs">
            <div className="text-right">
              <span className="text-slate-500 dark:text-zinc-400">未处理 / 总计：</span>
              <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-zinc-100">
                {openCount} / {totalCount}
              </span>
            </div>
            <Link
              to="/issues"
              className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              <span>前往处理</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
          <div
            className={`h-full rounded-full transition-all duration-500 ${
              isZeroOpen ? 'bg-emerald-500' : 'bg-indigo-600 dark:bg-indigo-500'
            }`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </section>

      {/* Main 2-Column Grid: Score Trend Chart + Recent Activity */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Widget 2: Recent Quality Score Trend Bar Chart */}
        <section
          data-testid="dashboard-score-chart"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-7 dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                最近质量评分趋势
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                展示最近 {recentScores.length} 次已完成代码审查的质量评分 (0-100)
              </p>
            </div>

            {hoveredScore && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900">
                <span className="font-medium text-slate-900 dark:text-zinc-100">
                  {hoveredScore.title}
                </span>
                <span className="mx-1.5 text-slate-300 dark:text-zinc-600">·</span>
                <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                  {formatScore(hoveredScore.score)} 分
                </span>
              </div>
            )}
          </div>

          {recentScores.length === 0 ? (
            <div className="flex h-52 flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-center dark:border-zinc-800 dark:bg-zinc-900/30">
              <p className="text-sm text-slate-500 dark:text-zinc-400">暂无已完成审查评分</p>
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="mt-2 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                前往新建审查 →
              </button>
            </div>
          ) : (
            <div className="relative h-56 pt-5">
              {/* SVG Dashed Reference Lines */}
              <svg
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-5 bottom-7 h-[calc(100%-3rem)] w-full"
                preserveAspectRatio="none"
                viewBox="0 0 100 100"
              >
                {[0, 25, 50, 75].map((y) => (
                  <line
                    key={y}
                    x1="0"
                    y1={y}
                    x2="100"
                    y2={y}
                    stroke="currentColor"
                    strokeWidth="0.5"
                    strokeDasharray="2 2"
                    className="text-slate-200 dark:text-zinc-800"
                  />
                ))}
              </svg>

              {/* Bars */}
              <div className="relative flex h-full items-end gap-2 sm:gap-3">
                {recentScores.map((item, idx) => {
                  const targetId = item.review_id ?? item.id;
                  const val = Math.min(100, Math.max(0, toNumber(item.score, 0)));
                  const barColor =
                    val >= 80
                      ? 'bg-emerald-500 hover:bg-emerald-400'
                      : val >= 60
                        ? 'bg-amber-500 hover:bg-amber-400'
                        : 'bg-rose-500 hover:bg-rose-400';

                  return (
                    <button
                      key={`${targetId ?? idx}-${idx}`}
                      type="button"
                      onMouseEnter={() => setHoveredScore(item)}
                      onMouseLeave={() => setHoveredScore(null)}
                      onClick={() => {
                        if (targetId) navigate(`/reports/${targetId}`);
                      }}
                      title={`${item.title} · ${val}分 · ${formatDateTime(item.created_at)}`}
                      className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end focus:outline-none"
                    >
                      <div className="flex w-full flex-1 flex-col items-center justify-end pb-1">
                        <span className="mb-1 font-mono text-[11px] font-semibold tabular-nums text-slate-700 dark:text-zinc-300">
                          {Math.round(val)}
                        </span>
                        <div
                          className={`w-full max-w-[36px] rounded-t-md transition-all duration-300 ${barColor}`}
                          style={{ height: `${Math.max(8, val)}%` }}
                        />
                      </div>
                      <span className="mt-1.5 w-full truncate text-center font-mono text-[10px] text-slate-400 group-hover:text-slate-700 dark:text-zinc-500 dark:group-hover:text-zinc-300">
                        {formatShortDate(item.created_at)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* Widget 3: Compact 2-Row Recent Activity List */}
        <section
          data-testid="dashboard-recent-activities"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-5 dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
        >
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">最近活动</h2>
            <Link
              to="/reports"
              className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              查看全部
            </Link>
          </div>

          {recentActivities.length === 0 ? (
            <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-slate-200 text-xs text-slate-500 dark:border-zinc-800 dark:text-zinc-400">
              暂无最近审查活动
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-zinc-800">
              {recentActivities.slice(0, 6).map((act, idx) => {
                const targetId = act.review_id ?? act.id;
                const verdictMeta = act.verdict ? getVerdictMeta(act.verdict) : null;
                const statusMeta = getReviewStatusMeta(act.status);
                const pill = verdictMeta && act.status === 'completed' ? verdictMeta : statusMeta;

                return (
                  <button
                    key={`${targetId ?? idx}-${idx}`}
                    type="button"
                    onClick={() => {
                      if (targetId) navigate(`/reports/${targetId}`);
                    }}
                    className="block w-full py-2.5 text-left transition-colors hover:bg-slate-50/80 dark:hover:bg-zinc-800/40"
                  >
                    {/* Row 1 */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            act.status === 'failed'
                              ? 'bg-rose-500'
                              : act.status === 'completed'
                                ? 'bg-emerald-500'
                                : 'bg-indigo-500'
                          }`}
                        />
                        <span className="truncate text-sm font-medium text-slate-900 dark:text-zinc-100">
                          {act.title}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${pill.className}`}
                        >
                          {pill.label}
                        </span>
                        {act.score !== null && act.score !== undefined && (
                          <span className="font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-zinc-300">
                            {formatScore(act.score)}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Row 2 */}
                    <div className="mt-1 flex items-center justify-between gap-2 pl-4 text-xs text-slate-500 dark:text-zinc-400">
                      <span className="truncate">
                        {act.subtitle
                          ? `${act.subtitle} · ${getSourceLabel(act.source)}`
                          : act.repo_name
                            ? `${act.repo_name} / ${act.branch || 'main'} · ${getSourceLabel(act.source)}`
                            : `${getSourceLabel(act.source)}${act.issues_count !== undefined ? ` · 发现 ${act.issues_count} 个问题` : ''}`}
                      </span>
                      <span className="shrink-0 font-mono text-[11px]">
                        {formatRelativeTime(act.created_at)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <NewReviewModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={(review, notice) => {
          navigate(`/reports/${review.id}`, {
            state: notice ? { deduplicatedNotice: notice } : undefined,
          });
        }}
      />
    </div>
  );
};
