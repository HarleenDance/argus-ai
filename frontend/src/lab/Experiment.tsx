import {useEffect,useState,useRef} from 'react';
import {llmProvidersApi,request} from '../lib/api';
import {Code,Scope,post,btn,soft,card,row,input,useRun} from './ui';
type Profile={model:string;prompt:string;peer:string|null;economy:string|null;top_k:number;folder:string};
type Result={baseline:Record<string,number|null>;candidate:Record<string,number|null>;excluded:number;regressed:string[];decision:string};
type Params={baseline:Profile;candidate:Profile;limit:number};
type ExperimentData={id:string;revision:number;done:number;total:number;lease:number;config:Params;result?:Result};
const empty:Profile={model:'',prompt:'',peer:null,economy:null,top_k:0,folder:''};
const metrics={cases:'配对样本',recall:'召回率',precision:'精确率',false_alarm_rate:'无问题样本误报率',verdict_accuracy:'结论准确率',p95_ms:'P95 耗时 (ms)',avg_tokens:'平均 token',avg_usd:'平均估价 (USD)'};
export function Experiment({ctx}:{ctx:Scope}){
 const [models,list]=useState<{id:string;model:string}[]>([]),[data,set]=useState<ExperimentData>(),[config,edit]=useState<Params>({baseline:empty,candidate:empty,limit:3});
 const {run,busy,notice}=useRun();
 useEffect(()=>{if(ctx.repo)void run(async()=>{
  list((await llmProvidersApi.list('user')).items);
  const previous=await request<ExperimentData|null>('/api/lab/experiment?repo='+encodeURIComponent(ctx.repo));
  if(previous){set(previous);edit(previous.config)}
 })},[ctx.repo]);
 const stopped=useRef(false),[running,active]=useState(false);
 useEffect(()=>()=>{stopped.current=true},[]);
 async function resume(saved?:ExperimentData,once=false){
  stopped.current=false;active(true);
  try{
   let current=saved||await post<ExperimentData>('experiment',{...config,repo:ctx.repo});
   set(current);
   while(!stopped.current&&!current.result){
     current=await post<ExperimentData>('experiment/'+current.id+'/step?revision='+current.revision,{});
     set(current);
     if(once)break;
   }
  }finally{active(false)}
 }
 const result=data?.result;
 return <section className={card}>
 {data&&<div className={row}><progress max={data.total} value={data.done}/><span>已保存 {data.done} / {data.total} 步</span>
 {running?<button className={soft} onClick={()=>{stopped.current=true}}>当前步骤完成后暂停</button>:!result&&<>
 <button className={btn} disabled={busy} onClick={()=>run(()=>resume(data))}>按保存的配置续跑（可能计费）</button>
 <button className={soft} disabled={busy} onClick={()=>run(()=>resume(data,true))}>仅执行下一步</button></>}</div>}
 <fieldset className="space-y-3" disabled={busy}>
 <h2 className="font-bold">模型与提示词回归评测</h2>
 <p>每次保存实验将自动对同仓库的人工确认样本执行 A/B。每组每例至少一次主审，复核与检索可能额外计费。目录非空时开启质证和全量抽检。</p>
 <div className="grid gap-3 md:grid-cols-2">{(['baseline','candidate'] as const).map((k,i)=>{
  const p=config[k],update=(v:Partial<Profile>)=>edit({...config,[k]:{...p,...v}});
  return <div key={k} className={card}><b>{i?'B · 候选':'A · 基线'}</b>
  {(['model','economy','peer'] as const).map((m,j)=><select aria-label={k+m} key={m} className={input} value={p[m]||''} onChange={e=>update({[m]:e.target.value||null})}>
   <option value="">{['主审模型','可选轻量路由','可选复核模型'][j]}</option>
   {models.map(x=><option value={x.id} key={x.id}>{x.model}</option>)}</select>)}
  {p.peer&&<input className={input} value={p.folder} placeholder="可选质证目录" onChange={e=>update({folder:e.target.value})}/>}
  <Code label="补充审查提示词" text={p.prompt} edit={prompt=>update({prompt})} lines={3}/>
  <label>个人历史检索条数（0 关闭）<input type="number" className={input} min={0} max={5} value={p.top_k} onChange={e=>update({top_k:Number(e.target.value)})}/></label></div>
 })}</div>
 <div className={row}><label>样本上限 <input className="w-16 bg-transparent" min={1} max={10} type="number" value={config.limit} onChange={e=>edit({...config,limit:Number(e.target.value)})}/></label>
 <button className={btn} disabled={!config.baseline.model||!config.candidate.model} onClick={()=>run(()=>resume())}>保存实验并发送样本评测</button>
 <button className={soft} onClick={()=>edit({...config,candidate:config.baseline})}>恢复为基线配置</button></div>{notice}
 {result&&<><p>上次完成 · {result.decision==='hold'?'建议暂缓切换':'待人工评估'} · 排除 {result.excluded} 对 · 退化 {result.regressed.join(' / ')||'未检出'}</p>
 <table className="w-full text-left"><thead><tr><th>指标</th><th>A</th><th>B</th></tr></thead><tbody>{Object.entries(metrics).map(([k,title])=><tr key={k} className={result.regressed.includes(k)?'text-rose-500':''}><td>{title}</td>{[result.baseline,result.candidate].map((a,i)=><td key={i}>{a[k]===null?'—':Number(a[k]?.toFixed(6))}</td>)}</tr>)}</tbody></table></>}
 <small>实验只保存评测配置，未修改生产模型。检索历史可能包含相似答案，少量样本不能证明模型优劣。</small>
 </fieldset></section>
}
