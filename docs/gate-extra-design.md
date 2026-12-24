# Gate Extra Multi-Listener Architecture & Technical Design

> **Fork location**: `../Gate-Extra` (branch `feat/multi-listener`, forked from `minekube/gate` `v0.84.17`)  
> **Compiled binary**: `.\data\bin\gate-extra.exe` (`v0.84.17-extra`)  
> **Portable Go toolchain**: `.\data\tools\go` (`go1.27.5 windows/amd64`, gitignored under `data/`)

---

## 1. Stock Minekube Gate (`v0.84.17`) Native Multi-Listener Findings

Direct Go source inspection of `minekube/gate` `v0.84.17` proves that **stock Gate does NOT natively support multiple independent TCP listening ports**:

| Source File | Finding |
| :--- | :--- |
| `pkg/edition/java/config/config.go` (`Config.Bind`) | Single scalar string `bind` (default `"0.0.0.0:25565"`). No slice/list of bind addresses. |
| `pkg/edition/java/proxy/proxy.go` (`Proxy.Start`) | Calls `_ = listen(p.config().Bind)` exactly once inside `errgroup.WithContext(ctx)`. No dynamic listener map, no add/remove lifecycle. |
| `pkg/edition/java/lite/config/config.go` (`lite.Route`) | Lite routes only dispatch by Minecraft Handshake `ServerAddress` (`host: SingleOrMulti[string]`) on the single `config.bind` socket. No `listen`, `id`, `name`, or `enabled` fields. |
| `pkg/gate/gate.go` (`ApplyLiveConfig`) & `pkg/edition/java/proxy/proxy.go` | Rejects any live reload outside `config.lite.routes` (and requires `config.lite.enabled: true`). Modifying `config.bind` returns `unsupported` (`FailedPrecondition: restart-required`). |
| `pkg/internal/api/config.go` & `pkg/gate/config/config.go` | Stock defaults are `api.bind = "localhost:8080"` and `healthService.bind = "0.0.0.0:9090"`. Moving `api.bind` to `127.0.0.1:9090` collides with stock `healthService.bind` unless `healthService.bind` is also shifted to `127.0.0.1:9091`. |

---

## 2. Gate Extra Enhancements (`feat/multi-listener`)

### 2.1 Loopback-Only Control-Plane Defaults (Zero Port 9090 Collision)

- `pkg/internal/api/config.go`: `DefaultConfig.Bind` changed from `"localhost:8080"` to `"127.0.0.1:9090"` (loopback-only).
- `pkg/gate/config/config.go`: `DefaultConfig.HealthService.Bind` changed from `"0.0.0.0:9090"` to `"127.0.0.1:9091"`.
- Root `Config.Validate()` checks for bind overlaps between enabled `api.bind`, `healthService.bind`, `config.bind`, and `extra.listeners`.

### 2.2 Multi-Listener YAML / JSON Configuration Contract

Gate Extra adds a top-level `extra` section (sibling of `config:`, `api:`, `healthService:`, `connect:`) supported by strict YAML/JSON decoding (`decodeConfigStrict`), ConnectRPC `GetConfig` / `ValidateConfig` / `ApplyConfig` (both full YAML and JSON Merge Patch), and file-watcher auto-reload:

```yaml
config:
  bind: 0.0.0.0:25565
  lite:
    enabled: false

api:
  enabled: true
  bind: 127.0.0.1:9090

healthService:
  enabled: false
  bind: 127.0.0.1:9091

extra:
  listeners:
    # Multi-port independent forwarding (dedicated TCP socket on :25566)
    - id: survival-direct
      name: Survival Direct
      enabled: true
      listen: 0.0.0.0:25566
      hosts:
        - "*"
      backend:
        - 127.0.0.1:25571
      strategy: sequential
      proxyProtocol: false
      tcpShieldRealIP: false
      modifyVirtualHost: false
      cachePingTTL: 10s
      fallback:
        motd: "§cSurvival server is offline"
        version:
          name: "Gate Extra"
          protocol: 765

    # Single-port multi-domain routing (lines sharing :25567 share ONE TCP socket)
    - id: hub-exact
      name: Hub Exact Domain
      enabled: true
      listen: 0.0.0.0:25567
      hosts:
        - hub.example.com
      backend: 127.0.0.1:25572

    - id: sub-wildcard
      name: Subdomain Wildcard
      enabled: true
      listen: 0.0.0.0:25567
      hosts:
        - "*.example.com"
      backend:
        - 127.0.0.1:25573
        - 127.0.0.1:25574
      strategy: round-robin
```

