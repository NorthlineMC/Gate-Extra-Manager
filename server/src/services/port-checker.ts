import net from 'node:net';
import {
  DEFAULT_GATE_API_BIND,
  DEFAULT_GATE_BIND,
  DEFAULT_HEALTH_SERVICE_BIND,
  DEFAULT_MANAGER_PORT,
  ERROR_CODES,
  validateProxyLines,
  type GateConfig,
  type ListenerValidationResult,
  type PortConflictIssue,
  type PortSummaryItem,
  type ProxyLine,
  type ProxyLineInput,
} from '@gate-manager/shared';

export interface ParsedBind {
  host: string;
  port: number;
  normalized: string;
}

export interface PortProbeResult {
  inUse: boolean;
  error?: string;
}

export function getManagerWebPanelPort(overridePort?: number): number {
  if (
    typeof overridePort === 'number' &&
    Number.isInteger(overridePort) &&
    overridePort >= 1 &&
    overridePort <= 65535
  ) {
    return overridePort;
  }
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort >= 1 && envPort <= 65535) {
    return envPort;
  }
  return DEFAULT_MANAGER_PORT;
}

export function normalizeHost(rawHost: string | undefined, fallback = '0.0.0.0'): string {
  const trimmed = (rawHost ?? '').trim();
  if (!trimmed || trimmed === '*') return fallback;
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1).toLowerCase();
  }
  return trimmed.toLowerCase();
}

export function formatListenAddress(host: string, port: number): string {
  const cleanHost = normalizeHost(host, '0.0.0.0');
  if (cleanHost.includes(':') && !cleanHost.startsWith('[')) {
    return `[${cleanHost}]:${port}`;
  }
  return `${cleanHost}:${port}`;
}

export function parseBindAddress(
  bind: string | undefined,
  defaultHost = '0.0.0.0',
  defaultPort = 25565,
): ParsedBind | null {
  if (!bind || typeof bind !== 'string') return null;
  const trimmed = bind.trim();
  if (!trimmed) return null;

  let host = defaultHost;
  let portStr = '';

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) return null;
    host = trimmed.slice(1, closeIdx) || defaultHost;
    if (trimmed[closeIdx + 1] === ':') {
      portStr = trimmed.slice(closeIdx + 2);
    }
  } else {
    const firstColon = trimmed.indexOf(':');
    const lastColon = trimmed.lastIndexOf(':');
    if (lastColon === -1) {
      host = trimmed;
      portStr = String(defaultPort);
    } else if (firstColon !== lastColon) {
      // Unbracketed IPv6 literal without explicit port — not valid host:port
      return null;
    } else {
      host = trimmed.slice(0, lastColon) || defaultHost;
      portStr = trimmed.slice(lastColon + 1);
    }
  }

  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }

  const cleanHost = normalizeHost(host, defaultHost);
  return {
    host: cleanHost,
    port,
    normalized: formatListenAddress(cleanHost, port),
  };
}

export function isLoopbackHost(host: string): boolean {
  const lower = normalizeHost(host, '0.0.0.0');
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower.startsWith('127.') ||
    lower === '::1'
  );
}

export function isWildcardBindHost(host: string): boolean {
  const lower = normalizeHost(host, '0.0.0.0');
  return lower === '0.0.0.0' || lower === '::' || lower === '*';
}

/**
 * Fast TCP connect check to detect listeners on local or remote addresses.
 * Note: On Windows, connecting to an unused loopback port retries SYNs for ~2s,
 * whereas an active local listener connects in <5ms, so a short timeout keeps probes snappy.
 */
export async function probeTcpConnect(
  host: string,
  port: number,
  timeoutMs = 150,
): Promise<boolean> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return false;
  }
  const normalized = normalizeHost(host, '127.0.0.1');
  const connectHost =
    normalized === '0.0.0.0' || normalized === 'localhost'
      ? '127.0.0.1'
      : normalized === '::'
        ? '::1'
        : normalized;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host: connectHost, port });

    const done = (connected: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(connected);
    };

    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * Probes real OS TCP socket availability using `net.createServer().listen()`,
 * plus a fast loopback TCP connect fallback on wildcard/loopback binds to catch
 * Go/dual-stack sockets on Windows that do not trigger `EADDRINUSE` on `0.0.0.0`.
 */
