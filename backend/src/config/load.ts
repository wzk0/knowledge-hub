/**
 * Config loading: YAML → env interpolation → env overrides → zod validation →
 * derived values (absolute paths) → warnings (unknown keys, risky combos).
 *
 * Never logs or exports secret values. Secrets are resolved lazily by the
 * components that need them (git sync, agent provider) through `resolveSecret`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { z } from 'zod';
import { configSchema, type RawConfig } from './schema.ts';

export class ConfigError extends Error {
  readonly issues: string[];
  constructor(message: string, issues: string[] = []) {
    super(message);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

export interface LoadedConfig {
  /** Fully resolved config with absolute paths. */
  config: RawConfig;
  /** Absolute path of the config file that was loaded. */
  configPath: string;
  /** Directory used to resolve relative paths (process cwd by default). */
  rootDir: string;
  /** Stable hash of the effective config (used to invalidate the index snapshot). */
  hash: string;
  warnings: string[];
  /** Keys present in the YAML file that the schema does not know about. */
  unknownKeys: string[];
}

export interface LoadOptions {
  env?: NodeJS.ProcessEnv;
  rootDir?: string;
  /** Skip filesystem existence checks (used by tests / `config:check --no-fs`). */
  skipFsChecks?: boolean;
}

const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/** `${VAR}` / `${VAR:-default}` interpolation for YAML string values. */
export function interpolateEnv(input: unknown, env: NodeJS.ProcessEnv, missing: Set<string>): unknown {
  if (typeof input === 'string') {
    return input.replace(ENV_REF, (_all, name: string, fallback: string | undefined) => {
      const value = env[name];
      if (value !== undefined) return value;
      if (fallback !== undefined) return fallback;
      missing.add(name);
      return '';
    });
  }
  if (Array.isArray(input)) return input.map((v) => interpolateEnv(v, env, missing));
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = interpolateEnv(v, env, missing);
    }
    return out;
  }
  return input;
}

/** Documented environment overrides (highest priority). */
export function applyEnvOverrides(raw: Record<string, any>, env: NodeJS.ProcessEnv, warnings: string[]): void {
  const num = (v: string | undefined): number | undefined => {
    if (v === undefined || v === '') return undefined;
    const n = Number(v);
    if (!Number.isFinite(n)) {
      warnings.push(`environment override ignored: not a number ("${v}")`);
      return undefined;
    }
    return n;
  };
  const bool = (v: string | undefined): boolean | undefined =>
    v === undefined || v === '' ? undefined : /^(1|true|yes|on)$/i.test(v);

  const port = num(env.KH_PORT);
  if (port !== undefined) raw.server.port = port;
  if (env.KH_HOST) raw.server.host = env.KH_HOST;
  if (env.KH_BASE_URL) raw.app.base_url = env.KH_BASE_URL;
  if (env.KH_BASE_PATH) raw.app.base_path = env.KH_BASE_PATH;
  if (env.KH_LANGUAGE) raw.app.language = env.KH_LANGUAGE;
  if (env.KH_TIMEZONE) {
    raw.app.timezone = env.KH_TIMEZONE;
    raw.scheduler.timezone = env.KH_TIMEZONE;
  }
  if (env.KH_ENVIRONMENT) raw.app.environment = env.KH_ENVIRONMENT;
  if (env.KH_LOG_LEVEL) raw.logging.level = env.KH_LOG_LEVEL;
  if (env.KH_DATA_DIR) raw.storage.data_dir = env.KH_DATA_DIR;
  if (env.KH_KNOWLEDGE_DIR) raw.storage.knowledge_dir = env.KH_KNOWLEDGE_DIR;

  const agentEnabled = bool(env.KH_AGENT_ENABLED);
  if (agentEnabled !== undefined) raw.agent.enabled = agentEnabled;
  if (env.KH_AGENT_PROVIDER) raw.agent.provider = env.KH_AGENT_PROVIDER;
  if (env.KH_AGENT_EXECUTABLE) raw.agent.pi.executable = env.KH_AGENT_EXECUTABLE;
  if (env.KH_AGENT_MODEL) raw.agent.pi.model = env.KH_AGENT_MODEL;

  const schedulerEnabled = bool(env.KH_SCHEDULER_ENABLED);
  if (schedulerEnabled !== undefined) raw.scheduler.enabled = schedulerEnabled;
  const gitEnabled = bool(env.KH_GIT_ENABLED);
  if (gitEnabled !== undefined) raw.git.enabled = gitEnabled;
  const cors = env.KH_CORS_ORIGINS;
  if (cors) raw.api.cors_origins = cors.split(',').map((s) => s.trim()).filter(Boolean);
}

