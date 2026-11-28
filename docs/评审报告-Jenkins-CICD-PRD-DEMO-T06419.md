# 评审报告：MTask「Jenkins CI/CD 集成」PRD 与 DEMO（T06419）

> 评审对象：`docs/PRD-Jenkins-CICD集成-T06419.md`（v1.0 / 604 行 / `f576caf`）／`docs/Jenkins_CICD_Demo.html`（v1.0 / 1469 行 / `f576caf`）
>
> 评审日期：2026-11-28 ｜ 评审人：产品/架构（AI 辅助） ｜ 结论：**退回修订，不建议直接作为开发基线**
>
> 方法：PRD 全文通读 + DEMO 源码逐段核对 + 仓库现状逐文件核对 + Playwright 30 项主线回归 + 9 组专项探针 + 390/760 响应式实测
>
> **本轮只新增本报告与 4 张证据截图，未改动 PRD / DEMO，也未回写 T06419 任务状态。**

---

## 1. 结论摘要

**一句话**：业务骨架、技能取材和 Sonar 范式借鉴是可信的；但 **门禁语义、卡片基线、阶段开关、阶段数据源** 四处会让开发直接跑偏，DEMO 另有 **7 个功能/视觉硬伤 + 1 个无障碍缺口**。当前版本可作为评审稿，**不能作为开发基线定稿**。

| 维度 | 权重 | 得分 | 依据 |
|---|---:|---:|---|
| 需求完整性 | 20% | 8.0 | 13 章 + 3 附录；17 个接口、5 张表、20 条 AC；竞品 3 家 + 技能基线 |
| 内部一致性 | 20% | 5.5 | 门禁、卡片数、状态枚举、日志行数、同名 Job 规则至少 8 处互相矛盾 |
| 可实施性 | 20% | 6.0 | 阶段 API 取值错误；17 个接口无请求/响应契约；工期合计算错 |
| 联动闭环 | 15% | 6.0 | 卡片/设置/菜单均有落位描述，但缺 `panelSetters` 等三处状态机与设置渲染落位 |
| UI 与动效 | 15% | 5.5 | DEMO 单选/复选被全局 `input` 样式拉爆；390 列表/步骤条被裁切 |
| 验证证据 | 10% | 6.5 | 30/30 全绿，但只覆盖 happy path；门禁失败、编辑目录、未构建详情均未测 |
| **加权** | | **6.3** | 修订完成 B-01~B-07 后可达 8.0+ |

**放行条件（缺一不可）**：

1. 先拍板 §8 的 5 个决策（门禁口径、卡片基线、阶段开关、前端部署范围、同名 Job 规则）；
2. 修完 §3 的 7 个阻断项（B-01~B-07）；
3. 修完 §5 的 7 个 DEMO 硬伤（D-01~D-07），并把负向用例纳入回归；
4. 用 §7 的 10 条 DoD 复验，再谈动效与打磨。

---

## 2. 评审范围与方法

### 2.1 读了什么

| 对象 | 范围 | 目的 |
|---|---|---|
| PRD | 全文 604 行（§1~§13 + 附录 A~E） | 需求、接口、DDL、AC、实施计划逐节核对 |
| DEMO | 全文 1469 行（CSS、`S` 状态、`FUNCS`、`renderFnGrid`、`renderJobs`、`startBuild`、`openDetail`、`ensureLog`、`editJob`、`buildScript`） | 交互实现与 PRD 条款对照 |
| `web/src/pages/ReportPage.tsx` | 1267~1560（面板状态、`panelSetters`、`panelOpen`、`reportCards`、`cardOrder`） | 卡片墙真实机制与位序 |
| `web/src/ui/settingsTabs.ts` | 全文（19 个页签、Sonar/JMeter 顺序、命令面板单源） | 设置页新增落位 |
| `web/src/pages/SettingsPage.tsx` | 29~30、212~213（Sonar/JMeter 子页 import 与条件渲染） | 设置页签并非“只改一处”的证据 |
| `web/src/pages/SonarSettingsTab.tsx` | 113（`ProbeLine`）、260（测试）、326（1024 断点）、395~399（Token 三按钮）、542~550（右栏探针） | “逐条对齐 Sonar”是否成立 |
| `web/src/pages/CommandPalette.tsx` | 49（动态消费 `SETTINGS_TABS`） | AC-01 命令面板直达的结构基础 |

### 2.2 跑了什么

- `pwtest/check-jenkins-demo.js`：30 项主线回归，`errors=[]`；
- `pwtest/probe-review.js`：9 组专项探针（保存未测试、卡片门禁、向导放行、编辑目录、未构建详情、初始 running、760/390 溢出、Esc、aria）；
- `pwtest/probe-responsive.js`（本轮新增）：390 列表与向导的容器/内容宽度测量；
- 截图 4 张，存于 `docs/evidence/T06419-review/`。

### 2.3 判定口径

- **B（阻断）**：不改会让实现偏离 PRD，或让某条 AC 永远无法成立；
- **C（重要）**：不改会误导开发、造成返工或安全缺口，但不至于让主流程跑不通；
- **D（DEMO 缺陷）**：DEMO 自身的可复现 bug 或视觉/响应式硬伤；
- **U（打磨）**：体验项，可进 P1/P2。

---

## 3. 阻断级发现（B-01~B-07）

### B-01 门禁语义自相矛盾：保存即放行，探针失败也能进向导

