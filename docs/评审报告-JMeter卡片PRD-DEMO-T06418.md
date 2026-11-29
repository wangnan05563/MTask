# 评审报告：MTask「JMeter 性能测试」卡片 PRD 与 DEMO（T06418）

> 评审对象：`docs/PRD-JMeter性能测试卡片-T06418.md`（评审时 v1.0 / 731 行 / `c3fd0e36` → **已按本报告修订为 v1.1 / 767 行 / `96cca845`**）／`docs/JMeter_Performance_Demo.html`（v1.0 / 1177 行 / `a3282004` → **已修复 B-01~B-03、D-06、D-08、D-09、D-10**）
>
> 评审日期：2026-11-27 ｜ 评审人：产品/架构（AI 辅助） ｜ 结论：**有条件放行（先补 5 项阻断 + 1 章联动契约）**
>
> 方法：文档通读 + 仓库现状逐文件核对 + 技能能力边界核对 + Playwright 四剧本回归与三项专项探针
>
> **二次全面评审（2026-11-27）**：PRD v1.1 与 DEMO v1.0 仍存在 **6 项阻断、8 项重要问题**，详见 §12；当前不建议直接作为开发基线定稿。

---

## 1. 结论摘要

**一句话**：PRD 的技术取材是可信的（21 个配置键全部命中真实 `jmeter-config.yml`，CLI 参数 `--selftest/--phase/--report` 真实存在），DEMO 的结论口径也站得住；评审时存在三处会直接导致开发偏离的问题——**跨模块联动没有成章契约、§12 文件清单 3 处与仓库不符、原生模式 selftest 无实现路径**，已在 PRD v1.1 全部补齐；DEMO 侧实测出 3 个"页面说一套、导出写另一套"的硬 bug，本轮已修复并回归。

| 维度 | 权重 | 评审时 | 修订后 | 依据 |
|---|---:|---:|---:|---|
| 需求完整性 | 20% | 8.5 | 8.5 | 13 章 + 3 附录；竞品 5 直接 + 3 对照 + 3 SaaS；DDL/REST/SSE/MCP 全 |
| 内部一致性 | 20% | 6.0 | 8.5 | 评审时 AC 数、错误码、P0/P1 出口、DDL、术语 14 处冲突（C-01~C-14），v1.1 全修 |
| 可实施性 | 20% | 6.5 | 8.5 | 评审时文件清单 3 处错、原生 selftest 无路径（B-04/B-05），v1.1 换真实落点 + 模式分叉 |
| 联动闭环 | 15% | 5.5 | 7.5 | 评审时无 L 编号契约章；v1.1 新增 §6.10（L-01~L-10），代码落位仍待实现 |
| UI 与动效 | 15% | 7.0 | 7.0 | 规范细，DEMO 覆盖 4/6；暗色/可达性未落（D-03~D-05） |
| 验证证据 | 10% | 8.5 | 8.5 | 30+ 断言 + 3 探针；此前缺"导出内容一致性"断言，正是漏掉 bug 的原因 |
| **加权** | | **6.9** | **8.1** | 文档侧可放行；剩 DEMO 视觉项与代码落位 |

**放行条件（1-3 已完成，4 待做）**：

1. ✅ PRD v1.1 补 §6.10「跨模块联动契约 L-01~L-10」；
2. ✅ 修 §12 文件清单与阶段机模式分叉（B-04/B-05）；
3. ✅ 修 C-01~C-14 的十四处内部矛盾；
4. ⏳ DEMO v1.1 做卡墙补全与动效补齐（§7 清单，P0 四项约 2 小时）。

---

## 2. 评审范围与方法

### 2.1 读了什么

| 对象 | 范围 | 目的 |
|---|---|---|
| PRD | 全文 731 行（13 章 + 附录 A/B/C） | 需求、接口、DDL、AC、实施计划逐节核对 |
| DEMO | 全文 1177 行（CSS 变量、`state`、`PROFILES`、`startRun` 七步、`finishSuccess`、`buildReport`、`downloadReport`、`AC_GROUPS`） | 交互实现与 PRD 条款对照 |
| `web/src/pages/ReportPage.tsx` | 1326-1543（`panelSetters`/`PanelKey`/`togglePanel`/`reportCards`/`orderedReportCards`/拖拽收藏） | 卡片墙真实机制 |
| `web/src/pages/SonarScanPanel.tsx` | 范式参照（三段式、7 阶段、日志尾部、中止语义） | 同构程度 |
| `server/src/routes/index.ts`、`server/src/mcp/server.ts`、`server/src/services/*`、`server/src/db/*` | 导入/注册/DDL 落位方式 | §12 文件清单真实性 |
| `jmeter-performance-test` | `config/jmeter-config.yml`（18993 字节，22 个键逐项 grep）+ `scripts/python_replay_engine.py` 参数块 + `scripts/run-jmeter.ps1` param 块 | 技术边界有没有编造 |

### 2.2 跑了什么

- `pwtest/check-jmeter-demo.js`：30+ 断言，四套剧本（load50 通过 / load100 未通过 / 限流拦截 / 中止确认与未确认）+ 回放模式 + 抽屉 28 条，`errors=[]`。
- 新增 `pwtest/inspect-jmeter-demo.js`：三项专项探针——① 拦截 `Blob` 读导出正文；② 清空门禁输入重跑；③ 读阶段徽标真实 class/text。
- 修复后复跑：全部绿，`jm-run.json` 记录 `errors=[]`。

### 2.3 判定口径

