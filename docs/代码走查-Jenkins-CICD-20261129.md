# MTask 十一期 Jenkins CI/CD 会话代码走查

**审查对象**：`1322641a1804e0788b8a00b35c148df68ab3f9dd`（feat(jenkins): complete CI/CD wizard, builds and audit，16 files，+1952/−11）
**审查范围**：本批提交及其依赖的 Jenkins 模块：`server/src/services/jenkins/{client,jobs,builds,reconcile,templates/served}.ts`、`server/src/routes/jenkins.ts`、`jenkinsSettings.ts`、`db/jenkinsSchema.ts`，以及 `web/src/pages/{JenkinsPipelinePanel,CicdPage,ReportPage}.tsx`、相关 CSS、入口与测试脚本。
**验证基线**：`build:server`、`build:web`、`web tsc --noEmit`、`server/scripts/verify-jenkins-builds.mts` 均通过。但该测试使用假 Jenkins，未覆盖真实 Jenkins 的 `Location` 响应、`config.xml` 参数注册、Bearer/CLI Token 脱敏、404 队列丢失、并发触发、SSO 302、日志增量等契约。

## 一、总体结论

整体架构是清晰的：`client → jobs/builds → routes → UI` 分层明确，PRD 的单源模板、9 阶段、9 个 SKIP 开关、错误码、审计、软删和门禁方向都正确；代码可读性总体良好，类型和 DTO 基本完整。

但当前状态**不建议直接进入验收或生产**。主要不是“代码写得乱”，而是**真实 Jenkins 协议契约没有被测试覆盖**，以及**日志安全与模板输入边界存在高风险缺口**。最严重的问题会让构建永远停在 `queue`、中止后 Jenkins 仍继续部署，或日志里的 Token 实际未脱敏。

结论一句话：**骨架合格，协议接入和边界安全不合格；“假 Jenkins 全绿”给出了过度乐观的信号。**

## 二、高优先级问题（建议先修）

### H1. 真实 Jenkins 的队列 ID 必然丢失，构建会卡在 queue（P0）

**位置**
- `server/src/services/jenkins/client.ts:78-84`：`fetchText()` 只返回 `{status,text,contentType}`，没有返回响应头。
- `server/src/services/jenkins/client.ts:248-254`：`buildWithParameters()` 把响应体 `res.text.trim()` 当成队列 URL。
- `server/src/services/jenkins/builds.ts:221-223`：用 `queueUrl.match(/\/queue\/item\/(\d+)/)` 解析 `queueId`。
- `server/src/services/jenkins/builds.ts:252-280`：只有 `queueId` 存在时才轮询队列项。

**实际行为**
真实 Jenkins 的 `POST /job/<name>/buildWithParameters` 通常返回 `201`，响应体为空，队列地址在 `Location` 响应头中，例如 `Location: .../queue/item/123/`。当前代码拿不到 `headers`，`queueUrl` 为 `null`，`queueId` 也为 `null`：

```ts
// client.ts 当前实现
return { queueUrl: res.status === 201 || res.status === 200 ? (res.text.trim() || null) : null };
```

随后 `pollBuild()` 既不进入 `if (!buildNumber && queueId)`，也没有 `buildNumber`，最终永远返回 `queue`。前端会一直转圈；`disableConcurrentBuilds()` 还会让该 Job 的后续构建被锁住。更严重的是，中止时 queue 分支没有 `queue_id`，只把本地记录标成 `aborted`，**Jenkins 侧队列项仍可能继续执行并完成部署**。

**触发场景**：任何真实 Jenkins 上的“创建后立即构建”或列表“运行”操作。
**为什么测试没发现**：`server/scripts/verify-jenkins-builds.mts:31-34` 的假服务器特意把队列 URL 放在响应体里，而不是 `Location` 头，正好绕过了真实契约。

**修复建议**
1. 让底层响应返回 headers：`fetchText`/`request` 返回值增加 `headers: Headers`。
2. `buildWithParameters` 优先读 `Location`，响应体只作为兼容兜底。
3. 如果 `Location` 缺失，轮询 `/queue/api/json?tree=items[id,url,why,blocked,buildable]`，按 Job URL 匹配队列项，避免依赖响应体。
4. 增加真实契约测试：空 body + `201 + Location`，断言 `queueId` 非空、状态能从 queue 进入 running。

```ts
// client.ts 方向性修复
async buildWithParameters(jobName: string, params: Record<string, string | boolean>) {
  const body = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const res = await this.request(`${jobPath(jobName)}/buildWithParameters`, {
    method: 'POST', body, contentType: 'application/x-www-form-urlencoded', accept: 'text/plain',
  });
  const location = res.headers?.get('location') ?? '';
  const queueUrl = location || res.text.trim() || null;
  return { queueUrl };
}
```

### H2. 404 错误码映射错误，队列丢失分支永远不成立（P0）