| 位置 | 原文/行为 | 冲突点 |
|---|---|---|
| PRD §FR-2 第 199 行 | “任一项失败……**仍允许保存**，但能力中心卡显示「环境未就绪」” | 保存 ≠ 健康 |
| PRD §FR-3 第 210 行 | “设置未配置**或四项探针未通过** → 卡显示「环境未就绪」，展开只显示引导卡，不展示向导” | 探针失败应阻断 |
| PRD AC-05 第 495 行 | “**保存成功** → 查看能力中心 Jenkins 卡 → 「环境未就绪」徽标消失” | 保存即视为就绪 |
| DEMO 554/758/636-639/826 | `configured=false` → 保存时无条件置 `true`；`renderConn` 只看 `configured`；`renderFnGrid` 只看 `configured` | 与 FR-2/FR-3 直接冲突 |

**实测证据**（空 Token 直接保存，不点连接测试）：

```json
{
  "connText": "Jenkins 已连接",
  "probeSummary": "未测试",
  "cardBlockedAfterSaveNoTest": false,
  "wizardOpenAfterSaveNoTest": true
}
```

**影响**：这是整个功能的安全闸。当前 DEMO 会让用户在“未认证、未探测、未测试”的状态下创建/覆盖 Jenkins Job；开发若照 AC-05 实现，FR-2/FR-3 的门禁条款全部作废。

**建议修法（双状态，不要单布尔）**：

- `configured`：仅表示“地址/凭据已保存”，允许保存失败探针；
- `healthy`：最近一次四项探针 4/4 通过，且 `lastTestAt` / `configHash` 与当前配置一致；任一字段改动即失效；
- 卡片/向导门禁 = `healthy`；列表顶部黄条 = `configured && !healthy`（提示“已保存但连接异常，去重测”）；
- AC-05 改为“保存成功**且四项探针 4/4** → 徽标消失”；AC-06 保持“未配置 → 引导卡”；
- DEMO：`testConnection()` 成功后置 `healthy=true`；`saveSettings()` 不再置 `healthy`；`renderFnGrid` 改判 `configured && healthy`；字段编辑监听里置 `healthy=false`。

### B-02 能力卡基线错误：PRD 写“12→13”，真实是“10→11”

| 位置 | 原文 | 仓库事实 |
|---|---|---|
| PRD 第 25 行 | “现有 12 张功能卡（11 张 AI/工具卡 + JMeter）” | `ReportPage.tsx` 1468~1558 实际 **10 张** |
| PRD 第 143 行 | “能力中心（现有 12 张卡 → 第 13 张）” | 新增 Jenkins 应为**第 11 张** |
| PRD 第 589 行 | “13 张卡（前 12 张沿用现状，第 13 张 Jenkins）” | DEMO 确有 13 张，但含 2 张已迁走的卡 |

**代码证据**：`ReportPage.tsx` 1468~1558 的 10 张卡为 `ai-import / prd-gen / prd-import / tc-gen / kickoff-ppt / summary-ppt / review-lecture / git-extract / sonar-scan / jmeter-perf`。T06579 注释（1475~1476 行）明确：**离线周报生成 / AI 周报生成已迁至 AI 分析能力 Sheet，功能卡片 Sheet 只保留其余 9 张**；T06641 注释（1548 行）仍写 JMeter“第 12 张”，是迁移前的旧口径，PRD 继承了这个旧口径。

**DEMO 证据**：`FUNCS` 806~819 共 13 项，其中 808 `offline`、809 `ai-live` 正是已迁走的两张；因此 Jenkins 实际是第 11 张，不是第 13 张。

**影响**：AC-01/AC-06 的卡位验收、截图评审、后续卡墙排序都会被错误基线带偏；DEMO 第一眼就与真实产品不一致。

**建议**：

- PRD 三处改为“现有 10 张 → 新增第 11 张，紧随 JMeter”；
- DEMO 删除 `offline`、`ai-live` 两张，`cardCount` 自动变 11，Jenkins 卡位与真实产品一致；
- 顺手修 `ReportPage.tsx` 1548 行“第 12 张”的过期注释（可选，但不修会继续误导下一份 PRD）。

### B-03 阶段开关集合不一致：PRD 9/6 个，向导与 DEMO 只有 7 个，且参数名不同

| 来源 | 内容 |
|---|---|
| PRD §2.3 第 94 行 | 后端 9 个：`SKIP_CODE_PULL / SKIP_MAVEN_BUILD / SKIP_SONAR / SKIP_BACKUP / SKIP_UPLOAD / SKIP_CONFIG_REPLACE / SKIP_REDIS / SKIP_ZOOKEEPER / SKIP_BEMP_SERVED`；前端 6 个：`SKIP_CODE_PULL / SKIP_NPM_BUILD / SKIP_SONAR / SKIP_BACKUP / SKIP_UPLOAD / SKIP_NGINX` |
| PRD §FR-4 第 217 行 | 向导只暴露 7 个：Sonar/备份/上传/配置替换/Redis/ZK/服务启动 |
| PRD §FR-6 第 245 行 | “`parameters`……**全部 `SKIP_*`**（boolean，默认按阶段开关）” |
| DEMO 869 行 | `stages` 只有 7 个：sonar/backup/upload/config/redis/zk/serve |
| DEMO 1147~1155 行 | 只生成 `SKIP_SONAR / SKIP_BACKUP / SKIP_UPLOAD / SKIP_CONFIG / SKIP_REDIS / SKIP_ZK / SKIP_SERVE`；前端无 `SKIP_NGINX` |

