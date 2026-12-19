# 配置说明

所有服务器参数都在 `config/config.yaml` 中。前端没有配置编辑入口，这是硬性边界。

```bash
cp config/config.example.yaml config/config.yaml
node backend/dist/cli.js config:check
```

- `config/config.example.yaml` 是带完整中文注释的模板，逐字段解释。
- `docs/CONFIG-REFERENCE.md` 由 schema 自动生成（`node backend/dist/cli.js gen:docs`），列出全部字段、类型、默认值。
- `backend/src/config/schema.ts` 是字段定义的唯一权威。

## 1. 加载顺序与优先级

```
环境变量 > 配置文件 > 内置默认值
```

1. 定位配置文件：`--config <path>` → `KH_CONFIG` / `KNOWLEDGE_HUB_CONFIG` → `config/config.yaml` → `config.yml` → `knowledge-hub.yaml` → `config.example.yaml`。
2. 逐字符串做 `${VAR}` / `${VAR:-default}` 插值（未设置且无默认值 → 空串 + 警告）。
3. 应用环境变量覆盖（见 §4）。
4. YAML → zod 校验：类型/枚举/单位/范围。失败时打印 `字段路径: 原因`，进程退出码 1。
5. 未知字段只告警不阻断（便于版本升级时平滑迁移）。
6. 相对路径统一按 **进程工作目录**（可用 `KH_ROOT` 指定）解析成绝对路径。
7. 跨字段检查：空间 ID 唯一、根目录不重复、Git 配置完整、TOC 层级合法、Agent 空间引用存在等。

## 2. 单位约定

| 类型 | 写法 | 说明 |
|---|---|---|
| 时长 | `500ms` `30s` `15m` `6h` `1d` | 必须有单位；内部存毫秒 |
| 大小 | `512b` `10kb` `2MB` `1GB` | 不区分大小写；内部存字节 |

## 3. 关键配置组

### 知识空间（`space`）

一个站点只服务一个知识空间：配置里写一个 `space` 块，没有空间列表、没有空间切换。

```yaml
space:
  name: "Knowledge Hub 使用指南"
  description: "从检索与收藏到内容维护"
  root: "./knowledge"     # 内容根目录，可指向任意已存在的 Markdown 目录
  default_document: "README.md"
  exclude:
    dirs: [".git", ".venv", "tools", "attachments"]
    files: [".DS_Store"]
  include_extensions: [".md", ".markdown"]
  hidden_files: "skip"            # 跳过 . 开头的文件/目录
  frontmatter: { enabled: true, strict: false }
  search: { enabled: true }       # 是否进索引
  agent: { allowed: true }        # 是否允许 Agent 检索
  git: { ... }                    # 见下
```

旧的 `spaces:` 多空间写法会直接报错并提示迁移：把 `spaces[0]` 的内容整块移到 `space:`。

- 目录名里的 `01-` 前缀只影响排序；`ui.strip_order_prefix: true`（默认）时侧边栏显示去掉前缀的名字，**路径不变**。
- 文档标题优先级：front matter `title` → 正文第一个 `# 标题` → 文件名。
- Git 空间首次同步成功后，内容根切换为 `data/sync/main/current`（原子符号链接）；同步前回退到 `root`。

### Git（`space.git` + 全局 `git`）

```yaml
git:
  enabled: true
  network_retries: 2
  retry_backoff: "30s"
  concurrency: 2
  update_index_after_fetch: true
  keep_exports: 2
  allowed_remote_schemes: ["https", "ssh", "git", "file"]

space:
  git:
    enabled: true
    remote: "https://github.com/you/knowledge.git"   # 也可 git@host:path
    branch: "main"
    auth:
      type: "token"            # none | token | ssh
      token_env: "KNOWLEDGE_GIT_TOKEN"
      username: "x-access-token"   # GitHub 私有库常用；GitLab 用 oauth2
    fetch:
      enabled: true
      interval: "24h"
      jitter: "5m"
```

- 只会 `clone --bare` / `fetch` / `archive`，**从不** checkout、merge、reset、push。
- 导出的是该分支最新提交的完整树；`.git`、符号链接会在导出后被清理。
- Token 仅从 `token_env` 指向的环境变量读取，通过 `GIT_ASKPASS` 交给 git，不出现在命令行与 URL 中。

### 搜索（`search`）

```yaml
search:
  enabled: true
  result_limit: 30
  snippet_length: 180
  highlight: true
  weights: { title: 5, headings: 3, body: 1, tags: 4, category: 2 }
  chinese: { mode: "bigram", stopwords: [] }
  prefix: { enabled: true, min_length: 2 }      # 英文/数字前缀匹配
  fuzzy: { enabled: false, max_distance: 1, min_length: 4 }
  cache: { enabled: true, ttl: "5m", max_entries: 200 }
  index:
    incremental: true
    rebuild_on_start: false
    watch: true
    debounce: "2s"
    snapshot: true
```

中文索引使用 bigram（二字组合）。**SQLite FTS5 的 `trigram` 分词器无法匹配 2 字中文查询，`unicode61` 又不切分中文**，因此索引自研（见 `docs/ARCHITECTURE.md` D1）。

### Agent（`agent`）

