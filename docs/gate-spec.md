# Minekube Gate Technical Specification & Management Panel Architecture

> **Source Baseline:** Verified directly against `github.com/minekube/gate` (`master` / latest release **`v0.84.17`**, published `2026-12-20`) and the local development host (`.`).

---

## 1. Local Development Environment Audit

Inspected on Windows (`.`, currently an empty directory):

| Tool | Status | Version / Path |
| :--- | :--- | :--- |
| **Node.js** | Installed | `v24.22.1` (`D:\nodejs\node.exe`) |
| **npm** | Installed | `11.19.1` (`D:\nodejs\npm.ps1`) |
| **Git** | Installed | `2.56.0.windows.1` (`C:\Program Files\Git\cmd\git.exe`) |
| **Python** | Installed | `3.14.8` (`D:\Python314\python.exe`) |
| **Rust / Cargo** | Installed | `rustc 1.100.1` / `cargo 1.100.1` (`~/.cargo\bin\cargo.exe`) |
| **Go (`go`)** | **Not Installed** | Not found on `PATH` or standard Windows install directories |
| **pnpm / yarn / bun** | **Not Installed** | Not found |
| **Docker** | **Not Installed** | Not found |
| **Gate (`gate`)** | **Not Installed** | Not found (can be auto-downloaded as a single prebuilt executable from GitHub Releases) |

### Toolchain Implications
1. **No Go compiler is installed locally**, so a Go backend cannot be compiled or tested in this workspace without installing Go first.
2. **Node.js `v24.22.1` + npm `11.19.1` are installed and current**, providing native `fetch`, WebSockets, `node:net` TCP sockets, `node:child_process`, `node:test`, and `npm workspaces`.
3. **Minekube Gate ships prebuilt single-file binaries** (no archives to extract) on GitHub Releases (`gate_<ver>_windows_amd64.exe`, `gate_<ver>_linux_amd64`, `gate_<ver>_darwin_arm64`, etc., plus `checksums.txt`) and exposes a **built-in HTTP/ConnectRPC JSON API** (`api.enabled: true`), so a TypeScript/Node.js management backend can fully control a live Gate instance natively without embedding Go code.

---

## 2. Minekube Gate Core Capabilities & Internals

Minekube Gate (`go.minekube.com/gate`) is a high-performance, cloud-native Minecraft proxy written in Go supporting Minecraft Java Edition `1.7.2` through the latest releases, plus optional Bedrock Edition cross-play (Geyser/GeyserLite + Floodgate) and ViaLite backend protocol translation.

### 2.1 Operating Modes

| Aspect | Classic Proxy Mode (`config.lite.enabled: false`, default) | Lite Reverse Proxy Mode (`config.lite.enabled: true`) |
| :--- | :--- | :--- |
| **Architecture** | Full BungeeCord/Velocity-style Minecraft proxy; terminates client login, authenticates with Mojang, forwards player info, handles server switching and proxy commands. | Ultra-thin L7 virtual-host reverse proxy; inspects handshake virtual host and pipes raw TCP/packets straight to the matched backend. |
| **Routing Config** | `config.servers` + `config.try` (ordered login/fallback list) + `config.forcedHosts` (hostname → server list). | `config.lite.routes` (ordered list with wildcards `*`/`?`, `$1`/`$2` backend substitution, load-balancing strategies). |
| **Status / MOTD** | Served directly by Gate (`config.status`). | Proxied from backend (with per-route `cachePingTTL`, default `10s`, `-1` to disable) and optional per-route `fallback` status when backends are offline. |
| **Ignored Settings** | `config.lite.routes` is ignored. | Gate warns on startup if operator customizes `servers`, `try`, `forcedHosts`, `onlineMode`, `forwarding`, `compression`, `announceForge`, `offlineModeUsernameBlacklist`, `auth.privateKeyBits`, `permissions`, or `brandSuffix`. |
| **Hot Reload** | `RegisterServer`/`UnregisterServer` RPCs mutate servers live; `config.yml` edits require restart. | `config.lite.routes` supports **zero-downtime atomic hot-reload** via file watcher or `ApplyConfig` RPC. |

### 2.2 Built-in Gate Management API (`minekube.gate.v1.GateService`)

Enabled via top-level `api:` block in `config.yml` (default `enabled: false`, `bind: localhost:8080`). Implemented with **ConnectRPC** over **HTTP/1.1 + cleartext HTTP/2 (h2c)**. Every RPC can be called using standard HTTP `POST` with JSON (`Content-Type: application/json`) at:

```
POST http://<api.bind>/minekube.gate.v1.GateService/<MethodName>
```

