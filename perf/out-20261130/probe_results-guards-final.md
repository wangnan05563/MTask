# MTask 安全单发探针最终结果

- 探针数：289
- 匹配配置期望：{sum(r["ok"] for r in final)}
- 未匹配：{sum(not r["ok"] for r in final)}
- 运行时：Electron 嵌入式 Node v20.18.3 / ABI 130
- 说明：匹配期望不等于健康通过；已知 500 缺陷单独列出。

| 端点 | 方法 | 响应码 | 耗时(ms) | 期望码 | 结果 | 说明 |
|---|---|---|---:|---|---|---|
| estimates_patch_probe | PATCH | 200 | 295.1 | 2xx/3xx | 匹配 |  |
| create_project | POST | 201 | 4.8 | 2xx/3xx | 匹配 | 运行期生成唯一项目名（避免唯一约束冲突伪缺陷） |
| task_category_delete | DELETE | 204 | 5.8 | 2xx/3xx | 匹配 |  |
| prompt_category_delete | DELETE | 204 | 3.7 | 2xx/3xx | 匹配 |  |
| prompt_delete | DELETE | 204 | 3.2 | 2xx/3xx | 匹配 |  |
| req_category_delete | DELETE | 204 | 2.6 | 2xx/3xx | 匹配 |  |
| req_entry_delete | DELETE | 204 | 2.6 | 2xx/3xx | 匹配 |  |
| aitool_delete | DELETE | 204 | 2.3 | 2xx/3xx | 匹配 |  |
| project_delete | DELETE | 204 | 6.1 | 2xx/3xx | 匹配 |  |
| plan_del_archive | POST | 200 | 5.5 | 2xx/3xx | 匹配 |  |
| plan_delete | DELETE | 200 | 3.3 | 2xx/3xx | 匹配 |  |
| plan_archive | POST | 200 | 3.3 | 2xx/3xx | 匹配 |  |
| plan_restore | POST | 200 | 4.2 | 2xx/3xx | 匹配 |  |
| plan_create_todo | POST | 200 | 7.6 | 2xx/3xx | 匹配 |  |
| holiday_add | POST | 200 | 9.3 | 2xx/3xx | 匹配 |  |
| holiday_delete | DELETE | 200 | 8.3 | 2xx/3xx | 匹配 |  |
| queue_job_delete_050 | DELETE | 204 | 4.8 | 2xx/3xx | 匹配 |  |
| console_job_delete | DELETE | 204 | 8.4 | 2xx/3xx | 匹配 |  |
| archive_delete | DELETE | 200 | 6.8 | 2xx/3xx | 匹配 |  |
| image_delete | DELETE | 204 | 2.9 | 2xx/3xx | 匹配 |  |
| task_reuse | POST | 201 | 7.6 | 2xx/3xx | 匹配 |  |
| csv_import_preview | POST | 200 | 5.0 | 2xx/3xx | 匹配 |  |
| csv_import_confirm | POST | 201 | 9.5 | 2xx/3xx | 匹配 |  |
| plans_reorder | POST | 200 | 19.4 | 2xx/3xx | 匹配 | 前置拉取活跃计划 41 条，补建 0 条 |
| plans_from_req | POST | 200 | 9.4 | 2xx/3xx | 匹配 |  |
| db_insert_row | POST | 200 | 4.8 | 2xx/3xx | 匹配 | 运行期生成唯一主键（避免 PK 冲突伪缺陷） |
| db_patch_row | PATCH | 200 | 4.9 | 2xx/3xx | 匹配 |  |
| db_delete_row | DELETE | 200 | 2.9 | 2xx/3xx | 匹配 |  |
| db_batch_delete | POST | 200 | 3.0 | 2xx/3xx | 匹配 |  |
| console_jobs_clear | DELETE | 204 | 3.7 | 2xx/3xx | 匹配 |  |
| settings_import | POST | 200 | 7.5 | 2xx/3xx | 匹配 | 前置导出(876626 字节) 再以 keep 模式回导（幂等） |
| memory_review_log | POST | 201 | 4.9 | 2xx/3xx | 匹配 | 写入一条评审日志；不校验 memory 存在，仅验证写路径 |
| product_tag_rename_noop | POST | 200 | 3.3 | 2xx/3xx | 匹配 | 同 key no-op 分支，不验证真实重命名 |
| product_tag_delete_missing | DELETE | 200 | 6.3 | 2xx/3xx | 匹配 | 不存在且无引用 key 的 deleted:0 分支 |
| weekly_report_json | GET | 200 | 10.0 | 2xx/3xx | 匹配 | 本地空数据 JSON 聚合；会写一条导出审计 |
| exec_redispatch_completed | POST | 200 | 4.2 | 2xx/3xx | 匹配 | completed 会话拒绝分支；HTTP 200 但业务 status_not_redispatchable |
| perf_scenario_validate_missing | POST | 200 | 5.7 | 2xx/3xx | 匹配 | 缺 map 的校验失败分支；HTTP 200 但业务 not_found |
| queue_empty_delete | DELETE | 204 | 3.1 | 2xx/3xx | 匹配 | 删除 done 空队列；一次性消耗夹具，复跑前需重建种子 |
| memory_create | POST | 201 | 4.9 | 2xx/3xx | 匹配 | 真实创建路径；沙箱内保留生成行，复跑前重建种子 |
| memory_patch | PATCH | 200 | 3.9 | 2xx/3xx | 匹配 | 真实更新固定 memory 夹具 |
| memory_delete | DELETE | 200 | 3.6 | 2xx/3xx | 匹配 | 真实删除固定 memory 夹具；一次性消耗 |
| memory_project_toggle | PATCH | 200 | 3.8 | 2xx/3xx | 匹配 | 切换隔离项目的自动抽取开关 |
| memory_tag_reattach | POST | 200 | 3.2 | 2xx/3xx | 匹配 | 把孤儿产品标签挂回隔离项目；一次性消耗孤儿状态 |
| perf_run_result | GET | 200 | 4.5 | 2xx/3xx | 匹配 | 已完成 perf run 的结果聚合读取 |
| perf_run_config | GET | 200 | 3.2 | 2xx/3xx | 匹配 | 已完成 perf run 的脱敏配置快照读取 |
| perf_run_report | GET | 200 | 5.5 | 2xx/3xx | 匹配 | 导出沙箱 perf run 的 JSON 报告并回填 report_path |
| perf_run_stop_finished | POST | 200 | 2.7 | 2xx/3xx | 匹配 | 已完成 run 的停止分支；不验证真实运行中进程回收 |
| field_archive | POST | 200 | 4.1 | 2xx/3xx | 匹配 |  |
| field_restore | POST | 200 | 2.2 | 2xx/3xx | 匹配 |  |
| testcase_create | POST | 200 | 4.2 | 2xx/3xx | 匹配 |  |
| testcase_delete | POST | 200 | 3.0 | 2xx/3xx | 匹配 |  |
| testcase_batch_delete | DELETE | 200 | 3.5 | 2xx/3xx | 匹配 |  |
| saved_view_copy | POST | 201 | 4.3 | 2xx/3xx | 匹配 |  |
| recurring_run_now | POST | 200 | 26.7 | 2xx/3xx | 匹配 |  |
| recurring_delete | DELETE | 204 | 2.3 | 2xx/3xx | 匹配 |  |
| token_delete | DELETE | 204 | 2.2 | 2xx/3xx | 匹配 |  |
| saved_view_delete | DELETE | 200 | 2.7 | 2xx/3xx | 匹配 |  |
| template_delete | DELETE | 200 | 2.8 | 2xx/3xx | 匹配 |  |
| template_instance_undo | POST | 200 | 5.2 | 2xx/3xx | 匹配 |  |
| template_instantiate | POST | 201 | 5.0 | 2xx/3xx | 匹配 |  |
| inbox_audit | GET | 200 | 2.9 | 2xx/3xx | 匹配 |  |
| inbox_claim | POST | 200 | 3.6 | 2xx/3xx | 匹配 |  |
| inbox_unclaim | POST | 200 | 2.6 | 2xx/3xx | 匹配 |  |
| inbox_force_unclaim | POST | 200 | 3.3 | 2xx/3xx | 匹配 |  |
| inbox_ignore | POST | 200 | 2.4 | 2xx/3xx | 匹配 |  |
| inbox_reopen | POST | 200 | 24.9 | 2xx/3xx | 匹配 |  |
| inbox_convert | POST | 200 | 5.7 | 2xx/3xx | 匹配 |  |
| approval_decide | POST | 200 | 5.5 | 2xx/3xx | 匹配 |  |
| run_risk_gate | POST | 200 | 4.8 | 2xx/3xx | 匹配 |  |
| task_result_rollback | POST | 200 | 16.4 | 2xx/3xx | 匹配 |  |
| prd_parse_failure_delete | DELETE | 200 | 25.2 | 2xx/3xx | 匹配 |  |
| estimate_detached_cleanup | POST | 200 | 2.9 | 2xx/3xx | 匹配 |  |
| git_manual_link | POST | 200 | 66.8 | 2xx/3xx | 匹配 |  |
| git_unlink | DELETE | 200 | 2.9 | 2xx/3xx | 匹配 |  |
| git_extract_plan | POST | 200 | 164.1 | 2xx/3xx | 匹配 |  |
| backups_now | POST | 200 | 30.7 | 2xx/3xx | 匹配 |  |
| project_field_create | POST | 200 | 2.6 | 2xx/3xx | 匹配 |  |
| task_image_upload | POST | 201 | 22.0 | 2xx/3xx | 匹配 |  |
| tasks_import_json_confirm | POST | 201 | 3.5 | 2xx/3xx | 匹配 |  |
| token_create | POST | 201 | 2.4 | 2xx/3xx | 匹配 |  |
| aitool_archive | POST | 200 | 2.0 | 2xx/3xx | 匹配 |  |
| aitool_restore | POST | 200 | 1.6 | 2xx/3xx | 匹配 |  |
| recurring_create | POST | 201 | 2.1 | 2xx/3xx | 匹配 |  |
| events_purge | POST | 200 | 2.4 | 2xx/3xx | 匹配 |  |
| runtime_running_tasks_cleanup | POST | 200 | 11.9 | 2xx/3xx | 匹配 |  |
| task_blocked_by_add | POST | 200 | 3.0 | 2xx/3xx | 匹配 |  |
| task_blocked_by_remove | DELETE | 200 | 2.2 | 2xx/3xx | 匹配 |  |
| queue_job_retry | POST | 204 | 2.2 | 2xx/3xx | 匹配 |  |
| queue_job_delete_049 | DELETE | 204 | 3.0 | 2xx/3xx | 匹配 |  |
| ai_clean_tasks | POST | 201 | 25.2 | 2xx/3xx | 匹配 |  |
| ai_generalize_manual | POST | 201 | 2.7 | 2xx/3xx | 匹配 |  |
| run_risk_policy_put | PUT | 200 | 20.2 | 2xx/3xx | 匹配 |  |
| guard_test_map_get_missing | GET | 404 | 12.8 | 404 | 匹配 | 地图不存在 |
| guard_test_map_nodes_missing | GET | 404 | 12.6 | 404 | 匹配 | 地图不存在，不读节点 |
| guard_test_map_tombstones_missing | GET | 404 | 14.0 | 404 | 匹配 | 地图不存在 |
| guard_test_map_export_missing | GET | 404 | 12.9 | 404 | 匹配 | 地图不存在，不导出 |
| guard_test_map_analyze_job_missing | GET | 404 | 12.9 | 404 | 匹配 | 分析 job 不存在 |
| guard_test_map_analyze_stream_missing | GET | 404 | 1.9 | 404 | 匹配 | SSE 头前拒绝 |
| guard_test_map_analyze_invalid | POST | 400 | 24.1 | 400 | 匹配 | 缺 projectId，不创建 job |
| guard_test_map_reanalyze_missing | POST | 404 | 13.3 | 404 | 匹配 | 地图存在性先于分析 |
| guard_test_map_publish_missing | POST | 404 | 26.2 | 404 | 匹配 | 地图存在性先于发布 |
| guard_test_map_nodes_post_missing | POST | 404 | 13.8 | 404 | 匹配 | 地图存在性先于节点写入 |
| guard_test_map_node_patch_missing | PATCH | 404 | 2.2 | 404 | 匹配 | 地图存在性先于节点更新 |
| guard_test_map_incremental_missing | POST | 404 | 24.4 | 404 | 匹配 | 地图存在性先于 git 操作 |
| guard_test_draft_create_invalid | POST | 400 | 1.9 | 400 | 匹配 | 缺 mapId，不创建草稿 |
| guard_test_draft_get_missing | GET | 404 | 4.7 | 404 | 匹配 | 草稿不存在 |
| guard_test_draft_preflight_missing | GET | 404 | 2.3 | 404 | 匹配 | 草稿不存在，不预检 |
| guard_test_draft_export_missing | GET | 404 | 12.0 | 404 | 匹配 | 草稿不存在，不导出 |
| guard_test_draft_patch_missing | PATCH | 404 | 13.5 | 404 | 匹配 | 草稿存在性先于更新 |
| guard_test_draft_items_missing | POST | 404 | 13.3 | 404 | 匹配 | 草稿存在性先于批量写入 |
| guard_test_draft_confirm_missing | POST | 404 | 12.9 | 404 | 匹配 | 草稿存在性先于生成任务 |
| guard_test_evidence_missing | GET | 404 | 13.7 | 404 | 匹配 | 无证据记录，不读文件 |
| guard_test_run_finish_missing | POST | 404 | 14.1 | 404 | 匹配 | run 存在性先于状态校验 |
| guard_test_run_abort_missing | POST | 404 | 2.3 | 404 | 匹配 | run 存在性先于状态校验 |
| guard_test_run_redispatch_missing | POST | 404 | 2.5 | 404 | 匹配 | run 存在性先于重派发 |
| guard_test_run_mark_passed_missing | POST | 404 | 2.9 | 404 | 匹配 | run 存在性先于状态更新 |
| guard_test_run_issues_missing | POST | 404 | 27.7 | 404 | 匹配 | run 存在性先于问题写入 |
| guard_test_issue_patch_missing | PATCH | 404 | 12.5 | 404 | 匹配 | issue 不存在 |
| guard_test_issue_regression_missing | GET | 500 | 12.2 | 500 | 匹配 | 已知缺陷：TestRegressionError 未映射为 404 |
| guard_test_run_timeline_missing | GET | 404 | 2.3 | 404 | 匹配 | run 不存在 |
| guard_test_agent_timeline_missing | GET | 404 | 2.4 | 404 | 匹配 | run 不存在 |
| guard_test_run_reports_missing | GET | 404 | 17.3 | 404 | 匹配 | run 不存在，不生成报表 |
| guard_test_run_report_export_missing | GET | 404 | 2.4 | 404 | 匹配 | run 不存在，不下载文件 |
| guard_test_report_get_missing | GET | 404 | 22.3 | 404 | 匹配 | report 不存在 |
| guard_test_report_content_missing | GET | 404 | 13.8 | 404 | 匹配 | report 不存在，不读文件 |
| guard_test_report_download_missing | GET | 404 | 12.7 | 404 | 匹配 | report 不存在，不下载文件 |
| guard_test_run_report_post_missing | POST | 404 | 13.5 | 404 | 匹配 | run 不存在 |
| guard_test_report_retry_missing | POST | 404 | 13.5 | 404 | 匹配 | report 不存在 |
| guard_test_task_monitor_missing | GET | 404 | 12.7 | 404 | 匹配 | task 不存在 |
| guard_test_archive_preview_missing | GET | 404 | 2.2 | 404 | 匹配 | batch 不存在 |
| guard_test_archive_delete_missing | DELETE | 404 | 23.2 | 404 | 匹配 | batch 不存在，purge 不执行 |
| guard_test_agent_context_missing | GET | 404 | 2.1 | 404 | 匹配 | task 不存在 |
| guard_test_agent_claim_missing | POST | 404 | 23.8 | 404 | 匹配 | task 不存在，不创建 run |
| guard_test_agent_steps_missing | POST | 404 | 4.2 | 404 | 匹配 | run 存在性先于字段和路径校验 |
| guard_test_agent_evidence_missing | POST | 404 | 2.1 | 404 | 匹配 | run 存在性先于文件校验 |
| guard_test_agent_finish_missing | POST | 404 | 15.6 | 404 | 匹配 | run 存在性先于状态更新 |
| guard_test_agent_report_missing | POST | 404 | 2.0 | 404 | 匹配 | run 存在性先于报表写入 |
| guard_test_perf_map_create_invalid | POST | 404 | 1.9 | 404 | 匹配 | 项目/地图不存在 |
| guard_test_perf_map_validate_missing | GET | 404 | 1.8 | 404 | 匹配 | 地图不存在 |
| guard_test_perf_map_publish_missing | POST | 404 | 2.4 | 404 | 匹配 | 地图存在性先于发布 |
| guard_test_perf_scenario_create_invalid | POST | 422 | 2.0 | 422 | 匹配 | 配置校验拒绝 |
| guard_test_perf_scenario_publish_missing | POST | 404 | 21.0 | 404 | 匹配 | 场景不存在 |
| guard_test_perf_scenario_create_task_missing | POST | 404 | 2.1 | 404 | 匹配 | 场景不存在 |
| guard_test_perf_baseline_delete_missing | DELETE | 404 | 2.3 | 404 | 匹配 | 基线不存在 |
| guard_plan_lecture_job_missing | GET | 404 | 1.5 | 404 | 匹配 | job 不存在 |
| guard_plan_ai_evaluate_invalid | POST | 400 | 2.1 | 400 | 匹配 | 必填参数先于 AI |
| guard_plan_complexity_backfill_invalid | POST | 400 | 2.0 | 400 | 匹配 | 必填参数先于 AI |
| guard_plan_kickoff_outline_invalid | POST | 400 | 1.7 | 400 | 匹配 | 必填参数先于 AI |
| guard_plan_summary_outline_invalid | POST | 400 | 1.5 | 400 | 匹配 | 必填参数先于 AI |
| guard_plan_kickoff_stream_invalid | POST | 400 | 25.8 | 400 | 匹配 | SSE 头前拒绝 |
| guard_plan_lecture_stream_invalid | POST | 400 | 13.2 | 400 | 匹配 | SSE 头前拒绝 |
| guard_plan_import_invalid | POST | 400 | 12.6 | 400 | 匹配 | 缺 projectId，不解析文件 |
| guard_plan_ai_parse_invalid | POST | 400 | 12.5 | 400 | 匹配 | 缺 projectId，不解析文件 |
| guard_plan_ai_parse_doc_invalid | POST | 400 | 12.9 | 400 | 匹配 | 缺 projectId，不解析文件 |
| guard_plan_ai_parse_prd_invalid | POST | 400 | 11.5 | 400 | 匹配 | 缺 projectId，不解析文件 |
| guard_plan_holiday_import_invalid | POST | 400 | 1.9 | 400 | 匹配 | 缺 year，不联网 |
| guard_plan_prd_stream_invalid | POST | 400 | 1.6 | 400 | 匹配 | 缺 projectId，SSE 前拒绝 |
| guard_plan_testcase_stream_invalid | POST | 400 | 1.9 | 400 | 匹配 | 缺 projectId，SSE 前拒绝 |
| guard_memory_pending_confirm_missing | POST | 404 | 2.2 | 404 | 匹配 | pending 行不存在 |
| guard_memory_pending_reject_missing | POST | 404 | 3.2 | 404 | 匹配 | pending 行不存在 |
| guard_perf_jmx_selftest_invalid | POST | 400 | 2.7 | 400 | 匹配 | 缺 projectId，不启动 JMeter |
| guard_perf_run_invalid | POST | 400 | 2.6 | 400 | 匹配 | 缺 projectId，不启动 JMeter |
| guard_perf_writeback_missing | POST | 404 | 3.2 | 404 | 匹配 | run 不存在 |
| guard_perf_stream_invalid | GET | 400 | 2.6 | 400 | 匹配 | 缺 runId，SSE 前拒绝 |
| guard_sonar_scan_env | GET | 200 | 1159.6 | 200 | 匹配 | 本地 scanner/Java 探测 |
| guard_sonar_scan_job_missing | GET | 404 | 2.2 | 404 | 匹配 | job 不存在 |
| guard_sonar_scan_invalid | POST | 400 | 3.1 | 400 | 匹配 | 缺 taskIds，SSE 前拒绝 |
| guard_sonar_scan_stop_missing | POST | 200 | 1.9 | 200 | 匹配 | aborted:false 的 no-op 分支 |
| guard_sonar_settings_view | GET | 200 | 9.2 | 200 | 匹配 | 只读掩码视图 |
| guard_sonar_reveal_invalid | POST | 400 | 2.9 | 400 | 匹配 | 不返回 Token；沙箱内写失败审计 |
| guard_jenkins_reveal_invalid | POST | 400 | 3.6 | 400 | 匹配 | 不返回 Token；沙箱内写失败审计 |
| guard_dispatch_task_missing | POST | 200 | 3.0 | 200 | 匹配 | 结构化 TASK_NOT_FOUND，不派发 |
| guard_webhook_create_invalid | POST | 400 | 2.8 | 400 | 匹配 | 缺项目/Webhook 参数 |
| guard_webhook_patch_missing | PATCH | 400 | 2.5 | 400 | 匹配 | Webhook 不存在 |
| guard_webhook_test_missing | POST | 400 | 2.9 | 400 | 匹配 | Webhook 不存在，不投递 |
| guard_webhook_delete_missing | DELETE | 200 | 17.7 | 200 | 匹配 | removed:false，影响 0 行 |
| guard_webhook_deliveries_missing | GET | 400 | 2.1 | 400 | 匹配 | Webhook 不存在 |
| guard_ai_organize_invalid | POST | 400 | 2.1 | 400 | 匹配 | 必填参数先于 AI |
| guard_ai_simplify_invalid | POST | 400 | 1.8 | 400 | 匹配 | 必填参数先于 AI |
| guard_ai_beautify_invalid | POST | 400 | 24.5 | 400 | 匹配 | 必填参数先于 AI |
| guard_ai_polish_invalid | POST | 400 | 1.8 | 400 | 匹配 | 必填参数先于 AI |
| guard_ai_optimize_invalid | POST | 400 | 2.1 | 400 | 匹配 | 必填参数先于 AI |
| guard_ai_chat_invalid | POST | 400 | 15.5 | 400 | 匹配 | 必填参数先于 AI |
| guard_aitool_test_invalid | POST | 400 | 1.9 | 400 | 匹配 | 缺 type/endpoint |
| guard_aitool_models_invalid | POST | 400 | 2.1 | 400 | 匹配 | 缺 type/endpoint |
| guard_aitool_test_missing | POST | 400 | 13.2 | 400 | 匹配 | 工具不存在，先于网络 |
| guard_aitool_probe_missing | POST | 400 | 12.1 | 400 | 匹配 | 工具不存在，先于网络 |
| guard_aitool_models_missing | POST | 400 | 12.3 | 400 | 匹配 | 工具不存在，先于网络 |
| guard_console_job_create_invalid | POST | 400 | 1.9 | 400 | 匹配 | 不创建真实 job |
| guard_console_job_restart_missing | POST | 404 | 1.8 | 404 | 匹配 | job 不存在 |
| guard_console_job_stop_missing | POST | 404 | 15.9 | 404 | 匹配 | job 不存在 |
| guard_push_subscribe_invalid | POST | 400 | 12.3 | 400 | 匹配 | 缺 endpoint |
| guard_push_unsubscribe_noop | POST | 200 | 27.2 | 200 | 匹配 | 无 endpoint，显式 no-op |
| guard_queue_adopt_missing | POST | 400 | 12.8 | 400 | 匹配 | job/queue 不存在 |
| guard_queue_unadopt_missing | POST | 400 | 26.9 | 400 | 匹配 | job/queue 不存在 |
| guard_queue_send_missing | POST | 400 | 1.9 | 400 | 匹配 | queue 不存在 |
| guard_queue_submit_missing | POST | 400 | 21.2 | 400 | 匹配 | queue 不存在 |
| guard_report_ai_download_invalid | POST | 400 | 11.7 | 400 | 匹配 | Token 格式先于文件读取 |
| guard_report_ai_preview_invalid | GET | 400 | 1.5 | 400 | 匹配 | Token 格式先于文件读取 |
| guard_report_ai_generate_invalid | POST | 400 | 22.7 | 400 | 匹配 | 必填参数先于 AI |
| guard_report_ai_generate_stream_invalid | POST | 400 | 1.9 | 400 | 匹配 | SSE 头前拒绝 |
| guard_report_template_create_invalid | POST | 400 | 1.7 | 400 | 匹配 | 不写文件 |
| guard_report_template_delete_missing | DELETE | 400 | 2.5 | 400 | 匹配 | 不删文件 |
| guard_task_ai_summary_invalid | POST | 400 | 3.4 | 400 | 匹配 | 类型/存在性拒绝 |
| guard_task_ruling_invalid | POST | 400 | 3.0 | 400 | 匹配 | 必填/存在性拒绝 |
| guard_task_ruling_mark_invalid | POST | 400 | 25.7 | 400 | 匹配 | 必填/存在性拒绝 |
| guard_task_retry_missing | POST | 400 | 3.1 | 400 | 匹配 | 任务不存在；TaskService 抛错，路由统一映射 400 |
| guard_task_classify_invalid | POST | 400 | 12.1 | 400 | 匹配 | 不调用 AI |
| guard_task_classify_batch_invalid | POST | 400 | 1.8 | 400 | 匹配 | 不调用 AI |
| guard_task_import_json_preview_invalid | POST | 400 | 1.9 | 400 | 匹配 | 缺 projectId，不解析文件 |
| guard_update_test_invalid | POST | 400 | 15.3 | 400 | 匹配 | 参数校验先于网络 |
| guard_workspace_ask_invalid | POST | 400 | 11.5 | 400 | 匹配 | 参数校验先于网络 |
| guard_workspace_citation_invalid | POST | 400 | 11.8 | 400 | 匹配 | 参数校验先于网络 |
| guard_workspace_feedback_invalid | POST | 400 | 1.8 | 400 | 匹配 | 参数校验先于网络 |
| guard_backup_restore_missing_name | POST | 400 | 18.4 | 400 | 匹配 | routes/index.ts:819-822 before services/BackupService.ts:137-149 |
| guard_backup_delete_bad_confirm | DELETE | 403 | 25.1 | 403 | 匹配 | routes/index.ts:828-835 before services/BackupService.ts:105-115 |
| guard_dispatch_config_allow_autod | PUT | 400 | 28.1 | 400 | 匹配 | routes/dispatch.ts:94-99; services/DispatchPolicy.ts:275-276 before 321-338 |
| guard_git_extract_bad_mode | POST | 400 | 3.0 | 400,429 | 匹配 | routes/gitExtract.ts:107-123 before SSE; gate util/export-gate.ts:215-299 |
| guard_git_extract_download_bad_token | GET | 400 | 19.6 | 400 | 匹配 | routes/gitExtract.ts:161-165 before readAndDeleteReport |
| guard_git_extract_stop_missing | POST | 200 | 2.4 | 200 | 匹配 | routes/gitExtract.ts:31,152-157; module-local controllers only |
| guard_git_ai_link_suggest_missing | POST | 400 | 18.4 | 400 | 匹配 | routes/gitLinks.ts:260-267 before suggestGitLinks |
| guard_jenkins_product_repos_missing | GET | 404 | 1.6 | 404 | 匹配 | routes/jenkins.ts:73-86 before workspace/git at 52-55 |
| guard_jenkins_job_create_invalid | POST | 400 | 22.8 | 400 | 匹配 | routes/jenkins.ts:169-173; services/jenkins/jobs.ts:207-231 before 232,272-293 |
| guard_jenkins_job_put_missing | PUT | 404 | 2.6 | 404 | 匹配 | routes/jenkins.ts:198-208 before update/audit at 223 |
| guard_jenkins_job_patch_missing | PATCH | 404 | 2.5 | 404 | 匹配 | routes/jenkins.ts:198-208,230-232 before update/audit |
| guard_jenkins_job_delete_missing | DELETE | 400 | 2.8 | 400 | 匹配 | routes/jenkins.ts:235-238; services/jenkins/jobs.ts:349-358 before 362-369 |
| guard_jenkins_job_build_missing | POST | 400 | 2.4 | 400 | 匹配 | routes/jenkins.ts:262-270; services/jenkins/builds.ts:269-285 first |
| guard_jenkins_job_builds_missing | POST | 400 | 2.0 | 400 | 匹配 | routes/jenkins.ts:262-268; services/jenkins/builds.ts:269-285 first |
| guard_jenkins_build_poll_missing | POST | 400 | 13.4 | 400 | 匹配 | routes/jenkins.ts:289-291; services/jenkins/builds.ts:367-373 before Jenkins |
| guard_jenkins_build_abort_missing | POST | 400 | 24.8 | 400 | 匹配 | routes/jenkins.ts:302-304; services/jenkins/builds.ts:503-512 before stop/audit |
| guard_mcp_post_bad_json | POST | 500 | 4.8 | 500 | 匹配 | index.ts:46 parser; 236-245 maps parser 400 to 500 before routing |
| guard_mcp_get_no_session | GET | 400 | 17.4 | 400 | 匹配 | mcp/http.ts:23-48,57-58 before transport/SSE |
| guard_mcp_delete_no_session | DELETE | 400 | 25.2 | 400 | 匹配 | mcp/http.ts:23-48,59; no session closed; 63-67 not called |
| guard_merge_preview_invalid | POST | 400 | 3.4 | 400 | 匹配 | routes/merge.ts:15-20; services/MergeService.ts:242-245,85-88 before DB/AI |
| guard_merge_confirm_invalid | POST | 400 | 2.7 | 400 | 匹配 | routes/merge.ts:23-28; services/MergeService.ts:337-350 before 370+ |
| guard_jenkins_settings_invalid_url | PUT | 400 | 3.1 | 400 | 匹配 | routes/jenkinsSettings.ts:42-47; services/jenkinsSettings.ts:339-347 before 436-437 |
| guard_jenkins_settings_test_invalid_url | POST | 400 | 2.7 | 400 | 匹配 | routes/jenkinsSettings.ts:50-55; services/jenkinsSettings.ts:664-726 before fetches 686-691 |
| guard_perf_settings_invalid_mode | PUT | 400 | 2.7 | 400 | 匹配 | routes/perfSettings.ts:33-41; services/PerfSettingsService.ts:161-180 before 215-222 |
| guard_sonar_settings_invalid_url | PUT | 400 | 2.9 | 400 | 匹配 | routes/sonarSettings.ts:42-47; services/sonarSettings.ts:657-666 before setSetting |
| guard_sonar_projects_invalid_url | POST | 400 | 2.4 | 400 | 匹配 | routes/sonarSettings.ts:72-77; services/sonarSettings.ts:824-840 before fetch |
| guard_sonar_test_invalid_url | POST | 400 | 18.8 | 400 | 匹配 | routes/sonarSettings.ts:63-68; services/sonarSettings.ts:932-945 before network/scanner |
| guard_supervisor_config_empty | POST | 400 | 2.7 | 400 | 匹配 | routes/supervisor.ts:83-137 writers all no-op; 144-153 rejects |
| guard_classify_suggest_missing | POST | 400 | 14.0 | 400 | 匹配 | routes/taskSuggest.ts:16-19 before AI at 31 and recordShown at 40 |
| guard_classify_feedback_missing | POST | 400 | 2.5 | 400 | 匹配 | routes/taskSuggest.ts:55-58 before markStatus |
| guard_test_regression_issue_missing | POST | 500 | 5.1 | 500 | 匹配 | routes/test.ts:898-902; services/TestRegressionService.ts:64-67 before writes; error unmapped at routes/test.ts:114-149 |
| guard_test_map_diff_missing | GET | 404 | 2.4 | 404 | 匹配 | routes/test.ts:356-365,106-111; services/TestMapAnalyzeService.ts:1179-1185 |
| guard_tunnel_config_bad_provider | POST | 400 | 2.8 | 400 | 匹配 | routes/tunnel.ts:203-210 before saveTunnelConfig |
| guard_tunnel_create_missing_name | POST | 400 | 2.2 | 400 | 匹配 | routes/tunnel.ts:244-250 before login/create |
| guard_tunnel_route_dns_missing_hostname | POST | 400 | 2.2 | 400 | 匹配 | routes/tunnel.ts:267-273 before config/DNS |
| project_iteration_create | POST | 200 | 21.5 | 2xx/3xx | 匹配 |  |
| iteration_archive | POST | 200 | 25.8 | 2xx/3xx | 匹配 |  |
| iteration_unarchive | POST | 200 | 25.1 | 2xx/3xx | 匹配 |  |
| iteration_attach | POST | 200 | 27.1 | 2xx/3xx | 匹配 |  |
| iteration_detach | POST | 200 | 26.4 | 2xx/3xx | 匹配 |  |
| iteration_weekly_card_create | POST | 200 | 28.7 | 2xx/3xx | 匹配 |  |
| iteration_delete | DELETE | 200 | 2.4 | 2xx/3xx | 匹配 |  |
| iteration_backfill_weekly_cards | POST | 200 | 2.2 | 2xx/3xx | 匹配 |  |
| history_transfer | POST | 200 | 3.7 | 2xx/3xx | 匹配 |  |
| history_restore | POST | 200 | 2.8 | 2xx/3xx | 匹配 |  |
| history_to_archive | POST | 200 | 23.4 | 2xx/3xx | 匹配 |  |
| history_restore_archived | POST | 200 | 26.8 | 2xx/3xx | 匹配 |  |
| dbadmin_delete_row | DELETE | 200 | 1.9 | 2xx/3xx | 匹配 |  |
| dbadmin_import_row | POST | 200 | 19.9 | 2xx/3xx | 匹配 |  |
| material_timing_start | POST | 200 | 27.3 | 2xx/3xx | 匹配 |  |
| material_timing_finish | POST | 200 | 2.3 | 2xx/3xx | 匹配 |  |
| saved_view_create | POST | 201 | 2.5 | 2xx/3xx | 匹配 |  |
| template_create | POST | 201 | 23.3 | 2xx/3xx | 匹配 |  |
| metrics_day_snapshot_capture | POST | 200 | 34.8 | 2xx/3xx | 匹配 |  |
| plan_lecture_export | POST | 200 | 6.6 | 2xx/3xx | 匹配 |  |
| plan_kickoff_image | POST | 200 | 21.6 | 2xx/3xx | 匹配 |  |
| plan_prd_demo_upload | POST | 200 | 27.8 | 2xx/3xx | 匹配 |  |
| plan_prd_demo_get | GET | 200 | 23.3 | 2xx/3xx | 匹配 |  |
| plan_prd_demo_meta | GET | 200 | 2.2 | 2xx/3xx | 匹配 |  |
| plan_prd_demo_delete | DELETE | 200 | 3.9 | 2xx/3xx | 匹配 |  |
| plan_prd_docs_export | GET | 200 | 5.0 | 2xx/3xx | 匹配 |  |
| plan_prd_issue_writeback | POST | 200 | 2.9 | 2xx/3xx | 匹配 |  |
| plan_prd_issue_batch_writeback | POST | 200 | 2.8 | 2xx/3xx | 匹配 |  |
| plan_prd_issue_delete | DELETE | 200 | 2.2 | 2xx/3xx | 匹配 |  |
| plan_prd_issue_batch_delete | POST | 200 | 2.5 | 2xx/3xx | 匹配 |  |
| plan_prd_docs_delete | DELETE | 200 | 12.4 | 2xx/3xx | 匹配 |  |
| plan_prd_docs_restore | POST | 200 | 26.6 | 2xx/3xx | 匹配 |  |
| plan_prd_docs_purge | POST | 200 | 1.8 | 2xx/3xx | 匹配 |  |
| plan_prd_requirements_delete | DELETE | 200 | 18.7 | 2xx/3xx | 匹配 |  |
| plan_prd_requirements_restore | POST | 200 | 2.6 | 2xx/3xx | 匹配 |  |
| plan_prd_requirements_purge | POST | 200 | 2.1 | 2xx/3xx | 匹配 |  |
| plan_test_cases_export | POST | 200 | 34.1 | 2xx/3xx | 匹配 |  |
| plan_summary_ppt_stream | POST | 200 | 109.6 | 2xx/3xx | 匹配 |  |
| estimates_delete | DELETE | 200 | 3.5 | 2xx/3xx | 匹配 |  |
| perf_environment_probe | GET | 200 | 237.2 | 2xx/3xx | 匹配 |  |
