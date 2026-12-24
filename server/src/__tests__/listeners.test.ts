import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  ERROR_CODES,
  type GateConfig,
  type ProxyLine,
} from '@gate-manager/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore } from '../services/config-store.js';
import {
  buildGateExtraListenersConfig,
  buildLiteRoutesForGroup,
  diffListenerPlans,
  groupEnabledLinesByListen,
  sortLinesForRouting,
} from '../services/listener-manager.js';
import {
  buildPortInventory,
  probePortOccupancy,
  validateLinesWithOsProbe,
} from '../services/port-checker.js';
import { createInitializedApp, type InitializedTestApp } from './helpers.js';

function makeLine(overrides: Partial<ProxyLine> & Pick<ProxyLine, 'id' | 'name'>): ProxyLine {
  return {
    enabled: true,
    mode: 'multi_port',
    listenHost: '127.0.0.1',
    listenPort: 25570,
    hosts: ['*'],
    targetHost: '127.0.0.1',
    targetPort: 25580,
    cachePingTTL: '5s',
    proxyProtocol: false,
    tcpShieldRealIP: false,
    modifyVirtualHost: false,
    ...overrides,
  };
}

describe('Listener Engine Diffing & Routing Helpers', () => {
  it('classifies new, changed, stopped, and unaffected listeners accurately', () => {
    const lineA = makeLine({ id: 'a', name: 'Line A', listenPort: 25571, targetPort: 25581 });
    const lineB = makeLine({ id: 'b', name: 'Line B', listenPort: 25572, targetPort: 25582 });

    // Initial start
    const plan1 = diffListenerPlans([], [lineA, lineB]);
    expect(plan1.toStart.map((g) => g.listenKey)).toEqual(['127.0.0.1:25571', '127.0.0.1:25572']);
    expect(plan1.toReload).toEqual([]);
    expect(plan1.toStop).toEqual([]);
    expect(plan1.unaffectedListeners).toEqual([]);

    // Modify only Line A -> A reloads, B is untouched
    const lineAUpdated = { ...lineA, targetPort: 25591 };
    const plan2 = diffListenerPlans([lineA, lineB], [lineAUpdated, lineB]);
    expect(plan2.toStart).toEqual([]);
    expect(plan2.toReload.map((g) => g.listenKey)).toEqual(['127.0.0.1:25571']);
    expect(plan2.toStop).toEqual([]);
    expect(plan2.affectedListeners).toEqual(['127.0.0.1:25571']);
    expect(plan2.unaffectedListeners).toEqual(['127.0.0.1:25572']);

    // Disable Line B -> B stops, A is untouched
    const lineBDisabled = { ...lineB, enabled: false };
    const plan3 = diffListenerPlans([lineAUpdated, lineB], [lineAUpdated, lineBDisabled]);
    expect(plan3.toStart).toEqual([]);
    expect(plan3.toReload).toEqual([]);
    expect(plan3.toStop).toEqual(['127.0.0.1:25572']);
    expect(plan3.affectedListeners).toEqual(['127.0.0.1:25572']);
    expect(plan3.unaffectedListeners).toEqual(['127.0.0.1:25571']);
  });

  it('hot-reloads shared multi_domain port in place when one domain is added or disabled', () => {
    const dom1 = makeLine({
      id: 'dom1',
      name: 'Alpha Domain',
      mode: 'multi_domain',
      listenPort: 25575,
      hosts: ['alpha.example.com'],
      targetPort: 25581,
    });
    const dom2 = makeLine({
      id: 'dom2',
      name: 'Beta Domain',
      mode: 'multi_domain',
      listenPort: 25575,
      hosts: ['beta.example.com'],
      targetPort: 25582,
    });
    const separatePort = makeLine({
      id: 'other',
      name: 'Other Port',
      mode: 'multi_port',
      listenPort: 25576,
      targetPort: 25583,
    });

    // Adding dom2 to port 25575 reloads 25575 without touching 25576
    const addPlan = diffListenerPlans([dom1, separatePort], [dom1, dom2, separatePort]);
    expect(addPlan.toStart).toEqual([]);
    expect(addPlan.toReload.map((g) => g.listenKey)).toEqual(['127.0.0.1:25575']);
    expect(addPlan.toStop).toEqual([]);
    expect(addPlan.unaffectedListeners).toEqual(['127.0.0.1:25576']);

    // Disabling dom1 keeps 25575 running (reload with only dom2), never stops it
    const disablePlan = diffListenerPlans(
      [dom1, dom2, separatePort],
      [{ ...dom1, enabled: false }, dom2, separatePort],
    );
    expect(disablePlan.toStop).toEqual([]);
    expect(disablePlan.toReload.map((g) => g.listenKey)).toEqual(['127.0.0.1:25575']);
    expect(disablePlan.unaffectedListeners).toEqual(['127.0.0.1:25576']);
  });

  it('orders routes by host specificity (exact > partial wildcard > catch-all *) and builds Gate configs', () => {
    const catchAll = makeLine({ id: 'z', name: 'CatchAll', mode: 'multi_domain', hosts: ['*'] });
    const broadWild = makeLine({
      id: 'w1',
      name: 'Broad',
      mode: 'multi_domain',
      hosts: ['*.example.com'],
    });
    const specificWild = makeLine({
      id: 'w2',
      name: 'SpecificWild',
      mode: 'multi_domain',
      hosts: ['*.build.example.com'],
    });
    const exact = makeLine({
      id: 'e1',
      name: 'Exact',
      mode: 'multi_domain',
      hosts: ['play.example.com'],
    });

    const sorted = sortLinesForRouting([catchAll, broadWild, specificWild, exact]);
    expect(sorted.map((l) => l.id)).toEqual(['e1', 'w2', 'w1', 'z']);

    const groups = groupEnabledLinesByListen([catchAll, exact]);
    const grp = groups.get('127.0.0.1:25570');
    expect(grp).toBeDefined();
    const liteRoutes = buildLiteRoutesForGroup(grp!);
    expect(liteRoutes[0].host).toEqual(['play.example.com']);
    expect(liteRoutes[1].host).toEqual(['*']);

    const extraCfg = buildGateExtraListenersConfig([catchAll, exact]);
    expect(extraCfg[0].id).toBe('e1');
    expect(extraCfg[0].listen).toBe('127.0.0.1:25570');
    expect(extraCfg[0].backend).toEqual(['127.0.0.1:25580']);
  });
});

