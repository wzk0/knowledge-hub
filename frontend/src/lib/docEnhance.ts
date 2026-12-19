/**
 * Client-side enhancements for server-rendered Markdown:
 *   - code copy buttons
 *   - lazy Mermaid rendering (and re-render on theme change)
 *   - internal link interception so navigation stays inside the SPA
 *   - jump/highlight for search hits and favorite relocation
 */
import { exportButton } from './exportPng';
import { navigate } from './router';

interface EnhanceOptions {
  mermaid: boolean;
  onInternalLink: (path: string) => void;
}

const COPY_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 5.5A1.5 1.5 0 0 0 13.5 4H5.5A1.5 1.5 0 0 0 4 5.5v8A1.5 1.5 0 0 0 5.5 15"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 12.5 5 5L20 6.5"/></svg>';

export function enhanceArticle(article: HTMLElement, options: EnhanceOptions): () => void {
  addCopyButtons(article);
  const cleanup = enhanceMedia(article, options.mermaid);
  const removeLinks = interceptInternalLinks(article, options.onInternalLink);
  return () => { cleanup(); removeLinks(); };
}

export function enhanceMedia(article: HTMLElement, mermaid: boolean): () => void {
  const tables = [...article.querySelectorAll('table')].map((table, i) => {
    const frame = document.createElement('div');
    frame.className = 'table-frame';
    const toolbar = document.createElement('div');
    toolbar.className = 'media-toolbar';
    const label = document.createElement('span');
    label.className = 'media-label';
    label.textContent = '表格';
    const count = document.createElement('span');
    count.className = 'table-count';
    count.textContent = `${table.rows.length - (table.tHead?.rows.length ?? 0)} 行 · ${table.rows[0]?.cells.length ?? 0} 列`;
    toolbar.append(label, count, exportButton(table, '表格', i + 1));
    const scroll = table.closest('.table-wrap') ?? table;
    scroll.before(frame);
    frame.append(toolbar, scroll);
    return () => frame.replaceWith(scroll);
  });
  let rendering = new AbortController();
  const onTheme = () => {
    if (!mermaid) return;
    rendering.abort();
    rendering = new AbortController();
    void renderMermaid(article, rendering.signal);
  };
  onTheme();
  window.addEventListener('kh:theme-applied', onTheme);
  return () => {
    rendering.abort();
    if (article.querySelector('.mermaid-fullscreen')) document.body.classList.remove('mermaid-lock');
    tables.reverse().forEach(unwrap => unwrap());
    window.removeEventListener('kh:theme-applied', onTheme);
  };
}

function addCopyButtons(article: HTMLElement): void {
  for (const block of article.querySelectorAll<HTMLElement>('.code-block')) {
    if (block.querySelector('.code-copy')) continue;
    const code = block.querySelector('code');
    if (!code) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'code-copy';
    button.setAttribute('aria-label', '复制代码');
    button.innerHTML = COPY_ICON;
    button.addEventListener('click', () => {
      const text = code.textContent ?? '';
      void navigator.clipboard
        .writeText(text)
        .then(() => {
          button.innerHTML = `${CHECK_ICON}<span>已复制</span>`;
          button.classList.add('copied');
          setTimeout(() => {
            button.innerHTML = COPY_ICON;
            button.classList.remove('copied');
          }, 1600);
        })
        .catch(() => {
          button.innerHTML = '<span>复制失败</span>';
          setTimeout(() => {
            button.innerHTML = COPY_ICON;
          }, 2000);
        });
    });
    block.appendChild(button);
  }
}

function interceptInternalLinks(article: HTMLElement, onInternal: (path: string) => void): () => void {
  const handler = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = (event.target as HTMLElement | null)?.closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href') ?? '';
    if (!href) return;
    if (anchor.dataset.broken === '1') {
      // Broken internal link: keep the user in place instead of navigating to
      // a wrong document.
      event.preventDefault();
      return;
    }
    if (href.startsWith('#')) return; // in-page anchor: let the browser handle it
    if (anchor.dataset.internal !== '1') return;
    event.preventDefault();
    onInternal(href);
  };
  article.addEventListener('click', handler);
  return () => article.removeEventListener('click', handler);
}

