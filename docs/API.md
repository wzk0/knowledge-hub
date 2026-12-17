# API 清单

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
前端启动时唯一必需的接口，返回站点文案、UI 开关、能力开关与非敏感状态。
```json
{
  "app": { "name": "...", "title": "...", "welcome": "...", "basePath": "/", "theme": {...}, "footer": {...} },
  "ui": { "showSearch": true, "showFavorites": true, "contentWidth": "820px", "tocDepth": 3, ... },
  "markdown": { "math": true, "mermaid": true, "highlight": true, "tocDepth": 4 },
  "features": { "search": true, "agent": false, "smartSearch": false, "gitSync": false, "favorites": true, "tags": true },
  "spaces": [{ "id": "ghis", "name": "GHIS 医疗信息化", "defaultDocument": "README.md", "git": false }],
  "status": { "agent": { "enabled": false, "available": false, "version": null }, "version": "0.1.0" },
  "stats": { "docs": 57, "bytes": 512000, "spaces": [{ "id": "ghis", "docs": 57 }] }
}
```
`status` / `stats` / `features.agent` 分别受 `app.status.show*`、`app.home.show_statistics`、`agent.enabled` 控制。**不包含**任何路径、Token、配置原文。

### `GET /status`
受 `api.status_enabled` 控制。非敏感运行状态：`version`、`uptimeSeconds`、`agent{enabled,available,version,reason}`、`git.spaces[{spaceId,lastSuccess,lastError,inProgress}]`、`index{docs,terms,lastSyncAt}`。

## 2. 知识空间

### `GET /spaces`
```json
{ "spaces": [{ "id": "ghis", "name": "...", "description": "...", "docs": 57,
               "updatedAt": "2026-12-17T...", "defaultDocument": "README.md",
               "git": { "enabled": false, "lastSuccess": null } }] }
```

### `GET /spaces/:id/tree`
```json
{
  "space": { "id": "ghis", "name": "...", "defaultDocument": "README.md" },
  "tree": [{ "type": "dir", "path": "HIS", "title": "HIS", "childCount": 3,
             "children": [{ "type": "doc", "path": "HIS/01-门诊收费流程.md", "title": "门诊收费流程", "tags": ["HIS"], "updatedAt": "..." }] }],
  "docs": [{ "path": "...", "title": "...", "updatedAt": "...", "draft": false }],
  "warnings": ["文档超过大小限制被跳过: ..."]
}
```
`warnings` 是扫描期提示（超大文件、目录不可读等），前端折叠展示。

### `GET /spaces/:id/docs/*path`
文档路径为空间内的相对路径（URL 编码，含 `.md`）。
```json
{
  "space": { "id": "ghis", "name": "..." },
  "doc": {
    "path": "HIS/01-门诊收费流程.md",
    "title": "HIS 门诊收费流程",
    "description": "...",
    "tags": ["GHIS", "HIS"],
    "category": "医疗信息化",
    "updatedAt": "2026-11-02T00:00:00.000Z",
    "html": "<h1 id=\"门诊收费流程\" data-anchor=\"门诊收费流程\" data-pid=\"p-8e000379\">...",
    "toc": [{ "depth": 1, "id": "门诊收费流程", "text": "门诊收费流程", "pid": "p-8e000379" }],
    "links": [{ "href": "/s/ghis/LIS/README.md#...", "text": "...", "internal": true, "broken": false }],
    "frontmatter": { "tags": ["GHIS"] },
    "warnings": [],
    "source": { "git": false, "mtime": "2026-11-02T..." }
  },
  "breadcrumbs": [{ "name": "GHIS 医疗信息化", "path": "s/ghis", "type": "space" }],
  "prev": { "path": "...", "title": "..." },
  "next": null,
  "related": [{ "path": "...", "title": "...", "description": "...", "reason": "标签: HIS" }],
  "position": { "index": 5, "total": 57 }
}
```
- 响应带 `ETag` + `Cache-Control: no-cache`，支持 `If-None-Match` → `304`。
- `html` 由服务端渲染并清洗：标题带 `id` / `data-anchor`，块级元素带稳定 `data-pid`（收藏与搜索共用）。