**位置**
- `server/src/services/jenkins/client.ts:105-115`：所有 404 统一映射为 `JENKINS_JOB_NOT_FOUND`。
- `server/src/services/jenkins/builds.ts:272`：队列项 404 分支判断 `e.code === 'JENKINS_HTTP' && e.status === 404`，与实际错误码不一致。

**影响**
- 队列项被 Jenkins 清理/丢失时，`pollBuild` 不会进入“标记 unknown”分支，而是把异常抛到路由，前端只能反复失败，构建记录长期 `queue`。
- `getBuild` 的 404 也没有区分“构建不存在”与“Job 不存在”，当前会被当作通用 Jenkins 错误，无法给出准确的未知状态。
- 写接口 404 统一显示“Job 可能被删除”，对构建/队列资源是误导。

**修复建议**
- 不要用错误码区分资源类型，改用 `status === 404` + 调用上下文；或新增 `JENKINS_QUEUE_NOT_FOUND`、`JENKINS_BUILD_NOT_FOUND` 等明确的 404 子码。
- `pollBuild` 队列分支按 `e instanceof JenkinsApiError && e.status === 404` 判断；`getBuild` 捕获 404 后落 `unknown`（`JENKINS_BUILD_LOST`），不要直接冒泡。

### H3. 日志脱敏对 Bearer / CLI Token 实际无效，却仍显示“已脱敏”（P1 安全）

**位置**：`server/src/services/jenkins/builds.ts:133-150`。

**复现结果**（已用 Node 复刻同一组正则）：
- `token=supersecret` → `token=***` ✅
- `password: hunter2` → `password: ***` ✅
- `Authorization: Basic dTp0` → `Authorization: ***` ✅（值被遮住）
- `Bearer abcdef123` → **原样保留** ❌，`redacted` 仍 +1
- `--token abc123` → **原样保留** ❌，`redacted` 仍 +1
- `{"token":"abc"}` → **原样保留** ❌（`":"` 分隔符不匹配内层 `(=\s*|:\s*)`）

**原因**：匹配成功后，回调又用 `String(args[0]).replace(/(=\s*|:\s*)(.*)$/s, ...)` 做第二次替换；`Bearer` 和 `--token` 的整段匹配没有 `=`/`:`，第二次替换不生效，但计数已经加一。UI 因此显示“已脱敏 N 处”，制造虚假安全感。

**影响**：Jenkins 控制台经常出现 `curl -H "Authorization: Bearer ..."`、`--token` 命令行和 JSON 配置；这些值会原样返回浏览器并被复制到剪贴板。

**修复建议**：不要对整段匹配再做二次替换，直接用每个 pattern 的捕获组前缀：

```ts
const patterns: Array<RegExp> = [
  /(Authorization\s*:\s*Basic\s+)[A-Za-z0-9+/=._-]+/gi,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi,
  /((?:api[_-]?token|access[_-]?token|token|password|passwd|secret|client[_-]?secret|access[_-]?key)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
  /((?:^|\s)--(?:token|password|secret)[=\s]+)[^\s]+/gi,
];

for (const re of patterns) {
  text = text.replace(re, (...args) => {
    redacted += 1;
    return `${String(args[1] ?? '')}***`;
  });
}
```

另加 JSON 形态规则（例如 `"token"\s*:\s*"..."`），并让测试断言**内容**而不是只断言 `redacted` 计数。

### H4. 模板字段可注入 Jenkinsfile / Groovy，`escapeSingleQuoted` 也不完整（P1 安全）

**位置**
- `server/src/services/jenkins/templates/served.ts:176`：`productName` 原样进入 `//` 头部注释。
- `server/src/services/jenkins/templates/served.ts:209`：`productName` 原样进入双引号 `echo`。
- `server/src/services/jenkins/templates/served.ts:132-135`：`escapeSingleQuoted()` 只替换 `'`，不处理反斜杠、换行和控制字符。
- `server/src/services/jenkins/templates/served.ts:233-249`：`validateTemplateInput()` 对 `productName` 只校验非空，对 `installDir` 只校验开头 `X:/`，对 `repoUrl`/`branch`/`nodeLabel` 没有字符白名单。

