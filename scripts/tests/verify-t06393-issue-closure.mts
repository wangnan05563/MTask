// T06492 门禁脚本：缺陷创建与回归闭环（PRD §4.7、FR-PROT-08/CLOSE-01/02、AC-19/20）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-issue-closure.mts
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06492-gate-'));
process.env.MTask_DATA_DIR = DIR;
const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { claimTestTask } = await import('../../server/src/services/TestAgentService');
const { appendTestStep } = await import('../../server/src/services/TestStepService');
const { finishRun } = await import('../../server/src/services/TestRunService');
const { createIssueFromRun, updateIssueStatus } = await import('../../server/src/services/TestIssueService');
const { getTaskMonitor } = await import('../../server/src/services/TestMonitorService');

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
db.prepare('INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
  .run('task-1', 'T93001', 'p1', '缺陷闭环测试任务', 'normal', 'todo', t0, t0);
db.prepare(`INSERT INTO test_task_meta (task_id,test_type,map_id,node_id,product_key,environment,granularity,test_kind,fingerprint,dedupe_key,created_at,updated_at)
            VALUES ('task-1','ui','map-1','node-page','mtask','chrome','page','ui_e2e','fp','k',?,?)`).run(t0, t0);

// ---------- AC-19 失败转缺陷 ----------
const r1 = claimTestTask({ taskNo: 'T93001', testType: 'ui', platform: 'chrome', sessionId: 's1' });
appendTestStep({ runId: r1.runId, testType: 'ui', seq: 1, kind: 'assertion', status: 'failed', title: '页面标题正确', expected: 'PERT', actual: '404' });
finishRun(r1.runId, { testType: 'ui', status: 'failed', counts: { totalCases: 2, passed: 1, failed: 1, assertionsTotal: 2, assertionsPassed: 1, assertionsFailed: 1 }, summary: '标题失败' });
const created = createIssueFromRun(r1.runId, { testType: 'ui', stepSeq: 1, title: '页面标题 404', severity: 'P1', detail: '预期 PERT，实际 404', createTask: true });
check('失败步骤生成缺陷并建任务', created.created === true && Boolean(created.defectTaskId) && Boolean(created.defectTaskNo), `${created.defectTaskNo}`);
const defect = db.prepare('SELECT title,description,priority,status FROM tasks WHERE id=?').get(String(created.defectTaskId)) as Record<string, unknown>;
check('缺陷任务写入级别/复现步骤', String(defect.title).startsWith('[缺陷][P1]') && String(defect.description).includes(r1.runId) && String(defect.description).includes('步骤 1') && defect.priority === 'high' && defect.status === 'todo');
check('缺陷任务打「缺陷」标签', Boolean(db.prepare("SELECT 1 FROM task_tags WHERE task_id=? AND tag='缺陷'").get(String(created.defectTaskId))));
const again = createIssueFromRun(r1.runId, { testType: 'ui', stepSeq: 1, title: '重复标题', severity: 'P1' });
check('同 run+step 幂等返回原缺陷', again.created === false && again.issue.id === created.issue.id);
const mon1 = getTaskMonitor('T93001', 'ui');
check('监控页展示缺陷与缺陷任务号', mon1.issues.length === 1 && String(mon1.issues[0].defect_task_no) === created.defectTaskNo);
check('看板 Open 缺陷基线=1', mon1.issues.filter((i) => ['open', 'fixing', 'fixed'].includes(String(i.status))).length === 1);

// 非失败 run 拒绝
const rLive = claimTestTask({ taskNo: 'T93001', testType: 'ui', platform: 'chrome', sessionId: 's-live' });
check('运行中不可生成缺陷', codeOf(() => createIssueFromRun(rLive.runId, { testType: 'ui', title: 'x' })) === 'TEST_422_RUN_NOT_FAILED');
finishRun(rLive.runId, { testType: 'ui', status: 'aborted', counts: { totalCases: 1, passed: 0, failed: 0 } });

// ---------- AC-20 修复 → 回归 → verified ----------
updateIssueStatus(created.issue.id, { testType: 'ui', status: 'fixing' });
check('open → fixing', String((db.prepare('SELECT status FROM test_issues WHERE id=?').get(created.issue.id) as { status: string }).status) === 'fixing');
updateIssueStatus(created.issue.id, { testType: 'ui', status: 'fixed' });
check('fixing → fixed', String((db.prepare('SELECT status FROM test_issues WHERE id=?').get(created.issue.id) as { status: string }).status) === 'fixed');
const reg = claimTestTask({ taskNo: 'T93001', testType: 'ui', platform: 'chrome', sessionId: 's-reg' });
finishRun(reg.runId, { testType: 'ui', status: 'passed', counts: { totalCases: 2, passed: 2, failed: 0, assertionsTotal: 2, assertionsPassed: 2, assertionsFailed: 0 }, summary: '回归通过' });
const verified = updateIssueStatus(created.issue.id, { testType: 'ui', status: 'verified', regressionRunId: reg.runId });
check('回归 passed → 缺陷 verified', verified.status === 'verified' && String(verified.regression_run_id) === reg.runId);
check('缺陷任务同步 done', String((db.prepare('SELECT status FROM tasks WHERE id=?').get(String(created.defectTaskId)) as { status: string }).status) === 'done');
check('节点 health → green', String((db.prepare('SELECT health FROM test_map_nodes WHERE id=?').get('node-page') as { health: string }).health) === 'green');
const mon2 = getTaskMonitor('T93001', 'ui');
check('看板 Open 缺陷数下降至 0', mon2.issues.filter((i) => ['open', 'fixing', 'fixed'].includes(String(i.status))).length === 0);

// 回归失败自动 reopen
const rFail2 = claimTestTask({ taskNo: 'T93001', testType: 'ui', platform: 'chrome', sessionId: 's-fail2' });
appendTestStep({ runId: rFail2.runId, testType: 'ui', seq: 1, kind: 'assertion', status: 'failed', title: '复测失败', expected: 'ok', actual: 'bad' });
finishRun(rFail2.runId, { testType: 'ui', status: 'failed', counts: { totalCases: 1, passed: 0, failed: 1 } });
const issue2 = createIssueFromRun(rFail2.runId, { testType: 'ui', stepSeq: 1, title: '复测缺陷', severity: 'P2', createTask: false });
updateIssueStatus(issue2.issue.id, { testType: 'ui', status: 'fixed' });
check('回归失败 409 且回退 open', codeOf(() => updateIssueStatus(issue2.issue.id, { testType: 'ui', status: 'verified', regressionRunId: rFail2.runId })) === 'TEST_409_REGRESSION_FAILED' && String((db.prepare('SELECT status FROM test_issues WHERE id=?').get(issue2.issue.id) as { status: string }).status) === 'open');

// ---------- MCP + UI ----------
const { createMCPServer } = await import('../../server/src/mcp/server');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const [ct, st] = InMemoryTransport.createLinkedPair();
const server = await createMCPServer('');
const client = new Client({ name: 't06492-gate', version: '1.0.0' }, { capabilities: {} });
await server.connect(st); await client.connect(ct);
const names = (await client.listTools()).tools.map((t) => t.name);
check('MCP 注册 create/update issue', names.includes('mtask_test_create_issue') && names.includes('mtask_test_update_issue'));
const mcpList = await client.callTool({ name: 'mtask_test_update_issue', arguments: { issueId: issue2.issue.id, testType: 'ui', status: 'wontfix' } });
check('MCP update_issue 可调用', mcpList.isError !== true && String((mcpList.content as Array<{ text?: string }>)[0]?.text ?? '').includes('wontfix'));
await client.close(); await server.close();

const ui = readFileSync('web/src/pages/test/TestModulePages.tsx', 'utf8');
check('运行详情失败步骤可生成缺陷', ui.includes('data-t06492="create-issue"') && ui.includes('/issues?testType=') && ui.includes('生成缺陷'));
check('监控缺陷行展示状态动作', ui.includes('data-t06492="issue-row"') && ui.includes("updateIssue(i.id, 'fixing')") && ui.includes("updateIssue(i.id, 'fixed')") && ui.includes("updateIssue(i.id, 'verified')"));
check('回归验证要求最新 passed', ui.includes("view.latestRun?.status !== 'passed'") && ui.includes('回归验证'));
check('Open 缺陷计数可见', ui.includes("Open {view.issues.filter"));

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