| RPC Method | Request Fields | Response Fields | Notes |
| :--- | :--- | :--- | :--- |
| `GetStatus` | `{}` | `{ version, mode ("PROXY_MODE_CLASSIC" \| "PROXY_MODE_LITE"), classic?: { players, servers }, lite?: { connections, routes } }` | Works in both Classic and Lite mode. |
| `ListPlayers` | `{ servers?: string[] }` | `{ players: [{ id, username, bedrock?: BedrockPlayerData }] }` | Filter by `servers` to map each online player to their current backend server. |
| `GetPlayer` | `{ id?: string, username?: string }` | `{ player }` | Lookup by UUID or case-sensitive username. |
| `ListServers` | `{}` | `{ servers: [{ name, address, players }] }` | Returns live player count per backend server. |
| `RegisterServer` | `{ name, address }` | `{}` | Dynamically registers a backend server in Classic mode without restart. |
| `UnregisterServer` | `{ name?, address? }` | `{}` | Dynamically removes a backend server in Classic mode. |
| `ConnectPlayer` | `{ player, server }` | `{}` | Transfers an online player (by UUID or username) to a registered server. |
| `DisconnectPlayer` | `{ player, reason? }` | `{}` | Kicks player; `reason` supports legacy `§` codes or JSON Text Component. |
| `StoreCookie` | `{ player, key, payload }` | `{}` | Minecraft 1.20.5+ client cookie (`namespace:key`); empty payload removes cookie. |
| `RequestCookie` | `{ player, key }` | `{ payload }` | Fetches client cookie bytes. |
| `GetConfig` | `{}` | `{ payload (YAML string), version (SHA-256 ETag) }` | Returns current effective runtime config + ETag for optimistic concurrency. |
| `ValidateConfig` | `{ config (YAML/JSON string) }` | `{ warnings: string[], errors: string[] }` | Runs Gate's exact strict decoder & validator without applying. |
| `ApplyConfig` | `{ config \| mergePatch, persist: bool, ifMatch: string }` | `{ warnings: string[], version }` | Transactional apply; requires `ifMatch` from `GetConfig`. Supports RFC 7396 JSON Merge Patch. Only `config.lite.routes` can hot-apply; other changes return `failed_precondition`. |

> **Important Stock API Limitations (for UI & Backend Design):**
> 1. `GateService` v1 does **not** include a `SendMessage` RPC (chat/actionbar to a player) or per-player `ping` / `protocolVersion` fields on `pb.Player`.
> 2. `currentServer` for each player is derived by calling `ListServers` + `ListPlayers({ servers: [name] })`.
> 3. **Mitigation:** In **Demo Mode**, all player fields (`protocolVersion`, `ping`, `currentServer`) and `sendMessage` are fully simulated. In **Live Mode**, `transfer` (`ConnectPlayer`), `kick` (`DisconnectPlayer`), and Bedrock metadata (`xuid`, `device_os`, `input_mode`, `ui_profile`, `linked_player`) work natively via stock Gate; `ping`/`protocolVersion` gracefully display as `N/A` unless the optional Go Companion Bridge plugin is enabled, and `sendMessage` reports an explicit capability notice if the bridge is absent.

### 2.3 Hot Reload Mechanics (Source-Verified)

From `pkg/gate/gate.go` (`ApplyLiveConfig`, `onlyLiveLiteRoutesChanged`, `setupAutoConfigReload`):
- Gate watches the active config file by default unless disabled via `noAutoReload: true`, `--no-auto-reload`, or `GATE_NO_AUTO_RELOAD=true`.
- Gate reads config files using a **Windows delete-sharing reader** (`reload.ReadConfigFile`), so atomic write-temp-and-rename (`ReplaceFileW` / `fs.rename`) from the panel will **never** fail with `ERROR_SHARING_VIOLATION`.
- Strict decoding (`KnownFields(true)`) rejects unknown YAML keys or multi-document files before applying.
- **Exact Live-Reload Scope:** Currently, `onlyLiveLiteRoutesChanged()` only allows hot-reloading `config.lite.routes` while `config.lite.enabled` is already `true` (invalidating ping caches automatically).
- **Restart-Required Changes:** Changing `bind`, `onlineMode`, `status`, `servers`/`try`/`forcedHosts` (in `config.yml`), `forwarding`, `compression`, `quota`, `packetLimiter`, `proxyProtocol`, `query`, `auth.privateKeyBits`, `bedrock`, `via`, `connect`, `api`, or toggling Classic ↔ Lite requires a **graceful restart** of the Gate process (though in Classic mode, individual servers can also be added/removed live via `RegisterServer`/`UnregisterServer` RPCs in addition to updating `config.yml`).
- **Panel UX Rule:** The panel MUST compute a structural diff between the running effective config and the pending config, clearly badge changes as **"Hot-Reloadable (Zero Downtime)"** (Lite route edits or Classic server register/unregister) vs **"Restart Required"**, and offer the matching action button.

### 2.4 CLI Flags, Subcommands & Environment Variables

From `cmd/gate/root.go` and `cmd/gate/config.go`:

| Flag / Subcommand | Alias | Env Var | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `--config <path>` | `-c` | `GATE_CONFIG` | `./config.yml` | Config file path (`.yml`, `.yaml`, `.json`). |
| `--debug` | `-d` | `GATE_DEBUG` | `false` | Enables debug mode + max log verbosity (`127`). |
| `--verbosity <int>` | `-v` | `GATE_VERBOSITY` | `0` | Zap/logr verbosity level (higher = more logs). |
| `--version` | `-V` | — | `false` | Prints `gate version <ver>` and exits. |
| `--no-auto-reload` | — | `GATE_NO_AUTO_RELOAD` | `false` | Disables config file watcher. |
| `--init-config` | — | `GATE_INIT_CONFIG` | `false` | Generates minimal `./config.yml` on first start if missing. |
| `gate config` | — | — | — | Generates config template (`-t/--type`: `full`, `minimal`, `simple`, `lite`, `bedrock`; `-w/--write`; `--force`). |

