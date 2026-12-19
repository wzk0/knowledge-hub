/**
 * In-memory inverted index with gzip snapshots.
 *
 * Layout per space:
 *   docs[]                       — docId → document record (metadata + text)
 *   postings: term → number[]    — flat [docId, packedFieldCounts, ...]
 *
 * Field counts are bit-packed into one integer (title 3b, headings 5b, body
 * 10b, tags 4b, category 3b = 25b) which keeps a few hundred thousand postings
 * affordable on small servers. Removal rescans postings instead of keeping a
 * per-document term set: edits are rare, memory is not.
 */
import type { RawConfig } from '../config/schema.ts';
import type { Logger } from '../core/logger.ts';
import type { ParagraphEntry, RenderResult } from '../content/renderer.ts';
import { normalizeText, tokenize, tokenizeQuery, highlightWords, isCjkChar } from './tokenizer.ts';
import { buildSnippet } from './snippet.ts';

export interface SearchHit {
  spaceId: string;
  spaceName: string;
  path: string;
  url: string;
  title: string;
  description: string;
  tags: string[];
  category: string;
  updatedAt: string;
  score: number;
  matchedFields: string[];
  snippet: string;
  anchor: string | null;
  pid: string | null;
  position: number;
}

export interface SearchResponse {
  query: string;
  terms: string[];
  total: number;
  took: number;
  partial: boolean;
  hits: SearchHit[];
  spaces: { id: string; name: string; count: number }[];
}

export interface IndexedDoc {
  id: number;
  rel: string;
  title: string;
  description: string;
  tags: string[];
  category: string;
  updatedAt: string;
  mtimeMs: number;
  size: number;
  plain: string;
  paragraphs: ParagraphEntry[];
  length: number;
  anchorOf: Record<string, string>;
  /** True when the document contains a Mermaid diagram fence. */
  hasDiagram: boolean;
  /** True when at least one of those diagrams is a mindmap. */
  hasMindmap: boolean;
}

interface SpaceData {
  spaceId: string;
  spaceName: string;
  docs: (IndexedDoc | undefined)[];
  nextId: number;
  postings: Map<string, number[]>;
  totalLen: number;
  updatedAt: number;
}

interface FieldCounts {
  title: number;
  headings: number;
  body: number;
  tags: number;
  category: number;
}

const TITLE_BITS = 3;
const HEADING_BITS = 5;
const BODY_BITS = 10;
const TAG_BITS = 4;
const CATEGORY_BITS = 3;
const TITLE_MAX = (1 << TITLE_BITS) - 1;
const HEADING_MAX = (1 << HEADING_BITS) - 1;
const BODY_MAX = (1 << BODY_BITS) - 1;
const TAG_MAX = (1 << TAG_BITS) - 1;
const CATEGORY_MAX = (1 << CATEGORY_BITS) - 1;

export function packCounts(c: FieldCounts): number {
  const t = Math.min(c.title, TITLE_MAX);
  const h = Math.min(c.headings, HEADING_MAX);
  const b = Math.min(c.body, BODY_MAX);
  const g = Math.min(c.tags, TAG_MAX);
  const k = Math.min(c.category, CATEGORY_MAX);
  return (t << (HEADING_BITS + BODY_BITS + TAG_BITS + CATEGORY_BITS)) | (h << (BODY_BITS + TAG_BITS + CATEGORY_BITS)) | (b << (TAG_BITS + CATEGORY_BITS)) | (g << CATEGORY_BITS) | k;
}

export function unpackCounts(packed: number): FieldCounts {
  return {
    title: (packed >>> (HEADING_BITS + BODY_BITS + TAG_BITS + CATEGORY_BITS)) & TITLE_MAX,
    headings: (packed >>> (BODY_BITS + TAG_BITS + CATEGORY_BITS)) & HEADING_MAX,
    body: (packed >>> (TAG_BITS + CATEGORY_BITS)) & BODY_MAX,
    tags: (packed >>> CATEGORY_BITS) & TAG_MAX,
    category: packed & CATEGORY_MAX,
  };
}

export interface DocInput {
  spaceId: string;
  rel: string;
  title: string;
  description: string;
  tags: string[];
  category: string;
  updatedAt: string;
  mtimeMs: number;
  size: number;
  /** Markdown body with front matter removed. */
  body: string;
  /** Structure extracted with the same renderer the reader uses. */
  structure: Pick<RenderResult, 'toc' | 'paragraphs'>;
}

export class SearchIndex {
  private readonly config: RawConfig;
  private readonly logger: Logger;
  private readonly spaces = new Map<string, SpaceData>();
  private readonly queryCache = new Map<string, { at: number; response: SearchResponse }>();

