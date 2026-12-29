import {tr} from '../../lab/locale';
import React, { useEffect, useState } from 'react';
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
  Puzzle,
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
import {
  getDesktopBridge,
  openPluginPanelOverlay,
  type DesktopPluginSidebarEntry,
} from '../../lib/desktopBridge';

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
  { to: '/', label: tr("工作台","Dashboard"), testId: 'nav-link-dashboard', icon: LayoutDashboard, end: true },
  { to: '/projects', label: tr("项目空间","Projects"), testId: 'nav-link-projects', icon: Users },
  { to: '/my-tasks', label: tr("我的待办","My tasks"), testId: 'nav-link-my-tasks', icon: CheckSquare },
  { to: '/handoffs', label: tr("交付验收","Handoffs"), testId: 'nav-link-handoffs', icon: ClipboardCheck },
  { to: '/daily-reports', label: tr("AI 日报","AI reports"), testId: 'nav-link-daily-reports', icon: Newspaper },
  { to: '/stats', label: tr("数据统计","Statistics"), testId: 'nav-link-stats', icon: BarChart3 },
];

// 从 0 到 1 的研发主流程：SDD 文档 → 需求 → 编码 → 审查 → 修复 → 部署 → 运维
const FLOW_NAV: NavItem[] = [
  { to: '/sdd', label: tr("⓪ SDD 文档工厂","⓪ SDD studio"), testId: 'nav-link-sdd', icon: Wand2 },
  { to: '/requirements', label: tr("① 需求工厂","① Requirements"), testId: 'nav-link-requirements', icon: ClipboardList },
  { to: '/workspace', label: tr("② AI 工作区","② AI workspace"), testId: 'nav-link-workspace', icon: Code2 },
  { to: '/reports', label: tr("③ 审查报告","③ Reviews"), testId: 'nav-link-reports', icon: FileSearch },
  { to: '/issues', label: tr("④ 问题中心","④ Issues"), testId: 'nav-link-issues', icon: AlertTriangle },
  { to: '/deployments', label: tr("⑤ 部署管道","⑤ Deployments"), testId: 'nav-link-deployments', icon: Rocket },
  { to: '/ops', label: tr("⑥ 运维洞察","⑥ Operations"), testId: 'nav-link-ops', icon: Activity },
  { to: '/terminal', label: tr("⑦ 智能终端","⑦ Terminal"), testId: 'nav-link-terminal', icon: TerminalSquare },
];

const ASSIST_NAV: NavItem[] = [
  { to: '/chat', label: tr("智能对话","Chat"), testId: 'nav-link-chat', icon: MessageSquare },
  { to: '/instructions', label: tr("指令库","Instructions"), testId: 'nav-link-instructions', icon: Library },
  { to: '/skills', label: tr("Skill 技能中心","Skills"), testId: 'nav-link-skills', icon: Sparkles },
  { to: '/knowledge', label: tr("团队知识库","Team knowledge"), testId: 'nav-link-knowledge', icon: Brain },
  { to: '/market', label: tr("插件市场","Plugins"), testId: 'nav-link-market', icon: Store },
  { to: '/models', label: tr("模型配置 (BYOK)","Models (BYOK)"), testId: 'nav-link-models', icon: Cpu },
  { to: '/studio', label: tr("质量工作台","Quality workspace"), testId: 'nav-studio', icon: Brain },
  { to: '/arena', label: tr("模型竞技场","Arena"), testId: 'nav-link-arena', icon: Trophy },
];

