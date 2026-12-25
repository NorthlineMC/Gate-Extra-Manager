import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import {
  DEFAULT_GATE_API_BIND,
  DEFAULT_GATE_BIND,
  ERROR_CODES,
  classifyConfigDiff,
  type BackendHealth,
  type BackendServer,
  type BinaryInfo,
  type ConfigDiffResult,
  type GateConfig,
  type LiteBackendHealth,
  type MessageDeliveryType,
  type MetricPoint,
  type MetricsRange,
  type MetricsResponse,
  type OnlinePlayer,
  type PingRequest,
  type PingResult,
  type PlayerBroadcastResponse,
  type PlayerKickResponse,
  type PlayerMessageResponse,
  type PlayersResponse,
  type PlayerTransferResponse,
  type ProxyMode,
  type RoutingState,
  type RuntimeActionResponse,
  type RuntimeCapabilities,
  type RuntimeMode,
  type RuntimeState,
  type SystemStatus,
} from '@gate-manager/shared';
import {
  detectGateBinary,
  mapNodeArchToGoArch,
  mapNodePlatformToGoOs,
} from '../services/binary-manager.js';
import type { ConfigStore } from '../services/config-store.js';
import type { EventBus } from '../services/event-bus.js';
import {
  GateRpcClient,
  GateRpcError,
  type GateExtraListenersResponse,
  type GateRpcStatusResponse,
} from '../services/gate-rpc-client.js';
import type { LogBuffer } from '../services/log-buffer.js';
import {
  clearProcessMetricsCache,
  sampleProcessMetrics,
} from '../services/process-metrics.js';
import { probeMinecraftServer } from '../services/slp-prober.js';
import { AppError } from '../utils/errors.js';
import type { IGateRuntimeAdapter, PlayerQuery, RemoteValidationCheck } from './types.js';

const execFileAsync = promisify(execFile);

export interface LiveAdapterOptions {
  enableBackgroundTimers?: boolean;
}

function normalizeGateVersion(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.startsWith('v') ? trimmed : `v${trimmed}`;
}

export class LiveRuntimeAdapter implements IGateRuntimeAdapter {
  private readonly configStore: ConfigStore;
  private readonly logBuffer: LogBuffer;
  private readonly eventBus: EventBus;
  private readonly enableBackgroundTimers: boolean;

  private child: ChildProcess | null = null;
  private runtimeState: RuntimeState = 'stopped';
  private startedAt: Date | null = null;
  private lastReloadAt: string | null = null;
  private restartRequired = false;
  private gateVersion: string | null = null;
  private runningConfig: GateConfig | null = null;
  private intentionalStop = false;
  private autoRestartTimer: NodeJS.Timeout | null = null;

  private binaryInfo: BinaryInfo = {
    found: false,
    path: null,
    version: null,
    os: mapNodePlatformToGoOs(),
    arch: mapNodeArchToGoArch(),
    error: '',
  };

  private backendHealth = new Map<string, BackendHealth>();
  private metricsHistory: MetricPoint[] = [];
  private peakPlayers24h = 0;
  private lastKnownOnlinePlayers: number | null = null;
  private lastKnownActiveConnections: number | null = null;
  private lastKnownProxyMode: ProxyMode | null = null;
  private lastCpuPercent: number | null = null;
  private lastMemoryMB: number | null = null;
  private lastIngressBytesPerSec: number | null = null;
  private lastEgressBytesPerSec: number | null = null;
  private prevTrafficSnapshot: { ingress: number; egress: number; atMs: number } | null = null;
  private hasExtraTrafficTelemetry = false;
  private apiConnected = false;
  private lastExternalProbeAt = 0;
  private metricTickInFlight = false;

  private lastPlayerServerMap = new Map<string, string>();
  private lastPlayerUsernameMap = new Map<string, string>();

  private metricsTimer: NodeJS.Timeout | null = null;
  private probeTimer: NodeJS.Timeout | null = null;

  constructor(
    configStore: ConfigStore,
    logBuffer: LogBuffer,
    eventBus: EventBus,
    options: LiveAdapterOptions = {},
  ) {
    this.configStore = configStore;
    this.logBuffer = logBuffer;
    this.eventBus = eventBus;
    this.enableBackgroundTimers = options.enableBackgroundTimers ?? true;
  }

  public get mode(): RuntimeMode {
    return this.configStore.getStoredManagerSettings().runtimeMode;
  }

  public async init(): Promise<void> {
    await this.syncRuntimeModeState(true);

    if (this.enableBackgroundTimers) {
      this.startTimers();
      void this.probeAllBackends().catch(() => undefined);
    }
  }

  public async onSettingsUpdated(): Promise<void> {
    await this.syncRuntimeModeState(false);

    if (this.enableBackgroundTimers) {
      this.startTimers();
    }
  }

