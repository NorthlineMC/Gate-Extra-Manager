export interface GateRpcStatusResponse {
  version?: string;
  mode?: 'PROXY_MODE_CLASSIC' | 'PROXY_MODE_LITE' | string;
  classic?: {
    players?: number;
    servers?: number;
  };
  lite?: {
    connections?: number;
    routes?: number;
  };
}

export interface GateRpcBedrockData {
  xuid?: string;
  deviceOs?: string;
  device_os?: string;
  language?: string;
  uiProfile?: string;
  ui_profile?: string;
  inputMode?: string;
  input_mode?: string;
  linkedPlayer?: string;
  linked_player?: string;
}

export interface GateRpcPlayer {
  id: string;
  username: string;
  bedrock?: GateRpcBedrockData;
}

export interface GateRpcServer {
  name: string;
  address: string;
  players?: number;
}

export interface GateRpcGetConfigResponse {
  payload: string;
  version: string;
}

/**
 * Response from GateService/ValidateConfig on HTTP 200.
 * Note: Stock Gate throws `GateRpcError` (HTTP 400 `invalid_argument` for semantic errors,
 * HTTP 500 `unknown` for YAML syntax errors) instead of returning an `errors` array.
 */
export interface GateRpcValidateConfigResponse {
  warnings?: string[];
}

export interface GateRpcApplyConfigResponse {
  warnings?: string[];
  version?: string;
}

export interface GateExtraListenerLineStatus {
  id: string;
  name: string;
  enabled: boolean;
  hosts: string[];
  backend: string[];
}

export interface GateExtraListenerGroupStatus {
  listen: string;
  sharedWithPrimary: boolean;
  active: boolean;
  activeConnections: number;
  generation: number;
  routeCount: number;
  error?: string;
  lines: GateExtraListenerLineStatus[];
}

export interface GateExtraListenersResponse {
  engine: string;
  version?: string;
  hotReloadSupported?: boolean;
  primaryBind?: string;
  listeners: GateExtraListenerGroupStatus[];
  lastReload?: {
    started?: string[];
    stopped?: string[];
    updated?: string[];
    affected?: string[];
    unaffected?: string[];
  };
  totalIngressBytes?: number;
  totalEgressBytes?: number;
}

export class GateRpcError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = 'GateRpcError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function normalizeApiBaseUrl(apiBind: string): string {
  let normalized = apiBind.trim();
  const schemeMatch = /^(https?:\/\/)(.*)$/i.exec(normalized);
  const scheme = schemeMatch ? schemeMatch[1].toLowerCase() : 'http://';
  let hostPort = schemeMatch ? schemeMatch[2] : normalized;

  if (hostPort.startsWith(':')) {
    hostPort = `127.0.0.1${hostPort}`;
  } else if (hostPort.startsWith('0.0.0.0:')) {
    hostPort = `127.0.0.1:${hostPort.slice('0.0.0.0:'.length)}`;
  } else if (hostPort.startsWith('[::]:')) {
    hostPort = `[::1]:${hostPort.slice('[::]:'.length)}`;
  }

  return `${scheme}${hostPort}`.replace(/\/$/, '');
}

/**
 * ConnectRPC HTTP/1.1 JSON client for Minekube Gate's built-in `minekube.gate.v1.GateService`.
 */
