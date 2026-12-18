import {
  IssueCategory,
  IssueSeverity,
  IssueStatus,
  ReviewSource,
  ReviewStatus,
  ReviewVerdict,
} from '../types';

export function toNumber(value: number | string | null | undefined, fallback = 0): number {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function formatUsd(value: number | string | null | undefined, decimals = 6): string {
  return `$${toNumber(value, 0).toFixed(decimals)}`;
}

export function formatScore(score: number | null | undefined): string {
  if (score === null || score === undefined || !Number.isFinite(score)) {
    return '--';
  }
  return String(Math.round(score));
}

export function formatDuration(ms: number | null | undefined): string {
  const num = toNumber(ms, 0);
  if (num <= 0) return '0 ms';
  if (num < 1000) return `${Math.round(num)} ms`;
  return `${(num / 1000).toFixed(2)} s`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
  });
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)} 天前`;
  return formatDateTime(iso);
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `argus-${crypto.randomUUID()}`;
  }
  return `argus-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function isActiveReviewStatus(status: ReviewStatus | string | null | undefined): boolean {
  return (
    status === 'pending' ||
    status === 'parsing' ||
    status === 'llm_review' ||
    status === 'persisting'
  );
}

export function getReviewStatusMeta(status: ReviewStatus | string | null | undefined): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'completed':
      return {
        label: '已完成',
        className:
          'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
      };
    case 'failed':
      return {
        label: '失败',
        className:
          'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
      };
    case 'parsing':
      return {
        label: 'Diff 解析中',
        className:
          'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
      };
    case 'llm_review':
      return {
        label: 'AI 审查中',
        className:
          'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
      };
    case 'persisting':
      return {
        label: '结果落库中',
        className:
          'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
      };
    default:
      return {
        label: '排队中',
        className:
          'bg-slate-100 text-slate-700 border-slate-200 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700',
      };
  }
}

export function getVerdictMeta(verdict: ReviewVerdict | string | null | undefined): {
  label: string;
  className: string;
} {
  switch (verdict) {
    case 'approve':
      return {
        label: '建议通过',
        className:
          'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
      };
    case 'request_changes':
      return {
        label: '建议修改',
        className:
          'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
      };
    case 'comment':
      return {
        label: '建议关注',
        className:
          'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
      };
    default:
      return {
        label: '待结论',
        className:
          'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
      };
  }
}

export function getSeverityMeta(severity: IssueSeverity | string): {
  label: string;
  className: string;
  barColor: string;
} {
  switch (severity) {
    case 'critical':
      return {
        label: '严重 (Critical)',
        className:
          'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
        barColor: 'bg-rose-500',
      };
    case 'high':
      return {
        label: '高危 (High)',
        className:
          'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-500/10 dark:text-orange-400 dark:border-orange-500/25',
        barColor: 'bg-orange-500',
      };
    case 'medium':
      return {
        label: '中等 (Medium)',
        className:
          'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
        barColor: 'bg-amber-500',
      };
    case 'low':
      return {
        label: '低危 (Low)',
        className:
          'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
        barColor: 'bg-sky-500',
      };
    default:
      return {
        label: '提示 (Info)',
        className:
          'bg-slate-100 text-slate-700 border-slate-200 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700',
        barColor: 'bg-slate-400 dark:bg-zinc-500',
      };
  }
}

export function getCategoryMeta(category: IssueCategory | string): {
  label: string;
  barColor: string;
} {
  switch (category) {
    case 'security':
      return { label: '安全漏洞 (Security)', barColor: 'bg-rose-500' };
    case 'bug':
      return { label: '逻辑缺陷 (Bug)', barColor: 'bg-orange-500' };
    case 'performance':
      return { label: '性能瓶颈 (Performance)', barColor: 'bg-amber-500' };
    case 'maintainability':
      return { label: '可维护性 (Maintainability)', barColor: 'bg-indigo-500' };
    case 'style':
      return { label: '代码规范 (Style)', barColor: 'bg-sky-500' };
    default:
      return { label: category, barColor: 'bg-slate-500' };
  }
}

export function getIssueStatusMeta(status: IssueStatus | string): {
  label: string;
  className: string;
} {
  if (status === 'resolved') {
    return {
      label: '已处理',
      className:
        'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
    };
  }
  return {
    label: '未处理',
    className:
      'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
  };
}

export function getSourceLabel(source: ReviewSource | string | undefined): string {
  if (source === 'github_webhook') return 'GitHub PR';
  if (source === 'pipeline') return '流水线送审';
  return '手动提交';
}

export function normalizeDistribution(
  raw: Record<string, number> | Array<Record<string, unknown>> | null | undefined,
): Record<string, number> {
  if (!raw) return {};
  if (Array.isArray(raw)) {
    const out: Record<string, number> = {};
    for (const item of raw) {
      const k = String(item.key ?? item.name ?? item.label ?? '');
      if (k) {
        out[k] = toNumber(item.count as number | string | undefined, 0);
      }
    }
    return out;
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = toNumber(v, 0);
  }
  return out;
}
