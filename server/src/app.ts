import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { ERROR_CODES } from '@gate-manager/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerAuditRoutes } from './routes/audit.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerConfigRoutes } from './routes/config.js';
import { registerInsightsRoutes } from './routes/insights.js';
import { listenersRoutes } from './routes/listeners.js';
import { registerLogRoutes } from './routes/logs.js';
import { registerMotdRoutes } from './routes/motd.js';
import { registerNodeRoutes } from './routes/nodes.js';
import { registerPlayerRoutes } from './routes/players.js';
import { registerRoutingRoutes } from './routes/routing.js';
import { registerRuntimeRoutes } from './routes/runtime.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerSetupRoutes } from './routes/setup.js';
import { registerWebSocketRoutes } from './routes/ws.js';
import { AuditStore } from './services/audit-store.js';
import {
  AuthStore,
  type AuthStoreOptions,
  type VerifiedSession,
} from './services/auth-store.js';
import { ConfigStore } from './services/config-store.js';
import { EventBus } from './services/event-bus.js';
import { LogBuffer } from './services/log-buffer.js';
import { NodeManager } from './services/node-manager.js';
import { RuntimeManager } from './services/runtime-manager.js';
import { fail, fastifyErrorHandler } from './utils/errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    authSession?: VerifiedSession;
    authToken?: string;
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// From server/src or server/dist, project root is two levels up
const DEFAULT_PROJECT_ROOT = path.resolve(__dirname, '..', '..');

export interface CreateAppOptions {
  dataDir?: string;
  webDistDir?: string;
  enableBackgroundTimers?: boolean;
  logger?: boolean;
  webPanelPort?: number;
  webPanelHost?: string;
  authOptions?: AuthStoreOptions;
}

export interface GateManagerApp {
  app: FastifyInstance;
  configStore: ConfigStore;
  authStore: AuthStore;
  auditStore: AuditStore;
  nodeManager: NodeManager;
  logBuffer: LogBuffer;
  eventBus: EventBus;
  runtimeManager: RuntimeManager;
}

export async function createApp(options: CreateAppOptions = {}): Promise<GateManagerApp> {
  const dataDir = options.dataDir ?? path.join(DEFAULT_PROJECT_ROOT, 'data');
  const webDistDir = options.webDistDir ?? path.join(DEFAULT_PROJECT_ROOT, 'web', 'dist');

  const configStore = new ConfigStore(dataDir);
  await configStore.init();

  const authStore = new AuthStore(dataDir, options.authOptions);
  await authStore.init();

  const auditStore = new AuditStore(dataDir);
  await auditStore.init();

  const logBuffer = new LogBuffer(3000);
  logBuffer.enableFilePersistence(path.join(dataDir, 'logs', 'gate-manager.log'));
  const eventBus = new EventBus();
  const runtimeManager = new RuntimeManager(configStore, logBuffer, eventBus, {
    enableBackgroundTimers: options.enableBackgroundTimers ?? true,
    webPanelPort: options.webPanelPort,
    webPanelHost: options.webPanelHost,
  });
  await runtimeManager.init();

  const nodeManager = new NodeManager(dataDir, runtimeManager);
  await nodeManager.init();

  const app = Fastify({
    logger: options.logger ?? false,
  });

  app.setErrorHandler(fastifyErrorHandler);

  await app.register(cors, {
    origin: [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://localhost:3001',
      'http://127.0.0.1:3001',
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
    ],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Token'],
    credentials: true,
  });

  await app.register(multipart, {
    limits: {
      fileSize: 2 * 1024 * 1024,
      files: 1,
    },
  });

  await app.register(websocket);

  // Global setup & Bearer-token authentication guard for /api/* routes
  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'OPTIONS') return;
    if (!request.url.startsWith('/api/')) return;

    const urlObj = new URL(request.url, 'http://localhost');
    const pathname = urlObj.pathname;

    // Public endpoints available both before and after setup
    if (
      (pathname === '/api/v1/health' && request.method === 'GET') ||
      (pathname === '/api/v1/setup/status' && request.method === 'GET')
    ) {
      return;
    }

    // Setup initialization endpoint handles its own pre-init / post-init 409 check
    if (pathname === '/api/v1/setup/initialize' && request.method === 'POST') {
      return;
    }

    // Block all other APIs until initial setup is completed
    if (!authStore.isInitialized()) {
      return reply
        .status(428)
        .send(fail(ERROR_CODES.SETUP_REQUIRED, 'Initial setup has not been completed.'));
    }

    // Public login endpoint (only reachable once setup is complete)
    if (pathname === '/api/v1/auth/login' && request.method === 'POST') {
      return;
    }

    // Extract Bearer token (and ?token= query parameter for WebSocket upgrades)
    const authHeader = request.headers.authorization ?? '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const isWsEndpoint = pathname.startsWith('/api/v1/ws/');
    const queryToken = isWsEndpoint ? (urlObj.searchParams.get('token') ?? '').trim() : '';
    const token = bearer || queryToken;

    const session = token ? authStore.verifyToken(token) : null;
    if (!session) {
      return reply
        .status(401)
        .send(fail(ERROR_CODES.UNAUTHORIZED, 'Missing or invalid authentication token.'));
    }

    request.authSession = session;
    request.authToken = token;
  });

  // Register REST & WebSocket API routes
  await registerSetupRoutes(
    app,
    runtimeManager,
    authStore,
    {
      webPanelPort: options.webPanelPort,
      webPanelHost: options.webPanelHost,
    },
    auditStore,
  );
  await registerAuthRoutes(app, authStore, auditStore);
  await registerRuntimeRoutes(app, runtimeManager, auditStore);
  await registerRoutingRoutes(app, runtimeManager);
  await registerPlayerRoutes(app, runtimeManager);
  await registerMotdRoutes(app, runtimeManager);
  await registerLogRoutes(app, runtimeManager);
  await registerConfigRoutes(app, runtimeManager, auditStore);
  await registerSettingsRoutes(app, runtimeManager, auditStore);
  await listenersRoutes(app, { runtimeManager, auditStore, nodeManager });
  await registerNodeRoutes(app, nodeManager, auditStore);
  await registerInsightsRoutes(app, nodeManager, auditStore);
  await registerAuditRoutes(app, auditStore);
  await registerWebSocketRoutes(app, runtimeManager);

  // Serve built frontend static assets when web/dist exists
  const indexHtmlPath = path.join(webDistDir, 'index.html');
  const hasWebDist = fs.existsSync(indexHtmlPath);

  if (hasWebDist) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });
  }

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply
        .status(404)
        .send(fail(ERROR_CODES.NOT_FOUND, `API route ${request.method} ${request.url} not found.`));
    }

    if (hasWebDist && request.method === 'GET') {
      return reply.sendFile('index.html');
    }

    return reply
      .status(404)
      .send(fail(ERROR_CODES.NOT_FOUND, `Route ${request.method} ${request.url} not found.`));
  });

  app.addHook('onClose', async () => {
    await runtimeManager.shutdown();
  });

  return {
    app,
    configStore,
    authStore,
    auditStore,
    nodeManager,
    logBuffer,
    eventBus,
    runtimeManager,
  };
}
