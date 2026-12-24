import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  ERROR_CODES,
  SECRET_UNCHANGED_SENTINEL,
} from '@gate-manager/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createInitializedApp, type InitializedTestApp } from './helpers.js';

function createMinimalRgbaPng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (b: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const px = row + 1 + x * 4;
      raw[px] = 16;
      raw[px + 1] = 185;
      raw[px + 2] = 129;
      raw[px + 3] = 255;
    }
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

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

interface MockGateState {
  mode: 'PROXY_MODE_CLASSIC' | 'PROXY_MODE_LITE';
  version: string;
  configVersion: string;
  servers: Map<string, string>;
  players: Map<
    string,
    {
      id: string;
      username: string;
      server: string;
      bedrock?: { xuid: string; deviceOs: string };
    }
  >;
  rpcCalls: Array<{ method: string; body: Record<string, unknown> }>;
}

async function startMockGateRpcServer(): Promise<{
  bind: string;
  state: MockGateState;
  close: () => Promise<void>;
}> {
  const state: MockGateState = {
    mode: 'PROXY_MODE_CLASSIC',
    version: '0.84.17',
    configVersion: 'ver-1',
    servers: new Map([
      ['lobby', '127.0.0.1:25566'],
      ['survival', '127.0.0.1:25567'],
    ]),
    players: new Map([
      [
        '11111111-1111-1111-1111-111111111111',
        { id: '11111111-1111-1111-1111-111111111111', username: 'Steve', server: 'lobby' },
      ],
      [
        '22222222-2222-2222-2222-222222222222',
        {
          id: '22222222-2222-2222-2222-222222222222',
          username: '.AlexBedrock',
          server: 'survival',
          bedrock: { xuid: '2535412345678901', deviceOs: 'iOS' },
        },
      ],
    ]),
    rpcCalls: [],
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const method = (req.url ?? '').split('/').pop() ?? '';
      let body: Record<string, unknown> = {};
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          // ignore
        }
      }
      state.rpcCalls.push({ method, body });

      const sendJson = (statusCode: number, data: unknown) => {
        res.statusCode = statusCode;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(data));
      };

      if (method === 'GetStatus') {
        if (state.mode === 'PROXY_MODE_LITE') {
          return sendJson(200, {
            version: state.version,
            mode: 'PROXY_MODE_LITE',
            lite: { connections: 3, routes: 1 },
          });
        }
        return sendJson(200, {
          version: state.version,
          mode: 'PROXY_MODE_CLASSIC',
          classic: { players: state.players.size, servers: state.servers.size },
        });
      }

      if (method === 'ListServers') {
        return sendJson(200, {
          servers: Array.from(state.servers.entries()).map(([name, address]) => ({
            name,
            address,
            players: Array.from(state.players.values()).filter((p) => p.server === name).length,
          })),
        });
      }

      if (method === 'ListPlayers') {
        const filterServers = Array.isArray(body.servers) ? (body.servers as string[]) : null;
        const list = Array.from(state.players.values())
          .filter((p) => !filterServers || filterServers.includes(p.server))
          .map((p) => ({
            id: p.id,
            username: p.username,
            ...(p.bedrock ? { bedrock: p.bedrock } : {}),
          }));
        return sendJson(200, list.length > 0 ? { players: list } : {});
      }

      if (method === 'RegisterServer') {
        const name = String(body.name ?? '');
        const address = String(body.address ?? '');
        if (state.servers.has(name)) {
          return sendJson(409, { code: 'already_exists', message: `server "${name}" already exists` });
        }
        state.servers.set(name, address);
        return sendJson(200, {});
      }

      if (method === 'UnregisterServer') {
        const name = String(body.name ?? '');
        if (!state.servers.has(name)) {
          return sendJson(404, { code: 'not_found', message: 'server not found by name' });
        }
        state.servers.delete(name);
        return sendJson(200, {});
      }

      if (method === 'ConnectPlayer') {
        const id = String(body.player ?? '');
        const srv = String(body.server ?? '');
        const p = state.players.get(id);
        if (!p) return sendJson(404, { code: 'not_found', message: 'player not found' });
        p.server = srv;
        return sendJson(200, {});
      }

      if (method === 'DisconnectPlayer') {
        const id = String(body.player ?? '');
        if (!state.players.has(id)) {
          return sendJson(404, { code: 'not_found', message: 'player not found' });
        }
        state.players.delete(id);
        return sendJson(200, {});
      }

      if (method === 'GetConfig') {
        return sendJson(200, {
          payload: 'config:\n  bind: 0.0.0.0:25565\n',
          version: state.configVersion,
        });
      }

      if (method === 'ValidateConfig') {
        const cfg = String(body.config ?? '');
        if (cfg.includes('invalid_rpc_marker')) {
          return sendJson(400, { code: 'invalid_argument', message: 'mock rpc validation rejected' });
        }
        return sendJson(200, {});
      }

      if (method === 'ApplyConfig') {
        if (body.ifMatch && body.ifMatch !== state.configVersion) {
          return sendJson(400, { code: 'failed_precondition', message: 'configuration version does not match' });
        }
        if (typeof body.mergePatch !== 'string' || body.persist !== false) {
          return sendJson(400, {
            code: 'invalid_argument',
            message: 'expected mergePatch with persist:false',
          });
        }
        state.configVersion = `ver-${Date.now()}`;
        return sendJson(200, { version: state.configVersion });
      }

      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain');
      res.end('404 page not found\n');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;

  return {
    bind: `127.0.0.1:${addr.port}`,
    state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startMockMinecraftSlpServer(): Promise<{
  address: string;
  close: () => Promise<void>;
}> {
  const statusPayload = {
    version: { name: 'Paper 1.21.4', protocol: 769 },
    players: { max: 100, online: 4 },
    description: { text: 'Test Backend Lobby' },
  };
  const jsonBytes = Buffer.from(JSON.stringify(statusPayload), 'utf8');
  const statusPacket = wrapMcPacket(
    0x00,
    Buffer.concat([encodeVarInt(jsonBytes.length), jsonBytes]),
  );

  const server = net.createServer((socket) => {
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
    address: `127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Gate Manager REST API (Suite A: Managed Mode without Binary)', () => {
  let ctx: InitializedTestApp;

  beforeEach(async () => {
    ctx = await createInitializedApp({
      tmpPrefix: 'gate-manager-managed-',
      beforeCreateApp: async (dir) => {
        // Write a legacy manager-settings.json to verify automatic migration from 'demo'/'auto' -> 'managed'
        await fs.writeFile(
          path.join(dir, 'manager-settings.json'),
          JSON.stringify({ runtimeMode: 'demo', gateBinaryPath: '' }),
          'utf8',
        );
      },
    });
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it('migrates legacy runtimeMode to managed and reports honest binary_not_found status & nullable telemetry', async () => {
    const healthRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json().data.runtimeMode).toBe('managed');

    const statusRes = await ctx.injectAuth({ method: 'GET', url: '/api/v1/status' });
    expect(statusRes.statusCode).toBe(200);
    const st = statusRes.json().data;
    expect(st.runtimeMode).toBe('managed');
    expect(st.runtimeState).toBe('binary_not_found');
    expect(st.gateVersion).toBeNull();
    expect(st.pid).toBeNull();
    expect(st.uptimeSeconds).toBeNull();
    expect(st.binary.found).toBe(false);
    expect(st.binary.path).toBeNull();
    expect(st.binary.version).toBeNull();
    expect(st.capabilities.canControlProcess).toBe(true);
    expect(st.capabilities.canSendMessage).toBe(false);
    expect(st.capabilities.canBroadcast).toBe(false);
    expect(st.capabilities.hasThroughputMetrics).toBe(false);
    expect(st.summary.onlinePlayers).toBeNull();
    expect(st.summary.activeConnections).toBeNull();
    expect(st.summary.connectionsPerSec).toBeNull();
    expect(st.summary.ingressBytesPerSec).toBeNull();
    expect(st.summary.egressBytesPerSec).toBeNull();
    expect(st.summary.avgBackendLatencyMs).toBeNull();
    expect(st.summary.cpuPercent).toBeNull();
    expect(st.summary.memoryMB).toBeNull();
    expect(st.summary.goroutines).toBeNull();

    // Starting without binary -> 503 BINARY_NOT_FOUND
    const startRes = await ctx.injectAuth({ method: 'POST', url: '/api/v1/runtime/start', payload: {} });
    expect(startRes.statusCode).toBe(503);
    expect(startRes.json().error.code).toBe(ERROR_CODES.BINARY_NOT_FOUND);

    // Players when stopped -> GATE_STOPPED (not GATE_API_UNREACHABLE)
    const playersRes = await ctx.injectAuth({ method: 'GET', url: '/api/v1/players' });
    expect(playersRes.statusCode).toBe(200);
    expect(playersRes.json().data.supported).toBe(false);
    expect(playersRes.json().data.unsupportedReason).toBe('GATE_STOPPED');

    // Legacy /api/v1/logs/simulate is completely removed -> 404 NOT_FOUND
    const simRes = await ctx.injectAuth({ method: 'POST', url: '/api/v1/logs/simulate' });
    expect(simRes.statusCode).toBe(404);
    expect(simRes.json().error.code).toBe(ERROR_CODES.NOT_FOUND);

    // Rejects legacy runtimeMode values in PUT /api/v1/settings/manager
    const badMode = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/settings/manager',
      payload: { runtimeMode: 'demo' },
    });
    expect(badMode.statusCode).toBe(400);

    // Real SLP ping against an unreachable port honestly reports offline + null latency
    const offlinePing = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/ping',
      payload: { address: '127.0.0.1:1', timeoutMs: 500 },
    });
    expect(offlinePing.statusCode).toBe(200);
    expect(offlinePing.json().data.status).toBe('offline');
    expect(offlinePing.json().data.latencyMs).toBeNull();
    expect(offlinePing.json().data.error).toBeTruthy();
  });
});

describe('Gate Manager REST API (Suite B: External Mode with In-Test ConnectRPC & SLP Mock Servers)', () => {
  let ctx: InitializedTestApp;
  let mockRpc: Awaited<ReturnType<typeof startMockGateRpcServer>>;
  let mockSlp: Awaited<ReturnType<typeof startMockMinecraftSlpServer>>;

  beforeEach(async () => {
    mockRpc = await startMockGateRpcServer();
    mockSlp = await startMockMinecraftSlpServer();

    ctx = await createInitializedApp({
      tmpPrefix: 'gate-manager-ext-',
    });

    const switchRes = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/settings/manager',
      payload: {
        runtimeMode: 'external',
        externalApiBind: mockRpc.bind,
      },
    });
    expect(switchRes.statusCode).toBe(200);
  });

  afterEach(async () => {
    await ctx.cleanup();
    await mockRpc.close();
    await mockSlp.close();
  });

  it('connects to external Gate API, normalizes version, forbids process lifecycle, and returns honest metrics', async () => {
    const statusRes = await ctx.injectAuth({ method: 'GET', url: '/api/v1/status' });
    expect(statusRes.statusCode).toBe(200);
    const st = statusRes.json().data;
    expect(st.runtimeMode).toBe('external');
    expect(st.runtimeState).toBe('running');
    expect(st.gateVersion).toBe('v0.84.17');
    expect(st.pid).toBeNull();
    expect(st.uptimeSeconds).toBeNull();
    expect(st.gateApi.connected).toBe(true);
    expect(st.capabilities.canControlProcess).toBe(false);
    expect(st.capabilities.canManageServersLive).toBe(true);
    expect(st.summary.onlinePlayers).toBe(2);
    expect(st.summary.activeConnections).toBe(2);
    expect(st.summary.cpuPercent).toBeNull();
    expect(st.summary.memoryMB).toBeNull();
    expect(st.summary.goroutines).toBeNull();
    expect(st.summary.connectionsPerSec).toBeNull();

    // Process lifecycle actions return 501 UNSUPPORTED_IN_MODE in external mode
    for (const action of ['start', 'stop', 'restart']) {
      const res = await ctx.injectAuth({
        method: 'POST',
        url: `/api/v1/runtime/${action}`,
        payload: {},
      });
      expect(res.statusCode).toBe(501);
      expect(res.json().error.code).toBe(ERROR_CODES.UNSUPPORTED_IN_MODE);
    }

    for (const range of ['15m', '1h', '6h', '24h']) {
      const mRes = await ctx.injectAuth({ method: 'GET', url: `/api/v1/metrics?range=${range}` });
      expect(mRes.statusCode).toBe(200);
      expect(mRes.json().data.range).toBe(range);
    }
  });

  it('supports Classic routing CRUD with single authoritative RPC sync (no duplicate calls) and real SLP ping', async () => {
    mockRpc.state.rpcCalls.length = 0;

    // Add server (only config.servers changes -> single RegisterServer RPC)
    const addRes = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/servers',
      payload: { name: 'skyblock', address: '127.0.0.1:25570', addToTry: false, reload: true },
    });
    expect(addRes.statusCode).toBe(201);
    expect(addRes.json().data.name).toBe('skyblock');
    expect(mockRpc.state.servers.get('skyblock')).toBe('127.0.0.1:25570');
    const regCalls = mockRpc.state.rpcCalls.filter((c) => c.method === 'RegisterServer');
    expect(regCalls.length).toBe(1);

    // Duplicate server -> 409
    const dupRes = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/servers',
      payload: { name: 'skyblock', address: '127.0.0.1:25571' },
    });
    expect(dupRes.statusCode).toBe(409);

    // Add forcedHost & rename server
    await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/routing/forced-hosts',
      payload: { forcedHosts: { 'sky.example.com': ['skyblock', 'lobby'] }, reload: false },
    });

    const renameRes = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/servers/skyblock',
      payload: { newName: 'skyblock-eu', address: '127.0.0.1:25572', reload: true },
    });
    expect(renameRes.statusCode).toBe(200);
    expect(renameRes.json().data.name).toBe('skyblock-eu');
    expect(mockRpc.state.servers.has('skyblock')).toBe(false);
    expect(mockRpc.state.servers.get('skyblock-eu')).toBe('127.0.0.1:25572');

    // Delete server
    mockRpc.state.rpcCalls.length = 0;
    const delRes = await ctx.injectAuth({
      method: 'DELETE',
      url: '/api/v1/servers/skyblock-eu?cleanupRefs=true&reload=true',
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().data.deleted).toBe('skyblock-eu');
    expect(mockRpc.state.servers.has('skyblock-eu')).toBe(false);
    const unregCalls = mockRpc.state.rpcCalls.filter((c) => c.method === 'UnregisterServer');
    expect(unregCalls.length).toBe(1);

    // Real TCP SLP ping against our in-test Minecraft SLP mock server
    const pingRes = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/ping',
      payload: { address: mockSlp.address },
    });
    expect(pingRes.statusCode).toBe(200);
    expect(pingRes.json().data.status).toBe('online');
    expect(pingRes.json().data.versionName).toBe('Paper 1.21.4');
    expect(pingRes.json().data.onlinePlayers).toBe(4);
    expect(pingRes.json().data.latencyMs).toBeGreaterThanOrEqual(1);
  });

  it('supports Lite mode mergePatch hot-reload with persist:false and Lite player guards', async () => {
    // Enable Lite mode in config + mock external Gate
    const modeRes = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/routing/mode',
      payload: { liteEnabled: true, reload: false },
    });
    expect(modeRes.statusCode).toBe(200);
    expect(modeRes.json().data.restartRequired).toBe(true);

    // Simulate external Gate restarted in Lite mode and re-sync baseline
    mockRpc.state.mode = 'PROXY_MODE_LITE';
    await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/settings/manager',
      payload: { runtimeMode: 'managed' },
    });
    await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/settings/manager',
      payload: { runtimeMode: 'external', externalApiBind: mockRpc.bind },
    });

    mockRpc.state.rpcCalls.length = 0;

    // Update Lite routes -> calls ApplyConfig with mergePatch & persist:false
    const routesRes = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/lite/routes',
      payload: {
        routes: [
          {
            host: ['*.mc.example.com'],
            backend: ['$1.internal:25565'],
            strategy: 'round-robin',
            cachePingTTL: '15s',
            proxyProtocol: true,
            tcpShieldRealIP: false,
            modifyVirtualHost: true,
            fallback: {
              motd: '§cOffline',
              version: { name: 'Offline', protocol: -1 },
              players: { online: 0, max: 0 },
            },
          },
        ],
        reload: true,
      },
    });
    expect(routesRes.statusCode).toBe(200);
    expect(routesRes.json().data.hotReloadable).toBe(true);
    expect(routesRes.json().data.restartRequired).toBe(false);
    expect(routesRes.json().data.reloaded).toBe(true);

    const applyCall = mockRpc.state.rpcCalls.find((c) => c.method === 'ApplyConfig');
    expect(applyCall).toBeDefined();
    expect(applyCall?.body.persist).toBe(false);
    expect(typeof applyCall?.body.mergePatch).toBe('string');

    // Wildcard matcher test
    const testRes = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/lite/routes/test',
      payload: { host: 'survival.mc.example.com' },
    });
    expect(testRes.statusCode).toBe(200);
    expect(testRes.json().data.matched).toBe(true);
    expect(testRes.json().data.resolvedBackends).toEqual(['survival.internal:25565']);

    // Players returns LITE_MODE_ACTIVE
    const playersRes = await ctx.injectAuth({ method: 'GET', url: '/api/v1/players' });
    expect(playersRes.statusCode).toBe(200);
    expect(playersRes.json().data.supported).toBe(false);
    expect(playersRes.json().data.unsupportedReason).toBe('LITE_MODE_ACTIVE');
  });

  it('supports real ConnectRPC player listing, transfer, kick, and honest 501 for message/broadcast', async () => {
    const listRes = await ctx.injectAuth({ method: 'GET', url: '/api/v1/players' });
    expect(listRes.statusCode).toBe(200);
    const body = listRes.json().data;
    expect(body.supported).toBe(true);
    expect(body.capabilities.canList).toBe(true);
    expect(body.capabilities.canTransfer).toBe(true);
    expect(body.capabilities.canKick).toBe(true);
    expect(body.capabilities.canSendMessage).toBe(false);
    expect(body.capabilities.canBroadcast).toBe(false);
    expect(body.players.length).toBe(2);

    const bedrockOnly = (await ctx.injectAuth({ method: 'GET', url: '/api/v1/players?edition=bedrock' })).json().data;
    expect(bedrockOnly.players.length).toBe(1);
    expect(bedrockOnly.players[0].username).toBe('.AlexBedrock');

    const steveId = '11111111-1111-1111-1111-111111111111';
    const transferRes = await ctx.injectAuth({
      method: 'POST',
      url: `/api/v1/players/${steveId}/transfer`,
      payload: { server: 'survival' },
    });
    expect(transferRes.statusCode).toBe(200);
    expect(transferRes.json().data.fromServer).toBe('lobby');
    expect(transferRes.json().data.toServer).toBe('survival');

    // Stock Gate does not support SendMessage or Broadcast -> 501 UNSUPPORTED_IN_MODE
    const msgRes = await ctx.injectAuth({
      method: 'POST',
      url: `/api/v1/players/${steveId}/message`,
      payload: { message: 'Hello', type: 'chat' },
    });
    expect(msgRes.statusCode).toBe(501);
    expect(msgRes.json().error.code).toBe(ERROR_CODES.UNSUPPORTED_IN_MODE);

    const bcastRes = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/players/broadcast',
      payload: { message: 'Hello all', type: 'chat' },
    });
    expect(bcastRes.statusCode).toBe(501);
    expect(bcastRes.json().error.code).toBe(ERROR_CODES.UNSUPPORTED_IN_MODE);

    const kickRes = await ctx.injectAuth({
      method: 'POST',
      url: `/api/v1/players/${steveId}/kick`,
      payload: { reason: 'Rule violation' },
    });
    expect(kickRes.statusCode).toBe(200);
    expect(kickRes.json().data.kicked).toBe(true);

    // Kicking already-disconnected player -> 404 from ConnectRPC not_found
    const kickAgain = await ctx.injectAuth({
      method: 'POST',
      url: `/api/v1/players/${steveId}/kick`,
      payload: {},
    });
    expect(kickAgain.statusCode).toBe(404);
  });

  it('updates MOTD, resizes favicon, manages config backups/rollback, and masks forwarding secrets', async () => {
    const png16 = createMinimalRgbaPng(16, 16);
    const favRes = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/motd/favicon',
      payload: { dataUri: `data:image/png;base64,${png16.toString('base64')}` },
    });
    expect(favRes.statusCode).toBe(200);
    expect(favRes.json().data.width).toBe(64);
    expect(favRes.json().data.height).toBe(64);

    const putMotd = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/motd',
      payload: {
        motd: '&#10B981§lCustom Gate\n§7Line Two',
        showMaxPlayers: 2500,
        versionName: 'Gate Custom',
        favicon: favRes.json().data.favicon,
        logPingRequests: true,
        reload: false,
      },
    });
    expect(putMotd.statusCode).toBe(200);
    expect(putMotd.json().data.showMaxPlayers).toBe(2500);

    const raw1 = (await ctx.injectAuth({ method: 'GET', url: '/api/v1/config/raw' })).json().data;
    expect(raw1.yaml).toContain('# Minekube Gate Proxy Configuration');

    const manualBkp = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/config/backups',
      payload: { note: 'Baseline snapshot' },
    });
    expect(manualBkp.statusCode).toBe(201);
    const baselineId = manualBkp.json().data.id;

    const modifiedYaml = raw1.yaml.replace('showMaxPlayers: 2500', 'showMaxPlayers: 777');
    const saveRes = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/config/raw',
      payload: { yaml: modifiedYaml, expectedHash: raw1.hash, reload: false },
    });
    expect(saveRes.statusCode).toBe(200);

    // Optimistic locking conflict -> 409
    const conflictRes = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/config/raw',
      payload: { yaml: modifiedYaml, expectedHash: raw1.hash },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json().error.code).toBe(ERROR_CODES.CONFIG_CONFLICT);

    // Rollback restores baseline
    const rbRes = await ctx.injectAuth({
      method: 'POST',
      url: `/api/v1/config/backups/${baselineId}/rollback`,
      payload: { reload: false },
    });
    expect(rbRes.statusCode).toBe(200);
    const afterRb = (await ctx.injectAuth({ method: 'GET', url: '/api/v1/config/raw' })).json().data;
    expect(afterRb.yaml).toContain('showMaxPlayers: 2500');

    // Secret masking & sentinel preservation
    const putSecret = await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/settings/gate',
      payload: {
        forwarding: {
          mode: 'velocity',
          velocitySecret: 'super-secret-velocity-key-123456',
          bungeeGuardSecret: '',
          proxyProtocol: false,
          proxyProtocolBackend: false,
          proxyProtocolTrustedProxies: ['127.0.0.0/8'],
          shouldPreventClientProxyConnections: false,
        },
        reload: false,
      },
    });
    expect(putSecret.statusCode).toBe(200);

    const getSettings = (await ctx.injectAuth({ method: 'GET', url: '/api/v1/settings/gate' })).json().data;
    expect(getSettings.forwarding.velocitySecret).toBe(SECRET_UNCHANGED_SENTINEL);
    expect(getSettings.forwarding.velocitySecretSet).toBe(true);

    await ctx.injectAuth({
      method: 'PUT',
      url: '/api/v1/settings/gate',
      payload: {
        forwarding: { ...getSettings.forwarding, proxyProtocol: true },
        reload: false,
      },
    });
    const rawAfterSecret = (await ctx.injectAuth({ method: 'GET', url: '/api/v1/config/raw' })).json().data.yaml;
    expect(rawAfterSecret).toContain('super-secret-velocity-key-123456');
    expect(rawAfterSecret).not.toContain(SECRET_UNCHANGED_SENTINEL);

    // Logs query in JSON and plain-text formats
    ctx.logBuffer.emit('INFO', 'gate', 'external connection active');
    const jsonLogs = await ctx.injectAuth({ method: 'GET', url: '/api/v1/logs?limit=20&level=INFO' });
    expect(jsonLogs.statusCode).toBe(200);
    expect(jsonLogs.json().data.entries.length).toBeGreaterThan(0);

    const textLogs = await ctx.injectAuth({ method: 'GET', url: '/api/v1/logs?format=text' });
    expect(textLogs.statusCode).toBe(200);
    expect(textLogs.headers['content-type']).toContain('text/plain');
    expect(textLogs.body).toContain('external connection active');
  });
});
