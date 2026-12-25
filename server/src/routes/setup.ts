import crypto from 'node:crypto';
import {
  DEFAULT_GATE_API_BIND,
  DEFAULT_HEALTH_SERVICE_BIND,
  ERROR_CODES,
  isLoopbackHost,
  parseHostPort,
  setupInitializeRequestSchema,
  type SetupInitializeResponse,
  type SetupStatus,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { AuditStore } from '../services/audit-store.js';
import type { AuthStore } from '../services/auth-store.js';
import {
  detectGateBinary,
  installBothKernels,
  installGateBinary,
  installGateExtraBinary,
} from '../services/binary-manager.js';
import { collectEnvironmentReport } from '../services/environment.js';
import type { RuntimeManager } from '../services/runtime-manager.js';
import { AppError, ok, parseOrThrow } from '../utils/errors.js';

export interface SetupRouteOptions {
  webPanelPort?: number;
  webPanelHost?: string;
}

export async function registerSetupRoutes(
  app: FastifyInstance,
  runtimeManager: RuntimeManager,
  authStore: AuthStore,
  options: SetupRouteOptions = {},
  auditStore?: AuditStore,
): Promise<void> {
  const { configStore, logBuffer, eventBus } = runtimeManager;

  app.get('/api/v1/setup/status', async () => {
    const serverAddr = app.server.address();
    const isListening = Boolean(
      serverAddr && typeof serverAddr !== 'string' && serverAddr.port > 0,
    );
    const activePort =
      options.webPanelPort ??
      (serverAddr && typeof serverAddr !== 'string' && serverAddr.port > 0
        ? serverAddr.port
        : undefined);

    const env = await collectEnvironmentReport({
      configStore,
      initialized: authStore.isInitialized(),
      webPanelPort: activePort,
      webPanelHost: options.webPanelHost,
      isWebPanelListening: isListening,
    });

    const payload: SetupStatus = {
      initialized: authStore.isInitialized(),
      hasAdmin: authStore.hasAdmin(),
      gateBinaryFound: env.gateBinaryFound,
      gateBinaryPath: env.gateBinaryPath,
      gateBinaryVersion: env.gateBinaryVersion,
      gateExtraAvailable: env.gateExtraAvailable,
      gateApiBind: env.gateApiBind,
      webPanelPort: env.webPanelPort,
      dataDir: env.dataDir,
      checks: env.checks,
      ports: env.ports,
    };

    return ok(payload);
  });

  app.post('/api/v1/setup/initialize', async (request) => {
    if (authStore.isInitialized()) {
      throw new AppError(
        409,
        ERROR_CODES.SETUP_ALREADY_COMPLETED,
        'Gate Manager setup has already been completed.',
      );
    }

    const requiredSetupToken = process.env.GATE_MANAGER_SETUP_TOKEN?.trim();
    if (requiredSetupToken) {
      const providedHeader = request.headers['x-setup-token'];
      const provided = Array.isArray(providedHeader)
        ? providedHeader[0]?.trim() ?? ''
        : (providedHeader ?? '').trim();
      const expectedBuf = Buffer.from(requiredSetupToken, 'utf8');
      const providedBuf = Buffer.from(provided, 'utf8');
      if (
        expectedBuf.length !== providedBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, providedBuf)
      ) {
        throw new AppError(
          401,
          ERROR_CODES.UNAUTHORIZED,
          'Valid X-Setup-Token header is required because GATE_MANAGER_SETUP_TOKEN is configured.',
        );
      }
    }

    const body = parseOrThrow(setupInitializeRequestSchema, request.body ?? {});
    const gateApiBind = (body.gateApiBind || DEFAULT_GATE_API_BIND).trim();
    const parsedApiBind = parseHostPort(gateApiBind);
    if (!parsedApiBind) {
      throw new AppError(
        400,
        ERROR_CODES.INVALID_PORT,
        `Invalid Gate Admin API bind address "${gateApiBind}". Expected host:port with port 1-65535.`,
      );
    }

    if (!isLoopbackHost(parsedApiBind.host) && !body.allowPublicApiBind) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        `Gate Admin API bind "${gateApiBind}" is non-loopback and would expose unauthenticated management APIs. Use ${DEFAULT_GATE_API_BIND} or set allowPublicApiBind: true to confirm.`,
      );
    }

    authStore.beginInitialization();
    try {
      let resolvedBinaryPath: string | undefined;
      let resolvedBinaryVersion: string | null = null;
      let gateInstalled = false;
      const installMode = body.installGate ?? 'none';

      if (installMode === 'both') {
        const installed = await installBothKernels({
          binDir: configStore.binDir,
          dataDir: configStore.dataDir,
          version: 'latest',
          activeKernel: body.activeKernel ?? 'gate_extra',
          onLog: (msg) => logBuffer.emit('INFO', 'manager', msg),
        });
        resolvedBinaryPath = installed.path;
        resolvedBinaryVersion = installed.version;
        gateInstalled = true;
      } else if (installMode === 'official') {
        const installed = await installGateBinary({
          version: 'latest',
          binDir: configStore.binDir,
          dataDir: configStore.dataDir,
        });
        resolvedBinaryPath = installed.path;
        resolvedBinaryVersion = installed.version;
        gateInstalled = true;
      } else if (installMode === 'gate_extra') {
        const installed = await installGateExtraBinary({
          binDir: configStore.binDir,
          dataDir: configStore.dataDir,
          onLog: (msg) => logBuffer.emit('INFO', 'manager', msg),
        });
        resolvedBinaryPath = installed.path;
        resolvedBinaryVersion = installed.version;
        gateInstalled = true;
      } else if (body.gateBinaryPath !== undefined && body.gateBinaryPath.trim() !== '') {
        resolvedBinaryPath = body.gateBinaryPath.trim();
        const detected = await detectGateBinary({
          customPath: resolvedBinaryPath,
          binDir: configStore.binDir,
        });
        resolvedBinaryVersion = detected.version;
      }

      // Configure config.yml api.bind & ensure healthService does not collide with Gate API port
      const currentGateSettings = await configStore.getGateSettings();
      const parsedHealth = parseHostPort(currentGateSettings.healthService.bind);
      let nextHealthBind = currentGateSettings.healthService.bind;
      if (!parsedHealth || parsedHealth.port === parsedApiBind.port) {
        nextHealthBind =
          parsedApiBind.port === 9091 ? '127.0.0.1:9092' : DEFAULT_HEALTH_SERVICE_BIND;
      }

      await configStore.updateGateSettings(
        {
          api: {
            enabled: true,
            bind: gateApiBind,
          },
          healthService: {
            enabled: currentGateSettings.healthService.enabled,
            bind: nextHealthBind,
          },
        },
        null,
      );

      // Update manager runtime settings
      const nextRuntimeMode =
        body.runtimeMode ?? configStore.getStoredManagerSettings().runtimeMode;
      const managerPatch: {
        runtimeMode: 'managed' | 'external';
        externalApiBind?: string;
        gateBinaryPath?: string;
      } = {
        runtimeMode: nextRuntimeMode,
      };

      if (body.externalApiBind !== undefined) {
        managerPatch.externalApiBind = body.externalApiBind.trim();
      } else if (nextRuntimeMode === 'external') {
        managerPatch.externalApiBind = gateApiBind;
      }

      if (resolvedBinaryPath !== undefined) {
        managerPatch.gateBinaryPath = resolvedBinaryPath;
      }

      await runtimeManager.updateManagerSettings(managerPatch);

      // Persist admin account and issue initial login session token
      const session = await authStore.completeInitialization(
        body.adminUsername,
        body.adminPassword,
      );

      logBuffer.emit('INFO', 'manager', `Initial setup completed by admin "${session.user.username}"`, {
        gateApiBind,
        runtimeMode: nextRuntimeMode,
      });
      eventBus.recordActivity(
        'info',
        'setup.initialized',
        `Gate Manager initialized (admin: ${session.user.username}, API bind: ${gateApiBind})`,
      );
      await auditStore?.record({
        actor: session.user.username,
        category: 'auth',
        action: 'setup.initialize',
        outcome: 'success',
        detail: `Initialized Gate Manager (mode=${nextRuntimeMode}, apiBind=${gateApiBind})`,
      });

      const response: SetupInitializeResponse = {
        ...session,
        initialized: true,
        gateInstalled,
        gateBinaryPath:
          resolvedBinaryPath ?? (configStore.getStoredManagerSettings().gateBinaryPath || null),
        gateBinaryVersion: resolvedBinaryVersion,
      };

      return ok(response);
    } catch (err) {
      authStore.abortInitialization();
      throw err;
    }
  });
}
