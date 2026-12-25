import {
  LineCounter,
  parseAllDocuments,
  isMap,
  isSeq,
  isNode,
  type Document,
  type ParsedNode,
} from 'yaml';
import {
  DEFAULT_GATE_API_BIND,
  DEFAULT_HEALTH_SERVICE_BIND,
  ERROR_CODES,
} from './constants.js';
import type {
  GateConfig,
  LiteRouteInput,
  LiteRouteTestResult,
  LiteStrategy,
  PortConflictIssue,
  PortSummaryItem,
  ProxyLineInput,
  ValidationIssue,
  ValidationResult,
} from './types.js';
import {
  formatHostPort,
  gateConfigSchema,
  isLoopbackHost,
  isValidHost,
  isValidHostPort,
  isValidIpOrCidr,
  isValidPort,
  isValidProxyHostPattern,
  isWildcardCidr,
  MINECRAFT_USERNAME_REGEX,
  parseGoDurationMs,
  parseHostPort,
  proxyHostPatternsOverlap,
  SERVER_NAME_REGEX,
} from './schema.js';
import { classifyConfigDiff } from './diff.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeStringArray(val: unknown): string[] {
  if (typeof val === 'string') return [val];
  if (Array.isArray(val)) return val.filter((v): v is string => typeof v === 'string');
  return [];
}

function getLineForPath(
  doc: Document.Parsed<ParsedNode> | null,
  lineCounter: LineCounter | null,
  path: Array<string | number>,
): number {
  if (!doc || !lineCounter || !doc.contents) return 1;

  let current: unknown = doc.contents;
  let lastRange: [number, number, number] | null = isNode(current) && current.range ? current.range : null;

  for (const seg of path) {
    if (isMap(current) && typeof seg === 'string') {
      const pair = current.items.find((item) => {
        const keyNode = item.key as { value?: unknown } | null;
        return keyNode && String(keyNode.value) === seg;
      });
      if (!pair) break;
      if (isNode(pair.key) && pair.key.range) {
        lastRange = pair.key.range;
      }
      current = pair.value;
      if (isNode(current) && current.range) {
        lastRange = current.range;
      }
    } else if (isSeq(current) && typeof seg === 'number') {
      const item = current.items[seg];
      if (!item) break;
      current = item;
      if (isNode(current) && current.range) {
        lastRange = current.range;
      }
    } else {
      break;
    }
  }

  if (!lastRange) return 1;
  return lineCounter.linePos(lastRange[0]).line;
}

function formatPath(segments: Array<string | number>): string {
  let result = '';
  for (const seg of segments) {
    if (typeof seg === 'number') {
      result += `[${seg}]`;
    } else if (!result) {
      result = seg;
    } else if (/^[a-zA-Z0-9_-]+$/.test(seg)) {
      result += `.${seg}`;
    } else {
      result += `["${seg}"]`;
    }
  }
  return result || '<root>';
}

function countWildcards(pattern: string): number {
  let count = 0;
  for (const ch of pattern) {
    if (ch === '*' || ch === '?') count += 1;
  }
  return count;
}

function extractCaptureIndices(template: string): number[] {
  const indices: number[] = [];
  const re = /\$(\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(template)) !== null) {
    indices.push(Number(match[1]));
  }
  return indices;
}

function normalizeBindHost(host: string): string {
  let h = host.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) {
    h = h.slice(1, -1);
  }
  if (h === '' || h === '*') return '0.0.0.0';
  if (h === 'localhost') return '127.0.0.1';
  return h;
}

function isWildcardBindHost(host: string): boolean {
  const norm = normalizeBindHost(host);
  return norm === '0.0.0.0' || norm === '::';
}

function bindHostsOverlap(hostA: string, hostB: string): boolean {
  const normA = normalizeBindHost(hostA);
  const normB = normalizeBindHost(hostB);
  if (normA === normB) return true;
  if (isWildcardBindHost(normA) || isWildcardBindHost(normB)) return true;
  return false;
}

function isLocalTargetHost(host: string): boolean {
  const norm = normalizeBindHost(host);
  return isWildcardBindHost(norm) || isLoopbackHost(norm);
}

/**
 * Validates a Minekube Gate v0.84.17 configuration (YAML string or parsed object)
 * against strict schema rules and Gate's semantic validators (`Config.Validate()`).
 *
 * Optionally accepts `runningConfig` to compute `hotReloadable` and `restartRequired`.
 */
