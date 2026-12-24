import { useCallback, useEffect, useRef, useState } from 'react';
import type { LogEntry, LogLevel, WsLogEvent } from '@gate-manager/shared';
import { buildWsUrl } from '../lib/cn';
import type { WsConnectionState } from './useEventsSocket';

const MAX_BUFFER_LINES = 5000;

interface UseLogsSocketOptions {
  tail?: number;
  enabled?: boolean;
  token?: string | null;
  onErrorEntry?: (entry: LogEntry) => void;
  onUnauthorized?: () => void;
}

export function useLogsSocket(options: UseLogsSocketOptions = {}) {
  const { tail = 250, enabled = true, token, onErrorEntry, onUnauthorized } = options;
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [wsStatus, setWsStatus] = useState<WsConnectionState>('connecting');
  const [paused, setPaused] = useState(false);
  const [pausedCount, setPausedCount] = useState(0);
  const [linesPerSec, setLinesPerSec] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const pausedRef = useRef(false);
  const pausedQueueRef = useRef<LogEntry[]>([]);
  const rateCounterRef = useRef(0);
  const onErrorEntryRef = useRef(onErrorEntry);
  onErrorEntryRef.current = onErrorEntry;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  // Track incoming lines/sec
  useEffect(() => {
    const timer = window.setInterval(() => {
      setLinesPerSec(rateCounterRef.current);
      rateCounterRef.current = 0;
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setWsStatus('disconnected');
      return;
    }

    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let heartbeatTimer: number | null = null;
    let attempt = 0;
    let unmounted = false;

    const cleanupTimers = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (heartbeatTimer !== null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const connect = () => {
      if (unmounted) return;
      setWsStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      try {
        ws = new WebSocket(buildWsUrl(`/api/v1/ws/logs?tail=${tail}`, token));
        wsRef.current = ws;
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (unmounted) return;
        attempt = 0;
        setWsStatus('connected');

        heartbeatTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'ping' }));
            } catch {
              // ignore
            }
          }
        }, 25000);
      };

      ws.onmessage = (evt) => {
        if (unmounted) return;
        try {
          const frame = JSON.parse(String(evt.data)) as WsLogEvent;
          if (!frame || typeof frame.type !== 'string') return;

          if (frame.type === 'log.snapshot') {
            const snap = Array.isArray(frame.payload?.entries) ? frame.payload.entries : [];
            setEntries(snap.slice(-MAX_BUFFER_LINES));
          } else if (frame.type === 'log.entry') {
            const entry = frame.payload;
            rateCounterRef.current += 1;
            if (entry.level === 'ERROR') {
              onErrorEntryRef.current?.(entry);
            }
            if (pausedRef.current) {
              pausedQueueRef.current.push(entry);
              if (pausedQueueRef.current.length > MAX_BUFFER_LINES) {
                pausedQueueRef.current.shift();
              }
              setPausedCount(pausedQueueRef.current.length);
            } else {
              setEntries((prev) => {
                if (prev.length > 0 && prev[prev.length - 1]?.id === entry.id) {
                  return prev;
                }
                const next = [...prev, entry];
                return next.length > MAX_BUFFER_LINES ? next.slice(-MAX_BUFFER_LINES) : next;
              });
            }
          }
        } catch {
          // ignore invalid frame
        }
      };

      ws.onclose = (evt) => {
        cleanupTimers();
        if (unmounted) return;
        if (evt.code === 4401 || evt.code === 4001 || evt.code === 1008) {
          setWsStatus('disconnected');
          onUnauthorizedRef.current?.();
          return;
        }
        scheduleReconnect();
      };

      ws.onerror = () => {
        // onclose handles reconnect
      };
    };

    const scheduleReconnect = () => {
      if (unmounted) return;
      setWsStatus('reconnecting');
      const delayMs = Math.min(15000, 1000 * Math.pow(2, Math.min(attempt, 4)));
      attempt += 1;
      reconnectTimer = window.setTimeout(connect, delayMs);
    };

    connect();

    return () => {
      unmounted = true;
      cleanupTimers();
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        ws.close();
      }
      wsRef.current = null;
    };
  }, [enabled, tail, token]);

  const togglePause = useCallback(() => {
    setPaused((prev) => {
      const next = !prev;
      if (!next && pausedQueueRef.current.length > 0) {
        const queued = pausedQueueRef.current;
        pausedQueueRef.current = [];
        setPausedCount(0);
        setEntries((curr) => {
          const merged = [...curr, ...queued];
          return merged.length > MAX_BUFFER_LINES ? merged.slice(-MAX_BUFFER_LINES) : merged;
        });
      }
      return next;
    });
  }, []);

  const clearEntries = useCallback(() => {
    pausedQueueRef.current = [];
    setPausedCount(0);
    setEntries([]);
  }, []);

  const sendFilter = useCallback((levels?: LogLevel[], search?: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'log.filter', levels, search }));
      } catch {
        // ignore
      }
    }
  }, []);

  return {
    entries,
    wsStatus,
    paused,
    pausedCount,
    linesPerSec,
    togglePause,
    clearEntries,
    sendFilter,
  };
}