  constructor(config: RawConfig, logger: Logger) {
    this.config = config;
    this.logger = logger.child('search');
  }

  private spaceData(spaceId: string, name?: string): SpaceData {
    let data = this.spaces.get(spaceId);
    if (!data) {
      data = {
        spaceId,
        spaceName: name ?? spaceId,
        docs: [],
        nextId: 0,
        postings: new Map(),
        totalLen: 0,
        updatedAt: Date.now(),
      };
      this.spaces.set(spaceId, data);
    }
    if (name) data.spaceName = name;
    return data;
  }

  get docCount(): number {
    let n = 0;
    for (const data of this.spaces.values()) n += data.docs.filter(Boolean).length;
    return n;
  }

  get termCount(): number {
    let n = 0;
    for (const data of this.spaces.values()) n += data.postings.size;
    return n;
  }

  spaceStats(): { id: string; name: string; docs: number; terms: number }[] {
    return [...this.spaces.values()].map((d) => ({ id: d.spaceId, name: d.spaceName, docs: d.docs.filter(Boolean).length, terms: d.postings.size }));
  }

  /** Insert or replace one document. */
  upsert(input: DocInput): void {
    this.queryCache.clear();
    const space = this.config.spaces.find((s) => s.id === input.spaceId);
    if (!space || !space.search.enabled || !this.config.search.enabled) return;
    const data = this.spaceData(input.spaceId, space.name);
    const existing = data.docs.find((d) => d && d.rel === input.rel);
    if (existing) this.remove(input.spaceId, input.rel);
    const id = existing?.id ?? data.nextId++;

    const tocText = input.structure.toc.map((t) => t.text).join('\n');
    const bodyText = input.structure.paragraphs.map((p) => p.text).join('\n');
    const plain = `${input.title}\n${tocText}\n${bodyText}`;
    const anchorOf: Record<string, string> = {};
    for (const p of input.structure.paragraphs) anchorOf[p.pid] = p.anchor;

    const counts = new Map<string, FieldCounts>();
    const bump = (term: string, field: keyof FieldCounts) => {
      let entry = counts.get(term);
      if (!entry) {
        entry = { title: 0, headings: 0, body: 0, tags: 0, category: 0 };
        counts.set(term, entry);
      }
      entry[field] += 1;
    };
    const addField = (text: string, field: keyof FieldCounts) => {
      if (!text) return;
      for (const term of tokenize(text).terms) bump(term, field);
    };

    addField(input.title, 'title');
    addField(input.description, 'body');
    addField(tocText, 'headings');
    addField(bodyText, 'body');
    addField(input.tags.join(' '), 'tags');
    addField(input.category, 'category');

    let docLen = 0;
    for (const [term, fc] of counts) {
      const packed = packCounts(fc);
      const list = data.postings.get(term);
      if (list) list.push(id, packed);
      else data.postings.set(term, [id, packed]);
      docLen += fc.title + fc.headings + fc.body + fc.tags + fc.category;
    }

    const doc: IndexedDoc = {
      id,
      rel: input.rel,
      title: input.title,
      description: input.description,
      tags: input.tags,
      category: input.category,
      updatedAt: input.updatedAt,
      mtimeMs: input.mtimeMs,
      size: input.size,
      plain,
      paragraphs: input.structure.paragraphs,
      length: Math.max(docLen, 1),
      anchorOf,
      ...detectDiagrams(input.body),
    };
    data.docs[id] = doc;
    data.totalLen += doc.length;
    data.updatedAt = Date.now();
  }

  remove(spaceId: string, rel: string): boolean {
    this.queryCache.clear();
    const data = this.spaces.get(spaceId);
    if (!data) return false;
    const doc = data.docs.find((d) => d && d.rel === rel);
    if (!doc) return false;
    data.docs[doc.id] = undefined;
    data.totalLen = Math.max(0, data.totalLen - doc.length);
    for (const [term, list] of data.postings) {
      let w = 0;
      let removed = false;
      for (let r = 0; r + 1 < list.length; r += 2) {
        if (list[r] === doc.id) {
          removed = true;
          continue;
        }
        list[w] = list[r] as number;
        list[w + 1] = list[r + 1] as number;
        w += 2;
      }
      if (removed) {
        list.length = w;
        if (w === 0) data.postings.delete(term);
      }
    }
    data.updatedAt = Date.now();
    return true;
  }

  removeSpace(spaceId: string): void {
    this.spaces.delete(spaceId);
  }

