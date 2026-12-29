import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Hand,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  APPROVAL_MODE_LIST,
  APPROVAL_MODE_MAP,
  type AgentApprovalMode,
} from '../../lib/agentApproval';

export interface ApprovalModePickerProps {
  mode: AgentApprovalMode;
  onChange: (next: AgentApprovalMode) => void;
  disabled?: boolean;
  testId?: string;
}

function ModeIcon({
  mode,
  className = 'h-4 w-4',
}: {
  mode: AgentApprovalMode;
  className?: string;
}) {
  if (mode === 'manual') return <Hand className={className} />;
  if (mode === 'auto') return <ShieldCheck className={className} />;
  return <ShieldAlert className={className} />;
}

export const ApprovalModePicker: React.FC<ApprovalModePickerProps> = ({
  mode,
  onChange,
  disabled = false,
  testId = 'sandbox-approval-trigger',
}) => {
  const [open, setOpen] = useState(false);
  const [showLearnMore, setShowLearnMore] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = APPROVAL_MODE_MAP[mode];
  const isFull = mode === 'full';
  const isAuto = mode === 'auto';

  return (
    <div className="relative shrink-0" ref={rootRef}>
      <button
        type="button"
        data-testid={testId}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        title={`沙盒审批策略：${current.label} — ${current.subtitle}`}
        className={[
          'inline-flex h-7 items-center gap-1 rounded-lg border px-1.5 text-[11px] font-medium transition-colors disabled:opacity-45',
          isFull
            ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 hover:bg-amber-500/15 dark:border-amber-500/35 dark:bg-amber-500/12 dark:text-amber-400'
            : isAuto
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
              : 'border-slate-200/90 bg-slate-100/70 text-slate-700 hover:bg-slate-200/70 dark:border-zinc-700/80 dark:bg-zinc-800/75 dark:text-zinc-200 dark:hover:bg-zinc-800',
        ].join(' ')}
      >
        <ModeIcon mode={mode} className="h-3.5 w-3.5 shrink-0" />
        <span className="whitespace-nowrap">{current.label}</span>
        {open ? (
          <ChevronUp className="h-3 w-3 shrink-0 opacity-70" />
        ) : (
          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
        )}
      </button>

      {open && (
        <div
          data-testid="sandbox-approval-menu"
          className="absolute bottom-full left-0 z-50 mb-2 w-[288px] overflow-hidden rounded-2xl border border-slate-200/90 bg-white p-2 shadow-2xl dark:border-zinc-700/90 dark:bg-[#1e2028]"
        >
          <div className="flex items-center justify-between px-2.5 pb-2 pt-1">
            <span className="text-[11.5px] font-medium text-slate-500 dark:text-zinc-400">
              如何批准 Agent 的操作？
            </span>
            <button
              type="button"
              onClick={() => setShowLearnMore((v) => !v)}
              className="text-[11px] text-slate-400 underline decoration-slate-300 underline-offset-2 transition-colors hover:text-slate-700 dark:text-zinc-400 dark:decoration-zinc-600 dark:hover:text-zinc-200"
            >
              {showLearnMore ? '收起说明' : '了解更多'}
            </button>
          </div>

          {showLearnMore && (
            <div className="mx-1.5 mb-2 rounded-xl border border-slate-200/80 bg-slate-50 px-2.5 py-2 text-[10.5px] leading-relaxed text-slate-600 dark:border-zinc-700/80 dark:bg-zinc-900/70 dark:text-zinc-300">
              <p className="font-medium text-slate-800 dark:text-zinc-100">沙盒与时光机双重防护</p>
              <p className="mt-1">
                所有自动或手动写入文件前都会写入 <span className="font-mono">Time-Machine</span> 检查点，随时可一键回滚；
                桌面端会同步更新 Electron 本地沙盒权限预设，系统级高危命令（如 <span className="font-mono">rm -rf /</span>）始终强制拦截。
              </p>
            </div>
          )}

          <div className="space-y-1">
            {APPROVAL_MODE_LIST.map((item) => {
              const active = item.id === mode;
              const fullItem = item.id === 'full';
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`sandbox-approval-option-${item.id}`}
                  onClick={() => {
                    onChange(item.id);
                    setOpen(false);
                  }}
                  className={[
                    'flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors',
                    active
                      ? 'bg-slate-100/95 dark:bg-white/[0.07]'
                      : 'hover:bg-slate-50 dark:hover:bg-white/[0.04]',
                  ].join(' ')}
                >
                  <span
                    className={[
                      'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
                      fullItem
                        ? 'text-amber-500 dark:text-amber-400'
                        : item.id === 'auto'
                          ? 'text-slate-700 dark:text-zinc-200'
                          : 'text-slate-700 dark:text-zinc-200',
                    ].join(' ')}
                  >
                    <ModeIcon mode={item.id} className="h-[18px] w-[18px]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div
                      className={[
                        'text-[13px] font-semibold leading-tight',
                        fullItem
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-slate-800 dark:text-zinc-100',
                      ].join(' ')}
                    >
                      {item.label}
                    </div>
                    <div
                      className={[
                        'mt-0.5 text-[11.5px] leading-snug',
                        fullItem
                          ? 'text-amber-600/85 dark:text-amber-400/80'
                          : 'text-slate-500 dark:text-zinc-400',
                      ].join(' ')}
                    >
                      {item.subtitle}
                    </div>
                  </div>
                  {active && (
                    <Check className="h-4 w-4 shrink-0 text-emerald-500 dark:text-emerald-400" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default ApprovalModePicker;
