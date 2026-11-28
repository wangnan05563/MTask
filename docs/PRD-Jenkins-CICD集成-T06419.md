# PRD：CI/CD 模块（Jenkins 集成）

| 项目 | 内容 |
|---|---|
| 任务号 | T06419 |
| 所属项目 | MTask（`586ae8c6-2e08-4180-86ba-732f1fab5006`） |
| 文档版本 | v1.1（评审修订） |
| 日期 | 2026-11-28 |
| 技术依据 | `D:\code\QJ\BEMP5.0DEV\.trae\skills\bemp-jenkins-deploy`（v6.0.0） |
| UI 参照 | `web/src/pages/SonarSettingsTab.tsx`（设置 · SonarQube 页签） |
| 配套 DEMO | `docs/Jenkins_CICD_Demo.html` |

---

## 0. 一句话结论

在「设置」新增 Jenkins 配置页（沿用 Sonar 页的双栏 + 草稿测试 + 密文凭据范式），在「能力中心」现有 10 张卡基础上新增第 11 张卡「Jenkins 流程编排」（产品 → 仓库采集 → 参数 → 脚本预览 → 创建 Job 五步向导），并新增「CI/CD」菜单承载 Job 列表、构建历史与日志。P0 仅支持 Windows Agent 的 served 后端模板，固定 9 个阶段与 9 个 canonical `SKIP_*` 开关；配置保存（`configured`）与健康检查（`healthy`）分离，只有 `configured && healthy` 才允许创建、更新、删除或触发构建。凭据、脚本预览、创建确认三道闸保证「先看清楚，再动 Jenkins」。

---

## 1. 背景与目标

### 1.1 现状

- MTask 已有「能力中心」卡片墙：当前真实为 10 张功能卡（`ReportPage.tsx` 的 `reportCards`），新增 Jenkins 后为 11 张；卡片采用「点击展开面板、互斥展开」模型。
- 「设置」已有 SonarQube 页签（`SonarSettingsTab.tsx`，key=`sonar`），形成了一套成熟的环境配置范式：**双栏布局、草稿值可测、Token 密文落库、查看原文二次确认并写审计、四项探针实时回显**。设置页签单源在 `web/src/ui/settingsTabs.ts`，但落地还需同步 `SettingsPage.tsx` 的 import 与条件渲染，不能只改页签表。
- Jenkins 侧已有成熟的部署技能 `bemp-jenkins-deploy` v6.0.0：served 后端模板固定 9 个阶段、9 个独立 `SKIP_*` 开关，包含 Windows 编码、进程隔离与健康检查约束；前端 6 阶段模板仅作为 P1 参考，不进入 P0 生成器。

### 1.2 问题

| 编号 | 问题 | 影响 |
|---|---|---|
| P1 | 建流水线要手工改 Jenkinsfile 的 environment 块，路径/分支/阶段开关散落 | 一次配置 30+ 分钟，易漏项 |
| P2 | Job 创建、参数触发、日志查看都在 Jenkins 原生 UI，中文项目语境割裂 | 产品/测试不会用，排障靠研发 |
| P3 | 凭据（GitLab、Sonar Token）散落在 Jenkins 与脚本里 | 轮换困难，审计缺失 |
| P4 | 无统一视图看「哪个产品、哪个环境、最近一次成功没有」 | 发布状态靠人喊 |
| P5 | 脚本生成没有校验，路径反斜杠/编码/进程隔离踩坑反复发生 | 构建失败率高 |

### 1.3 目标与非目标

**目标**

1. 设置页可配置并**自检** Jenkins 连接（地址 / 凭据 / 节点 / CSRF 四项探针）。
2. 能力中心一张卡完成「产品 → 仓库与目录 → 脚本预览 → 创建 Job」，**创建前必须看到完整 Jenkinsfile**。
3. 新增 CI/CD 列表：Job 状态、构建历史、阶段进度、日志尾部、重跑/中止/编辑/删除。
4. 脚本生成对齐 `bemp-jenkins-deploy` v6.0.0：阶段、参数、编码、进程隔离约束一致。
5. 凭据密文落库、日志脱敏、关键操作审计。

**非目标（本期不做）**

- 不自建构建集群，不替代 Jenkins Controller/Agent。
- 不做多租户 Jenkins 实例管理（首版单实例，数据模型预留 `instance_id`）。
- 不做 GitLab/GitHub Webhook 自动触发（首版手动/定时触发，Webhook 列 P1）。
- 不做 Blue Ocean 式图形化编辑器（脚本以模板生成为主，允许文本编辑）。

### 1.4 成功判定

| 指标 | 目标 |
|---|---|
| 从零到创建一条可运行流水线 | ≤ 5 分钟（含连接配置） |
| 创建前脚本可见率 | 100%（未预览不可提交） |
| 凭据明文出现在日志/DB | 0 处 |
| 构建失败可定位 | 日志尾部 500 行内可见失败阶段、`error_code` 与可执行 `error_hint` |

---

## 2. 现状与参考基线

### 2.1 设置页范式（必须照搬）

`SonarSettingsTab.tsx` 已验证的交互，Jenkins 页逐条对齐：

| 范式 | Sonar 实现 | Jenkins 要求 |
|---|---|---|
| 双栏 | 左表单卡 + 右「自动检测 / 审计」卡（1024px 以下堆叠，第 326-328 行） | 同构，左表单右探针+审计 |
| 草稿测试 | 「连接测试」用当前输入值，未保存也能测（第 260-300 行） | 四项探针均用草稿 |
| 密文凭据 | Token AES-256-GCM 落库，默认掩码；「查看原文」二次确认 + 审计；留空保存不改动 | 同口径 |
| 探针 | `ProbeLine`（label/ok/value/hint 四段），失败给可执行 hint | 四项：版本/认证/节点/CSRF |
| 操作组 | 保存配置（主按钮）+ 连接测试 + 重新探测 + 打开外链 | 同构，另加「打开 Jenkins」 |
| 反馈 | `notice`（成功，accent 色）/ `error`（`role=alert`）原位展示 | 同构 |

### 2.2 能力中心卡模型（必须遵循）

- 卡片对象在 `ReportPage.tsx` 的 `reportCards` 数组，字段含 `key / needsAi / icon / title / desc / hint / open / onToggle`。
- 互斥展开由 `togglePanel` 驱动；新增卡必须接入同一状态机，不得自建弹窗路由。
- 卡片图标走 `ReportCardIcon`（`web/src/ui/ReportCardIcon.tsx`，第 15-28 行映射），新增 `jenkins-pipeline` 需补一张 512 缩放 PNG。
- `needsAi=false`：CI/CD 是确定性执行，不依赖模型可用性。

### 2.3 脚本基线（`bemp-jenkins-deploy` v6.0.0）