**Special Environment Variables:**
- `GATE_*`: Viper automatic env override (`.` replaced with `_`).
- `GATE_VELOCITY_SECRET`: Overrides `config.forwarding.velocitySecret`.
- `GATE_BUNGEEGUARD_SECRET`: Overrides `config.forwarding.bungeeGuardSecret`.
- `OTEL_METRICS_ENABLED=true`, `OTEL_TRACES_ENABLED=true`, `OTEL_SERVICE_NAME=gate`, `OTEL_EXPORTER_OTLP_ENDPOINT`: OpenTelemetry metrics/tracing (note: excluded in `musl` builds due to `//go:build !musl`).

**Log Output Format (`cmd/gate/root.go` `newLogger`):**
Gate uses **Uber Zap** with `Encoding: "console"`, `ISO8601TimeEncoder`, and `CapitalColorLevelEncoder`, emitting tab-separated lines to `stderr` (production/dev default):
```
2026-12-24T15:40:13.123Z	INFO	java.proxy	listening for connections	{"addr": "0.0.0.0:25565"}
```
Parsing ANSI escape codes + ISO8601 timestamp + level (`DEBUG`/`INFO`/`WARN`/`ERROR`/`DPANIC`/`PANIC`/`FATAL`) + logger name + message + trailing JSON fields gives structured logs for the WebSocket console viewer.

### 2.5 Observability: OpenTelemetry, Prometheus & Health Service

- **OpenTelemetry (`pkg/internal/otelutil/otel.go`):** Configured via `honeycombio/otel-config-go` using standard `OTEL_*` environment variables (`OTEL_METRICS_ENABLED="true"`, `OTEL_TRACES_ENABLED="true"`, `OTEL_EXPORTER_OTLP_ENDPOINT`). Exports proxy instruments (e.g., `proxy_player_count`, connection counters, Go runtime stats) to an OTel Collector / Prometheus stack.
- **gRPC Health Service (`healthService`):** Top-level `healthService.enabled` + `healthService.bind` (default `0.0.0.0:9090`), implementing `grpc.health.v1.Health` for Kubernetes liveness/readiness probes.
- **GameSpy 4 UDP Query (`config.query`):** Optional UDP query protocol on port `25577` (`enabled`, `port`, `showPlugins`).

### 2.6 Go Embedding & Plugin API (`go.minekube.com/gate`)

Gate does **not** use Go's dynamic `.so` plugin system. Instead, Gate is designed as a Go library/framework:
```go
package main

import (
    "context"
    "go.minekube.com/gate/cmd/gate"
    "go.minekube.com/gate/pkg/edition/java/proxy"
)

func main() {
    proxy.Plugins = append(proxy.Plugins, proxy.Plugin{
        Name: "gate-manager-bridge",
        Init: func(ctx context.Context, p *proxy.Proxy) error {
            // Subscribe to proxy.PostLoginEvent, proxy.DisconnectEvent,
            // proxy.ServerConnectedEvent, expose p.Players() Ping()/Protocol()/SendMessage()
            return nil
        },
    })
    gate.Execute()
}
```
Key programmatic entrypoints: `gate.New(gate.Options{Config, EventMgr, ConfigFilePath})`, `gate.Start(ctx, gate.WithConfig(cfg), gate.WithAutoConfigReload(path))`, `g.Java()`, `g.Bedrock()`, `g.ApplyLiveConfig(candidate)`.

---

## 3. Complete `config.yml` Schema Reference (Source-Verified)

Root YAML structure (`pkg/gate/config/config.go`):

```yaml
config:        # Java Edition Proxy (+ embedded Lite, Bedrock, Via)
healthService: # Kubernetes gRPC Health Probe
connect:       # Minekube Connect Network Tunnel
api:           # Built-in ConnectRPC / HTTP Management API
noAutoReload:  # Disable automatic config file watching (bool, default false)
```

### 3.1 Top-Level Sections

| YAML Path | Type | Default | Validation / Notes |
| :--- | :--- | :--- | :--- |
| `noAutoReload` | `bool` | `false` | Disables file-watcher reload. |
| `healthService.enabled` | `bool` | `false` | Enables gRPC health probe server. |
| `healthService.bind` | `string` | `"0.0.0.0:9090"` | Valid `host:port` required if enabled. |
| `api.enabled` | `bool` | `false` | Enables ConnectRPC/HTTP API. **Recommended `true` when managed by Gate Manager.** |
| `api.bind` | `string` | `"localhost:8080"` | Valid `host:port`; keep bound to loopback for security. |

### 3.2 `config` — Core Network, Auth & Classic Proxy

