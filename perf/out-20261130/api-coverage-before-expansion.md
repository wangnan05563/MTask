# MTask API 覆盖矩阵

- 源码路由：**614** 条（不含 SPA 静态回退与全局 OPTIONS）
- 已配置覆盖：**102** 条
- 未覆盖：**512** 条
- 配置调用条目：**128** 个（含同路径不同查询/请求体）

## 分类汇总

| 分类 | 路由数 | 已覆盖 | 未覆盖 |
|---|---:|---:|---:|
| SSE/MCP 长连接 | 4 | 0 | 4 |
| 外部依赖/重编排 | 174 | 20 | 154 |
| 文件/重 IO | 63 | 12 | 51 |
| 本地常规写 | 159 | 40 | 119 |
| 本地常规读 | 122 | 18 | 104 |
| 破坏性/一次性写 | 55 | 12 | 43 |
| 聚合/搜索读 | 37 | 0 | 37 |

## 未覆盖清单

| 方法 | 路径 | 分类 | 源码 |
|---|---|---|---|
| POST | `/api/ai/beautify` | 外部依赖/重编排 | `server/src/routes/index.ts:2709` |
| POST | `/api/ai/chat` | 外部依赖/重编排 | `server/src/routes/index.ts:3204` |
| POST | `/api/ai/clean-tasks` | 外部依赖/重编排 | `server/src/routes/index.ts:3588` |
| GET | `/api/ai/coverage` | 外部依赖/重编排 | `server/src/routes/index.ts:3683` |
| POST | `/api/ai/generalize-to-req` | 外部依赖/重编排 | `server/src/routes/index.ts:3485` |
| POST | `/api/ai/optimize` | 外部依赖/重编排 | `server/src/routes/index.ts:3407` |
| POST | `/api/ai/organize` | 外部依赖/重编排 | `server/src/routes/index.ts:2683` |
| POST | `/api/ai/polish` | 外部依赖/重编排 | `server/src/routes/index.ts:2721` |
| GET | `/api/ai/readiness` | 外部依赖/重编排 | `server/src/routes/index.ts:2409` |
| GET | `/api/ai/routing/attribution` | 外部依赖/重编排 | `server/src/routes/modelRouting.ts:114` |
| GET | `/api/ai/routing/attribution.csv` | 外部依赖/重编排 | `server/src/routes/modelRouting.ts:123` |
| GET | `/api/ai/routing/budgets/:projectId` | 外部依赖/重编排 | `server/src/routes/modelRouting.ts:49` |
| PUT | `/api/ai/routing/budgets/:projectId` | 外部依赖/重编排 | `server/src/routes/modelRouting.ts:57` |
| GET | `/api/ai/routing/decisions` | 外部依赖/重编排 | `server/src/routes/modelRouting.ts:104` |
| GET | `/api/ai/routing/profiles` | 外部依赖/重编排 | `server/src/routes/modelRouting.ts:32` |
| PUT | `/api/ai/routing/profiles/:toolId` | 外部依赖/重编排 | `server/src/routes/modelRouting.ts:40` |
| POST | `/api/ai/routing/route` | 外部依赖/重编排 | `server/src/routes/modelRouting.ts:68` |
| POST | `/api/ai/simplify` | 外部依赖/重编排 | `server/src/routes/index.ts:2695` |
| PUT | `/api/ai/suggestions/enabled` | 外部依赖/重编排 | `server/src/routes/taskSuggest.ts:70` |
| GET | `/api/ai/suggestions/stats` | 外部依赖/重编排 | `server/src/routes/taskSuggest.ts:64` |
| POST | `/api/aitools/:id/archive` | 外部依赖/重编排 | `server/src/routes/index.ts:2472` |
| POST | `/api/aitools/:id/models` | 外部依赖/重编排 | `server/src/routes/index.ts:2508` |
| POST | `/api/aitools/:id/probe` | 外部依赖/重编排 | `server/src/routes/index.ts:2499` |
| POST | `/api/aitools/:id/restore` | 外部依赖/重编排 | `server/src/routes/index.ts:2476` |
| POST | `/api/aitools/:id/test` | 外部依赖/重编排 | `server/src/routes/index.ts:2489` |
| GET | `/api/aitools/archived` | 外部依赖/重编排 | `server/src/routes/index.ts:2480` |
| POST | `/api/aitools/models` | 外部依赖/重编排 | `server/src/routes/index.ts:2447` |
| GET | `/api/aitools/providers` | 外部依赖/重编排 | `server/src/routes/index.ts:2400` |
| POST | `/api/aitools/test` | 外部依赖/重编排 | `server/src/routes/index.ts:2438` |
| GET | `/api/backups` | 文件/重 IO | `server/src/routes/index.ts:811` |
| DELETE | `/api/backups/:name` | 文件/重 IO | `server/src/routes/index.ts:828` |
| POST | `/api/backups/now` | 文件/重 IO | `server/src/routes/index.ts:814` |
| POST | `/api/backups/restore` | 文件/重 IO | `server/src/routes/index.ts:819` |
| POST | `/api/console-jobs` | 外部依赖/重编排 | `server/src/routes/index.ts:3274` |
| POST | `/api/console-jobs/:id/restart` | 外部依赖/重编排 | `server/src/routes/index.ts:3312` |
| POST | `/api/console-jobs/:id/stop` | 外部依赖/重编排 | `server/src/routes/index.ts:3323` |
| POST | `/api/dbadmin/tables/:table/import` | 文件/重 IO | `server/src/routes/dbadmin.ts:68` |
| DELETE | `/api/dbadmin/tables/:table/rows/:pk` | 破坏性/一次性写 | `server/src/routes/dbadmin.ts:55` |
| GET | `/api/dispatch/attempts` | 外部依赖/重编排 | `server/src/routes/dispatch.ts:191` |
| POST | `/api/dispatch/auto/run` | 外部依赖/重编排 | `server/src/routes/dispatch.ts:119` |
| GET | `/api/dispatch/candidates` | 外部依赖/重编排 | `server/src/routes/dispatch.ts:109` |
| GET | `/api/dispatch/config` | 外部依赖/重编排 | `server/src/routes/dispatch.ts:86` |
| PUT | `/api/dispatch/config` | 外部依赖/重编排 | `server/src/routes/dispatch.ts:94` |
| GET | `/api/dispatch/status` | 外部依赖/重编排 | `server/src/routes/dispatch.ts:27` |
| POST | `/api/dispatch/task` | 外部依赖/重编排 | `server/src/routes/dispatch.ts:56` |
| POST | `/api/dispatch/test` | 外部依赖/重编排 | `server/src/routes/dispatch.ts:130` |
| GET | `/api/estimates/` | 本地常规读 | `server/src/routes/estimates.ts:586` |
| DELETE | `/api/estimates/:planId` | 破坏性/一次性写 | `server/src/routes/estimates.ts:928` |
| PATCH | `/api/estimates/:planId` | 本地常规写 | `server/src/routes/estimates.ts:900` |
| POST | `/api/estimates/batch` | 本地常规写 | `server/src/routes/estimates.ts:356` |
| POST | `/api/estimates/derive` | 本地常规写 | `server/src/routes/estimates.ts:333` |
| GET | `/api/estimates/detach` | 本地常规读 | `server/src/routes/estimates.ts:388` |
| POST | `/api/estimates/detach/cleanup` | 破坏性/一次性写 | `server/src/routes/estimates.ts:395` |
| GET | `/api/estimates/export-pdf` | 文件/重 IO | `server/src/routes/estimates.ts:883` |
| GET | `/api/estimates/export-xlsx` | 文件/重 IO | `server/src/routes/estimates.ts:861` |
| GET | `/api/estimates/meta` | 本地常规读 | `server/src/routes/estimates.ts:151` |
| GET | `/api/estimates/params` | 本地常规读 | `server/src/routes/estimates.ts:174` |
| PUT | `/api/estimates/params` | 本地常规写 | `server/src/routes/estimates.ts:193` |
| GET | `/api/estimates/snapshots` | 本地常规读 | `server/src/routes/estimates.ts:257` |
| POST | `/api/estimates/what-if` | 本地常规写 | `server/src/routes/estimates.ts:423` |
| GET | `/api/events` | SSE/MCP 长连接 | `server/src/index.ts:184` |
| GET | `/api/events/by-task/:taskId` | 本地常规读 | `server/src/routes/index.ts:870` |
| POST | `/api/events/purge` | 破坏性/一次性写 | `server/src/routes/index.ts:891` |
| GET | `/api/events/recent` | 本地常规读 | `server/src/routes/index.ts:850` |
| GET | `/api/events/retention` | 本地常规读 | `server/src/routes/index.ts:876` |
| PUT | `/api/events/retention` | 本地常规写 | `server/src/routes/index.ts:879` |
| GET | `/api/events/unread` | 本地常规读 | `server/src/routes/index.ts:863` |
| GET | `/api/exec-sessions` | 本地常规读 | `server/src/routes/index.ts:991` |
| GET | `/api/exec-sessions/:id` | 本地常规读 | `server/src/routes/index.ts:1197` |
| POST | `/api/exec-sessions/:id/redispatch` | 本地常规写 | `server/src/routes/index.ts:1204` |
| GET | `/api/exec-sessions/digest` | 本地常规读 | `server/src/routes/index.ts:998` |
| PATCH | `/api/fields/:id` | 本地常规写 | `server/src/routes/index.ts:1683` |
| POST | `/api/fields/:id/archive` | 本地常规写 | `server/src/routes/index.ts:1687` |
| POST | `/api/fields/:id/restore` | 破坏性/一次性写 | `server/src/routes/index.ts:1691` |
| GET | `/api/fs/dirs` | 文件/重 IO | `server/src/routes/index.ts:549` |
| POST | `/api/git-extract` | 外部依赖/重编排 | `server/src/routes/gitExtract.ts:107` |
| GET | `/api/git-extract/download` | 外部依赖/重编排 | `server/src/routes/gitExtract.ts:161` |
| POST | `/api/git-extract/plan` | 外部依赖/重编排 | `server/src/routes/gitExtract.ts:80` |
| POST | `/api/git-extract/stop` | 外部依赖/重编排 | `server/src/routes/gitExtract.ts:152` |
| POST | `/api/git/ai-link-suggest` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:260` |
| POST | `/api/git/commit-files` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:223` |
| POST | `/api/git/commit-summaries` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:46` |
| GET | `/api/git/done-task-commits` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:103` |
| GET | `/api/git/log` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:195` |
| GET | `/api/git/repos` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:245` |
| GET | `/api/history/list` | 聚合/搜索读 | `server/src/routes/history.ts:54` |
| POST | `/api/history/restore` | 破坏性/一次性写 | `server/src/routes/history.ts:137` |
| POST | `/api/history/restore-archived` | 破坏性/一次性写 | `server/src/routes/history.ts:197` |
| GET | `/api/history/summary` | 聚合/搜索读 | `server/src/routes/history.ts:29` |
| POST | `/api/history/to-archive` | 本地常规写 | `server/src/routes/history.ts:168` |
| POST | `/api/history/transfer` | 本地常规写 | `server/src/routes/history.ts:114` |
| GET | `/api/inbox` | 本地常规读 | `server/src/routes/index.ts:610` |
| GET | `/api/inbox/:id/audit` | 聚合/搜索读 | `server/src/routes/index.ts:675` |
| POST | `/api/inbox/:id/claim` | 本地常规写 | `server/src/routes/index.ts:643` |
| POST | `/api/inbox/:id/convert` | 本地常规写 | `server/src/routes/index.ts:668` |
| POST | `/api/inbox/:id/force-unclaim` | 破坏性/一次性写 | `server/src/routes/index.ts:652` |
| POST | `/api/inbox/:id/ignore` | 破坏性/一次性写 | `server/src/routes/index.ts:664` |
| POST | `/api/inbox/:id/reopen` | 破坏性/一次性写 | `server/src/routes/index.ts:660` |
| POST | `/api/inbox/:id/unclaim` | 本地常规写 | `server/src/routes/index.ts:647` |
| POST | `/api/inbox/read` | 本地常规写 | `server/src/routes/index.ts:632` |
| GET | `/api/inbox/summary` | 聚合/搜索读 | `server/src/routes/index.ts:602` |
| DELETE | `/api/iterations/:id` | 破坏性/一次性写 | `server/src/routes/iterations.ts:91` |
| GET | `/api/iterations/:id` | 本地常规读 | `server/src/routes/iterations.ts:72` |
| PUT | `/api/iterations/:id` | 本地常规写 | `server/src/routes/iterations.ts:78` |
| POST | `/api/iterations/:id/archive` | 本地常规写 | `server/src/routes/iterations.ts:95` |
| POST | `/api/iterations/:id/attach` | 本地常规写 | `server/src/routes/iterations.ts:98` |
| GET | `/api/iterations/:id/burndown` | 聚合/搜索读 | `server/src/routes/iterations.ts:108` |
| POST | `/api/iterations/:id/detach` | 本地常规写 | `server/src/routes/iterations.ts:104` |
| GET | `/api/iterations/:id/events` | 本地常规读 | `server/src/routes/iterations.ts:110` |
| GET | `/api/iterations/:id/summary` | 聚合/搜索读 | `server/src/routes/iterations.ts:109` |
| POST | `/api/iterations/:id/unarchive` | 本地常规写 | `server/src/routes/iterations.ts:96` |
| GET | `/api/iterations/:id/weekly-card` | 聚合/搜索读 | `server/src/routes/iterations.ts:114` |
| POST | `/api/iterations/:id/weekly-card` | 本地常规写 | `server/src/routes/iterations.ts:115` |
| POST | `/api/iterations/backfill-weekly-cards` | 本地常规写 | `server/src/routes/iterations.ts:122` |
| GET | `/api/jenkins/audit` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:307` |
| GET | `/api/jenkins/builds` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:250` |
| GET | `/api/jenkins/builds/:id` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:272` |
| POST | `/api/jenkins/builds/:id/abort` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:302` |
| GET | `/api/jenkins/builds/:id/artifacts` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:281` |
| GET | `/api/jenkins/builds/:id/log` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:294` |
| POST | `/api/jenkins/builds/:id/poll` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:289` |
| GET | `/api/jenkins/jobs` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:150` |
| POST | `/api/jenkins/jobs` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:169` |
| DELETE | `/api/jenkins/jobs/:id` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:235` |
| GET | `/api/jenkins/jobs/:id` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:176` |
| PATCH | `/api/jenkins/jobs/:id` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:232` |
| PUT | `/api/jenkins/jobs/:id` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:230` |
| POST | `/api/jenkins/jobs/:id/build` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:270` |
| GET | `/api/jenkins/jobs/:id/builds` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:188` |
| POST | `/api/jenkins/jobs/:id/builds` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:268` |
| POST | `/api/jenkins/preview` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:120` |
| GET | `/api/jenkins/products/:id/repos` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:73` |
| GET | `/api/jenkins/suggest-dirs` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:102` |
| POST | `/api/jenkins/validate` | 外部依赖/重编排 | `server/src/routes/jenkins.ts:242` |
| DELETE | `/api/mcp` | 破坏性/一次性写 | `server/src/mcp/http.ts:59` |
| GET | `/api/mcp` | SSE/MCP 长连接 | `server/src/mcp/http.ts:58` |
| POST | `/api/mcp` | 本地常规写 | `server/src/mcp/http.ts:57` |
| GET | `/api/memories/` | 本地常规读 | `server/src/routes/memories.ts:261` |
| POST | `/api/memories/` | 本地常规写 | `server/src/routes/memories.ts:294` |
| DELETE | `/api/memories/:id` | 破坏性/一次性写 | `server/src/routes/memories.ts:333` |
| PATCH | `/api/memories/:id` | 本地常规写 | `server/src/routes/memories.ts:317` |
| GET | `/api/memories/coverage` | 聚合/搜索读 | `server/src/routes/memories.ts:80` |
| GET | `/api/memories/coverage/recall` | 聚合/搜索读 | `server/src/routes/memories.ts:91` |
| GET | `/api/memories/coverage/suggestions` | 聚合/搜索读 | `server/src/routes/memories.ts:107` |
| GET | `/api/memories/graph` | 聚合/搜索读 | `server/src/routes/memories.ts:248` |
| GET | `/api/memories/pending` | 本地常规读 | `server/src/routes/memories.ts:205` |
| POST | `/api/memories/pending/:id/confirm` | 破坏性/一次性写 | `server/src/routes/memories.ts:218` |
| POST | `/api/memories/pending/:id/reject` | 本地常规写 | `server/src/routes/memories.ts:233` |
| GET | `/api/memories/product-tags` | 本地常规读 | `server/src/routes/memories.ts:48` |
| DELETE | `/api/memories/product-tags/:key` | 破坏性/一次性写 | `server/src/routes/memories.ts:161` |
| POST | `/api/memories/product-tags/:key/reattach` | 本地常规写 | `server/src/routes/memories.ts:167` |
| GET | `/api/memories/product-tags/orphans` | 本地常规读 | `server/src/routes/memories.ts:157` |
| POST | `/api/memories/product-tags/rename` | 本地常规写 | `server/src/routes/memories.ts:150` |
| GET | `/api/memories/projects` | 本地常规读 | `server/src/routes/memories.ts:175` |
| PATCH | `/api/memories/projects/:id` | 本地常规写 | `server/src/routes/memories.ts:188` |
| GET | `/api/memories/query` | 本地常规读 | `server/src/routes/memories.ts:346` |
| GET | `/api/memories/review-log` | 本地常规读 | `server/src/routes/memories.ts:65` |
| POST | `/api/memories/review-log` | 本地常规写 | `server/src/routes/memories.ts:53` |
| GET | `/api/memories/review-log/stats` | 聚合/搜索读 | `server/src/routes/memories.ts:75` |
| GET | `/api/memories/review-sample` | 本地常规读 | `server/src/routes/memories.ts:138` |
| GET | `/api/memories/similar` | 本地常规读 | `server/src/routes/memories.ts:121` |
| POST | `/api/merge/confirm` | 外部依赖/重编排 | `server/src/routes/merge.ts:23` |
| GET | `/api/merge/logs` | 外部依赖/重编排 | `server/src/routes/merge.ts:31` |
| POST | `/api/merge/preview` | 外部依赖/重编排 | `server/src/routes/merge.ts:15` |
| POST | `/api/metrics/ai-jobs` | 外部依赖/重编排 | `server/src/routes/metrics.ts:30` |
| GET | `/api/metrics/ai-jobs/success-rate` | 外部依赖/重编排 | `server/src/routes/metrics.ts:49` |
| GET | `/api/metrics/day-snapshots` | 本地常规读 | `server/src/routes/metrics.ts:65` |
| POST | `/api/metrics/day-snapshots/capture` | 本地常规写 | `server/src/routes/metrics.ts:74` |
| GET | `/api/metrics/day-snapshots/coverage` | 聚合/搜索读 | `server/src/routes/metrics.ts:58` |
| GET | `/api/metrics/overdue-rate` | 本地常规读 | `server/src/routes/metrics.ts:22` |
| GET | `/api/notify/pending` | 本地常规读 | `server/src/routes/index.ts:1457` |
| GET | `/api/perf/config` | 本地常规读 | `server/src/routes/perf.ts:34` |
| GET | `/api/perf/env` | 本地常规读 | `server/src/routes/perf.ts:23` |
| GET | `/api/perf/jmx` | 本地常规读 | `server/src/routes/perf.ts:45` |
| POST | `/api/perf/jmx/selftest` | 本地常规写 | `server/src/routes/perf.ts:57` |
| POST | `/api/perf/run` | 本地常规写 | `server/src/routes/perf.ts:198` |
| GET | `/api/perf/run/:id` | 本地常规读 | `server/src/routes/perf.ts:143` |
| GET | `/api/perf/run/:id/config` | 本地常规读 | `server/src/routes/perf.ts:132` |
| GET | `/api/perf/run/:id/report` | 文件/重 IO | `server/src/routes/perf.ts:156` |
| POST | `/api/perf/run/:id/writeback` | 本地常规写 | `server/src/routes/perf.ts:178` |
| GET | `/api/perf/run/running` | 本地常规读 | `server/src/routes/perf.ts:107` |
| POST | `/api/perf/run/stop` | 破坏性/一次性写 | `server/src/routes/perf.ts:118` |
| GET | `/api/perf/run/stream` | SSE/MCP 长连接 | `server/src/routes/perf.ts:70` |
| GET | `/api/perf/runs` | 本地常规读 | `server/src/routes/perf.ts:94` |
| GET | `/api/plans/:id/purge-impact` | 本地常规读 | `server/src/routes/plans.ts:1495` |
| GET | `/api/plans/ai-card-provenance` | 外部依赖/重编排 | `server/src/routes/plans.ts:54` |
| POST | `/api/plans/ai-evaluate` | 外部依赖/重编排 | `server/src/routes/plans.ts:1560` |
| POST | `/api/plans/ai-parse` | 外部依赖/重编排 | `server/src/routes/plans.ts:724` |
| POST | `/api/plans/ai-parse-doc` | 外部依赖/重编排 | `server/src/routes/plans.ts:757` |
| POST | `/api/plans/ai-parse-prd` | 外部依赖/重编排 | `server/src/routes/plans.ts:807` |
| POST | `/api/plans/code-review-lecture-stream` | 外部依赖/重编排 | `server/src/routes/plans.ts:353` |
| POST | `/api/plans/code-review-lecture/diff` | 外部依赖/重编排 | `server/src/routes/plans.ts:224` |
| POST | `/api/plans/code-review-lecture/export` | 外部依赖/重编排 | `server/src/routes/plans.ts:238` |
| POST | `/api/plans/code-review-lecture/git-authors` | 外部依赖/重编排 | `server/src/routes/plans.ts:211` |
| POST | `/api/plans/code-review-lecture/git-log` | 外部依赖/重编排 | `server/src/routes/plans.ts:199` |
| GET | `/api/plans/code-review-lecture/jobs/:id` | 外部依赖/重编排 | `server/src/routes/plans.ts:340` |
| GET | `/api/plans/code-review-lecture/jobs/latest` | 外部依赖/重编排 | `server/src/routes/plans.ts:281` |
| POST | `/api/plans/code-review-lecture/preflight` | 外部依赖/重编排 | `server/src/routes/plans.ts:182` |
| GET | `/api/plans/code-review-lecture/projects` | 外部依赖/重编排 | `server/src/routes/plans.ts:176` |
| POST | `/api/plans/complexity/backfill` | 本地常规写 | `server/src/routes/plans.ts:1598` |
| GET | `/api/plans/complexity/missing` | 本地常规读 | `server/src/routes/plans.ts:1593` |
| GET | `/api/plans/export-md` | 文件/重 IO | `server/src/routes/plans.ts:688` |
| POST | `/api/plans/holidays/import-national` | 文件/重 IO | `server/src/routes/plans.ts:666` |
| POST | `/api/plans/import` | 文件/重 IO | `server/src/routes/plans.ts:678` |
| POST | `/api/plans/import-prd` | 文件/重 IO | `server/src/routes/plans.ts:882` |
| POST | `/api/plans/import-prd/preview` | 文件/重 IO | `server/src/routes/plans.ts:894` |
| POST | `/api/plans/kickoff-image` | 本地常规写 | `server/src/routes/plans.ts:555` |
| POST | `/api/plans/kickoff-ppt-outline` | 本地常规写 | `server/src/routes/plans.ts:536` |
| POST | `/api/plans/kickoff-ppt-stream` | 本地常规写 | `server/src/routes/plans.ts:573` |
| GET | `/api/plans/kickoff-preflight` | 本地常规读 | `server/src/routes/plans.ts:161` |
| GET | `/api/plans/milestone-forecast` | 本地常规读 | `server/src/routes/plans.ts:129` |
| GET | `/api/plans/prd-docs` | 本地常规读 | `server/src/routes/plans.ts:903` |
| POST | `/api/plans/prd-docs` | 本地常规写 | `server/src/routes/plans.ts:948` |
| DELETE | `/api/plans/prd-docs/:id` | 破坏性/一次性写 | `server/src/routes/plans.ts:960` |
| GET | `/api/plans/prd-docs/:id` | 本地常规读 | `server/src/routes/plans.ts:907` |
| PUT | `/api/plans/prd-docs/:id` | 本地常规写 | `server/src/routes/plans.ts:938` |
| DELETE | `/api/plans/prd-docs/:id/demo` | 破坏性/一次性写 | `server/src/routes/plans.ts:935` |
| GET | `/api/plans/prd-docs/:id/demo` | 本地常规读 | `server/src/routes/plans.ts:920` |
| POST | `/api/plans/prd-docs/:id/demo` | 本地常规写 | `server/src/routes/plans.ts:915` |
| GET | `/api/plans/prd-docs/:id/demo/meta` | 本地常规读 | `server/src/routes/plans.ts:931` |
| GET | `/api/plans/prd-docs/:id/export` | 文件/重 IO | `server/src/routes/plans.ts:976` |
| POST | `/api/plans/prd-docs/:id/purge` | 破坏性/一次性写 | `server/src/routes/plans.ts:963` |
| POST | `/api/plans/prd-docs/:id/restore` | 破坏性/一次性写 | `server/src/routes/plans.ts:962` |
| PATCH | `/api/plans/prd-docs/:id/status` | 本地常规写 | `server/src/routes/plans.ts:965` |
| GET | `/api/plans/prd-docs/archived` | 本地常规读 | `server/src/routes/plans.ts:906` |
| POST | `/api/plans/prd-generate-stream` | 外部依赖/重编排 | `server/src/routes/index.ts:2865` |
| GET | `/api/plans/prd-issues` | 本地常规读 | `server/src/routes/plans.ts:1021` |
| POST | `/api/plans/prd-issues` | 本地常规写 | `server/src/routes/plans.ts:1027` |
| DELETE | `/api/plans/prd-issues/:id` | 破坏性/一次性写 | `server/src/routes/plans.ts:1048` |
| PATCH | `/api/plans/prd-issues/:id` | 本地常规写 | `server/src/routes/plans.ts:1038` |
| POST | `/api/plans/prd-issues/:id/writeback` | 本地常规写 | `server/src/routes/plans.ts:1063` |
| POST | `/api/plans/prd-issues/batch` | 本地常规写 | `server/src/routes/plans.ts:1051` |
| POST | `/api/plans/prd-issues/batch-delete` | 本地常规写 | `server/src/routes/plans.ts:1088` |
| POST | `/api/plans/prd-issues/batch-writeback` | 本地常规写 | `server/src/routes/plans.ts:1081` |
| DELETE | `/api/plans/prd-parse-failures` | 破坏性/一次性写 | `server/src/routes/plans.ts:798` |
| GET | `/api/plans/prd-parse-failures` | 本地常规读 | `server/src/routes/plans.ts:795` |
| GET | `/api/plans/prd-requirements` | 本地常规读 | `server/src/routes/plans.ts:1096` |
| POST | `/api/plans/prd-requirements` | 本地常规写 | `server/src/routes/plans.ts:1143` |
| DELETE | `/api/plans/prd-requirements/:id` | 破坏性/一次性写 | `server/src/routes/plans.ts:1170` |
| PATCH | `/api/plans/prd-requirements/:id` | 本地常规写 | `server/src/routes/plans.ts:1156` |
| POST | `/api/plans/prd-requirements/:id/link` | 本地常规写 | `server/src/routes/plans.ts:1175` |
| POST | `/api/plans/prd-requirements/:id/purge` | 破坏性/一次性写 | `server/src/routes/plans.ts:1172` |
| POST | `/api/plans/prd-requirements/:id/restore` | 破坏性/一次性写 | `server/src/routes/plans.ts:1171` |
| GET | `/api/plans/prd-requirements/archived` | 本地常规读 | `server/src/routes/plans.ts:1155` |
| GET | `/api/plans/prd-requirements/duplicates` | 聚合/搜索读 | `server/src/routes/plans.ts:1168` |
| GET | `/api/plans/prd-requirements/export` | 文件/重 IO | `server/src/routes/plans.ts:1102` |
| GET | `/api/plans/ready` | 本地常规读 | `server/src/routes/plans.ts:154` |
| GET | `/api/plans/share-snapshot` | 本地常规读 | `server/src/routes/plans.ts:141` |
| POST | `/api/plans/summary-ppt-outline` | 本地常规写 | `server/src/routes/plans.ts:428` |
| POST | `/api/plans/summary-ppt-stream` | 本地常规写 | `server/src/routes/plans.ts:454` |
| GET | `/api/plans/summary-preflight` | 聚合/搜索读 | `server/src/routes/plans.ts:166` |
| GET | `/api/plans/test-cases` | 本地常规读 | `server/src/routes/plans.ts:1231` |
| POST | `/api/plans/test-cases` | 本地常规写 | `server/src/routes/plans.ts:1402` |
| DELETE | `/api/plans/test-cases/:id` | 破坏性/一次性写 | `server/src/routes/plans.ts:1456` |
| GET | `/api/plans/test-cases/:id` | 本地常规读 | `server/src/routes/plans.ts:1400` |
| PATCH | `/api/plans/test-cases/:id` | 本地常规写 | `server/src/routes/plans.ts:1431` |
| POST | `/api/plans/test-cases/:id/purge` | 破坏性/一次性写 | `server/src/routes/plans.ts:1458` |
| POST | `/api/plans/test-cases/:id/restore` | 破坏性/一次性写 | `server/src/routes/plans.ts:1457` |
| GET | `/api/plans/test-cases/archived` | 本地常规读 | `server/src/routes/plans.ts:1399` |
| DELETE | `/api/plans/test-cases/batch` | 破坏性/一次性写 | `server/src/routes/plans.ts:1269` |
| PATCH | `/api/plans/test-cases/batch` | 本地常规写 | `server/src/routes/plans.ts:1252` |
| GET | `/api/plans/test-cases/coverage` | 聚合/搜索读 | `server/src/routes/plans.ts:1225` |
| POST | `/api/plans/test-cases/duplicate` | 本地常规写 | `server/src/routes/plans.ts:1286` |
| POST | `/api/plans/test-cases/export` | 文件/重 IO | `server/src/routes/plans.ts:1353` |
| POST | `/api/plans/test-cases/import-draft` | 文件/重 IO | `server/src/routes/plans.ts:1298` |
| GET | `/api/plans/test-cases/meta` | 本地常规读 | `server/src/routes/plans.ts:1223` |
| POST | `/api/plans/test-cases/reorder` | 本地常规写 | `server/src/routes/plans.ts:1276` |
| GET | `/api/plans/test-cases/stats` | 聚合/搜索读 | `server/src/routes/plans.ts:1229` |
| POST | `/api/plans/testcase-generate-stream` | 外部依赖/重编排 | `server/src/routes/index.ts:2997` |
| PUT | `/api/pool/limit` | 本地常规写 | `server/src/routes/index.ts:902` |
| GET | `/api/pool/status` | 本地常规读 | `server/src/routes/index.ts:899` |
| GET | `/api/projects/:id/burndown` | 聚合/搜索读 | `server/src/routes/iterations.ts:66` |
| GET | `/api/projects/:id/emptiness` | 本地常规读 | `server/src/routes/index.ts:239` |
| GET | `/api/projects/:id/export` | 文件/重 IO | `server/src/routes/index.ts:276` |
| GET | `/api/projects/:id/fields` | 本地常规读 | `server/src/routes/index.ts:1674` |
| POST | `/api/projects/:id/fields` | 本地常规写 | `server/src/routes/index.ts:1679` |
| GET | `/api/projects/:id/insights` | 聚合/搜索读 | `server/src/routes/index.ts:258` |
| GET | `/api/projects/:id/iterations` | 本地常规读 | `server/src/routes/iterations.ts:49` |
| POST | `/api/projects/:id/iterations` | 本地常规写 | `server/src/routes/iterations.ts:53` |
| GET | `/api/projects/name-duplicates` | 聚合/搜索读 | `server/src/routes/index.ts:224` |
| POST | `/api/projects/reorder` | 本地常规写 | `server/src/routes/index.ts:294` |
| POST | `/api/projects/workspace-create` | 本地常规写 | `server/src/routes/index.ts:525` |
| GET | `/api/projects/workspace-history` | 聚合/搜索读 | `server/src/routes/index.ts:432` |
| POST | `/api/prompts/:id/usage/reset` | 破坏性/一次性写 | `server/src/routes/index.ts:3927` |
| POST | `/api/prompts/reorder` | 本地常规写 | `server/src/routes/index.ts:1741` |
| POST | `/api/prompts/reorder/reset` | 破坏性/一次性写 | `server/src/routes/index.ts:1728` |
| GET | `/api/push/public-key` | 外部依赖/重编排 | `server/src/routes/index.ts:1225` |
| POST | `/api/push/subscribe` | 外部依赖/重编排 | `server/src/routes/index.ts:1228` |
| POST | `/api/push/test` | 外部依赖/重编排 | `server/src/routes/index.ts:1246` |
| POST | `/api/push/unsubscribe` | 外部依赖/重编排 | `server/src/routes/index.ts:1241` |
| DELETE | `/api/queues/:id` | 破坏性/一次性写 | `server/src/routes/index.ts:2601` |
| PATCH | `/api/queues/:id` | 本地常规写 | `server/src/routes/index.ts:2574` |
| DELETE | `/api/queues/:id/jobs/:jobId` | 破坏性/一次性写 | `server/src/routes/index.ts:2610` |
| POST | `/api/queues/:id/jobs/:jobId/adopt` | 本地常规写 | `server/src/routes/index.ts:2650` |
| POST | `/api/queues/:id/jobs/:jobId/retry` | 本地常规写 | `server/src/routes/index.ts:2668` |
| POST | `/api/queues/:id/jobs/:jobId/unadopt` | 本地常规写 | `server/src/routes/index.ts:2659` |
| POST | `/api/queues/:id/pause` | 本地常规写 | `server/src/routes/index.ts:2639` |
| POST | `/api/queues/:id/send` | 本地常规写 | `server/src/routes/index.ts:2619` |
| POST | `/api/queues/:id/submit` | 本地常规写 | `server/src/routes/index.ts:2629` |
| GET | `/api/queues/summary` | 聚合/搜索读 | `server/src/routes/index.ts:2550` |
| GET | `/api/recurring` | 外部依赖/重编排 | `server/src/routes/index.ts:927` |
| POST | `/api/recurring` | 外部依赖/重编排 | `server/src/routes/index.ts:928` |
| DELETE | `/api/recurring/:id` | 外部依赖/重编排 | `server/src/routes/index.ts:964` |
| PUT | `/api/recurring/:id` | 外部依赖/重编排 | `server/src/routes/index.ts:937` |
| POST | `/api/recurring/:id/run-now` | 外部依赖/重编排 | `server/src/routes/index.ts:948` |
| POST | `/api/recurring/preview` | 外部依赖/重编排 | `server/src/routes/index.ts:957` |
| POST | `/api/report/ai-download` | 外部依赖/重编排 | `server/src/routes/index.ts:3125` |
| POST | `/api/report/ai-generate` | 外部依赖/重编排 | `server/src/routes/index.ts:2811` |
| POST | `/api/report/ai-generate-stream` | 外部依赖/重编排 | `server/src/routes/index.ts:3063` |
| GET | `/api/report/ai-preflight` | 外部依赖/重编排 | `server/src/routes/index.ts:2790` |
| GET | `/api/report/ai-preview` | 外部依赖/重编排 | `server/src/routes/index.ts:3165` |
| GET | `/api/report/artifacts` | 文件/重 IO | `server/src/routes/index.ts:2774` |
| POST | `/api/report/material-timing/finish` | 文件/重 IO | `server/src/routes/materialTiming.ts:31` |
| POST | `/api/report/material-timing/start` | 文件/重 IO | `server/src/routes/materialTiming.ts:23` |
| GET | `/api/report/material-timing/stats` | 文件/重 IO | `server/src/routes/materialTiming.ts:42` |
| POST | `/api/report/templates` | 文件/重 IO | `server/src/routes/index.ts:3182` |
| DELETE | `/api/report/templates/:id` | 文件/重 IO | `server/src/routes/index.ts:3194` |
| POST | `/api/req-entries/reorder` | 本地常规写 | `server/src/routes/index.ts:1705` |
| GET | `/api/run-risk/approvals` | 本地常规读 | `server/src/routes/index.ts:1123` |
| GET | `/api/run-risk/approvals/:id` | 本地常规读 | `server/src/routes/index.ts:1138` |
| POST | `/api/run-risk/approvals/:id/decision` | 破坏性/一次性写 | `server/src/routes/index.ts:1147` |
| GET | `/api/run-risk/audit` | 聚合/搜索读 | `server/src/routes/index.ts:1176` |
| POST | `/api/run-risk/gate` | 本地常规写 | `server/src/routes/index.ts:1159` |
| GET | `/api/run-risk/policy/:projectId` | 本地常规读 | `server/src/routes/index.ts:1105` |
| PUT | `/api/run-risk/policy/:projectId` | 本地常规写 | `server/src/routes/index.ts:1110` |
| GET | `/api/runs` | 本地常规读 | `server/src/routes/index.ts:1006` |
| GET | `/api/runs/:id` | 本地常规读 | `server/src/routes/index.ts:1079` |
| GET | `/api/runs/:id/steps` | 本地常规读 | `server/src/routes/index.ts:1043` |
| POST | `/api/runs/legacy-map` | 本地常规写 | `server/src/routes/index.ts:1032` |
| GET | `/api/runtime/running-tasks` | 本地常规读 | `server/src/routes/index.ts:3343` |
| POST | `/api/runtime/running-tasks/cleanup` | 破坏性/一次性写 | `server/src/routes/index.ts:3359` |
| GET | `/api/saved-views/` | 本地常规读 | `server/src/routes/savedViews.ts:21` |
| POST | `/api/saved-views/` | 本地常规写 | `server/src/routes/savedViews.ts:29` |
| DELETE | `/api/saved-views/:id` | 破坏性/一次性写 | `server/src/routes/savedViews.ts:49` |
| PATCH | `/api/saved-views/:id` | 本地常规写 | `server/src/routes/savedViews.ts:36` |
| POST | `/api/saved-views/:id/copy` | 本地常规写 | `server/src/routes/savedViews.ts:42` |
| GET | `/api/search` | 聚合/搜索读 | `server/src/routes/index.ts:976` |
| GET | `/api/settings/ai-summary-inbox` | 外部依赖/重编排 | `server/src/routes/index.ts:4027` |
| POST | `/api/settings/ai-summary-inbox` | 外部依赖/重编排 | `server/src/routes/index.ts:4030` |
| GET | `/api/settings/jenkins` | 外部依赖/重编排 | `server/src/routes/jenkinsSettings.ts:34` |
| PUT | `/api/settings/jenkins` | 外部依赖/重编排 | `server/src/routes/jenkinsSettings.ts:42` |
| GET | `/api/settings/jenkins/audit` | 外部依赖/重编排 | `server/src/routes/jenkinsSettings.ts:74` |
| POST | `/api/settings/jenkins/reveal` | 外部依赖/重编排 | `server/src/routes/jenkinsSettings.ts:58` |
| POST | `/api/settings/jenkins/test` | 外部依赖/重编排 | `server/src/routes/jenkinsSettings.ts:50` |
| POST | `/api/settings/jenkins/token/clear` | 外部依赖/重编排 | `server/src/routes/jenkinsSettings.ts:66` |
| GET | `/api/settings/perf` | 本地常规读 | `server/src/routes/perfSettings.ts:23` |
| PUT | `/api/settings/perf` | 本地常规写 | `server/src/routes/perfSettings.ts:33` |
| GET | `/api/settings/queue-auto-complete` | 本地常规读 | `server/src/routes/index.ts:4037` |
| POST | `/api/settings/queue-auto-complete` | 本地常规写 | `server/src/routes/index.ts:4040` |
| GET | `/api/settings/queue-web-search` | 聚合/搜索读 | `server/src/routes/index.ts:4047` |
| POST | `/api/settings/queue-web-search` | 本地常规写 | `server/src/routes/index.ts:4050` |
| GET | `/api/settings/sonar` | 外部依赖/重编排 | `server/src/routes/sonarSettings.ts:34` |
| PUT | `/api/settings/sonar` | 外部依赖/重编排 | `server/src/routes/sonarSettings.ts:42` |
| GET | `/api/settings/sonar/audit` | 外部依赖/重编排 | `server/src/routes/sonarSettings.ts:58` |
| POST | `/api/settings/sonar/projects` | 外部依赖/重编排 | `server/src/routes/sonarSettings.ts:72` |
| POST | `/api/settings/sonar/reveal` | 外部依赖/重编排 | `server/src/routes/sonarSettings.ts:50` |
| POST | `/api/settings/sonar/test` | 外部依赖/重编排 | `server/src/routes/sonarSettings.ts:63` |
| POST | `/api/sonar/scan` | 外部依赖/重编排 | `server/src/routes/sonarScan.ts:155` |
| GET | `/api/sonar/scan/env` | 外部依赖/重编排 | `server/src/routes/sonarScan.ts:93` |
| GET | `/api/sonar/scan/job` | 外部依赖/重编排 | `server/src/routes/sonarScan.ts:122` |
| GET | `/api/sonar/scan/running` | 外部依赖/重编排 | `server/src/routes/sonarScan.ts:117` |
| POST | `/api/sonar/scan/stop` | 外部依赖/重编排 | `server/src/routes/sonarScan.ts:203` |
| GET | `/api/stats/dashboard` | 聚合/搜索读 | `server/src/routes/index.ts:693` |
| GET | `/api/stats/today` | 聚合/搜索读 | `server/src/routes/index.ts:687` |
| GET | `/api/stats/weekly` | 聚合/搜索读 | `server/src/routes/index.ts:792` |
| GET | `/api/supervisor/config` | 本地常规读 | `server/src/routes/supervisor.ts:67` |
| POST | `/api/supervisor/config` | 本地常规写 | `server/src/routes/supervisor.ts:144` |
| GET | `/api/supervisor/runs` | 本地常规读 | `server/src/routes/supervisor.ts:57` |
| GET | `/api/supervisor/status` | 本地常规读 | `server/src/routes/supervisor.ts:48` |
| GET | `/api/task-tags` | 本地常规读 | `server/src/routes/index.ts:1561` |
| POST | `/api/tasks/:id/ai-summary` | 外部依赖/重编排 | `server/src/routes/index.ts:2315` |
| GET | `/api/tasks/:id/blocked-by` | 本地常规读 | `server/src/routes/index.ts:1656` |
| POST | `/api/tasks/:id/blocked-by` | 本地常规写 | `server/src/routes/index.ts:1661` |
| DELETE | `/api/tasks/:id/blocked-by/:blockerId` | 破坏性/一次性写 | `server/src/routes/index.ts:1667` |
| GET | `/api/tasks/:id/field-values` | 本地常规读 | `server/src/routes/index.ts:1695` |
| PUT | `/api/tasks/:id/field-values` | 本地常规写 | `server/src/routes/index.ts:1699` |
| GET | `/api/tasks/:id/git` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:136` |
| GET | `/api/tasks/:id/git/:sha/files` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:150` |
| GET | `/api/tasks/:id/git/links` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:165` |
| POST | `/api/tasks/:id/git/links` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:171` |
| DELETE | `/api/tasks/:id/git/links/:sha` | 外部依赖/重编排 | `server/src/routes/gitLinks.ts:182` |
| POST | `/api/tasks/:id/images` | 文件/重 IO | `server/src/routes/index.ts:2360` |
| POST | `/api/tasks/:id/ruling` | 本地常规写 | `server/src/routes/index.ts:2338` |
| POST | `/api/tasks/:id/ruling-mark` | 本地常规写 | `server/src/routes/index.ts:2329` |
| GET | `/api/tasks/:id/ruling-options` | 本地常规读 | `server/src/routes/index.ts:2350` |
| POST | `/api/tasks/:id/shelve` | 本地常规写 | `server/src/routes/index.ts:1646` |
| GET | `/api/tasks/:id/tags` | 本地常规读 | `server/src/routes/index.ts:1578` |
| PUT | `/api/tasks/:id/tags` | 本地常规写 | `server/src/routes/index.ts:1587` |
| GET | `/api/tasks/by-no/:taskNo/result-history` | 聚合/搜索读 | `server/src/routes/index.ts:909` |
| POST | `/api/tasks/by-no/:taskNo/result-rollback` | 破坏性/一次性写 | `server/src/routes/index.ts:914` |
| POST | `/api/tasks/by-no/:taskNo/retry` | 本地常规写 | `server/src/routes/index.ts:1462` |
| GET | `/api/tasks/change-sig` | 本地常规读 | `server/src/routes/index.ts:1403` |
| POST | `/api/tasks/classify` | 外部依赖/重编排 | `server/src/routes/index.ts:3370` |
| POST | `/api/tasks/classify-batch` | 外部依赖/重编排 | `server/src/routes/index.ts:3386` |
| POST | `/api/tasks/classify-suggest` | 外部依赖/重编排 | `server/src/routes/taskSuggest.ts:16` |
| POST | `/api/tasks/classify-suggest/feedback` | 外部依赖/重编排 | `server/src/routes/taskSuggest.ts:55` |
| POST | `/api/tasks/export` | 文件/重 IO | `server/src/routes/index.ts:1210` |
| POST | `/api/tasks/import-json/confirm` | 文件/重 IO | `server/src/routes/index.ts:2128` |
| POST | `/api/tasks/import-json/preview` | 文件/重 IO | `server/src/routes/index.ts:2091` |
| GET | `/api/tasks/search` | 聚合/搜索读 | `server/src/routes/index.ts:1417` |
| GET | `/api/templates/` | 文件/重 IO | `server/src/routes/templates.ts:20` |
| POST | `/api/templates/` | 文件/重 IO | `server/src/routes/templates.ts:49` |
| DELETE | `/api/templates/:id` | 文件/重 IO | `server/src/routes/templates.ts:57` |
| GET | `/api/templates/:id` | 文件/重 IO | `server/src/routes/templates.ts:45` |
| PATCH | `/api/templates/:id` | 文件/重 IO | `server/src/routes/templates.ts:53` |
| POST | `/api/templates/:id/instantiate` | 文件/重 IO | `server/src/routes/templates.ts:61` |
| GET | `/api/templates/instances` | 文件/重 IO | `server/src/routes/templates.ts:29` |
| GET | `/api/templates/instances/:instanceId` | 文件/重 IO | `server/src/routes/templates.ts:41` |
| POST | `/api/templates/instances/:instanceId/undo` | 文件/重 IO | `server/src/routes/templates.ts:37` |
| POST | `/api/test/agent/claim` | 本地常规写 | `server/src/routes/test.ts:960` |
| GET | `/api/test/agent/context` | 本地常规读 | `server/src/routes/test.ts:947` |
| POST | `/api/test/agent/evidence` | 文件/重 IO | `server/src/routes/test.ts:1090` |
| POST | `/api/test/agent/finish` | 本地常规写 | `server/src/routes/test.ts:1106` |
| GET | `/api/test/agent/ready` | 本地常规读 | `server/src/routes/test.ts:933` |
| POST | `/api/test/agent/report` | 文件/重 IO | `server/src/routes/test.ts:1125` |
| GET | `/api/test/agent/runs/:runId/timeline` | 聚合/搜索读 | `server/src/routes/test.ts:1066` |
| POST | `/api/test/agent/steps` | 本地常规写 | `server/src/routes/test.ts:1073` |
| GET | `/api/test/archive-batches` | 本地常规读 | `server/src/routes/test.ts:915` |
| DELETE | `/api/test/archive-batches/:id` | 破坏性/一次性写 | `server/src/routes/test.ts:1260` |
| GET | `/api/test/archive-batches/:id/preview` | 本地常规读 | `server/src/routes/test.ts:1251` |
| GET | `/api/test/audits` | 聚合/搜索读 | `server/src/routes/test.ts:731` |
| GET | `/api/test/budget` | 本地常规读 | `server/src/routes/test.ts:751` |
| PUT | `/api/test/budget` | 本地常规写 | `server/src/routes/test.ts:762` |
| GET | `/api/test/drafts` | 本地常规读 | `server/src/routes/test.ts:548` |
| POST | `/api/test/drafts` | 本地常规写 | `server/src/routes/test.ts:423` |
| GET | `/api/test/drafts/:id` | 本地常规读 | `server/src/routes/test.ts:567` |
| PATCH | `/api/test/drafts/:id` | 本地常规写 | `server/src/routes/test.ts:576` |
| POST | `/api/test/drafts/:id/confirm` | 破坏性/一次性写 | `server/src/routes/test.ts:632` |
| GET | `/api/test/drafts/:id/export` | 文件/重 IO | `server/src/routes/test.ts:494` |
| POST | `/api/test/drafts/:id/items/batch` | 本地常规写 | `server/src/routes/test.ts:613` |
| GET | `/api/test/drafts/:id/preflight` | 本地常规读 | `server/src/routes/test.ts:603` |
| GET | `/api/test/evidence/:id/file` | 文件/重 IO | `server/src/routes/test.ts:977` |
| GET | `/api/test/incremental/stats` | 聚合/搜索读 | `server/src/routes/test.ts:469` |
| PATCH | `/api/test/issues/:issueId` | 本地常规写 | `server/src/routes/test.ts:875` |
| GET | `/api/test/issues/:issueId/regression-draft` | 本地常规读 | `server/src/routes/test.ts:891` |
| POST | `/api/test/issues/:issueId/regression-draft` | 本地常规写 | `server/src/routes/test.ts:898` |
| GET | `/api/test/maps` | 本地常规读 | `server/src/routes/test.ts:268` |
| GET | `/api/test/maps/:id` | 本地常规读 | `server/src/routes/test.ts:281` |
| GET | `/api/test/maps/:id/diff/:baseId` | 聚合/搜索读 | `server/src/routes/test.ts:356` |
| GET | `/api/test/maps/:id/export` | 文件/重 IO | `server/src/routes/test.ts:480` |
| POST | `/api/test/maps/:id/incremental/analyze` | 本地常规写 | `server/src/routes/test.ts:447` |
| GET | `/api/test/maps/:id/nodes` | 本地常规读 | `server/src/routes/test.ts:294` |
| POST | `/api/test/maps/:id/publish` | 本地常规写 | `server/src/routes/test.ts:343` |
| POST | `/api/test/maps/:id/reanalyze` | 本地常规写 | `server/src/routes/test.ts:324` |
| POST | `/api/test/maps/:mapId/nodes` | 本地常规写 | `server/src/routes/test.ts:390` |
| PATCH | `/api/test/maps/:mapId/nodes/:nodeId` | 本地常规写 | `server/src/routes/test.ts:369` |
| GET | `/api/test/maps/:mapId/tombstones` | 本地常规读 | `server/src/routes/test.ts:409` |
| POST | `/api/test/maps/analyze` | 本地常规写 | `server/src/routes/test.ts:200` |
| GET | `/api/test/maps/analyze/:jobId` | 本地常规读 | `server/src/routes/test.ts:256` |
| GET | `/api/test/maps/analyze/:jobId/stream` | SSE/MCP 长连接 | `server/src/routes/test.ts:223` |
| GET | `/api/test/notifications` | 本地常规读 | `server/src/routes/test.ts:714` |
| GET | `/api/test/overview` | 本地常规读 | `server/src/routes/test.ts:671` |
| GET | `/api/test/performance/baselines` | 本地常规读 | `server/src/routes/test.ts:1196` |
| DELETE | `/api/test/performance/baselines/:scenarioId` | 破坏性/一次性写 | `server/src/routes/test.ts:1210` |
| POST | `/api/test/performance/maps` | 本地常规写 | `server/src/routes/test.ts:1148` |
| POST | `/api/test/performance/maps/:id/publish` | 本地常规写 | `server/src/routes/test.ts:1169` |
| GET | `/api/test/performance/maps/:id/validate` | 本地常规读 | `server/src/routes/test.ts:1162` |
| GET | `/api/test/performance/scenarios` | 本地常规读 | `server/src/routes/test.ts:1183` |
| POST | `/api/test/performance/scenarios` | 本地常规写 | `server/src/routes/test.ts:1224` |
| POST | `/api/test/performance/scenarios/:id/create-task` | 本地常规写 | `server/src/routes/test.ts:1245` |
| POST | `/api/test/performance/scenarios/:id/publish` | 本地常规写 | `server/src/routes/test.ts:1236` |
| POST | `/api/test/performance/scenarios/validate` | 本地常规写 | `server/src/routes/test.ts:1176` |
| GET | `/api/test/project-assets/:projectId` | 本地常规读 | `server/src/routes/test.ts:906` |
| GET | `/api/test/reports/:id` | 文件/重 IO | `server/src/routes/test.ts:1034` |
| GET | `/api/test/reports/:id/content` | 文件/重 IO | `server/src/routes/test.ts:1044` |
| GET | `/api/test/reports/:id/download` | 文件/重 IO | `server/src/routes/test.ts:1054` |
| POST | `/api/test/reports/:id/retry` | 文件/重 IO | `server/src/routes/test.ts:1015` |
| GET | `/api/test/runs` | 本地常规读 | `server/src/routes/test.ts:651` |
| POST | `/api/test/runs/:runId/abort` | 破坏性/一次性写 | `server/src/routes/test.ts:827` |
| POST | `/api/test/runs/:runId/finish` | 本地常规写 | `server/src/routes/test.ts:796` |
| POST | `/api/test/runs/:runId/issues` | 本地常规写 | `server/src/routes/test.ts:855` |
| POST | `/api/test/runs/:runId/mark-passed` | 本地常规写 | `server/src/routes/test.ts:845` |
| POST | `/api/test/runs/:runId/redispatch` | 本地常规写 | `server/src/routes/test.ts:836` |
| GET | `/api/test/runs/:runId/reports` | 文件/重 IO | `server/src/routes/test.ts:997` |
| POST | `/api/test/runs/:runId/reports` | 文件/重 IO | `server/src/routes/test.ts:1004` |
| GET | `/api/test/runs/:runId/reports/export` | 文件/重 IO | `server/src/routes/test.ts:1023` |
| GET | `/api/test/runs/:runId/timeline` | 聚合/搜索读 | `server/src/routes/test.ts:989` |
| GET | `/api/test/scopes` | 本地常规读 | `server/src/routes/test.ts:506` |
| GET | `/api/test/scopes/resolve` | 本地常规读 | `server/src/routes/test.ts:516` |
| GET | `/api/test/settings/rbac` | 本地常规读 | `server/src/routes/test.ts:773` |
| PUT | `/api/test/settings/rbac` | 本地常规写 | `server/src/routes/test.ts:777` |
| GET | `/api/test/task-templates` | 本地常规读 | `server/src/routes/test.ts:532` |
| POST | `/api/test/task-templates/:key/render` | 本地常规写 | `server/src/routes/test.ts:537` |
| GET | `/api/test/tasks/:taskNo/monitor` | 本地常规读 | `server/src/routes/test.ts:705` |
| GET | `/api/test/weekly-report` | 聚合/搜索读 | `server/src/routes/test.ts:687` |
| GET | `/api/tokens` | 本地常规读 | `server/src/routes/index.ts:1256` |
| POST | `/api/tokens` | 本地常规写 | `server/src/routes/index.ts:1257` |
| DELETE | `/api/tokens/:id` | 破坏性/一次性写 | `server/src/routes/index.ts:1281` |
| PUT | `/api/tokens/:id` | 本地常规写 | `server/src/routes/index.ts:1265` |
| POST | `/api/tunnel/cloudflare/create` | 外部依赖/重编排 | `server/src/routes/tunnel.ts:244` |
| POST | `/api/tunnel/cloudflare/login` | 外部依赖/重编排 | `server/src/routes/tunnel.ts:219` |
| POST | `/api/tunnel/cloudflare/route-dns` | 外部依赖/重编排 | `server/src/routes/tunnel.ts:267` |
| POST | `/api/tunnel/config` | 外部依赖/重编排 | `server/src/routes/tunnel.ts:203` |
| POST | `/api/tunnel/reset-token` | 外部依赖/重编排 | `server/src/routes/tunnel.ts:198` |
| POST | `/api/tunnel/start` | 外部依赖/重编排 | `server/src/routes/tunnel.ts:116` |
| POST | `/api/tunnel/stop` | 外部依赖/重编排 | `server/src/routes/tunnel.ts:168` |
| POST | `/api/update/check` | 外部依赖/重编排 | `server/src/routes/index.ts:4167` |
| POST | `/api/update/test` | 外部依赖/重编排 | `server/src/routes/index.ts:4159` |
| GET | `/api/webhooks/` | 外部依赖/重编排 | `server/src/routes/webhooks.ts:19` |
| POST | `/api/webhooks/` | 外部依赖/重编排 | `server/src/routes/webhooks.ts:23` |
| DELETE | `/api/webhooks/:id` | 外部依赖/重编排 | `server/src/routes/webhooks.ts:49` |
| PATCH | `/api/webhooks/:id` | 外部依赖/重编排 | `server/src/routes/webhooks.ts:36` |
| GET | `/api/webhooks/:id/deliveries` | 外部依赖/重编排 | `server/src/routes/webhooks.ts:53` |
| POST | `/api/webhooks/:id/test` | 外部依赖/重编排 | `server/src/routes/webhooks.ts:57` |
| POST | `/api/workspace/ask` | 外部依赖/重编排 | `server/src/routes/index.ts:492` |
| POST | `/api/workspace/ask/citation-click` | 外部依赖/重编排 | `server/src/routes/index.ts:501` |
| POST | `/api/workspace/ask/feedback` | 外部依赖/重编排 | `server/src/routes/index.ts:509` |
| GET | `/api/workspace/ask/stats` | 外部依赖/重编排 | `server/src/routes/index.ts:518` |
| GET | `/api/workspace/file` | 文件/重 IO | `server/src/routes/index.ts:469` |
| GET | `/api/workspace/search` | 聚合/搜索读 | `server/src/routes/index.ts:452` |
| GET | `/api/workspace/symbols` | 本地常规读 | `server/src/routes/index.ts:485` |
| POST | `/api/workspace/symbols/refresh` | 本地常规写 | `server/src/routes/index.ts:477` |

## 全量清单

| 方法 | 路径 | 分类 | 覆盖 | 测试条目 | 源码 |
|---|---|---|---|---|---|
| POST | `/api/ai/beautify` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2709` |
| POST | `/api/ai/chat` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3204` |
| POST | `/api/ai/clean-tasks` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3588` |
| GET | `/api/ai/coverage` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3683` |
| POST | `/api/ai/generalize-to-req` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3485` |
| POST | `/api/ai/optimize` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3407` |
| POST | `/api/ai/organize` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2683` |
| POST | `/api/ai/polish` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2721` |
| GET | `/api/ai/readiness` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2409` |
| GET | `/api/ai/routing/attribution` | 外部依赖/重编排 | 否 | - | `server/src/routes/modelRouting.ts:114` |
| GET | `/api/ai/routing/attribution.csv` | 外部依赖/重编排 | 否 | - | `server/src/routes/modelRouting.ts:123` |
| GET | `/api/ai/routing/budgets/:projectId` | 外部依赖/重编排 | 否 | - | `server/src/routes/modelRouting.ts:49` |
| PUT | `/api/ai/routing/budgets/:projectId` | 外部依赖/重编排 | 否 | - | `server/src/routes/modelRouting.ts:57` |
| GET | `/api/ai/routing/decisions` | 外部依赖/重编排 | 否 | - | `server/src/routes/modelRouting.ts:104` |
| GET | `/api/ai/routing/profiles` | 外部依赖/重编排 | 否 | - | `server/src/routes/modelRouting.ts:32` |
| PUT | `/api/ai/routing/profiles/:toolId` | 外部依赖/重编排 | 否 | - | `server/src/routes/modelRouting.ts:40` |
| POST | `/api/ai/routing/route` | 外部依赖/重编排 | 否 | - | `server/src/routes/modelRouting.ts:68` |
| POST | `/api/ai/simplify` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2695` |
| PUT | `/api/ai/suggestions/enabled` | 外部依赖/重编排 | 否 | - | `server/src/routes/taskSuggest.ts:70` |
| GET | `/api/ai/suggestions/stats` | 外部依赖/重编排 | 否 | - | `server/src/routes/taskSuggest.ts:64` |
| GET | `/api/ai/usage` | 外部依赖/重编排 | 是 | ai_usage; ai_usage_90d | `server/src/routes/index.ts:3637` |
| GET | `/api/aitools` | 外部依赖/重编排 | 是 | aitools; aitools | `server/src/routes/index.ts:2394` |
| POST | `/api/aitools` | 外部依赖/重编排 | 是 | create_aitool | `server/src/routes/index.ts:2455` |
| DELETE | `/api/aitools/:id` | 外部依赖/重编排 | 是 | aitool_delete | `server/src/routes/index.ts:2484` |
| PATCH | `/api/aitools/:id` | 外部依赖/重编排 | 是 | patch_aitool | `server/src/routes/index.ts:2463` |
| GET | `/api/aitools/:id/api-key` | 外部依赖/重编排 | 是 | aitools_apikey | `server/src/routes/index.ts:2517` |
| POST | `/api/aitools/:id/archive` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2472` |
| POST | `/api/aitools/:id/models` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2508` |
| POST | `/api/aitools/:id/probe` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2499` |
| POST | `/api/aitools/:id/restore` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2476` |
| POST | `/api/aitools/:id/set-default` | 外部依赖/重编排 | 是 | set_default_tool | `server/src/routes/index.ts:2530` |
| POST | `/api/aitools/:id/test` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2489` |
| GET | `/api/aitools/archived` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2480` |
| GET | `/api/aitools/defaults` | 外部依赖/重编排 | 是 | aitools_defaults | `server/src/routes/index.ts:2526` |
| POST | `/api/aitools/models` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2447` |
| GET | `/api/aitools/providers` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2400` |
| POST | `/api/aitools/reorder` | 外部依赖/重编排 | 是 | reorder_aitools | `server/src/routes/index.ts:2415` |
| POST | `/api/aitools/test` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2438` |
| GET | `/api/aitools/types` | 外部依赖/重编排 | 是 | aitools_types | `server/src/routes/index.ts:2404` |
| DELETE | `/api/archive` | 破坏性/一次性写 | 是 | archive_delete | `server/src/routes/index.ts:3717` |
| POST | `/api/archive` | 本地常规写 | 是 | archive_task | `server/src/routes/index.ts:3705` |
| POST | `/api/archive/restore` | 破坏性/一次性写 | 是 | restore_task | `server/src/routes/index.ts:3711` |
| GET | `/api/backups` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:811` |
| DELETE | `/api/backups/:name` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:828` |
| POST | `/api/backups/now` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:814` |
| POST | `/api/backups/restore` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:819` |
| DELETE | `/api/console-jobs` | 外部依赖/重编排 | 是 | console_jobs_clear | `server/src/routes/index.ts:3335` |
| GET | `/api/console-jobs` | 外部依赖/重编排 | 是 | console_jobs; console_jobs | `server/src/routes/index.ts:3308` |
| POST | `/api/console-jobs` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3274` |
| DELETE | `/api/console-jobs/:id` | 外部依赖/重编排 | 是 | console_job_delete | `server/src/routes/index.ts:3329` |
| POST | `/api/console-jobs/:id/restart` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3312` |
| POST | `/api/console-jobs/:id/stop` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3323` |
| GET | `/api/dbadmin/tables` | 本地常规读 | 是 | db_tables | `server/src/routes/dbadmin.ts:33` |
| POST | `/api/dbadmin/tables/:table/batch-delete` | 本地常规写 | 是 | db_batch_delete | `server/src/routes/dbadmin.ts:60` |
| GET | `/api/dbadmin/tables/:table/export` | 文件/重 IO | 是 | db_export | `server/src/routes/dbadmin.ts:77` |
| POST | `/api/dbadmin/tables/:table/import` | 文件/重 IO | 否 | - | `server/src/routes/dbadmin.ts:68` |
| GET | `/api/dbadmin/tables/:table/rows` | 本地常规读 | 是 | db_rows; db_rows | `server/src/routes/dbadmin.ts:38` |
| POST | `/api/dbadmin/tables/:table/rows` | 本地常规写 | 是 | db_insert_row | `server/src/routes/dbadmin.ts:49` |
| DELETE | `/api/dbadmin/tables/:table/rows/:pk` | 破坏性/一次性写 | 否 | - | `server/src/routes/dbadmin.ts:55` |
| PATCH | `/api/dbadmin/tables/:table/rows/:pk` | 本地常规写 | 是 | db_patch_row | `server/src/routes/dbadmin.ts:51` |
| GET | `/api/dbadmin/tables/:table/schema` | 本地常规读 | 是 | db_schema | `server/src/routes/dbadmin.ts:35` |
| GET | `/api/dispatch/attempts` | 外部依赖/重编排 | 否 | - | `server/src/routes/dispatch.ts:191` |
| POST | `/api/dispatch/auto/run` | 外部依赖/重编排 | 否 | - | `server/src/routes/dispatch.ts:119` |
| GET | `/api/dispatch/candidates` | 外部依赖/重编排 | 否 | - | `server/src/routes/dispatch.ts:109` |
| GET | `/api/dispatch/config` | 外部依赖/重编排 | 否 | - | `server/src/routes/dispatch.ts:86` |
| PUT | `/api/dispatch/config` | 外部依赖/重编排 | 否 | - | `server/src/routes/dispatch.ts:94` |
| GET | `/api/dispatch/status` | 外部依赖/重编排 | 否 | - | `server/src/routes/dispatch.ts:27` |
| POST | `/api/dispatch/task` | 外部依赖/重编排 | 否 | - | `server/src/routes/dispatch.ts:56` |
| POST | `/api/dispatch/test` | 外部依赖/重编排 | 否 | - | `server/src/routes/dispatch.ts:130` |
| GET | `/api/estimates/` | 本地常规读 | 否 | - | `server/src/routes/estimates.ts:586` |
| DELETE | `/api/estimates/:planId` | 破坏性/一次性写 | 否 | - | `server/src/routes/estimates.ts:928` |
| PATCH | `/api/estimates/:planId` | 本地常规写 | 否 | - | `server/src/routes/estimates.ts:900` |
| POST | `/api/estimates/batch` | 本地常规写 | 否 | - | `server/src/routes/estimates.ts:356` |
| POST | `/api/estimates/derive` | 本地常规写 | 否 | - | `server/src/routes/estimates.ts:333` |
| GET | `/api/estimates/detach` | 本地常规读 | 否 | - | `server/src/routes/estimates.ts:388` |
| POST | `/api/estimates/detach/cleanup` | 破坏性/一次性写 | 否 | - | `server/src/routes/estimates.ts:395` |
| GET | `/api/estimates/export-pdf` | 文件/重 IO | 否 | - | `server/src/routes/estimates.ts:883` |
| GET | `/api/estimates/export-xlsx` | 文件/重 IO | 否 | - | `server/src/routes/estimates.ts:861` |
| GET | `/api/estimates/meta` | 本地常规读 | 否 | - | `server/src/routes/estimates.ts:151` |
| GET | `/api/estimates/params` | 本地常规读 | 否 | - | `server/src/routes/estimates.ts:174` |
| PUT | `/api/estimates/params` | 本地常规写 | 否 | - | `server/src/routes/estimates.ts:193` |
| GET | `/api/estimates/snapshots` | 本地常规读 | 否 | - | `server/src/routes/estimates.ts:257` |
| POST | `/api/estimates/what-if` | 本地常规写 | 否 | - | `server/src/routes/estimates.ts:423` |
| GET | `/api/events` | SSE/MCP 长连接 | 否 | - | `server/src/index.ts:184` |
| GET | `/api/events/by-task/:taskId` | 本地常规读 | 否 | - | `server/src/routes/index.ts:870` |
| POST | `/api/events/purge` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:891` |
| GET | `/api/events/recent` | 本地常规读 | 否 | - | `server/src/routes/index.ts:850` |
| GET | `/api/events/retention` | 本地常规读 | 否 | - | `server/src/routes/index.ts:876` |
| PUT | `/api/events/retention` | 本地常规写 | 否 | - | `server/src/routes/index.ts:879` |
| GET | `/api/events/unread` | 本地常规读 | 否 | - | `server/src/routes/index.ts:863` |
| GET | `/api/exec-sessions` | 本地常规读 | 否 | - | `server/src/routes/index.ts:991` |
| GET | `/api/exec-sessions/:id` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1197` |
| POST | `/api/exec-sessions/:id/redispatch` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1204` |
| GET | `/api/exec-sessions/digest` | 本地常规读 | 否 | - | `server/src/routes/index.ts:998` |
| PATCH | `/api/fields/:id` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1683` |
| POST | `/api/fields/:id/archive` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1687` |
| POST | `/api/fields/:id/restore` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:1691` |
| GET | `/api/fs/dirs` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:549` |
| POST | `/api/git-extract` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitExtract.ts:107` |
| GET | `/api/git-extract/download` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitExtract.ts:161` |
| POST | `/api/git-extract/plan` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitExtract.ts:80` |
| POST | `/api/git-extract/stop` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitExtract.ts:152` |
| POST | `/api/git/ai-link-suggest` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:260` |
| POST | `/api/git/commit-files` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:223` |
| POST | `/api/git/commit-summaries` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:46` |
| GET | `/api/git/done-task-commits` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:103` |
| GET | `/api/git/log` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:195` |
| GET | `/api/git/repos` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:245` |
| GET | `/api/health` | 本地常规读 | 是 | health; health | `server/src/routes/index.ts:134` |
| GET | `/api/history/list` | 聚合/搜索读 | 否 | - | `server/src/routes/history.ts:54` |
| POST | `/api/history/restore` | 破坏性/一次性写 | 否 | - | `server/src/routes/history.ts:137` |
| POST | `/api/history/restore-archived` | 破坏性/一次性写 | 否 | - | `server/src/routes/history.ts:197` |
| GET | `/api/history/summary` | 聚合/搜索读 | 否 | - | `server/src/routes/history.ts:29` |
| POST | `/api/history/to-archive` | 本地常规写 | 否 | - | `server/src/routes/history.ts:168` |
| POST | `/api/history/transfer` | 本地常规写 | 否 | - | `server/src/routes/history.ts:114` |
| DELETE | `/api/images/:id` | 文件/重 IO | 是 | image_delete | `server/src/routes/index.ts:2388` |
| GET | `/api/images/:id` | 文件/重 IO | 是 | image_by_id | `server/src/routes/index.ts:2379` |
| GET | `/api/inbox` | 本地常规读 | 否 | - | `server/src/routes/index.ts:610` |
| GET | `/api/inbox/:id/audit` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:675` |
| POST | `/api/inbox/:id/claim` | 本地常规写 | 否 | - | `server/src/routes/index.ts:643` |
| POST | `/api/inbox/:id/convert` | 本地常规写 | 否 | - | `server/src/routes/index.ts:668` |
| POST | `/api/inbox/:id/force-unclaim` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:652` |
| POST | `/api/inbox/:id/ignore` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:664` |
| POST | `/api/inbox/:id/reopen` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:660` |
| POST | `/api/inbox/:id/unclaim` | 本地常规写 | 否 | - | `server/src/routes/index.ts:647` |
| POST | `/api/inbox/read` | 本地常规写 | 否 | - | `server/src/routes/index.ts:632` |
| GET | `/api/inbox/summary` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:602` |
| DELETE | `/api/iterations/:id` | 破坏性/一次性写 | 否 | - | `server/src/routes/iterations.ts:91` |
| GET | `/api/iterations/:id` | 本地常规读 | 否 | - | `server/src/routes/iterations.ts:72` |
| PUT | `/api/iterations/:id` | 本地常规写 | 否 | - | `server/src/routes/iterations.ts:78` |
| POST | `/api/iterations/:id/archive` | 本地常规写 | 否 | - | `server/src/routes/iterations.ts:95` |
| POST | `/api/iterations/:id/attach` | 本地常规写 | 否 | - | `server/src/routes/iterations.ts:98` |
| GET | `/api/iterations/:id/burndown` | 聚合/搜索读 | 否 | - | `server/src/routes/iterations.ts:108` |
| POST | `/api/iterations/:id/detach` | 本地常规写 | 否 | - | `server/src/routes/iterations.ts:104` |
| GET | `/api/iterations/:id/events` | 本地常规读 | 否 | - | `server/src/routes/iterations.ts:110` |
| GET | `/api/iterations/:id/summary` | 聚合/搜索读 | 否 | - | `server/src/routes/iterations.ts:109` |
| POST | `/api/iterations/:id/unarchive` | 本地常规写 | 否 | - | `server/src/routes/iterations.ts:96` |
| GET | `/api/iterations/:id/weekly-card` | 聚合/搜索读 | 否 | - | `server/src/routes/iterations.ts:114` |
| POST | `/api/iterations/:id/weekly-card` | 本地常规写 | 否 | - | `server/src/routes/iterations.ts:115` |
| POST | `/api/iterations/backfill-weekly-cards` | 本地常规写 | 否 | - | `server/src/routes/iterations.ts:122` |
| GET | `/api/jenkins/audit` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:307` |
| GET | `/api/jenkins/builds` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:250` |
| GET | `/api/jenkins/builds/:id` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:272` |
| POST | `/api/jenkins/builds/:id/abort` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:302` |
| GET | `/api/jenkins/builds/:id/artifacts` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:281` |
| GET | `/api/jenkins/builds/:id/log` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:294` |
| POST | `/api/jenkins/builds/:id/poll` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:289` |
| GET | `/api/jenkins/jobs` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:150` |
| POST | `/api/jenkins/jobs` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:169` |
| DELETE | `/api/jenkins/jobs/:id` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:235` |
| GET | `/api/jenkins/jobs/:id` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:176` |
| PATCH | `/api/jenkins/jobs/:id` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:232` |
| PUT | `/api/jenkins/jobs/:id` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:230` |
| POST | `/api/jenkins/jobs/:id/build` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:270` |
| GET | `/api/jenkins/jobs/:id/builds` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:188` |
| POST | `/api/jenkins/jobs/:id/builds` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:268` |
| POST | `/api/jenkins/preview` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:120` |
| GET | `/api/jenkins/products/:id/repos` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:73` |
| GET | `/api/jenkins/suggest-dirs` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:102` |
| POST | `/api/jenkins/validate` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkins.ts:242` |
| GET | `/api/logs` | 文件/重 IO | 是 | logs | `server/src/routes/index.ts:140` |
| DELETE | `/api/mcp` | 破坏性/一次性写 | 否 | - | `server/src/mcp/http.ts:59` |
| GET | `/api/mcp` | SSE/MCP 长连接 | 否 | - | `server/src/mcp/http.ts:58` |
| POST | `/api/mcp` | 本地常规写 | 否 | - | `server/src/mcp/http.ts:57` |
| GET | `/api/memories/` | 本地常规读 | 否 | - | `server/src/routes/memories.ts:261` |
| POST | `/api/memories/` | 本地常规写 | 否 | - | `server/src/routes/memories.ts:294` |
| DELETE | `/api/memories/:id` | 破坏性/一次性写 | 否 | - | `server/src/routes/memories.ts:333` |
| PATCH | `/api/memories/:id` | 本地常规写 | 否 | - | `server/src/routes/memories.ts:317` |
| GET | `/api/memories/coverage` | 聚合/搜索读 | 否 | - | `server/src/routes/memories.ts:80` |
| GET | `/api/memories/coverage/recall` | 聚合/搜索读 | 否 | - | `server/src/routes/memories.ts:91` |
| GET | `/api/memories/coverage/suggestions` | 聚合/搜索读 | 否 | - | `server/src/routes/memories.ts:107` |
| GET | `/api/memories/graph` | 聚合/搜索读 | 否 | - | `server/src/routes/memories.ts:248` |
| GET | `/api/memories/pending` | 本地常规读 | 否 | - | `server/src/routes/memories.ts:205` |
| POST | `/api/memories/pending/:id/confirm` | 破坏性/一次性写 | 否 | - | `server/src/routes/memories.ts:218` |
| POST | `/api/memories/pending/:id/reject` | 本地常规写 | 否 | - | `server/src/routes/memories.ts:233` |
| GET | `/api/memories/product-tags` | 本地常规读 | 否 | - | `server/src/routes/memories.ts:48` |
| DELETE | `/api/memories/product-tags/:key` | 破坏性/一次性写 | 否 | - | `server/src/routes/memories.ts:161` |
| POST | `/api/memories/product-tags/:key/reattach` | 本地常规写 | 否 | - | `server/src/routes/memories.ts:167` |
| GET | `/api/memories/product-tags/orphans` | 本地常规读 | 否 | - | `server/src/routes/memories.ts:157` |
| POST | `/api/memories/product-tags/rename` | 本地常规写 | 否 | - | `server/src/routes/memories.ts:150` |
| GET | `/api/memories/projects` | 本地常规读 | 否 | - | `server/src/routes/memories.ts:175` |
| PATCH | `/api/memories/projects/:id` | 本地常规写 | 否 | - | `server/src/routes/memories.ts:188` |
| GET | `/api/memories/query` | 本地常规读 | 否 | - | `server/src/routes/memories.ts:346` |
| GET | `/api/memories/review-log` | 本地常规读 | 否 | - | `server/src/routes/memories.ts:65` |
| POST | `/api/memories/review-log` | 本地常规写 | 否 | - | `server/src/routes/memories.ts:53` |
| GET | `/api/memories/review-log/stats` | 聚合/搜索读 | 否 | - | `server/src/routes/memories.ts:75` |
| GET | `/api/memories/review-sample` | 本地常规读 | 否 | - | `server/src/routes/memories.ts:138` |
| GET | `/api/memories/similar` | 本地常规读 | 否 | - | `server/src/routes/memories.ts:121` |
| POST | `/api/merge/confirm` | 外部依赖/重编排 | 否 | - | `server/src/routes/merge.ts:23` |
| GET | `/api/merge/logs` | 外部依赖/重编排 | 否 | - | `server/src/routes/merge.ts:31` |
| POST | `/api/merge/preview` | 外部依赖/重编排 | 否 | - | `server/src/routes/merge.ts:15` |
| POST | `/api/metrics/ai-jobs` | 外部依赖/重编排 | 否 | - | `server/src/routes/metrics.ts:30` |
| GET | `/api/metrics/ai-jobs/success-rate` | 外部依赖/重编排 | 否 | - | `server/src/routes/metrics.ts:49` |
| GET | `/api/metrics/day-snapshots` | 本地常规读 | 否 | - | `server/src/routes/metrics.ts:65` |
| POST | `/api/metrics/day-snapshots/capture` | 本地常规写 | 否 | - | `server/src/routes/metrics.ts:74` |
| GET | `/api/metrics/day-snapshots/coverage` | 聚合/搜索读 | 否 | - | `server/src/routes/metrics.ts:58` |
| GET | `/api/metrics/overdue-rate` | 本地常规读 | 否 | - | `server/src/routes/metrics.ts:22` |
| GET | `/api/notify/pending` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1457` |
| GET | `/api/perf/config` | 本地常规读 | 否 | - | `server/src/routes/perf.ts:34` |
| GET | `/api/perf/env` | 本地常规读 | 否 | - | `server/src/routes/perf.ts:23` |
| GET | `/api/perf/jmx` | 本地常规读 | 否 | - | `server/src/routes/perf.ts:45` |
| POST | `/api/perf/jmx/selftest` | 本地常规写 | 否 | - | `server/src/routes/perf.ts:57` |
| POST | `/api/perf/run` | 本地常规写 | 否 | - | `server/src/routes/perf.ts:198` |
| GET | `/api/perf/run/:id` | 本地常规读 | 否 | - | `server/src/routes/perf.ts:143` |
| GET | `/api/perf/run/:id/config` | 本地常规读 | 否 | - | `server/src/routes/perf.ts:132` |
| GET | `/api/perf/run/:id/report` | 文件/重 IO | 否 | - | `server/src/routes/perf.ts:156` |
| POST | `/api/perf/run/:id/writeback` | 本地常规写 | 否 | - | `server/src/routes/perf.ts:178` |
| GET | `/api/perf/run/running` | 本地常规读 | 否 | - | `server/src/routes/perf.ts:107` |
| POST | `/api/perf/run/stop` | 破坏性/一次性写 | 否 | - | `server/src/routes/perf.ts:118` |
| GET | `/api/perf/run/stream` | SSE/MCP 长连接 | 否 | - | `server/src/routes/perf.ts:70` |
| GET | `/api/perf/runs` | 本地常规读 | 否 | - | `server/src/routes/perf.ts:94` |
| GET | `/api/plans/` | 本地常规读 | 是 | plans; plans | `server/src/routes/plans.ts:1461` |
| POST | `/api/plans/` | 本地常规写 | 是 | create_plan | `server/src/routes/plans.ts:1463` |
| DELETE | `/api/plans/:id` | 破坏性/一次性写 | 是 | plan_delete | `server/src/routes/plans.ts:1497` |
| PATCH | `/api/plans/:id` | 本地常规写 | 是 | patch_plan | `server/src/routes/plans.ts:1478` |
| POST | `/api/plans/:id/archive` | 本地常规写 | 是 | plan_archive | `server/src/routes/plans.ts:1522` |
| POST | `/api/plans/:id/create-todo` | 本地常规写 | 是 | plan_create_todo | `server/src/routes/plans.ts:1557` |
| POST | `/api/plans/:id/insert-after` | 本地常规写 | 是 | plan_insert_after | `server/src/routes/plans.ts:1526` |
| POST | `/api/plans/:id/link` | 本地常规写 | 是 | plan_link | `server/src/routes/plans.ts:1552` |
| GET | `/api/plans/:id/purge-impact` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:1495` |
| POST | `/api/plans/:id/restore` | 破坏性/一次性写 | 是 | plan_restore | `server/src/routes/plans.ts:1523` |
| GET | `/api/plans/ai-card-provenance` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:54` |
| POST | `/api/plans/ai-evaluate` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:1560` |
| POST | `/api/plans/ai-parse` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:724` |
| POST | `/api/plans/ai-parse-doc` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:757` |
| POST | `/api/plans/ai-parse-prd` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:807` |
| GET | `/api/plans/archived` | 本地常规读 | 是 | plans_archived | `server/src/routes/plans.ts:1510` |
| POST | `/api/plans/batch` | 本地常规写 | 是 | batch_plans | `server/src/routes/plans.ts:749` |
| POST | `/api/plans/code-review-lecture-stream` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:353` |
| POST | `/api/plans/code-review-lecture/diff` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:224` |
| POST | `/api/plans/code-review-lecture/export` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:238` |
| POST | `/api/plans/code-review-lecture/git-authors` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:211` |
| POST | `/api/plans/code-review-lecture/git-log` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:199` |
| GET | `/api/plans/code-review-lecture/jobs/:id` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:340` |
| GET | `/api/plans/code-review-lecture/jobs/latest` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:281` |
| POST | `/api/plans/code-review-lecture/preflight` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:182` |
| GET | `/api/plans/code-review-lecture/projects` | 外部依赖/重编排 | 否 | - | `server/src/routes/plans.ts:176` |
| POST | `/api/plans/complexity/backfill` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1598` |
| GET | `/api/plans/complexity/missing` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:1593` |
| GET | `/api/plans/export` | 文件/重 IO | 是 | plans_export | `server/src/routes/plans.ts:703` |
| GET | `/api/plans/export-md` | 文件/重 IO | 否 | - | `server/src/routes/plans.ts:688` |
| POST | `/api/plans/from-req` | 本地常规写 | 是 | plans_from_req | `server/src/routes/plans.ts:1533` |
| GET | `/api/plans/holidays` | 本地常规读 | 是 | plans_holidays | `server/src/routes/plans.ts:126` |
| POST | `/api/plans/holidays` | 本地常规写 | 是 | add_holiday; holiday_add | `server/src/routes/plans.ts:655` |
| DELETE | `/api/plans/holidays/:date` | 破坏性/一次性写 | 是 | holiday_delete | `server/src/routes/plans.ts:663` |
| POST | `/api/plans/holidays/import-national` | 文件/重 IO | 否 | - | `server/src/routes/plans.ts:666` |
| POST | `/api/plans/import` | 文件/重 IO | 否 | - | `server/src/routes/plans.ts:678` |
| POST | `/api/plans/import-prd` | 文件/重 IO | 否 | - | `server/src/routes/plans.ts:882` |
| POST | `/api/plans/import-prd/preview` | 文件/重 IO | 否 | - | `server/src/routes/plans.ts:894` |
| POST | `/api/plans/kickoff-image` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:555` |
| POST | `/api/plans/kickoff-ppt-outline` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:536` |
| POST | `/api/plans/kickoff-ppt-stream` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:573` |
| GET | `/api/plans/kickoff-preflight` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:161` |
| GET | `/api/plans/milestone-forecast` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:129` |
| GET | `/api/plans/prd-docs` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:903` |
| POST | `/api/plans/prd-docs` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:948` |
| DELETE | `/api/plans/prd-docs/:id` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:960` |
| GET | `/api/plans/prd-docs/:id` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:907` |
| PUT | `/api/plans/prd-docs/:id` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:938` |
| DELETE | `/api/plans/prd-docs/:id/demo` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:935` |
| GET | `/api/plans/prd-docs/:id/demo` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:920` |
| POST | `/api/plans/prd-docs/:id/demo` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:915` |
| GET | `/api/plans/prd-docs/:id/demo/meta` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:931` |
| GET | `/api/plans/prd-docs/:id/export` | 文件/重 IO | 否 | - | `server/src/routes/plans.ts:976` |
| POST | `/api/plans/prd-docs/:id/purge` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:963` |
| POST | `/api/plans/prd-docs/:id/restore` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:962` |
| PATCH | `/api/plans/prd-docs/:id/status` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:965` |
| GET | `/api/plans/prd-docs/archived` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:906` |
| POST | `/api/plans/prd-generate-stream` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2865` |
| GET | `/api/plans/prd-issues` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:1021` |
| POST | `/api/plans/prd-issues` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1027` |
| DELETE | `/api/plans/prd-issues/:id` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:1048` |
| PATCH | `/api/plans/prd-issues/:id` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1038` |
| POST | `/api/plans/prd-issues/:id/writeback` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1063` |
| POST | `/api/plans/prd-issues/batch` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1051` |
| POST | `/api/plans/prd-issues/batch-delete` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1088` |
| POST | `/api/plans/prd-issues/batch-writeback` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1081` |
| DELETE | `/api/plans/prd-parse-failures` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:798` |
| GET | `/api/plans/prd-parse-failures` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:795` |
| GET | `/api/plans/prd-requirements` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:1096` |
| POST | `/api/plans/prd-requirements` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1143` |
| DELETE | `/api/plans/prd-requirements/:id` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:1170` |
| PATCH | `/api/plans/prd-requirements/:id` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1156` |
| POST | `/api/plans/prd-requirements/:id/link` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1175` |
| POST | `/api/plans/prd-requirements/:id/purge` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:1172` |
| POST | `/api/plans/prd-requirements/:id/restore` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:1171` |
| GET | `/api/plans/prd-requirements/archived` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:1155` |
| GET | `/api/plans/prd-requirements/duplicates` | 聚合/搜索读 | 否 | - | `server/src/routes/plans.ts:1168` |
| GET | `/api/plans/prd-requirements/export` | 文件/重 IO | 否 | - | `server/src/routes/plans.ts:1102` |
| GET | `/api/plans/ready` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:154` |
| POST | `/api/plans/reorder` | 本地常规写 | 是 | plans_reorder | `server/src/routes/plans.ts:1542` |
| GET | `/api/plans/share-snapshot` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:141` |
| POST | `/api/plans/summary-ppt-outline` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:428` |
| POST | `/api/plans/summary-ppt-stream` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:454` |
| GET | `/api/plans/summary-preflight` | 聚合/搜索读 | 否 | - | `server/src/routes/plans.ts:166` |
| GET | `/api/plans/template` | 文件/重 IO | 是 | plans_template | `server/src/routes/plans.ts:714` |
| GET | `/api/plans/test-cases` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:1231` |
| POST | `/api/plans/test-cases` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1402` |
| DELETE | `/api/plans/test-cases/:id` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:1456` |
| GET | `/api/plans/test-cases/:id` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:1400` |
| PATCH | `/api/plans/test-cases/:id` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1431` |
| POST | `/api/plans/test-cases/:id/purge` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:1458` |
| POST | `/api/plans/test-cases/:id/restore` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:1457` |
| GET | `/api/plans/test-cases/archived` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:1399` |
| DELETE | `/api/plans/test-cases/batch` | 破坏性/一次性写 | 否 | - | `server/src/routes/plans.ts:1269` |
| PATCH | `/api/plans/test-cases/batch` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1252` |
| GET | `/api/plans/test-cases/coverage` | 聚合/搜索读 | 否 | - | `server/src/routes/plans.ts:1225` |
| POST | `/api/plans/test-cases/duplicate` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1286` |
| POST | `/api/plans/test-cases/export` | 文件/重 IO | 否 | - | `server/src/routes/plans.ts:1353` |
| POST | `/api/plans/test-cases/import-draft` | 文件/重 IO | 否 | - | `server/src/routes/plans.ts:1298` |
| GET | `/api/plans/test-cases/meta` | 本地常规读 | 否 | - | `server/src/routes/plans.ts:1223` |
| POST | `/api/plans/test-cases/reorder` | 本地常规写 | 否 | - | `server/src/routes/plans.ts:1276` |
| GET | `/api/plans/test-cases/stats` | 聚合/搜索读 | 否 | - | `server/src/routes/plans.ts:1229` |
| POST | `/api/plans/testcase-generate-stream` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2997` |
| PUT | `/api/pool/limit` | 本地常规写 | 否 | - | `server/src/routes/index.ts:902` |
| GET | `/api/pool/status` | 本地常规读 | 否 | - | `server/src/routes/index.ts:899` |
| GET | `/api/projects` | 本地常规读 | 是 | projects; projects | `server/src/routes/index.ts:146` |
| POST | `/api/projects` | 本地常规写 | 是 | create_project | `server/src/routes/index.ts:189` |
| DELETE | `/api/projects/:id` | 破坏性/一次性写 | 是 | project_delete | `server/src/routes/index.ts:558` |
| PATCH | `/api/projects/:id` | 本地常规写 | 是 | patch_project | `server/src/routes/index.ts:377` |
| GET | `/api/projects/:id/burndown` | 聚合/搜索读 | 否 | - | `server/src/routes/iterations.ts:66` |
| GET | `/api/projects/:id/emptiness` | 本地常规读 | 否 | - | `server/src/routes/index.ts:239` |
| GET | `/api/projects/:id/export` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:276` |
| GET | `/api/projects/:id/fields` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1674` |
| POST | `/api/projects/:id/fields` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1679` |
| GET | `/api/projects/:id/insights` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:258` |
| GET | `/api/projects/:id/iterations` | 本地常规读 | 否 | - | `server/src/routes/iterations.ts:49` |
| POST | `/api/projects/:id/iterations` | 本地常规写 | 否 | - | `server/src/routes/iterations.ts:53` |
| GET | `/api/projects/name-duplicates` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:224` |
| POST | `/api/projects/reorder` | 本地常规写 | 否 | - | `server/src/routes/index.ts:294` |
| POST | `/api/projects/workspace-create` | 本地常规写 | 否 | - | `server/src/routes/index.ts:525` |
| GET | `/api/projects/workspace-history` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:432` |
| GET | `/api/prompt-categories` | 本地常规读 | 是 | prompt_categories | `server/src/routes/index.ts:3725` |
| POST | `/api/prompt-categories` | 本地常规写 | 是 | create_prompt_cat | `server/src/routes/index.ts:3736` |
| DELETE | `/api/prompt-categories/:id` | 破坏性/一次性写 | 是 | prompt_category_delete | `server/src/routes/index.ts:3760` |
| PATCH | `/api/prompt-categories/:id` | 本地常规写 | 是 | patch_prompt_cat | `server/src/routes/index.ts:3746` |
| GET | `/api/prompts` | 本地常规读 | 是 | prompts; prompts_by_cat; prompts | `server/src/routes/index.ts:3766` |
| POST | `/api/prompts` | 本地常规写 | 是 | create_prompt | `server/src/routes/index.ts:3804` |
| DELETE | `/api/prompts/:id` | 破坏性/一次性写 | 是 | prompt_delete | `server/src/routes/index.ts:3919` |
| PATCH | `/api/prompts/:id` | 本地常规写 | 是 | patch_prompt | `server/src/routes/index.ts:3907` |
| POST | `/api/prompts/:id/to-task` | 本地常规写 | 是 | prompt_to_task | `server/src/routes/index.ts:3690` |
| POST | `/api/prompts/:id/usage/reset` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:3927` |
| POST | `/api/prompts/reorder` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1741` |
| POST | `/api/prompts/reorder/reset` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:1728` |
| GET | `/api/push/public-key` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:1225` |
| POST | `/api/push/subscribe` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:1228` |
| POST | `/api/push/test` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:1246` |
| POST | `/api/push/unsubscribe` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:1241` |
| GET | `/api/queues` | 本地常规读 | 是 | queues | `server/src/routes/index.ts:2542` |
| POST | `/api/queues` | 本地常规写 | 是 | create_queue | `server/src/routes/index.ts:2565` |
| DELETE | `/api/queues/:id` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:2601` |
| GET | `/api/queues/:id` | 本地常规读 | 是 | queue_detail; queue_detail_grown; queue_detail | `server/src/routes/index.ts:2554` |
| PATCH | `/api/queues/:id` | 本地常规写 | 否 | - | `server/src/routes/index.ts:2574` |
| POST | `/api/queues/:id/jobs` | 本地常规写 | 是 | add_queue_jobs | `server/src/routes/index.ts:2585` |
| DELETE | `/api/queues/:id/jobs/:jobId` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:2610` |
| POST | `/api/queues/:id/jobs/:jobId/adopt` | 本地常规写 | 否 | - | `server/src/routes/index.ts:2650` |
| POST | `/api/queues/:id/jobs/:jobId/retry` | 本地常规写 | 否 | - | `server/src/routes/index.ts:2668` |
| POST | `/api/queues/:id/jobs/:jobId/unadopt` | 本地常规写 | 否 | - | `server/src/routes/index.ts:2659` |
| POST | `/api/queues/:id/pause` | 本地常规写 | 否 | - | `server/src/routes/index.ts:2639` |
| POST | `/api/queues/:id/reset` | 破坏性/一次性写 | 是 | reset_queue | `server/src/routes/index.ts:2677` |
| POST | `/api/queues/:id/send` | 本地常规写 | 否 | - | `server/src/routes/index.ts:2619` |
| POST | `/api/queues/:id/submit` | 本地常规写 | 否 | - | `server/src/routes/index.ts:2629` |
| GET | `/api/queues/summary` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:2550` |
| GET | `/api/recurring` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:927` |
| POST | `/api/recurring` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:928` |
| DELETE | `/api/recurring/:id` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:964` |
| PUT | `/api/recurring/:id` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:937` |
| POST | `/api/recurring/:id/run-now` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:948` |
| POST | `/api/recurring/preview` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:957` |
| POST | `/api/report/ai-download` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3125` |
| POST | `/api/report/ai-generate` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2811` |
| POST | `/api/report/ai-generate-stream` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3063` |
| GET | `/api/report/ai-preflight` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2790` |
| GET | `/api/report/ai-preview` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3165` |
| GET | `/api/report/artifacts` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:2774` |
| POST | `/api/report/generate` | 外部依赖/重编排 | 是 | report_generate_xlsx; report_generate_pdf | `server/src/routes/index.ts:2745` |
| POST | `/api/report/material-timing/finish` | 文件/重 IO | 否 | - | `server/src/routes/materialTiming.ts:31` |
| POST | `/api/report/material-timing/start` | 文件/重 IO | 否 | - | `server/src/routes/materialTiming.ts:23` |
| GET | `/api/report/material-timing/stats` | 文件/重 IO | 否 | - | `server/src/routes/materialTiming.ts:42` |
| GET | `/api/report/templates` | 文件/重 IO | 是 | report_templates | `server/src/routes/index.ts:2782` |
| POST | `/api/report/templates` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:3182` |
| DELETE | `/api/report/templates/:id` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:3194` |
| GET | `/api/req-categories` | 本地常规读 | 是 | req_categories | `server/src/routes/index.ts:3934` |
| POST | `/api/req-categories` | 本地常规写 | 是 | create_req_cat | `server/src/routes/index.ts:3942` |
| DELETE | `/api/req-categories/:id` | 破坏性/一次性写 | 是 | req_category_delete | `server/src/routes/index.ts:3958` |
| PATCH | `/api/req-categories/:id` | 本地常规写 | 是 | patch_req_cat | `server/src/routes/index.ts:3949` |
| GET | `/api/req-entries` | 本地常规读 | 是 | req_entries; req_entries_by_cat | `server/src/routes/index.ts:3965` |
| POST | `/api/req-entries` | 本地常规写 | 是 | create_req_entry | `server/src/routes/index.ts:3977` |
| DELETE | `/api/req-entries/:id` | 破坏性/一次性写 | 是 | req_entry_delete | `server/src/routes/index.ts:4001` |
| PATCH | `/api/req-entries/:id` | 本地常规写 | 是 | patch_req_entry | `server/src/routes/index.ts:3988` |
| POST | `/api/req-entries/:id/to-task` | 本地常规写 | 是 | req_to_task | `server/src/routes/index.ts:3697` |
| POST | `/api/req-entries/reorder` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1705` |
| GET | `/api/run-risk/approvals` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1123` |
| GET | `/api/run-risk/approvals/:id` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1138` |
| POST | `/api/run-risk/approvals/:id/decision` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:1147` |
| GET | `/api/run-risk/audit` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:1176` |
| POST | `/api/run-risk/gate` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1159` |
| GET | `/api/run-risk/policy/:projectId` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1105` |
| PUT | `/api/run-risk/policy/:projectId` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1110` |
| GET | `/api/runs` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1006` |
| GET | `/api/runs/:id` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1079` |
| GET | `/api/runs/:id/steps` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1043` |
| POST | `/api/runs/legacy-map` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1032` |
| GET | `/api/runtime/running-tasks` | 本地常规读 | 否 | - | `server/src/routes/index.ts:3343` |
| POST | `/api/runtime/running-tasks/cleanup` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:3359` |
| GET | `/api/saved-views/` | 本地常规读 | 否 | - | `server/src/routes/savedViews.ts:21` |
| POST | `/api/saved-views/` | 本地常规写 | 否 | - | `server/src/routes/savedViews.ts:29` |
| DELETE | `/api/saved-views/:id` | 破坏性/一次性写 | 否 | - | `server/src/routes/savedViews.ts:49` |
| PATCH | `/api/saved-views/:id` | 本地常规写 | 否 | - | `server/src/routes/savedViews.ts:36` |
| POST | `/api/saved-views/:id/copy` | 本地常规写 | 否 | - | `server/src/routes/savedViews.ts:42` |
| GET | `/api/search` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:976` |
| GET | `/api/settings/ai-summary-inbox` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:4027` |
| POST | `/api/settings/ai-summary-inbox` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:4030` |
| GET | `/api/settings/export` | 文件/重 IO | 是 | settings_export | `server/src/routes/index.ts:4066` |
| POST | `/api/settings/import` | 文件/重 IO | 是 | settings_import | `server/src/routes/index.ts:4105` |
| GET | `/api/settings/jenkins` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkinsSettings.ts:34` |
| PUT | `/api/settings/jenkins` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkinsSettings.ts:42` |
| GET | `/api/settings/jenkins/audit` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkinsSettings.ts:74` |
| POST | `/api/settings/jenkins/reveal` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkinsSettings.ts:58` |
| POST | `/api/settings/jenkins/test` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkinsSettings.ts:50` |
| POST | `/api/settings/jenkins/token/clear` | 外部依赖/重编排 | 否 | - | `server/src/routes/jenkinsSettings.ts:66` |
| GET | `/api/settings/note-project` | 本地常规读 | 是 | settings_note_proj | `server/src/routes/index.ts:4009` |
| POST | `/api/settings/note-project` | 本地常规写 | 是 | note_project | `server/src/routes/index.ts:4014` |
| GET | `/api/settings/perf` | 本地常规读 | 否 | - | `server/src/routes/perfSettings.ts:23` |
| PUT | `/api/settings/perf` | 本地常规写 | 否 | - | `server/src/routes/perfSettings.ts:33` |
| GET | `/api/settings/queue-auto-complete` | 本地常规读 | 否 | - | `server/src/routes/index.ts:4037` |
| POST | `/api/settings/queue-auto-complete` | 本地常规写 | 否 | - | `server/src/routes/index.ts:4040` |
| GET | `/api/settings/queue-web-search` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:4047` |
| POST | `/api/settings/queue-web-search` | 本地常规写 | 否 | - | `server/src/routes/index.ts:4050` |
| GET | `/api/settings/sonar` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarSettings.ts:34` |
| PUT | `/api/settings/sonar` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarSettings.ts:42` |
| GET | `/api/settings/sonar/audit` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarSettings.ts:58` |
| POST | `/api/settings/sonar/projects` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarSettings.ts:72` |
| POST | `/api/settings/sonar/reveal` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarSettings.ts:50` |
| POST | `/api/settings/sonar/test` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarSettings.ts:63` |
| POST | `/api/sonar/scan` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarScan.ts:155` |
| GET | `/api/sonar/scan/env` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarScan.ts:93` |
| GET | `/api/sonar/scan/job` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarScan.ts:122` |
| GET | `/api/sonar/scan/running` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarScan.ts:117` |
| POST | `/api/sonar/scan/stop` | 外部依赖/重编排 | 否 | - | `server/src/routes/sonarScan.ts:203` |
| GET | `/api/stats/dashboard` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:693` |
| GET | `/api/stats/today` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:687` |
| GET | `/api/stats/weekly` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:792` |
| GET | `/api/supervisor/config` | 本地常规读 | 否 | - | `server/src/routes/supervisor.ts:67` |
| POST | `/api/supervisor/config` | 本地常规写 | 否 | - | `server/src/routes/supervisor.ts:144` |
| GET | `/api/supervisor/runs` | 本地常规读 | 否 | - | `server/src/routes/supervisor.ts:57` |
| GET | `/api/supervisor/status` | 本地常规读 | 否 | - | `server/src/routes/supervisor.ts:48` |
| GET | `/api/task-categories` | 本地常规读 | 是 | task_categories | `server/src/routes/index.ts:2278` |
| POST | `/api/task-categories` | 本地常规写 | 是 | create_category | `server/src/routes/index.ts:2282` |
| DELETE | `/api/task-categories/:id` | 破坏性/一次性写 | 是 | task_category_delete | `server/src/routes/index.ts:2296` |
| PATCH | `/api/task-categories/:id` | 本地常规写 | 是 | patch_category | `server/src/routes/index.ts:2288` |
| GET | `/api/task-tags` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1561` |
| GET | `/api/tasks` | 本地常规读 | 是 | tasks_page; tasks_archived; tasks_by_project; tasks_keyword; tasks_by_category; tasks_sort_manual; tasks_large_project; tasks_page; tasks_archived | `server/src/routes/index.ts:1379` |
| POST | `/api/tasks` | 本地常规写 | 是 | create_task; create_task | `server/src/routes/index.ts:1481` |
| PATCH | `/api/tasks/:id` | 本地常规写 | 是 | patch_task; patch_task | `server/src/routes/index.ts:1612` |
| POST | `/api/tasks/:id/adopt` | 本地常规写 | 是 | adopt_task | `server/src/routes/index.ts:2303` |
| POST | `/api/tasks/:id/ai-summary` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:2315` |
| GET | `/api/tasks/:id/blocked-by` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1656` |
| POST | `/api/tasks/:id/blocked-by` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1661` |
| DELETE | `/api/tasks/:id/blocked-by/:blockerId` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:1667` |
| GET | `/api/tasks/:id/field-values` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1695` |
| PUT | `/api/tasks/:id/field-values` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1699` |
| GET | `/api/tasks/:id/git` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:136` |
| GET | `/api/tasks/:id/git/:sha/files` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:150` |
| GET | `/api/tasks/:id/git/links` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:165` |
| POST | `/api/tasks/:id/git/links` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:171` |
| DELETE | `/api/tasks/:id/git/links/:sha` | 外部依赖/重编排 | 否 | - | `server/src/routes/gitLinks.ts:182` |
| GET | `/api/tasks/:id/images` | 文件/重 IO | 是 | task_images | `server/src/routes/index.ts:2374` |
| POST | `/api/tasks/:id/images` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:2360` |
| POST | `/api/tasks/:id/reuse` | 本地常规写 | 是 | task_reuse | `server/src/routes/index.ts:2245` |
| POST | `/api/tasks/:id/ruling` | 本地常规写 | 否 | - | `server/src/routes/index.ts:2338` |
| POST | `/api/tasks/:id/ruling-mark` | 本地常规写 | 否 | - | `server/src/routes/index.ts:2329` |
| GET | `/api/tasks/:id/ruling-options` | 本地常规读 | 否 | - | `server/src/routes/index.ts:2350` |
| POST | `/api/tasks/:id/shelve` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1646` |
| GET | `/api/tasks/:id/tags` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1578` |
| PUT | `/api/tasks/:id/tags` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1587` |
| POST | `/api/tasks/:id/to-prompt` | 本地常规写 | 是 | task_to_prompt | `server/src/routes/index.ts:2256` |
| POST | `/api/tasks/:id/to-req` | 本地常规写 | 是 | task_to_req | `server/src/routes/index.ts:2266` |
| POST | `/api/tasks/batch` | 本地常规写 | 是 | batch_tasks | `server/src/routes/index.ts:2220` |
| GET | `/api/tasks/by-no/:taskNo` | 本地常规读 | 是 | tasks_by_no | `server/src/routes/index.ts:1449` |
| GET | `/api/tasks/by-no/:taskNo/result-history` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:909` |
| POST | `/api/tasks/by-no/:taskNo/result-rollback` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:914` |
| POST | `/api/tasks/by-no/:taskNo/retry` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1462` |
| GET | `/api/tasks/change-sig` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1403` |
| POST | `/api/tasks/classify` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3370` |
| POST | `/api/tasks/classify-batch` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:3386` |
| POST | `/api/tasks/classify-suggest` | 外部依赖/重编排 | 否 | - | `server/src/routes/taskSuggest.ts:16` |
| POST | `/api/tasks/classify-suggest/feedback` | 外部依赖/重编排 | 否 | - | `server/src/routes/taskSuggest.ts:55` |
| POST | `/api/tasks/export` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:1210` |
| POST | `/api/tasks/import-csv/confirm` | 文件/重 IO | 是 | csv_import_confirm | `server/src/routes/index.ts:1982` |
| POST | `/api/tasks/import-csv/preview` | 文件/重 IO | 是 | csv_import_preview | `server/src/routes/index.ts:1942` |
| POST | `/api/tasks/import-json/confirm` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:2128` |
| POST | `/api/tasks/import-json/preview` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:2091` |
| POST | `/api/tasks/move` | 本地常规写 | 是 | move_tasks | `server/src/routes/index.ts:1638` |
| POST | `/api/tasks/reorder` | 本地常规写 | 是 | reorder_tasks | `server/src/routes/index.ts:1764` |
| GET | `/api/tasks/search` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:1417` |
| GET | `/api/templates/` | 文件/重 IO | 否 | - | `server/src/routes/templates.ts:20` |
| POST | `/api/templates/` | 文件/重 IO | 否 | - | `server/src/routes/templates.ts:49` |
| DELETE | `/api/templates/:id` | 文件/重 IO | 否 | - | `server/src/routes/templates.ts:57` |
| GET | `/api/templates/:id` | 文件/重 IO | 否 | - | `server/src/routes/templates.ts:45` |
| PATCH | `/api/templates/:id` | 文件/重 IO | 否 | - | `server/src/routes/templates.ts:53` |
| POST | `/api/templates/:id/instantiate` | 文件/重 IO | 否 | - | `server/src/routes/templates.ts:61` |
| GET | `/api/templates/instances` | 文件/重 IO | 否 | - | `server/src/routes/templates.ts:29` |
| GET | `/api/templates/instances/:instanceId` | 文件/重 IO | 否 | - | `server/src/routes/templates.ts:41` |
| POST | `/api/templates/instances/:instanceId/undo` | 文件/重 IO | 否 | - | `server/src/routes/templates.ts:37` |
| POST | `/api/test/agent/claim` | 本地常规写 | 否 | - | `server/src/routes/test.ts:960` |
| GET | `/api/test/agent/context` | 本地常规读 | 否 | - | `server/src/routes/test.ts:947` |
| POST | `/api/test/agent/evidence` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:1090` |
| POST | `/api/test/agent/finish` | 本地常规写 | 否 | - | `server/src/routes/test.ts:1106` |
| GET | `/api/test/agent/ready` | 本地常规读 | 否 | - | `server/src/routes/test.ts:933` |
| POST | `/api/test/agent/report` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:1125` |
| GET | `/api/test/agent/runs/:runId/timeline` | 聚合/搜索读 | 否 | - | `server/src/routes/test.ts:1066` |
| POST | `/api/test/agent/steps` | 本地常规写 | 否 | - | `server/src/routes/test.ts:1073` |
| GET | `/api/test/archive-batches` | 本地常规读 | 否 | - | `server/src/routes/test.ts:915` |
| DELETE | `/api/test/archive-batches/:id` | 破坏性/一次性写 | 否 | - | `server/src/routes/test.ts:1260` |
| GET | `/api/test/archive-batches/:id/preview` | 本地常规读 | 否 | - | `server/src/routes/test.ts:1251` |
| GET | `/api/test/audits` | 聚合/搜索读 | 否 | - | `server/src/routes/test.ts:731` |
| GET | `/api/test/budget` | 本地常规读 | 否 | - | `server/src/routes/test.ts:751` |
| PUT | `/api/test/budget` | 本地常规写 | 否 | - | `server/src/routes/test.ts:762` |
| GET | `/api/test/drafts` | 本地常规读 | 否 | - | `server/src/routes/test.ts:548` |
| POST | `/api/test/drafts` | 本地常规写 | 否 | - | `server/src/routes/test.ts:423` |
| GET | `/api/test/drafts/:id` | 本地常规读 | 否 | - | `server/src/routes/test.ts:567` |
| PATCH | `/api/test/drafts/:id` | 本地常规写 | 否 | - | `server/src/routes/test.ts:576` |
| POST | `/api/test/drafts/:id/confirm` | 破坏性/一次性写 | 否 | - | `server/src/routes/test.ts:632` |
| GET | `/api/test/drafts/:id/export` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:494` |
| POST | `/api/test/drafts/:id/items/batch` | 本地常规写 | 否 | - | `server/src/routes/test.ts:613` |
| GET | `/api/test/drafts/:id/preflight` | 本地常规读 | 否 | - | `server/src/routes/test.ts:603` |
| GET | `/api/test/evidence/:id/file` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:977` |
| GET | `/api/test/incremental/stats` | 聚合/搜索读 | 否 | - | `server/src/routes/test.ts:469` |
| PATCH | `/api/test/issues/:issueId` | 本地常规写 | 否 | - | `server/src/routes/test.ts:875` |
| GET | `/api/test/issues/:issueId/regression-draft` | 本地常规读 | 否 | - | `server/src/routes/test.ts:891` |
| POST | `/api/test/issues/:issueId/regression-draft` | 本地常规写 | 否 | - | `server/src/routes/test.ts:898` |
| GET | `/api/test/maps` | 本地常规读 | 否 | - | `server/src/routes/test.ts:268` |
| GET | `/api/test/maps/:id` | 本地常规读 | 否 | - | `server/src/routes/test.ts:281` |
| GET | `/api/test/maps/:id/diff/:baseId` | 聚合/搜索读 | 否 | - | `server/src/routes/test.ts:356` |
| GET | `/api/test/maps/:id/export` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:480` |
| POST | `/api/test/maps/:id/incremental/analyze` | 本地常规写 | 否 | - | `server/src/routes/test.ts:447` |
| GET | `/api/test/maps/:id/nodes` | 本地常规读 | 否 | - | `server/src/routes/test.ts:294` |
| POST | `/api/test/maps/:id/publish` | 本地常规写 | 否 | - | `server/src/routes/test.ts:343` |
| POST | `/api/test/maps/:id/reanalyze` | 本地常规写 | 否 | - | `server/src/routes/test.ts:324` |
| POST | `/api/test/maps/:mapId/nodes` | 本地常规写 | 否 | - | `server/src/routes/test.ts:390` |
| PATCH | `/api/test/maps/:mapId/nodes/:nodeId` | 本地常规写 | 否 | - | `server/src/routes/test.ts:369` |
| GET | `/api/test/maps/:mapId/tombstones` | 本地常规读 | 否 | - | `server/src/routes/test.ts:409` |
| POST | `/api/test/maps/analyze` | 本地常规写 | 否 | - | `server/src/routes/test.ts:200` |
| GET | `/api/test/maps/analyze/:jobId` | 本地常规读 | 否 | - | `server/src/routes/test.ts:256` |
| GET | `/api/test/maps/analyze/:jobId/stream` | SSE/MCP 长连接 | 否 | - | `server/src/routes/test.ts:223` |
| GET | `/api/test/notifications` | 本地常规读 | 否 | - | `server/src/routes/test.ts:714` |
| GET | `/api/test/overview` | 本地常规读 | 否 | - | `server/src/routes/test.ts:671` |
| GET | `/api/test/performance/baselines` | 本地常规读 | 否 | - | `server/src/routes/test.ts:1196` |
| DELETE | `/api/test/performance/baselines/:scenarioId` | 破坏性/一次性写 | 否 | - | `server/src/routes/test.ts:1210` |
| POST | `/api/test/performance/maps` | 本地常规写 | 否 | - | `server/src/routes/test.ts:1148` |
| POST | `/api/test/performance/maps/:id/publish` | 本地常规写 | 否 | - | `server/src/routes/test.ts:1169` |
| GET | `/api/test/performance/maps/:id/validate` | 本地常规读 | 否 | - | `server/src/routes/test.ts:1162` |
| GET | `/api/test/performance/scenarios` | 本地常规读 | 否 | - | `server/src/routes/test.ts:1183` |
| POST | `/api/test/performance/scenarios` | 本地常规写 | 否 | - | `server/src/routes/test.ts:1224` |
| POST | `/api/test/performance/scenarios/:id/create-task` | 本地常规写 | 否 | - | `server/src/routes/test.ts:1245` |
| POST | `/api/test/performance/scenarios/:id/publish` | 本地常规写 | 否 | - | `server/src/routes/test.ts:1236` |
| POST | `/api/test/performance/scenarios/validate` | 本地常规写 | 否 | - | `server/src/routes/test.ts:1176` |
| GET | `/api/test/project-assets/:projectId` | 本地常规读 | 否 | - | `server/src/routes/test.ts:906` |
| GET | `/api/test/reports/:id` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:1034` |
| GET | `/api/test/reports/:id/content` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:1044` |
| GET | `/api/test/reports/:id/download` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:1054` |
| POST | `/api/test/reports/:id/retry` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:1015` |
| GET | `/api/test/runs` | 本地常规读 | 否 | - | `server/src/routes/test.ts:651` |
| POST | `/api/test/runs/:runId/abort` | 破坏性/一次性写 | 否 | - | `server/src/routes/test.ts:827` |
| POST | `/api/test/runs/:runId/finish` | 本地常规写 | 否 | - | `server/src/routes/test.ts:796` |
| POST | `/api/test/runs/:runId/issues` | 本地常规写 | 否 | - | `server/src/routes/test.ts:855` |
| POST | `/api/test/runs/:runId/mark-passed` | 本地常规写 | 否 | - | `server/src/routes/test.ts:845` |
| POST | `/api/test/runs/:runId/redispatch` | 本地常规写 | 否 | - | `server/src/routes/test.ts:836` |
| GET | `/api/test/runs/:runId/reports` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:997` |
| POST | `/api/test/runs/:runId/reports` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:1004` |
| GET | `/api/test/runs/:runId/reports/export` | 文件/重 IO | 否 | - | `server/src/routes/test.ts:1023` |
| GET | `/api/test/runs/:runId/timeline` | 聚合/搜索读 | 否 | - | `server/src/routes/test.ts:989` |
| GET | `/api/test/scopes` | 本地常规读 | 否 | - | `server/src/routes/test.ts:506` |
| GET | `/api/test/scopes/resolve` | 本地常规读 | 否 | - | `server/src/routes/test.ts:516` |
| GET | `/api/test/settings/rbac` | 本地常规读 | 否 | - | `server/src/routes/test.ts:773` |
| PUT | `/api/test/settings/rbac` | 本地常规写 | 否 | - | `server/src/routes/test.ts:777` |
| GET | `/api/test/task-templates` | 本地常规读 | 否 | - | `server/src/routes/test.ts:532` |
| POST | `/api/test/task-templates/:key/render` | 本地常规写 | 否 | - | `server/src/routes/test.ts:537` |
| GET | `/api/test/tasks/:taskNo/monitor` | 本地常规读 | 否 | - | `server/src/routes/test.ts:705` |
| GET | `/api/test/weekly-report` | 聚合/搜索读 | 否 | - | `server/src/routes/test.ts:687` |
| GET | `/api/tokens` | 本地常规读 | 否 | - | `server/src/routes/index.ts:1256` |
| POST | `/api/tokens` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1257` |
| DELETE | `/api/tokens/:id` | 破坏性/一次性写 | 否 | - | `server/src/routes/index.ts:1281` |
| PUT | `/api/tokens/:id` | 本地常规写 | 否 | - | `server/src/routes/index.ts:1265` |
| POST | `/api/tunnel/cloudflare/create` | 外部依赖/重编排 | 否 | - | `server/src/routes/tunnel.ts:244` |
| POST | `/api/tunnel/cloudflare/login` | 外部依赖/重编排 | 否 | - | `server/src/routes/tunnel.ts:219` |
| GET | `/api/tunnel/cloudflare/login/status` | 外部依赖/重编排 | 是 | tunnel_cf_status | `server/src/routes/tunnel.ts:232` |
| POST | `/api/tunnel/cloudflare/route-dns` | 外部依赖/重编排 | 否 | - | `server/src/routes/tunnel.ts:267` |
| GET | `/api/tunnel/config` | 外部依赖/重编排 | 是 | tunnel_config | `server/src/routes/tunnel.ts:173` |
| POST | `/api/tunnel/config` | 外部依赖/重编排 | 否 | - | `server/src/routes/tunnel.ts:203` |
| POST | `/api/tunnel/reset-token` | 外部依赖/重编排 | 否 | - | `server/src/routes/tunnel.ts:198` |
| POST | `/api/tunnel/start` | 外部依赖/重编排 | 否 | - | `server/src/routes/tunnel.ts:116` |
| GET | `/api/tunnel/status` | 外部依赖/重编排 | 是 | tunnel_status | `server/src/routes/tunnel.ts:112` |
| POST | `/api/tunnel/stop` | 外部依赖/重编排 | 否 | - | `server/src/routes/tunnel.ts:168` |
| POST | `/api/update/check` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:4167` |
| GET | `/api/update/config` | 外部依赖/重编排 | 是 | update_config | `server/src/routes/index.ts:4139` |
| POST | `/api/update/config` | 外部依赖/重编排 | 是 | update_config | `server/src/routes/index.ts:4145` |
| POST | `/api/update/test` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:4159` |
| GET | `/api/update/version` | 外部依赖/重编排 | 是 | update_version | `server/src/routes/index.ts:4134` |
| GET | `/api/webhooks/` | 外部依赖/重编排 | 否 | - | `server/src/routes/webhooks.ts:19` |
| POST | `/api/webhooks/` | 外部依赖/重编排 | 否 | - | `server/src/routes/webhooks.ts:23` |
| DELETE | `/api/webhooks/:id` | 外部依赖/重编排 | 否 | - | `server/src/routes/webhooks.ts:49` |
| PATCH | `/api/webhooks/:id` | 外部依赖/重编排 | 否 | - | `server/src/routes/webhooks.ts:36` |
| GET | `/api/webhooks/:id/deliveries` | 外部依赖/重编排 | 否 | - | `server/src/routes/webhooks.ts:53` |
| POST | `/api/webhooks/:id/test` | 外部依赖/重编排 | 否 | - | `server/src/routes/webhooks.ts:57` |
| POST | `/api/workspace/ask` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:492` |
| POST | `/api/workspace/ask/citation-click` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:501` |
| POST | `/api/workspace/ask/feedback` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:509` |
| GET | `/api/workspace/ask/stats` | 外部依赖/重编排 | 否 | - | `server/src/routes/index.ts:518` |
| GET | `/api/workspace/file` | 文件/重 IO | 否 | - | `server/src/routes/index.ts:469` |
| GET | `/api/workspace/search` | 聚合/搜索读 | 否 | - | `server/src/routes/index.ts:452` |
| GET | `/api/workspace/symbols` | 本地常规读 | 否 | - | `server/src/routes/index.ts:485` |
| POST | `/api/workspace/symbols/refresh` | 本地常规写 | 否 | - | `server/src/routes/index.ts:477` |
