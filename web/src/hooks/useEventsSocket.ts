import { useEffect, useRef, useState } from 'react';
import type { WsOpsEvent } from '@gate-manager/shared';
import { buildWsUrl } from '../lib/cn';

export type WsConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

interface UseEventsSocketOptions {
  enabled?: boolean;
  token?: string | null;
  onEvent: (event: WsOpsEvent) => void;
  onUnauthorized?: () => void;
}

export function useEventsSocket({
  enabled = true,
  token,
  onEvent,
  onUnauthorized,
}: UseEventsSocketOptions): {
  status: WsConnectionState;
} {
  const [status, setStatus] = useState<WsConnectionState>('connecting');
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  useEffect(() => {
    if (!enabled) {
      setStatus('disconnected');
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
      setStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      try {
        ws = new WebSocket(buildWsUrl('/api/v1/ws/events', token));
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (unmounted) return;
        attempt = 0;
        setStatus('connected');

        try {
          ws?.send(
            JSON.stringify({
              type: 'subscribe',
              channels: ['runtime', 'metrics', 'health', 'players', 'config', 'listeners'],
            }),
          );
        } catch {
          // ignore
        }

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
          const parsed = JSON.parse(String(evt.data)) as WsOpsEvent;
          if (parsed && typeof parsed.type === 'string' && parsed.type !== 'pong') {
            onEventRef.current(parsed);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = (evt) => {
        cleanupTimers();
        if (unmounted) return;
        if (evt.code === 4401 || evt.code === 4001 || evt.code === 1008) {
          setStatus('disconnected');
          onUnauthorizedRef.current?.();
          return;
        }
        scheduleReconnect();
      };

      ws.onerror = () => {
        // onclose follows onerror
      };
    };

    const scheduleReconnect = () => {
      if (unmounted) return;
      setStatus('reconnecting');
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
    };
  }, [enabled, token]);

  return { status };
}