- **阻断（B）**：不改会让实现偏离 PRD，或让某条 AC 永远无法成立。
- **重要（C/D）**：不改会误导开发或让评审者质疑，但不至于跑偏。
- **建议（S）**：体验打磨，可进 P1/P2。

---

## 3. 阻断级发现与处置

| ID | 位置 | 问题 | 证据 | 处置 |
|---|---|---|---|---|
| **B-01** | DEMO `buildReport()` | 导出报告「请求数」= **3,180**，页面总览 = **38,280**，差 12 倍 | 探针拦截 Blob：`md 请求数 \| 3,180 \|`；页面 `#sumTable` 38,280 | **已修**：`total` 统一取 `Math.round(p.tps * duration)`，与总览同源；实测 md/json = 38,280 |
| **B-02** | DEMO `buildReport()` | md 只有「总览 / 关键端点 / 声明」三块，缺「全端点表」；AC-23 要求四块 | 探针 `mdHasAllEndpointSection=false` | **已修**：md 增「三、全端点表（按缺陷率降序）」，声明改「四、声明」；实测 true |
| **B-03** | DEMO `gateEval` / `startMetrics` | 门禁输入清空 → `Number("")=0` → 全部判失败，文案「P95 410ms 超限 0ms」；违反 FR-3.3「未填即不门禁」 | 探针：`gateWhenEmpty="✕门禁未通过…超限 0ms"`，`gate-bar fail` | **已修**：`gateLimit()` 空值返回 `null`，`gateEval()` 逐项启用；实测清空后 `gate-bar pass` + 「未设置门禁阈值（仅执行，不做判定）」 |
| **B-04** | PRD §6.4 阶段机 / §12.2 | 阶段 ② `selftest` 在 `mode=jmeter` 时**没有实现路径**：`--selftest` 只存在于 `python_replay_engine.py`；`run-jmeter.ps1` 的 param 块只有 `-TestPlan/-Threads/-RampUp/-Duration/-JMeterPath/-ConfigPath/-OutputDir/-GenerateReport` | 脚本参数逐行核对 | **已改（v1.1）**：§6.4 阶段 ② 按模式分叉（回放=`--selftest`；原生=JMX 结构预检，同报 `PERF_JMX_UNSUPPORTED`）；§12.5 增约束 7「两套 CLI 不共用 argv」 |
| **B-05** | PRD §12.2/§12.3 | 三处文件与仓库不符：① `HistoryService.ts` **不存在**（实际 `ArchiveService.ts` + `routes/history.ts`）；② `mcp/perfTools.ts` **不存在**（实际全部工具在 `server/src/mcp/server.ts` 内 `server.registerTool` 集中注册，已 40+ 个）；③ 三表 DDL 落位未写（实际模式是 `server/src/db/perfSchema.ts` + `schema.ts` 拼装，非直接改 `schema.ts`） | `Test-Path` 逐个验证；`Get-ChildItem server/src/services` 全量列举；`mcp/server.ts` 注册方式 | **已改（v1.1）**：§12.2 换真实落点（`ArchiveService.ts` / `mcp/server.ts` 集中注册 / `db/perfSchema.ts`），并补 `routes/index.ts` 注册方式 |

> 说明：B-01~B-03 是 DEMO 实现层 bug，修完已跑全量回归，`errors=[]`；其中 B-01 的根因值得记住——**DEMO 的"实时样本累计"（按 700ms tick 累加）与"终态请求数"（tps×时长）本来就是两个口径**，演示把 60 秒压缩成 3 秒，两者必然差 10 倍以上。今后任何"导出/回写"都必须从终态值取数，不能从实时累计取。

---

## 4. 跨模块联动专项（本轮评审重点）

### 4.1 现状基线（仓库事实，不是推测）

| 机制 | 实现位置 | 事实 |
|---|---|---|
| 卡片数组 | `ReportPage.tsx` `reportCards` | **11 张**（`ai-import` / `offline` / `ai-live` / `prd-gen` / `prd-import` / `tc-gen` / `kickoff-ppt` / `summary-ppt` / `review-lecture` / `git-extract` / `sonar-scan`） |
| 互斥展开 | `panelSetters` + `panelOpen` + `PanelKey` + `toggleExclusive` | 11 个 key 全量互斥，任何新卡要在这**三处**落位 |
| 顺序 | `cardOrder`（`mtask.report.cards.order`，localStorage 持久） | 旧顺序优先，新卡自动追加末尾（T06008 已处理） |
| 收藏/过滤 | `cardFavorites` + `cardView: 'all' \| 'favorite'` | 卡墙支持"常用卡片"页签 |
| 拖拽 | `startCardDrag/dropCard` | 用户可任意改顺序 |
| 范围 | `git.scope.projectIds` + `useSessionState` | 与 Git 采集、Sonar 共用 |
| 事件 | `ChangeBus` | 已有 `sonar:*` 一族事件 |
| 归档 | `ArchiveService.ts` + `routes/history.ts` | 无 `HistoryService.ts` |
| 设置页 | `web/src/ui/settingsTabs.ts` | 已有 `sonar` 子页，可加 `perf` |

**PRD 说"第 12 张，紧随 Sonar"是准确的**（Sonar 为第 11 张），这一点没问题。

### 4.2 联动断点与建议契约

