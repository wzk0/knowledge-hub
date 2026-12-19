import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixture } from './helpers.ts';
import { packCounts, unpackCounts } from '../src/search/index.ts';
import { tokenize, tokenizeQuery, highlightWords } from '../src/search/tokenizer.ts';

test('tokenizer produces CJK bigrams and latin words', () => {
  const { terms, cjkChars } = tokenize('全文搜索 KHUB-000177');
  assert.ok(terms.includes('全文'));
  assert.ok(terms.includes('文搜'));
  assert.ok(terms.includes('搜索'));
  assert.ok(terms.includes('khub-000177'), terms.join(','));
  assert.equal(cjkChars, 4);
});

test('single CJK character runs are indexed verbatim', () => {
  const { terms } = tokenize('费 用');
  assert.deepEqual(terms, ['费', '用']);
});

test('query tokenization dedupes terms and keeps the phrase', () => {
  const q = tokenizeQuery('全文 全文 搜索');
  assert.deepEqual(q.terms.sort(), ['全文', '搜索'].sort());
  assert.equal(q.phrase, '全文 全文 搜索');
});

test('highlight words drop punctuation and are sorted by length', () => {
  const words = highlightWords('"文档无法检索" API');
  assert.deepEqual(words[0], '文档无法检索');
  assert.ok(words.includes('API'));
});

test('field counts survive bit packing', () => {
  const packed = packCounts({ title: 5, headings: 12, body: 400, tags: 3, category: 2 });
  assert.deepEqual(unpackCounts(packed), { title: 5, headings: 12, body: 400, tags: 3, category: 2 });
  const clamped = unpackCounts(packCounts({ title: 99, headings: 99, body: 99_999, tags: 99, category: 99 }));
  assert.equal(clamped.title, 7);
  assert.equal(clamped.headings, 31);
  assert.equal(clamped.tags, 15);
});

test('2-character Chinese query hits documents (the reason for a custom index)', async () => {
  const fixture = await createFixture();
  const res = fixture.runtime.index.query('搜索');
  assert.ok(res.total >= 1, 'expected at least one hit');
  assert.ok(res.hits.some((h) => h.title.includes('全文搜索')));
  await fixture.close();
});

test('multi-term queries require all terms and report partial matches', async () => {
  const fixture = await createFixture();
  const and = fixture.runtime.index.query('全文 查询');
  assert.ok(and.total >= 1);
  assert.equal(and.partial, false);
  const partial = fixture.runtime.index.query('全文 完全不存在词');
  assert.equal(partial.partial, true);
  assert.ok(partial.total >= 1);
  await fixture.close();
});

test('title matches rank above body matches', async () => {
  const fixture = await createFixture({
    files: {
      'knowledge/demo/a/title.md': '# 缓存清理\n\n正文没有那个词。\n',
      'knowledge/demo/a/body.md': '# 其他标题\n\n这里提到缓存清理一次，在很长的正文中间，权重应该更低，因为标题没有命中。\n\n' + '填充文字。'.repeat(400),
    },
  });
  const res = fixture.runtime.index.query('缓存清理');
  assert.equal(res.hits[0]?.title, '缓存清理');
  await fixture.close();
});

test('search results carry paragraph ids that exist in the rendered document', async () => {
  const fixture = await createFixture();
  const res = fixture.runtime.index.query('查询接口超时');
  const hit = res.hits[0];
  assert.ok(hit);
  assert.ok(hit.pid, 'pid must be present');
  const doc = await fixture.runtime.content.render(hit.spaceId, hit.path);
  assert.ok(doc.rendered.paragraphs.some((p) => p.pid === hit.pid), 'pid must map to a paragraph');
  assert.match(hit.snippet, /<mark>/);
  await fixture.close();
});

test('tags are searchable with their own weight', async () => {
  const fixture = await createFixture();
  const res = fixture.runtime.index.query('KHUB');
  assert.ok(res.total >= 1);
  assert.ok(res.hits[0]?.matchedFields.includes('tags'));
  await fixture.close();
});

test('index updates incrementally and removes deleted documents', async () => {
  const fixture = await createFixture();
  const before = fixture.runtime.index.query('全文搜索').total;
  assert.ok(before >= 1);
  const file = `${fixture.root}/knowledge/demo/Guide/01-全文搜索.md`;
  const { writeFile, rm } = await import('node:fs/promises');
  await writeFile(file, '# 全文搜索\n\n内容已改写为完全不同的主题：主题切换。\n', 'utf8');
  await fixture.runtime.indexer.syncSpace('main', { force: true });
  const afterEdit = fixture.runtime.index.query('主题切换');
  assert.ok(afterEdit.total >= 1);
  await rm(file);
  await fixture.runtime.indexer.syncSpace('main', { force: true });
  const afterDelete = fixture.runtime.index.query('主题切换');
  assert.equal(afterDelete.hits.filter((h) => h.path.includes('01-全文搜索')).length, 0);
  await fixture.close();
});

test('snapshot round-trips through gzip with a deleted document before a live one', async () => {
  const fixture = await createFixture({ files: { 'knowledge/demo/00-first.md': '# 临时条目' } });
  assert.ok(fixture.runtime.index.remove('main', '00-first.md'));
  const total = fixture.runtime.index.query('全文').total;
  await fixture.runtime.indexer.saveSnapshot();
  const { Indexer } = await import('../src/state/indexer.ts');
  const { SearchIndex } = await import('../src/search/index.ts');
  const { silentLogger } = await import('../src/core/logger.ts');
  const index2 = new SearchIndex(fixture.runtime.config, silentLogger());
  const indexer2 = new Indexer(fixture.runtime.config, fixture.runtime.loaded.hash, silentLogger(), fixture.runtime.content, index2);
  const ok = await indexer2.loadSnapshot();
  assert.equal(ok, true);
  assert.equal(index2.query('全文').total, total);
  await fixture.close();
});

test('search can be disabled for the site', async () => {
  const fixture = await createFixture({
    config: (await import('./helpers.ts')).baseConfig({ search: { enabled: false } }),
  });
  assert.equal(fixture.runtime.index.query('全文搜索').total, 0);
  await fixture.close();
});
