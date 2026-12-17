#!/usr/bin/env node
/**
 * Knowledge Hub server entry point.
 *
 *   node dist/index.js [--config path] [--root dir]
 *
 * Signals: SIGINT/SIGTERM graceful shutdown, SIGHUP reload display config.
 */
import { watch } from 'node:fs';
import { Runtime } from './app.ts';
import { ConfigError } from './config/load.ts';

function parseArgs(argv: string[]): { configPath?: string; rootDir?: string } {
  const out: { configPath?: string; rootDir?: string } = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--config' || arg === '-c') out.configPath = argv[++i];
    else if (arg.startsWith('--config=')) out.configPath = arg.slice('--config='.length);
    else if (arg === '--root') out.rootDir = argv[++i];
    else if (arg.startsWith('--root=')) out.rootDir = arg.slice('--root='.length);
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  let runtime: Runtime;
  try {
    runtime = new Runtime({ configPath: args.configPath, rootDir: args.rootDir });
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`\n✖ ${err.message}\n`);
      for (const issue of err.issues) process.stderr.write(`  - ${issue}\n`);
      process.stderr.write('\n');
      process.exit(1);
    }
    throw err;
  }

  const { logger, config } = runtime;
  logger.info('starting Knowledge Hub', {
    version: runtime.version,
    config: runtime.configPath,
    env: config.app.environment,
    spaces: config.spaces.filter((s) => s.enabled).map((s) => s.id),
    search: config.search.enabled,
    agent: config.agent.enabled,
  });

  await runtime.prepareContentRoots();
  try {
    await runtime.startIndex();
  } catch (err) {
    logger.error('index initialisation failed; continuing with an empty index', { error: (err as Error).message });
  }

  let address: { host: string; port: number; url: string };
  try {
    address = await runtime.listen();
  } catch (err) {
    logger.error('failed to bind HTTP server', { host: config.server.host, port: config.server.port, error: (err as Error).message });
    process.exit(1);
  }
  logger.info('listening', { url: `http://${address.url}${config.app.base_path}`, api: config.server.api_prefix });

  await runtime.startBackground();

  if (config.agent.enabled) {
    const detection = await runtime.agent.health();
    logger.info('agent provider', { provider: config.agent.provider, available: detection?.available, version: detection?.version, reason: detection?.reason });
  }
  // Config file watch → hot reload of display-level settings.
  let reloadTimer: NodeJS.Timeout | null = null;
  try {
    const watcher = watch(runtime.configPath, () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => runtime.reloadConfig(), 500);
      reloadTimer.unref?.();
    });
    watcher.unref?.();
  } catch {
    logger.debug('config file watch unavailable');
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    await runtime.shutdown(signal);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGHUP', () => {
    const result = runtime.reloadConfig();
    if (result.reloaded) logger.info('config reloaded from SIGHUP', { requiresRestart: result.requiresRestart });
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled rejection', { error: reason instanceof Error ? reason.message : String(reason) });
  });
  process.on('uncaughtException', (err) => {
    logger.error('uncaught exception', { error: err.message, stack: err.stack?.split('\n').slice(0, 4).join(' | ') });
  });
}

void main();
