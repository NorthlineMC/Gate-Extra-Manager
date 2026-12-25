import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_GATE_API_BIND,
  DEFAULT_GATE_BIND,
  DEFAULT_HEALTH_SERVICE_BIND,
  DEFAULT_MANAGER_PORT,
  isLoopbackHost,
  parseHostPort,
  type BinaryInfo,
  type EnvironmentCheckItem,
  type GateConfig,
  type PortSummaryItem,
} from '@gate-manager/shared';
import {
  detectGateBinary,
  detectGateExtraBinary,
  mapNodeArchToGoArch,
  mapNodePlatformToGoOs,
} from './binary-manager.js';
import type { ConfigStore } from './config-store.js';

const execFileAsync = promisify(execFile);

export function isLegacyGateApiBind(bind: string | undefined): boolean {
  if (!bind) return true;
  const trimmed = bind.trim().toLowerCase();
  return (
    trimmed === '' ||
    trimmed === 'localhost:8080' ||
    trimmed === '127.0.0.1:8080' ||
    trimmed === ':8080'
  );
}

export interface EnvPortProbeResult {
  inUse: boolean;
  permissionDenied: boolean;
}

/**
 * Probes whether a TCP port is currently bound or inaccessible (EACCES) on the local machine.
 */
export async function probePortStatus(host: string, port: number): Promise<EnvPortProbeResult> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { inUse: false, permissionDenied: false };
  }

  const cleanHost = host.trim().replace(/^\[|\]$/g, '');
  const listenHost =
    !cleanHost || cleanHost === '*' || cleanHost === '0.0.0.0'
      ? '0.0.0.0'
      : cleanHost.toLowerCase() === 'localhost'
        ? '127.0.0.1'
        : cleanHost;

  return new Promise<EnvPortProbeResult>((resolve) => {
    const server = net.createServer();
    let settled = false;

    const finish = (result: EnvPortProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.removeAllListeners();
      try {
        server.close();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const timer = setTimeout(() => finish({ inUse: false, permissionDenied: false }), 1500);

    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EACCES') {
        finish({ inUse: false, permissionDenied: true });
      } else if (err.code === 'EADDRINUSE') {
        finish({ inUse: true, permissionDenied: false });
      } else {
        finish({ inUse: false, permissionDenied: false });
      }
    });

    server.once('listening', () => {
      server.close(() => finish({ inUse: false, permissionDenied: false }));
    });

    try {
      server.listen({ port, host: listenHost, exclusive: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      finish({ inUse: code === 'EADDRINUSE', permissionDenied: code === 'EACCES' });
    }
  });
}

/**
 * Probes whether a TCP port is currently bound on the local machine.
 * Returns `true` if the port is in use or permission-denied, `false` if available (or non-local).
 */
export async function probePortInUse(host: string, port: number): Promise<boolean> {
  const res = await probePortStatus(host, port);
  return res.inUse || res.permissionDenied;
}

async function checkDataDirWritable(dataDir: string): Promise<{ ok: boolean; detail: string }> {
  const normalized = dataDir.replace(/\\/g, '/');
  const probeFile = path.join(dataDir, `.write-probe-${process.pid}-${Date.now()}`);
  try {
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(probeFile, 'ok', 'utf8');
    await fs.unlink(probeFile);
    return { ok: true, detail: `${normalized} (writable)` };
  } catch (err) {
    return {
      ok: false,
      detail: `${normalized} (${err instanceof Error ? err.message : String(err)})`,
    };
  }
}

async function checkGoToolchain(
  dataDir: string,
): Promise<{ found: boolean; version: string | null; path: string | null }> {
  const goExe = process.platform === 'win32' ? 'go.exe' : 'go';
  const localGo = path.join(dataDir, 'tools', 'go', 'bin', goExe);
  const candidates: string[] = ['go'];

  const extraPaths =
    process.platform === 'win32'
      ? [localGo, 'C:\\Program Files\\Go\\bin\\go.exe']
      : [localGo, '/usr/local/go/bin/go', '/usr/bin/go', '/usr/local/bin/go', '/opt/go/bin/go'];

  for (const p of extraPaths) {
    try {
      const stat = await fs.stat(p);
      if (stat.isFile()) {
        candidates.push(p);
      }
    } catch {
      // candidate not present
    }
  }

  for (const candidate of candidates) {
    try {
      const { stdout } = await execFileAsync(candidate, ['version'], {
        timeout: 2000,
        windowsHide: true,
      });
      const text = stdout.trim();
      if (text) {
        return {
          found: true,
          version: text,
          path: candidate === 'go' ? 'PATH' : candidate.replace(/\\/g, '/'),
        };
      }
    } catch {
      // try next candidate
    }
  }

  return { found: false, version: null, path: null };
}

