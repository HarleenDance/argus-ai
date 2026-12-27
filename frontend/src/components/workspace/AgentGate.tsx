import { useCallback, useEffect, useState } from 'react';
import { FolderOpen, HardDrive, Loader2, RefreshCw, TerminalSquare } from 'lucide-react';
import { AGENT_START_COMMAND, pingAgent, type AgentInfo } from '../../lib/localAgent';
import { getDesktopBridge } from '../../lib/desktopBridge';

/**
 * Shared gate for embedded terminal / Git panels:
 * 1. detects the optional local agent (tools/local_agent.py),
 * 2. collects the project's absolute disk path (the File System Access API
 *    deliberately hides absolute paths, so we ask once and remember it).
 */

interface AgentGateProps {
  projectName: string;
  onReady: (projectPath: string) => void;
  /** Called with (status, projectPath) on every re-check. */
  onStateChange?: (state: { agent: AgentInfo | null; projectPath: string | null }) => void;
  title: string;
}

function pathKey(projectName: string): string {
  return `argus-local-path-${projectName.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

export function loadSavedProjectPath(projectName: string): string {
  try {
    return localStorage.getItem(pathKey(projectName)) ?? '';
  } catch {
    return '';
  }
}

export function saveProjectPath(projectName: string, value: string): void {
  try {
    localStorage.setItem(pathKey(projectName), value);
  } catch {
    // ignore
  }
}

export default function AgentGate({ projectName, onReady, title }: AgentGateProps) {
  const [agent, setAgent] = useState<AgentInfo | null>(null);
  const [checking, setChecking] = useState(true);
  const [projectPath, setProjectPath] = useState(() => loadSavedProjectPath(projectName));
  const [saving, setSaving] = useState(false);

  const recheck = useCallback(async () => {
    setChecking(true);
    const info = await pingAgent();
    setAgent(info);
    setChecking(false);
  }, []);

  useEffect(() => {
    void recheck();
  }, [recheck]);

  useEffect(() => {
    if (checking || !agent) return;
    if (projectPath) {
      onReady(projectPath);
      return;
    }
    const desktop = getDesktopBridge();
    if (!desktop) return;
    void desktop.fs.getLastWorkspace().then((saved) => {
      if (saved?.rootPath && saved.name === projectName) {
        setProjectPath(saved.rootPath);
        saveProjectPath(projectName, saved.rootPath);
        onReady(saved.rootPath);
      }
    });
  }, [checking, agent, projectPath, projectName, onReady]);

  const pickNativePath = useCallback(async () => {
    const desktop = getDesktopBridge();
    if (!desktop) return;
    const picked = await desktop.fs.pickDirectory();
    if (!picked.canceled && picked.rootPath) {
      setProjectPath(picked.rootPath);
      saveProjectPath(projectName, picked.rootPath);
      onReady(picked.rootPath);
    }
  }, [projectName, onReady]);

  if (checking) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400 dark:text-zinc-500">
        <Loader2 className="h-4 w-4 animate-spin" />
        正在检测本地 Agent...
      </div>
    );
  }

  if (!agent) {
    return (
      <div className="space-y-3 p-4 text-xs">
        <div className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-400">
          <TerminalSquare className="h-4 w-4" />
          {title}需要本地 Agent
        </div>
        <p className="leading-relaxed text-slate-500 dark:text-zinc-400">
          浏览器沙箱无法直接执行系统命令。在项目根目录打开一个终端，运行下面这条命令启动本地伴侣进程（纯 Python
          标准库，无任何依赖，仅监听 127.0.0.1）：
        </p>
        <pre className="overflow-x-auto rounded-lg bg-slate-900 px-3 py-2 font-mono text-[11px] text-emerald-400">
          {AGENT_START_COMMAND}
        </pre>
        <button
          type="button"
          onClick={() => void recheck()}
          data-testid="agent-recheck-btn"
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          我已启动，重新检测
        </button>
        <p className="text-[10px] text-slate-400 dark:text-zinc-500">
          安全提示：Agent 以你的用户权限执行命令，仅在需要内嵌终端/Git 时运行，用完关闭即可。
        </p>
      </div>
    );
  }

  if (!projectPath) {
    return (
      <div className="space-y-3 p-4 text-xs">
        <div className="flex items-center gap-2 font-medium text-slate-700 dark:text-zinc-200">
          <HardDrive className="h-4 w-4 text-emerald-500" />
          告诉我项目在本机的绝对路径
        </div>
        <p className="leading-relaxed text-slate-500 dark:text-zinc-400">
          出于安全设计，浏览器不提供所选目录的磁盘路径；终端与 Git 操作需要一次路径（之后会记住）。
        </p>
        <div className="flex gap-2">
          <input
            value={projectPath}
            onChange={(e) => setProjectPath(e.target.value)}
            placeholder="例如 D:\projects\my-project"
            data-testid="agent-path-input"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-[11px] text-slate-700 outline-none focus:border-emerald-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
          />
          <button
            type="button"
            disabled={saving || !projectPath.trim()}
            onClick={() => {
              const value = projectPath.trim();
              if (!value) return;
              setSaving(true);
              saveProjectPath(projectName, value);
              onReady(value);
            }}
            data-testid="agent-path-save-btn"
            className="shrink-0 rounded-lg bg-emerald-600 px-3 py-2 font-medium text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
          >
            确认
          </button>
          {getDesktopBridge() && (
            <button
              type="button"
              onClick={() => void pickNativePath()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              浏览
            </button>
          )}
        </div>
        <p className="text-[10px] text-emerald-600 dark:text-emerald-400">
          Agent 已连接（v{agent.version}，Python {agent.python ?? '?'}）
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          Agent 已连接
        </span>
        <span className="max-w-full truncate font-mono text-[10px] text-slate-400 dark:text-zinc-500" title={projectPath}>
          {projectPath}
        </span>
        <button
          type="button"
          onClick={() => {
            setProjectPath('');
            saveProjectPath(projectName, '');
          }}
          className="text-[10px] text-slate-400 underline hover:text-slate-600 dark:text-zinc-500 dark:hover:text-zinc-300"
        >
          修改路径
        </button>
      </div>
    </div>
  );
}
