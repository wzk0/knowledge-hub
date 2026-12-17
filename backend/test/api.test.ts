import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { baseConfig, createFixture, json, writeFile } from './helpers.ts';

test('health and site endpoints expose only public data', async () => {
  const fixture = await createFixture();
  const health = await json(await fetch(`${fixture.url}/api/v1/health`));
  assert.equal(health.ok, true);
  assert.ok(health.version);

  const res = await fetch(`${fixture.url}/api/v1/site`);
  const site = await json(res);
  assert.equal(site.app.name, 'Test Hub');
  assert.equal(site.features.agent, false);
  assert.ok(Array.isArray(site.spaces));
  const raw = JSON.stringify(site);
  assert.ok(!raw.includes(fixture.root), 'server paths must not leak');
  assert.ok(!/token|password|secret/i.test(raw));
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(res.headers.get('content-security-policy')?.includes("default-src 'self'"));
  await fixture.close();
});

test('spaces, tree and documents are served for enabled spaces only', async () => {
  const fixture = await createFixture();
  const spaces = await json(await fetch(`${fixture.url}/api/v1/spaces`));
  assert.equal(spaces.spaces.length, 1);
  assert.equal(spaces.spaces[0].id, 'demo');

  const tree = await json(await fetch(`${fixture.url}/api/v1/spaces/demo/tree`));
  assert.ok(tree.tree.some((node: any) => node.type === 'dir' && node.path === 'HIS'));

  const docRes = await fetch(`${fixture.url}/api/v1/spaces/demo/docs/HIS/01-${encodeURIComponent('门诊收费流程')}.md`);
  assert.equal(docRes.status, 200);
  const doc = await json(docRes);
  assert.equal(doc.doc.title, 'HIS 门诊收费流程');
  assert.match(doc.doc.html, /data-pid=/);
  assert.equal(doc.breadcrumbs[0].type, 'space');
  assert.ok(doc.doc.html.length > 0);
  const etag = docRes.headers.get('etag');
  assert.ok(etag);

  const cached = await fetch(`${fixture.url}/api/v1/spaces/demo/docs/HIS/01-${encodeURIComponent('门诊收费流程')}.md`, {
    headers: { 'if-none-match': etag as string },
  });
  assert.equal(cached.status, 304);

  const unknownSpace = await fetch(`${fixture.url}/api/v1/spaces/nope/tree`);
  assert.equal(unknownSpace.status, 404);
  await fixture.close();
});

test('missing documents and traversal attempts are rejected safely', async () => {
  const fixture = await createFixture();
  const missing = await fetch(`${fixture.url}/api/v1/spaces/demo/docs/nope.md`);
  assert.equal(missing.status, 404);
  const missingBody = await json(missing);
  assert.equal(missingBody.error.code, 'NOT_FOUND');

  for (const attempt of ['../../config/config.yaml', '..%2f..%2fconfig%2fconfig.yaml', '%2e%2e/%2e%2e/etc/passwd', '/etc/passwd']) {
    const res = await fetch(`${fixture.url}/api/v1/spaces/demo/docs/${attempt}`, { redirect: 'manual' });
    assert.ok([400, 404, 403].includes(res.status), `${attempt} -> ${res.status}`);
    const text = await res.text();
    assert.ok(!text.includes('root:'), 'config contents must never be returned');
  }
  await fixture.close();
});

test('search endpoint validates input and returns highlights', async () => {
  const fixture = await createFixture();
  const bad = await fetch(`${fixture.url}/api/v1/search?q=`);
  assert.equal(bad.status, 400);

  const res = await fetch(`${fixture.url}/api/v1/search?q=${encodeURIComponent('收费')}`);
  const data = await json(res);
  assert.ok(data.total >= 1);
  assert.match(data.hits[0].snippet, /<mark>|收费/);
  assert.ok(data.hits[0].url.startsWith('/s/demo/'));

  const disabledSpace = await fetch(`${fixture.url}/api/v1/search?q=${encodeURIComponent('收费')}&space=missing`);
  assert.equal(disabledSpace.status, 404);
  await fixture.close();
});

