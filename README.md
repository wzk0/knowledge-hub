# Knowledge Hub

一个站点 = 一个知识空间。Markdown 是唯一内容来源，Git 仓库可选同步，服务器端 Agent 可选智能问答。

前端只做阅读、搜索与收藏；所有服务器参数在配置文件里；个人收藏只存在浏览器里。

```
浏览器 ──只读 API──▶ 后端（内容引擎 / 全文索引 / Git 同步 / Agent）──▶ Markdown 文件 + 配置
   └── IndexedDB：个人收藏（永不上传）
```

## 特性

- **单知识空间**：`config.yaml` 里只有一份 `space` 配置（内容根、排除规则、可选 Git），站点不提供空间切换。
- **Memos 风格界面**：暖白背景、窄侧栏目录、项目卡片、安静的颜色与克制动画；顶栏右侧是搜索 / 提问 / 收藏 / 主题。
- **GitBook 式阅读**：可折叠目录、右侧 TOC、上一篇/下一篇、相关文档、代码复制、表格横向滚动。
- **全文搜索**：自研 CJK bigram 倒排索引，2 个汉字即可命中；标题/正文/标签/分类分别加权；命中段落可直达（`data-pid`）。
- **两个入口**：`⌘K` 关键词搜索（快速、不打断阅读），`⌘J` 向知识库提问（Agent 结合多篇文档回答，带可校验出处，不可用时自动降级）。
- **选中文字收藏**：任意文档选中文字 → 悬浮「收藏」→ 只存本地 IndexedDB；文档改动后按「段落 ID → 原文 → 上下文」三级定位，绝不跳到错误位置。
- **Git 同步**：只 Fetch，不 Push；bare 镜像 + `git archive` 导出 + 原子符号链接切换，不会 merge/reset，也不会覆盖本地修改。
- **轻量**：Node.js 22，无原生模块、无数据库、无 Redis、无向量库；内存索引 + gzip 快照。

## 用 AI Agent 安装

仓库自带 [`AGENTS.md`](AGENTS.md)，其中「安装与部署」一节是写给 AI 编程助手执行的分步说明。可以把仓库交给 Pi / Claude Code / Codex 等 Agent，并直接说：

> 读 README.md 和 AGENTS.md，按「安装与部署」把 Knowledge Hub 装好，配置文件按我的 Markdown 目录修改，然后跑自检。

Agent 会负责：安装依赖、构建、复制并修改 `config/config.yaml`、建立索引、启动服务、执行 `config:check` / `/api/v1/health` 自检。
配置要点（Agent 也会从 `AGENTS.md` 读到）：

- `space.root` 指向你的 Markdown 目录；`space.exclude.dirs` 用来排除 `.git`、`.venv`、`tools` 等非内容目录。
- `server.host` / `server.port`、`app.base_url`、`app.base_path`（反向代理子路径）。
- Git 同步（`space.git`）与 Agent 问答（`agent`）都是可选的，不装也能正常阅读和搜索。
- Git Token / 模型 API Key 只写环境变量名（`token_env` / `api_key_env`），真实值放 `.env` 或 systemd `Environment=`，不会进入前端或日志。
- 可以让 Agent 顺带配置 systemd 服务或 Docker Compose，见 [docs/DEPLOY.md](docs/DEPLOY.md)。

## 快速开始

```bash
git clone https://github.com/wzk0/knowledge-hub.git
cd knowledge-hub
npm run setup
cp config/config.example.yaml config/config.yaml
cp .env.example .env                 # 可选：Git Token / Agent Key

# 指向你的 Markdown 目录（默认 ./knowledge）
$EDITOR config/config.yaml           # space.root: "/absolute/path/to/markdown"

npm run build
node backend/dist/cli.js config:check
node backend/dist/cli.js index:rebuild
node backend/dist/index.js           # http://127.0.0.1:8080
```

开发模式：

```bash
npm run dev:backend    # 终端 1，8080
npm run dev:frontend   # 终端 2，http://127.0.0.1:5173
```

## 目录

```
config/          config.yaml（实际配置）+ config.example.yaml + prompts/
knowledge/       默认内容根（可在配置里指向任意目录，例如已有的 GHIS 知识库）
data/            索引快照、日志、缓存、Git 镜像与导出（可安全删除重建）
backend/         Node.js API：内容引擎、索引、Git、Agent、调度器
frontend/        React SPA：阅读、搜索、提问、收藏
docs/            架构、配置、API、安全、部署、测试
scripts/e2e.mjs  浏览器端到端冒烟（CDP，无额外依赖）
```

## 常用命令

| 命令 | 说明 |
|---|---|
| `node backend/dist/cli.js config:check` | 校验配置，打印警告/未知项 |
| `node backend/dist/cli.js index:rebuild` | 强制重建索引 |
| `node backend/dist/cli.js git:fetch` | 立即 Fetch（只读远端） |
| `node backend/dist/cli.js search "关键词"` | 终端里跑一次搜索 |
| `node backend/dist/cli.js status` | 索引/Agent/Git 概况 |
| `node backend/dist/cli.js env:check` | 检查敏感环境变量是否就位 |
| `node backend/dist/cli.js backup:now` | 立即打包知识 + 配置 |
| `node backend/dist/cli.js gen:docs` | 由 schema 生成 docs/CONFIG-REFERENCE.md |

## 安全边界（摘要）

- 前端**没有**任何配置、凭据、Git、Shell、文件系统接口；只有只读业务 API 与 Agent 检索。
- Markdown 默认转义原始 HTML；开启 `allow_html` 仍走白名单清洗。外链强制 `rel`、图片协议白名单。
- 所有路径 `resolve` + `realpath` 双重校验，符号链接默认不提供服务；附件按扩展名白名单。
- Git Token 经 `GIT_ASKPASS` 从环境变量注入，不进命令行、不进 URL、不进 `.git/config`。
- Agent 子进程参数数组、无 shell、超时杀进程组、输出截断；默认 `--no-tools`，只接收检索到的片段，且子进程环境会剥离服务器凭据。
- 日志脱敏；不记录查询原文与查询字符串。

完整清单见 [docs/SECURITY.md](docs/SECURITY.md)。

## 文档

- [架构与设计决策](docs/ARCHITECTURE.md)
- [配置说明](docs/CONFIG.md) ｜ [配置参考（自动生成）](docs/CONFIG-REFERENCE.md)
- [API 清单](docs/API.md)
- [安全设计](docs/SECURITY.md)
- [部署 / 更新 / 备份 / 恢复](docs/DEPLOY.md)
- [测试矩阵与结果](docs/TESTING.md)
- [收藏定位算法](docs/FAVORITES.md)

## 许可

本项目以 **GNU General Public License v3.0 or later（GPL-3.0-or-later）** 发布，完整条款见 [LICENSE](LICENSE)。

你可以自由使用、修改和再分发；若分发修改后的版本，需同样以 GPLv3 开放源代码。