/** Collect dotted paths of keys unknown to the schema, using JSON Schema. */
export function collectUnknownKeys(value: unknown, jsonSchema: any, prefix = ''): string[] {
  const out: string[] = [];
  const walk = (val: unknown, schema: any, p: string): void => {
    if (val === null || typeof val !== 'object') return;
    let node = schema;
    if (node?.anyOf && Array.isArray(node.anyOf)) node = node.anyOf[0];
    if (Array.isArray(val)) {
      const itemSchema = node?.items ?? node?.prefixItems?.[0];
      if (!itemSchema) return;
      val.forEach((item, idx) => walk(item, itemSchema, `${p}[${idx}]`));
      return;
    }
    const props = node?.properties;
    const additional = node?.additionalProperties;
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const childPath = p ? `${p}.${k}` : k;
      if (props && Object.prototype.hasOwnProperty.call(props, k)) {
        walk(v, props[k], childPath);
        continue;
      }
      if (additional && typeof additional === 'object') {
        walk(v, additional, `${childPath}.*`);
        continue;
      }
      out.push(childPath);
    }
  };
  walk(value, jsonSchema, prefix);
  return out;
}

let cachedJsonSchema: any;

export function configJsonSchema(): any {
  if (!cachedJsonSchema) {
    cachedJsonSchema = z.toJSONSchema(configSchema, { io: 'input', unrepresentable: 'any', cycles: 'ref' });
  }
  return cachedJsonSchema;
}

/** Cross-field and filesystem checks that zod cannot express. */
export function validateSemantics(config: RawConfig, opts: { skipFsChecks?: boolean; env: NodeJS.ProcessEnv; warnings: string[] }): string[] {
  const errors: string[] = [];
  const { env, warnings } = opts;

  const ids = new Set<string>();
  const roots = new Map<string, string>();
  for (const space of config.spaces) {
    if (ids.has(space.id)) errors.push(`spaces: duplicate space id "${space.id}"`);
    ids.add(space.id);
    const rootKey = path.resolve(space.root);
    const clash = roots.get(rootKey);
    if (clash) errors.push(`spaces.${space.id}.root: same directory as space "${clash}" (${rootKey})`);
    roots.set(rootKey, space.id);

    if (!opts.skipFsChecks) {
      if (!existsSync(rootKey)) {
        warnings.push(`spaces.${space.id}.root does not exist yet: ${rootKey} (create it or enable git sync)`);
      } else {
        try {
          if (!statSync(rootKey).isDirectory()) errors.push(`spaces.${space.id}.root is not a directory: ${rootKey}`);
        } catch (err) {
          errors.push(`spaces.${space.id}.root: ${(err as Error).message}`);
        }
      }
    }

    if (space.git.enabled) {
      if (!space.git.remote) errors.push(`spaces.${space.id}.git.remote is required when git is enabled`);
      if (space.git.remote) {
        const scheme = space.git.remote.includes('://') ? space.git.remote.split('://')[0] : space.git.remote.includes('@') ? 'ssh' : '';
        if (!scheme) errors.push(`spaces.${space.id}.git.remote must be an URL (git@host:path is treated as ssh)`);
        else if (!config.git.allowed_remote_schemes.includes(scheme as string)) {
          errors.push(`spaces.${space.id}.git.remote scheme "${scheme}" is not in git.allowed_remote_schemes`);
        }
      }
      if (space.git.auth.type === 'token') {
        if (!space.git.auth.token_env) {
          errors.push(`spaces.${space.id}.git.auth.token_env is required for token auth`);
        } else if (!env[space.git.auth.token_env]) {
          warnings.push(
            `spaces.${space.id}.git: environment variable ${space.git.auth.token_env} is not set — fetch will fail until it is provided`,
          );
        }
      }
      if (space.git.auth.type === 'ssh') {
        if (!space.git.auth.ssh_key_path) errors.push(`spaces.${space.id}.git.auth.ssh_key_path is required for ssh auth`);
        else if (!opts.skipFsChecks && !existsSync(space.git.auth.ssh_key_path)) {
          errors.push(`spaces.${space.id}.git.auth.ssh_key_path does not exist: ${space.git.auth.ssh_key_path}`);
        }
      }
    }
    if (space.git.auth.type === 'token' && !space.git.enabled) {
      warnings.push(`spaces.${space.id}.git.auth is configured but git is disabled`);
    }
  }

  if (!ids.has(config.spaces.find((s) => s.enabled)?.id ?? '')) {
    errors.push('spaces: at least one space must be enabled');
  }

  if (config.markdown.toc.min_depth > config.markdown.toc.max_depth) {
    errors.push('markdown.toc.min_depth must be <= markdown.toc.max_depth');
  }
  if (config.search.min_query_length > 10) errors.push('search.min_query_length is too large');

  if (config.agent.enabled) {
    if (config.agent.provider === 'none') errors.push('agent.enabled is true but agent.provider is "none"');
    if (!opts.skipFsChecks && config.agent.prompt.system_file) {
      if (!existsSync(config.agent.prompt.system_file)) {
        warnings.push(`agent.prompt.system_file not found: ${config.agent.prompt.system_file} (using built-in prompt)`);
      }
    }
    const allowed = config.agent.knowledge.allowed_spaces;
    if (allowed.length === 0) {
      warnings.push('agent.knowledge.allowed_spaces is empty: falling back to spaces with agent.allowed = true');
    }
    for (const id of allowed) {
      if (!ids.has(id)) errors.push(`agent.knowledge.allowed_spaces references unknown space "${id}"`);
    }
    if (config.agent.pi.api_key_env && !env[config.agent.pi.api_key_env]) {
      warnings.push(`agent.pi.api_key_env "${config.agent.pi.api_key_env}" is not set in the environment`);
    }
  }

  if (!opts.skipFsChecks && config.agent.enabled && config.agent.pi.executable.includes('/')) {
    const exe = config.agent.pi.executable;
    if (path.isAbsolute(exe) && !existsSync(exe)) {
      warnings.push(`agent.pi.executable not found: ${exe} — smart search will be reported as unavailable`);
    }
  }

  if (config.server.host === '0.0.0.0' && config.api.cors_origins.length === 0) {
    warnings.push('server.host is 0.0.0.0 with no api.cors_origins: only same-origin browser access is allowed');
  }
  if (config.app.environment === 'production' && config.logging.level === 'debug') {
    warnings.push('logging.level=debug in production may log request detail');
  }
  if (config.markdown.allow_html && !config.markdown.sanitize_html) {
    warnings.push('markdown.allow_html with markdown.sanitize_html=false allows raw HTML from knowledge files (XSS risk)');
  }

  return errors;
}