**影响**
- 产品名包含双引号/换行时，可提前闭合 `echo` 字符串并插入额外的 Groovy 行；`validateJenkinsfile()` 只按行检查 `pipeline`、stage 数量、9 个固定阶段和 `sh/npm/nginx`，不解析字符串内部，也不禁止 `powershell`，因此**可以在 Jenkins Agent 上执行非预期的 Groovy/PowerShell 步骤**。
- `installDir` 带换行、`repoUrl` 以反斜杠结尾等输入会破坏 Jenkinsfile 语法；`escapeSingleQuoted` 未先转义 `\`，输入以 `\` 结尾时会把闭合引号转义掉。
- `validateTemplateInput` 允许 `productName` 中的任意字符，但该值同时进入注释和双引号字符串，单靠“非空”不够。

**修复建议**
1. 对每个模板字段建立白名单，而不是只做空值校验：
   - `productName`：字母/数字/中文/空格/`._-`，禁止引号、反斜杠、换行、`$`、`{}`；
   - `branch`：`^[A-Za-z0-9._/-]+$` 且不允许 `..`；
   - `installDir`/`scriptPath`：Windows 绝对路径白名单，禁止换行和控制字符；
   - `nodeLabel`：`^[A-Za-z0-9._-]+$`；
   - `repoUrl`：拒绝空白、换行和 `user:password@` 形式。
2. `escapeSingleQuoted` 先转义反斜杠再转义单引号：

```ts
function escapeSingleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}
```

3. 对 `productName` 在注释和 `echo` 中都使用安全转义/白名单后的值，禁止原始插值。
4. 在 `validateJenkinsfile` 之外增加一层**结构化模板参数校验**；自定义脚本编辑也不能绕过必填变量、PowerShell-only 和路径校验。

### H5. `config.xml` 的 `<properties/>` 为空，首次 `buildWithParameters` 可能直接 400（P1）

**位置**：`server/src/services/jenkins/jobs.ts:107-122`，生成 `<properties/>` 空节点；PRD FR-7 明确要求 `<properties>` 写参数定义。

**影响**
Jenkinsfile 里的 `parameters` 块通常要等 Job 首次运行后才被 Jenkins 注册；新建 Pipeline Job 时 config.xml 没有参数定义，立即调用 `buildWithParameters` 可能返回 `400 This job does not have parameters`。当前“创建 → 立即构建”的主流程在真实 Jenkins 上存在首跑失败风险，而假 Jenkins 会无条件接受。

**修复建议**
- 在 `buildPipelineConfigXml()` 中按 9 个阶段和 3 个固定参数生成 `<properties><hudson.model.ParametersDefinitionProperty>...`，至少包含 `GIT_BRANCH`、`DEPLOY_ENVIRONMENT`、`FORCE_OVERWRITE`、9 个 `SKIP_*` 的 boolean 定义。
- 增加真实 Jenkins 集成测试：创建后不先跑默认构建，直接 `buildWithParameters`，断言 201/队列项存在；若首跑仍失败，回退为“先触发一次默认构建注册参数，再触发参数构建”，并在 UI 明示。
- 如果产品决定只依赖 Jenkinsfile 参数，则必须删除 PRD 中的 `<properties>` 约束并补一条真实契约测试，不能保持“代码空、文档要求有”的状态。

### H6. 编辑 Job 会静默覆盖用户自定义脚本（P1 数据丢失）

**位置**
- `web/src/pages/CicdPage.tsx:213-219`：编辑弹窗只 PUT `branch/installDir/nodeLabel/scriptPath`，不发送 `script`。
- `server/src/routes/jenkins.ts:185-197`：更新时 `script` 为 `undefined`。
- `server/src/services/jenkins/jobs.ts:181-183`：`input.script` 为空时回落到 `render.content`（模板重新生成）。

**影响**
用户在向导中编辑并确认过的 Jenkinsfile，会在下一次“编辑 Job”保存时被模板静默覆盖；自定义阶段、命令、注释全部丢失，且没有提示。对 CI/CD 是高风险数据丢失。

**修复建议**
- 首选：编辑弹窗加载 `GET /jenkins/jobs/:id` 返回的 `script`，提供脚本 textarea 并回传 `script`；保存前再次校验。
- 或者后端区分“只改参数”和“改脚本”：只改参数时保留 `config_xml` 中现有脚本；如果参数变化会影响模板变量（安装目录等），提示用户“将重新生成脚本，是否继续”。
- 不建议简单用 `currentScript || undefined` 兜底，因为用户改了 `installDir` 后旧脚本里的 `INSTALL_DIR` 仍是旧值；必须有显式确认或脚本级变量同步。

### H7. 切换产品未清空安装目录、分支、Job 名，可能部署到上一个产品的目录（P1 高危误操作）

**位置**
- `web/src/pages/JenkinsPipelinePanel.tsx:199-206`：`selectProject()` 只重置 `repoIndex/repos/preview/script/confirmed`，不清 `installDir/branch/scriptPath/jobName`。
- `web/src/pages/JenkinsPipelinePanel.tsx:104-116`：跟随顶栏工作区切换时同样不清这些字段。
- `web/src/pages/JenkinsPipelinePanel.tsx:178-189`：`loadRepos()` 只有 `if (!installDir)` 才自动填安装目录。

**影响**
从产品 A 切到产品 B 后，`installDir` 仍是 A 的部署目录；如果用户直接下一步，B 的构建会部署到 A 的目录。Job 名也可能保留 A 的名字，造成跨产品覆盖/冲突。这是本次走查里最危险的 UI 状态泄漏之一。

**修复建议**
- 抽出 `resetProjectDerivedState()`：切换产品/工作区时清空 `installDir`、`branch`、`scriptPath`、`jobName`，并清空 `dirs`。
- `loadRepos()` 对新产品的第一个仓库始终设置 `installDir`（或明确让用户重新选择），不要因为旧值非空就跳过。
- 在 step2 增加“安装目录必须属于当前产品候选/手动确认”的提示；跨产品 Job 名冲突继续由服务端拒绝。

### H8. `JenkinsNotReadyError` 未映射 409，所有写接口会落到 500（P1）

**位置**：`server/src/routes/jenkins.ts:23-37` 的 `fail()` 只识别 `JenkinsJobValidationError`、`JenkinsBuildError`、`JenkinsApiError`；`assertJenkinsReady()` 抛出的是 `services/jenkinsSettings.ts:46-53` 的独立 `JenkinsNotReadyError`。

**影响**
配置未保存或健康检查未通过时，创建/编辑/删除/触发/日志/中止等接口返回 500 + 通用错误，而不是 PRD 的 409 和可执行 hint；前端只能显示“Jenkins 环境未就绪”的原始 message，无法引导用户去设置页。

**修复建议**

```ts
import { JenkinsNotReadyError } from '../services/jenkinsSettings';

