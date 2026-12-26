import { tr } from '../lab/locale';
import { useEffect, useState, useRef } from 'react';
import { llmProvidersApi, request } from '../lib/api';
import { Code, Scope, post, btn, soft, card, row, input, useRun } from './ui';
type Profile = {
  model: string;
  prompt: string;
  peer: string | null;
  economy: string | null;
  top_k: number;
  folder: string;
};
type Result = {
  baseline: Record<string, number | null>;
  candidate: Record<string, number | null>;
  excluded: number;
  regressed: string[];
  decision: string;
};
type Params = { baseline: Profile; candidate: Profile; limit: number };
type ExperimentData = {
  id: string;
  revision: number;
  done: number;
  total: number;
  lease: number;
  config: Params;
  result?: Result;
};
const empty: Profile = { model: '', prompt: '', peer: null, economy: null, top_k: 0, folder: '' };
const metrics = {
  cases: tr('配对样本', 'Paired cases'),
  recall: tr('召回率', 'Recall'),
  precision: tr('精确率', 'Precision'),
  false_alarm_rate: tr('无问题样本误报率', 'Clean-case false alarms'),
  verdict_accuracy: tr('结论准确率', 'Verdict accuracy'),
  p95_ms: tr('P95 耗时 (ms)', 'P95 latency (ms)'),
  avg_tokens: tr('平均 token', 'Mean tokens'),
  avg_usd: tr('平均估价 (USD)', 'Mean estimate (USD)'),
};
export function Experiment({ ctx }: { ctx: Scope }) {
  const [models, list] = useState<{ id: string; model: string }[]>([]),
    [data, set] = useState<ExperimentData>(),
    [config, edit] = useState<Params>({ baseline: empty, candidate: empty, limit: 3 });
  const { run, busy, notice } = useRun();
  useEffect(() => {
    if (ctx.repo)
      void run(async () => {
        list((await llmProvidersApi.list('user')).items);
        const previous = await request<ExperimentData | null>(
          '/api/lab/experiment?repo=' + encodeURIComponent(ctx.repo),
        );
        if (previous) {
          set(previous);
          edit(previous.config);
        }
      });
  }, [ctx.repo]);
  const stopped = useRef(false),
    [running, active] = useState(false);
  useEffect(
    () => () => {
      stopped.current = true;
    },
    [],
  );
  async function resume(saved?: ExperimentData, once = false) {
    stopped.current = false;
    active(true);
    try {
      let current = saved || (await post<ExperimentData>('experiment', { ...config, repo: ctx.repo }));
      set(current);
      while (!stopped.current && !current.result) {
        current = await post<ExperimentData>(
          'experiment/' + current.id + '/step?revision=' + current.revision,
          {},
        );
        set(current);
        if (once) break;
      }
    } finally {
      active(false);
    }
  }
  const result = data?.result;
  return (
    <section className={card}>
      {data && (
        <div className={row}>
          <progress max={data.total} value={data.done} />
          <span>
            {tr('已保存', 'Saved ')} {data.done} / {data.total} {tr('步', ' steps')}
          </span>
          {running ? (
            <button
              className={soft}
              onClick={() => {
                stopped.current = true;
              }}
            >
              {tr('当前步骤完成后暂停', 'Pause after step')}
            </button>
          ) : (
            !result && (
              <>
                <button className={btn} disabled={busy} onClick={() => run(() => resume(data))}>
                  {tr('按保存的配置续跑（可能计费）', 'Resume saved settings (may incur charges)')}
                </button>
                <button className={soft} disabled={busy} onClick={() => run(() => resume(data, true))}>
                  {tr('仅执行下一步', 'Run next step only')}
                </button>
              </>
            )
          )}
        </div>
      )}
      <fieldset className="space-y-3" disabled={busy}>
        <h2 className="font-bold">{tr('模型与提示词回归评测', 'Model and prompt regression')}</h2>
        <p>
          {tr(
            '每次保存实验将自动对同仓库的人工确认样本执行 A/B。每组每例至少一次主审，复核与检索可能额外计费。目录非空时开启质证和全量抽检。',
            'Save to run both profiles on confirmed cases for this repository. Each profile makes at least one call per case. Retrieval and verification can cost extra. Adding a folder enables debate and full sampling.',
          )}
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          {(['baseline', 'candidate'] as const).map((k, i) => {
            const p = config[k],
              update = (v: Partial<Profile>) => edit({ ...config, [k]: { ...p, ...v } });
            return (
              <div key={k} className={card}>
                <b>{i ? tr('B · 候选', 'B · Candidate') : tr('A · 基线', 'A · Baseline')}</b>
                {(['model', 'economy', 'peer'] as const).map((m, j) => (
                  <select
                    aria-label={k + m}
                    key={m}
                    className={input}
                    value={p[m] || ''}
                    onChange={(e) => update({ [m]: e.target.value || null })}
                  >
                    <option value="">
                      {
                        [
                          tr('主审模型', 'Primary model'),
                          tr('可选轻量路由', 'Optional economy model'),
                          tr('可选复核模型', 'Optional verifier'),
                        ][j]
                      }
                    </option>
                    {models.map((x) => (
                      <option value={x.id} key={x.id}>
                        {x.model}
                      </option>
                    ))}
                  </select>
                ))}
                {p.peer && (
                  <input
                    className={input}
                    value={p.folder}
                    placeholder={tr('可选质证目录', 'Optional evidence folder')}
                    onChange={(e) => update({ folder: e.target.value })}
                  />
                )}
                <Code
                  label={tr('补充审查提示词', 'Additional review instructions')}
                  text={p.prompt}
                  edit={(prompt) => update({ prompt })}
                  lines={3}
                />
                <label>
                  {tr('个人历史检索条数（0 关闭）', 'History matches (0 disables)')}
                  <input
                    type="number"
                    className={input}
                    min={0}
                    max={5}
                    value={p.top_k}
                    onChange={(e) => update({ top_k: Number(e.target.value) })}
                  />
                </label>
              </div>
            );
          })}
        </div>
        <div className={row}>
          <label>
            {tr('样本上限', 'Maximum cases')}{' '}
            <input
              className="w-16 bg-transparent"
              min={1}
              max={10}
              type="number"
              value={config.limit}
              onChange={(e) => edit({ ...config, limit: Number(e.target.value) })}
            />
          </label>
          <button
            className={btn}
            disabled={!config.baseline.model || !config.candidate.model}
            onClick={() => run(() => resume())}
          >
            {tr('保存实验并发送样本评测', 'Save and send cases for evaluation')}
          </button>
          <button className={soft} onClick={() => edit({ ...config, candidate: config.baseline })}>
            {tr('恢复为基线配置', 'Restore baseline settings')}
          </button>
        </div>
        {notice}
        {result && (
          <>
            <p>
              {tr('上次完成 ·', 'Last run ·')}{' '}
              {result.decision === 'hold'
                ? tr('建议暂缓切换', 'Hold rollout')
                : tr('待人工评估', 'Human review required')}{' '}
              {tr('· 排除', '· Excluded ')} {result.excluded} {tr('对 · 退化', ' pairs · Regression ')}{' '}
              {result.regressed.join(' / ') || tr('未检出', 'None detected')}
            </p>
            <table className="w-full text-left">
              <thead>
                <tr>
                  <th>{tr('指标', 'Metric')}</th>
                  <th>A</th>
                  <th>B</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(metrics).map(([k, title]) => (
                  <tr key={k} className={result.regressed.includes(k) ? 'text-rose-500' : ''}>
                    <td>{title}</td>
                    {[result.baseline, result.candidate].map((a, i) => (
                      <td key={i}>{a[k] === null ? '—' : Number(a[k]?.toFixed(6))}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        <small>
          {tr(
            '实验只保存评测配置，未修改生产模型。检索历史可能包含相似答案，少量样本不能证明模型优劣。',
            'Experiments leave production models unchanged. History may contain similar answers. Small samples cannot establish model superiority.',
          )}
        </small>
      </fieldset>
    </section>
  );
}
