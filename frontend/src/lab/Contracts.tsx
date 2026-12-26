import {useState} from 'react';
import {Code,Scope,post,pretty,btn,card,input,useRun} from './ui';
const example=(required:boolean)=>pretty({openapi:'3.0.3',paths:{'/orders':{get:{parameters:[{name:'page',in:'query',required,schema:{type:'integer'}}],responses:{200:{description:'OK'}}}}}});
type Diff={operations:number;rows:{method:string;path:string;field:string;reason:string;callers:string[]}[]};
export function Contracts({ctx}:{ctx:Scope}){
 const [before,left]=useState(example(false)),[after,right]=useState(example(true)),[folder,root]=useState(''),[diff,set]=useState<Diff>();
 const {run,busy,notice}=useRun();
 return <fieldset disabled={busy} className={card} onChange={()=>set(undefined)}>
 <h2 className="font-bold">API 契约检测 · OpenAPI 3 JSON</h2>
 <div className="grid gap-3 md:grid-cols-2"><Code lines={12} label="旧版接口" text={before} edit={left}/><Code lines={12} label="新版接口" text={after} edit={right}/></div>
 <input className={input} placeholder="可选工作区目录，按路径字符串查找可能的调用方" value={folder} onChange={e=>root(e.target.value)}/>
 <button className={btn} onClick={()=>run(async()=>set(await post('contracts',{...ctx,folder,before:JSON.parse(before),after:JSON.parse(after)})))}>比较接口</button>{notice}
 {diff&&<><p>检查 {diff.operations} 个原接口 · {diff.rows.length} 个兼容性线索</p>
 {diff.rows.map((r,i)=><div className={card} key={i}><b>{r.method} {r.path}</b> · {r.field} · {r.reason}<p>可能的调用方 · {r.callers.join(' · ')||'无直接匹配'}</p></div>)}</>}
 <small>检查接口移除、必填、枚举、类型和成功响应字段。无匹配不代表完全兼容。</small>
 </fieldset>
}
