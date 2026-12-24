import type {
  ConfigDiffResult,
  GateConfig,
  MessageDeliveryType,
  MetricsRange,
  MetricsResponse,
  PingRequest,
  PingResult,
  PlayerBroadcastResponse,
  PlayerKickResponse,
  PlayerMessageResponse,
  PlayersResponse,
  PlayerTransferResponse,
  RoutingState,
  RuntimeActionResponse,
  RuntimeMode,
  SystemStatus,
} from '@gate-manager/shared';

import type { GateExtraListenersResponse } from '../services/gate-rpc-client.js';

export interface PlayerQuery {
  search?: string;
  server?: string;
  protocol?: string;
  edition?: string;
  sort?: string;
  order?: 'asc' | 'desc';
}

export interface RemoteValidationCheck {
  valid: boolean;
  warnings: string[];
  errors: string[];
}

export interface IGateRuntimeAdapter {
  readonly mode: RuntimeMode;

  init(): Promise<void>;
  dispose(): Promise<void>;
  onSettingsUpdated(): Promise<void>;

  start(): Promise<RuntimeActionResponse>;
  stop(gracefulTimeoutMs?: number): Promise<RuntimeActionResponse>;
  restart(): Promise<RuntimeActionResponse>;
  reload(): Promise<RuntimeActionResponse>;

  getStatus(): Promise<SystemStatus>;
  getMetrics(range: MetricsRange): Promise<MetricsResponse>;
  getRoutingState(): Promise<RoutingState>;

  getPlayers(query?: PlayerQuery): Promise<PlayersResponse>;
  transferPlayer(uuid: string, server: string): Promise<PlayerTransferResponse>;
  kickPlayer(uuid: string, reason?: string): Promise<PlayerKickResponse>;
  sendMessage(
    uuid: string,
    message: string,
    type: MessageDeliveryType,
  ): Promise<PlayerMessageResponse>;
  broadcast(
    message: string,
    type: MessageDeliveryType,
    server?: string,
  ): Promise<PlayerBroadcastResponse>;

  ping(req: PingRequest): Promise<PingResult>;

  syncServerAdded(name: string, address: string): Promise<void>;
  syncServerRemoved(name: string): Promise<void>;

  onConfigSaved(
    newConfig: GateConfig,
    diff: ConfigDiffResult,
    requestReload?: boolean,
  ): Promise<{
    reloaded: boolean;
    hotReloadable: boolean;
    restartRequired: boolean;
    restartReason?: string;
  }>;

  validateConfigRemote?(yaml: string): Promise<RemoteValidationCheck | null>;

  getRunningConfig(): GateConfig | null;
  isRunning(): boolean;
  getRunningApiBind(): string | null;
  getRunningBinaryPath(): string | null;
  applyExtraListeners?(
    listeners: Array<Record<string, unknown>>,
  ): Promise<{ applied: boolean; version?: string; warnings?: string[] }>;
  getExtraListenersStatus?(): Promise<GateExtraListenersResponse | null>;
}
