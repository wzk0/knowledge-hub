---
title: LIS 报告无法回传排查
description: 检验报告已审核但 HIS 端看不到，接口层面的排查路径
tags: [GHIS, LIS, 接口, 排障]
category: 医疗信息化
order: 1
updated: 2026-11-10
---

# LIS 报告无法回传

**现象**：LIS 中报告已审核，HIS 门诊/住院医生站看不到报告，患者自助机也查不到。

## 判断依据

先在 LIS 侧确认报告状态为 `已审核`，再到接口日志中确认是否发出过 `ORU^R01` 消息。两者都成立，问题在 HIS 接收侧或消息中间件。

## 排查顺序

1. **接口日志**：`/opt/ghis/logs/lis-interface.log` 搜索 `ORU`。
   - 没有记录：LIS 侧未触发回传（检查审核动作是否配置了自动发送）。
   - 有记录但状态为 `FAILED`：看错误码，常见 `PATIENT_NOT_FOUND`、`ORDER_NOT_FOUND`。
2. **患者主索引匹配**：HIS 用 `PATIENT_ID + VISIT_NO` 匹配就诊，LIS 若只送 `PATIENT_ID`，HIS 端会丢弃。
3. **消息队列积压**：`mqadmin queue depth` 大于 1000 时先检查消费进程是否存活。
4. **数据库**：确认 `REPORT_MAIN` 是否有该报告记录：

```sql
SELECT REPORT_ID, STATUS, SEND_TIME FROM REPORT_MAIN
 WHERE PATIENT_ID = '00012345' ORDER BY SEND_TIME DESC;
```

## 结论

90% 的情况是 **就诊号未匹配** 或 **接口进程未消费**。两者在日志里分别表现为 `ORDER_NOT_FOUND` 与队列深度持续增长。

## 注意事项

- 不要手工插入 `REPORT_MAIN` 记录，会导致复查对比失败。
- 重发消息使用 LIS 的「重新回传」功能，不要重启接口服务（会丢内存队列）。
