# Gate Extra Manager

English | [简体中文](README.zh-CN.md)

Gate Extra Manager is a web management panel for [Minekube Gate](https://github.com/minekube/gate) and [Gate Extra](https://github.com/NorthlineMC/Gate-Extra). It manages Minecraft proxy forwarding rules, listeners, configuration, logs, and runtime lifecycle without requiring manual YAML editing.

## Screenshots

| First-Run Setup Wizard | Overview (Dark) |
|---|---|
| ![Setup Wizard](docs/screenshots/setup-wizard.png) | ![Overview Dark](docs/screenshots/overview-dark.png) |

| Overview (Light) | Proxy Listeners & 4-Port Inventory |
|---|---|
| ![Overview Light](docs/screenshots/overview-light.png) | ![Listeners Dark](docs/screenshots/listeners-dark.png) |

## Features

- **Quick Server Forward**: One-screen creation from Overview or Forwarding pages — enter source host (or paste `host:port` to auto-parse), source port, and forward port, test live TCP & Minecraft SLP connectivity, expand Advanced Settings only when needed (domain routing, Hypixel optimization, listen bind, protocol options), auto-start Gate Extra if stopped, apply via incremental hot-reload with automatic rollback on error, and copy the player connect address.
- **Streamlined First-Run Setup & Admin Auth**: Single-screen initialization auto-detects the runtime environment, selects `Gate Extra` in `data/bin` when present, and defaults Gate Admin API to `127.0.0.1:9090` — operators only enter an admin username/password (with full environment checks, binary options, and port inventory expandable on demand). Protected by scrypt password hashing, persisted Bearer sessions, login rate limiting, WebSocket `?token=` auth, and optional `GATE_MANAGER_SETUP_TOKEN`.
- **Unified Forwarding & Advanced Routing**:
  - Consolidates **Port Forwarding** (`Gate Extra` single-process multi-listener `extra.listeners` with zero-downtime hot-reload, or multi-instance fallback on stock `gate`) and **Advanced Routing** (Classic `servers`/`try`/`forcedHosts` + Lite routes) under a single **Forwarding** navigation entry.
  - Supports multi-port independent forwarding and single-port multi-domain routing (`*`, `*.domain`, exact domain).
  - Pre-save validation for port legality (`1-65535`), OS port occupancy, duplicate listens, loops, and reserved port roles.
  - Per-route Hypixel optimization toggle (handshake host/port rewrite with FML preservation, `_minecraft._tcp` SRV resolution, PROXY Protocol suppression; disabled by default).
- **Full Gate Proxy Operations**: Classic servers / `try` / `forcedHosts` & Lite routes, online players (Java & Bedrock metadata, transfer/kick), 2-line Minecraft MOTD & 64×64 favicon editor with live SLP self-ping, real-time WebSocket console logs (persisted to `data/logs/gate-manager.log`), raw `config.yml` editor with diff/backups/rollback, and bilingual (`zh-CN` / `en-US`) dark & light themes.

## Default Ports & Data Layout

All runtime data (configs, backups, auth store, installed binaries, logs) is stored under `data/` (override via `GATE_MANAGER_DATA_DIR` or `DATA_DIR`):

| Role | Default Bind | Scope | Notes |
|---|---|---|---|
| Web Management Panel | `0.0.0.0:3001` (or `127.0.0.1:3001` in systemd/Compose) | Operator UI / HTTP API | Place behind TLS reverse proxy if exposed |
| Gate Admin API | `127.0.0.1:9090` | Loopback only | Never expose directly to the public internet |
| Health Probe | `127.0.0.1:9091` | Loopback only | Disabled by default |
| Minecraft Proxy Listener | `0.0.0.0:25565` (+ custom listener ports) | Public / Players | Managed via Listeners or Quick Forward |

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

- **Protect First-Run Setup**: When deploying on a remote server, bind `HOST=127.0.0.1` (access via SSH tunnel) or set `GATE_MANAGER_SETUP_TOKEN=<random-secret>` so `POST /api/v1/setup/initialize` requires `X-Setup-Token`.
- **Keep Gate Admin API Private**: Gate's ConnectRPC API (`127.0.0.1:9090`) has no built-in authentication. Gate Extra Manager blocks non-loopback `api.bind` during setup unless explicitly confirmed.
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
