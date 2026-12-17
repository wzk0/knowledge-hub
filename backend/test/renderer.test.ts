import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarkdownRenderer } from '../src/content/renderer.ts';
import { configSchema } from '../src/config/schema.ts';

const base = configSchema.parse({
  spaces: [{ id: 's', name: 'S', root: './k' }],
}).markdown;

function renderer(overrides: Partial<typeof base> = {}) {
  const cfg = { ...base, ...overrides };
  return createMarkdownRenderer({ markdown: cfg, basePath: '/' });
}

const ctx = (rel = 'dir/doc.md', opts: { linkExists?: (s: string, p: string) => boolean } = {}) => ({
  spaceId: 'demo',
  relPath: rel,
  docUrl: (sid: string, path: string, anchor?: string) => `/s/${sid}/${path}${anchor ? `#${anchor}` : ''}`,
  assetUrl: (sid: string, path: string) => `/api/v1/spaces/${sid}/attachments/${path}`,
  ...(opts.linkExists ? { linkExists: opts.linkExists } : {}),
});

test('headings get github-style anchors, CJK slugs and paragraph ids', () => {
  const render = renderer();
  const out = render('# 门诊收费流程\n\n## 常见异常\n\n### 1. 提示"处方已收费"\n', ctx());
  const ids = out.toc.map((t) => t.id);
  assert.deepEqual(ids.slice(0, 2), ['门诊收费流程', '常见异常']);
  assert.ok(ids[2]?.startsWith('1-提示处方已收费'), ids[2]);
  assert.match(out.html, /<h2 id="常见异常" data-anchor="常见异常"/);
  assert.match(out.html, /data-pid="p-[0-9a-f]{8}"/);
});

test('duplicate headings get stable suffixes', () => {
  const render = renderer();
  const out = render('## 说明\n\n## 说明\n', ctx());
  assert.deepEqual(out.toc.map((t) => t.id), ['说明', '说明-1']);
});

test('paragraph ids are stable when unrelated content is inserted above', () => {
  const render = renderer();
  const a = render('第一段文字。\n\n第二段文字。\n', ctx());
  const b = render('新增段落。\n\n第一段文字。\n\n第二段文字。\n', ctx());
  const pidsA = a.paragraphs.map((p) => p.pid);
  const pidsB = b.paragraphs.map((p) => p.pid);
  assert.ok(pidsA.every((pid) => pidsB.includes(pid)), `${pidsA} vs ${pidsB}`);
});

test('tables are wrapped for horizontal scrolling and get a pid', () => {
  const render = renderer();
  const out = render('| a | b |\n|---|---|\n| 1 | 2 |\n', ctx());
  assert.match(out.html, /<div class="table-wrap"><table data-pid="p-[0-9a-f]{8}">/);
  assert.ok(out.paragraphs.length >= 1);
});

test('task lists render disabled checkboxes', () => {
  const render = renderer();
  const out = render('- [x] 已完成\n- [ ] 未完成\n', ctx());
  assert.match(out.html, /type="checkbox"/);
  assert.match(out.html, /checked/);
});

test('math renders through katex (inline and block)', () => {
  const render = renderer();
  const out = render('公式 $a^2+b^2=c^2$ 在这里。\n\n$$\n\\int_0^1 x dx\n$$\n', ctx());
  assert.match(out.html, /class="katex"/);
  assert.match(out.html, /class="math-block"/);
});

test('mermaid fences become client-rendered blocks with base64 source', () => {
  const render = renderer();
  const out = render('```mermaid\ngraph TD; A-->B;\n```\n', ctx());
  assert.match(out.html, /class="mermaid-block"/);
  const encoded = /data-mermaid="([^"]+)"/.exec(out.html)?.[1];
  assert.ok(encoded);
  assert.equal(Buffer.from(encoded, 'base64').toString('utf8'), 'graph TD; A-->B;\n');
});