**两个问题叠加**：

1. **数量不一致**：代码拉取、Maven/npm 打包不可控；FR-6 的“全部 SKIP”无法成立；AC-08 的“关闭全部阶段开关”到底关 7 个还是 9 个没有定义。
2. **参数名不一致**：DEMO 用 `SKIP_CONFIG / SKIP_ZK / SKIP_SERVE`，PRD/技能基线用 `SKIP_CONFIG_REPLACE / SKIP_ZOOKEEPER / SKIP_BEMP_SERVED`。开发若照 DEMO 生成 Jenkinsfile，阶段脚本读不到这些参数，开关会“显示已关闭但实际仍执行”。

**建议**：在 PRD 增加一张《阶段开关矩阵》，列为 `开关 key / Jenkins 参数名 / 适用模板 / 默认 / 是否在向导暴露 / 对应 stage()`，并与 `bemp-jenkins-deploy` v6.0.0 逐字对齐；要么 9/6 全暴露，要么明确“代码拉取/打包为固定前置阶段，不提供跳过”，二者选一，不能一边写“全部 SKIP”一边只生成 7 个。

### B-04 阶段数据源选错：标准 build `api/json` 不保证返回 Pipeline `stages`

PRD §7.7 第 427 行写：“阶段从 `.../api/json?tree=stages[*]` 或 `wfapi` 获取（若插件不可用，退化为日志关键字推断）”。

**问题**：

- Jenkins 标准 `GET /job/{name}/{n}/api/json` 返回 `building/result/duration/artifacts` 等，**不保证**带 Pipeline 的 `stages`；`tree=stages[*]` 在多数 Pipeline Job 上拿不到阶段数组。
- `wfapi` 是 `pipeline-stage-view` 插件的接口，未装插件就没有；PRD R1 也承认这个风险，但主选仍是 `api/json`。
- 若照此实现，AC-13“阶段条从第 1 阶段推进”、AC-15“阶段条全绿”在真实 Jenkins 上会没有数据。

**建议**（按优先级）：

1. 主：`GET /job/{name}/{n}/wfapi/describe`（插件存在时，返回 `stages[]` 的 `name/status/duration`）；
2. 备：Blue Ocean REST `/blue/rest/organizations/jenkins/pipelines/{path}/runs/{n}/nodes/`；
3. 兜底：Jenkinsfile 显式输出阶段标记（DEMO 1170 行已经在发 `::stage nn name`），服务端按 `::stage` 行解析，而不是泛化“日志关键字”；
4. 落库 `stageSource: 'wfapi' | 'blueocean' | 'log'`，详情页标注来源，避免“看起来有阶段条但其实是猜的”。

### B-05 部署范围与前端模板冲突：写“仅 Windows Agent”，却定义了 Nginx 前端 6 阶段

| 位置 | 内容 |
|---|---|
| PRD §8 第 440 行 | “仅 Windows Agent（首版）” |
| PRD §2.3 第 93 行 | 前端 6 阶段：代码拉取 → npm 打包 → Sonar → 备份 → 上传 → **Nginx 启动** |
| PRD §FR-4 第 217 行 | 向导可选“前端或后端模板” |
| DEMO 549/587/1133 | 前端模板 `STAGES_FRONTEND` 含 Nginx；默认节点标签仍是 `windows-bemp` |

**问题**：Nginx 通常跑在 Linux Web 节点；PRD 没有定义前端模板的 `agent { label }`、Nginx 安装路径、`nginx -t` 与 `systemctl`/Windows 服务差异、健康检查方式。开发只能猜：是把 Nginx 装到 Windows Agent，还是新增 Linux 节点？

**建议**：

- 首版 P0 只交付 **后端 served 模板**（Windows Agent），前端模板标 P1；
- 若保留前端，明确 `linux-web` 节点标签、`nginx` 绝对路径、`nginx -t` + `curl` 健康检查、部署目录与权限；
- 在 FR-4 的模板选择旁显示“目标节点/操作系统”，不允许把 frontend 模板投到 windows 标签。

### B-06 17 个接口只有路径和一句话，没有请求/响应契约

PRD §7.4 第 381~397 行列了 17 个接口，但全表只有“方法 / 路径 / 说明”，没有：

- 请求体字段、类型、必填、示例；
- 响应体字段、分页、空态；
- `GET /api/jenkins/jobs` 的列表项形状（`lastBuild` 是对象还是扁平 `status`？）；
- `GET /api/jenkins/builds/:id` 的 `stages[]` 元素形状、`stageSource`、`logTail`、`artifacts[]`；
- `POST /api/jenkins/jobs` 的 `action: created|updated` 之外的 `jobId/jobUrl` 类型；
- 幂等 Header（§8 第 437 行要求 `idempotency-key`，但接口表没有该 Header）；
- 错误体的 `jenkinsStatus` 类型与 HTTP 状态码映射。

**影响**：前后端只能各自发明 DTO；DEMO 的 `job.status` 是扁平字符串，PRD 的 DDL 却是 `jenkins_jobs.status`（active/deleted）+ `last_status` + `jenkins_builds.status` 三套状态，联调时必然对不上。

