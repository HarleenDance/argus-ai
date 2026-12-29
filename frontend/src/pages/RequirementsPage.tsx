import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Code2,
  ExternalLink,
  FileCode2,
  FlaskConical,
  FolderDown,
  Github,
  HeartPulse,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  Workflow,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { useModelStatus } from '../contexts/ModelStatusContext';
import { useView } from '../contexts/ViewContext';
import { useAuth } from '../contexts/AuthContext';
import {
  ApiError,
  projectsApi,
  requirementsApi,
  reviewsApi,
  terminalsApi,
  workspaceApi,
} from '../lib/api';
import { formatDateTime, formatRelativeTime } from '../lib/utils';
import { TraceabilityTimeline } from '../components/requirements/TraceabilityTimeline';
import {
  AdvanceStageResponse,
  BuilderWriteResult,
  DecomposeResponse,
  DeploymentEnv,
  GateReport,
  NextStepItem,
  PipelineAutoFlowResponse,
  PipelineStage,
  PipelineSubmitPRResponse,
  RequirementDetail,
  RequirementPriority,
  RequirementSummary,
  RequirementTask,
  ReviewSummary,
  TaskAutoHealResponse,
  TaskUpdatePayload,
  TerminalHost,
} from '../types';

const PRIORITY_META: Record<string, { label: string; className: string }> = {
  high: {
    label: '高优先',
    className: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
  },
  medium: {
    label: '中优先',
    className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
  },
  low: {
    label: '低优先',
    className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
  },
};

const REQUIREMENT_STATUS_META: Record<string, { label: string; className: string }> = {
  draft: {
    label: '草稿',
    className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
  },
  decomposing: {
    label: '拆解中',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
  },
  decomposed: {
    label: '已拆解',
    className: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
  },
  in_progress: {
    label: '研发中',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
  },
  completed: {
    label: '已完成',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
  },
  archived: {
    label: '已归档',
    className: 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-zinc-800 dark:text-zinc-500 dark:border-zinc-700',
  },
};

const TASK_STATUS_META: Record<string, { label: string; className: string }> = {
  pending: {
    label: '待启动',
    className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
  },
  tests_generated: {
    label: '红灯完成',
    className: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
  },
  code_generated: {
    label: '绿灯待验',
    className: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
  },
  test_failed: {
    label: '测试未过',
    className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
  },
  completed: {
    label: '已完成',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
  },
  failed: {
    label: '失败',
    className: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
  },
};

