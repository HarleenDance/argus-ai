import { tr, Language } from '../lab/locale';
import { useEffect, useState } from 'react';
import { request } from '../lib/api';
import { ProjectStart, PatchInput } from '../lab/ProjectStart';
import { NewReviewModal } from '../components/reviews/NewReviewModal';
import { useNavigate } from 'react-router-dom';
import { Network } from 'lucide-react';

export const field =
  'rounded-lg border border-slate-200 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900';
export const action =
  'rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50';
export const panel = 'rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900';
export type SymbolNode = {
  id: string;
  name: string;
  path: string;
  line: number;
  code: string;
  routes: string[];
  tables: string[];
  test: boolean;
};
export type Graph = {
  snapshot: string;
  nodes: SymbolNode[];
  edges: { from: string; to: string; line: number; kind: string }[];
  skipped: string[];
  ambiguous: number;
};
export const post = <T,>(path: string, data: unknown) =>
  request<T>('/api/studio/' + path, { method: 'POST', body: JSON.stringify(data) });
type Impact = {
  warnings: string[];
  rows: { id: string; via: Graph['edges']; changed_line: number; inferred: boolean }[];
};
import { Architecture } from '../lab/Architecture';
import { Lab } from '../lab/Lab';
const tabs = [
  tr('代码图谱', 'Code graph'),
  tr('缺陷记忆', 'Defect memory'),
  tr('需求核对', 'Requirements'),
  tr('验证中心', 'Validation lab'),
];
export function Studio() {
  const [tab, choose] = useState(new URLSearchParams(location.search).has('review') ? tabs[3] : tabs[0]);
  const [folder, setFolder] = useState(new URLSearchParams(location.search).get('folder') || '');
  const [data, set] = useState<Graph>();
  const navigate = useNavigate();
  const [draft, review] = useState(false);
  const [diff, edit] = useState('');
  const [affected, show] = useState<Impact>();
  async function analyze() {
    setBusy(true);
    fail('');
    show(undefined);
    try {
      show(await post<Impact>('impact', { folder, diff, snapshot: data?.snapshot }));
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const [selected, select] = useState('');
  const [filter, find] = useState('');
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const nodes = data?.nodes || [],
    current = nodes.find((n) => n.id === selected);
  const [repoHint, setRepoHint] = useState('');
  function switchProject(name: string, repo = '') {
    setRepoHint(repo);
    edit('');
    setFolder(name);
    select('');
    show(undefined);
    set(undefined);
    fail('');
  }
  async function load(name = folder) {
    setBusy(true);
    fail('');
    set(undefined);
    show(undefined);
    try {
      const g = await post<Graph>('graph', { folder: name });
      set(g);
      select(g.nodes[0]?.id || '');
      find('');
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function links(incoming: boolean) {
    const rows = data?.edges.filter((e) => (incoming ? e.to : e.from) === selected) || [];
    return (
      <div className="min-w-0 flex-1 space-y-2">
        <b>
          {incoming ? tr('调用方 →', 'Callers →') : tr('→ 下游调用', '→ Dependencies')} · {rows.length}
        </b>
        {rows.map((e, i) => {
          const n = nodes.find((n) => n.id === (incoming ? e.from : e.to));
          return (
            n && (
              <button
                key={i}
                onClick={() => select(n.id)}
                className={field + ' block w-full break-all text-left hover:border-indigo-400'}
              >
                <strong>{n.name}</strong>
                <p className="text-xs text-slate-500">
                  {n.path}:{n.line}
                </p>
                <small>
                  {e.kind === 'import'
                    ? tr('导入解析', 'Import')
                    : e.kind === 'name'
                      ? tr('同名推测', 'Name match')
                      : tr('同文件', 'Same file')}{' '}
                  {tr('· 调用行', '· Call at ')} {e.line}
                </small>
              </button>
            )
          );
        })}
      </div>
    );
  }
  return (
    <main className="mx-auto max-w-7xl space-y-5 text-sm text-slate-700 dark:text-zinc-200">
      <h1 className="flex items-center gap-3 text-2xl font-bold">
        <Network className="text-indigo-500" />
        {tr('质量工作台', 'Quality workspace')} <Language />
      </h1>
      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button key={t} className={t === tab ? action : field} onClick={() => choose(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === tabs[3] && <Lab />}
      {tab === tabs[2] && <Matrix folder={folder} />}
      {tab === tabs[1] && <Memories path={current?.path || ''} />}
      {tab === tabs[0] && (
        <>
          <ProjectStart
            active={data?.snapshot || ''}
            busy={busy}
            open={(name, repo) => {
              switchProject(name, repo);
              void load(name);
            }}
          />
          <div className={panel + ' flex flex-wrap items-center gap-3'}>
            <input
              className={field + ' flex-1'}
              disabled={busy}
              placeholder={tr('工作区目录，例如 orders', 'Workspace folder, e.g. orders')}
              value={folder}
              onChange={(e) => {
                switchProject(e.target.value);
              }}
            />
            <button className={action} disabled={busy || !folder.trim()} onClick={() => load()}>
              {busy ? tr('正在解析…', 'Parsing…') : tr('构建图谱', 'Build graph')}
            </button>
            <p className="w-full text-xs text-slate-500">
              {tr(
                '从本人工作区读取快照。支持 Python、Java、Go、TypeScript 和\n              JavaScript。静态调用关系无法证明运行时路径。',
                'Reads your workspace snapshot. Supports Python, Java, Go, TypeScript and JavaScript. Static links may differ at runtime.',
              )}
            </p>
          </div>
          {error && <p role="alert">{error}</p>}
          {data && (
            <>
              <Architecture g={data} select={select} />
              <p className="font-mono">
                {nodes.length} {tr('个符号 ·', ' symbols · ')} {data.edges.length}{' '}
                {tr('处调用 · 略过', ' calls · skipped ')} {data.skipped.length}{' '}
                {tr('个文件与', ' files and ')} {data.ambiguous} {tr('处歧义 ·', ' ambiguous references · ')}{' '}
                {data.snapshot.slice(0, 12)}
              </p>
              {data.skipped.length > 0 && (
                <details>
                  <summary>{tr('查看略过的文件', 'Skipped files')}</summary>
                  {data.skipped.join(' · ')}
                </details>
              )}
              <details className={panel} open>
                <summary className="cursor-pointer font-semibold">
                  {tr('变更影响分析 · 从改动行追踪接口与测试', 'Change impact · Trace endpoints and tests')}
                </summary>
                <PatchInput
                  key={data.snapshot}
                  edit={(text) => {
                    edit(text);
                    show(undefined);
                  }}
                />
                <textarea
                  className={field + ' my-3 w-full font-mono text-xs'}
                  rows={5}
                  value={diff}
                  disabled={busy}
                  placeholder={tr(
                    '粘贴 unified diff，路径相对于目录，工作区应为修改后的版本',
                    'Paste a unified diff relative to the updated folder',
                  )}
                  onChange={(e) => {
                    edit(e.target.value);
                    show(undefined);
                  }}
                />
                <button className={action} disabled={busy || !diff.trim()} onClick={analyze}>
                  {tr('分析影响', 'Analyze impact')}
                </button>
                <button
                  className={field + ' ml-2'}
                  disabled={busy || !diff.trim() || diff.length > 60000}
                  onClick={() => review(true)}
                >
                  {tr('带入新审查', 'Prepare a review')}
                </button>
                <p className="mt-2 text-xs">
                  {diff.length} / 60,000 ·{' '}
                  {tr(
                    '审查需再次确认。提交后可能向已配置的模型发送变更并产生费用。',
                    'Review requires confirmation. Submission may send the diff to your model and incur charges.',
                  )}
                </p>
                {draft && (
                  <NewReviewModal
                    open
                    initial={{
                      repo:
                        repoHint ||
                        folder
                          .replace(/^local-(.*)-[a-f0-9]{10}$/, 'local/$1')
                          .replace(/^github-(.*)-[a-f0-9]{8}-[a-f0-9]{6}$/, ''),
                      diff,
                      title: tr('检查变更 · ', 'Review changes · ') + folder.slice(0, 90),
                    }}
                    onClose={() => review(false)}
                    onCreated={(item) => navigate('/reports/' + item.id)}
                  />
                )}
                {affected && (
                  <div className="mt-3 space-y-2">
                    {affected.warnings.map((w) => (
                      <p className="text-amber-600" key={w}>
                        {w}
                      </p>
                    ))}
                    <p>
                      {affected.rows.length}{' '}
                      {tr('个候选符号 · 最多追踪六层 ·', ' candidate symbols · Up to six hops · ')}{' '}
                      {affected.rows.filter((r) => nodes.find((n) => n.id === r.id)?.test).length}{' '}
                      {tr(
                        '个建议复跑测试。结果不代表实际覆盖率。',
                        ' suggested tests. Actual coverage may differ.',
                      )}
                    </p>
                    {affected.rows.map((r) => {
                      const n = nodes.find((n) => n.id === r.id);
                      return (
                        n && (
                          <button
                            className={field + ' block w-full break-all text-left hover:border-indigo-400'}
                            key={r.id}
                            onClick={() => select(n.id)}
                          >
                            <b>
                              {n.test
                                ? tr('建议复跑', 'Retest ')
                                : n.routes.length
                                  ? tr('接口', 'Endpoint ') + n.routes.join(' ')
                                  : r.via.length
                                    ? tr('调用方', 'Caller')
                                    : tr('直接改动', 'Direct change')}{' '}
                              · {n.name}
                            </b>{' '}
                            · {r.inferred ? tr('含同名推测', 'Inferred') : tr('静态定位', 'Static match')}
                            <span className="block text-xs opacity-75">
                              {r.via.map((e) => e.from + tr('(调用行', '(call at ') + e.line + ') → ')}
                              {r.via[r.via.length - 1]?.to || n.id} {tr('· 修改行', '· Changed line ')}{' '}
                              {r.changed_line}
                            </span>
                          </button>
                        )
                      );
                    })}
                  </div>
                )}
              </details>
              <div className="grid gap-4 lg:grid-cols-[245px_minmax(0,1fr)]">
                <aside className={panel + ' max-h-[550px] overflow-auto'}>
                  <input
                    className={field + ' mb-3 w-full'}
                    placeholder={tr('筛选函数或路径', 'Filter function or path')}
                    value={filter}
                    onChange={(e) => find(e.target.value)}
                  />
                  {nodes
                    .filter((n) => n.id.toLowerCase().includes(filter.toLowerCase()))
                    .map((n) => (
                      <button
                        key={n.id}
                        onClick={() => select(n.id)}
                        className={
                          'block w-full break-all rounded-md p-2 text-left ' +
                          (n.id === selected
                            ? 'bg-indigo-100 text-indigo-800'
                            : 'hover:bg-slate-100 dark:hover:bg-zinc-800')
                        }
                      >
                        <b>{n.name}</b>
                        <p className="text-xs opacity-70">
                          {n.path}:{n.line}
                        </p>
                      </button>
                    ))}
                </aside>
                {current && (
                  <section className={panel + ' min-w-0 space-y-4'}>
                    <div className="flex flex-col items-stretch gap-3 md:flex-row md:items-center">
                      {links(true)}
                      <div className="min-w-0 flex-1 break-all rounded-xl bg-indigo-600 p-4 text-white">
                        <span className="text-xs">
                          {current.test ? tr('测试', 'Test') : tr('当前符号', 'Current symbol')}
                        </span>
                        <h2 className="text-lg font-bold">{current.name}</h2>
                        {current.routes.map((r) => (
                          <div key={r}>{r}</div>
                        ))}
                        {current.tables.length > 0 && (
                          <p>
                            {tr('SQL 表线索 ·', 'SQL table hints ·')} {current.tables.join(' / ')}
                          </p>
                        )}
                      </div>
                      {links(false)}
                    </div>
                    <p className="break-all font-mono">
                      {current.path}:{current.line}
                    </p>
                    <button className={field} onClick={() => choose(tabs[1])}>
                      {tr('查看或登记此文件的历史缺陷', 'Open defect history for this file')}
                    </button>
                    <pre className="overflow-auto rounded-xl bg-slate-950 p-4 text-xs leading-6 text-teal-200">
                      {current.code}
                    </pre>
                  </section>
                )}
              </div>
            </>
          )}
        </>
      )}
    </main>
  );
}

type Defect = {
  repo: string;
  path: string;
  cause: string;
  remedy: string;
  active: boolean;
  days: number;
  id?: string;
  expires?: string;
};
function Memories({ path }: { path: string }) {
  const initial = { repo: '', path, cause: '', remedy: '', active: true, days: 90 };
  const [draft, set] = useState<Defect>(initial);
  const [rows, list] = useState<Defect[]>([]);
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  async function refresh() {
    try {
      list(await request<Defect[]>('/api/studio/memories'));
    } catch (e) {
      fail((e as Error).message);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  async function save() {
    wait(true);
    fail('');
    try {
      await post('memories', draft);
      set({ ...initial, repo: draft.repo });
      await refresh();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className={panel + ' space-y-3'}>
        <h2 className="font-bold">
          {draft.id
            ? tr('更正缺陷记忆', 'Correct defect memory')
            : tr('登记已确认的根因', 'Save confirmed cause')}
        </h2>
        <p>
          {tr(
            '仅本人、同仓库、有效期内的记录参与匹配。请勿填写凭据或隐私数据。',
            'Only active records for your account and repository are eligible. Omit private data and credentials.',
          )}
        </p>
        {(['repo', 'path', 'cause', 'remedy'] as const).map((key, i) => (
          <textarea
            rows={i < 2 ? 1 : 3}
            key={key}
            className={field + ' w-full'}
            placeholder={
              [
                tr('仓库名，与新审查一致', 'Repository used for reviews'),
                tr('文件相对路径', 'Relative path'),
                tr('人工确认的根因，含关键函数名', 'Confirmed cause and key function names'),
                tr('修复办法与复现条件', 'Fix and reproduction steps'),
              ][i]
            }
            value={draft[key]}
            onChange={(e) => set({ ...draft, [key]: e.target.value })}
          />
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <label>
            {tr('保存后有效', 'Keep for ')}{' '}
            <input
              type="number"
              className={field + ' w-20'}
              min={1}
              max={365}
              value={draft.days}
              onChange={(e) => set({ ...draft, days: Number(e.target.value) })}
            />{' '}
            {tr('天', ' days')}
          </label>
          <label>
            <input
              type="checkbox"
              checked={draft.active}
              onChange={(e) => set({ ...draft, active: e.target.checked })}
            />{' '}
            {tr('启用', 'Enabled')}
          </label>
          <button className={action} disabled={busy} onClick={save}>
            {tr('确认保存', 'Save')}
          </button>
          {draft.id && (
            <button className={field} onClick={() => set(initial)}>
              {tr('取消编辑', 'Cancel edit')}
            </button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="space-y-3">
        <p>
          {tr('个人记录 · 点击更正或停用', 'Personal records · Click to edit or disable')}
          {path ? ' · ' + path + tr('优先', ' first') : ''}
        </p>
        {rows
          .slice()
          .sort((a, b) => Number(b.path === path) - Number(a.path === path))
          .map((m) => (
            <button
              key={m.id}
              className={panel + ' w-full break-words text-left'}
              onClick={() => set({ ...m, days: 90 })}
            >
              <b>
                {m.repo} · {m.path}
              </b>
              <p>{m.cause}</p>
              <p className="text-teal-600">{m.remedy}</p>
              <small>
                {!m.active
                  ? tr('已停用', 'Disabled')
                  : Date.parse(m.expires!) <= Date.now()
                    ? tr('已到期', 'Expired')
                    : tr('有效至', 'Valid until ') + new Date(m.expires!).toLocaleDateString()}
              </small>
            </button>
          ))}
      </div>
    </div>
  );
}

type Evidence = { path: string; line: number; code: string; test: boolean; id: number };
type MatrixResult = {
  snapshot: string;
  skipped: string[];
  rows: {
    criterion: string;
    hint: string;
    evidence: Evidence[];
    decision?: {
      status: 'unknown' | 'partial' | 'supported' | 'conflict';
      reason: string;
      citations: number[];
    };
  }[];
};
function Matrix({ folder }: { folder: string }) {
  const [source, load] = useState<{ title: string; criteria: string[] }[]>([]);
  const [root, setRoot] = useState(folder);
  const [criteria, write] = useState('');
  const [result, set] = useState<MatrixResult>();
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  useEffect(() => {
    request<typeof source>('/api/studio/requirements')
      .then(load)
      .catch((e) => fail(e.message));
  }, []);
  async function run(ai = false) {
    wait(true);
    fail('');
    try {
      set(
        await post<MatrixResult>('matrix', {
          folder: root,
          criteria: criteria
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
          snapshot: ai ? result?.snapshot : undefined,
        }),
      );
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <section className={panel + ' space-y-4'}>
      <h2 className="font-bold">
        {tr('验收条件 → 实现 → 测试', 'Acceptance criteria → Implementation → Tests')}
      </h2>
      <fieldset disabled={busy} className="space-y-3">
        <input
          className={field + ' w-full'}
          placeholder={tr('工作区目录', 'Workspace folder')}
          value={root}
          onChange={(e) => {
            setRoot(e.target.value);
            set(undefined);
          }}
        />
        <select
          className={field + ' w-full'}
          value=""
          onChange={(e) => {
            if (e.target.value) {
              write(source[Number(e.target.value)].criteria.join('\n'));
              set(undefined);
            }
          }}
        >
          <option value="">
            {tr('从我的需求任务导入，或在下方填写', 'Import criteria from a task or enter them below')}
          </option>
          {source.map((s, i) => (
            <option value={i} key={i}>
              {s.title}
            </option>
          ))}
        </select>
        <textarea
          className={field + ' w-full'}
          placeholder={tr(
            '每行一条验收条件，最多 12 条。带上函数、接口或业务关键词有助于定位。',
            'One per line, up to 12. Include function names or keywords.',
          )}
          rows={4}
          value={criteria}
          onChange={(e) => {
            write(e.target.value);
            set(undefined);
          }}
        />
        <button className={action} disabled={!root || !criteria.trim()} onClick={() => run()}>
          {tr('本地预览', 'Local preview')}
        </button>
        {result && (
          <button className={field + ' ml-2'} onClick={() => run(true)}>
            {tr(
              '发送条件与下方片段给模型核对（可能计费）',
              'Send criteria and snippets to model (may incur charges)',
            )}
          </button>
        )}
      </fieldset>
      {busy && <p>{tr('正在核对…', 'Checking…')}</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p>
            {tr('快照', 'Snapshot ')} {result.snapshot.slice(0, 12)} {tr('· 跳过', '· Skipped ')}{' '}
            {result.skipped.length}{' '}
            {tr(
              '个文件 ·\n            仅静态线索，未执行测试。展开查看引用。',
              ' files · Static hints only. Tests were not executed. Expand to inspect citations.',
            )}
          </p>
          {result.rows.map((r, i) => (
            <article key={i} className={panel + ' space-y-2'}>
              <h3 className="font-semibold">
                {i + 1}. {r.criterion}
              </h3>
              <p className="text-indigo-500">{r.hint}</p>
              <div className="grid gap-3 md:grid-cols-2">
                {[false, true].map((t) => (
                  <div key={String(t)} className="min-w-0 space-y-1">
                    <b>{t ? tr('测试', 'Test') : tr('实现', 'Implementation')}</b>
                    {r.evidence
                      .filter((e) => e.test === t)
                      .map((e) => (
                        <details key={e.id} className="break-all">
                          <summary className="cursor-pointer">
                            [{e.id}] {e.path}:{e.line}
                            {r.decision?.citations.includes(e.id) ? tr('· 已引用', '· Cited') : ''}
                          </summary>
                          <pre className="overflow-auto bg-slate-950 p-2 text-xs text-teal-200">{e.code}</pre>
                        </details>
                      ))}
                  </div>
                ))}
              </div>
              {r.decision && (
                <p>
                  <b>
                    {tr('模型判断 ·', 'Model ·')}{' '}
                    {
                      {
                        unknown: tr('待核实', 'Unverified'),
                        partial: tr('部分支持', 'Partial support'),
                        supported: tr('静态证据支持', 'Static evidence'),
                        conflict: tr('存在矛盾', 'Conflict'),
                      }[r.decision.status]
                    }
                  </b>
                  　{r.decision.reason}
                </p>
              )}
            </article>
          ))}
        </>
      )}
    </section>
  );
}
