export const DEFAULT_MANAGER_PORT = 3001;
export const DEFAULT_VITE_PORT = 5173;
export const DEFAULT_GATE_API_BIND = '127.0.0.1:9090';
export const DEFAULT_GATE_BIND = '0.0.0.0:25565';
export const DEFAULT_HEALTH_SERVICE_BIND = '127.0.0.1:9091';

export const PORT_ROLES = [
  'web_panel',
  'gate_api',
  'mc_proxy',
  'target_server',
] as const;

export type PortRole = (typeof PORT_ROLES)[number];

export const PROXY_LINE_MODES = ['multi_port', 'multi_domain'] as const;
export type ProxyLineMode = (typeof PROXY_LINE_MODES)[number];

export const LISTENER_ENGINES = ['gate_extra', 'multi_instance'] as const;
export type ListenerEngine = (typeof LISTENER_ENGINES)[number];

export const SETUP_INSTALL_GATE_MODES = ['none', 'official', 'gate_extra', 'both'] as const;
export type SetupInstallGateMode = (typeof SETUP_INSTALL_GATE_MODES)[number];

export const SECRET_UNCHANGED_SENTINEL = '__UNCHANGED__';

export const DEFAULT_TRUSTED_PROXIES = [
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
] as const;

export const ERROR_CODES = {
  INVALID_REQUEST: 'INVALID_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  SETUP_REQUIRED: 'SETUP_REQUIRED',
  SETUP_ALREADY_COMPLETED: 'SETUP_ALREADY_COMPLETED',
  PORT_CONFLICT: 'PORT_CONFLICT',
  PORT_IN_USE: 'PORT_IN_USE',
  INVALID_PORT: 'INVALID_PORT',
  NOT_FOUND: 'NOT_FOUND',
  CONFIG_CONFLICT: 'CONFIG_CONFLICT',
  ALREADY_EXISTS: 'ALREADY_EXISTS',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNSUPPORTED_IN_MODE: 'UNSUPPORTED_IN_MODE',
  GATE_UNAVAILABLE: 'GATE_UNAVAILABLE',
  GATE_STOPPED: 'GATE_STOPPED',
  BINARY_NOT_FOUND: 'BINARY_NOT_FOUND',
  FORBIDDEN: 'FORBIDDEN',
  RATE_LIMITED: 'RATE_LIMITED',
  NODE_UNREACHABLE: 'NODE_UNREACHABLE',
  DRAINING_ACTIVE: 'DRAINING_ACTIVE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ApiErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const LITE_STRATEGIES = [
  'sequential',
  'random',
  'round-robin',
  'least-connections',
  'lowest-latency',
  'weighted',
] as const;

export const OUTBOUND_TYPES = ['direct', 'socks5', 'http_connect'] as const;
export type OutboundType = (typeof OUTBOUND_TYPES)[number];

export const IP_FAMILIES = ['auto', 'ipv4', 'ipv6', 'dual_stack'] as const;
export type IpFamily = (typeof IP_FAMILIES)[number];

export const OUTBOUND_STRATEGIES = [
  'sequential',
  'lowest_latency',
  'highest_success',
  'auto',
] as const;
export type OutboundSelectionStrategy = (typeof OUTBOUND_STRATEGIES)[number];

export const PROXY_PROTOCOL_MODES = ['off', 'send', 'receive', 'both'] as const;
export type ProxyProtocolMode = (typeof PROXY_PROTOCOL_MODES)[number];

export const HEALTH_CHECK_MODES = ['tcp', 'slp'] as const;
export type HealthCheckMode = (typeof HEALTH_CHECK_MODES)[number];

export const INSIGHTS_RANGES = ['1m', '5m', '15m', '1h', '6h', '24h'] as const;
export type InsightsRange = (typeof INSIGHTS_RANGES)[number];

export const NODE_KINDS = ['local', 'remote'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const NODE_STATUSES = ['online', 'degraded', 'offline', 'reconnecting'] as const;
export type NodeConnectionStatus = (typeof NODE_STATUSES)[number];

export const AUDIT_CATEGORIES = [
  'auth',
  'config',
  'listener',
  'runtime',
  'node',
  'security',
  'draining',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const FORWARDING_MODES = [
  'none',
  'legacy',
  'bungeeguard',
  'velocity',
] as const;

export const LOG_LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR'] as const;

export const RUNTIME_MODES = ['managed', 'external'] as const;

export const RUNTIME_STATES = [
  'stopped',
  'starting',
  'running',
  'reloading',
  'stopping',
  'error',
  'binary_not_found',
] as const;

export const LITE_IGNORED_SETTINGS = [
  'servers',
  'try',
  'forcedHosts',
  'onlineMode',
  'forwarding',
  'compression',
  'announceForge',
  'offlineModeUsernameBlacklist',
  'auth.privateKeyBits',
  'permissions',
  'brandSuffix',
  'status',
] as const;

export interface MinecraftColorDef {
  code: string;
  name: string;
  hex: string;
}

export const MINECRAFT_COLORS: Record<string, MinecraftColorDef> = {
  '0': { code: '0', name: 'black', hex: '#000000' },
  '1': { code: '1', name: 'dark_blue', hex: '#0000AA' },
  '2': { code: '2', name: 'dark_green', hex: '#00AA00' },
  '3': { code: '3', name: 'dark_aqua', hex: '#00AAAA' },
  '4': { code: '4', name: 'dark_red', hex: '#AA0000' },
  '5': { code: '5', name: 'dark_purple', hex: '#AA00AA' },
  '6': { code: '6', name: 'gold', hex: '#FFAA00' },
  '7': { code: '7', name: 'gray', hex: '#AAAAAA' },
  '8': { code: '8', name: 'dark_gray', hex: '#555555' },
  '9': { code: '9', name: 'blue', hex: '#5555FF' },
  a: { code: 'a', name: 'green', hex: '#55FF55' },
  b: { code: 'b', name: 'aqua', hex: '#55FFFF' },
  c: { code: 'c', name: 'red', hex: '#FF5555' },
  d: { code: 'd', name: 'light_purple', hex: '#FF55FF' },
  e: { code: 'e', name: 'yellow', hex: '#FFFF55' },
  f: { code: 'f', name: 'white', hex: '#FFFFFF' },
};

export const MINECRAFT_NAMED_COLORS: Record<string, string> = Object.fromEntries(
  Object.values(MINECRAFT_COLORS).map((c) => [c.name, c.hex]),
);
