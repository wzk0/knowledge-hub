# API 清单

一个站点只服务一个知识空间，因此接口里没有 `space` 参数。

- 前缀：`server.api_prefix`（默认 `/api/v1`）；设置 `app.base_path: /kb/` 时实际为 `/kb/api/v1`。
- 只读、无会话、无 Cookie。默认仅同源访问；`api.cors_origins` 非空时才发 CORS 头。
- 错误统一为 `{ "error": { "code": "...", "message": "...", "details"?: ... } }`。
- 除 `/agent/*` 的 POST 外均为 GET；`/agent/*` 受独立限流。

## 1. 站点与状态

### `GET /health`
受 `api.health_enabled` 控制。
```json
{ "ok": true, "version": "0.1.0", "uptimeSeconds": 42 }
```

### `GET /site`
前端启动时唯一必需的接口：站点文案、UI 开关、能力开关、空间信息与非敏感状态。
```json
{
  "app": { "name": "...", "title": "...", "welcome": "...", "basePath": "/", "theme": {...}, "footer": {...} },
  "ui": { "showSearch": true, "showFavorites": true, "contentWidth": "820px", "tocDepth": 3, ... },
  "markdown": { "math": true, "mermaid": true, "highlight": true, "tocDepth": 4 },
  "features": { "search": true, "agent": false, "smartSearch": false, "gitSync": false, "favorites": true, "tags": true },
  "space": { "name": "Knowledge Hub 使用指南", "description": "...", "defaultDocument": "README.md", "git": false },
  "status": { "agent": { "enabled": false, "available": false, "version": null }, "version": "0.1.0" },
  "stats": { "docs": 58, "bytes": 512000 }
}
```
`status` / `stats` / `features.agent` 分别受 `app.status.show*`、`app.home.show_statistics`、`agent.enabled` 控制。**不包含**任何路径、Token、配置原文。

### `GET /status`
受 `api.status_enabled` 控制。非敏感运行状态：`version`、`uptimeSeconds`、`agent{enabled,available,version,reason}`、`git{enabled,lastSuccess,lastError,inProgress}`、`index{docs,terms,lastSyncAt}`。

## 2. 知识空间与目录

### `GET /space`
```json
{ "space": { "name": "...", "description": "...", "docs": 58,
             "updatedAt": "2026-12-12T...", "defaultDocument": "README.md",
             "git": { "enabled": false, "lastSuccess": null } } }
```

### `GET /tree`
```json
{
  "space": { "name": "...", "defaultDocument": "README.md" },
  "tree": [{ "type": "dir", "path": "Guide", "title": "Guide", "childCount": 3,
             "children": [{ "type": "doc", "path": "Guide/01-全文搜索.md", "title": "全文搜索", "tags": ["搜索"], "updatedAt": "..." }] },
  "docs": [{ "path": "...", "title": "...", "updatedAt": "...", "draft": false }],
  "warnings": ["文档超过大小限制被跳过: ..."]
}
```
目录中只有一个 `README.md`/`index.md` 的文件夹，前端会折叠成一条文档项（仍保留原始 path）。

### `GET /docs/*path`
文档路径为空间内的相对路径（URL 编码，含 `.md`）。
```json
{
  "doc": {
    "path": "Guide/01-全文搜索.md",
    "title": "全文搜索",
    "description": "...",
    "tags": ["Knowledge Hub", "搜索"],
    "category": "使用指南",
    "updatedAt": "2026-11-02T00:00:00.000Z",
    "html": "<h1 id=\"全文搜索\" data-anchor=\"全文搜索\" data-pid=\"p-8e000379\">...",
    "toc": [{ "depth": 1, "id": "全文搜索", "text": "全文搜索", "pid": "p-8e000379" }],
    "links": [{ "href": "/d/README.md#...", "text": "...", "internal": true, "broken": false }],
    "frontmatter": { "tags": ["Knowledge Hub"] },
    "warnings": [],
    "source": { "git": false, "mtime": "2026-11-02T..." }
  },
  "breadcrumbs": [{ "name": "首页", "path": "", "type": "space" }],
  "prev": { "path": "...", "title": "..." },
  "next": null,
  "related": [{ "path": "...", "title": "...", "description": "...", "reason": "标签: 搜索" }],
  "position": { "index": 5, "total": 58 }
}
```
- 响应带 `ETag` + `Cache-Control: no-cache`，支持 `If-None-Match` → `304`。
- `html` 由服务端渲染并清洗：标题带 `id` / `data-anchor`，块级元素带稳定 `data-pid`（收藏与搜索共用）。

### `GET /attachments/*path`
图片/附件。扩展名必须在 `security.paths.allowed_attachment_extensions` 中；SVG 额外带 `Content-Security-Policy` 沙箱头；`Cache-Control: public, max-age=...`；支持 `If-None-Match`。

### `GET /recent?limit=`
返回的每项都包含浏览分类 `category` 和标签 `tags`。最近更新文档（受 `app.home.show_recent` 控制）。默认跳过 `README.md` / `index.md` 这类索引页，除非库中没有其他正文。

### `GET /tags`
```json
{ "tags": [{ "tag": "搜索", "count": 4, "spaces": ["main"] }],
  "categories": [{ "name": "使用指南", "count": 4 }], "docs": [] }
```

