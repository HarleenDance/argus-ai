import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  Bot,
  Database,
  FileSearch,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  Paperclip,
  Send,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { useView } from '../contexts/ViewContext';
import InstructionPicker from '../components/chat/InstructionPicker';
import { agentsApi, ApiError, chatApi } from '../lib/api';
import { formatRelativeTime } from '../lib/utils';
import type {
  AgentItem,
  ChatMessageAttachment,
  ChatSendAttachment,
  ChatSessionDetail,
  ChatSessionSummary,
} from '../types';

const CONTEXT_META: Record<string, { label: string; className: string; icon: React.FC<{ className?: string }> }> = {
  review: {
    label: '审查报告上下文',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
    icon: FileSearch,
  },
  issue: {
    label: '问题上下文',
    className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
    icon: AlertCircle,
  },
  general: {
    label: '通用对话',
    className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
    icon: MessageSquare,
  },
};

const MAX_ATTACHMENTS = 4;
const MAX_TEXT_CHARS = 20000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const TEXT_FILE_EXTENSIONS = [
  '.md', '.txt', '.py', '.js', '.ts', '.tsx', '.jsx', '.json', '.csv', '.yaml', '.yml',
  '.xml', '.html', '.css', '.sql', '.sh', '.ini', '.toml', '.log', '.java', '.go', '.rs', '.c', '.cpp',
];

const isImageFile = (file: File): boolean => file.type.startsWith('image/');
const isTextFile = (file: File): boolean => {
  if (file.type.startsWith('text/')) return true;
  const lower = file.name.toLowerCase();
  return TEXT_FILE_EXTENSIONS.some((ext) => lower.endsWith(ext));
};

const SOURCE_LABEL: Record<string, string> = {
  preset: '预置',
  custom: '自定义',
  market: '市场',
};

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, unknown>;
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as new () => SpeechRecognitionLike) : null;
}

function readFileAs(file: File, mode: 'text' | 'dataurl'): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`读取文件「${file.name}」失败`));
    if (mode === 'text') {
      reader.readAsText(file);
    } else {
      reader.readAsDataURL(file);
    }
  });
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}

