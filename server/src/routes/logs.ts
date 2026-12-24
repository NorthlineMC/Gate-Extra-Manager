import { LOG_LEVELS, type LogLevel } from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { RuntimeManager } from '../services/runtime-manager.js';
import { ok } from '../utils/errors.js';

const VALID_LEVELS = new Set<string>(LOG_LEVELS);

export async function registerLogRoutes(
  app: FastifyInstance,
  runtimeManager: RuntimeManager,
): Promise<void> {
  const { logBuffer } = runtimeManager;

  app.get<{
    Querystring: {
      limit?: string;
      level?: string;
      search?: string;
      beforeId?: string;
      format?: string;
    };
  }>('/api/v1/logs', async (request, reply) => {
    const limit = request.query.limit ? Number(request.query.limit) : 200;
    const beforeId = request.query.beforeId ? Number(request.query.beforeId) : undefined;
    const levels = request.query.level
      ? request.query.level
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter((s): s is LogLevel => VALID_LEVELS.has(s))
      : undefined;

    const result = logBuffer.query({
      limit: Number.isFinite(limit) ? limit : 200,
      levels,
      search: request.query.search,
      beforeId: beforeId !== undefined && Number.isFinite(beforeId) ? beforeId : undefined,
    });

    if (request.query.format === 'text') {
      const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const text = logBuffer.formatPlainText(result.entries);
      return reply
        .header('Content-Type', 'text/plain; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="gate-logs-${dateStr}.log"`)
        .send(text);
    }

    return ok(result);
  });
}
