import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  MessageSquare,
  Plus,
  Trash2,
} from 'lucide-react';
import type { AgentItem } from '../../types';

export interface AgentSelectorMenuProps {
  /** Built-in Agent mode flag (true = Agent with tools, false = Chat Q&A) */
  agentMode: boolean;
  /** Selected custom/preset specialist agent key ('' means built-in Chat or Agent) */
  selectedAgentKey: string;
  /** All enabled agents from GET /api/agents */
  agents: AgentItem[];
  onSelectBuiltin: (kind: 'chat' | 'agent') => void;
  onSelectCustomAgent: (agent: AgentItem) => void;
  onOpenCreateModal: () => void;
  onDeleteCustomAgent?: (agent: AgentItem) => void;
  /** When false, hides the built-in Agent option (e.g. standalone ChatPage where default is Chat) */
  showBuiltinAgent?: boolean;
  disabled?: boolean;
  testId?: string;
}

const BADGE_ACCENTS = [
  'border-amber-500/35 bg-amber-500/15 text-amber-500 dark:text-amber-300',
  'border-sky-500/35 bg-sky-500/15 text-sky-600 dark:text-sky-300',
  'border-indigo-500/35 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300',
  'border-emerald-500/35 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
  'border-violet-500/35 bg-violet-500/15 text-violet-600 dark:text-violet-300',
  'border-cyan-500/35 bg-cyan-500/15 text-cyan-600 dark:text-cyan-300',
];

