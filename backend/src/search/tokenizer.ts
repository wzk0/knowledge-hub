/**
 * Tokenizer for the full-text index.
 *
 * CJK text has no spaces, so we index bigrams (and single characters for
 * one-character runs); SQLite FTS5's `trigram` tokenizer cannot match 2-char
 * Chinese queries, and `unicode61` does not split Chinese at all, which is why
 * the index is implemented here instead.
 *
 * Latin/digit runs are indexed as whole words; query-time prefix expansion
 * (search.prefix) handles partial words.
 */

export interface TokenizeResult {
  terms: string[];
  /** Number of CJK characters seen (used to pick highlighting strategies). */
  cjkChars: number;
}

const CJK_RANGES: [number, number][] = [
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0x3040, 0x30ff], // hiragana / katakana
  [0xff66, 0xff9f], // halfwidth kana
];

export function isCjkChar(code: number): boolean {
  for (const [start, end] of CJK_RANGES) if (code >= start && code <= end) return true;
  return false;
}

/** NFKC + lowercase; keeps offsets useless but text stable across inputs. */
export function normalizeText(input: string): string {
  return input.normalize('NFKC').toLowerCase().replace(/\u3000/g, ' ');
}

const WORD_CHAR = /[a-z0-9_#+.\-/]/;

export function tokenize(input: string, opts: { bigram?: boolean } = {}): TokenizeResult {
  const bigram = opts.bigram !== false;
  const text = normalizeText(input);
  const terms: string[] = [];
  let cjkChars = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.codePointAt(i) ?? 0;
    const ch = String.fromCodePoint(code);
    const width = ch.length;
    if (isCjkChar(code)) {
      // Collect the whole CJK run for bigrams.
      let j = i;
      const run: string[] = [];
      while (j < text.length) {
        const c2 = text.codePointAt(j) ?? 0;
        if (!isCjkChar(c2)) break;
        const ch2 = String.fromCodePoint(c2);
        run.push(ch2);
        j += ch2.length;
      }
      cjkChars += run.length;
      if (bigram && run.length > 1) {
        for (let k = 0; k + 1 < run.length; k += 1) terms.push(`${run[k]}${run[k + 1]}`);
      } else {
        // Single-character runs are indexed verbatim so one-char queries match
        // directly (longer queries expand prefixes at query time).
        terms.push(...run);
      }
      i = j;
      continue;
    }
    if (WORD_CHAR.test(ch)) {
      let j = i;
      let word = '';
      while (j < text.length) {
        const c2 = text.codePointAt(j) ?? 0;
        const ch2 = String.fromCodePoint(c2);
        if (!WORD_CHAR.test(ch2) || isCjkChar(c2)) break;
        word += ch2;
        j += ch2.length;
      }
      const cleaned = word.replace(/^[.\-/]+|[.\-/]+$/g, '');
      if (cleaned) terms.push(cleaned);
      i = j;
      continue;
    }
    i += width;
  }
  return { terms, cjkChars };
}

/** Query tokenization: same terms, plus the raw phrase for exact boosts. */
export function tokenizeQuery(input: string, opts: { bigram?: boolean; stopwords?: string[] } = {}): {
  terms: string[];
  phrase: string;
  raw: string;
  cjkChars: number;
} {
  const raw = input.trim();
  const stop = new Set(opts.stopwords ?? []);
  const { terms, cjkChars } = tokenize(raw, { bigram: opts.bigram });
  const unique = [...new Set(terms.filter((t) => !stop.has(t)))];
  return { terms: unique, phrase: normalizeText(raw).replace(/\s+/g, ' ').trim(), raw, cjkChars };
}

/** Split a query into logical words for highlighting (CJK runs and latin words). */
export function highlightWords(query: string): string[] {
  const text = query.trim();
  const out: string[] = [];
  for (const part of text.split(/\s+/)) {
    if (!part) continue;
    // keep CJK runs and latin words, drop pure punctuation
    const cleaned = part.replace(/["'`()（）[\]{}<>，。！？、；：]/g, '').trim();
    if (cleaned) out.push(cleaned);
  }
  return [...new Set(out)].sort((a, b) => b.length - a.length);
}
