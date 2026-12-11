// T06481 门禁脚本：测试资产随项目沉淀/恢复/归档/彻底删除联动（PRD §4.12、FR-ARCH-01/03、AC-38/39/40/41）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-archive-link.mts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06481-gate-'));
process.env.MTask_DATA_DIR = DIR;
process.env.MTASK_TEST_AI_TOOL = '';

const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { startAnalyze, getJob, publishMap, listMaps } = await import('../../server/src/services/TestMapAnalyzeService');
const { createDraft, listDrafts } = await import('../../server/src/services/TestDraftService');
const { snapshotProject, restoreProject, getBatch, statsForProject, purgePreview, purgeBatch } = await import('../../server/src/services/TestArchiveService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};

initSchema();
const db = getDb();
const t0 = new Date().toISOString();
db.prepare(
  `INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived,history_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
).run('p1', 'MTask', '', 0, 10, t0, t0, 'mtask', resolve(process.cwd()), 1, 0, null);

const wait = async (jobId: string) => {
  let v = getJob(jobId);
  for (let i = 0; i < 400 && v?.status === 'running'; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    v = getJob(jobId);
  }
  return v;
};

const job = startAnalyze({ projectId: 'p1', testType: 'ui', createdBy: 'gate' });
await wait(job.jobId);
publishMap(job.mapId, 'gate');
const draft = createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'function', name: '归档联动' });
db.prepare('UPDATE test_drafts SET status=? WHERE id=?').run('reviewing', draft.draft.id);

// 测试任务 + 标签 + meta + dedupe
db.prepare(`INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`)
  .run('task-1', 'T90001', 'p1', '测试任务', 'normal', t0, t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run('task-1', '测试', t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run('task-1', 'UI自动化', t0);
db.prepare(
  `INSERT INTO test_task_meta (task_id,test_type,draft_item_id,node_id,map_id,product_key,granularity,test_kind,fingerprint,dedupe_key,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
).run('task-1', 'ui', draft.items[0].id, draft.items[0].node_id, job.mapId, 'mtask', 'function', 'ui_e2e', draft.items[0].dedupe_key, draft.items[0].dedupe_key, t0, t0);
db.prepare(
  `INSERT INTO test_task_dedupe (dedupe_key,task_id,test_type,node_id,granularity,target_project_id,product_key,created_at)
   VALUES (?,?,?,?,?,?,?,?)`,
).run(draft.items[0].dedupe_key, 'task-1', 'ui', draft.items[0].node_id, 'function', 'p1', 'mtask', t0);

// 在途 run（带租约）
db.prepare(
  `INSERT INTO test_runs (id,test_type,task_id,project_id,node_id,map_id,status,progress,lease_expire_at,created_at,updated_at)
   VALUES (?,?,?,?,?,?, 'running', 40, ?, ?,?)`,
).run('run-1', 'ui', 'task-1', 'p1', draft.items[0].node_id, job.mapId, t0, t0, t0);

// 产品地图（source_json 指明来源项目 p1）
db.prepare(
  `INSERT INTO test_maps (id,test_type,product_key,map_scope,scope_key,is_active,status,version,source_json,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
).run('map-product', 'ui', 'mtask', 'product', 'product:mtask', 1, 'published', 'v-product', JSON.stringify({ sources: [{ project_id: 'p1' }] }), t0, t0);

// 沉淀前：测试菜单可见
check('沉淀前地图可见', (listMaps({ testType: 'ui' }) as unknown[]).some((m) => (m as { id: string }).id === job.mapId), '');
check('沉淀前草稿可见', (listDrafts({ testType: 'ui' }) as unknown[]).some((d) => (d as { id: string }).id === draft.draft.id), '');

const before = statsForProject('p1').overall;
check('资产统计含地图/草稿/运行/测试任务', before.maps >= 1 && before.drafts >= 1 && before.runs === 1 && before.testTasks === 1, JSON.stringify(before));

// ---- 沉淀 ----
const snap = snapshotProject('p1', 'gate');
db.prepare('UPDATE projects SET history_at=? WHERE id=?').run(t0, 'p1');
check('批次状态 snapshotted', snap.state === 'snapshotted', snap.state);
check('运行中 run → blocked', (db.prepare("SELECT status,error_code,lease_expire_at FROM test_runs WHERE id='run-1'").get() as { status: string; error_code: string; lease_expire_at: string | null }).status === 'blocked', '');
check('blocked 原因 PROJECT_SNAPSHOTTED', (db.prepare("SELECT status,error_code,lease_expire_at FROM test_runs WHERE id='run-1'").get() as { status: string; error_code: string; lease_expire_at: string | null }).error_code === 'PROJECT_SNAPSHOTTED', '');
check('租约释放', (db.prepare("SELECT status,error_code,lease_expire_at FROM test_runs WHERE id='run-1'").get() as { status: string; error_code: string; lease_expire_at: string | null }).lease_expire_at === null, '');
check('测试菜单隐藏地图', !(listMaps({ testType: 'ui' }) as unknown[]).some((m) => (m as { id: string }).id === job.mapId), '');
check('测试菜单隐藏草稿', !(listDrafts({ testType: 'ui' }) as unknown[]).some((d) => (d as { id: string }).id === draft.draft.id), '');
check('includeHidden 仍可审计', (listMaps({ testType: 'ui', includeHidden: true }) as unknown[]).some((m) => (m as { id: string }).id === job.mapId), '');
check('数据未删除', statsForProject('p1').overall.maps === before.maps && statsForProject('p1').overall.drafts === before.drafts, JSON.stringify(statsForProject('p1').overall));
check('产品地图标 stale', (db.prepare("SELECT status FROM test_maps WHERE id='map-product'").get() as { status: string }).status === 'stale', '');
check('批次 stats 记录测试统计', JSON.parse(snap.stats_json).overall.maps >= 1, String(snap.stats_json).slice(0, 80));

// ---- 恢复 ----
const restored = restoreProject('p1', 'gate');
db.prepare('UPDATE projects SET history_at=NULL WHERE id=?').run('p1');
check('批次恢复 active', restored.state === 'active' && Boolean(restored.restored_at), restored.state);
check('项目回活跃', (db.prepare("SELECT history_at,archived FROM projects WHERE id='p1'").get() as { history_at: string | null; archived: number }).history_at === null, '');
check('地图按原 id 可见', (listMaps({ testType: 'ui' }) as unknown[]).some((m) => (m as { id: string }).id === job.mapId), '');
check('草稿按原 id 可见且状态保留', (listDrafts({ testType: 'ui' }) as unknown[]).some((d) => (d as { id: string }).id === draft.draft.id && (d as { status: string }).status === 'reviewing'), '');
check('被阻塞 run 保持终态不自动重跑', (db.prepare("SELECT status FROM test_runs WHERE id='run-1'").get() as { status: string }).status === 'blocked', '');
check('恢复后产品地图仍 stale', (db.prepare("SELECT status FROM test_maps WHERE id='map-product'").get() as { status: string }).status === 'stale', '');

// ---- 再次沉淀后彻底删除 ----
const snap2 = snapshotProject('p1', 'gate');
check('再次沉淀批次 snapshotted', snap2.state === 'snapshotted', snap2.state);
const preview = purgePreview(snap2.id);
check('purge 预览计数正确', preview.delete.maps >= 1 && preview.delete.drafts >= 1 && preview.delete.runs === 1 && preview.delete.testTaskMeta === 1 && preview.delete.dedupe === 1, JSON.stringify(preview.delete));
check('purge 保留对象明确', preview.keep.includes('任务') && preview.keep.includes('计划') && preview.keep.includes('PRD 文档') && preview.keep.includes('手工用例'), preview.keep.join(','));
const purged = purgeBatch(snap2.id, 'gate');
check('purge 成功', purged.ok && purged.alreadyPurged === false, JSON.stringify(purged.counts));
check('测试表已删', (db.prepare('SELECT COUNT(*) AS c FROM test_maps WHERE project_id=?').get('p1') as { c: number }).c === 0 && (db.prepare('SELECT COUNT(*) AS c FROM test_runs WHERE project_id=?').get('p1') as { c: number }).c === 0 && (db.prepare('SELECT COUNT(*) AS c FROM test_task_meta WHERE task_id=?').get('task-1') as { c: number }).c === 0 && (db.prepare('SELECT COUNT(*) AS c FROM test_task_dedupe WHERE task_id=?').get('task-1') as { c: number }).c === 0, '');
check('任务上的测试标签移除', (db.prepare("SELECT COUNT(*) AS c FROM task_tags WHERE task_id='task-1' AND tag IN ('测试','UI自动化','性能测试')").get() as { c: number }).c === 0, '');
check('任务/计划/项目快照保留', (db.prepare("SELECT COUNT(*) AS c FROM tasks WHERE id='task-1'").get() as { c: number }).c === 1 && (db.prepare("SELECT COUNT(*) AS c FROM projects WHERE id='p1'").get() as { c: number }).c === 1, '');
check('批次 purged', getBatch(snap2.id).state === 'purged', getBatch(snap2.id).state);
check('产品地图 stale + 隔离', (db.prepare("SELECT status,is_active FROM test_maps WHERE id='map-product'").get() as { status: string; is_active: number }).status === 'stale' && (db.prepare("SELECT status,is_active FROM test_maps WHERE id='map-product'").get() as { status: string; is_active: number }).is_active === 0, '');
const again = purgeBatch(snap2.id, 'gate');
check('重复彻底删除幂等', again.ok && again.alreadyPurged === true, '');
check('重复删除不新增删除计数', again.counts.maps === purged.counts.maps, `${again.counts.maps}/${purged.counts.maps}`);

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
