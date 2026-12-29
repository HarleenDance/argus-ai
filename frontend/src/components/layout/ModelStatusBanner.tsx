import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AlertTriangle, KeyRound, Sparkles, X } from 'lucide-react';
import { useModelStatus } from '../../contexts/ModelStatusContext';
import { ModelOnboardingModal } from './ModelOnboardingModal';

const DISMISS_KEY = 'argus-model-banner-dismissed';

/**
 * Global amber banner shown whenever no usable AI model is configured.
 * Without it, new users run the whole pipeline in deterministic fallback
 * mode (placeholder scaffolds / rule-based review) and mistake the
 * degraded output for the product's real capability.
 */
export const ModelStatusBanner: React.FC = () => {
  const { unconfigured, loading } = useModelStatus();
  const navigate = useNavigate();
  const location = useLocation();
  const [dismissed, setDismissed] = useState(
    () => window.sessionStorage.getItem(DISMISS_KEY) === '1',
  );
  const [wizardOpen, setWizardOpen] = useState(false);

  if (loading || !unconfigured || dismissed) return null;
  // Already on the model configuration page — no need to nag there.
  if (location.pathname === '/models') return null;

  const handleDismiss = () => {
    window.sessionStorage.setItem(DISMISS_KEY, '1');
    setDismissed(true);
  };

  return (
    <>
    <div
      data-testid="model-status-banner"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-amber-300/60 bg-amber-50 px-4 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
    >
      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
      <span className="min-w-0 flex-1">
        <strong className="font-semibold">AI 模型未配置</strong>
        ——需求拆解、TDD 生成、AI 审查、AI 对话目前都在
        <strong className="font-semibold text-amber-700 dark:text-amber-200">降级模式</strong>
        运行（只会产出占位脚手架与规则化审查，不是产品的真实能力）。
      </span>
      <button
        type="button"
        onClick={() => setWizardOpen(true)}
        data-testid="model-onboarding-open-btn"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-500"
      >
        <Sparkles className="h-3.5 w-3.5" />
        30 秒接入向导（支持本机 Ollama）
      </button>
      <button
        type="button"
        onClick={() => navigate('/models')}
        data-testid="model-status-configure-btn"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-amber-500"
      >
        <KeyRound className="h-3.5 w-3.5" />
        立即配置模型
      </button>
      <button
        type="button"
        onClick={handleDismiss}
        title="本次会话内不再提示"
        className="shrink-0 rounded p-1 text-amber-500 transition-colors hover:bg-amber-100 dark:hover:bg-amber-500/20"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
    <ModelOnboardingModal open={wizardOpen} onClose={() => setWizardOpen(false)} />
    </>
  );
};
