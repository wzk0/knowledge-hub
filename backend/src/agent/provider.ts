/**
 * Agent provider abstraction.
 *
 * The business layer talks to `AgentProvider`; only this file knows how to run
 * a concrete CLI. Arguments are always passed as an array (no shell), the child
 * gets a timeout, its process group is killed on cancel, and output is capped.
 */
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { AgentConfig } from '../config/schema.ts';
import { resolveSecret } from '../config/load.ts';
import type { Logger } from '../core/logger.ts';
import { runCommand, type RunResult } from '../core/proc.ts';

export type AgentFailure = 'disabled' | 'unavailable' | 'timeout' | 'cancelled' | 'error';

export interface AgentDetection {
  available: boolean;
  provider: string;
  version: string | null;
  reason: string | null;
  checkedAt: string;
}

export type PiProgress = { stage: 'writing'; characters: number } | { stage: 'tool'; tool: string };

// Consume only completed event lines. Never forward raw model text or tool arguments.
function progressReader(report: (event: PiProgress) => void) {
  let pending = '';
  let characters = 0;
  let lastUpdate = 0;
  return (chunk: string) => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event?.type === 'tool_execution_start' && ['read', 'grep', 'find', 'ls'].includes(event.toolName)) {
        report({ stage: 'tool', tool: event.toolName });
      }
      const delta = event?.assistantMessageEvent;
      if (event?.type !== 'message_update' || delta?.type !== 'text_delta' || typeof delta.delta !== 'string') continue;
      characters += Array.from(delta.delta).length;
      const now = Date.now();
      if (now - lastUpdate < 250) continue;
      lastUpdate = now;
      report({ stage: 'writing', characters });
    }
  };
}

export interface AgentRequest {
  onProgress?: (event: PiProgress) => void;
  /** The user question, already validated/trimmed. */
  question: string;
  /** System prompt (already redacted of secrets). */
  systemPrompt: string;
  /** Retrieved knowledge excerpts rendered as plain text. */
  context: string;
  /** Working directory; when tools are enabled it contains only authorized files. */
  cwd: string;
  timeoutMs: number;
  maxOutputChars: number;
  signal?: AbortSignal;
  /** Optional model override. */
  model?: string;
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
  private readonly config: AgentConfig;
  private readonly logger: Logger;
  private detection: AgentDetection | null = null;

  constructor(config: AgentConfig, logger: Logger) {
    this.config = config;
    this.logger = logger.child('agent/pi');
  }

  private baseArgs(): string[] {
    const pi = this.config.pi;
    const args: string[] = [...pi.args];
    if (pi.no_session) args.push('--no-session');
    if (pi.no_context_files) args.push('--no-context-files');
    if (pi.tools.length === 0) args.push('--no-tools');
    else args.push('--tools', pi.tools.join(','));
    args.push('--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates');
    if (pi.model) {
      if (pi.provider_name) args.push('--provider', pi.provider_name);
      args.push('--model', pi.model);
    }
    args.push(...pi.extra_args);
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
    await fsp.mkdir(request.cwd, { recursive: true });
    const args = [...this.baseArgs(), `--system-prompt`, request.systemPrompt, '--print', '--mode', 'json', request.question];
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
          '--bind', request.cwd, request.cwd,
          '--proc', '/proc',
          '--dev', '/dev',
          '--tmpfs', '/tmp',
          '--chdir', request.cwd,
          ...pi.sandbox.args,
          pi.executable,
          ...args,
        ]
      : args;

    this.logger.info('agent call', { model: pi.model || null, timeoutMs: request.timeoutMs, args: commandArgs.length });
    const res: RunResult = await runCommand(command, commandArgs, {
      cwd: request.cwd,
      env,
      timeoutMs: request.timeoutMs,
      maxOutputBytes: 8 * 1024 * 1024,
      signal: request.signal,
      onStdout: request.onProgress ? progressReader(request.onProgress) : undefined,
    });

    if (request.signal?.aborted) throw new AgentError('cancelled', 'agent request cancelled by client');
    if (res.timedOut) throw new AgentError('timeout', `agent timed out after ${request.timeoutMs}ms`);
    if (res.code !== 0) {
      throw new AgentError('error', `agent exited with code ${res.code}`, res.stderr.slice(0, 500));
    }
    const parsed = parsePiOutput(res.stdout, request.maxOutputChars);
    if (parsed.sawError) {
      throw new AgentError('error', `agent stopped abnormally: ${parsed.sawError}`, res.stderr.slice(0, 500));
    }
    if (/<(Bash|command|tool_use|function_call)[\s>]/i.test(parsed.text)) {
      // A model that starts emitting tool calls is not answering the question;
      // never surface that text to the reader.
      throw new AgentError('error', 'agent attempted a tool call although tools are disabled');
    }
    if (!parsed.text.trim()) {
      throw new AgentError('error', parsed.sawError ? `agent error: ${parsed.sawError}` : 'agent returned an empty answer', res.stderr.slice(0, 500));
    }
    return {
      text: parsed.text,
      provider: this.name,
      model: pi.model || null,
      durationMs: res.durationMs,
      usage: parsed.usage,
      truncated: parsed.truncated,
    };
  }
}

/** Resolve the working directory used for an agent run. */
export function agentWorkdir(base: string, jobId: string): string {
  return path.join(base, jobId);
}
