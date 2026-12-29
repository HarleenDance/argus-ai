/**
 * Agent tool-call UI cards: tool request chips (read/command), write_file diff
 * preview with apply/reject, and compact tool result blocks.
 */

import { Check, ChevronDown, Columns2, Eye, FileCode2, TerminalSquare, X } from 'lucide-react';
import { useMemo, useState } from 'react';

import type { ChatMessage } from '../../types';
import {
  computeUnifiedDiff,
  TOOL_LABELS,
  type PendingFileChange,
} from '../../lib/agentTools';
import { computeCodeChangeSummary } from '../../lib/codeChangeHighlight';

interface ToolCallCardProps {
  message: ChatMessage;
  change?: PendingFileChange;
  applying?: boolean;
  onApply: (messageId: string) => void;
  onReject: (messageId: string) => void;
  commandStatus?: 'pending' | 'approved' | 'rejected';
  commandRunning?: boolean;
  onCommandDecision?: (messageId: string, approve: boolean) => void;
  onPreviewInEditor?: (path: string, oldContent: string, newContent: string, messageId: string) => void;
  onOpenSideBySideDiff?: (path: string, oldContent: string, newContent: string) => void;
}

export function ToolCallCard({
  message,
  change,
  applying,
  onApply,
  onReject,
  commandStatus,
  commandRunning,
  onCommandDecision,
  onPreviewInEditor,
  onOpenSideBySideDiff,
}: ToolCallCardProps) {
  const toolCall = message.tool_call;
  if (!toolCall) return null;

  if (toolCall.tool === 'write_file') {
    return (
      <WriteFileCard
        message={message}
        change={change}
        applying={applying}
        onApply={onApply}
        onReject={onReject}
        onPreviewInEditor={onPreviewInEditor}
        onOpenSideBySideDiff={onOpenSideBySideDiff}
      />
    );
  }

  const label = TOOL_LABELS[toolCall.tool] ?? toolCall.tool;
  const detail =
    toolCall.tool === 'run_command'
      ? String(toolCall.args.command ?? '')
      : String(toolCall.args.path ?? '');

  if (toolCall.tool === 'run_command' && commandStatus) {
    return (
      <div
        data-testid="agent-tool-run_command"
        className="mt-2 overflow-hidden rounded-xl border border-amber-200/90 bg-white shadow-sm dark:border-amber-500/30 dark:bg-[#14161e]"
      >
        <div className="flex items-center gap-2 bg-amber-50/70 px-2.5 py-2 font-mono text-[11px] text-slate-700 dark:bg-amber-500/10 dark:text-zinc-200">
          <TerminalSquare className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
            {label}
          </span>
          <span className="min-w-0 flex-1 truncate">{detail}</span>
        </div>

        {commandStatus === 'pending' && onCommandDecision && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900/50">
            <span className="text-[10.5px] text-slate-500 dark:text-zinc-400">
              等待审批后在本机/终端执行
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="agent-cmd-approve"
                disabled={commandRunning}
                onClick={() => onCommandDecision(message.id, true)}
                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <Check className="h-3 w-3" />
                {commandRunning ? '执行中…' : '允许执行'}
              </button>
              <button
                type="button"
                data-testid="agent-cmd-reject"
                disabled={commandRunning}
                onClick={() => onCommandDecision(message.id, false)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <X className="h-3 w-3" />
                拒绝
              </button>
            </div>
          </div>
        )}

        {commandStatus === 'approved' && (
          <div className="flex items-center gap-1 border-t border-emerald-100 bg-emerald-50 px-2.5 py-1 text-[11px] text-emerald-700 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-400">
            <Check className="h-3 w-3" />
            已执行该命令
          </div>
        )}

        {commandStatus === 'rejected' && (
          <div className="border-t border-slate-100 px-2.5 py-1 text-[11px] text-slate-400 dark:border-zinc-800 dark:text-zinc-500">
            已拒绝执行该命令
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid={`agent-tool-${toolCall.tool}`}
      className="mt-1 flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] text-slate-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
    >
      {toolCall.tool === 'run_command' ? (
        <TerminalSquare className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
      ) : (
        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
      )}
      <span className="shrink-0 rounded bg-slate-100 px-1 text-[10px] font-semibold dark:bg-zinc-800">
        {label}
      </span>
      <span className="min-w-0 flex-1 truncate">{detail}</span>
    </div>
  );
}

function WriteFileCard({
  message,
  change,
  applying,
  onApply,
  onReject,
  onPreviewInEditor,
  onOpenSideBySideDiff,
}: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(true);
  const status = change?.status ?? 'pending';
  const filePath = String(message.tool_call?.args.path ?? '');
  const content = String(message.tool_call?.args.content ?? '');
  const oldContent = change?.oldContent ?? '';
  const diff = useMemo(() => (change ? computeUnifiedDiff(oldContent, content) : ''), [change, oldContent, content]);
  const stats = useMemo(
    () => (change ? computeCodeChangeSummary(oldContent, content) : null),
    [change, oldContent, content],
  );

  return (
    <div
      data-testid="agent-tool-write_file"
      className="mt-2 overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-sm dark:border-zinc-700/80 dark:bg-[#14161e]"
    >
      <div className="flex items-center gap-1.5 bg-slate-50/80 px-2.5 py-2 dark:bg-zinc-900/70">
        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
        <span className="shrink-0 rounded-md bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">
          代码变更
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-medium text-slate-700 dark:text-zinc-200">
          {filePath}
        </span>
        {stats && (stats.addedCount > 0 || stats.removedCount > 0) && (
          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] font-semibold">
            <span className="text-emerald-600 dark:text-emerald-400">+{stats.addedCount}</span>
            <span className="text-rose-600 dark:text-rose-400">-{stats.removedCount}</span>
          </span>
        )}
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-200/60 dark:hover:bg-zinc-800"
          aria-label={expanded ? '折叠 Diff' : '展开 Diff'}
        >
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${expanded ? '' : '-rotate-90'}`}
          />
        </button>
      </div>

      {expanded && (
        <div className="border-t border-slate-100 dark:border-zinc-800">
          {diff ? (
            <pre className="argus-slim-scroll max-h-44 overflow-auto px-2 py-1.5 font-mono text-[10.5px] leading-relaxed">
              {diff.split('\n').map((line, idx) => (
                <div
                  key={idx}
                  className={
                    line.startsWith('+')
                      ? 'border-l-2 border-emerald-500 bg-emerald-50/90 pl-1.5 text-emerald-700 dark:bg-emerald-500/12 dark:text-emerald-300'
                      : line.startsWith('-')
                        ? 'border-l-2 border-rose-500 bg-rose-50/90 pl-1.5 text-rose-700 dark:bg-rose-500/12 dark:text-rose-300'
                        : 'pl-2 text-slate-500 dark:text-zinc-500'
                  }
                >
                  {line}
                </div>
              ))}
            </pre>
          ) : (
            <div className="px-2.5 py-2 font-mono text-[10.5px] text-slate-400 dark:text-zinc-500">
              {change ? '（内容无变化）' : `完整新内容 ${content.length} 字符（Diff 加载中…）`}
            </div>
          )}

          {status === 'pending' && (
            <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 bg-slate-50/60 px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div className="flex items-center gap-1">
                {onPreviewInEditor && change && (
                  <button
                    type="button"
                    onClick={() => onPreviewInEditor(filePath, oldContent, content, message.id)}
                    title="在主编辑器中高亮标出变更行"
                    className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300"
                  >
                    <Eye className="h-3 w-3" />
                    高亮定位
                  </button>
                )}
                {onOpenSideBySideDiff && change && (
                  <button
                    type="button"
                    onClick={() => onOpenSideBySideDiff(filePath, oldContent, content)}
                    title="打开左右分栏 Diff 完整对比"
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10.5px] font-medium text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                  >
                    <Columns2 className="h-3 w-3" />
                    分栏对比
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="agent-write-apply"
                  disabled={applying}
                  onClick={() => onApply(message.id)}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Check className="h-3 w-3" />
                  {applying ? '应用中…' : '应用修改'}
                </button>
                <button
                  type="button"
                  data-testid="agent-write-reject"
                  onClick={() => onReject(message.id)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <X className="h-3 w-3" />
                  拒绝
                </button>
              </div>
            </div>
          )}

          {status === 'applied' && (
            <div className="flex items-center gap-1 border-t border-emerald-100 bg-emerald-50 px-2 py-1 text-[11px] text-emerald-700 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-400">
              <Check className="h-3 w-3" />
              已应用到本地
            </div>
          )}
          {status === 'rejected' && (
            <div className="border-t border-slate-100 px-2 py-1 text-[11px] text-slate-400 dark:border-zinc-800 dark:text-zinc-500">
              已拒绝该修改
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ToolResultCard({ message }: { message: ChatMessage }) {
  return (
    <div
      data-testid="agent-tool-result"
      className="mr-6 rounded-lg border border-slate-200 bg-slate-50 p-2 dark:border-zinc-700 dark:bg-zinc-900"
    >
      <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
        <TerminalSquare className="h-3 w-3" />
        工具执行结果
      </div>
      <pre className="max-h-32 overflow-auto font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-words text-slate-600 dark:text-zinc-400">
        {message.content}
      </pre>
    </div>
  );
}
