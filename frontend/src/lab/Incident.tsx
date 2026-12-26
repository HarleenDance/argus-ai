import {useState} from 'react';
import {request} from '../lib/api';
import {Code,Output,Scope,post,btn,soft,card,input,useRun} from './ui';
type Failed={id:string;path:string;tests:string;function:string};
export function Incident({ctx}:{ctx:Scope}){
 const [rows,list]=useState<Failed[]>(),[i,select]=useState(0),[reference,ref]=useState(''),[line,n]=useState(1),[cause,why]=useState(''),[remedy,how]=useState(''),[fixed,edit]=useState(''),[missed,mark]=useState(false),[done,set]=useState(false);
 const {busy,run,notice}=useRun(),probe=rows?.[i];
 return <fieldset disabled={busy} className={card}><h2 className="font-bold">线上故障复盘</h2>
 <p>先从报告带入变更，在反例测试中指定路径并复现故障。这里只接收已匹配变更行的失败用例。请脱敏后填写。</p>
 <button className={soft} disabled={!ctx.review_id} onClick={()=>run(async()=>{list(await request('/api/lab/probes/'+ctx.review_id));select(0);set(false)})}>读取失败用例</button>
 {rows&&!rows.length&&<p>没有可登记用例</p>}
 {probe&&<><select className={input} value={i} onChange={e=>select(Number(e.target.value))}>{rows?.map((r,j)=><option value={j} key={r.id}>{r.path} · {r.function} · {r.id.slice(0,8)}</option>)}</select><Output value={probe.tests}/>
 <input className={input} value={reference} placeholder="故障编号或简短名称" onChange={e=>ref(e.target.value)}/>
 <label>原报告新增行号<input className={input} type="number" min={1} value={line} onChange={e=>n(Number(e.target.value))}/></label>
 <Code label="确认根因" lines={2} text={cause} edit={why}/><Code label="修复办法" lines={2} text={remedy} edit={how}/>
 <Code label="修复后的完整 Python 文件" text={fixed} edit={edit}/>
 <label className="block"><input type="checkbox" checked={missed} onChange={e=>mark(e.target.checked)}/> 已确认原审查漏报，登记反馈</label>
 <p>验证通过后登记 90 天个人缺陷记忆，向竞技场写入两条待确认样本。请在那里核对类别、严重度与预期。</p>
 <button className={btn} onClick={()=>run(async()=>{await post('incident',{...ctx,probe_id:probe.id,reference,line,cause,remedy,fixed,missed});list(undefined);set(true)})}>确认故障并隔离复测</button></>}
 {done&&<p>已保存回归测试和待确认的审查、实现样本</p>}{notice}</fieldset>
}
