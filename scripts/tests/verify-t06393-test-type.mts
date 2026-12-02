// T06474 门禁脚本：UI/性能类型隔离底座（PRD §6.5 类型契约、§4.14.1、FR-TYPE-01/02、AC-43）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-type.mts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06474-gate-'));
process.env.MTask_DATA_DIR = DIR;
process.env.MTASK_TEST_AI_TOOL = '';

const { initSchema } = await import('../../server/src/db/schema');
const { getDb, closeDb } = await import('../../server/src/db/connection');
const { startAnalyze, getJob, getMap, getMapNodes, listMaps, publishMap } = await import(
  '../../server/src/services/TestMapAnalyzeService'
);
const {
  resolveTestType,
  assertEntityTestType,
  emitTestChange,
  TestProtocolError,
} = await import('../../server/src/services/TestProtocolService');
const { changeBus } = await import('../../server/src/services/ChangeBus');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) {
    pass += 1;
    console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name} :: ${detail}`);
  }
};

initSchema();
const db = getDb();
const now = new Date().toISOString();
db.prepare(
  `INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived)
   VALUES (?,?,?,?,?,?,?,?,?,?,0)`,
).run('p1', 'MTask', '', 0, 10, now, now, 'mtask', resolve(process.cwd()), 1);

const wait = async (jobId: string) => {
  let v = getJob(jobId);
  for (let i = 0; i < 400 && v?.status === 'running'; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    v = getJob(jobId);
  }
  return v;
};

// ---- 契约函数 ----
check('缺省读接口回落 ui', resolveTestType('', {}) === 'ui', resolveTestType('', {}));
try {
  resolveTestType('api', {});
  check('非法 testType 422', false, '不应成功');
} catch (e) {
  check(
    '非法 testType 422',
    e instanceof TestProtocolError && e.code === 'TEST_422_TEST_TYPE_INVALID' && e.status === 422,
    String(e),
  );
}
try {
  resolveTestType(undefined, { required: true });
  check('写接口缺 testType 422', false, '不应成功');
} catch (e) {
  check('写接口缺 testType 422', e instanceof TestProtocolError && e.code === 'TEST_422_TEST_TYPE_REQUIRED', String(e));
}
try {
  assertEntityTestType('performance', 'ui', '地图');
  check('跨类型实体 404', false, '不应成功');
} catch (e) {
  check(
    '跨类型实体 404',
    e instanceof TestProtocolError && e.code === 'TEST_404_TEST_TYPE_MISMATCH' && e.status === 404,
    String(e),
  );
}

// ---- UI 地图 ----
const uiJob = startAnalyze({ projectId: 'p1', testType: 'ui', createdBy: 'gate' });
await wait(uiJob.jobId);
publishMap(uiJob.mapId, 'gate');
const uiMap = getMap(uiJob.mapId) as Record<string, unknown>;
const uiNodes = getMapNodes(uiJob.mapId, 'ui');
check('UI 地图 published/active', uiMap.status === 'published' && Number(uiMap.is_active) === 1, `${uiMap.status}/${uiMap.is_active}`);
check('UI 节点数 > 0', uiNodes.length > 0, String(uiNodes.length));

// ---- 同 scope 造性能地图（P1 才开放真实解析，此处验证底座） ----
const perfMapId = 'perf-map-1';
db.prepare(
  `INSERT INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,created_at,updated_at)
   VALUES (?,?,?,?,?,?,0,'draft',?,?,?)`,
).run(perfMapId, 'performance', 'mtask', 'p1', 'project', 'project:p1', 'v20261127-1', now, now);
db.prepare(
  `INSERT INTO test_map_nodes (id,test_type,map_id,project_id,level,code,title,route,entry,source_refs,fingerprint,confidence,origin,status,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
).run(
  'perf-node-plan',
  'performance',
  perfMapId,
  'p1',
  'page',
  'page:plan',
  '计划',
  'plan',
  '计划',
  JSON.stringify(['web/src/ui/pages/PlanPage.tsx#PlanPage']),
  'fp-perf',
  0.9,
  'auto',
  'active',
  now,
  now,
);
check('UI/性能同 scope 同 node_code 共存', getMapNodes(uiJob.mapId, 'ui').some((n) => n.code === 'page:plan') && getMapNodes(perfMapId, 'performance').some((n) => n.code === 'page:plan'), 'page:plan');
check('性能节点不被 UI 查询读到', getMapNodes(perfMapId, 'ui').length === 0 && !getMapNodes(uiJob.mapId, 'ui').some((n) => n.id === 'perf-node-plan'), '');

// ---- 列表下推类型 ----
const uiList = listMaps({ projectId: 'p1', testType: 'ui' });
const perfList = listMaps({ projectId: 'p1', testType: 'performance' });
check('UI 列表不含性能地图', uiList.length === 1 && uiList.every((m) => (m as Record<string, unknown>).test_type === 'ui'), String(uiList.length));
check('性能列表不含 UI 地图', perfList.length === 1 && perfList.every((m) => (m as Record<string, unknown>).test_type === 'performance'), String(perfList.length));

// ---- 同 scope 两种类型各自 active 唯一 ----
publishMap(perfMapId, 'gate');
const activeRows = db
  .prepare("SELECT test_type, COUNT(*) AS c FROM test_maps WHERE scope_key='project:p1' AND is_active=1 GROUP BY test_type")
  .all() as Array<{ test_type: string; c: number }>;
check('同 scope UI+性能各 1 个 active', activeRows.length === 2 && activeRows.every((r) => r.c === 1), JSON.stringify(activeRows));
const activePerf = getMap(perfMapId) as Record<string, unknown>;
check('性能地图发布成功', activePerf.status === 'published' && Number(activePerf.is_active) === 1, `${activePerf.status}/${activePerf.is_active}`);

// 同类型再插入 active 触发唯一索引
try {
  db.prepare(
    `INSERT INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,created_at,updated_at)
     VALUES (?,?,?,?,?,?,1,'published',?,?,?)`,
  ).run('perf-map-active-dup', 'performance', 'mtask', 'p1', 'project', 'project:p1', 'v20261127-2', now, now);
  check('同类型第二个 active 被唯一索引拒绝', false, '不应成功');
} catch (e) {
  check('同类型第二个 active 被唯一索引拒绝', /UNIQUE constraint failed/i.test(String(e)), String(e).slice(0, 80));
}

// ---- 变更事件带 testType / scope ----
let seen: Record<string, unknown> | null = null;
const listener = (evt: Record<string, unknown>) => {
  seen = evt;
};
changeBus.once('test-change', listener);
const emitted = emitTestChange('maps', 'performance', { kind: 'map', id: perfMapId, scenarioId: 'S1' }, { dimension: 'project', projectId: 'p1' });
check('事件 payload 带 testType/scope/entity', emitted.testType === 'performance' && emitted.scope.projectId === 'p1' && emitted.entity.id === perfMapId, JSON.stringify(emitted));
check('事件可从 ChangeBus 订阅', Boolean(seen) && (seen as Record<string, unknown>).testType === 'performance', JSON.stringify(seen));

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
closeDb();
rmSync(DIR, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
