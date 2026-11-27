# T06417 PRD 导入支持 HTML Demo 全链路关联

## 结论

已完成并验证：从 PRD 导入时可随导入上传一个 HTML Demo；Demo 稳定落到数据目录并只挂本批主 PRD；本批新建计划与每个派生待办都写入 Demo 引用；PRD 管理视图支持上传/替换/移除/预览，并展示「Demo 已导入 / 未导入」；MCP `mtask_get_task`、`mtask_get_prd`、新增 `mtask_get_prd_demo` 与 AI PRD 上下文均可自动消费 Demo。

**当前状态：代码已完成、服务端/Web 构建通过、隔离环境 API+UI+MCP+迁移验证通过；尚未提交、未回传 result、未标 done。**

## 实现摘要

- **数据面**：`prd_docs` 新增 `demo_filename / demo_path / demo_size / demo_mime / demo_updated_at` 五列；`demo_path` 只存相对 `DATA_DIR` 的路径，数据目录迁移后可解析。新增 `PrdDemoService`，负责文件名归一化、8MB 上限、原子写入、替换清理、删除、详情元信息、任务反查与彻底删除清理。
- **导入链路**：`importPrd` 与 `previewPrdImport` 接收 `demoHtml / demoFilename`；预演只校验并回显，不写库不写文件；实导入把 Demo 挂到本批主 PRD（`prdDocs[0]` 或单文档 `prdMd`），计划描述、派生待办描述都附加统一的「HTML Demo 参考」段；复用同名计划/已有待办时只追加 Demo 引用，不覆盖用户既有描述。
- **PRD 管理 UI**：列表行显示「Demo 已导入 / 未导入 Demo」，已导入可直接预览；详情条显示文件名、大小、更新时间与预览/替换/移除；导入面板增加独立的「添加 HTML Demo」选择器，只接受 `.html/.htm`，单文件 ≤8MB，选择后可移除或重选。
- **预览安全**：弹层使用 `iframe srcDoc + sandbox="allow-scripts allow-forms allow-modals allow-popups"`，不给 `allow-same-origin`；`GET /demo` 响应额外设置 `Content-Security-Policy: sandbox ...`，并在 `script-src` 放行内联脚本，保证单文件 Demo 的交互可运行但无法读取 MTask 登录态或同源 API。「新窗口」改为打开该 GET 地址，不再使用会继承创建者来源的 `blob:` URL。
- **AI/MCP**：`mtask_get_task` 增加 `demos[]`；`mtask_get_prd` 的顶层与 `docs[]` 带 `demo` 元信息；新增 `mtask_get_prd_demo`（按 prdId/taskId/taskNo/planId/reqId 读取，默认返回 HTML 正文，120k 字符上限并标 `truncated`）；`mtask_import_prd` 支持 `demoFilename + demoBase64`；`formatPrdContext` 在有 Demo 时追加统一引用，AIService 无需改动。
- **Skill/帮助**：仓库副本 `skills/mtask/SKILL.md` 与帮助页补充 Demo 的使用规则、MCP 工具说明和导入入口文案。

## 验证结果（实测）

### 构建

`npm run typecheck`、`npm run build:server`、`npm run build:web` 全部通过；Web 最近一次构建 1914 modules，耗时 25.21s。

### API 全链路

隔离数据目录 `C:\pyfix_tmp\mtask-t06417-data`，源码服务 `http://127.0.0.1:39876`：

- 预演不写库/不写文件：返回 `willCreatePlans=2`、`requirements=1`、`demo={filename:t06417-demo.html,size:463,action:attach}`、`readOnly:true`；`prd-docs` 仍为空、`prd-demos` 目录不存在。
- 实际导入：PRD `5e26cc81-468c-41e2-b4fb-dcc3fb2adaf3`，`requirements=1`、`plans=2`、`tasks=1`，计划行 `c67870a0-ce4f-4dbb-ac57-2b9d353a951e`、`6493d59a-a6f1-4744-9b9b-42cecb815390`；Demo 文件 458B，`storagePath=prd-demos/782645a0-d831-4d9f-92d3-4e5eb7640aa1/5e26cc81.../t06417-demo.html`。
- 落库回读：列表 `has_demo=1`，带 `demo_filename/demo_size/demo_mime/demo_updated_at`；两条计划描述与待办描述都含「HTML Demo 参考：」；待办描述 485 字，Demo 块在需求清单前；磁盘文件存在 458B。
- `GET Demo`：200、`text/html; charset=utf-8`、`Content-Length:458`、沙箱 CSP 与 `X-Content-Type-Options:nosniff` 正常；`GET /demo/meta` 正常。
- 替换：上传 `t06417-demo-v2.html` 后旧文件被清理；删除：库字段清空、目录被删；再挂回 `t06417-demo.html` 供 UI 验收。
- 复验「预演只读」：Demo 已存在时再预演 `should-not-write.html`，既有元信息不变、文件未落盘。
- 复用计划：`REUSE-DEMO-PLAN` 原描述「既有计划描述，不应被覆盖」保留，尾部追加 Demo 块；`reusedPlans=1`、Demo `reuse-demo.html`。
- 存量库模拟迁移：复制隔离库并 `DROP COLUMN` 五个 `demo_*` 列后执行 `initSchema`；五列按 `TEXT/INTEGER NOT NULL DEFAULT` 补回，原 3 行数据保留。
- 彻底删除：新建临时 PRD + Demo 后归档、`purge`，返回 `deleted:1`，`prd-demos/<project>/<prd>` 目录消失。

