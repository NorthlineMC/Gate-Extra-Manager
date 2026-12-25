import type {
  ApiResponse,
  AuthSession,
  AuthUser,
  BackendServer,
  BinaryInfo,
  ChangePasswordRequest,
  ConfigBackup,
  ConfigBackupDetail,
  CreateServerRequest,
  DeleteServerResponse,
  DetectBinaryRequest,
  FaviconUploadResponse,
  GateSettings,
  GateSettingsUpdateRequest,
  InstallBinaryRequest,
  InstallBinaryResponse,
  KernelInventoryResponse,
  ProxyKernelType,
  LiteRoute,
  LiteRouteInput,
  LiteRouteTestRequest,
  LiteRouteTestResult,
  LoginRequest,
  LoginResponse,
  LogsResponse,
  ManagerSettings,
  ManagerSettingsUpdateRequest,
  MetricsRange,
  MetricsResponse,
  MotdConfig,
  MotdUpdateRequest,
  PingRequest,
  PingResult,
  PlayerBroadcastRequest,
  PlayerBroadcastResponse,
  PlayerKickRequest,
  PlayerKickResponse,
  PlayerMessageRequest,
  PlayerMessageResponse,
  PlayersResponse,
  PlayerTransferRequest,
  PlayerTransferResponse,
  PortSummaryItem,
  RawConfigResponse,
  RollbackResponse,
  RoutingModeUpdateRequest,
  RoutingModeUpdateResponse,
  RoutingState,
  RuntimeActionResponse,
  SaveRawConfigRequest,
  SaveRawConfigResponse,
  SetupInitializeRequest,
  SetupInitializeResponse,
  SetupStatus,
  SystemStatus,
  UpdateServerRequest,
  ValidationResult,
} from '@gate-manager/shared';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const API_BASE = '/api/v1';

export const AUTH_TOKEN_STORAGE_KEY = 'gate_manager_api_token';

type UnauthorizedHandler = () => void;
type SetupRequiredHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;
let setupRequiredHandler: SetupRequiredHandler | null = null;

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string): void {
  try {
    localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
  } catch {
    // ignore storage errors
  }
}

export function clearAuthToken(): void {
  try {
    localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

export function setSetupRequiredHandler(handler: SetupRequiredHandler | null): void {
  setupRequiredHandler = handler;
}

function getAuthHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export interface ApiRequestInit extends RequestInit {
  skipAuthRedirect?: boolean;
}

export async function request<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
  const { skipAuthRedirect = false, ...fetchInit } = init;
  const headers: Record<string, string> = {
    ...getAuthHeaders(),
    ...(fetchInit.headers as Record<string, string> | undefined),
  };

  if (fetchInit.body && !(fetchInit.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...fetchInit,
      headers,
    });
  } catch (err) {
    throw new ApiClientError(
      0,
      'NETWORK_ERROR',
      err instanceof Error ? err.message : 'Unable to reach Gate Manager API server',
    );
  }

  let body: ApiResponse<T> | null = null;
  try {
    body = (await response.json()) as ApiResponse<T>;
  } catch {
    if (response.status === 401 && !skipAuthRedirect && !path.startsWith('/auth/login')) {
      unauthorizedHandler?.();
    }
    throw new ApiClientError(
      response.status,
      'INVALID_RESPONSE',
      `HTTP ${response.status} ${response.statusText}`,
    );
  }

  if (!body.ok) {
    const code = body.error?.code || 'UNKNOWN_ERROR';
    if (
      !skipAuthRedirect &&
      (code === 'SETUP_REQUIRED' || response.status === 428) &&
      !path.startsWith('/setup/')
    ) {
      setupRequiredHandler?.();
    } else if (
      !skipAuthRedirect &&
      (response.status === 401 || code === 'UNAUTHORIZED') &&
      !path.startsWith('/auth/login') &&
      !path.startsWith('/setup/')
    ) {
      unauthorizedHandler?.();
    }

    throw new ApiClientError(
      response.status,
      code,
      body.error?.message || `HTTP ${response.status}`,
      body.error?.details,
    );
  }

  return body.data;
}

