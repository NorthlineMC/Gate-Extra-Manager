import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  gateExecutableName,
  gateExtraExecutableName,
  mapNodeArchToGoArch,
  mapNodePlatformToGoOs,
} from '../services/binary-manager.js';
import { validateLinesWithOsProbe } from '../services/port-checker.js';
import {
  parseLinuxProcStat,
  parseLinuxProcStatusRssMB,
} from '../services/process-metrics.js';
import { atomicWriteFile } from '../utils/atomic-file.js';

describe('Linux Production Readiness', () => {
  it('maps Linux platforms, architectures, and binary names accurately', () => {
    expect(mapNodePlatformToGoOs('linux')).toBe('linux');
    expect(mapNodeArchToGoArch('x64')).toBe('amd64');
    expect(mapNodeArchToGoArch('arm64')).toBe('arm64');
    expect(gateExecutableName('linux')).toBe('gate');
    expect(gateExtraExecutableName('linux')).toBe('gate-extra');
  });

  it('parses /proc/<pid>/stat safely with spaces and parentheses in comm', () => {
    // Fields: pid (comm) state ppid pgrp session tty_nr tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime priority nice num_threads itrealvalue starttime vsize rss
    const statLine =
      '12345 (gate (extra) v2) S 1 12345 12345 0 -1 4194304 100 0 0 0 250 150 0 0 20 0 12 0 1000 50000000 8192 18446744073709551615';
    const parsed = parseLinuxProcStat(statLine);
    expect(parsed.cpuSec).toBe(4); // (250 + 150) / 100
    expect(parsed.rssPages).toBe(8192);
  });

  it('handles malformed or restricted /proc/<pid>/stat and /proc/<pid>/status without NaN or throwing', () => {
    expect(parseLinuxProcStat('')).toEqual({ cpuSec: null, rssPages: null });
    expect(parseLinuxProcStat('123 (gate) S bad data')).toEqual({ cpuSec: null, rssPages: null });
    expect(parseLinuxProcStatusRssMB('Name:\tgate\nState:\tS\n')).toBeNull();
    expect(parseLinuxProcStatusRssMB('VmRSS:\t   24576 kB\n')).toBe(24);
  });

  it('reports EACCES for privileged Linux ports (< 1024) clearly instead of generic occupancy', async () => {
    const result = await validateLinesWithOsProbe({
      candidateLines: [
        {
          id: 'priv-port',
          name: 'Privileged Port Test',
          enabled: true,
          mode: 'multi_port',
          listenHost: '0.0.0.0',
          listenPort: 443,
          hosts: ['*'],
          targetHost: '127.0.0.1',
          targetPort: 25565,
        },
      ],
      existingLines: [],
      config: {},
      ownActiveListens: new Set(),
      probeOccupancyFn: async () => ({ inUse: true, error: 'EACCES' }),
    });

    expect(result.valid).toBe(false);
    const issue = result.issues.find((i) => i.field === 'listenPort');
    expect(issue).toBeDefined();
    expect(issue?.message).toContain('EACCES');
    expect(issue?.message).toContain('CAP_NET_BIND_SERVICE');
  });

  it('writes files atomically with atomicWriteFile and leaves no temp files behind', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gem-atomic-'));
    try {
      const target = path.join(tmpDir, 'secrets.json');
      await atomicWriteFile(target, '{"token":"abc"}\n', { mode: 0o600 });
      const content = await fs.readFile(target, 'utf8');
      expect(content).toBe('{"token":"abc"}\n');

      const entries = await fs.readdir(tmpDir);
      expect(entries).toEqual(['secrets.json']);

      if (process.platform !== 'win32') {
        const st = await fs.stat(target);
        expect(st.mode & 0o777).toBe(0o600);
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
