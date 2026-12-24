import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ProcessMetricsSample {
  cpuPercent: number | null;
  memoryMB: number | null;
}

interface CpuSnapshot {
  cpuSec: number;
  wallMs: number;
}

const prevCpuByPid = new Map<number, CpuSnapshot>();

export function clearProcessMetricsCache(pid?: number): void {
  if (pid === undefined) {
    prevCpuByPid.clear();
  } else {
    prevCpuByPid.delete(pid);
  }
}

function computeCpuPercent(pid: number, cpuSec: number, nowMs: number): number | null {
  const prev = prevCpuByPid.get(pid);
  prevCpuByPid.set(pid, { cpuSec, wallMs: nowMs });
  if (!prev) return null;

  const dWallSec = (nowMs - prev.wallMs) / 1000;
  const dCpuSec = cpuSec - prev.cpuSec;
  if (dWallSec <= 0.05 || dCpuSec < 0) return null;

  const cpuCount = Math.max(1, os.cpus().length);
  const rawPct = (dCpuSec / dWallSec / cpuCount) * 100;
  const clamped = Math.min(100, Math.max(0, rawPct));
  return Math.round(clamped * 10) / 10;
}

async function sampleWindows(pid: number): Promise<ProcessMetricsSample> {
  const psScript = [
    `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    `if ($null -ne $p) {`,
    `  [string]::Format([System.Globalization.CultureInfo]::InvariantCulture, '{0},{1}', $p.WorkingSet64, $p.TotalProcessorTime.TotalSeconds)`,
    `}`,
  ].join('; ');

  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    { timeout: 3000, windowsHide: true },
  );

  const line = stdout.trim();
  if (!line) {
    prevCpuByPid.delete(pid);
    return { cpuPercent: null, memoryMB: null };
  }

  const [wsStr, cpuStr] = line.split(',');
  const wsBytes = Number(wsStr);
  const cpuSec = Number(cpuStr);
  const memoryMB = Number.isFinite(wsBytes) && wsBytes > 0
    ? Math.round((wsBytes / (1024 * 1024)) * 10) / 10
    : null;
  const cpuPercent = Number.isFinite(cpuSec) && cpuSec >= 0
    ? computeCpuPercent(pid, cpuSec, Date.now())
    : null;

  return { cpuPercent, memoryMB };
}

async function sampleLinux(pid: number): Promise<ProcessMetricsSample> {
  const [statRaw, statusRaw] = await Promise.all([
    fs.readFile(`/proc/${pid}/stat`, 'utf8'),
    fs.readFile(`/proc/${pid}/status`, 'utf8'),
  ]);

  let memoryMB: number | null = null;
  const rssMatch = /^VmRSS:\s+(\d+)\s+kB/m.exec(statusRaw);
  if (rssMatch) {
    const rssKb = Number(rssMatch[1]);
    if (Number.isFinite(rssKb) && rssKb > 0) {
      memoryMB = Math.round((rssKb / 1024) * 10) / 10;
    }
  }

  let cpuPercent: number | null = null;
  const closeParenIdx = statRaw.lastIndexOf(')');
  if (closeParenIdx !== -1) {
    // Fields after ') ': index 0 is state (field 3), utime is field 14 (idx 11), stime is field 15 (idx 12)
    const rest = statRaw.slice(closeParenIdx + 2).trim().split(/\s+/);
    const utime = Number(rest[11]);
    const stime = Number(rest[12]);
    if (Number.isFinite(utime) && Number.isFinite(stime)) {
      const clkTck = 100; // standard USER_HZ on Linux
      const cpuSec = (utime + stime) / clkTck;
      cpuPercent = computeCpuPercent(pid, cpuSec, Date.now());
    }
  }

  return { cpuPercent, memoryMB };
}

async function sampleDarwin(pid: number): Promise<ProcessMetricsSample> {
  const { stdout } = await execFileAsync('ps', ['-o', '%cpu=,rss=', '-p', String(pid)], {
    timeout: 2000,
  });
  const line = stdout.trim();
  if (!line) {
    prevCpuByPid.delete(pid);
    return { cpuPercent: null, memoryMB: null };
  }
  const [cpuStr, rssStr] = line.split(/\s+/);
  const rawCpu = Number(cpuStr);
  const rssKb = Number(rssStr);
  const cpuCount = Math.max(1, os.cpus().length);
  const cpuPercent = Number.isFinite(rawCpu) && rawCpu >= 0
    ? Math.round(Math.min(100, rawCpu / cpuCount) * 10) / 10
    : null;
  const memoryMB = Number.isFinite(rssKb) && rssKb > 0
    ? Math.round((rssKb / 1024) * 10) / 10
    : null;

  return { cpuPercent, memoryMB };
}

/**
 * Samples real OS-level CPU usage (%) and resident memory (WorkingSet / RSS MB) for a running PID.
 * Never fabricates numbers; returns `{ cpuPercent: null, memoryMB: null }` if unavailable or exited.
 */
export async function sampleProcessMetrics(pid: number | null | undefined): Promise<ProcessMetricsSample> {
  if (!pid || !Number.isInteger(pid) || pid <= 0) {
    return { cpuPercent: null, memoryMB: null };
  }

  try {
    if (process.platform === 'win32') {
      return await sampleWindows(pid);
    }
    if (process.platform === 'linux') {
      return await sampleLinux(pid);
    }
    if (process.platform === 'darwin') {
      return await sampleDarwin(pid);
    }
    return { cpuPercent: null, memoryMB: null };
  } catch {
    prevCpuByPid.delete(pid);
    return { cpuPercent: null, memoryMB: null };
  }
}
