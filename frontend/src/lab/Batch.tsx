import {useState} from 'react';
import {Code,Output,Scope,post,btn,soft,card,row,input,useRun} from './ui';
type FileEdit={path:string;content:string};
type Plan={files?:FileEdit[];snapshot?:string;diff?:Record<string,string>;status?:string;steps?:{stage:string;status:string;output:string}[];id?:string;applied?:boolean};
export function Batch({ctx}:{ctx:Scope}){
 const [folder,root]=useState(''),[goal,describe]=useState(''),[files,edit]=useState<FileEdit[]>([]),[stamp,version]=useState(''),[plan,set]=useState<Plan>(),[ok,approve]=useState(false);
 const {run,notice,busy}=useRun();
 function reset(){set(undefined);approve(false)}
 function perform(action:string){void run(async()=>{
  const key=plan?.id;reset();
  const data=await post<Plan>(action==='apply'?'batch/'+key+'/apply':'batch',action==='apply'?{}:{...ctx,folder,files,snapshot:stamp,goal,action});
  if(data.files)edit(data.files);
  if(data.snapshot)version(data.snapshot);
  if(data.applied)edit([]);
  set(data);
 })}
 return <fieldset disabled={busy} className={card}>
 <h2 className="font-bold">多文件修复 · Python</h2>
 <p>仅读取该目录同层 2–8 个 Python 模块。至少一个 test_ 文件，使用无参数同步函数和 assert。不会访问主机目录。</p>
 <input className={input} placeholder="本人工作区目录" value={folder} onChange={e=>{root(e.target.value);edit([]);reset()}}/>
 <button className={soft} onClick={()=>perform('load')}>读取快照</button>
 {files.length>0&&<><Code label="修复目标" text={goal} edit={describe} lines={2}/>
 <div className="grid gap-3 lg:grid-cols-2">{files.map((f,i)=><Code key={f.path} label={f.path} text={f.content} edit={content=>{edit(files.map((x,j)=>i===j?{...x,content}:x));reset()}} lines={7}/>)}</div>
 <div className={row}><button className={soft} disabled={!goal} onClick={()=>perform('draft')}>发送原快照给模型并替换草稿（可能计费）</button>
 <button className={soft} onClick={()=>perform('preview')}>预览差异</button>
 <button className={btn} disabled={!plan?.diff} onClick={()=>perform('verify')}>隔离验证四个阶段</button></div></>}
 {notice}{plan?.diff&&Object.entries(plan.diff).map(([n,text])=><div key={n}><b>{n}</b><Output value={text}/></div>)}
 {plan?.steps?.map(s=><details key={s.stage}><summary>{s.stage} · {s.status}</summary><Output value={s.output}/></details>)}
 {plan?.applied?<p>已整批写入工作区</p>:plan?.status==='verified'&&<div className={row}><label><input type="checkbox" checked={ok} onChange={e=>approve(e.target.checked)}/> 已核对所有文件，批准覆盖工作区</label><button disabled={!ok} className={btn} onClick={()=>perform('apply')}>应用整批补丁</button></div>}
 </fieldset>
}
