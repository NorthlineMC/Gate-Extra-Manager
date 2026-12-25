import { z } from 'zod';
import {
  DEFAULT_GATE_API_BIND,
  FORWARDING_MODES,
  HEALTH_CHECK_MODES,
  INSIGHTS_RANGES,
  IP_FAMILIES,
  LISTENER_ENGINES,
  LITE_STRATEGIES,
  LOG_LEVELS,
  NODE_KINDS,
  OUTBOUND_STRATEGIES,
  OUTBOUND_TYPES,
  PORT_ROLES,
  PROXY_LINE_MODES,
  PROXY_PROTOCOL_MODES,
  RUNTIME_MODES,
  SETUP_INSTALL_GATE_MODES,
} from './constants.js';

// ---------------------------------------------------------------------------
// Primitive helpers
// ---------------------------------------------------------------------------

export const SERVER_NAME_REGEX = /^[a-zA-Z0-9._-]{1,63}$/;
export const MINECRAFT_USERNAME_REGEX = /^[A-Za-z0-9_]{2,16}$/;
export const ADMIN_USERNAME_REGEX = /^[a-zA-Z0-9_.-]{3,32}$/;

const DNS_LABEL_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

/**
 * Parses a Go `net.SplitHostPort` style address (`host:port`, `:port`, `[::1]:25565`).
 * Returns `{ host, port }` or `null` if invalid.
 */
export function parseHostPort(value: string): { host: string; port: number } | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  let host: string;
  let portStr: string;

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1 || trimmed[closeIdx + 1] !== ':') return null;
    host = trimmed.slice(1, closeIdx);
    portStr = trimmed.slice(closeIdx + 2);
    if (!host) return null;
  } else {
    const lastColon = trimmed.lastIndexOf(':');
    if (lastColon === -1) return null;
    host = trimmed.slice(0, lastColon);
    portStr = trimmed.slice(lastColon + 1);
    // Unbracketed IPv6 has multiple colons and is invalid for host:port
    if (host.includes(':')) return null;
  }

  if (!/^\d{1,5}$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 0 || port > 65535) return null;
  if (/\s/.test(host)) return null;
  return { host, port };
}

/**
 * Formats a host and port as a valid Go `net.JoinHostPort` address, bracketing IPv6 hosts.
 */
export function formatHostPort(host: string, port: number): string {
  const trimmed = host.trim();
  if (trimmed.includes(':') && !trimmed.startsWith('[')) {
    return `[${trimmed}]:${port}`;
  }
  return `${trimmed}:${port}`;
}

/**
 * Validates a Go `net.SplitHostPort` style address (`host:port`, `:port`, `[::1]:25565`).
 */
export function isValidHostPort(value: string): boolean {
  return parseHostPort(value) !== null;
}

/**
 * Validates a TCP/UDP port number in the usable range 1..65535.
 */
export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * Parses Go `time.ParseDuration` strings (e.g. `5s`, `1m30s`, `-1`, `-1ns`, `500ms`).
 * Returns duration in milliseconds, or `null` if invalid.
 */
export function parseGoDurationMs(value: string | number): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value / 1_000_000 : null;
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed === '0') return 0;
  // Gate/YAML sometimes uses integer nanoseconds like "-1"
  if (/^[+-]?\d+$/.test(trimmed)) {
    return Number(trimmed) / 1_000_000;
  }

  let s = trimmed;
  let sign = 1;
  if (s.startsWith('-')) {
    sign = -1;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (!s) return null;

  const unitMap: Record<string, number> = {
    ns: 1e-6,
    us: 1e-3,
    µs: 1e-3,
    μs: 1e-3,
    ms: 1,
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
  };

  const tokenRe = /(\d+(?:\.\d+)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/g;
  let totalMs = 0;
  let matchedLen = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(s)) !== null) {
    if (match.index !== matchedLen) return null;
    const num = Number(match[1]);
    const unit = unitMap[match[2]];
    if (!Number.isFinite(num) || unit === undefined) return null;
    totalMs += num * unit;
    matchedLen = tokenRe.lastIndex;
  }

  if (matchedLen !== s.length || matchedLen === 0) return null;
  return sign * totalMs;
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

function isValidIpv6(ip: string): boolean {
  if (!ip.includes(':')) return false;
  if (ip.split('::').length > 2) return false;
  const [left, right] = ip.split('::');
  const leftParts = left ? left.split(':') : [];
  const rightParts = right ? right.split(':') : [];
  const allParts = [...leftParts, ...rightParts];
  if (ip.includes('::')) {
    if (allParts.length > 7) return false;
  } else if (allParts.length !== 8) {
    return false;
  }
  return allParts.every((p) => /^[0-9a-fA-F]{1,4}$/.test(p));
}