**建议**：补一张 §7.4.1《DTO 契约》或 OpenAPI 骨架，至少覆盖 `SettingsDTO / ProbeResult / PreviewReq/Res / JobCreateReq/Res / JobListItem / BuildDetail / StageNode / Artifact / ErrorBody`；列表项统一返回：

```json
{
  "id": "...",
  "name": "MTask-BEMP5-test",
  "product": "BEMP5.0",
  "env": "test",
  "lastBuild": { "number": 23, "status": "success", "durationMs": 142000, "finishedAt": "..." }
}
```

不要把“Job 生命周期状态”和“最近一次构建状态”压成一个 `status` 字段。

### B-07 构建状态模型缺口：没有 `idle`/`unknown`，也没有持久化错误码

| 位置 | 问题 |
|---|---|
| PRD §7.3 第 366 行 | `jenkins_builds.status CHECK(queue/running/success/failure/aborted)`；没有 `unknown`/`lost` |
| PRD §FR-8 第 266 行 | 列表状态只写“排队/构建中/成功/失败/已中止”；没有“未构建” |
| PRD AC-12 第 502 行 | 创建成功后列表状态必须是“未构建” |
| DEMO 1098/1211 | 新建 Job 用 `status:'idle'`，`statusText` 映射“未构建” |
| PRD §7.3 第 364~368 行 | `jenkins_builds` 无 `error_code/error_hint`；AC-16 要求失败详情展示错误映射 hint |

**结论**：`idle` 不是构建行，而是“该 Job 还没有构建”的派生 UI 状态——DDL 不必给 `jenkins_builds` 加 `idle`，但 **FR-8 的 UI 状态枚举和 `GET /jobs` 的 `lastBuild` 必须定义 `idle`**；否则 AC-12 没有实现口径。

同时，控制器中途不可达、Job 被他人删除、构建被清理时，`running` 会永久卡住；需要 `unknown/lost` 状态与超时判定。失败详情需要 `error_code/error_hint` 落库，否则刷新后只剩一句 `FAILURE`。

**建议**：

- UI 派生表：`无构建 → idle（未构建）`、`排队 → queue`、`执行 → running`、`成功 → success`、`失败 → failure`、`中止 → aborted`、`失联/被清理 → unknown`；
- DDL 给 `jenkins_builds` 增加 `unknown` 枚举、`error_code TEXT`、`error_hint TEXT`；
- `GET /jobs` 统一返回 `lastBuild` 对象，`lastBuild=null` 即“未构建”；
- 轮询超过 `max(30min, timeout*2)` 未终态 → `unknown`，详情页提示“控制器失联，结果未知”，不要伪装成 running。

---

## 4. 重要问题（C-01~C-12）

