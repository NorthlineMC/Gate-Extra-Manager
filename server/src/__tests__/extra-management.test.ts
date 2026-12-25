import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  ERROR_CODES,
  SECRET_UNCHANGED_SENTINEL,
  type ProxyLine,
} from '@gate-manager/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditStore } from '../services/audit-store.js';
import { buildGateExtraListenersConfig } from '../services/listener-manager.js';
import { runHostNetworkDiagnostics } from '../services/network-diagnostics.js';
import { createInitializedApp, type InitializedTestApp } from './helpers.js';

interface MockExtraNodeServer {
  baseUrl: string;
  requiredToken: string;
  draining: boolean;
  receivedAuthHeaders: string[];
  close: () => Promise<void>;
}

async function startMockGateExtraNode(requiredToken = 'node-secret-token-xyz'): Promise<MockExtraNodeServer> {
  let draining = false;
  let drainReason = '';
  const receivedAuthHeaders: string[] = [];

  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization ?? '';
    receivedAuthHeaders.push(auth);

    if (requiredToken && auth !== `Bearer ${requiredToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'unauthorized', message: 'Invalid Bearer token' }));
      return;
    }

    const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> = {};
      if (rawBody) {
        try {
          body = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          // ignore
        }
      }

      const sendJson = (status: number, payload: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      if (urlObj.pathname === '/extra/v1/listeners' && req.method === 'GET') {
        return sendJson(200, {
          engine: 'gate_extra',
          version: '0.84.17-extra',
          hotReloadSupported: true,
          primaryBind: '0.0.0.0:25565',
          listeners: [],
          lastReload: { started: [], stopped: [], updated: [], affected: [], unaffected: [] },
          totalIngressBytes: 123456,
          totalEgressBytes: 654321,
        });
      }

      if (urlObj.pathname === '/extra/v1/insights/overview' && req.method === 'GET') {
        return sendJson(200, {
          timestamp: new Date().toISOString(),
          uptimeSeconds: 420,
          activeConnections: 12,
          totalConnections: 150,
          ingressBytesPerSec: 10240,
          egressBytesPerSec: 20480,
          totalIngressBytes: 123456,
          totalEgressBytes: 654321,
          avgDialLatencyMs: 8.5,
          avgClientRttMs: 24.2,
          avgBackendRttMs: 6.1,
          avgJitterMs: 1.8,
          retransmitRatePct: 0.1,
          disconnectReasons: { client_eof: 10 },
          draining,
          maintenance: false,
          securityBlockedTotal: 3,
          anomalyCount: 1,
        });
      }

      if (urlObj.pathname === '/extra/v1/insights/connections' && req.method === 'GET') {
        return sendJson(200, {
          timestamp: new Date().toISOString(),
          total: 1,
          connections: [
            {
              id: 'conn-1',
              listenerId: 'line-a',
              listenAddr: '0.0.0.0:25565',
              clientAddr: '203.0.113.10:51234',
              virtualHost: 'play.example.com',
              backendAddr: '10.0.0.5:25565',
              outbound: 'direct',
              protocol: 767,
              state: 'forwarding',
              connectedAt: new Date().toISOString(),
              durationMs: 12000,
              dialLatencyMs: 5.2,
              ingressBytes: 4096,
              egressBytes: 8192,
              clientTcp: {
                kernelSupported: true,
                rttMs: 22.1,
                rttVarMs: 2.3,
                retransmits: 0,
                totalRetrans: 0,
                retransmitRatePct: 0,
                sendQueueBytes: 0,
                recvQueueBytes: 0,
                sndCwnd: 10,
              },
              backendTcp: {
                kernelSupported: true,
                rttMs: 4.5,
                rttVarMs: 0.4,
                retransmits: 0,
                totalRetrans: 0,
                retransmitRatePct: 0,
                sendQueueBytes: 0,
                recvQueueBytes: 0,
                sndCwnd: 10,
              },
            },
          ],
        });
      }

      if (urlObj.pathname === '/extra/v1/insights/history' && req.method === 'GET') {
        const range = urlObj.searchParams.get('range') ?? '15m';
        return sendJson(200, {
          range,
          intervalSeconds: 5,
          points: [
            {
              timestamp: new Date().toISOString(),
              activeConnections: 12,
              ingressBytesPerSec: 10240,
              egressBytesPerSec: 20480,
              avgClientRttMs: 24.2,
              avgBackendRttMs: 6.1,
              avgDialLatencyMs: 8.5,
              retransmitRatePct: 0.1,
              securityBlockedDelta: 1,
            },
          ],
        });
      }

      if (urlObj.pathname === '/extra/v1/routing/benchmark' && req.method === 'POST') {
        return sendJson(200, {
          checkedAt: new Date().toISOString(),
          durationMs: 45,
          target: String(body.target ?? ''),
          recommendedOutbound: 'direct',
          candidates: [
            {
              outbound: 'direct',
              outboundType: 'direct',
              backend: String(body.target ?? ''),
              dialedAddr: String(body.target ?? ''),
              reachable: true,
              samples: Number(body.samples ?? 3),
              succeeded: Number(body.samples ?? 3),
              failed: 0,
              lossPercent: 0,
              tcpMinMs: 4.1,
              tcpAvgMs: 5.2,
              tcpMaxMs: 6.3,
              jitterMs: 0.7,
              slpAvgMs: 9.1,
              score: 96,
              recommended: true,
            },
          ],
        });
      }

      if (urlObj.pathname === '/extra/v1/health/backends' && req.method === 'GET') {
        return sendJson(200, {
          timestamp: new Date().toISOString(),
          backends: [
            {
              listenerId: 'line-a',
              backend: '10.0.0.5:25565',
              role: 'primary',
              weight: 10,
              healthy: true,
              status: 'online',
              mode: 'slp',
              latencyMs: 6.2,
              consecutiveFailures: 0,
              consecutiveSuccesses: 5,
              lastCheckedAt: new Date().toISOString(),
            },
          ],
        });
      }

      if (urlObj.pathname === '/extra/v1/draining' && req.method === 'GET') {
        return sendJson(200, {
          draining,
          startedAt: draining ? new Date().toISOString() : null,
          timeoutSeconds: 60,
          activeConnections: 12,
          ...(drainReason ? { reason: drainReason } : {}),
        });
      }

      if (urlObj.pathname === '/extra/v1/draining' && req.method === 'POST') {
        draining = Boolean(body.draining);
        drainReason = typeof body.reason === 'string' ? body.reason : '';
        return sendJson(200, {
          draining,
          startedAt: draining ? new Date().toISOString() : null,
          timeoutSeconds: Number(body.timeoutSeconds ?? 60),
          activeConnections: 12,
          ...(drainReason ? { reason: drainReason } : {}),
        });
      }

      if (urlObj.pathname === '/extra/v1/security/events' && req.method === 'GET') {
        return sendJson(200, {
          timestamp: new Date().toISOString(),
          blockedTotal: 3,
          anomalyCount: 1,
          activeTempBans: [
            {
              ip: '198.51.100.42',
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              reason: 'burst_threshold_exceeded',
            },
          ],
          events: [
            {
              id: 'sec-1',
              timestamp: new Date().toISOString(),
              type: 'conn_rate_limited',
              remoteIp: '198.51.100.42',
              listenerId: 'line-a',
              detail: 'Exceeded newConnRateLimit',
            },
          ],
        });
      }

      if (urlObj.pathname === '/minekube.gate.v1.GateService/GetStatus' && req.method === 'POST') {
        return sendJson(200, {
          version: '0.84.17-extra',
          mode: 'PROXY_MODE_LITE',
          lite: { connections: 12, routes: 2 },
        });
      }

      return sendJson(404, { code: 'not_found', message: 'Not found' });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock Gate Extra server');
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    requiredToken,
    get draining() {
      return draining;
    },
    receivedAuthHeaders,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

describe('Gate Extra Manager: Multi-Node, Audit Logs, Insights & Enhanced Config', () => {
  let ctx: InitializedTestApp;
  let mockNode: MockExtraNodeServer;

  beforeEach(async () => {
    ctx = await createInitializedApp({ tmpPrefix: 'gate-extra-mgmt-' });
    mockNode = await startMockGateExtraNode('super-secret-remote-token');
  });

  afterEach(async () => {
    await mockNode.close().catch(() => undefined);
    await ctx.cleanup();
  });

  it('manages local + remote nodes with masked authToken, sentinel preservation, test & status', async () => {
    // 1. Default list includes built-in local node
    const list1 = await ctx.injectAuth('/api/v1/nodes');
    expect(list1.statusCode).toBe(200);
    expect(list1.json().data.nodes).toHaveLength(1);
    expect(list1.json().data.nodes[0].id).toBe('local');
    expect(list1.json().data.nodes[0].kind).toBe('local');

    // Cannot delete local node
    const delLocal = await ctx.injectAuth({ method: 'DELETE', url: '/api/v1/nodes/local' });
    expect(delLocal.statusCode).toBe(400);

    // 2. Create remote node with Bearer token
    const createRes = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/nodes',
      payload: {
        name: 'HK Edge 01',
        kind: 'remote',
        apiUrl: mockNode.baseUrl,
        authToken: 'super-secret-remote-token',
        tags: ['asia', 'edge'],
        enabled: true,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json().data;
    expect(created.name).toBe('HK Edge 01');
    expect(created.hasAuthToken).toBe(true);
    expect(created.authToken).toBeUndefined();
    expect(JSON.stringify(created)).not.toContain('super-secret-remote-token');

    // 3. Test connectivity with valid token
    const testOk = await ctx.injectAuth({
      method: 'POST',
      url: `/api/v1/nodes/${created.id}/test`,
    });
    expect(testOk.statusCode).toBe(200);
    expect(testOk.json().data.reachable).toBe(true);
    expect(testOk.json().data.authenticated).toBe(true);
    expect(testOk.json().data.engine).toBe('gate_extra');

    // 4. Update node name with SECRET_UNCHANGED_SENTINEL -> keeps token working
    const updateRes = await ctx.injectAuth({
      method: 'PUT',
      url: `/api/v1/nodes/${created.id}`,
      payload: {
        name: 'HK Edge 01 (Renamed)',
        authToken: SECRET_UNCHANGED_SENTINEL,
      },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json().data.name).toBe('HK Edge 01 (Renamed)');
    expect(updateRes.json().data.hasAuthToken).toBe(true);

    // 5. Status check probes live telemetry over Bearer auth
    const statusRes = await ctx.injectAuth(`/api/v1/nodes/${created.id}/status`);
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().data.status).toBe('online');
    expect(statusRes.json().data.activeConnections).toBe(12);
    expect(statusRes.json().data.totalIngressBytes).toBe(123456);

    // 6. Wrong token -> test reports reachable=true, authenticated=false
    await ctx.injectAuth({
      method: 'PUT',
      url: `/api/v1/nodes/${created.id}`,
      payload: { authToken: 'wrong-token' },
    });
    const testBadAuth = await ctx.injectAuth({
      method: 'POST',
      url: `/api/v1/nodes/${created.id}/test`,
    });
    expect(testBadAuth.statusCode).toBe(200);
    expect(testBadAuth.json().data.reachable).toBe(true);
    expect(testBadAuth.json().data.authenticated).toBe(false);

    // 7. Delete remote node
    const delRes = await ctx.injectAuth({
      method: 'DELETE',
      url: `/api/v1/nodes/${created.id}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().data.deleted).toBe(created.id);
  });

  it('serves honest empty states when local Gate is stopped and proxies all insights/HA/security routes for remote nodes', async () => {
    // Local Gate is stopped -> GET endpoints return honest empty/unsupported data (zero fake metrics)
    const localOverview = await ctx.injectAuth('/api/v1/insights/overview');
    expect(localOverview.statusCode).toBe(200);
    expect(localOverview.json().data.supported).toBe(false);
    expect(localOverview.json().data.activeConnections).toBe(0);
    expect(localOverview.json().data.avgClientRttMs).toBeNull();

    const localHistory = await ctx.injectAuth('/api/v1/insights/history?range=5m');
    expect(localHistory.statusCode).toBe(200);
    expect(localHistory.json().data.points).toEqual([]);

    const badRange = await ctx.injectAuth('/api/v1/insights/history?range=invalid');
    expect(badRange.statusCode).toBe(400);

    const localBench = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/routing/benchmark',
      payload: { target: '127.0.0.1:25565' },
    });
    expect(localBench.statusCode).toBe(503);
    expect(localBench.json().error.code).toBe(ERROR_CODES.GATE_UNAVAILABLE);

    // Register remote Gate Extra node
    const nodeRes = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/nodes',
      payload: {
        name: 'Tokyo Node',
        kind: 'remote',
        apiUrl: mockNode.baseUrl,
        authToken: 'super-secret-remote-token',
      },
    });
    const nodeId = nodeRes.json().data.id as string;

    // Overview
    const ov = await ctx.injectAuth(`/api/v1/insights/overview?nodeId=${nodeId}`);
    expect(ov.statusCode).toBe(200);
    expect(ov.json().data.activeConnections).toBe(12);
    expect(ov.json().data.avgClientRttMs).toBe(24.2);

    // Connections
    const conns = await ctx.injectAuth(`/api/v1/insights/connections?nodeId=${nodeId}`);
    expect(conns.statusCode).toBe(200);
    expect(conns.json().data.total).toBe(1);
    expect(conns.json().data.connections[0].clientTcp.rttMs).toBe(22.1);

    // History
    const hist = await ctx.injectAuth(`/api/v1/insights/history?range=5m&nodeId=${nodeId}`);
    expect(hist.statusCode).toBe(200);
    expect(hist.json().data.range).toBe('5m');
    expect(hist.json().data.points).toHaveLength(1);

    // Benchmark
    const bench = await ctx.injectAuth({
      method: 'POST',
      url: `/api/v1/routing/benchmark?nodeId=${nodeId}`,
      payload: { target: 'mc.hypixel.net:25565', samples: 3 },
    });
    expect(bench.statusCode).toBe(200);
    expect(bench.json().data.recommendedOutbound).toBe('direct');
    expect(bench.json().data.candidates).toHaveLength(1);

    // Backends health
    const health = await ctx.injectAuth(`/api/v1/health/backends?nodeId=${nodeId}`);
    expect(health.statusCode).toBe(200);
    expect(health.json().data.backends).toHaveLength(1);
    expect(health.json().data.backends[0].healthy).toBe(true);

    // Draining GET -> POST -> GET
    const drain1 = await ctx.injectAuth(`/api/v1/draining?nodeId=${nodeId}`);
    expect(drain1.statusCode).toBe(200);
    expect(drain1.json().data.draining).toBe(false);

    const drainOn = await ctx.injectAuth({
      method: 'POST',
      url: `/api/v1/draining?nodeId=${nodeId}`,
      payload: { draining: true, timeoutSeconds: 45, reason: 'rolling upgrade' },
    });
    expect(drainOn.statusCode).toBe(200);
    expect(drainOn.json().data.draining).toBe(true);
    expect(drainOn.json().data.reason).toBe('rolling upgrade');

    // Security events
    const sec = await ctx.injectAuth(`/api/v1/security/events?nodeId=${nodeId}`);
    expect(sec.statusCode).toBe(200);
    expect(sec.json().data.blockedTotal).toBe(3);
    expect(sec.json().data.events).toHaveLength(1);

    // Non-existent nodeId -> 404
    const missing = await ctx.injectAuth('/api/v1/insights/overview?nodeId=does-not-exist');
    expect(missing.statusCode).toBe(404);
  });

  it('records and filters real management audit logs and bounds storage cleanly', async () => {
    // Trigger node create + config backup
    await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/nodes',
      payload: { name: 'Audit Node', kind: 'remote', apiUrl: mockNode.baseUrl },
    });
    await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/config/backups',
      payload: { note: 'audit test' },
    });

    const allAudit = await ctx.injectAuth('/api/v1/audit');
    expect(allAudit.statusCode).toBe(200);
    const entries = allAudit.json().data.entries as Array<{ action: string; actor: string }>;
    expect(entries.some((e) => e.action === 'setup.initialize')).toBe(true);
    expect(entries.some((e) => e.action === 'node.create')).toBe(true);
    expect(entries.some((e) => e.action === 'config.backup_create')).toBe(true);

    // Filter by action
    const filtered = await ctx.injectAuth('/api/v1/audit?action=node.create&actor=admin&limit=5');
    expect(filtered.statusCode).toBe(200);
    expect(filtered.json().data.entries).toHaveLength(1);
    expect(filtered.json().data.entries[0].action).toBe('node.create');

    // Bounded AuditStore unit check
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'audit-bound-'));
    try {
      const store = new AuditStore(tmpDir, 15);
      await store.init();
      for (let i = 0; i < 25; i++) {
        await store.record({
          actor: 'admin',
          category: 'config',
          action: `test.action.${i}`,
          outcome: 'success',
        });
      }
      const q = store.query({ limit: 100 });
      expect(q.total).toBe(15);
      expect(q.entries[0].action).toBe('test.action.24');
      expect(q.entries[14].action).toBe('test.action.10');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('generates enhanced extra.listeners fields, syncs extra global settings, emits diagnostic facts/conclusions, and auto-rolls back failed config applies', async () => {
    // 1. Enhanced listener config generation
    const enhancedLine: ProxyLine = {
      id: 'edge-1',
      name: 'Edge Line',
      enabled: true,
      mode: 'multi_domain',
      listenHost: '0.0.0.0',
      listenPort: 25565,
      hosts: ['play.example.com'],
      targetHost: '10.0.0.10',
      targetPort: 25565,
      strategy: 'weighted',
      backupBackends: ['10.0.0.11:25565'],
      weights: [5, 2],
      outbound: 'socks-hk',
      outbounds: ['socks-hk', 'direct'],
      outboundStrategy: 'lowest_latency',
      resolveSRV: true,
      dnsTTL: '30s',
      proxyProtocol: true,
      proxyProtocolMode: 'both',
      preserveHandshakeSuffix: true,
      healthCheck: { enabled: true, mode: 'slp', interval: '10s', timeout: '3s' },
      maintenance: { enabled: false, motd: 'Under maintenance' },
      statusOverride: { enabled: true, motd: 'Custom MOTD', maxPlayers: 500 },
    };

    const generated = buildGateExtraListenersConfig([enhancedLine]);
    expect(generated).toHaveLength(1);
    expect(generated[0]).toMatchObject({
      id: 'edge-1',
      strategy: 'weighted',
      backupBackends: ['10.0.0.11:25565'],
      weights: [5, 2],
      outbound: 'socks-hk',
      outbounds: ['socks-hk', 'direct'],
      outboundStrategy: 'lowest_latency',
      resolveSRV: true,
      dnsTTL: '30s',
      proxyProtocolMode: 'both',
      preserveHandshakeSuffix: true,
      healthCheck: { enabled: true, mode: 'slp', interval: '10s', timeout: '3s' },
      maintenance: { enabled: false, motd: 'Under maintenance' },
      statusOverride: { enabled: true, motd: 'Custom MOTD', maxPlayers: 500 },
    });

    // 2. Global extra.* settings sync + secret masking & sentinel
    const putExtra = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/settings/extra',
      payload: {
        drainTimeout: '30s',
        outbounds: [
          { name: 'direct', type: 'direct', ipFamily: 'auto' },
          {
            name: 'socks-hk',
            type: 'socks5',
            address: '127.0.0.1:1080',
            username: 'u',
            password: 'outbound-secret-password',
          },
        ],
        apiAuth: {
          enabled: true,
          token: 'extra-api-bearer-secret',
          allowLoopbackWithoutAuth: true,
        },
        security: {
          maxConnectionsPerIP: 20,
          denyList: ['198.51.100.0/24'],
        },
      },
    });
    expect(putExtra.statusCode).toBe(200);
    expect(putExtra.json().data.apiAuth.token).toBe('');
    expect(putExtra.json().data.apiAuth.tokenSet).toBe(true);

    // Update with SECRET_UNCHANGED_SENTINEL -> preserves secrets in config.yml
    await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/settings/extra',
      payload: {
        drainTimeout: '45s',
        apiAuth: {
          enabled: true,
          token: SECRET_UNCHANGED_SENTINEL,
          allowLoopbackWithoutAuth: false,
        },
      },
    });
    const rawCfg = (await ctx.injectAuth('/api/v1/config/raw')).json().data.yaml as string;
    expect(rawCfg).toContain('extra-api-bearer-secret');
    expect(rawCfg).toContain('drainTimeout: 45s');
    expect(rawCfg).not.toContain(SECRET_UNCHANGED_SENTINEL);

    // 3. Host diagnostics emits structured facts[] and conclusions[]
    const diag = await runHostNetworkDiagnostics({
      target: '127.0.0.1:1',
      samples: 1,
    });
    expect(diag.facts && diag.facts.length).toBeGreaterThan(0);
    expect(diag.facts?.every((f) => f.source === 'measured')).toBe(true);
    expect(diag.conclusions && diag.conclusions.length).toBeGreaterThan(0);
    expect(diag.conclusions?.[0].basisFactIds.length).toBeGreaterThan(0);

    // 4. Automatic rollback on config apply failure + audit entry
    const beforeYaml = (await ctx.injectAuth('/api/v1/config/raw')).json().data.yaml as string;
    const spy = vi
      .spyOn(ctx.runtimeManager.getAdapter(), 'onConfigSaved')
      .mockRejectedValueOnce(new Error('Simulated Gate apply rejection'));

    const modifiedYaml = beforeYaml.replace('drainTimeout: 45s', 'drainTimeout: 99s');
    const failedSave = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/config/raw',
      payload: { yaml: modifiedYaml, reload: true },
    });
    spy.mockRestore();

    expect(failedSave.statusCode).toBe(502);
    const afterYaml = (await ctx.injectAuth('/api/v1/config/raw')).json().data.yaml as string;
    expect(afterYaml).toContain('drainTimeout: 45s');
    expect(afterYaml).not.toContain('drainTimeout: 99s');

    const rollbackAudit = await ctx.injectAuth('/api/v1/audit?action=config.auto_rollback');
    expect(rollbackAudit.statusCode).toBe(200);
    expect(rollbackAudit.json().data.entries).toHaveLength(1);
    expect(rollbackAudit.json().data.entries[0].outcome).toBe('failure');
  });
});