export function isValidIpOrCidr(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const slashIdx = trimmed.indexOf('/');
  const ip = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx);
  const prefixStr = slashIdx === -1 ? null : trimmed.slice(slashIdx + 1);

  if (isValidIpv4(ip)) {
    if (prefixStr === null) return true;
    if (!/^\d{1,2}$/.test(prefixStr)) return false;
    const prefix = Number(prefixStr);
    return prefix >= 0 && prefix <= 32;
  }
  if (isValidIpv6(ip)) {
    if (prefixStr === null) return true;
    if (!/^\d{1,3}$/.test(prefixStr)) return false;
    const prefix = Number(prefixStr);
    return prefix >= 0 && prefix <= 128;
  }
  return false;
}

export function isWildcardCidr(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.endsWith('/0');
}

function isValidDnsHostname(host: string): boolean {
  const normalized = host.endsWith('.') ? host.slice(0, -1) : host;
  if (!normalized || normalized.length > 253) return false;
  const labels = normalized.split('.');
  return labels.every((label) => DNS_LABEL_REGEX.test(label));
}

/**
 * Validates a bare host/IP (without `:port` suffix): IPv4, IPv6 (bare or bracketed), or DNS hostname.
 */
export function isValidHost(host: string): boolean {
  const trimmed = host.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes('/') || trimmed.includes('*')) {
    return false;
  }
  if (trimmed.startsWith('[')) {
    if (!trimmed.endsWith(']')) return false;
    const inner = trimmed.slice(1, -1);
    return isValidIpv6(inner);
  }
  if (trimmed.includes(':')) {
    return isValidIpv6(trimmed);
  }
  if (isValidIpv4(trimmed)) return true;
  return isValidDnsHostname(trimmed);
}

/**
 * Returns true if the given bare host or `host:port` bind address refers to a loopback interface
 * (`localhost`, `127.0.0.0/8`, or `::1`).
 */
export function isLoopbackHost(hostOrHostPort: string): boolean {
  const trimmed = hostOrHostPort.trim().toLowerCase();
  if (!trimmed) return false;

  let host = trimmed;
  if (!isValidIpv6(trimmed)) {
    const parsed = parseHostPort(trimmed);
    if (parsed) {
      host = parsed.host.toLowerCase();
    }
  }
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }

  if (host === 'localhost' || host === '::1') return true;
  if (isValidIpv4(host) && host.startsWith('127.')) return true;
  return false;
}

/**
 * Returns true if the bind address exposes the listener beyond loopback interfaces.
 */
export function isPublicBindHost(hostOrHostPort: string): boolean {
  return !isLoopbackHost(hostOrHostPort);
}

/**
 * Validates a Minecraft proxy virtual-host pattern: exact domain/host, `*.domain`, or catch-all `*`.
 */
export function isValidProxyHostPattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes(':') || trimmed.includes('/')) {
    return false;
  }
  if (trimmed === '*') return true;
  if (trimmed.startsWith('*.')) {
    const rest = trimmed.slice(2);
    if (!rest || rest.includes('*') || rest.includes('?')) return false;
    return isValidDnsHostname(rest);
  }
  if (trimmed.includes('*') || trimmed.includes('?')) return false;
  return isValidIpv4(trimmed) || isValidDnsHostname(trimmed);
}

/**
 * Returns true if two virtual-host patterns (`*`, `*.domain`, or exact domain) can match a common hostname.
 */
export function proxyHostPatternsOverlap(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase().replace(/\.$/, '');
  const normB = b.trim().toLowerCase().replace(/\.$/, '');
  if (!normA || !normB) return false;
  if (normA === '*' || normB === '*') return true;
  if (normA === normB) return true;

  const wildA = normA.startsWith('*.');
  const wildB = normB.startsWith('*.');

  if (wildA && wildB) {
    const suffixA = normA.slice(1); // ".example.com"
    const suffixB = normB.slice(1); // ".sub.example.com"
    return suffixA === suffixB || suffixA.endsWith(suffixB) || suffixB.endsWith(suffixA);
  }
  if (wildA) {
    const suffixA = normA.slice(1);
    return normB.endsWith(suffixA) && normB.length > suffixA.length;
  }
  if (wildB) {
    const suffixB = normB.slice(1);
    return normA.endsWith(suffixB) && normA.length > suffixB.length;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Gate config.yml Zod Schemas
// ---------------------------------------------------------------------------

export const gateAuthConfigSchema = z
  .object({
    sessionServerUrl: z.string().optional(),
    privateKeyBits: z.number().int().optional(),
  })
  .strict();

export const gatePermissionsConfigSchema = z
  .object({
    default: z.array(z.string()).optional(),
    players: z.record(z.string(), z.array(z.string())).optional(),
    deny: z.record(z.string(), z.array(z.string())).optional(),
  })
  .strict();

export const gateStatusConfigSchema = z
  .object({
    motd: z.string().optional(),
    showMaxPlayers: z.number().int().min(0).optional(),
    versionName: z.string().optional(),
    favicon: z.string().optional(),
    logPingRequests: z.boolean().optional(),
    announceForge: z.boolean().optional(),
  })
  .strict();

export const gateForwardingConfigSchema = z
  .object({
    mode: z.enum(FORWARDING_MODES).optional(),
    velocitySecret: z.string().optional(),
    bungeeGuardSecret: z.string().optional(),
  })
  .strict();

export const gateCompressionConfigSchema = z
  .object({
    threshold: z.number().int().optional(),
    level: z.number().int().optional(),
  })
  .strict();

export const gateQuotaSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    ops: z.number().optional(),
    burst: z.number().int().optional(),
    maxEntries: z.number().int().optional(),
  })
  .strict();