export const ChatPage: React.FC = () => {
  const { view } = useView();
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [session, setSession] = useState<ChatSessionDetail | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // v0.26.0 @codebase 全库检索开关（localStorage 持久化，缺省关）
  const [codebaseOn, setCodebaseOn] = useState(() => localStorage.getItem('argus-codebase-chat') === 'on');

  const handleToggleCodebase = () => {
    setCodebaseOn((prev) => {
      const next = !prev;
      localStorage.setItem('argus-codebase-chat', next ? 'on' : 'off');
      return next;
    });
  };

  // Agent platform state
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [selectedAgentKey, setSelectedAgentKey] = useState('');
  const [agentDialogOpen, setAgentDialogOpen] = useState(false);
  const [managedAgents, setManagedAgents] = useState<AgentItem[]>([]);
  const [agentForm, setAgentForm] = useState({ name: '', icon: '🤖', description: '', system_prompt: '' });
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [togglingAgentId, setTogglingAgentId] = useState<string | null>(null);

  // Multimodal attachments + voice input
  const [pendingAttachments, setPendingAttachments] = useState<ChatSendAttachment[]>([]);
  const [listening, setListening] = useState(false);

  const threadBottomRef = useRef<HTMLDivElement | null>(null);
  const autoBindHandledRef = useRef(false);
  const agentParamHandledRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const speechSupported = useMemo(() => getSpeechRecognitionCtor() !== null, []);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const res = await chatApi.listSessions(view);
      setSessions(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载会话列表失败');
    } finally {
      setSessionsLoading(false);
    }
  }, [view]);

  const loadSession = useCallback(
    async (id: string) => {
      setThreadLoading(true);
      setError(null);
      try {
        const res = await chatApi.getSession(view, id);
        setSession(res);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '加载会话失败');
        setSession(null);
      } finally {
        setThreadLoading(false);
      }
    },
    [view],
  );

  const loadAgents = useCallback(async (includeDisabled = false) => {
    try {
      const res = await agentsApi.list(view, includeDisabled);
      return res.items;
    } catch {
      // Agent list failures should not block chatting.
      return null;
    }
  }, [view]);

  useEffect(() => {
    setAgentsLoading(true);
    void (async () => {
      const items = await loadAgents(false);
      if (items) setAgents(items);
      setAgentsLoading(false);
    })();
  }, [loadAgents]);

  const loadManagedAgents = useCallback(async () => {
    const items = await loadAgents(true);
    if (items) setManagedAgents(items);
  }, [loadAgents]);

  // Pre-select an agent when arriving from the marketplace (?agent=<key>).
  useEffect(() => {
    if (agentParamHandledRef.current) return;
    const agentKey = searchParams.get('agent');
    if (!agentKey) return;
    agentParamHandledRef.current = true;
    setSelectedAgentKey(agentKey);
    const next = new URLSearchParams(searchParams);
    next.delete('agent');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // Auto-create a context-bound session from /chat?context=review&reviewId=xxx
  useEffect(() => {
    if (autoBindHandledRef.current) return;
    if (sessionId) return;
    const context = searchParams.get('context');
    const reviewId = searchParams.get('reviewId');
    const issueId = searchParams.get('issueId');
    if (context !== 'review' && context !== 'issue') return;
    if (context === 'review' && !reviewId) return;
    if (context === 'issue' && !issueId) return;

    autoBindHandledRef.current = true;
    void (async () => {
      try {
        const created = await chatApi.createSession(view, {
          context_type: context,
          review_id: context === 'review' ? reviewId ?? undefined : undefined,
          issue_id: context === 'issue' ? issueId ?? undefined : undefined,
        });
        setSearchParams({}, { replace: true });
        navigate(`/chat/${created.id}`, { replace: true });
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '创建上下文会话失败');
      }
    })();
  }, [sessionId, searchParams, setSearchParams, navigate, view]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (sessionId) {
      void loadSession(sessionId);
    } else {
      setSession(null);
    }
  }, [sessionId, loadSession]);

  useEffect(() => {
    threadBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session?.messages.length, sending]);

  // Drop the selection if the chosen agent disappears (uninstalled/disabled).
  useEffect(() => {
    if (selectedAgentKey && !agentsLoading && !agents.some((a) => a.key === selectedAgentKey)) {
      setSelectedAgentKey('');
    }
  }, [agents, agentsLoading, selectedAgentKey]);

  const agentNameByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agents) map.set(a.key, `${a.icon} ${a.name}`);
    return map;
  }, [agents]);

  const selectedAgent = agents.find((a) => a.key === selectedAgentKey) ?? null;

  const handleCreateSession = async () => {
    try {
      const created = await chatApi.createSession(view, { context_type: 'general' });
      await loadSessions();
      navigate(`/chat/${created.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '新建会话失败');
    }
  };

  const handleDeleteSession = async (id: string) => {
    if (!window.confirm('确认删除该会话及全部消息？')) return;
    try {
      await chatApi.deleteSession(view, id);
      if (sessionId === id) {
        navigate('/chat');
      }
      await loadSessions();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除会话失败');
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    if (pendingAttachments.length + list.length > MAX_ATTACHMENTS) {
      setError(`最多携带 ${MAX_ATTACHMENTS} 个附件`);
      return;
    }
    const next: ChatSendAttachment[] = [];
    for (const file of list) {
      if (isImageFile(file)) {
        if (file.size > MAX_IMAGE_BYTES) {
          setError(`图片「${file.name}」超过 4MB 上限`);
          continue;
        }
        try {
          const dataUrl = await readFileAs(file, 'dataurl');
          next.push({
            filename: file.name,
            mime_type: file.type,
            size: file.size,
            data_base64: dataUrl.split(',')[1] ?? '',
          });
        } catch (err) {
          setError(err instanceof Error ? err.message : '读取图片失败');
        }
      } else if (isTextFile(file)) {
        try {
          const text = await readFileAs(file, 'text');
          if (text.length > MAX_TEXT_CHARS) {
            setError(`文件「${file.name}」文本超过 ${MAX_TEXT_CHARS} 字符，已截断`);
          }
          next.push({
            filename: file.name,
            mime_type: file.type || 'text/plain',
            size: file.size,
            text: text.slice(0, MAX_TEXT_CHARS),
          });
        } catch (err) {
          setError(err instanceof Error ? err.message : '读取文件失败');
        }
      } else {
        setError(`暂不支持「${file.name}」：请上传图片或文本类文件`);
      }
    }
    if (next.length > 0) {
      setPendingAttachments((prev) => [...prev, ...next].slice(0, MAX_ATTACHMENTS));
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const removeAttachment = (index: number) => {
    setPendingAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const toggleVoice = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError('当前浏览器不支持语音识别，推荐使用 Chrome / Edge');
      return;
    }
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const recognition = new Ctor();
    recognition.lang = 'zh-CN';
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i += 1) {
        transcript += event.results[i][0].transcript;
      }
      transcript = transcript.trim();
      if (transcript) {
        setInput((prev) => (prev ? `${prev}${prev.endsWith(' ') ? '' : ' '}${transcript}` : transcript));
      }
    };
    recognition.onerror = (event) => {
      setError(`语音识别失败：${event.error}`);
      setListening(false);
    };
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      setListening(false);
    }
  };

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const handleSend = async () => {
    const content = input.trim();
    if (!content || !session || sending) return;
    const attachments = pendingAttachments;
    setSending(true);
    setError(null);
    setInput('');
    setPendingAttachments([]);
    try {
      const res = await chatApi.sendMessage(
        view,
        session.id,
        content,
        undefined,
        false,
        undefined,
        selectedAgentKey || undefined,
        attachments.length > 0 ? attachments : undefined,
        codebaseOn,
      );
      setSession((prev) =>
        prev
          ? {
              ...prev,
              messages: [...prev.messages, res.user_message, res.assistant_message],
              title: res.session_title,
            }
          : prev,
      );
      void loadSessions();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '发送消息失败');
      setInput(content);
      setPendingAttachments(attachments);
    } finally {
      setSending(false);
    }
  };

  const handleCreateAgent = async () => {
    if (!agentForm.name.trim() || !agentForm.system_prompt.trim()) return;
    setCreatingAgent(true);
    try {
      await agentsApi.create(view, {
        name: agentForm.name.trim(),
        description: agentForm.description.trim() || undefined,
        icon: agentForm.icon.trim() || '🤖',
        system_prompt: agentForm.system_prompt.trim(),
        tools: ['sandbox_run'],
      });
      setAgentForm({ name: '', icon: '🤖', description: '', system_prompt: '' });
      setError(null);
      const [enabled] = await Promise.all([loadAgents(false), loadManagedAgents()]);
      if (enabled) setAgents(enabled);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建智能体失败');
    } finally {
      setCreatingAgent(false);
    }
  };

  const handleToggleAgent = async (agent: AgentItem) => {
    if (!agent.profile_id) return;
    setTogglingAgentId(agent.profile_id);
    try {
      await agentsApi.toggle(view, agent.profile_id, !agent.is_enabled);
      const [enabled] = await Promise.all([loadAgents(false), loadManagedAgents()]);
      if (enabled) setAgents(enabled);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '切换智能体状态失败');
    } finally {
      setTogglingAgentId(null);
    }
  };

  const handleDeleteAgent = async (agent: AgentItem) => {
    if (!agent.profile_id) return;
    if (!window.confirm(`确认删除智能体「${agent.name}」？`)) return;
    try {
      await agentsApi.remove(view, agent.profile_id);
      const [enabled] = await Promise.all([loadAgents(false), loadManagedAgents()]);
      if (enabled) setAgents(enabled);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除智能体失败');
    }
  };

  const openAgentDialog = async () => {
    setAgentDialogOpen(true);
    await loadManagedAgents();
  };

  const contextMeta = session ? CONTEXT_META[session.context_type] ?? CONTEXT_META.general : null;
  const ContextIcon = contextMeta?.icon ?? MessageSquare;

  const renderAttachmentChips = (attachments: ChatMessageAttachment[] | null | undefined) => {
    if (!attachments || attachments.length === 0) return null;
    return (
      <div className="mt-1.5 flex flex-wrap gap-1">
        {attachments.map((att) => (
          <span
            key={att.filename}
            className="inline-flex max-w-full items-center gap-1 rounded bg-white/20 px-1.5 py-0.5 text-[10px]"
          >
            <Paperclip className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">
              {att.filename} · {formatFileSize(att.size)}
            </span>
          </span>
        ))}
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            智能对话
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            与 AI 助手讨论审查结论、修复方案，或追问需求、测试与部署问题
          </p>
        </div>
        <button
          type="button"
          data-testid="chat-new-session-btn"
          onClick={() => void handleCreateSession()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          <span>新对话</span>
        </button>
      </div>

      {error && (
        <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[280px_1fr]">
        {/* Session list */}
        <aside
          data-testid="chat-session-list"
          className="hidden min-h-0 flex-col overflow-y-auto rounded-xl border border-slate-200 bg-white lg:flex dark:border-zinc-800 dark:bg-[#18181b]"
        >
          <div className="sticky top-0 border-b border-slate-200 px-4 py-3 text-xs font-semibold text-slate-900 dark:border-zinc-800 dark:text-zinc-50">
            会话列表（{sessions.length}）
          </div>
          <div className="flex-1 space-y-1 p-2">
            {sessionsLoading ? (
              <div className="flex items-center justify-center py-8 text-xs text-slate-400">
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                加载中...
              </div>
            ) : sessions.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
                暂无会话，点击「新对话」开始
              </div>
            ) : (
              sessions.map((item) => (
                <div
                  key={item.id}
                  className={[
                    'group flex cursor-pointer items-start gap-2 rounded-lg px-3 py-2.5 transition-colors',
                    item.id === sessionId
                      ? 'bg-slate-100 dark:bg-zinc-800/80'
                      : 'hover:bg-slate-50 dark:hover:bg-zinc-800/40',
                  ].join(' ')}
                  onClick={() => navigate(`/chat/${item.id}`)}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-slate-800 dark:text-zinc-200">
                      {item.title}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-slate-400 dark:text-zinc-500">
                      {item.message_count > 0
                        ? `${item.message_count} 条消息 · ${formatRelativeTime(item.last_message_at ?? item.updated_at)}`
                        : '空会话'}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="删除会话"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDeleteSession(item.id);
                    }}
                    className="rounded p-1 text-slate-300 opacity-0 transition-opacity hover:text-rose-500 group-hover:opacity-100 dark:text-zinc-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </aside>

        {/* Thread */}
        <section
          data-testid="chat-thread"
          className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]"
        >
          {session ? (
            <>
              <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3 dark:border-zinc-800">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-50">
                    {session.title}
                  </div>
                  <span
                    className={`mt-1 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] ${contextMeta?.className}`}
                  >
                    <ContextIcon className="h-3 w-3" />
                    {contextMeta?.label}
                  </span>
                </div>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
                {session.messages.length === 0 && (
                  <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-slate-400 dark:text-zinc-500">
                    <Wand2 className="h-5 w-5" />
                    <span>向 AI 助手提问，例如「帮我分析这个审查报告的关键问题」</span>
                  </div>
                )}
                {session.messages.map((message) => (
                  <div
                    key={message.id}
                    data-testid={`chat-message-${message.role}`}
                    className={[
                      'flex',
                      message.role === 'user' ? 'justify-end' : 'justify-start',
                    ].join(' ')}
                  >
                    <div
                      className={[
                        'max-w-[85%] rounded-2xl px-4 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words',
                        message.role === 'user'
                          ? 'rounded-br-md bg-indigo-600 text-white'
                          : 'rounded-bl-md bg-slate-100 text-slate-800 dark:bg-zinc-800 dark:text-zinc-200',
                      ].join(' ')}
                    >
                      {message.content}
                      {message.role === 'user' && renderAttachmentChips(message.attachments)}
                      {message.role === 'user' && message.agent_key && (
                        <div className="mt-1">
                          <span className="rounded bg-white/20 px-1.5 py-0.5 text-[10px]">
                            {agentNameByKey.get(message.agent_key) ?? `Agent ${message.agent_key.slice(0, 8)}`}
                          </span>
                        </div>
                      )}
                      {message.role === 'assistant' && (
                        <div className="mt-1.5 flex items-center gap-2 text-[10px] opacity-60">
                          <span className="font-mono">{message.model_used || 'unknown-model'}</span>
                          {message.is_fallback && (
                            <span className="rounded bg-amber-500/15 px-1 py-0.5 text-amber-600 dark:text-amber-400">
                              降级回复
                            </span>
                          )}
                          {message.latency_ms ? <span>{message.latency_ms} ms</span> : null}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
                {sending && (
                  <div className="flex justify-start">
                    <div className="flex items-center gap-2 rounded-2xl rounded-bl-md bg-slate-100 px-4 py-2.5 text-xs text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {selectedAgent ? `${selectedAgent.name} 正在思考...` : 'AI 正在思考...'}
                    </div>
                  </div>
                )}
                <div ref={threadBottomRef} />
              </div>

              {/* Composer */}
              <div className="border-t border-slate-200 p-4 dark:border-zinc-800">
                {/* Pending attachments */}
                {pendingAttachments.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5" data-testid="chat-attachment-chips">
                    {pendingAttachments.map((att, index) => (
                      <span
                        key={`${att.filename}-${index}`}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                      >
                        <Paperclip className="h-3 w-3 shrink-0" />
                        <span className="max-w-[160px] truncate">
                          {att.filename} · {formatFileSize(att.size)}
                          {att.data_base64 ? ' · 图片' : ''}
                        </span>
                        <button
                          type="button"
                          aria-label={`移除附件 ${att.filename}`}
                          onClick={() => removeAttachment(index)}
                          className="text-slate-400 transition-colors hover:text-rose-500 dark:text-zinc-500"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {/* Toolbar: agent selector + attach + voice */}
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-1.5">
                    <Bot className="h-3.5 w-3.5 text-slate-400 dark:text-zinc-500" />
                    <select
                      data-testid="chat-agent-select"
                      value={selectedAgentKey}
                      onChange={(e) => setSelectedAgentKey(e.target.value)}
                      className="max-w-[220px] rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      title="选择接管本轮对话的智能体（人设 + 工具集）"
                    >
                      <option value="">默认助手</option>
                      {agents.map((agent) => (
                        <option key={agent.key} value={agent.key}>
                          {agent.icon} {agent.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={() => void openAgentDialog()}
                    data-testid="chat-agent-manage-btn"
                    className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-600 transition-colors hover:border-indigo-300 hover:text-indigo-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-indigo-500/50"
                  >
                    智能体平台
                  </button>
                  <div className="flex items-center gap-1">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept="image/*,.md,.txt,.py,.js,.ts,.tsx,.jsx,.json,.csv,.yaml,.yml,.xml,.html,.css,.sql,.sh,.ini,.toml,.log,.java,.go,.rs,.c,.cpp,text/*"
                      className="hidden"
                      onChange={(e) => void handleFiles(e.target.files)}
                    />
                    <button
                      type="button"
                      data-testid="chat-codebase-toggle"
                      onClick={handleToggleCodebase}
                      title="@codebase 全库检索：发送时自动检索你的工作区文件注入上下文；在消息里写 @codebase 也可临时启用"
                      className={[
                        'inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors',
                        codebaseOn
                          ? 'border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-500/40 dark:bg-sky-500/10 dark:text-sky-400'
                          : 'border-slate-200 bg-white text-slate-500 hover:border-indigo-300 hover:text-indigo-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-indigo-500/50',
                      ].join(' ')}
                    >
                      <Database className="h-3.5 w-3.5" />
                      <span>@codebase</span>
                    </button>
                    <button
                      type="button"
                      data-testid="chat-attach-btn"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={pendingAttachments.length >= MAX_ATTACHMENTS}
                      title={`上传附件（图片/文本，最多 ${MAX_ATTACHMENTS} 个）：图片走多模态，文本作为上下文`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:border-indigo-300 hover:text-indigo-600 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-indigo-500/50"
                    >
                      <Paperclip className="h-4 w-4" />
                    </button>
                    <InstructionPicker
                      onInsert={(content) =>
                        setInput((prev) => (prev.trim() ? `${prev}\n${content}` : content))
                      }
                      buttonClassName="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:border-violet-300 hover:text-violet-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-violet-500/50"
                    />
                    <button
                      type="button"
                      data-testid="chat-voice-btn"
                      onClick={toggleVoice}
                      title={speechSupported ? '语音输入：点击开始识别，再次点击结束' : '当前浏览器不支持语音识别'}
                      className={[
                        'inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors',
                        listening
                          ? 'animate-pulse border-rose-300 bg-rose-50 text-rose-600 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-400'
                          : 'border-slate-200 bg-white text-slate-500 hover:border-indigo-300 hover:text-indigo-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-indigo-500/50',
                      ].join(' ')}
                    >
                      <Mic className="h-4 w-4" />
                    </button>
                  </div>
                  {selectedAgent && (
                    <span className="max-w-[280px] truncate text-[11px] text-slate-400 dark:text-zinc-500" title={selectedAgent.description}>
                      {selectedAgent.description}
                    </span>
                  )}
                </div>

                <div className="flex items-end gap-2">
                  <textarea
                    data-testid="chat-input"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend();
                      }
                    }}
                    rows={2}
                    maxLength={8000}
                    placeholder="输入消息，Enter 发送，Shift+Enter 换行"
                    className="flex-1 resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:placeholder:text-zinc-500"
                  />
                  <button
                    type="button"
                    data-testid="chat-send-btn"
                    onClick={() => void handleSend()}
                    disabled={!input.trim() || sending}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </>
          ) : threadLoading ? (
            <div className="flex flex-1 items-center justify-center text-xs text-slate-400">
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              加载会话...
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-xs text-slate-400 dark:text-zinc-500">
              <MessageSquare className="h-6 w-6" />
              <span>选择左侧会话，或点击「新对话」开始</span>
            </div>
          )}
        </section>
      </div>

      {/* Agent platform dialog */}
      {agentDialogOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
          <div
            data-testid="chat-agent-dialog"
            className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl dark:border-zinc-700 dark:bg-zinc-900"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-zinc-700">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-zinc-50">
                <Bot className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                智能体平台
              </h2>
              <button
                type="button"
                onClick={() => setAgentDialogOpen(false)}
                className="rounded-md p-1 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
              {/* Create custom agent */}
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-zinc-700 dark:bg-zinc-800/60">
                <h3 className="text-xs font-semibold text-slate-800 dark:text-zinc-200">创建自定义智能体</h3>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                  人设 + 工具集：创建后出现在对话下拉框，自带服务端 Python 沙盒工具
                </p>
                <div className="mt-3 grid grid-cols-[64px_1fr] gap-2">
                  <input
                    value={agentForm.icon}
                    onChange={(e) => setAgentForm((prev) => ({ ...prev, icon: e.target.value.slice(0, 4) }))}
                    maxLength={4}
                    placeholder="🤖"
                    data-testid="chat-agent-form-icon"
                    className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-center text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  />
                  <input
                    value={agentForm.name}
                    onChange={(e) => setAgentForm((prev) => ({ ...prev, name: e.target.value }))}
                    maxLength={64}
                    placeholder="智能体名称（如：SQL 优化专家）"
                    data-testid="chat-agent-form-name"
                    className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  />
                </div>
                <input
                  value={agentForm.description}
                  onChange={(e) => setAgentForm((prev) => ({ ...prev, description: e.target.value }))}
                  maxLength={255}
                  placeholder="一句话描述（可选）"
                  className="mt-2 w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                />
                <textarea
                  value={agentForm.system_prompt}
                  onChange={(e) => setAgentForm((prev) => ({ ...prev, system_prompt: e.target.value }))}
                  rows={3}
                  maxLength={4000}
                  placeholder="系统提示词：定义这个智能体的角色、风格与专业领域"
                  data-testid="chat-agent-form-prompt"
                  className="mt-2 w-full resize-none rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                />
                <button
                  type="button"
                  data-testid="chat-agent-form-submit"
                  onClick={() => void handleCreateAgent()}
                  disabled={creatingAgent || !agentForm.name.trim() || !agentForm.system_prompt.trim()}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {creatingAgent && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  创建智能体
                </button>
              </div>

              {/* Agent list */}
              <div>
                <h3 className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
                  全部智能体（{managedAgents.length}）
                </h3>
                <div className="mt-2 space-y-2">
                  {managedAgents.map((agent) => (
                    <div
                      key={agent.key}
                      data-testid={`chat-agent-row-${agent.key}`}
                      className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-900"
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-slate-100 text-base dark:bg-zinc-800">
                        {agent.icon}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-xs font-medium text-slate-900 dark:text-zinc-100">
                            {agent.name}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                            {SOURCE_LABEL[agent.source] ?? agent.source}
                          </span>
                          {agent.is_enabled ? null : (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                              已停用
                            </span>
                          )}
                          {agent.tools.length > 0 && (
                            <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                              工具：{agent.tools.join('、')}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-zinc-400" title={agent.description}>
                          {agent.description}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {agent.profile_id && (
                          <button
                            type="button"
                            disabled={togglingAgentId === agent.profile_id}
                            onClick={() => void handleToggleAgent(agent)}
                            className={[
                              'relative h-5 w-9 rounded-full transition-colors disabled:opacity-50',
                              agent.is_enabled ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-zinc-600',
                            ].join(' ')}
                            aria-label={agent.is_enabled ? '停用智能体' : '启用智能体'}
                            data-testid={`chat-agent-toggle-${agent.key}`}
                          >
                            <span
                              className={[
                                'absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all',
                                agent.is_enabled ? 'left-[18px]' : 'left-0.5',
                              ].join(' ')}
                            />
                          </button>
                        )}
                        {agent.profile_id && agent.source === 'custom' && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteAgent(agent)}
                            aria-label={`删除智能体 ${agent.name}`}
                            className="rounded-md border border-rose-200 p-1.5 text-rose-600 transition-colors hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/10"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-slate-400 dark:text-zinc-500">
                  预置智能体不可删除；市场安装的智能体请到插件市场卸载；停用后不再出现在对话下拉框。
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
