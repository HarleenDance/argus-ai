import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { llmProvidersApi } from '../lib/api';
import { LLMProviderActiveResponse } from '../types';
import { useAuth } from './AuthContext';
import { useView } from './ViewContext';

interface ModelStatusContextValue {
  modelStatus: LLMProviderActiveResponse | null;
  loading: boolean;
  /** True when no usable model is configured — all AI features degrade to fallback mode. */
  unconfigured: boolean;
  refreshModelStatus: () => Promise<void>;
}

const ModelStatusContext = createContext<ModelStatusContextValue | undefined>(undefined);

export const ModelStatusProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, user } = useAuth();
  const { view } = useView();

  const scope = isAuthenticated ? JSON.stringify([user?.id, view]) : '';
  const latest = useRef(0);
  const [snapshot, setSnapshot] = useState<{ scope: string; data: LLMProviderActiveResponse } | null>(null);
  const modelStatus = snapshot?.scope === scope ? snapshot.data : null;
  const [loading, setLoading] = useState(true);

  const refreshModelStatus = useCallback(async () => {
    const request = ++latest.current;
    setSnapshot(null);
    setLoading(Boolean(scope));
    if (!scope) return;
    try {
      const data = await llmProvidersApi.active(view);
      if (latest.current === request) setSnapshot({ scope, data });
    } catch {
      // Leave status unknown. A failed read says nothing about configuration.
    } finally {
      if (latest.current === request) setLoading(false);
    }
  }, [scope, view]);

  useEffect(() => {
    void refreshModelStatus();
    return () => { ++latest.current; };
  }, [refreshModelStatus]);

  const unconfigured = modelStatus !== null && !modelStatus.configured;

  const value = useMemo<ModelStatusContextValue>(
    () => ({ modelStatus, loading, unconfigured, refreshModelStatus }),
    [modelStatus, loading, unconfigured, refreshModelStatus],
  );

  return <ModelStatusContext.Provider value={value}>{children}</ModelStatusContext.Provider>;
};

export function useModelStatus(): ModelStatusContextValue {
  const ctx = useContext(ModelStatusContext);
  if (!ctx) {
    throw new Error('useModelStatus must be used within a ModelStatusProvider');
  }
  return ctx;
}
