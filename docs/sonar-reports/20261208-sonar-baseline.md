# MTask SonarQube 扫描基线报告（修复前）

- 扫描时间：2026-12-08 23:06–23:23（Asia/Shanghai）
- 服务：SonarQube Community Build 26.1.0.118079，`http://localhost:9000`，项目 `mtask`
- 范围：`server/src,server/scripts,web/src,scripts,electron`；扫描器 SonarScanner CLI 8.0.1，SonarJS 11.7.1
- 代码规模：193,536 行（ncloc），复杂度 62,983，认知复杂度 42,134，技术债 19,594 分钟

## 结论

**质量门禁失败（ERROR）。存量 OPEN 问题 2,948 条，无法在本轮安全清零。**

- 新增代码违规 306 条，新增覆盖率 0.0%，新增安全热点复核 0.0%，新增重复率 0.33%。
- 存量：BUG 66、代码异味 2,882、漏洞 0；按严重度：BLOCKER 5、CRITICAL 331、MAJOR 1,140、MINOR 1,452、INFO 20。
- 主要债务集中在认知复杂度（S3776 275 条）与嵌套三元/模板/对象字符串化等结构性规则，需逐函数重构，不能批量脚本替换。

## 问题分布

| 严重度 | 数量 |
|---|---:|
| MINOR | 1452 |
| MAJOR | 1140 |
| CRITICAL | 331 |
| INFO | 20 |
| BLOCKER | 5 |

| 规则 | 数量 |
|---|---:|
| typescript:S6551 | 466 |
| typescript:S3358 | 364 |
| typescript:S7781 | 279 |
| typescript:S3776 | 275 |
| typescript:S4624 | 227 |
| typescript:S6819 | 111 |
| typescript:S7764 | 80 |
| typescript:S7735 | 77 |
| typescript:S7780 | 75 |
| javascript:S7778 | 45 |
| typescript:S6594 | 41 |
| typescript:S7778 | 40 |
| typescript:S1121 | 36 |
| typescript:S6582 | 36 |
| javascript:S7781 | 34 |
| typescript:S4325 | 32 |
| typescript:S6772 | 31 |
| typescript:S5869 | 27 |
| typescript:S6324 | 26 |
| typescript:S7755 | 26 |

## 热点文件（前 15）

| 文件 | 问题数 |
|---|---:|
| `server/src/routes/test.ts` | 178 |
| `web/src/pages/test/TestModulePages.tsx` | 171 |
| `server/src/services/PlanService.ts` | 136 |
| `server/src/services/TestMapAnalyzeService.ts` | 94 |
| `server/scripts/full-acceptance.mjs` | 64 |
| `server/src/services/WebSearchService.ts` | 63 |
| `server/src/services/TestWeeklyReportService.ts` | 60 |
| `server/src/services/ModelRoutingService.ts` | 47 |
| `web/src/pages/JmeterPerfPanel.tsx` | 41 |
| `web/src/utils/prdQuality.ts` | 38 |
| `server/src/services/TestDraftService.ts` | 37 |
| `server/src/routes/index.ts` | 34 |
| `web/src/ui/dispatchChannel.ts` | 33 |
| `server/src/routes/jenkins.ts` | 32 |
| `server/src/services/TestPerformanceService.ts` | 31 |

## BLOCKER（5 条）

| # | 文件:行 | 规则 | 说明 |
|---|---|---|---|
| 1 | `server/src/services/jenkins/templates/frontend.ts:126` | typescript:S3516 | Refactor this function to not always return the same value. |
| 2 | `server/src/services/GlobalSearchService.ts:306` | typescript:S3516 | Refactor this function to not always return the same value. |
| 3 | `server/src/services/jenkins/templates/served.ts:245` | typescript:S3516 | Refactor this function to not always return the same value. |
| 4 | `web/src/pages/TasksPage.tsx:1379` | typescript:S3516 | Refactor this function to not always return the same value. |
| 5 | `scripts/lib/abi-cli.mjs:57` | javascript:S3516 | Refactor this function to not always return the same value. |

## BUG 规则分布

| 规则 | 数量 |
|---|---:|
| typescript:S6324 | 26 |
| typescript:S5850 | 17 |
| typescript:S2871 | 7 |
| typescript:S1082 | 6 |
| javascript:S5850 | 2 |
| javascript:S6324 | 2 |
| typescript:S6544 | 2 |
| typescript:S1751 | 1 |
| typescript:S3923 | 1 |
| typescript:S6438 | 1 |
| typescript:S7739 | 1 |

## 未继续修复/测试/构建的原因

按任务约束“任一扫描残留问题均需中断流程并反馈”，本轮在存量 2,948 条未清零时停止，未执行批量改写、测试与生产构建，避免在缺乏逐条复核的情况下引入新的规范/安全问题。

## 建议分批治理

1. **P0（71 条）**：5 BLOCKER + 66 BUG，逐条复核；其中 S6324 多为控制字符清洗正则的误报，S5850/S2871/S1082 需真实修复。
2. **P1（331 条 CRITICAL）**：以 S3776/S2004 为主，按文件分批重构并补函数级测试。
3. **P2（1,140 条 MAJOR）**：S6551/S3358/S4624/S6819 等，按模块批量处理。
4. **P3（1,472 条 MINOR/INFO）**：机械规则统一 codemod，最后全量复扫。

> 原始问题清单见同目录 `20261208-sonar-issues.csv`。


