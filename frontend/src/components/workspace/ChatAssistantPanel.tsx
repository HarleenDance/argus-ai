import React, { useEffect, useMemo, useRef } from 'react';
import {
  AtSign,
  BookOpen,
  Bug,
  Check,
  Columns2,
  Eye,
  FileCode2,
  FileSearch,
  Loader2,
  MessageSquare,
  Paperclip,
  Server,
  Settings,
  Shapes,
  ShieldCheck,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { ToolCallCard, ToolResultCard } from './ToolCallCard';
import InstructionPicker from '../chat/InstructionPicker';
import { AgentSelectorMenu } from '../chat/AgentSelectorMenu';
import { AiAvatarBadge } from '../chat/AiAvatarBadge';
import { AiThinkingCard, type ThinkingStageItem } from '../chat/AiThinkingCard';
import { ApprovalModePicker } from '../chat/ApprovalModePicker';
import { ModernChatComposer } from '../chat/ModernChatComposer';
import { RichMarkdownView } from '../chat/RichMarkdownView';
import type { AgentApprovalMode } from '../../lib/agentApproval';
import { useAiIdentity } from '../../lib/aiIdentity';
import { normalizeToolPath, type PendingFileChange } from '../../lib/agentTools';
import { computeCodeChangeSummary } from '../../lib/codeChangeHighlight';
import type {
  AgentItem,
  ChatMessage,
  ChatSendAttachment,
  ChatSessionDetail,
  LLMProvider,
  TerminalHost,
  ViewMode,
  WorkspaceActionType,
  WorkspaceAnalyzeResult,
  WorkspaceAssistResult,
  WorkspaceFile,
  WorkspaceFileReviewResponse,
} from '../../types';

const ACTION_META: Record<
  Exclude<WorkspaceActionType, 'custom'>,
  { label: string; icon: React.FC<{ className?: string }>; hint: string }
> = {
  explain: { label: '解释', icon: BookOpen, hint: '解读选中代码或整个文件' },
  optimize: { label: '优化', icon: Wand2, hint: '给出性能与可读性改进版本并高亮变更' },
  fix: { label: '修复', icon: Bug, hint: '检出安全隐患与缺陷并高亮修复' },
  comment: { label: '注释', icon: MessageSquare, hint: '为符号生成文档注释' },
};

const ASSIST_THINKING_STAGES: ThinkingStageItem[] = [
  { key: 'read', label: '扫描当前文件与选区上下文', detail: '提取符号结构、缩进与代码边界' },
  { key: 'diagnose', label: '语义审查与改动方案推演', detail: '分析性能瓶颈、安全边界与最佳实践' },
  { key: 'codegen', label: '生成优化代码与变更 Diff', detail: '计算精确行级差异准备编辑器高亮' },
];

const ANALYZE_THINKING_STAGES: ThinkingStageItem[] = [
  { key: 'scan', label: '遍历工作区目录与核心模块', detail: '识别技术栈、依赖关系与入口文件' },
  { key: 'graph', label: '分析架构分层与风险热点', detail: '梳理关键数据流与潜在缺陷' },
  { key: 'report', label: '生成结构化项目分析报告', detail: '即将写入工作区并展开摘要' },
];

export interface ChatAssistantPanelProps {
  /** True when a local project folder is opened (real disk mode). */
  isLocalMode: boolean;
  view: ViewMode;
  activeModel: string | null;

  /** Live provider list from /api/llm-providers for the inline model dropdown. */
  providers: LLMProvider[];
  selectedProviderId: string | null;
  onSelectProvider: (provider: LLMProvider) => void;
  switchingProvider?: boolean;

  /** Sandbox approval policy (Reference Image 3) */
  approvalMode: AgentApprovalMode;
  onApprovalModeChange: (next: AgentApprovalMode) => void;

  /** Grouped agent selector & create-agent modal triggers (Reference Images 4-6) */
  agents: AgentItem[];
  selectedAgentKey: string;
  onSelectBuiltinAgent: (kind: 'chat' | 'agent') => void;
  onSelectCustomAgent: (agent: AgentItem) => void;
  onOpenCreateAgent: () => void;
  onDeleteCustomAgent?: (agent: AgentItem) => void;

  // Conversation state shared with the workspace page.
  chatSession: ChatSessionDetail | null;
  chatMessages: ChatMessage[];
  chatDraft: string;
  setChatDraft: React.Dispatch<React.SetStateAction<string>>;
  chatAttachments: ChatSendAttachment[];
  setChatAttachments: React.Dispatch<React.SetStateAction<ChatSendAttachment[]>>;
  onAttachmentError?: (msg: string) => void;
  chatSending: boolean;
  chatPhaseIndex?: number;
  chatPhaseDetail?: string | null;
  agentBusy: boolean;
  agentMode: boolean;
  attachProjectContext: boolean;
  setAttachProjectContext: React.Dispatch<React.SetStateAction<boolean>>;
  atSuggestions: string[];
  atActiveIndex: number;
  setAtActiveIndex: React.Dispatch<React.SetStateAction<number>>;
  onChatSend: () => void;
  onAtPick: (suggestion: string) => void;
  onAtEscape: () => void;
  pendingChanges: Record<string, PendingFileChange>;
  applyingChange: string | null;
  onWriteDecision: (messageId: string, accept: boolean) => void;
  pendingCommands: Record<string, { command: string; status: 'pending' | 'approved' | 'rejected' }>;
  runningCommandId: string | null;
  onCommandDecision: (messageId: string, approve: boolean) => void;

  // Visual code-change highlighting & side-by-side Diff callbacks into Monaco Editor.
  currentEditorCode: string;
  currentSelectedCode?: string | null;
  onPreviewCodeChange?: (proposedCode: string, label: string, mode: 'replace' | 'full') => void;
  onOpenSideBySideDiff?: (relPath: string, original: string, modified: string) => void;
  onPreviewAgentChange?: (path: string, oldContent: string, newContent: string, messageId: string) => void;

  // SSH command channel (cloud mode).
  sshHosts: TerminalHost[];
  sshHostId: string | null;
  setSshHostId: (hostId: string | null) => void;

  // Quick actions.
  onAnalyze: () => void;
  analyzing: boolean;
  analyzeReport: WorkspaceAnalyzeResult | null;
  onSubmitReview: () => void;
  reviewSubmitting: boolean;
  reviewResult: WorkspaceFileReviewResponse | null;
  onGenerateArchitecture: () => void;

  // File-level quick assist actions (current editor file).
  activeFile: WorkspaceFile | null;
  hasSelection: boolean;
  assistLoading: WorkspaceActionType | null;
  assistError: string | null;
  assistResult: WorkspaceAssistResult | null;
  customInstruction: string;
  setCustomInstruction: React.Dispatch<React.SetStateAction<string>>;
  onRunAssist: (action: WorkspaceActionType | 'custom') => void;
  onApplyCodeBlock: (code: string, mode: 'replace' | 'insert') => void;
}

const AssistCodeChangeCard: React.FC<{
  index: number;
  code: string;
  originalCode: string;
  hasSelection: boolean;
  filename: string;
  onHighlight: () => void;
  onSideBySide: () => void;
  onApply: (mode: 'replace' | 'insert') => void;
}> = ({ index, code, originalCode, hasSelection, filename, onHighlight, onSideBySide, onApply }) => {
  const summary = useMemo(
    () => computeCodeChangeSummary(originalCode, code),
    [originalCode, code],
  );
  const hasDiff = summary.lines.length > 0 && (summary.addedCount > 0 || summary.removedCount > 0);

  return (
    <div
      data-testid={`assist-code-change-${index}`}
      className="overflow-hidden rounded-xl border border-indigo-200/80 bg-white shadow-sm dark:border-indigo-500/30 dark:bg-[#14161e]"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-indigo-100/80 bg-indigo-50/50 px-2.5 py-1.5 dark:border-indigo-500/20 dark:bg-indigo-500/10">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
            优化代码变更 #{index + 1}
          </span>
          {hasDiff && (
            <span className="inline-flex items-center gap-1 rounded-full bg-white/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold dark:bg-zinc-900/70">
              <span className="text-emerald-600 dark:text-emerald-400">+{summary.addedCount}</span>
              <span className="text-rose-600 dark:text-rose-400">-{summary.removedCount}</span>
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid={`assist-highlight-btn-${index}`}
            onClick={onHighlight}
            title={`在主编辑器 ${filename} 中高亮标出待改动行`}
            className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-50 dark:border-indigo-500/30 dark:bg-zinc-900 dark:text-indigo-300"
          >
            <Eye className="h-3 w-3" />
            高亮代码
          </button>
          <button
            type="button"
            onClick={onSideBySide}
            title="打开左右分栏 Diff 完整对比"
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
          >
            <Columns2 className="h-3 w-3" />
            对比
          </button>
          <button
            type="button"
            onClick={() => onApply('replace')}
            className="rounded-md bg-indigo-600 px-2 py-0.5 text-[10.5px] font-medium text-white transition-colors hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            {hasSelection ? '替换选区' : '替换全文'}
          </button>
          <button
            type="button"
            onClick={() => onApply('insert')}
            className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            插入
          </button>
        </div>
      </div>

      {hasDiff ? (
        <pre className="argus-slim-scroll max-h-52 overflow-auto p-2 font-mono text-[10.5px] leading-relaxed">
          {summary.lines.map((row, rIdx) => (
            <div
              key={rIdx}
              className={
                row.kind === 'added'
                  ? 'border-l-2 border-emerald-500 bg-emerald-50/90 px-1.5 text-emerald-700 dark:bg-emerald-500/12 dark:text-emerald-300'
                  : row.kind === 'removed'
                    ? 'border-l-2 border-rose-500 bg-rose-50/90 px-1.5 text-rose-700 line-through decoration-rose-400/70 dark:bg-rose-500/12 dark:text-rose-300'
                    : 'px-2 text-slate-500 dark:text-zinc-500'
              }
            >
              <span className="mr-1.5 inline-block w-3 select-none opacity-70">
                {row.kind === 'added' ? '+' : row.kind === 'removed' ? '-' : ' '}
              </span>
              {row.text}
            </div>
          ))}
        </pre>
      ) : (
        <pre className="argus-slim-scroll max-h-52 overflow-auto p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 dark:text-zinc-300">
          {code}
        </pre>
      )}
    </div>
  );
};

export const ChatAssistantPanel: React.FC<ChatAssistantPanelProps> = ({
  isLocalMode,
  view,
  activeModel,
  providers,
  selectedProviderId,
  onSelectProvider,
  switchingProvider = false,
  approvalMode,
  onApprovalModeChange,
  agents,
  selectedAgentKey,
  onSelectBuiltinAgent,
  onSelectCustomAgent,
  onOpenCreateAgent,
  onDeleteCustomAgent,
  chatSession,
  chatMessages,
  chatDraft,
  setChatDraft,
  chatAttachments,
  setChatAttachments,
  onAttachmentError,
  chatSending,
  chatPhaseIndex,
  chatPhaseDetail,
  agentBusy,
  agentMode,
  attachProjectContext,
  setAttachProjectContext,
  atSuggestions,
  atActiveIndex,
  setAtActiveIndex,
  onChatSend,
  onAtPick,
  onAtEscape,
  pendingChanges,
  applyingChange,
  onWriteDecision,
  pendingCommands,
  runningCommandId,
  onCommandDecision,
  currentEditorCode,
  currentSelectedCode,
  onPreviewCodeChange,
  onOpenSideBySideDiff,
  onPreviewAgentChange,
  sshHosts,
  sshHostId,
  setSshHostId,
  onAnalyze,
  analyzing,
  analyzeReport,
  onSubmitReview,
  reviewSubmitting,
  reviewResult,
  onGenerateArchitecture,
  activeFile,
  hasSelection,
  assistLoading,
  assistError,
  assistResult,
  customInstruction,
  setCustomInstruction,
  onRunAssist,
  onApplyCodeBlock,
}) => {
  const aiIdentity = useAiIdentity();
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [chatMessages.length, chatSending, agentBusy, assistLoading, assistResult]);

  const activeSpecialist = useMemo(
    () => (selectedAgentKey ? agents.find((a) => a.key === selectedAgentKey) ?? null : null),
    [agents, selectedAgentKey],
  );

  const agentByKey = useMemo(() => {
    const map = new Map<string, AgentItem>();
    for (const a of agents) map.set(a.key, a);
    return map;
  }, [agents]);

  const activeContextBadges = useMemo(() => {
    const badges: string[] = [];
    if (activeFile) badges.push(activeFile.filename);
    if (attachProjectContext) badges.push('项目结构上下文');
    if (chatAttachments.length > 0) badges.push(`${chatAttachments.length} 个附件`);
    if (activeSpecialist) badges.push(`${activeSpecialist.icon} ${activeSpecialist.name}`);
    else if (agentMode) badges.push('Agent 工具模式');
    return badges;
  }, [activeFile, attachProjectContext, chatAttachments.length, agentMode, activeSpecialist]);

  const activeProviderObj =
    providers.find((p) => p.id === selectedProviderId) ??
    providers.find((p) => p.is_active) ??
    null;
  const resolvedModelLabel = activeProviderObj?.model || activeModel || null;

  const renderMessage = (message: ChatMessage) => {
    if (message.role === 'tool') {
      return <ToolResultCard key={message.id} message={message} />;
    }

    // Right side = Personal user message: single clean standalone bubble (per user preference)
    if (message.role === 'user') {
      const cleanText = (message.content || '').replace(/\n\n\[附件\]\s.*$/, '').trim();
      return (
        <div
          key={message.id}
          data-testid="workspace-msg-user"
          className="flex justify-end"
        >
          <div className="max-w-[86%] rounded-2xl rounded-br-sm bg-gradient-to-br from-indigo-600 to-blue-600 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-white shadow-sm">
            {cleanText && (
              <div className="whitespace-pre-wrap break-words">{cleanText}</div>
            )}
            {message.attachments && message.attachments.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {message.attachments.map((att, i) => (
                  <span
                    key={`${att.filename}-${i}`}
                    className="inline-flex items-center gap-1 rounded-md bg-white/15 px-1.5 py-0.5 text-[10px] text-white/95"
                  >
                    <Paperclip className="h-2.5 w-2.5" />
                    <span className="max-w-[120px] truncate">{att.filename}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      );
    }

    // Left side = AI generated message: AI Avatar + Custom AI Name + Beautified Markdown Card
    const change = pendingChanges[message.id];
    const cmdPending = pendingCommands[message.id];
    const toolStatus =
      change?.status ??
      (message.tool_status === 'ok' ? 'applied' : message.tool_status === 'error' ? 'rejected' : undefined);
    const msgAgent = message.agent_key ? agentByKey.get(message.agent_key) : null;
    const speakerLabel = msgAgent ? `${msgAgent.icon} ${msgAgent.name}` : aiIdentity.name;

    return (
      <div
        key={message.id}
        data-testid="workspace-msg-assistant"
        className="flex items-start gap-2.5"
      >
        <AiAvatarBadge identity={aiIdentity} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px] font-semibold text-slate-800 dark:text-zinc-100">
              {speakerLabel}
            </span>
            {message.model_used && (
              <span className="rounded-full border border-slate-200/80 bg-slate-100/80 px-1.5 py-0.5 font-mono text-[9.5px] text-slate-500 dark:border-zinc-700/80 dark:bg-zinc-800/80 dark:text-zinc-400">
                {message.model_used}
              </span>
            )}
            {message.is_fallback && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-medium text-amber-600 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
                降级回复
              </span>
            )}
            {message.latency_ms ? (
              <span className="font-mono text-[9.5px] text-slate-400 dark:text-zinc-500">
                {(message.latency_ms / 1000).toFixed(1)}s
              </span>
            ) : null}
          </div>

          <div className="rounded-2xl rounded-tl-sm border border-slate-200/85 bg-slate-50/85 px-3.5 py-2.5 text-slate-700 shadow-xs dark:border-zinc-800 dark:bg-[#1b1d26] dark:text-zinc-200">
            {message.content && (
              <RichMarkdownView
                content={message.content}
                compact
                onHighlightCode={
                  activeFile && onPreviewCodeChange
                    ? (code) => onPreviewCodeChange(code, 'AI 对话代码块预览', hasSelection ? 'replace' : 'full')
                    : undefined
                }
                onApplyCode={activeFile ? (code) => onApplyCodeBlock(code, 'replace') : undefined}
              />
            )}
            {message.tool_call && (
              <ToolCallCard
                message={message}
                change={
                  change ??
                  (toolStatus
                    ? {
                        path: normalizeToolPath(String(message.tool_call.args.path ?? '')),
                        content: String(message.tool_call.args.content ?? ''),
                        oldContent: '',
                        status: toolStatus,
                      }
                    : undefined)
                }
                applying={applyingChange === message.id}
                onApply={(id) => onWriteDecision(id, true)}
                onReject={(id) => onWriteDecision(id, false)}
                commandStatus={cmdPending?.status}
                commandRunning={runningCommandId === message.id}
                onCommandDecision={onCommandDecision}
                onPreviewInEditor={onPreviewAgentChange}
                onOpenSideBySideDiff={onOpenSideBySideDiff}
              />
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="ai-chat-panel">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 dark:border-zinc-800">
        <div className="flex min-w-0 items-center gap-2">
          <AiAvatarBadge identity={aiIdentity} size="sm" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-slate-800 dark:text-zinc-100">
                {aiIdentity.name}
              </span>
              <Link
                to="/settings"
                title="在个人设置中修改 AI 名称与头像"
                className="text-slate-400 transition-colors hover:text-indigo-500 dark:text-zinc-500"
              >
                <Settings className="h-3 w-3" />
              </Link>
            </div>
            {chatSession && (
              <div className="max-w-36 truncate font-mono text-[10px] text-slate-400 dark:text-zinc-500">
                {chatSession.title}
              </div>
            )}
          </div>
        </div>

        <label
          title="发送消息时附带整个项目的目录结构与当前文件内容，AI 可基于全项目上下文回答"
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-slate-200/80 bg-slate-50 px-2 py-0.5 text-[10.5px] text-slate-600 dark:border-zinc-700/80 dark:bg-zinc-900 dark:text-zinc-300"
        >
          <input
            type="checkbox"
            checked={attachProjectContext}
            onChange={(e) => setAttachProjectContext(e.target.checked)}
            className="h-3 w-3 accent-indigo-500"
          />
          <span>项目上下文</span>
        </label>
      </div>

      {/* SSH command channel (cloud mode) */}
      {!isLocalMode && (
        <div className="ide-chat-ssh-bar flex shrink-0 items-center gap-2 border-b border-slate-100 px-3 py-1.5 dark:border-zinc-800">
          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-slate-400 dark:text-zinc-500"
            title="Agent 的 run_command 将通过所选 SSH 主机远程执行（危险命令拦截、全量审计）"
          >
            <Server className="h-3 w-3" />
            命令通道
          </span>
          <select
            value={sshHostId ?? ''}
            onChange={(e) => setSshHostId(e.target.value || null)}
            data-testid="chat-ssh-host-select"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
          >
            <option value="">不执行命令（仅读写文件）</option>
            {sshHosts.map((host) => (
              <option key={host.id} value={host.id}>
                {host.name}（{host.host}）
              </option>
            ))}
          </select>
          {sshHosts.length === 0 && (
            <Link
              to="/terminal"
              className="shrink-0 text-[10px] text-indigo-600 hover:underline dark:text-indigo-400"
            >
              去配置 →
            </Link>
          )}
        </div>
      )}

      {/* Quick actions */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-100 px-3 py-1.5 dark:border-zinc-800">
        <button
          type="button"
          onClick={onGenerateArchitecture}
          data-testid="chat-architecture-btn"
          title="让 AI 根据项目结构生成 draw.io 架构图并保存到工作区"
          className="inline-flex items-center gap-1 rounded-lg border border-violet-200 bg-violet-50 px-2 py-1 text-[11px] font-medium text-violet-700 transition-colors hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300 dark:hover:bg-violet-500/20"
        >
          <Shapes className="h-3 w-3" />
          架构图
        </button>
        {!isLocalMode && (
          <button
            type="button"
            onClick={onAnalyze}
            disabled={analyzing}
            data-testid="chat-analyze-btn"
            title="AI 项目级分析：技术栈 / 模块结构 / 业务逻辑 / 依赖 / 风险，报告存入工作区"
            className="inline-flex items-center gap-1 rounded-lg border border-cyan-200 bg-cyan-50 px-2 py-1 text-[11px] font-medium text-cyan-700 transition-colors hover:bg-cyan-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-300 dark:hover:bg-cyan-500/20"
          >
            {analyzing ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileSearch className="h-3 w-3" />}
            {analyzing ? '分析中...' : '项目分析'}
          </button>
        )}
        <button
          type="button"
          onClick={onSubmitReview}
          disabled={reviewSubmitting || !activeFile}
          data-testid="chat-submit-review-btn"
          title={
            activeFile
              ? `把当前文件 ${activeFile.filename} 提交 AI 审查，进入报告 / 问题 / 修复闭环`
              : '请先打开一个文件'
          }
          className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
        >
          {reviewSubmitting ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}
          提交审查{activeFile ? `：${activeFile.filename}` : ''}
        </button>
      </div>

      {/* File-level assist quick actions (current editor file) */}
      <div className="shrink-0 border-b border-slate-100 px-3 py-1.5 dark:border-zinc-800">
        <div className="grid grid-cols-4 gap-1">
          {(Object.keys(ACTION_META) as Exclude<WorkspaceActionType, 'custom'>[]).map((action) => {
            const meta = ACTION_META[action];
            const Icon = meta.icon;
            return (
              <button
                key={action}
                type="button"
                title={meta.hint}
                disabled={!activeFile || assistLoading !== null}
                onClick={() => onRunAssist(action)}
                data-testid={`workspace-assist-${action}`}
                className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 py-1 text-[10.5px] text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-300"
              >
                {assistLoading === action ? (
                  <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />
                ) : (
                  <Icon className="h-3 w-3" />
                )}
                <span>{meta.label}</span>
              </button>
            );
          })}
        </div>
        <div className="ide-chat-assist-input mt-1.5 flex gap-1.5">
          <input
            value={customInstruction}
            onChange={(e) => setCustomInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && activeFile && customInstruction.trim()) {
                onRunAssist('custom');
              }
            }}
            disabled={!activeFile || assistLoading !== null}
            placeholder="针对当前文件执行快捷优化指令，如：重构异步并补充类型"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11.5px] text-slate-700 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:placeholder:text-zinc-500"
          />
          <button
            type="button"
            disabled={!activeFile || assistLoading !== null || !customInstruction.trim()}
            onClick={() => onRunAssist('custom')}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11.5px] font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-40 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20"
          >
            <Sparkles className="h-3 w-3" />
            执行
          </button>
        </div>
      </div>

      {/* Scrollable result + message stream */}
      <div
        className="argus-slim-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
        data-testid="chat-mode-messages"
      >
        {assistError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400">
            {assistError}
          </div>
        )}

        {reviewResult && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 text-xs dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
            <div className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
              <Check className="h-4 w-4" />
              审查已提交：{reviewResult.filename}
            </div>
            <Link
              to={`/reports/${reviewResult.review_id}`}
              className="mt-1 inline-flex items-center gap-1 text-[11px] text-indigo-600 hover:underline dark:text-indigo-400"
            >
              <FileCode2 className="h-3.5 w-3.5" />
              查看审查报告 →
            </Link>
          </div>
        )}

        {analyzing && (
          <AiThinkingCard
            identity={aiIdentity}
            modelLabel={resolvedModelLabel}
            stages={ANALYZE_THINKING_STAGES}
            contextBadges={['项目全量目录', '模块依赖']}
            compact
          />
        )}

        {analyzeReport && (
          <div
            data-testid="chat-analyze-report"
            className="rounded-xl border border-cyan-200 bg-cyan-50/60 p-3 text-xs text-cyan-800 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-300"
          >
            <div className="flex flex-wrap items-center gap-2">
              <FileSearch className="h-3.5 w-3.5 shrink-0" />
              <span className="font-semibold">项目分析报告已生成</span>
              <span className="font-mono text-[10px] opacity-75">
                {analyzeReport.file_count} 文件 · {analyzeReport.model} · {(analyzeReport.latency_ms / 1000).toFixed(1)}s
              </span>
              {analyzeReport.is_fallback && (
                <span className="rounded border border-amber-200 bg-amber-50 px-1 text-[10px] text-amber-600 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
                  降级引擎
                </span>
              )}
            </div>
            <details className="mt-2">
              <summary className="cursor-pointer text-[11px] font-medium">展开完整分析报告</summary>
              <div className="mt-2 rounded-lg bg-white/85 p-2.5 dark:bg-zinc-900/70">
                <RichMarkdownView content={analyzeReport.content} compact />
              </div>
            </details>
          </div>
        )}

        {assistLoading && (
          <AiThinkingCard
            identity={aiIdentity}
            modelLabel={resolvedModelLabel}
            stages={ASSIST_THINKING_STAGES}
            statusDetail={
              assistLoading === 'custom'
                ? `正在执行指令：${customInstruction.slice(0, 40)}`
                : `正在对 ${activeFile?.filename ?? '当前文件'} 执行「${ACTION_META[assistLoading]?.label ?? assistLoading}」`
            }
            contextBadges={activeFile ? [activeFile.filename, hasSelection ? '当前选中代码' : '整个文件'] : []}
            compact
          />
        )}

        {assistResult && !assistLoading && (
          <div className="flex items-start gap-2.5">
            <AiAvatarBadge identity={aiIdentity} size="sm" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-400 dark:text-zinc-500">
                <span className="text-[11.5px] font-semibold text-slate-800 dark:text-zinc-100">
                  {aiIdentity.name}
                </span>
                <span className="rounded-full bg-indigo-500/10 px-1.5 py-0.5 font-medium text-indigo-600 dark:text-indigo-300">
                  {assistResult.action === 'custom'
                    ? '自定义指令'
                    : ACTION_META[assistResult.action as Exclude<WorkspaceActionType, 'custom'>]?.label ??
                      assistResult.action}
                </span>
                <span className="font-mono">{assistResult.model}</span>
                <span>{(assistResult.latency_ms / 1000).toFixed(1)}s</span>
              </div>
              <div className="rounded-2xl rounded-tl-sm border border-slate-200/85 bg-slate-50/85 p-3 dark:border-zinc-800 dark:bg-[#1b1d26]">
                <RichMarkdownView content={assistResult.content} compact />
              </div>
              {assistResult.code_blocks.map((code, index) => {
                const orig = hasSelection && currentSelectedCode ? currentSelectedCode : currentEditorCode;
                const relPath = activeFile
                  ? activeFile.path
                    ? `${activeFile.path}/${activeFile.filename}`
                    : activeFile.filename
                  : 'current.txt';
                return (
                  <AssistCodeChangeCard
                    key={index}
                    index={index}
                    code={code}
                    originalCode={orig}
                    hasSelection={hasSelection}
                    filename={activeFile?.filename ?? '编辑器'}
                    onHighlight={() =>
                      onPreviewCodeChange?.(
                        code,
                        `AI ${assistResult.action === 'optimize' ? '优化' : '建议'} #${index + 1}`,
                        hasSelection ? 'replace' : 'full',
                      )
                    }
                    onSideBySide={() => onOpenSideBySideDiff?.(relPath, orig, code)}
                    onApply={(mode) => onApplyCodeBlock(code, mode)}
                  />
                );
              })}
            </div>
          </div>
        )}

        {chatMessages.length === 0 && !assistResult && !assistLoading && !reviewResult && !analyzeReport && !analyzing ? (
          <div className="space-y-3 py-8 text-center">
            <div className="mx-auto flex justify-center">
              <AiAvatarBadge identity={aiIdentity} size="md" pulsing />
            </div>
            <p className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
              {aiIdentity.name} · 对话式 AI 编程
            </p>
            <p className="px-3 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">
              支持 <span className="font-mono text-indigo-500">@文件名</span> 引用、图片/代码附件、语音转文字与模型一键切换；
              代码优化会在主编辑器中实时高亮变更并支持分栏对比。
            </p>
          </div>
        ) : (
          <div className="space-y-3">{chatMessages.map(renderMessage)}</div>
        )}

        {(chatSending || agentBusy) && (
          <AiThinkingCard
            identity={aiIdentity}
            modelLabel={resolvedModelLabel}
            activeStageIndex={agentBusy ? 2 : chatPhaseIndex}
            statusDetail={chatPhaseDetail || (agentBusy ? 'Agent 正在调度工具并分析返回结果…' : null)}
            contextBadges={activeContextBadges}
            compact
          />
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* Modern Sleek Floating Composer (Reference Images 2, 3, 4, 6) */}
      <div className="shrink-0 border-t border-slate-100 p-2 dark:border-zinc-800">
        <ModernChatComposer
          value={chatDraft}
          onChange={setChatDraft}
          onSend={onChatSend}
          disabled={agentBusy}
          sending={chatSending}
          view={view}
          inputTestId="chat-mode-input"
          sendTestId="chat-mode-send-btn"
          attachTestId="chat-mode-attach-btn"
          voiceTestId="chat-mode-voice-btn"
          modelTestId="chat-mode-model-select"
          attachments={chatAttachments}
          onAttachmentsChange={setChatAttachments}
          onAttachmentError={onAttachmentError}
          providers={providers}
          selectedProviderId={selectedProviderId}
          fallbackModelLabel={activeModel}
          onSelectProvider={onSelectProvider}
          switchingProvider={switchingProvider}
          placeholder={
            activeSpecialist
              ? `向 ${activeSpecialist.name} 描述需求，支持 @文件名、截图附件与语音输入...`
              : isLocalMode
                ? '描述需求或贴截图，支持 @文件名、语音输入与 Agent 自动改代码...'
                : '描述需求或贴截图，AI 将给出可视化代码变更与高亮预览（@ 引用文件）...'
          }
          topOverlay={
            atSuggestions.length > 0 ? (
              <div className="mb-1.5 max-h-40 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
                <div className="border-b border-slate-100 px-2.5 py-1 text-[10px] font-semibold tracking-wider text-slate-400 uppercase dark:border-zinc-800 dark:text-zinc-500">
                  引用文件（↑↓ 选择，Enter 确认）
                </div>
                {atSuggestions.map((sug, idx) => (
                  <button
                    key={sug}
                    type="button"
                    data-testid={`chat-mode-at-suggestion-${sug.split('/').pop()}`}
                    onClick={() => onAtPick(sug)}
                    className={[
                      'flex w-full items-center gap-2 px-2.5 py-1.5 text-left font-mono text-[11px] transition-colors',
                      idx === atActiveIndex
                        ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                        : 'text-slate-600 hover:bg-slate-50 dark:text-zinc-300 dark:hover:bg-zinc-800',
                    ].join(' ')}
                  >
                    <AtSign className="h-3 w-3 shrink-0 text-indigo-400" />
                    <span className="min-w-0 flex-1 truncate">{sug}</span>
                  </button>
                ))}
              </div>
            ) : null
          }
          leftExtras={
            <InstructionPicker
              onInsert={(content) =>
                setChatDraft((prev) => (prev.trim() ? `${prev}\n${content}` : content))
              }
              buttonClassName="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-violet-600 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-violet-400"
            />
          }
          bottomLeftControls={
            <>
              <ApprovalModePicker
                mode={approvalMode}
                onChange={onApprovalModeChange}
                disabled={agentBusy}
              />
              <AgentSelectorMenu
                agentMode={agentMode}
                selectedAgentKey={selectedAgentKey}
                agents={agents}
                onSelectBuiltin={onSelectBuiltinAgent}
                onSelectCustomAgent={onSelectCustomAgent}
                onOpenCreateModal={onOpenCreateAgent}
                onDeleteCustomAgent={onDeleteCustomAgent}
                disabled={agentBusy}
                testId="chat-mode-agent-toggle"
              />
            </>
          }
          onKeyDownExtra={(e) => {
            if (atSuggestions.length === 0) return false;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setAtActiveIndex((i) => Math.min(i + 1, atSuggestions.length - 1));
              return true;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setAtActiveIndex((i) => Math.max(i - 1, 0));
              return true;
            }
            if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
              e.preventDefault();
              onAtPick(atSuggestions[atActiveIndex] ?? atSuggestions[0]);
              return true;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              onAtEscape();
              return true;
            }
            return false;
          }}
        />
      </div>
    </div>
  );
};

export default ChatAssistantPanel;