| 项 | P0：served 后端（Windows Agent） | P1：frontend 前端（不在本期生成） |
|---|---|---|
| 阶段数 | 9（代码拉取 → Maven 打包 → Sonar → 备份 → 上传 → 配置替换 → Redis 启动 → Zookeeper 启动 → bemp-served 启动） | 6（代码拉取 → npm 打包 → Sonar → 备份 → 上传 → Nginx 启动） |
| 跳过参数 | `SKIP_CODE_PULL / SKIP_MAVEN_BUILD / SKIP_SONAR / SKIP_BACKUP / SKIP_UPLOAD / SKIP_CONFIG_REPLACE / SKIP_REDIS / SKIP_ZOOKEEPER / SKIP_BEMP_SERVED` | `SKIP_CODE_PULL / SKIP_NPM_BUILD / SKIP_SONAR / SKIP_BACKUP / SKIP_UPLOAD / SKIP_NGINX` |
| 关键约束 | PowerShell；UTF-8；路径正斜杠；`JENKINS_NODE_COOKIE=dontKillMe`；独立进程启动；端口检测失败不误杀既有服务 | 同左（Node 侧） |
| 健康检查 | `health-check.ps1` TCP/HTTP/Nginx 三模式 | Nginx `-t` + 进程验证 |

> P0 的 9 个阶段全部保留 `stage()` 定义，通过 `when { expression { !params.SKIP_* } }` 跳过，保证 Jenkins UI 与阶段日志结构稳定。阶段数据源优先级为 `wfapi/describe` → Blue Ocean REST → Jenkinsfile `::stage` 日志标记，落库 `stageSource: 'wfapi' | 'blueocean' | 'log'`。

---

## 3. 竞品调研

### 3.1 样本与观察维度

| 平台 | 编排载体 | 触发 | 运行视图 | 可借鉴 |
|---|---|---|---|---|
| GitHub Actions | 仓库内 `.github/workflows/*.yml`，YAML 声明式 | `on:`（push / pull_request / schedule / `workflow_dispatch` 手动带 inputs） | Actions 页面：run → job → step 三级，可 re-run | ①手动触发必须带**类型化 inputs**；②reusable workflow（`workflow_call`）复用到多仓库，最多 4 层；③environment + protection rules 做发布闸 |
| Jenkins | Controller/Agent，Pipeline as Code（Jenkinsfile，Declarative） | Remote API：`POST /job/{name}/build`、`/buildWithParameters`；`GET /queue/api/json` 跟踪排队 | 构建号 + `consoleText` 纯文本日志 | ①`createItem?name=` 建 Job、`config.xml` 即 Job 全量定义；②CSRF 开启时须带 `Jenkins-Crumb`；③凭据插件外部化，脚本只引用 ID |
| GitLab CI | `.gitlab-ci.yml`，stage/job 模型 | push / schedule / manual | Pipeline 图 + 每 job 日志 | stage 概念与「阶段独立跳过」天然契合；manual job 适合部署闸 |

来源：GitHub Actions 官方速查与 workflow 语法、Jenkins Remote Access API 文档、CloudBees「create job via REST」实践（见附录 C）。

### 3.2 五条结论（直接落到设计）

1. **配置与执行分离**：连接参数属于「设置」，流水线属于「能力」。GitHub Actions 把 secrets 放仓库/环境设置，Job 定义放 workflow；对应本设计——Jenkins 地址/Token 在设置页，流程编排在能力中心。
2. **手动触发必须显式参数化**：`workflow_dispatch` 的 inputs 有 name/type/default/required。对应本设计——创建 Job 时把 `GIT_BRANCH / DEPLOY_ENVIRONMENT / SKIP_*` 全部落成 Jenkins `parameters`，而不是让用户进 Jenkins 再手填。
3. **先声明、后执行**：Actions 的 workflow 文件可 review；Jenkins 的 `config.xml` 可先 GET 再改。对应本设计——**脚本预览是强制步骤**，未经预览不可创建。
4. **运行视图按层级组织**：run → job → step 与 Jenkins build → stage → log 一致。对应本设计——列表（Job）→ 详情（构建）→ 阶段条 + 日志，不做扁平大表。
5. **错误必须可诊断**：401/403(crumb)/404/409 都是高频且可自愈的错误。对应本设计——JenkinsClient 做错误码映射，前端给「检查 Token / 开启 CSRF / Job 已存在」这类可执行提示。

---

## 4. 用户角色与场景

| 角色 | 场景 | 关键诉求 |
|---|---|---|
| 研发 | 给新分支建一条部署流水线 | 少填参数、脚本能改、创建快 |
| 测试 | 看某产品 dev 环境最近一次构建是否成功 | 一眼看到状态与失败阶段，不用进 Jenkins |
| 运维 | 轮换 GitLab/Sonar 凭据后验证 | 改完能测、能看到审计 |
| 产品/项目经理 | 确认「这个版本部署了没有」 | 列表按产品过滤、构建历史可查 |

主场景（MVP 必须走通）：**设置配置 → 测试通过 → 能力中心建流程 → 预览脚本 → 创建成功 → 列表触发构建 → 看阶段与日志**。

---

## 5. 信息架构

```
MTask
├─ 设置（现有 19 个页签 → 新增第 20 个）
│   └─ 数据组：… API 令牌 / SonarQube / JMeter / 【Jenkins】   ← 新增，紧随 JMeter
├─ 能力中心（现有 10 张卡 → 第 11 张）
│   └─ 【Jenkins 流程编排】卡
│       └─ 展开面板：五步向导（产品 → 参数 → 脚本 → 确认 → 结果）
└─ 【CI/CD】一级菜单（新增）
    ├─ 流水线列表（Job 维度）
    └─ 构建详情（阶段 / 日志 / 历史 / 产物）
```

三层职责：

| 层 | 载体 | 职责 | 不负责 |
|---|---|---|---|
| 配置层 | 设置 · Jenkins | 连接、凭据、节点、默认值、探针、审计 | 不建 Job |
| 编排层 | 能力中心 · Jenkins 卡 | 采集、参数、脚本生成与预览、创建/更新 Job | 不做日常监控 |
| 运行层 | CI/CD 菜单 | 列表、触发、阶段进度、日志、历史、删除 | 不改脚本（编辑跳回编排面板） |

---

## 6. 功能规格

### FR-1 设置页：Jenkins 配置

**位置**：设置 → 数据 → Jenkins。落位包括 `web/src/ui/settingsTabs.ts`（key/label/icon/keywords/顺序）与 `web/src/pages/SettingsPage.tsx`（组件 import 与条件渲染）两处；命令面板从页签单源自动获得入口。

**字段**

| 字段 | 类型 | 默认 | 校验 |
|---|---|---|---|
| Jenkins 地址 | text | 空 | 仅 http/https；去尾斜杠；禁止内嵌账号密码；保存前 `new URL()` 校验 |
| 用户名 | text | 空 | 与 Token 同时必填，或同时留空（匿名实例） |
| API Token | password | 空 | 密文落库；留空=不改动；显式「清除」才清空 |
| 节点标签 | text | 空 | 对应 Jenkins `agent { label }`；留空用控制器默认节点 |
| Job 名称前缀 | text | `MTask-` | 仅字母数字 `- _`，长度 ≤ 20 |
| 工作目录根 | text | 空 | Windows 绝对路径；保存时统一正斜杠 |
| 默认分支 | text | `main` | 非空 |
| 请求超时（秒） | number | 600 | 30–3600 |
| 构建轮询间隔（秒） | number | 5 | 3–30 |

