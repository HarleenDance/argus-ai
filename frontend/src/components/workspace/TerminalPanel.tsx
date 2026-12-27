import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, Loader2, Plus, Square, Terminal, Trash2, X } from 'lucide-react';
import {
  execCommand,
  killStreamCommand,
  startStreamCommand,
  subscribeStreamEvents,
  supportsStreamingTerminal,
  writeStreamInput,
} from '../../lib/localAgent';
import AgentGate, { loadSavedProjectPath } from './AgentGate';

interface TerminalLine {
  id: string;
  command: string;
  stdout: string;
  stderr: string;
  code: number | null;
}

interface TerminalTabState {
  id: string;
  title: string;
  cwd: string;
  lines: TerminalLine[];
  draft: string;
  running: boolean;
  activeSessionId: string | null;
  commandHistory: string[];
  historyIndex: number;
}

interface TerminalPanelProps {
  projectName: string;
  localRootPath?: string;
}

// Lightweight ANSI SGR color parser (renders standard & bright foreground colors + bold cleanly)
const ANSI_FG: Record<number, string> = {
  30: 'text-slate-500',
  31: 'text-rose-400',
  32: 'text-emerald-400',
  33: 'text-amber-300',
  34: 'text-sky-400',
  35: 'text-fuchsia-400',
  36: 'text-cyan-400',
  37: 'text-slate-200',
  90: 'text-slate-400',
  91: 'text-rose-300',
  92: 'text-emerald-300',
  93: 'text-amber-200',
  94: 'text-sky-300',
  95: 'text-fuchsia-300',
  96: 'text-cyan-300',
  97: 'text-white',
};

function renderAnsiText(input: string, fallbackClass: string): React.ReactNode {
  if (!input.includes('\u001b')) {
    return input;
  }
  // Strip non-SGR control sequences (OSC / cursor move / private modes)
  const cleaned = input.replace(/\u001b\][^\u0007]*\u0007/g, '').replace(/\u001b\[[0-9;?]*[A-Za-ln-z]/g, '');
  const parts = cleaned.split(/(\u001b\[[0-9;]*m)/g);
  const nodes: React.ReactNode[] = [];
  let fgClass = fallbackClass;
  let bold = false;

  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (!seg) continue;
    if (seg.startsWith('\u001b[') && seg.endsWith('m')) {
      const codes = seg
        .slice(2, -1)
        .split(';')
        .map((c) => (c === '' ? 0 : Number(c)));
      for (const code of codes) {
        if (code === 0) {
          fgClass = fallbackClass;
          bold = false;
        } else if (code === 1) {
          bold = true;
        } else if (code === 22) {
          bold = false;
        } else if (code === 39) {
          fgClass = fallbackClass;
        } else if (ANSI_FG[code]) {
          fgClass = ANSI_FG[code];
        }
      }
      continue;
    }
    nodes.push(
      <span key={i} className={bold ? `${fgClass} font-semibold` : fgClass}>
        {seg}
      </span>,
    );
  }
  return nodes;
}

