import React from 'react';
import {
  AtSign,
  BookOpen,
  Bot,
  Bug,
  Check,
  FileCode2,
  FileSearch,
  Loader2,
  MessageSquare,
  Send,
  Server,
  Shapes,
  ShieldCheck,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { ToolCallCard, ToolResultCard } from './ToolCallCard';
import InstructionPicker from '../chat/InstructionPicker';
import { normalizeToolPath, type PendingFileChange } from '../../lib/agentTools';
import type {
  ChatMessage,
  ChatSessionDetail,
  TerminalHost,
  WorkspaceActionType,
  WorkspaceAnalyzeResult,
  WorkspaceAssistResult,
  WorkspaceFile,
  WorkspaceFileReviewResponse,
} from '../../types';

const ACTION_META: Record<Exclude<WorkspaceActionType, 'custom'>, { label: string; icon: React.FC<{ className?: string }>; hint: string }> = {
  explain: { label: '解释', icon: BookOpen, hint: '解读选中代码或整个文件' },
  optimize: { label: '优化', icon: Wand2, hint: '给出性能与可读性改进版本' },
  fix: { label: '修复', icon: Bug, hint: '检出安全隐患与缺陷并修复' },
  comment: { label: '注释', icon: MessageSquare, hint: '为符号生成文档注释' },
};

export interface ChatAssistantPanelProps {
  /** True when a local project folder is opened (real disk mode). */
  isLocalMode: boolean;
  activeModel: string | null;

  // Conversation state shared with the workspace page.
  chatSession: ChatSessionDetail | null;
  chatMessages: ChatMessage[];
  chatDraft: string;
  setChatDraft: React.Dispatch<React.SetStateAction<string>>;
  chatSending: boolean;
  agentBusy: boolean;
  agentMode: boolean;
  setAgentMode: React.Dispatch<React.SetStateAction<boolean>>;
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

/**
 * WaLiCode-style chat assistant embedded as the right workspace column
 * (v0.20.0): file tree + Monaco editor + this conversation panel coexist in
 * one screen. AI edits arrive as inline diff cards awaiting human approval;
 * quick actions walk the full platform pipeline (edit -> AI diff confirm ->
 * review -> issues -> fix).
 */
export const ChatAssistantPanel: React.FC<ChatAssistantPanelProps> = ({
  isLocalMode,
  activeModel,
  chatSession,
  chatMessages,
  chatDraft,
  setChatDraft,
  chatSending,
  agentBusy,
  agentMode,
  setAgentMode,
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
  const canSend = chatDraft.trim().length > 0 && !chatSending && !agentBusy;

  const renderMessage = (message: ChatMessage) => {
    if (message.role === 'tool') {
      return <ToolResultCard key={message.id} message={message} />;
    }
    const change = pendingChanges[message.id];
    const toolStatus =
      change?.status ??
      (message.tool_status === 'ok' ? 'applied' : message.tool_status === 'error' ? 'rejected' : undefined);
    return (
      <div
        key={message.id}
        className={[
          'rounded-lg p-2.5 text-xs leading-relaxed',
          message.role === 'user'
            ? 'ml-8 bg-indigo-600 text-white'
            : 'mr-8 border border-slate-200 bg-slate-50 text-slate-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300',
        ].join(' ')}
      >
        {message.is_fallback && (
          <span className="mb-1.5 inline-block rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-600 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
            降级回复
          </span>
        )}
        {message.content && <span className="whitespace-pre-wrap break-words">{message.content}</span>}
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
          />
        )}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="ai-chat-panel">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-3 py-2.5 dark:border-zinc-800">
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
          AI 对话编程
          {chatSession && (
            <span className="ml-1 max-w-32 truncate font-mono text-[10px] font-normal normal-case text-slate-400 dark:text-zinc-600">
              {chatSession.title}
            </span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-slate-400 dark:text-zinc-500">
          {activeModel && (
            <Link
              to="/models"
              title="在模型配置中切换"
              className="max-w-32 truncate rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 transition-colors hover:border-indigo-300 hover:text-indigo-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            >
              {activeModel}
            </Link>
          )}
          <label
            title="发送消息时附带整个项目的目录结构与当前文件内容，AI 可基于全项目上下文回答"
            className="inline-flex cursor-pointer items-center gap-1"
          >
            <input
              type="checkbox"
              checked={attachProjectContext}
              onChange={(e) => setAttachProjectContext(e.target.checked)}
              className="h-3 w-3 accent-indigo-500"
            />
            <span className="text-[10px]">项目上下文</span>
          </label>
        </span>
      </div>

      {/* SSH command channel (cloud mode) */}
      {!isLocalMode && (
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-100 px-3 py-2 dark:border-zinc-800">
          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-slate-400 dark:text-zinc-500"
            title="Agent 的 run_command 将通过所选 SSH 主机远程执行（危险命令拦截、全量审计）"
          >
            <Server className="h-3.5 w-3.5" />
            命令通道
          </span>
          <select
            value={sshHostId ?? ''}
            onChange={(e) => setSshHostId(e.target.value || null)}
            data-testid="chat-ssh-host-select"
            className="min-w-0 flex-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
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
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-100 px-3 py-2 dark:border-zinc-800">
        <button
          type="button"
          onClick={onGenerateArchitecture}
          data-testid="chat-architecture-btn"
          title="让 AI 根据项目结构生成 draw.io 架构图并保存到工作区"
          className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-[11px] font-medium text-violet-700 transition-colors hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300 dark:hover:bg-violet-500/20"
        >
          <Shapes className="h-3.5 w-3.5" />
          架构图
        </button>
        {!isLocalMode && (
          <button
            type="button"
            onClick={onAnalyze}
            disabled={analyzing}
            data-testid="chat-analyze-btn"
            title="AI 项目级分析：技术栈 / 模块结构 / 业务逻辑 / 依赖 / 风险，报告存入工作区"
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-200 bg-cyan-50 px-2.5 py-1.5 text-[11px] font-medium text-cyan-700 transition-colors hover:bg-cyan-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-300 dark:hover:bg-cyan-500/20"
          >
            {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSearch className="h-3.5 w-3.5" />}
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
          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
        >
          {reviewSubmitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
          提交审查{activeFile ? `：${activeFile.filename}` : ''}
        </button>
      </div>

      {/* File-level assist quick actions (current editor file) */}
      <div className="shrink-0 border-b border-slate-100 px-3 py-2 dark:border-zinc-800">
        <div className="grid grid-cols-4 gap-1">
          {(Object.keys(ACTION_META) as (Exclude<WorkspaceActionType, 'custom'>)[]).map((action) => {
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
                className="flex flex-col items-center gap-0.5 rounded-lg border border-slate-200 py-1.5 text-[10px] text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-300"
              >
                {assistLoading === action ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Icon className="h-3.5 w-3.5" />
                )}
                <span>{meta.label}</span>
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 flex gap-1.5">
          <input
            value={customInstruction}
            onChange={(e) => setCustomInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && activeFile && customInstruction.trim()) {
                onRunAssist('custom');
              }
            }}
            disabled={!activeFile || assistLoading !== null}
            placeholder="自定义指令，如：改成异步并加类型注解"
            className="min-w-0 flex-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:placeholder:text-zinc-500"
          />
          <button
            type="button"
            disabled={!activeFile || assistLoading !== null || !customInstruction.trim()}
            onClick={() => onRunAssist('custom')}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-40 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20"
          >
            <Sparkles className="h-3.5 w-3.5" />
            执行
          </button>
        </div>
      </div>

      {/* Scrollable result + message stream */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3" data-testid="chat-mode-messages">
        {assistError && (
          <div className="mb-2 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400">
            {assistError}
          </div>
        )}

        {reviewResult && (
          <div className="mb-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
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

        {analyzeReport && (
          <div
            data-testid="chat-analyze-report"
            className="mb-2 rounded-lg border border-cyan-200 bg-cyan-50/60 p-2.5 text-xs text-cyan-800 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-300"
          >
            <div className="flex flex-wrap items-center gap-2">
              <FileSearch className="h-3.5 w-3.5 shrink-0" />
              <span className="font-medium">项目分析报告已生成</span>
              <span className="font-mono text-[10px] opacity-70">
                {analyzeReport.file_count} 文件 · {analyzeReport.model} · {analyzeReport.latency_ms}ms
              </span>
              {analyzeReport.is_fallback && (
                <span className="rounded border border-amber-200 bg-amber-50 px-1 text-[10px] text-amber-600 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
                  降级引擎
                </span>
              )}
              {analyzeReport.saved_file_path && (
                <span className="font-mono text-[10px] opacity-70">{analyzeReport.saved_file_path}</span>
              )}
            </div>
            <details className="mt-1.5">
              <summary className="cursor-pointer text-[11px] font-medium">展开报告内容</summary>
              <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white/80 p-2 font-mono text-[11px] leading-relaxed dark:bg-zinc-900/60">
                {analyzeReport.content}
              </pre>
            </details>
          </div>
        )}

        {assistResult && (
          <div className="mb-2 space-y-2">
            <div className="flex items-center gap-2 text-[11px] text-slate-400 dark:text-zinc-500">
              <span className="rounded border border-slate-200 px-1.5 py-0.5 font-medium dark:border-zinc-700">
                AI 处理：{assistResult.action === 'custom' ? '自定义指令' : ACTION_META[assistResult.action as Exclude<WorkspaceActionType, 'custom'>]?.label ?? assistResult.action}
              </span>
              <span className="font-mono">{assistResult.model}</span>
              {assistResult.is_fallback && (
                <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-amber-600 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
                  降级引擎
                </span>
              )}
              <span>{assistResult.latency_ms}ms</span>
            </div>
            <pre className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 dark:bg-zinc-900 dark:text-zinc-300">
              {assistResult.content}
            </pre>
            {assistResult.code_blocks.map((code, index) => (
              <div key={index} className="rounded-lg border border-indigo-200 dark:border-indigo-500/30">
                <div className="flex items-center justify-between border-b border-indigo-100 px-2.5 py-1.5 dark:border-indigo-500/20">
                  <span className="text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
                    建议代码 #{index + 1}
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => onApplyCodeBlock(code, 'replace')}
                      className="rounded-md bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white transition-colors hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                    >
                      {hasSelection ? '替换选区' : '替换全文'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onApplyCodeBlock(code, 'insert')}
                      className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      插入光标处
                    </button>
                  </div>
                </div>
                <pre className="max-h-56 overflow-auto p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 dark:text-zinc-300">
                  {code}
                </pre>
              </div>
            ))}
          </div>
        )}

        {chatMessages.length === 0 && !assistResult && !reviewResult && !analyzeReport ? (
          <div className="space-y-2.5 py-6 text-center">
            <Sparkles className="mx-auto h-7 w-7 text-indigo-400" />
            <p className="text-xs font-medium text-slate-700 dark:text-zinc-300">对话式 AI 编程</p>
            <p className="px-2 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">
              像使用 WaLiCode 一样直接对话：输入 <span className="font-mono">@文件名</span> 引用文件，
              AI 修改以 Diff 卡片呈现，人工确认后写入；Agent 模式可读写文件、执行命令，
              完成后点「提交审查」走完整闭环（报告 → 问题 → 修复 → 审核）。
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">{chatMessages.map(renderMessage)}</div>
        )}
        {(chatSending || agentBusy) && (
          <div className="mt-2 flex items-center gap-2 text-xs text-slate-400 dark:text-zinc-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {agentBusy ? 'Agent 正在执行工具...' : 'AI 正在思考...'}
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-slate-100 p-2.5 dark:border-zinc-800">
        {atSuggestions.length > 0 && (
          <div className="mb-1.5 max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
            <div className="border-b border-slate-100 px-2 py-1 text-[10px] font-semibold tracking-wider text-slate-400 uppercase dark:border-zinc-800 dark:text-zinc-500">
              引用文件（↑↓ 选择，Enter 确认）
            </div>
            {atSuggestions.map((sug, idx) => (
              <button
                key={sug}
                type="button"
                data-testid={`chat-mode-at-suggestion-${sug.split('/').pop()}`}
                onClick={() => onAtPick(sug)}
                className={[
                  'flex w-full items-center gap-2 px-2 py-1.5 text-left font-mono text-[11px] transition-colors',
                  idx === atActiveIndex
                    ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300'
                    : 'text-slate-600 hover:bg-slate-50 dark:text-zinc-300 dark:hover:bg-zinc-800',
                ].join(' ')}
              >
                <AtSign className="h-3 w-3 shrink-0 text-indigo-400" />
                <span className="min-w-0 flex-1 truncate">{sug}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex items-end gap-1.5">
          <div className="relative min-w-0 flex-1">
            <textarea
              rows={2}
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
              onKeyDown={(e) => {
                if (atSuggestions.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setAtActiveIndex((i) => Math.min(i + 1, atSuggestions.length - 1));
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setAtActiveIndex((i) => Math.max(i - 1, 0));
                    return;
                  }
                  if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                    e.preventDefault();
                    onAtPick(atSuggestions[atActiveIndex] ?? atSuggestions[0]);
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    onAtEscape();
                    return;
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  onChatSend();
                }
              }}
              disabled={chatSending || agentBusy}
              data-testid="chat-mode-input"
              placeholder={
                isLocalMode
                  ? '描述需求，AI 会读写文件并执行命令（Enter 发送，Shift+Enter 换行，@ 引用文件）...'
                  : '描述需求，AI 会以 Diff 卡片给出修改（Enter 发送，Shift+Enter 换行，@ 引用文件）...'
              }
              className="w-full resize-none rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:placeholder:text-zinc-500"
            />
          </div>
          <InstructionPicker
            onInsert={(content) =>
              setChatDraft((prev) => (prev.trim() ? `${prev}\n${content}` : content))
            }
            buttonClassName="inline-flex shrink-0 h-[38px] w-[38px] items-center justify-center rounded-lg border border-slate-200 text-slate-400 transition-colors hover:bg-slate-50 hover:text-violet-500 dark:border-zinc-700 dark:text-zinc-500 dark:hover:bg-zinc-800"
          />
          <button
            type="button"
            onClick={() => setAgentMode((v) => !v)}
            data-testid="chat-mode-agent-toggle"
            title={
              agentMode
                ? 'Agent 模式：AI 可读取/修改文件、执行命令，多轮循环直到给出最终答案'
                : 'Agent 模式已关闭：普通问答'
            }
            className={[
              'inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-2 text-[11px] font-semibold transition-colors',
              agentMode
                ? 'border-indigo-200 bg-indigo-50 text-indigo-600 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300'
                : 'border-slate-200 text-slate-400 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-500 dark:hover:bg-zinc-800',
            ].join(' ')}
          >
            <Bot className="h-3.5 w-3.5" />
            Agent
          </button>
          <button
            type="button"
            onClick={onChatSend}
            disabled={!canSend}
            data-testid="chat-mode-send-btn"
            className="inline-flex shrink-0 items-center rounded-lg bg-indigo-600 px-2.5 py-2 text-white transition-colors hover:bg-indigo-500 disabled:opacity-40 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            {chatSending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ChatAssistantPanel;
