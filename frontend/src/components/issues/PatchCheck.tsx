import {useState} from 'react';
import type {IssueAutoFix} from '../../types';
import {request} from '../../lib/api';

const stages: Record<string,string> = {before:'原版复现',after:'补丁复测',baseline:'原版已有测试',regression:'补丁已有测试'};
export function PatchCheck({fix,update}:{fix:IssueAutoFix;update:(f:IssueAutoFix)=>void}) {
  const [regression,reg] = useState(fix.validation?.regression ?? '');
  const [existing,base] = useState(fix.validation?.existing ?? '');
  const [retry,setRetry] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function check(action:string) {
    setBusy(true); setError('');
    try {
      const result = await request<{fix?:IssueAutoFix; regression?:string}>('/api/issues/'+fix.issue_id+'/auto-fix/verify',
        {method:'POST',body:JSON.stringify({action,regression,existing,retry})});
      if(result.regression) reg(result.regression);
      if(result.fix) update(result.fix);
    } catch(e){setError((e as Error).message)} finally{setBusy(false)}
  }
  const v=fix.validation;
  return <section className="space-y-2 rounded-xl border border-indigo-200 p-4 text-xs leading-5 dark:border-indigo-900">
    <h3 className="font-semibold text-indigo-600 dark:text-indigo-300">修复验证 · Python 单文件</h3>
    <p>从 solution 导入函数，用 test_ 开头的无参函数和 assert 编写测试。确认代码后才在 Docker 或独立节点运行。每次验证后需重新审核。</p>
    <button disabled={busy} className="text-indigo-500" onClick={()=>check('draft')}>调用模型起草复现测试</button>
    <textarea value={regression} onChange={e=>reg(e.target.value)} rows={4} className="block w-full rounded border bg-transparent p-2 font-mono" placeholder="复现测试 · 旧版失败，补丁通过"/>
    <textarea value={existing} onChange={e=>base(e.target.value)} rows={4} className="block w-full rounded border bg-transparent p-2 font-mono" placeholder="已有测试 · 两个版本均应通过"/>
    <label className="block"><input type="checkbox" checked={retry} onChange={e=>setRetry(e.target.checked)}/> 失败时允许向当前模型发送失败输出和原文件，重生成并测试一次</label>
    <button disabled={busy||!regression.trim()||!existing.trim()} onClick={()=>check('verify')} className="rounded bg-indigo-600 px-3 py-2 text-white disabled:opacity-50">{busy?'处理中…':'隔离运行并比较'}</button>
    {error && <p role="alert" className="text-rose-500">{error}</p>}
    {v?.results && <><b className="block">{v.state==='verified'?'复现与回归均已验证':'验证未通过，请检查输出'}{v.prior ? ' · 已尝试一次重生成' : ''}</b>
      {v.results.map(r=><details key={r.stage}><summary className="cursor-pointer">{stages[r.stage]} · {r.status} · {r.ms} ms</summary><pre className="overflow-auto">{r.output}</pre></details>)}</>}
  </section>
}
