import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Loader2, RotateCw, X } from 'lucide-react';
import { buildTerminalWsUrl, terminalsApi } from '../../lib/api';
import { TerminalHost } from '../../types';
import { useView } from '../../contexts/ViewContext';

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

  // Completion UI state + refs mirrored for the raw key handler.
  const [connState, setConnState] = useState<ConnState>('connecting');
  const [suggestions, setSuggestions] = useState<string[] | null>(null);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const suggestionsRef = useRef<string[]>([]);
  const suggestIndexRef = useRef(0);
  const suggestLoadingRef = useRef(false);

  // Late-bound callbacks the mount-only key handler can call safely.
  const insertSuggestionRef = useRef<(s: string) => void>(() => {});
  const requestSuggestionsRef = useRef<() => void>(() => {});

  const writeLine = useCallback((text: string) => {
    termRef.current?.writeln(text);
  }, []);

  const fitAndResize = useCallback(() => {
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;
    try {
      fit.fit();
    } catch {
      return;
    }
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    }
  }, []);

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
      if (event.key === 'Tab') {
        if (suggestionsRef.current.length > 0) {
          const picked = suggestionsRef.current[suggestIndexRef.current];
          if (picked) insertSuggestionRef.current(picked);
        } else if (!suggestLoadingRef.current) {
          void requestSuggestionsRef.current();
        }
        return false;
      }
      if (suggestionsRef.current.length > 0) {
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
        fitAndResize();
      }
    });
    observer.observe(containerRef.current!);

    return () => {
      observer.disconnect();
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
    const ws = new WebSocket(url);
    wsRef.current = ws;
    ws.onopen = () => {
      setConnState('open');
      ws.send(
        JSON.stringify({
          type: 'resize',
          cols: termRef.current?.cols ?? 80,
          rows: termRef.current?.rows ?? 24,
        }),
      );
      fitAndResize();
    };
    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data as string) as Record<string, unknown>;
        const type = String(message.type ?? '');
        if (type === 'output') {
          termRef.current?.write(String(message.data ?? ''));
        } else if (type === 'session') {
          writeLine(
            `\x1b[32m[Argus] SSH 会话已建立 → ${String(message.host ?? '')}\x1b[0m`,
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
      setConnState((prev) => (prev === 'error' ? 'error' : 'closed'));
    };
  }, [tab.host.id, fitAndResize, writeLine]);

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
            <div key={tab.key} className="absolute inset-0">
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
