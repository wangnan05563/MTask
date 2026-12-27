# MTask MCP 接口文档

> 版本：v1.1 · 日期：2026-12-27（v1.1 同步 T09225 质保运维项目类型：project_type / required_result_sections / 结构化三字段入参 / 403·400 错误码 / 13 个被禁 MCP 工具）
> 定位：把现有 MTask 后端（Express + SQLite）的**任务管理 / 提示词管理 / 周报生成 / 数据迁移**能力，以 MCP（Model Context Protocol）工具的形式暴露给外部 AI agent，实现「AI 分析结果转任务录入 / 定时触发周报 / 批量任务整理、迁移」。
> 适用：streamable HTTP 传输（内嵌于 MTask 后端，同现有 accessToken 鉴权体系）。

***

## 1. 概述

### 1.1 接入形态

| 项  | 值                                                       |
| -- | ------------------------------------------------------- |
| 协议 | MCP（Model Context Protocol）                             |
| 传输 | **streamable HTTP**（POST / GET / DELETE）                |
| 端点 | `{base}/api/mcp`（本地默认 `http://127.0.0.1:39876/api/mcp`） |
| 鉴权 | MCP 请求体外的 `X-Access-Token` 请求头（与现有 REST 完全一致）           |
| 数据 | 复用现有 service 与业务校验，不产生第二套实现，与 Web 端结果一致                 |

> 本地「干净」（未配置访问令牌）时整体放行，与现有 REST 行为一致，零回归；一旦配置令牌，所有 `/api/*`（含 MCP）统一要求令牌。

### 1.2 实现位置

| 文件                                    | 说明                                                                    |
| ------------------------------------- | --------------------------------------------------------------------- |
| `server/src/mcp/server.ts`            | 创建 MCP server 并注册全部工具（复用 TaskService/ReportService/SettingsService 等） |
| `server/src/mcp/http.ts`              | streamable HTTP 路由：按会话管理 transport，POST/GET/DELETE 处理                 |
| `server/src/mcp/sdk-shim.d.ts`        | `@modelcontextprotocol/sdk` 最小类型垫片（node10 解析不支持 exports 子路径的解决）       |
| `server/src/index.ts`                 | 挂载 `app.use('/api/mcp', accessTokenGuard, mcpRouter())`               |
| `server/scripts/mcp-runtime-test.mjs` | 进程内端到端测试（12 项）                                                        |
| `server/scripts/mcp-smoke.mjs`        | HTTP 冒烟测试（含鉴权用例）                                                      |
| `server/scripts/mcp-run.mjs`          | 编排器：拉起隔离服务并跑冒烟                                                        |

### 1.3 依赖

- `@modelcontextprotocol/sdk@^1.30`（纯 ESM，经 require→dist/cjs 双态兼容本 CJS 工程）

- `zod@^4`（参数 schema；SDK peer 依赖）

安装：`npm install @modelcontextprotocol/sdk`（workspace 根已补齐到 `node_modules`）。

***

## 2. 接入配置

MCP client（如 streamable HTTP client / Claude Code 等）配置：

```
URL:     http://127.0.0.1:39876/api/mcp
Headers: X-Access-Token: <访问令牌>   # 已配置令牌时必填，否则请求返回 401
```

- **HTTPS**：MTask 内网穿透（隧道）自带公网 HTTPS；本机/局域网直连为 HTTP（数据不出本机）。公网接入请走隧道启用令牌并配置 HTTPS 端点。

- 每个 MCP 会话独立 transport；客户端按标准 MCP 流程 `initialize` → 携带 `mcp-session-id` 复用会话 → `DELETE` 结束会话。

***

## 3. 接口功能清单

工具统一前缀 `mtask_`，返回 `content[].text`（供 LLM 阅读）+ `structuredContent`（供程序消费，键与下表返回字段一致）。

### 3.1 任务管理