| YAML Path | Type | Default | Validation / Notes |
| :--- | :--- | :--- | :--- |
| `config.bind` | `string` | `"0.0.0.0:25565"` | Required, valid `host:port`. |
| `config.onlineMode` | `bool` | `true` | Authenticate with Mojang session server. Warn if `false`. |
| `config.onlineModeKickExistingPlayers` | `bool` | `false` | Kick existing cracked player if premium player with same name joins. |
| `config.offlineModeUsernameBlacklist` | `string[]` | `[]` | Reserved usernames (`^[A-Za-z0-9_]{2,16}$`, case-insensitive unique). |
| `config.offlineModeUsernameBlacklistScope` | `enum` | `"all"` | `"all"` \| `"connect"`. |
| `config.offlineModeUsernameBlacklistReason` | `string` | `"§cThis username is reserved for its authenticated owner."` | Legacy `§` text or JSON text component. |
| `config.auth.sessionServerUrl` | `string` | `""` (Mojang default) | Custom Mojang `hasJoined` base URL. |
| `config.auth.privateKeyBits` | `int` | `0` (runtime `1024`) | `0` or `1024..8192`. Restart required. |
| `config.forceKeyAuthentication` | `bool` | `true` | Enforce Minecraft 1.19+ chat public key auth. |
| `config.servers` | `map<string,string>` | `{}` | Server name (qualified name) → `host:port`. |
| `config.try` | `string[]` | `[]` | Ordered fallback/join server names; each must exist in `config.servers`. |
| `config.forcedHosts` | `map<string,string[]>` | `{}` | Lowercased hostname → list of server names (must exist in `config.servers`). |
| `config.failoverOnUnexpectedServerDisconnect` | `bool` | `true` | Auto-reconnect player to next `try` server on unexpected kick/crash. |
| `config.connectionTimeout` | `duration` | `"5s"` | Backend dial/login/switch join budget. |
| `config.readTimeout` | `duration` | `"30s"` | Silent connection read timeout (increase for Forge). |
| `config.writeTimeout` | `duration` | `"10s"` | Per-flush drain deadline (`0` disables). |
| `config.brandSuffix` | `string` | `" (Gate by Minekube)"` | F3 debug brand suffix (`""` keeps backend brand unchanged). |
| `config.acceptTransfers` | `bool` | `false` | Accept MC 1.20.5+ Transfer packets. |
| `config.bungeePluginChannelEnabled` | `bool` | `true` | Support BungeeCord plugin messaging channels. |
| `config.builtinCommands` | `bool` | `true` | Register `/server`, `/glist`, `/send`, etc. |
| `config.requireBuiltinCommandPermissions` | `bool` | `false` | Require permission nodes (`gate.command.*`) for builtin commands. |
| `config.builtinCommandRefusedMessage` | `string` | `"§cYou don't have permission to use this command (requires \"{node}\")."` | Supports `{node}` placeholder. |
| `config.announceProxyCommands` | `bool` | `true` | Declare proxy commands to 1.13+ clients. |
| `config.permissions.default` | `string[]` | `[]` | Nodes granted to unlisted players (`*`, `prefix.*`, or exact node). |
| `config.permissions.players` | `map<string,string[]>` | `{}` | UUID (preferred) or username → nodes (replaces `default`). |
| `config.permissions.deny` | `map<string,string[]>` | `{}` | Explicit denials (always win over grants). |
| `config.shutdownReason` | `string` | `"§cGate proxy is shutting down...\nPlease reconnect in a moment!"` | Legacy `§` or JSON text component. |
| `config.debug` | `bool` | `false` | Extra debug logging. |
| `config.shouldPreventClientProxyConnections` | `bool` | `false` | Sends client IP to Mojang `hasJoined` check. |
| `config.announceForge` | `bool` | `false` | Present proxy as Forge/FML compatible (also configurable at `config.announceForge` / legacy status flag). |

### 3.3 `config.status` — Server List Ping & MOTD

| YAML Path | Type | Default | Notes |
| :--- | :--- | :--- | :--- |
| `config.status.motd` | `string` | `"§bA Gate Proxy\n§bVisit ➞ §fgithub.com/minekube/gate"` | Supports legacy `§` formatting (and UI should convert `&` → `§` or emit JSON Text Component for RGB hex colors `{"text":"...","color":"#RRGGBB"}`). 2 lines rendered by Minecraft client. |
| `config.status.showMaxPlayers` | `int` | `1000` | Display cap only (not an enforced player limit). |
| `config.status.versionName` | `string` | `""` | Custom version text; empty advertises `"Gate <min>-<max>"`. |
| `config.status.favicon` | `string` | Gate PNG base64 data URI | Optimal `64x64` PNG as `data:image/png;base64,...` or file path. |
| `config.status.logPingRequests` | `bool` | `false` | Log incoming SLP requests. |

### 3.4 `config.forwarding`, `compression`, `quota`, `packetLimiter`, `proxyProtocol`, `query`

