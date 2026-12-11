// T06483 门禁脚本：运行列表与任务专属监控页（PRD §4.5、FR-MON-01/02、AC-13b）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-monitor.mts
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06483-gate-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { listRuns, getTaskMonitor, TestMonitorError } = await import('../../server/src/services/TestMonitorService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};

initSchema();
const db = getDb();
const t0 = '2026-11-27T08:00:00.000Z';
db.prepare(
  `INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived,history_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
).run('p1', 'MTask A', '', 0, 10, t0, t0, 'mtask', 'D:/tmp/ws', 1, 0, null);
db.prepare(
  `INSERT INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
).run('map-1', 'ui', 'mtask', 'p1', 'project', 'project:p1', 1, 'published', 'v1', t0, t0);
db.prepare(
  `INSERT INTO test_map_nodes (id,test_type,map_id,parent_id,code,title,level,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?)`,
).run('node-menu', 'ui', 'map-1', null, 'n-menu', '项目', 'menu', t0, t0);
db.prepare(
  `INSERT INTO test_map_nodes (id,test_type,map_id,parent_id,code,title,level,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?)`,
).run('node-page', 'ui', 'map-1', 'node-menu', 'n-page', '计划 / PERT 估算', 'page', t0, t0);
db.prepare(`INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`)
  .run('task-1', 'T90001', 'p1', 'PERT 估算页 UI 测试', 'normal', t0, t0);
db.prepare(
  `INSERT INTO test_task_meta (task_id,test_type,map_id,node_id,product_key,granularity,test_kind,fingerprint,dedupe_key,health,quality_gate_passed,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
).run('task-1', 'ui', 'map-1', 'node-page', 'mtask', 'page', 'ui_e2e', 'fp1', 'k1', 'red', 0, t0, t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run('task-1', '测试', t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run('task-1', 'UI自动化', t0);
const insertRun = db.prepare(
  `INSERT INTO test_runs (id,test_type,task_id,project_id,map_id,node_id,status,phase,progress,duration_ms,
     passed, failed, blocked, assertions_total, assertions_passed, assertions_failed, optimize_rounds, tokens, cost,
     platform, heartbeat_at, created_at, updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
);
insertRun.run('run-1', 'ui', 'task-1', 'p1', 'map-1', 'node-page', 'failed', 'assert', 100, 12000, 3, 1, 0, 4, 3, 1, 2, 1000, 0.02, 'chrome', t0, '2026-11-26T10:00:00.000Z', t0);
insertRun.run('run-2', 'ui', 'task-1', 'p1', 'map-1', 'node-page', 'passed', 'done', 100, 8000, 4, 0, 0, 4, 4, 0, 0, 500, 0.01, 'chrome', t0, '2026-11-27T09:00:00.000Z', t0);
insertRun.run('run-3', 'ui', 'task-1', 'p1', 'map-1', 'node-page', 'running', 'click', 40, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 'chrome', '2026-11-27T09:30:10.000Z', '2026-11-27T09:30:00.000Z', t0);
db.prepare(
  `INSERT INTO test_issues (id,test_type,run_id,step_id,severity,title,status,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?)`,
).run('issue-1', 'ui', 'run-1', null, 'P1', '按钮点击无响应', 'open', t0, t0);

// 归档项目运行默认隐藏
db.prepare(`INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived,history_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('p-old', '旧项目', '', 0, 10, t0, t0, 'old', '', 1, 1, '2026-10-01T00:00:00.000Z');
db.prepare(`INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`)
  .run('task-old', 'T89001', 'p-old', '旧项目测试任务', 'normal', t0, t0);
insertRun.run('run-old', 'ui', 'task-old', 'p-old', 'map-1', 'node-page', 'passed', 'done', 100, 1000, 1, 0, 0, 1, 1, 0, 0, 0, 0, 'chrome', t0, '2026-10-01T00:00:00.000Z', t0);

const all = listRuns({ testType: 'ui' });
check('运行列表默认隐藏归档项目', all.length === 3 && all.every((r) => r.id !== 'run-old'), String(all.length));
check('运行列表按时间倒序（running 最新在前）', all[0].id === 'run-3');
check('运行列表带任务编号/标题', all[0].task_no === 'T90001' && String(all[0].task_title).includes('PERT'));
check('运行列表带项目名/节点标题', all[0].project_name === 'MTask A' && String(all[0].node_title).includes('PERT'));
check('运行列表计算通过率', all.find((r) => r.id === 'run-1')?.pass_rate === 75, String(all.find((r) => r.id === 'run-1')?.pass_rate));
check('按状态筛选 running', listRuns({ testType: 'ui', status: 'running' }).length === 1);
check('按平台筛选 chrome', listRuns({ testType: 'ui', platform: 'chrome' }).length === 3);
check('按任务编号筛选', listRuns({ testType: 'ui', taskNo: 'T90001' }).length === 3);
check('includeHidden 可见归档项目运行', listRuns({ testType: 'ui', includeHidden: true }).length === 4);
check('性能类型隔离', listRuns({ testType: 'performance' }).length === 0);
check('limit 生效', listRuns({ testType: 'ui', limit: 1 }).length === 1);

const mon = getTaskMonitor('T90001', 'ui');
check('监控页任务头含编号/标题/状态', mon.task.task_no === 'T90001' && mon.task.status === 'todo' && String(mon.task.title).includes('PERT'));
check('监控页含项目名与标签', mon.task.project_name === 'MTask A' && mon.task.tags.includes('UI自动化'), JSON.stringify(mon.task.tags));
check('监控页地图版本 chip', mon.map?.version === 'v1' && mon.map?.status === 'published', JSON.stringify(mon.map));
check('监控页节点路径逐级拼接', mon.nodePath === '项目 / 计划 / PERT 估算', mon.nodePath);
check('监控页显示全部 run（含归档项目）', mon.runs.length === 3, String(mon.runs.length));
check('最新进度取最新 run', mon.latestRun?.id === 'run-3' && mon.latestRun?.progress === 40);
check('活跃运行标记 live', mon.live === true);
check('KPI 通过率最近5次', mon.kpis.passRate === 87.5, String(mon.kpis.passRate));
check('KPI 断言/失败断言', mon.kpis.assertionsTotal === 8 && mon.kpis.assertionsFailed === 1, `${mon.kpis.assertionsTotal}/${mon.kpis.assertionsFailed}`);
check('KPI 优化轮次/token/成本', mon.kpis.optimizeRounds === 2 && mon.kpis.tokens === 1500 && mon.kpis.cost === 0.03, JSON.stringify(mon.kpis));
check('KPI 平均耗时', mon.kpis.avgDurationMs === 10000, String(mon.kpis.avgDurationMs));
check('KPI 首次通过=false（首次 run 失败）', mon.kpis.firstPass === false);
check('健康度/质量门独立展示', mon.meta.health === 'red' && mon.meta.quality_gate_passed === 0);
check('缺陷区块', mon.issues.length === 1 && mon.issues[0].title === '按钮点击无响应');
check('回归记录字段存在', Array.isArray(mon.regressions));

// 无 run 空态
db.prepare(`INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`)
  .run('task-2', 'T90002', 'p1', '未运行任务', 'normal', t0, t0);
db.prepare(
  `INSERT INTO test_task_meta (task_id,test_type,map_id,node_id,product_key,granularity,test_kind,fingerprint,dedupe_key,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
).run('task-2', 'ui', 'map-1', 'node-page', 'mtask', 'function', 'ui_e2e', '', '', t0, t0);
const empty = getTaskMonitor('T90002', 'ui');
check('无 run 返回空列表与空态', empty.runs.length === 0 && empty.latestRun === null && empty.kpis.passRate === null);

// 错误码
let errCode = '';
try { getTaskMonitor('T90001', 'performance'); } catch (e) { errCode = e instanceof TestMonitorError ? e.code : 'OTHER'; }
check('类型不匹配 404 错误码', errCode === 'TEST_404_TEST_TYPE_MISMATCH', errCode);
errCode = '';
try { getTaskMonitor('T99999', 'ui'); } catch (e) { errCode = e instanceof TestMonitorError ? e.code : 'OTHER'; }
check('任务不存在 404', errCode === 'TEST_404_TASK_NOT_FOUND', errCode);
errCode = '';
db.prepare(`INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`)
  .run('task-non', 'T1', 'p1', '普通任务', 'normal', t0, t0);
try { getTaskMonitor('T1', 'ui'); } catch (e) { errCode = e instanceof TestMonitorError ? e.code : 'OTHER'; }
check('非测试任务 404 TEST_TASK', errCode === 'TEST_404_TEST_TASK', errCode);

// 路由与前端接入
const routes = readFileSync('server/src/routes/test.ts', 'utf8');
check('路由注册 GET /test/runs', routes.includes("testApi.get('/runs'"));
check('路由注册 monitor 聚合', routes.includes("testApi.get('/tasks/:taskNo/monitor'"));
check('路由支持 project/platform/status/taskNo 筛选', ['projectId', 'platform', 'status', 'taskNo'].every((k) => routes.includes(k)));
const page = readFileSync('web/src/pages/test/TestModulePages.tsx', 'utf8');
check('运行页含状态筛选与列表', page.includes('data-t06483="run-filters"') && page.includes('data-t06483="run-list"'));
check('运行页请求 /test/runs', page.includes('/test/runs?'));
check('监控页请求 monitor 聚合', page.includes('/monitor?testType='));
check('监控页 2s 实时刷新', page.includes('setTimeout(load, 2000)'));
check('监控页空态引导 + 主按钮', page.includes('该任务尚未运行') && page.includes('重新检查'));
check('监控页 KPI/缺陷/运行列表区块', ['data-t06483="kpi"', 'data-t06483="issues"', 'data-t06483="run-history"'].every((k) => page.includes(k)));
check('监控页展示任务状态/健康度/质量门', page.includes('任务状态') && page.includes('健康度') && page.includes('质量门'));

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
if (fail > 0) process.exit(1);




