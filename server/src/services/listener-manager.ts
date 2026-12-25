import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  ERROR_CODES,
  type BackendHealth,
  type ListenerEngine,
  type ListenerSaveResponse,
  type ListenersState,
  type ListenerValidationResult,
  type LiteFallbackStatus,
  type NetworkDiagnosticReport,
  type NetworkDiagnosticRequest,
  type PortSummaryItem,
  type ProxyLine,
  type ProxyLineInput,
  type QuickForwardRequest,
  type QuickForwardResponse,
} from '@gate-manager/shared';
import type { IGateRuntimeAdapter } from '../adapters/types.js';
import { atomicWriteFile } from '../utils/atomic-file.js';
import { AppError } from '../utils/errors.js';
import { detectGateBinary } from './binary-manager.js';
import type { ConfigStore } from './config-store.js';
import type { EventBus } from './event-bus.js';
import { GateRpcClient } from './gate-rpc-client.js';
import type { LogBuffer } from './log-buffer.js';
import {
  buildPortInventory,
  formatListenAddress,
  normalizeHost,
  parseBindAddress,
  probePortOccupancy,
  validateLinesWithOsProbe,
} from './port-checker.js';
import { probeMinecraftServer } from './slp-prober.js';
import { runHostNetworkDiagnostics } from './network-diagnostics.js';

const execFileAsync = promisify(execFile);

const CHILD_API_PORT_START = 19100;
const CHILD_API_PORT_END = 19999;
const NEVER_ALLOCATE_API_PORTS = new Set([3001, 9090, 9091, 8080, 25565]);

interface StoredListenersFile {
  version: 1;
  lines: StoredProxyLine[];
}

type StoredProxyLine = Omit<
  ProxyLine,
  'runtimeStatus' | 'runtimeError' | 'activeConnections' | 'targetHealth'
>;

export interface ListenerGroupPlan {
  listenKey: string;
  listenHost: string;
  listenPort: number;
  lines: ProxyLine[];
}

export interface ListenerDiffPlan {
  toStart: ListenerGroupPlan[];
  toReload: ListenerGroupPlan[];
  toStop: string[];
  unchanged: string[];
  affectedListeners: string[];
  unaffectedListeners: string[];
}

export interface EngineReconcileResult {
  hotReloaded: boolean;
  affectedListeners: string[];
  unaffectedListeners: string[];
  restartRequired: boolean;
  message: string;
}

export interface ListenerRuntimeInfo {
  listenKey: string;
  status: 'active' | 'disabled' | 'error' | 'stopped';
  error: string | null;
  activeConnections: number | null;
  pid?: number | null;
  apiBind?: string | null;
}

export interface IListenerEngine {
  readonly kind: ListenerEngine;
  readonly detail: string;
  readonly hotReloadSupported: boolean;