export const gateQuotaConfigSchema = z
  .object({
    connections: gateQuotaSettingsSchema.optional(),
    logins: gateQuotaSettingsSchema.optional(),
  })
  .strict();

export const gatePacketLimiterConfigSchema = z
  .object({
    interval: z.union([z.string(), z.number()]).optional(),
    packetsPerSecond: z.number().int().optional(),
    bytesPerSecond: z.number().int().optional(),
  })
  .strict();

export const gateQueryConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    port: z.number().int().optional(),
    showPlugins: z.boolean().optional(),
  })
  .strict();

export const gateLiteFallbackSchema = z
  .object({
    motd: z.string().optional(),
    version: z
      .object({
        name: z.string(),
        protocol: z.number().int(),
      })
      .strict()
      .optional(),
    players: z
      .object({
        online: z.number().int(),
        max: z.number().int(),
        sample: z
          .array(
            z.object({
              name: z.string(),
              id: z.string(),
            }),
          )
          .optional(),
      })
      .strict()
      .nullable()
      .optional(),
    favicon: z.string().optional(),
    modInfo: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict();

export const gateLiteRouteSchema = z
  .object({
    host: z.union([z.string(), z.array(z.string())]),
    backend: z.union([z.string(), z.array(z.string())]),
    strategy: z.union([z.enum(LITE_STRATEGIES), z.literal('')]).optional(),
    cachePingTTL: z.union([z.string(), z.number()]).optional(),
    proxyProtocol: z.boolean().optional(),
    tcpShieldRealIP: z.boolean().optional(),
    realIP: z.boolean().optional(),
    modifyVirtualHost: z.boolean().optional(),
    hypixelOptimization: z.boolean().optional(),
    fallback: gateLiteFallbackSchema.nullable().optional(),
  })
  .strict();

export const gateLiteConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    routes: z.array(gateLiteRouteSchema).optional(),
  })
  .strict();

export const gateBedrockManagedSchema = z
  .object({
    enabled: z.boolean().optional(),
    engine: z.enum(['geyserlite', 'java']).optional(),
    geyserlite: z
      .object({
        mode: z.enum(['subprocess', 'embedded']).optional(),
        binaryPath: z.string().optional(),
        libraryPath: z.string().optional(),
        version: z.string().optional(),
        mirror: z.string().optional(),
        offline: z.boolean().optional(),
        extraArgs: z.array(z.string()).optional(),
      })
      .strict()
      .optional(),
    java: z
      .object({
        jarUrl: z.string().optional(),
        dataDir: z.string().optional(),
        javaPath: z.string().optional(),
        autoUpdate: z.boolean().optional(),
        extraArgs: z.array(z.string()).optional(),
      })
      .strict()
      .optional(),
    configOverrides: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const gateBedrockConfigSchema = z.union([
  z.boolean(),
  z
    .object({
      enabled: z.boolean().optional(),
      geyserListenAddr: z.string().optional(),
      usernameFormat: z.string().optional(),
      preserveDotPrefix: z.boolean().optional(),
      floodgateKeyPath: z.string().optional(),
      backendFloodgate: z
        .object({
          enabled: z.boolean().optional(),
          allowedServers: z.array(z.string()).optional(),
          unlinkedIdentity: z.enum(['gate', 'floodgate']).optional(),
        })
        .strict()
        .optional(),
      managed: z.union([z.boolean(), gateBedrockManagedSchema]).optional(),
    })
    .strict(),
]);

export const gateViaConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(['subprocess', 'embedded']).optional(),
    bind: z.string().optional(),
    binaryPath: z.string().optional(),
    libraryPath: z.string().optional(),
    version: z.string().optional(),
    mirror: z.string().optional(),
    offline: z.boolean().optional(),
    maxDynamicBackends: z.number().int().optional(),
    dynamicBackendMemoryMB: z.number().int().optional(),
  })
  .strict();