| ID | 位置 | 问题 | 建议 |
|---|---|---|---|
| **C-01** | FR-7 256 / AC-11 501 / R3 539 | 同名 Job 规则三处冲突：FR-7/AC-11 说“任意同名走更新”，R3 说“仅更新 `MTask-` 前缀，非前缀需二次确认”；而 `job_prefix` 在 FR-1 175 是可配置的，硬编码 `MTask-` 会失效 | 统一为“仅当 `name.startsWith(job_prefix)` 才自动更新；非前缀必须二次确认 + 审计”；前缀大小写、URL 编码、中文产品名 slug 一并定义；`createItem` 兼容 400/409 两种已存在返回 |
| **C-02** | §8 437 / §7.2 330-336 / AC-20 | 要求前端 `idempotency-key`，但 §7.4 没有该 Header；时序是“Jenkins 创建成功→落库”，DB 写失败会留下 Jenkins 孤儿 Job；AC-20 的“不产生半创建记录”没有对账机制 | `POST /jobs` 增加 `Idempotency-Key`；先落 `jenkins_job_intents(status=pending)` 再创建，成功后置 `active`；失败/超时用 `GET /job/<name>` 对账，能删则删、不能删标 `orphan`；增加每日 `job_prefix` 前缀 Job 与 DB 的对账任务 |
| **C-03** | §FR-10 293-296 / §7.5 403 | 安全缺口 4 处：① Token AES-256-GCM 没定义密钥来源/轮换/`key_version`；② `log_tail` 直接落库，未说明落库前脱敏；③ `branch/installDir` 直接拼进 Jenkinsfile 与 shell，缺转义/白名单；④ Jenkins URL 可指向内网，缺 SSRF allowlist 与自签 TLS 策略 | 密钥走环境变量/系统钥匙串，带 `key_version` 与轮换；`log_tail` 先脱敏再落库（`token/password/secret/Authorization/cookie`）；branch 限制 `^[A-Za-z0-9._/-]{1,120}$` 且拒绝 `..`/空格/元字符，installDir 限白名单根目录并在脚本中单引号包裹；baseUrl 增加 allowlist（默认禁私网，显式开关才允许内网），TLS 默认校验，自签需指纹确认 |
| **C-04** | §1.4 63 vs FR-8 277 / FR-9 289 / §7.4 396 | 日志行数 200 与 500 冲突；`offset` 是字节偏移还是行号未定义；`X-Text-Size` 只出现在 FR-9 | 统一“尾部 500 行”；服务端按行截取，`offset` 明确为字节偏移；用 `X-Text-Size` 做增量，单次上限 200KB；前端不要一次性拉全量 |
| **C-05** | §2.1 75 vs §9.1 450；§9.1 452 vs Sonar 395-399；第 26 行 vs `settingsTabs.ts`/`SettingsPage.tsx` | ① 断点：§2.1 写 1024（正确），§9.1 写 1180（实际 Sonar 是 1024）；② Token 操作：PRD 只写“查看原文/清除”两个，Sonar 实际是“查看原文/隐藏/清除”三个；③ “新增页签只改一处”不成立：`settingsTabs.ts` 的 `SettingsTabKey` 联合类型、lucide import、分组数组，加上 `SettingsPage.tsx` 的 import 与条件渲染，至少 3 处 + 1 个组件 | 断点统一 1024；Token 行补“隐藏”；`settingsTabs.ts` 与 `SettingsPage.tsx` 都写进 §11 落位文件；如果复用 Sonar 的 `ProbeLine`/按钮样式，抽公共组件而不是复制 |
| **C-06** | §5 85 / §11 524 | 卡片只写“接入 `togglePanel('jenkins')`”，没写 `panelSetters` 新增 setter、`panelOpen` 新增同名键、`PanelKey` 类型扩展、`useSessionState('report.showJenkins', false)`；也没写 `cardOrder/cardFavorites` 的旧顺序兼容 | 补一张《联动落位表》：`ReportPage.tsx` 的 4 处状态机 + `reportCards` 尾部追加；设置页 `SettingsPage.tsx` 2 处；CI/CD 一级菜单的路由与 `CicdPage` 挂载；命令面板已动态消费 `SETTINGS_TABS`（`CommandPalette.tsx:49`），无需改，但要在 AC-01 注明“结构已具备、DEMO 未演示” |
| **C-07** | 附录 E 594 | 覆盖声明夸大：称 AC-01~06/09~15/17/18 可直接复现，实际 AC-01 命令面板不在 DEMO；AC-03/04 刷新即重置（内存态）；AC-05 是反例；AC-10 无失焦校验/行标红；AC-18 只有 toast、无真实 `config.xml` 请求 | 附录 AC 表改成四列：`DEMO / 部分 / 未演示 / 服务端`；AC-01 标“结构具备、DEMO 无命令面板”；AC-03/04 标“仅会话内”；AC-18 标“仅 UI 回写提示”；不要把“能点到”当成“AC 成立” |
| **C-08** | §11 516-527 | **工期算术错误**：各步相加 `0.5+1.0+1.0+1.5+0.8+1.0+1.5+1.5+1.0 = 9.8` 人日，表尾却写 **8.3**；且未列 5 张表的 `jenkinsSchema.ts`、`routes/index.ts` 注册、`SettingsPage.tsx` 接线、负向测试 | 先把合计改为 9.8；再按真实范围估 12~15 人日（5 表 + 17 接口 + 2 模板 + 3 页面 + 轮询/日志/负向测试）；§11 补 schema、路由注册、设置渲染三行 |
| **C-09** | §7.3 343-355 | 多实例只预留了 `jenkins_settings.instance_id`，`jenkins_jobs/jenkins_builds/jenkins_audit` 都没有 `instance_id`；`job_full_name UNIQUE` 是全局唯一，未来两个 Jenkins 实例不能有同名 Job | 若首版单实例，删掉 `instance_id` 的“预留”表述，避免假预留；若保留，jobs/builds/audit 全加 `instance_id`，唯一键改 `(instance_id, job_full_name)`，索引同步 |
| **C-10** | §7.7 / R6 | 轮询没有“失联/被删/超时”的终止条件；`R6` 只说运行中 5s、空闲 30s、页面隐藏暂停，没有指数退避、最大重试、队列 TTL | 增加 `unknown/lost` 终态；退避 5→10→20→30s，最大 30 分钟；队列 10 分钟无 `executable` 判 `QUEUE_TIMEOUT`；页面恢复可见时补一次全量刷新；Job 404 直接标 `JOB_NOT_FOUND` |
| **C-11** | AC-10 500 / §7.6 421 / DEMO 编辑 | PRD 要求“失焦实时校验 + 错误行标红”，DEMO 只在点“完成编辑”时校验一次，且只给文本错误，无行高亮；FR-6 的 `chcp/LANG/路径/cookie/端口检测` 没有进入 `validate()` | 明确校验矩阵：括号配平、`pipeline {` 唯一、`stage(` 计数、`{{` 残留、明文 token、`chcp`/`LANG`/`JENKINS_NODE_COOKIE`/端口检测是否出现；错误返回 `{line, column, message}`，前端按行标红；`stage(` 计数要跳过注释/字符串，CDATA 内的 `]]>` 要转义 |
| **C-12** | §FR-10 295 / §7.4 385 | 审计“90 天保留”没有清理任务；接口只给最近 50 条，没有分页/按 actor/action 过滤；`detail_json` 是否可能带 Token 未说明 | 增加每日 purge 任务；`GET /audit?actor=&action=&page=` 分页；审计 detail 禁止写 Token/密码，服务端做字段白名单 |

---

## 5. DEMO 实测缺陷（D-01~D-12）

> 以下均为真实 Chrome `file://` 直开实测或源码/截图可复现的结论，探针脚本可复跑。

### D-01 编辑安装目录不生效

- `editJob()` 1431~1438 只读取 `#edBranch` 并写回 `job.branch`，`#edDir` 的值从未写入 `job`；
- `jobDir(job)` 1312~1315 永远取 `PRODUCTS[product].dir`，job 对象没有 `installDir` 字段；
- 实测：把安装目录改成 `D:/deploy/REVIEW_TEST` 保存，重新打开仍显示 `D:/deploy/BEMP5.0DEV`。

