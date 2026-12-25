import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GATE_API_BIND,
  DEFAULT_GATE_CONFIG_YAML,
  DEFAULT_HEALTH_SERVICE_BIND,
  DEFAULT_MANAGER_PORT,
  ERROR_CODES,
  LISTENER_ENGINES,
  PORT_ROLES,
  PROXY_LINE_MODES,
  SETUP_INSTALL_GATE_MODES,
  authSessionSchema,
  changePasswordRequestSchema,
  classifyConfigDiff,
  formatHostPort,
  isLoopbackHost,
  isPublicBindHost,
  isValidHost,
  isValidPort,
  isValidProxyHostPattern,
  listenerSaveResponseSchema,
  listenersStateSchema,
  listenerValidationResultSchema,
  loginRequestSchema,
  loginResponseSchema,
  parseHostPort,
  proxyHostPatternsOverlap,
  proxyLineInputSchema,
  setupInitializeRequestSchema,
  setupStatusSchema,
  validateGateConfig,
  validateProxyLines,
} from '../index.js';
import type { GateConfig, PortSummaryItem, ProxyLineInput } from '../index.js';

describe('port defaults, roles, error codes, and DEFAULT_GATE_CONFIG_YAML', () => {
  it('exports the updated default port constants and roles', () => {
    expect(DEFAULT_MANAGER_PORT).toBe(3001);
    expect(DEFAULT_GATE_API_BIND).toBe('127.0.0.1:9090');
    expect(DEFAULT_HEALTH_SERVICE_BIND).toBe('127.0.0.1:9091');
    expect(PORT_ROLES).toEqual(['web_panel', 'gate_api', 'mc_proxy', 'target_server']);
    expect(PROXY_LINE_MODES).toEqual(['multi_port', 'multi_domain']);
    expect(LISTENER_ENGINES).toEqual(['gate_extra', 'multi_instance']);
    expect(SETUP_INSTALL_GATE_MODES).toEqual(['none', 'official', 'gate_extra', 'both']);
  });

  it('includes all required auth, setup, and port ERROR_CODES', () => {
    expect(ERROR_CODES.UNAUTHORIZED).toBe('UNAUTHORIZED');
    expect(ERROR_CODES.SETUP_REQUIRED).toBe('SETUP_REQUIRED');
    expect(ERROR_CODES.SETUP_ALREADY_COMPLETED).toBe('SETUP_ALREADY_COMPLETED');
    expect(ERROR_CODES.PORT_CONFLICT).toBe('PORT_CONFLICT');
    expect(ERROR_CODES.PORT_IN_USE).toBe('PORT_IN_USE');
    expect(ERROR_CODES.INVALID_PORT).toBe('INVALID_PORT');
  });

  it('configures api.bind 127.0.0.1:9090 and healthService.bind 127.0.0.1:9091 in DEFAULT_GATE_CONFIG_YAML', () => {
    expect(DEFAULT_GATE_CONFIG_YAML).toContain('bind: 127.0.0.1:9090');
    expect(DEFAULT_GATE_CONFIG_YAML).toContain('bind: 127.0.0.1:9091');
    const validation = validateGateConfig(DEFAULT_GATE_CONFIG_YAML);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);
  });

  it('warns on non-loopback api.bind and stays silent on loopback binds', () => {
    for (const loopback of ['127.0.0.1:9090', 'localhost:9090', '[::1]:9090', '127.0.1.5:9090']) {
      expect(isLoopbackHost(loopback)).toBe(true);
      expect(isPublicBindHost(loopback)).toBe(false);
      const res = validateGateConfig({ api: { enabled: true, bind: loopback } });
      expect(res.valid).toBe(true);
      expect(res.warnings.some((w) => w.code === 'API_NON_LOOPBACK_BIND')).toBe(false);
    }

    for (const exposed of ['0.0.0.0:9090', ':9090', '192.168.1.10:9090', '[::]:9090', '127.example.com:9090']) {
      expect(isLoopbackHost(exposed)).toBe(false);
      expect(isPublicBindHost(exposed)).toBe(true);
      const res = validateGateConfig({ api: { enabled: true, bind: exposed } });
      expect(res.valid).toBe(true);
      expect(res.warnings.some((w) => w.code === 'API_NON_LOOPBACK_BIND')).toBe(true);
    }
  });
});

