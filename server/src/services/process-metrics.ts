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

/**
 * Parses `/proc/<pid>/stat` safely even when `comm` contains spaces or parentheses.
 * Returns total CPU seconds `(utime + stime) / USER_HZ` and RSS pages (field 24), or nulls if invalid.
 */
export function parseLinuxProcStat(statRaw: string): {
  cpuSec: number | null;
  rssPages: number | null;
} {
  const closeParenIdx = statRaw.lastIndexOf(')');
  if (closeParenIdx === -1) {
    return { cpuSec: null, rssPages: null };
  }
  // Fields after ')': index 0 is state (field 3), utime is field 14 (idx 11),
  // stime is field 15 (idx 12), rss (pages) is field 24 (idx 21).
  const rest = statRaw.slice(closeParenIdx + 1).trim().split(/\s+/);
  const utime = Number(rest[11]);
  const stime = Number(rest[12]);
  const rssPagesRaw = Number(rest[21]);

  const cpuSec =
    Number.isFinite(utime) && Number.isFinite(stime) && utime >= 0 && stime >= 0
      ? (utime + stime) / 100 // standard USER_HZ = 100 on Linux
      : null;

  const rssPages =
    Number.isFinite(rssPagesRaw) && rssPagesRaw > 0 ? rssPagesRaw : null;

  return { cpuSec, rssPages };
}

/**
 * Parses `VmRSS` in MB from `/proc/<pid>/status`, or null if absent/unreadable.
 */
export function parseLinuxProcStatusRssMB(statusRaw: string): number | null {
  const rssMatch = /^VmRSS:\s+(\d+)\s+kB/m.exec(statusRaw);
  if (!rssMatch) return null;
  const rssKb = Number(rssMatch[1]);
  if (!Number.isFinite(rssKb) || rssKb <= 0) return null;
  return Math.round((rssKb / 1024) * 10) / 10;
}

async function sampleLinux(pid: number): Promise<ProcessMetricsSample> {
  // Read independently so restricted container /proc files never fail both metrics
  const [statRaw, statusRaw] = await Promise.all([
    fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null),
    fs.readFile(`/proc/${pid}/status`, 'utf8').catch(() => null),
  ]);

  if (statRaw === null && statusRaw === null) {
    prevCpuByPid.delete(pid);
    return { cpuPercent: null, memoryMB: null };
  }

  let memoryMB: number | null = statusRaw ? parseLinuxProcStatusRssMB(statusRaw) : null;
  let cpuPercent: number | null = null;

  if (statRaw) {
    const parsed = parseLinuxProcStat(statRaw);
    if (parsed.cpuSec !== null) {
      cpuPercent = computeCpuPercent(pid, parsed.cpuSec, Date.now());
    }
    // Fallback to stat RSS pages (4 KiB standard page size) if /proc/<pid>/status is restricted
    if (memoryMB === null && parsed.rssPages !== null) {
      memoryMB = Math.round(((parsed.rssPages * 4096) / (1024 * 1024)) * 10) / 10;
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