  private async syncRuntimeModeState(isInit: boolean): Promise<void> {
    const settings = this.configStore.getStoredManagerSettings();

    if (settings.runtimeMode === 'external') {
      // If we were managing a local Gate child process, stop it cleanly before switching to external mode
      if (this.child && this.child.pid) {
        await this.stopManagedProcess(5000);
      }
      this.startedAt = null;
      this.lastCpuPercent = null;
      this.lastMemoryMB = null;
      this.runningConfig = null;
      this.restartRequired = false;
      await this.probeExternalStatus();
      return;
    }

    // Managed mode: detect local binary
    const detected = await detectGateBinary({
      customPath: settings.gateBinaryPath || undefined,
      binDir: this.configStore.binDir,
      workingDir: settings.workingDir,
    });

    // Guard against Windows file-locking false negatives while the exact same binary is running
    if (
      !detected.found &&
      this.child &&
      this.runtimeState === 'running' &&
      this.binaryInfo.found &&
      this.binaryInfo.path
    ) {
      // Keep the verified binaryInfo for the actively running process
    } else {
      this.binaryInfo = detected;
    }

    if (this.binaryInfo.found) {
      this.gateVersion = normalizeGateVersion(this.binaryInfo.version) ?? this.gateVersion;
      if (!this.child && (this.runtimeState === 'binary_not_found' || this.runtimeState === 'running')) {
        this.runtimeState = 'stopped';
        this.runningConfig = null;
        this.restartRequired = false;
        this.apiConnected = false;
        this.lastKnownOnlinePlayers = null;
        this.lastKnownActiveConnections = null;
        this.lastKnownProxyMode = null;
      }
    } else if (!this.child) {
      this.runtimeState = 'binary_not_found';
      this.gateVersion = null;
      this.runningConfig = null;
      this.restartRequired = false;
      this.apiConnected = false;
      this.lastKnownOnlinePlayers = null;
      this.lastKnownActiveConnections = null;
      this.lastKnownProxyMode = null;
    }

    if (isInit && settings.autoStart && this.binaryInfo.found) {
      await this.start().catch((err) => {
        this.logBuffer.emit('ERROR', 'manager', 'Auto-start of Gate process failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }

  public async dispose(): Promise<void> {
    this.stopTimers();
    if (this.autoRestartTimer) {
      clearTimeout(this.autoRestartTimer);
      this.autoRestartTimer = null;
    }
    if (this.child && this.child.pid) {
      await this.stopManagedProcess(5000).catch(() => undefined);
    }
    clearProcessMetricsCache();
  }

  private getRpcClient(cfg?: GateConfig | null): GateRpcClient | null {
    const settings = this.configStore.getStoredManagerSettings();
    const effective = cfg ?? this.runningConfig;
    const apiAuth = effective?.extra?.apiAuth;
    const authToken = apiAuth?.enabled && apiAuth.token ? apiAuth.token : undefined;

    if (settings.runtimeMode === 'external') {
      const bind =
        settings.externalApiBind.trim() ||
        cfg?.api?.bind ||
        this.runningConfig?.api?.bind ||
        DEFAULT_GATE_API_BIND;
      return new GateRpcClient(bind, 3500, authToken);
    }

    if (!effective?.api?.enabled) return null;
    const bind = effective.api.bind ?? DEFAULT_GATE_API_BIND;
    return new GateRpcClient(bind, 3500, authToken);
  }

  private applyRpcStatus(st: GateRpcStatusResponse): void {
    const normalizedVersion = normalizeGateVersion(st.version);
    if (normalizedVersion) {
      this.gateVersion = normalizedVersion;
    }

    if (st.mode === 'PROXY_MODE_LITE') {
      this.lastKnownProxyMode = 'lite';
      const conns = st.lite?.connections ?? 0;
      this.lastKnownActiveConnections = conns;
      this.lastKnownOnlinePlayers = 0;
      if (conns > this.peakPlayers24h) {
        this.peakPlayers24h = conns;
      }
    } else {
      this.lastKnownProxyMode = 'proxy';
      const players = st.classic?.players ?? 0;
      this.lastKnownOnlinePlayers = players;
      this.lastKnownActiveConnections = players;
      if (players > this.peakPlayers24h) {
        this.peakPlayers24h = players;
      }
    }
  }

  private async probeExternalStatus(): Promise<void> {
    this.lastExternalProbeAt = Date.now();
    const raw = await this.configStore.readRaw();
    const rpc = this.getRpcClient(raw.parsed);
    if (!rpc) {
      this.apiConnected = false;
      this.runtimeState = 'stopped';
      this.gateVersion = null;
      this.lastKnownOnlinePlayers = null;
      this.lastKnownActiveConnections = null;
      this.lastKnownProxyMode = null;
      return;
    }

    try {
      const prevProxyMode = this.lastKnownProxyMode;
      const st = await rpc.getStatus();
      this.apiConnected = true;
      this.runtimeState = 'running';
      this.applyRpcStatus(st);
      if (!this.runningConfig || (prevProxyMode !== null && prevProxyMode !== this.lastKnownProxyMode)) {
        this.runningConfig = structuredClone(raw.parsed);
        this.restartRequired = false;
      }
    } catch {
      this.apiConnected = false;
      this.runtimeState = 'stopped';
      this.gateVersion = null;
      this.lastKnownOnlinePlayers = null;
      this.lastKnownActiveConnections = null;
      this.lastKnownProxyMode = null;
    }
  }

  private startTimers(): void {
    this.stopTimers();

    this.metricsTimer = setInterval(() => {
      void this.collectLiveMetricTick();
    }, 2000);
    this.metricsTimer.unref();

    const intervalSec = Math.max(
      3,
      this.configStore.getStoredManagerSettings().slpProbeIntervalSec || 15,
    );
    this.probeTimer = setInterval(() => {
      void this.probeAllBackends();
    }, intervalSec * 1000);
    this.probeTimer.unref();
  }

  private stopTimers(): void {
    if (this.metricsTimer) {
      clearInterval(this.metricsTimer);
      this.metricsTimer = null;
    }
    if (this.probeTimer) {
      clearInterval(this.probeTimer);
      this.probeTimer = null;
    }
  }

  private async collectLiveMetricTick(): Promise<void> {
    if (this.metricTickInFlight) return;
    this.metricTickInFlight = true;

    try {
      const currentMode = this.mode;
      const prevOnlineCount = this.lastKnownOnlinePlayers;
      const prevState = this.runtimeState;
      const prevConnected = this.apiConnected;

      if (currentMode === 'external') {
        await this.probeExternalStatus();
        this.lastCpuPercent = null;
        this.lastMemoryMB = null;

        if (prevState !== this.runtimeState || prevConnected !== this.apiConnected) {
          this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());
        }
      } else if (this.runtimeState === 'running' && this.child?.pid) {
        const rpc = this.getRpcClient();
        const [rpcOk, procMetrics] = await Promise.all([
          rpc
            ? rpc
                .getStatus()
                .then((st) => {
                  this.apiConnected = true;
                  this.applyRpcStatus(st);
                  return true;
                })
                .catch(() => {
                  this.apiConnected = false;
                  this.lastKnownOnlinePlayers = null;
                  this.lastKnownActiveConnections = null;
                  return false;
                })
            : Promise.resolve(false),
          sampleProcessMetrics(this.child.pid),
        ]);

        if (!rpc) {
          this.apiConnected = false;
          this.lastKnownOnlinePlayers = null;
          this.lastKnownActiveConnections = null;
        }

        this.lastCpuPercent = procMetrics.cpuPercent;
        this.lastMemoryMB = procMetrics.memoryMB;

        // Sample real byte throughput counters from Gate Extra when available
        const extraSnap = rpcOk ? await this.getExtraListenersStatus() : null;
        if (
          extraSnap &&
          typeof extraSnap.totalIngressBytes === 'number' &&
          typeof extraSnap.totalEgressBytes === 'number'
        ) {
          this.hasExtraTrafficTelemetry = true;
          const nowMs = Date.now();
          if (this.prevTrafficSnapshot && nowMs > this.prevTrafficSnapshot.atMs) {
            const dtSec = (nowMs - this.prevTrafficSnapshot.atMs) / 1000;
            const dIn = Math.max(0, extraSnap.totalIngressBytes - this.prevTrafficSnapshot.ingress);
            const dOut = Math.max(0, extraSnap.totalEgressBytes - this.prevTrafficSnapshot.egress);
            this.lastIngressBytesPerSec = Math.round(dIn / dtSec);
            this.lastEgressBytesPerSec = Math.round(dOut / dtSec);
          } else {
            this.lastIngressBytesPerSec = 0;
            this.lastEgressBytesPerSec = 0;
          }
          this.prevTrafficSnapshot = {
            ingress: extraSnap.totalIngressBytes,
            egress: extraSnap.totalEgressBytes,
            atMs: nowMs,
          };
        } else {
          this.hasExtraTrafficTelemetry = false;
          this.prevTrafficSnapshot = null;
          this.lastIngressBytesPerSec = null;
          this.lastEgressBytesPerSec = null;
        }

        if (prevConnected !== this.apiConnected) {
          this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());
        }

        // If Classic player count changed while API is connected, emit a live player.snapshot event
        if (
          rpcOk &&
          this.lastKnownProxyMode !== 'lite' &&
          this.lastKnownOnlinePlayers !== null &&
          prevOnlineCount !== this.lastKnownOnlinePlayers
        ) {
          void this.getPlayers()
            .then((res) => {
              if (res.supported) {
                this.eventBus.emit('players', 'player.snapshot', {
                  supported: true,
                  players: res.players,
                });
              }
            })
            .catch(() => undefined);
        }
      } else {
        this.apiConnected = false;
        this.lastKnownOnlinePlayers = null;
        this.lastKnownActiveConnections = null;
        this.lastCpuPercent = null;
        this.lastMemoryMB = null;
        this.lastIngressBytesPerSec = null;
        this.lastEgressBytesPerSec = null;
        this.prevTrafficSnapshot = null;
        this.hasExtraTrafficTelemetry = false;
      }

      const point: MetricPoint = {
        timestamp: new Date().toISOString(),
        onlinePlayers: this.runtimeState === 'running' && this.apiConnected ? this.lastKnownOnlinePlayers : null,
        activeConnections:
          this.runtimeState === 'running' && this.apiConnected ? this.lastKnownActiveConnections : null,
        connectionsPerSec: null,
        ingressBytesPerSec:
          this.runtimeState === 'running' && this.apiConnected ? this.lastIngressBytesPerSec : null,
        egressBytesPerSec:
          this.runtimeState === 'running' && this.apiConnected ? this.lastEgressBytesPerSec : null,
        cpuPercent: currentMode === 'managed' && this.runtimeState === 'running' ? this.lastCpuPercent : null,
        memoryMB: currentMode === 'managed' && this.runtimeState === 'running' ? this.lastMemoryMB : null,
      };

      this.metricsHistory.push(point);
      if (this.metricsHistory.length > 1500) {
        this.metricsHistory.splice(0, this.metricsHistory.length - 1500);
      }
      this.eventBus.emit('metrics', 'metrics.tick', point);
    } finally {
      this.metricTickInFlight = false;
    }
  }

  private async probeAllBackends(): Promise<void> {
    const raw = await this.configStore.readRaw();
    const servers = raw.parsed.config?.servers ?? {};
    const liteRoutes = this.configStore.extractLiteRoutes(raw.parsed);

    const targets: Array<{ serverName?: string; address: string }> = [];
    const seen = new Set<string>();

    for (const [name, address] of Object.entries(servers)) {
      if (!seen.has(address)) {
        seen.add(address);
        targets.push({ serverName: name, address });
      }
    }
    for (const route of liteRoutes) {
      for (const address of route.backend) {
        if (!seen.has(address)) {
          seen.add(address);
          targets.push({ address });
        }
      }
    }

    const concurrency = 8;
    for (let i = 0; i < targets.length; i += concurrency) {
      const batch = targets.slice(i, i + concurrency);
      await Promise.all(
        batch.map(async (item) => {
          const result = await probeMinecraftServer({ address: item.address, timeoutMs: 3000 });
          const health: BackendHealth = {
            status: result.status,
            latencyMs: result.latencyMs,
            onlinePlayers: result.onlinePlayers,
            maxPlayers: result.maxPlayers,
            versionName: result.versionName,
            protocol: result.protocol,
            motd: result.motd,
            checkedAt: result.checkedAt,
            error: result.error,
          };
          this.backendHealth.set(item.address, health);
          this.eventBus.emit('health', 'server.health', {
            ...(item.serverName ? { serverName: item.serverName } : {}),
            address: item.address,
            health,
          });
        }),
      );
    }
  }

  public getRunningConfig(): GateConfig | null {
    return this.runningConfig ? structuredClone(this.runningConfig) : null;
  }

  public isRunning(): boolean {
    return this.runtimeState === 'running';
  }

  public getRunningApiBind(): string | null {
    const settings = this.configStore.getStoredManagerSettings();
    if (settings.runtimeMode === 'external') {
      return (
        settings.externalApiBind.trim() ||
        this.runningConfig?.api?.bind ||
        DEFAULT_GATE_API_BIND
      );
    }
    if (this.runtimeState !== 'running') return null;
    const effective = this.runningConfig;
    if (!effective?.api?.enabled) return null;
    return effective.api.bind ?? DEFAULT_GATE_API_BIND;
  }

  public getRunningBinaryPath(): string | null {
    return this.binaryInfo.found ? this.binaryInfo.path : null;
  }

  public async applyExtraListeners(
    listeners: Array<Record<string, unknown>>,
  ): Promise<{ applied: boolean; version?: string; warnings?: string[] }> {
    if (this.runtimeState !== 'running') {
      return { applied: false };
    }
    const raw = await this.configStore.readRaw();
    const rpc = this.getRpcClient(this.runningConfig ?? raw.parsed);
    if (!rpc) {
      return { applied: false };
    }

    const liveCfg = await rpc.getConfig();
    const res = await rpc.applyConfig({
      mergePatch: JSON.stringify({ extra: { listeners } }),
      persist: false,
      ifMatch: liveCfg.version,
    });

    if (this.runningConfig) {
      const nextRunning = structuredClone(this.runningConfig) as Record<string, unknown>;
      if (listeners.length > 0) {
        nextRunning.extra = {
          ...(typeof nextRunning.extra === 'object' && nextRunning.extra !== null
            ? (nextRunning.extra as Record<string, unknown>)
            : {}),
          listeners: structuredClone(listeners),
        };
      } else if (typeof nextRunning.extra === 'object' && nextRunning.extra !== null) {
        const extraObj = { ...(nextRunning.extra as Record<string, unknown>) };
        delete extraObj.listeners;
        if (Object.keys(extraObj).length === 0) {
          delete nextRunning.extra;
        } else {
          nextRunning.extra = extraObj;
        }
      }
      this.runningConfig = nextRunning as GateConfig;
    }

    this.lastReloadAt = new Date().toISOString();
    return {
      applied: true,
      version: res.version,
      warnings: res.warnings,
    };
  }

  public async getExtraListenersStatus(): Promise<GateExtraListenersResponse | null> {
    if (this.runtimeState !== 'running') {
      return null;
    }
    const raw = await this.configStore.readRaw();
    const rpc = this.getRpcClient(this.runningConfig ?? raw.parsed);
    if (!rpc) {
      return null;
    }
    try {
      return await rpc.getExtraListeners();
    } catch {
      return null;
    }
  }

  public async start(): Promise<RuntimeActionResponse> {
    if (this.mode === 'external') {
      throw new AppError(
        501,
        ERROR_CODES.UNSUPPORTED_IN_MODE,
        'Gate process lifecycle is externally managed in External mode.',
      );
    }

    if (this.runtimeState === 'running' || this.runtimeState === 'starting') {
      throw new AppError(409, ERROR_CODES.ALREADY_EXISTS, 'Gate process is already running.');
    }

    const t0 = Date.now();
    const settings = this.configStore.getStoredManagerSettings();
    const binary = await detectGateBinary({
      customPath: settings.gateBinaryPath || undefined,
      binDir: this.configStore.binDir,
      workingDir: settings.workingDir,
    });
    this.binaryInfo = binary;

    if (!binary.found || !binary.path) {
      this.runtimeState = 'binary_not_found';
      this.gateVersion = null;
      throw new AppError(
        503,
        ERROR_CODES.BINARY_NOT_FOUND,
        binary.error || 'Gate binary not found. Configure gateBinaryPath or install Gate in Settings.',
      );
    }

    const raw = await this.configStore.readRaw();
    this.runningConfig = structuredClone(raw.parsed);
    this.gateVersion = normalizeGateVersion(binary.version);
    this.intentionalStop = false;
    this.apiConnected = false;
    this.lastCpuPercent = null;
    this.lastMemoryMB = null;
    this.runtimeState = 'starting';
    this.eventBus.emit('runtime', 'runtime.status', { runtimeState: 'starting' });

    // Ensure spawn cwd actually exists (Node.js throws cryptic `spawn <bin> ENOENT` when cwd is missing)
    let spawnCwd = settings.workingDir?.trim() || this.configStore.dataDir;
    try {
      const st = await fs.stat(spawnCwd);
      if (!st.isDirectory()) {
        throw new Error('not a directory');
      }
    } catch {
      this.logBuffer.emit(
        'WARN',
        'manager',
        `Configured workingDir "${spawnCwd}" does not exist; falling back to dataDir "${this.configStore.dataDir}"`,
      );
      spawnCwd = this.configStore.dataDir;
      await fs.mkdir(spawnCwd, { recursive: true });
    }

    const args = ['-c', this.configStore.getConfigPath(), ...settings.extraArgs];
    const child = spawn(binary.path, args, {
      cwd: spawnCwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // On POSIX, spawn in its own process group so SIGTERM/SIGKILL reaches any child processes with 0 orphans
      detached: process.platform !== 'win32',
    });

    this.child = child;
    const startupStderr: string[] = [];
    this.wireStreamLogs(child.stdout, 'gate');
    this.wireStreamLogs(child.stderr, 'gate', (line) => {
      if (startupStderr.length < 12) {
        startupStderr.push(line);
      }
    });

    const initialMetricsPromise = child.pid
      ? sampleProcessMetrics(child.pid)
      : Promise.resolve({ cpuPercent: null, memoryMB: null });

    // Verify child stays alive and (when API is enabled) becomes reachable before marking running
    const startupOutcome = await new Promise<{ ok: true } | { ok: false; reason: string }>(
      (resolve) => {
        let settled = false;
        let pollTimer: NodeJS.Timeout | null = null;

        const finish = (res: { ok: true } | { ok: false; reason: string }) => {
          if (settled) return;
          settled = true;
          clearTimeout(overallTimer);
          if (pollTimer) clearInterval(pollTimer);
          child.off('error', onStartupError);
          child.off('exit', onStartupExit);
          resolve(res);
        };

        const onStartupError = (err: Error) => {
          const code = (err as NodeJS.ErrnoException).code;
          const extraHint =
            code === 'ENOENT'
              ? ` (binary="${binary.path}", cwd="${spawnCwd}" — check binary exists, has +x permission, and dynamic loader glibc is present)`
              : '';
          finish({ ok: false, reason: `Failed to spawn Gate process: ${err.message}${extraHint}` });
        };

        const onStartupExit = (code: number | null, signal: NodeJS.Signals | null) => {
          const hint = startupStderr.slice(-3).join(' | ');
          finish({
            ok: false,
            reason: `Gate exited during startup (code=${code ?? 'null'}, signal=${signal ?? 'none'})${hint ? `: ${hint}` : ''}`,
          });
        };

        child.once('error', onStartupError);
        child.once('exit', onStartupExit);

        const rpc = raw.parsed.api?.enabled ? this.getRpcClient(raw.parsed) : null;
        if (rpc) {
          let polling = false;
          const pollOnce = async () => {
            if (settled || polling) return;
            polling = true;
            try {
              const st = await rpc.getStatus();
              if (settled) return;
              this.apiConnected = true;
              this.applyRpcStatus(st);
              finish({ ok: true });
            } catch {
              // Gate is still binding its HTTP API socket
            } finally {
              polling = false;
            }
          };
          pollTimer = setInterval(() => void pollOnce(), 120);
          void pollOnce();
        }

        const waitMs = rpc ? 3000 : 400;
        const overallTimer = setTimeout(() => {
          if (child.exitCode !== null) {
            onStartupExit(child.exitCode, child.signalCode);
          } else {
            finish({ ok: true });
          }
        }, waitMs);
      },
    );

    if (!startupOutcome.ok) {
      if (child.pid) clearProcessMetricsCache(child.pid);
      this.child = null;
      this.runningConfig = null;
      this.startedAt = null;
      this.apiConnected = false;
      this.lastKnownOnlinePlayers = null;
      this.lastKnownActiveConnections = null;
      this.lastKnownProxyMode = null;
      this.lastCpuPercent = null;
      this.lastMemoryMB = null;
      this.runtimeState = 'error';

      this.logBuffer.emit('ERROR', 'manager', startupOutcome.reason);
      this.eventBus.recordActivity('error', 'runtime.error', startupOutcome.reason);
      this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());

      throw new AppError(500, ERROR_CODES.GATE_UNAVAILABLE, startupOutcome.reason);
    }

    // Attach ongoing process supervision handlers after confirmed startup
    child.once('error', (err) => {
      if (child.pid) clearProcessMetricsCache(child.pid);
      this.runtimeState = 'error';
      this.child = null;
      this.runningConfig = null;
      this.startedAt = null;
      this.apiConnected = false;
      this.lastKnownOnlinePlayers = null;
      this.lastKnownActiveConnections = null;
      this.lastKnownProxyMode = null;
      this.lastCpuPercent = null;
      this.lastMemoryMB = null;
      this.logBuffer.emit('ERROR', 'manager', `Gate process error: ${err.message}`);
      this.eventBus.recordActivity('error', 'runtime.error', `Gate process error: ${err.message}`);
      void this.getStatus().then((st) => this.eventBus.emit('runtime', 'runtime.status', st));
    });

    child.once('exit', (code, signal) => {
      const wasIntentional = this.intentionalStop;
      if (child.pid) clearProcessMetricsCache(child.pid);
      this.child = null;
      this.runningConfig = null;
      this.startedAt = null;
      this.apiConnected = false;
      this.lastKnownOnlinePlayers = null;
      this.lastKnownActiveConnections = null;
      this.lastKnownProxyMode = null;
      this.lastCpuPercent = null;
      this.lastMemoryMB = null;
      this.restartRequired = false;
      this.runtimeState = wasIntentional || code === 0 ? 'stopped' : 'error';

      this.logBuffer.emit(
        wasIntentional ? 'INFO' : 'ERROR',
        'manager',
        `Gate process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})`,
      );
      this.eventBus.recordActivity(
        wasIntentional ? 'info' : 'error',
        'runtime.exited',
        `Gate process exited (code=${code ?? 'null'})`,
      );
      void this.getStatus().then((st) => this.eventBus.emit('runtime', 'runtime.status', st));

      const currentSettings = this.configStore.getStoredManagerSettings();
      if (!wasIntentional && currentSettings.runtimeMode === 'managed' && currentSettings.autoRestart) {
        this.autoRestartTimer = setTimeout(() => {
          void this.start().catch(() => undefined);
        }, currentSettings.restartDelayMs || 3000);
        this.autoRestartTimer.unref();
      }
    });

    this.runtimeState = 'running';
    this.startedAt = new Date();
    this.restartRequired = false;

    // Populate real initial OS metrics (WorkingSet / RSS + CPU%)
    const firstSample = await initialMetricsPromise;
    if (firstSample.memoryMB !== null) {
      this.lastMemoryMB = firstSample.memoryMB;
    }
    if (firstSample.cpuPercent !== null) {
      this.lastCpuPercent = firstSample.cpuPercent;
    } else if (child.pid && child.exitCode === null) {
      const secondSample = await sampleProcessMetrics(child.pid);
      if (secondSample.memoryMB !== null) this.lastMemoryMB = secondSample.memoryMB;
      if (secondSample.cpuPercent !== null) this.lastCpuPercent = secondSample.cpuPercent;
    }

    this.logBuffer.emit('INFO', 'manager', `Spawned Gate process (PID ${child.pid ?? 0})`, {
      binary: binary.path,
      configPath: this.configStore.getDisplayConfigPath(),
    });
    this.eventBus.recordActivity('info', 'runtime.started', `Gate started (PID ${child.pid ?? 0})`);
    this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());

    return {
      action: 'start',
      runtimeState: this.runtimeState,
      durationMs: Math.max(1, Date.now() - t0),
      hotReloadable: false,
      restartRequired: false,
      message: `Gate process started (PID ${child.pid ?? 0})`,
    };
  }

  private wireStreamLogs(
    stream: NodeJS.ReadableStream | null,
    defaultLogger: string,
    onLine?: (line: string) => void,
  ): void {
    if (!stream) return;
    let remainder = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      const combined = remainder + chunk;
      const lines = combined.split(/\r?\n/);
      remainder = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) {
          const entry = this.logBuffer.pushRawLine(line, defaultLogger);
          if (onLine && entry) onLine(entry.message || entry.raw);
        }
      }
    });
    stream.on('end', () => {
      if (remainder.trim()) {
        const entry = this.logBuffer.pushRawLine(remainder, defaultLogger);
        if (onLine && entry) onLine(entry.message || entry.raw);
        remainder = '';
      }
    });
  }

  private async stopManagedProcess(gracefulTimeoutMs: number): Promise<boolean> {
    if (this.autoRestartTimer) {
      clearTimeout(this.autoRestartTimer);
      this.autoRestartTimer = null;
    }

    const proc = this.child;
    if (!proc || !proc.pid) {
      this.child = null;
      this.runningConfig = null;
      this.startedAt = null;
      this.apiConnected = false;
      this.lastKnownOnlinePlayers = null;
      this.lastKnownActiveConnections = null;
      this.lastKnownProxyMode = null;
      this.lastCpuPercent = null;
      this.lastMemoryMB = null;
      this.restartRequired = false;
      this.runtimeState = this.binaryInfo.found ? 'stopped' : 'binary_not_found';
      return true;
    }

    this.intentionalStop = true;
    this.runtimeState = 'stopping';
    this.eventBus.emit('runtime', 'runtime.status', { runtimeState: 'stopping' });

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

    // Verified against real Gate on Windows & POSIX:
    // On POSIX, signal the entire process group (-pid) first so zero child processes are orphaned.
    const signalPosixGroup = (sig: NodeJS.Signals) => {
      try {
        process.kill(-pid, sig);
      } catch {
        try {
          proc.kill(sig);
        } catch {
          // Process may have already exited
        }
      }
    };

    if (process.platform !== 'win32') {
      signalPosixGroup('SIGTERM');
    } else {
      try {
        proc.kill('SIGTERM');
      } catch {
        // Process may have already exited
      }
    }

    const exitedCleanly = await waitForExit(gracefulTimeoutMs);
    if (!exitedCleanly) {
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

    clearProcessMetricsCache(pid);
    this.child = null;
    this.runningConfig = null;
    this.startedAt = null;
    this.apiConnected = false;
    this.lastKnownOnlinePlayers = null;
    this.lastKnownActiveConnections = null;
    this.lastKnownProxyMode = null;
    this.lastCpuPercent = null;
    this.lastMemoryMB = null;
    this.restartRequired = false;
    this.runtimeState = this.binaryInfo.found ? 'stopped' : 'binary_not_found';
    return exitedCleanly;
  }

  public async stop(gracefulTimeoutMs = 5000): Promise<RuntimeActionResponse> {
    if (this.mode === 'external') {
      throw new AppError(
        501,
        ERROR_CODES.UNSUPPORTED_IN_MODE,
        'Gate process lifecycle is externally managed in External mode.',
      );
    }

    const t0 = Date.now();
    const hadProcess = Boolean(this.child?.pid);
    const exitedCleanly = await this.stopManagedProcess(gracefulTimeoutMs);
    this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());

    return {
      action: 'stop',
      runtimeState: this.runtimeState,
      durationMs: Math.max(1, Date.now() - t0),
      hotReloadable: false,
      restartRequired: false,
      message: !hadProcess
        ? 'Gate process is already stopped'
        : exitedCleanly
          ? 'Gate process stopped gracefully'
          : 'Gate process force-stopped after timeout',
    };
  }

  public async restart(): Promise<RuntimeActionResponse> {
    if (this.mode === 'external') {
      throw new AppError(
        501,
        ERROR_CODES.UNSUPPORTED_IN_MODE,
        'Gate process lifecycle is externally managed in External mode.',
      );
    }

    const t0 = Date.now();
    await this.stop(5000);
    const started = await this.start();
    return {
      ...started,
      action: 'restart',
      durationMs: Math.max(1, Date.now() - t0),
      message: 'Gate process restarted successfully',
    };
  }

  public async reload(): Promise<RuntimeActionResponse> {
    const t0 = Date.now();
    if (this.mode === 'external' && this.runtimeState !== 'running') {
      await this.probeExternalStatus();
    }

    if (this.runtimeState !== 'running') {
      throw new AppError(
        503,
        this.mode === 'managed' ? ERROR_CODES.GATE_STOPPED : ERROR_CODES.GATE_UNAVAILABLE,
        this.mode === 'managed'
          ? 'Gate process is not running.'
          : 'External Gate API is unreachable.',
      );
    }

    const raw = await this.configStore.readRaw();
    const diff = classifyConfigDiff(this.runningConfig, raw.parsed);

    if (!diff.changed) {
      this.lastReloadAt = new Date().toISOString();
      return {
        action: 'reload',
        runtimeState: 'running',
        durationMs: Math.max(1, Date.now() - t0),
        hotReloadable: true,
        restartRequired: false,
        message: 'Configuration is already up to date',
      };
    }

    const onlyExtraListenersChanged =
      diff.changed &&
      diff.changedPaths.length > 0 &&
      diff.changedPaths.every((p) => p === 'extra' || p === 'extra.listeners' || p.startsWith('extra.listeners.'));

    if (onlyExtraListenersChanged) {
      const rpc = this.getRpcClient(raw.parsed);
      if (rpc) {
        try {
          const parsedAny = raw.parsed as Record<string, unknown>;
          const extraObj =
            typeof parsedAny.extra === 'object' && parsedAny.extra !== null
              ? (parsedAny.extra as Record<string, unknown>)
              : {};
          const listeners = Array.isArray(extraObj.listeners)
            ? (extraObj.listeners as Array<Record<string, unknown>>)
            : [];
          const liveCfg = await rpc.getConfig();
          await rpc.applyConfig({
            mergePatch: JSON.stringify({ extra: { listeners } }),
            persist: false,
            ifMatch: liveCfg.version,
          });
          this.runningConfig = structuredClone(raw.parsed);
          this.lastReloadAt = new Date().toISOString();
          this.restartRequired = false;
          this.eventBus.emit('config', 'config.reloaded', {
            hash: raw.hash,
            modifiedAt: raw.modifiedAt,
            source: 'panel',
          });
          this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());
          return {
            action: 'reload',
            runtimeState: 'running',
            durationMs: Math.max(1, Date.now() - t0),
            hotReloadable: true,
            restartRequired: false,
            message: 'Extra listeners hot-reloaded via Gate Extra ApplyConfig API',
          };
        } catch {
          // Stock Gate does not support extra.listeners; fall through to restartRequired
        }
      }
    }

    if (diff.hotReloadable) {
      const rpc = this.getRpcClient(raw.parsed);

      if (diff.canSyncServersViaRpc) {
        if (!rpc) {
          this.restartRequired = true;
          const msg =
            'Enable Gate API (api.enabled: true) for live server sync, or restart Gate.';
          this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());
          return {
            action: 'reload',
            runtimeState: 'running',
            durationMs: Math.max(1, Date.now() - t0),
            hotReloadable: false,
            restartRequired: true,
            message: msg,
          };
        }

        const oldServers = this.runningConfig?.config?.servers ?? {};
        const newServers = raw.parsed.config?.servers ?? {};

        for (const [name, oldAddr] of Object.entries(oldServers)) {
          if (!(name in newServers) || newServers[name] !== oldAddr) {
            try {
              await rpc.unregisterServer(name);
            } catch (err) {
              // Tolerate not_found only; surface real RPC/connection errors
              if (!(err instanceof GateRpcError && err.code === 'not_found')) {
                throw this.wrapRpcError(err, `Failed to unregister server "${name}" via Gate API`);
              }
            }
          }
        }
        for (const [name, newAddr] of Object.entries(newServers)) {
          if (!(name in oldServers) || oldServers[name] !== newAddr) {
            try {
              await rpc.registerServer(name, newAddr);
            } catch (err) {
              throw this.wrapRpcError(err, `Failed to register server "${name}" via Gate API`);
            }
          }
        }

        if (!this.runningConfig) {
          this.runningConfig = structuredClone(raw.parsed);
        } else {
          if (!this.runningConfig.config) this.runningConfig.config = {};
          this.runningConfig.config.servers = structuredClone(newServers);
        }
      } else {
        // Lite routes zero-downtime hot reload
        if (rpc) {
          try {
            const liveCfg = await rpc.getConfig();
            const routes = raw.parsed.config?.lite?.routes ?? [];
            await rpc.applyConfig({
              mergePatch: JSON.stringify({ config: { lite: { routes } } }),
              persist: false,
              ifMatch: liveCfg.version,
            });
            this.runningConfig = structuredClone(raw.parsed);
          } catch (err) {
            throw this.wrapRpcError(err, 'Failed to hot-reload Lite routes via Gate ApplyConfig API');
          }
        } else if (raw.parsed.noAutoReload === true) {
          this.restartRequired = true;
          const msg =
            'Gate API is disabled and noAutoReload is true; restart Gate to apply Lite route changes.';
          this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());
          return {
            action: 'reload',
            runtimeState: 'running',
            durationMs: Math.max(1, Date.now() - t0),
            hotReloadable: false,
            restartRequired: true,
            message: msg,
          };
        } else {
          this.runningConfig = structuredClone(raw.parsed);
          this.lastReloadAt = new Date().toISOString();
          this.restartRequired = false;
          this.eventBus.emit('config', 'config.reloaded', {
            hash: raw.hash,
            modifiedAt: raw.modifiedAt,
            source: 'panel',
          });
          this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());

          return {
            action: 'reload',
            runtimeState: 'running',
            durationMs: Math.max(1, Date.now() - t0),
            hotReloadable: true,
            restartRequired: false,
            message: 'Saved config.yml for Gate file watcher auto-reload (Gate API is disabled)',
          };
        }
      }

      this.lastReloadAt = new Date().toISOString();
      this.restartRequired = false;
      this.eventBus.emit('config', 'config.reloaded', {
        hash: raw.hash,
        modifiedAt: raw.modifiedAt,
        source: 'panel',
      });
      this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());

      return {
        action: 'reload',
        runtimeState: 'running',
        durationMs: Math.max(1, Date.now() - t0),
        hotReloadable: true,
        restartRequired: false,
        message: diff.reasons[0] || 'Configuration hot-reloaded via Gate API',
      };
    }

    this.restartRequired = true;
    const reason = diff.reasons[0] || 'Configuration change requires a graceful Gate restart';
    this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());

    return {
      action: 'reload',
      runtimeState: 'running',
      durationMs: Math.max(1, Date.now() - t0),
      hotReloadable: false,
      restartRequired: true,
      message: reason,
    };
  }

  public async onConfigSaved(
    _newConfig: GateConfig,
    diff: ConfigDiffResult,
    requestReload?: boolean,
  ): Promise<{
    reloaded: boolean;
    hotReloadable: boolean;
    restartRequired: boolean;
    restartReason?: string;
  }> {
    if (this.runtimeState !== 'running') {
      this.restartRequired = false;
      return {
        reloaded: false,
        hotReloadable: diff.hotReloadable,
        restartRequired: false,
      };
    }

    if (!diff.changed) {
      return { reloaded: false, hotReloadable: true, restartRequired: false };
    }

    if (diff.hotReloadable && requestReload !== false) {
      try {
        const res = await this.reload();
        return {
          reloaded: !res.restartRequired,
          hotReloadable: res.hotReloadable,
          restartRequired: res.restartRequired,
          ...(res.restartRequired ? { restartReason: res.message } : {}),
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.logBuffer.emit('WARN', 'manager', `Hot-reload after config save failed: ${errMsg}`);
        this.restartRequired = true;
        this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());
        return {
          reloaded: false,
          hotReloadable: false,
          restartRequired: true,
          restartReason: errMsg,
        };
      }
    }

    if (diff.restartRequired) {
      this.restartRequired = true;
      this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());
      return {
        reloaded: false,
        hotReloadable: false,
        restartRequired: true,
        restartReason: diff.reasons[0],
      };
    }

    return {
      reloaded: false,
      hotReloadable: diff.hotReloadable,
      restartRequired: this.restartRequired,
    };
  }

  public async syncServerAdded(name: string, address: string): Promise<void> {
    if (this.runtimeState !== 'running') return;
    const rpc = this.getRpcClient();
    if (!rpc) {
      this.restartRequired = true;
      this.logBuffer.emit(
        'WARN',
        'manager',
        `Cannot live-register server "${name}" because Gate API is disabled; restart required.`,
      );
      return;
    }

    try {
      await rpc.registerServer(name, address);
      if (this.runningConfig?.config) {
        if (!this.runningConfig.config.servers) this.runningConfig.config.servers = {};
        this.runningConfig.config.servers[name] = address;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logBuffer.emit('WARN', 'manager', `Gate RPC RegisterServer("${name}") failed: ${msg}`);
      this.restartRequired = true;
      this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());
      throw this.wrapRpcError(err, `Failed to register server "${name}" via Gate API`);
    }
  }

  public async syncServerRemoved(name: string): Promise<void> {
    if (this.runtimeState !== 'running') return;
    const rpc = this.getRpcClient();
    if (!rpc) {
      this.restartRequired = true;
      this.logBuffer.emit(
        'WARN',
        'manager',
        `Cannot live-unregister server "${name}" because Gate API is disabled; restart required.`,
      );
      return;
    }

    try {
      await rpc.unregisterServer(name);
      if (this.runningConfig?.config?.servers) {
        delete this.runningConfig.config.servers[name];
      }
    } catch (err) {
      if (err instanceof GateRpcError && err.code === 'not_found') {
        if (this.runningConfig?.config?.servers) {
          delete this.runningConfig.config.servers[name];
        }
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.logBuffer.emit('WARN', 'manager', `Gate RPC UnregisterServer("${name}") failed: ${msg}`);
      this.restartRequired = true;
      this.eventBus.emit('runtime', 'runtime.status', await this.getStatus());
      throw this.wrapRpcError(err, `Failed to unregister server "${name}" via Gate API`);
    }
  }

  public async validateConfigRemote(yaml: string): Promise<RemoteValidationCheck | null> {
    if (this.runtimeState !== 'running' || !this.apiConnected) return null;
    const rpc = this.getRpcClient();
    if (!rpc) return null;

    try {
      const res = await rpc.validateConfig(yaml);
      return {
        valid: true,
        warnings: Array.isArray(res.warnings) ? res.warnings : [],
        errors: [],
      };
    } catch (err) {
      // Real Gate ValidateConfig throws HTTP 400 invalid_argument (semantic) or HTTP 500 unknown (YAML parse)
      if (err instanceof GateRpcError && (err.statusCode === 400 || err.statusCode === 500)) {
        return {
          valid: false,
          warnings: [],
          errors: [err.message],
        };
      }
      // Network/timeout errors should not break local validation
      return null;
    }
  }

  private wrapRpcError(err: unknown, context: string): AppError {
    if (err instanceof AppError) return err;
    if (err instanceof GateRpcError) {
      if (err.code === 'not_found' || err.statusCode === 404) {
        return new AppError(404, ERROR_CODES.NOT_FOUND, err.message);
      }
      if (err.code === 'already_exists' || err.statusCode === 409) {
        return new AppError(409, ERROR_CODES.ALREADY_EXISTS, err.message);
      }
      if (err.code === 'invalid_argument' || err.statusCode === 400) {
        return new AppError(400, ERROR_CODES.INVALID_REQUEST, err.message);
      }
      return new AppError(502, ERROR_CODES.GATE_UNAVAILABLE, `${context}: ${err.message}`);
    }
    return new AppError(
      502,
      ERROR_CODES.GATE_UNAVAILABLE,
      `${context}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  public async getStatus(): Promise<SystemStatus> {
    const settings = this.configStore.getStoredManagerSettings();
    const runtimeMode = settings.runtimeMode;

    if (
      runtimeMode === 'external' &&
      (!this.enableBackgroundTimers || Date.now() - this.lastExternalProbeAt > 1500)
    ) {
      await this.probeExternalStatus();
    }

    const raw = await this.configStore.readRaw();
    const effectiveCfg = this.runningConfig ?? raw.parsed;
    const diskDiff = this.runningConfig
      ? classifyConfigDiff(this.runningConfig, raw.parsed)
      : { restartRequired: false };
    const isLite =
      runtimeMode === 'external' && this.apiConnected && this.lastKnownProxyMode !== null
        ? this.lastKnownProxyMode === 'lite'
        : effectiveCfg.config?.lite?.enabled === true;
    const isRunning = this.runtimeState === 'running';
    const isManaged = runtimeMode === 'managed';

    const uptimeSeconds =
      isManaged && isRunning && this.startedAt
        ? Math.max(0, Math.floor((Date.now() - this.startedAt.getTime()) / 1000))
        : null;

    const serverAddrs = isLite
      ? this.configStore.extractLiteRoutes(effectiveCfg).flatMap((r) => r.backend)
      : Object.values(effectiveCfg.config?.servers ?? {});

    let serversOnline = 0;
    let latencySum = 0;
    let latencyCount = 0;
    for (const addr of serverAddrs) {
      const h = this.backendHealth.get(addr);
      if (h && (h.status === 'online' || h.status === 'degraded')) {
        serversOnline++;
        if (typeof h.latencyMs === 'number' && h.latencyMs > 0) {
          latencySum += h.latencyMs;
          latencyCount++;
        }
      }
    }

    const connectEnabled = effectiveCfg.connect?.enabled === true;
    const connectName = effectiveCfg.connect?.name ?? '';
    const apiEnabled = isManaged ? effectiveCfg.api?.enabled === true : true;
    const apiBind = isManaged
      ? effectiveCfg.api?.bind ?? DEFAULT_GATE_API_BIND
      : settings.externalApiBind.trim() || effectiveCfg.api?.bind || DEFAULT_GATE_API_BIND;
    const apiConnected = isRunning && this.apiConnected;
    const noAutoReload = effectiveCfg.noAutoReload === true;

    const capabilities: RuntimeCapabilities = {
      canControlProcess: isManaged,
      canReloadLiteRoutes: isLite && isRunning && (apiConnected || (isManaged && !noAutoReload)),
      canManageServersLive: !isLite && isRunning && apiConnected,
      canSendMessage: false,
      canBroadcast: false,
      hasThroughputMetrics: false,
    };

    return {
      runtimeState: this.runtimeState,
      runtimeMode,
      proxyMode: isLite ? 'lite' : 'proxy',
      gateVersion: this.gateVersion,
      pid: isManaged && isRunning && this.child?.pid ? this.child.pid : null,
      startedAt: isManaged && isRunning && this.startedAt ? this.startedAt.toISOString() : null,
      uptimeSeconds,
      bind: effectiveCfg.config?.bind ?? DEFAULT_GATE_BIND,
      onlineMode: effectiveCfg.config?.onlineMode ?? true,
      configPath: raw.path,
      noAutoReload,
      restartRequired: isRunning && (this.restartRequired || diskDiff.restartRequired),
      lastReloadAt: this.lastReloadAt,
      binary: {
        found: this.binaryInfo.found,
        path: this.binaryInfo.path,
        version: this.binaryInfo.version,
        error: this.binaryInfo.error,
      },
      capabilities,
      gateApi: {
        enabled: apiEnabled,
        bind: apiBind,
        connected: apiConnected,
      },
      connect: {
        enabled: connectEnabled,
        name: connectName,
        endpoint: connectEnabled && connectName ? `${connectName}.play.minekube.net` : '',
      },
      summary: {
        onlinePlayers: apiConnected ? (this.lastKnownOnlinePlayers ?? 0) : null,
        maxPlayers: effectiveCfg.config?.status?.showMaxPlayers ?? 1000,
        peakPlayers24h: this.peakPlayers24h,
        activeConnections: apiConnected ? (this.lastKnownActiveConnections ?? 0) : null,
        connectionsPerSec: null,
        ingressBytesPerSec: null,
        egressBytesPerSec: null,
        serversOnline,
        serversTotal: serverAddrs.length,
        avgBackendLatencyMs: latencyCount > 0 ? Math.round(latencySum / latencyCount) : null,
        cpuPercent: isManaged && isRunning ? this.lastCpuPercent : null,
        memoryMB: isManaged && isRunning ? this.lastMemoryMB : null,
        goroutines: null,
      },
      recentEvents: this.eventBus.getRecentEvents(10),
    };
  }

  public async getMetrics(range: MetricsRange): Promise<MetricsResponse> {
    const windows: Record<MetricsRange, { ms: number; intervalSeconds: number }> = {
      '15m': { ms: 15 * 60 * 1000, intervalSeconds: 15 },
      '1h': { ms: 60 * 60 * 1000, intervalSeconds: 30 },
      '6h': { ms: 6 * 60 * 60 * 1000, intervalSeconds: 180 },
      '24h': { ms: 24 * 60 * 60 * 1000, intervalSeconds: 600 },
    };
    const cfg = windows[range] ?? windows['1h'];
    const cutoff = Date.now() - cfg.ms;
    const points = this.metricsHistory.filter((p) => Date.parse(p.timestamp) >= cutoff);
    return {
      range,
      intervalSeconds: cfg.intervalSeconds,
      points,
    };
  }

  public async getRoutingState(): Promise<RoutingState> {
    const raw = await this.configStore.readRaw();
    const cfg = raw.parsed.config ?? {};
    const liteEnabled = cfg.lite?.enabled === true;
    const tryList = cfg.try ?? [];
    const serversMap = cfg.servers ?? {};

    const unknownHealth = (): BackendHealth => ({
      status: 'unknown',
      latencyMs: null,
      checkedAt: new Date().toISOString(),
    });

    const servers: BackendServer[] = Object.entries(serversMap).map(([name, address]) => ({
      name,
      address,
      tryIndex: tryList.indexOf(name),
      health: this.backendHealth.get(address) ?? unknownHealth(),
    }));

    const liteRoutes = this.configStore.extractLiteRoutes(raw.parsed).map((route) => {
      const backendHealth: LiteBackendHealth[] = route.backend.map((addr) => {
        const cached = this.backendHealth.get(addr);
        return {
          address: addr,
          status: cached?.status ?? 'unknown',
          latencyMs: cached?.latencyMs ?? null,
          checkedAt: cached?.checkedAt ?? new Date().toISOString(),
          error: cached?.error,
        };
      });
      return { ...route, backendHealth };
    });

    return {
      proxyMode: liteEnabled ? 'lite' : 'proxy',
      liteEnabled,
      servers,
      try: tryList,
      failoverOnUnexpectedServerDisconnect: cfg.failoverOnUnexpectedServerDisconnect ?? true,
      forcedHosts: cfg.forcedHosts ?? {},
      lite: {
        enabled: liteEnabled,
        routes: liteRoutes,
      },
    };
  }

  public async getPlayers(query: PlayerQuery = {}): Promise<PlayersResponse> {
    const unsupported = (
      reason: PlayersResponse['unsupportedReason'],
    ): PlayersResponse => ({
      supported: false,
      unsupportedReason: reason,
      capabilities: {
        canList: false,
        canTransfer: false,
        canKick: false,
        canSendMessage: false,
        canBroadcast: false,
      },
      total: 0,
      players: [],
    });

    const raw = await this.configStore.readRaw();
    const effective = this.runningConfig ?? raw.parsed;
    const currentMode = this.mode;

    if (currentMode === 'external') {
      await this.probeExternalStatus();
      if (!this.apiConnected) {
        return unsupported('GATE_API_UNREACHABLE');
      }
      if (this.lastKnownProxyMode === 'lite') {
        return unsupported('LITE_MODE_ACTIVE');
      }
    } else {
      if (this.runtimeState !== 'running') {
        return unsupported('GATE_STOPPED');
      }
      if (effective.config?.lite?.enabled === true) {
        return unsupported('LITE_MODE_ACTIVE');
      }
      if (effective.api?.enabled !== true) {
        return unsupported('GATE_API_DISABLED');
      }
    }

    const rpc = this.getRpcClient(effective);
    if (!rpc) {
      return unsupported('GATE_API_DISABLED');
    }

    try {
      const [{ servers = [] }, { players: allRpcPlayers = [] }] = await Promise.all([
        rpc.listServers(),
        rpc.listPlayers(),
      ]);

      const serverByPlayerId = new Map<string, string>();
      await Promise.all(
        servers.map(async (srv) => {
          try {
            const res = await rpc.listPlayers([srv.name]);
            for (const p of res.players ?? []) {
              serverByPlayerId.set(p.id, srv.name);
            }
          } catch (err) {
            this.logBuffer.emit(
              'WARN',
              'manager',
              `Failed to query players for server "${srv.name}": ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }),
      );

      this.apiConnected = true;
      this.lastPlayerServerMap.clear();
      this.lastPlayerUsernameMap.clear();

      let players: OnlinePlayer[] = allRpcPlayers.map((p) => {
        const srvName = serverByPlayerId.get(p.id) ?? '';
        this.lastPlayerServerMap.set(p.id, srvName);
        this.lastPlayerUsernameMap.set(p.id, p.username);

        const bedrock = p.bedrock
          ? {
              xuid: p.bedrock.xuid ?? '',
              deviceOs: p.bedrock.deviceOs ?? p.bedrock.device_os ?? 'Unknown',
              language: p.bedrock.language,
              uiProfile: p.bedrock.uiProfile ?? p.bedrock.ui_profile,
              inputMode: p.bedrock.inputMode ?? p.bedrock.input_mode,
              linkedPlayer: p.bedrock.linkedPlayer ?? p.bedrock.linked_player,
            }
          : null;

        return {
          uuid: p.id,
          username: p.username,
          edition: bedrock ? 'bedrock' : 'java',
          protocol: null,
          versionName: null,
          clientBrand: null,
          server: srvName,
          virtualHost: null,
          remoteAddr: null,
          pingMs: null,
          connectedAt: null,
          bedrock,
        };
      });

      const total = players.length;

      if (query.search?.trim()) {
        const s = query.search.trim().toLowerCase();
        players = players.filter(
          (p) => p.username.toLowerCase().includes(s) || p.uuid.toLowerCase().includes(s),
        );
      }
      if (query.server?.trim()) {
        players = players.filter((p) => p.server === query.server?.trim());
      }
      if (query.edition?.trim() && query.edition !== 'all') {
        players = players.filter((p) => p.edition === query.edition?.trim().toLowerCase());
      }

      const dir = query.order === 'desc' ? -1 : 1;
      const sort = query.sort ?? 'username';
      players.sort((a, b) => {
        if (sort === 'server') return a.server.localeCompare(b.server) * dir;
        return a.username.localeCompare(b.username) * dir;
      });

      return {
        supported: true,
        unsupportedReason: '',
        capabilities: {
          canList: true,
          canTransfer: true,
          canKick: true,
          canSendMessage: false,
          canBroadcast: false,
        },
        total,
        players,
      };
    } catch {
      this.apiConnected = false;
      return unsupported('GATE_API_UNREACHABLE');
    }
  }

  private async ensureClassicPlayerRpc(): Promise<GateRpcClient> {
    if (this.mode === 'external') {
      if (!this.apiConnected) {
        await this.probeExternalStatus();
      }
      if (this.lastKnownProxyMode === 'lite') {
        throw new AppError(
          501,
          ERROR_CODES.UNSUPPORTED_IN_MODE,
          'Player management is not available in Lite reverse proxy mode.',
        );
      }
      const rpc = this.getRpcClient();
      if (!rpc || !this.apiConnected) {
        throw new AppError(503, ERROR_CODES.GATE_UNAVAILABLE, 'External Gate API is unavailable.');
      }
      return rpc;
    }

    if (this.runtimeState !== 'running') {
      throw new AppError(503, ERROR_CODES.GATE_STOPPED, 'Gate process is not running.');
    }
    const effective = this.runningConfig ?? (await this.configStore.readRaw()).parsed;
    if (effective.config?.lite?.enabled === true) {
      throw new AppError(
        501,
        ERROR_CODES.UNSUPPORTED_IN_MODE,
        'Player management is not available in Lite reverse proxy mode.',
      );
    }
    const rpc = this.getRpcClient(effective);
    if (!rpc) {
      throw new AppError(503, ERROR_CODES.GATE_UNAVAILABLE, 'Gate Management API is disabled.');
    }
    return rpc;
  }

  public async transferPlayer(uuid: string, server: string): Promise<PlayerTransferResponse> {
    const rpc = await this.ensureClassicPlayerRpc();
    const fromServer = this.lastPlayerServerMap.get(uuid) ?? '';
    const username = this.lastPlayerUsernameMap.get(uuid) ?? uuid;

    try {
      await rpc.connectPlayer(uuid, server);
    } catch (err) {
      throw this.wrapRpcError(err, `Failed to transfer player "${uuid}" to "${server}"`);
    }

    this.lastPlayerServerMap.set(uuid, server);
    this.logBuffer.emit('INFO', 'manager', `Transferred player ${username} -> ${server}`, {
      uuid,
      fromServer,
      toServer: server,
    });
    this.eventBus.emit('players', 'player.switch', {
      uuid,
      username,
      fromServer,
      toServer: server,
    });

    return { uuid, fromServer, toServer: server };
  }

  public async kickPlayer(uuid: string, reason?: string): Promise<PlayerKickResponse> {
    const rpc = await this.ensureClassicPlayerRpc();
    const server = this.lastPlayerServerMap.get(uuid) ?? '';
    const username = this.lastPlayerUsernameMap.get(uuid) ?? uuid;

    try {
      await rpc.disconnectPlayer(uuid, reason);
    } catch (err) {
      throw this.wrapRpcError(err, `Failed to disconnect player "${uuid}"`);
    }

    this.lastPlayerServerMap.delete(uuid);
    this.lastPlayerUsernameMap.delete(uuid);
    this.logBuffer.emit('INFO', 'manager', `Disconnected player ${username}`, {
      uuid,
      server,
      ...(reason ? { reason } : {}),
    });
    this.eventBus.emit('players', 'player.leave', {
      uuid,
      username,
      server,
      ...(reason ? { reason } : {}),
    });

    return { uuid, kicked: true };
  }

  public async sendMessage(
    _uuid: string,
    _message: string,
    _type: MessageDeliveryType,
  ): Promise<PlayerMessageResponse> {
    throw new AppError(
      501,
      ERROR_CODES.UNSUPPORTED_IN_MODE,
      'Stock Minekube Gate GateService API does not support SendMessage RPC.',
    );
  }

  public async broadcast(
    _message: string,
    _type: MessageDeliveryType,
    _server?: string,
  ): Promise<PlayerBroadcastResponse> {
    throw new AppError(
      501,
      ERROR_CODES.UNSUPPORTED_IN_MODE,
      'Stock Minekube Gate GateService API does not support Broadcast/SendMessage RPC.',
    );
  }

  public async ping(req: PingRequest): Promise<PingResult> {
    const result = await probeMinecraftServer(req);
    this.backendHealth.set(req.address, result);
    return result;
  }
}
