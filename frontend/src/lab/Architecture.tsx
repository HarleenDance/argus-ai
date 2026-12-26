import { tr } from '../lab/locale';
import { useState } from 'react';
import type { Graph } from '../pages/Studio';
import { card, soft, row } from './ui';
export function Architecture({ g, select }: { g: Graph; select: (s: string) => void }) {
  const modules = Array.from(new Set(g.nodes.map((n) => n.path)));
  const [choice, focus] = useState('');
  const active = modules.includes(choice) ? choice : modules[0];
  if (!active) return null;
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  const upstream = new Map<string, number>(),
    downstream = new Map<string, number>();
  for (const e of g.edges) {
    const a = nodes.get(e.from)?.path,
      b = nodes.get(e.to)?.path;
    if (!a || !b || a === b) continue;
    if (b === active) upstream.set(a, (upstream.get(a) || 0) + 1);
    if (a === active) downstream.set(b, (downstream.get(b) || 0) + 1);
  }
  const current = g.nodes.filter((n) => n.path === active);
  function group(label: string, items: Map<string, number>) {
    return (
      <div className="min-w-0 flex-1 space-y-2">
        <b>{label}</b>
        {Array.from(items).map(([name, n]) => (
          <button key={name} className={soft + ' w-full break-all text-left'} onClick={() => focus(name)}>
            {name} · {n}
          </button>
        ))}
        {!items.size && <p>—</p>}
      </div>
    );
  }
  return (
    <details className={card}>
      <summary className="cursor-pointer font-semibold">
        {tr('项目架构 ·', 'Architecture ·')} {modules.length} {tr('个模块', ' modules')}
      </summary>
      <div className={row}>
        <select
          className="max-w-full bg-transparent p-2"
          aria-label={tr('模块', 'Module')}
          value={active}
          onChange={(e) => focus(e.target.value)}
        >
          {modules.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <small>
          {tr(
            '按文件聚合调用次数，含同名推测。点击节点切换视角。',
            'Calls grouped by file, including inferred matches. Select a module to explore.',
          )}
        </small>
      </div>
      <div className="flex max-h-96 flex-col items-stretch gap-3 overflow-auto md:flex-row">
        {group(tr('上游模块 →', 'Callers →'), upstream)}
        <div className="min-w-0 flex-1 space-y-2 break-all rounded-xl bg-slate-900 p-4 text-teal-100">
          <b>{active}</b>
          {current.map((n) => (
            <button className="block text-left underline" key={n.id} onClick={() => select(n.id)}>
              {n.name} · L{n.line}
            </button>
          ))}
          <p>{current.flatMap((n) => n.routes).join(' · ')}</p>
          <p>{current.flatMap((n) => n.tables).join(' · ')}</p>
        </div>
        {group(tr('→ 下游模块', '→ Dependencies'), downstream)}
      </div>
    </details>
  );
}
