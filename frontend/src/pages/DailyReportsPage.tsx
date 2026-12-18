import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  Download,
  Loader2,
  Newspaper,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { useView } from '../contexts/ViewContext';
import { ApiError, reportsApi } from '../lib/api';
import { formatRelativeTime } from '../lib/utils';
import { ReportItem } from '../types';

// 12 项活动统计指标（与后端 report_service.collect_activity 对齐）
const STATS_META: { key: string; label: string }[] = [
  { key: 'requirements_created', label: '新建需求' },
  { key: 'requirements_decomposed', label: '需求分解' },
  { key: 'tasks_touched', label: '任务触达' },
  { key: 'tasks_done', label: '任务完成' },
  { key: 'reviews_completed', label: '完成审查' },
  { key: 'issues_opened', label: '新增问题' },
  { key: 'issues_resolved', label: '问题解决' },
  { key: 'chat_messages', label: '对话消息' },
  { key: 'llm_calls', label: 'LLM 调用' },
  { key: 'llm_tokens', label: 'Token 消耗' },
  { key: 'llm_cost_usd', label: 'LLM 花费' },
  { key: 'llm_fallback_calls', label: '降级调用' },
];

function formatStatValue(key: string, value: number): string {
  if (key === 'llm_cost_usd') {
    return `$${value.toFixed(4)}`;
  }
  return value.toLocaleString();
}

const PERIOD_LABEL: Record<string, string> = {
  daily: '日报',
  weekly: '周报',
};

function periodBadge(period: string): string {
  return period === 'weekly'
    ? 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/10 dark:text-violet-400 dark:border-violet-500/25'
    : 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25';
}

