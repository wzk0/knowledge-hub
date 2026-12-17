/**
 * Knowledge Hub configuration schema (single source of truth).
 *
 * Every option has a safe default. The schema is used for:
 *   - startup validation (with precise error paths)
 *   - docs/CONFIG.md generation (`npm run docs:config`)
 *   - unknown-key warnings (see `collectUnknownKeys` in load.ts)
 *
 * Secrets are never stored here: only the *name* of the environment variable
 * that holds them (`token_env`, `api_key_env`).
 */
import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* primitives                                                          */
/* ------------------------------------------------------------------ */

const DURATION_RE = /^\d+(ms|s|m|h|d)$/;

export function parseDuration(input: string | number): number {
  if (typeof input === 'number') return input;
  const m = DURATION_RE.exec(input.trim());
  if (!m) throw new Error(`invalid duration "${input}" (expected e.g. 500ms, 30s, 15m, 6h, 1d)`);
  const n = Number.parseInt(input, 10);
  switch (m[1]) {
    case 'ms':
      return n;
    case 's':
      return n * 1000;
    case 'm':
      return n * 60_000;
    case 'h':
      return n * 3_600_000;
    case 'd':
      return n * 86_400_000;
    default:
      return n * 1000;
  }
}

const duration = (def: string) =>
  z
    .string()
    .refine((v) => DURATION_RE.test(v.trim()), {
      message: `expected duration with unit, e.g. ${def}`,
    })
    .default(def)
    .transform((v) => parseDuration(v));

const sizeString = (def: string) =>
  z
    .string()
    .regex(/^\d+(b|kb|mb|gb)$/i, 'expected size with unit, e.g. 10MB')
    .default(def)
    .transform((v) => parseBytes(v));

const optionalDuration = (def: string) => duration(def);

export function parseBytes(input: string | number): number {
  if (typeof input === 'number') return input;
  const m = /^(\d+)\s*(b|kb|mb|gb)?$/i.exec(input.trim());
  if (!m) throw new Error(`invalid size "${input}"`);
  const n = Number.parseInt(m[1] as string, 10);
  const unit = (m[2] ?? 'b').toLowerCase();
  const mult = unit === 'gb' ? 1024 ** 3 : unit === 'mb' ? 1024 ** 2 : unit === 'kb' ? 1024 : 1;
  return n * mult;
}

const spaceId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'space id must be lowercase [a-z0-9_-], starting with a letter or digit');

/* ------------------------------------------------------------------ */
/* app                                                                 */
/* ------------------------------------------------------------------ */

const themeEnum = z.enum(['system', 'light', 'dark']);

const appSchema = z.object({
  name: z.string().min(1).default('Knowledge Hub'),
  title: z.string().min(1).default('Knowledge Hub'),
  subtitle: z.string().default(''),
  description: z.string().default(''),
  language: z.string().default('zh-CN'),
  timezone: z.string().default('Asia/Shanghai'),
  base_url: z.string().default('http://localhost:8080'),
  base_path: z.string().default('/'),
  environment: z.enum(['production', 'development']).default('production'),
  version_display: z.boolean().default(true),
  welcome: z.string().default(''),
  intro: z.string().default(''),
  theme: z
    .object({
      default: themeEnum.default('system'),
      allow_switch: z.boolean().default(true),
    })
    .prefault({}),
  branding: z
    .object({
      logo: z.string().default(''),
      favicon: z.string().default(''),
    })
    .prefault({}),
  footer: z
    .object({
      enabled: z.boolean().default(true),
      text: z.string().default(''),
      copyright: z.string().default(''),
    })
    .prefault({}),
  status: z
    .object({
      show: z.boolean().default(true),
      show_version: z.boolean().default(true),
      show_agent: z.boolean().default(true),
      show_git_sync: z.boolean().default(true),
    })
    .prefault({}),
  home: z
    .object({
      show_spaces: z.boolean().default(true),
      show_recent: z.boolean().default(true),
      recent_limit: z.number().int().min(1).max(50).default(8),
      show_statistics: z.boolean().default(true),
      show_welcome: z.boolean().default(true),
    })
    .prefault({}),
});

/* ------------------------------------------------------------------ */
/* server / storage / runtime                                          */
/* ------------------------------------------------------------------ */

