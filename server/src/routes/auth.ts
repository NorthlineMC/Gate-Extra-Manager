import {
  ERROR_CODES,
  changePasswordRequestSchema,
  loginRequestSchema,
  type AuthSession,
  type LoginResponse,
} from '@gate-manager/shared';
import type { FastifyInstance } from 'fastify';
import type { AuditStore } from '../services/audit-store.js';
import type { AuthStore } from '../services/auth-store.js';
import { AppError, ok, parseOrThrow } from '../utils/errors.js';

export async function registerAuthRoutes(
  app: FastifyInstance,
  authStore: AuthStore,
  auditStore?: AuditStore,
): Promise<void> {
  app.post('/api/v1/auth/login', async (request, reply) => {
    if (!authStore.isInitialized()) {
      throw new AppError(428, ERROR_CODES.SETUP_REQUIRED, 'Initial setup has not been completed.');
    }

    const clientIp = request.ip || 'unknown';
    const limit = authStore.checkLoginRateLimit(clientIp);
    if (!limit.allowed) {
      reply.header('Retry-After', String(limit.retryAfterSec));
      throw new AppError(
        429,
        'RATE_LIMITED',
        `Too many failed login attempts. Try again in ${limit.retryAfterSec} seconds.`,
        { retryAfterSec: limit.retryAfterSec },
      );
    }

    const body = parseOrThrow(loginRequestSchema, request.body ?? {});
    const valid = await authStore.verifyPassword(body.username, body.password);
    if (!valid) {
      authStore.recordFailedLogin(clientIp);
      await auditStore?.record({
        actor: body.username || 'unknown',
        category: 'auth',
        action: 'auth.login',
        outcome: 'failure',
        detail: `Invalid credentials from ${clientIp}`,
      });
      throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Invalid username or password.');
    }

    authStore.clearFailedLogins(clientIp);
    const session: LoginResponse = await authStore.createSession(body.username);
    await auditStore?.record({
      actor: session.user.username,
      category: 'auth',
      action: 'auth.login',
      outcome: 'success',
      detail: `Logged in from ${clientIp}`,
    });
    return ok(session);
  });

  app.post('/api/v1/auth/logout', async (request) => {
    const actor = request.authSession?.user.username ?? 'admin';
    const token = request.authToken ?? '';
    if (token) {
      await authStore.revokeToken(token);
    }
    await auditStore?.record({
      actor,
      category: 'auth',
      action: 'auth.logout',
      outcome: 'success',
    });
    return ok({ loggedOut: true });
  });

  app.get('/api/v1/auth/me', async (request) => {
    const session = request.authSession;
    if (!session) {
      throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Authentication required.');
    }
    const payload: AuthSession = {
      user: session.user,
      expiresAt: session.expiresAt,
    };
    return ok(payload);
  });

  app.post('/api/v1/auth/password', async (request) => {
    const session = request.authSession;
    if (!session) {
      throw new AppError(401, ERROR_CODES.UNAUTHORIZED, 'Authentication required.');
    }
    const body = parseOrThrow(changePasswordRequestSchema, request.body ?? {});
    const updatedUser = await authStore.changePassword(
      body.currentPassword,
      body.newPassword,
      session.tokenHash,
    );
    await auditStore?.record({
      actor: session.user.username,
      category: 'auth',
      action: 'auth.password_change',
      outcome: 'success',
    });
    return ok({
      user: updatedUser,
      updated: true,
    });
  });
}
