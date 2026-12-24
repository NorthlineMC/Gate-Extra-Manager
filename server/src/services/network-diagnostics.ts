import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import type {
  DNSDiagnostic,
  NetworkDiagnosticReport,
  NetworkDiagnosticRequest,
  ProxySegmentDiagnostic,
  TargetSegmentDiagnostic,
} from '@gate-manager/shared';
import { parseBindAddress, probePortOccupancy } from './port-checker.js';
import { probeMinecraftServer } from './slp-prober.js';

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function detectBrand(versionName?: string | null): string | undefined {
  if (!versionName) return undefined;
  const lower = versionName.toLowerCase();
  if (lower.includes('neoforge')) return 'NeoForge';
  if (lower.includes('forge')) return 'Forge';
  if (lower.includes('purpur')) return 'Purpur';
  if (lower.includes('paper')) return 'Paper';
  if (lower.includes('fabric')) return 'Fabric';
  if (lower.includes('spigot')) return 'Spigot';
  if (lower.includes('velocity')) return 'Velocity';
  if (lower.includes('gate')) return 'Gate';
  return versionName;
}

function tcpDialOnce(host: string, port: number, timeoutMs = 2500): Promise<{ ok: boolean; rttMs: number; error?: string }> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const sock = net.createConnection({ host, port });
    let settled = false;
    const done = (ok: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      const rttMs = performance.now() - t0;
      sock.destroy();
      resolve({ ok, rttMs, error });
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false, 'TCP connect timed out'));
    sock.once('error', (err) => done(false, err.message));
  });
}

/**
 * Real host-side segmented network diagnostics (used as fallback when Gate Extra
 * is stopped or stock Gate is running without /extra/v1/diagnostics).
 */
