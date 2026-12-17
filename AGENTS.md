# 仓库约定（给 AI / 人类维护者）

## 原则

- **Markdown 是唯一权威内容**；索引/缓存/快照都是可重建的派生物。
- **前端不碰服务器**：没有配置、凭据、路径、命令接口。新增前端功能前先问：它需要服务端状态吗？
- **收藏只存浏览器**：任何“同步收藏”“服务端收藏”的需求都应被拒绝。
- **安全默认值优先**：没配置时选择更保守的行为（禁止而不是允许）。

## 安装与部署（可交给 Agent 执行）

> 用户让你“安装/部署 Knowledge Hub”时按这一节执行。先读 `README.md`、`docs/DEPLOY.md` 与 `config/config.example.yaml`。

### 前置

- Node.js ≥ 22.6、npm；`git` 可选（Git 同步需要）；`pi` 可选（Agent 问答需要）。
- 一台可写磁盘的 Linux（本机或服务器）；端口默认 8080。

### 步骤

1. 获取代码并安装依赖：
   ```bash
   git clone https://github.com/wzk0/knowledge-hub.git
   cd knowledge-hub
   npm run setup
   ```
2. 生成配置：
   ```bash
   cp config/config.example.yaml config/config.yaml
   cp .env.example .env      # 需要 Git Token / Agent Key 时再填
   ```
3. 修改 `config/config.yaml`（只改这些就够）：
   - `space.root`：Markdown 目录的绝对路径；`space.name` / `description`。
   - `space.exclude.dirs`：排除 `.git`、`.venv`、`node_modules`、`tools`、`work` 等非内容目录。
   - `server.host` / `server.port`：容器里通常 `0.0.0.0:8080`；反代后把 `server.trust_proxy` 设为 true。
   - `app.base_url` / `app.base_path`：对外地址与子路径。
   - 可选：`space.git.*`（只写 `remote`/`branch`/`token_env`）、`agent.enabled` 与 `agent.pi.*`、`logging`、`backup`。
   - 敏感值只写环境变量**名称**；真实 Token/Key 放 `.env` 或 systemd `Environment=`，绝不写进配置文件、不要提交 `.env`。
4. 构建并自检：
   ```bash
   npm run build
   node backend/dist/cli.js config:check
   node backend/dist/cli.js index:rebuild
   node backend/dist/cli.js env:check     # 有 Git/Agent 时
   ```
5. 启动：
   ```bash
   node backend/dist/index.js
   # 验证
   curl -s localhost:8080/api/v1/health
   curl -s localhost:8080/api/v1/site
   curl -s 'localhost:8080/api/v1/search?q=测试'
   ```
   长期运行用 systemd（`docs/DEPLOY.md` 有服务文件）或 `docker compose up -d --build`。
6. 可选验收：
   ```bash
   npm test
   node scripts/e2e.mjs http://127.0.0.1:8080
   ```

### Agent 的边界

- 不要在前端加配置/凭据/命令入口；不要把 Token、API Key 写入任何会提交的文件。
- 没有验证过 `pi --version` 之前不要打开 `agent.enabled`；没有 Git 仓库时保持 `space.git.enabled: false`。
- 需要 root 的写操作（systemd、端口、防火墙）写好命令让用户在自己终端执行，不要用 `sudo -S` 传密码。
- 修改 `backend/src/config/schema.ts` 的配置项时同步 `config/config.example.yaml`、`docs/CONFIG.md` 并重新生成 `docs/CONFIG-REFERENCE.md`。

## 开发

```bash
npm run setup            # backend + frontend 依赖
npm run build            # tsc → backend/dist，vite → frontend/dist
npm run dev:backend      # node --experimental-strip-types --watch
npm run dev:frontend     # vite dev（/api 代理到 8080）
npm test                 # node:test，80 项
node scripts/e2e.mjs     # 需要 google-chrome
```

- 后端 TS 使用 `erasableSyntaxOnly`：不要写 `enum`、参数属性、`namespace`。
- 测试不放 mock 假数据冒充功能：用临时目录、真实 git、真实 HTTP。
- 新增配置项：改 `backend/src/config/schema.ts` → `config/config.example.yaml` → `docs/CONFIG.md` 的“已实现/预留”表 → `gen:docs` 重新生成参考。
- 新增 API：`backend/src/api/routes.ts` + `frontend/src/lib/api.ts` + `frontend/src/lib/types.ts` + `docs/API.md`；如果涉及敏感数据，先更新 `docs/SECURITY.md`。
- 语义变更需要同步 `docs/ARCHITECTURE.md` 的决策记录。

## 代码地图

| 关注点 | 文件 |
|---|---|
| 配置 schema / 加载 / 校验 | `backend/src/config/{schema,load}.ts` |
| 路径安全 | `backend/src/core/paths.ts` |
| Markdown 渲染（锚点、pid、KaTeX、Mermaid、清洗） | `backend/src/content/renderer.ts` |
| 内容扫描 / 树 / 缓存 | `backend/src/content/service.ts` |
| 索引 / 查询 / 快照 | `backend/src/search/{index,tokenizer,snippet}.ts`、`backend/src/state/indexer.ts` |
| Git（bare + archive + 原子切换） | `backend/src/git/provider.ts` |
| Agent（Provider、服务、引用校验） | `backend/src/agent/{provider,service}.ts` |
| API 与安全中间件 | `backend/src/api/{routes,http,static}.ts` |
| 前端阅读/搜索/收藏 | `frontend/src/{pages,components,lib}` |

## 提交

每个阶段结束提交一次，提交信息写清：做了什么、验证了什么、还差什么。不要提交 `config/config.yaml`、`.env`、`data/`、`node_modules/`、`dist/`。
