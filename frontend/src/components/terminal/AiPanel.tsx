import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookMarked,
  Bot,
  CircleSlash,
  Download,
  History,
  Loader2,
  Mic,
  MicOff,
  Pencil,
  Play,
  Plus,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import { ApiError, exportTerminalAuditCsv, terminalsApi } from '../../lib/api';
import {
  TerminalCommandAuditItem,
  TerminalCommandRunResult,
  TerminalExplainResult,
  TerminalHost,
  TerminalPlan,
  TerminalPlanRunResult,
  TerminalSnippet,
} from '../../types';
import { useView } from '../../contexts/ViewContext';
import { formatRelativeTime } from '../../lib/utils';

type PanelTab = 'agent' | 'explain' | 'snippets' | 'audit';

interface AiPanelProps {
  hosts: TerminalHost[];
  activeHost: TerminalHost | null;
  hasActiveTerminal: boolean;
  onSendCommandToTerminal: (command: string) => void;
}

type PlanPhase = 'idle' | 'planning' | 'ready' | 'running' | 'confirming' | 'done' | 'failed';

const riskBadge = (risk: string): { text: string; cls: string } => {
  switch (risk) {
    case 'dangerous':
      return { text: '高危', cls: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300' };
    case 'confirm':
      return { text: '需确认', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' };
    default:
      return { text: '安全', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300' };
  }
};

const sourceLabel = (source: string): string => {
  switch (source) {
    case 'agent':
      return 'AI';
    case 'plan':
      return '计划';
    case 'voice':
      return '语音';
    default:
      return '手动';
  }
};

// Minimal Web Speech API typings (no lib.dom entry in TS default).
interface SpeechRecognitionEventLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(): void;
  stop(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export const AiPanel: React.FC<AiPanelProps> = ({
  hosts,
  activeHost,
  hasActiveTerminal,
  onSendCommandToTerminal,
}) => {
  const { view } = useView();
  const [tab, setTab] = useState<PanelTab>('agent');

  // ---- AI agent plan state ----
  const [planHostId, setPlanHostId] = useState<string>('');
  const [goal, setGoal] = useState('');
  const [phase, setPhase] = useState<PlanPhase>('idle');
  const [plan, setPlan] = useState<TerminalPlan | null>(null);
  const [runResult, setRunResult] = useState<TerminalPlanRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // ---- explain state ----
  const [explainInput, setExplainInput] = useState('');
  const [explaining, setExplaining] = useState(false);
  const [explainResult, setExplainResult] = useState<TerminalExplainResult | null>(null);

  // ---- quick command (terminal channel) ----
  const [quickCommand, setQuickCommand] = useState('');
  const [quickResult, setQuickResult] = useState<TerminalCommandRunResult | null>(null);
  const [quickConfirm, setQuickConfirm] = useState<string | null>(null);
  const [quickRunning, setQuickRunning] = useState(false);

  // ---- audit state ----
  const [audit, setAudit] = useState<TerminalCommandAuditItem[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditExporting, setAuditExporting] = useState(false);

  // ---- snippets state ----
  const [snippets, setSnippets] = useState<TerminalSnippet[]>([]);
  const [snippetsLoading, setSnippetsLoading] = useState(false);
  const [snippetSaving, setSnippetSaving] = useState(false);
  const [snippetForm, setSnippetForm] = useState<{
    id: string | null;
    title: string;
    command: string;
    description: string;
  } | null>(null);

  // ---- voice state ----
  const [listening, setListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(true);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voiceTargetRef = useRef<'goal' | 'command'>('goal');

  useEffect(() => {
    const ctor = (window as unknown as Record<string, SpeechRecognitionCtor | undefined>)
      .SpeechRecognition ?? (window as unknown as Record<string, SpeechRecognitionCtor | undefined>).webkitSpeechRecognition;
    if (!ctor) {
      setVoiceSupported(false);
      return;
    }
    const recognition = new ctor();
    recognition.lang = 'zh-CN';
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const transcript = String(event.results[0]?.[0]?.transcript ?? '').trim();
      if (!transcript) return;
      const runMatch = transcript.match(/^(?:执行|运行|execute|run)\s*[：:\s]*(.+)$/i);
      if (voiceTargetRef.current === 'command' || runMatch) {
        const command = runMatch ? runMatch[1].trim() : transcript;
        setQuickCommand(command);
        setTab('agent');
      } else {
        setGoal(transcript);
      }
    };
    recognition.onend = () => setListening(false);
    recognition.onerror = () => setListening(false);
    recognitionRef.current = recognition;
    return () => {
      try {
        recognition.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (activeHost && !planHostId) {
      setPlanHostId(activeHost.id);
    }
  }, [activeHost, planHostId]);

  const toggleVoice = (target: 'goal' | 'command') => {
    voiceTargetRef.current = target;
    const recognition = recognitionRef.current;
    if (!recognition) {
      setError('当前浏览器不支持语音识别（推荐 Chrome / Edge）');
      return;
    }
    if (listening) {
      try {
        recognition.stop();
      } catch {
        // ignore
      }
      setListening(false);
      return;
    }
    try {
      recognition.start();
      setListening(true);
      setError(null);
    } catch {
      setListening(false);
    }
  };

  const loadAudit = useCallback(async () => {
    setAuditLoading(true);
    try {
      const res = await terminalsApi.listAudit(view, planHostId || activeHost?.id, 50);
      setAudit(res.items);
    } catch {
      // silent — audit is auxiliary
    } finally {
      setAuditLoading(false);
    }
  }, [view, planHostId, activeHost?.id]);

  useEffect(() => {
    if (tab === 'audit') {
      void loadAudit();
    }
  }, [tab, loadAudit]);

  // ---- snippets CRUD ----
  const loadSnippets = useCallback(async () => {
    setSnippetsLoading(true);
    try {
      const res = await terminalsApi.listSnippets(view);
      setSnippets(res.items);
    } catch {
      // silent — snippets reload on tab switch
    } finally {
      setSnippetsLoading(false);
    }
  }, [view]);

  useEffect(() => {
    if (tab === 'snippets') {
      void loadSnippets();
    }
  }, [tab, loadSnippets]);

  const openNewSnippetForm = () => {
    setSnippetForm({ id: null, title: '', command: '', description: '' });
    setError(null);
  };

  const openEditSnippetForm = (snippet: TerminalSnippet) => {
    setSnippetForm({
      id: snippet.id,
      title: snippet.title,
      command: snippet.command,
      description: snippet.description,
    });
    setError(null);
  };

  const handleSaveSnippet = async () => {
    if (!snippetForm) return;
    const title = snippetForm.title.trim();
    const command = snippetForm.command.trim();
    if (!title || !command) {
      setError('片段标题和命令不能为空');
      return;
    }
    setSnippetSaving(true);
    setError(null);
    try {
      const payload = { title, command, description: snippetForm.description.trim() };
      if (snippetForm.id) {
        await terminalsApi.updateSnippet(view, snippetForm.id, payload);
      } else {
        await terminalsApi.createSnippet(view, payload);
      }
      setSnippetForm(null);
      await loadSnippets();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存片段失败');
    } finally {
      setSnippetSaving(false);
    }
  };

  const handleDeleteSnippet = async (snippet: TerminalSnippet) => {
    if (!window.confirm(`确定删除片段「${snippet.title}」？`)) return;
    try {
      await terminalsApi.removeSnippet(view, snippet.id);
      if (snippetForm?.id === snippet.id) {
        setSnippetForm(null);
      }
      await loadSnippets();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除片段失败');
    }
  };

  const handleSendSnippetToTerminal = (snippet: TerminalSnippet) => {
    if (hasActiveTerminal) {
      onSendCommandToTerminal(snippet.command);
    } else {
      setQuickCommand(snippet.command);
      setTab('agent');
    }
  };

  const handleExportAuditCsv = async () => {
    setAuditExporting(true);
    setError(null);
    try {
      await exportTerminalAuditCsv(view, planHostId || activeHost?.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '导出失败');
    } finally {
      setAuditExporting(false);
    }
  };

  const handleCreatePlan = async () => {
    const targetHost = hosts.find((h) => h.id === planHostId);
    if (!targetHost) {
      setError('请选择目标主机');
      return;
    }
    const text = goal.trim();
    if (text.length < 2) {
      setError('请描述你的运维目标（例如：检查服务器磁盘和内存使用情况）');
      return;
    }
    setPhase('planning');
    setError(null);
    setRunResult(null);
    try {
      const res = await terminalsApi.createPlan(view, targetHost.id, text);
      setPlan(res);
      setPhase('ready');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '生成计划失败');
      setPhase('idle');
    }
  };

  const handleRunPlan = async (confirm = false) => {
    if (!plan || phase === 'planning' || phase === 'running') return;
    setPhase('running');
    setError(null);
    try {
      const res = await terminalsApi.runPlan(view, plan.id, confirm);
      setRunResult(res);
      if (res.status === 'completed') {
        setPhase('done');
      } else if (res.stopped_reason.includes('确认后继续')) {
        setPhase('confirming');
      } else {
        setPhase('failed');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '执行计划失败');
      setPhase('failed');
    }
  };

  const handleExplain = async () => {
    const command = explainInput.trim();
    if (!command) {
      setError('请输入要解释的命令');
      return;
    }
    setExplaining(true);
    setError(null);
    try {
      const res = await terminalsApi.explain(view, command);
      setExplainResult(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '解释命令失败');
    } finally {
      setExplaining(false);
    }
  };

  // Quick command: prefer live terminal channel, fall back to REST safety channel.
  const sendQuickCommand = async (options: { confirm?: boolean; viaTerminal?: boolean } = {}) => {
    const command = quickCommand.trim();
    if (!command) return;
    const targetHost = hosts.find((h) => h.id === planHostId) ?? activeHost;
    if (!targetHost) {
      setError('请先注册并选择主机');
      return;
    }
    if (options.viaTerminal ?? hasActiveTerminal) {
      onSendCommandToTerminal(command);
      setQuickCommand('');
      setQuickResult(null);
      return;
    }
    setQuickRunning(true);
    setError(null);
    try {
      const res = await terminalsApi.runCommand(view, targetHost.id, {
        command,
        confirm: options.confirm ?? false,
      });
      setQuickResult(res);
      setQuickConfirm(res.executed ? null : command);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '执行命令失败');
    } finally {
      setQuickRunning(false);
    }
  };

  const stepState = (index: number): 'done' | 'current' | 'pending' | 'blocked' => {
    if (!plan) return 'pending';
    if (index < plan.executed_index) return 'done';
    if (index === plan.executed_index) {
      return phase === 'done' ? 'done' : phase === 'failed' || phase === 'confirming' ? 'blocked' : 'current';
    }
    return 'pending';
  };

  const stepIcon = (state: 'done' | 'current' | 'pending' | 'blocked') => {
    switch (state) {
      case 'done':
        return <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />;
      case 'blocked':
        return <ShieldAlert className="h-3.5 w-3.5 text-rose-500" />;
      case 'current':
        return <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />;
      default:
        return <CircleSlash className="h-3.5 w-3.5 text-slate-300 dark:text-zinc-600" />;
    }
  };

  const inputClass =
    'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-indigo-500';

  return (
    <aside
      data-testid="terminal-ai-panel"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b] xl:w-80"
    >
      <div className="border-b border-slate-200 p-3 dark:border-zinc-800">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-4 w-4 text-indigo-500" />
            <span className="text-sm font-semibold text-slate-900 dark:text-zinc-50">AI 助手</span>
          </div>
          <select
            value={planHostId}
            onChange={(e) => setPlanHostId(e.target.value)}
            className="max-w-36 rounded-lg border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-slate-600 outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
            data-testid="terminal-ai-host-select"
          >
            <option value="">选择主机</option>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
        </div>
        <div className="mt-2.5 flex gap-1">
          {(
            [
              { key: 'agent', label: 'AI Agent', icon: Bot },
              { key: 'explain', label: '命令解释', icon: TerminalIcon },
              { key: 'snippets', label: '片段', icon: BookMarked },
              { key: 'audit', label: '审计', icon: History },
            ] as { key: PanelTab; label: string; icon: React.FC<{ className?: string }> }[]
          ).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium transition-colors ${
                tab === key
                  ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700'
              }`}
            >
              <Icon className="h-3 w-3" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="mx-3 mt-3 rounded-lg border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === 'agent' && (
          <div className="space-y-3" data-testid="terminal-agent-panel">
            <div>
              <label className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                运维目标（自然语言）
              </label>
              <div className="mt-1.5 flex gap-1.5">
                <textarea
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  rows={2}
                  placeholder="例如：检查服务器磁盘和内存使用情况"
                  className={`${inputClass} resize-none`}
                  data-testid="terminal-agent-goal"
                />
                <button
                  type="button"
                  onClick={() => toggleVoice('goal')}
                  disabled={!voiceSupported}
                  title={voiceSupported ? '语音输入目标' : '浏览器不支持语音识别'}
                  className={`shrink-0 rounded-lg border px-2 ${
                    listening
                      ? 'border-rose-300 bg-rose-50 text-rose-600 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300'
                      : 'border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800'
                  }`}
                >
                  {listening ? <MicOff className="h-4 w-4 animate-pulse" /> : <Mic className="h-4 w-4" />}
                </button>
              </div>
              <button
                type="button"
                onClick={() => void handleCreatePlan()}
                disabled={phase === 'planning'}
                data-testid="terminal-agent-plan"
                className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                {phase === 'planning' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Bot className="h-3.5 w-3.5" />
                )}
                <span>生成执行计划</span>
              </button>
            </div>

            {plan && (
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800">
                <div className="flex items-center justify-between border-b border-slate-200 px-2.5 py-2 dark:border-zinc-800">
                  <span className="text-[11px] font-semibold text-slate-700 dark:text-zinc-200">
                    计划 · {plan.steps.length} 步
                  </span>
                  <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                    {plan.is_fallback ? '本地规则引擎' : plan.model}
                  </span>
                </div>
                <ol className="divide-y divide-slate-100 dark:divide-zinc-800/70">
                  {plan.steps.map((step, idx) => {
                    const state = stepState(idx);
                    return (
                      <li key={`${idx}-${step.command}`} className="flex items-start gap-2 px-2.5 py-2">
                        <span className="mt-0.5">{stepIcon(state)}</span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-mono text-[11px] text-slate-800 dark:text-zinc-200">
                            {idx + 1}. {step.command}
                          </p>
                          {step.explanation && (
                            <p className="mt-0.5 line-clamp-2 text-[10px] text-slate-400 dark:text-zinc-500">
                              {step.explanation}
                            </p>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
                <div className="flex items-center gap-2 border-t border-slate-200 p-2 dark:border-zinc-800">
                  {(phase === 'ready' || phase === 'done' || phase === 'failed') && (
                    <button
                      type="button"
                      onClick={() => void handleRunPlan(false)}
                      data-testid="terminal-agent-run"
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-2 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-60 dark:bg-emerald-500 dark:hover:bg-emerald-400"
                    >
                      <Play className="h-3 w-3" />
                      <span>执行计划</span>
                    </button>
                  )}
                  {phase === 'confirming' && (
                    <button
                      type="button"
                      onClick={() => void handleRunPlan(true)}
                      data-testid="terminal-agent-confirm"
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-2 py-1.5 text-[11px] font-medium text-white hover:bg-amber-500 dark:bg-amber-500"
                    >
                      <ShieldAlert className="h-3 w-3" />
                      <span>确认继续执行</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {runResult && (
              <div
                data-testid="terminal-agent-run-result"
                className={`rounded-xl border p-2.5 text-[11px] ${
                  runResult.status === 'completed'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                    : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300'
                }`}
              >
                <p className="font-medium">
                  {runResult.status === 'completed'
                    ? `计划完成：已执行 ${runResult.executed_index + 1} 步`
                    : runResult.stopped_reason || `状态：${runResult.status}`}
                </p>
                {runResult.commands.length > 0 && (
                  <details className="mt-1.5">
                    <summary className="cursor-pointer select-none text-[10px] opacity-80">
                      查看各步骤输出（{runResult.commands.length} 步）
                    </summary>
                    <div className="mt-1.5 space-y-1.5">
                      {runResult.commands.map((cmd, idx) => (
                        <div key={idx} className="rounded bg-white/60 p-1.5 dark:bg-black/20">
                          <p className="font-mono text-[10px] opacity-80">
                            exit={cmd.exit_code ?? 'n/a'} · {cmd.risk_level}
                          </p>
                          <pre className="mt-0.5 max-h-28 overflow-auto whitespace-pre-wrap font-mono text-[10px] leading-relaxed opacity-90">
                            {cmd.stdout || cmd.stderr || '(无输出)'}
                          </pre>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            )}

            <div className="rounded-xl border border-slate-200 p-2.5 dark:border-zinc-800">
              <label className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                快捷命令{hasActiveTerminal ? '（发送到当前终端）' : '（REST 安全通道）'}
              </label>
              <div className="mt-1.5 flex gap-1.5">
                <input
                  value={quickCommand}
                  onChange={(e) => setQuickCommand(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void sendQuickCommand();
                  }}
                  placeholder="uptime"
                  className={`${inputClass} font-mono`}
                  data-testid="terminal-quick-command"
                />
                <button
                  type="button"
                  onClick={() => toggleVoice('command')}
                  disabled={!voiceSupported}
                  title={voiceSupported ? '语音输入命令（说「执行 xxx」）' : '浏览器不支持语音识别'}
                  className={`shrink-0 rounded-lg border px-2 ${
                    listening
                      ? 'border-rose-300 bg-rose-50 text-rose-600 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300'
                      : 'border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800'
                  }`}
                >
                  {listening ? <MicOff className="h-4 w-4 animate-pulse" /> : <Mic className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => void sendQuickCommand()}
                  disabled={quickRunning || !quickCommand.trim()}
                  className="shrink-0 rounded-lg bg-slate-900 px-2.5 text-white hover:bg-slate-700 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
                >
                  {quickRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                </button>
              </div>
              {quickConfirm && (
                <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                  <p>该命令影响较大，需要确认后才会真正执行。</p>
                  <div className="mt-1.5 flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => void sendQuickCommand({ confirm: true })}
                      className="rounded-md bg-amber-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-amber-500"
                    >
                      确认执行
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickConfirm(null);
                        setQuickResult(null);
                      }}
                      className="rounded-md border border-amber-300 px-2 py-1 text-[10px] hover:bg-amber-100 dark:border-amber-500/40"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}
              {quickResult && quickResult.executed && (
                <div className="mt-2 rounded-lg border border-slate-200 p-1.5 dark:border-zinc-700">
                  <p className="font-mono text-[10px] text-slate-400 dark:text-zinc-500">
                    exit={quickResult.exit_code ?? 'n/a'}
                  </p>
                  <pre className="mt-0.5 max-h-32 overflow-auto whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-slate-700 dark:text-zinc-300">
                    {quickResult.stdout || quickResult.stderr || '(无输出)'}
                  </pre>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'explain' && (
          <div className="space-y-3" data-testid="terminal-explain-panel">
            <div>
              <label className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                输入命令，AI 解释作用与风险
              </label>
              <div className="mt-1.5 flex gap-1.5">
                <input
                  value={explainInput}
                  onChange={(e) => setExplainInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleExplain();
                  }}
                  placeholder="rm -rf /tmp/build"
                  className={`${inputClass} font-mono`}
                  data-testid="terminal-explain-input"
                />
                <button
                  type="button"
                  onClick={() => void handleExplain()}
                  disabled={explaining}
                  className="shrink-0 rounded-lg bg-indigo-600 px-2.5 text-white hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500"
                >
                  {explaining ? <Loader2 className="h-4 w-4 animate-spin" /> : <TerminalIcon className="h-4 w-4" />}
                </button>
              </div>
            </div>
            {explainResult && (
              <div className="rounded-xl border border-slate-200 p-2.5 dark:border-zinc-800">
                <div className="flex items-center justify-between">
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${riskBadge(explainResult.risk_level).cls}`}
                  >
                    {riskBadge(explainResult.risk_level).text}
                  </span>
                  <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                    {explainResult.is_fallback ? '本地词典' : explainResult.model}
                  </span>
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-slate-700 dark:text-zinc-300">
                  {explainResult.explanation}
                </p>
                {explainResult.risk_reason && (
                  <p className="mt-1.5 rounded bg-amber-50 p-1.5 text-[10px] leading-relaxed text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
                    风险提示：{explainResult.risk_reason}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'snippets' && (
          <div className="space-y-2" data-testid="terminal-snippets-panel">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                命令片段库（{snippets.length}）
              </span>
              {snippetForm === null && (
                <button
                  type="button"
                  onClick={openNewSnippetForm}
                  data-testid="terminal-snippet-new"
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                >
                  <Plus className="h-3 w-3" />
                  <span>新建</span>
                </button>
              )}
            </div>

            {snippetForm && (
              <div
                className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-2.5 dark:border-indigo-500/30 dark:bg-indigo-500/5"
                data-testid="terminal-snippet-form"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-700 dark:text-zinc-200">
                    {snippetForm.id ? '编辑片段' : '新建片段'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSnippetForm(null)}
                    className="rounded p-0.5 text-slate-400 hover:text-slate-600 dark:text-zinc-500 dark:hover:text-zinc-300"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <input
                  value={snippetForm.title}
                  onChange={(e) => setSnippetForm({ ...snippetForm, title: e.target.value })}
                  placeholder="标题（例如：查磁盘占用）"
                  className={`${inputClass} mt-1.5`}
                  data-testid="terminal-snippet-title"
                />
                <textarea
                  value={snippetForm.command}
                  onChange={(e) => setSnippetForm({ ...snippetForm, command: e.target.value })}
                  rows={3}
                  placeholder="df -h"
                  className={`${inputClass} mt-1.5 resize-none font-mono`}
                  data-testid="terminal-snippet-command"
                />
                <input
                  value={snippetForm.description}
                  onChange={(e) => setSnippetForm({ ...snippetForm, description: e.target.value })}
                  placeholder="备注（可选）"
                  className={`${inputClass} mt-1.5`}
                />
                <div className="mt-2 flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleSaveSnippet()}
                    disabled={snippetSaving}
                    data-testid="terminal-snippet-save"
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-indigo-600 px-2 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500"
                  >
                    {snippetSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : <BookMarked className="h-3 w-3" />}
                    <span>保存</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSnippetForm(null)}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}

            {snippetsLoading && snippets.length === 0 && (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400 dark:text-zinc-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>加载片段...</span>
              </div>
            )}
            {!snippetsLoading && snippets.length === 0 && snippetForm === null && (
              <p className="py-6 text-center text-xs text-slate-400 dark:text-zinc-500">
                暂无命令片段，点击「新建」保存常用命令
              </p>
            )}
            {snippets.map((snippet) => (
              <div
                key={snippet.id}
                className="rounded-lg border border-slate-200 p-2 dark:border-zinc-800"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] font-medium text-slate-700 dark:text-zinc-200">
                    {snippet.title}
                  </span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => handleSendSnippetToTerminal(snippet)}
                      title={hasActiveTerminal ? '发送到当前终端' : '填入快捷命令（无活动终端）'}
                      className="rounded p-1 text-indigo-500 hover:bg-indigo-50 dark:hover:bg-indigo-500/10"
                    >
                      <Send className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditSnippetForm(snippet)}
                      title="编辑"
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSnippet(snippet)}
                      title="删除"
                      className="rounded p-1 text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="mt-1 font-mono text-[11px] break-all text-slate-800 dark:text-zinc-200">
                  {snippet.command}
                </p>
                {snippet.description && (
                  <p className="mt-0.5 line-clamp-2 text-[10px] text-slate-400 dark:text-zinc-500">
                    {snippet.description}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}

        {tab === 'audit' && (
          <div className="space-y-2" data-testid="terminal-audit-panel">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                命令审计（{audit.length}）
              </span>
              <button
                type="button"
                onClick={() => void handleExportAuditCsv()}
                disabled={auditExporting}
                title="导出 CSV（含 Excel BOM）"
                data-testid="terminal-audit-export"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[10px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                {auditExporting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                <span>导出 CSV</span>
              </button>
            </div>
            {auditLoading && audit.length === 0 && (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400 dark:text-zinc-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>加载审计日志...</span>
              </div>
            )}
            {!auditLoading && audit.length === 0 && (
              <p className="py-6 text-center text-xs text-slate-400 dark:text-zinc-500">
                暂无命令记录
              </p>
            )}
            {audit.map((item) => (
              <div
                key={item.id}
                className="rounded-lg border border-slate-200 p-2 dark:border-zinc-800"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                      {sourceLabel(item.source)}
                    </span>
                    <span
                      className={`rounded px-1 py-0.5 text-[10px] font-medium ${riskBadge(item.risk_level).cls}`}
                    >
                      {riskBadge(item.risk_level).text}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                    {formatRelativeTime(item.created_at)}
                  </span>
                </div>
                <p className="mt-1 truncate font-mono text-[11px] text-slate-800 dark:text-zinc-200">
                  {item.command}
                </p>
                <p className="mt-0.5 text-[10px] text-slate-400 dark:text-zinc-500">
                  {item.result_action}
                  {typeof item.exit_code === 'number' ? ` · exit=${item.exit_code}` : ''}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
};
