import { useCallback, useEffect, useMemo, useState } from 'react';
import { GitBranch, GitCommitHorizontal, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { execCommand, runGit } from '../../lib/localAgent';
import { chatApi } from '../../lib/api';
import { useView } from '../../contexts/ViewContext';
import AgentGate, { loadSavedProjectPath } from './AgentGate';

interface GitPanelProps {
  projectName: string;
}

interface StatusEntry {
  /** XY porcelain code, e.g. " M", "M ", "??", "A ". */
  code: string;
  path: string;
}

function parseStatus(stdout: string): { branch: string; entries: StatusEntry[] } {
  let branch = '';
  const entries: StatusEntry[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    if (line.startsWith('## ')) {
      branch = line.slice(3).split('...')[0].trim();
      continue;
    }
    entries.push({ code: line.slice(0, 2), path: line.slice(3).trim() });
  }
  return { branch, entries };
}

function statusLabel(code: string): { label: string; cls: string } {
  if (code.includes('??')) return { label: '新文件', cls: 'text-sky-600 dark:text-sky-400' };
  if (code.includes('D')) return { label: '删除', cls: 'text-rose-600 dark:text-rose-400' };
  if (code.trim() === 'M') return { label: '修改', cls: 'text-amber-600 dark:text-amber-400' };
  if (code.includes('R')) return { label: '重命名', cls: 'text-violet-600 dark:text-violet-400' };
  return { label: code.trim() || '变更', cls: 'text-slate-500 dark:text-zinc-400' };
}

function DiffView({ diff }: { diff: string }) {
  const lines = useMemo(() => diff.split('\n').slice(0, 2000), [diff]);
  return (
    <pre className="max-h-72 overflow-auto rounded-lg bg-slate-950 p-2 font-mono text-[10px] leading-relaxed">
      {lines.map((line, idx) => (
        <div
          key={idx}
          className={[
            'whitespace-pre-wrap break-all',
            line.startsWith('+++') || line.startsWith('---')
              ? 'text-slate-400'
              : line.startsWith('@@')
                ? 'text-violet-400'
                : line.startsWith('+')
                  ? 'text-emerald-400'
                  : line.startsWith('-')
                    ? 'text-rose-400'
                    : 'text-slate-300',
          ].join(' ')}
        >
          {line || ' '}
        </div>
      ))}
    </pre>
  );
}

export default function GitPanel({ projectName }: GitPanelProps) {
  const { view } = useView();
  const [cwd, setCwd] = useState(() => loadSavedProjectPath(projectName));
  const [status, setStatus] = useState<{ branch: string; entries: StatusEntry[] } | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [diff, setDiff] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [committing, setCommitting] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [gitError, setGitError] = useState<string | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [switching, setSwitching] = useState(false);
  const [aiGenerating, setAiGenerating] = useState(false);

  const refresh = useCallback(async () => {
    if (!cwd) return;
    setLoading(true);
    setNotice(null);
    try {
      const [statusRes, logRes, branchRes] = await Promise.all([
        runGit('status', cwd),
        runGit('log', cwd),
        runGit('branch', cwd),
      ]);
      if (!statusRes.ok) {
        setGitError(statusRes.stderr || 'git status 失败');
        setStatus(null);
        return;
      }
      setGitError(null);
      setStatus(parseStatus(statusRes.stdout));
      setLog(logRes.ok ? logRes.stdout.split('\n').filter(Boolean) : []);
      setBranches(
        branchRes.ok
          ? branchRes.stdout
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean)
          : [],
      );
    } catch (err) {
      setGitError(err instanceof Error ? err.message : '刷新失败');
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    if (cwd) void refresh();
  }, [cwd, refresh]);

  const loadDiff = useCallback(async () => {
    if (!cwd) return;
    setLoading(true);
    try {
      const res = await runGit('diff', cwd);
      setDiff(res.stdout || '（没有相对 HEAD 的变更）');
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'diff 失败' });
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  const commit = useCallback(async () => {
    if (!cwd || !commitMessage.trim() || committing) return;
    setCommitting(true);
    setNotice(null);
    try {
      const res = await runGit('commit', cwd, { message: commitMessage.trim() });
      if (res.ok) {
        setNotice({ kind: 'ok', text: '已提交（git add -A + commit）' });
        setCommitMessage('');
        await refresh();
        setDiff('');
      } else {
        setNotice({ kind: 'err', text: res.stderr || '提交失败' });
      }
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : '提交失败' });
    } finally {
      setCommitting(false);
    }
  }, [cwd, commitMessage, committing, refresh]);

  const push = useCallback(async () => {
    if (!cwd) return;
    setLoading(true);
    try {
      const res = await execCommand('git push', cwd);
      setNotice(
        res.ok
          ? { kind: 'ok', text: 'git push 完成' }
          : { kind: 'err', text: res.stderr || 'push 失败' },
      );
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'push 失败' });
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  const checkout = useCallback(
    async (branch: string) => {
      if (!cwd || !branch || switching) return;
      setSwitching(true);
      setNotice(null);
      try {
        const res = await runGit('checkout', cwd, { branch });
        if (res.ok) {
          setNotice({ kind: 'ok', text: `已切换到 ${branch}` });
          await refresh();
        } else {
          setNotice({ kind: 'err', text: res.stderr || '切换分支失败' });
        }
      } catch (err) {
        setNotice({ kind: 'err', text: err instanceof Error ? err.message : '切换分支失败' });
      } finally {
        setSwitching(false);
      }
    },
    [cwd, switching, refresh],
  );

  const generateAiMessage = useCallback(async () => {
    if (!cwd || aiGenerating) return;
    setAiGenerating(true);
    setNotice(null);
    try {
      const diffRes = await runGit('diff', cwd);
      const diffText = diffRes.stdout.trim();
      if (!diffText) {
        setNotice({ kind: 'err', text: '当前没有 diff，先修改文件再生成' });
        return;
      }
      setDiff(diffText);
      const res = await chatApi.generateCommitMessage(view, {
        diff: diffText,
        branch: status?.branch,
      });
      setCommitMessage(res.message);
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'AI 生成失败' });
    } finally {
      setAiGenerating(false);
    }
  }, [cwd, aiGenerating, view, status]);

  const branchOptions = useMemo(() => {
    const current = status?.branch;
    if (current && !branches.includes(current)) return [current, ...branches];
    return branches;
  }, [branches, status]);

  if (!cwd) {
    return <AgentGate projectName={projectName} onReady={setCwd} title="Git 面板" />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-zinc-200">
          <GitBranch className="h-4 w-4 shrink-0 text-indigo-500" />
          {branchOptions.length > 0 ? (
            <select
              value={status?.branch || branchOptions[0]}
              onChange={(e) => void checkout(e.target.value)}
              disabled={switching || loading}
              data-testid="git-branch-select"
              className="max-w-[150px] truncate rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-xs font-medium text-slate-700 outline-none focus:border-indigo-400 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              title={`切换分支（当前 ${status?.branch || '未知'}）`}
            >
              {branchOptions.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          ) : (
            (status?.branch || '...')
          )}
          {status && status.entries.length > 0 && (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
              {status.entries.length} 个变更
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          data-testid="git-refresh-btn"
          className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          title="刷新状态"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </div>

      {notice && (
        <div
          className={[
            'rounded-md px-2 py-1.5 text-[11px]',
            notice.kind === 'ok'
              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
              : 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300',
          ].join(' ')}
        >
          {notice.text}
        </div>
      )}

      {gitError && (
        <div className="rounded-md bg-rose-50 px-2 py-2 text-[11px] leading-relaxed text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
          {gitError.trim()}
        </div>
      )}

      {status && (
        <>
          <div className="rounded-lg border border-slate-200 dark:border-zinc-800">
            <div className="border-b border-slate-100 px-2 py-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase dark:border-zinc-800 dark:text-zinc-500">
              变更文件
            </div>
            {status.entries.length === 0 ? (
              <div className="px-2 py-3 text-center text-[11px] text-slate-400 dark:text-zinc-500">
                工作区干净，没有待提交的变更
              </div>
            ) : (
              <div className="max-h-40 overflow-y-auto">
                {status.entries.map((entry) => {
                  const meta = statusLabel(entry.code);
                  return (
                    <div
                      key={`${entry.code}-${entry.path}`}
                      className="flex items-center gap-2 px-2 py-1.5"
                    >
                      <span className={`shrink-0 font-medium ${meta.cls}`}>{meta.label}</span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-600 dark:text-zinc-300">
                        {entry.path}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void loadDiff()}
              disabled={loading}
              data-testid="git-diff-btn"
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              查看 Diff
            </button>
            <button
              type="button"
              onClick={() => void push()}
              disabled={loading}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              Push
            </button>
          </div>

          {diff && <DiffView diff={diff} />}

          <div className="rounded-lg border border-slate-200 p-2 dark:border-zinc-800">
            <div className="mb-1.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
                <GitCommitHorizontal className="h-3.5 w-3.5" />
                提交
              </div>
              <button
                type="button"
                onClick={() => void generateAiMessage()}
                disabled={aiGenerating || loading}
                data-testid="git-ai-commit-btn"
                className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-600 transition-colors hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20"
                title="用当前 diff 让 AI 生成 Conventional Commits 提交信息"
              >
                {aiGenerating ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3" />
                )}
                AI 生成
              </button>
            </div>
            <textarea
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              rows={2}
              data-testid="git-commit-input"
              placeholder="提交说明（git add -A + git commit -m ...）"
              className="w-full resize-none rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-700 outline-none focus:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            />
            <button
              type="button"
              onClick={() => void commit()}
              disabled={committing || !commitMessage.trim() || status.entries.length === 0}
              data-testid="git-commit-btn"
              className="mt-1.5 w-full rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50"
            >
              {committing ? '提交中...' : '暂存全部并提交'}
            </button>
          </div>

          {log.length > 0 && (
            <div className="rounded-lg border border-slate-200 dark:border-zinc-800">
              <div className="border-b border-slate-100 px-2 py-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase dark:border-zinc-800 dark:text-zinc-500">
                最近提交
              </div>
              <div className="max-h-32 overflow-y-auto px-2 py-1">
                {log.map((line) => (
                  <div key={line} className="truncate py-0.5 font-mono text-[10px] text-slate-500 dark:text-zinc-400">
                    {line}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
