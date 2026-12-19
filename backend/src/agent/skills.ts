import { readFileSync } from 'node:fs';
import { splitFrontMatter } from '../content/frontmatter.ts';
import { browseCategory, type DocEntry } from '../content/service.ts';

// Only load bundled instructions. A knowledge repository cannot register skills.
export const skills = ['metadata', 'outline', 'related'].map(name => {
  const file = new URL(`../../../config/skills/${name}/SKILL.md`, import.meta.url);
  try { return splitFrontMatter(readFileSync(file, 'utf8')).body.trim(); }
  catch { return ''; }
}).filter(Boolean).join('\n');

type Filter = { path?: string; tag?: string; category?: string; query?: string };

export function filterMetadata(entries: Iterable<DocEntry>, filter: Filter) {
  const term = filter.query?.toLowerCase();
  return Array.from(entries).filter(({ rel, meta }) =>
    (!filter.path || rel === filter.path) &&
    (!filter.tag || meta.tags.includes(filter.tag)) &&
    (!filter.category || browseCategory(meta) === filter.category) &&
    (!term || [rel, meta.title, meta.description, browseCategory(meta), ...meta.tags]
      .some(value => value.toLowerCase().includes(term))));
}

export function related(entries: Iterable<DocEntry>, source: DocEntry) {
  const dir = (rel: string) => rel.slice(0, rel.lastIndexOf('/') + 1);
  const tags = new Set(source.meta.tags);
  return Array.from(entries).filter(entry => entry !== source).map(entry => ({
    entry,
    score: entry.meta.tags.filter(tag => tags.has(tag)).length * 3 +
      (source.meta.category && entry.meta.category === source.meta.category ? 2 : 0) +
      Number(dir(entry.rel) === dir(source.rel)),
  })).filter(item => item.score > 0).sort((a, b) => b.score - a.score).map(item => item.entry);
}

export function metadata({ rel, meta }: DocEntry) {
  return {
    path: rel, title: meta.title.slice(0, 160), category: browseCategory(meta).slice(0, 80),
    tags: meta.tags.slice(0, 12).map(tag => tag.slice(0, 60)),
    description: meta.description.slice(0, 200), updatedAt: meta.updatedAt,
  };
}
