import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, ArrowRight, BookOpen, Check, ClipboardList, Download, FolderKanban,
  Plus, RefreshCw, Share2, Sparkles, Users, X,
} from 'lucide-react';
import { projectsApi as api, requirementsApi } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { Organization, Knowledge, Versions, Operations, JobPanel } from './ProjectTools';
import { formatDateTime } from '../lib/utils';
import type { RequirementListResponse, RequirementSummary } from '../types';
import type {
  MeetingAdvice, MemberRole, NoteKind, ProjectCard, SharedRequirement, SharedTask, TeamProject,
} from '../types/project';

const card = 'rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]';
const muted = 'text-xs leading-5 text-slate-500 dark:text-zinc-400';
const field = 'min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-indigo-400 dark:border-zinc-700 dark:bg-zinc-900';
const action = 'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ';
const primary = action + 'bg-indigo-600 text-white hover:bg-indigo-700';
const secondary = action + 'border border-slate-200 hover:bg-slate-50 dark:border-zinc-700 dark:hover:bg-zinc-800';
const link = 'text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-300';
const danger = 'text-xs text-rose-700 hover:underline dark:text-rose-300';
const label = 'inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300';
const roleNames = { owner: '负责人', editor: '协作者', viewer: '只读' };
const kinds = { standard: '团队规范', decision: '项目决策' };
const tabNames = { overview: '交付总览', jobs: 'AI 任务', notes: '规范与决策', members: '成员管理', ops: '集成与审计' };
const message = (e: unknown) => e instanceof Error ? e.message : '操作失败，请重试';
type Controls = { project: TeamProject; busy: boolean; run: (operation: () => Promise<unknown>) => Promise<boolean> };

function Notice({ error }: { error: string }) {
  return error ? <div role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800 dark:bg-rose-950 dark:text-rose-200">{error}</div> : null;
}

export function ProjectsPage() {
  const { id } = useParams();
  const [query] = useSearchParams();
  const rid = query.get('share') || '';
  return <div className="mx-auto max-w-6xl space-y-5 break-words">
    {id ? <Space key={id + rid} id={id} rid={rid} /> : <Index rid={rid} />}
  </div>;
}

function Index({ rid }: { rid: string }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [list, setList] = useState<ProjectCard[]>();
  const [name, setName] = useState('');
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = (id: string) => '/projects/' + id + (rid ? '?share=' + encodeURIComponent(rid) : '');
  useEffect(() => {
    let active = true;
    api.list().then(rows => { if (active) setList(rows); }).catch(e => { if (active) setError(message(e)); });
    return () => { active = false; };
  }, []);
  return <>
    <div>
      <h1 className="text-xl font-semibold">项目空间</h1>
      <p className={muted + ' mt-1'}>把同一版本的需求、测试结果和团队决策放在一起。这里只显示你已加入的项目。</p>
    </div>
    <Notice error={error} />
    {user?.role === 'admin' && !rid && <Organization />}
    {rid && <p className={label}>选择要共享到的项目，核对需求后再确认。只读及归档项目无法接收共享。</p>}
    <div className="grid items-start gap-5 lg:grid-cols-[1fr_320px]">
      <section className="min-w-0 space-y-3">
        {list?.map(p => <Link className={card + ' block p-5 transition hover:border-indigo-400'} key={p.id} to={path(p.id)}>
          <div className="flex items-center gap-3">
            <span className="rounded-xl bg-indigo-50 p-2 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300"><FolderKanban size={22} /></span>
            <h2 className="min-w-0 flex-1 font-semibold">{p.name}</h2>
            {p.archived && <span className={muted}>已归档</span>}<span className={label}>{roleNames[p.role]}</span><ArrowRight size={16} />
          </div>
          {p.summary && <p className="mt-3 line-clamp-2 text-sm">{p.summary}</p>}
          <p className={muted + ' mt-3'}>{p.members} 位成员　·　{p.shared} 条共享需求　·　项目编号 {p.id.slice(0, 8)}</p>
        </Link>)}
        {!list && !error && <p className={muted}>正在读取项目…</p>}
        {list?.length === 0 && <div className={card + ' space-y-3 p-6'}>
          <h2 className="font-semibold">从一次迭代开始</h2>
          {['创建项目，按用户名添加已注册成员。', '在需求工厂选一条需求，确认共享范围。', '晨会时点开提醒，找到待办任务和验收人。'].map((s, i) =>
            <p key={s} className="text-sm"><span className={label + ' mr-2'}>{i + 1}</span>{s}</p>)}
          <p className={muted}>同事已建好项目时，请负责人将你的用户名加入成员列表。</p>
        </div>}
      </section>
      <form className={card + ' grid min-w-0 gap-3 p-5'} onSubmit={async e => {
        e.preventDefault(); setBusy(true); setError('');
        try { navigate(path((await api.create(name.trim(), summary.trim())).id)); }
        catch (e) { setError(message(e)); setBusy(false); }
      }}>
        <h2 className="font-semibold">新建项目</h2>
        <input aria-label="项目名称" required maxLength={80} className={field} value={name} onChange={e => setName(e.target.value)} placeholder="项目名称，例如订单中心" />
        <textarea aria-label="项目目标" maxLength={500} className={field} rows={3} value={summary} onChange={e => setSummary(e.target.value)} placeholder="写下本次迭代的目标（选填）" />
        <button className={primary} disabled={busy || !name.trim()}><Plus size={16} />创建项目</button>
        <p className={muted}>你将成为负责人。新项目默认只有你，个人数据不会自动加入。</p>
      </form>
    </div>
  </>;
}

