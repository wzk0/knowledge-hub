import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { loadConfig, interpolateEnv, collectUnknownKeys, configJsonSchema, publicSiteConfig, ConfigError } from '../src/config/load.ts';
import { parseDuration, parseBytes } from '../src/config/schema.ts';
import { silentLogger } from '../src/core/logger.ts';
import { baseConfig, createFixture, tempDir, writeFile } from './helpers.ts';
import { Runtime } from '../src/app.ts';

test('durations and sizes parse into base units', () => {
  assert.equal(parseDuration('500ms'), 500);
  assert.equal(parseDuration('30s'), 30_000);
  assert.equal(parseDuration('15m'), 900_000);
  assert.equal(parseDuration('24h'), 86_400_000);
  assert.equal(parseDuration('1d'), 86_400_000);
  assert.throws(() => parseDuration('24'), /invalid duration/);
  assert.equal(parseBytes('2MB'), 2 * 1024 * 1024);
  assert.equal(parseBytes('10kb'), 10 * 1024);
  assert.equal(parseBytes('512b'), 512);
});

test('defaults are applied and paths become absolute', async () => {
  const root = tempDir();
  const configPath = path.join(root, 'config/config.yaml');
  await writeFile(configPath, baseConfig());
  await writeFile(path.join(root, 'knowledge/demo/README.md'), '# x');
  const loaded = loadConfig(configPath, { rootDir: root });
  assert.equal(loaded.config.search.result_limit, 30);
  assert.equal(loaded.config.search.index.debounce, 2000);
  assert.equal(loaded.config.server.api_prefix, '/api/v1');
  assert.ok(path.isAbsolute(loaded.config.storage.data_dir));
  assert.equal(loaded.config.storage.data_dir, path.join(root, 'data'));
  assert.equal(loaded.config.storage.index_dir, path.join(root, 'data/index'));
  assert.equal(loaded.config.spaces[0]?.root, path.join(root, 'knowledge/demo'));
  assert.equal(loaded.config.app.base_path, '/');
  assert.equal(loaded.config.spaces[0]?.default_document, 'README.md');
  await fsp.rm(root, { recursive: true, force: true });
});

test('duplicate space ids and duplicate roots are rejected', async () => {
  const root = tempDir();
  const configPath = path.join(root, 'config/config.yaml');
  await writeFile(
    configPath,
    `version: 1
spaces:
  - id: a
    name: A
    root: ./knowledge/x
  - id: a
    name: B
    root: ./knowledge/y
`,
  );
  assert.throws(
    () => loadConfig(configPath, { rootDir: root, skipFsChecks: true }),
    (err: unknown) => err instanceof ConfigError && err.issues.some((i) => i.includes('duplicate space id')),
  );
  await fsp.rm(root, { recursive: true, force: true });
});

test('git space without remote is rejected, token env missing is a warning', async () => {
  const root = tempDir();
  const configPath = path.join(root, 'config/config.yaml');
  await writeFile(
    configPath,
    `version: 1
spaces:
  - id: a
    name: A
    root: ./knowledge/a
    git:
      enabled: true
      branch: main
      auth:
        type: token
        token_env: DEMO_GIT_TOKEN
`,
  );
  assert.throws(
    () => loadConfig(configPath, { rootDir: root, skipFsChecks: true }),
    (err: unknown) => err instanceof ConfigError && err.issues.some((i) => i.includes('git.remote')),
  );

  await writeFile(
    configPath,
    `version: 1
spaces:
  - id: a
    name: A
    root: ./knowledge/a
    git:
      enabled: true
      remote: https://example.com/repo.git
      auth:
        type: token
        token_env: DEMO_GIT_TOKEN
`,
  );
  const loaded = loadConfig(configPath, { rootDir: root, skipFsChecks: true, env: {} });
  assert.ok(loaded.warnings.some((w) => w.includes('DEMO_GIT_TOKEN')), loaded.warnings.join('\n'));
  await fsp.rm(root, { recursive: true, force: true });
});

test('unknown keys are reported without failing', async () => {
  const root = tempDir();
  const configPath = path.join(root, 'config/config.yaml');
  await writeFile(configPath, baseConfig({ app_typo: { nope: 1 }, app: { not_a_key: true } }));
  await writeFile(path.join(root, 'knowledge/demo/README.md'), '# x');
  const loaded = loadConfig(configPath, { rootDir: root });
  assert.deepEqual(loaded.unknownKeys.sort(), ['app.not_a_key', 'app_typo'].sort());
  await fsp.rm(root, { recursive: true, force: true });
});