// fail() 内增加：
if (e instanceof JenkinsNotReadyError) {
  res.status(409).json({ error: e.message, code: e.code, hint: e.hint });
  return;
}
```

同时把 `JenkinsApiError` 里的 `JENKINS_NOT_READY` 分支保留，覆盖构造函数抛出的同类情况。

### H9. 完成时间写成“轮询发现时间”，KPI 会算错日期（P1 正确性）

**位置**：`server/src/services/jenkins/builds.ts:289-301`，终态统一 `finished_at: nowIso()`，没有使用 Jenkins 的 `timestamp + duration`。

**影响**
- 用户关闭浏览器后，构建昨天完成，今天打开详情触发一次 poll：本地 `finished_at` 写成今天，`todaySuccess` 把昨天成功算成今日成功。
- 服务重启后补轮询、页面隐藏后恢复轮询，同样会把历史构建算到当前日期。
- `duration_ms` 有值但 `finished_at` 不是实际完成时间，KPI 的“今日成功/失败”和平均耗时口径不一致。

**修复建议**

```ts
const finishedAt = typeof raw.timestamp === 'number' && typeof raw.duration === 'number'
  ? new Date(raw.timestamp + raw.duration).toISOString()
  : nowIso();

updateBuild(row.id, {
  // ...
  finished_at: mapped === 'running' ? null : (row.finished_at ?? finishedAt),
});
```

并在终态早退条件里去掉 `&& row.log_text`，避免无日志的终态构建每次 poll 都访问 Jenkins 并重复写 `finished_at`。

### H10. 日志整文件下载 + 缓存读取被健康门禁阻断（P1 性能/可用性）

**位置**
- `server/src/services/jenkins/builds.ts:317-326`：先 `assertJenkinsReady()`，再 `try` 拉日志；Jenkins 不可达/未健康时，即使本地 `log_text` 有缓存也直接抛错。
- `server/src/services/jenkins/client.ts:268-275`：`consoleText` 拉完整日志，`start` 参数虽传给 `X-Text-Size`，但返回 `nextStart: null`，实际没有增量。
- `server/src/services/jenkins/builds.ts:126-127`：阶段降级时每次 `pollBuild` 都重新拉完整 `consoleText`。

**影响**
- 大日志（几十 MB）会占内存、拖垮请求，PRD FR-9 明确要求“只取尾部 500 行 + `X-Text-Size` 增量，不整文件下载”。
- Jenkins 故障时详情页连本地缓存日志都看不了，违背 FR-8“详情仍可查看本地缓存”。
- 运行中每 5 秒一次 poll，若 wfapi/Blue Ocean 都不可用，会每 5 秒拉一次完整日志，直接打爆 Jenkins，违背 R6。

**修复建议**
- 使用 `logText/progressiveText?start=<offset>`（或等价接口），从响应头 `X-Text-Size` 得到 `nextStart`；只存新增片段，并在服务端拼接/截断尾部 500 行。
- 或在拉取前先请求日志大小，再按字节 offset 拉尾部；无论如何设置单次上限（如 1 MB）。
- 把 `assertJenkinsReady()` 放进 `try`：失败时若 `row.log_text` 存在，返回缓存并标记 `stale: true`；只有无缓存时才抛错。
- 运行中阶段解析优先使用 wfapi/Blue Ocean；日志降级应加节流/缓存，不能每次 poll 全量拉。

### H11. `repoUrl` 可能把凭据写入 config.xml、数据库和 UI（P1 安全）

**位置**
- `server/src/routes/jenkins.ts:67`：`git remote get-url origin` 原样返回。
- `server/src/routes/jenkins.ts:74-76`：直接放进 `repos[].repoUrl`。
- `server/src/services/jenkins/templates/served.ts:192`：写入 Jenkinsfile 的 `GIT_REPO_URL`。
- `server/src/services/jenkins/jobs.ts:219`：写入 `config.xml` 和 `jenkins_jobs.repo_url`。

**影响**
如果仓库 remote 使用 `https://user:token@host/...` 形式，Token 会出现在：
- 前端“仓库与分支”展示；
- Jenkins Job 的 `config.xml`（Jenkins 侧可见）；
- MTask 数据库 `jenkins_jobs.repo_url`；
- Jenkinsfile 的 `GIT_REPO_URL` 环境变量和构建日志。

