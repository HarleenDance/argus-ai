import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  CircleDashed,
  Loader2,
  Play,
  RefreshCw,
  Rocket,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import { useView } from '../contexts/ViewContext';
import { ApiError, deploymentsApi, requirementsApi, terminalsApi } from '../lib/api';
import { formatDateTime, formatRelativeTime } from '../lib/utils';
import {
  Deployment,
  DeploymentEnv,
  DeploymentStatus,
  DeploymentStep,
  RequirementSummary,
  TerminalHost,
} from '../types';

const RUNNING_STATUSES: DeploymentStatus[] = ['pending', 'building', 'testing', 'deploying'];

const DEPLOY_STATUS_META: Record<string, { label: string; className: string }> = {
  pending: {
    label: '排队中',
    className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
  },
  building: {
    label: '构建中',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
  },
  testing: {
    label: '测试门禁中',
    className: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
  },
  deploying: {
    label: '发布中',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
  },
  succeeded: {
    label: '发布成功',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
  },
  failed: {
    label: '发布失败',
    className: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
  },
  rolled_back: {
    label: '已回滚',
    className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
  },
};

const ENV_META: Record<string, { label: string; className: string }> = {
  dev: {
    label: 'DEV',
    className: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
  },
  staging: {
    label: 'STAGING',
    className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
  },
  prod: {
    label: 'PROD',
    className: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
  },
};

function isRunning(status: DeploymentStatus | string): boolean {
  return RUNNING_STATUSES.includes(status as DeploymentStatus);
}

function StepStatusIcon({ status }: { status: DeploymentStep['status'] }) {
  switch (status) {
    case 'passed':
      return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />;
    case 'failed':
      return <XCircle className="h-4 w-4 shrink-0 text-rose-500" />;
    case 'running':
      return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-500" />;
    default:
      return <CircleDashed className="h-4 w-4 shrink-0 text-slate-300 dark:text-zinc-600" />;
  }
}

const STEP_LABELS: Record<string, string> = {
  prepare: '准备',
  build: '构建',
  test: '测试门禁',
  deploy: '发布',
  verify: '冒烟验证',
};

interface GateSummaryCheck {
  name?: string;
  status?: string;
  detail?: string;
}

const GATE_SUMMARY_CHECK_LABELS: Record<string, string> = {
  tasks_completed: '任务全部完成',
  tests_green: '单元测试全绿',
  ai_review: 'AI 审查通过',
  human_gate: '人工门禁批准',
  no_blocking_issues: '无严重未决问题',
};

