import React from 'react';
import { NavLink } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpen,
  Brain,
  CheckSquare,
  ClipboardList,
  ClipboardCheck,
  Code2,
  Cpu,
  FileSearch,
  History,
  LayoutDashboard,
  Library,
  LifeBuoy,
  Lock,
  MessageSquare,
  Newspaper,
  Rocket,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Store,
  TerminalSquare,
  Trophy,
  UserCog,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import { CURRENT_VERSION } from '../../data/changelogData';
import { useView } from '../../contexts/ViewContext';

interface SidebarProps {
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenCommandPalette: () => void;
}

interface NavItem {
  to: string;
  label: string;
  testId: string;
  icon: React.FC<{ className?: string }>;
  end?: boolean;
}

const OVERVIEW_NAV: NavItem[] = [
  { to: '/', label: '工作台', testId: 'nav-link-dashboard', icon: LayoutDashboard, end: true },
  { to: '/projects', label: '项目空间', testId: 'nav-link-projects', icon: Users },
  { to: '/my-tasks', label: '我的待办', testId: 'nav-link-my-tasks', icon: CheckSquare },
  { to: '/handoffs', label: '交付验收', testId: 'nav-link-handoffs', icon: ClipboardCheck },
  { to: '/daily-reports', label: 'AI 日报', testId: 'nav-link-daily-reports', icon: Newspaper },
  { to: '/stats', label: '数据统计', testId: 'nav-link-stats', icon: BarChart3 },
];

// 从 0 到 1 的研发主流程：SDD 文档 → 需求 → 编码 → 审查 → 修复 → 部署 → 运维
const FLOW_NAV: NavItem[] = [
  { to: '/sdd', label: '⓪ SDD 文档工厂', testId: 'nav-link-sdd', icon: Wand2 },
  { to: '/requirements', label: '① 需求工厂', testId: 'nav-link-requirements', icon: ClipboardList },
  { to: '/workspace', label: '② AI 工作区', testId: 'nav-link-workspace', icon: Code2 },
  { to: '/reports', label: '③ 审查报告', testId: 'nav-link-reports', icon: FileSearch },
  { to: '/issues', label: '④ 问题中心', testId: 'nav-link-issues', icon: AlertTriangle },
  { to: '/deployments', label: '⑤ 部署管道', testId: 'nav-link-deployments', icon: Rocket },
  { to: '/ops', label: '⑥ 运维洞察', testId: 'nav-link-ops', icon: Activity },
  { to: '/terminal', label: '⑦ 智能终端', testId: 'nav-link-terminal', icon: TerminalSquare },
];

const ASSIST_NAV: NavItem[] = [
  { to: '/chat', label: '智能对话', testId: 'nav-link-chat', icon: MessageSquare },
  { to: '/instructions', label: '指令库', testId: 'nav-link-instructions', icon: Library },
  { to: '/skills', label: 'Skill 技能中心', testId: 'nav-link-skills', icon: Sparkles },
  { to: '/knowledge', label: '团队知识库', testId: 'nav-link-knowledge', icon: Brain },
  { to: '/market', label: '插件市场', testId: 'nav-link-market', icon: Store },
  { to: '/models', label: '模型配置 (BYOK)', testId: 'nav-link-models', icon: Cpu },
  { to: '/studio', label: '质量工作台', testId: 'nav-studio', icon: Brain },
  { to: '/arena', label: '模型竞技场', testId: 'nav-link-arena', icon: Trophy },
];

