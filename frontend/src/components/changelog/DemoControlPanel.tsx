import React, { useState } from 'react';
import { RotateCcw, Sliders, Sparkles, X } from 'lucide-react';
import { useStatus } from '../../contexts/StatusContext';

export const DemoControlPanel: React.FC = () => {
  const { simulatedRelease, triggerSimulatedRelease, resetSimulatedRelease } = useStatus();
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="fixed right-5 bottom-5 z-40 flex flex-col items-end gap-2">
      {expanded && (
        <div
          data-testid="demo-control-panel"
          className="w-72 rounded-xl border border-slate-200 bg-white p-4 shadow-xl dark:border-zinc-800 dark:bg-[#18181b]"
        >
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-zinc-50">
              <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
              <span>原型演示控制</span>
            </div>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              aria-label="收起演示面板"
              className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:text-zinc-500 dark:hover:bg-zinc-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <p className="mb-3 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">
            模拟平台发版并触发顶部更新提醒横幅，同时在更新日志时间线预览新版本。
          </p>

          <div className="space-y-2">
            <button
              type="button"
              data-testid="demo-release-minor"
              onClick={() => triggerSimulatedRelease('v0.5.3')}
              className={[
                'flex w-full items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium transition-colors',
                simulatedRelease?.version === 'v0.5.3'
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-300'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800',
              ].join(' ')}
            >
              <span>模拟小版本发版</span>
              <span className="font-mono text-[11px]">v0.5.3</span>
            </button>

            <button
              type="button"
              data-testid="demo-release-major"
              onClick={() => triggerSimulatedRelease('v0.6.0')}
              className={[
                'flex w-full items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium transition-colors',
                simulatedRelease?.version === 'v0.6.0'
                  ? 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:border-emerald-400 dark:bg-emerald-500/15 dark:text-emerald-300'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800',
              ].join(' ')}
            >
              <span>模拟大版本发版</span>
              <span className="font-mono text-[11px]">v0.6.0</span>
            </button>

            <button
              type="button"
              data-testid="demo-release-reset"
              onClick={resetSimulatedRelease}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>重置演示状态</span>
            </button>
          </div>
        </div>
      )}

      <button
        type="button"
        data-testid="demo-control-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 shadow-lg transition-all hover:border-indigo-300 hover:text-indigo-600 dark:border-zinc-700 dark:bg-[#18181b] dark:text-zinc-200 dark:hover:border-indigo-500/50 dark:hover:text-indigo-400"
      >
        <Sliders className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
        <span>原型演示控制</span>
      </button>
    </div>
  );
};