const serverSchema = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().int().min(1).max(65535).default(8080),
  api_prefix: z
    .string()
    .regex(/^\/[a-zA-Z0-9/_-]*$/, 'api_prefix must start with "/"')
    .default('/api/v1'),
  request_timeout: duration('30s'),
  max_request_size: sizeString('2MB'),
  trust_proxy: z.boolean().default(false),
  compression: z.boolean().default(true),
  static_cache: duration('1h'),
  graceful_shutdown_timeout: duration('10s'),
});

const storageSchema = z.object({
  data_dir: z.string().default('./data'),
  index_dir: z.string().default(''),
  cache_dir: z.string().default(''),
  log_dir: z.string().default(''),
  temp_dir: z.string().default(''),
  backup_dir: z.string().default(''),
  knowledge_dir: z.string().default('./knowledge'),
});

const runtimeSchema = z.object({
  graceful_shutdown: duration('10s'),
  health_check_interval: duration('30s'),
  startup_checks: z
    .object({
      config: z.boolean().default(true),
      index: z.boolean().default(true),
      git: z.boolean().default(false),
    })
    .prefault({}),
  update_check: z.boolean().default(false),
});

/* ------------------------------------------------------------------ */
/* spaces                                                              */
/* ------------------------------------------------------------------ */

const gitAuthSchema = z
  .object({
    type: z.enum(['none', 'token', 'ssh']).default('none'),
    token_env: z.string().default(''),
    username: z.string().default(''),
    ssh_key_path: z.string().default(''),
    known_hosts_path: z.string().default(''),
  })
  .prefault({});

const spaceGitSchema = z
  .object({
    enabled: z.boolean().default(false),
    remote: z.string().default(''),
    branch: z.string().default('main'),
    local_dir: z.string().default(''),
    auth: gitAuthSchema,
    fetch: z
      .object({
        enabled: z.boolean().default(true),
        interval: duration('24h'),
        jitter: duration('5m'),
      })
      .prefault({}),
    allow_submodules: z.boolean().default(false),
    lfs: z.boolean().default(false),
  })
  .prefault({});

const spaceSchema = z.object({
  id: spaceId,
  name: z.string().min(1),
  description: z.string().default(''),
  icon: z.string().default(''),
  root: z.string().default(''),
  enabled: z.boolean().default(true),
  order: z.number().int().default(0),
  default_document: z.string().default(''),
  default_category: z.string().default(''),
  exclude: z
    .object({
      dirs: z.array(z.string()).default(['.git', '.venv', 'venv', 'node_modules', '__pycache__', '.obsidian', '.trash', '.idea', '.vscode']),
      files: z.array(z.string()).default(['.DS_Store', 'Thumbs.db']),
    })
    .prefault({}),
  include_extensions: z.array(z.string()).default(['.md', '.markdown']),
  hidden_files: z.enum(['skip', 'include']).default('skip'),
  frontmatter: z
    .object({
      enabled: z.boolean().default(true),
      strict: z.boolean().default(false),
    })
    .prefault({}),
  sort: z.enum(['alpha', 'mtime', 'frontmatter']).default('alpha'),
  max_document_size: sizeString('1MB'),
  attachments: z
    .object({
      dir: z.string().default(''),
      images_dir: z.string().default(''),
      url_prefix: z.string().default(''),
    })
    .prefault({}),
  search: z.object({ enabled: z.boolean().default(true) }).prefault({}),
  agent: z.object({ allowed: z.boolean().default(true) }).prefault({}),
  git: spaceGitSchema,
});

/* ------------------------------------------------------------------ */
/* markdown                                                            */
/* ------------------------------------------------------------------ */

const markdownSchema = z.object({
  gfm: z.boolean().default(true),
  math: z.object({ enabled: z.boolean().default(true) }).prefault({}),
  mermaid: z.object({ enabled: z.boolean().default(true) }).prefault({}),
  highlight: z
    .object({
      enabled: z.boolean().default(true),
      theme: z.string().default('github-dark-dimmed'),
      line_numbers: z.boolean().default(false),
    })
    .prefault({}),
  allow_html: z.boolean().default(false),
  sanitize_html: z.boolean().default(true),
  linkify: z.boolean().default(true),
  breaks: z.boolean().default(false),
  typographer: z.boolean().default(false),
  toc: z
    .object({
      enabled: z.boolean().default(true),
      min_depth: z.number().int().min(1).max(6).default(2),
      max_depth: z.number().int().min(1).max(6).default(4),
    })
    .prefault({}),
  anchors: z
    .object({
      style: z.enum(['github', 'hash']).default('github'),
      prefix: z.string().default(''),
      duplicate_suffix: z.boolean().default(true),
    })
    .prefault({}),
  links: z
    .object({
      external_new_tab: z.boolean().default(true),
      external_rel: z.string().default('noopener noreferrer nofollow'),
      resolve_relative: z.boolean().default(true),
    })
    .prefault({}),
  images: z
    .object({
      resolve_relative: z.boolean().default(true),
      allowed_protocols: z.array(z.string()).default(['http', 'https']),
    })
    .prefault({}),
  frontmatter: z
    .object({ enabled: z.boolean().default(true), render: z.boolean().default(false) })
    .prefault({}),
  max_document_size: sizeString('1MB'),
});

