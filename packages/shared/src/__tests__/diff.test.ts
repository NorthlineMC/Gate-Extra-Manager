import { describe, expect, it } from 'vitest';
import { classifyConfigDiff, validateGateConfig } from '../index.js';
import type { GateConfig } from '../index.js';

const baseClassic: GateConfig = {
  config: {
    bind: '0.0.0.0:25565',
    onlineMode: true,
    servers: {
      lobby: '127.0.0.1:25566',
      survival: '127.0.0.1:25567',
    },
    try: ['lobby'],
    status: {
      motd: '§bGate Proxy',
      showMaxPlayers: 1000,
    },
    lite: {
      enabled: false,
      routes: [
        {
          host: ['play.example.com'],
          backend: ['127.0.0.1:25566'],
          strategy: 'sequential',
        },
      ],
    },
  },
  api: { enabled: true, bind: 'localhost:8080' },
};

const baseLite: GateConfig = {
  ...baseClassic,
  config: {
    ...baseClassic.config,
    lite: {
      enabled: true,
      routes: [
        {
          host: ['play.example.com'],
          backend: ['127.0.0.1:25566'],
          strategy: 'sequential',
        },
      ],
    },
  },
};

describe('classifyConfigDiff', () => {
  it('reports no restart required when configs are identical', () => {
    const diff = classifyConfigDiff(baseClassic, structuredClone(baseClassic));
    expect(diff.changed).toBe(false);
    expect(diff.hotReloadable).toBe(true);
    expect(diff.restartRequired).toBe(false);
    expect(diff.changedPaths).toEqual([]);
  });

  it('marks config.lite.routes edits in Lite mode as zero-downtime hotReloadable', () => {
    const nextLite = structuredClone(baseLite);
    nextLite.config!.lite!.routes!.push({
      host: ['*.example.com'],
      backend: ['$1.internal:25565'],
      strategy: 'lowest-latency',
    });

    const diff = classifyConfigDiff(baseLite, nextLite);
    expect(diff.changed).toBe(true);
    expect(diff.hotReloadable).toBe(true);
    expect(diff.restartRequired).toBe(false);
    expect(diff.canSyncServersViaRpc).toBe(false);
    expect(diff.changedPaths).toEqual(['config.lite.routes']);
  });

  it('marks Classic config.servers-only edits as live RPC syncable without restart', () => {
    const nextClassic = structuredClone(baseClassic);
    nextClassic.config!.servers!.creative = '127.0.0.1:25568';

    const diff = classifyConfigDiff(baseClassic, nextClassic);
    expect(diff.changed).toBe(true);
    expect(diff.hotReloadable).toBe(true);
    expect(diff.canSyncServersViaRpc).toBe(true);
    expect(diff.restartRequired).toBe(false);
    expect(diff.changedPaths).toEqual(['config.servers.creative']);
  });

  it('requires restart when toggling Classic <-> Lite mode', () => {
    const diff = classifyConfigDiff(baseClassic, baseLite);
    expect(diff.changed).toBe(true);
    expect(diff.hotReloadable).toBe(false);
    expect(diff.restartRequired).toBe(true);
    expect(diff.changedPaths).toContain('config.lite.enabled');
  });

  it('requires restart when changing bind, MOTD, forwarding, or mixing lite.routes with other fields', () => {
    const changedBind = structuredClone(baseLite);
    changedBind.config!.bind = '0.0.0.0:25577';
    changedBind.config!.lite!.routes![0].strategy = 'random';

    const diff = classifyConfigDiff(baseLite, changedBind);
    expect(diff.hotReloadable).toBe(false);
    expect(diff.restartRequired).toBe(true);
    expect(diff.changedPaths).toContain('config.bind');
    expect(diff.changedPaths).toContain('config.lite.routes');

    const changedMotd = structuredClone(baseClassic);
    changedMotd.config!.status!.motd = '§aUpdated MOTD';
    const motdDiff = classifyConfigDiff(baseClassic, changedMotd);
    expect(motdDiff.hotReloadable).toBe(false);
    expect(motdDiff.restartRequired).toBe(true);
    expect(motdDiff.changedPaths).toEqual(['config.status.motd']);
  });

  it('propagates hotReloadable and restartRequired through validateGateConfig', () => {
    const nextLite = structuredClone(baseLite);
    nextLite.config!.lite!.routes![0].cachePingTTL = '30s';

    const val = validateGateConfig(nextLite as Record<string, unknown>, baseLite);
    expect(val.valid).toBe(true);
    expect(val.hotReloadable).toBe(true);
    expect(val.restartRequired).toBe(false);

    const nextClassic = structuredClone(baseClassic);
    nextClassic.config!.onlineMode = false;
    const valRestart = validateGateConfig(nextClassic as Record<string, unknown>, baseClassic);
    expect(valRestart.valid).toBe(true);
    expect(valRestart.hotReloadable).toBe(false);
    expect(valRestart.restartRequired).toBe(true);
    expect(valRestart.restartReason).toContain('config.onlineMode');
  });
});
