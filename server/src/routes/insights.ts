import {
  ERROR_CODES,
  drainUpdateRequestSchema,
  insightsRangeSchema,
  routeBenchmarkRequestSchema,
  type DrainStateResponse,
  type ExtraBackendsHealthResponse,
  type InsightsConnectionsResponse,
  type InsightsHistoryResponse,
  type InsightsOverviewResponse,
  type InsightsRange,
  type SecurityEventsResponse,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { AuditStore } from '../services/audit-store.js';
import { GateRpcError } from '../services/gate-rpc-client.js';
import type { NodeManager, ResolvedNodeClient } from '../services/node-manager.js';
import { AppError, ok, parseOrThrow } from '../utils/errors.js';

const RANGE_INTERVAL_SECONDS: Record<InsightsRange, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 10,
  '1h': 30,
  '6h': 120,
  '24h': 300,
};

function emptyOverview(): InsightsOverviewResponse & { supported: false; reason: string } {
  return {
    supported: false,
    reason: 'Gate Extra is not running or does not expose /extra/v1/insights/overview',
    timestamp: new Date().toISOString(),
    uptimeSeconds: 0,
    activeConnections: 0,
    totalConnections: 0,
    ingressBytesPerSec: 0,
    egressBytesPerSec: 0,
    totalIngressBytes: 0,
    totalEgressBytes: 0,
    avgDialLatencyMs: null,
    avgClientRttMs: null,
    avgBackendRttMs: null,
    avgJitterMs: null,
    retransmitRatePct: null,
    disconnectReasons: {},
    draining: false,
    maintenance: false,
    securityBlockedTotal: 0,
    anomalyCount: 0,
  };
}

function emptyConnections(): InsightsConnectionsResponse & { supported: false } {
  return {
    supported: false,
    timestamp: new Date().toISOString(),
    total: 0,
    connections: [],
  };
}

function emptyHistory(range: InsightsRange): InsightsHistoryResponse & { supported: false } {
  return {
    supported: false,
    range,
    intervalSeconds: RANGE_INTERVAL_SECONDS[range],
    points: [],
  };
}

function emptyBackendsHealth(): ExtraBackendsHealthResponse & { supported: false } {
  return {
    supported: false,
    timestamp: new Date().toISOString(),
    backends: [],
  };
}

function emptyDrainState(): DrainStateResponse & { supported: false } {
  return {
    supported: false,
    draining: false,
    startedAt: null,
    timeoutSeconds: 0,
    activeConnections: 0,
  };
}

function emptySecurityEvents(): SecurityEventsResponse & { supported: false } {
  return {
    supported: false,
    timestamp: new Date().toISOString(),
    blockedTotal: 0,
    anomalyCount: 0,
    activeTempBans: [],
    events: [],
  };
}

function handleNodeApiError(resolved: ResolvedNodeClient, err: unknown, actionLabel: string): never {
  if (err instanceof GateRpcError) {
    if (err.statusCode === 404) {
      throw new AppError(
        501,
        ERROR_CODES.UNSUPPORTED_IN_MODE,
        `Target node "${resolved.nodeName}" does not support ${actionLabel} (requires Gate Extra kernel).`,
      );
    }
    if (err.statusCode === 401 || err.statusCode === 403) {
      throw new AppError(
        502,
        ERROR_CODES.NODE_UNREACHABLE,
        `Authentication failed on node "${resolved.nodeName}": ${err.message}`,
      );
    }
    throw new AppError(
      502,
      resolved.isLocal ? ERROR_CODES.GATE_UNAVAILABLE : ERROR_CODES.NODE_UNREACHABLE,
      `Node "${resolved.nodeName}" returned error during ${actionLabel}: ${err.message}`,
    );
  }

  const msg = err instanceof Error ? err.message : String(err);
  throw new AppError(
    502,
    resolved.isLocal ? ERROR_CODES.GATE_UNAVAILABLE : ERROR_CODES.NODE_UNREACHABLE,
    `Failed to reach node "${resolved.nodeName}" for ${actionLabel}: ${msg}`,
  );
}

