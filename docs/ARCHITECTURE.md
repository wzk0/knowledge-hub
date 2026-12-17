# 架构与设计决策

> 一个站点 = 一个知识空间。Markdown 是唯一权威内容来源，索引/缓存/快照都是可重建的派生数据。

## 1. 四个职责边界

| 模块 | 职责 | 永不承担 |
|---|---|---|
| 前端（浏览器） | 展示、阅读、搜索、提问、收藏 | 配置、凭据、服务器操作 |
| 后端（进程） | 读配置、扫描/渲染 Markdown、建索引、Git 同步、调 Agent、日志 | 展示逻辑、用户个人数据 |
| 配置文件（服务器） | 一切运行参数 | 进入前端或日志原文 |
| IndexedDB（浏览器） | 个人收藏 | 上传服务器、参与备份 |

## 2. 技术选型

| 层 | 选型 | 理由 |
|---|---|---|
| 运行时 | Node.js 22 + TypeScript | 环境已具备；无原生模块；Docker 镜像小、低配可跑 |
| HTTP | Express 5 | 成熟、行为可预期、中间件稳定 |
| 配置 | YAML + js-yaml + zod | 强类型、精确错误路径、默认值合并 |
| Markdown | markdown-it + KaTeX + highlight.js + Mermaid（客户端懒加载） | 纯 JS、无原生依赖；渲染在服务端，便于统一安全策略与段落 ID |
| HTML 安全 | 默认转义；`allow_html` 时 sanitize-html 白名单 | 默认即安全，放宽需显式配置 |
| 索引 | 自研内存倒排 + gzip 快照 | SQLite FTS5 `trigram` 无法匹配 2 字中文（实测 `收费` 命中 0），`unicode61` 不切中文 |
| 运行状态 | 内存 + 快照 + 日志文件 | 无 Redis/PostgreSQL；重启增量校验 |
| Git | bare 镜像 + `git archive` 导出 + 原子符号链接 | 无工作区 ⇒ 不 merge/reset，不覆盖本地；阅读无抖动 |
| Agent | Provider 接口 + Pi CLI（`--print --mode json`） | 业务层不写死 Pi；参数数组、无 shell |
| 前端 | React 19 + Vite + 自写极简路由 | 路由形态固定；少依赖；Memos 风格视觉 |
| 测试 | `node:test` + CDP 浏览器冒烟 | 零额外框架；真实文件系统/HTTP/git |

明确拒绝：PostgreSQL / Redis / Elasticsearch / 向量库 / GPU / 微服务 / ORM。

## 3. 数据流

```
浏览器 ──只读 API──▶ API Server ─┬─ Content Engine（扫描/渲染/缓存）
                                 ├─ Search Index（bigram 倒排 + 快照）
                                 ├─ Git Provider（fetch/archive/符号链接）
                                 ├─ Agent Provider（pi 子进程）
                                 └─ Scheduler（定时 Fetch/索引校验/备份）
```

请求路径：

1. **文档**：`GET /api/v1/docs/*path` → 读取 + front matter + 渲染（注入 `data-pid`/`data-anchor`）→ `{html, toc, meta, prev, next, related}`。
2. **关键词搜索**：`GET /api/v1/search?q=` → 索引查询（字段加权 BM25）→ 原文切片 + `<mark>` + 命中段落 pid/anchor。
3. **提问**：`POST /api/v1/agent/ask` → 本地检索取片段 → 拼进提示词 → `pi` 子进程 → 解析回答 → 校验引用（路径必须真实存在）→ 返回；失败降级为普通搜索。
4. **收藏**：全部浏览器侧，无服务端接口。
5. **Git**：定时 `git fetch` → `git archive` 解压到新目录 → 原子切换 `current` 符号链接 → 增量索引。

## 4. 目录

```
config/          config.yaml（实际配置，gitignore）+ config.example.yaml + prompts/
knowledge/       默认内容根（可在配置里指向任意目录）
data/            index/ cache/ logs/ tmp/ sync/ git/ backups/（可重建）
backend/src/     config core content search git agent scheduler api state
backend/test/    node:test（80 项）
frontend/src/    components pages lib styles
scripts/e2e.mjs  CDP 浏览器端到端
```

