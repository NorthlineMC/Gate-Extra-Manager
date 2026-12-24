import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GateRpcClient } from '../services/gate-rpc-client.js';
import { probeMinecraftServer } from '../services/slp-prober.js';
import { createInitializedApp, type InitializedTestApp } from './helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..', '..');
const REAL_GATE_BIN = path.join(
  PROJECT_ROOT,
  'data',
  'bin',
  process.platform === 'win32' ? 'gate.exe' : 'gate',
);
const REAL_GATE_EXTRA_BIN = path.join(
  PROJECT_ROOT,
  'data',
  'bin',
  process.platform === 'win32' ? 'gate-extra.exe' : 'gate-extra',
);
const HAS_REAL_GATE = fs.existsSync(REAL_GATE_BIN);
const HAS_REAL_GATE_EXTRA = fs.existsSync(REAL_GATE_EXTRA_BIN);

const TEST_PROXY_BIND = '127.0.0.1:25596';
const TEST_API_BIND = '127.0.0.1:18086';

function encodeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let temp = v & 0x7f;
    v >>>= 7;
    if (v !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function wrapMcPacket(packetId: number, payload: Buffer): Buffer {
  const body = Buffer.concat([encodeVarInt(packetId), payload]);
  return Buffer.concat([encodeVarInt(body.length), body]);
}

async function allocateFreeTcpPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as net.AddressInfo;
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function startTestMcSlpServer(opts: {
  versionName: string;
  motd: string;
  online: number;
  max: number;
}): Promise<{ server: net.Server; host: string; port: number; address: string; close: () => Promise<void> }> {
  const statusPayload = {
    version: { name: opts.versionName, protocol: 769 },
    players: { max: opts.max, online: opts.online },
    description: { text: opts.motd },
  };
  const jsonBytes = Buffer.from(JSON.stringify(statusPayload), 'utf8');
  const statusPacket = wrapMcPacket(
    0x00,
    Buffer.concat([encodeVarInt(jsonBytes.length), jsonBytes]),
  );

  const server = net.createServer((socket) => {
    socket.on('error', () => undefined);
    let sentStatus = false;
    socket.on('data', (chunk) => {
      if (!sentStatus) {
        sentStatus = true;
        socket.write(statusPacket);
      } else {
        const pongPayload = chunk.subarray(chunk.length - 8);
        socket.write(wrapMcPacket(0x01, pongPayload));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  return {
    server,
    host: '127.0.0.1',
    port: addr.port,
    address: `127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function waitForWsMessage(
  ws: WebSocket,
  predicate: (msg: { type: string; payload: Record<string, unknown> }) => boolean,
  timeoutMs = 5000,
): Promise<{ type: string; timestamp: string; payload: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMsg);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    const onMsg = (ev: MessageEvent) => {
      const parsed = JSON.parse(String(ev.data)) as {
        type: string;
        timestamp: string;
        payload: Record<string, unknown>;
      };
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        resolve(parsed);
      }
    };
    ws.addEventListener('message', onMsg);
  });
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!HAS_REAL_GATE)('Real Minekube Gate Binary End-to-End Integration', () => {
  let ctx: InitializedTestApp;
  let wsBaseUrl: string;
  let mockBackend: Awaited<ReturnType<typeof startTestMcSlpServer>>;
  let startedPid: number | null = null;

  beforeAll(async () => {
    mockBackend = await startTestMcSlpServer({
      versionName: 'Paper 1.21.4 E2E',
      motd: 'Real E2E Backend',
      online: 3,
      max: 50,
    });

    ctx = await createInitializedApp({
      tmpPrefix: 'gate-manager-real-e2e-',
      beforeCreateApp: async (dataDir) => {
        // Write isolated Gate config using dedicated test ports (never pollutes data/config.yml)
        const testConfigYaml = `# Real Gate E2E Test Configuration
config:
  bind: ${TEST_PROXY_BIND}
  onlineMode: false
  servers:
    lobby: ${mockBackend.address}
  try:
    - lobby
  status:
    motd: |-
      §b§lReal Gate E2E Proxy
      §7Verified Live Binary
    showMaxPlayers: 250
  lite:
    enabled: false
    routes: []
api:
  enabled: true
  bind: ${TEST_API_BIND}
healthService:
  enabled: false
  bind: 127.0.0.1:19091
noAutoReload: false
`;
        await fsp.writeFile(path.join(dataDir, 'config.yml'), testConfigYaml, 'utf8');
      },
      setup: {
        gateApiBind: TEST_API_BIND,
        runtimeMode: 'managed',
        gateBinaryPath: REAL_GATE_BIN,
      },
    });

    await ctx.runtimeManager.updateManagerSettings({
      runtimeMode: 'managed',
      gateBinaryPath: REAL_GATE_BIN,
      autoStart: false,
      autoRestart: false,
    });

    const listenAddr = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    wsBaseUrl = listenAddr.replace(/^http/, 'ws');
  });

  afterAll(async () => {
    try {
      await ctx?.cleanup();
    } catch {
      // ignore
    }
    if (mockBackend) {
      await mockBackend.close();
    }
  });

  it(
    'starts real gate.exe, streams real logs/status over WS, runs real SLP & ConnectRPC ops, hot-reloads Lite via mergePatch, and stops cleanly with 0 orphans',
    async () => {
      // 1. Start real gate.exe via POST /api/v1/runtime/start
      const startRes = await ctx.injectAuth({
        method: 'POST',
        url: '/api/v1/runtime/start',
        payload: {},
      });
      expect(startRes.statusCode).toBe(200);
      expect(startRes.json().data.runtimeState).toBe('running');

      const statusRes = await ctx.injectAuth('/api/v1/status');
      expect(statusRes.statusCode).toBe(200);
      const st = statusRes.json().data;
      expect(st.runtimeState).toBe('running');
      expect(st.runtimeMode).toBe('managed');
      expect(st.proxyMode).toBe('proxy');
      expect(st.pid).toBeGreaterThan(0);
      startedPid = st.pid;
      expect(st.gateVersion).toBe('v0.84.17');
      expect(st.gateApi.connected).toBe(true);
      expect(st.binary.found).toBe(true);
      expect(st.summary.memoryMB).toBeGreaterThan(0);
      expect(st.summary.goroutines).toBeNull();
      expect(st.summary.connectionsPerSec).toBeNull();
      expect(st.summary.ingressBytesPerSec).toBeNull();
      expect(st.summary.egressBytesPerSec).toBeNull();

      // 2. Verify /api/v1/ws/logs receives real parsed Gate startup logs (clean logger/message, no Go caller prefix)
      const wsLogs = new WebSocket(
        `${wsBaseUrl}/api/v1/ws/logs?tail=100&token=${encodeURIComponent(ctx.token)}`,
      );
      const logSnapPromise = waitForWsMessage(wsLogs, (m) => m.type === 'log.snapshot');
      await new Promise<void>((resolve, reject) => {
        wsLogs.addEventListener('open', () => resolve(), { once: true });
        wsLogs.addEventListener('error', (err) => reject(err), { once: true });
      });
      const logSnap = await logSnapPromise;
      const logEntries = logSnap.payload.entries as Array<{
        logger: string;
        message: string;
      }>;
      const gateStartupLog = logEntries.find((e) => e.message.includes('starting Gate proxy'));
      expect(gateStartupLog).toBeDefined();
      expect(gateStartupLog?.logger).toBe('gate');
      expect(gateStartupLog?.message).not.toMatch(/\.go:\d+/);
      wsLogs.close();

      // Verify /api/v1/ws/events emits real runtime.status snapshot
      const wsEvents = new WebSocket(
        `${wsBaseUrl}/api/v1/ws/events?token=${encodeURIComponent(ctx.token)}`,
      );
      const evtStatusPromise = waitForWsMessage(wsEvents, (m) => m.type === 'runtime.status');
      await new Promise<void>((resolve, reject) => {
        wsEvents.addEventListener('open', () => resolve(), { once: true });
        wsEvents.addEventListener('error', (err) => reject(err), { once: true });
      });
      const evtStatus = await evtStatusPromise;
      expect(evtStatus.payload.runtimeState).toBe('running');
      expect(evtStatus.payload.pid).toBe(startedPid);
      wsEvents.close();

      // 3. Real Minecraft SLP self-ping against live gate.exe + real backend ping against TCP mock server
      const selfPingRes = await ctx.injectAuth({
        method: 'POST',
        url: '/api/v1/ping',
        payload: { address: TEST_PROXY_BIND },
      });
      expect(selfPingRes.statusCode).toBe(200);
      const selfPing = selfPingRes.json().data;
      expect(selfPing.status).toBe('online');
      expect(selfPing.latencyMs).toBeGreaterThanOrEqual(1);
      expect(selfPing.motd).toContain('Real Gate E2E Proxy');
      expect(selfPing.maxPlayers).toBe(250);

      const backendPingRes = await ctx.injectAuth({
        method: 'POST',
        url: '/api/v1/ping',
        payload: { address: mockBackend.address },
      });
      expect(backendPingRes.statusCode).toBe(200);
      const backendPing = backendPingRes.json().data;
      expect(backendPing.status).toBe('online');
      expect(backendPing.versionName).toBe('Paper 1.21.4 E2E');
      expect(backendPing.onlinePlayers).toBe(3);

      // 4. Real Classic players check (honest empty list + stock Gate capabilities)
      const playersRes = await ctx.injectAuth('/api/v1/players');
      expect(playersRes.statusCode).toBe(200);
      expect(playersRes.json().data.supported).toBe(true);
      expect(playersRes.json().data.players).toEqual([]);
      expect(playersRes.json().data.capabilities.canSendMessage).toBe(false);

      // 5. Real Classic RegisterServer / UnregisterServer verified directly on live Gate ConnectRPC
      const directRpc = new GateRpcClient(TEST_API_BIND, 3000);

      const addSrvRes = await ctx.injectAuth({
        method: 'POST',
        url: '/api/v1/servers',
        payload: { name: 'e2e_extra', address: mockBackend.address, addToTry: false, reload: true },
      });
      expect(addSrvRes.statusCode).toBe(201);

      const liveServersAfterAdd = await directRpc.listServers();
      expect(liveServersAfterAdd.servers?.some((s) => s.name === 'e2e_extra')).toBe(true);

      const delSrvRes = await ctx.injectAuth({
        method: 'DELETE',
        url: '/api/v1/servers/e2e_extra?cleanupRefs=true&reload=true',
      });
      expect(delSrvRes.statusCode).toBe(200);

      const liveServersAfterDel = await directRpc.listServers();
      expect(liveServersAfterDel.servers?.some((s) => s.name === 'e2e_extra')).toBe(false);

      // 6. Real Config save + backup + rollback + live ValidateConfig cross-check
      const rawBefore = (await ctx.injectAuth('/api/v1/config/raw')).json().data;
      const bkpRes = await ctx.injectAuth({
        method: 'POST',
        url: '/api/v1/config/backups',
        payload: { note: 'Pre-E2E edit' },
      });
      expect(bkpRes.statusCode).toBe(201);
      const bkpId = bkpRes.json().data.id;

      const editedYaml = rawBefore.yaml.replace('showMaxPlayers: 250', 'showMaxPlayers: 333');
      const saveRes = await ctx.injectAuth({
        method: 'PUT',
        url: '/api/v1/config/raw',
        payload: { yaml: editedYaml, expectedHash: rawBefore.hash, reload: false },
      });
      expect(saveRes.statusCode).toBe(200);
      expect(saveRes.json().data.restartRequired).toBe(true);

      const rbRes = await ctx.injectAuth({
        method: 'POST',
        url: `/api/v1/config/backups/${bkpId}/rollback`,
        payload: { reload: false },
      });
      expect(rbRes.statusCode).toBe(200);
      const rawAfterRb = (await ctx.injectAuth('/api/v1/config/raw')).json().data;
      expect(rawAfterRb.yaml).toContain('showMaxPlayers: 250');

      // 7. Switch to Lite mode -> restart real gate.exe -> zero-downtime mergePatch Lite route hot-reload
      const liteModeRes = await ctx.injectAuth({
        method: 'PUT',
        url: '/api/v1/routing/mode',
        payload: { liteEnabled: true, reload: false },
      });
      expect(liteModeRes.statusCode).toBe(200);
      expect(liteModeRes.json().data.restartRequired).toBe(true);

      const restartRes = await ctx.injectAuth({
        method: 'POST',
        url: '/api/v1/runtime/restart',
        payload: {},
      });
      expect(restartRes.statusCode).toBe(200);
      expect(restartRes.json().data.runtimeState).toBe('running');

      const liteStatus = (await ctx.injectAuth('/api/v1/status')).json().data;
      expect(liteStatus.proxyMode).toBe('lite');
      expect(liteStatus.gateApi.connected).toBe(true);
      const restartedPid = liteStatus.pid as number;
      expect(restartedPid).toBeGreaterThan(0);

      // Update Lite routes to 2 routes with reload:false, then invoke POST /api/v1/runtime/reload
      const putRoutesRes = await ctx.injectAuth({
        method: 'PUT',
        url: '/api/v1/lite/routes',
        payload: {
          routes: [
            {
              host: ['alpha.e2e.local'],
              backend: [mockBackend.address],
              strategy: 'sequential',
              cachePingTTL: '5s',
              proxyProtocol: false,
              tcpShieldRealIP: false,
              modifyVirtualHost: false,
            },
            {
              host: ['beta.e2e.local'],
              backend: [mockBackend.address],
              strategy: 'round-robin',
              cachePingTTL: '10s',
              proxyProtocol: false,
              tcpShieldRealIP: false,
              modifyVirtualHost: false,
            },
          ],
          reload: false,
        },
      });
      expect(putRoutesRes.statusCode).toBe(200);

      const reloadRes = await ctx.injectAuth({
        method: 'POST',
        url: '/api/v1/runtime/reload',
        payload: {},
      });
      expect(reloadRes.statusCode).toBe(200);
      expect(reloadRes.json().data.hotReloadable).toBe(true);
      expect(reloadRes.json().data.restartRequired).toBe(false);

      // Verify directly against real Gate GetStatus that live Lite route count updated to 2 without restarting!
      const liveGateLiteStatus = await directRpc.getStatus();
      expect(liveGateLiteStatus.mode).toBe('PROXY_MODE_LITE');
      expect(liveGateLiteStatus.lite?.routes).toBe(2);

      // Verify PID did NOT change (true zero-downtime hot reload) and YAML comments were preserved (persist:false)
      const postReloadStatus = (await ctx.injectAuth('/api/v1/status')).json().data;
      expect(postReloadStatus.pid).toBe(restartedPid);
      const finalYaml = (await ctx.injectAuth('/api/v1/config/raw')).json().data.yaml;
      expect(finalYaml).toContain('# Real Gate E2E Test Configuration');

      // 8. Stop real gate.exe via POST /api/v1/runtime/stop and verify 0 orphaned process
      const stopRes = await ctx.injectAuth({
        method: 'POST',
        url: '/api/v1/runtime/stop',
        payload: { gracefulTimeoutMs: 5000 },
      });
      expect(stopRes.statusCode).toBe(200);
      expect(stopRes.json().data.runtimeState).toBe('stopped');

      const stoppedStatus = (await ctx.injectAuth('/api/v1/status')).json().data;
      expect(stoppedStatus.runtimeState).toBe('stopped');
      expect(stoppedStatus.pid).toBeNull();
      expect(stoppedStatus.gateApi.connected).toBe(false);
      expect(isProcessAlive(restartedPid)).toBe(false);
      if (startedPid && startedPid !== restartedPid) {
        expect(isProcessAlive(startedPid)).toBe(false);
      }
    },
    30000,
  );
});

describe.skipIf(!HAS_REAL_GATE)(
  'Real Minekube Gate Multi-Listener Port Forwarding & Zero-Disruption Hot-Reload E2E',
  () => {
    let ctx: InitializedTestApp;
    let targetA: Awaited<ReturnType<typeof startTestMcSlpServer>>;
    let targetB: Awaited<ReturnType<typeof startTestMcSlpServer>>;
    let targetC: Awaited<ReturnType<typeof startTestMcSlpServer>>;

    beforeAll(async () => {
      targetA = await startTestMcSlpServer({
        versionName: 'Target Alpha Paper',
        motd: 'Alpha Survival World',
        online: 11,
        max: 50,
      });
      targetB = await startTestMcSlpServer({
        versionName: 'Target Beta Fabric',
        motd: 'Beta Creative World',
        online: 22,
        max: 60,
      });
      targetC = await startTestMcSlpServer({
        versionName: 'Target Gamma Purpur',
        motd: 'Gamma Minigames World',
        online: 33,
        max: 70,
      });

      const mainApiPort = await allocateFreeTcpPort();
      ctx = await createInitializedApp({
        tmpPrefix: 'gate-manager-real-listeners-',
        setup: {
          gateApiBind: `127.0.0.1:${mainApiPort}`,
          runtimeMode: 'managed',
          gateBinaryPath: REAL_GATE_BIN,
        },
      });
      await ctx.runtimeManager.updateManagerSettings({
        runtimeMode: 'managed',
        gateBinaryPath: REAL_GATE_BIN,
        autoStart: false,
        autoRestart: false,
      });
    });

    afterAll(async () => {
      try {
        await ctx?.cleanup();
      } catch {
        // ignore
      }
      await Promise.all([targetA?.close(), targetB?.close(), targetC?.close()]);
    });

    it(
      'forwards real Minecraft SLP across 2 independent ports + 2 domains on 1 port, and hot-reloads one line without disturbing unaffected listener PIDs/sockets',
      async () => {
        const port1 = await allocateFreeTcpPort();
        const port2 = await allocateFreeTcpPort();
        const sharedPort = await allocateFreeTcpPort();

        const listen1Key = `127.0.0.1:${port1}`;
        const listen2Key = `127.0.0.1:${port2}`;
        const sharedKey = `127.0.0.1:${sharedPort}`;

        // 1. Create Line 1 (independent port1 -> Target A)
        const create1 = await ctx.injectAuth({
          method: 'POST',
          url: '/api/v1/listeners',
          payload: {
            name: 'Port Line Alpha',
            enabled: true,
            mode: 'multi_port',
            listenHost: '127.0.0.1',
            listenPort: port1,
            hosts: ['*'],
            targetHost: targetA.host,
            targetPort: targetA.port,
            cachePingTTL: '1ms',
          },
        });
        expect(create1.statusCode).toBe(201);
        const line1Id = create1.json().data.line.id as string;
        expect(create1.json().data.line.runtimeStatus).toBe('active');
        expect(create1.json().data.hotReloaded).toBe(true);

        // 2. Create Line 2 (independent port2 -> Target B)
        const create2 = await ctx.injectAuth({
          method: 'POST',
          url: '/api/v1/listeners',
          payload: {
            name: 'Port Line Beta',
            enabled: true,
            mode: 'multi_port',
            listenHost: '127.0.0.1',
            listenPort: port2,
            hosts: ['*'],
            targetHost: targetB.host,
            targetPort: targetB.port,
            cachePingTTL: '1ms',
          },
        });
        expect(create2.statusCode).toBe(201);
        const line2Id = create2.json().data.line.id as string;
        expect(create2.json().data.line.runtimeStatus).toBe('active');
        expect(create2.json().data.unaffectedListeners).toContain(listen1Key);

        // 3. Create 2 domain lines sharing sharedPort (alpha.mc.local -> Target A, gamma.mc.local -> Target C)
        const createDom1 = await ctx.injectAuth({
          method: 'POST',
          url: '/api/v1/listeners',
          payload: {
            name: 'Domain Alpha',
            enabled: true,
            mode: 'multi_domain',
            listenHost: '127.0.0.1',
            listenPort: sharedPort,
            hosts: ['alpha.mc.local'],
            targetHost: targetA.host,
            targetPort: targetA.port,
            cachePingTTL: '1ms',
          },
        });
        expect(createDom1.statusCode).toBe(201);
        expect(createDom1.json().data.line.runtimeStatus).toBe('active');

        const pidSharedBeforeSecondDomain = ctx.runtimeManager
          .getListenerManager()
          .getInstancePid(sharedKey);
        expect(pidSharedBeforeSecondDomain).toBeGreaterThan(0);

        const createDom2 = await ctx.injectAuth({
          method: 'POST',
          url: '/api/v1/listeners',
          payload: {
            name: 'Domain Gamma',
            enabled: true,
            mode: 'multi_domain',
            listenHost: '127.0.0.1',
            listenPort: sharedPort,
            hosts: ['gamma.mc.local'],
            targetHost: targetC.host,
            targetPort: targetC.port,
            cachePingTTL: '1ms',
          },
        });
        expect(createDom2.statusCode).toBe(201);
        expect(createDom2.json().data.hotReloaded).toBe(true);
        expect(createDom2.json().data.affectedListeners).toEqual([sharedKey]);
        expect(createDom2.json().data.unaffectedListeners).toEqual(
          [listen1Key, listen2Key].sort(),
        );

        // Verify adding the 2nd domain hot-reloaded sharedPort in place (same PID!)
        const pidSharedAfterSecondDomain = ctx.runtimeManager
          .getListenerManager()
          .getInstancePid(sharedKey);
        expect(pidSharedAfterSecondDomain).toBe(pidSharedBeforeSecondDomain);

        const pid1Before = ctx.runtimeManager.getListenerManager().getInstancePid(listen1Key);
        const pid2Before = ctx.runtimeManager.getListenerManager().getInstancePid(listen2Key);
        expect(pid1Before).toBeGreaterThan(0);
        expect(pid2Before).toBeGreaterThan(0);
        expect(pid1Before).not.toBe(pid2Before);

        // 4. Real Minecraft SLP through each listener reaches the exact expected target!
        const slp1 = await probeMinecraftServer({ address: listen1Key, timeoutMs: 3000 });
        expect(slp1.status).toBe('online');
        expect(slp1.versionName).toBe('Target Alpha Paper');
        expect(slp1.onlinePlayers).toBe(11);
        expect(slp1.motd).toContain('Alpha Survival World');

        const slp2 = await probeMinecraftServer({ address: listen2Key, timeoutMs: 3000 });
        expect(slp2.status).toBe('online');
        expect(slp2.versionName).toBe('Target Beta Fabric');
        expect(slp2.onlinePlayers).toBe(22);
        expect(slp2.motd).toContain('Beta Creative World');

        const slpDomAlpha = await probeMinecraftServer({
          address: sharedKey,
          virtualHost: 'alpha.mc.local',
          timeoutMs: 3000,
        });
        expect(slpDomAlpha.status).toBe('online');
        expect(slpDomAlpha.versionName).toBe('Target Alpha Paper');
        expect(slpDomAlpha.onlinePlayers).toBe(11);

        const slpDomGamma = await probeMinecraftServer({
          address: sharedKey,
          virtualHost: 'gamma.mc.local',
          timeoutMs: 3000,
        });
        expect(slpDomGamma.status).toBe('online');
        expect(slpDomGamma.versionName).toBe('Target Gamma Purpur');
        expect(slpDomGamma.onlinePlayers).toBe(33);

        // 5. Modify Line 1 (retarget port1 from Target A -> Target C) and prove:
        //    - Line 1 hot-reloads in place (same PID!) and now forwards to Target C
        //    - Line 2 and sharedPort stay completely untouched (identical PIDs & uninterrupted SLP!)
        const update1 = await ctx.injectAuth({
          method: 'PUT',
          url: `/api/v1/listeners/${encodeURIComponent(line1Id)}`,
          payload: {
            name: 'Port Line Alpha -> Gamma',
            enabled: true,
            mode: 'multi_port',
            listenHost: '127.0.0.1',
            listenPort: port1,
            hosts: ['*'],
            targetHost: targetC.host,
            targetPort: targetC.port,
            cachePingTTL: '1ms',
          },
        });
        expect(update1.statusCode).toBe(200);
        expect(update1.json().data.hotReloaded).toBe(true);
        expect(update1.json().data.affectedListeners).toEqual([listen1Key]);
        expect(update1.json().data.unaffectedListeners).toEqual(
          [listen2Key, sharedKey].sort(),
        );

        expect(ctx.runtimeManager.getListenerManager().getInstancePid(listen1Key)).toBe(pid1Before);
        expect(ctx.runtimeManager.getListenerManager().getInstancePid(listen2Key)).toBe(pid2Before);
        expect(ctx.runtimeManager.getListenerManager().getInstancePid(sharedKey)).toBe(
          pidSharedBeforeSecondDomain,
        );

        const slp1After = await probeMinecraftServer({ address: listen1Key, timeoutMs: 3000 });
        expect(slp1After.status).toBe('online');
        expect(slp1After.versionName).toBe('Target Gamma Purpur');
        expect(slp1After.onlinePlayers).toBe(33);

        // Unaffected listener on port2 still serves Target B uninterrupted
        const slp2After = await probeMinecraftServer({ address: listen2Key, timeoutMs: 3000 });
        expect(slp2After.status).toBe('online');
        expect(slp2After.versionName).toBe('Target Beta Fabric');
        expect(slp2After.onlinePlayers).toBe(22);

        // 6. Disable Line 2 -> ONLY port2's child process stops; port1 & sharedPort remain alive with same PIDs
        const disable2 = await ctx.injectAuth({
          method: 'POST',
          url: `/api/v1/listeners/${encodeURIComponent(line2Id)}/disable`,
          payload: {},
        });
        expect(disable2.statusCode).toBe(200);
        expect(disable2.json().data.affectedListeners).toEqual([listen2Key]);
        expect(disable2.json().data.unaffectedListeners).toEqual(
          [listen1Key, sharedKey].sort(),
        );

        expect(isProcessAlive(pid2Before!)).toBe(false);
        expect(ctx.runtimeManager.getListenerManager().getInstancePid(listen1Key)).toBe(pid1Before);
        expect(ctx.runtimeManager.getListenerManager().getInstancePid(sharedKey)).toBe(
          pidSharedBeforeSecondDomain,
        );

        // Verify port1 still forwards live SLP after port2 stopped
        const slp1Final = await probeMinecraftServer({ address: listen1Key, timeoutMs: 3000 });
        expect(slp1Final.status).toBe('online');
        expect(slp1Final.versionName).toBe('Target Gamma Purpur');

        // Verify GET /api/v1/listeners returns real targetHealth & active statuses
        const stateRes = await ctx.injectAuth('/api/v1/listeners');
        expect(stateRes.statusCode).toBe(200);
        const stateData = stateRes.json().data;
        expect(stateData.engine).toBe('multi_instance');
        const l1 = stateData.lines.find((l: { id: string }) => l.id === line1Id);
        const l2 = stateData.lines.find((l: { id: string }) => l.id === line2Id);
        expect(l1.runtimeStatus).toBe('active');
        expect(l1.targetHealth.status).toBe('online');
        expect(l2.runtimeStatus).toBe('disabled');

        // Cleanup all children on app close will be verified in afterAll; also explicitly verify dispose stops them
        await ctx.runtimeManager.getListenerManager().dispose();
        expect(isProcessAlive(pid1Before!)).toBe(false);
        expect(isProcessAlive(pidSharedBeforeSecondDomain!)).toBe(false);
      },
      45000,
    );
  },
);

describe.skipIf(!HAS_REAL_GATE_EXTRA)(
  'Real Gate Extra Binary Single-Process Multi-Listener Hot-Reload E2E',
  () => {
    let ctx: InitializedTestApp;
    let targetA: Awaited<ReturnType<typeof startTestMcSlpServer>>;
    let targetB: Awaited<ReturnType<typeof startTestMcSlpServer>>;
    let targetC: Awaited<ReturnType<typeof startTestMcSlpServer>>;

    beforeAll(async () => {
      targetA = await startTestMcSlpServer({
        versionName: 'Extra Target Alpha',
        motd: 'Gate Extra Alpha',
        online: 5,
        max: 50,
      });
      targetB = await startTestMcSlpServer({
        versionName: 'Extra Target Beta',
        motd: 'Gate Extra Beta',
        online: 9,
        max: 60,
      });
      targetC = await startTestMcSlpServer({
        versionName: 'Extra Target Gamma',
        motd: 'Gate Extra Gamma',
        online: 14,
        max: 70,
      });

      const primaryPort = await allocateFreeTcpPort();
      const apiPort = await allocateFreeTcpPort();
      const healthPort = await allocateFreeTcpPort();

      ctx = await createInitializedApp({
        tmpPrefix: 'gate-manager-real-gate-extra-',
        beforeCreateApp: async (dataDir) => {
          const cfg = `# Real Gate Extra E2E Config
config:
  bind: 127.0.0.1:${primaryPort}
  onlineMode: false
  servers:
    lobby: ${targetA.address}
  try:
    - lobby
api:
  enabled: true
  bind: 127.0.0.1:${apiPort}
healthService:
  enabled: false
  bind: 127.0.0.1:${healthPort}
noAutoReload: true
`;
          await fsp.writeFile(path.join(dataDir, 'config.yml'), cfg, 'utf8');
        },
        setup: {
          gateApiBind: `127.0.0.1:${apiPort}`,
          runtimeMode: 'managed',
          gateBinaryPath: REAL_GATE_EXTRA_BIN,
        },
      });

      await ctx.runtimeManager.updateManagerSettings({
        runtimeMode: 'managed',
        gateBinaryPath: REAL_GATE_EXTRA_BIN,
        autoStart: false,
        autoRestart: false,
      });
    });

    afterAll(async () => {
      try {
        await ctx?.cleanup();
      } catch {
        // ignore
      }
      await Promise.all([targetA?.close(), targetB?.close(), targetC?.close()]);
    });

    it(
      'drives single-process gate-extra.exe across 2 independent ports + 2 domains on 1 port with incremental ApplyConfig hot-reload and unchanged single PID',
      async () => {
        const stateBefore = (await ctx.injectAuth('/api/v1/listeners')).json().data;
        expect(stateBefore.engine).toBe('gate_extra');
        expect(stateBefore.hotReloadSupported).toBe(true);

        // Start single Gate Extra process
        const startRes = await ctx.injectAuth({
          method: 'POST',
          url: '/api/v1/runtime/start',
          payload: {},
        });
        expect(startRes.statusCode).toBe(200);
        const initialStatus = (await ctx.injectAuth('/api/v1/status')).json().data;
        const singlePid = initialStatus.pid as number;
        expect(singlePid).toBeGreaterThan(0);

        const port1 = await allocateFreeTcpPort();
        const port2 = await allocateFreeTcpPort();
        const sharedPort = await allocateFreeTcpPort();
        const listen1Key = `127.0.0.1:${port1}`;
        const listen2Key = `127.0.0.1:${port2}`;
        const sharedKey = `127.0.0.1:${sharedPort}`;

        // Create 2 independent ports + 2 domains on sharedPort
        const r1 = await ctx.injectAuth({
          method: 'POST',
          url: '/api/v1/listeners',
          payload: {
            name: 'Extra Port 1',
            enabled: true,
            mode: 'multi_port',
            listenHost: '127.0.0.1',
            listenPort: port1,
            hosts: ['*'],
            targetHost: targetA.host,
            targetPort: targetA.port,
            cachePingTTL: '1ms',
          },
        });
        expect(r1.statusCode).toBe(201);
        expect(r1.json().data.hotReloaded).toBe(true);
        const line1Id = r1.json().data.line.id as string;

        const r2 = await ctx.injectAuth({
          method: 'POST',
          url: '/api/v1/listeners',
          payload: {
            name: 'Extra Port 2',
            enabled: true,
            mode: 'multi_port',
            listenHost: '127.0.0.1',
            listenPort: port2,
            hosts: ['*'],
            targetHost: targetB.host,
            targetPort: targetB.port,
            cachePingTTL: '1ms',
          },
        });
        expect(r2.statusCode).toBe(201);
        expect(r2.json().data.hotReloaded).toBe(true);
        expect(r2.json().data.unaffectedListeners).toContain(listen1Key);

        const rDom1 = await ctx.injectAuth({
          method: 'POST',
          url: '/api/v1/listeners',
          payload: {
            name: 'Extra Dom Alpha',
            enabled: true,
            mode: 'multi_domain',
            listenHost: '127.0.0.1',
            listenPort: sharedPort,
            hosts: ['alpha.extra.local'],
            targetHost: targetA.host,
            targetPort: targetA.port,
            cachePingTTL: '1ms',
          },
        });
        expect(rDom1.statusCode).toBe(201);
        expect(rDom1.json().data.hotReloaded).toBe(true);

        const rDom2 = await ctx.injectAuth({
          method: 'POST',
          url: '/api/v1/listeners',
          payload: {
            name: 'Extra Dom Gamma',
            enabled: true,
            mode: 'multi_domain',
            listenHost: '127.0.0.1',
            listenPort: sharedPort,
            hosts: ['gamma.extra.local'],
            targetHost: targetC.host,
            targetPort: targetC.port,
            cachePingTTL: '1ms',
          },
        });
        expect(rDom2.statusCode).toBe(201);
        expect(rDom2.json().data.hotReloaded).toBe(true);
        expect(rDom2.json().data.unaffectedListeners).toEqual(
          expect.arrayContaining([listen1Key, listen2Key]),
        );

        // Verify real Minecraft SLP across all 4 routes
        const slp1 = await probeMinecraftServer({ address: listen1Key, timeoutMs: 3000 });
        expect(slp1.status).toBe('online');
        expect(slp1.versionName).toBe('Extra Target Alpha');
        expect(slp1.onlinePlayers).toBe(5);

        const slp2 = await probeMinecraftServer({ address: listen2Key, timeoutMs: 3000 });
        expect(slp2.status).toBe('online');
        expect(slp2.versionName).toBe('Extra Target Beta');
        expect(slp2.onlinePlayers).toBe(9);

        const slpDomA = await probeMinecraftServer({
          address: sharedKey,
          virtualHost: 'alpha.extra.local',
          timeoutMs: 3000,
        });
        expect(slpDomA.status).toBe('online');
        expect(slpDomA.versionName).toBe('Extra Target Alpha');

        const slpDomC = await probeMinecraftServer({
          address: sharedKey,
          virtualHost: 'gamma.extra.local',
          timeoutMs: 3000,
        });
        expect(slpDomC.status).toBe('online');
        expect(slpDomC.versionName).toBe('Extra Target Gamma');

        // Retarget port 1 -> Target C via hot reload without affecting port 2 / sharedPort or changing single PID
        const upd1 = await ctx.injectAuth({
          method: 'PUT',
          url: `/api/v1/listeners/${encodeURIComponent(line1Id)}`,
          payload: {
            name: 'Extra Port 1 -> Gamma',
            enabled: true,
            mode: 'multi_port',
            listenHost: '127.0.0.1',
            listenPort: port1,
            hosts: ['*'],
            targetHost: targetC.host,
            targetPort: targetC.port,
            cachePingTTL: '1ms',
          },
        });
        expect(upd1.statusCode).toBe(200);
        expect(upd1.json().data.hotReloaded).toBe(true);
        expect(upd1.json().data.affectedListeners).toEqual([listen1Key]);
        expect(upd1.json().data.unaffectedListeners).toEqual(
          expect.arrayContaining([listen2Key, sharedKey]),
        );

        // Single PID stayed identical!
        const statusAfter = (await ctx.injectAuth('/api/v1/status')).json().data;
        expect(statusAfter.pid).toBe(singlePid);

        const slp1After = await probeMinecraftServer({ address: listen1Key, timeoutMs: 3000 });
        expect(slp1After.status).toBe('online');
        expect(slp1After.versionName).toBe('Extra Target Gamma');
        expect(slp1After.onlinePlayers).toBe(14);

        // Verify GET /api/v1/ports accurately reports inUse: true for live primary proxy and live target servers
        const portsAfter = (await ctx.injectAuth('/api/v1/ports')).json().data.ports as Array<{
          role: string;
          bind: string;
          inUse: boolean;
          owner?: string;
          lineId?: string;
        }>;
        const primaryProxyPort = portsAfter.find(
          (p) => p.role === 'mc_proxy' && p.owner === 'Gate Primary Proxy',
        );
        const targetPort1 = portsAfter.find(
          (p) => p.role === 'target_server' && p.lineId === line1Id,
        );
        expect(primaryProxyPort?.inUse).toBe(true);
        expect(targetPort1?.inUse).toBe(true);

        // Stop Gate Extra cleanly and confirm 0 orphans
        const stopRes = await ctx.injectAuth({
          method: 'POST',
          url: '/api/v1/runtime/stop',
          payload: { gracefulTimeoutMs: 5000 },
        });
        expect(stopRes.statusCode).toBe(200);
        expect(isProcessAlive(singlePid)).toBe(false);
      },
      45000,
    );
  },
);