### `GET /spaces/:id/raw/*path`
原始 Markdown（`text/markdown`），受 `ui.show_source` 控制。

### `GET /spaces/:id/attachments/*path`
图片/附件。扩展名必须在 `security.paths.allowed_attachment_extensions` 中；SVG 额外带 `Content-Security-Policy` 沙箱头；`Cache-Control: public, max-age=...`；支持 `If-None-Match`。

### `GET /spaces/:id/recent?limit=`
### `GET /recent?limit=`
最近更新文档（受 `app.home.show_recent` 控制）。

### `GET /tags?space=`
```json
{ "tags": [{ "tag": "HIS", "count": 4, "spaces": ["ghis"] }] }
```

## 3. 搜索

### `GET /search?q=&space=&limit=&offset=&sort=`
```json
{
  "query": "票据接口超时",
  "terms": ["票据", "据接", "接口", "超时"],
  "total": 3,
  "took": 4,
  "partial": false,
  "hits": [{
    "spaceId": "ghis", "spaceName": "GHIS 医疗信息化",
    "path": "HIS/01-门诊收费流程.md", "url": "/s/ghis/HIS/...md#常见异常",
    "title": "HIS 门诊收费流程", "description": "...", "tags": ["HIS"], "category": "医疗信息化",
    "updatedAt": "...", "score": 28.4, "matchedFields": ["title", "body"],
    "snippet": "…票据接口<mark>超时</mark>会导致…",
    "anchor": "常见异常", "pid": "p-3fa29c11", "position": 96
  }],
  "spaces": [{ "id": "ghis", "name": "GHIS 医疗信息化", "count": 3 }]
}
```
- `limit` 上限取 `api.max_results`；`sort` ∈ `relevance|updated|title`。
- `partial: true` 表示「全词与」无结果，退回按覆盖率排序的部分匹配。
- `snippet` 只包含 `<mark>` 标签（服务端生成，前端再做一次白名单清洗）。

## 4. Agent（`agent.enabled=true` 时才注册）

### `GET /agent/health`
```json
{ "enabled": true, "available": true, "provider": "pi", "version": "1.10.0", "reason": null }
```

### `POST /agent/ask`
请求：`{ "question": "LIS 报告无法回传怎么排查？", "space": "ghis" }`（`space` 可选）
```json
{
  "status": "ok",              // ok | disabled | unavailable | timeout | cancelled | error | busy
  "answer": "结论…\n依据…\n知识库未记录…",
  "citations": [{ "spaceId": "ghis", "spaceName": "...", "path": "接口排障/...md",
                  "title": "...", "anchor": "排查顺序", "url": "/s/ghis/...", "verified": true }],
  "usedDocuments": [{ "spaceId": "ghis", "path": "...", "title": "...", "url": "...", "score": 12.3 }],
  "fallback": null,            // 非 ok 时给出普通搜索结果，保证可用
  "message": null,
  "model": "ali/deepseek-v4.1-flash-1017",
  "took": 4200,
  "cached": false
}
```
- `citations` 经过服务端校验：路径必须存在且属于授权空间，编造的引用会被丢弃。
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
| `/exec`、`/shell`、`/agent/command` | 不存在任意命令执行 |
| `/favorites` | 收藏只存浏览器，服务端无接口 |

## 6. 缓存与限流

- `If-None-Match` + `ETag`：文档与附件。
- 限流：按 IP 的令牌桶，`api.rate_limit.max`/`window`；Agent 接口用 `agent_max` 独立桶，超限 `429` + `Retry-After`。
- 并发：`performance.max_concurrent_requests`，超出排队，队列满返回 `503 BUSY`。
- 搜索查询缓存：`search.cache`（进程内，索引变更自动失效）。
