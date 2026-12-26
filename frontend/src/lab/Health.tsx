import {useEffect,useState} from 'react';
import {request} from '../lib/api';
import {Scope,btn,soft,card,row,useRun} from './ui';
type Stats=Record<'reviews'|'cost'|'tokens'|'issues'|'open'|'verified',number>;
type HealthData={series:(Stats&{day:string})[];totals:Partial<Stats>;repetitions:number;fix_rate:number|null;applied:number;feedback:number;fallback:number;cases:number;miss_rate:number|null;false_alarm:number|null};
const pct=(n:number|null)=>n===null?'—':(n*100).toFixed(1)+'%';
export function Health({ctx}:{ctx:Scope}){
 const [days,span]=useState(30),[data,set]=useState<HealthData>(),[key,metric]=useState<keyof Stats>('issues');
 const {run,notice,busy}=useRun();
 useEffect(()=>{if(ctx.repo)void run(async()=>{set(undefined);set(await request('/api/lab/health?repo='+encodeURIComponent(ctx.repo)+'&days='+days))})},[days,ctx.repo]);
 const t=data?.totals||{},max=Math.max(0.000001,...(data?.series.map(s=>s[key])||[]));
 return <div className={card}><div className={row}><strong>我的仓库 · 审查与测试趋势</strong>{[7,30,90].map(n=><button key={n} disabled={busy} className={n===days?btn:soft} onClick={()=>span(n)}>{n} 天</button>)}</div>{notice}
 {data&&<><div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
 {Object.entries({reviews:'完成审查',issues:'发现总数',open:'目前待处理',verified:'验证修复',tokens:'总 token',cost:'估算美元'}).map(([k,label])=><button key={k} className={card+' text-left '+(key===k?'bg-indigo-50 dark:bg-indigo-950':'')} onClick={()=>metric(k as keyof Stats)}>{label}<b className="block text-xl">{k==='cost'?(t.cost||0).toFixed(5):t[k as keyof Stats]||0}</b></button>)}
 <div className={card}>重复发现<b className="block text-xl">{data.repetitions}</b></div><div className={card}>已应用补丁的验证修复率<b className="block text-xl">{pct(data.fix_rate)}</b></div></div>
 <div className="max-h-72 space-y-2 overflow-auto">{data.series.length===0?'当前时间窗暂无完成报告':data.series.map(s=><div key={s.day} className="flex items-center gap-3 font-mono text-xs"><time>{s.day}</time><div className="flex-1 rounded bg-slate-100 dark:bg-zinc-800"><div className="h-3 rounded bg-indigo-500" style={{width:s[key]*100/max+'%'}}/></div><span>{Number(s[key].toFixed(6))}</span></div>)}</div>
 <p>已应用 {data.applied} 份单文件补丁 · 降级 {data.fallback} 次 · 人工漏报反馈 {data.feedback} 份</p>
 <p>最近完成实验的候选组 · 配对 {data.cases} 例 · 误报率 {pct(data.false_alarm)} · 漏报率 {pct(data.miss_rate)}</p>
 <small>按报告完成日 UTC 汇总，待处理数为当前状态。重复按路径、类别、标题统计。误报率按干净样本，漏报率按标注问题，缺分母显示横线。单价未配置时费用可能低估。</small>
 </>}</div>
}