| ID | 断点 | 现状/证据 | 建议契约（可直接写进 PRD §6.10） |
|---|---|---|---|
| **L-01** | 卡墙顺序/收藏/拖拽未纳入 | PRD 只写"第 12 张"；`cardOrder` 会让新卡落末尾；收藏页签需手动勾选 | 明确三条：① 新卡注册即进 `defaultCardKeys`，旧 `cardOrder` 不含它时追加末尾（不强行插到 Sonar 后，避免覆盖用户手工排序）；② 收藏默认关闭，`cardFavorites` 不预置；③ 拖拽/收藏/重置顺序与现有卡同一套行为，不新增交互 |
| **L-02** | 互斥落位未点名 | §12.3 只写"互斥 toggle" | 写死落位清单：`panelSetters` 加 `jmeterPerf: setShowJmeterPerf`、`panelOpen` 加同名、`PanelKey` 自动扩展；`useSessionState('report.showJmeterPerf', false)`；展开即收起其余 11 张 |
| **L-03** | 共享 `git.scope` 的变更联动缺失 | 范围变更后脚本列表/环境探测是否重载，PRD 未定义；`FR-1.1` 说"跨空间不阻断"与卡墙 `blockedVisual`（灰卡）语义冲突 | 定义：① 范围变更 → 300ms 防抖后重拉 `/perf/env` 与 `/perf/jmx`，脚本选择若不在新列表则清空并提示；② 跨空间不阻断"执行"，但卡墙仍按 `gitEnvBlocked` 呈灰卡（两者不矛盾：灰卡只表示"面板里有配置入口"，开始按钮在面板内独立判定）；③ 共用 `envUnreadyText` 文案函数 |
| **L-04** | 与 Sonar 卡的资源竞争未定义 | 两卡各自 `limit 1`；同项目同时 Sonar 扫描 + 压测会抢 CPU/端口，压测 P95 必然虚高 | 定义「同项目互斥」：`GET /perf/env` 返回 `busyBy: 'sonar' \| 'perf' \| null`；Sonar 在跑时开始按钮禁用并提示"扫描进行中，压测结果会失真"；反之 Sonar 卡提示"压测进行中" |
| **L-05** | 缺陷回写缺派生溯源 | FR-8.1/AC-22 只说"生成待办 + `linked_task_id` 回填"；MTask 规则要求派生单带 `derivedFrom`，否则成为孤儿单 | 写死：待办 `derivedFrom = 源任务 id（无则项目）`、标题前缀 `【性能】`、描述含 `runId / 样本路径 / 码分布 / 双口径 / runId 深链`，并在 result 的「本次回写」注明建单编号 |
| **L-06** | §4.12 引用悬空 | `FR-8.5` 写"复用 §4.12 生命周期"，本 PRD 无 §4.12 | 改为"复用 `ArchiveService` 的沉淀/归档/purge 链路"；补：`perf_*` 三表随项目 purge 一并删除、报告文件保留 7 天、任务「性能」标签移除 |
| **L-07** | 与测试菜单的映射来源未定义 | `FR-8.6` 说 P1 用 `node_code` 关联，但没说映射从哪来（JMX 里没有节点码） | 定义为"脚本命名约定 + 配置显式映射"：`phases[].node_code`（可选字段），缺省则不做联动；禁止靠 path 猜测 |
| **L-08** | 设置页与配置文件"双真值"冲突 | 准则 1「`jmeter-config.yml` 唯一真值」 vs 深链 `settings?tab=perf` 配 JMeter 路径/JAVA_HOME/沙箱端口 | 划清边界：**环境类**（JMeter 路径、JAVA_HOME、默认沙箱端口）存 `AppSettings`，属机器环境；**压测参数类**（线程/门禁/缺陷码/端点组）只读 `jmeter-config.yml`，UI 不提供编辑入口，仅展示生效值 |
| **L-09** | SSE 事件名与 Sonar 流重名 | 两边都有 `done` / `error`；`streamEvents` 若共用 reducer 会串 | 约定：`/perf/run/stream` 的 payload 一律带 `feature:'perf'`，前端按 URL 分流不复用同一 store；新增事件名统一加 `perf.` 前缀（`perf.job` / `perf.stage` …），与现有 `sonar.*` 对齐 |
| **L-10** | 权限 scope 体系未验证 | `FR-9` 用 `perf:run` / `perf:read`，但现有 MCP 工具是 `mtask_*` 命名、按工具级鉴权，**没有自定义 scope 概念** | 改为"沿用现有 token 权限模型：`perf.run.start` 需 token 具备 `tasks:write` 同级写权限"，或明确"新增 scope 需同步改鉴权中间件（工作量 +0.5 天）"——二者必须选一，否则 AC-25 无法验收 |

> **这一章是本次评审最该补的部分**。T06393 那轮已经用 L-01~L-11 把测试菜单的跨模块契约钉死，本 PRD 直接沿用编号体系即可，评审时也更容易对齐。

---

## 5. PRD 内部一致性问题

> 以下 14 项在 **PRD v1.1 已全部修订**；本节保留"问题—证据"作为变更依据，便于回溯为什么改。