export async function probePortOccupancy(host: string, port: number): Promise<PortProbeResult> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { inUse: false, error: 'INVALID_PORT' };
  }

  const normalized = normalizeHost(host, '0.0.0.0');
  const bindHost = normalized === 'localhost' ? '127.0.0.1' : normalized;

  const bindResult = await new Promise<PortProbeResult>((resolve) => {
    const server = net.createServer();
    let settled = false;

    const done = (result: PortProbeResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    server.once('error', (err: NodeJS.ErrnoException) => {
      const code = err.code ?? err.message;
      if (code === 'EADDRINUSE' || code === 'EACCES') {
        done({ inUse: true, error: code });
      } else {
        done({ inUse: false, error: code });
      }
    });

    server.once('listening', () => {
      server.close(() => done({ inUse: false }));
    });

    try {
      server.listen({ port, host: bindHost, exclusive: true });
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      done({
        inUse: e.code === 'EADDRINUSE' || e.code === 'EACCES',
        error: e.code ?? e.message,
      });
    }
  });

  if (bindResult.inUse) {
    return bindResult;
  }

  // Fallback for Windows dual-stack / non-exclusive sockets (e.g. Go net.Listen("tcp", "0.0.0.0:25565"))
  if (isWildcardBindHost(normalized)) {
    const [v4Alive, v6Alive] = await Promise.all([
      probeTcpConnect('127.0.0.1', port, 120),
      probeTcpConnect('::1', port, 120),
    ]);
    if (v4Alive || v6Alive) {
      return { inUse: true, error: 'TCP_CONNECT_ALIVE' };
    }
  } else if (isLoopbackHost(normalized)) {
    const alive = await probeTcpConnect(bindHost, port, 120);
    if (alive) {
      return { inUse: true, error: 'TCP_CONNECT_ALIVE' };
    }
  }

  return bindResult;
}

export interface BuildPortInventoryOptions {
  config: GateConfig;
  lines: ProxyLine[];
  ownActiveListens?: Set<string>;
  extraApiBinds?: Array<{ bind: string; owner: string }>;
  webPanelPort?: number;
  webPanelHost?: string;
  probeOs?: boolean;
}

/**
 * Builds the reserved port list covering the system roles:
 * - Web panel port (`web_panel`)
 * - Gate Management API (`gate_api`, default `127.0.0.1:9090`)
 * - Gate Health Service (`gate_api`, default `127.0.0.1:9091`)
 * - Main Gate primary Minecraft proxy bind (`mc_proxy`, default `0.0.0.0:25565`)
 * - Any active internal multi-instance loopback API ports (`gate_api`)
 */
