# 测试矩阵与结果

## 运行方式

```bash
npm test                                          # 后端全部单测/集成测试（node:test）
npm --prefix backend test                         # 同上
node --test --test-timeout=30000 'backend/test/*.test.ts'
node scripts/e2e.mjs http://127.0.0.1:8080        # 浏览器端到端（需 google-chrome）
KH_E2E_ASK=1 node scripts/e2e.mjs                 # 额外跑一次真实 Agent 提问（校验表格/引用/事实标注）
```

后端测试使用真实文件系统（临时目录）、真实 HTTP 服务（随机端口）、真实 `git`（本地 bare 远端）与一个假的 `pi` 可执行脚本，不使用 mock 数据冒充功能。

## 覆盖范围

| 模块 | 用例 |
|---|---|
| 配置 | 单位解析、默认值、路径绝对化、重复空间、Git 必填项、Token 缺失告警、未知字段、env 插值/覆盖、类型错误字段路径、缺失文件提示、公开视图无敏感值、热加载、JSON Schema 未知键遍历 |
| Markdown | 锚点/中文 slug、重复标题、段落 ID 稳定性、表格包裹、任务列表、KaTeX、Mermaid、代码高亮、原始 HTML 默认转义、allow_html 清洗、外链 rel/target、内部链接重写、坏链标记、相对图片、危险协议、structure() 与渲染一致、大文档 |
| 路径与安全 | 路径穿越、绝对路径、符号链接内外逃逸、扩展名、MIME、slug/顺序键 |
| 搜索 | 中文 bigram、单字查询、多词与部分匹配、标题权重、标签命中、段落 ID 可用、增量更新/删除、快照往返、空间过滤、位打包 |
| API | health/site/space/tree/docs/ETag/search/attachments/tags/recent/status、404 与错误格式、穿越、附件白名单、无配置接口、Agent 降级、限流、base_path、敏感信息不外泄 |
| Git | 首次与增量 Fetch、导出树被服务、本地内容不被覆盖、符号链接清理、失败记录、Token 缺失提示、并发共享、调度记录、凭据脱敏、首次同步前回退 |
| Agent | 版本探测、引用校验（丢弃伪造路径）、`--no-tools` 与系统提示词传递、超时降级、不可用降级、取消、授权空间、缓存、异步任务、NDJSON 解析 |

## 浏览器端到端（`scripts/e2e.mjs`）

通过 Chrome DevTools Protocol 驱动真实页面，检查：

- 文档正文、侧栏目录、TOC、代码复制按钮注入
- `Ctrl+K` 打开搜索面板、输入出结果、`Esc` 关闭；关键词面板没有 Agent 标签页
- 顶栏出现「提问」入口，`Ctrl+J`/点击打开 Agent 面板并显示可用状态
- 选中正文出现悬浮「收藏」按钮 → 点击 → toast → IndexedDB 计数 ≥1
- `/api/v1/favorites` 返回 404（服务端无收藏接口）
- 收藏抽屉列出条目、引文保留、导出按钮存在、点击「定位」高亮原文段落
- `KH_E2E_ASK=1`：真实提问返回回答、行内引用、已校验出处、**Markdown 表格渲染**、事实/推断/缺失标注
- 手工/CDP 复核：剪贴板复制得到 `KHFAV1.<crc32>.<base64url>`，粘贴后重复项被正确跳过；点击 TOC 后滚动全程高亮停在目标项（不再逐条扫过）；侧栏 hover 预取后切文档不出现骨架屏；侧栏选中/祖先行的竖条指示器；提问面板关闭再打开后问题、回答、滚动位置均保留

## 当前结果

- 后端：**80 项通过，0 项失败**（约 3.6 秒）。
- 浏览器 E2E：**23 项通过**；加上 `KH_E2E_ASK=1` 的 Agent 回答检查共 **28 项**（Chrome headless）。
- 真实知识库冒烟：`ghis_know`（57 篇、约 600KB）索引 261ms / 11k 词项，`报告无法回传`、`皮试`、`出院带药`、单字 `费` 均能在 5ms 内返回并给出段落锚点。

## 未自动化 / 已知缺口

| 项 | 说明 |
|---|---|
| 真实 `pi` 调用 | 测试用假 `pi` 验证协议与安全参数；真实模型调用只在人工验收时跑（成本） |
| 触摸设备收藏 | 使用 `pointerup` 事件，桌面 Chrome 已验证；真机 iOS/Android 未自动化 |
| 超大规模知识库 | 只测过 57 篇/600KB；索引内存占用随语料线性增长（未做分片） |
| 浏览器矩阵 | 只在 Chrome 验证；Safari 的 IndexedDB 配额与 `CSS.escape` 行为依赖标准实现 |
| Docker 镜像构建 | 本机 Docker Hub 不可达（registry 连接超时），未能实际 `podman build`；已用等价的容器目录布局（`backend/dist` + `frontend/dist` + 挂载式 `config/`、`knowledge/`、`data/`）启动验证 |
