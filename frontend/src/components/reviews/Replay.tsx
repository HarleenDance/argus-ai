import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { llmProvidersApi, reviewsApi } from '../../lib/api';
import type { LLMProvider, ReviewDetail } from '../../types';

const button =
  'rounded-lg border border-slate-200 px-3 py-1.5 text-xs disabled:opacity-40 dark:border-zinc-700';
const dollars = (v: number | string) => '$' + Number(v).toFixed(6);

function compare(r: ReviewDetail) {
  const b = r.engineering?.baseline;
  if (!b) return null;
  const old = b.issues.map((i) => i.path + ':' + (i.line || '–') + ' ' + i.title);
  const current = r.issues.map((i) => i.file_path + ':' + (i.line_number || '–') + ' ' + i.title);
  return (
    <div className="space-y-2 rounded-xl bg-indigo-50 p-4 text-sm dark:bg-indigo-950">
      <Link to={'/reports/' + b.id} className="font-bold underline">
        原报告
      </Link>{' '}
      · {b.model} → {r.model_used}
      <p>
        {b.verdict} → {r.verdict} · {b.tokens} → {r.total_tokens} tokens · {dollars(b.cost)} →{' '}
        {dollars(r.estimated_cost_usd)} · {b.ms} → {r.duration_ms} ms
      </p>
      <p>本次新增 · {current.filter((s) => !old.includes(s)).join(' / ') || '无'}</p>
      <p>本次未再报告 · {old.filter((s) => !current.includes(s)).join(' / ') || '无'}</p>
      <p className="text-xs">
        按路径、行号与标题精确比较。表述差异会影响统计。{b.verified ? '原报告含复核阶段。' : ''}
        {b.fallback || r.is_fallback ? '有降级结果。' : ''}单次结果不能证明修复或模型优劣。
      </p>
    </div>
  );
}

function frames(r: ReviewDetail) {
  const t = r.verification_trace,
    e = r.engineering,
    p = e?.primary;
  const rows: { name: string; detail: string; body: unknown }[] = [
    {
      name: '输入与预处理',
      detail:
        r.original_diff_chars +
        ' → ' +
        r.processed_diff_chars +
        ' 字符' +
        (r.diff_truncated ? ' · 已截断' : ''),
      body: { 忽略: r.ignored_files, 送审变更: r.processed_diff ?? r.raw_diff },
    },
  ];
  if (e?.route || e?.matches)
    rows.push({
      name: '路由与记忆',
      detail: e.route?.model || '历史线索',
      body: { 原因: e.route?.reasons, 匹配: e.matches },
    });
  rows.push({
    name: '主审',
    detail: p
      ? [p.model, p.status, p.ms + ' ms', p.tokens + ' tokens', dollars(p.usd)].join(' · ')
      : r.model_used || '',
    body: p || '历史版本未保存分步用量',
  });
  t?.steps.forEach((s) =>
    rows.push({
      name: s.stage,
      detail: [
        s.model,
        s.status,
        s.duration_ms + ' ms',
        (s.tokens ?? '–') + ' tokens',
        s.estimated_usd != null ? dollars(s.estimated_usd) : '',
      ].join(' · '),
      body: s,
    }),
  );
  if (t?.context) rows.push({ name: '工作区核对', detail: t.context.status, body: t.context });
  t?.items.forEach((i, k) => {
    rows.push({
      name: '证据 ' + (k + 1),
      detail: i.path + ' · ' + i.title,
      body: { 定位: i.anchor, 来源: i.sources, 检索: i.terms, 证据: i.evidence, 关联: i.connecting },
    });
    i.attempts?.forEach((a, j) =>
      rows.push({ name: '取证 ' + (k + 1) + ' / ' + (j + 1), detail: i.title, body: a }),
    );
    rows.push({
      name: '裁定 ' + (k + 1),
      detail: i.decision,
      body: { 依据: i.reason || i.explanation, 停止原因: i.retry_stop, 标记: i.flags },
    });
  });
  if (t?.audit) rows.push({ name: '共识抽检', detail: t.status, body: t.audit });
  rows.push({
    name: '最终报告',
    detail: [
      r.verdict,
      r.duration_ms + ' ms',
      r.total_tokens + ' tokens',
      dollars(r.estimated_cost_usd),
    ].join(' · '),
    body: { 摘要: r.summary, 发现: r.issues.map((i) => i.title), 回评: e?.comment },
  });
  return rows;
}

