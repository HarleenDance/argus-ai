import React, { useEffect, useState } from 'react';
import { CheckCircle2, Cpu, FileCode2, Layers, Loader2, Sparkles, Terminal } from 'lucide-react';
import type { AiIdentityConfig } from '../../lib/aiIdentity';
import { AiAvatarBadge } from './AiAvatarBadge';

export interface ThinkingStageItem {
  key: string;
  label: string;
  detail?: string;
}

interface AiThinkingCardProps {
  identity: AiIdentityConfig;
  modelLabel?: string | null;
  /** Live pipeline phase index (0..3) if driven directly by real workflow hooks. */
  activeStageIndex?: number;
  /** Optional custom status text (e.g. active Agent tool name). */
  statusDetail?: string | null;
  /** Context badges to visualize what the AI is currently parsing. */
  contextBadges?: string[];
  /** Custom stages override (e.g. for code optimization / project analysis). */
  stages?: ThinkingStageItem[];
  compact?: boolean;
}

const DEFAULT_STAGES: ThinkingStageItem[] = [
  { key: 'context', label: '读取与解析上下文', detail: '汇聚对话历史、引用文件与附件信息' },
  { key: 'intent', label: '代码语义与意图拆解', detail: '识别修改边界、依赖关系与潜在风险' },
  { key: 'reasoning', label: '模型深度推理生成', detail: '实时推演最优方案与可执行代码' },
  { key: 'format', label: '组装结构化回复与 Diff', detail: '校验输出格式并准备高亮呈现' },
];

export const AiThinkingCard: React.FC<AiThinkingCardProps> = ({
  identity,
  modelLabel,
  activeStageIndex,
  statusDetail,
  contextBadges = [],
  stages = DEFAULT_STAGES,
  compact = false,
}) => {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const start = performance.now();
    const timer = window.setInterval(() => {
      setElapsedMs(Math.round(performance.now() - start));
    }, 100);
    return () => window.clearInterval(timer);
  }, []);

  // Derive smooth visual progression when caller doesn't supply a hard stage index:
  // stage 0 (0-0.7s) -> stage 1 (0.7-1.9s) -> stage 2 (stays in active model reasoning until reply arrives)
  const effectiveIndex =
    typeof activeStageIndex === 'number'
      ? Math.max(0, Math.min(stages.length - 1, activeStageIndex))
      : elapsedMs < 650
        ? 0
        : elapsedMs < 1850
          ? 1
          : 2;

  const elapsedSec = (elapsedMs / 1000).toFixed(1);

  return (
    <div
      data-testid="ai-thinking-card"
      className="flex items-start gap-2.5"
    >
      <AiAvatarBadge identity={identity} size={compact ? 'sm' : 'md'} pulsing />

      <div className="min-w-0 flex-1">
        {/* Top identity + timer row */}
        <div className="mb-1 flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
            {identity.name}
          </span>
          {modelLabel && (
            <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200/80 bg-indigo-50/80 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300">
              <Cpu className="h-2.5 w-2.5" />
              {modelLabel}
            </span>
          )}
          <span className="ml-auto inline-flex items-center gap-1 font-mono text-[10px] text-indigo-500 dark:text-indigo-400">
            <span className="flex h-3 items-end gap-[2px]">
              <span className="argus-wave-bar h-3 w-[2px] rounded-full bg-indigo-500" style={{ animationDelay: '0ms' }} />
              <span className="argus-wave-bar h-3 w-[2px] rounded-full bg-violet-500" style={{ animationDelay: '180ms' }} />
              <span className="argus-wave-bar h-3 w-[2px] rounded-full bg-sky-500" style={{ animationDelay: '360ms' }} />
            </span>
            {elapsedSec}s
          </span>
        </div>

        {/* Visual parsing glass card */}
        <div className="relative overflow-hidden rounded-2xl rounded-tl-sm border border-indigo-200/70 bg-gradient-to-br from-white via-indigo-50/35 to-sky-50/40 p-3 shadow-sm dark:border-indigo-500/25 dark:from-[#181924] dark:via-[#171829] dark:to-[#131926]">
          {/* Animated luminous sweep bar */}
          <div className="argus-ai-shimmer-bar mb-2.5 h-1 w-full rounded-full bg-indigo-100 dark:bg-indigo-950/80" />

          {/* Context chips */}
          {contextBadges.length > 0 && (
            <div className="mb-2.5 flex flex-wrap items-center gap-1">
              <span className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-400 dark:text-zinc-500">
                <Layers className="h-3 w-3 text-indigo-400" />
                正在解析
              </span>
              {contextBadges.slice(0, 5).map((badge, i) => (
                <span
                  key={`${badge}-${i}`}
                  className="inline-flex items-center gap-1 rounded-md border border-indigo-200/60 bg-white/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:border-indigo-500/20 dark:bg-zinc-900/70 dark:text-zinc-300"
                >
                  <FileCode2 className="h-2.5 w-2.5 text-indigo-500" />
                  <span className="max-w-[140px] truncate">{badge}</span>
                </span>
              ))}
            </div>
          )}

          {/* Visual parsing timeline */}
          <ol className="space-y-1.5">
            {stages.map((st, idx) => {
              const done = idx < effectiveIndex;
              const active = idx === effectiveIndex;
              return (
                <li
                  key={st.key}
                  className={[
                    'flex items-start gap-2 text-[11px] transition-opacity duration-300',
                    done
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : active
                        ? 'font-medium text-indigo-700 dark:text-indigo-300'
                        : 'text-slate-400 opacity-55 dark:text-zinc-500',
                  ].join(' ')}
                >
                  <span className="mt-0.5 shrink-0">
                    {done ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                    ) : active ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                    ) : (
                      <Sparkles className="h-3 w-3 text-slate-300 dark:text-zinc-600" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span>{st.label}</span>
                      {active && (
                        <span className="rounded bg-indigo-500/15 px-1 py-px text-[9.5px] font-normal text-indigo-600 dark:text-indigo-300">
                          进行中
                        </span>
                      )}
                    </div>
                    {active && (statusDetail || st.detail) && (
                      <div className="mt-0.5 flex items-center gap-1 truncate text-[10px] font-normal text-slate-500 dark:text-zinc-400">
                        {statusDetail && <Terminal className="h-2.5 w-2.5 shrink-0 text-sky-500" />}
                        <span className="truncate">{statusDetail || st.detail}</span>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </div>
  );
};

export default AiThinkingCard;
