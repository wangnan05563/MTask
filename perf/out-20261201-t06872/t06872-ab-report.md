# T06872 Git 查询结果缓存 — before/after 复测报告（2026-12-01）

## 1. 背景与根因

2026-11-30 全端点性能战役报告第 4 节：仓库发现已有 30s TTL，但 `GET /api/git/log`
（`queryGitLog`）与 `POST /api/plans/code-review-lecture/git-authors`（`queryGitAuthors`）
没有任何请求间复用——每次调用都 fork git 子进程并遍历历史。弹窗重复打开、并发刷新时
P95 被进程启动与历史遍历拖高。

## 2. 修复方案（本单交付，提交 d06d45e）

`server/src/services/lectureGitLog.ts` + `server/src/routes/gitLinks.ts`：

1. **10s 短 TTL 结果缓存**（成功结果才写，容量 128，按插入序淘汰）；键含仓库绝对路径、
   head、all、skip、limit、search、repoSub，长度前缀拼接防碰撞。
2. **仓库状态签名失效**：命中前 stat `.git/HEAD`、`.git/index`、`.git/logs/HEAD` 的 mtime
   （worktree 的 `.git` 文件解析 gitdir）——提交、切分支、暂存都会改变签名并立即失效。
3. **single-flight**：同键并发合并为一次 git 取数。
4. **手动刷新**：`refresh: true` / `?refresh=1` 显式绕过缓存。
5. 失败结果与签名不可得时不缓存（配置修复/新建分支后立即生效）。
6. 命中时响应新增可选 `cached: true`，其余字段不变，前端零改动。

## 3. 压测设计

- 隔离实例 39876（`server/dist`，Electron-as-Node），夹具为临时 git 仓库 + 项目
  `t06872-project`，只读端点 `GET /api/git/log`。
- 同机 10 并发 × 120 请求，0 错误，串行执行两腿。
- **before 腿**：`skip` 变化 + `refresh=1`，强制每请求走完整 git 取数（等价无缓存原始路径）。
- **after 腿**：同参数重复请求（真实前端交互：重复打开弹窗/并发刷新命中缓存）。
- 脚本：[perf/scripts/t06872-bench.py](../scripts/t06872-bench.py)；逐请求明细见
  `before-requests.csv` / `after-requests.csv`，汇总见 `summary.json`。

## 4. 结果

| 腿 | 样本 | 并发 | 错误 | 平均 ms | P50 | P95 | 最大 | RPS |
|---|---|---|---|---|---|---|---|---|
| before（无缓存等价） | 120 | 10 | 0 | 983.3 | 914.0 | **1504.0** | 1506.4 | 9.68 |
| after（缓存命中） | 120 | 10 | 0 | 20.5 | 20.9 | **27.9** | 31.1 | 441.9 |

- P95：1504.0ms → 27.9ms（-98.1%），达到验收目标 **P95 < 300ms**。
- RPS：9.68 → 441.9（约 45.6 倍）。

## 5. 缓存正确性回归（t06872-behavior-check.log）

- 命中/刷新：首 1549.7ms（无 cached）→ 二次 3.9ms（cached=true）→ refresh 1002.0ms（无 cached）。
- 提交失效：新增 `third commit` 后未命中，返回列表包含该提交。
- 分支隔离：新分支 head 首次未命中、二次命中；不同 head 不串键。
- authors：首次 437.5ms → 命中 3.9ms → refresh 340.9ms。
- 失败不缓存：不存在分支返回 `bad-revision`，创建该分支后立即成功（未命中）。
- single-flight：`refresh=1` 同键 6 并发总耗时 794ms（单个 ~770–785ms，无 6 倍叠加）。

## 6. 结论与局限

- 验收满足：P95 27.9ms < 300ms；失效用例全部通过；before/after 数据与脚本已按 perf 目录留存。
- 远端 `git fetch` 引起的 refs 变化不在 mtime 签名覆盖内，由 10s TTL 兜底（最大陈旧 10s）。
- 本压测为同端点 HTTP 并发近似（与 perf 战役同机口径一致），未使用 JMeter 夹具。
