# 评审报告：MTask「Jenkins CI/CD 集成」PRD 与 DEMO（T06419）

> 评审对象：`docs/PRD-Jenkins-CICD集成-T06419.md`（v1.1）／`docs/Jenkins_CICD_Demo.html`（评审修订版）
>
> 评审日期：2026-11-28 ｜ 评审人：产品/架构（AI 辅助）
>
> 结论：**已完成修订与复验，可作为产品开发基线；真实 Jenkins 写入、后端契约与持久化仍需在实施阶段验证。**

## 1. 结论摘要

首轮评审发现 7 个阻断项、12 个重要问题和 12 个 DEMO 缺陷。本轮已修正 PRD 的门禁、卡片基线、阶段开关、阶段数据源、部署范围、DTO 与状态模型，并修复 DEMO 的可复现缺陷，补充负向场景与无障碍行为。

| 维度 | 权重 | 首轮 | 本轮 | 依据 |
|---|---:|---:|---:|---|
| 需求完整性 | 20% | 8.0 | 9.0 | 13 章 + 3 附录；17 个接口、5 张表、28 条 AC、完整 DTO |
| 内部一致性 | 20% | 5.5 | 9.2 | 双状态门禁、10→11 卡、9 阶段、三源降级、日志与状态口径已统一 |
| 可实施性 | 20% | 6.0 | 8.8 | 阶段 API、Windows 范围、幂等/对账、安全边界与 14.5 人日计划已明确 |
| 联动闭环 | 15% | 6.0 | 9.0 | 设置页两文件、卡片状态机、菜单、命令面板与路由落位已写明 |
| UI 与动效 | 15% | 5.5 | 8.8 | 390px 列表/步骤条、输入控件、焦点、Esc、动效与脱敏已复验 |
| 验证证据 | 10% | 6.5 | 9.0 | 主线 + 负向 + Token + 同名保护 + 删除 + 多视口 + 控制台检查 |
| **加权** | | **6.3** | **9.0** | 文档/DEMO 范围内可放行；不代表真实 Jenkins 联调已完成 |

**放行边界**：

- 可以据 PRD v1.1 启动真实产品开发。
- DEMO 是离线交互参考，不执行真实 Jenkins 请求，不替代后端实现或真机验收。
- 真实 Jenkins 版本/插件差异、CSRF、Agent 节点、权限、网络与回滚必须在中测环境验证。

## 2. 阻断项处置（B-01~B-07）

| ID | 首轮问题 | 本轮处置 | 复验结果 |
|---|---|---|---|
| B-01 | 保存即放行，探针失败也能创建 | 引入 `configured` 与 `healthy` 双状态；写操作只认 `configured && healthy`；配置字段变化立即使健康态失效 | 未测试保存显示“已保存 · 待检测”，构建按钮禁用；4/4 测试并保存后才显示“已连接” |
| B-02 | 卡片写成 12→13 | PRD 与 DEMO 统一为真实 10→11；移除已迁走的周报卡 | DEMO 实测 11 张卡，Jenkins 为第 11 张 |
| B-03 | 阶段开关 7/9/6 混用且参数名不同 | P0 固定 served 9 阶段、9 个 canonical `SKIP_*`；frontend 6 阶段仅 P1 | 向导 9 个开关；生成脚本含 9 个 `stage()` 与 9 个 `when { expression { !params.SKIP_* } }` |
| B-04 | 标准 `api/json` 被误当作阶段主源 | 改为 `wfapi/describe` → Blue Ocean REST → `::stage` 日志标记；落库 `stageSource` | 源码与 PRD 契约一致；真实插件降级需后端联调 |
| B-05 | Windows Agent 与 frontend/Nginx 冲突 | P0 仅 Windows served 模板；frontend 标 P1，不进入本期生成器 | 向导模板固定 served，无 frontend/Nginx 分支 |
| B-06 | 17 个接口无 DTO | 补齐设置、探针、预览、Job、构建、阶段、产物、日志、审计与错误体 DTO；明确分页、幂等与 409 | PRD 契约完整；接口真实性未在 DEMO 中验证 |
| B-07 | 缺 `idle/unknown` 与错误码持久化 | UI 状态补 `idle/unknown`；构建记录补 `error_code/error_hint`；定义超时失联判定 | 未构建 Job 无伪日志；失败夹具展示 `JENKINS_AUTH` 与修复 hint |

