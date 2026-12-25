import {
  nodeConfigInputSchema,
  nodeUpdateInputSchema,
  type NodesListResponse,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { AuditStore } from '../services/audit-store.js';
import type { NodeManager } from '../services/node-manager.js';
import { ok, parseOrThrow } from '../utils/errors.js';

function normalizeNodePayload(body: unknown): {
  normalized: Record<string, unknown>;
  tlsInsecure?: boolean;
} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { normalized: {} };
  }
  const raw = body as Record<string, unknown>;
  const { apiBind, tlsInsecure, ...rest } = raw;
  const normalized: Record<string, unknown> = { ...rest };
  if (normalized.apiUrl === undefined && typeof apiBind === 'string') {
    normalized.apiUrl = apiBind;
  }
  return {
    normalized,
    ...(tlsInsecure !== undefined ? { tlsInsecure: Boolean(tlsInsecure) } : {}),
  };
}

export async function registerNodeRoutes(
  app: FastifyInstance,
  nodeManager: NodeManager,
  auditStore: AuditStore,
): Promise<void> {
  app.get<{ Querystring: { probe?: string } }>('/api/v1/nodes', async (request) => {
    const probeRemote = request.query.probe === 'true' || request.query.probe === '1';
    const nodes = await nodeManager.listNodes({ probeRemote });
    const response: NodesListResponse = { nodes };
    return ok(response);
  });

  app.post('/api/v1/nodes', async (request, reply) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const { normalized, tlsInsecure } = normalizeNodePayload(request.body);
    const parsed = parseOrThrow(nodeConfigInputSchema, normalized);
    const created = await nodeManager.createNode({
      ...parsed,
      ...(tlsInsecure !== undefined ? { tlsInsecure } : {}),
    });

    await auditStore.record({
      actor,
      category: 'node',
      action: 'node.create',
      target: created.id,
      nodeId: created.id,
      outcome: 'success',
      detail: `Added remote node "${created.name}" (${created.apiUrl})`,
    });

    return reply.status(201).send(ok(created));
  });

  app.put<{ Params: { id: string } }>('/api/v1/nodes/:id', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const { normalized, tlsInsecure } = normalizeNodePayload(request.body);
    const parsed = parseOrThrow(nodeUpdateInputSchema, normalized);
    const updated = await nodeManager.updateNode(request.params.id, {
      ...parsed,
      ...(tlsInsecure !== undefined ? { tlsInsecure } : {}),
    });

    await auditStore.record({
      actor,
      category: 'node',
      action: 'node.update',
      target: updated.id,
      nodeId: updated.id,
      outcome: 'success',
      detail: `Updated node "${updated.name}" (${updated.apiUrl})`,
    });

    return ok(updated);
  });

  app.delete<{ Params: { id: string } }>('/api/v1/nodes/:id', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const deleted = await nodeManager.deleteNode(request.params.id);

    await auditStore.record({
      actor,
      category: 'node',
      action: 'node.delete',
      target: deleted.deleted,
      nodeId: deleted.deleted,
      outcome: 'success',
      detail: `Removed remote node "${deleted.deleted}"`,
    });

    return ok(deleted);
  });

  app.post<{ Params: { id: string } }>('/api/v1/nodes/:id/test', async (request) => {
    const result = await nodeManager.testNode(request.params.id);
    return ok(result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/nodes/:id/status', async (request) => {
    const status = await nodeManager.getNodeStatus(request.params.id);
    return ok(status);
  });
}