function Badge({ label, className }: { label: string; className: string }) {
  return (
    <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${className}`}>
      {label}
    </span>
  );
}

function StatusBadge({ status }: { status: string }) {
  const meta = TASK_STATUS_META[status] ?? REQUIREMENT_STATUS_META[status] ?? {
    label: status,
    className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
  };
  return <Badge label={meta.label} className={meta.className} />;
}

// ---------------------------------------------------------------------------
// Pipeline stage bar & release gate panel
// ---------------------------------------------------------------------------

const PIPELINE_STAGES: { key: PipelineStage; label: string }[] = [
  { key: 'requirement', label: '需求' },
  { key: 'sdd', label: 'SDD 拆解' },
  { key: 'tdd', label: 'TDD 生成' },
  { key: 'review', label: 'AI 审查' },
  { key: 'gate', label: '人工门禁' },
  { key: 'testing', label: '发布验证' },
  { key: 'release', label: '上线' },
];

const GATE_CHECK_LABELS: Record<string, string> = {
  tasks_completed: '任务全部完成',
  tests_green: '任务校验',
  handoffs: '交付验收',
  execution: '实测记录',
  review_snapshot: '送审版本',
  coverage: '测试覆盖率达标',
  ai_review: 'AI 审查通过',
  human_gate: '人工门禁批准',
  no_blocking_issues: '无严重未决问题',
};

const GATE_CHECK_ORDER = [
  'tasks_completed',
  'tests_green',
  'handoffs',
  'execution',
  'review_snapshot',
  'coverage',
  'ai_review',
  'human_gate',
  'no_blocking_issues',
];

const StageBar: React.FC<{ stage: PipelineStage }> = ({ stage }) => {
  const currentIndex = PIPELINE_STAGES.findIndex((s) => s.key === stage);
  return (
    <ol className="flex items-center" data-testid="pipeline-stage-bar">
      {PIPELINE_STAGES.map((item, index) => {
        const done = index < currentIndex;
        const current = index === currentIndex;
        return (
          <li key={item.key} className="flex items-center">
            <div className="flex flex-col items-center gap-1" title={item.label}>
              <span
                className={[
                  'flex h-7 w-7 items-center justify-center rounded-full border text-[11px] font-semibold',
                  done
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-600 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-400'
                    : current
                      ? 'border-indigo-400 bg-indigo-600 text-white shadow-sm dark:border-indigo-400 dark:bg-indigo-500'
                      : 'border-slate-200 bg-slate-50 text-slate-400 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-500',
                ].join(' ')}
              >
                {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : index + 1}
              </span>
              <span
                className={[
                  'text-[10px] font-medium whitespace-nowrap',
                  current
                    ? 'text-indigo-600 dark:text-indigo-400'
                    : done
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-400 dark:text-zinc-500',
                ].join(' ')}
              >
                {item.label}
              </span>
            </div>
            {index < PIPELINE_STAGES.length - 1 && (
              <span
                aria-hidden="true"
                className={[
                  'mx-1.5 mb-4 h-0.5 w-6 rounded sm:w-10',
                  index < currentIndex
                    ? 'bg-emerald-300 dark:bg-emerald-500/40'
                    : 'bg-slate-200 dark:bg-zinc-700',
                ].join(' ')}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
};

const GatePanel: React.FC<{ gate: GateReport | null }> = ({ gate }) => {
  if (!gate) {
    return (
      <div className="py-4 text-center text-xs text-slate-400 dark:text-zinc-500">
        门禁报告不可用
      </div>
    );
  }

  const orderedChecks = [...gate.checks].sort(
    (a, b) => GATE_CHECK_ORDER.indexOf(a.name) - GATE_CHECK_ORDER.indexOf(b.name),
  );
  const latest = gate.latest_review;
  const hasWarnings = gate.checks.some(check => check.status === 'warn');

  return (
    <div className="space-y-3" data-testid="pipeline-gate-panel">
      <div
        className={[
          'flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium',
          !gate.passed
            ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
            : hasWarnings
              ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300'
              : 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300',
        ].join(' ')}
      >
        {gate.passed && !hasWarnings ? (
          <ShieldCheck className="h-4 w-4 shrink-0" />
        ) : (
          <AlertTriangle className="h-4 w-4 shrink-0" />
        )}
        {!gate.passed
          ? `质量门禁未通过：${gate.blockers.length} 项阻塞`
          : hasWarnings ? '阻塞项已通过，发布前请核对下方提醒' : '质量门禁全部通过，可以发布新版本'}
      </div>

      <ul className="space-y-1.5">
        {orderedChecks.map((check) => (
          <li
            key={check.name}
            className="flex items-start gap-2 text-xs"
            data-testid={`gate-check-${check.name}`}
          >
            {check.status === 'pass' ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
            ) : check.status === 'warn' ? (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
            ) : (
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
            )}
            <div className="min-w-0">
              <span
                className={`font-medium ${
                  check.status === 'pass'
                    ? 'text-slate-700 dark:text-zinc-300'
                    : check.status === 'warn'
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {GATE_CHECK_LABELS[check.name] ?? check.name}
              </span>
              {check.detail && (
                <span className="ml-1.5 text-slate-400 dark:text-zinc-500">{check.detail}</span>
              )}
            </div>
          </li>
        ))}
      </ul>

      {latest && (
        <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-800/40">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
              最近关联审查
            </span>
            <Link
              to={`/reports/${latest.review_id}`}
              className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              {latest.title || '查看审查详情'}
            </Link>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-zinc-400">
            <span>状态：{latest.status ?? '-'}</span>
            <span>结论：{latest.verdict ?? '待定'}</span>
            {typeof latest.score === 'number' && <span>评分：{latest.score}</span>}
            <span>
              人工复核：
              {latest.manual_review_status === 'approved'
                ? '已批准'
                : latest.manual_review_status === 'rejected'
                  ? '已驳回（教训已沉淀知识库）'
                  : '未复核'}
            </span>
            {latest.model_used && <span>模型：{latest.model_used}</span>}
          </div>
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Task DAG: per-task node chain (status + tests + coverage at a glance)
// ---------------------------------------------------------------------------

const _DAG_NODE_TONE: Record<string, { ring: string; dot: string }> = {
  completed: {
    ring: 'border-emerald-300 dark:border-emerald-500/40',
    dot: 'bg-emerald-500 text-white',
  },
  test_failed: {
    ring: 'border-amber-300 dark:border-amber-500/40',
    dot: 'bg-amber-500 text-white',
  },
  failed: {
    ring: 'border-rose-300 dark:border-rose-500/40',
    dot: 'bg-rose-500 text-white',
  },
  tests_generated: {
    ring: 'border-rose-200 dark:border-rose-500/30',
    dot: 'bg-rose-400 text-white',
  },
  code_generated: {
    ring: 'border-sky-300 dark:border-sky-500/40',
    dot: 'bg-sky-500 text-white',
  },
  default: {
    ring: 'border-slate-200 dark:border-zinc-700',
    dot: 'bg-slate-300 text-slate-600 dark:bg-zinc-600 dark:text-zinc-300',
  },
};

const TaskDag: React.FC<{ tasks: RequirementTask[] }> = ({ tasks }) => {
  const sorted = [...tasks].sort((a, b) => a.order_index - b.order_index);
  const firstOpen = sorted.find((t) => t.status !== 'completed');
  return (
    <div data-testid="task-dag" className="overflow-x-auto pb-1">
      <div className="flex min-w-max items-stretch gap-1">
        {sorted.map((task, index) => {
          const tone = _DAG_NODE_TONE[task.status] ?? _DAG_NODE_TONE.default;
          const isCurrent = firstOpen?.id === task.id;
          const testMeta =
            task.last_test_status === 'passed'
              ? { icon: <CheckCircle2 className="h-3 w-3 text-emerald-500" />, label: '测试通过' }
              : task.last_test_status === 'failed'
                ? { icon: <XCircle className="h-3 w-3 text-rose-500" />, label: '测试失败' }
                : { icon: <FlaskConical className="h-3 w-3 text-slate-400 dark:text-zinc-500" />, label: '未跑测试' };
          return (
            <React.Fragment key={task.id}>
              {index > 0 && (
                <div className="flex items-center" aria-hidden>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-300 dark:text-zinc-600" />
                </div>
              )}
              <div
                data-testid={`task-dag-node-${task.order_index}`}
                title={`${task.title}（${TASK_STATUS_META[task.status]?.label ?? task.status}）`}
                className={[
                  'flex w-[168px] shrink-0 flex-col gap-1.5 rounded-lg border bg-white px-2.5 py-2 dark:bg-zinc-900',
                  tone.ring,
                  isCurrent ? 'ring-2 ring-indigo-400 dark:ring-indigo-500/60' : '',
                ].join(' ')}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold ${tone.dot}`}
                  >
                    {task.order_index + 1}
                  </span>
                  <span className="truncate text-[11px] font-medium text-slate-700 dark:text-zinc-300">
                    {task.title}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-slate-500 dark:text-zinc-400">
                  {testMeta.icon}
                  <span className="truncate">{testMeta.label}</span>
                  {typeof task.last_coverage_percent === 'number' && (
                    <span
                      className={`ml-auto shrink-0 rounded border px-1 py-0.5 font-medium ${
                        task.last_coverage_percent >= 60
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-600 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-400'
                          : 'border-amber-200 bg-amber-50 text-amber-600 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-400'
                      }`}
                    >
                      覆盖 {Math.round(task.last_coverage_percent)}%
                    </span>
                  )}
                </div>
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Task card with TDD lifecycle actions
// ---------------------------------------------------------------------------

interface TaskCardProps {
  task: RequirementTask;
  busy: string | null;
  onGenerateTests: (taskId: string) => void;
  onGenerateCode: (taskId: string) => void;
  onRunTests: (taskId: string) => void;
  onAutoHeal: (taskId: string) => void;
  onAssign: (taskId: string, payload: TaskUpdatePayload) => void;
}

const TaskCard: React.FC<TaskCardProps> = ({
  task,
  busy,
  onGenerateTests,
  onGenerateCode,
  onRunTests,
  onAutoHeal,
  onAssign,
}) => {
  const [expanded, setExpanded] = useState(false);
  const { user } = useAuth();
  const navigate = useNavigate();
  const isBusy = busy === task.id;
  const priorityMeta = PRIORITY_META[task.priority] ?? PRIORITY_META.medium;

  // v0.26.0 分配/截止日表单：随服务端状态回填（load 刷新后同步）
  const [assigneeInput, setAssigneeInput] = useState(task.assignee_username ?? '');
  const [dueInput, setDueInput] = useState(task.due_date ?? '');
  useEffect(() => {
    setAssigneeInput(task.assignee_username ?? '');
    setDueInput(task.due_date ?? '');
  }, [task.assignee_username, task.due_date]);

  const todayStr = new Date().toISOString().slice(0, 10);
  const isOverdue = Boolean(
    task.due_date && task.due_date < todayStr && task.status !== 'completed',
  );

  const handleSaveAssignment = () => {
    const username = assigneeInput.trim();
    // 表单语义 = 目标终态：用户名留空即取消分配（后端需 assignee_id: null 清空）
    const payload: TaskUpdatePayload = { due_date: dueInput || null };
    if (username) {
      payload.assignee_username = username;
    } else {
      payload.assignee_id = null;
    }
    onAssign(task.id, payload);
  };

  const handleClearAssignment = () => {
    setAssigneeInput('');
    setDueInput('');
    onAssign(task.id, { assignee_id: null, due_date: null });
  };

  return (
    <div
      id={`task-card-${task.id}`}
      data-testid={`tdd-task-${task.order_index}`}
      className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-start gap-3 px-4 py-3.5 text-left"
      >
        {expanded ? (
          <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
        ) : (
          <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] text-slate-400 dark:text-zinc-500">
              #{task.order_index}
            </span>
            <span className="text-sm font-medium text-slate-900 dark:text-zinc-50">
              {task.title}
            </span>
            <StatusBadge status={task.status} />
            <Badge label={priorityMeta.label} className={priorityMeta.className} />
            {task.assignee_username && (
              <Badge
                label={`@${task.assignee_username}`}
                className="bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/10 dark:text-violet-400 dark:border-violet-500/25"
              />
            )}
            {task.due_date && (
              <Badge
                label={`截止 ${task.due_date}`}
                className={
                  isOverdue
                    ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25'
                    : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700'
                }
              />
            )}
            {task.last_test_status === 'passed' && (
              <Badge
                label="测试通过"
                className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25"
              />
            )}
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-slate-500 dark:text-zinc-400">
            {task.description || '(无描述)'}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-400 dark:text-zinc-500">
            <span>{task.acceptance_criteria.length} 条验收标准</span>
            {task.test_code && <span className="text-rose-500">红灯测试已就绪</span>}
            {task.implementation_code && <span className="text-emerald-500">实现已生成</span>}
            {typeof task.last_coverage_percent === 'number' && (
              <span
                className={
                  task.last_coverage_percent >= 60
                    ? 'text-emerald-500'
                    : 'text-amber-500'
                }
                title="沙盒真实执行统计的实现代码行覆盖率"
              >
                行覆盖率 {Math.round(task.last_coverage_percent)}%
              </span>
            )}
          </div>
        </div>
      </button>

      {expanded && (
        <div className="space-y-4 border-t border-slate-100 px-4 py-4 dark:border-zinc-800">
          {task.acceptance_criteria.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
                验收标准
              </div>
              <ul className="list-inside list-disc space-y-1 text-xs text-slate-600 dark:text-zinc-300">
                {task.acceptance_criteria.map((criterion, index) => (
                  <li key={index}>{criterion}</li>
                ))}
              </ul>
            </div>
          )}

          {/* TDD action bar */}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onGenerateTests(task.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-100 disabled:opacity-50 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400 dark:hover:bg-rose-500/20"
            >
              {busy === task.id ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FlaskConical className="h-3.5 w-3.5" />
              )}
              <span>① 生成测试（红灯）</span>
            </button>
            <button
              type="button"
              disabled={isBusy || !task.test_code}
              onClick={() => onGenerateCode(task.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-700 transition-colors hover:bg-sky-100 disabled:opacity-50 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-400 dark:hover:bg-sky-500/20"
            >
              <Code2 className="h-3.5 w-3.5" />
              <span>② 生成实现（绿灯）</span>
            </button>
            <button
              type="button"
              disabled={isBusy || !task.implementation_code}
              onClick={() => onRunTests(task.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/20"
            >
              <Play className="h-3.5 w-3.5" />
              <span>③ 沙盒运行测试</span>
            </button>
            {task.last_test_status === 'failed' && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onAutoHeal(task.id)}
                title="自愈回路：沉淀失败教训 → 按失败输出重新生成实现 → 沙盒重测 → 自动重送审"
                data-testid="task-auto-heal-button"
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-700 transition-colors hover:bg-amber-100 disabled:opacity-50 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400 dark:hover:bg-amber-500/20"
              >
                {busy === task.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <HeartPulse className="h-3.5 w-3.5" />
                )}
                <span>自愈修复（失败感知重试）</span>
              </button>
            )}
            <button
              type="button"
              disabled={!task.test_code && !task.implementation_code}
              onClick={() => navigate(`/workspace?task=${task.id}`)}
              title="把测试/实现代码导入 AI 工作区继续编辑"
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400 dark:hover:bg-indigo-500/20"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>在 AI 工作区打开</span>
            </button>
          </div>

          {/* v0.26.0 分配与截止（WorkBuddy 协作） */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 dark:border-zinc-800 dark:bg-zinc-800/40">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
              <User className="h-3 w-3" />
              分配与截止
              {task.assignee_id && (task.owner_id === user?.id || task.assignee_id === user?.id) && (
                <Link className="ml-2 font-semibold text-indigo-600 hover:underline dark:text-indigo-300" to={`/handoffs/${task.id}`}>
                  查看交付验收 →
                </Link>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                data-testid={`task-assignee-input-${task.order_index}`}
                value={assigneeInput}
                onChange={(e) => setAssigneeInput(e.target.value)}
                placeholder="按用户名分配（如 alice），留空取消"
                autoComplete="off"
                className="w-56 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:placeholder:text-zinc-500"
              />
              <div className="inline-flex items-center gap-1.5">
                <CalendarDays className="h-3.5 w-3.5 text-slate-400 dark:text-zinc-500" />
                <input
                  type="date"
                  data-testid={`task-due-input-${task.order_index}`}
                  value={dueInput}
                  onChange={(e) => setDueInput(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                />
              </div>
              <button
                type="button"
                disabled={isBusy}
                data-testid={`task-assign-save-${task.order_index}`}
                onClick={handleSaveAssignment}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400 dark:hover:bg-indigo-500/20"
              >
                <Save className="h-3.5 w-3.5" />
                <span>保存分配</span>
              </button>
              {(task.assignee_id || task.due_date) && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleClearAssignment}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>清空</span>
                </button>
              )}
              <span className="text-[11px] text-slate-400 dark:text-zinc-500">
                执行人从「我的待办」提交凭证。改派将开启新一轮验收，原记录不再展示。
              </span>
            </div>
          </div>

          {task.test_code && (
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
                <FlaskConical className="h-3 w-3" />
                测试代码（TDD 红灯）
              </div>
              <pre className="max-h-64 overflow-auto rounded-lg bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-700 dark:bg-zinc-900 dark:text-zinc-300">
                {task.test_code}
              </pre>
            </div>
          )}

          {task.implementation_code && (
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
                <FileCode2 className="h-3 w-3" />
                实现代码（TDD 绿灯）
              </div>
              <pre className="max-h-64 overflow-auto rounded-lg bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-700 dark:bg-zinc-900 dark:text-zinc-300">
                {task.implementation_code}
              </pre>
            </div>
          )}

          {task.last_test_output && (
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
                {task.last_test_status === 'passed' ? (
                  <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                ) : (
                  <XCircle className="h-3 w-3 text-rose-500" />
                )}
                最近校验输出（{task.last_test_mode === 'blocked' ? '运行未完成' : task.last_test_status === 'passed' ? '通过' : '失败'}）
              </div>
              <pre
                className={`max-h-48 overflow-auto rounded-lg p-3 font-mono text-[11px] leading-relaxed ${
                  task.last_test_status === 'passed'
                    ? 'bg-emerald-50/60 text-emerald-800 dark:bg-emerald-500/5 dark:text-emerald-300'
                    : 'bg-rose-50/60 text-rose-800 dark:bg-rose-500/5 dark:text-rose-300'
                }`}
              >
                {task.last_test_output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Detail view
// ---------------------------------------------------------------------------

function SharedWith({ id }: { id: string }) {
  const [groups, setGroups] = useState<Awaited<ReturnType<typeof projectsApi.sharedWith>>>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    function load() {
      projectsApi.sharedWith(id).then(rows => {
        if (current) { setGroups(rows); setError(false); }
      }).catch(() => { if (current) setError(true); });
    }
    load();
    window.addEventListener('focus', load);
    return () => { current = false; window.removeEventListener('focus', load); };
  }, [id]);
  if (error) return <p className="mt-2 text-xs text-amber-600">未能确认共享范围，修改前请查看项目空间。</p>;
  if (!groups.length) return null;
  return <div className="mt-3 rounded-lg bg-indigo-50 p-3 text-xs leading-6 text-indigo-800 dark:bg-indigo-500/10 dark:text-indigo-200">
    需求全文、任务标题、验收标准与进度会同步给以下项目的当前和后续成员。点击项目可撤下共享。
    {groups.map(g => <Link key={g.id} className="ml-2 inline-block font-medium underline" to={'/projects/' + g.id}>
      {g.name}（{g.members} 人 · {g.id.slice(0, 8)}）
    </Link>)}
  </div>;
}

const RequirementDetailView: React.FC<{ requirementId: string }> = ({ requirementId }) => {
  const { user } = useAuth();
  const { view } = useView();
  const { unconfigured } = useModelStatus();
  const navigate = useNavigate();
  const [requirement, setRequirement] = useState<RequirementDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [decomposing, setDecomposing] = useState(false);
  const [decomposeMeta, setDecomposeMeta] = useState<DecomposeResponse | null>(null);
  const [taskBusy, setTaskBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // v0.26.0 Builder 落盘（Trae 平替）：需求级 TDD 产物一键写入目录树
  const [building, setBuilding] = useState(false);
  const [builderResult, setBuilderResult] = useState<BuilderWriteResult | null>(null);

  // v0.26.0 智能下一步（Trae 平替）：确定性建议链
  const [nextSteps, setNextSteps] = useState<NextStepItem[]>([]);

  // Pipeline orchestration state
  const [gate, setGate] = useState<GateReport | null>(null);
  const [gateLoading, setGateLoading] = useState(false);
  const [pipelineBusy, setPipelineBusy] = useState<
    'auto' | 'review' | 'advance' | 'release' | 'pr' | null
  >(null);
  const [autoResult, setAutoResult] = useState<PipelineAutoFlowResponse | null>(null);
  const [prRepo, setPrRepo] = useState('');
  const [prResult, setPrResult] = useState<PipelineSubmitPRResponse | null>(null);
  const [healResult, setHealResult] = useState<TaskAutoHealResponse | null>(null);
  const [advanceResult, setAdvanceResult] = useState<AdvanceStageResponse | null>(null);
  const [relatedReviews, setRelatedReviews] = useState<ReviewSummary[]>([]);
  const [hosts, setHosts] = useState<TerminalHost[]>([]);
  const [releaseEnv, setReleaseEnv] = useState<DeploymentEnv>('dev');
  const [releaseHostId, setReleaseHostId] = useState<string>('');

  const loadExtras = useCallback(
    async (reqId: string) => {
      const [gateRes, reviewsRes, hostsRes, stepsRes] = await Promise.allSettled([
        requirementsApi.getGate(view, reqId),
        reviewsApi.list(view, { requirement_id: reqId, limit: 10 }),
        terminalsApi.listHosts(view),
        requirementsApi.nextSteps(view, reqId),
      ]);
      if (gateRes.status === 'fulfilled') {
        setGate(gateRes.value);
      } else {
        setGate(null);
      }
      if (reviewsRes.status === 'fulfilled') {
        setRelatedReviews(reviewsRes.value.items);
      } else {
        setRelatedReviews([]);
      }
      if (hostsRes.status === 'fulfilled') {
        setHosts(hostsRes.value.items);
      }
      if (stepsRes.status === 'fulfilled') {
        setNextSteps(stepsRes.value.items);
      } else {
        setNextSteps([]);
      }
    },
    [view],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await requirementsApi.get(view, requirementId);
      setRequirement(res);
      setGateLoading(true);
      await loadExtras(requirementId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载需求失败');
    } finally {
      setLoading(false);
      setGateLoading(false);
    }
  }, [view, requirementId, loadExtras]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshPipeline = useCallback(async () => {
    setGateLoading(true);
    try {
      await loadExtras(requirementId);
      const res = await requirementsApi.get(view, requirementId);
      setRequirement(res);
    } catch {
      // Gate refresh is best-effort
    } finally {
      setGateLoading(false);
    }
  }, [view, requirementId, loadExtras]);

  const handleDecompose = async () => {
    if (decomposing) return;
    setDecomposing(true);
    setError(null);
    try {
      const res = await requirementsApi.decompose(view, requirementId);
      setDecomposeMeta(res);
      setRequirement(res.requirement);
      void refreshPipeline();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'AI 拆解失败');
    } finally {
      setDecomposing(false);
    }
  };

  // v0.26.0 Builder：把本需求全部任务的 TDD 产物按真实目录树写入工作区
  const handleBuilderWrite = async () => {
    if (building) return;
    setBuilding(true);
    setError(null);
    setBuilderResult(null);
    try {
      const res = await workspaceApi.builderWrite(view, { requirement_id: requirementId });
      setBuilderResult(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Builder 落盘失败');
    } finally {
      setBuilding(false);
    }
  };

  // v0.26.0 智能下一步：点击建议跳转到对应锚点/路由
  const handleNextStep = (item: NextStepItem) => {
    switch (item.type) {
      case 'decompose':
        void handleDecompose();
        return;
      case 'fix_issues':
        navigate('/issues');
        return;
      case 'manual_review':
        navigate('/reports');
        return;
      case 'all_done':
        navigate('/requirements');
        return;
      case 'pipeline_submit_review':
      case 'pipeline_advance':
      case 'release_pr':
        document.getElementById('pipeline-section')?.scrollIntoView({ behavior: 'smooth' });
        return;
      default:
        // task_* 建议：滚动到对应任务卡
        if (item.task_id) {
          document.getElementById(`task-card-${item.task_id}`)?.scrollIntoView({ behavior: 'smooth' });
        }
    }
  };

  const runTaskAction = async (
    taskId: string,
    action: (view: string, id: string) => Promise<RequirementTask>,
    refreshRequirement = true,
  ) => {
    setTaskBusy(taskId);
    setError(null);
    try {
      await action(view, taskId);
      if (refreshRequirement) {
        await load();
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '任务操作失败');
      await refreshPipeline();
    } finally {
      setTaskBusy(null);
    }
  };

  const handleAutoHeal = async (taskId: string) => {
    if (taskBusy) return;
    setTaskBusy(taskId);
    setError(null);
    setHealResult(null);
    try {
      const res = await requirementsApi.autoHealTask(view, taskId);
      setHealResult(res);
      await refreshPipeline();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '自愈修复失败');
      await refreshPipeline();
    } finally {
      setTaskBusy(null);
    }
  };

  // v0.26.0：保存任务分配/截止日（WorkBuddy 协作语义）
  const handleAssignTask = async (taskId: string, payload: TaskUpdatePayload) => {
    if (taskBusy) return;
    setTaskBusy(taskId);
    setError(null);
    try {
      await requirementsApi.updateTask(view, taskId, payload);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '任务分配失败');
    } finally {
      setTaskBusy(null);
    }
  };

  const handlePipelineAuto = async () => {
    if (pipelineBusy) return;
    setPipelineBusy('auto');
    setError(null);
    setAutoResult(null);
    try {
      const res = await requirementsApi.runAuto(view, requirementId);
      setAutoResult(res);
      setRequirement(res.requirement);
      await refreshPipeline();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '一键流水线执行失败');
      await refreshPipeline();
    } finally {
      setPipelineBusy(null);
    }
  };

  const handleAdvance = async () => {
    if (pipelineBusy) return;
    setPipelineBusy('advance');
    setError(null);
    try {
      const res = await requirementsApi.advanceStage(view, requirementId);
      setAdvanceResult(res);
      await refreshPipeline();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '推进阶段失败');
    } finally {
      setPipelineBusy(null);
    }
  };

  const handleSubmitReview = async () => {
    if (pipelineBusy) return;
    setPipelineBusy('review');
    setError(null);
    try {
      const res = await requirementsApi.submitReview(view, requirementId);
      navigate(`/reports/${res.review_id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '提交 AI 审查失败');
    } finally {
      setPipelineBusy(null);
    }
  };

  const handleSubmitPr = async () => {
    if (pipelineBusy) return;
    const repo = prRepo.trim();
    if (!repo || !repo.includes('/')) {
      setError('请输入完整仓库全名（owner/repo，例如 octocat/demo）');
      return;
    }
    setPipelineBusy('pr');
    setError(null);
    setPrResult(null);
    try {
      const res = await requirementsApi.submitPr(view, requirementId, { repo });
      setPrResult(res);
      await refreshPipeline();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '推送 GitHub PR 失败');
    } finally {
      setPipelineBusy(null);
    }
  };

  const handleRelease = async () => {
    if (pipelineBusy) return;
    setPipelineBusy('release');
    setError(null);
    try {
      const deployment = await requirementsApi.release(view, requirementId, {
        environment: releaseEnv,
        host_id: releaseHostId || undefined,
      });
      navigate(`/deployments/${deployment.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '发布新版本失败');
    } finally {
      setPipelineBusy(null);
    }
  };

  const handleDelete = async () => {
    if (!requirement || !window.confirm('确认删除该需求及全部任务？')) return;
    try {
      await requirementsApi.delete(view, requirement.id);
      navigate('/requirements');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除需求失败');
    }
  };

  if (loading && !requirement) {
    return (
      <div className="flex items-center justify-center py-16 text-xs text-slate-400">
        <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
        加载需求...
      </div>
    );
  }

  if (!requirement) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
        {error ?? '需求不存在'}
      </div>
    );
  }

  const statusMeta = REQUIREMENT_STATUS_META[requirement.status];
  const priorityMeta = PRIORITY_META[requirement.priority] ?? PRIORITY_META.medium;
  const completedCount = requirement.tasks.filter((t) => t.status === 'completed').length;
  const hasTasks = requirement.tasks.length > 0;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => navigate('/requirements')}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>返回需求列表</span>
        </button>
        <div className="flex items-center gap-2">
          <Link
            to={`/deployments?requirementId=${requirement.id}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <Rocket className="h-3.5 w-3.5" />
            <span>去部署</span>
          </Link>
          <button
            type="button"
            onClick={() => void handleDelete()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:bg-zinc-900 dark:text-rose-400 dark:hover:bg-rose-500/10"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除需求</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* v0.26.0 智能下一步（Trae 平替）：确定性建议链 */}
      {nextSteps.length > 0 && (
        <section
          data-testid="next-steps-card"
          className="rounded-xl border border-violet-200 bg-violet-50/60 p-4 dark:border-violet-500/30 dark:bg-violet-500/10"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-violet-500 uppercase dark:text-violet-400">
            <Zap className="h-3.5 w-3.5" />
            智能下一步
          </div>
          <ul className="mt-2 space-y-2">
            {nextSteps.map((step) => (
              <li
                key={`${step.type}-${step.task_id ?? step.title}`}
                data-testid={`next-step-${step.type}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-violet-200/70 bg-white px-3 py-2 dark:border-violet-500/20 dark:bg-zinc-900"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-slate-900 dark:text-zinc-100">
                    {step.title}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                    {step.reason}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleNextStep(step)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-[11px] font-medium text-violet-700 transition-colors hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300 dark:hover:bg-violet-500/20"
                >
                  <ChevronRight className="h-3 w-3" />
                  <span>去处理</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Requirement document */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            {requirement.title}
          </h1>
          <Badge label={statusMeta.label} className={statusMeta.className} />
          <Badge label={priorityMeta.label} className={priorityMeta.className} />
          {user?.id === requirement.owner_id && (
            <Link to={`/projects?share=${requirement.id}`} className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-300">
              共享到项目
            </Link>
          )}
          <Badge
            label={requirement.language}
            className="bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700"
          />
        </div>
        <p className="mt-2 text-xs text-slate-400 dark:text-zinc-500">
          创建于 {formatDateTime(requirement.created_at)}
          {requirement.decomposed_at && ` · 拆解于 ${formatDateTime(requirement.decomposed_at)}`}
        </p>
        {user?.id === requirement.owner_id && <SharedWith key={requirement.id} id={requirement.id} />}
        <pre className="mt-3 max-h-72 overflow-auto rounded-lg bg-slate-50 p-3 text-xs leading-relaxed whitespace-pre-wrap text-slate-700 dark:bg-zinc-900 dark:text-zinc-300">
          {requirement.description || '(无需求描述)'}
        </pre>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="decompose-btn"
            disabled={decomposing}
            onClick={() => void handleDecompose()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-500 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            {decomposing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            <span>{hasTasks ? '重新 AI 拆解（覆盖现有任务）' : 'AI 拆解为任务列表（SDD）'}</span>
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>刷新</span>
          </button>
        </div>

        {decomposeMeta && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-slate-400 dark:text-zinc-500">
            <span>拆解引擎：{decomposeMeta.model}</span>
            {decomposeMeta.is_fallback && (
              <Badge
                label="确定性降级引擎"
                className="bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25"
              />
            )}
          </div>
        )}
      </section>

      {/* Pipeline orchestration: stage bar + one-click flow + release */}
      <section
        id="pipeline-section"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-50">
            <Zap className="h-4 w-4 text-amber-500" />
            流水线编排（需求 → SDD → TDD → 审查 → 门禁 → 发布）
          </h2>
          <div className="flex items-center gap-2">
            {gateLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
            <span className="rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400">
              当前阶段：{PIPELINE_STAGES.find((s) => s.key === requirement.pipeline_stage)?.label ?? requirement.pipeline_stage}
            </span>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto pb-1">
          <StageBar stage={requirement.pipeline_stage} />
        </div>

        {unconfigured && (
          <div
            data-testid="pipeline-fallback-warning"
            className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            <span>
              未配置 AI 模型：以下按钮将产出
              <strong className="font-semibold">降级占位产物</strong>
              （确定性脚手架，非真实 AI 生成）——用于体验流程，不能直接上线。
            </span>
            <button
              type="button"
              onClick={() => navigate('/models')}
              className="shrink-0 rounded-md bg-amber-600 px-2 py-0.5 font-medium text-white transition-colors hover:bg-amber-500"
            >
              去配置模型
            </button>
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="pipeline-auto-btn"
            disabled={pipelineBusy !== null}
            onClick={() => void handlePipelineAuto()}
            title="自动执行：SDD 拆解（如无任务）→ 逐任务生成测试/实现 → 沙盒真实执行测试 → 全绿后自动送审"
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:from-indigo-500 hover:to-violet-500 disabled:opacity-50"
          >
            {pipelineBusy === 'auto' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Zap className="h-3.5 w-3.5" />
            )}
            <span>一键流水线（SDD → TDD → 送审）</span>
          </button>
          <button
            type="button"
            data-testid="pipeline-submit-review-btn"
            disabled={pipelineBusy !== null || !hasTasks}
            onClick={() => void handleSubmitReview()}
            title="把全部任务的测试/实现代码组装为 diff，提交 AI 审查"
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400 dark:hover:bg-indigo-500/20"
          >
            {pipelineBusy === 'review' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ExternalLink className="h-3.5 w-3.5" />
            )}
            <span>提交 AI 审查</span>
          </button>
          <div className="inline-flex items-center gap-1.5">
            <input
              data-testid="pr-repo-input"
              value={prRepo}
              onChange={(e) => setPrRepo(e.target.value)}
              placeholder="owner/repo（GitHub 仓库全名）"
              className="w-[200px] rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:placeholder:text-zinc-500"
            />
            <button
              type="button"
              data-testid="pipeline-submit-pr-btn"
              disabled={pipelineBusy !== null || !hasTasks}
              onClick={() => void handleSubmitPr()}
              title="把 TDD 产物推送到 argus/req-* 新分支并开 PR，AI 审查结论自动回写为 PR 评论（需后端配置 GITHUB_TOKEN）"
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-zinc-900 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
            >
              {pipelineBusy === 'pr' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Github className="h-3.5 w-3.5" />
              )}
              <span>推送 GitHub PR</span>
            </button>
          </div>
          <button
            type="button"
            data-testid="pipeline-advance-btn"
            disabled={pipelineBusy !== null || requirement.pipeline_stage === 'release'}
            onClick={() => void handleAdvance()}
            title="校验当前阶段产物齐备后推进到下一阶段"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            {pipelineBusy === 'advance' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>推进阶段</span>
          </button>
        </div>

        {/* Versioned release (gate-checked) */}
        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50/60 p-3 dark:border-zinc-700 dark:bg-zinc-800/40">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <div className="mb-1 text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                发布环境
              </div>
              <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 dark:border-zinc-700 dark:bg-zinc-900">
                {(['dev', 'staging', 'prod'] as const).map((env) => (
                  <button
                    key={env}
                    type="button"
                    onClick={() => setReleaseEnv(env)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                      releaseEnv === env
                        ? 'bg-slate-900 text-white dark:bg-indigo-500'
                        : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                    }`}
                  >
                    {env === 'dev' ? 'DEV' : env === 'staging' ? 'STAGING' : 'PROD'}
                  </button>
                ))}
              </div>
            </div>
            <div className="min-w-[180px]">
              <div className="mb-1 text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                目标 SSH 主机（可选，真实执行）
              </div>
              <select
                value={releaseHostId}
                onChange={(e) => setReleaseHostId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <option value="">不绑定（模拟发布）</option>
                {hosts.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}（{h.status === 'online' ? '在线' : h.status === 'offline' ? '离线' : '未检测'}）
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              data-testid="pipeline-release-btn"
              disabled={pipelineBusy !== null || !gate?.passed}
              onClick={() => void handleRelease()}
              title={
                gate?.passed
                  ? '门禁通过后发布带版本号的新部署（v1.0、v1.1…）'
                  : '质量门禁未通过：完成任务、测试全绿、AI 审查与人工批准后开放'
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-emerald-500"
            >
              {pipelineBusy === 'release' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Rocket className="h-3.5 w-3.5" />
              )}
              <span>发布新版本</span>
            </button>
          </div>
        </div>

        {advanceResult && (
          <div
            className={[
              'mt-3 rounded-lg border px-3 py-2 text-xs',
              advanceResult.advanced
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                : 'border-amber-200 bg-amber-50/70 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300',
            ].join(' ')}
          >
            {advanceResult.advanced
              ? `已推进：${PIPELINE_STAGES.find((s) => s.key === advanceResult.previous_stage)?.label ?? ''} → ${
                  PIPELINE_STAGES.find((s) => s.key === advanceResult.stage)?.label ?? advanceResult.stage
                }`
              : advanceResult.reason || '暂不满足推进条件'}
          </div>
        )}

        {prResult && (
          <div
            data-testid="pr-result"
            className="mt-3 space-y-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2.5 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
          >
            <div className="flex flex-wrap items-center gap-2 font-medium">
              <Github className="h-3.5 w-3.5" />
              <span>
                GitHub PR 已开启：#{prResult.pr_number}（{prResult.files_committed} 个文件）
              </span>
              <Badge label={prResult.branch} className="bg-white/70 border-current/30 text-current dark:bg-white/5" />
              {prResult.pr_url && (
                <a
                  href={prResult.pr_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium underline"
                >
                  在 GitHub 查看
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
              <Link
                to={`/reports/${prResult.review_id}`}
                className="inline-flex items-center gap-1 font-medium underline"
              >
                查看审查报告（结论将自动回写 PR）
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
            <div className="text-[11px] opacity-80">
              仓库 {prResult.repo} · AI 审查完成后，结论会自动作为评论发布到该 PR。
            </div>
          </div>
        )}

        {autoResult && (
          <div className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-white p-3 text-xs dark:border-zinc-700 dark:bg-zinc-900">
            <div className="flex flex-wrap items-center gap-2 font-medium text-slate-700 dark:text-zinc-300">
              <span>一键流水线完成</span>
              {unconfigured && (
                <Badge
                  label="降级模式产物（占位脚手架，非真实 AI 生成）"
                  className="bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25"
                />
              )}
              {autoResult.decomposed && (
                <Badge
                  label="本次执行了 SDD 拆解"
                  className="bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25"
                />
              )}
              <Badge
                label={`任务 ${autoResult.tasks_completed}/${autoResult.tasks_processed} 全绿`}
                className={
                  autoResult.tasks_failed > 0
                    ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25'
                    : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25'
                }
              />
              {autoResult.review_id && (
                <Link
                  to={`/reports/${autoResult.review_id}`}
                  className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  查看送审报告
                  <ExternalLink className="h-3 w-3" />
                </Link>
              )}
            </div>
            {autoResult.notes.length > 0 && (
              <ul className="list-inside list-disc space-y-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                {autoResult.notes.map((note, index) => (
                  <li key={index}>{note}</li>
                ))}
              </ul>
            )}
            {autoResult.test_runs.length > 0 && (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
                  沙盒测试执行明细
                </div>
                <div className="space-y-1">
                  {autoResult.test_runs.map((run) => (
                    <div
                      key={run.task_id}
                      className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600 dark:text-zinc-400"
                    >
                      {run.status === 'passed' ? (
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />
                      ) : (
                        <XCircle className="h-3 w-3 shrink-0 text-rose-500" />
                      )}
                      <span className="truncate">{run.task_title}</span>
                      <Badge
                        label={run.mode === 'sandbox' ? '真实执行' : run.mode === 'static' ? '静态校验' : '降级静态校验'}
                        className={
                          run.mode === 'sandbox'
                            ? 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25'
                            : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25'
                        }
                      />
                      {typeof run.coverage_percent === 'number' && (
                        <Badge
                          label={`行覆盖率 ${Math.round(run.coverage_percent)}%`}
                          className={
                            run.coverage_percent >= 60
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25'
                              : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25'
                          }
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {healResult && (
          <div
            data-testid="auto-heal-result"
            className={[
              'mt-3 space-y-2 rounded-lg border px-3 py-2.5 text-xs',
              healResult.healed
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                : 'border-rose-200 bg-rose-50/70 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300',
            ].join(' ')}
          >
            <div className="flex flex-wrap items-center gap-2 font-medium">
              <HeartPulse className="h-3.5 w-3.5" />
              <span>{healResult.healed ? '自愈成功：测试已转绿' : '自愈未成功'}</span>
              {typeof healResult.coverage_percent === 'number' && (
                <Badge
                  label={`行覆盖率 ${Math.round(healResult.coverage_percent)}%`}
                  className="bg-white/70 text-current border-current/30 dark:bg-white/5"
                />
              )}
              {healResult.resubmitted && healResult.review_id && (
                <Link
                  to={`/reports/${healResult.review_id}`}
                  className="inline-flex items-center gap-1 font-medium underline"
                >
                  查看重送审报告
                  <ExternalLink className="h-3 w-3" />
                </Link>
              )}
            </div>
            {healResult.notes.length > 0 && (
              <ul className="list-inside list-disc space-y-0.5 text-[11px] opacity-80">
                {healResult.notes.map((note, index) => (
                  <li key={index}>{note}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {/* End-to-end Requirement Traceability Timeline */}
      <TraceabilityTimeline requirementId={requirement.id} />

      {/* Release gate & linked reviews */}
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-50">
            <ShieldCheck className="h-4 w-4 text-emerald-500" />
            发布质量门禁
          </h2>
          <GatePanel gate={gate} />
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-50">
            <ExternalLink className="h-4 w-4 text-indigo-500" />
            关联审查记录
          </h2>
          {relatedReviews.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-400 dark:text-zinc-500">
              暂无关联审查 —— 提交 AI 审查后此处展示结论与人工复核状态
            </p>
          ) : (
            <ul className="space-y-2">
              {relatedReviews.map((review) => (
                <li key={review.id}>
                  <Link
                    to={`/reports/${review.id}`}
                    className="block rounded-lg border border-slate-100 p-2.5 transition-colors hover:border-indigo-200 hover:bg-indigo-50/40 dark:border-zinc-800 dark:hover:border-indigo-500/30 dark:hover:bg-indigo-500/5"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-xs font-medium text-slate-800 dark:text-zinc-200">
                        {review.title}
                      </span>
                      <Badge
                        label={review.source === 'pipeline' ? '流水线送审' : review.source === 'github_webhook' ? 'GitHub PR' : '手动提交'}
                        className="bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700"
                      />
                      {review.verdict && (
                        <Badge
                          label={review.verdict}
                          className={
                            review.verdict === 'approve'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25'
                              : review.verdict === 'request_changes'
                                ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25'
                                : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25'
                          }
                        />
                      )}
                      {review.manual_review_status === 'approved' && (
                        <Badge
                          label="人工已批准"
                          className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25"
                        />
                      )}
                      {review.manual_review_status === 'rejected' && (
                        <Badge
                          label="人工已驳回"
                          className="bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25"
                        />
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 text-[11px] text-slate-400 dark:text-zinc-500">
                      <span>状态：{review.status}</span>
                      {typeof review.score === 'number' && <span>评分：{review.score}</span>}
                      {typeof review.issues_count === 'number' && <span>问题：{review.issues_count}</span>}
                      <span>{formatRelativeTime(review.created_at)}</span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Tasks */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-50">
            <ClipboardList className="h-4 w-4 text-indigo-500" />
            任务列表（TDD 生命周期）
          </h2>
          <div className="flex items-center gap-2">
            {hasTasks && (
              <button
                type="button"
                disabled={building}
                onClick={() => void handleBuilderWrite()}
                title="Builder（Trae 平替）：把本需求全部任务的测试/实现产物一键写入工作区真实目录树（{需求}/src 与 {需求}/tests），重复执行原地更新"
                data-testid="builder-write-btn"
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400 dark:hover:bg-indigo-500/20"
              >
                {building ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FolderDown className="h-3.5 w-3.5" />
                )}
                <span>Builder 一键落盘</span>
              </button>
            )}
            <span className="text-xs text-slate-400 dark:text-zinc-500">
              {hasTasks ? `${completedCount}/${requirement.tasks.length} 完成` : '尚未拆解'}
            </span>
          </div>
        </div>
        {builderResult && (
          <div
            data-testid="builder-write-result"
            className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              Builder 已写入 {builderResult.written} 个文件到真实目录树
              {builderResult.skipped > 0 && `（${builderResult.skipped} 个未产出槽位已跳过）`}
            </span>
            <Link
              to="/workspace"
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 font-medium transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-zinc-900 dark:hover:bg-emerald-500/10"
            >
              <ExternalLink className="h-3 w-3" />
              前往工作区查看
            </Link>
          </div>
        )}
        {hasTasks && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 dark:border-zinc-800 dark:bg-zinc-800/40">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
              <Workflow className="h-3.5 w-3.5" />
              任务依赖图（状态 · 测试 · 覆盖率）
            </div>
            <TaskDag tasks={requirement.tasks} />
          </div>
        )}
        {hasTasks ? (
          requirement.tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              busy={taskBusy}
              onGenerateTests={(id) =>
                void runTaskAction(id, (v, taskId) => requirementsApi.generateTaskTests(v as 'user' | 'admin', taskId))
              }
              onGenerateCode={(id) =>
                void runTaskAction(id, (v, taskId) => requirementsApi.generateTaskCode(v as 'user' | 'admin', taskId))
              }
              onRunTests={(id) =>
                void runTaskAction(id, (v, taskId) => requirementsApi.runTaskTests(v as 'user' | 'admin', taskId))
              }
              onAutoHeal={(id) => void handleAutoHeal(id)}
              onAssign={(id, payload) => void handleAssignTask(id, payload)}
            />
          ))
        ) : (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-200 py-10 text-xs text-slate-400 dark:border-zinc-700 dark:text-zinc-500">
            <Sparkles className="h-5 w-5" />
            <span>点击上方「AI 拆解」把需求文档拆解为带验收标准的任务列表</span>
          </div>
        )}
      </section>
    </div>
  );
};

// ---------------------------------------------------------------------------
// List view
// ---------------------------------------------------------------------------

interface CreateFormState {
  title: string;
  description: string;
  priority: RequirementPriority;
  language: string;
}

const RequirementsListView: React.FC = () => {
  const { view } = useView();
  const [items, setItems] = useState<RequirementSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<CreateFormState>({
    title: '',
    description: '',
    priority: 'medium',
    language: 'python',
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await requirementsApi.list(view);
      setItems(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载需求列表失败');
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async () => {
    if (!form.title.trim()) {
      setError('需求标题不能为空');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      await requirementsApi.create(view, {
        title: form.title.trim(),
        description: form.description,
        priority: form.priority,
        language: form.language.trim() || 'python',
      });
      setForm({ title: '', description: '', priority: 'medium', language: 'python' });
      setShowCreate(false);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建需求失败');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            需求工厂
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            SDD 需求文档 → AI 拆解任务 → TDD 红绿灯 → 部署管道，覆盖研发全流程
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>刷新</span>
          </button>
          <button
            type="button"
            data-testid="create-requirement-btn"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建需求</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {showCreate && (
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">新建需求文档</h2>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
              需求标题 <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              value={form.title}
              onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
              maxLength={255}
              placeholder="例如：用户注册模块"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
              需求描述（支持编号条目，AI 会逐条拆解）
            </label>
            <textarea
              value={form.description}
              onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
              rows={6}
              maxLength={20000}
              placeholder={'1. 用户可用邮箱和密码注册\n2. 密码强度校验\n3. 重复邮箱拒绝注册'}
              className="w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
                优先级
              </label>
              <select
                value={form.priority}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, priority: e.target.value as RequirementPriority }))
                }
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <option value="high">高</option>
                <option value="medium">中</option>
                <option value="low">低</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
                实现语言
              </label>
              <select
                value={form.language}
                onChange={(e) => setForm((prev) => ({ ...prev, language: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <option value="python">Python</option>
                <option value="typescript">TypeScript</option>
                <option value="javascript">JavaScript</option>
                <option value="go">Go</option>
                <option value="java">Java</option>
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              取消
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => void handleCreate()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>创建需求</span>
            </button>
          </div>
        </section>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-16 text-xs text-slate-400">
          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          加载需求列表...
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-200 py-14 text-xs text-slate-400 dark:border-zinc-700 dark:text-zinc-500">
          <ClipboardList className="h-6 w-6" />
          <span>还没有需求文档，点击「新建需求」开始 SDD 流程</span>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => {
            const statusMeta = REQUIREMENT_STATUS_META[item.status];
            const priorityMeta = PRIORITY_META[item.priority] ?? PRIORITY_META.medium;
            return (
              <Link
                key={item.id}
                to={`/requirements/${item.id}`}
                data-testid={`requirement-card-${item.id}`}
                className="group rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-all hover:border-indigo-300 hover:shadow-md dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none dark:hover:border-indigo-500/40"
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 className="line-clamp-2 text-sm font-semibold text-slate-900 group-hover:text-indigo-600 dark:text-zinc-50 dark:group-hover:text-indigo-400">
                    {item.title}
                  </h3>
                  <Badge label={statusMeta.label} className={statusMeta.className} />
                </div>
                <p className="mt-2 line-clamp-3 text-xs text-slate-500 dark:text-zinc-400">
                  {item.description || '(无描述)'}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <Badge label={priorityMeta.label} className={priorityMeta.className} />
                  <Badge
                    label={item.language}
                    className="bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700"
                  />
                  <Badge
                    label={PIPELINE_STAGES.find((s) => s.key === item.pipeline_stage)?.label ?? item.pipeline_stage}
                    className={
                      item.pipeline_stage === 'release'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25'
                        : 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25'
                    }
                  />
                </div>
                <div className="mt-3 flex items-center justify-between text-[11px] text-slate-400 dark:text-zinc-500">
                  <span>
                    任务 {item.task_count > 0 ? `${item.completed_task_count}/${item.task_count}` : '未拆解'}
                    {item.failed_task_count > 0 && (
                      <span className="ml-1 text-rose-500">· 失败 {item.failed_task_count}</span>
                    )}
                  </span>
                  <span>{formatRelativeTime(item.updated_at)}</span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const RequirementsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  return id ? <RequirementDetailView requirementId={id} /> : <RequirementsListView />;
};
