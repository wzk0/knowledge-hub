/**
 * Git provider: fetch-only synchronisation with no working tree.
 *
 *  data/git/<space>.git        bare mirror (fetch target)
 *  data/sync/<space>/<ts>/     exported tree (`git archive | tar -x`)
 *  data/sync/<space>/current   symlink swapped atomically after export
 *
 * Because we never check out into a working tree, `git reset --hard` and merge
 * conflicts cannot happen: local edits inside a space are never touched, and a
 * failed export leaves the previously served tree intact.
 */
import { promises as fsp, existsSync } from 'node:fs';
import path from 'node:path';
import type { RawConfig, SpaceConfig } from '../config/schema.ts';
import { resolveSecret } from '../config/load.ts';
import type { Logger } from '../core/logger.ts';
import { pipeCommands, runCommand } from '../core/proc.ts';

export interface GitSpaceStatus {
  spaceId: string;
  branch: string;
  remote: string;
  inProgress: boolean;
  lastAttempt: string | null;
  lastSuccess: string | null;
  lastError: string | null;
  head: string | null;
  files: number | null;
  exportedAt: string | null;
}

export interface SyncOutcome {
  spaceId: string;
  ok: boolean;
  skipped?: string;
  head?: string;
  files?: number;
  error?: string;
  durationMs: number;
  attempts: number;
}

export class GitError extends Error {
  readonly detail?: string;
  constructor(message: string, detail?: string) {
    super(message);
    this.name = 'GitError';
    this.detail = detail;
  }
}

export class GitSync {
  private readonly config: RawConfig;
  private readonly logger: Logger;
  private readonly statuses = new Map<string, GitSpaceStatus>();
  private readonly locks = new Map<string, Promise<SyncOutcome>>();
  private readonly onSynced: (spaceId: string) => Promise<void>;

  constructor(config: RawConfig, logger: Logger, onSynced: (spaceId: string) => Promise<void>) {
    this.config = config;
    this.logger = logger.child('git');
    this.onSynced = onSynced;
  }

  /** Hide credentials that an operator may have embedded in the URL. */
  private safeRemote(remote: string): string {
    return remote.replace(/\/\/[^/@\s]+@/, '//***@');
  }

  status(spaceId?: string): GitSpaceStatus[] {
    const spaces = this.config.spaces.filter((s) => s.git.enabled && (!spaceId || s.id === spaceId));
    return spaces.map((space) => {
      const st = this.statuses.get(space.id);
      return (
        st ?? {
          spaceId: space.id,
          branch: space.git.branch,
          remote: this.safeRemote(space.git.remote),
          inProgress: false,
          lastAttempt: null,
          lastSuccess: null,
          lastError: null,
          head: null,
          files: null,
          exportedAt: null,
        }
      );
    });
  }

  private ensureStatus(space: SpaceConfig): GitSpaceStatus {
    let st = this.statuses.get(space.id);
    if (!st) {
      st = {
        spaceId: space.id,
        branch: space.git.branch,
        remote: this.safeRemote(space.git.remote),
        inProgress: false,
        lastAttempt: null,
        lastSuccess: null,
        lastError: null,
        head: null,
        files: null,
        exportedAt: null,
      };
      this.statuses.set(space.id, st);
    }
    return st;
  }

  /** On startup: point the content root at the last successful export, if any. */
  async restoreRoots(): Promise<void> {
    for (const space of this.config.spaces) {
      if (!space.git.enabled || !space.enabled) continue;
      const current = this.currentPath(space);
      if (existsSync(current)) {
        this.ensureStatus(space).exportedAt = (await fsp.stat(current)).mtime.toISOString();
        this.logger.info('using previous git export as content root', { space: space.id, current });
      }
    }
  }

  currentPath(space: SpaceConfig): string {
    return path.join(this.config.storage.data_dir, 'sync', space.id, 'current');
  }

  repoPath(space: SpaceConfig): string {
    return space.git.local_dir;
  }

  /** Per-space mutex: concurrent syncs of the same space share one run. */
  syncSpace(spaceId: string, opts: { reason?: string } = {}): Promise<SyncOutcome> {
    const existing = this.locks.get(spaceId);
    if (existing) return existing;
    const task = this.doIso(spaceId, opts).finally(() => this.locks.delete(spaceId));
    this.locks.set(spaceId, task);
    return task;
  }

