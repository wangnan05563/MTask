---
name: mtask-test
description: MTask 测试菜单模块的 Agent 执行通道：领取 UI/性能测试任务、拉取上下文、回写进度。MCP 工具 mtask_test_* 或 CLI scripts/mtask-test.mjs 二选一。
---

# mtask-test

用于 Agent 执行 MTask「测试」模块派发的测试任务。推荐 CLI（长 schema 不占上下文）；MCP 客户端也可直接调同名工具。

## 包结构（PRD §4.6.7）

```text
skills/mtask-test/
├── SKILL.md
├── references/
│   ├── 1-context.md
│   ├── 2-run-protocol.md
│   ├── 3-evidence.md
│   ├── 4-failure-triage.md
│   └── 5-security.md
└── scripts/mtask-test.mjs
```

`scripts/mtask-test.mjs` 是唯一实现；仓库根 `scripts/mtask-test.mjs` 仅作兼容转发。触发语：「领取 MTask 测试任务并执行」「回写测试运行结果」「处理 T06401 测试任务」。

## 按需读取（references/）

主流程已在本文件；以下细节只在对应场景读取，不要一次全读：

| 场景 | 文件 |
|---|---|
| 上下文字段、截断与脱敏口径 | `references/1-context.md` |
| claim/report/step/finish 时序与幂等、409/422 语义 | `references/2-run-protocol.md` |
| 截图/录屏/日志命名、大小、路径限制 | `references/3-evidence.md` |
| 失败分类、缺陷与回归口径 | `references/4-failure-triage.md` |
| token scope、路径与数据边界 | `references/5-security.md` |

## 凭据与 scope

- 本机 REST：`http://127.0.0.1:39876`；MCP：`http://127.0.0.1:39877/api/mcp`。
- Header `X-Access-Token`，token 存在 `~/.workbuddy/mcp.json` 的 `mcpServers.mtask.headers`。
- 读（ready/context）需 `test:read`；领取/上报需 `test:write`；`test:admin` 永不下发给 Agent。

## 标准流程

1. `ready --testType=ui` 取可领取任务（只含已确认、todo、未归档、无活跃 run）。
2. `context --taskNo=Txxxx --testType=ui` 拉任务/节点/验收/环境/历史失败（≤8KB，敏感信息已脱敏）。
3. `claim --taskNo=Txxxx --testType=ui --platform=chrome --sessionId=<会话>` 原子领取，创建 running run，默认租约 90 分钟；重复领取报 `TEST_409_ALREADY_CLAIMED`。
4. 执行中每阶段 `report --runId=<runId> --status=running --phase=... --pct=...`，心跳随之上报；监控页 2s 内可见。
5. 每步 `step` 回写动作/断言，截图或日志用 `evidence` 按 `stepSeq` 关联；重复 seq/证据幂等。
6. 性能任务 `report` 可带 `--metrics='{"p50":..,"p95":..,"p99":..,"throughputRps":..,"errorRate":..,"requests":..,"failedRequests":..,"resource":{"cpu":{"p95":..,"peak":..,"unit":"%"}}}'`；分位必须 P50≤P95≤P99，错误率 0~1，否则 `TEST_422_PERF_METRICS`。指标不完整可收口但 `metricsIncomplete=true`，不建基线、不通过性能质量门。
7. 收口 `finish --status=passed|failed|blocked`；性能 run 的 `aborted` 只能 `abort` 产生。failed 不改任务状态，passed 且质量门+auto_complete_on_pass 才置 done；regressed 不改 tasks.status。
8. 失败断言用 `issue` 生成缺陷并建缺陷任务；修复后跑回归，`issue-status --status=verified --regressionRunId=<passed run>` 闭环，回归失败会自动 reopen。
9. 终态性能 run 自动建 HTML 报告；`reports` 查看 pending/ready/failed，`report-create` 生成 html/json/csv，`report-retry` 重试失败，ready 同格式幂等。

## 命令

```bash
node skills/mtask-test/scripts/mtask-test.mjs ready   --testType=ui
node skills/mtask-test/scripts/mtask-test.mjs context --taskNo=T06401 --testType=ui
node skills/mtask-test/scripts/mtask-test.mjs claim   --taskNo=T06401 --testType=ui --platform=chrome --sessionId=s1
node skills/mtask-test/scripts/mtask-test.mjs report  --runId=<id> --testType=ui --status=running --phase=执行第2页 --pct=35
node skills/mtask-test/scripts/mtask-test.mjs step    --runId=<id> --testType=ui --seq=1 --kind=assertion --status=passed --title=页面打开
node skills/mtask-test/scripts/mtask-test.mjs evidence --runId=<id> --testType=ui --stepSeq=1 --kind=image --path=./shot.png
node skills/mtask-test/scripts/mtask-test.mjs finish  --runId=<id> --testType=ui --status=passed
node skills/mtask-test/scripts/mtask-test.mjs finish  --runId=<id> --testType=performance --status=passed --metrics='{"p50":100,"p95":200,"p99":300,"throughputRps":1000,"errorRate":0.01,"requests":1000,"failedRequests":10}'
node skills/mtask-test/scripts/mtask-test.mjs abort   --runId=<id> --testType=performance --reason="人工中止"
node skills/mtask-test/scripts/mtask-test.mjs reports --runId=<id> --testType=performance
node skills/mtask-test/scripts/mtask-test.mjs report-create --runId=<id> --testType=performance --format=html
node skills/mtask-test/scripts/mtask-test.mjs report-retry --reportId=<id> --testType=performance
node skills/mtask-test/scripts/mtask-test.mjs timeline --runId=<id> --testType=ui
node skills/mtask-test/scripts/mtask-test.mjs issue   --runId=<id> --testType=ui --stepSeq=1 --title="标题断言失败" --severity=P1
node skills/mtask-test/scripts/mtask-test.mjs issue-status --issueId=<id> --testType=ui --status=verified --regressionRunId=<id>

# 增量分析与增量草稿（M4.1）
node skills/mtask-test/scripts/mtask-test.mjs analyze-incremental --mapId=<id> --changedFiles='["src/pages/a.tsx"]'
node skills/mtask-test/scripts/mtask-test.mjs incremental-stats --projectId=<id>
node skills/mtask-test/scripts/mtask-test.mjs draft-create --mapId=<id> --granularity=function --coverageMode=incremental --changedFiles='["src/pages/a.tsx"]'
node skills/mtask-test/scripts/mtask-test.mjs draft-reject --draftId=<id> --items='[{"itemId":"...","rejected":true,"rejectCode":"误报","rejectReason":"AI 误判"}]'
```

环境变量：`MTASK_BASE_URL`、`MTASK_TOKEN`。

## 约束

- `claim` 只改 `tasks.ai_state=running`，不改 `tasks.status`；任务完成由测试结果闭环决定。
- 类型必须与任务 meta 一致，否则 `TEST_404_TEST_TYPE_MISMATCH`。
- `report` 只接受 `running|optimizing|failed|blocked`；`passed` 等终态必须走 finish 工具；性能 `aborted` 只能走 abort。
