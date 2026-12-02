// T06475 门禁脚本：运行收口/节点健康度、缺陷任务联动、测试资产沉淀/恢复/归档/彻底删除（PRD §4.7、§4.12、FR-CLOSE-01/02、FR-ARCH-03）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-close-archive.mts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06475-gate-'));
process.env.MTask_DATA_DIR = DIR;
process.env.MTASK_TEST_AI_TOOL = '';

const { initSchema } = await import('../../server/src/db/schema');
const { getDb, closeDb } = await import('../../server/src/db/connection');
const { finishRun, computeNodeHealth, TestRunError } = await import('../../server/src/services/TestRunService');
const { createIssueFromRun, updateIssueStatus, verifyIssue, TestIssueError } = await import(
  '../../server/src/services/TestIssueService'
);
const { snapshotProject, restoreProject, archiveProject, listBatches, purgePreview, purgeBatch, getBatch } = await import(
  '../../server/src/services/TestArchiveService'
);

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) {
    pass += 1;
    console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name} :: ${detail}`);
  }
};

initSchema();
const db = getDb();
const t0 = new Date().toISOString();
db.prepare(
  `INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived)
   VALUES (?,?,?,?,?,?,?,?,?,?,0)`,
).run('p1', 'MTask', '', 0, 10, t0, t0, 'mtask', resolve(process.cwd()), 1);

const mapId = 'map-1';
db.prepare(
  `INSERT INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,created_at,updated_at)
   VALUES (?,?,?,?,?,?,1,'published',?,?,?)`,
).run(mapId, 'ui', 'mtask', 'p1', 'project', 'project:p1', 'v1', t0, t0);
const nodeId = 'node-plan';
db.prepare(
  `INSERT INTO test_map_nodes (id,test_type,map_id,project_id,level,code,title,route,entry,source_refs,fingerprint,confidence,origin,status,health,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
).run(nodeId, 'ui', mapId, 'p1', 'page', 'page:plan', '计划', 'plan', '计划', '["x#Plan"]', 'fp', 0.9, 'auto', 'active', 'untested', t0, t0);

