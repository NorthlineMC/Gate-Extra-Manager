import {
  ERROR_CODES,
  classifyConfigDiff,
  createBackupRequestSchema,
  rollbackBackupRequestSchema,
  saveRawConfigRequestSchema,
  validateConfigRequestSchema,
  validateGateConfig,
  type RawConfigResponse,
  type RollbackResponse,
  type SaveRawConfigResponse,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuditStore } from '../services/audit-store.js';
import type { RuntimeManager } from '../services/runtime-manager.js';
import { AppError, ok, parseOrThrow } from '../utils/errors.js';

const configDiffRequestSchema = z.object({
  yaml: z.string(),
  against: z.enum(['running', 'disk']).optional().default('running'),
});

export async function registerConfigRoutes(
  app: FastifyInstance,
  runtimeManager: RuntimeManager,
  auditStore?: AuditStore,
): Promise<void> {
  const { configStore, eventBus } = runtimeManager;

  app.get('/api/v1/config/raw', async () => {
    const raw = await configStore.readRaw();
    const runningConfig = runtimeManager.getAdapter().getRunningConfig();
    const validation = validateGateConfig(raw.yaml, runningConfig);

    const response: RawConfigResponse = {
      path: raw.path,
      yaml: raw.yaml,
      hash: raw.hash,
      modifiedAt: raw.modifiedAt,
      noAutoReload: raw.noAutoReload,
      validation,
    };
    return ok(response);
  });

  app.post('/api/v1/config/validate', async (request) => {
    const body = parseOrThrow(validateConfigRequestSchema, request.body ?? {});
    const adapter = runtimeManager.getAdapter();
    const runningConfig = adapter.getRunningConfig();
    const validation = validateGateConfig(body.yaml, runningConfig);

    if (validation.valid && adapter.validateConfigRemote) {
      const remote = await adapter.validateConfigRemote(body.yaml);
      if (remote) {
        if (!remote.valid && remote.errors.length > 0) {
          validation.valid = false;
          for (const msg of remote.errors) {
            validation.errors.push({
              code: 'GATE_RPC_VALIDATION_ERROR',
              path: '',
              line: 1,
              message: msg,
            });
          }
        }
        const existingWarnMessages = new Set(validation.warnings.map((w) => w.message));
        for (const warnMsg of remote.warnings) {
          if (!existingWarnMessages.has(warnMsg)) {
            validation.warnings.push({
              code: 'GATE_RPC_WARNING',
              path: '',
              line: 1,
              message: warnMsg,
            });
          }
        }
      }
    }

    return ok(validation);
  });

  app.post('/api/v1/config/diff', async (request) => {
    const body = parseOrThrow(configDiffRequestSchema, request.body ?? {});
    const baseline =
      body.against === 'disk'
        ? (await configStore.readRaw()).parsed
        : runtimeManager.getAdapter().getRunningConfig() ?? (await configStore.readRaw()).parsed;
    const diff = classifyConfigDiff(baseline, body.yaml);
    return ok(diff);
  });

  app.put('/api/v1/config/raw', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const body = parseOrThrow(saveRawConfigRequestSchema, request.body ?? {});
    const adapter = runtimeManager.getAdapter();
    const saved = await configStore.saveRaw(body.yaml, {
      expectedHash: body.expectedHash,
      backupNote: body.backupNote ?? 'Saved from YAML editor',
      source: 'auto',
      runningConfig: adapter.getRunningConfig(),
    });

    let apply: Awaited<ReturnType<typeof adapter.onConfigSaved>>;
    try {
      apply = await adapter.onConfigSaved(saved.parsed, saved.diff, body.reload);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (saved.backupId) {
        await configStore
          .rollbackBackup(saved.backupId, adapter.getRunningConfig())
          .catch(() => undefined);
      }
      await auditStore?.record({
        actor,
        category: 'config',
        action: 'config.auto_rollback',
        target: saved.backupId || 'config.yml',
        nodeId: 'local',
        outcome: 'failure',
        detail: `Auto-rolled back config.yml after apply error: ${reason}`,
      });
      throw new AppError(
        502,
        ERROR_CODES.GATE_UNAVAILABLE,
        `Applying config.yml failed and was automatically rolled back to ${saved.backupId || 'previous snapshot'}: ${reason}`,
        { rolledBackTo: saved.backupId || null },
      );
    }

    eventBus.emit('config', 'config.reloaded', {
      hash: saved.hash,
      modifiedAt: saved.modifiedAt,
      source: 'panel',
    });

    await auditStore?.record({
      actor,
      category: 'config',
      action: 'config.save',
      target: saved.backupId || 'config.yml',
      nodeId: 'local',
      outcome: 'success',
      detail: `Saved config.yml (reloaded=${apply.reloaded}, restartRequired=${apply.restartRequired})`,
    });

    const response: SaveRawConfigResponse = {
      hash: saved.hash,
      modifiedAt: saved.modifiedAt,
      backupId: saved.backupId,
      reloaded: apply.reloaded,
      hotReloadable: apply.hotReloadable,
      restartRequired: apply.restartRequired,
      ...(apply.restartReason ? { restartReason: apply.restartReason } : {}),
      validation: saved.validation,
    };
    return ok(response);
  });

  app.get('/api/v1/config/backups', async () => {
    const backups = await configStore.listBackups();
    return ok({ backups });
  });

  app.get<{ Params: { id: string } }>('/api/v1/config/backups/:id', async (request) => {
    const backup = await configStore.getBackup(request.params.id);
    return ok(backup);
  });

  app.post('/api/v1/config/backups', async (request, reply) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const body = parseOrThrow(createBackupRequestSchema, request.body ?? {});
    const created = await configStore.createBackup('manual', body.note);
    await auditStore?.record({
      actor,
      category: 'config',
      action: 'config.backup_create',
      target: created.id,
      nodeId: 'local',
      outcome: 'success',
      detail: body.note || 'Manual snapshot',
    });
    return reply.status(201).send(ok(created));
  });

  app.post<{ Params: { id: string } }>(
    '/api/v1/config/backups/:id/rollback',
    async (request) => {
      const actor = request.authSession?.user.username ?? 'admin';
      const body = parseOrThrow(rollbackBackupRequestSchema, request.body ?? {});
      const adapter = runtimeManager.getAdapter();
      const restored = await configStore.rollbackBackup(
        request.params.id,
        adapter.getRunningConfig(),
      );

      const apply = await adapter.onConfigSaved(
        restored.parsed,
        restored.diff,
        body.reload,
      );

      eventBus.recordActivity(
        'info',
        'config.rollback',
        `Rolled back config.yml to snapshot ${restored.restoredId}`,
      );
      eventBus.emit('config', 'config.reloaded', {
        hash: restored.hash,
        modifiedAt: restored.modifiedAt,
        source: 'panel',
      });

      await auditStore?.record({
        actor,
        category: 'config',
        action: 'config.rollback',
        target: restored.restoredId,
        nodeId: 'local',
        outcome: 'success',
        detail: `Restored snapshot ${restored.restoredId} (safety backup: ${restored.safetyBackupId})`,
      });

      const response: RollbackResponse = {
        restoredId: restored.restoredId,
        safetyBackupId: restored.safetyBackupId,
        hash: restored.hash,
        reloaded: apply.reloaded,
        hotReloadable: apply.hotReloadable,
        restartRequired: apply.restartRequired,
      };
      return ok(response);
    },
  );
}