const HELP_NAV: NavItem[] = [
  { to: '/help', label: tr("帮助中心","Help"), testId: 'nav-link-help', icon: LifeBuoy },
  { to: '/guide', label: tr("使用指南","Guide"), testId: 'nav-link-guide', icon: BookOpen },
  { to: '/changelog', label: tr("更新日志","Changelog"), testId: 'nav-link-changelog', icon: History },
  { to: '/settings', label: tr("个人设置","Settings"), testId: 'nav-link-settings', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({
  mobileOpen,
  onCloseMobile,
  onOpenCommandPalette,
}) => {
  const { view, canSwitchAdmin, setView } = useView();
  const desktop = getDesktopBridge();
  const [pluginEntries, setPluginEntries] = useState<DesktopPluginSidebarEntry[]>([]);

  useEffect(() => {
    if (!desktop) return;
    let mounted = true;
    const syncEntries = () => {
      void desktop.plugins.getSidebarEntries().then((items) => {
        if (mounted) setPluginEntries(items);
      });
    };
    syncEntries();
    const unsub = desktop.plugins.onChanged(() => syncEntries());
    return () => {
      mounted = false;
      unsub();
    };
  }, [desktop]);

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
            aria-label={tr("关闭侧边栏","Close sidebar")}
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100 md:hidden dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Links */}
        <div className="flex-1 overflow-y-auto px-2.5 py-3">
          <nav aria-label={tr("主导航","Main navigation")} className="space-y-0.5">
            {OVERVIEW_NAV.map(renderNavLink)}
          </nav>

          {canSwitchAdmin && (
            <nav aria-label={tr("管理","Admin")} className="mt-2 space-y-0.5">
              {renderNavLink({
                to: '/admin/users',
                label: tr("用户与安全","Users and security"),
                testId: 'nav-link-admin-users',
                icon: UserCog,
              })}
            </nav>
          )}

          <div className="mt-5 border-t border-slate-200 pt-4 dark:border-zinc-800">
            <div className="mb-1.5 flex items-center gap-1.5 px-3 text-[11px] font-medium tracking-wider text-indigo-500 dark:text-indigo-400 uppercase">
              {tr("研发流程","Development")}
              <span className="rounded border border-indigo-200 px-1 py-0.5 text-[10px] font-medium text-indigo-600 dark:border-indigo-500/30 dark:text-indigo-400">
                0 → 1
              </span>
            </div>
            <nav aria-label={tr("研发流程","Development")} className="space-y-0.5">
              {FLOW_NAV.map(renderNavLink)}
            </nav>
          </div>

          <div className="mt-4 border-t border-slate-200 pt-4 dark:border-zinc-800">
            <div className="mb-1.5 px-3 text-[11px] font-medium tracking-wider text-slate-400 uppercase dark:text-zinc-500">
              {tr("智能辅助","AI tools")}
            </div>
            <nav aria-label={tr("智能辅助","AI tools")} className="space-y-0.5">
              {ASSIST_NAV.map(renderNavLink)}
              {desktop &&
                renderNavLink({
                  to: '/desktop-plugins',
                  label: '桌面插件与环境',
                  testId: 'nav-link-desktop-plugins',
                  icon: Puzzle,
                })}
            </nav>
          </div>

          {desktop && pluginEntries.length > 0 && (
            <div className="mt-4 border-t border-slate-200 pt-4 dark:border-zinc-800">
              <div className="mb-1.5 px-3 text-[11px] font-medium tracking-wider text-emerald-600 uppercase dark:text-emerald-400">
                已挂载插件面板
              </div>
              <div className="space-y-1">
                {pluginEntries.map((entry) => (
                  <button
                    key={`${entry.pluginId}-${entry.panelPath}`}
                    type="button"
                    onClick={() => {
                      onCloseMobile();
                      openPluginPanelOverlay(entry);
                    }}
                    data-testid={`plugin-sidebar-${entry.pluginId}`}
                    className="flex w-full items-center gap-2.5 rounded-lg border border-indigo-200/70 bg-indigo-50/50 px-3 py-2 text-left text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100/70 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20"
                  >
                    <Puzzle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{entry.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4 border-t border-slate-200 pt-4 dark:border-zinc-800">
            <div className="mb-1.5 px-3 text-[11px] font-medium tracking-wider text-slate-400 uppercase dark:text-zinc-500">
              {tr("帮助与设置","Help and settings")}
            </div>
            <nav aria-label={tr("帮助与设置","Help and settings")} className="space-y-0.5">
              {HELP_NAV.map(renderNavLink)}
            </nav>
          </div>
        </div>

        {/* Footer Info */}
        <div className="shrink-0 space-y-2 border-t border-slate-200 px-4 py-3 dark:border-zinc-800">
          {/* Desktop >= lg static badge (TopBar houses primary switcher) */}
          <div className="hidden items-center justify-between text-xs text-slate-500 lg:flex dark:text-zinc-400">
            <span>{tr("当前视角","Current view")}</span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-700 dark:bg-zinc-800 dark:text-zinc-200">
              {view === 'admin' ? tr("管理视角","Admin view") : tr("用户视角","User view")}
            </span>
          </div>

          {/* Mobile & Tablet (< 1024px) interactive view switcher */}
          <div className="space-y-1.5 lg:hidden">
            <div className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
              {tr("当前视角","Current view")}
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
                {tr("用户视角","User view")}
              </button>
              <button
                type="button"
                data-testid="sidebar-view-admin-btn"
                disabled={!canSwitchAdmin}
                onClick={() => setView('admin')}
                title={canSwitchAdmin ? tr("切换至管理视角（全量数据）","Switch to admin view (all data)") : tr("仅管理员可切换管理视角","Only administrators can switch views")}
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
                <span>{tr("管理视角","Admin view")}</span>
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
              <span>{tr("快捷搜索面板","Quick search")}</span>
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
