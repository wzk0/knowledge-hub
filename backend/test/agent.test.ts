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
  const script = `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "${opts.version ?? '1.10.0-fake'}"
  exit 0
fi
: > "$FAKE_PI_DUMP"
for a in "$@"; do printf '[ARG]%s[/ARG]' "$a" >> "$FAKE_PI_DUMP"; done
sleep ${(opts.sleepMs ?? 0) / 1000}
printf '%s' "$FAKE_PI_ANSWER"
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
  const args = (await fsp.readFile(dump, 'utf8')).split('[ARG]').filter(Boolean).map((chunk) => chunk.replace('[/ARG]', ''));
  assert.ok(args.includes('--no-tools'), JSON.stringify(args));
  assert.ok(args.includes('--no-extensions'));
  assert.ok(args.includes('--no-session'));
  const systemIndex = args.indexOf('--system-prompt');
  assert.ok(systemIndex >= 0);
  assert.match(args[systemIndex + 1] ?? '', /知识库助手/);
  const prompt = args[args.length - 1] ?? '';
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
  const dir = tempDir('kh-pi-env-');
  const exe = path.join(dir, 'pi');
  const dump = path.join(dir, 'env.txt');
  const event = JSON.stringify({ type: 'turn_end', message: { role: 'assistant', content: [{ type: 'text', text: '结论：无。[来源: README.md]' }], stopReason: 'stop' } });
  await fsp.writeFile(
    exe,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "1.10.0-fake"; exit 0; fi
printenv KH_TEST_SECRET_TOKEN > "${dump}"
printf '%s' "$FAKE_PI_ANSWER"
`,
    { mode: 0o755 },
  );
  chmodSync(exe, 0o755);
  process.env.KH_TEST_SECRET_TOKEN = 'do-not-leak';
  try {
    const fixture = await createFixture({
      config: agentConfig(exe, { FAKE_PI_ANSWER: event }, {
        pi: { executable: exe, timeout: '20s', env: { FAKE_PI_ANSWER: event } },
      }),
    });
    const result = await fixture.runtime.agent.ask({ question: '搜索' });
    assert.equal(result.status, 'ok', result.message ?? '');
    const leaked = await fsp.readFile(dump, 'utf8');
    assert.equal(leaked.trim(), '', 'secret env var must not reach the agent process');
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
  assert.ok(result.fallback);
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
  assert.deepEqual(lines.map(line => line.progress.stage), ['searching', 'reading', 'generating', 'tool', 'writing', 'verifying']);
  assert.equal(lines[2].progress.documents[0].directory, 'Guide');
  assert.equal(lines[4].progress.characters, 2);
  assert.equal(final.result.citations.length, 1);
});
