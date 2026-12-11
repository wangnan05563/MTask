// T06486 门禁脚本：全局搜索与通知类型隔离（PRD §4.13 L-09/L-10、AC-43）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-search-notify.mts
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06486-gate-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { ensureInboxSchema } = await import('../../server/src/db/inboxSchema');
const { getDb } = await import('../../server/src/db/connection');
const { GlobalSearchService } = await import('../../server/src/services/GlobalSearchService');
const { notifyTestEvent, listTestNotifications } = await import('../../server/src/services/TestNotificationService');
const { finishRun } = await import('../../server/src/services/TestRunService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};

initSchema();
ensureInboxSchema();
const db = getDb();
const t0 = '2026-11-27T08:00:00.000Z';
db.prepare(`INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived,history_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('p1', '活跃项目', '', 0, 10, t0, t0, 'mtask', 'D:/tmp/ws', 1, 0, null);
db.prepare(`INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived,history_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('p2', '沉淀项目', '', 0, 10, t0, t0, 'mtask', '', 1, 0, '2026-10-01T00:00:00.000Z');
for (const [id, no, title, project] of [
  ['task-ui', 'T92001', '同名业务页 UI', 'p1'],
  ['task-perf', 'T92002', '同名业务页 UI', 'p1'],
  ['task-old', 'T92003', '沉淀项目运行', 'p2'],
] as const) {
  db.prepare(`INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`)
    .run(id, no, project, title, 'normal', t0, t0);
}
for (const [id, task, type, project] of [
  ['run-ui', 'task-ui', 'ui', 'p1'],
  ['run-perf', 'task-perf', 'performance', 'p1'],
  ['run-old', 'task-old', 'ui', 'p2'],
] as const) {
  db.prepare(`INSERT INTO test_runs (id,test_type,task_id,project_id,status,phase,progress,summary,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, type, task, project, id === 'run-ui' ? 'running' : 'failed', 'assert', 100, '按钮点击超时', t0, t0);
}
const svc = new GlobalSearchService(db);

// 全局搜索：严格 testType + 仅活跃项目
const uiHit = svc.search('run-ui', { types: ['run'], testType: 'ui' });
check('UI 类型搜到 UI run', uiHit.groups[0]?.items.some((x) => x.id === 'run-ui') === true, JSON.stringify(uiHit.groups[0]?.items.map((x) => x.id)));
check('UI 搜索结果带 test_run 来源与 testType', uiHit.groups[0]?.items.find((x) => x.id === 'run-ui')?.source === 'test_run' && uiHit.groups[0]?.items.find((x) => x.id === 'run-ui')?.testType === 'ui');
check('UI 类型搜不到性能 run', uiHit.groups[0]?.items.every((x) => x.id !== 'run-perf') === true);
const perfHit = svc.search('run-perf', { types: ['run'], testType: 'performance' });
check('性能类型搜到性能 run', perfHit.groups[0]?.items.some((x) => x.id === 'run-perf') === true);
check('性能类型搜不到 UI run', perfHit.groups[0]?.items.every((x) => x.id !== 'run-ui') === true);
const oldHit = svc.search('run-old', { types: ['run'], testType: 'ui' });
check('沉淀项目 run 不进全局索引', oldHit.groups[0]?.items.length === 0 && oldHit.total === 0, JSON.stringify(oldHit.groups[0]));
const byTask = svc.search('T92001', { types: ['run'], testType: 'ui' });
check('可按任务编号搜测试 run', byTask.groups[0]?.items.some((x) => x.id === 'run-ui') === true);
check('任务命中不串到性能 run', byTask.groups[0]?.items.every((x) => x.testType === 'ui') === true);
check('测试 run 深链字段 taskNo/projectId 完整', byTask.groups[0]?.items[0]?.taskNo === 'T92001' && byTask.groups[0]?.items[0]?.projectId === 'p1');

// 通知：同 kind 同实体 ID，按类型隔离且去重
check('UI 通知首次写入', notifyTestEvent({ kind: 'test.run.failed', testType: 'ui', entityId: 'run-shared', projectId: 'p1', title: 'UI 失败', deepLink: '/test-runs/run-shared?testType=ui' }) === true);
check('同类型同实体重复写入幂等', notifyTestEvent({ kind: 'test.run.failed', testType: 'ui', entityId: 'run-shared', projectId: 'p1', title: 'UI 失败' }) === false);
check('性能通知可与 UI 同实体共存', notifyTestEvent({ kind: 'test.run.failed', testType: 'performance', entityId: 'run-shared', projectId: 'p1', title: '性能失败', deepLink: '/test-runs/run-shared?testType=performance' }) === true);
const uiNotes = listTestNotifications({ testType: 'ui' });
const perfNotes = listTestNotifications({ testType: 'performance' });
check('UI 通知列表只含 UI', uiNotes.length >= 1 && uiNotes.every((n) => n.test_type === 'ui' && n.test_kind === 'test.run.failed'), JSON.stringify(uiNotes.map((n) => n.test_type)));
check('性能通知列表只含性能', perfNotes.length >= 1 && perfNotes.every((n) => n.test_type === 'performance'), JSON.stringify(perfNotes.map((n) => n.test_type)));
check('通知带 deep_link 与类型徽标字段', uiNotes[0]?.deep_link.includes('testType=ui') === true && uiNotes[0]?.test_kind === 'test.run.failed');

// run 失败自动写站内信
const failed = finishRun('run-ui', { testType: 'ui', status: 'failed', counts: { failed: 1, totalCases: 1 }, summary: '按钮点击超时' });
check('finishRun 收口失败', failed.status === 'failed');
const autoNote = listTestNotifications({ testType: 'ui' }).find((n) => n.run_id === 'run-ui');
check('run 失败自动建站内信', Boolean(autoNote) && autoNote!.title.includes('T92001'), JSON.stringify(autoNote));
check('站内信深链带 testType/scope', Boolean(autoNote?.deep_link.includes('testType=ui') && autoNote?.deep_link.includes('projectId=p1')));
const again = finishRun('run-ui', { testType: 'ui', status: 'failed', counts: {}, summary: '' });
check('重复收口不重复通知', again.alreadyFinished === true && listTestNotifications({ testType: 'ui' }).filter((n) => n.run_id === 'run-ui').length === 1);

// 源码/路由契约
const routes = readFileSync('server/src/routes/index.ts', 'utf8');
const testRoutes = readFileSync('server/src/routes/test.ts', 'utf8');
const palette = readFileSync('web/src/pages/CommandPalette.tsx', 'utf8');
check('搜索路由解析 testType', routes.includes("req.query.testType === 'performance'"));
check('通知路由按 testType 列表', testRoutes.includes("testApi.get('/notifications'"));
check('搜索面板 test_run 深链运行详情', palette.includes("hit.source === 'test_run'") && palette.includes("openTestDeepLink({ tab: 'test-run-detail'"));
check('inbox 补列 test_type/test_kind/deep_link', readFileSync('server/src/db/inboxSchema.ts', 'utf8').includes("ADD COLUMN test_type") && readFileSync('server/src/db/inboxSchema.ts', 'utf8').includes("ADD COLUMN test_kind"));

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
if (fail > 0) process.exit(1);

