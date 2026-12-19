/**
 * Application assembly: configuration → services → HTTP server.
 *
 * Hot reload scope is intentionally narrow (display, headers, log level, rate
 * limits). Anything that changes runtime structure (listeners, storage paths,
 * agent executable, git remotes, Markdown pipeline) requires a restart; the
 * reload path reports exactly which fields forced that.
 */
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import path from 'node:path';
import express from 'express';
import type { Express } from 'express';
import type { RawConfig } from './config/schema.ts';
import { loadConfig, ConfigError, type LoadedConfig } from './config/load.ts';
import { createLogger, type Logger } from './core/logger.ts';
import { ContentService } from './content/service.ts';
import { SearchIndex } from './search/index.ts';
import { Indexer } from './state/indexer.ts';
import { GitSync } from './git/provider.ts';
import { AgentService } from './agent/service.ts';
import { Scheduler } from './scheduler/scheduler.ts';
import { buildApiRouter } from './api/routes.ts';
import { attachStaticSite } from './api/static.ts';
import { errorHandler } from './api/http.ts';

export const VERSION = readVersion();

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Fields whose change cannot be applied without restarting the process. */
const RESTART_REQUIRED: string[] = ['server', 'storage', 'spaces', 'markdown', 'agent', 'git', 'scheduler', 'api.cors_origins', 'runtime', 'backup', 'performance'];

export interface RuntimeOptions {
  configPath?: string;
  rootDir?: string;
  env?: NodeJS.ProcessEnv;
  /** Injected logger for tests. */
  logger?: Logger;
}

export class Runtime {
  loaded: LoadedConfig;
  readonly rootDir: string;
  readonly configPath: string;
  readonly logger: Logger;
  readonly content: ContentService;
  readonly index: SearchIndex;
  readonly indexer: Indexer;
  readonly git: GitSync;
  readonly agent: AgentService;
  readonly scheduler: Scheduler;
  readonly startedAt = Date.now();
  readonly version = VERSION;
  server: Server | null = null;

  constructor(options: RuntimeOptions = {}) {
    this.loaded = loadConfig(options.configPath, { env: options.env, rootDir: options.rootDir });
    this.rootDir = this.loaded.rootDir;
    this.configPath = this.loaded.configPath;
    this.logger = options.logger ?? createLogger(this.loaded.config.logging, this.loaded.config.security.redact_patterns);
    for (const warning of this.loaded.warnings) this.logger.warn(`config: ${warning}`);
    for (const key of this.loaded.unknownKeys) this.logger.warn(`config: unknown key "${key}" ignored`);

    this.content = new ContentService(this.config, this.logger);
    this.index = new SearchIndex(this.config, this.logger);
    this.indexer = new Indexer(this.config, this.loaded.hash, this.logger, this.content, this.index);
    this.git = new GitSync(this.config, this.logger, async (spaceId) => {
      const space = this.config.spaces.find((s) => s.id === spaceId);
      // The export path is a stable symlink, so pointing the content root at it
      // once is enough; it always resolves to the newest successful export.
      if (space) this.content.setRootOverride(spaceId, this.git.currentPath(space));
      await this.indexer.syncSpace(spaceId, { force: true });
    });
    this.agent = new AgentService(this.config, this.logger, this.content, this.index);
    this.scheduler = new Scheduler(this.config, this.logger, this.git, this.indexer);
  }

  get config(): RawConfig {
    return this.loaded.config;
  }

  /** Point content roots at git exports when a sync has happened before. */
  async prepareContentRoots(): Promise<void> {
    for (const space of this.config.spaces) {
      if (!space.git.enabled) continue;
      const current = this.git.currentPath(space);
      try {
        const { existsSync } = await import('node:fs');
        if (existsSync(current)) this.content.setRootOverride(space.id, current);
      } catch {
        /* ignore */
      }
    }
  }

  async startIndex(): Promise<void> {
    if (!this.config.search.index.rebuild_on_start) await this.indexer.loadSnapshot();
    // Snapshot or not, the incremental scan is cheap and catches edits made
    // while the service was stopped.
    await this.indexer.syncAll();
    this.indexer.watch();
  }

  createApp(): Express {
    const app = express();
    const server = this.config.server;
    app.disable('x-powered-by');
    if (server.trust_proxy) app.set('trust proxy', 1);
    app.use(buildApiRouter(this));
    attachStaticSite(app, this);
    app.use(errorHandler(this.logger));
    return app;
  }

  async listen(): Promise<{ host: string; port: number; url: string }> {
    const app = this.createApp();
    const { host, port } = this.config.server;
    const server = createHttpServer(app);
    server.requestTimeout = this.config.server.request_timeout;
    server.headersTimeout = Math.max(5000, this.config.server.request_timeout);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve());
    });
    this.server = server;
    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    return { host, port: actualPort, url: `${host.includes(':') ? `[${host}]` : host}:${actualPort}` };
  }

  async startBackground(): Promise<void> {
    if (this.config.scheduler.enabled) this.scheduler.start();
  }

  /** Reload only what can change safely at runtime. Returns what needs a restart. */
  reloadConfig(): { reloaded: boolean; requiresRestart: string[]; warnings: string[] } {
    let next: LoadedConfig;
    try {
      next = loadConfig(this.configPath, { rootDir: this.rootDir });
    } catch (err) {
      const issues = err instanceof ConfigError ? err.issues : [(err as Error).message];
      this.logger.error('config reload failed, keeping previous configuration', { issues });
      return { reloaded: false, requiresRestart: [], warnings: issues };
    }
    const requiresRestart = RESTART_REQUIRED.filter((section) => {
      const a = (this.config as Record<string, unknown>)[section.split('.')[0] as string];
      const b = (next.config as Record<string, unknown>)[section.split('.')[0] as string];
      return JSON.stringify(a) !== JSON.stringify(b);
    });
    if (requiresRestart.length > 0) {
      this.logger.warn('configuration changed in sections that require a restart', { sections: requiresRestart });
    }
    this.loaded = next;
    this.logger.setLevel(next.config.logging.level);
    this.logger.info('configuration reloaded', { requiresRestart, hash: next.hash });
    return { reloaded: true, requiresRestart, warnings: next.warnings };
  }

  async shutdown(reason: string): Promise<void> {
    this.agent.close();
    this.logger.info('shutting down', { reason });
    this.scheduler.stop();
    await this.indexer.stop().catch(() => undefined);
    if (this.server) {
      const timeout = this.config.server.graceful_shutdown_timeout;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeout);
        this.server?.close(() => {
          clearTimeout(timer);
          resolve();
        });
        this.server?.closeIdleConnections?.();
      });
    }
  }

  status(): Record<string, unknown> {
    const agent = this.agent.stats;
    const sync = this.git.status();
    return {
      version: this.version,
      environment: this.config.app.environment,
      startedAt: new Date(this.startedAt).toISOString(),
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      config: { path: path.basename(this.configPath), hash: this.loaded.hash, warnings: this.loaded.warnings.length },
      search: { enabled: this.config.search.enabled, ...this.indexer.stats },
      agent: {
        enabled: this.config.agent.enabled,
        provider: this.config.agent.provider,
        available: agent.detection?.available ?? false,
        version: agent.detection?.version ?? null,
        reason: agent.detection?.reason ?? null,
        running: agent.running,
        queued: agent.queued,
      },
      git: { enabled: this.config.git.enabled, spaces: sync },
      scheduler: { enabled: this.config.scheduler.enabled, recentTasks: this.scheduler.recentTasks.slice(0, 10) },
    };
  }
}
