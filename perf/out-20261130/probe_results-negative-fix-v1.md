# 单发探针结果（破坏性 / 一次性端点）

| 端点 | 方法 | 响应码 | 耗时(ms) | 结果 | 说明 |
|---|---|---|---|---|---|
| guard_test_issue_regression_missing | GET | 404 | 789.7 | 通过 | issue 不存在，TestRegressionError 映射为 404 |
| guard_mcp_post_bad_json | POST | 400 | 42.5 | 通过 | express.json 语法错误由全局错误兜底映射为 400 + INVALID_JSON |
| guard_test_regression_issue_missing | POST | 404 | 11.1 | 通过 | issue 不存在，TestRegressionError 映射为 404 且不写草稿 |
