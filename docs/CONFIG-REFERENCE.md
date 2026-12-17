# 配置参考（自动生成）

> 由 `node dist/cli.js gen:docs` 根据 `backend/src/config/schema.ts` 生成。
> 带注释的完整模板见 `config/config.example.yaml`，部署与热加载说明见 `docs/CONFIG.md`。

| 配置项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `version` | integer | `1` |  |
| `app.name` | string | `Knowledge Hub` | 程序名（日志/内部标识） |
| `app.title` | string | `Knowledge Hub` | 站点主标题 |
| `app.subtitle` | string | `""` | 站点副标题 |
| `app.description` | string | `""` |  |
| `app.language` | string | `zh-CN` |  |
| `app.timezone` | string | `Asia/Shanghai` |  |
| `app.base_url` | string | `http://localhost:8080` | 对外访问地址，用于绝对链接 |
| `app.base_path` | string | `/` | 反向代理子路径，例如 `/kb/`（修改需重启） |
| `app.environment` | `production` | `development` | `production` | `production` / `development` |
| `app.version_display` | boolean | `true` |  |
| `app.welcome` | string | `""` |  |
| `app.intro` | string | `""` |  |
| `app.theme.default` | `system` | `light` | `dark` | `system` | `system` / `light` / `dark` |
| `app.theme.allow_switch` | boolean | `true` |  |
| `app.branding.logo` | string | `""` |  |
| `app.branding.favicon` | string | `""` |  |
| `app.footer.enabled` | boolean | `true` |  |
| `app.footer.text` | string | `""` |  |
| `app.footer.copyright` | string | `""` |  |
| `app.status.show` | boolean | `true` | 是否允许前端展示只读运行状态 |
| `app.status.show_version` | boolean | `true` |  |
| `app.status.show_agent` | boolean | `true` |  |
| `app.status.show_git_sync` | boolean | `true` |  |
| `app.home.show_spaces` | boolean | `true` |  |
| `app.home.show_recent` | boolean | `true` |  |
| `app.home.recent_limit` | integer | `8` |  |
| `app.home.show_statistics` | boolean | `true` |  |
| `app.home.show_welcome` | boolean | `true` |  |
| `server.host` | string | `127.0.0.1` | 监听地址（Docker 内通常 `0.0.0.0`） |
| `server.port` | integer | `8080` | 监听端口 |
| `server.api_prefix` | string | `/api/v1` | API 前缀，默认 `/api/v1` |
| `server.request_timeout` | string | `30s` |  |
| `server.max_request_size` | string | `2MB` |  |
| `server.trust_proxy` | boolean | `false` | 在反向代理后面时设为 true 以获取真实 IP |
| `server.compression` | boolean | `true` |  |
| `server.static_cache` | string | `1h` |  |
| `server.graceful_shutdown_timeout` | string | `10s` |  |
| `storage.data_dir` | string | `./data` | 运行时数据根目录（索引/日志/缓存/Git 镜像） |
| `storage.index_dir` | string | `""` |  |
| `storage.cache_dir` | string | `""` |  |
| `storage.log_dir` | string | `""` |  |
| `storage.temp_dir` | string | `""` |  |
| `storage.backup_dir` | string | `""` |  |
| `storage.knowledge_dir` | string | `./knowledge` | 非 Git 空间内容根的默认父目录 |
| `runtime.graceful_shutdown` | string | `10s` |  |
| `runtime.health_check_interval` | string | `30s` |  |
| `runtime.startup_checks.config` | boolean | `true` |  |
| `runtime.startup_checks.index` | boolean | `true` |  |
| `runtime.startup_checks.git` | boolean | `false` |  |
| `runtime.update_check` | boolean | `false` |  |
| `spaces[].id` | string |  |  |
| `spaces[].name` | string |  |  |
| `spaces[].description` | string | `""` |  |
| `spaces[].icon` | string | `""` |  |
| `spaces[].root` | string | `""` | 内容根目录（Git 空间在首次同步后指向导出目录） |
| `spaces[].enabled` | boolean | `true` |  |
| `spaces[].order` | integer | `0` |  |
| `spaces[].default_document` | string | `""` |  |
| `spaces[].default_category` | string | `""` |  |
| `spaces[].exclude.dirs` | string[] | `[".git",".venv","venv","node_modules","__pycache__",".obsidian",".trash",".idea",".vscode"]` | 扫描时跳过的目录名或相对路径 |
| `spaces[].exclude.files` | string[] | `[".DS_Store","Thumbs.db"]` |  |
| `spaces[].include_extensions` | string[] | `[".md",".markdown"]` |  |
| `spaces[].hidden_files` | `skip` | `include` | `skip` | `skip`（默认）跳过以 `.` / `_` 开头的文件 |
| `spaces[].frontmatter.enabled` | boolean | `true` |  |
| `spaces[].frontmatter.strict` | boolean | `false` | true 时 front matter 解析失败会阻止该文档进入索引 |
| `spaces[].sort` | `alpha` | `mtime` | `frontmatter` | `alpha` |  |
| `spaces[].max_document_size` | string | `1MB` |  |
| `spaces[].attachments.dir` | string | `""` |  |
| `spaces[].attachments.images_dir` | string | `""` |  |
| `spaces[].attachments.url_prefix` | string | `""` |  |
| `spaces[].search.enabled` | boolean | `true` |  |
| `spaces[].agent.allowed` | boolean | `true` |  |
| `spaces[].git.enabled` | boolean | `false` |  |
| `spaces[].git.remote` | string | `""` |  |
| `spaces[].git.branch` | string | `main` |  |
| `spaces[].git.local_dir` | string | `""` |  |
| `spaces[].git.auth.type` | `none` | `token` | `ssh` | `none` |  |
| `spaces[].git.auth.token_env` | string | `""` | 存 Token 的环境变量名（不要写 Token 本身） |
| `spaces[].git.auth.username` | string | `""` |  |
| `spaces[].git.auth.ssh_key_path` | string | `""` |  |
| `spaces[].git.auth.known_hosts_path` | string | `""` |  |
| `spaces[].git.fetch.enabled` | boolean | `true` |  |
| `spaces[].git.fetch.interval` | string | `24h` | 自动 Fetch 周期，支持 `1h` / `6h` / `24h` |
| `spaces[].git.fetch.jitter` | string | `5m` |  |
| `spaces[].git.allow_submodules` | boolean | `false` |  |
| `spaces[].git.lfs` | boolean | `false` |  |
| `markdown.gfm` | boolean | `true` |  |
| `markdown.math.enabled` | boolean | `true` |  |
| `markdown.mermaid.enabled` | boolean | `true` |  |
| `markdown.highlight.enabled` | boolean | `true` |  |
| `markdown.highlight.theme` | string | `github-dark-dimmed` |  |
| `markdown.highlight.line_numbers` | boolean | `false` |  |
| `markdown.allow_html` | boolean | `false` | 默认 false：原始 HTML 被转义（安全默认值） |
| `markdown.sanitize_html` | boolean | `true` | allow_html=true 时仍走白名单过滤 |
| `markdown.linkify` | boolean | `true` |  |
| `markdown.breaks` | boolean | `false` |  |
| `markdown.typographer` | boolean | `false` |  |
| `markdown.toc.enabled` | boolean | `true` |  |
| `markdown.toc.min_depth` | integer | `2` |  |
| `markdown.toc.max_depth` | integer | `4` | 右侧 TOC 的最大标题层级 |
| `markdown.anchors.style` | `github` | `hash` | `github` |  |
| `markdown.anchors.prefix` | string | `""` |  |
| `markdown.anchors.duplicate_suffix` | boolean | `true` |  |
| `markdown.links.external_new_tab` | boolean | `true` |  |
| `markdown.links.external_rel` | string | `noopener noreferrer nofollow` |  |
| `markdown.links.resolve_relative` | boolean | `true` |  |
| `markdown.images.resolve_relative` | boolean | `true` |  |
| `markdown.images.allowed_protocols` | string[] | `["http","https"]` |  |
| `markdown.frontmatter.enabled` | boolean | `true` |  |
| `markdown.frontmatter.render` | boolean | `false` |  |
| `markdown.max_document_size` | string | `1MB` |  |
| `search.enabled` | boolean | `true` | 关闭后不建索引，`/search` 返回 404 |
| `search.default_mode` | `fulltext` | `agent` | `fulltext` |  |
| `search.result_limit` | integer | `30` |  |
| `search.snippet_length` | integer | `180` |  |
| `search.context_length` | integer | `40` |  |
| `search.highlight` | boolean | `true` |  |
| `search.min_query_length` | integer | `1` |  |
| `search.weights.title` | number | `5` | 标题权重（相对值） |
| `search.weights.headings` | number | `3` |  |
| `search.weights.body` | number | `1` |  |
| `search.weights.tags` | number | `4` |  |
| `search.weights.category` | number | `2` |  |
| `search.bm25.k1` | number | `1.2` |  |
| `search.bm25.b` | number | `0.75` |  |
| `search.chinese.mode` | `bigram` | `unigram` | `bigram` | `bigram`（默认，支持 2 字中文查询）或 `unigram` |
| `search.chinese.stopwords` | string[] | `[]` |  |
| `search.fuzzy.enabled` | boolean | `false` |  |
| `search.fuzzy.max_distance` | integer | `1` |  |
| `search.fuzzy.min_length` | integer | `4` |  |
| `search.prefix.enabled` | boolean | `true` |  |
| `search.prefix.min_length` | integer | `2` |  |
| `search.cache.enabled` | boolean | `true` |  |
| `search.cache.ttl` | string | `5m` |  |
| `search.cache.max_entries` | integer | `200` |  |
| `search.index.incremental` | boolean | `true` |  |
| `search.index.rebuild_on_start` | boolean | `false` | true = 忽略快照强制重建 |
| `search.index.watch` | boolean | `true` | 监听文件变化做增量索引 |
| `search.index.debounce` | string | `2s` |  |
| `search.index.snapshot` | boolean | `true` |  |
| `search.exclude.dirs` | string[] | `[]` |  |
| `search.exclude.files` | string[] | `[]` |  |
| `search.sort` | `relevance` | `updated` | `title` | `relevance` |  |
| `agent.enabled` | boolean | `false` | 关闭时前端不显示智能检索，普通搜索不受影响 |
| `agent.provider` | `pi` | `none` | `pi` | 当前支持 `pi` |
| `agent.default_timeout` | string | `120s` |  |
| `agent.max_output_length` | integer | `12000` |  |
| `agent.max_concurrency` | integer | `2` |  |
| `agent.queue_size` | integer | `4` |  |
| `agent.rate_limit.window` | string | `1m` |  |
| `agent.rate_limit.max` | integer | `6` |  |
| `agent.cache.enabled` | boolean | `true` |  |
| `agent.cache.ttl` | string | `10m` |  |
| `agent.cache.max_entries` | integer | `50` |  |
| `agent.retry.max` | integer | `1` |  |
| `agent.retry.backoff` | string | `2s` |  |
| `agent.pi.executable` | string | `pi` | pi 可执行文件路径 |
| `agent.pi.working_directory` | string | `""` |  |
| `agent.pi.args` | string[] | `[]` |  |
| `agent.pi.env` | map<string> | `{}` |  |
| `agent.pi.model` | string | `""` |  |
| `agent.pi.provider_name` | string | `""` |  |
| `agent.pi.api_key_env` | string | `""` | 模型 API Key 的环境变量名 |
| `agent.pi.tools` | string[] | `[]` | 留空 = 不给工具（仅使用检索到的片段）；填写后限制为白名单工具并隔离工作目录 |
| `agent.pi.timeout` | string | `120s` |  |
| `agent.pi.max_output_length` | integer | `12000` |  |
| `agent.pi.no_session` | boolean | `true` |  |
| `agent.pi.no_context_files` | boolean | `true` |  |
| `agent.pi.extra_args` | string[] | `[]` |  |
| `agent.pi.sandbox.enabled` | boolean | `false` |  |
| `agent.pi.sandbox.command` | string | `bwrap` |  |
| `agent.pi.sandbox.args` | string[] | `[]` |  |
| `agent.knowledge.allowed_spaces` | string[] | `[]` | 留空 = 使用各空间 `agent.allowed` |
| `agent.knowledge.cross_space` | boolean | `false` |  |
| `agent.knowledge.include_images` | boolean | `false` |  |
| `agent.knowledge.max_documents` | integer | `30` |  |
| `agent.knowledge.max_context_chars` | integer | `24000` |  |
| `agent.knowledge.max_file_bytes` | string | `512KB` |  |
| `agent.prompt.system_file` | string | `./config/prompts/knowledge-assistant.md` | 系统提示词文件路径（可自定义） |
| `agent.prompt.extra_instructions` | string | `""` |  |
| `agent.features.smart_search` | boolean | `true` |  |
| `agent.features.qa` | boolean | `true` |  |
| `agent.features.cross_document` | boolean | `true` |  |
| `git.enabled` | boolean | `true` | 全局 Git 开关（关闭后所有空间都不同步） |
| `git.executable` | string | `git` |  |
| `git.fetch_timeout` | string | `5m` |  |
| `git.network_retries` | integer | `2` |  |
| `git.retry_backoff` | string | `30s` |  |
| `git.concurrency` | integer | `2` |  |
| `git.allowed_remote_schemes` | string[] | `["https","ssh","git","file"]` |  |
| `git.update_index_after_fetch` | boolean | `true` | Fetch 后自动更新索引 |
| `git.keep_exports` | integer | `2` |  |
| `git.log_path` | string | `""` |  |
| `scheduler.enabled` | boolean | `true` | 服务器端定时任务总开关 |
| `scheduler.timezone` | string | `Asia/Shanghai` |  |
| `scheduler.max_concurrency` | integer | `2` |  |
| `scheduler.first_run_delay` | string | `30s` |  |
| `scheduler.job_timeout` | string | `10m` |  |
| `scheduler.retry.max` | integer | `2` |  |
| `scheduler.retry.backoff` | string | `1m` |  |
| `scheduler.history_size` | integer | `50` |  |
| `scheduler.git_fetch.enabled` | boolean | `true` |  |
| `scheduler.index_check.enabled` | boolean | `true` |  |
| `scheduler.index_check.interval` | string | `1h` | 定期校验索引与文件差异 |
| `api.cors_origins` | string[] | `[]` | 留空 = 仅同源访问 |
| `api.rate_limit.enabled` | boolean | `true` |  |
| `api.rate_limit.window` | string | `1m` |  |
| `api.rate_limit.max` | integer | `120` |  |
| `api.rate_limit.agent_max` | integer | `10` | Agent 接口独立限流 |
| `api.health_enabled` | boolean | `true` |  |
| `api.status_enabled` | boolean | `true` |  |
| `api.tags_enabled` | boolean | `true` |  |
| `api.max_results` | integer | `30` |  |
| `api.access_log` | boolean | `true` |  |
| `security.headers.csp` | string | `default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` | Content-Security-Policy（修改后建议重启） |
| `security.headers.hsts` | boolean | `false` |  |
| `security.headers.frame_options` | string | `DENY` |  |
| `security.headers.referrer_policy` | string | `strict-origin-when-cross-origin` |  |
| `security.headers.nosniff` | boolean | `true` |  |
| `security.headers.permissions_policy` | string | `camera=(), microphone=(), geolocation=()` |  |
| `security.paths.restrict_to_knowledge_roots` | boolean | `true` |  |
| `security.paths.reject_symlinks_outside_root` | boolean | `true` |  |
| `security.paths.follow_symlinks` | boolean | `false` | 默认 false：不提供符号链接文件 |
| `security.paths.allowed_attachment_extensions` | string[] | `[".png",".jpg",".jpeg",".gif",".webp",".avif",".svg",".bmp",".pdf",".txt",".zip",".json",".csv",".xlsx",".docx",".pptx",".mp4",".webm",".mp3",".wav",".woff",".woff2"]` |  |
| `security.redact_patterns` | string[] | `["token","authorization","api[_-]?key","secret","password","passwd","credential"]` | 日志脱敏正则（不区分大小写） |
| `security.allow_svg` | boolean | `true` |  |
| `security.max_url_length` | integer | `2048` |  |
| `logging.level` | `debug` | `info` | `warn` | `error` | `info` | `debug` / `info` / `warn` / `error`（可热加载） |
| `logging.console` | boolean | `true` |  |
| `logging.file` | boolean | `true` |  |
| `logging.dir` | string | `""` |  |
| `logging.file_name` | string | `knowledge-hub.log` |  |
| `logging.max_size` | string | `20MB` |  |
| `logging.backup_count` | integer | `5` |  |
| `logging.format` | `text` | `json` | `text` |  |
| `logging.redact_secrets` | boolean | `true` |  |
| `logging.access_log` | boolean | `true` |  |
| `logging.search_log` | boolean | `false` |  |
| `logging.agent_log` | boolean | `true` |  |
| `logging.git_log` | boolean | `true` |  |
| `cache.enabled` | boolean | `true` |  |
| `cache.documents.enabled` | boolean | `true` |  |
| `cache.documents.ttl` | string | `10m` |  |
| `cache.documents.max_entries` | integer | `500` |  |
| `cache.tree.enabled` | boolean | `true` |  |
| `cache.tree.ttl` | string | `30s` |  |
| `cache.agent.enabled` | boolean | `true` |  |
| `performance.max_concurrent_requests` | integer | `64` |  |
| `performance.index_build_concurrency` | integer | `4` |  |
| `performance.pagination_size` | integer | `20` |  |
| `performance.static_cache_seconds` | integer | `86400` |  |
| `performance.max_document_read_size` | string | `5MB` |  |
| `performance.lazy_load_documents` | boolean | `true` |  |
| `backup.enabled` | boolean | `false` |  |
| `backup.interval` | string | `24h` |  |
| `backup.keep` | integer | `7` |  |
| `backup.include_index` | boolean | `false` |  |
| `ui.show_search` | boolean | `true` | 是否显示全局搜索入口 |
| `ui.show_favorites` | boolean | `true` | 是否显示收藏入口 |
| `ui.show_toc` | boolean | `true` |  |
| `ui.toc_depth` | integer | `3` |  |
| `ui.show_breadcrumbs` | boolean | `true` |  |
| `ui.show_prev_next` | boolean | `true` |  |
| `ui.show_related` | boolean | `true` |  |
| `ui.related_limit` | integer | `4` |  |
| `ui.show_updated_at` | boolean | `true` |  |
| `ui.show_source` | boolean | `true` |  |
| `ui.show_tags` | boolean | `true` |  |
| `ui.show_recent_documents` | boolean | `true` |  |
| `ui.show_statistics` | boolean | `true` |  |
| `ui.smooth_scroll` | boolean | `true` |  |
| `ui.animations` | boolean | `true` |  |
| `ui.nav_default_expanded` | boolean | `true` |  |
| `ui.strip_order_prefix` | boolean | `true` | 侧边栏隐藏 `01-` 这类排序前缀（路径不变） |
| `ui.mobile_nav` | `drawer` | `bottom` | `drawer` |  |
| `ui.content_width` | string | `820px` | 正文最大宽度 |
| `ui.font_family` | string | `system` |  |
| `ui.font_size` | string | `16px` |  |
| `ui.line_height` | number | `1.75` |  |
| `ui.code_font` | string | `mono` |  |
| `ui.code_theme` | string | `github-dark-dimmed` |  |
| `ui.code_wrap` | boolean | `false` |  |
| `ui.search_shortcut` | string | `mod+k` |  |

## 环境变量覆盖

| 变量 | 作用 |
|---|---|
| `KH_CONFIG` | 配置文件路径 |
| `KH_ROOT` | 相对路径解析根目录（默认进程工作目录） |
| `KH_HOST` / `KH_PORT` | 监听地址与端口 |
| `KH_BASE_URL` / `KH_BASE_PATH` / `KH_LANGUAGE` / `KH_TIMEZONE` / `KH_ENVIRONMENT` | 站点 |
| `KH_LOG_LEVEL` | 日志级别 |
| `KH_DATA_DIR` / `KH_KNOWLEDGE_DIR` | 目录 |
| `KH_CORS_ORIGINS` | 逗号分隔的允许来源 |
| `KH_AGENT_ENABLED` / `KH_AGENT_PROVIDER` / `KH_AGENT_EXECUTABLE` / `KH_AGENT_MODEL` | Agent |
| `KH_SCHEDULER_ENABLED` / `KH_GIT_ENABLED` | 调度器与 Git |
| `*_GIT_TOKEN` 等 | 由 `spaces[].git.auth.token_env` 指定的敏感值 |
| `AGENT_API_KEY` 等 | 由 `agent.pi.api_key_env` 指定的敏感值 |

