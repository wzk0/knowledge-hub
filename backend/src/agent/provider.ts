/**
 * Agent provider abstraction.
 *
 * The business layer talks to `AgentProvider`; provider implementations know how to run
 * a concrete CLI. Arguments are always passed as an array (no shell), the child
 * gets a timeout, its process group is killed on cancel, and output is capped.
 */
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { AgentConfig } from '../config/schema.ts';
import { resolveSecret } from '../config/load.ts';
import type { Logger } from '../core/logger.ts';
import { PiWorker, extension } from './rpc.ts';
import { runCommand } from '../core/proc.ts';

export type AgentFailure = 'disabled' | 'unavailable' | 'timeout' | 'cancelled' | 'error';

export interface AgentDetection {
  available: boolean;
  provider: string;
  version: string | null;
  reason: string | null;
  checkedAt: string;
}

export type WritingProgress = { stage: 'writing'; characters: number; preview?: string };

export interface AgentRequest {
  lookup?: (payload: unknown) => Promise<{ results: unknown[]; remaining: number; roundsLeft: number }>;
  onProgress?: (event: WritingProgress) => void;
  /** The user question, already validated/trimmed. */
  question: string;
  /** System prompt (already redacted of secrets). */
  systemPrompt: string;
  /** Empty, request-scoped working directory. */
  cwd: string;
  timeoutMs: number;
  maxOutputChars: number;
  signal?: AbortSignal;
}

export interface AgentAnswer {
  text: string;
  provider: string;
  model: string | null;
  durationMs: number;
  usage: { input: number; output: number } | null;
  truncated: boolean;
}

export interface AgentProvider {
  readonly name: string;
  close?(): void;
  detect(): Promise<AgentDetection>;
  ask(request: AgentRequest): Promise<AgentAnswer>;
}

export class AgentError extends Error {
  readonly kind: AgentFailure;
  readonly detail?: string;
  constructor(kind: AgentFailure, message: string, detail?: string) {
    super(message);
    this.name = 'AgentError';
    this.kind = kind;
    this.detail = detail;
  }
}

/** Extracts assistant text from pi's NDJSON event stream. */
export function parsePiOutput(stdout: string, maxChars: number): { text: string; usage: { input: number; output: number } | null; truncated: boolean; sawError: string | null } {
  let text = '';
  let usage: { input: number; output: number } | null = null;
  let sawError: string | null = null;
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let event: any;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (event.type === 'turn_end' || event.type === 'message_end') {
      const message = event.message;
      if (message?.role === 'assistant' && Array.isArray(message.content)) {
        const parts = message.content.filter((c: any) => c?.type === 'text').map((c: any) => String(c.text ?? ''));
        if (parts.length) text = parts.join('\n');
        if (message.usage) {
          usage = { input: Number(message.usage.input ?? 0), output: Number(message.usage.output ?? 0) };
        }
        if (message.stopReason && !['stop', 'end_turn', 'length'].includes(message.stopReason)) {
          sawError = sawError ?? String(message.stopReason);
        }
      }
    }
    if (event.type === 'error' && event.error) sawError = String(event.error?.message ?? event.error);
  }
  const truncated = text.length > maxChars;
  return { text: truncated ? text.slice(0, maxChars) : text, usage, truncated, sawError };
}

export class PiAgentProvider implements AgentProvider {
  readonly name = 'pi';
  private workers = new Set<PiWorker>();
  close() { for (const worker of this.workers) worker.stop(); }
  private readonly config: AgentConfig;
  private readonly logger: Logger;
  private detection: AgentDetection | null = null;

  constructor(config: AgentConfig, logger: Logger) {
    this.config = config;
    this.logger = logger.child('agent/pi');
  }