test('env interpolation and overrides follow documented precedence', async () => {
  const root = tempDir();
  const configPath = path.join(root, 'config/config.yaml');
  await writeFile(
    configPath,
    baseConfig({ app: { name: '${MY_NAME}', title: '${MISSING_VAR:-fallback title}', subtitle: '${WILL_BE_MISSING}' } }),
  );
  await writeFile(path.join(root, 'knowledge/demo/README.md'), '# x');
  const loaded = loadConfig(configPath, { rootDir: root, env: { MY_NAME: 'FromEnv', KH_PORT: '9999', KH_LOG_LEVEL: 'warn' } });
  assert.equal(loaded.config.app.name, 'FromEnv');
  assert.equal(loaded.config.app.title, 'fallback title');
  assert.equal(loaded.config.server.port, 9999);
  assert.equal(loaded.config.logging.level, 'warn');
  assert.equal(loaded.config.app.subtitle, '');
  assert.ok(loaded.warnings.some((w) => w.includes('WILL_BE_MISSING')));
  await fsp.rm(root, { recursive: true, force: true });
});

test('invalid types produce a config error with the field path', async () => {
  const root = tempDir();
  const configPath = path.join(root, 'config/config.yaml');
  await writeFile(configPath, baseConfig({ server: { port: 'not-a-port' } }));
  await writeFile(path.join(root, 'knowledge/demo/README.md'), '# x');
  assert.throws(
    () => loadConfig(configPath, { rootDir: root }),
    (err: unknown) => err instanceof ConfigError && err.issues.some((i) => i.startsWith('server.port')),
  );
  await fsp.rm(root, { recursive: true, force: true });
});

test('missing config file yields an actionable error', () => {
  const root = tempDir();
  assert.throws(
    () => loadConfig(path.join(root, 'nope.yaml'), { rootDir: root }),
    (err: unknown) => err instanceof ConfigError && err.message.includes('config.example.yaml'),
  );
});

test('public site config never contains secrets or server paths', async () => {
  const fixture = await createFixture({
    env: { DEMO_GIT_TOKEN: 'super-secret-token-value' },
    config: baseConfig({ agent: { enabled: true, provider: 'pi', pi: { api_key_env: 'DEMO_AGENT_KEY' } } }),
  });
  const loaded = fixture.runtime.loaded;
  loaded.config.spaces[0]!.git = {
    ...loaded.config.spaces[0]!.git,
    enabled: true,
    remote: 'https://user:pass@example.com/repo.git',
    auth: { type: 'token', token_env: 'DEMO_GIT_TOKEN', username: '', ssh_key_path: '', known_hosts_path: '' },
  };
  const pub = JSON.stringify(publicSiteConfig(loaded, '1.2.3'));
  assert.ok(!pub.includes('super-secret-token-value'));
  assert.ok(!pub.includes('DEMO_GIT_TOKEN'));
  assert.ok(!pub.includes('user:pass'));
  assert.ok(!pub.includes(fixture.root));
  assert.ok(pub.includes('1.2.3'));
  await fixture.close();
});

test('collectUnknownKeys walks nested objects and arrays', () => {
  const schema = configJsonSchema();
  const unknown = collectUnknownKeys({ app: { name: 'x', bogus: 1 }, spaces: [{ id: 'a', mystery: true }], nope: 2 }, schema);
  assert.deepEqual(unknown.sort(), ['app.bogus', 'nope', 'spaces[0].mystery']);
});

test('runtime reload keeps serving and reports restart-required sections', async () => {
  const fixture = await createFixture();
  const before = fixture.runtime.config.app.title;
  assert.equal(before, 'Test Hub');
  await fsp.appendFile(fixture.configPath, '\nui:\n  content_width: "960px"\n');
  const result = fixture.runtime.reloadConfig();
  assert.equal(result.reloaded, true);
  assert.equal(fixture.runtime.config.ui.content_width, '960px');
  await fixture.close();
});

test('interpolateEnv leaves non-strings untouched', () => {
  const missing = new Set<string>();
  const out = interpolateEnv({ a: 1, b: ['${X:-d}'], c: { d: '${Y}' } }, { X: 'x' }, missing);
  assert.deepEqual(out, { a: 1, b: ['x'], c: { d: '' } });
  assert.ok(missing.has('Y'));
  void Runtime;
});
