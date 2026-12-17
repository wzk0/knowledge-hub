/**
 * Snippet extraction: find the best matching window in the document text,
 * highlight query words and report the paragraph id/anchor of the hit so the
 * reader can jump straight to it.
 */
import type { ParagraphEntry } from '../content/renderer.ts';

export interface SnippetOptions {
  snippetLength: number;
  contextLength: number;
  highlight: boolean;
  words: string[];
}

export interface SnippetResult {
  html: string;
  pid: string | null;
  anchor: string | null;
  position: number;
}

const escapeRe = /[&<>"']/g;
const escapeMap: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(text: string): string {
  return text.replace(escapeRe, (c) => escapeMap[c] as string);
}

interface Range {
  start: number;
  end: number;
}

function mergeRanges(ranges: Range[]): Range[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const out: Range[] = [sorted[0] as Range];
  for (const r of sorted.slice(1)) {
    const last = out[out.length - 1] as Range;
    if (r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

export function buildSnippet(
  doc: { paragraphs: ParagraphEntry[]; title: string },
  phrase: string,
  opts: SnippetOptions,
): SnippetResult {
  const paragraphs = doc.paragraphs;
  const body = paragraphs.map((p) => p.text).join('\n');
  const lower = body.toLowerCase();

  const candidates: string[] = [];
  if (phrase) candidates.push(phrase.toLowerCase());
  for (const w of opts.words) {
    const lw = w.toLowerCase();
    if (lw && !candidates.includes(lw)) candidates.push(lw);
  }

  let matchIndex = -1;
  let matchLength = 0;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const idx = lower.indexOf(candidate);
    if (idx >= 0 && (matchIndex < 0 || idx < matchIndex)) {
      matchIndex = idx;
      matchLength = candidate.length;
    }
  }
  if (matchIndex < 0) {
    const head = body.slice(0, Math.min(body.length, opts.snippetLength)).trim();
    return { html: head ? `${escapeHtml(head)}…` : '', pid: paragraphs[0]?.pid ?? null, anchor: paragraphs[0]?.anchor ?? null, position: 0 };
  }

  const context = Math.max(0, Math.min(opts.contextLength, Math.floor(opts.snippetLength / 3)));
  let start = Math.max(0, matchIndex - context);
  let end = Math.min(body.length, start + opts.snippetLength);
  if (end - start < opts.snippetLength) start = Math.max(0, end - opts.snippetLength);

  // Snap to whitespace so words are not cut mid-way (only for latin text).
  if (start > 0) {
    const space = body.lastIndexOf(' ', start + 20);
    if (space > start - 40 && space > 0 && space < start + 20) start = space + 1;
  }

  const windowText = body.slice(start, end);

  const ranges: Range[] = [];
  const lowerWindow = windowText.toLowerCase();
  for (const candidate of candidates) {
    if (!candidate) continue;
    let from = 0;
    for (let guard = 0; guard < 200; guard += 1) {
      const idx = lowerWindow.indexOf(candidate, from);
      if (idx < 0) break;
      ranges.push({ start: idx, end: idx + candidate.length });
      from = idx + Math.max(candidate.length, 1);
    }
  }
  const merged = mergeRanges(ranges);

  let html = '';
  let cursor = 0;
  for (const range of merged) {
    html += escapeHtml(windowText.slice(cursor, range.start));
    html += `<mark>${escapeHtml(windowText.slice(range.start, range.end))}</mark>`;
    cursor = range.end;
  }
  html += escapeHtml(windowText.slice(cursor));
  if (start > 0) html = `…${html}`;
  if (end < body.length) html = `${html}…`;

  // Map to the paragraph containing the match.
  let offset = 0;
  let pid: string | null = null;
  let anchor: string | null = null;
  for (const p of paragraphs) {
    const len = p.text.length;
    if (matchIndex >= offset && matchIndex <= offset + len) {
      pid = p.pid;
      anchor = p.anchor || null;
      break;
    }
    offset += len + 1;
  }
  if (!pid) {
    pid = paragraphs[0]?.pid ?? null;
    anchor = paragraphs[0]?.anchor ?? null;
  }

  return { html: opts.highlight ? html : html.replace(/<\/?mark>/g, ''), pid, anchor, position: matchIndex - start + matchLength };
}
