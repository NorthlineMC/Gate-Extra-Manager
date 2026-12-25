import fs from 'node:fs';
import path from 'node:path';
import type { LogEntry, LogLevel, LogsResponse } from '@gate-manager/shared';

// Matches ANSI escape sequences (SGR colors, cursor controls, etc.)
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

// Matches Uber Zap console format:
// 2026-12-24T15:40:13.123Z\tINFO\tjava.proxy\tlistening for connections\t{"addr": "0.0.0.0:25565"}
const ZAP_CONSOLE_RE =
  /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s+(DEBUG|INFO|WARN|WARNING|ERROR|DPANIC|PANIC|FATAL)\s+([^\t\s]+)?\s*(.*)$/i;

// Matches Go source caller column emitted by Gate's Zap logger (e.g. gate/root.go:172, proxy/proxy.go:771)
const GO_CALLER_RE = /^[a-zA-Z0-9_./-]+\.go:\d+$/;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, '');
}

function normalizeLevel(raw: string | undefined): LogLevel {
  const upper = (raw ?? 'INFO').toUpperCase();
  if (upper === 'DEBUG' || /^LEVEL\(-\d+\)$/.test(upper)) return 'DEBUG';
  if (upper === 'WARN' || upper === 'WARNING') return 'WARN';
  if (upper === 'ERROR' || upper === 'DPANIC' || upper === 'PANIC' || upper === 'FATAL') {
    return 'ERROR';
  }
  return 'INFO';
}

export function parseZapLine(rawLine: string, defaultLogger = 'gate'): Omit<LogEntry, 'id'> {
  const cleaned = stripAnsi(rawLine).replace(/\r$/, '');
  const trimmed = cleaned.trim();
  const nowIso = new Date().toISOString();

  // 1. JSON Zap log line
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof obj === 'object' && obj !== null && ('msg' in obj || 'message' in obj || 'level' in obj)) {
        let timestamp = nowIso;
        if (typeof obj.ts === 'string') {
          timestamp = obj.ts;
        } else if (typeof obj.ts === 'number') {
          // Zap epoch seconds or ms
          timestamp = new Date(obj.ts > 1e12 ? obj.ts : obj.ts * 1000).toISOString();
        } else if (typeof obj.timestamp === 'string') {
          timestamp = obj.timestamp;
        }
        const level = normalizeLevel(typeof obj.level === 'string' ? obj.level : undefined);
        const logger =
          typeof obj.logger === 'string' && obj.logger ? obj.logger : defaultLogger;
        const message =
          typeof obj.msg === 'string'
            ? obj.msg
            : typeof obj.message === 'string'
              ? obj.message
              : trimmed;

        const fields: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj)) {
          if (!['ts', 'timestamp', 'level', 'logger', 'msg', 'message', 'caller'].includes(k)) {
            fields[k] = v;
          }
        }

        return {
          timestamp,
          level,
          logger,
          message,
          ...(Object.keys(fields).length > 0 ? { fields } : {}),
          raw: cleaned,
        };
      }
    } catch {
      // fall through
    }
  }

  // 2. Tab-separated Zap console format (standard Gate default)
  const parts = cleaned.split('\t');
  if (parts.length >= 3 && /^\d{4}-\d{2}-\d{2}[T ]/.test(parts[0].trim())) {
    const timestamp = parts[0].trim();
    const level = normalizeLevel(parts[1].trim());
    let logger = defaultLogger;
    let message = '';
    let fields: Record<string, unknown> | undefined;

    const tailParts = parts.slice(2).map((p) => p.trim());
    const last = tailParts[tailParts.length - 1] ?? '';
    if (last.startsWith('{') && last.endsWith('}')) {
      try {
        const parsedFields = JSON.parse(last) as Record<string, unknown>;
        if (parsedFields && typeof parsedFields === 'object' && !Array.isArray(parsedFields)) {
          fields = parsedFields;
          tailParts.pop();
        }
      } catch {
        // Keep as part of message
      }
    }

    // tailParts is now one of:
    // [message]
    // [caller, message]
    // [logger, message]
    // [logger, caller, message]
    if (tailParts.length >= 2 && GO_CALLER_RE.test(tailParts[0])) {
      // Root logger line with Go caller (e.g. gate/root.go:172)
      tailParts.shift();
    } else if (tailParts.length >= 3 && GO_CALLER_RE.test(tailParts[1])) {
      // Named logger + Go caller (e.g. java, proxy/proxy.go:771)
      logger = tailParts.shift() || defaultLogger;
      tailParts.shift(); // drop caller
    } else if (tailParts.length >= 2) {
      // Named logger without caller
      logger = tailParts.shift() || defaultLogger;
    }

    message = tailParts.join('\t').trim();

    return {
      timestamp,
      level,
      logger,
      message,
      ...(fields && Object.keys(fields).length > 0 ? { fields } : {}),
      raw: cleaned,
    };
  }

  // 3. Space-separated Zap-like line
  const match = ZAP_CONSOLE_RE.exec(trimmed);
  if (match) {
    const timestamp = match[1];
    const level = normalizeLevel(match[2]);
    const logger = match[3] || defaultLogger;
    let message = match[4] ?? '';
    let fields: Record<string, unknown> | undefined;

    const jsonIdx = message.lastIndexOf('{');
    if (jsonIdx !== -1 && message.trimEnd().endsWith('}')) {
      const candidate = message.slice(jsonIdx).trim();
      try {
        const parsedFields = JSON.parse(candidate) as Record<string, unknown>;
        if (parsedFields && typeof parsedFields === 'object' && !Array.isArray(parsedFields)) {
          fields = parsedFields;
          message = message.slice(0, jsonIdx).trim();
        }
      } catch {
        // leave message intact
      }
    }

    return {
      timestamp,
      level,
      logger,
      message,
      ...(fields && Object.keys(fields).length > 0 ? { fields } : {}),
      raw: cleaned,
    };
  }

  // 4. Plain fallback
  return {
    timestamp: nowIso,
    level: 'INFO',
    logger: defaultLogger,
    message: cleaned,
    raw: cleaned,
  };
}

