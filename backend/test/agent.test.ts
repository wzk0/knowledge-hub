import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp, chmodSync } from 'node:fs';
import path from 'node:path';
import { baseConfig, createFixture, tempDir, writeFile } from './helpers.ts';
import { parsePiOutput } from '../src/agent/provider.ts';

/** Fake `pi` CLI: emits the NDJSON event stream the real provider parses. */
async function fakePi(opts: { sleepMs?: number; version?: string } = {}): Promise<{ exe: string; dump: string; env: Record<string, string> }> {
  const dir = tempDir('kh-pi-');
  const exe = path.join(dir, 'pi');
  const dump = path.join(dir, 'args.json');
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('${opts.version ?? '1.10.0-fake'}'); process.exit(0); }
let round, input;
const emit = event => console.log(JSON.stringify(event));
require('node:readline').createInterface({input: process.stdin}).on('line', line => {
  const e = JSON.parse(line);
  if (e.type === 'new_session') {
    round = 0; input = '';
    return emit({type:'response',id:e.id,success:true});
  }
  if (e.type === 'prompt') input = e.message;
  else input += e.value;
  if (/HIDDEN_TEXT|UNSAFE_VALUE/.test(input)) process.exit(2);
  fs.writeFileSync(process.env.FAKE_PI_DUMP, JSON.stringify({ args: process.argv.slice(2), input, pid:process.pid, secret:process.env.KH_TEST_SECRET_TOKEN }));
  setTimeout(() => {
    emit({type:'turn_start'});
    const calls = JSON.parse(process.env.FAKE_PLANS || '[]')[round++];
    if (calls?.length && (!e.value || JSON.parse(e.value).roundsLeft)) {
      return emit({type:'extension_ui_request',method:'input',title:'kb_lookup',id:String(round),placeholder:JSON.stringify({calls})});
    }
    process.stdout.write(process.env.FAKE_PI_ANSWER);
    emit({type:'agent_settled'});
  }, ${opts.sleepMs ?? 0});
});
`;
  await fsp.writeFile(exe, script, { mode: 0o755 });
  chmodSync(exe, 0o755);
  return { exe, dump, env: { FAKE_PI_DUMP: dump } };
}

function agentConfig(exe: string, env: Record<string, string>, overrides: Record<string, unknown> = {}): string {
  return baseConfig({
    space: { name: '演示空间', root: './knowledge/demo' },
    agent: {
      enabled: true,
      provider: 'pi',
      pi: { executable: exe, timeout: '20s', max_output_length: 8000, env },
      knowledge: { max_documents: 5, max_context_chars: 8000 },
      prompt: { system_file: './config/prompts/system.md' },
      ...overrides,
    },
    logging: { level: 'error', console: false, file: false },
  });
}

const EVENT = (text: string) =>
  `${JSON.stringify({
    type: 'turn_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text }],
      usage: { input: 120, output: 40 },
      stopReason: 'stop',
    },
  })}\n`;

test('provider detection reports availability and version', async () => {
  const { exe, env } = await fakePi();
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PI_ANSWER: EVENT('ok') }),
    files: { 'config/prompts/system.md': '你是知识库助手。' },
  });
  const detection = await fixture.runtime.agent.health();
  assert.equal(detection?.available, true);
  assert.match(detection?.version ?? '', /1\.10\.0-fake/);
  await fixture.close();
});

test('agent answers carry verified citations only', async () => {
  const answer = ['结论：查询接口超时时先检查服务是否在线。', '', '依据：', '- 事实: 查询接口超时时检查服务状态 [来源: Guide/01-全文搜索.md#常见异常]', '- 事实: 不存在的内容 [来源: Guide/not-exists.md]', '- 事实: 越权路径 [来源: ../config/config.yaml]'].join('\n');
  const { exe, dump, env } = await fakePi();
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PI_ANSWER: EVENT(answer) }),
    files: { 'config/prompts/system.md': '你是知识库助手，必须给出出处。' },
  });

  const result = await fixture.runtime.agent.ask({ question: '查询接口超时怎么办？' });
  assert.equal(result.status, 'ok', result.message ?? '');
  assert.ok(result.answer?.includes('查询'));
  assert.equal(result.citations.length, 1, JSON.stringify(result.citations));
  assert.equal(result.citations[0]?.path, 'Guide/01-全文搜索.md');
  assert.equal(result.citations[0]?.anchor, '常见异常');
  assert.ok(result.citations[0]?.url.startsWith('/d/'), result.citations[0]?.url);
  assert.ok(result.usedDocuments.length >= 1);

  // The child process received the system prompt, the transcribed question and
  // a tool-free invocation (no filesystem access when tools are not configured).
  const { args, input: prompt } = JSON.parse(await fsp.readFile(dump, 'utf8'));
  assert.ok(!args.some((arg: string) => arg.includes('查询接口超时怎么办？')));
  assert.ok(args.includes('--no-builtin-tools') && args.includes('--no-mcp') && args.includes('rpc'), JSON.stringify(args));
  assert.ok(args.includes('--no-extensions'));
  assert.ok(args.includes('--no-session'));
  const systemIndex = args.indexOf('--system-prompt');
  assert.ok(systemIndex >= 0);
  assert.match(args[systemIndex + 1] ?? '', /知识库助手/);
  assert.ok(prompt.includes('查询接口超时怎么办？'), 'question must be in the prompt');
  assert.ok(prompt.includes('资料片段'), 'retrieved context must be provided to the agent');
  assert.ok(prompt.includes('全文搜索'), 'relevant document text must be in the prompt');
  assert.ok(prompt.includes('不要尝试读取文件'), 'prompt must forbid filesystem access');
  await fixture.close();
});

test('agent timeout degrades to plain search results', async () => {
  const { exe, env } = await fakePi({ sleepMs: 3000 });
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PI_ANSWER: EVENT('too late') }, {
      pi: { executable: exe, timeout: '500ms', env: { ...env, FAKE_PI_ANSWER: EVENT('too late') } },
      default_timeout: '500ms',
    }),
  });
  const started = Date.now();
  const result = await fixture.runtime.agent.ask({ question: '全文搜索是什么？' });
  assert.equal(result.status, 'timeout');
  assert.ok(Date.now() - started < 3000);
  assert.ok(result.fallback && result.fallback.total >= 1);
  assert.match(result.message ?? '', /超时/);
  await fixture.close();
});

test('server secrets are stripped from the agent environment', async () => {
  const { exe, dump, env } = await fakePi();
  const event = EVENT('结论：无。[来源: README.md]');
  process.env.KH_TEST_SECRET_TOKEN = 'do-not-leak';
  try {
    const fixture = await createFixture({
      config: agentConfig(exe, { FAKE_PI_ANSWER: event }, {
        pi: { executable: exe, timeout: '20s', env: { ...env, FAKE_PI_ANSWER: event } },
      }),
    });
    const result = await fixture.runtime.agent.ask({ question: '搜索' });
    assert.equal(result.status, 'ok', result.message ?? '');
    const leaked = await fsp.readFile(dump, 'utf8');
    assert.equal(JSON.parse(leaked).secret, undefined, 'secret env var must not reach the agent process');
    await fixture.close();
  } finally {
    delete process.env.KH_TEST_SECRET_TOKEN;
  }
});

test('agent unavailable is reported, search keeps working', async () => {
  const fixture = await createFixture({
    config: agentConfig('/nonexistent/pi-binary', {}),
  });
  const result = await fixture.runtime.agent.ask({ question: '全文搜索' });
  assert.equal(result.status, 'unavailable');
  assert.ok(result.fallback);
  const search = fixture.runtime.index.query('全文搜索');
  assert.ok(search.total >= 1);
  await fixture.close();
});

test('agent cancellation stops the child process', async () => {
  const { exe, env } = await fakePi({ sleepMs: 5000 });
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PI_ANSWER: EVENT('never') }, {
      pi: { executable: exe, timeout: '30s', env: { ...env, FAKE_PI_ANSWER: EVENT('never') } },
    }),
  });
  const controller = new AbortController();
  const promise = fixture.runtime.agent.ask({ question: '全文搜索', signal: controller.signal });
  setTimeout(() => controller.abort(), 300);
  const result = await promise;
  assert.equal(result.status, 'cancelled');
  await fixture.close();
});

test('agent refuses to run when the space disallows it', async () => {
  const { exe, env } = await fakePi();
  const fixture = await createFixture({
    config: baseConfig({
      space: { name: '演示空间', root: './knowledge/demo', agent: { allowed: false } },
      agent: {
        enabled: true,
        provider: 'pi',
        pi: { executable: exe, timeout: '20s', env: { ...env, FAKE_PI_ANSWER: EVENT('知识库未记录。') } },
        knowledge: { max_documents: 5 },
      },
    }),
    files: { 'config/prompts/system.md': 'prompt' },
  });
  const result = await fixture.runtime.agent.ask({ question: '搜索说明' });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.fallback, null);
  await fixture.close();
});

test('agent answers are cached within the configured TTL', async () => {
  const answer = '结论：需要先启动服务。[来源: README.md]';
  const { exe, env } = await fakePi();
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PI_ANSWER: EVENT(answer) }),
    files: { 'config/prompts/system.md': 'prompt' },
  });
  const first = await fixture.runtime.agent.ask({ question: '启动服务' });
  const second = await fixture.runtime.agent.ask({ question: '启动服务' });
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(second.status, 'ok');
  await fixture.close();
});

test('async jobs can be submitted, polled and cancelled', async () => {
  const { exe, env } = await fakePi({ sleepMs: 2000 });
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PI_ANSWER: EVENT('结论：无。[来源: README.md]') }),
  });
  const { id, token } = fixture.runtime.agent.submit({ question: '启动服务' });
  const job = fixture.runtime.agent.getJob(id);
  assert.ok(job);
  assert.equal(fixture.runtime.agent.cancelJob(id, 'wrong-token'), false);
  assert.equal(fixture.runtime.agent.cancelJob(id, token), true);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(fixture.runtime.agent.getJob(id)?.status, 'cancelled');
  await fixture.close();
});

test('pi NDJSON parsing ignores noise and keeps the last assistant text', () => {
  const stdout = [
    'not json',
    '{"type":"session","version":3}',
    JSON.stringify({ type: 'message_end', message: { role: 'system', content: '' } }),
    JSON.stringify({ type: 'turn_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: '第一段' }], usage: { input: 3, output: 4 } } }),
    JSON.stringify({ type: 'turn_end', message: { role: 'assistant', content: [{ type: 'text', text: '最终答案' }], usage: { input: 5, output: 6 } } }),
  ].join('\n');
  const parsed = parsePiOutput(stdout, 1000);
  assert.equal(parsed.text, '最终答案');
  assert.deepEqual(parsed.usage, { input: 5, output: 6 });
  assert.equal(parsed.truncated, false);
  const truncated = parsePiOutput(stdout, 2);
  assert.equal(truncated.text, '最终');
  assert.equal(truncated.truncated, true);
});

test('writeFile helper is usable for agent fixtures', async () => {
  const dir = tempDir();
  await writeFile(path.join(dir, 'a.txt'), 'x');
  assert.equal(await fsp.readFile(path.join(dir, 'a.txt'), 'utf8'), 'x');
  await fsp.rm(dir, { recursive: true, force: true });
});

test('streamed ask exposes authorized retrieval stages and counts without raw Pi events', async (t) => {
  const { exe, env } = await fakePi();
  const events = [
    { type: 'tool_execution_start', toolName: 'grep', args: { pattern: 'private-arguments' } },
    { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'private-thinking' } },
    { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '输出' } },
  ].map(event => JSON.stringify(event)).join('\n');
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PI_ANSWER: events + '\n' + EVENT('结论：可定位。[来源: Guide/01-全文搜索.md]') }),
  });
  t.after(() => fixture.close());
  const res = await fetch(fixture.url + '/api/v1/agent/ask', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify({ question: '全文搜索' }),
  });
  assert.match(res.headers.get('content-type') ?? '', /ndjson/);
  const data = await res.text();
  assert.doesNotMatch(data, /private-|FAKE_PI|thinking_delta/);
  assert.ok(!data.includes(fixture.root));
  const lines = data.trim().split('\n').map(line => JSON.parse(line));
  const final = lines.pop();
  const progress = lines.map(line => line.progress);
  assert.ok(progress.some(item => item.tool === 'search' && item.target === '全文搜索'));
  assert.ok(progress.some(item => item.tool === 'read' && item.target === 'Guide/01-全文搜索.md'));
  assert.ok(progress.every(item => !item.round));
  assert.deepEqual(progress.slice(-3).map(item => item.stage), ['generating','writing','verifying']);
  assert.equal(progress.at(-2).preview, '输出');
  assert.equal(progress.at(-2).characters, 2);
  assert.equal(final.result.citations.length, 1);
});

test('multi-round tools use the current snapshot, public metadata and only read citations', async t => {
  const { exe, env, dump } = await fakePi();
  const guide = 'Guide/01-全文搜索.md';
  const plans = [
    [{ tool: 'list', path: '' }, { tool: 'metadata', tag: '搜索' }, { tool: 'search', query: '不存在的检索词' }],
    [{ tool: 'outline', path: guide }, { tool: 'related', path: guide }, { tool: 'search', query: '全文搜索' }],
    [{ tool: 'read', path: '../config/config.yaml' }, { tool: 'read', path: '/etc/passwd' }, { tool: 'read', path: 'hidden.md' }],
    [{ tool: 'read', path: 'draft.md' }, { tool: 'read', path: guide }, { tool: 'read', path: 'main/README.md' }],
    [],
  ];
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PLANS: JSON.stringify(plans),
      FAKE_PI_ANSWER: EVENT('建议检查服务。[来源: Guide/01-全文搜索.md] [来源: main/README.md] [来源: ../Guide/01-全文搜索.md]') }),
    files: {
      'knowledge/demo/hidden.md': '---\nhidden: true\ntitle: HIDDEN_TEXT\n---\nHIDDEN_TEXT',
      'knowledge/demo/draft.md': '---\ndraft: true\ntitle: HIDDEN_TEXT\n---\nHIDDEN_TEXT',
      'knowledge/demo/note.md': '---\ntags: [搜索]\npassword: UNSAFE_VALUE\n---\n# 另一篇',
    },
  });
  t.after(fixture.close);
  const trace: any[] = [];
  const result = await fixture.runtime.agent.ask({ question: '查资料', onProgress: step => trace.push(step) });
  assert.equal(result.status, 'ok');
  const tools = trace.filter(step => step.stage === 'tool' && step.round > 0);
  assert.equal(tools.filter(step => step.blocked).length, 5);
  assert.equal(tools.find(step => step.tool === 'metadata').count, 2);
  assert.ok(tools.find(step => step.tool === 'outline').count > 0);
  assert.equal(tools.find(step => step.tool === 'related').count, 1);
  assert.equal(tools.filter(step => step.tool === 'search').length, 2);
  assert.deepEqual(result.citations.map(c => c.path), [guide]);
  assert.deepEqual(result.usedDocuments.map(d => d.path), [guide]);
  assert.doesNotMatch(JSON.stringify(trace), /passwd|config.yaml|hidden.md|draft.md|HIDDEN_TEXT|UNSAFE_VALUE/);
  assert.match(JSON.parse(await fsp.readFile(dump, 'utf8')).input, /查询接口超时/);
});

test('unknown tools and additional arguments never execute or reach the event stream', async t => {
  const { exe, env } = await fakePi();
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PLANS: JSON.stringify([
      [{ tool: 'write', path: 'README.md', text: 'malicious' }],
      [{ tool: 'read', path: 'README.md', space: 'other' }],
    ]), FAKE_PI_ANSWER: EVENT('unexpected') }),
  });
  t.after(fixture.close);
  const steps: any[] = [];
  const result = await fixture.runtime.agent.ask({ question: '越权', onProgress: e => steps.push(e) });
  assert.equal(result.status, 'error');
  assert.ok(!steps.some(e => e.stage === 'tool' && e.round !== 0));
  assert.match(await fsp.readFile(path.join(fixture.root, 'knowledge/demo/README.md'), 'utf8'), /欢迎使用/);
});

test('agent respects the total round and document budgets and rejects symlink swaps', async t => {
  const { exe, env } = await fakePi();
  const plans = [
    [{ tool: 'read', path: 'link.md' }, { tool: 'read', path: 'README.md' }, { tool: 'read', path: 'Guide/01-全文搜索.md' }],
    [{ tool: 'search', query: '全文搜索' }],
  ];
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PLANS: JSON.stringify(plans), FAKE_PI_ANSWER: EVENT('结论 [来源: README.md]') },
      { knowledge: { max_rounds: 1, max_documents: 2, max_context_chars: 2000 } }),
    files: { 'knowledge/demo/link.md': '# 普通文件', 'outside.md': 'UNSAFE_VALUE' },
  });
  t.after(fixture.close);
  const link = path.join(fixture.root, 'knowledge/demo/link.md');
  await fsp.unlink(link);
  await fsp.symlink(path.join(fixture.root, 'outside.md'), link);
  const events: any[] = [];
  const result = await fixture.runtime.agent.ask({ question: '测试', onProgress: e => events.push(e) });
  assert.deepEqual(events.filter(e => e.stage === 'planning').map(e => e.round), [1]);
  assert.equal(events.filter(e => e.blocked).length, 2);
  assert.deepEqual(result.usedDocuments.map(d => d.path), ['README.md']);
});

test('Hermes uses a separate provider and fails closed when the runtime is missing', async t => {
  const fixture = await createFixture({ config: baseConfig({ agent: {
    enabled: true, provider: 'hermes',
    hermes: { python: '/missing/hermes-python', model: 'local', base_url: 'http://localhost:8000/v1' },
  } }) });
  t.after(fixture.close);
  const health = await fixture.runtime.agent.health();
  assert.equal(health?.provider, 'hermes');
  assert.equal(health?.available, false);
  const result = await fixture.runtime.agent.ask({ question: '全文搜索' });
  assert.equal(result.status, 'unavailable');
  assert.ok(result.fallback?.total);
  assert.doesNotMatch(JSON.stringify(health), /hermes-python|8000/);
});

test('Pi reuses the worker but clears both the question and its evidence before the next prompt', async t => {
  const { exe, env, dump } = await fakePi();
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PI_ANSWER: EVENT('已核对。') }),
    files: { 'knowledge/demo/topic.md': '---\ntags: [独有标签]\n---\n# 说明\n第一轮专属原文' },
  });
  t.after(fixture.close);
  const trace: any[] = [];
  const first = await fixture.runtime.agent.ask({ question: '独有标签', onProgress: e => trace.push(e) });
  assert.equal(first.status, 'ok');
  assert.ok(trace.some(e => e.tool === 'metadata' && e.target === '独有标签'));
  assert.ok(trace.some(e => e.tool === 'read' && e.target === 'topic.md'));
  assert.ok(!trace.some(e => e.round > 0));
  const a = JSON.parse(await fsp.readFile(dump, 'utf8'));
  assert.match(a.input, /第一轮专属原文/);
  const second = await fixture.runtime.agent.ask({ question: '全文搜索' });
  assert.equal(second.status, 'ok');
  const b = JSON.parse(await fsp.readFile(dump, 'utf8'));
  assert.equal(a.pid, b.pid);
  assert.doesNotMatch(b.input, /独有标签|第一轮专属原文/);
});

test('an answer with no authorized read is discarded, including its streaming preview', async t => {
  const { exe, env } = await fakePi();
  const preview = JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '无依据' } });
  const fixture = await createFixture({
    config: agentConfig(exe, { ...env, FAKE_PI_ANSWER: preview + '\n' + EVENT('无依据 [来源: README.md]') }),
  });
  t.after(fixture.close);
  const trace: any[] = [];
  const result = await fixture.runtime.agent.ask({ question: 'qzxwvbnm', onProgress: e => trace.push(e) });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.usedDocuments, []);
  assert.deepEqual(result.citations, []);
  assert.doesNotMatch(JSON.stringify([trace, result.answer]), /无依据/);
});