const GateSummaryPanel: React.FC<{ summary: Record<string, unknown> }> = ({ summary }) => {
  const gateKind = typeof summary.gate === 'string' ? summary.gate : '';
  const checks = Array.isArray(summary.checks) ? (summary.checks as GateSummaryCheck[]) : [];

  if (gateKind === 'rollback') {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
        回滚操作：由部署 {String(summary.source ?? '-').slice(0, 8)} 回滚至部署{' '}
        {String(summary.target ?? '-').slice(0, 8)}，目标版本{' '}
        <span className="font-mono font-semibold">{String(summary.target_version ?? '-')}</span>
        （原部署已标记为已回滚，全程可审计）
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div
        className={[
          'flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium',
          summary.passed
            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
            : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300',
        ].join(' ')}
      >
        {summary.passed ? (
          <CheckCircle2 className="h-4 w-4 shrink-0" />
        ) : (
          <XCircle className="h-4 w-4 shrink-0" />
        )}
        {summary.passed
          ? `发布时质量门禁全部通过（版本 ${String(summary.version ?? '-')})`
          : '发布时门禁未通过'}
      </div>
      {checks.length > 0 && (
        <ul className="space-y-1">
          {checks.map((check, index) => (
            <li key={`${check.name ?? index}`} className="flex items-start gap-2 text-xs">
              {check.status === 'pass' ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
              ) : (
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
              )}
              <span className="font-medium text-slate-700 dark:text-zinc-300">
                {GATE_SUMMARY_CHECK_LABELS[check.name ?? ''] ?? check.name}
              </span>
              {check.detail && (
                <span className="text-slate-400 dark:text-zinc-500">{check.detail}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Detail view with live polling
// ---------------------------------------------------------------------------

const DeploymentDetailView: React.FC<{ deploymentId: string }> = ({ deploymentId }) => {
  const { view } = useView();
  const navigate = useNavigate();
  const [deployment, setDeployment] = useState<Deployment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const pollingRef = useRef<number | null>(null);

  const RETRYABLE_STATUSES: DeploymentStatus[] = ['failed', 'rolled_back'];

  const load = useCallback(async () => {
    try {
      const res = await deploymentsApi.get(view, deploymentId);
      setDeployment(res);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载部署失败');
    } finally {
      setLoading(false);
    }
  }, [view, deploymentId]);

  const handleRetry = async () => {
    if (retrying) return;
    setRetrying(true);
    setError(null);
    try {
      await deploymentsApi.retry(view, deploymentId);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '重试部署失败');
    } finally {
      setRetrying(false);
    }
  };

  const handleRollback = async () => {
    if (!deployment || rollingBack) return;
    if (
      !window.confirm(
        `确认回滚当前发布？将把本部署标记为已回滚，并以历史版本重新发起一次新的部署（同环境、同需求）。`,
      )
    ) {
      return;
    }
    setRollingBack(true);
    setError(null);
    try {
      const res = await deploymentsApi.rollback(view, deploymentId);
      navigate(`/deployments/${res.new_deployment_id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '回滚失败');
    } finally {
      setRollingBack(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while the pipeline is running.
  useEffect(() => {
    if (deployment && isRunning(deployment.status)) {
      pollingRef.current = window.setInterval(() => void load(), 1500);
    }
    return () => {
      if (pollingRef.current !== null) {
        window.clearInterval(pollingRef.current);
        pollingRef.current = null;
      }
    };
  }, [deployment?.status, load]);

  if (loading && !deployment) {
    return (
      <div className="flex items-center justify-center py-16 text-xs text-slate-400">
        <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
        加载部署详情...
      </div>
    );
  }

  if (!deployment) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
        {error ?? '部署不存在'}
      </div>
    );
  }

  const statusMeta = DEPLOY_STATUS_META[deployment.status];
  const envMeta = ENV_META[deployment.environment] ?? ENV_META.dev;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => navigate('/deployments')}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>返回部署列表</span>
        </button>
        <div className="flex items-center gap-2">
          {deployment && RETRYABLE_STATUSES.includes(deployment.status) && (
            <button
              type="button"
              onClick={() => void handleRetry()}
              disabled={retrying}
              data-testid="deployment-retry-btn"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-500 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {retrying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
              <span>重试部署</span>
            </button>
          )}
          {deployment && deployment.status === 'succeeded' && deployment.requirement_id && (
            <button
              type="button"
              onClick={() => void handleRollback()}
              disabled={rollingBack}
              data-testid="deployment-rollback-btn"
              title="把本部署标记为已回滚，并以同环境上一个成功版本重新发起部署"
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400 dark:hover:bg-amber-500/20"
            >
              {rollingBack ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
              <span>回滚此版本</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>刷新</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            {deployment.title}
          </h1>
          <span className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${statusMeta.className}`}>
            {statusMeta.label}
          </span>
          <span className={`rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-medium ${envMeta.className}`}>
            {envMeta.label}
          </span>
          {deployment.version && (
            <span
              data-testid="deployment-version-badge"
              className="rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400"
            >
              {deployment.version}
            </span>
          )}
        </div>
        <p className="mt-2 text-xs text-slate-400 dark:text-zinc-500">
          发起于 {formatDateTime(deployment.created_at)}
          {deployment.completed_at && ` · 完成于 ${formatDateTime(deployment.completed_at)}`}
          {deployment.requirement_id && (
            <>
              {' · 关联需求 '}
              <Link
                to={`/requirements/${deployment.requirement_id}`}
                className="text-indigo-600 hover:underline dark:text-indigo-400"
              >
                查看任务
              </Link>
            </>
          )}
          {deployment.review_id && (
            <>
              {' · 发布门禁依据 '}
              <Link
                to={`/reports/${deployment.review_id}`}
                className="text-indigo-600 hover:underline dark:text-indigo-400"
              >
                审查报告
              </Link>
            </>
          )}
        </p>
        {deployment.summary && (
          <p className="mt-2 rounded-lg bg-emerald-50/60 p-2.5 text-xs text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
            {deployment.summary}
          </p>
        )}
        {deployment.error_message && (
          <p className="mt-2 rounded-lg bg-rose-50/60 p-2.5 text-xs text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
            {deployment.error_message}
          </p>
        )}
      </section>

      {/* Release gate snapshot (pipeline releases / rollbacks) */}
      {deployment.gate_summary && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-zinc-50">
            发布门禁快照
          </h2>
          <GateSummaryPanel summary={deployment.gate_summary} />
        </section>
      )}

      {/* Pipeline steps */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
        <h2 className="mb-4 text-sm font-semibold text-slate-900 dark:text-zinc-50">
          管道执行记录
        </h2>
        {deployment.steps.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-400 dark:text-zinc-500">
            管道尚未执行
          </div>
        ) : (
          <ol className="space-y-0">
            {deployment.steps.map((step, index) => (
              <li key={step.name} className="relative flex gap-4 pb-6 last:pb-0">
                {index < deployment.steps.length - 1 && (
                  <span
                    aria-hidden="true"
                    className={`absolute left-[7px] top-5 h-[calc(100%-1.25rem)] w-0.5 ${
                      step.status === 'passed'
                        ? 'bg-emerald-300 dark:bg-emerald-500/40'
                        : 'bg-slate-200 dark:bg-zinc-700'
                    }`}
                  />
                )}
                <div className="relative z-10 flex h-5 w-5 items-center justify-center bg-white dark:bg-[#18181b]">
                  <StepStatusIcon status={step.status} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
                      {STEP_LABELS[step.name] ?? step.name}
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                        step.status === 'skipped'
                          ? 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700'
                          : DEPLOY_STATUS_META[step.status]?.className ?? DEPLOY_STATUS_META.pending.className
                      }`}
                    >
                      {step.status === 'skipped' ? '跳过' : step.status}
                    </span>
                    {step.finished_at && step.started_at && (
                      <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                        {formatDateTime(step.finished_at)}
                      </span>
                    )}
                  </div>
                  {step.log && (
                    <pre className="mt-1.5 overflow-auto rounded-lg bg-slate-50 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-600 dark:bg-zinc-900 dark:text-zinc-400">
                      {step.log}
                    </pre>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
};

// ---------------------------------------------------------------------------
// List view with launch panel
// ---------------------------------------------------------------------------

const DeploymentsListView: React.FC = () => {
  const { view } = useView();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [items, setItems] = useState<Deployment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [requirements, setRequirements] = useState<RequirementSummary[]>([]);
  const [launching, setLaunching] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [env, setEnv] = useState<DeploymentEnv>('dev');
  const [selectedRequirementId, setSelectedRequirementId] = useState<string>('');
  const [selectedHostId, setSelectedHostId] = useState<string>('');
  const [customTitle, setCustomTitle] = useState('');
  const [hosts, setHosts] = useState<TerminalHost[]>([]);

  const initialRequirementId = searchParams.get('requirementId') ?? '';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await deploymentsApi.list(view);
      setItems(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载部署列表失败');
    } finally {
      setLoading(false);
    }
  }, [view]);

  const loadRequirements = useCallback(async () => {
    try {
      const res = await requirementsApi.list(view, { limit: 100 });
      setRequirements(res.items);
    } catch {
      // Requirement list is optional for the launch panel
    }
  }, [view]);

  const loadHosts = useCallback(async () => {
    try {
      const res = await terminalsApi.listHosts(view);
      setHosts(res.items);
    } catch {
      // Host list is optional for the launch panel
    }
  }, [view]);

  useEffect(() => {
    void load();
    void loadRequirements();
    void loadHosts();
  }, [load, loadRequirements, loadHosts]);

  useEffect(() => {
    if (initialRequirementId) {
      setSelectedRequirementId(initialRequirementId);
    }
  }, [initialRequirementId]);

  // Poll while any deployment is running.
  useEffect(() => {
    if (items.some((item) => isRunning(item.status))) {
      const timer = window.setInterval(() => void load(), 2000);
      return () => window.clearInterval(timer);
    }
  }, [items, load]);

  const selectedRequirement = useMemo(
    () => requirements.find((r) => r.id === selectedRequirementId) ?? null,
    [requirements, selectedRequirementId],
  );

  const RETRYABLE_STATUSES: DeploymentStatus[] = ['failed', 'rolled_back'];

  const handleRetry = async (id: string) => {
    if (retryingId) return;
    setRetryingId(id);
    setError(null);
    try {
      await deploymentsApi.retry(view, id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '重试部署失败');
    } finally {
      setRetryingId(null);
    }
  };

  const handleRollback = async (id: string, title: string) => {
    if (!window.confirm(`确认回滚「${title}」？将以同环境上一个成功版本重新发起部署。`)) {
      return;
    }
    setRollingBackId(id);
    setError(null);
    try {
      const res = await deploymentsApi.rollback(view, id);
      navigate(`/deployments/${res.new_deployment_id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '回滚失败');
    } finally {
      setRollingBackId(null);
    }
  };

  const handleLaunch = async () => {
    if (launching) return;
    setLaunching(true);
    setError(null);
    try {
      const created = await deploymentsApi.create(view, {
        title: customTitle.trim() || undefined,
        requirement_id: selectedRequirementId || undefined,
        host_id: selectedHostId || undefined,
        environment: env,
      });
      await load();
      window.location.assign(`/deployments/${created.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '发起部署失败');
    } finally {
      setLaunching(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            部署管道
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            prepare → build → test → deploy → verify，测试门禁受 TDD 任务状态约束
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>刷新</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Launch panel */}
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-50">
          <Rocket className="h-4 w-4 text-indigo-500" />
          发起部署
        </h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
              关联需求（可选）
            </label>
            <select
              value={selectedRequirementId}
              onChange={(e) => setSelectedRequirementId(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            >
              <option value="">不关联（独立部署）</option>
              {requirements.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title}（{r.task_count > 0 ? `${r.completed_task_count}/${r.task_count} 任务完成` : '未拆解'}）
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
              目标 SSH 主机（可选，真实执行）
            </label>
            <select
              value={selectedHostId}
              onChange={(e) => setSelectedHostId(e.target.value)}
              data-testid="deploy-host-select"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            >
              <option value="">不绑定（模拟发布）</option>
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}（{h.host} · {h.status === 'online' ? '在线' : h.status === 'offline' ? '离线' : '未检测'}）
                </option>
              ))}
            </select>
            {selectedHostId && (
              <p className="mt-1 text-[10px] text-emerald-600 dark:text-emerald-400">
                deploy / verify 步骤将通过 SSH 在该服务器真实执行，全部命令进入审计日志
              </p>
            )}
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
              目标环境
            </label>
            <div className="grid grid-cols-3 rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-700 dark:bg-zinc-800/80">
              {(['dev', 'staging', 'prod'] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setEnv(item)}
                  className={`rounded-md py-1.5 text-xs font-medium transition-all ${
                    env === item
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-900 dark:text-zinc-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  {ENV_META[item].label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
              部署标题（可选）
            </label>
            <input
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              maxLength={255}
              placeholder={
                selectedRequirement ? `部署：${selectedRequirement.title}` : '独立部署'
              }
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            />
          </div>
        </div>
        {selectedRequirement && selectedRequirement.failed_task_count > 0 && (
          <p className="rounded-lg bg-amber-50/70 p-2.5 text-xs text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
            注意：该需求存在 {selectedRequirement.failed_task_count} 个未通过测试的任务，
            部署将在测试门禁被阻断。
          </p>
        )}
        <div>
          <button
            type="button"
            data-testid="launch-deployment-btn"
            disabled={launching}
            onClick={() => void handleLaunch()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-500 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            {launching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>启动管道</span>
          </button>
        </div>
      </section>

      {/* Deployments list */}
      {loading ? (
        <div className="flex items-center justify-center py-16 text-xs text-slate-400">
          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          加载部署列表...
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-200 py-14 text-xs text-slate-400 dark:border-zinc-700 dark:text-zinc-500">
          <Rocket className="h-6 w-6" />
          <span>还没有部署记录，在上方发起第一次部署</span>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-100 text-[11px] tracking-wider text-slate-400 uppercase dark:border-zinc-800 dark:text-zinc-500">
                <th className="px-4 py-3 font-medium">部署</th>
                <th className="px-4 py-3 font-medium">环境</th>
                <th className="px-4 py-3 font-medium">状态</th>
                <th className="px-4 py-3 font-medium">发起时间</th>
                <th className="px-4 py-3 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const statusMeta = DEPLOY_STATUS_META[item.status];
                const envMeta = ENV_META[item.environment] ?? ENV_META.dev;
                return (
                  <tr
                    key={item.id}
                    data-testid={`deployment-row-${item.id}`}
                    className="border-b border-slate-50 transition-colors last:border-0 hover:bg-slate-50/60 dark:border-zinc-800/50 dark:hover:bg-zinc-800/30"
                  >
                    <td className="max-w-[320px] px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-slate-800 dark:text-zinc-200">
                          {item.title}
                        </span>
                        {item.version && (
                          <span className="shrink-0 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
                            {item.version}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-zinc-500">
                        {item.requirement_id ? (
                          <Link
                            to={`/requirements/${item.requirement_id}`}
                            className="text-indigo-500 hover:underline"
                          >
                            关联需求
                          </Link>
                        ) : (
                          <span>独立部署</span>
                        )}
                        {item.review_id && (
                          <>
                            <span>·</span>
                            <Link
                              to={`/reports/${item.review_id}`}
                              className="text-indigo-500 hover:underline"
                            >
                              门禁审查
                            </Link>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-medium ${envMeta.className}`}>
                        {envMeta.label}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${statusMeta.className}`}>
                        {isRunning(item.status) && <Loader2 className="h-3 w-3 animate-spin" />}
                        {statusMeta.label}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-500 dark:text-zinc-400">
                      {formatRelativeTime(item.created_at)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <Link
                          to={`/deployments/${item.id}`}
                          className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                        >
                          查看管道
                        </Link>
                        {RETRYABLE_STATUSES.includes(item.status) && (
                          <button
                            type="button"
                            onClick={() => void handleRetry(item.id)}
                            disabled={retryingId === item.id}
                            data-testid={`deployment-retry-btn-${item.id}`}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 hover:underline disabled:cursor-not-allowed disabled:opacity-50 dark:text-amber-400"
                          >
                            {retryingId === item.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RotateCcw className="h-3 w-3" />
                            )}
                            重试
                          </button>
                        )}
                        {item.status === 'succeeded' && item.requirement_id && (
                          <button
                            type="button"
                            onClick={() => void handleRollback(item.id, item.title)}
                            disabled={rollingBackId === item.id}
                            data-testid={`deployment-rollback-btn-${item.id}`}
                            title="以同环境上一个成功版本重新发起部署"
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-500 hover:underline disabled:cursor-not-allowed disabled:opacity-50 dark:text-rose-400"
                          >
                            {rollingBackId === item.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RotateCcw className="h-3 w-3" />
                            )}
                            回滚
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export const DeploymentsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  return id ? <DeploymentDetailView deploymentId={id} /> : <DeploymentsListView />;
};
