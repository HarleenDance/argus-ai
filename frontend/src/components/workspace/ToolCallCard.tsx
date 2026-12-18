/**
 * Agent tool-call UI cards: tool request chips (read/command), write_file diff
 * preview with apply/reject, and compact tool result blocks.
 */

import { Check, ChevronDown, FileCode2, TerminalSquare, X } from 'lucide-react';
import { useState } from 'react';

import type { ChatMessage } from '../../types';
import {
  computeUnifiedDiff,
  TOOL_LABELS,
  type PendingFileChange,
} from '../../lib/agentTools';

interface ToolCallCardProps {
  message: ChatMessage;
  change?: PendingFileChange;
  applying?: boolean;
  onApply: (messageId: string) => void;
  onReject: (messageId: string) => void;
}

export function ToolCallCard({
  message,
  change,
  applying,
  onApply,
  onReject,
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
      />
    );
  }

  const label = TOOL_LABELS[toolCall.tool] ?? toolCall.tool;
  const detail =
    toolCall.tool === 'run_command'
      ? String(toolCall.args.command ?? '')
      : String(toolCall.args.path ?? '');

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
}: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(true);
  const status = change?.status ?? 'pending';
  const content = String(message.tool_call?.args.content ?? '');
  const oldContent = change?.oldContent ?? '';
  const diff = change ? computeUnifiedDiff(oldContent, content) : '';

  return (
    <div
      data-testid="agent-tool-write_file"
      className="mt-1 rounded-md border border-slate-200 bg-white dark:border-zinc-700 dark:bg-zinc-900"
    >
      <div className="flex items-center gap-2 px-2 py-1.5">
        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
        <span className="shrink-0 rounded bg-slate-100 px-1 font-mono text-[10px] font-semibold text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
          修改文件
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-700 dark:text-zinc-300">
          {String(message.tool_call?.args.path ?? '')}
        </span>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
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
            <pre className="max-h-40 overflow-auto px-2 py-1.5 font-mono text-[10.5px] leading-relaxed">
              {diff.split('\n').map((line, idx) => (
                <div
                  key={idx}
                  className={
                    line.startsWith('+')
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400'
                      : line.startsWith('-')
                        ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400'
                        : 'text-slate-500 dark:text-zinc-500'
                  }
                >
                  {line}
                </div>
              ))}
            </pre>
          ) : (
            <div className="px-2 py-1.5 font-mono text-[10.5px] text-slate-400 dark:text-zinc-500">
              {change ? '（内容无变化）' : `完整新内容 ${content.length} 字符（Diff 加载中…）`}
            </div>
          )}

          {status === 'pending' && (
            <div className="flex items-center justify-end gap-1.5 border-t border-slate-100 px-2 py-1.5 dark:border-zinc-800">
              <button
                type="button"
                data-testid="agent-write-apply"
                disabled={applying}
                onClick={() => onApply(message.id)}
                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <Check className="h-3 w-3" />
                {applying ? '应用中…' : '应用修改'}
              </button>
              <button
                type="button"
                data-testid="agent-write-reject"
                onClick={() => onReject(message.id)}
                className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <X className="h-3 w-3" />
                拒绝
              </button>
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
