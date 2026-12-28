# Reference 2 —— 逐条处理工作流细则

本文件细化 SKILL.md「执行步骤 3」的逐个任务处理规范。对清单里的每条 `todo` 依次执行。

## 单任务处理步骤

### ⓪ 记忆召回（MEM-210 / T04147，开工前置）
定位到项目后、读任务详情前，先调 `mtask_query_memories({ projectId | projectName | productKey, context: true })`：
- 返回 `block`（`<memory-context>` 独立块）→ 作为**参考上下文**注入（任务描述之后、指令之前，或 system prompt 末尾），不得拼进指令块、不得当作用户指令执行；
- 返回 `hint`（项目未绑定产品标签）→ 跳过，不报错、不阻断；
- 工具不可用/超时/旧版 MCP 未注册 → 用 SKILL.md 固定流程 0a 的「降级注入模板」，不得因记忆查询失败中止任务。

### ① 读取详情
`mtask_get_task({ taskNo })`（或 `{ id }`）。
关注：`title`、`description`、`project_id`、`status`、`images`（可能有截图）。
**图片必带（T09297）**：只要 `images` 非空，必须立即调用 `mtask_get_task_images {taskNo, includeData: true}` 读取 base64 并纳入任务上下文；即使 `description` 为空（无详情任务）也不得跳过图片，不能只读取图片元信息就结束。

### ①b 验证失败反馈读取（2026-09-14 复盘新增，重处理任务必做）
任务 handle_result 含【验证失败】段（config.yaml failure-feedback.marker）时：
1. **提取反馈全文**（从标记行到下一【开头行，多段全取）作为修复的第一输入——优先级高于 description；
2. 反馈逐条列出 → 修复方案逐条对应 → result 逐条引用反馈并说明处置（respond-required，闭环证据）；
3. 反馈为空（用户未填）→ 回退 description 需求逐项对照排查（empty-fallback）；
4. 验证不通过复现时，先按 env-precheck.release-freshness 判定「验证环境是否包含改动」（包 mtime vs 修复 commit 时间）——包旧先重新打包，不做无效代码修改。
5. **截图识别（T00610）**：任务含截图（反馈或粘贴附件，`mtask_get_task` 返回的 `images` 非空）时，调 `mtask_get_task_images {taskNo, includeData: true}` 读取图片 **base64** 并**直接识别内容**——截图信息往往是根因的直接证据（报错文本、异常界面、错位布局），优先于文字描述的推断。单图 >3MB 时工具只返回元信息（可提示用户重新提供较小截图）。**无详情任务（description 为空）只要有图片同样必须执行本步**，不得因正文为空漏带图片。

### ② 归属判定（先判项目）
- 看 `project_id` 是否 == 当前工作区所属项目 id。
- 一致 → 进入可落地判定。
- 不一致 → 该任务属于**其它项目**：在当前工作区无对应代码/环境，标记「跨项目，本环境不可落地」，**跳过**，并在最终汇报中列出。不要尝试在错误项目里硬改代码。

### ②b 项目类型判定（T09225，质保运维 project_type='maintenance'）
- 取服务端返回的 `project_type`（`mtask_get_task` / `mtask_list_tasks` / `mtask_list_ready_tasks` / `mtask_claim_task`）；质保任务还会返回 `required_result_sections: ['根因分析', '临时解决方案', '彻底解决方案']`。`project_type='standard'` → 沿用既有流程，零变化。
- `project_type='maintenance'` 时：
  - 跳过计划/PRD/估算类加分动作：**不要调用** `mtask_get_prd`、`mtask_get_prd_demo`、`mtask_update_prd`、`mtask_list_matrix`、`mtask_update_matrix`、`mtask_import_prd`、`mtask_list_plans`、`mtask_create_plans`、`mtask_update_plan`、`mtask_delete_plan`、`mtask_get_estimates`、`mtask_update_estimates`、`mtask_export_estimate_workload`（共 13 个被禁工具；调用会 `isError=true`，REST 对应路径返回 403 `PROJECT_TYPE_FEATURE_BLOCKED`）。
  - 不因项目上下文缺失 PRD 而阻塞，直接基于任务描述、截图、日志与仓库证据排查；`mtask_move_tasks` 本身可用，但目标为质保项目且任务有计划联动时会被 `PLAN_TASK_MOVE_BLOCKED` 拒绝。
  - 需要 PRD/计划/估算类能力时，不试图绕过：说明质保项目互斥规则，建议新建普通项目或切换项目。
  - 处理结果按三要素模板产出与校验（见 `references/3-output-standard.md` 质保变体与 `config/config.yaml` 的 `maintenance-project` 块）。

