---
title: LIS 模块说明
description: LIS 基本信息、对账方式与常见配置
tags: [GHIS, LIS]
category: 医疗信息化
---

# LIS 模块说明

LIS（Laboratory Information System，实验室信息系统）负责检验申请、样本流转、结果录入与报告发布。

## 与 HIS 的边界

- HIS 负责开单、收费、报告展示；
- LIS 负责样本与结果；
- 二者通过 HL7 v2 消息（`ORM^O01` 申请、`ORU^R01` 结果）对接。

## 日结对账

每日 23:30 运行对账脚本，比对 `ORDERS`（已收费检验项目）与 `REPORT_MAIN`（已发布报告）：

```bash
/opt/ghis/bin/reconcile.sh --date 2026-11-10
```

输出三个数字：开单数、报告数、差异数。差异不为 0 时先看 [LIS 报告无法回传](./接口排障/01-LIS报告无法回传.md)。
