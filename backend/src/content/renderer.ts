/**
 * Server-side Markdown renderer.
 *
 * Rendering on the server keeps every security decision in one place and lets
 * us stamp stable paragraph ids (`data-pid`) and heading anchors into the HTML,
 * which the browser uses for favorites and search jumps.
 */
import hljs from 'highlight.js';
import katex from 'katex';
import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import sanitizeHtml from 'sanitize-html';
import type { MarkdownConfig } from '../config/schema.ts';
import { shortHash, slugify } from '../core/paths.ts';

export interface TocEntry {
  depth: number;
  id: string;
  text: string;
  pid: string;
}

export interface ParagraphEntry {
  pid: string;
  anchor: string;
  text: string;
  /** 1-based line number in the rendered body, used for "near original" hints. */
  line: number;
}

export interface RenderContext {
  spaceId: string;
  /** posix path of the document inside its space, e.g. `HIS/收费流程.md` */
  relPath: string;
  /** Absolute (site) URL builder for a document. */
  docUrl: (spaceId: string, relPath: string, anchor?: string) => string;
  /** Absolute (site) URL builder for an attachment. */
  assetUrl: (spaceId: string, relPath: string) => string;
  /** Returns false when an internal link target does not exist. */
  linkExists?: (spaceId: string, relPath: string) => boolean;
}

export interface RenderResult {
  html: string;
  toc: TocEntry[];
  paragraphs: ParagraphEntry[];
  warnings: string[];
  /** Plain text of the body (no markdown syntax), used for indexing. */
  plainText: string;
  links: { href: string; text: string; internal: boolean; broken: boolean }[];
}

const EXTERNAL_RE = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function normalizeSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function inlineText(token: any): string {
  let out = '';
  for (const child of token.children ?? []) {
    switch (child.type) {
      case 'text':
      case 'code_inline':
      case 'text_special':
        out += child.content;
        break;
      case 'image':
        out += child.content;
        break;
      case 'math_inline':
        out += child.content;
        break;
      case 'softbreak':
      case 'hardbreak':
        out += ' ';
        break;
      default:
        if (child.children) out += inlineText(child);
        break;
    }
  }
  return out;
}

const KATEX_OPTS = { throwOnError: false, strict: false, output: 'html' } as const;

function renderMath(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, { ...KATEX_OPTS, displayMode });
  } catch {
    return `<code class="math-error">${escapeHtml(tex)}</code>`;
  }
}

/** `$inline$` math rule (conservative: no leading/trailing space, no newline). */
function mathInline(state: any, silent: boolean): boolean {
  const { src, pos } = state;
  if (src[pos] !== '$') return false;
  if (src[pos + 1] === '$') return false;
  const start = pos;
  let p = pos + 1;
  const max = state.posMax;
  if (p >= max) return false;
  if (/\s/.test(src[p] as string)) return false;
  while (p < max) {
    const ch = src[p];
    if (ch === '\\') {
      p += 2;
      continue;
    }
    if (ch === '$') break;
    if (ch === '\n') return false;
    p += 1;
  }
  if (p >= max || src[p] !== '$') return false;
  const content = src.slice(start + 1, p);
  if (!content.trim() || /\s$/.test(content)) return false;
  // Avoid swallowing currency like `$5 and $10`
  if (/^\d/.test(content) && /^\d+$/.test(content)) return false;

  if (!silent) {
    const token = state.push('math_inline', 'math', 0);
    token.markup = '$';
    token.content = content;
  }
  state.pos = p + 1;
  return true;
}