export interface LogQueryOptions {
  limit?: number;
  levels?: LogLevel[];
  search?: string;
  beforeId?: number;
}

export type LogListener = (entry: LogEntry) => void;

export class LogBuffer {
  private readonly maxEntries: number;
  private entries: LogEntry[] = [];
  private nextId = 1;
  private listeners = new Set<LogListener>();
  private logFilePath: string | null = null;
  private readonly maxLogFileBytes = 10 * 1024 * 1024; // 10 MiB
  private writeChain: Promise<void> = Promise.resolve();

  constructor(maxEntries = 3000) {
    this.maxEntries = maxEntries;
  }

  public enableFilePersistence(filePath: string): void {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      this.logFilePath = filePath;
    } catch {
      this.logFilePath = null;
    }
  }

  private persistLine(rawLine: string): void {
    if (!this.logFilePath) return;
    const target = this.logFilePath;
    this.writeChain = this.writeChain
      .then(async () => {
        try {
          const st = await fs.promises.stat(target).catch(() => null);
          if (st && st.size >= this.maxLogFileBytes) {
            const rotated = `${target}.1`;
            await fs.promises.rename(target, rotated).catch(() => undefined);
          }
          await fs.promises.appendFile(target, `${rawLine}\n`, 'utf8');
        } catch {
          // ignore persistence errors so logging never crashes the manager
        }
      })
      .catch(() => undefined);
  }

  public async flush(): Promise<void> {
    await this.writeChain;
  }

  public push(input: Omit<LogEntry, 'id'>): LogEntry {
    const entry: LogEntry = {
      id: this.nextId++,
      timestamp: input.timestamp,
      level: input.level,
      logger: input.logger,
      message: input.message,
      ...(input.fields && Object.keys(input.fields).length > 0 ? { fields: input.fields } : {}),
      raw: input.raw,
    };

    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }

    this.persistLine(entry.raw);

    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // Isolate subscriber errors
      }
    }

    return entry;
  }

  public emit(
    level: LogLevel,
    logger: string,
    message: string,
    fields?: Record<string, unknown>,
  ): LogEntry {
    const timestamp = new Date().toISOString();
    const fieldsSuffix = fields && Object.keys(fields).length > 0 ? `\t${JSON.stringify(fields)}` : '';
    const raw = `${timestamp}\t${level}\t${logger}\t${message}${fieldsSuffix}`;
    return this.push({ timestamp, level, logger, message, fields, raw });
  }

  public pushRawLine(rawLine: string, defaultLogger = 'gate'): LogEntry | null {
    if (!rawLine.trim()) return null;
    const parsed = parseZapLine(rawLine, defaultLogger);
    return this.push(parsed);
  }

  public subscribe(listener: LogListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getTail(count = 200): LogEntry[] {
    const clamped = Math.max(0, Math.min(count, 1000));
    if (clamped === 0) return [];
    return this.entries.slice(-clamped);
  }

  public query(options: LogQueryOptions = {}): LogsResponse {
    const limit = Math.max(1, Math.min(options.limit ?? 200, 2000));
    const levelSet =
      options.levels && options.levels.length > 0 ? new Set(options.levels) : null;
    const searchLower = options.search?.trim().toLowerCase() ?? '';
    const beforeId = options.beforeId;

    const filtered: LogEntry[] = [];
    for (const entry of this.entries) {
      if (beforeId !== undefined && entry.id >= beforeId) continue;
      if (levelSet && !levelSet.has(entry.level)) continue;
      if (searchLower) {
        const hay = `${entry.logger} ${entry.message} ${entry.raw}`.toLowerCase();
        if (!hay.includes(searchLower)) continue;
      }
      filtered.push(entry);
    }

    const hasMore = filtered.length > limit;
    const slice = hasMore ? filtered.slice(-limit) : filtered;
    return {
      entries: slice,
      hasMore,
    };
  }

  public formatPlainText(entries: LogEntry[]): string {
    return entries.map((e) => e.raw).join('\n') + (entries.length > 0 ? '\n' : '');
  }

  public clear(): void {
    this.entries = [];
  }
}