describe('host, port, and host-pattern helpers', () => {
  it('parses and formats IPv4, IPv6, and hostname addresses', () => {
    expect(parseHostPort('127.0.0.1:9090')).toEqual({ host: '127.0.0.1', port: 9090 });
    expect(parseHostPort('[::1]:9090')).toEqual({ host: '::1', port: 9090 });
    expect(parseHostPort(':25565')).toEqual({ host: '', port: 25565 });
    expect(parseHostPort('::1:9090')).toBeNull();
    expect(formatHostPort('0.0.0.0', 25565)).toBe('0.0.0.0:25565');
    expect(formatHostPort('::1', 9090)).toBe('[::1]:9090');
    expect(isValidPort(1)).toBe(true);
    expect(isValidPort(65535)).toBe(true);
    expect(isValidPort(0)).toBe(false);
    expect(isValidPort(65536)).toBe(false);
    expect(isValidPort(25565.5)).toBe(false);
  });

  it('validates bare hosts without ports', () => {
    expect(isValidHost('0.0.0.0')).toBe(true);
    expect(isValidHost('127.0.0.1')).toBe(true);
    expect(isValidHost('localhost')).toBe(true);
    expect(isValidHost('mc.internal.local')).toBe(true);
    expect(isValidHost('::1')).toBe(true);
    expect(isValidHost('[::1]')).toBe(true);

    expect(isValidHost('')).toBe(false);
    expect(isValidHost('127.0.0.1:25565')).toBe(false);
    expect(isValidHost('mc.example.com:25565')).toBe(false);
    expect(isValidHost('*.example.com')).toBe(false);
    expect(isValidHost('bad host')).toBe(false);
  });

  it('validates proxy host patterns and overlap rules', () => {
    expect(isValidProxyHostPattern('*')).toBe(true);
    expect(isValidProxyHostPattern('play.example.com')).toBe(true);
    expect(isValidProxyHostPattern('*.example.com')).toBe(true);
    expect(isValidProxyHostPattern('*.build.example.com')).toBe(true);
    expect(isValidProxyHostPattern('localhost')).toBe(true);

    expect(isValidProxyHostPattern('')).toBe(false);
    expect(isValidProxyHostPattern('*.')).toBe(false);
    expect(isValidProxyHostPattern('*.*.example.com')).toBe(false);
    expect(isValidProxyHostPattern('play*.example.com')).toBe(false);
    expect(isValidProxyHostPattern('play.example.com:25565')).toBe(false);
    expect(isValidProxyHostPattern('has space.com')).toBe(false);

    expect(proxyHostPatternsOverlap('*', 'play.example.com')).toBe(true);
    expect(proxyHostPatternsOverlap('play.example.com', 'PLAY.EXAMPLE.COM.')).toBe(true);
    expect(proxyHostPatternsOverlap('*.example.com', 'play.example.com')).toBe(true);
    expect(proxyHostPatternsOverlap('*.example.com', 'a.b.example.com')).toBe(true);
    expect(proxyHostPatternsOverlap('*.example.com', 'example.com')).toBe(false);
    expect(proxyHostPatternsOverlap('*.example.com', 'badexample.com')).toBe(false);
    expect(proxyHostPatternsOverlap('*.example.com', '*.sub.example.com')).toBe(true);
    expect(proxyHostPatternsOverlap('*.a.example.com', '*.b.example.com')).toBe(false);
    expect(proxyHostPatternsOverlap('survival.example.com', 'skyblock.example.com')).toBe(false);
  });
});

