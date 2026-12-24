import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GATE_CONFIG_YAML,
  testLiteRouteMatch,
  validateGateConfig,
} from '../index.js';

describe('validateGateConfig', () => {
  it('validates DEFAULT_GATE_CONFIG_YAML with zero errors and zero warnings', () => {
    const result = validateGateConfig(DEFAULT_GATE_CONFIG_YAML);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('rejects malformed YAML and multi-document YAML', () => {
    const syntaxRes = validateGateConfig('config:\n  bind: [unclosed');
    expect(syntaxRes.valid).toBe(false);
    expect(syntaxRes.errors[0]?.code).toBe('YAML_SYNTAX_ERROR');

    const multiDocRes = validateGateConfig('config:\n  bind: 0.0.0.0:25565\n---\nconfig:\n  bind: 0.0.0.0:25566');
    expect(multiDocRes.valid).toBe(false);
    expect(multiDocRes.errors.some((e) => e.code === 'MULTI_DOCUMENT_YAML')).toBe(true);
  });

  it('rejects unknown YAML keys with accurate line numbers', () => {
    const yaml = `
config:
  bind: 0.0.0.0:25565
  unknownKeyName: true
`.trim();
    const res = validateGateConfig(yaml);
    expect(res.valid).toBe(false);
    const err = res.errors.find((e) => e.code === 'UNKNOWN_FIELD');
    expect(err).toBeDefined();
    expect(err?.path).toBe('config.unknownKeyName');
    expect(err?.line).toBe(3);
  });

  it('detects unregistered try and forcedHosts server references', () => {
    const yaml = `
config:
  bind: 0.0.0.0:25565
  servers:
    lobby: 127.0.0.1:25566
  try:
    - lobby
    - missing_server
  forcedHosts:
    play.example.com:
      - ghost_server
`.trim();
    const res = validateGateConfig(yaml);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === 'INVALID_TRY_SERVER' && e.path === 'config.try[1]')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_FORCED_HOST_SERVER')).toBe(true);
  });

  it('emits offline mode, compression, API non-loopback, and wildcard proxy warnings', () => {
    const res = validateGateConfig({
      config: {
        bind: '0.0.0.0:25565',
        onlineMode: false,
        compression: { threshold: 0, level: 0 },
        proxyProtocolTrustedProxies: ['0.0.0.0/0', '127.0.0.0/8'],
      },
      api: {
        enabled: true,
        bind: '0.0.0.0:8080',
      },
    });
    expect(res.valid).toBe(true);
    const codes = res.warnings.map((w) => w.code);
    expect(codes).toContain('OFFLINE_MODE_WARNING');
    expect(codes).toContain('COMPRESSION_ZERO_THRESHOLD');
    expect(codes).toContain('COMPRESSION_ZERO_LEVEL');
    expect(codes).toContain('TRUSTED_PROXY_WILDCARD');
    expect(codes).toContain('API_NON_LOOPBACK_BIND');
  });

  it('validates quota bounds and trusted proxy CIDRs even when proxyProtocol is false', () => {
    const res = validateGateConfig({
      config: {
        bind: '0.0.0.0:25565',
        proxyProtocol: false,
        proxyProtocolTrustedProxies: ['not-a-cidr'],
        quota: {
          connections: { enabled: true, ops: 0, burst: 0, maxEntries: 0 },
        },
      },
    });
    expect(res.valid).toBe(false);
    const codes = res.errors.map((e) => e.code);
    expect(codes).toContain('INVALID_TRUSTED_PROXY_CIDR');
    expect(codes).toContain('INVALID_QUOTA_OPS');
    expect(codes).toContain('INVALID_QUOTA_BURST');
    expect(codes).toContain('INVALID_QUOTA_MAX_ENTRIES');
  });

  it('validates Lite mode empty routes, wildcard $N captures, deprecated realIP, and ignored Classic warnings', () => {
    const emptyRes = validateGateConfig({
      config: {
        bind: '0.0.0.0:25565',
        lite: { enabled: true, routes: [] },
      },
    });
    expect(emptyRes.valid).toBe(false);
    expect(emptyRes.errors.some((e) => e.code === 'LITE_EMPTY_ROUTES')).toBe(true);

    const captureRes = validateGateConfig({
      config: {
        bind: '0.0.0.0:25565',
        servers: { lobby: '127.0.0.1:25566' },
        try: ['lobby'],
        onlineMode: false,
        status: { motd: '§aClassic MOTD' },
        lite: {
          enabled: true,
          routes: [
            {
              host: ['*.example.com'],
              backend: ['$2.internal:25565'],
              realIP: true,
            },
          ],
        },
      },
    });
    expect(captureRes.valid).toBe(false);
    expect(captureRes.errors.some((e) => e.code === 'INVALID_LITE_CAPTURE')).toBe(true);
    expect(captureRes.warnings.some((w) => w.code === 'DEPRECATED_LITE_REAL_IP')).toBe(true);
    const ignoredPaths = captureRes.warnings
      .filter((w) => w.code === 'LITE_IGNORED_SETTING')
      .map((w) => w.path);
    expect(ignoredPaths).toContain('config.servers');
    expect(ignoredPaths).toContain('config.try');
    expect(ignoredPaths).toContain('config.onlineMode');
    expect(ignoredPaths).toContain('config.status');
  });

  it('rejects bedrock backendFloodgate with legacy or bungeeguard forwarding', () => {
    const res = validateGateConfig({
      config: {
        bind: '0.0.0.0:25565',
        forwarding: { mode: 'legacy' },
        bedrock: {
          enabled: true,
          backendFloodgate: { enabled: true },
        },
      },
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === 'BEDROCK_FLOODGATE_FORWARDING_CONFLICT')).toBe(true);
  });
});

describe('testLiteRouteMatch', () => {
  it('matches wildcards and resolves $1/$2 backend templates', () => {
    const routes = [
      {
        host: ['*.?.example.com'],
        backend: ['$1-$2.internal:25565'],
        strategy: 'round-robin' as const,
      },
      {
        host: ['play.example.com', '*.example.com'],
        backend: ['$1.servers.svc:25565'],
        strategy: 'lowest-latency' as const,
      },
    ];

    const match1 = testLiteRouteMatch(routes, 'survival.a.example.com.');
    expect(match1).toEqual({
      matched: true,
      routeIndex: 0,
      matchedPattern: '*.?.example.com',
      captures: ['survival', 'a'],
      resolvedBackends: ['survival-a.internal:25565'],
      strategy: 'round-robin',
    });

    const match2 = testLiteRouteMatch(routes, 'skyblock.example.com');
    expect(match2.matched).toBe(true);
    expect(match2.routeIndex).toBe(1);
    expect(match2.captures).toEqual(['skyblock']);
    expect(match2.resolvedBackends).toEqual(['skyblock.servers.svc:25565']);

    const noMatch = testLiteRouteMatch(routes, 'other.org');
    expect(noMatch.matched).toBe(false);
    expect(noMatch.routeIndex).toBe(-1);
  });
});
