import { promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveSecret } from '../config/load.ts';
import type { AgentConfig } from '../config/schema.ts';
import { runCommand } from '../core/proc.ts';
import { AgentError, type AgentAnswer, type AgentProvider, type AgentRequest } from './provider.ts';

// Use the Python environment containing Hermes Agent. No interactive CLI,
// profile, plugins from the user's HOME, or native toolsets are needed.
const bridge = `
import contextlib, json, sys, inspect
out = sys.stdout
def stream(delta, *args, **kwargs):
    if isinstance(delta, str) and delta:
        print(json.dumps({"delta":delta}), file=out, flush=True)
with contextlib.redirect_stdout(sys.stderr):
    from run_agent import AIAgent
    req = json.load(sys.stdin)
    agent = AIAgent(
        provider="custom", api_mode="chat_completions", model=req["model"],
        base_url=req["base_url"], api_key=req["key"], enabled_toolsets=[],
        skip_memory=True, skip_context_files=True, skip_background_review=True,
        load_soul_identity=False, quiet_mode=True, save_trajectories=False,
        max_iterations=1,
        **({"stream_delta_callback":stream} if "stream_delta_callback" in inspect.signature(AIAgent).parameters else {}),
    )
    if agent.tools or agent.valid_tool_names:
        raise RuntimeError("Hermes native tools must be disabled")
    if req["probe"]:
        from importlib.metadata import version
        answer = version("hermes-agent")
    else:
        result = agent.run_conversation(user_message=req["question"], system_message=req["system"])
        if result.get("failed") or result.get("error"):
            raise RuntimeError("Hermes request failed")
        answer = result["final_response"]
print(json.dumps(answer))
`;

export class HermesAgentProvider implements AgentProvider {
  readonly name = 'hermes';
  private readonly config: AgentConfig;

  constructor(config: AgentConfig) {
    this.config = config;
  }

  private async invoke(cwd: string, request?: AgentRequest) {
    const { python, model, base_url, api_key_env } = this.config.hermes;
    const key = api_key_env ? resolveSecret(api_key_env) : 'local';
    if (!key) throw new AgentError('unavailable', 'Hermes 模型凭据未配置');
    await fs.mkdir(cwd, { recursive: true, mode: 0o700 });
    let pending = '', preview = '', last = 0;
    const res = await runCommand(python, ['-I', '-c', bridge], {
      cwd, env: { PATH: process.env.PATH, HOME: cwd, HERMES_HOME: path.join(cwd, '.hermes'), LANG: 'C.UTF-8' },
      stdin: JSON.stringify({ model, base_url, key, probe: !request, question: request?.question, system: request?.systemPrompt }),
      onStdout: chunk => {
        if (!request?.onProgress) return;
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          let delta;
          try { delta = JSON.parse(line)?.delta; } catch { continue; }
          if (typeof delta !== 'string') continue;
          preview = (preview + delta).slice(0, Math.min(request.maxOutputChars, 16000));
          if (Date.now() - last > 100 && !/^\s*(?:<|\{|```json)/i.test(preview)) {
            last = Date.now();
            request.onProgress({ stage: 'writing', characters: Array.from(preview).length, preview });
          }
        }
      },
      timeoutMs: request?.timeoutMs ?? 15000, maxOutputBytes: 1024 * 1024, signal: request?.signal,
    });
    if (request?.signal?.aborted) throw new AgentError('cancelled', '已取消');
    if (res.timedOut) throw new AgentError('timeout', 'Hermes 超时');
    if (res.code !== 0 || res.truncated) throw new AgentError('error', 'Hermes 调用失败');
    const text: unknown = JSON.parse(res.stdout.trim().split('\n').at(-1)!);
    if (typeof text !== 'string' || !text.trim()) throw new AgentError('error', 'Hermes 未返回有效文本');
    return { text, durationMs: res.durationMs };
  }

  async detect() {
    const base = this.config.pi.working_directory;
    await fs.mkdir(base, { recursive: true });
    const dir = await fs.mkdtemp(path.join(base, 'hermes-probe-'));
    const info = { provider: this.name, checkedAt: new Date().toISOString() };
    try {
      const { text } = await this.invoke(dir);
      return { ...info, available: true, version: text, reason: null };
    } catch {
      return { ...info, available: false, version: null, reason: 'Hermes 不可用，请检查 Python 环境、模型配置和只读模式。' };
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  async ask(request: AgentRequest): Promise<AgentAnswer> {
    const start = Date.now();
    const history: unknown[] = [];
    // Hermes keeps native toolsets empty. A strict JSON batch is the only
    // control message accepted by the host. All other text is the answer.
    for (;;) {
      const timeoutMs = request.timeoutMs - (Date.now() - start);
      if (timeoutMs <= 0) throw new AgentError('timeout', 'Hermes 超时');
      const { text } = await this.invoke(request.cwd, {
        ...request, timeoutMs,
        question: [request.question, ...history.map(row => JSON.stringify(row))].join('\n'),
      });
      const raw = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      if (raw.startsWith('{')) {
        if (!request.lookup) throw new AgentError('error', 'retrieval unavailable');
        history.push(await request.lookup(JSON.parse(raw)));
        continue;
      }
      return {
        text: text.slice(0, request.maxOutputChars), truncated: text.length > request.maxOutputChars,
        durationMs: Date.now() - start, model: this.config.hermes.model, usage: null, provider: this.name,
      };
    }
  }
}
