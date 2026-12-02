// T06490 门禁脚本：步骤/证据回写与运行收口（PRD §4.6.3、§4.7、FR-PROT-05/06/07、AC-17/18）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-step-finish.mts
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06490-gate-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { claimTestTask } = await import('../../server/src/services/TestAgentService');
const { appendTestStep, attachTestEvidence, listTestRunTimeline } = await import('../../server/src/services/TestStepService');
const { finishRun } = await import('../../server/src/services/TestRunService');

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
db.prepare(`INSERT INTO test_map_nodes (id,test_type,map_id,project_id,level,code,title,created_at,updated_at)
            VALUES ('node-page','ui','map-1','p1','page','project.plan.pert','PERT 估算',?,?)`).run(t0, t0);
const addTask = (id: string, no: string, policy: Record<string, unknown>) => {
  db.prepare('INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, no, 'p1', `测试任务 ${no}`, 'normal', 'todo', t0, t0);
  db.prepare(`INSERT INTO test_task_meta (task_id,test_type,map_id,node_id,product_key,environment,granularity,test_kind,fingerprint,dedupe_key,run_policy,created_at,updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, 'ui', 'map-1', 'node-page', 'mtask', 'chrome', 'page', 'ui_e2e', `fp-${id}`, `k-${id}`, JSON.stringify(policy), t0, t0);
};
addTask('task-1', 'T91001', { auto_complete_on_pass: false, evidence: 'on_failure' });
addTask('task-2', 'T91002', { auto_complete_on_pass: true, evidence: 'on_failure' });
const shot = join(DIR, 'shot.png');
writeFileSync(shot, 'PNG');

// ---------- AC-17 步骤与证据 ----------
const r1 = claimTestTask({ taskNo: 'T91001', testType: 'ui', platform: 'chrome', sessionId: 's1' });
appendTestStep({ runId: r1.runId, testType: 'ui', seq: 2, kind: 'action', status: 'passed', title: '点击保存', durationMs: 120 });
const step1 = appendTestStep({ runId: r1.runId, testType: 'ui', seq: 1, kind: 'assertion', status: 'failed', title: '页面标题正确', expected: 'PERT', actual: '404', screenshotPath: shot });
check('步骤按 seq 回写', Number(step1.seq) === 1 && Number((db.prepare('SELECT COUNT(*) n FROM test_run_steps WHERE run_id=?').get(r1.runId) as { n: number }).n) === 2);
const tl = listTestRunTimeline(r1.runId, 'ui');
check('时间线按 seq 升序', tl.steps.map((s) => Number(s.seq)).join(',') === '1,2');
const dup = appendTestStep({ runId: r1.runId, testType: 'ui', seq: 1, kind: 'assertion', status: 'passed', title: '页面标题正确（重试）' });
check('重复 seq 覆盖同一条', dup.alreadyExists === true && String(dup.title).includes('重试') && Number((db.prepare('SELECT COUNT(*) n FROM test_run_steps WHERE run_id=? AND seq=1').get(r1.runId) as { n: number }).n) === 1);
const evUrl = attachTestEvidence({ runId: r1.runId, testType: 'ui', stepSeq: 1, kind: 'image', url: 'https://example.com/shot.png', caption: '失败截图' });
check('URL 证据可挂且关联步骤', String(evUrl.step_id) === String(dup.id) && String(evUrl.url).startsWith('https://'));
const evPath = attachTestEvidence({ runId: r1.runId, testType: 'ui', stepSeq: 1, kind: 'image', path: shot, caption: '本地截图' });
check('工作空间内文件证据可挂', Number(evPath.bytes) === 3 && String(evPath.mime) === 'image/png');
check('重复证据幂等', attachTestEvidence({ runId: r1.runId, testType: 'ui', stepSeq: 1, kind: 'image', path: shot }).alreadyExists === true);
check('证据路径越界 422', codeOf(() => attachTestEvidence({ runId: r1.runId, testType: 'ui', kind: 'image', path: 'C:/Windows/notepad.exe' })) === 'TEST_422_EVIDENCE_PATH');
const tl2 = listTestRunTimeline(r1.runId, 'ui');
check('时间线证据归集到步骤', ((tl2.steps[0].evidence as unknown[]) ?? []).length === 2);

// ---------- AC-18 failed 收口 ----------
const f1 = finishRun(r1.runId, { testType: 'ui', status: 'failed', counts: { totalCases: 4, passed: 2, failed: 1, blocked: 1, assertionsTotal: 4, assertionsPassed: 3, assertionsFailed: 1 }, summary: '标题断言失败' });
const task1 = db.prepare('SELECT status FROM tasks WHERE id=?').get('task-1') as { status: string };
check('failed run 终态与计数', f1.status === 'failed' && (db.prepare('SELECT status,failed,total_cases FROM test_runs WHERE id=?').get(r1.runId) as Record<string, unknown>).failed === 1);
check('failed 不改 tasks.status', task1.status === 'todo', task1.status);
const meta1 = db.prepare('SELECT run_count,latest_run_id,quality_gate_passed,health FROM test_task_meta WHERE task_id=?').get('task-1') as Record<string, unknown>;
check('test_task_meta 汇总回写', Number(meta1.run_count) === 1 && String(meta1.latest_run_id) === r1.runId && Number(meta1.quality_gate_passed) === 0);
check('节点 health 回写 red', String((db.prepare('SELECT health FROM test_map_nodes WHERE id=?').get('node-page') as { health: string }).health) === 'red');
check('终态 run 不可再追加步骤', codeOf(() => appendTestStep({ runId: r1.runId, testType: 'ui', seq: 3, kind: 'action', status: 'passed', title: 'x' })) === 'TEST_409_RUN_FINISHED');
check('重复 finish 幂等', finishRun(r1.runId, { testType: 'ui', status: 'passed' }).alreadyFinished === true);

// ---------- AC-18 passed + 质量门 + 自动完成 ----------
const passFinish = { testType: 'ui' as const, status: 'passed' as const, counts: { totalCases: 4, passed: 4, failed: 0, assertionsTotal: 4, assertionsPassed: 4, assertionsFailed: 0 } };
const r2 = claimTestTask({ taskNo: 'T91002', testType: 'ui', platform: 'chrome', sessionId: 's2' });
const f2 = finishRun(r2.runId, passFinish);
check('首次 passed 质量门未过（需连续 2 次）', f2.qualityGatePassed === false && f2.taskCompleted === false);
const r3 = claimTestTask({ taskNo: 'T91002', testType: 'ui', platform: 'chrome', sessionId: 's3' });
const f3 = finishRun(r3.runId, passFinish);
check('连续 2 次 passed 质量门通过', f3.qualityGatePassed === true);
check('auto_complete_on_pass 置任务 done', f3.taskCompleted === true && (db.prepare('SELECT status FROM tasks WHERE id=?').get('task-2') as { status: string }).status === 'done');
const meta2 = db.prepare('SELECT run_count,pass_rate,quality_gate_passed FROM test_task_meta WHERE task_id=?').get('task-2') as Record<string, unknown>;
check('通过率/运行次数/质量门汇总', Number(meta2.run_count) === 2 && Number(meta2.pass_rate) === 100 && Number(meta2.quality_gate_passed) === 1, JSON.stringify(meta2));

// ---------- MCP 工具注册 ----------
const { createMCPServer } = await import('../../server/src/mcp/server');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const [ct, st] = InMemoryTransport.createLinkedPair();
const server = await createMCPServer('');
const client = new Client({ name: 't06490-gate', version: '1.0.0' }, { capabilities: {} });
await server.connect(st); await client.connect(ct);
const names = (await client.listTools()).tools.map((t) => t.name);
check('MCP 注册步骤/证据/收口/时间线', ['mtask_test_append_step', 'mtask_test_attach_evidence', 'mtask_test_finish_run', 'mtask_test_run_timeline'].every((n) => names.includes(n)));
const mcpTl = await client.callTool({ name: 'mtask_test_run_timeline', arguments: { runId: r1.runId, testType: 'ui' } });
check('MCP timeline 可调用', mcpTl.isError !== true && String((mcpTl.content as Array<{ text?: string }>)[0]?.text ?? '').includes('页面标题正确'));
await client.close(); await server.close();

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