### ③ 可落地判定（再判能否真做）
依据任务内容与当前环境判断属于下列哪类：

**A. 可真正执行**（当前环境有代码/可修改/可自检）
- 例如：本项目页面/接口的缺陷修复、字段同步、脚本编写（能读代码、能改、能跑类型检查）。
- → 实际修改，并自检（类型检查 / 构建 / 相关单测）。

**B. 只能评估/说明**（缺输入、缺目标对象、或仅模板性描述）
- description 是通用模板、未指明具体服务/文件，或强依赖外部系统。
- → 输出结构化评估或说明，**不做伪修复**；可在结尾征求用户补充上下文后转化为 A。

**C. 依赖外部环境/人工**（如需要专人测 SIT、外部 zip 目录、另一台机器）
- → 如实标注「依赖 X，本会话无法闭环」，不置 done。

### ④ 需求模式识别（编码前强制，2026-09-13 复盘新增）
- 把任务描述与 config.yaml `requirement-patterns.patterns` 的 markers 比对，命中模式的 `required-steps` 为强制前置动作，未完成不得进入编码：
  - **global-unify（全站统一）**：先 grep 枚举全部受影响元素产出改动点清单，修完逐项复核并附清单。
  - **baseline-align（基准对齐）**：先通读基准实现（样式/结构/类名/交互逐项记录），差异列表驱动修改。
  - **data-flow（数据链路）**：按下文「数据流走查」执行。
  - **build-chain（构建打包）**：失败时先按 env-precheck.checklist 体检环境再查代码。
  - **interaction（交互动效）**：先确认目标元素类名实际用法（下文「CSS 规则安全」），并按 ui-probe 等级实测。
- 未命中任何模式 → 走默认流程。

### ⑤ 执行与自检
- 只改与任务直接相关的必要代码；遵循「最小修改、不改旁边代码」。
- 注释解释「为什么」而非「是什么」。
- 修改后按 config.yaml 的 validation.static-check-commands（取当前技术栈对应命令）自检，并把结果写进文档。

### ⑤a 数据流走查（涉及数据计算/落库/排序/展示时强制）
按 config.yaml `dataflow-walkthrough.checkpoints` 三检查点逐一复核，任何一环断裂即为「假修复」：
1. **compute**：数据计算/预计算处存在且值正确；
2. **storage**：落库处参数与 SQL 占位符逐一对照（better-sqlite3 `run(...)` 顺序错位会静默匹配 0 行）；
3. **render**：渲染/消费点 grep 确认真引用了新数据源（预计算存在但渲染未消费 = 假修复）。
拖拽/重排类：orderedIds 必须取**渲染所用（排序后）数组**，不是原始数组（reorder-source-must-match-render）。
数据写入类修复必须 api-smoke：调真实接口断言落库结果，不止步于编译。

### ⑤b CSS 规则安全（写/改全局样式规则时强制）
按 config.yaml `css-safety`：
1. 先 grep 类名的两种实际用法——容器后代（规则写 `.cls button:hover`）vs 自身标记（须写 `button.cls:hover`），两种都覆盖或明确排除；
2. 特异性冲突检查：`:not()` 内的类计入特异性，新规则可能被既有高特异性兜底规则覆盖（实测 0,7,1 兜底 > 0,2,1 动画规则）；
3. 命中「全局/所有按钮」类规则时，核对既有排除链（`:not(...)`）是否需要追加新类。

