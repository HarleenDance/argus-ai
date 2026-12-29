import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Activity, FolderOpen, Loader2, RotateCw, Sparkles, X } from 'lucide-react';
import { buildTerminalWsUrl, terminalsApi } from '../../lib/api';
import { TerminalHost } from '../../types';
import { useView } from '../../contexts/ViewContext';
import { SftpDrawer } from './SftpDrawer';

export interface TerminalTab {
  key: string;
  host: TerminalHost;
}

/** Pending AI command routed from the AI panel to a specific terminal tab. */
export interface TerminalOutboxMessage {
  id: number;
  tabKey: string;
  command: string;
}

interface TerminalTabsProps {
  tabs: TerminalTab[];
  activeKey: string | null;
  outbox: TerminalOutboxMessage | null;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  onOutboxConsumed: () => void;
}

interface TerminalInstanceProps {
  tab: TerminalTab;
  active: boolean;
  outbox: TerminalOutboxMessage | null;
  onOutboxConsumed: () => void;
}

type ConnState = 'connecting' | 'open' | 'closed' | 'error';

const connBadge = (state: ConnState): { text: string; cls: string } => {
  switch (state) {
    case 'open':
      return {
        text: '已连接',
        cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
      };
    case 'connecting':
      return { text: '连接中', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' };
    case 'error':
      return { text: '连接失败', cls: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300' };
    default:
      return { text: '已断开', cls: 'bg-slate-100 text-slate-500 dark:bg-zinc-700/60 dark:text-zinc-400' };
  }
};

const TerminalInstance: React.FC<TerminalInstanceProps> = ({ tab, active, outbox, onOutboxConsumed }) => {
  const { view } = useView();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lineRef = useRef('');
  const lastSizeRef = useRef<{ cols: number; rows: number }>({ cols: 0, rows: 0 });
  const resizeTimerRef = useRef<number | null>(null);
  const pendingOutputRef = useRef<string>('');
  const flushRafRef = useRef<number | null>(null);
  const heartbeatTimerRef = useRef<number | null>(null);
  const missedPongsRef = useRef<number>(0);

  // Completion UI state + refs mirrored for the raw key handler.
  const [connState, setConnState] = useState<ConnState>('connecting');
  const [suggestions, setSuggestions] = useState<string[] | null>(null);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [sftpOpen, setSftpOpen] = useState(false);
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metrics, setMetrics] = useState<{
    ok: boolean;
    detail: string;
    cpu_pct: number | null;
    mem_used_mb: number | null;
    mem_total_mb: number | null;
    mem_pct: number | null;
    disk_pct: number | null;
    load_avg: string;
    uptime: string;
  } | null>(null);

  const loadMetrics = useCallback(async () => {
    setMetricsLoading(true);
    try {
      const res = await terminalsApi.hostMetrics(view, tab.host.id);
      setMetrics(res);
    } catch {
      setMetrics(null);
    } finally {
      setMetricsLoading(false);
    }
  }, [view, tab.host.id]);

  useEffect(() => {
    if (!metricsOpen || !active) return;
    void loadMetrics();
    const timer = window.setInterval(() => {
      void loadMetrics();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [metricsOpen, active, loadMetrics]);
  const suggestionsRef = useRef<string[]>([]);
  const suggestIndexRef = useRef(0);
  const suggestLoadingRef = useRef(false);

  // Late-bound callbacks the mount-only key handler can call safely.
  const insertSuggestionRef = useRef<(s: string) => void>(() => {});
  const requestSuggestionsRef = useRef<() => void>(() => {});

  const writeLine = useCallback((text: string) => {
    termRef.current?.writeln(text);
  }, []);

  const flushOutputBuffer = useCallback(() => {
    flushRafRef.current = null;
    const chunk = pendingOutputRef.current;
    if (!chunk) return;
    pendingOutputRef.current = '';
    termRef.current?.write(chunk);
  }, []);

  const enqueueOutput = useCallback(
    (data: string) => {
      if (!data) return;
      pendingOutputRef.current += data;
      // Flush immediately for tiny interactive echoes, or coalesce heavy bursts per animation frame
      if (pendingOutputRef.current.length <= 64 && flushRafRef.current === null) {
        const chunk = pendingOutputRef.current;
        pendingOutputRef.current = '';
        termRef.current?.write(chunk);
        return;
      }
      if (flushRafRef.current === null) {
        flushRafRef.current = window.requestAnimationFrame(flushOutputBuffer);
      }
    },
    [flushOutputBuffer],
  );

  const fitAndResize = useCallback((forceSend = false) => {
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;
    try {
      fit.fit();
    } catch {
      return;
    }
    const cols = term.cols;
    const rows = term.rows;
    if (!forceSend && lastSizeRef.current.cols === cols && lastSizeRef.current.rows === rows) {
      return;
    }
    lastSizeRef.current = { cols, rows };
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    }
  }, []);

  const scheduleFitAndResize = useCallback(() => {
    if (resizeTimerRef.current !== null) {
      window.clearTimeout(resizeTimerRef.current);
    }
    resizeTimerRef.current = window.setTimeout(() => {
      resizeTimerRef.current = null;
      fitAndResize(false);
    }, 120);
  }, [fitAndResize]);

  const sendInput = useCallback((data: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'input', data }));
    }
  }, []);

  const insertSuggestion = useCallback(
    (suggestion: string) => {
      const prefix = lineRef.current.trim();
      if (!prefix) {
        sendInput(suggestion);
        lineRef.current = suggestion;
      } else if (suggestion.startsWith(prefix) && suggestion.length > prefix.length) {
        sendInput(suggestion.slice(prefix.length));
        lineRef.current = suggestion;
      } else {
        // Clear the current line (Ctrl+U) then type the suggestion.
        sendInput('\x15');
        sendInput(suggestion);
        lineRef.current = suggestion;
      }
      suggestionsRef.current = [];
      setSuggestions(null);
      termRef.current?.focus();
    },
    [sendInput],
  );

  const requestSuggestions = useCallback(async () => {
    const prefix = lineRef.current.trim();
    if (!prefix) {
      writeLine('\x1b[33m提示：先输入命令开头（如 df）再按 Tab 智能补全\x1b[0m');
      return;
    }
    setSuggestLoading(true);
    try {
      const res = await terminalsApi.suggest(view, tab.host.id, prefix);
      if (res.suggestions.length > 0) {
        suggestionsRef.current = res.suggestions;
        setSuggestions(res.suggestions);
        setSuggestIndex(0);
      } else {
        writeLine('\x1b[90m（无补全建议）\x1b[0m');
      }
    } catch {
      writeLine('\x1b[31m补全服务暂不可用\x1b[0m');
    } finally {
      setSuggestLoading(false);
      termRef.current?.focus();
    }
  }, [tab.host.id, view, writeLine]);

  useEffect(() => {
    suggestIndexRef.current = suggestIndex;
    suggestLoadingRef.current = suggestLoading;
    insertSuggestionRef.current = insertSuggestion;
    requestSuggestionsRef.current = requestSuggestions;
  }, [suggestIndex, suggestLoading, insertSuggestion, requestSuggestions]);

  // Create the terminal exactly once per tab.
  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: '"Cascadia Mono", "JetBrains Mono", Consolas, "Courier New", monospace',
      theme: {
        background: '#0c0c10',
        foreground: '#d4d4d8',
        cursor: '#a5b4fc',
        selectionBackground: '#3f3f56',
      },
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current!);
    termRef.current = term;
    fitRef.current = fit;

    term.onData((data) => {
      for (const ch of data) {
        if (ch === '\r' || ch === '\n' || ch === '\x03' || ch === '\x15') {
          lineRef.current = '';
        } else if (ch === '\x7f') {
          lineRef.current = lineRef.current.slice(0, -1);
        } else if (ch >= ' ') {
          lineRef.current += ch;
        }
      }
      sendInput(data);
    });

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      // Windows-friendly Ctrl+C (copy when selection exists, else SIGINT) & Ctrl+V (paste)
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
        const lower = event.key.toLowerCase();
        if (lower === 'c' && term.hasSelection()) {
          const sel = term.getSelection();
          if (sel) void navigator.clipboard?.writeText(sel).catch(() => {});
          term.clearSelection();
          return false;
        }
        if (lower === 'v') {
          void navigator.clipboard
            ?.readText()
            .then((text) => {
              if (text) sendInput(text);
            })
            .catch(() => {});
          return false;
        }
        // Ctrl+Space triggers AI Smart Completion (never hijack native Shell Tab!)
        if (event.code === 'Space' || event.key === ' ') {
          if (!suggestLoadingRef.current) {
            void requestSuggestionsRef.current();
          }
          return false;
        }
      }
      // Only intercept Tab / Arrows / Esc while the AI suggestion popup is actively open
      if (suggestionsRef.current.length > 0) {
        if (event.key === 'Tab' || event.key === 'Enter') {
          const picked = suggestionsRef.current[suggestIndexRef.current];
          if (picked) insertSuggestionRef.current(picked);
          return false;
        }
        if (event.key === 'ArrowUp') {
          setSuggestIndex((i) => Math.max(0, i - 1));
          return false;
        }
        if (event.key === 'ArrowDown') {
          setSuggestIndex((i) => Math.min(suggestionsRef.current.length - 1, i + 1));
          return false;
        }
        if (event.key === 'Escape') {
          suggestionsRef.current = [];
          setSuggestions(null);
          return false;
        }
      }
      return true;
    });

    const observer = new ResizeObserver(() => {
      if (containerRef.current && containerRef.current.offsetParent !== null) {
        scheduleFitAndResize();
      }
    });
    observer.observe(containerRef.current!);

    return () => {
      observer.disconnect();
      if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current);
      if (flushRafRef.current !== null) window.cancelAnimationFrame(flushRafRef.current);
      if (heartbeatTimerRef.current !== null) window.clearInterval(heartbeatTimerRef.current);
      try {
        wsRef.current?.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Open the WebSocket connection (also used for manual reconnect).
  const connect = useCallback(() => {
    const term = termRef.current;
    if (!term) return;
    try {
      wsRef.current?.close();
    } catch {
      // ignore
    }
    lineRef.current = '';
    suggestionsRef.current = [];
    setSuggestions(null);
    setConnState('connecting');
    const url = buildTerminalWsUrl(tab.host.id, term.cols || 80, term.rows || 24);
    if (!url) {
      setConnState('error');
      writeLine('会话已失效，请重新登录后再打开终端。');
      return;
    }
    if (heartbeatTimerRef.current !== null) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    missedPongsRef.current = 0;
    lastSizeRef.current = { cols: 0, rows: 0 };
    const ws = new WebSocket(url);
    wsRef.current = ws;
    ws.onopen = () => {
      setConnState('open');
      fitAndResize(true);
      heartbeatTimerRef.current = window.setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        missedPongsRef.current += 1;
        if (missedPongsRef.current >= 3) {
          writeLine('\x1b[33m[Argus] 心跳超时，连接可能已断开，请点击右上角「重连」\x1b[0m');
          setConnState('closed');
          try {
            ws.close();
          } catch {
            // ignore
          }
          return;
        }
        ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      }, 20_000);
    };
    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data as string) as Record<string, unknown>;
        const type = String(message.type ?? '');
        if (type === 'output') {
          enqueueOutput(String(message.data ?? ''));
        } else if (type === 'pong') {
          missedPongsRef.current = 0;
        } else if (type === 'status') {
          writeLine(`\x1b[90m[Argus] ${String(message.message ?? '')}\x1b[0m`);
        } else if (type === 'session') {
          missedPongsRef.current = 0;
          writeLine(
            `\x1b[32m[Argus] SSH 会话已建立 → ${String(message.host ?? '')}（原生 Tab 补全可用，Ctrl+Space 触发 AI 补全）\x1b[0m`,
          );
        } else if (type === 'closed') {
          setConnState('closed');
          writeLine('\x1b[33m[Argus] 会话已关闭\x1b[0m');
        } else if (type === 'error') {
          setConnState('error');
          writeLine(`\x1b[31m[Argus] ${String(message.message ?? '连接错误')}\x1b[0m`);
        } else if (type === 'blocked') {
          writeLine(
            `\x1b[31m[Argus] 高危命令已拦截：${String(message.command ?? '')}（${String(
              message.reason ?? '',
            )}）\x1b[0m`,
          );
        }
      } catch {
        // ignore malformed frames
      }
    };
    ws.onerror = () => {
      setConnState('error');
    };
    ws.onclose = () => {
      if (heartbeatTimerRef.current !== null) {
        window.clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = null;
      }
      setConnState((prev) => (prev === 'error' ? 'error' : 'closed'));
    };
  }, [tab.host.id, fitAndResize, enqueueOutput, writeLine]);

  useEffect(() => {
    connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refit when the tab becomes active (container was display:none).
  useEffect(() => {
    if (active) {
      const timer = window.setTimeout(() => {
        fitAndResize();
        termRef.current?.focus();
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [active, fitAndResize]);

  // Dispatch AI panel commands into this tab's channel (deduped by message id).
  const sentOutboxIdRef = useRef<number>(-1);
  useEffect(() => {
    if (!outbox || outbox.tabKey !== tab.key || outbox.id === sentOutboxIdRef.current) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      sentOutboxIdRef.current = outbox.id;
      ws.send(JSON.stringify({ type: 'agent-command', command: outbox.command }));
      writeLine(`\x1b[36m[Argus AI] >> ${outbox.command}\x1b[0m`);
      onOutboxConsumed();
    }
  }, [outbox, tab.key, onOutboxConsumed, writeLine]);

  const badge = connBadge(connState);

  return (
    <div className={`h-full min-h-0 flex-col ${active ? 'flex' : 'hidden'}`}>
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <span
            className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}
            data-testid={`terminal-conn-${tab.key}`}
          >
            {badge.text}
          </span>
          <span className="font-mono text-[10px] text-zinc-500">
            {tab.host.username}@{tab.host.host}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMetricsOpen((v) => !v)}
            data-testid={`terminal-metrics-toggle-${tab.key}`}
            className={[
              'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] transition-colors',
              metricsOpen
                ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200'
                : 'border-zinc-700 text-zinc-300 hover:bg-zinc-800',
            ].join(' ')}
            title="开启/关闭服务器 CPU / 内存 / 磁盘实时监控条（类 FinalShell）"
          >
            <Activity className="h-3 w-3" />
            <span>监控</span>
          </button>
          <button
            type="button"
            onClick={() => setSftpOpen((v) => !v)}
            data-testid={`terminal-sftp-toggle-${tab.key}`}
            className={[
              'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] transition-colors',
              sftpOpen
                ? 'border-indigo-500 bg-indigo-500/20 text-indigo-200'
                : 'border-zinc-700 text-zinc-300 hover:bg-zinc-800',
            ].join(' ')}
            title="打开/关闭 SFTP 可视化文件上传下载面板"
          >
            <FolderOpen className="h-3 w-3" />
            <span>SFTP 文件</span>
          </button>
          <button
            type="button"
            onClick={() => void requestSuggestions()}
            disabled={suggestLoading || connState !== 'open'}
            className="inline-flex items-center gap-1 rounded-md border border-zinc-700 px-1.5 py-0.5 text-[10px] text-indigo-300 hover:bg-zinc-800 disabled:opacity-40"
            title="AI 命令补全 (Ctrl+Space)"
          >
            <Sparkles className="h-3 w-3" />
            <span>AI 补全</span>
          </button>
          <button
            type="button"
            onClick={connect}
            className="inline-flex items-center gap-1 rounded-md border border-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800"
            title="重连"
          >
            <RotateCw className="h-3 w-3" />
            <span>重连</span>
          </button>
        </div>
      </div>
      {metricsOpen && (
        <div
          data-testid="terminal-metrics-bar"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-[#12131a] px-3 py-1.5 font-mono text-[10px] text-zinc-300"
        >
          {metrics && metrics.ok ? (
            <div className="flex flex-wrap items-center gap-3">
              <span>
                CPU:{' '}
                <strong className={metrics.cpu_pct !== null && metrics.cpu_pct > 80 ? 'text-rose-400' : 'text-emerald-400'}>
                  {metrics.cpu_pct !== null ? `${metrics.cpu_pct}%` : '-'}
                </strong>
              </span>
              <span>
                MEM:{' '}
                <strong className={metrics.mem_pct !== null && metrics.mem_pct > 85 ? 'text-rose-400' : 'text-sky-400'}>
                  {metrics.mem_pct !== null ? `${metrics.mem_pct}%` : '-'}
                </strong>
                {metrics.mem_used_mb !== null && metrics.mem_total_mb !== null && (
                  <span className="ml-1 text-zinc-500">
                    ({metrics.mem_used_mb}/{metrics.mem_total_mb}MB)
                  </span>
                )}
              </span>
              <span>
                DISK:{' '}
                <strong className={metrics.disk_pct !== null && metrics.disk_pct > 85 ? 'text-amber-400' : 'text-indigo-300'}>
                  {metrics.disk_pct !== null ? `${metrics.disk_pct}%` : '-'}
                </strong>
              </span>
              {metrics.load_avg && <span className="text-zinc-400">LOAD: {metrics.load_avg}</span>}
              {metrics.uptime && <span className="hidden text-zinc-500 xl:inline">{metrics.uptime}</span>}
            </div>
          ) : (
            <span className="text-zinc-500">
              {metricsLoading ? '正在采集远端主机资源指标...' : metrics?.detail || '暂无法获取远端指标'}
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadMetrics()}
            disabled={metricsLoading}
            className="text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
          >
            {metricsLoading ? '刷新中...' : '刷新'}
          </button>
        </div>
      )}
      <div className="relative min-h-0 flex-1 bg-[#0c0c10]">
        <div
          ref={containerRef}
          data-testid={`terminal-xterm-${tab.key}`}
          className="h-full w-full px-2 py-1"
        />
        {suggestions && suggestions.length > 0 && (
          <div
            data-testid="terminal-suggest-list"
            className="absolute bottom-3 right-4 w-72 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900/95 shadow-xl backdrop-blur"
          >
            <div className="border-b border-zinc-800 px-2 py-1 text-[10px] text-zinc-500">
              Tab 补全 · ↑↓ 选择 · Tab 插入 · Esc 关闭
            </div>
            <ul className="max-h-44 overflow-y-auto py-1">
              {suggestions.map((s, idx) => (
                <li key={s}>
                  <button
                    type="button"
                    onClick={() => insertSuggestion(s)}
                    className={`block w-full truncate px-2 py-1 text-left font-mono text-[11px] ${
                      idx === suggestIndex
                        ? 'bg-indigo-500/20 text-indigo-300'
                        : 'text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {suggestLoading && !suggestions && (
          <div className="absolute bottom-3 right-4 flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900/95 px-2 py-1 text-[10px] text-zinc-400">
            <Loader2 className="h-3 w-3 animate-spin" />
            <span>获取补全...</span>
          </div>
        )}
      </div>
      {sftpOpen && (
        <SftpDrawer
          hostId={tab.host.id}
          hostLabel={`${tab.host.username}@${tab.host.host}`}
          onClose={() => setSftpOpen(false)}
        />
      )}
    </div>
  );
};

export const TerminalTabs: React.FC<TerminalTabsProps> = ({
  tabs,
  activeKey,
  outbox,
  onSelect,
  onClose,
  onOutboxConsumed,
}) => {
  return (
    <section
      data-testid="terminal-tabs"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-[#0c0c10] dark:border-zinc-800"
    >
      <div className="flex items-center gap-1 overflow-x-auto border-b border-zinc-800 bg-zinc-900/80 px-2 py-1.5">
        {tabs.map((tab) => (
          <div
            key={tab.key}
            data-testid={`terminal-tab-${tab.key}`}
            className={`group flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] transition-colors ${
              tab.key === activeKey
                ? 'bg-zinc-800 font-medium text-zinc-100'
                : 'text-zinc-500 hover:bg-zinc-800/60 hover:text-zinc-300'
            }`}
          >
            <button type="button" onClick={() => onSelect(tab.key)} className="max-w-32 truncate">
              {tab.host.name}
            </button>
            <button
              type="button"
              onClick={() => onClose(tab.key)}
              className="rounded p-0.5 text-zinc-600 opacity-0 transition-opacity hover:text-rose-400 group-hover:opacity-100"
              aria-label={`关闭 ${tab.host.name} 终端`}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
        {tabs.length === 0 && (
          <span className="px-2 text-[11px] text-zinc-600">从左侧主机列表点击「打开终端」开始</span>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        {tabs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-zinc-600">
            <span className="text-sm">尚未打开任何终端会话</span>
            <span className="text-[11px]">支持多标签 · Tab 智能补全 · AI Agent 远程执行</span>
          </div>
        ) : (
          tabs.map((tab) => (
            <div
              key={tab.key}
              className={tab.key === activeKey ? 'absolute inset-0 z-10' : 'hidden'}
            >
              <TerminalInstance
                tab={tab}
                active={tab.key === activeKey}
                outbox={outbox}
                onOutboxConsumed={onOutboxConsumed}
              />
            </div>
          ))
        )}
      </div>
    </section>
  );
};
