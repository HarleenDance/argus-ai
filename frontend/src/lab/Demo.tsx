import { useState } from 'react';
import { Link } from 'react-router-dom';
import { FlaskConical, ArrowRight, CheckCircle2, AlertCircle, ShieldCheck } from 'lucide-react';
import { Language, tr } from './locale';

export function Demo() {
  const [boundary, include] = useState(false),
    [fixed, patch] = useState(false);
  const cases = boundary ? [16, 18, 20] : [16, 20];
  const rows = cases.map((age) => ({ age, want: age >= 18, got: fixed ? age >= 18 : age > 18 }));
  const failed = rows.filter((x) => x.want !== x.got).length;
  const steps = [
    tr('审查变更', 'Review change'),
    tr('构造反例', 'Probe boundary'),
    tr('验证补丁', 'Verify fix'),
  ];
  const current = fixed ? 2 : boundary ? 1 : 0;
  const title = tr('满 18 岁可以报名吗？', 'Can an 18-year-old sign up?');
  return (
    <main className="min-h-screen bg-[#0c1224] px-5 py-8 text-slate-100 sm:py-12">
      <div className="mx-auto max-w-5xl space-y-8">
        <header className="flex items-center justify-between gap-3">
          <Link className="flex items-center gap-2 text-xl font-bold" to="/login">
            <ShieldCheck className="text-teal-300" /> Argus AI
          </Link>
          <div className="flex items-center gap-4">
            <Language />
            <Link to="/login" className="text-sm text-slate-200">
              {tr('进入平台', 'Sign in')}
            </Link>
          </div>
        </header>
        <div>
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-teal-400/30 bg-teal-300/10 px-3 py-1 text-xs text-teal-200">
            <FlaskConical size={14} />
            {tr('浏览器内演示 · 无需密钥', 'In-browser demo · No API key')}
          </div>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
          <p className="mt-3 max-w-3xl leading-7 text-slate-300">
            {tr(
              '两份模拟审查都没发现问题，已有测试也通过了。加入一位刚满 18 岁的申请人，看看结果。',
              'Registration starts at age 18. Both simulated reviewers missed an error and the existing tests pass. Try the exact boundary.',
            )}
          </p>
        </div>
        <nav className="grid grid-cols-3 gap-2">
          {steps.map((s, i) => (
            <button
              key={s}
              className={
                'rounded-lg border px-2 py-3 text-sm sm:text-left sm:px-5 ' +
                (i === current
                  ? 'border-teal-300 bg-teal-300/10 text-teal-200'
                  : 'border-slate-700 text-slate-400')
              }
              onClick={() => {
                include(i > 0);
                patch(i === 2);
              }}
            >
              0{i + 1}　{s}
            </button>
          ))}
        </nav>
        <div className="grid gap-5 md:grid-cols-2">
          <section className="overflow-hidden rounded-2xl border border-slate-700 bg-slate-900">
            <div className="flex justify-between border-b border-slate-700 px-5 py-4 text-sm">
              <code>registration.ts</code>
              <span className="text-slate-400">{tr('代码差异', 'Diff')}</span>
            </div>
            <pre className="overflow-x-auto py-6 text-sm leading-8">
              <div className="px-4 text-sky-200"> function eligible(age: number) {'{'}</div>
              <div
                className={
                  'px-4 ' +
                  (fixed ? 'bg-rose-400/10 text-rose-300 line-through' : 'bg-amber-300/10 text-amber-200')
                }
              >
                {fixed ? '-' : ' '} return age &gt; 18;
              </div>
              {fixed && <div className="bg-teal-300/10 px-4 text-teal-200">+ return age &gt;= 18;</div>}
              <div className="px-4 text-sky-200"> {'}'}</div>
            </pre>
            <div className="mx-5 mb-5 rounded-xl bg-slate-800 px-4 py-3 text-sm leading-6">
              <b className="text-indigo-300">{tr('规则', 'Rule')}</b>
              <p>
                {tr(
                  '年龄至少 18 岁，恰好 18 岁也符合条件。',
                  'Age must be at least 18. The cutoff is inclusive.',
                )}
              </p>
            </div>
          </section>
          <section className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
            <h2 className="mb-4 flex items-center justify-between font-semibold">
              {tr('实际计算结果', 'Computed results')}
              <span className={failed ? 'text-rose-300' : 'text-teal-200'}>
                {rows.length - failed}/{rows.length} {tr('通过', 'passed')}
              </span>
            </h2>
            <table className="w-full text-left text-sm">
              <thead className="text-slate-400">
                <tr>
                  {[
                    tr('年龄', 'Age'),
                    tr('预期', 'Expected'),
                    tr('实际', 'Actual'),
                    tr('结果', 'Result'),
                  ].map((s) => (
                    <th className="pb-3" key={s}>
                      {s}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.age} className="border-t border-slate-700 font-mono">
                    <td className="py-3">{x.age}</td>
                    <td>{String(x.want)}</td>
                    <td>{String(x.got)}</td>
                    <td>
                      {x.want === x.got ? (
                        <CheckCircle2 className="text-teal-300" size={18} />
                      ) : (
                        <AlertCircle className="text-rose-300" size={18} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-4 text-sm text-slate-300" role="status">
              {!boundary
                ? tr('只验证了两侧，边界值还没测。', 'The boundary is still untested.')
                : failed
                  ? tr('18 岁被错误拒绝，已复现。', 'Reproduced. Age 18 was rejected.')
                  : tr('修复通过，原有两项测试仍然通过。', 'Boundary fixed. Both existing tests still pass.')}
            </p>
          </section>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="max-w-lg text-xs leading-5 text-slate-400">
            {tr(
              '固定示例只运行本页的判断逻辑，不上传代码、不调用模型，也不会修改你的项目。',
              'This fixed example runs in your browser. It sends no code, calls no models and makes no project changes.',
            )}
          </p>
          <button
            className="inline-flex items-center gap-3 rounded-xl bg-teal-300 px-5 py-3 font-bold text-slate-950 hover:bg-teal-200"
            onClick={() => {
              if (fixed) {
                include(false);
                patch(false);
              } else if (boundary) patch(true);
              else include(true);
            }}
          >
            {fixed
              ? tr('重新体验', 'Restart')
              : boundary
                ? tr('应用示例补丁并复测', 'Apply sample fix and retest')
                : tr('加入 18 岁反例', 'Test age 18')}{' '}
            <ArrowRight size={18} />
          </button>
        </div>
        <a href={location.protocol === 'file:' ? 'https://github.com/HarleenDance/argus-ai/tree/v0.58.0/benchmarks' : '/benchmark.html'} className="inline-block text-sm font-medium text-teal-300 underline">
          {tr('查看公开评测与漏报样本 →', 'Explore public benchmarks and missed cases (Chinese) →')}
        </a>
      </div>
    </main>
  );
}