function Space({ id, rid }: { id: string; rid: string }) {
  const [project, setProject] = useState<TeamProject>();
  const [tab, setTab] = useState<keyof typeof tabNames>('overview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sharing, setSharing] = useState(!!rid);
  const navigate = useNavigate();
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const key = ++seq.current;
    try {
      const data = await api.get(id);
      if (seq.current === key) { setProject(data); setError(''); }
    } catch (e) {
      if (seq.current === key) { setProject(undefined); setError(message(e)); }
    }
  }, [id]);
  useEffect(() => {
    void refresh();
    const visible = () => { if (document.visibilityState === 'visible') void refresh(); };
    const timer = window.setInterval(visible, 60000);
    window.addEventListener('focus', visible);
    return () => { ++seq.current; clearInterval(timer); window.removeEventListener('focus', visible); };
  }, [refresh]);
  async function run(operation: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await operation(); await refresh(); return true; }
    catch (e) { await refresh(); setError(message(e)); return false; }
    finally { setBusy(false); }
  }
  function closeShare() {
    if (rid) navigate('/projects/' + id, { replace: true });
    setSharing(false);
  }
  const tabs = [
    ['overview', ClipboardList], ['jobs', Sparkles], ['notes', BookOpen], ['members', Users], ['ops', FolderKanban],
  ] as const;
  return <>
    <div className="flex items-center justify-between">
      <Link className={link + ' inline-flex items-center gap-1'} to="/projects"><ArrowLeft size={14} />全部项目</Link>
      <button className={link + ' flex items-center gap-1'} onClick={refresh} disabled={busy}><RefreshCw size={13} />刷新</button>
    </div>
    <Notice error={error} />
    {!project && !error && <p className={muted}>正在读取项目…</p>}
    {project && <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 text-xl font-semibold">{project.name}</h1>
            <span className={label}>{roleNames[project.role]}</span>
          </div>
          {project.summary && <p className="mt-1 whitespace-pre-line text-sm text-slate-600 dark:text-zinc-400">{project.summary}</p>}
        </div>
        {project.archived ? <span className={label}>已归档 · 保留查阅和撤权</span> :
          project.role !== 'viewer' && <button className={primary} onClick={() => { setTab('overview'); setSharing(true); }}><Share2 size={15} />共享需求</button>}
      </header>
      <nav className="flex flex-wrap gap-x-5 border-b border-slate-200 dark:border-zinc-800">
        {tabs.map(([key, Icon]) => <button key={key} onClick={() => setTab(key)}
          className={'flex items-center gap-1.5 border-b-2 pb-3 pt-1 text-sm font-medium ' + (tab === key ? 'border-indigo-600 text-indigo-600 dark:text-indigo-300' : 'border-transparent text-slate-500 dark:text-zinc-400')}>
          <Icon size={15} />{tabNames[key]}{(key === 'members' || key === 'notes') && ' ' + project[key].length}
        </button>)}
      </nav>
      {tab === 'overview' && <>
        {sharing && !project.archived && (project.role === 'viewer' ? <p className={muted}>只读成员无法共享需求，请联系项目负责人调整角色。</p>
          : <Share project={project} run={run} busy={busy} rid={rid} close={closeShare} />)}
        <Overview project={project} run={run} busy={busy} />
      </>}
      {tab === 'notes' && <Notes project={project} run={run} busy={busy} />}
      {tab === 'members' && <Members project={project} run={run} busy={busy} />}
      {tab === 'jobs' && <JobPanel project={project} />}
      {tab === 'ops' && <Operations project={project} run={run} busy={busy} />}
    </>}
  </>;
}

