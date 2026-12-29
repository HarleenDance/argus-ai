import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Lock, LogOut, Menu, Moon, Search, Sun, X } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useStatus } from '../../contexts/StatusContext';
import { useTheme } from '../../contexts/ThemeContext';
import { useView } from '../../contexts/ViewContext';
import { NotificationBell } from './NotificationBell';
import { DesktopStatusMenu } from './DesktopStatusMenu';

interface TopBarProps {
  onOpenMobileSidebar: () => void;
  onOpenCommandPalette: () => void;
}

function getBreadcrumbs(pathname: string): string[] {
  if (pathname === '/') return ['Argus', '工作台'];
  if (pathname.startsWith('/reports/')) {
    const id = pathname.split('/')[2] || '';
    const shortId = id.length > 8 ? `${id.slice(0, 8)}…` : id;
    return ['Argus', '审查报告', `报告 #${shortId}`];
  }
  if (pathname.startsWith('/reports')) return ['Argus', '审查报告'];
  if (pathname.startsWith('/daily-reports')) return ['Argus', 'AI 日报'];
  if (pathname.startsWith('/instructions')) return ['Argus', '指令库'];
  if (pathname.startsWith('/my-tasks')) return ['Argus', '我的待办'];
  if (pathname.startsWith('/handoffs')) return ['Argus', '交付验收'];
  if (pathname.startsWith('/projects')) return ['Argus', '项目空间'];
  if (pathname.startsWith('/sdd')) return ['Argus', '研发流程', 'SDD 文档工厂'];
  if (pathname.startsWith('/requirements')) return ['Argus', '研发流程', '需求工厂'];
  if (pathname.startsWith('/workspace')) return ['Argus', '研发流程', 'AI 工作区'];
  if (pathname.startsWith('/issues')) return ['Argus', '问题中心'];
  if (pathname.startsWith('/deployments')) return ['Argus', '研发流程', '部署管道'];
  if (pathname.startsWith('/ops')) return ['Argus', '研发流程', '运维洞察'];
  if (pathname.startsWith('/terminal')) return ['Argus', '研发流程', '智能终端'];
  if (pathname.startsWith('/chat')) return ['Argus', '智能辅助', '智能对话'];
  if (pathname.startsWith('/skills')) return ['Argus', '智能辅助', 'Skill 技能中心'];
  if (pathname.startsWith('/knowledge')) return ['Argus', '智能辅助', '团队知识库'];
  if (pathname.startsWith('/market')) return ['Argus', '智能辅助', '插件市场'];
  if (pathname.startsWith('/models')) return ['Argus', '智能辅助', '模型配置 (BYOK)'];
  if (pathname.startsWith('/studio')) return ['Argus', '智能辅助', '质量工作台'];
  if (pathname.startsWith('/arena')) return ['Argus', '智能辅助', '模型竞技场'];
  if (pathname.startsWith('/stats')) return ['Argus', '数据统计'];
  if (pathname.startsWith('/admin/users')) return ['Argus', '管理', '用户与安全'];
  if (pathname.startsWith('/help')) return ['Argus', '帮助与设置', '帮助中心'];
  if (pathname.startsWith('/guide')) return ['Argus', '帮助与设置', '使用指南'];
  if (pathname.startsWith('/changelog')) return ['Argus', '帮助与设置', '更新日志'];
  if (pathname.startsWith('/settings')) return ['Argus', '帮助与设置', '个人设置'];
  if (pathname.startsWith('/desktop-plugins')) return ['Argus', '智能辅助', '桌面插件与环境'];
  return ['Argus'];
}

