import React, { useEffect, useState } from 'react';
import {
  Bot,
  HelpCircle,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Sparkles,
  X,
} from 'lucide-react';
import { agentsApi, ApiError } from '../../lib/api';
import type { AgentProfileItem, ViewMode } from '../../types';

const ICON_PRESETS = ['🤖', '🗄️', '☕', '🐍', '🎨', '🛡️', '🧪', '🛠️', '🏗️', '⚡', '📝', '🧠'];
const AUTO_SMART_GEN_KEY = 'argus_agent_auto_smart_gen_v1';

export interface CreateAgentModalProps {
  open: boolean;
  view: ViewMode;
  selectedProviderId?: string | null;
  onClose: () => void;
  onCreated: (profile: AgentProfileItem) => void;
}

export const CreateAgentModal: React.FC<CreateAgentModalProps> = ({
  open,
  view,
  selectedProviderId = null,
  onClose,
  onCreated,
}) => {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('🤖');
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [callableByOthers, setCallableByOthers] = useState(true);
  const [slug, setSlug] = useState('');
  const [whenToCall, setWhenToCall] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  // Smart-Generate sub-modal (Reference Image 5 overlay)
  const [smartGenOpen, setSmartGenOpen] = useState(false);
  const [smartGoal, setSmartGoal] = useState('');
  const [smartGoalExpanded, setSmartGoalExpanded] = useState(false);
  const [smartGenerating, setSmartGenerating] = useState(false);
  const [smartError, setSmartError] = useState<string | null>(null);
  const [defaultSmartGen, setDefaultSmartGen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem(AUTO_SMART_GEN_KEY) === '1';
  });

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSmartError(null);
    setIconPickerOpen(false);
    if (defaultSmartGen && !name.trim() && !systemPrompt.trim()) {
      setSmartGenOpen(true);
    }
  }, [open, defaultSmartGen, name, systemPrompt]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (smartGenOpen) setSmartGenOpen(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, smartGenOpen, onClose]);

  if (!open) return null;

  const toggleDefaultSmartGen = (checked: boolean) => {
    setDefaultSmartGen(checked);
    try {
      window.localStorage.setItem(AUTO_SMART_GEN_KEY, checked ? '1' : '0');
    } catch {
      // ignore
    }
  };

  const resetForm = () => {
    setName('');
    setIcon('🤖');
    setSystemPrompt('');
    setCallableByOthers(true);
    setSlug('');
    setWhenToCall('');
    setSmartGoal('');
    setError(null);
    setSmartError(null);
    setSmartGenOpen(false);
  };

  const handleSmartGenerate = async () => {
    const trimmed = smartGoal.trim();
    if (trimmed.length < 2 || smartGenerating) return;
    setSmartGenerating(true);
    setSmartError(null);
    try {
      const draft = await agentsApi.generateDraft(view, {
        goal: trimmed,
        provider_id: selectedProviderId,
      });
      setName(draft.name.slice(0, 20));
      setIcon(draft.icon || '🤖');
      setSystemPrompt(draft.system_prompt.slice(0, 10000));
      setSlug(draft.slug.slice(0, 50));
      setWhenToCall(draft.when_to_call || draft.description || '');
      setCallableByOthers(true);
      setSmartGenOpen(false);
    } catch (err) {
      setSmartError(err instanceof ApiError ? err.message : '智能生成失败，请稍后重试');
    } finally {
      setSmartGenerating(false);
    }
  };

  const canCreate =
    name.trim().length > 0 &&
    (!callableByOthers || whenToCall.trim().length > 0) &&
    !submitting;

  const handleCreate = async () => {
    if (!canCreate) return;
    setSubmitting(true);
    setError(null);
    try {
      const cleanName = name.trim().slice(0, 20);
      const fallbackPrompt =
        systemPrompt.trim() ||
        `你是专业智能体「${cleanName}」。${whenToCall.trim() ? `核心职责与调用场景：${whenToCall.trim()}。` : ''}请结合项目上下文给出准确、可执行、带验证依据的工程建议。`;
      const created = await agentsApi.create(view, {
        name: cleanName,
        icon: icon || '🤖',
        description: whenToCall.trim().slice(0, 255) || `${cleanName} 自定义专家智能体`,
        system_prompt: fallbackPrompt.slice(0, 10000),
        tools: ['sandbox_run'],
        slug: callableByOthers ? slug.trim().slice(0, 50) : '',
        callable_by_others: callableByOthers,
        when_to_call: callableByOthers ? whenToCall.trim().slice(0, 500) : '',
      });
      resetForm();
      onCreated(created);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建智能体失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="create-agent-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !smartGenOpen) onClose();
      }}
    >
      <div className="relative flex max-h-[90vh] w-full max-w-[660px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#171920]">
        {/* Header: 智能体 ? / 创建智能体   [✨ 智能生成] [×] */}
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4 dark:border-zinc-800/90">
          <div className="flex items-center gap-2 text-[15px] font-semibold">
            <span className="text-slate-400 dark:text-zinc-500">智能体</span>
            <button
              type="button"
              onClick={() => setHelpOpen((v) => !v)}
              title="了解自定义智能体与协同调用机制"
              className="text-slate-400 transition-colors hover:text-slate-600 dark:text-zinc-500 dark:hover:text-zinc-300"
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>
            <span className="text-slate-300 dark:text-zinc-600">/</span>
            <span className="text-slate-900 dark:text-zinc-50">创建智能体</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="create-agent-smart-gen-btn"
              onClick={() => setSmartGenOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-700 dark:border-zinc-700/90 dark:bg-zinc-800/80 dark:text-zinc-200 dark:hover:border-emerald-500/40 dark:hover:text-emerald-300"
            >
              <Sparkles className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
              <span>智能生成</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭创建智能体弹窗"
              className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Form Body */}
        <div className="argus-slim-scroll flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {helpOpen && (
            <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3.5 py-2.5 text-xs leading-relaxed text-indigo-800 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200">
              创建后的智能体会立即出现在 AI 工作区与智能对话的「自定义智能体」下拉分组中；在 AI 工作区选中后，会自动注入你的专属提示词并协同工作区文件/终端工具。
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}

          {/* Avatar Tile + Name Input */}
          <div className="flex items-start gap-4">
            <div className="relative shrink-0">
              <button
                type="button"
                data-testid="create-agent-icon-btn"
                onClick={() => setIconPickerOpen((v) => !v)}
                title="点击更换智能体头像图标"
                className="group relative flex h-[66px] w-[66px] items-center justify-center rounded-xl border border-slate-200 bg-slate-100 text-2xl transition-colors hover:border-emerald-500/50 dark:border-zinc-700/90 dark:bg-[#0d0e12]"
              >
                {icon === '🤖' ? (
                  <Bot className="h-8 w-8 text-slate-600 dark:text-zinc-300" />
                ) : (
                  <span>{icon}</span>
                )}
                <span className="absolute bottom-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/90 text-slate-500 shadow-sm dark:bg-zinc-800 dark:text-zinc-300">
                  <Pencil className="h-2.5 w-2.5" />
                </span>
              </button>

              {iconPickerOpen && (
                <div className="absolute left-0 top-full z-30 mt-1.5 grid w-48 grid-cols-6 gap-1 rounded-xl border border-slate-200 bg-white p-2 shadow-xl dark:border-zinc-700 dark:bg-[#1e2028]">
                  {ICON_PRESETS.map((ico) => (
                    <button
                      key={ico}
                      type="button"
                      onClick={() => {
                        setIcon(ico);
                        setIconPickerOpen(false);
                      }}
                      className={[
                        'flex h-7 w-7 items-center justify-center rounded-lg text-base transition-colors',
                        icon === ico
                          ? 'bg-emerald-500/20 ring-1 ring-emerald-500/50'
                          : 'hover:bg-slate-100 dark:hover:bg-zinc-800',
                      ].join(' ')}
                    >
                      {ico}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-zinc-200">
                名称 <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  data-testid="create-agent-name-input"
                  value={name}
                  maxLength={20}
                  onChange={(e) => setName(e.target.value.slice(0, 20))}
                  placeholder="请输入智能体名称"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2.5 pl-3.5 pr-12 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-zinc-700/80 dark:bg-[#13151b] dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-emerald-500/70"
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[11px] text-slate-400 dark:text-zinc-500">
                  {name.length}/20
                </span>
              </div>
            </div>
          </div>

          {/* Prompt Textarea */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-zinc-200">
              提示词
            </label>
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70 focus-within:border-emerald-500 focus-within:bg-white dark:border-zinc-700/80 dark:bg-[#13151b] dark:focus-within:border-emerald-500/70">
              <textarea
                data-testid="create-agent-prompt-input"
                value={systemPrompt}
                maxLength={10000}
                rows={promptExpanded ? 11 : 5}
                onChange={(e) => setSystemPrompt(e.target.value.slice(0, 10000))}
                placeholder="请输入智能体的角色、语气、工作流程、工具偏好及规则规范等。（选填）"
                className="argus-slim-scroll block w-full resize-none border-0 bg-transparent px-3.5 pb-1.5 pt-2.5 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
              <div className="flex items-center justify-end gap-2 px-3 pb-1.5 pt-0.5">
                <span className="font-mono text-[11px] text-slate-400 dark:text-zinc-500">
                  {systemPrompt.length}/10000
                </span>
                <button
                  type="button"
                  onClick={() => setPromptExpanded((v) => !v)}
                  title={promptExpanded ? '收起输入框' : '展开输入框'}
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                >
                  {promptExpanded ? (
                    <Minimize2 className="h-3 w-3" />
                  ) : (
                    <Maximize2 className="h-3 w-3" />
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Callable By Other Agents Section (Reference Image 5) */}
          <div>
            <div className="mb-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200">
              可被其他智能体调用
            </div>
            <div className="rounded-xl border border-slate-200/90 bg-slate-50/50 dark:border-zinc-800 dark:bg-[#13151b]">
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-800 dark:text-zinc-100">
                    可被其他智能体调用
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-500">
                    可被内置和自定义智能体调用，协同处理复杂任务
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={callableByOthers}
                  data-testid="create-agent-callable-toggle"
                  onClick={() => setCallableByOthers((v) => !v)}
                  className={[
                    'relative h-6 w-11 shrink-0 rounded-full transition-colors',
                    callableByOthers ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-zinc-700',
                  ].join(' ')}
                >
                  <span
                    className={[
                      'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all',
                      callableByOthers ? 'left-[22px]' : 'left-0.5',
                    ].join(' ')}
                  />
                </button>
              </div>

              {callableByOthers && (
                <div className="space-y-3.5 border-t border-slate-200/80 px-4 py-3.5 dark:border-zinc-800">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-zinc-200">
                      英文标识名
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        data-testid="create-agent-slug-input"
                        value={slug}
                        maxLength={50}
                        onChange={(e) =>
                          setSlug(e.target.value.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 50))
                        }
                        placeholder="被调用时的唯一英文标识名称，例如：project-analyzer"
                        className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-3.5 pr-12 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-zinc-700/80 dark:bg-[#171920] dark:text-zinc-100 dark:placeholder:text-zinc-500"
                      />
                      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[11px] text-slate-400 dark:text-zinc-500">
                        {slug.length}/50
                      </span>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-zinc-200">
                      何时调用 <span className="text-rose-500">*</span>
                    </label>
                    <textarea
                      data-testid="create-agent-when-input"
                      value={whenToCall}
                      maxLength={500}
                      rows={3}
                      onChange={(e) => setWhenToCall(e.target.value.slice(0, 500))}
                      placeholder="请描述其他智能体调用该智能体的合适场景和时机"
                      className="argus-slim-scroll w-full resize-none rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-zinc-700/80 dark:bg-[#171920] dark:text-zinc-100 dark:placeholder:text-zinc-500"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer Buttons */}
        <div className="flex items-center gap-2.5 border-t border-slate-100 px-6 py-3.5 dark:border-zinc-800/90">
          <button
            type="button"
            data-testid="create-agent-submit-btn"
            disabled={!canCreate}
            onClick={() => void handleCreate()}
            className="inline-flex min-w-[78px] items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 dark:bg-emerald-600 dark:hover:bg-emerald-500 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>创建</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-zinc-700/80 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            取消
          </button>
        </div>

        {/* Overlaid Sub-Modal: 智能生成智能体 (Reference Image 5 center card) */}
        {smartGenOpen && (
          <div
            data-testid="smart-generate-agent-modal"
            className="absolute inset-0 z-20 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !smartGenerating) setSmartGenOpen(false);
            }}
          >
            <div className="w-full max-w-[460px] rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-zinc-700/90 dark:bg-[#22252e]">
              <div className="flex items-center justify-between">
                <h3 className="text-[14px] font-semibold text-slate-900 dark:text-zinc-50">
                  智能生成智能体
                </h3>
                <button
                  type="button"
                  disabled={smartGenerating}
                  onClick={() => setSmartGenOpen(false)}
                  aria-label="关闭智能生成弹窗"
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {smartError && (
                <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                  {smartError}
                </div>
              )}

              <div className="mt-3.5 overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70 focus-within:border-emerald-500 dark:border-zinc-700 dark:bg-[#191b22]">
                <textarea
                  data-testid="smart-generate-goal-input"
                  value={smartGoal}
                  maxLength={10000}
                  rows={smartGoalExpanded ? 9 : 5}
                  disabled={smartGenerating}
                  onChange={(e) => setSmartGoal(e.target.value.slice(0, 10000))}
                  placeholder="请描述这个智能体应该做什么、什么时候应该用等等，尽量描述全面来获取更好的结果"
                  className="argus-slim-scroll block w-full resize-none border-0 bg-transparent px-3.5 pb-1.5 pt-2.5 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none disabled:opacity-60 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />
                <div className="flex items-center justify-end gap-2 px-3 pb-1.5 pt-0.5">
                  <span className="font-mono text-[11px] text-slate-400 dark:text-zinc-500">
                    {smartGoal.length}/10000
                  </span>
                  <button
                    type="button"
                    onClick={() => setSmartGoalExpanded((v) => !v)}
                    className="rounded p-0.5 text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-200"
                  >
                    {smartGoalExpanded ? (
                      <Minimize2 className="h-3 w-3" />
                    ) : (
                      <Maximize2 className="h-3 w-3" />
                    )}
                  </button>
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-zinc-300">
                  <input
                    type="checkbox"
                    checked={defaultSmartGen}
                    onChange={(e) => toggleDefaultSmartGen(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-emerald-500"
                  />
                  <span>默认开启智能生成</span>
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={smartGenerating}
                    onClick={() => setSmartGenOpen(false)}
                    className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    data-testid="smart-generate-submit-btn"
                    disabled={smartGenerating || smartGoal.trim().length < 2}
                    onClick={() => void handleSmartGenerate()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-emerald-400"
                  >
                    {smartGenerating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>{smartGenerating ? '生成中…' : '生成'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default CreateAgentModal;