export async function registerInsightsRoutes(
  app: FastifyInstance,
  nodeManager: NodeManager,
  auditStore: AuditStore,
): Promise<void> {
  app.get<{ Querystring: { nodeId?: string } }>('/api/v1/insights/overview', async (request) => {
    const resolved = await nodeManager.resolveTargetClient(request.query.nodeId);
    if (!resolved.client) {
      return ok(emptyOverview());
    }
    try {
      const data = await resolved.client.getInsightsOverview();
      return ok(data);
    } catch (err) {
      if (resolved.isLocal && (err instanceof GateRpcError ? err.statusCode === 404 : true)) {
        return ok(emptyOverview());
      }
      handleNodeApiError(resolved, err, 'insights overview');
    }
  });

  app.get<{ Querystring: { nodeId?: string } }>('/api/v1/insights/connections', async (request) => {
    const resolved = await nodeManager.resolveTargetClient(request.query.nodeId);
    if (!resolved.client) {
      return ok(emptyConnections());
    }
    try {
      const data = await resolved.client.getInsightsConnections();
      return ok(data);
    } catch (err) {
      if (resolved.isLocal && (err instanceof GateRpcError ? err.statusCode === 404 : true)) {
        return ok(emptyConnections());
      }
      handleNodeApiError(resolved, err, 'insights connections');
    }
  });

  app.get<{ Querystring: { nodeId?: string; range?: string } }>(
    '/api/v1/insights/history',
    async (request) => {
      const rawRange = request.query.range ?? '15m';
      const range = parseOrThrow(insightsRangeSchema, rawRange);
      const resolved = await nodeManager.resolveTargetClient(request.query.nodeId);
      if (!resolved.client) {
        return ok(emptyHistory(range));
      }
      try {
        const data = await resolved.client.getInsightsHistory(range);
        return ok(data);
      } catch (err) {
        if (resolved.isLocal && (err instanceof GateRpcError ? err.statusCode === 404 : true)) {
          return ok(emptyHistory(range));
        }
        handleNodeApiError(resolved, err, 'insights history');
      }
    },
  );

  app.post<{ Querystring: { nodeId?: string } }>('/api/v1/routing/benchmark', async (request) => {
    const body = parseOrThrow(routeBenchmarkRequestSchema, request.body ?? {});
    const resolved = await nodeManager.resolveTargetClient(request.query.nodeId, 20000);
    if (!resolved.client) {
      throw new AppError(
        503,
        ERROR_CODES.GATE_UNAVAILABLE,
        'Gate Extra is not running locally; start Gate Extra to run routing benchmarks.',
      );
    }
    try {
      const data = await resolved.client.runRoutingBenchmark(body);
      return ok(data);
    } catch (err) {
      handleNodeApiError(resolved, err, 'routing benchmark');
    }
  });

  app.get<{ Querystring: { nodeId?: string } }>('/api/v1/health/backends', async (request) => {
    const resolved = await nodeManager.resolveTargetClient(request.query.nodeId);
    if (!resolved.client) {
      return ok(emptyBackendsHealth());
    }
    try {
      const data = await resolved.client.getExtraBackendsHealth();
      return ok(data);
    } catch (err) {
      if (resolved.isLocal && (err instanceof GateRpcError ? err.statusCode === 404 : true)) {
        return ok(emptyBackendsHealth());
      }
      handleNodeApiError(resolved, err, 'backend health');
    }
  });

  app.get<{ Querystring: { nodeId?: string } }>('/api/v1/draining', async (request) => {
    const resolved = await nodeManager.resolveTargetClient(request.query.nodeId);
    if (!resolved.client) {
      return ok(emptyDrainState());
    }
    try {
      const data = await resolved.client.getDrainingState();
      return ok(data);
    } catch (err) {
      if (resolved.isLocal && (err instanceof GateRpcError ? err.statusCode === 404 : true)) {
        return ok(emptyDrainState());
      }
      handleNodeApiError(resolved, err, 'draining status');
    }
  });

  app.post<{ Querystring: { nodeId?: string } }>('/api/v1/draining', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const body = parseOrThrow(drainUpdateRequestSchema, request.body ?? {});
    const resolved = await nodeManager.resolveTargetClient(request.query.nodeId);

    if (!resolved.client) {
      await auditStore.record({
        actor,
        category: 'draining',
        action: body.draining ? 'draining.enable' : 'draining.disable',
        nodeId: resolved.nodeId,
        outcome: 'failure',
        detail: 'Gate Extra is not running locally',
      });
      throw new AppError(
        503,
        ERROR_CODES.GATE_UNAVAILABLE,
        'Gate Extra is not running locally; cannot toggle connection draining.',
      );
    }

    try {
      const data = await resolved.client.setDrainingState(body);
      await auditStore.record({
        actor,
        category: 'draining',
        action: body.draining ? 'draining.enable' : 'draining.disable',
        nodeId: resolved.nodeId,
        outcome: 'success',
        detail: body.reason
          ? `draining=${body.draining} (${body.reason})`
          : `draining=${body.draining}`,
      });
      return ok(data);
    } catch (err) {
      await auditStore.record({
        actor,
        category: 'draining',
        action: body.draining ? 'draining.enable' : 'draining.disable',
        nodeId: resolved.nodeId,
        outcome: 'failure',
        detail: err instanceof Error ? err.message : String(err),
      });
      handleNodeApiError(resolved, err, 'connection draining update');
    }
  });

  app.get<{ Querystring: { nodeId?: string } }>('/api/v1/security/events', async (request) => {
    const resolved = await nodeManager.resolveTargetClient(request.query.nodeId);
    if (!resolved.client) {
      return ok(emptySecurityEvents());
    }
    try {
      const data = await resolved.client.getSecurityEvents();
      return ok(data);
    } catch (err) {
      if (resolved.isLocal && (err instanceof GateRpcError ? err.statusCode === 404 : true)) {
        return ok(emptySecurityEvents());
      }
      handleNodeApiError(resolved, err, 'security events');
    }
  });
}