| YAML Path | Type | Default | Validation / Notes |
| :--- | :--- | :--- | :--- |
| `config.forwarding.mode` | `enum` | `"legacy"` | `"none"` \| `"legacy"` \| `"bungeeguard"` \| `"velocity"`. |
| `config.forwarding.velocitySecret` | `string` | `""` | Used when mode = `"velocity"` (or `GATE_VELOCITY_SECRET`). |
| `config.forwarding.bungeeGuardSecret` | `string` | `""` | Used when mode = `"bungeeguard"` (or `GATE_BUNGEEGUARD_SECRET`). |
| `config.compression.threshold` | `int` | `256` | Must be `>= -1` (`-1` disables, `0` compresses all packets — warn). |
| `config.compression.level` | `int` | `-1` | `-1..9` (`-1` default zlib, `0` none — warn, `9` max). |
| `config.quota.connections` | `QuotaSettings` | `{ enabled: true, ops: 5, burst: 10, maxEntries: 1000 }` | Per `/24` IPv4 or `/64` IPv6 bucket. If enabled: `ops > 0`, `burst >= 1`, `maxEntries >= 1`. |
| `config.quota.logins` | `QuotaSettings` | `{ enabled: true, ops: 0.4, burst: 3, maxEntries: 1000 }` | Same validation rules as `connections`. |
| `config.packetLimiter.interval` | `duration` | `"7s"` | Sliding window duration. |
| `config.packetLimiter.packetsPerSecond` | `int` | `500` | Max serverbound packets/s per connection (`<= 0` disables). |
| `config.packetLimiter.bytesPerSecond` | `int` | `-1` | Max serverbound bytes/s per connection (`<= 0` disables). |
| `config.proxyProtocol` | `bool` | `false` | Accept HAProxy PROXY protocol headers from upstream LB. |
| `config.proxyProtocolBackend` | `bool` | `false` | Send HAProxy PROXY protocol headers to Classic backends. |
| `config.proxyProtocolTrustedProxies` | `string[]` | Loopback + RFC1918 + link-local + ULA | Always validated as IP/CIDR even when `proxyProtocol: false`. Warn on `/0`. |
| `config.query.enabled` | `bool` | `false` | Enable GameSpy 4 UDP query. |
| `config.query.port` | `int` | `25577` | UDP port. |
| `config.query.showPlugins` | `bool` | `false` | Expose plugin list in query response. |

### 3.5 `config.lite` — Lite Mode Reverse Proxy

| YAML Path | Type | Default | Validation / Notes |
| :--- | :--- | :--- | :--- |
| `config.lite.enabled` | `bool` | `false` | Enables Lite Mode. When `true`, `routes` must be non-empty. |
| `config.lite.routes[].host` | `string \| string[]` | — | Required. Wildcards `*` and `?` supported (e.g. `*.example.com`, `*`). |
| `config.lite.routes[].backend` | `string \| string[]` | — | Required. Valid `host:port` or wildcard parameter template (e.g. `$1.servers.svc:25565`). |
| `config.lite.routes[].strategy` | `enum` | `""` (runtime `"sequential"`/`"random"` per route) | Allowed: `"sequential"`, `"random"`, `"round-robin"`, `"least-connections"`, `"lowest-latency"`. |
| `config.lite.routes[].cachePingTTL` | `duration` | `"10s"` (`0` = default `10s`) | Negative (e.g. `"-1"` / `"-1ns"`) disables ping caching. |
| `config.lite.routes[].proxyProtocol` | `bool` | `false` | Send HAProxy PROXY protocol to backend. |
| `config.lite.routes[].tcpShieldRealIP` | `bool` | `false` | Enable TCPShield RealIP forwarding (`realIP` is deprecated alias). |
| `config.lite.routes[].modifyVirtualHost` | `bool` | `false` | Rewrite handshake virtual host to match backend hostname. |
| `config.lite.routes[].fallback` | `LiteStatus \| null` | `null` | Offline fallback ping response: `motd`, `version: { name, protocol }`, `players?: { online, max, sample? }`, `favicon?`, `modInfo?`. |

### 3.6 `config.bedrock` — Bedrock Edition Cross-Play (Geyser / GeyserLite / Floodgate)

Supports boolean shorthand `bedrock: true` (equivalent to `enabled: true, managed: true`) or full object:

| YAML Path | Type | Default | Notes |
| :--- | :--- | :--- | :--- |
| `config.bedrock.enabled` | `bool` | `false` | Enable Bedrock cross-play. Restart required. |
| `config.bedrock.geyserListenAddr` | `string` | `"localhost:25567"` | Internal TCP listener for Gate ↔ Geyser. |
| `config.bedrock.usernameFormat` | `string` | `"_%s"` | Prefix/suffix format for Bedrock usernames. |
| `config.bedrock.preserveDotPrefix` | `bool` | `false` | Keep leading `.` for Paper backends (vanilla rejects it). |
| `config.bedrock.floodgateKeyPath` | `string` | `"floodgate.pem"` | Shared AES Floodgate key file. |
| `config.bedrock.backendFloodgate` | `object` | `{ enabled: false, allowedServers: [], unlinkedIdentity: "gate" }` | Incompatible with `legacy`/`bungeeguard` forwarding (requires `none` or `velocity`). `unlinkedIdentity`: `"gate"` \| `"floodgate"`. |
| `config.bedrock.managed` | `bool \| object` | `false` | `{ enabled, engine: "geyserlite" \| "java", geyserlite: { mode: "subprocess"\|"embedded", binaryPath, libraryPath, version, mirror, offline, extraArgs }, java: { jarUrl, dataDir, javaPath, autoUpdate, extraArgs }, configOverrides: { bedrock: { port: 19132, transport: "both"\|"nethernet", motd1, motd2, server-name, compression-level }, ... } }`. |

