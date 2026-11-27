# 2. 运行协议（claim/report/step/finish）

## 时序

```text
ready → context → claim ──→ report(running, phase, pct) ──→ step(seq) ──→ evidence(stepSeq)
                          ↑______________ 心跳/进度 ______________|
                          └──→ finish(passed|failed|blocked) ──→ issue/回归
```

## 幂等与冲突

- `claim`：事务内只改 `tasks.ai_state=running`；已有活跃 run → 409 `TEST_409_ALREADY_CLAIMED`；租约默认 90 分钟。
- `report`：允许 `running|optimizing|failed|blocked`；终态必须 `finish`；性能 `aborted` 只能 `abort`。
- `step`：同 run + `seq` upsert；终态 run 再写 → 409 `TEST_409_RUN_FINISHED`。
- `evidence`：按 `stepSeq` 关联；重复 path/url 幂等。
- `finish`：终态后不可重开；`passed` 且质量门 + `auto_complete_on_pass` 才完成任务；`failed` 不改任务状态。
- 性能：指标分位必须 P50≤P95≤P99，错误率 0~1，失败请求≤总请求；不完整返回 `metricsIncomplete=true`。

## CLI

```bash
node skills/mtask-test/scripts/mtask-test.mjs claim --taskNo=T06401 --testType=ui --platform=chrome --sessionId=s1
node skills/mtask-test/scripts/mtask-test.mjs report --runId=<id> --testType=ui --status=running --phase=执行第2页 --pct=35
node skills/mtask-test/scripts/mtask-test.mjs finish --runId=<id> --testType=ui --status=passed
```