#### Field Reference (`pkg/edition/java/config/extra.go`)

| Field | Type | Required | Behavior |
| :--- | :--- | :--- | :--- |
| `id` | `string` | Recommended | Unique line identifier (case-insensitive). |
| `name` | `string` | Recommended | Human-readable label (warns if empty). |
| `enabled` | `bool` | Yes | Disabled lines are persisted in config, ignored at bind/routing time, and do not trigger port conflicts. |
| `listen` | `string` (`host:port`) | Yes | TCP listen address (`port` 1..65535). Distinct `listen` values create independent TCP sockets; identical `listen` values share one socket. |
| `hosts` | `string \| string[]` | No | Minecraft Handshake `ServerAddress` patterns (`exact`, `*.example.com`, `?`, `*`). Omitting defaults to `["*"]`. |
| `backend` | `string \| string[]` | Yes | One or more target Minecraft `host:port` addresses (supports `$1`, `$2` wildcard captures from `hosts`). |
| `strategy` | `string` | No | `sequential` (default), `random`, `round-robin`, `least-connections`, `lowest-latency`. |
| `proxyProtocol` | `bool` | No | Send HAProxy PROXY protocol header to backend. |
| `tcpShieldRealIP` | `bool` | No | Rewrite handshake with TCPShield RealIP client address. |
| `modifyVirtualHost` | `bool` | No | Rewrite handshake `ServerAddress` to backend host. |
| `cachePingTTL` | `duration` | No | SLP ping cache TTL (`0` = default 10s, `< 0` = disabled). |
| `fallback` | `lite.Status` | No | Offline SLP status response (`motd`, `version`, `players`, `favicon`, `modInfo`) returned if all backends fail. |

#### Single-Port Multi-Domain Specificity Rules

All enabled lines sharing a normalized `listen` address share **one** TCP `net.Listener`. Incoming connections decode the Minecraft Handshake packet via Gate's native `netmc.NewMinecraftConn` pipeline, normalize `ServerAddress` via `lite.ClearVirtualHost` (stripping trailing dots, Forge FML2/FML3/modern tokens, and query properties), and match against routes sorted deterministically by specificity:

1. **Tier 0 — Exact match** (no `*` or `?`, e.g. `hub.example.com`)
2. **Tier 1 — Partial wildcard** (e.g. `*.play.example.com` beats `*.example.com` by static character count descending)
3. **Tier 2 — Catch-all** (`*`)
4. **Tie-breaker** — original configuration order (`slices.SortStableFunc`)

Both **Status (SLP Ping + Fallback)** and **Login/Play (full bidirectional TCP stream proxying with half-close support)** are forwarded natively through Gate's `lite.ResolveStatusResponseWithGeneration` and `lite.Forward`.

#### Sharing the Primary `config.bind` Socket

If an enabled `extra.listeners` entry uses the **exact same normalized `host:port`** as `config.bind`, `ListenerManager` does **not** double-bind the port. Instead, it attaches an atomic route table to the primary `Proxy` listener (`PrimaryTable()`). Matching virtual hosts are forwarded by the extra route; unmatched hosts fall through cleanly to standard `config.lite` or Classic proxy behavior. Overlapping the same port with mismatched wildcard/specific IPs (e.g. `0.0.0.0:25565` vs `127.0.0.1:25565`) is rejected at validation time.

---

## 3. Incremental Hot-Reload Semantics (`ListenerManager.Reconcile`)

`pkg/edition/java/proxy/listener_manager.go` implements transactional, zero-disruption reconciliation invoked by both ConnectRPC `ApplyConfig` (full config or JSON Merge Patch with `if_match` optimistic concurrency) and config file auto-reload, in **both Classic and Lite modes**:

1. **Strict Validation First**: Invalid host:port, out-of-range ports, duplicate IDs, duplicate host patterns on the same `listen` address, wildcard-vs-IP overlaps, and collisions with `api.bind`/`healthService.bind` fail before touching runtime state (`CodeInvalidArgument`).
2. **Phase 1 — Pre-Bind New Sockets**: All newly added non-primary `listen` addresses are bound with `net.ListenConfig.Listen("tcp", addr)` *before* modifying or closing any existing listener. If any OS bind fails (e.g. port occupied by another process), all newly opened sockets in that batch are closed and `ApplyConfig` returns `CodeFailedPrecondition` (`"failed to bind extra listener ..."`) with **zero impact** on running ports.
3. **Phase 2 — Start New Accept Loops**: Pre-bound sockets start accepting connections immediately.
4. **Phase 3 — Atomic In-Place Route Swap**: Existing listeners whose route table hash changed receive `ml.table.Store(newTable)` with an incremented generation. **The TCP socket is never closed or rebound**, and existing piped player connections stay uninterrupted; new handshakes immediately route using the new table and `lite.ResetPingCache()` invalidates stale SLP cache entries.
5. **Phase 4 — Stop Removed/Disabled Listeners Only**: Only sockets whose `listen` address was removed or has 0 remaining enabled lines are closed (and awaited until freed for immediate rebind).
6. **Unaffected Listeners**: Sockets with unchanged route hashes are completely untouched.

Non-live-safe edits (e.g. changing `config.bind`, `api.bind`, `bedrock`) continue to return `CodeFailedPrecondition` (`restart-required`).

---

## 4. Runtime Introspection HTTP Endpoint

In addition to all standard `minekube.gate.v1.GateService` ConnectRPC methods (`GetStatus`, `GetConfig`, `ValidateConfig`, `ApplyConfig`, `ListServers`, `RegisterServer`, `UnregisterServer`, `ListPlayers`, etc.), Gate Extra registers an HTTP JSON endpoint on the same `api.bind` listener:

`GET http://<api.bind>/extra/v1/listeners`

Response (`200 OK`, `application/json`):

```json
{
  "engine": "gate_extra",
  "version": "v0.84.17-extra",
  "hotReloadSupported": true,
  "primaryBind": "0.0.0.0:25565",
  "listeners": [
    {
      "listen": "0.0.0.0:25566",
      "sharedWithPrimary": false,
      "active": true,
      "activeConnections": 1,
      "generation": 2,
      "routeCount": 1,
      "lines": [
        {
          "id": "survival-direct",
          "name": "Survival Direct",
          "enabled": true,
          "hosts": ["*"],
          "backend": ["127.0.0.1:25571"]
        }
      ]
    }
  ],
  "lastReload": {
    "started": ["0.0.0.0:25566"],
    "stopped": [],
    "updated": [],
    "affected": ["0.0.0.0:25566"],
    "unaffected": ["0.0.0.0:25567"]
  }
}
```

---

## 5. Multi-Instance Fallback Architecture (Stock `gate.exe`)

When only stock `data/bin/gate.exe` is present (without `data/bin/gate-extra.exe`), `Gate Manager` (`backend-listeners`) implements the same `ListenerEngine` contract via `multi_instance` orchestration:

- Group enabled lines by normalized `listen` (`host:port`).
- Spawn one stock Gate child process per distinct `listen` address in `lite.enabled: true` mode, with a generated config in `data/instances/<sanitized-listen>/config.yml` and an isolated loopback API port allocated outside reserved ports (`3001`, `9090`, `9091`).
- Single-port multi-domain lines sharing the same `listen` are written as sorted `config.lite.routes` inside that child process; route changes apply via ConnectRPC `ApplyConfig` mergePatch on that child only without restarting other children.
- Adding a new `listen` spawns one child; removing/disabling all lines on a `listen` stops only that child.

---

## 6. Verification & Build Results