function Share({ project, run, busy, rid, close }: Controls & { rid: string; close: () => void }) {
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<RequirementListResponse>();
  const [selected, setSelected] = useState<Pick<RequirementSummary, 'title' | 'id' | 'description' | 'task_count'>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      try {
        if (rid) {
          const req = await requirementsApi.get('user', rid);
          if (active) setSelected({ id: req.id, title: req.title, description: req.description, task_count: req.tasks.length });
        } else {
          const result = await requirementsApi.list('user', { q, offset, limit: 6 });
          if (active) setPage(result);
        }
      } catch (e) { if (active) setError(message(e)); }
    }, rid ? 0 : 200);
    return () => { active = false; clearTimeout(timer); };
  }, [rid, q, offset]);
  const shared = (id: string) => project.items.some(row => row.id === id);
  return <section className={card + ' space-y-3 p-5 ring-1 ring-indigo-300'}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="font-semibold">共享我的需求</h2><button aria-label="关闭共享面板" onClick={close}><X size={18} /></button>
    </div>
    <Notice error={error} />
    <p className={muted}>项目编号 {project.id.slice(0, 8)}　·　当前成员 {project.members.map(m => m.username).join('、')}</p>
    {selected ? <>
      <p className="text-sm font-medium">{selected.title} · {selected.task_count} 项任务</p>
      <p className={muted + ' max-h-32 overflow-y-auto whitespace-pre-line'}>{selected.description || '未填写说明'}</p>
      <p className="text-sm leading-6">当前及后续成员都能看到需求标题、全文、优先级、作者、阶段，以及任务标题、验收标准、项目内执行人、期限、测试和验收状态、最新审查结论与高危问题数。后续变更会同步。</p>
      <p className={muted}>实现代码、测试日志、差异和交接凭证不会随之共享。请先检查文字中有无敏感信息。撤下无法收回已导出的副本。</p>
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={busy || shared(selected.id)} onClick={async () => {
          if (await run(() => api.share(project.id, selected.id, true))) close();
        }}><Check size={16} />{shared(selected.id) ? '已共享' : '确认共享'}</button>
        <Link className={secondary} to={'/requirements/' + selected.id}>检查全文与任务</Link>
        <button className={secondary} onClick={close}>取消</button>
      </div>
    </> : !rid && <>
      <div className="flex flex-wrap items-center gap-3">
        <input aria-label="搜索我的需求" className={field + ' flex-1'} value={q} maxLength={120} placeholder="搜索我的需求" onChange={e => { setQ(e.target.value); setOffset(0); setError(''); }} />
        <Link to="/requirements" className={link}>去创建需求 ↗</Link>
      </div>
      {page?.items.map(item => <button key={item.id} className="flex w-full items-center justify-between gap-3 text-left text-sm disabled:opacity-50" disabled={shared(item.id)} onClick={() => setSelected(item)}>
        <span className="min-w-0">{item.title}</span><span className={link + ' shrink-0'}>{shared(item.id) ? '已共享' : '选择'}</span>
      </button>)}
      {page?.total === 0 && <p className={muted}>没有匹配的个人需求。</p>}
      {page && page.total > 6 && <div className="flex gap-3">
        <button className={secondary} disabled={!offset} onClick={() => setOffset(offset - 6)}>上一页</button>
        <button className={secondary} disabled={offset + 6 >= page.total} onClick={() => setOffset(offset + 6)}>下一页</button>
      </div>}
    </>}
  </section>;
}