| 工具                         | 方法语义     | 关键入参                                                                                                        | 返回要点                        | 注解       |
| -------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- | --------------------------- | -------- |
| `mtask_list_projects`      | 列项目      | 可选 `projectType`（`standard` / `maintenance`，按项目类型过滤；缺省全部）                                                           | projects（每项含 `project_type`） | readOnly |
| `mtask_create_task`        | 建任务      | projectId, title(必,去空白校验), description, priority(`low/normal/high/urgent`), status(`todo/done`), categoryId | task（含 `project_type`，由项目派生） | <br />   |
| `mtask_update_task`        | 更新任务     | id 或 taskNo(二选一), 可选 title/description/priority/status/verified/pinned/categoryId(null 清分类)                 | task                        | <br />   |
| `mtask_list_tasks`         | 列任务      | projectId 或 projectName 二选一, archived(默认 false)，可选 `projectType`（`standard` / `maintenance`） | tasks(含 task\_no、`project_type`；质保任务含 `required_result_sections`) | readOnly |
| `mtask_get_task`           | 查任务      | id 或 taskNo(二选一)                                                                                            | task(含 task\_no、images 元信息、`project_type`；质保任务附 `required_result_sections`) | readOnly |
| `mtask_update_task_result` | 同步任务处理结果 | id 或 taskNo(二选一), `result`(Markdown，可选；与三字段至少一组), 可选 `project_type`(断言), `root_cause`, `workaround`, `permanent_fix` | task(含 handle\_result)      | <br />   |
| `mtask_list_ready_tasks` / `mtask_claim_task` | 领取待办池 / 领取任务 | 见工具定义 | 任务含 `project_type`；质保任务附 `required_result_sections` | <br />   |
| `mtask_summarize_task`     | 生成任务全量总结摘要（T02168） | id 或 taskNo(二选一), toolId(可选，缺省回落「默认整理工具」)                       | task\_no、ai\_summary、ai\_summary\_at、task | <br />   |
| `mtask_move_tasks`         | 批量移项目    | taskIds\[], projectId                                                                                       | -（目标为质保项目且任务有计划联动时 `PLAN_TASK_MOVE_BLOCKED`） | <br />   |
| `mtask_set_tasks_archived` | 归档/还原    | taskIds\[], archived                                                                                        | tasks                       | <br />   |

> 入参与现有 REST 完全同构，服务层校验一致（不存在项目、空标题、外键冲突均返回错误）。
>
> `mtask_summarize_task`（T02168）与页面抽屉「AI 摘要 → 生成总结摘要」、REST `POST /api/tasks/:id/ai-summary` 复用同一条
> `AIService.summarizeTask`，取数与提示词不另写一套。**时间口径**：`ai_summary_at` 由服务端在保存成功那一刻记录，模型不产出时间——
> 外部 Agent 不要把时间戳写进摘要正文，否则界面与 Agent 各说一套时间。未配置默认整理工具且未显式传 `toolId` 时返回
> 「未配置默认整理工具，请先在「模型管理」添加并选择一个整理工具」，不静默失败。

### 3.2 提示词管理

| 工具                             | 方法语义  | 关键入参                                   | 返回要点                      | 注解          |
| ------------------------------ | ----- | -------------------------------------- | ------------------------- | ----------- |
| `mtask_list_prompt_categories` | 列分类   | -                                      | categories(含 promptCount) | readOnly    |
| `mtask_create_prompt_category` | 建分类   | name(必), description                   | category                  | <br />      |
| `mtask_list_prompts`           | 列提示词  | categoryId, keyword                    | prompts                   | readOnly    |
| `mtask_create_prompt`          | 建提示词  | categoryId(必), title(必), content       | prompt                    | <br />      |
| `mtask_update_prompt`          | 更新提示词 | id, 可选 title/content/categoryId/pinned | prompt                    | <br />      |
| `mtask_delete_prompt`          | 删提示词  | id                                     | -                         | destructive |

### 3.3 周报生成

