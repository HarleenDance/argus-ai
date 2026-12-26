import { tr } from '../lab/locale';
import { useState } from 'react';
import { Code, Output, Scope, post, pretty, btn, soft, card, row, input, useRun } from './ui';
const sample = 'def average(xs):\n    return sum(xs) / len(xs)';
const demo = [
  { args: [[]], expected: 0 },
  { args: [[2, 4]], expected: 3 },
  { args: [[-1, 1]], expected: 0 },
];
type Run = { id: string; status: string; tests: string; output: string; coverage: number };
function Probes({ ctx }: { ctx: Scope }) {
  const [source, code] = useState(sample),
    [fn, name] = useState('average'),
    [contract, describe] = useState(
      tr('空列表返回 0，其他列表返回均值', 'Return zero for an empty list, otherwise the mean'),
    ),
    [cases, write] = useState(pretty(demo));
  const [result, set] = useState<Run>(),
    { run, notice, busy } = useRun();
  const [path, setPath] = useState('');
  const body = { ...ctx, path, source, function: fn, contract };
  return (
    <fieldset disabled={busy} className={card} onChange={() => set(undefined)}>
      <h2 className="font-bold">{tr('主动寻找反例 · Python', 'Find counterexamples · Python')}</h2>
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="space-y-2">
          {ctx.review_id && (
            <input
              className={input}
              placeholder={tr('变更相对路径，用于核对报告行号', 'Relative path for matching changed lines')}
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
          )}
          <Code label={tr('完整函数', 'Complete function')} text={source} edit={code} lines={7} />
          <input
            className={input}
            aria-label={tr('函数名', 'Function name')}
            value={fn}
            onChange={(e) => name(e.target.value)}
          />
          <Code label={tr('预期行为', 'Expected behavior')} text={contract} edit={describe} lines={2} />
        </div>
        <Code
          label={tr(
            '输入与预期 · 填 expected 或 raises 异常类型',
            'Inputs and expected values or exception names under raises',
          )}
          text={cases}
          edit={write}
          lines={14}
        />
      </div>
      <div className={row}>
        <button
          className={soft}
          onClick={() =>
            run(async () => {
              write(pretty((await post<{ examples: unknown }>('suggest', body)).examples));
              set(undefined);
            })
          }
        >
          {tr('本地生成输入', 'Generate inputs locally')}
        </button>
        <button
          className={soft}
          onClick={() =>
            run(async () => {
              write(pretty((await post<{ cases: unknown }>('generate', body)).cases));
              set(undefined);
            })
          }
        >
          {tr(
            '发送函数及预期给模型生成（可能计费）',
            'Send function and contract to model (may incur charges)',
          )}
        </button>
        <button
          className={btn}
          onClick={() =>
            run(async () => {
              set(undefined);
              set(await post<Run>('probe', { ...body, cases: JSON.parse(cases) }));
            })
          }
        >
          {tr('确认预期并隔离执行', 'Confirm and run in isolation')}
        </button>
      </div>
      <p className="text-xs">
        {tr(
          '生成会替换右侧内容。先核对业务预期。失败是待复现线索，通过仅覆盖当前用例。仅 Docker 或独立节点可执行。',
          'Generation replaces the cases. Check expectations first. Failures need investigation. Execution requires Docker or an isolated worker.',
        )}
      </p>
      {notice}
      {result && (
        <>
          <strong>
            {result.status} · {result.coverage ?? '–'}% · {result.id}
          </strong>
          <Output value={result.output} />
          <details>
            <summary>{tr('复现测试', 'Reproduction tests')}</summary>
            <Output value={result.tests} />
          </details>
        </>
      )}
    </fieldset>
  );
}
type Mutation = {
  score: number | null;
  valid: number;
  killed: number;
  baseline: Run;
  rows: { line: number; before: string; after: string; state: string; output: string }[];
};
function Mutate({ ctx }: { ctx: Scope }) {
  const [source, edit] = useState('def adult(age):\n    return age >= 18');
  const [tests, write] = useState(
    'from solution import adult\ndef test_adult():\n    assert adult(20)\n    assert not adult(16)',
  );
  const [limit, setLimit] = useState(4),
    [data, set] = useState<Mutation>(),
    { run, notice, busy } = useRun();
  return (
    <fieldset disabled={busy} className={card} onChange={() => set(undefined)}>
      <h2 className="font-bold">{tr('变异测试 · Python', 'Mutation testing · Python')}</h2>
      <p>
        {tr(
          '先跑原版，再逐个替换比较、算术或布尔运算符。试着添加 assert adult(18)，检查测试能否发现边界变化。',
          'Check the original, then change operators one at a time. Add assert adult(18) and see if it catches the boundary change.',
        )}
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <Code label={tr('被测代码', 'Implementation')} text={source} edit={edit} />
        <Code label={tr('测试代码', 'Tests')} text={tests} edit={write} />
      </div>
      <div className={row}>
        <label>
          {tr('最多变异数', 'Maximum mutants')}{' '}
          <input
            className="w-16 bg-transparent"
            type="number"
            min={1}
            max={8}
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
          />
        </label>
        <button
          className={btn}
          onClick={() =>
            run(async () => set(await post<Mutation>('mutation', { ...ctx, source, tests, limit })))
          }
        >
          {tr('隔离运行变异测试', 'Run isolated mutation tests')}
        </button>
      </div>
      {notice}
      {data && (
        <>
          <p>
            {tr('基线', 'Baseline')} {data.baseline.status} {tr('· 发现', '· Detected ')} {data.killed} /{' '}
            {data.valid} {tr('· 变异得分', '· Mutation score ')}{' '}
            {data.score === null ? tr('无有效样本', 'No valid cases') : Math.round(100 * data.score) + '%'}
          </p>
          {data.baseline.status !== 'passed' && <Output value={data.baseline.output} />}
          {data.rows.map((r, i) => (
            <details key={i} className={card}>
              <summary className="cursor-pointer break-all">
                L{r.line} ·{' '}
                {r.state === 'survived'
                  ? tr('未检出', 'None detected')
                  : r.state === 'killed'
                    ? tr('已检出', 'Killed')
                    : tr('结果不明', 'Unknown')}{' '}
                · {r.before} → {r.after}
              </summary>
              <Output value={r.output} />
            </details>
          ))}
        </>
      )}
      <small>
        {tr(
          '未检出可能源于等价变异或测试不足。超时和无效执行不计入分母。',
          'Survivors can be equivalent or indicate missing tests. Timeouts and invalid runs are excluded.',
        )}
      </small>
    </fieldset>
  );
}
function Delta({ ctx }: { ctx: Scope }) {
  const [d, set] = useState<{
      previous: string;
      before: string;
      after: string;
      files: Record<string, string[]>;
      issues: { path: string; title: string; state: string }[];
    }>(),
    { run, notice, busy } = useRun();
  return (
    <div className={card}>
      <h2 className="font-bold">{tr('PR 增量审查', 'Incremental PR review')}</h2>
      <p>
        {tr(
          '从 PR 报告带入审查 ID，与本账号相同仓库和 PR 的上一份报告比较。管理员可在仓库绑定中开启 incremental。',
          'Use a PR review ID to compare the previous report for the same account, repository and PR. Admins can enable incremental mode for a repository.',
        )}
      </p>
      <button
        className={btn}
        disabled={busy || !ctx.review_id}
        onClick={() => run(async () => set(await post('delta', ctx)))}
      >
        {tr('对比最近两次提交', 'Compare two commits')}
      </button>
      {notice}
      {d && (
        <>
          <a className="text-indigo-500" href={'/reports/' + d.previous}>
            {d.before?.slice(0, 10)} → {d.after?.slice(0, 10)}
          </a>
          {['changed', 'included', 'skipped', 'removed'].map((k, i) => (
            <p key={k}>
              {
                [
                  tr('变化', 'Changed'),
                  tr('送审候选', 'Selected'),
                  tr('跳过', 'Skipped'),
                  tr('移出差异', 'Removed'),
                ][i]
              }{' '}
              · {d.files[k].join('、') || '—'}
            </p>
          ))}
          {d.issues.map((x, i) => (
            <p key={i}>
              {
                (
                  {
                    new: tr('新增', 'New'),
                    retained: tr('仍存在', 'Retained'),
                    skipped: tr('未复查', 'Skipped'),
                    recheck: tr('待复验', 'Recheck'),
                  } as Record<string, string>
                )[x.state]
              }{' '}
              · {x.path} · {x.title}
            </p>
          ))}
          <small>
            {tr(
              '按路径、类别和标题对照。未再次报告不能证明已修复。',
              'Matches path, category and title. An absent finding does not establish a fix.',
            )}
          </small>
        </>
      )}
    </div>
  );
}
import { Batch } from './Batch';
import { Contracts } from './Contracts';
import { Gate } from './Gate';
import { Experiment } from './Experiment';
import { Incident } from './Incident';
import { Health } from './Health';
import { Repository } from './Repository';
import { Share } from './Share';
const sections = [
  tr('反例测试', 'Counterexamples'),
  tr('变异测试', 'Mutations'),
  tr('增量审查', 'Incremental PR'),
  tr('多文件修复', 'Multi-file fix'),
  tr('契约检测', 'API contracts'),
  tr('质量门禁', 'Quality gate'),
  tr('模型回归', 'Experiments'),
  tr('故障复盘', 'Incidents'),
  tr('效能趋势', 'Trends'),
  tr('导入仓库', 'Import repository'),
  tr('限时分享', 'Share'),
];
export function Lab() {
  const params = new URLSearchParams(location.search);
  const [repo, change] = useState(params.get('repo') || 'demo/orders'),
    [review, id] = useState(params.get('review') || '');
  const [index, open] = useState(0);
  const ctx = { repo: repo.trim(), review_id: review.trim() || undefined };
  return (
    <section className="space-y-4">
      <div className={'grid gap-3 rounded-xl bg-indigo-50 p-4 sm:grid-cols-2 dark:bg-indigo-950'}>
        <label>
          {tr('仓库', 'Repository')}
          <input className={input} value={repo} onChange={(e) => change(e.target.value)} />
        </label>
        <label>
          {tr('审查 ID（可从报告带入）', 'Review ID (optional)')}
          <input className={input} value={review} onChange={(e) => id(e.target.value)} />
        </label>
      </div>
      <div className={row}>
        {sections.map((s, i) => (
          <button key={s} className={index === i ? btn : soft} onClick={() => open(i)}>
            {s}
          </button>
        ))}
      </div>
      <div key={repo + review}>
        {index === 0 && <Probes ctx={ctx} />}
        {index === 1 && <Mutate ctx={ctx} />}
        {index === 2 && <Delta ctx={ctx} />}
        {index === 3 && <Batch ctx={ctx} />}
        {index === 4 && <Contracts ctx={ctx} />}
        {index === 5 && <Gate ctx={ctx} />}
        {index === 6 && <Experiment ctx={ctx} />}
        {index === 7 && <Incident ctx={ctx} />}
        {index === 8 && <Health ctx={ctx} />}
        {index === 9 && <Repository ctx={ctx} />}
        {index === 10 && <Share ctx={ctx} />}
      </div>
    </section>
  );
}