  /** True when the indexed doc matches the current file fingerprint. */
  isFresh(spaceId: string, rel: string, mtimeMs: number, size: number): boolean {
    const data = this.spaces.get(spaceId);
    const doc = data?.docs.find((d) => d && d.rel === rel);
    if (!doc) return false;
    return doc.mtimeMs === mtimeMs && doc.size === size;
  }

  /** Replace this index's contents with another instance (snapshot restore). */
  adopt(other: SearchIndex): void {
    this.queryCache.clear();
    this.spaces.clear();
    for (const [key, value] of other.spaces) this.spaces.set(key, value);
  }

  /** Mermaid flags for a document: any diagram, and specifically a mindmap. */
  diagramFlags(spaceId: string, rel: string): { hasDiagram: boolean; hasMindmap: boolean } {
    const data = this.spaces.get(spaceId);
    const doc = data?.docs.find((d) => d && d.rel === rel);
    return { hasDiagram: doc?.hasDiagram ?? false, hasMindmap: doc?.hasMindmap ?? false };
  }

  docRels(spaceId: string): string[] {
    const data = this.spaces.get(spaceId);
    return data ? data.docs.filter(Boolean).map((d) => (d as IndexedDoc).rel) : [];
  }
  query(input: string, opts: { spaceIds?: string[]; limit?: number; offset?: number; sort?: 'relevance' | 'updated' | 'title' } = {}): SearchResponse {
    const started = performance.now();
    const cfg = this.config.search;
    const cacheCfg = cfg.cache;
    const cacheKey = JSON.stringify([input, opts.spaceIds ?? null, opts.limit ?? null, opts.offset ?? null, opts.sort ?? null]);
    if (cacheCfg.enabled) {
      const hit = this.queryCache.get(cacheKey);
      if (hit) {
        if (Date.now() - hit.at < cacheCfg.ttl) return { ...hit.response, took: hit.response.took };
        this.queryCache.delete(cacheKey);
      }
    }
    const response = this.executeQuery(input, opts, started);
    if (cacheCfg.enabled && response.total > 0) {
      if (this.queryCache.size >= cacheCfg.max_entries) {
        const oldest = [...this.queryCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) this.queryCache.delete(oldest[0]);
      }
      this.queryCache.set(cacheKey, { at: Date.now(), response });
    }
    return response;
  }

  private executeQuery(input: string, opts: { spaceIds?: string[]; limit?: number; offset?: number; sort?: 'relevance' | 'updated' | 'title' }, started: number): SearchResponse {
    const cfg = this.config.search;
    const limit = Math.min(opts.limit ?? cfg.result_limit, this.config.api.max_results);
    const offset = Math.max(0, opts.offset ?? 0);
    const parsed = tokenizeQuery(input, { bigram: cfg.chinese.mode === 'bigram', stopwords: cfg.chinese.stopwords });
    const empty: SearchResponse = { query: input, terms: parsed.terms, total: 0, took: 0, partial: false, hits: [], spaces: [] };
    if (!cfg.enabled || parsed.terms.length === 0) return { ...empty, took: Math.round(performance.now() - started) };

    const groups = this.expandTerms(parsed.terms);
    const targetSpaces = [...this.spaces.values()].filter(
      (s) => (!opts.spaceIds || opts.spaceIds.includes(s.spaceId)) && (s.docs.filter(Boolean).length as number) > 0,
    );
    if (targetSpaces.length === 0) return { ...empty, took: Math.round(performance.now() - started) };

    const matchedCount = new Map<string, number>(); // `${spaceId}\u0000${docId}` → terms matched
    const scoreMap = new Map<string, number>();
    const fieldHits = new Map<string, Set<string>>();
    const docRefs = new Map<string, { space: SpaceData; doc: IndexedDoc }>();
    let totalDocs = 0;
    for (const space of targetSpaces) totalDocs += space.docs.filter(Boolean).length;

    const { k1, b } = cfg.bm25;
    const avgLenAll = (() => {
      let total = 0;
      let n = 0;
      for (const s of targetSpaces) {
        total += s.totalLen;
        n += s.docs.filter(Boolean).length;
      }
      return n ? total / n : 1;
    })();

    for (const [groupIndex, group] of groups.entries()) {
      // Document frequency across all target spaces for this logical term.
      const dfMap = new Map<string, number>(); // docKey → best tf per field
      const tfMap = new Map<string, FieldCounts>();
      for (const term of group) {
        for (const space of targetSpaces) {
          const list = space.postings.get(term);
          if (!list) continue;
          for (let i = 0; i + 1 < list.length; i += 2) {
            const docId = list[i] as number;
            const doc = space.docs[docId];
            if (!doc) continue;
            const key = `${space.spaceId}\u0000${docId}`;
            const fc = unpackCounts(list[i + 1] as number);
            const prev = tfMap.get(key);
            if (prev) {
              prev.title += fc.title;
              prev.headings += fc.headings;
              prev.body += fc.body;
              prev.tags += fc.tags;
              prev.category += fc.category;
            } else {
              tfMap.set(key, { ...fc });
            }
            dfMap.set(key, (dfMap.get(key) ?? 0) + 1);
          }
        }
      }
      const df = tfMap.size;
      if (df === 0) continue;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      for (const [key, fc] of tfMap) {
        const [spaceId, docIdRaw] = key.split('\u0000');
        const space = this.spaces.get(spaceId as string);
        const doc = space?.docs[Number(docIdRaw)];
        if (!space || !doc) continue;
        const lenNorm = doc.length / avgLenAll;
        const sat = (tf: number) => {
          if (tf <= 0) return 0;
          return (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * lenNorm));
        };
        const fieldScore =
          cfg.weights.title * sat(fc.title) +
          cfg.weights.headings * sat(fc.headings) +
          cfg.weights.body * sat(fc.body) +
          cfg.weights.tags * sat(fc.tags) +
          cfg.weights.category * sat(fc.category);
        scoreMap.set(key, (scoreMap.get(key) ?? 0) + idf * fieldScore);
        matchedCount.set(key, (matchedCount.get(key) ?? 0) + 1);
        const fields = fieldHits.get(key) ?? new Set<string>();
        if (fc.title) fields.add('title');
        if (fc.headings) fields.add('headings');
        if (fc.body) fields.add('body');
        if (fc.tags) fields.add('tags');
        if (fc.category) fields.add('category');
        fieldHits.set(key, fields);
        docRefs.set(key, { space, doc });
        void groupIndex;
      }
    }

