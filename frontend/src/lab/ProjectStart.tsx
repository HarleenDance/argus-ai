import { useEffect, useState } from 'react';
import { FolderOpen, Github, History, ArrowRight, FileDiff } from 'lucide-react';
import { request } from '../lib/api';
import { tr } from './locale';
import { btn, soft, input, row, post, useRun } from './ui';
import { Repository } from './Repository';

type Recent = { folder: string; count: number; updated: string };
type Entry = { path: string; file: File };
const sensitive =
  /credential|password|api[_-]?key|access[_-]?token|private[_-]?key|auth[_-]?token|client[_-]?secret|bearer\s+\S|-----BEGIN|gh[pousr]_\w{15}|sk-[\w-]{18}|\0/i;
const ignored = /(^|\/)(\.|(?:node_modules|vendor|venv|dist|build|private|secrets?|secrets?\.py)(?:\/|$))/i;

async function readFile(entry: Entry) {
  const buffer = await entry.file.arrayBuffer();
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new Error(entry.path + tr(' 需要 UTF-8 编码', ' requires UTF-8'));
  }
  if (!content || sensitive.test(content))
    throw new Error(
      entry.path +
        tr(
          ' 可能含敏感字段、二进制或空文件，未发送。请取消勾选。',
          ' may contain a secret, binary or empty data. Deselect it. No upload was made.',
        ),
    );
  return { path: entry.path, content };
}

