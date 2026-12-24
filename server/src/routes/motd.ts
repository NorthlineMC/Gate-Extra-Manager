import { ERROR_CODES, motdUpdateSchema } from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { RuntimeManager } from '../services/runtime-manager.js';
import { AppError, ok, parseOrThrow } from '../utils/errors.js';
import { decodeDataUriToBuffer, processFaviconBuffer } from '../utils/favicon.js';

export async function registerMotdRoutes(
  app: FastifyInstance,
  runtimeManager: RuntimeManager,
): Promise<void> {
  const { configStore } = runtimeManager;

  app.get('/api/v1/motd', async () => {
    const motd = await configStore.getMotdConfig();
    return ok(motd);
  });

  app.put('/api/v1/motd', async (request) => {
    const body = parseOrThrow(motdUpdateSchema, request.body ?? {});
    const adapter = runtimeManager.getAdapter();
    const { motd, saved } = await configStore.updateMotdConfig(
      body,
      adapter.getRunningConfig(),
    );
    const apply = await adapter.onConfigSaved(saved.parsed, saved.diff, body.reload);

    return ok({
      ...motd,
      reloaded: apply.reloaded,
      hotReloadable: apply.hotReloadable,
      restartRequired: apply.restartRequired,
    });
  });

  app.post('/api/v1/motd/favicon', async (request) => {
    const contentType = request.headers['content-type'] ?? '';

    if (contentType.includes('multipart/form-data')) {
      const file = await request.file();
      if (!file) {
        throw new AppError(
          400,
          ERROR_CODES.INVALID_REQUEST,
          'Missing multipart "file" upload field.',
        );
      }
      const buffer = await file.toBuffer();
      const result = processFaviconBuffer(buffer);
      return ok(result);
    }

    const body = request.body as { dataUri?: unknown } | null | undefined;
    if (!body || typeof body.dataUri !== 'string' || !body.dataUri.trim()) {
      throw new AppError(
        400,
        ERROR_CODES.INVALID_REQUEST,
        'Expected multipart/form-data "file" or JSON body with "dataUri".',
      );
    }

    const buffer = decodeDataUriToBuffer(body.dataUri);
    const result = processFaviconBuffer(buffer);
    return ok(result);
  });
}