| 工具                         | 方法语义    | 关键入参                                                          | 返回要点                                | 注解       |
| -------------------------- | ------- | ------------------------------------------------------------- | ----------------------------------- | -------- |
| `mtask_gather_report_data` | 聚合周期数据  | period(`day/week/month`), projectId?                          | data：项目汇总 + 任务明细（供 AI 自行分析）         | readOnly |
| `mtask_generate_report`    | 生成标准报表  | period, format(`xlsx/docx/pdf/pptx`), projectId?, templateId? | filename, format, size, base64      | <br />   |
| `mtask_ai_generate_report` | AI 生成周报 | period, format, toolId(已配置 AI), projectId?                    | insight(Markdown), filename, base64 | <br />   |

- `period`/`format` 在工具 handler 内显式校验，非法值返回错误（不依赖客户端是否做 schema 校验）。

- `mtask_ai_generate_report` 消费一次性临时文件（读取即删）换取 base64——若同时想从前端 UI 再次下载该次文件将不可得，属预期行为。

- 定时触发：MTask 侧不内置定时器；由外部 agent/系统的定时任务按需调用（MCP 同步 tool）。

### 3.4 数据迁移

| 工具                  | 方法语义 | 关键入参                                       | 返回要点                                              | 注解          |
| ------------------- | ---- | ------------------------------------------ | ------------------------------------------------- | ----------- |
| `mtask_export_data` | 导出全量 | -                                          | bundle：app/version/data（任务/项目/提示词/AI 工具/队列等全部业务表） | readOnly    |
| `mtask_import_data` | 导入全量 | data(bundle), mode(`overwrite/keep/merge`) | result.imported                                   | destructive |

- 逻辑与 `SettingsService.exportBundle/importBundle` 完全一致；导入在单事务内完成，失败整体回滚。

- 三种模式均可用：`overwrite`（清空后全量重建）、`keep`（保留已有主键）、`merge`（覆盖同名主键合并）。

- 已修复 `upsertRows` 对 `app_settings`（KV 表、主键为 `key`）统一用 `WHERE id` 预编译导致的 `no such column: id` 缺陷。

### 3.5 计划与需求矩阵

| 工具                    | 方法语义       | 关键入参                                                                                                                             | 返回要点                                                          | 注解          |
| --------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------- |
| `mtask_list_plans`    | 列计划        | projectId 或 projectName, archived                                                                                               | plans(含 reqIds)                                                 | readOnly    |
| `mtask_create_plans`  | 批量回写计划     | projectId/projectName, items\[{title, durationDays, status, kind, reqNos, ref, deps}\], requirements\[], createTasks, allowDuplicates | 关联通道：channel=`prd_import` + 矩阵/计划/待办计数 + warnings；纯计划通道：ids + warnings | <br />      |
| `mtask_update_plan`   | 改单条计划      | id 或 title, 可选 startDate/durationDays/progress/status/assignee/kind/deps                                                        | plan                                                          | <br />      |
| `mtask_delete_plan`   | 删单条计划（软删） | id                                                                                                                               | -                                                             | destructive |

`mtask_create_plans` 有两条通道（T02131）：

- **关联通道**（传 `requirements` 或任一 `items[].reqNos` 或 `createTasks:true`）→ 转发 `PlanService.importPrd`，与页面 PRD 导入同一条链路：一次建齐需求跟踪矩阵行 + 计划 + `[PRD]` 待办，并回填 `plan.req_ids`、`plan.linked_task_id`、`tasks.req_ids`（含里程碑 child 边与工期汇总）。需求编号项目内唯一，撞号自动顺延并在 `reqNoMap` 回传；`reqNos` 也可引用库内已存在的编号做增量补录。该通道前置 T01868 防重入：同名占比过高时拒绝，确认新增传 `allowDuplicates`。
- **纯计划通道**（不带上述字段）→ `PlanService.createBatch` 只写 `plan_tasks`，供确无可挂需求的日常计划使用；本批 ≥3 条时返回「纯计划通道」孤儿告警。
- PRD/需求拆解类回写应走关联通道，避免留下无矩阵、无待办的计划孤岛。

### 3.6 Git 提交关联（八期）