**修法**：创建时把 `installDir` 写进 job；`jobDir` 优先 `job.installDir`；编辑保存时同时更新 `installDir/branch`，并按 FR-7 重新生成 `config.xml`（DEMO 至少改列表/详情显示）。

### D-02 未构建 Job 的详情伪造日志

- `openDetail()` 1330 无条件 `ensureLog(job)`；
- `ensureLog()` 1343~1346 对任何状态都先塞 `[Pipeline] Start of Pipeline` 与 `Running on ...`；
- 实测：Job 状态“未构建”、`logState`“未构建”，但日志首两行仍是 Start/Running。`renderLog()` 1390~1392 本来有“尚未构建”的空态，被 `ensureLog` 抢先填满。

**修法**：`status==='idle'` 时不要 `ensureLog`；`queue` 只显示“排队中”，不要伪造 Running；只有 `running/success/failure/aborted` 才允许有构建日志。

### D-03 初始 `j2` 永远停在“构建中”

- `j2` 定义 587~590：`status:'running'`、`stageIdx:4`、`template:'frontend'`，但没有 `_timer`；
- `startBuild()` 1271 对 running/queue 直接 toast“已在构建中”，用户也无法重新触发；
- 实测：初始 `构建中`，2 秒后仍 `构建中`；KPI“运行中”恒为 2（j2 + 新建构建）。

**修法**：初始化时为 `j2` 启动一个 2s/阶段的 timer（4→5→6→success），或在加载时直接标为 `success`/`queue`；不要让演示数据永久卡死。

### D-04 向导 step1/step2 的单选/复选被拉成巨型方块

**根因**：CSS 第 64 行 `.field input,.field select{width:100%;height:30px;...}` 是全局选择器，把 `.flag`/环境选项里的 `input[type=radio]`、`input[type=checkbox]` 也设成了 `width:100%;height:30px`。截图里环境单选变成 100% 宽的大圆圈、阶段开关变成整行大复选框，标签被推到右侧，step2 的七行开关几乎不可读。

![向导 step1：环境单选被拉宽](evidence/T06419-review/01-wizard-step1-radio-stretched.png)

![向导 step2：阶段开关复选框被拉宽](evidence/T06419-review/02-wizard-step2-flags-stretched.png)

**修法**：

```css
.field input:not([type="checkbox"]):not([type="radio"]),
.field select { width:100%; height:30px; /* 原样式 */ }

.flag input[type="checkbox"],
.flag input[type="radio"] {
  width:14px; height:14px; flex:0 0 14px;
  accent-color: var(--accent);
}
```

验收：step1 四个环境选项是 14~16px 的圆点；step2 七个开关是 14~16px 的方框，标签紧跟其后。

### D-05 390px 列表列被裁切，操作列不可达

- `.table-wrap` 194 行 `overflow:hidden`；`table` 195 行 `width:100%`，但 8 列内容需要约 462px；
- 实测 390px：容器 366px，表格内容 462px，页面无横向滚动；截图里“最近构建/状态/耗时/操作”被裁掉，**操作按钮完全点不到**。

![390px 列表：右侧列被裁切](evidence/T06419-review/03-390-list-clipped.png)

**修法**：`.table-wrap{overflow-x:auto}` + `table{min-width:760px}`，让表格可横滑；或在 `≤760px` 切成卡片列表（Job/状态/耗时/操作两行）。验收：390 下能点到“构建/详情/编辑/删除”。

### D-06 390px 向导 stepper 第 5 步被裁切

- `.stepper` 126 行是 5 步横排；390 下内容 376px，容器 336px，`.jk-panel` 117 行 `overflow:hidden`；
- 截图里第 5 个圆点和“完成”文字只露出一半，用户不知道还有最后一步。

![390px 向导：第 5 步被裁切](evidence/T06419-review/04-390-wizard-stepper-clipped.png)

**修法**：`.stepper{overflow-x:auto}` 或 `≤760px` 时隐藏步骤文字、只留 5 个圆点 + 当前 `1/5`；验收：390 下能看到“完成”或至少 5 个圆点。

### D-07 Esc 不关闭详情抽屉，焦点不归还

- `#drawer` 488 行有 `role="dialog" aria-modal="true"`，但没有 `keydown` 监听；
- 实测 `escClosesDrawer: false`，`data-open` 仍为 `true`；
- 关闭后焦点不回到触发按钮，键盘用户会丢失位置。

**修法**：全局 `keydown` Esc 时，若 drawer 打开先关 drawer，否则关 modal；打开时记录 `document.activeElement`，关闭时 `focus()` 回去；Tab 在 drawer 内循环。

### D-08 探针与步骤条缺少无障碍语义

- `#probeSummary` 420 行是普通 `span`，没有 `aria-live`，探针从“未测试”变“4/4 通过”时读屏不播报；
- `.stepper` 914 行没有 `role="list"`/`aria-current="step"`，当前步骤只靠蓝色圆点视觉表达；
- 全页只有 `toastWrap` 有 `aria-live`（518 行）。

**修法**：`#probeSummary` 加 `aria-live="polite"`；stepper 每步加 `role="listitem"`，当前步 `aria-current="step"`；drawer/modal 补 `aria-labelledby` 与焦点陷阱。

