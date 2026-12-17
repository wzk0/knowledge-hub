# 部署、更新、备份与恢复

## 1. 目录约定

```
/opt/knowledge-hub/            # 应用代码（可被镜像替换）
├── config/                    # 卷 1：配置与提示词（唯一需要手工维护）
├── knowledge/                 # 卷 2：非 Git 知识内容
├── data/                      # 卷 3：索引/日志/缓存/Git 镜像与导出（可删可重建）
├── backend/dist/
└── frontend/dist/
```

`data/` 里的内容全部可重建；`config/` 与 `knowledge/` 必须备份。

## 2. Docker Compose（推荐）

```bash
mkdir -p knowledge-hub && cd knowledge-hub
git clone <repo> app && cp -r app/config app/compose.yaml app/.env.example .
cp config/config.example.yaml config/config.yaml
cp .env.example .env        # 填 KNOWLEDGE_GIT_TOKEN / AGENT_API_KEY（可选）
mkdir -p knowledge data
# 把 Markdown 放进 knowledge/<space-id>/
docker compose up -d --build
docker compose logs -f knowledge-hub
```

- 端口默认只绑定 `127.0.0.1:8080`，公网访问请用 Nginx/Caddy 反代。
- `read_only: true` + `cap_drop: ALL` + `no-new-privileges`，只有 `data/`、`config/`、`knowledge/` 可写。
- 健康检查：`GET /api/v1/health`。
- 首次启动日志应出现 `listening`，以及每个空间的索引统计。

### 反向代理（Nginx）

```nginx
server {
  listen 443 ssl http2;
  server_name knowledge.example.com;
  # ssl_certificate ...;

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 180s;      # Agent 可能较慢
    client_max_body_size 2m;
  }
}
```

反代后把 `config.yaml` 中 `server.trust_proxy: true`、`app.base_url` 改成真实地址。若挂在子路径（`/kb/`），设置 `app.base_path: "/kb/"` 并让反代去掉前缀或整段转发（后端会同时挂载 `/kb/api/v1` 与 SPA 路由）。

## 3. 普通 Linux（systemd）

```bash
sudo useradd --system --home /opt/knowledge-hub --shell /usr/sbin/nologin knowledge
sudo mkdir -p /opt/knowledge-hub && sudo chown -R knowledge: /opt/knowledge-hub
# 复制代码/构建产物到 /opt/knowledge-hub，准备 config/ 与 knowledge/
sudo -u knowledge cp config/config.example.yaml config/config.yaml
```

`/etc/systemd/system/knowledge-hub.service`：

```ini
[Unit]
Description=Knowledge Hub
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=knowledge
Group=knowledge
WorkingDirectory=/opt/knowledge-hub
Environment=KH_ROOT=/opt/knowledge-hub
Environment=KH_CONFIG=/opt/knowledge-hub/config/config.yaml
EnvironmentFile=-/opt/knowledge-hub/.env
ExecStart=/usr/bin/node backend/dist/index.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/knowledge-hub/data /opt/knowledge-hub/knowledge
# Agent 需要额外写入临时目录时：
# ReadWritePaths=/opt/knowledge-hub/data/tmp

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now knowledge-hub
journalctl -u knowledge-hub -f
```

注意：systemd 用户/系统服务**不会**继承桌面代理设置；需要代理拉取 Git 时在 `Environment=` 里显式写 `https_proxy`。

## 4. 首次配置检查

```bash
node backend/dist/cli.js config:check     # 类型/路径/Git 完整性/警告
node backend/dist/cli.js env:check        # Token/Key 是否就位
node backend/dist/cli.js index:rebuild    # 建索引，打印每空间统计
node backend/dist/cli.js status           # 文档数、词项数、Agent/Git 状态
```

## 5. 更新

```bash
# Docker
git -C app pull && docker compose up -d --build
docker compose exec knowledge-hub node backend/dist/cli.js config:check

# 裸机
git pull && npm run setup && npm run build
sudo systemctl restart knowledge-hub
```

- 配置字段新增时保持向后兼容：旧配置能启动，新字段用默认值；未知字段只告警。
- 升级后若 `markdown.*` / `search.index.*` 有变化，执行一次 `index:rebuild`。

## 6. 备份

自动（`backup.enabled: true`）：每 `backup.interval` 打包 `knowledge/` + `config/` 到 `data/backups/knowledge-hub-<时间>.tar.gz`，保留 `backup.keep` 份。

手动：

```bash
node backend/dist/cli.js backup:now
# 或只备份真正的源数据
tar czf kh-$(date +%F).tar.gz config knowledge
```

**不备份**：`data/`（索引/缓存/日志可重建；Git 空间内容可从远端重新 Fetch）、浏览器收藏（请用抽屉里的「导出 JSON」）。

## 7. 恢复

```bash
docker compose stop knowledge-hub
tar xzf knowledge-hub-<时间>.tar.gz -C /restore
rsync -a /restore/config/ ./config/
rsync -a /restore/knowledge/ ./knowledge/
rm -rf data/index          # 可选：强制重建索引
docker compose start knowledge-hub
docker compose exec knowledge-hub node backend/dist/cli.js index:rebuild
```

Git 空间若启用了同步，可以只恢复 `config/`，然后 `git:fetch` 让远端内容重新导出。

## 8. 日志

| 文件 | 内容 |
|---|---|
| `data/logs/knowledge-hub.log` | 应用日志（按 `logging.max_size` 轮转，保留 `backup_count` 份） |
| `data/logs/git-sync.log` | Git 同步记录（`git.log_path` 可改） |

- `logging.level: debug` 会记录请求细节，生产环境建议 `info`。
- 访问日志不含查询字符串；搜索日志默认关闭。
- Docker 下 `docker compose logs -f` 与文件日志并存（`logging.console`）。

## 9. 常见问题

| 现象 | 排查 |
|---|---|
| 启动即退出，打印 `配置不合法` | 按提示字段修正；`config:check` 可离线校验 |
| 页面 200 但显示「前端静态文件尚未构建」 | `frontend/dist` 缺失，执行 `npm run build` |
| 搜索无结果 | `index:rebuild`；确认空间 `search.enabled: true`；`search.min_query_length` |
| Git 同步失败 | `env:check` 看 Token；`git:fetch <space>` 看 stderr；私有库分支名是否正确 |
| Agent 不可用 | `/api/v1/agent/health` 的 `reason`；确认 `pi --version` 在服务用户下可执行 |
| 内存偏高 | 知识库很大时索引常驻内存；可缩小 `space.exclude` 范围或关闭 `space.search.enabled` |