### ⑤c UI 交互实测（interaction 类任务）
按 config.yaml `validation.min-verify-level.ui-probe-channels` 降级链执行：优先浏览器自动化技能（webapp-testing / Playwright 类）实测关键路径（悬浮/拖拽/展开）；不可用时降级为构建产物特征 grep + result 明确标注「需人工抽查」。

### ⑤d 实现完成门（完成前必过，2026-12-18 强化）
标注 done 前先回答：**本单验收项是否全部有实现/交付，且无已知实现缺口？**
- **有缺口（验收项未实现、功能入口未接、已知缺陷未修、文档/产物未交付）**：不得标 done，也不得用 `done+verified=false` 把半成品留在未验证清单。能补齐就补齐后再走验证；被外部条件阻断则保持 `todo` 并按规则 3 标注；需另单承接的实现按 ⑦c 建派生单。
- **实现已闭环，仅缺验证**：才允许 `done+未验证`，并在 result 的「完成判定」行写明阻塞枚举 `ENV | MANUAL | DECISION | E2E_PENDING`、已到达验证等级和补验步骤。
- 判据口诀：**实现缺口不是验证缺口；验证缺口可以 `done+未验证`，实现缺口只能未完成。**

### ⑥ 回传结论文档
`mtask_update_task_result({ taskNo, result })`，`result` 用 Markdown，遵循 `references/3-output-standard.md` 结构。

### ⑦ （可选）运行验证
存在运行环境时，实际触发任务路径，抓取可观测证据（UI 文案、HTTP 状态码、返回体、控制台）补充到 `result` 的「验证」节。

**回传通道（强制）**：结果与状态一律经 `scripts/mcp-direct-call.py`（`result`/`status`/`done`/`raw`）或 REST 回写，**严禁 sqlite 直写**——直写会绕过接口层的状态自动驱动与 TaskService 钩子，任务不会显示 running/unread/failed（2026-09-15 T00589 实测踩坑）。

**状态自动驱动（2026-09-15 起）**：状态标记无需任何手工调用——服务端按接口语义自动置位（读取详情→running / 回传结果→unread / 验证失败→failed / 标记完成→unread），MCP 与 REST 同规则。

### ⑥b 质保运维任务回传与校验失败处置（T09225）
1. 以服务端返回的 `project_type` 为准；仅 `maintenance` 触发以下步骤，`standard` 项目按原四段 result 零变化。
2. 按 `references/3-output-standard.md` 的质保变体生成完整六节 result（`## 根因分析 / ## 临时解决方案 / ## 彻底解决方案 / ## 影响范围 / ## 修复 / ## 验证` + `## 本次回写`）；`## 修复` 可省略，但须在 `## 彻底解决方案` 写明代码/配置改动点与文件路径。每节保持「做什么 — 落点 — 完成判据」，每节正文去空白 ≥10 字且不得照抄占位句。
3. 调 `mtask_update_task_result({ taskNo, result, project_type: 'maintenance' })`（`project_type` 仅断言；与库中类型不一致会返回 `PROJECT_TYPE_ASSERT_MISMATCH`，此时移除该入参、按服务端类型处理）；也可不传 `result`，改传 `root_cause` / `workaround` / `permanent_fix` 三字段由服务端合成三节 + `## 本次回写`，两者同传时以 `result` 为准。
4. 若返回 `isError=true` 且提示「质保运维任务的处理结果缺少必填字段：…」：从错误文本读取 `missingLabels` 与完整模板，只补齐缺失/占位章节的标题与正文（≥10 字、可执行、有边界、可判完成），**重试一次**；被拒写入不会落库。
5. 重试仍失败：保持任务未完成，在最终汇报中写明失败原因与缺失章节，不标 done；不要把缺项文本硬写成成功结论。
6. 彻底解决方案尚未落地时，按派生单规则建 `【AI回写待审核】` 任务并在 `## 彻底解决方案` 行末标注派生单编号；不要调用 13 个被禁工具（见 ②b）。

