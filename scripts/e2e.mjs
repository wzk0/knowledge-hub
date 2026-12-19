#!/usr/bin/env node
/**
 * End-to-end smoke test for the reading experience, using the Chrome DevTools
 * Protocol (no test framework, no extra dependency).
 *
 *   node scripts/e2e.mjs http://127.0.0.1:8080 /d/README.md "段落定位"
 *
 * Verifies: document render, global search panel + keyboard flow, text-selection
 * favorite, favdrawer listing, jump back to the quoted paragraph, and that
 * favorites live in IndexedDB (not on the server).
 */
import { spawn } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8080';
const DOC_PATH = process.argv[3] ?? '/d/README.md';
const QUERY = process.argv[4] ?? '段落定位';
const PORT = 9333;
const PROFILE = `/tmp/kh-e2e-profile-${process.pid}`;
await fsp.rm(PROFILE, { recursive: true, force: true });

let failures = 0;
const check = (name, ok, extra = '') => {
  if (ok) console.log(`  ✔ ${name}`);
  else {
    failures += 1;
    console.log(`  ✖ ${name} ${extra}`);
  }
};

const chrome = spawn('google-chrome', [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  'about:blank',
], { stdio: 'ignore' });

async function cdp() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) return (await res.json()).webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error('chrome did not start');
}

class Client {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }
  async evaluate(expression, sessionId, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sessionId);
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text ?? 'evaluate failed');
    return res.result.value;
  }
}

