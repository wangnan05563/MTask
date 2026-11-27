# 4. 失败分类与缺陷

## 分类

| 类型 | 判据 | 处置 |
| --- | --- | --- |
| 产品缺陷 | 断言失败、接口 5xx、页面崩溃 | 建 issue + 缺陷任务，P1/P2 |
| 用例缺陷 | 选择器过期、数据不匹配、步骤写错 | 改步骤/证据，不建缺陷 |
| 环境问题 | 登录失效、服务不可达、依赖缺失 | 标 blocked，写明环境原因 |
| 不稳定 | 同条件重跑结果摇摆 | 标 flaky，连续 2 次复现才建缺陷 |

## 缺陷口径

- `issue` 创建：title 含节点 code + 失败断言；severity P0~P3；附 runId/stepSeq/expected/actual/证据。
- `verified` 回归：必须带 passed 的 `regressionRunId`；回归失败自动 reopen 并置 health red。
- 缺陷任务号回写 `defect_task_no`，失败不改原测试任务状态。
- 性能回归：`regression_status=regressed` 只记结论，不改 `tasks.status`；阈值来自场景或默认 P95 +10%。
