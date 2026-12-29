import { useEffect, useState } from 'react';
import { getDesktopBridge, type SandboxPresetId } from './desktopBridge';

export type AgentApprovalMode = 'manual' | 'auto' | 'full';

export interface ApprovalModeMeta {
  id: AgentApprovalMode;
  label: string;
  subtitle: string;
  detail: string;
  desktopPreset: SandboxPresetId;
  requireCommandApproval: boolean;
}

export const APPROVAL_MODE_LIST: ApprovalModeMeta[] = [
  {
    id: 'manual',
    label: '手动审批',
    subtitle: '重要操作由你确认',
    detail: '文件写入与终端命令均在执行前展示预览卡片，由你逐条确认或拒绝。',
    desktopPreset: 'workspace-write',
    requireCommandApproval: true,
  },
  {
    id: 'auto',
    label: '自动审批',
    subtitle: '由 AI 审核，必要时再询问你',
    detail: '只读排查与测试命令（如 git status / pytest / tsc）自动放行；文件写入与高风险命令仍由你确认。',
    desktopPreset: 'workspace-write',
    requireCommandApproval: true,
  },
  {
    id: 'full',
    label: '完全访问',
    subtitle: '不经审批，直接在本机运行',
    detail: '自动记录 Time-Machine 快照后直接落盘修改与执行常规命令；依然保留系统级毁灭命令硬拦截。',
    desktopPreset: 'full-access',
    requireCommandApproval: false,
  },
];

export const APPROVAL_MODE_MAP: Record<AgentApprovalMode, ApprovalModeMeta> = {
  manual: APPROVAL_MODE_LIST[0],
  auto: APPROVAL_MODE_LIST[1],
  full: APPROVAL_MODE_LIST[2],
};

const STORAGE_KEY = 'argus_agent_approval_mode_v1';
const EVENT_NAME = 'argus:approval-mode-changed';

export function loadApprovalMode(): AgentApprovalMode {
  if (typeof window === 'undefined') return 'manual';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'manual' || raw === 'auto' || raw === 'full') return raw;
  } catch {
    // ignore storage failures
  }
  return 'manual';
}

export function saveApprovalMode(mode: AgentApprovalMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
    window.dispatchEvent(new CustomEvent<AgentApprovalMode>(EVENT_NAME, { detail: mode }));
  } catch {
    // ignore
  }
  const desktop = getDesktopBridge();
  if (desktop?.sandbox) {
    const meta = APPROVAL_MODE_MAP[mode];
    void desktop.sandbox
      .set({
        presetId: meta.desktopPreset,
        requireCommandApproval: meta.requireCommandApproval,
      })
      .catch(() => {});
  }
}

export function useAgentApprovalMode(): [AgentApprovalMode, (next: AgentApprovalMode) => void] {
  const [mode, setMode] = useState<AgentApprovalMode>(() => loadApprovalMode());

  useEffect(() => {
    const onCustom = (ev: Event) => {
      const next = (ev as CustomEvent<AgentApprovalMode>).detail;
      if (next === 'manual' || next === 'auto' || next === 'full') {
        setMode(next);
      }
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEY) setMode(loadApprovalMode());
    };
    window.addEventListener(EVENT_NAME, onCustom);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(EVENT_NAME, onCustom);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const update = (next: AgentApprovalMode) => {
    setMode(next);
    saveApprovalMode(next);
  };

  return [mode, update];
}

const HARD_DANGEROUS_PATTERNS: RegExp[] = [
  /\brm\s+-[a-z]*r[a-z]*f\s+\/(?:\s|$)/i,
  /\brm\s+-[a-z]*f[a-z]*r\s+\/(?:\s|$)/i,
  /\bformat\s+[a-z]:/i,
  /\bmkfs\./i,
  /\bdd\s+if=/i,
  /\b(shutdown|reboot|poweroff|halt)\b/i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  /\bcurl\b[^|]*\|\s*(sh|bash|powershell|pwsh)\b/i,
  /\biwr\b[^|]*\|\s*iex\b/i,
];

const SAFE_READONLY_OR_TEST_PREFIXES: RegExp[] = [
  /^git\s+(status|diff|log|branch|show|rev-parse)\b/i,
  /^(ls|dir|pwd|whoami|echo|cat|type|head|tail|wc|rg|grep|findstr|tree|which|where)\b/i,
  /^(pytest|python\s+-m\s+pytest|python3\s+-m\s+pytest|python\s+--version|node\s+-v|npm\s+-v)\b/i,
  /^(npm\s+(test|run\s+(test|lint|typecheck|check|build))|pnpm\s+(test|lint|build)|yarn\s+(test|lint|build))\b/i,
  /^(npx\s+tsc\s+--noEmit|tsc\s+--noEmit|ruff\s+check|flake8|mypy|eslint|go\s+test|cargo\s+(check|test))\b/i,
];

const SHELL_CHAIN_OR_REDIRECT = /[;&|`]|>>?|\$\(/;

export function isDestructiveCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  return HARD_DANGEROUS_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * In "auto" approval mode, safe read-only diagnostics and test commands can execute
 * without interrupting the user; mutating commands or chained shell expressions still
 * prompt for explicit confirmation.
 */
export function isSafeAutoCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed || isDestructiveCommand(trimmed)) return false;
  if (SHELL_CHAIN_OR_REDIRECT.test(trimmed)) return false;
  return SAFE_READONLY_OR_TEST_PREFIXES.some((re) => re.test(trimmed));
}
