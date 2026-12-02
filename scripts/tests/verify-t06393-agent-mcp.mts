// T06489 门禁脚本：MCP 测试协议工具（PRD §4.6.3、FR-PROT-02/03/04、AC-14/15/16）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-agent-mcp.mts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06489-gate-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { getTestContext, listReadyTestTasks, claimTestTask, reportTestRun } = await import('../../server/src/services/TestAgentService');
const { getTaskMonitor } = await import('../../server/src/services/TestMonitorService');
const { TokenService } = await import('../../server/src/services/RecurringService');
const { assertToolScope, TestScopeError } = await import('../../server/src/services/TestTokenService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};
const codeOf = (fn: () => unknown): string => {
  try { fn(); return ''; } catch (e) { return (e as { code?: string }).code ?? `OTHER:${String(e)}`; }
};

initSchema();
const db = getDb();
const t0 = '2026-11-27T08:00:00.000Z';
db.prepare('INSERT INTO projects (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('p1', 'MTask', t0, t0);
db.prepare(`INSERT INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,status,version,created_at,updated_at)
            VALUES ('map-1','ui','mtask','p1','project','p1','published','v1',?,?)`).run(t0, t0);
db.prepare(`INSERT INTO test_map_nodes (id,test_type,map_id,parent_id,project_id,level,code,title,route,entry,environment,created_at,updated_at)
            VALUES ('node-menu','ui','map-1',NULL,'p1','menu','project.plan','项目计划','plan','项目 → 计划','chrome',?,?)`).run(t0, t0);
db.prepare(`INSERT INTO test_map_nodes (id,test_type,map_id,parent_id,project_id,level,code,title,route,entry,environment,created_at,updated_at)
            VALUES ('node-page','ui','map-1','node-menu','p1','page','project.plan.pert','PERT 估算','plan','项目 → 计划 → PERT 估算','chrome',?,?)`).run(t0, t0);

const addTask = (id: string, no: string, title: string, type = 'ui', status = 'todo', archived = 0, acceptance: unknown = []) => {
  db.prepare('INSERT INTO tasks (id,task_no,project_id,title,priority,status,archived,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, no, 'p1', title, 'normal', status, archived, t0, t0);
  db.prepare(`INSERT INTO test_task_meta (task_id,test_type,map_id,node_id,product_key,environment,granularity,test_kind,fingerprint,dedupe_key,acceptance_json,created_at,updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, type, 'map-1', 'node-page', 'mtask', 'chrome', 'page', type === 'ui' ? 'ui_e2e' : 'performance', `fp-${id}`, `k-${id}`, JSON.stringify(acceptance), t0, t0);
};
addTask('task-1', 'T90001', 'PERT 估算页 UI 测试', 'ui', 'todo', 0, ['打开页面', 'password=abc123', 'token: sk-live-xyz']);
addTask('task-2', 'T90002', '未确认依赖任务', 'ui', 'todo');
addTask('task-3', 'T90003', '已归档测试任务', 'ui', 'todo', 1);
addTask('task-4', 'T90004', '性能压测任务', 'performance', 'todo');
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run('task-1', '测试', t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run('task-1', 'UI自动化', t0);
// 一条历史失败
db.prepare(`INSERT INTO test_runs (id,test_type,task_id,project_id,map_id,node_id,status,phase,summary,created_at,updated_at)
            VALUES ('run-old','ui','task-1','p1','map-1','node-page','failed','assert','旧失败',?,?)`).run(t0, t0);

// ---------- AC-14 上下文 ----------
const ctx = getTestContext({ taskNo: 'T90001', testType: 'ui' });
const ctxText = JSON.stringify(ctx);
check('上下文含任务/节点/环境', (ctx.task as Record<string, unknown>).title === 'PERT 估算页 UI 测试' && (ctx.node as Record<string, unknown>).code === 'project.plan.pert' && ctx.environment === 'chrome');
check('节点路径按层级回溯', JSON.stringify((ctx.node as Record<string, unknown>).path) === JSON.stringify(['项目计划', 'PERT 估算']), JSON.stringify((ctx.node as Record<string, unknown>).path));
check('验收项回传', Array.isArray(ctx.acceptance) && (ctx.acceptance as string[]).length === 3);
check('历史失败最多 3 条且含 run-old', (ctx.history as Array<Record<string, unknown>>).length === 1 && (ctx.history as Array<Record<string, unknown>>)[0].id === 'run-old');
check('响应 ≤8KB', Buffer.byteLength(ctxText, 'utf8') <= 8192, `${Buffer.byteLength(ctxText, 'utf8')}B`);
check('敏感信息脱敏（password/token）', !ctxText.includes('abc123') && !ctxText.includes('sk-live-xyz') && ctxText.includes('[REDACTED]'));
check('类型不一致 404', codeOf(() => getTestContext({ taskNo: 'T90001', testType: 'performance' })) === 'TEST_404_TEST_TYPE_MISMATCH');
check('自由文本超长仍 ≤8KB', Buffer.byteLength(JSON.stringify(getTestContext({ taskNo: 'T90001', testType: 'ui', includeHistory: false })), 'utf8') <= 8192);

// ---------- AC-15 就绪与领取 ----------
const ready = listReadyTestTasks({ testType: 'ui' });
check('就绪列表只含同类型 todo 未归档未领取', ready.length === 2 && ready[0].taskNo === 'T90001' && ready[1].taskNo === 'T90002', JSON.stringify(ready.map((r) => r.taskNo)));
check('就绪列表排除性能任务', listReadyTestTasks({ testType: 'performance' }).length === 1);
const claimed = claimTestTask({ taskNo: 'T90001', testType: 'ui', platform: 'chrome', sessionId: 'sess-1' });
const run = db.prepare('SELECT * FROM test_runs WHERE id=?').get(claimed.runId) as Record<string, unknown>;
const task = db.prepare('SELECT status,ai_state FROM tasks WHERE id=?').get('task-1') as Record<string, unknown>;
check('claim 创建 running run', run.status === 'running' && run.phase === 'claimed' && run.progress === 0);
check('claim 不改 tasks.status，仅 ai_state=running', task.status === 'todo' && task.ai_state === 'running', JSON.stringify(task));
check('claim 生成 90 分钟租约', Math.abs(Date.parse(claimed.leaseExpireAt) - Date.now() - 90 * 60_000) < 5_000);
check('重复领取 409', codeOf(() => claimTestTask({ taskNo: 'T90001', testType: 'ui', platform: 'chrome', sessionId: 'sess-2' })) === 'TEST_409_ALREADY_CLAIMED');
check('领取后从就绪列表消失', listReadyTestTasks({ testType: 'ui' }).length === 1 && listReadyTestTasks({ testType: 'ui' })[0].taskNo === 'T90002');
check('claim 类型不一致 404', codeOf(() => claimTestTask({ taskNo: 'T90001', testType: 'performance', platform: 'chrome', sessionId: 's' })) === 'TEST_404_TEST_TYPE_MISMATCH');

// ---------- AC-16 进度与心跳 ----------
const before = Date.parse(String(db.prepare('SELECT heartbeat_at FROM test_runs WHERE id=?').get(claimed.runId)!.heartbeat_at));
await new Promise((r) => setTimeout(r, 1200));
const reported = reportTestRun({ runId: claimed.runId, testType: 'ui', status: 'running', phase: '执行第 2 页', pct: 35, counts: { totalCases: 4, passed: 2, failed: 0, blocked: 0, skipped: 0 } });
check('report 进度/阶段回写', Number(reported.progress) === 35 && String(reported.phase) === '执行第 2 页');
check('心跳刷新', Date.parse(String(reported.heartbeat_at)) > before);
const monitor = getTaskMonitor('T90001', 'ui');
check('监控页立即看到运行中 run', monitor.latestRun?.id === claimed.runId && monitor.latestRun?.status === 'running' && Number(monitor.latestRun?.progress) === 35);
check('report 类型不一致 404', codeOf(() => reportTestRun({ runId: claimed.runId, testType: 'performance', status: 'running' })) === 'TEST_404_TEST_TYPE_MISMATCH');
check('report 拒绝终态（finish_run 收口）', codeOf(() => reportTestRun({ runId: claimed.runId, testType: 'ui', status: 'passed' })) === 'TEST_422_RUN_STATUS');
check('report 失败状态可回退', reportTestRun({ runId: claimed.runId, testType: 'ui', status: 'blocked', phase: '租约阻塞' }).status === 'blocked');
check('UI 运行拒绝性能指标（T06494 类型隔离）', codeOf(() => reportTestRun({ runId: claimed.runId, testType: 'ui', status: 'optimizing', phase: '优化', pct: 60, metrics: { p50: 120, p95: 240, p99: 500, throughputRps: 80, errorRate: 0.01 } })) === 'TEST_422_SCENARIO_CONFIG');

// ---------- MCP scope ----------
const read = TokenService.create('test-read', 'read', ['test:read']);
const write = TokenService.create('test-write', 'write', ['test:read', 'test:write']);
const denied = (token: string, tool: string) => { try { assertToolScope(token, tool); return ''; } catch (e) { return e instanceof TestScopeError ? e.code : 'OTHER'; } };
check('get_context/list_ready 需 test:read', denied(read.token, 'mtask_test_get_context') === '' && denied(read.token, 'mtask_test_list_ready') === '');
check('claim/report 需 test:write', denied(read.token, 'mtask_test_claim') === 'TEST_403_SCOPE' && denied(write.token, 'mtask_test_report_run') === '');
check('主令牌本地放行', denied('', 'mtask_test_claim') === '');

// ---------- MCP 注册与真实调用 ----------
const { createMCPServer } = await import('../../server/src/mcp/server');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const [clientT, serverT] = InMemoryTransport.createLinkedPair();
const mcp = await createMCPServer('');
const mcpClient = new Client({ name: 't06489-gate', version: '1.0.0' }, { capabilities: {} });
await mcp.connect(serverT);
await mcpClient.connect(clientT);
const tools = (await mcpClient.listTools()).tools.map((t) => t.name);
check('MCP 注册四个测试协议工具', ['mtask_test_get_context', 'mtask_test_list_ready', 'mtask_test_claim', 'mtask_test_report_run'].every((n) => tools.includes(n)), tools.filter((n) => n.startsWith('mtask_test_')).join(','));
const mcpCtx = await mcpClient.callTool({ name: 'mtask_test_get_context', arguments: { taskNo: 'T90001', testType: 'ui' } });
const mcpCtxText = String((mcpCtx.content as Array<{ text?: string }>)[0]?.text ?? '');
check('MCP get_context 返回且 ≤8KB/已脱敏', mcpCtx.isError !== true && Buffer.byteLength(mcpCtxText, 'utf8') <= 8192 && !mcpCtxText.includes('abc123'), `${Buffer.byteLength(mcpCtxText, 'utf8')}B`);
const mcpReady = await mcpClient.callTool({ name: 'mtask_test_list_ready', arguments: { testType: 'ui' } });
check('MCP list_ready 可调用', mcpReady.isError !== true && String((mcpReady.content as Array<{ text?: string }>)[0]?.text ?? '').includes('T90002'));
await mcpClient.close();
await mcp.close();

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
