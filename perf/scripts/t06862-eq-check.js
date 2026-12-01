/**
 * T06862 等价性验证：对基线/优化两版执行同一组节假日变更序列，
 * 逐步比对 plan_tasks.end_date 全表指纹与 holidays 内容。
 *
 * 为什么用全表指纹而不是抽样：重排逻辑的正确性体现在「所有行最终落点」，
 * 只要有一行被错误跳过或错误顺延，指纹就会不同。
 *
 * 用法：ELECTRON_RUN_AS_NODE=1 electron.exe eq-run.js <dist目录> <数据目录>
 */
const path = require('node:path');
const { createHash } = require('node:crypto');

const distDir = path.resolve(process.argv[2]);
const dataDir = path.resolve(process.argv[3]);
process.env.MTask_DATA_DIR = dataDir;
process.env.MTASK_SKIP_STARTUP_MAINTENANCE = '1';

const { PlanService } = require(path.join(distDir, 'services', 'PlanService.js'));
const { getDb } = require(path.join(distDir, 'db', 'connection.js'));
const db = getDb();

function fingerprint() {
  const rows = db.prepare('SELECT id, start_date, duration_days, end_date FROM plan_tasks ORDER BY id').all();
  const hash = (list) => createHash('md5').update(list.map((r) => `${r.id}|${r.start_date}|${r.duration_days}|${r.end_date}`).join('\n')).digest('hex');
  // 按「是否落在本次 since 边界之后」分组：优化承诺只改受影响行，历史行必须原样保留；
  // 最后一步全量重排则要求两版全表指纹一致，用于证明跳过相同值不改变结果集。
  const affected = rows.filter((r) => r.end_date != null && r.end_date >= '2026-11-11');
  const history = rows.filter((r) => r.end_date == null || r.end_date < '2026-11-11');
  const hol = db.prepare('SELECT date, name, kind FROM holidays ORDER BY date').all()
    .map((h) => `${h.date}|${h.name}|${h.kind}`).join(',');
  return {
    rows: rows.length,
    fullMd5: hash(rows),
    affectedMd5: hash(affected),
    affectedRows: affected.length,
    historyMd5: hash(history),
    holidays: hol,
  };
}

const steps = [
  ['add 2026-11-11 #1', () => PlanService.addHoliday('2026-11-11', 'perf-holiday', 'holiday')],
  ['add 2026-11-11 #2', () => PlanService.addHoliday('2026-11-11', 'perf-holiday', 'holiday')],
  ['add 2026-11-11 #3', () => PlanService.addHoliday('2026-11-11', 'perf-holiday', 'holiday')],
  ['add 2026-11-20', () => PlanService.addHoliday('2026-11-20', 'perf-holiday-2', 'holiday')],
  ['remove 2026-11-11', () => PlanService.removeHoliday('2026-11-11')],
  ['add 2026-12-01', () => PlanService.addHoliday('2026-12-01', 'perf-holiday-3', 'holiday')],
  ['overtime 2026-11-14', () => PlanService.addHoliday('2026-11-14', 'perf-overtime', 'overtime')],
  // 不传 sinceDate = 全量重排：两版实现路径不同（过滤 vs 不过滤、跳改变 vs 全 UPDATE），结果必须逐行一致
  ['reschedule all', () => PlanService.rescheduleFromDate()],
];

console.log(JSON.stringify({ step: 'initial', ...fingerprint() }));
for (const [label, fn] of steps) {
  fn();
  console.log(JSON.stringify({ step: label, ...fingerprint() }));
}
db.close();
