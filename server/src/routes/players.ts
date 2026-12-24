import {
  playerBroadcastSchema,
  playerKickSchema,
  playerMessageSchema,
  playerTransferSchema,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { RuntimeManager } from '../services/runtime-manager.js';
import { ok, parseOrThrow } from '../utils/errors.js';

export async function registerPlayerRoutes(
  app: FastifyInstance,
  runtimeManager: RuntimeManager,
): Promise<void> {
  app.get<{
    Querystring: {
      search?: string;
      server?: string;
      protocol?: string;
      edition?: string;
      sort?: string;
      order?: 'asc' | 'desc';
    };
  }>('/api/v1/players', async (request) => {
    const data = await runtimeManager.getAdapter().getPlayers({
      search: request.query.search,
      server: request.query.server,
      protocol: request.query.protocol,
      edition: request.query.edition,
      sort: request.query.sort,
      order: request.query.order === 'desc' ? 'desc' : 'asc',
    });
    return ok(data);
  });

  app.post<{ Params: { uuid: string } }>(
    '/api/v1/players/:uuid/transfer',
    async (request) => {
      const body = parseOrThrow(playerTransferSchema, request.body ?? {});
      const res = await runtimeManager
        .getAdapter()
        .transferPlayer(request.params.uuid, body.server);
      return ok(res);
    },
  );

  app.post<{ Params: { uuid: string } }>(
    '/api/v1/players/:uuid/kick',
    async (request) => {
      const body = parseOrThrow(playerKickSchema, request.body ?? {});
      const res = await runtimeManager
        .getAdapter()
        .kickPlayer(request.params.uuid, body.reason);
      return ok(res);
    },
  );

  app.post<{ Params: { uuid: string } }>(
    '/api/v1/players/:uuid/message',
    async (request) => {
      const body = parseOrThrow(playerMessageSchema, request.body ?? {});
      const res = await runtimeManager
        .getAdapter()
        .sendMessage(request.params.uuid, body.message, body.type);
      return ok(res);
    },
  );

  app.post('/api/v1/players/broadcast', async (request) => {
    const body = parseOrThrow(playerBroadcastSchema, request.body ?? {});
    const res = await runtimeManager
      .getAdapter()
      .broadcast(body.message, body.type, body.server);
    return ok(res);
  });
}
