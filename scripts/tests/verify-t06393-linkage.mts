// T06485 门禁脚本：跨模块联动契约（PRD §4.13 L-03/L-06/L-07、AC-42）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-linkage.mts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06485-gate-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { changeBus } = await import('../../server/src/services/ChangeBus');
const { TaskService } = await import('../../server/src/services/TaskService');
const { snapshotProject, purgeBatch, purgePreview } = await import('../../server/src/services/TestArchiveService');
const { getTaskMonitor } = await import('../../server/src/services/TestMonitorService');
const { releaseTaskTestAssets } = await import('../../server/src/services/TestLinkageService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};

const events: Array<{ kind: string; testType: string; entity: unknown; scope: unknown }> = [];
for (const kind of ['test:drafts', 'test:maps', 'test:archive']) {
  changeBus.on(kind, (e: { testType: string; entity: unknown; scope: unknown }) => events.push({ kind, ...e }));
}

initSchema();
const db = getDb();
const t0 = '2026-11-27T08:00:00.000Z';
db.prepare(`INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived,history_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('p1', '联动项目', '', 0, 10, t0, t0, 'mtask', 'D:/tmp/ws', 1, 0, null);
db.prepare(`INSERT INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,created_at,updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('map-1', 'ui', 'mtask', 'p1', 'project', 'project:p1', 1, 'published', 'v1', t0, t0);
db.prepare(`INSERT INTO test_map_nodes (id,test_type,map_id,parent_id,code,title,level,created_at,updated_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run('node-1', 'ui', 'map-1', null, 'n1', '计划页', 'page', t0, t0);
db.prepare(`INSERT INTO test_drafts (id,test_type,map_id,name,coverage_mode,granularity,base_version,status,item_count,selected_count,created_at,updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('draft-1', 'ui', 'map-1', '联动草稿', 'full', 'page', 'v1', 'draft', 1, 0, t0, t0);
db.prepare(`INSERT INTO test_draft_items (id,test_type,draft_id,node_id,node_path,title,priority,complexity,target_project_id,dedupe_key,selected,status,created_at,updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('item-1', 'ui', 'draft-1', 'node-1', '计划页', '计划页测试', 'normal', 1, 'p1', 'key-1', 0, 'skipped', t0, t0);
db.prepare(`INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`)
  .run('task-1', 'T91001', 'p1', '计划页测试任务', 'normal', t0, t0);
db.prepare(`INSERT INTO test_task_meta (task_id,test_type,map_id,node_id,product_key,granularity,test_kind,fingerprint,dedupe_key,created_at,updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('task-1', 'ui', 'map-1', 'node-1', 'mtask', 'page', 'ui_e2e', 'fp', 'key-1', t0, t0);
db.prepare(`INSERT INTO test_task_dedupe (dedupe_key,task_id,test_type,node_id,fingerprint,granularity,target_project_id,product_key,map_scope,draft_item_id,created_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('key-1', 'task-1', 'ui', 'node-1', 'fp', 'page', 'p1', 'mtask', 'project', 'item-1', t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run('task-1', '测试', t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run('task-1', 'UI自动化', t0);

check('前置：dedupe 占用 + skipped 行', (db.prepare('SELECT COUNT(*) AS c FROM test_task_dedupe WHERE task_id=?').get('task-1') as { c: number }).c === 1 && String((db.prepare('SELECT status FROM test_draft_items WHERE id=?').get('item-1') as { status: string }).status) === 'skipped');

// ① 任务 done → 释放 dedupe、skipped 复位、广播 test:drafts + test:maps
events.length = 0;
TaskService.update('task-1', { status: 'done' });
const afterDone = {
  dedupe: (db.prepare('SELECT COUNT(*) AS c FROM test_task_dedupe WHERE task_id=?').get('task-1') as { c: number }).c,
  itemStatus: String((db.prepare('SELECT status FROM test_draft_items WHERE id=?').get('item-1') as { status: string }).status),
  itemSelected: Number((db.prepare('SELECT selected FROM test_draft_items WHERE id=?').get('item-1') as { selected: number }).selected),
  taskStatus: String((db.prepare('SELECT status FROM tasks WHERE id=?').get('task-1') as { status: string }).status),
};
check('done 后 dedupe 行消失', afterDone.dedupe === 0, String(afterDone.dedupe));
check('done 后 skipped→pending', afterDone.itemStatus === 'pending', afterDone.itemStatus);
check('done 后条目可重新勾选（selected=0）', afterDone.itemSelected === 0, String(afterDone.itemSelected));
check('done 后任务状态=done', afterDone.taskStatus === 'done');
const draftEvents = events.filter((e) => e.kind === 'test:drafts');
const mapEvents = events.filter((e) => e.kind === 'test:maps');
check('释放广播 test:drafts（含 testType/scope）', draftEvents.length === 1 && draftEvents[0].testType === 'ui' && String(JSON.stringify(draftEvents[0].scope)).includes('p1'), JSON.stringify(draftEvents));
check('释放补发 test:maps', mapEvents.length === 1 && mapEvents[0].testType === 'ui' && String(JSON.stringify(mapEvents[0].entity)).includes('map-1'), JSON.stringify(mapEvents));
check('事件含 eventId', draftEvents.length === 1 && Boolean((draftEvents[0] as { eventId?: string }).eventId));

// 幂等：重复 done 不再广播
events.length = 0;
TaskService.update('task-1', { status: 'done' });
check('重复 done 无重复广播', events.filter((e) => e.kind === 'test:drafts').length === 0, String(events.length));
check('releaseTaskTestAssets 幂等', releaseTaskTestAssets('task-1', 'retry').released === 0);

// ② 沉淀 → 两类 archive 事件
events.length = 0;
const snap = snapshotProject('p1', 'gate');
const archiveEvents = events.filter((e) => e.kind === 'test:archive');
check('沉淀按 ui/performance 发两条 archive', archiveEvents.length === 2 && new Set(archiveEvents.map((e) => e.testType)).size === 2, JSON.stringify(archiveEvents.map((e) => e.testType)));

// ③ purge → 批次 purged、meta/标签/dedupe 删除、任务详情 deleted 占位、广播 archive+maps+drafts
events.length = 0;
const preview = purgePreview(snap.id);
check('purge 预览包含测试任务', preview.delete.testTasks >= 1, JSON.stringify(preview.delete));
purgeBatch(snap.id, 'gate');
const afterPurge = {
  meta: (db.prepare('SELECT COUNT(*) AS c FROM test_task_meta WHERE task_id=?').get('task-1') as { c: number }).c,
  tags: (db.prepare('SELECT COUNT(*) AS c FROM task_tags WHERE task_id=?').get('task-1') as { c: number }).c,
  state: String((db.prepare('SELECT state FROM test_archive_batches WHERE id=?').get(snap.id) as { state: string }).state),
  stats: String((db.prepare('SELECT stats_json FROM test_archive_batches WHERE id=?').get(snap.id) as { stats_json: string }).stats_json),
};
check('purge 后 meta 删除', afterPurge.meta === 0);
check('purge 后测试标签移除（任务保留）', afterPurge.tags === 0 && Boolean(db.prepare('SELECT 1 FROM tasks WHERE id=?').get('task-1')));
check('批次状态 purged', afterPurge.state === 'purged');
check('批次统计记录 purged_task_ids/类型', afterPurge.stats.includes('purged_task_ids') && afterPurge.stats.includes('task-1') && afterPurge.stats.includes('ui'));
const mon = getTaskMonitor('T91001', 'ui');
check('任务详情降级 deleted 占位（不 404）', Boolean(mon.deleted) && mon.deleted!.testType === 'ui', JSON.stringify(mon.deleted));
check('deleted 占位保留批次与时间', Boolean(mon.deleted?.batchId) && Boolean(mon.deleted?.purgedAt));
const purgeArchive = events.filter((e) => e.kind === 'test:archive');
const purgeDrafts = events.filter((e) => e.kind === 'test:drafts');
const purgeMaps = events.filter((e) => e.kind === 'test:maps');
check('purge 广播两种类型 archive', purgeArchive.length === 2 && new Set(purgeArchive.map((e) => e.testType)).size === 2);
check('purge 补发 drafts/maps', purgeDrafts.length >= 1 && purgeMaps.length >= 1, `${purgeDrafts.length}/${purgeMaps.length}`);

// ④ 前端/接口源码契约
const fs = await import('node:fs');
const page = fs.readFileSync('web/src/pages/test/TestModulePages.tsx', 'utf8');
const drawer = fs.readFileSync('web/src/components/TaskDetailDrawer.tsx', 'utf8');
const hook = fs.readFileSync('web/src/ui/testEvents.ts', 'utf8');
check('草稿页展示 skipped 占用状态', page.includes('已存在，占用中') && page.includes('data-item-status'));
check('草稿页可勾选 pending 并确认', page.includes('type="checkbox"') && page.includes('确认生成任务'));
check('草稿页订阅 test:drafts', page.includes("kinds: ['test:drafts', 'test:maps', 'test:archive']"));
check('事件刷新 300ms 防抖', hook.includes('delayMs ?? 300') && hook.includes('clearTimeout'));
check('任务详情 deleted 占位无死链', drawer.includes('测试资产已删除') && drawer.includes('!testMonitor.deleted'));
check('任务详情订阅 test:runs/test:archive', drawer.includes("kinds: ['test:runs', 'test:archive']"));

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
if (fail > 0) process.exit(1);
