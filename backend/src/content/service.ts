/**
 * Content engine: scan space roots, parse metadata, build the navigation tree,
 * render documents and resolve attachments. All knowledge access goes through
 * here so path safety and caching live in one module.
 */
import { createReadStream, promises as fsp } from 'node:fs';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { RawConfig, SpaceConfig } from '../config/schema.ts';
import type { Logger } from '../core/logger.ts';
import { dirOf, orderKey, PathError, safeResolve, titleFromPath } from '../core/paths.ts';
import { parseFrontMatter, toDate, toStringArray } from './frontmatter.ts';
import { createMarkdownRenderer, type ParagraphEntry, type RenderResult, type TocEntry } from './renderer.ts';

export interface DocMeta {
  rel: string;
  title: string;
  description: string;
  tags: string[];
  category: string;
  order: number;
  updatedAt: string;
  createdAt: string;
  draft: boolean;
  hidden: boolean;
  extra: Record<string, unknown>;
}

export interface DocEntry {
  rel: string;
  mtimeMs: number;
  size: number;
  meta: DocMeta;
  fmError?: string;
}

export interface DocContent {
  meta: DocMeta;
  body: string;
  raw: string;
  frontmatter: Record<string, unknown>;
  warnings: string[];
  mtimeMs: number;
  size: number;
}

export interface RenderedDoc extends DocContent {
  spaceId: string;
  rendered: RenderResult;
}

export interface TreeNode {
  type: 'dir' | 'doc';
  name: string;
  path: string;
  title: string;
  description?: string;
  tags?: string[];
  updatedAt?: string;
  order?: number;
  children?: TreeNode[];
  childCount?: number;
  /** Set by the API when the node (or any descendant) contains a Mermaid diagram. */
  hasDiagram?: boolean;
  /** Set by the API when the node (or any descendant) contains a Mermaid mindmap. */
  hasMindmap?: boolean;
}

/** Browsing fallback only. Do not invent front matter or change search ranking. */
export function browseCategory(meta: DocMeta): string {
  const slash = meta.rel.indexOf('/');
  return meta.category || (slash > 0 ? displayName(meta.rel.slice(0, slash)) : '未分类');
}

