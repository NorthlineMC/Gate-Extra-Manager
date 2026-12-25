import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_GATE_API_BIND,
  DEFAULT_GATE_BIND,
  DEFAULT_GATE_CONFIG_YAML,
  DEFAULT_HEALTH_SERVICE_BIND,
  DEFAULT_TRUSTED_PROXIES,
  ERROR_CODES,
  SECRET_UNCHANGED_SENTINEL,
  classifyConfigDiff,
  validateGateConfig,
  type BackupSource,
  type ConfigBackup,
  type ConfigBackupDetail,
  type ConfigDiffResult,
  type GateConfig,
  type GateExtraConfig,
  type GateSettings,
  type GateSettingsUpdateRequest,
  type LiteRoute,
  type LiteRouteInput,
  type LiteStrategy,
  type ManagerSettings,
  type ManagerSettingsUpdateRequest,
  type MotdConfig,
  type MotdUpdateRequest,
  type RuntimeMode,
  type ValidationResult,
} from '@gate-manager/shared';
import { parseDocument, type Document, type ParsedNode } from 'yaml';
import { atomicWriteFile as writeFileAtomic } from '../utils/atomic-file.js';
import { AppError } from '../utils/errors.js';

export interface StoredManagerSettings {
  runtimeMode: RuntimeMode;
  externalApiBind: string;
  gateBinaryPath: string;
  configPath: string;
  workingDir: string;
  extraArgs: string[];
  autoStart: boolean;
  autoRestart: boolean;
  restartDelayMs: number;
  slpProbeIntervalSec: number;
  maxBackups: number;
  panelApiTokenEnabled: boolean;
}

export interface RawConfigData {
  path: string;
  yaml: string;
  hash: string;
  modifiedAt: string;
  noAutoReload: boolean;
  parsed: GateConfig;
}

export interface SaveConfigResult {
  hash: string;
  modifiedAt: string;
  backupId: string;
  validation: ValidationResult;
  diff: ConfigDiffResult;
  parsed: GateConfig;
  yaml: string;
}

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '_',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
    '_',
    pad(date.getUTCMilliseconds(), 3),
  ].join('');
}

function normalizeStringArray(val: unknown): string[] {
  if (typeof val === 'string') return [val];
  if (Array.isArray(val)) return val.filter((v): v is string => typeof v === 'string');
  return [];
}

function toForwardSlash(p: string): string {
  return p.replace(/\\/g, '/');
}

const RECOMMENDED_GATE_API_BIND = '127.0.0.1:9090';
const RECOMMENDED_HEALTH_SERVICE_BIND = '127.0.0.1:9091';
const LEGACY_GATE_API_BINDS = new Set(['localhost:8080', ':8080']);