test('attachments are whitelisted by extension and path', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex');
  const fixture = await createFixture({
    files: {},
  });
  await writeFile(path.join(fixture.root, 'knowledge/demo/images/a.png'), png.toString('binary'));
  await writeFile(path.join(fixture.root, 'knowledge/demo/run.sh'), '#!/bin/sh\necho hi\n');

  const ok = await fetch(`${fixture.url}/api/v1/spaces/demo/attachments/images/a.png`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/png');
  assert.match(ok.headers.get('cache-control') ?? '', /max-age/);

  const shell = await fetch(`${fixture.url}/api/v1/spaces/demo/attachments/run.sh`);
  assert.equal(shell.status, 403);

  const traversal = await fetch(`${fixture.url}/api/v1/spaces/demo/attachments/..%2f..%2fconfig%2fconfig.yaml`);
  assert.ok([400, 403, 404].includes(traversal.status));
  await fixture.close();
});

test('unknown endpoints return JSON 404 and there is no config endpoint', async () => {
  const fixture = await createFixture();
  for (const endpoint of ['/api/v1/config', '/api/v1/admin', '/api/v1/spaces/demo/config', '/api/v1/env']) {
    const res = await fetch(`${fixture.url}${endpoint}`);
    assert.equal(res.status, 404);
    const body = await json(res);
    assert.equal(body.error.code, 'NOT_FOUND');
  }
  await fixture.close();
});

test('agent endpoints degrade gracefully when disabled', async () => {
  const fixture = await createFixture();
  const health = await json(await fetch(`${fixture.url}/api/v1/agent/health`));
  assert.equal(health.enabled, false);
  assert.equal(health.available, false);

  const ask = await fetch(`${fixture.url}/api/v1/agent/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: '门诊收费怎么排查？' }),
  });
  assert.equal(ask.status, 200);
  const result = await json(ask);
  assert.equal(result.status, 'disabled');
  assert.ok(result.fallback, 'disabled agent must return plain search results');
  assert.ok(result.fallback.total >= 1);

  const job = await fetch(`${fixture.url}/api/v1/agent/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: 'x' }),
  });
  assert.equal(job.status, 404);
  await fixture.close();
});

test('API rate limiting can be enabled and returns 429', async () => {
  const fixture = await createFixture({
    config: baseConfig({ api: { rate_limit: { enabled: true, window: '1m', max: 3, agent_max: 1 } } }),
  });
  const statuses: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const res = await fetch(`${fixture.url}/api/v1/spaces`);
    statuses.push(res.status);
  }
  assert.ok(statuses.includes(429), statuses.join(','));
  await fixture.close();
});

test('base_path moves both API and SPA routes', async () => {
  const fixture = await createFixture({
    config: baseConfig({ app: { base_path: '/kb/' } }),
  });
  const site = await fetch(`${fixture.url}/kb/api/v1/site`);
  assert.equal(site.status, 200);
  const away = await fetch(`${fixture.url}/api/v1/site`);
  assert.equal(away.status, 404);

  const doc = await json(await fetch(`${fixture.url}/kb/api/v1/spaces/demo/docs/HIS/01-${encodeURIComponent('门诊收费流程')}.md`));
  assert.ok(doc.doc.html.length > 0);
  await fixture.close();
});

test('sensitive frontend assets never contain server config values', async () => {
  const fixture = await createFixture({ env: { DEMO_TOKEN: 'abc123secret' } });
  const responses = await Promise.all(
    [
      '/api/v1/site',
      '/api/v1/status',
      '/api/v1/spaces',
      '/api/v1/spaces/demo/tree',
      '/api/v1/agent/health',
    ].map(async (endpoint) => {
      const res = await fetch(`${fixture.url}${endpoint}`);
      return `${endpoint}:${await res.text()}`;
    }),
  );
  const joined = responses.join('\n');
  assert.ok(!joined.includes('abc123secret'));
  assert.ok(!joined.includes(fixture.root));
  await fixture.close();
});

test('status endpoint omits git internals but reports index health', async () => {
  const fixture = await createFixture();
  const status = await json(await fetch(`${fixture.url}/api/v1/status`));
  assert.ok(status.index.docs >= 1);
  assert.equal(status.agent.enabled, false);
  assert.ok(!JSON.stringify(status).includes(fixture.root));
  await fixture.close();
});