export async function buildReservedPorts(options: {
  config: GateConfig;
  webPanelPort?: number;
  webPanelHost?: string;
  extraApiBinds?: Array<{ bind: string; owner: string }>;
  probeOs?: boolean;
}): Promise<PortSummaryItem[]> {
  const probeOs = options.probeOs ?? true;
  const webPort = getManagerWebPanelPort(options.webPanelPort);
  const webHost = normalizeHost(options.webPanelHost || process.env.HOST || '0.0.0.0', '0.0.0.0');

  const apiBindRaw = options.config.api?.bind?.trim() || DEFAULT_GATE_API_BIND;
  const apiParsed = parseBindAddress(apiBindRaw, '127.0.0.1', 9090) ?? {
    host: '127.0.0.1',
    port: 9090,
    normalized: '127.0.0.1:9090',
  };

  const healthBindRaw =
    options.config.healthService?.bind?.trim() || DEFAULT_HEALTH_SERVICE_BIND;
  const healthParsed = parseBindAddress(healthBindRaw, '127.0.0.1', 9091) ?? {
    host: '127.0.0.1',
    port: 9091,
    normalized: '127.0.0.1:9091',
  };

  const mainMcBindRaw = options.config.config?.bind?.trim() || DEFAULT_GATE_BIND;
  const mainMcParsed = parseBindAddress(mainMcBindRaw, '0.0.0.0', 25565) ?? {
    host: '0.0.0.0',
    port: 25565,
    normalized: '0.0.0.0:25565',
  };

  const [apiProbe, healthProbe, mainMcProbe] = probeOs
    ? await Promise.all([
        probePortOccupancy(apiParsed.host, apiParsed.port),
        probePortOccupancy(healthParsed.host, healthParsed.port),
        probePortOccupancy(mainMcParsed.host, mainMcParsed.port),
      ])
    : [{ inUse: false }, { inUse: false }, { inUse: false }];

  const items: PortSummaryItem[] = [
    {
      role: 'web_panel',
      bind: formatListenAddress(webHost, webPort),
      host: webHost,
      port: webPort,
      inUse: true,
      owner: 'Gate Manager Web Panel',
      publicExposed: !isLoopbackHost(webHost),
    },
    {
      role: 'gate_api',
      bind: apiParsed.normalized,
      host: apiParsed.host,
      port: apiParsed.port,
      inUse: apiProbe.inUse,
      owner: 'Gate Management API',
      publicExposed: !isLoopbackHost(apiParsed.host),
    },
    {
      role: 'gate_api',
      bind: healthParsed.normalized,
      host: healthParsed.host,
      port: healthParsed.port,
      inUse: healthProbe.inUse,
      owner: 'Gate Health Service',
      publicExposed: !isLoopbackHost(healthParsed.host),
    },
    {
      role: 'mc_proxy',
      bind: mainMcParsed.normalized,
      host: mainMcParsed.host,
      port: mainMcParsed.port,
      inUse: mainMcProbe.inUse,
      owner: 'Gate Primary Proxy',
      publicExposed: !isLoopbackHost(mainMcParsed.host),
    },
  ];

  for (const extra of options.extraApiBinds ?? []) {
    const parsed = parseBindAddress(extra.bind, '127.0.0.1', 19100);
    if (!parsed) continue;
    items.push({
      role: 'gate_api',
      bind: parsed.normalized,
      host: parsed.host,
      port: parsed.port,
      inUse: true,
      owner: extra.owner,
      publicExposed: !isLoopbackHost(parsed.host),
    });
  }

  return items;
}

/**
 * Builds the complete 4-role `portInventory` (`web_panel`, `gate_api`, `mc_proxy`, `target_server`).
 */
