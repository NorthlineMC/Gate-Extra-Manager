import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AuditCategory,
  AuditLogEntry,
  AuditLogQueryResponse,
} from '@gate-manager/shared';

export interface AuditRecordInput {
  actor: string;
  category: AuditCategory;
  action: string;
  target?: string;
  nodeId?: string;
  outcome: 'success' | 'failure';
  detail?: string;
}

export interface AuditQueryFilters {
  category?: AuditCategory | string;
  action?: string;
  actor?: string;
  nodeId?: string;
  outcome?: 'success' | 'failure' | string;
  limit?: number;
  offset?: number;
}

const DEFAULT_MAX_ENTRIES = 2000;

export class AuditStore {
  private readonly filePath: string;
  private readonly maxEntries: number;
  private entries: AuditLogEntry[] = [];
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dataDir: string, maxEntries = DEFAULT_MAX_ENTRIES) {
    this.filePath = path.join(path.resolve(dataDir), 'audit.log.jsonl');
    this.maxEntries = Math.max(10, maxEntries);
  }

  public async init(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const content = await fs.readFile(this.filePath, 'utf8');
      const loaded: AuditLogEntry[] = [];
      for (const rawLine of content.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as AuditLogEntry;
          if (parsed && typeof parsed.id === 'string' && typeof parsed.action === 'string') {
            loaded.push(parsed);
          }
        } catch {
          // Ignore corrupted lines
        }
      }
      if (loaded.length > this.maxEntries) {
        this.entries = loaded.slice(loaded.length - this.maxEntries);
        await this.rewriteFile(this.entries);
      } else {
        this.entries = loaded;
      }
    } catch {
      this.entries = [];
    }
  }

  public async record(input: AuditRecordInput): Promise<AuditLogEntry> {
    const entry: AuditLogEntry = {
      id: `aud_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      timestamp: new Date().toISOString(),
      actor: input.actor.trim() || 'system',
      category: input.category,
      action: input.action,
      ...(input.target !== undefined && input.target !== '' ? { target: input.target } : {}),
      ...(input.nodeId !== undefined && input.nodeId !== '' ? { nodeId: input.nodeId } : {}),
      outcome: input.outcome,
      ...(input.detail !== undefined && input.detail !== '' ? { detail: input.detail } : {}),
    };

    this.entries.push(entry);
    const needsRewrite = this.entries.length > this.maxEntries;
    if (needsRewrite) {
      this.entries = this.entries.slice(this.entries.length - this.maxEntries);
    }

    const snapshot = needsRewrite ? [...this.entries] : null;
    this.writeQueue = this.writeQueue
      .then(async () => {
        if (snapshot) {
          await this.rewriteFile(snapshot);
        } else {
          await fs.mkdir(path.dirname(this.filePath), { recursive: true });
          await fs.appendFile(this.filePath, JSON.stringify(entry) + '\n', 'utf8');
        }
      })
      .catch(() => undefined);

    await this.writeQueue;
    return entry;
  }

  public query(filters: AuditQueryFilters = {}): AuditLogQueryResponse {
    const categoryFilter = filters.category?.trim().toLowerCase() || '';
    const actionFilter = filters.action?.trim().toLowerCase() || '';
    const actorFilter = filters.actor?.trim().toLowerCase() || '';
    const nodeIdFilter = filters.nodeId?.trim().toLowerCase() || '';
    const outcomeFilter = filters.outcome?.trim().toLowerCase() || '';

    // Newest first
    const filtered: AuditLogEntry[] = [];
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (categoryFilter && e.category.toLowerCase() !== categoryFilter) continue;
      if (actionFilter && !e.action.toLowerCase().includes(actionFilter)) continue;
      if (actorFilter && !e.actor.toLowerCase().includes(actorFilter)) continue;
      if (nodeIdFilter && (e.nodeId ?? '').toLowerCase() !== nodeIdFilter) continue;
      if (outcomeFilter && e.outcome.toLowerCase() !== outcomeFilter) continue;
      filtered.push(e);
    }

    const total = filtered.length;
    const offset = Math.max(0, filters.offset ?? 0);
    const limit = Math.min(500, Math.max(1, filters.limit ?? 100));
    const entries = filtered.slice(offset, offset + limit);

    return { total, entries };
  }

  private async rewriteFile(entries: AuditLogEntry[]): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const body = entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
    await fs.writeFile(tmpPath, body, 'utf8');
    try {
      await fs.rename(tmpPath, this.filePath);
    } catch {
      await fs.writeFile(this.filePath, body, 'utf8');
      await fs.unlink(tmpPath).catch(() => undefined);
    }
  }
}