```yaml
agent:
  enabled: false                 # 先确认 pi 可用再打开
  provider: "pi"                 # pi / hermes / none
  default_timeout: "120s"
  max_concurrency: 2
  queue_size: 4
  pi:
    executable: "pi"
    model: ""                    # 例如 "ali/deepseek-v4.1-flash-1017"
    provider_name: ""            # 例如 "ali"
    api_key_env: ""              # 例如 "AGENT_API_KEY"
    tools: []                    # 必须为空，禁止通用工具
    sandbox: { enabled: false }  # true 时用 bwrap 进一步隔离
  hermes:
    python: "/opt/hermes/.venv/bin/python"
    model: "your-model"
    base_url: "http://127.0.0.1:8000/v1"
    api_key_env: "HERMES_MODEL_KEY"
  knowledge:
    max_rounds: 5
    max_documents: 30
    max_context_chars: 24000
  prompt:
    system_file: "./config/prompts/knowledge-assistant.md"
```

- `agent.knowledge.max_rounds` 允许 1 至 10 轮，每轮最多执行 3 个工具，本地预检索不占轮次，资料足够时直接回答。各轮共享 `default_timeout`。多轮推理会增加模型调用量。正文片段合计受 `max_context_chars` 限制。
- Pi 强制使用 `--no-builtin-tools`，仅加载受控检索扩展，`tools`、`args` 和 `extra_args` 必须留空，`no_session` 和 `no_context_files` 必须开启。模型和密钥使用专用配置项。
- 切换 Hermes 时设 `agent.provider: hermes`，使用能导入 `run_agent.AIAgent` 的 Python 虚拟环境，并填写模型名和推理服务地址。无需认证的本地服务可以留空 `api_key_env`。后端使用独立临时 HOME，不加载个人 Hermes 档案。启动探测会检查原生工具为空，不会发起付费推理。容器需自行提供对应的 Python 环境。
- `agent.pi.working_directory` 是两个提供方共用的临时目录基址。详细流程与权限见 [检索工具](AGENT.md)。

### 日志与备份

```yaml
logging:
  level: "info"
  file: true
  dir: ""                    # 空 = data/logs
  max_size: "20MB"
  backup_count: 5
  redact_secrets: true

backup:
  enabled: false
  interval: "24h"
  keep: 7
  include_index: false       # 预留：索引可重建，默认不备份
```

备份为 `data/backups/knowledge-hub-<时间>.tar.gz`（知识内容 + `config/`），保留 `keep` 份；也可 `node backend/dist/cli.js backup:now` 手动触发。**浏览器收藏不在备份范围**。

## 4. 环境变量

| 变量 | 作用 |
|---|---|
| `KH_CONFIG` | 配置文件路径 |
| `KH_ROOT` | 相对路径解析根（默认进程工作目录） |
| `KH_HOST` / `KH_PORT` | 监听地址/端口 |
| `KH_BASE_URL` / `KH_BASE_PATH` / `KH_LANGUAGE` / `KH_TIMEZONE` / `KH_ENVIRONMENT` | 站点 |
| `KH_LOG_LEVEL` | 日志级别 |
| `KH_DATA_DIR` / `KH_KNOWLEDGE_DIR` | 目录 |
| `KH_CORS_ORIGINS` | 逗号分隔白名单 |
| `KH_AGENT_ENABLED` / `KH_AGENT_PROVIDER` / `KH_AGENT_EXECUTABLE` / `KH_AGENT_MODEL` | Agent |
| `KH_SCHEDULER_ENABLED` / `KH_GIT_ENABLED` | 调度器 / Git |
| `<任意名>_GIT_TOKEN` | 由 `space.git.auth.token_env` 指定 |
| `AGENT_API_KEY` | 由所选提供方的 `api_key_env` 指定 |

敏感值只入环境变量，绝不写进配置文件；`/api/v1/*` 不会返回任何敏感值。

## 5. 热加载 / 重启 / 重建索引

后端监听配置文件变化，也接受 `kill -HUP <pid>`。

| 配置组 | 生效方式 |
|---|---|
| `app.*`（标题、欢迎语、页脚、状态展示） | 热加载 |
| `ui.*`（宽度、字号、TOC、显示开关） | 热加载（刷新页面） |
| `security.headers.*` | 热加载 |
| `api.rate_limit.*`、`logging.level` | 热加载 |
| `search.weights/snippet_length/highlight/result_limit` | 热加载（影响新查询） |
| `search.index.*`、`search.exclude.*` | 需重启并重建索引 |
| `markdown.*`（HTML 策略、TOC、锚点、数学、Mermaid） | 需重启并重建索引 |
| `space`（根目录、排除规则、default_document） | 需重启（重建索引） |
| `server.*`（监听地址/端口/前缀/请求限制） | 需重启 |
| `storage.*` | 需重启 |
| `agent.*`（可执行文件、模型、提示词路径） | 需重启 |
| `git.*`、`scheduler.*` | 需重启 |

启动日志会打印 `configuration changed in sections that require a restart`，列出必须重启的组。

## 6. 已实现 vs 预留

配置文件保留了完整的扩展位。下面这些字段**当前不影响行为**，请勿依赖：

| 字段 | 现状 |
|---|---|
| `runtime.startup_checks.git` | 预留（Git 状态检查在状态接口中体现） |
| `runtime.health_check_interval`、`update_check` | 预留 |
| `markdown.frontmatter.render` | 预留（front matter 只用于元数据） |
| `markdown.highlight.line_numbers` | 预留（代码块行号未实现） |
| `performance.lazy_load_documents` | 预留（文档本就按需读取） |
| `api.pagination_size` | 预留（搜索用 `limit`/`offset`） |
| `backup.include_index` | 预留（索引可重建） |
| `ui.mobile_nav` | 预留（移动端统一为顶部栏 + 抽屉） |
| `agent.features.*` | 仅作为能力开关暴露给前端 |

其余字段均已接入实现（配置参考里有默认值与说明）。
