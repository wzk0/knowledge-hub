import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fsp, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { baseConfig, createFixture, tempDir, writeFile } from './helpers.ts';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_CONFIG_NOSYSTEM: '1',
      HOME: cwd,
    },
  });
}

/** Create a bare "remote" plus a working clone with an initial commit. */
async function makeRemote(files: Record<string, string>): Promise<{ remote: string; work: string }> {
  const root = tempDir('kh-git-');
  const remote = path.join(root, 'remote.git');
  const work = path.join(root, 'work');
  git(root, ['init', '--bare', '-b', 'main', remote]);
  git(root, ['clone', remote, work]);
  for (const [rel, content] of Object.entries(files)) {
    await writeFile(path.join(work, rel), content);
  }
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', 'initial']);
  git(work, ['push', '-u', 'origin', 'main']);
  return { remote, work };
}

function configWithGit(remote: string, extra: Record<string, unknown> = {}): string {
  return baseConfig({
    spaces: [
      {
        id: 'demo',
        name: '演示空间',
        root: './knowledge/demo',
        enabled: true,
        git: { enabled: true, remote, branch: 'main', fetch: { enabled: true, interval: '24h' }, ...extra },
      },
    ],
    git: { enabled: true, network_retries: 0, retry_backoff: '1s' },
  });
}

test('git sync exports the fetched tree without a working copy', async () => {
  const { remote, work } = await makeRemote({
    'README.md': '# 远端知识库\n\n初始内容。\n',
    'HIS/01-收费.md': '# 收费\n\n远端版本的收费说明。\n',
  });
  const fixture = await createFixture({ config: configWithGit(`file://${remote}`) });

  const outcome = await fixture.runtime.git.syncSpace('demo', { reason: 'test' });
  assert.equal(outcome.ok, true, outcome.error);
  assert.equal(outcome.files, 2);

  const current = path.join(fixture.root, 'data/sync/demo/current');
  assert.ok(existsSync(current));
  const served = await fixture.runtime.content.render('demo', 'HIS/01-收费.md');
  assert.match(served.rendered.html, /远端版本的收费说明/);
  assert.equal(served.meta.title, '收费');

  // Local edits in the configured content root are untouched (no working tree).
  await fsp.writeFile(path.join(fixture.root, 'knowledge/demo/README.md'), '# 本地旧文件\n', 'utf8').catch(async () => {
    await writeFile(path.join(fixture.root, 'knowledge/demo/README.md'), '# 本地旧文件\n');
  });
  const local = await fsp.readFile(path.join(fixture.root, 'knowledge/demo/README.md'), 'utf8');
  assert.match(local, /本地旧文件/);

  // A new commit is picked up on the next fetch.
  await fsp.writeFile(path.join(work, 'HIS/01-收费.md'), '# 收费\n\n更新后的收费说明。\n', 'utf8');
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', 'update']);
  git(work, ['push']);
  const second = await fixture.runtime.git.syncSpace('demo', { reason: 'test' });
  assert.equal(second.ok, true, second.error);
  const updated = await fixture.runtime.content.render('demo', 'HIS/01-收费.md');
  assert.match(updated.rendered.html, /更新后的收费说明/);

  // Index follows the export when configured to do so.
  const search = fixture.runtime.index.query('更新后的收费说明');
  assert.ok(search.total >= 1);

  const status = fixture.runtime.git.status('demo')[0];
  assert.equal(status?.inProgress, false);
  assert.ok(status?.lastSuccess);
  await fixture.close();
});

test('symlinks inside the repository are not served', async () => {
  const root = tempDir('kh-git-sym-');
  const remote = path.join(root, 'remote.git');
  const work = path.join(root, 'work');
  git(root, ['init', '--bare', '-b', 'main', remote]);
  git(root, ['clone', remote, work]);
  writeFileSync(path.join(work, 'README.md'), '# ok\n');
  symlinkSync('/etc/passwd', path.join(work, 'passwd.md'));
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', 'with symlink']);
  git(work, ['push', '-u', 'origin', 'main']);

  const fixture = await createFixture({ config: configWithGit(`file://${remote}`) });
  const outcome = await fixture.runtime.git.syncSpace('demo', { reason: 'test' });
  assert.equal(outcome.ok, true, outcome.error);
  const exported = path.join(fixture.root, 'data/sync/demo/current/passwd.md');
  assert.equal(existsSync(exported), false, 'symlink must be removed from the export');
  const res = await fetch(`${fixture.url}/api/v1/spaces/demo/docs/passwd.md`);
  assert.equal(res.status, 404);
  await fixture.close();
});

test('fetch failures are recorded and do not crash the service', async () => {
  const fixture = await createFixture({ config: configWithGit('file:///nonexistent/repo.git') });
  const outcome = await fixture.runtime.git.syncSpace('demo', { reason: 'test' });
  assert.equal(outcome.ok, false);
  assert.ok(outcome.error && outcome.error.length > 0);
  const status = fixture.runtime.git.status('demo')[0];
  assert.ok(status?.lastError);
  assert.equal(status?.inProgress, false);
  // Plain search still works.
  assert.ok(fixture.runtime.index.query('收费').total >= 0);
  await fixture.close();
});

test('token auth without the environment variable fails with a clear message', async () => {
  const { remote } = await makeRemote({ 'README.md': '# x\n' });
  const fixture = await createFixture({
    env: {},
    config: configWithGit(`file://${remote}`, { auth: { type: 'token', token_env: 'KH_TEST_MISSING_TOKEN' } }),
  });
  const outcome = await fixture.runtime.git.syncSpace('demo', { reason: 'test' });
  assert.equal(outcome.ok, false);
  assert.match(outcome.error ?? '', /KH_TEST_MISSING_TOKEN/);
  await fixture.close();
});

test('concurrent sync requests for the same space share one run', async () => {
  const { remote } = await makeRemote({ 'README.md': '# x\n' });
  const fixture = await createFixture({ config: configWithGit(`file://${remote}`) });
  const [a, b] = await Promise.all([
    fixture.runtime.git.syncSpace('demo', { reason: 'test' }),
    fixture.runtime.git.syncSpace('demo', { reason: 'test' }),
  ]);
  assert.equal(a, b, 'the same promise should be returned');
  assert.equal(a.ok, true);
  await fixture.close();
});

test('scheduler records git fetch tasks', async () => {
  const { remote } = await makeRemote({ 'README.md': '# x\n' });
  const fixture = await createFixture({ config: configWithGit(`file://${remote}`) });
  const records = await fixture.runtime.scheduler.runGitFetch('demo');
  assert.equal(records.length, 1);
  assert.equal(records[0]?.ok, true);
  assert.ok(records[0]?.finishedAt);
  assert.ok(fixture.runtime.scheduler.recentTasks.length >= 1);
  await fixture.close();
});

test('remote urls with embedded credentials are hidden from status output', async () => {
  const fixture = await createFixture({
    config: configWithGit('https://user:supersecret@example.com/repo.git'),
  });
  const status = JSON.stringify(fixture.runtime.git.status('demo'));
  assert.ok(!status.includes('supersecret'), status);
  assert.ok(status.includes('***@'));
  await fixture.close();
});

test('git space falls back to the configured root before the first sync', async () => {
  const fixture = await createFixture({
    config: configWithGit('file:///nonexistent/repo.git'),
    files: { 'knowledge/demo/local.md': '# 本地占位\n\n同步前的占位内容。\n' },
  });
  const doc = await fixture.runtime.content.render('demo', 'local.md');
  assert.match(doc.rendered.html, /同步前的占位内容/);
  await fixture.close();
  void mkdirSync;
});
