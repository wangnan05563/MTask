// T06493 门禁脚本：性能地图与场景校验（PRD §4.14.2/4.14.3、FR-PERF-01/02、AC-44/45）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-performance.mts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06493-gate-'));
process.env.MTask_DATA_DIR = DIR;
const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const {
  buildPerformanceMap, publishPerformanceMap, validatePerformanceMap, validateScenarioConfig,
  createPerformanceScenario, publishPerformanceScenario, createTaskFromScenario, listPerformanceScenarios,
} = await import('../../server/src/services/TestPerformanceService');
const { claimTestTask } = await import('../../server/src/services/TestAgentService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};
const codeOf = (fn: () => unknown): string => {
  try { fn(); return ''; } catch (e) { return (e as { code?: string }).code ?? `OTHER:${String(e)}`; }
};
const detailsOf = (fn: () => unknown): Array<{ field: string; code: string; message: string }> => {
  try { fn(); return []; } catch (e) { return ((e as { details?: Array<{ field: string; code: string; message: string }> }).details) ?? []; }
};

initSchema();
const db = getDb();
const t0 = '2026-11-27T08:00:00.000Z';
db.prepare('INSERT INTO projects (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('p1', 'MTask', t0, t0);

// ---------- AC-44 性能地图层级/证据/发布 ----------
const built = buildPerformanceMap({
  projectId: 'p1', productKey: 'mtask', createdBy: 'gate',
  nodes: [
    { level: 'service', code: 'svc.pay', title: '支付服务', environment: 'prod', sourceRefs: ['openapi:pay.yaml#/info'] },
    { level: 'api', code: 'api.pay.create', title: '创建支付', environment: 'prod', method: 'POST', path: '/api/pay', serviceCode: 'svc.pay', sourceRefs: ['openapi:pay.yaml#/paths/~1api~1pay'] },
    { level: 'transaction', code: 'tx.pay.create', title: '支付下单事务', environment: 'prod', transactionName: 'pay.order.create', serviceCode: 'svc.pay', apiRefs: ['api.pay.create'], sourceRefs: ['apm:tx/pay.order.create'] },
  ],
});
check('生成 performance draft 地图', built.nodeCount === 3 && String((db.prepare('SELECT test_type,status FROM test_maps WHERE id=?').get(built.mapId) as Record<string, unknown>).test_type) === 'performance' && String((db.prepare('SELECT status FROM test_maps WHERE id=?').get(built.mapId) as Record<string, unknown>).status) === 'draft');
check('service/api/transaction 三层齐全', built.nodes.map((n) => n.level).sort().join(',') === 'api,service,transaction');
check('api 挂 service、transaction covers api 依赖边', (db.prepare('SELECT COUNT(*) AS c FROM test_map_edges WHERE map_id=?').get(built.mapId) as { c: number }).c === 2);
check('节点自动生成 code/fingerprint/needs_review', built.nodes.every((n) => String(n.code).length > 0 && String(n.fingerprint).length === 40 && Number(n.needs_review) === 0));
check('地图发布前校验 0 错误', validatePerformanceMap(built.mapId).length === 0);
const publishedMap = publishPerformanceMap(built.mapId, 'gate');
check('发布后 status=published、is_active=1', String(publishedMap.status) === 'published' && Number(publishedMap.is_active) === 1);

const badMap = buildPerformanceMap({
  projectId: 'p1', productKey: 'mtask',
  nodes: [
    { level: 'service', code: 'svc.noev', title: '无证据服务', environment: 'prod' },
    { level: 'api', code: 'api.bad', title: '坏接口', environment: 'prod', method: 'FETCH', path: 'api/pay', serviceCode: 'svc.missing', sourceRefs: ['x'] },
  ],
});
check('无证据/非法 method·path/悬挂父节点输出逐项错误', badMap.errors.some((e) => e.code === 'evidence') && badMap.errors.some((e) => e.code === 'method') && badMap.errors.some((e) => e.code === 'path') && badMap.errors.some((e) => e.code === 'hierarchy'), JSON.stringify(badMap.errors.map((e) => e.code)));
check('校验失败地图禁止发布 422', codeOf(() => publishPerformanceMap(badMap.mapId)) === 'TEST_422_PERF_MAP');

// ---------- AC-45 场景逐字段校验 ----------
const serviceNode = built.nodes.find((n) => n.level === 'service') as Record<string, unknown>;
const apiNode = built.nodes.find((n) => n.level === 'api') as Record<string, unknown>;
const base = {
  mapId: built.mapId, serviceNodeId: String(serviceNode.id), apiNodeId: String(apiNode.id),
  name: '支付下单基线', environment: 'prod', loadModel: 'ramp',
  concurrency: 50, durationSec: 300, rampUpSec: 60, thinkTimeMs: 200,
  datasetJson: { tenant: 't1' }, thresholdsJson: { p95: 300, errorRate: 0.01 },
};
const bad = validateScenarioConfig({
  ...base, name: '', environment: '', loadModel: 'burst', concurrency: 0, durationSec: 30,
  rampUpSec: 90000, thinkTimeMs: -1, datasetJson: { password: 'plain' }, thresholdsJson: { p95: -1, errorRate: 2 }, fingerprint: 'zz',
} as Parameters<typeof validateScenarioConfig>[0]);
const badFields = new Set(bad.errors.map((e) => e.field));
check('非法场景逐字段返回 field/code/message', !bad.ok && ['name', 'environment', 'loadModel', 'concurrency', 'durationSec', 'rampUpSec', 'thinkTimeMs', 'datasetJson', 'thresholdsJson.p95', 'thresholdsJson.errorRate', 'fingerprint'].every((f) => badFields.has(f)), JSON.stringify([...badFields]));
check('非法场景服务层抛 422 并带 details', codeOf(() => createPerformanceScenario({ ...base, name: '' } as never)) === 'TEST_422_SCENARIO_CONFIG' && detailsOf(() => createPerformanceScenario({ ...base, name: '' } as never)).some((d) => d.field === 'name'));
check('数据集明文密码拒绝', validateScenarioConfig({ ...base, datasetJson: { token: 'abc123' } }).errors.some((e) => e.field === 'datasetJson' && e.code === 'secret'));

const valid = validateScenarioConfig(base);
check('合法场景校验通过且生成 40 位指纹', valid.ok && /^[0-9a-f]{40}$/.test(valid.fingerprint), valid.fingerprint);
const created = createPerformanceScenario({ ...base, createdBy: 'gate' });
check('合法场景落库 draft', String((created.scenario as Record<string, unknown>).status) === 'draft' && Number((created.scenario as Record<string, unknown>).version) === 1);
check('重复配置幂等返回原场景', createPerformanceScenario({ ...base, createdBy: 'gate' }).alreadyExists === true);
check('draft 场景不可生成任务', codeOf(() => createTaskFromScenario(String((created.scenario as Record<string, unknown>).id))) === 'TEST_422_SCENARIO_CONFIG');
const pubScenario = publishPerformanceScenario(String((created.scenario as Record<string, unknown>).id));
check('发布场景 status=published', String(pubScenario.status) === 'published');
const taskNo = createTaskFromScenario(String(pubScenario.id));
const taskMeta = db.prepare('SELECT * FROM test_task_meta WHERE scenario_id=?').get(String(pubScenario.id)) as Record<string, unknown>;
check('已发布场景生成性能任务（scenario 粒度）', Boolean(taskNo) && taskMeta.granularity === 'scenario' && taskMeta.test_kind === 'performance');
check('同场景任务幂等', createTaskFromScenario(String(pubScenario.id)) === taskNo);
check('场景列表可按项目筛选', listPerformanceScenarios({ projectId: 'p1' }).length === 1);

// ---------- claim 前二次校验 ----------
const snap = JSON.parse(String(pubScenario.config_snapshot_json)) as Record<string, unknown>;
snap.concurrency = 999;
db.prepare("UPDATE test_performance_scenarios SET config_snapshot_json=? WHERE id=?").run(JSON.stringify(snap), String(pubScenario.id));
check('claim 前配置指纹变更 422 且不生成运行', codeOf(() => claimTestTask({ taskNo, testType: 'performance', platform: 'k6', sessionId: 's-bad' })) === 'TEST_422_SCENARIO_CONFIG' && (db.prepare('SELECT COUNT(*) AS c FROM test_runs WHERE task_id=(SELECT id FROM tasks WHERE task_no=?)').get(taskNo) as { c: number }).c === 0);
db.prepare("UPDATE test_performance_scenarios SET config_snapshot_json=? WHERE id=?").run(String(pubScenario.config_snapshot_json), String(pubScenario.id));
const run = claimTestTask({ taskNo, testType: 'performance', platform: 'k6', sessionId: 's-good' });
const runRow = db.prepare('SELECT * FROM test_runs WHERE id=?').get(run.runId) as Record<string, unknown>;
check('claim 生成性能运行并快照 scenario/version/config', String(runRow.scenario_id) === String(pubScenario.id) && Number(runRow.scenario_version) === 1 && String(runRow.config_snapshot_json).includes('"concurrency":50') && String(runRow.environment) === 'prod');

// ---------- active 唯一 ----------
const built2 = buildPerformanceMap({
  projectId: 'p1', productKey: 'mtask',
  nodes: [{ level: 'service', code: 'svc.order', title: '订单服务', environment: 'prod', sourceRefs: ['openapi:order.yaml#/info'] }],
});
publishPerformanceMap(built2.mapId);
const active = db.prepare("SELECT id FROM test_maps WHERE test_type='performance' AND is_active=1").all() as Array<{ id: string }>;
check('同 scope 仅一个 active 性能地图', active.length === 1 && active[0].id === built2.mapId);
check('旧版本自动 archived', String((db.prepare('SELECT status FROM test_maps WHERE id=?').get(built.mapId) as { status: string }).status) === 'archived');

console.log(`\nT06493 gate: ${pass} PASS / ${fail} FAIL`);
if (fail) process.exit(1);
