# Live Minekube Gate v0.84.17 Protocol & Runtime Probe Report

**Environment**: Windows (amd64), Node.js / `tsx`, live official `minekube/gate` binary  
**Probe Date**: 2026-12-24  
**Scope**: Real binary verification, ConnectRPC API schema verification (Classic & Lite modes), Minecraft Java SLP TCP probe verification, Zap stderr log parsing verification, and Windows child-process lifecycle verification against `server/src/`.

---

## 1. Official Binary Download & Verification

| Item | Observed Value |
| --- | --- |
| GitHub Release Tag | `v0.84.17` (`https://api.github.com/repos/minekube/gate/releases/latest`) |
| Asset | `gate_0.84.17_windows_amd64.exe` (27,399,680 bytes) |
| Expected SHA-256 (`checksums.txt`) | `0ce14305d99e04b77f501bb13270c39b4b23cf909d67ccfa1ee69a5ab22eae09` |
| Actual SHA-256 | `0ce14305d99e04b77f501bb13270c39b4b23cf909d67ccfa1ee69a5ab22eae09` (**MATCH**) |
| Installed Binary Path | `.\data\bin\gate.exe` |
| `gate.exe --version` stdout | `gate version 0.84.17` (exit code `0`) |
| `detectGateBinary()` result | `{ found: true, path: "./data/bin/gate.exe", version: "v0.84.17", os: "windows", arch: "amd64", error: "" }` |

### CLI Flags Confirmed (`gate.exe --help`)
- `-c, --config <path>` (default `./config.yml`)
- `-d, --debug` (sets logging verbosity to `127`)
- `-v, --verbosity <int>` (default `0`)
- `-V, --version`
- `--no-auto-reload`
- `--init-config`
- Subcommand `gate.exe config` outputs full default YAML.

### Default Config Compatibility (`DEFAULT_GATE_CONFIG_YAML`)
Booting `gate.exe -c <path>` with `packages/shared/src/default-config.ts` (`DEFAULT_GATE_CONFIG_YAML`, with non-conflicting bind ports `127.0.0.1:25595` and `127.0.0.1:18080`) succeeded with **zero startup warnings and zero errors**, registered all 4 servers (`lobby`, `survival`, `creative`, `minigames`), and passed live `ValidateConfig` with HTTP 200 `{}`.

---

## 2. Executive Summary of Mismatches & Bugs Found in `server/src/`

