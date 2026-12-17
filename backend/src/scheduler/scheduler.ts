/**
 * Server-side scheduler. Runs inside the backend process (never in a browser),
 * survives restarts by re-arming timers at boot, prevents overlapping runs and
 * keeps a small in-memory task history for diagnostics.
 */
import type { RawConfig } from '../config/schema.ts';
import type { Logger } from '../core/logger.ts';
import type { GitSync } from '../git/provider.ts';
import type { Indexer } from '../state/indexer.ts';
import { BackupService } from '../state/backup.ts';

export interface TaskRecord {
  id: string;
  kind: 'git_fetch' | 'index_check' | 'backup';
  target: string | null;
  startedAt: string;
  finishedAt: string | null;
  ok: boolean | null;
  detail: string | null;
  attempt: number;
}

export class Scheduler {
  private readonly config: RawConfig;
  private readonly logger: Logger;
  private readonly git: GitSync;
  private readonly indexer: Indexer;
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly history: TaskRecord[] = [];
  private readonly running = new Set<string>();
  private stopped = false;

  constructor(config: RawConfig, logger: Logger, git: GitSync, indexer: Indexer) {
    this.config = config;
    this.logger = logger.child('scheduler');
    this.git = git;
    this.indexer = indexer;
  }

  start(): void {
    if (!this.config.scheduler.enabled) {
      this.logger.info('scheduler disabled by config');
      return;
    }
    const delay = this.config.scheduler.first_run_delay;
    this.logger.info('scheduler starting', {
      firstRunDelayMs: delay,
      gitSpaces: this.config.spaces.filter((s) => s.git.enabled && s.git.fetch.enabled).map((s) => s.id),
      indexCheck: this.config.scheduler.index_check.enabled,
    });

    if (this.config.scheduler.git_fetch.enabled) {
      for (const space of this.config.spaces) {
        if (!space.enabled || !space.git.enabled || !space.git.fetch.enabled) continue;
        const interval = space.git.fetch.interval;
        const jitter = space.git.fetch.jitter;
        const first = delay + Math.floor(Math.random() * Math.min(jitter, 60_000));
        this.scheduleAt(first, interval, async () => {
          await this.runGitFetch(space.id);
        });
      }
    }

    if (this.config.backup.enabled) {
      const backup = new BackupService(this.config, this.logger);
      this.scheduleAt(Math.max(delay, 5 * 60_000), this.config.backup.interval, async () => {
        await backup.run('scheduled');
      });
    }

    if (this.config.scheduler.index_check.enabled) {
      this.scheduleAt(delay, this.config.scheduler.index_check.interval, async () => {
        await this.runIndexCheck().catch(() => undefined);
      });
    }
  }

  private scheduleAt(firstDelayMs: number, intervalMs: number, fn: () => Promise<void>): void {
    const first = setTimeout(() => {
      void fn();
      const repeating = setInterval(() => void fn(), Math.max(intervalMs, 30_000));
      repeating.unref?.();
      this.timers.push(repeating);
    }, Math.max(firstDelayMs, 1_000));
    first.unref?.();
    this.timers.push(first);
  }

  private record(kind: TaskRecord['kind'], target: string | null, attempt = 1): TaskRecord {
    const rec: TaskRecord = {
      id: `${kind}-${target ?? 'all'}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      kind,
      target,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      ok: null,
      detail: null,
      attempt,
    };
    this.history.unshift(rec);
    while (this.history.length > this.config.scheduler.history_size) this.history.pop();
    return rec;
  }

  async runGitFetch(spaceId?: string): Promise<TaskRecord[]> {
    if (this.stopped) return [];
    const targets = spaceId
      ? this.config.spaces.filter((s) => s.id === spaceId && s.git.enabled)
      : this.config.spaces.filter((s) => s.git.enabled && s.git.fetch.enabled && s.enabled);
    const records: TaskRecord[] = [];
    for (const space of targets) {
      const key = `git:${space.id}`;
      if (this.running.has(key)) {
        this.logger.debug('git fetch skipped, already running', { space: space.id });
        continue;
      }
      this.running.add(key);
      const rec = this.record('git_fetch', space.id);
      try {
        const max = this.config.scheduler.retry.max;
        let attempt = 0;
        let outcome = await this.git.syncSpace(space.id, { reason: 'scheduler' });
        while (!outcome.ok && !outcome.skipped && attempt < max) {
          attempt += 1;
          rec.attempt = attempt + 1;
          await new Promise((r) => setTimeout(r, this.config.scheduler.retry.backoff));
          outcome = await this.git.syncSpace(space.id, { reason: 'scheduler-retry' });
        }
        rec.ok = outcome.ok;
        rec.detail = outcome.ok
          ? `head ${outcome.head?.slice(0, 12)} (${outcome.files ?? 0} files)`
          : (outcome.skipped ?? outcome.error ?? 'failed');
        if (outcome.ok) await this.indexer.syncSpace(space.id, { force: true });
      } catch (err) {
        rec.ok = false;
        rec.detail = (err as Error).message;
        this.logger.warn('git fetch task failed', { space: space.id, error: (err as Error).message });
      } finally {
        rec.finishedAt = new Date().toISOString();
        this.running.delete(key);
      }
      records.push(rec);
    }
    return records;
  }

  async runIndexCheck(): Promise<TaskRecord[]> {
    if (this.stopped) return [];
    const rec = this.record('index_check', null);
    try {
      const results = await this.indexer.syncAll();
      rec.ok = results.every((r) => r.errors.length === 0);
      rec.detail = results.map((r) => `${r.spaceId}:${r.added}+${r.updated}~${r.removed}-`).join(' ');
      return [rec];
    } catch (err) {
      rec.ok = false;
      rec.detail = (err as Error).message;
      this.logger.warn('index check failed', { error: (err as Error).message });
      return [rec];
    } finally {
      rec.finishedAt = new Date().toISOString();
    }
  }

  get recentTasks(): TaskRecord[] {
    return this.history;
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer as NodeJS.Timeout);
    this.timers.length = 0;
  }
}