export async function buildPortInventory(
  options: BuildPortInventoryOptions,
): Promise<PortSummaryItem[]> {
  const probeOs = options.probeOs ?? true;
  const ownActive = options.ownActiveListens ?? new Set<string>();

  const reserved = await buildReservedPorts({
    config: options.config,
    webPanelPort: options.webPanelPort,
    webPanelHost: options.webPanelHost,
    extraApiBinds: options.extraApiBinds,
    probeOs,
  });

  const items: PortSummaryItem[] = [...reserved];
  const seenTargets = new Set<string>();

  // Proxy listener MC listen ports & targets
  const listenProbeCache = new Map<string, boolean>();
  const targetProbeCache = new Map<string, boolean>();
  const probeTargetAlive = async (host: string, port: number): Promise<boolean> => {
    const key = formatListenAddress(host, port);
    const cached = targetProbeCache.get(key);
    if (cached !== undefined) return cached;
    const alive = await probeTcpConnect(host, port, 300);
    targetProbeCache.set(key, alive);
    return alive;
  };

  for (const line of options.lines) {
    const listenKey = formatListenAddress(line.listenHost, line.listenPort);
    let inUse = ownActive.has(listenKey);
    if (!inUse && probeOs && line.enabled) {
      if (listenProbeCache.has(listenKey)) {
        inUse = listenProbeCache.get(listenKey) ?? false;
      } else {
        const res = await probePortOccupancy(line.listenHost, line.listenPort);
        inUse = res.inUse;
        listenProbeCache.set(listenKey, inUse);
      }
    }

    items.push({
      role: 'mc_proxy',
      bind: listenKey,
      host: normalizeHost(line.listenHost, '0.0.0.0'),
      port: line.listenPort,
      inUse,
      owner: line.name,
      publicExposed: !isLoopbackHost(line.listenHost),
      lineId: line.id,
    });

    const targetBind = formatListenAddress(line.targetHost, line.targetPort);
    const targetDedupKey = `${line.id}|${targetBind}`;
    if (!seenTargets.has(targetDedupKey)) {
      seenTargets.add(targetDedupKey);
      const healthOnline =
        line.targetHealth?.status === 'online' || line.targetHealth?.status === 'degraded';
      const targetInUse =
        healthOnline ||
        (probeOs && !line.targetHealth ? await probeTargetAlive(line.targetHost, line.targetPort) : false);
      items.push({
        role: 'target_server',
        bind: targetBind,
        host: normalizeHost(line.targetHost, '127.0.0.1'),
        port: line.targetPort,
        inUse: targetInUse,
        owner: `${line.name} target`,
        publicExposed: !isLoopbackHost(line.targetHost),
        lineId: line.id,
      });
    }
  }

  // Also include Classic config.servers as target_server entries when not already represented
  const classicServers = options.config.config?.servers ?? {};
  const classicEntries: Array<{ srvName: string; parsed: ParsedBind }> = [];
  for (const [srvName, addr] of Object.entries(classicServers)) {
    const parsed = parseBindAddress(addr, '127.0.0.1', 25565);
    if (!parsed) continue;
    const dedupKey = `classic|${srvName}|${parsed.normalized}`;
    if (seenTargets.has(dedupKey)) continue;
    seenTargets.add(dedupKey);
    classicEntries.push({ srvName, parsed });
  }

  const classicStatuses = probeOs
    ? await Promise.all(classicEntries.map((e) => probeTargetAlive(e.parsed.host, e.parsed.port)))
    : classicEntries.map(() => false);

  classicEntries.forEach(({ srvName, parsed }, idx) => {
    items.push({
      role: 'target_server',
      bind: parsed.normalized,
      host: parsed.host,
      port: parsed.port,
      inUse: classicStatuses[idx] ?? false,
      owner: `Classic server: ${srvName}`,
      publicExposed: !isLoopbackHost(parsed.host),
    });
  });

  return items;
}

export interface ValidateLinesWithOsOptions {
  candidateLines: Array<ProxyLineInput & { id?: string }>;
  existingLines: ProxyLine[];
  config: GateConfig;
  ownActiveListens: Set<string>;
  extraApiBinds?: Array<{ bind: string; owner: string }>;
  webPanelPort?: number;
  webPanelHost?: string;
  /** Optional override for unit testing OS occupancy without opening real sockets */
  probeOccupancyFn?: (host: string, port: number) => Promise<PortProbeResult>;
}

/**
 * Checks whether a candidate listen address is already held by one of our own active listeners
 * (either exact match, wildcard match on the same port, or the same line being updated in place).
 */
function isHeldByOwnListener(
  host: string,
  port: number,
  ownActiveListens: Set<string>,
  existingLines: ProxyLine[],
  candidateLineIdsAtListen: Set<string>,
): boolean {
  const exactKey = formatListenAddress(host, port);
  if (ownActiveListens.has(exactKey)) return true;

  // Check if any of our own active listeners holds this port on wildcard or if a line being edited held this port
  for (const activeKey of ownActiveListens) {
    const parsed = parseBindAddress(activeKey);
    if (!parsed || parsed.port !== port) continue;
    if (isWildcardBindHost(parsed.host) || isWildcardBindHost(host)) {
      // Check if an existing line on that activeKey is being kept/updated in this candidate set
      const matchingExisting = existingLines.some(
        (l) =>
          l.enabled &&
          formatListenAddress(l.listenHost, l.listenPort) === activeKey &&
          (candidateLineIdsAtListen.has(l.id) || parsed.host === normalizeHost(host)),
      );
      if (matchingExisting) return true;
    }
  }
  return false;
}

/**
 * Runs shared `validateProxyLines()` plus real OS port occupancy checks (`net.createServer().listen()`),
 * excluding ports held by our own running listeners.
 */
