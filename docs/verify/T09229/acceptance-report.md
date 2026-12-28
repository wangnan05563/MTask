# T09229 质保运维验收报告（AC-01 ~ AC-33）

- 运行时间：2026-12-28T04:47:38.528Z（runId=20261228044335）
- 复跑命令：`node node_modules/tsx/dist/cli.mjs scripts/verify/T09229-maintenance-acceptance.mts`
- 隔离方式：临时端口 + MTask_DATA_DIR 临时目录（C:\PYFIX_~4\mtask-t09229-i6T3mC）；不触碰生产实例/PID 与生产库
- 结果：总计 63 项，通过 60，失败 3

| AC | 检查项 | 结论 | 证据 |
|---|---|---|---|
| AC-27 | server typecheck 0 错误 | PASS | exit=0  |
| AC-27 | server build 0 错误 | PASS | exit=0  |
| AC-27 | web typecheck/build 0 错误 | PASS | typecheck exit=0; vite exit=0; - Using dynamic import() to code-split the application - Use build.rollupOptions.output.manualChunks to improve chunking: https://rollupjs.org/configuration-options/#output-manualchunks - Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.[39m |
| AC-27 | 三要素校验纯函数单测（别名/围栏/占位/短正文） | PASS | valid=true missing=["workaround","permanentFix"] no=["workaround"] short=["workaround"] placeholder=["workaround"] alias=true fence=false |
| AC-27 | 被禁工具清单/feature 清单单源计数（13 工具 / 6 类 feature） | PASS | tools=13 features=6: plans,prd-import-plan,prd-matrix,estimates,ceremony-ppt,iterations |
| AC-26 | Skill 文档含质保完整流程约定（静态走查） | PASS | SKILL 三要素章节=true; SKILL 13 个被禁 MCP 工具=true; SKILL 结构化三字段与 project_type 断言=true; 工作流质保约定=true; 输出标准质保模板=true; 结果模板资产含三要素与本次回写=true |
| AC-25 | 可构造旧版 schema（projects 无 project_type 列） | PASS | ALTER TABLE DROP COLUMN project_type OK |
| AC-25 | 旧库启动自动补 project_type 列且默认 standard | PASS | col={"name":"project_type","dflt":"'standard'","notnull":1} project_type=standard tasks=["standard"] |
| AC-01 | POST /api/projects 不传 projectType 默认落 standard | PASS | status=201 body={"id":"7bf2b713-1d67-4d38-8950-78e7b9d7e011","name":"标准项目A","description":"","sort_weight":0,"wip_limit":10,"project_type":"standard","created_at":"2026-12-28T04:46:44.726Z","updated_at":"2026-12-28T0 |
| AC-02 | POST /api/projects projectType=maintenance 落 maintenance | PASS | status=201 body={"id":"df16edd8-33d7-4e24-aff2-fa0427e746b5","name":"质保项目A","description":"","sort_weight":0,"wip_limit":10,"project_type":"maintenance","created_at":"2026-12-28T04:46:44.732Z","updated_at":"2026-12-2 |
| AC-01 | GET /api/projects 返回 project_type 字段（standard/maintenance） | PASS | standard=standard maintenance=maintenance |
| AC-04 | 非法 projectType 返回 400 INVALID_PROJECT_TYPE 且不落库 | PASS | status=400 body={"code":"INVALID_PROJECT_TYPE","error":"项目类型仅支持 standard / maintenance"} |
| AC-05 | PATCH 异值 400 PROJECT_TYPE_IMMUTABLE 且原值不变；同值 200 幂等 | PASS | maintDiff=400/PROJECT_TYPE_IMMUTABLE; maintSame=200/maintenance; stdDiff=400/PROJECT_TYPE_IMMUTABLE; stdSame=200; 库值未变 |
| AC-24 | setup：标准计划已创建并关联任务（供迁移拦截测试） | PASS | plan=200/d5c7d42e-4044-4320-adc4-004e4528585c; link=200 |
| AC-09 | 完整三要素结果保存成功且落库原文逐字一致 | PASS | PATCH=200; GET handle_result 长度=175; 原文等值=true |
| AC-10 | 仅填根因分析被拒，列缺项+模板且库中结果不变 | PASS | status=400 code=MAINTENANCE_RESULT_INVALID missing=["workaround","permanentFix"] labels=["临时解决方案","彻底解决方案"] 库不变=true |
| AC-11 | 正文「无」与不足 10 字均被拒（missing 列临时解决方案） | PASS | 无=400/["workaround"]; 短=400/["workaround"] |
| AC-11b | 模板占位句（请补充… / 括号包裹）判缺失并拒绝 | PASS | 括号占位=400/["workaround"]; 请补充句=400/["workaround"] |
| AC-12 | REST 400 响应体含 code/error/missing/missingLabels/template | PASS | status=400 keys=code,error,missing,missingLabels,template |
| AC-13 | 普通任务不含三要素也可正常写入且原文一致 | PASS | status=200 eq=true |
| AC-19 | 10 个直接接口对质保项目均 403 且带具体 feature/code/文案（非 404/500） | PASS | GET /api/plans?projectId=:403/plans/PROJECT_TYPE_FEATURE_BLOCKED; POST /api/plans:403/plans/PROJECT_TYPE_FEATURE_BLOCKED; PATCH /api/plans/:id（不带 projectId）:403/plans/PROJECT_TYPE_FEATURE_BLOCKED; POST /api/estimates/derive:403/estimates/PROJECT_TYPE_FEATURE_BLOCKED; GET /api/projects/:id/iterations:403/iterations/PROJECT_TYPE_FEATURE_BLOCKED; GET /api/projects/:id/burndown:403/iterations/PROJECT_TYPE_FEATURE_BLOCKED; POST /api/plans/prd-generate-stream:403/prd-matrix/PROJECT_TYPE_FEATURE_BLOCKED; POST /api/plans/testcase-generate-stream:403/prd-matrix/PROJECT_TYPE_FEATURE_BLOCKED; POST /api/p |
| AC-20 | 普通项目计划/估算/迭代/PRD 索引接口正常返回 2xx | PASS | plans=200 create=200 patch=200 derive=200 iterations=200 burndown=200 parseFailures=200 sddIndex=200 |
| AC-28 | 白色单例外接口全部放行（test-cases/meta/创建、holidays、estimates/meta、template） | PASS | test-cases=200 meta=200 create=200 holidays=200 estimateMeta=200 template=200 |
| AC-29 | POST holidays=plans、prd-parse-failures/prd-sdd-index=prd-matrix 均 403 | PASS | holidays=403/plans; failures=403/prd-matrix; sdd=403/prd-matrix |
| AC-33 | 混合 projectIds 403 且文案列出质保项目名并移除重试 | PASS | status=403 body={"error":"选择范围包含质保运维项目「质保项目A」，不适用「估算视图与工作量评估」。请移除后重试。","code":"PROJECT_TYPE_FEATURE_BLOCKED","feature":"estimates","projectType":"maintenance"} |
| AC-24 | 计划联动任务移入质保 400 PLAN_TASK_MOVE_BLOCKED 且未迁移；未联动任务可迁移 | PASS | blocked=400/PLAN_TASK_MOVE_BLOCKED; 原项目仍在=true; 未联动迁移=204/maintenance |
| AC-21 | 13 个被禁 MCP 工具逐一返回 isError 且含统一拦截文案（13/13） | PASS | mtask_list_plans:isError; mtask_create_plans:isError; mtask_update_plan:isError; mtask_delete_plan:isError; mtask_import_prd:isError; mtask_list_matrix:isError; mtask_update_matrix:isError; mtask_get_prd:isError; mtask_get_prd_demo:isError; mtask_update_prd:isError; mtask_get_estimates:isError; mtask_update_estimates:isError; mtask_export_estimate_workload:isError |
| AC-21 | 普通项目同类调用正常（成功 11 项；import_prd 仅校验非类型拦截） | PASS | mtask_list_plans:ok; mtask_create_plans:ok; mtask_list_matrix:ok; mtask_update_matrix:ok; mtask_get_prd:ok; mtask_get_prd_demo:ok; mtask_update_prd:ok; mtask_get_estimates:ok; mtask_update_estimates:ok; mtask_update_plan:ok; mtask_delete_plan:ok; mtask_import_prd:own-error |
| AC-23 | mtask_get_task/list_tasks/list_ready_tasks/claim_task 返回 project_type=maintenance + required_result_sections | PASS | get=true; list=true; ready=true; claim=true; reqSections=true/true/true/true |
| AC-22 | MCP 三字段合成规范三节+本次回写并落库 | PASS | isError=false text=已同步处理结果到任务 T00011; result=## 根因分析\n支付回调重放时幂等键未覆盖退款分支导致重复入账，日志可见同一退款单号被处理两次。\n\n## 临时解决方案\n已临时关闭退款回调自动重试并在入口增加人工核对开关，恢复对账秩序并止血。\n\n## 彻底解决方案\n在退款回调入口统一以退款 |
| AC-32 | 三字段短正文拒绝 / project_type 不一致 ASSERT_MISMATCH / 同传以 result 为准 | PASS | short=true/true; mismatch=true/true; prefer=true/true |
| AC-32 | 派生单仅三字段归并母单内容为 finalResult 且不含 undefined | PASS | isError=false merged=true undefined=false |
| AC-31 | 历史缺项单 verified=false+feedback 系统写豁免：回退待办并追加【验证失败】 | PASS | isError=false status=todo hasFeedback=true |
| AC-31 | 历史版本回滚到缺项旧正文走 system 豁免，不被三要素校验拦住 | PASS | new=200; history=1/true; rollback=200; restored=true |
| AC-31 | 派生单归并母单失败降级为警告文本，不推翻子单成功 | PASS | isError=false text=已同步处理结果到任务 T00017；⚠ 母单 T00016 归并失败（模拟母单写入失败），子单结果已保存; childSaved=true |
| AC-31 | 重复任务合并备注 system 写豁免，保留原正文并追加合并记录 | PASS | clean=201 keepHasNote=true dupArchived=true |
| AC-03 | 新建项目弹窗焦点陷阱：初始聚焦首个录入控件，首尾 Tab 循环不逃逸 | PASS | initial=项目名称（必填）; TabFromLast=关闭新建项目：放弃本次录入; ShiftTabFromFirst=创建项目 |
| AC-01 | UI 不勾选「是否质保运维」提交：请求/落库 standard，无质保说明块与切换器质保标识 | PASS | checked=false hasDesc=false POST=201 body.projectType=standard saved=standard toast=true |
| AC-02 | UI 勾选「是否质保运维」：琥珀说明块文案逐字一致，请求/响应 maintenance，toast 含「质保运维项目」 | PASS | descEqual=true descLen=94 hint=默认否（普通项目）；勾选后项目类型标记为质保运维 style=rgb(255, 251, 235)\|rgb(245, 158, 11) body.projectType=maintenance status=201 saved=maintenance toast=true |
| AC-01 | 新建项目空名称提交报错「请填写必填项：项目名称」且不清空工作空间/产品标签 | PASS | keep={"error":"请填写必填项：项目名称","ws":"workspace","product":"ui-keep-product","open":true} |
| AC-03 | 关闭重开「是否质保运维」恢复未勾选；输入法组合 Enter 不误提交；取消后焦点归还触发按钮 | PASS | reopen={"checked":false,"hasDesc":false,"name":""} imeStillOpen=true noPost=true focusBack=true |
| AC-06 | 切换器触发按钮与菜单项显示盾牌图标+「质保运维」徽标及计数徽标，普通项目无徽标；菜单项 aria-label 含「质保运维项目」；三主题对比度≥4.5 | PASS | trigger={"text":"验收质保项目\n质保运维\n0\n0","label":"当前项目/工作区：验收质保项目，待办 0 条，未验证 0 条","shield":true,"badge":true,"badgeTitle":"质保运维项目"} menu={"maintLabel":"验收质保项目（质保运维项目），待办 0 条，未验证 0 条","maintShield":true,"maintBadge":true,"stdLabel":"验收普通项目，待办 0 条，未验证 0 条","stdBadge":false,"stdShield":false} themes=[{"theme":"light","shield":5.02,"badge":6.84},{"theme":"dark","shield":9.96,"badge":7.39},{"theme":"high-contrast","shield":19.56,"badge":19.56}] |
| AC-06 | 切换器触发按钮 aria-label 含「质保运维项目」 | FAIL | triggerAriaLabel=当前项目/工作区：验收质保项目，待办 0 条，未验证 0 条 |
| AC-08 | 质保项目任务页出现常驻提示条（文案与 §6.4 一致），全部项目视图不出现 | PASS | hint={"text":"质保运维项目：AI 处理结果须包含「根因分析 / 临时解决方案 / 彻底解决方案」","title":"","visible":true} |
| AC-08 | 全部项目视图不出现质保提示条 | PASS | hint=false |
| AC-07 | 质保任务行在编号与标题之间显示「质保」徽标（title/aria-label 规范），普通任务不显示；全部项目视图一致 | PASS | list={"row":true,"badge":true,"text":"质保","title":"质保运维任务 — 所属项目为质保运维类型，处理结果须包含根因分析 / 临时解决方案 / 彻底解决方案","label":"质保运维任务","between":true} all={"maintBadge":true,"stdBadge":false,"hasMaintRow":true,"hasStdRow":true,"hint":false} |
| AC-07 | 看板任务卡片与列表一致显示「质保」徽标 | FAIL | board={"found":true,"badge":false,"badgeText":"","cardText":"M-TASK-UI-1"} |
| AC-15 | 处理结果顶部三卡按根因分析/临时解决方案/彻底解决方案呈现，含语义图标与副标签，其余 Markdown 照常渲染 | PASS | root=true work=true perm=true otherMd=true; workText=临时解决方案 临时 · 止血 已临时关闭退款回调自动重试并在入口增加人工核对开关，恢复对账秩序并止血。 |
| AC-16 | 旧数据缺项历史质保结果打开详情：顶部缺项提示条+去补全，页面不报错不阻塞查看 | PASS | legacy={"hasDrawer":true,"bar":true,"barText":"处理结果缺少必填项：临时解决方案、彻底解决方案（共缺 2 项）\n去补全","barTitle":"","completeBtn":"去补全","cards":true,"legacyVisible":true,"saveError":false,"bodyLen":342} |
| AC-14 | 删除缺失章节标题后保存被拦（不发写请求）顶部错误条+缺项清单+唯一插入模板按钮，正文保留 | PASS | bar={"text":"处理结果缺少必填项：临时解决方案（共缺 1 项）\n去补全","title":""} draft={focused:true,cursor:114,len:114,counts:1/1/1,endsWithHeading:true} err={"text":"保存失败：处理结果缺少必填项「临时解决方案」","insertCount":1,"kept":true} writeReqs=0 |
| AC-14 | 仅插入纯标题骨架未填正文保存仍被拦 | PASS | stillBlocked={"err":true,"cards":false} |
| AC-14 | 空行填入正文后保存成功并回写 handle_result | PASS | saved=true |
| AC-14 | 标题已存在仅正文为空：提示「缺失章节标题已存在，请直接补充章节正文后保存」且不重复插入、保存仍被拦 | PASS | emptyBody={"text":"缺失章节标题已存在，请直接补充章节正文后保存","workCount":1,"valueLen":113} blocked={"err":true,"cards":false} |
| AC-14 | PRD §6.4.2：三要素齐全时点击「插入质保模板」提示「三要素已齐全，无需插入模板」（按钮存在可点） | FAIL | editEntered={"ok":true,"label":"编辑 / 回传结果"} full={"editor":true,"insertCount":0,"toast":"质保运维项目：AI 处理结果须包含「根因分析 / 临时解决方案 / 彻底解决方案」","bodyHasToast":false,"insertDisabled":null} toastNow=质保运维项目：AI 处理结果须包含「根因分析 / 临时解决方案 / 彻底解决方案」 \|\| false |
| AC-17 | 质保项目进入 PlanPage：整页空态标题+两个出口按钮，Network 无计划域请求（仅 AC-28 白名单 holidays 元数据放行） | PASS | text=质保运维项目不适用「项目计划」  质保运维项目仅承载生产问题的处理与结论沉淀，不提供甘特图、里程碑、WBS 等项目管理能力。  切换到其他项目 新建普通项目 btns=["切换到其他项目","新建普通项目"] planReqs=[] whitelist=["GET http://127.0.0.1:52004/api/plans/holidays"] |
| AC-30 | 质保项目打开 ReportPage：11 卡中 7 张置灰带「质保不可用」角标与 aria-disabled/title、4 张可用；PrdDocsActionButton 禁用；不请求 /api/plans/ready | PASS | cards=11 disabled=["AI 项目计划导入","原始需求生成 PRD","从 PRD 导入项目计划","从 PRD 生成测试用例","启动会 PPT 生成","阶段总结 PPT 生成","代码评审讲稿生成"] enabled=["Git 增量资产提取","Sonar 质量扫描","JMeter 性能测试","Jenkins 流程编排"] badges=true prdDisabled=true readyReqs=0 fnTab="功能卡片\n11 项" |
| AC-30 | 计数口径与 PRD/DEMO 一致：7 张卡片 / 3 类 feature（按真实 ReportPage 置灰卡片与 feature 映射统计） | PASS | disabledCards=7; featureClasses=["prd-import-plan","prd-matrix","ceremony-ppt"]; 真实页签="功能卡片\n11 项"; 独立 7/3 文案在真实 ReportPage 中未单独渲染=false |
| AC-18 | 点击置灰卡片「从 PRD 导入项目计划」：不触发被禁能力/写请求，toast 使用所点卡片标题「在质保运维项目中不可用」 | PASS | toast=已排除 1 个质保运维项目 \| 「从 PRD 导入项目计划」在质保运维项目中不可用 \| 当前能力：待命 \|\| true blockedDomainReqs=[] allReqsAfterClear=[] |
| AC-33 | 全局项目为质保项目，能力卡片范围为普通项目：单目标卡按实际目标放行（0 置灰），PrdDocs 可用 | PASS | cards=11 disabled=[] note="" prdDisabled=false |
| AC-33 | 全局项目为普通项目，卡片范围为普通+质保混合：聚合卡自动剔除质保项目并提示「已排除 N 个质保运维项目」，单目标卡放行 | PASS | cards=11 disabled=[] multiEnabled=true note="已排除 1 个质保运维项目" prdDisabled=false |
| AC-33 | 卡片范围首项为质保且含普通项目：5 张单目标卡按实际目标置灰，2 张聚合卡保留并提示排除 1 | PASS | disabled=["AI 项目计划导入","原始需求生成 PRD","从 PRD 导入项目计划","从 PRD 生成测试用例","启动会 PPT 生成"] multiEnabled=true note="已排除 1 个质保运维项目" prdDisabled=true |
| AC-25 | 旧库升级后页面无任何质保标识：旧任务可见、切换器/列表/提示条无盾牌徽标，旧项目选项为普通项目 | PASS | legacyUi={"taskVisible":true,"badges":0,"shields":0,"hints":0,"switcherLabel":"当前项目/工作区：全部项目，待办 1 条，未验证 0 条"} option={"label":"旧库存量项目，待办 1 条，未验证 0 条","badge":false,"shield":false} |
| AC-26 | 按 Skill 流程：读取任务（含 project_type/required_result_sections）→ 按模板回传 → 落库成功 | PASS | task=T00020 get=true result=true persisted=true |

## 失败项

- [AC-06] 切换器触发按钮 aria-label 含「质保运维项目」 :: triggerAriaLabel=当前项目/工作区：验收质保项目，待办 0 条，未验证 0 条
- [AC-07] 看板任务卡片与列表一致显示「质保」徽标 :: board={"found":true,"badge":false,"badgeText":"","cardText":"M-TASK-UI-1"}
- [AC-14] PRD §6.4.2：三要素齐全时点击「插入质保模板」提示「三要素已齐全，无需插入模板」（按钮存在可点） :: editEntered={"ok":true,"label":"编辑 / 回传结果"} full={"editor":true,"insertCount":0,"toast":"质保运维项目：AI 处理结果须包含「根因分析 / 临时解决方案 / 彻底解决方案」","bodyHasToast":false,"insertDisabled":null} toastNow=质保运维项目：AI 处理结果须包含「根因分析 / 临时解决方案 / 彻底解决方案」 || false

## 说明

- 旧库升级实例：http://127.0.0.1:51774 项目=aba9164c-e6b6-4f67-b448-74214b86d59f 任务=T00001
- UI Chrome PID=23024，CDP 端口=52129
- AC-30：PRD AC-30 所述计数文案「7 张卡片 / 3 类 feature」未在真实 ReportPage 中单独渲染（仅按卡片与 feature 映射统计一致；DEMO 中展示该计数 chip），记为观察项，不阻塞验收。

## 截图清单

- `docs/verify/T09229/ac02-dialog-maintenance.png`
- `docs/verify/T09229/ac06-switcher-menu.png`
- `docs/verify/T09229/ac06-theme-dark.png`
- `docs/verify/T09229/ac06-theme-high-contrast.png`
- `docs/verify/T09229/ac06-theme-light.png`
- `docs/verify/T09229/ac07-all-projects.png`
- `docs/verify/T09229/ac07-board-view.png`
- `docs/verify/T09229/ac07-list-maint.png`
- `docs/verify/T09229/ac08-scope-hint.png`
- `docs/verify/T09229/ac14-save-error.png`
- `docs/verify/T09229/ac14-saved.png`
- `docs/verify/T09229/ac15-result-cards.png`
- `docs/verify/T09229/ac16-legacy-missing.png`
- `docs/verify/T09229/ac17-plan-empty.png`
- `docs/verify/T09229/ac18-disabled-click-toast.png`
- `docs/verify/T09229/ac25-legacy-ui.png`
- `docs/verify/T09229/ac30-report-maintenance.png`
- `docs/verify/T09229/ac33-card-mixed-first-maint.png`
- `docs/verify/T09229/ac33-global-maint-card-std.png`
- `docs/verify/T09229/ac33-global-std-card-mixed.png`
