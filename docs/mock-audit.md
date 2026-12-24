# Gate Manager Production Mock, Stub & Hardcode Audit Report

> **Scope:** Exhaustive line-by-line audit of all 56 files across `packages/shared/src/**`, `server/src/**`, and `web/src/**` (plus `data/` runtime files).  
> **Goal:** Eliminate 100% of production mocks, demo/simulation modes, fake fallbacks, hardcoded live values, and silent catch-and-fake-success paths; ensure every production feature connects to a real Minekube Gate instance (locally managed or external ConnectRPC API) and real OS/network telemetry; preserve legitimate unit/integration test mocks strictly inside `**/__tests__/**`.

---

## Executive Summary

| Category | Count | Severity | Summary |
| :--- | :---: | :---: | :--- |
| **Production Mock / Demo Runtime** | 6 files | **Critical** | Full `DemoRuntimeAdapter` (1,204 LOC), `buildDemoPingFallback()` in `slp-prober.ts`, `POST /api/v1/logs/simulate`, `runtimeMode: 'auto' \| 'live' \| 'demo'` defaulting to Demo fallback, Demo UI badges/buttons/switchers across Layout/Overview/Console/Settings. |
| **Stubbed / Zeroed Live Metrics** | 3 files | **High** | `LiveRuntimeAdapter` hardcodes `cpuPercent: 0`, `memoryMB: 0`, `goroutines: 0`, `connectionsPerSec: 0`, `ingressBytesPerSec: 0`, `egressBytesPerSec: 0` instead of sampling real OS process CPU/RSS or returning `null` for metrics unsupported by stock Gate API. |
| **Silent Catch-and-Fake-Success / Logic Bugs** | 5 files | **High** | `LiveRuntimeAdapter.reload()` claims `"hot-reloaded via Gate API"` when `rpc === null`; `syncServerAdded/Removed` swallow RPC errors and mutate `runningConfig`; `onConfigSaved` swallows reload errors; `start()` marks `'running'` before verifying child process didn't crash; `MotdPage` silently swallows favicon API upload failures. |
| **Hardcoded Fake Live Data** | 6 files | **Medium** | `DEFAULT_GATE_VERSION = 'v0.84.17'` reported as live version even when Gate is uninstalled/stopped; `Layout` falls back to `'v0.84'`; `OverviewPage`/`MotdPage` fall back to `'v0.84.17'`; `MotdPage` preview falls back to `24` online players; `OverviewPage`/`RoutingPage` render `0ms` / 5 green bars for `unknown` backends and `"All backends healthy"` when `serversTotal === 0`; `SettingsPage` always toasts `"SHA-256 verified"` even when `sha256Verified === false`. |
| **Missing External Gate Mode & Honest Empty States** | 4 files | **High** | `LiveRuntimeAdapter` only works with locally spawned child processes—cannot attach to an external running Gate API endpoint; `PlayersPage` shows red `"API Unreachable"` when Gate is simply stopped; Overview lacks a `binary_not_found` onboarding banner. |
| **Test Suite Coupled to Production Demo Mode** | 2 test files | **High** | `server/src/__tests__/api.test.ts` and `ws-and-slp.test.ts` implicitly rely on `DemoRuntimeAdapter` instead of test-only ConnectRPC/SLP mocks and real `gate.exe` E2E tests. |

---

## Target Production Architecture (Zero Mock Guarantee)

1. **Single Production Runtime Adapter (`LiveRuntimeAdapter`):**
   - Completely delete `DemoRuntimeAdapter` (`server/src/adapters/demo-adapter.ts`), `buildDemoPingFallback()`, and `POST /api/v1/logs/simulate`.
   - Replace `PanelMode = 'live' | 'demo'` and `RuntimeModePreference = 'auto' | 'live' | 'demo'` with **`RuntimeMode = 'managed' | 'external'`**:
     - **`managed`** *(default)*: Gate Manager supervises a local `gate` binary (`gateBinaryPath`, `./data/bin/gate(.exe)`, or `$PATH`), streams its real `stdout`/`stderr` Zap logs, reads its real OS PID / CPU% / RSS MB, and talks to its ConnectRPC API (`config.yml` `api.bind`). When the binary is missing, status honestly reports `runtimeState: 'stopped'` + `binary: { found: false, ... }`.
     - **`external`**: Gate Manager connects directly to an already-running external Gate instance via its ConnectRPC HTTP API (`externalApiBind || config.api.bind`), polling `GetStatus`, `ListPlayers`, `ListServers`, `RegisterServer`/`UnregisterServer`, `ConnectPlayer`/`DisconnectPlayer`, `GetConfig`/`ApplyConfig`/`ValidateConfig`. Local process lifecycle actions (`start`/`stop`/`restart`) honestly return `501 UNSUPPORTED_IN_MODE` and are disabled in UI.