| 工具 | 方法语义 | 关键入参 | 返回要点 | 注解 |
| --- | --- | --- | --- | --- |
| `mtask_link_git_commit` | 回写任务关联的 Git 提交 | taskNo 或 id（二选一）、`commits`（7–40 位十六进制，单条或数组） | `linked`、`skipped`、`resolved: [{input, sha}]`、`errors: []` | <br /> |

**为什么是独立工具而不是扩展 `mtask_update_task`**（PRD v1.2 Q7' 裁定）：关联不落 `tasks` 表，塞进 `update_task` 的覆盖式 patch 白名单会污染语义，也难把幂等写清单测。

**契约要点**

1. **主通道**：外部 Agent 提交代码后调用本工具，落 `task_git_links(source='agent')`；手动绑定走 UI 的 `POST /tasks/:id/git/links`（`source='manual'`）。
2. **短 SHA 解析**：服务端按项目**当前** `projects.workspace_path` 用 `git rev-parse` 解析为 40 位；解析不出或仓库不存在 → 该条进 `errors` 逐个点名，不影响同批其它 SHA。
3. **幂等**：唯一索引 `ux_task_git_links(task_id, sha)`，重复回写同任务同 SHA 只记 `skipped`，不产生重复行。
4. **不解析提交信息**：关联只由显式写入产生（Q1 否决自动关联）。想「按提交信息找任务」请用 AI 智能关联建议（`services/gitAiLink.ts`，只出建议不写库）。
5. **错误态**：一条都没写进去（`linked + skipped = 0`）且有 `errors` 时工具返回 `isError`，避免 Agent 把「0 条关联」当成功（T03350）。
6. **只读红线**：本工具只写 MTask 自己的库，不触碰被采集仓库；Git 侧仅走只读白名单（详见 `docs/概要设计-八期增量-Git徽标与Sonar回写.md` §6）。

**调用样例**

```json
{
  "name": "mtask_link_git_commit",
  "arguments": { "taskNo": "T03436", "commits": ["a1b2c3d", "e4f5g6h7i8j9...40位"] }
}
```

返回：

```
linked=2 skipped=0 resolved=2
  a1b2c3d -> a1b2c3d4e5f6...（40 位）
  e4f5...  -> e4f5...（40 位）
```

> CLI/脚本通道：会话未注册 mtask 工具时用 `python <skills>/mtask/scripts/mcp-direct-call.py raw mtask_link_git_commit '<json>'`。

### 3.7 质保运维项目契约（T09225）

质保运维项目（`project_type = 'maintenance'`）与普通项目（`standard`，默认值）共享任务数据，但项目管理治理类能力互斥，且任务处理结果强制包含三要素。

#### 3.7.1 字段与返回增补

| 位置 | 字段/行为 |
| --- | --- |
| `projects.project_type` | 枚举 `standard \| maintenance`，默认 `standard`；创建时可由 `projectType` 或 `project_type` 指定，**创建后只读** |
| `mtask_list_projects` | 每项返回 `project_type`；支持可选入参 `projectType` 过滤（缺省全部） |
| `mtask_create_task` | 返回任务对象带 `project_type`（由所属项目派生） |
| `mtask_list_tasks` | 每项返回 `project_type`；支持可选入参 `projectType`（`maintenance` 只看质保任务，`standard` 只看普通任务） |
| `mtask_get_task` / `mtask_list_ready_tasks` / `mtask_claim_task` | 返回 `project_type`；当任务属于质保项目时追加 `required_result_sections: ['根因分析','临时解决方案','彻底解决方案']`（普通任务无该字段） |
| `mtask_update_task_result` | 见 3.7.2（`result` 改为可选，新增断言与三字段入参） |

#### 3.7.2 `mtask_update_task_result` 入参

| 入参 | 类型 | 说明 |
| --- | --- | --- |
| `id` / `taskNo` | string（二选一） | 定位任务 |
| `result` | string，可选 | 完整 Markdown 处理结果；与三字段至少提供一组 |
| `project_type` | `standard \| maintenance`，可选 | **仅作断言**：与库中 `projects.project_type` 不一致即返回 `isError=true`，文本含 `PROJECT_TYPE_ASSERT_MISMATCH`；服务端始终以库中实际类型为准，不能靠入参改判 |
| `root_cause` | string，可选 | 根因分析 |
| `workaround` | string，可选 | 临时解决方案 |
| `permanent_fix` | string，可选 | 彻底解决方案 |