test('code blocks are highlighted and carry a language', () => {
  const render = renderer();
  const out = render('```ts\nconst a: number = 1;\n```\n', ctx());
  assert.match(out.html, /class="code-block"[^>]*data-lang="ts"/);
  assert.match(out.html, /hljs/);
  assert.match(out.html, /hljs-keyword/);
});

test('raw HTML is escaped by default', () => {
  const render = renderer();
  const out = render('<script>alert(1)</script>\n\n<b>bold</b>\n', ctx());
  assert.ok(!out.html.includes('<script>'));
  assert.match(out.html, /&lt;script&gt;/);
  assert.ok(!/<b>bold<\/b>/.test(out.html));
});

test('allow_html + sanitize strips scripts and event handlers', () => {
  const render = renderer({ allow_html: true, sanitize_html: true });
  const out = render('<div onclick="alert(1)">hi</div>\n\n<script>alert(2)</script>\n\n<img src="x" onerror="alert(3)">\n', ctx());
  assert.ok(!out.html.includes('onclick'));
  assert.ok(!out.html.includes('onerror'));
  assert.ok(!out.html.includes('<script'));
  assert.match(out.html, /<div>hi<\/div>/);
});

test('external links get target and rel; javascript: is never a href', () => {
  const render = renderer();
  const out = render('[外链](https://example.com/a) [坏链](javascript:alert(1))\n', ctx());
  assert.match(out.html, /target="_blank"/);
  assert.match(out.html, /rel="noopener noreferrer nofollow"/);
  assert.ok(!/href="javascript:/i.test(out.html));
});

test('internal markdown links point at the reader route', () => {
  const render = renderer();
  const out = render('[下一节](./02-下一节.md#常见问题) [同目录图](./images/a.png)\n', ctx('dir/doc.md', { linkExists: () => true }));
  assert.match(out.html, /href="\/s\/demo\/dir\/02-下一节\.md#%E5%B8%B8%E8%A7%81%E9%97%AE%E9%A2%98"/);
  assert.match(out.html, /data-internal="1"/);
  assert.match(out.html, /href="\/api\/v1\/spaces\/demo\/attachments\/dir\/images\/a\.png"/);
});

test('missing internal link targets are marked broken', () => {
  const render = renderer();
  const out = render('[缺失](./missing.md)\n', ctx('a/doc.md', { linkExists: () => false }));
  assert.match(out.html, /data-broken="1"/);
  assert.ok(out.warnings.some((w) => w.includes('内部链接不存在')));
});

test('images resolve relative paths and keep external URLs', () => {
  const render = renderer();
  const out = render('![本地](./img/x.png)\n\n![远程](https://cdn.example.com/y.png)\n', ctx('a/doc.md'));
  assert.match(out.html, /src="\/api\/v1\/spaces\/demo\/attachments\/a\/img\/x\.png"/);
  assert.match(out.html, /src="https:\/\/cdn\.example\.com\/y\.png"/);
  assert.match(out.html, /loading="lazy"/);
});

test('disallowed image protocols never become src', () => {
  const render = renderer();
  const out = render('![x](javascript:alert(1))\n', ctx());
  assert.ok(!/src="javascript:/i.test(out.html));
});

test('structure() matches render() paragraph ids', () => {
  const render = renderer();
  const source = '# 标题\n\n一段话。\n\n- 列表项一\n- 列表项二\n';
  const rendered = render(source, ctx());
  const structure = render.structure(source);
  assert.deepEqual(structure.paragraphs.map((p) => p.pid), rendered.paragraphs.map((p) => p.pid));
});

test('large document renders without throwing', () => {
  const render = renderer();
  const source = Array.from({ length: 400 }, (_, i) => `## 小节 ${i}\n\n这是第 ${i} 段内容，包含中文与 English mixed 文本。\n`).join('\n');
  const out = render(source, ctx());
  assert.equal(out.toc.length, 400);
  assert.ok(out.html.length > 10_000);
});
