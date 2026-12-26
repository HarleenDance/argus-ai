import {useEffect,useState} from 'react';
import {request} from '../lib/api';
import {Code,Scope,post,btn,soft,card,row,input,useRun} from './ui';
type Policy={level:string;blocked:string[];budget:number;require_tests:boolean;require_contract:boolean;enforce:boolean};
type Result={verdict:string;matched:string[];reasons:string[];sha:string};
export function Gate({ctx}:{ctx:Scope}){
 const [rules,edit]=useState<Policy>(),[out,set]=useState<Result>(),[msg,show]=useState('');
 const {run,busy,notice}=useRun();
 useEffect(()=>{if(ctx.repo)void run(async()=>edit(await request('/api/lab/rules?repo='+encodeURIComponent(ctx.repo))))},[ctx.repo]);
 return <fieldset disabled={busy} className={card} onChange={()=>{show('');set(undefined)}}>
 <h2 className="font-bold">仓库规则与合并建议</h2>
 {rules&&<>
 <div className={row}><label>个人仓库策略<select className={input} value={rules.level} onChange={e=>edit({...rules,level:e.target.value})}><option value="relaxed">宽松 · 严重</option><option value="standard">标准 · 高危及以上</option><option value="strict">严格 · 全部问题及独立复核</option></select></label>
 <label>单次美元预算（0 不限制）<input className={input} type="number" step=".01" min={0} value={rules.budget} onChange={e=>edit({...rules,budget:Number(e.target.value)})}/></label></div>
 <Code label="新增代码禁用文本 · 每行一条，忽略大小写" text={rules.blocked.join('\n')} edit={s=>edit({...rules,blocked:s.split('\n')})} lines={3}/>
 <div className={row}>{(['require_tests','require_contract','enforce'] as const).map((k,i)=><label key={k}><input type="checkbox" checked={rules[k]} onChange={e=>edit({...rules,[k]:e.target.checked})}/> {['要求变更行匹配的测试','要求契约检查','启用 CI 阻断响应'][i]}</label>)}</div>
 <button className={btn} onClick={()=>run(async()=>{await post('rules',{...rules,repo:ctx.repo,blocked:rules.blocked.map(x=>x.trim()).filter(Boolean)});show('已保存')})}>保存仓库规则</button> {msg}
 <p>使用报告所属仓库的已保存规则。仅校验静态线索和关联证据，仍需独立 CI。阻断需由团队 CI 调用带完整 SHA 的检查接口。</p>
 <button disabled={!ctx.review_id} className={soft} onClick={()=>run(async()=>set(await request('/api/lab/gate/'+ctx.review_id)))}>检查当前报告</button>
 {out&&<div className={card}><strong>{out.verdict==='eligible'?'满足当前规则，待人工批准':'暂缓合并'} · {out.sha?.slice(0,12)}</strong>{out.reasons.map(s=><p key={s}>• {s}</p>)}<small>变更行匹配 · {out.matched.join(', ')||'无'}</small></div>}
 </>}{notice}</fieldset>
}
