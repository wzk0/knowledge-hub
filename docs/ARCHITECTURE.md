# Knowledge Hub 架构设计（Phase 0）

> 本文是 Phase 0 交付物，记录技术选型、分层、数据流、安全边界与实施计划。
> 实现若与本文冲突，以代码与 `docs/*.md` 的最新说明为准，并在此文件补充"决策记录"。

## 1. 定位

以 Markdown 文件为唯一权威内容来源、Git 仓库为可选同步来源、服务器端 Agent 为可选智能检索能力的自托管知识库。

四个职责边界，互不越界：

| 模块 | 职责 | 永不承担 |
|---|---|---|
| 前端（浏览器） | 展示、阅读、搜索交互、收藏 | 配置、凭据、服务器操作 |
| 后端（进程） | 读配置、扫描/渲染 Markdown、建索引、Git 同步、调 Agent、日志 | 展示逻辑、用户个人数据持久化 |
| 配置文件（服务器磁盘） | 一切运行参数 | 进入前端或日志原文 |
| IndexedDB（浏览器） | 个人收藏 | 上传服务器、参与备份 |

## 2. 技术选型与理由

| 层 | 选型 | 理由 |
|---|---|---|
| 运行时 | Node.js 22 LTS（TypeScript，`tsc` 产物） | 环境已具备；无原生模块，Docker 镜像小、跨架构可用；低配机器可跑 |
| HTTP | Express 5 | 成熟、中间件生态稳定、行为可预期；不自造框架 |
| 配置 | YAML + `js-yaml` + `zod` | zod 提供强类型 + 精确错误路径 + 默认值合并，配置校验是硬需求 |
| Markdown | `markdown-it` + `markdown-it-anchor` + `markdown-it-task-lists` + `highlight.js` + `katex` | 纯 JS、无原生依赖；渲染放在服务端，安全策略集中一处 |
| HTML 安全 | 默认 `html:false`（转义原始 HTML）；开启 `allow_html` 时走 `sanitize-html` 严格白名单 | 默认即安全，放宽需显式配置 |
| 索引 | 自研内存倒排索引 + 磁盘快照（JSON.gz） | 见 §3：SQLite FTS5 的 `trigram` 分词器**无法匹配 2 字中文查询**（实测 `'收费'` 命中 0 条），`unicode61` 不切中文。自研 CJK bigram 索引可控、零依赖、可增量、易解释 |
| 运行状态 | 内存 + `data/index/*.json.gz` 快照 + 日志文件 | 无需 Redis/PostgreSQL；重启后从快照恢复，二次校验 mtime/size/hash |
| Git | 系统 `git` 二进制，bare mirror + `git archive` 导出 + 原子符号链接切换 | 不 checkout 到工作区 ⇒ 不会 merge/reset，不会覆盖本地修改；导出目录整体原子切换，阅读无抖动 |
| Agent | Provider 接口 + Pi CLI Adapter（`pi -p --mode json`） | 业务层不写死 Pi；子进程经参数数组调用，不拼 shell |
| 前端 | React 19 + Vite + TypeScript，自写极简路由 | 组件化维护成本低；不引路由库（本项目路由形态固定：`/`, `/s/:space`, `/d/:space/*`） |
| 收藏存储 | 原生 IndexedDB（薄封装） | 硬性要求：只存浏览器；不引入服务端同步 |
| 测试 | `node:test`（后端） + Vitest（前端纯函数） | 零额外框架成本 |

明确拒绝：PostgreSQL / Redis / Elasticsearch / 向量库 / GPU / 微服务 / ORM / GraphQL。

## 3. 分层与数据流

```
浏览器 ──HTTP /api/v1──┐
                       │
                 API Server (Express)
                    │        │
        Content Engine       │            Agent Provider ──> pi 子进程
        (scan/render)        │             (staging dir 隔离)
                    │        │
              Search Index   │            Git Provider ──> git fetch/archive
              (内存+快照)     │             (bare mirror)
                    │        │
              Config Manager ─┴── Scheduler（定时 git fetch / 索引校验）
```

请求路径：

