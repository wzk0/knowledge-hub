# 收藏：数据结构与定位算法

收藏是浏览器本地数据（IndexedDB），**不上传、不参与备份、不参与 Git 同步**。服务端没有收藏接口（`/api/v1/favorites` 返回 404，已有测试覆盖）。

## 1. 数据结构

```ts
interface Favorite {
  id: string;              // UUID
  version: 1;              // 数据版本（导入时校验）
  quote: string;           // 选中的文字（空白折叠，≤8000 字符）
  prefix: string;          // 选区前 ≤60 字符上下文
  suffix: string;          // 选区后 ≤60 字符上下文
  spaceId: string;         // 单空间站点固定为 "main"（保留字段用于兼容旧导出）
  spaceName: string;
  docPath: string;         // 空间内相对路径
  docTitle: string;
  anchor: string | null;   // 最近的标题锚点
  paragraphId: string | null; // 服务端 data-pid
  createdAt: string;       // ISO
  note?: string;           // 可选备注
  fingerprint: string;     // spaceId|docPath|pid|normalize(quote) 的哈希，用于去重
}
```

IndexedDB：库 `knowledge-hub`，对象仓库 `favorites`（`keyPath: id`），索引 `byCreatedAt` / `bySpace` / `byFingerprint(unique)`。

## 2. 采集

- 只在 `[data-selectable]`（文档正文）内生效；导航、目录、页头页脚的选中**不产生**收藏。
- 选区所在最近的 `[data-pid]` 元素给出 `paragraphId`；向前找最近标题给出 `anchor`。
- 选区文本在块内定位后取前后各 60 字符作为 `prefix`/`suffix`。
- 悬浮按钮在 `pointerup` 后 30ms 出现，避免与浏览器原生选择冲突；滚动/折叠选择即消失。

## 3. 定位（打开收藏时）

按顺序尝试，命中即停：

1. `[data-pid="<paragraphId>"]` 存在且其文本包含 `quote` → `pid`（最可靠）。
2. 全文块中首个文本包含 `quote` 的 `[data-pid]` → `quote`。
3. `quote` 已被编辑：同时命中 `prefix` 与 `suffix` 的块，要求 prefix 在 suffix 之前 → `context`，并提示「原文已修改，已按上下文近似定位」。
4. 都失败：
   - 有 `anchor` → 滚到该标题，提示「已定位到最近的标题」；
   - 否则停留在文档开头，提示「收藏的原文已变更，无法准确定位」。

**绝不跳转到"看起来接近"的错误位置**：没有命中就不滚动到任意段落。

## 4. 导入 / 导出

导出格式：

```json
{ "app": "knowledge-hub", "version": 1, "exportedAt": "2026-12-17T…", "count": 12, "favorites": [ /* Favorite[] */ ] }
```

导入流程：

1. JSON 解析失败 → 报错，不写任何数据。
2. 版本不是 1 → 报错。
3. 逐条校验必填字段（`quote`/`docPath`/`docTitle`），非法条目计入 `invalid` 并跳过；缺失 `spaceId` 时补 `main`。
4. 按 `fingerprint` 去重（已有或文件内重复）→ `duplicates`。
5. 有效条目一次性写入（单个事务）；写入失败保留原有数据并报错。
6. 返回报告：`新增 N / 跳过重复 M / 忽略无效 K`。

## 5. 多标签页与清理

- 增删后广播 `kh:favorites-changed`，页头徽标与抽屉同步刷新。
- 清除浏览器数据（含 IndexedDB）会丢失收藏，这是设计后果；请定期导出 JSON。
- 隐私模式下 IndexedDB 不可用时，收藏按钮会给出明确提示，阅读与搜索不受影响。


## 6. 剪贴板传输（压缩编码）

收藏抽屉提供「复制 / 粘贴」两个按钮，用于在设备之间搬运收藏，不经过服务器：

```
KHFAV1.<crc32>.<base64url(gzip(JSON 导出))>
KHFAV0.<crc32>.<base64url(JSON 导出)>   // 浏览器没有 CompressionStream 时的回退
```

- 先把与「导出 JSON」完全相同的文档做 gzip，再 base64url；CRC32 覆盖压缩后的字节，
  复制不完整或编码损坏会在写入前被拒绝。
- 解码后仍然交给同一个 `importFavorites`：字段校验、版本识别、指纹去重、失败回滚规则不变。
- 剪贴板里如果是纯 JSON（直接复制导出文件内容）也可以直接粘贴导入。
- **复制 / 导出作用域**：有勾选项时只处理选中项，没有勾选时默认全部；提示与标题会写明「选中的 N 条 / 全部 N 条」。
- 需要浏览器授予剪贴板读写权限；被拒绝时会提示改用文件导入/导出。
