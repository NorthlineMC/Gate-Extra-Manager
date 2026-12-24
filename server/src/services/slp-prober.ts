import net from 'node:net';
import { performance } from 'node:perf_hooks';
import type { PingRequest, PingResult } from '@gate-manager/shared';

function writeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let temp = v & 0x7f;
    v >>>= 7;
    if (v !== 0) {
      temp |= 0x80;
    }
    bytes.push(temp);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function readVarInt(buffer: Buffer, offset: number): { value: number; bytesRead: number } | null {
  let numRead = 0;
  let result = 0;
  let read = 0;

  do {
    if (offset + numRead >= buffer.length) return null;
    read = buffer[offset + numRead];
    const value = read & 0x7f;
    result |= value << (7 * numRead);
    numRead++;
    if (numRead > 5) {
      throw new Error('VarInt is too big');
    }
  } while ((read & 0x80) !== 0);

  return { value: result, bytesRead: numRead };
}

function writeMcString(str: string): Buffer {
  const utf8 = Buffer.from(str, 'utf8');
  return Buffer.concat([writeVarInt(utf8.length), utf8]);
}

function wrapPacket(packetId: number, payload: Buffer): Buffer {
  const body = Buffer.concat([writeVarInt(packetId), payload]);
  return Buffer.concat([writeVarInt(body.length), body]);
}

export function splitHostPort(address: string, defaultPort = 25565): { host: string; port: number } {
  const trimmed = address.trim();
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx !== -1) {
      const host = trimmed.slice(1, closeIdx);
      const portStr = trimmed.slice(closeIdx + 2);
      const port = portStr ? Number(portStr) : defaultPort;
      return { host, port: Number.isInteger(port) ? port : defaultPort };
    }
  }

  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon === -1) {
    return { host: trimmed, port: defaultPort };
  }
  const host = trimmed.slice(0, lastColon) || '127.0.0.1';
  const port = Number(trimmed.slice(lastColon + 1));
  return {
    host: host === '0.0.0.0' ? '127.0.0.1' : host,
    port: Number.isInteger(port) && port > 0 ? port : defaultPort,
  };
}

function flattenMcDescription(desc: unknown): string {
  if (typeof desc === 'string') return desc;
  if (!desc || typeof desc !== 'object') return '';
  const obj = desc as { text?: unknown; extra?: unknown[] };
  let out = typeof obj.text === 'string' ? obj.text : '';
  if (Array.isArray(obj.extra)) {
    for (const item of obj.extra) {
      out += flattenMcDescription(item);
    }
  }
  return out;
}

/**
 * Pure TypeScript Minecraft Java Edition Server List Ping (SLP) over raw TCP (`node:net`).
 * Implements VarInt Handshake (0x00) -> Status Request (0x00) -> Status Response (0x00)
 * -> Ping (0x01) -> Pong (0x01) RTT measurement.
 */