export function Replay({ report: r, personal }: { report: ReviewDetail; personal: boolean }) {
  const navigate = useNavigate();
  const [open, toggle] = useState(false);
  const [index, go] = useState(0);
  const [playing, play] = useState(false);
  const [providers, list] = useState<LLMProvider[]>([]);
  const [selected, choose] = useState('');
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const rows = frames(r),
    last = rows.length - 1,
    frame = rows[Math.min(index, last)];
  useEffect(() => {
    if (!open || !personal) return;
    llmProvidersApi
      .list('user')
      .then((res) => list(res.items))
      .catch((e) => fail(e.message));
  }, [open, personal]);
  useEffect(() => {
    if (!playing || !open) return;
    if (index >= last) {
      play(false);
      return;
    }
    const timer = window.setTimeout(() => go(index + 1), 2200);
    return () => window.clearTimeout(timer);
  }, [index, playing, open, last]);
  async function rerun() {
    if (!r.raw_diff || !selected) return;
    wait(true);
    fail('');
    play(false);
    try {
      const result = await reviewsApi.create('user', {
        raw_diff: r.raw_diff,
        replay_of: r.id,
        primary_provider_id: selected,
      });
      navigate('/reports/' + result.id);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="min-w-0 space-y-3 break-words">
      {compare(r)}
      <details
        data-testid="replay"
        onToggle={(e) => toggle(e.currentTarget.open)}
        className="space-y-3 rounded-xl border border-slate-200 p-4 text-sm dark:border-zinc-700"
      >
        <summary className="cursor-pointer font-semibold">审查回放与模型对比 · {rows.length} 步</summary>
        {open && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <button className={button} disabled={!index} onClick={() => go(index - 1)}>
                上一步
              </button>
              <button
                className={button}
                onClick={() => {
                  if (index >= last) go(0);
                  play(!playing);
                }}
              >
                {playing ? '暂停' : '播放'}
              </button>
              <button className={button} disabled={index >= last} onClick={() => go(index + 1)}>
                下一步
              </button>
              <input
                type="range"
                aria-label="回放步骤"
                min={0}
                max={last}
                value={index}
                onChange={(e) => go(Number(e.target.value))}
              />
              <span>
                {index + 1} / {rows.length} · 回放已有记录不调用模型
              </span>
            </div>
            <div className="grid gap-2 lg:grid-cols-[140px_minmax(0,1fr)]">
              <div className="max-h-64 overflow-auto">
                {rows.map((s, i) => (
                  <button
                    key={i}
                    className={
                      'block w-full rounded p-2 text-left text-xs ' +
                      (i === index ? 'bg-indigo-600 text-white' : '')
                    }
                    onClick={() => go(i)}
                  >
                    {i + 1}. {s.name}
                  </button>
                ))}
              </div>
              <div className="min-w-0 space-y-2">
                <strong>
                  {frame.name} · {frame.detail}
                </strong>
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-3 text-xs leading-5 text-teal-200">
                  {typeof frame.body === 'string' ? frame.body : JSON.stringify(frame.body, null, 2)}
                </pre>
              </div>
            </div>
            {personal && r.raw_diff && (
              <div className="space-y-2">
                <p>换模型会把原始变更经当前预处理后发送给所选模型，可能计费。新报告仅做主审，保留原报告。</p>
                <select
                  className={button + ' max-w-full bg-transparent'}
                  value={selected}
                  onChange={(e) => choose(e.target.value)}
                >
                  <option value="">选择本人已配置的模型</option>
                  {providers.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name} · {p.model}
                    </option>
                  ))}
                </select>
                <button
                  disabled={!selected || busy}
                  className={button + ' ml-2 bg-indigo-600 text-white'}
                  onClick={rerun}
                >
                  新建对比报告
                </button>
                {error && <p role="alert">{error}</p>}
              </div>
            )}
          </>
        )}
      </details>
    </div>
  );
}