| ID | 位置 | 问题 | 建议 |
|---|---|---|---|
| **C-01** | §1 修订记录第 17 行 | 写"22 条 AC"，§11 实为 **28 条** | 改 28；后续修订追加 v1.1 行 |
| **C-02** | §6.7 错误码表 | 表内 **8** 个，正文另引用 `PERF_AGGREGATE_FAILED`（§6.4 阶段 6）、`PERF_RUN_STALE`（§8），实为 **10** 个 | 表补两行；或把 aggregate 失败并入 `PERF_IO_FAILED`，stale 单列"运行超时"系统码 |
| **C-03** | §5.1 vs §8 | 徽标 `blocked` 定义"门禁未过**或环境缺失**"；状态机 `blocked` = "全阶段 ok 但门禁 fail"。环境缺失不产生 run，没有终态 | 拆开：卡墙视觉灰（`blockedVisual`）≠ 运行终态 `blocked`；徽标只映射 run 终态，环境缺失走灰卡 + 黄条 |
| **C-04** | §6.8 FR-8.5 | 引用 `§4.12` 不存在 | 见 L-06 |
| **C-05** | §12.1 | P0 出口含 `AC-22~AC-28`（含 AC-25 MCP），P1 出口又含 `AC-25` | P0 出口改 `AC-01~AC-18、AC-22~AC-24、AC-26~AC-28`；AC-25 归 P1 |
| **C-06** | §7.1 DDL | `linked_task_id`（FR-8.1/AC-22 要求回填）字段不存在；`deleted_at`（FR-9 软删）字段不存在 | 补两列：`linked_task_id TEXT`、`deleted_at TEXT` |
| **C-07** | §7.2 REST | 权限表有"删除 run（管理员）"，接口表**无 DELETE 端点** | 补 `DELETE /perf/run/:id`（软删 + 报告保留 7 天） |
| **C-08** | §6.1 FR-1.6 / §7.3 / DDL | 令牌三选一（`env/file/literal`）已定义，但请求体无 `auth` 字段、DDL 无 token 引用字段 | 请求体加 `"auth": {"from":"env","ref":"tok_xxx"}`；DDL 加 `auth_ref TEXT`；明确"只存引用 id，明文不落库" |
| **C-09** | §6.1 FR-1.5 vs §7.2 | `jmxCount` 与 `jmx[]` 两种返回形状 | 统一为 `jmx[]` + `jmxCount` 派生 |
| **C-10** | §9.2 布局图 | 只画了「开始压测」「重试」，实际有「中止」「导出」 | 补齐四按钮，并标注禁用态规则 |
| **C-11** | AC-11 vs §4.2 S2 vs DEMO | P95 出现 **402ms**（AC-11、S2）与 **410ms**（DEMO 结论）两个值；TPS 增幅写 +55% 与 +54.9% | 全部统一为 DEMO 实测值：P95 410ms、TPS 412→638（+54.9%）、P95 910→410（-54.9%） |
| **C-12** | 全文术语 | "phase" 同时指**场景**（`reads/writes`，DDL `phase`、`--phase`）与**执行阶段**（`preflight…report`，DDL `stage`） | 全文改名：场景 → `scenario`（或保留 phase 但 DDL 注释显式区分）；执行阶段 → `stage`。这是最容易在实现期造成误解的一处 |
| **C-13** | §6.3 FR-3.1 vs DEMO | 档位有 `load10(10/120s)` 与 `custom`，DEMO 只有 3 档 | DEMO 补 `load10` chip；`custom` 标"未演示"，或在 PRD 注明"P0 只做 4 档，custom 归 P1" |
| **C-14** | §3.1 | 说"取 8 个"，但这 8 个里已含 k6/Gatling/Locust（作为对照） | 改口径："5 个直接相关 + 3 个横向对照（k6/Gatling/Locust）"，实际是 8 个 OSS + 3 个 SaaS |

---

## 6. DEMO 与 PRD 的偏差

| ID | 偏差 | 证据 | 处置 |
|---|---|---|---|
| **D-01** | 卡墙只有 4 张（3 灰 + JMeter），却标「第 12 张卡」 | 页面 DOM：`.card-grid` 共 4 个 `.cap-card`；右上 `pill` 文案「第 12 张卡」 | **待改（P0）**：补齐 12 张（小卡 2 行）或加"省略 8 张"的折叠条 + 位序标注，消除自证矛盾 |
| **D-02** | 互斥展开无法验证 | 其余 3 张卡无点击监听，只有 JMeter 可展开 | **待改（P0）**：把 Sonar 卡做成可展开（面板内写"本 DEMO 未实现，仅验证互斥"），点它时 JMeter 收起 |
| **D-03** | 动效覆盖 4/6 | §9.4 六条中「数字平滑过渡」「曲线逐点描线」未实现：`kpi.set()` 直接 `innerHTML`；`drawChart()` 每帧重建整条 `polyline` | **待改（P1）**：见 §7 |
| **D-04** | 暗色模式未实现 | `prefers-color-scheme` 出现 0 次；§9.1 承诺"跟随系统" | 待改（P1）或 PRD 降级为"P2 实现" |
| **D-05** | 可达性未落 | `aria-label` 0 次、`aria-live` 0 次、`role="progressbar"` 0 次；只有控制台 `role="log"` | 待改（P2）：阶段条 `aria-label`、KPI 区 `aria-live="polite"`（节流 1s）、进度条 role |
| **D-06** | 端点表曾未排序、仅 4 行 | 原顺序 0.12/0.08/18.4/3.1 | **已修**：`buildEndpoints()` 统一数据源 + 降序，实测 `[0.6, 0.12, 0.08, 0]` |
| **D-07** | 基线可比性用档位判定 | `sameEndpoints = state.prof !== "load100"`——用"档位"冒充"端点集合" | 待改（P2）：改为端点集合比对（demo 内可显式声明 `baselineEndpoints` 集合） |
| **D-08** | 导出文件名固定 `-50` | `name = "perf-reads-50-..."` 硬编码 | **已修**：`perf-${phase}-${threads}-${stamp}`，load50/50 仍为 `perf-reads-50-…`（原有断言不破） |
| **D-09** | KPI 最后一帧 ≠ 终态 | 结果页 KPI 677/427/441，总览 638/402/410 | **已修**：`finishSuccess()` 定格 KPI 为终态，实测 638/402/410/0.47/50/38,280 |
| **D-10** | 运行态提示英文 | 右上角 `passed` / `blocked` / `aborted` | **已修**：中文「门禁通过 / 门禁未通过 / 已中止 / 中止未确认」 |