2. **Honest Telemetry Semantics (`number | null`):**
   - **Real & populated:** `pid` (real child PID or `null`), `uptimeSeconds` (real elapsed time), `gateVersion` (real binary `--version` or `GetStatus.version`, else `null`), `onlinePlayers` (Classic `GetStatus.classic.players`), `activeConnections` (Lite `GetStatus.lite.connections` or Classic players), `serversOnline`/`serversTotal`/`avgBackendLatencyMs` (real TCP SLP probes; `avgBackendLatencyMs: null` when 0 probed), `cpuPercent` & `memoryMB` (real OS process stats for managed Gate PID; `null` when stopped/external/unavailable).
   - **Unsupported by stock Gate ConnectRPC API (MUST be `null`, NEVER fake numbers or misleading `0`):** `connectionsPerSec: null`, `ingressBytesPerSec: null`, `egressBytesPerSec: null`, `goroutines: null`. UI displays `—` / `N/A` with a clear explanation instead of fake waves or fake `0 B/s`.
3. **Honest Stock Gate Capability Boundaries:**
   - `sendMessage` and `broadcast` return `501 UNSUPPORTED_IN_MODE` with `capabilities.canSendMessage = false`, `capabilities.canBroadcast = false`. UI keeps them disabled with an honest tooltip (removing all references to Demo mode).

---

## Section 1: `packages/shared` Remediation Checklist

### 1.1 `packages/shared/src/constants.ts`
- **[REMOVE / L6]** `export const DEFAULT_GATE_VERSION = 'v0.84.17';`
  - **Issue:** Hardcoded Gate version masquerading as live version across server and UI.
  - **Fix:** Remove `DEFAULT_GATE_VERSION`. Gate version must only come from `gate --version` or live `GateService/GetStatus`.
- **[ADD / L21-31]** Extend `ERROR_CODES` with `BINARY_NOT_FOUND: 'BINARY_NOT_FOUND'` so server and UI can cleanly distinguish missing binary from other `GATE_UNAVAILABLE` errors.

### 1.2 `packages/shared/src/types.ts`
- **[REPLACE / L11-12]** `PanelMode = 'live' | 'demo'` and `RuntimeModePreference = 'auto' | 'live' | 'demo'`
  - **Fix:** Replace with:
    ```ts
    export type RuntimeMode = 'managed' | 'external';
    ```
    Remove `PanelMode` and `RuntimeModePreference` completely.
- **[UPDATE / L51-65 (`SystemSummary`) & L114-123 (`MetricPoint`)]**
  - **Issue:** `connectionsPerSec`, `ingressBytesPerSec`, `egressBytesPerSec`, `avgBackendLatencyMs`, `cpuPercent`, `memoryMB`, `goroutines` are typed as non-null `number`, forcing `LiveRuntimeAdapter` to emit misleading `0`s.
  - **Fix:** Change nullable/optional telemetry fields to `number | null`:
    - `SystemSummary`: `connectionsPerSec: number | null`, `ingressBytesPerSec: number | null`, `egressBytesPerSec: number | null`, `avgBackendLatencyMs: number | null`, `cpuPercent: number | null`, `memoryMB: number | null`, `goroutines: number | null`.
    - `MetricPoint`: `connectionsPerSec: number | null`, `ingressBytesPerSec: number | null`, `egressBytesPerSec: number | null`, `cpuPercent: number | null`, `memoryMB: number | null`.
- **[UPDATE / L75-101 (`SystemStatus`)]**
  - Replace `panelMode: PanelMode` with `runtimeMode: RuntimeMode`.
  - Change `gateVersion: string` → `gateVersion: string | null`.
  - Change `pid: number` → `pid: number | null`.
  - Add real binary availability block so UI renders honest setup states without extra round-trips:
    ```ts
    binary: {
      found: boolean;
      path: string;
      version: string | null;
      error: string;
    };
    ```
- **[UPDATE / L313-318 (`PlayersUnsupportedReason`)]**
  - Add `'GATE_STOPPED'` alongside `'' | 'LITE_MODE_ACTIVE' | 'GATE_API_DISABLED' | 'GATE_API_UNREACHABLE'` so stopped Gate is distinguished from unreachable API.
- **[UPDATE / L574-591 (`ManagerSettings` & `ManagerSettingsUpdateRequest`)]**
  - Replace `runtimeMode: RuntimeModePreference` and `effectiveMode: PanelMode` with:
    - `runtimeMode: RuntimeMode` (`'managed' | 'external'`)
    - `externalApiBind: string` (e.g. `'http://localhost:8080'` or `'localhost:8080'`, optional override in `external` mode)
  - Update `ManagerSettingsUpdateRequest = Partial<ManagerSettings>`.

### 1.3 `packages/shared/src/schema.ts`
- **[UPDATE / L558-570 (`managerSettingsUpdateSchema`)]**
  - Change L559 `runtimeMode: z.enum(['auto', 'live', 'demo']).optional()` → `runtimeMode: z.enum(['managed', 'external']).optional()`.
  - Add `externalApiBind: z.string().optional()`.

### 1.4 `packages/shared/src/diff.ts`
- **[CLEAN / L167]** Remove hardcoded version string from runtime message:
  - Change `(Gate v0.84.17 only hot-reloads config.lite.routes in Lite mode)` → `(Gate only hot-reloads config.lite.routes in Lite mode)`.

