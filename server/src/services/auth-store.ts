import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ERROR_CODES, type AuthUser, type LoginResponse } from '@gate-manager/shared';
import { AppError } from '../utils/errors.js';

export interface StoredAdminUser {
  username: string;
  passwordHash: string;
  passwordSalt: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredSession {
  tokenHash: string;
  username: string;
  createdAt: string;
  expiresAt: string;
}

interface AuthStoreData {
  version: number;
  initialized: boolean;
  initializedAt: string | null;
  admin: StoredAdminUser | null;
  sessions: StoredSession[];
}

export type AuthUserView = AuthUser;

export interface VerifiedSession {
  user: AuthUser;
  expiresAt: string;
  tokenHash: string;
}

export type CreatedSession = LoginResponse;

export interface AuthStoreOptions {
  sessionTtlMs?: number;
  maxLoginAttemptsPerWindow?: number;
  loginRateLimitWindowMs?: number;
}

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DEFAULT_MAX_LOGIN_ATTEMPTS = 10;
const DEFAULT_LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS: crypto.ScryptOptions = {
  N: 16384,
  r: 8,
  p: 1,
};

function scryptAsync(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length) return false;
  try {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

interface RateLimitBucket {
  attempts: number[];
}

export class AuthStore {
  public readonly dataDir: string;
  public readonly authFilePath: string;
  private readonly sessionTtlMs: number;
  private readonly maxLoginAttempts: number;
  private readonly rateLimitWindowMs: number;

  private state: AuthStoreData = {
    version: 1,
    initialized: false,
    initializedAt: null,
    admin: null,
    sessions: [],
  };

  private initializingPromise: Promise<void> | null = null;
  private initInProgress = false;
  private loginFailuresByIp = new Map<string, RateLimitBucket>();

  constructor(dataDir: string, options: AuthStoreOptions = {}) {
    this.dataDir = path.resolve(dataDir);
    this.authFilePath = path.join(this.dataDir, 'auth.json');
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.maxLoginAttempts = options.maxLoginAttemptsPerWindow ?? DEFAULT_MAX_LOGIN_ATTEMPTS;
    this.rateLimitWindowMs = options.loginRateLimitWindowMs ?? DEFAULT_LOGIN_RATE_LIMIT_WINDOW_MS;
  }

  public async init(): Promise<void> {
    if (this.initializingPromise) return this.initializingPromise;
    this.initializingPromise = this.loadFromDisk();
    try {
      await this.initializingPromise;
    } finally {
      this.initializingPromise = null;
    }
  }

  private async loadFromDisk(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      const raw = await fs.readFile(this.authFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AuthStoreData>;
      const admin =
        parsed.admin &&
        typeof parsed.admin.username === 'string' &&
        parsed.admin.username.trim().length > 0 &&
        typeof parsed.admin.passwordHash === 'string' &&
        parsed.admin.passwordHash.length > 0 &&
        typeof parsed.admin.passwordSalt === 'string' &&
        parsed.admin.passwordSalt.length > 0
          ? {
              username: parsed.admin.username,
              passwordHash: parsed.admin.passwordHash,
              passwordSalt: parsed.admin.passwordSalt,
              createdAt:
                typeof parsed.admin.createdAt === 'string'
                  ? parsed.admin.createdAt
                  : new Date().toISOString(),
              updatedAt:
                typeof parsed.admin.updatedAt === 'string'
                  ? parsed.admin.updatedAt
                  : new Date().toISOString(),
            }
          : null;

      const now = Date.now();
      const rawSessions = Array.isArray(parsed.sessions) ? parsed.sessions : [];
      const validSessions: StoredSession[] = rawSessions.filter(
        (s): s is StoredSession =>
          Boolean(
            s &&
              typeof s.tokenHash === 'string' &&
              typeof s.username === 'string' &&
              typeof s.createdAt === 'string' &&
              typeof s.expiresAt === 'string' &&
              Date.parse(s.expiresAt) > now,
          ),
      );

      this.state = {
        version: 1,
        initialized: Boolean(parsed.initialized && admin !== null),
        initializedAt: typeof parsed.initializedAt === 'string' ? parsed.initializedAt : null,
        admin,
        sessions: validSessions,
      };

      if (validSessions.length !== rawSessions.length) {
        await this.persist();
      }
    } catch {
      // Missing or unreadable auth.json -> treat as uninitialized (triggers first-run setup wizard)
      this.state = {
        version: 1,
        initialized: false,
        initializedAt: null,
        admin: null,
        sessions: [],
      };
    }
  }

  private async persist(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    const content = JSON.stringify(this.state, null, 2) + '\n';
    const tmpPath = `${this.authFilePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    try {
      await fs.rename(tmpPath, this.authFilePath);
    } catch {
      await fs.writeFile(this.authFilePath, content, { encoding: 'utf8', mode: 0o600 });
      await fs.unlink(tmpPath).catch(() => undefined);
    }
  }

  public isInitialized(): boolean {
    return Boolean(this.state.initialized && this.state.admin !== null);
  }

  public hasAdmin(): boolean {
    return this.state.admin !== null;
  }

  public getAdminUser(): AuthUserView | null {
    if (!this.state.admin) return null;
    return {
      username: this.state.admin.username,
      createdAt: this.state.admin.createdAt,
      updatedAt: this.state.admin.updatedAt,
    };
  }

  public beginInitialization(): void {
    if (this.isInitialized() || this.initInProgress) {
      throw new AppError(
        409,
        ERROR_CODES.SETUP_ALREADY_COMPLETED,
        'Gate Manager setup has already been completed.',
      );
    }
    this.initInProgress = true;
  }

  public abortInitialization(): void {
    this.initInProgress = false;
  }

  public async completeInitialization(
    username: string,
    password: string,
  ): Promise<CreatedSession> {
    if (this.isInitialized()) {
      this.initInProgress = false;
      throw new AppError(
        409,
        ERROR_CODES.SETUP_ALREADY_COMPLETED,
        'Gate Manager setup has already been completed.',
      );
    }

    try {
      const salt = crypto.randomBytes(16).toString('hex');
      const derived = await scryptAsync(password, salt);
      const nowIso = new Date().toISOString();

      this.state = {
        version: 1,
        initialized: true,
        initializedAt: nowIso,
        admin: {
          username: username.trim(),
          passwordHash: derived.toString('hex'),
          passwordSalt: salt,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        sessions: [],
      };

      const created = await this.createSessionInternal(this.state.admin!.username);
      return created;
    } finally {
      this.initInProgress = false;
    }
  }

  public async verifyPassword(username: string, password: string): Promise<boolean> {
    const admin = this.state.admin;
    if (!admin) return false;
    if (admin.username !== username.trim()) {
      // Perform dummy scrypt to reduce timing side-channel differences
      await scryptAsync(password, admin.passwordSalt);
      return false;
    }
    const derived = await scryptAsync(password, admin.passwordSalt);
    return timingSafeHexEqual(derived.toString('hex'), admin.passwordHash);
  }

  public async verifyAdminPassword(password: string): Promise<boolean> {
    const admin = this.state.admin;
    if (!admin) return false;
    const derived = await scryptAsync(password, admin.passwordSalt);
    return timingSafeHexEqual(derived.toString('hex'), admin.passwordHash);
  }

  private async createSessionInternal(username: string): Promise<CreatedSession> {
    const now = Date.now();
    this.pruneExpiredSessionsInMemory(now);

    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(token);
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + this.sessionTtlMs).toISOString();

    this.state.sessions.push({
      tokenHash,
      username,
      createdAt,
      expiresAt,
    });

    await this.persist();

    const user = this.getAdminUser() ?? {
      username,
      createdAt,
      updatedAt: createdAt,
    };

    return {
      token,
      user,
      expiresAt,
    };
  }

  public async createSession(username: string): Promise<CreatedSession> {
    if (!this.isInitialized() || !this.state.admin) {
      throw new AppError(428, ERROR_CODES.SETUP_REQUIRED, 'Initial setup has not been completed.');
    }
    return this.createSessionInternal(username);
  }

  public verifyToken(rawToken: string): VerifiedSession | null {
    const token = rawToken.trim();
    if (!token || !this.isInitialized() || !this.state.admin) {
      return null;
    }

    const tokenHash = sha256Hex(token);
    const now = Date.now();
    let matched: StoredSession | null = null;
    let foundExpired = false;

    for (const session of this.state.sessions) {
      if (timingSafeHexEqual(session.tokenHash, tokenHash)) {
        if (Date.parse(session.expiresAt) > now) {
          matched = session;
        } else {
          foundExpired = true;
        }
        break;
      }
    }

    if (foundExpired) {
      this.pruneExpiredSessionsInMemory(now);
      void this.persist().catch(() => undefined);
    }

    if (!matched) {
      return null;
    }

    return {
      user: this.getAdminUser()!,
      expiresAt: matched.expiresAt,
      tokenHash: matched.tokenHash,
    };
  }

  public async revokeToken(rawToken: string): Promise<boolean> {
    const token = rawToken.trim();
    if (!token) return false;
    const tokenHash = sha256Hex(token);
    const before = this.state.sessions.length;
    this.state.sessions = this.state.sessions.filter(
      (s) => !timingSafeHexEqual(s.tokenHash, tokenHash),
    );
    const removed = this.state.sessions.length !== before;
    if (removed) {
      await this.persist();
    }
    return removed;
  }

  public async changePassword(
    currentPassword: string,
    newPassword: string,
    keepTokenHash?: string,
  ): Promise<AuthUserView> {
    if (!this.isInitialized() || !this.state.admin) {
      throw new AppError(428, ERROR_CODES.SETUP_REQUIRED, 'Initial setup has not been completed.');
    }

    const valid = await this.verifyAdminPassword(currentPassword);
    if (!valid) {
      throw new AppError(
        400,
        ERROR_CODES.INVALID_REQUEST,
        'Current password is incorrect.',
      );
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const derived = await scryptAsync(newPassword, salt);
    const nowIso = new Date().toISOString();

    this.state.admin = {
      ...this.state.admin,
      passwordHash: derived.toString('hex'),
      passwordSalt: salt,
      updatedAt: nowIso,
    };

    // Revoke all other sessions while keeping the caller's active session intact
    if (keepTokenHash) {
      this.state.sessions = this.state.sessions.filter((s) =>
        timingSafeHexEqual(s.tokenHash, keepTokenHash),
      );
    } else {
      this.state.sessions = [];
    }

    await this.persist();
    return this.getAdminUser()!;
  }

  private pruneExpiredSessionsInMemory(nowMs: number): void {
    this.state.sessions = this.state.sessions.filter((s) => Date.parse(s.expiresAt) > nowMs);
  }

  // -------------------------------------------------------------------------
  // Per-IP Login Rate Limiting
  // -------------------------------------------------------------------------

  public checkLoginRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const bucket = this.loginFailuresByIp.get(ip);
    if (!bucket) {
      return { allowed: true, retryAfterSec: 0 };
    }

    const cutoff = now - this.rateLimitWindowMs;
    bucket.attempts = bucket.attempts.filter((ts) => ts > cutoff);
    if (bucket.attempts.length === 0) {
      this.loginFailuresByIp.delete(ip);
      return { allowed: true, retryAfterSec: 0 };
    }

    if (bucket.attempts.length >= this.maxLoginAttempts) {
      const oldest = bucket.attempts[0]!;
      const retryAfterMs = Math.max(1000, oldest + this.rateLimitWindowMs - now);
      return { allowed: false, retryAfterSec: Math.ceil(retryAfterMs / 1000) };
    }

    return { allowed: true, retryAfterSec: 0 };
  }

  public recordFailedLogin(ip: string): void {
    const now = Date.now();
    const cutoff = now - this.rateLimitWindowMs;
    const bucket = this.loginFailuresByIp.get(ip) ?? { attempts: [] };
    bucket.attempts = bucket.attempts.filter((ts) => ts > cutoff);
    bucket.attempts.push(now);
    this.loginFailuresByIp.set(ip, bucket);
  }

  public clearFailedLogins(ip: string): void {
    this.loginFailuresByIp.delete(ip);
  }
}
