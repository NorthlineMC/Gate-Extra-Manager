import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ERROR_CODES } from '@gate-manager/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type GateManagerApp } from '../app.js';

function expectWsRejected(url: string, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error(`Timed out waiting for WebSocket rejection on ${url}`));
    }, timeoutMs);

    ws.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        ws.close();
        reject(new Error(`Expected WebSocket to be rejected, but it opened: ${url}`));
      },
      { once: true },
    );

    ws.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );

    ws.addEventListener(
      'close',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

describe('First-Run Setup Wizard & Authentication', () => {
  let tmpDir: string;
  let webDistDir: string;
  let ctx: GateManagerApp | null = null;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gate-manager-setup-auth-'));
    webDistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gate-manager-web-dist-'));
    await fs.writeFile(path.join(webDistDir, 'index.html'), '<!doctype html><html><body>Gate Manager UI</body></html>', 'utf8');
  });

  afterEach(async () => {
    if (ctx) {
      await ctx.app.close();
      ctx = null;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
    await fs.rm(webDistDir, { recursive: true, force: true });
  });

  it('detects existing uninitialized install, serves public static assets & setup/status, and guards APIs with 428 SETUP_REQUIRED', async () => {
    // Simulate an existing install with legacy config.yml (localhost:8080 & health 9090) and no auth.json
    const legacyYaml = `config:
  bind: 0.0.0.0:25565
  servers:
    lobby: 127.0.0.1:25566
  try:
    - lobby
api:
  enabled: true
  bind: localhost:8080
healthService:
  enabled: false
  bind: 0.0.0.0:9090
`;
    await fs.writeFile(path.join(tmpDir, 'config.yml'), legacyYaml, 'utf8');

    ctx = await createApp({
      dataDir: tmpDir,
      webDistDir,
      enableBackgroundTimers: false,
      logger: false,
    });

    // Static web assets remain public before setup
    const staticRes = await ctx.app.inject({ method: 'GET', url: '/' });
    expect(staticRes.statusCode).toBe(200);
    expect(staticRes.body).toContain('Gate Manager UI');

    // /api/v1/health stays public
    const healthRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(healthRes.statusCode).toBe(200);

    // /api/v1/setup/status returns uninitialized + real checks + 4 port roles
    const statusRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/setup/status' });
    expect(statusRes.statusCode).toBe(200);
    const status = statusRes.json().data;
    expect(status.initialized).toBe(false);
    expect(status.hasAdmin).toBe(false);
    expect(status.gateApiBind).toBe('127.0.0.1:9090');
    expect(typeof status.webPanelPort).toBe('number');
    expect(Array.isArray(status.checks)).toBe(true);
    expect(status.checks.some((c: { id: string }) => c.id === 'node_version')).toBe(true);
    expect(status.checks.some((c: { id: string }) => c.id === 'data_dir_writable')).toBe(true);
    expect(status.checks.some((c: { id: string }) => c.id === 'gate_binary')).toBe(true);
    expect(status.checks.some((c: { id: string }) => c.id === 'gate_extra_binary')).toBe(true);
    expect(status.checks.some((c: { id: string }) => c.id === 'go_toolchain')).toBe(true);

    const roles = new Set(status.ports.map((p: { role: string }) => p.role));
    expect(roles.has('web_panel')).toBe(true);
    expect(roles.has('gate_api')).toBe(true);
    expect(roles.has('mc_proxy')).toBe(true);
    expect(roles.has('target_server')).toBe(true);

    // Protected APIs return 428 SETUP_REQUIRED before setup completes
    const blockedStatus = await ctx.app.inject({ method: 'GET', url: '/api/v1/status' });
    expect(blockedStatus.statusCode).toBe(428);
    expect(blockedStatus.json().error.code).toBe(ERROR_CODES.SETUP_REQUIRED);

    const blockedLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'password123' },
    });
    expect(blockedLogin.statusCode).toBe(428);
    expect(blockedLogin.json().error.code).toBe(ERROR_CODES.SETUP_REQUIRED);
  }, 15_000);

  it('initializes once, rejects non-loopback API bind without confirm, returns 409 on second init, hashes credentials/tokens, and migrates config.yml', async () => {
    const legacyYaml = `config:
  bind: 0.0.0.0:25565
  servers:
    lobby: 127.0.0.1:25566
  try:
    - lobby
api:
  enabled: false
  bind: localhost:8080
healthService:
  enabled: false
  bind: 0.0.0.0:9090
`;
    await fs.writeFile(path.join(tmpDir, 'config.yml'), legacyYaml, 'utf8');

    ctx = await createApp({
      dataDir: tmpDir,
      webDistDir,
      enableBackgroundTimers: false,
      logger: false,
    });

    // Rejects non-loopback Gate API bind unless explicitly confirmed
    const publicReject = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/setup/initialize',
      payload: {
        adminUsername: 'admin',
        adminPassword: 'strong-password-123',
        gateApiBind: '0.0.0.0:9090',
        installGate: 'none',
      },
    });
    expect(publicReject.statusCode).toBe(400);
    expect(publicReject.json().error.code).toBe(ERROR_CODES.VALIDATION_FAILED);

    // First initialization succeeds
    const initRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/setup/initialize',
      payload: {
        adminUsername: 'admin',
        adminPassword: 'strong-password-123',
        gateApiBind: '127.0.0.1:9090',
        installGate: 'none',
      },
    });
    expect(initRes.statusCode).toBe(200);
    const initData = initRes.json().data;
    expect(typeof initData.token).toBe('string');
    expect(initData.token.length).toBeGreaterThan(20);
    expect(initData.user.username).toBe('admin');
    expect(typeof initData.expiresAt).toBe('string');

    // Second initialization returns 409 SETUP_ALREADY_COMPLETED
    const secondInit = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/setup/initialize',
      payload: {
        adminUsername: 'admin2',
        adminPassword: 'another-password-123',
      },
    });
    expect(secondInit.statusCode).toBe(409);
    expect(secondInit.json().error.code).toBe(ERROR_CODES.SETUP_ALREADY_COMPLETED);

    // Verify auth.json never stores raw password or raw session token
    const rawAuthJson = await fs.readFile(path.join(tmpDir, 'auth.json'), 'utf8');
    expect(rawAuthJson).not.toContain('strong-password-123');
    expect(rawAuthJson).not.toContain(initData.token);

    // Verify config.yml migrated api.enabled=true, api.bind=127.0.0.1:9090, healthService away from 9090
    const gateSettings = await ctx.configStore.getGateSettings();
    expect(gateSettings.api.enabled).toBe(true);
    expect(gateSettings.api.bind).toBe('127.0.0.1:9090');
    expect(gateSettings.healthService.bind).toBe('127.0.0.1:9091');

    // Verify session persists across server restarts
    await ctx.app.close();
    ctx = await createApp({
      dataDir: tmpDir,
      webDistDir,
      enableBackgroundTimers: false,
      logger: false,
    });

    const meAfterRestart = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { Authorization: `Bearer ${initData.token}` },
    });
    expect(meAfterRestart.statusCode).toBe(200);
    expect(meAfterRestart.json().data.user.username).toBe('admin');
  });

  it('enforces Bearer auth (401 without token), login/logout, password change, and per-IP login rate limiting', async () => {
    ctx = await createApp({
      dataDir: tmpDir,
      webDistDir,
      enableBackgroundTimers: false,
      logger: false,
      authOptions: {
        maxLoginAttemptsPerWindow: 3,
        loginRateLimitWindowMs: 60_000,
      },
    });

    const initRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/setup/initialize',
      payload: {
        adminUsername: 'opsadmin',
        adminPassword: 'initial-password-1',
        installGate: 'none',
      },
    });
    expect(initRes.statusCode).toBe(200);
    const token1: string = initRes.json().data.token;

    // 401 without token
    const unauthRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/status' });
    expect(unauthRes.statusCode).toBe(401);
    expect(unauthRes.json().error.code).toBe(ERROR_CODES.UNAUTHORIZED);

    // 401 with bad token
    const badTokenRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/status',
      headers: { Authorization: 'Bearer not-a-real-token' },
    });
    expect(badTokenRes.statusCode).toBe(401);

    // 200 with valid token
    const authRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/status',
      headers: { Authorization: `Bearer ${token1}` },
    });
    expect(authRes.statusCode).toBe(200);

    // Login produces a second valid token
    const loginRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'opsadmin', password: 'initial-password-1' },
    });
    expect(loginRes.statusCode).toBe(200);
    const token2: string = loginRes.json().data.token;
    expect(token2).not.toBe(token1);

    // Wrong current password rejected
    const badPwdChange = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      headers: { Authorization: `Bearer ${token2}` },
      payload: { currentPassword: 'wrong-password', newPassword: 'updated-password-2' },
    });
    expect(badPwdChange.statusCode).toBe(400);

    // Valid password change keeps caller's token2, revokes other token1
    const goodPwdChange = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      headers: { Authorization: `Bearer ${token2}` },
      payload: { currentPassword: 'initial-password-1', newPassword: 'updated-password-2' },
    });
    expect(goodPwdChange.statusCode).toBe(200);

    const token1AfterPwd = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { Authorization: `Bearer ${token1}` },
    });
    expect(token1AfterPwd.statusCode).toBe(401);

    const token2AfterPwd = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { Authorization: `Bearer ${token2}` },
    });
    expect(token2AfterPwd.statusCode).toBe(200);

    // Logout revokes token2
    const logoutRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { Authorization: `Bearer ${token2}` },
    });
    expect(logoutRes.statusCode).toBe(200);

    const token2AfterLogout = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { Authorization: `Bearer ${token2}` },
    });
    expect(token2AfterLogout.statusCode).toBe(401);

    // New password logs in successfully
    const loginNewRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'opsadmin', password: 'updated-password-2' },
    });
    expect(loginNewRes.statusCode).toBe(200);

    // Per-IP rate limiting kicks in after 3 failed attempts
    for (let i = 0; i < 3; i++) {
      const failLogin = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'opsadmin', password: 'initial-password-1' },
      });
      expect(failLogin.statusCode).toBe(401);
    }

    const rateLimited = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'opsadmin', password: 'updated-password-2' },
    });
    expect(rateLimited.statusCode).toBe(429);
    expect(rateLimited.headers['retry-after']).toBeTruthy();
  });

  it('rejects WebSocket connections without a valid ?token= query and accepts valid tokens', async () => {
    ctx = await createApp({
      dataDir: tmpDir,
      webDistDir,
      enableBackgroundTimers: false,
      logger: false,
    });

    const initRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/setup/initialize',
      payload: {
        adminUsername: 'wsadmin',
        adminPassword: 'ws-password-1234',
        installGate: 'none',
      },
    });
    expect(initRes.statusCode).toBe(200);
    const token: string = initRes.json().data.token;

    const httpAddr = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const wsAddr = httpAddr.replace(/^http/, 'ws');

    // Reject WS without token
    await expectWsRejected(`${wsAddr}/api/v1/ws/logs`);
    await expectWsRejected(`${wsAddr}/api/v1/ws/events`);

    // Reject WS with invalid token
    await expectWsRejected(`${wsAddr}/api/v1/ws/logs?token=invalid-token`);

    // Accept WS with valid ?token=
    const ws = new WebSocket(`${wsAddr}/api/v1/ws/logs?token=${encodeURIComponent(token)}`);
    const firstMsg = await new Promise<{ type: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS timeout')), 4000);
      ws.addEventListener(
        'message',
        (ev) => {
          clearTimeout(timer);
          resolve(JSON.parse(String(ev.data)) as { type: string });
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
        { once: true },
      );
    });
    expect(firstMsg.type).toBe('log.snapshot');
    ws.close();
  });

  it('allows non-loopback gateApiBind only with explicit confirmation and rejects missing gate-extra binary', async () => {
    ctx = await createApp({
      dataDir: tmpDir,
      webDistDir,
      enableBackgroundTimers: false,
      logger: false,
    });

    // Missing gate-extra binary (with remote download & source build disabled in unit test)
    // returns 404 BINARY_NOT_FOUND and leaves setup uninitialized even when Go is installed in PATH
    const prevDisableTemp = process.env.GATE_MANAGER_DISABLE_TEMP_TOOLCHAIN;
    const prevDisableSourceBuild = process.env.GATE_MANAGER_DISABLE_SOURCE_BUILD;
    process.env.GATE_MANAGER_DISABLE_TEMP_TOOLCHAIN = '1';
    process.env.GATE_MANAGER_DISABLE_SOURCE_BUILD = '1';
    try {
      const missingExtra = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/setup/initialize',
        payload: {
          adminUsername: 'admin',
          adminPassword: 'strong-password-123',
          installGate: 'gate_extra',
        },
      });
      expect(missingExtra.statusCode).toBe(404);
      expect(missingExtra.json().error.code).toBe(ERROR_CODES.BINARY_NOT_FOUND);
      expect(ctx.authStore.isInitialized()).toBe(false);
    } finally {
      if (prevDisableTemp === undefined) {
        delete process.env.GATE_MANAGER_DISABLE_TEMP_TOOLCHAIN;
      } else {
        process.env.GATE_MANAGER_DISABLE_TEMP_TOOLCHAIN = prevDisableTemp;
      }
      if (prevDisableSourceBuild === undefined) {
        delete process.env.GATE_MANAGER_DISABLE_SOURCE_BUILD;
      } else {
        process.env.GATE_MANAGER_DISABLE_SOURCE_BUILD = prevDisableSourceBuild;
      }
    }

    // Explicit confirmation allows non-loopback gateApiBind
    const confirmedPublic = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/setup/initialize',
      payload: {
        adminUsername: 'admin',
        adminPassword: 'strong-password-123',
        gateApiBind: '0.0.0.0:9095',
        allowPublicApiBind: true,
        runtimeMode: 'external',
        installGate: 'none',
      },
    });
    expect(confirmedPublic.statusCode).toBe(200);
    const settings = await ctx.configStore.getGateSettings();
    expect(settings.api.bind).toBe('0.0.0.0:9095');
    expect(ctx.configStore.getStoredManagerSettings().externalApiBind).toBe('0.0.0.0:9095');
  });
});
