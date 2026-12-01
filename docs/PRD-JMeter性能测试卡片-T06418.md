# PRD：MTask「JMeter 性能测试」能力卡片（T06418）

> 版本：v1.3 ｜ 日期：2026-11-27 ｜ 状态：设置入口修订（参照 SonarQube 独立设置菜单）｜ 作者：产品（AI 辅助）｜ 任务：T06418 / T06468
>
> 关联文档：`PRD-测试菜单模块-T06393.md`（测试菜单四页与运行数据口径）、`用户手册-八期-Git徽标与Sonar质量扫描.md`（卡片三段式范式）
>
> 关联技能：`jmeter-performance-test`（`C:\Users\hspcadmin\Doubao\skills\jmeter-performance-test`，类型 4）
>
> 交付物：本 PRD + `docs/JMeter性能测试卡片-DEMO-T06418.html`（单文件交互 DEMO）

---

## 1. 修订记录

| 版本 | 日期 | 修订人 | 变更说明 | 关联任务 |
|---|---|---|---|---|
| v1.0 | 2026-11-27 | 产品（AI 辅助） | 首版：竞品调研（8 个 OSS / SaaS / MCP 项目）+ 卡片三段式定义 + 实时指标与阶段机 + 结果/报告/基线对比 + 回写联动 + 28 条 AC | T06418 |
| v1.1 | 2026-11-27 | 产品/架构（AI 辅助，评审后修订） | ① 新增 §6.10 跨模块联动契约 L-01~L-10；② 阶段 ② `selftest` 按模式分叉（原生=JMX 结构预检）；③ §12 文件清单换真实落点（`ArchiveService`／`mcp/server.ts`／`db/perfSchema.ts`）；④ 错误码补 `PERF_AGGREGATE_FAILED`／`PERF_RUN_STALE`；⑤ DDL 补 `linked_task_id`/`deleted_at`/`auth_ref`，补 `DELETE /perf/run/:id`；⑥ 请求体补 `auth`；⑦ 术语拆分 `scenario`（场景）与 `stage`（执行阶段）；⑧ 数值统一（P95 410ms、+54.9%）；⑨ 徽标 `blocked` 与灰卡语义拆分；⑩ P0/P1 出口与 AC 数订正 | T06418 |
| v1.2 | 2026-11-27 | 产品/架构（AI 辅助，二次评审修订） | ① P0 收窄为单项目，脚本/配置/归档归属统一；② 明确“配置默认值只读 + 运行级 override 可编辑并持久化”；③ 沙箱改为“默认强制，显式关闭需二次确认 + 审计”；④ `/perf/env` 补 `busyBy`；⑤ SSE 统一 `perf.*`；⑥ MCP 工具对齐 `mtask_perf_*`；⑦ DDL 补错误率单位与 CHECK；⑧ `phase` 统一改 `scenario`；⑨ 澄清 preflight/smoke 双 429 触发点；⑩ KPI 改称“HTTP 错误率” | T06468 |
| v1.3 | 2026-11-27 | 产品（AI 辅助，设置入口修订） | 参照「设置 → SonarQube」交互，新增「设置 → JMeter」独立菜单；JMeter 路径、JAVA_HOME、默认执行模式、沙箱默认端口/工作目录与配置文件来源统一在设置页维护；卡片仅展示生效配置并提供深链，运行级 override 边界不变；DEMO 同步升 v1.2 并新增 AC-29 | T06418 / T06468 |

---

## 2. 背景与目标

### 2.1 背景

MTask 已具备「AI 编码 → 采集 → Sonar 扫描 → 缺陷回写」的质量链，但**性能维度是断的**：

- 压测目前只能由人在本机手工敲 `jmeter -n -t xxx.jmx -l results.jtl`，命令、参数、端口、令牌散落在各人记忆里；换个人重跑就换一套口径。
- 结果是一份静态 `.jtl` 或 HTML dashboard，**跑完才知道**，无法在压测过程中判断「这一轮是不是被限流污染了」「要不要立刻中止」。
- 报告与任务脱节：压测发现的 5xx / 慢端点，不会自动变成待办，也没有和「测试菜单」的运行数据、项目历史资产产生任何关联。
- 环境差异被当成服务缺陷：无 Java 的机器直接失败、孤儿后端把流量打到旧配置实例、限流没真正关掉导致整批 429——这些在技能侧已有成熟处置（`jmeter-performance-test` §2.5 / §5.5），但**没有在 UI 上暴露成"可判读的状态"**。

`jmeter-performance-test` 技能已经把上述工程细节沉淀成配置驱动能力（双模式执行、沙箱生命周期硬化、preflight 高频突发限流探测、资源监控 sidecar、基线对比分析、缺陷率口径）。本卡片要做的是**把这套能力装进一个和「Sonar 质量扫描」同构的三段式卡片**：范围 → 参数与门禁 → 执行，跑的过程看得见、跑完有可对比的结论、结论能回写。

### 2.2 本期目标

| # | 目标 | 可度量结果 |
|---|---|---|
| G-1 | 压测从「记命令」变成「选范围 + 选档位」 | 新建一次压测 ≤ 3 次点击（选项目 / 选脚本 / 开始），无需手输 CLI |
| G-2 | 压测过程可判读 | 秒级刷新 TPS / 平均 RT / P95 / 错误率 / 活跃线程；阶段徽标实时推进；控制台尾部可见 |
| G-3 | 数据有效性前置拦截 | preflight 命中 429、样本数不足、脚本解析自检失败 → 明确中止并给修复指引，不产出"看起来正常"的假数据 |
| G-4 | 结论可对比 | 同一份 JMX 的 before/after 基线对比表（TPS / P50·P95·P99 / 错误率），非可比时显式标注 |
| G-5 | 结论可回写 | 真实缺陷可选回写为待办子任务；压测结论写回关联任务 result；产物进项目历史资产 |
| G-6 | 环境差异不伪装成缺陷 | 无 Java 自动回退 Python 回放并在结果上标注「回放模式」；关停只杀定位到的 pid，绝不全局杀进程 |

### 2.3 非目标（本期不做）

- **不做分布式压测**：不实现 controller/worker 编排、不上云。技能明确「Python 单进程线程上限远低于 JMeter 分布式」，本期只做单机分阶段。
- **不做 WebSocket / JSR223 / 二进制体**：JMX 解析契约覆盖不全，遇到这类采样器在自检阶段显式报「不支持」而不是静默跑错。
- **不做实时服务端资源曲线**：卡片自身不采集 CPU/内存（引擎不采集），只展示 `resource_monitor` sidecar 采到的 CSV 峰值；曲线图放 P1。
- **不做脚本可视化编辑器**：JMX 由外部编写或用 `scenarios` 配置生成；卡片只做选择与校验。
- **不重复造 SaaS**：不做多地域压测机、不做 VUH 计费（BlazeMeter/OctoPerf 的领域）。

---

## 3. 竞品调研

### 3.1 调研范围与方法

- 检索 GitHub 与主流技术社区，直接相关取 **5 个**（apache/jmeter、Blazemeter/taurus、两个 jmeter-mcp-server、Breaking-IT/breaktest），并以 **k6 / Gatling / Locust** 作横向对照（合计 8 个 OSS），另补 **BlazeMeter / OctoPerf / LoadNinja** 3 个商业产品；覆盖四类形态：**基座（JMeter 本体）**、**编排封装（Taurus）**、**AI/Agent 接入（MCP server 系）**、**现代化 fork（BreakTest）**。
- 星标 / Fork / 语言 / 最近推送时间取自 GitHub REST API（2026-11-27 快照），不引用二手榜单数字。
- 五维对比口径：架构设计、技术实现、客户体验、功能扩展、UI。

### 3.2 竞品概览（真实指标）