function normalizeBasePath(p: string): string {
  if (!p || p === '/') return '/';
  let out = p.startsWith('/') ? p : `/${p}`;
  if (!out.endsWith('/')) out += '/';
  return out;
}

function deriveDirs(config: RawConfig, rootDir: string): void {
  const dataDir = path.resolve(rootDir, config.storage.data_dir);
  const sub = (value: string, fallback: string, base: string) => (value ? path.resolve(rootDir, value) : path.join(base, fallback));
  config.storage.data_dir = dataDir;
  config.storage.index_dir = sub(config.storage.index_dir, 'index', dataDir);
  config.storage.cache_dir = sub(config.storage.cache_dir, 'cache', dataDir);
  config.storage.log_dir = sub(config.storage.log_dir, 'logs', dataDir);
  config.storage.temp_dir = sub(config.storage.temp_dir, 'tmp', dataDir);
  config.storage.backup_dir = sub(config.storage.backup_dir, 'backups', dataDir);
  config.storage.knowledge_dir = path.resolve(rootDir, config.storage.knowledge_dir);
  if (!config.logging.dir) config.logging.dir = config.storage.log_dir;
  else config.logging.dir = path.resolve(rootDir, config.logging.dir);
  if (!config.git.log_path) config.git.log_path = path.join(config.storage.log_dir, 'git-sync.log');
  else config.git.log_path = path.resolve(rootDir, config.git.log_path);
  if (!config.agent.pi.working_directory) config.agent.pi.working_directory = path.join(config.storage.temp_dir, 'agent');
  else config.agent.pi.working_directory = path.resolve(rootDir, config.agent.pi.working_directory);
  config.agent.prompt.system_file = config.agent.prompt.system_file
    ? path.resolve(rootDir, config.agent.prompt.system_file)
    : '';
  config.app.base_path = normalizeBasePath(config.app.base_path);
  config.app.base_url = config.app.base_url.replace(/\/+$/, '');

  for (const space of config.spaces) {
    space.root = space.root ? path.resolve(rootDir, space.root) : path.join(config.storage.knowledge_dir, space.id);
    if (space.git.enabled) {
      space.git.local_dir = space.git.local_dir
        ? path.resolve(rootDir, space.git.local_dir)
        : path.join(dataDir, 'git', `${space.id}.git`);
      if (space.git.auth.ssh_key_path) space.git.auth.ssh_key_path = path.resolve(rootDir, space.git.auth.ssh_key_path);
      if (space.git.auth.known_hosts_path) space.git.auth.known_hosts_path = path.resolve(rootDir, space.git.auth.known_hosts_path);
    }
    space.attachments.dir = space.attachments.dir ? path.resolve(space.root, space.attachments.dir) : space.root;
    space.attachments.images_dir = space.attachments.images_dir
      ? path.resolve(space.root, space.attachments.images_dir)
      : space.root;
    if (!space.attachments.url_prefix) space.attachments.url_prefix = `${config.server.api_prefix}/spaces/${space.id}/attachments`;
    if (!space.default_document) space.default_document = 'README.md';
  }
}