### 1.5 `packages/shared/src/default-config.ts`
- **[CLEAN / L8, L20-48, L116-138]**
  - L8: Change `# Minekube Gate Proxy Configuration (v0.84.17)` → `# Minekube Gate Proxy Configuration`.
  - L21-48: Currently pre-populates 4 demo-coupled servers (`lobby`/`survival`/`creative`/`minigames` on `25566-25569`) + `example.com` forcedHosts that were built to match `buildDemoPingFallback`. Either simplify to a clean minimal starter config (e.g., `lobby: 127.0.0.1:25566`, `try: [lobby]`, `api: { enabled: true, bind: localhost:8080 }`, `lite: { enabled: false, routes: [] }`) or keep clearly labeled starter examples—note that in live mode any unstarted backend port will honestly probe as `offline`. If simplified, ensure `packages/shared/src/__tests__/validator.test.ts` still validates `DEFAULT_GATE_CONFIG_YAML` with zero errors/warnings.

### 1.6 `packages/shared/src/__tests__/*` (PRESERVE)
- `diff.test.ts`, `motd.test.ts`, `validator.test.ts`: Pure unit tests with legitimate fixtures. **Keep as-is** (zero production mock coupling).

---

## Section 2: `server` Remediation Checklist

### 2.1 `server/src/adapters/demo-adapter.ts`
- **[DELETE ENTIRE FILE / L1-1204]**
  - Contains `DEMO_PLAYER_POOL`, fake PIDs, backdated fake uptime, sinusoidal fake metrics, random background player join/leave/switch simulation, fake health probes, in-memory fake player actions, and `simulateLogBurst()`.
  - Must be completely removed from production code.

### 2.2 `server/src/adapters/types.ts`
- **[UPDATE / L7, L30, L75]**
  - Replace `PanelMode` with `RuntimeMode` (`'managed' | 'external'`).
  - Delete `simulateLogBurst?(): number;` (L75).
  - Add `onSettingsUpdated?(): Promise<void>;` so `RuntimeManager` can notify `LiveRuntimeAdapter` when binary path, probe interval, `runtimeMode`, or `externalApiBind` changes.

### 2.3 `server/src/services/slp-prober.ts`
- **[DELETE / L264-364]** Delete `export function buildDemoPingFallback(...)` and remove unused `MotdConfig` import (L3).
- **[KEEP / L1-262]** `probeMinecraftServer()` is a real TCP VarInt Minecraft SLP implementation—preserve completely.

### 2.4 `server/src/routes/logs.ts`
- **[DELETE / L51-62]** Remove `POST /api/v1/logs/simulate` endpoint and unused `ERROR_CODES` / `AppError` imports (L1, L4).

### 2.5 `server/src/services/config-store.ts`
- **[UPDATE / L33-45, L116-130, L138-148, L172-187, L189-214]**
  - Update `StoredManagerSettings.runtimeMode` to `'managed' | 'external'` and add `externalApiBind: string` (default `''`).
  - Change default `runtimeMode` from `'auto'` (L118) to `'managed'`.
  - In `init()` (L138-148), sanitize legacy values loaded from existing `data/manager-settings.json`: if stored `runtimeMode` is `'auto'`, `'live'`, or `'demo'`, migrate it to `'managed'` and persist!
  - Update `getManagerSettings()` signature (remove `effectiveMode: 'live' | 'demo'` param).
  - Update `updateManagerSettings()` to handle `externalApiBind`.
- **[AUDIT PASS]** YAML AST comment-preserving edits, SHA-256 optimistic locking, backups, rollback, and secret masking (`SECRET_UNCHANGED_SENTINEL`) are all real file I/O with zero mocks.

### 2.6 `server/src/services/runtime-manager.ts`
- **[REFACTOR / L1-108]**
  - Remove `DemoRuntimeAdapter` import and all `'demo'` / `'auto'` fallback logic (L6, L35-37, L46-69).
  - Always instantiate `LiveRuntimeAdapter`.
  - Replace `getEffectiveMode(): PanelMode` with `getRuntimeMode(): RuntimeMode`.
  - In `updateManagerSettings(patch)`: persist settings via `configStore.updateManagerSettings(patch)`, call `await this.adapter.onSettingsUpdated?.()`, and emit `runtime.status` over `eventBus` so UI refreshes immediately.

### 2.7 NEW: `server/src/services/process-metrics.ts` (Real OS Process Telemetry)
- **[CREATE]** Implement real cross-platform OS metrics for a given `pid: number` (returning `{ cpuPercent: number | null; memoryMB: number | null }`):
  - **Windows (`win32`):** Query `Get-Process -Id <pid>` (or `wmic`/`powershell -NoProfile -Command`) for `WorkingSet64` (bytes → MB) and `TotalProcessorTime.TotalSeconds`; maintain previous `(cpuSec, wallMs)` sample per PID to compute accurate `cpuPercent = ((dCpu / dWallSec) / os.cpus().length) * 100` (clamped `[0, 100]`).
  - **Linux:** Read `/proc/<pid>/stat` (utime + stime in clock ticks) and `/proc/<pid>/status` (`VmRSS:` kB → MB) directly via `fs.readFile`.
  - **macOS (`darwin`):** `ps -o %cpu=,rss= -p <pid>`.
  - On any process exit / permission failure / missing PID, cleanly reset cached CPU delta and return `{ cpuPercent: null, memoryMB: null }` (never throw, never fabricate numbers).

