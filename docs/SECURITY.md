# 安全设计

安全默认值优先：任何一项没配置，都退回到更保守的行为，而不是放宽限制。

## 1. 边界总览

| 边界 | 规则 |
|---|---|
| 浏览器 → 后端 | 只读业务 API；无配置/凭据/文件/命令接口；默认仅同源 |
| 后端 → Markdown | 只能读配置的 `space.root` 内文件；路径规范化 + realpath 双重校验 |
| 后端 → Git | 只读远端；Token 经 env + `GIT_ASKPASS` 注入；远端协议白名单 |
| 后端 → Agent | 参数数组、无 shell、独立工作目录、超时杀进程组、禁用内置工具 |
| 浏览器收藏 | IndexedDB；无上传端点；不参与备份 |
| 日志 | 敏感键与常见凭据形态脱敏；不记录查询原文 |

## 2. 路径与文件

- `normalizeRelPath`：解码一次 → 拒绝绝对路径 → 逐段处理 `..`（越界即 400）。
- `safeResolve`：`path.resolve` 后强制 `startsWith(root + sep)`；文件存在时再做 `realpath` 校验，符号链接逃逸直接拒绝。
- 符号链接默认**不提供**（`security.paths.follow_symlinks: false`），祖先目录是符号链接也拒绝。
- 附件必须命中 `allowed_attachment_extensions`；`.svg` 可单独关闭（`security.allow_svg`），开启时响应带 `CSP: default-src 'none'`。
- 链接/图片重写：`javascript:`、`data:`（图片除外）、未知协议全部丢弃。

## 3. Markdown / XSS

- `markdown.allow_html: false`（默认）：markdown-it 转义所有原始 HTML。
- 开启 `allow_html` 后仍走 `sanitize-html` 白名单：
  - 禁止 `script/style/iframe/object/embed/form`；
  - 禁止 `on*` 事件属性；
  - URL 协议白名单 `http/https/mailto/tel`，图片额外允许 `data:`；
  - `<a>` 的非常规协议被替换为 `#`。
- 外链强制 `target=_blank` + `rel="noopener noreferrer nofollow"`（可配置）。
- 服务端返回的 `html` 是唯一注入点；搜索片段只允许 `<mark>`（前端再做一次正则清洗）。

## 4. 凭据

| 凭据 | 存放 | 使用 | 不出现于 |
|---|---|---|---|
| Git Token | 服务器环境变量（`space.git.auth.token_env`） | 写进 0700 的 askpass 脚本，git 通过 `GIT_ASKPASS` 读取 | 命令行参数、URL、`.git/config`、日志、API |
| SSH 私钥 | 服务器文件（600） | `GIT_SSH_COMMAND -i`，`IdentitiesOnly` + `accept-new` | 日志、API |
| Agent API Key | 所选提供方的 `api_key_env` | Pi 使用子进程环境变量，Hermes 使用标准输入 | argv、日志、API |
| 配置里的路径/拓扑 | 服务器文件 | 仅后端使用 | `/site`、`/status` |

- `/site`、`/status` 的测试断言：不含配置文件路径、不含任何 token 形态。
- Git 远端 URL 中的 `user:pass@` 会被状态接口替换为 `***@`。

## 5. Agent 隔离

- 只有当前空间明确允许 Agent 时才能检索。服务端按扫描快照建立只读目录和 Markdown 白名单，排除草稿、隐藏、超限文件。模型只能请求 list、search、metadata、outline、related、read。路径按原样匹配，拒绝符号链接、越界路径和跨空间请求。引用仅认可本次实际读取的文档。
- 模型在每轮选择工具。执行器只解析限定格式的 JSON，拒绝未知字段，不执行生成的代码或命令。没有面向浏览器的工具接口。文档和问题均按不可信数据处理。
- Pi 禁用内置工具、扩展自动发现、MCP、技能、会话持久化和上下文文件。仅允许服务提供的 `kb_lookup` 扩展通过 RPC 向后端申请检索，每次问答前后重置会话。Hermes 在独立临时 HOME 中运行，禁用记忆和上下文文件，若存在原生工具则拒绝执行。仅使用受信任的服务端程序、Python 环境及模型服务。工具限制不是操作系统沙箱。Pi 可额外启用 bwrap。
- 问题、检索词、目录项及选取的正文会发送给配置的推理服务。请按资料保密要求选择模型。实时记录包含审核后的工具名、检索词、相对路径、标题和数量，不包括原始事件、推理内容、正文或工具报错。正文预览只显示模型的文本输出，未核验的引用不会生成跳转按钮。图表限于流程图和思维导图，使用 Mermaid 严格模式。记录通过当前请求返回，浏览器保存在当前页面内存中。
- 轮数、文件大小、文档数和上下文预算限制每次检索。各轮共享总时限，取消或超时终止子进程组。工作目录随工作进程退出清理。

## 6. HTTP 层

- 安全响应头：CSP（默认 `default-src 'self'`）、`X-Content-Type-Options`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Permissions-Policy`、COOP。
- `X-Powered-By` 关闭；错误响应不回显堆栈（仅日志）。
- 请求体上限 `server.max_request_size`；仅 JSON 与 `application/json`。
- 限流（IP 令牌桶）+ 并发上限；`Retry-After` 提示。
- CORS 默认不开放；配置白名单后按 Origin 精确匹配。
- 反向代理需显式 `server.trust_proxy: true` 才信任 `X-Forwarded-For`。

## 7. 日志

- 键名匹配 `token|secret|password|credential|api_key|authorization` 的字段直接写成 `***`。
- 值中的 `Bearer xxx`、`ghp_*`、`glpat-*`、`//user@` 模式脱敏。
- 访问日志只记录方法、路径、状态、耗时；**不记录查询字符串**（含用户问题）。
- `search_log` 默认关闭；开启时只记录长度、空间、命中数、耗时。

## 8. 已知取舍

| 取舍 | 说明 |
|---|---|
| 无鉴权 | 本产品定位是只读公开知识库；没有写操作，也无需会话。需要私密访问请在反向代理层加认证（Basic/OIDC）。 |
| Agent 依赖模型输出 | 引用会校验，但回答文本本身可能仍不准确；提示词要求区分「事实/推断/缺失」，前端也保留普通搜索结果供核对。 |
| 索引在内存 | 进程重启后从 gzip 快照恢复并增量校验；快照损坏会触发全量重建（可用性优先）。 |
| 备份不含收藏 | 收藏是浏览器个人数据，设计上不可服务端恢复；请用收藏抽屉的「导出 JSON」。 |

## 9. 自检清单（发布前）

```bash
node backend/dist/cli.js env:check         # 敏感变量是否齐全
grep -rn "token\|api_key" frontend/src     # 前端不应出现凭据字样
curl -s localhost:8080/api/v1/site | grep -i "token\|secret"   # 应为空
curl -s localhost:8080/api/v1/config       # 应为 404
curl -s "localhost:8080/api/v1/docs/..%2f..%2fetc%2fpasswd"  # 应为 400/404
npm test                                   # 含安全断言
node scripts/e2e.mjs                       # 浏览器端到端
```
