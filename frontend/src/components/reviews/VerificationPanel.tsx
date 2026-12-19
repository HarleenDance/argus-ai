import { useEffect, useState } from 'react';
import { ArrowDownRight, GitCompareArrows, ScanSearch, Timer } from 'lucide-react';
import { llmProvidersApi } from '../../lib/api';
import type { CodeCitation, EvalRun, LLMProvider, VerificationOptions, VerificationTrace } from '../../types';

type OptionsProps = {
  value?: VerificationOptions;
  onChange: (value?: VerificationOptions) => void;
};

const field = 'mt-1 block w-full rounded-lg border border-slate-200 bg-white p-2 text-sm text-slate-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100';

export function VerificationSetup({ value, onChange }: OptionsProps) {
  const [providers, setProviders] = useState<LLMProvider[]>([]);
  const [message, setMessage] = useState('');
  const enabled = !!value;
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setMessage('正在读取本人模型配置…');
    llmProvidersApi.list('user').then(({ items }) => {
      if (cancelled) return;
      const primary = items.find(p => p.is_active);
      const peers = items.filter(p => !p.is_active && p.model.toLowerCase() !== primary?.model.toLowerCase());
      setProviders(peers);
      setMessage(peers.length ? '' : '请先在模型配置中添加另一个模型，保留当前主审为启用状态。');
    }).catch(() => { if (!cancelled) setMessage('读取失败，请关闭后重试。'); });
    return () => { cancelled = true; };
  }, [enabled]);

  return <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 text-xs leading-5 text-slate-600 dark:border-indigo-500/30 dark:bg-indigo-500/5 dark:text-zinc-300">
    <label className="flex cursor-pointer items-center gap-2 font-semibold text-indigo-800 dark:text-indigo-300">
      <input type="checkbox" checked={enabled} onChange={e => onChange(e.target.checked ? {provider_id: '', debate: false} : undefined)} />
      <GitCompareArrows size={16} /> 跨模型复核
    </label>
    {value && <>
      <label className="block">独立复核模型
        <select required className={field} value={value.provider_id} onChange={e => onChange({...value, provider_id: e.target.value})}>
          <option value="">选择不同于主审的模型</option>
          {providers.map(p => <option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}
        </select>
      </label>
      {message && <p role="status">{message}</p>}
      <label className="flex cursor-pointer items-center gap-2">
        <input type="checkbox" checked={value.debate} onChange={e => onChange({...value, debate: e.target.checked, workspace_folder: undefined})}/>
        对高风险疑点进行单轮质证，检查重复与关联
      </label>
      {value.debate && <label className="block">本人工作区目录 · 目录内的路径需与 Diff 一致
        <input className={field} required maxLength={256} placeholder="例如 payment-service" value={value.workspace_folder ?? ''}
          onChange={e => onChange({...value, workspace_folder: e.target.value})} />
      </label>}
      <details>
        <summary className="cursor-pointer font-medium text-indigo-700 dark:text-indigo-300">每条审查的额外预算</summary>
        <div className="mt-2 grid grid-cols-2 gap-3">
          <label>额外调用上限
            <select className={field} value={value.max_calls ?? 5} onChange={e => onChange({...value, max_calls: +e.target.value})}>
              {[4, 5, 7, 8].map(n => <option key={n} value={n}>{n} 次</option>)}
            </select>
          </label>
          <label>质证问题上限
            <select className={field} disabled={!value.debate} value={value.max_issues ?? 1} onChange={e => onChange({...value, max_issues: +e.target.value})}>
              <option value="1">1 条</option><option value="2">2 条</option>
            </select>
          </label>
          <label>总时限（秒）
            <select className={field} value={value.timeout_seconds ?? 45} onChange={e => onChange({...value, timeout_seconds: +e.target.value})}>
              {[15, 30, 45, 90, 120].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label>Token 停止阈值
            <select className={field} value={value.max_tokens ?? 18000} onChange={e => onChange({...value, max_tokens: +e.target.value})}>
              {[4000, 8000, 18000, 32000].map(n => <option key={n} value={n}>{n.toLocaleString()}</option>)}
            </select>
          </label>
        </div>
        <p className="mt-1">复核 1 次，每条质证最多 3 次，关联核对最多 1 次。Token 在每次返回后累加，最后一次可能超过阈值。</p>
      </details>
      <p className="border-t border-indigo-200/70 pt-2 dark:border-indigo-500/30">
        复核会向第二模型发送处理后的 Diff，额外计费。{value.debate && '质证会把相关源码片段发给两个模型。请确认目录和授权，先移除敏感信息。'}
      </p>
    </>}
  </div>;
}

const labels: Record<string, string> = {
  truncated: 'Diff 已截断，暂停质证', budget: '预算或条数达到上限', quota: '月配额已用尽，保留初审', disabled: '复核已关闭',
  independent: '独立复核', challenge: '提出质疑', evidence: '查找反例', decision: '判断证据', relation: '关联核对',
  complete: '复核完成', unavailable: '复核不可用，保留初审', timeout: '已超时，保留初审', fallback: '规则模式，未调用复核',
  same_model: '模型相同，未复核', changed: '目录内容已变化', mismatch: '快照与差异不符', ready: '快照已核对',
  manual: '待确认', withdrawn: '已撤回', merged: '已合并', confirmed: '保留',
  both: '双方报告', primary: '仅主审', secondary: '仅复核', verified: '引用已核对',
  business: '业务规则待确认', insufficient: '证据不足', no_new_evidence: '没有新增证据，已停止',
  unverified_change: '改动位置未核实', unsupported: '引用无效或结论不一致',
  duplicate_pending: '重复项仍有疑点', exact_match: '相同位置与影响',
};
const label = (key: string) => labels[key] ?? key;

function Source({ citation }: { citation: CodeCitation }) {
  return <div className="my-1 overflow-hidden rounded-lg border border-slate-200 dark:border-zinc-700">
    <div className="break-all bg-slate-100 px-3 py-1 font-mono text-[11px] text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">{citation.path}:{citation.line}</div>
    <pre className="overflow-x-auto bg-slate-950 px-3 py-2 text-xs text-teal-200">{citation.text}</pre>
  </div>;
}

function jump(n: number) {
  const el = document.getElementById('verification-' + n) as HTMLDetailsElement | null;
  if (el) { el.open = true; el.scrollIntoView({block: 'center'}); el.focus(); }
}

export function VerificationPanel({ trace }: { trace: VerificationTrace }) {
  const ms = trace.steps.reduce((sum, s) => sum + s.duration_ms, 0);
  return <section data-testid="verification-panel" className="min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-xs leading-5 text-slate-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-zinc-100">
        <ScanSearch size={18} className="text-indigo-500" /> 复核与证据
        <span className="text-xs font-normal text-indigo-600 dark:text-indigo-300">{label(trace.status)}</span>
      </h2>
      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
        <Timer size={13} /> {(ms/1000).toFixed(2)}s · {trace.tokens.toLocaleString()} tokens · {trace.estimated_usd ? '$' + trace.estimated_usd.toFixed(6) : '无费用估值'}
      </div>
    </div>
    <ol className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
      {trace.steps.map((s,i) => <li key={i} className="min-w-0 flex-1 rounded-lg bg-slate-50 p-2.5 dark:bg-zinc-800">
        <div className="font-medium text-slate-900 dark:text-zinc-100"><span className="mr-1 font-mono text-indigo-500">0{i+1}</span>{label(s.stage)}</div>
        <div className="truncate" title={s.model}>{s.model}</div>
        <div className="text-[11px]">{s.status === 'ok' ? s.duration_ms + ' ms · ' + s.tokens + ' tokens' : '未完成'}</div>
      </li>)}
    </ol>
    {trace.context && <div className="break-all text-[11px]">{label(trace.context.status)} · {trace.context.files ?? 0} 个文件 · {trace.context.snapshot?.slice(0,12)}
      {trace.context.mismatched_files?.join(' · ')} {!!trace.context.syntax_errors?.length && '部分 Python 文件无法解析'}
    </div>}
    {trace.items.map((r,i) => <details key={i} id={'verification-' + i} tabIndex={-1} open={i === 0}
        className="rounded-lg border border-slate-200 px-3 dark:border-zinc-700">
      <summary className="cursor-pointer break-words py-2 font-medium text-slate-900 dark:text-zinc-100">
        <span className="mr-2 text-indigo-600 dark:text-indigo-300">#{i+1} {label(r.decision)}</span>{r.title}
        <span className="ml-2 font-normal text-slate-500 dark:text-zinc-400">{label(r.origin)} · {r.agreement ? '位置与级别一致' : '有分歧'}</span>
      </summary>
      <div className="space-y-2 border-t border-slate-100 py-3 dark:border-zinc-700">
        {r.anchor ? <Source citation={r.anchor}/> : <p className="break-all font-mono">{r.path}:{r.line ?? '?'}</p>}
        {r.questions?.map((q,n) => <p key={n}><b>质疑 {n+1}　</b>{q}</p>)}
        {!!r.terms?.length && <p className="font-mono text-[11px]">检索 · {r.terms.join(' / ')}</p>}
        {r.response && <p><b>举证　</b>{r.response}</p>}
        {r.evidence?.map((ref,n) => <Source key={n} citation={ref}/>)}
        {r.explanation && <p><b>判断　</b>{r.explanation}</p>}
        {r.reason && <p className="font-medium text-indigo-600 dark:text-indigo-300">{label(r.reason)}</p>}
        {r.association && <p>{r.association}</p>}
        {r.connecting?.map((ref,n) => <Source key={n} citation={ref}/>)}
        {(r.related ?? (r.merged_into != null ? [r.merged_into] : [])).map(n =>
          <button key={n} type="button" className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-300" onClick={() => jump(n)}>
            <ArrowDownRight size={14}/>查看问题 #{n+1}
          </button>)}
      </div>
    </details>)}
  </section>;
}

const metrics = {verification_accuracy: '核验准确率', precision: '精确率', recall: '召回率', manual_rate: '待确认率', duplicate_rate: '重复率', false_alarm_rate: '无问题样本误报率', verdict_accuracy: '结论准确率'};

export function ReviewMetrics({run}: {run: EvalRun}) {
  const scores = run.review_metrics;
  if (!scores) return null;
  if (run.comparison) {
    const {before, after, excluded} = run.comparison;
    const pct = (x: number | null) => x == null ? '—' : (100*x).toFixed(1)+'%';
    return <div className="my-2 rounded-lg bg-white p-3 text-xs text-slate-700 dark:bg-zinc-900 dark:text-zinc-200">
      <p className="mb-2 font-medium">同一批样本 · {after.cases} 对有效，{excluded} 对排除</p>
      <table className="w-full text-right tabular-nums">
        <thead><tr><th className="text-left">指标</th><th>A 初审</th><th>B 复核后</th></tr></thead>
        <tbody>{Object.entries(metrics).map(([k,title]) => <tr key={k} className="border-t dark:border-zinc-800">
          <td className="py-1 text-left">{title}</td><td>{pct(before[k])}</td><td>{pct(after[k])}</td>
        </tr>)}
        {Object.entries({duration_ms: '合计毫秒', tokens: '合计 Token', estimated_usd: '估算美元'}).map(([k,name]) =>
          <tr key={k}><td className="text-left">{name}</td><td>{before[k] || '—'}</td><td>{after[k] || '—'}</td></tr>)}</tbody>
      </table>
      <p className="mt-2 text-[11px]">已核验决策 {after.decisions} 条，待确认项不计入核验准确率。无分母或无报价显示 —。</p>
    </div>;
  }
  return <div className="space-y-2 py-2 text-xs text-slate-600 dark:text-zinc-300">
    <p>有效样本 {scores.cases} · 排除 {scores.excluded} · {scores.tokens} tokens</p>
    <dl className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
      {Object.entries(metrics).map(([key,name]) => <div key={key} className="rounded-lg bg-slate-100 p-2 dark:bg-zinc-800">
        <dt className="text-[11px]">{name}</dt>
        <dd className="font-mono font-medium">{scores[key] == null ? '—' : (100 * scores[key]).toFixed(1) + '%'}</dd>
      </div>)}
    </dl>
    <p className="text-[11px]">按文件、类别和行号匹配。未确认、失败与降级样本不参与计算。</p>
  </div>;
}