---

## 7. 下一轮 DEMO 优化清单（UI / 体验 / 动效）

> 下面每条都给了"改哪里 + 怎么改 + 怎么验收"，可直接照着做，不需要再解释。

### P0：体验硬伤（约 2 小时）

| # | 改动 | 位置 | 做法 | 验收 |
|---|---|---|---|---|
| 1 | 卡墙补全 12 位 | `.card-grid` | 补 8 张灰卡（AI 项目计划导入、离线月报、AI 周报、原始需求生成 PRD、从 PRD 导入计划、生成测试用例、启动会 PPT、阶段总结 PPT/评审讲稿、Git 增量提取、Sonar），文案 1 行、高度压到 88px；或加"其余 8 张已省略"横条 | 截图能数出 12 个卡位；"第 12 张"不再自相矛盾 |
| 2 | Sonar 卡可展开（互斥验证） | `#sonarCard` + 新增 `#sonarPanel` | 复用 `togglePanel` 逻辑改成双卡：展开 B 时 A 收起；Sonar 面板内容写"本 DEMO 仅演示互斥，面板实现见 T03377" | 点 Sonar → JMeter 收起；点 JMeter → Sonar 收起 |
| 3 | KPI 数字滚动 | `kpi().set()` | 用 `requestAnimationFrame` 在 120ms 内把旧值插值到新值（整数位，`tabular-nums` 已就绪）；仅数值变化时触发，首次赋值直接写 | 运行中目视数字"跳变"消失；`prefers-reduced-motion` 下跳过 |
| 4 | 曲线生长感 | `drawChart()` | 保留整条重绘（120 点便宜），但给两条 `polyline` 挂 `stroke-dasharray: len; stroke-dashoffset: len → 0`，1.1s 一次性播放；新点用 `<circle r=0→2.6>` 淡入 | 首次出线有"描上去"的过程；每秒追加不再闪烁 |

### P1：视觉提升（约 3 小时）

| # | 改动 | 做法 | 验收 |
|---|---|---|---|
| 5 | 阶段徽标完成弹入 | `markStage` 加 `animation: dotIn .22s var(--spring)`（scale .9→1 + 勾号 opacity），前一项加 `.done` 降饱和 | 阶段推进有"逐格点亮"节奏 |
| 6 | 结果四块级联 | `.res-grid > section` 加 `animation-delay: 0/60/120/180ms` 的 `fadeUp`（translateY 6px） | 结果出现不是"整块弹出" |
| 7 | 中止未确认呼吸 | `.gate-bar.warn` 加 `animation: breath .6s ease 1`（黄→红单次，不循环），对应 §9.4 | 只有一次，不干扰阅读 |
| 8 | 暗色模式 | `@media (prefers-color-scheme: dark)` 覆盖 `--text/--surface/--border/--blue-soft`；SVG 网格线改 `currentColor` | 系统暗色下截图不刺眼、文字对比 ≥ 4.5:1 |
| 9 | 环境探测骨架屏 | 展开面板后 300ms 用 `skeleton` 占位再填 `envPill` | 首帧不"空一下再跳" |

### P2：打磨（约 2 小时）

| # | 改动 | 做法 |
|---|---|---|
| 10 | 卡片 hover 抬升 + 焦点环 | `translateY(-2px)` + `box-shadow: var(--shadow)`；`focus-visible` 2px `--blue` 环 |
| 11 | 控制台新行滑入 | `fadeIn` 改 `translateY(4px)→0`，保持 200ms |
| 12 | FAB 抽屉滑入 | 右进 260ms `var(--ease)`，遮罩 180ms 淡入 |
| 13 | toast 锚点 | 结果区出现时把 toast 抬高 56px，避免遮住门禁条（此前已用 2.4s 延后规避，治标） |

---

## 8. 与 PRD 整合成单文档（原始需求的落地形态）

> 目标：一份 `docs/JMeter卡片-PRD与DEMO-T06418.html`，开发/评审只看这一份，避免"PRD 说 A、DEMO 做 B"。

### 8.1 结构

```
┌ 顶栏：标题 · v1.1 · PRD/DEMO 同一版本号 · [PRD] [DEMO] [联动契约] [AC 对照] ┐
├ 左：目录（13 章 + 附录，滚动高亮）        │ 右：正文（PRD 渲染 / DEMO 内嵌 iframe）┤
└ 底：指纹条（两份源文件 sha256 前 8 + 生成时间）                              ┘
```

- **页签 1 PRD**：Markdown 渲染 + 章节锚点 + 表格样式（与 T06393 整合文档同款）。
- **页签 2 DEMO**：`<iframe srcdoc>` 内嵌，高度自适应；顶部给"新窗口打开"。
- **页签 3 联动契约**：L-01~L-10 表格 + "断点/契约/责任文件"三列。
- **页签 4 AC 对照**：28 行，列 = `AC / PRD 章节 / DEMO 能否复现 / 断言名 / 状态`。

### 8.2 防偏离机制（这是"开发时不跑偏"的关键）

1. **版本单点**：HTML 顶部只认 `PRD v1.1 + DEMO v1.1`，两份源文件头部的版本号必须与生成脚本读到的常量一致，不一致则生成失败。
2. **生成而非手改**：`docs/生成JMeterPRDDEMO整合文档.js` 读取两份源文件 → 输出单 HTML；产物顶部写"自动生成，勿手改"。
3. **AC 对照表由代码提取**：从 PRD §11 解析 28 行、从 DEMO `AC_GROUPS` 解析 28 行，两边 ID 集合不一致就报错（当前已对齐，可作为回归门）。
4. **契约表与实现文件互指**：每条 L-xx 标"落位文件"（如 L-02 → `ReportPage.tsx` 的 `panelSetters/panelOpen`），开发改代码时按表核销。