这违反 PRD FR-10“Git 凭据不落日志/不落明文”的精神。

**修复建议**
- 采集时解析 URL，发现 `username/password` 非空就剥离 userinfo，或直接拒绝并要求使用 Jenkins Credentials。
- 如果必须保留原始 URL，至少不入模板、不入 config.xml，改用 Jenkins `credentialsId` 绑定。
- 补一条测试：remote 为 `https://user:secret@git.example/repo.git` 时，返回值和 DB 中不得出现 `secret`。

## 三、中优先级问题（影响验收或稳定性）

| # | 问题 | 位置 | 影响与修复 |
|---|---|---|---|
| M1 | step3 预览失败后行级错误不显示 | `JenkinsPipelinePanel.tsx:225-246`、`428-439` | `generatePreview()` 失败时 `setPreview(null)` 但 `setValidation(errors)`；错误 `<ul>` 只在 `{preview && ...}` 内渲染，用户停在空白 step3。将 validation 错误块移到 `preview` 条件外，或失败后回到 step2 展示。 |
| M2 | step2 未在本地阻止 9 个开关全关 | `JenkinsPipelinePanel.tsx:418-420` | AC-10 要求阻止下一步并提示“至少启用一个阶段”；当前直接 `setStep(3)`，只靠服务端 400。按钮前增加 `Object.values(stageEnabled).some(Boolean)` 校验并 `role=alert` 提示。 |
| M3 | 草稿恢复断链、创建成功后不清草稿 | `JenkinsPipelinePanel.tsx:98-131`、`174-176`、`274-276` | 草稿保存了 step/script，但**不保存 preview/previewHash**；恢复时 step 3/4 没有 preview，按钮禁用或空白。创建成功后也没有按 PRD 清 `sessionStorage('jenkins.wizard')`，关闭再开回到无 preview 的 step4。建议草稿只恢复到 step2，或在 step3/4 重新生成预览；创建成功调用 `resetWizard()`。 |
| M4 | CI/CD 列表最新构建取全局 200 条 | `CicdPage.tsx:90-98`、`58-60` | `/jenkins/builds?limit=200` 是全局最近 200 条；Job 多/构建多时，较早 Job 找不到自己的最新记录，状态/耗时回落到 `job.status`。应由后端按 Job 返回 latest build（SQL join/窗口函数），或列表接口分页。 |
| M5 | 运行中日志不刷新 | `CicdPage.tsx:175-182` | effect 依赖 `build.id/status/drawerTab`；poll 只改 build 对象但 status 仍 `running`，依赖不变，日志不重取，“自动跟随”失效。增加 `updatedAt/buildNumber` 依赖，或在每次 poll 成功后主动拉日志。 |
| M6 | 中止 `abort_confirmed_at` 语义错误 | `builds.ts:345-355` | queue/running 分支立即写 `abort_confirmed_at`，但 Jenkins 只是“已请求”，未确认停止；应将 `abort_requested_at` 与 `abort_confirmed_at` 分开，终态 poll 后再写 confirmed。queue cancel 404（已启动）也未降级为继续轮询。 |
| M7 | 阶段降级永远 `stage_source='log'`，且可能编造空阶段 | `builds.ts:114-130` | 即使日志没有任何 `[Pipeline]` 标记、甚至 Jenkins 认证失败，也返回 `source:'log'`；PRD 要求“三者不可用返回 unknown/不得编造”。增加 `unknown` 来源并返回固定 9 个 unknown 节点，或 UI 明确显示“阶段未知”。 |
| M8 | 触发并发非原子，创建/更新与 Jenkins 写入无补偿 | `builds.ts:202-236`、`jobs.ts:211-247` | `triggerBuild` 先读 `job.status` 再 `await Jenkins`；两个请求可同时通过，产生两条本地记录/重复排队。`createOrUpdateJob` 先写 Jenkins 再写 DB，DB 失败会留下无本地记录的孤儿 Job，下次创建被 409 拒绝。建议用 SQLite 条件更新/事务占锁、`idempotency-key`、失败时补偿删除或标记 orphan。 |
| M9 | `JenkinsNotReady` 之外，SSO 302 被当成功 | `client.ts:180-188`、`jobs.ts:222-230` | `request()` 把 302 当普通 2xx；`jobExists()` 会对登录跳转返回 true，后续写操作可能写到错误页面/静默失败。应对 3xx 明确报 `JENKINS_AUTH`/`JENKINS_SSO_REDIRECT`。 |
| M10 | 后端 hint 未透传给 UI | `web/src/api/client.ts:63` | `ApiError` 只取 `body.error` 作为 message，`hint` 丢失；CicdPage/向导 catch 只显示 `e.message`。增加 `ApiError.hint`，统一 `formatApiError(e)` 展示 `message + hint`，尤其配置未就绪、Job 同名、预览不匹配。 |
| M11 | `timeoutSec`/`pollSec` 配置实际未使用 | `client.ts:163`、`CicdPage.tsx:161-170` | 设置页允许配置超时/轮询间隔，但客户端固定 30/60 秒，前端固定 5/10 秒。要么接入配置，要么删除这些字段，避免用户以为已生效。 |
| M12 | 产物 Tab 把安装目录当部署包 | `CicdPage.tsx:387-393` | PRD FR-8 要求“部署包路径、大小、备份目录”；当前只显示 `installDir` 和“报告见日志”，`jenkins_artifacts` 表未使用。应调用 Jenkins artifacts API 或从构建记录落库，展示真实包路径/大小/备份目录。 |
| M13 | 日志行号始终从 1 开始 | `CicdPage.tsx:365-368`、`builds.ts:148-150` | 尾 500 行丢失真实偏移，AC-19 要求“日志编号连续”。服务端返回 `logStartLine/offset`，前端显示 `offset + i + 1`；同时 route 增加 `offset` 参数。 |
| M14 | 路由契约与 PRD 不一致 | `routes/jenkins.ts:176`、`235` | PRD 是 `PATCH /jobs/:id`、`POST /jobs/:id/build`、错误体 `{code,message,hint}`；实现是 `PUT`、`/builds`、`{error,...}`。内部 UI 能用，但外部 Agent/文档会对不上。统一契约或更新 PRD/DTO 文档，二者选一。 |
| M15 | 审计 90 天保留/清理未实现，actor 恒为 local | `jenkinsSchema.ts:95-103`、`jenkinsSettings.ts` | PRD FR-10 要求保留 90 天；当前没有定期清理，`actor` 固定 local。补 cleanup job 和真实操作者（或明确标注本地模式）。 |
| M16 | 产品无仓库时仍可触发 | `builds.ts:202-207` | 只在 Job 记录存在时触发，不校验产品/仓库是否仍有效；Job 删除后仓库失效仍可触发。触发前重新校验仓库/工作空间，或按 PRD 在无仓库时禁用。 |
| M17 | 自定义脚本校验可绕过必填变量/PowerShell-only | `served.ts:266-301`、`jobs.ts:181-191` | 用户编辑脚本时只检查 stage 数量、固定阶段、SKIP 参数、`sh/npm/nginx`；不校验 `INSTALL_DIR` 非空、Windows 路径、仅 PowerShell，可能生成不可执行或违反约束的 Job。 |