**按钮组**（顺序与 Sonar 一致）：`保存配置`（主）/ `连接测试（四项）` / `重新探测` / `打开 Jenkins`。

**规则**

1. 连接测试**用草稿值**，不要求先保存；测试结果同时刷新右栏探针，并生成配置指纹 `probeHash`。
2. 保存 Token 时留空不覆盖；「查看原文」二次确认并写审计，查看后可「隐藏」；「清除」显式置空。
3. `configured` 与 `healthy` 分离：保存成功只表示 `configured=true`；仅当当前配置指纹与 `probeHash` 一致且四项探针 4/4 通过时 `healthy=true`。任何字段变化、重新探测或清除 Token 都立即使 `healthy=false`。
4. 顶部环境徽标三态展示：「Jenkins 未连接」（未保存）、「Jenkins 已保存 · 待检测」（已保存未健康）、「Jenkins 已连接」（`configured && healthy`）。

### FR-2 环境检测（四项探针）

| 探针 | 请求 | 通过判据 | 失败 hint |
|---|---|---|---|
| 服务器版本 | `GET /api/json` | 200 且含 `version` | 「确认地址与端口；HTTPS 证书是否受信」 |
| 认证与权限 | `GET /me/api/json` | 200 且 `id` 非空 | 「检查用户名/API Token；Token 是否过期」 |
| 节点可用 | `GET /computer/api/json` | 至少 1 个节点在线，或配置的 label 命中 | 「在 Jenkins → 节点管理 启动 Agent；或改节点标签」 |
| CSRF | `GET /crumbIssuer/api/json` | 200 返回 `crumbRequestField`；404 视为未开启（降级放行） | 「已开启 CSRF：需允许 API Token 访问；确认反向代理未剥离 Header」 |

- 四项并行请求，单卡逐项 loading（每项 ≤ 5s 超时），全部完成显示汇总「4/4 通过」。
- 任一项失败：该项红叉 + hint；仍允许保存（`configured=true`、`healthy=false`），但能力中心卡显示「环境未就绪」，所有 Job 写操作与构建操作禁用。
- 配置指纹覆盖地址、用户名、Token 掩码/输入、节点、前缀、工作目录、分支、超时与轮询间隔；探针完成后修改任一字段都使原探针结果失效。

### FR-3 能力中心：Jenkins 流程编排卡

**卡面**

- 标题：`Jenkins 流程编排`
- desc：`选产品 → 采集仓库 → 生成 Jenkinsfile → 预览 → 创建 Job`（卡面两行内截断，完整说明见 hint）
- hint：`需先在 设置 → Jenkins 配好地址与 Token；创建前必须预览脚本`
- `needsAi=false`；`icon: jenkins-pipeline`（新增 PNG）；`open/onToggle` 接入 `togglePanel('jenkins')`。

**门禁**：`!configured || !healthy` → 卡片右上角「环境未就绪」徽标，展开面板只显示引导卡（去设置 / 重新检测 / 稍后），不展示向导。已保存但未健康时明确提示「配置已保存，但四项连接测试尚未全部通过」。

### FR-4 五步向导

| 步 | 标题 | 内容 | 校验/交互 |
|---|---|---|---|
| 1 | 目标产品 | 产品下拉（来自项目/产品列表）；选择后自动带出 `repoUrl`、`defaultBranch`、`installDir` 建议值；环境选择 dev/test/staging/prod | 产品必选且必须已关联 Git 仓库；无仓库时显示原因并禁止下一步 |
| 2 | 构建参数 | 固定 served 模板；安装目录、打包脚本路径、节点标签；9 个阶段开关（代码拉取/Maven/Sonar/备份/上传/配置替换/Redis/ZK/served） | 目录必填且为绝对路径；脚本路径可空；至少 1 个阶段启用；P0 不提供 frontend 选项 |
| 3 | 脚本预览 | 生成完整 Jenkinsfile（浅色等宽 + 行号 + 「编辑」切换 textarea）；显示行数、字节数、模板版本 | 必须勾选「我已确认脚本内容」；实时校验 canonical 参数、9 个 `stage()`、9 个 `when expression`、括号配平、无占位符、无 `sh/npm/nginx`；错误定位到行 |
| 4 | 创建确认 | Job 名（前缀+产品+环境）、参数摘要、目标 Jenkins 地址、影响提示；prod 额外二次风险提示 | 仅允许更新当前前缀下的同名 Job；同名且同产品显示「将更新」，跨产品同名禁止覆盖 |
| 5 | 创建结果 | Job 全名、URL、创建/更新时间；按钮「立即构建」「查看 CI/CD 列表」「再建一条」 | 创建与更新使用不同文案和审计事件；失败显示错误码映射与重试 |

**交互**

- 步骤条仅作进度展示，不承诺点击跳转；回退通过「上一步」，前进只能逐步。
- 关闭面板不丢草稿：向导状态存 `sessionStorage('jenkins.wizard')`，当前浏览器会话内恢复；「再建一条」与创建成功显式清除。
- 创建成功后清空草稿，列表页新增一条 `MTask-<产品>-<环境>`。

### FR-5 仓库与目录采集

- 输入产品 ID → `GET /api/products/:id/repos`：返回 `[{repoUrl, branch, credentialId, lastCommit}]`。
- 若产品无 Git 配置：step1 显示「未关联仓库」+ 「去 Git 配置」链接，禁止下一步。
- 目录建议：按产品名匹配 `workspace_root` 下的候选目录（`GET /api/jenkins/suggest-dirs?product=`），返回存在的绝对路径与前 3 个候选；允许手填。
- 采集结果**只读展示**，不自动改写 Git 配置。

### FR-6 脚本生成引擎

**输入**：P0 固定 `served` 模板；产品、仓库、分支、安装目录、脚本路径、节点标签、9 个阶段开关、环境。

**输出**：Declarative Jenkinsfile 字符串（UTF-8，LF）。

**规则**

