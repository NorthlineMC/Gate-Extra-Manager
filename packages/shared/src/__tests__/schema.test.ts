import { describe, expect, it } from 'vitest';
import * as shared from '../index.js';
import {
  ERROR_CODES,
  RUNTIME_MODES,
  RUNTIME_STATES,
  managerSettingsSchema,
  managerSettingsUpdateSchema,
  runtimeModeSchema,
} from '../index.js';

describe('shared runtime contract & manager settings schemas', () => {
  it('exposes only real runtime modes (managed | external) and no demo/mock modes', () => {
    expect(RUNTIME_MODES).toEqual(['managed', 'external']);
    expect(runtimeModeSchema.safeParse('managed').success).toBe(true);
    expect(runtimeModeSchema.safeParse('external').success).toBe(true);
    expect(runtimeModeSchema.safeParse('demo').success).toBe(false);
    expect(runtimeModeSchema.safeParse('auto').success).toBe(false);
    expect(runtimeModeSchema.safeParse('live').success).toBe(false);
  });

  it('includes binary_not_found in RUNTIME_STATES and GATE_STOPPED / BINARY_NOT_FOUND in ERROR_CODES', () => {
    expect(RUNTIME_STATES).toContain('binary_not_found');
    expect(RUNTIME_STATES).toContain('running');
    expect(RUNTIME_STATES).toContain('stopped');
    expect(ERROR_CODES.GATE_STOPPED).toBe('GATE_STOPPED');
    expect(ERROR_CODES.BINARY_NOT_FOUND).toBe('BINARY_NOT_FOUND');
  });

  it('does not export hardcoded DEFAULT_GATE_VERSION', () => {
    expect('DEFAULT_GATE_VERSION' in shared).toBe(false);
  });

  it('validates ManagerSettings and partial updates with externalApiBind', () => {
    const full = managerSettingsSchema.safeParse({
      runtimeMode: 'external',
      externalApiBind: 'http://127.0.0.1:8080',
      gateBinaryPath: '',
      configPath: 'data/config.yml',
      workingDir: 'data',
      extraArgs: [],
      autoStart: false,
      autoRestart: true,
      restartDelayMs: 3000,
      slpProbeIntervalSec: 15,
      maxBackups: 30,
      panelApiTokenEnabled: false,
    });
    expect(full.success).toBe(true);

    const patchOk = managerSettingsUpdateSchema.safeParse({
      runtimeMode: 'managed',
      externalApiBind: 'localhost:8080',
    });
    expect(patchOk.success).toBe(true);

    const patchDemo = managerSettingsUpdateSchema.safeParse({
      runtimeMode: 'demo',
    });
    expect(patchDemo.success).toBe(false);
  });
});
