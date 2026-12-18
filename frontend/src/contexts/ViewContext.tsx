import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { registerForbiddenViewHandler } from '../lib/api';
import { ViewMode } from '../types';
import { useAuth } from './AuthContext';

const VIEW_KEY = 'argus_view';

interface ViewContextValue {
  view: ViewMode;
  canSwitchAdmin: boolean;
  viewNotice: string | null;
  dismissViewNotice: () => void;
  setView: (nextView: ViewMode) => boolean;
  toggleView: () => void;
}

const ViewContext = createContext<ViewContextValue | undefined>(undefined);

function getStoredView(): ViewMode {
  try {
    const stored = localStorage.getItem(VIEW_KEY);
    if (stored === 'admin' || stored === 'user') {
      return stored;
    }
  } catch {
    // Ignore storage errors
  }
  return 'user';
}

export const ViewProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isLoading } = useAuth();
  const [rawView, setRawView] = useState<ViewMode>(getStoredView);
  const [viewNotice, setViewNotice] = useState<string | null>(null);

  const canSwitchAdmin = user?.role === 'admin';
  const view: ViewMode = canSwitchAdmin ? rawView : 'user';

  useEffect(() => {
    if (!isLoading && !canSwitchAdmin) {
      setRawView('user');
      try {
        localStorage.setItem(VIEW_KEY, 'user');
      } catch {
        // Ignore storage errors
      }
    }
  }, [isLoading, canSwitchAdmin]);

  useEffect(() => {
    return registerForbiddenViewHandler((message) => {
      setRawView('user');
      try {
        localStorage.setItem(VIEW_KEY, 'user');
      } catch {
        // Ignore storage errors
      }
      setViewNotice(message || '权限不足：已自动切换回用户视角');
    });
  }, []);

  const setView = useCallback(
    (nextView: ViewMode): boolean => {
      if (nextView === 'admin' && !canSwitchAdmin) {
        setViewNotice('权限不足：仅管理员 (admin) 可切换至管理视角');
        return false;
      }
      setViewNotice(null);
      setRawView(nextView);
      try {
        localStorage.setItem(VIEW_KEY, nextView);
      } catch {
        // Ignore storage errors
      }
      return true;
    },
    [canSwitchAdmin],
  );

  const toggleView = useCallback(() => {
    if (!canSwitchAdmin) {
      setViewNotice('权限不足：仅管理员 (admin) 可切换至管理视角');
      return;
    }
    setView(view === 'admin' ? 'user' : 'admin');
  }, [canSwitchAdmin, setView, view]);

  const dismissViewNotice = useCallback(() => {
    setViewNotice(null);
  }, []);

  const value = useMemo<ViewContextValue>(
    () => ({
      view,
      canSwitchAdmin,
      viewNotice,
      dismissViewNotice,
      setView,
      toggleView,
    }),
    [view, canSwitchAdmin, viewNotice, dismissViewNotice, setView, toggleView],
  );

  return <ViewContext.Provider value={value}>{children}</ViewContext.Provider>;
};

export function useView(): ViewContextValue {
  const ctx = useContext(ViewContext);
  if (!ctx) {
    throw new Error('useView must be used within a ViewProvider');
  }
  return ctx;
}
