import {
  LOG_LEVELS,
  type LogEntry,
  type LogLevel,
  type WsClientMessage,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { OpsChannel } from '../services/event-bus.js';
import type { RuntimeManager } from '../services/runtime-manager.js';

const VALID_LEVELS = new Set<string>(LOG_LEVELS);
const ALL_CHANNELS: OpsChannel[] = ['runtime', 'metrics', 'health', 'players', 'config'];

function safeSend(socket: { readyState: number; send: (data: string) => void }, obj: unknown): void {
  if (socket.readyState === 1) {
    try {
      socket.send(JSON.stringify(obj));
    } catch {
      // Ignore closed socket races
    }
  }
}

export async function registerWebSocketRoutes(
  app: FastifyInstance,
  runtimeManager: RuntimeManager,
): Promise<void> {
  const { logBuffer, eventBus } = runtimeManager;

  // -------------------------------------------------------------------------
  // WS /api/v1/ws/logs — Live log stream + ring-buffer backfill + filter/pause
  // -------------------------------------------------------------------------
  app.get<{ Querystring: { tail?: string; token?: string } }>(
    '/api/v1/ws/logs',
    { websocket: true },
    (socket, request) => {
      if (!request.authSession) {
        socket.close(4401, 'Unauthorized');
        return;
      }
      const tailParam = request.query.tail ? Number(request.query.tail) : 200;
      const tailCount = Number.isFinite(tailParam) ? Math.max(0, Math.min(tailParam, 1000)) : 200;

      let paused = false;
      let levelFilter: Set<LogLevel> | null = null;
      let searchFilter = '';
      let droppedWhilePaused = 0;
      const pausedQueue: LogEntry[] = [];
      const maxPausedQueue = 500;

      const matchesFilter = (entry: LogEntry): boolean => {
        if (levelFilter && !levelFilter.has(entry.level)) return false;
        if (searchFilter) {
          const hay = `${entry.logger} ${entry.message} ${entry.raw}`.toLowerCase();
          if (!hay.includes(searchFilter)) return false;
        }
        return true;
      };

      // Send initial snapshot immediately
      const snapshot = logBuffer.getTail(tailCount);
      safeSend(socket, {
        type: 'log.snapshot',
        timestamp: new Date().toISOString(),
        payload: { entries: snapshot },
      });

      const unsubscribe = logBuffer.subscribe((entry) => {
        if (!matchesFilter(entry)) return;
        if (paused) {
          if (pausedQueue.length < maxPausedQueue) {
            pausedQueue.push(entry);
          } else {
            droppedWhilePaused++;
          }
          return;
        }
        safeSend(socket, {
          type: 'log.entry',
          timestamp: new Date().toISOString(),
          payload: entry,
        });
      });

      socket.on('message', (rawData: Buffer | string) => {
        let msg: WsClientMessage;
        try {
          msg = JSON.parse(rawData.toString()) as WsClientMessage;
        } catch {
          return;
        }

        if (msg.type === 'ping') {
          safeSend(socket, {
            type: 'pong',
            timestamp: new Date().toISOString(),
            payload: {},
          });
        } else if (msg.type === 'log.pause') {
          paused = true;
        } else if (msg.type === 'log.resume') {
          paused = false;
          if (droppedWhilePaused > 0) {
            safeSend(socket, {
              type: 'log.dropped',
              timestamp: new Date().toISOString(),
              payload: { count: droppedWhilePaused },
            });
            droppedWhilePaused = 0;
          }
          for (const queued of pausedQueue.splice(0, pausedQueue.length)) {
            if (matchesFilter(queued)) {
              safeSend(socket, {
                type: 'log.entry',
                timestamp: new Date().toISOString(),
                payload: queued,
              });
            }
          }
        } else if (msg.type === 'log.filter') {
          if (Array.isArray(msg.levels) && msg.levels.length > 0) {
            const valid = msg.levels
              .map((l) => String(l).toUpperCase())
              .filter((l): l is LogLevel => VALID_LEVELS.has(l));
            levelFilter = valid.length > 0 ? new Set(valid) : null;
          } else {
            levelFilter = null;
          }
          searchFilter = typeof msg.search === 'string' ? msg.search.trim().toLowerCase() : '';
        }
      });

      socket.on('close', () => {
        unsubscribe();
      });
    },
  );

  // -------------------------------------------------------------------------
  // WS /api/v1/ws/events — Live operational telemetry & state events
  // -------------------------------------------------------------------------
  app.get<{ Querystring: { token?: string } }>(
    '/api/v1/ws/events',
    { websocket: true },
    (socket, request) => {
      if (!request.authSession) {
        socket.close(4401, 'Unauthorized');
        return;
      }
      let subscribedChannels = new Set<OpsChannel>(ALL_CHANNELS);

    const unsubscribe = eventBus.subscribe(({ channel, event }) => {
      if (!subscribedChannels.has(channel)) return;
      safeSend(socket, event);
    });

    // Send initial runtime.status snapshot on connect so UI hydrates immediately
    void runtimeManager
      .getAdapter()
      .getStatus()
      .then((status) => {
        if (subscribedChannels.has('runtime')) {
          safeSend(socket, {
            type: 'runtime.status',
            timestamp: new Date().toISOString(),
            payload: status,
          });
        }
      })
      .catch(() => undefined);

    socket.on('message', (rawData: Buffer | string) => {
      let msg: WsClientMessage;
      try {
        msg = JSON.parse(rawData.toString()) as WsClientMessage;
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        safeSend(socket, {
          type: 'pong',
          timestamp: new Date().toISOString(),
          payload: {},
        });
      } else if (msg.type === 'subscribe') {
        if (Array.isArray(msg.channels) && msg.channels.length > 0) {
          const valid = msg.channels.filter((c): c is OpsChannel =>
            (ALL_CHANNELS as string[]).includes(c),
          );
          if (valid.length > 0) {
            subscribedChannels = new Set(valid);
          }
        } else {
          subscribedChannels = new Set(ALL_CHANNELS);
        }
      }
    });

    socket.on('close', () => {
      unsubscribe();
    });
  });
}