const taskId = 'task-test-1';
db.prepare(
  `INSERT INTO tasks (id,task_no,project_id,title,description,priority,status,created_at,updated_at)
   VALUES (?,?,?,?,?,?, 'todo', ?, ?)`,
).run(taskId, 'T90001', 'p1', '[测试] 计划页冒烟', '', 'normal', t0, t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run(taskId, '测试', t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run(taskId, 'UI自动化', t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run(taskId, '重要', t0);
db.prepare(
  `INSERT INTO test_task_meta (task_id,test_type,node_id,map_id,product_key,granularity,test_kind,created_at,updated_at)
   VALUES (?,?,?,?,?,?, 'ui_e2e', ?,?)`,
).run(taskId, 'ui', nodeId, mapId, 'mtask', 'function', t0, t0);
db.prepare(
  `INSERT INTO test_task_dedupe (dedupe_key,task_id,test_type,node_id,granularity,target_project_id,product_key,created_at)
   VALUES (?,?,?,?,?,?,?,?)`,
).run('dedupe-1', taskId, 'ui', nodeId, 'function', 'p1', 'mtask', t0);
db.prepare(
  `INSERT INTO test_map_node_tombstones (test_type,scope_key,code,reason,replaced_by,map_id,created_by,created_at)
   VALUES ('ui','project:p1','page:old','deprecate','',?, 'gate', ?)`,
).run(mapId, t0);

const insertRun = (id: string, status: string, mode = 'full') => {
  db.prepare(
    `INSERT INTO test_runs (id,test_type,task_id,project_id,node_id,map_id,status,mode,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, 'ui', taskId, 'p1', nodeId, mapId, status, mode, t0, t0);
};
const insertStep = (id: string, seq: number, status: string) => {
  db.prepare(
    `INSERT INTO test_run_steps (id,test_type,run_id,seq,kind,status,title,created_at,updated_at)
     VALUES (?,?,?,?, 'assertion', ?,?,?,?)`,
  ).run(id, 'ui', 'run-1', seq, status, '登录后看到仪表盘', t0, t0);
};

// ---- 运行收口 + 健康度 ----
insertRun('run-1', 'running');
insertStep('step-1-1', 1, 'failed');
const finish1 = finishRun('run-1', {
  testType: 'ui',
  status: 'failed',
  durationMs: 1200,
  counts: { totalCases: 1, passed: 0, failed: 1, assertionsTotal: 1, assertionsFailed: 1 },
  summary: '断言失败',
});
check('收口写终态 + 节点红', finish1.status === 'failed' && finish1.nodeHealth === 'red', JSON.stringify(finish1));
check('test_task_meta.health 同步 red', (db.prepare('SELECT health FROM test_task_meta WHERE task_id=?').get(taskId) as { health: string }).health === 'red', '');
const finishAgain = finishRun('run-1', { testType: 'ui', status: 'failed' });
check('重复收口幂等', finishAgain.alreadyFinished === true, JSON.stringify(finishAgain));

// ---- 失败转缺陷（幂等 + 建任务） ----
const issue1 = createIssueFromRun('run-1', {
  testType: 'ui',
  stepSeq: 1,
  title: '计划页断言失败',
  severity: 'P1',
  detail: '期望仪表盘，实际空白',
  createTask: true,
  actor: 'gate',
});
check('生成缺陷记录', issue1.created && issue1.issue.status === 'open' && issue1.issue.severity === 'P1', JSON.stringify(issue1.issue));
check('创建缺陷任务并关联', Boolean(issue1.defectTaskId) && issue1.issue.defect_task_id === issue1.defectTaskId && /^T\d+/.test(String(issue1.defectTaskNo)), `${issue1.defectTaskNo}`);
const issue1Again = createIssueFromRun('run-1', { testType: 'ui', stepSeq: 1, title: '重复点击' });
check('同一 run+step 去重', issue1Again.created === false && issue1Again.issue.id === issue1.issue.id, issue1Again.issue.id);

// ---- 回归通过 → 缺陷 verified + 节点绿 ----
insertRun('run-2', 'running', 'regression');
const finish2 = finishRun('run-2', {
  testType: 'ui',
  status: 'passed',
  counts: { totalCases: 1, passed: 1, assertionsTotal: 1, assertionsPassed: 1 },
});
check('回归通过 → 节点绿', finish2.nodeHealth === 'green', String(finish2.nodeHealth));
const verified = verifyIssue(issue1.issue.id, { testType: 'ui', regressionRunId: 'run-2' });
check('回归通过 → 缺陷 verified', verified.status === 'verified' && verified.regression_run_id === 'run-2', `${verified.status}/${verified.regression_run_id}`);
check('缺陷任务置 done', (db.prepare('SELECT status FROM tasks WHERE id=?').get(issue1.defectTaskId) as { status: string }).status === 'done', '');

// 回归失败 → 回退 open
insertRun('run-3', 'running', 'regression');
finishRun('run-3', { testType: 'ui', status: 'failed', counts: { totalCases: 1, failed: 1 } });
const issue2 = createIssueFromRun('run-3', { testType: 'ui', title: '回归仍失败', createTask: false });
try {
  verifyIssue(issue2.issue.id, { testType: 'ui', regressionRunId: 'run-3' });
  check('回归失败禁止 verified', false, '不应成功');
} catch (e) {
  check('回归失败禁止 verified', e instanceof TestIssueError && e.code === 'TEST_409_REGRESSION_FAILED', String(e));
}
check('回归失败缺陷回退 open', (db.prepare('SELECT status FROM test_issues WHERE id=?').get(issue2.issue.id) as { status: string }).status === 'open', '');
check('跨类型缺陷更新 404', (() => {
  try {
    updateIssueStatus(issue2.issue.id, { testType: 'performance', status: 'fixed' });
    return false;
  } catch (e) {
    return (e as { code?: string }).code === 'TEST_404_TEST_TYPE_MISMATCH';
  }
})(), '');

// ---- 沉淀 / 恢复 / 归档 ----
insertRun('run-4', 'queued');
const snap = snapshotProject('p1', 'gate');
check('沉淀批次 snapshotted', snap.state === 'snapshotted' && Boolean(snap.snapshot_at), `${snap.state}/${snap.snapshot_at}`);
check('在途 run 被阻塞', (db.prepare('SELECT status,error_code FROM test_runs WHERE id=?').get('run-4') as { status: string; error_code: string }).status === 'blocked', '');
const stats = JSON.parse(snap.stats_json) as { overall: { maps: number; runs: number; testTasks: number } };
check('批次统计含地图/运行/任务', stats.overall.maps === 1 && stats.overall.runs === 4 && stats.overall.testTasks === 1, JSON.stringify(stats.overall));

const restored = restoreProject('p1', 'gate');
check('恢复批次 active', restored.state === 'active' && Boolean(restored.restored_at), restored.state);
check('恢复不自动重跑', (db.prepare('SELECT status FROM test_runs WHERE id=?').get('run-4') as { status: string }).status === 'blocked', '');
const archived = archiveProject('p1', 'gate');
check('归档批次 archived', archived.state === 'archived' && Boolean(archived.archived_at), archived.state);
check('归档列表可见', listBatches({}).some((b) => b.id === archived.id), String(listBatches({}).length));

// ---- purge 预览 / 级联删除 ----
const preview = purgePreview(archived.id);
check('purge 预览计数', preview.delete.maps === 1 && preview.delete.runs === 4 && preview.delete.testTaskMeta === 1 && preview.delete.dedupe === 1, JSON.stringify(preview.delete));
check('purge 明确保留对象', preview.keep.includes('任务') && preview.keep.includes('计划') && preview.keep.includes('PRD 文档'), JSON.stringify(preview.keep));

const beforeAudit = (db.prepare('SELECT COUNT(*) AS c FROM test_audit_logs').get() as { c: number }).c;
const purged = purgeBatch(archived.id, 'gate');
check('purge 成功', purged.ok && !purged.alreadyPurged, JSON.stringify(purged.counts));
check('批次置 purged', getBatch(archived.id).state === 'purged', getBatch(archived.id).state);
check('测试地图/节点删除', (db.prepare('SELECT COUNT(*) AS c FROM test_maps WHERE project_id=?').get('p1') as { c: number }).c === 0
  && (db.prepare('SELECT COUNT(*) AS c FROM test_map_nodes WHERE map_id=?').get(mapId) as { c: number }).c === 0, '');
check('运行/步骤/缺陷级联删除', (db.prepare('SELECT COUNT(*) AS c FROM test_runs WHERE project_id=?').get('p1') as { c: number }).c === 0
  && (db.prepare('SELECT COUNT(*) AS c FROM test_issues WHERE id=?').get(issue1.issue.id) as { c: number }).c === 0, '');
check('墓碑删除', (db.prepare("SELECT COUNT(*) AS c FROM test_map_node_tombstones WHERE scope_key='project:p1'").get() as { c: number }).c === 0, '');
check('测试任务本体保留', (db.prepare('SELECT COUNT(*) AS c FROM tasks WHERE id=?').get(taskId) as { c: number }).c === 1, '');
check('缺陷任务本体保留', (db.prepare('SELECT COUNT(*) AS c FROM tasks WHERE id=?').get(issue1.defectTaskId) as { c: number }).c === 1, '');
check('测试标签移除、普通标签保留', (db.prepare("SELECT COUNT(*) AS c FROM task_tags WHERE task_id=? AND tag IN ('测试','UI自动化','性能测试')").get(taskId) as { c: number }).c === 0
  && (db.prepare("SELECT COUNT(*) AS c FROM task_tags WHERE task_id=? AND tag='重要'").get(taskId) as { c: number }).c === 1, '');
check('meta/dedupe 删除', (db.prepare('SELECT COUNT(*) AS c FROM test_task_meta WHERE task_id=?').get(taskId) as { c: number }).c === 0
  && (db.prepare('SELECT COUNT(*) AS c FROM test_task_dedupe WHERE task_id=?').get(taskId) as { c: number }).c === 0, '');
check('purge 追加审计、旧审计不动', (db.prepare("SELECT COUNT(*) AS c FROM test_audit_logs WHERE action='test.batch.purge'").get() as { c: number }).c === 1
  && beforeAudit >= 3, String(beforeAudit));
const again = purgeBatch(archived.id, 'gate');
check('重复 purge 幂等', again.alreadyPurged === true, JSON.stringify(again));

// ---- 活跃批次禁止 purge ----
const snap2 = snapshotProject('p1', 'gate');
restoreProject('p1', 'gate');
try {
  purgeBatch(snap2.id, 'gate');
  check('active 批次禁止 purge', false, '不应成功');
} catch (e) {
  check('active 批次禁止 purge', (e as { code?: string }).code === 'TEST_409_BATCH_NOT_ARCHIVED', String(e));
}

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
closeDb();
rmSync(DIR, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