## 3. 重要问题处置（C-01~C-12）

| ID | 处置 |
|---|---|
| C-01 | 同名规则统一为“当前前缀 + 同产品可更新；跨产品或非前缀禁止覆盖”，并写审计 |
| C-02 | 增加 `Idempotency-Key`、Job intent、创建后对账、孤儿标记与每日对账任务 |
| C-03 | 明确 Token 密钥来源/版本/轮换、日志脱敏、分支与目录白名单、URL allowlist 与 TLS 策略 |
| C-04 | 日志统一尾部 500 行；`offset` 为字节偏移；`X-Text-Size` 增量；单次 200KB 上限 |
| C-05 | 断点统一 1024；Token 补“隐藏”；设置页明确改 `settingsTabs.ts` 与 `SettingsPage.tsx` |
| C-06 | 补充 `PanelKey`、`panelSetters`、`panelOpen`、SessionState、卡片顺序、菜单与路由落位表 |
| C-07 | AC 覆盖表区分“DEMO 可复现 / 部分 / 服务端”，不再把 UI 回写提示当作真实 Jenkins 写入 |
| C-08 | 工期重估为 14.5 人日，并补 schema、路由、设置渲染、负向测试与联调工作 |
| C-09 | 多实例字段补到 jobs/builds/audit，唯一键调整为 `(instance_id, job_full_name)` |
| C-10 | 轮询增加 5→10→20→30 秒退避、30 分钟上限、队列 TTL、404/unknown 与恢复可见刷新 |
| C-11 | 脚本校验明确括号、顶层块、9 参数、9 阶段、9 `when`、禁用命令与行级错误 |
| C-12 | 审计增加游标分页、actor/action 过滤、90 天 purge 与敏感字段白名单 |

以上为 PRD 契约层修订；除 DEMO 已覆盖的交互外，均需真实后端实现后验证。

## 4. DEMO 缺陷处置（D-01~D-12）

| ID | 首轮缺陷 | 本轮结果 |
|---|---|---|
| D-01 | 编辑安装目录不生效 | 已修复；创建/编辑写入 `installDir`，`jobDir()` 优先读取 Job 字段。实测重新打开显示 `D:/deploy/REVIEW_UPDATE` |
| D-02 | 未构建 Job 伪造日志 | 已修复；`idle` 只显示空态，`queue` 只显示队列信息 |
| D-03 | 初始 running Job 永久卡住 | 已修复；预置 `j2` 改为已完成 success，运行中 KPI 初始为 0 |
| D-04 | 单选/复选被拉成巨框 | 已修复；radio/checkbox 固定 14px，不被通用输入框宽度覆盖 |
| D-05 | 390px 列表操作列被裁切 | 已修复；表格容器横向滚动，表格最小宽度 760px |
| D-06 | 390px 步骤条第 5 步被裁切 | 已修复；小屏隐藏步骤文字并收紧间距，5 步均在容器内 |
| D-07 | Esc 不关闭、焦点不归还 | 已修复；抽屉/模态支持 Esc、Tab 陷阱与焦点归还 |
| D-08 | 探针/步骤条无障碍语义缺失 | 已修复；探针 `aria-live`、stepper `role=list`、当前步 `aria-current=step` |
| D-09 | 探针永远 4/4 | 已修复；支持不可达、认证、节点、CSRF 四类失败注入，每项带 hint |
| D-10 | 失败/脱敏/不可达未演示 | 已修复；失败夹具含错误码/hint，日志脱敏，探针失败可保存但仍阻断写操作 |
| D-11 | 缺环境过滤与中止 | 已修复；产品/环境/状态/搜索过滤，queue/running 可中止 |
| D-12 | 动效与视觉细节不足 | **部分完成**；补齐 240ms 阶段、120ms 日志、减弱动效、390px 抽屉/toast 与对比度；小字号审计文本保留为 P2 打磨项 |

## 5. 复验证据

### 5.1 配置、探针与 Token