  private async doIso(spaceId: string, opts: { reason?: string }): Promise<SyncOutcome> {
    const started = Date.now();
    const space = this.config.spaces.find((s) => s.id === spaceId);
    if (!space) return { spaceId, ok: false, error: 'unknown space', durationMs: 0, attempts: 0 };
    if (!this.config.git.enabled) return { spaceId, ok: false, skipped: 'git disabled globally', durationMs: 0, attempts: 0 };
    if (!space.git.enabled) return { spaceId, ok: false, skipped: 'git disabled for this space', durationMs: 0, attempts: 0 };
    if (!space.git.remote) return { spaceId, ok: false, error: 'git.remote is empty', durationMs: 0, attempts: 0 };

    const st = this.ensureStatus(space);
    st.inProgress = true;
    st.lastAttempt = new Date().toISOString();
    this.logger.info('git sync start', { space: spaceId, reason: opts.reason ?? 'manual', remote: st.remote });

    const maxAttempts = Math.max(1, this.config.git.network_retries + 1);
    let lastError = '';
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.ensureRepo(space);
        const head = await this.fetch(space);
        const exported = await this.exportTree(space, head);
        st.head = head;
        st.files = exported.files;
        st.lastSuccess = new Date().toISOString();
        st.lastError = null;
        st.exportedAt = st.lastSuccess;
        st.inProgress = false;
        const durationMs = Date.now() - started;
        this.logger.info('git sync ok', { space: spaceId, head: head.slice(0, 12), files: exported.files, durationMs, attempt });
        if (this.config.git.update_index_after_fetch) {
          try {
            await this.onSynced(spaceId);
          } catch (err) {
            this.logger.warn('post-sync index update failed', { space: spaceId, error: (err as Error).message });
          }
        }
        return { spaceId, ok: true, head, files: exported.files, durationMs, attempts: attempt };
      } catch (err) {
        lastError = (err as Error).message;
        this.logger.warn('git sync attempt failed', { space: spaceId, attempt, maxAttempts, error: lastError });
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, this.config.git.retry_backoff));
        }
      }
    }

    st.inProgress = false;
    st.lastError = lastError;
    return { spaceId, ok: false, error: lastError, durationMs: Date.now() - started, attempts: maxAttempts };
  }

  async syncAll(): Promise<SyncOutcome[]> {
    const spaces = this.config.spaces.filter((s) => s.git.enabled && s.enabled);
    const results: SyncOutcome[] = [];
    const limit = Math.max(1, this.config.git.concurrency);
    const queue = [...spaces];
    const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (;;) {
        const space = queue.shift();
        if (!space) return;
        results.push(await this.syncSpace(space.id, { reason: 'scheduled' }));
      }
    });
    await Promise.all(workers);
    return results;
  }

  private authEnv(space: SpaceConfig, askpassDir: string): Promise<NodeJS.ProcessEnv> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      LC_ALL: 'C',
    };
    if (space.git.auth.type === 'token') {
      const token = resolveSecret(space.git.auth.token_env);
      if (!token) throw new GitError(`environment variable ${space.git.auth.token_env} is not set`);
      const askpass = path.join(askpassDir, 'askpass.sh');
      return fsp
        .mkdir(askpassDir, { recursive: true })
        .then(() => fsp.writeFile(askpass, '#!/bin/sh\ncase "$1" in *sername*) printf "%s\\n" "${KH_GIT_USERNAME:-x-access-token}";; *) printf "%s\\n" "$KH_GIT_TOKEN";; esac\n', { mode: 0o700 }))
        .then(() => {
          env.GIT_ASKPASS = askpass;
          env.KH_GIT_TOKEN = token;
          env.KH_GIT_USERNAME = space.git.auth.username || 'x-access-token';
          return env;
        });
    }
    if (space.git.auth.type === 'ssh') {
      const knownHosts = space.git.auth.known_hosts_path || path.join(askpassDir, 'known_hosts');
      env.GIT_SSH_COMMAND = [
        'ssh',
        '-i',
        space.git.auth.ssh_key_path,
        '-o',
        'IdentitiesOnly=yes',
        '-o',
        'BatchMode=yes',
        '-o',
        'StrictHostKeyChecking=accept-new',
        '-o',
        `UserKnownHostsFile=${knownHosts}`,
      ].join(' ');
    }
    return Promise.resolve(env);
  }

  private async ensureRepo(space: SpaceConfig): Promise<void> {
    const repo = this.repoPath(space);
    if (existsSync(path.join(repo, 'HEAD'))) return;
    await fsp.mkdir(path.dirname(repo), { recursive: true });
    const tmp = `${repo}.tmp`;
    await fsp.rm(tmp, { recursive: true, force: true });
    const env = await this.authEnv(space, path.join(this.config.storage.temp_dir, 'git-auth', space.id));
    const args = ['clone', '--bare', '--no-tags', '--quiet', '--branch', space.git.branch, space.git.remote, tmp];
    const res = await runCommand(this.config.git.executable, args, {
      env,
      timeoutMs: this.config.git.fetch_timeout,
      maxOutputBytes: 256 * 1024,
    });
    if (res.code !== 0) {
      await fsp.rm(tmp, { recursive: true, force: true });
      throw new GitError('git clone failed', redact(res.stderr));
    }
    await fsp.rename(tmp, repo);
    if (space.git.lfs) {
      const lfs = await runCommand(this.config.git.executable, ['lfs', 'version'], { env, timeoutMs: 20_000 });
      if (lfs.code !== 0) this.logger.warn('git lfs requested but not available', { space: space.id });
    }
  }

  private async fetch(space: SpaceConfig): Promise<string> {
    const repo = this.repoPath(space);
    const env = await this.authEnv(space, path.join(this.config.storage.temp_dir, 'git-auth', space.id));
    const fetch = await runCommand(
      this.config.git.executable,
      ['-C', repo, 'fetch', '--prune', '--no-tags', '--quiet', 'origin', `+refs/heads/${space.git.branch}:refs/heads/${space.git.branch}`],
      { env, timeoutMs: this.config.git.fetch_timeout, maxOutputBytes: 256 * 1024 },
    );
    if (fetch.code !== 0) throw new GitError('git fetch failed', redact(fetch.stderr || fetch.stdout));

    const rev = await runCommand(this.config.git.executable, ['-C', repo, 'rev-parse', `refs/heads/${space.git.branch}^{commit}`], {
      env,
      timeoutMs: 30_000,
    });
    if (rev.code !== 0) throw new GitError(`branch ${space.git.branch} not found after fetch`, redact(rev.stderr));
    return rev.stdout.trim();
  }

  private async exportTree(space: SpaceConfig, head: string): Promise<{ files: number; dir: string }> {
    const baseDir = path.join(this.config.storage.data_dir, 'sync', space.id);
    await fsp.mkdir(baseDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = path.join(baseDir, stamp);
    await fsp.mkdir(target, { recursive: true });

    const repo = this.repoPath(space);
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    const res = await pipeCommands(
      { command: this.config.git.executable, args: ['-C', repo, 'archive', '--format=tar', head] },
      { command: 'tar', args: ['-x', '-f', '-', '-C', target] },
      { timeoutMs: this.config.git.fetch_timeout, env },
    );
    if (res.code !== 0) {
      await fsp.rm(target, { recursive: true, force: true });
      throw new GitError('git archive export failed', redact(res.stderr));
    }

    // Defensive: no symlinks escape into the served tree, no .git directories.
    const files = await sanitizeExport(target, this.logger, space.id);
    await this.swapCurrent(baseDir, target);
    await this.pruneExports(baseDir, target);
    return { files, dir: target };
  }

  private async swapCurrent(baseDir: string, target: string): Promise<void> {
    const current = path.join(baseDir, 'current');
    const tmpLink = path.join(baseDir, `.current-${Date.now()}`);
    await fsp.symlink(target, tmpLink);
    await fsp.rename(tmpLink, current);
  }

  private async pruneExports(baseDir: string, keep: string): Promise<void> {
    const entries = await fsp.readdir(baseDir).catch(() => [] as string[]);
    const dirs = entries.filter((e) => !e.startsWith('.') && e !== 'current' && path.join(baseDir, e) !== keep);
    const stat = await Promise.all(
      dirs.map(async (d) => ({ d, t: (await fsp.stat(path.join(baseDir, d)).catch(() => null))?.mtimeMs ?? 0 })),
    );
    stat.sort((a, b) => b.t - a.t);
    const allowed = this.config.git.keep_exports;
    for (const { d } of stat.slice(allowed)) {
      await fsp.rm(path.join(baseDir, d), { recursive: true, force: true });
    }
  }

  /** Last commit info for diagnostics (`git log -1` on the bare mirror). */
  async headInfo(spaceId: string): Promise<{ head: string; subject: string; date: string } | null> {
    const space = this.config.spaces.find((s) => s.id === spaceId);
    if (!space?.git.enabled) return null;
    const repo = this.repoPath(space);
    const st = this.statuses.get(spaceId);
    const ref = st?.head ?? `refs/heads/${space.git.branch}`;
    const res = await runCommand(this.config.git.executable, ['-C', repo, 'log', '-1', '--format=%H%x09%s%x09%cI', ref], { timeoutMs: 20_000 });
    if (res.code !== 0) return null;
    const [head = '', subject = '', date = ''] = res.stdout.trim().split('\t');
    return { head, subject, date };
  }
}

function redact(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,})\b/g, '***')
    .replace(/\/\/[^/@\s]+@/g, '//***@')
    .slice(0, 2000);
}

async function sanitizeExport(root: string, logger: Logger, spaceId: string): Promise<number> {
  let files = 0;
  const walk = async (dir: string): Promise<void> => {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        logger.warn('removed symlink from git export', { space: spaceId, path: path.relative(root, abs) });
        await fsp.rm(abs, { force: true });
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === '.git') {
          await fsp.rm(abs, { recursive: true, force: true });
          continue;
        }
        await walk(abs);
        continue;
      }
      files += 1;
    }
  };
  await walk(root);
  return files;
}