describe('Port Checker & Real OS Occupancy Probing', () => {
  let occupiedServer: net.Server | null = null;

  afterEach(async () => {
    if (occupiedServer) {
      const s = occupiedServer;
      occupiedServer = null;
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  it('detects real OS port occupancy and excludes ports held by our own active listeners', async () => {
    occupiedServer = net.createServer();
    await new Promise<void>((resolve) => occupiedServer!.listen(0, '127.0.0.1', () => resolve()));
    const occupiedPort = (occupiedServer.address() as net.AddressInfo).port;

    const busyProbe = await probePortOccupancy('127.0.0.1', occupiedPort);
    expect(busyProbe.inUse).toBe(true);

    // Wildcard probe (0.0.0.0) also catches active listeners via TCP connect fallback
    const wildcardBusyProbe = await probePortOccupancy('0.0.0.0', occupiedPort);
    expect(wildcardBusyProbe.inUse).toBe(true);

    // buildPortInventory marks live target_server rows as inUse: true
    const liveInventory = await buildPortInventory({
      config: {
        config: { bind: '0.0.0.0:25565', servers: { liveClassic: `127.0.0.1:${occupiedPort}` } },
        api: { enabled: true, bind: '127.0.0.1:9090' },
        healthService: { enabled: false, bind: '127.0.0.1:9091' },
      },
      lines: [
        makeLine({
          id: 'live-target-line',
          name: 'Live Target',
          listenPort: 25573,
          targetHost: '127.0.0.1',
          targetPort: occupiedPort,
        }),
      ],
      webPanelPort: 3001,
      probeOs: true,
    });
    const lineTargetEntry = liveInventory.find(
      (p) => p.role === 'target_server' && p.lineId === 'live-target-line',
    );
    const classicTargetEntry = liveInventory.find(
      (p) => p.role === 'target_server' && p.owner === 'Classic server: liveClassic',
    );
    expect(lineTargetEntry?.inUse).toBe(true);
    expect(classicTargetEntry?.inUse).toBe(true);

    const baseCfg: GateConfig = {
      config: { bind: '0.0.0.0:25565' },
      api: { enabled: true, bind: '127.0.0.1:9090' },
      healthService: { enabled: false, bind: '127.0.0.1:9091' },
    };

    const candidate = makeLine({
      id: 'line1',
      name: 'Occupied Test',
      listenHost: '127.0.0.1',
      listenPort: occupiedPort,
      targetHost: '127.0.0.1',
      targetPort: occupiedPort + 1 > 65535 ? occupiedPort - 1 : occupiedPort + 1,
    });

    // External OS process holds occupiedPort -> PORT_IN_USE
    const resBusy = await validateLinesWithOsProbe({
      candidateLines: [candidate],
      existingLines: [],
      config: baseCfg,
      ownActiveListens: new Set(),
      webPanelPort: 3001,
    });
    expect(resBusy.valid).toBe(false);
    expect(resBusy.issues.some((i) => i.code === ERROR_CODES.PORT_IN_USE)).toBe(true);

    // Same port held by OUR own running listener -> excluded from OS occupancy error!
    const resOwned = await validateLinesWithOsProbe({
      candidateLines: [candidate],
      existingLines: [candidate],
      config: baseCfg,
      ownActiveListens: new Set([`127.0.0.1:${occupiedPort}`]),
      webPanelPort: 3001,
    });
    expect(resOwned.valid).toBe(true);
    expect(resOwned.issues.filter((i) => i.severity === 'error')).toEqual([]);

    // Close socket -> free again
    await new Promise<void>((resolve) => occupiedServer!.close(() => resolve()));
    occupiedServer = null;
    const freeProbe = await probePortOccupancy('127.0.0.1', occupiedPort);
    expect(freeProbe.inUse).toBe(false);
  });

  it('flags collisions against all reserved roles and returns 4-role portInventory', async () => {
    const baseCfg: GateConfig = {
      config: { bind: '0.0.0.0:25565', servers: { lobby: '127.0.0.1:25566' } },
      api: { enabled: true, bind: '127.0.0.1:9090' },
      healthService: { enabled: false, bind: '127.0.0.1:9091' },
    };

    for (const [label, port, expectedRole] of [
      ['web_panel', 3001, 'web_panel'],
      ['gate_api', 9090, 'gate_api'],
      ['health', 9091, 'gate_api'],
      ['main_mc', 25565, 'mc_proxy'],
    ] as const) {
      const res = await validateLinesWithOsProbe({
        candidateLines: [
          makeLine({
            id: `clash-${label}`,
            name: `Clash ${label}`,
            listenHost: '127.0.0.1',
            listenPort: port,
            targetHost: '127.0.0.1',
            targetPort: 25599,
          }),
        ],
        existingLines: [],
        config: baseCfg,
        ownActiveListens: new Set(),
        webPanelPort: 3001,
        probeOccupancyFn: async () => ({ inUse: false }),
      });
      expect(res.valid).toBe(false);
      expect(
        res.issues.some(
          (i) => i.code === ERROR_CODES.PORT_CONFLICT && i.role === expectedRole,
        ),
      ).toBe(true);
    }

    const inventory = await buildPortInventory({
      config: baseCfg,
      lines: [makeLine({ id: 'l1', name: 'Survival', listenPort: 25570, targetPort: 25580 })],
      webPanelPort: 3001,
      probeOs: false,
    });
    const roles = new Set(inventory.map((p) => p.role));
    expect(roles.has('web_panel')).toBe(true);
    expect(roles.has('gate_api')).toBe(true);
    expect(roles.has('mc_proxy')).toBe(true);
    expect(roles.has('target_server')).toBe(true);
  });
});

describe('ConfigStore Legacy Gate API Port Migration', () => {
  let tmpDir: string;

  afterEach(async () => {
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('migrates localhost:8080 and healthService 9090 -> 127.0.0.1:9090 and 127.0.0.1:9091 preserving comments', async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gate-manager-migrate-'));
    const legacyYaml = `# Keep this comment
config:
  bind: 0.0.0.0:25565
  servers:
    lobby: 127.0.0.1:25566
  try:
    - lobby
api:
  enabled: true
  bind: localhost:8080
healthService:
  enabled: false
  bind: 0.0.0.0:9090
`;
    await fs.writeFile(path.join(tmpDir, 'config.yml'), legacyYaml, 'utf8');

    const store = new ConfigStore(tmpDir);
    await store.init();
    const raw = await store.readRaw();

    expect(raw.yaml).toContain('# Keep this comment');
    expect(raw.parsed.api?.bind).toBe('127.0.0.1:9090');
    expect(raw.parsed.healthService?.bind).toBe('127.0.0.1:9091');
  });
});

describe('Listeners REST API & Persistence (Authenticated)', () => {
  let ctx: InitializedTestApp;

  beforeEach(async () => {
    ctx = await createInitializedApp({ tmpPrefix: 'gate-manager-listeners-api-' });
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it('serves GET /api/v1/listeners, GET /api/v1/ports, POST /api/v1/listeners/validate, and full CRUD lifecycle', async () => {
    const initial = await ctx.injectAuth('/api/v1/listeners');
    expect(initial.statusCode).toBe(200);
    const initData = initial.json().data;
    expect(initData.engine).toBe('multi_instance');
    expect(initData.hotReloadSupported).toBe(true);
    expect(initData.lines).toEqual([]);
    expect(Array.isArray(initData.portInventory)).toBe(true);

    const portsRes = await ctx.injectAuth('/api/v1/ports');
    expect(portsRes.statusCode).toBe(200);
    const portsData = portsRes.json().data;
    expect(Array.isArray(portsData.ports)).toBe(true);
    expect(portsData.ports.some((p: { role: string }) => p.role === 'web_panel')).toBe(true);
    expect(portsData.ports.some((p: { role: string }) => p.role === 'gate_api')).toBe(true);
    expect(portsData.ports.some((p: { role: string }) => p.role === 'mc_proxy')).toBe(true);

    // Pre-save validation catches reserved Gate API port 9090
    const valConflict = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/listeners/validate',
      payload: {
        name: 'Bad Port',
        enabled: true,
        mode: 'multi_port',
        listenHost: '127.0.0.1',
        listenPort: 9090,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25580,
      },
    });
    expect(valConflict.statusCode).toBe(200);
    expect(valConflict.json().data.valid).toBe(false);
    expect(
      valConflict.json().data.issues.some((i: { code: string }) => i.code === ERROR_CODES.PORT_CONFLICT),
    ).toBe(true);

    // Create a disabled line (works even without Gate binary installed)
    const createRes = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/listeners',
      payload: {
        name: 'Survival Line',
        enabled: false,
        mode: 'multi_port',
        listenHost: '127.0.0.1',
        listenPort: 25571,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25581,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json().data;
    expect(created.line.name).toBe('Survival Line');
    expect(created.line.runtimeStatus).toBe('disabled');
    const lineId = created.line.id as string;

    // Verify persisted in data/listeners.json
    const persistedRaw = await fs.readFile(path.join(ctx.dataDir, 'listeners.json'), 'utf8');
    expect(persistedRaw).toContain('Survival Line');

    // Update line
    const updateRes = await ctx.injectAuth({
      method: 'PUT',
      url: `/api/v1/listeners/${encodeURIComponent(lineId)}`,
      payload: {
        name: 'Survival Line v2',
        enabled: false,
        mode: 'multi_port',
        listenHost: '127.0.0.1',
        listenPort: 25571,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25582,
      },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json().data.line.name).toBe('Survival Line v2');

    // Reject saving a line colliding with 9090 -> 422 PORT_CONFLICT
    const badSave = await ctx.injectAuth({
      method: 'POST',
      url: '/api/v1/listeners',
      payload: {
        name: 'Conflict Line',
        enabled: true,
        mode: 'multi_port',
        listenHost: '127.0.0.1',
        listenPort: 9090,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25585,
      },
    });
    expect(badSave.statusCode).toBe(422);
    expect(badSave.json().error.code).toBe(ERROR_CODES.PORT_CONFLICT);

    // Delete line
    const delRes = await ctx.injectAuth({
      method: 'DELETE',
      url: `/api/v1/listeners/${encodeURIComponent(lineId)}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().data.lines).toEqual([]);
  });
});
