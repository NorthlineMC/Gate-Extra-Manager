import {
  DEFAULT_GATE_API_BIND,
  ERROR_CODES,
  detectBinaryRequestSchema,
  installBinaryRequestSchema,
  managerSettingsUpdateSchema,
  parseHostPort,
  switchKernelRequestSchema,
  type GateSettingsUpdateRequest,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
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

    const adapter = runtimeManager.getAdapter();
    const { settings, saved } = await configStore.updateGateSettings(
      patch,
      adapter.getRunningConfig(),
    );
    const apply = await adapter.onConfigSaved(saved.parsed, saved.diff, patch.reload);

    return ok({
      ...settings,
      reloaded: apply.reloaded,
      hotReloadable: apply.hotReloadable,
      restartRequired: apply.restartRequired,
    });
  });

  app.get('/api/v1/settings/manager', async () => {
    return ok(runtimeManager.getManagerSettings());
  });

  app.put('/api/v1/settings/manager', async (request) => {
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

    const updated = await getKernelInventory({
      binDir: configStore.binDir,
      dataDir: configStore.dataDir,
      activeBinaryPath: target.path,
    });
    return ok(updated);
  });

  app.post('/api/v1/settings/manager/install-binary', async (request) => {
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

    return ok(installed);
  });
}