/* ------------------------------------------------------------------ */
/* search                                                              */
/* ------------------------------------------------------------------ */

const searchSchema = z.object({
  enabled: z.boolean().default(true),
  default_mode: z.enum(['fulltext', 'agent']).default('fulltext'),
  result_limit: z.number().int().min(1).max(100).default(30),
  snippet_length: z.number().int().min(20).max(2000).default(180),
  context_length: z.number().int().min(0).max(500).default(40),
  highlight: z.boolean().default(true),
  min_query_length: z.number().int().min(1).max(10).default(1),
  weights: z
    .object({
      title: z.number().min(0).default(5),
      headings: z.number().min(0).default(3),
      body: z.number().min(0).default(1),
      tags: z.number().min(0).default(4),
      category: z.number().min(0).default(2),
    })
    .prefault({}),
  bm25: z
    .object({ k1: z.number().min(0).default(1.2), b: z.number().min(0).max(1).default(0.75) })
    .prefault({}),
  chinese: z
    .object({
      mode: z.enum(['bigram', 'unigram']).default('bigram'),
      stopwords: z.array(z.string()).default([]),
    })
    .prefault({}),
  fuzzy: z
    .object({ enabled: z.boolean().default(false), max_distance: z.number().int().min(1).max(3).default(1), min_length: z.number().int().min(2).default(4) })
    .prefault({}),
  prefix: z.object({ enabled: z.boolean().default(true), min_length: z.number().int().min(1).default(2) }).prefault({}),
  cache: z
    .object({ enabled: z.boolean().default(true), ttl: duration('5m'), max_entries: z.number().int().min(0).default(200) })
    .prefault({}),
  index: z
    .object({
      incremental: z.boolean().default(true),
      rebuild_on_start: z.boolean().default(false),
      watch: z.boolean().default(true),
      debounce: duration('2s'),
      snapshot: z.boolean().default(true),
    })
    .prefault({}),
  exclude: z.object({ dirs: z.array(z.string()).default([]), files: z.array(z.string()).default([]) }).prefault({}),
  sort: z.enum(['relevance', 'updated', 'title']).default('relevance'),
});

/* ------------------------------------------------------------------ */
/* agent                                                               */
/* ------------------------------------------------------------------ */

const agentSchema = z.object({
  enabled: z.boolean().default(false),
  provider: z.enum(['pi', 'none']).default('pi'),
  default_timeout: duration('120s'),
  max_output_length: z.number().int().min(1000).max(1_000_000).default(12000),
  max_concurrency: z.number().int().min(1).max(8).default(2),
  queue_size: z.number().int().min(0).max(32).default(4),
  rate_limit: z
    .object({ window: duration('1m'), max: z.number().int().min(1).default(6) })
    .prefault({}),
  cache: z
    .object({ enabled: z.boolean().default(true), ttl: duration('10m'), max_entries: z.number().int().max(500).default(50) })
    .prefault({}),
  retry: z.object({ max: z.number().int().min(0).max(3).default(1), backoff: duration('2s') }).prefault({}),
  pi: z
    .object({
      executable: z.string().default('pi'),
      working_directory: z.string().default(''),
      args: z.array(z.string()).default([]),
      env: z.record(z.string(), z.string()).prefault({}),
      model: z.string().default(''),
      provider_name: z.string().default(''),
      api_key_env: z.string().default(''),
      tools: z.array(z.string()).default([]),
      timeout: duration('120s'),
      max_output_length: z.number().int().min(1000).default(12000),
      no_session: z.boolean().default(true),
      no_context_files: z.boolean().default(true),
      extra_args: z.array(z.string()).default([]),
      sandbox: z
        .object({
          enabled: z.boolean().default(false),
          command: z.string().default('bwrap'),
          args: z.array(z.string()).default([]),
        })
        .prefault({}),
    })
    .prefault({}),
  knowledge: z
    .object({
      allowed_spaces: z.array(z.string()).default([]),
      cross_space: z.boolean().default(false),
      include_images: z.boolean().default(false),
      max_documents: z.number().int().min(1).max(200).default(30),
      max_context_chars: z.number().int().min(2000).max(1_000_000).default(24000),
      max_file_bytes: sizeString('512KB'),
    })
    .prefault({}),
  prompt: z
    .object({ system_file: z.string().default('./config/prompts/knowledge-assistant.md'), extra_instructions: z.string().default('') })
    .prefault({}),
  features: z
    .object({
      smart_search: z.boolean().default(true),
      qa: z.boolean().default(true),
      cross_document: z.boolean().default(true),
    })
    .prefault({}),
});