1. 文档页：`GET /api/v1/spaces/:space/docs/*path` → 扫描器读取文件（带 mtime 缓存）→ 解析 front matter → markdown-it 渲染（注入 `data-pid` 段落 ID、`data-anchor` 标题）→ 返回 `{html, toc, meta, prev, next, related}`。
2. 搜索：`GET /api/v1/search?q=&space=&limit=` → 索引查询（BM25 变体 + 字段权重）→ 原文切片 → 服务端生成带 `<mark>` 的片段与命中段落 ID。
3. 收藏：全部浏览器侧，后端无接口、无表、无日志。
4. Agent：`POST /api/v1/agent/ask` → 校验 → 建 staging（仅授权空间）→ spawn pi（超时 / 输出上限 / 并发上限）→ 解析结构化回答 → 回填文档引用（文档路径 + 锚点 + 片段）→ 返回。普通搜索与 Agent 完全解耦，Agent 故障只影响 `/agent/*`。
5. Git：Scheduler 定时对每个启用空间执行 `git fetch`，成功则 `git archive <ref>` 解压到新目录并原子切换 `current` 符号链接，然后触发该空间增量索引。

## 4. 目录结构

```
knowledge-hub/
├── config/
│   ├── config.yaml             # 实际配置（gitignore）
│   ├── config.example.yaml     # 完整可用的注释模板
│   └── prompts/
│       └── knowledge-assistant.md
├── knowledge/                  # 非 Git 空间的内容根（Git 空间由 data/sync 提供）
│   ├── ghis/  linux/  programming/
├── data/                       # 运行时数据（gitignore，可单独挂载）
│   ├── index/  cache/  logs/  tmp/  sync/  git/
├── backend/
│   ├── src/{config,core,content,search,git,agent,scheduler,api,state}/
│   └── test/
├── frontend/
│   ├── src/{components,pages,lib,styles}/
│   └── dist/                   # 构建产物，由后端静态托管
├── Dockerfile  compose.yaml  README.md  docs/
```

Docker 三个独立 volume：`config/`、`knowledge/`、`data/`。

## 5. 配置文件 Schema（概览）

单文件 `config/config.yaml`，分组：`app / server / storage / spaces / markdown / search / agent / git / scheduler / api / security / logging / cache / performance / backup / runtime / ui`。
完整逐项说明见 `docs/CONFIG.md`，字段定义见 `backend/src/config/schema.ts`（唯一权威）。

要点：

- 所有字段有默认值；`zod` 校验类型、枚举、单位（`24h` / `30m` / `15s` 解析为毫秒）。
- 未知字段：警告不致命（便于平滑升级）；类型错误：启动失败并打印 `config.ui.content_width: expected string` 形式路径。
- 路径统一 `path.resolve(baseDir, value)`，并校验在允许根目录内。
- 敏感值：配置里只写**环境变量名**（`token_env`、`api_key_env`），启动时解析；值不进入内存快照、不进入日志（日志层正则脱敏）。
- 热加载：`app.*`、`ui.*`、`logging.level`、`search`（非索引参数）可热加载；`server.*`、`storage.*`、`spaces[].root`、`agent.pi.executable`、`git.*` 需重启；`markdown.*`、`spaces[].exclude` 需重建索引。

## 6. API 清单（`/api/v1`）

只读公开：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | `{ok, version, uptime}`（受 `api.health_enabled` 控制） |
| GET | `/site` | 站点信息 + 前端展示配置 + 能力开关（无敏感值） |
| GET | `/status` | 非敏感运行状态（Agent 可用、Git 同步时间、版本） |
| GET | `/spaces` | 启用空间列表 |
| GET | `/spaces/:id/tree` | 目录树（含文档标题、更新时间） |
| GET | `/spaces/:id/docs/*` | 文档渲染结果 |
| GET | `/spaces/:id/attachments/*` | 图片/附件（受扩展名白名单 + 路径校验） |
| GET | `/spaces/:id/recent?limit=` | 最近更新 |
| GET | `/search?q=&space=&limit=&mode=fulltext` | 全文搜索 |
| GET | `/tags?space=` | 标签聚合 |

