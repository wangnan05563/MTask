# 单发探针结果（破坏性 / 一次性端点）

| 端点 | 方法 | 响应码 | 耗时(ms) | 结果 | 说明 |
|---|---|---|---|---|---|
| estimates_patch_probe | PATCH | 200 | 622.6 | 通过 |  |
| create_project | POST | 201 | 5.2 | 通过 | 运行期生成唯一项目名（避免唯一约束冲突伪缺陷） |
| task_category_delete | DELETE | 204 | 7.4 | 通过 |  |
| prompt_category_delete | DELETE | 204 | 6.3 | 通过 |  |
| prompt_delete | DELETE | 204 | 3.6 | 通过 |  |
| req_category_delete | DELETE | 204 | 3.7 | 通过 |  |
| req_entry_delete | DELETE | 204 | 5.1 | 通过 |  |
| aitool_delete | DELETE | 204 | 3.7 | 通过 |  |
| project_delete | DELETE | 204 | 7.2 | 通过 |  |
| plan_del_archive | POST | 200 | 9.4 | 通过 |  |
| plan_delete | DELETE | 200 | 6.6 | 通过 |  |
| plan_archive | POST | 200 | 5.2 | 通过 |  |
| plan_restore | POST | 200 | 5.0 | 通过 |  |
| plan_create_todo | POST | 200 | 9.3 | 通过 |  |
| holiday_add | POST | 200 | 14.6 | 通过 |  |
| holiday_delete | DELETE | 200 | 10.6 | 通过 |  |
| queue_job_delete_050 | DELETE | 204 | 5.1 | 通过 |  |
| console_job_delete | DELETE | 204 | 4.1 | 通过 |  |
| archive_delete | DELETE | 200 | 8.9 | 通过 |  |
| image_delete | DELETE | 204 | 3.9 | 通过 |  |
| task_reuse | POST | 201 | 9.1 | 通过 |  |
| csv_import_preview | POST | 200 | 6.0 | 通过 |  |
| csv_import_confirm | POST | 201 | 11.6 | 通过 |  |
| plans_reorder | POST | 200 | 5.7 | 通过 | 前置拉取活跃计划 40 条 |
| plans_from_req | POST | 200 | 12.6 | 通过 |  |
| db_insert_row | POST | 200 | 6.3 | 通过 | 运行期生成唯一主键（避免 PK 冲突伪缺陷） |
| db_patch_row | PATCH | 200 | 4.6 | 通过 |  |
| db_delete_row | DELETE | 200 | 4.6 | 通过 |  |
| db_batch_delete | POST | 200 | 5.0 | 通过 |  |
| console_jobs_clear | DELETE | 204 | 3.2 | 通过 |  |
| settings_import | POST | 200 | 22.1 | 通过 | 前置导出(870614 字节) 再以 keep 模式回导（幂等） |
| backups_now | POST | 200 | 501.6 | 通过 |  |
| project_field_create | POST | 200 | 5.7 | 通过 |  |
| task_image_upload | POST | 201 | 5.5 | 通过 |  |
| tasks_import_json_confirm | POST | 201 | 7.5 | 通过 |  |
| token_create | POST | 201 | 5.2 | 通过 |  |
| aitool_archive | POST | 200 | 3.9 | 通过 |  |
| aitool_restore | POST | 200 | 4.3 | 通过 |  |
| recurring_create | POST | 201 | 4.8 | 通过 |  |
| events_purge | POST | 200 | 5.2 | 通过 |  |
| runtime_running_tasks_cleanup | POST | 200 | 4.2 | 通过 |  |
| task_blocked_by_add | POST | 200 | 6.9 | 通过 |  |
| task_blocked_by_remove | DELETE | 200 | 5.0 | 通过 |  |
| queue_job_retry | POST | 204 | 4.6 | 通过 |  |
| queue_job_delete_049 | DELETE | 204 | 4.6 | 通过 |  |
| ai_clean_tasks | POST | 201 | 11.8 | 通过 |  |
| ai_generalize_manual | POST | 201 | 5.8 | 通过 |  |
| run_risk_policy_put | PUT | 200 | 12.8 | 通过 |  |
| iteration_delete | DELETE | 200 | 4.4 | 通过 |  |
| iteration_backfill_weekly_cards | POST | 200 | 5.5 | 通过 |  |
| history_transfer | POST | 200 | 9.4 | 通过 |  |
| history_restore | POST | 200 | 8.0 | 通过 |  |
| history_to_archive | POST | 200 | 6.9 | 通过 |  |
| history_restore_archived | POST | 200 | 8.0 | 通过 |  |
| dbadmin_delete_row | DELETE | 200 | 4.2 | 通过 |  |
| dbadmin_import_row | POST | 200 | 5.5 | 通过 |  |
| material_timing_start | POST | 200 | 4.5 | 通过 |  |
| material_timing_finish | POST | 200 | 4.9 | 通过 |  |
| saved_view_create | POST | 201 | 5.2 | 通过 |  |
| template_create | POST | 201 | 5.8 | 通过 |  |
| metrics_day_snapshot_capture | POST | 200 | 30.9 | 通过 |  |
| plan_lecture_export | POST | 200 | 19.4 | 通过 |  |
| plan_kickoff_image | POST | 200 | 5.8 | 通过 |  |
| plan_prd_demo_upload | POST | 200 | 10.0 | 通过 |  |
| plan_prd_demo_get | GET | 200 | 6.3 | 通过 |  |
| plan_prd_demo_meta | GET | 200 | 8.5 | 通过 |  |
| plan_prd_demo_delete | DELETE | 200 | 10.8 | 通过 |  |
| plan_prd_docs_export | GET | 200 | 10.1 | 通过 |  |
| plan_prd_issue_writeback | POST | 200 | 6.1 | 通过 |  |
| plan_prd_issue_batch_writeback | POST | 200 | 5.8 | 通过 |  |
| plan_prd_issue_delete | DELETE | 200 | 3.6 | 通过 |  |
| plan_prd_issue_batch_delete | POST | 200 | 4.3 | 通过 |  |
| plan_prd_docs_delete | DELETE | 200 | 4.1 | 通过 |  |
| plan_prd_docs_restore | POST | 200 | 4.6 | 通过 |  |
| plan_prd_docs_purge | POST | 200 | 4.3 | 通过 |  |
| plan_prd_requirements_delete | DELETE | 200 | 8.2 | 通过 |  |
| plan_prd_requirements_restore | POST | 200 | 5.8 | 通过 |  |
| plan_prd_requirements_purge | POST | 200 | 3.6 | 通过 |  |
| plan_test_cases_export | POST | 200 | 29.4 | 通过 |  |
| plan_summary_ppt_stream | POST | 200 | 416.3 | 通过 |  |
| estimates_delete | DELETE | 200 | 5.7 | 通过 |  |
| perf_environment_probe | GET | 200 | 1229.8 | 通过 |  |