export const DailyReportsPage: React.FC = () => {
  const { view } = useView();

  const [period, setPeriod] = useState<'daily' | 'weekly'>('daily');
  const [items, setItems] = useState<ReportItem[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<ReportItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await reportsApi.list(view, period);
      setItems(res.items);
      setTotal(res.total);
      setSelected((prev) => {
        if (prev && res.items.some((item) => item.id === prev.id)) return prev;
        return res.items[0] ?? null;
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载报告列表失败');
    } finally {
      setLoading(false);
    }
  }, [view, period]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleGenerate = async () => {
    if (generating) return;
    setGenerating(true);
    setError(null);
    try {
      const report = await reportsApi.generate(view, { period });
      setSelected(report);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '生成报告失败');
    } finally {
      setGenerating(false);
    }
  };

  // v0.26.0 导出：报告正文下载为 Markdown 文件
  const handleExport = (report: ReportItem) => {
    const filename = `argus-${report.period}-report-${report.report_date}.md`;
    const blob = new Blob([report.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const statEntries = useMemo(() => {
    if (!selected) return [];
    return STATS_META.map((meta) => ({
      ...meta,
      value: Number(selected.stats?.[meta.key] ?? 0),
    }));
  }, [selected]);

  return (
    <div className="space-y-5" data-testid="daily-reports-page">
      {/* Page header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-zinc-50">
            <Newspaper className="h-5 w-5 text-sky-500" />
            AI 日报 / 周报
            <span className="rounded-md border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-600 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-400">
              v0.26.0
            </span>
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            LLM 汇总当天/本周的全部研发活动（需求、任务、审查、问题、对话与 LLM 用量），
            生成结构化报告，支持重新生成与导出 Markdown
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-900">
            {(['daily', 'weekly'] as const).map((p) => (
              <button
                key={p}
                type="button"
                data-testid={`daily-reports-period-${p}`}
                onClick={() => setPeriod(p)}
                className={
                  period === p
                    ? 'rounded-md bg-slate-100 px-3 py-1.5 text-slate-900 dark:bg-zinc-800 dark:text-zinc-50'
                    : 'rounded-md px-3 py-1.5 text-slate-500 transition-colors hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200'
                }
              >
                {PERIOD_LABEL[p]}
              </button>
            ))}
          </div>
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
          <button
            type="button"
            data-testid="daily-reports-generate"
            disabled={generating}
            onClick={() => void handleGenerate()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-700 transition-colors hover:bg-sky-100 disabled:opacity-50 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-400 dark:hover:bg-sky-500/20"
          >
            {generating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            <span>
              {generating
                ? '生成中...'
                : items.length > 0
                  ? '重新生成（覆盖今日）'
                  : `生成${PERIOD_LABEL[period]}`}
            </span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center py-16 text-xs text-slate-400">
          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          加载报告列表...
        </div>
      ) : items.length === 0 && !selected ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-200 py-10 text-xs text-slate-400 dark:border-zinc-700 dark:text-zinc-500">
          <Newspaper className="h-5 w-5" />
          <span>
            还没有{PERIOD_LABEL[period]}——点击右上角「生成{PERIOD_LABEL[period]}」，让 AI
            汇总你的当日活动
          </span>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
          {/* History list */}
          <div className="space-y-2">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={`daily-reports-item-${item.id}`}
                onClick={() => setSelected(item)}
                className={`w-full rounded-xl border p-3 text-left shadow-sm transition-colors dark:shadow-none ${
                  selected?.id === item.id
                    ? 'border-sky-300 bg-sky-50/60 dark:border-sky-500/40 dark:bg-sky-500/10'
                    : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-zinc-800 dark:bg-[#18181b] dark:hover:bg-zinc-800/60'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${periodBadge(item.period)}`}
                  >
                    {PERIOD_LABEL[item.period] ?? item.period}
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-900 dark:text-zinc-50">
                    <CalendarDays className="h-3 w-3 text-slate-400" />
                    {item.report_date}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400 dark:text-zinc-500">
                  <span className="max-w-40 truncate">
                    {item.is_fallback ? '统计降级报告' : item.model_used || 'AI 生成'}
                  </span>
                  <span>{formatRelativeTime(item.updated_at)}</span>
                </div>
              </button>
            ))}
            {total > items.length && (
              <p className="text-center text-[11px] text-slate-400 dark:text-zinc-500">
                共 {total} 份（当前展示 {items.length} 份）
              </p>
            )}
          </div>

          {/* Report detail */}
          {selected && (
            <div
              className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
              data-testid="daily-reports-detail"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-zinc-800">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${periodBadge(selected.period)}`}
                  >
                    {PERIOD_LABEL[selected.period] ?? selected.period}
                  </span>
                  <span className="inline-flex items-center gap-1 text-sm font-semibold text-slate-900 dark:text-zinc-50">
                    <CalendarDays className="h-4 w-4 text-slate-400" />
                    {selected.report_date}
                  </span>
                  {selected.is_fallback && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-400">
                      <AlertTriangle className="h-3 w-3" />
                      统计降级（未配置模型 Key）
                    </span>
                  )}
                  {!selected.is_fallback && selected.model_used && (
                    <span className="max-w-52 truncate rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
                      {selected.model_used}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="daily-reports-export"
                  onClick={() => handleExport(selected)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>导出 Markdown</span>
                </button>
              </div>

              {/* Stats cards */}
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                {statEntries.map((entry) => (
                  <div
                    key={entry.key}
                    className="rounded-lg border border-slate-100 bg-slate-50/60 p-2 dark:border-zinc-800 dark:bg-zinc-900/60"
                    title={entry.key}
                  >
                    <p className="truncate text-[10px] text-slate-400 dark:text-zinc-500">
                      {entry.label}
                    </p>
                    <p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-900 dark:text-zinc-100">
                      {formatStatValue(entry.key, entry.value)}
                    </p>
                  </div>
                ))}
              </div>

              {/* Report content */}
              <div
                className="whitespace-pre-wrap rounded-lg border border-slate-100 bg-slate-50/40 p-4 text-xs leading-relaxed text-slate-700 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-300"
                data-testid="daily-reports-content"
              >
                {selected.content}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
