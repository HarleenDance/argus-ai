import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { SIMULATED_RELEASES } from '../data/changelogData';
import { reviewsApi } from '../lib/api';
import { SimulatedRelease } from '../types';
import { useAuth } from './AuthContext';
import { useView } from './ViewContext';

interface StatusContextValue {
  running: boolean;
  activeCount: number;
  activeReviewIds: string[];
  refreshStatus: () => Promise<void>;
  markStreamActive: (reviewId: string) => void;
  markStreamInactive: (reviewId: string, isTerminal?: boolean) => void;
  simulatedRelease: SimulatedRelease | null;
  bannerDismissed: boolean;
  triggerSimulatedRelease: (version: 'v0.5.3' | 'v0.6.0') => void;
  dismissBanner: () => void;
  resetSimulatedRelease: () => void;
}

const StatusContext = createContext<StatusContextValue | undefined>(undefined);

export const StatusProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated } = useAuth();
  const { view } = useView();

  const [serverActiveIds, setServerActiveIds] = useState<string[]>([]);
  const [liveStreamIds, setLiveStreamIds] = useState<string[]>([]);
  const [simulatedRelease, setSimulatedRelease] = useState<SimulatedRelease | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  const refreshStatus = useCallback(async () => {
    if (!isAuthenticated) {
      setServerActiveIds([]);
      return;
    }
    try {
      const res = await reviewsApi.activeStatus(view);
      setServerActiveIds(Array.isArray(res.active_review_ids) ? res.active_review_ids : []);
    } catch {
      // Ignore transient poll errors; 401/403 handled centrally in api.ts
    }
  }, [isAuthenticated, view]);

  useEffect(() => {
    if (!isAuthenticated) {
      setServerActiveIds([]);
      setLiveStreamIds([]);
      return;
    }
    void refreshStatus();
    const timer = window.setInterval(() => {
      void refreshStatus();
    }, 4000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isAuthenticated, refreshStatus]);

  const markStreamActive = useCallback((reviewId: string) => {
    setLiveStreamIds((prev) => (prev.includes(reviewId) ? prev : [...prev, reviewId]));
  }, []);

  const markStreamInactive = useCallback((reviewId: string, isTerminal = false) => {
    setLiveStreamIds((prev) => prev.filter((id) => id !== reviewId));
    if (isTerminal) {
      setServerActiveIds((prev) => prev.filter((id) => id !== reviewId));
    }
  }, []);

  const triggerSimulatedRelease = useCallback((version: 'v0.5.3' | 'v0.6.0') => {
    setSimulatedRelease(SIMULATED_RELEASES[version]);
    setBannerDismissed(false);
  }, []);

  const dismissBanner = useCallback(() => {
    setBannerDismissed(true);
  }, []);

  const resetSimulatedRelease = useCallback(() => {
    setSimulatedRelease(null);
    setBannerDismissed(false);
  }, []);

  const activeReviewIds = useMemo(() => {
    const merged = new Set<string>([...serverActiveIds, ...liveStreamIds]);
    return Array.from(merged);
  }, [serverActiveIds, liveStreamIds]);

  const activeCount = activeReviewIds.length;
  const running = activeCount > 0;

  const value = useMemo<StatusContextValue>(
    () => ({
      running,
      activeCount,
      activeReviewIds,
      refreshStatus,
      markStreamActive,
      markStreamInactive,
      simulatedRelease,
      bannerDismissed,
      triggerSimulatedRelease,
      dismissBanner,
      resetSimulatedRelease,
    }),
    [
      running,
      activeCount,
      activeReviewIds,
      refreshStatus,
      markStreamActive,
      markStreamInactive,
      simulatedRelease,
      bannerDismissed,
      triggerSimulatedRelease,
      dismissBanner,
      resetSimulatedRelease,
    ],
  );

  return <StatusContext.Provider value={value}>{children}</StatusContext.Provider>;
};

export function useStatus(): StatusContextValue {
  const ctx = useContext(StatusContext);
  if (!ctx) {
    throw new Error('useStatus must be used within a StatusProvider');
  }
  return ctx;
}