export const api = {
  // Setup & Auth
  getSetupStatus: () =>
    request<SetupStatus>('/setup/status', { skipAuthRedirect: true }),

  initializeSetup: (payload: SetupInitializeRequest) =>
    request<SetupInitializeResponse>('/setup/initialize', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuthRedirect: true,
    }),

  login: (payload: LoginRequest) =>
    request<LoginResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuthRedirect: true,
    }),

  logout: () =>
    request<{ loggedOut?: boolean }>('/auth/logout', {
      method: 'POST',
      body: JSON.stringify({}),
      skipAuthRedirect: true,
    }),

  me: (init?: ApiRequestInit) => request<AuthSession>('/auth/me', init),

  changePassword: (payload: ChangePasswordRequest) =>
    request<{ user?: AuthUser; updated?: boolean }>('/auth/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Ports inventory (from listeners backend)
  getPorts: async (): Promise<PortSummaryItem[]> => {
    const res = await request<
      PortSummaryItem[] | { ports?: PortSummaryItem[]; portInventory?: PortSummaryItem[] }
    >('/ports');
    if (Array.isArray(res)) return res;
    if (Array.isArray(res?.ports)) return res.ports;
    if (Array.isArray(res?.portInventory)) return res.portInventory;
    return [];
  },

  // Runtime & Telemetry
  getStatus: () => request<SystemStatus>('/status'),

  startRuntime: () =>
    request<RuntimeActionResponse>('/runtime/start', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  stopRuntime: (gracefulTimeoutMs = 5000) =>
    request<RuntimeActionResponse>('/runtime/stop', {
      method: 'POST',
      body: JSON.stringify({ gracefulTimeoutMs }),
    }),

  restartRuntime: () =>
    request<RuntimeActionResponse>('/runtime/restart', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  reloadRuntime: () =>
    request<RuntimeActionResponse>('/runtime/reload', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getMetrics: (range: MetricsRange = '1h') =>
    request<MetricsResponse>(`/metrics?range=${encodeURIComponent(range)}`),

  // Servers & Routing
  getRouting: () => request<RoutingState>('/routing'),

  setRoutingMode: (payload: RoutingModeUpdateRequest) =>
    request<RoutingModeUpdateResponse>('/routing/mode', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  createServer: (payload: CreateServerRequest) =>
    request<
      BackendServer & { reloaded?: boolean; hotReloadable?: boolean; restartRequired?: boolean }
    >('/servers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateServer: (name: string, payload: UpdateServerRequest) =>
    request<
      BackendServer & { reloaded?: boolean; hotReloadable?: boolean; restartRequired?: boolean }
    >(`/servers/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteServer: (name: string, cleanupRefs = true, reload = true) =>
    request<
      DeleteServerResponse & {
        reloaded?: boolean;
        hotReloadable?: boolean;
        restartRequired?: boolean;
      }
    >(
      `/servers/${encodeURIComponent(name)}?cleanupRefs=${cleanupRefs}&reload=${reload}`,
      { method: 'DELETE' },
    ),

  updateTryOrder: (payload: {
    try: string[];
    failoverOnUnexpectedServerDisconnect: boolean;
    reload?: boolean;
  }) =>
    request<{
      try: string[];
      failoverOnUnexpectedServerDisconnect: boolean;
      reloaded?: boolean;
      hotReloadable?: boolean;
      restartRequired?: boolean;
    }>('/routing/try', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  updateForcedHosts: (payload: {
    forcedHosts: Record<string, string[]>;
    reload?: boolean;
  }) =>
    request<{
      forcedHosts: Record<string, string[]>;
      reloaded?: boolean;
      hotReloadable?: boolean;
      restartRequired?: boolean;
    }>('/routing/forced-hosts', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  updateLiteRoutes: (payload: { routes: LiteRouteInput[]; reload?: boolean }) =>
    request<{
      routes: LiteRoute[];
      warnings: string[];
      reloaded?: boolean;
      hotReloadable?: boolean;
      restartRequired?: boolean;
    }>('/lite/routes', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  testLiteRoute: (payload: LiteRouteTestRequest) =>
    request<LiteRouteTestResult>('/lite/routes/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  pingServer: (payload: PingRequest) =>
    request<PingResult>('/ping', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Players
  getPlayers: (params?: {
    search?: string;
    server?: string;
    protocol?: string;
    sort?: string;
    order?: 'asc' | 'desc';
  }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.server) qs.set('server', params.server);
    if (params?.protocol) qs.set('protocol', params.protocol);
    if (params?.sort) qs.set('sort', params.sort);
    if (params?.order) qs.set('order', params.order);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<PlayersResponse>(`/players${suffix}`);
  },

  transferPlayer: (uuid: string, payload: PlayerTransferRequest) =>
    request<PlayerTransferResponse>(`/players/${encodeURIComponent(uuid)}/transfer`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  kickPlayer: (uuid: string, payload: PlayerKickRequest) =>
    request<PlayerKickResponse>(`/players/${encodeURIComponent(uuid)}/kick`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  messagePlayer: (uuid: string, payload: PlayerMessageRequest) =>
    request<PlayerMessageResponse>(`/players/${encodeURIComponent(uuid)}/message`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  broadcastMessage: (payload: PlayerBroadcastRequest) =>
    request<PlayerBroadcastResponse>('/players/broadcast', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // MOTD
  getMotd: () => request<MotdConfig>('/motd'),

  updateMotd: (payload: MotdUpdateRequest) =>
    request<MotdConfig & { reloaded?: boolean; hotReloadable?: boolean; restartRequired?: boolean }>(
      '/motd',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  uploadFaviconDataUri: (dataUri: string) =>
    request<FaviconUploadResponse>('/motd/favicon', {
      method: 'POST',
      body: JSON.stringify({ dataUri }),
    }),

  uploadFaviconFile: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<FaviconUploadResponse>('/motd/favicon', {
      method: 'POST',
      body: fd,
    });
  },

  // Logs
  getLogs: (params?: { limit?: number; level?: string; search?: string; beforeId?: number }) => {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.level) qs.set('level', params.level);
    if (params?.search) qs.set('search', params.search);
    if (params?.beforeId) qs.set('beforeId', String(params.beforeId));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<LogsResponse>(`/logs${suffix}`);
  },

  getLogsDownloadUrl: (level?: string, search?: string) => {
    const qs = new URLSearchParams({ format: 'text' });
    if (level) qs.set('level', level);
    if (search) qs.set('search', search);
    const token = getAuthToken();
    if (token) qs.set('token', token);
    return `${API_BASE}/logs?${qs.toString()}`;
  },

  // Config YAML & Backups
  getRawConfig: () => request<RawConfigResponse>('/config/raw'),

  validateConfig: (yaml: string) =>
    request<ValidationResult>('/config/validate', {
      method: 'POST',
      body: JSON.stringify({ yaml }),
    }),

  saveRawConfig: (payload: SaveRawConfigRequest) =>
    request<SaveRawConfigResponse>('/config/raw', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getBackups: () => request<{ backups: ConfigBackup[] }>('/config/backups'),

  getBackupDetail: (id: string) =>
    request<ConfigBackupDetail>(`/config/backups/${encodeURIComponent(id)}`),

  createBackup: (note: string) =>
    request<ConfigBackup>('/config/backups', {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),

  rollbackBackup: (id: string, reload = true) =>
    request<RollbackResponse>(`/config/backups/${encodeURIComponent(id)}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ reload }),
    }),

  // Settings
  getGateSettings: () => request<GateSettings>('/settings/gate'),

  updateGateSettings: (payload: GateSettingsUpdateRequest) =>
    request<
      GateSettings & { reloaded?: boolean; hotReloadable?: boolean; restartRequired?: boolean }
    >('/settings/gate', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getManagerSettings: () => request<ManagerSettings>('/settings/manager'),

  updateManagerSettings: (payload: ManagerSettingsUpdateRequest) =>
    request<ManagerSettings>('/settings/manager', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  detectBinary: (payload: DetectBinaryRequest = {}) =>
    request<BinaryInfo>('/settings/manager/detect-binary', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getKernels: () => request<KernelInventoryResponse>('/settings/manager/kernels'),

  switchKernel: (kernel: ProxyKernelType) =>
    request<KernelInventoryResponse>('/settings/manager/switch-kernel', {
      method: 'POST',
      body: JSON.stringify({ kernel }),
    }),

  installBinary: (payload: InstallBinaryRequest = { version: 'latest' }) =>
    request<InstallBinaryResponse>('/settings/manager/install-binary', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
