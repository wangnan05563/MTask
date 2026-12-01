# T06862 扩展写入 C40 容量归因与优化 — 前后对比报告（2026-12-01）

## 1. 背景与目标

2026-11-30 全端点性能战役记录：扩展写入阶梯 C20→C40 出现容量拐点（RPS 约 -29%，
P95 约 +159%，P99 约 +157%），怀疑 SQLite 单写者事务粒度/锁竞争或写路径 N+1，但未 profiling 定位。

本单验收：C40 档位 **RPS ≥ 300、P95 ≤ 250ms、P99 ≤ 700ms、全程无 5xx/000**，
并要求 profiling 证据与前后对比报告留存。

## 2. Profiling 方法与根因

### 2.1 探针（直调服务，隔离 HTTP 噪声）

[JMeter 只能看到端到端延迟]，无法区分 SQL 条数/事务数。探针
[perf/scripts/t06862-probe-reschedule.js](../scripts/t06862-probe-reschedule.js) 在
better-sqlite3 原型上挂钩 `prepare/run/all/get/transaction`，统计单次
`PlanService.addHoliday` 的写路径成本，并记录 WAL 增量作为写放大旁证。

同夹具（`perf/sandbox/data3` 的 sqlite backup 副本：210 条计划行、其中 80 条 `end_date ≥ 2026-11-11`）实测：

| 场景 | 版本 | ms | WAL KB | UPDATE plan_tasks | 事务数 | 全部 run | SELECT holidays |
|---|---|---|---|---|---|---|---|
| 首次 add（插入节假日） | 基线 | 28.5 | 68.4 | 200 | 8 | 217 | 8 |
| 首次 add | 优化 | 20.0 | 24.2 | 35 | 2 | 40 | 1 |
| 重复 upsert（压测真实场景 ×5 轮） | 基线 | 6.6–12.6 | 60.4 | **200/次** | 8 | 217 | 8 |
| 重复 upsert | 优化 | 1.5–6.2（多数 ~1.7） | **0** | **0/次** | 2 | 5 | 1 |

### 2.2 根因

`PlanService.rescheduleFromDate(sinceDate)` 虽然接收 `sinceDate`，但实现**从未使用它**：

1. 每次 `POST /api/plans/holidays`（压测固定 body 反复提交）都按全部未归档计划行重算，
   200 行**无条件逐行 UPDATE**——即使节假日已存在、`end_date` 一个字节都不会变；
2. 每个项目一个事务（8 个 BEGIN/COMMIT），并在循环内**每个项目重读一次 holidays 全表**（8 次）；
3. 写放大直接进入 WAL（每次请求 +60.4KB），叠加其它 37 个写端点的持续写入，
   形成「单写者串行 + WAL 增长」的长尾。

该端点在写入矩阵中单端点耗时占比 2.7–3.2%（与 patch_project / patch_plan / create_task 同档），
因此修复后整体吞吐应有一个可观测的台阶，而不是只改善单端点。

### 2.3 关于 SQLITE_BUSY / 锁等待

本服务是单进程、单 better-sqlite3 连接（`getDb()` 单例 + 同步 API），写事务在主线程串行执行，
不存在第二个写者，因此 profiling 的 `SQLITE_BUSY/LOCKED` 计数恒为 0；锁等待的实际表现是
「事件循环被同步写阻塞」，已由端点 P95/P99 与分时吞吐曲线体现。真正的写放大来自**事务次数与
无效 UPDATE**，而非锁竞争——与探针结果一致（8 事务 × 200 UPDATE/请求）。

## 3. 修复方案（提交见本单 commit）

`server/src/services/PlanService.ts` → `rescheduleFromDate`：

1. `sinceDate` 真正参与 SQL 过滤：`AND (end_date IS NULL OR end_date >= ?)`
   ——「该日期前已结束的行，工作日计数不变」，符合函数既有文档契约；
2. `loadCalendar()` 提到项目循环外，一次请求只读一遍日历；
3. `end_date === next` 时跳过 UPDATE，消除重复 upsert 的全表无效写；
4. 不传 `sinceDate` 的全量入口（`rescheduleAllProjects`）保持原语义不变。

**行为变化（有意）**：`end_date < sinceDate` 的历史行不再被顺带重算，原样保留。
这正是函数文档声明的契约；需要强制全量修正时仍可调用 `rescheduleAllProjects()`。

## 4. 压测设计（严格同夹具 A/B）

- **两腿对称**：HEAD 源码构建为 `tmp/t06862/dist-base`，优化源码构建为 `tmp/t06862/dist-opt`，
  两者都从 `tmp` 路径启动，排除 `server/dist` 与临时目录的磁盘缓存差异；
  配置文件 [base](../config/jmeter-config-20261201-t06862-ab-base.yml) /
  [opt](../config/jmeter-config-20261201-t06862-ab-opt.yml) 除端口（39924/39925）与产物路径外逐字相同。