async function main() {
  const wsUrl = await cdp();
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const client = new Client(ws);
  const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
  await client.send('Page.enable', {}, sessionId);
  await client.send('Runtime.enable', {}, sessionId);

  const waitFor = async (expression, timeout = 8000) => {
    const started = Date.now();
    for (;;) {
      try {
        if (await client.evaluate(expression, sessionId)) return true;
      } catch {}
      if (Date.now() - started > timeout) return false;
      await sleep(120);
    }
  };

  console.log(`E2E → ${BASE}${DOC_PATH}`);
  await client.send('Page.navigate', { url: `${BASE}${DOC_PATH}` }, sessionId);
  check('document body rendered', await waitFor(`!!document.querySelector('.doc-body [data-pid]')`));
  check('sidebar tree rendered', await waitFor(`document.querySelectorAll('.side-row').length > 0`));
  check('TOC rendered', await client.evaluate(`document.querySelectorAll('.toc li').length > 0`, sessionId));
  check('copy button injected', await waitFor(`!!document.querySelector('.code-copy')`));

  await client.send('Emulation.setDeviceMetricsOverride', { width: 1320, height: 800, mobile: false, deviceScaleFactor: 1 }, sessionId);
  await waitFor(`!!document.querySelector('[aria-label="收起文档目录"]')`);
  const toggleRail = label => client.evaluate(`document.querySelector('[aria-label="${label}"]').click()`, sessionId);
  const toolbarAligned = `(() => {
    const header = document.querySelector('.topbar');
    const edge = header.getBoundingClientRect().right - parseFloat(getComputedStyle(header).paddingRight);
    return Math.abs(document.querySelector('.topbar-actions').getBoundingClientRect().right - edge) < 1;
  })()`;
  check('outline toggle ends the toolbar', await waitFor(`document.querySelector('.topbar-actions .outline-toggle')?.getBoundingClientRect().right === document.querySelector('.topbar-actions').getBoundingClientRect().right`));
  check('toolbar stays right-aligned with outline open', await waitFor(toolbarAligned));
  await toggleRail('收起文档目录');
  check('left tree closes independently', await waitFor(`document.querySelector('#document-rail').inert && document.querySelector('#page-rail').dataset.closed === 'false'`));
  await toggleRail('收起本页目录');
  check('both rails collapse', await waitFor(`getComputedStyle(document.querySelector('#page-rail')).visibility === 'hidden' && document.querySelector('#document-rail').inert`));
  check('toolbar stays right-aligned with outline closed', await waitFor(toolbarAligned));
  await toggleRail('展开文档目录');
  await toggleRail('展开本页目录');
  check('both rails reopen', await waitFor(`!document.querySelector('#document-rail').inert && document.querySelector('#page-rail').dataset.closed === 'false'`));

  check('home is in the toolbar', await client.evaluate(`!!document.querySelector('.topbar-actions [aria-label="首页"]')`, sessionId));
  if (await client.evaluate(`!!document.querySelector('.topbar-actions [aria-label="切换到暗色模式"]')`, sessionId)) {
    await client.evaluate(`document.querySelector('[aria-label="切换到暗色模式"]').click()`, sessionId);
    check('theme toggles in one click', await waitFor(`document.documentElement.dataset.theme === 'dark' && !!document.querySelector('[aria-label="切换到浅色模式"]')`));
    await client.evaluate(`document.querySelector('[aria-label="切换到浅色模式"]').click()`, sessionId);
  }
  if (await client.evaluate(`!!document.querySelector('[aria-label="标签与分类"]')`, sessionId)) {
    check('sidebar count is centered and above the edge', await waitFor(`(() => {
      const el = document.querySelector('.side-foot span').getBoundingClientRect();
      const rail = document.querySelector('#document-rail').getBoundingClientRect();
      return Math.abs(el.left + el.width / 2 - rail.width / 2) < 3 && rail.bottom - el.bottom >= 22;
    })()`));
    if (await client.evaluate(`!!document.querySelector('.toc-depth-3') && !!document.querySelector('.toc-depth-2')`, sessionId)) {
      check('third-level headings have more indent', await client.evaluate(`parseFloat(getComputedStyle(document.querySelector('.toc-depth-3 a')).paddingLeft) > parseFloat(getComputedStyle(document.querySelector('.toc-depth-2 a')).paddingLeft)`, sessionId));
    }
    await client.evaluate(`document.querySelector('[aria-label="标签与分类"]').click()`, sessionId);
    check('all categories and tags open', await waitFor(`document.querySelectorAll('.topics .section').length === 2`));
    for (const kind of ['category', 'tag']) {
      const selector = `.topics .tag-cloud [data-topic="${kind}"]`;
      if (!await client.evaluate(`!!document.querySelector('${selector}')`, sessionId)) continue;
      const count = await client.evaluate(`Number(document.querySelector('${selector} .tag-count').textContent)`, sessionId);
      await client.evaluate(`document.querySelector('${selector}').click()`, sessionId);
      check(kind + ' count matches article cards', await waitFor(`document.querySelectorAll('.topics .memo-card').length === ${count}`));
      await client.evaluate(`document.querySelector('.memo-link').click()`, sessionId);
      check(kind + ' visible in article', await waitFor(`!!document.querySelector('.doc-header [data-topic="${kind}"]')`));
      await client.evaluate(`document.querySelector('.doc-header [data-topic="${kind}"]')?.click()`, sessionId);
      check(kind + ' opens article list from header', await waitFor(`!!document.querySelector('.topics .memo-card')`));
      await client.evaluate(`document.querySelector('.topics-back')?.click()`, sessionId);
      await waitFor(`!!document.querySelector('.topics .tag-cloud')`);
    }
    await client.send('Page.navigate', { url: BASE + DOC_PATH }, sessionId);
    await waitFor(`!!document.querySelector('.doc-body [data-pid]')`);
  }
  const folderLink = '.doc-card .breadcrumbs a[href*="/d/"]';
  if (await client.evaluate(`!!document.querySelector('${folderLink}')`, sessionId)) {
    await client.evaluate(`document.querySelector('${folderLink}').click()`, sessionId);
    check('folder breadcrumb opens a directory listing', await waitFor(`!!document.querySelector('.directory [data-entry]')`));
    await client.send('Page.reload', {}, sessionId);
    check('direct directory links survive reload', await waitFor(`!!document.querySelector('.directory [data-entry]') &&
      !performance.getEntriesByType('resource').some(entry => new URL(entry.name).pathname.includes('/api/v1/docs/'))`));
    await client.send('Page.navigate', { url: BASE + DOC_PATH }, sessionId);
    check('article opens after directory navigation', await waitFor(`!!document.querySelector('.doc-body [data-pid]')`));
  }
  // --- global search panel -------------------------------------------------
  await client.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true}))`, sessionId);
  check('search panel opens with Ctrl+K', await waitFor(`!!document.querySelector('.search-panel')`));
  await client.evaluate(
    `(() => { const input = document.querySelector('.search-input-row input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      setter.call(input, ${JSON.stringify(QUERY)});
      input.dispatchEvent(new Event('input',{bubbles:true})); })()`,
    sessionId,
  );
  check('search returns results', await waitFor(`document.querySelectorAll('.search-results li button').length > 0`));
  const firstHit = await client.evaluate(`document.querySelector('.search-results li button .hit-title')?.textContent ?? ''`, sessionId);
  check('search hit has a title', Boolean(firstHit), firstHit);
  check('search close uses an icon', await client.evaluate(`!!document.querySelector('[aria-label="关闭搜索"] svg')`, sessionId));
  await client.evaluate(`document.querySelector('[aria-label="清除搜索内容"]').click()`, sessionId);
  check('clear search retains focus', await waitFor(`document.activeElement.matches('.search-input-row input') && !document.activeElement.value`));
  await client.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`, sessionId);
  await client.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`, sessionId);
  await sleep(200);
  check('Escape closes the panel', await client.evaluate(`!document.querySelector('.search-panel')`, sessionId));
  check('keyword panel has no agent tabs', await client.evaluate(`!document.querySelector('.search-tabs')`, sessionId));

  // --- ask-the-knowledge-base panel (separate entry, optional real call) ----
  const hasAskEntry = await client.evaluate(`!!document.querySelector('.topbar-actions [title="向知识库提问"]')`, sessionId);
  const site = await fetch(BASE + '/api/v1/site').then(r => r.json());
  check('ask entry follows site settings', hasAskEntry === site.features.agent);
  if (process.env.KH_E2E_ASK === '1') check('agent enabled for live question', hasAskEntry);
  if (hasAskEntry) {
    await client.evaluate(`document.querySelector('.topbar-actions [title="向知识库提问"]').click()`, sessionId);
    check('ask panel opens', await waitFor(`(() => { const el = document.querySelector('.ask-panel'); return !!el && el.getBoundingClientRect().height > 0; })()`));
    check('agent status is reported', await waitFor(`!!document.querySelector('.ask-status')`));
    await client.evaluate(`(() => {
      const input = document.querySelector('.ask-input textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '搜索');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`, sessionId);
    check('ask prompt and inline icon', await waitFor(`document.querySelector('.ask-input textarea').placeholder === '向知识库提问'
      && !!document.querySelector('.ask-controls .btn.primary > svg + .mu-button-label')`));
    await client.evaluate(`document.querySelector('[aria-label="清除问题"]').click()`, sessionId);
    check('clear question retains focus', await waitFor(`document.activeElement.matches('.ask-input textarea') && !document.activeElement.value`));
    await client.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`, sessionId);
    await sleep(200);
    check('ask panel closes with Escape', await client.evaluate(`(() => { const el = document.querySelector('.ask-panel'); return !el || el.getBoundingClientRect().height === 0; })()`, sessionId));

    if (process.env.KH_E2E_ASK === '1') {
      await client.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',ctrlKey:true,bubbles:true}))`, sessionId);
      await waitFor(`(() => { const el = document.querySelector('.ask-panel'); return !!el && el.getBoundingClientRect().height > 0; })()`);
      await client.evaluate(
        `(() => { const ta = document.querySelector('.ask-input textarea');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
          setter.call(ta, ${JSON.stringify('如何用 JSON 和剪贴板迁移收藏？请用表格比较操作步骤与限制。')});
          ta.dispatchEvent(new Event('input',{bubbles:true})); })()`,
        sessionId,
      );
      await sleep(200);
      await client.evaluate(`document.querySelector('.ask-controls .btn.primary')?.click()`, sessionId);
      check('agent answer rendered', await waitFor(`!!document.querySelector('.answer-text')`, 90000));
      const answerStats = await client.evaluate(
        `({ chips: document.querySelectorAll('.cite-ref').length,
            cites: document.querySelectorAll('.cite-list button').length,
            tables: document.querySelectorAll('.answer-table').length,
            badges: document.querySelectorAll('.answer-badge').length })`,
        sessionId,
      );
      check('answer has inline citations', answerStats.chips > 0, JSON.stringify(answerStats));
      check('answer has verified source list', answerStats.cites > 0);
      check('answer renders markdown tables', answerStats.tables > 0, JSON.stringify(answerStats));
      check('answer keeps the lead and the source list', await client.evaluate(`!!document.querySelector('.answer-text section') && !!document.querySelector('.cite-list')`, sessionId));
      await client.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`, sessionId);
      await sleep(200);
    }
  }

  // --- selection favorite --------------------------------------------------
  check('only one article after opening panels', await client.evaluate(`document.querySelectorAll('.doc-body').length === 1`, sessionId));
  const selectedQuote = await client.evaluate(
    `(() => {
      const block = [...document.querySelectorAll('.doc-body [data-pid]')].find((el) => (el.textContent || '').includes(${JSON.stringify(QUERY)}));
      if (!block) return null;
      const range = document.createRange();
      range.selectNodeContents(block);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      return (sel.toString() || '').slice(0, 40);
    })()`,
    sessionId,
  );
  check('text selected in article', Boolean(selectedQuote), String(selectedQuote));
  check('floating favorite button appears', await waitFor(`!!document.querySelector('.selection-favorite')`));
  await client.evaluate(`document.querySelector('.selection-favorite').click()`, sessionId);
  check('toast confirms the save', await waitFor(`!!document.querySelector('.toast')`));
  const stored = await client.evaluate(
    `new Promise((resolve) => {
      const open = indexedDB.open('knowledge-hub');
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('favorites', 'readonly');
        const req = tx.objectStore('favorites').getAll();
        req.onsuccess = () => resolve(req.result.length);
        req.onerror = () => resolve(-1);
      };
      open.onerror = () => resolve(-1);
    })`,
    sessionId,
  );
  check('favorite stored in IndexedDB', stored === 1, `count=${stored}`);

  const serverHasNoFavorites = await fetch(`${BASE}/api/v1/favorites`).then((r) => r.status).catch(() => 0);
  check('no favorites endpoint on the server', serverHasNoFavorites === 404, `status=${serverHasNoFavorites}`);

  // --- favorites drawer ----------------------------------------------------
  await client.evaluate(`document.querySelector('.topbar-actions [aria-label="我的收藏"]')?.click()`, sessionId);
  check('favorites drawer opens', await waitFor(`!!document.querySelector('.drawer')`));
  check('drawer lists the favorite', await waitFor(`document.querySelectorAll('.favorite-card').length === 1`));
  const quoteText = await client.evaluate(`document.querySelector('.favorite-quote')?.textContent?.slice(0,20) ?? ''`, sessionId);
  check('quoted text is preserved', quoteText.includes(QUERY.slice(0, 4)), quoteText);

  const download = await client.evaluate(
    `[...document.querySelectorAll('.drawer-actions .btn')].some((b) => b.textContent.includes('导出'))`,
    sessionId,
  );
  check('export button available', download);

  // --- jump back to the quote ---------------------------------------------
  await client.evaluate(`document.querySelector('.favorite-card-foot [aria-label="定位到原文"]')?.click()`, sessionId);
  check('favorite jump highlights the paragraph', await waitFor(`!!document.querySelector('.kh-flash')`));

  // Narrow viewport: the four actions must stay together even on a small phone.
  await waitFor(`!document.querySelector('.drawer')`);
  await client.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 680, mobile: true, deviceScaleFactor: 1 }, sessionId);
  check('mobile navigation visible', await waitFor(`!!document.querySelector('[aria-label="打开目录"]')`));
  await client.evaluate(`document.querySelector('[aria-label="我的收藏"]').click()`, sessionId);
  check('favorite actions stay on one row at 320px', await waitFor(`(() => {
    const buttons = [...document.querySelectorAll('.drawer-actions > button')];
    return buttons.length === 4 && buttons.every(btn =>
      btn.offsetTop === buttons[0].offsetTop && btn.scrollWidth <= btn.clientWidth &&
      btn.querySelector(':scope > svg + .mu-button-label')?.scrollWidth <= btn.querySelector('.mu-button-label').clientWidth);
  })()`));

  check('mobile toolbar fits at 320px', await client.evaluate(`document.querySelector('.topbar').scrollWidth <= innerWidth`, sessionId));
  check('favorite checkbox has a 44px touch target', await waitFor(`document.querySelector('.favorite-select')?.offsetHeight >= 44 && document.querySelector('.favorite-select')?.offsetWidth >= 44`));
  await client.evaluate(`document.querySelector('.favorite-select').click()`, sessionId);
  check('favorite selection opens batch controls', await waitFor(`!!document.querySelector('.favorite-card.selected') && document.querySelector('.selection-row').offsetHeight > 20`));
  await client.evaluate(`document.querySelector('.favorite-card-foot [aria-label="删除收藏"]').click()`, sessionId);
  check('deleted favorite exits and list updates', await waitFor(`!document.querySelector('.favorite-card') && !!document.querySelector('.drawer-empty')`));

  // The bundled guide contains both Mermaid viewers and a Markdown table.
  if (DOC_PATH === '/d/README.md' &&
      (await fetch(BASE + '/api/v1/tree').then(r => r.json())).docs.some(doc => doc.path === 'Authoring/02-图表与公式.md')) {
    await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: PROFILE });
    await client.send('Page.navigate', { url: BASE + '/d/Authoring/02-图表与公式.md' }, sessionId);
    check('export actions on table, flowchart and mind map', await waitFor(`document.querySelectorAll('.export-png').length === 3`));
    check('export controls stay inside their frames', await client.evaluate(`document.querySelectorAll('.table-frame > .media-toolbar .export-png, .mermaid-viewer > .media-toolbar .export-png').length === 3 &&
      [...document.querySelectorAll('.media-toolbar')].every(el => el.scrollWidth <= el.clientWidth)`, sessionId));
    await client.evaluate(`document.querySelectorAll('[data-act="in"]').forEach(btn => btn.click());
      document.querySelectorAll('.export-png').forEach(btn => btn.click())`, sessionId);
    let files = [];
    for (let i = 0; i < 50; i++) {
      files = (await fsp.readdir(PROFILE)).filter(name => name.endsWith('.png'));
      if (files.length === 3) break;
      await sleep(100);
    }
    const images = await Promise.all(files.map(name => fsp.readFile(PROFILE + '/' + name)));
    check('three PNG downloads with valid dimensions', images.length === 3 && images.every(img =>
      img.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && img.readUInt32BE(16) > 100 && img.readUInt32BE(20) > 100));
  }

  await client.send('Target.closeTarget', { targetId });
  ws.close();
  chrome.kill('SIGKILL');
  await new Promise((resolve) => setTimeout(resolve, 300));
  await fsp.rm(PROFILE, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  console.log(failures === 0 ? '\nAll browser checks passed.' : `\n${failures} browser check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('E2E failed:', err);
  chrome.kill('SIGKILL');
  process.exit(1);
});