describe('setup and auth Zod schemas', () => {
  it('validates setupInitializeRequestSchema constraints and defaults', () => {
    const ok = setupInitializeRequestSchema.safeParse({
      adminUsername: 'ops_admin-01.mc',
      adminPassword: 'strong-password-123',
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.gateApiBind).toBe('127.0.0.1:9090');
      expect(ok.data.installGate).toBe('none');
      expect(ok.data.allowPublicApiBind).toBe(false);
    }

    const withGateExtra = setupInitializeRequestSchema.safeParse({
      adminUsername: 'admin',
      adminPassword: 'Password123!',
      gateApiBind: '127.0.0.1:9090',
      runtimeMode: 'managed',
      installGate: 'gate_extra',
    });
    expect(withGateExtra.success).toBe(true);

    // Invalid username: too short, too long, or illegal characters
    expect(
      setupInitializeRequestSchema.safeParse({
        adminUsername: 'ab',
        adminPassword: 'strong-password',
      }).success,
    ).toBe(false);
    expect(
      setupInitializeRequestSchema.safeParse({
        adminUsername: 'a'.repeat(33),
        adminPassword: 'strong-password',
      }).success,
    ).toBe(false);
    expect(
      setupInitializeRequestSchema.safeParse({
        adminUsername: 'bad user!',
        adminPassword: 'strong-password',
      }).success,
    ).toBe(false);

    // Invalid password: < 8 chars
    expect(
      setupInitializeRequestSchema.safeParse({
        adminUsername: 'admin',
        adminPassword: 'short',
      }).success,
    ).toBe(false);

    // Invalid gateApiBind
    expect(
      setupInitializeRequestSchema.safeParse({
        adminUsername: 'admin',
        adminPassword: 'strong-password',
        gateApiBind: 'not-a-host-port',
      }).success,
    ).toBe(false);
  });

  it('validates SetupStatus, LoginRequest, LoginResponse, AuthSession, and ChangePasswordRequest', () => {
    const status = setupStatusSchema.safeParse({
      initialized: false,
      hasAdmin: false,
      gateBinaryFound: true,
      gateBinaryPath: 'data/bin/gate-extra.exe',
      gateBinaryVersion: 'v0.84.17-extra',
      gateExtraAvailable: true,
      gateApiBind: '127.0.0.1:9090',
      webPanelPort: 3001,
      dataDir: 'data',
      checks: [
        {
          id: 'node',
          label: 'Node.js Runtime',
          ok: true,
          detail: 'v22.14.0',
          severity: 'info',
        },
      ],
      ports: [
        {
          role: 'web_panel',
          bind: '0.0.0.0:3001',
          host: '0.0.0.0',
          port: 3001,
          inUse: true,
          owner: 'gate-manager',
          publicExposed: true,
        },
        {
          role: 'gate_api',
          bind: '127.0.0.1:9090',
          host: '127.0.0.1',
          port: 9090,
          inUse: false,
          owner: 'gate-api',
          publicExposed: false,
        },
      ],
    });
    expect(status.success).toBe(true);

    expect(loginRequestSchema.safeParse({ username: 'admin', password: 'secret' }).success).toBe(true);
    expect(loginRequestSchema.safeParse({ username: '', password: 'secret' }).success).toBe(false);

    const user = {
      username: 'admin',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    expect(
      loginResponseSchema.safeParse({
        token: 'tok_abc123',
        user,
        expiresAt: '2026-01-08T00:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(
      authSessionSchema.safeParse({
        user,
        expiresAt: '2026-01-08T00:00:00.000Z',
      }).success,
    ).toBe(true);

    expect(
      changePasswordRequestSchema.safeParse({
        currentPassword: 'old-password',
        newPassword: 'new-strong-password',
      }).success,
    ).toBe(true);
    expect(
      changePasswordRequestSchema.safeParse({
        currentPassword: 'old-password',
        newPassword: '123',
      }).success,
    ).toBe(false);
  });
});

describe('proxyLineInputSchema and listener response schemas', () => {
  it('accepts valid multi_port and multi_domain inputs and rejects malformed values', () => {
    const validPort = proxyLineInputSchema.safeParse({
      name: 'Survival Port',
      enabled: true,
      mode: 'multi_port',
      listenHost: '0.0.0.0',
      listenPort: 25566,
      hosts: ['*'],
      targetHost: '127.0.0.1',
      targetPort: 25571,
      proxyProtocol: false,
      cachePingTTL: '10s',
    });
    expect(validPort.success).toBe(true);

    const validDomain = proxyLineInputSchema.safeParse({
      name: 'Skyblock Domain',
      enabled: true,
      mode: 'multi_domain',
      listenHost: '0.0.0.0',
      listenPort: 25565,
      hosts: ['sky.example.com', '*.sky.example.com'],
      targetHost: '10.0.0.12',
      targetPort: 25572,
      strategy: 'round-robin',
    });
    expect(validDomain.success).toBe(true);

    // Invalid ports
    expect(
      proxyLineInputSchema.safeParse({
        name: 'Bad Port 0',
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 0,
        targetHost: '127.0.0.1',
        targetPort: 25571,
      }).success,
    ).toBe(false);
    expect(
      proxyLineInputSchema.safeParse({
        name: 'Bad Port 70000',
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 25566,
        targetHost: '127.0.0.1',
        targetPort: 70000,
      }).success,
    ).toBe(false);

    // Empty name or targetHost
    expect(
      proxyLineInputSchema.safeParse({
        name: '   ',
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 25566,
        targetHost: '127.0.0.1',
        targetPort: 25571,
      }).success,
    ).toBe(false);
    expect(
      proxyLineInputSchema.safeParse({
        name: 'Missing Target',
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 25566,
        targetHost: '',
        targetPort: 25571,
      }).success,
    ).toBe(false);

    // Invalid host pattern & empty hosts in multi_domain
    expect(
      proxyLineInputSchema.safeParse({
        name: 'Bad Pattern',
        mode: 'multi_domain',
        listenHost: '0.0.0.0',
        listenPort: 25566,
        hosts: ['bad*pattern.com'],
        targetHost: '127.0.0.1',
        targetPort: 25571,
      }).success,
    ).toBe(false);
    expect(
      proxyLineInputSchema.safeParse({
        name: 'Empty Domain Hosts',
        mode: 'multi_domain',
        listenHost: '0.0.0.0',
        listenPort: 25566,
        hosts: [],
        targetHost: '127.0.0.1',
        targetPort: 25571,
      }).success,
    ).toBe(false);
  });

  it('validates ListenersState, ListenerValidationResult, and ListenerSaveResponse shapes', () => {
    const sampleLine = {
      id: 'survival',
      name: 'Survival',
      enabled: true,
      mode: 'multi_port' as const,
      listenHost: '0.0.0.0',
      listenPort: 25566,
      hosts: ['*'],
      targetHost: '127.0.0.1',
      targetPort: 25571,
      runtimeStatus: 'active' as const,
      runtimeError: null,
      activeConnections: 3,
      targetHealth: null,
    };

    expect(
      listenersStateSchema.safeParse({
        engine: 'gate_extra',
        engineDetail: 'Gate Extra native multi-listener',
        lines: [sampleLine],
        portInventory: [],
        hotReloadSupported: true,
      }).success,
    ).toBe(true);

    expect(
      listenerValidationResultSchema.safeParse({
        valid: false,
        issues: [
          {
            severity: 'error',
            code: ERROR_CODES.PORT_CONFLICT,
            field: 'listenPort',
            message: 'Collides with Gate API',
            role: 'gate_api',
            conflictingWith: '127.0.0.1:9090',
          },
        ],
        portInventory: [],
      }).success,
    ).toBe(true);

    expect(
      listenerSaveResponseSchema.safeParse({
        line: sampleLine,
        lines: [sampleLine],
        hotReloaded: true,
        affectedListeners: ['0.0.0.0:25566'],
        unaffectedListeners: ['0.0.0.0:25567'],
        restartRequired: false,
        message: 'Hot reloaded without affecting other listeners',
      }).success,
    ).toBe(true);
  });
});

describe('validateProxyLines', () => {
  const reservedPorts: PortSummaryItem[] = [
    {
      role: 'web_panel',
      bind: '0.0.0.0:3001',
      host: '0.0.0.0',
      port: 3001,
      inUse: true,
      owner: 'Web Panel',
      publicExposed: true,
    },
    {
      role: 'gate_api',
      bind: '127.0.0.1:9090',
      host: '127.0.0.1',
      port: 9090,
      inUse: true,
      owner: 'Gate Management API',
      publicExposed: false,
    },
    {
      role: 'gate_api',
      bind: '127.0.0.1:9091',
      host: '127.0.0.1',
      port: 9091,
      inUse: false,
      owner: 'Gate Health Service',
      publicExposed: false,
    },
    {
      role: 'mc_proxy',
      bind: '0.0.0.0:25565',
      host: '0.0.0.0',
      port: 25565,
      inUse: true,
      owner: 'Main Gate Proxy',
      publicExposed: true,
    },
  ];

  it('passes valid non-overlapping multi-port and shared-port multi-domain lines', () => {
    const lines: ProxyLineInput[] = [
      {
        id: 'port-a',
        name: 'Survival Port',
        enabled: true,
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 25566,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25571,
      },
      {
        id: 'domain-1',
        name: 'Lobby Domain',
        enabled: true,
        mode: 'multi_domain',
        listenHost: '0.0.0.0',
        listenPort: 25567,
        hosts: ['lobby.example.com'],
        targetHost: '127.0.0.1',
        targetPort: 25572,
      },
      {
        id: 'domain-2',
        name: 'MiniGames Wildcard',
        enabled: true,
        mode: 'multi_domain',
        listenHost: '0.0.0.0',
        listenPort: 25567,
        hosts: ['*.mini.example.com'],
        targetHost: '127.0.0.1',
        targetPort: 25573,
      },
    ];

    expect(validateProxyLines(lines, reservedPorts)).toEqual([]);
  });

  it('detects port range and format errors', () => {
    const lines: ProxyLineInput[] = [
      {
        id: 'bad',
        name: '',
        enabled: true,
        mode: 'multi_domain',
        listenHost: '0.0.0.0:25566',
        listenPort: 70000,
        hosts: [],
        targetHost: '',
        targetPort: 0,
        cachePingTTL: 'not-a-duration',
      },
    ];

    const issues = validateProxyLines(lines, reservedPorts);
    const fields = issues.map((i) => i.field);
    expect(fields).toContain('name');
    expect(fields).toContain('listenHost');
    expect(fields).toContain('listenPort');
    expect(fields).toContain('targetHost');
    expect(fields).toContain('targetPort');
    expect(fields).toContain('hosts');
    expect(fields).toContain('cachePingTTL');
    expect(issues.some((i) => i.code === ERROR_CODES.INVALID_PORT)).toBe(true);
  });

  it('detects collisions with reserved roles (web_panel, gate_api, health, main Gate bind)', () => {
    const lines: ProxyLineInput[] = [
      {
        id: 'hit-panel',
        name: 'Hit Panel',
        enabled: true,
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 3001,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25571,
      },
      {
        id: 'hit-api',
        name: 'Hit API',
        enabled: true,
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 9090,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25572,
      },
      {
        id: 'hit-health',
        name: 'Hit Health',
        enabled: true,
        mode: 'multi_port',
        listenHost: '127.0.0.1',
        listenPort: 9091,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25573,
      },
      {
        id: 'hit-main',
        name: 'Hit Main',
        enabled: true,
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 25565,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25574,
      },
    ];

    const issues = validateProxyLines(lines, reservedPorts);
    expect(issues).toHaveLength(4);
    expect(issues.every((i) => i.code === ERROR_CODES.PORT_CONFLICT)).toBe(true);
    expect(issues.map((i) => i.role)).toEqual(['web_panel', 'gate_api', 'gate_api', 'mc_proxy']);
  });

  it('does not self-conflict when reservedPorts includes the line itself via lineId', () => {
    const line: ProxyLineInput = {
      id: 'line-1',
      name: 'Existing Line',
      enabled: true,
      mode: 'multi_port',
      listenHost: '0.0.0.0',
      listenPort: 25568,
      hosts: ['*'],
      targetHost: '127.0.0.1',
      targetPort: 25578,
    };
    const selfReserved: PortSummaryItem[] = [
      ...reservedPorts,
      {
        role: 'mc_proxy',
        bind: '0.0.0.0:25568',
        host: '0.0.0.0',
        port: 25568,
        inUse: true,
        owner: 'Existing Line',
        publicExposed: true,
        lineId: 'line-1',
      },
    ];

    expect(validateProxyLines([line], selfReserved)).toEqual([]);
  });

  it('detects overlapping host patterns on the same listen and multi_port vs multi_domain conflicts', () => {
    const overlappingDomains: ProxyLineInput[] = [
      {
        id: 'd1',
        name: 'Wildcard',
        enabled: true,
        mode: 'multi_domain',
        listenHost: '0.0.0.0',
        listenPort: 25567,
        hosts: ['*.example.com'],
        targetHost: '127.0.0.1',
        targetPort: 25571,
      },
      {
        id: 'd2',
        name: 'Specific',
        enabled: true,
        mode: 'multi_domain',
        listenHost: '0.0.0.0',
        listenPort: 25567,
        hosts: ['play.example.com'],
        targetHost: '127.0.0.1',
        targetPort: 25572,
      },
    ];
    const domainIssues = validateProxyLines(overlappingDomains);
    expect(domainIssues).toHaveLength(1);
    expect(domainIssues[0]?.code).toBe(ERROR_CODES.PORT_CONFLICT);
    expect(domainIssues[0]?.field).toBe('hosts');

    const mixedModes: ProxyLineInput[] = [
      {
        id: 'p1',
        name: 'Exclusive Port',
        enabled: true,
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 25568,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25571,
      },
      {
        id: 'd3',
        name: 'Domain On Same Port',
        enabled: true,
        mode: 'multi_domain',
        listenHost: '0.0.0.0',
        listenPort: 25568,
        hosts: ['sky.example.com'],
        targetHost: '127.0.0.1',
        targetPort: 25572,
      },
    ];
    const mixedIssues = validateProxyLines(mixedModes);
    expect(mixedIssues).toHaveLength(1);
    expect(mixedIssues[0]?.code).toBe(ERROR_CODES.PORT_CONFLICT);
    expect(mixedIssues[0]?.field).toBe('listenPort');

    // Wildcard bind vs specific IP bind on same port cannot share socket
    const wildcardVsIp: ProxyLineInput[] = [
      {
        id: 'w1',
        name: 'Any IP',
        enabled: true,
        mode: 'multi_domain',
        listenHost: '0.0.0.0',
        listenPort: 25569,
        hosts: ['a.example.com'],
        targetHost: '127.0.0.1',
        targetPort: 25571,
      },
      {
        id: 'w2',
        name: 'Loopback Only',
        enabled: true,
        mode: 'multi_domain',
        listenHost: '127.0.0.1',
        listenPort: 25569,
        hosts: ['b.example.com'],
        targetHost: '127.0.0.1',
        targetPort: 25572,
      },
    ];
    const bindIssues = validateProxyLines(wildcardVsIp);
    expect(bindIssues).toHaveLength(1);
    expect(bindIssues[0]?.code).toBe(ERROR_CODES.PORT_CONFLICT);
    expect(bindIssues[0]?.field).toBe('listenHost');

    // Distinct non-wildcard IPs on the same port do not collide
    const distinctIps: ProxyLineInput[] = [
      {
        id: 'ip1',
        name: 'NIC 1',
        enabled: true,
        mode: 'multi_port',
        listenHost: '127.0.0.1',
        listenPort: 25570,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25581,
      },
      {
        id: 'ip2',
        name: 'NIC 2',
        enabled: true,
        mode: 'multi_port',
        listenHost: '192.168.1.20',
        listenPort: 25570,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25582,
      },
    ];
    expect(validateProxyLines(distinctIps)).toEqual([]);
  });

  it('detects target == listen forwarding loops on the same host', () => {
    const loopLines: ProxyLineInput[] = [
      {
        id: 'loop-exact',
        name: 'Exact Loop',
        enabled: true,
        mode: 'multi_port',
        listenHost: '127.0.0.1',
        listenPort: 25566,
        hosts: ['*'],
        targetHost: 'localhost',
        targetPort: 25566,
      },
      {
        id: 'loop-wildcard',
        name: 'Wildcard Loop',
        enabled: true,
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 25567,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25567,
      },
    ];

    const issues = validateProxyLines(loopLines);
    expect(issues).toHaveLength(2);
    expect(issues.every((i) => i.code === ERROR_CODES.PORT_CONFLICT && i.field === 'targetPort')).toBe(true);

    // Listening on 0.0.0.0:25568 and targeting a remote host's 25568 is NOT a loop
    const remoteSamePort: ProxyLineInput[] = [
      {
        id: 'remote-ok',
        name: 'Remote Backend Same Port',
        enabled: true,
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 25568,
        hosts: ['*'],
        targetHost: '10.0.0.50',
        targetPort: 25568,
      },
    ];
    expect(validateProxyLines(remoteSamePort)).toEqual([]);
  });

  it('ignores port conflicts for disabled lines', () => {
    const lines: ProxyLineInput[] = [
      {
        id: 'active',
        name: 'Active',
        enabled: true,
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 25566,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25571,
      },
      {
        id: 'disabled',
        name: 'Disabled Backup',
        enabled: false,
        mode: 'multi_port',
        listenHost: '0.0.0.0',
        listenPort: 25566,
        hosts: ['*'],
        targetHost: '127.0.0.1',
        targetPort: 25572,
      },
    ];
    expect(validateProxyLines(lines, reservedPorts)).toEqual([]);
  });
});

describe('Gate Extra YAML validation and hot-reload diff', () => {
  it('accepts valid top-level extra.listeners and marks changes as hotReloadable in Classic or Lite mode', () => {
    const base: GateConfig = {
      config: { bind: '0.0.0.0:25565' },
      api: { enabled: true, bind: '127.0.0.1:9090' },
      healthService: { enabled: false, bind: '127.0.0.1:9091' },
      extra: {
        listeners: [
          {
            id: 'survival',
            name: 'Survival',
            enabled: true,
            listen: '0.0.0.0:25566',
            hosts: ['survival.example.com'],
            backend: ['127.0.0.1:25571'],
            strategy: 'sequential',
            proxyProtocol: false,
            tcpShieldRealIP: false,
            modifyVirtualHost: false,
            cachePingTTL: '10s',
          },
        ],
      },
    };

    const validation = validateGateConfig(base as Record<string, unknown>);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);

    const updated = structuredClone(base);
    updated.extra!.listeners!.push({
      id: 'skyblock',
      name: 'Skyblock',
      enabled: true,
      listen: '0.0.0.0:25566',
      hosts: ['skyblock.example.com'],
      backend: ['127.0.0.1:25572'],
    });

    const diff = classifyConfigDiff(base, updated);
    expect(diff.changed).toBe(true);
    expect(diff.hotReloadable).toBe(true);
    expect(diff.restartRequired).toBe(false);
  });

  it('detects extra.listeners duplicate ids, api.bind collisions, and overlapping host patterns', () => {
    const invalidCfg = {
      config: { bind: '0.0.0.0:25565' },
      api: { enabled: true, bind: '127.0.0.1:9090' },
      extra: {
        listeners: [
          {
            id: 'dup',
            enabled: true,
            listen: '0.0.0.0:9090',
            hosts: ['a.example.com'],
            backend: ['127.0.0.1:25571'],
          },
          {
            id: 'DUP',
            enabled: true,
            listen: '0.0.0.0:25566',
            hosts: ['*.example.com'],
            backend: ['127.0.0.1:25572'],
          },
          {
            id: 'overlap',
            enabled: true,
            listen: '0.0.0.0:25566',
            hosts: ['play.example.com'],
            backend: ['127.0.0.1:25573'],
          },
        ],
      },
    };

    const res = validateGateConfig(invalidCfg);
    expect(res.valid).toBe(false);
    const codes = res.errors.map((e) => e.code);
    expect(codes).toContain('DUPLICATE_EXTRA_LISTENER_ID');
    expect(codes).toContain(ERROR_CODES.PORT_CONFLICT);
  });
});
