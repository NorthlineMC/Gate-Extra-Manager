import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_GATE_API_BIND,
  ERROR_CODES,
  SECRET_UNCHANGED_SENTINEL,
  type NodeConfigInput,
  type NodeConnectionStatus,
  type NodeKind,
  type NodeSummary,
  type NodeTestResult,
} from '@gate-manager/shared';
import { AppError } from '../utils/errors.js';
import { GateRpcClient, GateRpcError, normalizeApiBaseUrl } from './gate-rpc-client.js';
import type { RuntimeManager } from './runtime-manager.js';

export const LOCAL_NODE_ID = 'local';

interface StoredNodeRecord {
  id: string;
  name: string;
  kind: NodeKind;
  apiUrl: string;
  authToken: string;
  tlsInsecure?: boolean;
  tags: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface StoredNodesFile {
  version: 1;
  nodes: StoredNodeRecord[];
}

interface NodeRuntimeTelemetry {
  status: NodeConnectionStatus;
  version: string | null;
  engine: string | null;
  activeConnections: number | null;
  totalIngressBytes: number | null;
  totalEgressBytes: number | null;
  draining: boolean;
  lastSeenAt: string | null;
  reconnectAttempts: number;
  lastError?: string;
}

export interface ResolvedNodeClient {
  nodeId: string;
  nodeName: string;
  isLocal: boolean;
  client: GateRpcClient | null;
  localRunning: boolean;
}

export class NodeManager {
  private readonly filePath: string;
  private readonly runtimeManager: RuntimeManager;
  private remoteNodes: StoredNodeRecord[] = [];
  private telemetry = new Map<string, NodeRuntimeTelemetry>();
  private readonly localCreatedAt: string;

  constructor(dataDir: string, runtimeManager: RuntimeManager) {
    this.filePath = path.join(path.resolve(dataDir), 'nodes.json');
    this.runtimeManager = runtimeManager;
    this.localCreatedAt = new Date().toISOString();
  }

