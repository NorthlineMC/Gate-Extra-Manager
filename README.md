# Gate Manager — Minekube Gate Web 管理面板

> 面向 **[Minekube Gate](https://github.com/minekube/gate)** 的生产级全栈 Web 运维与可视化管理面板。支持 **Classic Proxy Mode（代理模式）** 与 **Lite Reverse Proxy Mode（轻量模式）**、**Managed 本地托管 / External 外部 API 双连接模式**、实时 WebSocket 日志与真实操作系统资源监控、像素级 Minecraft MOTD 预览，以及保留注释的安全 YAML 配置管理。

---

## 核心特性

### 1. 七大完整管理模块
- **总览仪表盘 (`/`)**：实时运行状态、真实 OS PID / Uptime / CPU% / RSS 内存占用、监听地址与 Minekube Connect 状态；在线玩家 / 后端健康 / 进程资源 KPI 卡片；`15m` / `1h` / `6h` / `24h` 实时趋势图；一键启动、停止、重启与热重载控制（未安装二进制时提供直观安装引导）。
- **服务器与路由 (`/routing`)**：
  - **Classic Proxy Mode**：后端服务器增删改查与真实 TCP Minecraft SLP 延迟探测、回退顺序（`config.try`）排序与断线自动回退（`failoverOnUnexpectedServerDisconnect`）、强制域名路由（`config.forcedHosts`）。
  - **Lite Reverse Proxy Mode**：有序路由规则管理（支持 `*`/`?` 通配符与 `$1`/`$2` 捕获替换）、负载均衡策略（`sequential` / `random` / `round-robin` / `least-connections` / `lowest-latency`）、`cachePingTTL`、`proxyProtocol`、`tcpShieldRealIP`、`modifyVirtualHost`、离线 `fallback` 状态配置，以及交互式 **Route Matcher Tester（路由匹配测试器）**。
- **在线玩家 (`/players`)**：通过 Gate ConnectRPC API 实时查询在线玩家（区分 Java / Bedrock 并展示 Floodgate/Geyser 元数据）、搜索与按服务器/版本过滤、传送服务器（`ConnectPlayer`）与踢出（`DisconnectPlayer`）。
- **MOTD 与状态预览 (`/motd`)**：支持 16 种传统颜色代码（`§`/`&`）、24-bit RGB Hex 颜色、双色渐变生成器、文字样式与自动居中；64×64 服务端图标上传与自动裁剪缩放；右侧像素级 Minecraft 多人游戏列表实时预览（含 `§k` 动态乱码动画）及真实 TCP SLP 自检 Ping。
- **实时控制台 (`/console`)**：基于 WebSocket (`/api/v1/ws/logs`) 推送真实 Gate `stderr` 结构化 Zap 日志（自动剥离 Go caller 列并准确识别 `LEVEL(-N)` 调试级别），支持级别过滤（`DEBUG`/`INFO`/`WARN`/`ERROR`）、关键字搜索、暂停缓冲、自动滚动锁定、结构化 JSON 字段标签及 `.log` 日志导出。
- **YAML 配置编辑器 (`/config`)**：带行号与诊断高亮的 `config.yml` 编辑器，内置严格 Schema + 语义校验（并在 Gate API 在线时联合 `ValidateConfig` RPC 复核）、Diff 对比预览、SHA-256 乐观锁防覆盖冲突、自动保存前备份、手动快照及一键回滚（自动创建 `pre-rollback` 安全快照）。
- **网络与安全设置 (`/settings`)**：分组表单覆盖核心网络、玩家信息转发（`none`/`legacy`/`bungeeguard`/`velocity`，密钥自动脱敏与 `__UNCHANGED__` 哨兵保护）、HAProxy PROXY Protocol 信任网段、压缩与令牌桶限流（`quota`/`packetLimiter`）、Minekube Connect 隧道、Query/API/HealthService/Bedrock/ViaLite 集成，以及管理器运行时配置（含一键官方二进制下载与 SHA-256 校验）。

### 2. 零 Mock 生产架构：Managed 与 External 双连接模式
Gate Manager 生产环境**不包含任何 Demo / 模拟适配器或伪造指标**，所有数据均来自真实的 Minekube Gate 进程、ConnectRPC API、TCP SLP 探测与操作系统指标：
- **Managed Local Binary (`managed`，默认)**：Gate Manager 直接托管本地 `gate` 可执行文件（自动识别 `data/bin/gate(.exe)`、自定义 `gateBinaryPath` 或 `$PATH`，也支持在界面中一键从 GitHub Releases 下载并校验 SHA-256），实时流式解析其 Zap 日志、采集真实进程 PID / CPU% / WorkingSet(RSS) 内存，并通过 Gate 内置 **ConnectRPC HTTP JSON API**（`POST /minekube.gate.v1.GateService/*`）执行管理操作。
- **External Gate API (`external`)**：直接连接已独立运行的外部 Gate 实例（如 Docker / systemd / Kubernetes 中的 Gate）的 ConnectRPC HTTP API（`externalApiBind`，例如 `localhost:8080`），支持实时状态轮询、玩家列表/传送/踢出、动态服务器注册/注销以及 Lite 路由零停机热重载（外部模式下进程启停由外部宿主负责，面板对应按钮自动禁用）。
- **诚实的能力与遥测边界**：标准版 Minekube Gate ConnectRPC API 不提供字节吞吐速率、每秒连接数、Goroutine 数量或 `SendMessage` / `Broadcast` RPC；对应字段在 API 中诚实返回 `null` 或 `501 UNSUPPORTED_IN_MODE`，界面清晰标注为不可用而非伪造数据。

### 3. 真实的 Hot-Reload 语义
严格遵循 Minekube Gate 协议与源码行为（`onlyLiveLiteRoutesChanged`）：
- **Lite 路由零停机热重载（Hot-Reloadable）**：在 Lite 模式已启用时修改 `config.lite.routes`，面板通过 `ApplyConfig` 的 JSON `mergePatch` + `persist: false` + `ifMatch` 版本锁执行真正的零停机热重载，同时保留 `config.yml` 中的所有注释与格式。
- **Classic 后端实时同步**：在 Classic 模式下增删 `config.servers` 时，通过 `RegisterServer` / `UnregisterServer` RPC 实时同步至运行中的 Gate 实例。
- **需平滑重启（Restart Required）**：修改 `bind`、`onlineMode`、`status`（MOTD）、`forwarding`、`compression`、`quota`、`connect`、`api` 或在 Classic 与 Lite 模式间切换时，面板会明确提示并展示一键平滑重启操作。

### 4. 双语与双主题
- 默认 **简体中文 (`zh-CN`)**，顶部栏一键无缝切换 **English (`en-US`)**。
- 默认高对比度 **Dark Ops 暗色运维主题**，支持一键切换 **Light 亮色主题**。

---

## 项目架构

基于 Node.js 20+ / TypeScript 的 npm workspaces Monorepo：

```text
Gate Manager/
├── packages/
│   └── shared/       # @gate-manager/shared：共享 DTO 类型、Zod Schema、Gate 校验器、Diff 分类器、MOTD 解析器与默认配置
├── server/           # @gate-manager/server：Fastify v5 + TypeScript 后端（REST /api/v1/*、WebSocket、YAML AST ConfigStore、纯 TS SLP Prober、LiveRuntimeAdapter、ConnectRPC 客户端、真实 OS 进程指标采集、静态前端托管）
├── web/              # @gate-manager/web：React 19 + Vite + TypeScript + Tailwind CSS v4 + Recharts 前端 SPA
├── docs/             # 技术规格与实测报告（gate-spec.md、ui-api-spec.md、mock-audit.md、live-gate-probe.md）
└── data/             # 运行时持久化目录（自动生成：config.yml、backups/、bin/、manager-settings.json）
```

### 默认端口
| 服务 | 默认端口 | 说明 |
| :--- | :--- | :--- |
| **Gate Manager 后端 / 生产服务** | `3001` | 可通过 `PORT` / `HOST` 环境变量覆盖；生产构建同时托管 `web/dist` |
| **Vite 开发服务器** | `5173` | 仅开发模式使用，自动将 `/api`（含 WebSocket）代理至 `http://127.0.0.1:3001` |
| **Gate 内置 ConnectRPC API** | `localhost:8080` | 由 `config.yml` 中的 `api.bind` 控制（建议仅绑定回环地址） |
| **Gate Minecraft 代理端口** | `0.0.0.0:25565` | 由 `config.yml` 中的 `config.bind` 控制 |

---

## 快速开始

### 环境要求
- **Node.js** `>= 20.0.0`（推荐 Node.js 24）
- **npm** `>= 10.0.0`

### 1. 安装依赖

```bash
# 在仓库根目录安装提升后的共享依赖（兼容 exFAT / Windows）
npm install --workspaces=false
```

### 2. 构建并启动（生产模式）

```bash
# 构建 shared、server 与 web
npm run build

# 启动服务（默认监听 http://0.0.0.0:3001，同时提供 API 与前端页面）
npm start
```

启动后在浏览器打开 **`http://localhost:3001`** 即可访问。

### 3. 开发模式（前后端热更新）

```bash
npm run dev
```

开发模式会同时启动 Fastify 后端（`3001`）与 Vite 前端（`5173`），访问 **`http://localhost:5173`**。

### 4. 类型检查与自动化测试

```bash
# 全仓 TypeScript 类型检查
npm run typecheck

# 运行 shared 与 server 单元测试及真实 Gate 二进制 E2E 测试（Vitest）
npm test
```

---

## 配置并运行 Minekube Gate

首次启动后，前往界面 **`网络与安全设置` -> `管理器运行时 (Manager Runtime)`**：

1. **Managed 本地托管模式（推荐）**：
   - **一键下载安装**：点击 **下载 / 安装 Gate 二进制（Install Gate Binary）**，后端自动从 `minekube/gate` GitHub Releases 拉取匹配当前系统与架构的官方单文件可执行程序，校验 `checksums.txt` SHA-256 后保存至 `data/bin/gate(.exe)`。
   - **使用本地已有二进制**：在 `Gate 二进制路径 (gateBinaryPath)` 填入路径（如 `C:\Tools\gate.exe` 或 `/usr/local/bin/gate`），点击 **检测二进制（Detect Binary）** 验证版本。
   - 确认 `config.yml` 中 `api.enabled: true`（默认开启，绑定 `localhost:8080`），点击顶部 **启动（Start）** 即可托管真实 Gate 代理。
2. **External 外部 Gate API 模式**：
   - 将运行模式切换为 **External Gate API (`external`)**，在 `External API Bind` 中填写外部 Gate 实例的 ConnectRPC 地址（如 `127.0.0.1:8080` 或 `http://10.0.0.5:8080`）并保存即可直接接管查询与热更新。
