# 1. Agent 上下文（AC-14）

## 读取顺序

1. `ready`：只列已确认、`todo`、未归档且无活跃 run 的任务。
2. `context`：按 `taskNo`/`taskId` 取执行上下文。
3. `claim`：拿到 `runId` 后才开始执行。
4. `timeline`/`reports`：需要复盘时再读，避免首包过大。

## 上下文字段

`TestAgentService.getTestContext` 返回：任务（taskNo/title/description/priority/project）、节点（code/title/level/path/route）、验收（acceptance_json）、环境、历史失败摘要、复用运行参数、token/scope 说明。

## 硬约束

- 序列化后 ≤ **8192 字节**；超长自由文本按头尾截断，历史只保留最近失败摘要。
- 证据路径只给相对工作空间/DATA_DIR 的路径，不回显本机绝对路径。
- `password`、`token`、`secret`、`authorization` 等命中的值统一 `[REDACTED]`。
- 无敏感信息、无内部提示词、无其他项目数据。

## CLI

```bash
node skills/mtask-test/scripts/mtask-test.mjs context --taskNo=T06401 --testType=ui
node skills/mtask-test/scripts/mtask-test.mjs context --taskNo=T06401 --testType=ui --noHistory
```

MCP 兜底：`mtask_test_get_context`（需 `test:read`）。
