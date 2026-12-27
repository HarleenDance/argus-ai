import React, { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { CommandPalette } from './CommandPalette';
import { ModelStatusBanner } from './ModelStatusBanner';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { UpdateBanner } from './UpdateBanner';

export const AppShell: React.FC = () => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const workspace = useLocation().pathname === '/workspace';
  const [focused, setFocused] = useState(() => localStorage.getItem('argus-ide-focus') === '1');
  useEffect(() => {
    const toggle = (e: Event) => setFocused((e as CustomEvent<boolean>).detail);
    window.addEventListener('argus:ide-focus-mode', toggle);
    return () => window.removeEventListener('argus:ide-focus-mode', toggle);
  }, []);
  const focus = workspace && focused;

  return (
    <div className={(workspace ? 'h-screen overflow-hidden' : 'min-h-screen') + " flex bg-slate-50 text-slate-900 dark:bg-[#09090b] dark:text-zinc-50"}>
      {!focus && <Sidebar
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        onOpenCommandPalette={() => setPaletteOpen(true)}
      />}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!focus && <>
        <UpdateBanner />
        <ModelStatusBanner />
        <TopBar
          onOpenMobileSidebar={() => setMobileOpen(true)}
          onOpenCommandPalette={() => setPaletteOpen(true)}
        />
        </>}
        <main className={workspace ? "min-h-0 w-full min-w-0 flex-1 overflow-hidden" : "w-full flex-1 p-4 md:p-6"}>
          <Outlet />
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
};
