import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Loader2, RefreshCw, Server, Sparkles, X } from 'lucide-react';
import { useModelStatus } from '../../contexts/ModelStatusContext';
import { useView } from '../../contexts/ViewContext';
import { ApiError, llmProvidersApi } from '../../lib/api';

interface ModelOnboardingModalProps {
  open: boolean;
  onClose: () => void;
}

const QUICK_PRESETS = [
  { name: 'DeepSeek', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { name: 'OpenAI', base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { name: 'Kimi', base_url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { name: '智谱 GLM', base_url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
];

export const ModelOnboardingModal: React.FC<ModelOnboardingModalProps> = ({ open, onClose }) => {
  const { view } = useView();
  const { refreshModelStatus } = useModelStatus();
  const [tab, setTab] = useState<'ollama' | 'api'>('ollama');
  const [scanning, setScanning] = useState(false);
  const [ollamaData, setOllamaData] = useState<{
    reachable: boolean;
    base_url: string;
    openai_base_url: string;
    models: Array<{ name: string; size_gb: number; family: string; parameter_size: string }>;
    detail: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('DeepSeek');
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [model, setModel] = useState('deepseek-chat');
  const [apiKey, setApiKey] = useState('');

  const scanOllama = useCallback(async () => {
    setScanning(true);
    setError(null);
    try {
      const res = await llmProvidersApi.discoverOllama(view);
      setOllamaData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '探测本机 Ollama 失败');
    } finally {
      setScanning(false);
    }
  }, [view]);

  useEffect(() => {
    if (open) {
      setError(null);
      void scanOllama();
    }
  }, [open, scanOllama]);

  if (!open) return null;

  const activateOllamaModel = async (modelName: string) => {
    if (!ollamaData || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await llmProvidersApi.create(view, {
        name: `Ollama · ${modelName}`,
        base_url: ollamaData.openai_base_url,
        api_key: 'ollama',
        model: modelName,
        input_cost_per_1m: 0,
        output_cost_per_1m: 0,
        is_active: true,
      });
      if (!created.is_active) {
        await llmProvidersApi.activate(view, created.id);
      }
      await refreshModelStatus();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '启用 Ollama 模型失败');
    } finally {
      setBusy(false);
    }
  };

  const saveApiKey = async () => {
    if (!name.trim() || !baseUrl.trim() || !model.trim() || !apiKey.trim()) {
      setError('请完整填写名称、Base URL、模型名与 API Key');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await llmProvidersApi.create(view, {
        name: name.trim(),
        base_url: baseUrl.trim(),
        api_key: apiKey.trim(),
        model: model.trim(),
        input_cost_per_1m: 0,
        output_cost_per_1m: 0,
        is_active: true,
      });
      if (!created.is_active) {
        await llmProvidersApi.activate(view, created.id);
      }
      await refreshModelStatus();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存模型配置失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onClick={onClose}
      data-testid="model-onboarding-modal"
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-[#14151a]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-zinc-800">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-zinc-50">
              <Sparkles className="h-4 w-4 text-indigo-500" />
              30 秒快速接入 AI 模型（解锁完整 IDE 与研发闭环）
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
              密钥使用 Fernet 本地加密落库，支持零费用本机 Ollama 离线模型或任意 OpenAI 兼容接口
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode tabs */}
        <div className="flex gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
          <button
            type="button"
            onClick={() => setTab('ollama')}
            data-testid="onboarding-tab-ollama"
            className={[
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
              tab === 'ollama'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-600 hover:bg-slate-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800',
            ].join(' ')}
          >
            <Server className="h-3.5 w-3.5" />
            方式一：本机 Ollama（免费离线）
          </button>
          <button
            type="button"
            onClick={() => setTab('api')}
            data-testid="onboarding-tab-api"
            className={[
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
              tab === 'api'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 hover:bg-slate-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800',
            ].join(' ')}
          >
            <KeyRound className="h-3.5 w-3.5" />
            方式二：填写 API Key（DeepSeek / OpenAI 等）
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}

          {tab === 'ollama' ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-medium text-slate-700 dark:text-zinc-200">
                  自动探测本机 <code className="font-mono">http://127.0.0.1:11434</code>
                </span>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => void scanOllama()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300"
                >
                  {scanning ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  重新扫描
                </button>
              </div>

              {scanning && !ollamaData ? (
                <div className="flex items-center justify-center gap-2 py-8 text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  正在检测本机 Ollama 服务...
                </div>
              ) : ollamaData?.reachable && ollamaData.models.length > 0 ? (
                <div className="grid max-h-56 gap-2 overflow-y-auto sm:grid-cols-2">
                  {ollamaData.models.map((m) => (
                    <div
                      key={m.name}
                      className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/40 p-2.5 dark:border-emerald-500/30 dark:bg-emerald-500/5"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-mono font-semibold text-slate-800 dark:text-zinc-100">
                          {m.name}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {[m.family, m.parameter_size, m.size_gb ? `${m.size_gb}GB` : ''].filter(Boolean).join(' · ') || '本地模型'}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void activateOllamaModel(m.name)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        启用
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4 text-slate-600 dark:border-zinc-700 dark:bg-zinc-900/50 dark:text-zinc-400">
                  <div className="font-medium text-slate-800 dark:text-zinc-200">
                    {ollamaData?.reachable ? '本机 Ollama 在线，但尚未拉取模型' : '当前未检测到本机运行的 Ollama'}
                  </div>
                  <p className="leading-relaxed">
                    若想免费离线使用：安装 Ollama 后在终端执行{' '}
                    <code className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[11px] dark:bg-zinc-800">
                      ollama pull qwen2.5-coder:7b
                    </code>
                    ，然后点右上角「重新扫描」；或直接切换到「方式二」填写云端 API Key。
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {QUICK_PRESETS.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => {
                      setName(p.name);
                      setBaseUrl(p.base_url);
                      setModel(p.model);
                    }}
                    className={[
                      'rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                      name === p.name
                        ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300',
                    ].join(' ')}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-500">配置名称</label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-500">模型 ID</label>
                  <input
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">OpenAI 兼容 Base URL</label>
                <input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">API Key（本地加密存储）</label>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900"
                />
              </div>
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void saveApiKey()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  保存并立即激活
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-5 py-3 text-[11px] text-slate-500 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
          <span>之后随时可在左侧「模型配置」中切换多个云端或本地模型</span>
          <button
            type="button"
            onClick={onClose}
            className="font-medium text-slate-600 hover:text-slate-900 dark:text-zinc-300 dark:hover:text-white"
          >
            暂不配置，先体验
          </button>
        </div>
      </div>
    </div>
  );
};