export const gateJavaConfigSchema = z
  .object({
    bind: z.string().optional(),
    onlineMode: z.boolean().optional(),
    onlineModeKickExistingPlayers: z.boolean().optional(),
    offlineModeUsernameBlacklist: z.array(z.string()).optional(),
    offlineModeUsernameBlacklistScope: z.enum(['all', 'connect']).optional(),
    offlineModeUsernameBlacklistReason: z.string().optional(),
    auth: gateAuthConfigSchema.optional(),
    forceKeyAuthentication: z.boolean().optional(),
    servers: z.record(z.string(), z.string()).optional(),
    try: z.array(z.string()).optional(),
    forcedHosts: z.record(z.string(), z.array(z.string())).optional(),
    failoverOnUnexpectedServerDisconnect: z.boolean().optional(),
    connectionTimeout: z.union([z.string(), z.number()]).optional(),
    readTimeout: z.union([z.string(), z.number()]).optional(),
    writeTimeout: z.union([z.string(), z.number()]).optional(),
    brandSuffix: z.string().optional(),
    acceptTransfers: z.boolean().optional(),
    bungeePluginChannelEnabled: z.boolean().optional(),
    builtinCommands: z.boolean().optional(),
    requireBuiltinCommandPermissions: z.boolean().optional(),
    builtinCommandRefusedMessage: z.string().optional(),
    announceProxyCommands: z.boolean().optional(),
    permissions: gatePermissionsConfigSchema.optional(),
    shutdownReason: z.string().optional(),
    debug: z.boolean().optional(),
    shouldPreventClientProxyConnections: z.boolean().optional(),
    announceForge: z.boolean().optional(),
    status: gateStatusConfigSchema.optional(),
    forwarding: gateForwardingConfigSchema.optional(),
    compression: gateCompressionConfigSchema.optional(),
    quota: gateQuotaConfigSchema.optional(),
    packetLimiter: gatePacketLimiterConfigSchema.optional(),
    proxyProtocol: z.boolean().optional(),
    proxyProtocolBackend: z.boolean().optional(),
    proxyProtocolTrustedProxies: z.array(z.string()).optional(),
    query: gateQueryConfigSchema.optional(),
    lite: gateLiteConfigSchema.optional(),
    bedrock: gateBedrockConfigSchema.optional(),
    via: gateViaConfigSchema.optional(),
  })
  .strict();

export const gateConnectConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    name: z.string().optional(),
    allowOfflineModePlayers: z.boolean().optional(),
    enforcePassthrough: z.boolean().optional(),
    watchServiceAddr: z.string().optional(),
    tokenFilePath: z.string().optional(),
    bedrockPrincipal: z
      .object({
        mode: z.enum(['off', 'require']).optional(),
        issuer: z.string().optional(),
        trustDomain: z.string().optional(),
        audience: z.string().optional(),
        keys: z.array(z.unknown()).optional(),
      })
      .strict()
      .optional(),
    service: z
      .object({
        enabled: z.boolean().optional(),
        addr: z.string().optional(),
        publicTunnelServiceAddr: z.string().optional(),
        overrideRegistration: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const gateApiConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    bind: z.string().optional(),
  })
  .strict();

export const gateHealthServiceConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    bind: z.string().optional(),
  })
  .strict();

export const gateExtraOutboundConfigSchema = z
  .object({
    name: z.string().min(1),
    type: z.enum(OUTBOUND_TYPES),
    address: z.string().optional(),
    username: z.string().optional(),
    password: z.string().optional(),
    bindAddress: z.string().optional(),
    bindInterface: z.string().optional(),
    ipFamily: z.enum(IP_FAMILIES).optional(),
    dialTimeout: z.union([z.string(), z.number()]).optional(),
    priority: z.number().int().optional(),
  })
  .strict();

export const gateExtraHealthCheckConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(HEALTH_CHECK_MODES).optional(),
    interval: z.union([z.string(), z.number()]).optional(),
    timeout: z.union([z.string(), z.number()]).optional(),
    unhealthyThreshold: z.number().int().min(1).optional(),
    healthyThreshold: z.number().int().min(1).optional(),
  })
  .strict();

export const gateExtraMaintenanceConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    motd: z.string().optional(),
    versionName: z.string().optional(),
    favicon: z.string().optional(),
    disconnectMessage: z.string().optional(),
  })
  .strict();

export const gateExtraStatusOverrideConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    motd: z.string().optional(),
    versionName: z.string().optional(),
    protocol: z.number().int().optional(),
    maxPlayers: z.number().int().min(0).optional(),
    onlinePlayers: z.number().int().min(0).optional(),
    favicon: z.string().optional(),
  })
  .strict();

export const gateExtraRateLimitRuleSchema = z
  .object({
    enabled: z.boolean().optional(),
    ratePerSec: z.number().min(0).optional(),
    burst: z.number().int().min(0).optional(),
  })
  .strict();

export const gateExtraAnomalyDetectionSchema = z
  .object({
    enabled: z.boolean().optional(),
    burstThresholdPerSec: z.number().min(0).optional(),
    handshakeFailThreshold: z.number().int().min(0).optional(),
    autoBanDuration: z.union([z.string(), z.number()]).optional(),
  })
  .strict();

export const gateExtraLoopProtectionSchema = z
  .object({
    enabled: z.boolean().optional(),
    maxHops: z.number().int().min(1).optional(),
  })
  .strict();

