import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  AuthUser,
  ChangePasswordRequest,
  LoginRequest,
  LoginResponse,
  SetupInitializeRequest,
  SetupInitializeResponse,
  SetupStatus,
} from '@gate-manager/shared';
import {
  api,
  ApiClientError,
  clearAuthToken,
  getAuthToken,
  setAuthToken,
  setSetupRequiredHandler,
  setUnauthorizedHandler,
} from '../lib/api';

export interface AuthContextValue {
  loading: boolean;
  bootError: string | null;
  setupStatus: SetupStatus | null;
  initialized: boolean;
  user: AuthUser | null;
  token: string | null;
  expiresAt: string | null;
  isAuthenticated: boolean;
  sessionExpired: boolean;
  bootstrap: () => Promise<void>;
  refreshSetupStatus: () => Promise<SetupStatus | null>;
  completeSetup: (payload: SetupInitializeRequest) => Promise<SetupInitializeResponse>;
  login: (payload: LoginRequest) => Promise<LoginResponse>;
  logout: (reason?: 'manual' | 'expired') => Promise<void>;
  changePassword: (payload: ChangePasswordRequest) => Promise<void>;
  clearSessionExpired: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(() => getAuthToken());
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);

  const handlingUnauthorizedRef = useRef(false);

  const clearSessionState = useCallback((expired: boolean) => {
    clearAuthToken();
    setToken(null);
    setUser(null);
    setExpiresAt(null);
    setSessionExpired(expired);
  }, []);

  const refreshSetupStatus = useCallback(async (): Promise<SetupStatus | null> => {
    try {
      const data = await api.getSetupStatus();
      setSetupStatus(data);
      setBootError(null);
      return data;
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : String(err);
      setBootError(msg);
      return null;
    }
  }, []);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    setBootError(null);
    try {
      const status = await api.getSetupStatus();
      setSetupStatus(status);

      if (!status.initialized) {
        clearSessionState(false);
        return;
      }

      const stored = getAuthToken();
      if (!stored) {
        setToken(null);
        setUser(null);
        setExpiresAt(null);
        return;
      }

      try {
        const session = await api.me({ skipAuthRedirect: true });
        setToken(stored);
        setUser(session.user);
        setExpiresAt(session.expiresAt);
        setSessionExpired(false);
      } catch (err) {
        if (err instanceof ApiClientError && (err.status === 401 || err.code === 'UNAUTHORIZED')) {
          clearSessionState(true);
        } else if (
          err instanceof ApiClientError &&
          (err.status === 428 || err.code === 'SETUP_REQUIRED')
        ) {
          clearSessionState(false);
          setSetupStatus((prev) => (prev ? { ...prev, initialized: false } : prev));
        } else {
          clearSessionState(false);
        }
      }
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : String(err);
      setBootError(msg);
    } finally {
      setLoading(false);
    }
  }, [clearSessionState]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Global 401 and SETUP_REQUIRED interceptors from lib/api.ts
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (handlingUnauthorizedRef.current) return;
      handlingUnauthorizedRef.current = true;
      clearSessionState(true);
      window.setTimeout(() => {
        handlingUnauthorizedRef.current = false;
      }, 300);
    });

    setSetupRequiredHandler(() => {
      clearSessionState(false);
      void refreshSetupStatus();
    });

    return () => {
      setUnauthorizedHandler(null);
      setSetupRequiredHandler(null);
    };
  }, [clearSessionState, refreshSetupStatus]);

  const completeSetup = useCallback(
    async (payload: SetupInitializeRequest): Promise<SetupInitializeResponse> => {
      const res = await api.initializeSetup(payload);
      setAuthToken(res.token);
      setToken(res.token);
      setUser(res.user);
      setExpiresAt(res.expiresAt);
      setSessionExpired(false);
      setSetupStatus((prev) =>
        prev
          ? {
              ...prev,
              initialized: true,
              hasAdmin: true,
              gateApiBind: payload.gateApiBind || prev.gateApiBind,
              gateBinaryFound: res.gateInstalled ? true : prev.gateBinaryFound,
              gateBinaryPath: res.gateBinaryPath ?? prev.gateBinaryPath,
              gateBinaryVersion: res.gateBinaryVersion ?? prev.gateBinaryVersion,
            }
          : prev,
      );
      return res;
    },
    [],
  );

  const login = useCallback(async (payload: LoginRequest): Promise<LoginResponse> => {
    const res = await api.login(payload);
    setAuthToken(res.token);
    setToken(res.token);
    setUser(res.user);
    setExpiresAt(res.expiresAt);
    setSessionExpired(false);
    return res;
  }, []);

  const logout = useCallback(
    async (reason: 'manual' | 'expired' = 'manual'): Promise<void> => {
      if (reason === 'manual' && getAuthToken()) {
        try {
          await api.logout();
        } catch {
          // ignore network errors on logout; always clear local session
        }
      }
      clearSessionState(reason === 'expired');
    },
    [clearSessionState],
  );

  const changePassword = useCallback(async (payload: ChangePasswordRequest): Promise<void> => {
    const res = await api.changePassword(payload);
    if (res?.user) {
      setUser(res.user);
    }
  }, []);

  const clearSessionExpired = useCallback(() => {
    setSessionExpired(false);
  }, []);

  const initialized = setupStatus ? setupStatus.initialized : false;
  const isAuthenticated = Boolean(initialized && token && user);

  const value = useMemo<AuthContextValue>(
    () => ({
      loading,
      bootError,
      setupStatus,
      initialized,
      user,
      token,
      expiresAt,
      isAuthenticated,
      sessionExpired,
      bootstrap,
      refreshSetupStatus,
      completeSetup,
      login,
      logout,
      changePassword,
      clearSessionExpired,
    }),
    [
      loading,
      bootError,
      setupStatus,
      initialized,
      user,
      token,
      expiresAt,
      isAuthenticated,
      sessionExpired,
      bootstrap,
      refreshSetupStatus,
      completeSetup,
      login,
      logout,
      changePassword,
      clearSessionExpired,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