| 项目 / 产品 | ★ | Fork | 语言 | 最近推送 | 许可 | 定位 |
|---|---:|---:|---|---|---|---|
| [apache/jmeter](https://github.com/apache/jmeter) | 9,615 | 2,310 | Java | 2026-11-25 | Apache-2.0 | 基座：GUI 编排 + JMX + CLI 无头 + HTML dashboard |
| [Blazemeter/taurus](https://github.com/Blazemeter/taurus) | 2,118 | 458 | Python | 2026-11-26 | Apache-2.0 | YAML 编排层，统一驱动 JMeter / Gatling / Locust / k6 / Pytest |
| [juliodelimas/jmeter-mcp-server](https://github.com/juliodelimas/jmeter-mcp-server) | 94 | 18 | TypeScript | 2026-09-22 | MIT | MCP：JSON tree 34 元素类型、按 node id 增量编辑、.jmx 双向 round-trip、异步执行 |
| [QAInsights/jmeter-mcp-server](https://github.com/QAInsights/jmeter-mcp-server) | 74 | 29 | Python | 2026-10-28 | — | MCP：只跑已有 .jmx 并分析结果，不编排计划 |
| [Breaking-IT/breaktest](https://github.com/Breaking-IT/breaktest) | 4 | 2 | Java | 2026-11-25 | Apache-2.0 | JMeter 5.6.3 fork：内存约 -50%、CPU -20~50%、实时结果、SLO 校验、AI 分析（Enterprise） |
| [gatling/gatling](https://github.com/gatling/gatling) | 6,968 | 1,209 | Scala | 2026-11-26 | Apache-2.0 | 代码即压测（Scala/Java/Kotlin DSL），报告内建 |
| [grafana/k6](https://github.com/grafana/k6) | 32,422 | 1,737 | Go | 2026-11-26 | AGPL-3.0 | JS 脚本 + 阈值门禁（thresholds）+ Prometheus/OTel 输出 |
| [locustio/locust](https://github.com/locustio/locust) | 28,312 | 3,277 | Python | 2026-11-24 | MIT | Python 用户模型 + master/worker 分布式 + Web UI |
| BlazeMeter（商业） | — | — | — | — | 商业 | JMeter 100% 兼容的云压测：50+ 地域、100 万 VU、APM 集成；$99/月起 |
| OctoPerf（商业） | — | — | — | — | 商业 | JMX 上传或免脚本建模，实时报告，AWS/Azure 或本地 Docker agent；$69/1K VUH 起 |
| LoadNinja（商业） | — | — | — | — | 商业 | 录制回放真浏览器，无代码，$250/月起 |

### 3.3 五维对比

**① 架构设计**

| 维度 | JMeter | Taurus | BlazeMeter | OctoPerf | BreakTest | k6 |
|---|---|---|---|---|---|---|
| 执行模型 | 一 VU 一线程（JVM 线程模型） | 进程封装多执行器 | 云上 load generator 集群 | 云/本地 Docker agent | fork 后的精简 JVM 运行时 | Go goroutine 调度 JS runtime |
| 分布式 | controller + worker（DIY） | 依赖底层执行器 | 内建多地域 | 内建 | 商业模式提供 | k6 Operator / Grafana Cloud |
| 配置真值 | `.jmx`（XML） | `bzt.yml` + `.jmx` 双层 | 平台对象 + `.jmx` | 平台对象 + `.jmx` | `.jmx` | JS 脚本 |
| 结果沉淀 | `.jtl` + HTML dashboard | 各执行器原生格式 | 平台历史报告 | 平台历史报告 | 实时结果 + 原始数据保留 | JSON/CSV + 远端写入 |

**差距判断**：开源侧「配置真值」普遍是双层（编排层 + JMX），这正是"换个人重跑就换口径"的根因；SaaS 侧靠平台对象收口但要把脚本送出去。MTask 的解法是**以技能配置文件 `jmeter-config.yml` 为默认值真值**，卡片负责可视化、校验与明确的运行级 override，不形成第二套隐式默认值。

**② 技术实现**

| 关注点 | 现状（竞品做法） | 对本卡片的含义 |
|---|---|---|
| 环境依赖 | JMeter 需 JVM；BreakTest 以「内存 -50%」作为核心卖点，说明 JVM 开销是公认痛点 | 卡片必须支持「无 Java → Python 回放」并在 UI 明示模式，不能把回退当失败 |
| 报告格式 | JMeter HTML dashboard 需 `output_format=csv`（`-J` 传参无效，须写 `bin/user.properties`） | 后端固定写属性文件，卡片不暴露该细节，只在自检失败时给指引 |
| 结果文件 | `-l` 对已存在文件是**追加**，多轮拼接会让 TPS 被时长稀释 | 后端按 `<scenario>_<threads>_<ts>.jtl` 唯一命名；卡片展示本次样本数供人识别污染 |
| 错误率口径 | JMeter 的 `success` 字段与断言口径可能不一致 | 卡片一律展示**两列**：断言错误率 / 真实缺陷率，均由服务端从原始响应码重算 |
| 门禁能力 | k6 用 `thresholds` 让测试以非 0 退出；Gatling 用 assertions | 卡片内建「门禁阈值」（错误率 / P95），未达标显式标红并不回写成功结论 |
| Agent 接入 | 两个 MCP server 证明「AI 编排 JMX」已是真实需求，但都缺人用的面板 | 卡片左侧给人看，`perf.*` MCP 工具给 Agent 用，同一份 run 记录 |

**③ 客户体验（痛点 → 对策）**

| 竞品暴露的痛点 | 证据 | 本卡片对策 |
|---|---|---|
| 「跑完才知道」，过程不可判读 | JMeter listener 只在 GUI 有实时曲线；CLI 只有 dashboard | 秒级 SSE 推送 TPS/RT/P95/错误率，加环形缓冲与断流找回（L-08 同族） |
| 限流污染伪装成服务缺陷 | 技能 §2.5：低频探测是假阴性，必须高频突发 | preflight 频发探测命中 429 → 直接中止并在结论首行点名「限流未关」 |
| 孤儿后端串味 | 技能 §3.3：端口残留进程会让流量打到旧配置实例 | 启动前 `port_kill_retries` 清端口 + `require_new_instance` 校验新实例，失败给可读原因 |
| 中止慌报「已回收」 | Sonar 卡片同样踩过（T04075） | 中止走「发指令 → 等确认 → 15s 未确认如实说未知」，不谎报 |
| 报告不可比 | 基线端点集合不一致仍硬对比 | `baseline_integrity` 校验端点集合 ⊇ 当前，否则标注「非 apple-to-apple」 |
| 配置散落 | Taurus 双层配置漂移 | 一份 `jmeter-config.yml` 提供默认值；卡片只读展示生效默认值，运行级 override 可编辑并明确标记，不修改配置文件 |

**④ 功能扩展**

- **脚本类型**：JMX（必做）；`scenarios` 配置驱动生成 JMX（P1，`scripts/gen_jmx.py`）。
- **监控指标**：TPS、平均/中位 RT、P50/P90/P95/P99、断言错误率、真实缺陷率、429 占比、活跃线程、资源峰值（sidecar）。
- **自定义扩展**：不做 JMeter 插件市场；保留 `cli_extra_args` 透传与 `env_overrides` 注入（通用机制，零业务硬编码）。

**⑤ UI**

| 形态 | 竞品做法 | 评价 |
|---|---|---|
| JMeter GUI | Swing 桌面端，功能全但重、不可嵌入 | 只作编排，不作日常入口 |
| Taurus / CLI | 纯终端输出 | 工程师友好，PM/QA 无法判读 |
| BlazeMeter / OctoPerf | 平台化仪表盘 + 历史报告 | 信息密度高，但结论与「任务/缺陷」不连通 |
| BreakTest | 保留 JMeter 观感 + 实时结果 | 方向正确，仍未解决「与研发流程联动」 |

MTask 卡片的机会点：**不追求通用压测平台的广度，而追求"结论能落进研发闭环"的深度**——压测发现的缺陷自动变待办、结论写回任务、产物进历史资产。

### 3.4 调研结论：12 条设计准则

1. 配置单一真值：`jmeter-config.yml` 是默认值唯一来源；卡片可创建**运行级 override**（线程/时长/门禁），必须回显“已覆盖默认值”且不得写回配置文件。
2. 三段式固定：**范围 → 参数与门禁 → 执行**，与 Sonar 卡同构，用户不需要重新学一遍。
3. 环境缺失不弹错误框：给原因 + 「去设置页」深链 + 开始按钮禁用（请求发不出去，就不留半个 busy job）。
4. 过程必须可见：秒级指标 + 阶段徽标 + 控制台尾部（只留最后 300 行）。
5. 数据有效性前置：自检 → preflight → 冒烟 → 全量，任一门失败即中止并说明修复动作。
6. 三口径错误率：断言错误率、HTTP 错误率与真实缺陷率分开显示，禁止合并成一个"错误率"。
7. 模式必须暴露：`jmeter` / `python_replay` / `auto` 在结果上明示，回放结论标注「非原生 JMeter」。
8. 中止必须诚实：未获服务端确认就写"状态未知"，不写"已回收"。
9. 关停必须定向：只杀 `process_match` 命中的 pid，永不 `taskkill /IM`。
10. 基线可比性显式化：端点集合不一致时标「非 apple-to-apple」，并允许引用文档证据但注明来源。
11. 结论必须可回写：真实缺陷（000/405/5xx）才建缺陷单，429 与断言不符不建（避免噪音）。
12. 一切可追溯：run 记录、脚本指纹（sha256）、生效配置快照、样本文件路径、报告路径全部落库。

---

## 4. 用户角色与场景

### 4.1 角色

| 角色 | 诉求 | 关键权限 |
|---|---|---|
| QA Lead | 建压测、判读过程、出报告 | 发起/中止、回写缺陷、删除自己的 run |
| 研发（Dev） | 复现慢端点、看 before/after | 只读 + 发起（同项目） |
| PM | 看结论与门禁是否通过 | 只读 |
| AI Agent | 通过 `mtask_perf_*` 工具起跑、读结果、回写 | 读/写权限（按 L-10 方案 A） |

### 4.2 核心场景

**S1 首次压测（QA Lead）**
打开「汇报」页的 JMeter 性能测试卡 → 展开面板 → 选项目与 `base_url` → 选脚本 `reads.jmx` → 模式留 `auto` → 档位选 `load50` → 开始。预检通过后进冒烟，实时曲线起来；2 分钟后出结论，报告下载。

**S2 回归基线对比（Dev）**
优化了批量端点，用同一份 JMX 复跑 → 打开「基线对比」开关指向上一轮 → 结果区出现 before/after 表：TPS 从 412 → 638（+54.9%），P95 从 910ms → 410ms（-54.9%）；端点集合一致，标注「apple-to-apple」。

**S3 门禁阻断（CI / PM）**
配置「错误率 ≤ 1% 且 P95 ≤ 800ms」。本轮 P95 1.2s → 结果区标红「未通过门禁」，不回写成功结论，卡片徽标置 `blocked`，供发布决策引用。

**S4 容量定位（Dev）**
打开资源监控 sidecar → 结论里出现内存峰值 1.94GB（逼近 `-Xmx=2048m`）+ CPU 92% → 结合「读场景 p50 健康」判断为资源饱和而非逻辑回归，避免误开缺陷单。

**S5 失败回写（QA Lead）**
结果里 5xx 占比 6.2%，集中在 `/api/batch` → 勾选「回写缺陷」→ 生成 1 条待办（含端点、错误码分布、样本文件路径、runId 深链），关联到当前迭代。

**S6 Agent 自动跑（AI Agent）**
Agent 通过 MCP `mtask_perf_run_start` 起跑 `smoke` 档 → `mtask_perf_run_status` 轮询 → `mtask_perf_run_report` 取结论 → 按结论建任务。人只需在卡片里看历史 run。

---

## 5. 卡片定位与信息架构

### 5.1 卡片定位

- **位置**：「汇报」页能力卡片墙中的 JMeter 卡，紧随「Sonar 质量扫描」之后（互斥展开，同时只展开一张）。
- **不消耗 AI 额度**（`needsAi: false`）：压测是确定性执行，不调用模型。
- **状态徽标**：只映射 run 终态——`idle` / `running`（转圈）/ `passed`（绿）/ `blocked`（黄，**仅指门禁未过关**）/ `failed`（红）/ `aborted`（灰，已确认中止）。**环境缺失不产生 run，不进徽标**，走卡墙灰卡 `blockedVisual` + 面板内黄条（两者语义不同，禁止混用）。
- **徽标可找回**：进入页面先读 `GET /perf/run/running`，SSE 断了但服务端仍在跑时徽标不丢（与 Sonar 的「刷新回徽标」同口径）。

卡片字段（与 Sonar 卡同结构）：

| 字段 | 内容 |
|---|---|
| icon | 压力/波形图标（`ReportCardIcon name="jmeter-perf"`） |
| title | JMeter 性能测试 |
| desc | 对目标服务发起分阶段压测：实时 TPS / 响应时间 / HTTP 错误率 + P95/P99 + 基线对比 + 报告导出——真实缺陷可一键回写为待办 |
| hint | 需 JMeter 或 Python 回放（无 Java 自动回退）；沙箱端口须与 dev/生产三分；目标若有限流须先放行 |
| blockedVisual | 无脚本 / 无目标地址 / 沙箱端口冲突 / 环境探测失败 |
| toneText | 环境不可用时的轻提示（如「未找到 JMeter，将回退回放模式」） |

### 5.2 三段式面板

| 段 | 内容 | 与 Sonar 卡的对应 |
|---|---|---|
| ① 压测范围 | 项目单选（复用 `git.scope` 的当前项目）+ 目标地址 + 脚本（JMX）+ 执行模式 + 沙箱 | 对应「范围」（GitScopePicker） |
| ② 参数与门禁 | 线程档 / ramp / 时长 / 门禁阈值 / 资源监控 / 基线对比 / 回写开关 | 对应「回写方式」（开关 + chips） |
| ③ 执行 | 阶段进度 + 实时指标 + 控制台 + 结果与报告 + 中止/重试 | 对应「执行」（7 阶段 + 结果折叠） |

**为什么沿用范围共享**：同一批项目/提交既可能被采集，也可能被压测；范围存两份必然漂移（Sonar 卡 T03366 已踩过）。压测范围 = 项目集合（决定配置目录与历史资产归属），不再复用手动提交选择（压测对象是运行中的服务，不是提交快照）。

### 5.3 深链

| 入口 | 目标 |
|---|---|
| 卡片 → 面板 | `report?card=jmeter-perf` |
| 结论中的端点 | `test-map?nodeId=...`（若能按 `node_code` 归一，P1） |
| 结论中的缺陷待办 | `tasks?taskNo=Txxxx` |
| 历史 run | `report?card=jmeter-perf&runId=...`（只回读结论，不重新执行） |
| 环境缺失 | `settings?tab=jmeter`（JMeter 路径 / JAVA_HOME / 默认沙箱端口） |

### 5.4 设置 → JMeter 独立菜单

参照现有「设置 → SonarQube」的信息架构，JMeter 不复用 Sonar 页，也不把环境配置散落在能力卡片中，而是在设置的「数据」分组下新增独立菜单 **JMeter**（`key=jmeter`，位于 SonarQube 之后）。

| 区域 | 内容 | 交互 |
|---|---|---|
| 左侧配置 | JMeter 可执行文件/安装目录、`JAVA_HOME`、默认执行模式（`auto/jmeter/python_replay`）、沙箱默认开关/端口/工作目录、默认 profile、配置文件路径 | 可编辑；保存写入 `AppSettings`，不修改 `jmeter-config.yml` |
| 右侧环境探测 | JMeter 版本、Java 版本、探测模式、脚本目录/脚本数、沙箱端口占用、最近探测时间 | 「重新探测」调用 `GET /perf/env`；成功/失败均给可执行原因 |
| 配置来源 | `jmeter-config.yml` 路径与只读生效默认值（线程档、门禁、缺陷码、端点组、百分位） | 只读；标记“默认值来源”，不在设置页二次编辑 |

卡片的环境区只展示**当前生效值**与「JMeter 设置」深链。**环境配置**（JMeter 路径、`JAVA_HOME`、默认执行模式、默认沙箱端口/工作目录、配置来源）只在设置页维护；**会话配置**（当前项目、目标地址、脚本、本轮执行模式、本轮沙箱开关/端口、线程/时长/门禁/开关）仍完整留在卡片中。保存环境设置后，仅刷新未被会话 override 的卡片默认值；运行中的 run 始终使用启动时冻结的配置快照，不被设置变更污染。

---

## 6. 功能需求详细说明

### 6.1 范围与目标（FR-1）

| 编号 | 需求 | 细则 |
|---|---|---|
| FR-1.1 | 项目范围 | P0 收窄为**单项目**：复用 `git.scope` 的当前项目，脚本、配置目录、目标地址与结论归档均归属该项目；跨工作空间不阻断执行，但不得把多个项目混入同一次 run |
| FR-1.2 | 目标地址 | 文本 + 校验（必须 http/https）；支持 `http://127.0.0.1:{port}` 占位，沙箱开启时自动替换为沙箱端口 |
| FR-1.3 | 执行模式 | 默认值来自「设置 → JMeter」；卡片保留本轮 `auto` / `jmeter` / `python_replay` 会话配置，修改仅影响当前会话并标记为 override。`auto` 的探测结果在段落右上角常显（`JMeter 5.6.3 / Java 21` 或 `未检测到 JMeter → 将回退回放`） |
| FR-1.4 | 沙箱 | 默认开关、端口与工作目录来自「设置 → JMeter」；卡片保留本轮沙箱开关与端口会话配置。开启时展示三色提示「沙箱端口 8011 ≠ 生产 8001 ≠ dev 3000」；端口占用时给 `port_kill_retries` 处置结果。显式关闭时，写场景必须二次确认并审计 |
| FR-1.5 | 环境探测 | 进入面板即 `GET /perf/env?projectId=`，返回 `{ ok, java, jmeter, mode, sandbox, jmx[], jmxCount, limits, busyBy }`（`jmxCount` 由 `jmx[].length` 派生；`busyBy` 见 L-04）；探测失败置 `ok=false` 且按钮禁用，不装作可用 |
| FR-1.6 | 鉴权 | 令牌来源 `env / file / literal` 三选一；literal 仅在本地显示一次，不落库明文（存引用 id） |
| FR-1.7 | 环境配置入口 | 「设置 → JMeter」是 JMeter 路径、`JAVA_HOME`、默认模式、沙箱默认值与配置来源的唯一维护入口；卡片只读展示生效值，不得提供第二套环境配置表单 |

### 6.2 脚本与场景（FR-2）

| 编号 | 需求 | 细则 |
|---|---|---|
| FR-2.1 | 脚本选择 | 列出项目 `perf/*.jmx`（配置 `phases[].jmx` 解析结果），显示阶段名、线程数、时长、断言数、采样器数 |
| FR-2.2 | 脚本指纹 | 选中即计算 sha256 与 mtime，展示为 `reads.jmx · 4 samplers · 3 assertions · sha a1b2c3`；指纹变化提示「脚本已变更，基线不可直接对比」 |
| FR-2.3 | 解析自检 | 开始前强制 `--selftest`（Python 模式）；不支持采样器（WebSocket/JSR223/二进制体）在此阶段显式失败并点名 |
| FR-2.4 | 场景生成（P1） | 由 `scenarios` 配置（线程档 + 夹具 + 端点集合）调 `scripts/gen_jmx.py` 生成；卡片只展示生成结果与路径，不内嵌编辑器 |
| FR-2.5 | 阶段可见 | `phases[]` 每个阶段显示 `name / jmx / threads / duration`，可单独启用/停用（P1 支持改覆盖值，P0 只读） |

### 6.3 参数与门禁（FR-3）

| 编号 | 需求 | 细则 |
|---|---|---|
| FR-3.1 | 线程档 | chips：P0 固定四档 `smoke(1/30s)` `load10(10/120s)` `load50(50/60s)` `load100(100/60s)`；档位值来自 `jmeter-config.yml`，选择即生成运行级 `threads_override` / `duration_override`，不回写配置；`custom` 归 P1 |
| FR-3.2 | 爬坡 | ramp 秒数，默认按档位；> 时长 1/2 时提示「爬坡过长会导致稳态样本不足」 |
| FR-3.3 | 门禁阈值 | 两个输入：`真实缺陷率 ≤ n%`（默认 1%）、`P95 ≤ n ms`（默认 800）；默认值来自配置，输入框创建运行级 override；未填即不门禁。判定用**真实缺陷率**，避免断言口径污染 |
| FR-3.4 | 数据有效性 | 展示 `min_output_lines`（默认 10）与「样本不足自动重跑一次」说明；429 占比 > 0 时结论首行标「限流污染」 |
| FR-3.5 | 资源监控 | 开关 + 采样间隔 + `max_rss_mb` 告警线；开启时提示「需先定位 SUT 进程（pid_file 优先，WMI cmd_substr 不稳）」 |
| FR-3.6 | 基线对比 | 开关 + 基线 run 选择（同项目最近 5 条 passed run）；开启时预校验端点集合，不一致直接黄条告知「非 apple-to-apple」 |
| FR-3.7 | 缺陷回写 | 开关 + 阈值（只回写 `000/405/5xx`）+ 单次上限（默认 50，超出合并 1 条汇总）；7 天内同指纹不重复建单 |
| FR-3.8 | 参数持久化 | 运行级 override（线程档 / 阈值 / 开关）走 `localStorage`（`perf.*` 前缀），刷新后回显并标记“已覆盖配置默认值”；脚本选择与 run 走会话级；任何 override 都不得写回 `jmeter-config.yml` |

### 6.4 执行与阶段机（FR-4）

> **术语（v1.2 统一）**：`stage` = 执行阶段（`preflight → … → report`）；`scenario` = 压测场景（`reads` / `writes`，配置键沿用技能既有的 `phases[]` 不改名）。正文、数据库与 API 不再用 `phase` 表示场景，避免两义混用。

阶段定义（与技能决策树一一对应，改这里要同时改服务端 `perfRun.ts`）：

| # | 阶段 key | 名称 | 失败出口 |
|---|---|---|---|
| 1 | `preflight` | 预检 | 无 Java/JMeter 且 `mode=jmeter` → `PERF_ENV_MISSING`；目标不可达 → `PERF_TARGET_UNREACHABLE` |
| 2 | `selftest` | 脚本自检 | **按模式分叉**：`python_replay` → `python_replay_engine.py --selftest`（解析自检，不发请求）；`jmeter` 原生 → **JMX 结构预检**（XML 解析 + hashTree 配对 + 采样器白名单），无 CLI 对应项。两种模式失败出口同为 `PERF_JMX_UNSUPPORTED`，文案点名具体采样器 |
| 3 | `sandbox` | 沙箱起服 | 端口占用不可清 / 新实例校验失败 → `PERF_SANDBOX_FAILED` |
| 4 | `smoke` | 冒烟 | preflight 突发探测已通过，但 smoke 运行中 429 占比 > 0 → `PERF_RATE_LIMITED` 中止（detail 记 `stage=smoke`）；样本 < `min_output_lines` → 自动重跑一次，仍不足 → `PERF_SAMPLE_LOW` |
| 5 | `load` | 全量 | 同上；JTL 写入失败 / 磁盘不足 → `PERF_IO_FAILED` |
| 6 | `aggregate` | 聚合 | 原始样本缺失或截断 → 退化逐行正则，仍失败 → `PERF_AGGREGATE_FAILED` |
| 7 | `report` | 报告 | 生成失败不阻断：结论以聚合数据先出，报告路径留空并提示 |

> **429 双触发点**：`preflight` 的突发探测命中 429 表示“限流未放行”，在阶段 ① 直接中止；`smoke` 正式采样期间出现 429 表示“运行中被限流”，在阶段 ④ 中止。两者共用 `PERF_RATE_LIMITED`，但 `stage` 与 detail 必须区分，均不得继续产出有效结论。

| 编号 | 需求 | 细则 |
|---|---|---|
| FR-4.1 | 阶段进度 | `FlowProgress` + 7 个阶段徽标（`✓ / … / ·`），当前阶段高亮；阶段切换走 SSE `stage` 事件 |
| FR-4.2 | 控制台 | 只保留最后 300 行，`Consolas` 等宽，自动滚底；日志行来自 `log` 事件 |
| FR-4.3 | 并发闸 | 同项目同时只允许 1 个 run（可配 2）；超限**不排队**，返回 `PERF_409_RUN_BUSY` 并说明「不排队避免两个压测同时打满目标」 |
| FR-4.4 | 中止 | 发 `POST /perf/run/stop` → 等 `aborted` 帧或 `/perf/run/running` 轮询确认；15s 未确认 → 如实写「已发出中止指令，状态未知，请刷新核对」 |
| FR-4.5 | 断流找回 | 重进面板读 `/perf/run/running`，回填阶段与 runId，日志提示「实时输出需重新发起」 |
| FR-4.6 | 重试 | 失败后「重试」用同一份配置与脚本指纹复跑，runId 新开，基线默认指向本次的上一轮 |
| FR-4.7 | 定向关停 | 退出/中止/异常路径统一走 `kill_sut` 语义：只杀 `process_match` 命中的 pid；`mode=name` 多匹配默认拒绝并告知 |

### 6.5 实时指标（FR-5）

| 编号 | 指标 | 口径 |
|---|---|---|
| FR-5.1 | 当前 TPS | 最近 5s 窗口内完成请求数 / 5，滑动更新 |
| FR-5.2 | 平均 RT | 窗口内样本 `elapsed` 算术平均（ms） |
| FR-5.3 | P95 RT | 窗口内样本第 95 百分位（线性插值，与报告同算法） |
| FR-5.4 | HTTP 错误率 | 窗口内 `code ∉ expected_codes 且 code ∉ 2xx` 的占比；**与断言口径、真实缺陷率均分离**，实时 KPI 只表示 HTTP 层错误，门禁仍使用真实缺陷率 |
| FR-5.5 | 活跃线程 | 已启动线程数（ramp 过程中递增到档位值） |
| FR-5.6 | 样本数 | 累计完成请求数（用于识别 JTL 污染：与 `threads × duration` 理论值偏差 > 30% 时黄条提示） |
| FR-5.7 | 刷新节奏 | SSE 每 1s 推一次聚合帧（服务端聚合，不推原始样本，避免带宽爆炸）；前端环形缓冲保留最近 120 点（2 分钟） |
| FR-5.8 | 断流降级 | SSE 断开后前端停止追加，保留已有点并显示「实时流已断开（第 N 秒），结论仍会写回」 |

### 6.6 结果与报告（FR-6）

结果区固定四块（与技能 §9 输出标准对齐，缺一不可）：

| 块 | 内容 |
|---|---|
| ① 总览 | 请求数 / 断言错误率 / **真实缺陷率** / P50·P95·P99 / 平均 RT / 429 占比 / 执行模式（原生 or 回放） |
| ② 关键端点 | 按 `comparison.key_endpoints`（title + method + path_substr）匹配，before/after 对照（TPS / P95 / 错误率） |
| ③ 全端点表 | 每端点：样本、错误率、P50/P95/P99、断言失败数，按错误率降序 |
| ④ 结论声明 | 模式（`jmeter` / `python_replay`）、脚本指纹、生效配置快照 hash、样本文件路径、磁盘告警、基线可比性说明 |

| 编号 | 需求 | 细则 |
|---|---|---|
| FR-6.1 | 门禁判定 | 结论区顶部一条：`通过 / 未通过`（错误率、P95 双门禁），未通过标红并列出超限项 |
| FR-6.2 | 分组折叠 | 端点按 `endpoint_groups` 分组（重计算读 / AI 导出 / 其它），默认展开前两组非空 |
| FR-6.3 | 资源峰值 | sidecar 开启时显示 `RSS 峰值 / 私有内存 / CPU 峰值 / 告警`；超过 `max_rss_mb` 标黄并给「逼近 -Xmx」解释 |
| FR-6.4 | 基线对比 | 表格三列（指标 / 基线 / 本轮 / 变化%）；端点集合不一致时表头加黄标「非 apple-to-apple」 |
| FR-6.5 | 导出 | `markdown`（默认）/ `csv`（端点表）/ `json`（原始聚合）；文件名 `perf-<scenario>-<threads>-<yyyyMMddHHmm>.md` |
| FR-6.6 | 报告路径 | 落项目 `output/results/`，卡片显示相对路径 + 「打开目录」；桌面端可直开 |
| FR-6.7 | 历史 | 最近 10 条 run（`keep_count`），按时间倒序，显示档位/结论/门禁；只读，不重跑 |

### 6.7 失败语义与文案（FR-7）

| 错误码 | 触发 | 文案（前端不重拼第二套，用服务端 `hint`） |
|---|---|---|
| `PERF_ENV_MISSING` | 强制 jmeter 模式但无 Java | 「未找到 Java/JMeter。可切换 `auto` 用内置回放引擎等价重放，或去设置页配置路径」 |
| `PERF_TARGET_UNREACHABLE` | 健康探针连续失败 | 「目标地址不可达（已重试 N 次）。确认服务已启动，或开启沙箱由 MTask 拉起」 |
| `PERF_JMX_UNSUPPORTED` | 自检遇不支持采样器 | 「脚本含 WebSocket/JSR223 采样器，回放引擎不支持；请改用 `jmeter` 模式或裁剪脚本」 |
| `PERF_RATE_LIMITED` | preflight 突发或 smoke 运行中命中 429 | 「限流未真正关闭（突发 100 次出现 N 个 429）。压测数据将被污染，已中止；请临时放行后重试」；detail 必须标明 `stage=preflight/smoke` |
| `PERF_SAMPLE_LOW` | 样本 < min_output_lines | 「有效样本不足（N < 10），可能登录瞬态失败或被中断；已自动重跑一次，仍不足」 |
| `PERF_SANDBOX_FAILED` | 端口不可清 / 非新实例 | 「沙箱端口 8011 被非本次拉起的进程占用（pid xxx）。已尝试清理 N 次；请换端口或先停旧实例」 |
| `PERF_409_RUN_BUSY` | 并发超限 | 「已有压测在跑（上限 1），超限不排队」 |
| `PERF_IO_FAILED` | 磁盘不足 / JTL 写失败 | 「结果写入失败（剩余 N GB）。HTML 报告额外占用，可先只跑 `-l` 不带报告」 |
| `PERF_AGGREGATE_FAILED` | 原始样本缺失/截断，退化逐行正则仍失败 | 「聚合失败：样本文件缺失或截断（N 行）。可重跑；或先只跑 `-l` 保留原始样本再聚合」 |
| `PERF_RUN_STALE` | `running` 超 30 分钟无心跳（系统级） | 「本轮超 30 分钟未心跳，服务端已回收为 failed；进程/端口状态请刷新核对」 |

### 6.8 回写与联动（FR-8）

| 编号 | 需求 | 细则 |
|---|---|---|
| FR-8.1 | 缺陷回写 | 仅 `defect_codes/prefixes` 命中（000/405/5xx）才建待办；标题 `【性能】<method> <path> · <code 分布>`；描述含 runId、样本路径、断言/HTTP/缺陷三口径；`linked_task_id` 回填 run |
| FR-8.2 | 汇总单 | 超过 50 条合并 1 条 `【性能】本轮 N 个端点异常`，正文给 Top 5 端点 |
| FR-8.3 | 结论写回任务 | 若 run 由任务发起（`taskId` 非空），结论摘要写入该任务 result 的「验证」段，不覆盖既有内容 |
| FR-8.4 | 事件广播 | `perf:run`（started/stage/finished/aborted/failed）、`perf:report`（生成完成）；卡片与历史页订阅，跨页不手动刷新 |
| FR-8.5 | 历史资产 | run 结论 + 报告随项目沉淀/归档（复用 `ArchiveService` 的沉淀/归档/purge 链路）；purge 时 `perf_*` 三表一并删除、报告文件保留 7 天、任务上的「性能」标签移除 |
| FR-8.6 | 测试菜单联动 | 若脚本按 `node_code` 关联测试节点（P1），run 结果作为该节点「性能体检」数据源；不写 `test_runs`，避免两套运行语义混用 |

### 6.9 权限与审计（FR-9）

| 动作 | 权限 | 审计 |
|---|---|---|
| 发起 run | 项目成员及以上；token 需具备写权限（按 L-10 方案 A，与 `tasks:write` 同级） | `mtask_perf_run_start`（含目标地址、脚本指纹、档位、模式） |
| 中止 run | 发起人或管理员 | `mtask_perf_run_abort`（含是否服务端确认） |
| 回写缺陷 | `tasks:write` | `mtask_perf_issue_writeback`（数量/去重/失败点名） |
| 删除 run | 管理员 | `mtask_perf_run_purge`（软删 + 报告文件保留 7 天） |
| 读取 | 项目可见范围 | 不审计（读量大） |

### 6.10 跨模块联动契约（L-01~L-10）

> 本节为 v1.1 新增，是**实现期的接口文档**：改代码前逐条核销，改完在 PR 描述里引用编号。编号体系沿用 T06393 的 L-xx 约定。

| ID | 断点 | 契约（实现口径） | 落位文件 |
|---|---|---|---|
| **L-01** | 卡墙顺序/收藏/拖拽 | ① 新卡注册即进 `defaultCardKeys`；② 用户 `cardOrder` 不含新卡时**追加末尾**（不强行插到 Sonar 后，避免覆盖手工排序）；③ `cardFavorites` 不预置，收藏默认关闭；④ 拖拽/收藏/恢复默认顺序与现有 11 张卡同一套行为，不新增交互 | `web/src/pages/ReportPage.tsx`（`reportCards`、`orderedReportCards`） |
| **L-02** | 互斥展开 | 三处同时落位：`panelSetters` 加 `jmeterPerf: setShowJmeterPerf`、`panelOpen` 加同名、`PanelKey` 由 `keyof` 自动扩展；状态用 `useSessionState('report.showJmeterPerf', false)`；展开本卡即收起其余 11 张 | `ReportPage.tsx`（1326-1365 的 `panelSetters`/`panelOpen`/`togglePanel`） |
| **L-03** | 共享 `git.scope` 的变更联动 | ① 范围变更 → **300ms 防抖**后重拉 `/perf/env` 与 `/perf/jmx`；② 已选脚本不在新列表 → 清空并提示「脚本已不在当前范围」；③ 跨空间**不阻断执行**（压测不依赖仓库），但卡墙仍按 `gitEnvBlocked` 呈灰卡——灰卡只表示"面板内有配置入口"，开始按钮在面板内独立判定；④ 文案复用 `envUnreadyText()` | `ReportPage.tsx`（`gitEnvBlocked/onSonarEnvDown` 同款上抛）、`JmeterPerfPanel.tsx` |
| **L-04** | 与 Sonar 卡的资源竞争 | 同项目**互斥**：`GET /perf/env` 返回 `busyBy: 'sonar' \| 'perf' \| null`；Sonar 扫描中 → 开始按钮禁用 + 「扫描进行中，压测 P95 会失真」；压测中 → Sonar 卡同样提示。服务端 `POST /perf/run` 再校验一次（防前端绕过） | `PerfRunService.ts`、`SonarScanPanel.tsx`（读 `busyBy`） |
| **L-05** | 缺陷回写缺派生溯源 | 待办必带 `derivedFrom`（源任务 id，无则项目 id）、标题前缀 `【性能】`、描述含 `runId / 样本路径 / 码分布 / 三口径 / runId 深链`；`perf_runs.linked_task_id` 回填；result 的「本次回写」写明建单编号；7 天内同指纹不重复 | `PerfWriteback.ts`、`TaskService.ts` |
| **L-06** | 历史资产联动 | 复用 `ArchiveService`；`perf_*` 三表随项目 purge 删除、报告文件保留 7 天、任务「性能」标签移除；归档后 `perf_runs` 只读，不可再写回 | `ArchiveService.ts`、`routes/history.ts` |
| **L-07** | 与测试菜单 | 关联来源=**脚本显式映射**：`phases[].node_code`（可选）。缺省则不做联动，禁止用 path 猜测；联动时只作「性能体检」数据源展示，**不写 `test_runs`**（避免两套运行语义混用） | `jmeter-config.yml`（`phases[].node_code`）、`JmeterPerfResult.tsx` |
| **L-08** | 设置页、配置文件与运行级 override 的边界 | 划清三层：**环境类**（JMeter 路径、`JAVA_HOME`、默认执行模式、默认沙箱端口/工作目录）存 `AppSettings`，仅在独立菜单 `settings?tab=jmeter` 维护，交互参照 SonarQube 设置页；**配置默认值类**（线程档/门禁/缺陷码/端点组/百分位）只读 `jmeter-config.yml`，设置页与卡片均展示生效值；**运行级 override**（本轮线程/时长/门禁/开关）可编辑并落 `localStorage`，必须标记“已覆盖默认值”，不得写回配置文件 | `settingsTabs.ts`、`JmeterSettingsTab.tsx`（新增）、`perfSettings`（新增）、`SettingsService.ts`、`JmeterPerfPanel.tsx` |
| **L-09** | SSE 事件命名空间 | `/perf/run/stream` 事件统一加前缀 `perf.`（`perf.job` / `perf.stage` / `perf.metric` / `perf.log` / `perf.done` / `perf.aborted` / `perf.error`），payload 带 `feature:'perf'`；前端按 URL 分流，**不复用** Sonar 的 store/reducer | `routes/perf.ts`、`web/src/api/sse.ts` |
| **L-10** | 权限 scope 体系 | 二选一并写死：**A（推荐，0 改动）** 沿用现有 token 权限模型，`mtask_perf_run_start` 要求与 `tasks:write` 同级写权限；**B** 新增 `perf:run`/`perf:read` scope，需同步改鉴权中间件（+0.5 天）。选 A 则 §6.9 的 scope 列按此改写 | `server/src/mcp/server.ts`、鉴权中间件 |


---

## 7. 数据模型与接口

### 7.1 新增表（DDL 摘要）

```sql
-- 一次压测运行（P0）
CREATE TABLE perf_runs (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL,
  task_id           TEXT,                    -- 由任务发起时非空
  linked_task_id    TEXT,                    -- 缺陷回写后回填的待办（FR-8.1）
  auth_ref          TEXT,                    -- 令牌引用 id（env/file/literal 三选一，明文不落库）
  mode              TEXT NOT NULL,           -- auto|jmeter|python_replay（记录最终生效值）
  target_base_url   TEXT NOT NULL,
  sandbox_enabled   INTEGER NOT NULL DEFAULT 1 CHECK (sandbox_enabled IN (0,1)),
  sandbox_port      INTEGER,
  scenario          TEXT NOT NULL,           -- 压测场景：reads/writes/...（执行阶段统一用 stage）
  jmx_path          TEXT NOT NULL,
  jmx_sha256        TEXT NOT NULL,           -- 脚本指纹
  threads           INTEGER NOT NULL CHECK (threads > 0),
  ramp_sec          INTEGER NOT NULL CHECK (ramp_sec >= 0),
  duration_sec      INTEGER NOT NULL CHECK (duration_sec > 0),
  gate_err_pct      REAL CHECK (gate_err_pct IS NULL OR gate_err_pct BETWEEN 0 AND 100), -- NULL=不门禁，单位：%
  gate_p95_ms       REAL CHECK (gate_p95_ms IS NULL OR gate_p95_ms >= 0),
  config_snapshot   TEXT NOT NULL,           -- 生效配置 JSON（脱敏令牌）
  status            TEXT NOT NULL,           -- queued|running|passed|failed|aborted|blocked
  stage             TEXT NOT NULL,           -- preflight..report
  stage_idx         INTEGER NOT NULL DEFAULT -1,
  started_at        TEXT, finished_at TEXT,
  samples           INTEGER CHECK (samples IS NULL OR samples >= 0), -- 累计样本
  err_rate_assert   REAL CHECK (err_rate_assert IS NULL OR err_rate_assert BETWEEN 0 AND 1), -- ratio 0~1
  err_rate_http     REAL CHECK (err_rate_http IS NULL OR err_rate_http BETWEEN 0 AND 1),   -- ratio 0~1，HTTP 层口径
  err_rate_defect   REAL CHECK (err_rate_defect IS NULL OR err_rate_defect BETWEEN 0 AND 1), -- ratio 0~1
  rate_limit_hits   INTEGER CHECK (rate_limit_hits IS NULL OR rate_limit_hits >= 0), -- 429 数
  p50_ms REAL CHECK (p50_ms IS NULL OR p50_ms >= 0),
  p95_ms REAL CHECK (p95_ms IS NULL OR p95_ms >= 0),
  p99_ms REAL CHECK (p99_ms IS NULL OR p99_ms >= 0),
  avg_ms REAL CHECK (avg_ms IS NULL OR avg_ms >= 0),
  tps_avg           REAL CHECK (tps_avg IS NULL OR tps_avg >= 0),
  gate_result       TEXT,                    -- pass|fail|skip
  baseline_run_id   TEXT,                    -- 对比基线
  comparable        INTEGER,                 -- 1=apple-to-apple
  report_path       TEXT,
  sample_path       TEXT,                    -- jtl/jsonl
  resource_csv      TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  deleted_at        TEXT,                    -- 软删时间（FR-9 删除 run；报告文件保留 7 天）
  archived          INTEGER NOT NULL DEFAULT 0,
  history_at        TEXT
);
CREATE INDEX idx_perf_runs_proj ON perf_runs(project_id, created_at DESC);

-- 阶段流水（P0，用于「阶段耗时画像」与失败定位）
CREATE TABLE perf_run_stages (
  id        TEXT PRIMARY KEY,
  run_id    TEXT NOT NULL,
  stage     TEXT NOT NULL,
  idx       INTEGER NOT NULL,
  entered_at TEXT NOT NULL,
  left_at   TEXT,
  ok        INTEGER,                -- 1/0/NULL（进行中）
  detail    TEXT                    -- 失败原因 / 关键数字（如 "429:37/100"）
);
CREATE INDEX idx_perf_stage_run ON perf_run_stages(run_id, idx);

-- 端点聚合（P0，报告与对比都由它生成）
CREATE TABLE perf_endpoints (
  id        TEXT PRIMARY KEY,
  run_id    TEXT NOT NULL,
  label     TEXT NOT NULL,
  method    TEXT,
  path      TEXT,
  group_name TEXT,
  samples   INTEGER NOT NULL CHECK (samples >= 0),
  err_http INTEGER NOT NULL CHECK (err_http >= 0),
  err_assert INTEGER NOT NULL CHECK (err_assert >= 0),
  err_defect INTEGER NOT NULL CHECK (err_defect >= 0),
  p50_ms REAL, p95_ms REAL, p99_ms REAL, avg_ms REAL,
  codes_json TEXT                    -- {"200":1200,"500":12,"429":0}
);
CREATE INDEX idx_perf_ep_run ON perf_endpoints(run_id);
```

> 实时曲线**不落库**：只在前端环形缓冲与 SSE 帧里存在，避免每秒写库。落库的是阶段边界、端点聚合与终态指标。

### 7.2 REST API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/perf/env?projectId=` | 环境探测：`{ ok, java, jmeter, mode, sandbox, jmx[], limits, busyBy }`；`busyBy: 'sonar' \| 'perf' \| null` 按项目返回 |
| GET | `/perf/jmx?projectId=` | 脚本列表（路径、场景、采样器数、断言数、sha256） |
| POST | `/perf/run` | 发起（body 见 §7.3），返回 `{ runId }`；SSE 另开 |
| GET | `/perf/run/stream?runId=` | SSE wire events：`perf.job / perf.stage / perf.metric / perf.log / perf.done / perf.aborted / perf.error` |
| GET | `/perf/run/running` | 找回：进行中的 run（含 `runId/stage`） |
| POST | `/perf/run/stop` | 中止 `{ runId }` |
| GET | `/perf/runs?projectId=&limit=10` | 历史 run |
| GET | `/perf/run/:id` | 单次详情（含端点表、阶段耗时、声明） |
| GET | `/perf/run/:id/report?format=md\|csv\|json` | 导出 |
| POST | `/perf/run/:id/writeback` | 回写缺陷（`{ threshold:['000','405','5xx'], max:50 }`） |
| DELETE | `/perf/run/:id` | 软删（管理员；`deleted_at` 置位，报告文件保留 7 天，`perf_*` 行归档） |

### 7.3 发起请求体（与配置分区一一对应）

```json
{
  "projectId": "prj_mtask",
  "taskId": null,
  "targetBaseUrl": "http://127.0.0.1:{port}",
  "auth": { "from": "env", "ref": null },
  "mode": "auto",
  "sandbox": { "enabled": true, "port": 8011, "cwd": "perf/sandbox" },
  "scenario": "reads",
  "jmxPath": "perf/reads.jmx",
  "profile": "load50",
  "threads": 50, "rampSec": 10, "durationSec": 60,
  "gate": { "errPct": 1.0, "p95Ms": 800 },
  "resourceMonitor": { "enabled": true, "sampleIntervalSec": 2, "maxRssMb": 2000 },
  "baselineRunId": null,
  "writeback": { "enabled": true, "codes": ["000", "405", "5xx"], "max": 50 }
}
```

### 7.4 SSE 事件

| 事件 | 负载 |
|---|---|
| `perf.job` | `{ runId, mode }` |
| `perf.stage` | `{ stage, idx, elapsedMs }` |
| `perf.metric` | `{ t, tps, avgMs, p95Ms, httpErrPct, active, samples }`（1s 一帧） |
| `perf.log` | `{ line }` |
| `perf.done` | `{ runId, summary, endpoints[], gate, baseline, resource, reportPath, mode }` |
| `perf.aborted` | `{ runId, confirmed: true }` |
| `perf.error` | `{ kind, error, hint }` |

### 7.5 MCP 工具（供 Agent，与卡片同一份 run 记录）

| 工具 | 作用 | 权限（按 L-10 方案 A） |
|---|---|---|
| `mtask_perf_env` | 环境探测 | 读 |
| `mtask_perf_run_start` | 发起压测 | 写（与 `tasks:write` 同级） |
| `mtask_perf_run_status` | 状态 + 阶段 + 最近指标 | 读 |
| `mtask_perf_run_report` | 结论（总览/端点/门禁/声明） | 读 |
| `mtask_perf_run_abort` | 中止 | 写 |
| `mtask_perf_issue_writeback` | 回写缺陷 | 写 |

---

## 8. 状态机

```
queued ──▶ running ──┬──▶ passed   （全阶段 ok 且门禁 pass/skip）
                     ├──▶ blocked  （全阶段 ok 但门禁 fail）
                     ├──▶ failed   （任一门禁阶段 error）
                     └──▶ aborted  （用户中止，服务端已确认）
```

- `aborted` 未获确认时不改终态，落 `failed` 并在 result 里写明「中止状态未知」（禁止谎报已回收）。
- 徽标映射：`passed`→绿、`blocked`→黄、`failed`→红、`aborted`→灰、`running`→转圈；**环境缺失不产生 run，不进徽标**（走卡墙灰卡，见 L-03）。
- `running` 超 30 分钟无心跳 → 服务端置 `failed`（`PERF_RUN_STALE`），前端徽标同步。
- 阶段机不可回退：`stage_idx` 单调递增；重试新开 runId，不复活旧记录。

---

## 9. UI/UX 设计

### 9.1 视觉基线

- 纯白卡片 + 蓝色主色（`--accent #2563eb`），与 MTask 能力卡片一致；状态色：绿 `#16a34a` / 黄 `#d97706` / 红 `#dc2626`。
- 边框 1px `--border`，圆角 10，阴影仅在 hover 出现（`0 8px 22px rgba(16,24,40,.07)`）。
- 字体：标题 13px/600，正文 12px，数字 `tabular-nums` 防跳动。
- 暗色模式跟随 `prefers-color-scheme`，图表网格线用 `--border` 变量。

### 9.2 面板布局（宽屏 2 列）

```
┌──────────────────────────────────────────────────────────────┐
│ ⚡ JMeter 性能测试      ⓘ 原生JMeter 5.6.3/Java21  [重探] [×] │
├───────────────────────────────┬──────────────────────────────┤
│ ① 压测范围                     │ ③ 执行                       │
│  环境就绪 · JMeter 5.6.3 / Java 21  [JMeter 设置]            │
│  项目 ●MTask                       │ [▶开始] [■中止] [↻重试] [↓导出]│
│  目标 http://127.0.0.1:8011   │  阶段 ①预检 ②自检 ③沙箱 …    │
│  脚本 reads.jmx · 4采样/3断言 │  ┌ 实时指标 ───────────────┐ │
│  模式 ◉auto ○jmeter ○回放     │  │ TPS 638  RT 402  P95 410 │ │
│  沙箱 ☑ 端口 8011             │  │ [TPS 曲线][P95 曲线]     │ │
│                               │  └────────────────────────┘ │
│ ② 参数与门禁                  │  控制台 ▸                   │
│  档位 smoke/load10/load50/…   │  ┌ 结果 ───────────────────┐│
│  门禁 错误率≤1% P95≤800ms     │  │ 门禁 通过 · TPS +54.9%  ││
│  资源监控 ☑  基线对比 ☑       │  │ 总览 / 关键端点 / 全端点 ││
│  缺陷回写 ☑ 000/405/5xx       │  └────────────────────────┘ │
└───────────────────────────────┴──────────────────────────────┘
```

- 窄屏（< 900px）单列：范围 → 参数 → 执行，实时图固定 2:1 高度。
- 卡片展开互斥：展开本卡即收起其他卡（Sonar/Git 采集等），与 `togglePanel` 同口径。

### 9.3 关键交互

| 场景 | 反馈 |
|---|---|
| 环境缺失 | 黄条 + 原因 + 「JMeter 设置」按钮，深链 `settings?tab=jmeter`；开始按钮禁用并带 `title` 说明（不弹错误框） |
| 预检命中 429 | 阶段 ① 红叉，结论区直接给「限流未关」与放行指引，不给下载按钮（无数据可导） |
| 实时进行中 | 数字平滑过渡（CSS `transition` 120ms），曲线右侧追加点并淡入；TPS 曲线描线动画 |
| 门禁未过 | 结论区顶部红条 + 超限项点名；卡片徽标 `blocked` 黄 |
| 中止中 | 按钮变「中止中…」+ 文案「正在等待服务端回收进程与沙箱」；确认后显示「已中止，沙箱与进程已回收」 |
| 中止未确认 | 红色文案「已发出中止指令，15 秒内未获确认，状态未知，请刷新核对」——不使用「已回收」 |
| 基线不可比 | 对比表头黄标「非 apple-to-apple（基线含 3 个当前已消失的端点）」 |
| 报告导出 | 点击即生成并下载，按钮短暂显示「已生成 1.2MB」 |

### 9.4 动效规范（DEMO 与实现一致）

| 元素 | 动效 | 时长/曲线 | DEMO v1.2 现状 |
|---|---|---|---|
| 卡片展开 | 面板高度 + 淡入上移 | 280ms `cubic-bezier(.22,.8,.36,1)` | ✅ `panelIn` |
| 阶段徽标切换 | 当前项脉冲 + 前项打勾弹入 | 220ms | ⚠️ 有 pulse，缺打勾弹入 |
| 实时数字 | `tabular-nums` + 颜色过渡 | 120ms | ❌ 直接替换文本，无过渡 |
| 曲线追加 | 新点从 0.6 缩放淡入，线段描线（`stroke-dashoffset`） | 400ms / 1.1s | ❌ 整条重绘，无描线 |
| 门禁结果 | 红/绿条从左展开 | 320ms | ✅ `gateIn`（scaleX） |
| 中止未确认 | 文案黄→红呼吸一次（不循环） | 600ms 单次 | ❌ 缺该动效 |
| 降级 | `prefers-reduced-motion` 全部时长置 0.01ms | — | ✅ 已实现 |

> DEMO v1.2 已对齐二次评审的契约与交互修复，并新增「设置 → JMeter」独立菜单；上表 ❌/⚠️ 动效仍属实现期增强目标，本 DEMO 不宣称已完成数字插值、曲线描线、打勾弹入或中止呼吸。

### 9.5 移动端

- 卡片墙单列；面板全屏抽屉；实时图降为 1 张（TPS+RT 双轴），指标 KPI 2×3 网格。
- 不做脚本选择以外的编辑；发起/中止可用，报告查看为文本摘要。

### 9.6 文案规范

- 数字带单位：`638 req/s`、`402 ms`、`1.2%`、`1.94 GB`；变化率带符号 `+55.1%` / `-12.4%`。
- 不写「压测成功/失败」这类模糊词，写「门禁通过 / 未通过」「3 个端点 error_rate > 5%」。
- 模式必须显式：原生写 `JMeter 5.6.3 (JVM)`，回放写 `Python 回放（等价重放，非原生）`。

---

## 10. 非功能需求

| 类别 | 要求 |
|---|---|
| 实时性 | 指标帧 ≤ 1s 间隔，端到端延迟（采样 → 前端渲染）≤ 2s；SSE 断线 5s 内自动重连一次，失败则降级为「流已断开」 |
| 吞吐 | 单机 100 线程 / 60s（约 6k~30k 样本）不丢帧；前端环形缓冲固定 120 点，DOM 节点 ≤ 400 |
| 存储 | 样本文件保留 10 轮（`keep_count`）；`perf_runs` 行数按项目归档；端点聚合表每 run ≤ 200 行 |
| 安全 | 令牌不出现在报告/日志/配置快照（脱敏为 `***`）；目标地址仅 http/https；沙箱端口不得等于 dev/生产端口（服务端校验并拒绝） |
| 隔离 | 写压测默认强制 `sandbox.enabled=true` 且独立 data 目录；显式关闭时，对 `POST/PUT/DELETE` 场景弹二次确认「将在目标实例真实写数据」，取消则不发起，确认与关闭动作写审计日志 |
| 兼容 | Chrome/Edge 最后两版；离线可用（DEMO 零外部依赖）；不依赖 Electron 专有 API |
| 可观测 | 每次 run 落配置快照 hash；阶段耗时画像可查；失败必带 `kind` + 可执行 hint |
| 可访问性 | 阶段徽标带 `aria-label`；控制台 `role="log"`；颜色不作为唯一状态载体（同时给文字） |

---

## 11. 验收标准

| ID | 场景 | 前置 | 步骤 | 期望 |
|---|---|---|---|---|
| AC-01 | 卡片入口 | 汇报页 | 找到 JMeter 性能测试卡 | 标题/描述/hint 与 §5.1 一致；点击展开面板，其他卡收起 |
| AC-02 | 环境探测成功 | 有 Java+JMeter | 展开面板 | 右上角显示 `JMeter x.y / Java z`；开始按钮可用 |
| AC-03 | 环境缺失 | 无 Java | 展开面板 | 黄条 + 原因 + 「去设置页」；开始按钮禁用且 `title` 有说明；**不弹错误框** |
| AC-04 | 自动回退 | 无 Java、mode=auto | 开始压测 | 进入 `python_replay`，阶段正常推进；结论声明含「回放（非原生）」 |
| AC-05 | 脚本自检失败 | 含 WebSocket 采样器 | 开始 | 阶段 ② 失败，错误码 `PERF_JMX_UNSUPPORTED`，点名采样器，不进入冒烟 |
| AC-06 | preflight 限流拦截 | 目标限流未关 | 开始 | 阶段 ① 失败 `PERF_RATE_LIMITED`，文案含突发数与 429 数，结论区无下载按钮 |
| AC-07 | 样本不足自动重跑 | 登录瞬态失败 | 开始 | 冒烟阶段样本 < 10 → 自动重跑一次；仍不足报 `PERF_SAMPLE_LOW` |
| AC-08 | 正常执行 | 环境就绪 | 开始（load50） | 7 阶段依次点亮；实时 6 项指标刷新；控制台尾部滚动；完成后结论四块齐全 |
| AC-09 | 实时指标正确 | 运行中 | 读 5s 窗口 | TPS 与「样本数增量/秒」一致（±5%）；P95 与报告同算法 |
| AC-10 | 三口径错误率 | 注入 5xx | 完成 | 断言错误率、HTTP 错误率与真实缺陷率分列显示，数值可不同；不合并为单列 |
| AC-11 | 门禁通过 | 真实缺陷率 0.31%、P95 410ms、阈值 1%/800ms | 完成 | 结论顶部绿色「门禁通过」；卡片徽标 `passed` |
| AC-12 | 门禁未通过 | P95 1.2s | 完成 | 红色「未通过」列出 P95 超限；徽标 `blocked`；不回写成功结论 |
| AC-13 | 中止确认 | 运行中 | 点中止 | 服务端 `aborted` 帧到达 → 「已中止」；已启动沙箱时才声明进程与沙箱已回收 |
| AC-14 | 中止未确认 | 断流 + 15s 超时 | 点中止 | 文案为「状态未知，请刷新核对」；**不出现「已回收」** |
| AC-15 | 断流找回 | 运行中刷新页面 | 重进面板 | 读 `/perf/run/running` 回填阶段与 runId；提示实时输出需重发 |
| AC-16 | 并发闸 | 已有 run 在跑 | 再点开始 | `PERF_409_RUN_BUSY`；不排队；按钮恢复可用 |
| AC-17 | 沙箱端口冲突 | 8011 被非本次实例占用 | 开启沙箱开始 | 阶段 ③ 失败 `PERF_SANDBOX_FAILED`，给 pid 与处置建议 |
| AC-18 | 定向关停 | 运行中中止 | 观察进程 | 仅目标 pid（树）被终止；同机其他 java/node 进程存活 |
| AC-19 | 基线对比 | 两次同脚本 run | 开基线对比 | 三列表（基线/本轮/变化%）；端点集合一致时无黄标 |
| AC-20 | 基线不可比 | 基线含当前已移除端点 | 开基线对比 | 表头黄标「非 apple-to-apple」，并说明缺失端点数 |
| AC-21 | 资源峰值 | sidecar 开启 | 完成 | 显示 RSS/私有/CPU 峰值；超 `max_rss_mb` 标黄并解释「逼近 -Xmx」 |
| AC-22 | 缺陷回写 | 5xx 6.2% | 勾选回写 | 生成待办（含 runId/样本路径/码分布），`linked_task_id` 回填；7 天内同指纹不重复 |
| AC-23 | 报告导出 | 完成 | 点导出 md/csv/json | 文件名合规；md 含四块；csv 与端点表一致；JSON 可解析 |
| AC-24 | 历史 10 条 | 多次运行 | 打开历史 | 按时间倒序 ≤ 10 条，只读不重跑 |
| AC-25 | Agent 工具 | 有效 token | 调 `mtask_perf_run_start` | 返回 runId；`mtask_perf_run_report` 与卡片结论一致（同一份 run 记录） |
| AC-26 | 沙箱端口校验 | 沙箱端口=生产端口 | 保存参数 | 服务端拒绝并提示「沙箱端口必须与 dev/生产三分」 |
| AC-27 | 写压测二次确认 | sandbox 关闭 + 写场景 | 开始 | 弹确认「将在目标实例真实写数据」；取消则不发起；确认后写审计日志 |
| AC-28 | 令牌脱敏 | 任意 run | 查看配置快照/报告 | 不出现令牌明文 |
| AC-29 | JMeter 独立设置菜单 | 已登录、有设置权限 | 打开「设置」，在 SonarQube 后选择「JMeter」 | 独立菜单可搜索；左侧维护路径/JAVA_HOME/默认模式/沙箱默认值，右侧显示探测结果；保存后仅刷新卡片未 override 的默认值，不覆盖当前会话配置，也不修改 `jmeter-config.yml` |

---

## 12. 实施计划（文件级）

### 12.1 里程碑

| 阶段 | 范围 | 工期 | 出口 |
|---|---|---|---|
| P0 | 卡片 + 三段式面板 + 7 阶段机 + 实时指标 + 结果四块 + 门禁 + 中止语义 + 缺陷回写 | 3.5 周 | AC-01~AC-18、AC-22~AC-24、AC-26~AC-28 |
| P1 | 基线对比 + 资源监控 sidecar + 历史 10 条 + MCP 工具 + 场景生成 | 1.5 周 | AC-19~AC-21、AC-25 |
| P2 | 端点 ↔ 测试节点联动、报告曲线图、暗色主题细化、移动端 | 1 周 | 后置验收 |

### 12.2 服务端

| 文件 | 改动 |
|---|---|
| `server/src/services/PerfRunService.ts` | 新增：阶段机、SSE 广播、并发闸（含 L-04 与 Sonar 互斥）、中止确认、run 落库 |
| `server/src/services/PerfEngine.ts` | 新增：封装技能——`python_replay_engine.py`（`--selftest/--phase/--all/--report`）与 `run-jmeter.ps1`（`-TestPlan/-Threads/-RampUp/-Duration/-JMeterPath/-OutputDir/-GenerateReport`）；**两套 CLI 参数不同，禁止共用一套 argv 拼装** |
| `server/src/services/PerfAggregator.ts` | 新增：从 jsonl/jtl 聚合端点与百分位（与 `analyze_jtl.py` 同算法），三口径错误率 |
| `server/src/routes/perf.ts` | 新增：§7.2 全部路由 + SSE（事件带 `perf.` 前缀，见 L-09）；在 `routes/index.ts` 以 `import { perfApi } from './perf'` 注册（沿用现有子路由模式） |
| `server/src/services/PerfWriteback.ts` | 新增：缺陷 → 待办（复用 `TaskService` 去重与标签，带 `derivedFrom`，见 L-05） |
| `server/src/services/PerfSettings.ts` | 新增：环境类设置（JMeter 路径 / `JAVA_HOME` / 默认执行模式 / 默认沙箱端口与工作目录），与 §L-08 边界一致 |
| `server/src/services/ChangeBus.ts` | 追加 `perf:run` / `perf:report` |
| `server/src/services/ArchiveService.ts` | 增量：沉淀/归档/purge 覆盖 `perf_*`（**不是 `HistoryService.ts`——该文件不存在**） |
| `server/src/db/perfSchema.ts` | 新增：三表 DDL，在 `server/src/db/schema.ts` 里拼装（沿用现有 `*Schema.ts` 模块化模式，勿直接塞进 `schema.ts`） |
| `server/src/mcp/server.ts` | **集中注册**（现有 40+ 工具都在此文件 `server.registerTool`）：追加 §7.5 六个工具 + 权限校验；如需分文件，先抽 `perfTools.ts` 再 import 注册，二者择一并写进 PR |
| `server/src/db/schema.ts` | 增量：引入 `perfSchema`（一行拼装） |

### 12.3 前端

| 文件 | 改动 |
|---|---|
| `web/src/pages/JmeterSettingsTab.tsx` | 新增：参照 `SonarSettingsTab` 的「设置 → JMeter」独立页（左配置、右探测、只读默认值） |
| `web/src/pages/JmeterPerfPanel.tsx` | 新增：三段式面板（范围/参数/执行），环境区仅展示生效值与 JMeter 设置深链 |
| `web/src/pages/JmeterPerfResult.tsx` | 新增：结果四块 + 分组折叠 + 门禁条 |
| `web/src/ui/perfChart.tsx` | 新增：TPS / P95 双折线（SVG，零依赖），环形缓冲 120 点 |
| `web/src/pages/ReportPage.tsx` | 增量：能力卡位（`jmeter-perf`）、`useSessionState('report.showJmeterPerf')`、**`panelSetters`/`panelOpen`/`PanelKey` 三处落位**、互斥 toggle、`onPerfEnvDown` 上抛（L-01/L-02/L-03） |
| `web/src/ui/ReportCardIcon.tsx` | 增量：`jmeter-perf` 图标 |
| `web/src/api/sse.ts` | 复用 `streamEvents`；新增 `perf` 事件类型 |
| `web/src/ui/settingsTabs.ts` | 增量：在 SonarQube 后新增独立 `jmeter` 页签（label=`JMeter`，关键词含路径/JAVA_HOME/沙箱/压测） |

### 12.4 Skills / 测试 / 文档

| 路径 | 内容 |
|---|---|
| `skills/.../jmeter-performance-test/config/jmeter-config.yml` | 卡片默认值的唯一真值；卡片只读展示生效默认值，运行级 override 仅存 run/localStorage，不写回本文件 |
| `docs/PRD-JMeter性能测试卡片-T06418.md` | 本文件 |
| `docs/JMeter性能测试卡片-DEMO-T06418.html` | 单文件 DEMO |
| `web/tests/perf-panel.spec.ts` | 新增：AC-01~AC-18 关键路径 |

### 12.5 关键实现约束

1. **不硬编码业务值**：端口、端点、令牌、缺陷码全部来自 `jmeter-config.yml`；服务端不得内嵌常量。
2. **错误率从原始样本重算**：不信任 JTL `success` 字段；断言口径与缺陷口径分别统计。
3. **JTL 唯一命名**：`results/<scenario>_<threads>_<ts>.jtl`；禁止复用文件名（`-l` 是追加）。
4. **报告格式**：原生模式必须保证 `jmeter.save.saveservice.output_format=csv` 写入 `bin/user.properties`（`-J` 无效）。
5. **关停**：只走 `process_match` 定向；`never_global_kill` 为强制，代码层不提供全局杀路径。
6. **沙箱端口三分**：沙箱 / dev / 生产端口互不相同，服务端校验。
7. **两套 CLI 不共用 argv**：`python_replay_engine.py`（`--selftest/--phase/--all/--report`）与 `run-jmeter.ps1`（`-TestPlan/-Threads/-RampUp/-Duration/-JMeterPath/-OutputDir/-GenerateReport`）参数体系不同，`PerfEngine` 必须分支拼装，禁止把 `--selftest` 传给 ps1。
8. **同项目互斥**：压测与 Sonar 扫描不得同时跑（L-04），前端禁用只是提示，`POST /perf/run` 必须服务端再校验。

---

## 13. 风险与对策

| ID | 风险 | 影响 | 对策 |
|---|---|---|---|
| R-01 | Python 回放与 JMeter 原生结果不等价 | 换模式后基线不可比 | 结论声明强制标模式；跨模式对比直接标「非 apple-to-apple」 |
| R-02 | 同机负载生成器与服务端互相干扰 | 尾延迟虚高，误判服务慢 | 提示「同机 p95 仅供参考」，用中等并发 + 读场景 p50 作旁证 |
| R-03 | 有状态服务被写压测污染 | 数据损坏 | 默认强制沙箱 + 独立 data + 可逆夹具；显式关闭沙箱时必须二次确认并审计，确认前不得发起 |
| R-04 | 前端每秒帧导致长时间压测内存增长 | 页面卡死 | 环形缓冲 120 点 + 聚合帧（不推原始样本）+ DOM 复用 |
| R-05 | 429 与断言口径混淆 | 误开缺陷单 | 429 单列「限流污染」，不进入缺陷回写白名单 |
| R-06 | 中止后进程残留 | 端口占用、下轮失败 | 退出路径统一 `kill_sut`；`port_kill_retries` 兜底；阶段 ③ 显式校验 |
| R-07 | 报告文件膨胀 | 磁盘打满 | `keep_count=10`；导出按需生成；磁盘余量 < 2GB 时禁用 HTML 报告 |
| R-08 | 与「测试菜单」运行语义混用 | 两套 run 口径打架 | 明确：`perf_runs` 只做性能体检，不写 `test_runs`（FR-8.6） |

---

## 附录 A：调研来源清单

| 来源 | 用途 |
|---|---|
| https://github.com/apache/jmeter | 基座能力、CLI/dashboard、分布式模型 |
| https://github.com/Blazemeter/taurus | YAML 编排 + 多执行器；双层配置漂移的例证 |
| https://github.com/juliodelimas/jmeter-mcp-server | MCP 编排 JMX（JSON tree / node id / round-trip） |
| https://github.com/QAInsights/jmeter-mcp-server | MCP 只跑不编排的边界 |
| https://github.com/Breaking-IT/breaktest | JVM 开销痛点、实时结果、SLO 校验 |
| https://github.com/gatling/gatling 、https://github.com/grafana/k6 、https://github.com/locustio/locust | 代码化 / 阈值门禁 / 分布式对照 |
| BlazeMeter / OctoPerf / LoadNinja 官方与第三方评测（2026） | SaaS 形态、VUH 计费、实时报告与 APM 集成 |
| `skills/jmeter-performance-test/SKILL.md` + `config/jmeter-config.yml` + `references/*` | 技术边界、配置分区、口径与踩坑（本 PRD 实现约束的唯一依据） |

## 附录 B：指标口径

- **TPS** = 窗口内完成样本数 / 窗口秒数；报告用全程 `samples / duration`。
- **平均 RT** = `Σ elapsed / n`；**百分位**：升序后 `rank = p/100 × (n−1)`，线性插值（与 `analyze_jtl.py` 一致）。
- **断言错误率** = 不满足 JMX `Assertion.response_code` 的样本 / 总样本。
- **真实缺陷率** = `code ∈ defect_codes` 或 `code` 前缀命中 `defect_prefixes` 的样本 / 总样本；`expected_codes`（如 404）不计缺陷但计入断言口径。
- **429 占比** = `code=429` 样本 / 总样本；> 0 即在结论首行标「限流污染」。
- **门禁** = `真实缺陷率 ≤ gate.errPct` 且 `P95 ≤ gate.p95Ms`；任一未达即 `blocked`。

## 附录 C：默认参数

| 参数 | 默认 | 来源 |
|---|---|---|
| 模式 | `auto` | 「设置 → JMeter」环境设置；运行级可 override |
| 沙箱默认端口 / 工作目录 | 8011 / 项目 `output/perf-sandbox` | 「设置 → JMeter」环境设置；运行级可 override |
| 线程档 | `load50`（50 / ramp 10 / 60s） | `scenarios.thread_profiles` 只读默认值；运行级 override 落 `localStorage` |
| 门禁 | 真实缺陷率 ≤ 1%，P95 ≤ 800ms | 配置默认值；运行级 override 可清空/修改并落 `localStorage` |
| `min_output_lines` | 10 | 配置 `sandbox.min_output_lines` |
| `rate_limit_burst` | 100 | 配置 `sandbox.preflight` |
| `max_rss_mb` | 2000 | 配置 `resource_monitor.alert` |
| 百分位 | 报告 50/95/99，对比 50/90/95/99 | `report.percentiles` / `analysis.percentiles` |
| 历史 | 10 | `results.keep_count` |
| 并发 | 1（可调 2） | 服务端 `perf.scanLimit` 同族 |
