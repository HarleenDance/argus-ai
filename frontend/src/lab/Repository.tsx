import {useState} from 'react';
import {Scope,post,btn,soft,card,row,input,useRun} from './ui';
type Tree={sha:string;paths:string[];truncated:boolean};
export function Repository({ctx}:{ctx:Scope}){
 const [ref,branch]=useState('main'),[token,auth]=useState(''),[tree,set]=useState<Tree>(),[paths,check]=useState<string[]>([]),[query,search]=useState(''),[dest,show]=useState('');
 const {run,busy,notice}=useRun();
 function load(save:boolean){void run(async()=>{
   show('');
   const body={repo:ctx.repo,ref,token:token||null};
   if(!save){check([]);set(undefined);set(await post<Tree>('github',body));return}
   try{show((await post<{folder:string}>('github',{...body,sha:tree?.sha,paths})).folder)}finally{auth('')}
 })}
 return <fieldset className={card} disabled={busy}><h2 className="font-bold">从 GitHub 导入到工作区</h2>
 <p>上方填写 owner/repo。仅访问授权仓库。凭证经本服务转交 GitHub，限当前请求，后端不保存。选择尽量小的只读范围。</p>
 <input className={input} value={ref} placeholder="分支或提交号" onChange={e=>{branch(e.target.value);set(undefined);check([])}}/>
 <input className={input} type="password" autoComplete="off" placeholder="可选个人只读令牌，公开仓库可留空" value={token} onChange={e=>auth(e.target.value)}/>
 <button className={soft} onClick={()=>load(false)}>预览文件列表</button>{notice}
 {tree&&<><p>提交 {tree.sha.slice(0,10)} · 已选 {paths.length}/20 · 最多 500 KB {tree.truncated?'· 目录已截断':''}</p>
 <input className={input} value={query} placeholder="筛选文件" onChange={e=>search(e.target.value)}/>
 <div className="max-h-64 overflow-auto">{tree.paths.filter(n=>n.includes(query)).map(n=><label key={n} className="block break-all p-1 font-mono text-xs"><input type="checkbox" checked={paths.includes(n)} disabled={!paths.includes(n)&&paths.length>=20} onChange={e=>check(e.target.checked?[...paths,n]:paths.filter(x=>x!==n))}/> {n}</label>)}</div>
 <div className={row}><button className={btn} disabled={!paths.length} onClick={()=>load(true)}>导入到独立新目录</button>
 {dest&&<a className={soft} href={'/studio?folder='+encodeURIComponent(dest)}>查看架构 · {dest}</a>}</div></>}
 </fieldset>
}