export function parseConfigDocument(text: string, env: NodeJS.ProcessEnv, warnings: string[]): Record<string, any> {
  let doc: unknown;
  try {
    doc = yaml.load(text, { filename: 'config.yaml', schema: yaml.JSON_SCHEMA });
  } catch (err) {
    const e = err as yaml.YAMLException;
    throw new ConfigError(`YAML 解析失败: ${e.message.split('\n')[0]}`, [fmtYamlError(e)]);
  }
  if (doc === null || doc === undefined) doc = {};
  if (typeof doc !== 'object' || Array.isArray(doc)) throw new ConfigError('配置文件顶层必须是 YAML 映射（key: value）');
  const missing = new Set<string>();
  const interpolated = interpolateEnv(doc, env, missing) as Record<string, any>;
  for (const name of missing) warnings.push(`environment variable ${name} is referenced but not set (empty value used)`);
  // Fill in every defaulted section so env overrides never hit `undefined`.
  interpolated.spaces ??= [];
  for (const key of ['app', 'server', 'storage', 'runtime', 'markdown', 'search', 'agent', 'git', 'scheduler', 'api', 'security', 'logging', 'cache', 'performance', 'backup', 'ui'] as const) {
    interpolated[key] ??= {};
  }
  applyEnvOverrides(interpolated, env, warnings);
  return interpolated;
}

function fmtYamlError(e: yaml.YAMLException): string {
  if (e.mark) return `第 ${e.mark.line + 1} 行第 ${e.mark.column + 1} 列: ${e.reason}`;
  return e.reason ?? e.message;
}

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const where = issue.path.length ? issue.path.join('.') : '(root)';
    return `${where}: ${issue.message}`;
  });
}

const CONFIG_MISSING_HINT = (p: string) =>
  `找不到配置文件 ${p}\n` +
  '  第一次部署请复制模板：cp config/config.example.yaml config/config.yaml\n' +
  '  或设置环境变量 KH_CONFIG 指向配置文件路径。';

export function resolveConfigPath(rootDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.KH_CONFIG || env.KNOWLEDGE_HUB_CONFIG;
  if (explicit) return path.resolve(rootDir, explicit);
  const candidates = ['config/config.yaml', 'config/config.yml', 'knowledge-hub.yaml', 'config.example.yaml'];
  for (const rel of candidates) {
    const full = path.resolve(rootDir, rel);
    if (existsSync(full)) return full;
  }
  throw new ConfigError(CONFIG_MISSING_HINT(path.resolve(rootDir, 'config/config.yaml')));
}

export function loadConfig(configPath?: string, opts: LoadOptions = {}): LoadedConfig {
  const env = opts.env ?? process.env;
  const rootDir = path.resolve(opts.rootDir ?? env.KH_ROOT ?? process.cwd());
  const filePath = configPath ? path.resolve(rootDir, configPath) : resolveConfigPath(rootDir, env);
  const warnings: string[] = [];

  if (!existsSync(filePath)) throw new ConfigError(CONFIG_MISSING_HINT(filePath));
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new ConfigError(`无法读取配置文件 ${filePath}: ${(err as Error).message}`);
  }
  if (!text.trim()) throw new ConfigError(`配置文件为空: ${filePath}`);

  const raw = parseConfigDocument(text, env, warnings);
  if (!Array.isArray(raw.spaces) || raw.spaces.length === 0) {
    throw new ConfigError(`配置缺少知识空间定义（spaces 至少需要一个条目）`, ['spaces: 至少配置一个知识空间']);
  }
  for (const space of raw.spaces as Record<string, any>[]) {
    if (space && typeof space === 'object') {
      space.git ??= {};
      space.git.auth ??= {};
      space.git.fetch ??= {};
      space.exclude ??= {};
      space.attachments ??= {};
      space.frontmatter ??= {};
      space.search ??= {};
      space.agent ??= {};
    }
  }

  const jsonSchema = configJsonSchema();
  const unknownKeys = collectUnknownKeys(raw, jsonSchema);

  let parsed: RawConfig;
  try {
    parsed = configSchema.parse(raw);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new ConfigError(`配置校验失败 (${filePath})`, formatIssues(error));
    }
    throw error;
  }

  deriveDirs(parsed, rootDir);

  const errors = validateSemantics(parsed, { skipFsChecks: opts.skipFsChecks, env, warnings });
  if (errors.length) throw new ConfigError(`配置不合法 (${filePath})`, errors);
  if (!existsSync(filePath)) throw new ConfigError(CONFIG_MISSING_HINT(filePath));

  const hash = createHash('sha256').update(JSON.stringify(parsed)).digest('hex').slice(0, 16);

  try {
    realpathSync(filePath);
  } catch {
    /* ignore */
  }

  return { config: parsed, configPath: filePath, rootDir, hash, warnings, unknownKeys };
}

