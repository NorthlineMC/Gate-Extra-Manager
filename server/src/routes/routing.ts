import {
  createServerSchema,
  pingRequestSchema,
  routingModeUpdateSchema,
  testLiteRouteSchema,
  updateForcedHostsSchema,
  updateLiteRoutesSchema,
  updateServerSchema,
  updateTrySchema,
  testLiteRouteMatch,
  type DeleteServerResponse,
  type RoutingModeUpdateResponse,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { RuntimeManager } from '../services/runtime-manager.js';
import { ok, parseOrThrow } from '../utils/errors.js';

export async function registerRoutingRoutes(
  app: FastifyInstance,
  runtimeManager: RuntimeManager,
): Promise<void> {
  const { configStore } = runtimeManager;

  app.get('/api/v1/routing', async () => {
    const state = await runtimeManager.getAdapter().getRoutingState();
    return ok(state);
  });

  app.put('/api/v1/routing/mode', async (request) => {
    const body = parseOrThrow(routingModeUpdateSchema, request.body ?? {});
    const adapter = runtimeManager.getAdapter();
    const saved = await configStore.setLiteMode(body.liteEnabled, adapter.getRunningConfig());
    const apply = await adapter.onConfigSaved(saved.parsed, saved.diff, body.reload);

    const response: RoutingModeUpdateResponse = {
      proxyMode: body.liteEnabled ? 'lite' : 'proxy',
      liteEnabled: body.liteEnabled,
      warnings: saved.validation.warnings.map((w) => w.message),
      hotReloadable: apply.hotReloadable,
      restartRequired: apply.restartRequired,
    };
    return ok(response);
  });

  app.post('/api/v1/servers', async (request, reply) => {
    const body = parseOrThrow(createServerSchema, request.body ?? {});
    const adapter = runtimeManager.getAdapter();
    const saved = await configStore.addServer(
      body.name,
      body.address,
      body.addToTry ?? false,
      adapter.getRunningConfig(),
    );

    if (body.reload !== false) {
      if (saved.diff.canSyncServersViaRpc) {
        await adapter.onConfigSaved(saved.parsed, saved.diff, true);
      } else {
        await adapter.syncServerAdded(body.name, body.address).catch(() => undefined);
        await adapter.onConfigSaved(saved.parsed, saved.diff, false);
      }
    }

    const state = await adapter.getRoutingState();
    const created = state.servers.find((s) => s.name === body.name);
    return reply.status(201).send(
      ok(
        created ?? {
          name: body.name,
          address: body.address,
          tryIndex: state.try.indexOf(body.name),
          health: {
            status: 'unknown',
            latencyMs: null,
            checkedAt: new Date().toISOString(),
          },
        },
      ),
    );
  });

  app.put<{ Params: { name: string } }>('/api/v1/servers/:name', async (request) => {
    const body = parseOrThrow(updateServerSchema, request.body ?? {});
    const adapter = runtimeManager.getAdapter();
    const oldName = request.params.name;
    const { finalName, saved } = await configStore.updateServer(
      oldName,
      body.newName,
      body.address,
      adapter.getRunningConfig(),
    );

    if (body.reload !== false) {
      if (saved.diff.canSyncServersViaRpc) {
        await adapter.onConfigSaved(saved.parsed, saved.diff, true);
      } else {
        await adapter.syncServerRemoved(oldName).catch(() => undefined);
        await adapter.syncServerAdded(finalName, body.address).catch(() => undefined);
        await adapter.onConfigSaved(saved.parsed, saved.diff, false);
      }
    }

    const state = await adapter.getRoutingState();
    const updated = state.servers.find((s) => s.name === finalName);
    return ok(
      updated ?? {
        name: finalName,
        address: body.address,
        tryIndex: state.try.indexOf(finalName),
        health: {
          status: 'unknown',
          latencyMs: null,
          checkedAt: new Date().toISOString(),
        },
      },
    );
  });

  app.delete<{
    Params: { name: string };
    Querystring: { cleanupRefs?: string; reload?: string };
  }>('/api/v1/servers/:name', async (request) => {
    const name = request.params.name;
    const cleanupRefs = request.query.cleanupRefs !== 'false';
    const reload = request.query.reload !== 'false';
    const adapter = runtimeManager.getAdapter();

    const result = await configStore.deleteServer(
      name,
      cleanupRefs,
      adapter.getRunningConfig(),
    );

    if (reload) {
      if (result.saved.diff.canSyncServersViaRpc) {
        await adapter.onConfigSaved(result.saved.parsed, result.saved.diff, true);
      } else {
        await adapter.syncServerRemoved(name).catch(() => undefined);
        await adapter.onConfigSaved(result.saved.parsed, result.saved.diff, false);
      }
    }

    const response: DeleteServerResponse = {
      deleted: result.deleted,
      removedFromTry: result.removedFromTry,
      updatedForcedHosts: result.updatedForcedHosts,
    };
    return ok(response);
  });

  app.put('/api/v1/routing/try', async (request) => {
    const body = parseOrThrow(updateTrySchema, request.body ?? {});
    const adapter = runtimeManager.getAdapter();
    const saved = await configStore.updateTryOrder(
      body.try,
      body.failoverOnUnexpectedServerDisconnect,
      adapter.getRunningConfig(),
    );
    const apply = await adapter.onConfigSaved(saved.parsed, saved.diff, body.reload);

    return ok({
      try: saved.parsed.config?.try ?? [],
      failoverOnUnexpectedServerDisconnect:
        saved.parsed.config?.failoverOnUnexpectedServerDisconnect ?? true,
      reloaded: apply.reloaded,
      hotReloadable: apply.hotReloadable,
      restartRequired: apply.restartRequired,
    });
  });

  app.put('/api/v1/routing/forced-hosts', async (request) => {
    const body = parseOrThrow(updateForcedHostsSchema, request.body ?? {});
    const adapter = runtimeManager.getAdapter();
    const saved = await configStore.updateForcedHosts(
      body.forcedHosts,
      adapter.getRunningConfig(),
    );
    const apply = await adapter.onConfigSaved(saved.parsed, saved.diff, body.reload);

    return ok({
      forcedHosts: saved.parsed.config?.forcedHosts ?? {},
      reloaded: apply.reloaded,
      hotReloadable: apply.hotReloadable,
      restartRequired: apply.restartRequired,
    });
  });

  app.put('/api/v1/lite/routes', async (request) => {
    const body = parseOrThrow(updateLiteRoutesSchema, request.body ?? {});
    const adapter = runtimeManager.getAdapter();
    const normalizedRoutes = body.routes.map((r) => ({
      ...r,
      fallback: r.fallback
        ? {
            ...r.fallback,
            motd: r.fallback.motd ?? '',
          }
        : null,
    }));
    const saved = await configStore.updateLiteRoutes(
      normalizedRoutes,
      adapter.getRunningConfig(),
    );
    const apply = await adapter.onConfigSaved(saved.parsed, saved.diff, body.reload);
    const state = await adapter.getRoutingState();

    return ok({
      routes: state.lite.routes,
      warnings: saved.validation.warnings.map((w) => w.message),
      reloaded: apply.reloaded,
      hotReloadable: apply.hotReloadable,
      restartRequired: apply.restartRequired,
    });
  });

  app.post('/api/v1/lite/routes/test', async (request) => {
    const body = parseOrThrow(testLiteRouteSchema, request.body ?? {});
    const raw = await configStore.readRaw();
    const routes = configStore.extractLiteRoutes(raw.parsed);
    const result = testLiteRouteMatch(routes, body.host);
    return ok(result);
  });

  app.post('/api/v1/ping', async (request) => {
    const body = parseOrThrow(pingRequestSchema, request.body ?? {});
    const result = await runtimeManager.getAdapter().ping(body);
    return ok(result);
  });
}