/* ------------------------------------------------------------------ */
/* Mermaid                                                             */
/* ------------------------------------------------------------------ */

type MermaidModule = typeof import('mermaid');
let mermaidPromise: Promise<MermaidModule['default'] | null> | null = null;
let renderSeq = 0;

async function loadMermaid(): Promise<MermaidModule['default'] | null> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid')
      .then((mod) => mod.default)
      .catch(() => null);
  }
  return mermaidPromise;
}

function decodeBase64(value: string): string {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

async function renderMermaid(article: HTMLElement, signal: AbortSignal): Promise<void> {
  const blocks = [...article.querySelectorAll<HTMLElement>('[data-mermaid]')];
  if (blocks.length === 0) return;
  const mermaid = await loadMermaid();
  if (!mermaid) {
    for (const block of blocks) block.classList.add('mermaid-unavailable');
    return;
  }
  const dark = document.documentElement.dataset.theme === 'dark';
  const mindmapScale = dark
    ? {
        cScale0: '#2b2a26', cScale1: '#33322d', cScale2: '#3b3a34', cScale3: '#44423b',
        cScale4: '#2e2d28', cScale5: '#36352f', cScale6: '#3e3d36', cScale7: '#47453d',
        cScale8: '#312f2a', cScale9: '#393832', cScale10: '#414038', cScale11: '#4a483f',
        cScaleLabel0: '#ededed', cScaleLabel1: '#ededed', cScaleLabel2: '#ededed', cScaleLabel3: '#ededed',
        cScaleLabel4: '#ededed', cScaleLabel5: '#ededed', cScaleLabel6: '#ededed', cScaleLabel7: '#ededed',
        cScaleLabel8: '#ededed', cScaleLabel9: '#ededed', cScaleLabel10: '#ededed', cScaleLabel11: '#ededed',
      }
    : {
        cScale0: '#f1eee8', cScale1: '#eae6de', cScale2: '#e3ded4', cScale3: '#dcd6ca',
        cScale4: '#efece5', cScale5: '#e8e4dc', cScale6: '#e1dcd2', cScale7: '#dad4c8',
        cScale8: '#f3f0ea', cScale9: '#ece8e0', cScale10: '#e5e0d6', cScale11: '#ded8cc',
        cScaleLabel0: '#1a1a1a', cScaleLabel1: '#1a1a1a', cScaleLabel2: '#1a1a1a', cScaleLabel3: '#1a1a1a',
        cScaleLabel4: '#1a1a1a', cScaleLabel5: '#1a1a1a', cScaleLabel6: '#1a1a1a', cScaleLabel7: '#1a1a1a',
        cScaleLabel8: '#1a1a1a', cScaleLabel9: '#1a1a1a', cScaleLabel10: '#1a1a1a', cScaleLabel11: '#1a1a1a',
      };
  const themeVariables = dark
    ? {
        fontFamily: 'inherit',
        fontSize: '14px',
        background: '#1a1a1a',
        mainBkg: '#252525',
        primaryColor: '#252525',
        primaryTextColor: '#ededed',
        primaryBorderColor: '#434343',
        secondaryColor: '#2b2b2b',
        tertiaryColor: '#1f1f1f',
        lineColor: '#8f8f8f',
        textColor: '#ededed',
        nodeBorder: '#434343',
        clusterBkg: '#1f1f1f',
        clusterBorder: '#333333',
        edgeLabelBackground: '#1a1a1a',
        titleColor: '#ededed',
        ...mindmapScale,
      }
    : {
        fontFamily: 'inherit',
        fontSize: '14px',
        background: '#ffffff',
        mainBkg: '#f3f1ec',
        primaryColor: '#f3f1ec',
        primaryTextColor: '#1a1a1a',
        primaryBorderColor: '#d7d2c8',
        secondaryColor: '#faf9f6',
        tertiaryColor: '#fdfcf9',
        lineColor: '#8b857a',
        textColor: '#1a1a1a',
        nodeBorder: '#d7d2c8',
        clusterBkg: '#faf9f6',
        clusterBorder: '#e4e0d8',
        edgeLabelBackground: '#fbfaf7',
        titleColor: '#1a1a1a',
        ...mindmapScale,
      };
  for (const [index, block] of blocks.entries()) {
    if (signal.aborted) return;
    const source = block.dataset.source ?? decodeBase64(block.dataset.mermaid ?? '');
    if (!source.trim()) continue;
    const isMindmap = /^\s*mindmap\b/i.test(source);
    try {
      mermaid.initialize({
        startOnLoad: false,
        suppressErrorRendering: true,
        theme: 'base',
        securityLevel: 'strict',
        fontFamily: 'inherit',
        themeVariables: { ...themeVariables, fontSize: isMindmap ? '18px' : '14px' },
        mindmap: { padding: 24, maxNodeWidth: 240 },
        flowchart: { htmlLabels: true, curve: 'basis' },
      });
      const id = `mermaid-${++renderSeq}`;
      const { svg } = await mermaid.render(id, source);
      if (signal.aborted) return;
      mountMermaidViewer(block, svg, isMindmap, index + 1, signal);
    } catch (err) {
      if (signal.aborted) return;
      block.classList.add('mermaid-error');
      const notice = document.createElement('p');
      notice.className = 'mermaid-error-note';
      notice.textContent = `Mermaid 图表渲染失败：${(err as Error).message.split('\n')[0] ?? '语法错误'}`;
      const fallback = block.querySelector('.mermaid-fallback');
      if (fallback) fallback.insertAdjacentElement('afterend', notice);
      else block.appendChild(notice);
    }
  }
}

/** Zoomable / pannable / fullscreen viewer around a rendered Mermaid SVG. */
function mountMermaidViewer(block: HTMLElement, svgMarkup: string, isMindmap: boolean, index: number, signal: AbortSignal): void {
  const viewer = document.createElement('div');
  viewer.className = 'mermaid-viewer';

  const toolbar = document.createElement('div');
  toolbar.className = 'media-toolbar mermaid-toolbar';
  toolbar.innerHTML = `
    <span class="media-label">${isMindmap ? '思维导图' : '图表'}</span>
    <button type="button" data-act="out" aria-label="缩小">−</button>
    <span class="mermaid-zoom-label">100%</span>
    <button type="button" data-act="in" aria-label="放大">+</button>
    <button type="button" data-act="fit" class="mermaid-text-btn">适应宽度</button>
    <button type="button" data-act="fullscreen" aria-label="全屏" title="全屏">⛶</button>
  `;
  const canvas = document.createElement('div');
  canvas.className = 'mermaid-canvas';
  canvas.title = '拖拽平移 · Ctrl/⌘+滚轮缩放';
  const inner = document.createElement('div');
  inner.className = 'mermaid-inner';
  inner.innerHTML = svgMarkup;
  canvas.appendChild(inner);
  viewer.append(toolbar, canvas);

  block.classList.add('rendered');
  block.replaceChildren(viewer);

  const svg = inner.querySelector('svg');
  if (!svg) return;
  toolbar.append(exportButton(svg, isMindmap ? '思维导图' : '图表', index));
  svg.removeAttribute('style');
  svg.style.maxWidth = 'none';
  svg.style.height = 'auto';
  const label = toolbar.querySelector<HTMLElement>('.mermaid-zoom-label')!;

  const natural = (() => {
    const rawWidth = svg.getAttribute('width') ?? '';
    const rawHeight = svg.getAttribute('height') ?? '';
    const widthAttr = /%$/.test(rawWidth) ? Number.NaN : Number.parseFloat(rawWidth);
    const heightAttr = /%$/.test(rawHeight) ? Number.NaN : Number.parseFloat(rawHeight);
    const box = svg.viewBox?.baseVal;
    let width = Number.isFinite(widthAttr) && widthAttr > 10 ? widthAttr : box && box.width > 10 ? box.width : 0;
    let height = Number.isFinite(heightAttr) && heightAttr > 10 ? heightAttr : box && box.height > 10 ? box.height : 0;
    if (!width || !height) {
      const rect = svg.getBoundingClientRect();
      width = width || rect.width || 900;
      height = height || rect.height || 600;
    }
    return { width, height };
  })();

  let zoom = 1;
  let sizing: 'initial' | 'fit' | 'manual' = 'initial';
  const fit = () => {
    const available = Math.max(240, canvas.clientWidth - 24);
    return Math.min(1, Math.max(0.2, available / natural.width));
  };

  const apply = (next: number, anchor?: { x: number; y: number }) => {
    sizing = 'manual';
    const clamped = Math.min(4, Math.max(0.15, next));
    if (Math.abs(clamped - zoom) < 0.001) return;
    const before = anchor ?? { x: canvas.scrollLeft + canvas.clientWidth / 2, y: canvas.scrollTop + canvas.clientHeight / 2 };
    const ratioX = zoom > 0 ? before.x / zoom : 0;
    const ratioY = zoom > 0 ? before.y / zoom : 0;
    zoom = clamped;
    inner.style.width = `${natural.width * zoom}px`;
    svg.setAttribute('width', String(natural.width * zoom));
    svg.setAttribute('height', String(natural.height * zoom));
    label.textContent = `${Math.round(zoom * 100)}%`;
    canvas.scrollLeft = ratioX * zoom - canvas.clientWidth / 2;
    canvas.scrollTop = ratioY * zoom - canvas.clientHeight / 2;
  };

  const initialZoom = () => Math.min(1, Math.max(0.6, fit()));
  const applyZoom = (next: number) => {
    zoom = Math.min(4, Math.max(0.15, next));
    inner.style.width = `${natural.width * zoom}px`;
    svg.setAttribute('width', String(natural.width * zoom));
    svg.setAttribute('height', String(natural.height * zoom));
    label.textContent = `${Math.round(zoom * 100)}%`;
  };

  const reset = () => {
    sizing = 'fit';
    applyZoom(fit());
    canvas.scrollLeft = 0;
    canvas.scrollTop = 0;
  };

  // Flowcharts start fitted (never below 60%); mindmaps start at 100% so the
  // labels stay crisp and the reader pans instead of reading a shrunken map.
  // A rail opening or closing changes the reading width without a window resize.
  // Follow that width until the reader takes manual control of the zoom.
  let lastWidth = 0;
  const resize = new ResizeObserver(() => {
    if (!canvas.clientWidth || canvas.clientWidth === lastWidth) return;
    lastWidth = canvas.clientWidth;
    if (sizing === 'manual') return;
    if (sizing === 'fit') return reset();
    applyZoom(isMindmap ? 1 : initialZoom());
    canvas.scrollLeft = Math.max(0, (natural.width * zoom - canvas.clientWidth) / 2);
  });

  resize.observe(canvas);
  signal.addEventListener('abort', () => resize.disconnect(), { once: true });

  toolbar.addEventListener('click', (event) => {
    const act = (event.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'in') apply(zoom * 1.2);
    else if (act === 'out') apply(zoom / 1.2);
    else if (act === 'fit') reset();
    else if (act === 'fullscreen') {
      const on = block.classList.toggle('mermaid-fullscreen');
      document.body.classList.toggle('mermaid-lock', on);
      if (on) requestAnimationFrame(reset);
      else apply(zoom);
    }
  });

  canvas.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      apply(zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1), {
        x: event.clientX - rect.left + canvas.scrollLeft,
        y: event.clientY - rect.top + canvas.scrollTop,
      });
    },
    { passive: false },
  );

  let dragging: { x: number; y: number; left: number; top: number } | null = null;
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('button')) return;
    dragging = { x: event.clientX, y: event.clientY, left: canvas.scrollLeft, top: canvas.scrollTop };
    canvas.classList.add('dragging');
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    canvas.scrollLeft = dragging.left - (event.clientX - dragging.x);
    canvas.scrollTop = dragging.top - (event.clientY - dragging.y);
  });
  const endDrag = () => {
    dragging = null;
    canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && block.classList.contains('mermaid-fullscreen')) {
      block.classList.remove('mermaid-fullscreen');
      document.body.classList.remove('mermaid-lock');
    }
  };
  window.addEventListener('keydown', onKey, { signal });
}

