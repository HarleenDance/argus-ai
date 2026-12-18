import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Download, FolderTree, Sparkles } from 'lucide-react';
import { projectsApi as api } from '../lib/api';
import { formatDateTime } from '../lib/utils';
import type { AuditPage, BotPreview, NoteHistory, OrgInfo, ProjectAnswer, QAJob, TeamProject } from '../types/project';

type Props = { project: TeamProject };
type Actions = Props & { run: (operation: () => Promise<unknown>) => Promise<boolean>; busy: boolean };
const box = 'space-y-3 rounded-xl border border-slate-200 bg-white p-5 text-sm dark:border-zinc-800 dark:bg-zinc-900';
const hint = 'text-xs leading-5 text-slate-500 dark:text-zinc-400';
const input = 'min-w-0 rounded-lg border border-slate-200 bg-transparent px-3 py-2 text-sm focus:ring-indigo-500 dark:border-zinc-700';
const btn = 'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm disabled:opacity-50 ';
const primary = btn + 'bg-indigo-600 font-medium text-white hover:bg-indigo-700';
const secondary = btn + 'border border-slate-200 hover:bg-slate-50 dark:border-zinc-700 dark:hover:bg-zinc-800';
const link = 'text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-300';
const panel = 'rounded-lg bg-slate-50 p-3 dark:bg-zinc-800';
const message = (e: unknown) => e instanceof Error ? e.message : '操作失败，请刷新后重试';
const titles: Record<string, string> = {
  'account.role': '平台角色变更', 'account.active': '账号状态变更',
  'member.add': '加入成员', 'member.remove': '移除或退出', 'member.role': '变更角色',
  'project.create': '创建项目', 'project.archive': '归档项目', 'project.restore': '恢复项目',
  'project.transfer': '移交负责人', 'requirement.share': '共享需求', 'requirement.withdraw': '撤下需求',
  'ci.run': '同步 CI', 'ci.enable': '绑定 CI', 'ci.disable': '解除 CI', 'ci.detached': '撤权解除 CI',
  'note.publish': '发布记录', 'note.delete': '删除记录', 'note.revise': '修订记录',
  'department.assign': '调整部门', 'department.remove': '移出部门', 'bot.request': '确认群发',
  'bot.unknown': '群发待核实', 'bot.sent': '群发成功', 'qa.start': '启动测试设计',
  'qa.pause': '暂停任务', 'qa.cancel': '取消任务', 'qa.resume': '恢复任务',
};

