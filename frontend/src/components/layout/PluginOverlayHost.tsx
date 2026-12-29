import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Puzzle, RefreshCw, X } from 'lucide-react';
import { getDesktopBridge } from '../../lib/desktopBridge';

interface ActivePanel {
  title: string;
  panelPath: string;
  nonce: number;
}

export const PluginOverlayHost: React.FC = () => {
  const navigate = useNavigate();
  const [panel, setPanel] = useState<ActivePanel | null>(null);

  useEffect(() => {
    const desktop = getDesktopBridge();
    const unsubNav = desktop?.onNavigate?.((routePath) => {
      if (typeof routePath === 'string' && routePath.startsWith('/')) {
        navigate(routePath);
      }
    });

    const onOpenPanel = (ev: Event) => {
      const detail = (ev as CustomEvent<{ title?: string; panelPath?: string }>).detail;
      if (!detail?.panelPath) return;
      setPanel({
        title: detail.title || '插件面板',
        panelPath: detail.panelPath,
        nonce: Date.now(),
      });
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setPanel(null);
      }
    };

    window.addEventListener('argus:open-plugin-panel', onOpenPanel);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      unsubNav?.();
      window.removeEventListener('argus:open-plugin-panel', onOpenPanel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [navigate]);

  if (!panel) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={() => setPanel(null)}
      data-testid="plugin-overlay-modal"
    >
      <div
        className="flex h-[min(780px,calc(100vh-40px))] w-[min(1160px,calc(100vw-40px))] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-[#101218]"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-slate-200 bg-slate-50 px-4 dark:border-zinc-800 dark:bg-[#14161e]">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-zinc-100">
            <Puzzle className="h-4 w-4 text-indigo-500" />
            <span>{panel.title}</span>
            <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] font-normal text-slate-600 dark:bg-zinc-800 dark:text-zinc-400">
              {panel.panelPath}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPanel((prev) => (prev ? { ...prev, nonce: Date.now() } : null))}
              title="刷新插件面板"
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setPanel(null)}
              title="关闭 (Esc)"
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>
        <iframe
          key={`${panel.panelPath}-${panel.nonce}`}
          src={panel.panelPath}
          title={panel.title}
          className="min-h-0 w-full flex-1 border-0 bg-[#0c0d12]"
        />
      </div>
    </div>
  );
};