### 2.8 `server/src/adapters/live-adapter.ts` (Major Production Hardening)
Fix every stub, hardcode, silent catch, and missing real-world capability:
1. **[REMOVE HARDCODED VERSION / L6, L59]**
   - Remove `DEFAULT_GATE_VERSION` import.
   - Change `private gateVersion: string | null = null;`. Populate ONLY from `detectGateBinary()` (in `managed` mode) or `rpc.getStatus().version` (when Gate API responds).
   - Store latest `BinaryInfo` (`this.binaryInfo`) and expose it in `SystemStatus.binary`.
2. **[ADD EXTERNAL GATE MODE SUPPORT / L85-182, L258-460, L628-701, L768-960]**
   - In `getRpcClient(cfg)`:
     - When `runtimeMode === 'external'`, use `settings.externalApiBind || effective?.api?.bind || DEFAULT_GATE_API_BIND` (even if local `config.yml` has `api.enabled: false`, because the external Gate instance manages its own config!).
     - When `runtimeMode === 'managed'`, use `effective?.api?.enabled ? (effective.api.bind ?? DEFAULT_GATE_API_BIND) : null`.
   - In `start()`, `stop()`, `restart()`: if `runtimeMode === 'external'`, throw `AppError(501, ERROR_CODES.UNSUPPORTED_IN_MODE, 'Gate process lifecycle is externally managed in External mode.')`.
   - In `init()`, `onSettingsUpdated()`, and `collectLiveMetricTick()`:
     - When `runtimeMode === 'external'`, actively probe `rpc.getStatus()`; set `runtimeState = 'running'`, `apiConnected = true`, and populate `gateVersion`, `proxyMode`, `onlinePlayers`, `activeConnections`, and `startedAt` (if newly detected, or `null` since external start time isn't known) when reachable; set `runtimeState = 'stopped'` and `apiConnected = false` when unreachable.
     - When `runtimeMode === 'managed'`, re-detect binary on `init()` and `onSettingsUpdated()`, and trigger an initial non-blocking `probeAllBackends()` so backend health isn't stuck on `unknown` for the first 15s.
3. **[REAL OS PROCESS METRICS + HONEST NULLS / L153-200, L684-699]**
   - Call real `sampleProcessMetrics(this.child.pid)` in `collectLiveMetricTick()` when `runtimeMode === 'managed'` and `runtimeState === 'running'`.
   - Separate `lastKnownOnlinePlayers` (Classic players, `0` in Lite) from `lastKnownActiveConnections` (Lite `connections` or Classic players).
   - Set unsupported stock-Gate metrics to `null` (NEVER `0`):
     - `connectionsPerSec: null`
     - `ingressBytesPerSec: null`
     - `egressBytesPerSec: null`
     - `goroutines: null`
     - `avgBackendLatencyMs: latencyCount > 0 ? Math.round(latencySum / latencyCount) : null`
     - `cpuPercent`: real OS value or `null`
     - `memoryMB`: real OS value or `null`
   - When Gate is stopped, emit/store `0` for `onlinePlayers`/`activeConnections` and `null` for `cpuPercent`/`memoryMB` (or don't fabricate fake non-zero metrics).
4. **[VERIFY PROCESS STARTUP READINESS / L258-354]**
   - In `start()`:
     - If `!binary.found`, throw `AppError(503, ERROR_CODES.BINARY_NOT_FOUND, ...)`.
     - After `spawn()`, do NOT immediately declare success before checking for instant crash! Wait briefly (e.g., up to `1500ms`–`3000ms` racing `child.once('error')`, `child.once('exit')`, and if `api.enabled` polling `rpc.getStatus()` every `150ms`). If the process exits with non-zero code or fails to spawn, transition to `'error'` and throw `AppError(500, ERROR_CODES.GATE_UNAVAILABLE, ...)` including captured stderr!
   - In `stop()` and `exit` handler: clear `this.runningConfig = null` and reset CPU metric state so stale config/metrics don't linger while stopped.
5. **[FIX SILENT CATCHES & FAKE RELOAD SUCCESS / L462-626]**
   - **`reload()` (L483-530):**
     - If `diff.hotReloadable && !rpc`:
       - For Classic server changes (`diff.canSyncServersViaRpc`): cannot live-sync without Gate API → set `this.restartRequired = true` and return `{ hotReloadable: false, restartRequired: true, message: 'Enable Gate API (api.enabled: true) for live server sync, or restart Gate.' }`.
       - For Lite route changes: if `raw.parsed.noAutoReload === true`, set `this.restartRequired = true` (neither API nor file watcher can reload). If `noAutoReload === false`, honestly report that config was saved for Gate's file watcher (do NOT claim `"hot-reloaded via Gate API"`).
     - When `rpc` IS present: remove `.catch(() => undefined)` on `unregisterServer` (L491) or catch only `not_found` while surfacing real connection/RPC failures!
   - **`onConfigSaved()` (L570-587):**
     - Do NOT silently swallow `reload()` exceptions and return `restartRequired: false`! Log the error to `logBuffer`, set `this.restartRequired = true`, emit `runtime.status`, and return `{ reloaded: false, hotReloadable: false, restartRequired: true, restartReason: errMsg }`.
   - **`syncServerAdded()` / `syncServerRemoved()` (L607-626):**
     - Do NOT swallow `rpc.registerServer` / `rpc.unregisterServer` errors and then mutate `this.runningConfig` anyway! Only update `this.runningConfig` if the RPC succeeds; on failure, log `WARN` to `logBuffer` and set `this.restartRequired = true`.
6. **[REAL-TIME PLAYER EVENTS & HONEST `GATE_STOPPED` / L768-960]**
   - In `getPlayers()`:
     - When `runtimeState !== 'running'` (and `runtimeMode === 'managed'`), return `unsupportedReason: 'GATE_STOPPED'` instead of `'GATE_API_UNREACHABLE'`.
     - Log a warning (instead of silent `.catch`) if a per-server `rpc.listPlayers([srv.name])` fails (L830).
   - In `transferPlayer()` (L920-927):
     - Guard Lite mode (`501 UNSUPPORTED_IN_MODE`) and stopped state (`503 GATE_UNAVAILABLE`).
     - Optionally resolve current server via `rpc.listPlayers` / cached player map for accurate `fromServer`, log transfer to `logBuffer`, and emit `player.switch` on `eventBus`.
   - In `kickPlayer()` (L929-936):
     - Guard Lite mode and stopped state, log kick to `logBuffer`, and emit `player.leave` on `eventBus`.
   - In `collectLiveMetricTick()`: when Classic mode & `apiConnected`, diff online players if count changed and emit `player.snapshot` on `eventBus` so UI updates live.
   - In `sendMessage()` (L946) & `broadcast()` (L958): remove hardcoded `'v0.84.17'` from error message; keep honest `501 UNSUPPORTED_IN_MODE`.

### 2.9 `server/src/routes/routing.ts`
- **[FIX DOUBLE-SYNC / L55-58, L89-95, L128-131]**
  - `POST /api/v1/servers`, `PUT /api/v1/servers/:name`, and `DELETE /api/v1/servers/:name` call `syncServerAdded`/`syncServerRemoved` AND immediately call `onConfigSaved(saved.parsed, saved.diff, reload)` (whose `diff` was computed *before* the sync), triggering a duplicate RPC registration/unregistration.
  - **Fix:** When `saved.diff.canSyncServersViaRpc` is true, let `onConfigSaved()` handle the single authoritative RPC sync (or pass updated diff), eliminating duplicate RPC calls.

### 2.10 `server/src/routes/runtime.ts` & `server/src/index.ts`
- **[UPDATE / `runtime.ts:18`]** Change `panelMode: runtimeManager.getEffectiveMode()` → `runtimeMode: runtimeManager.getRuntimeMode()`.
- **[UPDATE / `index.ts:33`]** Update startup log from `mode=${runtimeManager.getEffectiveMode()}` → `runtimeMode=${runtimeManager.getRuntimeMode()}`.

### 2.11 `server/src/services/binary-manager.ts`
- **[AUDIT PASS + EDGE-CASE HARDENING]**
  - Real local executable detection (`--version`), real GitHub Releases download, real SHA-256 verification against `checksums.txt`.
  - **Windows file-lock note:** During audit, running `data/bin/gate.exe --version` while `gate.exe` was held open by another process raised `EBUSY`/sharing violation. In `LiveRuntimeAdapter`, cache the detected binary version when Gate is running so `detectGateBinary()` doesn't misreport an active running binary as broken if Windows locks the executable during spawn/AV scan.

### 2.12 `server/src/services/gate-rpc-client.ts`
- **[AUDIT PASS]** Clean zero-dependency ConnectRPC HTTP/1.1 JSON client (`GetStatus`, `ListPlayers`, `ListServers`, `RegisterServer`, `UnregisterServer`, `ConnectPlayer`, `DisconnectPlayer`, `GetConfig`, `ValidateConfig`, `ApplyConfig`).
- **[MINOR ENHANCEMENT]** Normalize `apiBind` cleanly when `0.0.0.0:port`, `:port`, or `[::]:port` is passed (currently handles `0.0.0.0:` → `127.0.0.1:`; also handle leading `:` → `127.0.0.1:` and `[::]:` → `[::1]:`).

### 2.13 `server/src/routes/config.ts`, `motd.ts`, `players.ts`, `settings.ts`, `ws.ts`, `app.ts`, `utils/*`
- **[AUDIT PASS]** All backed by real `ConfigStore`, `LogBuffer`, `EventBus`, `favicon.ts`, and `LiveRuntimeAdapter`.
- **Minor enhancement in `config.ts:44-49` (`POST /api/v1/config/validate`):** When Gate is running and API is connected, optionally invoke `rpc.validateConfig(body.yaml)` as an additional cross-check (without breaking validation when Gate is stopped).

---

## Section 3: `web` Remediation Checklist

### 3.1 `web/src/lib/api.ts`
- **[DELETE / L319-323]** Remove `simulateLogBurst()`.

### 3.2 `web/src/components/Layout.tsx`
- **[REMOVE HARDCODED VERSION / L151-153]**
  - Currently: `{status?.gateVersion || 'v0.84'}`.
  - Fix: Only render the version pill when `status?.gateVersion` is non-empty (or show `—` when unknown).
- **[REMOVE DEMO MODE UI / L290, L299-300, L382-398]**
  - Footer Gate API status (L286-309): Remove `status?.panelMode === 'demo'` / `t('gateApi.demo')` branch; show `'—'` instead of hardcoded `'8080'` when `status` is null.
  - Top bar badge (L382-398): Replace `Live Mode` / `Demo Mode` badge with:
    - If `status?.runtimeMode === 'external'` → cyan/blue badge `External API`
    - Else if `status && !status.binary.found` → amber/red badge `Gate Not Installed` (links to `/settings?tab=manager`)
    - Else → emerald badge `Managed`
- **[HONEST LIFECYCLE CONTROLS / L415-463]**
  - Disable Start/Stop/Restart buttons when `status?.runtimeMode === 'external'` (with tooltip explaining external Gate lifecycle is managed outside Gate Manager), or disable Start when `status?.runtimeMode === 'managed' && !status.binary.found`.

### 3.3 `web/src/pages/OverviewPage.tsx`
- **[REMOVE DEMO MODE & HARDCODES / L244-275]**
  - L244-246: Replace `Live`/`Demo` badge with `Managed` / `External` badge (and `Binary Missing` badge if applicable).
  - L248: Replace `Minekube Gate {status?.gateVersion || 'v0.84.17'}` → `{status?.gateVersion ? \`Minekube Gate ${status.gateVersion}\` : t('overview.versionUnknown')}`.
  - L264: Replace `status?.bind || '0.0.0.0:25565'` → `status?.bind || '—'`.
  - L270-274: Remove `status?.panelMode === 'demo' ? t('overview.simulatedPid')` (`SIMULATED`) completely! Show `status?.pid ? \`#${status.pid}\` : status?.runtimeMode === 'external' ? t('runtime.external') : '—'`.
- **[ADD ONBOARDING / SETUP BANNER]**
  - When `status?.runtimeMode === 'managed' && !status.binary.found`, render a clear `Banner` at the top of Overview explaining Gate binary is not installed, with a direct CTA button to `/settings?tab=manager` (to install/locate binary or switch to External API mode).
- **[FIX MISLEADING KPIs & CHARTS / L375-685]**
  - **KPI 1 (L393, L400):** Don't hardcode `?? 1000` before status loads; show `—` if undefined.
  - **KPI 2 (L405-433, Traffic & Connections):** When `ingressBytesPerSec === null || egressBytesPerSec === null`, display `N/A` / `—` and an honest subtitle (`t('overview.kpi.telemetryUnavailable')`, e.g. `"Stock Gate API does not expose byte throughput"`), NOT `0 B/s` / `0.0 conn/s`.
  - **KPI 3 (L459-473, Backend Health):** When `serversTotal === 0`, do NOT show green `"All backends healthy"` badge — show neutral `"No backends"` badge. When `avgBackendLatencyMs === null`, show `—` instead of `0 ms`.
  - **KPI 4 (L476-498, Runtime Resources):** Show real OS `cpuPercent` and `memoryMB` when non-null; show `—` when `null` (stopped or external). When `goroutines === null`, omit goroutines or show `RAM {mem} MB` honestly instead of `"0 goroutines"`.
  - **Chart 2 (L606-683):** Since stock Gate does not report network KB/s, replace Chart 2 with **Process Resource Usage (CPU % & Memory MB)** backed by real OS process metrics (showing an honest `EmptyState` when stopped or external), OR conditionally render throughput only when non-null!
  - **Backend Health Cards (L752-754, L818-822):** Fix `st === 'offline' ? null : srv.health.latencyMs` → `(st === 'online' || st === 'degraded') ? srv.health.latencyMs : null` so `unknown` backends show `—` instead of green `0 ms` with 5 full signal bars!
- **[DISABLE LIFECYCLE BUTTONS IN EXTERNAL / MISSING-BINARY STATE / L324-370]**
  - Mirror Layout's guards for `external` mode and `!status.binary.found`.

### 3.4 `web/src/pages/ConsolePage.tsx`
- **[REMOVE DEMO LOG BURST / L10, L35, L406-426]**
  - Delete `Sparkles` import, `simulating` state, and the `status?.panelMode === 'demo'` button calling `api.simulateLogBurst()`.
- **[HONEST EMPTY STATE / L328-332]**
  - Differentiate empty log state when `status?.runtimeMode === 'external'` (`"External Gate mode does not stream local stdout/stderr logs"`) vs `status?.runtimeState === 'stopped'` (`"Gate is stopped — start Gate to stream live logs"`) vs filtered empty results.

### 3.5 `web/src/pages/MotdPage.tsx`
- **[REMOVE SILENT CATCH FALLBACK / L364-371]**
  - Remove `catch { setFavicon(resized); }` that silently masks server favicon API validation errors! Surface backend error via `toast.error(...)` and do not show a fake success toast.
- **[REMOVE HARDCODED VERSION & PLAYER COUNT / L824, L830]**
  - L824: `title={versionName || (status?.gateVersion ? \`Gate ${status.gateVersion}\` : 'Gate')}` (remove `'v0.84.17'`).
  - L830: `{status?.summary.onlinePlayers ?? 0}` (remove fake hardcoded `24`!).

### 3.6 `web/src/pages/PlayersPage.tsx`
- **[ADD `GATE_STOPPED` BANNER / L309-346]**
  - Handle `data.unsupportedReason === 'GATE_STOPPED'` with an honest info/warn banner and optional quick-start action (when in `managed` mode) instead of showing red `"Gate HTTP API is unreachable"`.
- **[CLEAN COPY / L347-349, L409, L443, L657]**
  - Update i18n strings (`players.limitedMsgNotice`, `players.msgUnsupportedTooltip`) to remove Demo mode references while keeping `canSendMessage`/`canBroadcast` honestly disabled.

### 3.7 `web/src/pages/RoutingPage.tsx`
- **[FIX `unknown` LATENCY BADGE / L747-749, L1206-1210]**
  - L748: Change `latencyMs={st === 'offline' ? null : srv.health.latencyMs}` → `latencyMs={st === 'online' || st === 'degraded' ? srv.health.latencyMs : null}`.
  - L1206: Change `bh && bh.status !== 'offline'` → `bh && (bh.status === 'online' || bh.status === 'degraded') && bh.latencyMs > 0`.
- **[CLEAN INITIAL PLACEHOLDER / L191]**
  - Change `useState('play.example.com')` to `useState('')` (the input already has `placeholder={t('routing.routeTesterPlaceholder')}`).

### 3.8 `web/src/pages/SettingsPage.tsx`
- **[REPLACE DEMO MODE SWITCHER / L31, L1458-1520]**
  - Replace the 3-card `Auto / Live / Demo` selector with a 2-card **Runtime Connection Mode** selector:
    1. **Managed Local Binary (`managed`)**: Gate Manager launches, monitors, and streams logs from a local `gate` executable.
    2. **External Gate API (`external`)**: Connect to an already-running external Gate instance via its ConnectRPC HTTP API URL (`externalApiBind`).
  - Remove `status?.panelMode === 'live' ? t('runtime.live') : t('runtime.demo')` badge.
  - Add an input field for `manager.externalApiBind` (shown/highlighted in `external` mode, e.g. `localhost:8080` or `http://127.0.0.1:8080`).
  - Hide or clearly disable managed-only binary/process controls when `manager.runtimeMode === 'external'`.
- **[AUTO-DETECT BINARY STATUS ON TAB LOAD / L105-128]**
  - Fetch `api.detectBinary()` (or read `status.binary`) when loading Manager settings so the current binary detection result is immediately visible without requiring a manual click.
- **[FIX HARDCODED SHA-256 TOAST / L281-286]**
  - Check `res.sha256Verified` before showing `"SHA-256 verified"` vs `"installed (checksum file unavailable)"`.
- **[OPTIONAL COMPLETENESS]**
  - Expose `manager.panelApiTokenEnabled` toggle (already backed by `server/src/app.ts:87-105` & `config-store.ts`) in Manager tab so no backend setting is dead/unwired.

### 3.9 `web/src/i18n/en-US.ts` & `web/src/i18n/zh-CN.ts`
- **Remove Demo/Simulated keys:** `runtime.demo`, `runtime.demoTooltip`, `gateApi.demo`, `overview.simulatedPid`, `console.simulateBurst`, `settings.mgr.modeAuto`, `settings.mgr.modeAutoDesc`, `settings.mgr.modeLive`, `settings.mgr.modeLiveDesc`, `settings.mgr.modeDemo`, `settings.mgr.modeDemoDesc`, `settings.mgr.effectiveMode`.
- **Add/Update honest production keys:**
  - `runtime.managed`, `runtime.managedTooltip`, `runtime.external`, `runtime.externalTooltip`, `runtime.binaryMissing`, `runtime.binaryMissingTooltip`
  - `overview.versionUnknown`, `overview.binaryMissingTitle`, `overview.binaryMissingDesc`, `overview.goToInstall`, `overview.kpi.noBackends`, `overview.kpi.telemetryUnavailable`, `overview.kpi.memoryOnly`, `overview.charts.resourcesTitle`, `overview.charts.cpuSeries`, `overview.charts.memorySeries`, `overview.charts.emptyStopped`
  - `players.gateStoppedTitle`, `players.gateStoppedDesc`
  - Update `players.limitedMsgNotice` and `players.msgUnsupportedTooltip` (remove Demo references)
  - `console.emptyStopped`, `console.emptyExternal`
  - `settings.mgr.modeTitle`, `settings.mgr.modeManaged`, `settings.mgr.modeManagedDesc`, `settings.mgr.modeExternal`, `settings.mgr.modeExternalDesc`, `settings.mgr.externalApiBind`, `settings.mgr.externalApiBindHint`, `settings.mgr.installSuccessVerified`, `settings.mgr.installSuccessUnverified`
  - Update `settings.mgr.installVersion` to remove stale hardcoded version expectation (or mark clearly as example).

---

## Section 4: Test Strategy & Real End-to-End Verification Plan

### 4.1 Test Mocks to Preserve & Refactor (Strictly inside `**/__tests__/**`)
1. **`packages/shared/src/__tests__/{diff,motd,validator}.test.ts`** — **PRESERVE** (unit tests for pure validation/diff/MOTD logic).
2. **`server/src/__tests__/ws-and-slp.test.ts`**:
   - **PRESERVE** the ephemeral TCP Minecraft SLP mock server (`net.createServer` on `127.0.0.1:0`) testing real `probeMinecraftServer()` VarInt handshake + Ping/Pong, and the `parseZapLine()` unit test.
   - **REFACTOR** WebSocket tests to use an in-test ephemeral ConnectRPC HTTP mock server (`http.createServer` implementing `minekube.gate.v1.GateService/*`) with `runtimeMode: 'external'` (and direct `logBuffer.emit` / real API calls), removing all reliance on `DemoRuntimeAdapter`.
3. **`server/src/__tests__/api.test.ts`**:
   - **REFACTOR** to eliminate `Demo Mode` assumptions:
     - **Suite A (Managed mode without binary):** Verify `runtimeMode: 'managed'`, `binary.found === false`, `runtimeState === 'stopped'`, `gateVersion === null`, `pid === null`, `POST /api/v1/runtime/start` returns `503 BINARY_NOT_FOUND`, `GET /api/v1/players` returns `supported: false, unsupportedReason: 'GATE_STOPPED'`, `POST /api/v1/logs/simulate` returns `404 NOT_FOUND`, `POST /api/v1/ping` against a closed port honestly returns `status: 'offline'`.
     - **Suite B (External mode against in-test ConnectRPC mock server + in-test TCP SLP mock server):** Verify real `GateRpcClient` calls (`GetStatus`, `ListPlayers`, `ListServers`, `RegisterServer`, `UnregisterServer`, `ConnectPlayer`, `DisconnectPlayer`, `GetConfig`, `ApplyConfig`), verify `sendMessage` & `broadcast` return `501 UNSUPPORTED_IN_MODE`, verify config CRUD, MOTD, favicon resize, backups, rollback, secret masking, and real SLP ping returning `'online'`.

### 4.2 Real End-to-End (E2E) Verification Against Actual `gate.exe`
`.\data\bin\gate.exe` is present on the host. Perform real E2E verification (automated test + live browser/API walkthrough):
1. **Binary Detection & Lifecycle:** Detect real `data/bin/gate.exe` version (`--version`) → `POST /api/v1/runtime/start` → verify real OS PID (`pid > 0`), `runtimeState === 'running'`, `gateApi.connected === true`, real `gateVersion`, real non-null OS `memoryMB > 0` and `cpuPercent >= 0`, and real Zap logs streaming on `/api/v1/ws/logs`.
2. **Real ConnectRPC & SLP Operations:**
   - `POST /api/v1/ping` against Gate's real `config.bind` port (`127.0.0.1:<port>`) → real Minecraft SLP response returning Gate's actual configured MOTD, protocol, and latency (`>= 1ms`).
   - `GET /api/v1/players` → `supported: true`, `players: []` (honest 0 players), `capabilities: { canList: true, canTransfer: true, canKick: true, canSendMessage: false, canBroadcast: false }`.
   - `POST /api/v1/servers` & `DELETE /api/v1/servers/:name` → live `RegisterServer` / `UnregisterServer` RPC against real Gate verified via `ListServers`.
   - Switch to Lite mode → restart real Gate → update Lite routes → verify zero-downtime `ApplyConfig` hot-reload against real Gate.
   - `POST /api/v1/runtime/stop` → verify real OS process terminates cleanly, `runtimeState === 'stopped'`, `pid === null`, `gateApi.connected === false`.
3. **Full Workspace Build & Checks:**
   - `npm run typecheck` across `packages/shared`, `server`, `web` (0 errors).
   - `npm run build` across all 3 workspaces (0 errors).
   - `npm test` (100% pass).
   - Browser smoke test of all 7 pages (`/`, `/routing`, `/players`, `/motd`, `/console`, `/config`, `/settings`) confirming zero console errors, zero demo/mock artifacts, and real live Gate telemetry.
