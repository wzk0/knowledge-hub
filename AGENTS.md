# 仓库约定（给 AI / 人类维护者）

## 原则

- **Markdown 是唯一权威内容**；索引/缓存/快照都是可重建的派生物。
- **前端不碰服务器**：没有配置、凭据、路径、命令接口。新增前端功能前先问：它需要服务端状态吗？
- **收藏只存浏览器**：任何“同步收藏”“服务端收藏”的需求都应被拒绝。
- **安全默认值优先**：没配置时选择更保守的行为（禁止而不是允许）。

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