export async function probeMinecraftServer(req: PingRequest): Promise<PingResult> {
  const checkedAt = new Date().toISOString();
  const address = req.address.trim();

  if (/\$\d+/.test(address)) {
    return {
      address,
      status: 'unknown',
      latencyMs: null,
      checkedAt,
      error: 'Dynamic wildcard template cannot be probed statically',
    };
  }

  const { host, port } = splitHostPort(address);
  const timeoutMs = Math.max(200, Math.min(req.timeoutMs ?? 3000, 15000));
  const protocolVersion = req.protocol ?? 769;
  const virtualHost = req.virtualHost?.trim() || host;

  return new Promise<PingResult>((resolve) => {
    let settled = false;
    let tcpConnected = false;
    let buffer = Buffer.alloc(0);
    let statusJson: Record<string, unknown> | null = null;
    let pingSentAt = 0;
    const connectStart = performance.now();

    const finish = (result: PingResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };

    const socket = net.createConnection({ host, port });

    const timer = setTimeout(() => {
      if (statusJson) {
        const latencyMs = Math.max(1, Math.round(performance.now() - connectStart));
        finish(buildSuccessResult(address, statusJson, latencyMs, checkedAt));
        return;
      }
      finish({
        address,
        status: tcpConnected ? 'degraded' : 'offline',
        latencyMs: null,
        checkedAt,
        error: `SLP probe timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);

    socket.once('connect', () => {
      tcpConnected = true;
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port, 0);

      const handshakePayload = Buffer.concat([
        writeVarInt(protocolVersion),
        writeMcString(virtualHost),
        portBuf,
        writeVarInt(1), // Next state: 1 = Status
      ]);

      const handshakePacket = wrapPacket(0x00, handshakePayload);
      const statusRequestPacket = wrapPacket(0x00, Buffer.alloc(0));
      socket.write(Buffer.concat([handshakePacket, statusRequestPacket]));
    });

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      try {
        while (buffer.length > 0) {
          const lenVar = readVarInt(buffer, 0);
          if (!lenVar) return;
          const totalLen = lenVar.bytesRead + lenVar.value;
          if (buffer.length < totalLen) return;

          const packetBody = buffer.subarray(lenVar.bytesRead, totalLen);
          buffer = buffer.subarray(totalLen);

          const idVar = readVarInt(packetBody, 0);
          if (!idVar) continue;

          if (idVar.value === 0x00 && !statusJson) {
            const strLenVar = readVarInt(packetBody, idVar.bytesRead);
            if (!strLenVar) {
              throw new Error('Malformed SLP status response');
            }
            const jsonStart = idVar.bytesRead + strLenVar.bytesRead;
            const jsonStr = packetBody
              .subarray(jsonStart, jsonStart + strLenVar.value)
              .toString('utf8');
            statusJson = JSON.parse(jsonStr) as Record<string, unknown>;

            // Send Ping packet (0x01 + 8-byte int64 timestamp)
            const payload = Buffer.alloc(8);
            payload.writeBigInt64BE(BigInt(Date.now()), 0);
            pingSentAt = performance.now();
            socket.write(wrapPacket(0x01, payload));
          } else if (idVar.value === 0x01 && statusJson) {
            const latencyMs = Math.max(
              1,
              Math.round(pingSentAt > 0 ? performance.now() - pingSentAt : performance.now() - connectStart),
            );
            finish(buildSuccessResult(address, statusJson, latencyMs, checkedAt));
            return;
          }
        }
      } catch (err) {
        finish({
          address,
          status: tcpConnected ? 'degraded' : 'offline',
          latencyMs: Math.max(1, Math.round(performance.now() - connectStart)),
          checkedAt,
          error: err instanceof Error ? err.message : 'Invalid SLP response',
        });
      }
    });

    socket.once('end', () => {
      if (statusJson) {
        const latencyMs = Math.max(1, Math.round(performance.now() - connectStart));
        finish(buildSuccessResult(address, statusJson, latencyMs, checkedAt));
      } else {
        finish({
          address,
          status: tcpConnected ? 'degraded' : 'offline',
          latencyMs: null,
          checkedAt,
          error: 'Connection closed before SLP response',
        });
      }
    });

    socket.once('error', (err: NodeJS.ErrnoException) => {
      finish({
        address,
        status: 'offline',
        latencyMs: null,
        checkedAt,
        error: err.code ? `${err.code}: ${err.message}` : err.message,
      });
    });
  });
}

function buildSuccessResult(
  address: string,
  json: Record<string, unknown>,
  latencyMs: number,
  checkedAt: string,
): PingResult {
  const versionObj = (json.version ?? {}) as { name?: unknown; protocol?: unknown };
  const playersObj = (json.players ?? {}) as { online?: unknown; max?: unknown };
  const motdRaw = json.description;

  return {
    address,
    status: latencyMs > 250 ? 'degraded' : 'online',
    latencyMs,
    versionName: typeof versionObj.name === 'string' ? versionObj.name : undefined,
    protocol: typeof versionObj.protocol === 'number' ? versionObj.protocol : undefined,
    onlinePlayers: typeof playersObj.online === 'number' ? playersObj.online : undefined,
    maxPlayers: typeof playersObj.max === 'number' ? playersObj.max : undefined,
    motd: flattenMcDescription(motdRaw),
    motdRaw,
    favicon: typeof json.favicon === 'string' ? json.favicon : undefined,
    checkedAt,
    error: '',
  };
}
