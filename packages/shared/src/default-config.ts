/**
 * Default Minekube Gate configuration bootstrapped when no config.yml exists.
 * - Matches exact camelCase field names verified against github.com/minekube/gate.
 * - Enables Gate's built-in ConnectRPC/HTTP Management API on loopback (127.0.0.1:9090).
 * - Provides a minimal starter backend entry (`lobby`) without demo/mock assumptions.
 */
export const DEFAULT_GATE_CONFIG_YAML = `# Minekube Gate Proxy Configuration
# Managed by Gate Manager — https://gate.minekube.com/guide/config

config:
  # Address to listen for incoming Minecraft Java Edition connections
  bind: 0.0.0.0:25565

  # Authenticate players with Mojang session servers (recommended: true)
  onlineMode: true
  onlineModeKickExistingPlayers: false
  forceKeyAuthentication: true

  # Registered backend servers (Classic Proxy Mode)
  servers:
    lobby: 127.0.0.1:25566

  # Ordered login & fallback servers (must exist in config.servers)
  try:
    - lobby

  # Automatically reconnect players to the next try server on unexpected backend crash
  failoverOnUnexpectedServerDisconnect: true

  # Route players directly to specific servers based on the domain they connect with
  forcedHosts: {}

  # Server List Ping (MOTD & metadata)
  status:
    motd: |-
      §b§lMinekube Gate Proxy
      §7Managed by Gate Manager
    showMaxPlayers: 1000
    versionName: ""
    logPingRequests: false

  # Player info forwarding to backend servers (none | legacy | bungeeguard | velocity)
  forwarding:
    mode: legacy
    velocitySecret: ""
    bungeeGuardSecret: ""

  # Packet compression (-1 threshold disables; level -1 = default zlib)
  compression:
    threshold: 256
    level: -1

  # Network timeouts
  connectionTimeout: 5s
  readTimeout: 30s
  writeTimeout: 10s

  # Connection & login rate-limiting (token bucket per /24 IPv4 or /64 IPv6)
  quota:
    connections:
      enabled: true
      ops: 5
      burst: 10
      maxEntries: 1000
    logins:
      enabled: true
      ops: 0.4
      burst: 3
      maxEntries: 1000

  # Per-connection serverbound packet flood limiter
  packetLimiter:
    interval: 7s
    packetsPerSecond: 500
    bytesPerSecond: -1

  # HAProxy PROXY protocol settings
  proxyProtocol: false
  proxyProtocolBackend: false
  proxyProtocolTrustedProxies:
    - 127.0.0.0/8
    - 10.0.0.0/8
    - 172.16.0.0/12
    - 192.168.0.0/16

  # Built-in proxy commands & messaging
  builtinCommands: true
  requireBuiltinCommandPermissions: false
  announceProxyCommands: true
  bungeePluginChannelEnabled: true
  acceptTransfers: false
  announceForge: false
  brandSuffix: " (Gate by Minekube)"
  shutdownReason: "§cGate proxy is shutting down...\\nPlease reconnect in a moment!"
  debug: false

  # GameSpy 4 UDP Query
  query:
    enabled: false
    port: 25577
    showPlugins: false

  # Lite Reverse Proxy Mode (set enabled: true to activate L7 virtual-host routing)
  lite:
    enabled: false
    routes: []

# Built-in ConnectRPC / HTTP Management API (keep bound to loopback)
api:
  enabled: true
  bind: 127.0.0.1:9090

# Kubernetes gRPC Health Probe
healthService:
  enabled: false
  bind: 127.0.0.1:9091

# Minekube Connect Network Tunnel
connect:
  enabled: false
  name: ""
  allowOfflineModePlayers: false
  enforcePassthrough: false

# Set true to disable Gate's built-in config file watcher
noAutoReload: false
`;