    const termCount = groups.length;
    let candidates = [...scoreMap.keys()];
    let partial = false;
    if (termCount > 1) {
      const full = candidates.filter((k) => (matchedCount.get(k) ?? 0) === termCount);
      if (full.length > 0) {
        candidates = full;
      } else {
        partial = true;
      }
    }

    const phrase = parsed.phrase;
    const hits: SearchHit[] = [];
    for (const key of candidates) {
      const ref = docRefs.get(key);
      if (!ref) continue;
      const { space, doc } = ref;
      let score = scoreMap.get(key) ?? 0;
      const coverage = (matchedCount.get(key) ?? 0) / termCount;
      score *= 0.5 + 0.5 * coverage;
      const titleNorm = normalizeText(doc.title);
      if (phrase && titleNorm.includes(phrase)) score *= 1.8;
      if (phrase && doc.tags.some((t) => normalizeText(t).includes(phrase))) score *= 1.4;
      const snippet = buildSnippet(doc, phrase, {
        snippetLength: cfg.snippet_length,
        contextLength: cfg.context_length,
        highlight: cfg.highlight,
        words: highlightWords(input),
      });
      hits.push({
        spaceId: space.spaceId,
        spaceName: space.spaceName,
        path: doc.rel,
        url: docUrlFor(this.config, space.spaceId, doc.rel, snippet.pid ? snippet.anchor : null),
        title: doc.title,
        description: doc.description,
        tags: doc.tags,
        category: doc.category,
        updatedAt: doc.updatedAt,
        score: Number(score.toFixed(4)),
        matchedFields: [...(fieldHits.get(key) ?? [])],
        snippet: snippet.html,
        anchor: snippet.anchor ?? null,
        pid: snippet.pid ?? null,
        position: snippet.position,
      });
    }

    const sortMode = opts.sort ?? cfg.sort;
    hits.sort((x, y) => {
      if (sortMode === 'updated') return y.updatedAt.localeCompare(x.updatedAt) || y.score - x.score;
      if (sortMode === 'title') return x.title.localeCompare(y.title, 'zh-Hans-CN');
      return y.score - x.score || y.updatedAt.localeCompare(x.updatedAt) || x.path.localeCompare(y.path);
    });

    const spaceCounts = new Map<string, { id: string; name: string; count: number }>();
    for (const hit of hits) {
      const entry = spaceCounts.get(hit.spaceId) ?? { id: hit.spaceId, name: hit.spaceName, count: 0 };
      entry.count += 1;
      spaceCounts.set(hit.spaceId, entry);
    }