### 6.1 Compiled Binary
- **Path**: `.\data\bin\gate-extra.exe`
- **Version (`--version`)**: `gate version v0.84.17-extra`
- **Size**: `27,595,776` bytes (~26.3 MB, built with `go1.27.5 windows/amd64`, `-trimpath -ldflags "-s -w -X go.minekube.com/gate/pkg/version.Version=v0.84.17-extra"`)

### 6.2 Go Unit & Integration Test Results
All test suites pass cleanly:
- `go test -v ./pkg/gate/config/...` — **PASS** (`TestAPIConfigDefaultSecurity` verifies loopback `127.0.0.1:9090` and non-colliding health `127.0.0.1:9091`)
- `go test -v ./pkg/edition/java/config/...` — **PASS** (`TestExtraConfigValidateMultiPortAndMultiDomain`, `TestExtraConfigValidateRejectsConflicts`)
- `go test -v ./pkg/edition/java/proxy/...` — **PASS** (`TestMultiPortAndSinglePortMultiDomainForwarding`, `TestIncrementalHotReloadPreservesUnaffectedListenersAndSwapsRoutesInPlace`, `TestApplyLiveConfigSerializesConcurrentWriters`, `TestApplyLiveConfigKeepsExistingLiteSessionAndRoutesNewSession`)
- `go test -v ./pkg/gate/... ./pkg/internal/api/...` — **PASS** (`TestApplyConfigLiveReloadsExtraListenersInClassicModeAndExposesSnapshot`, plus all stock live-reload, merge-patch, precondition, and API surface tests)

### 6.3 Live Binary Smoke Test (`gate-extra.exe`)
Verified end-to-end against real spawned `gate-extra.exe` with 4 real TCP mock Minecraft servers:
1. **Single-port multi-domain (`127.0.0.1:61898`)**: `alpha.mc.test` routed to `Backend Alpha` (exact match beat `*.mc.test` even when listed second in YAML) and `beta.mc.test` routed to `Backend Wildcard` for both **SLP Status** and **Login/Play TCP echo**.
2. **Simultaneous independent port (`127.0.0.1:61899`)**: `*` routed to `Backend PortTwo` for both **SLP Status** and **Login/Play TCP echo** concurrently with port 1.
3. **Live ConnectRPC `ApplyConfig` incremental hot-reload**: Added 3rd port (`127.0.0.1:61900` -> `Backend HotAdded`) via `mergePatch` + `ifMatch` + `persist: true`; `GET /extra/v1/listeners` confirmed `started: ["127.0.0.1:61900"]` and `unaffected: ["127.0.0.1:61898", "127.0.0.1:61899"]`, and SLP ping to port 3 immediately returned `Backend HotAdded`.
4. **Teardown**: Clean termination, `0` orphaned `gate-extra.exe` processes.

### 6.4 Modified / Added Files in `./Gate Extra` (`feat/multi-listener`)
- `pkg/internal/api/config.go` — Default `api.bind = "127.0.0.1:9090"`
- `pkg/gate/config/config.go` — Default `healthService.bind = "127.0.0.1:9091"`, `Extra ExtraConfig`, overlap validation
- `pkg/edition/java/config/extra.go` + `extra_test.go` — `ExtraConfig`, `ListenerConfig`, normalization, conflict validation, runtime snapshot types
- `pkg/edition/java/proxy/listener_manager.go` + `listener_manager_test.go` — `ListenerManager`, specificity-sorted single-port multi-domain routing, independent multi-port TCP listeners, transactional incremental hot-reload
- `pkg/edition/java/proxy/proxy.go` & `session_client_handshake.go` — `ListenerManager` lifecycle and handshake dispatch (dedicated extra sockets + primary-bind sharing)
- `pkg/gate/gate.go`, `pkg/gate/api_handlers.go`, `pkg/gate/extra_live_reload_test.go` — Live-safe `extra.listeners` reload in Classic & Lite modes, atomic rollback on bind errors
- `pkg/internal/api/server.go`, `pkg/internal/api/service.go` — `GET /extra/v1/listeners` runtime introspection endpoint
- `pkg/gate/config/api_config_test.go` — Updated default security port assertions

