import { tr } from '../lab/locale';
import { useState } from 'react';
import { Code, Scope, post, pretty, btn, card, input, useRun } from './ui';
const example = (required: boolean) =>
  pretty({
    openapi: '3.0.3',
    paths: {
      '/orders': {
        get: {
          parameters: [{ name: 'page', in: 'query', required, schema: { type: 'integer' } }],
          responses: { 200: { description: 'OK' } },
        },
      },
    },
  });
type Diff = {
  operations: number;
  rows: { method: string; path: string; field: string; reason: string; callers: string[] }[];
};
export function Contracts({ ctx }: { ctx: Scope }) {
  const [before, left] = useState(example(false)),
    [after, right] = useState(example(true)),
    [folder, root] = useState(''),
    [diff, set] = useState<Diff>();
  const { run, busy, notice } = useRun();
  return (
    <fieldset disabled={busy} className={card} onChange={() => set(undefined)}>
      <h2 className="font-bold">{tr('API 契约检测 · OpenAPI 3 JSON', 'API contract · OpenAPI 3 JSON')}</h2>
      <div className="grid gap-3 md:grid-cols-2">
        <Code lines={12} label={tr('旧版接口', 'Before')} text={before} edit={left} />
        <Code lines={12} label={tr('新版接口', 'After')} text={after} edit={right} />
      </div>
      <input
        className={input}
        placeholder={tr(
          '可选工作区目录，按路径字符串查找可能的调用方',
          'Optional workspace folder for route lookup',
        )}
        value={folder}
        onChange={(e) => root(e.target.value)}
      />
      <button
        className={btn}
        onClick={() =>
          run(async () =>
            set(
              await post('contracts', {
                ...ctx,
                folder,
                before: JSON.parse(before),
                after: JSON.parse(after),
              }),
            ),
          )
        }
      >
        {tr('比较接口', 'Compare APIs')}
      </button>
      {notice}
      {diff && (
        <>
          <p>
            {tr('检查', 'Checked ')} {diff.operations} {tr('个原接口 ·', ' original operations · ')}{' '}
            {diff.rows.length} {tr('个兼容性线索', ' compatibility signals')}
          </p>
          {diff.rows.map((r, i) => (
            <div className={card} key={i}>
              <b>
                {r.method} {r.path}
              </b>{' '}
              · {r.field} ·{' '}
              {(
                {
                  endpoint_removed: tr('接口移除', 'Operation removed'),
                  removed: tr('字段或响应移除', 'Field or response removed'),
                  type_changed: tr('类型变化', 'Type changed'),
                  required_changed: tr('必填约束变化', 'Required flag changed'),
                  enum_changed: tr('枚举变化', 'Enum changed'),
                  required_added: tr('新增必填参数', 'New required parameter'),
                } as Record<string, string>
              )[r.reason] || r.reason}
              <p>
                {tr('可能的调用方 ·', 'Possible callers ·')}{' '}
                {r.callers.join(' · ') || tr('无直接匹配', 'No direct match')}
              </p>
            </div>
          ))}
        </>
      )}
      <small>
        {tr(
          '检查接口移除、必填、枚举、类型和成功响应字段。无匹配不代表完全兼容。',
          'Checks removed operations, requirements, enums, types and success fields. Results do not guarantee compatibility.',
        )}
      </small>
    </fieldset>
  );
}
