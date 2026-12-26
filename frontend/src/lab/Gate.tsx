import { tr } from '../lab/locale';
import { useEffect, useState } from 'react';
import { request } from '../lib/api';
import { Code, Scope, post, btn, soft, card, row, input, useRun } from './ui';
type Policy = {
  level: string;
  blocked: string[];
  budget: number;
  require_tests: boolean;
  require_contract: boolean;
  enforce: boolean;
};
type Result = { verdict: string; matched: string[]; reasons: string[]; sha: string };
export function Gate({ ctx }: { ctx: Scope }) {
  const [rules, edit] = useState<Policy>(),
    [out, set] = useState<Result>(),
    [msg, show] = useState('');
  const { run, busy, notice } = useRun();
  useEffect(() => {
    if (ctx.repo)
      void run(async () => edit(await request('/api/lab/rules?repo=' + encodeURIComponent(ctx.repo))));
  }, [ctx.repo]);
  return (
    <fieldset
      disabled={busy}
      className={card}
      onChange={() => {
        show('');
        set(undefined);
      }}
    >
      <h2 className="font-bold">{tr('仓库规则与合并建议', 'Repository rules and merge recommendation')}</h2>
      {rules && (
        <>
          <div className={row}>
            <label>
              {tr('个人仓库策略', 'Personal repository policy')}
              <select
                className={input}
                value={rules.level}
                onChange={(e) => edit({ ...rules, level: e.target.value })}
              >
                <option value="relaxed">{tr('宽松 · 严重', 'Relaxed · Critical')}</option>
                <option value="standard">{tr('标准 · 高危及以上', 'Standard · High or critical')}</option>
                <option value="strict">
                  {tr('严格 · 全部问题及独立复核', 'Strict · All findings and dual review')}
                </option>
              </select>
            </label>
            <label>
              {tr('单次美元预算（0 不限制）', 'Review budget in USD (0 disables)')}
              <input
                className={input}
                type="number"
                step=".01"
                min={0}
                value={rules.budget}
                onChange={(e) => edit({ ...rules, budget: Number(e.target.value) })}
              />
            </label>
          </div>
          <Code
            label={tr(
              '新增代码禁用文本 · 每行一条，忽略大小写',
              'Disallowed text in additions, one phrase per line, case insensitive',
            )}
            text={rules.blocked.join('\n')}
            edit={(s) => edit({ ...rules, blocked: s.split('\n') })}
            lines={3}
          />
          <div className={row}>
            {(['require_tests', 'require_contract', 'enforce'] as const).map((k, i) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={rules[k]}
                  onChange={(e) => edit({ ...rules, [k]: e.target.checked })}
                />{' '}
                {
                  [
                    tr('要求变更行匹配的测试', 'Require tests matching changed lines'),
                    tr('要求契约检查', 'Require contract check'),
                    tr('启用 CI 阻断响应', 'Return blocking CI status'),
                  ][i]
                }
              </label>
            ))}
          </div>
          <button
            className={btn}
            onClick={() =>
              run(async () => {
                await post('rules', {
                  ...rules,
                  repo: ctx.repo,
                  blocked: rules.blocked.map((x) => x.trim()).filter(Boolean),
                });
                show(tr('已保存', 'Saved '));
              })
            }
          >
            {tr('保存仓库规则', 'Save rules')}
          </button>{' '}
          {msg}
          <p>
            {tr(
              '使用报告所属仓库的已保存规则。仅校验静态线索和关联证据，仍需独立 CI。阻断需由团队 CI 调用带完整 SHA 的检查接口。',
              'Checks use saved rules for the report repository. Independent CI is still required. For blocking, call the endpoint with the full commit SHA.',
            )}
          </p>
          <button
            disabled={!ctx.review_id}
            className={soft}
            onClick={() => run(async () => set(await request('/api/lab/gate/' + ctx.review_id)))}
          >
            {tr('检查当前报告', 'Check report')}
          </button>
          {out && (
            <div className={card}>
              <strong>
                {out.verdict === 'eligible'
                  ? tr('满足当前规则，待人工批准', 'Meets current rules, awaiting approval')
                  : tr('暂缓合并', 'Hold merge')}{' '}
                · {out.sha?.slice(0, 12)}
              </strong>
              {out.reasons.map((s) => (
                <p key={s}>• {s}</p>
              ))}
              <small>
                {tr('变更行匹配 ·', 'Matched files ·')} {out.matched.join(', ') || tr('无', 'None')}
              </small>
            </div>
          )}
        </>
      )}
      {notice}
    </fieldset>
  );
}
