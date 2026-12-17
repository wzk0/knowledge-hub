import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixture } from './helpers.ts';
import { packCounts, unpackCounts } from '../src/search/index.ts';
import { tokenize, tokenizeQuery, highlightWords } from '../src/search/tokenizer.ts';

test('tokenizer produces CJK bigrams and latin words', () => {
  const { terms, cjkChars } = tokenize('门诊收费 GHIS-000177');
  assert.ok(terms.includes('门诊'));
  assert.ok(terms.includes('诊收'));
  assert.ok(terms.includes('收费'));
  assert.ok(terms.includes('ghis-000177'), terms.join(','));
  assert.equal(cjkChars, 4);
});

test('single CJK character runs are indexed verbatim', () => {
  const { terms } = tokenize('费 用');
  assert.deepEqual(terms, ['费', '用']);
});

test('query tokenization dedupes terms and keeps the phrase', () => {
  const q = tokenizeQuery('门诊 门诊 收费');
  assert.deepEqual(q.terms.sort(), ['门诊', '收费'].sort());
  assert.equal(q.phrase, '门诊 门诊 收费');
});

test('highlight words drop punctuation and are sorted by length', () => {
  const words = highlightWords('"报告无法回传" LIS');
  assert.deepEqual(words[0], '报告无法回传');
  assert.ok(words.includes('LIS'));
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
  const res = fixture.runtime.index.query('收费');
  assert.ok(res.total >= 1, 'expected at least one hit');
  assert.ok(res.hits.some((h) => h.title.includes('门诊收费')));
  await fixture.close();
});

test('multi-term queries require all terms and report partial matches', async () => {
  const fixture = await createFixture();
  const and = fixture.runtime.index.query('门诊 票据');
  assert.ok(and.total >= 1);
  assert.equal(and.partial, false);
  const partial = fixture.runtime.index.query('门诊 完全不存在词');
  assert.equal(partial.partial, true);
  assert.ok(partial.total >= 1);
  await fixture.close();
});

test('title matches rank above body matches', async () => {
  const fixture = await createFixture({
    files: {
      'knowledge/demo/a/title.md': '# 票据打印\n\n正文没有那个词。\n',
      'knowledge/demo/a/body.md': '# 其他标题\n\n这里提到票据打印一次，在很长的正文中间，权重应该更低，因为标题没有命中。\n\n' + '填充文字。'.repeat(400),
    },
  });
  const res = fixture.runtime.index.query('票据打印');
  assert.equal(res.hits[0]?.title, '票据打印');
  await fixture.close();
});

test('search results carry paragraph ids that exist in the rendered document', async () => {
  const fixture = await createFixture();
  const res = fixture.runtime.index.query('票据接口超时');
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
  const res = fixture.runtime.index.query('GHIS');
  assert.ok(res.total >= 1);
  assert.ok(res.hits[0]?.matchedFields.includes('tags'));
  await fixture.close();
});

test('index updates incrementally and removes deleted documents', async () => {
  const fixture = await createFixture();
  const before = fixture.runtime.index.query('门诊收费').total;
  assert.ok(before >= 1);
  const file = `${fixture.root}/knowledge/demo/HIS/01-门诊收费流程.md`;
  const { writeFile, rm } = await import('node:fs/promises');
  await writeFile(file, '# 门诊收费流程\n\n内容已改写为完全不同的主题：药品库存。\n', 'utf8');
  await fixture.runtime.indexer.syncSpace('demo', { force: true });
  const afterEdit = fixture.runtime.index.query('药品库存');
  assert.ok(afterEdit.total >= 1);
  await rm(file);
  await fixture.runtime.indexer.syncSpace('demo', { force: true });
  const afterDelete = fixture.runtime.index.query('药品库存');
  assert.equal(afterDelete.hits.filter((h) => h.path.includes('01-门诊收费流程')).length, 0);
  await fixture.close();
});

test('snapshot round-trips through gzip', async () => {
  const fixture = await createFixture();
  const total = fixture.runtime.index.query('门诊').total;
  await fixture.runtime.indexer.saveSnapshot();
  const { Indexer } = await import('../src/state/indexer.ts');
  const { SearchIndex } = await import('../src/search/index.ts');
  const { silentLogger } = await import('../src/core/logger.ts');
  const index2 = new SearchIndex(fixture.runtime.config, silentLogger());
  const indexer2 = new Indexer(fixture.runtime.config, fixture.runtime.loaded.hash, silentLogger(), fixture.runtime.content, index2);
  const ok = await indexer2.loadSnapshot();
  assert.equal(ok, true);
  assert.equal(index2.query('门诊').total, total);
  await fixture.close();
});

test('search honours the space filter and per-space disable', async () => {
  const fixture = await createFixture({
    config: (await import('./helpers.ts')).baseConfig({
      spaces: [
        { id: 'demo', name: '演示空间', root: './knowledge/demo', enabled: true },
        { id: 'other', name: '另一个', root: './knowledge/other', enabled: true, search: { enabled: false } },
      ],
    }),
    files: { 'knowledge/other/doc.md': '# 门诊收费\n\n另一个空间也有门诊收费。\n' },
  });
  const onlyDemo = fixture.runtime.index.query('门诊收费', { spaceIds: ['demo'] });
  assert.ok(onlyDemo.hits.every((h) => h.spaceId === 'demo'));
  const all = fixture.runtime.index.query('门诊收费');
  assert.ok(!all.hits.some((h) => h.spaceId === 'other'), 'space with search disabled must not be indexed');
  await fixture.close();
});
