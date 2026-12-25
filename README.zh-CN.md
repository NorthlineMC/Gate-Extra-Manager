# Gate Extra Manager

[English](README.md) | 简体中文

Gate Extra Manager 是面向 [Minekube Gate](https://github.com/minekube/gate) 与 [Gate Extra](https://github.com/NorthlineMC/Gate-Extra) 的 Web 管理面板，用于通过浏览器完成 Minecraft 代理转发规则、实时网络监控、多节点管理、配置备份、审计日志与进程生命周期管理，无需手动编辑 YAML。

## 界面截图

| 网络监控与连接排空（深色主题） | 多节点管理（深色主题） |
|---|---|
| ![网络监控深色](docs/screenshots/insights-dark.png) | ![节点管理深色](docs/screenshots/nodes-dark.png) |

| 概览（深色主题） | 概览（浅色主题） |
|---|---|
| ![概览深色](docs/screenshots/overview-dark.png) | ![概览浅色](docs/screenshots/overview-light.png) |

| 转发规则与四类端口清单 | 首次初始化向导 |
|---|---|
| ![转发规则](docs/screenshots/listeners-dark.png) | ![初始化向导](docs/screenshots/setup-wizard.png) |

## 核心功能

- **一键快速创建转发与统一转发管理**：
  - 单页精简快速转发表单（源地址或 `host:port` 自动解析、源端口、对外转发端口），支持实时 TCP 与 Minecraft SLP 探测、自动启动或零中断增量热重载及失败自动回滚。
  - 统一「转发管理」视图整合 Gate Extra `extra.listeners`（多端口与单端口多域名分流，原版 `gate` 自动回退多实例引擎）与经典/Lite 高级路由。
  - 可折叠的高级配置分区：出站与路由（`outbound`/`outbounds`、`outboundStrategy`、加权均衡 `weighted`、`resolveSRV`、`dnsTTL`）、高可用（`backupBackends`、`weights`、线路级 `healthCheck` 与 `maintenance`）、协议增强（`hypixelOptimization`、`proxyProtocolMode`、`preserveHandshakeSuffix`、`statusOverride`）。
- **实时网络监控、网络医生与路由测速 (`/insights`)**：
  - 展示全局实时吞吐、活跃连接、延迟趋势（`1m`–`24h`）、单连接双段 TCP 明细（当前系统不支持内核指标时如实显示 `—`）、优雅连接排空（Connection Draining）控制以及后端主动健康状态表。
  - **网络医生**：清晰分离实测事实（`facts[]`）与推断结论（`conclusions[]`，含严重度、置信度、排查建议及依据事实 ID）。
  - **路由测速**：对目标服务器发起多出站 TCP 或 Minecraft SLP 实测并按延迟、抖动与丢包率排序。
- **多节点管理 (`/nodes`)**：
  - 在同一面板内管理本地托管节点与远程 Gate Extra 节点，使用 `Authorization: Bearer <token>` 鉴权通信。
  - 接口绝不回传明文节点令牌；支持连通性测试、版本/连接数/流量概览、离线重连状态追踪，以及全站监控/诊断/测速/排空接口的 `?nodeId=` 节点切换。
- **安全事件与管理审计日志 (`/settings?tab=audit`)**：
  - 集中展示 Gate Extra 安全护栏拦截事件（IP 黑白名单、限流、异常自动封禁）与管理面板有界 JSONL 审计日志（`data/audit.log.jsonl`，记录认证、初始化、线路、配置、运行态、排空与节点变更）。
- **极简初始化、认证与完整代理运维**：
  - 单屏首次初始化，内置 scrypt 密码哈希、持久化 Bearer 会话、登录限流、WebSocket `?token=` 鉴权及可选 `GATE_MANAGER_SETUP_TOKEN` 防接管保护。
  - 支持在线玩家管理（Java/Bedrock 元数据、跨服传送/踢出）、双行 MOTD 与 64×64 图标编辑器、WebSocket 实时控制台、原始 `config.yml` 编辑/差异对比/备份/自动回滚，以及中英文与深浅色主题切换。

## REST API 概览 (`/api/v1/*`)

除 `/api/v1/health`、`/api/v1/setup/*` 与 `/api/v1/auth/login` 外，所有接口均需携带 `Authorization: Bearer <token>`。监控、诊断、测速、健康检查、排空与安全事件接口均支持可选查询参数 `?nodeId=<id>`（默认 `local`）。

| 分组 | 接口 |
|---|---|
| 初始化与认证 | `GET /api/v1/setup/status`、`POST /api/v1/setup/initialize`、`POST /api/v1/auth/login`、`POST /api/v1/auth/logout`、`GET /api/v1/auth/me` |
| 转发与诊断 | `GET/POST /api/v1/listeners`、`PUT/DELETE /api/v1/listeners/:id`、`POST /api/v1/listeners/validate`、`POST /api/v1/listeners/diagnostics` |
| 网络监控与高可用 | `GET /api/v1/insights/{overview,connections,history}`、`POST /api/v1/routing/benchmark`、`GET /api/v1/health/backends`、`GET/POST /api/v1/draining` |
| 安全与审计 | `GET /api/v1/security/events`、`GET /api/v1/audit` |
| 多节点管理 | `GET/POST /api/v1/nodes`、`PUT/DELETE /api/v1/nodes/:id`、`POST /api/v1/nodes/:id/test`、`GET /api/v1/nodes/:id/status` |
| 运行态与配置 | `GET /api/v1/status`、`POST /api/v1/runtime/{start,stop,restart}`、`GET/PUT /api/v1/config/raw`、`GET/POST /api/v1/config/backups`、`GET/PUT /api/v1/settings/extra` |

## 默认端口与数据目录

所有运行时数据（配置、备份、账号会话、节点清单、审计日志、二进制与日志）统一存放在 `data/` 目录（可通过 `GATE_MANAGER_DATA_DIR` 或 `DATA_DIR` 覆盖）：

| 端口角色 | 默认监听 | 访问范围 | 说明 |
|---|---|---|---|
| Web 管理面板端口 | `0.0.0.0:3001`（systemd/Compose 默认 `127.0.0.1:3001`） | 运维管理 | 对外提供时建议置于 HTTPS 反向代理后 |
| Gate 管理 API 端口 | `127.0.0.1:9090` | 仅本地回环 | 远程多节点接入时请启用 `extra.apiAuth` |
| 健康检查端口 | `127.0.0.1:9091` | 仅本地回环 | 默认关闭 |
| Minecraft 代理监听端口 | `0.0.0.0:25565`（及自定义线路端口） | 面向玩家 | 通过转发管理或快速转发向导管理 |

## 安装与部署

需要 Node.js 20+（已在 Node.js 24 验证）。

### 本地运行（Windows / Linux）

```bash
npm install --workspaces=false
npm run build
npm start
# 访问 http://127.0.0.1:3001 完成首次初始化
```

将 `gate-extra`（Windows 为 `gate-extra.exe`）放入 `data/bin/`，或在初始化向导/系统设置中下载官方 Minekube Gate。

### Docker 部署

```bash
docker compose up -d --build
```

内置 `Dockerfile` 使用非 root 用户 `gate`（`UID 10001`）运行，全部数据挂载于 `/app/data`，`docker-compose.yml` 默认将管理面板仅绑定在 `127.0.0.1:3001`。

### Linux systemd 部署（非 root）

完整服务模板见 [deploy/gate-extra-manager.service](deploy/gate-extra-manager.service)：

```bash
sudo useradd --system --home-dir /opt/gate-extra-manager --shell /sbin/nologin gate
sudo chown -R gate:gate /opt/gate-extra-manager
sudo cp deploy/gate-extra-manager.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now gate-extra-manager
```

## 安全注意事项

- **防止未初始化实例被远程接管**：公网部署时建议保持 `HOST=127.0.0.1`（通过 SSH 隧道访问）或设置 `GATE_MANAGER_SETUP_TOKEN=<随机密钥>`，使 `POST /api/v1/setup/initialize` 强制校验 `X-Setup-Token`。
- **保护 Gate 管理 API**：原版 Gate ConnectRPC API（`127.0.0.1:9090`）无内置认证，本地节点请保持仅回环监听；远程 Gate Extra 节点务必开启 `extra.apiAuth` 高熵令牌并运行于 TLS 或内网隧道之上。
- **非 root 运行**：Dockerfile 与 systemd 模板均以低权限 `gate` 用户运行。

## 开发、构建与测试

```bash
npm run dev        # 前端 Vite (:5173) + 后端 Fastify (:3001)
npm run typecheck  # 全仓类型检查
npm run build      # 全仓生产构建
npm test           # 运行 shared + server 单元测试及真实 Gate / Gate Extra E2E 测试
```

## 相关项目、许可证与致谢

- 代理核心分叉：[Gate Extra](https://github.com/NorthlineMC/Gate-Extra)
- 上游代理项目：[Minekube Gate](https://github.com/minekube/gate)（Apache License 2.0）
- Hypixel 与转发优化参考：[ZBProxy](https://github.com/layou233/ZBProxy)（Apache License 2.0）
- 开源协议：[Apache License 2.0](LICENSE)
