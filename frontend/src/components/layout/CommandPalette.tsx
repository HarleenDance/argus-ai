import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Brain,
  CheckSquare,
  FileSearch,
  GitPullRequest,
  History,
  LayoutDashboard,
  Library,
  LifeBuoy,
  LogOut,
  Newspaper,
  Plus,
  Search,
  Settings,
  Shield,
  SunMoon,
  TerminalSquare,
  Users,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { useView } from '../../contexts/ViewContext';
import { issuesApi, reviewsApi } from '../../lib/api';
import { getSeverityMeta, getVerdictMeta } from '../../lib/utils';
import { ReviewIssue, ReviewSummary } from '../../types';

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  badge?: string;
  keywords?: string;
  icon: React.FC<{ className?: string }>;
  onSelect: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, onOpenChange }) => {
  const navigate = useNavigate();
  const { logout } = useAuth();
  const { toggleTheme } = useTheme();
  const { view, canSwitchAdmin, toggleView } = useView();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [reviews, setReviews] = useState<ReviewSummary[]>([]);
  const [issues, setIssues] = useState<ReviewIssue[]>([]);
  const [searching, setSearching] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  // Global Ctrl+K / Cmd+K shortcut & Escape when open
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Monaco binds Ctrl+K to inline editing. Avoid opening a second dialog over it.
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('.monaco-editor'))) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
        return;
      }
      if (open && e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [close, open, onOpenChange]);

  // Reset state & focus input when opened
  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setReviews([]);
      setIssues([]);
      window.setTimeout(() => {
        inputRef.current?.focus();
      }, 10);
    }
  }, [open]);

  // Debounced parallel search against reviews and issues
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setReviews([]);
      setIssues([]);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const [reviewRes, issueRes] = await Promise.allSettled([
          reviewsApi.list(view, { q: trimmed, limit: 5 }),
          issuesApi.list(view, { q: trimmed, limit: 5 }),
        ]);
        if (controller.signal.aborted) return;
        setReviews(reviewRes.status === 'fulfilled' ? reviewRes.value.items : []);
        setIssues(issueRes.status === 'fulfilled' ? issueRes.value.items : []);
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 220);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open, query, view]);

  const staticItems = useMemo<PaletteItem[]>(() => {
    const navItems: PaletteItem[] = [
      {
        id: 'nav-dashboard',
        group: '页面导航',
        label: '工作台',
        subtitle: '概览进度条、质量趋势与最近活动',
        keywords: 'dashboard home gongzuotai',
        icon: LayoutDashboard,
        onSelect: () => {
          navigate('/');
          close();
        },
      },
      {
        id: 'nav-submissions',
        group: '页面导航',
        label: '我的提交',
        subtitle: '在审查报告中筛选当前账号提交的记录',
        keywords: 'submissions mine tijiao',
        icon: GitPullRequest,
        onSelect: () => {
          navigate('/reports?mine=1');
          close();
        },
      },
      {
        id: 'nav-projects',
        group: '页面导航',
        label: '项目空间',
        subtitle: '共享需求、查看项目晨会和团队规范',
        keywords: 'projects team xiangmu chenhui tuandui',
        icon: Users,
        onSelect: () => {
          navigate('/projects');
          close();
        },
      },
      {
        id: 'nav-my-tasks',
        group: '页面导航',
        label: '我的待办',
        subtitle: '他人分配给我的任务：逾期提醒与完成状态更新',
        keywords: 'my tasks todo daiban assignments fenpei',
        icon: CheckSquare,
        onSelect: () => {
          navigate('/my-tasks');
          close();
        },
      },
      {
        id: 'nav-handoffs',
        group: '页面导航',
        label: '交付验收',
        subtitle: '逐条核对验收标准，提交凭证与复核意见',
        keywords: 'handoff delivery acceptance jiaofu yanshou',
        icon: CheckSquare,
        onSelect: () => {
          navigate('/handoffs');
          close();
        },
      },
      {
        id: 'nav-daily-reports',
        group: '页面导航',
        label: 'AI 日报 / 周报',
        subtitle: 'LLM 汇总当日研发活动，生成与导出结构化报告',
        keywords: 'report daily weekly ribao zhoubao huizong',
        icon: Newspaper,
        onSelect: () => {
          navigate('/daily-reports');
          close();
        },
      },
      {
        id: 'nav-instructions',
        group: '页面导航',
        label: '指令库',
        subtitle: '沉淀可复用提示词，聊天输入框一键插入',
        keywords: 'instruction library zhiling ku prompts custom',
        icon: Library,
        onSelect: () => {
          navigate('/instructions');
          close();
        },
      },
      {
        id: 'nav-reports',
        group: '页面导航',
        label: '审查报告',
        subtitle: '查看全部审查报告与 SSE 过程矩阵',
        keywords: 'reports reviews baogao',
        icon: FileSearch,
        onSelect: () => {
          navigate('/reports');
          close();
        },
      },
      {
        id: 'nav-issues',
        group: '页面导航',
        label: '问题中心',
        subtitle: '筛选问题、标记已处理与生成 AI 修复提示词',
        keywords: 'issues fix wenti',
        icon: AlertTriangle,
        onSelect: () => {
          navigate('/issues');
          close();
        },
      },
      {
        id: 'nav-knowledge',
        group: '页面导航',
        label: '团队知识库',
        subtitle: '规范 / 教训 / 模式，注入生成与审查提示词',
        keywords: 'knowledge zhishi lessons standards',
        icon: Brain,
        onSelect: () => {
          navigate('/knowledge');
          close();
        },
      },
      {
        id: 'nav-stats',
        group: '页面导航',
        label: '数据统计',
        subtitle: '累计审查数、评分分布与 Token 成本',
        keywords: 'stats metrics tongji',
        icon: BarChart3,
        onSelect: () => {
          navigate('/stats');
          close();
        },
      },
      {
        id: 'nav-terminal',
        group: '页面导航',
        label: '智能终端',
        subtitle: 'SSH Web 终端、AI Agent、智能补全与语音命令',
        keywords: 'terminal ssh zhinneng chaterm',
        icon: TerminalSquare,
        onSelect: () => {
          navigate('/terminal');
          close();
        },
      },
      {
        id: 'nav-help',
        group: '页面导航',
        label: '帮助中心',
        subtitle: '快速上手、核心概念、最佳实践与 FAQ',
        keywords: 'help faq bangzhu',
        icon: LifeBuoy,
        onSelect: () => {
          navigate('/help');
          close();
        },
      },
      {
        id: 'nav-guide',
        group: '页面导航',
        label: '使用指南',
        subtitle: 'Diff 预处理规则、SSE 与 GitHub Webhook 文档',
        keywords: 'guide docs zhinan',
        icon: BookOpen,
        onSelect: () => {
          navigate('/guide');
          close();
        },
      },
      {
        id: 'nav-changelog',
        group: '页面导航',
        label: '更新日志',
        subtitle: '版本发布历史与原型演示控制',
        keywords: 'changelog release rizhi',
        icon: History,
        onSelect: () => {
          navigate('/changelog');
          close();
        },
      },
      {
        id: 'nav-settings',
        group: '页面导航',
        label: '个人设置',
        subtitle: '个人资料、主题偏好与外部集成状态',
        keywords: 'settings profile shezhi',
        icon: Settings,
        onSelect: () => {
          navigate('/settings');
          close();
        },
      },
    ];

    const actionItems: PaletteItem[] = [
      {
        id: 'action-new-review',
        group: '快捷操作',
        label: '新建代码审查',
        subtitle: '粘贴 git diff 或选用预设快速发起 AI 审查',
        keywords: 'new review create xinjian',
        icon: Plus,
        onSelect: () => {
          navigate('/reports?new=1');
          close();
        },
      },
      {
        id: 'action-toggle-theme',
        group: '快捷操作',
        label: '切换亮 / 暗主题',
        subtitle: '即时切换控制台亮色或暗色外观',
        keywords: 'theme dark light zhuti',
        icon: SunMoon,
        onSelect: () => {
          toggleTheme();
          close();
        },
      },
    ];

    if (canSwitchAdmin) {
      actionItems.push({
        id: 'action-toggle-view',
        group: '快捷操作',
        label: `切换至${view === 'admin' ? '用户视角' : '管理视角'}`,
        subtitle: '在个人数据与全量管理数据视角间切换',
        keywords: 'view admin user shijiao',
        icon: Shield,
        onSelect: () => {
          toggleView();
          close();
        },
      });
    }

    actionItems.push({
      id: 'action-logout',
      group: '快捷操作',
      label: '退出登录',
      subtitle: '清除当前会话并返回登录页',
      keywords: 'logout exit tuichu',
      icon: LogOut,
      onSelect: () => {
        close();
        logout();
      },
    });

    return [...navItems, ...actionItems];
  }, [canSwitchAdmin, close, logout, navigate, toggleTheme, toggleView, view]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const filteredStatic = q
      ? staticItems.filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            (item.subtitle && item.subtitle.toLowerCase().includes(q)) ||
            (item.keywords && item.keywords.toLowerCase().includes(q)),
        )
      : staticItems;

    const reviewItems: PaletteItem[] = reviews.map((rev) => ({
      id: `review-${rev.id}`,
      group: '审查报告',
      label: rev.title,
      subtitle: `${rev.repo_name || '默认仓库'} · ${rev.branch || 'main'}`,
      badge: getVerdictMeta(rev.verdict).label,
      icon: FileSearch,
      onSelect: () => {
        navigate(`/reports/${rev.id}`);
        close();
      },
    }));

    const issueItems: PaletteItem[] = issues.map((iss) => ({
      id: `issue-${iss.id}`,
      group: '问题中心',
      label: iss.title,
      subtitle: `${iss.file_path}${iss.line_number ? `:${iss.line_number}` : ''}`,
      badge: getSeverityMeta(iss.severity).label.split(' ')[0],
      icon: AlertTriangle,
      onSelect: () => {
        navigate(`/reports/${iss.review_id}`);
        close();
      },
    }));

    return [...filteredStatic, ...reviewItems, ...issueItems];
  }, [close, issues, navigate, query, reviews, staticItems]);

  useEffect(() => {
    setActiveIndex(0);
  }, [allItems.length, query]);

  // Keep active item visible inside scrollable list
  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-palette-index="${activeIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (allItems.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % allItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + allItems.length) % allItems.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = allItems[activeIndex];
      target?.onSelect();
    }
  };

  if (!open) {
    return null;
  }

  const groups: string[] = [];
  for (const item of allItems) {
    if (!groups.includes(item.group)) {
      groups.push(item.group);
    }
  }

  let runningIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[12vh] backdrop-blur-[1px]"
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局快捷搜索与页面跳转"
        data-testid="command-palette-modal"
        className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#18181b]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="flex items-center gap-2.5 border-b border-slate-200 px-4 py-3 dark:border-zinc-800">
          <Search className="h-4 w-4 shrink-0 text-slate-400 dark:text-zinc-500" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            data-testid="command-palette-input"
            placeholder="搜索页面、操作、审查报告或代码问题..."
            className="w-full bg-transparent text-sm text-slate-900 placeholder-slate-400 focus:outline-none dark:text-zinc-50 dark:placeholder-zinc-500"
          />
          {searching && (
            <span className="shrink-0 text-[11px] text-slate-400 dark:text-zinc-500">
              搜索中...
            </span>
          )}
          <kbd className="shrink-0 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div ref={listRef} className="max-h-80 overflow-y-auto p-2">
          {allItems.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500 dark:text-zinc-400">
              未找到匹配「{query}」的页面、报告或问题
            </div>
          ) : (
            groups.map((group) => (
              <div key={group} className="mb-2 last:mb-0">
                <div className="px-2.5 py-1 text-[11px] font-medium text-slate-400 dark:text-zinc-500">
                  {group}
                </div>
                <div className="space-y-0.5">
                  {allItems
                    .filter((item) => item.group === group)
                    .map((item) => {
                      runningIndex += 1;
                      const currentIdx = runningIndex;
                      const isActive = currentIdx === activeIndex;
                      const Icon = item.icon;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-palette-index={currentIdx}
                          data-testid={`command-palette-item-${item.id}`}
                          onMouseEnter={() => setActiveIndex(currentIdx)}
                          onClick={item.onSelect}
                          className={[
                            'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                            isActive
                              ? 'bg-indigo-50 text-indigo-900 dark:bg-indigo-500/15 dark:text-indigo-200'
                              : 'text-slate-700 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-zinc-800/60',
                          ].join(' ')}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <Icon
                              className={
                                isActive
                                  ? 'h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400'
                                  : 'h-4 w-4 shrink-0 text-slate-400 dark:text-zinc-500'
                              }
                            />
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium">{item.label}</div>
                              {item.subtitle && (
                                <div className="truncate text-xs text-slate-500 dark:text-zinc-400">
                                  {item.subtitle}
                                </div>
                              )}
                            </div>
                          </div>
                          {item.badge && (
                            <span className="shrink-0 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                              {item.badge}
                            </span>
                          )}
                        </button>
                      );
                    })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2 text-[11px] text-slate-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
          <div className="flex items-center gap-3">
            <span>↑↓ 选择</span>
            <span>↵ 确认</span>
            <span>ESC 关闭</span>
          </div>
          <span className="font-mono">Argus Command Palette</span>
        </div>
      </div>
    </div>
  );
};
