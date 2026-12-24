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
  BackendHealth,
  MetricPoint,
  OnlinePlayer,
  SystemStatus,
  WsOpsEvent,
} from '@gate-manager/shared';
import { api, ApiClientError } from '../lib/api';
import { useEventsSocket, type WsConnectionState } from '../hooks/useEventsSocket';
import { useToast } from './ToastContext';
import { useAuth } from './AuthContext';
import { useI18n } from '../i18n';

export type ServerHealthListener = (payload: {
  serverName?: string;
  address: string;
  health: BackendHealth;
}) => void;

export type PlayerEventListener = (event: WsOpsEvent) => void;
export type ConfigReloadListener = (payload: {
  hash: string;
  modifiedAt: string;
  source: 'panel' | 'external';
}) => void;
export type ListenersChangedListener = (
  payload: Extract<WsOpsEvent, { type: 'listeners.changed' }>['payload'],
) => void;

interface AppStateContextValue {
  status: SystemStatus | null;
  statusLoading: boolean;
  wsStatus: WsConnectionState;
  latestMetric: MetricPoint | null;
  runtimeBusy: 'start' | 'stop' | 'restart' | 'reload' | null;
  unreadConsoleErrors: number;
  configUnsaved: boolean;
  setConfigUnsaved: (dirty: boolean) => void;
  clearConsoleErrors: () => void;
  refreshStatus: () => Promise<SystemStatus | null>;
  runRuntimeAction: (action: 'start' | 'stop' | 'restart' | 'reload') => Promise<boolean>;
  subscribeServerHealth: (fn: ServerHealthListener) => () => void;
  subscribePlayerEvents: (fn: PlayerEventListener) => () => void;
  subscribeConfigReload: (fn: ConfigReloadListener) => () => void;
  subscribeListenersChanged: (fn: ListenersChangedListener) => () => void;
  subscribeMetrics: (fn: (pt: MetricPoint) => void) => () => void;
}

const AppStateContext = createContext<AppStateContextValue | null>(null);

