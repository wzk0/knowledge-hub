/**
 * Text selection capture for favorites.
 *
 * Only selections inside `[data-selectable]` (the document article) produce a
 * favorite. Selections in navigation, TOC, headers or footers are ignored —
 * that is the explicit strategy for text that cannot be mapped to a document.
 */
export interface CapturedSelection {
  quote: string;
  prefix: string;
  suffix: string;
  paragraphId: string | null;
  anchor: string | null;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

const BLOCK_SELECTOR = '[data-pid], p, li, td, th, pre, blockquote, h1, h2, h3, h4, h5, h6';
const IGNORE_ANCESTOR = 'button, a, .code-copy, .mermaid-block canvas, .toc, nav, header, footer';

function textOf(node: Node | null): string {
  return (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function closestBlock(node: Node | null, root: HTMLElement): HTMLElement | null {
  let element: HTMLElement | null = node instanceof HTMLElement ? node : (node?.parentElement ?? null);
  while (element && element !== root) {
    if (element.matches(BLOCK_SELECTOR)) return element;
    element = element.parentElement;
  }
  return root;
}

/** Nearest preceding heading anchor, used for deep links. */
export function precedingAnchor(block: HTMLElement, root: HTMLElement): string | null {
  if (block.matches('h1,h2,h3,h4,h5,h6')) return block.getAttribute('data-anchor');
  let cursor: Element | null = block;
  while (cursor && cursor !== root) {
    let sibling: Element | null = cursor.previousElementSibling;
    while (sibling) {
      if (sibling.matches('h1,h2,h3,h4,h5,h6')) return sibling.getAttribute('data-anchor');
      const nested = sibling.querySelector('h1,h2,h3,h4,h5,h6');
      if (nested) return nested.getAttribute('data-anchor');
      sibling = sibling.previousElementSibling;
    }
    cursor = cursor.parentElement;
    if (cursor && cursor.matches('h1,h2,h3,h4,h5,h6')) return cursor.getAttribute('data-anchor');
  }
  return root.querySelector('h1[data-anchor]')?.getAttribute('data-anchor') ?? null;
}

export function captureSelection(root: HTMLElement | null): CapturedSelection | null {
  if (!root) return null;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const quote = selection.toString().replace(/\s+/g, ' ').trim();
  if (!quote || quote.length < 2) return null;

  const range = selection.getRangeAt(0);
  const startNode = range.startContainer;
  if (!root.contains(startNode) || !root.contains(range.endContainer)) return null;

  const ancestor = startNode instanceof HTMLElement ? startNode : startNode.parentElement;
  if (ancestor?.closest(IGNORE_ANCESTOR)) return null;

  const block = closestBlock(startNode, root);
  if (!block) return null;
  const blockText = textOf(block);
  const index = blockText.indexOf(quote);
  const prefix = index > 0 ? blockText.slice(Math.max(0, index - 60), index) : '';
  const suffix = index >= 0 ? blockText.slice(index + quote.length, index + quote.length + 60) : '';

  const rects = range.getClientRects();
  const rect = rects.length > 0 ? (rects[0] as DOMRect) : range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;

  return {
    quote,
    prefix,
    suffix,
    paragraphId: block.closest('[data-pid]')?.getAttribute('data-pid') ?? block.getAttribute('data-pid'),
    anchor: precedingAnchor(block, root),
    rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
  };
}

/** Relocate a favorite inside a freshly rendered document. */
export interface RelocationResult {
  found: boolean;
  pid: string | null;
  anchor: string | null;
  strategy: 'pid' | 'quote' | 'context' | 'none';
  element: HTMLElement | null;
}

export function relocate(
  root: HTMLElement,
  favorite: { paragraphId: string | null; quote: string; prefix: string; suffix: string; anchor: string | null },
): RelocationResult {
  const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();
  const quote = normalize(favorite.quote);

  if (favorite.paragraphId) {
    const node = root.querySelector<HTMLElement>(`[data-pid="${CSS.escape(favorite.paragraphId)}"]`);
    if (node && normalize(node.textContent ?? '').includes(quote)) {
      return { found: true, pid: favorite.paragraphId, anchor: favorite.anchor, strategy: 'pid', element: node };
    }
  }

  const blocks = [...root.querySelectorAll<HTMLElement>('[data-pid]')];
  const exact = blocks.find((block) => normalize(block.textContent ?? '').includes(quote));
  if (exact) {
    return { found: true, pid: exact.getAttribute('data-pid'), anchor: favorite.anchor, strategy: 'quote', element: exact };
  }

  // Quote was edited: fall back to surrounding context, requiring both sides.
  if (favorite.prefix || favorite.suffix) {
    const scored = blocks
      .map((block) => {
        const text = normalize(block.textContent ?? '');
        let score = 0;
        const prefix = normalize(favorite.prefix);
        const suffix = normalize(favorite.suffix);
        if (prefix && text.includes(prefix)) score += 2;
        if (suffix && text.includes(suffix)) score += 2;
        if (score === 4) {
          // Prefer the block where prefix appears before suffix.
          const pi = text.indexOf(prefix);
          const si = text.indexOf(suffix);
          if (pi >= 0 && si > pi) score += 1;
        }
        return { block, score };
      })
      .filter((entry) => entry.score >= 2)
      .sort((a, b) => b.score - a.score);
    if (scored[0]) {
      return {
        found: true,
        pid: scored[0].block.getAttribute('data-pid'),
        anchor: favorite.anchor,
        strategy: 'context',
        element: scored[0].block,
      };
    }
  }

  return { found: false, pid: null, anchor: favorite.anchor, strategy: 'none', element: null };
}