```json
{
  "savedWithoutTest": "Jenkins 已保存 · 待检测",
  "unreachable": "0/4 通过 · 4 项失败",
  "auth": "3/4 通过 · 1 项失败",
  "nodes": "3/4 通过 · 1 项失败",
  "csrf": "3/4 通过 · 1 项失败",
  "healthySave": "Jenkins 已连接",
  "tokenRevealAudit": true,
  "tokenHideClearsInput": true,
  "tokenClearRevokesHealth": true,
  "configEditDisablesBuild": true
}
```

Token 只使用 DEMO 固定假值；未读取或回显任何真实凭据。

### 5.2 向导、Job 与列表

```json
{
  "cards": 11,
  "wizardSteps": 5,
  "stageFlags": 9,
  "generatedStageDefinitions": 9,
  "generatedWhenExpressions": 9,
  "noRepositoryBlocked": true,
  "sameProductUpdate": "Job 已更新",
  "crossProductSameNameBlocked": true,
  "prodConfirmationVisible": true,
  "editedInstallDir": "D:/deploy/REVIEW_UPDATE",
  "deleteBefore": 3,
  "deleteAfter": 2,
  "filters": { "environment": 5, "status": 8 },
  "kpi": { "running": "0", "todaySuccess": "2", "todayFailure": "0", "avg7d": "1m 40s" }
}
```

### 5.3 响应式与运行时

| 视口 | 页面宽度 | 结果 |
|---|---:|---|
| 390×844 | doc/body 均 390 | 5 个步骤完整，最后一步右缘 231px，步骤容器 321px；无页面级横向溢出 |
| 1024 | doc=1024 | 无页面级横向溢出 |
| 768 | doc=768 | 无页面级横向溢出 |
| 1680×1050 | doc=1680 | 列表两行数据完整，操作列可达；表格容器无异常裁切 |

- 内联 JS 提取后 `new Function()` 语法检查通过（63,827 字符）。
- 浏览器 `errors` 与 `console` 均无错误输出。
- 主链与负向链覆盖：配置保存、四类探针、健康门禁、无仓库阻断、9 开关、脚本行级错误、前缀保护、创建/更新、跨产品拒绝、prod 提示、成功/失败/中止、queue 中止、目录编辑、日志脱敏、Esc/焦点、删除、KPI 与多视口。

### 5.4 证据文件

- 首轮问题截图：`01-wizard-step1-radio-stretched.png`、`02-wizard-step2-flags-stretched.png`、`03-390-list-clipped.png`、`04-390-wizard-stepper-clipped.png`
- 修复后截图：`05-390-list-fixed.png`、`06-390-wizard-fixed.png`、`07-390-wizard-final.png`、`08-desktop-final.png`
- 目录：`docs/evidence/T06419-review/`

## 6. 剩余边界与建议

1. **真实 Jenkins 联调（仅观察不建单）**：本任务只交付 PRD 与 DEMO；后端接口、真实 Job 创建/更新、crumb、Agent、阶段降级、日志增量与孤儿对账尚未实现。
2. **P2 视觉打磨（仅观察不建单）**：审计区辅助文字仍偏小，可在真实组件实施时统一到 12px 基线。
3. **实施验收建议**：在隔离 Jenkins 环境准备 LTS + Pipeline 插件组合，至少覆盖“有/无 wfapi”“有/无 Blue Ocean”“仅日志标记”三条阶段数据链路。

## 7. 代码与证据锚点

| 路径 | 事实 |
|---|---|
| `web/src/pages/ReportPage.tsx` 1468~1558 | 当前真实 10 张功能卡，Jenkins 应为第 11 张 |
| `web/src/ui/settingsTabs.ts` | 当前 19 个页签；新增 Jenkins 需改类型、图标与数据组 |
| `web/src/pages/SettingsPage.tsx` 29~30、212~213 | 设置组件 import 与条件渲染需同步接线 |
| `web/src/pages/SonarSettingsTab.tsx` 326、395~399 | 1024 断点与 Token“查看原文/隐藏/清除”基线 |
| `web/src/pages/CommandPalette.tsx` 49 | 命令面板动态消费 `SETTINGS_TABS` |
| `docs/PRD-Jenkins-CICD集成-T06419.md` | v1.1 开发基线 |
| `docs/Jenkins_CICD_Demo.html` | 离线交互参考，不执行真实 Jenkins 请求 |
