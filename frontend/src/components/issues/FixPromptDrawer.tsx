import React, { useEffect, useState } from 'react';
import { Check, Copy, Loader2, Sparkles, X } from 'lucide-react';
import { useView } from '../../contexts/ViewContext';
import { ApiError, issuesApi } from '../../lib/api';
import { copyToClipboard, formatDateTime } from '../../lib/utils';
import { FixPromptResponse, ReviewIssue } from '../../types';

interface FixPromptDrawerProps {
  issue: ReviewIssue | null;
  onClose: () => void;
}

export const FixPromptDrawer: React.FC<FixPromptDrawerProps> = ({ issue, onClose }) => {
  const { view } = useView();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<FixPromptResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [checkedSteps, setCheckedSteps] = useState<Record<number, boolean>>({});

  useEffect(() => {
    if (!issue) {
      setData(null);
      setError(null);
      setCopied(false);
      setCheckedSteps({});
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setCopied(false);
    setCheckedSteps({});

    issuesApi
      .generateFixPrompt(view, issue.id)
      .then((res) => {
        if (!cancelled) {
          setData(res);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof ApiError ? err.message : '生成修复提示词失败，请稍后重试',
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [issue, view]);

  useEffect(() => {
    if (!issue) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [issue, onClose]);

  if (!issue) {
    return null;
  }

  const handleCopy = async () => {
    if (!data?.prompt_markdown) return;
    const ok = await copyToClipboard(data.prompt_markdown);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  };

  const toggleStep = (idx: number) => {
    setCheckedSteps((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="AI 修复提示词"
        data-testid="fix-prompt-drawer"
        className="flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#18181b]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-zinc-800">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
              <h3 className="text-base font-semibold text-slate-900 dark:text-zinc-50">
                AI 修复提示词
              </h3>
            </div>
            <p className="mt-1 truncate text-xs text-slate-500 dark:text-zinc-400">
              {issue.title} · <span className="font-mono">{issue.file_path}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭抽屉"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {loading && (
            <div className="flex flex-col items-center justify-center py-16 text-sm text-slate-500 dark:text-zinc-400">
              <Loader2 className="mb-2 h-6 w-6 animate-spin text-indigo-500" />
              <span>正在生成结构化修复提示词...</span>
            </div>
          )}

          {error && !loading && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}

          {data && !loading && (
            <>
              {/* Metadata Badges + Copy Button */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                    {data.model}
                  </span>
                  <span
                    className={
                      data.is_fallback
                        ? 'rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400'
                        : 'rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400'
                    }
                  >
                    {data.is_fallback ? '确定性规则模板' : 'AI 模型生成'}
                  </span>
                  <span className="text-[11px] text-slate-400 dark:text-zinc-500">
                    {formatDateTime(data.generated_at)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleCopy}
                  data-testid="fix-prompt-copy-btn"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>一键复制</span>
                    </>
                  )}
                </button>
              </div>

              {/* Markdown Prompt Block */}
              <div>
                <div className="mb-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  结构化 Markdown 提示词
                </div>
                <pre
                  data-testid="fix-prompt-markdown"
                  className="max-h-[45vh] overflow-auto whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-800 dark:border-zinc-800 dark:bg-[#0d0d10] dark:text-zinc-200"
                >
                  {data.prompt_markdown}
                </pre>
              </div>

              {/* Verification Steps */}
              {Array.isArray(data.verification_steps) && data.verification_steps.length > 0 && (
                <div data-testid="fix-prompt-steps">
                  <div className="mb-2 text-xs font-semibold text-slate-700 dark:text-zinc-300">
                    验证步骤清单 ({data.verification_steps.length})
                  </div>
                  <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                    {data.verification_steps.map((step, idx) => (
                      <label
                        key={`${idx}-${step}`}
                        className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-700 dark:text-zinc-300"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(checkedSteps[idx])}
                          onChange={() => toggleStep(idx)}
                          className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 dark:border-zinc-600 dark:bg-zinc-800"
                        />
                        <span className={checkedSteps[idx] ? 'line-through opacity-60' : ''}>
                          {step}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
};