/** `$$ ... $$` block math rule. */
function mathBlock(state: any, startLine: number, endLine: number, silent: boolean): boolean {
  let pos = state.bMarks[startLine] + state.tShift[startLine];
  let max = state.eMarks[startLine];
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  if (pos + 2 > max) return false;
  if (state.src.slice(pos, pos + 2) !== '$$') return false;

  let firstLine = state.src.slice(pos + 2, max);
  let lastLine = '';
  let next = startLine;
  let found = false;

  if (firstLine.trim().endsWith('$$')) {
    firstLine = firstLine.trim().slice(0, -2);
    found = true;
  }

  while (!found) {
    next += 1;
    if (next >= endLine) break;
    pos = state.bMarks[next] + state.tShift[next];
    max = state.eMarks[next];
    if (pos < max && state.sCount[next] < state.blkIndent) break;
    if (state.src.slice(pos, max).trim().endsWith('$$')) {
      found = true;
      lastLine = state.src.slice(pos, max).trim().slice(0, -2);
    }
  }

  state.line = next + 1;
  if (silent) return true;
  const token = state.push('math_block', 'math', 0);
  token.block = true;
  token.content = `${firstLine}\n${state.getLines(startLine + 1, next, state.tShift[startLine], true)}${lastLine}`;
  token.map = [startLine, state.line];
  token.markup = '$$';
  return true;
}

export interface RendererOptions {
  markdown: MarkdownConfig;
  /** Frontend route prefix, e.g. `/` or `/kb/`. */
  basePath: string;
}

