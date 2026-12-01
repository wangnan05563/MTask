# T06871 gzip 策略与大列表投影 — A/B 复测报告（2026-12-01）

## 1. 背景

2026-11-30 全端点性能战役 §4.1：gzip 是显著带宽优化但非普遍延迟优化——
核心读 C15 gzip RPS 375.65 / P95 81ms，identity RPS 554.79 / P95 54ms；
20 分钟配对载荷 -92.65%，但 SUT RSS 峰值 +19.7MB、CPU 均值 +7pp。
结论是「按响应大小/内容类型选择性启用，评估异步/流式压缩、阈值、ETag/304、减少全量 JSON」。

## 2. 本轮交付（提交待回填）

1. **阈值 1KB→2KB**（`server/src/index.ts`）：小响应不压缩，避免 CPU 成本大于带宽收益。
2. **压缩级别 6→3**：JSON 文本 3 级压缩率接近 6 级（同一 400KB 列表：5.1KB→6.5KB），
   CPU 约为其 1/3；C15 复测 gzip P95 与 identity 持平（见 §4）。
3. **大列表字段投影**（`server/src/routes/index.ts` + 移动端）：
   `GET /api/tasks?compact=1` 裁掉 `description` / `handle_result` 两个大字段
   （生产库均值 0.3KB / 2.4KB，最大 160KB）；移动首页列表改用 compact，
   详情抽屉按 `GET /tasks/by-no/:taskNo` 回拉全量，避免「编辑保存把既有结果覆盖为空」。
4. **ETag/304：确认既有能力，不重复实现**。Express 默认 weak ETag 已对 JSON 生效
   （HEAD 与新版均验证：带 `If-None-Match` 返回 304 无正文）；本轮尝试的自定义哈希
   在 A/B 中只增加每请求成本，已移除。
5. **异步压缩：评估后否决**。约 400KB 响应、C15 实测异步 `zlib.gzip`（4 线程池）：
   P50 410ms / P95 769ms，劣于同步 187ms / 338ms；维持同步并降级 level。

## 3. 压测设计

- 隔离实例：old=39871（HEAD `gzipSync` + 1KB）、new=39872（阈值 2KB + level 3），
  两套 dist 除 `index.js` 外一致，各自独立数据库副本（100 条 300B 描述 + 3KB 结果的任务）。
- 端点 `GET /api/tasks?limit=100`（约 400KB JSON），C15（15 并发 × 60–120 请求），0 错误。
- 两组请求均带 `Accept-Encoding: gzip` 并在客户端解压（模拟浏览器真实成本）。
- 交错多轮（old/new 交替 3 轮）取中位数，降低单轮方差；脚本见
  `perf/scripts/t06871-ab.py`、`t06871-ab2.py`、`t06871-gzip-vs-identity.py`。

## 4. 结果

### 4.1 新旧实现交错 A/B（C15，各 60 请求 ×3 轮）

| 腿 | 中位 P95 | 中位 RPS |
|---|---|---|
| old（HEAD：sync + 1KB） | 540.6ms | 38.9 |
| new（sync level3 + 2KB） | **271.3ms** | **64.3** |

单轮方差较大（old 303.9–657.8ms），但 new 三轮 255–352ms，未见系统性劣化，中位更优。

### 4.2 gzip vs identity（最终实现，C15，各 60 请求 ×3 轮）

| 模式 | 中位 P95 | 中位 RPS |
|---|---|---|
| identity | 271.8ms | 69.7 |
| gzip | 272.4ms | 59.0 |

P95 持平（+0.6ms），RPS 低约 15%（压缩 CPU），满足「低并发 P95 不劣化」。

### 4.3 载荷与内存

- 400KB 列表：410,891B → **6,497B（-98.4%）**，保持 ≥90% 下降。
- compact 投影：完整 410,891B → **77,291B（18.8%）**，再经 gzip 仅 4,020B。
- gzip 压测（120 请求）前后 SUT 工作集：108.7MB → 107.6MB（**-1.1MB**，增量 <10MB）。

### 4.4 正确性

- 小响应（421B）不压缩；大响应 `Content-Encoding: gzip` 且可正常解压。
- ETag：`W/"..."`，`If-None-Match` 返回 304、body 0 字节；gzip/identity 两种编码均命中。
- compact：响应不含 `description`/`handle_result`；移动首页 100 条列表正常渲染，
  详情抽屉描述（300B）与处理结果（3KB）经 `/tasks/by-no` 全量回填，保存不会覆盖为空。

## 5. 结论与局限

- 验收满足：载荷下降 98.4%（≥90%）、C15 P95 不劣化（gzip 272.4 vs identity 271.8ms）、
  RSS 增量 -1.1MB（<10MB）；ETag/304 与投影均有可用性验证。
- 局限：单机与进程内压测（与 perf 战役同机口径一致），未跑 JMeter 夹具；
  C60 高并发档未复测（本单验收锚定 C15）。
- 异步压缩仅在本单端点/档位被否决，超大导出类响应不在本结论覆盖范围。