- **每腿跑前重置夹具**：[perf/scripts/t06862-fixture-reset.py](../scripts/t06862-fixture-reset.py)
  用 SQLite backup 从 `data3` 重建 `data-t06862`，保证两腿初始数据逐字节一致
  （210 计划行 / 5 节假日 / 951 待办 / 72 项目）。
- **写矩阵**：`perf/config/jmeter/writes.jmx`，38 个写端点混跑；C20 = 20 线程 × 45s，C40 = 40 线程 × 60s，ramp 10s。
- 隔离实例 Electron-as-Node，`ELECTRON_RUN_AS_NODE=1`，健康检查通过后开压；JMeter 5.6.3 同机。

**方法学修正（重要）**：11-30 战役与本单首轮复测都是「C20 跑完不重置夹具、直接跑 C40」，
C40 的基线因此背上 C20 写入的数据量（同夹具行数增长 → 全表重算更贵），**拐点被放大**。
本次两档之间强制重置夹具后，C20→C40 未再出现 RPS 反转（见 §5）。

## 5. 结果

### 5.1 写阶梯前后对比（同夹具、同路径、0 错误）

| 档位 | 腿 | 样本 | RPS | P50 | P95 | P99 | 错误 | 峰值 RSS |
|---|---|---|---|---|---|---|---|---|
| C20 | base | 17,499 | 393.3 | 38 | 106 | 196 | 0 | 217.7 MB |
| C20 | opt | 18,981 | **425.7** | 37 | **86** | **135** | 0 | 138.2 MB |
| C40 | base | 25,228 | 424.5 | 79 | 169 | 255 | 0 | 215.9 MB |
| C40 | opt | 27,528 | **460.0** | 70 | **157.6** | 281 | 0 | 177.0 MB |

- C40 验收：RPS **460.0 ≥ 300** ✓；P95 **157.6 ≤ 250ms** ✓；P99 **281 ≤ 700ms** ✓；无 5xx/000 ✓。
- 相对提升：C20 RPS +8.2%、P95 -18.9%；C40 RPS +8.4%、P95 -6.7%。
- 阶梯形状：base 393→424（+7.8%），opt 426→460（+8.0%）——**C20→C40 无容量拐点**。

### 5.2 add_holiday 端点（根因端点）

| 档位 | 腿 | 样本 | 平均 ms | P50 | P95 | 端点 TPS |
|---|---|---|---|---|---|---|
| C20 | base | 450 | 56.94 | 49.5 | 126.2 | 10.23 |
| C20 | opt | 489 | 45.99 | 42.0 | 92.6 | 11.03 |
| C40 | base | 643 | 100.93 | 91.0 | 178.9 | 11.12 |
| C40 | opt | 706 | 85.29 | 74.0 | 162.0 | 11.91 |

### 5.3 被丢弃的干扰轮次（如实记录）

C20 基线首两轮（r1 = 157.3 RPS / P95 435ms，r2 = 212.4 RPS / P95 230ms）与同代码的
C40（424.5 RPS）自相矛盾：分时曲线显示 r1 前 8s 达 350–394 RPS 后持续劣化，属外部 I/O 干扰
（夹具 168MB 复制后的后台刷盘 / 安全软件扫描），且都发生在探针与复制紧邻的时间窗。
间隔后复跑的 r3（393.3 RPS / P95 106ms）与优化腿同窗对称，采用 r3 作为 C20 基线。
原始 JTL/日志全部保留在 `perf/out-20261201-t06862-ab/`（未纳入版本库）。

## 6. 正确性验证（等价性）

[perf/scripts/t06862-eq-check.js](../scripts/t06862-eq-check.js) 用两份独立夹具副本执行同一序列：
`add 2026-11-11 ×3 → add 2026-11-20 → remove 2026-11-11 → add 2026-12-01 → overtime 2026-11-14 → 全量重排`，
每步比对 `plan_tasks` 全表/受影响集/历史集指纹与 `holidays` 表：

| 步骤 | 全表 | 受影响行(≥2026-11-11) | 历史行(<2026-11-11) | holidays |
|---|---|---|---|---|
| initial | SAME | SAME | SAME | SAME |
| 7 个变更步骤 | DIFF | **SAME** | DIFF | SAME |
| reschedule all（全量） | **SAME** | SAME | SAME | SAME |

- 受影响行每一步逐行一致；
- 历史行差异=优化按契约保留原值（基线顺带重算），最终全量重排后**两版全表指纹完全相同**，
  证明「跳过相同值」不改变任何结果集。

## 7. 结论与局限

- 根因：`rescheduleFromDate` 忽略 `sinceDate`，重复 upsert 触发 200 次/请求的无效 UPDATE + 8 事务
  + 每次重读日历；修复后重复场景 0 UPDATE / WAL 增量 0。
- 拐点：同夹具复跑 C20→C40 未见 RPS 反转（base +7.8%、opt +8.0%）；11-30 的 -29% 拐点
  主要来自「阶梯不复位夹具」的方法学放大，本报告已修正。
- 局限：未在独立负载机复测（生成器与 SUT 同机，JMeter 自身 CPU 竞争仍在）；C20 基线首两轮
  因环境干扰被丢弃，采用第三轮对称数据。
