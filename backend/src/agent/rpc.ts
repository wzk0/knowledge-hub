import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { AgentError, parsePiOutput, type AgentRequest, type AgentAnswer } from './provider.ts';

// Loaded explicitly with automatic extension discovery disabled. This bridge has
// no filesystem API for the model. The host validates the whole batch again.
export const extension = `
export default function(pi) {
  pi.registerTool({
    name: "kb_lookup", label: "知识库检索",
    description: "Batch 1–3 independent read-only knowledge operations. Use only when read excerpts are insufficient.",
    parameters: {type:"object", required:["calls"], properties:{
      calls:{type:"array",minItems:1,maxItems:3,items:{
        type:"object",required:["tool"],additionalProperties:false,properties:{
          tool:{type:"string",enum:["list","search","metadata","outline","related","read"]},
          path:{type:"string"},query:{type:"string"},tag:{type:"string"},category:{type:"string"},offset:{type:"integer"}
        }
      }}
    }},
    async execute(id,args,signal,update,ctx) {
      const text = await ctx.ui.input("kb_lookup",JSON.stringify(args),{signal});
      return {content:[{type:"text",text:text || "Unavailable"}],details:{}};
    }
  });
  pi.on("session_start",()=>{ pi.setActiveTools(["kb_lookup"]); });
  pi.on("tool_call", event => event.toolName === "kb_lookup" ? undefined : {block:true,reason:"Unavailable"});
}
`;

export class PiWorker {
  private child: ChildProcessWithoutNullStreams;
  private idle?: NodeJS.Timeout;
  busy = false;
  readonly prompt: string;

  constructor(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, prompt: string, remove: () => void) {
    this.prompt = prompt;
    this.child = spawn(command, args, { cwd, env, detached: true });
    this.child.stderr.resume();
    this.child.stdin.on('error', () => this.stop());
    this.child.stdout.setEncoding('utf8');
    this.child.once('close', () => {
      clearTimeout(this.idle);
      remove();
      void fs.rm(cwd, { recursive: true, force: true }).catch(() => {});
    });
  }

  stop() {
    clearTimeout(this.idle);
    this.busy = true;
    try { if (this.child.pid) process.kill(-this.child.pid, 'SIGKILL'); } catch { this.child.kill('SIGKILL'); }
  }

  run(request: AgentRequest, model: string | null, maxRounds: number): Promise<AgentAnswer> {
    this.busy = true;
    clearTimeout(this.idle);
    const start = Date.now();
    const child = this.child;
    return new Promise((resolve, reject) => {
      let done = false, pending = '', preview = '', bytes = 0, turns = 0, last = 0;
      let final: ReturnType<typeof parsePiOutput> | undefined;
      const send = (message: unknown) => {
        if (!done) child.stdin.write(JSON.stringify(message) + '\n');
      };
      const finish = (error?: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        request.signal?.removeEventListener('abort', cancel);
        child.off('error', failed).off('close', failed);
        child.stdout.off('data', receive);
        if (error || !final?.text.trim() || final.sawError || /<(Bash|command|tool_use|function_call)[\s>]/i.test(final.text)) {
          this.stop();
          reject(error ?? new AgentError('error', 'invalid pi answer'));
          return;
        }
        this.busy = false;
        this.idle = setTimeout(() => this.stop(), 180000).unref();
        resolve({ ...final, provider: 'pi', model, durationMs: Date.now() - start });
      };
      const cancel = () => finish(new AgentError('cancelled', 'cancelled'));
      const failed = () => finish(new AgentError('error', 'pi rpc failed'));
      const timeout = setTimeout(() => finish(new AgentError('timeout', 'pi timeout')), request.timeoutMs);
      let queue = Promise.resolve();
      const handle = async (line: string) => {
        if (done) return;
        const e = JSON.parse(line);
        if (e.type === 'response') {
          if (!e.success || e.data?.cancelled || e.data?.disposition === 'handled') return failed();
          if (e.id === 'reset') send({ id: 'ask', type: 'prompt', message: request.question });
          if (e.id === 'clear') finish();
        } else if (e.type === 'extension_ui_request' && e.method === 'input') {
          if (e.title !== 'kb_lookup' || !request.lookup) return failed();
          const result = await request.lookup(JSON.parse(e.placeholder));
          send({ type: 'extension_ui_response', id: e.id, value: JSON.stringify(result) });
        } else if (e.type === 'turn_start') {
          if (++turns > maxRounds + 1) return failed();
          preview = '';
          final = undefined;
        } else if (e.type === 'message_update' && e.assistantMessageEvent?.type === 'text_delta') {
          preview = (preview + e.assistantMessageEvent.delta).slice(0, Math.min(request.maxOutputChars, 16000));
          if (Date.now() - last > 100 && !/^\s*(?:<|\{|```json)/.test(preview)) {
            last = Date.now();
            request.onProgress?.({ stage: 'writing', characters: Array.from(preview).length, preview });
          }
        } else if (['turn_end','message_end'].includes(e.type) && e.message?.role === 'assistant') {
          final = parsePiOutput(line, request.maxOutputChars);
        } else if (e.type === 'agent_settled') {
          const raw = final?.text.trim().replace(/^```(?:json)?\s*/i, '');
          if (raw?.startsWith('{') && request.lookup && !final?.sawError) {
            const result = await request.lookup(JSON.parse(raw.replace(/\s*```$/, '')));
            send({ id: 'continue', type: 'prompt', message: JSON.stringify(result) });
          } else {
            send({ id: 'clear', type: 'new_session' });
          }
        }
      };
      function receive(chunk: string) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 64 * 1024 * 1024) return failed();
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) if (line.trim()) queue = queue.then(() => handle(line)).catch(finish);
      }
      child.once('error', failed).once('close', failed);
      child.stdout.on('data', receive);
      request.signal?.addEventListener('abort', cancel, { once: true });
      if (request.signal?.aborted) cancel();
      else send({ id: 'reset', type: 'new_session' });
    });
  }
}
