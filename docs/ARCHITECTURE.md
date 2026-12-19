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
| 索引 | 自研内存倒排 + gzip 快照 | SQLite FTS5 `trigram` 无法匹配 2 字中文（短词难以命中），`unicode61` 不切中文 |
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

## 12. 前端信息架构

- 官方组件来自 `@usememos/ui` 26.12.2，主题、尺寸和动效使用同版本 CSS 与 Tailwind 4。侧栏、调宽手柄、卡片类和主题字体来自 [Memos 20bd5ea](https://github.com/usememos/memos/tree/20bd5ea/web/src)，放在 `frontend/src/memos/`，适配了本地导入、中文标签和偏好键。MIT 许可随构建输出为 `memos-LICENSE.txt`。
- 桌面侧栏默认 272px，拖动或方向键调宽，双击复位。桌面左右目录可独立收起，状态保存在浏览器中，手机抽屉单独控制。首页使用只读查询框和最近更新卡片，首页、搜索、提问、收藏、主题切换、标签与分类依次固定在右上角。月亮与太阳表示可切换到的模式。本页目录开关位于快捷按钮组最右端，整组始终与首页一样靠右对齐。文件夹的展开箭头在图标左侧，收起向右，展开向下。
- 小于 768px 时顶栏保留快捷操作，文档树用左侧抽屉。宽度不超过 1180px 时本页目录改用底部抽屉，关闭后定位，避免锁滚动期间跳转失败。
- 搜索和提问使用 Dialog，收藏使用 Drawer。提问状态保留在弹窗外层，收起后请求可继续。正文保留原生选区，触屏仅在有可收藏选区和复制能力时取消可拦截的菜单事件，链接和图片保留默认菜单。
- 收藏多选使用 44px 点击区，选中时高亮，删除成功后播放退出动画。动画跟随系统减少动态效果偏好与 `ui.animations`。阅读页继续使用服务端清洗后的 Markdown、段落 ID 与本地收藏。

- 文档切换：hover 预取 + 30 条渲染缓存；命中缓存立即渲染，未命中保留上一篇（半透明）+ 顶部细进度条，不闪骨架屏；切换完成后才回到顶部。
- Mermaid：自绘 viewer（缩放 15%–400%、拖拽平移、Ctrl/⌘+滚轮缩放、适应宽度、全屏），主题变量跟随明暗模式。
- 表格和图表使用共用的内嵌工具栏，导出按钮在右端，表格只滚动内容区。图片导出在浏览器本地完成。表格复制单元格布局，图表采用 Mermaid 原始 viewBox，均不受当前滚动和缩放影响。PNG 默认使用两倍分辨率，长边限制 8192 像素，总面积限制约 1200 万像素。远程图片使用替代文字。
- TOC：点击时禁止链接获得焦点（避免右侧面板被聚焦滚走一次），正文单独平滑滚动。
- 问答通过 NDJSON 显示检索命中数、已选文档和目录、Pi 文字生成进度与引用校验。只展示允许的真实工具名。收起面板后请求继续，顶栏星光图标的描边保持彩色，结束时恢复。
- 回答先展示结论，按原有顺序渲染标题、列表与表格，依据可折叠。行内编号对应经过校验的来源。只渲染安全的 Markdown 子集。

## 13. 决策记录

- `/d/` 路径兼容目录和文章。前端根据侧栏使用的文档树判断目标类型，目录页只列出树中的直接子项，避免把目录传给文件读取接口。

- 更新文档复用原有搜索编号。快照只保存有效文档，恢复时按原编号写回数组，确保删除文档后倒排表仍指向正确的文章。

- 标签和分类随内容扫描预先分组，与文档树在同一份快照中切换。每篇公开文档在同一标签下只计一次。浏览分类优先取 `category` 或 `分类`，缺省使用一级目录显示名或「未分类」。这项回退不写入 Markdown，也不影响全文检索的字段权重。汇总页独立于全文搜索，通过 `/topics` 和查询参数支持直接访问。

- **D1** 放弃 SQLite FTS5：`trigram` 无法匹配 2 字中文，`unicode61` 不切中文。
- **D2** Markdown 服务端渲染：安全策略集中、段落 ID 在渲染期确定。
- **D3** Git 用 bare + archive：满足“只 Fetch、绝不覆盖本地”，天然无合并冲突。
- **D4** 收藏无服务端接口：从接口面上杜绝泄漏。
- **D5** 索引内存化 + 快照：低配机器友好；57 篇/600KB 建索引约 0.5s。
- **D6** 一个站点一个知识空间：配置只有 `space`，URL 为 `/d/<path>`；多空间不是产品目标。
- **D7** 直接复用 Memos 组件、主题与布局代码。保留只读文档路由，编辑与账户功能不接入。
- **D8** Agent 的上下文由后端检索后注入（不是把整库/文件系统交给它），引用必须通过服务端校验。
- **D9** 移除“查看 Markdown 原文”：阅读界面只提供渲染结果，减少一条对外文件出口。
