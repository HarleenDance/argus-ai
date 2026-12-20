import { useEffect, useState } from 'react';
import { ArrowDownRight, GitCompareArrows, ScanSearch, Timer } from 'lucide-react';
import { llmProvidersApi, reviewsApi } from '../../lib/api';
import type { ConsensusAudit, ReviewDetail, CodeCitation, EvalRun, LLMProvider, VerificationOptions, VerificationTrace } from '../../types';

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
        开启质证与抽检，优先核查高风险疑点
      </label>
      {value.debate && <label className="block">本人工作区目录 · 目录内的路径需与 Diff 一致
        <input className={field} required maxLength={256} placeholder="例如 payment-service" value={value.workspace_folder ?? ''}
          onChange={e => onChange({...value, workspace_folder: e.target.value})} />
      </label>}
      {value.debate && <div className="rounded-lg border border-indigo-200/70 p-2.5 dark:border-indigo-600/40">
        <label className="block font-medium">未检出争议时的抽检比例
          <select className={field} value={value.sample_percent ?? 10}
            onChange={e => onChange({...value, sample_percent: +e.target.value})}>
            {[0, 5, 10, 20, 30, 50, 100].map(n => <option key={n} value={n}>{n ? n + '%' : '关闭随机抽检'}</option>)}
          </select>
        </label>
        <p className="mt-1.5">两边都没报问题也能抽中。本人在该仓库近 30 天确认过漏报时，非零比例至少为 30%。</p>
      </div>}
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
        <p className="mt-1">独立复核 1 次，抽中后增加 1 次排查。每轮质证最多 3 次，证据不足且预算够时可重查 1 轮。关联核对最多 1 次。最后一次可能超出 Token 阈值。</p>
      </details>
      <p className="border-t border-indigo-200/70 pt-2 dark:border-indigo-500/30">
        复核会向第二模型发送处理后的 Diff，额外计费。{value.debate && '质证会把相关源码片段发给两个模型。请确认目录和授权，先移除敏感信息。'}
      </p>
    </>}
  </div>;
}

const labels: Record<string, string> = {
  disagreement: '两次报告不一致', probe: '抽检', incomplete: '未完成，待人工确认', uncertain: '置信度待核实', limit: '已达重试上限',
  disputed: '检出疑点', sampled: '未检出争议 · 抽检', recorded: '未检出争议 · 留痕直通',
  no_lead: '抽检未发现新线索', lead: '抽检发现线索', no_anchor: '无法定位新增行',
  verdict: '报告结论不同', snapshot: '快照无法核对', missing_findings: '结论缺乏具体问题',
  approve: '通过建议', request_changes: '建议修改', comment: '建议复查',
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

function AuditSummary({audit: a}: {audit: ConsensusAudit}) {
  return <article data-testid="consensus-audit" className="space-y-3 rounded-lg border border-indigo-100 bg-indigo-50/40 p-3 dark:border-indigo-500/30 dark:bg-indigo-500/5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-sm text-indigo-800 dark:text-indigo-300">{label(a.route)}</strong>
      <span className="font-mono">{a.agreement == null ? '双方均未报告问题 · 一致度不适用' :
        '问题一致度 ' + a.agreed + '/' + a.total + ' · ' + (a.agreement*100).toFixed(1) + '%'}</span>
    </div>
    <div className="grid gap-2 sm:grid-cols-2">{a.models.map((m,i) =>
      <div key={i} className="min-w-0 rounded-md bg-white px-3 py-2 shadow-sm dark:bg-zinc-800">
        <span className="mr-2 text-slate-500 dark:text-zinc-400">{i ? '独立复核' : '初审'}</span>
        <b className="break-all">{m}</b> · {label(a.verdicts[i])}
      </div>)}</div>
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      <span>置信度门槛 {a.confidence_floor}</span>
      <span>抽检比例 {a.sample_percent}%</span>
      {a.draw != null && <span>抽签值 {a.draw} / 0–99 · {a.sampled ? '命中' : '未命中'}</span>}
      {a.feedback_active && <b>近期漏报已收紧门槛</b>}
      {a.needs_manual && <b className="text-amber-700 dark:text-amber-300">待人工确认</b>}
    </div>
    {!!a.flags.length && <p>{a.flags.map(label).join(' · ')}</p>}
    {a.probe && <p><b>{a.probe === 'unavailable' ? '无法抽检' : label(a.probe)}</b>　{a.observation}</p>}
    {a.checked?.map((r,i) => <Source key={i} citation={r}/>)}
    <p className="break-words text-[11px] text-slate-500 dark:text-zinc-400">
      <span className="font-mono" title={a.diff_sha256}>Diff {a.diff_sha256.slice(0,12)}</span> · 一致度反映问题匹配情况。两次审查仍可能漏掉同一个问题。
    </p>
  </article>;
}

export function MissedIssueControl({review, reload}: {review: ReviewDetail; reload: () => Promise<void>}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const known = !!review.missed_issue_at;
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await reviewsApi.setMissedIssue('user', review.id, !known);
      await reload();
    } catch {
      setError('未能保存反馈，请刷新报告后重试。');
    } finally { setBusy(false); }
  };
  return <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 text-xs leading-5 text-slate-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
    <div className="min-w-0 flex-1 basis-60">
      <h3 className="font-semibold text-slate-900 dark:text-zinc-100">{known ? '已登记本次漏报' : '后续发现遗漏的问题？'}</h3>
      <p className="break-words">登记后 30 天内，仅本人对 {review.repo_name} 的新复核提高置信度门槛，已开启的随机抽检比例至少为 30%。</p>
      {error && <span role="alert">{error}</span>}
    </div>
    <button type="button" disabled={busy} onClick={save} className="rounded-lg border border-indigo-200 px-3 py-1.5 font-medium text-indigo-700 hover:bg-indigo-50 dark:border-indigo-700 dark:text-indigo-300 dark:hover:bg-indigo-500/10">
      {known ? '撤销本次漏报反馈' : '确认本次有漏报'}
    </button>
  </section>;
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
    {trace.audit && <AuditSummary audit={trace.audit}/>}
    {!trace.audit && trace.status !== 'complete' && <p>独立复核未完成，无法计算一致度。</p>}
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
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
        <span className="ml-2 font-normal text-slate-500 dark:text-zinc-400">{label(r.origin)} · {r.flags?.length ? r.flags.map(label).join(' / ') : r.agreement ? '位置与级别一致' : '有分歧'}</span>
      </summary>
      <div className="space-y-2 border-t border-slate-100 py-3 dark:border-zinc-700">
        {r.anchor ? <Source citation={r.anchor}/> : <p className="break-all font-mono">{r.path}:{r.line ?? '?'}</p>}
        {r.sources?.map((s,n) => <p key={n} className="break-all font-mono text-[11px]">
          {s.model} · {s.evidence ? s.evidence.path + ':' + s.evidence.line : '无法校验原始引用'} · 置信度 {s.confidence ?? '未提供'}
        </p>)}
        {r.attempts && r.attempts.length > 1 && <details>
          <summary className="cursor-pointer text-indigo-600 dark:text-indigo-300">已重查一次 · 查看上轮证据</summary>
          <p>{r.attempts[0].questions?.join(' / ')} · {label(r.attempts[0].reason ?? '')}</p>
          {r.attempts[0].evidence?.map((ref,n) => <Source key={n} citation={ref}/>)}
        </details>}
        {r.retry_stop && <p>停止重查 · {label(r.retry_stop)}</p>}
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
