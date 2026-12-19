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
  assert.equal(site.space.name, '演示空间');
  const raw = JSON.stringify(site);
  assert.ok(!raw.includes(fixture.root), 'server paths must not leak');
  assert.ok(!/token|password|secret/i.test(raw));
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(res.headers.get('content-security-policy')?.includes("default-src 'self'"));
  await fixture.close();
});

test('space info, tree and documents are served', async () => {
  const fixture = await createFixture();
  const spaceInfo = await json(await fetch(`${fixture.url}/api/v1/space`));
  assert.equal(spaceInfo.space.name, '演示空间');
  assert.equal(spaceInfo.space.docs, 2);

  const tree = await json(await fetch(`${fixture.url}/api/v1/tree`));
  assert.ok(tree.tree.some((node: any) => node.type === 'dir' && node.path === 'Guide'));

  const docRes = await fetch(`${fixture.url}/api/v1/docs/Guide/01-${encodeURIComponent('全文搜索')}.md`);
  assert.equal(docRes.status, 200);
  const doc = await json(docRes);
  assert.equal(doc.doc.title, 'Guide 全文搜索');
  assert.match(doc.doc.html, /data-pid=/);
  assert.equal(doc.breadcrumbs[0].type, 'space');
  assert.ok(doc.doc.html.length > 0);
  const etag = docRes.headers.get('etag');
  assert.ok(etag);

  const cached = await fetch(`${fixture.url}/api/v1/docs/Guide/01-${encodeURIComponent('全文搜索')}.md`, {
    headers: { 'if-none-match': etag as string },
  });
  assert.equal(cached.status, 304);

  await fixture.close();
});

test('missing documents and traversal attempts are rejected safely', async () => {
  const fixture = await createFixture();
  const missing = await fetch(`${fixture.url}/api/v1/docs/nope.md`);
  assert.equal(missing.status, 404);
  const missingBody = await json(missing);
  assert.equal(missingBody.error.code, 'NOT_FOUND');

  for (const attempt of ['../../config/config.yaml', '..%2f..%2fconfig%2fconfig.yaml', '%2e%2e/%2e%2e/etc/passwd', '/etc/passwd']) {
    const res = await fetch(`${fixture.url}/api/v1/docs/${attempt}`, { redirect: 'manual' });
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

  const res = await fetch(`${fixture.url}/api/v1/search?q=${encodeURIComponent('搜索')}`);
  const data = await json(res);
  assert.ok(data.total >= 1);
  assert.match(data.hits[0].snippet, /<mark>|搜索/);
  assert.ok(data.hits[0].url.startsWith('/d/'), data.hits[0].url);

  await fixture.close();
});

test('attachments are whitelisted by extension and path', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex');
  const fixture = await createFixture({
    files: {},
  });
  await writeFile(path.join(fixture.root, 'knowledge/demo/images/a.png'), png.toString('binary'));
  await writeFile(path.join(fixture.root, 'knowledge/demo/run.sh'), '#!/bin/sh\necho hi\n');

  const ok = await fetch(`${fixture.url}/api/v1/attachments/images/a.png`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/png');
  assert.match(ok.headers.get('cache-control') ?? '', /max-age/);

  const shell = await fetch(`${fixture.url}/api/v1/attachments/run.sh`);
  assert.equal(shell.status, 403);

  const traversal = await fetch(`${fixture.url}/api/v1/attachments/..%2f..%2fconfig%2fconfig.yaml`);
  assert.ok([400, 403, 404].includes(traversal.status));
  await fixture.close();
});

test('unknown endpoints return JSON 404 and there is no config endpoint', async () => {
  const fixture = await createFixture();
  for (const endpoint of ['/api/v1/config', '/api/v1/admin', '/api/v1/config', '/api/v1/env']) {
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
    body: JSON.stringify({ question: '全文搜索无结果怎么排查？' }),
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
    const res = await fetch(`${fixture.url}/api/v1/space`);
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

  const doc = await json(await fetch(`${fixture.url}/kb/api/v1/docs/Guide/01-${encodeURIComponent('全文搜索')}.md`));
  assert.ok(doc.doc.html.length > 0);
  await fixture.close();
});

test('sensitive frontend assets never contain server config values', async () => {
  const fixture = await createFixture({ env: { DEMO_TOKEN: 'abc123secret' } });
  const responses = await Promise.all(
    [
      '/api/v1/site',
      '/api/v1/status',
      '/api/v1/space',
      '/api/v1/tree',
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

test('topic snapshot groups exact public metadata and refreshes independently of search', async (t) => {
  const fixture = await createFixture({
    config: baseConfig({ search: { enabled: false } }),
    files: {
      'knowledge/demo/02-入门/article.md': '# 入门',
      'knowledge/demo/a.md': '---\ntags: [搜索, 搜索, "A/B & C"]\n分类: 搜索\n---\n# A',
      'knowledge/demo/b.md': '---\ntags: [搜索, 草稿]\ndraft: true\n---\n# B',
      'knowledge/demo/c.md': '---\ncategory: 隐藏\nhidden: true\n---\n# C',
    },
  });
  t.after(fixture.close);
  const base = fixture.url + '/api/v1/';
  const topics = async (query = '') => json(await fetch(base + 'tags' + query));
  assert.equal((await json(await fetch(base + 'site'))).features.tags, true);
  const all = await topics();
  assert.equal(all.tags[0].count, 2);
  assert.equal(all.tags.length, 4);
  assert.equal(all.categories.length, 4);
  assert.equal((await topics('?category=未分类')).docs[0].path, 'README.md');
  assert.equal((await topics('?category=入门')).docs[0].path, '02-入门/article.md');
  assert.equal((await json(await fetch(base + 'docs/02-入门/article.md'))).doc.category, '入门');
  assert.equal((await topics('?tag=搜索')).docs.length, 2);
  assert.equal((await topics('?category=搜索')).docs[0].path, 'a.md');
  assert.equal((await topics('?tag=A%2FB%20%26%20C')).docs.length, 1);
  assert.equal((await topics('?tag=搜')).docs.length, 0);
  assert.equal((await fetch(base + 'tags?category=x&tag=y')).status, 400);
  await fsp.unlink(path.join(fixture.root, 'knowledge/demo/a.md'));
  await fixture.runtime.indexer.syncSpace('main', { force: true });
  assert.equal((await topics('?category=搜索')).docs.length, 0);
});
