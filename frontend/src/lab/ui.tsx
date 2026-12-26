import { tr } from '../lab/locale';
import { useState } from 'react';
import { request } from '../lib/api';
export const input =
  'w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 dark:bg-zinc-900 dark:text-zinc-100 dark:border-zinc-700';
export const card = 'space-y-3 rounded-xl border border-slate-200 p-4 dark:border-zinc-700';
export const row = 'flex flex-wrap items-center gap-2';
export const btn =
  'rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-40';
export const soft =
  'rounded-lg border border-indigo-300 px-3 py-2 text-sm text-indigo-700 dark:text-indigo-300 disabled:opacity-40';
export type Scope = { repo: string; review_id?: string };
export const post = <T,>(path: string, body: unknown) =>
  request<T>('/api/lab/' + path, { method: 'POST', body: JSON.stringify(body) });
export const pretty = (data: unknown) => JSON.stringify(data, null, 2);
export function Code({
  text,
  edit,
  lines = 5,
  label,
}: {
  text: string;
  edit: (x: string) => void;
  lines?: number;
  label: string;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-semibold">{label}</span>
      <textarea
        rows={lines}
        spellCheck={false}
        className={input + ' font-mono text-xs leading-5'}
        value={text}
        onChange={(e) => edit(e.target.value)}
      />
    </label>
  );
}
export function useRun() {
  const [busy, wait] = useState(false),
    [error, fail] = useState('');
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    wait(true);
    fail('');
    try {
      await fn();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return {
    run,
    busy,
    notice: (
      <>
        {error && (
          <p role="alert" className="break-all text-rose-600">
            {error}
          </p>
        )}
        {busy && <p role="status">{tr('正在处理…', 'Working…')}</p>}
      </>
    ),
  };
}
export function Output({ value }: { value: unknown }) {
  return (
    <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-3 text-xs leading-5 text-teal-200">
      {typeof value === 'string' ? value : pretty(value)}
    </pre>
  );
}