  public async init(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredNodesFile> | StoredNodeRecord[];
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.nodes)
          ? parsed.nodes
          : [];
      this.remoteNodes = list
        .filter((n) => n && typeof n.id === 'string' && n.id !== LOCAL_NODE_ID)
        .map((n) => ({
          id: n.id,
          name: String(n.name || n.id),
          kind: 'remote',
          apiUrl: String(n.apiUrl || ''),
          authToken: typeof n.authToken === 'string' ? n.authToken : '',
          ...(n.tlsInsecure !== undefined ? { tlsInsecure: Boolean(n.tlsInsecure) } : {}),
          tags: Array.isArray(n.tags) ? n.tags.filter((t): t is string => typeof t === 'string') : [],
          enabled: n.enabled !== false,
          createdAt: n.createdAt || new Date().toISOString(),
          updatedAt: n.updatedAt || new Date().toISOString(),
        }));
    } catch {
      this.remoteNodes = [];
    }
  }

  private async persist(): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });
    const payload: StoredNodesFile = {
      version: 1,
      nodes: this.remoteNodes,
    };
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const body = JSON.stringify(payload, null, 2) + '\n';
    await fs.writeFile(tmpPath, body, 'utf8');
    try {
      await fs.rename(tmpPath, this.filePath);
    } catch {
      await fs.writeFile(this.filePath, body, 'utf8');
      await fs.unlink(tmpPath).catch(() => undefined);
    }
  }

  private generateNodeId(name: string): string {
    const slug = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24);
    const suffix = crypto.randomBytes(3).toString('hex');
    const candidate = slug ? `${slug}-${suffix}` : `node-${suffix}`;
    return candidate === LOCAL_NODE_ID ? `node-${suffix}` : candidate;
  }

  private async getLocalApiConnection(): Promise<{ apiBind: string; authToken: string }> {
    const settings = this.runtimeManager.configStore.getStoredManagerSettings();
    const raw = await this.runtimeManager.configStore.readRaw().catch(() => null);
    const apiBind =
      settings.runtimeMode === 'external'
        ? settings.externalApiBind.trim() || raw?.parsed.api?.bind || DEFAULT_GATE_API_BIND
        : raw?.parsed.api?.bind || DEFAULT_GATE_API_BIND;
    const apiAuth = raw?.parsed.extra?.apiAuth;
    const authToken = apiAuth?.enabled && apiAuth.token ? apiAuth.token : '';
    return { apiBind, authToken };
  }

  private async buildLocalNodeSummary(): Promise<NodeSummary> {
    const adapter = this.runtimeManager.getAdapter();
    const status = await adapter.getStatus();
    const { apiBind, authToken } = await this.getLocalApiConnection();

    let version: string | null = status.gateVersion;
    let engine: string | null = null;
    let activeConnections: number | null = status.summary.activeConnections;
    let totalIngressBytes: number | null = null;
    let totalEgressBytes: number | null = null;
    let draining = false;
    let nodeStatus: NodeConnectionStatus = 'offline';
    let lastSeenAt: string | null = null;
    let lastError: string | undefined;

    if (status.runtimeState === 'running') {
      nodeStatus = status.gateApi.connected ? 'online' : 'degraded';
      lastSeenAt = new Date().toISOString();
      if (status.gateApi.connected) {
        const client = new GateRpcClient(status.gateApi.bind || apiBind, 2000, authToken);
        const [overview, extraListeners] = await Promise.all([
          client.getInsightsOverview().catch(() => null),
          client.getExtraListeners().catch(() => null),
        ]);
        if (overview) {
          engine = 'gate_extra';
          activeConnections = overview.activeConnections;
          totalIngressBytes = overview.totalIngressBytes;
          totalEgressBytes = overview.totalEgressBytes;
          draining = overview.draining;
        } else if (extraListeners) {
          engine = extraListeners.engine || 'gate_extra';
          version = extraListeners.version || version;
          totalIngressBytes = extraListeners.totalIngressBytes ?? null;
          totalEgressBytes = extraListeners.totalEgressBytes ?? null;
        } else {
          engine = 'official';
        }
      } else {
        lastError = 'Gate Admin API is not connected';
      }
    } else if (status.runtimeState === 'starting' || status.runtimeState === 'reloading') {
      nodeStatus = 'reconnecting';
    } else if (status.runtimeState === 'error' || status.runtimeState === 'binary_not_found') {
      nodeStatus = 'offline';
      lastError = status.binary.error || `Runtime state: ${status.runtimeState}`;
    }

    return {
      id: LOCAL_NODE_ID,
      name: 'Local Node',
      kind: 'local',
      apiUrl: normalizeApiBaseUrl(apiBind),
      hasAuthToken: Boolean(authToken),
      tags: ['local'],
      enabled: true,
      status: nodeStatus,
      version,
      engine,
      activeConnections,
      totalIngressBytes,
      totalEgressBytes,
      draining,
      lastSeenAt,
      reconnectAttempts: 0,
      ...(lastError ? { lastError } : {}),
      createdAt: this.localCreatedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  private getDefaultTelemetry(): NodeRuntimeTelemetry {
    return {
      status: 'offline',
      version: null,
      engine: null,
      activeConnections: null,
      totalIngressBytes: null,
      totalEgressBytes: null,
      draining: false,
      lastSeenAt: null,
      reconnectAttempts: 0,
    };
  }

  private toNodeSummary(record: StoredNodeRecord): NodeSummary {
    const tel = this.telemetry.get(record.id) ?? this.getDefaultTelemetry();
    return {
      id: record.id,
      name: record.name,
      kind: record.kind,
      apiUrl: normalizeApiBaseUrl(record.apiUrl),
      hasAuthToken: Boolean(record.authToken),
      tags: [...record.tags],
      enabled: record.enabled,
      status: record.enabled ? tel.status : 'offline',
      version: tel.version,
      engine: tel.engine,
      activeConnections: tel.activeConnections,
      totalIngressBytes: tel.totalIngressBytes,
      totalEgressBytes: tel.totalEgressBytes,
      draining: tel.draining,
      lastSeenAt: tel.lastSeenAt,
      reconnectAttempts: tel.reconnectAttempts,
      ...(tel.lastError ? { lastError: tel.lastError } : {}),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  private async probeRemoteRecord(record: StoredNodeRecord, timeoutMs = 3000): Promise<NodeRuntimeTelemetry> {
    const prev = this.telemetry.get(record.id) ?? this.getDefaultTelemetry();
    if (!record.enabled) {
      const disabledTel: NodeRuntimeTelemetry = {
        ...prev,
        status: 'offline',
        lastError: 'Node is disabled',
      };
      this.telemetry.set(record.id, disabledTel);
      return disabledTel;
    }

    const client = new GateRpcClient(record.apiUrl, timeoutMs, record.authToken);
    try {
      // Try Gate Extra overview first, then fallback to ConnectRPC GetStatus
      const [overviewResult, listenersResult, statusResult] = await Promise.allSettled([
        client.getInsightsOverview(),
        client.getExtraListeners(),
        client.getStatus(),
      ]);

      const overview = overviewResult.status === 'fulfilled' ? overviewResult.value : null;
      const listeners = listenersResult.status === 'fulfilled' ? listenersResult.value : null;
      const rpcStatus = statusResult.status === 'fulfilled' ? statusResult.value : null;

      if (!overview && !listeners && !rpcStatus) {
        // Check if any failure was an auth error (401/403)
        const firstErr =
          (overviewResult.status === 'rejected' && overviewResult.reason) ||
          (listenersResult.status === 'rejected' && listenersResult.reason) ||
          (statusResult.status === 'rejected' && statusResult.reason);
        throw firstErr;
      }

      const next: NodeRuntimeTelemetry = {
        status: 'online',
        version: listeners?.version ?? rpcStatus?.version ?? prev.version,
        engine: overview || listeners ? (listeners?.engine || 'gate_extra') : 'official',
        activeConnections:
          overview?.activeConnections ??
          rpcStatus?.lite?.connections ??
          rpcStatus?.classic?.players ??
          null,
        totalIngressBytes: overview?.totalIngressBytes ?? listeners?.totalIngressBytes ?? null,
        totalEgressBytes: overview?.totalEgressBytes ?? listeners?.totalEgressBytes ?? null,
        draining: overview?.draining ?? false,
        lastSeenAt: new Date().toISOString(),
        reconnectAttempts: 0,
      };
      this.telemetry.set(record.id, next);
      return next;
    } catch (err) {
      const attempts = prev.reconnectAttempts + 1;
      const message =
        err instanceof GateRpcError
          ? `${err.code}: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);

      const nextStatus: NodeConnectionStatus =
        prev.lastSeenAt && attempts < 3 ? 'reconnecting' : 'offline';

      const next: NodeRuntimeTelemetry = {
        ...prev,
        status: nextStatus,
        reconnectAttempts: attempts,
        lastError: message,
      };
      this.telemetry.set(record.id, next);
      return next;
    }
  }

  public async listNodes(options: { probeRemote?: boolean } = {}): Promise<NodeSummary[]> {
    const localSummary = await this.buildLocalNodeSummary();
    if (options.probeRemote) {
      await Promise.all(
        this.remoteNodes.map((record) => this.probeRemoteRecord(record, 2500).catch(() => undefined)),
      );
    }
    const remoteSummaries = this.remoteNodes.map((r) => this.toNodeSummary(r));
    return [localSummary, ...remoteSummaries];
  }

  public async getNodeStatus(id: string): Promise<NodeSummary> {
    if (id === LOCAL_NODE_ID) {
      return this.buildLocalNodeSummary();
    }
    const record = this.remoteNodes.find((n) => n.id === id);
    if (!record) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Node "${id}" not found.`);
    }
    await this.probeRemoteRecord(record, 3000);
    return this.toNodeSummary(record);
  }

  public async createNode(
    input: NodeConfigInput & { tlsInsecure?: boolean },
  ): Promise<NodeSummary> {
    const now = new Date().toISOString();
    const record: StoredNodeRecord = {
      id: this.generateNodeId(input.name),
      name: input.name.trim(),
      kind: 'remote',
      apiUrl: normalizeApiBaseUrl(input.apiUrl),
      authToken: input.authToken?.trim() ?? '',
      ...(input.tlsInsecure !== undefined ? { tlsInsecure: Boolean(input.tlsInsecure) } : {}),
      tags: Array.isArray(input.tags) ? input.tags.map((t) => t.trim()).filter(Boolean) : [],
      enabled: input.enabled !== false,
      createdAt: now,
      updatedAt: now,
    };

    this.remoteNodes.push(record);
    await this.persist();
    return this.toNodeSummary(record);
  }

  public async updateNode(
    id: string,
    patch: Partial<NodeConfigInput> & { tlsInsecure?: boolean },
  ): Promise<NodeSummary> {
    if (id === LOCAL_NODE_ID) {
      throw new AppError(
        400,
        ERROR_CODES.INVALID_REQUEST,
        'Built-in local node settings are managed via Manager Settings and config.yml.',
      );
    }
    const idx = this.remoteNodes.findIndex((n) => n.id === id);
    if (idx === -1) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Node "${id}" not found.`);
    }

    const existing = this.remoteNodes[idx];
    let nextAuthToken = existing.authToken;
    if (patch.authToken !== undefined && patch.authToken !== SECRET_UNCHANGED_SENTINEL) {
      nextAuthToken = patch.authToken.trim();
    }

    const updated: StoredNodeRecord = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.apiUrl !== undefined ? { apiUrl: normalizeApiBaseUrl(patch.apiUrl) } : {}),
      authToken: nextAuthToken,
      ...(patch.tlsInsecure !== undefined ? { tlsInsecure: Boolean(patch.tlsInsecure) } : {}),
      ...(patch.tags !== undefined
        ? { tags: patch.tags.map((t) => t.trim()).filter(Boolean) }
        : {}),
      ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
      updatedAt: new Date().toISOString(),
    };

    this.remoteNodes[idx] = updated;
    await this.persist();
    return this.toNodeSummary(updated);
  }

  public async deleteNode(id: string): Promise<{ deleted: string }> {
    if (id === LOCAL_NODE_ID) {
      throw new AppError(400, ERROR_CODES.FORBIDDEN, 'Cannot delete the built-in local node.');
    }
    const idx = this.remoteNodes.findIndex((n) => n.id === id);
    if (idx === -1) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Node "${id}" not found.`);
    }
    this.remoteNodes.splice(idx, 1);
    this.telemetry.delete(id);
    await this.persist();
    return { deleted: id };
  }

  public async testNode(id: string): Promise<NodeTestResult> {
    let client: GateRpcClient;
    let isRemote = false;
    let record: StoredNodeRecord | undefined;

    if (id === LOCAL_NODE_ID) {
      const { apiBind, authToken } = await this.getLocalApiConnection();
      client = new GateRpcClient(apiBind, 4000, authToken);
    } else {
      record = this.remoteNodes.find((n) => n.id === id);
      if (!record) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, `Node "${id}" not found.`);
      }
      isRemote = true;
      client = new GateRpcClient(record.apiUrl, 4000, record.authToken);
    }

    const t0 = performance.now();
    try {
      const [listenersRes, statusRes] = await Promise.allSettled([
        client.getExtraListeners(),
        client.getStatus(),
      ]);
      const latencyMs = Math.round((performance.now() - t0) * 10) / 10;

      const listeners = listenersRes.status === 'fulfilled' ? listenersRes.value : null;
      const rpcStatus = statusRes.status === 'fulfilled' ? statusRes.value : null;

      if (!listeners && !rpcStatus) {
        const err =
          (listenersRes.status === 'rejected' && listenersRes.reason) ||
          (statusRes.status === 'rejected' && statusRes.reason);
        if (err instanceof GateRpcError && (err.statusCode === 401 || err.statusCode === 403)) {
          if (isRemote && record) {
            this.recordRemoteFailure(record.id, err.message);
          }
          return {
            nodeId: id,
            reachable: true,
            authenticated: false,
            latencyMs,
            version: null,
            engine: null,
            error: err.message || 'Authentication failed (HTTP 401/403)',
          };
        }
        throw err;
      }

      const version = listeners?.version ?? rpcStatus?.version ?? null;
      const engine = listeners ? (listeners.engine || 'gate_extra') : 'official';

      if (isRemote && record) {
        const prev = this.telemetry.get(record.id) ?? this.getDefaultTelemetry();
        this.telemetry.set(record.id, {
          ...prev,
          status: 'online',
          version,
          engine,
          lastSeenAt: new Date().toISOString(),
          reconnectAttempts: 0,
          lastError: undefined,
        });
      }

      return {
        nodeId: id,
        reachable: true,
        authenticated: true,
        latencyMs,
        version,
        engine,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isRemote && record) {
        this.recordRemoteFailure(record.id, message);
      }
      return {
        nodeId: id,
        reachable: false,
        authenticated: false,
        latencyMs: null,
        version: null,
        engine: null,
        error: message,
      };
    }
  }

  private recordRemoteFailure(nodeId: string, errorMessage: string): void {
    const prev = this.telemetry.get(nodeId) ?? this.getDefaultTelemetry();
    const attempts = prev.reconnectAttempts + 1;
    this.telemetry.set(nodeId, {
      ...prev,
      status: prev.lastSeenAt && attempts < 3 ? 'reconnecting' : 'offline',
      reconnectAttempts: attempts,
      lastError: errorMessage,
    });
  }

  /**
   * Resolves a target node (`?nodeId=...`, defaulting to `local`) into an authenticated `GateRpcClient`.
   */
  public async resolveTargetClient(
    nodeId?: string,
    timeoutMs = 5000,
  ): Promise<ResolvedNodeClient> {
    const normalizedId = nodeId?.trim() || LOCAL_NODE_ID;

    if (normalizedId === LOCAL_NODE_ID) {
      const adapter = this.runtimeManager.getAdapter();
      const status = await adapter.getStatus().catch(() => null);
      const localRunning = Boolean(status?.runtimeState === 'running' && status.gateApi.connected);
      const { apiBind, authToken } = await this.getLocalApiConnection();
      const effectiveBind = status?.gateApi.bind || apiBind;
      return {
        nodeId: LOCAL_NODE_ID,
        nodeName: 'Local Node',
        isLocal: true,
        client: localRunning ? new GateRpcClient(effectiveBind, timeoutMs, authToken) : null,
        localRunning,
      };
    }

    const record = this.remoteNodes.find((n) => n.id === normalizedId);
    if (!record) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Node "${normalizedId}" not found.`);
    }
    if (!record.enabled) {
      throw new AppError(
        503,
        ERROR_CODES.NODE_UNREACHABLE,
        `Node "${record.name}" (${record.id}) is currently disabled.`,
      );
    }

    return {
      nodeId: record.id,
      nodeName: record.name,
      isLocal: false,
      client: new GateRpcClient(record.apiUrl, timeoutMs, record.authToken),
      localRunning: true,
    };
  }
}
