import {
  networkDiagnosticRequestSchema,
  proxyLineInputSchema,
  quickForwardRequestSchema,
  validateListenersRequestSchema,
  type ProxyLineInput,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { AuditStore } from '../services/audit-store.js';
import type { NodeManager } from '../services/node-manager.js';
import type { RuntimeManager } from '../services/runtime-manager.js';
import { ok, parseOrThrow } from '../utils/errors.js';

export interface ListenersRoutesOptions {
  runtimeManager: RuntimeManager;
  auditStore?: AuditStore;
  nodeManager?: NodeManager;
}

function isDirectProxyLineInput(
  body: unknown,
): body is ProxyLineInput {
  return (
    typeof body === 'object' &&
    body !== null &&
    'listenPort' in body &&
    'targetPort' in body &&
    'mode' in body
  );
}

/**
 * Registers proxy listener management and port inventory endpoints:
 * - GET    /api/v1/listeners
 * - POST   /api/v1/listeners
 * - PUT    /api/v1/listeners/:id
 * - POST   /api/v1/listeners/:id/enable
 * - POST   /api/v1/listeners/:id/disable
 * - DELETE /api/v1/listeners/:id
 * - POST   /api/v1/listeners/validate
 * - GET    /api/v1/ports
 */
export async function registerListenersRoutes(
  app: FastifyInstance,
  runtimeManager: RuntimeManager,
  auditStore?: AuditStore,
  nodeManager?: NodeManager,
): Promise<void> {
  const listenerManager = runtimeManager.getListenerManager();

  app.get<{ Querystring: { refresh?: string } }>('/api/v1/listeners', async (request) => {
    const forceRefreshHealth = request.query.refresh === 'true' || request.query.refresh === '1';
    const state = await listenerManager.getState({ forceRefreshHealth });
    return ok(state);
  });

  app.post('/api/v1/listeners', async (request, reply) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const parsed = parseOrThrow(proxyLineInputSchema, request.body ?? {});
    const input: ProxyLineInput = {
      ...parsed,
      fallback: parsed.fallback
        ? { ...parsed.fallback, motd: parsed.fallback.motd ?? '' }
        : parsed.fallback,
    };
    const saved = await listenerManager.createLine(input);
    await auditStore?.record({
      actor,
      category: 'listener',
      action: 'listener.create',
      target: saved.line?.id ?? input.name,
      nodeId: 'local',
      outcome: 'success',
      detail: `${input.name} (${input.listenHost}:${input.listenPort} -> ${input.targetHost}:${input.targetPort})`,
    });
    return reply.status(201).send(ok(saved));
  });

  app.put<{ Params: { id: string } }>('/api/v1/listeners/:id', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const parsed = parseOrThrow(proxyLineInputSchema, request.body ?? {});
    const input: ProxyLineInput = {
      ...parsed,
      fallback: parsed.fallback
        ? { ...parsed.fallback, motd: parsed.fallback.motd ?? '' }
        : parsed.fallback,
    };
    const saved = await listenerManager.updateLine(request.params.id, input);
    await auditStore?.record({
      actor,
      category: 'listener',
      action: 'listener.update',
      target: request.params.id,
      nodeId: 'local',
      outcome: 'success',
      detail: `${input.name} (${input.listenHost}:${input.listenPort} -> ${input.targetHost}:${input.targetPort})`,
    });
    return ok(saved);
  });

  app.post<{ Params: { id: string } }>('/api/v1/listeners/:id/enable', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const saved = await listenerManager.setLineEnabled(request.params.id, true);
    await auditStore?.record({
      actor,
      category: 'listener',
      action: 'listener.enable',
      target: request.params.id,
      nodeId: 'local',
      outcome: 'success',
    });
    return ok(saved);
  });

  app.post<{ Params: { id: string } }>('/api/v1/listeners/:id/disable', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const saved = await listenerManager.setLineEnabled(request.params.id, false);
    await auditStore?.record({
      actor,
      category: 'listener',
      action: 'listener.disable',
      target: request.params.id,
      nodeId: 'local',
      outcome: 'success',
    });
    return ok(saved);
  });

  app.delete<{ Params: { id: string } }>('/api/v1/listeners/:id', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const saved = await listenerManager.deleteLine(request.params.id);
    await auditStore?.record({
      actor,
      category: 'listener',
      action: 'listener.delete',
      target: request.params.id,
      nodeId: 'local',
      outcome: 'success',
    });
    return ok(saved);
  });

  app.post('/api/v1/listeners/validate', async (request) => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      parseOrThrow(validateListenersRequestSchema, body);
    }

    const rawObj = body as Record<string, unknown>;
    if (isDirectProxyLineInput(rawObj)) {
      const result = await listenerManager.validateCandidate({
        line: rawObj as ProxyLineInput & { id?: string },
      });
      return ok(result);
    }

    if ('line' in rawObj || 'lines' in rawObj) {
      const result = await listenerManager.validateCandidate({
        line:
          rawObj.line && typeof rawObj.line === 'object'
            ? (rawObj.line as ProxyLineInput & { id?: string })
            : undefined,
        lines: Array.isArray(rawObj.lines)
          ? (rawObj.lines as Array<ProxyLineInput & { id?: string }>)
          : undefined,
        excludeLineId:
          typeof rawObj.excludeLineId === 'string' ? rawObj.excludeLineId : undefined,
      });
      return ok(result);
    }

    // Empty object validates current persisted lines
    const result = await listenerManager.validateCandidate({});
    return ok(result);
  });

  app.post('/api/v1/listeners/quick-forward', async (request, reply) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const parsed = parseOrThrow(quickForwardRequestSchema, request.body ?? {});
    const result = await listenerManager.quickForward(parsed);
    await auditStore?.record({
      actor,
      category: 'listener',
      action: 'listener.quick_forward',
      target: result.line.id,
      nodeId: 'local',
      outcome: 'success',
      detail: `${result.connectAddress} -> ${parsed.targetHost}:${parsed.targetPort}`,
    });
    return reply.status(201).send(ok(result));
  });

  app.post<{ Querystring: { nodeId?: string } }>(
    '/api/v1/listeners/diagnostics',
    async (request) => {
      const parsed = parseOrThrow(networkDiagnosticRequestSchema, request.body ?? {});
      const nodeId = request.query?.nodeId?.trim();
      if (nodeId && nodeId !== 'local' && nodeManager) {
        const resolved = await nodeManager.resolveTargetClient(nodeId, 15000);
        const report = await listenerManager.runDiagnostics(parsed, resolved.client);
        return ok(report);
      }
      const report = await listenerManager.runDiagnostics(parsed);
      return ok(report);
    },
  );

  app.post<{ Params: { id: string }; Body?: { samples?: number } }>(
    '/api/v1/listeners/:id/diagnostics',
    async (request) => {
      const samples =
        typeof request.body?.samples === 'number' && Number.isInteger(request.body.samples)
          ? Math.min(6, Math.max(1, request.body.samples))
          : 4;
      const report = await listenerManager.runLineDiagnostics(request.params.id, samples);
      return ok(report);
    },
  );

  app.get('/api/v1/ports', async () => {
    const ports = await listenerManager.getPortInventory();
    return ok({
      ports,
      portInventory: ports,
    });
  });
}

/**
 * Fastify plugin export for `app.register(listenersRoutes, { runtimeManager })`
 * or direct invocation `await listenersRoutes(app, { runtimeManager })`.
 */
export async function listenersRoutes(
  app: FastifyInstance,
  opts: ListenersRoutesOptions,
): Promise<void> {
  await registerListenersRoutes(app, opts.runtimeManager, opts.auditStore, opts.nodeManager);
}