export function ProjectStart({
  open,
  busy,
  active,
}: {
  open: (name: string, repo?: string) => void;
  busy: boolean;
  active: string;
}) {
  const [mode, choose] = useState(''),
    [repo, setRepo] = useState('');
  const [recent, setRecent] = useState<Recent[]>([]),
    [unavailable, warn] = useState(false);
  const [name, rename] = useState(''),
    [files, setFiles] = useState<Entry[]>([]),
    [total, count] = useState(0);
  const [query, search] = useState(''),
    [picked, pick] = useState<Entry[]>([]);
  const { run, notice, busy: uploading } = useRun();
  useEffect(() => {
    let live = true;
    void request<Recent[]>('/api/lab/snapshots')
      .then((r) => {
        if (live) setRecent(r);
      })
      .catch(() => {
        if (live) warn(true);
      });
    return () => {
      live = false;
    };
  }, [active]);
  const size = picked.reduce((a, b) => a + b.file.size, 0);
  const visible = files.filter((x) => x.path.toLowerCase().includes(query.toLowerCase()));
  function list(input: FileList | null) {
    const entries = Array.from(input || []);
    rename(
      (entries[0]?.webkitRelativePath.split('/')[0] || 'project')
        .replace(/[^\p{L}\p{N}_-]+/gu, '-')
        .slice(0, 64),
    );
    pick([]);
    search('');
    count(entries.length);
    setFiles(
      entries
        .map((file) => ({ file, path: file.webkitRelativePath.split('/').slice(1).join('/') }))
        .filter(
          ({ file, path }) =>
            file.size > 0 &&
            file.size <= 60000 &&
            /\.(py|tsx?|jsx?|go|java)$/i.test(path) &&
            !ignored.test(path) &&
            !sensitive.test(path),
        )
        .sort((a, b) => a.path.localeCompare(b.path)),
    );
  }
  const go = (folder: string) => {
    choose('');
    pick([]);
    setFiles([]);
    count(0);
    open(folder, mode === 'github' ? repo : undefined);
  };
  return (
    <fieldset
      disabled={busy || uploading}
      className="space-y-4 rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50 via-white to-teal-50 p-5 dark:border-zinc-700 dark:from-indigo-950 dark:via-zinc-900 dark:to-zinc-900"
    >
      <div className={row + ' justify-between'}>
        <div>
          <h2 className="text-lg font-bold">{tr('打开项目', 'Open a project')}</h2>
          <p className="mt-1 text-xs">
            {tr(
              '选取源码 → 查看调用关系 → 检查变更影响。全程无需模型。',
              'Select source → explore calls → check change impact. No model required.',
            )}
          </p>
        </div>
        <div className={row}>
          {[
            ['local', tr('选择本地目录', 'Local folder')],
            ['github', 'GitHub'],
          ].map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-expanded={mode === key}
              className={
                (mode === key || (!mode && key === 'local') ? btn : soft) + ' inline-flex items-center gap-2'
              }
              onClick={() => choose(mode === key ? '' : key)}
            >
              {key === 'local' ? <FolderOpen size={16} /> : <Github size={16} />}
              {label}
            </button>
          ))}
        </div>
      </div>
      {mode === 'github' && (
        <div className="space-y-2">
          <input
            aria-label="GitHub owner/repo"
            placeholder="owner/repo"
            value={repo}
            className={input}
            onChange={(e) => setRepo(e.target.value.trim())}
          />
          <Repository key={repo} ctx={{ repo }} onImported={go} />
        </div>
      )}
      {mode === 'local' && (
        <div className="space-y-3">
          <p>
            {tr(
              '仅在本机筛选文件名。确认后将勾选的源码复制到当前 Argus 服务的个人工作区，保留原目录。敏感信息筛查可能遗漏，请先核对。',
              'Names are filtered locally. Confirm to copy selected files into your workspace on this Argus server. Original files stay unchanged. Check for secrets before importing.',
            )}
          </p>
          <input
            aria-label={tr('项目文件夹', 'Project directory')}
            className="max-w-full"
            type="file"
            multiple
            {...{ webkitdirectory: '' }}
            onChange={(e) => {
              list(e.target.files);
              e.target.value = '';
            }}
          />
          <p className="text-xs">
            {tr(
              '支持 Python、Java、Go、JS、TS。跳过隐藏目录、常见依赖与构建目录、空文件和超过 60 KB 的文件。',
              'Python, Java, Go, JS, TS. Skips hidden files, common dependencies, builds, empty files and files over 60 KB.',
            )}
          </p>
          {total > 0 && (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  className={input}
                  value={name}
                  aria-label={tr('项目名称', 'Project name')}
                  maxLength={64}
                  onChange={(e) => rename(e.target.value)}
                />
                <input
                  className={input}
                  placeholder={tr('按相对路径筛选', 'Filter by path')}
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </div>
              <div className={row}>
                <span>
                  {tr('可选', 'Eligible')} {files.length} / {total} · {tr('匹配', 'Matched')} {visible.length}
                </span>
                <button
                  type="button"
                  className={soft}
                  disabled={
                    !visible.length ||
                    visible.length > 20 ||
                    visible.reduce((s, x) => s + x.file.size, 0) > 500000
                  }
                  onClick={() => pick(visible)}
                >
                  {tr('仅选匹配项', 'Select matches only')}
                </button>
                <button type="button" className={soft} onClick={() => pick([])}>
                  {tr('清空', 'Clear')}
                </button>
              </div>
              <div className="max-h-56 overflow-auto rounded-lg bg-white/70 dark:bg-zinc-950">
                {visible.slice(0, 250).map((x) => (
                  <label
                    className="flex cursor-pointer items-start gap-2 p-1.5 font-mono text-xs hover:bg-indigo-100 dark:hover:bg-zinc-800"
                    key={x.path}
                  >
                    <input
                      type="checkbox"
                      checked={picked.includes(x)}
                      disabled={!picked.includes(x) && (picked.length >= 20 || size + x.file.size > 500000)}
                      onChange={(e) =>
                        pick(e.target.checked ? [...picked, x] : picked.filter((y) => y !== x))
                      }
                    />
                    <span className="flex-1 break-all">{x.path}</span> {(x.file.size / 1000).toFixed(1)} KB
                  </label>
                ))}
                {visible.length > 250 &&
                  tr('仅显示前 250 项，请缩小筛选范围', 'Showing 250. Narrow your filter.')}
              </div>
              <div className={row}>
                <button
                  type="button"
                  className={btn}
                  disabled={!picked.length || !name.trim() || sensitive.test(name)}
                  onClick={() =>
                    run(async () => {
                      const payload = await Promise.all(picked.map(readFile));
                      const result = await post<{ folder: string }>('snapshots', {
                        project: name.trim(),
                        files: payload,
                      });
                      go(result.folder);
                    })
                  }
                >
                  {tr('确认导入并构建图谱', 'Import and build graph')}
                </button>
                <span>
                  {picked.length}/20 · {(size / 1000).toFixed(1)}/500 KB
                </span>
              </div>
              {picked.some((x) => !visible.includes(x)) && (
                <p role="status">
                  {tr('筛选外仍有已选文件', 'Some selected files are hidden by your filter')}
                </p>
              )}
              {picked.length > 0 && (
                <p className="break-all text-xs">{picked.map((x) => x.path).join(' · ')}</p>
              )}
            </>
          )}
          {notice}
        </div>
      )}
      {!mode && recent.length > 0 && (
        <div className={row}>
          <History size={15} />
          {tr('最近导入', 'Recent imports')}
          {recent.map((item) => (
            <button
              key={item.folder}
              type="button"
              title={item.folder + ' · ' + new Date(item.updated).toLocaleString()}
              className="inline-flex max-w-full items-center gap-2 rounded-lg border border-slate-200 px-2 py-1.5 text-xs hover:border-indigo-500 dark:border-zinc-700"
              onClick={() => go(item.folder)}
            >
              <span className="truncate">{item.folder}</span> · {item.count}
              <ArrowRight size={13} />
            </button>
          ))}
        </div>
      )}
      {unavailable && (
        <p>{tr('最近记录加载失败，可手动填写目录。', 'Recent imports unavailable. Enter a folder below.')}</p>
      )}
    </fieldset>
  );
}

export function PatchInput({ edit }: { edit: (s: string) => void }) {
  const { run, notice, busy } = useRun();
  return (
    <div className="mt-3 space-y-2">
      <label className={row + ' text-xs'}>
        <FileDiff size={16} />
        {tr('读取补丁或在下方粘贴', 'Load a patch or paste below')}
        <input
          disabled={busy}
          className="max-w-full"
          type="file"
          accept=".patch,.diff"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            edit('');
            void run(async () => {
              if (file.size > 200000)
                throw new Error(tr('补丁超过 200 KB，请拆分', 'Split patches over 200 KB'));
              const { content } = await readFile({ file, path: file.name });
              if (!/^\+\+\+ /m.test(content) || !/^@@ /m.test(content))
                throw new Error(tr('请使用 unified diff', 'Expected a unified diff'));
              edit(content.replace(/\r\n/g, '\n'));
            });
          }}
        />
      </label>
      <p className="text-xs">
        {tr('在仓库根目录执行', 'Run at repository root')} <code>git diff HEAD --output=changes.diff</code> ·{' '}
        {tr('不含未跟踪文件，请检查敏感内容。', 'Excludes untracked files. Check for secrets.')}
      </p>
      {notice}
    </div>
  );
}
