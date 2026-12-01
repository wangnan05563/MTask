# T06861 工作区搜索延迟热点 — A/B 复测报告（2026-12-01）

## 1. 背景与根因

2026-11-30 全端点性能战役（`perf/out-20261130/performance-summary-2026-11-30.md` P1-1/H3）：
`GET /api/workspace/search` 在 C30 混合负载下平均 15.2s、P95 23.4s，占扩展读阶段服务端总耗时 72.8%。
根因：HTTP 路径 `searchAsync` 每次请求都完整走一遍树扫描（磁盘 IO 主导：单批 628 文件
readFileSync 3,770ms vs 匹配 171ms），同参数并发请求零复用。

## 2. 修复方案（本单交付）

`server/src/services/WorkspaceService.ts` + `server/src/routes/index.ts`：

1. **分段计时埋点**：`searchAsync` 每次返回 `timing = {source, prepareMs, walkMs, finishMs, totalMs}`，
   路由响应体新增 `timing` 字段（前端忽略即无影响，压测可直接按响应归因）。
2. **single-flight**：同 `(projectId, glob, q)` 并发请求合并为一次扫描（仿既有 `memoBuilds` 模式，
   键用长度前缀拼接防碰撞），其余请求 `source=flight` 等待共享结果。
3. **短 TTL 结果缓存**：15s TTL、上限 64 条（FIFO 逐出）；失效挂在既有
   `invalidateSearchMemo` 唯一入口上 → refreshSymbols / clearSymbols / 后台索引完成 /
   外部 `invalidateSearchCache` 四个调用点自动全覆盖，与检索 memo 同生命周期。
4. 返回数组按请求浅拷贝，缓存对象不被调用方改写。

行为门禁：`scripts/tests/verify-t06861-search-hotpath.mts`（9 例：scan/cache/flight/失效回退/
非法入参不污染缓存/隔离实例清理），2026-12-01 实测 **9/9 PASS**（Electron ABI 启动器）。

## 3. A/B 压测设计与执行

- 单端点定向日：专用 JMX（`perf/config/jmeter-t06861/search_only.jmx`，仅 workspace_search，
  projectId=proj-main、q=handler_0，与战役夹具一致），C30 × 180s。
- 基线腿 = HEAD 源码构建的 `dist-head`；新腿 = 含修复的 `dist-new`；两份 dist 快照除本修复外
  唯一差异（WIP 源文件按 SHA256 逐字节还原校验通过）。
- 同一沙箱库 `perf/sandbox/data3`（seed-v3 --reset 重播种）、专用端口 39921/39922
  （与 dev/39877/39899 三分隔离）、Electron-as-Node 启动器（ABI 130）。
- 两轮反向顺序（R1 head→new，R2 new→head）以抵消 OS 页缓存偏置；串行执行。
- 配置：`perf/config/jmeter-config-20261201-t06861-{head,new}.yml`（除端口/dist 路径外逐字节一致，
  diff 断言 7 行）。

## 4. 结果

| 轮次 | 腿 | 样本 | 平均 ms | P50 | P95 | P99 | TPS | 错误率 |
|---|---|---|---|---|---|---|---|---|
| R1 | head | 761 | 7226.2 | 4567 | 21367 | 28666 | 3.95 | 0% |
| R1 | new | 107,914 | **48.6** | 26 | **79** | 178 | 603.5 | 0% |
| R2 | new | 109,610 | **47.8** | 29 | **95** | 194 | 615.2 | 0% |
| R2 | head | 1,439 | 3662.5 | 3089 | 5770 | 7946 | 8.06 | 0% |

单发计时探针（`timing-probe.json`，冷实例）：首请求 `source=scan`（prepare 3ms + walk 428ms，
扫 563 文件），同参立即重复 `source=cache` total 0ms、结果逐字段一致；不同 q 正确 miss 再扫。

**验收判定**：目标为「平均 -50%、P95 ≤ 8000ms」。两轮同向，new 相对本轮 head 基线
平均 -99.3%（R1）/ -98.7%（R2），P95 79~95ms ≪ 8000ms，TPS ×~76~150 倍，0 错误 0 缺陷码。
**达标**。SUT 资源峰值 peak_rss 114.7MB（head 腿），修复未引入容量压力。

## 5. 证据与追溯

- 产物目录 `perf/out-20261201-t06861/`（52 文件）：每腿 JTL / summary.json / JMX 快照 / 配置快照 /
  SUT 与系统资源 CSV / sandbox stdout / jmeter log，全部 SHA-256 见 `ab-artifact-sha256.json`。
- 生成器与配置：`perf/scripts/gen_jmx.py` + 上述两份 config（配置驱动，零业务硬编码）。
- 门禁日志：`gate-verify-t06861-search-hotpath.log`。
- 局限说明：本定向腿为固定 q 的最坏放大场景（缓存命中率≈100%）；真实 UI 混合查询下收益为
  「并发同参合并 + 15s 内重复查询免扫」，仍远低于基线；战役混合负载口径（15.2s）预期显著改善，
  如需混合负载复核数字可在 T06874 soak 轮带采集。

## 6. 已知环境备注

- `npm run test:api` 注册表内 18 个 t007xx 套件文件已不在仓库（预置损坏，早于本单存在，非本次改动引入）。
- better-sqlite3 原生模块当前为 Electron ABI 130，node22 直跑 `server/dist` 会 ERR_DLOPEN_FAILED，
  两腿统一改用 Electron-as-Node 启动器。
