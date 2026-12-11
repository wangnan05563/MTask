# skills/ —— MTask 对外 Agent 技能包

本目录是**给外部 AI Coding 平台（WorkBuddy / Qoder 等）加载的技能包**，每个子目录一个技能，`SKILL.md` 必须在目录根。

> 与 `server/src/skills/` 无关：那里是服务端内置技能资产（`prd-generate`、`testcase-generate`），随构建同步到 `server/dist/skills`，不通过本目录分发。

## 目录职责

| 技能 | 通道 / 用途 | 关键实现 |
|---|---|---|
| `mtask` | 待办任务处理主流程（`mtask_*` 工具族）：清单 → 判归属/可落地 → 执行 → 四段回传 → 标注完成 | `scripts/mcp-direct-call.py`、`prd_to_plan.py`、`list-todo.ps1` |
| `mtask-agent-dispatch` | A 通道（MCP 拉取）平台无关核心：认领 → 心跳 → 四段回传 → 收口 | 纯文档，依赖 MCP 工具 |
| `workbuddy-mtask-dispatch` | A 通道 WorkBuddy 薄适配器；**只写平台差异**，生命周期委托 `mtask-agent-dispatch` | 纯文档 |
| `mtask-test` | 测试菜单模块执行通道（`mtask_test_*` 工具族）：ready → context → claim → report/step/evidence → finish | `scripts/mtask-test.mjs`（唯一实现，仓库根 `scripts/mtask-test.mjs` 仅转发） |
| `workbuddy-mtask-dgui` | D 应急通道（GUI 直驱）人工操作手册：人工确认后用 Playwright MCP 快照驱动 UI，全程审计留痕 | 配套 `scripts/d-gui/d-channel.mjs` |

通道边界：`mtask-agent-dispatch` 与 `workbuddy-mtask-dispatch` 只负责 A（拉取）；B0（CodeBuddy 网关直推）由服务端 `PushDispatcher` 负责；D（GUI）只在 `workbuddy-mtask-dgui` 里，且必须人工确认、禁止无人值守。

## 安装

技能目录通过软链挂到平台技能根（当前机器为 `D:\UserData\skills`，`~/.workbuddy-ai/skills` 与 `~/.qoder-cn/skills` 均软链到该目录）：

```powershell
New-Item -ItemType SymbolicLink -Path 'D:\UserData\skills\<技能名>' -Target 'D:\code\MTask\skills\<技能名>'
```

五个技能均已挂载。**新增技能目录后必须补软链**，否则宿主 Agent 加载不到（仓库里有目录 ≠ 平台可见）。

发布形态：`scripts/pack-skill.py` 只打包 `skills/mtask`（产物 `MTask_Skill_v<version>.zip`，随 Release 发布）；其余四个技能只在仓库内通过软链分发。

## 治理规则

1. **不硬编码仓库外绝对路径**：文档里的脚本调用统一写仓库相对路径（如 `node scripts/d-gui/d-channel.mjs`），并注明需在仓库根执行——脚本按 `cwd` 定位 `logs/`、数据目录等。
2. **`references/` 必须被 `SKILL.md` 引用**：新增或保留 reference 文件时，SKILL.md 要写明「什么场景读哪个文件」，否则 Agent 不会读，文档即成孤儿。
3. **通道不重复实现**：平台适配器只写平台差异（触发方式、凭据、安装路径、`platform` 值），任务生命周期只在 `mtask-agent-dispatch` 里写一遍；新增平台只加适配器。
4. **过程产物不入库**：`skills/*.zip`、`tmp_*`、`__pycache__/`、探针脚本已在 `.gitignore` 中，本地出现即清理，不进版本库。
5. **文档与脚本同步**：`workbuddy-mtask-dgui` 与 `scripts/d-gui/d-channel.mjs` 是配对关系——脚本参数、默认值、状态取值（`finish --status` 只接受 `success|failed`）改动后必须回头核对本目录文档。
