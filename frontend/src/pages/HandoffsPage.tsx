import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft, ArrowRight, Check, ChevronRight, ClipboardCheck, Download, FlaskConical,
  History, Info, Loader2, RefreshCw, Search, NotebookText,
} from 'lucide-react';
import { handoffsApi } from '../lib/api';
import { formatDateTime } from '../lib/utils';
import type { HandoffAction, HandoffDetail, HandoffItem, HandoffList, HandoffState } from '../types';

const states: Record<HandoffState, [string, string]> = {
  submit: ['待验收', 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'],
  blocked: ['有阻塞', 'bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-300'],
  return: ['需修改', 'bg-orange-50 text-orange-800 dark:bg-orange-950 dark:text-orange-300'],
  stale: ['待复验', 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300'],
  pending: ['待提交', 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300'],
  accept: ['已验收', 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'],
  self: ['自领任务', 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300'],
};
const actions: Record<HandoffAction, string> = {
  submit: '提交验收', blocked: '报告阻塞', accept: '验收通过', return: '退回修改',
};
const box = 'rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]';
const muted = 'text-xs leading-5 text-slate-500 dark:text-zinc-400';
const field = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-indigo-400 dark:border-zinc-700 dark:bg-zinc-900';
const button = field + ' inline-flex items-center justify-center gap-2 hover:bg-slate-50 disabled:opacity-50 dark:hover:bg-zinc-800';
const primary = 'inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50';
const pageSize = 20;

function Status({ state }: { state: HandoffState }) {
  return <span className={`shrink-0 rounded-md px-2 py-1 text-xs font-semibold ${states[state][1]}`}>{states[state][0]}</span>;
}

function runLabel(item: Pick<HandoffItem, 'test_status' | 'test_mode'>) {
  if (item.test_mode === 'blocked') return '运行未完成';
  if (item.test_status === 'not_run') return '未运行';
  const mode = { sandbox: '沙盒实测', static: '静态校验', static_fallback: '降级静态校验' }[item.test_mode ?? ''];
  return `${mode || '历史记录 · 模式未知'} · ${item.test_status === 'passed' ? '通过' : '失败'}`;
}

function downloadMarkdown(lines: string[], filename: string) {
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportRecord(item: HandoffDetail) {
  // Indent user input as literal Markdown to keep references and comments inert.
  const quote = (s: string) => s.split(/\r?\n/).map(line => '    ' + line).join('\n');
  const lines = [
    '# Argus AI · 交付验收', '', quote([item.requirement_title, item.title, item.id].join('\n')),
    '', quote(`执行人 ${item.assignee} → 负责人 ${item.owner}`),
    '', `当前状态　${states[item.status][0]}　｜　${runLabel(item)}`,
    '', '凭证由成员填报，请在原系统核对实际版本、CI 与发布审批。', '',
    '## 验收标准', '', quote(item.criteria.join('\n') || '未指定'),
  ];
  for (const e of item.events) {
    lines.push('', `## #${e.sequence} ${actions[e.action]} · ${e.current ? '当前版本' : '历史版本'}`, '',
      quote([e.actor, formatDateTime(e.created_at), runLabel(e), e.note, e.reference, ...e.criteria].filter(Boolean).join('\n')));
  }
  downloadMarkdown(lines, `Argus-${item.id.slice(0, 8)}-验收记录.md`);
}

function Standup({ data, offset }: { data: HandoffList; offset: number }) {
  const next: Record<HandoffState, string> = {
    blocked: '协调阻塞', return: '修改后再提交', stale: '复验新版本',
    submit: '核对凭证', pending: '准备交付', accept: '确认任务收尾', self: '核对自领任务',
  };
  const lines = [
    '# 交付站会 · ' + new Date().toLocaleDateString('zh-CN'),
    '', `本人参与，当前筛选第 ${offset + 1}–${offset + data.items.length} 条，共 ${data.total} 条。`,
  ];
  for (const state of Object.keys(next) as HandoffState[]) {
    const items = data.items.filter(t => t.status === state);
    if (!items.length) continue;
    lines.push('', `## ${states[state][0]} · ${items.length}`, '');
    for (const item of items) {
      const who = state === 'submit' || state === 'blocked' ? item.owner : item.assignee;
      const action = next[state];
      lines.push('    ' + [
        item.requirement_title, item.title, `${who} · ${action}`, item.due_date ?? '未设截止日', runLabel(item),
      ].join(' ｜ ').replace(/\s+/g, ' '));
    }
  }
  return (
    <details className={box + ' p-4'}>
      <summary className="cursor-pointer list-none text-sm font-medium text-indigo-700 dark:text-indigo-300">
        <NotebookText size={16} className="mr-2 inline" />本页站会摘要 · {data.items.length} 项
        <span className={muted + ' ml-3'}>按阻塞、返工、复验和下一步整理</span>
      </summary>
      <pre className="my-4 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-50 p-4 text-xs leading-6 dark:bg-zinc-900">{lines.join('\n')}</pre>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className={muted}>仅含本页摘要，不含私密备注与凭证。共享前请检查任务标题。</span>
        <button className={button} onClick={() => downloadMarkdown(lines, 'Argus-站会摘要.md')}>
          <Download size={15} />导出站会摘要
        </button>
      </div>
    </details>
  );
}

function Board() {
  const [role, setRole] = useState('all');
  const [state, setState] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<HandoffList>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    const timer = window.setTimeout(async () => {
      try {
        const res = await handoffsApi.list(role, state, search.trim(), offset, pageSize);
        if (alive) {
          setData(res);
          if (offset && !res.items.length) setOffset(0);
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : '任务列表加载失败');
      } finally {
        if (alive) setLoading(false);
      }
    }, search ? 240 : 0);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [role, state, search, offset, refresh]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold"><ClipboardCheck className="h-5 w-5 text-indigo-500" />交付验收</h1>
          <p className={muted + ' mt-1'}>仅展示你负责或执行的已分配任务。交接记录按任务保存，不消耗模型额度。</p>
        </div>
        <button className={button} onClick={() => setRefresh(v => v + 1)}><RefreshCw size={15} />刷新</button>
      </div>
      {!loading && !error && !!data?.items.length && <Standup data={data} offset={offset} />}
      <div className={box + ' overflow-hidden'}>
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex rounded-lg bg-slate-100 p-1 dark:bg-zinc-800">
            {[['all', '全部参与'], ['assignee', '我执行的'], ['owner', '我负责的']].map(([key, label]) => (
              <button key={key} aria-pressed={role === key} onClick={() => { setRole(key); setOffset(0); }}
                className={'rounded-md px-3 py-1.5 text-xs font-medium ' + (role === key ? 'bg-white shadow-sm dark:bg-zinc-700' : muted)}>
                {label}
              </button>
            ))}
          </div>
          <label className="relative w-full sm:w-64">
            <Search size={15} className="absolute left-3 top-3 text-slate-400" />
            <input className={field + ' w-full pl-9'} value={search} maxLength={120} placeholder="搜索需求或任务"
              onChange={e => { setSearch(e.target.value); setOffset(0); }} />
          </label>
        </div>
        <div className="flex flex-wrap gap-1 border-y border-slate-100 px-4 py-3 dark:border-zinc-800">
          {(['', ...Object.keys(states)] as (HandoffState | '')[]).map(key => (
            <button key={key} aria-pressed={key === state} onClick={() => { setState(key); setOffset(0); }}
              className={'rounded-md px-2.5 py-1 text-xs font-medium ' + (state === key ? 'bg-indigo-600 text-white' : 'hover:bg-slate-100 dark:hover:bg-zinc-800')}>
              {key ? states[key][0] : '全部'}　{key ? data?.counts[key] ?? 0 : Object.values(data?.counts ?? {}).reduce((a, b) => a + b, 0)}
            </button>
          ))}
        </div>
        {error ? <p className="p-5 text-sm text-rose-600" role="alert">{error}</p>
          : loading ? <Loader2 className="mx-auto my-12 animate-spin text-indigo-500" />
          : !data?.items.length ? (
            <div className="space-y-3 px-4 py-14 text-center">
              <ClipboardCheck className="mx-auto text-slate-400" />
              <h2 className="text-sm font-medium">{search || state || role !== 'all' ? '没有符合条件的任务' : '分配第一项任务后，在这里核对交付'}</h2>
              <p className={muted}>在需求详情展开任务，填写另一位成员的用户名并保存分配。双方都能从这里查看进度。</p>
              <Link to="/requirements" className={primary}>进入需求工厂 <ArrowRight size={15} /></Link>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-zinc-800">
              {data.items.map(item => (
                <Link key={item.id} to={`/handoffs/${item.id}`} data-testid="handoff-row"
                  className="grid items-center gap-3 px-5 py-4 hover:bg-slate-50 dark:hover:bg-zinc-800/60 md:grid-cols-[minmax(0,1fr)_175px_152px_100px_16px]">
                  <div className="min-w-0">
                    <div className={muted + ' truncate'}>{item.requirement_title}</div>
                    <div className="mt-1 truncate text-sm font-semibold" title={item.title}>{item.title}</div>
                  </div>
                  <div className="min-w-0 text-xs"><div className="truncate">{item.assignee} → {item.owner}</div>
                    <div className={muted + ' mt-1'}>{item.due_date ? '截止 ' + item.due_date : '未设截止日'}</div>
                  </div>
                  <span className={muted}>{runLabel(item)}</span>
                  <div><Status state={item.status} /></div>
                  <ChevronRight className="hidden text-slate-400 md:block" size={16} />
                </Link>
              ))}
            </div>
          )}
        {data && data.total > pageSize && (
          <div className="flex items-center justify-end gap-3 p-4">
            <span className={muted}>共 {data.total} 条 · 第 {offset / pageSize + 1} 页</span>
            <button className={button} disabled={!offset} onClick={() => setOffset(offset - pageSize)}>上一页</button>
            <button className={button} disabled={offset + pageSize >= data.total} onClick={() => setOffset(offset + pageSize)}>下一页</button>
          </div>
        )}
      </div>
    </div>
  );
}

function Decision({ item, onChange }: { item: HandoffDetail; onChange: (next: HandoffDetail) => void }) {
  const owner = item.role === 'owner';
  const failed = item.test_status === 'failed' || item.test_mode === 'blocked';
  const [action, setAction] = useState<HandoffAction>(owner ? 'accept' : failed ? 'blocked' : 'submit');
  const [checked, setChecked] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submitting = action === 'submit';
  const allowed = owner ? item.status === 'submit' : item.role === 'assignee' && !['submit', 'accept'].includes(item.status);
  const ciReady = !item.ci || item.ci.state === 'success';
  const ready = note.trim() && (ciReady || action === 'return' || action === 'blocked')
    && (!submitting || (!failed && (item.ci || reference.trim()) && checked.length === item.criteria.length));

  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    setError('');
    try {
      onChange(await handoffsApi.record(item.id, {
        action, version: item.version, sequence: item.sequence, note: note.trim(),
        ...(submitting ? { reference: reference.trim(), checked } : {}),
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败');
    } finally {
      setSaving(false);
    }
  };

  if (!allowed) {
    const hint = item.role === 'self' ? '这是自领任务。由需求负责人分配给其他成员后即可进行双人验收。'
      : item.status === 'accept' ? '负责人已确认本次交付。任务状态和发布审批仍需单独处理。'
      : owner ? '等待执行人提交验收。若有阻塞，请核对交接记录并协助处理。' : '已通知负责人，等待验收意见。';
    return <div className="rounded-lg bg-indigo-50 p-4 text-sm leading-6 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200">{hint}</div>;
  }
  const options: HandoffAction[] = owner ? ['accept', 'return'] : ['submit', 'blocked'];
  return (
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); void save(); }}>
      <h2 className="text-sm font-semibold">{owner ? '负责人复核' : '执行人交付'}</h2>
      <div className="grid grid-cols-2 gap-2">
        {options.map(key => (
          <button key={key} type="button" disabled={saving || (key === 'submit' && failed)} aria-pressed={action === key}
            className={'rounded-lg border py-2 text-sm disabled:opacity-40 ' + (action === key
              ? 'border-indigo-400 bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950 dark:text-indigo-200'
              : 'border-slate-200 dark:border-zinc-700')}
            onClick={() => setAction(key)}>{actions[key]}</button>
        ))}
      </div>
      {failed && <p className="text-xs text-rose-600 dark:text-rose-300">最近校验失败或运行未完成，请报告阻塞或联系负责人重新验证。</p>}
      {submitting && (
        <>
          {item.criteria.length > 0 && (
            <fieldset className="space-y-2">
              <legend className={muted}>逐项确认　{checked.length} / {item.criteria.length}</legend>
              {item.criteria.map((c, i) => (
                <label className="flex items-start gap-2 text-sm leading-6" key={i}>
                  <input type="checkbox" className="mt-1.5 shrink-0 accent-indigo-600" checked={checked.includes(i)}
                    onChange={e => setChecked(e.target.checked ? [...checked, i] : checked.filter(n => n !== i))} />{c}
                </label>
              ))}
            </fieldset>
          )}
          <label className="block text-sm">{item.ci ? '补充凭证（CI 自动附加）' : '交付凭证'}
            <input className={field + ' mt-2 w-full'} maxLength={500} placeholder="提交号、CI 记录或验收单编号" value={reference}
              onChange={e => setReference(e.target.value)} />
          </label>
        </>
      )}
      <label className="block text-sm">{owner ? '复核意见' : submitting ? '验证结果' : '阻塞原因'}
        <textarea rows={4} className={field + ' mt-2 w-full'} maxLength={1600} value={note}
          placeholder={owner ? '填写复核依据或需修改的具体内容' : submitting ? '输入、期望及实际结果，注明未验证范围' : '遇到什么问题，需要谁协助？'}
          onChange={e => setNote(e.target.value)} />
      </label>
      <p className={muted}>备注和凭证会通知对方并保留在本轮记录中。请勿填写密钥或敏感信息。</p>
      {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-300">{error}</p>}
      <button className={primary + ' w-full'} data-testid="handoff-save" disabled={!ready || saving}>
        {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}确认{actions[action]}
      </button>
    </form>
  );
}

function Detail({ id }: { id: string }) {
  const [item, setItem] = useState<HandoffDetail>();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    setError('');
    setItem(undefined);
    handoffsApi.detail(id).then(data => { if (alive) setItem(data); })
      .catch(e => { if (alive) setError(e instanceof Error ? e.message : '未能加载任务'); });
    return () => { alive = false; };
  }, [id, refresh]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/handoffs" className="mr-auto inline-flex items-center gap-1 text-sm text-indigo-600 dark:text-indigo-300"><ArrowLeft size={16} />交付验收</Link>
        <button className={button} onClick={() => setRefresh(v => v + 1)}><RefreshCw size={14} />刷新</button>
        {item && <button className={button} onClick={() => exportRecord(item)}><Download size={15} />导出 Markdown</button>}
      </div>
      {error ? <p role="alert" className="text-sm text-rose-600">{error}</p> : !item ? (
        <Loader2 className="mx-auto my-10 animate-spin text-indigo-500" />
      ) : (
        <div className="grid items-start gap-5 break-words xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-4">
            <section className={box + ' space-y-4 p-5'}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className={muted}>{item.requirement_title}</p>
                  <h1 className="mt-1 text-lg font-semibold">{item.title}</h1>
                  {item.ci && <p className="mt-2 break-all text-xs leading-5 text-indigo-600 dark:text-indigo-300">
                    {item.ci.stamp || '未收到有效工作流结果'}　{item.ci.state === 'success' ? '提交时自动附加，请核对变更范围。' : 'CI 未通过，暂不能提交或验收。'}
                  </p>}
                </div>
                <Status state={item.status} />
              </div>
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
                <span>执行人　{item.assignee}</span><span>负责人　{item.owner}</span>
                <span>截止　{item.due_date || '未设置'}</span>
              </div>
              {item.description && <p className="whitespace-pre-wrap text-sm leading-6">{item.description}</p>}
              <div className="rounded-lg bg-slate-50 p-4 dark:bg-zinc-900">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <FlaskConical size={16} />{runLabel(item)}
                  {item.coverage != null && <span className={muted}>行覆盖率 {item.coverage.toFixed(1)}%</span>}
                </h2>
                <p className={muted + ' mt-1'}>仅反映平台任务校验。提交号和外部 CI 凭证由成员填写，需独立核对。</p>
              </div>
              {item.status === 'stale' && (
                <div className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                  <Info className="mt-0.5 shrink-0" size={16} />任务内容、状态或校验结果已变化。历史结论不再适用，请执行人重新核验并提交。
                </div>
              )}
              <h2 className="text-sm font-semibold">验收标准</h2>
              {item.criteria.length ? <ol className="list-decimal space-y-1 pl-5 text-sm leading-6">
                {item.criteria.map((c, i) => <li key={i}>{c}</li>)}</ol>
                : <p className={muted}>任务未指定标准，请在验证结果中明确验收范围。</p>}
              <div className="flex gap-4 text-xs font-medium text-indigo-600 dark:text-indigo-300">
                {item.role !== 'assignee' && <Link to={`/requirements/${item.requirement_id}`}>打开完整需求 →</Link>}
                {item.role !== 'owner' && <Link to="/my-tasks">我的待办 →</Link>}
              </div>
            </section>
            <section className={box + ' p-5'}>
              <h2 className="flex items-center gap-2 text-sm font-semibold"><History size={16} />本轮交接记录</h2>
              {!item.events.length && <p className={muted + ' mt-4'}>还没有交接记录。执行人可以提交验收或报告阻塞。</p>}
              {item.events.map(e => (
                <div className="mt-4 border-l-2 border-slate-200 pl-4 dark:border-zinc-700" key={e.sequence}>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <b>{e.actor}</b>{actions[e.action]}
                    {!e.current && <span className={muted}>历史版本</span>}
                    <time className={muted + ' ml-auto'}>{formatDateTime(e.created_at)}</time>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-6">{e.note}</p>
                  {e.reference && <p className="my-1 break-all text-sm font-medium text-indigo-700 dark:text-indigo-300">凭证　{e.reference}</p>}
                  <p className={muted}>{runLabel(e)}{e.action === 'submit' && ` · 已核对 ${e.criteria.length} 项`}</p>
                </div>
              ))}
            </section>
          </div>
          <aside className={box + ' min-w-0 p-5'}>
            <Decision key={item.sequence} item={item} onChange={setItem} />
          </aside>
        </div>
      )}
    </div>
  );
}

export function HandoffsPage() {
  const { id } = useParams();
  return <div className="text-slate-900 dark:text-zinc-100">{id ? <Detail key={id} id={id} /> : <Board />}</div>;
}