function Log({ rows }: { rows: AuditPage['items'] }) {
  return <div className="divide-y divide-slate-100 dark:divide-zinc-800">
    {rows.map(r => <div key={r.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2 text-xs">
      <span className={hint}>{formatDateTime(r.at)}</span><strong>{r.actor}</strong>
      <span>{titles[r.action] || r.action}</span><span className="min-w-0 break-all">{r.subject}</span>
    </div>)}
    {!rows.length && <p className={hint}>尚无操作记录。</p>}
  </div>;
}

export function Organization() {
  const [info, setInfo] = useState<OrgInfo>();
  const [username, setUsername] = useState('');
  const [path, setPath] = useState('');
  const [notice, setNotice] = useState('');
  async function load() {
    try { setInfo(await api.org()); } catch (e) { setNotice(message(e)); }
  }
  return <details className={box} onToggle={e => { if (e.currentTarget.open) void load(); }}>
    <summary className="cursor-pointer font-medium"><FolderTree size={16} className="mr-2 inline text-indigo-500" />组织架构与执行环境 · 平台管理</summary>
    {info && <>
      <p className={hint}>当前执行模式为 {info.runner}。部门路径最多六级，每人一个归属。组织关系不授予项目权限。</p>
      <form className="flex flex-wrap gap-2" onSubmit={async e => {
        e.preventDefault();
        if (!path.trim() && !confirm('确认清除该用户的部门归属？')) return;
        try { await api.assign(username, path); setNotice('部门归属已更新'); await load(); }
        catch (e) { setNotice(message(e)); }
      }}>
        <input className={input} aria-label="组织用户名" placeholder="已注册用户名" value={username} onChange={e => setUsername(e.target.value)} required />
        <input className={input + ' flex-1 basis-56'} aria-label="部门路径" placeholder="研发中心/研发一部/支付组" value={path} onChange={e => setPath(e.target.value)} maxLength={240} />
        <button className={primary} disabled={!username.trim()}>{path.trim() ? '保存归属' : '清除归属'}</button>
      </form>
      {[...new Set(info.members.map(m => m.path))].map(d => <div key={d} className={panel}>
        <strong>{d.split('/').join(' › ')}</strong>
        <div className="mt-1 flex flex-wrap gap-3">{info.members.filter(m => m.path === d).map(m =>
          <button key={m.username} className={link} onClick={() => { setUsername(m.username); setPath(d); }}>{m.username}</button>)}</div>
      </div>)}
      <details><summary className="cursor-pointer">最近的组织操作</summary><Log rows={info.audit.items} /></details>
    </>}
    {notice && <p role="status" className={hint}>{notice}</p>}
  </details>;
}

const states = { queued: '排队中', running: '生成中', paused: '已暂停', failed: '中断', cancelled: '已取消', completed: '草案已生成', stale: '输入已变化' };
function exportCases(job: QAJob) {
  const lines = [job.source_changed ? '# 历史草案 · 请重新生成' : '# 测试设计草案', '',
    '仅供人工评审，未执行测试。', '',
    job.source_changed ? '需求、验收标准或验证记录已变化。仅供追溯，请勿用作当前验收依据。' : '导出时已核对需求与验证记录。',
    '', '需求编号　' + job.rid, '', '任务编号　' + job.id, '',
    '任务状态　' + states[job.status] + ' · 已保存 ' + job.checkpoint + '/3 步', '',
    '最后更新　' + job.updated_at, '', '当前需求名称', '', '    ' + job.title.replace(/\s+/g, ' ')];
  for (const output of job.outputs) {
    lines.push('', '## ' + output.step + (output.fallback ? ' · 本地模板' : ' · AI 建议'), '');
    for (const c of output.items) lines.push(...[c.scenario, c.steps, c.expected].map((s, i) =>
      '    ' + ['场景　', '操作　', '预期　'][i] + s.replace(/\s+/g, ' ')), '');
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
  a.download = (job.source_changed ? 'Argus-QA-history-' : 'Argus-QA-') + job.id.slice(0, 8) + '.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function JobPanel({ project: p }: Props) {
  const [selected, setSelected] = useState<string[]>([]);
  const [jobs, setJobs] = useState<QAJob[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const load = useCallback(async () => {
    const key = ++seq.current;
    try {
      const data = await api.jobs(p.id);
      if (seq.current === key) setJobs(data);
    } catch (e) { if (seq.current === key) { setError(message(e)); setJobs([]); } }
  }, [p.id]);
  useEffect(() => { void load(); return () => { ++seq.current; }; }, [load]);
  const running = jobs.some(j => ['queued', 'running'].includes(j.status));
  useEffect(() => {
    if (running && !busy) {
      const timer = setInterval(load, 2500);
      return () => clearInterval(timer);
    }
  }, [load, running, busy]);
  async function submit(fn: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await fn(); setSelected([]); }
    catch (e) { setError(message(e)); }
    finally { await load(); setBusy(false); }
  }
  async function download(job: QAJob) {
    setBusy(true); setError('');
    const key = ++seq.current;
    try {
      const rows = await api.jobs(p.id);
      if (key !== seq.current) return;
      setJobs(rows);
      const fresh = rows.find(row => row.id === job.id);
      if (!fresh) { setError('任务已不在当前列表中，请核对共享状态。'); return; }
      if (fresh.source_changed && !job.source_changed) {
        setError('导出前发现输入已变化。请重新生成，或点「导出旧版」留档。');
        return;
      }
      exportCases(fresh);
    } catch (e) {
      if (key === seq.current) setError('暂时无法核对版本，未导出。' + message(e));
    } finally { setBusy(false); }
  }
  const mine = p.items.filter(r => r.own);
  const editable = !p.archived && p.role !== 'viewer';
  return <div className="space-y-4">
    <section className={box}>
      <h2 className="flex items-center gap-2 font-semibold"><Sparkles size={17} className="text-indigo-500" />批量生成测试用例与回归计划</h2>
      <p className={hint}>选择本人共享的需求，依次生成验收用例、边界与异常用例、回归计划。不同需求可并行。每条分三步，需求正文、任务标题、标准和前序场景会发给生效模型。未配置模型时使用本地模板。</p>
      {editable && mine.map(r => <label key={r.id} className={panel + ' flex items-center gap-2'}>
        <input type="checkbox" className="accent-indigo-600" checked={selected.includes(r.id)}
          disabled={busy || (!selected.includes(r.id) && selected.length >= 10)}
          onChange={e => setSelected(e.target.checked ? [...selected, r.id] : selected.filter(id => id !== r.id))} />
        <span className="min-w-0 flex-1">{r.title}</span><span className={hint}>{r.tasks.length} 项任务</span>
      </label>)}
      {!editable || !mine.length ? <p>请在未归档项目中共享本人需求后使用。</p> :
        <button disabled={busy || !selected.length} className={primary} onClick={() => submit(() => api.startJobs(p.id, selected))}>生成草案 · {selected.length} / 10</button>}
      <p className={hint}>仅本人可查最近 40 项。暂停保留已完成步骤，正在调用的模型仍可能计费。恢复时重做未完成步骤。撤下需求会删除对应任务，请先导出。</p>
    </section>
    <div className="flex items-center justify-between"><h2 className="font-semibold">我的任务</h2><button className={link} disabled={busy} onClick={() => { setError(''); void load(); }}>刷新任务</button></div>
    {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
    {jobs.map(j => <section className={box} key={j.id}>
      <div className="flex flex-wrap items-center gap-3"><strong className="min-w-0 flex-1 basis-40">{j.title}</strong>
        <span className={hint}>{states[j.status]} · {j.checkpoint} / 3 · {formatDateTime(j.updated_at)}</span>
        {editable && (['queued', 'running'].includes(j.status) ? ['pause', 'cancel'] as const :
          ['failed', 'paused'].includes(j.status) ? (j.source_changed ? ['cancel'] as const : ['resume', 'cancel'] as const) : [] as const).map(a =>
          <button key={a} className={link} disabled={busy} onClick={() => submit(() => api.control(p.id, j.id, a))}>
            {{ pause: '暂停', resume: '恢复', cancel: '取消' }[a]}</button>)}
        {!!j.outputs.length && <button className={secondary} disabled={busy} onClick={() => download(j)}><Download size={14} />{j.source_changed ? '导出旧版' : '导出用例'}</button>}
      </div>
      {j.source_changed && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
        需求或验证记录已变化，旧版仅供追溯。{j.status === 'paused' ? '请取消暂停中的旧任务，再重新生成。' : '请按当前需求重新生成。'}
      </p>}
      <div className="grid grid-cols-3 gap-1">{[0, 1, 2].map(i => <div key={i} className={'h-1 rounded ' + (i < j.checkpoint ? 'bg-indigo-500' : 'bg-slate-200 dark:bg-zinc-700')} />)}</div>
      {j.error && <p>{j.error}</p>}
      {j.outputs.map(part => <details key={part.step} className={panel}>
        <summary className="cursor-pointer">{part.step} · {part.items.length} 条 · {part.fallback ? '本地模板' : 'AI 草案'} · 未执行</summary>
        {part.items.map((c, i) => <div key={i} className="mt-3 space-y-1 text-sm">
          <strong>{i + 1}. {c.scenario}</strong><p>操作　{c.steps}</p><p>预期　{c.expected}</p>
        </div>)}
      </details>)}
    </section>)}
  </div>;
}

export function Knowledge({ project: p }: Props) {
  const [history, setHistory] = useState(false);
  const [q, setQ] = useState('');
  const [data, setData] = useState<ProjectAnswer>();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');
  async function search(ai: boolean) {
    setWaiting(true); setError(''); setData(undefined);
    try { setData(await api.ask(p.id, q, ai, history)); } catch (e) { setError(message(e)); }
    finally { setWaiting(false); }
  }
  return <section className={box}>
    <h3 className="flex items-center gap-2 font-semibold"><BookOpen size={16} />项目知识检索</h3>
    <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void search(false); }}>
      <input aria-label="项目知识问题" maxLength={300} className={input + ' flex-1 basis-48'} placeholder="例如，分页上限是如何决定的？" value={q}
        disabled={waiting} onChange={e => { setQ(e.target.value); setData(undefined); }} />
      <button className={secondary} disabled={!q.trim() || waiting}>查找原文</button>
      {p.role === 'owner' && !p.archived && <button type="button" className={primary} disabled={!q.trim() || waiting}
        onClick={() => { if (confirm('将问题和最多四条命中的项目资料摘录发给当前模型，可能产生费用。确认继续？')) void search(true); }}>AI 引用回答</button>}
    </form>
    <label className={hint + ' flex items-center gap-2'}><input type="checkbox" checked={history} disabled={waiting}
      onChange={e => { setHistory(e.target.checked); setData(undefined); }} />包含已替换的历史版本。默认只检索当前规范和决策。</label>
    {error && <p role="alert">{error}</p>}
    {waiting && <p>检索中…</p>}
    {data && <>
      {!data.sources.length ? <p>未命中项目资料，试试关键词。</p> :
        data.fallback ? <p className={hint}>本地检索结果 · 未使用模型结论</p> :
          <p className={panel}>{data.answer}　来源 {data.citations.map(i => '[' + i + ']').join(' ')}</p>}
      {data.sources.map((s, i) => <details key={s.id}><summary className="cursor-pointer">[{i + 1}] {s.title}{s.superseded_version && <b className="text-amber-600"> · 已替换 v{s.superseded_version}</b>}</summary><p className="mt-1 whitespace-pre-line">{s.body}</p></details>)}
    </>}
  </section>;
}

export function Versions({ project: p, note, run, busy }: Actions & { note: TeamProject['notes'][number] }) {
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body);
  const [edit, setEdit] = useState(false);
  const [history, setHistory] = useState<NoteHistory>();
  const [error, setError] = useState('');
  return <div className="mt-2 space-y-2">
    <div className="flex gap-4">
      {note.own && !p.archived && p.role !== 'viewer' && <button className={link} onClick={() => setEdit(!edit)}>{edit ? '取消修订' : '修订'}</button>}
      {note.version > 1 && <button className={link} onClick={async () => {
        try { setHistory(history ? undefined : await api.history(p.id, note.id)); }
        catch (e) { setError(message(e)); }
      }}>{history ? '收起' : '版本历史'}</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {edit && <form className="grid gap-2" onSubmit={async e => {
      e.preventDefault(); if (await run(() => api.revise(p.id, note, title, body))) setEdit(false);
    }}>
      <input aria-label="修订标题" className={input} value={title} maxLength={100} onChange={e => setTitle(e.target.value)} />
      <textarea aria-label="修订正文" className={input} value={body} rows={4} maxLength={4000} onChange={e => setBody(e.target.value)} />
      <button className={primary} disabled={busy || !title.trim() || !body.trim()}>保存新版本</button>
    </form>}
    {history?.map(h => <div key={h.version} className={panel + ' text-sm'}>
      <strong>v{h.version} · {h.title}</strong><p className="whitespace-pre-line">{h.body}</p>
      <p className={hint}>{formatDateTime(h.superseded_at)} 被替换</p>
    </div>)}
  </div>;
}

const channels: Record<string, string> = { feishu: '飞书', dingtalk: '钉钉', wecom: '企业微信' };

export function Operations({ project: p, run, busy }: Actions) {
  const [audit, setAudit] = useState<AuditPage>();
  const [preview, setPreview] = useState<BotPreview>();
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);
  const owner = p.role === 'owner';
  const load = useCallback(async (before = 0) => {
    try {
      const data = await api.audit(p.id, before);
      setAudit(prev => ({ more: data.more, items: [...(before && prev ? prev.items : []), ...data.items] }));
    } catch (e) { setNotice(message(e)); }
  }, [p.id]);
  useEffect(() => { if (owner) void load(); }, [owner, p.archived, load]);
  return <div className="space-y-4">
    <section className={box}>
      <h2 className="font-semibold">GitHub Actions</h2>
      <p className={hint}>项目 ID　<span className="select-all break-all font-mono">{p.id}</span></p>
      {p.ci.source ? <>
        <p className={panel + ' break-all'}>{p.ci.source}　·　{p.ci.stamp || '等待工作流事件'}</p>
        <p className={hint}>{p.ci.verify_live ? '已开启实时核对。提交、验收和门禁评估时会重新检查分支与最新工作流。' :
          '当前依据已收到的事件。若存在漏报，需人工核对分支，也可由管理员启用 verify_live。'}</p>
        <p>已绑定 {p.ci.watched.length} 条需求。作者在交付总览展开需求，选择「绑定 CI」。跟踪指定分支的最新工作流，每次新运行都要复验。请先核对实际提交范围。</p>
        {!!p.ci.outdated.length && <p className="text-amber-600">工作流配置已变化，请解除旧绑定后重新确认。</p>}
      </> : <p className={hint}>尚未配置。请平台管理员按项目 ID 设置 PROJECT_CONNECTIONS，订阅 workflow_run 事件。</p>}
    </section>
    {!owner && <p className={hint}>群通知、项目归档与操作审计由项目负责人管理。</p>}
    {owner && <>
      {!p.archived && <section className={box}>
        <h2 className="font-semibold">群机器人 · 晨会简报</h2>
        <p className={hint}>仅发送项目短编号、计数和规则建议。仅在确认后发送一次。未配置渠道需管理员在服务端添加。</p>
        <div className="flex flex-wrap gap-2">{Object.entries(channels).map(([k, name]) =>
          <button key={k} className={secondary} disabled={sending || !p.channels.includes(k)} onClick={async () => {
            setPreview(undefined); setNotice(''); setSending(true);
            try { setPreview(await api.preview(p.id, k)); }
            catch (e) { setNotice(message(e)); }
            finally { setSending(false); }
          }}>{name} · {p.channels.includes(k) ? '预览' : '未配置'}</button>)}</div>
        {preview && <>
          <pre className={panel + ' whitespace-pre-line text-sm'}>{preview.text}</pre>
          <button className={primary} disabled={sending} onClick={async () => {
            if (!confirm('确认将预览内容发送到本项目配置的' + channels[preview.channel] + '群？')) return;
            setSending(true);
            try { await api.send(p.id, preview); setNotice('机器人已返回成功回执'); }
            catch (e) { setNotice(message(e)); }
            finally { setPreview(undefined); setSending(false); void load(); }
          }}>确认发送到{channels[preview.channel]}</button>
        </>}
      </section>}
      {notice && <p role="status" className={box}>{notice}</p>}
      <section className={box}>
        <div className="flex items-center justify-between"><h2 className="font-semibold">权限与操作审计</h2><button className={link} onClick={() => load()}>刷新审计</button></div>
        {audit && <Log rows={audit.items} />}
        {audit?.more && <button className={link} onClick={() => load(audit.items[audit.items.length - 1].id)}>更早的记录</button>}
      </section>
      <section className={box}>
        <h2 className="font-semibold">项目归档</h2>
        <p className={hint}>归档会暂停 AI 任务，关闭新增共享、内容编辑和群通知。保留查阅、撤权和已有数据同步。恢复后需手动继续任务。</p>
        <button disabled={busy} className={secondary} onClick={() => {
          if (confirm(p.archived ? '恢复项目协作？' : '确认归档项目并暂停 AI 任务？')) void run(() => api.archive(p.id, !p.archived));
        }}>{p.archived ? '恢复项目' : '归档项目'}</button>
      </section>
    </>}
  </div>;
}