export const AgentSelectorMenu: React.FC<AgentSelectorMenuProps> = ({
  agentMode,
  selectedAgentKey,
  agents,
  onSelectBuiltin,
  onSelectCustomAgent,
  onOpenCreateModal,
  onDeleteCustomAgent,
  showBuiltinAgent = true,
  disabled = false,
  testId = 'chat-mode-agent-toggle',
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const activeSpecialist = useMemo(
    () => (selectedAgentKey ? agents.find((a) => a.key === selectedAgentKey) ?? null : null),
    [agents, selectedAgentKey],
  );

  // Order custom user-created agents first or right after top specialist presets
  const specialistAgents = useMemo(() => {
    const custom = agents.filter((a) => a.source === 'custom' || a.source === 'market');
    const presets = agents.filter((a) => a.source === 'preset');
    return [...custom, ...presets];
  }, [agents]);

  const triggerLabel = activeSpecialist
    ? activeSpecialist.name
    : agentMode && showBuiltinAgent
      ? 'Agent'
      : 'Chat';

  const isBuiltinChatActive = !activeSpecialist && (!agentMode || !showBuiltinAgent);
  const isBuiltinAgentActive = !activeSpecialist && agentMode && showBuiltinAgent;

  return (
    <div className="relative shrink-0" ref={rootRef}>
      <button
        type="button"
        data-testid={testId}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        title={
          activeSpecialist
            ? `当前智能体：${activeSpecialist.name}（${activeSpecialist.description || '点击切换智能体'}）`
            : isBuiltinAgentActive
              ? '当前模式：内置 Agent（可读写文件、执行命令并多轮推理）'
              : '当前模式：内置 Chat（轻量对话分析）'
        }
        className={[
          'inline-flex h-7 max-w-[92px] items-center gap-1 rounded-lg px-1.5 text-[11.5px] font-medium transition-colors disabled:opacity-45',
          activeSpecialist
            ? 'bg-indigo-500/12 text-indigo-700 hover:bg-indigo-500/18 dark:bg-indigo-500/15 dark:text-indigo-200'
            : isBuiltinAgentActive
              ? 'text-slate-800 hover:bg-slate-100 dark:text-zinc-100 dark:hover:bg-white/[0.07]'
              : 'text-slate-600 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-white/[0.07]',
        ].join(' ')}
      >
        {activeSpecialist ? (
          <span className="text-[13px] leading-none">{activeSpecialist.icon || '🤖'}</span>
        ) : isBuiltinAgentActive ? (
          <Bot className="h-3.5 w-3.5 shrink-0 text-emerald-500 dark:text-emerald-400" />
        ) : (
          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-cyan-500 dark:text-cyan-400" />
        )}
        <span className="truncate">{triggerLabel}</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-65" />
      </button>

      {open && (
        <div
          data-testid="agent-selector-menu"
          className="absolute bottom-full left-0 z-50 mb-2 w-[238px] overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-2xl dark:border-zinc-700/90 dark:bg-[#1e2028]"
        >
          {/* Section 1: Built-in Agents (Reference Image 6) */}
          <div className="p-2">
            <div className="px-2 pb-1.5 pt-0.5 text-[11px] font-medium text-slate-400 dark:text-zinc-500">
              内置智能体
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                data-testid="agent-option-chat"
                onClick={() => {
                  onSelectBuiltin('chat');
                  setOpen(false);
                }}
                className={[
                  'flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors',
                  isBuiltinChatActive
                    ? 'bg-slate-100 dark:bg-white/[0.07]'
                    : 'hover:bg-slate-50 dark:hover:bg-white/[0.04]',
                ].join(' ')}
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-cyan-500/35 bg-cyan-950/85 text-cyan-400">
                  <MessageSquare className="h-3.5 w-3.5" />
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-slate-800 dark:text-zinc-100">
                  Chat
                </span>
                {isBuiltinChatActive && (
                  <Check className="h-4 w-4 shrink-0 text-emerald-500 dark:text-emerald-400" />
                )}
              </button>

              {showBuiltinAgent && (
                <button
                  type="button"
                  data-testid="agent-option-agent"
                  onClick={() => {
                    onSelectBuiltin('agent');
                    setOpen(false);
                  }}
                  className={[
                    'flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors',
                    isBuiltinAgentActive
                      ? 'bg-slate-100 dark:bg-white/[0.07]'
                      : 'hover:bg-slate-50 dark:hover:bg-white/[0.04]',
                  ].join(' ')}
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-emerald-500/40 bg-emerald-950/85 text-emerald-400">
                    <Bot className="h-3.5 w-3.5" />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-slate-800 dark:text-zinc-100">
                    Agent
                  </span>
                  {isBuiltinAgentActive && (
                    <Check className="h-4 w-4 shrink-0 text-emerald-500 dark:text-emerald-400" />
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Section 2: Custom & Specialist Agents */}
          <div className="border-t border-slate-100 p-2 dark:border-zinc-800/90">
            <div className="px-2 pb-1.5 pt-0.5 text-[11px] font-medium text-slate-400 dark:text-zinc-500">
              自定义智能体
            </div>
            <div className="argus-slim-scroll max-h-52 space-y-0.5 overflow-y-auto pr-0.5">
              {specialistAgents.length === 0 ? (
                <div className="px-2 py-2.5 text-center text-[11px] text-slate-400 dark:text-zinc-500">
                  暂无自定义智能体
                </div>
              ) : (
                specialistAgents.map((agent, idx) => {
                  const active = activeSpecialist?.key === agent.key;
                  const accent = BADGE_ACCENTS[idx % BADGE_ACCENTS.length];
                  return (
                    <div
                      key={agent.key}
                      className={[
                        'group flex items-center gap-2 rounded-xl px-2 py-1.5 transition-colors',
                        active
                          ? 'bg-slate-100 dark:bg-white/[0.08]'
                          : 'hover:bg-slate-50 dark:hover:bg-white/[0.05]',
                      ].join(' ')}
                    >
                      <button
                        type="button"
                        data-testid={`agent-option-${agent.slug || agent.key}`}
                        onClick={() => {
                          onSelectCustomAgent(agent);
                          setOpen(false);
                        }}
                        title={agent.description || agent.name}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <span
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-[13px] ${accent}`}
                        >
                          {agent.icon || '🤖'}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-slate-800 dark:text-zinc-100">
                              {agent.name}
                            </span>
                            {agent.source === 'custom' && (
                              <span className="shrink-0 rounded bg-indigo-500/15 px-1 py-0.2 text-[9px] font-medium text-indigo-600 dark:text-indigo-300">
                                自建
                              </span>
                            )}
                          </div>
                        </div>
                      </button>

                      {active ? (
                        <Check className="h-4 w-4 shrink-0 text-emerald-500 dark:text-emerald-400" />
                      ) : (
                        agent.source === 'custom' &&
                        agent.profile_id &&
                        onDeleteCustomAgent && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteCustomAgent(agent);
                            }}
                            title={`删除 ${agent.name}`}
                            className="hidden rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-500 group-hover:inline-flex"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Bottom Create Agent CTA Button (Reference Image 6) */}
          <div className="border-t border-slate-100 p-2 dark:border-zinc-800/90">
            <button
              type="button"
              data-testid="agent-option-create"
              onClick={() => {
                setOpen(false);
                onOpenCreateModal();
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-100 py-2 text-[12.5px] font-semibold text-slate-800 transition-colors hover:bg-slate-200 dark:bg-white/[0.08] dark:text-zinc-100 dark:hover:bg-white/[0.14]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>创建智能体</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default AgentSelectorMenu;
