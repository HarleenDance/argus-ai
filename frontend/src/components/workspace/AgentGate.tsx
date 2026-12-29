import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, FolderOpen, HardDrive, Loader2, RefreshCw, TerminalSquare } from 'lucide-react';
import {
  getAgentStartCommand,
  getCompanionPort,
  pingAgent,
  setCompanionPort,
  type AgentInfo,
} from '../../lib/localAgent';
import { getDesktopBridge, getStandaloneBridge } from '../../lib/desktopBridge';

/**
 * Shared gate for embedded terminal / Git panels:
 * 1. Auto-connects via Electron Desktop IPC, Standalone IPC, or built-in local backend
 *    (zero manual setup!). Only prompts for `tools/local_agent.py` when connected to a
 *    remote production server.
 * 2. Auto-recovers the project's absolute disk path in Desktop & Standalone modes; in
 *    plain browser mode asks once and remembers it.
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
  const [savedPath, setSavedPath] = useState(() => loadSavedProjectPath(projectName));
  const [draftPath, setDraftPath] = useState(() => loadSavedProjectPath(projectName));
  const [saving, setSaving] = useState(false);
  const [portInput, setPortInput] = useState(() => String(getCompanionPort()));
  const [copied, setCopied] = useState(false);

  const recheck = useCallback(async () => {
    setChecking(true);
    const parsedPort = Number(portInput);
    if (Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535) {
      setCompanionPort(parsedPort);
    }
    const info = await pingAgent();
    setAgent(info);
    setChecking(false);
  }, [portInput]);

  useEffect(() => {
    void recheck();
  }, [recheck]);

  useEffect(() => {
    if (checking || !agent) return;
    if (savedPath) {
      onReady(savedPath);
      return;
    }
    const desktop = getDesktopBridge();
    if (desktop) {
      void desktop.fs.getLastWorkspace().then((saved) => {
        if (saved?.rootPath && saved.name === projectName) {
          setSavedPath(saved.rootPath);
          setDraftPath(saved.rootPath);
          saveProjectPath(projectName, saved.rootPath);
          onReady(saved.rootPath);
        }
      });
      return;
    }
    const standalone = getStandaloneBridge();
    if (standalone) {
      void standalone.getApprovedPath(projectName).then((approvedPath) => {
        if (approvedPath) {
          setSavedPath(approvedPath);
          setDraftPath(approvedPath);
          saveProjectPath(projectName, approvedPath);
          onReady(approvedPath);
        }
      });
    }
  }, [checking, agent, savedPath, projectName, onReady]);

  const pickNativePath = useCallback(async () => {
    const desktop = getDesktopBridge();
    if (desktop) {
      const picked = await desktop.fs.pickDirectory();
      if (!picked.canceled && picked.rootPath) {
        setSavedPath(picked.rootPath);
        setDraftPath(picked.rootPath);
        saveProjectPath(projectName, picked.rootPath);
        onReady(picked.rootPath);
      }
      return;
    }
    const standalone = getStandaloneBridge();
    if (standalone) {
      const picked = await standalone.pickDirectory();
      if (!picked.canceled && picked.rootPath) {
        setSavedPath(picked.rootPath);
        setDraftPath(picked.rootPath);
        saveProjectPath(projectName, picked.rootPath);
        onReady(picked.rootPath);
      }
    }
  }, [projectName, onReady]);

  const startCmd = getAgentStartCommand(
    Number.isInteger(Number(portInput)) && Number(portInput) >= 1024 && Number(portInput) <= 65535
      ? Number(portInput)
      : getCompanionPort(),
  );

  const handleCopyCmd = () => {
    void navigator.clipboard?.writeText(startCmd).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  };

  if (checking) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400 dark:text-zinc-500">
        <Loader2 className="h-4 w-4 animate-spin" />
        正在自动连接本地执行引擎...
      </div>
    );
  }

  if (!agent) {
    return (
      <div className="space-y-3 p-4 text-xs" data-testid="agent-gate-offline">
        <div className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-400">
          <TerminalSquare className="h-4 w-4" />
          {title}需要本地执行伴侣（远程服务器模式）
        </div>
        <p className="leading-relaxed text-slate-500 dark:text-zinc-400">
          当前连接的是远端后端，浏览器沙箱无法直接执行你本机的系统命令。请在本机项目根目录运行以下伴侣脚本（纯 Python 标准库，仅监听 127.0.0.1）；如果 8765 端口已被其他程序占用，可在下方修改端口：
        </p>
        <div className="flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 font-mono text-[11px] text-emerald-400">
          <code className="min-w-0 flex-1 overflow-x-auto">{startCmd}</code>
          <button
            type="button"
            onClick={handleCopyCmd}
            className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-700"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? '已复制' : '复制'}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
            <span>伴侣端口</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={portInput}
              onChange={(e) => setPortInput(e.target.value)}
              data-testid="agent-port-input"
              className="w-20 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            />
          </label>
          <button
            type="button"
            onClick={() => void recheck()}
            data-testid="agent-recheck-btn"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            我已启动，重新检测
          </button>
        </div>
        <p className="text-[10px] text-slate-400 dark:text-zinc-500">
          提示：若使用 Argus AI 本地桌面客户端或本地单机启动，内嵌终端与 Git 会自动直连，无需手动运行此命令。
        </p>
      </div>
    );
  }

  const canBrowseNative = Boolean(getDesktopBridge() || getStandaloneBridge());
  const modeLabel =
    agent.mode === 'desktop-native' || agent.mode === 'standalone-native'
      ? '桌面端原生终端已就绪'
      : agent.mode === 'backend-local'
        ? `内置本地引擎已就绪（v${agent.version}，Python ${agent.python ?? '?'}）`
        : `本地伴侣已连接（v${agent.version}，Python ${agent.python ?? '?'}）`;

  const commitDraftPath = () => {
    const value = draftPath.trim();
    if (!value || saving) return;
    setSaving(true);
    setSavedPath(value);
    saveProjectPath(projectName, value);
    onReady(value);
  };

  if (!savedPath) {
    return (
      <div className="space-y-3 p-4 text-xs" data-testid="agent-gate-path">
        <div className="flex items-center gap-2 font-medium text-slate-700 dark:text-zinc-200">
          <HardDrive className="h-4 w-4 text-emerald-500" />
          确认项目在本机的绝对路径
        </div>
        <p className="leading-relaxed text-slate-500 dark:text-zinc-400">
          出于浏览器安全规范，网页目录选择接口不暴露磁盘绝对路径；请确认一次路径（之后会自动记住，无需重复输入）。
        </p>
        <div className="flex gap-2">
          <input
            value={draftPath}
            onChange={(e) => setDraftPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitDraftPath();
              }
            }}
            placeholder="例如 D:\studying\python\all_ai_project_crm"
            data-testid="agent-path-input"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-[11px] text-slate-700 outline-none focus:border-emerald-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
          />
          <button
            type="button"
            disabled={saving || !draftPath.trim()}
            onClick={commitDraftPath}
            data-testid="agent-path-save-btn"
            className="shrink-0 rounded-lg bg-emerald-600 px-3 py-2 font-medium text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
          >
            确认
          </button>
          {canBrowseNative && (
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
        <p className="text-[10px] text-emerald-600 dark:text-emerald-400">{modeLabel}</p>
      </div>
    );
  }

  return (
    <div className="space-y-2 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          已连接
        </span>
        <span className="max-w-full truncate font-mono text-[10px] text-slate-400 dark:text-zinc-500" title={savedPath}>
          {savedPath}
        </span>
        <button
          type="button"
          onClick={() => {
            setSavedPath('');
            setDraftPath('');
            setSaving(false);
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