### 3.7 `config.via` — ViaLite Backend Protocol Translation (Classic Mode)

| YAML Path | Type | Default | Notes |
| :--- | :--- | :--- | :--- |
| `config.via.enabled` | `bool` | `false` | Translates client ↔ backend Java protocol mismatches. Restart required. |
| `config.via.mode` | `enum` | `"subprocess"` | `"subprocess"` \| `"embedded"`. |
| `config.via.bind` | `string` | `""` (`127.0.0.1:0`) | Internal loopback listener. |
| `config.via.binaryPath` / `libraryPath` | `string` | `""` | Custom ViaLite artifact override. |
| `config.via.version` / `mirror` / `offline` | `string` / `bool` | `""` / `false` | Version pinning / offline artifact resolution. |
| `config.via.maxDynamicBackends` | `int` | `0` (unlimited) | Bounds subprocess count for API-registered dynamic backends (`>= 0`). |
| `config.via.dynamicBackendMemoryMB` | `int` | `0` (default) | Per-dynamic-backend memory cap (`0` or `>= 16`). |

### 3.8 `connect` — Minekube Connect Network

| YAML Path | Type | Default | Notes |
| :--- | :--- | :--- | :--- |
| `connect.enabled` | `bool` | `false` | Connects Gate to `<name>.play.minekube.net` (zero port-forwarding, automatic edge Bedrock translation). |
| `connect.name` | `string` | `""` (random per restart) | Globally unique endpoint name. |
| `connect.allowOfflineModePlayers` | `bool` | `false` (`true` in sample `config.yml`) | Allow cracked/offline players over Connect. |
| `connect.enforcePassthrough` | `bool` | `false` | Reject non-passthrough Connect sessions. |
| `connect.watchServiceAddr` | `string` | `"wss://watch-connect.minekube.net"` | WatchService endpoint. |
| `connect.tokenFilePath` | `string` | `"connect.json"` | Persisted Connect registration token file. |
| `connect.bedrockPrincipal` | `object` | `{ mode: "off" }` | Verified Bedrock principal v2 envelope settings (`mode`: `"off"` \| `"require"`, `issuer`, `trustDomain`, `audience`, `keys`). |
| `connect.service` | `object` | `{ enabled: false, addr: "localhost:8443", ... }` | Optional self-hosted single-instance Connect service. |

---

## 4. Recommended Web Management Panel Architecture

### 4.1 Monorepo & Technology Stack

Given that **Node.js `v24.22.1` + npm `11.19.1`** are installed (and Go is not), we recommend a single clean **TypeScript npm workspaces monorepo**:

```text
.\
├── package.json                 # npm workspaces root ("shared", "server", "web")
├── packages/
│   └── shared/                  # Shared TS types, Zod schemas for Gate config.yml, API DTOs
├── server/                      # Backend Management Daemon (Node.js 24 + TypeScript)
│   └── src/
│       ├── index.ts             # Fastify HTTP + WebSocket server (+ static web build in prod)
│       ├── config/              # Comment-preserving YAML store, Gate Validator, Backup/Rollback
│       ├── gate/
│       │   ├── adapter.ts       # IGateRuntimeAdapter interface (Demo vs Live)
│       │   ├── live-adapter.ts  # Child process manager + GateService ConnectRPC HTTP client
│       │   ├── demo-adapter.ts  # Full high-fidelity Gate simulator (Classic & Lite modes)
│       │   ├── installer.ts     # GitHub Releases downloader + SHA-256 checksum verifier
│       │   └── log-parser.ts    # Uber Zap console log parser + ANSI stripper + ring buffer
│       ├── probe/
│       │   └── slp-prober.ts    # Pure-TS Minecraft Java SLP TCP prober (VarInt handshake/ping)
│       ├── telemetry/           # Metrics collector (ring-buffer time series for dashboard charts)
│       └── routes/              # REST /api/v1/* + WS /api/v1/ws/logs & /api/v1/ws/events
├── web/                         # Frontend SPA (React 19 + Vite + TypeScript + Tailwind CSS)
└── data/                        # Runtime workspace (gitignored: config.yml, backups/, bin/, panel.json)
```

#### Backend Stack Choices
- **Runtime:** Node.js 24 LTS/Current with TypeScript (`tsx` in dev, `tsc` for build).
- **HTTP & WebSockets:** **Fastify v5** + `@fastify/websocket` + `@fastify/cors` + `@fastify/static` (low overhead, native JSON schema/TS ergonomics, clean WS upgrade handling).
- **YAML & Validation:** **`yaml` (eemeli/yaml v2)** for AST-level comment-preserving edits + **`zod`** implementing Gate's exact `Config.Validate()` rules (producing both `errors[]` and `warnings[]`).
- **Gate API Client:** Zero-dependency TypeScript client over Node 24's built-in `fetch()` calling Gate's ConnectRPC JSON endpoints (`POST /minekube.gate.v1.GateService/*`).
- **Persistence:** File-based (`data/config.yml`, timestamped `data/backups/config-<timestamp>.yml`, `data/panel-settings.json`) — zero external database required, completely portable on Windows and Linux.

