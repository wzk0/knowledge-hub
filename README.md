# Knowledge Hub

以 **Markdown 文件为唯一权威内容来源**、**Git 仓库为可选同步来源**、**服务器端 Agent 为可选智能检索**的自托管知识库。

前端只做阅读、搜索与收藏；所有服务器参数在配置文件里；个人收藏只存在浏览器里。

```
浏览器 ──只读 API──▶ 后端（内容引擎 / 全文索引 / Git 同步 / Agent）──▶ Markdown 文件 + 配置
   └── IndexedDB：个人收藏（永不上传）
```

## 特性

- **多知识空间**：每个空间独立内容根、独立索引、可选独立 Git 仓库与分支。
- **GitBook 式阅读**：左侧可折叠目录、右侧 TOC、上一篇/下一篇、相关文档、代码复制、表格横向滚动。
- **全文搜索**：自研 CJK bigram 倒排索引，2 个汉字即可命中；标题/正文/标签/分类分别加权；命中段落可直达（`data-pid` 定位）。
- **选中文字收藏**：任意文档里选中文字 → 悬浮「收藏」→ 只存本地 IndexedDB；文档改动后按「段落 ID → 原文 → 上下文」三级定位，绝不跳到错误位置。
- **Agent 智能检索**（可选）：先本地检索缩小范围，只把授权空间的片段交给 `pi` 子进程；回答必须带可校验出处，Agent 故障自动降级为普通搜索。
- **Git 同步**：只 Fetch，不 Push；bare 镜像 + `git archive` 导出 + 原子符号链接切换，不用工作区，因此不会 merge/reset，也不会覆盖本地修改。
- **配置优先**：单一 `config/config.yaml`（带完整注释模板），环境变量注入敏感值，启动校验 + 未知项告警。
- **轻量**：Node.js 22，无原生模块、无数据库、无 Redis、无向量库；内存索引 + gzip 快照，普通 VPS 可跑。

## 快速开始（本机）

```bash
git clone <repo> knowledge-hub && cd knowledge-hub
npm run setup                 # 安装后端与前端依赖
cp config/config.example.yaml config/config.yaml
cp -r knowledge.example/* knowledge/ 2>/dev/null || true

npm run build                 # 后端 tsc + 前端 vite build
node backend/dist/cli.js config:check
node backend/dist/index.js    # http://127.0.0.1:8080
```

开发模式（Vite HMR + 后端 watch）：

```bash
npm run dev:backend   # 终端 1，监听 8080
npm run dev:frontend  # 终端 2，打开 http://127.0.0.1:5173
```

## Docker

```bash
cp config/config.example.yaml config/config.yaml
cp .env.example .env          # 填 Git Token / Agent Key（可选）
docker compose up -d --build
docker compose logs -f knowledge-hub
```

`config/`、`knowledge/`、`data/` 三个目录是独立卷，升级镜像不会覆盖它们。详见 [docs/DEPLOY.md](docs/DEPLOY.md)。

## 目录

```
config/          config.yaml（实际配置）+ config.example.yaml（模板）+ prompts/
knowledge/       非 Git 知识空间的内容根
data/            索引快照、日志、缓存、Git 镜像与导出（可安全删除重建）
backend/         Node.js API：内容引擎、索引、Git、Agent、调度器
frontend/        React SPA：阅读、搜索面板、收藏抽屉
docs/            架构、配置、API、安全、部署、测试
scripts/e2e.mjs  浏览器端到端冒烟（CDP，无额外依赖）
```

## 常用命令

| 命令 | 说明 |
|---|---|
| `node backend/dist/cli.js config:check` | 校验配置，打印警告/未知项 |
| `node backend/dist/cli.js index:rebuild [--space id]` | 强制重建索引 |
| `node backend/dist/cli.js git:fetch [space]` | 立即 Fetch（只读远端） |
| `node backend/dist/cli.js search "关键词"` | 终端里跑一次搜索 |
| `node backend/dist/cli.js status` | 索引/Agent/Git 概况 |
| `node backend/dist/cli.js env:check` | 检查敏感环境变量是否就位 |
| `node backend/dist/cli.js backup:now` | 立即打包知识 + 配置 |
| `node backend/dist/cli.js gen:docs` | 由 schema 生成 docs/CONFIG-REFERENCE.md |

## 安全边界（摘要）

- 前端**没有**任何配置、凭据、Git、Shell、文件系统接口；只有只读业务 API 与 Agent 检索。
- Markdown 默认转义原始 HTML；开启 `allow_html` 仍走白名单清洗。外链强制 `rel`、图片协议白名单。
- 所有路径 `resolve` + `realpath` 双重校验，符号链接默认不提供服务；附件按扩展名白名单。
- Git Token 经 `GIT_ASKPASS` 从环境变量注入，不进命令行、不进 URL、不进 `.git/config`；SSH 私钥仅服务器可读。
- Agent 子进程参数数组、无 shell、超时杀进程组、输出截断；默认 `--no-tools`，只接收检索到的片段。
- 日志脱敏（token/authorization/api_key/secret/password），不记录查询原文与查询字符串。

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

私有项目，未附许可文件。使用前请与作者确认。
