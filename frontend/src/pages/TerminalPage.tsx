import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, TerminalSquare } from 'lucide-react';
import { ApiError, terminalsApi } from '../lib/api';
import { TerminalHost } from '../types';
import { useView } from '../contexts/ViewContext';
import { AiPanel } from '../components/terminal/AiPanel';
import { HostPanel } from '../components/terminal/HostPanel';
import { TerminalTab, TerminalOutboxMessage, TerminalTabs } from '../components/terminal/TerminalTabs';

let outboxSeq = 0;

export const TerminalPage: React.FC = () => {
  const { view } = useView();
  const [hosts, setHosts] = useState<TerminalHost[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tabs, setTabs] = useState<TerminalTab[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<TerminalOutboxMessage | null>(null);
  const hostsRef = useRef<TerminalHost[]>([]);
  hostsRef.current = hosts;

  const loadHosts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await terminalsApi.listHosts(view);
      setHosts(res.items);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载主机列表失败');
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void loadHosts();
  }, [loadHosts]);

  const handleOpenTerminal = useCallback((host: TerminalHost) => {
    const existing = tabs.find((t) => t.host.id === host.id);
    const key = existing ? existing.key : `${host.id}-${Date.now()}`;
    setTabs((prev) => (existing ? prev : [...prev, { key, host }]));
    setActiveKey(key);
  }, [tabs]);

  // Keep tab host data fresh after host list reloads.
  useEffect(() => {
    setTabs((prev) =>
      prev.map((t) => {
        const fresh = hosts.find((h) => h.id === t.host.id);
        return fresh && fresh !== t.host ? { ...t, host: fresh } : t;
      }),
    );
  }, [hosts]);

  const handleCloseTab = useCallback(
    (key: string) => {
      const next = tabs.filter((t) => t.key !== key);
      setTabs(next);
      setActiveKey((cur) => (cur === key ? (next.length > 0 ? next[next.length - 1].key : null) : cur));
    },
    [tabs],
  );

  const handleOutboxConsumed = useCallback(() => {
    setOutbox(null);
  }, []);

  const activeTab = tabs.find((t) => t.key === activeKey) ?? null;
  const activeHost = activeTab ? hosts.find((h) => h.id === activeTab.host.id) ?? null : null;

  // Route AI quick commands to the active terminal tab.
  const sendCommandToTerminal = useCallback(
    (command: string) => {
      if (!activeTab) return;
      outboxSeq += 1;
      setOutbox({ id: outboxSeq, tabKey: activeTab.key, command });
    },
    [activeTab],
  );

  return (
    <div className="flex h-[calc(100vh-8rem)] min-h-[560px] flex-col gap-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            <TerminalSquare className="h-5 w-5 text-indigo-500" />
            智能终端
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            SSH Web 终端 · AI Agent 计划执行 · Tab 智能补全 · 语音命令 · 危险命令分级拦截
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadHosts()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>刷新主机</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Three-column workspace */}
      <div
        data-testid="terminal-workspace"
        className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[auto_1fr] xl:grid-cols-[16rem_1fr_20rem]"
      >
        <HostPanel
          hosts={hosts}
          loading={loading}
          activeHostId={activeHost?.id ?? null}
          onReload={() => void loadHosts()}
          onOpenTerminal={handleOpenTerminal}
        />

        <div className="flex min-h-[360px] min-w-0 flex-col">
          {loading && hosts.length === 0 ? (
            <div className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-400 dark:border-zinc-800 dark:bg-[#18181b] dark:text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>加载主机列表...</span>
            </div>
          ) : (
            <TerminalTabs
              tabs={tabs}
              activeKey={activeKey}
              outbox={outbox}
              onSelect={setActiveKey}
              onClose={handleCloseTab}
              onOutboxConsumed={handleOutboxConsumed}
            />
          )}
        </div>

        <AiPanel
          hosts={hosts}
          activeHost={activeHost}
          hasActiveTerminal={Boolean(activeTab)}
          onSendCommandToTerminal={sendCommandToTerminal}
        />
      </div>
    </div>
  );
};