export async function runHostNetworkDiagnostics(
  req: NetworkDiagnosticRequest,
): Promise<NetworkDiagnosticReport> {
  const startTotal = performance.now();
  const samples = Math.min(6, Math.max(1, req.samples ?? 4));
  const parsedTarget = parseBindAddress(req.target);
  const targetHost = parsedTarget?.host ?? req.target.trim();
  const targetPort = parsedTarget?.port ?? 25565;
  const targetAddr = `${targetHost}:${targetPort}`;

  // 1. DNS & SRV lookup
  const dnsDiag: DNSDiagnostic = {
    host: targetHost,
    resolvedIps: [],
    lookupMs: null,
  };
  let dialHost = targetHost;
  let dialPort = targetPort;

  if (net.isIP(targetHost)) {
    dnsDiag.resolvedIps = [targetHost];
    dnsDiag.lookupMs = 0;
  } else {
    const t0 = performance.now();
    try {
      const records = await dns.lookup(targetHost, { all: true });
      dnsDiag.lookupMs = round1(performance.now() - t0);
      dnsDiag.resolvedIps = records.map((r) => r.address);
    } catch (err) {
      dnsDiag.lookupMs = round1(performance.now() - t0);
      dnsDiag.error = err instanceof Error ? err.message : String(err);
    }

    const tSrv = performance.now();
    try {
      const srvs = await dns.resolveSrv(`_minecraft._tcp.${targetHost}`);
      if (srvs.length > 0 && srvs[0].name && srvs[0].port) {
        dnsDiag.srvRecord = `${srvs[0].name.replace(/\.$/, '')}:${srvs[0].port}`;
        dnsDiag.srvMs = round1(performance.now() - tSrv);
        if (req.hypixelOptimization) {
          dialHost = srvs[0].name.replace(/\.$/, '');
          dialPort = srvs[0].port;
        }
      }
    } catch {
      // No SRV record — normal for most servers
    }
  }

  // 2. Proxy listener check
  let proxySegment: ProxySegmentDiagnostic = {
    listenAddr: req.listen ?? '',
    active: false,
    activeConnections: 0,
    rttMs: null,
    status: 'stopped',
    detail: 'Proxy listener not checked',
  };
  if (req.listen) {
    const parsedListen = parseBindAddress(req.listen);
    if (parsedListen) {
      const probeHost =
        parsedListen.host === '0.0.0.0' || parsedListen.host === '::'
          ? '127.0.0.1'
          : parsedListen.host;
      const occ = await probePortOccupancy(probeHost, parsedListen.port);
      if (occ.inUse) {
        const probe = await tcpDialOnce(probeHost, parsedListen.port, 1500);
        proxySegment = {
          listenAddr: req.listen,
          active: probe.ok,
          activeConnections: 0,
          rttMs: probe.ok ? round1(probe.rttMs) : null,
          status: probe.ok ? (probe.rttMs > 20 ? 'degraded' : 'healthy') : 'unreachable',
          detail: probe.error,
        };
      } else {
        proxySegment = {
          listenAddr: req.listen,
          active: false,
          activeConnections: 0,
          rttMs: null,
          status: 'stopped',
          detail: 'Listener port is not currently bound',
        };
      }
    }
  }

  // 3. Multi-sample TCP + SLP probe to source server
  const tcpRtts: number[] = [];
  let succeeded = 0;
  let failed = 0;
  let lastError: string | undefined;

  for (let i = 0; i < samples; i++) {
    const r = await tcpDialOnce(dialHost, dialPort, 2500);
    if (r.ok) {
      succeeded++;
      tcpRtts.push(r.rttMs);
    } else {
      failed++;
      lastError = r.error;
    }
  }

  const slp = await probeMinecraftServer({
    address: `${dialHost}:${dialPort}`,
    virtualHost:
      req.virtualHost && req.virtualHost !== '*' && !req.hypixelOptimization
        ? req.virtualHost
        : undefined,
    timeoutMs: 3000,
  }).catch(() => null);

  const lossPercent = round1((failed / samples) * 100);
  let tcpMinMs: number | null = null;
  let tcpAvgMs: number | null = null;
  let tcpMaxMs: number | null = null;
  let jitterMs: number | null = null;

  if (tcpRtts.length > 0) {
    const min = Math.min(...tcpRtts);
    const max = Math.max(...tcpRtts);
    const avg = tcpRtts.reduce((a, b) => a + b, 0) / tcpRtts.length;
    tcpMinMs = round1(min);
    tcpAvgMs = round1(avg);
    tcpMaxMs = round1(max);
    jitterMs =
      tcpRtts.length > 1
        ? round1(tcpRtts.reduce((acc, v) => acc + Math.abs(v - avg), 0) / tcpRtts.length)
        : 0;
  }

  const slpOk = slp && slp.status === 'online';
  const slpAvgMs = slpOk && slp.latencyMs !== null ? round1(slp.latencyMs) : null;

  let targetStatus: TargetSegmentDiagnostic['status'] = 'unreachable';
  if (succeeded > 0 && tcpAvgMs !== null) {
    if (lossPercent > 0 || tcpAvgMs > 150 || (jitterMs ?? 0) > 35) {
      targetStatus = 'congested';
    } else if (tcpAvgMs > 80 || (jitterMs ?? 0) > 15 || !slpOk) {
      targetStatus = 'degraded';
    } else {
      targetStatus = 'healthy';
    }
  }

  const targetSegment: TargetSegmentDiagnostic = {
    targetAddr,
    dialedAddr: `${dialHost}:${dialPort}`,
    samples,
    succeeded,
    failed,
    lossPercent,
    tcpMinMs,
    tcpAvgMs,
    tcpMaxMs,
    jitterMs,
    slpAvgMs,
    serverVersion: slp?.versionName ?? undefined,
    serverBrand: detectBrand(slp?.versionName),
    protocol: slp?.protocol ?? null,
    onlinePlayers: slp?.onlinePlayers ?? null,
    maxPlayers: slp?.maxPlayers ?? null,
    motd: slp?.motd ?? undefined,
    status: targetStatus,
    error: lastError ?? (slp && !slpOk ? slp.error || slp.status : undefined),
  };

  const recommendations: string[] = [];
  if (dnsDiag.error) {
    recommendations.push('DNS resolution failed for target host; verify domain spelling and upstream DNS.');
  }
  if (proxySegment.status === 'stopped' || proxySegment.status === 'unreachable') {
    recommendations.push('Proxy listener is not active; start Gate Extra and ensure the rule is enabled.');
  }
  if (targetStatus === 'unreachable') {
    recommendations.push('Cannot reach source server over TCP; verify host/port, firewall rules, and server status.');
  } else {
    if (lossPercent > 0) {
      recommendations.push(`${lossPercent}% of TCP probes failed between proxy host and source server.`);
    }
    if ((tcpAvgMs ?? 0) > 150) {
      recommendations.push(`High average RTT (${tcpAvgMs} ms) to source server — possible cross-region latency or congestion.`);
    }
    if ((jitterMs ?? 0) > 35) {
      recommendations.push(`High RTT jitter (${jitterMs} ms) — possible route congestion.`);
    }
    if (!slpOk) {
      recommendations.push('TCP connected but Minecraft SLP did not respond; verify Minecraft server port and PROXY Protocol settings.');
    }
  }

  let verdict: NetworkDiagnosticReport['verdict'] = 'healthy';
  if (targetStatus === 'unreachable' || proxySegment.status === 'unreachable') {
    verdict = 'unreachable';
  } else if (targetStatus === 'congested') {
    verdict = 'congested';
  } else if (targetStatus === 'degraded' || proxySegment.status === 'degraded' || proxySegment.status === 'stopped') {
    verdict = 'degraded';
  }

  return {
    source: 'manager_host',
    os: `${os.platform()}/${os.arch()}`,
    checkedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - startTotal),
    dns: dnsDiag,
    proxySegment,
    targetSegment,
    tcpInfo: { supported: false },
    traffic: { totalIngressBytes: 0, totalEgressBytes: 0 },
    verdict,
    recommendations,
  };
}