## 四、低优先级与规范问题

- `server/src/services/jenkins/builds.ts` 的 `jobToEditDefaults`、`stringOrNull` 导出未使用；`web/src/pages/jenkinsPipeline.css` 的 `.jenkins-panel-head/.jenkins-panel-actions` 与实际内联样式不一致，属死 CSS。
- `CicdPage` 的“打开 Jenkins”链接用 `encodeURIComponent(jobFullName)`，含 `/` 的 Job 名会变成 `%2F`；当前向导禁止 `/` 所以未触发，但应逐段编码 `jobFullName.split('/')`。
- `cicdPage.css` 的 `.cicd-modal` 使用 `min(420px,100%)` 且没有 `box-sizing:border-box`，在 390px 视口加 mask padding 可能横向溢出；补 `box-sizing` 并检查 AC-26。
- `renderServedTemplate` 的 `lineCount = split('\n').length - 1` 是换行数，不是严格行数；UI 显示“行”会产生 1 行偏差。
- `getBuildLog` 缓存命中时 `redactedCount` 返回 0，但文本其实曾被脱敏；UI 会显示“已脱敏 0 处”，应持久化脱敏计数或标记“缓存”。
- `listBuilds` 的 `q` 在 SQL `LIMIT` 之后做内存过滤，超出 limit 的记录搜不到；应把关键词条件下推到 SQL，或明确只搜索当前页。
- `jenkinsSchema.ts` 的 `jenkins_builds` 只有 `status/created_at` 索引，`finished_at` KPI 查询会全表扫描；补 `(finished_at)` 或 `(job_id, finished_at)` 索引。
- `JenkinsSettingsTab`/`CicdPage` 的 `healthy` 快照在页面内测试通过后不回写卡片状态（`ReportPage` 只在 mount 拉一次 `/settings/jenkins`）；需要事件/状态同步，避免“测试通过但卡片仍灰”。
- 编辑 Job 弹窗没有 Esc/焦点陷阱/初始聚焦；详情抽屉做了完整焦点管理（AC-25 只要求抽屉），但一致性欠佳。

