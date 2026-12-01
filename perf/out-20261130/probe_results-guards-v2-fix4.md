# 单发探针结果（破坏性 / 一次性端点）

| 端点 | 方法 | 响应码 | 耗时(ms) | 结果 | 说明 |
|---|---|---|---|---|---|
| guard_task_retry_missing | POST | 400 | 3.1 | 通过 | 任务不存在；TaskService 抛错，路由统一映射 400 |
| guard_test_regression_issue_missing | POST | 500 | 5.1 | 通过 | routes/test.ts:898-902; services/TestRegressionService.ts:64-67 before writes; error unmapped at routes/test.ts:114-149 |
| plans_reorder | POST | 200 | 19.4 | 通过 | 前置拉取活跃计划 41 条，补建 0 条 |
| settings_import | POST | 200 | 7.5 | 通过 | 前置导出(876626 字节) 再以 keep 模式回导（幂等） |
