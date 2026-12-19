/**
 * Generates docs/CONFIG.md from the JSON Schema representation of the config.
 * Descriptions live in a small map here (kept short); the annotated template
 * `config/config.example.yaml` is the primary reference for operators.
 */
const NOTES: Record<string, string> = {
  'app.name': '程序名（日志/内部标识）',
  'app.title': '站点主标题',
  'app.subtitle': '站点副标题',
  'app.base_url': '对外访问地址，用于绝对链接',
  'app.base_path': '反向代理子路径，例如 `/kb/`（修改需重启）',
  'app.environment': '`production` / `development`',
  'app.theme.default': '`system` / `light` / `dark`',
  'app.status.show': '是否允许前端展示只读运行状态',
  'server.host': '监听地址（Docker 内通常 `0.0.0.0`）',
  'server.port': '监听端口',
  'server.api_prefix': 'API 前缀，默认 `/api/v1`',
  'server.trust_proxy': '在反向代理后面时设为 true 以获取真实 IP',
  'storage.data_dir': '运行时数据根目录（索引/日志/缓存/Git 镜像）',
  'storage.knowledge_dir': '非 Git 空间内容根的默认父目录',
  'spaces[].root': '内容根目录（Git 空间在首次同步后指向导出目录）',
  'spaces[].exclude.dirs': '扫描时跳过的目录名或相对路径',
  'spaces[].hidden_files': '`skip`（默认）跳过以 `.` / `_` 开头的文件',
  'spaces[].frontmatter.strict': 'true 时 front matter 解析失败会阻止该文档进入索引',
  'spaces[].git.auth.token_env': '存 Token 的环境变量名（不要写 Token 本身）',
  'spaces[].git.fetch.interval': '自动 Fetch 周期，支持 `1h` / `6h` / `24h`',
  'markdown.allow_html': '默认 false：原始 HTML 被转义（安全默认值）',
  'markdown.sanitize_html': 'allow_html=true 时仍走白名单过滤',
  'markdown.toc.max_depth': '右侧 TOC 的最大标题层级',
  'search.enabled': '关闭后不建索引，`/search` 返回 404',
  'search.weights.title': '标题权重（相对值）',
  'search.chinese.mode': '`bigram`（默认，支持 2 字中文查询）或 `unigram`',
  'search.index.watch': '监听文件变化做增量索引',
  'search.index.rebuild_on_start': 'true = 忽略快照强制重建',
  'agent.enabled': '关闭时前端不显示智能检索，普通搜索不受影响',
  'agent.provider': '支持 `pi`、`hermes`、`none`',
  'agent.hermes.python': '安装了 Hermes Agent 的 Python 解释器',
  'agent.hermes.base_url': '兼容 Chat Completions 的模型服务地址',
  'agent.hermes.model': 'Hermes 选用的模型名称',
  'agent.hermes.api_key_env': '模型 API Key 的环境变量名',
  'agent.knowledge.max_rounds': '自主检索轮数上限，每轮至多 3 次只读操作',
  'agent.pi.executable': 'pi 可执行文件路径',
  'agent.pi.tools': '固定为空。模型的检索请求由后端执行',
  'agent.pi.api_key_env': '模型 API Key 的环境变量名',
  'agent.knowledge.allowed_spaces': '留空 = 使用各空间 `agent.allowed`',
  'agent.prompt.system_file': '系统提示词文件路径（可自定义）',
  'git.enabled': '全局 Git 开关（关闭后所有空间都不同步）',
  'git.update_index_after_fetch': 'Fetch 后自动更新索引',
  'scheduler.enabled': '服务器端定时任务总开关',
  'scheduler.index_check.interval': '定期校验索引与文件差异',
  'api.cors_origins': '留空 = 仅同源访问',
  'api.rate_limit.agent_max': 'Agent 接口独立限流',
  'security.headers.csp': 'Content-Security-Policy（修改后建议重启）',
  'security.paths.follow_symlinks': '默认 false：不提供符号链接文件',
  'security.redact_patterns': '日志脱敏正则（不区分大小写）',
  'logging.level': '`debug` / `info` / `warn` / `error`（可热加载）',
  'ui.show_search': '是否显示全局搜索入口',
  'ui.show_favorites': '是否显示收藏入口',
  'ui.strip_order_prefix': '侧边栏隐藏 `01-` 这类排序前缀（路径不变）',
  'ui.content_width': '正文最大宽度',
};