### 8.3 实施步骤（5 步）

1. 修完本报告 §3 B-04/B-05 与 §5 C-01~C-08，PRD 升 v1.1；
2. 补 §6.10 联动契约章（抄 §4.2 表）；
3. DEMO 做 §7 P0 四项，升 v1.1，复跑 `check-jmeter-demo.js`；
4. 写生成脚本，产出整合 HTML；
5. 用 Playwright 验四页签 + iframe 内 DEMO 可交互（`errors=[]`）。

---

## 9. 放行建议

**可以进入开发的**：PRD 的业务定义（三段式、7 阶段、6 指标、双口径、8+2 错误码、四块结果、门禁、中止诚实语义）与 DEMO 的交互骨架，已经足够支撑实现，不需要重做。

**本报告要求的 4 项前置，已在 PRD v1.1 完成**：

1. `selftest` 的模式分叉（B-04）——§6.4 已写明原生=JMX 结构预检，§12.5 加"两套 CLI 不共用 argv"；
2. §12 文件清单换真实落点（B-05）——`ArchiveService.ts` / `mcp/server.ts` / `db/perfSchema.ts`；
3. §6.10 联动契约（L-01~L-10）——尤其 L-02 互斥三处落位、L-04 与 Sonar 的资源互斥、L-08 双真值边界，已全部成章；
4. C-01~C-14 的十四处内部矛盾——AC 数、错误码、P0/P1 出口、DDL 字段、术语 `scenario/stage`、数值口径，已逐条修订。

**仍留在实现期的事项**（不是文档问题，是代码与验收）：

- L-01/L-03/L-04/L-05 的落位代码（卡墙顺序兼容、scope 防抖重载、`busyBy` 互斥、派生单 `derivedFrom`）；
- AC-25 的权限方案（L-10 已定为方案 A，实现时确认现有鉴权中间件可直接满足）；
- DEMO 的视觉项 D-01/D-02（卡墙 12 位与互斥验证）与 D-03/D-04/D-05（动效、暗色、可达性）。

**DEMO 的定位**：现在可作为"交互走查稿"给评审看，已修完 B-01~B-03；卡墙补全与动效属体验项，不阻断开发，但**建议在 PRD v1.1 定稿前完成**，否则整合文档里"第 12 张卡"仍是 4 张卡墙，评审者第一眼就会质疑。

---

## 10. 证据附录

### 10.1 技能能力核对（21 个配置键 + 1 个 CLI 参数）

`min_output_lines` / `port_kill_retries` / `require_new_instance` / `process_match`(4) / `never_global_kill`(2) / `resource_monitor` / `max_rss_mb` / `keep_count` / `thread_profiles`(2) / `defect_codes` / `defect_prefixes` / `expected_codes` / `key_endpoints` / `endpoint_groups` / `cli_extra_args` / `env_overrides`(2) / `output_format` / `percentiles`(2) / `rate_limit`(3) / `preflight` / `baseline_integrity` —— 全部在 `config/jmeter-config.yml` 命中，**无编造键**。

`python_replay_engine.py` 参数：`--config`（必填）/`--phase`/`--all`/`--report`/`--selftest` ✓。
`run-jmeter.ps1` 参数：`-TestPlan`（必填）/`-Threads`/`-RampUp`/`-Duration`/`-JMeterPath`/`-ConfigPath`/`-OutputDir`/`-GenerateReport` —— **无 `--selftest`**（B-04 依据）。

### 10.2 修复前后实测对照

| 探针 | 修复前 | 修复后 |
|---|---|---|
| md 请求数 | 3,180 | **38,280** |
| md 含「全端点表」 | false | **true** |
| md 章节 | 一/二/三（声明） | **一/二/三（全端点）/四（声明）** |
| csv 数据行 | 4（列不同源） | **4 + 表头，与页面同源** |
| json samples / gate | 3180 / pass | **38280 / pass（含 endpoints[4] + reasons）** |
| 清空门禁 | `gate-bar fail`「超限 0ms」 | **`gate-bar pass`「未设置门禁阈值」** |
| 端点顺序 | 0.12/0.08/18.4/3.1 | **[0.6, 0.12, 0.08, 0]（降序）** |
| 结果页 KPI | 677/427/441（末帧） | **638/402/410（终态，与总览一致）** |
| 阶段徽标 | — | 7/7 `stage ok` + `✓`（探针逐项确认） |
| 回归 | — | `errors=[]`，28 条 AC 抽屉不变 |

### 10.3 仓库核对清单

| 路径 | 结论 |
|---|---|
| `web/src/pages/ReportPage.tsx` `reportCards` | 11 张，Sonar 第 11 → JMeter 第 12 正确 |
| `panelSetters` / `panelOpen` / `PanelKey`（1326-1351） | 11 键全量互斥；新卡需三处落位（L-02） |
| `cardOrder` / `cardFavorites` / `cardView` | 持久化顺序 + 收藏过滤 + 拖拽（L-01） |
| `server/src/services/ArchiveService.ts` | 存在；`HistoryService.ts` **不存在**（B-05） |
| `server/src/mcp/server.ts` | `server.registerTool` 集中注册；无 per-feature 文件（B-05） |
| `server/src/db/schema.ts` + `*Schema.ts` | 模块化 schema 拼装；三表应新建 `perfSchema.ts`（B-05） |
| `server/src/routes/index.ts` | 子路由 `import { xxxApi } from './xxx'` 模式，`perf.ts` 可沿用 |
| `web/src/ui/settingsTabs.ts`、`web/src/api/sse.ts`、`web/src/ui/ReportCardIcon.tsx` | 均存在，PRD 的"增量"表述成立 |

