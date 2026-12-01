# 单发探针结果（破坏性 / 一次性端点）

| 端点 | 方法 | 响应码 | 耗时(ms) | 结果 | 说明 |
|---|---|---|---|---|---|
| estimates_patch_probe | PATCH | 200 | 176.3 | 通过 |  |
| create_project | POST | 201 | 2.8 | 通过 | 运行期生成唯一项目名（避免唯一约束冲突伪缺陷） |
| task_category_delete | DELETE | 204 | 3.2 | 通过 |  |
| prompt_category_delete | DELETE | 204 | 2.7 | 通过 |  |
| prompt_delete | DELETE | 204 | 2.2 | 通过 |  |
| req_category_delete | DELETE | 204 | 1.9 | 通过 |  |
| req_entry_delete | DELETE | 204 | 2.0 | 通过 |  |
| aitool_delete | DELETE | 204 | 1.7 | 通过 |  |
| project_delete | DELETE | 204 | 4.2 | 通过 |  |
| plan_del_archive | POST | 200 | 5.0 | 通过 |  |
| plan_delete | DELETE | 200 | 3.4 | 通过 |  |
| plan_archive | POST | 200 | 21.1 | 通过 |  |
| plan_restore | POST | 200 | 3.7 | 通过 |  |
| plan_create_todo | POST | 200 | 6.7 | 通过 |  |
| holiday_add | POST | 200 | 9.4 | 通过 |  |
| holiday_delete | DELETE | 200 | 6.1 | 通过 |  |
| queue_job_delete_050 | DELETE | 204 | 2.3 | 通过 |  |
| console_job_delete | DELETE | 204 | 1.9 | 通过 |  |
| archive_delete | DELETE | 200 | 3.7 | 通过 |  |
| image_delete | DELETE | 204 | 1.8 | 通过 |  |
| task_reuse | POST | 201 | 5.5 | 通过 |  |
| csv_import_preview | POST | 200 | 2.7 | 通过 |  |
| csv_import_confirm | POST | 201 | 5.3 | 通过 |  |
| plans_reorder | POST | 200 | 13.9 | 通过 | 前置拉取活跃计划 40 条 |
| plans_from_req | POST | 200 | 6.0 | 通过 |  |
| db_insert_row | POST | 200 | 22.4 | 通过 | 运行期生成唯一主键（避免 PK 冲突伪缺陷） |
| db_patch_row | PATCH | 200 | 2.4 | 通过 |  |
| db_delete_row | DELETE | 200 | 62.7 | 通过 |  |
| db_batch_delete | POST | 200 | 26.3 | 通过 |  |
| console_jobs_clear | DELETE | 204 | 13.8 | 通过 |  |
| settings_import | POST | 200 | 10.5 | 通过 | 前置导出(873107 字节) 再以 keep 模式回导（幂等） |
| memory_review_log | POST | 201 | 17.5 | 通过 | 写入一条评审日志；不校验 memory 存在，仅验证写路径 |
| product_tag_rename_noop | POST | 200 | 13.6 | 通过 | 同 key no-op 分支，不验证真实重命名 |
| product_tag_delete_missing | DELETE | 200 | 2.1 | 通过 | 不存在且无引用 key 的 deleted:0 分支 |
| weekly_report_json | GET | 200 | 6.2 | 通过 | 本地空数据 JSON 聚合；会写一条导出审计 |
| exec_redispatch_completed | POST | 200 | 2.3 | 通过 | completed 会话拒绝分支；HTTP 200 但业务 status_not_redispatchable |
| perf_scenario_validate_missing | POST | 200 | 14.7 | 通过 | 缺 map 的校验失败分支；HTTP 200 但业务 not_found |
| queue_empty_delete | DELETE | 204 | 2.6 | 通过 | 删除 done 空队列；一次性消耗夹具，复跑前需重建种子 |
| memory_create | POST | 201 | 3.1 | 通过 | 真实创建路径；沙箱内保留生成行，复跑前重建种子 |
| memory_patch | PATCH | 200 | 3.0 | 通过 | 真实更新固定 memory 夹具 |
| memory_delete | DELETE | 200 | 2.5 | 通过 | 真实删除固定 memory 夹具；一次性消耗 |
| memory_project_toggle | PATCH | 200 | 2.1 | 通过 | 切换隔离项目的自动抽取开关 |
| memory_tag_reattach | POST | 200 | 1.9 | 通过 | 把孤儿产品标签挂回隔离项目；一次性消耗孤儿状态 |
| perf_run_result | GET | 200 | 5.4 | 通过 | 已完成 perf run 的结果聚合读取 |
| perf_run_config | GET | 200 | 3.4 | 通过 | 已完成 perf run 的脱敏配置快照读取 |
| perf_run_report | GET | 200 | 7.9 | 通过 | 导出沙箱 perf run 的 JSON 报告并回填 report_path |
| perf_run_stop_finished | POST | 200 | 2.5 | 通过 | 已完成 run 的停止分支；不验证真实运行中进程回收 |
| field_archive | POST | 200 | 3.3 | 通过 |  |
| field_restore | POST | 200 | 26.2 | 通过 |  |
| testcase_create | POST | 200 | 4.5 | 通过 |  |
| testcase_delete | POST | 200 | 1.9 | 通过 |  |
| testcase_batch_delete | DELETE | 200 | 2.2 | 通过 |  |
| saved_view_copy | POST | 201 | 17.2 | 通过 |  |
| recurring_run_now | POST | 200 | 15.7 | 通过 |  |
| recurring_delete | DELETE | 204 | 12.4 | 通过 |  |
| token_delete | DELETE | 204 | 14.7 | 通过 |  |
| saved_view_delete | DELETE | 200 | 14.3 | 通过 |  |
| template_delete | DELETE | 200 | 14.1 | 通过 |  |
| template_instance_undo | POST | 200 | 14.7 | 通过 |  |
| template_instantiate | POST | 201 | 3.6 | 通过 |  |
| inbox_audit | GET | 200 | 1.9 | 通过 |  |
| inbox_claim | POST | 200 | 20.1 | 通过 |  |
| inbox_unclaim | POST | 200 | 2.1 | 通过 |  |
| inbox_force_unclaim | POST | 200 | 25.8 | 通过 |  |
| inbox_ignore | POST | 200 | 2.5 | 通过 |  |
| inbox_reopen | POST | 200 | 2.1 | 通过 |  |
| inbox_convert | POST | 200 | 4.3 | 通过 |  |
| approval_decide | POST | 200 | 3.4 | 通过 |  |
| run_risk_gate | POST | 200 | 3.6 | 通过 |  |
| task_result_rollback | POST | 200 | 3.6 | 通过 |  |
| prd_parse_failure_delete | DELETE | 200 | 2.1 | 通过 |  |
| estimate_detached_cleanup | POST | 200 | 2.1 | 通过 |  |
| git_manual_link | POST | 200 | 76.9 | 通过 |  |
| git_unlink | DELETE | 200 | 3.5 | 通过 |  |
| git_extract_plan | POST | 200 | 284.3 | 通过 |  |
| backups_now | POST | 200 | 42.1 | 通过 |  |
| project_field_create | POST | 200 | 3.0 | 通过 |  |
| task_image_upload | POST | 201 | 2.7 | 通过 |  |
| tasks_import_json_confirm | POST | 201 | 15.4 | 通过 |  |
| token_create | POST | 201 | 2.6 | 通过 |  |
| aitool_archive | POST | 200 | 2.2 | 通过 |  |
| aitool_restore | POST | 200 | 2.4 | 通过 |  |
| recurring_create | POST | 201 | 14.1 | 通过 |  |
| events_purge | POST | 200 | 13.6 | 通过 |  |
| runtime_running_tasks_cleanup | POST | 200 | 2.1 | 通过 |  |
| task_blocked_by_add | POST | 200 | 3.0 | 通过 |  |
| task_blocked_by_remove | DELETE | 200 | 21.2 | 通过 |  |
| queue_job_retry | POST | 204 | 13.5 | 通过 |  |
| queue_job_delete_049 | DELETE | 204 | 2.3 | 通过 |  |
| ai_clean_tasks | POST | 201 | 25.0 | 通过 |  |
| ai_generalize_manual | POST | 201 | 2.5 | 通过 |  |
| run_risk_policy_put | PUT | 200 | 2.9 | 通过 |  |
| project_iteration_create | POST | 200 | 3.2 | 通过 |  |
| iteration_archive | POST | 200 | 3.0 | 通过 |  |
| iteration_unarchive | POST | 200 | 3.0 | 通过 |  |
| iteration_attach | POST | 200 | 2.8 | 通过 |  |
| iteration_detach | POST | 200 | 2.6 | 通过 |  |
| iteration_weekly_card_create | POST | 200 | 3.0 | 通过 |  |
| iteration_delete | DELETE | 200 | 2.6 | 通过 |  |
| iteration_backfill_weekly_cards | POST | 200 | 2.2 | 通过 |  |
| history_transfer | POST | 200 | 4.7 | 通过 |  |
| history_restore | POST | 200 | 5.0 | 通过 |  |
| history_to_archive | POST | 200 | 5.4 | 通过 |  |
| history_restore_archived | POST | 200 | 4.8 | 通过 |  |
| dbadmin_delete_row | DELETE | 200 | 3.6 | 通过 |  |
| dbadmin_import_row | POST | 200 | 4.4 | 通过 |  |
| material_timing_start | POST | 200 | 3.9 | 通过 |  |
| material_timing_finish | POST | 200 | 3.7 | 通过 |  |
| saved_view_create | POST | 201 | 3.8 | 通过 |  |
| template_create | POST | 201 | 4.4 | 通过 |  |
| metrics_day_snapshot_capture | POST | 200 | 19.8 | 通过 |  |
| plan_lecture_export | POST | 200 | 16.4 | 通过 |  |
| plan_kickoff_image | POST | 200 | 5.4 | 通过 |  |
| plan_prd_demo_upload | POST | 200 | 11.0 | 通过 |  |
| plan_prd_demo_get | GET | 200 | 5.0 | 通过 |  |
| plan_prd_demo_meta | GET | 200 | 4.5 | 通过 |  |
| plan_prd_demo_delete | DELETE | 200 | 7.5 | 通过 |  |
| plan_prd_docs_export | GET | 200 | 7.7 | 通过 |  |
| plan_prd_issue_writeback | POST | 200 | 5.3 | 通过 |  |
| plan_prd_issue_batch_writeback | POST | 200 | 5.0 | 通过 |  |
| plan_prd_issue_delete | DELETE | 200 | 3.6 | 通过 |  |
| plan_prd_issue_batch_delete | POST | 200 | 4.4 | 通过 |  |
| plan_prd_docs_delete | DELETE | 200 | 4.1 | 通过 |  |
| plan_prd_docs_restore | POST | 200 | 4.3 | 通过 |  |
| plan_prd_docs_purge | POST | 200 | 3.7 | 通过 |  |
| plan_prd_requirements_delete | DELETE | 200 | 4.7 | 通过 |  |
| plan_prd_requirements_restore | POST | 200 | 3.9 | 通过 |  |
| plan_prd_requirements_purge | POST | 200 | 3.9 | 通过 |  |
| plan_test_cases_export | POST | 200 | 19.7 | 通过 |  |
| plan_summary_ppt_stream | POST | 200 | 237.0 | 通过 |  |
| estimates_delete | DELETE | 200 | 3.2 | 通过 |  |
| perf_environment_probe | GET | 200 | 226.2 | 通过 |  |