function Members({ project: p, run, busy }: Controls) {
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<MemberRole>('viewer');
  const owner = p.role === 'owner';
  const navigate = useNavigate();
  return <section className={card + ' space-y-4 p-5'}>
    <div>
      <h2 className="font-semibold">项目成员 · {p.members.length}</h2>
      <p className={muted + ' mt-1'}>只读成员可阅读和导出简报。协作者还可以共享自己的需求、发布项目规范和决策。负责人管理成员和共享内容。</p>
    </div>
    {owner && !p.archived && <form className="flex flex-wrap gap-2" onSubmit={async e => {
      e.preventDefault();
      if (await run(() => api.add(p.id, username.trim(), role))) { setUsername(''); setRole('viewer'); }
    }}>
      <input aria-label="注册用户名" className={field + ' flex-1 basis-44'} required value={username} onChange={e => setUsername(e.target.value)} maxLength={64} placeholder="输入已注册的用户名" />
      <select aria-label="成员角色" className={field} value={role} onChange={e => setRole(e.target.value as MemberRole)}>
        <option value="viewer">只读</option><option value="editor">协作者</option>
      </select>
      <button disabled={busy || !username.trim()} className={primary}><Plus size={14} />添加成员</button>
    </form>}
    <div className="divide-y divide-slate-100 dark:divide-zinc-800">
      {p.members.map(m => <div key={m.id} className="flex flex-wrap items-center gap-3 py-4">
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-sm font-semibold dark:bg-zinc-800">{m.username[0].toUpperCase()}</span>
          <span className="min-w-0 text-sm font-medium">{m.username}{m.me && '（我）'}{!m.active && ' · 已停用'}
            {m.department && <span className={muted + ' block'}>{m.department}</span>}</span>
          <span className={label + ' shrink-0'}>{roleNames[m.role]}</span>
        </div>
        {owner && !p.archived && !m.me && <>
          <button disabled={busy} className={link} onClick={() => {
            if (m.role === 'editor' && !confirm('改为只读将撤下该成员共享的全部需求，解除对应 CI 绑定并删除项目测试草案。确认更改？')) return;
            void run(() => api.role(p.id, m.id, m.role === 'viewer' ? 'editor' : 'viewer'));
          }}>{m.role === 'viewer' ? '设为协作者' : '改为只读'}</button>
          {m.role === 'editor' && m.active && <button disabled={busy} className={link} onClick={() => {
            if (confirm('确认将项目移交给 ' + m.username + '？你将成为协作者。')) void run(() => api.transfer(p.id, m.id));
          }}>移交负责人</button>}
        </>}
        {m.role !== 'owner' && (owner || m.me) && <button disabled={busy} className={danger} onClick={async () => {
          if (!confirm('确认' + (m.me ? '退出项目' : '移除 ' + m.username) + '？该成员的共享需求和 CI 绑定将撤下，项目测试草案将删除。已发布的规范和决策保留，任务分配需另行调整。')) return;
          const ok = await run(() => api.remove(p.id, m.id));
          if (ok && m.me) navigate('/projects', { replace: true });
        }}>{m.me ? '退出项目' : '移除'}</button>}
      </div>)}
    </div>
    <p className={muted}>成员加入即可查看已有共享内容。移除成员不会取消其单独获得的任务权限，也无法回收已下载文件。负责人退出前需先移交。</p>
  </section>;
}