## 五、优先级改进清单

| 优先级 | 编号 | 改进项 | 直接动作 |
|---|---|---|---|
| 高 | H1 | 队列 Location 解析 | `fetchText` 返回 headers；`buildWithParameters` 读 `Location`；补真实契约测试 |
| 高 | H2 | 404 资源区分 | 按 `status===404` + 上下文处理；队列/构建 404 落 unknown，不冒泡 |
| 高 | H3 | 日志脱敏 | 用捕获组前缀替换；补 Bearer/`--token`/JSON 规则；测试断言内容 |
| 高 | H4 | 模板注入 | 字段白名单；`escapeSingleQuoted` 先转义 `\`；禁止 productName 原样插值 |
| 高 | H5 | config.xml 参数 | `<properties>` 写入 12 个参数定义；真实 Jenkins 首跑测试 |
| 高 | H6 | 编辑保留脚本 | 编辑弹窗加载/回传 `script`，或后端显式保留并提示参数影响 |
| 高 | H7 | 切换产品清状态 | 重置 `installDir/branch/scriptPath/jobName`；loadRepos 总是填新目录 |
| 高 | H8 | 未就绪 409 | `fail()` 增加 `JenkinsNotReadyError` 分支 |
| 高 | H9 | 完成时间/KPI | `timestamp + duration` 计算；终态早退不依赖日志 |
| 高 | H10 | 日志增量/缓存 | progressiveText/offset；上限 1 MB；assert 放 try 内，缓存可读 |
| 高 | H11 | repoUrl 凭据 | 剥离 URL userinfo；改用 Jenkins Credentials；测试不得出现 secret |
| 中 | M1 | 预览错误展示 | 错误块移出 `preview` 条件，失败回 step2 |
| 中 | M2 | 阶段全关阻止 | step2 本地校验 + 提示 |
| 中 | M3 | 草稿恢复 | 只恢复 step2，或恢复时重新 preview；创建成功清 key |
| 中 | M4 | 最新构建 | 后端按 Job 返回 latest build |
| 中 | M5 | 日志自动跟随 | 依赖 `updatedAt` 或 poll 后主动拉日志 |
| 中 | M6 | 中止语义 | requested/confirmed 分离；queue 404 降级轮询 |
| 中 | M7 | 阶段 unknown | 增加 unknown 来源，固定 9 节点 |
| 中 | M8 | 并发/补偿 | 条件更新或事务占锁；idempotency-key；失败补偿 |
| 中 | M9 | SSO 302 | 3xx 明确报认证/重定向错误 |
| 中 | M10 | hint 透传 | `ApiError` 增加 hint，统一错误展示 |
| 中 | M11 | 超时/轮询配置 | 接入 `timeoutSec/pollSec` 或删除字段 |
| 中 | M12 | 产物信息 | 使用 Jenkins artifacts / `jenkins_artifacts` |
| 中 | M13 | 日志偏移 | 服务端返回 `logStartLine`，route 支持 `offset` |
| 中 | M14 | 路由契约 | 统一 PATCH/PUT、`/build` 路径和错误体 |
| 中 | M15 | 审计保留 | 90 天清理任务；真实 actor |
| 中 | M16 | 无仓库触发 | 触发前校验仓库/工作空间 |
| 中 | M17 | 自定义脚本校验 | 必填变量、路径、PowerShell-only 校验 |
| 低 | L1 | 死代码/CSS | 删除未使用导出和 `.jenkins-panel-*` |
| 低 | L2 | 打开 Jenkins URL | 按 `/` 分段编码 Job 全名 |
| 低 | L3 | 弹窗宽度 | `box-sizing:border-box`，390px 回归 |
| 低 | L4 | lineCount | 用实际行数或改标签为“换行数” |
| 低 | L5 | 缓存脱敏计数 | 持久化计数/标记缓存 |
| 低 | L6 | q 过滤 | 下推到 SQL 或说明仅当前页 |
| 低 | L7 | KPI 索引 | 增加 `finished_at` 索引 |

## 六、回归与测试建议

当前 `verify-jenkins-builds.mts` 是很好的服务级冒烟测试，但它是**假 Jenkins 协议**，不能替代真实契约测试。建议至少补以下用例：

1. `201 + Location + 空 body`：断言 `queueId` 解析、queue→running→success；中止队列时 Jenkins 收到 `cancelItem`。
2. `config.xml` 创建后首次 `buildWithParameters`：断言 12 个参数已注册，不依赖先跑默认构建。
3. 脱敏内容断言：`Bearer`、`--token`、`{"token":"..."}`、`password: ...` 都必须输出 `***`，且计数与实际替换数一致。
4. 404 场景：队列项 404、构建 404、Job 404 分别落 `unknown` / 准确错误码，不冒泡 500。
5. 并发触发：两个请求同时触发同一 Job，只允许一条本地记录/一次 Jenkins 队列；验证 `disableConcurrentBuilds` 之外的本地锁。
6. SSO 302：`jobExists`/写接口明确报认证错误，不把登录页当成功。
7. 日志增量：`progressiveText` 的 `X-Text-Size` 递增、尾 500 行、超大日志上限、Jenkins 不可达时缓存仍可读。
8. UI 回归：step2 全关、预览 400 行级错误、产品切换、草稿恢复、运行中日志刷新、390px 无横向溢出。

**建议的合并门槛**：H1-H11 全部修复并有对应测试后，再进入验收；H1/H2/H3/H5 必须用真实 Jenkins 或可回放的 Jenkins 契约录制验证，不能只看假服务器绿灯。

## 七、结论性评价

- **架构与可读性**：良好。分层、命名、注释、错误类型和审计方向都达到可维护水平；主要 DTO 有重复定义，但不影响当前功能。
- **协议正确性**：不合格。队列 Location、404 资源区分、config.xml 参数、日志增量四个真实 Jenkins 契约均未覆盖，且已有实现与 PRD 有偏差。
- **安全性**：不合格。日志脱敏存在实证漏网，模板字段存在注入面，仓库 URL 可能把凭据写入 config.xml/DB/UI；这三项应在生产前处理。
- **测试可信度**：偏乐观。假 Jenkins 只验证了“服务内部状态机”，没有验证“Jenkins 实际怎么返回”。
- **总体**：**有条件通过（需先修高优先级）**；不建议当前版本直接投产。

## 八、修复执行记录（2026-11-29）

本轮已按 H → M → L 顺序修复，改动全部留在工作区，未提交。

### 已完成

- **H1-H11**：队列 `Location` 解析、404 资源区分、日志捕获组脱敏、模板注入转义与输入白名单、config.xml 12 个参数、编辑保留脚本、切换产品完整重置、未就绪 409、`timestamp + duration` 完成时间、progressiveText 增量与缓存降级、repoUrl 凭据剥离均已落地。
- **M1-M7、M9-M17**：预览错误不再卡空白 step3、阶段全关本地阻断、草稿只恢复到 step2 且创建成功清 key、后端按 Job 返回 `latestBuild`、日志依赖 `updatedAt` 自动刷新、中止 requested/confirmed 分离、阶段三源不可用返回 9 个 unknown 节点、SSO 3xx 报认证错误、`hint` 统一展示。
- **M11-M17**：前端轮询间隔接入 `pollSec`（3~30s），Jenkins 写请求接入 `timeoutSec`；新增构建产物接口与 `jenkins_artifacts` 落库展示，终态轮询时 HEAD 读取产物大小；新增 `PATCH /jobs/:id`、`POST /jobs/:id/build` 并已把 UI 切到新主路径，错误体补 `message` 字段；审计启动时及每天首次写审计时清理 90 天前流水；无仓库/分支禁止触发；自定义脚本补充 `INSTALL_DIR` Windows 绝对路径校验。
- **M8 并发与幂等**：SQLite 条件更新抢占同一 Job；`idempotency-key` 落库并建唯一索引，同键重复请求返回原构建；Jenkins 写入后本地 DB 失败时，新建 Job 反向删除、更新 Job 恢复旧 config.xml。
- **L1-L7**：清理 `jobToEditDefaults`/`stringOrNull` 与死 CSS；Job URL 按段编码；弹窗补 `box-sizing`；`lineCount` 按实际物理行计算；缓存脱敏计数、`q` 下推 SQL、`finished_at` 索引均已覆盖。

### 仍需真实环境确认

1. **H5、H1/H2/H3/H8/H10/H11**：假 Jenkins 已覆盖 `201 + Location`、增量日志和脱敏，但真实 Jenkins 的 config.xml 首跑、队列/构建 404、SSO 302、代理剥离 `Location` 仍需专门契约测试。
2. **M12**：产物路径、下载 URL 和 HEAD 大小已接入；若 Jenkins 对 HEAD 返回 302/无 `Content-Length`，大小仍显示“未知”，这是协议限制而非伪造。
3. **M15**：本地单机无登录体系，`actor` 仍明确记为 `local`；清理逻辑已做，但未接真实操作者。
4. **M17**：已补必填变量、Windows 路径、PowerShell 块和禁用命令检查；仍不是完整的 Jenkinsfile 语义校验器。

### 验证结果

- `npm run typecheck`：通过
- `npm run build:server`：通过
- `npx tsx server/scripts/verify-jenkins-builds.mts`：通过（`queueId=7`、`logLines=500`、`redacted=6`、`final=success`、`stopCalls=1`；新增产物与幂等键断言）
- `npx tsc --noEmit -p web/tsconfig.json`：通过；此前完整 `npm run build:web` 也已通过
- 环境提示：C 盘可用空间为 0，本次测试临时目录改用 E 盘；MTask 继续在 C 盘写缓存仍可能 `SQLITE_FULL`。
