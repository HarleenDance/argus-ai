import {useState} from 'react';
import {request} from '../lib/api';
import {Network} from 'lucide-react';

export const field='rounded-lg border border-slate-200 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900';
export const action='rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50';
export const panel='rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900';
export type SymbolNode={id:string;name:string;path:string;line:number;code:string;routes:string[];tables:string[];test:boolean};
export type Graph={snapshot:string;nodes:SymbolNode[];edges:{from:string;to:string;line:number;kind:string}[];skipped:string[];ambiguous:number};
export const post=<T,>(path:string,data:unknown)=>request<T>('/api/studio/'+path,{method:'POST',body:JSON.stringify(data)});
const tabs=['代码图谱'];
export function Studio(){
  const [tab,choose]=useState(tabs[0]);
  const [folder,setFolder]=useState('');
  const [data,set]=useState<Graph>();
  const [selected,select]=useState('');
  const [filter,find]=useState('');
  const [error,fail]=useState('');
  const [busy,setBusy]=useState(false);
  const nodes=data?.nodes||[], current=nodes.find(n=>n.id===selected);
  async function load(){
    setBusy(true); fail(''); set(undefined);
    try{const g=await post<Graph>('graph',{folder});set(g);select(g.nodes[0]?.id||'');find('')}
    catch(e){fail((e as Error).message)} finally{setBusy(false)}
  }
  function links(incoming:boolean){
    const rows=data?.edges.filter(e=>(incoming?e.to:e.from)===selected)||[];
    return <div className="min-w-0 flex-1 space-y-2"><b>{incoming?'调用方 →':'→ 下游调用'} · {rows.length}</b>
      {rows.map((e,i)=>{const n=nodes.find(n=>n.id===(incoming?e.from:e.to));return n&&
        <button key={i} onClick={()=>select(n.id)} className={field+' block w-full break-all text-left hover:border-indigo-400'}>
          <strong>{n.name}</strong><p className="text-xs text-slate-500">{n.path}:{n.line}</p>
          <small>{e.kind==='import'?'导入解析':e.kind==='name'?'同名推测':'同文件'} · 调用行 {e.line}</small>
        </button>})}</div>
  }
  return <main className="mx-auto max-w-7xl space-y-5 text-sm text-slate-700 dark:text-zinc-200">
    <h1 className="flex items-center gap-3 text-2xl font-bold"><Network className="text-indigo-500"/>质量工作台</h1>
    <div className="flex flex-wrap gap-2">{tabs.map(t=><button key={t} className={t===tab?action:field} onClick={()=>choose(t)}>{t}</button>)}</div>
    {tab===tabs[0]&&<>
      <div className={panel+' flex flex-wrap items-center gap-3'}>
        <input className={field+' flex-1'} disabled={busy} placeholder="工作区目录，例如 orders" value={folder} onChange={e=>{setFolder(e.target.value);set(undefined)}}/>
        <button className={action} disabled={busy||!folder.trim()} onClick={load}>{busy?'正在解析…':'构建图谱'}</button>
        <p className="w-full text-xs text-slate-500">从本人工作区读取快照。支持 Python、Java、Go、TypeScript 和 JavaScript。静态调用关系无法证明运行时路径。</p>
      </div>
      {error&&<p role="alert">{error}</p>}
      {data&&<><p className="font-mono">{nodes.length} 个符号 · {data.edges.length} 处调用 · 略过 {data.skipped.length} 个文件与 {data.ambiguous} 处歧义 · {data.snapshot.slice(0,12)}</p>
        {data.skipped.length>0&&<details><summary>查看略过的文件</summary>{data.skipped.join(' · ')}</details>}
        <div className="grid gap-4 lg:grid-cols-[245px_minmax(0,1fr)]">
          <aside className={panel+' max-h-[550px] overflow-auto'}>
            <input className={field+' mb-3 w-full'} placeholder="筛选函数或路径" value={filter} onChange={e=>find(e.target.value)}/>
            {nodes.filter(n=>n.id.toLowerCase().includes(filter.toLowerCase())).map(n=><button key={n.id} onClick={()=>select(n.id)} className={'block w-full break-all rounded-md p-2 text-left '+(n.id===selected?'bg-indigo-100 text-indigo-800':'hover:bg-slate-100 dark:hover:bg-zinc-800')}><b>{n.name}</b><p className="text-xs opacity-70">{n.path}:{n.line}</p></button>)}
          </aside>
          {current&&<section className={panel+' min-w-0 space-y-4'}>
            <div className="flex flex-col items-stretch gap-3 md:flex-row md:items-center">{links(true)}
              <div className="min-w-0 flex-1 break-all rounded-xl bg-indigo-600 p-4 text-white">
                <span className="text-xs">{current.test?'测试':'当前符号'}</span><h2 className="text-lg font-bold">{current.name}</h2>
                {current.routes.map(r=><div key={r}>{r}</div>)}
                {current.tables.length>0&&<p>SQL 表线索 · {current.tables.join(' / ')}</p>}
              </div>{links(false)}</div>
            <p className="break-all font-mono">{current.path}:{current.line}</p>
            <pre className="overflow-auto rounded-xl bg-slate-950 p-4 text-xs leading-6 text-teal-200">{current.code}</pre>
          </section>}
        </div></>}
    </>}
  </main>
}
