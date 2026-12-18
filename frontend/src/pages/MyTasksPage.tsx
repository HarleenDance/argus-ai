import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  User,
} from 'lucide-react';
import { useView } from '../contexts/ViewContext';
import { ApiError, requirementsApi } from '../lib/api';
import { formatRelativeTime } from '../lib/utils';
import { MyTaskItem, TaskStatus } from '../types';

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

function StatusBadge({ status }: { status: string }) {
  const meta = TASK_STATUS_META[status] ?? {
    label: status,
    className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
  };
  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}

export const MyTasksPage: React.FC = () => {
  const { view } = useView();

  const [items, setItems] = useState<MyTaskItem[]>([]);
  const [total, setTotal] = useState(0);
  const [includeDone, setIncludeDone] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await requirementsApi.myTasks(view, includeDone || undefined);
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载我的待办失败');
    } finally {
      setLoading(false);
    }
  }, [view, includeDone]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSetStatus = async (task: MyTaskItem, next: TaskStatus) => {
    if (busyTaskId) return;
    setBusyTaskId(task.id);
    setError(null);
    try {
      await requirementsApi.updateTask(view, task.id, { status: next });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '更新任务状态失败');
    } finally {
      setBusyTaskId(null);
    }
  };

  return (
    <div className="space-y-5" data-testid="my-tasks-page">
      {/* Page header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-zinc-50">
            <ClipboardList className="h-5 w-5 text-indigo-500" />
            我的待办
            <span className="rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400">
              v0.26.0
            </span>
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            查看分配给你的任务，进入交付验收提交凭证。标记完成只更新任务状态。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="my-tasks-include-done-toggle"
            onClick={() => setIncludeDone((prev) => !prev)}
            className={
              includeDone
                ? 'inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400 dark:hover:bg-indigo-500/20'
                : 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800'
            }
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>{includeDone ? '含已完成' : '仅未完成'}</span>
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>刷新</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Task list */}
      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center py-16 text-xs text-slate-400">
          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          加载我的待办...
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-200 py-10 text-xs text-slate-400 dark:border-zinc-700 dark:text-zinc-500">
          <CheckCircle2 className="h-5 w-5" />
          <span>
            {includeDone
              ? '暂无分配给你的任务'
              : '没有待处理的任务——可切换「含已完成」查看历史'}
          </span>
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((task) => {
            const priorityMeta = PRIORITY_META[task.priority] ?? PRIORITY_META.medium;
            const isDone = task.status === 'completed';
            const isBusy = busyTaskId === task.id;
            return (
              <div
                key={task.id}
                data-testid={`my-task-item-${task.id}`}
                className={`rounded-xl border bg-white p-4 shadow-sm dark:shadow-none ${
                  task.is_overdue
                    ? 'border-rose-300 dark:border-rose-500/40 dark:bg-[#18181b]'
                    : 'border-slate-200 dark:border-zinc-800 dark:bg-[#18181b]'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={task.status} />
                  <span className="text-sm font-medium text-slate-900 dark:text-zinc-50">
                    {task.title}
                  </span>
                  <span
                    className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${priorityMeta.className}`}
                  >
                    {priorityMeta.label}
                  </span>
                  {task.due_date && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                        task.is_overdue
                          ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25'
                          : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700'
                      }`}
                    >
                      <CalendarDays className="h-3 w-3" />
                      {task.is_overdue ? `逾期（截止 ${task.due_date}）` : `截止 ${task.due_date}`}
                    </span>
                  )}
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400 dark:text-zinc-500">
                    <span className="inline-flex items-center gap-1">
                      <ClipboardList className="h-3 w-3" />
                      <Link
                        to={`/handoffs/${task.id}`}
                        className="max-w-56 truncate text-indigo-600 hover:underline dark:text-indigo-400"
                        title={task.requirement_title}
                      >
                        {task.requirement_title}
                      </Link>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <User className="h-3 w-3" />
                      由 {task.owner_username} 分配
                    </span>
                    <span>更新于 {formatRelativeTime(task.updated_at)}</span>
                  </div>

                  <div className="flex items-center gap-2">
                    {isDone ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSetStatus(task, 'pending')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>重新打开</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`my-task-complete-${task.id}`}
                        onClick={() => void handleSetStatus(task, 'completed')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/20"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        <span>标记完成</span>
                      </button>
                    )}
                    <Link
                      to={`/handoffs/${task.id}`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400 dark:hover:bg-indigo-500/20"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>交付验收</span>
                    </Link>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {items.length > 0 && (
        <p className="text-center text-[11px] text-slate-400 dark:text-zinc-500">
          共 {total} 条{total === items.length ? '' : `（当前展示 ${items.length} 条）`}
        </p>
      )}
    </div>
  );
};