/* ------------------------------------------------------------------ */
/* git / scheduler                                                     */
/* ------------------------------------------------------------------ */

const gitSchema = z.object({
  enabled: z.boolean().default(true),
  executable: z.string().default('git'),
  fetch_timeout: duration('5m'),
  network_retries: z.number().int().min(0).max(10).default(2),
  retry_backoff: duration('30s'),
  concurrency: z.number().int().min(1).max(8).default(2),
  allowed_remote_schemes: z.array(z.string()).default(['https', 'ssh', 'git', 'file']),
  update_index_after_fetch: z.boolean().default(true),
  keep_exports: z.number().int().min(1).max(10).default(2),
  log_path: z.string().default(''),
});

const schedulerSchema = z.object({
  enabled: z.boolean().default(true),
  timezone: z.string().default('Asia/Shanghai'),
  max_concurrency: z.number().int().min(1).max(8).default(2),
  first_run_delay: duration('30s'),
  job_timeout: duration('10m'),
  retry: z.object({ max: z.number().int().min(0).max(5).default(2), backoff: duration('1m') }).prefault({}),
  history_size: z.number().int().min(0).max(500).default(50),
  git_fetch: z.object({ enabled: z.boolean().default(true) }).prefault({}),
  index_check: z.object({ enabled: z.boolean().default(true), interval: duration('1h') }).prefault({}),
});

/* ------------------------------------------------------------------ */
/* api / security / logging / cache / performance / backup             */
/* ------------------------------------------------------------------ */

const apiSchema = z.object({
  cors_origins: z.array(z.string()).default([]),
  rate_limit: z
    .object({
      enabled: z.boolean().default(true),
      window: duration('1m'),
      max: z.number().int().min(1).default(120),
      agent_max: z.number().int().min(1).default(10),
    })
    .prefault({}),
  health_enabled: z.boolean().default(true),
  status_enabled: z.boolean().default(true),
  tags_enabled: z.boolean().default(true),
  max_results: z.number().int().min(1).max(100).default(30),
  access_log: z.boolean().default(true),
});

const securitySchema = z.object({
  headers: z
    .object({
      csp: z.string().default("default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"),
      hsts: z.boolean().default(false),
      frame_options: z.string().default('DENY'),
      referrer_policy: z.string().default('strict-origin-when-cross-origin'),
      nosniff: z.boolean().default(true),
      permissions_policy: z.string().default('camera=(), microphone=(), geolocation=()'),
    })
    .prefault({}),
  paths: z
    .object({
      restrict_to_knowledge_roots: z.boolean().default(true),
      reject_symlinks_outside_root: z.boolean().default(true),
      follow_symlinks: z.boolean().default(false),
      allowed_attachment_extensions: z
        .array(z.string())
        .default([
          '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.bmp',
          '.pdf', '.txt', '.zip', '.json', '.csv', '.xlsx', '.docx', '.pptx',
          '.mp4', '.webm', '.mp3', '.wav', '.woff', '.woff2',
        ]),
    })
    .prefault({}),
  redact_patterns: z
    .array(z.string())
    .default(['token', 'authorization', 'api[_-]?key', 'secret', 'password', 'passwd', 'credential']),
  allow_svg: z.boolean().default(true),
  max_url_length: z.number().int().min(64).max(8192).default(2048),
});

const loggingSchema = z.object({
  level: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  console: z.boolean().default(true),
  file: z.boolean().default(true),
  dir: z.string().default(''),
  file_name: z.string().default('knowledge-hub.log'),
  max_size: sizeString('20MB'),
  backup_count: z.number().int().min(0).max(100).default(5),
  format: z.enum(['text', 'json']).default('text'),
  redact_secrets: z.boolean().default(true),
  access_log: z.boolean().default(true),
  search_log: z.boolean().default(false),
  agent_log: z.boolean().default(true),
  git_log: z.boolean().default(true),
});

