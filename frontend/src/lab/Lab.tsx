import {useState} from 'react';
import {Code,Output,Scope,post,pretty,btn,soft,card,row,input,useRun} from './ui';
const sample="def average(xs):\n    return sum(xs) / len(xs)";
const demo=[{args:[[]],expected:0},{args:[[2,4]],expected:3},{args:[[-1,1]],expected:0}];
type Run={id:string;status:string;tests:string;output:string;coverage:number};
function Probes({ctx}:{ctx:Scope}){
 const [source,code]=useState(sample),[fn,name]=useState('average'),[contract,describe]=useState('空列表返回 0，其他列表返回均值'),[cases,write]=useState(pretty(demo));
 const [result,set]=useState<Run>(),{run,notice,busy}=useRun();
 const body={...ctx,source,function:fn,contract};
 return <fieldset disabled={busy} className={card} onChange={()=>set(undefined)}>
 <h2 className="font-bold">主动寻找反例 · Python</h2>
 <div className="grid gap-3 lg:grid-cols-2"><div className="space-y-2">
 <Code label="完整函数" text={source} edit={code} lines={7}/>
 <input className={input} aria-label="函数名" value={fn} onChange={e=>name(e.target.value)}/>
 <Code label="预期行为" text={contract} edit={describe} lines={2}/>
 </div><Code label="输入与预期 · 填 expected 或 raises 异常类型" text={cases} edit={write} lines={14}/></div>
 <div className={row}>
 <button className={soft} onClick={()=>run(async()=>{write(pretty((await post<{examples:unknown}>('suggest',body)).examples));set(undefined)})}>本地生成输入</button>
 <button className={soft} onClick={()=>run(async()=>{write(pretty((await post<{cases:unknown}>('generate',body)).cases));set(undefined)})}>发送函数及预期给模型生成（可能计费）</button>
 <button className={btn} onClick={()=>run(async()=>{set(undefined);set(await post<Run>('probe',{...body,cases:JSON.parse(cases)}))})}>确认预期并隔离执行</button></div>
 <p className="text-xs">生成会替换右侧内容。先核对业务预期。失败是待复现线索，通过仅覆盖当前用例。仅 Docker 或独立节点可执行。</p>
 {notice}{result&&<><strong>{result.status} · {result.coverage??'–'}% · {result.id}</strong><Output value={result.output}/><details><summary>复现测试</summary><Output value={result.tests}/></details></>}
 </fieldset>
}
const sections=['反例测试'];
export function Lab(){
 const params=new URLSearchParams(location.search);
 const [repo,change]=useState(params.get('repo')||'demo/orders'),[review,id]=useState(params.get('review')||'');
 const [index,open]=useState(0);
 const ctx={repo:repo.trim(),review_id:review.trim()||undefined};
 return <section className="space-y-4">
 <div className={'grid gap-3 rounded-xl bg-indigo-50 p-4 sm:grid-cols-2 dark:bg-indigo-950'}>
 <label>仓库<input className={input} value={repo} onChange={e=>change(e.target.value)}/></label>
 <label>审查 ID（可从报告带入）<input className={input} value={review} onChange={e=>id(e.target.value)}/></label></div>
 <div className={row}>{sections.map((s,i)=><button key={s} className={index===i?btn:soft} onClick={()=>open(i)}>{s}</button>)}</div>
 <div key={repo+review}>
 {index===0&&<Probes ctx={ctx}/>}
 </div></section>
}
