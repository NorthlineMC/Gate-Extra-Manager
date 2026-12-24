import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_GATE_API_BIND, type AuthUser } from '@gate-manager/shared';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { createApp, type CreateAppOptions, type GateManagerApp } from '../app.js';

export const DEFAULT_TEST_ADMIN_USERNAME = 'admin';
export const DEFAULT_TEST_ADMIN_PASSWORD = 'test-password-1234';

export interface CreateInitializedAppOptions {
  dataDir?: string;
  tmpPrefix?: string;
  beforeCreateApp?: (dataDir: string) => Promise<void>;
  appOptions?: Omit<CreateAppOptions, 'dataDir'>;
  setup?: {
    adminUsername?: string;
    adminPassword?: string;
    gateApiBind?: string;
    runtimeMode?: 'managed' | 'external';
    gateBinaryPath?: string;
    externalApiBind?: string;
    installGate?: 'none' | 'official' | 'gate_extra';
  };
}

export interface InitializedTestApp extends GateManagerApp {
  dataDir: string;
  token: string;
  user: AuthUser;
  expiresAt: string;
  authHeader: { Authorization: string };
  injectAuth: (options: InjectOptions | string) => Promise<LightMyRequestResponse>;
  cleanup: () => Promise<void>;
}

export async function createInitializedApp(
  options: CreateInitializedAppOptions = {},
): Promise<InitializedTestApp> {
  const ownsTempDir = !options.dataDir;
  const dataDir =
    options.dataDir ??
    (await fs.mkdtemp(path.join(os.tmpdir(), options.tmpPrefix ?? 'gate-manager-test-')));

  if (options.beforeCreateApp) {
    await options.beforeCreateApp(dataDir);
  }

  const ctx = await createApp({
    dataDir,
    enableBackgroundTimers: false,
    logger: false,
    ...options.appOptions,
  });

  const setupPayload = {
    adminUsername: options.setup?.adminUsername ?? DEFAULT_TEST_ADMIN_USERNAME,
    adminPassword: options.setup?.adminPassword ?? DEFAULT_TEST_ADMIN_PASSWORD,
    gateApiBind: options.setup?.gateApiBind ?? DEFAULT_GATE_API_BIND,
    runtimeMode: options.setup?.runtimeMode,
    gateBinaryPath: options.setup?.gateBinaryPath,
    externalApiBind: options.setup?.externalApiBind,
    installGate: options.setup?.installGate ?? 'none',
  };

  const initRes = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/setup/initialize',
    payload: setupPayload,
  });

  if (initRes.statusCode !== 200) {
    await ctx.app.close();
    if (ownsTempDir) {
      await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    }
    throw new Error(
      `createInitializedApp: setup/initialize failed (${initRes.statusCode}): ${initRes.body}`,
    );
  }

  const body = initRes.json() as {
    ok: boolean;
    data: { token: string; user: AuthUserView; expiresAt: string };
  };
  const { token, user, expiresAt } = body.data;
  const authHeader = { Authorization: `Bearer ${token}` };

  const injectAuth = (opts: InjectOptions | string): Promise<LightMyRequestResponse> => {
    if (typeof opts === 'string') {
      return ctx.app.inject({
        method: 'GET',
        url: opts,
        headers: authHeader,
      });
    }
    return ctx.app.inject({
      ...opts,
      headers: {
        ...authHeader,
        ...(opts.headers ?? {}),
      },
    });
  };

  const cleanup = async (): Promise<void> => {
    await ctx.app.close();
    if (ownsTempDir) {
      await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  return {
    ...ctx,
    dataDir,
    token,
    user,
    expiresAt,
    authHeader,
    injectAuth,
    cleanup,
  };
}