  reconcile(prevLines: ProxyLine[], nextLines: ProxyLine[]): Promise<EngineReconcileResult>;
  getRuntimeInfo(): Promise<Map<string, ListenerRuntimeInfo>>;
  getOwnedListenKeys(): Set<string>;
  getInternalApiBinds(): Array<{ bind: string; owner: string }>;
  getInstancePid?(listenKey: string): number | null;
  dispose(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Pure Helpers & Engine Diffing (exported for unit tests)
// ---------------------------------------------------------------------------

function normalizeHostsForLine(line: Pick<ProxyLine, 'mode' | 'hosts'>): string[] {
  const cleaned = (line.hosts ?? [])
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0);
  if (cleaned.length === 0) {
    return ['*'];
  }
  return cleaned;
}

/**
 * Ranks a host pattern so exact matches precede partial wildcards (more static chars first)
 * and catch-all `*` comes last.
 */
function hostPatternSpecificity(pattern: string): { tier: number; staticLen: number } {
  const p = pattern.trim().toLowerCase();
  if (p === '*' || p === '') return { tier: 2, staticLen: 0 };
  if (!p.includes('*') && !p.includes('?')) return { tier: 0, staticLen: p.length };
  const staticLen = p.replace(/[*?]/g, '').length;
  return { tier: 1, staticLen };
}

function bestHostSpecificity(hosts: string[]): { tier: number; staticLen: number } {
  let best = { tier: 2, staticLen: 0 };
  for (const h of hosts) {
    const s = hostPatternSpecificity(h);
    if (s.tier < best.tier || (s.tier === best.tier && s.staticLen > best.staticLen)) {
      best = s;
    }
  }
  return best;
}

export function sortLinesForRouting<T extends Pick<ProxyLine, 'id' | 'mode' | 'hosts'>>(
  lines: T[],
): T[] {
  return [...lines].sort((a, b) => {
    const sa = bestHostSpecificity(normalizeHostsForLine(a));
    const sb = bestHostSpecificity(normalizeHostsForLine(b));
    if (sa.tier !== sb.tier) return sa.tier - sb.tier;
    if (sa.staticLen !== sb.staticLen) return sb.staticLen - sa.staticLen;
    return a.id.localeCompare(b.id);
  });
}

function canonicalFallback(fb: LiteFallbackStatus | null | undefined): Record<string, unknown> | null {
  if (!fb) return null;
  const out: Record<string, unknown> = {
    motd: fb.motd ?? '',
  };
  if (fb.version) {
    out.version = { name: fb.version.name, protocol: fb.version.protocol };
  }
  if (fb.players) {
    out.players = {
      online: fb.players.online,
      max: fb.players.max,
      ...(fb.players.sample ? { sample: fb.players.sample } : {}),
    };
  }
  if (fb.favicon) out.favicon = fb.favicon;
  if (fb.modInfo !== undefined) out.modInfo = fb.modInfo;
  return out;
}

function canonicalGroupSignature(lines: ProxyLine[]): string {
  const ordered = sortLinesForRouting(lines).map((l) => ({
    id: l.id,
    mode: l.mode,
    listen: formatListenAddress(l.listenHost, l.listenPort),
    hosts: normalizeHostsForLine(l),
    target: formatListenAddress(l.targetHost, l.targetPort),
    backupBackends: l.backupBackends ?? [],
    weights: l.weights ?? [],
    strategy: l.strategy || 'sequential',
    proxyProtocol: Boolean(l.proxyProtocol),
    proxyProtocolMode: l.proxyProtocolMode ?? '',
    tcpShieldRealIP: Boolean(l.tcpShieldRealIP),
    modifyVirtualHost: Boolean(l.modifyVirtualHost),
    hypixelOptimization: Boolean(l.hypixelOptimization),
    preserveHandshakeSuffix: l.preserveHandshakeSuffix ?? true,
    cachePingTTL: l.cachePingTTL?.trim() || '5s',
    fallback: canonicalFallback(l.fallback),
    outbound: l.outbound ?? '',
    outbounds: l.outbounds ?? [],
    outboundStrategy: l.outboundStrategy ?? '',
    resolveSRV: Boolean(l.resolveSRV),
    dnsTTL: l.dnsTTL?.trim() || '',
    healthCheck: l.healthCheck ?? null,
    maintenance: l.maintenance ?? null,
    statusOverride: l.statusOverride ?? null,
  }));
  return JSON.stringify(ordered);
}

export function groupEnabledLinesByListen(lines: ProxyLine[]): Map<string, ListenerGroupPlan> {
  const map = new Map<string, ListenerGroupPlan>();
  for (const line of lines) {
    if (!line.enabled) continue;
    const host = normalizeHost(line.listenHost, '0.0.0.0');
    const listenKey = formatListenAddress(host, line.listenPort);
    let grp = map.get(listenKey);
    if (!grp) {
      grp = {
        listenKey,
        listenHost: host,
        listenPort: line.listenPort,
        lines: [],
      };
      map.set(listenKey, grp);
    }
    grp.lines.push(line);
  }
  for (const grp of map.values()) {
    grp.lines = sortLinesForRouting(grp.lines);
  }
  return map;
}

/**
 * Pure diffing engine: determines exactly which listen sockets must start,
 * hot-reload in place, stop, or remain completely untouched.
 */
export function diffListenerPlans(
  prevLines: ProxyLine[],
  nextLines: ProxyLine[],
): ListenerDiffPlan {
  const prevGroups = groupEnabledLinesByListen(prevLines);
  const nextGroups = groupEnabledLinesByListen(nextLines);

  const toStart: ListenerGroupPlan[] = [];
  const toReload: ListenerGroupPlan[] = [];
  const toStop: string[] = [];
  const unchanged: string[] = [];

  for (const [listenKey, nextGroup] of nextGroups.entries()) {
    const prevGroup = prevGroups.get(listenKey);
    if (!prevGroup) {
      toStart.push(nextGroup);
    } else if (
      canonicalGroupSignature(prevGroup.lines) !== canonicalGroupSignature(nextGroup.lines)
    ) {
      toReload.push(nextGroup);
    } else {
      unchanged.push(listenKey);
    }
  }

  for (const listenKey of prevGroups.keys()) {
    if (!nextGroups.has(listenKey)) {
      toStop.push(listenKey);
    }
  }

  toStart.sort((a, b) => a.listenKey.localeCompare(b.listenKey));
  toReload.sort((a, b) => a.listenKey.localeCompare(b.listenKey));
  toStop.sort();
  unchanged.sort();

  const affectedListeners = [
    ...toStart.map((g) => g.listenKey),
    ...toReload.map((g) => g.listenKey),
    ...toStop,
  ].sort();

  return {
    toStart,
    toReload,
    toStop,
    unchanged,
    affectedListeners,
    unaffectedListeners: [...unchanged],
  };
}

export function buildLiteRoutesForGroup(group: ListenerGroupPlan): Array<Record<string, unknown>> {
  const sorted = sortLinesForRouting(group.lines);
  return sorted.map((line) => {
    const route: Record<string, unknown> = {
      host: normalizeHostsForLine(line),
      backend: [formatListenAddress(line.targetHost, line.targetPort)],
      strategy: line.strategy || 'sequential',
      cachePingTTL: line.cachePingTTL?.trim() || '5s',
      proxyProtocol: Boolean(line.proxyProtocol),
      tcpShieldRealIP: Boolean(line.tcpShieldRealIP),
      modifyVirtualHost: Boolean(line.modifyVirtualHost),
    };
    const fb = canonicalFallback(line.fallback);
    if (fb) {
      route.fallback = fb;
    }
    return route;
  });
}

export function buildGateExtraListenersConfig(lines: ProxyLine[]): Array<Record<string, unknown>> {
  const sorted = sortLinesForRouting(lines);
  return sorted.map((line) => {
    const item: Record<string, unknown> = {
      id: line.id,
      name: line.name,
      enabled: line.enabled,
      listen: formatListenAddress(line.listenHost, line.listenPort),
      hosts: normalizeHostsForLine(line),
      backend: [formatListenAddress(line.targetHost, line.targetPort)],
      strategy: line.strategy || 'sequential',
      proxyProtocol: line.hypixelOptimization ? false : Boolean(line.proxyProtocol),
      tcpShieldRealIP: line.hypixelOptimization ? false : Boolean(line.tcpShieldRealIP),
      modifyVirtualHost: Boolean(line.modifyVirtualHost || line.hypixelOptimization),
      hypixelOptimization: Boolean(line.hypixelOptimization),
      cachePingTTL: line.cachePingTTL?.trim() || '10s',
    };
    if (line.proxyProtocolMode !== undefined) {
      item.proxyProtocolMode = line.hypixelOptimization ? 'off' : line.proxyProtocolMode;
    }
    if (line.preserveHandshakeSuffix !== undefined) {
      item.preserveHandshakeSuffix = Boolean(line.preserveHandshakeSuffix);
    }
    if (line.backupBackends && line.backupBackends.length > 0) {
      item.backupBackends = line.backupBackends.map((b) => b.trim()).filter(Boolean);
    }
    if (line.weights && line.weights.length > 0) {
      item.weights = [...line.weights];
    }
    if (line.outbound && line.outbound.trim()) {
      item.outbound = line.outbound.trim();
    }
    if (line.outbounds && line.outbounds.length > 0) {
      item.outbounds = line.outbounds.map((o) => o.trim()).filter(Boolean);
    }
    if (line.outboundStrategy) {
      item.outboundStrategy = line.outboundStrategy;
    }
    if (line.resolveSRV !== undefined) {
      item.resolveSRV = Boolean(line.resolveSRV);
    }
    if (line.dnsTTL && line.dnsTTL.trim()) {
      item.dnsTTL = line.dnsTTL.trim();
    }
    if (line.healthCheck) {
      item.healthCheck = line.healthCheck;
    }
    if (line.maintenance) {
      item.maintenance = line.maintenance;
    }
    if (line.statusOverride) {
      item.statusOverride = line.statusOverride;
    }
    const fb = canonicalFallback(line.fallback);
    if (fb) {
      item.fallback = fb;
    }
    return item;
  });
}

function sanitizeListenDirName(listenKey: string): string {
  return listenKey.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function renderChildGateLiteYaml(
  listenKey: string,
  apiBind: string,
  routes: Array<Record<string, unknown>>,
): string {
  // Valid JSON is valid YAML 1.2 and parses cleanly in Minekube Gate's yaml.v3 decoder.
  // Using JSON inside YAML avoids quoting/escaping hazards for MOTD strings or wildcards like "*".
  const cfgObj = {
    config: {
      bind: listenKey,
      onlineMode: false,
      lite: {
        enabled: true,
        routes,
      },
    },
    api: {
      enabled: true,
      bind: apiBind,
    },
    healthService: {
      enabled: false,
    },
    noAutoReload: true,
  };
  return JSON.stringify(cfgObj, null, 2) + '\n';
}

// ---------------------------------------------------------------------------
// Engine 1: Multi-Instance Engine (Stock Gate Lite-mode children per listen)
// ---------------------------------------------------------------------------

interface ManagedChildInstance {
  listenKey: string;
  instanceDir: string;
  configPath: string;
  apiPort: number;
  apiBind: string;
  child: ChildProcess | null;
  pid: number | null;
  status: 'active' | 'error' | 'stopped';
  error: string | null;
  activeConnections: number | null;
  intentionalStop: boolean;
  lines: ProxyLine[];
}

export class MultiInstanceListenerEngine implements IListenerEngine {
  public readonly kind: ListenerEngine = 'multi_instance';
  public readonly hotReloadSupported = true;
  private readonly configStore: ConfigStore;
  private readonly logBuffer: LogBuffer;
  private readonly instances = new Map<string, ManagedChildInstance>();
  private readonly allocatedApiPorts = new Set<number>();
  private nextPortCursor = CHILD_API_PORT_START;

  constructor(configStore: ConfigStore, logBuffer: LogBuffer) {
    this.configStore = configStore;
    this.logBuffer = logBuffer;
  }

  public get detail(): string {
    return 'Stock Gate multi-instance Lite engine (one child process per listen address, ConnectRPC mergePatch hot reload)';
  }

  private async resolveGateBinaryPath(): Promise<string | null> {
    const settings = this.configStore.getStoredManagerSettings();
    const detected = await detectGateBinary({
      customPath: settings.gateBinaryPath || undefined,
      binDir: this.configStore.binDir,
      workingDir: settings.workingDir,
    });
    return detected.found && detected.path ? detected.path : null;
  }

  private async allocateLoopbackApiPort(): Promise<number> {
    const raw = await this.configStore.readRaw().catch(() => null);
    const mainApiPort = parseBindAddress(raw?.parsed.api?.bind)?.port ?? 9090;
    const mainHealthPort = parseBindAddress(raw?.parsed.healthService?.bind)?.port ?? 9091;
    const webPort = Number(process.env.PORT) || 3001;

    const totalRange = CHILD_API_PORT_END - CHILD_API_PORT_START + 1;
    for (let offset = 0; offset < totalRange; offset++) {
      const port =
        CHILD_API_PORT_START + ((this.nextPortCursor - CHILD_API_PORT_START + offset) % totalRange);
      if (
        NEVER_ALLOCATE_API_PORTS.has(port) ||
        port === mainApiPort ||
        port === mainHealthPort ||
        port === webPort ||
        this.allocatedApiPorts.has(port)
      ) {
        continue;
      }
      const probe = await probePortOccupancy('127.0.0.1', port);
      if (!probe.inUse) {
        this.allocatedApiPorts.add(port);
        this.nextPortCursor =
          port + 1 > CHILD_API_PORT_END ? CHILD_API_PORT_START : port + 1;
        return port;
      }
    }
    throw new AppError(
      503,
      ERROR_CODES.PORT_IN_USE,
      `No free loopback API port available in range ${CHILD_API_PORT_START}-${CHILD_API_PORT_END}.`,
    );
  }

  private wireChildLogs(stream: NodeJS.ReadableStream | null, loggerName: string, onLine?: (line: string) => void): void {
    if (!stream) return;
    let remainder = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      const combined = remainder + chunk;
      const lines = combined.split(/\r?\n/);
      remainder = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) {
          const entry = this.logBuffer.pushRawLine(line, loggerName);
          if (onLine && entry) onLine(entry.message || entry.raw);
        }
      }
    });
    stream.on('end', () => {
      if (remainder.trim()) {
        const entry = this.logBuffer.pushRawLine(remainder, loggerName);
        if (onLine && entry) onLine(entry.message || entry.raw);
        remainder = '';
      }
    });
  }

  private async stopChild(inst: ManagedChildInstance, gracefulTimeoutMs = 4000): Promise<void> {
    const proc = inst.child;
    inst.intentionalStop = true;
    inst.child = null;
    inst.pid = null;
    inst.status = 'stopped';
    inst.activeConnections = null;
    this.allocatedApiPorts.delete(inst.apiPort);

    if (!proc || !proc.pid || proc.exitCode !== null || proc.signalCode !== null) {
      return;
    }

    const pid = proc.pid;
    const waitForExit = (timeoutMs: number) =>
      new Promise<boolean>((resolve) => {
        if (proc.exitCode !== null || proc.signalCode !== null) {
          resolve(true);
          return;
        }
        const timer = setTimeout(() => {
          proc.off('exit', onExit);
          resolve(false);
        }, timeoutMs);
        const onExit = () => {
          clearTimeout(timer);
          resolve(true);
        };
        proc.once('exit', onExit);
      });

    const signalPosixGroup = (sig: NodeJS.Signals) => {
      try {
        process.kill(-pid, sig);
      } catch {
        try {
          proc.kill(sig);
        } catch {
          // ignore if already exited
        }
      }
    };

    if (process.platform !== 'win32') {
      signalPosixGroup('SIGTERM');
    } else {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore if already exited
      }
    }

    const exited = await waitForExit(gracefulTimeoutMs);
    if (!exited) {
      if (process.platform === 'win32') {
        await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
        }).catch(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
        });
      } else {
        signalPosixGroup('SIGKILL');
      }
      await waitForExit(1500);
    }
  }

  private async spawnInstance(group: ListenerGroupPlan, binaryPath: string): Promise<ManagedChildInstance> {
    const existing = this.instances.get(group.listenKey);
    if (existing) {
      await this.stopChild(existing);
      this.instances.delete(group.listenKey);
    }

    const apiPort = await this.allocateLoopbackApiPort();
    const apiBind = `127.0.0.1:${apiPort}`;
    const instanceDir = path.join(
      this.configStore.dataDir,
      'instances',
      sanitizeListenDirName(group.listenKey),
    );
    await fsp.mkdir(instanceDir, { recursive: true });
    const configPath = path.join(instanceDir, 'config.yml');
    const routes = buildLiteRoutesForGroup(group);
    await fsp.writeFile(configPath, renderChildGateLiteYaml(group.listenKey, apiBind, routes), 'utf8');

    const inst: ManagedChildInstance = {
      listenKey: group.listenKey,
      instanceDir,
      configPath,
      apiPort,
      apiBind,
      child: null,
      pid: null,
      status: 'stopped',
      error: null,
      activeConnections: null,
      intentionalStop: false,
      lines: [...group.lines],
    };

    await fs.promises.mkdir(instanceDir, { recursive: true });
    const child = spawn(binaryPath, ['-c', configPath], {
      cwd: instanceDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    inst.child = child;
    inst.pid = child.pid ?? null;

    const startupStderr: string[] = [];
    const loggerName = `listener:${group.listenKey}`;
    this.wireChildLogs(child.stdout, loggerName);
    this.wireChildLogs(child.stderr, loggerName, (line) => {
      if (startupStderr.length < 10) startupStderr.push(line);
    });

    const rpc = new GateRpcClient(apiBind, 1500);
    const startupOutcome = await new Promise<{ ok: true } | { ok: false; reason: string }>(
      (resolve) => {
        let settled = false;
        let pollTimer: NodeJS.Timeout | null = null;
        let polling = false;

        const finish = (res: { ok: true } | { ok: false; reason: string }) => {
          if (settled) return;
          settled = true;
          clearTimeout(overallTimer);
          if (pollTimer) clearInterval(pollTimer);
          child.off('error', onErr);
          child.off('exit', onExit);
          resolve(res);
        };

        const onErr = (err: Error) => {
          finish({ ok: false, reason: `Failed to spawn Gate listener: ${err.message}` });
        };

        const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
          const hint = startupStderr.slice(-3).join(' | ');
          finish({
            ok: false,
            reason: `Listener ${group.listenKey} exited during startup (code=${code ?? 'null'}, signal=${signal ?? 'none'})${hint ? `: ${hint}` : ''}`,
          });
        };

        child.once('error', onErr);
        child.once('exit', onExit);

        const pollOnce = async () => {
          if (settled || polling) return;
          polling = true;
          try {
            const st = await rpc.getStatus();
            if (settled) return;
            inst.activeConnections = st.lite?.connections ?? 0;
            finish({ ok: true });
          } catch {
            // Still booting
          } finally {
            polling = false;
          }
        };

        pollTimer = setInterval(() => void pollOnce(), 100);
        void pollOnce();

        const overallTimer = setTimeout(() => {
          if (child.exitCode !== null) {
            onExit(child.exitCode, child.signalCode);
          } else {
            finish({
              ok: false,
              reason: `Timed out waiting for listener ${group.listenKey} Gate API (${apiBind}) to become ready`,
            });
          }
        }, 5000);
      },
    );

    if (!startupOutcome.ok) {
      await this.stopChild(inst, 2000);
      inst.status = 'error';
      inst.error = startupOutcome.reason;
      this.instances.set(group.listenKey, inst);
      this.logBuffer.emit('ERROR', 'listeners', startupOutcome.reason);
      return inst;
    }

    inst.status = 'active';
    inst.error = null;
    this.instances.set(group.listenKey, inst);

    child.once('exit', (code, signal) => {
      if (inst.intentionalStop) return;
      inst.child = null;
      inst.pid = null;
      inst.status = code === 0 ? 'stopped' : 'error';
      inst.error =
        code === 0 ? null : `Listener process exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'none'})`;
      inst.activeConnections = null;
      this.allocatedApiPorts.delete(inst.apiPort);
      this.logBuffer.emit(
        code === 0 ? 'INFO' : 'ERROR',
        'listeners',
        `Listener ${group.listenKey} exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})`,
      );
    });

    this.logBuffer.emit(
      'INFO',
      'listeners',
      `Started listener ${group.listenKey} (PID ${inst.pid ?? 0}, API ${apiBind}, ${group.lines.length} line(s))`,
    );
    return inst;
  }

  private async hotReloadInstance(
    inst: ManagedChildInstance,
    group: ListenerGroupPlan,
    binaryPath: string | null,
  ): Promise<void> {
    const routes = buildLiteRoutesForGroup(group);
    inst.lines = [...group.lines];

    // If child is not currently alive, spawn fresh
    if (!inst.child || inst.child.exitCode !== null || inst.status !== 'active') {
      if (!binaryPath) {
        inst.status = 'error';
        inst.error = 'Gate binary not found. Install Gate to start listener instances.';
        return;
      }
      await this.spawnInstance(group, binaryPath);
      return;
    }

    await fsp.mkdir(inst.instanceDir, { recursive: true });
    await fsp.writeFile(
      inst.configPath,
      renderChildGateLiteYaml(group.listenKey, inst.apiBind, routes),
      'utf8',
    );

    const rpc = new GateRpcClient(inst.apiBind, 3500);
    try {
      const liveCfg = await rpc.getConfig();
      await rpc.applyConfig({
        mergePatch: JSON.stringify({ config: { lite: { routes } } }),
        persist: false,
        ifMatch: liveCfg.version,
      });
      inst.status = 'active';
      inst.error = null;
      this.logBuffer.emit(
        'INFO',
        'listeners',
        `Hot-reloaded listener ${group.listenKey} in place (PID ${inst.pid ?? 0}, ${routes.length} route(s))`,
      );
    } catch (err) {
      inst.status = 'error';
      inst.error = `Hot-reload failed on ${group.listenKey}: ${err instanceof Error ? err.message : String(err)}`;
      this.logBuffer.emit('ERROR', 'listeners', inst.error);
    }
  }

  public async reconcile(
    prevLines: ProxyLine[],
    nextLines: ProxyLine[],
  ): Promise<EngineReconcileResult> {
    const plan = diffListenerPlans(prevLines, nextLines);
    const nextGroups = groupEnabledLinesByListen(nextLines);
    const binaryPath = await this.resolveGateBinaryPath();

    // 1. Stop listeners no longer needed
    for (const listenKey of plan.toStop) {
      const inst = this.instances.get(listenKey);
      if (inst) {
        await this.stopChild(inst);
        this.instances.delete(listenKey);
        this.logBuffer.emit('INFO', 'listeners', `Stopped listener ${listenKey}`);
      }
    }

    // 2. Also ensure any listenKey in `unchanged` that isn't currently running gets started
    //    (e.g. initial boot after restart), while NEVER touching already-active unchanged listeners!
    const effectiveToStart = [...plan.toStart];
    const effectiveAffected = new Set(plan.affectedListeners);
    const effectiveUnaffected: string[] = [];

    for (const listenKey of plan.unchanged) {
      const inst = this.instances.get(listenKey);
      if (inst && inst.status === 'active' && inst.child && inst.child.exitCode === null) {
        effectiveUnaffected.push(listenKey);
      } else {
        const grp = nextGroups.get(listenKey);
        if (grp) {
          effectiveToStart.push(grp);
          effectiveAffected.add(listenKey);
        }
      }
    }

    // 3. Hot-reload changed existing listeners via Lite ApplyConfig mergePatch
    for (const group of plan.toReload) {
      const inst = this.instances.get(group.listenKey);
      if (inst) {
        await this.hotReloadInstance(inst, group, binaryPath);
      } else {
        effectiveToStart.push(group);
      }
    }

    // 4. Start brand new listeners
    for (const group of effectiveToStart) {
      if (!binaryPath) {
        this.instances.set(group.listenKey, {
          listenKey: group.listenKey,
          instanceDir: path.join(
            this.configStore.dataDir,
            'instances',
            sanitizeListenDirName(group.listenKey),
          ),
          configPath: '',
          apiPort: 0,
          apiBind: '',
          child: null,
          pid: null,
          status: 'error',
          error: 'Gate binary not found. Install Gate in Settings or Setup to activate listeners.',
          activeConnections: null,
          intentionalStop: false,
          lines: [...group.lines],
        });
        continue;
      }
      await this.spawnInstance(group, binaryPath);
    }

    const errors = Array.from(this.instances.values())
      .filter((i) => i.status === 'error' && i.error)
      .map((i) => i.error as string);

    const affected = Array.from(effectiveAffected).sort();
    const unaffected = effectiveUnaffected.sort();

    if (errors.length > 0 && !binaryPath) {
      return {
        hotReloaded: false,
        affectedListeners: affected,
        unaffectedListeners: unaffected,
        restartRequired: false,
        message: errors[0],
      };
    }

    return {
      hotReloaded: errors.length === 0,
      affectedListeners: affected,
      unaffectedListeners: unaffected,
      restartRequired: false,
      message:
        errors.length > 0
          ? errors.join('; ')
          : affected.length === 0
            ? 'No listener changes required.'
            : unaffected.length > 0
              ? `Applied changes to ${affected.length} listener(s) without restarting ${unaffected.length} unaffected listener(s).`
              : `Applied changes to ${affected.length} listener(s) via zero-downtime reconciliation.`,
    };
  }

  public async getRuntimeInfo(): Promise<Map<string, ListenerRuntimeInfo>> {
    const out = new Map<string, ListenerRuntimeInfo>();
    await Promise.all(
      Array.from(this.instances.values()).map(async (inst) => {
        if (inst.status === 'active' && inst.child && inst.child.exitCode === null && inst.apiBind) {
          try {
            const rpc = new GateRpcClient(inst.apiBind, 1000);
            const st = await rpc.getStatus();
            inst.activeConnections = st.lite?.connections ?? 0;
          } catch {
            // Keep last known connection count if brief timeout
          }
        }
        out.set(inst.listenKey, {
          listenKey: inst.listenKey,
          status: inst.status,
          error: inst.error,
          activeConnections: inst.status === 'active' ? inst.activeConnections : null,
          pid: inst.pid,
          apiBind: inst.apiBind || null,
        });
      }),
    );
    return out;
  }

  public getOwnedListenKeys(): Set<string> {
    const owned = new Set<string>();
    for (const [key, inst] of this.instances.entries()) {
      if (inst.status === 'active' && inst.child && inst.child.exitCode === null) {
        owned.add(key);
      }
    }
    return owned;
  }

  public getInternalApiBinds(): Array<{ bind: string; owner: string }> {
    const binds: Array<{ bind: string; owner: string }> = [];
    for (const inst of this.instances.values()) {
      if (inst.status === 'active' && inst.apiBind) {
        binds.push({
          bind: inst.apiBind,
          owner: `Listener API (${inst.listenKey})`,
        });
      }
    }
    return binds;
  }

  public getInstancePid(listenKey: string): number | null {
    const inst = this.instances.get(listenKey);
    if (!inst || inst.status !== 'active' || !inst.child || inst.child.exitCode !== null) {
      return null;
    }
    return inst.pid;
  }

  public async dispose(): Promise<void> {
    const all = Array.from(this.instances.values());
    this.instances.clear();
    await Promise.all(all.map((inst) => this.stopChild(inst, 3000).catch(() => undefined)));
    this.allocatedApiPorts.clear();
  }
}

