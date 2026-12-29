import React, { Suspense, useEffect, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { CommandPalette } from './CommandPalette';
import { ModelStatusBanner } from './ModelStatusBanner';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { UpdateBanner } from './UpdateBanner';
import { PluginOverlayHost } from './PluginOverlayHost';

export const AppShell: React.FC = () => {
  const location = useLocation();
  const { user } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pwBannerDismissed, setPwBannerDismissed] = useState(false);
  const isLocalHost =
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
  const showPublicDefaultPwWarning =
    Boolean(user?.using_default_password) && !isLocalHost && !pwBannerDismissed;
  const [ideFocus, setIdeFocus] = useState<boolean>(() => {
    try {
      return localStorage.getItem('argus-ide-focus') === '1';
    } catch {
      return false;
    }
  });

  const isWorkspaceRoute = location.pathname.startsWith('/workspace');
  const hideOuterSidebar = isWorkspaceRoute && ideFocus;

  useEffect(() => {
    const onFocusToggle = (ev: Event) => {
      const next = Boolean((ev as CustomEvent<boolean>).detail);
      setIdeFocus(next);
      try {
        localStorage.setItem('argus-ide-focus', next ? '1' : '0');
      } catch {
        // ignore
      }
    };
    window.addEventListener('argus:ide-focus-mode', onFocusToggle);
    return () => window.removeEventListener('argus:ide-focus-mode', onFocusToggle);
  }, []);

  return (
    <div
      className={[
        'flex bg-slate-50 text-slate-900 dark:bg-[#09090b] dark:text-zinc-50',
        isWorkspaceRoute ? 'h-screen overflow-hidden' : 'min-h-screen',
      ].join(' ')}
    >
      {!hideOuterSidebar && (
        <Sidebar
          mobileOpen={mobileOpen}
          onCloseMobile={() => setMobileOpen(false)}
          onOpenCommandPalette={() => setPaletteOpen(true)}
        />
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!hideOuterSidebar && <UpdateBanner />}
        {!hideOuterSidebar && showPublicDefaultPwWarning && (
          <div className="flex items-center justify-between gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200">
            <span>
              安全提醒：当前公网/非本机环境仍在使用默认管理员密码 <code>123456</code>，请立即修改。
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <Link to="/settings" className="font-semibold underline">
                立即修改
              </Link>
              <button
                type="button"
                onClick={() => setPwBannerDismissed(true)}
                className="opacity-70 hover:opacity-100"
              >
                忽略
              </button>
            </div>
          </div>
        )}
        {!hideOuterSidebar && <ModelStatusBanner />}
        {!hideOuterSidebar && (
          <TopBar
            onOpenMobileSidebar={() => setMobileOpen(true)}
            onOpenCommandPalette={() => setPaletteOpen(true)}
          />
        )}
        <main
          className={
            isWorkspaceRoute
              ? 'min-h-0 min-w-0 w-full flex-1 overflow-hidden p-0'
              : 'min-w-0 w-full flex-1 overflow-x-hidden p-4 md:p-6'
          }
        >
          <Suspense
            fallback={
              <div className="flex min-h-[240px] items-center justify-center text-xs text-slate-400 dark:text-zinc-500">
                正在按需加载模块...
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <PluginOverlayHost />
    </div>
  );
};
