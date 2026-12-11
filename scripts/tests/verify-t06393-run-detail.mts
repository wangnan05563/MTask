// T06491 门禁脚本：运行监控详情视图（PRD §4.9、FR-MON-03/04/05、AC-16/17）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-run-detail.mts
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06491-gate-'));
process.env.MTask_DATA_DIR = DIR;
const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { claimTestTask } = await import('../../server/src/services/TestAgentService');
const { appendTestStep, attachTestEvidence, listTestRunTimeline } = await import('../../server/src/services/TestStepService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};

initSchema();
const db = getDb();
const t0 = '2026-11-27T08:00:00.000Z';
db.prepare('INSERT INTO projects (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('p1', 'MTask', t0, t0);
db.prepare(`INSERT INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,status,version,created_at,updated_at)
            VALUES ('map-1','ui','mtask','p1','project','p1','published','v1',?,?)`).run(t0, t0);
db.prepare(`INSERT INTO test_map_nodes (id,test_type,map_id,project_id,level,code,title,created_at,updated_at)
            VALUES ('node-page','ui','map-1','p1','page','project.plan.pert','PERT 估算',?,?)`).run(t0, t0);
db.prepare('INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
  .run('task-1', 'T92001', 'p1', '运行详情 UI 测试', 'normal', 'todo', t0, t0);
db.prepare(`INSERT INTO test_task_meta (task_id,test_type,map_id,node_id,product_key,environment,granularity,test_kind,fingerprint,dedupe_key,created_at,updated_at)
            VALUES ('task-1','ui','map-1','node-page','mtask','chrome','page','ui_e2e','fp','k',?,?)`).run(t0, t0);
const r = claimTestTask({ taskNo: 'T92001', testType: 'ui', platform: 'chrome', sessionId: 's1' });
db.prepare('UPDATE test_runs SET phase=?,progress=?,heartbeat_at=? WHERE id=?').run('执行断言', 42, new Date().toISOString(), r.runId);
const shot = join(DIR, 'shot.png');
writeFileSync(shot, 'PNG');
appendTestStep({ runId: r.runId, testType: 'ui', seq: 1, kind: 'assertion', status: 'failed', title: '页面标题正确', expected: 'PERT', actual: '404', durationMs: 120, screenshotPath: shot });

const view = listTestRunTimeline(r.runId, 'ui');
check('详情 run 头含任务/项目', String(view.run.taskNo) === 'T92001' && String(view.run.projectName) === 'MTask');
check('详情 run 头含阶段/进度/心跳/租约', String(view.run.phase) === '执行断言' && Number(view.run.progress) === 42 && Boolean(view.run.heartbeat_at) && Boolean(view.run.lease_expire_at));
check('步骤按 seq 返回', view.steps.length === 1 && Number(view.steps[0].seq) === 1);
check('截图路径自动生成证据', (view.steps[0].evidence as unknown[]).length === 1, String((view.steps[0].evidence as unknown[]).length));
const ev = (view.steps[0].evidence as Array<Record<string, unknown>>)[0];
check('证据带可打开 fileUrl', String(ev.fileUrl) === `/api/test/evidence/${ev.id}/file`);
check('证据关联步骤', String(ev.step_id) === String(view.steps[0].id));

const ui = readFileSync('web/src/pages/test/TestModulePages.tsx', 'utf8');
const route = readFileSync('server/src/routes/test.ts', 'utf8');
check('详情页锚点', ui.includes('data-t06491="run-detail"') && ui.includes('data-t06491="timeline"') && ui.includes('data-t06491="evidence"'));
check('2s 轮询运行中 run', ui.includes("RUN_LIVE.has(r.data.run.status)") && ui.includes('setTimeout(load, 2000)'));
check('展示阶段/百分比/当前步骤', ui.includes('阶段：') && ui.includes('run.progress') && ui.includes('当前步骤：'));
check('心跳与租约超时标色', ui.includes('data-t06491="heartbeat"') && ui.includes('租约已过期') && ui.includes('心跳超时') && ui.includes('var(--warning)'));
check('五类步骤时间线', ['action', 'assertion', 'observation', 'repair', 'artifact'].every((k) => ui.includes(`${k}:`)));
check('预期/实际对照', ui.includes('预期：') && ui.includes('实际：') && ui.includes('s.expected') && ui.includes('s.actual'));
check('证据画廊图片可打开', ui.includes('data-t06491="evidence"') && ui.includes('<img src={href}') && ui.includes('target="_blank"'));
check('证据文件服务路由', route.includes("testApi.get('/evidence/:id/file'") && route.includes('res.sendFile(ev.path'));
check('详情 REST 路由', route.includes("testApi.get('/runs/:runId/timeline'"));

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