const cacheSchema = z.object({
  enabled: z.boolean().default(true),
  documents: z
    .object({ enabled: z.boolean().default(true), ttl: duration('10m'), max_entries: z.number().int().min(0).default(500) })
    .prefault({}),
  tree: z.object({ enabled: z.boolean().default(true), ttl: duration('30s') }).prefault({}),
  agent: z.object({ enabled: z.boolean().default(true) }).prefault({}),
});

const performanceSchema = z.object({
  max_concurrent_requests: z.number().int().min(1).max(1000).default(64),
  index_build_concurrency: z.number().int().min(1).max(16).default(4),
  pagination_size: z.number().int().min(1).max(200).default(20),
  static_cache_seconds: z.number().int().min(0).default(86400),
  max_document_read_size: sizeString('5MB'),
  lazy_load_documents: z.boolean().default(true),
});

const backupSchema = z.object({
  enabled: z.boolean().default(false),
  interval: duration('24h'),
  keep: z.number().int().min(1).max(60).default(7),
  include_index: z.boolean().default(false),
});

/* ------------------------------------------------------------------ */
/* ui                                                                  */
/* ------------------------------------------------------------------ */

const uiSchema = z.object({
  show_search: z.boolean().default(true),
  show_favorites: z.boolean().default(true),
  show_toc: z.boolean().default(true),
  toc_depth: z.number().int().min(1).max(6).default(3),
  show_breadcrumbs: z.boolean().default(true),
  show_prev_next: z.boolean().default(true),
  show_related: z.boolean().default(true),
  related_limit: z.number().int().min(1).max(10).default(4),
  show_updated_at: z.boolean().default(true),
  show_source: z.boolean().default(true),
  show_tags: z.boolean().default(true),
  show_recent_documents: z.boolean().default(true),
  show_statistics: z.boolean().default(true),
  smooth_scroll: z.boolean().default(true),
  animations: z.boolean().default(true),
  nav_default_expanded: z.boolean().default(true),
  strip_order_prefix: z.boolean().default(true),
  mobile_nav: z.enum(['drawer', 'bottom']).default('drawer'),
  content_width: z.string().default('820px'),
  font_family: z.string().default('system'),
  font_size: z.string().default('16px'),
  line_height: z.number().min(1).max(2.5).default(1.75),
  code_font: z.string().default('mono'),
  code_theme: z.string().default('github-dark-dimmed'),
  code_wrap: z.boolean().default(false),
  search_shortcut: z.string().default('mod+k'),
});

/* ------------------------------------------------------------------ */
/* root                                                                */
/* ------------------------------------------------------------------ */

export const configSchema = z.object({
  version: z.number().int().default(1),
  app: appSchema.prefault({}),
  server: serverSchema.prefault({}),
  storage: storageSchema.prefault({}),
  runtime: runtimeSchema.prefault({}),
  spaces: z.array(spaceSchema).min(1, 'at least one knowledge space is required'),
  markdown: markdownSchema.prefault({}),
  search: searchSchema.prefault({}),
  agent: agentSchema.prefault({}),
  git: gitSchema.prefault({}),
  scheduler: schedulerSchema.prefault({}),
  api: apiSchema.prefault({}),
  security: securitySchema.prefault({}),
  logging: loggingSchema.prefault({}),
  cache: cacheSchema.prefault({}),
  performance: performanceSchema.prefault({}),
  backup: backupSchema.prefault({}),
  ui: uiSchema.prefault({}),
});

export type RawConfig = z.output<typeof configSchema>;
export type RawConfigInput = z.input<typeof configSchema>;

export type SpaceConfig = RawConfig['spaces'][number];
export type AppConfig = RawConfig['app'];
export type UiConfig = RawConfig['ui'];
export type SearchConfig = RawConfig['search'];
export type AgentConfig = RawConfig['agent'];
export type MarkdownConfig = RawConfig['markdown'];
export type GitConfig = RawConfig['git'];
export type SchedulerConfig = RawConfig['scheduler'];
export type SecurityConfig = RawConfig['security'];
export type LoggingConfig = RawConfig['logging'];
export type ServerConfig = RawConfig['server'];
export type ApiConfig = RawConfig['api'];
