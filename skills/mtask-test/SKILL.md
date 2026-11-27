---
name: mtask-test
description: MTask 测试菜单模块的 Agent 执行通道：领取 UI/性能测试任务、拉取上下文、回写进度。MCP 工具 mtask_test_* 或 CLI scripts/mtask-test.mjs 二选一。
---

# mtask-test

用于 Agent 执行 MTask「测试」模块派发的测试任务。推荐 CLI（长 schema 不占上下文）；MCP 客户端也可直接调同名工具。

## 凭据与 scope

- 本机 REST：`http://127.0.0.1:39876`；MCP：`http://127.0.0.1:39877/api/mcp`。
- Header `X-Access-Token`，token 存在 `~/.workbuddy/mcp.json` 的 `mcpServers.mtask.headers`。
- 读（ready/context）需 `test:read`；领取/上报需 `test:write`；`test:admin` 永不下发给 Agent。

## 标准流程

1. `ready --testType=ui` 取可领取任务（只含已确认、todo、未归档、无活跃 run）。
2. `context --taskNo=Txxxx --testType=ui` 拉任务/节点/验收/环境/历史失败（≤8KB，敏感信息已脱敏）。
3. `claim --taskNo=Txxxx --testType=ui --platform=chrome --sessionId=<会话>` 原子领取，创建 running run，默认租约 90 分钟；重复领取报 `TEST_409_ALREADY_CLAIMED`。
4. 执行中每阶段 `report --runId=<runId> --status=running --phase=... --pct=...`，心跳随之上报；监控页 2s 内可见。
5. 失败可 `report --status=failed|blocked`；最终收口使用 `mtask_test_finish_run`（M3 后续任务提供）。

## 命令

```bash
node scripts/mtask-test.mjs ready   --testType=ui
node scripts/mtask-test.mjs context --taskNo=T06401 --testType=ui
node scripts/mtask-test.mjs claim   --taskNo=T06401 --testType=ui --platform=chrome --sessionId=s1
node scripts/mtask-test.mjs report  --runId=<id> --testType=ui --status=running --phase=执行第2页 --pct=35
```

环境变量：`MTASK_BASE_URL`、`MTASK_TOKEN`。

## 约束

- `claim` 只改 `tasks.ai_state=running`，不改 `tasks.status`；任务完成由测试结果闭环决定。
- 类型必须与任务 meta 一致，否则 `TEST_404_TEST_TYPE_MISMATCH`。
- `report` 只接受 `running|optimizing|failed|blocked`；`passed` 等终态必须走 finish 工具。
