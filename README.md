# Gate Extra Manager

English | [简体中文](README.zh-CN.md)

Gate Extra Manager is a web management panel for [Minekube Gate](https://github.com/minekube/gate) and [Gate Extra](https://github.com/NorthlineMC/Gate-Extra). It manages Minecraft proxy forwarding rules, real-time network insights, multi-node Gate Extra fleets, configuration backups, audit logs, and runtime lifecycle without requiring manual YAML editing.

## Screenshots

| Network Insights & Draining (Dark) | Multi-Node Management (Dark) |
|---|---|
| ![Network Insights Dark](docs/screenshots/insights-dark.png) | ![Nodes Dark](docs/screenshots/nodes-dark.png) |

| Overview (Dark) | Overview (Light) |
|---|---|
| ![Overview Dark](docs/screenshots/overview-dark.png) | ![Overview Light](docs/screenshots/overview-light.png) |

| Forwarding Rules & Port Inventory | First-Run Setup Wizard |
|---|---|
| ![Listeners Dark](docs/screenshots/listeners-dark.png) | ![Setup Wizard](docs/screenshots/setup-wizard.png) |

## Features

- **Quick Server Forward & Unified Forwarding**:
  - Single-screen Quick Forward creation (source host or `host:port`, source port, forward port) with live TCP & Minecraft SLP probing, automatic Gate Extra startup or zero-downtime hot-reload, and automatic rollback on apply error.
  - Unified **Forwarding** view combining Gate Extra `extra.listeners` (multi-port and single-port multi-domain routing, with multi-instance fallback on stock `gate`) and Classic/Lite advanced routing.
  - Collapsible Advanced sections for Outbound & Routing (`outbound`/`outbounds`, `outboundStrategy`, `weighted` balancing, `resolveSRV`, `dnsTTL`), High Availability (`backupBackends`, `weights`, per-rule `healthCheck`, `maintenance`), and Protocol Enhancements (`hypixelOptimization`, `proxyProtocolMode`, `preserveHandshakeSuffix`, `statusOverride`).
- **Real-Time Network Insights, Doctor & Route Benchmark (`/insights`)**:
  - Live throughput, connection counts, latency trends (`1m`–`24h`), per-connection inspection (client-to-proxy vs proxy-to-backend TCP metrics, honestly displaying `—` when OS kernel metrics are unavailable), Connection Draining controls, and active Backend Health status.
  - **Network Doctor**: Distinguishes measured `facts[]` from inferred `conclusions[]` (severity, confidence, recommendation, and supporting fact IDs).
  - **Route Benchmark**: Tests candidate outbounds against any target via TCP or Minecraft SLP and ranks routes by latency, jitter, and loss.
- **Multi-Node Management (`/nodes`)**:
  - Manage the local managed Gate Extra instance alongside remote Gate Extra nodes over authenticated Bearer HTTP APIs (`Authorization: Bearer <token>`).
  - Plaintext node tokens are never returned in API responses; supports connection testing, live status/version/traffic overview, offline reconnect tracking, and `?nodeId=` targeting across insights, diagnostics, benchmarking, health, and draining.
- **Security Events & Management Audit Log (`/settings?tab=audit`)**:
  - View Gate Extra security guard events (IP allow/deny blocks, rate limits, anomaly auto-bans) alongside Gate Extra Manager's bounded JSONL management audit log (`data/audit.log.jsonl`) recording auth, setup, listener, config, runtime, draining, and node mutations.
- **Streamlined Setup, Auth & Proxy Operations**:
  - Single-screen first-run setup with scrypt password hashing, persisted Bearer sessions, login rate limiting, WebSocket `?token=` auth, and optional `GATE_MANAGER_SETUP_TOKEN`.
  - Online players (Java & Bedrock metadata, transfer/kick), 2-line MOTD & 64x64 favicon editor, real-time WebSocket console logs, raw `config.yml` editor with diff/backups/auto-rollback, and bilingual (`zh-CN` / `en-US`) dark & light themes.

## REST API Overview (`/api/v1/*`)

All endpoints except `/api/v1/health`, `/api/v1/setup/*`, and `/api/v1/auth/login` require `Authorization: Bearer <token>`. Insights, diagnostics, benchmark, health, draining, and security routes accept an optional `?nodeId=<id>` query parameter (defaults to `local`).

| Group | Endpoints |
|---|---|
| Setup & Auth | `GET /api/v1/setup/status`, `POST /api/v1/setup/initialize`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me` |
| Forwarding & Doctor | `GET/POST /api/v1/listeners`, `PUT/DELETE /api/v1/listeners/:id`, `POST /api/v1/listeners/validate`, `POST /api/v1/listeners/diagnostics` |
| Insights & HA | `GET /api/v1/insights/{overview,connections,history}`, `POST /api/v1/routing/benchmark`, `GET /api/v1/health/backends`, `GET/POST /api/v1/draining` |
| Security & Audit | `GET /api/v1/security/events`, `GET /api/v1/audit` |
| Multi-Node | `GET/POST /api/v1/nodes`, `PUT/DELETE /api/v1/nodes/:id`, `POST /api/v1/nodes/:id/test`, `GET /api/v1/nodes/:id/status` |
| Runtime, Config & Settings | `GET /api/v1/status`, `POST /api/v1/runtime/{start,stop,restart}`, `GET/PUT /api/v1/config/raw`, `GET/POST /api/v1/config/backups`, `GET/PUT /api/v1/settings/extra` |

## Default Ports & Data Layout

All runtime data (configs, backups, auth store, nodes, audit logs, binaries, logs) is stored under `data/` (override via `GATE_MANAGER_DATA_DIR` or `DATA_DIR`):

| Role | Default Bind | Scope | Notes |
|---|---|---|---|
| Web Management Panel | `0.0.0.0:3001` (`127.0.0.1:3001` in systemd/Compose) | Operator UI / HTTP API | Place behind TLS reverse proxy if exposed |
| Gate Admin API | `127.0.0.1:9090` | Loopback only | Enable `extra.apiAuth` if exposed for remote nodes |
| Health Probe | `127.0.0.1:9091` | Loopback only | Disabled by default |
| Minecraft Proxy Listener | `0.0.0.0:25565` (+ custom listener ports) | Public / Players | Managed via Forwarding or Quick Forward |

## Installation & Running

Requires Node.js 20+ (verified on Node.js 24).

### Local (Windows / Linux)

```bash
npm install --workspaces=false
npm run build
npm start
# Open http://127.0.0.1:3001 to complete first-run setup
```

Place `gate-extra` (or `gate-extra.exe` on Windows) into `data/bin/`, or install official Minekube Gate from the Setup Wizard or Settings page.

### Docker

```bash
docker compose up -d --build
```

The included `Dockerfile` builds and runs as non-root user `gate` (`UID 10001`), persists all state in `/app/data`, and binds the panel to `127.0.0.1:3001` by default in `docker-compose.yml`.

### Linux systemd (Non-Root)

A hardened unit template is provided at [deploy/gate-extra-manager.service](deploy/gate-extra-manager.service):

```bash
sudo useradd --system --home-dir /opt/gate-extra-manager --shell /sbin/nologin gate
sudo chown -R gate:gate /opt/gate-extra-manager
sudo cp deploy/gate-extra-manager.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now gate-extra-manager
```

## Security Notes

- **Protect First-Run Setup**: On remote servers, bind `HOST=127.0.0.1` (access via SSH tunnel) or set `GATE_MANAGER_SETUP_TOKEN=<random-secret>` so `POST /api/v1/setup/initialize` requires `X-Setup-Token`.
- **Protect Gate Admin API**: Upstream Gate's ConnectRPC API (`127.0.0.1:9090`) has no built-in authentication. Keep `api.bind` on loopback for local nodes; for remote Gate Extra nodes, enable `extra.apiAuth` with a strong Bearer token over TLS or a private mesh network.
- **Run Non-Root**: Both the Dockerfile and systemd unit run as a dedicated unprivileged `gate` user.

## Development & Testing

```bash
npm run dev        # Vite (:5173) + Fastify (:3001)
npm run typecheck  # Type-check shared, server, web
npm run build      # Build all workspaces
npm test           # Run shared + server unit & real Gate/Gate Extra E2E tests
```

## Related Projects, License & Acknowledgements

- Core proxy fork: [Gate Extra](https://github.com/NorthlineMC/Gate-Extra)
- Upstream proxy: [Minekube Gate](https://github.com/minekube/gate) (Apache License 2.0)
- Hypixel & stream optimization reference: [ZBProxy](https://github.com/layou233/ZBProxy) (Apache License 2.0)
- License: [Apache License 2.0](LICENSE)
