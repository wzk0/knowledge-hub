---
title: Linux 技术知识
description: Fedora、GNOME、内核与 Android 的实战经验
tags: [Linux, Fedora]
category: 系统
---

# Linux 技术知识

- [Fedora 44 升级记录](./Fedora/01-Fedora升级.md)
- [GNOME 扩展调试](./GNOME/01-GNOME扩展调试.md)

## 一些通用原则

1. 先看日志，再猜原因：`journalctl -xe`、`dmesg -T`、`systemctl status`。
2. 能复现的问题才算问题；不能复现的先记录环境。
3. 改动系统前先记录当前状态，方便回滚。
