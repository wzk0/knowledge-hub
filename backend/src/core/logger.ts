/**
 * Minimal structured logger: level filtering, redaction, console + rotating file.
 * Logs never contain the values of secrets: `redact()` scrubs known patterns and
 * callers pass only env *names*, never values.
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { LoggingConfig } from '../config/schema.ts';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogRecord {
  time: string;
  level: LogLevel;
  scope: string;
  msg: string;
  fields?: Record<string, unknown>;
}

type Sink = (record: LogRecord) => void;

export class Logger {
  private level: LogLevel;
  private readonly scope: string;
  private readonly sinks: Sink[];
  private readonly patterns: string[];
  private readonly redactors: RegExp[];

  constructor(opts: { level: LogLevel; scope: string; sinks: Sink[]; redactPatterns: string[] }) {
    this.level = opts.level;
    this.scope = opts.scope;
    this.sinks = opts.sinks;
    this.patterns = opts.redactPatterns.filter(Boolean);
    this.redactors = this.patterns.map((p) => new RegExp(`(${p})\\s*[=:]\\s*\\S+`, 'gi'));
  }

  child(scope: string): Logger {
    return new Logger({ level: this.level, scope: `${this.scope}/${scope}`, sinks: this.sinks, redactPatterns: this.patterns });
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  getLevel(): LogLevel {
    return this.level;
  }

  enabled(level: LogLevel): boolean {
    return LEVEL_ORDER[level] >= LEVEL_ORDER[this.level];
  }

  redact(message: string): string {
    let out = message;
    for (const re of this.redactors) out = out.replace(re, (_m, key: string) => `${key}=***`);
    // Bearer tokens and common credential shapes.
    out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***');
    out = out.replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,})\b/g, '***');
    return out;
  }

  private write(level: LogLevel, msg: string, fields?: Record<string, unknown>): void {
    if (!this.enabled(level)) return;
    const record: LogRecord = {
      time: new Date().toISOString(),
      level,
      scope: this.scope,
      msg: this.redact(msg),
      fields: fields ? sanitizeFields(fields, (s) => this.redact(s)) : undefined,
    };
    for (const sink of this.sinks) {
      try {
        sink(record);
      } catch {
        /* a broken sink must never crash the request path */
      }
    }
  }

  debug(msg: string, fields?: Record<string, unknown>): void {
    this.write('debug', msg, fields);
  }
  info(msg: string, fields?: Record<string, unknown>): void {
    this.write('info', msg, fields);
  }
  warn(msg: string, fields?: Record<string, unknown>): void {
    this.write('warn', msg, fields);
  }
  error(msg: string, fields?: Record<string, unknown>): void {
    this.write('error', msg, fields);
  }
}

function sanitizeFields(fields: Record<string, unknown>, redact: (s: string) => string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (/token|secret|password|passwd|credential|api[_-]?key|authorization/i.test(k)) {
      out[k] = '***';
      continue;
    }
    out[k] = typeof v === 'string' ? redact(v) : v;
  }
  return out;
}

function formatText(r: LogRecord): string {
  const base = `${r.time} ${r.level.toUpperCase().padEnd(5)} ${r.scope.padEnd(18)} ${r.msg}`;
  if (!r.fields || Object.keys(r.fields).length === 0) return base;
  const pairs = Object.entries(r.fields)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' ');
  return `${base} ${pairs}`;
}

class RotatingFile {
  private readonly file: string;
  private readonly maxSize: number;
  private readonly backups: number;
  private broken = false;

  constructor(file: string, maxSize: number, backups: number) {
    this.file = file;
    this.maxSize = maxSize;
    this.backups = backups;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
    } catch {
      this.broken = true;
    }
  }

  write(line: string): void {
    if (this.broken) return;
    try {
      const lineBytes = Buffer.byteLength(line) + 1;
      if (existsSync(this.file) && statSync(this.file).size + lineBytes > this.maxSize) this.rotate();
      appendFileSync(this.file, line + '\n');
    } catch {
      this.broken = true;
    }
  }

  private rotate(): void {
    if (this.backups <= 0) {
      unlinkSync(this.file);
      return;
    }
    for (let i = this.backups; i >= 1; i -= 1) {
      const src = i === 1 ? this.file : `${this.file}.${i - 1}`;
      const dst = `${this.file}.${i}`;
      if (existsSync(src)) {
        if (i === this.backups && existsSync(dst)) unlinkSync(dst);
        renameSync(src, dst);
      }
    }
  }
}

export function createLogger(config: LoggingConfig, redactPatterns: string[] = []): Logger {
  const sinks: Sink[] = [];
  if (config.console) {
    sinks.push((r) => {
      const line = config.format === 'json' ? JSON.stringify(r) : formatText(r);
      if (r.level === 'error') process.stderr.write(`${line}\n`);
      else process.stdout.write(`${line}\n`);
    });
  }
  if (config.file) {
    const file = new RotatingFile(path.join(config.dir, config.file_name), config.max_size, config.backup_count);
    sinks.push((r) => {
      file.write(config.format === 'json' ? JSON.stringify(r) : formatText(r));
    });
  }
  return new Logger({ level: config.level, scope: 'kh', sinks, redactPatterns: config.redact_secrets ? redactPatterns : [] });
}

export function silentLogger(): Logger {
  return new Logger({ level: 'error', scope: 'kh', sinks: [], redactPatterns: [] });
}

/** Collects log records in memory (tests, diagnostics endpoint). */
export function memoryLogger(level: LogLevel = 'debug'): { logger: Logger; records: LogRecord[] } {
  const records: LogRecord[] = [];
  const logger = new Logger({ level, scope: 'kh', sinks: [(r) => records.push(r)], redactPatterns: ['token', 'secret', 'password', 'api[_-]?key'] });
  return { logger, records };
}