const HELP_NAV: NavItem[] = [
  { to: '/help', label: '帮助中心', testId: 'nav-link-help', icon: LifeBuoy },
  { to: '/guide', label: '使用指南', testId: 'nav-link-guide', icon: BookOpen },
  { to: '/changelog', label: '更新日志', testId: 'nav-link-changelog', icon: History },
  { to: '/settings', label: '个人设置', testId: 'nav-link-settings', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({
  mobileOpen,
  onCloseMobile,
  onOpenCommandPalette,
}) => {
  const { view, canSwitchAdmin, setView } = useView();

  const renderNavLink = (item: NavItem) => {
    const Icon = item.icon;
    return (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        data-testid={item.testId}
        onClick={onCloseMobile}
        className={({ isActive }) =>
          [
            'group relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors',
            isActive
              ? 'bg-slate-100 font-medium text-slate-900 dark:bg-zinc-800/80 dark:text-zinc-50'
              : 'text-slate-600 hover:bg-slate-100/70 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800/40 dark:hover:text-zinc-100',
          ].join(' ')
        }
      >
        {({ isActive }) => (
          <>
            {isActive && (
              <span
                aria-hidden="true"
                className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r bg-indigo-600 dark:bg-indigo-400"
              />
            )}
            <Icon
              className={
                isActive
                  ? 'h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400'
                  : 'h-4 w-4 shrink-0 text-slate-400 group-hover:text-slate-600 dark:text-zinc-500 dark:group-hover:text-zinc-300'
              }
            />
            <span className="truncate">{item.label}</span>
          </>
        )}
      </NavLink>
    );
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px] md:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}
      <aside
        data-testid="sidebar"
        className={[
          'h-full w-64 flex-col border-r border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#111113]',
          mobileOpen
            ? 'fixed inset-y-0 left-0 z-50 flex md:sticky md:top-0 md:h-screen md:shrink-0'
            : 'hidden md:sticky md:top-0 md:flex md:h-screen md:shrink-0',
        ].join(' ')}
      >
        {/* Brand Header */}
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 px-4 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-600 to-indigo-500 text-white shadow-sm">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
                Argus AI
              </span>
              <span className="rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                {CURRENT_VERSION}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="关闭侧边栏"
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100 md:hidden dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Links */}
        <div className="flex-1 overflow-y-auto px-2.5 py-3">
          <nav aria-label="主导航" className="space-y-0.5">
            {OVERVIEW_NAV.map(renderNavLink)}
          </nav>

          {canSwitchAdmin && (
            <nav aria-label="管理" className="mt-2 space-y-0.5">
              {renderNavLink({
                to: '/admin/users',
                label: '用户与安全',
                testId: 'nav-link-admin-users',
                icon: UserCog,
              })}
            </nav>
          )}

          <div className="mt-5 border-t border-slate-200 pt-4 dark:border-zinc-800">
            <div className="mb-1.5 flex items-center gap-1.5 px-3 text-[11px] font-medium tracking-wider text-indigo-500 dark:text-indigo-400 uppercase">
              研发流程
              <span className="rounded border border-indigo-200 px-1 py-0.5 text-[10px] font-medium text-indigo-600 dark:border-indigo-500/30 dark:text-indigo-400">
                0 → 1
              </span>
            </div>
            <nav aria-label="研发流程" className="space-y-0.5">
              {FLOW_NAV.map(renderNavLink)}
            </nav>
          </div>

          <div className="mt-4 border-t border-slate-200 pt-4 dark:border-zinc-800">
            <div className="mb-1.5 px-3 text-[11px] font-medium tracking-wider text-slate-400 uppercase dark:text-zinc-500">
              智能辅助
            </div>
            <nav aria-label="智能辅助" className="space-y-0.5">
              {ASSIST_NAV.map(renderNavLink)}
            </nav>
          </div>

          <div className="mt-4 border-t border-slate-200 pt-4 dark:border-zinc-800">
            <div className="mb-1.5 px-3 text-[11px] font-medium tracking-wider text-slate-400 uppercase dark:text-zinc-500">
              帮助与设置
            </div>
            <nav aria-label="帮助与设置" className="space-y-0.5">
              {HELP_NAV.map(renderNavLink)}
            </nav>
          </div>
        </div>

        {/* Footer Info */}
        <div className="shrink-0 space-y-2 border-t border-slate-200 px-4 py-3 dark:border-zinc-800">
          {/* Desktop >= lg static badge (TopBar houses primary switcher) */}
          <div className="hidden items-center justify-between text-xs text-slate-500 lg:flex dark:text-zinc-400">
            <span>当前视角</span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-700 dark:bg-zinc-800 dark:text-zinc-200">
              {view === 'admin' ? '管理视角' : '用户视角'}
            </span>
          </div>

          {/* Mobile & Tablet (< 1024px) interactive view switcher */}
          <div className="space-y-1.5 lg:hidden">
            <div className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
              当前视角
            </div>
            <div
              data-testid="sidebar-view-switcher"
              className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-700 dark:bg-zinc-800/80"
            >
              <button
                type="button"
                data-testid="sidebar-view-user-btn"
                onClick={() => setView('user')}
                className={[
                  'rounded-md px-2 py-1 text-xs font-medium transition-all',
                  view === 'user'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-900 dark:text-zinc-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200',
                ].join(' ')}
              >
                用户视角
              </button>
              <button
                type="button"
                data-testid="sidebar-view-admin-btn"
                disabled={!canSwitchAdmin}
                onClick={() => setView('admin')}
                title={canSwitchAdmin ? '切换至管理视角（全量数据）' : '仅管理员可切换管理视角'}
                className={[
                  'inline-flex items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-all',
                  !canSwitchAdmin
                    ? 'cursor-not-allowed text-slate-400 opacity-50 dark:text-zinc-500'
                    : view === 'admin'
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-900 dark:text-zinc-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200',
                ].join(' ')}
              >
                {!canSwitchAdmin && <Lock className="h-3 w-3" />}
                <span>管理视角</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            data-testid="sidebar-command-palette-trigger"
            onClick={() => {
              onCloseMobile();
              onOpenCommandPalette();
            }}
            className="flex w-full items-center justify-between rounded-md py-1 text-[11px] text-slate-500 transition-colors hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400"
          >
            <span className="inline-flex items-center gap-1.5">
              <Search className="h-3 w-3" />
              <span>快捷搜索面板</span>
            </span>
            <kbd className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
              Ctrl+K
            </kbd>
          </button>
        </div>
      </aside>
    </>
  );
};