### 10.4 本轮改动文件

- `docs/PRD-JMeter性能测试卡片-T06418.md`：升 **v1.1**（新增 §6.10 L-01~L-10；阶段 ② 分叉；§12 真实落点；补 2 错误码、3 DDL 字段、`DELETE` 端点、`auth` 字段；术语拆分；14 处一致性修订）。
- `docs/JMeter_Performance_Demo.html`：`gateLimit/gateEval/buildEndpoints` 新增；`startMetrics` KPI 上色改用启用判定；`finishSuccess` 门禁点名 + KPI 定格 + 端点表共用数据源；`buildReport` 四块 + 同源请求数；`downloadReport` 文件名随 phase/threads、CSV 与页面同序；`finishFail` 去掉重复 ✕；运行态中文。
- `pwtest/check-jmeter-demo.js`：新增 Blob 拦截与 11 项导出一致性断言、空门禁场景、端点降序断言。
- 当前回归：`errors=[]`。

---

## 11. 一句话给开发

**按 PRD 的三段式与阶段机做，但先把 §6.10 的十条契约当"接口文档"读一遍；`selftest` 在原生模式下是"JMX 结构预检"而不是 `--selftest`；任何导出/回写取终态值，不要取实时累计；压测与 Sonar 同项目互斥。**

---

## 12. 二次全面评审（2026-11-27）

### 12.1 范围与结论

本轮对 **PRD v1.1（767 行）**、**DEMO v1.0（1177 行）**、现有评审报告、`ReportPage.tsx` 卡片墙机制、`server/src/mcp/server.ts` 工具注册范式做了重新核对，并用真实 Chrome 通过 `file://` 复跑 30 项探针。

**结论：业务骨架可保留，但当前版本不宜直接作为开发基线。** 仍有 6 项会直接造成实现歧义或错误行为的阻断问题，以及 8 项重要一致性问题；既有报告 §6/§7 中的卡墙补全、互斥验证、动效、暗色模式、可达性项也仍未完成。

### 12.2 阻断级发现（B-06~B-11）

| ID | 位置 | 问题 | 证据 / 复现 | 建议 |
|---|---|---|---|---|
| **B-06** | PRD §5.2、FR-1.1 vs §7.2/§7.3 | 范围定义为**多项目**（`git.scope.projectIds`，结论归档首个项目），但脚本列表、发起 run、历史查询都只接受**单个 `projectId`**；多项目时脚本、配置目录、目标地址如何解析无契约 | FR-1.1 明文“至少 1 个项目”；`GET /perf/jmx?projectId=`、`POST /perf/run` body、`GET /perf/runs?projectId=` 均为单项目 | 二选一并写死：① P0 改为单项目；② 保留多项目，补 `projectIds[]`、逐项目脚本/配置归属、首个项目归档规则与冲突处理 |
| **B-07** | PRD L-08 vs FR-3.1/FR-3.3/FR-3.8 | L-08 规定线程档/门禁等“只读 `jmeter-config.yml`，UI 不提供编辑入口”，但 FR-3.1/3.3 要求 chips/输入框编辑，FR-3.8 还要求 `localStorage` 持久化 | L-08 与 FR-3.1/3.3/3.8 直接互斥；DEMO 也实现了可编辑档位与门禁 | 明确“配置默认值只读、运行级 override 可编辑并落 localStorage”，或删除 UI 编辑与持久化要求；同步修改 DEMO |
| **B-08** | PRD §10、R-03 vs FR-1.4、AC-27 | 写压测隔离政策自相矛盾：一边“必须 `sandbox.enabled=true`”，一边允许关闭沙箱并二次确认后继续 | §10/R-03 与 AC-27 无法同时成立 | 定义为“默认强制沙箱；显式关闭需二次确认 + 审计”，或“写压测禁止关闭沙箱”；删除另一种表述 |
| **B-09** | DEMO `finishFail()` | preflight 限流失败时，结论与控制台仍写“沙箱与进程已回收”，但此路径尚未进入沙箱阶段，属于虚假状态 | 打开「限流未放行」→开始→结论/日志均出现“沙箱与进程已回收” | 按失败阶段生成声明：未启动沙箱时写“本轮未启动沙箱/未拉起 SUT”，只有确实执行回收后才写“已回收” |
| **B-10** | DEMO `startRun()`/`finishSuccess()` | 门禁输入清空后，`gateEval()` 已正确视为不门禁，但 `state.meta.gateErr=Number("")=0` 仍用于总览标红与缺陷回写判断，导致“不门禁”却把 0.31% 标红并日志回写 1 条待办 | 清空两个门禁→运行 load50→`gate-bar pass`，但真实缺陷率单元格 class=`neg`，控制台出现“缺陷回写：1 条待办” | 所有门禁相关判断统一走 `gateLimit()`/`gateEval()` 的 `null` 语义；回写条件独立于门禁，按 `writeback.enabled` 与缺陷码白名单判断 |
| **B-11** | DEMO 结果区 vs PRD §6.6/AC-08 | PRD 要求结果四块为“总览 / 关键端点 / 全端点 / 结论声明”，DEMO UI 只有“总览 / 基线对比 / 全端点 / 声明”，缺少独立“关键端点”块；导出 md 有四块，页面没有 | DOM 文本无“关键端点”；`#result` 仅有总览、基线、端点表、声明 | UI 补关键端点 before/after 块，或修改 PRD/AC 明确“关键端点仅在导出报告”，不能保持 AC-08 与页面现状不一致 |

