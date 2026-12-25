import {
  DEFAULT_GATE_API_BIND,
  ERROR_CODES,
  detectBinaryRequestSchema,
  gateExtraConfigSchema,
  installBinaryRequestSchema,
  managerSettingsUpdateSchema,
  parseHostPort,
  switchKernelRequestSchema,
  type GateExtraConfig,
  type GateSettingsUpdateRequest,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { AuditStore } from '../services/audit-store.js';
import {
  detectGateBinary,
  getKernelInventory,
  installBothKernels,
  installGateBinary,
  installGateExtraBinary,
} from '../services/binary-manager.js';
import type { RuntimeManager } from '../services/runtime-manager.js';
import { AppError, ok, parseOrThrow } from '../utils/errors.js';

export async function registerSettingsRoutes(
  app: FastifyInstance,
  runtimeManager: RuntimeManager,
  auditStore?: AuditStore,
): Promise<void> {
  const { configStore } = runtimeManager;

  app.get('/api/v1/settings/gate', async () => {
    const settings = await configStore.getGateSettings();
    return ok(settings);
  });

  app.put('/api/v1/settings/gate', async (request) => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new AppError(400, ERROR_CODES.INVALID_REQUEST, 'Expected JSON object for Gate settings.');
    }

    const patch = body as GateSettingsUpdateRequest;
    if (patch.api) {
      const bind = (patch.api.bind || DEFAULT_GATE_API_BIND).trim();
      if (!parseHostPort(bind)) {
        throw new AppError(
          400,
          ERROR_CODES.INVALID_PORT,
          `Invalid Gate Admin API bind address "${bind}". Expected host:port with port 1-65535.`,
        );
      }
      patch.api = {
        ...patch.api,
        bind,
      };
    }

    const actor = request.authSession?.user.username ?? 'admin';
    const adapter = runtimeManager.getAdapter();
    const { settings, saved } = await configStore.updateGateSettings(
      patch,
      adapter.getRunningConfig(),
    );
    const apply = await adapter.onConfigSaved(saved.parsed, saved.diff, patch.reload);

    await auditStore?.record({
      actor,
      category: 'config',
      action: 'config.gate_settings_update',
      nodeId: 'local',
      outcome: 'success',
      detail: `reloaded=${apply.reloaded}, restartRequired=${apply.restartRequired}`,
    });

    return ok({
      ...settings,
      reloaded: apply.reloaded,
      hotReloadable: apply.hotReloadable,
      restartRequired: apply.restartRequired,
    });
  });

  app.get('/api/v1/settings/extra', async () => {
    const extra = await configStore.getExtraConfig();
    return ok(extra);
  });

  app.put('/api/v1/settings/extra', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const rawBody = request.body;
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      throw new AppError(
        400,
        ERROR_CODES.INVALID_REQUEST,
        'Expected JSON object for Gate Extra global settings.',
      );
    }
    const { reload, ...rest } = rawBody as Record<string, unknown>;
    const parsedExtra = parseOrThrow(gateExtraConfigSchema, rest) as Partial<
      Omit<GateExtraConfig, 'listeners'>
    >;

    const adapter = runtimeManager.getAdapter();
    const { extra, saved } = await configStore.updateExtraConfig(
      parsedExtra,
      adapter.getRunningConfig(),
    );
    const apply = await adapter.onConfigSaved(
      saved.parsed,
      saved.diff,
      typeof reload === 'boolean' ? reload : undefined,
    );

    await auditStore?.record({
      actor,
      category: 'config',
      action: 'config.extra_settings_update',
      nodeId: 'local',
      outcome: 'success',
      detail: `Updated extra global sections (reloaded=${apply.reloaded})`,
    });

    return ok({
      ...extra,
      reloaded: apply.reloaded,
      hotReloadable: apply.hotReloadable,
      restartRequired: apply.restartRequired,
    });
  });

  app.get('/api/v1/settings/manager', async () => {
    return ok(runtimeManager.getManagerSettings());
  });

  app.put('/api/v1/settings/manager', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const patch = parseOrThrow(managerSettingsUpdateSchema, request.body ?? {});
    const current = configStore.getStoredManagerSettings();
    const targetMode = patch.runtimeMode ?? current.runtimeMode;
    if (
      targetMode === 'external' &&
      patch.externalApiBind === undefined &&
      !current.externalApiBind.trim()
    ) {
      patch.externalApiBind = DEFAULT_GATE_API_BIND;
    }
    const updated = await runtimeManager.updateManagerSettings(patch);
    await auditStore?.record({
      actor,
      category: 'config',
      action: 'config.manager_settings_update',
      nodeId: 'local',
      outcome: 'success',
    });
    return ok(updated);
  });

  app.post('/api/v1/settings/manager/detect-binary', async (request) => {
    const body = parseOrThrow(detectBinaryRequestSchema, request.body ?? {});
    const stored = configStore.getStoredManagerSettings();
    const customPath =
      (body.binaryPath !== undefined ? body.binaryPath : stored.gateBinaryPath) || undefined;
    const info = await detectGateBinary({
      customPath,
      binDir: configStore.binDir,
      workingDir: stored.workingDir,
    });
    return ok(info);
  });

  app.get('/api/v1/settings/manager/kernels', async () => {
    const stored = configStore.getStoredManagerSettings();
    const inventory = await getKernelInventory({
      binDir: configStore.binDir,
      dataDir: configStore.dataDir,
      activeBinaryPath: stored.gateBinaryPath,
    });
    return ok(inventory);
  });

  app.post('/api/v1/settings/manager/switch-kernel', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const body = parseOrThrow(switchKernelRequestSchema, request.body ?? {});
    const stored = configStore.getStoredManagerSettings();
    const inventory = await getKernelInventory({
      binDir: configStore.binDir,
      dataDir: configStore.dataDir,
      activeBinaryPath: stored.gateBinaryPath,
    });
    const target =
      body.kernel === 'gate_extra' ? inventory.kernels.gateExtra : inventory.kernels.official;
    if (!target.installed || !target.path) {
      throw new AppError(
        404,
        ERROR_CODES.BINARY_NOT_FOUND,
        `Requested kernel "${body.kernel}" is not installed in data/bin yet.`,
      );
    }

    await runtimeManager.updateManagerSettings({
      gateBinaryPath: target.path,
    });
    runtimeManager.logBuffer.emit(
      'INFO',
      'manager',
      `Switched active proxy kernel to ${body.kernel} (${target.path})`,
    );
    await auditStore?.record({
      actor,
      category: 'runtime',
      action: 'runtime.kernel_switch',
      target: body.kernel,
      nodeId: 'local',
      outcome: 'success',
      detail: `Switched active proxy kernel to ${body.kernel}`,
    });

    const updated = await getKernelInventory({
      binDir: configStore.binDir,
      dataDir: configStore.dataDir,
      activeBinaryPath: target.path,
    });
    return ok(updated);
  });

  app.post('/api/v1/settings/manager/install-binary', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const body = parseOrThrow(installBinaryRequestSchema, request.body ?? {});
    const log = (msg: string) => runtimeManager.logBuffer.emit('INFO', 'manager', msg);
    const installed =
      body.kernel === 'both'
        ? await installBothKernels({
            binDir: configStore.binDir,
            dataDir: configStore.dataDir,
            version: body.version,
            forceRebuild: body.forceRebuild,
            buildFromSource: body.buildFromSource,
            targetOs: body.targetOs,
            targetArch: body.targetArch,
            activeKernel: body.activeKernel ?? 'gate_extra',
            onLog: log,
          })
        : body.kernel === 'gate_extra'
          ? await installGateExtraBinary({
              binDir: configStore.binDir,
              dataDir: configStore.dataDir,
              forceRebuild: body.forceRebuild,
              buildFromSource: body.buildFromSource,
              targetOs: body.targetOs,
              targetArch: body.targetArch,
              onLog: log,
            })
          : await installGateBinary({
              version: body.version,
              binDir: configStore.binDir,
              dataDir: configStore.dataDir,
              buildFromSource: body.buildFromSource,
              forceRebuild: body.forceRebuild,
              targetOs: body.targetOs,
              targetArch: body.targetArch,
              onLog: log,
            });

    await runtimeManager.updateManagerSettings({
      gateBinaryPath: installed.path,
    });

    await auditStore?.record({
      actor,
      category: 'runtime',
      action: 'runtime.kernel_install',
      target: body.kernel ?? 'official',
      nodeId: 'local',
      outcome: 'success',
      detail: `Installed ${body.kernel ?? 'official'} (${installed.version})`,
    });

    return ok(installed);
  });
}
