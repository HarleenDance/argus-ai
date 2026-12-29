import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { execCommand, runGit } from '../../lib/localAgent';
import { isConflictStatusCode } from '../../lib/gitConflict';
import { getDesktopBridge } from '../../lib/desktopBridge';
import { chatApi } from '../../lib/api';
import { useView } from '../../contexts/ViewContext';
import AgentGate, { loadSavedProjectPath } from './AgentGate';
import { IdeInputModal, type IdePromptDialogState } from './IdeInputModal';

interface GitPanelProps {
  projectName: string;
  localRootPath?: string;
  onOpenFileDiff?: (relPath: string, original: string, modified: string) => void;
  onOpenFile?: (relPath: string) => void;
  onFilesChanged?: () => void;
  refreshTrigger?: number;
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
    const rawPath = line.slice(3).trim();
    const cleaned = rawPath.includes(' -> ') ? rawPath.split(' -> ').pop() || rawPath : rawPath;
    entries.push({ code: line.slice(0, 2), path: cleaned.replace(/^"|"$/g, '') });
  }
  return { branch, entries };
}

function statusLabel(code: string): { label: string; cls: string; staged: boolean; untracked: boolean } {
  const indexCode = code[0] || ' ';
  const staged = indexCode !== ' ' && indexCode !== '?';
  if (code.includes('??')) return { label: '新增', cls: 'text-sky-600 dark:text-sky-400', staged: false, untracked: true };
  if (code.includes('D')) return { label: '删除', cls: 'text-rose-600 dark:text-rose-400', staged, untracked: false };
  if (code.includes('A')) return { label: '暂存', cls: 'text-emerald-600 dark:text-emerald-400', staged, untracked: false };
  if (code.includes('M')) return { label: '修改', cls: 'text-amber-600 dark:text-amber-400', staged, untracked: false };
  if (code.includes('R')) return { label: '重命名', cls: 'text-violet-600 dark:text-violet-400', staged, untracked: false };
  return { label: code.trim() || '变更', cls: 'text-slate-500 dark:text-zinc-400', staged, untracked: false };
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

export default function GitPanel({
  projectName,
  localRootPath,
  onOpenFileDiff,
  onOpenFile,
  onFilesChanged,
  refreshTrigger = 0,
}: GitPanelProps) {
  const { view } = useView();
  const [cwd, setCwd] = useState(() => localRootPath || loadSavedProjectPath(projectName));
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
  const [mergeTarget, setMergeTarget] = useState('');
  const [mergeInProgress, setMergeInProgress] = useState(false);
  const [pullDiverged, setPullDiverged] = useState(false);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<IdePromptDialogState | null>(null);

  useEffect(() => {
    if (localRootPath && localRootPath !== cwd) {
      setCwd(localRootPath);
    }
  }, [localRootPath, cwd]);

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
  }, [cwd, refresh, refreshTrigger]);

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

  const openEntryDiff = useCallback(
    async (entry: StatusEntry) => {
      if (!cwd) return;
      const desktop = getDesktopBridge();
      if (onOpenFileDiff && desktop) {
        setLoading(true);
        try {
          const headRes = await runGit('show_head', cwd, { filePath: entry.path });
          const original = headRes.ok ? headRes.stdout : '';
          let modified = '';
          if (!entry.code.includes('D')) {
            const norm = entry.path.replace(/\\/g, '/');
            const slash = norm.lastIndexOf('/');
            const relDir = slash === -1 ? '' : norm.slice(0, slash);
            const filename = slash === -1 ? norm : norm.slice(slash + 1);
            try {
              modified = await desktop.fs.readFile(cwd, relDir, filename);
            } catch {
              modified = '';
            }
          }
          onOpenFileDiff(entry.path, original, modified);
          return;
        } catch (err) {
          setNotice({ kind: 'err', text: err instanceof Error ? err.message : '打开分栏 Diff 失败' });
        } finally {
          setLoading(false);
        }
      }
      // Fallback inline diff
      setLoading(true);
      try {
        const res = await runGit('diff_file', cwd, { filePath: entry.path });
        setDiff(res.stdout || `（${entry.path} 无文本差异或为未跟踪新文件）`);
      } catch (err) {
        setNotice({ kind: 'err', text: err instanceof Error ? err.message : '加载单文件 Diff 失败' });
      } finally {
        setLoading(false);
      }
    },
    [cwd, onOpenFileDiff],
  );

  const stageFile = useCallback(
    async (filePath: string) => {
      if (!cwd) return;
      setLoading(true);
      try {
        const res = await runGit('stage_file', cwd, { filePath });
        if (res.ok) {
          await refresh();
          setNotice({ kind: 'ok', text: `已暂存 ${filePath}` });
        } else {
          setNotice({ kind: 'err', text: res.stderr || '暂存失败' });
        }
      } catch (err) {
        setNotice({ kind: 'err', text: err instanceof Error ? err.message : '暂存失败' });
      } finally {
        setLoading(false);
      }
    },
    [cwd, refresh],
  );

  const unstageFile = useCallback(
    async (filePath: string) => {
      if (!cwd) return;
      setLoading(true);
      try {
        const res = await runGit('unstage_file', cwd, { filePath });
        if (res.ok) {
          await refresh();
          setNotice({ kind: 'ok', text: `已取消暂存 ${filePath}` });
        } else {
          setNotice({ kind: 'err', text: res.stderr || '取消暂存失败' });
        }
      } catch (err) {
        setNotice({ kind: 'err', text: err instanceof Error ? err.message : '取消暂存失败' });
      } finally {
        setLoading(false);
      }
    },
    [cwd, refresh],
  );

  const requestDiscardFile = useCallback(
    (entry: StatusEntry) => {
      if (!cwd) return;
      setConfirmDialog({
        mode: 'confirm',
        title: `丢弃文件变更：${entry.path}`,
        description: '将执行 git checkout -- 恢复到最近一次提交的内容，未保存的本地改动会丢失且不可撤销。',
        confirmLabel: '确认丢弃',
        danger: true,
        onConfirm: async () => {
          setLoading(true);
          try {
            const res = await runGit('discard_file', cwd, { filePath: entry.path });
            if (res.ok) {
              await refresh();
              onFilesChanged?.();
              setNotice({ kind: 'ok', text: `已还原 ${entry.path}` });
            } else {
              setNotice({ kind: 'err', text: res.stderr || '丢弃变更失败' });
            }
          } catch (err) {
            setNotice({ kind: 'err', text: err instanceof Error ? err.message : '丢弃变更失败' });
          } finally {
            setLoading(false);
          }
        },
      });
    },
    [cwd, refresh, onFilesChanged],
  );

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

  const pull = useCallback(async () => {
    if (!cwd) return;
    setLoading(true);
    setPullDiverged(false);
    try {
      const res = await runGit('pull', cwd);
      if (res.ok) {
        await refresh();
        onFilesChanged?.();
        setNotice({ kind: 'ok', text: res.stdout.trim() || 'git pull 完成' });
      } else {
        const combined = `${res.stderr}\n${res.stdout}`;
        if (/not possible to fast-forward|divergent|cannot fast-forward/i.test(combined)) {
          setPullDiverged(true);
          setNotice({
            kind: 'err',
            text: '远端分支已产生分叉，无法快进拉取（--ff-only）。可点击下方「拉取并进入冲突合并」手动处理。',
          });
        } else {
          setNotice({ kind: 'err', text: res.stderr || 'pull 失败' });
        }
      }
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'pull 失败' });
    } finally {
      setLoading(false);
    }
  }, [cwd, refresh, onFilesChanged]);

  const pullWithMerge = useCallback(async () => {
    if (!cwd) return;
    setLoading(true);
    setPullDiverged(false);
    try {
      const res = await runGit('pull_merge', cwd);
      const combined = `${res.stdout}\n${res.stderr}`;
      await refresh();
      onFilesChanged?.();
      if (res.ok) {
        setMergeInProgress(false);
        setNotice({ kind: 'ok', text: res.stdout.trim() || '已拉取并自动合并完成' });
      } else if (/conflict/i.test(combined)) {
        setMergeInProgress(true);
        const st = await runGit('status', cwd);
        const firstConflict = parseStatus(st.stdout).entries.find((e) => isConflictStatusCode(e.code));
        if (firstConflict && onOpenFile) onOpenFile(firstConflict.path);
        setNotice({ kind: 'err', text: '拉取产生合并冲突，已自动定位冲突文件，请在编辑器顶部一键合并' });
      } else {
        setNotice({ kind: 'err', text: res.stderr || res.stdout || '拉取合并失败' });
      }
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : '拉取合并失败' });
    } finally {
      setLoading(false);
    }
  }, [cwd, refresh, onFilesChanged, onOpenFile]);

  const mergeBranch = useCallback(
    async (branchToMerge: string) => {
      if (!cwd || !branchToMerge) return;
      setLoading(true);
      setNotice(null);
      try {
        const res = await runGit('merge', cwd, { branch: branchToMerge });
        const combined = `${res.stdout}\n${res.stderr}`;
        await refresh();
        onFilesChanged?.();
        if (res.ok) {
          setMergeInProgress(false);
          setNotice({ kind: 'ok', text: `已成功将 ${branchToMerge} 合并到当前分支` });
        } else if (/conflict/i.test(combined)) {
          setMergeInProgress(true);
          const st = await runGit('status', cwd);
          const firstConflict = parseStatus(st.stdout).entries.find((e) => isConflictStatusCode(e.code));
          if (firstConflict && onOpenFile) onOpenFile(firstConflict.path);
          setNotice({
            kind: 'err',
            text: `合并 ${branchToMerge} 发现冲突，已在编辑器打开冲突文件，支持一键采用当前/传入/两者或 AI 合并`,
          });
        } else {
          setNotice({ kind: 'err', text: res.stderr || res.stdout || '合并分支失败' });
        }
      } catch (err) {
        setNotice({ kind: 'err', text: err instanceof Error ? err.message : '合并分支失败' });
      } finally {
        setLoading(false);
      }
    },
    [cwd, refresh, onFilesChanged, onOpenFile],
  );

  const requestAbortMerge = useCallback(() => {
    if (!cwd) return;
    setConfirmDialog({
      mode: 'confirm',
      title: '放弃当前合并 (git merge --abort)',
      description: '将取消正在进行的合并操作并恢复到合并前状态，未提交的冲突修改会丢失。',
      confirmLabel: '确认放弃合并',
      danger: true,
      onConfirm: async () => {
        setLoading(true);
        try {
          const res = await runGit('merge_abort', cwd);
          if (res.ok) {
            setMergeInProgress(false);
            await refresh();
            onFilesChanged?.();
            setNotice({ kind: 'ok', text: '已放弃合并并恢复工作区' });
          } else {
            setNotice({ kind: 'err', text: res.stderr || '放弃合并失败' });
          }
        } catch (err) {
          setNotice({ kind: 'err', text: err instanceof Error ? err.message : '放弃合并失败' });
        } finally {
          setLoading(false);
        }
      },
    });
  }, [cwd, refresh, onFilesChanged]);

  const continueMergeCommit = useCallback(async () => {
    if (!cwd) return;
    setLoading(true);
    try {
      const res = await runGit('merge_continue', cwd);
      if (res.ok) {
        setMergeInProgress(false);
        await refresh();
        onFilesChanged?.();
        setNotice({ kind: 'ok', text: '已完成合并提交！' });
      } else {
        setNotice({ kind: 'err', text: res.stderr || res.stdout || '完成合并提交失败（请确认所有冲突文件已保存并暂存）' });
      }
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : '完成合并提交失败' });
    } finally {
      setLoading(false);
    }
  }, [cwd, refresh, onFilesChanged]);

  const push = useCallback(async () => {
    if (!cwd) return;
    setLoading(true);
    try {
      const res = await runGit('push', cwd);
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
          onFilesChanged?.();
        } else {
          setNotice({ kind: 'err', text: res.stderr || '切换分支失败' });
        }
      } catch (err) {
        setNotice({ kind: 'err', text: err instanceof Error ? err.message : '切换分支失败' });
      } finally {
        setSwitching(false);
      }
    },
    [cwd, switching, refresh, onFilesChanged],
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

  const otherBranches = useMemo(
    () => branchOptions.filter((b) => b && b !== status?.branch),
    [branchOptions, status?.branch],
  );

  useEffect(() => {
    if (otherBranches.length > 0 && (!mergeTarget || !otherBranches.includes(mergeTarget))) {
      setMergeTarget(otherBranches[0]);
    } else if (otherBranches.length === 0) {
      setMergeTarget('');
    }
  }, [otherBranches, mergeTarget]);

  const conflictEntries = useMemo(
    () => (status?.entries || []).filter((e) => isConflictStatusCode(e.code)),
    [status],
  );
  const normalEntries = useMemo(
    () => (status?.entries || []).filter((e) => !isConflictStatusCode(e.code)),
    [status],
  );

  useEffect(() => {
    if (conflictEntries.length > 0) setMergeInProgress(true);
  }, [conflictEntries.length]);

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
              className="max-w-[140px] truncate rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-xs font-medium text-slate-700 outline-none focus:border-indigo-400 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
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
              {status.entries.length}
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
        <div className="space-y-2 rounded-md bg-rose-50 px-2.5 py-2 text-[11px] leading-relaxed text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
          <div>
            {gitError.toLowerCase().includes('not a git repository')
              ? '当前打开的目录尚未初始化为有效的 Git 仓库。'
              : gitError.trim()}
          </div>
          {gitError.toLowerCase().includes('not a git repository') && (
            <button
              type="button"
              onClick={async () => {
                const res = await execCommand('git init', cwd);
                if (res.ok) {
                  setNotice({ kind: 'ok', text: '已初始化 Git 仓库' });
                  void refresh();
                } else {
                  setNotice({ kind: 'err', text: res.stderr || 'git init 失败' });
                }
              }}
              className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
            >
              初始化 Git 仓库 (git init)
            </button>
          )}
        </div>
      )}

      {status && (
        <>
          {pullDiverged && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-amber-300 bg-amber-50/90 p-2 text-[11px] text-amber-800 dark:border-amber-500/35 dark:bg-amber-500/12 dark:text-amber-200">
              <span>远端与本地存在分叉，可拉取并进入可视化冲突合并：</span>
              <button
                type="button"
                data-testid="git-pull-merge-btn"
                disabled={loading}
                onClick={() => void pullWithMerge()}
                className="inline-flex items-center justify-center gap-1 rounded-md bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-500 disabled:opacity-50"
              >
                <GitMerge className="h-3 w-3" />
                拉取并合并 (git pull --no-rebase)
              </button>
            </div>
          )}

          {(conflictEntries.length > 0 || mergeInProgress) && (
            <div
              data-testid="git-conflicts-section"
              className={[
                'rounded-lg border',
                conflictEntries.length > 0
                  ? 'border-rose-300 bg-rose-50/70 dark:border-rose-500/40 dark:bg-rose-500/10'
                  : 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-500/40 dark:bg-emerald-500/10',
              ].join(' ')}
            >
              <div className="flex items-center justify-between gap-1 border-b border-rose-200/80 px-2 py-1.5 dark:border-rose-500/25">
                <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-rose-700 dark:text-rose-300">
                  {conflictEntries.length > 0 ? (
                    <>
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      合并冲突（{conflictEntries.length} 个文件）
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <span className="text-emerald-700 dark:text-emerald-300">冲突已全部解决</span>
                    </>
                  )}
                </span>
                <button
                  type="button"
                  data-testid="git-merge-abort-btn"
                  disabled={loading}
                  onClick={requestAbortMerge}
                  title="放弃合并 (git merge --abort)"
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-rose-600 hover:bg-rose-100 dark:text-rose-300 dark:hover:bg-rose-500/20"
                >
                  <XCircle className="h-3 w-3" />
                  放弃合并
                </button>
              </div>
              {conflictEntries.length > 0 ? (
                <div className="max-h-40 overflow-y-auto py-1">
                  {conflictEntries.map((entry) => (
                    <div
                      key={`conflict-${entry.path}`}
                      className="flex items-center justify-between gap-1 px-2 py-1 hover:bg-rose-100/70 dark:hover:bg-rose-500/15"
                    >
                      <button
                        type="button"
                        data-testid={`git-conflict-file-${entry.path.split('/').pop()}`}
                        onClick={() => (onOpenFile ? onOpenFile(entry.path) : void openEntryDiff(entry))}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        title="在主编辑器打开并一键可视化合并冲突"
                      >
                        <span className="shrink-0 rounded bg-rose-600 px-1 py-0.5 text-[9.5px] font-bold text-white">
                          冲突
                        </span>
                        <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-medium text-rose-900 dark:text-rose-100">
                          {entry.path}
                        </span>
                        <span className="shrink-0 text-[10px] font-medium text-rose-600 dark:text-rose-300">
                          去合并 →
                        </span>
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-2">
                  <button
                    type="button"
                    data-testid="git-merge-continue-btn"
                    disabled={loading}
                    onClick={() => void continueMergeCommit()}
                    className="inline-flex w-full items-center justify-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    完成合并提交 (git commit --no-edit)
                  </button>
                </div>
              )}
            </div>
          )}

          {otherBranches.length > 0 && (
            <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50/70 p-1.5 dark:border-zinc-800 dark:bg-zinc-900/50">
              <GitMerge className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
              <select
                value={mergeTarget}
                onChange={(e) => setMergeTarget(e.target.value)}
                disabled={loading}
                data-testid="git-merge-branch-select"
                className="min-w-0 flex-1 truncate rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-slate-700 outline-none focus:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                title="选择要合并进当前分支的目标分支"
              >
                {otherBranches.map((b) => (
                  <option key={b} value={b}>
                    合并 {b} → {status.branch}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="git-merge-btn"
                disabled={loading || !mergeTarget}
                onClick={() => void mergeBranch(mergeTarget)}
                className="shrink-0 rounded-md bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                合并
              </button>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 dark:border-zinc-800">
            <div className="flex items-center justify-between border-b border-slate-100 px-2 py-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase dark:border-zinc-800 dark:text-zinc-500">
              <span>变更文件（点击对比 Diff）</span>
            </div>
            {normalEntries.length === 0 ? (
              <div className="px-2 py-3 text-center text-[11px] text-slate-400 dark:text-zinc-500">
                {conflictEntries.length > 0 ? '请先在上方解决所有冲突文件' : '工作区干净，没有待提交的变更'}
              </div>
            ) : (
              <div className="max-h-52 overflow-y-auto">
                {normalEntries.map((entry) => {
                  const meta = statusLabel(entry.code);
                  return (
                    <div
                      key={`${entry.code}-${entry.path}`}
                      className="group flex items-center gap-1 px-2 py-1 hover:bg-slate-100/70 dark:hover:bg-zinc-800/60"
                    >
                      <button
                        type="button"
                        onClick={() => void openEntryDiff(entry)}
                        title="在主编辑器打开左右分栏 Diff"
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <FileDiff className="h-3 w-3 shrink-0 text-slate-400 group-hover:text-indigo-500" />
                        <span className={`shrink-0 text-[10px] font-medium ${meta.cls}`}>{meta.label}</span>
                        {meta.staged && (
                          <span className="shrink-0 rounded bg-emerald-500/15 px-1 text-[9px] font-semibold text-emerald-600 dark:text-emerald-400">
                            S
                          </span>
                        )}
                        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-600 dark:text-zinc-300">
                          {entry.path}
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                        {meta.staged ? (
                          <button
                            type="button"
                            onClick={() => void unstageFile(entry.path)}
                            disabled={loading}
                            title="取消暂存 (Unstage)"
                            className="rounded p-0.5 text-slate-500 hover:bg-slate-200 hover:text-slate-900 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void stageFile(entry.path)}
                            disabled={loading}
                            title="暂存该文件 (Stage)"
                            className="rounded p-0.5 text-slate-500 hover:bg-emerald-100 hover:text-emerald-700 dark:hover:bg-emerald-500/20 dark:hover:text-emerald-300"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        )}
                        {!meta.untracked && (
                          <button
                            type="button"
                            onClick={() => requestDiscardFile(entry)}
                            disabled={loading}
                            title="丢弃变更 (Discard)"
                            className="rounded p-0.5 text-slate-400 hover:bg-rose-100 hover:text-rose-600 dark:hover:bg-rose-500/20 dark:hover:text-rose-400"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => void loadDiff()}
              disabled={loading}
              data-testid="git-diff-btn"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              查看 Diff
            </button>
            <button
              type="button"
              onClick={() => void pull()}
              disabled={loading}
              data-testid="git-pull-btn"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              title="git pull --ff-only"
            >
              <ArrowDownToLine className="h-3 w-3" />
              Pull
            </button>
            <button
              type="button"
              onClick={() => void push()}
              disabled={loading}
              data-testid="git-push-btn"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <ArrowUpFromLine className="h-3 w-3" />
              Push
            </button>
          </div>

          {diff && <DiffView diff={diff} />}

          <div className="rounded-lg border border-slate-200 p-2 dark:border-zinc-800">
            <div className="mb-1.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase dark:border-zinc-800 dark:text-zinc-500">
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

      <IdeInputModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
    </div>
  );
}
