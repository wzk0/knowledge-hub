/**
 * Client-side enhancements for server-rendered Markdown:
 *   - code copy buttons
 *   - lazy Mermaid rendering (and re-render on theme change)
 *   - internal link interception so navigation stays inside the SPA
 *   - jump/highlight for search hits and favorite relocation
 */
import { navigate } from './router';

interface EnhanceOptions {
  mermaid: boolean;
  onInternalLink: (path: string) => void;
}

const COPY_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 5.5A1.5 1.5 0 0 0 13.5 4H5.5A1.5 1.5 0 0 0 4 5.5v8A1.5 1.5 0 0 0 5.5 15"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 12.5 5 5L20 6.5"/></svg>';

export function enhanceArticle(article: HTMLElement, options: EnhanceOptions): () => void {
  addCopyButtons(article);
  const removeLinks = interceptInternalLinks(article, options.onInternalLink);
  let disposed = false;
  if (options.mermaid) {
    void renderMermaid(article);
  }
  const onTheme = () => {
    if (!disposed) void renderMermaid(article);
  };
  window.addEventListener('kh:theme-applied', onTheme);
  return () => {
    disposed = true;
    removeLinks();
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

export async function renderMermaid(article: HTMLElement): Promise<void> {
  const blocks = [...article.querySelectorAll<HTMLElement>('[data-mermaid]')];
  if (blocks.length === 0) return;
  const mermaid = await loadMermaid();
  if (!mermaid) {
    for (const block of blocks) block.classList.add('mermaid-unavailable');
    return;
  }
  const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'default';
  try {
    mermaid.initialize({ startOnLoad: false, theme, securityLevel: 'strict', fontFamily: 'inherit' });
  } catch {
    /* keep previous config */
  }
  for (const block of blocks) {
    const source = decodeBase64(block.dataset.mermaid ?? '');
    if (!source.trim()) continue;
    const id = `mermaid-${++renderSeq}`;
    try {
      const { svg } = await mermaid.render(id, source);
      const holder = document.createElement('div');
      holder.className = 'mermaid-svg';
      holder.innerHTML = svg;
      block.replaceChildren(holder);
      block.classList.add('rendered');
    } catch (err) {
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