### UI 实测

真实浏览器（947×919）打开隔离项目 `T06417-DEMO-SMOKE`：

- PRD 管理面板显示「Demo 已导入」，演示 Demo 预览；未导入 PRD 显示「未导入 Demo / 加 Demo」，上传后 toast「已关联 HTML Demo：ui-demo.html」，三份 PRD 均变为已导入。
- 预览弹层标题显示实际 Demo 文件名（`t06417-demo.html` / `reuse-demo.html`），不再误用 PRD 文件名。
- 在独立预览窗口验证脚本交互：点击「点击演示」后显示「交互已生效 12:59:27」；同一窗口 `localStorage` 读取抛 `SecurityError`，`window.origin=null`，证明 CSP 沙箱隔离生效。
- 导入面板 Demo 选择器：选择 `ui-demo.html` 后显示「HTML Demo 已选 / Demo：ui-demo.html（1KB）」，移除后恢复「添加 HTML Demo」，重新选择恢复。

### MCP / AI

- `/api/mcp` 初始化成功，`tools/list` 共 52 个工具且包含 `mtask_get_prd_demo`。
- `mtask_get_task` 返回 `demos[]` 与 `t06417-demo.html`；`mtask_get_prd` 返回顶层 `demo`；`mtask_get_prd_demo` 按 `taskId` 返回 `found:true,count:1`，HTML 正文完整、`truncated:false`。
- `mtask_import_prd` 的 `demoFilename/demoBase64` 映射已实现（未用真实 AI 解析实际调用）。
- AI 上下文冒烟：`resolvePrdContext({taskId}) + formatPrdContext` 输出 `demo=t06417-demo.html`、`hasDemoRef=true`、总长度 386，确认 AIService 经既有 `formatPrdContext` 自动获得 Demo 引用。

## 证据

截图位于 `docs/evidence/t06417-prd-demo/`：

- `01-prd-panel-demo-imported.png`：PRD 管理面板「Demo 已导入」与预览入口。
- `02-demo-preview-overlay.png`：Demo 全屏 iframe 预览层，标题 `t06417-demo.html`。
- `03-demo-interactive.png`：CSP 沙箱内 Demo 脚本交互成功（交互已生效）。
- `04-prd-panel-imported-vs-not.png`：双状态（该图拍摄于 no-demo PRD 尚未上传 Demo 时）。
- `05-import-panel-demo-selected.png`：导入面板已选 Demo。
- `06-prd-row-demo-attached.png`：PRD 行直接上传 Demo 后三份均显示已导入。
- `07-prd-detail-demo-bar.png`：详情条文件名、大小、更新时间和预览/替换/移除。

结构化结果：`docs/evidence/t06417-prd-demo/prd-demo-result.json`。

## 风险与未覆盖

- `PrdImportPanel` 的 `demoDraft` 把 HTML 原文放 `sessionStorage`；超大单文件可能超浏览器配额，刷新后可能丢失选择（文件本身未入库前不落盘）。
- `buildPrdTaskDescription` 的 800 字预算用于需求清单排序，Demo 块优先保留；极长需求可能在预算内让位，但 Demo 不会被截掉。
- 任务/计划描述写入 Demo 绝对路径；`DATA_DIR` 整体迁移后文字里的绝对路径会失效，DB 相对路径、URL 与 MCP 反查仍可解析。
- `listPrdDocs` 对每行调用 `getPrdDemoMeta`（DB + stat），PRD 数量很大时存在 N+1 观察项。
- `persistPrdDocsForImport` 在导入事务前置写入 PRD/Demo 文件；后续导入失败理论上可能留下孤儿文件/文档。
- UI 全 AI 解析导入未用真实模型执行（隔离环境仅有假 Ollama 工具、11434 无服务）；Demo 选择、行内上传、预览、状态双态与 API 导入已覆盖。
- 生产安装版 39877 数据库未触碰；存量迁移只在隔离库副本实测。
