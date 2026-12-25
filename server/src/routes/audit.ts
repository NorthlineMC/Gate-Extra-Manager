import type { FastifyInstance } from 'fastify';
import type { AuditStore } from '../services/audit-store.js';
import { ok } from '../utils/errors.js';

interface AuditQuerystring {
  category?: string;
  action?: string;
  actor?: string;
  nodeId?: string;
  outcome?: string;
  limit?: string;
  offset?: string;
}

export async function registerAuditRoutes(
  app: FastifyInstance,
  auditStore: AuditStore,
): Promise<void> {
  app.get<{ Querystring: AuditQuerystring }>('/api/v1/audit', async (request) => {
    const q = request.query ?? {};
    const parsedLimit = q.limit !== undefined ? Number(q.limit) : undefined;
    const parsedOffset = q.offset !== undefined ? Number(q.offset) : undefined;

    const result = auditStore.query({
      category: q.category,
      action: q.action,
      actor: q.actor,
      nodeId: q.nodeId,
      outcome: q.outcome,
      limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
      offset: Number.isFinite(parsedOffset) ? parsedOffset : undefined,
    });
    return ok(result);
  });
}