function extractPortNumber(bind: unknown): number | null {
  if (typeof bind !== 'string') return null;
  const trimmed = bind.trim();
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon === -1) return null;
  const port = Number(trimmed.slice(lastColon + 1));
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export class ConfigStore {
  public readonly dataDir: string;
  public readonly backupsDir: string;
  public readonly binDir: string;
  private readonly backupsIndexPath: string;
  private readonly managerSettingsPath: string;
  private managerSettings: StoredManagerSettings;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.backupsDir = path.join(this.dataDir, 'backups');
    this.binDir = path.join(this.dataDir, 'bin');
    this.backupsIndexPath = path.join(this.backupsDir, 'index.json');
    this.managerSettingsPath = path.join(this.dataDir, 'manager-settings.json');
    this.managerSettings = this.defaultManagerSettings();
  }

  private defaultManagerSettings(): StoredManagerSettings {
    return {
      runtimeMode: 'managed',
      externalApiBind: '',
      gateBinaryPath: '',
      configPath: path.join(this.dataDir, 'config.yml'),
      workingDir: this.dataDir,
      extraArgs: [],
      autoStart: false,
      autoRestart: true,
      restartDelayMs: 3000,
      slpProbeIntervalSec: 15,
      maxBackups: 30,
      panelApiTokenEnabled: false,
    };
  }

  public async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.mkdir(this.backupsDir, { recursive: true });
    await fs.mkdir(this.binDir, { recursive: true });

    // Load or bootstrap manager-settings.json (migrating any legacy runtimeMode values)
    let needsPersist = false;
    try {
      const raw = await fs.readFile(this.managerSettingsPath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const rawMode = parsed.runtimeMode;
      const normalizedMode: RuntimeMode = rawMode === 'external' ? 'external' : 'managed';
      if (rawMode !== 'managed' && rawMode !== 'external') {
        needsPersist = true;
      }
      if (typeof parsed.externalApiBind !== 'string') {
        needsPersist = true;
      }
      this.managerSettings = {
        ...this.defaultManagerSettings(),
        ...(parsed as Partial<StoredManagerSettings>),
        runtimeMode: normalizedMode,
        externalApiBind: typeof parsed.externalApiBind === 'string' ? parsed.externalApiBind.trim() : '',
      };
    } catch {
      this.managerSettings = this.defaultManagerSettings();
      needsPersist = true;
    }

    // Validate stored workingDir exists (e.g. after migrating data/ across Windows/Linux/Docker)
    if (this.managerSettings.workingDir) {
      try {
        const st = await fs.stat(this.managerSettings.workingDir);
        if (!st.isDirectory()) {
          this.managerSettings.workingDir = this.dataDir;
          needsPersist = true;
        }
      } catch {
        this.managerSettings.workingDir = this.dataDir;
        needsPersist = true;
      }
    }

    // Auto-detect local data/bin/gate-extra(.exe) or gate(.exe) if gateBinaryPath is unset
    if (!this.managerSettings.gateBinaryPath) {
      const candidates =
        process.platform === 'win32'
          ? ['gate-extra.exe', 'gate.exe']
          : ['gate-extra', 'gate'];
      for (const exeName of candidates) {
        const defaultBinPath = path.join(this.binDir, exeName);
        try {
          const stat = await fs.stat(defaultBinPath);
          if (stat.isFile()) {
            this.managerSettings.gateBinaryPath = toForwardSlash(defaultBinPath);
            needsPersist = true;
            break;
          }
        } catch {
          // Not installed yet — try next candidate
        }
      }
    }

    if (needsPersist) {
      await this.persistManagerSettings();
    }

    // Ensure config.yml exists
    const cfgPath = this.getConfigPath();
    await fs.mkdir(path.dirname(cfgPath), { recursive: true });
    try {
      await fs.access(cfgPath);
    } catch {
      await this.atomicWriteFile(cfgPath, DEFAULT_GATE_CONFIG_YAML);
    }

    // Migrate legacy Gate API bind (localhost:8080 / :8080 -> 127.0.0.1:9090) and ensure healthService != 9090
    await this.migrateLegacyApiPorts();
  }

  /**
   * Migrates legacy `api.bind` values (`localhost:8080` or `:8080`) to `127.0.0.1:9090`
   * (or an explicit `targetApiBind`) and ensures `healthService.bind` does not collide with port 9090.
   * Preserves comments in `config.yml`.
   */
  public async migrateLegacyApiPorts(options?: {
    targetApiBind?: string;
    enableApi?: boolean;
  }): Promise<boolean> {
    const cfgPath = this.getConfigPath();
    let yamlContent: string;
    try {
      yamlContent = await fs.readFile(cfgPath, 'utf8');
    } catch {
      return false;
    }

    const doc = parseDocument(yamlContent);
    const parsed = (doc.toJS() ?? {}) as GateConfig;
    let changed = false;

    const currentApiBind = typeof parsed.api?.bind === 'string' ? parsed.api.bind.trim() : '';
    const desiredApiBind = options?.targetApiBind?.trim() || RECOMMENDED_GATE_API_BIND;

    if (options?.targetApiBind) {
      if (currentApiBind !== desiredApiBind) {
        doc.setIn(['api', 'bind'], desiredApiBind);
        changed = true;
      }
    } else if (!currentApiBind || LEGACY_GATE_API_BINDS.has(currentApiBind.toLowerCase())) {
      if (currentApiBind !== desiredApiBind) {
        doc.setIn(['api', 'bind'], desiredApiBind);
        changed = true;
      }
    }

    if (options?.enableApi === true && parsed.api?.enabled !== true) {
      doc.setIn(['api', 'enabled'], true);
      changed = true;
    }

    const effectiveApiBind = options?.targetApiBind?.trim()
      || (changed ? desiredApiBind : currentApiBind || RECOMMENDED_GATE_API_BIND);
    const effectiveApiPort = extractPortNumber(effectiveApiBind) ?? 9090;

    const currentHealthBind =
      typeof parsed.healthService?.bind === 'string' ? parsed.healthService.bind.trim() : '';
    const currentHealthPort = extractPortNumber(currentHealthBind);

    if (currentHealthPort === 9090 || (currentHealthPort !== null && currentHealthPort === effectiveApiPort)) {
      const nextHealthBind =
        effectiveApiPort === 9091 ? '127.0.0.1:9092' : RECOMMENDED_HEALTH_SERVICE_BIND;
      if (currentHealthBind !== nextHealthBind) {
        doc.setIn(['healthService', 'bind'], nextHealthBind);
        changed = true;
      }
    }

    if (changed) {
      await this.atomicWriteFile(cfgPath, doc.toString({ lineWidth: 0 }));
    }
    return changed;
  }

  /**
   * Writes Gate Extra's top-level `extra.listeners` array into `config.yml` while preserving comments.
   */
  public async updateExtraListeners(
    listeners: Array<Record<string, unknown>>,
  ): Promise<{ hash: string; modifiedAt: string; yaml: string; parsed: GateConfig }> {
    const current = await this.readRaw();
    const doc = parseDocument(current.yaml);

    if (listeners.length > 0) {
      doc.setIn(['extra', 'listeners'], listeners);
    } else {
      doc.deleteIn(['extra', 'listeners']);
      const extraVal = doc.get('extra', true);
      if (extraVal && typeof extraVal === 'object' && 'items' in extraVal && Array.isArray((extraVal as { items?: unknown[] }).items) && (extraVal as { items: unknown[] }).items.length === 0) {
        doc.delete('extra');
      }
    }

    const nextYaml = doc.toString({ lineWidth: 0 });
    const cfgPath = this.getConfigPath();
    await this.atomicWriteFile(cfgPath, nextYaml);
    const stat = await fs.stat(cfgPath);
    const parsedNext = (parseDocument(nextYaml).toJS() ?? {}) as GateConfig;

    return {
      hash: sha256(nextYaml),
      modifiedAt: stat.mtime.toISOString(),
      yaml: nextYaml,
      parsed: parsedNext,
    };
  }

  /**
   * Returns global `extra.*` sections (`outbounds`, `healthCheck`, `maintenance`,
   * `security`, `apiAuth`, `drainTimeout`) with sensitive secrets masked.
   */
  public async getExtraConfig(): Promise<
    Omit<GateExtraConfig, 'listeners'> & {
      apiAuth?: {
        enabled: boolean;
        token: string;
        tokenSet: boolean;
        allowLoopbackWithoutAuth: boolean;
      };
    }
  > {
    const { parsed } = await this.readRaw();
    const extra = parsed.extra ?? {};
    const outbounds = (extra.outbounds ?? []).map((o) => ({
      ...o,
      ...(o.password ? { password: '' } : {}),
    }));

    return {
      outbounds,
      ...(extra.healthCheck ? { healthCheck: extra.healthCheck } : {}),
      ...(extra.maintenance ? { maintenance: extra.maintenance } : {}),
      ...(extra.drainTimeout !== undefined ? { drainTimeout: extra.drainTimeout } : {}),
      ...(extra.security ? { security: extra.security } : {}),
      apiAuth: {
        enabled: Boolean(extra.apiAuth?.enabled),
        token: '',
        tokenSet: Boolean(extra.apiAuth?.token),
        allowLoopbackWithoutAuth: extra.apiAuth?.allowLoopbackWithoutAuth !== false,
      },
    };
  }

  /**
   * Syncs global `extra.{outbounds,healthCheck,maintenance,security,apiAuth,drainTimeout}`
   * into `config.yml` (comment-preserving), respecting `SECRET_UNCHANGED_SENTINEL`.
   */
  public async updateExtraConfig(
    patch: Partial<Omit<GateExtraConfig, 'listeners'>>,
    runningConfig?: GateConfig | null,
  ): Promise<{
    extra: Awaited<ReturnType<ConfigStore['getExtraConfig']>>;
    saved: SaveConfigResult;
  }> {
    const saved = await this.mutateDocument(
      (doc, current) => {
        const curExtra = current.extra ?? {};

        if (patch.outbounds !== undefined) {
          const existingByName = new Map(
            (curExtra.outbounds ?? []).map((o) => [o.name, o]),
          );
          const resolvedOutbounds = patch.outbounds.map((o) => {
            const copy = { ...o };
            if (copy.password === SECRET_UNCHANGED_SENTINEL) {
              const prev = existingByName.get(copy.name);
              if (prev?.password) {
                copy.password = prev.password;
              } else {
                delete copy.password;
              }
            }
            return copy;
          });
          if (resolvedOutbounds.length > 0) {
            doc.setIn(['extra', 'outbounds'], resolvedOutbounds);
          } else {
            doc.deleteIn(['extra', 'outbounds']);
          }
        }

        if (patch.healthCheck !== undefined) {
          doc.setIn(['extra', 'healthCheck'], patch.healthCheck);
        }

        if (patch.maintenance !== undefined) {
          doc.setIn(['extra', 'maintenance'], patch.maintenance);
        }

        if (patch.drainTimeout !== undefined) {
          if (String(patch.drainTimeout).trim() === '') {
            doc.deleteIn(['extra', 'drainTimeout']);
          } else {
            doc.setIn(['extra', 'drainTimeout'], patch.drainTimeout);
          }
        }

        if (patch.security !== undefined) {
          doc.setIn(['extra', 'security'], patch.security);
        }

        if (patch.apiAuth !== undefined) {
          const nextApiAuth = { ...patch.apiAuth };
          if (nextApiAuth.token === SECRET_UNCHANGED_SENTINEL) {
            if (curExtra.apiAuth?.token) {
              nextApiAuth.token = curExtra.apiAuth.token;
            } else {
              delete nextApiAuth.token;
            }
          }
          doc.setIn(['extra', 'apiAuth'], nextApiAuth);
        }
      },
      {
        backupNote: 'Updated Gate Extra global settings',
        runningConfig,
      },
    );

    const extra = await this.getExtraConfig();
    return { extra, saved };
  }

  public getConfigPath(): string {
    return path.resolve(this.managerSettings.configPath || path.join(this.dataDir, 'config.yml'));
  }

  public getDisplayConfigPath(): string {
    return toForwardSlash(this.getConfigPath());
  }

  public getStoredManagerSettings(): StoredManagerSettings {
    return { ...this.managerSettings, extraArgs: [...this.managerSettings.extraArgs] };
  }

  public getManagerSettings(): ManagerSettings {
    return {
      runtimeMode: this.managerSettings.runtimeMode,
      externalApiBind: this.managerSettings.externalApiBind,
      gateBinaryPath: this.managerSettings.gateBinaryPath,
      configPath: toForwardSlash(this.getConfigPath()),
      workingDir: toForwardSlash(path.resolve(this.managerSettings.workingDir || this.dataDir)),
      extraArgs: [...this.managerSettings.extraArgs],
      autoStart: this.managerSettings.autoStart,
      autoRestart: this.managerSettings.autoRestart,
      restartDelayMs: this.managerSettings.restartDelayMs,
      slpProbeIntervalSec: this.managerSettings.slpProbeIntervalSec,
      maxBackups: this.managerSettings.maxBackups,
      panelApiTokenEnabled: this.managerSettings.panelApiTokenEnabled,
    };
  }

  public async updateManagerSettings(
    patch: ManagerSettingsUpdateRequest,
  ): Promise<StoredManagerSettings> {
    const next: StoredManagerSettings = {
      ...this.managerSettings,
      ...(patch.runtimeMode !== undefined ? { runtimeMode: patch.runtimeMode } : {}),
      ...(patch.externalApiBind !== undefined
        ? { externalApiBind: patch.externalApiBind.trim() }
        : {}),
      ...(patch.gateBinaryPath !== undefined ? { gateBinaryPath: patch.gateBinaryPath.trim() } : {}),
      ...(patch.configPath !== undefined && patch.configPath.trim()
        ? { configPath: path.resolve(patch.configPath.trim()) }
        : {}),
      ...(patch.workingDir !== undefined && patch.workingDir.trim()
        ? { workingDir: path.resolve(patch.workingDir.trim()) }
        : {}),
      ...(patch.extraArgs !== undefined ? { extraArgs: [...patch.extraArgs] } : {}),
      ...(patch.autoStart !== undefined ? { autoStart: patch.autoStart } : {}),
      ...(patch.autoRestart !== undefined ? { autoRestart: patch.autoRestart } : {}),
      ...(patch.restartDelayMs !== undefined ? { restartDelayMs: patch.restartDelayMs } : {}),
      ...(patch.slpProbeIntervalSec !== undefined
        ? { slpProbeIntervalSec: patch.slpProbeIntervalSec }
        : {}),
      ...(patch.maxBackups !== undefined ? { maxBackups: patch.maxBackups } : {}),
      ...(patch.panelApiTokenEnabled !== undefined
        ? { panelApiTokenEnabled: patch.panelApiTokenEnabled }
        : {}),
    };

    this.managerSettings = next;
    await this.persistManagerSettings();

    // Ensure target config file exists if configPath changed
    const cfgPath = this.getConfigPath();
    await fs.mkdir(path.dirname(cfgPath), { recursive: true });
    try {
      await fs.access(cfgPath);
    } catch {
      await this.atomicWriteFile(cfgPath, DEFAULT_GATE_CONFIG_YAML);
    }

    return this.getStoredManagerSettings();
  }

  private async persistManagerSettings(): Promise<void> {
    await this.atomicWriteFile(
      this.managerSettingsPath,
      JSON.stringify(this.managerSettings, null, 2) + '\n',
    );
  }

  private async atomicWriteFile(filePath: string, content: string, mode?: number): Promise<void> {
    await writeFileAtomic(filePath, content, mode !== undefined ? { mode } : undefined);
  }

  public async readRaw(): Promise<RawConfigData> {
    const cfgPath = this.getConfigPath();
    let yamlContent: string;
    let stat;
    try {
      [yamlContent, stat] = await Promise.all([
        fs.readFile(cfgPath, 'utf8'),
        fs.stat(cfgPath),
      ]);
    } catch {
      await this.atomicWriteFile(cfgPath, DEFAULT_GATE_CONFIG_YAML);
      yamlContent = DEFAULT_GATE_CONFIG_YAML;
      stat = await fs.stat(cfgPath);
    }

    const doc = parseDocument(yamlContent);
    const parsedObj = (doc.toJS() ?? {}) as GateConfig;
    const hash = sha256(yamlContent);

    return {
      path: toForwardSlash(cfgPath),
      yaml: yamlContent,
      hash,
      modifiedAt: stat.mtime.toISOString(),
      noAutoReload: parsedObj.noAutoReload === true,
      parsed: parsedObj,
    };
  }

  public async saveRaw(
    yamlStr: string,
    options: {
      expectedHash?: string;
      backupNote?: string;
      source?: BackupSource;
      skipBackup?: boolean;
      runningConfig?: GateConfig | null;
    } = {},
  ): Promise<SaveConfigResult> {
    const current = await this.readRaw();

    if (options.expectedHash && options.expectedHash !== current.hash) {
      throw new AppError(
        409,
        ERROR_CODES.CONFIG_CONFLICT,
        'config.yml was modified externally since you loaded it.',
        {
          expectedHash: options.expectedHash,
          actualHash: current.hash,
        },
      );
    }

    const baselineForDiff = options.runningConfig ?? current.parsed;
    const validation = validateGateConfig(yamlStr, baselineForDiff);
    if (!validation.valid) {
      throw new AppError(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        validation.errors[0]?.message ?? 'Configuration validation failed.',
        {
          errors: validation.errors,
          warnings: validation.warnings,
        },
      );
    }

    const doc = parseDocument(yamlStr);
    const parsedNext = (doc.toJS() ?? {}) as GateConfig;
    const diff = classifyConfigDiff(baselineForDiff, parsedNext);

    let backupId = '';
    if (!options.skipBackup) {
      const backup = await this.createBackupFromContent(
        current.yaml,
        options.source ?? 'auto',
        options.backupNote ?? 'Auto backup before save',
      );
      backupId = backup.id;
    }

    const cfgPath = this.getConfigPath();
    await this.atomicWriteFile(cfgPath, yamlStr);
    const stat = await fs.stat(cfgPath);

    return {
      hash: sha256(yamlStr),
      modifiedAt: stat.mtime.toISOString(),
      backupId,
      validation,
      diff,
      parsed: parsedNext,
      yaml: yamlStr,
    };
  }

  /**
   * Performs comment-preserving AST updates on `config.yml` using `yaml.parseDocument()`.
   */
  public async mutateDocument(
    mutator: (doc: Document.Parsed<ParsedNode>, currentParsed: GateConfig) => void,
    options: {
      backupNote?: string;
      runningConfig?: GateConfig | null;
    } = {},
  ): Promise<SaveConfigResult> {
    const current = await this.readRaw();
    const doc = parseDocument(current.yaml);
    mutator(doc, current.parsed);
    const nextYaml = doc.toString({ lineWidth: 0 });
    return this.saveRaw(nextYaml, {
      expectedHash: current.hash,
      backupNote: options.backupNote ?? 'Updated via Gate Manager UI',
      source: 'auto',
      runningConfig: options.runningConfig,
    });
  }

  // -------------------------------------------------------------------------
  // Backups & Rollback
  // -------------------------------------------------------------------------

  private async readBackupIndex(): Promise<ConfigBackup[]> {
    try {
      const raw = await fs.readFile(this.backupsIndexPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed as ConfigBackup[];
      }
      return [];
    } catch {
      return [];
    }
  }

  private async writeBackupIndex(entries: ConfigBackup[]): Promise<void> {
    await fs.mkdir(this.backupsDir, { recursive: true });
    await this.atomicWriteFile(this.backupsIndexPath, JSON.stringify(entries, null, 2) + '\n');
  }

  private async createBackupFromContent(
    yamlContent: string,
    source: BackupSource,
    note: string,
  ): Promise<ConfigBackup> {
    await fs.mkdir(this.backupsDir, { recursive: true });
    const now = new Date();
    const hash = sha256(yamlContent);
    const shortHash = hash.slice(0, 6);
    const id = `bkp_${formatBackupTimestamp(now)}_${shortHash}`;
    const filePath = path.join(this.backupsDir, `${id}.yml`);
    await this.atomicWriteFile(filePath, yamlContent);

    const backup: ConfigBackup = {
      id,
      createdAt: now.toISOString(),
      hash,
      sizeBytes: Buffer.byteLength(yamlContent, 'utf8'),
      source,
      note,
    };

    const index = await this.readBackupIndex();
    index.unshift(backup);

    // Prune older backups exceeding maxBackups
    const maxBackups = Math.max(1, this.managerSettings.maxBackups || 30);
    if (index.length > maxBackups) {
      const removed = index.splice(maxBackups);
      for (const old of removed) {
        const oldPath = path.join(this.backupsDir, `${old.id}.yml`);
        await fs.unlink(oldPath).catch(() => undefined);
      }
    }

    await this.writeBackupIndex(index);
    return backup;
  }

  public async createBackup(source: BackupSource = 'manual', note = ''): Promise<ConfigBackup> {
    const current = await this.readRaw();
    return this.createBackupFromContent(current.yaml, source, note);
  }

  public async listBackups(): Promise<ConfigBackup[]> {
    const index = await this.readBackupIndex();
    // Filter out any entries whose file no longer exists
    const existing: ConfigBackup[] = [];
    for (const item of index) {
      const filePath = path.join(this.backupsDir, `${item.id}.yml`);
      try {
        await fs.access(filePath);
        existing.push(item);
      } catch {
        // skip missing file
      }
    }
    return existing;
  }

  public async getBackup(id: string): Promise<ConfigBackupDetail> {
    if (!/^[a-zA-Z0-9._-]+$/.test(id)) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Backup "${id}" not found.`);
    }
    const index = await this.readBackupIndex();
    const meta = index.find((b) => b.id === id);
    const filePath = path.join(this.backupsDir, `${id}.yml`);
    try {
      const yamlContent = await fs.readFile(filePath, 'utf8');
      if (meta) {
        return { ...meta, yaml: yamlContent };
      }
      const stat = await fs.stat(filePath);
      return {
        id,
        createdAt: stat.mtime.toISOString(),
        hash: sha256(yamlContent),
        sizeBytes: Buffer.byteLength(yamlContent, 'utf8'),
        source: 'auto',
        note: '',
        yaml: yamlContent,
      };
    } catch {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Backup "${id}" not found.`);
    }
  }

  public async rollbackBackup(
    id: string,
    runningConfig?: GateConfig | null,
  ): Promise<{
    restoredId: string;
    safetyBackupId: string;
    hash: string;
    modifiedAt: string;
    validation: ValidationResult;
    diff: ConfigDiffResult;
    parsed: GateConfig;
    yaml: string;
  }> {
    const target = await this.getBackup(id);
    const saved = await this.saveRaw(target.yaml, {
      source: 'pre-rollback',
      backupNote: `Safety snapshot before rollback to ${id}`,
      runningConfig,
    });
    return {
      restoredId: id,
      safetyBackupId: saved.backupId,
      hash: saved.hash,
      modifiedAt: saved.modifiedAt,
      validation: saved.validation,
      diff: saved.diff,
      parsed: saved.parsed,
      yaml: saved.yaml,
    };
  }

  // -------------------------------------------------------------------------
  // Structured Getters & Mutators (MOTD, Routing, Gate Settings)
  // -------------------------------------------------------------------------

  public async getMotdConfig(): Promise<MotdConfig> {
    const { parsed } = await this.readRaw();
    const javaCfg = parsed.config ?? {};
    const status = javaCfg.status ?? {};
    return {
      motd: status.motd ?? '§bA Gate Proxy\n§bVisit ➞ §fgithub.com/minekube/gate',
      showMaxPlayers: status.showMaxPlayers ?? 1000,
      versionName: status.versionName ?? '',
      favicon: status.favicon ?? '',
      logPingRequests: status.logPingRequests ?? false,
      liteIgnored: javaCfg.lite?.enabled === true,
    };
  }

  public async updateMotdConfig(
    input: MotdUpdateRequest,
    runningConfig?: GateConfig | null,
  ): Promise<{ motd: MotdConfig; saved: SaveConfigResult }> {
    const saved = await this.mutateDocument(
      (doc) => {
        doc.setIn(['config', 'status', 'motd'], input.motd);
        doc.setIn(['config', 'status', 'showMaxPlayers'], input.showMaxPlayers);
        doc.setIn(['config', 'status', 'versionName'], input.versionName ?? '');
        if (input.favicon && input.favicon.trim()) {
          doc.setIn(['config', 'status', 'favicon'], input.favicon.trim());
        } else {
          doc.deleteIn(['config', 'status', 'favicon']);
        }
        doc.setIn(['config', 'status', 'logPingRequests'], Boolean(input.logPingRequests));
      },
      {
        backupNote: 'Updated MOTD & Server List Ping status',
        runningConfig,
      },
    );

    const motd = await this.getMotdConfig();
    return { motd, saved };
  }

  public extractLiteRoutes(parsed: GateConfig): LiteRoute[] {
    const rawRoutes = parsed.config?.lite?.routes ?? [];
    return rawRoutes.map((r) => ({
      host: normalizeStringArray(r.host),
      backend: normalizeStringArray(r.backend),
      strategy: (r.strategy ?? '') as LiteStrategy | '',
      proxyProtocol: Boolean(r.proxyProtocol),
      tcpShieldRealIP: Boolean(r.tcpShieldRealIP ?? r.realIP),
      modifyVirtualHost: Boolean(r.modifyVirtualHost),
      cachePingTTL:
        r.cachePingTTL !== undefined ? String(r.cachePingTTL) : '10s',
      fallback: r.fallback
        ? {
            motd: r.fallback.motd ?? '',
            ...(r.fallback.version ? { version: r.fallback.version } : {}),
            ...(r.fallback.players !== undefined ? { players: r.fallback.players } : {}),
            ...(r.fallback.favicon ? { favicon: r.fallback.favicon } : {}),
            ...(r.fallback.modInfo !== undefined ? { modInfo: r.fallback.modInfo } : {}),
          }
        : null,
    }));
  }

  public async setLiteMode(
    liteEnabled: boolean,
    runningConfig?: GateConfig | null,
  ): Promise<SaveConfigResult> {
    return this.mutateDocument(
      (doc, current) => {
        doc.setIn(['config', 'lite', 'enabled'], liteEnabled);
        // If enabling Lite mode and no routes exist yet, bootstrap a sensible route from first server
        const existingRoutes = current.config?.lite?.routes ?? [];
        if (liteEnabled && existingRoutes.length === 0) {
          const firstBackend =
            Object.values(current.config?.servers ?? {})[0] ?? '127.0.0.1:25566';
          doc.setIn(['config', 'lite', 'routes'], [
            {
              host: ['*'],
              backend: [firstBackend],
              strategy: 'sequential',
              cachePingTTL: '10s',
              proxyProtocol: false,
              tcpShieldRealIP: false,
              modifyVirtualHost: false,
            },
          ]);
        }
      },
      {
        backupNote: `Switched routing mode to ${liteEnabled ? 'Lite' : 'Classic Proxy'}`,
        runningConfig,
      },
    );
  }

  public async addServer(
    name: string,
    address: string,
    addToTry = false,
    runningConfig?: GateConfig | null,
  ): Promise<SaveConfigResult> {
    const current = await this.readRaw();
    const existingServers = current.parsed.config?.servers ?? {};
    if (Object.prototype.hasOwnProperty.call(existingServers, name)) {
      throw new AppError(409, ERROR_CODES.ALREADY_EXISTS, `Server "${name}" already exists.`);
    }

    return this.mutateDocument(
      (doc, parsed) => {
        doc.setIn(['config', 'servers', name], address);
        if (addToTry) {
          const tryList = [...(parsed.config?.try ?? [])];
          if (!tryList.includes(name)) {
            tryList.push(name);
            doc.setIn(['config', 'try'], tryList);
          }
        }
      },
      {
        backupNote: `Added backend server "${name}" (${address})`,
        runningConfig,
      },
    );
  }

  public async updateServer(
    name: string,
    newName: string | undefined,
    address: string,
    runningConfig?: GateConfig | null,
  ): Promise<{ finalName: string; saved: SaveConfigResult }> {
    const current = await this.readRaw();
    const existingServers = current.parsed.config?.servers ?? {};
    if (!Object.prototype.hasOwnProperty.call(existingServers, name)) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Server "${name}" not found.`);
    }

    const finalName = newName && newName.trim() ? newName.trim() : name;
    if (finalName !== name && Object.prototype.hasOwnProperty.call(existingServers, finalName)) {
      throw new AppError(409, ERROR_CODES.ALREADY_EXISTS, `Server "${finalName}" already exists.`);
    }

    const saved = await this.mutateDocument(
      (doc, parsed) => {
        if (finalName !== name) {
          doc.deleteIn(['config', 'servers', name]);
          doc.setIn(['config', 'servers', finalName], address);

          // Update references in `try`
          if (Array.isArray(parsed.config?.try)) {
            const updatedTry = parsed.config.try.map((s) => (s === name ? finalName : s));
            doc.setIn(['config', 'try'], updatedTry);
          }

          // Update references in `forcedHosts`
          if (isPlainObject(parsed.config?.forcedHosts)) {
            for (const [host, targets] of Object.entries(parsed.config.forcedHosts)) {
              if (Array.isArray(targets) && targets.includes(name)) {
                doc.setIn(
                  ['config', 'forcedHosts', host],
                  targets.map((s) => (s === name ? finalName : s)),
                );
              }
            }
          }
        } else {
          doc.setIn(['config', 'servers', name], address);
        }
      },
      {
        backupNote:
          finalName !== name
            ? `Renamed server "${name}" -> "${finalName}" (${address})`
            : `Updated server "${name}" -> ${address}`,
        runningConfig,
      },
    );

    return { finalName, saved };
  }

  public async deleteServer(
    name: string,
    cleanupRefs = true,
    runningConfig?: GateConfig | null,
  ): Promise<{
    deleted: string;
    removedFromTry: boolean;
    updatedForcedHosts: string[];
    saved: SaveConfigResult;
  }> {
    const current = await this.readRaw();
    const existingServers = current.parsed.config?.servers ?? {};
    if (!Object.prototype.hasOwnProperty.call(existingServers, name)) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, `Server "${name}" not found.`);
    }

    let removedFromTry = false;
    const updatedForcedHosts: string[] = [];

    const saved = await this.mutateDocument(
      (doc, parsed) => {
        doc.deleteIn(['config', 'servers', name]);

        if (cleanupRefs) {
          if (Array.isArray(parsed.config?.try) && parsed.config.try.includes(name)) {
            removedFromTry = true;
            doc.setIn(
              ['config', 'try'],
              parsed.config.try.filter((s) => s !== name),
            );
          }

          if (isPlainObject(parsed.config?.forcedHosts)) {
            for (const [host, targets] of Object.entries(parsed.config.forcedHosts)) {
              if (Array.isArray(targets) && targets.includes(name)) {
                updatedForcedHosts.push(host);
                const remaining = targets.filter((s) => s !== name);
                if (remaining.length > 0) {
                  doc.setIn(['config', 'forcedHosts', host], remaining);
                } else {
                  doc.deleteIn(['config', 'forcedHosts', host]);
                }
              }
            }
          }
        }
      },
      {
        backupNote: `Removed backend server "${name}"`,
        runningConfig,
      },
    );

    return {
      deleted: name,
      removedFromTry,
      updatedForcedHosts,
      saved,
    };
  }

  public async updateTryOrder(
    tryList: string[],
    failoverOnUnexpectedServerDisconnect?: boolean,
    runningConfig?: GateConfig | null,
  ): Promise<SaveConfigResult> {
    return this.mutateDocument(
      (doc) => {
        doc.setIn(['config', 'try'], tryList);
        if (failoverOnUnexpectedServerDisconnect !== undefined) {
          doc.setIn(
            ['config', 'failoverOnUnexpectedServerDisconnect'],
            failoverOnUnexpectedServerDisconnect,
          );
        }
      },
      {
        backupNote: 'Updated Classic fallback order (try)',
        runningConfig,
      },
    );
  }

  public async updateForcedHosts(
    forcedHosts: Record<string, string[]>,
    runningConfig?: GateConfig | null,
  ): Promise<SaveConfigResult> {
    const normalized: Record<string, string[]> = {};
    for (const [host, targets] of Object.entries(forcedHosts)) {
      const key = host.trim().toLowerCase();
      if (key) {
        normalized[key] = targets;
      }
    }

    return this.mutateDocument(
      (doc) => {
        doc.setIn(['config', 'forcedHosts'], normalized);
      },
      {
        backupNote: 'Updated Classic forcedHosts routing map',
        runningConfig,
      },
    );
  }

  public async updateLiteRoutes(
    routes: LiteRouteInput[],
    runningConfig?: GateConfig | null,
  ): Promise<SaveConfigResult> {
    const serialized = routes.map((r) => {
      const obj: Record<string, unknown> = {
        host: r.host,
        backend: r.backend,
      };
      if (r.strategy) obj.strategy = r.strategy;
      if (r.cachePingTTL !== undefined && r.cachePingTTL !== '') {
        obj.cachePingTTL = r.cachePingTTL;
      }
      obj.proxyProtocol = Boolean(r.proxyProtocol);
      obj.tcpShieldRealIP = Boolean(r.tcpShieldRealIP);
      obj.modifyVirtualHost = Boolean(r.modifyVirtualHost);
      if (r.fallback) {
        const fb: Record<string, unknown> = {
          motd: r.fallback.motd ?? '',
        };
        if (r.fallback.version) {
          fb.version = {
            name: r.fallback.version.name,
            protocol: r.fallback.version.protocol,
          };
        }
        if (r.fallback.players) {
          fb.players = {
            online: r.fallback.players.online,
            max: r.fallback.players.max,
            ...(r.fallback.players.sample ? { sample: r.fallback.players.sample } : {}),
          };
        }
        if (r.fallback.favicon) {
          fb.favicon = r.fallback.favicon;
        }
        obj.fallback = fb;
      }
      return obj;
    });

    return this.mutateDocument(
      (doc) => {
        doc.setIn(['config', 'lite', 'routes'], serialized);
      },
      {
        backupNote: `Updated Lite routes (${routes.length} route${routes.length === 1 ? '' : 's'})`,
        runningConfig,
      },
    );
  }

  public async getGateSettings(): Promise<GateSettings> {
    const { parsed } = await this.readRaw();
    const cfg = parsed.config ?? {};
    const fwd = cfg.forwarding ?? {};
    const comp = cfg.compression ?? {};
    const qConn = cfg.quota?.connections ?? {};
    const qLog = cfg.quota?.logins ?? {};
    const pl = cfg.packetLimiter ?? {};
    const conn = parsed.connect ?? {};
    const connSvc = conn.service ?? {};
    const query = cfg.query ?? {};
    const api = parsed.api ?? {};
    const hs = parsed.healthService ?? {};
    const via = cfg.via ?? {};

    const bedrockObj =
      typeof cfg.bedrock === 'boolean'
        ? { enabled: cfg.bedrock, managed: cfg.bedrock }
        : cfg.bedrock ?? {};
    const bedrockManagedEnabled =
      typeof bedrockObj.managed === 'boolean'
        ? bedrockObj.managed
        : bedrockObj.managed?.enabled ?? false;

    const rawVelSecret = fwd.velocitySecret ?? '';
    const rawBgSecret = fwd.bungeeGuardSecret ?? '';

    return {
      noAutoReload: parsed.noAutoReload === true,
      network: {
        bind: cfg.bind ?? DEFAULT_GATE_BIND,
        onlineMode: cfg.onlineMode ?? true,
        onlineModeKickExistingPlayers: cfg.onlineModeKickExistingPlayers ?? false,
        forceKeyAuthentication: cfg.forceKeyAuthentication ?? true,
        connectionTimeout: cfg.connectionTimeout ?? '5s',
        readTimeout: cfg.readTimeout ?? '30s',
        writeTimeout: cfg.writeTimeout ?? '10s',
        acceptTransfers: cfg.acceptTransfers ?? false,
        bungeePluginChannelEnabled: cfg.bungeePluginChannelEnabled ?? true,
        builtinCommands: cfg.builtinCommands ?? true,
        requireBuiltinCommandPermissions: cfg.requireBuiltinCommandPermissions ?? false,
        announceProxyCommands: cfg.announceProxyCommands ?? true,
        announceForge: cfg.announceForge ?? false,
        brandSuffix: cfg.brandSuffix ?? ' (Gate by Minekube)',
        shutdownReason:
          cfg.shutdownReason ?? '§cGate proxy is shutting down...\nPlease reconnect in a moment!',
        debug: cfg.debug ?? false,
      },
      forwarding: {
        mode: fwd.mode ?? 'legacy',
        velocitySecret: rawVelSecret ? SECRET_UNCHANGED_SENTINEL : '',
        bungeeGuardSecret: rawBgSecret ? SECRET_UNCHANGED_SENTINEL : '',
        velocitySecretSet: rawVelSecret.length > 0,
        bungeeGuardSecretSet: rawBgSecret.length > 0,
        proxyProtocol: cfg.proxyProtocol ?? false,
        proxyProtocolBackend: cfg.proxyProtocolBackend ?? false,
        proxyProtocolTrustedProxies: cfg.proxyProtocolTrustedProxies ?? [...DEFAULT_TRUSTED_PROXIES],
        shouldPreventClientProxyConnections: cfg.shouldPreventClientProxyConnections ?? false,
      },
      compression: {
        threshold: comp.threshold ?? 256,
        level: comp.level ?? -1,
      },
      quota: {
        connections: {
          enabled: qConn.enabled ?? true,
          ops: qConn.ops ?? 5,
          burst: qConn.burst ?? 10,
          maxEntries: qConn.maxEntries ?? 1000,
        },
        logins: {
          enabled: qLog.enabled ?? true,
          ops: qLog.ops ?? 0.4,
          burst: qLog.burst ?? 3,
          maxEntries: qLog.maxEntries ?? 1000,
        },
      },
      packetLimiter: {
        interval: pl.interval ?? '7s',
        packetsPerSecond: pl.packetsPerSecond ?? 500,
        bytesPerSecond: pl.bytesPerSecond ?? -1,
      },
      connect: {
        enabled: conn.enabled ?? false,
        name: conn.name ?? '',
        allowOfflineModePlayers: conn.allowOfflineModePlayers ?? false,
        enforcePassthrough: conn.enforcePassthrough ?? false,
        watchServiceAddr: conn.watchServiceAddr ?? 'wss://watch-connect.minekube.net',
        tokenFilePath: conn.tokenFilePath ?? 'connect.json',
        service: {
          enabled: connSvc.enabled ?? false,
          addr: connSvc.addr ?? 'localhost:8443',
          publicTunnelServiceAddr: connSvc.publicTunnelServiceAddr ?? 'ws://localhost:8080/tunnel',
          overrideRegistration: connSvc.overrideRegistration ?? false,
        },
      },
      query: {
        enabled: query.enabled ?? false,
        port: query.port ?? 25577,
        showPlugins: query.showPlugins ?? false,
      },
      api: {
        enabled: api.enabled ?? false,
        bind: api.bind ?? DEFAULT_GATE_API_BIND,
      },
      healthService: {
        enabled: hs.enabled ?? false,
        bind: hs.bind ?? DEFAULT_HEALTH_SERVICE_BIND,
      },
      bedrock: {
        enabled: bedrockObj.enabled ?? false,
        geyserListenAddr: bedrockObj.geyserListenAddr ?? 'localhost:25567',
        usernameFormat: bedrockObj.usernameFormat ?? '_%s',
        preserveDotPrefix: bedrockObj.preserveDotPrefix ?? false,
        managedEnabled: bedrockManagedEnabled,
      },
      via: {
        enabled: via.enabled ?? false,
        mode: via.mode ?? 'subprocess',
        bind: via.bind ?? '',
        version: via.version ?? '',
      },
    };
  }

  public async updateGateSettings(
    patch: GateSettingsUpdateRequest,
    runningConfig?: GateConfig | null,
  ): Promise<{ settings: GateSettings; saved: SaveConfigResult }> {
    const saved = await this.mutateDocument(
      (doc, current) => {
        if (patch.noAutoReload !== undefined) {
          doc.setIn(['noAutoReload'], patch.noAutoReload);
        }

        if (patch.network) {
          const n = patch.network;
          if (n.bind !== undefined) doc.setIn(['config', 'bind'], n.bind);
          if (n.onlineMode !== undefined) doc.setIn(['config', 'onlineMode'], n.onlineMode);
          if (n.onlineModeKickExistingPlayers !== undefined) {
            doc.setIn(['config', 'onlineModeKickExistingPlayers'], n.onlineModeKickExistingPlayers);
          }
          if (n.forceKeyAuthentication !== undefined) {
            doc.setIn(['config', 'forceKeyAuthentication'], n.forceKeyAuthentication);
          }
          if (n.connectionTimeout !== undefined) {
            doc.setIn(['config', 'connectionTimeout'], n.connectionTimeout);
          }
          if (n.readTimeout !== undefined) doc.setIn(['config', 'readTimeout'], n.readTimeout);
          if (n.writeTimeout !== undefined) doc.setIn(['config', 'writeTimeout'], n.writeTimeout);
          if (n.acceptTransfers !== undefined) {
            doc.setIn(['config', 'acceptTransfers'], n.acceptTransfers);
          }
          if (n.bungeePluginChannelEnabled !== undefined) {
            doc.setIn(['config', 'bungeePluginChannelEnabled'], n.bungeePluginChannelEnabled);
          }
          if (n.builtinCommands !== undefined) {
            doc.setIn(['config', 'builtinCommands'], n.builtinCommands);
          }
          if (n.requireBuiltinCommandPermissions !== undefined) {
            doc.setIn(
              ['config', 'requireBuiltinCommandPermissions'],
              n.requireBuiltinCommandPermissions,
            );
          }
          if (n.announceProxyCommands !== undefined) {
            doc.setIn(['config', 'announceProxyCommands'], n.announceProxyCommands);
          }
          if (n.announceForge !== undefined) {
            doc.setIn(['config', 'announceForge'], n.announceForge);
          }
          if (n.brandSuffix !== undefined) doc.setIn(['config', 'brandSuffix'], n.brandSuffix);
          if (n.shutdownReason !== undefined) {
            doc.setIn(['config', 'shutdownReason'], n.shutdownReason);
          }
          if (n.debug !== undefined) doc.setIn(['config', 'debug'], n.debug);
        }

        if (patch.forwarding) {
          const f = patch.forwarding;
          if (f.mode !== undefined) doc.setIn(['config', 'forwarding', 'mode'], f.mode);
          if (f.velocitySecret !== undefined && f.velocitySecret !== SECRET_UNCHANGED_SENTINEL) {
            doc.setIn(['config', 'forwarding', 'velocitySecret'], f.velocitySecret);
          }
          if (
            f.bungeeGuardSecret !== undefined &&
            f.bungeeGuardSecret !== SECRET_UNCHANGED_SENTINEL
          ) {
            doc.setIn(['config', 'forwarding', 'bungeeGuardSecret'], f.bungeeGuardSecret);
          }
          if (f.proxyProtocol !== undefined) {
            doc.setIn(['config', 'proxyProtocol'], f.proxyProtocol);
          }
          if (f.proxyProtocolBackend !== undefined) {
            doc.setIn(['config', 'proxyProtocolBackend'], f.proxyProtocolBackend);
          }
          if (f.proxyProtocolTrustedProxies !== undefined) {
            doc.setIn(['config', 'proxyProtocolTrustedProxies'], f.proxyProtocolTrustedProxies);
          }
          if (f.shouldPreventClientProxyConnections !== undefined) {
            doc.setIn(
              ['config', 'shouldPreventClientProxyConnections'],
              f.shouldPreventClientProxyConnections,
            );
          }
        }

        if (patch.compression) {
          if (patch.compression.threshold !== undefined) {
            doc.setIn(['config', 'compression', 'threshold'], patch.compression.threshold);
          }
          if (patch.compression.level !== undefined) {
            doc.setIn(['config', 'compression', 'level'], patch.compression.level);
          }
        }

        if (patch.quota) {
          if (patch.quota.connections) {
            const c = patch.quota.connections;
            doc.setIn(['config', 'quota', 'connections', 'enabled'], c.enabled);
            doc.setIn(['config', 'quota', 'connections', 'ops'], c.ops);
            doc.setIn(['config', 'quota', 'connections', 'burst'], c.burst);
            doc.setIn(['config', 'quota', 'connections', 'maxEntries'], c.maxEntries);
          }
          if (patch.quota.logins) {
            const l = patch.quota.logins;
            doc.setIn(['config', 'quota', 'logins', 'enabled'], l.enabled);
            doc.setIn(['config', 'quota', 'logins', 'ops'], l.ops);
            doc.setIn(['config', 'quota', 'logins', 'burst'], l.burst);
            doc.setIn(['config', 'quota', 'logins', 'maxEntries'], l.maxEntries);
          }
        }

        if (patch.packetLimiter) {
          const p = patch.packetLimiter;
          if (p.interval !== undefined) doc.setIn(['config', 'packetLimiter', 'interval'], p.interval);
          if (p.packetsPerSecond !== undefined) {
            doc.setIn(['config', 'packetLimiter', 'packetsPerSecond'], p.packetsPerSecond);
          }
          if (p.bytesPerSecond !== undefined) {
            doc.setIn(['config', 'packetLimiter', 'bytesPerSecond'], p.bytesPerSecond);
          }
        }

        if (patch.connect) {
          const c = patch.connect;
          if (c.enabled !== undefined) doc.setIn(['connect', 'enabled'], c.enabled);
          if (c.name !== undefined) doc.setIn(['connect', 'name'], c.name);
          if (c.allowOfflineModePlayers !== undefined) {
            doc.setIn(['connect', 'allowOfflineModePlayers'], c.allowOfflineModePlayers);
          }
          if (c.enforcePassthrough !== undefined) {
            doc.setIn(['connect', 'enforcePassthrough'], c.enforcePassthrough);
          }
          if (c.watchServiceAddr !== undefined && c.watchServiceAddr) {
            doc.setIn(['connect', 'watchServiceAddr'], c.watchServiceAddr);
          }
          if (c.tokenFilePath !== undefined && c.tokenFilePath) {
            doc.setIn(['connect', 'tokenFilePath'], c.tokenFilePath);
          }
          if (c.service) {
            doc.setIn(['connect', 'service', 'enabled'], c.service.enabled);
            if (c.service.addr !== undefined) {
              doc.setIn(['connect', 'service', 'addr'], c.service.addr);
            }
            if (c.service.publicTunnelServiceAddr !== undefined) {
              doc.setIn(
                ['connect', 'service', 'publicTunnelServiceAddr'],
                c.service.publicTunnelServiceAddr,
              );
            }
            if (c.service.overrideRegistration !== undefined) {
              doc.setIn(
                ['connect', 'service', 'overrideRegistration'],
                c.service.overrideRegistration,
              );
            }
          }
        }

        if (patch.query) {
          doc.setIn(['config', 'query', 'enabled'], patch.query.enabled);
          doc.setIn(['config', 'query', 'port'], patch.query.port);
          doc.setIn(['config', 'query', 'showPlugins'], patch.query.showPlugins);
        }

        if (patch.api) {
          doc.setIn(['api', 'enabled'], patch.api.enabled);
          doc.setIn(['api', 'bind'], patch.api.bind);
        }

        if (patch.healthService) {
          doc.setIn(['healthService', 'enabled'], patch.healthService.enabled);
          doc.setIn(['healthService', 'bind'], patch.healthService.bind);
        }

        if (patch.bedrock) {
          const existingBedrock = current.config?.bedrock;
          // If previously boolean shorthand, convert to object map cleanly
          if (typeof existingBedrock === 'boolean') {
            doc.setIn(['config', 'bedrock'], { enabled: patch.bedrock.enabled });
          } else {
            doc.setIn(['config', 'bedrock', 'enabled'], patch.bedrock.enabled);
          }
          if (patch.bedrock.geyserListenAddr !== undefined) {
            doc.setIn(['config', 'bedrock', 'geyserListenAddr'], patch.bedrock.geyserListenAddr);
          }
          if (patch.bedrock.usernameFormat !== undefined) {
            doc.setIn(['config', 'bedrock', 'usernameFormat'], patch.bedrock.usernameFormat);
          }
          if (patch.bedrock.preserveDotPrefix !== undefined) {
            doc.setIn(['config', 'bedrock', 'preserveDotPrefix'], patch.bedrock.preserveDotPrefix);
          }
          if (patch.bedrock.managedEnabled !== undefined) {
            doc.setIn(['config', 'bedrock', 'managed'], patch.bedrock.managedEnabled);
          }
        }

        if (patch.via) {
          doc.setIn(['config', 'via', 'enabled'], patch.via.enabled);
          if (patch.via.mode !== undefined) doc.setIn(['config', 'via', 'mode'], patch.via.mode);
          if (patch.via.bind !== undefined) doc.setIn(['config', 'via', 'bind'], patch.via.bind);
          if (patch.via.version !== undefined) {
            doc.setIn(['config', 'via', 'version'], patch.via.version);
          }
        }
      },
      {
        backupNote: 'Updated Gate structured settings',
        runningConfig,
      },
    );

    const settings = await this.getGateSettings();
    return { settings, saved };
  }
}