| # | Severity | File & Lines | Bug / Mismatch Observed Against Real Gate v0.84.17 | Exact Fix Required |
| --- | --- | --- | --- | --- |
| **1** | **CRITICAL** | `server/src/services/gate-rpc-client.ts:154-164`<br>`server/src/adapters/live-adapter.ts:503-511` | **Lite-mode hot-reload via `ApplyConfig` ALWAYS FAILS with HTTP 400 `failed_precondition`**, AND `persist: true` would destroy user comments in `config.yml`. Passing full `raw.yaml` as `config` fails because `raw.yaml` omits Gate's runtime-injected default fields (`status.favicon` PNG, `bedrock`, `connect`, `offlineModeUsernameBlacklist*`, etc.), causing Gate's diff check to report `"configuration contains restart-required changes; only Java Lite routes can be reloaded"`. | Add optional `mergePatch?: string` to `GateRpcClient.applyConfig()` (supporting `mergePatch` or `config`). In `live-adapter.ts:503-511`, send `mergePatch: JSON.stringify({ config: { lite: { routes: raw.parsed.config?.lite?.routes ?? [] } } })` with **`persist: false`** (since `ConfigStore` already atomically wrote comment-preserving `config.yml` to disk). |
| **2** | **HIGH** | `server/src/services/log-buffer.ts:76-112` | **Tab-separated Zap log parser misparses EVERY real Gate stderr line** because Gate enables Zap caller logging (`gate/root.go:172`, `proxy/proxy.go:771`):<br>• Root logger lines (`4-5` tab columns, no logger name): `gate/root.go:172` is put into `entry.logger` instead of `defaultLogger` (`"gate"`).<br>• Named logger lines (`5-6` tab columns): `proxy/proxy.go:771\t` is left prefixed inside `entry.message` (e.g. `"proxy/proxy.go:771\tlistening for connections"`). | Detect Go caller tokens (`/^[a-zA-Z0-9_./-]+\.go:\d+$/`) in `parts[2]` (root logger -> keep `logger = defaultLogger`, drop/extract caller) and `parts[3]` (named logger -> `logger = parts[2]`, drop/extract caller from `tailParts[0]`) so `entry.logger` and `entry.message` are clean. |
| **3** | **HIGH** | `server/src/services/log-buffer.ts:15-23` | **`--debug` trace lines emit `LEVEL(-2)` (and `LEVEL(-N)`), which `normalizeLevel()` misclassifies as `'INFO'`** instead of `'DEBUG'`. (Zap `logr` V(2)+ emits `\x1b[31mLEVEL(-2)\x1b[0m`.) | In `normalizeLevel()`, treat `/^LEVEL\(-\d+\)$/` as `'DEBUG'`. |
| **4** | **MEDIUM** | `server/src/adapters/live-adapter.ts:415-432` | **On Windows, `taskkill /PID <pid> /T` (without `/F`) ALWAYS fails with exit code 128** because headless `gate.exe` (`windowsHide: true`) spawns a `conhost.exe` child and has no GUI window (`Reason: This process can only be terminated forcefully (with /F option)`). It then falls into `.catch(() => proc.kill('SIGTERM'))`, which actually kills `gate.exe` in ~83ms via `TerminateProcess` (returning `code: null, signal: 'SIGTERM'`), meaning `stop()` works only by accident via the fallback and pays an unnecessary failed `taskkill` spawn (~100-300ms) every stop. | On Windows, avoid the always-failing non-`/F` `taskkill` call (or note that `proc.kill('SIGTERM')` terminates `gate.exe` and its attached `conhost.exe` cleanly in ~83ms, with `taskkill /PID <pid> /T /F` as timeout fallback). Also ensure `intentionalStop` keeps `runtimeState = 'stopped'` when `exit` fires with `code: null, signal: 'SIGTERM'` (currently handled on line 312). |
| **5** | **LOW** | `server/src/services/gate-rpc-client.ts:44-47` | **`GateRpcValidateConfigResponse` declares `errors?: string[]`, which real Gate NEVER returns.** Real Gate returns HTTP 200 `{}` (or `{"warnings":[...]}`) when valid, and throws HTTP 400 `invalid_argument` (semantic error) or HTTP 500 `unknown` (YAML syntax error) as a ConnectRPC error (`GateRpcError`). | Remove/deprecate `errors?: string[]` from `GateRpcValidateConfigResponse` (or document that validation errors are thrown as `GateRpcError` with `code: 'invalid_argument' | 'unknown'`). |
| **6** | **LOW** | `server/src/adapters/live-adapter.ts:163` | **`gateVersion` flips format from `"v0.84.17"` to `"0.84.17"` once API connects.** `binary-manager.ts:49` normalizes `--version` (`gate version 0.84.17`) to `"v0.84.17"`, whereas live `GetStatus` returns `"version": "0.84.17"` (no leading `v`). | Normalize `st.version` in `live-adapter.ts:163`: `this.gateVersion = st.version.startsWith('v') ? st.version : \`v${st.version}\``. |
| **7** | **INFO** | `server/src/services/gate-rpc-client.ts:85-88` | **ConnectRPC headers**: Gate accepts plain HTTP/1.1 `POST` with `Content-Type: application/json` (even without `Connect-Protocol-Version: 1` or `Accept: application/json`), responds with `Content-Type: application/json` and `Content-Encoding: gzip` on HTTP 200 responses (Node `fetch` transparently decompresses gzip). Unimplemented RPCs (e.g. `SendMessage`) return HTTP 404 plain text `"404 page not found\n"` (not JSON), which `GateRpcClient.call()` already handles gracefully via fallback `code: "http_404"`. | Optionally include `'Connect-Protocol-Version': '1'` header for strict ConnectRPC compliance (verified accepted identically by Gate v0.84.17). |

---

## 3. Live ConnectRPC Endpoint Verification (`http://127.0.0.1:18080`)