function Notes({ project: p, run, busy }: Controls) {
  const [kind, setKind] = useState<NoteKind>('standard');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [q, setQ] = useState('');
  const notes = p.notes.filter(n => [n.title, n.body, n.author, kinds[n.kind]].join(' ').toLowerCase().includes(q.trim().toLowerCase()));
  return <div className="space-y-4">
    <Knowledge project={p} />
    {p.role !== 'viewer' && !p.archived && <form className={card + ' grid gap-3 p-5'} onSubmit={async e => {
      e.preventDefault();
      if (await run(() => api.publish(p.id, kind, title, body))) { setTitle(''); setBody(''); }
    }}>
      <div className="flex flex-wrap gap-2">
        <select aria-label="记录类型" className={field} value={kind} onChange={e => setKind(e.target.value as NoteKind)}>
          <option value="standard">团队规范</option><option value="decision">项目决策</option>
        </select>
        <input aria-label="记录标题" className={field + ' flex-1 basis-44'} maxLength={100} required placeholder="标题，例如分页参数约定" value={title} onChange={e => setTitle(e.target.value)} />
      </div>
      <textarea aria-label="记录内容" className={field} rows={4} required maxLength={4000} value={body} onChange={e => setBody(e.target.value)} placeholder="说明适用范围、约定或决策依据，以及如何验证。" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={muted}>所有项目成员可读。退出后保留，不自动注入模型。请勿填写密钥。</span>
        <button className={primary} disabled={busy || !title.trim() || !body.trim()}>发布记录</button>
      </div>
    </form>}
    <input aria-label="搜索项目记录" placeholder="搜索规范、决策或发布人" className={field + ' w-full'} value={q} onChange={e => setQ(e.target.value)} />
    {!notes.length && <p className={muted}>暂无匹配的项目记录。</p>}
    {notes.map(n => <article className={card + ' p-5'} key={n.id}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={label}>{kinds[n.kind]}</span><h3 className="min-w-0 flex-1 font-medium">{n.title}</h3>
        {!p.archived && (p.role === 'owner' || (n.own && p.role === 'editor')) && <button className={danger} disabled={busy} onClick={() => {
          if (confirm('确认删除这条项目记录及全部历史版本？')) void run(() => api.deleteNote(p.id, n.id));
        }}>删除</button>}
      </div>
      <p className="my-3 whitespace-pre-line text-sm leading-6">{n.body}</p>
      <p className={muted}>{n.author} · {formatDateTime(n.created_at)} · v{n.version}</p>
      <Versions project={p} note={n} run={run} busy={busy} key={n.version} />
    </article>)}
  </div>;
}

function testText(t: SharedTask) {
  if (t.mode === 'blocked') return '运行未完成';
  if (t.test === 'not_run') return '未测试';
  const mode = t.mode === 'sandbox' ? '沙盒实测' : t.mode === 'static' ? '静态校验' : t.mode === 'static_fallback' ? '降级静态校验' : '模式未知';
  return mode + (t.test === 'passed' ? '通过' : '失败');
}

function reviewText(r: SharedRequirement['review']) {
  if (!r) return '暂无关联审查';
  const verdict = r.status === 'failed' ? '失败' : r.status !== 'completed' ? '处理中' :
    r.verdict === 'request_changes' ? '需修改' : r.verdict === 'approve' ? '通过' : '已完成';
  const manual = r.manual === 'approved' ? '人工已批准' : r.manual === 'rejected' ? '人工已驳回' : '尚未批准';
  return (r.fallback ? '降级审查' : '审查') + ' · ' + verdict + ' · ' + manual + ' · 未关闭高危 ' + r.high;
}

const handoffs = { self: '自领', unassigned: '未分配', pending: '待提交', submit: '待验收', accept: '已验收', stale: '需复验', blocked: '有阻塞', return: '已退回' };

