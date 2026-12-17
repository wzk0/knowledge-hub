/**
 * YAML front matter parsing.
 *
 * A document may start with `---\n<yaml>\n---`. Invalid YAML is reported as a
 * warning (the document still renders, front matter stripped) unless the space
 * config sets `frontmatter.strict`, in which case the document fails to index.
 */
import yaml from 'js-yaml';

export interface FrontMatterResult {
  data: Record<string, unknown>;
  body: string;
  raw: string;
  error?: string;
}

const FM_RE = /^\uFEFF?(?:---|===)[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|===)[ \t]*(?:\r?\n|$)/;

export function splitFrontMatter(source: string): { raw: string; body: string } {
  const text = source.replace(/^\uFEFF/, '');
  const m = FM_RE.exec(text);
  if (!m) return { raw: '', body: text };
  return { raw: m[1] ?? '', body: text.slice(m[0].length) };
}

export function parseFrontMatter(source: string): FrontMatterResult {
  const { raw, body } = splitFrontMatter(source);
  if (!raw.trim()) return { data: {}, body, raw };
  try {
    const parsed = yaml.load(raw, { schema: yaml.JSON_SCHEMA });
    if (parsed === null || parsed === undefined) return { data: {}, body, raw };
    if (typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { data: {}, body, raw, error: 'front matter 必须是 YAML 映射' };
    }
    return { data: parsed as Record<string, unknown>, body, raw };
  } catch (err) {
    return { data: {}, body, raw, error: `front matter YAML 解析失败: ${(err as Error).message.split('\n')[0]}` };
  }
}

export function toStringArray(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      return trimmed
        .slice(1, -1)
        .split(',')
        .map((v) => v.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
    }
    return trimmed
      .split(/[,，;；]/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [String(value)];
}

export function toDate(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const raw = String(value).trim();
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
