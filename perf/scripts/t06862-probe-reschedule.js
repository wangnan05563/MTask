/**
 * T06862 profiling 探针：量化单次「新增节假日」触发的写路径成本。
 *
 * 为什么直接调用服务而非走 HTTP：压测只能看到端到端延迟，无法区分 SQL 条数/事务数；
 * 本探针在 better-sqlite3 原型上挂钩，统计一次 addHoliday 内部的 prepare/run/all、
 * 事务边界与 UPDATE 命中数，作为拐点归因的前后对照证据。
 *
 * 用法（必须用 Electron 内置 Node，ABI 与生产一致）：
 *   ELECTRON_RUN_AS_NODE=1 electron.exe probe-reschedule.js <dist目录> <数据目录>
 */
const path = require('node:path');

const distDir = path.resolve(process.argv[2]);
const dataDir = path.resolve(process.argv[3]);
process.env.MTask_DATA_DIR = dataDir;
process.env.MTASK_SKIP_STARTUP_MAINTENANCE = '1';

const Database = require('better-sqlite3');

const stats = {
  prepare: 0,
  run: 0,
  all: 0,
  get: 0,
  updatePlanTasks: 0,
  updateOther: 0,
  insertHolidays: 0,
  selectPlanTasks: 0,
  transactionCalls: 0,
  sqlCalls: {},
};

function note(sql) {
  const key = sql.replace(/\s+/g, ' ').trim().slice(0, 80);
  stats.sqlCalls[key] = (stats.sqlCalls[key] || 0) + 1;
}

const origPrepare = Database.prototype.prepare;
Database.prototype.prepare = function (sql) {
  stats.prepare += 1;
  return origPrepare.call(this, sql);
};

const origTx = Database.prototype.transaction;
Database.prototype.transaction = function (fn) {
  const wrapped = origTx.call(this, fn);
  return function (...args) {
    stats.transactionCalls += 1;
    return wrapped.apply(this, args);
  };
};

const memDb = new Database(':memory:');
const StmtProto = Object.getPrototypeOf(memDb.prepare('SELECT 1'));
memDb.close();
for (const method of ['run', 'all', 'get', 'iterate']) {
  const orig = StmtProto[method];
  StmtProto[method] = function (...args) {
    stats[method] += 1;
    const sql = this.source || '';
    note(sql);
    if (/^\s*update\s+plan_tasks/i.test(sql)) stats.updatePlanTasks += 1;
    else if (/^\s*update\s+/i.test(sql)) stats.updateOther += 1;
    if (/^\s*insert\s+into\s+holidays/i.test(sql)) stats.insertHolidays += 1;
    if (/^\s*select[\s\S]*from\s+plan_tasks/i.test(sql)) stats.selectPlanTasks += 1;
    return orig.apply(this, args);
  };
}

const { PlanService } = require(path.join(distDir, 'services', 'PlanService.js'));
const { getDb } = require(path.join(distDir, 'db', 'connection.js'));
const db = getDb();

const fs = require('node:fs');
const walPath = path.join(dataDir, 'mtask.db-wal');
function walBytes() {
  try {
    return fs.statSync(walPath).size;
  } catch {
    return 0;
  }
}

function measure(label, fn) {
  for (const k of ['prepare', 'run', 'all', 'get', 'updatePlanTasks', 'updateOther', 'insertHolidays', 'selectPlanTasks', 'transactionCalls']) {
    stats[k] = 0;
  }
  stats.sqlCalls = {};
  // WAL 增量是写放大的直接旁证：无效 UPDATE 也会各写一页，重复 upsert 场景下差距最大
  const wal0 = walBytes();
  const t0 = process.hrtime.bigint();
  fn();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const walKb = Number(((walBytes() - wal0) / 1024).toFixed(1));
  console.log(JSON.stringify({
    label,
    ms: Number(ms.toFixed(2)),
    walKb,
    ...stats,
    sqlTop: Object.entries(stats.sqlCalls)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([sql, n]) => ({ n, sql })),
  }));
}

// 首次：holidays 插入 + 该日期之后结束的行都要重算
measure('first-add', () => PlanService.addHoliday('2026-11-11', 'perf-holiday', 'holiday'));
// 真实压测场景是固定 body 反复 POST：重复 upsert 优化前仍全表重算，最能暴露写放大
for (let i = 0; i < 5; i++) {
  measure(`repeat-add-${i + 1}`, () => PlanService.addHoliday('2026-11-11', 'perf-holiday', 'holiday'));
}

const row = db.prepare("SELECT COUNT(*) AS n FROM plan_tasks WHERE archived=0 AND (end_date IS NULL OR end_date >= '2026-11-11')").get();
console.log(JSON.stringify({ label: 'fixture', affectedRows: row.n }));
db.close();