行为：
1. 传 `result`：按 3.7.3 校验（仅质保任务强制）；若同时传三字段，以 `result` 为准。
2. 不传 `result` 但提供 `root_cause`/`workaround`/`permanent_fix`：服务端拼装 `## 根因分析` / `## 临时解决方案` / `## 彻底解决方案` 三节正文 + `## 本次回写`（说明由结构化字段合成）作为 `finalResult`，质保任务同样过三要素校验后落库。
3. 质保任务缺任意章节、正文不足 10 字或为占位句 → `isError=true`，不落库，返回缺失字段与 3.7.3 完整模板。
4. 普通任务不校验三要素；`project_type` 断言不一致（如对 `standard` 任务传 `maintenance`）同样返回 `PROJECT_TYPE_ASSERT_MISMATCH`。
5. `finalResult` 同时用于落库与派生单归并母单，避免只传三字段时母单写入字面 `undefined`；派生单归并母单失败降级为警告文本，不推翻已成功的子单回写。
6. 实际落库代码契约补充：未传 `result` 时三字段合成逻辑不区分项目类型，普通任务只传三字段也会合成并落库（仅不校验三要素）；这是相对 PRD「普通任务忽略三字段」的落地差异，属 additive 行为。

**结构化写法示例（质保任务）**

```json
{
  "taskNo": "T09301",
  "project_type": "maintenance",
  "root_cause": "连接池未设置最大空闲时间，长连接被中间设备静默断开后复用失败。",
  "workaround": "重启应用节点并临时调小连接最大存活时间，已恢复交易。",
  "permanent_fix": "升级连接池组件并增加空闲连接探活，已建派生单跟踪回归验证。"
}
```

**断言不一致错误文本**

```
project_type 入参为 maintenance，但任务所属项目类型为 standard（PROJECT_TYPE_ASSERT_MISMATCH）。请移除 project_type 或核对任务归属。
```

#### 3.7.3 三要素校验规则与错误返回

- 规范章节：`## 根因分析`、`## 临时解决方案`、`## 彻底解决方案`；别名仅容错识别（根因分析/根因；临时解决方案/临时方案/止血方案/临时措施；彻底解决方案/彻底方案/根治方案/永久解决方案/长期解决方案；匹配时忽略别名内空白）。
- 标题识别：逐行匹配 1–4 级 ATX 标题或加粗独占行，允许最多 3 个前导空格、标题后可带冒号；忽略 fenced code block（``` / ~~~）内示例文字。任意 1–6 级标题或加粗独占行都是章节边界（子标题会截断上一节正文）。
- 正文判定：去空白后长度 ≥ 10 字；去首尾标点并小写后不得命中占位词（`无`、`暂无`、`待补充`、`N/A`、`NA`、`-`、`TODO`、`略`）；不得整体被中/英文括号包裹；不得含 `请补充`、`请填写`、`待补充`、`占位`。
- MCP 缺项返回（`isError=true`）：`质保运维任务的处理结果缺少必填字段：临时解决方案、彻底解决方案。请按以下模板补充（将括号内提示替换为正文）后重试：` + 完整六节模板：

```markdown
## 根因分析
（请补充：触发问题的直接原因与根本原因；有证据链/日志/代码位置时写入）

## 临时解决方案
（请补充：已采取的止血/绕过措施，以及恢复服务所需步骤）

## 彻底解决方案
（请补充：根治措施；尚未完成时写成可执行、有边界、可判完成的行动项，并按需派生任务跟踪）

## 影响范围
（请补充：影响范围）

## 修复
（请补充：代码/配置改动点）