interface JsonSchemaNode {
  type?: string;
  default?: unknown;
  enum?: unknown[];
  properties?: Record<string, JsonSchemaNode>;
  items?: JsonSchemaNode;
  additionalProperties?: JsonSchemaNode;
  anyOf?: JsonSchemaNode[];
}

function typeOf(node: JsonSchemaNode): string {
  if (!node) return 'any';
  if (node.enum) return node.enum.map((v) => `\`${String(v)}\``).join('、');
  if (node.type === 'array') return `${typeOf(node.items ?? {})}[]`;
  if (node.type === 'object' && node.additionalProperties) return `map<${typeOf(node.additionalProperties)}>`;
  if (node.type) return node.type;
  if (node.anyOf?.length) return node.anyOf.map(typeOf).join('、');
  return 'any';
}

function formatDefault(value: unknown): string {
  if (value === undefined) return '';
  if (value === null) return '`null`';
  if (typeof value === 'string') return value === '' ? '`""`' : `\`${value}\``;
  if (Array.isArray(value)) return value.length === 0 ? '`[]`' : `\`${JSON.stringify(value)}\``;
  if (typeof value === 'object') return `\`${JSON.stringify(value)}\``;
  return `\`${String(value)}\``;
}

export function renderConfigDocs(schema: JsonSchemaNode): string {
  const lines: string[] = [];
  lines.push('# 配置参考（自动生成）');
  lines.push('');
  lines.push('> 由 `node dist/cli.js gen:docs` 根据 `backend/src/config/schema.ts` 生成。');
  lines.push('> 带注释的完整模板见 `config/config.example.yaml`，部署与热加载说明见 `docs/CONFIG.md`。');
  lines.push('');
  lines.push('| 配置项 | 类型 | 默认值 | 说明 |');
  lines.push('|---|---|---|---|');

  const walk = (node: JsonSchemaNode, prefix: string): void => {
    if (!node) return;
    if (node.anyOf?.length) {
      const inner = node.anyOf[0];
      if (inner) walk(inner, prefix);
      return;
    }
    if (node.type === 'object' && node.properties) {
      for (const [key, child] of Object.entries(node.properties)) {
        const path = prefix ? `${prefix}.${key}` : key;
        walk(child, path);
      }
      return;
    }
    if (node.type === 'array' && node.items) {
      if (node.items.type === 'object') {
        walk(node.items, `${prefix}[]`);
        return;
      }
      lines.push(`| \`${prefix}\` | ${typeOf(node)} | ${formatDefault(node.default)} | ${NOTES[prefix] ?? ''} |`);
      return;
    }
    lines.push(`| \`${prefix}\` | ${typeOf(node)} | ${formatDefault(node.default)} | ${NOTES[prefix] ?? ''} |`);
  };

  if (schema.properties) {
    for (const [key, child] of Object.entries(schema.properties)) walk(child, key);
  }
  lines.push('');
  lines.push('## 环境变量覆盖');
  lines.push('');
  lines.push('| 变量 | 作用 |');
  lines.push('|---|---|');
  lines.push('| `KH_CONFIG` | 配置文件路径 |');
  lines.push('| `KH_ROOT` | 相对路径解析根目录（默认进程工作目录） |');
  lines.push('| `KH_HOST` / `KH_PORT` | 监听地址与端口 |');
  lines.push('| `KH_BASE_URL` / `KH_BASE_PATH` / `KH_LANGUAGE` / `KH_TIMEZONE` / `KH_ENVIRONMENT` | 站点 |');
  lines.push('| `KH_LOG_LEVEL` | 日志级别 |');
  lines.push('| `KH_DATA_DIR` / `KH_KNOWLEDGE_DIR` | 目录 |');
  lines.push('| `KH_CORS_ORIGINS` | 逗号分隔的允许来源 |');
  lines.push('| `KH_AGENT_ENABLED` / `KH_AGENT_PROVIDER` / `KH_AGENT_EXECUTABLE` / `KH_AGENT_MODEL` | Agent |');
  lines.push('| `KH_SCHEDULER_ENABLED` / `KH_GIT_ENABLED` | 调度器与 Git |');
  lines.push('| `*_GIT_TOKEN` 等 | 由 `space.git.auth.token_env` 指定的敏感值 |');
  lines.push('| `AGENT_API_KEY` 等 | 由所选提供方的 `api_key_env` 指定的敏感值 |');
  lines.push('');
  return `${lines.join('\n')}\n`;
}
