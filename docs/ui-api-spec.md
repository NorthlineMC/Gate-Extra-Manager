# Minekube Gate Web Management Panel — UI & REST/WebSocket API Specification

> **Document Owner**: `@ui-designer`  
> **Target Product**: Gate Manager — Web Management Panel for [Minekube Gate](https://github.com/minekube/gate)  
> **Audience**: Backend Builders (Node.js 24 + TypeScript / Fastify / WS) & Frontend Builders (React / TypeScript / Tailwind) working in parallel  
> **Schema Alignment**: Verified directly against `minekube/gate` `v0.84.17` (`master`: `pkg/gate/config/config.go`, `pkg/edition/java/config/config.go`, `pkg/edition/java/lite/config/config.go`, `pkg/util/connectutil/config/config.go`, `pkg/internal/api/config.go`, `pkg/edition/bedrock/config/config.go`) and harmonized with `docs/gate-spec.md`.

---

## 1. Product Vision & Core Principles

**Gate Manager** is a sleek, responsive, zero-clutter operational web console built specifically for Minecraft network administrators running **Minekube Gate** proxies.

### Core Design Pillars
1. **True Minekube Gate Semantics**: First-class support for both **Classic Proxy Mode** (`servers`, `try`, `forcedHosts`, `forwarding`, `status`, `quota`) and **Lite Mode** (`lite.enabled`, `lite.routes` with wildcards, `$1` captures, load-balancing strategies, `proxyProtocol`, `tcpShieldRealIP`, `modifyVirtualHost`, `cachePingTTL`, and per-route offline `fallback`), with contextual warnings whenever Proxy-only settings are inactive in Lite Mode (mirroring Gate's own `warnLiteIgnoredSettings`).
2. **Seamless Live / Demo Runtime Experience**:
   - **Live Mode**: Manages a real local `gate` binary process (start/stop/restart/hot-reload), streams real stdout/stderr logs, performs real Minecraft Server List Ping (SLP) health checks against backends, edits & validates the real `config.yml`, and bridges to Gate's built-in ConnectRPC/HTTP API (`api.enabled: true`) for live player lists & actions.
   - **Demo Mode**: Activates automatically when no `gate` binary is configured (or on user toggle), delivering realistic simulated metrics, virtual online players (with working transfer/kick/message), live log streams, and real `config.yml` + backup persistence so operators can explore every feature immediately.
3. **Dark-First Ops Aesthetic + Light Mode**: High-signal telemetry density, clean borders, crisp monospace identifiers, instant Dark/Light toggle.
4. **Bilingual by Default (`zh-CN` + `en-US`)**: Defaults to Simplified Chinese (`zh-CN`) with an instant zero-reload switcher to English (`en-US`).

### Recommended Frontend & Monorepo Stack
- **Monorepo Layout** (aligned with `docs/gate-spec.md` & local Node.js 24 + npm 11 toolchain): npm workspaces with `packages/shared` (canonical TypeScript DTOs & Zod schemas), `server` (Node.js 24 + Fastify v5 + `@fastify/websocket`), and `web` (React 18+ + TypeScript + Vite).
- **Styling**: Tailwind CSS v3/v4 with CSS custom property theme tokens
- **Icons**: `lucide-react`
- **Charts**: `recharts` (responsive area/line sparklines & dual-series throughput charts)
- **YAML Editor**: `@codemirror/view` + `@codemirror/lang-yaml` + `@codemirror/lint` (lightweight, fast, dark/light themeable, inline error/warning gutter markers; supports side-by-side diff via `@codemirror/merge` or `diff`)
- **State & Networking**: Lightweight typed API client (`fetch`) + dedicated WebSocket manager (auto-reconnect with exponential backoff + heartbeat) + React Context/Zustand stores.
- **Deployment Compatibility**: Builds cleanly to static assets (`web/dist/`) served by Vite dev proxy (`http://localhost:5173` -> Fastify `/api/v1`) in development and by `@fastify/static` in production.

---

## 2. Design System & Visual Tokens

### 2.1 Color Palette (CSS Custom Properties)

Defined on `:root` (Dark default) and `[data-theme="light"]`:

| Token | Dark Ops Theme (Default) | Light Theme | Usage |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#090D16` | `#F4F7FB` | Page canvas background |
| `--bg-surface` | `#111827` | `#FFFFFF` | Primary cards, panels, sidebar |
| `--bg-elevated` | `#1A2333` | `#F8FAFC` | Table headers, inputs, popovers, hover surfaces |
| `--bg-terminal` | `#070B12` | `#0F172A` | Live console viewport (always high-contrast dark by default) |
| `--border-subtle` | `#1E293B` | `#E2E8F0` | Card borders, hairlines, dividers |
| `--border-strong` | `#334155` | `#CBD5E1` | Input borders, focused controls |
| `--text-primary` | `#F1F5F9` | `#0F172A` | Headings, primary metrics, body text |
| `--text-secondary` | `#94A3B8` | `#475569` | Labels, descriptions, secondary columns |
| `--text-muted` | `#64748B` | `#94A3B8` | Timestamps, placeholders, disabled text |
| `--accent-primary` | `#10B981` (Emerald-500) | `#059669` (Emerald-600) | Primary CTAs, Gate brand accent, active nav |
| `--accent-secondary` | `#06B6D4` (Cyan-500) | `#0891B2` (Cyan-600) | Proxy Mode accent, throughput ingress |
| `--accent-lite` | `#8B5CF6` (Violet-500) | `#7C3AED` (Violet-600) | Lite Mode badge & route accents |
| `--status-online` | `#22C55E` | `#16A34A` | Running, Healthy backend, Ping < 60ms |
| `--status-warn` | `#F59E0B` | `#D97706` | Warnings, Demo Mode badge, Ping 60–150ms |
| `--status-error` | `#EF4444` | `#DC2626` | Stopped/Error, Offline backend, Ping > 150ms, Kick/Delete |
| `--status-info` | `#3B82F6` | `#2563EB` | Reloading, Info logs, Neutral badges |

### 2.2 Typography & Spacing
- **UI Sans**: `"Inter", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
- **Monospace**: `"JetBrains Mono", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, monospace` — mandatory for IP:port addresses, UUIDs, protocol numbers, YAML code, console logs, and tabular KPI numbers (`font-variant-numeric: tabular-nums`).
- **Minecraft MOTD Preview Font**: Dedicated preview container with crisp shadow (`text-shadow: 2px 2px 0 rgba(0,0,0,0.65)`), monospace/pixel-proportioned metrics, and faithful 16 legacy colors + 24-bit RGB hex.
- **Spacing & Radii**: 4px base grid (`4, 8, 12, 16, 20, 24px`); Cards `rounded-xl (12px)` with `1px solid var(--border-subtle)`; Inputs/Buttons `rounded-lg (8px)`; Badges `rounded-full` or `rounded-md`.

### 2.3 Application Shell & Navigation

```
+------------------+------------------------------------------------------------------+
|  GATE MANAGER    | [Page Title]   [Proxy/Lite Badge] [Live/Demo Badge]              |
|  v0.84.17 • Ops  |                [● Running 12h 4m] [▶/■/↻/⟳]  [☀/☾] [中文/EN] |
+------------------+------------------------------------------------------------------+
|  Overview        |                                                                  |
|  Servers & Route |                      Active Page Content                         |
|  Online Players  |                  (Max width 1440px, responsive grid)             |
|  MOTD & Ping     |                                                                  |
|  Live Console    |                                                                  |
|  Config YAML     |                                                                  |
|  Settings        |                                                                  |
|                  |                                                                  |
|  --------------- |                                                                  |
|  WS: ● Connected |                                                                  |
|  API: ● Ready    |                                                                  |
+------------------+------------------------------------------------------------------+
```

- **Sidebar** (`240px` expanded, `68px` icon-only collapsed, slide-over drawer below `1024px`):
  - Brand mark: Gate geometric icon + "Gate Manager" + detected Gate version tag.
  - 7 primary routes with subtle active left pill indicator and live badges (e.g., player count pill on **Online Players**, unread error dot on **Live Console**, unsaved dot on **Config YAML**).
  - Footer telemetry strip: WebSocket connection indicator (`WS Connected / Reconnecting`) and Gate HTTP API bridge indicator (`Gate API: Connected / Off / Demo`).
- **Top Command Bar** (`56px` sticky):
  - **Proxy Mode vs Lite Mode Badge**:
    - `Proxy Mode` (`代理模式`): Cyan badge with Layers icon.
    - `Lite Mode` (`轻量模式`): Violet badge with Zap icon. Clicking navigates to `/routing`.
  - **Live vs Demo Mode Badge**:
    - `LIVE` (`实时模式`): Subtle emerald pill.
    - `DEMO` (`演示模式`): Amber outline pill with tooltip ("Simulated telemetry — configure Gate binary in Settings to switch to Live Mode") and quick switch popover.
  - **Runtime Status & Quick Controls**:
    - Status pill: `Running` (pulsing green), `Stopped` (slate), `Starting` / `Reloading` (blue spinner), `Error` (red).
    - Compact action buttons: Start (`Play`), Stop (`Square`, requires confirmation if players > 0), Restart (`RotateCw`), Hot Reload (`RefreshCw`).
  - **Theme Toggle**: Sun/Moon button (`dark` / `light`, stored in `localStorage["gate_manager_theme"]`).
  - **Language Switcher**: Segmented pill `中 | EN` (`zh-CN` default / `en-US`, stored in `localStorage["gate_manager_lang"]`).

### 2.4 Global Interaction Conventions
- **Toast Notifications**: Top-right stack (auto-dismiss 4s for success/info, sticky until closed for errors), showing actionable messages (e.g., "Config saved & Gate reloaded in 42ms").
- **Confirmation Modals**: Required for Stop Gate, Restart Gate, Delete Server/Route, Kick Player, Rollback Config.
- **Lite Mode Contextual Guard Banner**: Displayed on pages/tabs whose config keys are ignored by Gate in Lite mode (Online Players, Classic MOTD editor, Forwarding/Compression settings), explaining *why* and offering a direct link to Lite Routes or Mode Switch.
- **Keyboard Shortcuts**:
  - `Ctrl/Cmd + S`: Save changes on Config YAML / MOTD / Settings pages.
  - `/`: Focus search box on Live Console or Online Players.
  - `Escape`: Close open drawer/modal.

---

## 3. Page-by-Page Functional Specification

### 3.1 Overview Dashboard (`/`)
**Goal**: Give the admin an instant 3-second operational health readout and one-click lifecycle control.

1. **Hero Runtime Banner**:
   - Displays Gate runtime status, process uptime (`2d 14h 32m`), PID (or `SIMULATED` in Demo), Gate version, listening bind address (`0.0.0.0:25565`), active routing mode (`Proxy Mode` / `Lite Mode`), Connect endpoint status (if `connect.enabled`, shows `<name>.play.minekube.net` with copy button), and prominent lifecycle action buttons (`Start`, `Stop`, `Restart`, `Hot Reload`).
2. **4 KPI Metric Cards (4-col desktop / 2-col tablet / 1-col mobile)**:
   - **Online Players**: Current online / `showMaxPlayers`, sparkline trend, 24h peak subtitle. (In Lite Mode, labels as "Active Proxied Sessions" / "活跃转发连接").
   - **Connections & Throughput**: Current `connections/s` + live `Ingress / Egress` bandwidth (`KB/s` or `MB/s`).
   - **Backend Health**: `Healthy / Total` count (e.g., `3 / 4 Online`), average SLP latency in `ms`, badge alert if any backend is offline.
   - **Proxy Runtime Resources**: Gate process CPU %, RSS Memory (`MB`), open connections / goroutines.
3. **Real-Time Telemetry Charts (2-col grid)**:
   - Time range selector: `15m` | `1h` | `6h` | `24h`.
   - **Chart 1**: Online Players & Active Connections (dual-axis area/line chart).
   - **Chart 2**: Network Throughput (Ingress Cyan / Egress Emerald) & Login/Connection Rate.
4. **Backend Server Health Summary Card**:
   - In **Proxy Mode**: Lists registered `config.servers` with status dot (`online`/`degraded`/`offline`), server name, address, SLP latency (`ms`), online player count, detected server version, fallback badge (`try #1`), and per-row **Ping Now** button.
   - In **Lite Mode**: Lists `config.lite.routes` host patterns -> backend targets, strategy badge, cache TTL, and probe status.
   - Header CTA: "Manage Routing ->" (`/routing`).
5. **Recent Events & Warnings Card**:
   - Displays last 8 significant operational events (config reloads, backend down/recovered, quota/rate-limit spikes, startup/shutdown, validation warnings) with timestamps and "Open Live Console ->" (`/console`).

---

### 3.2 Servers & Routing (`/routing`)
**Goal**: Full visual management of both Gate **Proxy Mode** and **Lite Mode** routing without writing raw YAML.

1. **Mode Switcher Header Card**:
   - Two selectable cards side-by-side:
     - **Classic Proxy Mode (`lite.enabled: false`)**: Full proxy session management, server switching (`/server`), player info forwarding, unified MOTD, forced hosts & fallback chain.
     - **Lite Reverse Proxy Mode (`lite.enabled: true`)**: Ultra-thin hostname-based TCP/handshake routing with wildcards, multi-backend load balancing, PROXY protocol, ping caching, and offline fallback MOTD.
   - Switching modes calls `PUT /api/v1/routing/mode` and preserves both sections in `config.yml` so admins never lose configuration while experimenting.

2. **Classic Proxy Mode View** (Active badge when `lite.enabled === false`; editable with "Inactive in Lite Mode" warning banner if inspected while Lite is active):
   - **Backend Servers Table (`config.servers`)**:
     - Columns: Status Dot, Server Name (validated `^[a-zA-Z0-9._-]{1,63}$`), Address (`host:port`), Health & Latency (`ms`), Players Online, Fallback Position badge, Actions (`Ping`, `Edit`, `Delete`).
     - **Add / Edit Server Modal**: `name`, `address`, inline "Test SLP Connection" button showing live ping preview before saving.
     - Deletion guard: warns if the server is referenced in `try` or `forcedHosts` and offers automatic cleanup.
   - **Fallback Order (`config.try`)**:
     - Drag-and-drop (plus accessible Up/Down arrows) ordered list of registered server chips, with "+ Add Server to Fallback" dropdown.
     - Inline toggle for `config.failoverOnUnexpectedServerDisconnect` ("Auto-failover players to fallback server on unexpected backend disconnect").
   - **Forced Hosts (`config.forcedHosts`)**:
     - Table/Card editor mapping domain hostnames (e.g., `survival.example.com`, `creative.example.com`) -> ordered list of target server pills (multi-select from `config.servers`).
     - Validation: highlights unregistered server references in red (matching Gate's validator).

3. **Lite Mode Routes View** (`config.lite.routes`):
   - **Interactive Route Tester Bar**: Input any hostname (e.g., `skyblock.play.example.com`) -> calls `POST /api/v1/lite/routes/test` -> highlights the winning route card and displays resolved backend address(es) with `$1`/`$2` wildcard substitutions!
   - **Ordered Route Cards** (drag-and-drop or Up/Down reorder — order matters because Gate evaluates top-to-bottom):
     - Header: Route priority `#1`, Host pattern chips (`*.example.com`, `play.example.com`), Strategy pill (`sequential` | `random` | `round-robin` | `least-connections` | `lowest-latency`), Backend address badges with health status dots, feature badges (`PROXY Protocol`, `TCPShield`, `Modify VHost`, `Cache 10s`, `Fallback MOTD`), Edit/Duplicate/Delete buttons.
   - **Add / Edit Lite Route Drawer**:
     - `host[]`: Multi-tag input supporting wildcards (`*`, `?`) with inline syntax help.
     - `backend[]`: Multi-address list supporting `$1`, `$2` capture variables (warns if `$N` exceeds wildcard count in `host`, matching Gate's `lite/config.go` validator!).
     - `strategy`: Dropdown (`sequential`, `random`, `round-robin`, `least-connections`, `lowest-latency`).
     - `cachePingTTL`: Duration input (`10s`, `60s`, `3m`) + quick toggle "Disable Ping Cache (`-1s`)".
     - Toggles: `proxyProtocol`, `tcpShieldRealIP`, `modifyVirtualHost`.
     - **Offline Fallback Status (`fallback`)** toggleable section:
       - `motd` (with mini live Minecraft color preview)
       - `version.name` & `version.protocol` (e.g., `Offline`, `-1`)
       - `players.online` & `players.max` (optional)
       - `favicon` (optional upload / base64)

---

### 3.3 Online Players (`/players`)
**Goal**: Real-time visibility and moderation/routing control over connected players.

1. **Capability / Mode Banner**:
   - If `lite.enabled === true`: Info banner explaining that Gate Lite forwards TCP streams directly without terminating the Minecraft login/play protocol, so player sessions cannot be inspected or transferred.
   - If `live` mode and Gate's `api.enabled === false`: Actionable banner explaining that live player listing/actions require Gate's HTTP API (`api.enabled: true` in `config.yml`), with a one-click "Go to API Settings" button.
2. **Search & Filter Bar**:
   - Search input (matches username, UUID, IP, virtual host).
   - Server filter dropdown (`All Servers`, `lobby`, `survival`, ...).
   - Edition/Protocol filter (`All`, `Java`, `Bedrock`, specific protocol version).
   - Bulk action bar (appears when >= 1 checkbox selected): `Transfer Selected`, `Send Message`, `Kick Selected`.
   - Live count indicator + "Broadcast to All" CTA.
3. **Live Player Table** (fed by `GET /api/v1/players` and kept real-time by `/api/v1/ws/events`):
   - Columns:
     - Checkbox
     - **Player**: 28×28 crisp avatar square (deterministic geometric skin/head SVG fallback so it works 100% offline, optional external avatar), Username (bold), Edition badge (`Java` / `Bedrock` with XUID/DeviceOS tooltip when `bedrock` metadata is present), abbreviated UUID with click-to-copy.
     - **Version / Client**: e.g. `1.21.4` (`#769`) + client brand (`vanilla`, `fabric`, `lunarclient`), gracefully displaying `—` when null in stock Live API mode.
     - **Server**: Color-coded server pill (`lobby`, `survival`).
     - **Virtual Host**: e.g. `play.example.com` (or `—` if unavailable).
     - **Ping**: Color-coded latency (`24 ms` emerald, `92 ms` amber, `210 ms` red) + mini 5-bar signal indicator (or `—` if `pingMs === null`).
     - **Connected**: Live ticking duration (`14m 22s`) + remote IP (masked toggle for streamers/screenshots; `—` if null).
     - **Actions**: `Transfer` (`ArrowRightLeft`), `Message` (`MessageSquare` — disabled with clear tooltip when `capabilities.canSendMessage === false` in stock Gate Live mode, fully active in Demo mode), `Kick` (`UserX`).
4. **Action Modals**:
   - **Transfer Server**: Dropdown of registered servers (excluding player's current server, showing target health & player count).
   - **Send Message / Broadcast**: Supports `&`/`§` formatting codes with live single-line Minecraft text preview, target scope (`Selected Player(s)` / `Specific Server` / `All Players`), display type (`Chat` / `Action Bar`).
   - **Kick Player**: Custom disconnect reason editor (multi-line, supports `§`/`&` codes + preview) and quick presets (e.g., "Server Maintenance", "Rule Violation", "Idle Timeout").

---

### 3.4 MOTD & Server List Ping Editor (`/motd`)
**Goal**: WYSIWYG Minecraft Server List Ping studio with pixel-faithful live client preview.

1. **Two-Column Split Layout** (Left `58%` Editor / Right `42%` Sticky Live Preview):
   - **Target Selector** (top):
     - Default: Global Proxy Status (`config.status`).
     - Optional quick switcher to edit a specific **Lite Route Fallback Status** (`config.lite.routes[i].fallback`) if Lite routes exist.
   - **MOTD Editor**:
     - Mode tabs: **Visual Formatting (`§` / `&` + Hex)** vs **Raw JSON Component (`{"text":...}`)**.
     - **Formatting Toolbar**:
       - 16 standard Minecraft color swatches (`§0`–`§f`) with hex tooltips.
       - Custom **Hex Color Picker** (`&#RRGGBB` / JSON hex) + **2-Stop Gradient Generator** (select text -> apply smooth RGB gradient across characters!).
       - Style toggles: Bold (`§l`), Italic (`§o`), Underline (`§n`), Strikethrough (`§m`), Obfuscated (`§k`), Reset (`§r`).
       - Utilities: **Auto-Center Line 1 / Line 2** (computes Minecraft character pixel widths against ~270px server-list width), Insert Symbol popover (`➞`, `»`, `«`, `★`, `⚡`, `┃`, `•`), Convert `&` <-> `§`.
     - **2-Line Editor Input**: Explicit Line 1 and Line 2 textareas (or unified multi-line with soft line-count badge warning if > 2 lines, since Minecraft client displays 2 lines).
   - **Server List Metadata Controls**:
     - `showMaxPlayers` (number input, helper note: "Visual display only; does not enforce a hard player cap").
     - `versionName` (text input; placeholder: `Gate 1.7.2-1.21.4 (auto)`).
     - `logPingRequests` (toggle).
   - **Favicon Uploader & Editor**:
     - Drag-and-drop dropzone accepting `.png`, `.jpg`, `.webp` (max 2 MB).
     - Automatic square center-crop & crisp 64×64 PNG resize (client-side preview + server-side `POST /api/v1/motd/favicon` validation).
     - Buttons: `Upload Icon`, `Use Gate Default Icon`, `Clear Icon`.
2. **Right Panel — Live Minecraft Client Preview**:
   - Styled dark Minecraft Multiplayer Server List frame containing:
     - Crisp `image-rendering: pixelated` `64×64` favicon.
     - Editable preview server title (e.g. `My Gate Network`, local preview only).
     - Right-aligned `24/1000` player counter + green 5-bar latency icon (hover shows tooltip with version name).
     - **Live 2-line MOTD renderer**: accurately renders all 16 legacy colors, hex colors, bold/italic/underline/strikethrough, and animated `§k` obfuscated characters!
   - **Live Self-Ping Test Card**: Button "Test Live Server List Ping" calls `POST /api/v1/ping` against Gate's bind address and displays the actual wire response (latency, protocol, raw description JSON) alongside the preview.
3. **Sticky Save Footer**: Unsaved changes indicator, `Discard`, `Save`, `Save & Hot-Reload`.

---

### 3.5 Live Console & Logs (`/console`)
**Goal**: High-throughput real-time terminal viewer for Gate stdout/stderr and structured logs.

1. **Top Control Bar**:
   - **Level Filter Pills** (multi-select with live counts): `ALL`, `DEBUG` (slate), `INFO` (cyan/blue), `WARN` (amber), `ERROR` (red).
   - **Search Input**: Instant substring or `/regex/` toggle with match count (`3 / 18`) and Previous/Next match navigation.
   - **Stream Controls**:
     - `Pause` / `Resume` toggle (when paused, displays buffered badge `+N new`).
     - `Auto-scroll` lock toggle (automatically disengages when user scrolls up, shows floating "Jump to latest ↓" pill).
     - `Wrap Lines` toggle, `Timestamps` toggle.
   - **Utilities**: `Copy Filtered`, `Download .log` (triggers `GET /api/v1/logs?format=text`), `Clear View`.
   - **Connection Indicator**: WS `/api/v1/ws/logs` state pill (`Connected`, `Reconnecting in 2s...`).
2. **Virtualized Log Viewport**:
   - Renders up to 5,000 buffered log entries smoothly using windowing/virtualization.
   - Each row displays:
     - Timestamp (`HH:mm:ss.SSS`, muted)
     - Fixed-width Level Badge (`INFO`, `WARN`, `ERR `, `DBG `)
     - Source/Logger Tag (e.g. `proxy`, `lite`, `connect`, `api`, `manager`)
     - Log Message (with search highlight & ANSI/color stripping or rendering)
     - Optional expandable inline JSON structured fields (`player="Alex" server="survival" latency="18ms"`) for Gate's zap/logr structured log output.
3. **Footer Status Strip**: Total buffered lines, filtered lines, stream rate (`lines/s`), and in Demo Mode a subtle "Simulate Log Burst" test button.

---

### 3.6 Config YAML Editor (`/config`)
**Goal**: Power-user raw `config.yml` management with safety rails (validation, diff, backups, rollback, hot-reload).

1. **Editor Toolbar**:
   - File path pill (`/path/to/config.yml`), SHA-256 short hash (`#a3f91c`), Auto-Reload indicator (`Auto-Reload: ON` / `OFF`).
   - Actions: `Validate` (`CheckCircle`), `Compare Diff` (`GitCompare` toggle between Editor and Side-by-Side Diff vs Disk), `Save` (`Ctrl+S`), `Save & Reload` (primary emerald button), `Download YAML`, `Backups (N)` drawer toggle.
2. **Code Editor & Diagnostics Pane**:
   - CodeMirror YAML editor with line numbers, bracket/indent guides, search (`Ctrl+F`), and inline red/amber gutter diagnostics mapped from `POST /api/v1/config/validate`.
   - Collapsible **Validation Results Panel** at the bottom listing exact `Errors` (blocks save-and-reload) and `Warnings` (e.g., Lite-ignored settings, offline mode warning, compression=0 CPU warning — allows save with awareness).
3. **Backups & Rollback Drawer** (slide-over right panel `380px`):
   - "Create Snapshot" input + button (manual named backup).
   - Chronological list of automatic pre-save & manual snapshots (`timestamp`, `source: auto|manual|pre-rollback`, `note`, `size`, short hash).
   - Clicking any snapshot opens a **Diff Preview Modal** comparing Snapshot vs Current `config.yml`, with a **Rollback to This Version** button (automatically saves current file as a `pre-rollback` backup before restoring!).
4. **Hot-Reload & Restart Awareness**:
   - In Gate v0.84.17, live hot-reload (`ApplyConfig` / `ApplyLiveConfig`) applies **only** to `config.lite.routes` (when Lite mode is already enabled), while Classic backend server add/remove can be applied live via `RegisterServer`/`UnregisterServer` RPCs. All other `config.yml` edits (`bind`, `onlineMode`, `forwarding`, `status`, `quota`, `connect`, `lite.enabled` switch, etc.) require a graceful restart.
   - Whenever any validation or save response returns `restartRequired: true`, the UI displays a crisp amber **"Restart Required to Apply"** banner with a one-click **Restart Gate Now** CTA (and shows a green **"Applied Live"** toast when `hotReloadable: true`).
5. **Concurrency Safety**: Sends `expectedHash` on `PUT /api/v1/config/raw`. If `config.yml` was modified externally on disk, backend returns `409 Conflict` and UI offers "Reload from Disk" or "Overwrite Anyway".

---

### 3.7 Network & Security Settings (`/settings`)
**Goal**: Structured forms for every major Minekube Gate operational setting plus Gate Manager's own runtime configuration.

Organized into 6 clean vertical sub-tabs on the left of the Settings page:

| Sub-Tab | Gate `config.yml` Fields / Panel Settings | Key UI Controls & Validation |
| :--- | :--- | :--- |
| **1. Core & Network** | `config.bind`, `config.onlineMode`, `config.onlineModeKickExistingPlayers`, `config.forceKeyAuthentication`, `config.connectionTimeout`, `config.readTimeout`, `config.writeTimeout`, `config.acceptTransfers`, `config.bungeePluginChannelEnabled`, `config.builtinCommands`, `config.requireBuiltinCommandPermissions`, `config.announceProxyCommands`, `config.announceForge`, `config.brandSuffix`, `config.shutdownReason`, `config.debug`, `noAutoReload` | Bind `host:port` validation; Duration inputs (`5s`, `30s`, `10s`); Offline-mode security warning banner; Built-in command toggles. |
| **2. Forwarding & Proxy Protocol** | `config.forwarding.mode` (`none`/`legacy`/`bungeeguard`/`velocity`), `config.forwarding.velocitySecret`, `config.forwarding.bungeeGuardSecret`, `config.proxyProtocol`, `config.proxyProtocolBackend`, `config.proxyProtocolTrustedProxies[]`, `config.shouldPreventClientProxyConnections` | Radio cards for forwarding modes with Paper/Fabric/Forge compatibility hints; Masked secret input + show/hide + **Generate 32-char Secret** button; CIDR list editor with Gate's default RFC1918 trusted proxies preview + `0.0.0.0/0` security warning. |
| **3. Compression & Rate Limits** | `config.compression.threshold`, `config.compression.level` (`-1`..`9`), `config.quota.connections` (`enabled`, `ops`, `burst`, `maxEntries`), `config.quota.logins` (`enabled`, `ops`, `burst`, `maxEntries`), `config.packetLimiter` (`interval`, `packetsPerSecond`, `bytesPerSecond`) | Compression level slider (`-1 Default`, `0 None`, `1–9 Zlib`); Connection & Login token-bucket cards; Packet flood limiter card (`-1` disables dimension). |
| **4. Minekube Connect** | `connect.enabled`, `connect.name`, `connect.allowOfflineModePlayers`, `connect.enforcePassthrough`, `connect.watchServiceAddr`, `connect.tokenFilePath`, `connect.service` (`enabled`, `addr`, `publicTunnelServiceAddr`, `overrideRegistration`) | Live public endpoint preview (`<name>.play.minekube.net`); Advanced collapsible block for WatchService URL & self-hosted Connect service. |
| **5. Query, API & Cross-Play** | `config.query` (`enabled`, `port`, `showPlugins`), `api` (`enabled`, `bind`), `healthService` (`enabled`, `bind`), `config.bedrock` (`enabled`, `geyserListenAddr`, `usernameFormat`, `preserveDotPrefix`, `managed`), `config.via` (`enabled`, `mode`, `bind`, `version`) | Highlighted callout on `api.enabled` showing that Gate Manager uses Gate's API for live player ops; gRPC Health probe config for Kubernetes; quick Bedrock (Geyser/Floodgate) and ViaLite cross-play toggles. |
| **6. Manager Runtime** | Stored in panel config (`manager.json`, **not** `config.yml`): `runtimeMode` (`auto`/`live`/`demo`), `gateBinaryPath`, `configPath`, `workingDir`, `extraArgs[]`, `autoStart`, `autoRestart`, `restartDelayMs`, `slpProbeIntervalSec`, `maxBackups`, `panelApiTokenEnabled` | **Detect Binary** button (`POST /api/v1/settings/manager/detect-binary`) displaying found path & Gate version; optional **Download Gate Binary** button (`POST /api/v1/settings/manager/install-binary`) to fetch official GitHub Release binary with SHA-256 verification; Live vs Demo mode switcher; Config path picker & auto-restart policy. |

Each Gate sub-tab (`1–5`) shares a floating **Save & Apply** bar that validates before persisting to `config.yml` and optionally reloads Gate. Sub-tab `6` saves immediately to Manager settings.

---

## 4. Internationalization (i18n) Specification

- **Default Locale**: `zh-CN` (Simplified Chinese).
- **Supported Locales**: `zh-CN`, `en-US`.
- **Storage**: `localStorage.getItem('gate_manager_lang') ?? 'zh-CN'`.
- **Structure**: Flat dot-notation or nested TypeScript dictionary modules (`src/i18n/zh-CN.ts`, `src/i18n/en-US.ts`) with compile-time key parity (`type TranslationKey = keyof typeof zhCN`) so missing keys fail TypeScript build!

### Canonical Bilingual Glossary

| Key | `zh-CN` (Default) | `en-US` |
| :--- | :--- | :--- |
| `nav.overview` | 总览仪表盘 | Overview |
| `nav.routing` | 服务器与路由 | Servers & Routing |
| `nav.players` | 在线玩家 | Online Players |
| `nav.motd` | MOTD 与状态预览 | MOTD & Ping Editor |
| `nav.console` | 实时控制台 | Live Console |
| `nav.config` | YAML 配置编辑 | Config YAML |
| `nav.settings` | 网络与安全设置 | Network & Settings |
| `mode.proxy` | 代理模式 (Proxy) | Proxy Mode |
| `mode.lite` | 轻量模式 (Lite) | Lite Mode |
| `runtime.live` | 实时运行 | Live Mode |
| `runtime.demo` | 演示模式 | Demo Mode |
| `status.running` | 运行中 | Running |
| `status.stopped` | 已停止 | Stopped |
| `status.starting` | 启动中 | Starting |
| `status.reloading` | 重载中 | Reloading |
| `status.error` | 异常 | Error |
| `action.start` | 启动 | Start |
| `action.stop` | 停止 | Stop |
| `action.restart` | 重启 | Restart |
| `action.reload` | 热重载配置 | Hot Reload |
| `routing.servers` | 后端服务器 | Backend Servers |
| `routing.try` | 默认回退顺序 (try) | Fallback Order (try) |
| `routing.forcedHosts` | 强制域名路由 | Forced Hosts |
| `routing.liteRoutes` | Lite 路由规则 | Lite Routes |
| `players.transfer` | 传送至服务器 | Transfer Server |
| `players.kick` | 踢出玩家 | Kick Player |
| `players.message` | 发送消息 | Send Message |
| `config.backup` | 配置备份与回滚 | Backups & Rollback |
| `settings.forwarding` | 玩家信息转发 | Player Forwarding |
| `settings.quota` | 速率限制与防刷 | Quota & Rate Limits |
| `settings.connect` | Minekube Connect 隧道 | Minekube Connect |

---

## 5. REST & WebSocket API Contract (`/api/v1/...`)

This contract is the **single source of truth** between the backend and frontend builders.

### 5.1 Transport, Envelope & Error Conventions

- **Base Path**: `/api/v1`
- **Content-Type**: `application/json; charset=utf-8` (except `POST /api/v1/motd/favicon` multipart upload and `GET /api/v1/logs?format=text` plain-text download).
- **Timestamps**: RFC 3339 / ISO-8601 UTC strings (e.g., `"2026-12-24T07:45:12.345Z"`).
- **CORS**: Backend should allow `http://localhost:5173` and `http://127.0.0.1:5173` (methods `GET, POST, PUT, PATCH, DELETE, OPTIONS`, headers `Content-Type, Authorization, X-API-Token`) in development.
- **Optional Auth Header**: If panel auth is enabled in Manager settings, frontend sends `Authorization: Bearer <token>` (REST) and `?token=<token>` (WebSocket). Disabled by default for seamless local ops.

#### Standard Success Envelope
```json
{
  "ok": true,
  "data": { }
}
```

#### Standard Error Envelope
```json
{
  "ok": false,
  "error": {
    "code": "CONFIG_CONFLICT",
    "message": "config.yml was modified externally since you loaded it.",
    "details": {
      "expectedHash": "a3f91c...",
      "actualHash": "b82e01..."
    }
  }
}
```

#### Canonical Error Codes & HTTP Statuses
| HTTP | Code | Meaning |
| :--- | :--- | :--- |
| `400` | `INVALID_REQUEST` | Malformed JSON, missing required field, invalid query param |
| `401` | `UNAUTHORIZED` | Missing/invalid API token (when auth enabled) |
| `404` | `NOT_FOUND` | Server, route, player UUID, or backup ID does not exist |
| `409` | `CONFIG_CONFLICT` | `expectedHash` mismatch on `PUT /api/v1/config/raw` |
| `409` | `ALREADY_EXISTS` | Duplicate server name or conflict state (e.g., Gate already running) |
| `422` | `VALIDATION_FAILED` | YAML / Gate schema validation errors (`details.errors[]`) |
| `501` | `UNSUPPORTED_IN_MODE` | Action unavailable in Lite mode or when Gate HTTP API is disabled |
| `503` | `GATE_UNAVAILABLE` | Gate process not running or Gate binary not found in Live mode |
| `500` | `INTERNAL_ERROR` | Unexpected server error |

---

### 5.2 Complete Endpoint Index

| Domain | Method | Path | Purpose |
| :--- | :--- | :--- | :--- |
| **Runtime** | `GET` | `/api/v1/status` | Overall Gate + Manager status & KPI summary |
| | `POST` | `/api/v1/runtime/start` | Start Gate process (or Demo simulator) |
| | `POST` | `/api/v1/runtime/stop` | Gracefully stop Gate process |
| | `POST` | `/api/v1/runtime/restart` | Restart Gate process |
| | `POST` | `/api/v1/runtime/reload` | Trigger config hot-reload |
| | `GET` | `/api/v1/metrics` | Current + historical time-series metrics |
| **Routing** | `GET` | `/api/v1/routing` | Unified Proxy + Lite routing state & backend health |
| | `PUT` | `/api/v1/routing/mode` | Switch between Proxy Mode and Lite Mode |
| | `POST` | `/api/v1/servers` | Add Proxy backend server |
| | `PUT` | `/api/v1/servers/:name` | Update Proxy backend server (rename/address) |
| | `DELETE` | `/api/v1/servers/:name` | Remove Proxy backend server |
| | `PUT` | `/api/v1/routing/try` | Update `try` fallback order & unexpected disconnect failover |
| | `PUT` | `/api/v1/routing/forced-hosts` | Update `forcedHosts` map |
| | `PUT` | `/api/v1/lite/routes` | Replace/reorder full `lite.routes` array |
| | `POST` | `/api/v1/lite/routes/test` | Test virtual host matching against `lite.routes` |
| | `POST` | `/api/v1/ping` | On-demand Minecraft SLP ping probe for any `host:port` |
| **Players** | `GET` | `/api/v1/players` | List online players with filter/sort |
| | `POST` | `/api/v1/players/:uuid/transfer` | Transfer player to another registered server |
| | `POST` | `/api/v1/players/:uuid/kick` | Kick player with formatted reason |
| | `POST` | `/api/v1/players/:uuid/message` | Send chat/actionbar message to player |
| | `POST` | `/api/v1/players/broadcast` | Broadcast message to all players or a specific server |
| **MOTD** | `GET` | `/api/v1/motd` | Fetch `config.status` MOTD/ping config |
| | `PUT` | `/api/v1/motd` | Save `config.status` MOTD/ping config (+ optional reload) |
| | `POST` | `/api/v1/motd/favicon` | Upload image -> validated `64x64` PNG data URI |
| **Console** | `GET` | `/api/v1/logs` | Fetch historical buffered logs (JSON or plain-text download) |
| **Config** | `GET` | `/api/v1/config/raw` | Get raw `config.yml`, SHA-256 hash, mtime, diagnostics |
| | `POST` | `/api/v1/config/validate` | Dry-run validate YAML string against Gate schema |
| | `PUT` | `/api/v1/config/raw` | Save raw `config.yml` (with auto-backup & optional reload) |
| | `GET` | `/api/v1/config/backups` | List config backups |
| | `GET` | `/api/v1/config/backups/:id` | Get raw YAML content of a backup |
| | `POST` | `/api/v1/config/backups` | Create manual named snapshot |
| | `POST` | `/api/v1/config/backups/:id/rollback` | Restore backup (with safety snapshot & optional reload) |
| **Settings** | `GET` | `/api/v1/settings/gate` | Get structured Gate network/security/connect/query/API config |
| | `PUT` | `/api/v1/settings/gate` | Update structured Gate settings (+ optional reload) |
| | `GET` | `/api/v1/settings/manager` | Get Gate Manager runtime settings |
| | `PUT` | `/api/v1/settings/manager` | Update Gate Manager settings (incl. Live/Demo mode) |
| | `POST` | `/api/v1/settings/manager/detect-binary` | Probe/validate `gate` binary path & version |
| | `POST` | `/api/v1/settings/manager/install-binary` | Download official Gate release binary (SHA-256 verified) |
| **Realtime** | `WS` | `/api/v1/ws/logs` | Live log streaming with level/search filtering & pause |
| | `WS` | `/api/v1/ws/events` | Live runtime, metrics, backend health, player & config events |

---

### 5.3 Detailed REST Endpoint Payloads

#### 5.3.1 System Status & Runtime Lifecycle

**`GET /api/v1/status`**
```json
{
  "ok": true,
  "data": {
    "runtimeState": "running",
    "panelMode": "demo",
    "proxyMode": "proxy",
    "gateVersion": "v0.84.17",
    "pid": 18420,
    "startedAt": "2026-12-24T05:10:00Z",
    "uptimeSeconds": 9312,
    "bind": "0.0.0.0:25565",
    "onlineMode": true,
    "configPath": "./data/config.yml",
    "noAutoReload": false,
    "restartRequired": false,
    "lastReloadAt": "2026-12-24T07:12:44Z",
    "gateApi": {
      "enabled": true,
      "bind": "localhost:8080",
      "connected": true
    },
    "connect": {
      "enabled": false,
      "name": "",
      "endpoint": ""
    },
    "summary": {
      "onlinePlayers": 24,
      "maxPlayers": 1000,
      "peakPlayers24h": 41,
      "activeConnections": 26,
      "connectionsPerSec": 1.4,
      "ingressBytesPerSec": 184320,
      "egressBytesPerSec": 412672,
      "serversOnline": 3,
      "serversTotal": 4,
      "avgBackendLatencyMs": 14,
      "cpuPercent": 2.8,
      "memoryMB": 48.5,
      "goroutines": 64
    },
    "recentEvents": [
      {
        "id": "evt_01",
        "timestamp": "2026-12-24T07:40:02Z",
        "severity": "warn",
        "type": "server.offline",
        "message": "Backend server 'minigames' (127.0.0.1:25569) failed SLP probe: connection refused"
      }
    ]
  }
}
```
> `runtimeState`: `"stopped" | "starting" | "running" | "reloading" | "stopping" | "error"`  
> `panelMode`: `"live" | "demo"`  
> `proxyMode`: `"proxy" | "lite"`

**`POST /api/v1/runtime/start` | `stop` | `restart` | `reload`**
- Request (`stop` optional body): `{ "gracefulTimeoutMs": 5000 }`
- Request (`start` / `restart` / `reload`): `{}` (empty body accepted)
- Response (`200 OK`):
```json
{
  "ok": true,
  "data": {
    "action": "reload",
    "runtimeState": "running",
    "durationMs": 38,
    "hotReloadable": true,
    "restartRequired": false,
    "message": "Configuration reloaded successfully"
  }
}
```

**`GET /api/v1/metrics?range=1h`** (`range`: `"15m" | "1h" | "6h" | "24h"`, default `"1h"`)
```json
{
  "ok": true,
  "data": {
    "range": "1h",
    "intervalSeconds": 30,
    "points": [
      {
        "timestamp": "2026-12-24T07:40:00Z",
        "onlinePlayers": 24,
        "activeConnections": 26,
        "connectionsPerSec": 1.4,
        "ingressBytesPerSec": 184320,
        "egressBytesPerSec": 412672,
        "cpuPercent": 2.8,
        "memoryMB": 48.5
      }
    ]
  }
}
```

---

#### 5.3.2 Servers & Routing

**`GET /api/v1/routing`**
```json
{
  "ok": true,
  "data": {
    "proxyMode": "proxy",
    "liteEnabled": false,
    "servers": [
      {
        "name": "lobby",
        "address": "127.0.0.1:25566",
        "tryIndex": 0,
        "health": {
          "status": "online",
          "latencyMs": 8,
          "onlinePlayers": 9,
          "maxPlayers": 100,
          "versionName": "Paper 1.21.4",
          "protocol": 769,
          "motd": "§aMain Lobby",
          "checkedAt": "2026-12-24T07:44:50Z",
          "error": ""
        }
      }
    ],
    "try": ["lobby", "survival"],
    "failoverOnUnexpectedServerDisconnect": true,
    "forcedHosts": {
      "survival.example.com": ["survival", "lobby"],
      "creative.example.com": ["creative"]
    },
    "lite": {
      "enabled": false,
      "routes": [
        {
          "host": ["play.example.com", "*.example.com"],
          "backend": ["127.0.0.1:25566", "127.0.0.1:25567"],
          "strategy": "lowest-latency",
          "proxyProtocol": false,
          "tcpShieldRealIP": false,
          "modifyVirtualHost": false,
          "cachePingTTL": "10s",
          "fallback": {
            "motd": "§cServer is currently under maintenance\n§7Please check back soon!",
            "version": { "name": "Maintenance", "protocol": -1 },
            "players": { "online": 0, "max": 0 },
            "favicon": ""
          },
          "backendHealth": [
            { "address": "127.0.0.1:25566", "status": "online", "latencyMs": 8, "checkedAt": "2026-12-24T07:44:50Z" },
            { "address": "127.0.0.1:25567", "status": "online", "latencyMs": 14, "checkedAt": "2026-12-24T07:44:50Z" }
          ]
        }
      ]
    }
  }
}
```

**`PUT /api/v1/routing/mode`**
- Request: `{ "liteEnabled": true, "reload": true }`
- Response: `{ "ok": true, "data": { "proxyMode": "lite", "liteEnabled": true, "warnings": ["..."] } }`

**`POST /api/v1/servers`**
- Request: `{ "name": "skyblock", "address": "127.0.0.1:25570", "addToTry": false, "reload": true }`
- Response (`201 Created`): returns created `BackendServer` object.

**`PUT /api/v1/servers/:name`**
- Request: `{ "newName": "skyblock-1", "address": "127.0.0.1:25570", "reload": true }`
- Note: If `newName` differs from `:name`, backend updates references inside `try` and `forcedHosts` automatically.

**`DELETE /api/v1/servers/:name?cleanupRefs=true&reload=true`**
- Response: `{ "ok": true, "data": { "deleted": "skyblock", "removedFromTry": true, "updatedForcedHosts": ["sky.example.com"] } }`

**`PUT /api/v1/routing/try`**
- Request: `{ "try": ["lobby", "survival"], "failoverOnUnexpectedServerDisconnect": true, "reload": true }`

**`PUT /api/v1/routing/forced-hosts`**
- Request: `{ "forcedHosts": { "survival.example.com": ["survival", "lobby"] }, "reload": true }`

**`PUT /api/v1/lite/routes`**
- Request: `{ "routes": [ /* LiteRouteInput[] */ ], "reload": true }`
- Response: `{ "ok": true, "data": { "routes": [ /* LiteRoute[] */ ], "warnings": [] } }`

**`POST /api/v1/lite/routes/test`**
- Request: `{ "host": "survival.example.com" }`
- Response:
```json
{
  "ok": true,
  "data": {
    "matched": true,
    "routeIndex": 0,
    "matchedPattern": "*.example.com",
    "captures": ["survival"],
    "resolvedBackends": ["survival.internal:25565"],
    "strategy": "sequential"
  }
}
```

**`POST /api/v1/ping`**
- Request: `{ "address": "127.0.0.1:25566", "virtualHost": "play.example.com", "protocol": 769, "timeoutMs": 3000 }`
- Response:
```json
{
  "ok": true,
  "data": {
    "address": "127.0.0.1:25566",
    "status": "online",
    "latencyMs": 11,
    "versionName": "Paper 1.21.4",
    "protocol": 769,
    "onlinePlayers": 9,
    "maxPlayers": 100,
    "motd": "§aMain Lobby",
    "motdRaw": { "text": "Main Lobby", "color": "green" },
    "favicon": "data:image/png;base64,...",
    "checkedAt": "2026-12-24T07:45:01Z",
    "error": ""
  }
}
```

---

#### 5.3.3 Online Players

**`GET /api/v1/players?search=&server=&protocol=&sort=ping&order=asc`**
```json
{
  "ok": true,
  "data": {
    "supported": true,
    "unsupportedReason": "",
    "capabilities": {
      "canList": true,
      "canTransfer": true,
      "canKick": true,
      "canSendMessage": true,
      "canBroadcast": true
    },
    "total": 24,
    "players": [
      {
        "uuid": "069a79f4-44e9-4726-a5be-fca90e38aaf5",
        "username": "Notch",
        "edition": "java",
        "protocol": 769,
        "versionName": "1.21.4",
        "clientBrand": "vanilla",
        "server": "lobby",
        "virtualHost": "play.example.com",
        "remoteAddr": "203.0.113.42",
        "pingMs": 28,
        "connectedAt": "2026-12-24T07:21:10Z",
        "bedrock": null
      }
    ]
  }
}
```
> When `lite.enabled === true` (or in Live mode with `api.enabled === false`), returns `200 OK` with `supported: false`, `unsupportedReason: "LITE_MODE_ACTIVE" | "GATE_API_DISABLED" | "GATE_API_UNREACHABLE"`, and `players: []`. In stock Gate v0.84.17 Live mode without a custom Go plugin, `capabilities.canSendMessage` and `capabilities.canBroadcast` are `false` (calling those endpoints returns `501 UNSUPPORTED_IN_MODE`), and `protocol`, `versionName`, `clientBrand`, `virtualHost`, `remoteAddr`, `pingMs`, `connectedAt` may be `null`. In Demo mode, all capabilities are `true` and all fields are populated.

**`POST /api/v1/players/:uuid/transfer`**
- Request: `{ "server": "survival" }`
- Response: `{ "ok": true, "data": { "uuid": "...", "fromServer": "lobby", "toServer": "survival" } }`

**`POST /api/v1/players/:uuid/kick`**
- Request: `{ "reason": "§cYou were kicked by an administrator." }`
- Response: `{ "ok": true, "data": { "uuid": "...", "kicked": true } }`

**`POST /api/v1/players/:uuid/message`**
- Request: `{ "message": "§aWelcome to the network!", "type": "chat" }` (`type`: `"chat" | "actionbar"`)
- Response: `{ "ok": true, "data": { "uuid": "...", "delivered": true } }`

**`POST /api/v1/players/broadcast`**
- Request: `{ "message": "§e[Notice] Server restart in 5 minutes.", "type": "chat", "server": "" }` (`server` empty = all online players)
- Response: `{ "ok": true, "data": { "recipients": 24 } }`

---

#### 5.3.4 MOTD & Server List Ping Editor

**`GET /api/v1/motd`**
```json
{
  "ok": true,
  "data": {
    "motd": "§bA Gate Proxy\n§bVisit ➞ §fgithub.com/minekube/gate",
    "showMaxPlayers": 1000,
    "versionName": "",
    "favicon": "data:image/png;base64,...",
    "logPingRequests": false,
    "liteIgnored": false
  }
}
```

**`PUT /api/v1/motd`**
- Request:
```json
{
  "motd": "&#10B981§lGate Network §7| §f1.20 - 1.21.4\n§7Survival • Skyblock • Creative",
  "showMaxPlayers": 1000,
  "versionName": "Gate 1.21.4",
  "favicon": "data:image/png;base64,...",
  "logPingRequests": false,
  "reload": true
}
```
- Response: `{ "ok": true, "data": { /* updated MotdConfig */ } }`

**`POST /api/v1/motd/favicon`**
- Accepts `multipart/form-data` (`file` field) OR `application/json` (`{ "dataUri": "data:image/..." }`).
- Backend validates format (`png`/`jpeg`/`webp`, max 2MB), center-crops and resizes to `64×64` PNG, returns:
```json
{
  "ok": true,
  "data": {
    "favicon": "data:image/png;base64,iVBORw0KGgo...",
    "width": 64,
    "height": 64,
    "bytes": 4120
  }
}
```

---

#### 5.3.5 Config YAML Editor & Backups

**`GET /api/v1/config/raw`**
```json
{
  "ok": true,
  "data": {
    "path": "./data/config.yml",
    "yaml": "config:\n  bind: 0.0.0.0:25565\n...",
    "hash": "a3f91c2b8d7e4a...",
    "modifiedAt": "2026-12-24T07:12:44Z",
    "noAutoReload": false,
    "validation": {
      "valid": true,
      "errors": [],
      "warnings": []
    }
  }
}
```

**`POST /api/v1/config/validate`**
- Request: `{ "yaml": "config:\n  bind: 0.0.0.0:25565\n..." }`
- Response:
```json
{
  "ok": true,
  "data": {
    "valid": false,
    "hotReloadable": false,
    "restartRequired": true,
    "restartReason": "Changes outside config.lite.routes require a graceful Gate restart",
    "errors": [
      {
        "code": "INVALID_TRY_SERVER",
        "path": "config.try[0]",
        "line": 12,
        "message": "Fallback/try server \"hub\" must be registered under config.servers"
      }
    ],
    "warnings": [
      {
        "code": "OFFLINE_MODE_WARNING",
        "path": "config.onlineMode",
        "line": 4,
        "message": "Proxy is running in offline mode!"
      }
    ]
  }
}
```

**`PUT /api/v1/config/raw`**
- Request:
```json
{
  "yaml": "config:\n  bind: 0.0.0.0:25565\n...",
  "expectedHash": "a3f91c2b8d7e4a...",
  "reload": true,
  "backupNote": "Added skyblock server"
}
```
- Response (`200 OK`):
```json
{
  "ok": true,
  "data": {
    "hash": "f72d10a9e4c3b...",
    "modifiedAt": "2026-12-24T07:48:11Z",
    "backupId": "bkp_20261224_074811_a3f91c",
    "reloaded": true,
    "hotReloadable": false,
    "restartRequired": true,
    "restartReason": "Changes to config.servers / config.status require restart or live server RPC",
    "validation": { "valid": true, "hotReloadable": false, "restartRequired": true, "errors": [], "warnings": [] }
  }
}
```

**`GET /api/v1/config/backups`**
```json
{
  "ok": true,
  "data": {
    "backups": [
      {
        "id": "bkp_20261224_074811_a3f91c",
        "createdAt": "2026-12-24T07:48:11Z",
        "hash": "a3f91c2b8d7e4a...",
        "sizeBytes": 2480,
        "source": "auto",
        "note": "Added skyblock server"
      }
    ]
  }
}
```

**`GET /api/v1/config/backups/:id`** -> `{ "ok": true, "data": { "id": "...", "createdAt": "...", "hash": "...", "note": "...", "yaml": "..." } }`

**`POST /api/v1/config/backups`** -> Request: `{ "note": "Before Lite migration" }` -> Response (`201`): created `ConfigBackup` metadata.

**`POST /api/v1/config/backups/:id/rollback`**
- Request: `{ "reload": true }`
- Response: `{ "ok": true, "data": { "restoredId": "bkp_...", "safetyBackupId": "bkp_...", "hash": "...", "reloaded": true } }`

---

#### 5.3.6 Network, Security & Manager Settings

**`GET /api/v1/settings/gate`** & **`PUT /api/v1/settings/gate`**
```json
{
  "ok": true,
  "data": {
    "noAutoReload": false,
    "network": {
      "bind": "0.0.0.0:25565",
      "onlineMode": true,
      "onlineModeKickExistingPlayers": false,
      "forceKeyAuthentication": true,
      "connectionTimeout": "5s",
      "readTimeout": "30s",
      "writeTimeout": "10s",
      "acceptTransfers": false,
      "bungeePluginChannelEnabled": true,
      "builtinCommands": true,
      "requireBuiltinCommandPermissions": false,
      "announceProxyCommands": true,
      "announceForge": false,
      "brandSuffix": "",
      "shutdownReason": "§cGate proxy is shutting down...\nPlease reconnect in a moment!",
      "debug": false
    },
    "forwarding": {
      "mode": "velocity",
      "velocitySecret": "••••••••",
      "bungeeGuardSecret": "",
      "proxyProtocol": false,
      "proxyProtocolBackend": false,
      "proxyProtocolTrustedProxies": ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
      "shouldPreventClientProxyConnections": false
    },
    "compression": {
      "threshold": 256,
      "level": -1
    },
    "quota": {
      "connections": { "enabled": true, "ops": 5, "burst": 10, "maxEntries": 1000 },
      "logins": { "enabled": true, "ops": 0.4, "burst": 3, "maxEntries": 1000 }
    },
    "packetLimiter": {
      "interval": "7s",
      "packetsPerSecond": 500,
      "bytesPerSecond": -1
    },
    "connect": {
      "enabled": false,
      "name": "",
      "allowOfflineModePlayers": false,
      "enforcePassthrough": false,
      "watchServiceAddr": "wss://watch-connect.minekube.net",
      "tokenFilePath": "connect.json",
      "service": {
        "enabled": false,
        "addr": "localhost:8443",
        "publicTunnelServiceAddr": "ws://localhost:8080/tunnel",
        "overrideRegistration": false
      }
    },
    "query": {
      "enabled": false,
      "port": 25577,
      "showPlugins": false
    },
    "api": {
      "enabled": true,
      "bind": "localhost:8080"
    },
    "healthService": {
      "enabled": false,
      "bind": "0.0.0.0:9090"
    },
    "bedrock": {
      "enabled": false,
      "geyserListenAddr": "0.0.0.0:19132",
      "usernameFormat": ".%s",
      "preserveDotPrefix": false,
      "managedEnabled": true
    },
    "via": {
      "enabled": false,
      "mode": "subprocess",
      "bind": "",
      "version": "auto"
    }
  }
}
```
> **Secret Handling Rule**: On `GET /api/v1/settings/gate`, return actual secret or masked sentinel `"__UNCHANGED__"` (recommended: return a separate `velocitySecretSet: boolean` + masked display or plaintext on local-only panel; if `PUT` sends `"__UNCHANGED__"`, backend preserves the existing secret). Let's standardize: `PUT` accepts optional `reload: boolean`, and if `velocitySecret` / `bungeeGuardSecret` is omitted or `"__UNCHANGED__"`, backend preserves the existing value.

**`GET /api/v1/settings/manager`** & **`PUT /api/v1/settings/manager`**
```json
{
  "ok": true,
  "data": {
    "runtimeMode": "auto",
    "effectiveMode": "demo",
    "gateBinaryPath": "",
    "configPath": "./data/config.yml",
    "workingDir": "./data",
    "extraArgs": [],
    "autoStart": false,
    "autoRestart": true,
    "restartDelayMs": 3000,
    "slpProbeIntervalSec": 15,
    "maxBackups": 30
  }
}
```

**`POST /api/v1/settings/manager/detect-binary`**
- Request: `{ "binaryPath": "C:\\Tools\\gate.exe" }` (empty = search `$PATH` and local `./bin/`)
- Response:
```json
{
  "ok": true,
  "data": {
    "found": true,
    "path": "C:\\Tools\\gate.exe",
    "version": "v0.84.17",
    "os": "windows",
    "arch": "amd64",
    "error": ""
  }
}
```

**`POST /api/v1/settings/manager/install-binary`**
- Request: `{ "version": "latest" }` (or exact tag e.g. `"v0.84.17"`)
- Response:
```json
{
  "ok": true,
  "data": {
    "installed": true,
    "path": "./data/bin/gate.exe",
    "version": "v0.84.17",
    "sha256Verified": true
  }
}
```

---

#### 5.3.7 Historical Logs (REST)

**`GET /api/v1/logs?limit=200&level=&search=&beforeId=&format=json`**
- `format=text`: Returns `Content-Type: text/plain; charset=utf-8` with `Content-Disposition: attachment; filename="gate-logs-20261224.log"`.
- `format=json` (default):
```json
{
  "ok": true,
  "data": {
    "entries": [
      {
        "id": 1042,
        "timestamp": "2026-12-24T07:45:12.120Z",
        "level": "INFO",
        "logger": "proxy",
        "message": "connected player to server",
        "fields": { "player": "Notch", "server": "lobby", "addr": "203.0.113.42" },
        "raw": "2026-12-24T07:45:12.120Z\tINFO\tproxy\tconnected player to server\t{\"player\":\"Notch\"}"
      }
    ],
    "hasMore": true
  }
}
```

---

### 5.4 WebSocket Contracts

Both WebSocket endpoints use JSON text frames with a uniform envelope:
```json
{
  "type": "<event_type>",
  "timestamp": "2026-12-24T07:45:12.345Z",
  "payload": { }
}
```
Heartbeat: Server responds to `{ "type": "ping" }` with `{ "type": "pong", "timestamp": "..." }`. Frontend reconnects with exponential backoff (`1s -> 2s -> 4s -> max 15s`).

#### 5.4.1 Live Log Stream — `WS /api/v1/ws/logs`
- **Query Params**: `?tail=200` (initial ring-buffer snapshot size, default 200, max 1000).
- **Server -> Client Messages**:
  - `log.snapshot`: `{ "entries": LogEntry[] }` (sent once immediately on connect)
  - `log.entry`: `LogEntry` (streamed in real time)
  - `log.dropped`: `{ "count": number }` (if client falls behind slow-consumer buffer)
  - `pong`: `{}`
- **Client -> Server Messages**:
  - `log.filter`: `{ "levels": ["INFO", "WARN", "ERROR"], "search": "lobby" }` (optional server-side filtering; client also filters locally)
  - `log.pause`: `{}` / `log.resume`: `{}`
  - `ping`: `{}`

#### 5.4.2 Operational Events Bus — `WS /api/v1/ws/events`
- **Server -> Client Messages**:
  - `runtime.status`: Partial or full `SystemStatus` snapshot whenever Gate starts, stops, reloads, errors, or switches Live/Demo/Proxy/Lite mode.
  - `metrics.tick`: Single `MetricPoint` emitted every `2s` while connected (drives live dashboard KPIs & charts without polling!).
  - `server.health`: `{ "serverName"?: string, "address": string, "health": BackendHealth }` emitted on every SLP probe cycle.
  - `player.snapshot`: `{ "supported": boolean, "players": OnlinePlayer[] }`
  - `player.join`: `OnlinePlayer`
  - `player.leave`: `{ "uuid": string, "username": string, "server": string, "reason"?: string }`
  - `player.switch`: `{ "uuid": string, "username": string, "fromServer": string, "toServer": string }`
  - `config.reloaded`: `{ "hash": string, "modifiedAt": string, "source": "panel" | "external" }`
  - `notification`: `{ "severity": "info" | "warn" | "error", "title": string, "message": string }`
  - `pong`: `{}`
- **Client -> Server Messages**:
  - `subscribe`: `{ "channels": ["runtime", "metrics", "health", "players", "config"] }` (if omitted, all channels are subscribed by default)
  - `ping`: `{}`

---

## 6. Canonical TypeScript Contract (`src/types/api.ts`)

Frontend and backend builders should treat these exact field names and types as canonical:

```ts
export type RuntimeState = 'stopped' | 'starting' | 'running' | 'reloading' | 'stopping' | 'error';
export type PanelMode = 'live' | 'demo';
export type ProxyMode = 'proxy' | 'lite';
export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export type ForwardingMode = 'none' | 'legacy' | 'bungeeguard' | 'velocity';
export type LiteStrategy =
  | 'sequential'
  | 'random'
  | 'round-robin'
  | 'least-connections'
  | 'lowest-latency';
export type BackendHealthStatus = 'online' | 'degraded' | 'offline' | 'unknown';

export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

export interface ApiError {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

export interface SystemSummary {
  onlinePlayers: number;
  maxPlayers: number;
  peakPlayers24h: number;
  activeConnections: number;
  connectionsPerSec: number;
  ingressBytesPerSec: number;
  egressBytesPerSec: number;
  serversOnline: number;
  serversTotal: number;
  avgBackendLatencyMs: number;
  cpuPercent: number;
  memoryMB: number;
  goroutines: number;
}

export interface ActivityEvent {
  id: string;
  timestamp: string;
  severity: 'info' | 'warn' | 'error';
  type: string;
  message: string;
}

export interface SystemStatus {
  runtimeState: RuntimeState;
  panelMode: PanelMode;
  proxyMode: ProxyMode;
  gateVersion: string;
  pid: number;
  startedAt: string | null;
  uptimeSeconds: number;
  bind: string;
  onlineMode: boolean;
  configPath: string;
  noAutoReload: boolean;
  restartRequired: boolean;
  lastReloadAt: string | null;
  gateApi: {
    enabled: boolean;
    bind: string;
    connected: boolean;
  };
  connect: {
    enabled: boolean;
    name: string;
    endpoint: string;
  };
  summary: SystemSummary;
  recentEvents: ActivityEvent[];
}

export interface MetricPoint {
  timestamp: string;
  onlinePlayers: number;
  activeConnections: number;
  connectionsPerSec: number;
  ingressBytesPerSec: number;
  egressBytesPerSec: number;
  cpuPercent: number;
  memoryMB: number;
}

export interface BackendHealth {
  status: BackendHealthStatus;
  latencyMs: number;
  onlinePlayers?: number;
  maxPlayers?: number;
  versionName?: string;
  protocol?: number;
  motd?: string;
  favicon?: string;
  checkedAt: string;
  error?: string;
}

export interface BackendServer {
  name: string;
  address: string;
  tryIndex: number; // -1 if not in try list
  health: BackendHealth;
}

export interface LiteFallbackStatus {
  motd: string;
  version?: {
    name: string;
    protocol: number;
  };
  players?: {
    online: number;
    max: number;
  } | null;
  favicon?: string;
}

export interface LiteRoute {
  host: string[];
  backend: string[];
  strategy: LiteStrategy | '';
  proxyProtocol: boolean;
  tcpShieldRealIP: boolean;
  modifyVirtualHost: boolean;
  cachePingTTL: string;
  fallback: LiteFallbackStatus | null;
  backendHealth?: Array<{
    address: string;
    status: BackendHealthStatus;
    latencyMs: number;
    checkedAt: string;
  }>;
}

export interface RoutingState {
  proxyMode: ProxyMode;
  liteEnabled: boolean;
  servers: BackendServer[];
  try: string[];
  failoverOnUnexpectedServerDisconnect: boolean;
  forcedHosts: Record<string, string[]>;
  lite: {
    enabled: boolean;
    routes: LiteRoute[];
  };
}

export interface BedrockPlayerInfo {
  xuid: string;
  deviceOs: string;
  language?: string;
  uiProfile?: string;
  inputMode?: string;
  linkedPlayer?: string;
}

export interface PlayerCapabilities {
  canList: boolean;
  canTransfer: boolean;
  canKick: boolean;
  canSendMessage: boolean;
  canBroadcast: boolean;
}

export interface OnlinePlayer {
  uuid: string;
  username: string;
  edition: 'java' | 'bedrock';
  protocol: number | null;
  versionName: string | null;
  clientBrand: string | null;
  server: string;
  virtualHost: string | null;
  remoteAddr: string | null;
  pingMs: number | null;
  connectedAt: string | null;
  bedrock?: BedrockPlayerInfo | null;
}

export interface PlayersResponse {
  supported: boolean;
  unsupportedReason: '' | 'LITE_MODE_ACTIVE' | 'GATE_API_DISABLED' | 'GATE_API_UNREACHABLE';
  capabilities: PlayerCapabilities;
  total: number;
  players: OnlinePlayer[];
}

export interface MotdConfig {
  motd: string;
  showMaxPlayers: number;
  versionName: string;
  favicon: string;
  logPingRequests: boolean;
  liteIgnored: boolean;
}

export interface ValidationIssue {
  code: string;
  path: string;
  line: number;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  hotReloadable: boolean;
  restartRequired: boolean;
  restartReason?: string;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface ConfigBackup {
  id: string;
  createdAt: string;
  hash: string;
  sizeBytes: number;
  source: 'auto' | 'manual' | 'pre-rollback';
  note: string;
}

export interface LogEntry {
  id: number;
  timestamp: string;
  level: LogLevel;
  logger: string;
  message: string;
  fields?: Record<string, unknown>;
  raw: string;
}

export interface WsFrame<T = unknown> {
  type: string;
  timestamp: string;
  payload: T;
}
```

---

## 7. Demo Mode Behavioral Contract

When `panelMode === "demo"` (either automatically when no `gate` binary is detected, or manually toggled in Settings), the backend **must** provide full end-to-end interactivity so every page works realistically:

1. **Real Config Persistence**: Reading/saving/validating `config.yml` and creating/rolling back backups operate on the actual local `data/config.yml` file (bootstrapped from a polished multi-server Minekube Gate default if absent).
2. **Simulated Gate Lifecycle**: `start`, `stop`, `restart`, `reload` perform realistic state transitions (`starting` -> `running`, `reloading` -> `running`), reset uptime on start/restart, and emit `runtime.status` + `log.entry` WebSocket events.
3. **Simulated Telemetry**: Emits `metrics.tick` every `2s` with smooth random-walk player counts, throughput, CPU/RAM curves, and pre-populated 1h/24h history so dashboard charts look rich immediately on first open.
4. **Simulated Backends & Players**:
   - Seeds 4 default backends (`lobby`, `survival`, `creative`, `minigames`) — probes real addresses if reachable, or returns realistic simulated latency (`8–35ms`, with optional degraded/offline sample server) in Demo mode.
   - Seeds ~18–26 realistic Java + Bedrock players distributed across configured servers.
   - `transfer`, `kick`, `message`, `broadcast` mutate the in-memory Demo player roster, emit `player.switch`/`player.leave` WS events, and write realistic `INFO` lines to `/api/v1/ws/logs`.
5. **Simulated Logs**: Emits authentic Minekube Gate structured log entries (`proxy`, `lite`, `status`, `quota`, `connect`) on startup, reloads, player join/leave/switch, and periodic background heartbeats.

---

## 8. Acceptance Checklist for Parallel Builders

- [ ] **Backend**: Implements every endpoint in Section 5.2 with exact JSON shapes matching Section 6 (`ApiResponse<T>`).
- [ ] **Backend**: Implements Gate config validation mirroring `minekube/gate` rules (including `warnLiteIgnoredSettings`, `try`/`forcedHosts` unregistered server checks, `lite.routes` `$N` wildcard validation, `compression` & `quota` bounds).
- [ ] **Backend**: Serves static frontend bundle in production and enables CORS for Vite dev server.
- [ ] **Frontend**: Implements all 7 routes (`Overview`, `Servers & Routing`, `Online Players`, `MOTD & Ping Editor`, `Live Console`, `Config YAML`, `Network & Settings`).
- [ ] **Frontend**: Defaults to `zh-CN` with instant `en-US` toggle and Dark-first ops theme with Light toggle.
- [ ] **Frontend**: Live Minecraft MOTD preview accurately renders legacy `§`/`&` codes, 24-bit hex colors, `§k` obfuscation, 2-line layout, and 64×64 pixelated favicon.
- [ ] **Frontend**: Uses WebSockets (`/api/v1/ws/logs` & `/api/v1/ws/events`) with graceful auto-reconnect and zero polling spam.