  private baseArgs(): string[] {
    const pi = this.config.pi;
    const args = ['--no-session', '--no-context-files', '--no-builtin-tools', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates'];
    if (pi.model) {
      if (pi.provider_name) args.push('--provider', pi.provider_name);
      args.push('--model', pi.model);
    }
    return args;
  }

  async detect(): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString();
    if (!this.config.enabled) {
      this.detection = { available: false, provider: this.name, version: null, reason: 'agent disabled in config', checkedAt };
      return this.detection;
    }
    const res = await runCommand(this.config.pi.executable, ['--version'], { timeoutMs: 15_000, maxOutputBytes: 4096 });
    const version = res.code === 0 ? (res.stdout.trim().split('\n').pop() ?? '').trim() || null : null;
    if (res.code !== 0) {
      const reason = res.stderr.trim().split('\n')[0] || res.stdout.trim().split('\n')[0] || `executable exited with code ${res.code}`;
      this.detection = { available: false, provider: this.name, version: null, reason, checkedAt };
      return this.detection;
    }
    this.detection = { available: true, provider: this.name, version, reason: null, checkedAt };
    return this.detection;
  }

  cachedDetection(): AgentDetection | null {
    return this.detection;
  }

  async ask(request: AgentRequest): Promise<AgentAnswer> {
    if (request.signal?.aborted) throw new AgentError('cancelled', 'agent request cancelled before start');
    const pi = this.config.pi;
    for (const worker of this.workers) {
      if (worker.busy) continue;
      if (worker.prompt === request.systemPrompt)
        return worker.run(request, pi.model || null, this.config.knowledge.max_rounds);
      worker.stop();
    }
    await fsp.mkdir(pi.working_directory, { recursive: true });
    const cwd = await fsp.mkdtemp(path.join(pi.working_directory, 'rpc-'));
    const file = path.join(cwd, 'lookup.mjs');
    await fsp.writeFile(file, extension, { mode: 0o600 });
    const args = [...this.baseArgs(), '--system-prompt', request.systemPrompt, '--mode', 'rpc', '-e', file];
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...pi.env,
      PI_OFFLINE: '1',
      CI: '1',
      NO_COLOR: '1',
    };
    delete env.KH_CONFIG;
    delete env.KH_CONFIG_PATH;
    // Do not hand server credentials (git tokens, unrelated API keys) to the
    // model subprocess. Values explicitly configured in agent.pi.env are kept.
    for (const key of Object.keys(env)) {
      if (/(token|secret|password|passwd|credential|api[_-]?key)/i.test(key) && !Object.prototype.hasOwnProperty.call(pi.env, key)) {
        delete env[key];
      }
    }
    const apiKey = pi.api_key_env ? resolveSecret(pi.api_key_env) : undefined;
    if (apiKey && pi.provider_name) {
      // pi resolves keys from provider-specific env vars; document the naming
      // rule in docs/AGENT.md and keep the value out of argv.
      env[`${pi.provider_name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`] = apiKey;
      env.AGENT_API_KEY = apiKey;
    }

    const command = pi.sandbox.enabled ? pi.sandbox.command : pi.executable;
    const commandArgs = pi.sandbox.enabled
      ? [
          '--unshare-all',
          '--die-with-parent',
          '--ro-bind', '/usr', '/usr',
          '--ro-bind', '/lib', '/lib',
          '--ro-bind', '/lib64', '/lib64',
          '--ro-bind', '/bin', '/bin',
          '--proc', '/proc',
          '--dev', '/dev',
          '--tmpfs', '/tmp',
          '--ro-bind', cwd, cwd,
          '--chdir', cwd,
          ...pi.sandbox.args,
          pi.executable,
          ...args,
        ]
      : args;

    this.logger.info('agent call', { model: pi.model || null, timeoutMs: request.timeoutMs, args: commandArgs.length });
    const worker = new PiWorker(command, commandArgs, cwd, env, request.systemPrompt, () => this.workers.delete(worker));
    this.workers.add(worker);
    return worker.run(request, pi.model || null, this.config.knowledge.max_rounds);
  }
}

/** Resolve the working directory used for an agent run. */
export function agentWorkdir(base: string, jobId: string): string {
  return path.join(base, jobId);
}
