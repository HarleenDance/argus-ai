import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  authApi,
  clearStoredToken,
  getCachedUser,
  getStoredToken,
  registerUnauthorizedHandler,
  setCachedUser,
  setLastLoginUsername,
  setStoredToken,
} from '../lib/api';
import { getStandaloneBridge } from '../lib/desktopBridge';
import { LoginPayload, RegisterPayload, UpdateMePayload, User } from '../types';

interface AuthContextValue {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (payload: LoginPayload, remember?: boolean) => Promise<User>;
  register: (payload: RegisterPayload, remember?: boolean) => Promise<User>;
  logout: () => void;
  refreshUser: () => Promise<User | null>;
  updateProfile: (payload: UpdateMePayload) => Promise<User>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [user, setUser] = useState<User | null>(() => (getStoredToken() ? getCachedUser() : null));
  const [isLoading, setIsLoading] = useState<boolean>(() => {
    if (getStoredToken()) return !getCachedUser();
    return Boolean(getStandaloneBridge()?.auth);
  });

  const clearAllSessionCaches = useCallback(() => {
    clearStoredToken();
    void getStandaloneBridge()?.auth?.clearCachedSession().catch(() => {});
  }, []);

  const handleLogout = useCallback(() => {
    clearAllSessionCaches();
    setToken(null);
    setUser(null);
    if (location.pathname !== '/login') {
      navigate('/login', { replace: true });
    }
  }, [clearAllSessionCaches, location.pathname, navigate]);

  useEffect(() => {
    return registerUnauthorizedHandler(() => {
      clearAllSessionCaches();
      setToken(null);
      setUser(null);
      navigate('/login', { replace: true });
    });
  }, [clearAllSessionCaches, navigate]);

  useEffect(() => {
    let cancelled = false;

    const hydrate = async () => {
      let stored = getStoredToken();
      if (!stored) {
        const standaloneAuth = getStandaloneBridge()?.auth;
        if (standaloneAuth) {
          try {
            const cached = await standaloneAuth.getCachedSession();
            if (cached?.username) setLastLoginUsername(cached.username);
            if (cached?.token) {
              stored = cached.token;
              setStoredToken(cached.token, cached.remember !== false);
              if (!cancelled) setToken(cached.token);
            }
          } catch {
            // ignore standalone cache lookup error
          }
        }
      }

      if (!stored) {
        if (!cancelled) setIsLoading(false);
        return;
      }

      try {
        const me = await authApi.me();
        if (!cancelled) {
          setUser(me);
          setToken(stored);
          setCachedUser(me, true);
        }
      } catch {
        if (!cancelled) {
          clearAllSessionCaches();
          setToken(null);
          setUser(null);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void hydrate();

    return () => {
      cancelled = true;
    };
  }, [clearAllSessionCaches]);

  const login = useCallback(async (payload: LoginPayload, remember = true): Promise<User> => {
    const res = await authApi.login(payload);
    const uname = res.user.username || payload.username_or_email || '';
    setStoredToken(res.access_token, remember);
    setCachedUser(res.user, remember);
    setLastLoginUsername(uname);
    void getStandaloneBridge()
      ?.auth?.saveCachedSession({
        token: remember ? res.access_token : null,
        username: uname,
        remember,
      })
      .catch(() => {});
    setToken(res.access_token);
    setUser(res.user);
    return res.user;
  }, []);

  const register = useCallback(async (payload: RegisterPayload, remember = true): Promise<User> => {
    const res = await authApi.register(payload);
    const uname = res.user.username || payload.username || '';
    setStoredToken(res.access_token, remember);
    setCachedUser(res.user, remember);
    setLastLoginUsername(uname);
    void getStandaloneBridge()
      ?.auth?.saveCachedSession({
        token: remember ? res.access_token : null,
        username: uname,
        remember,
      })
      .catch(() => {});
    setToken(res.access_token);
    setUser(res.user);
    return res.user;
  }, []);

  const refreshUser = useCallback(async (): Promise<User | null> => {
    if (!getStoredToken()) {
      return null;
    }
    const me = await authApi.me();
    setUser(me);
    setCachedUser(me, true);
    return me;
  }, []);

  const updateProfile = useCallback(async (payload: UpdateMePayload): Promise<User> => {
    const updated = await authApi.updateMe(payload);
    setUser((prev) => {
      const merged = {
        ...(prev ?? updated),
        ...updated,
        integrations: updated.integrations ?? prev?.integrations,
      };
      setCachedUser(merged, true);
      return merged;
    });
    return updated;
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      isLoading,
      isAuthenticated: Boolean(token && user),
      login,
      register,
      logout: handleLogout,
      refreshUser,
      updateProfile,
    }),
    [user, token, isLoading, login, register, handleLogout, refreshUser, updateProfile],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
