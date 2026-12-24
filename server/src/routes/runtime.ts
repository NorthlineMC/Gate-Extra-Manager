import {
  runtimeStopRequestSchema,
  type MetricsRange,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { RuntimeManager } from '../services/runtime-manager.js';
import { ok, parseOrThrow } from '../utils/errors.js';

const VALID_RANGES = new Set<MetricsRange>(['15m', '1h', '6h', '24h']);

export async function registerRuntimeRoutes(
  app: FastifyInstance,
  runtimeManager: RuntimeManager,
): Promise<void> {
  app.get('/api/v1/health', async () => {
    return ok({
      status: 'ok',
      runtimeMode: runtimeManager.getRuntimeMode(),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/v1/status', async () => {
    const status = await runtimeManager.getAdapter().getStatus();
    return ok(status);
  });

  app.post('/api/v1/runtime/start', async () => {
    const res = await runtimeManager.getAdapter().start();
    return ok(res);
  });

  app.post('/api/v1/runtime/stop', async (request) => {
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const parsed = parseOrThrow(runtimeStopRequestSchema, body);
    const res = await runtimeManager.getAdapter().stop(parsed.gracefulTimeoutMs);
    return ok(res);
  });

  app.post('/api/v1/runtime/restart', async () => {
    const res = await runtimeManager.getAdapter().restart();
    return ok(res);
  });

  app.post('/api/v1/runtime/reload', async () => {
    const res = await runtimeManager.getAdapter().reload();
    return ok(res);
  });

  app.get<{ Querystring: { range?: string } }>('/api/v1/metrics', async (request) => {
    const rawRange = request.query.range ?? '1h';
    const range: MetricsRange = VALID_RANGES.has(rawRange as MetricsRange)
      ? (rawRange as MetricsRange)
      : '1h';
    const data = await runtimeManager.getAdapter().getMetrics(range);
    return ok(data);
  });
}