## 5. 配置模型

- 单文件 `config/config.yaml`，一个 `space` 块（无空间列表）。
- 所有字段有默认值；zod 校验类型/枚举/单位/范围；未知字段告警；旧 `spaces:` 写法直接报错并提示迁移。
- 相对路径按进程工作目录（`KH_ROOT`）解析。
- 敏感值只写环境变量名（`token_env`、`api_key_env`）。
- 热加载：`app.*`、`ui.*`、`security.headers.*`、`api.rate_limit.*`、`logging.level`；其余需重启；Markdown/索引相关需重建索引。

## 6. API（单空间）

`/health` `/site` `/status` `/space` `/tree` `/docs/*` `/attachments/*` `/recent` `/tags` `/search` `/agent/{health,ask,jobs}`。
不存在配置、凭据、Git、任意文件、任意命令、收藏接口；`/raw/*` 已移除。详见 `docs/API.md`。

## 7. 安全边界

1. 路径：`normalize` + `resolve` + `realpath`，拒绝穿越/绝对路径/符号链接逃逸；附件扩展名白名单。
2. Markdown：默认转义原始 HTML；白名单清洗；外链 `rel`；图片协议白名单；`javascript:` 丢弃。
3. 前端：只吃白名单接口；CSP `default-src 'self'`；无配置写入口。
4. 凭据：Git Token 经 `GIT_ASKPASS` 从环境变量注入；SSH 私钥仅服务器；Agent 子进程环境剥离服务器凭据。
5. Agent：默认 `--no-tools`、仅接收授权空间片段、超时杀进程组、输出截断、引用校验、文档内容不视为指令。
6. 日志：敏感键脱敏、不记录 query string 与用户问题。

## 8. 搜索设计

- 分词：NFKC + 小写；CJK 片段 → bigram（单字 run 保留单字）；拉丁/数字 → 词 + 前缀匹配。
- 倒排：`term -> (docId -> 位打包字段计数)`；BM25 + 字段权重（title 5 / tags 4 / headings 3 / category 2 / body 1）。
- 查询：全词「与」；无全词结果时退回覆盖率排序并标记 `partial`；查询缓存按 TTL。
- 片段：在正文纯文本上定位，取窗口并插 `<mark>`，同时返回该段落 pid 与最近标题锚点。
- 增量：`(mtime,size)` 判脏；删除/重命名走同一路径；快照 gzip JSON，配置 hash 变化则重建。

## 9. 收藏定位

1. `[data-pid]` 命中且包含 quote；
2. 全文按 quote 查找；
3. quote 被编辑时用 prefix/suffix 上下文定位；
4. 都失败：滚到最近标题或停在文档开头并提示，**绝不跳到错误位置**。

导入导出：JSON v1，校验字段/版本，按指纹去重，失败不写入。

## 10. Git 同步

- `data/git/main.git` bare 镜像；`fetch origin <branch>` 超时+重试。
- `git archive <ref> | tar -x` 到 `data/sync/main/<ts>`，清理 `.git` 与符号链接。
- `current` 符号链接原子替换；保留 `keep_exports` 份。
- 失败记录状态，不影响阅读与搜索；不同步 Push。

## 11. Agent 接入

```
AgentProvider { detect(); ask() }  ← PiAgentProvider
```

- 调用：`pi --no-session --no-context-files --no-tools --no-extensions --no-mcp --no-skills --no-prompt-templates --system-prompt <file> --print --mode json <prompt>`（args 数组，无 shell）。
- 提示词：系统提示词来自 `config/prompts/`，用户消息包含「检索到的片段 + 问题」，要求区分事实/推断/缺失并给出 `[来源: path#anchor]`。
- 解析：NDJSON 中 `turn_end` 的 assistant text；异常 stopReason / 伪工具调用 → 失败降级。
- 引用：只保留真实存在且属于该空间的路径；前端把引用渲染为可点击 chip。
- 并发/队列/超时/取消/缓存；失败返回 `status` + 普通搜索结果。

## 12. 前端信息架构（按 Memos 源码实现）

界面尺寸与状态直接参照 Memos（`web/src/components/AppSidebar/*`、`MemoView/constants.ts`）：

