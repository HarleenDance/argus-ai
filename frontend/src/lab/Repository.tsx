import { tr } from '../lab/locale';
import { useState } from 'react';
import { Scope, post, btn, soft, card, row, input, useRun } from './ui';
type Tree = { sha: string; paths: string[]; truncated: boolean };
export function Repository({ ctx, onImported }: { ctx: Scope; onImported?: (folder: string) => void }) {
  const [ref, branch] = useState('main'),
    [token, auth] = useState(''),
    [tree, set] = useState<Tree>(),
    [paths, check] = useState<string[]>([]),
    [query, search] = useState(''),
    [dest, show] = useState('');
  const { run, busy, notice } = useRun();
  function load(save: boolean) {
    void run(async () => {
      show('');
      const body = { repo: ctx.repo, ref, token: token || null };
      if (!save) {
        check([]);
        set(undefined);
        set(await post<Tree>('github', body));
        return;
      }
      try {
        const { folder } = await post<{ folder: string }>('github', { ...body, sha: tree?.sha, paths });
        if (onImported) onImported(folder);
        else show(folder);
      } finally {
        auth('');
      }
    });
  }
  return (
    <fieldset className={card} disabled={busy}>
      <h2 className="font-bold">{tr('从 GitHub 导入到工作区', 'Import from GitHub')}</h2>
      <p>
        {tr(
          '上方填写 owner/repo。仅访问授权仓库。凭证经本服务转交 GitHub，限当前请求，后端不保存。选择尽量小的只读范围。',
          'Enter owner/repo above. Use authorized repositories only. The server forwards your token to GitHub without storing it. Limit read permissions.',
        )}
      </p>
      <input
        className={input}
        value={ref}
        placeholder={tr('分支或提交号', 'Branch or SHA')}
        onChange={(e) => {
          branch(e.target.value);
          set(undefined);
          check([]);
        }}
      />
      <input
        className={input}
        type="password"
        autoComplete="off"
        placeholder={tr(
          '可选个人只读令牌，公开仓库可留空',
          'Optional read-only token for private repositories',
        )}
        value={token}
        onChange={(e) => auth(e.target.value)}
      />
      <button className={soft} onClick={() => load(false)}>
        {tr('预览文件列表', 'Preview files')}
      </button>
      {notice}
      {tree && (
        <>
          <p>
            {tr('提交', 'Commit ')} {tree.sha.slice(0, 10)} {tr('· 已选', '· Selected ')} {paths.length}
            {tr('/20 · 最多 500 KB', '/20 · 500 KB total')}{' '}
            {tree.truncated ? tr('· 目录已截断', '· Truncated') : ''}
          </p>
          <input
            className={input}
            value={query}
            placeholder={tr('筛选文件', 'Filter files')}
            onChange={(e) => search(e.target.value)}
          />
          <div className="max-h-64 overflow-auto">
            {tree.paths
              .filter((n) => n.includes(query))
              .map((n) => (
                <label key={n} className="block break-all p-1 font-mono text-xs">
                  <input
                    type="checkbox"
                    checked={paths.includes(n)}
                    disabled={!paths.includes(n) && paths.length >= 20}
                    onChange={(e) => check(e.target.checked ? [...paths, n] : paths.filter((x) => x !== n))}
                  />{' '}
                  {n}
                </label>
              ))}
          </div>
          <div className={row}>
            <button className={btn} disabled={!paths.length} onClick={() => load(true)}>
              {tr('导入到独立新目录', 'Import into a new folder')}
            </button>
            {dest && (
              <a className={soft} href={'/studio?folder=' + encodeURIComponent(dest)}>
                {tr('查看架构 ·', 'View architecture ·')} {dest}
              </a>
            )}
          </div>
        </>
      )}
    </fieldset>
  );
}