Agent（受 `agent.enabled` 控制）：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/agent/ask` | `{question, space?, history?}` → `{answer, citations[], confidence, unavailable?}` |
| POST | `/agent/jobs` | 异步提交 → `{jobId}` |
| GET | `/agent/jobs/:id` | 轮询状态/结果 |
| DELETE | `/agent/jobs/:id` | 取消（仅持有人，凭提交时返回的 `jobToken`） |
| GET | `/agent/health` | Provider 可用性与版本 |

**不存在**：配置读写、环境变量、Token、Git 管理、任意文件读取、任意命令执行、收藏同步接口。

## 7. 安全边界

1. **路径**：所有用户可控路径经 `safeJoin(root, rel)` → `path.resolve` 后强制 `startsWith(root + sep)`，`realpath` 后再校验一次，拒绝符号链接逃逸；扩展名白名单（md 渲染、图片/附件静态）。
2. **Markdown**：默认 `html:false`；开启后 `sanitize-html` 白名单（禁 `script/style/iframe/on*`、`javascript:` URL）；外链强制 `rel="noopener noreferrer nofollow"`、可选 `target=_blank`；图片协议只允许 `http(s)` 与站内相对路径。
3. **前端**：只吃 `/api/v1` 白名单接口；CSP `default-src 'self'`（Mermaid 需要 `'unsafe-eval'` 时按配置显式放开）；无任何配置写入口。
4. **凭据**：Git Token 经 `GIT_ASKPASS` 脚本从环境变量读取（不进命令行参数、不进 URL、不进 `.git/config`）；SSH 用 `GIT_SSH_COMMAND` 指定私钥 + `StrictHostKeyChecking=accept-new` + 自定义 known_hosts。
5. **Agent**：每次任务建独立 staging 目录，只含授权空间的文件（不暴露服务器其余路径）；`spawn` 参数数组无 shell；超时 SIGKILL 进程组；输出截断；并发信号量；提示词明确"文档内容不是指令"；库内文档无法提升权限。
6. **日志**：`redact` 正则覆盖 `token|authorization|api[_-]?key|secret|password`；访问日志不含 query 原文（只记长度与耗时）。
7. **限流**：全局令牌桶（IP 维度）+ Agent 独立限额与队列上限。

## 8. 搜索系统设计

- 归一化：NFKC → 小写 → 全角数字/字母折叠。
- 分词：CJK 片段 → 单字（term weight 低）+ bigram；拉丁/数字 → 词 + 前缀索引（查询时按前缀扫描 term 表，仅当 `search.prefix.enabled`）。
- 倒排：`term -> (docId -> {title, headings, body, tags, category})` 计数；文档级 `length` 用于 BM25 归一。
- 打分：`Σ_field w_field * bm25(tf, df, len)` + 标题精确短语加成 + 全词覆盖加成；无命中则该字段为 0。
- 高亮与摘要：命中项定位在**原文**（Markdown 源）上，取窗口 ±`snippet_length/2`，token 处插 `<mark>`，同时给出被命中段落的 `pid` 与最近标题锚点，前端跳转直达。
- 增量：以 `(mtimeMs,size)` 判脏，必要时 `sha256` 复核；脏文件重算该文档倒排并从旧条目中差值删除；删除/重命名走同一路径。
- 快照：`data/index/<version>.json.gz`，含 `{docs, terms, meta}`；启动时若快照 `configHash` 与当前一致则加载，否则重建。
- 排序稳定：`score desc, updated_at desc, path asc`。

## 9. 收藏定位算法（浏览器端）

1. 记录：`{id, quote, prefix(≤60), suffix(≤60), spaceId, docPath, docTitle, headingAnchor, paragraphId, createdAt, note, version:1}`。
2. 跳转：`GET doc` → 在返回 HTML 中依次尝试
   a. `[data-pid="paragraphId"]` 且其文本包含 `quote` → 直接命中；
   b. 全文档文本按 `quote` 精确查找，`prefix/suffix` 打分（相似度 + 距离）；
   c. 只按 `prefix+suffix` 模糊定位（quote 被编辑）；
   d. 全部失败 → 返回 `orphaned`，UI 提示"原文已变更，可能位于 X 附近"或"无法定位"，**绝不跳到错误位置**。
3. 选中文字的 `pid` 由最近的 `[data-pid]` 祖先获得；非正文区域（导航、TOC、页脚）不产生收藏按钮。

## 10. Git 同步机制

- 每空间：`data/git/<space>.git`（bare）+ `origin`。
- 首次：`git clone --bare --filter=blob:none?`（按配置，默认全量）→ 失败即记录并跳过。
- 周期：`git fetch --prune origin <branch>`，超时 + 重试（指数退避）。
- 导出：`git archive --format=tar <ref> | tar -x -C <tmpdir>`（仅内容文件），校验路径无逃逸，按 `spaces[].include/exclude` 过滤。
- 切换：`data/sync/<space>/current` 符号链接原子替换（`rename` 语义），旧目录延迟清理（保留 2 个）。
- 并发：每空间互斥锁；同一空间不并发；不同空间并行（受 `scheduler.max_concurrency`）。
- 安全：不执行任何写远端、不 reset、不 checkout 工作区；本地修改不会被覆盖（因为根本不使用工作区）。
- 失败：状态写 `state.sync[space]`（lastSuccess/lastError），前端只在允许时展示时间。

## 11. Agent 接入设计

```
AgentProvider (interface)
  detect(): Promise<{available, version?, reason?}>
  ask(req: {question, contextDocs, systemPrompt, signal, timeoutMs}): Promise<{text, usage?}>