function makeTab(index: number, cwd: string): TerminalTabState {
  return {
    id: `ttab-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
    title: `终端 ${index}`,
    cwd,
    lines: [],
    draft: '',
    running: false,
    activeSessionId: null,
    commandHistory: [],
    historyIndex: -1,
  };
}

export default function TerminalPanel({ projectName, localRootPath }: TerminalPanelProps) {
  const initialCwd = localRootPath || loadSavedProjectPath(projectName);
  const [baseCwd, setBaseCwd] = useState(initialCwd);
  const tabCounterRef = useRef(1);
  const [tabs, setTabs] = useState<TerminalTabState[]>(() => [makeTab(1, initialCwd)]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0]?.id || '');
  const bottomRef = useRef<HTMLDivElement | null>(null);
  // Maps streaming sessionId -> tabId so concurrent multi-tab processes never collide
  const sessionToTabRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const nextRoot = localRootPath || loadSavedProjectPath(projectName);
    if (nextRoot && nextRoot !== baseCwd) {
      setBaseCwd(nextRoot);
      setTabs((prev) =>
        prev.map((t) => (!t.cwd ? { ...t, cwd: nextRoot } : t)),
      );
    }
  }, [localRootPath, projectName, baseCwd]);

  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];

  const updateTab = useCallback((tabId: string, updater: (t: TerminalTabState) => TerminalTabState) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? updater(t) : t)));
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [activeTab?.lines, activeTab?.running, activeTabId]);

  useEffect(() => {
    if (!supportsStreamingTerminal()) return;
    const unsub = subscribeStreamEvents((ev) => {
      if (!ev || !ev.sessionId) return;
      const targetTabId = sessionToTabRef.current.get(ev.sessionId);
      if (!targetTabId) return;

      if (ev.stream === 'stdout' || ev.stream === 'stderr') {
        const chunk = ev.data || '';
        updateTab(targetTabId, (tab) => ({
          ...tab,
          lines: tab.lines.map((item) => {
            if (item.id !== ev.sessionId) return item;
            if (ev.stream === 'stdout') {
              return { ...item, stdout: (item.stdout + chunk).slice(-120_000) };
            }
            return { ...item, stderr: (item.stderr + chunk).slice(-120_000) };
          }),
        }));
      } else if (ev.stream === 'exit') {
        const exitCode = typeof ev.code === 'number' ? ev.code : -1;
        sessionToTabRef.current.delete(ev.sessionId);
        updateTab(targetTabId, (tab) => ({
          ...tab,
          running: false,
          activeSessionId: tab.activeSessionId === ev.sessionId ? null : tab.activeSessionId,
          lines: tab.lines.map((item) => (item.id === ev.sessionId ? { ...item, code: exitCode } : item)),
        }));
      }
    });
    return () => {
      unsub();
      for (const sid of Array.from(sessionToTabRef.current.keys())) {
        void killStreamCommand(sid);
      }
      sessionToTabRef.current.clear();
    };
  }, [updateTab]);

  const handleCreateTab = useCallback(() => {
    tabCounterRef.current += 1;
    const created = makeTab(tabCounterRef.current, baseCwd);
    setTabs((prev) => [...prev, created]);
    setActiveTabId(created.id);
  }, [baseCwd]);

  const handleCloseTab = useCallback(
    (tabId: string) => {
      setTabs((prev) => {
        if (prev.length <= 1) return prev;
        const target = prev.find((t) => t.id === tabId);
        if (target?.activeSessionId) {
          sessionToTabRef.current.delete(target.activeSessionId);
          void killStreamCommand(target.activeSessionId);
        }
        const next = prev.filter((t) => t.id !== tabId);
        if (activeTabId === tabId && next[0]) {
          setActiveTabId(next[next.length - 1].id);
        }
        return next;
      });
    },
    [activeTabId],
  );

  const stopRunning = useCallback(async () => {
    if (!activeTab?.activeSessionId) return;
    const sid = activeTab.activeSessionId;
    const tid = activeTab.id;
    sessionToTabRef.current.delete(sid);
    await killStreamCommand(sid);
    updateTab(tid, (tab) => ({
      ...tab,
      running: false,
      activeSessionId: null,
      lines: tab.lines.map((item) =>
        item.id === sid
          ? { ...item, stderr: `${item.stderr}\n[已由用户手动终止]`.trim(), code: -1 }
          : item,
      ),
    }));
  }, [activeTab, updateTab]);

  const sendStdin = useCallback(
    async (raw: string) => {
      if (!activeTab?.activeSessionId) return;
      const sid = activeTab.activeSessionId;
      const tid = activeTab.id;
      updateTab(tid, (tab) => ({ ...tab, draft: '' }));
      const res = await writeStreamInput(sid, `${raw}\n`);
      updateTab(tid, (tab) => ({
        ...tab,
        lines: tab.lines.map((item) =>
          item.id === sid
            ? {
                ...item,
                stdout: res.ok
                  ? `${item.stdout}${raw}\n`
                  : item.stdout,
                stderr: res.ok
                  ? item.stderr
                  : `${item.stderr}\n[stdin 发送失败: ${res.error || '未知错误'}]`.trim(),
              }
            : item,
        ),
      }));
    },
    [activeTab, updateTab],
  );

  const run = useCallback(
    async (raw: string) => {
      if (!activeTab) return;
      const tid = activeTab.id;
      const cwd = activeTab.cwd || baseCwd;

      // If a streaming process is currently running, send Enter input directly to its stdin!
      if (activeTab.running && activeTab.activeSessionId && supportsStreamingTerminal()) {
        await sendStdin(raw);
        return;
      }

      const command = raw.trim();
      if (!command || !cwd || activeTab.running) return;
      updateTab(tid, (tab) => ({
        ...tab,
        draft: '',
        commandHistory: [...tab.commandHistory, command],
        historyIndex: -1,
      }));

      if (command === 'clear' || command === 'cls') {
        updateTab(tid, (tab) => ({ ...tab, lines: [] }));
        return;
      }

      if (command === 'cd' || command === 'cd ~') {
        updateTab(tid, (tab) => ({ ...tab, cwd: baseCwd }));
        return;
      }
      if (command.startsWith('cd ')) {
        const target = command.slice(3).trim().replace(/["']/g, '');
        const sep = cwd.includes('\\') ? '\\' : '/';
        let next: string;
        if (target === '..') {
          const parts = cwd.split(sep).filter(Boolean);
          parts.pop();
          next = parts.join(sep) + (parts.length ? sep : '');
          if (/^[a-zA-Z]:$/.test(next)) next += sep;
        } else if (/^[a-zA-Z]:[\\/]/.test(target) || target.startsWith('/') || target.startsWith('~')) {
          next = target.startsWith('~') ? baseCwd : target;
        } else {
          next = cwd.endsWith(sep) ? cwd + target : cwd + sep + target;
        }
        updateTab(tid, (tab) => ({ ...tab, cwd: next }));
        return;
      }

      const lineId = `term-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      if (supportsStreamingTerminal()) {
        sessionToTabRef.current.set(lineId, tid);
        updateTab(tid, (tab) => ({
          ...tab,
          running: true,
          activeSessionId: lineId,
          lines: [...tab.lines, { id: lineId, command, stdout: '', stderr: '', code: null }],
        }));
        try {
          await startStreamCommand(lineId, command, cwd);
        } catch (err) {
          sessionToTabRef.current.delete(lineId);
          updateTab(tid, (tab) => ({
            ...tab,
            running: false,
            activeSessionId: null,
            lines: tab.lines.map((item) =>
              item.id === lineId
                ? { ...item, stderr: err instanceof Error ? err.message : '启动命令失败', code: -1 }
                : item,
            ),
          }));
        }
        return;
      }

      updateTab(tid, (tab) => ({ ...tab, running: true }));
      try {
        const res = await execCommand(command, cwd);
        updateTab(tid, (tab) => ({
          ...tab,
          running: false,
          lines: [...tab.lines, { id: lineId, command, stdout: res.stdout, stderr: res.stderr, code: res.returncode }],
        }));
      } catch (err) {
        updateTab(tid, (tab) => ({
          ...tab,
          running: false,
          lines: [
            ...tab.lines,
            {
              id: lineId,
              command,
              stdout: '',
              stderr: err instanceof Error ? err.message : '执行失败',
              code: -1,
            },
          ],
        }));
      }
    },
    [activeTab, baseCwd, sendStdin, updateTab],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!activeTab) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void run(activeTab.draft);
    } else if (e.key === 'ArrowUp' && !activeTab.running) {
      e.preventDefault();
      if (activeTab.commandHistory.length === 0) return;
      const nextIndex =
        activeTab.historyIndex === -1
          ? activeTab.commandHistory.length - 1
          : Math.max(0, activeTab.historyIndex - 1);
      updateTab(activeTab.id, (tab) => ({
        ...tab,
        historyIndex: nextIndex,
        draft: tab.commandHistory[nextIndex] ?? '',
      }));
    } else if (e.key === 'ArrowDown' && !activeTab.running) {
      e.preventDefault();
      if (activeTab.historyIndex === -1) return;
      const nextIndex = activeTab.historyIndex + 1;
      if (nextIndex >= activeTab.commandHistory.length) {
        updateTab(activeTab.id, (tab) => ({ ...tab, historyIndex: -1, draft: '' }));
      } else {
        updateTab(activeTab.id, (tab) => ({
          ...tab,
          historyIndex: nextIndex,
          draft: tab.commandHistory[nextIndex] ?? '',
        }));
      }
    }
  };

  if (!baseCwd) {
    return (
      <AgentGate
        projectName={projectName}
        onReady={(dir) => {
          setBaseCwd(dir);
          setTabs((prev) => prev.map((t) => ({ ...t, cwd: t.cwd || dir })));
        }}
        title="内嵌终端"
      />
    );
  }

  const interactiveStdinActive = Boolean(activeTab?.running && activeTab?.activeSessionId && supportsStreamingTerminal());

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-950 text-slate-100">
      {/* Multi-Tab Header Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 px-2 py-1 text-[10px] text-slate-400">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const isSelected = tab.id === activeTab?.id;
            return (
              <div
                key={tab.id}
                onClick={() => setActiveTabId(tab.id)}
                data-testid={`terminal-tab-${tab.title}`}
                className={[
                  'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded px-2 py-0.5 text-[10px] transition-colors',
                  isSelected
                    ? 'bg-slate-800 font-medium text-slate-100'
                    : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200',
                ].join(' ')}
              >
                <Terminal className="h-2.5 w-2.5 text-emerald-400" />
                <span>{tab.title}</span>
                {tab.running && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />}
                {tabs.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCloseTab(tab.id);
                    }}
                    className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
                    title="关闭终端标签"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            );
          })}
          <button
            type="button"
            onClick={handleCreateTab}
            data-testid="terminal-new-tab-btn"
            className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            title="新建独立终端标签"
          >
            <Plus className="h-3 w-3" />
            新建
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span className="hidden max-w-[220px] truncate font-mono text-[10px] text-slate-500 md:inline" title={activeTab?.cwd}>
            {activeTab?.cwd}
          </span>
          {activeTab?.running && activeTab?.activeSessionId && (
            <button
              type="button"
              onClick={() => void stopRunning()}
              className="inline-flex items-center gap-1 rounded bg-rose-600/90 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-rose-500"
              title="终止当前命令"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              停止
            </button>
          )}
          <button
            type="button"
            onClick={() => activeTab && updateTab(activeTab.id, (tab) => ({ ...tab, lines: [] }))}
            className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
            title="清空当前终端输出"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Output Area */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 font-mono text-[11px] leading-relaxed">
        {activeTab && activeTab.lines.length === 0 && (
          <div className="py-4 text-slate-500">
            多标签内嵌终端 · {activeTab.title}（cwd: {activeTab.cwd}）
            <br />
            支持多实例并发 · ANSI 彩色输出 · 运行中直接交互 stdin 输入 · 上下键翻历史
          </div>
        )}
        {activeTab?.lines.map((line) => (
          <div key={line.id} className="mb-2">
            <div className="flex items-center gap-1 text-emerald-400">
              <ChevronRight className="h-3 w-3 shrink-0" />
              <span className="break-all">{line.command}</span>
            </div>
            {line.stdout && (
              <pre className="whitespace-pre-wrap break-all text-slate-200">
                {renderAnsiText(line.stdout, 'text-slate-200')}
              </pre>
            )}
            {line.stderr && (
              <pre className="whitespace-pre-wrap break-all text-rose-400">
                {renderAnsiText(line.stderr, 'text-rose-400')}
              </pre>
            )}
            {line.code !== null && line.code !== 0 && (
              <div className="text-[10px] text-slate-500">exit code: {line.code}</div>
            )}
          </div>
        ))}
        {activeTab?.running && (
          <div className="flex items-center gap-2 text-slate-400">
            <Loader2 className="h-3 w-3 animate-spin text-emerald-400" />
            <span>
              {interactiveStdinActive
                ? '进程运行中（可在下方输入框直接发送交互输入 stdin）...'
                : '执行中...'}
            </span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Prompt / Interactive STDIN Bar */}
      <div className="flex shrink-0 items-center gap-2 border-t border-slate-800 px-3 py-2">
        {interactiveStdinActive ? (
          <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
            STDIN
          </span>
        ) : (
          <span className="max-w-40 truncate font-mono text-[10px] text-emerald-400" title={activeTab?.cwd}>
            {(activeTab?.cwd || baseCwd).split(/[\\/]/).filter(Boolean).pop() ?? baseCwd}
          </span>
        )}
        <ChevronRight
          className={`h-3.5 w-3.5 shrink-0 ${interactiveStdinActive ? 'text-amber-400' : 'text-emerald-400'}`}
        />
        <input
          value={activeTab?.draft || ''}
          onChange={(e) => activeTab && updateTab(activeTab.id, (tab) => ({ ...tab, draft: e.target.value }))}
          onKeyDown={handleKeyDown}
          disabled={Boolean(activeTab?.running && !interactiveStdinActive)}
          data-testid="terminal-input"
          placeholder={
            interactiveStdinActive
              ? '发送交互输入至当前进程 (y/n/参数)，Enter 发送...'
              : activeTab?.running
                ? '命令运行中...'
                : '输入命令，Enter 执行...'
          }
          className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-slate-100 outline-none placeholder:text-slate-600"
          spellCheck={false}
          autoComplete="off"
        />
      </div>
    </div>
  );
}