All requests used `POST /minekube.gate.v1.GateService/<Method>` with `Content-Type: application/json` and `Accept: application/json`.

### 3.1 Classic Proxy Mode (`config.lite.enabled: false`)

| Endpoint | Request Body | HTTP | Live Raw Response | Match vs `gate-rpc-client.ts` |
| --- | --- | --- | --- | --- |
| `GetStatus` | `{}` | `200` | `{"version":"0.84.17", "mode":"PROXY_MODE_CLASSIC", "classic":{"servers":2}}` | **OK** (Note: proto3 omits `classic.players` when `0`; `version` has no `v` prefix) |
| `GetStatus` (`Connect-Protocol-Version: 1`) | `{}` | `200` | `{"version":"0.84.17", "mode":"PROXY_MODE_CLASSIC", "classic":{"servers":2}}` | **OK** (Identical) |
| `ListServers` (initial) | `{}` | `200` | `{"servers":[{"name":"lobby", "address":"127.0.0.1:25596"}, {"name":"survival", "address":"127.0.0.1:25597"}]}` | **OK** (Proto3 omits `players` on each server when `0`) |
| `ListPlayers` (all) | `{}` | `200` | `{}` | **OK** (Proto3 omits empty `players` array) |
| `ListPlayers` (by server) | `{"servers":["lobby"]}` | `200` | `{}` | **OK** |
| `ListPlayers` (unknown server) | `{"servers":["nonexistent"]}` | `200` | `{}` | **OK** (Does not error) |
| `RegisterServer` (new) | `{"name":"probe1","address":"127.0.0.1:25598"}` | `200` | `{}` | **OK** |
| `RegisterServer` (duplicate) | `{"name":"probe1","address":"127.0.0.1:25598"}` | `409` | `{"code":"already_exists","message":"server \"probe1\" already exists"}` | **OK** (`GateRpcError`) |
| `RegisterServer` (invalid addr) | `{"name":"bad1","address":"not-a-valid-addr"}` | `400` | `{"code":"invalid_argument","message":"invalid server info: invalid address: address not-a-valid-addr: missing port in address"}` | **OK** (`GateRpcError`) |
| `ListServers` (after register) | `{}` | `200` | `{"servers":[{"name":"probe1", "address":"127.0.0.1:25598"}, {"name":"lobby", "address":"127.0.0.1:25596"}, {"name":"survival", "address":"127.0.0.1:25597"}]}` | **OK** |
| `UnregisterServer` (existing) | `{"name":"probe1"}` | `200` | `{}` | **OK** |
| `UnregisterServer` (missing) | `{"name":"doesnotexist"}` | `404` | `{"code":"not_found","message":"server not found by name"}` | **OK** (`GateRpcError`) |
| `ConnectPlayer` (missing) | `{"player":"00000000-0000-0000-0000-000000000000","server":"lobby"}` | `404` | `{"code":"not_found","message":"player not found"}` | **OK** (`GateRpcError`) |
| `DisconnectPlayer` (missing) | `{"player":"00000000-0000-0000-0000-000000000000","reason":"probe kick"}` | `404` | `{"code":"not_found","message":"player not found"}` | **OK** (`GateRpcError`) |
| `GetConfig` | `{}` | `200` | `{"payload":"config:\n    bind: 127.0.0.1:25595\n...", "version":"d35f4a03fad47ed35563981d7853f1804d63ef2eae89c001ed7d02c7345ae6fa"}` | **OK** (`payload` is Gate's full normalized YAML with all defaults expanded; `version` is 64-hex SHA-256) |
| `ValidateConfig` (valid) | `{"config":"<valid yaml>"}` | `200` | `{}` | **OK** |
| `ValidateConfig` (wrong field `payload`) | `{"payload":"<valid yaml>"}` | `500` | `{"code":"unknown","message":"invalid YAML/JSON: EOF"}` | Confirms request key is `config`, NOT `payload` |
| `ValidateConfig` (bad YAML) | `{"config":"config:\n  bind: [broken"}` | `500` | `{"code":"unknown","message":"invalid YAML/JSON: yaml: line 1: did not find expected ',' or ']'" }` | **MISMATCH** (Throws HTTP 500 `GateRpcError`, not `{errors:[...]}`) |
| `ValidateConfig` (semantic error) | `{"config":"<try missing_server>"}` | `400` | `{"code":"invalid_argument","message":"config validation failed: java: Fallback/try server \"missing_server\" must be registered under servers"}` | **MISMATCH** (Throws HTTP 400 `GateRpcError`, not `{errors:[...]}`) |
| `ApplyConfig` (stale `ifMatch`) | `{"config":"...","persist":false,"ifMatch":"wrong-version-tag"}` | `400` | `{"code":"failed_precondition","message":"configuration version does not match"}` | **OK** |
| `ApplyConfig` (Classic MOTD change) | `{"config":"...","persist":false,"ifMatch":"<live>"}` | `400` | `{"code":"failed_precondition","message":"configuration contains restart-required changes; only Java Lite routes can be reloaded"}` | Confirms Classic non-Lite changes cannot hot-reload via `ApplyConfig` |
| `ApplyConfig` (missing `config`/`mergePatch`) | `{"payload":"...","persist":false}` | `400` | `{"code":"invalid_argument","message":"config or merge_patch is required"}` | **KEY DISCOVERY**: `ApplyConfigRequest` supports `mergePatch` (proto `merge_patch`)! |
| `SendMessage` (unimplemented) | `{}` | `404` | `404 page not found\n` (text/plain) | Confirms stock Gate v0.84.17 has NO `SendMessage` RPC |

---

### 3.2 Lite Reverse Proxy Mode (`config.lite.enabled: true`)

| Endpoint | Request Body | HTTP | Live Raw Response | Notes |
| --- | --- | --- | --- | --- |
| `GetStatus` | `{}` | `200` | `{"version":"0.84.17", "mode":"PROXY_MODE_LITE", "lite":{"routes":1}}` | Proto3 omits `lite.connections` when `0` |
| `ListServers` | `{}` | `200` | `{}` | Does NOT error in Lite mode |
| `ListPlayers` | `{}` | `200` | `{}` | Does NOT error in Lite mode |
| `RegisterServer` | `{"name":"test","address":"127.0.0.1:25599"}` | `200` | `{}` | Succeeds in Lite mode (logs `registered new server`) |
| `UnregisterServer` | `{"name":"test"}` | `200` | `{}` | Succeeds in Lite mode |
| `ValidateConfig` (Lite) | `{"config":"<lite yaml>"}` | `200` | `{"warnings":["java: Lite mode ignores onlineMode: ...", "java: Lite mode ignores compression: ..."]}` | Warnings returned as `warnings: string[]` |
| `ApplyConfig` (full disk YAML with only `lite.routes` changed) | `{"config":"<disk yaml>","persist":false,"ifMatch":"<ver>"}` | **`400`** | `{"code":"failed_precondition","message":"configuration contains restart-required changes; only Java Lite routes can be reloaded"}` | **CRITICAL BUG IN `live-adapter.ts:505`!** Disk YAML lacks Gate's runtime-expanded default fields (`favicon`, `bedrock`, `connect`, etc.), so Gate rejects it as restart-required! |
| `ApplyConfig` (edited `GetConfig().payload`) | `{"config":"<GetConfig payload with routes edited>","persist":false,"ifMatch":"<ver>"}` | `200` | `{"warnings":["java: Lite mode ignores servers, try and forcedHosts: ..."], "version":"2eb4247de4..."}` | Works, but requires parsing/editing Gate's bloated 200-line normalized payload |
| **`ApplyConfig` (`mergePatch` JSON)** | `{"mergePatch":"{\"config\":{\"lite\":{\"routes\":[...]}}}","persist":false,"ifMatch":"<ver>"}` | **`200`** | `{"warnings":[...], "version":"5c66ace61e..."}` (or `{"version":"f143f3153e..."}` if no warnings) | **WORKS 100%!** Zero-downtime reload (`java: lite ping cache was reset`), `GetStatus().lite.routes` updates immediately (`1 -> 2`), works on both full and minimal configs! |

#### Important Gate v0.84.17 Quirks Observed in Lite Mode
1. **Omitted duration bug in Gate v0.84.17 `GetConfig()`**: When `config.yml` omits `connectionTimeout`, `readTimeout`, `writeTimeout`, or `packetLimiter.interval`, Gate v0.84.17's `GetConfig` serializes them as `1388h53m20s` / `8333h20m0s` / `2777h46m40s` / `1944h26m40s`. Using `ApplyConfig({ mergePatch: ... })` completely avoids this issue!
2. **`persist: true` overwrites `config.yml` with unformatted expanded defaults**: When `ApplyConfig` was called with `persist: true`, Gate replaced the clean commented `config.yml` on disk with a 200-line 4-space-indented YAML containing a 3KB default base64 `favicon` and all internal defaults (`bedrock`, `connect.service`, `offlineModeUsernameBlacklistReason`, etc.). Since Gate Manager's `ConfigStore` already persists comment-preserving `config.yml` via `yaml.parseDocument()`, `live-adapter.ts` MUST pass `persist: false` to `ApplyConfig`!

---

## 4. Live Minecraft SLP TCP Ping Verification (`127.0.0.1:25595`)

Verified both raw SLP TCP handshake/status/ping-pong and the actual `probeMinecraftServer()` function in `server/src/services/slp-prober.ts`:

### 4.1 Classic Mode (`probeMinecraftServer({ address: '127.0.0.1:25595' })`)
- **Result**: **PASS (100% working)**
- **Pong received**: `true` (RTT `1ms`)
- **Protocols tested**: `769` (1.21.4 — returns hex colors `#55ffff`), `765` (1.20.4 — returns hex colors), `47` (1.8 — returns legacy named colors `aqua`, `dark_gray`). All 3 returned full Status Response + Pong!
- **Actual `probeMinecraftServer()` output**:
```json
{
  "address": "127.0.0.1:25595",
  "status": "online",
  "latencyMs": 1,
  "versionName": "Gate 1.7.2-1.7.5-26.4",
  "protocol": 769,
  "onlinePlayers": 0,
  "maxPlayers": 1000,
  "motd": "Gate Network | 1.20 - 1.21.4\nSurvival • Creative • Minigames — Minekube Gate",
  "motdRaw": {
    "extra": [
      { "color": "#55ffff", "extra": [{ "bold": true, "text": "Gate Network " }], "text": "" },
      { "color": "#555555", "text": "| " },
      { "color": "#ffffff", "text": "1.20 - 1.21.4\n" }
    ],
    "text": ""
  },
  "favicon": "data:image/png;base64,...",
  "checkedAt": "2026-12-24T09:13:06.936Z",
  "error": ""
}
```
- `flattenMcDescription()` recursively flattens Gate's nested `description.extra[].extra[].text` component tree cleanly!

### 4.2 Lite Mode SLP (`127.0.0.1:25595`)
- **Matching `virtualHost: "play.example.com"`** (with unreachable backend -> Gate returns route's `fallback` MOTD):
  - **PASS**: `pongReceived: true`, `latencyMs: 1`, `version: { protocol: -1, name: "Maintenance" }`, `players: { online: 0, max: 0 }`, `description: "Server is currently under maintenance\nPlease check back soon!"`.
- **Unmatched `virtualHost: "unknown.invalid"`**:
  - Gate immediately closes the TCP socket (`endedEarly: true`, `tcpConnected: true`, no status packet). `slp-prober.ts` handles this cleanly via `socket.once('end')` -> `status: 'degraded', error: 'Connection closed before SLP response'`.

---

## 5. Real Stdout / Stderr Log Capture & `parseZapLine()` Audit

### 5.1 Stream Behavior
- **`stdout`**: Completely empty during normal and `--debug` runs (all Gate Zap logs go to **`stderr`**).
- **`stderr`**: Tab-separated Uber Zap console format with ANSI SGR color codes around the level field (`\u001b[34mINFO\u001b[0m`, `\u001b[35mDEBUG\u001b[0m`, `\u001b[31mLEVEL(-2)\u001b[0m`) and **always includes a Go source caller column** (`pkg/file.go:line`).

### 5.2 Real Captured Lines vs Current `parseZapLine()` Output (`server/src/services/log-buffer.ts`)

1. **Root logger line (5 tab columns: `ts \t LEVEL \t caller \t msg \t json`)**:
   - **Raw**: `2026-12-24T17:10:40.105+0800\t\u001b[34mINFO\u001b[0m\tgate/root.go:172\tstarting Gate proxy\t{"version": "0.84.17"}`
   - **Current `parseZapLine()` output (BUG)**:
     ```json
     {
       "timestamp": "2026-12-24T17:10:40.105+0800",
       "level": "INFO",
       "logger": "gate/root.go:172",
       "message": "starting Gate proxy",
       "fields": { "version": "0.84.17" }
     }
     ```
     `logger` is polluted with caller `gate/root.go:172` instead of `"gate"`.

2. **Named logger line (6 tab columns: `ts \t LEVEL \t logger \t caller \t msg \t json`)**:
   - **Raw**: `2026-12-24T17:10:40.135+0800\t\u001b[34mINFO\u001b[0m\tjava\tproxy/proxy.go:771\tlistening for connections\t{"addr": "127.0.0.1:25595"}`
   - **Current `parseZapLine()` output (BUG)**:
     ```json
     {
       "timestamp": "2026-12-24T17:10:40.135+0800",
       "level": "INFO",
       "logger": "java",
       "message": "proxy/proxy.go:771\tlistening for connections",
       "fields": { "addr": "127.0.0.1:25595" }
     }
     ```
     `message` is polluted with `"proxy/proxy.go:771\t"`!

3. **`--debug` verbosity `LEVEL(-2)` line**:
   - **Raw**: `2026-12-24T17:10:44.324+0800\t\u001b[31mLEVEL(-2)\u001b[0m\tjava.client.decoder\tcodec/decoder.go:139\tdecoded packet\t{"context": "..."}`
   - **Current `parseZapLine()` output (DOUBLE BUG)**:
     ```json
     {
       "timestamp": "2026-12-24T17:10:44.324+0800",
       "level": "INFO",
       "logger": "java.client.decoder",
       "message": "codec/decoder.go:139\tdecoded packet",
       "fields": { "context": "..." }
     }
     ```
     `level` is misclassified as `"INFO"` instead of `"DEBUG"`, AND `message` is polluted with `"codec/decoder.go:139\t"`!

### 5.3 Exact Fix for `server/src/services/log-buffer.ts`
```ts
const GO_CALLER_RE = /^[a-zA-Z0-9_./-]+\.go:\d+$/;

function normalizeLevel(raw: string | undefined): LogLevel {
  const upper = (raw ?? 'INFO').toUpperCase();
  if (upper === 'DEBUG' || /^LEVEL\(-\d+\)$/.test(upper)) return 'DEBUG';
  if (upper === 'WARN' || upper === 'WARNING') return 'WARN';
  if (upper === 'ERROR' || upper === 'DPANIC' || upper === 'PANIC' || upper === 'FATAL') {
    return 'ERROR';
  }
  return 'INFO';
}
```
And inside branch `2. Tab-separated Zap console format`:
```ts
const tailParts = parts.slice(2).map((p) => p.trim());
// Pop trailing JSON fields object if present
const last = tailParts[tailParts.length - 1] ?? '';
if (last.startsWith('{') && last.endsWith('}')) {
  try {
    const parsedFields = JSON.parse(last) as Record<string, unknown>;
    if (parsedFields && typeof parsedFields === 'object' && !Array.isArray(parsedFields)) {
      fields = parsedFields;
      tailParts.pop();
    }
  } catch { /* keep as message */ }
}
// Now tailParts is one of:
// [message]
// [caller, message]
// [logger, message]
// [logger, caller, message]
if (tailParts.length >= 2 && GO_CALLER_RE.test(tailParts[0])) {
  // Root logger line with caller (e.g. gate/root.go:172)
  tailParts.shift();
} else if (tailParts.length >= 3 && GO_CALLER_RE.test(tailParts[1])) {
  // Named logger + caller (e.g. java, proxy/proxy.go:771)
  logger = tailParts.shift() || defaultLogger;
  tailParts.shift(); // drop caller
} else if (tailParts.length >= 2) {
  // Named logger without caller (e.g. synthetic/custom Zap config)
  logger = tailParts.shift() || defaultLogger;
}
message = tailParts.join('\t').trim();
```

---

## 6. Windows Process Lifecycle & Clean Termination Verification

### 6.1 Observed Process Tree
When spawned via `child_process.spawn(gateBin, ['-c', cfgPath], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })`:
- Parent: `gate.exe` (e.g. PID `58232`)
- Child: `conhost.exe` (`\??\C:\WINDOWS\system32\conhost.exe 0x4`, e.g. PID `55500`) — created automatically by Windows for console executables.

### 6.2 Termination Method Comparison on Windows

| Method | Observed Result | Duration | Exit Event | Orphaned Processes |
| --- | --- | --- | --- | --- |
| `taskkill /PID <pid> /T` (no `/F`) | **FAILS (exit code 128)**: `ERROR: The process with PID <conhost> (child process of PID <gate>) could not be terminated. Reason: This process can only be terminated forcefully (with /F option).` | ~300ms (failed command, process stays alive!) | None until fallback kills it | N/A |
| `child.kill('SIGTERM')` (Node.js `uv_process_kill` -> `TerminateProcess`) | **EXITS IMMEDIATELY** | **83ms** | `code: null, signal: "SIGTERM"` | **0** (`conhost.exe` exits automatically with `gate.exe`) |
| `taskkill /PID <pid> /T /F` | **EXITS CLEANLY** | **~340ms** | `code: 1, signal: null` | **0** (`tasklist /FI "IMAGENAME eq gate.exe"` -> `No tasks are running`) |

### 6.3 Exact Fix for `server/src/adapters/live-adapter.ts:415-432`
On Windows, calling `taskkill /PID <pid> /T` without `/F` will **always** fail with exit code 128 on `gate.exe`. Replace lines 415–421 with:
- On `win32`: call `proc.kill('SIGTERM')` directly (or `taskkill /PID <pid> /T /F`), and keep `taskkill /PID <pid> /T /F` as the timeout force-kill fallback. Both leave **0 orphaned processes**, and skipping the guaranteed-to-fail non-`/F` `taskkill` eliminates a ~300ms wasted shell call on every stop/restart.

---

## 7. Exact Patch Checklist for Backend Fixers

1. **`server/src/services/gate-rpc-client.ts`**:
   - Update `applyConfig` to accept `{ config?: string; mergePatch?: string; persist?: boolean; ifMatch?: string }` and serialize `mergePatch` when provided (and omit `config` when not provided).
   - Remove misleading `errors?: string[]` from `GateRpcValidateConfigResponse` (Gate throws `GateRpcError` on invalid config).
   - Optionally send `'Connect-Protocol-Version': '1'` header.
2. **`server/src/adapters/live-adapter.ts`**:
   - Lines `503-511`: For Lite route hot-reload, call `rpc.applyConfig({ mergePatch: JSON.stringify({ config: { lite: { routes: raw.parsed.config?.lite?.routes ?? [] } } }), persist: false, ifMatch: liveCfg.version })`.
   - Line `163`: Normalize `st.version` with leading `v` (`st.version.startsWith('v') ? st.version : \`v${st.version}\``) so `gateVersion` doesn't flip between `"v0.84.17"` and `"0.84.17"`.
   - Lines `415-432`: On `win32`, skip the always-failing `taskkill /PID <pid> /T` (without `/F`) and use `proc.kill('SIGTERM')` with `taskkill /PID <pid> /T /F` fallback.
3. **`server/src/services/log-buffer.ts`**:
   - Update `normalizeLevel()` to classify `LEVEL(-N)` as `'DEBUG'`.
   - Update tab-separated `parseZapLine()` to recognize and strip Go caller tokens (`*.go:<line>`) for both root-logger and named-logger Gate stderr lines.

---

## 8. Cleanup Status

- `.\data\probe-test\` — **Deleted** (`Test-Path` = `False`).
- `.\data\bin\gate.exe` — **Retained** (verified `v0.84.17`, SHA-256 matched, ready for E2E live testing).
- Orphaned `gate.exe` processes — **None** (`tasklist /FI "IMAGENAME eq gate.exe"` -> `INFO: No tasks are running which match the specified criteria.`).
