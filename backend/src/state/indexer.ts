/**
 * Indexer: keeps the search index in sync with Markdown files.
 *
 * Strategy: scan (cheap, metadata cached) → diff by (mtimeMs, size) → for dirty
 * documents re-read + re-parse only those → upsert. Snapshot (gzip JSON) is
 * written after a debounce so restarts do not rescan the whole knowledge base.
 */
import { createGzip, createGunzip } from 'node:zlib';
import { createReadStream, createWriteStream, promises as fsp, watch as fsWatch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { RawConfig } from '../config/schema.ts';
import type { Logger } from '../core/logger.ts';
import { ContentService } from '../content/service.ts';
import { SearchIndex } from '../search/index.ts';

export interface SyncResult {
  spaceId: string;
  added: number;
  updated: number;
  removed: number;
  skipped: number;
  errors: { path: string; error: string }[];
  durationMs: number;
}

export class Indexer {
  private readonly config: RawConfig;
  private readonly logger: Logger;
  private readonly content: ContentService;
  private readonly index: SearchIndex;
  private readonly configHash: string;
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private readonly inFlight = new Map<string, Promise<SyncResult>>();
  private saveTimer: NodeJS.Timeout | null = null;
  private lastSyncAt = 0;
  private lastResult: SyncResult[] = [];

  constructor(config: RawConfig, configHash: string, logger: Logger, content: ContentService, index: SearchIndex) {
    this.config = config;
    this.configHash = configHash;
    this.logger = logger.child('indexer');
    this.content = content;
    this.index = index;
  }

  get snapshotPath(): string {
    return path.join(this.config.storage.index_dir, 'search.json.gz');
  }

  get stats(): { docs: number; terms: number; lastSyncAt: number; spaces: { id: string; name: string; docs: number; terms: number }[] } {
    return { docs: this.index.docCount, terms: this.index.termCount, lastSyncAt: this.lastSyncAt, spaces: this.index.spaceStats() };
  }

  async loadSnapshot(): Promise<boolean> {
    if (!this.config.search.index.snapshot) return false;
    try {
      await fsp.access(this.snapshotPath);
    } catch {
      return false;
    }
    try {
      const chunks: Buffer[] = [];
      await pipeline(createReadStream(this.snapshotPath), createGunzip(), async (source) => {
        for await (const chunk of source) chunks.push(chunk as Buffer);
      });
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (payload.configHash !== this.configHash) {
        this.logger.info('index snapshot ignored: config changed');
        return false;
      }
      const restored = SearchIndex.fromJSON(payload, this.config, this.logger);
      this.index.adopt(restored);
      this.logger.info('index snapshot loaded', { docs: restored.docCount, terms: restored.termCount, savedAt: payload.savedAt });
      return true;
    } catch (err) {
      this.logger.warn('failed to load index snapshot', { error: (err as Error).message });
      return false;
    }
  }

  async saveSnapshot(): Promise<void> {
    if (!this.config.search.index.snapshot) return;
    try {
      await fsp.mkdir(this.config.storage.index_dir, { recursive: true });
      const tmp = `${this.snapshotPath}.tmp`;
      const payload = JSON.stringify(this.index.toJSON(this.configHash));
      const { Readable } = await import('node:stream');
      await pipeline(Readable.from([payload]), createGzip({ level: 6 }), createWriteStream(tmp));
      await fsp.rename(tmp, this.snapshotPath);
      this.logger.debug('index snapshot saved', { bytes: payload.length });
    } catch (err) {
      this.logger.warn('failed to save index snapshot', { error: (err as Error).message });
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.saveSnapshot();
    }, 5000);
    this.saveTimer.unref?.();
  }

  /** Sync one space; concurrent calls for the same space share the promise. */
  async syncSpace(spaceId: string, opts: { force?: boolean } = {}): Promise<SyncResult> {
    const existing = this.inFlight.get(spaceId);
    if (existing && !opts.force) return existing;
    const task = this.doSync(spaceId, opts).finally(() => this.inFlight.delete(spaceId));
    this.inFlight.set(spaceId, task);
    return task;
  }

  async syncAll(): Promise<SyncResult[]> {
    const results: SyncResult[] = [];
    for (const space of this.content.spaces) {
      results.push(await this.syncSpace(space.id));
    }
    this.lastSyncAt = Date.now();
    this.lastResult = results;
    return results;
  }

  private async doSync(spaceId: string, opts: { force?: boolean }): Promise<SyncResult> {
    const started = Date.now();
    const result: SyncResult = { spaceId, added: 0, updated: 0, removed: 0, skipped: 0, errors: [], durationMs: 0 };
    const space = this.content.space(spaceId);
    if (!space) throw new Error(`unknown space: ${spaceId}`);
    // The navigation and topic snapshot is also needed without full-text search.
    const snap = await this.content.scan(spaceId, { force: opts.force });
    if (!space.search.enabled || !this.config.search.enabled) {
      result.durationMs = Date.now() - started;
      return result;
    }

    const seen = new Set<string>();

    for (const entry of snap.docs) {
      if (entry.meta.draft) continue;
      seen.add(entry.rel);
      if (!opts.force && this.index.isFresh(spaceId, entry.rel, entry.mtimeMs, entry.size)) {
        result.skipped += 1;
        continue;
      }
      try {
        const existed = this.index.docRels(spaceId).includes(entry.rel);
        const content = await this.content.read(spaceId, entry.rel);
        const structure = this.content.structureOf(content.body);
        this.index.upsert({
          spaceId,
          rel: entry.rel,
          title: entry.meta.title,
          description: entry.meta.description,
          tags: entry.meta.tags,
          category: entry.meta.category,
          updatedAt: entry.meta.updatedAt,
          mtimeMs: entry.mtimeMs,
          size: entry.size,
          body: content.body,
          structure,
        });
        if (existed) result.updated += 1;
        else result.added += 1;
      } catch (err) {
        result.errors.push({ path: entry.rel, error: (err as Error).message });
        this.logger.warn('failed to index document', { space: spaceId, path: entry.rel, error: (err as Error).message });
      }
    }

    for (const rel of this.index.docRels(spaceId)) {
      if (!seen.has(rel)) {
        this.index.remove(spaceId, rel);
        result.removed += 1;
      }
    }

    result.durationMs = Date.now() - started;
    this.lastSyncAt = Date.now();
    this.logger.info('index sync', { space: spaceId, ...result, errors: result.errors.length });
    if (result.added || result.updated || result.removed) this.scheduleSave();
    return result;
  }

  /** Debounced reindex triggered by filesystem events. */
  private queueSync(spaceId: string): void {
    const existing = this.pending.get(spaceId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.pending.delete(spaceId);
      this.syncSpace(spaceId, { force: true }).catch((err) => {
        this.logger.warn('watcher sync failed', { space: spaceId, error: (err as Error).message });
      });
    }, this.config.search.index.debounce);
    timer.unref?.();
    this.pending.set(spaceId, timer);
  }

  watch(): void {
    if (!this.config.search.index.watch) return;
    for (const space of this.content.spaces) {
      if (this.watchers.has(space.id)) continue;
      const root = this.content.rootFor(space.id);
      try {
        const watcher = fsWatch(root, { recursive: true, persistent: false }, (_event, filename) => {
          if (!filename) return;
          const name = String(filename);
          if (!space.include_extensions.some((ext) => name.toLowerCase().endsWith(ext.toLowerCase()))) return;
          this.queueSync(space.id);
        });
        watcher.on('error', (err) => this.logger.warn('watcher error', { space: space.id, error: (err as Error).message }));
        this.watchers.set(space.id, watcher);
      } catch (err) {
        this.logger.warn('cannot watch space (will rely on scheduled index checks)', {
          space: space.id,
          root,
          error: (err as Error).message,
        });
      }
    }
  }

  async stop(): Promise<void> {
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.index.docCount > 0) await this.saveSnapshot();
  }

  get lastSyncResults(): SyncResult[] {
    return this.lastResult;
  }
}