export const TopBar: React.FC<TopBarProps> = ({
  onOpenMobileSidebar,
  onOpenCommandPalette,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { view, canSwitchAdmin, setView, viewNotice, dismissViewNotice } = useView();
  const { running, activeCount, activeReviewIds } = useStatus();

  const breadcrumbs = getBreadcrumbs(location.pathname);
  const initials = (user?.display_name || user?.username || 'A')
    .trim()
    .slice(0, 2)
    .toUpperCase();

  const handleCapsuleClick = () => {
    if (running && activeReviewIds.length > 0) {
      navigate(`/reports/${activeReviewIds[0]}`);
    } else {
      navigate('/reports');
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm dark:border-zinc-800 dark:bg-[#111113]/95">
      <div className="flex h-14 items-center justify-between gap-2 px-3 sm:gap-3 sm:px-4 md:px-6">
        {/* Left: Mobile Menu + Breadcrumb */}
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            aria-label="打开导航菜单"
            className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 md:hidden dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <Menu className="h-4 w-4" />
          </button>

          <nav
            aria-label="面包屑"
            data-testid="topbar-breadcrumb"
            className="flex min-w-0 items-center gap-1.5 text-sm"
          >
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <React.Fragment key={`${crumb}-${idx}`}>
                  {idx > 0 && (
                    <span className="text-slate-300 dark:text-zinc-600">/</span>
                  )}
                  <span
                    className={
                      isLast
                        ? 'truncate font-medium text-slate-900 dark:text-zinc-50'
                        : 'truncate text-slate-500 dark:text-zinc-400'
                    }
                  >
                    {crumb}
                  </span>
                </React.Fragment>
              );
            })}
          </nav>
        </div>

        {/* Right Controls */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {/* Mobile Search Trigger (< 640px) */}
          <button
            type="button"
            onClick={onOpenCommandPalette}
            data-testid="mobile-command-palette-trigger"
            aria-label="打开快捷搜索"
            title="打开全局快捷搜索"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100 sm:hidden dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <Search className="h-4 w-4" />
          </button>

          {/* Ctrl+K Search Trigger */}
          <button
            type="button"
            onClick={onOpenCommandPalette}
            data-testid="command-palette-trigger"
            title="打开全局快捷搜索 (Ctrl+K / ⌘K)"
            className="hidden items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-500 transition-colors hover:border-slate-300 hover:bg-slate-100 sm:flex lg:px-2.5 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-600 dark:hover:bg-zinc-800"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">搜索...</span>
            <kbd className="hidden rounded border border-slate-200 bg-white px-1 py-0.5 font-mono text-[10px] text-slate-500 lg:inline dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
              Ctrl+K
            </kbd>
          </button>

          {/* Real-Time Status Capsule */}
          <button
            type="button"
            onClick={handleCapsuleClick}
            data-testid="status-capsule"
            className={
              running
                ? 'inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 transition-colors hover:bg-emerald-100 sm:gap-2 sm:px-3 sm:text-xs dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/20'
                : 'inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-200/70 sm:gap-2 sm:px-3 sm:text-xs dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-400 dark:hover:bg-zinc-800'
            }
          >
            {running ? (
              <span className="relative flex h-2 w-2" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
            ) : (
              <span
                aria-hidden="true"
                className="inline-flex h-2 w-2 rounded-full bg-slate-400 dark:bg-zinc-500"
              />
            )}
            <span className="whitespace-nowrap">
              {running ? 'AI 代码审查 · 运行中' : 'AI 代码审查 · 休眠'}
            </span>
            {running && activeCount > 1 && (
              <span className="rounded-full bg-emerald-600 px-1.5 py-0.2 font-mono text-[10px] text-white dark:bg-emerald-500">
                {activeCount}
              </span>
            )}
          </button>

          {/* View Switcher */}
          <div
            data-testid="view-switcher"
            className="hidden items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 lg:flex dark:border-zinc-700 dark:bg-zinc-800/80"
          >
            <button
              type="button"
              data-testid="view-user-btn"
              onClick={() => setView('user')}
              className={[
                'rounded-md px-2.5 py-1 text-xs font-medium transition-all',
                view === 'user'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-900 dark:text-zinc-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200',
              ].join(' ')}
            >
              用户视角
            </button>
            <button
              type="button"
              data-testid="view-admin-btn"
              disabled={!canSwitchAdmin}
              onClick={() => setView('admin')}
              title={canSwitchAdmin ? '切换至管理视角（全量数据）' : '仅管理员可切换管理视角'}
              className={[
                'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-all',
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

          {/* Desktop Mode & Runtime Menu (Electron only) */}
          <DesktopStatusMenu />

          {/* Theme Toggle */}
          <button
            type="button"
            onClick={toggleTheme}
            data-testid="theme-toggle"
            aria-label="切换亮暗主题"
            title={theme === 'dark' ? '切换至亮色主题' : '切换至暗色主题'}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-50"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          {/* Notification Bell (alert center) */}
          <NotificationBell />

          {/* User Avatar & 1-Click Logout */}
          <button
            type="button"
            onClick={logout}
            data-testid="user-avatar-logout"
            title="点击退出登录"
            aria-label="退出登录"
            className="group flex items-center gap-2 rounded-lg border border-slate-200 bg-white py-1 pr-2.5 pl-1.5 text-left transition-colors hover:border-rose-200 hover:bg-rose-50/70 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/10"
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-md bg-indigo-600 font-mono text-[11px] font-semibold text-white dark:bg-indigo-500">
              {initials}
            </span>
            <span className="hidden max-w-[110px] truncate text-xs font-medium text-slate-700 lg:inline dark:text-zinc-200">
              {user?.display_name || user?.username}
            </span>
            <span className="hidden rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 xl:inline dark:bg-zinc-800 dark:text-zinc-400">
              {user?.role === 'admin' ? 'admin' : 'user'}
            </span>
            <LogOut className="h-3.5 w-3.5 text-slate-400 transition-colors group-hover:text-rose-600 dark:text-zinc-500 dark:group-hover:text-rose-400" />
          </button>
        </div>
      </div>

      {/* View Permission Notice */}
      {viewNotice && (
        <div
          data-testid="view-forbidden-notice"
          className="flex items-center justify-between border-t border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800 md:px-6 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
        >
          <span>{viewNotice}</span>
          <button
            type="button"
            onClick={dismissViewNotice}
            aria-label="关闭提示"
            className="rounded p-0.5 hover:bg-amber-200/50 dark:hover:bg-amber-500/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </header>
  );
};
