import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp, symlinkSync } from 'node:fs';
import path from 'node:path';
import { mimeFor, normalizeRelPath, PathError, safeDecode, safeResolve, slugify, titleFromPath, orderKey, paragraphId } from '../src/core/paths.ts';
import { tempDir } from './helpers.ts';

test('normalizeRelPath rejects traversal and absolute paths', () => {
  assert.equal(normalizeRelPath('./a/b/../c.md'), 'a/c.md');
  assert.equal(normalizeRelPath('%E4%B8%AD%E6%96%87/x.md'), '中文/x.md');
  assert.throws(() => normalizeRelPath('../etc/passwd'), /traversal/);
  assert.throws(() => normalizeRelPath('/etc/passwd'), /absolute/);
  assert.throws(() => normalizeRelPath('a/%2e%2e/%2e%2e/x'), /traversal/);
});

test('safeDecode never throws on malformed input', () => {
  assert.equal(safeDecode('%E4%B8%AD'), '中');
  assert.equal(safeDecode('%ZZ'), '%ZZ');
});

test('safeResolve keeps files inside the root', async () => {
  const root = tempDir();
  await fsp.mkdir(path.join(root, 'a/b'), { recursive: true });
  await fsp.writeFile(path.join(root, 'a/b/doc.md'), '# hi');
  assert.equal(safeResolve(root, 'a/b/doc.md', { mustExist: true }), path.join(root, 'a/b/doc.md'));
  assert.throws(() => safeResolve(root, '../outside.md'), PathError);
  assert.throws(() => safeResolve(root, 'a/b/missing.md', { mustExist: true }), /not found/);
  await fsp.rm(root, { recursive: true, force: true });
});

test('symlinks are rejected when they escape the root', async () => {
  const root = tempDir();
  const outside = tempDir();
  await fsp.writeFile(path.join(outside, 'secret.txt'), 'nope');
  await fsp.mkdir(path.join(root, 'docs'), { recursive: true });
  symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'docs/link.txt'));
  assert.throws(
    () => safeResolve(root, 'docs/link.txt', { mustExist: true, rejectSymlinkEscape: true }),
    (err: unknown) => err instanceof PathError,
  );
  // Symlinks are not served even when they stay inside the root.
  await fsp.writeFile(path.join(root, 'docs/real.txt'), 'ok');
  symlinkSync(path.join(root, 'docs/real.txt'), path.join(root, 'docs/inner.txt'));
  assert.throws(
    () => safeResolve(root, 'docs/inner.txt', { mustExist: true, followSymlinks: false }),
    (err: unknown) => err instanceof PathError && err.code === 'SYMLINK_REJECTED',
  );
  await fsp.rm(root, { recursive: true, force: true });
  await fsp.rm(outside, { recursive: true, force: true });
});

test('slugify is github compatible and keeps CJK', () => {
  assert.equal(slugify('门诊收费流程'), '门诊收费流程');
  assert.equal(slugify('1. 提示"处方已收费"'), '1-提示处方已收费');
  assert.equal(slugify('Hello, World!'), 'hello-world');
  assert.match(slugify('***'), /^section-[0-9a-f]{8}$/);
});

test('title and order helpers', () => {
  assert.equal(titleFromPath('HIS/01-门诊收费流程.md'), '门诊收费流程');
  assert.equal(titleFromPath('README.md'), 'README');
  assert.ok(orderKey('README.md') < orderKey('01-a.md'));
  assert.ok(orderKey('02-b.md') < orderKey('10-c.md'));
});

test('paragraph ids keep a content hash stable across positions', () => {
  const a = paragraphId('同一段文字', 1).split('-')[1];
  const b = paragraphId('同一段文字', 9).split('-')[1];
  assert.equal(a, b, 'hash part must not depend on the ordinal');
  assert.notEqual(paragraphId('a', 1), paragraphId('b', 1));
});

test('mime mapping covers the attachment whitelist', () => {
  assert.equal(mimeFor('a.png'), 'image/png');
  assert.equal(mimeFor('a.PDF'), 'application/pdf');
  assert.equal(mimeFor('a.svg'), 'image/svg+xml');
  assert.equal(mimeFor('a.unknown'), 'application/octet-stream');
});