- 侧栏 272px（可随窗口收缩），`px-3` 内边距；头部品牌行 52px，13px 行高。
- 导航行 / 目录行：**28px 高、6px 圆角、4px 间距、左右 8px 内边距、13px 字号**；行首固定 **20px 图标槽（16px 图标）**，行尾 3ch 数字栏右对齐。
- 状态：导航当前项 `background: --mu-hover`（浅暖灰）+ 深色文字；目录中打开的文用 Memos 的 checked 形态——前景色加深 + 侧栏边缘 2px 黑色竖条，不再整行填充；空闲项 `--mu-text-secondary`，hover `--mu-hover/65`。
- 目录图标：README/index 用首页图标、CHANGELOG 用历史图标、其余按文件/流程图/思维导图区分；文件夹始终文件夹图标；分区标题右侧是「全部展开/收起」图标。
- 目录：展开箭头在行首（VSCode 式），其后是图标；文件夹始终用文件夹/展开文件夹图标，子项按类型显示文件、Mermaid 流程图、思维导图图标；展开的子树带 1px 浅色缩进参考线。
- 分区：分区间距 16px，标题行 28px（12px 字、次级色、右侧「…」动作），行间 2px。
- 首页卡片对齐 Memos memo 卡片：`padding 12px 16px`、`margin-bottom 8px`、`8px` 圆角、`1px solid line/70`、**无阴影、无位移 hover**；卡片头部为头像 + 作者/分类 + 时间，正文标题 18/26 600。
- 顶部栏只保留全局动作（搜索在侧栏导航末端，桌面隐藏顶部搜索）：提问、收藏、主题在右上角。
- 提问面板常驻挂载、关闭只是隐藏：问题、回答与滚动位置都保留，重新打开继续看；加载中的请求不会因关闭而取消。
- 阅读页底部：上一篇/下一篇与相关文档使用同一套卡片（1px 半透明边、8px 圆角、12/14px 内边距、同样的 hover）。
- 移动端：顶部栏（菜单 + 品牌 + 动作）、抽屉目录、全宽内容；无底部导航。
- 配色取 Memos 官方主题变量：canvas `oklch(98.2% .004 95)`、surface `#fff`、well/hover/selected 暖灰；**全局不使用高饱和蓝**，链接用正文色 + 下划线。
- 文档切换：hover 预取 + 30 条渲染缓存；命中缓存立即渲染，未命中保留上一篇（半透明）+ 顶部细进度条，不闪骨架屏；切换完成后才回到顶部。
- Mermaid：自绘 viewer（缩放 15%–400%、拖拽平移、Ctrl/⌘+滚轮缩放、适应宽度、全屏），主题变量跟随明暗模式。
- TOC：点击时禁止链接获得焦点（避免右侧面板被聚焦滚走一次），正文单独平滑滚动。
- Agent 回答：步骤卡只放编号步骤，注意/说明/适用范围等条目自动移到「说明」，表格单独成块；正文引用改为上标编号（对应下方已校验出处）；知识库未记录默认折叠。
- Agent 回答：步骤/表格优先，结论其次，依据与缺失折叠；表格、列表、引用都按安全子集渲染（不执行 HTML）。

## 13. 决策记录

- **D1** 放弃 SQLite FTS5：`trigram` 无法匹配 2 字中文，`unicode61` 不切中文。
- **D2** Markdown 服务端渲染：安全策略集中、段落 ID 在渲染期确定。
- **D3** Git 用 bare + archive：满足“只 Fetch、绝不覆盖本地”，天然无合并冲突。
- **D4** 收藏无服务端接口：从接口面上杜绝泄漏。
- **D5** 索引内存化 + 快照：低配机器友好；57 篇/600KB 建索引约 0.5s。
- **D6** 一个站点一个知识空间：配置只有 `space`，URL 为 `/d/<path>`；多空间不是产品目标。
- **D7** 前端改为 Memos 风格中性配色：暖白背景、扁平卡片、灰色选中态，全局不使用高饱和蓝。
- **D8** Agent 的上下文由后端检索后注入（不是把整库/文件系统交给它），引用必须通过服务端校验。
- **D9** 移除“查看 Markdown 原文”：阅读界面只提供渲染结果，减少一条对外文件出口。