function buildTopics(docs: DocEntry[], spaceId: string) {
  const tag = new Map<string, DocEntry[]>();
  const category = new Map<string, DocEntry[]>();
  const add = (index: Map<string, DocEntry[]>, key: string, doc: DocEntry) => {
    const entries = index.get(key);
    if (entries) entries.push(doc);
    else index.set(key, [doc]);
  };
  for (const doc of docs) {
    if (doc.meta.hidden || doc.meta.draft) continue;
    for (const name of doc.meta.tags) add(tag, name, doc);
    add(category, browseCategory(doc.meta), doc);
  }
  const summarize = (index: Map<string, DocEntry[]>) => [...index]
    .map(([name, entries]) => ({ name, count: entries.length }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  return {
    tag, category,
    tags: summarize(tag).map(({ name, count }) => ({ tag: name, count, spaces: [spaceId] })),
    categories: summarize(category),
  };
}

export interface SpaceSnapshot {
  topics: ReturnType<typeof buildTopics>;
  spaceId: string;
  root: string;
  docs: DocEntry[];
  byRel: Map<string, DocEntry>;
  tree: TreeNode[];
  order: string[];
  scannedAt: number;
  totalBytes: number;
  warnings: string[];
}

const HEAD_BYTES = 8192;

function isHidden(name: string): boolean {
  return name.startsWith('.') || name.startsWith('_') && false;
}

function sortDocs(a: DocEntry, b: DocEntry, mode: SpaceConfig['sort']): number {
  if (mode === 'mtime') return b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel);
  if (mode === 'frontmatter') return a.meta.order - b.meta.order || a.rel.localeCompare(b.rel);
  const da = dirOf(a.rel);
  const db = dirOf(b.rel);
  if (da !== db) return da.localeCompare(db);
  return orderKey(a.rel).localeCompare(orderKey(b.rel)) || a.meta.title.localeCompare(b.meta.title, 'zh-Hans-CN');
}

export class ContentService {
  private readonly config: RawConfig;
  private readonly logger: Logger;
  private readonly rootOverrides = new Map<string, string>();
  private readonly snapshots = new Map<string, SpaceSnapshot>();
  private readonly metaCache = new Map<string, { mtimeMs: number; size: number; meta: DocMeta; fmError?: string }>();
  private readonly renderer: ReturnType<typeof createMarkdownRenderer>;
  private scansInFlight = new Map<string, Promise<SpaceSnapshot>>();
  private readonly renderCache = new Map<string, { mtimeMs: number; size: number; at: number; result: RenderedDoc }>();

  constructor(config: RawConfig, logger: Logger) {
    this.config = config;
    this.logger = logger.child('content');
    this.renderer = createMarkdownRenderer({ markdown: config.markdown, basePath: config.app.base_path });
  }

  get spaces(): SpaceConfig[] {
    return this.config.spaces;
  }

  /** The single knowledge space this site serves. */
  get space0(): SpaceConfig {
    const space = this.config.spaces[0];
    if (!space) throw new PathError('no knowledge space configured', 'UNKNOWN_SPACE');
    return space;
  }

  space(spaceId: string): SpaceConfig | undefined {
    return this.config.spaces.find((s) => s.id === spaceId);
  }

  /** Git sync can swap the content root (symlink) without touching config. */
  setRootOverride(spaceId: string, root: string): void {
    this.rootOverrides.set(spaceId, root);
    this.snapshots.delete(spaceId);
  }

  rootFor(spaceId: string): string {
    const space = this.space(spaceId);
    if (!space) throw new PathError(`unknown space: ${spaceId}`, 'UNKNOWN_SPACE');
    return this.rootOverrides.get(spaceId) ?? space.root;
  }

  isCurrent(snapshot: SpaceSnapshot): boolean {
    return this.snapshots.get(snapshot.spaceId) === snapshot;
  }

  invalidate(spaceId?: string): void {
    if (spaceId) this.snapshots.delete(spaceId);
    else this.snapshots.clear();
  }

  /** Full scan of a space root (cached until invalidated or TTL expiry by caller). */
  async scan(spaceId: string, opts: { force?: boolean } = {}): Promise<SpaceSnapshot> {
    const cached = this.snapshots.get(spaceId);
    if (cached && !opts.force) return cached;
    const inflight = this.scansInFlight.get(spaceId);
    if (inflight) return inflight;
    const task = this.doScan(spaceId).finally(() => this.scansInFlight.delete(spaceId));
    this.scansInFlight.set(spaceId, task);
    return task;
  }

  private async doScan(spaceId: string): Promise<SpaceSnapshot> {
    const space = this.space(spaceId);
    if (!space) throw new PathError(`unknown space: ${spaceId}`, 'UNKNOWN_SPACE');
    const root = this.rootFor(spaceId);
    const warnings: string[] = [];
    const docs: DocEntry[] = [];
    const startedAt = Date.now();

    let entries: { abs: string; rel: string; mtimeMs: number; size: number }[] = [];
    try {
      entries = await this.walk(root, space, warnings);
    } catch (err) {
      this.logger.warn(`scan failed for space ${spaceId}`, { root, error: (err as Error).message });
      warnings.push(`无法读取内容目录: ${(err as Error).message}`);
    }

    let totalBytes = 0;
    for (const entry of entries) {
      totalBytes += entry.size;
      const meta = await this.extractMeta(entry.abs, entry.rel, space, entry.mtimeMs, entry.size);
      const doc: DocEntry = { rel: entry.rel, mtimeMs: entry.mtimeMs, size: entry.size, meta: meta.meta };
      if (meta.fmError) doc.fmError = meta.fmError;
      docs.push(doc);
    }
    docs.sort((a, b) => sortDocs(a, b, space.sort));

    const byRel = new Map(docs.map((d) => [d.rel, d]));
    const tree = buildTree(docs, space);
    const snapshot: SpaceSnapshot = {
      spaceId,
      root,
      docs,
      byRel,
      topics: buildTopics(docs, spaceId),
      tree,
      order: docs.map((d) => d.rel),
      scannedAt: Date.now(),
      totalBytes,
      warnings,
    };
    this.snapshots.set(spaceId, snapshot);
    this.logger.debug(`scanned space ${spaceId}`, { docs: docs.length, ms: Date.now() - startedAt, warnings: warnings.length });
    return snapshot;
  }

  private async walk(root: string, space: SpaceConfig, warnings: string[]): Promise<{ abs: string; rel: string; mtimeMs: number; size: number }[]> {
    const out: { abs: string; rel: string; mtimeMs: number; size: number }[] = [];
    const excludeDirs = new Set(
      [...space.exclude.dirs, ...this.config.search.exclude.dirs].map((d) => d.replace(/^\/+|\/+$/g, '')),
    );
    const excludeFiles = new Set([...space.exclude.files, ...this.config.search.exclude.files]);
    const extensions = new Set(space.include_extensions.map((e) => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`)));

    const exists = await fsp
      .stat(root)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (!exists) {
      warnings.push(`内容目录不存在: ${root}`);
      return out;
    }

    const stack: string[] = [''];
    while (stack.length) {
      const relDir = stack.pop() as string;
      const absDir = relDir ? path.join(root, relDir) : root;
      let dirEntries: import('node:fs').Dirent[];
      try {
        dirEntries = await fsp.readdir(absDir, { withFileTypes: true });
      } catch (err) {
        warnings.push(`读取目录失败 ${relDir || '.'}: ${(err as Error).message}`);
        continue;
      }
      for (const dirent of dirEntries) {
        const name = dirent.name;
        const rel = relDir ? `${relDir}/${name}` : name;
        if (dirent.isDirectory()) {
          if (excludeDirs.has(name) || excludeDirs.has(rel)) continue;
          if (space.hidden_files === 'skip' && isHidden(name)) continue;
          stack.push(rel);
          continue;
        }
        if (!dirent.isFile()) continue; // symlinks & specials are not served
        if (excludeFiles.has(name) || excludeFiles.has(rel)) continue;
        if (space.hidden_files === 'skip' && isHidden(name)) continue;
        const ext = path.extname(name).toLowerCase();
        if (!extensions.has(ext)) continue;
        const abs = path.join(absDir, name);
        try {
          const stat = await fsp.stat(abs);
          if (!stat.isFile()) continue;
          if (stat.size > space.max_document_size) {
            warnings.push(`文档超过大小限制被跳过: ${rel} (${stat.size} bytes)`);
            continue;
          }
          if (stat.size === 0) continue;
          out.push({ abs, rel, mtimeMs: stat.mtimeMs, size: stat.size });
        } catch {
          warnings.push(`无法读取文件信息: ${rel}`);
        }
      }
    }
    return out;
  }

  private async extractMeta(abs: string, rel: string, space: SpaceConfig, mtimeMs: number, size: number): Promise<{ meta: DocMeta; fmError?: string }> {
    const cached = this.metaCache.get(abs);
    if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
      return cached.fmError ? { meta: cached.meta, fmError: cached.fmError } : { meta: cached.meta };
    }
    let head = '';
    try {
      const handle = await fsp.open(abs, 'r');
      try {
        const buf = Buffer.alloc(Math.min(HEAD_BYTES, size));
        await handle.read(buf, 0, buf.length, 0);
        head = buf.toString('utf8');
      } finally {
        await handle.close();
      }
    } catch {
      head = '';
    }
    const parsed = space.frontmatter.enabled ? parseFrontMatter(head) : { data: {}, body: head, raw: '' };
    const meta = metaFrom(rel, parsed.data, mtimeMs, firstHeading(parsed.body));
    if (parsed.error) meta.extra['frontmatterError'] = parsed.error;
    const result = parsed.error ? { meta, fmError: parsed.error } : { meta };
    this.metaCache.set(abs, { mtimeMs, size, ...result });
    return result;
  }

  async read(spaceId: string, rel: string, opts: { agent?: boolean } = {}): Promise<DocContent> {
    const space = this.space(spaceId);
    if (!space) throw new PathError(`unknown space: ${spaceId}`, 'UNKNOWN_SPACE');
    const root = this.rootFor(spaceId);
    const abs = safeResolve(root, rel, {
      mustExist: true,
      rejectSymlinkEscape: opts.agent || this.config.security.paths.reject_symlinks_outside_root,
      followSymlinks: !opts.agent && this.config.security.paths.follow_symlinks,
    });
    const stat = await fsp.stat(abs);
    if (!stat.isFile()) throw new PathError('not a file', 'NOT_FOUND');
    if (stat.size > this.config.performance.max_document_read_size || (opts.agent && stat.size > this.config.agent.knowledge.max_file_bytes)) {
      throw new PathError(`文档超过读取上限 (${stat.size} bytes)`, 'TOO_LARGE');
    }
    const raw = await fsp.readFile(abs, 'utf8');
    const parsed = space.frontmatter.enabled ? parseFrontMatter(raw) : { data: {}, body: raw, raw: '', error: undefined };
    const warnings: string[] = [];
    if (parsed.error) warnings.push(space.frontmatter.strict ? `front matter 错误: ${parsed.error}` : parsed.error);
    const meta = metaFrom(rel, parsed.data, stat.mtimeMs, firstHeading(parsed.body));
    this.metaCache.set(abs, { mtimeMs: stat.mtimeMs, size: stat.size, meta });
    return {
      meta,
      body: parsed.body,
      raw,
      frontmatter: parsed.data,
      warnings,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    };
  }

  async render(spaceId: string, rel: string): Promise<RenderedDoc> {
    const cacheCfg = this.config.cache;
    const key = `${spaceId}\u0000${rel}`;
    const cached = cacheCfg.enabled && cacheCfg.documents.enabled ? this.renderCache.get(key) : undefined;
    if (cached) {
      if (Date.now() - cached.at < cacheCfg.documents.ttl) {
        try {
          const abs = safeResolve(this.rootFor(spaceId), rel, { mustExist: true });
          const stat = await fsp.stat(abs);
          if (stat.mtimeMs === cached.mtimeMs && stat.size === cached.size) return cached.result;
        } catch {
          this.renderCache.delete(key);
        }
      } else {
        this.renderCache.delete(key);
      }
    }
    const content = await this.read(spaceId, rel);
    const rendered = this.renderer(content.body, {
      spaceId,
      relPath: rel,
      docUrl: (sid, target, anchor) => docUrl(this.config, sid, target, anchor),
      assetUrl: (sid, target) => assetUrl(this.config, sid, target),
      linkExists: (sid, target) => this.exists(sid, target),
    });
    const warnings = [...content.warnings, ...rendered.warnings];
    const result: RenderedDoc = { ...content, spaceId, rendered, warnings };
    if (cacheCfg.enabled && cacheCfg.documents.enabled) {
      if (this.renderCache.size >= cacheCfg.documents.max_entries) {
        const oldest = [...this.renderCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) this.renderCache.delete(oldest[0]);
      }
      this.renderCache.set(key, { mtimeMs: content.mtimeMs, size: content.size, at: Date.now(), result });
    }
    return result;
  }

  /** Paragraph/heading structure without producing HTML (used by the indexer). */
  structureOf(body: string): { toc: TocEntry[]; paragraphs: ParagraphEntry[] } {
    return this.renderer.structure(body);
  }

  exists(spaceId: string, rel: string): boolean {
    try {
      const root = this.rootFor(spaceId);
      const abs = safeResolve(root, rel, { rejectSymlinkEscape: true, followSymlinks: this.config.security.paths.follow_symlinks });
      const st = statSyncSafe(abs);
      return !!st && st.isFile();
    } catch {
      return false;
    }
  }

  /** Attachments: extension whitelist + path safety. */
  async attachment(spaceId: string, rel: string): Promise<{ abs: string; size: number; mtimeMs: number; ext: string }> {
    const space = this.space(spaceId);
    if (!space) throw new PathError(`unknown space: ${spaceId}`, 'UNKNOWN_SPACE');
    const ext = path.extname(rel).toLowerCase();
    if (!this.config.security.paths.allowed_attachment_extensions.includes(ext)) {
      throw new PathError(`附件类型不允许: ${ext || '(none)'}`, 'EXT_NOT_ALLOWED');
    }
    if (ext === '.svg' && !this.config.security.allow_svg) throw new PathError('svg disabled', 'EXT_NOT_ALLOWED');
    const root = this.rootFor(spaceId);
    const abs = safeResolve(root, rel, {
      mustExist: true,
      rejectSymlinkEscape: this.config.security.paths.reject_symlinks_outside_root,
      followSymlinks: this.config.security.paths.follow_symlinks,
    });
    const stat = await fsp.stat(abs);
    if (!stat.isFile()) throw new PathError('not a file', 'NOT_FOUND');
    if (stat.size > 64 * 1024 * 1024) throw new PathError('attachment too large', 'TOO_LARGE');
    return { abs, size: stat.size, mtimeMs: stat.mtimeMs, ext };
  }

  async tree(spaceId: string): Promise<{ tree: TreeNode[]; docs: DocEntry[]; warnings: string[] }> {
    const snap = await this.scan(spaceId);
    return { tree: snap.tree, docs: snap.docs, warnings: snap.warnings };
  }

  async doc(spaceId: string, rel: string): Promise<{
    doc: RenderedDoc;
    prev: { path: string; title: string } | null;
    next: { path: string; title: string } | null;
    related: { path: string; title: string; description: string; reason: string }[];
    breadcrumbs: { name: string; path: string; type: 'space' | 'dir' | 'doc' }[];
    index: number;
    total: number;
  }> {
    const snap = await this.scan(spaceId);
    const doc = await this.render(spaceId, rel);
    const idx = snap.order.indexOf(rel);
    const prev = idx > 0 ? snap.docs[idx - 1] : null;
    const next = idx >= 0 && idx < snap.docs.length - 1 ? snap.docs[idx + 1] : null;
    const related = this.relatedDocs(snap, doc.meta);
    const parts = rel.split('/');
    const breadcrumbs: { name: string; path: string; type: 'space' | 'dir' | 'doc' }[] = [];
    const space = this.space(spaceId);
    breadcrumbs.push({ name: space?.name ?? spaceId, path: '', type: 'space' });
    let acc = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      acc = acc ? `${acc}/${parts[i]}` : (parts[i] as string);
      breadcrumbs.push({ name: parts[i] as string, path: `d/${acc}`, type: 'dir' });
    }
    breadcrumbs.push({ name: doc.meta.title, path: `d/${rel}`, type: 'doc' });
    return {
      doc,
      prev: prev ? { path: prev.rel, title: prev.meta.title } : null,
      next: next ? { path: next.rel, title: next.meta.title } : null,
      related,
      breadcrumbs,
      index: idx,
      total: snap.docs.length,
    };
  }

  private relatedDocs(snap: SpaceSnapshot, meta: DocMeta): { path: string; title: string; description: string; reason: string }[] {
    const tags = new Set(meta.tags);
    const dir = dirOf(meta.rel);
    const scored: { entry: DocEntry; score: number; reason: string }[] = [];
    for (const entry of snap.docs) {
      if (entry.rel === meta.rel) continue;
      let score = 0;
      const reasons: string[] = [];
      const shared = entry.meta.tags.filter((t) => tags.has(t));
      if (shared.length) {
        score += shared.length * 3;
        reasons.push(`标签: ${shared.slice(0, 3).join('、')}`);
      }
      if (dir && dirOf(entry.rel) === dir) {
        score += 2;
        reasons.push('同目录');
      }
      if (entry.meta.category && entry.meta.category === meta.category) {
        score += 1.5;
        reasons.push(`分类: ${meta.category}`);
      }
      if (score <= 0) continue;
      scored.push({ entry, score, reason: reasons.join(' · ') });
    }
    scored.sort((a, b) => b.score - a.score || b.entry.mtimeMs - a.entry.mtimeMs);
    return scored.slice(0, this.config.ui.related_limit).map((s) => ({
      path: s.entry.rel,
      title: s.entry.meta.title,
      description: s.entry.meta.description,
      reason: s.reason,
    }));
  }

  async recent(limit: number, spaceIds?: string[]): Promise<{ spaceId: string; spaceName: string; path: string; title: string; description: string; updatedAt: string; tags: string[]; category: string }[]> {
    const spaces = this.spaces.filter((s) => !spaceIds || spaceIds.includes(s.id));
    const rows = await Promise.all(
      spaces.map(async (space) => {
        const snap = await this.scan(space.id).catch(() => null);
        if (!snap) return [];
        const contentDocs = snap.docs.filter((d) => !d.meta.hidden && !d.meta.draft && !/^(readme|index)\.(md|markdown)$/i.test(path.posix.basename(d.rel)));
        const pool = contentDocs.length > 0 ? contentDocs : snap.docs.filter((d) => !d.meta.hidden && !d.meta.draft);
        return pool
          .slice()
          .sort((a, b) => b.mtimeMs - a.mtimeMs)
          .slice(0, limit)
          .map((d) => ({
            spaceId: space.id,
            spaceName: space.name,
            path: d.rel,
            title: d.meta.title,
            description: d.meta.description,
            updatedAt: d.meta.updatedAt,
            tags: d.meta.tags,
            category: browseCategory(d.meta),
            mtimeMs: d.mtimeMs,
          }));
      }),
    );
    return rows
      .flat()
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, limit)
      .map(({ mtimeMs: _mtimeMs, ...rest }) => rest);
  }

  async statistics(): Promise<{ spaces: { id: string; name: string; docs: number; bytes: number }[]; docs: number; bytes: number }> {
    const rows = await Promise.all(
      this.spaces.map(async (space) => {
        const snap = await this.scan(space.id).catch(() => null);
        return { id: space.id, name: space.name, docs: snap?.docs.length ?? 0, bytes: snap?.totalBytes ?? 0 };
      }),
    );
    return { spaces: rows, docs: rows.reduce((n, r) => n + r.docs, 0), bytes: rows.reduce((n, r) => n + r.bytes, 0) };
  }

  async topics(spaceId: string, filter?: { kind: 'tag' | 'category'; name: string }) {
    const { topics } = await this.scan(spaceId);
    const matches = filter ? topics[filter.kind].get(filter.name) ?? [] : [];
    return {
      tags: topics.tags,
      categories: topics.categories,
      docs: matches.map(({ rel, meta }) => ({
        path: rel, title: meta.title, description: meta.description,
        tags: meta.tags, category: browseCategory(meta), updatedAt: meta.updatedAt,
      })),
    };
  }

  /** Document list for indexing (raw body text read separately). */
  async indexableDocs(spaceId: string): Promise<DocEntry[]> {
    const snap = await this.scan(spaceId);
    return snap.docs.filter((d) => !d.meta.draft);
  }

  docUrl(spaceId: string, rel: string, anchor?: string): string {
    return docUrl(this.config, spaceId, rel, anchor);
  }

  /** Streams an attachment for large files. */
  createReadStream(abs: string): import('node:fs').ReadStream {
    return createReadStream(abs);
  }
}

function statSyncSafe(abs: string): import('node:fs').Stats | null {
  try {
    return statSync(abs);
  } catch {
    return null;
  }
}

/**
 * Canonical document URL (SPA route): `<base>d/<relative path>`, e.g. `/d/README.md`.
 */
export function docUrl(config: RawConfig, _spaceId: string, rel: string, anchor?: string): string {
  const base = config.app.base_path;
  const encoded = rel
    .split('/')
    .map((p) => encodeURIComponent(p))
    .join('/');
  const suffix = anchor ? `#${encodeURIComponent(anchor)}` : '';
  return `${base}d/${encoded}${suffix}`;
}

export function assetUrl(config: RawConfig, spaceId: string, rel: string): string {
  const space = config.spaces.find((s) => s.id === spaceId);
  const prefix = space?.attachments.url_prefix ?? `${config.server.api_prefix}/attachments`;
  const base = config.app.base_path.endsWith('/') ? config.app.base_path : `${config.app.base_path}/`;
  const apiPath = prefix.startsWith('/') ? prefix.slice(1) : prefix;
  const encoded = rel
    .split('/')
    .map((p) => encodeURIComponent(p))
    .join('/');
  return `${base}${apiPath}/${encoded}`;
}

/** First level-1 heading in the document body (fallback title for docs without front matter). */
export function firstHeading(body: string): string {
  const match = /^#[ \t]+(.+)$/m.exec(body);
  if (!match) return '';
  return (match[1] ?? '')
    .replace(/\s+#+\s*$/, '')
    .replace(/[*_`~]/g, '')
    .trim()
    .slice(0, 200);
}

/** `01-全文搜索` → `全文搜索` (display only, paths keep the prefix). */
export function displayName(name: string): string {
  return name.replace(/^\d+[\s._-]+/, '').trim() || name;
}

export function metaFrom(rel: string, data: Record<string, unknown>, mtimeMs: number, headingTitle = ''): DocMeta {
  const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v).trim());
  const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const tags = [...new Set(toStringArray(data['tags'] ?? data['tag']))];
  const title = str(data['title']) || headingTitle || titleFromPath(rel);
  const updated = toDate(data['updated'] ?? data['updated_at'] ?? data['date']);
  const created = toDate(data['created'] ?? data['created_at']);
  const order = num(data['order'] ?? data['weight'] ?? data['sidebar_position']);
  const draft = data['draft'] === true || String(data['status'] ?? '').toLowerCase() === 'draft';
  const hidden = data['hidden'] === true || data['sidebar'] === false;
  const description = str(data['description'] ?? data['summary'] ?? data['excerpt']);
  const category = str(data['category'] ?? data['分类']);
  const known = new Set(['title', 'description', 'summary', 'excerpt', 'tags', 'tag', 'category', '分类', 'order', 'weight', 'sidebar_position', 'date', 'updated', 'updated_at', 'created', 'created_at', 'draft', 'status', 'hidden', 'sidebar']);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) if (!known.has(k)) extra[k] = v;
  return {
    rel,
    title,
    description,
    tags,
    category,
    order,
    updatedAt: updated ?? new Date(mtimeMs).toISOString(),
    createdAt: created ?? new Date(mtimeMs).toISOString(),
    draft,
    hidden,
    extra,
  };
}

export function buildTree(docs: DocEntry[], space: SpaceConfig): TreeNode[] {
  const rootChildren: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();

  const ensureDir = (dirPath: string): TreeNode => {
    const existing = dirMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split('/');
    const name = parts[parts.length - 1] as string;
    const node: TreeNode = { type: 'dir', name, path: dirPath, title: displayName(name), children: [] };
    const parentPath = parts.slice(0, -1).join('/');
    const parent = parentPath ? ensureDir(parentPath) : null;
    if (parent?.children) parent.children.push(node);
    else rootChildren.push(node);
    dirMap.set(dirPath, node);
    if (space.frontmatter.enabled) {
      const readme = docs.find((d) => d.rel === `${dirPath}/README.md` || d.rel === `${dirPath}/index.md`);
      if (readme?.meta.title) node.title = displayName(readme.meta.title);
    }
    return node;
  };

  for (const doc of docs) {
    if (doc.meta.hidden) continue;
    const node: TreeNode = {
      type: 'doc',
      name: path.posix.basename(doc.rel),
      path: doc.rel,
      title: doc.meta.title,
      description: doc.meta.description || undefined,
      tags: doc.meta.tags.length ? doc.meta.tags : undefined,
      updatedAt: doc.meta.updatedAt,
      order: doc.meta.order,
    };
    const dir = dirOf(doc.rel);
    if (!dir) rootChildren.push(node);
    else ensureDir(dir).children?.push(node);
  }

  const sortNodes = (nodes: TreeNode[]): void => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'doc' ? -1 : 1;
      return orderKey(a.type === 'doc' ? a.path : `${a.path}/index.md`).localeCompare(orderKey(b.type === 'doc' ? b.path : `${b.path}/index.md`));
    });
    for (const n of nodes) {
      if (n.children) {
        sortNodes(n.children);
        n.childCount = countDocs(n);
      }
    }
  };
  sortNodes(rootChildren);
  return rootChildren;
}

function countDocs(node: TreeNode): number {
  if (node.type === 'doc') return 1;
  return (node.children ?? []).reduce((n, c) => n + countDocs(c), 0);
}

export type { ParagraphEntry, TocEntry };
