import { useEffect, useState } from 'react';
import { request } from '../lib/api';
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
const tabs = ['代码图谱', '缺陷记忆', '需求核对','验证中心'];
export function Studio() {
  const [tab, choose] = useState(new URLSearchParams(location.search).has('review')?tabs[3]:tabs[0]);
  const [folder, setFolder] = useState(new URLSearchParams(location.search).get('folder')||'');
  const [data, set] = useState<Graph>();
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
  async function load() {
    setBusy(true);
    fail('');
    set(undefined);
    show(undefined);
    try {
      const g = await post<Graph>('graph', { folder });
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
          {incoming ? '调用方 →' : '→ 下游调用'} · {rows.length}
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
                  {e.kind === 'import' ? '导入解析' : e.kind === 'name' ? '同名推测' : '同文件'} · 调用行{' '}
                  {e.line}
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
        质量工作台
      </h1>
      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button key={t} className={t === tab ? action : field} onClick={() => choose(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === tabs[3] && <Lab/>}
      {tab === tabs[2] && <Matrix folder={folder} />}
      {tab === tabs[1] && <Memories path={current?.path || ''} />}
      {tab === tabs[0] && (
        <>
          <div className={panel + ' flex flex-wrap items-center gap-3'}>
            <input
              className={field + ' flex-1'}
              disabled={busy}
              placeholder="工作区目录，例如 orders"
              value={folder}
              onChange={(e) => {
                setFolder(e.target.value);
                set(undefined);
              }}
            />
            <button className={action} disabled={busy || !folder.trim()} onClick={load}>
              {busy ? '正在解析…' : '构建图谱'}
            </button>
            <p className="w-full text-xs text-slate-500">
              从本人工作区读取快照。支持 Python、Java、Go、TypeScript 和
              JavaScript。静态调用关系无法证明运行时路径。
            </p>
          </div>
          {error && <p role="alert">{error}</p>}
          {data && (
            <>
            <Architecture g={data} select={select}/>
              <p className="font-mono">
                {nodes.length} 个符号 · {data.edges.length} 处调用 · 略过 {data.skipped.length} 个文件与{' '}
                {data.ambiguous} 处歧义 · {data.snapshot.slice(0, 12)}
              </p>
              {data.skipped.length > 0 && (
                <details>
                  <summary>查看略过的文件</summary>
                  {data.skipped.join(' · ')}
                </details>
              )}
              <details className={panel}>
                <summary className="cursor-pointer font-semibold">
                  变更影响分析 · 从改动行追踪接口与测试
                </summary>
                <textarea
                  className={field + ' my-3 w-full font-mono text-xs'}
                  rows={5}
                  value={diff}
                  disabled={busy}
                  placeholder="粘贴 unified diff，路径相对于目录，工作区应为修改后的版本"
                  onChange={(e) => {
                    edit(e.target.value);
                    show(undefined);
                  }}
                />
                <button className={action} disabled={busy || !diff.trim()} onClick={analyze}>
                  分析影响
                </button>
                {affected && (
                  <div className="mt-3 space-y-2">
                    {affected.warnings.map((w) => (
                      <p className="text-amber-600" key={w}>
                        {w}
                      </p>
                    ))}
                    <p>
                      {affected.rows.length} 个候选符号 · 最多追踪六层 ·{' '}
                      {affected.rows.filter((r) => nodes.find((n) => n.id === r.id)?.test).length}{' '}
                      个建议复跑测试。结果不代表实际覆盖率。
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
                                ? '建议复跑'
                                : n.routes.length
                                  ? '接口 ' + n.routes.join(' ')
                                  : r.via.length
                                    ? '调用方'
                                    : '直接改动'}{' '}
                              · {n.name}
                            </b>{' '}
                            · {r.inferred ? '含同名推测' : '静态定位'}
                            <span className="block text-xs opacity-75">
                              {r.via.map((e) => e.from + ' (调用行 ' + e.line + ') → ')}
                              {r.via[r.via.length - 1]?.to || n.id} · 修改行 {r.changed_line}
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
                    placeholder="筛选函数或路径"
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
                        <span className="text-xs">{current.test ? '测试' : '当前符号'}</span>
                        <h2 className="text-lg font-bold">{current.name}</h2>
                        {current.routes.map((r) => (
                          <div key={r}>{r}</div>
                        ))}
                        {current.tables.length > 0 && <p>SQL 表线索 · {current.tables.join(' / ')}</p>}
                      </div>
                      {links(false)}
                    </div>
                    <p className="break-all font-mono">
                      {current.path}:{current.line}
                    </p>
                    <button className={field} onClick={() => choose(tabs[1])}>
                      查看或登记此文件的历史缺陷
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
        <h2 className="font-bold">{draft.id ? '更正缺陷记忆' : '登记已确认的根因'}</h2>
        <p>仅本人、同仓库、有效期内的记录参与匹配。请勿填写凭据或隐私数据。</p>
        {(['repo', 'path', 'cause', 'remedy'] as const).map((key, i) => (
          <textarea
            rows={i < 2 ? 1 : 3}
            key={key}
            className={field + ' w-full'}
            placeholder={
              ['仓库名，与新审查一致', '文件相对路径', '人工确认的根因，含关键函数名', '修复办法与复现条件'][
                i
              ]
            }
            value={draft[key]}
            onChange={(e) => set({ ...draft, [key]: e.target.value })}
          />
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <label>
            保存后有效{' '}
            <input
              type="number"
              className={field + ' w-20'}
              min={1}
              max={365}
              value={draft.days}
              onChange={(e) => set({ ...draft, days: Number(e.target.value) })}
            />{' '}
            天
          </label>
          <label>
            <input
              type="checkbox"
              checked={draft.active}
              onChange={(e) => set({ ...draft, active: e.target.checked })}
            />{' '}
            启用
          </label>
          <button className={action} disabled={busy} onClick={save}>
            确认保存
          </button>
          {draft.id && (
            <button className={field} onClick={() => set(initial)}>
              取消编辑
            </button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="space-y-3">
        <p>个人记录 · 点击更正或停用{path ? ' · ' + path + ' 优先' : ''}</p>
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
                  ? '已停用'
                  : Date.parse(m.expires!) <= Date.now()
                    ? '已到期'
                    : '有效至 ' + new Date(m.expires!).toLocaleDateString()}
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
      <h2 className="font-bold">验收条件 → 实现 → 测试</h2>
      <fieldset disabled={busy} className="space-y-3">
        <input
          className={field + ' w-full'}
          placeholder="工作区目录"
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
          <option value="">从我的需求任务导入，或在下方填写</option>
          {source.map((s, i) => (
            <option value={i} key={i}>
              {s.title}
            </option>
          ))}
        </select>
        <textarea
          className={field + ' w-full'}
          placeholder="每行一条验收条件，最多 12 条。带上函数、接口或业务关键词有助于定位。"
          rows={4}
          value={criteria}
          onChange={(e) => {
            write(e.target.value);
            set(undefined);
          }}
        />
        <button className={action} disabled={!root || !criteria.trim()} onClick={() => run()}>
          本地预览
        </button>
        {result && (
          <button className={field + ' ml-2'} onClick={() => run(true)}>
            发送条件与下方片段给模型核对（可能计费）
          </button>
        )}
      </fieldset>
      {busy && <p>正在核对…</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p>
            快照 {result.snapshot.slice(0, 12)} · 跳过 {result.skipped.length} 个文件 ·
            仅静态线索，未执行测试。展开查看引用。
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
                    <b>{t ? '测试' : '实现'}</b>
                    {r.evidence
                      .filter((e) => e.test === t)
                      .map((e) => (
                        <details key={e.id} className="break-all">
                          <summary className="cursor-pointer">
                            [{e.id}] {e.path}:{e.line}
                            {r.decision?.citations.includes(e.id) ? ' · 已引用' : ''}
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
                    模型判断 ·{' '}
                    {
                      {
                        unknown: '待核实',
                        partial: '部分支持',
                        supported: '静态证据支持',
                        conflict: '存在矛盾',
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
