# Gate Extra Manager

[English](README.md) | 简体中文

Gate Extra Manager 是面向 [Minekube Gate](https://github.com/minekube/gate) 与 [Gate Extra](https://github.com/NorthlineMC/Gate-Extra) 的 Web 管理面板，用于通过浏览器完成 Minecraft 代理转发规则、监听器、配置、日志与进程生命周期管理，无需手动编辑 YAML。

## 界面截图

| 首次初始化向导 | 概览（深色主题） |
|---|---|
| ![初始化向导](docs/screenshots/setup-wizard.png) | ![概览深色](docs/screenshots/overview-dark.png) |

| 概览（浅色主题） | 代理线路与四类端口清单 |
|---|---|
| ![概览浅色](docs/screenshots/overview-light.png) | ![代理线路](docs/screenshots/listeners-dark.png) |

## 核心功能

- **快速服务器转发向导**：在概览、代理线路与代理与路由页面均可一键打开 3 步向导——支持粘贴 `IP:Port` / `Domain:Port` 自动解析、测试源服务器真实 TCP 与 Minecraft SLP（展示延迟、MOTD、版本与在线人数）、配置代理监听端口/可选域名/Hypixel 优化并实时校验端口占用与冲突、未启动时自动拉起 Gate Extra、增量热重载生效（失败自动回滚）并输出可复制的玩家连接地址。
- **首次初始化与管理员认证**：首次访问自动执行环境检测（Node.js、系统架构、`data/` 目录写权限、Gate/Gate Extra 程序检测与端口状态），创建 scrypt 哈希管理员账号，全量 API 与 WebSocket (`?token=`) 强制鉴权，支持登录限流、可选 `GATE_MANAGER_SETUP_TOKEN` 防止未初始化远程接管以及面板内修改密码。
- **单进程多监听器与路由管理**：
  - 优先驱动 [Gate Extra](https://github.com/NorthlineMC/Gate-Extra) 原生单进程多监听器（`extra.listeners`），支持零中断增量热重载；在原版 `gate` 下自动回退至多实例 Lite 协调引擎。
  - 同时支持**多端口独立转发**与**单端口多域名分流**（精确域名、`*.domain`、通配 `*`）。
  - 保存前强制校验端口合法性（`1-65535`）、真实操作系统端口占用、重复监听、循环转发及保留端口冲突。
  - 支持为每条规则独立开关 **Hypixel 优化**（重写握手域名与目标端口并保留 FML 标记、自动解析 `_minecraft._tcp` SRV 记录、关闭 PROXY Protocol；默认关闭）。
- **完整代理运维能力**：经典代理后端/回退/`forcedHosts` 与 Lite 路由、在线玩家管理（Java/Bedrock 元数据、跨服传送/踢出）、双行 MOTD 与 64×64 图标编辑器（含实时自检 Ping）、WebSocket 实时控制台（同步持久化至 `data/logs/gate-manager.log`）、原始 `config.yml` 编辑/差异对比/备份回滚，以及中英文与深浅色主题切换。

## 默认端口与数据目录

所有运行时数据（配置、备份、账号会话、已安装二进制、日志）统一存放在项目 `data/` 目录（可通过 `GATE_MANAGER_DATA_DIR` 或 `DATA_DIR` 覆盖）：

| 端口角色 | 默认监听 | 访问范围 | 说明 |
|---|---|---|---|
| Web 管理面板端口 | `0.0.0.0:3001`（systemd/Compose 默认 `127.0.0.1:3001`） | 运维管理 | 对外提供时建议置于 HTTPS 反向代理后 |
| Gate 管理 API 端口 | `127.0.0.1:9090` | 仅本地回环 | 切勿直接暴露至公网 |
| 健康检查端口 | `127.0.0.1:9091` | 仅本地回环 | 默认关闭 |
| Minecraft 代理监听端口 | `0.0.0.0:25565`（及自定义线路端口） | 面向玩家 | 通过代理线路或快速转发向导管理 |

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

- **防止未初始化实例被远程接管**：在公网服务器首次部署时，建议保持 `HOST=127.0.0.1`（通过 SSH 端口转发访问）或设置环境变量 `GATE_MANAGER_SETUP_TOKEN=<随机密钥>`，使 `POST /api/v1/setup/initialize` 强制校验 `X-Setup-Token` 请求头。
- **保护 Gate 管理 API**：Gate 内置 ConnectRPC API（`127.0.0.1:9090`）默认无认证，初始化向导默认阻止非回环地址绑定，除非显式确认。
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