### 12.3 重要一致性与可实施性问题（C-15~C-22）

| ID | 位置 | 问题 | 建议 |
|---|---|---|---|
| **C-15** | PRD §7.2 vs FR-1.5/L-04 | `/perf/env` 返回形状在 §7.2 缺 `busyBy`，但 FR-1.5 与 L-04 都要求该字段用于 Sonar/Perf 互斥 | 在 §7.2 响应示例补 `busyBy: 'sonar' \| 'perf' \| null`，并说明按项目返回 |
| **C-16** | PRD L-09 vs §7.2/§7.4 | L-09 要求 SSE 事件统一 `perf.` 前缀，§7.2/§7.4 仍写 `job/stage/metric/log/done/aborted/error` | 统一为 `perf.job` 等 wire event name；若表内是逻辑事件类型，需显式加“映射”列 |
| **C-17** | PRD §7.5 vs 仓库 MCP 范式 | PRD 工具名为 `perf.env` / `perf.run.start`，仓库现有 40+ 工具全部为 `mtask_*`（`server.registerTool('mtask_*')`），命名与鉴权登记方式未对齐 | 明确采用 `mtask_perf_*` 还是新增 `perf.*` 命名空间；若后者，需说明与现有 MCP 客户端/工具枚举的兼容策略 |
| **C-18** | DEMO `AC_GROUPS` | 多条 AC 标为 `DEMO` 但实际只是部分演示：AC-01 无互斥；AC-04 无“无 Java 自动回退”（只能手选回放）；AC-09 无 5s 窗口；AC-16 无 `PERF_409_RUN_BUSY`；AC-22 标“未演示”却已有回写日志 | 将状态细分为 `DEMO / 部分 / 未演示 / 服务端`，逐条写清演示边界，避免验收时误判已覆盖 |
| **C-19** | DEMO 卡墙与档位 | 页面标“第 12 张卡”但只有 4 张卡；其余卡不可点击，无法验证互斥；PRD P0 四档缺 `load10` | 补 12 卡位或省略条；至少让 Sonar 卡可展开验证互斥；补 `load10` 档 |
| **C-20** | DEMO 中止确认 | 已确认中止使用 `gate-bar pass` 绿色条，语义上把“中止”呈现为“通过”，与 PRD 的 `aborted` 灰色终态不一致 | 新增中性/灰色 `aborted` 结果条，不复用门禁通过样式 |
| **C-21** | DEMO 基线可比性 | `sameEndpoints = state.prof !== "load100"` 用档位冒充端点集合比对，无法证明 FR-6.4/AC-20 | DEMO 内显式声明 `baselineEndpoints` 与 `currentEndpoints` 并做集合差；文案从差集生成 |
| **C-22** | PRD/DEMO 版本与输入真实性 | PRD 已 v1.1 且 §9.4 写“DEMO v1.1 目标”，DEMO 标题/抽屉仍 v1.0；线程/时长输入可编辑，但终态 TPS、样本数仍取 `PROFILES`，改输入不改变结果 | 版本号统一；可编辑字段要么禁用并标“档位派生”，要么让模拟指标按实际 `state.meta.threads/duration` 计算 |

### 12.4 其他需在定稿前澄清（C-23~C-26）

| ID | 问题 | 建议 |
|---|---|---|
| **C-23** | DDL 的 `err_rate_assert` / `err_rate_defect` 未注明是 0~1 还是 0~100，也无约束；`gate_err_pct` 又是百分数 | 统一为 ratio（0~1）并在 DDL 加 `CHECK`，或全部明确为百分数；API/报告同步单位 |
| **C-24** | v1.1 声称拆分为 `scenario`/`stage`，但 DDL、请求体、导出仍用 `phase` 表示场景 | 要么统一改 `scenario`，要么在数据字典中明确 `phase` 是历史字段名且仅表示场景，禁止再用于执行阶段 |
| **C-25** | 429 失败在阶段机写在 `smoke`，错误码表与 AC-06 又写在 `preflight` | 明确 preflight 突发探测与 smoke 运行中 429 的两个触发点、错误码与是否允许继续 |
| **C-26** | 实时 KPI“错误率”的公式（HTTP 层）与附录“真实缺陷率”（defect codes/prefixes）不是同一口径，但门禁使用后者 | KPI 改名“HTTP 错误率”或同时展示双口径；门禁文案继续明确使用“真实缺陷率” |

### 12.5 本轮实测证据

- Playwright + 系统 Chrome，`file://` 直开，30 项探针，`errors=[]`。
- 复现：空门禁仍标红并回写、preflight 失败谎报沙箱回收、结果页缺关键端点、确认中止使用绿色 pass、抽屉 Escape 不关闭。
- 响应式：390 / 768 / 1050 / 1440 均无横向溢出。
- 静态：内联脚本 `new Function()` 语法通过；`git diff --check` 通过；DEMO 无外部 JS/CSS 依赖；PRD 与 DEMO 的 AC ID 集合均为 28 条且完全一致。
- 既有 UI 项 D-01~D-05（卡墙、互斥、动效、暗色、可达性）仍未闭环，详见 §6/§7。

### 12.6 放行建议

先修 **B-06~B-11**，再处理 **C-15~C-22**；完成后将 PRD 升 v1.2、DEMO 升 v1.1，并重跑 28 条 AC 对照与导出一致性探针。当前版本可作为评审材料，**不建议直接进入开发实现**。
