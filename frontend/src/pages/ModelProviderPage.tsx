import React, { useCallback, useEffect, useState } from 'react';
import {
  Boxes,
  Check,
  CircleAlert,
  CircleCheck,
  Cpu,
  KeyRound,
  Loader2,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useModelStatus } from '../contexts/ModelStatusContext';
import { useView } from '../contexts/ViewContext';
import { ApiError, llmProvidersApi } from '../lib/api';
import { formatDateTime } from '../lib/utils';
import type { LLMProvider, LLMProviderActiveResponse } from '../types';

// ---------------------------------------------------------------------------
// Preset provider templates (cursor-byok style quick fill)
// ---------------------------------------------------------------------------

interface ProviderPreset {
  name: string;
  base_url: string;
  model: string;
  note: string;
}

const PRESETS: ProviderPreset[] = [
  { name: 'OpenAI', base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', note: '官方 API，需要 sk- 开头密钥' },
  { name: 'DeepSeek', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', note: '高性价比，国内直连' },
  { name: 'Kimi (Moonshot)', base_url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', note: '长上下文对话' },
  { name: '智谱 GLM', base_url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', note: '免费额度充足' },
  {
    name: 'Ollama 本地',
    base_url: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5-coder:7b',
    note: '本地免费离线推理，密钥留空',
  },
  { name: '自定义', base_url: '', model: '', note: '任意 OpenAI 兼容接口' },
];

interface ProviderForm {
  id: string | null;
  name: string;
  base_url: string;
  api_key: string;
  model: string;
  input_cost_per_1m: string;
  output_cost_per_1m: string;
}

const emptyForm: ProviderForm = {
  id: null,
  name: '',
  base_url: '',
  api_key: '',
  model: '',
  input_cost_per_1m: '0',
  output_cost_per_1m: '0',
};

export const ModelProviderPage: React.FC = () => {
  const { view } = useView();
  const { refreshModelStatus } = useModelStatus();

  const [providers, setProviders] = useState<LLMProvider[]>([]);
  const [active, setActive] = useState<LLMProviderActiveResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [form, setForm] = useState<ProviderForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [ollamaScanning, setOllamaScanning] = useState(false);
  const [ollamaAddingModel, setOllamaAddingModel] = useState<string | null>(null);
  const [ollamaResult, setOllamaResult] = useState<{
    reachable: boolean;
    base_url: string;
    openai_base_url: string;
    models: Array<{ name: string; size_gb: number; family: string; parameter_size: string }>;
    detail: string;
  } | null>(null);

  const flash = (msg: string) => {
    setMessage(msg);
    window.setTimeout(() => setMessage(null), 4000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [listRes, activeRes] = await Promise.all([
        llmProvidersApi.list(view),
        llmProvidersApi.active(view),
      ]);
      setProviders(listRes.items);
      setActive(activeRes);
      setError(null);
      // Keep the global model-status banner in sync (it disappears once a
      // usable provider exists).
      void refreshModelStatus();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载模型配置失败');
    } finally {
      setLoading(false);
    }
  }, [view, refreshModelStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleActivate = async (provider: LLMProvider) => {
    setActivatingId(provider.id);
    try {
      await llmProvidersApi.activate(view, provider.id);
      await load();
      flash(`已切换 AI 模型 → ${provider.name} · ${provider.model}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '切换失败');
    } finally {
      setActivatingId(null);
    }
  };

  const handleTest = async (provider: LLMProvider) => {
    setTestingId(provider.id);
    try {
      const res = await llmProvidersApi.test(view, provider.id);
      if (res.ok) {
        flash(`「${provider.name}」连接成功（${res.latency_ms}ms）：${res.detail}`);
      } else {
        setError(`「${provider.name}」连接失败：${res.detail}`);
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '测试连接失败');
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (provider: LLMProvider) => {
    if (!window.confirm(`确认删除模型配置「${provider.name}」？`)) return;
    try {
      await llmProvidersApi.remove(view, provider.id);
      await load();
      flash(`已删除「${provider.name}」`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除失败');
    }
  };

  const openCreate = (preset?: ProviderPreset) => {
    setError(null);
    setForm({
      ...emptyForm,
      name: preset && preset.name !== '自定义' ? preset.name : '',
      base_url: preset?.base_url ?? '',
      model: preset?.model ?? '',
    });
  };

  const openEdit = (provider: LLMProvider) => {
    setError(null);
    setForm({
      id: provider.id,
      name: provider.name,
      base_url: provider.base_url,
      api_key: '',
      model: provider.model,
      input_cost_per_1m: String(provider.input_cost_per_1m),
      output_cost_per_1m: String(provider.output_cost_per_1m),
    });
  };

  const handleDiscoverOllama = async () => {
    setOllamaScanning(true);
    setError(null);
    try {
      const res = await llmProvidersApi.discoverOllama(view);
      setOllamaResult(res);
      if (res.reachable && res.models.length > 0) {
        flash(`发现本机 Ollama 已安装 ${res.models.length} 个本地模型`);
      } else if (res.reachable) {
        flash('本机 Ollama 服务在线，但尚未拉取任何模型（可运行 ollama pull qwen2.5-coder:7b）');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '扫描本机 Ollama 失败');
    } finally {
      setOllamaScanning(false);
    }
  };

  const handleQuickAddOllama = async (modelName: string) => {
    if (!ollamaResult) return;
    setOllamaAddingModel(modelName);
    setError(null);
    try {
      const existing = providers.find(
        (p) => p.base_url.replace(/\/+$/, '') === ollamaResult.openai_base_url.replace(/\/+$/, '') && p.model === modelName,
      );
      if (existing) {
        await llmProvidersApi.activate(view, existing.id);
        await load();
        flash(`已直接切换至本机 Ollama 模型「${modelName}」`);
        return;
      }
      const created = await llmProvidersApi.create(view, {
        name: `Ollama · ${modelName}`,
        base_url: ollamaResult.openai_base_url,
        api_key: 'ollama',
        model: modelName,
        input_cost_per_1m: 0,
        output_cost_per_1m: 0,
        is_active: true,
      });
      if (!created.is_active) {
        await llmProvidersApi.activate(view, created.id);
      }
      await load();
      flash(`已一键接入并启用本机免费模型「${modelName}」`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '一键添加 Ollama 模型失败');
    } finally {
      setOllamaAddingModel(null);
    }
  };

  const handleSave = async () => {
    if (!form) return;
    if (!form.name.trim() || !form.base_url.trim() || !form.model.trim()) {
      setError('名称、Base URL、模型名均不能为空');
      return;
    }
    setSaving(true);
    try {
      if (form.id) {
        const payload: Record<string, unknown> = {
          name: form.name.trim(),
          base_url: form.base_url.trim(),
          model: form.model.trim(),
          input_cost_per_1m: Number(form.input_cost_per_1m) || 0,
          output_cost_per_1m: Number(form.output_cost_per_1m) || 0,
        };
        if (form.api_key.trim()) payload.api_key = form.api_key.trim();
        await llmProvidersApi.update(view, form.id, payload);
        flash(`已更新「${form.name}」`);
      } else {
        await llmProvidersApi.create(view, {
          name: form.name.trim(),
          base_url: form.base_url.trim(),
          api_key: form.api_key.trim(),
          model: form.model.trim(),
          input_cost_per_1m: Number(form.input_cost_per_1m) || 0,
          output_cost_per_1m: Number(form.output_cost_per_1m) || 0,
          is_active: providers.length === 0,
        });
        flash(providers.length === 0 ? `已添加并激活「${form.name}」` : `已添加「${form.name}」`);
      }
      setForm(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-900 dark:text-zinc-50">
            <Cpu className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            模型配置（BYOK）
          </h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
            自定义 OpenAI 兼容模型：对话、编辑器 AI、代码审查、终端 Agent 全部生效，密钥 Fernet 加密存储
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleDiscoverOllama()}
            disabled={ollamaScanning}
            data-testid="provider-discover-ollama-btn"
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
            title="自动探测本机 127.0.0.1:11434 运行中的 Ollama 离线模型"
          >
            {ollamaScanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Server className="h-3.5 w-3.5" />
            )}
            扫描本机 Ollama（免费离线）
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </button>
          <button
            type="button"
            onClick={() => openCreate()}
            data-testid="provider-add-btn"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            <Plus className="h-3.5 w-3.5" />
            添加模型
          </button>
        </div>
      </div>

      {/* Current effective model */}
      {active && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-50/60 px-4 py-3 dark:border-indigo-500/30 dark:bg-indigo-500/10">
          <Zap className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
          <span className="text-xs font-medium text-indigo-900 dark:text-indigo-200">
            当前生效模型
          </span>
          <span className="rounded-md border border-indigo-200 bg-white px-2 py-0.5 font-mono text-xs text-indigo-700 dark:border-indigo-500/30 dark:bg-zinc-900 dark:text-indigo-300">
            {active.model}
          </span>
          <span className="text-xs text-slate-500 dark:text-zinc-400">
            {active.source === 'user' ? `来自你的配置「${active.name}」` : '平台默认（环境变量 LLM_*）'}
          </span>
          {active.source === 'global' && (
            <span className="ml-auto rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
              未配置个人模型，AI 功能将走全局配置或降级引擎
            </span>
          )}
        </div>
      )}

      {message && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400">
          {error}
        </div>
      )}

      {/* Local Ollama Auto-Discovery Panel */}
      {ollamaResult && (
        <div
          data-testid="provider-ollama-result"
          className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 dark:border-emerald-500/30 dark:bg-emerald-500/5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-900 dark:text-emerald-200">
              <Server className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              本机 Ollama 自动发现（{ollamaResult.base_url}）
              <span
                className={[
                  'rounded-full px-2 py-0.5 text-[10px] font-medium',
                  ollamaResult.reachable
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                    : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
                ].join(' ')}
              >
                {ollamaResult.reachable ? `在线 · ${ollamaResult.models.length} 个模型` : '未检测到服务'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setOllamaResult(null)}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {!ollamaResult.reachable ? (
            <p className="mt-2 text-xs text-slate-600 dark:text-zinc-400">
              {ollamaResult.detail}。安装启动 Ollama 后运行{' '}
              <code className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[11px] dark:bg-zinc-800">
                ollama pull qwen2.5-coder:7b
              </code>{' '}
              即可零 API 费用离线运行 AI IDE。
            </p>
          ) : ollamaResult.models.length === 0 ? (
            <p className="mt-2 text-xs text-slate-600 dark:text-zinc-400">
              Ollama 服务已启动，但本机还没有已拉取的模型。可执行{' '}
              <code className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[11px] dark:bg-zinc-800">
                ollama pull qwen2.5-coder:7b
              </code>{' '}
              后重新扫描。
            </p>
          ) : (
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {ollamaResult.models.map((m) => (
                <div
                  key={m.name}
                  className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200/80 bg-white px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900"
                >
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs font-medium text-slate-800 dark:text-zinc-100">
                      {m.name}
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-zinc-400">
                      {[m.family, m.parameter_size, m.size_gb ? `${m.size_gb} GB` : ''].filter(Boolean).join(' · ') || '本地模型'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={ollamaAddingModel === m.name}
                    onClick={() => void handleQuickAddOllama(m.name)}
                    className="shrink-0 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {ollamaAddingModel === m.name ? '配置中...' : '一键启用'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Preset templates */}
      <div>
        <div className="mb-2 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
          预设模板（点击快速填表）
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {PRESETS.map((preset) => (
            <button
              key={preset.name}
              type="button"
              onClick={() => openCreate(preset)}
              title={preset.note}
              className="group flex flex-col gap-0.5 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-left transition-colors hover:border-indigo-300 hover:bg-indigo-50/50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/10"
            >
              <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200">
                {preset.name === 'Ollama 本地' ? (
                  <Server className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Boxes className="h-3.5 w-3.5 text-slate-400 group-hover:text-indigo-500 dark:text-zinc-500" />
                )}
                {preset.name}
              </span>
              <span className="truncate text-[10px] text-slate-400 dark:text-zinc-500">{preset.note}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Provider cards */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-12 text-sm text-slate-400 dark:border-zinc-800 dark:bg-[#18181b] dark:text-zinc-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          加载模型配置中...
        </div>
      ) : providers.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-300 bg-white py-12 text-slate-400 dark:border-zinc-700 dark:bg-[#18181b] dark:text-zinc-500">
          <KeyRound className="h-8 w-8" />
          <p className="text-sm">还没有模型配置，选择上方预设或点击「添加模型」开始</p>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {providers.map((provider) => (
            <div
              key={provider.id}
              data-testid={`provider-card-${provider.name}`}
              className={[
                'flex flex-col gap-3 rounded-xl border bg-white p-4 dark:bg-[#18181b]',
                provider.is_active
                  ? 'border-indigo-300 ring-1 ring-indigo-200 dark:border-indigo-500/50 dark:ring-indigo-500/20'
                  : 'border-slate-200 dark:border-zinc-800',
              ].join(' ')}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-50">
                      {provider.name}
                    </span>
                    {provider.is_active && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                        <Check className="h-3 w-3" />
                        使用中
                      </span>
                    )}
                  </div>
                  <div className="mt-1 truncate font-mono text-xs text-slate-500 dark:text-zinc-400">
                    {provider.model}
                  </div>
                </div>
                <div className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    onClick={() => openEdit(provider)}
                    title="编辑"
                    className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(provider)}
                    title="删除"
                    className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-zinc-500 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="space-y-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                <div className="flex items-center gap-1.5">
                  <Plug className="h-3 w-3 shrink-0" />
                  <span className="truncate font-mono">{provider.base_url}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <KeyRound className="h-3 w-3 shrink-0" />
                  <span className="font-mono">{provider.api_key_masked || '（无密钥）'}</span>
                </div>
                {provider.last_tested_at && (
                  <div className="flex items-center gap-1.5">
                    {provider.last_test_status === 'ok' ? (
                      <CircleCheck className="h-3 w-3 shrink-0 text-emerald-500" />
                    ) : (
                      <CircleAlert className="h-3 w-3 shrink-0 text-rose-500" />
                    )}
                    <span className="truncate" title={provider.last_test_detail}>
                      {provider.last_test_status === 'ok' ? '连接正常' : '连接失败'} ·{' '}
                      {formatDateTime(provider.last_tested_at)}
                    </span>
                  </div>
                )}
              </div>

              <div className="mt-auto flex items-center gap-2 border-t border-slate-100 pt-3 dark:border-zinc-800">
                <button
                  type="button"
                  disabled={!provider.is_active && (activatingId !== null || testingId !== null)}
                  onClick={() => void handleActivate(provider)}
                  className={[
                    'inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-colors',
                    provider.is_active
                      ? 'cursor-default bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                      : 'bg-indigo-600 text-white hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400',
                  ].join(' ')}
                >
                  {activatingId === provider.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Zap className="h-3 w-3" />
                  )}
                  {provider.is_active ? '当前使用' : '切换使用'}
                </button>
                <button
                  type="button"
                  disabled={testingId !== null}
                  onClick={() => void handleTest(provider)}
                  data-testid={`provider-test-${provider.name}`}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  {testingId === provider.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Plug className="h-3 w-3" />
                  )}
                  测试连接
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create / edit modal */}
      {form && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-zinc-800 dark:bg-[#18181b]">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                {form.id ? '编辑模型配置' : '添加模型配置'}
              </h2>
              <button
                type="button"
                onClick={() => setForm(null)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 dark:text-zinc-500 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">名称</label>
                <input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="例如 DeepSeek 旗舰 / 本地 Qwen"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
                  Base URL（OpenAI 兼容）
                </label>
                <input
                  value={form.base_url}
                  onChange={(e) => setForm({ ...form, base_url: e.target.value })}
                  placeholder="https://api.deepseek.com/v1"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
                  API Key {form.id && <span className="text-slate-400">（留空保持不变）</span>}
                </label>
                <input
                  type="password"
                  value={form.api_key}
                  onChange={(e) => setForm({ ...form, api_key: e.target.value })}
                  placeholder="sk-... （Ollama 本地可留空）"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">模型名</label>
                <input
                  value={form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  placeholder="deepseek-chat / gpt-4o-mini / qwen2.5-coder:7b"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
                    输入成本 /1M tokens ($)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.input_cost_per_1m}
                    onChange={(e) => setForm({ ...form, input_cost_per_1m: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
                    输出成本 /1M tokens ($)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.output_cost_per_1m}
                    onChange={(e) => setForm({ ...form, output_cost_per_1m: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </div>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setForm(null)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                data-testid="provider-save-btn"
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {form.id ? '保存修改' : '添加'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ModelProviderPage;