/* ------------------------------------------------------------------ */
/* Jump / highlight                                                    */
/* ------------------------------------------------------------------ */

export function jumpTo(target: { pid?: string | null; anchor?: string | null }): boolean {
  const article = document.querySelector<HTMLElement>('.doc-body');
  if (!article) return false;
  let element: HTMLElement | null = null;
  if (target.pid) {
    element = article.querySelector<HTMLElement>(`[data-pid="${CSS.escape(target.pid)}"]`);
  }
  if (!element && target.anchor) {
    element = document.getElementById(target.anchor);
    if (element && !article.contains(element)) element = null;
  }
  if (!element) return false;
  const top = element.getBoundingClientRect().top + window.scrollY - 96;
  window.scrollTo({ top, behavior: 'auto' });
  element.classList.add('kh-flash');
  setTimeout(() => element?.classList.remove('kh-flash'), 2200);
  return true;
}

export interface JumpNotice {
  message: string;
  kind: 'info' | 'error';
}

/**
 * Apply a pending jump request (search hit, favorite relocation).
 * Returns a notice when the target could not be located exactly — the user is
 * never silently scrolled to a wrong place.
 */
export function applyPendingJump(article: HTMLElement): Promise<JumpNotice | null> {
  const jump = window.__KH_JUMP__;
  if (!jump) return Promise.resolve(null);
  delete window.__KH_JUMP__;
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      setTimeout(() => {
        if (!jump.favorite) {
          jumpTo({ pid: jump.pid, anchor: jump.anchor });
          resolve(null);
          return;
        }
        void import('./selection').then(({ relocate }) => {
          const result = relocate(article, jump.favorite as Parameters<typeof relocate>[1]);
          if (result.element) {
            const top = result.element.getBoundingClientRect().top + window.scrollY - 96;
            window.scrollTo({ top, behavior: 'auto' });
            result.element.classList.add('kh-flash');
            setTimeout(() => result.element?.classList.remove('kh-flash'), 2600);
            resolve(result.strategy === 'pid' ? null : { message: '原文已修改，已按上下文近似定位，请核对高亮文字', kind: 'info' });
            return;
          }
          if (jump.anchor) {
            const heading = document.getElementById(jump.anchor);
            if (heading) {
              const top = heading.getBoundingClientRect().top + window.scrollY - 96;
              window.scrollTo({ top, behavior: 'auto' });
              heading.classList.add('kh-flash');
              setTimeout(() => heading.classList.remove('kh-flash'), 2400);
              resolve({ message: '收藏的原文已被修改，已定位到最近的标题', kind: 'info' });
              return;
            }
          }
          resolve({ message: '收藏的原文已变更，无法准确定位', kind: 'error' });
        });
      }, 60);
    });
  });
}

export function navigateFromHref(hrefOrPath: string): void {
  try {
    const url = new URL(hrefOrPath, window.location.origin);
    if (url.origin !== window.location.origin) return;
    navigate(`${url.pathname.replace(/^\//, '')}${url.hash}`);
  } catch {
    navigate(hrefOrPath);
  }
}