export function validateGateConfig(
  yamlOrObj: string | Record<string, unknown>,
  runningConfig?: GateConfig | Record<string, unknown> | null,
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  let doc: Document.Parsed<ParsedNode> | null = null;
  let lineCounter: LineCounter | null = null;
  let rawObj: unknown;

  if (typeof yamlOrObj === 'string') {
    lineCounter = new LineCounter();
    const docs = parseAllDocuments(yamlOrObj, {
      lineCounter,
      uniqueKeys: true,
      strict: true,
    });

    if (docs.length === 0) {
      rawObj = {};
    } else {
      if (docs.length > 1) {
        errors.push({
          code: 'MULTI_DOCUMENT_YAML',
          path: '<root>',
          line: 1,
          message: 'Gate config.yml must contain a single YAML document (multiple "---" documents are rejected).',
        });
      }

      doc = docs[0];
      for (const err of doc.errors) {
        const line = err.linePos?.[0]?.line ?? 1;
        errors.push({
          code: 'YAML_SYNTAX_ERROR',
          path: '<root>',
          line,
          message: err.message,
        });
      }

      if (errors.length > 0) {
        return {
          valid: false,
          hotReloadable: false,
          restartRequired: false,
          errors,
          warnings,
        };
      }

      rawObj = doc.toJS() ?? {};
    }
  } else {
    rawObj = yamlOrObj ?? {};
  }

  if (!isPlainObject(rawObj)) {
    errors.push({
      code: 'INVALID_ROOT_TYPE',
      path: '<root>',
      line: 1,
      message: 'Gate config root must be a YAML mapping/object.',
    });
    return {
      valid: false,
      hotReloadable: false,
      restartRequired: false,
      errors,
      warnings,
    };
  }

  const pushError = (code: string, path: Array<string | number>, message: string) => {
    errors.push({
      code,
      path: formatPath(path),
      line: getLineForPath(doc, lineCounter, path),
      message,
    });
  };

  const pushWarning = (code: string, path: Array<string | number>, message: string) => {
    warnings.push({
      code,
      path: formatPath(path),
      line: getLineForPath(doc, lineCounter, path),
      message,
    });
  };

  // 1. Strict Zod structural schema check (mirrors Gate KnownFields(true))
  const parsed = gateConfigSchema.safeParse(rawObj);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      if (issue.code === 'unrecognized_keys') {
        for (const unknownKey of issue.keys) {
          const fullPath = [...issue.path, unknownKey];
          pushError(
            'UNKNOWN_FIELD',
            fullPath,
            `Unknown configuration field "${unknownKey}" (Gate rejects unknown YAML keys).`,
          );
        }
      } else {
        pushError('SCHEMA_ERROR', issue.path, issue.message);
      }
    }
  }

  // Continue semantic validation on best-effort rawObj so users see all issues in one pass
  const root = rawObj as GateConfig;
  const javaCfg = isPlainObject(root.config) ? root.config : {};
  const liteCfg = isPlainObject(javaCfg.lite) ? javaCfg.lite : {};
  const liteEnabled = liteCfg.enabled === true;

  // 2. Top-level api & healthService
  const activeApiBind =
    isPlainObject(root.api) && root.api.enabled === true
      ? (root.api.bind ?? DEFAULT_GATE_API_BIND)
      : null;

  if (activeApiBind !== null) {
    if (typeof activeApiBind !== 'string' || !isValidHostPort(activeApiBind)) {
      pushError(
        'INVALID_API_BIND',
        ['api', 'bind'],
        `Invalid api.bind address "${String(activeApiBind)}"; expected host:port.`,
      );
    } else if (!isLoopbackHost(activeApiBind)) {
      pushWarning(
        'API_NON_LOOPBACK_BIND',
        ['api', 'bind'],
        `Gate Management API is bound to "${activeApiBind}" instead of loopback (127.0.0.1:9090); Gate API has no built-in auth and should not be exposed publicly.`,
      );
    }
  }

  const activeHealthBind =
    isPlainObject(root.healthService) && root.healthService.enabled === true
      ? (root.healthService.bind ?? DEFAULT_HEALTH_SERVICE_BIND)
      : null;

  if (activeHealthBind !== null) {
    if (typeof activeHealthBind !== 'string' || !isValidHostPort(activeHealthBind)) {
      pushError(
        'INVALID_HEALTH_BIND',
        ['healthService', 'bind'],
        `Invalid healthService.bind address "${String(activeHealthBind)}"; expected host:port.`,
      );
    }
  }

  // 3. Core bind & timeouts
  if (javaCfg.bind !== undefined) {
    if (typeof javaCfg.bind !== 'string' || !isValidHostPort(javaCfg.bind)) {
      pushError('INVALID_BIND_ADDRESS', ['config', 'bind'], `Invalid bind address "${String(javaCfg.bind)}"; expected host:port.`);
    }
  }

  for (const field of ['connectionTimeout', 'readTimeout', 'writeTimeout'] as const) {
    const val = javaCfg[field];
    if (val !== undefined) {
      const ms = typeof val === 'string' || typeof val === 'number' ? parseGoDurationMs(val) : null;
      if (ms === null || ms < 0 || (field !== 'writeTimeout' && ms === 0)) {
        pushError(
          'INVALID_DURATION',
          ['config', field],
          `Invalid duration "${String(val)}" for config.${field} (e.g. "5s", "30s").`,
        );
      }
    }
  }

  // 4. Online mode & offline blacklist
  if (javaCfg.onlineMode === false && !liteEnabled) {
    pushWarning(
      'OFFLINE_MODE_WARNING',
      ['config', 'onlineMode'],
      'Proxy is running in offline mode (onlineMode: false). Players are not authenticated with Mojang!',
    );
  }

  if (Array.isArray(javaCfg.offlineModeUsernameBlacklist)) {
    const seen = new Set<string>();
    javaCfg.offlineModeUsernameBlacklist.forEach((name, idx) => {
      if (typeof name !== 'string' || !MINECRAFT_USERNAME_REGEX.test(name)) {
        pushError(
          'INVALID_BLACKLIST_USERNAME',
          ['config', 'offlineModeUsernameBlacklist', idx],
          `Invalid Minecraft username "${String(name)}" in offlineModeUsernameBlacklist.`,
        );
      } else {
        const lower = name.toLowerCase();
        if (seen.has(lower)) {
          pushError(
            'DUPLICATE_BLACKLIST_USERNAME',
            ['config', 'offlineModeUsernameBlacklist', idx],
            `Duplicate username "${name}" (case-insensitive) in offlineModeUsernameBlacklist.`,
          );
        }
        seen.add(lower);
      }
    });
  }

  // 5. Auth privateKeyBits
  if (isPlainObject(javaCfg.auth) && javaCfg.auth.privateKeyBits !== undefined) {
    const bits = javaCfg.auth.privateKeyBits;
    if (typeof bits === 'number' && bits !== 0 && (bits < 1024 || bits > 8192)) {
      pushError(
        'INVALID_PRIVATE_KEY_BITS',
        ['config', 'auth', 'privateKeyBits'],
        `auth.privateKeyBits must be 0 (default 1024) or between 1024 and 8192 (got ${bits}).`,
      );
    }
  }

  // 6. Classic servers, try, forcedHosts
  const servers = isPlainObject(javaCfg.servers) ? javaCfg.servers : {};
  const serverNames = new Set(Object.keys(servers));

  for (const [name, addr] of Object.entries(servers)) {
    if (!SERVER_NAME_REGEX.test(name)) {
      pushError(
        'INVALID_SERVER_NAME',
        ['config', 'servers', name],
        `Server name "${name}" must match ^[a-zA-Z0-9._-]{1,63}$.`,
      );
    }
    if (typeof addr !== 'string' || !isValidHostPort(addr)) {
      pushError(
        'INVALID_SERVER_ADDRESS',
        ['config', 'servers', name],
        `Backend server "${name}" has invalid address "${String(addr)}"; expected host:port.`,
      );
    }
  }

  if (Array.isArray(javaCfg.try)) {
    javaCfg.try.forEach((srv, idx) => {
      if (typeof srv === 'string' && !serverNames.has(srv)) {
        pushError(
          'INVALID_TRY_SERVER',
          ['config', 'try', idx],
          `Fallback/try server "${srv}" must be registered under config.servers.`,
        );
      }
    });
  }

  if (isPlainObject(javaCfg.forcedHosts)) {
    for (const [host, targets] of Object.entries(javaCfg.forcedHosts)) {
      if (Array.isArray(targets)) {
        targets.forEach((srv, idx) => {
          if (typeof srv === 'string' && !serverNames.has(srv)) {
            pushError(
              'INVALID_FORCED_HOST_SERVER',
              ['config', 'forcedHosts', host, idx],
              `Forced host "${host}" references unregistered server "${srv}".`,
            );
          }
        });
      }
    }
  }

  // 7. Forwarding
  if (isPlainObject(javaCfg.forwarding)) {
    const mode = javaCfg.forwarding.mode ?? 'legacy';
    if (mode === 'velocity' && !javaCfg.forwarding.velocitySecret && !liteEnabled) {
      pushWarning(
        'MISSING_VELOCITY_SECRET',
        ['config', 'forwarding', 'velocitySecret'],
        'Velocity forwarding is enabled with an empty velocitySecret (set it here or via GATE_VELOCITY_SECRET env var).',
      );
    }
    if (mode === 'bungeeguard' && !javaCfg.forwarding.bungeeGuardSecret && !liteEnabled) {
      pushWarning(
        'MISSING_BUNGEEGUARD_SECRET',
        ['config', 'forwarding', 'bungeeGuardSecret'],
        'BungeeGuard forwarding is enabled with an empty bungeeGuardSecret (set it here or via GATE_BUNGEEGUARD_SECRET env var).',
      );
    }
  }

  // 8. Compression
  if (isPlainObject(javaCfg.compression)) {
    const { threshold, level } = javaCfg.compression;
    if (typeof threshold === 'number') {
      if (threshold < -1) {
        pushError(
          'INVALID_COMPRESSION_THRESHOLD',
          ['config', 'compression', 'threshold'],
          `compression.threshold must be >= -1 (got ${threshold}).`,
        );
      } else if (threshold === 0 && !liteEnabled) {
        pushWarning(
          'COMPRESSION_ZERO_THRESHOLD',
          ['config', 'compression', 'threshold'],
          'compression.threshold is 0 (compressing every packet increases CPU usage).',
        );
      }
    }
    if (typeof level === 'number') {
      if (level < -1 || level > 9) {
        pushError(
          'INVALID_COMPRESSION_LEVEL',
          ['config', 'compression', 'level'],
          `compression.level must be between -1 and 9 (got ${level}).`,
        );
      } else if (level === 0 && !liteEnabled) {
        pushWarning(
          'COMPRESSION_ZERO_LEVEL',
          ['config', 'compression', 'level'],
          'compression.level is 0 (no compression performed despite compression framing).',
        );
      }
    }
  }

  // 9. Quota (connections & logins)
  if (isPlainObject(javaCfg.quota)) {
    for (const bucket of ['connections', 'logins'] as const) {
      const q = javaCfg.quota[bucket];
      if (isPlainObject(q) && q.enabled !== false) {
        if (typeof q.ops === 'number' && q.ops <= 0) {
          pushError(
            'INVALID_QUOTA_OPS',
            ['config', 'quota', bucket, 'ops'],
            `quota.${bucket}.ops must be > 0 when enabled.`,
          );
        }
        if (typeof q.burst === 'number' && q.burst < 1) {
          pushError(
            'INVALID_QUOTA_BURST',
            ['config', 'quota', bucket, 'burst'],
            `quota.${bucket}.burst must be >= 1 when enabled.`,
          );
        }
        if (typeof q.maxEntries === 'number' && q.maxEntries < 1) {
          pushError(
            'INVALID_QUOTA_MAX_ENTRIES',
            ['config', 'quota', bucket, 'maxEntries'],
            `quota.${bucket}.maxEntries must be >= 1 when enabled.`,
          );
        }
      }
    }
  }

  // 10. Packet limiter
  if (isPlainObject(javaCfg.packetLimiter)) {
    const interval = javaCfg.packetLimiter.interval;
    if (interval !== undefined) {
      const ms = typeof interval === 'string' || typeof interval === 'number' ? parseGoDurationMs(interval) : null;
      if (ms === null || ms <= 0) {
        pushError(
          'INVALID_PACKET_LIMITER_INTERVAL',
          ['config', 'packetLimiter', 'interval'],
          `packetLimiter.interval must be a positive Go duration (got "${String(javaCfg.packetLimiter.interval)}").`,
        );
      }
    }
  }

  // 11. PROXY protocol trusted proxies (always validated even when proxyProtocol is false)
  if (Array.isArray(javaCfg.proxyProtocolTrustedProxies)) {
    javaCfg.proxyProtocolTrustedProxies.forEach((cidr, idx) => {
      if (typeof cidr !== 'string' || !isValidIpOrCidr(cidr)) {
        pushError(
          'INVALID_TRUSTED_PROXY_CIDR',
          ['config', 'proxyProtocolTrustedProxies', idx],
          `Invalid IP or CIDR "${String(cidr)}" in proxyProtocolTrustedProxies.`,
        );
      } else if (isWildcardCidr(cidr)) {
        pushWarning(
          'TRUSTED_PROXY_WILDCARD',
          ['config', 'proxyProtocolTrustedProxies', idx],
          `Trusted proxy CIDR "${cidr}" trusts all IP addresses, allowing IP spoofing via PROXY headers.`,
        );
      }
    });
  }

  // 12. Query
  if (isPlainObject(javaCfg.query) && javaCfg.query.enabled === true) {
    const port = javaCfg.query.port ?? 25577;
    if (typeof port !== 'number' || port < 1 || port > 65535) {
      pushError(
        'INVALID_QUERY_PORT',
        ['config', 'query', 'port'],
        `query.port must be between 1 and 65535 (got ${String(port)}).`,
      );
    }
  }

  // 13. Lite mode validation & Lite-ignored Classic setting warnings
  const routes = Array.isArray(liteCfg.routes) ? liteCfg.routes : [];
  if (liteEnabled && routes.length === 0) {
    pushError(
      'LITE_EMPTY_ROUTES',
      ['config', 'lite', 'routes'],
      'config.lite.routes must contain at least one route when Lite mode is enabled.',
    );
  }

  routes.forEach((route, idx) => {
    if (!isPlainObject(route)) return;
    const hosts = normalizeStringArray(route.host).filter((h) => typeof h === 'string' && h.trim().length > 0);
    const backends = normalizeStringArray(route.backend).filter((b) => typeof b === 'string' && b.trim().length > 0);

    if (hosts.length === 0) {
      pushError('LITE_ROUTE_EMPTY_HOST', ['config', 'lite', 'routes', idx, 'host'], `Lite route #${idx + 1} requires at least one host pattern.`);
    }
    if (backends.length === 0) {
      pushError('LITE_ROUTE_EMPTY_BACKEND', ['config', 'lite', 'routes', idx, 'backend'], `Lite route #${idx + 1} requires at least one backend address.`);
    }

    if (route.cachePingTTL !== undefined) {
      const ttl = route.cachePingTTL;
      const ms = typeof ttl === 'string' || typeof ttl === 'number' ? parseGoDurationMs(ttl) : null;
      if (ms === null) {
        pushError(
          'INVALID_CACHE_PING_TTL',
          ['config', 'lite', 'routes', idx, 'cachePingTTL'],
          `Invalid cachePingTTL duration "${String(route.cachePingTTL)}" on Lite route #${idx + 1}.`,
        );
      }
    }

    if (route.realIP !== undefined) {
      pushWarning(
        'DEPRECATED_LITE_REAL_IP',
        ['config', 'lite', 'routes', idx, 'realIP'],
        `Lite route #${idx + 1} uses deprecated "realIP"; use "tcpShieldRealIP" instead.`,
      );
    }

    const minWildcards = hosts.length > 0 ? Math.min(...hosts.map(countWildcards)) : 0;
    backends.forEach((backend, bIdx) => {
      const captures = extractCaptureIndices(backend);
      if (captures.length > 0) {
        for (const capIdx of captures) {
          if (capIdx < 1 || capIdx > minWildcards) {
            pushError(
              'INVALID_LITE_CAPTURE',
              ['config', 'lite', 'routes', idx, 'backend', bIdx],
              `Lite route #${idx + 1} backend "${backend}" references capture "$${capIdx}", but host pattern(s) only provide ${minWildcards} wildcard(s).`,
            );
          }
        }
      } else if (!isValidHostPort(backend)) {
        pushError(
          'INVALID_LITE_BACKEND',
          ['config', 'lite', 'routes', idx, 'backend', bIdx],
          `Lite route #${idx + 1} backend "${backend}" must be a valid host:port or wildcard template.`,
        );
      }
    });
  });

  if (liteEnabled) {
    if (Object.keys(servers).length > 0) {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'servers'],
        'config.servers is ignored while Lite mode is enabled (routing uses config.lite.routes).',
      );
    }
    if (Array.isArray(javaCfg.try) && javaCfg.try.length > 0) {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'try'],
        'config.try is ignored while Lite mode is enabled.',
      );
    }
    if (isPlainObject(javaCfg.forcedHosts) && Object.keys(javaCfg.forcedHosts).length > 0) {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'forcedHosts'],
        'config.forcedHosts is ignored while Lite mode is enabled.',
      );
    }
    if (javaCfg.onlineMode === false) {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'onlineMode'],
        'config.onlineMode is ignored while Lite mode is enabled (backends handle authentication).',
      );
    }
    if (isPlainObject(javaCfg.forwarding) && javaCfg.forwarding.mode && javaCfg.forwarding.mode !== 'legacy') {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'forwarding'],
        'config.forwarding is ignored while Lite mode is enabled.',
      );
    }
    if (
      isPlainObject(javaCfg.compression) &&
      ((javaCfg.compression.threshold !== undefined && javaCfg.compression.threshold !== 256) ||
        (javaCfg.compression.level !== undefined && javaCfg.compression.level !== -1))
    ) {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'compression'],
        'config.compression is ignored while Lite mode is enabled.',
      );
    }
    if (javaCfg.announceForge === true) {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'announceForge'],
        'config.announceForge is ignored while Lite mode is enabled.',
      );
    }
    if (Array.isArray(javaCfg.offlineModeUsernameBlacklist) && javaCfg.offlineModeUsernameBlacklist.length > 0) {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'offlineModeUsernameBlacklist'],
        'config.offlineModeUsernameBlacklist is ignored while Lite mode is enabled.',
      );
    }
    if (isPlainObject(javaCfg.auth) && javaCfg.auth.privateKeyBits && javaCfg.auth.privateKeyBits !== 0) {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'auth', 'privateKeyBits'],
        'config.auth.privateKeyBits is ignored while Lite mode is enabled.',
      );
    }
    if (
      isPlainObject(javaCfg.permissions) &&
      ((Array.isArray(javaCfg.permissions.default) && javaCfg.permissions.default.length > 0) ||
        (isPlainObject(javaCfg.permissions.players) && Object.keys(javaCfg.permissions.players).length > 0) ||
        (isPlainObject(javaCfg.permissions.deny) && Object.keys(javaCfg.permissions.deny).length > 0))
    ) {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'permissions'],
        'config.permissions is ignored while Lite mode is enabled.',
      );
    }
    if (javaCfg.brandSuffix !== undefined && javaCfg.brandSuffix !== '' && javaCfg.brandSuffix !== ' (Gate by Minekube)') {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'brandSuffix'],
        'config.brandSuffix is ignored while Lite mode is enabled.',
      );
    }
    if (isPlainObject(javaCfg.status) && javaCfg.status.motd) {
      pushWarning(
        'LITE_IGNORED_SETTING',
        ['config', 'status'],
        'config.status (global MOTD) is ignored in Lite mode; configure per-route fallback status under config.lite.routes instead.',
      );
    }
  }

  // 14. Bedrock cross-play checks
  if (isPlainObject(javaCfg.bedrock) && javaCfg.bedrock.enabled === true) {
    const bf = javaCfg.bedrock.backendFloodgate;
    if (isPlainObject(bf) && bf.enabled === true) {
      const fwdObj = isPlainObject(javaCfg.forwarding) ? javaCfg.forwarding : {};
      const fwdMode = typeof fwdObj.mode === 'string' ? fwdObj.mode : 'legacy';
      if (fwdMode === 'legacy' || fwdMode === 'bungeeguard') {
        pushError(
          'BEDROCK_FLOODGATE_FORWARDING_CONFLICT',
          ['config', 'bedrock', 'backendFloodgate', 'enabled'],
          `bedrock.backendFloodgate is incompatible with forwarding.mode "${fwdMode}" (must be "none" or "velocity").`,
        );
      }
    }
  }

  // 15. ViaLite checks
  if (isPlainObject(javaCfg.via) && javaCfg.via.enabled === true) {
    if (typeof javaCfg.via.maxDynamicBackends === 'number' && javaCfg.via.maxDynamicBackends < 0) {
      pushError(
        'INVALID_VIA_MAX_BACKENDS',
        ['config', 'via', 'maxDynamicBackends'],
        'via.maxDynamicBackends must be >= 0.',
      );
    }
    if (
      typeof javaCfg.via.dynamicBackendMemoryMB === 'number' &&
      javaCfg.via.dynamicBackendMemoryMB !== 0 &&
      javaCfg.via.dynamicBackendMemoryMB < 16
    ) {
      pushError(
        'INVALID_VIA_MEMORY_MB',
        ['config', 'via', 'dynamicBackendMemoryMB'],
        'via.dynamicBackendMemoryMB must be 0 (default) or >= 16.',
      );
    }
  }

  // 16. Gate Extra multi-listener validation (`extra.listeners`)
  if (isPlainObject(root.extra) && Array.isArray(root.extra.listeners)) {
    const seenIds = new Set<string>();
    const parsedApi = typeof activeApiBind === 'string' ? parseHostPort(activeApiBind) : null;
    const parsedHealth = typeof activeHealthBind === 'string' ? parseHostPort(activeHealthBind) : null;
    const enabledEntries: Array<{
      idx: number;
      id: string;
      host: string;
      port: number;
      hosts: string[];
    }> = [];

    root.extra.listeners.forEach((listener, idx) => {
      if (!isPlainObject(listener)) return;

      const id = typeof listener.id === 'string' ? listener.id.trim() : '';
      if (!id) {
        pushError(
          'INVALID_EXTRA_LISTENER_ID',
          ['extra', 'listeners', idx, 'id'],
          `Extra listener #${idx + 1} requires a non-empty id.`,
        );
      } else {
        const lowerId = id.toLowerCase();
        if (seenIds.has(lowerId)) {
          pushError(
            'DUPLICATE_EXTRA_LISTENER_ID',
            ['extra', 'listeners', idx, 'id'],
            `Duplicate extra listener id "${id}" (case-insensitive).`,
          );
        }
        seenIds.add(lowerId);
      }

      const listenStr = typeof listener.listen === 'string' ? listener.listen : '';
      const parsedListen = parseHostPort(listenStr);
      if (!parsedListen || !isValidPort(parsedListen.port)) {
        pushError(
          'INVALID_EXTRA_LISTENER_BIND',
          ['extra', 'listeners', idx, 'listen'],
          `Extra listener "${id || idx + 1}" has invalid listen address "${String(listener.listen)}"; expected host:port with port 1-65535.`,
        );
      }

      const backends = normalizeStringArray(listener.backend).filter((b) => b.trim().length > 0);
      if (backends.length === 0) {
        pushError(
          'EXTRA_LISTENER_EMPTY_BACKEND',
          ['extra', 'listeners', idx, 'backend'],
          `Extra listener "${id || idx + 1}" requires at least one backend address.`,
        );
      } else {
        backends.forEach((backend, bIdx) => {
          if (!isValidHostPort(backend)) {
            pushError(
              'INVALID_EXTRA_LISTENER_BACKEND',
              ['extra', 'listeners', idx, 'backend', bIdx],
              `Extra listener "${id || idx + 1}" backend "${backend}" must be a valid host:port.`,
            );
          }
        });
      }

      if (listener.cachePingTTL !== undefined) {
        const ttl = listener.cachePingTTL;
        const ms =
          typeof ttl === 'string' || typeof ttl === 'number' ? parseGoDurationMs(ttl) : null;
        if (ms === null) {
          pushError(
            'INVALID_CACHE_PING_TTL',
            ['extra', 'listeners', idx, 'cachePingTTL'],
            `Invalid cachePingTTL duration "${String(listener.cachePingTTL)}" on extra listener "${id || idx + 1}".`,
          );
        }
      }

      const rawHosts = normalizeStringArray(listener.hosts).map((h) => h.trim()).filter(Boolean);
      const effectiveHosts = rawHosts.length > 0 ? rawHosts : ['*'];
      rawHosts.forEach((pattern, hIdx) => {
        if (!isValidProxyHostPattern(pattern)) {
          pushError(
            'INVALID_EXTRA_LISTENER_HOST',
            ['extra', 'listeners', idx, 'hosts', hIdx],
            `Extra listener "${id || idx + 1}" has invalid host pattern "${pattern}".`,
          );
        }
      });

      const isEnabled = listener.enabled !== false;
      if (isEnabled && parsedListen && isValidPort(parsedListen.port)) {
        if (parsedApi && parsedApi.port === parsedListen.port && bindHostsOverlap(parsedListen.host, parsedApi.host)) {
          pushError(
            ERROR_CODES.PORT_CONFLICT,
            ['extra', 'listeners', idx, 'listen'],
            `Extra listener "${id || idx + 1}" (${listenStr}) collides with api.bind (${activeApiBind}).`,
          );
        }
        if (parsedHealth && parsedHealth.port === parsedListen.port && bindHostsOverlap(parsedListen.host, parsedHealth.host)) {
          pushError(
            ERROR_CODES.PORT_CONFLICT,
            ['extra', 'listeners', idx, 'listen'],
            `Extra listener "${id || idx + 1}" (${listenStr}) collides with healthService.bind (${activeHealthBind}).`,
          );
        }

        for (const prev of enabledEntries) {
          if (prev.port !== parsedListen.port) continue;
          if (!bindHostsOverlap(prev.host, parsedListen.host)) continue;

          if (normalizeBindHost(prev.host) !== normalizeBindHost(parsedListen.host)) {
            pushError(
              ERROR_CODES.PORT_CONFLICT,
              ['extra', 'listeners', idx, 'listen'],
              `Extra listener "${id || idx + 1}" (${listenStr}) conflicts on port ${parsedListen.port} with "${prev.id}" (${formatHostPort(prev.host, prev.port)}).`,
            );
            continue;
          }

          for (const hNew of effectiveHosts) {
            const overlapping = prev.hosts.find((hPrev) => proxyHostPatternsOverlap(hPrev, hNew));
            if (overlapping) {
              pushError(
                ERROR_CODES.PORT_CONFLICT,
                ['extra', 'listeners', idx, 'hosts'],
                `Extra listener "${id || idx + 1}" host pattern "${hNew}" overlaps with "${overlapping}" on listener "${prev.id}" (${listenStr}).`,
              );
              break;
            }
          }
        }

        enabledEntries.push({
          idx,
          id: id || `#${idx + 1}`,
          host: parsedListen.host,
          port: parsedListen.port,
          hosts: effectiveHosts,
        });
      }

      if (Array.isArray(listener.weights) && listener.weights.length > 0 && listener.weights.length !== backends.length) {
        pushError(
          'INVALID_EXTRA_LISTENER_WEIGHTS',
          ['extra', 'listeners', idx, 'weights'],
          `Extra listener "${id || idx + 1}" weights length (${listener.weights.length}) must match backend length (${backends.length}).`,
        );
      }

      if (Array.isArray(listener.backupBackends)) {
        listener.backupBackends.forEach((bAddr, bIdx) => {
          if (typeof bAddr !== 'string' || !isValidHostPort(bAddr)) {
            pushError(
              'INVALID_EXTRA_BACKUP_BACKEND',
              ['extra', 'listeners', idx, 'backupBackends', bIdx],
              `Extra listener "${id || idx + 1}" backup backend "${String(bAddr)}" must be a valid host:port.`,
            );
          }
        });
      }
    });
  }

  // 17. Gate Extra outbounds, security, apiAuth, drainTimeout semantic checks
  if (isPlainObject(root.extra)) {
    const extraObj = root.extra;

    if (extraObj.drainTimeout !== undefined) {
      const dt = extraObj.drainTimeout;
      const ms = typeof dt === 'string' || typeof dt === 'number' ? parseGoDurationMs(dt) : null;
      if (ms === null || ms <= 0) {
        pushError(
          'INVALID_EXTRA_DRAIN_TIMEOUT',
          ['extra', 'drainTimeout'],
          `extra.drainTimeout must be a positive Go duration (got "${String(dt)}").`,
        );
      }
    }

    const outboundNames = new Set<string>(['direct']);
    if (Array.isArray(extraObj.outbounds)) {
      const seenOutbounds = new Set<string>();
      extraObj.outbounds.forEach((ob, idx) => {
        if (!isPlainObject(ob)) return;
        const name = typeof ob.name === 'string' ? ob.name.trim() : '';
        if (!name) {
          pushError('INVALID_EXTRA_OUTBOUND_NAME', ['extra', 'outbounds', idx, 'name'], `Outbound #${idx + 1} requires a non-empty name.`);
        } else {
          const lower = name.toLowerCase();
          if (seenOutbounds.has(lower)) {
            pushError('DUPLICATE_EXTRA_OUTBOUND_NAME', ['extra', 'outbounds', idx, 'name'], `Duplicate outbound name "${name}".`);
          }
          seenOutbounds.add(lower);
          outboundNames.add(lower);
        }
        if ((ob.type === 'socks5' || ob.type === 'http_connect') && (typeof ob.address !== 'string' || !isValidHostPort(ob.address))) {
          pushError(
            'INVALID_EXTRA_OUTBOUND_ADDRESS',
            ['extra', 'outbounds', idx, 'address'],
            `Outbound "${name || idx + 1}" of type "${ob.type}" requires a valid host:port address.`,
          );
        }
        if (ob.bindAddress !== undefined && ob.bindAddress !== '' && (typeof ob.bindAddress !== 'string' || !isValidIpOrCidr(ob.bindAddress) || ob.bindAddress.includes('/'))) {
          pushError(
            'INVALID_EXTRA_OUTBOUND_BIND',
            ['extra', 'outbounds', idx, 'bindAddress'],
            `Outbound "${name || idx + 1}" bindAddress "${String(ob.bindAddress)}" must be a valid IPv4/IPv6 address.`,
          );
        }
      });

      if (Array.isArray(extraObj.listeners)) {
        extraObj.listeners.forEach((listener, idx) => {
          if (!isPlainObject(listener)) return;
          if (typeof listener.outbound === 'string' && listener.outbound.trim() && !outboundNames.has(listener.outbound.trim().toLowerCase())) {
            pushError(
              'UNKNOWN_EXTRA_OUTBOUND',
              ['extra', 'listeners', idx, 'outbound'],
              `Listener "${listener.id || idx + 1}" references unknown outbound "${listener.outbound}".`,
            );
          }
          if (Array.isArray(listener.outbounds)) {
            listener.outbounds.forEach((ref, rIdx) => {
              if (typeof ref === 'string' && ref.trim() && !outboundNames.has(ref.trim().toLowerCase())) {
                pushError(
                  'UNKNOWN_EXTRA_OUTBOUND',
                  ['extra', 'listeners', idx, 'outbounds', rIdx],
                  `Listener "${listener.id || idx + 1}" references unknown outbound "${ref}".`,
                );
              }
            });
          }
        });
      }
    }

    if (isPlainObject(extraObj.security)) {
      const sec = extraObj.security;
      for (const listKey of ['allowList', 'denyList'] as const) {
        const list = sec[listKey];
        if (Array.isArray(list)) {
          list.forEach((entry, idx) => {
            if (typeof entry !== 'string' || !isValidIpOrCidr(entry)) {
              pushError(
                'INVALID_SECURITY_CIDR',
                ['extra', 'security', listKey, idx],
                `Invalid IP or CIDR "${String(entry)}" in extra.security.${listKey}.`,
              );
            }
          });
        }
      }
      if (sec.handshakeTimeout !== undefined) {
        const ht = sec.handshakeTimeout;
        const ms = typeof ht === 'string' || typeof ht === 'number' ? parseGoDurationMs(ht) : null;
        if (ms === null || ms <= 0) {
          pushError(
            'INVALID_HANDSHAKE_TIMEOUT',
            ['extra', 'security', 'handshakeTimeout'],
            `extra.security.handshakeTimeout must be a positive Go duration.`,
          );
        }
      }
    }

    if (isPlainObject(extraObj.apiAuth) && extraObj.apiAuth.enabled === true) {
      if (typeof extraObj.apiAuth.token !== 'string' || extraObj.apiAuth.token.trim().length < 8) {
        pushError(
          'INVALID_EXTRA_API_AUTH_TOKEN',
          ['extra', 'apiAuth', 'token'],
          'extra.apiAuth.token must be at least 8 characters when apiAuth.enabled is true.',
        );
      }
    }
  }

  const valid = errors.length === 0;
  let hotReloadable = false;
  let restartRequired = false;
  let restartReason: string | undefined;

  if (valid && runningConfig) {
    const diff = classifyConfigDiff(runningConfig, rawObj);
    hotReloadable = diff.hotReloadable;
    restartRequired = diff.restartRequired;
    if (diff.restartRequired && diff.reasons.length > 0) {
      restartReason = diff.reasons[0];
    }
  }

  return {
    valid,
    hotReloadable,
    restartRequired,
    ...(restartReason ? { restartReason } : {}),
    errors,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Gate Lite Wildcard Route Matcher (matches Gate's * and ? + $1/$2 substitution)
// ---------------------------------------------------------------------------

function compileWildcardPattern(pattern: string): RegExp {
  const escaped = pattern
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '(.*)')
    .replace(/\?/g, '(.)');
  return new RegExp(`^${escaped}$`, 'i');
}

export function testLiteRouteMatch(
  routes: Array<Pick<LiteRouteInput, 'host' | 'backend' | 'strategy'>>,
  hostInput: string,
): LiteRouteTestResult {
  const normalizedHost = hostInput.trim().toLowerCase().replace(/\.$/, '');

  for (let i = 0; i < routes.length; i++) {
    const route = routes[i];
    const patterns = Array.isArray(route.host) ? route.host : [route.host];

    for (const pattern of patterns) {
      const re = compileWildcardPattern(pattern);
      const match = re.exec(normalizedHost);
      if (match) {
        const captures = match.slice(1);
        const backends = Array.isArray(route.backend) ? route.backend : [route.backend];
        const resolvedBackends = backends.map((tpl) =>
          tpl.replace(/\$(\d+)/g, (full, idxStr: string) => {
            const idx = Number(idxStr) - 1;
            return idx >= 0 && idx < captures.length ? captures[idx] : full;
          }),
        );
        return {
          matched: true,
          routeIndex: i,
          matchedPattern: pattern,
          captures,
          resolvedBackends,
          strategy: (route.strategy ?? '') as LiteStrategy | '',
        };
      }
    }
  }

  return {
    matched: false,
    routeIndex: -1,
    matchedPattern: '',
    captures: [],
    resolvedBackends: [],
    strategy: '',
  };
}

// ---------------------------------------------------------------------------
// Proxy Listener Line Validation (Pure, Synchronous — OS occupancy is server-side)
// ---------------------------------------------------------------------------

/**
 * Pure validator for proxy listener forwarding lines against format/range rules,
 * cross-line host/port conflict rules, target==listen loop detection, and reserved port roles
 * (web_panel, gate_api, mc_proxy, target_server).
 */
export function validateProxyLines(
  lines: ProxyLineInput[],
  reservedPorts: PortSummaryItem[] = [],
): PortConflictIssue[] {
  const issues: PortConflictIssue[] = [];
  const seenIds = new Set<string>();

  interface ValidEnabledLine {
    index: number;
    lineId?: string;
    label: string;
    mode: ProxyLineInput['mode'];
    listenHost: string;
    normListenHost: string;
    listenPort: number;
    hosts: string[];
  }

  const enabledValidLines: ValidEnabledLine[] = [];

  lines.forEach((line, index) => {
    const lineId = line.id?.trim() || undefined;
    const label = line.name?.trim() || lineId || `line[${index}]`;

    // 1. Duplicate ID check (if IDs provided)
    if (lineId) {
      const lowerId = lineId.toLowerCase();
      if (seenIds.has(lowerId)) {
        issues.push({
          severity: 'error',
          code: ERROR_CODES.ALREADY_EXISTS,
          field: 'id',
          message: `Duplicate proxy line id "${lineId}".`,
          conflictingWith: lineId,
          lineId,
        });
      }
      seenIds.add(lowerId);
    }

    // 2. Basic field format & port range checks
    if (!line.name || !line.name.trim()) {
      issues.push({
        severity: 'error',
        code: ERROR_CODES.VALIDATION_FAILED,
        field: 'name',
        message: 'Line name is required.',
        lineId,
      });
    }

    if (line.mode !== 'multi_port' && line.mode !== 'multi_domain') {
      issues.push({
        severity: 'error',
        code: ERROR_CODES.VALIDATION_FAILED,
        field: 'mode',
        message: `Invalid proxy line mode "${String(line.mode)}"; expected "multi_port" or "multi_domain".`,
        lineId,
      });
    }

    const listenHostValid = typeof line.listenHost === 'string' && isValidHost(line.listenHost);
    if (!listenHostValid) {
      issues.push({
        severity: 'error',
        code: ERROR_CODES.INVALID_PORT,
        field: 'listenHost',
        message: `Invalid listen host "${String(line.listenHost)}"; expected an IP or hostname without port.`,
        role: 'mc_proxy',
        lineId,
      });
    }

    const listenPortValid = typeof line.listenPort === 'number' && isValidPort(line.listenPort);
    if (!listenPortValid) {
      issues.push({
        severity: 'error',
        code: ERROR_CODES.INVALID_PORT,
        field: 'listenPort',
        message: `Listen port "${String(line.listenPort)}" must be an integer between 1 and 65535.`,
        role: 'mc_proxy',
        lineId,
      });
    }

    const targetHostValid = typeof line.targetHost === 'string' && isValidHost(line.targetHost);
    if (!targetHostValid) {
      issues.push({
        severity: 'error',
        code: ERROR_CODES.INVALID_PORT,
        field: 'targetHost',
        message: `Invalid target host "${String(line.targetHost)}"; expected an IP or hostname without port.`,
        role: 'target_server',
        lineId,
      });
    }

    const targetPortValid = typeof line.targetPort === 'number' && isValidPort(line.targetPort);
    if (!targetPortValid) {
      issues.push({
        severity: 'error',
        code: ERROR_CODES.INVALID_PORT,
        field: 'targetPort',
        message: `Target port "${String(line.targetPort)}" must be an integer between 1 and 65535.`,
        role: 'target_server',
        lineId,
      });
    }

    if (line.cachePingTTL !== undefined && line.cachePingTTL !== '') {
      if (parseGoDurationMs(line.cachePingTTL) === null) {
        issues.push({
          severity: 'error',
          code: ERROR_CODES.VALIDATION_FAILED,
          field: 'cachePingTTL',
          message: `Invalid cachePingTTL duration "${line.cachePingTTL}".`,
          lineId,
        });
      }
    }

    const rawHosts = Array.isArray(line.hosts)
      ? line.hosts.map((h) => (typeof h === 'string' ? h.trim() : '')).filter(Boolean)
      : [];

    if (line.mode === 'multi_domain' && rawHosts.length === 0) {
      issues.push({
        severity: 'error',
        code: ERROR_CODES.VALIDATION_FAILED,
        field: 'hosts',
        message: `Line "${label}" in multi_domain mode requires at least one host pattern.`,
        lineId,
      });
    }

    for (const pattern of rawHosts) {
      if (!isValidProxyHostPattern(pattern)) {
        issues.push({
          severity: 'error',
          code: ERROR_CODES.VALIDATION_FAILED,
          field: 'hosts',
          message: `Invalid host pattern "${pattern}" (expected "*", an exact domain, or "*.domain").`,
          lineId,
        });
      }
    }

    // 3. Target == listen loop detection on the same host
    if (listenHostValid && listenPortValid && targetHostValid && targetPortValid) {
      if (line.listenPort === line.targetPort) {
        const normListen = normalizeBindHost(line.listenHost);
        const normTarget = normalizeBindHost(line.targetHost);
        const isLoop =
          normListen === normTarget ||
          (isWildcardBindHost(normListen) && isLocalTargetHost(normTarget));

        if (isLoop) {
          issues.push({
            severity: 'error',
            code: ERROR_CODES.PORT_CONFLICT,
            field: 'targetPort',
            message: `Forwarding loop detected: line "${label}" listens on ${formatHostPort(line.listenHost, line.listenPort)} and targets ${formatHostPort(line.targetHost, line.targetPort)} on the same host.`,
            role: 'target_server',
            conflictingWith: formatHostPort(line.listenHost, line.listenPort),
            lineId,
          });
        }
      }
    }

    // Disabled lines do not bind sockets, so skip port-binding conflict checks
    if (!line.enabled || !listenHostValid || !listenPortValid) {
      return;
    }

    // 4. Collisions with reserved port roles (web_panel, gate_api, health, main Gate bind, local target_server)
    for (const reserved of reservedPorts) {
      if (reserved.port !== line.listenPort) continue;
      // Do not conflict a line against its own currently-active port entry
      if (reserved.lineId && lineId && reserved.lineId === lineId) continue;

      const reservedHost = reserved.host || parseHostPort(reserved.bind)?.host || '0.0.0.0';

      if (reserved.role === 'target_server') {
        // Remote target servers on another machine do not occupy local listen sockets
        const normRes = normalizeBindHost(reservedHost);
        const normListen = normalizeBindHost(line.listenHost);
        const collidesLocal =
          normRes === normListen ||
          (isWildcardBindHost(normListen) && isLocalTargetHost(normRes));
        if (!collidesLocal) continue;
      } else if (!bindHostsOverlap(line.listenHost, reservedHost)) {
        continue;
      }

      const ownerLabel = reserved.owner || `${reserved.role} (${reserved.bind})`;
      issues.push({
        severity: 'error',
        code: ERROR_CODES.PORT_CONFLICT,
        field: 'listenPort',
        message: `Listen address ${formatHostPort(line.listenHost, line.listenPort)} on line "${label}" collides with reserved ${reserved.role} port ${reserved.bind} (${ownerLabel}).`,
        role: reserved.role,
        conflictingWith: ownerLabel,
        lineId,
      });
    }

    const effectiveHosts =
      line.mode === 'multi_port' ? ['*'] : rawHosts.length > 0 ? rawHosts : ['*'];

    const current: ValidEnabledLine = {
      index,
      lineId,
      label,
      mode: line.mode,
      listenHost: line.listenHost.trim(),
      normListenHost: normalizeBindHost(line.listenHost),
      listenPort: line.listenPort,
      hosts: effectiveHosts,
    };

    // 5. Cross-line listen & host pattern conflict checks
    for (const prev of enabledValidLines) {
      if (prev.listenPort !== current.listenPort) continue;
      if (!bindHostsOverlap(prev.listenHost, current.listenHost)) continue;

      // Different bind hosts that overlap (e.g. 0.0.0.0:25566 vs 127.0.0.1:25566) cannot share one socket
      if (prev.normListenHost !== current.normListenHost) {
        issues.push({
          severity: 'error',
          code: ERROR_CODES.PORT_CONFLICT,
          field: 'listenHost',
          message: `Listen address ${formatHostPort(current.listenHost, current.listenPort)} on line "${current.label}" conflicts on port ${current.listenPort} with line "${prev.label}" (${formatHostPort(prev.listenHost, prev.listenPort)}).`,
          role: 'mc_proxy',
          conflictingWith: prev.label,
          lineId,
        });
        continue;
      }

      // Same listen host:port — check multi_port vs multi_domain & overlapping host patterns
      if (prev.mode === 'multi_port' || current.mode === 'multi_port') {
        issues.push({
          severity: 'error',
          code: ERROR_CODES.PORT_CONFLICT,
          field: 'listenPort',
          message: `Listen address ${formatHostPort(current.listenHost, current.listenPort)} cannot be shared when a multi_port ("*") line is present ("${prev.label}" vs "${current.label}").`,
          role: 'mc_proxy',
          conflictingWith: prev.label,
          lineId,
        });
        continue;
      }

      // Both are multi_domain on the exact same listen host:port: host patterns must not overlap
      for (const hCur of current.hosts) {
        const overlapping = prev.hosts.find((hPrev) => proxyHostPatternsOverlap(hPrev, hCur));
        if (overlapping) {
          issues.push({
            severity: 'error',
            code: ERROR_CODES.PORT_CONFLICT,
            field: 'hosts',
            message: `Host pattern "${hCur}" on line "${current.label}" overlaps with "${overlapping}" on line "${prev.label}" sharing ${formatHostPort(current.listenHost, current.listenPort)}.`,
            role: 'mc_proxy',
            conflictingWith: prev.label,
            lineId,
          });
          break;
        }
      }
    }

    enabledValidLines.push(current);
  });

  return issues;
}