export const gateExtraSecurityConfigSchema = z
  .object({
    allowList: z.array(z.string()).optional(),
    denyList: z.array(z.string()).optional(),
    maxConnectionsPerIP: z.number().int().min(0).optional(),
    newConnRateLimit: gateExtraRateLimitRuleSchema.optional(),
    slpRateLimit: gateExtraRateLimitRuleSchema.optional(),
    handshakeTimeout: z.union([z.string(), z.number()]).optional(),
    anomalyDetection: gateExtraAnomalyDetectionSchema.optional(),
    loopProtection: gateExtraLoopProtectionSchema.optional(),
  })
  .strict();

export const gateExtraApiAuthConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    token: z.string().optional(),
    allowLoopbackWithoutAuth: z.boolean().optional(),
  })
  .strict();

export const gateExtraListenerConfigSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    enabled: z.boolean().optional(),
    listen: z.string(),
    hosts: z.union([z.string(), z.array(z.string())]).optional(),
    backend: z.union([z.string(), z.array(z.string())]),
    backupBackends: z.array(z.string()).optional(),
    weights: z.array(z.number().int().min(1)).optional(),
    strategy: z.union([z.enum(LITE_STRATEGIES), z.literal('')]).optional(),
    proxyProtocol: z.boolean().optional(),
    proxyProtocolMode: z.enum(PROXY_PROTOCOL_MODES).optional(),
    tcpShieldRealIP: z.boolean().optional(),
    modifyVirtualHost: z.boolean().optional(),
    hypixelOptimization: z.boolean().optional(),
    preserveHandshakeSuffix: z.boolean().optional(),
    cachePingTTL: z.union([z.string(), z.number()]).optional(),
    fallback: gateLiteFallbackSchema.nullable().optional(),
    outbound: z.string().optional(),
    outbounds: z.array(z.string()).optional(),
    outboundStrategy: z.enum(OUTBOUND_STRATEGIES).optional(),
    resolveSRV: z.boolean().optional(),
    dnsTTL: z.union([z.string(), z.number()]).optional(),
    healthCheck: gateExtraHealthCheckConfigSchema.nullable().optional(),
    maintenance: gateExtraMaintenanceConfigSchema.nullable().optional(),
    statusOverride: gateExtraStatusOverrideConfigSchema.nullable().optional(),
  })
  .strict();

export const gateExtraConfigSchema = z
  .object({
    listeners: z.array(gateExtraListenerConfigSchema).optional(),
    outbounds: z.array(gateExtraOutboundConfigSchema).optional(),
    healthCheck: gateExtraHealthCheckConfigSchema.optional(),
    maintenance: gateExtraMaintenanceConfigSchema.optional(),
    drainTimeout: z.union([z.string(), z.number()]).optional(),
    security: gateExtraSecurityConfigSchema.optional(),
    apiAuth: gateExtraApiAuthConfigSchema.optional(),
  })
  .strict();

