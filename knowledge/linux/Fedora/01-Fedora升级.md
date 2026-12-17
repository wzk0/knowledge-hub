---
title: Fedora 大版本升级（dnf system-upgrade）
description: 从 Fedora 43 升级到 44 的完整步骤与踩坑
tags: [Fedora, dnf, 升级]
category: 系统
order: 1
updated: 2026-10-20
---

# Fedora 大版本升级

## 步骤

```bash
sudo dnf upgrade --refresh
sudo dnf install dnf-plugin-system-upgrade
sudo dnf system-upgrade download --releasever=44
sudo dnf system-upgrade reboot
```

升级过程中机器会重启并进入离线升级模式，屏幕显示进度条。

## 常见问题

### 升级后 NVIDIA 驱动失效

`akmods` 需要重新编译内核模块：

```bash
sudo akmods --force
sudo systemctl reboot
```

### `fedora-release` 版本没变

说明 `--releasever` 拼写错误，或者镜像源被固定到了旧版本（检查 `/etc/yum.repos.d/*.repo` 里的 `$releasever`）。

## 数学说明

升级耗时与包数量的关系近似线性，可用 $T \approx aN + b$ 估算（$N$ 为包数，$a \approx 0.4$ 秒/包）。
