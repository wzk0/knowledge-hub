#!/usr/bin/env node
/**
 * End-to-end smoke test for the reading experience, using the Chrome DevTools
 * Protocol (no test framework, no extra dependency).
 *
 *   node scripts/e2e.mjs http://127.0.0.1:8080 /d/00-知识库说明/知识库结构说明.md "唯一知识源"
 *
 * Verifies: document render, global search panel + keyboard flow, text-selection
 * favorite, favdrawer listing, jump back to the quoted paragraph, and that
 * favorites live in IndexedDB (not on the server).
 */
import { spawn } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8080';
const DOC_PATH = process.argv[3] ?? '/d/00-%E7%9F%A5%E8%AF%86%E5%BA%93%E8%AF%B4%E6%98%8E/%E7%9F%A5%E8%AF%86%E5%BA%93%E7%BB%93%E6%9E%84%E8%AF%B4%E6%98%8E.md';
const QUERY = process.argv[4] ?? '唯一知识源';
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
  await client.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`, sessionId);
  await client.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`, sessionId);
  await sleep(200);
  check('Escape closes the panel', await client.evaluate(`!document.querySelector('.search-panel')`, sessionId));
  check('keyword panel has no agent tabs', await client.evaluate(`!document.querySelector('.search-tabs')`, sessionId));

  // --- ask-the-knowledge-base panel (separate entry, optional real call) ----
  const hasAskEntry = await client.evaluate(`!!document.querySelector('.topbar-actions [title="向知识库提问"]')`, sessionId);
  check('ask entry visible in the top bar', hasAskEntry);
  if (hasAskEntry) {
    await client.evaluate(`document.querySelector('.topbar-actions [title="向知识库提问"]').click()`, sessionId);
    check('ask panel opens', await waitFor(`(() => { const el = document.querySelector('.ask-panel'); return !!el && el.getBoundingClientRect().height > 0; })()`));
    check('agent status is reported', await waitFor(`!!document.querySelector('.ask-status')`));
    await client.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`, sessionId);
    await sleep(200);
    check('ask panel closes with Escape', await client.evaluate(`(() => { const el = document.querySelector('.ask-panel'); return !el || el.getBoundingClientRect().height === 0; })()`, sessionId));

    if (process.env.KH_E2E_ASK === '1') {
      await client.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',ctrlKey:true,bubbles:true}))`, sessionId);
      await waitFor(`(() => { const el = document.querySelector('.ask-panel'); return !!el && el.getBoundingClientRect().height > 0; })()`);
      await client.evaluate(
        `(() => { const ta = document.querySelector('.ask-input textarea');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
          setter.call(ta, ${JSON.stringify('出院审核与结算有哪些异常分支？请用表格列出。')});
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
      check('answer separates facts/inference/missing', answerStats.badges > 0);
      await client.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`, sessionId);
      await sleep(200);
    }
  }

  // --- selection favorite --------------------------------------------------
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

  // --- export --------------------------------------------------------------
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