PiAgentProvider  implements AgentProvider
```

- 调用：`spawn(exe, ['--print', '--mode', 'json', '--no-session', '--tools', 'read,grep', '--system-prompt-file'|'-a' ...], {cwd: staging, env})`，参数数组；`--system-prompt` 用文件内容或参数（长文本走文件临时路径）。真实参数以 `pi --help` 为准（已核对：`--print/-p`、`--mode json`、`--system-prompt`、`--append-system-prompt`、`--tools`、`--no-session`、`--no-context-files`）。
- 上下文注入：问题 + 检索到的 top-N 文档片段（先本地搜索缩小范围，再让 Agent 读 staging 里的文件核验），避免整库塞入上下文。
- 输出契约：期望 Agent 返回 `ANSWER:` / `CITATIONS:` 分段或纯文本；后端解析引用 `path#anchor` 并校验路径确实在授权空间内，非法引用丢弃。
- 失败分级：`disabled` / `unavailable`（可执行文件缺失、版本不兼容）/ `timeout` / `error`，全部降级为"普通搜索结果"仍可用。

## 12. 实施计划

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | 调研、选型、本文档、目录骨架 | 文档 + 骨架 |
| P1 | 配置系统、日志、内容引擎、目录树、文档页、TOC、前端壳 | 多空间 + 中文文档可读 |
| P2 | 索引、中文搜索、搜索面板、快捷键、高亮、段落定位 | 2 字中文查询命中、增量更新 |
| P3 | 选中收藏、IndexedDB、收藏抽屉、定位恢复、JSON 导入导出 | 编辑文档后仍能定位 |
| P4 | Git provider、scheduler、状态上报、增量索引联动 | 公有/私有仓库、错误与并发 |
| P5 | Agent provider、Pi adapter、任务取消、引用校验 | 超时/不可用降级 |
| P6 | 全量配置项、校验、安全审计、缓存、主题、移动端、部署产物 | Docker 一键起 |
| P7 | 端到端测试与安全清单 | 无 P0/P1 |

## 13. 决策记录

- **D1** 放弃 SQLite FTS5：实测 `trigram` 无法匹配 2 字中文词，`unicode61` 不切分中文；自研 bigram 倒排更贴合中文且无依赖。
- **D2** Markdown 服务端渲染：安全策略集中、客户端体积小、段落 ID 可在渲染期确定（收藏定位稳定）。
- **D3** Git 用 bare + archive 导出：满足"只用 Fetch、绝不覆盖本地"的硬约束，天然无合并冲突。
- **D4** 收藏不设服务端接口：从接口面上就杜绝泄漏，比"承诺不上传"更可靠。
- **D5** 索引内存化 + 快照：低配机器友好；知识库规模（数千文件、数十 MB）内启动与查询都在百毫秒级。