### 4.2 Dual Runtime Mode Architecture (`IGateRuntimeAdapter`)

Both modes implement the exact same backend interface so every REST/WS endpoint and UI page behaves consistently:

1. **Demo / Simulation Mode (`demo`, default on first boot if no Gate binary is configured):**
   - Runs an in-process realistic Gate simulator supporting both **Classic Mode** and **Lite Mode** (automatically switching simulated behavior when `config.lite.enabled` is toggled in `config.yml` and restarted).
   - Generates realistic Zap-formatted console logs (startup banner, player joins/switches/disconnects, config reloads, occasional rate-limit warnings) streamed over `/api/v1/ws/logs`.
   - Simulates 12–40 online Java + Bedrock players across configured `config.servers` (with realistic ping jitter, protocol versions `1.20.4`/`1.21.4`, UUIDs, Bedrock XUID/DeviceOS), supporting live **transfer**, **kick**, and **send message**.
   - Simulates backend server SLP health checks (latency, online/degraded/offline states) and real-time connection/throughput time-series metrics.
   - Reads, validates, diffs, backs up, and writes a real `data/config.yml` so every config editor, MOTD editor, and routing feature is 100% functional out of the box.

2. **Live Mode (`live`):**
   - Supervises a real `gate` binary (either auto-installed into `data/bin/gate(.exe)` via GitHub Releases API + `checksums.txt` SHA-256 verification, or pointed to any user-configured executable path).
   - Ensures `api.enabled: true` (default `localhost:8080`, or user-configured `api.bind`) so the management daemon can query `GateService` live over HTTP/JSON.
   - Proxies player/server actions (`ListPlayers`, `ListServers`, `RegisterServer`, `UnregisterServer`, `ConnectPlayer`, `DisconnectPlayer`, `GetStatus`, `GetConfig`, `ValidateConfig`, `ApplyConfig`) directly to Gate's ConnectRPC API.
   - Runs real TCP Minecraft Server List Ping (SLP) probes against every configured backend server (Classic `config.servers` and Lite `config.lite.routes[].backend`) and against Gate's own `config.bind` port.

### 4.3 Cross-Platform Gate Process Lifecycle (Windows & Linux)

| Operation | Linux / macOS | Windows (`win32`) |
| :--- | :--- | :--- |
| **Start** | `spawn(binaryPath, ['-c', configPath, ...extraFlags], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })` | Same `spawn(..., { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })`. Resolve `binaryPath` with `.exe` if omitted. |
| **Graceful Stop** | Send `SIGTERM` → wait up to `8s` for Gate's graceful shutdown (`shutdownReason` kicks players, closes listeners, flushes OTel) → escalate to `SIGKILL`. | Node `child.kill()` calls `TerminateProcess` abruptly on Windows. Prefer spawning with a clean stop sequence: send `CTRL_BREAK_EVENT` / `SIGINT` if attached or `taskkill /PID <pid> /T` (graceful WM_CLOSE/console signal) → wait up to `5s` → escalate to `taskkill /PID <pid> /T /F` so managed child processes (GeyserLite / ViaLite) are never orphaned! |
| **Restart** | Stop → await exit → Start; emit `gate.state_changed` WS events (`stopping` → `stopped` → `starting` → `running`). | Same state machine, plus verify `config.bind` TCP port is released before respawn (`EADDRINUSE` guard). |
| **Reload** | Diff running config vs saved `config.yml`: (a) If Lite mode and only `config.lite.routes` changed → call `ApplyConfig` with `ifMatch` & `persist: true` (zero downtime). (b) If Classic mode and only `servers` changed → optionally apply `RegisterServer`/`UnregisterServer` live + persist `config.yml`. (c) Otherwise → flag `restartRequired: true` and offer one-click graceful Restart. | Identical. Atomic file save writes to `config.yml.tmp` then renames; safe because Gate uses delete-sharing file handles (`reload.ReadConfigFile`). |
| **Auto-Install Binary** | Fetch `https://api.github.com/repos/minekube/gate/releases/latest`, map `(process.platform, process.arch)` to asset name (`gate_<ver>_<os>_<arch>`), download binary + `checksums.txt`, verify SHA-256, `chmod 0755`. | Map to `gate_<ver>_windows_<amd64|arm64|386>.exe`, verify SHA-256, store in `data/bin/gate.exe`. |
| **Crash Recovery** | Track exit code & signal; optionally auto-restart with exponential backoff (configurable `autoRestart: false` by default to prevent restart loops on invalid config). | Identical. |

### 4.4 Live Console Log Streaming

- Capture both `stdout` and `stderr` from the Gate child process (note: Zap writes console logs to `stderr` by default).
- Split by line, strip ANSI codes while preserving raw line if desired, and parse into structured `LogEntry`:
  ```ts
  interface LogEntry {
    id: number;          // monotonic sequence ID
    timestamp: string;   // ISO-8601
    level: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
    logger: string;      // e.g. "java.proxy", "api", "config", "connect", "panel"
    message: string;
    fields?: Record<string, unknown>; // parsed trailing JSON object from Zap
    raw: string;
  }
  ```