由 `api.tags_enabled` 控制。可选 `?tag=搜索` 或 `?category=使用指南`，两者互斥，按名称精确匹配。筛选时 `docs` 按目录排序返回文档的 `path`、`title`、`description`、`tags`、`category`、`updatedAt`。不含草稿和隐藏文档。分类缺省时，文档详情、最近更新和标签接口均使用一级目录显示名或「未分类」。

## 3. 搜索（关键词）

### `GET /search?q=&limit=&offset=&sort=`
```json
{
  "query": "查询接口超时",
  "terms": ["查询", "询接", "接口", "超时"],
  "total": 3,
  "took": 4,
  "partial": false,
  "hits": [{
    "spaceId": "main", "spaceName": "Knowledge Hub 使用指南",
    "path": "Guide/01-全文搜索.md", "url": "/d/Guide/01-%E5%85%A8%E6%96%87%E6%90%9C%E7%B4%A2.md#%E5%B8%B8%E8%A7%81%E5%BC%82%E5%B8%B8",
    "title": "全文搜索", "description": "...", "tags": ["搜索"], "category": "使用指南",
    "updatedAt": "...", "score": 28.4, "matchedFields": ["title", "body"],
    "snippet": "…查询接口<mark>超时</mark>会导致…",
    "anchor": "常见异常", "pid": "p-3fa29c11", "position": 96
  }]
}
```
- `limit` 上限取 `api.max_results`；`sort` ∈ `relevance|updated|title`。
- `partial: true` 表示「全词与」无结果，退回按覆盖率排序的部分匹配。
- `snippet` 只包含 `<mark>` 标签（服务端生成，前端再做一次白名单清洗）。

## 4. 向 Agent 提问（`agent.enabled=true` 时才注册）

### `GET /agent/health`
```json
{ "enabled": true, "available": true, "provider": "pi", "version": "1.10.0", "reason": null }
```

### `POST /agent/ask`
可选请求头 `Accept: application/x-ndjson` 启用逐行进度，普通 JSON 请求保持原有结果格式。以下为一次检索中的部分事件。

```json
{"type":"progress","progress":{"stage":"planning","round":1}}
{"type":"progress","progress":{"stage":"tool","round":1,"tool":"search","target":"收藏迁移","count":2,"offset":0}}
{"type":"progress","progress":{"stage":"tool","round":2,"tool":"read","target":"Guide/02-收藏迁移.md","title":"换浏览器时怎样带走收藏","count":499,"offset":0}}
```

`round: 0` 表示本地预检索，从第 1 轮开始为模型补查。`writing.preview` 为可选的累计正文预览，最多 16000 字符，尚未核对引用。客户端按纯文本覆盖显示，最终以 result 为准。

`tool` 为 list、search、metadata、outline、related 或 read。target 是实际查询条件或库内相对路径，count 是本页返回项数，read 表示读取的字符数。被拒绝的请求仅显示工具名和 `blocked: true`，目标为空。其他阶段包括 queued、generating、writing、verifying。最后一行是 `{"type":"result","result": ...}`。命中缓存时直接返回结果，不重放上次的工具事件。


请求：`{ "question": "文档无法检索怎么排查？" }`
```json
{
  "status": "ok",              // ok | disabled | unavailable | timeout | cancelled | error | busy
  "answer": "结论…\n依据…\n知识库未记录…",
  "citations": [{ "path": "接口排障/...md", "title": "...", "anchor": "排查顺序",
                  "url": "/d/...", "verified": true }],
  "usedDocuments": [{ "path": "...", "title": "...", "url": "...", "score": 12.3 }],
  "fallback": null,            // 非 ok 时给出普通搜索结果，保证可用
  "message": null,
  "model": "ali/deepseek-v4.1-flash-1017",
  "took": 4200,
  "cached": false
}
```
- `citations` 经过服务端校验：路径必须存在且属于授权的知识空间，编造的引用会被丢弃。
- 客户端断开（`res.on('close')`）会中止子进程。

### `POST /agent/jobs` → `202 { "id": "...", "token": "..." }`
### `GET /agent/jobs/:id` → `{ id, status: queued|running|done|cancelled|failed, result, ... }`
### `DELETE /agent/jobs/:id?token=...` → `204`

## 5. 明确不存在的接口

| 不存在 | 原因 |
|---|---|
| `/config`、`/settings`、`/admin` | 配置只在服务器文件里改 |
| `/env`、`/secrets`、`/tokens` | 敏感值永不返回 |
| `/git/*` | Git 只能由调度器/运维 CLI 触发 |
| `/files`、`/fs`、`/download?path=` | 只能读白名单附件与已渲染文档 |
| `/raw/*` | “查看 Markdown 原文”功能已移除 |
| `/exec`、`/shell`、`/agent/command` | 不存在任意命令执行 |
| `/favorites` | 收藏只存浏览器，服务端无接口 |

## 6. 缓存与限流

- `If-None-Match` + `ETag`：文档与附件。
- 限流：按 IP 的令牌桶，`api.rate_limit.max`/`window`；Agent 接口用 `agent_max` 独立桶，超限 `429` + `Retry-After`。
- 并发：`performance.max_concurrent_requests`，超出排队，队列满返回 `503 BUSY`。
- 搜索查询缓存：`search.cache`（进程内，索引变更自动失效）。