function exportBrief(p: TeamProject) {
  // Render all authored text as indented literal lines in Markdown.
  const literal = (s: string) => '    ' + s.replace(/\s+/g, ' ');
  const s = p.stats;
  const lines = [
    '# 项目晨会', '', literal(p.name), '', formatDateTime(p.as_of) + ' · 全部共享需求，提醒可能重叠。仅限授权成员，请勿外传。',
    '', '需求 ' + s.requirements + ' · 任务 ' + s.tasks + ' · 沙盒实测通过 ' + s.measured + ' · 双人验收 ' + s.accepted + '/' + s.paired,
    '', '## 建议议程', '', ...p.agenda.map(a => '- ' + a.label + ' × ' + a.count + '　' + a.action),
    '', '## 逐项核对', '',
  ];
  for (const item of p.items) {
    lines.push(literal(item.title + ' ｜ ' + item.owner + ' ｜ ' + item.stage + ' ｜ ' + reviewText(item.review)),
      ...item.tasks.map(t => literal('· ' + [t.title, t.assignee || '未分配', t.due || '未设期限',
        t.completed ? '已完成' : '未完成', testText(t), t.assignee && handoffs[t.handoff],
        ...t.signals.filter(key => key !== handoffs[t.handoff] && key !== testText(t))].filter(Boolean).join(' ｜ '))), '');
  }
  lines.push('此清单不代表发布批准，请另行核对 CI、变更版本和质量门禁。');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
  a.download = 'Argus-' + p.id.slice(0, 8) + '-项目晨会.md';
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function Overview({ project: p, run, busy }: Controls) {
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [advice, setAdvice] = useState<MeetingAdvice>();
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState('');
  const s = p.stats;
  const active = p.agenda.find(a => a.label === filter);
  const visible = p.items.filter(r => (!active || r.labels.includes(filter)) &&
    [r.title, r.owner, ...r.tasks.flatMap(t => [t.title, t.assignee])].join(' ').toLowerCase().includes(query.toLowerCase().trim()));
  const metrics = [
    ['共享需求', s.requirements, '来自项目成员'],
    ['任务总数', s.tasks, '含未分配任务'],
    ['沙盒实测通过', s.tasks ? s.measured + ' / ' + s.tasks : '—', '仅统计最近一次测试'],
    ['双人验收通过', s.paired ? s.accepted + ' / ' + s.paired : '—', '仅计当前分配和版本'],
  ];
  if (!s.requirements) return <section className={card + ' space-y-3 px-5 py-10 text-center'}>
    <FolderKanban className="mx-auto text-indigo-500" size={32} />
    <h2 className="font-medium">项目还没有共享需求</h2>
    <p className={muted}>{p.role === 'viewer' ? '请协作者选择一条自己的需求共享到这里。' : '点击上方「共享需求」选择已有需求，或先在需求工厂创建一条。'}</p>
    {p.role !== 'viewer' && <Link to="/requirements" className={link}>前往需求工厂 →</Link>}
  </section>;
  return <>
    <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {metrics.map(([name, value, detail]) => <div key={name} className={card + ' p-4'}>
        <h2 className="text-sm font-medium">{name}</h2>
        <p className="my-1 text-2xl font-semibold tabular-nums">{value}</p>
        <p className={muted}>{detail}</p>
      </div>)}
    </section>
    <section className={card + ' space-y-3 p-5'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">项目晨会</h2>
          <p className={muted + ' mt-1'}>{formatDateTime(p.as_of)} · 覆盖全部共享需求。各提醒可能重叠，点击可筛选。</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {p.role === 'owner' && !p.archived && <button className={secondary} disabled={thinking} onClick={async () => {
            setThinking(true); setError(''); setAdvice(undefined);
            try { setAdvice(await api.advice(p.id)); }
            catch (e) { setError(message(e)); }
            finally { setThinking(false); }
          }}><Sparkles size={15} className="text-indigo-500" />{thinking ? '生成中…' : 'AI 议程建议'}</button>}
          <button className={secondary} title="导出全部共享需求的简报，请勿外传" onClick={() => exportBrief(p)}><Download size={15} />导出简报</button>
        </div>
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        {p.agenda.map(a => <button key={a.label} aria-pressed={a.label === active?.label} onClick={() => {
          setFilter(active?.label === a.label ? '' : a.label); setQuery('');
        }} className={'flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs transition hover:border-indigo-400 ' +
          (a.label === active?.label ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/10' : 'border-slate-100 bg-slate-50 dark:border-zinc-800 dark:bg-zinc-900')}>
          <b className="font-semibold">{a.label} · {a.count}</b><span className={muted}>{a.action}</span>
        </button>)}
      </div>
      {!p.agenda.length && <p className="text-sm">暂无规则提醒。发布前仍需核对 CI 和质量门禁。</p>}
      <Notice error={error} />
      {p.role === 'owner' && !p.archived && <>
        <p className={muted}>点击 AI 议程建议仅向当前模型发送汇总数字，可能消耗配额。建议仅你可见，不写入简报或门禁。</p>
        {advice && <div className="rounded-lg bg-indigo-50 p-4 text-sm leading-6 dark:bg-indigo-500/10">
          <p className="font-semibold">{advice.fallback ? '本地规则建议' : 'AI 建议 · 请人工核对'} · {formatDateTime(advice.as_of)}</p>
          <ol className="ml-5 mt-1 list-decimal">{advice.suggestions.map((a, i) => <li key={i}>{a}</li>)}</ol>
        </div>}
      </>}
    </section>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-semibold">共享需求 · {visible.length} {active && <button className={label} onClick={() => setFilter('')}>{filter}<X size={12} /></button>}</h2>
      <input aria-label="搜索共享需求" className={field + ' w-full sm:w-72'} placeholder="搜索需求、任务或成员" value={query} onChange={e => setQuery(e.target.value)} />
    </div>
    {!visible.length && <p className={muted}>没有符合条件的需求。</p>}
    <div className="space-y-3">
      {visible.map(r => <details key={r.id + (active?.label || '')} open={active ? true : undefined} className={card}>
        <summary className="cursor-pointer p-4 text-sm font-semibold">
          {r.title}
          <span className={muted + ' ml-2 font-normal'}>{r.owner}　·　{r.stage}　·　{r.tasks.length} 项任务　·　{{ high: '高', medium: '中', low: '低' }[r.priority]}优先级</span>
          <div className="mt-2 flex flex-wrap items-center gap-2 font-normal">
            {r.labels.map(k => <span className={label} key={k}>{k}</span>)}
            <span className={muted}>{reviewText(r.review)}</span>
            {p.ci.watched.includes(r.id) && <span className={label}>CI · {p.ci.outdated.includes(r.id) ? '配置已变更' : p.ci.state}</span>}
          </div>
        </summary>
        <div className="space-y-3 border-t border-slate-100 p-4 dark:border-zinc-800">
          {r.description && <p className="whitespace-pre-line text-sm leading-6">{r.description}</p>}
          {r.tasks.map(t => <div key={t.id} className={'rounded-lg p-3 ' + (active && t.signals.includes(filter) ? 'bg-indigo-50 dark:bg-indigo-500/10' : 'bg-slate-50 dark:bg-zinc-900')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 text-sm font-medium">{t.title}</span>
              {t.participant && <Link to={'/handoffs/' + t.id} className={link}>查看交接 ↗</Link>}
            </div>
            <p className={muted + ' mt-1'}>{[t.assignee || '未分配', t.due || '未设截止日', t.completed ? '已完成' : '未完成',
              testText(t), t.assignee && handoffs[t.handoff], t.signals.includes('已逾期') && '已逾期'].filter(Boolean).join('　·　')}</p>
            {!!t.criteria.length && <ul className="ml-4 mt-2 list-disc text-xs leading-5">{t.criteria.map((c, i) => <li key={i}>{c}</li>)}</ul>}
          </div>)}
          <div className="flex flex-wrap gap-4">
            {r.own && <Link className={link} to={'/requirements/' + r.id}>进入需求工厂 →</Link>}
            {r.own && !p.archived && (p.ci.source || p.ci.watched.includes(r.id)) && <button className={link} disabled={busy} onClick={() => {
              const enable = !p.ci.watched.includes(r.id);
              if (confirm((enable ? '绑定 ' + p.ci.source + '。该分支每次运行都会更新凭证，需成功后才能验收和放行。交接双方将看到提交号。' : '解除 CI 绑定。') + '现有验收将过期，确认继续？')) {
                void run(() => api.watch(p.id, r.id, enable));
              }
            }}>{p.ci.watched.includes(r.id) ? '解除 CI 绑定' : '绑定 CI'}</button>}
            {(r.own || p.role === 'owner') && <button className={danger} disabled={busy} onClick={() => {
              if (confirm('撤下会解除本项目的 CI 绑定并删除该需求的项目测试草案，原始需求和任务保留。确认撤下？')) void run(() => api.share(p.id, r.id, false));
            }}>撤下共享</button>}
          </div>
        </div>
      </details>)}
    </div>
    <p className={muted}>审查只显示需求作者最近一次关联记录，可能早于当前实现。逾期按 UTC 日期计算。结果不代表发布批准。</p>
  </>;
}