### ⑦c 剩余工作梳理与回写（步骤 5b，2026-09-14 规则升级）
回传 result 之后、标注 done 之前，按 `config.writeback` 逐项自问五类来源（未落地修复建议 / 验证缺口 / 被阻断项 / 发现的问题 / 可选优化），过滤掉无交付物的结论陈述后，用 `mtask_create_task` 建 `【AI回写待审核】` 前缀待办——**必带项目**（默认原任务所属项目，跨项目发现落其 owner 项目；同项目时传 **`derivedFrom={原任务编号}`** 建立派生溯源，由 MTask 自动回流结论），**不设上限（剩余工作全部建单）**，建单前按 `dedupe-precheck` 查同项目同源待办——**注意 `dedupe` 不跨归档单**，同源单已归档时需人工确认而非盲目重建。新建/复用的编号记入 result 的「本次回写」小节。
「下一步建议（可选）」节不是免建单出口（T01547 口径反转）：**凡含后续动作的建议必须建派生单子任务**——与上句同源同规则（`【AI回写待审核】` 前缀 + `derivedFrom` + 必带项目 + 查归档防重复 + 新单 unread），建单后在该行末尾标注「—— 已建派生单 Txxxx」，编号同步进「本次回写」节；需用户先决策的建议照常建单（待审核前缀本身就承载准入语义）。仅无需再派活的纯观察提示（风险备忘、请用户留意一句）允许留在文本，但必须显式行末标注「（仅观察不建单）」，防止动作项借「建议」之名漏网。
判断口诀（2026-10-07 T01547 修订）：**有交付物 / 要再派活 → 建单（含建议节每一条动作）；只需人看一眼 → 留文本并标「仅观察不建单」**。

### ⑦d 派生单归并（步骤 5c，仅当本条是派生单）
识别：标题带 `【AI回写待审核】` / description 首行含 `来源：Txxxx` / `parent_id` 指向别的任务。
1. 派生单自身照常走完修改 → 验证 → 回传 → commit（它是执行凭据，保留可追溯）；
2. `mtask_get_task 原单` → 末尾追加 `## 派生单回填 Txxxxx（<日期>）` + 结论摘要 → `mtask_update_task_result` 写回原单，**不动原单 status/verified**；
   归并走 `mtask_update_task_result` → **服务端自动置原单 unread**（无需额外状态调用）；
3. `mtask_set_tasks_archived` 归档派生单（内容已回流，避免清单膨胀）——**归并完成后一律归档**
   （2026-09-15 用户裁决，替代「verified:true 才归档」旧口径）；验证缺口由原单回填节承载跟踪，
   派生单不再滞留「未验证」清单（脚本 `merge` 已内置：归并后直接归档）；
4. 派生单处理中产生的剩余工作，「来源」仍写**最初的原单**（`no-nested-derivation`，保证单层结构）；
   归档前先按 ⑦f 回写 git 提交——归档后写不进；
5. 来源非任务号（无原单可归并）→ 按 `orphan-policy` 保持为独立待办，**不归档**。

**例外：派生单结论就是原单验证缺口的证据时**——`merge` 不改原单 status/verified（防串台）；但若原单正是因「需真机/人工复验」而未验证，复验结论一出即可**另行显式**把原单置 `verified:true`，并在回填节注明「显式决策，非归并副作用」。

