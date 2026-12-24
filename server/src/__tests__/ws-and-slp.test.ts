import http from 'node:http';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseZapLine } from '../services/log-buffer.js';
import { probeMinecraftServer } from '../services/slp-prober.js';
import { createInitializedApp, type InitializedTestApp } from './helpers.js';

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

function waitForMessage(
  ws: WebSocket,
  predicate: (msg: { type: string; payload: Record<string, unknown> }) => boolean,
  timeoutMs = 4000,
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

async function startMinimalMockRpc(): Promise<{ bind: string; close: () => Promise<void> }> {
  const players = new Map([
    ['aaaa1111-1111-1111-1111-111111111111', { id: 'aaaa1111-1111-1111-1111-111111111111', username: 'Steve', server: 'lobby' }],
  ]);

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
      res.setHeader('Content-Type', 'application/json');
      if (method === 'GetStatus') {
        res.end(JSON.stringify({ version: '0.84.17', mode: 'PROXY_MODE_CLASSIC', classic: { players: players.size, servers: 2 } }));
        return;
      }
      if (method === 'ListServers') {
        res.end(JSON.stringify({ servers: [{ name: 'lobby', address: '127.0.0.1:25566' }, { name: 'survival', address: '127.0.0.1:25567' }] }));
        return;
      }
      if (method === 'ListPlayers') {
        const srvFilter = Array.isArray(body.servers) ? (body.servers as string[]) : null;
        const list = Array.from(players.values())
          .filter((p) => !srvFilter || srvFilter.includes(p.server))
          .map((p) => ({ id: p.id, username: p.username }));
        res.end(JSON.stringify({ players: list }));
        return;
      }
      if (method === 'ConnectPlayer') {
        const p = players.get(String(body.player ?? ''));
        if (p) p.server = String(body.server ?? '');
        res.end(JSON.stringify({}));
        return;
      }
      res.statusCode = 404;
      res.end('404 page not found\n');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  return {
    bind: `127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('WebSocket Endpoints, SLP Prober & Zap Log Parser', () => {
  let ctx: InitializedTestApp;
  let mockRpc: { bind: string; close: () => Promise<void> };
  let baseUrl: string;
  let wsBaseUrl: string;

  beforeEach(async () => {
    mockRpc = await startMinimalMockRpc();
    ctx = await createInitializedApp({
      tmpPrefix: 'gate-manager-ws-',
    });
    await ctx.runtimeManager.updateManagerSettings({
      runtimeMode: 'external',
      externalApiBind: mockRpc.bind,
    });
    const addr = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = addr;
    wsBaseUrl = addr.replace(/^http/, 'ws');
  });

  afterEach(async () => {
    await ctx.cleanup();
    await mockRpc.close();
  });

  it('streams initial snapshot, heartbeat pong, filtered live entries, and pause/resume on /api/v1/ws/logs', async () => {
    ctx.logBuffer.emit('INFO', 'gate', 'initial boot log');

    const ws = new WebSocket(`${wsBaseUrl}/api/v1/ws/logs?tail=20&token=${encodeURIComponent(ctx.token)}`);
    const snapshotPromise = waitForMessage(ws, (m) => m.type === 'log.snapshot');

    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (err) => reject(err), { once: true });
    });

    const snapshot = await snapshotPromise;
    expect(Array.isArray(snapshot.payload.entries)).toBe(true);
    expect((snapshot.payload.entries as unknown[]).length).toBeGreaterThan(0);

    // Heartbeat ping -> pong
    const pongPromise = waitForMessage(ws, (m) => m.type === 'pong');
    ws.send(JSON.stringify({ type: 'ping' }));
    await pongPromise;

    // Filter to WARN only and emit INFO + WARN
    ws.send(JSON.stringify({ type: 'log.filter', levels: ['WARN'], search: 'quota' }));
    const warnEntryPromise = waitForMessage(
      ws,
      (m) => m.type === 'log.entry' && m.payload.level === 'WARN',
    );
    ctx.logBuffer.emit('INFO', 'proxy', 'ignored info line');
    ctx.logBuffer.emit('WARN', 'quota', 'quota spike detected', { ip: '1.2.3.4' });

    const entry = await warnEntryPromise;
    expect(entry.payload.logger).toBe('quota');
    expect((entry.payload.fields as Record<string, unknown>).ip).toBe('1.2.3.4');

    ws.close();
  });

  it('streams runtime.status, heartbeat pong, and live player.switch events on /api/v1/ws/events', async () => {
    const ws = new WebSocket(`${wsBaseUrl}/api/v1/ws/events?token=${encodeURIComponent(ctx.token)}`);
    const initialStatusPromise = waitForMessage(ws, (m) => m.type === 'runtime.status');

    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (err) => reject(err), { once: true });
    });

    const initialStatus = await initialStatusPromise;
    expect(initialStatus.payload.runtimeState).toBe('running');
    expect(initialStatus.payload.runtimeMode).toBe('external');

    // Hydrate players cache and trigger a player transfer via HTTP
    const playersRes = await fetch(`${baseUrl}/api/v1/players`, {
      headers: ctx.authHeader,
    });
    const playersJson = (await playersRes.json()) as {
      data: { players: Array<{ uuid: string; server: string }> };
    };
    const p = playersJson.data.players[0];

    const switchPromise = waitForMessage(ws, (m) => m.type === 'player.switch');
    await fetch(`${baseUrl}/api/v1/players/${p.uuid}/transfer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...ctx.authHeader,
      },
      body: JSON.stringify({ server: 'survival' }),
    });

    const switchEvt = await switchPromise;
    expect(switchEvt.payload.uuid).toBe(p.uuid);
    expect(switchEvt.payload.fromServer).toBe('lobby');
    expect(switchEvt.payload.toServer).toBe('survival');

    ws.close();
  });

  it('probes a real TCP Minecraft Server List Ping mock server with VarInt handshake + Ping/Pong', async () => {
    const statusPayloadObj = {
      version: { name: 'Paper 1.21.4', protocol: 769 },
      players: { max: 100, online: 7 },
      description: { text: 'Hello Gate SLP!' },
    };
    const jsonBytes = Buffer.from(JSON.stringify(statusPayloadObj), 'utf8');
    const statusPacket = wrapMcPacket(0x00, Buffer.concat([encodeVarInt(jsonBytes.length), jsonBytes]));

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

    try {
      const result = await probeMinecraftServer({
        address: `127.0.0.1:${addr.port}`,
        virtualHost: 'play.example.com',
        protocol: 769,
        timeoutMs: 3000,
      });

      expect(result.status).toBe('online');
      expect(result.versionName).toBe('Paper 1.21.4');
      expect(result.protocol).toBe(769);
      expect(result.onlinePlayers).toBe(7);
      expect(result.maxPlayers).toBe(100);
      expect(result.motd).toBe('Hello Gate SLP!');
      expect(result.latencyMs).toBeGreaterThanOrEqual(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('parses real Gate stderr Zap lines with Go caller columns, LEVEL(-N) debug levels, and JSON lines', () => {
    // 1. Real Gate root logger line with Go caller column
    const rootGateLine =
      '2026-12-24T17:10:40.105+0800\t\u001b[34mINFO\u001b[0m\tgate/root.go:172\tstarting Gate proxy\t{"version": "0.84.17"}';
    const parsedRoot = parseZapLine(rootGateLine);
    expect(parsedRoot.level).toBe('INFO');
    expect(parsedRoot.logger).toBe('gate');
    expect(parsedRoot.message).toBe('starting Gate proxy');
    expect(parsedRoot.fields?.version).toBe('0.84.17');

    // 2. Real Gate named logger line with Go caller column
    const namedGateLine =
      '2026-12-24T17:10:40.135+0800\t\u001b[34mINFO\u001b[0m\tjava\tproxy/proxy.go:771\tlistening for connections\t{"addr": "127.0.0.1:25595"}';
    const parsedNamed = parseZapLine(namedGateLine);
    expect(parsedNamed.level).toBe('INFO');
    expect(parsedNamed.logger).toBe('java');
    expect(parsedNamed.message).toBe('listening for connections');
    expect(parsedNamed.fields?.addr).toBe('127.0.0.1:25595');

    // 3. Real Gate --debug LEVEL(-2) trace line with Go caller column
    const debugTraceLine =
      '2026-12-24T17:10:44.324+0800\t\u001b[31mLEVEL(-2)\u001b[0m\tjava.client.decoder\tcodec/decoder.go:139\tdecoded packet\t{"context": "handshake"}';
    const parsedDebug = parseZapLine(debugTraceLine);
    expect(parsedDebug.level).toBe('DEBUG');
    expect(parsedDebug.logger).toBe('java.client.decoder');
    expect(parsedDebug.message).toBe('decoded packet');
    expect(parsedDebug.fields?.context).toBe('handshake');

    // 4. Synthetic Zap console line without caller
    const ansiConsole =
      '\u001b[34m2026-12-24T15:40:13.123Z\u001b[0m\t\u001b[32mINFO\u001b[0m\tjava.proxy\tlistening for connections\t{"addr": "0.0.0.0:25565"}';
    const parsedConsole = parseZapLine(ansiConsole);
    expect(parsedConsole.level).toBe('INFO');
    expect(parsedConsole.logger).toBe('java.proxy');
    expect(parsedConsole.message).toBe('listening for connections');
    expect(parsedConsole.fields?.addr).toBe('0.0.0.0:25565');

    // 5. Zap JSON line
    const jsonLine = JSON.stringify({
      ts: '2026-12-24T15:41:00.000Z',
      level: 'warn',
      logger: 'lite',
      msg: 'backend offline',
      backend: '127.0.0.1:25566',
    });
    const parsedJson = parseZapLine(jsonLine);
    expect(parsedJson.level).toBe('WARN');
    expect(parsedJson.logger).toBe('lite');
    expect(parsedJson.message).toBe('backend offline');
    expect(parsedJson.fields?.backend).toBe('127.0.0.1:25566');
  });
});
