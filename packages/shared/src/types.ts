import type {
  ApiErrorCode,
  ListenerEngine,
  PortRole,
  ProxyLineMode,
  SetupInstallGateMode,
} from './constants.js';

export type RuntimeState =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'reloading'
  | 'stopping'
  | 'error'
  | 'binary_not_found';

export type RuntimeMode = 'managed' | 'external';
export type ConnectionMode = RuntimeMode;
export type ProxyMode = 'proxy' | 'lite';
export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export type ForwardingMode = 'none' | 'legacy' | 'bungeeguard' | 'velocity';
export type LiteStrategy =
  | 'sequential'
  | 'random'
  | 'round-robin'
  | 'least-connections'
  | 'lowest-latency';
export type BackendHealthStatus = 'online' | 'degraded' | 'offline' | 'unknown';
export type MetricsRange = '15m' | '1h' | '6h' | '24h';
export type MessageDeliveryType = 'chat' | 'actionbar';
export type BackupSource = 'auto' | 'manual' | 'pre-rollback';

// ---------------------------------------------------------------------------
// API Envelopes
// ---------------------------------------------------------------------------

export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

export interface ApiError {
  ok: false;
  error: {
    code: ApiErrorCode | string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

// ---------------------------------------------------------------------------
// System Status, Lifecycle & Telemetry
// ---------------------------------------------------------------------------

export interface RuntimeCapabilities {
  canControlProcess: boolean;
  canReloadLiteRoutes: boolean;
  canManageServersLive: boolean;
  canSendMessage: boolean;
  canBroadcast: boolean;
  hasThroughputMetrics: boolean;
}

export interface SystemBinaryStatus {
  found: boolean;
  path: string | null;
  version: string | null;
  error: string;
}

export interface SystemSummary {
  onlinePlayers: number | null;
  maxPlayers: number;
  peakPlayers24h: number;
  activeConnections: number | null;
  connectionsPerSec: number | null;
  ingressBytesPerSec: number | null;
  egressBytesPerSec: number | null;
  serversOnline: number;
  serversTotal: number;
  avgBackendLatencyMs: number | null;
  cpuPercent: number | null;
  memoryMB: number | null;
  goroutines: number | null;
}

export interface ActivityEvent {
  id: string;
  timestamp: string;
  severity: 'info' | 'warn' | 'error';
  type: string;
  message: string;
}

export interface SystemStatus {
  runtimeState: RuntimeState;
  runtimeMode: RuntimeMode;
  proxyMode: ProxyMode;
  gateVersion: string | null;
  pid: number | null;
  startedAt: string | null;
  uptimeSeconds: number | null;
  bind: string;
  onlineMode: boolean;
  configPath: string;
  noAutoReload: boolean;
  restartRequired: boolean;
  lastReloadAt: string | null;
  binary: SystemBinaryStatus;
  capabilities: RuntimeCapabilities;
  gateApi: {
    enabled: boolean;
    bind: string;
    connected: boolean;
  };
  connect: {
    enabled: boolean;
    name: string;
    endpoint: string;
  };
  summary: SystemSummary;
  recentEvents: ActivityEvent[];
}

export type RuntimeStatus = SystemStatus;

export interface RuntimeActionResponse {
  action: 'start' | 'stop' | 'restart' | 'reload';
  runtimeState: RuntimeState;
  durationMs: number;
  hotReloadable: boolean;
  restartRequired: boolean;
  message: string;
}

export interface MetricPoint {
  timestamp: string;
  onlinePlayers: number | null;
  activeConnections: number | null;
  connectionsPerSec: number | null;
  ingressBytesPerSec: number | null;
  egressBytesPerSec: number | null;
  cpuPercent: number | null;
  memoryMB: number | null;
}

export type MetricsPoint = MetricPoint;

export interface MetricsResponse {
  range: MetricsRange;
  intervalSeconds: number;
  points: MetricPoint[];
}

// ---------------------------------------------------------------------------
// Servers, Health Probing & Routing (Classic + Lite)
// ---------------------------------------------------------------------------

export interface BackendHealth {
  status: BackendHealthStatus;
  latencyMs: number | null;
  onlinePlayers?: number | null;
  maxPlayers?: number | null;
  versionName?: string | null;
  protocol?: number | null;
  motd?: string;
  favicon?: string;
  checkedAt: string;
  error?: string;
}

export interface BackendServer {
  name: string;
  address: string;
  tryIndex: number; // -1 if not in try list
  health: BackendHealth;
}

export type ServerInfo = BackendServer;

export interface PingRequest {
  address: string;
  virtualHost?: string;
  protocol?: number;
  timeoutMs?: number;
}

export interface PingResult extends BackendHealth {
  address: string;
  motdRaw?: unknown;
}

export interface LiteFallbackStatus {
  motd: string;
  version?: {
    name: string;
    protocol: number;
  };
  players?: {
    online: number;
    max: number;
    sample?: Array<{ name: string; id: string }>;
  } | null;
  favicon?: string;
  modInfo?: Record<string, unknown> | null;
}

export interface LiteBackendHealth {
  address: string;
  status: BackendHealthStatus;
  latencyMs: number | null;
  checkedAt: string;
  error?: string;
}

export interface LiteRouteInput {
  host: string[];
  backend: string[];
  strategy?: LiteStrategy | '';
  proxyProtocol?: boolean;
  tcpShieldRealIP?: boolean;
  modifyVirtualHost?: boolean;
  hypixelOptimization?: boolean;
  cachePingTTL?: string;
  fallback?: LiteFallbackStatus | null;
}

export interface LiteRoute {
  host: string[];
  backend: string[];
  strategy: LiteStrategy | '';
  proxyProtocol: boolean;
  tcpShieldRealIP: boolean;
  modifyVirtualHost: boolean;
  cachePingTTL: string;
  fallback: LiteFallbackStatus | null;
  backendHealth?: LiteBackendHealth[];
}

export interface LiteRouteTestRequest {
  host: string;
}

export interface LiteRouteTestResult {
  matched: boolean;
  routeIndex: number;
  matchedPattern: string;
  captures: string[];
  resolvedBackends: string[];
  strategy: LiteStrategy | '';
}

export interface RoutingState {
  proxyMode: ProxyMode;
  liteEnabled: boolean;
  servers: BackendServer[];
  try: string[];
  failoverOnUnexpectedServerDisconnect: boolean;
  forcedHosts: Record<string, string[]>;
  lite: {
    enabled: boolean;
    routes: LiteRoute[];
  };
}

export interface RoutingModeUpdateRequest {
  liteEnabled: boolean;
  reload?: boolean;
}

export interface RoutingModeUpdateResponse {
  proxyMode: ProxyMode;
  liteEnabled: boolean;
  warnings: string[];
  hotReloadable: boolean;
  restartRequired: boolean;
}

export interface CreateServerRequest {
  name: string;
  address: string;
  addToTry?: boolean;
  reload?: boolean;
}

export interface UpdateServerRequest {
  newName?: string;
  address: string;
  reload?: boolean;
}

export interface DeleteServerResponse {
  deleted: string;
  removedFromTry: boolean;
  updatedForcedHosts: string[];
}

// ---------------------------------------------------------------------------
// Online Players
// ---------------------------------------------------------------------------

export interface BedrockPlayerInfo {
  xuid: string;
  deviceOs: string;
  language?: string;
  uiProfile?: string;
  inputMode?: string;
  linkedPlayer?: string;
}

export interface PlayerCapabilities {
  canList: boolean;
  canTransfer: boolean;
  canKick: boolean;
  canSendMessage: boolean;
  canBroadcast: boolean;
}

export interface OnlinePlayer {
  uuid: string;
  username: string;
  edition: 'java' | 'bedrock';
  protocol: number | null;
  versionName: string | null;
  clientBrand: string | null;
  server: string;
  virtualHost: string | null;
  remoteAddr: string | null;
  pingMs: number | null;
  connectedAt: string | null;
  bedrock?: BedrockPlayerInfo | null;
}

export type PlayerInfo = OnlinePlayer;

export type PlayersUnsupportedReason =
  | ''
  | 'GATE_STOPPED'
  | 'LITE_MODE_ACTIVE'
  | 'GATE_API_DISABLED'
  | 'GATE_API_UNREACHABLE';

export interface PlayersResponse {
  supported: boolean;
  unsupportedReason: PlayersUnsupportedReason;
  capabilities: PlayerCapabilities;
  total: number;
  players: OnlinePlayer[];
}

export interface PlayerTransferRequest {
  server: string;
}

export interface PlayerTransferResponse {
  uuid: string;
  fromServer: string;
  toServer: string;
}

export interface PlayerKickRequest {
  reason?: string;
}

export interface PlayerKickResponse {
  uuid: string;
  kicked: boolean;
}

export interface PlayerMessageRequest {
  message: string;
  type?: MessageDeliveryType;
}

export interface PlayerMessageResponse {
  uuid: string;
  delivered: boolean;
}

export interface PlayerBroadcastRequest {
  message: string;
  type?: MessageDeliveryType;
  server?: string;
}

export interface PlayerBroadcastResponse {
  recipients: number;
}

// ---------------------------------------------------------------------------
// MOTD & Server List Ping
// ---------------------------------------------------------------------------

export interface MotdConfig {
  motd: string;
  showMaxPlayers: number;
  versionName: string;
  favicon: string;
  logPingRequests: boolean;
  liteIgnored: boolean;
}

export interface MotdUpdateRequest {
  motd: string;
  showMaxPlayers: number;
  versionName: string;
  favicon: string;
  logPingRequests: boolean;
  reload?: boolean;
}

export interface FaviconUploadResponse {
  favicon: string;
  width: number;
  height: number;
  bytes: number;
}

// ---------------------------------------------------------------------------
// Config Validation, Diff & Backups
// ---------------------------------------------------------------------------

export interface ValidationIssue {
  code: string;
  path: string;
  line: number;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  hotReloadable: boolean;
  restartRequired: boolean;
  restartReason?: string;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface ConfigDiffResult {
  changed: boolean;
  hotReloadable: boolean;
  restartRequired: boolean;
  canSyncServersViaRpc: boolean;
  changedPaths: string[];
  reasons: string[];
}

export interface RawConfigResponse {
  path: string;
  yaml: string;
  hash: string;
  modifiedAt: string;
  noAutoReload: boolean;
  validation: ValidationResult;
}

export interface SaveRawConfigRequest {
  yaml: string;
  expectedHash?: string;
  reload?: boolean;
  backupNote?: string;
}

export interface SaveRawConfigResponse {
  hash: string;
  modifiedAt: string;
  backupId: string;
  reloaded: boolean;
  hotReloadable: boolean;
  restartRequired: boolean;
  restartReason?: string;
  validation: ValidationResult;
}

export interface ConfigBackup {
  id: string;
  createdAt: string;
  hash: string;
  sizeBytes: number;
  source: BackupSource;
  note: string;
}

export interface ConfigBackupDetail extends ConfigBackup {
  yaml: string;
}

export interface RollbackResponse {
  restoredId: string;
  safetyBackupId: string;
  hash: string;
  reloaded: boolean;
  hotReloadable?: boolean;
  restartRequired?: boolean;
}

// ---------------------------------------------------------------------------
// Structured Settings (Gate + Manager) & Binary Info
// ---------------------------------------------------------------------------

export interface QuotaSettings {
  enabled: boolean;
  ops: number;
  burst: number;
  maxEntries: number;
}

export interface GateSettings {
  noAutoReload: boolean;
  network: {
    bind: string;
    onlineMode: boolean;
    onlineModeKickExistingPlayers: boolean;
    forceKeyAuthentication: boolean;
    connectionTimeout: string;
    readTimeout: string;
    writeTimeout: string;
    acceptTransfers: boolean;
    bungeePluginChannelEnabled: boolean;
    builtinCommands: boolean;
    requireBuiltinCommandPermissions: boolean;
    announceProxyCommands: boolean;
    announceForge: boolean;
    brandSuffix: string;
    shutdownReason: string;
    debug: boolean;
  };
  forwarding: {
    mode: ForwardingMode;
    velocitySecret: string;
    bungeeGuardSecret: string;
    velocitySecretSet?: boolean;
    bungeeGuardSecretSet?: boolean;
    proxyProtocol: boolean;
    proxyProtocolBackend: boolean;
    proxyProtocolTrustedProxies: string[];
    shouldPreventClientProxyConnections: boolean;
  };
  compression: {
    threshold: number;
    level: number;
  };
  quota: {
    connections: QuotaSettings;
    logins: QuotaSettings;
  };
  packetLimiter: {
    interval: string;
    packetsPerSecond: number;
    bytesPerSecond: number;
  };
  connect: {
    enabled: boolean;
    name: string;
    allowOfflineModePlayers: boolean;
    enforcePassthrough: boolean;
    watchServiceAddr: string;
    tokenFilePath: string;
    service: {
      enabled: boolean;
      addr: string;
      publicTunnelServiceAddr: string;
      overrideRegistration: boolean;
    };
  };
  query: {
    enabled: boolean;
    port: number;
    showPlugins: boolean;
  };
  api: {
    enabled: boolean;
    bind: string;
  };
  healthService: {
    enabled: boolean;
    bind: string;
  };
  bedrock: {
    enabled: boolean;
    geyserListenAddr: string;
    usernameFormat: string;
    preserveDotPrefix: boolean;
    managedEnabled: boolean;
  };
  via: {
    enabled: boolean;
    mode: 'subprocess' | 'embedded';
    bind: string;
    version: string;
  };
}

export interface GateSettingsUpdateRequest extends Partial<GateSettings> {
  reload?: boolean;
}

export interface ManagerSettings {
  runtimeMode: RuntimeMode;
  externalApiBind: string;
  gateBinaryPath: string;
  configPath: string;
  workingDir: string;
  extraArgs: string[];
  autoStart: boolean;
  autoRestart: boolean;
  restartDelayMs: number;
  slpProbeIntervalSec: number;
  maxBackups: number;
  panelApiTokenEnabled: boolean;
}

export type ManagerSettingsUpdateRequest = Partial<ManagerSettings>;

export interface BinaryInfo {
  found: boolean;
  path: string | null;
  version: string | null;
  os: string;
  arch: string;
  error: string;
}

export interface DetectBinaryRequest {
  binaryPath?: string;
}

export type ProxyKernelType = 'gate_extra' | 'official';
export type InstallKernelTarget = ProxyKernelType | 'both';

export interface BuildEnvironmentInfo {
  os: string;
  arch: string;
  goFound: boolean;
  goVersion: string | null;
  goPath: string | null;
  gitFound: boolean;
  gitPath: string | null;
}

export interface InstalledKernelItem {
  kernel: ProxyKernelType;
  installed: boolean;
  active: boolean;
  path: string | null;
  version: string | null;
  os: string;
  arch: string;
  error: string;
}

export interface KernelInventoryResponse {
  activeKernel: ProxyKernelType | 'custom' | 'none';
  activeBinaryPath: string;
  kernels: {
    gateExtra: InstalledKernelItem;
    official: InstalledKernelItem;
  };
  buildEnv: BuildEnvironmentInfo;
}

export interface SwitchKernelRequest {
  kernel: ProxyKernelType;
}

export interface InstallBinaryRequest {
  kernel?: InstallKernelTarget;
  version?: string;
  forceRebuild?: boolean;
  buildFromSource?: boolean;
  targetOs?: string;
  targetArch?: string;
  activeKernel?: ProxyKernelType;
}

export interface InstallBinaryResponse {
  installed: boolean;
  path: string;
  version: string;
  sha256Verified: boolean;
  kernel?: InstallKernelTarget;
  method?: 'release_download' | 'source_build' | 'existing_local';
  os?: string;
  arch?: string;
  installedKernels?: InstallBinaryResponse[];
}

export type BinaryInstallResult = InstallBinaryResponse;

// ---------------------------------------------------------------------------
// Console Logs
// ---------------------------------------------------------------------------

export interface LogEntry {
  id: number;
  timestamp: string;
  level: LogLevel;
  logger: string;
  message: string;
  fields?: Record<string, unknown>;
  raw: string;
}

export interface LogsResponse {
  entries: LogEntry[];
  hasMore: boolean;
}

// ---------------------------------------------------------------------------
// WebSocket Contracts
// ---------------------------------------------------------------------------

export interface WsFrame<T = unknown> {
  type: string;
  timestamp: string;
  payload: T;
}

export type WsLogEvent =
  | { type: 'log.snapshot'; timestamp: string; payload: { entries: LogEntry[] } }
  | { type: 'log.entry'; timestamp: string; payload: LogEntry }
  | { type: 'log.dropped'; timestamp: string; payload: { count: number } }
  | { type: 'pong'; timestamp: string; payload: Record<string, never> };

export type WsOpsEvent =
  | { type: 'runtime.status'; timestamp: string; payload: Partial<SystemStatus> }
  | { type: 'metrics.tick'; timestamp: string; payload: MetricPoint }
  | {
      type: 'server.health';
      timestamp: string;
      payload: { serverName?: string; address: string; health: BackendHealth };
    }
  | {
      type: 'player.snapshot';
      timestamp: string;
      payload: { supported: boolean; players: OnlinePlayer[] };
    }
  | { type: 'player.join'; timestamp: string; payload: OnlinePlayer }
  | {
      type: 'player.leave';
      timestamp: string;
      payload: { uuid: string; username: string; server: string; reason?: string };
    }
  | {
      type: 'player.switch';
      timestamp: string;
      payload: { uuid: string; username: string; fromServer: string; toServer: string };
    }
  | {
      type: 'config.reloaded';
      timestamp: string;
      payload: { hash: string; modifiedAt: string; source: 'panel' | 'external' };
    }
  | {
      type: 'listeners.changed';
      timestamp: string;
      payload: {
        engine?: ListenerEngine;
        lines?: ProxyLine[];
        affectedListeners?: string[];
        unaffectedListeners?: string[];
      };
    }
  | {
      type: 'notification';
      timestamp: string;
      payload: { severity: 'info' | 'warn' | 'error'; title: string; message: string };
    }
  | { type: 'pong'; timestamp: string; payload: Record<string, never> };

export type WsEvent = WsOpsEvent | WsLogEvent;

export type WsClientMessage =
  | { type: 'ping' }
  | {
      type: 'subscribe';
      channels?: Array<'runtime' | 'metrics' | 'health' | 'players' | 'config' | 'listeners'>;
    }
  | { type: 'log.filter'; levels?: LogLevel[]; search?: string }
  | { type: 'log.pause' }
  | { type: 'log.resume' };

// ---------------------------------------------------------------------------
// First-Run Setup, Port Inventory & Authentication
// ---------------------------------------------------------------------------

export type EnvironmentCheckSeverity = 'info' | 'warn' | 'error';

export interface EnvironmentCheckItem {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  severity: EnvironmentCheckSeverity;
}

export interface PortSummaryItem {
  role: PortRole;
  bind: string;
  host: string;
  port: number;
  inUse: boolean;
  owner?: string;
  publicExposed: boolean;
  lineId?: string;
}

export interface SetupStatus {
  initialized: boolean;
  hasAdmin: boolean;
  gateBinaryFound: boolean;
  gateBinaryPath: string | null;
  gateBinaryVersion: string | null;
  gateExtraAvailable: boolean;
  gateApiBind: string;
  webPanelPort: number;
  dataDir: string;
  checks: EnvironmentCheckItem[];
  ports: PortSummaryItem[];
}

export interface SetupInitializeRequest {
  adminUsername: string;
  adminPassword: string;
  gateApiBind?: string;
  allowPublicApiBind?: boolean;
  runtimeMode?: RuntimeMode;
  gateBinaryPath?: string;
  externalApiBind?: string;
  installGate?: SetupInstallGateMode;
  activeKernel?: ProxyKernelType;
}

export interface AuthUser {
  username: string;
  createdAt: string;
  updatedAt: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  user: AuthUser;
  expiresAt: string;
}

export interface SetupInitializeResponse extends LoginResponse {
  initialized?: boolean;
  gateInstalled?: boolean;
  gateBinaryPath?: string | null;
  gateBinaryVersion?: string | null;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface AuthSession {
  user: AuthUser;
  expiresAt: string;
}

// ---------------------------------------------------------------------------
// Proxy Listeners (Multi-Port & Multi-Domain Forwarding)
// ---------------------------------------------------------------------------

export type ProxyLineRuntimeStatus = 'active' | 'disabled' | 'error' | 'stopped';

export interface ProxyLineInput {
  id?: string;
  name: string;
  enabled: boolean;
  mode: ProxyLineMode;
  listenHost: string;
  listenPort: number;
  hosts: string[];
  targetHost: string;
  targetPort: number;
  strategy?: LiteStrategy | '';
  proxyProtocol?: boolean;
  tcpShieldRealIP?: boolean;
  modifyVirtualHost?: boolean;
  hypixelOptimization?: boolean;
  cachePingTTL?: string;
  fallback?: LiteFallbackStatus | null;
}

export interface ProxyLine extends ProxyLineInput {
  id: string;
  runtimeStatus?: ProxyLineRuntimeStatus;
  runtimeError?: string | null;
  activeConnections?: number | null;
  targetHealth?: BackendHealth | null;
  updatedAt?: string;
}

export type PortConflictSeverity = 'error' | 'warn';

export interface PortConflictIssue {
  severity: PortConflictSeverity;
  code: string;
  field: string;
  message: string;
  role?: PortRole;
  conflictingWith?: string;
  lineId?: string;
}

export interface ListenerValidationResult {
  valid: boolean;
  issues: PortConflictIssue[];
  portInventory: PortSummaryItem[];
}

export interface ListenersState {
  engine: ListenerEngine;
  engineDetail: string;
  lines: ProxyLine[];
  portInventory: PortSummaryItem[];
  hotReloadSupported: boolean;
}

export interface ListenerSaveResponse {
  line?: ProxyLine;
  lines: ProxyLine[];
  hotReloaded: boolean;
  affectedListeners: string[];
  unaffectedListeners: string[];
  restartRequired: boolean;
  message: string;
}

export interface QuickForwardRequest {
  name?: string;
  targetHost: string;
  targetPort: number;
  listenHost?: string;
  listenPort?: number;
  host?: string;
  hypixelOptimization?: boolean;
  modifyVirtualHost?: boolean;
  proxyProtocol?: boolean;
  cachePingTTL?: string;
  autoStartGate?: boolean;
  verifyConnection?: boolean;
}

export interface NetworkDiagnosticRequest {
  target: string;
  listen?: string;
  virtualHost?: string;
  hypixelOptimization?: boolean;
  samples?: number;
}

export interface DNSDiagnostic {
  host: string;
  resolvedIps: string[];
  lookupMs: number | null;
  srvRecord?: string;
  srvMs?: number | null;
  error?: string;
}

export interface ProxySegmentDiagnostic {
  listenAddr: string;
  active: boolean;
  activeConnections: number;
  rttMs: number | null;
  status: 'healthy' | 'degraded' | 'unreachable' | 'stopped';
  detail?: string;
}

export interface TargetSegmentDiagnostic {
  targetAddr: string;
  dialedAddr: string;
  samples: number;
  succeeded: number;
  failed: number;
  lossPercent: number;
  tcpMinMs: number | null;
  tcpAvgMs: number | null;
  tcpMaxMs: number | null;
  jitterMs: number | null;
  slpAvgMs: number | null;
  serverVersion?: string;
  serverBrand?: string;
  protocol?: number | null;
  onlinePlayers?: number | null;
  maxPlayers?: number | null;
  motd?: string;
  status: 'healthy' | 'degraded' | 'congested' | 'unreachable';
  error?: string;
}

export interface TCPKernelInfo {
  supported: boolean;
  kernelRttMs?: number | null;
  kernelRttVarMs?: number | null;
  retransmits?: number | null;
  totalRetrans?: number | null;
  retransmitRatePct?: number | null;
  sndCwnd?: number | null;
  sndMss?: number | null;
  sendQueueBytes?: number | null;
}

export interface NetworkDiagnosticReport {
  source: 'gate_extra' | 'manager_host';
  os: string;
  checkedAt: string;
  durationMs: number;
  dns: DNSDiagnostic;
  proxySegment: ProxySegmentDiagnostic;
  targetSegment: TargetSegmentDiagnostic;
  tcpInfo: TCPKernelInfo;
  traffic: {
    totalIngressBytes: number;
    totalEgressBytes: number;
  };
  verdict: 'healthy' | 'degraded' | 'congested' | 'unreachable';
  recommendations: string[];
}

export interface QuickForwardResponse {
  line: ProxyLine;
  lines: ProxyLine[];
  gateAutoStarted: boolean;
  hotReloaded: boolean;
  affectedListeners: string[];
  unaffectedListeners: string[];
  listenerActive: boolean;
  verification: PingResult | null;
  diagnostics?: NetworkDiagnosticReport | null;
  connectAddress: string;
  message: string;
}

// ---------------------------------------------------------------------------
// Gate Extra Multi-Listener YAML & Runtime Inspect Contract
// ---------------------------------------------------------------------------

export interface GateExtraListenerConfig {
  id: string;
  name?: string;
  enabled?: boolean;
  listen: string;
  hosts?: string | string[];
  backend: string | string[];
  strategy?: LiteStrategy | '';
  proxyProtocol?: boolean;
  tcpShieldRealIP?: boolean;
  modifyVirtualHost?: boolean;
  hypixelOptimization?: boolean;
  cachePingTTL?: string | number;
  fallback?: LiteFallbackStatus | null;
}

export interface GateExtraConfig {
  listeners?: GateExtraListenerConfig[];
}

export interface GateExtraRuntimeListenerLine {
  id: string;
  name: string;
  enabled: boolean;
  hosts: string[];
  backend: string[];
  hypixelOptimization?: boolean;
}

export interface GateExtraRuntimeListener {
  listen: string;
  sharedWithPrimary: boolean;
  active: boolean;
  activeConnections: number;
  generation: number;
  routeCount: number;
  error?: string;
  lines: GateExtraRuntimeListenerLine[];
}

export interface GateExtraLastReload {
  started: string[];
  stopped: string[];
  updated: string[];
  affected: string[];
  unaffected: string[];
}

export interface GateExtraListenersInspectResponse {
  engine: 'gate_extra';
  version: string;
  hotReloadSupported: boolean;
  primaryBind: string;
  listeners: GateExtraRuntimeListener[];
  lastReload: GateExtraLastReload;
  totalIngressBytes?: number;
  totalEgressBytes?: number;
}

// ---------------------------------------------------------------------------
// Complete Gate config.yml TypeScript Model
// ---------------------------------------------------------------------------

export interface GateAuthConfig {
  sessionServerUrl?: string;
  privateKeyBits?: number;
}

export interface GatePermissionsConfig {
  default?: string[];
  players?: Record<string, string[]>;
  deny?: Record<string, string[]>;
}

export interface GateStatusConfig {
  motd?: string;
  showMaxPlayers?: number;
  versionName?: string;
  favicon?: string;
  logPingRequests?: boolean;
  announceForge?: boolean;
}

export interface GateForwardingConfig {
  mode?: ForwardingMode;
  velocitySecret?: string;
  bungeeGuardSecret?: string;
}

export interface GateCompressionConfig {
  threshold?: number;
  level?: number;
}

export interface GateQuotaConfig {
  connections?: Partial<QuotaSettings>;
  logins?: Partial<QuotaSettings>;
}

export interface GatePacketLimiterConfig {
  interval?: string;
  packetsPerSecond?: number;
  bytesPerSecond?: number;
}

export interface GateQueryConfig {
  enabled?: boolean;
  port?: number;
  showPlugins?: boolean;
}

export interface GateLiteRouteConfig {
  host: string | string[];
  backend: string | string[];
  strategy?: LiteStrategy | '';
  cachePingTTL?: string | number;
  proxyProtocol?: boolean;
  tcpShieldRealIP?: boolean;
  realIP?: boolean; // deprecated alias for tcpShieldRealIP
  modifyVirtualHost?: boolean;
  hypixelOptimization?: boolean;
  fallback?: LiteFallbackStatus | null;
}

export interface GateLiteConfig {
  enabled?: boolean;
  routes?: GateLiteRouteConfig[];
}

export interface GateBedrockManagedConfig {
  enabled?: boolean;
  engine?: 'geyserlite' | 'java';
  geyserlite?: {
    mode?: 'subprocess' | 'embedded';
    binaryPath?: string;
    libraryPath?: string;
    version?: string;
    mirror?: string;
    offline?: boolean;
    extraArgs?: string[];
  };
  java?: {
    jarUrl?: string;
    dataDir?: string;
    javaPath?: string;
    autoUpdate?: boolean;
    extraArgs?: string[];
  };
  configOverrides?: Record<string, unknown>;
}

export interface GateBedrockConfig {
  enabled?: boolean;
  geyserListenAddr?: string;
  usernameFormat?: string;
  preserveDotPrefix?: boolean;
  floodgateKeyPath?: string;
  backendFloodgate?: {
    enabled?: boolean;
    allowedServers?: string[];
    unlinkedIdentity?: 'gate' | 'floodgate';
  };
  managed?: boolean | GateBedrockManagedConfig;
}

export interface GateViaConfig {
  enabled?: boolean;
  mode?: 'subprocess' | 'embedded';
  bind?: string;
  binaryPath?: string;
  libraryPath?: string;
  version?: string;
  mirror?: string;
  offline?: boolean;
  maxDynamicBackends?: number;
  dynamicBackendMemoryMB?: number;
}

export interface GateJavaConfig {
  bind?: string;
  onlineMode?: boolean;
  onlineModeKickExistingPlayers?: boolean;
  offlineModeUsernameBlacklist?: string[];
  offlineModeUsernameBlacklistScope?: 'all' | 'connect';
  offlineModeUsernameBlacklistReason?: string;
  auth?: GateAuthConfig;
  forceKeyAuthentication?: boolean;
  servers?: Record<string, string>;
  try?: string[];
  forcedHosts?: Record<string, string[]>;
  failoverOnUnexpectedServerDisconnect?: boolean;
  connectionTimeout?: string;
  readTimeout?: string;
  writeTimeout?: string;
  brandSuffix?: string;
  acceptTransfers?: boolean;
  bungeePluginChannelEnabled?: boolean;
  builtinCommands?: boolean;
  requireBuiltinCommandPermissions?: boolean;
  builtinCommandRefusedMessage?: string;
  announceProxyCommands?: boolean;
  permissions?: GatePermissionsConfig;
  shutdownReason?: string;
  debug?: boolean;
  shouldPreventClientProxyConnections?: boolean;
  announceForge?: boolean;
  status?: GateStatusConfig;
  forwarding?: GateForwardingConfig;
  compression?: GateCompressionConfig;
  quota?: GateQuotaConfig;
  packetLimiter?: GatePacketLimiterConfig;
  proxyProtocol?: boolean;
  proxyProtocolBackend?: boolean;
  proxyProtocolTrustedProxies?: string[];
  query?: GateQueryConfig;
  lite?: GateLiteConfig;
  bedrock?: boolean | GateBedrockConfig;
  via?: GateViaConfig;
}

export interface GateConnectConfig {
  enabled?: boolean;
  name?: string;
  allowOfflineModePlayers?: boolean;
  enforcePassthrough?: boolean;
  watchServiceAddr?: string;
  tokenFilePath?: string;
  bedrockPrincipal?: {
    mode?: 'off' | 'require';
    issuer?: string;
    trustDomain?: string;
    audience?: string;
    keys?: unknown[];
  };
  service?: {
    enabled?: boolean;
    addr?: string;
    publicTunnelServiceAddr?: string;
    overrideRegistration?: boolean;
  };
}

export interface GateApiConfig {
  enabled?: boolean;
  bind?: string;
}

export interface GateHealthServiceConfig {
  enabled?: boolean;
  bind?: string;
}

export interface GateConfig {
  config?: GateJavaConfig;
  healthService?: GateHealthServiceConfig;
  connect?: GateConnectConfig;
  api?: GateApiConfig;
  extra?: GateExtraConfig;
  noAutoReload?: boolean;
}