1. 头部注释：`// 由 MTask 生成 · 模板 bemp-jenkins-deploy v6.0.0 · <ISO 时间> · 产品 <name>`。
2. `agent { node { label '<节点标签>' ; customWorkspace '<安装目录>' } }`，仅允许 Windows Agent 标签。
3. `parameters`：`GIT_BRANCH`（默认分支）、`DEPLOY_ENVIRONMENT`（choice，当前环境排第一）、`FORCE_OVERWRITE`、9 个 canonical `SKIP_*`（boolean，默认按阶段开关取反）。
4. `environment` 至少包含 `JAVA_TOOL_OPTIONS=-Dfile.encoding=UTF-8` 与 `JENKINS_NODE_COOKIE=dontKillMe`；部署路径、服务端口来自模板变量，不写死个人邮箱或凭据。
5. 9 个阶段全部保留 `stage()`；每阶段使用 `when { expression { !params.SKIP_* } }`，关闭阶段不删除定义。
6. served 模板只允许 PowerShell 步骤，禁止 `sh`、`npm`、`nginx`；路径统一正斜杠，进程独立启动，端口检测失败不得误杀既有服务。
7. 校验（生成后、预览前、编辑后）：必填变量无空值；9 个 canonical 参数与 9 个 `stage()` 齐全；9 个 `when expression`；括号配平；无 `{{占位符}}`；无明文 `token/password/secret`；Windows 约束通过。
8. 模板版本变化时，已建 Job 显示「模板可升级」提示（P1，不阻塞）。

### FR-7 Job 创建 / 更新 / 删除

| 操作 | 实现 | 规则 |
|---|---|---|
| 创建 | `POST /createItem?name=<jobFullName>`，body=`config.xml`（由 Jenkinsfile 包装为 Pipeline Job）；成功后落库 `jenkins_jobs` | 同名 409 → 转「更新」路径；创建前若目标不存在则先 `GET /job/<name>/api/json` 探测；使用 `idempotency-key` 防重复 |
| 更新 | `POST /job/<name>/config.xml` | 仅当前前缀且同产品的 Job 可更新；同步分支、安装目录、节点、阶段开关与脚本；保留 Jenkins 侧构建历史 |
| 删除 | 二次确认 → `POST /job/<name>/doDelete` | 仅未在排队/构建时可删除；提示「构建历史将一并删除」；本地 `status='deleted'` 软删 |
| 触发 | `POST /job/<name>/buildWithParameters` + 参数 | 返回 `queue/item` 302；轮询 `/queue/item/<id>/api/json` 直到 `executable.number` 出现；产品无仓库时禁止触发 |
| 中止 | `POST /job/<name>/<n>/stop`；排队项调用 queue cancel | queue 与 running 均可中止；aborted 写历史并释放并发锁 |

**config.xml 生成**：`<flow-definition>` + `<definition class="org.jenkinsci.plugins.workflow.cx...">` 的 Script 节点，CDATA 包裹 Jenkinsfile；`<properties>` 写参数定义。生成逻辑由后端统一完成，前端不拼 XML。

### FR-8 CI/CD 列表与构建详情

**列表列**：Job 名 / 产品 / 环境 / 最近构建（`#n`）/ 状态（未构建/排队/构建中/成功/失败/已中止/结果未知）/ 耗时 / 完成时间 / 操作（构建、详情、编辑、删除）。

- 顶部 KPI：运行中、今日成功、今日失败、平均耗时（近 7 天有耗时的已完成构建）。
- 过滤：产品、环境、状态；搜索 Job 名。
- 空态：插画 + 「去能力中心建第一条流水线」按钮。
- 状态色：未构建/排队灰、构建中蓝、成功绿、失败红、中止橙、结果未知紫。
- `configured && healthy` 为 false 时，构建/编辑/删除禁用，详情仍可查看本地缓存；排队或构建中也禁用删除。

**构建详情（右侧抽屉，宽度 `min(660px, 100vw)`，`role=dialog` + `aria-modal=true`）**

- 头部：Job 名、`#n`、状态、触发人/方式（手动 / Webhook）、分支、耗时。
- 阶段条：P0 固定 9 个等宽节点，当前阶段脉冲，失败阶段标红并可跳转日志对应行；节点数据带 `stageSource`。
- Tabs：`日志`（默认，等宽字体，尾部 500 行，自动跟随；可暂停/复制）、`历史`（最近 20 次：编号/结果/耗时/时间）、`产物`（部署包路径、大小、备份目录）。
- 操作：重新构建（复用参数）、中止、复制日志、打开 Jenkins。
- 未构建 Job 不伪造日志，只显示「尚未构建」；排队中只显示队列信息。
- 抽屉打开后聚焦关闭按钮，Tab/Shift+Tab 在抽屉内循环，Esc/关闭按钮还原焦点到触发控件；关闭时 `inert` 且 `aria-hidden=true`。

### FR-9 门禁与降级

| 场景 | 表现 |
|---|---|
| 设置未配置 | 能力卡「环境未就绪」，向导不可进入；列表页顶部黄条「Jenkins 未配置」+ 去设置；写操作禁用 |
| 已配置但未健康 | 徽标「已保存 · 待检测」；保存不被误判为已连接；创建/更新/删除/构建全部禁用 |
| 连接超时 | 探针红叉 + hint；保存允许但不健康；创建 Job 前再次快速探测，失败即中止并提示 |
| CSRF 未开启 | 探针显示「未开启（API Token 模式可放行）」，客户端不带 crumb |
| 同名 Job 已存在 | step4 文案改为「将更新同名 Job」，提交走 config.xml 更新 |
| 模板变量为空 | step3 阻止前进，定位到具体字段（高亮 step2 对应输入） |
| 日志过大 | 只取尾部 500 行 + `X-Text-Size` 增量；不整文件下载 |

### FR-10 安全与审计

- Token AES-256-GCM 密文落库；接口返回只给掩码（如 `abcd****wxyz`）。
- 日志脱敏：输出前对 `token/password/secret` 行做 `***` 替换；Git 凭据不落日志。
- 审计事件：`settings.jenkins.save` / `test` / `token.reveal` / `token.clear` / `job.create` / `job.update` / `job.delete` / `build.trigger` / `build.abort`，保留 90 天。
- 权限：仅 `owner/admin` 可改设置与删 Job；普通成员可触发构建与看日志（P0 简化：沿用现有角色）。

---

## 7. 架构与技术实现

### 7.1 架构图

```
┌──────────────────────────── Web（React） ────────────────────────────┐
│ 设置·Jenkins 页   能力中心·Jenkins 卡（向导）   CI/CD 列表/详情        │
└───────────────┬──────────────────┬──────────────────┬───────────────┘
                │ /api/settings/jenkins/*  /api/jenkins/*  /api/cicd/*
┌───────────────▼──────────────────────────────────────────────────────┐
│                        MTask Server（Node/TS）                        │
│  JenkinsConfigService   ScriptEngine   JenkinsClient   JobService     │
│  （密文/审计/探针）      （模板/校验）   （REST/crumb）  （create/update）│
│  BuildService（队列→构建号、轮询、日志尾部、阶段映射）                  │
└───────────────┬──────────────────────────────────────────────────────┘
                │ HTTPS + API Token（可选 crumb）
┌───────────────▼──────────────┐        ┌─────────────────────────────┐
│ Jenkins Controller           │  SSH   │ Jenkins Agent（Windows）     │
│ /api/json /createItem        │◀──────▶│ Maven/Node、PowerShell、     │
│ /job/*/buildWithParameters   │        │ health-check.ps1、部署目录    │
│ /queue/item/* /consoleText   │        └─────────────────────────────┘
└──────────────────────────────┘
```

