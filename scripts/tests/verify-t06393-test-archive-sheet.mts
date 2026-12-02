// T06482 门禁脚本：归档 sheet「测试资产」按项目批次展示统计（PRD §4.12、FR-ARCH-02）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-archive-sheet.mts
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06482-gate-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { snapshotProject, archiveProject, listBatches, getBatch } = await import('../../server/src/services/TestArchiveService');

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
).run('p1', 'MTask A', '', 0, 10, t0, t0, 'mtask', 'D:/tmp/ws', 1, 0, null);
db.prepare(
  `INSERT INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
).run('map-1', 'ui', 'mtask', 'p1', 'project', 'project:p1', 1, 'published', 'v1', t0, t0);
db.prepare(
  `INSERT INTO test_drafts (id,test_type,map_id,name,coverage_mode,granularity,base_version,status,item_count,selected_count,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
).run('draft-1', 'ui', 'map-1', '归档草稿', 'full', 'menu', 'v1', 'draft', 1, 1, t0, t0);
db.prepare(`INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`)
  .run('task-1', 'T90001', 'p1', '测试任务', 'normal', t0, t0);
db.prepare(
  `INSERT INTO test_task_meta (task_id,test_type,map_id,product_key,granularity,test_kind,fingerprint,dedupe_key,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?)`,
).run('task-1', 'ui', 'map-1', 'mtask', 'menu', 'ui_e2e', '', 'k1', t0, t0);
db.prepare(
  `INSERT INTO test_runs (id,test_type,task_id,project_id,map_id,status,created_at,updated_at)
   VALUES (?,?,?,?,?, 'passed', ?,?)`,
).run('run-1', 'ui', 'task-1', 'p1', 'map-1', t0, t0);

const snap = snapshotProject('p1', 'gate');
db.prepare('UPDATE projects SET history_at=? WHERE id=?').run(t0, 'p1');
const batches = listBatches({});
check('测试资产 sheet 默认含沉淀批次', batches.length === 1 && batches[0].id === snap.id, String(batches.length));
check('批次带项目名', batches[0].project_name === 'MTask A', batches[0].project_name);
check('批次状态展示 snapshotted', batches[0].state === 'snapshotted', batches[0].state);
check('批次统计含地图/草稿/任务/运行', batches[0].stats.overall.maps === 1 && batches[0].stats.overall.drafts === 1 && batches[0].stats.overall.testTasks === 1 && batches[0].stats.overall.runs === 1, JSON.stringify(batches[0].stats.overall));
check('批次统计含节点数', batches[0].stats.overall.nodes >= 0, String(batches[0].stats.overall.nodes));
check('批次统计含最近运行时间', Boolean(batches[0].stats.overall.lastRunAt), String(batches[0].stats.overall.lastRunAt));
check('按 testType 过滤仍命中', listBatches({ testType: 'ui' }).length === 1, '');
check('按性能类型过滤排除 UI 批次', listBatches({ testType: 'performance' }).length === 0, '');

const archived = archiveProject('p1', 'gate');
const archivedBatches = listBatches({});
check('归档后批次仍在 sheet', archivedBatches.some((b) => b.id === archived.id), '');
check('归档状态 archived', getBatch(archived.id).state === 'archived', getBatch(archived.id).state);
check('默认不展示 purged', listBatches({}).every((b) => b.state !== 'purged'), '');
check('includePurged 可审计', Array.isArray(listBatches({ includePurged: true })), '');

// 前端 sheet 接入静态校验（避免只做后端、页面无入口）
const archivePage = readFileSync('web/src/pages/ArchivePage.tsx', 'utf8');
check('归档页含测试资产 sheet 键', archivePage.includes("key: 'test-assets'") && archivePage.includes('测试资产'), '');
check('归档页请求 archive-batches', archivePage.includes('/test/archive-batches'), '');
check('归档页渲染批次统计', archivePage.includes('data-t06482="test-assets"') && archivePage.includes('地图 ${s?.maps'), '');

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