### D-09 探针永远 4/4 通过，空 Token 也显示“已认证”

- `testConnection()` 712~716 写死四项 `ok:true`；`auth` 一项即使 Token 为空也返回“已认证：admin”；
- 无法演示 FR-2 的任一项失败、红叉、hint，也无法验证“未保存也可测”的失败分支。

**修法**：按输入分支：Token 空 → auth 失败并给“检查用户名/API Token”；地址不可达 → version 失败；节点标签不命中 → nodes 失败；另加“模拟失败”开关，便于评审演示四种红叉。

### D-10 失败路径与 AC-16/19/20 未演示

- `j3` 是静态 failure，但 `ensureLog` 只写 `FAILED`，没有错误码/hint，未实现 AC-16 的“展示错误映射 hint”；
- 日志脱敏 AC-19 无任何 Token 样例，无法验证 `***`；
- 控制器不可达 AC-20 无失败注入，附录 E 也承认“需后端配合”。

**建议**：至少补三个演示夹具：失败构建（带 `JENKINS_AUTH`/`JENKINS_CSRF` hint）、含 Token 日志（验证 `***`）、不可达保存/创建（验证错误条与重试），否则 AC 表只能标“未演示”。

### D-11 列表缺环境过滤与中止操作

- PRD FR-8 269 要求“产品、环境、状态”三过滤；DEMO 只有产品/状态/搜索（1214~1218），没有环境；
- PRD FR-8 278 要求抽屉“中止”，DEMO 没有中止按钮；
- 列表也没有“打开 Jenkins”入口。

**修法**：补环境下拉（dev/test/staging/prod）；运行中抽屉加“中止”并二次确认；列表操作加“打开 Jenkins”（外链占位）。

### D-12 动效与视觉细节未达 PRD

- §9.5 写阶段条 240ms 填充、日志新行 120ms 淡入；DEMO 是状态瞬变/脉冲，无填充过渡；
- 列表字号 10~11px、`--faint #94a3b8` 对比偏低；
- 1680 下 13 卡 4+4+4+1，最后一行单卡留白；设置页右栏审计为空时左长右短；
- 卡片“新”徽标 10px，远看像一个蓝点。

这些不阻断开发，但会拉低评审第一眼印象；按 §7 P2 处理。

---

## 6. UI/UX 专项（U-01~U-06）

| ID | 观察 | 建议 |
|---|---|---|
| **U-01** | 1680px 卡墙 13 张排成 4+4+4+1，最后一行单卡；若按真实 11 张则 4+4+3，底部仍留白 | 卡墙改为 `repeat(auto-fill,minmax(280px,1fr))` 或限制最大宽度居中；不要为凑数保留已迁走的卡 |
| **U-02** | 设置页左栏表单短、右栏“审计”空态长，1680 下视觉重心偏左 | 右栏空态用 2 行说明 + 最近一次测试摘要；或把审计折叠到下方通栏 |
| **U-03** | 列表 10~11px 字号、浅灰辅助文字，1080p 下阅读吃力 | 表头/正文至少 12px；`--faint` 提到 `#64748b` 一级；行高 38 与 PRD 对齐 |
| **U-04** | “新”徽标 10px，截图里近似一个蓝点 | 徽标 11px + `padding:2px 7px`，或改用“NEW”小标签 |
| **U-05** | 阶段条/日志动效与 §9.5 不一致 | `.st-bar` 宽度 `transition:240ms`；日志新行 `animation:fadeIn 120ms`；`prefers-reduced-motion` 下关闭 |
| **U-06** | 390 下 toast 覆盖“本次配置”摘要；抽屉 660px 在 390 下占满屏 | 390 下 toast 移到顶部；抽屉 `width:100%` 并加关闭按钮固定 |

---

## 7. 修复顺序与 DoD

### P0：定稿前必须完成（约 2.5 人日）

1. 拍板 §8 五项决策；
2. PRD 修 B-01~B-07（门禁双状态、卡片 10→11、阶段开关矩阵、阶段数据源、Windows/前端范围、DTO 契约、状态模型）；
3. DEMO 修 D-01~D-08（编辑目录、未构建日志、j2 卡死、单选/复选、390 列表、390 stepper、Esc/焦点、探针 aria）；
4. 删除 DEMO 的 `offline`/`ai-live` 两张已迁走卡，卡数变 11。

### P1：开发启动前完成（约 2.5 人日）

- C-02 幂等/半创建对账、C-03 安全四项、C-04 日志口径、C-05 Sonar 对齐、C-06 联动落位、C-07 AC 覆盖表、C-08 工期/落位；
- DEMO 补 D-09 探针失败分支、D-10 失败夹具、D-11 环境过滤/中止；
- 回归脚本增加负向用例。

### P2：体验与加固（可进迭代）

- C-09 多实例预留、C-10 轮询退避、C-11 校验矩阵、C-12 审计分页/purge；
- U-01~U-06；
- 列表缓存、骨架屏、空态插画。

### DoD（10 条，逐条可测）

1. 空 Token 直接保存 → 卡片仍“环境未就绪”，向导不可打开；
2. 四项探针任一失败 → 卡片 blocked + 对应 hint；4/4 通过后才放行；
3. 编辑安装目录保存 → 重新打开显示新目录；
4. 未构建 Job 打开详情 → 只显示“尚未构建”，无 Start/Running 伪日志；
5. 初始 running Job 在 10s 内推进到 success，KPI 运行中归零；
6. Esc 关闭抽屉，焦点回到触发按钮；
7. 390px 列表能点到四个操作按钮，无列裁切；
8. 390px 向导能看到第 5 步“完成”；
9. step1 单选/step2 复选为 14~16px，不是整行巨框；
10. `#probeSummary` 有 `aria-live`，stepper 有 `aria-current`。