export const gateConfigSchema = z
  .object({
    config: gateJavaConfigSchema.optional(),
    healthService: gateHealthServiceConfigSchema.optional(),
    connect: gateConnectConfigSchema.optional(),
    api: gateApiConfigSchema.optional(),
    extra: gateExtraConfigSchema.optional(),
    noAutoReload: z.boolean().optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// REST API Request Zod Schemas (for Fastify route validation)
// ---------------------------------------------------------------------------

export const routingModeUpdateSchema = z.object({
  liteEnabled: z.boolean(),
  reload: z.boolean().optional(),
});

export const createServerSchema = z.object({
  name: z.string().regex(SERVER_NAME_REGEX, 'Server name must match ^[a-zA-Z0-9._-]{1,63}$'),
  address: z.string().refine(isValidHostPort, 'Address must be a valid host:port'),
  addToTry: z.boolean().optional(),
  reload: z.boolean().optional(),
});

export const updateServerSchema = z.object({
  newName: z
    .string()
    .regex(SERVER_NAME_REGEX, 'Server name must match ^[a-zA-Z0-9._-]{1,63}$')
    .optional(),
  address: z.string().refine(isValidHostPort, 'Address must be a valid host:port'),
  reload: z.boolean().optional(),
});

export const updateTrySchema = z.object({
  try: z.array(z.string()),
  failoverOnUnexpectedServerDisconnect: z.boolean().optional(),
  reload: z.boolean().optional(),
});

export const updateForcedHostsSchema = z.object({
  forcedHosts: z.record(z.string(), z.array(z.string())),
  reload: z.boolean().optional(),
});

export const liteRouteInputSchema = z.object({
  host: z.array(z.string().min(1)).min(1),
  backend: z.array(z.string().min(1)).min(1),
  strategy: z.union([z.enum(LITE_STRATEGIES), z.literal('')]).optional().default(''),
  proxyProtocol: z.boolean().optional().default(false),
  tcpShieldRealIP: z.boolean().optional().default(false),
  modifyVirtualHost: z.boolean().optional().default(false),
  cachePingTTL: z.string().optional().default('10s'),
  fallback: gateLiteFallbackSchema.nullable().optional().default(null),
});

export const updateLiteRoutesSchema = z.object({
  routes: z.array(liteRouteInputSchema),
  reload: z.boolean().optional(),
});

export const testLiteRouteSchema = z.object({
  host: z.string().min(1),
});

export const pingRequestSchema = z.object({
  address: z.string().refine(isValidHostPort, 'Address must be a valid host:port'),
  virtualHost: z.string().optional(),
  protocol: z.number().int().positive().optional(),
  timeoutMs: z.number().int().min(200).max(15000).optional(),
});

export const playerTransferSchema = z.object({
  server: z.string().min(1),
});

export const playerKickSchema = z.object({
  reason: z.string().optional(),
});

export const playerMessageSchema = z.object({
  message: z.string().min(1),
  type: z.enum(['chat', 'actionbar']).optional().default('chat'),
});

export const playerBroadcastSchema = z.object({
  message: z.string().min(1),
  type: z.enum(['chat', 'actionbar']).optional().default('chat'),
  server: z.string().optional().default(''),
});

export const motdUpdateSchema = z.object({
  motd: z.string(),
  showMaxPlayers: z.number().int().min(0),
  versionName: z.string().optional().default(''),
  favicon: z.string().optional().default(''),
  logPingRequests: z.boolean().optional().default(false),
  reload: z.boolean().optional(),
});

export const validateConfigRequestSchema = z.object({
  yaml: z.string(),
});

export const saveRawConfigRequestSchema = z.object({
  yaml: z.string(),
  expectedHash: z.string().optional(),
  reload: z.boolean().optional(),
  backupNote: z.string().optional(),
});

export const createBackupRequestSchema = z.object({
  note: z.string().max(200).optional().default(''),
});

export const rollbackBackupRequestSchema = z.object({
  reload: z.boolean().optional().default(true),
});

export const runtimeModeSchema = z.enum(RUNTIME_MODES);

export const managerSettingsSchema = z.object({
  runtimeMode: runtimeModeSchema,
  externalApiBind: z.string(),
  gateBinaryPath: z.string(),
  configPath: z.string(),
  workingDir: z.string(),
  extraArgs: z.array(z.string()),
  autoStart: z.boolean(),
  autoRestart: z.boolean(),
  restartDelayMs: z.number().int().min(500).max(60000),
  slpProbeIntervalSec: z.number().int().min(3).max(300),
  maxBackups: z.number().int().min(1).max(200),
  panelApiTokenEnabled: z.boolean(),
});

export const managerSettingsUpdateSchema = managerSettingsSchema.partial();

export const detectBinaryRequestSchema = z.object({
  binaryPath: z.string().optional(),
});

export const installBinaryRequestSchema = z.object({
  kernel: z.enum(['gate_extra', 'official', 'both']).optional().default('official'),
  version: z.string().optional().default('latest'),
  forceRebuild: z.boolean().optional().default(false),
  buildFromSource: z.boolean().optional().default(false),
  targetOs: z.enum(['linux', 'windows', 'darwin']).optional(),
  targetArch: z.enum(['amd64', 'arm64', '386']).optional(),
  activeKernel: z.enum(['gate_extra', 'official']).optional(),
});

export const switchKernelRequestSchema = z.object({
  kernel: z.enum(['gate_extra', 'official']),
});

export const runtimeStopRequestSchema = z.object({
  gracefulTimeoutMs: z.number().int().min(500).max(30000).optional(),
});

export const logLevelSchema = z.enum(LOG_LEVELS);

// ---------------------------------------------------------------------------
// Setup, Port Inventory & Auth Zod Schemas
// ---------------------------------------------------------------------------

export const portRoleSchema = z.enum(PORT_ROLES);

export const environmentCheckItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  ok: z.boolean(),
  detail: z.string(),
  severity: z.enum(['info', 'warn', 'error']),
});

export const portSummaryItemSchema = z.object({
  role: portRoleSchema,
  bind: z.string().min(1),
  host: z.string(),
  port: z.number().int().min(1).max(65535),
  inUse: z.boolean(),
  owner: z.string().optional(),
  publicExposed: z.boolean(),
  lineId: z.string().optional(),
});

export const setupStatusSchema = z.object({
  initialized: z.boolean(),
  hasAdmin: z.boolean(),
  gateBinaryFound: z.boolean(),
  gateBinaryPath: z.string().nullable(),
  gateBinaryVersion: z.string().nullable(),
  gateExtraAvailable: z.boolean(),
  gateApiBind: z.string(),
  webPanelPort: z.number().int().min(1).max(65535),
  dataDir: z.string(),
  checks: z.array(environmentCheckItemSchema),
  ports: z.array(portSummaryItemSchema),
});

