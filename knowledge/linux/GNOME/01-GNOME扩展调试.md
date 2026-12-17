---
title: GNOME Shell 扩展调试
description: 用 Looking Glass 与日志定位扩展报错
tags: [GNOME, 扩展, 调试]
category: 系统
---

# GNOME Shell 扩展调试

## 打开 Looking Glass

`Alt + F2` 输入 `lg` 回车，可执行 JS 并查看异常堆栈。

## 常用命令

```bash
journalctl --user -f -o cat /usr/bin/gnome-shell
gnome-extensions list --enabled
```

## 常见报错

- `TypeError: ... is undefined`：通常是 GNOME 45+ 的 ESM 迁移问题，`imports.gi` 已移除。
- 扩展加载后桌面卡死：先禁用扩展 `gnome-extensions disable <uuid>`，再排查 `enable()` 中的同步 IO。

## 重启 Shell（X11）

`Alt + F2` 输入 `r` 回车；Wayland 下无法重启 Shell，只能重新登录。