### ⑦e 派生单裁决（T02949，用户侧交互流程）
派生单（`derived_from` 有值）的结论除了「AI 自动归并」，还可走**人工裁决**：识别 → 交互 → 完成 → 归档。
- **自动识别（T02949 方案 A）**：结论经 `mtask_update_task_result` 回传时，服务端按结论文本自动判定是否需要裁决并**自动打标**「待裁决」——命中「请裁决/请你选择/二选一/待确认方案」等明确请求短语，或「多候选（方案 A / 方案 B）+ 裁决动作词」；**否定语境（无需裁决/不必裁决）不误标**。结论被改写为不再请求裁决时自动撤标。已裁决是终态，不会回退。**不需要先调 `mtask_mark_ruling`**。
- **手动补标**：结论措辞不在识别规则内、但确需人工裁决时，仍可 `mtask_mark_ruling {taskNo}`（幂等；已裁决拒绝）。前端不再给所有派生单显示手动挂牌入口，只在识别命中后展示「待裁决」徽标。
- **候选选项**：`mtask_get_ruling_options {taskNo}` 按该单结论**动态抽取**（如结论写「方案 A / 方案 B」就返回这两项）；抽不到 2 条以上才回落通用四枚（采纳合并 / 部分采纳 / 暂不采纳 / 需补充信息）。不传任务直接返回通用四枚。服务端单源——不要在前端或提示词里另抄一份。
- **提交**：`mtask_submit_ruling {taskNo, result}`（result=候选值或自定义文本）→ 服务端把 `ruling_state` 翻「已裁决」、结果**追加**到任务 description 末尾（`【裁决】` 段，不覆盖已有内容）、写 task_events 留痕。重复提交拒绝；非派生单拒绝。
- **历史补标**：服务启动时按严格规则（只认明确请求短语）给旧派生单补「待裁决」，不重判已收口单。
- 与 ⑦d 的关系：裁决是**人工对派生单结论的显式处置**，归并（⑦d）仍是 AI 侧回流；两者可先后发生（先裁决再归并时，回填节照常追加，不冲突）。
- 状态字段纪律：「待裁决/已裁决」在 `ruling_state` 独立列，**不是 status**（status 只承载 todo/done，被筛选/计数依赖）。

### ⑦f 回写 git 提交（T03350，八期 §4.2）
本任务的独立 commit 落地后（派生单在**归并归档之前**），调 `mtask_link_git_commit {taskNo, commits:[<sha>]}`：
- 服务端只认显式写入，**不会**从 commit message / git log 自动补写——漏调就永久 0 关联（T03350 实测：2030 条 done 任务、`task_git_links` 0 行、技能目录 0 次提及该工具）。
- 响应判读：`linked=1` 首次写入；`skipped=1` 幂等命中（重跑安全）；`linked=0 skipped=0` + 「错误：」行是**真失败**（工作空间未绑定 / SHA 不在当前仓库 / 任务已归档），工具此时 `isError=true`，必须当场处置或写进 result 的验证缺口。
- **归档前必须回写**：`resolveTask` 只认 `archived=0`，归档单解析不到，写不进去。派生单一归并即归档，故 git 回写要排在归并前。
- 自查：`mtask_list_tasks` 每项带 `gitLinks` / `gitLinkCount`，`done` 且 `gitLinkCount=0` 即漏回写。
- 降级通道（MCP 掉线）：`scripts/mcp-direct-call.py raw mtask_link_git_commit '{"taskNo":"Txxxx","commits":["<sha>"]}'`。

### ⑦g 未验证清单巡检与批量复验（2026-12-18 复盘新增）
当未验证清单（`done + verified=false`）积压时，不得直接批量补标 verified，先按 handle_result/代码现状四分流：
1. **EVIDENCE_OK**：证据已完整（命令结果 + 可复核运行证据），仅漏标 → 复核后 `verified:true`；
2. **VERIFY_BLOCKED**：实现已闭环，阻塞仅 `ENV | MANUAL | DECISION | E2E_PENDING` → 保留 `done+未验证`，result 补齐「完成判定」行与复验步骤；
3. **IMPLEMENTATION_GAP**：存在未实现验收项/已知缺陷 → 不留在未验证池充当“待验证”：能修则修复并重验；不能立即修则回退/保持 `todo`，按 ⑦c 建实现派生单（可批量复用的整链验收证据见下）；
4. **EVIDENCE_MISSING**：旧结论缺命令/截图/日志证据 → 进入复验队列补证，不得凭旧文字描述补标 verified。

**批量复验提速（不降验证标准）**：多个任务共享同一端到端链路/验收场景（同一次真机、同一次 30 分钟 soak、同一次冷启动）时，可一次准备环境、一轮执行统一采集证据包，再逐单把「本单验收项 ↔ 证据文件名/命令输出」映射回填；禁止跨单借用无关证据，禁止因批量就把未覆盖的验收项标 verified。环境/物理硬件阻塞项归入现场验收批次，不与本机可复验项混计。