- Maintain an in-memory **2,000-line ring buffer** (plus optional rotating log file under `data/logs/gate.log`) so newly opened browser tabs immediately receive recent history (`?tail=200`) before streaming live entries over WebSocket `/api/v1/ws/logs`.

### 4.5 Native Minecraft Server List Ping (SLP) Health Prober

A pure TypeScript `node:net` client (`server/src/probe/slp-prober.ts`) polling backends every `15s` (configurable, with manual "Ping Now" trigger and concurrency cap of 8 sockets):
1. Open TCP connection to `host:port` (timeout `3000ms`), record `t0 = performance.now()`.
2. Send Handshake packet (`Packet ID 0x00`, Protocol Version `769` / `1.21.4` VarInt, Server Address string, Port `uint16BE`, Next State `1` = Status) length-prefixed with VarInt.
3. Send Status Request packet (`Length 1`, `Packet ID 0x00`).
4. Read length-prefixed Status Response (`Packet ID 0x00`, UTF-8 JSON string containing `version`, `players`, `description`, `favicon`).
5. Send Ping Request (`Packet ID 0x01`, 8-byte int64 timestamp) and measure exact RTT `latencyMs` upon Pong (`0x01`).
6. Classify status: `online` (valid SLP JSON), `degraded` (TCP open or latency > 250ms / non-SLP response), `offline` (connection refused / timeout / DNS error).
7. Skip wildcard parameterized Lite backends containing `$1`/`$2` (mark as `dynamic_template`, cannot be probed statically).

### 4.6 Config Validation, Safe Editing & Backup/Rollback

- **Pre-save validation:**
  1. Strict YAML syntax parse (reject duplicate keys / multiple documents).
  2. Zod + semantic validation mirroring `pkg/gate/config/config.go`, `pkg/edition/java/config/config.go`, `pkg/edition/java/lite/config/config.go`, and `pkg/edition/bedrock/config/config.go` — returning structured `{ valid, errors[], warnings[], restartRequired, hotReloadable }`.
  3. When in **Live Mode** with Gate running, optionally cross-check via Gate's own `ValidateConfig` RPC for 100% parity.
- **Atomic Backup & Rollback:**
  - Before every save, copy existing `config.yml` into `data/backups/config-<ISO-timestamp>-<sha8>.yml` (retaining last 30 snapshots).
  - Support diff preview (`before` vs `after`) and one-click rollback to any snapshot.
- **Secret Handling:**
  - Mask `forwarding.velocitySecret` and `forwarding.bungeeGuardSecret` in read responses unless explicitly revealed, and indicate when `GATE_VELOCITY_SECRET` / `GATE_BUNGEEGUARD_SECRET` environment overrides are active.

### 4.7 Optional Go Companion Bridge (Future Extension Path)

If an operator later compiles Gate with Go (`go.minekube.com/gate`), a tiny ~150-LOC `proxy.Plugin` (`gate-manager-bridge`) can expose a local WebSocket/HTTP sidecar for capabilities not yet in stock `GateService` v1:
- `SendMessage(player, component)` (chat/actionbar/title delivery).
- Real-time push events (`PostLoginEvent`, `DisconnectEvent`, `ServerPostConnectEvent`, `PingEvent`).
- Per-player `ping` (`player.Ping()`) and `protocolVersion` (`player.Protocol()`).

The management panel treats this bridge as **strictly optional**, operating completely standalone with stock prebuilt Gate binaries + Demo simulator.

---

## 5. Summary of Key Decisions for Parallel Builders

1. **Workspace Stack:** `npm workspaces` monorepo with `packages/shared` (TS + Zod), `server` (Node 24 + Fastify v5 + `@fastify/websocket` + `yaml` + pure-TS SLP prober), and `web` (React + Vite + Tailwind + TypeScript).
2. **Exact `config.yml` Fidelity:** Every field name in UI forms and YAML serialization MUST match the exact camelCase YAML tags verified in Section 3 (e.g., `config.onlineMode`, `config.status.showMaxPlayers`, `config.status.versionName`, `config.forwarding.mode`, `config.lite.routes[].cachePingTTL`, `config.lite.routes[].tcpShieldRealIP`, `config.quota.connections.ops`, `config.packetLimiter.packetsPerSecond`, `connect.allowOfflineModePlayers`, `api.bind`).
3. **Honest Hot-Reload Semantics:** Only `config.lite.routes` hot-reloads via `ApplyConfig`/file-watcher; Classic server add/remove can use live `RegisterServer`/`UnregisterServer` RPCs; all other edits persist to `config.yml` and trigger a restart-required banner with one-click graceful restart.
4. **Zero-Dependency First Run:** Launches immediately in **Demo Mode** with realistic Classic/Lite simulation and real `data/config.yml` editing; switches seamlessly to **Live Mode** once a Gate binary is downloaded (1-click in Settings) or configured by path.