---

## 8. 需要拍板的 5 个问题

| # | 问题 | 选项 | 建议 |
|---|---|---|---|
| 1 | 门禁口径 | A. 保存即视为已配置；B. 四项探针通过才算健康；C. 双状态（configured + healthy） | **C**：保存允许，卡片/向导只认 healthy；AC-05 改写 |
| 2 | 卡片基线 | A. 保留“12→13”旧口径；B. 按真实 10 张，Jenkins 第 11 张 | **B**：删 DEMO 两张已迁走卡，PRD 三处改 10→11 |
| 3 | 阶段开关 | A. 向导暴露 7 个；B. 9/6 全暴露；C. 前置阶段固定、其余暴露 | **B**（首版全暴露，参数名逐字对齐技能）；若怕误操作，用 C 并明写“代码拉取/打包固定开启” |
| 4 | 前端模板 | A. 首版仅 Windows 后端；B. 前端也上 Windows；C. 前端 P1 上 Linux 节点 | **A**：P0 只做 served；frontend 标 P1，另立 Linux 节点契约 |
| 5 | 同名 Job | A. 任意同名更新；B. 仅 `job_prefix` 前缀自动更新，非前缀二次确认 | **B**：与 R3 一致，且前缀可配置，不硬编码 `MTask-` |

---

## 9. 证据附录

### 9.1 专项探针原始结果

```json
{
  "saveWithoutTest": {
    "connText": "Jenkins 已连接",
    "probeSummary": "未测试",
    "tokenState": "未配置 Token；填写后可点「连接测试」验证认证。"
  },
  "cardBlockedAfterSaveNoTest": false,
  "wizardOpenAfterSaveNoTest": true,
  "editDirPersisted": "D:/deploy/BEMP5.0DEV",
  "idleDetail": {
    "statusText": "未构建",
    "logState": "未构建",
    "logFirstLines": "1[Pipeline] Start of Pipeline2[Pipeline] Running on windows-bemp in D:/deploy/BEMP5.0DEV"
  },
  "initialRunningJob": { "before": "构建中", "after": "构建中" },
  "overflow760": { "scrollW": 760, "clientW": 760 },
  "overflow390": { "scrollW": 390, "clientW": 390 },
  "escClosesDrawer": false,
  "probeSummaryAriaLive": null
}
```

### 9.2 390px 容器测量

```json
{
  "table": { "tableW": 462, "boxW": 366, "bodyW": 390, "docW": 390 },
  "wizard": { "stepW": 376, "stepBox": 336, "docW": 390, "bodyW": 390 }
}
```

说明：页面本身没有横向溢出，溢出发生在 `.table-wrap`/`.stepper` 内部，被 `overflow:hidden` 裁掉，所以 30 项主线的“无横向溢出”断言没有发现。

### 9.3 代码锚点

| 路径 | 事实 |
|---|---|
| `web/src/pages/ReportPage.tsx` 1468~1558 | 10 张卡；T06579 注释 1475~1476 说明两张周报卡已迁走；T06641 注释 1548 仍写“第 12 张” |
| `web/src/pages/ReportPage.tsx` 1396/1410/1411/1295 | `panelSetters` / `PanelKey` / `panelOpen` / `useSessionState('report.showJmeterPerf')` |
| `web/src/ui/settingsTabs.ts` 19/63/65 | 19 个页签；Sonar 第 63 行、JMeter 第 65 行 |
| `web/src/pages/SettingsPage.tsx` 29~30、212~213 | Sonar/JMeter 的 import 与条件渲染；新增 Jenkins 需同步 |
| `web/src/pages/SonarSettingsTab.tsx` 326 | 1024px 断点（PRD §2.1 正确，§9.1 的 1180 错误） |
| `web/src/pages/SonarSettingsTab.tsx` 395~399 | Token“查看原文/隐藏/清除”三按钮（PRD 只写两个） |
| `web/src/pages/CommandPalette.tsx` 49 | 动态消费 `SETTINGS_TABS`，AC-01 的结构基础成立 |

### 9.4 本轮文件

- 新增：`docs/评审报告-Jenkins-CICD-PRD-DEMO-T06419.md`（本文件）
- 新增：`docs/evidence/T06419-review/01-wizard-step1-radio-stretched.png`
- 新增：`docs/evidence/T06419-review/02-wizard-step2-flags-stretched.png`
- 新增：`docs/evidence/T06419-review/03-390-list-clipped.png`
- 新增：`docs/evidence/T06419-review/04-390-wizard-stepper-clipped.png`
- **未改**：`docs/PRD-Jenkins-CICD集成-T06419.md`、`docs/Jenkins_CICD_Demo.html`

---

## 10. 一句话给开发

**先不要照着 DEMO 写代码**：把门禁做成 `configured + healthy` 双状态，把卡片基线改成 10→11、阶段开关改成 9/6 全量矩阵并与技能参数名逐字对齐；阶段数据以 `wfapi/describe` 为主、`::stage` 日志兜底；DEMO 先修 7 个硬伤，再谈动效。