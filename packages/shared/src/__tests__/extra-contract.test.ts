import { describe, expect, it } from 'vitest';
import {
  classifyConfigDiff,
  drainUpdateRequestSchema,
  nodeConfigInputSchema,
  routeBenchmarkRequestSchema,
  validateGateConfig,
} from '../index.js';
import type { GateConfig } from '../index.js';

describe('Gate Extra unified contract (routing, HA, security, insights, multi-node)', () => {
  it('accepts full extended extra.* config and marks extra.* edits as hotReloadable', () => {
    const base: GateConfig = {
      config: { bind: '0.0.0.0:25565' },
      api: { enabled: true, bind: '127.0.0.1:9090' },
      extra: {
        listeners: [
          {
            id: 'main',
            name: 'Main Line',
            enabled: true,
            listen: '0.0.0.0:25565',
            hosts: ['*'],
            backend: ['127.0.0.1:25566'],
          },
        ],
      },
    };

    const next: GateConfig = {
      ...base,
      extra: {
        drainTimeout: '30s',
        outbounds: [
          { name: 'cn-direct', type: 'direct', bindAddress: '10.0.0.2', ipFamily: 'ipv4' },
          { name: 'hk-socks', type: 'socks5', address: '127.0.0.1:1080', priority: 10 },
          { name: 'us-http', type: 'http_connect', address: '127.0.0.1:8080', priority: 20 },
        ],
        healthCheck: {
          enabled: true,
          mode: 'slp',
          interval: '10s',
          timeout: '3s',
          unhealthyThreshold: 3,
          healthyThreshold: 2,
        },
        maintenance: {
          enabled: false,
          motd: '§eUnder Maintenance',
          versionName: 'Maintenance',
        },
        security: {
          allowList: ['10.0.0.0/8'],
          denyList: ['203.0.113.0/24'],
          maxConnectionsPerIP: 20,
          newConnRateLimit: { enabled: true, ratePerSec: 15, burst: 30 },
          slpRateLimit: { enabled: true, ratePerSec: 10, burst: 20 },
          handshakeTimeout: '5s',
          anomalyDetection: { enabled: true, burstThresholdPerSec: 50, handshakeFailThreshold: 20, autoBanDuration: '5m' },
          loopProtection: { enabled: true, maxHops: 2 },
        },
        apiAuth: {
          enabled: true,
          token: 'super-secret-token-1234',
          allowLoopbackWithoutAuth: true,
        },
        listeners: [
          {
            id: 'main',
            name: 'Main Line',
            enabled: true,
            listen: '0.0.0.0:25565',
            hosts: ['play.example.com'],
            backend: ['127.0.0.1:25566', '127.0.0.1:25567'],
            backupBackends: ['127.0.0.1:25568'],
            weights: [70, 30],
            strategy: 'weighted',
            proxyProtocolMode: 'send',
            hypixelOptimization: false,
            preserveHandshakeSuffix: true,
            outbounds: ['cn-direct', 'hk-socks'],
            outboundStrategy: 'auto',
            resolveSRV: true,
            dnsTTL: '60s',
            statusOverride: {
              enabled: true,
              motd: '§bGate Extra',
              versionName: '1.21.4',
            },
          },
        ],
      },
    };

    const res = validateGateConfig(next as Record<string, unknown>, base);
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.hotReloadable).toBe(true);
    expect(res.restartRequired).toBe(false);

    const diff = classifyConfigDiff(base, next);
    expect(diff.hotReloadable).toBe(true);
    expect(diff.restartRequired).toBe(false);
  });

  it('rejects invalid outbound references, invalid CIDRs, mismatched weights, and short apiAuth tokens', () => {
    const bad: GateConfig = {
      config: { bind: '0.0.0.0:25565' },
      extra: {
        outbounds: [{ name: 'bad-socks', type: 'socks5' }],
        security: { denyList: ['not-a-cidr'] },
        apiAuth: { enabled: true, token: 'short' },
        listeners: [
          {
            id: 'l1',
            enabled: true,
            listen: '0.0.0.0:25565',
            backend: ['127.0.0.1:25566'],
            weights: [10, 20],
            outbound: 'missing-outbound',
          },
        ],
      },
    };

    const res = validateGateConfig(bad as Record<string, unknown>);
    expect(res.valid).toBe(false);
    const codes = res.errors.map((e) => e.code);
    expect(codes).toContain('INVALID_EXTRA_OUTBOUND_ADDRESS');
    expect(codes).toContain('INVALID_SECURITY_CIDR');
    expect(codes).toContain('INVALID_EXTRA_API_AUTH_TOKEN');
    expect(codes).toContain('INVALID_EXTRA_LISTENER_WEIGHTS');
    expect(codes).toContain('UNKNOWN_EXTRA_OUTBOUND');
  });

  it('validates benchmark, drain, and node REST request schemas', () => {
    expect(routeBenchmarkRequestSchema.safeParse({ target: 'mc.hypixel.net:25565', samples: 3 }).success).toBe(true);
    expect(drainUpdateRequestSchema.safeParse({ draining: true, timeoutSeconds: 60 }).success).toBe(true);
    expect(
      nodeConfigInputSchema.safeParse({
        name: 'Tokyo Edge',
        kind: 'remote',
        apiUrl: 'http://198.51.100.10:9090',
        authToken: 'secret-token',
        tags: ['asia', 'edge'],
      }).success,
    ).toBe(true);
  });
});