function extractTargetServerBinds(parsed: GateConfig): Array<{ owner: string; bind: string }> {
  const results: Array<{ owner: string; bind: string }> = [];
  const seen = new Set<string>();

  const servers = parsed.config?.servers ?? {};
  for (const [name, addr] of Object.entries(servers)) {
    if (typeof addr === 'string' && addr.trim()) {
      const key = `${name}:${addr.trim()}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push({ owner: name, bind: addr.trim() });
      }
    }
  }

  if (results.length === 0) {
    const routes = parsed.config?.lite?.routes ?? [];
    routes.forEach((route, idx) => {
      const backends = Array.isArray(route.backend)
        ? route.backend
        : typeof route.backend === 'string'
          ? [route.backend]
          : [];
      for (const addr of backends) {
        if (typeof addr === 'string' && addr.trim() && !addr.includes('$')) {
          const key = `route-${idx}:${addr.trim()}`;
          if (!seen.has(key)) {
            seen.add(key);
            results.push({ owner: `lite-route-${idx + 1}`, bind: addr.trim() });
          }
        }
      }
    });
  }

  return results;
}

export interface EnvironmentReportOptions {
  configStore: ConfigStore;
  initialized: boolean;
  webPanelPort?: number;
  webPanelHost?: string;
  isWebPanelListening?: boolean;
}

export interface EnvironmentReport {
  gateBinary: BinaryInfo;
  gateExtraBinary: BinaryInfo;
  gateBinaryFound: boolean;
  gateBinaryPath: string | null;
  gateBinaryVersion: string | null;
  gateExtraAvailable: boolean;
  gateApiBind: string;
  webPanelPort: number;
  dataDir: string;
  checks: EnvironmentCheckItem[];
  ports: PortSummaryItem[];
}

export async function collectEnvironmentReport(
  options: EnvironmentReportOptions,
): Promise<EnvironmentReport> {
  const { configStore, initialized } = options;
  const webPanelPort = options.webPanelPort ?? Number(process.env.PORT || DEFAULT_MANAGER_PORT);
  const webPanelHost = options.webPanelHost ?? (process.env.HOST || '0.0.0.0');
  const storedSettings = configStore.getStoredManagerSettings();
  const rawConfig = await configStore.readRaw();
  const parsed = rawConfig.parsed;

  const configuredApiBind = parsed.api?.bind?.trim();
  const gateApiBind =
    !initialized && isLegacyGateApiBind(configuredApiBind)
      ? DEFAULT_GATE_API_BIND
      : configuredApiBind || DEFAULT_GATE_API_BIND;

  const configuredHealthBind = parsed.healthService?.bind?.trim();
  const healthBind =
    !initialized && (!configuredHealthBind || configuredHealthBind.endsWith(':9090'))
      ? DEFAULT_HEALTH_SERVICE_BIND
      : configuredHealthBind || DEFAULT_HEALTH_SERVICE_BIND;

  const mcBind = parsed.config?.bind?.trim() || DEFAULT_GATE_BIND;

  const [dataDirCheck, gateBinary, gateExtraBinary, goToolchain] = await Promise.all([
    checkDataDirWritable(configStore.dataDir),
    detectGateBinary({
      customPath: storedSettings.gateBinaryPath || undefined,
      binDir: configStore.binDir,
      workingDir: storedSettings.workingDir,
    }),
    detectGateExtraBinary(configStore.binDir),
    checkGoToolchain(configStore.dataDir),
  ]);

  const parsedWeb = { host: webPanelHost, port: webPanelPort };
  const parsedGateApi = parseHostPort(gateApiBind) ?? { host: '127.0.0.1', port: 9090 };
  const parsedHealth = parseHostPort(healthBind) ?? { host: '127.0.0.1', port: 9091 };
  const parsedMc = parseHostPort(mcBind) ?? { host: '0.0.0.0', port: 25565 };
  const targetEntries = extractTargetServerBinds(parsed);

  const [webProbe, gateApiProbe, healthProbe, mcProbe, targetProbes] = await Promise.all([
    options.isWebPanelListening
      ? Promise.resolve({ inUse: true, permissionDenied: false })
      : probePortStatus(parsedWeb.host, parsedWeb.port),
    probePortStatus(parsedGateApi.host, parsedGateApi.port),
    probePortStatus(parsedHealth.host, parsedHealth.port),
    probePortStatus(parsedMc.host, parsedMc.port),
    Promise.all(
      targetEntries.map(async (entry) => {
        const parsedTarget = parseHostPort(entry.bind);
        if (!parsedTarget) return null;
        const inUse = isLoopbackHost(parsedTarget.host)
          ? await probePortInUse(parsedTarget.host, parsedTarget.port)
          : false;
        const item: PortSummaryItem = {
          role: 'target_server',
          bind: entry.bind,
          host: parsedTarget.host,
          port: parsedTarget.port,
          inUse,
          owner: entry.owner,
          publicExposed: !isLoopbackHost(parsedTarget.host),
        };
        return item;
      }),
    ),
  ]);

  const webInUseProbe = webProbe.inUse || webProbe.permissionDenied;
  const gateApiInUse = gateApiProbe.inUse || gateApiProbe.permissionDenied;
  const healthInUse = healthProbe.inUse || healthProbe.permissionDenied;
  const mcInUse = mcProbe.inUse || mcProbe.permissionDenied;

  const nodeMajor = Number(process.versions.node.split('.')[0] ?? 0);
  const nodeOk = Number.isFinite(nodeMajor) && nodeMajor >= 20;
  const goOs = mapNodePlatformToGoOs();
  const goArch = mapNodeArchToGoArch();

  const effectiveBinaryFound = gateBinary.found || gateExtraBinary.found;
  const effectiveBinaryPath = gateBinary.found ? gateBinary.path : gateExtraBinary.path;
  const effectiveBinaryVersion = gateBinary.found ? gateBinary.version : gateExtraBinary.version;

  const checks: EnvironmentCheckItem[] = [
    {
      id: 'node_version',
      label: 'Node.js Runtime',
      ok: nodeOk,
      detail: nodeOk
        ? `${process.version} (>= v20 required)`
        : `${process.version} (Node.js >= 20 required)`,
      severity: nodeOk ? 'info' : 'error',
    },
    {
      id: 'os_arch',
      label: 'OS / Architecture',
      ok: true,
      detail: `${process.platform}/${process.arch} (${goOs}/${goArch})`,
      severity: 'info',
    },
    {
      id: 'data_dir_writable',
      label: 'Data Directory',
      ok: dataDirCheck.ok,
      detail: dataDirCheck.detail,
      severity: dataDirCheck.ok ? 'info' : 'error',
    },
    {
      id: 'gate_binary',
      label: 'Gate Binary (data/bin)',
      ok: gateBinary.found,
      detail: gateBinary.found
        ? `${gateBinary.version ?? 'unknown'} (${gateBinary.path})`
        : gateBinary.error,
      severity: gateBinary.found ? 'info' : 'warn',
    },
    {
      id: 'gate_extra_binary',
      label: 'Gate Extra Binary (data/bin)',
      ok: gateExtraBinary.found,
      detail: gateExtraBinary.found
        ? `${gateExtraBinary.version ?? 'unknown'} (${gateExtraBinary.path})`
        : 'Not found (optional; stock Gate multi-instance fallback available)',
      severity: 'info',
    },
    {
      id: 'go_toolchain',
      label: 'Go Toolchain (Optional)',
      ok: goToolchain.found,
      detail: goToolchain.found
        ? `${goToolchain.version} (${goToolchain.path})`
        : 'Not installed (optional)',
      severity: 'info',
    },
    {
      id: 'port_web_panel',
      label: `Web Panel Port (${parsedWeb.port})`,
      ok: !webProbe.permissionDenied,
      detail: options.isWebPanelListening
        ? `${parsedWeb.host}:${parsedWeb.port} (active - Gate Manager)`
        : webProbe.permissionDenied
          ? `${parsedWeb.host}:${parsedWeb.port} (permission denied: EACCES; ports < 1024 require root or CAP_NET_BIND_SERVICE)`
          : webProbe.inUse
            ? `${parsedWeb.host}:${parsedWeb.port} (in use)`
            : `${parsedWeb.host}:${parsedWeb.port} (available)`,
      severity: webProbe.permissionDenied
        ? 'error'
        : !options.isWebPanelListening && webProbe.inUse
          ? 'warn'
          : 'info',
    },
    {
      id: 'port_gate_api',
      label: `Gate Admin API (${gateApiBind})`,
      ok: !gateApiInUse && isLoopbackHost(parsedGateApi.host),
      detail: gateApiProbe.permissionDenied
        ? `${gateApiBind} permission denied (EACCES; requires root or CAP_NET_BIND_SERVICE for port < 1024)`
        : gateApiProbe.inUse
          ? `${gateApiBind} is currently in use`
          : !isLoopbackHost(parsedGateApi.host)
            ? `${gateApiBind} is available, but exposed on non-loopback interface`
            : `${gateApiBind} (available, loopback-only)`,
      severity: gateApiProbe.permissionDenied
        ? 'error'
        : gateApiProbe.inUse || !isLoopbackHost(parsedGateApi.host)
          ? 'warn'
          : 'info',
    },
    {
      id: 'port_health_service',
      label: `Health Service (${healthBind})`,
      ok: !healthInUse,
      detail: healthProbe.permissionDenied
        ? `${healthBind} permission denied (EACCES; requires root or CAP_NET_BIND_SERVICE for port < 1024)`
        : healthProbe.inUse
          ? `${healthBind} is currently in use`
          : `${healthBind} (available)`,
      severity: healthProbe.permissionDenied ? 'error' : healthProbe.inUse ? 'warn' : 'info',
    },
    {
      id: 'port_mc_proxy',
      label: `Minecraft Proxy Bind (${mcBind})`,
      ok: !mcInUse,
      detail: mcProbe.permissionDenied
        ? `${mcBind} permission denied (EACCES; requires root or CAP_NET_BIND_SERVICE for port < 1024)`
        : mcProbe.inUse
          ? `${mcBind} is currently in use`
          : `${mcBind} (available)`,
      severity: mcProbe.permissionDenied ? 'error' : mcProbe.inUse ? 'warn' : 'info',
    },
  ];

  const ports: PortSummaryItem[] = [
    {
      role: 'web_panel',
      bind: `${parsedWeb.host}:${parsedWeb.port}`,
      host: parsedWeb.host,
      port: parsedWeb.port,
      inUse: webInUseProbe,
      owner: options.isWebPanelListening ? 'Gate Manager' : 'Web Panel',
      publicExposed: !isLoopbackHost(parsedWeb.host),
    },
    {
      role: 'gate_api',
      bind: gateApiBind,
      host: parsedGateApi.host,
      port: parsedGateApi.port,
      inUse: gateApiInUse,
      owner: 'Gate Admin API',
      publicExposed: !isLoopbackHost(parsedGateApi.host),
    },
    {
      role: 'mc_proxy',
      bind: mcBind,
      host: parsedMc.host,
      port: parsedMc.port,
      inUse: mcInUse,
      owner: 'Gate Proxy',
      publicExposed: !isLoopbackHost(parsedMc.host),
    },
    ...targetProbes.filter((item): item is PortSummaryItem => item !== null),
  ];

  return {
    gateBinary,
    gateExtraBinary,
    gateBinaryFound: effectiveBinaryFound,
    gateBinaryPath: effectiveBinaryPath,
    gateBinaryVersion: effectiveBinaryVersion,
    gateExtraAvailable: gateExtraBinary.found,
    gateApiBind,
    webPanelPort,
    dataDir: configStore.dataDir.replace(/\\/g, '/'),
    checks,
    ports,
  };
}