export function createMarkdownRenderer(options: RendererOptions) {
  const cfg = options.markdown;
  const basePath = options.basePath.endsWith('/') ? options.basePath : `${options.basePath}/`;
  const allowRawHtml = cfg.allow_html;

  const md = new MarkdownIt({
    html: allowRawHtml,
    linkify: cfg.linkify,
    breaks: cfg.breaks,
    typographer: cfg.typographer,
    highlight(str: string, lang: string): string {
      if (!cfg.highlight.enabled) return '';
      const language = (lang || '').split(/\s+/)[0]?.toLowerCase() ?? '';
      if (language && language !== 'text' && language !== 'plain' && hljs.getLanguage(language)) {
        try {
          const out = hljs.highlight(str, { language, ignoreIllegals: true }).value;
          return `<pre class="hljs" data-lang="${escapeHtml(language)}"><code class="language-${escapeHtml(language)}">${out}</code></pre>`;
        } catch {
          /* fall through to plain */
        }
      }
      return `<pre class="hljs" data-lang="${escapeHtml(language)}"><code>${escapeHtml(str)}</code></pre>`;
    },
  });

  if (cfg.math.enabled) {
    md.inline.ruler.after('escape', 'math_inline', mathInline);
    md.block.ruler.after('blockquote', 'math_block', mathBlock, {
      alt: ['paragraph', 'reference', 'blockquote', 'list'],
    });
    md.renderer.rules.math_inline = (tokens, idx) => renderMath(tokens[idx]?.content ?? '', false);
    md.renderer.rules.math_block = (tokens, idx) =>
      `<div class="math-block" data-pid="${tokens[idx]?.attrGet('data-pid') ?? ''}">${renderMath(tokens[idx]?.content ?? '', true)}</div>`;
  }

  md.use(taskLists, { enabled: true, label: false, labelAfter: false });

  /* ---------------------------------------------------------------- */
  /* render: rewrite links, images, headings, paragraph ids            */
  /* ---------------------------------------------------------------- */
  const state: { ctx: RenderContext; warnings: string[]; links: RenderResult['links'] } = {
    ctx: undefined as unknown as RenderContext,
    warnings: [],
    links: [],
  };

  function resolveDocLink(href: string, ctx: RenderContext): { url: string; internal: boolean; broken: boolean } {
    let raw = href.trim();
    if (!raw) return { url: '', internal: false, broken: false };
    if (raw.startsWith('#')) return { url: raw, internal: false, broken: false };
    if (EXTERNAL_RE.test(raw) || /^(https?|mailto|tel|ftp):/i.test(raw)) return { url: raw, internal: false, broken: false };
    const [pathPart, hash] = raw.split('#');
    const [filePart] = (pathPart ?? '').split('?');
    let rel = safeDecodeLocal(filePart ?? '');
    if (rel.startsWith('/')) return { url: `${basePath}${rel.replace(/^\/+/, '')}`, internal: true, broken: false };
    const baseDir = ctx.relPath.includes('/') ? ctx.relPath.slice(0, ctx.relPath.lastIndexOf('/') + 1) : '';
    try {
      rel = normalizeLocal(baseDir + rel);
    } catch {
      return { url: raw, internal: true, broken: true };
    }
    if (/\.(md|markdown)$/i.test(rel)) {
      const exists = ctx.linkExists ? ctx.linkExists(ctx.spaceId, rel) : true;
      return { url: ctx.docUrl(ctx.spaceId, rel, hash), internal: true, broken: !exists };
    }
    const exists = ctx.linkExists ? ctx.linkExists(ctx.spaceId, rel) : true;
    return { url: ctx.assetUrl(ctx.spaceId, rel), internal: true, broken: !exists };
  }

  md.renderer.rules.link_open = (tokens, idx, opts, _env, self) => {
    const token = tokens[idx];
    if (!token) return '';
    const href = token.attrGet('href') ?? '';
    const resolved = resolveDocLink(href, state.ctx);
    token.attrSet('href', resolved.url);
    if (resolved.internal) {
      token.attrSet('data-internal', '1');
      if (resolved.broken) {
        token.attrSet('data-broken', '1');
        if (state.warnings.length < 20) state.warnings.push(`内部链接不存在: ${href}`);
      }
    } else if (href && !href.startsWith('#')) {
      if (cfg.links.external_new_tab) token.attrSet('target', '_blank');
      if (cfg.links.external_rel) token.attrSet('rel', cfg.links.external_rel);
    }
    let text = '';
    for (let i = idx + 1; i < tokens.length; i += 1) {
      const t = tokens[i];
      if (!t) break;
      if (t.type === 'link_close') break;
      if (t.type === 'inline' && t.children) text += inlineText(t);
      else if (t.content) text += t.content;
    }
    state.links.push({ href: resolved.url, text: normalizeSpaces(text).slice(0, 200), internal: resolved.internal, broken: resolved.broken });
    return self.renderToken(tokens, idx, opts);
  };

  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return '';
    const src = token.attrGet('src') ?? '';
    const alt = token.content || token.attrGet('alt') || '';
    let url = src;
    if (!EXTERNAL_RE.test(src) && !SCHEME_RE.test(src)) {
      const baseDir = state.ctx.relPath.includes('/') ? state.ctx.relPath.slice(0, state.ctx.relPath.lastIndexOf('/') + 1) : '';
      try {
        url = state.ctx.assetUrl(state.ctx.spaceId, normalizeLocal(baseDir + safeDecodeLocal(src)));
      } catch {
        url = src;
      }
    } else if (SCHEME_RE.test(src)) {
      const protocol = (SCHEME_RE.exec(src)?.[0] ?? '').replace(':', '').toLowerCase();
      if (!cfg.images.allowed_protocols.includes(protocol)) {
        if (state.warnings.length < 20) state.warnings.push(`图片协议被拒绝: ${src}`);
        url = '';
      }
    }
    const attrs: Record<string, string> = { alt, loading: 'lazy', decoding: 'async' };
    if (url) attrs.src = url;
    const title = token.attrGet('title');
    if (title) attrs.title = title;
    const rendered = Object.entries(attrs)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${k}="${escapeHtml(v)}"`)
      .join(' ');
    return `<img ${rendered}>`;
  };

  md.renderer.rules.table_open = (tokens, idx) => {
    const token = tokens[idx];
    const attrs = token ? (md.renderer as unknown as { renderAttrs(t: unknown): string }).renderAttrs(token) : '';
    return `<div class="table-wrap"><table${attrs}>`;
  };
  md.renderer.rules.table_close = () => '</table></div>';

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return '';
    const info = (token.info || '').trim();
    const lang = info.split(/\s+/)[0]?.toLowerCase() ?? '';
    const body = token.content;
    if (cfg.mermaid.enabled && lang === 'mermaid') {
      const encoded = Buffer.from(body, 'utf8').toString('base64');
      return `<div class="mermaid-block" data-pid="${token.attrGet('data-pid') ?? ''}" data-mermaid="${encoded}"><pre class="mermaid-fallback">${escapeHtml(body)}</pre></div>\n`;
    }
    const highlighted = md.options.highlight ? md.options.highlight(body, lang, '') : '';
    const html = highlighted || `<pre class="hljs"><code>${escapeHtml(body.replace(/\n$/, ''))}</code></pre>`;
    return `<div class="code-block" data-pid="${token.attrGet('data-pid') ?? ''}" data-lang="${escapeHtml(lang)}">${html}</div>\n`;
  };

  /* Assign ids/anchors to headings and pids to block elements. */
  function prepareTokens(tokens: any[]): { toc: TocEntry[]; paragraphs: ParagraphEntry[] } {
    const toc: TocEntry[] = [];
    const paragraphs: ParagraphEntry[] = [];
    const slugCounts = new Map<string, number>();
    const pidCounts = new Map<string, number>();
    let currentAnchor = '';
    let inTable = false;
    const tableBuffer: string[] = [];
    let tableStartIndex = -1;

    const pidFor = (text: string): string => {
      const h = shortHash(normalizeSpaces(text) || 'empty', 8);
      const seen = pidCounts.get(h) ?? 0;
      pidCounts.set(h, seen + 1);
      return seen === 0 ? `p-${h}` : `p-${h}-${seen}`;
    };

    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (!token) continue;

      if (token.type === 'heading_open') {
        const inline = tokens[i + 1];
        const text = inline && inline.type === 'inline' ? normalizeSpaces(inlineText(inline)) : '';
        const baseSlug = slugify(text, cfg.anchors.style);
        const slugBase = cfg.anchors.prefix ? `${cfg.anchors.prefix}${baseSlug}` : baseSlug;
        const seen = slugCounts.get(slugBase) ?? 0;
        slugCounts.set(slugBase, seen + 1);
        const id = cfg.anchors.duplicate_suffix && seen > 0 ? `${slugBase}-${seen}` : slugBase;
        const pid = pidFor(text);
        token.attrSet('id', id);
        token.attrSet('data-anchor', id);
        token.attrSet('data-pid', pid);
        token.attrSet('class', 'heading');
        const depth = Number(token.tag.slice(1));
        currentAnchor = id;
        toc.push({ depth, id, text, pid });
        paragraphs.push({ pid, anchor: id, text, line: (token.map?.[0] ?? 0) + 1 });
        continue;
      }

      if (token.type === 'paragraph_open') {
        const inline = tokens[i + 1];
        if (inline && inline.type === 'inline') {
          const text = normalizeSpaces(inlineText(inline));
          if (text) {
            const pid = pidFor(text);
            token.attrSet('data-pid', pid);
            paragraphs.push({ pid, anchor: currentAnchor, text, line: (token.map?.[0] ?? 0) + 1 });
          }
        }
        continue;
      }

      if (token.type === 'list_item_open') {
        // Tight list items have no paragraph token: use the item text so any
        // selection inside a list can still be anchored.
        const inline = tokens[i + 1];
        if (inline && inline.type === 'inline') {
          const text = normalizeSpaces(inlineText(inline));
          if (text) {
            const pid = pidFor(text);
            token.attrSet('data-pid', pid);
            paragraphs.push({ pid, anchor: currentAnchor, text, line: (token.map?.[0] ?? 0) + 1 });
          }
        }
        continue;
      }

      if (token.type === 'fence') {
        const text = normalizeSpaces(token.content).slice(0, 400);
        token.attrSet('data-pid', pidFor(text || `code-${i}`));
        continue;
      }

      if (token.type === 'table_open') {
        inTable = true;
        tableStartIndex = i;
        tableBuffer.length = 0;
        continue;
      }
      if (token.type === 'table_close') {
        inTable = false;
        const tableToken = tokens[tableStartIndex];
        const text = normalizeSpaces(tableBuffer.join(' '));
        if (tableToken && text) {
          const pid = pidFor(text);
          tableToken.attrSet('data-pid', pid);
          paragraphs.push({ pid, anchor: currentAnchor, text, line: (tableToken.map?.[0] ?? 0) + 1 });
        }
        continue;
      }
      if (inTable && token.type === 'inline') {
        tableBuffer.push(inlineText(token));
      }
      if (token.type === 'math_block') {
        const text = normalizeSpaces(token.content).slice(0, 200);
        token.attrSet('data-pid', pidFor(text || `math-${i}`));
      }
    }
    return { toc, paragraphs };
  }

  function sanitize(html: string): string {
    return sanitizeHtml(html, {
      allowedTags: [
        ...sanitizeHtml.defaults.allowedTags,
        'img', 'figure', 'figcaption', 'details', 'summary', 'del', 'ins', 'mark', 'sup', 'sub',
        'input', 'div', 'span', 'section', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'kbd', 'abbr',
      ],
      allowedAttributes: {
        '*': ['class', 'id', 'title', 'lang', 'dir', 'style', 'data-pid', 'data-anchor', 'data-level', 'data-lang', 'data-mermaid', 'data-internal', 'data-broken'],
        a: ['href', 'name', 'target', 'rel'],
        img: ['src', 'alt', 'width', 'height', 'loading', 'decoding', 'srcset'],
        td: ['colspan', 'rowspan', 'align'],
        th: ['colspan', 'rowspan', 'align', 'scope'],
        input: ['type', 'checked', 'disabled'],
        code: ['class'],
        pre: ['class', 'data-lang'],
        div: ['class', 'data-pid', 'data-mermaid', 'data-lang'],
      },
      allowedSchemes: ['http', 'https', 'mailto', 'tel'],
      allowedSchemesByTag: { img: ['http', 'https', 'data'] },
      allowProtocolRelative: false,
      allowedStyles: {
        '*': {
          height: [/^[\d.]+(px|em|rem|ex|%)$/],
          'vertical-align': [/^[\d.-]+(px|em|rem|ex|%)?$/],
          'margin-left': [/^[\d.-]+(em|rem|px|ex)$/],
          'margin-right': [/^[\d.-]+(em|rem|px|ex)$/],
          top: [/^[\d.-]+(em|rem|px|ex)$/],
          'font-size': [/^[\d.]+(em|rem|px|ex|%)$/],
        },
      },
      transformTags: {
        a: (tagName, attribs) => {
          const href = attribs.href ?? '';
          if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^(https?|mailto|tel):/i.test(href)) {
            return { tagName, attribs: { ...attribs, href: '#' } };
          }
          return { tagName, attribs };
        },
      },
    });
  }

  const render = (markdownSource: string, ctx: RenderContext): RenderResult => {
    state.ctx = ctx;
    state.warnings = [];
    state.links = [];

    const env = {};
    const tokens = md.parse(markdownSource, env);
    const { toc, paragraphs } = prepareTokens(tokens);
    let html = md.renderer.render(tokens, md.options, env);
    if (allowRawHtml && cfg.sanitize_html) html = sanitize(html);

    const plainText = normalizeSpaces(paragraphs.map((p) => p.text).join('\n')).slice(0, 400_000);
    return { html, toc, paragraphs, warnings: state.warnings, plainText, links: state.links };
  };

  return Object.assign(render, {
    /** Parse a document without rendering: used by the search index so that
     *  paragraph ids stay identical to what the reader sees. */
    structure: (source: string) => prepareTokens(md.parse(source, {})),
  }) as Renderer & {
    structure: (source: string) => { toc: TocEntry[]; paragraphs: ParagraphEntry[] };
  };
}

function safeDecodeLocal(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

/** Resolve `../` inside a space root; throws on escape. */
function normalizeLocal(rel: string): string {
  const out: string[] = [];
  for (const part of rel.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) throw new Error('escape');
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/');
}

export type Renderer = (markdownSource: string, ctx: RenderContext) => RenderResult;
