import { tr } from '../lab/locale';
import { useState, useEffect } from 'react';
import { request } from '../lib/api';
import { Scope, post, card, row, btn, soft, input, useRun } from './ui';
type Item = { id: string; expires: string };
type Public = {
  count: number;
  high: number;
  pending: number;
  checked: boolean;
  partial: boolean;
  verdict: string;
  expires: string;
};
export function Share({ ctx }: { ctx: Scope }) {
  const [links, list] = useState<Item[]>([]),
    [hours, ttl] = useState(24),
    [url, set] = useState('');
  const { run, notice, busy } = useRun();
  async function refresh() {
    if (ctx.review_id) list(await request('/api/lab/shares/' + ctx.review_id));
  }
  useEffect(() => {
    void run(refresh);
  }, [ctx.review_id]);
  return (
    <fieldset className={card} disabled={busy || !ctx.review_id}>
      <h2 className="font-bold">{tr('分享报告摘要', 'Share an aggregate snapshot')}</h2>
      <p>
        {tr(
          '从本人报告带入审查 ID。链接持有人可查看结论、风险计数和复核状态。不会包含用户、仓库、文件名、描述或源码。只在生成时显示链接。',
          'Enter an owned review ID. Link holders see the verdict, risk counts and verification state. Private fields and code are excluded. Copy your link when created.',
        )}
      </p>
      <div className={row}>
        <label>
          {tr('有效小时数', 'Valid hours')}{' '}
          <input
            className="w-20 bg-transparent"
            value={hours}
            type="number"
            min={1}
            max={168}
            onChange={(e) => ttl(Number(e.target.value))}
          />
        </label>
        <button
          className={btn}
          onClick={() =>
            run(async () => {
              const item = await post<Item & { token: string }>('shares', {
                hours,
                review_id: ctx.review_id,
              });
              set(location.origin + '/shared#' + item.id + '.' + item.token);
              await refresh();
            })
          }
        >
          {tr('生成限时链接', 'Create expiring link')}
        </button>
      </div>
      {url && (
        <input
          aria-label={tr('分享地址', 'Share URL')}
          className={input}
          readOnly
          value={url}
          onFocus={(e) => e.target.select()}
        />
      )}
      {links.map((s) => (
        <div className={row} key={s.id}>
          <code>{s.id.slice(0, 8)}</code> · {new Date(s.expires).toLocaleString()}{' '}
          <button
            className={soft}
            onClick={() =>
              run(async () => {
                await request('/api/lab/shares/' + s.id, { method: 'DELETE' });
                set('');
                await refresh();
              })
            }
          >
            {tr('撤销链接', 'Revoke')}
          </button>
        </div>
      ))}
      {notice}
    </fieldset>
  );
}
export function Shared() {
  const [data, set] = useState<Public>(),
    [error, fail] = useState(false);
  useEffect(() => {
    const [key, token] = location.hash.slice(1).split('.');
    fetch('/api/lab/public', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, token }),
    })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(set)
      .catch(() => fail(true));
  }, []);
  return (
    <main className="min-h-screen bg-slate-950 p-6 text-slate-100">
      <article className="mx-auto mt-16 max-w-2xl space-y-6 rounded-3xl border border-slate-700 bg-slate-900 p-8">
        <p className="font-mono text-teal-300">ARGUS AI / REVIEW SNAPSHOT</p>
        <h1 className="text-3xl font-bold">{tr('审查摘要 · Review', 'Review snapshot')}</h1>
        {error ? (
          tr('链接无效或已过期 · Link unavailable', 'Link unavailable')
        ) : data ? (
          <>
            <p>
              {data.verdict} · {data.partial ? '部分结果 / Partial' : '审查完成 / Completed'} ·{' '}
              {data.checked ? '双模型已完成 / Dual review' : '双模型未完成 / No dual review'}
            </p>
            <div className="grid grid-cols-3 gap-3">
              {[data.count, data.high, data.pending].map((n, i) => (
                <div className="rounded-xl bg-slate-800 p-4" key={i}>
                  <b className="block text-3xl">{n}</b>
                  {['问题 / Findings', '高危 / High+', '待核对 / Manual'][i]}
                </div>
              ))}
            </div>
            <small>快照有效至 / Expires {new Date(data.expires).toLocaleString()}</small>
          </>
        ) : (
          '…'
        )}
      </article>
    </main>
  );
}
