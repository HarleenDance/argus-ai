import { tr } from '../lab/locale';
import { useState } from 'react';
import { request } from '../lib/api';
import { Code, Output, Scope, post, btn, soft, card, input, useRun } from './ui';
type Failed = { id: string; path: string; tests: string; function: string };
export function Incident({ ctx }: { ctx: Scope }) {
  const [rows, list] = useState<Failed[]>(),
    [i, select] = useState(0),
    [reference, ref] = useState(''),
    [line, n] = useState(1),
    [cause, why] = useState(''),
    [remedy, how] = useState(''),
    [fixed, edit] = useState(''),
    [missed, mark] = useState(false),
    [done, set] = useState(false);
  const { busy, run, notice } = useRun(),
    probe = rows?.[i];
  return (
    <fieldset disabled={busy} className={card}>
      <h2 className="font-bold">{tr('线上故障复盘', 'Incident retrospective')}</h2>
      <p>
        {tr(
          '先从报告带入变更，在反例测试中指定路径并复现故障。这里只接收已匹配变更行的失败用例。请脱敏后填写。',
          'Open a report, enter the file path and reproduce the failure in Counterexamples first. Only matched failing tests qualify. Remove sensitive data.',
        )}
      </p>
      <button
        className={soft}
        disabled={!ctx.review_id}
        onClick={() =>
          run(async () => {
            list(await request('/api/lab/probes/' + ctx.review_id));
            select(0);
            set(false);
          })
        }
      >
        {tr('读取失败用例', 'Load failed cases')}
      </button>
      {rows && !rows.length && <p>{tr('没有可登记用例', 'No eligible cases')}</p>}
      {probe && (
        <>
          <select className={input} value={i} onChange={(e) => select(Number(e.target.value))}>
            {rows?.map((r, j) => (
              <option value={j} key={r.id}>
                {r.path} · {r.function} · {r.id.slice(0, 8)}
              </option>
            ))}
          </select>
          <Output value={probe.tests} />
          <input
            className={input}
            value={reference}
            placeholder={tr('故障编号或简短名称', 'Incident reference or short title')}
            onChange={(e) => ref(e.target.value)}
          />
          <label>
            {tr('原报告新增行号', 'Added line in the original report')}
            <input
              className={input}
              type="number"
              min={1}
              value={line}
              onChange={(e) => n(Number(e.target.value))}
            />
          </label>
          <Code label={tr('确认根因', 'Confirmed cause')} lines={2} text={cause} edit={why} />
          <Code label={tr('修复办法', 'Remedy')} lines={2} text={remedy} edit={how} />
          <Code label={tr('修复后的完整 Python 文件', 'Fixed Python file')} text={fixed} edit={edit} />
          <label className="block">
            <input type="checkbox" checked={missed} onChange={(e) => mark(e.target.checked)} />{' '}
            {tr('已确认原审查漏报，登记反馈', 'Confirm the original review missed this issue')}
          </label>
          <p>
            {tr(
              '验证通过后登记 90 天个人缺陷记忆，向竞技场写入两条待确认样本。请在那里核对类别、严重度与预期。',
              'Verification saves a 90-day personal memory and two pending evaluation cases. Check their labels in the arena.',
            )}
          </p>
          <button
            className={btn}
            onClick={() =>
              run(async () => {
                await post('incident', {
                  ...ctx,
                  probe_id: probe.id,
                  reference,
                  line,
                  cause,
                  remedy,
                  fixed,
                  missed,
                });
                list(undefined);
                set(true);
              })
            }
          >
            {tr('确认故障并隔离复测', 'Confirm and retest in isolation')}
          </button>
        </>
      )}
      {done && (
        <p>
          {tr(
            '已保存回归测试和待确认的审查、实现样本',
            'Saved regression tests and pending review and implementation cases',
          )}
        </p>
      )}
      {notice}
    </fieldset>
  );
}