/**
 * Resolve a secret from the environment. Returns undefined when unset.
 * Never logs the value; callers must not put it in argv or URLs.
 */
export function resolveSecret(envName: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!envName) return undefined;
  const value = env[envName];
  return value && value.length > 0 ? value : undefined;
}

export function isSecretEnvName(name: string): boolean {
  return /(token|key|secret|password|passwd|credential)/i.test(name);
}

/** Public (frontend-safe) view of the config. Never includes secrets or server paths. */
export function publicSiteConfig(loaded: LoadedConfig, version: string) {
  const c = loaded.config;
  return {
    app: {
      name: c.app.name,
      title: c.app.title,
      subtitle: c.app.subtitle,
      description: c.app.description,
      language: c.app.language,
      timezone: c.app.timezone,
      basePath: c.app.base_path,
      version: c.app.version_display ? version : null,
      welcome: c.app.welcome,
      intro: c.app.intro,
      theme: { default: c.app.theme.default, allowSwitch: c.app.theme.allow_switch },
      branding: { logo: c.app.branding.logo, favicon: c.app.branding.favicon },
      footer: c.app.footer,
      home: c.app.home,
      status: c.app.status,
    },
    ui: {
      showSearch: c.ui.show_search,
      showFavorites: c.ui.show_favorites,
      showToc: c.ui.show_toc,
      tocDepth: c.ui.toc_depth,
      showBreadcrumbs: c.ui.show_breadcrumbs,
      showPrevNext: c.ui.show_prev_next,
      showRelated: c.ui.show_related,
      relatedLimit: c.ui.related_limit,
      showUpdatedAt: c.ui.show_updated_at,
      showSource: c.ui.show_source,
      showTags: c.ui.show_tags,
      showRecentDocuments: c.ui.show_recent_documents,
      showStatistics: c.ui.show_statistics,
      smoothScroll: c.ui.smooth_scroll,
      animations: c.ui.animations,
      navDefaultExpanded: c.ui.nav_default_expanded,
      stripOrderPrefix: c.ui.strip_order_prefix,
      mobileNav: c.ui.mobile_nav,
      contentWidth: c.ui.content_width,
      fontFamily: c.ui.font_family,
      fontSize: c.ui.font_size,
      lineHeight: c.ui.line_height,
      codeFont: c.ui.code_font,
      codeTheme: c.ui.code_theme,
      codeWrap: c.ui.code_wrap,
      searchShortcut: c.ui.search_shortcut,
    },
    markdown: {
      math: c.markdown.math.enabled,
      mermaid: c.markdown.mermaid.enabled,
      highlight: c.markdown.highlight.enabled,
      lineNumbers: c.markdown.highlight.line_numbers,
      tocDepth: c.markdown.toc.max_depth,
      tocMinDepth: c.markdown.toc.min_depth,
    },
    features: {
      search: c.search.enabled,
      agent: c.agent.enabled,
      smartSearch: c.agent.enabled && c.agent.features.smart_search,
      qa: c.agent.enabled && c.agent.features.qa,
      gitSync: c.spaces.some((s) => s.git.enabled) && c.git.enabled,
      favorites: c.ui.show_favorites,
      tags: c.api.tags_enabled && c.search.enabled,
    },
    spaces: c.spaces
      .filter((s) => s.enabled)
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
      .map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        icon: s.icon,
        defaultDocument: s.default_document,
        git: s.git.enabled,
      })),
  };
}