export class GateRpcClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(apiBind: string, timeoutMs = 4000) {
    this.baseUrl = normalizeApiBaseUrl(apiBind);
    this.timeoutMs = timeoutMs;
  }

  private async call<TRes>(method: string, body: Record<string, unknown> = {}): Promise<TRes> {
    const url = `${this.baseUrl}/minekube.gate.v1.GateService/${method}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Connect-Protocol-Version': '1',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const text = await response.text();
    let json: Record<string, unknown> = {};
    if (text) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // non-JSON error
      }
    }

    if (!response.ok) {
      const code = typeof json.code === 'string' ? json.code : `http_${response.status}`;
      const message =
        typeof json.message === 'string'
          ? json.message
          : text || `Gate RPC ${method} failed with HTTP ${response.status}`;
      throw new GateRpcError(code, message, response.status);
    }

    return json as TRes;
  }

  public getStatus(): Promise<GateRpcStatusResponse> {
    return this.call<GateRpcStatusResponse>('GetStatus', {});
  }

  public listPlayers(servers?: string[]): Promise<{ players?: GateRpcPlayer[] }> {
    return this.call<{ players?: GateRpcPlayer[] }>(
      'ListPlayers',
      servers && servers.length > 0 ? { servers } : {},
    );
  }

  public listServers(): Promise<{ servers?: GateRpcServer[] }> {
    return this.call<{ servers?: GateRpcServer[] }>('ListServers', {});
  }

  public registerServer(name: string, address: string): Promise<Record<string, unknown>> {
    return this.call('RegisterServer', { name, address });
  }

  public unregisterServer(name: string): Promise<Record<string, unknown>> {
    return this.call('UnregisterServer', { name });
  }

  public connectPlayer(player: string, server: string): Promise<Record<string, unknown>> {
    return this.call('ConnectPlayer', { player, server });
  }

  public disconnectPlayer(player: string, reason?: string): Promise<Record<string, unknown>> {
    return this.call('DisconnectPlayer', reason ? { player, reason } : { player });
  }

  public getConfig(): Promise<GateRpcGetConfigResponse> {
    return this.call<GateRpcGetConfigResponse>('GetConfig', {});
  }

  public validateConfig(config: string): Promise<GateRpcValidateConfigResponse> {
    return this.call<GateRpcValidateConfigResponse>('ValidateConfig', { config });
  }

  public applyConfig(params: {
    config?: string;
    mergePatch?: string;
    persist?: boolean;
    ifMatch?: string;
  }): Promise<GateRpcApplyConfigResponse> {
    const body: Record<string, unknown> = {
      persist: params.persist ?? false,
    };
    if (params.mergePatch !== undefined) {
      body.mergePatch = params.mergePatch;
    } else if (params.config !== undefined) {
      body.config = params.config;
    }
    if (params.ifMatch) {
      body.ifMatch = params.ifMatch;
    }
    return this.call<GateRpcApplyConfigResponse>('ApplyConfig', body);
  }

  /**
   * Gate Extra native runtime listener inspection endpoint (`GET /extra/v1/listeners`).
   * Throws `GateRpcError` (typically `http_404`) when talking to stock Minekube Gate.
   */
  public async getExtraListeners(): Promise<GateExtraListenersResponse> {
    const url = `${this.baseUrl}/extra/v1/listeners`;
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const text = await response.text();
    let json: Record<string, unknown> = {};
    if (text) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // non-JSON response
      }
    }

    if (!response.ok) {
      const code = typeof json.code === 'string' ? json.code : `http_${response.status}`;
      const message =
        typeof json.message === 'string'
          ? json.message
          : text || `Gate Extra /extra/v1/listeners failed with HTTP ${response.status}`;
      throw new GateRpcError(code, message, response.status);
    }

    return json as unknown as GateExtraListenersResponse;
  }

  /**
   * Gate Extra native segmented network diagnostics endpoint (`POST /extra/v1/diagnostics`).
   */
  public async runExtraDiagnostics(req: {
    target: string;
    listen?: string;
    virtualHost?: string;
    hypixelOptimization?: boolean;
    samples?: number;
  }): Promise<import('@gate-manager/shared').NetworkDiagnosticReport> {
    const url = `${this.baseUrl}/extra/v1/diagnostics`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(15000),
    });

    const text = await response.text();
    let json: Record<string, unknown> = {};
    if (text) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // non-JSON response
      }
    }

    if (!response.ok) {
      const code = typeof json.code === 'string' ? json.code : `http_${response.status}`;
      const message =
        typeof json.message === 'string'
          ? json.message
          : text || `Gate Extra /extra/v1/diagnostics failed with HTTP ${response.status}`;
      throw new GateRpcError(code, message, response.status);
    }

    return json as unknown as import('@gate-manager/shared').NetworkDiagnosticReport;
  }
}