export const setupInstallGateModeSchema = z.enum(SETUP_INSTALL_GATE_MODES);

export const setupInitializeRequestSchema = z.object({
  adminUsername: z
    .string()
    .trim()
    .regex(
      ADMIN_USERNAME_REGEX,
      'Username must be 3-32 characters and contain only letters, digits, "_", ".", or "-"',
    ),
  adminPassword: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
  gateApiBind: z
    .string()
    .trim()
    .refine(isValidHostPort, 'Gate API bind must be a valid host:port (e.g. 127.0.0.1:9090)')
    .optional()
    .default(DEFAULT_GATE_API_BIND),
  allowPublicApiBind: z.boolean().optional().default(false),
  runtimeMode: runtimeModeSchema.optional(),
  gateBinaryPath: z.string().optional(),
  externalApiBind: z.string().optional(),
  installGate: setupInstallGateModeSchema.optional().default('none'),
  activeKernel: z.enum(['gate_extra', 'official']).optional(),
});

export const authUserSchema = z.object({
  username: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const loginRequestSchema = z.object({
  username: z.string().trim().min(1, 'Username is required'),
  password: z.string().min(1, 'Password is required'),
});

export const loginResponseSchema = z.object({
  token: z.string().min(1),
  user: authUserSchema,
  expiresAt: z.string(),
});

export const changePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128, 'New password must be at most 128 characters'),
});

export const authSessionSchema = z.object({
  user: authUserSchema,
  expiresAt: z.string(),
});

// ---------------------------------------------------------------------------
// Proxy Listener Zod Schemas
// ---------------------------------------------------------------------------

export const proxyLineModeSchema = z.enum(PROXY_LINE_MODES);
export const proxyLineRuntimeStatusSchema = z.enum(['active', 'disabled', 'error', 'stopped']);
export const listenerEngineSchema = z.enum(LISTENER_ENGINES);

const proxyLineBaseObjectSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1, 'Line name is required').max(100),
  enabled: z.boolean().default(true),
  mode: proxyLineModeSchema,
  listenHost: z
    .string()
    .trim()
    .min(1, 'Listen host is required')
    .refine(isValidHost, 'Listen host must be a valid IP or hostname without port'),
  listenPort: z
    .number()
    .int('Listen port must be an integer')
    .min(1, 'Listen port must be between 1 and 65535')
    .max(65535, 'Listen port must be between 1 and 65535'),
  hosts: z
    .array(
      z
        .string()
        .trim()
        .refine(
          isValidProxyHostPattern,
          'Host pattern must be "*", an exact domain, or "*.domain"',
        ),
    )
    .default(['*']),
  targetHost: z
    .string()
    .trim()
    .min(1, 'Target host is required')
    .refine(isValidHost, 'Target host must be a valid IP or hostname without port'),
  targetPort: z
    .number()
    .int('Target port must be an integer')
    .min(1, 'Target port must be between 1 and 65535')
    .max(65535, 'Target port must be between 1 and 65535'),
  strategy: z.union([z.enum(LITE_STRATEGIES), z.literal('')]).optional(),
  proxyProtocol: z.boolean().optional(),
  proxyProtocolMode: z.enum(PROXY_PROTOCOL_MODES).optional(),
  tcpShieldRealIP: z.boolean().optional(),
  modifyVirtualHost: z.boolean().optional(),
  hypixelOptimization: z.boolean().optional(),
  preserveHandshakeSuffix: z.boolean().optional(),
  cachePingTTL: z
    .string()
    .trim()
    .refine(
      (val) => val === '' || parseGoDurationMs(val) !== null,
      'cachePingTTL must be a valid Go duration (e.g. "10s", "1m")',
    )
    .optional(),
  fallback: gateLiteFallbackSchema.nullable().optional(),
  outbound: z.string().trim().optional(),
  outbounds: z.array(z.string().trim().min(1)).optional(),
  outboundStrategy: z.enum(OUTBOUND_STRATEGIES).optional(),
  resolveSRV: z.boolean().optional(),
  dnsTTL: z
    .string()
    .trim()
    .refine((val) => val === '' || parseGoDurationMs(val) !== null, 'dnsTTL must be a valid Go duration')
    .optional(),
  backupBackends: z.array(z.string().trim().min(1)).optional(),
  weights: z.array(z.number().int().min(1)).optional(),
  healthCheck: gateExtraHealthCheckConfigSchema.nullable().optional(),
  maintenance: gateExtraMaintenanceConfigSchema.nullable().optional(),
  statusOverride: gateExtraStatusOverrideConfigSchema.nullable().optional(),
});

export const proxyLineInputSchema = proxyLineBaseObjectSchema.superRefine((data, ctx) => {
  if (data.mode === 'multi_domain' && data.hosts.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['hosts'],
      message: 'multi_domain mode requires at least one host pattern',
    });
  }
});

