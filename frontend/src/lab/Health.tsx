import { tr } from '../lab/locale';
import { useEffect, useState } from 'react';
import { request } from '../lib/api';
import { Scope, btn, soft, card, row, useRun } from './ui';
type Stats = Record<'reviews' | 'cost' | 'tokens' | 'issues' | 'open' | 'verified', number>;
type HealthData = {
  series: (Stats & { day: string })[];
  totals: Partial<Stats>;
  repetitions: number;
  fix_rate: number | null;
  applied: number;
  feedback: number;
  fallback: number;
  cases: number;
  miss_rate: number | null;
  false_alarm: number | null;
};
const pct = (n: number | null) => (n === null ? '—' : (n * 100).toFixed(1) + '%');
export function Health({ ctx }: { ctx: Scope }) {
  const [days, span] = useState(30),
    [data, set] = useState<HealthData>(),
    [key, metric] = useState<keyof Stats>('issues');
  const { run, notice, busy } = useRun();
  useEffect(() => {
    if (ctx.repo)
      void run(async () => {
        set(undefined);
        set(await request('/api/lab/health?repo=' + encodeURIComponent(ctx.repo) + '&days=' + days));
      });
  }, [days, ctx.repo]);
  const t = data?.totals || {},
    max = Math.max(0.000001, ...(data?.series.map((s) => s[key]) || []));
  return (
    <div className={card}>
      <div className={row}>
        <strong>{tr('我的仓库 · 审查与测试趋势', 'My repository · Review and test trends')}</strong>
        {[7, 30, 90].map((n) => (
          <button key={n} disabled={busy} className={n === days ? btn : soft} onClick={() => span(n)}>
            {n} {tr('天', ' days')}
          </button>
        ))}
      </div>
      {notice}
      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Object.entries({
              reviews: tr('完成审查', 'Reviews'),
              issues: tr('发现总数', 'Findings'),
              open: tr('目前待处理', 'Still open'),
              verified: tr('验证修复', 'Verified fixes'),
              tokens: tr('总 token', 'Total tokens'),
              cost: tr('估算美元', 'Estimated USD'),
            }).map(([k, label]) => (
              <button
                key={k}
                className={card + ' text-left ' + (key === k ? 'bg-indigo-50 dark:bg-indigo-950' : '')}
                onClick={() => metric(k as keyof Stats)}
              >
                {label}
                <b className="block text-xl">
                  {k === 'cost' ? (t.cost || 0).toFixed(5) : t[k as keyof Stats] || 0}
                </b>
              </button>
            ))}
            <div className={card}>
              {tr('重复发现', 'Repeat findings')}
              <b className="block text-xl">{data.repetitions}</b>
            </div>
            <div className={card}>
              {tr('已应用补丁的验证修复率', 'Verified among applied patches')}
              <b className="block text-xl">{pct(data.fix_rate)}</b>
            </div>
          </div>
          <div className="max-h-72 space-y-2 overflow-auto">
            {data.series.length === 0
              ? tr('当前时间窗暂无完成报告', 'No completed reports in this period')
              : data.series.map((s) => (
                  <div key={s.day} className="flex items-center gap-3 font-mono text-xs">
                    <time>{s.day}</time>
                    <div className="flex-1 rounded bg-slate-100 dark:bg-zinc-800">
                      <div
                        className="h-3 rounded bg-indigo-500"
                        style={{ width: (s[key] * 100) / max + '%' }}
                      />
                    </div>
                    <span>{Number(s[key].toFixed(6))}</span>
                  </div>
                ))}
          </div>
          <p>
            {tr('已应用', 'Applied ')} {data.applied}{' '}
            {tr('份单文件补丁 · 降级', ' single-file patches · Fallbacks ')} {data.fallback}{' '}
            {tr('次 · 人工漏报反馈', ' · Reported misses ')} {data.feedback} {tr('份', ' reports')}
          </p>
          <p>
            {tr('最近完成实验的候选组 · 配对', 'Last completed candidate · ')} {data.cases}{' '}
            {tr('例 · 误报率', ' pairs · False alarms ')} {pct(data.false_alarm)}{' '}
            {tr('· 漏报率', ' · Miss rate ')} {pct(data.miss_rate)}
          </p>
          <small>
            {tr(
              '按报告完成日 UTC 汇总，待处理数为当前状态。重复按路径、类别、标题统计。误报率按干净样本，漏报率按标注问题，缺分母显示横线。单价未配置时费用可能低估。',
              'Grouped by completion day in UTC. Open counts reflect current status. Repeats match path, category and title. False alarms use clean cases, misses use labeled defects. Missing prices can understate cost.',
            )}
          </small>
        </>
      )}
    </div>
  );
}