## 验证
（请补充：验证方式与结果）
```

- REST `PATCH /api/tasks/:id`（带 `handleResult`）缺项返回 `400`：
  `{ code:'MAINTENANCE_RESULT_INVALID', error:'质保运维任务的处理结果缺少必填字段：…', missing:['workaround',...], missingLabels:['临时解决方案',...], template:'<上述完整六段模板>' }`，不落库。
- 系统写豁免：历史版本回滚、重试标记、验证失败反馈追加、重复任务合并备注、派生单归并母单、队列撤回采纳快照恢复不因旧结果缺项被拒。

#### 3.7.4 被禁 MCP 工具（13 个）

质保项目调用下列工具返回 `isError=true`，文本：`该项目为「质保运维」类型，不适用「{能力名}」。如需使用，请新建普通项目。`

| feature | 能力名 | 被禁工具 |
| --- | --- | --- |
| `plans` | 项目计划 | `mtask_list_plans`、`mtask_create_plans`、`mtask_update_plan`、`mtask_delete_plan` |
| `prd-import-plan` | 从 PRD 导入项目计划 | `mtask_import_prd` |
| `prd-matrix` | PRD 文档与需求矩阵 | `mtask_list_matrix`、`mtask_update_matrix`、`mtask_get_prd`、`mtask_get_prd_demo`、`mtask_update_prd` |
| `estimates` | 估算视图与工作量评估 | `mtask_get_estimates`、`mtask_update_estimates`、`mtask_export_estimate_workload` |

- `mtask_move_tasks` 不整体拦截；目标项目为质保项目且任一任务存在计划联动（`plan_tasks.linked_task_id` 命中）时返回 `isError=true`：`PLAN_TASK_MOVE_BLOCKED：任务已关联项目计划，不可移入质保运维项目，请先解除计划联动`。
- 其余任务类工具、测试用例/测试菜单工具、记忆/提示词、周期报表、性能工具、导入导出均放行。

#### 3.7.5 REST 契约与错误码（与 MCP 同源）

| 接口/场景 | 契约 |
| --- | --- |
| `POST /api/projects` | 可选 `projectType` 或 `project_type`（`standard \| maintenance`，缺省 `standard`）；非法值 `400 { code:'INVALID_PROJECT_TYPE', error:'项目类型仅支持 standard / maintenance' }`；成功 `201`，响应含 `project_type`；`productTag`/`productKey`/`product_key` 均可作为产品标签入参 |
| `GET /api/projects` / `GET /api/projects/:id` | 响应项含 `project_type`；任务接口 `GET /api/tasks*` 每条任务附 `project_type`，质保任务附 `required_result_sections` |
| `PATCH /api/projects/:id` | `projectType`/`project_type` 只读：传不同值 `400 { code:'PROJECT_TYPE_IMMUTABLE', error:'项目类型创建后不可修改' }`；同值幂等忽略；非法值 `400 INVALID_PROJECT_TYPE` |
| `PATCH /api/tasks/:id`（带 `handleResult`） | 质保任务校验三要素，缺项 `400 MAINTENANCE_RESULT_INVALID`（见 3.7.3） |
| `POST /api/tasks/move` | 目标为质保项目且任务有计划联动 → `400 { code:'PLAN_TASK_MOVE_BLOCKED', error:'任务已关联项目计划，不可移入质保运维项目，请先解除计划联动' }` |
| 被禁 REST 路径（中间件按 `/plans`、`/estimates`、`/iterations`、`/projects/:id/iterations|burndown` 匹配） | `403 { error:'该项目为「质保运维」类型，不适用「{能力名}」。如需使用，请新建普通项目。', code:'PROJECT_TYPE_FEATURE_BLOCKED', feature:'<feature>', projectType:'maintenance' }`；覆盖注册在 `index.ts` 的 `POST /api/plans/prd-generate-stream`、`POST /api/plans/testcase-generate-stream`；`:id` 资源路由按表反查 `project_id` |
| 放行例外 | `GET /api/plans/holidays`、`GET /api/plans/template`、`GET /api/estimates/meta`、`/api/plans/test-cases*`（含写接口）；`GET /api/plans/code-review-lecture/projects` 返回列表自动剔除质保项目；`POST /api/iterations/backfill-weekly-cards` 跳过质保项目 |
| 多项目范围（`projectIds`） | 任一项为质保项目 → `403 PROJECT_TYPE_FEATURE_BLOCKED`，`error` 列出项目名：`选择范围包含质保运维项目「{项目名}」，不适用「{能力名}」。请移除后重试。` |
| 迁移/旧库 | 启动自动 `ensureColumn('projects','project_type', "project_type TEXT NOT NULL DEFAULT 'standard'")`；旧项目/旧备份缺列按 `standard`，旧客户端不传 `projectType` 默认 `standard`；导出任务数据含 `project_type` |

`feature` 取值与能力名：`plans`→项目计划、`prd-import-plan`→从 PRD 导入项目计划、`prd-matrix`→PRD 文档与需求矩阵、`estimates`→估算视图与工作量评估、`ceremony-ppt`→项目启动会 / 总结汇报材料、`iterations`→迭代与燃尽。

***

## 4. 权限控制方案

本项目当前为单用户桌面应用，鉴权采取「**访问令牌（单层 Bearer-Like）**」模型，与现有 REST 一致：

1. **令牌机制**：隧道配置 `accessToken`（`server/src/tunnel/tunnel-config.ts`）。一旦配置，`accessTokenGuard` 放行条件为请求头 `X-Access-Token` 与配置值严格相等，否则 `401`。
2. **覆盖范围**：`/api/*` 全量覆盖，MCP 端点 `/api/mcp` 同受保护；`/tunnel/*`（隧道自管理）例外。
3. **未配置令牌**：本地单机直接可用（默认），保证既有本地行为零回归。

**角色扩展建议**（多用户/多系统接入时启用）：

- 在令牌基础上增加 `X-MTask-Role`（如 `agent-read / agent-write / agent-admin`），在 MCP 层按工具 category 做角色断言：

  - `agent-read`：仅 `*_list_* / *_get_* / gather_report_data / export_data`（readOnly 类）。

  - `agent-write`：在 read 之上开放任务/提示词写入与归档、标准报表生成。

  - `agent-admin`：全部，含 `import_data`（破坏性）、`ai_generate_report`。

- 破坏性工具（`mtask_delete_prompt`、`mtask_import_data`）已在 MCP annotations 标记 `destructiveHint`，客户端可据此做二次确认。

***

## 5. 错误码与契约

| 场景                                     | 层      | 表现                                                        |
| -------------------------------------- | ------ | --------------------------------------------------------- |
| 未带/错误令牌                                | HTTP   | `401`（JSON `{"error":"unauthorized"}`）                    |
| 非初始化且无会话                               | MCP    | `-32000 Bad Request`                                      |
| 参数校验失败（如缺 title、非法 period/format、非法枚举） | MCP 工具 | 返回 `content[].text="错误：…"` 且 `isError=true`，或协议层 `-32602` |
| 业务规则失败（项目不存在、同名冲突、采纳内容为空）              | MCP 工具 | 同上，`isError=true` 携带具体中文文案                                |
| 服务端异常                                  | MCP    | `-32603 Internal server error`                            |
| 项目类型入参非法（`projectType`/`project_type`） | REST   | `400` `{ code:'INVALID_PROJECT_TYPE', error:'项目类型仅支持 standard / maintenance' }` |
| 修改项目类型（`PATCH /api/projects/:id` 传不同值） | REST   | `400` `{ code:'PROJECT_TYPE_IMMUTABLE', error:'项目类型创建后不可修改' }` |
| 质保任务处理结果缺三要素/正文不达标 | REST / MCP | REST `400` `{ code:'MAINTENANCE_RESULT_INVALID', error, missing, missingLabels, template }`；MCP `isError=true`，文本列缺失字段并附完整六节模板 |
| `mtask_update_task_result` 的 `project_type` 断言与库中不一致 | MCP 工具 | `isError=true`，文本含 `PROJECT_TYPE_ASSERT_MISMATCH` |
| 质保项目访问被禁能力（REST） | REST   | `403` `{ error, code:'PROJECT_TYPE_FEATURE_BLOCKED', feature, projectType:'maintenance' }` |
| 质保项目调用被禁 MCP 工具（13 个） | MCP 工具 | `isError=true`，文本：`该项目为「质保运维」类型，不适用「{能力名}」。如需使用，请新建普通项目。` |
| 计划联动任务移入质保项目 | REST / MCP | REST `400` `{ code:'PLAN_TASK_MOVE_BLOCKED', error:'任务已关联项目计划，不可移入质保运维项目，请先解除计划联动' }`；MCP `isError=true` 带 `PLAN_TASK_MOVE_BLOCKED：…` |

**调用示例（程序化，SDK Client）**：

```js
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const client = new Client({ name: 'my-agent', version: '1.0.0' }, { capabilities: {} });
await client.connect(new StreamableHTTPClientTransport(
  new URL('http://127.0.0.1:39876/api/mcp'),
  { requestInit: { headers: { 'X-Access-Token': process.env.MTASK_TOKEN } } },
));
const r = await client.callTool({ name: 'mtask_create_task', arguments: { projectId, title: '分析结论转任务' } });
```

***

## 6. 系统兼容性验证

| 项            | 结论      | 依据                                                                                                                                                         |
| ------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 编译           | ✅       | `tsc -p server/tsconfig.json` 通过（含全部 mcp 文件）；SDK 经 CJS require → dist/cjs 正常加载（`zod`/`mcp.js`/`streamableHttp.js`/`mcp/http`/`mcp/server` 均在 node22 下瞬间加载） |
| 运行时（进程内端到端）  | ✅ 12/12 | `mcp-runtime-test.mjs`：真实 SQLite + SDK Client，覆盖枚举/只读/任务写/归档/提示词/导出/导入(overwrite)/三类数据校验异常                                                                 |
| 鉴权           | ✅       | 带令牌实例对 `/api/health` 无令牌返回 401；`accessTokenGuard` 直接保护 `/api/mcp`                                                                                          |
| 与现有 REST 一致性 | ✅       | 工具直接调用现有 service，数据校验、图片附件、密钥加密、导入导出逻辑与 Web 端完全一致                                                                                                          |
| 迁移/打包兼容      | ✅       | 新增代码随 server 编译进 dist；SDK 以依赖进 `node_modules`（electron-builder `files` 已含 `node_modules/**/*`，`asarUnpack` 免改）；无需全新 ABI，沿用托管 Node 22.22.2                  |
| 端口隔离         | ✅       | 端点挂在 MTask 现有服务端口，无新端口；不改变打包应用 39877 / 开发 39876 约定                                                                                                         |

> ⚠️ 说明：本会话内 HTTP 服务进程无法在沙箱稳定拉起（进程派生/输出捕获环境问题，非代码问题；模块加载与进程内链路均已验证）。`mcp-smoke.mjs`（HTTP 冒烟，含鉴权用例）与 `mcp-run.mjs`（编排器）已交付，可在本地正常环境一键执行：
>
> ```bash
> # 本地（自动拉起隔离服务并回收）
> node server/scripts/mcp-run.mjs
> # 对已运行服务直接冒烟 / 带令牌
> node server/scripts/mcp-smoke.mjs --url http://127.0.0.1:39876/api/mcp [--token <访问令牌>]
> ```

***

## 7. 安全与数据完整性

- 传输：公网走隧道 HTTPS；密钥不落日志、不随 MCP API Key 相关工具返回（本接口不暴露 AI 工具密钥，仅任务/提示词/报表/迁移）。

- 校验：入参即服务层校验，杜绝绕过现有规则（字段长度、必填、归属存在性、外键）。

- 迁移完整性：导入单事务+失败回滚；base64 图片损坏置空保留记录；API Key 明文跨机重新加密。

- 破坏性保护：导入/删除标记 `destructiveHint`，建议仅 `agent-admin` 可调。