export const proxyLineSchema = proxyLineBaseObjectSchema.extend({
  id: z.string().trim().min(1),
  runtimeStatus: proxyLineRuntimeStatusSchema.optional(),
  runtimeError: z.string().nullable().optional(),
  activeConnections: z.number().int().nullable().optional(),
  targetHealth: z.any().nullable().optional(),
  updatedAt: z.string().optional(),
});

export const portConflictIssueSchema = z.object({
  severity: z.enum(['error', 'warn']),
  code: z.string().min(1),
  field: z.string().min(1),
  message: z.string().min(1),
  role: portRoleSchema.optional(),
  conflictingWith: z.string().optional(),
  lineId: z.string().optional(),
});

export const listenerValidationResultSchema = z.object({
  valid: z.boolean(),
  issues: z.array(portConflictIssueSchema),
  portInventory: z.array(portSummaryItemSchema),
});

export const listenersStateSchema = z.object({
  engine: listenerEngineSchema,
  engineDetail: z.string(),
  lines: z.array(proxyLineSchema),
  portInventory: z.array(portSummaryItemSchema),
  hotReloadSupported: z.boolean(),
});

export const listenerSaveResponseSchema = z.object({
  line: proxyLineSchema.optional(),
  lines: z.array(proxyLineSchema),
  hotReloaded: z.boolean(),
  affectedListeners: z.array(z.string()),
  unaffectedListeners: z.array(z.string()),
  restartRequired: z.boolean(),
  message: z.string(),
});

export const validateListenersRequestSchema = z.union([
  proxyLineInputSchema,
  z.object({
    line: proxyLineInputSchema.optional(),
    lines: z.array(proxyLineInputSchema).optional(),
    excludeLineId: z.string().optional(),
  }),
]);

export const quickForwardRequestSchema = z.object({
  name: z.string().trim().max(100).optional(),
  targetHost: z
    .string()
    .trim()
    .min(1, 'Target host is required')
    .refine(isValidHost, 'Target host must be a valid IP or hostname without port'),
  targetPort: z
    .number()
    .int('Target port must be an integer')
    .min(1, 'Target port must be between 1 and 65535')
    .max(65535, 'Target port must be between 1 and 65535')
    .default(25565),
  listenHost: z
    .string()
    .trim()
    .min(1)
    .refine(isValidHost, 'Listen host must be a valid IP or hostname without port')
    .optional()
    .default('0.0.0.0'),
  listenPort: z
    .number()
    .int('Listen port must be an integer')
    .min(1, 'Listen port must be between 1 and 65535')
    .max(65535, 'Listen port must be between 1 and 65535')
    .optional()
    .default(25565),
  host: z
    .string()
    .trim()
    .refine(
      (val) => val === '' || isValidProxyHostPattern(val),
      'Match domain must be empty, "*", an exact domain, or "*.domain"',
    )
    .optional(),
  hypixelOptimization: z.boolean().optional().default(false),
  modifyVirtualHost: z.boolean().optional(),
  proxyProtocol: z.boolean().optional().default(false),
  cachePingTTL: z
    .string()
    .trim()
    .refine(
      (val) => val === '' || parseGoDurationMs(val) !== null,
      'cachePingTTL must be a valid Go duration',
    )
    .optional(),
  autoStartGate: z.boolean().optional().default(true),
  verifyConnection: z.boolean().optional().default(true),
});

export const networkDiagnosticRequestSchema = z.object({
  target: z.string().trim().min(1, 'Target address is required'),
  listen: z.string().trim().optional(),
  virtualHost: z.string().trim().optional(),
  hypixelOptimization: z.boolean().optional().default(false),
  samples: z.number().int().min(1).max(6).optional().default(4),
});

export const routeBenchmarkRequestSchema = z.object({
  target: z.string().trim().min(1, 'Target address is required'),
  outbounds: z.array(z.string().trim().min(1)).optional(),
  samples: z.number().int().min(1).max(10).optional().default(3),
  virtualHost: z.string().trim().optional(),
  resolveSRV: z.boolean().optional().default(false),
});

export const drainUpdateRequestSchema = z.object({
  draining: z.boolean(),
  timeoutSeconds: z.number().int().min(1).max(3600).optional(),
  reason: z.string().max(200).optional(),
});

export const insightsRangeSchema = z.enum(INSIGHTS_RANGES);

export const nodeConfigInputSchema = z.object({
  name: z.string().trim().min(1, 'Node name is required').max(100),
  kind: z.enum(NODE_KINDS).default('remote'),
  apiUrl: z
    .string()
    .trim()
    .min(1, 'API URL is required')
    .refine(
      (v) => /^https?:\/\/.+/.test(v) || isValidHostPort(v),
      'apiUrl must be an http(s):// URL or host:port',
    ),
  authToken: z.string().optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(16).optional().default([]),
  enabled: z.boolean().optional().default(true),
});

export const nodeUpdateInputSchema = nodeConfigInputSchema.partial();
