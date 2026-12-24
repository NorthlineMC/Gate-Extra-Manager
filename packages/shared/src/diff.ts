import { parse as parseYaml } from 'yaml';
import type { ConfigDiffResult, GateConfig } from './types.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toConfigObject(
  input: GateConfig | Record<string, unknown> | string | null | undefined,
): Record<string, unknown> {
  if (!input) return {};
  if (typeof input === 'string') {
    const parsed = parseYaml(input);
    return isPlainObject(parsed) ? parsed : {};
  }
  return isPlainObject(input) ? input : {};
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => deepEqual(item, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

function collectChangedPaths(
  oldVal: unknown,
  newVal: unknown,
  prefix: string,
  out: string[],
): void {
  if (deepEqual(oldVal, newVal)) return;

  if (isPlainObject(oldVal) && isPlainObject(newVal)) {
    const keys = new Set([...Object.keys(oldVal), ...Object.keys(newVal)]);
    for (const key of Array.from(keys).sort()) {
      const nextPath = prefix ? `${prefix}.${key}` : key;
      const a = oldVal[key];
      const b = newVal[key];
      if (a === undefined && b === undefined) continue;
      collectChangedPaths(a, b, nextPath, out);
    }
    return;
  }

  // For arrays (like config.lite.routes or config.try), record the array path if changed
  out.push(prefix || '<root>');
}

function isLiteEnabled(cfg: Record<string, unknown>): boolean {
  const javaCfg = cfg.config;
  if (!isPlainObject(javaCfg)) return false;
  const lite = javaCfg.lite;
  if (!isPlainObject(lite)) return false;
  return lite.enabled === true;
}

/**
 * Classifies the structural diff between the running Gate config and a candidate config
 * according to Minekube Gate hot-reload semantics (`pkg/gate/gate.go` `onlyLiveLiteRoutesChanged`):
 *
 * 1. No changes -> hotReloadable: true, restartRequired: false.
 * 2. Lite mode already enabled (both old & new) AND only `config.lite.routes` changed
 *    -> zero-downtime hot reload via ApplyConfig / file watcher (`hotReloadable: true, restartRequired: false`).
 * 3. Classic mode active (both old & new) AND only `config.servers` changed
 *    -> can sync live via `RegisterServer` / `UnregisterServer` RPCs (`hotReloadable: true, canSyncServersViaRpc: true, restartRequired: false`).
 * 4. Toggling `config.lite.enabled` (Classic <-> Lite) or changing any other config section
 *    -> requires a graceful Gate restart (`hotReloadable: false, restartRequired: true`).
 */
export function classifyConfigDiff(
  oldConfig: GateConfig | Record<string, unknown> | string | null | undefined,
  newConfig: GateConfig | Record<string, unknown> | string | null | undefined,
): ConfigDiffResult {
  const oldObj = toConfigObject(oldConfig);
  const newObj = toConfigObject(newConfig);

  const changedPaths: string[] = [];
  collectChangedPaths(oldObj, newObj, '', changedPaths);

  if (changedPaths.length === 0) {
    return {
      changed: false,
      hotReloadable: true,
      restartRequired: false,
      canSyncServersViaRpc: false,
      changedPaths: [],
      reasons: ['No configuration changes detected'],
    };
  }

  const oldLite = isLiteEnabled(oldObj);
  const newLite = isLiteEnabled(newObj);

  if (oldLite !== newLite) {
    return {
      changed: true,
      hotReloadable: false,
      restartRequired: true,
      canSyncServersViaRpc: false,
      changedPaths,
      reasons: [
        `Switching between Classic Proxy Mode and Lite Mode (config.lite.enabled: ${oldLite} -> ${newLite}) requires a graceful Gate restart`,
      ],
    };
  }

  const isLiteRoutesPath = (p: string) =>
    p === 'config.lite.routes' ||
    p.startsWith('config.lite.routes.') ||
    p.startsWith('config.lite.routes[');

  const isExtraListenersPath = (p: string) =>
    p === 'extra' ||
    p === 'extra.listeners' ||
    p.startsWith('extra.listeners.') ||
    p.startsWith('extra.listeners[');

  const allUnderExtraListeners = changedPaths.every(isExtraListenersPath);

  if (allUnderExtraListeners) {
    return {
      changed: true,
      hotReloadable: true,
      restartRequired: false,
      canSyncServersViaRpc: false,
      changedPaths,
      reasons: [
        'Only extra.listeners changed — Gate Extra hot-reloads listener changes without affecting other listeners',
      ],
    };
  }

  const allUnderLiteRoutesOrExtra = changedPaths.every(
    (p) => isLiteRoutesPath(p) || isExtraListenersPath(p),
  );

  if (oldLite && newLite && allUnderLiteRoutesOrExtra) {
    return {
      changed: true,
      hotReloadable: true,
      restartRequired: false,
      canSyncServersViaRpc: false,
      changedPaths,
      reasons: [
        'Only config.lite.routes / extra.listeners changed in Lite mode — supports zero-downtime hot reload via ApplyConfig/file watcher',
      ],
    };
  }

  const allUnderClassicServers = changedPaths.every(
    (p) => p === 'config.servers' || p.startsWith('config.servers.'),
  );

  if (!oldLite && !newLite && allUnderClassicServers) {
    return {
      changed: true,
      hotReloadable: true,
      restartRequired: false,
      canSyncServersViaRpc: true,
      changedPaths,
      reasons: [
        'Only config.servers changed in Classic mode — backend servers can be synced live via RegisterServer/UnregisterServer RPCs',
      ],
    };
  }

  const restartPaths = changedPaths.filter((p) => {
    if (isExtraListenersPath(p)) return false;
    if (oldLite && isLiteRoutesPath(p)) {
      return false;
    }
    return true;
  });

  const displayPaths = restartPaths.slice(0, 5).join(', ');
  const suffix = restartPaths.length > 5 ? ` (+${restartPaths.length - 5} more)` : '';

  return {
    changed: true,
    hotReloadable: false,
    restartRequired: true,
    canSyncServersViaRpc: false,
    changedPaths,
    reasons: [
      `Changes to ${displayPaths}${suffix} require a graceful Gate restart (Gate only hot-reloads config.lite.routes in Lite mode)`,
    ],
  };
}