// ---------------------------------------------------------------------------
// Engine 2: Gate Extra Native Single-Process Multi-Listener Engine
// ---------------------------------------------------------------------------

export class GateExtraListenerEngine implements IListenerEngine {
  public readonly kind: ListenerEngine = 'gate_extra';
  public readonly hotReloadSupported = true;
  private readonly configStore: ConfigStore;
  private readonly adapter: IGateRuntimeAdapter;
  private readonly logBuffer: LogBuffer;
  private readonly gateExtraBinaryPath: string;
  private lastErrorByListen = new Map<string, string>();
  private lastKnownActiveListens = new Set<string>();

  constructor(
    configStore: ConfigStore,
    adapter: IGateRuntimeAdapter,
    logBuffer: LogBuffer,
    gateExtraBinaryPath: string,
  ) {
    this.configStore = configStore;
    this.adapter = adapter;
    this.logBuffer = logBuffer;
    this.gateExtraBinaryPath = gateExtraBinaryPath;
  }

  public get detail(): string {
    return `Gate Extra native single-process multi-listener engine (${this.gateExtraBinaryPath.replace(/\\/g, '/')})`;
  }

  public async reconcile(
    prevLines: ProxyLine[],
    nextLines: ProxyLine[],
  ): Promise<EngineReconcileResult> {
    const plan = diffListenerPlans(prevLines, nextLines);
    const extraListeners = buildGateExtraListenersConfig(nextLines);
    const hasEnabledLines = nextLines.some((l) => l.enabled);

    // 1. Always persist `extra.listeners` into config.yml (comment-preserving)
    await this.configStore.updateExtraListeners(extraListeners);
    this.lastErrorByListen.clear();

    // 2. If main Gate is already running, apply incrementally via ApplyConfig mergePatch
    if (this.adapter.isRunning() && this.adapter.applyExtraListeners) {
      try {
        await this.adapter.applyExtraListeners(extraListeners);
        const live = this.adapter.getExtraListenersStatus
          ? await this.adapter.getExtraListenersStatus()
          : null;

        this.lastKnownActiveListens.clear();
        if (live?.listeners) {
          for (const g of live.listeners) {
            if (g.active) this.lastKnownActiveListens.add(g.listen);
            if (g.error) this.lastErrorByListen.set(g.listen, g.error);
          }
        } else {
          for (const key of groupEnabledLinesByListen(nextLines).keys()) {
            this.lastKnownActiveListens.add(key);
          }
        }

        const affected = live?.lastReload?.affected ?? plan.affectedListeners;
        const unaffected = live?.lastReload?.unaffected ?? plan.unaffectedListeners;

        this.logBuffer.emit(
          'INFO',
          'listeners',
          `Gate Extra hot-reloaded extra.listeners (affected=${affected.length}, unaffected=${unaffected.length})`,
        );

        return {
          hotReloaded: true,
          affectedListeners: affected,
          unaffectedListeners: unaffected,
          restartRequired: false,
          message:
            unaffected.length > 0
              ? `Gate Extra hot-reloaded ${affected.length} listener(s) without affecting ${unaffected.length} other listener(s).`
              : `Gate Extra hot-reloaded ${affected.length} listener(s) in place.`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        for (const k of plan.affectedListeners) {
          this.lastErrorByListen.set(k, msg);
        }
        this.logBuffer.emit('ERROR', 'listeners', `Gate Extra ApplyConfig failed: ${msg}`);
        return {
          hotReloaded: false,
          affectedListeners: plan.affectedListeners,
          unaffectedListeners: plan.unaffectedListeners,
          restartRequired: false,
          message: `Gate Extra hot-reload failed: ${msg}`,
        };
      }
    }

    // 3. If main Gate is stopped in managed mode and there are enabled lines, start it with gate-extra
    const settings = this.configStore.getStoredManagerSettings();
    if (settings.runtimeMode === 'managed' && !this.adapter.isRunning() && hasEnabledLines) {
      if (!settings.gateBinaryPath) {
        await this.configStore.updateManagerSettings({
          gateBinaryPath: this.gateExtraBinaryPath.replace(/\\/g, '/'),
        });
      }
      try {
        await this.adapter.start();
        const live = this.adapter.getExtraListenersStatus
          ? await this.adapter.getExtraListenersStatus()
          : null;
        this.lastKnownActiveListens.clear();
        if (live?.listeners) {
          for (const g of live.listeners) {
            if (g.active) this.lastKnownActiveListens.add(g.listen);
            if (g.error) this.lastErrorByListen.set(g.listen, g.error);
          }
        }
        return {
          hotReloaded: true,
          affectedListeners: plan.affectedListeners,
          unaffectedListeners: plan.unaffectedListeners,
          restartRequired: false,
          message: `Started Gate Extra with ${plan.toStart.length} active listener(s).`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        for (const k of plan.affectedListeners) {
          this.lastErrorByListen.set(k, msg);
        }
        return {
          hotReloaded: false,
          affectedListeners: plan.affectedListeners,
          unaffectedListeners: plan.unaffectedListeners,
          restartRequired: false,
          message: `Saved listeners, but starting Gate Extra failed: ${msg}`,
        };
      }
    }

    this.lastKnownActiveListens.clear();
    return {
      hotReloaded: false,
      affectedListeners: plan.affectedListeners,
      unaffectedListeners: plan.unaffectedListeners,
      restartRequired: false,
      message: 'Saved Gate Extra listener configuration to config.yml (Gate is currently stopped).',
    };
  }

  public async getRuntimeInfo(): Promise<Map<string, ListenerRuntimeInfo>> {
    const out = new Map<string, ListenerRuntimeInfo>();
    const live =
      this.adapter.isRunning() && this.adapter.getExtraListenersStatus
        ? await this.adapter.getExtraListenersStatus()
        : null;

    if (live?.listeners) {
      this.lastKnownActiveListens.clear();
      for (const grp of live.listeners) {
        if (grp.active) this.lastKnownActiveListens.add(grp.listen);
        out.set(grp.listen, {
          listenKey: grp.listen,
          status: grp.error ? 'error' : grp.active ? 'active' : 'stopped',
          error: grp.error ?? null,
          activeConnections: grp.active ? grp.activeConnections : null,
        });
      }
    }

    for (const [listenKey, errMsg] of this.lastErrorByListen.entries()) {
      if (!out.has(listenKey)) {
        out.set(listenKey, {
          listenKey,
          status: 'error',
          error: errMsg,
          activeConnections: null,
        });
      }
    }

    return out;
  }

  public getOwnedListenKeys(): Set<string> {
    if (!this.adapter.isRunning()) return new Set();
    return new Set(this.lastKnownActiveListens);
  }

  public getInternalApiBinds(): Array<{ bind: string; owner: string }> {
    return [];
  }

  public async dispose(): Promise<void> {
    this.lastKnownActiveListens.clear();
    this.lastErrorByListen.clear();
  }
}

// ---------------------------------------------------------------------------
// ListenerManager Facade
// ---------------------------------------------------------------------------

export interface ListenerManagerOptions {
  webPanelPort?: number;
  webPanelHost?: string;
  enableBackgroundReconcile?: boolean;
}

export class ListenerManager {
  private readonly configStore: ConfigStore;
  private readonly adapter: IGateRuntimeAdapter;
  private readonly logBuffer: LogBuffer;
  private readonly eventBus: EventBus;
  private readonly listenersFilePath: string;
  private readonly webPanelPort?: number;
  private readonly webPanelHost?: string;

  private lines: StoredProxyLine[] = [];
  private engine: IListenerEngine;
  private targetHealthCache = new Map<string, { health: BackendHealth; fetchedAt: number }>();

  constructor(
    configStore: ConfigStore,
    adapter: IGateRuntimeAdapter,
    logBuffer: LogBuffer,
    eventBus: EventBus,
    options: ListenerManagerOptions = {},
  ) {
    this.configStore = configStore;
    this.adapter = adapter;
    this.logBuffer = logBuffer;
    this.eventBus = eventBus;
    this.listenersFilePath = path.join(configStore.dataDir, 'listeners.json');
    this.webPanelPort = options.webPanelPort;
    this.webPanelHost = options.webPanelHost;
    this.engine = this.selectEngine();
  }

  private detectGateExtraBinaryPath(): string | null {
    const exeName = process.platform === 'win32' ? 'gate-extra.exe' : 'gate-extra';
    const settings = this.configStore.getStoredManagerSettings();
    const custom = settings.gateBinaryPath?.trim();

    if (custom) {
      const base = path.basename(custom).toLowerCase();
      if (base.startsWith('gate-extra') && fs.existsSync(custom)) {
        return path.resolve(custom);
      }
      // If user explicitly configured a non-gate-extra binary outside binDir, honor it
      const resolvedCustom = path.resolve(custom);
      const inBinDir = path.dirname(resolvedCustom) === path.resolve(this.configStore.binDir);
      if (!inBinDir) {
        return null;
      }
      // If main Gate is already actively running stock gate.exe, don't switch mid-flight
      if (this.adapter.isRunning()) {
        const runningBin = this.adapter.getRunningBinaryPath();
        if (runningBin && !path.basename(runningBin).toLowerCase().startsWith('gate-extra')) {
          return null;
        }
      }
    }

    const binCandidate = path.join(this.configStore.binDir, exeName);
    if (fs.existsSync(binCandidate)) {
      return binCandidate;
    }
    return null;
  }

  private selectEngine(): IListenerEngine {
    const gateExtraPath = this.detectGateExtraBinaryPath();
    if (gateExtraPath) {
      return new GateExtraListenerEngine(
        this.configStore,
        this.adapter,
        this.logBuffer,
        gateExtraPath,
      );
    }
    return new MultiInstanceListenerEngine(this.configStore, this.logBuffer);
  }

  public async init(): Promise<void> {
    this.lines = await this.loadFromDisk();
    this.engine = this.selectEngine();

    // If persisted enabled lines exist on boot, reconcile them so forwarding resumes automatically
    if (this.lines.some((l) => l.enabled)) {
      await this.engine.reconcile([], this.lines).catch((err) => {
        this.logBuffer.emit(
          'WARN',
          'listeners',
          `Initial listener reconciliation warning: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
  }

  public async dispose(): Promise<void> {
    await this.engine.dispose();
  }

  public async onSettingsUpdated(): Promise<void> {
    const nextEngine = this.selectEngine();
    if (nextEngine.kind !== this.engine.kind) {
      await this.engine.dispose();
      this.engine = nextEngine;
      if (this.lines.some((l) => l.enabled)) {
        await this.engine.reconcile([], this.lines).catch((err) => {
          this.logBuffer.emit(
            'WARN',
            'listeners',
            `Listener engine switch reconciliation warning: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    }
  }

  public getEngine(): IListenerEngine {
    return this.engine;
  }

  public getInstancePid(listenKey: string): number | null {
    return this.engine.getInstancePid ? this.engine.getInstancePid(listenKey) : null;
  }

  private async loadFromDisk(): Promise<StoredProxyLine[]> {
    try {
      const raw = await fsp.readFile(this.listenersFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredListenersFile> | StoredProxyLine[];
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.lines)
          ? parsed.lines
          : [];
      return arr.map((item) => this.stripRuntimeFields(item));
    } catch {
      return [];
    }
  }

  private async persistToDisk(lines: StoredProxyLine[]): Promise<void> {
    const payload: StoredListenersFile = {
      version: 1,
      lines: lines.map((l) => this.stripRuntimeFields(l)),
    };
    const content = JSON.stringify(payload, null, 2) + '\n';
    await atomicWriteFile(this.listenersFilePath, content);
  }

  private stripRuntimeFields(line: ProxyLine | StoredProxyLine): StoredProxyLine {
    return {
      id: line.id,
      name: line.name.trim(),
      enabled: Boolean(line.enabled),
      mode: line.mode,
      listenHost: normalizeHost(line.listenHost, '0.0.0.0'),
      listenPort: line.listenPort,
      hosts: normalizeHostsForLine(line),
      targetHost: line.targetHost.trim(),
      targetPort: line.targetPort,
      ...(line.strategy !== undefined ? { strategy: line.strategy } : {}),
      ...(line.proxyProtocol !== undefined ? { proxyProtocol: Boolean(line.proxyProtocol) } : {}),
      ...(line.proxyProtocolMode !== undefined ? { proxyProtocolMode: line.proxyProtocolMode } : {}),
      ...(line.tcpShieldRealIP !== undefined
        ? { tcpShieldRealIP: Boolean(line.tcpShieldRealIP) }
        : {}),
      ...(line.modifyVirtualHost !== undefined
        ? { modifyVirtualHost: Boolean(line.modifyVirtualHost) }
        : {}),
      ...(line.hypixelOptimization !== undefined
        ? { hypixelOptimization: Boolean(line.hypixelOptimization) }
        : {}),
      ...(line.preserveHandshakeSuffix !== undefined
        ? { preserveHandshakeSuffix: Boolean(line.preserveHandshakeSuffix) }
        : {}),
      ...(line.cachePingTTL !== undefined ? { cachePingTTL: line.cachePingTTL } : {}),
      ...(line.fallback !== undefined ? { fallback: line.fallback } : {}),
      ...(line.outbound !== undefined ? { outbound: line.outbound } : {}),
      ...(line.outbounds !== undefined ? { outbounds: [...line.outbounds] } : {}),
      ...(line.outboundStrategy !== undefined ? { outboundStrategy: line.outboundStrategy } : {}),
      ...(line.resolveSRV !== undefined ? { resolveSRV: Boolean(line.resolveSRV) } : {}),
      ...(line.dnsTTL !== undefined ? { dnsTTL: line.dnsTTL } : {}),
      ...(line.backupBackends !== undefined ? { backupBackends: [...line.backupBackends] } : {}),
      ...(line.weights !== undefined ? { weights: [...line.weights] } : {}),
      ...(line.healthCheck !== undefined ? { healthCheck: line.healthCheck } : {}),
      ...(line.maintenance !== undefined ? { maintenance: line.maintenance } : {}),
      ...(line.statusOverride !== undefined ? { statusOverride: line.statusOverride } : {}),
      updatedAt: line.updatedAt ?? new Date().toISOString(),
    };
  }

  private generateLineId(name: string): string {
    const slug = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24);
    const suffix = crypto.randomBytes(3).toString('hex');
    return slug ? `${slug}-${suffix}` : `line-${suffix}`;
  }

  private async probeTargetHealth(
    address: string,
    forceRefresh = false,
  ): Promise<BackendHealth> {
    const cached = this.targetHealthCache.get(address);
    const now = Date.now();
    if (!forceRefresh && cached && now - cached.fetchedAt < 5000) {
      return cached.health;
    }

    const res = await probeMinecraftServer({ address, timeoutMs: 2000 });
    const health: BackendHealth = {
      status: res.status,
      latencyMs: res.latencyMs,
      onlinePlayers: res.onlinePlayers,
      maxPlayers: res.maxPlayers,
      versionName: res.versionName,
      protocol: res.protocol,
      motd: res.motd,
      checkedAt: res.checkedAt,
      error: res.error,
    };
    this.targetHealthCache.set(address, { health, fetchedAt: now });
    return health;
  }

  private async enrichLines(
    storedLines: StoredProxyLine[],
    options: { probeHealth?: boolean; forceRefreshHealth?: boolean } = {},
  ): Promise<ProxyLine[]> {
    const runtimeMap = await this.engine.getRuntimeInfo();
    const probeHealth = options.probeHealth ?? true;

    const healthByTarget = new Map<string, BackendHealth>();
    if (probeHealth) {
      const uniqueTargets = Array.from(
        new Set(storedLines.map((l) => formatListenAddress(l.targetHost, l.targetPort))),
      );
      await Promise.all(
        uniqueTargets.map(async (addr) => {
          const h = await this.probeTargetHealth(addr, options.forceRefreshHealth ?? false);
          healthByTarget.set(addr, h);
        }),
      );
    }

    return storedLines.map((line) => {
      const listenKey = formatListenAddress(line.listenHost, line.listenPort);
      const targetAddr = formatListenAddress(line.targetHost, line.targetPort);
      const rt = runtimeMap.get(listenKey);

      let runtimeStatus: ProxyLine['runtimeStatus'];
      let runtimeError: string | null = null;
      let activeConnections: number | null = null;

      if (!line.enabled) {
        runtimeStatus = 'disabled';
      } else if (rt) {
        runtimeStatus = rt.status;
        runtimeError = rt.error;
        activeConnections = rt.activeConnections;
      } else {
        runtimeStatus = 'stopped';
      }

      return {
        ...line,
        runtimeStatus,
        runtimeError,
        activeConnections,
        targetHealth:
          healthByTarget.get(targetAddr) ??
          this.targetHealthCache.get(targetAddr)?.health ??
          null,
      };
    });
  }

  public async getPortInventory(): Promise<PortSummaryItem[]> {
    const raw = await this.configStore.readRaw();
    const enriched = await this.enrichLines(this.lines, { probeHealth: true });
    return buildPortInventory({
      config: raw.parsed,
      lines: enriched,
      ownActiveListens: this.engine.getOwnedListenKeys(),
      extraApiBinds: this.engine.getInternalApiBinds(),
      webPanelPort: this.webPanelPort,
      webPanelHost: this.webPanelHost,
      probeOs: true,
    });
  }

  public async getState(options?: { forceRefreshHealth?: boolean }): Promise<ListenersState> {
    const raw = await this.configStore.readRaw();
    const enriched = await this.enrichLines(this.lines, {
      probeHealth: true,
      forceRefreshHealth: options?.forceRefreshHealth,
    });
    const portInventory = await buildPortInventory({
      config: raw.parsed,
      lines: enriched,
      ownActiveListens: this.engine.getOwnedListenKeys(),
      extraApiBinds: this.engine.getInternalApiBinds(),
      webPanelPort: this.webPanelPort,
      webPanelHost: this.webPanelHost,
      probeOs: true,
    });

    return {
      engine: this.engine.kind,
      engineDetail: this.engine.detail,
      lines: enriched,
      portInventory,
      hotReloadSupported: this.engine.hotReloadSupported,
    };
  }

  /**
   * Validates either a full candidate list of lines OR a single new/edited line merged into current lines.
   */
  public async validateCandidate(params: {
    line?: ProxyLineInput & { id?: string };
    lines?: Array<ProxyLineInput & { id?: string }>;
    excludeLineId?: string;
  }): Promise<ListenerValidationResult> {
    const raw = await this.configStore.readRaw();

    let candidateLines: Array<ProxyLineInput & { id?: string }>;
    if (params.lines) {
      candidateLines = params.lines;
    } else if (params.line) {
      const targetId = params.excludeLineId ?? params.line.id;
      const base = this.lines.filter((l) => l.id !== targetId);
      candidateLines = [...base, { ...params.line, id: targetId ?? '__candidate__' }];
    } else {
      candidateLines = [...this.lines];
    }

    return validateLinesWithOsProbe({
      candidateLines,
      existingLines: this.lines,
      config: raw.parsed,
      ownActiveListens: this.engine.getOwnedListenKeys(),
      extraApiBinds: this.engine.getInternalApiBinds(),
      webPanelPort: this.webPanelPort,
      webPanelHost: this.webPanelHost,
    });
  }

  private assertValidOrThrow(validation: ListenerValidationResult): void {
    if (validation.valid) return;
    const firstErr = validation.issues.find((i) => i.severity === 'error');
    const code =
      firstErr?.code === ERROR_CODES.PORT_IN_USE
        ? ERROR_CODES.PORT_IN_USE
        : firstErr?.code === ERROR_CODES.PORT_CONFLICT
          ? ERROR_CODES.PORT_CONFLICT
          : firstErr?.code === ERROR_CODES.INVALID_PORT
            ? ERROR_CODES.INVALID_PORT
            : ERROR_CODES.VALIDATION_FAILED;
    throw new AppError(
      422,
      code,
      firstErr?.message ?? 'Proxy listener configuration validation failed.',
      {
        issues: validation.issues,
        portInventory: validation.portInventory,
      },
    );
  }

  private async emitChangedEvent(
    action: 'created' | 'updated' | 'enabled' | 'disabled' | 'deleted',
    affectedLineId: string,
    reconcileResult: EngineReconcileResult,
    enrichedLines: ProxyLine[],
  ): Promise<void> {
    this.eventBus.recordActivity(
      'info',
      `listeners.${action}`,
      `Proxy line "${affectedLineId}" ${action} (${reconcileResult.affectedListeners.length} listener(s) updated)`,
    );
    this.eventBus.emit('config', 'listeners.changed', {
      action,
      lineId: affectedLineId,
      engine: this.engine.kind,
      hotReloaded: reconcileResult.hotReloaded,
      affectedListeners: reconcileResult.affectedListeners,
      unaffectedListeners: reconcileResult.unaffectedListeners,
      lines: enrichedLines,
    });
  }

  public async createLine(input: ProxyLineInput & { id?: string }): Promise<ListenerSaveResponse> {
    const id =
      input.id && input.id.trim() && !this.lines.some((l) => l.id === input.id?.trim())
        ? input.id.trim()
        : this.generateLineId(input.name);

    const newLine: StoredProxyLine = this.stripRuntimeFields({
      ...input,
      id,
      updatedAt: new Date().toISOString(),
    });

    const candidateLines = [...this.lines, newLine];
    const validation = await this.validateCandidate({ lines: candidateLines });
    this.assertValidOrThrow(validation);

    const prevLines = [...this.lines];
    this.lines = candidateLines;
    await this.persistToDisk(this.lines);

    let reconcileResult: EngineReconcileResult;
    try {
      reconcileResult = await this.engine.reconcile(prevLines, this.lines);
    } catch (err) {
      this.lines = prevLines;
      await this.persistToDisk(prevLines).catch(() => undefined);
      throw err;
    }
    const enriched = await this.enrichLines(this.lines, { probeHealth: true });
    const createdEnriched = enriched.find((l) => l.id === id);

    await this.emitChangedEvent('created', id, reconcileResult, enriched);

    return {
      line: createdEnriched,
      lines: enriched,
      hotReloaded: reconcileResult.hotReloaded,
      affectedListeners: reconcileResult.affectedListeners,
      unaffectedListeners: reconcileResult.unaffectedListeners,
      restartRequired: reconcileResult.restartRequired,
      message: reconcileResult.message,
    };
  }

  public async updateLine(id: string, input: ProxyLineInput): Promise<ListenerSaveResponse> {
    const idx = this.lines.findIndex((l) => l.id === id);
    if (idx === -1) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Proxy listener line "${id}" not found.`);
    }

    const updatedLine: StoredProxyLine = this.stripRuntimeFields({
      ...input,
      id,
      updatedAt: new Date().toISOString(),
    });

    const candidateLines = this.lines.map((l, i) => (i === idx ? updatedLine : l));
    const validation = await this.validateCandidate({ lines: candidateLines });
    this.assertValidOrThrow(validation);

    const prevLines = [...this.lines];
    this.lines = candidateLines;
    await this.persistToDisk(this.lines);

    let reconcileResult: EngineReconcileResult;
    try {
      reconcileResult = await this.engine.reconcile(prevLines, this.lines);
    } catch (err) {
      this.lines = prevLines;
      await this.persistToDisk(prevLines).catch(() => undefined);
      throw err;
    }
    const enriched = await this.enrichLines(this.lines, {
      probeHealth: true,
      forceRefreshHealth: true,
    });
    const updatedEnriched = enriched.find((l) => l.id === id);

    await this.emitChangedEvent('updated', id, reconcileResult, enriched);

    return {
      line: updatedEnriched,
      lines: enriched,
      hotReloaded: reconcileResult.hotReloaded,
      affectedListeners: reconcileResult.affectedListeners,
      unaffectedListeners: reconcileResult.unaffectedListeners,
      restartRequired: reconcileResult.restartRequired,
      message: reconcileResult.message,
    };
  }

  public async setLineEnabled(id: string, enabled: boolean): Promise<ListenerSaveResponse> {
    const idx = this.lines.findIndex((l) => l.id === id);
    if (idx === -1) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Proxy listener line "${id}" not found.`);
    }

    const updatedLine: StoredProxyLine = {
      ...this.lines[idx],
      enabled,
      updatedAt: new Date().toISOString(),
    };
    const candidateLines = this.lines.map((l, i) => (i === idx ? updatedLine : l));

    if (enabled) {
      const validation = await this.validateCandidate({ lines: candidateLines });
      this.assertValidOrThrow(validation);
    }

    const prevLines = [...this.lines];
    this.lines = candidateLines;
    await this.persistToDisk(this.lines);

    let reconcileResult: EngineReconcileResult;
    try {
      reconcileResult = await this.engine.reconcile(prevLines, this.lines);
    } catch (err) {
      this.lines = prevLines;
      await this.persistToDisk(prevLines).catch(() => undefined);
      throw err;
    }
    const enriched = await this.enrichLines(this.lines, { probeHealth: true });
    const targetEnriched = enriched.find((l) => l.id === id);

    await this.emitChangedEvent(
      enabled ? 'enabled' : 'disabled',
      id,
      reconcileResult,
      enriched,
    );

    return {
      line: targetEnriched,
      lines: enriched,
      hotReloaded: reconcileResult.hotReloaded,
      affectedListeners: reconcileResult.affectedListeners,
      unaffectedListeners: reconcileResult.unaffectedListeners,
      restartRequired: reconcileResult.restartRequired,
      message: reconcileResult.message,
    };
  }

  public async deleteLine(id: string): Promise<ListenerSaveResponse> {
    const idx = this.lines.findIndex((l) => l.id === id);
    if (idx === -1) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Proxy listener line "${id}" not found.`);
    }

    const prevLines = [...this.lines];
    this.lines = this.lines.filter((l) => l.id !== id);
    await this.persistToDisk(this.lines);

    let reconcileResult: EngineReconcileResult;
    try {
      reconcileResult = await this.engine.reconcile(prevLines, this.lines);
    } catch (err) {
      this.lines = prevLines;
      await this.persistToDisk(prevLines).catch(() => undefined);
      throw err;
    }
    const enriched = await this.enrichLines(this.lines, { probeHealth: true });

    await this.emitChangedEvent('deleted', id, reconcileResult, enriched);

    return {
      lines: enriched,
      hotReloaded: reconcileResult.hotReloaded,
      affectedListeners: reconcileResult.affectedListeners,
      unaffectedListeners: reconcileResult.unaffectedListeners,
      restartRequired: reconcileResult.restartRequired,
      message: reconcileResult.message,
    };
  }

  /**
   * One-shot Quick Forward Wizard apply:
   * 1. Validates ports, conflicts, and reserved roles.
   * 2. Auto-starts Gate Extra if stopped and autoStartGate !== false.
   * 3. Persists & incrementally hot-reloads via Gate Extra single-process multi-listener (with automatic rollback on failure).
   * 4. Verifies actual listener port & Minecraft SLP connectivity through the proxy port.
   */
  public async quickForward(req: QuickForwardRequest): Promise<QuickForwardResponse> {
    const trimmedHost = (req.host ?? '').trim();
    const isDomainMode = trimmedHost !== '' && trimmedHost !== '*';
    const listenHost = normalizeHost(req.listenHost ?? '0.0.0.0', '0.0.0.0');
    const listenPort = req.listenPort ?? 25565;
    const hypixel = Boolean(req.hypixelOptimization);
    const defaultName =
      req.name?.trim() ||
      (isDomainMode ? trimmedHost : `${req.targetHost}:${req.targetPort}`);

    const input: ProxyLineInput = {
      name: defaultName,
      enabled: true,
      mode: isDomainMode ? 'multi_domain' : 'multi_port',
      listenHost,
      listenPort,
      hosts: isDomainMode ? [trimmedHost] : ['*'],
      targetHost: req.targetHost.trim(),
      targetPort: req.targetPort,
      strategy: 'sequential',
      proxyProtocol: hypixel ? false : Boolean(req.proxyProtocol),
      tcpShieldRealIP: false,
      modifyVirtualHost: hypixel ? true : (req.modifyVirtualHost ?? false),
      hypixelOptimization: hypixel,
      cachePingTTL: req.cachePingTTL?.trim() || '10s',
    };

    // Validate before touching runtime state
    const validation = await this.validateCandidate({ line: input });
    this.assertValidOrThrow(validation);

    // Auto-start Gate if stopped and requested
    let gateAutoStarted = false;
    const statusBefore = await this.adapter.getStatus();
    if (
      req.autoStartGate !== false &&
      statusBefore.runtimeMode === 'managed' &&
      statusBefore.runtimeState === 'stopped'
    ) {
      await this.adapter.start();
      gateAutoStarted = true;
    }

    // Create + persist + incrementally reconcile (auto-rolls back on reconcile error)
    const saved = await this.createLine(input);
    const createdLine = saved.line ?? saved.lines[saved.lines.length - 1];
    if (!createdLine) {
      throw new AppError(500, ERROR_CODES.INTERNAL_ERROR, 'Failed to resolve created listener line.');
    }

    // Verify actual listening socket & Minecraft SLP connectivity through the new listener
    const probeHost = listenHost === '0.0.0.0' || listenHost === '::' ? '127.0.0.1' : listenHost;
    const occ = await probePortOccupancy(probeHost, listenPort);
    const listenerActive = occ.inUse || createdLine.runtimeStatus === 'active';

    let verification = null;
    let diagnostics: NetworkDiagnosticReport | null = null;
    if (req.verifyConnection !== false) {
      verification = await probeMinecraftServer({
        address: formatListenAddress(probeHost, listenPort),
        virtualHost: isDomainMode ? trimmedHost : undefined,
        timeoutMs: 3000,
      }).catch(() => null);

      diagnostics = await this.runDiagnostics({
        target: formatListenAddress(req.targetHost.trim(), req.targetPort),
        listen: formatListenAddress(listenHost, listenPort),
        virtualHost: isDomainMode ? trimmedHost : undefined,
        hypixelOptimization: hypixel,
        samples: 3,
      }).catch(() => null);
    }

    const displayHost = isDomainMode
      ? trimmedHost
      : listenHost === '0.0.0.0' || listenHost === '::'
        ? '<server-ip>'
        : listenHost;
    const connectAddress = listenPort === 25565 ? displayHost : `${displayHost}:${listenPort}`;

    return {
      line: createdLine,
      lines: saved.lines,
      gateAutoStarted,
      hotReloaded: saved.hotReloaded,
      affectedListeners: saved.affectedListeners,
      unaffectedListeners: saved.unaffectedListeners,
      listenerActive,
      verification,
      diagnostics,
      connectAddress,
      message: saved.message,
    };
  }

  /**
   * Runs real segmented network diagnostics: uses Gate Extra's native
   * POST /extra/v1/diagnostics when running, otherwise falls back cleanly
   * to real host-side DNS/SRV/TCP/SLP probing.
   */
  public async runDiagnostics(
    req: NetworkDiagnosticRequest,
    remoteClient?: GateRpcClient | null,
  ): Promise<NetworkDiagnosticReport> {
    if (remoteClient) {
      return remoteClient.runExtraDiagnostics(req);
    }

    const raw = await this.configStore.readRaw().catch(() => null);
    const apiBind = raw?.parsed.api?.bind || '127.0.0.1:9090';
    const apiAuth = raw?.parsed.extra?.apiAuth;
    const authToken = apiAuth?.enabled && apiAuth.token ? apiAuth.token : undefined;
    const status = await this.adapter.getStatus().catch(() => null);

    if (status?.runtimeState === 'running' && status.gateApi.connected) {
      try {
        const rpc = new GateRpcClient(status.gateApi.bind || apiBind, 15000, authToken);
        return await rpc.runExtraDiagnostics(req);
      } catch {
        // Fall back to host-side diagnostics (e.g. stock Gate without /extra/v1/diagnostics)
      }
    }

    return runHostNetworkDiagnostics(req);
  }

  public async runLineDiagnostics(id: string, samples = 4): Promise<NetworkDiagnosticReport> {
    const line = this.lines.find((l) => l.id === id);
    if (!line) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Proxy listener line "${id}" not found.`);
    }
    const domain = line.hosts.find((h) => h && h !== '*');
    return this.runDiagnostics({
      target: formatListenAddress(line.targetHost, line.targetPort),
      listen: formatListenAddress(line.listenHost, line.listenPort),
      virtualHost: domain,
      hypixelOptimization: Boolean(line.hypixelOptimization),
      samples,
    });
  }
}
