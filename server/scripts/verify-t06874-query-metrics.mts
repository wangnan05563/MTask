/**
 * T06874 门禁：查询级指标容量、覆盖提示、慢查询明细上限与 reset。
 *
 * 用内存库真实跑 2005 条查询，验证：
 * - MTASK_QUERY_SAMPLES 可配置容量；环形缓冲覆盖后 dropped/truncated 可见；
 * - slowLimit 与分组 limit 分离；
 * - reset 清空样本与 dropped；
 * - 慢 SQL 日志按 10s 节流（同一批查询最多打印一条）。
 */
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

process.env.MTASK_QUERY_SAMPLES = '2000';
process.env.MTASK_SLOW_SQL_MS = '0';
process.env.MTASK_QUERY_METRICS = '1';

const { instrumentDatabase, queryMetricsSnapshot, resetQueryMetrics } = await import(
  '../src/util/db-query-metrics.ts'
);

const warnLines: string[] = [];
const originalWarn = console.warn;
console.warn = (...args: unknown[]) => {
  warnLines.push(args.map(String).join(' '));
};

try {
  const db = new Database(':memory:');
  instrumentDatabase(db);
  const stmt = db.prepare('SELECT ? AS x');
  for (let i = 0; i < 2005; i += 1) stmt.get(i);

  const snap = queryMetricsSnapshot({ windowMs: 60_000, limit: 1, slowLimit: 3 });
  assert.equal(snap.capacity, 2000, '容量应来自 MTASK_QUERY_SAMPLES');
  assert.equal(snap.total, 2000, '环形缓冲只保留最后 2000 条');
  assert.equal(snap.dropped, 5, '覆盖计数应记录 5 条');
  assert.equal(snap.truncated, true, '发生覆盖时 truncated 必须为 true');
  assert.equal(typeof snap.coverageMs, 'number');
  assert.ok(snap.coverageMs >= 0, 'coverageMs 不能为负');
  assert.ok(snap.oldestAt, '有样本时应返回最早样本时间');
  assert.equal(snap.bySql.length, 1, '同一 SQL 应聚成一组');
  assert.equal(snap.recentSlow.length, 3, 'slowLimit 应独立限制慢查询明细');
  assert.equal(snap.slow, 2000, '阈值 0 时所有样本都算慢查询');
  assert.ok(warnLines.length <= 2, `慢 SQL 日志应节流，实际 ${warnLines.length} 条`);

  resetQueryMetrics();
  const cleared = queryMetricsSnapshot({ windowMs: 60_000, limit: 1, slowLimit: 1 });
  assert.equal(cleared.total, 0, 'reset 后不应有样本');
  assert.equal(cleared.dropped, 0, 'reset 后 dropped 归零');
  assert.equal(cleared.truncated, false, 'reset 后 truncated 为 false');
  assert.equal(cleared.oldestAt, null, 'reset 后 oldestAt 为 null');

  db.close();
  originalWarn('[verify:t06874] PASS 2005 条样本 / capacity=2000 / slowLimit=3 / reset 归零');
} finally {
  console.warn = originalWarn;
}