export async function validateLinesWithOsProbe(
  options: ValidateLinesWithOsOptions,
): Promise<ListenerValidationResult> {
  const probeFn = options.probeOccupancyFn ?? probePortOccupancy;

  const reservedPorts = await buildReservedPorts({
    config: options.config,
    webPanelPort: options.webPanelPort,
    webPanelHost: options.webPanelHost,
    extraApiBinds: options.extraApiBinds,
    probeOs: true,
  });

  // 1. Run shared pure validator
  const issues: PortConflictIssue[] = [
    ...validateProxyLines(options.candidateLines, reservedPorts),
  ];

  // Track ports that already have a hard listenPort conflict/invalid error so we don't duplicate
  const alreadyErroredListenPorts = new Set<number>();
  for (const issue of issues) {
    if (
      issue.severity === 'error' &&
      (issue.code === ERROR_CODES.PORT_CONFLICT || issue.code === ERROR_CODES.INVALID_PORT)
    ) {
      // Extract port if present in candidate lines
      for (const l of options.candidateLines) {
        if (issue.message.includes(`:${l.listenPort}`) || issue.message.includes(` ${l.listenPort}`)) {
          alreadyErroredListenPorts.add(l.listenPort);
        }
      }
    }
  }

  // 2. Real OS occupancy probe per distinct enabled listen host:port
  const enabledGroups = new Map<
    string,
    { host: string; port: number; lineIds: Set<string>; lineNames: string[] }
  >();
  for (const line of options.candidateLines) {
    if (!line.enabled) continue;
    if (!Number.isInteger(line.listenPort) || line.listenPort < 1 || line.listenPort > 65535) {
      continue;
    }
    const key = formatListenAddress(line.listenHost, line.listenPort);
    let grp = enabledGroups.get(key);
    if (!grp) {
      grp = {
        host: normalizeHost(line.listenHost, '0.0.0.0'),
        port: line.listenPort,
        lineIds: new Set<string>(),
        lineNames: [],
      };
      enabledGroups.set(key, grp);
    }
    if (line.id) grp.lineIds.add(line.id);
    grp.lineNames.push(line.name);
  }

  for (const [listenKey, grp] of enabledGroups.entries()) {
    if (alreadyErroredListenPorts.has(grp.port)) continue;

    if (
      isHeldByOwnListener(
        grp.host,
        grp.port,
        options.ownActiveListens,
        options.existingLines,
        grp.lineIds,
      )
    ) {
      continue;
    }

    const probe = await probeFn(grp.host, grp.port);
    if (probe.inUse) {
      const isPermissionDenied = probe.error === 'EACCES';
      issues.push({
        severity: 'error',
        code: ERROR_CODES.PORT_IN_USE,
        field: 'listenPort',
        role: 'mc_proxy',
        conflictingWith: isPermissionDenied
          ? `${listenKey} (privileged port / EACCES)`
          : `${listenKey} (OS process)`,
        message: isPermissionDenied
          ? `Permission denied binding port ${listenKey} (EACCES). Ports below 1024 require root privileges or CAP_NET_BIND_SERVICE on Linux.`
          : `Port ${listenKey} is already occupied by another process (${probe.error ?? 'EADDRINUSE'}).`,
      });
    }
  }

  const candidateAsProxyLines: ProxyLine[] = options.candidateLines.map((l, idx) => ({
    ...l,
    id: l.id ?? `candidate_${idx}`,
  }));

  const portInventory = await buildPortInventory({
    config: options.config,
    lines: candidateAsProxyLines,
    ownActiveListens: options.ownActiveListens,
    extraApiBinds: options.extraApiBinds,
    webPanelPort: options.webPanelPort,
    webPanelHost: options.webPanelHost,
    probeOs: false,
  });

  // Merge probed reserved statuses into inventory
  const reservedInUseByBind = new Map(reservedPorts.map((r) => [r.bind, r.inUse]));
  for (const item of portInventory) {
    if (reservedInUseByBind.has(item.bind)) {
      item.inUse = reservedInUseByBind.get(item.bind) ?? item.inUse;
    }
  }

  const valid = !issues.some((i) => i.severity === 'error');
  return {
    valid,
    issues,
    portInventory,
  };
}