### 7.2 创建流程时序

```
用户 → 卡片 → 向导 step1-2（读取产品/仓库、目录建议）
     → POST /api/jenkins/preview（ScriptEngine 生成 + 校验）→ 返回 Jenkinsfile
     → step3 预览/编辑 → step4 确认
     → POST /api/jenkins/jobs
          ├─ JenkinsClient.probe()（快速 4 项，失败即 409/502 返回）
          ├─ 生成 config.xml
          ├─ GET /job/<name>/api/json 判断存在
          │    ├─ 不存在 → POST /createItem?name=
          │    └─ 存在   → POST /job/<name>/config.xml
          └─ 落库 jenkins_jobs（status=active）
     → 返回 jobUrl → step5
```

### 7.3 数据模型

```sql
-- 单实例配置（预留 instance_id 支持多实例）
jenkins_settings(
  id TEXT PK, instance_id TEXT DEFAULT 'default',
  base_url TEXT, username TEXT, token_cipher TEXT,
  node_label TEXT, job_prefix TEXT, workspace_root TEXT,
  default_branch TEXT, timeout_ms INTEGER, poll_interval_ms INTEGER,
  configured INTEGER NOT NULL DEFAULT 0, healthy INTEGER NOT NULL DEFAULT 0,
  probe_hash TEXT, updated_at TEXT
)

jenkins_jobs(
  id TEXT PK, instance_id TEXT DEFAULT 'default', product_id TEXT, product_name TEXT,
  name TEXT, job_full_name TEXT UNIQUE,
  template TEXT CHECK(template IN ('served')),
  env TEXT, branch TEXT, repo_url TEXT,
  install_dir TEXT, script_path TEXT, node_label TEXT,
  stage_flags_json TEXT, jenkinsfile TEXT,
  config_hash TEXT, status TEXT CHECK(status IN ('active','deleted')),
  last_build_no INTEGER, last_status TEXT CHECK(last_status IN ('idle','queue','running','success','failure','aborted','unknown')),
  created_at TEXT, updated_at TEXT
)

jenkins_builds(
  id TEXT PK, instance_id TEXT DEFAULT 'default', job_id TEXT, build_no INTEGER,
  queue_id TEXT, status TEXT CHECK(status IN ('idle','queue','running','success','failure','aborted','unknown')),
  result TEXT, params_json TEXT, started_at TEXT, finished_at TEXT,
  duration_ms INTEGER, stages_json TEXT, stage_source TEXT CHECK(stage_source IN ('wfapi','blueocean','log')),
  error_code TEXT, error_hint TEXT, log_tail TEXT
)

jenkins_artifacts(id TEXT PK, build_id TEXT, name TEXT, path TEXT, size_bytes INTEGER)
jenkins_audit(id TEXT PK, action TEXT, actor TEXT, detail_json TEXT, at TEXT)
```

索引：`jenkins_jobs(instance_id, status, product_id)`、`jenkins_builds(instance_id, job_id, build_no DESC)`。

### 7.4 接口定义

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/settings/jenkins` | 读配置（Token 掩码） |
| PUT | `/api/settings/jenkins` | 保存（Token 留空不改；`clearToken:true` 清空） |
| POST | `/api/settings/jenkins/test` | 草稿四项探针（body 可覆盖 baseUrl/username/token） |
| POST | `/api/settings/jenkins/reveal` | 查看 Token 原文（`confirm:true`，写审计） |
| GET | `/api/settings/jenkins/audit?limit=50&cursor=` | 最近审计（游标分页，limit ≤ 200） |
| DELETE | `/api/settings/jenkins/audit?before=` | owner/admin 清理过期审计（保留期由服务端约束） |
| GET | `/api/jenkins/products/:id/repos` | 产品关联仓库采集 |
| GET | `/api/jenkins/suggest-dirs?product=` | 安装目录候选 |
| POST | `/api/jenkins/preview` | 生成 Jenkinsfile（不落库） |
| GET | `/api/jenkins/jobs` | 列表（`?product=&env=&status=`） |
| POST | `/api/jenkins/jobs` | 创建/更新（返回 `{jobId, jobUrl, action:'created'|'updated'}`） |
| PATCH | `/api/jenkins/jobs/:id` | 改脚本/参数（同步 config.xml） |
| DELETE | `/api/jenkins/jobs/:id` | 删除（Jenkins doDelete + 软删） |
| POST | `/api/jenkins/jobs/:id/build` | 触发构建（参数体） |
| GET | `/api/jenkins/jobs/:id/builds` | 构建历史（近 20） |
| GET | `/api/jenkins/builds/:id` | 构建详情（阶段/产物） |
| GET | `/api/jenkins/builds/:id/log?offset=` | 日志尾部（默认 500 行） |
| POST | `/api/jenkins/builds/:id/abort` | 中止 |

错误体统一 `{code, message, hint, jenkinsStatus?}`。

#### 7.4.1 DTO 契约（前后端唯一口径）

```ts
type BuildStatus = 'idle' | 'queue' | 'running' | 'success' | 'failure' | 'aborted' | 'unknown';
type StageSource = 'wfapi' | 'blueocean' | 'log';
type StageKey = 'code' | 'maven' | 'sonar' | 'backup' | 'upload' | 'config' | 'redis' | 'zk' | 'serve';
type StageFlags = Record<StageKey, boolean>;