export const AppStateProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { t } = useI18n();
  const toast = useToast();
  const { isAuthenticated, token, logout } = useAuth();

  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [latestMetric, setLatestMetric] = useState<MetricPoint | null>(null);
  const [runtimeBusy, setRuntimeBusy] = useState<'start' | 'stop' | 'restart' | 'reload' | null>(
    null,
  );
  const [unreadConsoleErrors, setUnreadConsoleErrors] = useState(0);
  const [configUnsaved, setConfigUnsaved] = useState(false);

  const serverHealthListeners = useRef<Set<ServerHealthListener>>(new Set());
  const playerListeners = useRef<Set<PlayerEventListener>>(new Set());
  const configListeners = useRef<Set<ConfigReloadListener>>(new Set());
  const listenersChangedListeners = useRef<Set<ListenersChangedListener>>(new Set());
  const metricsListeners = useRef<Set<(pt: MetricPoint) => void>>(new Set());

  const refreshStatus = useCallback(async () => {
    if (!isAuthenticated) return null;
    try {
      const data = await api.getStatus();
      setStatus(data);
      return data;
    } catch {
      return null;
    } finally {
      setStatusLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) {
      setStatus(null);
      setLatestMetric(null);
      setUnreadConsoleErrors(0);
      setConfigUnsaved(false);
      setStatusLoading(false);
      return;
    }
    setStatusLoading(true);
    void refreshStatus();
  }, [isAuthenticated, refreshStatus]);

  // Smooth local uptime tick every second when running with a known uptime
  useEffect(() => {
    if (status?.runtimeState !== 'running' || status.uptimeSeconds === null) return;
    const timer = window.setInterval(() => {
      setStatus((prev) =>
        prev && prev.runtimeState === 'running' && prev.uptimeSeconds !== null
          ? { ...prev, uptimeSeconds: prev.uptimeSeconds + 1 }
          : prev,
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status?.runtimeState, status?.uptimeSeconds === null]);

  const handleWsEvent = useCallback(
    (event: WsOpsEvent) => {
      switch (event.type) {
        case 'runtime.status': {
          setStatus((prev) => {
            if (!prev) {
              void refreshStatus();
              return prev;
            }
            return {
              ...prev,
              ...event.payload,
              summary: event.payload.summary
                ? { ...prev.summary, ...event.payload.summary }
                : prev.summary,
              binary: event.payload.binary
                ? { ...prev.binary, ...event.payload.binary }
                : prev.binary,
              capabilities: event.payload.capabilities
                ? { ...prev.capabilities, ...event.payload.capabilities }
                : prev.capabilities,
              gateApi: event.payload.gateApi
                ? { ...prev.gateApi, ...event.payload.gateApi }
                : prev.gateApi,
              connect: event.payload.connect
                ? { ...prev.connect, ...event.payload.connect }
                : prev.connect,
              recentEvents: event.payload.recentEvents ?? prev.recentEvents,
            };
          });
          break;
        }
        case 'metrics.tick': {
          const pt = event.payload;
          setLatestMetric(pt);
          setStatus((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              summary: {
                ...prev.summary,
                onlinePlayers: pt.onlinePlayers,
                peakPlayers24h:
                  pt.onlinePlayers !== null
                    ? Math.max(prev.summary.peakPlayers24h, pt.onlinePlayers)
                    : prev.summary.peakPlayers24h,
                activeConnections: pt.activeConnections,
                connectionsPerSec: pt.connectionsPerSec,
                ingressBytesPerSec: pt.ingressBytesPerSec,
                egressBytesPerSec: pt.egressBytesPerSec,
                cpuPercent: pt.cpuPercent,
                memoryMB: pt.memoryMB,
              },
            };
          });
          metricsListeners.current.forEach((fn) => fn(pt));
          break;
        }
        case 'server.health': {
          serverHealthListeners.current.forEach((fn) => fn(event.payload));
          break;
        }
        case 'player.snapshot':
        case 'player.join':
        case 'player.leave':
        case 'player.switch': {
          playerListeners.current.forEach((fn) => fn(event));
          if (event.type === 'player.snapshot') {
            const count = (event.payload.players as OnlinePlayer[]).length;
            setStatus((prev) =>
              prev
                ? { ...prev, summary: { ...prev.summary, onlinePlayers: count } }
                : prev,
            );
          }
          break;
        }
        case 'config.reloaded': {
          configListeners.current.forEach((fn) => fn(event.payload));
          void refreshStatus();
          break;
        }
        case 'listeners.changed': {
          listenersChangedListeners.current.forEach((fn) => fn(event.payload));
          void refreshStatus();
          break;
        }
        case 'notification': {
          const { severity, title, message } = event.payload;
          if (severity === 'error') {
            setUnreadConsoleErrors((n) => n + 1);
            toast.error(title, message);
          } else if (severity === 'warn') {
            toast.warn(title, message);
          } else {
            toast.info(title, message);
          }
          setStatus((prev) =>
            prev
              ? {
                  ...prev,
                  recentEvents: [
                    {
                      id: `evt_${Date.now()}`,
                      timestamp: event.timestamp,
                      severity,
                      type: 'notification',
                      message: `${title}: ${message}`,
                    },
                    ...prev.recentEvents,
                  ].slice(0, 12),
                }
              : prev,
          );
          break;
        }
        default:
          break;
      }
    },
    [refreshStatus, toast],
  );

  const handleWsUnauthorized = useCallback(() => {
    void logout('expired');
  }, [logout]);

  const { status: wsStatus } = useEventsSocket({
    enabled: isAuthenticated,
    token,
    onEvent: handleWsEvent,
    onUnauthorized: handleWsUnauthorized,
  });

  const runRuntimeAction = useCallback(
    async (action: 'start' | 'stop' | 'restart' | 'reload'): Promise<boolean> => {
      setRuntimeBusy(action);
      try {
        const res =
          action === 'start'
            ? await api.startRuntime()
            : action === 'stop'
              ? await api.stopRuntime()
              : action === 'restart'
                ? await api.restartRuntime()
                : await api.reloadRuntime();

        const label =
          action === 'start'
            ? t('action.start')
            : action === 'stop'
              ? t('action.stop')
              : action === 'restart'
                ? t('action.restart')
                : t('action.reload');

        if (res.restartRequired && action === 'reload') {
          toast.warn(t('toast.savedRestartNeeded'), res.message);
        } else {
          toast.success(
            t('toast.runtimeActionSuccess', { action: label, ms: res.durationMs }),
            res.message,
          );
        }
        await refreshStatus();
        return true;
      } catch (err) {
        const msg = err instanceof ApiClientError ? err.message : String(err);
        toast.error(t('toast.runtimeActionFailed'), msg);
        if (err instanceof ApiClientError && err.code === 'ALREADY_EXISTS') {
          await refreshStatus();
        }
        return false;
      } finally {
        setRuntimeBusy(null);
      }
    },
    [refreshStatus, t, toast],
  );

  const clearConsoleErrors = useCallback(() => setUnreadConsoleErrors(0), []);

  const subscribeServerHealth = useCallback((fn: ServerHealthListener) => {
    serverHealthListeners.current.add(fn);
    return () => {
      serverHealthListeners.current.delete(fn);
    };
  }, []);

  const subscribePlayerEvents = useCallback((fn: PlayerEventListener) => {
    playerListeners.current.add(fn);
    return () => {
      playerListeners.current.delete(fn);
    };
  }, []);

  const subscribeConfigReload = useCallback((fn: ConfigReloadListener) => {
    configListeners.current.add(fn);
    return () => {
      configListeners.current.delete(fn);
    };
  }, []);

  const subscribeListenersChanged = useCallback((fn: ListenersChangedListener) => {
    listenersChangedListeners.current.add(fn);
    return () => {
      listenersChangedListeners.current.delete(fn);
    };
  }, []);

  const subscribeMetrics = useCallback((fn: (pt: MetricPoint) => void) => {
    metricsListeners.current.add(fn);
    return () => {
      metricsListeners.current.delete(fn);
    };
  }, []);

  const value = useMemo<AppStateContextValue>(
    () => ({
      status,
      statusLoading,
      wsStatus,
      latestMetric,
      runtimeBusy,
      unreadConsoleErrors,
      configUnsaved,
      setConfigUnsaved,
      clearConsoleErrors,
      refreshStatus,
      runRuntimeAction,
      subscribeServerHealth,
      subscribePlayerEvents,
      subscribeConfigReload,
      subscribeListenersChanged,
      subscribeMetrics,
    }),
    [
      status,
      statusLoading,
      wsStatus,
      latestMetric,
      runtimeBusy,
      unreadConsoleErrors,
      configUnsaved,
      clearConsoleErrors,
      refreshStatus,
      runRuntimeAction,
      subscribeServerHealth,
      subscribePlayerEvents,
      subscribeConfigReload,
      subscribeListenersChanged,
      subscribeMetrics,
    ],
  );

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
};

export function useAppState(): AppStateContextValue {
  const ctx = useContext(AppStateContext);
  if (!ctx) throw new Error('useAppState must be used within AppStateProvider');
  return ctx;
}