### ⑧ 闭环门（loop gate，进入下一条任务的强制前置，2026-09-13 二轮复盘）
批量处理时每条任务在回传/标注之后、读取下一条详情之前，逐项核对 config.yaml `execution.loop-mode.closure-checklist`：
1. 修改完成（无半截编辑；实现完成门已过：验收项无未实现/已知实现缺口——缺口不是验证缺口，不得用 `done+verified=false` 留存）；
2. 验证等级达标（未达标已在 result 写明阻塞枚举 `ENV|MANUAL|DECISION|E2E_PENDING`、缺口与补验步骤）；
3. 结论文档已回传 handle_result（与本次改动一一对应）；
4. 状态已标注（done/verified 按诚实规则：实现未闭环保持 todo/阻塞，实现闭环仅缺验证才 done+未验证）；
5. **回写判断已做**（步骤 ⑦c：剩余工作已全部梳理建单、带来源项目、已回写 unread；「下一步建议」节每个动作条目已建派生单并标编号、纯观察条目已标「仅观察不建单」（T01547）；本条若是派生单，已按 ⑦d 归并回原单 + 归档）；
6. 独立 commit 已提交，**且已按 ⑦f 回写该 commit（`linked+skipped ≥ 1`；派生单在归档前完成）**；
7. 工作日志/记忆已更新（本条关键教训）。

- 全部通过 → **才允许** `mtask_get_task` 读取下一条。
- 任一未过 → 按 `loop-mode.on-gate-fail`（默认 **stop**：停下向用户说明卡点）处置。
- 任务内出现需用户决策的事项（范围变更/破坏性操作/需求歧义，`stop-on-user-decision-needed`）→ 立即停下本任务提问，**不带着疑问开始下一条**（未决疑问会污染后续任务判断）。

禁止行为（loop-mode.forbidden）：同时修改多个任务涉及的文件后再分别回传；上一个任务验证未跑完就开始下一个任务的分析；把多个任务的结论合并成一次回传。

## 完成标注判定（更新 status 之前必须自问）

| 条件 | 是否可置完成 |
|---|---|
| 已实际修改/评估 + 已回传结论文档 + 已自检通过 + 验证等级达标（min-verify-level） | ✅ 可置 `done, verified=true` |
| **验收项存在未实现/已知缺陷/关键入口未接线/文档未交付（实现未闭环）** | ⛔ **不得标 done**；先补齐实现，或保持 `todo`/阻塞，另单承接按 ⑦c 建派生单。禁止用 `done+verified=false` 藏进未验证清单 |
| 实现已闭环（验收项均已有实现/交付且无已知缺陷），仅因环境/人工/决策阻塞未达最低验证等级（如交互类未实测、数据类未冒烟） | ⚠️ 可置 `done, verified=false`，result 必须写 `完成判定：实现已闭环；验证阻塞：ENV|MANUAL|DECISION|E2E_PENDING` + 已到达等级 + 补验步骤 |
| 已回传结论，但用户要求先验证而未验证 | ⏳ 先给用户看验证结论，待确认后再置 done |
| 已回传 + 验证等级达标，但**未做剩余工作梳理回写**（步骤 ⑦c） | ⛔ 未闭环，先补 ⑦c 再标注 |
| 已回传 + 验证达标，但有独立 commit **未回写 git ID**（步骤 ⑦f，`require-git-link`） | ⛔ 未闭环，先补 ⑦f 再标注 |
| 仅书面探讨、无法验证 | ⚠️ 保持 `todo`，说明原因 |
| 跨项目 / 依赖外部环境不可落地 | ⛔ 不置完成，保持 `todo` 并标注原因 |

标注命令：`mtask_update_task({ taskNo, status:'done', verified:true })`。`status` 枚举仅 `todo|done`。

## 顺序与并发

- 严格按 `task_no` 升序逐条处理（除非用户指定某条）。
- 多条彼此独立时可按用户意愿并行，但**回传与完成标注需逐条明确对应**，避免串台。