    const total = hits.length;
    const page = hits.slice(offset, offset + limit);
    if (cfg.min_query_length > 1 && input.trim().length < cfg.min_query_length) {
      return { query: input, terms: parsed.terms, total: 0, took: Math.round(performance.now() - started), partial: false, hits: [], spaces: [] };
    }
    return {
      query: input,
      terms: parsed.terms,
      total,
      took: Math.round(performance.now() - started),
      partial,
      hits: page,
      spaces: [...spaceCounts.values()],
    };
  }

  /**
   * A logical query term maps to one or more index terms:
   *  - latin words expand to prefix matches (search.prefix)
   *  - single CJK characters expand to bigrams starting with that character
   */
  private expandTerms(terms: string[]): string[][] {
    const cfg = this.config.search;
    const groups: string[][] = [];
    const allTerms = new Map<string, true>();
    for (const s of this.spaces.values()) {
      for (const term of s.postings.keys()) allTerms.set(term, true);
    }
    for (const term of terms) {
      const group = [term];
      if (term.length === 1 && isCjkChar(term.codePointAt(0) ?? 0)) {
        let n = 0;
        for (const candidate of allTerms.keys()) {
          if (candidate.length === 2 && candidate.startsWith(term)) {
            group.push(candidate);
            if ((n += 1) > 500) break;
          }
        }
      } else if (cfg.prefix.enabled && term.length >= cfg.prefix.min_length && /^[a-z0-9]/.test(term)) {
        let n = 0;
        for (const candidate of allTerms.keys()) {
          if (candidate !== term && candidate.startsWith(term) && candidate.length <= term.length + 12) {
            group.push(candidate);
            if ((n += 1) > 200) break;
          }
        }
      } else if (cfg.fuzzy.enabled && term.length >= cfg.fuzzy.min_length && /^[a-z0-9]/.test(term)) {
        let n = 0;
        for (const candidate of allTerms.keys()) {
          if (candidate !== term && Math.abs(candidate.length - term.length) <= cfg.fuzzy.max_distance && editDistanceWithin(term, candidate, cfg.fuzzy.max_distance)) {
            group.push(candidate);
            if ((n += 1) > 40) break;
          }
        }
      }
      groups.push([...new Set(group)]);
    }
    return groups;
  }

  /* ---------------- snapshot ---------------- */

  toJSON(configHash: string): unknown {
    return {
      version: 3,
      configHash,
      savedAt: Date.now(),
      spaces: [...this.spaces.values()].map((data) => ({
        spaceId: data.spaceId,
        spaceName: data.spaceName,
        nextId: data.nextId,
        totalLen: data.totalLen,
        docs: data.docs.filter(Boolean),
        postings: [...data.postings.entries()],
      })),
    };
  }

  static fromJSON(payload: any, config: RawConfig, logger: Logger): SearchIndex {
    const index = new SearchIndex(config, logger);
    if (!payload || payload.version !== 3) return index;
    for (const space of payload.spaces ?? []) {
      // Serialization omits deleted rows, but postings still reference the original IDs.
      const docs: SpaceData['docs'] = [];
      for (const doc of space.docs ?? []) docs[doc.id] = doc;
      const data: SpaceData = {
        spaceId: space.spaceId,
        spaceName: space.spaceName,
        docs,
        nextId: Math.max(space.nextId ?? 0, docs.length),
        postings: new Map(space.postings ?? []),
        totalLen: space.totalLen ?? 0,
        updatedAt: Date.now(),
      };
      index.spaces.set(data.spaceId, data);
    }
    return index;
  }
}

/** Classify Mermaid fences: any diagram, and whether a mindmap is among them. */
function detectDiagrams(body: string): { hasDiagram: boolean; hasMindmap: boolean } {
  const re = /```mermaid[^\n]*\n([\s\S]*?)```/gi;
  let hasDiagram = false;
  let hasMindmap = false;
  for (const match of body.matchAll(re)) {
    const content = match[1] ?? '';
    if (!content.trim()) continue;
    hasDiagram = true;
    if (/^\s*mindmap\b/i.test(content)) hasMindmap = true;
  }
  return { hasDiagram, hasMindmap };
}

/** Bounded Levenshtein check (used only for optional fuzzy matching). */
function editDistanceWithin(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    const cur = new Array<number>(b.length + 1);
    cur[0] = i;
    let best = cur[0] as number;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + cost);
      cur[j] = value;
      if (value < best) best = value;
    }
    if (best > max) return false;
    prev = cur;
  }
  return (prev[b.length] as number) <= max;
}

function docUrlFor(config: RawConfig, spaceId: string, rel: string, anchor: string | null): string {
  const base = config.app.base_path.endsWith('/') ? config.app.base_path : `${config.app.base_path}/`;
  const encoded = rel
    .split('/')
    .map((p) => encodeURIComponent(p))
    .join('/');
  return `${base}d/${encoded}${anchor ? `#${encodeURIComponent(anchor)}` : ''}`;
}
