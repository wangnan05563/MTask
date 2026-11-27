# 5. 安全

## Token 与 scope

- Header `X-Access-Token`；优先 `MTASK_TOKEN`，否则读 `~/.workbuddy/mcp.json` 的 `mcpServers.mtask.headers`。
- 读 `ready/context/list_run_reports/list_scenarios` → `test:read`。
- 领取/上报/步骤/证据/收口/issue/报告重试 → `test:write`。
- `test:admin` 只给主令牌，永不下发 Agent；越权 403 `TEST_403_SCOPE`。

## 路径与文件

- 证据、报告、截图只写 `MTASK_DATA_DIR` 或工作空间；拒绝绝对路径、`..`、`file://`。
- 上传前检查大小 ≤50MB；导出走鉴权端点，不直接暴露文件系统。
- 不把 Token、Cookie、密码写进任务描述、步骤、证据或日志。

## 数据边界

- 上下文只含当前任务/节点/历史失败摘要；不返回其他项目数据、内部提示词或模型配置。
- 跨 testType 读写返回 404 `TEST_404_TEST_TYPE_MISMATCH`，不得用 UI token 操作性能数据。