interface ProbeResultDto {
  key: 'version' | 'auth' | 'nodes' | 'csrf';
  state: 'idle' | 'loading' | 'ok' | 'fail';
  value: string;
  hint: string;
}
interface JenkinsSettingsDto {
  configured: boolean;
  healthy: boolean;
  baseUrl: string;
  username: string;
  tokenMasked: string;
  nodeLabel: string;
  jobPrefix: string;
  workspaceRoot: string;
  defaultBranch: string;
  timeoutMs: number;
  pollIntervalMs: number;
  probeHash: string;
  updatedAt: string;
}
interface AuditItemDto { id: string; action: string; actor: string; detail: string; at: string; }
interface RepoDto { repoUrl: string; branch: string; credentialId: string; lastCommit: string; }
interface DirCandidateDto { path: string; exists: boolean; }
interface PreviewRequestDto {
  productId: string; env: 'dev' | 'test' | 'staging' | 'prod';
  installDir: string; scriptPath: string; nodeLabel: string;
  branch: string; stages: StageFlags;
}
interface PreviewResponseDto {
  jenkinsfile: string; template: 'served'; templateVersion: string;
  stageCount: 9; lineCount: number; byteCount: number; warnings: string[];
}
interface JobDto {
  id: string; instanceId: string; name: string; jobUrl: string;
  productId: string; productName: string; env: string; branch: string;
  installDir: string; nodeLabel: string; template: 'served';
  stages: StageFlags; stageSource: StageSource;
  lastBuildNo: number | null; lastStatus: BuildStatus;
  errorCode?: string; errorHint?: string; updatedAt: string;
}
interface StageDto {
  key: StageKey; name: string; status: 'idle' | 'running' | 'success' | 'failure' | 'skipped';
  startedAt?: string; durationMs?: number; logLine?: number;
}
interface ArtifactDto { name: string; path: string; sizeBytes: number; }
interface BuildDto {
  id: string; jobId: string; buildNo: number | null; queueId: string | null;
  status: BuildStatus; result: string | null; params: Record<string, string | boolean>;
  startedAt: string | null; finishedAt: string | null; durationMs: number;
  stages: StageDto[]; stageSource: StageSource;
  errorCode?: string; errorHint?: string; artifacts: ArtifactDto[];
}
interface LogDto { lines: string[]; nextOffset: number; truncated: boolean; totalLines: number; }
interface JobMutationResponseDto { jobId: string; jobUrl: string; action: 'created' | 'updated'; }
interface ApiErrorDto { code: string; message: string; hint: string; jenkinsStatus?: number; }
```

接口返回映射：设置读取/探针返回 `JenkinsSettingsDto` / `ProbeResultDto[]`；审计返回 `{items: AuditItemDto[], nextCursor?: string}`；仓库与目录返回 `RepoDto[]` / `DirCandidateDto[]`；预览返回 `PreviewResponseDto`；Job 列表返回 `{items: JobDto[], total: number}`；创建/更新返回 `JobMutationResponseDto`；构建历史/详情返回 `BuildDto[]` / `BuildDto`；日志返回 `LogDto`。所有写接口在 `configured && healthy` 不满足时返回 `409 JENKINS_NOT_READY`，不得进入 Jenkins 调用。

### 7.5 JenkinsClient 封装

- 认证：Basic `username:apiToken`；若 `/crumbIssuer` 可用，则带 `Jenkins-Crumb` 与 `crumbRequestField`。
- 超时：连接 5s / 读 30s（探针）；创建/构建 60s。
- 重试：仅幂等 GET 重试 2 次（指数退避 300ms/900ms）；POST 不自动重试，避免重复建 Job/重复构建。
- 错误映射：

| Jenkins | code | hint |
|---|---|---|
| 本地门禁 | `JENKINS_NOT_READY` | 配置未保存或健康检查未通过，请先在设置 → Jenkins 完成检测 |
| 401 | `JENKINS_AUTH` | 用户名/Token 不正确或已过期 |
| 403 + crumb 相关 | `JENKINS_CSRF` | 在 Jenkins 全局安全配置中允许 API Token，或确认 crumb Header 未被代理剥离 |
| 404 job | `JENKINS_JOB_NOT_FOUND` | Job 可能已被他人删除，刷新列表 |
| 409 createItem | `JENKINS_JOB_EXISTS` | 同名 Job 已存在，改走「更新」 |
| 502/ECONNREFUSED | `JENKINS_UNREACHABLE` | 控制器不可达，检查地址/端口/防火墙 |
| 队列取消 | `JENKINS_QUEUE_CANCELLED` | 排队项被取消，重新触发 |

### 7.6 脚本引擎实现

- P0 模板以字符串常量存放在 `server/src/services/jenkins/templates/served.ts`，变量占位 `{{VAR}}`；frontend 模板不在本期创建。
- `render(template, vars)` → 单遍替换 + 未替换变量扫描（发现 `{{` 即抛 `TEMPLATE_VAR_MISSING`）。
- `validate(jenkinsfile)`：9 个 canonical 参数、9 个 `stage()`、9 个 `when expression`、括号配平、`pipeline {` 唯一、无占位符、无 `sh/npm/nginx`、无明文凭据。
- 版本号来自模板常量 `TEMPLATE_VERSION = 'bemp-jenkins-deploy@6.0.0'`，写入头部注释与数据库 `config_hash` 前缀。

### 7.7 异步与轮询

- 触发构建后：`queue_id` 落库；`BuildService` 每 `poll_interval_ms` 拉 `/queue/item/<id>/api/json`，出现 `executable.number` 后转为 build 轮询。
- 构建轮询：`/job/<name>/<n>/api/json` 取 `building/result/duration`；阶段依次尝试 `wfapi/describe`、Blue Ocean REST、Jenkinsfile `::stage` 日志标记，并将实际来源写入 `stageSource`。三者都不可用时返回 `unknown`，不得编造阶段进度。
- 孤儿对账：定时任务扫描本地 active Job；Jenkins 侧 404 时标记 `unknown` 并记录 `JENKINS_JOB_NOT_FOUND`，不自动删除本地历史；重复触发以 `idempotency-key` 去重。
- SSE（可选，P1）：`GET /api/jenkins/builds/:id/stream` 推日志增量；首版前端 5s 轮询即可。

---

## 8. 非功能需求

| 项 | 要求 |
|---|---|
| 性能 | 列表首屏 ≤ 1s（本地缓存 + 后台刷新）；探针四项并行 ≤ 5s；预览生成 ≤ 300ms |
| 可靠 | 创建 Job 幂等：先探测再创建；重复提交用 `idempotency-key`（前端 nonce）；定时对账孤儿 Job |
| 安全 | Token 密文；日志脱敏；URL 禁止内嵌凭据；删除 Job 二次确认；funnel 默认关闭 |
| 审计 | 9 类事件，90 天保留，游标分页，可按 actor/action 过滤，owner/admin 可清理过期记录 |
| 兼容 | Jenkins 2.3xx+（LTS）；CSRF 开/关都可工作；仅 Windows Agent（首版） |
| 可维护 | 模板、阶段映射、错误映射各一处单源；新增阶段只改模板 + 开关表 |
| 可访问 | 表单 label 关联、探针结果 aria-live、向导步骤可键盘操作 |

---

## 9. UI 规范

### 9.1 设置页（对齐 Sonar）

- 双栏 `grid-template-columns: repeat(2, minmax(0, 1fr)); gap:16px`，≤1024px 单列堆叠。
- 左栏为带边框卡片（`--card-bg`，圆角 10，padding 14），字段间距 14，label 12px `--text-muted`，input 高 30。
- Token 行：input + 「查看原文」/「隐藏」/「清除」三个次按钮；下方一行状态说明（当前掩码 + 存储说明）。
- 右栏两张卡：「自动检测」四项 ProbeLine（每行：状态圆点 + label + value + hint）；「审计」最近 5 条（时间 + 动作 + 摘要）。
- 底部按钮左对齐：主按钮实心蓝，其余描边。

### 9.2 能力卡与向导

- 卡片沿用 30px 图标 + 标题 + 两行 desc + hint；未就绪时右上角橙色徽标。
- 展开面板宽 100%，内部 stepper 横向 5 步（圆点+连接线），当前步蓝色实心，已完成绿勾。
- 内容区两栏：左表单（约 62%）、右「本次配置」摘要（产品/环境/分支/模板/阶段开关数/Job 名）。
- 脚本预览：浅色 `--surface` 背景 + 行号列（26px，灰色右对齐），等宽 11px，行高 1.65；超 340px 高滚动，可切 textarea 编辑。
- 底部固定操作条：上一步 / 下一步（主）/ 取消；第 4 步主按钮文案为「创建 Job」。

### 9.3 CI/CD 列表与详情

- 表格行高 38，状态用「圆点 + 文案」而非纯色块；悬停行浅蓝；列表顶部在未配置时显示琥珀色提示条（含「去设置」）。
- 阶段条：P0 固定 9 个等宽节点，完成绿、进行中蓝脉冲、失败红、未开始灰；节点下方 9px 阶段名，最多两行；窄屏横向滚动。
- 日志：深色 `#0f172a` 底、等宽 10.5px，行号灰列，错误行红字；自动跟随开关（默认开）。
- 抽屉宽度 `min(660px, 100vw)`，右侧滑入；打开时背景内容 `inert`，Esc 关闭并归还焦点，Tab 焦点陷阱保证键盘不逃逸。

### 9.4 状态色

| 状态 | 色 |
|---|---|
| 进行中 / 信息 | `--accent` 蓝 |
| 成功 | `#16a34a` |
| 失败 | `#dc2626` |
| 排队 / 未开始 | `#94a3b8` |
| 中止 / 警告 | `#d97706` |

### 9.5 动效

hover 120ms；面板展开 200ms `ease-out`；步骤切换 180ms 淡入；阶段节点推进 240ms 填充；日志新行 120ms 淡入；`prefers-reduced-motion` 全部降级为透明度。

---

## 10. 验收标准

| 编号 | Given | When | Then |
|---|---|---|---|
| AC-01 | 打开 设置 → 数据 | 查看页签 | 出现「Jenkins」，位于 JMeter 之后；命令面板搜索 `jenkins` 可直达 |
| AC-02 | 填写地址/用户名/Token | 点「连接测试」 | 四项探针各自 loading 后给出 ok/失败 + hint，未保存也可测 |
| AC-03 | 探针 4/4 通过且配置未变化 | 保存配置 | `configured=true`、`healthy=true`，徽标显示「Jenkins 已连接」 |
| AC-04 | 配置已保存但未测试或测试失败 | 保存配置 | 徽标显示「已保存 · 待检测」，创建/更新/删除/构建禁用 |
| AC-05 | 已健康配置 | 修改任一连接字段或点「重新探测」 | `healthy` 立即变 false，卡片与列表写操作同步禁用 |
| AC-06 | Token 已保存 | 点「查看原文」并确认 | 二次确认后显示原文并写审计；点「隐藏」恢复掩码 |
| AC-07 | 已有 Token | Token 输入留空保存 | 原 Token 不被覆盖；点「清除」才清空并使配置/健康状态失效 |
| AC-08 | 未配置或未健康 | 展开 Jenkins 卡 | 只显示引导卡，不展示向导；已保存未健康时原因准确 |
| AC-09 | 进入向导 step1 | 选择无仓库产品 | 显示「未关联仓库」并禁止下一步 |
| AC-10 | step2 | 关闭全部 9 个阶段开关 | 阻止下一步并提示「至少启用一个阶段」 |
| AC-11 | step2 | 查看模板与开关 | P0 仅 served；9 个开关名称与 canonical `SKIP_*` 一一对应 |
| AC-12 | step3 | 查看生成脚本 | 含 9 个 `stage()`、9 个 `when expression`、当前环境默认值、Windows PowerShell 约束 |
| AC-13 | step3 | 未勾选「我已确认」 | 下一步被拦截；勾选后可继续 |
| AC-14 | step3 | 编辑脚本加入 `sh`/`npm`/缺少参数 | 错误定位到行，`aria-invalid=true`，阻止前进 |
| AC-15 | step4 | 输入非当前前缀 Job 名 | 阻止创建并提示前缀限制 |
| AC-16 | step4 | 输入当前前缀下同产品同名 Job | 显示「将更新」，提交走 config.xml 且保留历史 |
| AC-17 | step4 | 输入当前前缀下跨产品同名 Job | 禁止覆盖 |
| AC-18 | step5 创建/更新成功 | 查看结果与列表 | 文案和审计区分 created/updated；新 Job 状态 `idle`，详情不伪造日志 |
| AC-19 | 健康配置且产品有仓库 | 点「构建」 | 状态先 queue 后 running；阶段按启用列表推进，日志编号连续 |
| AC-20 | 构建成功 | 查看详情 | 阶段条全绿；产物页列出部署包、构建日志与 Sonar 报告 |
| AC-21 | 构建失败 | 查看详情 | 失败阶段标红，日志含 `error_code` 与可执行 `error_hint` |
| AC-22 | queue 或 running | 点「中止」 | 分别取消队列/停止构建，状态 aborted，写历史并释放锁 |
| AC-23 | 编辑 Job | 改分支、安装目录、节点并保存 | `config.xml` 更新；后续日志与详情使用新目录/节点 |
| AC-24 | 日志含 Token 字样 | 查看日志 | 敏感值显示为 `***`，不泄露原文 |
| AC-25 | 打开/关闭详情抽屉 | 使用 Esc、关闭按钮、Tab/Shift+Tab | 打开聚焦抽屉，Tab 不逃逸，关闭恢复触发控件焦点 |
| AC-26 | 1680/1024/768/390 视口 | 查看列表与向导 | 无页面级横向溢出；表格与阶段条在容器内滚动；390px 步骤仅显示圆点 |
| AC-27 | 断网/控制器不可达 | 触发创建或构建 | 返回 `JENKINS_UNREACHABLE` 与 hint；不产生半创建 Job 记录 |
| AC-28 | 阶段插件不可用 | 查询构建详情 | 按 wfapi → Blue Ocean → 日志标记降级，并如实返回 `stageSource`；全部失败为 `unknown` |

---

## 11. 实施计划

| 步骤 | 文件 | 内容 | 工期 |
|---|---|---|---|
| 1 | `server/src/db/migrations/*jenkins*` + `services/jenkins/config.ts` | 配置/健康状态、密文、审计、迁移 | 1.0d |
| 2 | `server/src/services/jenkins/client.ts` | REST 封装、crumb、错误映射、四项探针 | 1.5d |
| 3 | `server/src/services/jenkins/templates/served.ts` | 9 阶段模板、canonical 参数、渲染与校验 | 1.5d |
| 4 | `server/src/services/jenkins/jobs.ts` / `builds.ts` | create/update/delete、队列与构建轮询、阶段三源降级、日志尾部、对账 | 2.0d |
| 5 | `server/src/routes/jenkins.ts` + DTO | §7.4 全部接口、校验、幂等与错误体 | 1.5d |
| 6 | `web/src/pages/JenkinsSettingsTab.tsx` + `settingsTabs.ts` + `SettingsPage.tsx` | 设置页与两处注册接线 | 1.5d |
| 7 | `web/src/pages/JenkinsPipelinePanel.tsx` + `ReportPage.tsx` + 图标 | 第 11 张卡与五步向导 | 2.0d |
| 8 | `web/src/pages/CicdPage.tsx` | 列表、筛选、KPI、详情抽屉、日志、操作与无障碍 | 2.0d |
| 9 | 单测 + Playwright | 模板/DTO/错误映射/状态机；桌面与移动主链、失败分支、键盘焦点 | 1.5d |
| 合计 | — | — | **14.5 人日** |

上线顺序：配置页与迁移 → 客户端/探针 → 模板与预览 → 创建 → 列表/日志 → 对账与降级。每步可独立演示。

---

## 12. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | Jenkins 版本/插件差异导致阶段不可用 | 按 wfapi → Blue Ocean → 日志标记降级；返回 `stageSource:'wfapi'|'blueocean'|'log'`，全部失败为 `unknown` |
| R2 | CSRF 配置错误导致全部写操作 403 | 探针第 4 项提前暴露；错误码映射给「允许 API Token / 检查代理」 |
| R3 | 同名 Job 覆盖误伤他人流水线 | step4 明确「将更新」；仅当前前缀且同产品可更新，跨产品或非前缀同名项禁止覆盖 |
| R4 | 日志含敏感信息 | 服务端脱敏 + 前端二次过滤；日志只读尾部 |
| R5 | 模板与技能版本漂移 | 模板常量带版本号；PR 检查模板 diff；Job 详情显示模板版本 |
| R6 | 轮询打爆 Jenkins | 自适应间隔（运行中 5s、空闲 30s）；页面隐藏时暂停 |
| R7 | Jenkins 侧 Job 被人工删除或本地记录孤儿化 | 定时对账；404 标记 `unknown` 并保留历史，不自动删除 |

**回滚**：设置页与卡片、列表均为新增入口，删除菜单/卡片即恢复原状；数据库新增表不影响存量；不修改现有 Sonar/JMeter 逻辑。

---

## 13. 附录

### A. 参考技能证据

- `SKILL.md`：served 后端 9 阶段与 9 个 canonical `SKIP_*` 参数；frontend 6 阶段仅作 P1 参考。
- `SKILL.md`：Windows 编码、进程隔离、路径规范、端口检测容错。
- `config/bemp-deploy.yml`：git/maven/sonar/deploy/services 字段清单。
- `assets/Jenkinsfile-served`：P0 阶段定义与 Windows 约束基线。
- `assets/Jenkinsfile-frontend`：P1 参考，不进入本期生成器。

### B. 现有代码锚点

- `web/src/pages/SonarSettingsTab.tsx`：草稿测试、Token 掩码/查看/清除、探针与审计组件基线。
- `web/src/ui/settingsTabs.ts`：`SettingsTabKey` 联合类型与数据组页签顺序（Sonar/JMeter 之后接 Jenkins）。
- `web/src/pages/SettingsPage.tsx`：设置组件 import 与条件渲染，新增页签必须同步接线。
- `web/src/pages/ReportPage.tsx`：当前 10 张 `reportCards`，Jenkins 为第 11 张；`PanelKey`、`panelSetters`、`panelOpen` 需同步扩展。
- `web/src/ui/ReportCardIcon.tsx`：图标映射。

### C. 竞品来源

- GitHub Actions workflow 语法 / `workflow_dispatch` / reusable workflows：`https://docs.github.com/actions`
- Jenkins Remote Access API：`https://www.jenkins.io/doc/book/using/remote-access-api/`
- CloudBees：用 REST API 创建 Job（`createItem` + `config.xml` + crumb）：`https://docs.cloudbees.com/docs/cloudbees-ci-kb/latest/client-and-managed-controllers/how-to-create-a-job-using-the-rest-api-and-curl`
- GitLab CI YAML：`https://docs.gitlab.com/ee/ci/yaml/`

### D. 术语

| 术语 | 含义 |
|---|---|
| Job 全名 | 带前缀的 Jenkins 任务名，如 `MTask-BEMP5-dev` |
| 模板 | 由技能沉淀的 Jenkinsfile 骨架；P0 仅 served，frontend 仅 P1 参考 |
| 阶段开关 | 生成脚本时决定某阶段默认是否 `SKIP_*` |
| 探针 | 设置页四项连通性检测 |
| queue id | Jenkins 排队项 ID，用于把「触发」映射到具体构建号 |

### E. DEMO 说明

**文件**：`docs/Jenkins_CICD_Demo.html` — 单文件，CSS/JS 全内联、零外部依赖，双击即开；1680×1050 设计基准，兼容 1024/768/390。

**主线（可完整点通）**

1. 设置 → Jenkins：填 Token → 连接测试（四项逐项 loading → 4/4）→ 保存；未测试直接保存只进入「已保存 · 待检测」，不能创建/构建。
2. 能力中心：11 张卡（前 10 张沿用现状，第 11 张 Jenkins 高亮「新」）；未就绪时卡面显示「环境未就绪」，展开只给引导卡。
3. 向导 5 步：目标产品（无仓库产品禁止下一步）→ 构建参数（固定 served、9 个阶段开关）→ 脚本预览（9 个 `stage()` + 9 个 `when expression`，可编辑并行级报错）→ 创建确认（前缀/同名/跨产品保护）→ 成功页。
4. CI/CD 列表：3 条预置 + 新建 Job；KPI 按今日/近 7 天统计；DEMO 可选择构建成功、认证失败或中止；日志阶段编号连续且 Token 自动脱敏。
5. 详情抽屉：未构建不伪造日志；阶段条、日志跟随/暂停、历史、产物；queue/running 可中止；Esc 关闭、Tab 焦点陷阱、焦点归还。
6. 编辑 Job 可改分支、安装目录和节点；删除仅允许非活动 Job。

**覆盖验收**：AC-02~AC-26 可在 DEMO 直接复现；AC-01、AC-27、AC-28 以及真实 Jenkins 写入、DTO、审计分页与孤儿对账需产品实现后验证。

**复测证据**：`docs/evidence/T06419-review/05-390-list-fixed.png`、`06-390-wizard-fixed.png`；浏览器回归覆盖配置/探针/门禁、五步向导、无仓库、9 开关、脚本行级错误、前缀保护、创建、成功/失败/中止、queue 中止、目录编辑、日志脱敏、焦点与 390px 布局，控制台无错误。

**与真实实现的差异（开发注意）**

- DEMO 的 Jenkins 调用全部前端模拟（无网络请求、无真实 Job）；后端须按 §7.4 / §7.5 实现。
- DEMO 脚本为可读的精简 served 示例；真实模板还须包含技能基线的完整 PowerShell 部署、进程隔离、端口检测、健康检查与回滚细节。
- DEMO 使用固定示例数据（BEMP5.0 / MTask / AirMirror三期 / QuietSentry）；真实产品列表来自项目 API。
- DEMO 设置页预填示例地址、用户名、节点标签与工作目录，便于直接体验；真实表单默认值为空（见 FR-1）。
- 所有邮箱、Token、内网地址均为占位或虚构值，不含真实凭据。
