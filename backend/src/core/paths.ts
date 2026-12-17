/**
 * Path and identifier helpers.
 *
 * Security: every user-controlled path segment goes through `safeResolve`,
 * which rejects traversal, absolute paths, NUL bytes and (when the file
 * exists) symlinks that resolve outside the root.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export class PathError extends Error {
  readonly code: string;
  constructor(message: string, code = 'INVALID_PATH') {
    super(message);
    this.name = 'PathError';
    this.code = code;
  }
}

export interface SafeResolveOptions {
  /** Reject symlinks that point outside the root (default true). */
  rejectSymlinkEscape?: boolean;
  /** Allow following symlinks within the root (default false = reject all symlinks). */
  followSymlinks?: boolean;
  /** Only allow regular files/directories under `root` (default true). */
  mustExist?: boolean;
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Decode percent-encoding once, without throwing on malformed input. */
export function safeDecode(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

/** Normalize a relative path from a URL into a clean posix relative path. */
export function normalizeRelPath(input: string): string {
  let decoded = safeDecode(input).replace(/\\/g, '/').replace(/\0/g, '');
  if (decoded.includes('\0')) throw new PathError('path contains NUL byte');
  if (path.posix.isAbsolute(decoded)) throw new PathError('absolute paths are not allowed');
  const parts = decoded.split('/').filter((p) => p !== '' && p !== '.');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '..') {
      if (out.length === 0) throw new PathError('path traversal detected');
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/');
}

export function safeResolve(root: string, rel: string, opts: SafeResolveOptions = {}): string {
  const { rejectSymlinkEscape = true, followSymlinks = false, mustExist = false } = opts;
  const absRoot = path.resolve(root);
  const clean = normalizeRelPath(rel);
  const target = path.resolve(absRoot, clean);
  if (!isInside(absRoot, target)) throw new PathError('path escapes the space root');

  if (mustExist && !existsSync(target)) throw new PathError(`not found: ${clean}`, 'NOT_FOUND');

  if (rejectSymlinkEscape && existsSync(target)) {
    let real: string;
    let realRoot: string;
    try {
      real = realpathSync(target);
      realRoot = realpathSync(absRoot);
    } catch {
      throw new PathError('failed to resolve real path', 'INVALID_PATH');
    }
    if (!isInside(realRoot, real)) throw new PathError('symlink escapes the space root', 'SYMLINK_ESCAPE');
    if (!followSymlinks) {
      if (lstatSync(target).isSymbolicLink()) throw new PathError('symlinks are not served', 'SYMLINK_REJECTED');
      const parentRel = path.dirname(path.relative(absRoot, target));
      // Reject if any ancestor inside the root is a symlink.
      let cur = absRoot;
      if (parentRel !== '.') {
        for (const part of parentRel.split(path.sep)) {
          cur = path.join(cur, part);
          if (existsSync(cur) && lstatSync(cur).isSymbolicLink()) {
            throw new PathError('symlinked directories are not served', 'SYMLINK_REJECTED');
          }
        }
      }
    }
  }
  return target;
}

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export function mimeFor(file: string): string {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** GitHub-compatible heading slug, CJK preserved. */
export function slugify(text: string, style: 'github' | 'hash' = 'github'): string {
  const base = text
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/[`~!@#$%^&*()+=[\]{}|\\:;"'<>,.?/]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (style === 'hash') return `h-${shortHash(text)}`;
  return base || `section-${shortHash(text)}`;
}

export function shortHash(input: string, length = 8): string {
  return createHash('sha1').update(input).digest('hex').slice(0, length);
}

/** Stable paragraph id: content hash + ordinal fallback prefix. */
export function paragraphId(text: string, ordinal: number): string {
  return `p${ordinal}-${shortHash(text.replace(/\s+/g, ' ').trim(), 8)}`;
}

export function sha256(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Strip extension for display titles: `HIS/收费流程.md` → `收费流程`. */
export function titleFromPath(rel: string): string {
  const base = path.posix.basename(rel);
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).replace(/^\d+[._-]\s*/, '');
}

export function dirOf(rel: string): string {
  const d = path.posix.dirname(rel);
  return d === '.' ? '' : d;
}

/** Human readable order key: 01-foo.md sorts before 02-bar.md, `index.md` first. */
export function orderKey(rel: string): string {
  const base = path.posix.basename(rel);
  if (/^(index|readme)\.(md|markdown)$/i.test(base)) return '!';
  const m = /^(\d+)[._-]/.exec(base);
  return m ? `0${m[1]}`.slice(-6) : `1${base}`;
}
