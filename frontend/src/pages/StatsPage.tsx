import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Gauge, RefreshCw } from 'lucide-react';
import { useView } from '../contexts/ViewContext';
import { ApiError, statsApi } from '../lib/api';
import {
  getCategoryMeta,
  getSeverityMeta,
  normalizeDistribution,
  toNumber,
} from '../lib/utils';
import { StatsData, UsageDashboardData } from '../types';

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'] as const;
const CATEGORY_ORDER = [
  'security',
  'bug',
  'performance',
  'maintainability',
  'style',
] as const;

export const StatsPage: React.FC = () => {
  const { view } = useView();
  const [stats, setStats] = useState<StatsData | null>(null);
  const [usage, setUsage] = useState<UsageDashboardData | null>(null);
  const [usageDays, setUsageDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [statsRes, usageRes] = await Promise.all([
        statsApi.get(view),
        statsApi.usage(view, usageDays),
      ]);
      setStats(statsRes);
      setUsage(usageRes);
      setUsageError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载统计数据失败');
    } finally {
      setLoading(false);
    }
  }, [view, usageDays]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const severityMap = useMemo(
    () => normalizeDistribution(stats?.severity_distribution),
    [stats?.severity_distribution],
  );
  const categoryMap = useMemo(
    () => normalizeDistribution(stats?.category_distribution),
    [stats?.category_distribution],
  );

  const totalSeverityIssues = useMemo(
    () => Object.values(severityMap).reduce((sum, n) => sum + n, 0),
    [severityMap],
  );
  const totalCategoryIssues = useMemo(
    () => Object.values(categoryMap).reduce((sum, n) => sum + n, 0),
    [categoryMap],
  );

  const quotaPercent = useMemo(() => {
    if (!usage || usage.quota === null || usage.quota <= 0) return null;
    return Math.min(100, Math.round((usage.quota_used / usage.quota) * 100));
  }, [usage]);
  const quotaOver = usage?.quota !== null && (usage?.quota_remaining ?? 1) < 0;
  const maxDayTokens = useMemo(
    () => usage?.by_day.reduce((m, d) => Math.max(m, d.total_tokens), 0) ?? 0,
    [usage],
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            数据统计
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            汇总当前视角下的累计代码审查规模、问题分布、Token 消耗与成本耗时指标
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadStats()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>刷新统计</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* 6 KPI Cards */}
      <section
        data-testid="stats-kpi-grid"
        className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6"
      >
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="text-xs text-slate-500 dark:text-zinc-400">累计审查数</div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-50">
            {loading && !stats ? '--' : toNumber(stats?.total_reviews, 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-zinc-500">
            完成 {toNumber(stats?.completed_reviews, 0)} · 失败{' '}
            {toNumber(stats?.failed_reviews, 0)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="text-xs text-slate-500 dark:text-zinc-400">平均质量分</div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400">
            {stats &&
            toNumber(stats.completed_reviews, 0) > 0 &&
            stats.average_score !== null &&
            stats.average_score !== undefined
              ? toNumber(stats.average_score, 0).toFixed(1)
              : '--'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-zinc-500">满分 100</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="text-xs text-slate-500 dark:text-zinc-400">累计问题数</div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-50">
            {loading && !stats ? '--' : toNumber(stats?.total_issues, 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-zinc-500">
            未处理 {toNumber(stats?.open_issues, 0)} · 已处理{' '}
            {toNumber(stats?.resolved_issues, 0)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="text-xs text-slate-500 dark:text-zinc-400">累计 Token</div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-50">
            {loading && !stats ? '--' : toNumber(stats?.total_tokens, 0).toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-zinc-500">LLM 审查与提示词</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="text-xs text-slate-500 dark:text-zinc-400">估算总费用</div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
            ${toNumber(stats?.total_cost_usd, 0).toFixed(4)}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-zinc-500">USD 计价估算</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="text-xs text-slate-500 dark:text-zinc-400">平均耗时</div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-50">
            {loading && !stats
              ? '--'
              : `${Math.round(toNumber(stats?.average_duration_ms, 0))} ms`}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-zinc-500">端到端审查周期</div>
        </div>
      </section>

      {/* v0.25.0 Usage + Quota Dashboard */}
      <section
        data-testid="stats-usage-panel"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-zinc-50">
            <Gauge className="h-4 w-4 text-violet-500" />
            {view === 'admin' ? '平台 Token 用量看板' : '本月 Token 用量与配额'}
          </h2>
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 p-0.5 dark:border-zinc-700">
            {[7, 30, 90].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setUsageDays(d)}
                data-testid={`stats-usage-days-${d}`}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                  usageDays === d
                    ? 'bg-violet-600 text-white'
                    : 'text-slate-500 hover:bg-slate-50 dark:text-zinc-400 dark:hover:bg-zinc-800'
                }`}
              >
                {d} 天
              </button>
            ))}
          </div>
        </div>

        {usageError && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            {usageError}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-lg border border-slate-200 p-4 dark:border-zinc-800">
            <div className="text-xs text-slate-500 dark:text-zinc-400">本月 Token 消耗</div>
            <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-violet-600 dark:text-violet-400">
              {loading && !usage ? '--' : toNumber(usage?.month_tokens, 0).toLocaleString()}
            </div>
            {usage && usage.quota !== null ? (
              <>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      quotaOver ? 'bg-rose-500' : 'bg-violet-500'
                    }`}
                    style={{ width: `${quotaPercent ?? 0}%` }}
                  />
                </div>
                <div
                  className={`mt-1.5 text-[11px] ${
                    quotaOver
                      ? 'font-medium text-rose-600 dark:text-rose-400'
                      : 'text-slate-400 dark:text-zinc-500'
                  }`}
                  data-testid="stats-usage-quota-line"
                >
                  {quotaOver
                    ? `已超限 ${Math.abs(toNumber(usage.quota_remaining, 0)).toLocaleString()} · 配额 ${usage.quota.toLocaleString()}`
                    : `剩余 ${toNumber(usage.quota_remaining, 0).toLocaleString()} / 配额 ${usage.quota.toLocaleString()}`}
                </div>
              </>
            ) : (
              <div className="mt-1.5 text-[11px] text-slate-400 dark:text-zinc-500">
                {view === 'admin' ? '管理员视图：平台聚合，无单账户配额' : '未设置月度配额（不限量）'}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 p-4 dark:border-zinc-800">
            <div className="text-xs text-slate-500 dark:text-zinc-400">本月估算费用</div>
            <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
              ${toNumber(usage?.month_cost_usd, 0).toFixed(4)}
            </div>
            <div className="mt-1.5 text-[11px] text-slate-400 dark:text-zinc-500">
              窗口 {usageDays} 天：${toNumber(usage?.window_cost_usd, 0).toFixed(4)}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 p-4 dark:border-zinc-800">
            <div className="text-xs text-slate-500 dark:text-zinc-400">本月调用次数</div>
            <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-50">
              {loading && !usage ? '--' : toNumber(usage?.month_calls, 0).toLocaleString()}
            </div>
            <div className="mt-1.5 text-[11px] text-slate-400 dark:text-zinc-500">
              窗口 {toNumber(usage?.window_calls, 0).toLocaleString()} 次
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 p-4 dark:border-zinc-800">
            <div className="text-xs text-slate-500 dark:text-zinc-400">近 {usageDays} 天 Token</div>
            <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-50">
              {loading && !usage ? '--' : toNumber(usage?.window_tokens, 0).toLocaleString()}
            </div>
            <div className="mt-1.5 text-[11px] text-slate-400 dark:text-zinc-500">
              {usage?.by_model.length ?? 0} 个模型参与
            </div>
          </div>
        </div>

        {/* by model + by operation / by day */}
        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div data-testid="stats-usage-by-model">
            <h3 className="mb-2.5 text-xs font-semibold text-slate-700 dark:text-zinc-300">
              按模型分布（近 {usageDays} 天）
            </h3>
            <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-zinc-800">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-400 dark:border-zinc-800 dark:text-zinc-500">
                    <th className="px-3 py-2 font-medium">模型</th>
                    <th className="px-3 py-2 text-right font-medium">调用</th>
                    <th className="px-3 py-2 text-right font-medium">Token</th>
                    <th className="px-3 py-2 text-right font-medium">成本</th>
                    <th className="px-3 py-2 text-right font-medium">降级</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/70">
                  {(usage?.by_model ?? []).map((m) => (
                    <tr key={m.model}>
                      <td className="max-w-44 truncate px-3 py-2 font-mono text-slate-700 dark:text-zinc-300">
                        {m.model}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                        {m.calls.toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                        {m.total_tokens.toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                        ${toNumber(m.total_cost_usd, 0).toFixed(4)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-400 dark:text-zinc-500">
                        {m.fallback_calls > 0 ? m.fallback_calls : '-'}
                      </td>
                    </tr>
                  ))}
                  {usage && usage.by_model.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-6 text-center text-slate-400 dark:text-zinc-500">
                        窗口内暂无调用记录
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-5" data-testid="stats-usage-by-operation">
            <div>
              <h3 className="mb-2.5 text-xs font-semibold text-slate-700 dark:text-zinc-300">
                按操作类型（近 {usageDays} 天）
              </h3>
              <div className="space-y-2">
                {(usage?.by_operation ?? []).slice(0, 8).map((op) => {
                  const maxOp = usage?.by_operation[0]?.total_tokens || 1;
                  const pct = Math.max(3, Math.round((op.total_tokens / maxOp) * 100));
                  return (
                    <div key={op.operation} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-mono text-slate-600 dark:text-zinc-400">
                          {op.operation}
                        </span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-zinc-500">
                          {op.total_tokens.toLocaleString()} · {op.calls} 次
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
                        <div
                          className="h-full rounded-full bg-indigo-400 dark:bg-indigo-500"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
                {usage && usage.by_operation.length === 0 && (
                  <p className="py-4 text-center text-xs text-slate-400 dark:text-zinc-500">
                    窗口内暂无调用记录
                  </p>
                )}
              </div>
            </div>

            <div data-testid="stats-usage-by-day">
              <h3 className="mb-2.5 text-xs font-semibold text-slate-700 dark:text-zinc-300">
                每日 Token（近 {usageDays} 天）
              </h3>
              <div className="flex h-24 items-end gap-1">
                {(usage?.by_day ?? []).slice(-30).map((d) => {
                  const pct =
                    maxDayTokens > 0 ? Math.max(4, (d.total_tokens / maxDayTokens) * 100) : 4;
                  return (
                    <div
                      key={d.date}
                      title={`${d.date}：${d.total_tokens.toLocaleString()} tokens / ${d.calls} 次`}
                      className="flex-1 rounded-t bg-violet-300 transition-all hover:bg-violet-500 dark:bg-violet-500/60 dark:hover:bg-violet-400"
                      style={{ height: `${pct}%` }}
                    />
                  );
                })}
                {usage && usage.by_day.length === 0 && (
                  <p className="w-full self-center text-center text-xs text-slate-400 dark:text-zinc-500">
                    窗口内暂无调用记录
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Distribution Charts */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Severity Distribution */}
        <section
          data-testid="stats-severity-chart"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
        >
          <h2 className="mb-4 text-sm font-semibold text-slate-900 dark:text-zinc-50">
            严重级别分布
          </h2>
          <div className="space-y-3.5">
            {SEVERITY_ORDER.map((key) => {
              const count = severityMap[key] ?? 0;
              const pct =
                totalSeverityIssues > 0 ? Math.round((count / totalSeverityIssues) * 100) : 0;
              const meta = getSeverityMeta(key);
              return (
                <div key={key} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700 dark:text-zinc-300">
                      {meta.label}
                    </span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                      {count} ({pct}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${meta.barColor}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Category Distribution */}
        <section
          data-testid="stats-category-chart"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
        >
          <h2 className="mb-4 text-sm font-semibold text-slate-900 dark:text-zinc-50">
            问题分类分布
          </h2>
          <div className="space-y-3.5">
            {CATEGORY_ORDER.map((key) => {
              const count = categoryMap[key] ?? 0;
              const pct =
                totalCategoryIssues > 0 ? Math.round((count / totalCategoryIssues) * 100) : 0;
              const meta = getCategoryMeta(key);
              return (
                <div key={key} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700 dark:text-zinc-300">
                      {meta.label}
                    </span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                      {count} ({pct}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${meta.barColor}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
