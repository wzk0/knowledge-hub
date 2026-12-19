/**
 * Child process helper. Always uses an argument array (never a shell string),
 * enforces a timeout by killing the whole process group and caps captured
 * output so a chatty process cannot exhaust memory.
 */
import { spawn } from 'node:child_process';

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  stdin?: string;
  onStdout?: (chunk: string) => void;
}

export interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  killed: boolean;
  durationMs: number;
  truncated: boolean;
}

export function runCommand(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  const { cwd, env, timeoutMs = 60_000, maxOutputBytes = 4 * 1024 * 1024, signal } = options;
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let killed = false;

    if (signal?.aborted) {
      resolve({
        code: null,
        signal: 'SIGKILL',
        stdout: '',
        stderr: 'aborted before start',
        timedOut: false,
        killed: true,
        durationMs: 0,
        truncated: false,
      });
      return;
    }

    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env: env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        shell: false,
      });
    } catch (err) {
      resolve({
        code: null,
        signal: null,
        stdout: '',
        stderr: (err as Error).message,
        timedOut: false,
        killed: false,
        durationMs: Date.now() - started,
        truncated: false,
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killed = true;
      killTree(child.pid);
    }, timeoutMs);

    const onAbort = () => {
      killed = true;
      killTree(child.pid);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const append = (chunkContent: string, target: 'out' | 'err') => {
      if (stdout.length + stderr.length > maxOutputBytes) {
        truncated = true;
        return;
      }
      if (target === 'out') {
        stdout += chunkContent;
        options.onStdout?.(chunkContent);
      }
      else stderr += chunkContent;
    };

    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => append(chunk, 'out'));
    child.stderr?.on('data', (chunk: Buffer) => append(chunk.toString('utf8'), 'err'));
    child.on('error', (err) => {
      stderr += `\n${err.message}`;
    });
    if (options.stdin !== undefined) {
      // A provider can exit or be cancelled before consuming the prompt.
      child.stdin?.on('error', () => {});
      child.stdin?.end(options.stdin);
    } else {
      child.stdin?.end();
    }

    const finish = (code: number | null, sig: NodeJS.Signals | null) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({
        code,
        signal: sig,
        stdout: stdout.slice(0, maxOutputBytes),
        stderr: stderr.slice(0, maxOutputBytes),
        timedOut,
        killed,
        durationMs: Date.now() - started,
        truncated,
      });
    };
    child.on('close', finish);
  });
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') process.kill(pid);
    else process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

/** Pipe one command's stdout into another command's stdin. */
export function pipeCommands(
  first: { command: string; args: string[] },
  second: { command: string; args: string[] },
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<{ code: number | null; stderr: string; timedOut: boolean }> {
  const { cwd, env, timeoutMs = 120_000 } = options;
  return new Promise((resolve) => {
    let stderr = '';
    let timedOut = false;
    const a = spawn(first.command, first.args, { cwd, env: env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const b = spawn(second.command, second.args, { cwd, env: env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(a.pid);
      killTree(b.pid);
    }, timeoutMs);
    a.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8').slice(0, 4000);
    });
    b.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8').slice(0, 4000);
    });
    a.stdout?.pipe(b.stdin as NodeJS.WritableStream);
    b.stdout?.resume();
    let closed = 0;
    const done = () => {
      closed += 1;
      if (closed >= 1) {
        clearTimeout(timer);
        resolve({ code: b.exitCode, stderr, timedOut });
      }
    };
    b.on('close', done);
    a.on('error', (err) => {
      stderr += err.message;
      done();
    });
    b.on('error', (err) => {
      stderr += err.message;
      done();
    });
  });
}
