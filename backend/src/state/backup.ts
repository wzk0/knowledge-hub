/**
 * Backup: tar the knowledge roots + config into the backup directory.
 * Browser favorites are not server data and are intentionally excluded.
 */
import { promises as fsp, existsSync } from 'node:fs';
import path from 'node:path';
import type { RawConfig } from '../config/schema.ts';
import type { Logger } from '../core/logger.ts';
import { runCommand } from '../core/proc.ts';

export interface BackupResult {
  ok: boolean;
  file?: string;
  bytes?: number;
  error?: string;
  removed?: number;
  durationMs: number;
}

export class BackupService {
  private readonly config: RawConfig;
  private readonly logger: Logger;
  private running = false;

  constructor(config: RawConfig, logger: Logger) {
    this.config = config;
    this.logger = logger.child('backup');
  }

  async run(reason: string): Promise<BackupResult> {
    const started = Date.now();
    if (this.running) return { ok: false, error: 'a backup is already running', durationMs: 0 };
    this.running = true;
    try {
      const dir = this.config.storage.backup_dir;
      await fsp.mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const file = path.join(dir, `knowledge-hub-${stamp}.tar.gz`);
      const targets = [path.dirname(this.config.storage.knowledge_dir), path.dirname(this.config.storage.data_dir)];
      const includes = [
        ...new Set([
          ...this.config.spaces.filter((s) => s.enabled && !s.git.enabled).map((s) => s.root),
          path.dirname(path.resolve(this.config.storage.knowledge_dir)),
        ]),
      ].filter((p) => existsSync(p));
      const configDir = path.dirname(path.resolve(process.cwd(), 'config'));
      if (existsSync(configDir)) includes.push(configDir);
      void targets;

      const args = ['-czf', file, '--exclude=.git', '--exclude=node_modules', '--exclude=.venv', ...includes];
      const res = await runCommand('tar', args, { timeoutMs: 10 * 60_000, maxOutputBytes: 256 * 1024 });
      if (res.code !== 0) {
        return { ok: false, error: res.stderr.slice(0, 400) || 'tar failed', durationMs: Date.now() - started };
      }
      const stat = await fsp.stat(file);
      const removed = await this.prune(dir);
      this.logger.info('backup created', { file: path.basename(file), bytes: stat.size, removed, reason });
      return { ok: true, file, bytes: stat.size, removed, durationMs: Date.now() - started };
    } catch (err) {
      this.logger.warn('backup failed', { error: (err as Error).message });
      return { ok: false, error: (err as Error).message, durationMs: Date.now() - started };
    } finally {
      this.running = false;
    }
  }

  private async prune(dir: string): Promise<number> {
    const entries = (await fsp.readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith('.tar.gz'));
    if (entries.length <= this.config.backup.keep) return 0;
    const withTime = await Promise.all(
      entries.map(async (name) => ({ name, t: (await fsp.stat(path.join(dir, name)).catch(() => null))?.mtimeMs ?? 0 })),
    );
    withTime.sort((a, b) => b.t - a.t);
    let removed = 0;
    for (const entry of withTime.slice(this.config.backup.keep)) {
      await fsp.rm(path.join(dir, entry.name), { force: true });
      removed += 1;
    }
    return removed;
  }
}
