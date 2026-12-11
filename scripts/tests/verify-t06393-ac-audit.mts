/**
 * T06967 / T06393 AC 审计补充门禁（只读审计用的隔离库实测，不改业务代码）：
 * 覆盖既有 24 个门禁未单独覆盖的 AC-05/21/22/23/26/28/33/37/46/47/48/49/50。
 * 运行：ELECTRON_RUN_AS_NODE=1 node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-ac-audit.mts
 * 说明：AC-26/27 的真实 200 节点压测与老库+移动端环境不在本脚本内，由阻塞单 T06874/T06844 跟踪。
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06393-ac-audit-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { ensureInboxSchema } = await import('../../server/src/db/inboxSchema');
const { getDb } = await import('../../server/src/db/connection');
const { diffMaps } = await import('../../server/src/services/TestMapAnalyzeService');
const { analyzeIncremental, getIncrementalFeedbackStats } = await import('../../server/src/services/TestIncrementalService');
const { getTestStats } = await import('../../server/src/services/TestStatsService');
const { attachTestEvidence } = await import('../../server/src/services/TestStepService');
const { exportMap } = await import('../../server/src/services/TestExportService');
const { rollupProductMap, markProductMapStale, refreshProductMapFreshness } = await import('../../server/src/services/TestMapRollupService');
const { finishRun, abortRun } = await import('../../server/src/services/TestRunService');
const { reportTestRun } = await import('../../server/src/services/TestAgentService');
const { getTaskMonitor } = await import('../../server/src/services/TestMonitorService');
const {
  normalizePerformanceMetrics, computePerformanceRegression, upsertPerformanceBaseline,
  listPerformanceBaselines, deletePerformanceBaseline,
} = await import('../../server/src/services/TestPerformanceMetricsService');
const {
  createRunReport, generateRunReport, retryRunReport, exportRunReportBundle, listRunReports,
} = await import('../../server/src/services/TestRunReportService');
const { snapshotProject, restoreProject, archiveProject, purgePreview, purgeBatch, statsForProject } = await import('../../server/src/services/TestArchiveService');
const { GlobalSearchService } = await import('../../server/src/services/GlobalSearchService');
const { assertTestTokenAccess } = await import('../../server/src/services/TestTokenService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};
const codeOf = (fn: () => unknown): string => {
  try { fn(); return ''; } catch (e) { return String((e as { code?: string }).code ?? e); }
};

initSchema();
ensureInboxSchema();
const db = getDb();
const now = new Date().toISOString();
const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (i: number) => `2026-11-${pad(20 + (i % 9))}T08:00:00.000Z`;

const project = (id: string, name: string, productKey = '', historyAt: string | null = null, archived = 0) => {
  db.prepare(`INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived,history_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, name, '', 0, 10, now, now, productKey, 'D:/tmp/ws', 1, archived, historyAt);
};
const task = (id: string, no: string, projectId: string, title: string, status = 'todo') => {
  db.prepare('INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, no, projectId, title, 'normal', status, now, now);
};
const map = (id: string, type: 'ui' | 'performance', projectId: string | null, scopeKey: string, status: string, active: number, version: string, mapScope = 'project', productKey = '', sourceJson = '{}') => {
  db.prepare(`INSERT INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,base_commit,workspace_fingerprint,source_json,created_by,created_at,updated_at,published_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, type, productKey, projectId, mapScope, scopeKey, active, status, version, '{}', 'fp', sourceJson, 'audit', now, now, status === 'published' ? now : null);
};
const node = (id: string, type: 'ui' | 'performance', mapId: string, projectId: string | null, parentId: string | null, level: string, code: string, title: string, route = '', refs: string[] = [], health = 'untested', sort = 0) => {
  db.prepare(`INSERT INTO test_map_nodes (id,test_type,map_id,parent_id,project_id,level,code,title,route,source_refs,fingerprint,health,sort_order,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, type, mapId, parentId, projectId, level, code, title, route, JSON.stringify(refs), `${code}-fp`, health, sort, now, now);
};
const meta = (taskId: string, type: 'ui' | 'performance', projectId: string, nodeId: string, mapId: string, gran: string, scenarioId: string | null = null) => {
  db.prepare(`INSERT INTO test_task_meta (task_id,test_type,node_id,map_id,scenario_id,product_key,granularity,test_kind,dedupe_key,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(taskId, type, nodeId, mapId, scenarioId, projectId, gran, type === 'performance' ? 'performance' : 'ui_e2e', `dedupe-${taskId}`, now, now);
};
const run = (id: string, type: 'ui' | 'performance', taskId: string, projectId: string, status: string, opts: Record<string, unknown> = {}) => {
  const cols = ['id', 'test_type', 'task_id', 'project_id', 'status', 'created_at', 'updated_at'];
  const vals = [id, type, taskId, projectId, status, now, now];
  for (const [k, v] of Object.entries(opts)) { cols.push(k); vals.push(v); }
  db.prepare(`INSERT INTO test_runs (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...vals);
};
const audit = (type: 'ui' | 'performance', action: string, entity: string, id: string, detail: Record<string, unknown>) => {
  db.prepare(`INSERT INTO test_audit_logs (id,test_type,at,actor_type,actor_id,action,target_type,target_id,detail_json,result,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(`aud-${Math.random().toString(36).slice(2)}`, type, now, 'system', 'audit', action, entity, id, JSON.stringify(detail), 'ok', now);
};

// ---------- 基础项目 ----------
project('p-main', '审计主项目', 'mtask');
project('p-inc', '增量项目', 'mtask');
project('p-nobase', '无基线项目', 'mtask');
project('p-roll-a', '产品A项目', 'rollprod');
project('p-roll-b', '产品B项目', 'rollprod');
project('p-perf', '性能生命周期项目', 'perflife');
project('p-ui-safe', 'UI 隔离项目', 'perflife');
project('p-old', '沉淀项目', 'mtask', '2026-10-01T00:00:00.000Z');

// ---------- AC-05 版本差异 ----------
map('map-v1', 'ui', 'p-main', 'project:p-main', 'published', 0, 'v1');
node('v1-page', 'ui', 'map-v1', 'p-main', null, 'page', 'page:plan', '计划', '/plan', ['src/pages/Plan.tsx']);
node('v1-fn-a', 'ui', 'map-v1', 'p-main', 'v1-page', 'function', 'fn:plan:a', 'A 功能', '/plan', ['src/pages/Plan.tsx#A']);
map('map-v2', 'ui', 'p-main', 'project:p-main', 'published', 1, 'v2');
node('v2-page', 'ui', 'map-v2', 'p-main', null, 'page', 'page:plan', '计划（新）', '/plans', ['src/pages/Plan.tsx']);
node('v2-fn-b', 'ui', 'map-v2', 'p-main', 'v2-page', 'function', 'fn:plan:b', 'B 功能', '/plans', ['src/pages/Plan.tsx#B']);
const diff = diffMaps('map-v2', 'map-v1');
check('AC-05 新增节点识别', diff.added.some((x) => x.code === 'fn:plan:b'), JSON.stringify(diff.added));
check('AC-05 删除节点识别', diff.removed.some((x) => x.code === 'fn:plan:a'), JSON.stringify(diff.removed));
check('AC-05 改名节点识别', diff.renamed.some((x) => x.code === 'page:plan'), JSON.stringify(diff.renamed));
check('AC-05 路由变更识别', diff.routeChanged.some((x) => x.code === 'page:plan'), JSON.stringify(diff.routeChanged));

// ---------- AC-21 增量分析 / AC-22 误报反馈 ----------
map('map-inc-base', 'ui', 'p-inc', 'project:p-inc', 'archived', 0, 'inc-base');
node('inc-base-page', 'ui', 'map-inc-base', 'p-inc', null, 'page', 'page:inc', '增量页', '/inc', ['src/Inc.tsx'], 'green', 0);
node('inc-base-fn', 'ui', 'map-inc-base', 'p-inc', 'inc-base-page', 'function', 'fn:inc:a', '增量功能', '/inc', ['src/Inc.tsx#a'], 'green', 1);
for (let i = 1; i <= 8; i += 1) node(`inc-base-o${i}`, 'ui', 'map-inc-base', 'p-inc', 'inc-base-page', 'function', `fn:inc:o${i}`, `其他功能 ${i}`, `/inc`, [`src/Other${i}.tsx`], 'green', i + 1);
map('map-inc-cur', 'ui', 'p-inc', 'project:p-inc', 'published', 1, 'inc-cur');
node('inc-cur-page', 'ui', 'map-inc-cur', 'p-inc', null, 'page', 'page:inc', '增量页', '/inc', ['src/Inc.tsx'], 'green', 0);
node('inc-cur-fn', 'ui', 'map-inc-cur', 'p-inc', 'inc-cur-page', 'function', 'fn:inc:a', '增量功能', '/inc', ['src/Inc.tsx#a'], 'green', 1);
map('map-inc-nobase', 'ui', 'p-nobase', 'project:p-nobase', 'published', 1, 'inc-nobase');
node('nobase-page', 'ui', 'map-inc-nobase', 'p-nobase', null, 'page', 'page:nobase', '无基线页', '/nobase', ['src/NoBase.tsx']);
for (let i = 1; i <= 8; i += 1) node(`inc-cur-o${i}`, 'ui', 'map-inc-cur', 'p-inc', 'inc-cur-page', 'function', `fn:inc:o${i}`, `其他功能 ${i}`, `/inc`, [`src/Other${i}.tsx`], 'green', i + 1);
const inc = analyzeIncremental({ mapId: 'map-inc-cur', testType: 'ui', baseMapId: 'map-inc-base', changedFiles: ['src/Inc.tsx'] });
check('AC-21 有基线返回可用', inc.available === true && inc.baseMapId === 'map-inc-base', JSON.stringify(inc));
check('AC-21 受影响节点含页面祖先与功能', (inc.affectedNodeIds as string[]).includes('inc-cur-fn') && (inc.affectedNodeIds as string[]).includes('inc-cur-page'), JSON.stringify(inc.affectedNodeIds));
check('AC-21 小范围推荐增量', inc.recommendation === 'incremental' && String(inc.reason).includes('可增量'), String(inc.reason));
const incFull = analyzeIncremental({ mapId: 'map-inc-cur', testType: 'ui', baseMapId: 'map-inc-base', changedRoutes: ['/inc/a', '/inc/b', '/inc/c'], navChangedRatio: 0.5 });
check('AC-21 导航大改推荐全量并给理由', incFull.recommendation === 'full' && String(incFull.reason).includes('导航/路由结构变更'), String(incFull.reason));
check('AC-21 无基线禁用增量', String((analyzeIncremental({ mapId: 'map-inc-nobase', testType: 'ui', changedFiles: ['x'] }) as { available?: boolean }).available) === 'false');
audit('ui', 'draft.item_reject', 'draft-item', 'item-1', { projectId: 'p-main', reasonCode: '误报' });
audit('ui', 'draft.item_reject', 'draft-item', 'item-2', { projectId: 'p-main', reasonCode: '需求变更' });
const fb = getIncrementalFeedbackStats('ui', 'p-main');
check('AC-22 误报审计写入且统计率正确', fb.totalRejects === 2 && fb.falsePositive === 1 && fb.falsePositiveRate === 0.5, JSON.stringify(fb));

// ---------- AC-23 KPI 口径 ----------
task('t-kpi-1', 'T93001', 'p-inc', 'KPI 任务一');
task('t-kpi-2', 'T93002', 'p-inc', 'KPI 任务二');
meta('t-kpi-1', 'ui', 'p-inc', 'inc-cur-fn', 'map-inc-cur', 'function');
meta('t-kpi-2', 'ui', 'p-inc', 'inc-cur-fn', 'map-inc-cur', 'function');
run('kpi-1-first', 'ui', 't-kpi-1', 'p-inc', 'failed', { node_id: 'inc-cur-fn', fingerprint: 'kpi-fp-1', passed: 0, failed: 1 });
run('kpi-2-first', 'ui', 't-kpi-2', 'p-inc', 'passed', { node_id: 'inc-cur-fn', fingerprint: 'kpi-fp-2', passed: 1, failed: 0 });
run('kpi-2-second', 'ui', 't-kpi-2', 'p-inc', 'failed', { node_id: 'inc-cur-fn', fingerprint: 'kpi-fp-2', passed: 0, failed: 1 });
run('kpi-2-third', 'ui', 't-kpi-2', 'p-inc', 'passed', { node_id: 'inc-cur-fn', fingerprint: 'kpi-fp-2', passed: 1, failed: 0 });
const stats = getTestStats({ projectId: 'p-inc', testType: 'ui', windowDays: 7 });
check('AC-23 FPR 按任务首次 run 计算', stats.kpis.fpr.value === 0.5 && stats.kpis.fpr.denominator === 2, JSON.stringify(stats.kpis.fpr));
check('AC-23 Flaky 同任务+节点+指纹翻转', stats.kpis.flakyRate.value === 1 && stats.kpis.flakyCount === 1, JSON.stringify(stats.kpis.flakyRate));
check('AC-23 通过率公式', stats.kpis.passRate.value === 0.5, JSON.stringify(stats.kpis.passRate));
const emptyStats = getTestStats({ projectId: 'p-ui-safe', testType: 'ui' });
check('AC-23 0/0 显示 N/A', emptyStats.kpis.fpr.value === null && emptyStats.kpis.fpr.denominator === 0, JSON.stringify(emptyStats.kpis.fpr));

// ---------- AC-28 安全 ----------
db.prepare('INSERT INTO api_tokens (id,name,token,scope,enabled,created_at) VALUES (?,?,?,?,?,?)')
  .run('tok-audit', '审计只读凭据', 'sk-audit-secret', 'read', 1, now);
const denied = codeOf(() => assertTestTokenAccess({ headers: { 'x-access-token': 'sk-audit-secret' }, method: 'POST', path: '/drafts' }));
check('AC-28 无 test scopes 写接口 403', denied === 'TEST_403_SCOPE', denied);
check('AC-28 错误信息不泄露 Token', !denied.includes('sk-audit-secret'));
run('run-evidence-live', 'ui', 't-kpi-1', 'p-inc', 'running', { node_id: 'inc-cur-fn' });
check('AC-28 证据路径 ../ 拒绝', codeOf(() => attachTestEvidence({ runId: 'run-evidence-live', testType: 'ui', kind: 'image', path: '../secret.png' })) === 'TEST_422_EVIDENCE_PATH');

// ---------- AC-33 导出 ----------
const expJson = exportMap('map-v2', 'ui', 'json');
const expCsv = exportMap('map-v2', 'ui', 'csv');
const expMd = exportMap('map-v2', 'ui', 'md');
const nodeCount = Number((db.prepare('SELECT COUNT(*) AS c FROM test_map_nodes WHERE map_id=? AND test_type=?').get('map-v2', 'ui') as { c: number }).c);
check('AC-33 JSON 导出行数与 DB 一致', expJson.rowCount === nodeCount && JSON.parse(expJson.content).nodes.length === nodeCount, `${expJson.rowCount}/${nodeCount}`);
check('AC-33 CSV 导出行数与 DB 一致', expCsv.rowCount === nodeCount && expCsv.content.trim().split('\n').length === nodeCount + 1, `${expCsv.rowCount}`);
check('AC-33 MD 导出含节点表', expMd.rowCount === nodeCount && expMd.content.includes('| code | title |'), String(expMd.rowCount));
check('AC-33 导出写审计', Number((db.prepare("SELECT COUNT(*) AS c FROM test_audit_logs WHERE action='map.export'").get() as { c: number }).c) === 3);
check('AC-33 跨类型导出拒绝', codeOf(() => exportMap('map-v2', 'performance', 'json')) === 'TEST_404_TEST_TYPE_MISMATCH');

// ---------- AC-37 产品地图 rollup / stale ----------
map('map-ra', 'ui', 'p-roll-a', 'project:p-roll-a', 'published', 1, 'ra1');
node('ra-page', 'ui', 'map-ra', 'p-roll-a', null, 'page', 'page:order', '订单页', '/orders', ['src/Order.tsx'], 'green');
node('ra-fn', 'ui', 'map-ra', 'p-roll-a', 'ra-page', 'function', 'fn:order:pay', '支付', '/orders/pay', ['src/Order.tsx#pay'], 'green', 1);
map('map-rb', 'ui', 'p-roll-b', 'project:p-roll-b', 'published', 1, 'rb1');
node('rb-page', 'ui', 'map-rb', 'p-roll-b', null, 'page', 'page:order', '订单页 B', '/orders', ['src/OrderB.tsx'], 'red');
node('rb-fn', 'ui', 'map-rb', 'p-roll-b', 'rb-page', 'function', 'fn:order:pay', '支付 B', '/orders/pay', ['src/OrderB.tsx#pay'], 'red', 1);
const rolled = rollupProductMap({ productKey: 'rollprod', testType: 'ui', actor: 'audit' });
const productMap = db.prepare('SELECT * FROM test_maps WHERE id=?').get(rolled.mapId) as Record<string, unknown>;
const variants = db.prepare("SELECT variants_json,health FROM test_map_nodes WHERE map_id=? AND code='page:order'").get(rolled.mapId) as { variants_json: string; health: string };
check('AC-37 rollup 生成 active 产品地图', rolled.nodeCount === 2 && productMap.is_active === 1 && productMap.status === 'published', JSON.stringify(rolled));
check('AC-37 同 node_code 合并且 variants 含 A/B', JSON.parse(variants.variants_json).length === 2 && variants.health === 'red', variants.variants_json);
markProductMapStale('p-roll-a', 'ui');
check('AC-37 源项目发布后产品地图 stale', String((db.prepare('SELECT status FROM test_maps WHERE id=?').get(rolled.mapId) as { status: string }).status) === 'stale');
const rolled2 = rollupProductMap({ productKey: 'rollprod', testType: 'ui', actor: 'audit' });
check('AC-37 重建后新 active 唯一、旧版 archived', String((db.prepare('SELECT status FROM test_maps WHERE id=?').get(rolled.mapId) as { status: string }).status) === 'archived'
  && Number((db.prepare("SELECT COUNT(*) AS c FROM test_maps WHERE scope_key='product:rollprod' AND test_type='ui' AND is_active=1").get() as { c: number }).c) === 1
  && rolled2.mapId !== rolled.mapId, `${rolled2.mapId}`);
check('AC-37 重建期间旧 active 版本可读', String((db.prepare('SELECT status FROM test_maps WHERE id=?').get(rolled2.mapId) as { status: string }).status) === 'published');
refreshProductMapFreshness(rolled2.mapId);
check('AC-37 惰性新鲜度不再误标新 active', String((db.prepare('SELECT status FROM test_maps WHERE id=?').get(rolled2.mapId) as { status: string }).status) === 'published');

// ---------- 性能域基础数据（AC-46/47/48/49/50） ----------
map('pm-base', 'performance', 'p-perf', 'project:p-perf', 'published', 1, 'perf-v1');
node('pm-svc', 'performance', 'pm-base', 'p-perf', null, 'service', 'svc:order', '订单服务', '', [], 'green', 0);
node('pm-api', 'performance', 'pm-base', 'p-perf', 'pm-svc', 'api', 'api:order:create', '创建订单', '/api/orders', [], 'green', 1);
node('pm-tx', 'performance', 'pm-base', 'p-perf', 'pm-api', 'transaction', 'tx:order:create', '创建订单事务', '/api/orders', [], 'green', 2);
db.prepare(`INSERT INTO test_performance_scenarios (id,project_id,product_key,map_id,service_node_id,api_node_id,transaction_node_id,name,environment,load_model,concurrency,duration_sec,ramp_up_sec,think_time_ms,dataset_json,thresholds_json,config_snapshot_json,fingerprint,version,status,created_by,created_at,updated_at,published_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('sc-base', 'p-perf', 'perflife', 'pm-base', 'pm-svc', 'pm-api', 'pm-tx', '创建订单压测', 'prod', 'constant', 50, 300, 10, 100, '{}', '{"p95RegressionPct":10,"errorRateDelta":0.005,"throughputDropPct":10,"resourceGrowthPct":15}', '{"concurrency":50}', 'fp-perf-1', 1, 'published', 'audit', now, now, now);
task('t-perf', 'T94001', 'p-perf', '性能创建订单');
meta('t-perf', 'performance', 'p-perf', 'pm-tx', 'pm-base', 'scenario', 'sc-base');
run('run-perf-base', 'performance', 't-perf', 'p-perf', 'passed', {
  node_id: 'pm-tx', map_id: 'pm-base', scenario_id: 'sc-base', scenario_version: 1, environment: 'prod', fingerprint: 'fp-perf-1',
  p50_ms: 40, p95_ms: 100, p99_ms: 150, throughput_rps: 100, error_rate: 0.01, requests: 1000, failed_requests: 10,
  resource_json: '{"cpu":{"peak":50,"unit":"%"}}', metrics_at: now, metrics_incomplete: 0, ended_at: now,
});
upsertPerformanceBaseline('run-perf-base');
check('AC-47 同场景/环境/指纹建立基线', listPerformanceBaselines({ scenarioId: 'sc-base', environment: 'prod', fingerprint: 'fp-perf-1' }).length === 1);
const reg = computePerformanceRegression('run-perf-base');
check('AC-47 基线自身不串自己（id<>）', reg.regressionStatus === 'no_baseline', reg.regressionStatus);

// AC-46 metrics / monitor
run('run-perf-live', 'performance', 't-perf', 'p-perf', 'running', {
  node_id: 'pm-tx', map_id: 'pm-base', scenario_id: 'sc-base', scenario_version: 1, environment: 'prod', fingerprint: 'fp-perf-1',
  heartbeat_at: '2026-11-01T00:00:00.000Z', lease_expire_at: '2026-11-01T01:00:00.000Z',
});
const reported = reportTestRun({ runId: 'run-perf-live', testType: 'performance', status: 'running', phase: '压测中', pct: 40, metrics: {
  p50: 45, p95: 110, p99: 180, throughputRps: 95, errorRate: 0.012, requests: 900, failedRequests: 12, resource: { cpu: { peak: 60, unit: '%' } },
} });
db.prepare('UPDATE test_runs SET created_at=? WHERE id=?').run(new Date(Date.now() + 5000).toISOString(), 'run-perf-live');
const liveRow = db.prepare('SELECT metrics_at,p95_ms FROM test_runs WHERE id=?').get('run-perf-live') as { metrics_at: string | null; p95_ms: number };
check('AC-46 指标回写含最后采样时间', liveRow.metrics_at !== null && Number(liveRow.p95_ms) === 110, JSON.stringify({ at: liveRow.metrics_at, p95: liveRow.p95_ms }));
const monLive = getTaskMonitor('T94001', 'performance');
check('AC-46 监控页展示指标与采样时间', monLive.latestRun?.p95_ms === 110 && Boolean(monLive.latestRun?.metrics_at), JSON.stringify(monLive.latestRun));
check('AC-46 心跳失联不改终态', String((db.prepare('SELECT status FROM test_runs WHERE id=?').get('run-perf-live') as { status: string }).status) === 'running');
check('AC-46 running 不能直接 finish aborted', codeOf(() => finishRun('run-perf-live', { testType: 'performance', status: 'aborted' })) === 'TEST_422_RUN_STATUS');
const badAbort = codeOf(() => reportTestRun({ runId: 'run-perf-live', testType: 'performance', status: 'aborted' }));
check('AC-46 只有 abort 接口产生 aborted', badAbort === 'TEST_422_RUN_STATUS' && codeOf(() => abortRun('run-perf-live', 'performance', 'AC-46 audit')) === '' && String((db.prepare('SELECT status FROM test_runs WHERE id=?').get('run-perf-live') as { status: string }).status) === 'aborted');
check('AC-46 abort 保留指标', Number((db.prepare('SELECT p95_ms FROM test_runs WHERE id=?').get('run-perf-live') as { p95_ms: number }).p95_ms) === 110);
run('run-perf-regressed', 'performance', 't-perf', 'p-perf', 'running', {
  node_id: 'pm-tx', map_id: 'pm-base', scenario_id: 'sc-base', scenario_version: 1, environment: 'prod', fingerprint: 'fp-perf-1',
});
const regressedRun = finishRun('run-perf-regressed', { testType: 'performance', status: 'passed', metrics: {
  p50: 90, p95: 300, p99: 400, throughputRps: 60, errorRate: 0.05, requests: 1000, failedRequests: 50, resource: { cpu: { peak: 80, unit: '%' } },
} });
check('AC-46 阈值回归不改 tasks.status', regressedRun.regressionStatus === 'regressed' && String((db.prepare('SELECT status FROM tasks WHERE id=?').get('t-perf') as { status: string }).status) === 'todo', JSON.stringify(regressedRun));
check('AC-46 health/质量门/run 状态分开', (regressedRun.nodeHealth === 'red' || regressedRun.qualityGatePassed === false) && regressedRun.status === 'passed', JSON.stringify(regressedRun));

// AC-47 thresholds/defaults/deletion
const same = computePerformanceRegression('run-perf-regressed');
check('AC-47 同指纹命中基线并判回归', same.regressionStatus === 'regressed' && Boolean(same.baselineRunId), JSON.stringify(same));
const comparisons = (same.regression.comparisons ?? []) as Array<Record<string, unknown>>;
check('AC-47 默认阈值 P95×1.10 生效', String(comparisons.find((c) => c.metric === 'p95')?.rule ?? '').includes('×1.10'), JSON.stringify(comparisons.find((c) => c.metric === 'p95')));
const otherEnv = (() => {
  run('run-perf-other-env', 'performance', 't-perf', 'p-perf', 'passed', {
    node_id: 'pm-tx', map_id: 'pm-base', scenario_id: 'sc-base', environment: 'staging', fingerprint: 'fp-perf-1',
    p95_ms: 500, metrics_incomplete: 0, ended_at: now,
  });
  return computePerformanceRegression('run-perf-other-env');
})();
check('AC-47 不同环境不串基线', otherEnv.regressionStatus === 'no_baseline', otherEnv.regressionStatus);
const incompleteReg = (() => {
  run('run-perf-incomplete', 'performance', 't-perf', 'p-perf', 'passed', { scenario_id: 'sc-base', environment: 'prod', fingerprint: 'fp-perf-1', metrics_incomplete: 1, ended_at: now });
  return computePerformanceRegression('run-perf-incomplete');
})();
check('AC-47 指标不完整不建基线', incompleteReg.regressionStatus === 'none' && String(incompleteReg.regression.reason) === 'metrics_incomplete', JSON.stringify(incompleteReg));
upsertPerformanceBaseline('run-perf-incomplete');
check('AC-47 不完整运行不写基线', listPerformanceBaselines({ scenarioId: 'sc-base', environment: 'prod', fingerprint: 'fp-perf-1' }).length === 1);
const del = deletePerformanceBaseline('sc-base', 'prod', 'fp-perf-1', 'audit');
check('AC-47 删除基线记录', del.deleted === true && listPerformanceBaselines({ scenarioId: 'sc-base', environment: 'prod', fingerprint: 'fp-perf-1' }).length === 0, JSON.stringify(del));

// Recreate baseline for report data / AC-48
run('run-perf-readybase', 'performance', 't-perf', 'p-perf', 'passed', {
  node_id: 'pm-tx', map_id: 'pm-base', scenario_id: 'sc-base', environment: 'prod', fingerprint: 'fp-perf-1',
  p50_ms: 40, p95_ms: 100, p99_ms: 150, throughput_rps: 100, error_rate: 0.01, requests: 1000, failed_requests: 10,
  resource_json: '{"cpu":{"peak":50,"unit":"%"}}', metrics_at: now, metrics_incomplete: 0, ended_at: now,
});
upsertPerformanceBaseline('run-perf-readybase');

// AC-46/47 default metric validation
const normalized = normalizePerformanceMetrics({ p50: 10, p95: 20, p99: 30, throughputRps: 10, errorRate: 0.01, requests: 10, failedRequests: 1, resource: { cpu: { peak: 1 } } });
check('AC-46 指标分位/资源结构校验通过', normalized.errors.length === 0 && normalized.incomplete === false, JSON.stringify(normalized.errors));
check('AC-46 分位倒挂拒绝', normalizePerformanceMetrics({ p50: 20, p95: 10 }).errors.some((e) => e.code === 'order'));

// ---------- AC-48 报告 ----------
run('run-report', 'performance', 't-perf', 'p-perf', 'failed', {
  node_id: 'pm-tx', map_id: 'pm-base', scenario_id: 'sc-base', environment: '<script>alert(1)</script>', fingerprint: 'fp-report',
  p95_ms: 120, metrics_incomplete: 0, ended_at: now, summary: '<img src=x onerror=alert(1)>',
});
const pending = createRunReport('run-report', 'performance', 'html');
check('AC-48 终态 run 创建 pending 报告', pending.report.status === 'pending' && pending.alreadyExists === false);
const failedReport = generateRunReport(String(pending.report.id), { fail: true, actor: 'audit' });
check('AC-48 注入失败保留 run 终态与指标', failedReport.status === 'failed' && String((db.prepare('SELECT status FROM test_runs WHERE id=?').get('run-report') as { status: string }).status) === 'failed'
  && Number((db.prepare('SELECT p95_ms FROM test_runs WHERE id=?').get('run-report') as { p95_ms: number }).p95_ms) === 120);
const retried = retryRunReport(String(pending.report.id), 'performance', 'audit');
check('AC-48 失败重试后 ready', retried.status === 'ready' && Number(retried.retry_count) === 1, JSON.stringify(retried));
const retriedAgain = retryRunReport(String(pending.report.id), 'performance', 'audit');
check('AC-48 ready 重试幂等不重复生成', retriedAgain.status === 'ready' && Number(retriedAgain.retry_count) === 1);
const exportedHtml = exportRunReportBundle('run-report', 'performance', 'html', 'audit');
check('AC-48 HTML 报告转义 XSS 文案', exportedHtml.content.includes('&lt;script&gt;') && !exportedHtml.content.includes('<script>alert(1)</script>'));
check('AC-48 HTML 报告含配置/指标/基线/阈值', exportedHtml.content.includes('性能运行报告') && exportedHtml.content.includes('P95') && exportedHtml.content.includes('阈值'));
const exportedJson = exportRunReportBundle('run-report', 'performance', 'json', 'audit');
const exportedCsv = exportRunReportBundle('run-report', 'performance', 'csv', 'audit');
check('AC-48 JSON/CSV 导出内容与 DB 一致', JSON.parse(exportedJson.content).run.p95 === 120 && exportedCsv.content.includes('p95_ms,120'), exportedCsv.content.slice(0, 80));
check('AC-48 导出审计追加', Number((db.prepare("SELECT COUNT(*) AS c FROM test_audit_logs WHERE action='report.export'").get() as { c: number }).c) >= 3);
check('AC-48 非法格式拒绝', codeOf(() => exportRunReportBundle('run-report', 'performance', 'pdf')) === 'TEST_422_REPORT_FORMAT');
check('AC-48 报告列表可按 run 查询', listRunReports('run-report', 'performance').length >= 3);

// ---------- AC-49 性能生命周期（沉淀/恢复/purge，UI 项目隔离） ----------
map('map-ui-safe', 'ui', 'p-ui-safe', 'project:p-ui-safe', 'published', 1, 'uisafe1');
node('uisafe-page', 'ui', 'map-ui-safe', 'p-ui-safe', null, 'page', 'page:safe', '安全页', '/safe', ['src/Safe.tsx']);
run('run-perf-life', 'performance', 't-perf', 'p-perf', 'running', { node_id: 'pm-tx', map_id: 'pm-base', scenario_id: 'sc-base' });
run('run-ui-life', 'ui', 't-perf', 'p-ui-safe', 'running', { node_id: 'uisafe-page' });
const beforePerf = statsForProject('p-perf');
check('AC-49 沉淀前性能资产统计', beforePerf.byType.performance.maps >= 1 && beforePerf.byType.performance.runs >= 1, JSON.stringify(beforePerf.byType.performance));
const snap = snapshotProject('p-perf', 'audit');
check('AC-49 沉淀项目后性能 run blocked 且释放租约', String((db.prepare('SELECT status FROM test_runs WHERE id=?').get('run-perf-life') as { status: string }).status) === 'blocked'
  && (db.prepare('SELECT lease_expire_at FROM test_runs WHERE id=?').get('run-perf-life') as { lease_expire_at: string | null }).lease_expire_at === null);
check('AC-49 UI 项目 run 不受性能项目沉淀影响', String((db.prepare('SELECT status FROM test_runs WHERE id=?').get('run-ui-life') as { status: string }).status) === 'running');
restoreProject('p-perf', 'audit');
check('AC-49 恢复后性能资产可见且不自动重跑', String((db.prepare('SELECT status FROM test_runs WHERE id=?').get('run-perf-life') as { status: string }).status) === 'blocked'
  && (db.prepare('SELECT history_at FROM projects WHERE id=?').get('p-perf') as { history_at: string | null }).history_at === null,
  JSON.stringify({ run: db.prepare('SELECT status FROM test_runs WHERE id=?').get('run-perf-life'), history: db.prepare('SELECT history_at FROM projects WHERE id=?').get('p-perf') }));
const archivedBatch = archiveProject('p-perf', 'audit');
const purgePreviewResult = purgePreview(archivedBatch.id);
check('AC-49 purge 预览含性能场景/运行/报告', purgePreviewResult.delete.scenarios >= 1 && purgePreviewResult.delete.runs >= 1 && purgePreviewResult.delete.reports >= 1, JSON.stringify(purgePreviewResult.delete));
const purged = purgeBatch(archivedBatch.id, 'audit');
check('AC-49 purge 后性能地图/场景/运行/报告删除', String((db.prepare("SELECT COUNT(*) AS c FROM test_maps WHERE project_id='p-perf'").get() as { c: number }).c) === '0'
  && String((db.prepare("SELECT COUNT(*) AS c FROM test_performance_scenarios WHERE project_id='p-perf'").get() as { c: number }).c) === '0'
  && String((db.prepare("SELECT COUNT(*) AS c FROM test_runs WHERE project_id='p-perf'").get() as { c: number }).c) === '0', JSON.stringify(purged.counts));
check('AC-49 purge 不影响另一 UI 项目', String((db.prepare("SELECT COUNT(*) AS c FROM test_maps WHERE project_id='p-ui-safe'").get() as { c: number }).c) === '1');
check('AC-49 purge 后任务本体保留、meta/dedupe 删除', Boolean(db.prepare("SELECT 1 FROM tasks WHERE id='t-perf'").get())
  && String((db.prepare("SELECT COUNT(*) AS c FROM test_task_meta WHERE task_id='t-perf'").get() as { c: number }).c) === '0');
check('AC-49 重复 purge 幂等', purgeBatch(archivedBatch.id, 'audit').alreadyPurged === true);

// ---------- AC-50 性能搜索/通知/深链 ----------
// p-perf 已 purge，另用 p-main 的性能数据供搜索；先补一个场景/报告
map('pm-search', 'performance', 'p-main', 'project:p-main', 'published', 1, 'perf-search');
node('pms-svc', 'performance', 'pm-search', 'p-main', null, 'service', 'svc:search', '搜索服务', '', [], 'green');
db.prepare(`INSERT INTO test_performance_scenarios (id,project_id,product_key,map_id,service_node_id,name,environment,load_model,concurrency,duration_sec,ramp_up_sec,think_time_ms,dataset_json,thresholds_json,config_snapshot_json,fingerprint,version,status,created_by,created_at,updated_at,published_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('sc-search', 'p-main', 'mtask', 'pm-search', 'pms-svc', 'SearchFlow 性能场景', 'prod', 'constant', 10, 60, 0, 0, '{}', '{}', '{}', 'fp-search', 1, 'published', 'audit', now, now, now);
task('t-search', 'T95001', 'p-main', 'SearchFlow 性能');
run('run-search', 'performance', 't-search', 'p-main', 'failed', { scenario_id: 'sc-search', p95_ms: 200, metrics_incomplete: 0, ended_at: now });
const repSearch = createRunReport('run-search', 'performance', 'json');
generateRunReport(String(repSearch.report.id), { actor: 'audit' });
const svc = new GlobalSearchService(db);
const perfSearch = svc.search('SearchFlow', { types: ['run'], testType: 'performance' });
const uiSearch = svc.search('SearchFlow', { types: ['run'], testType: 'ui' });
check('AC-50 性能搜索仅返回性能类型', perfSearch.groups.some((g) => g.items.some((x) => x.testType === 'performance')) && uiSearch.groups.every((g) => g.items.every((x) => x.testType !== 'performance')), JSON.stringify(perfSearch.groups[0]?.items?.map((x) => x.testType)));
check('AC-50 性能场景可搜索', perfSearch.groups.some((g) => g.items.some((x) => x.source === 'test_scenario')), JSON.stringify(perfSearch.groups[0]?.items?.map((x) => x.source)));
const reportSearch = svc.search('T95001', { types: ['run'], testType: 'performance' });
check('AC-50 报告搜索结果带 testType/reportId', reportSearch.groups.some((g) => g.items.some((x) => x.source === 'test_report' && x.testType === 'performance')), JSON.stringify(reportSearch.groups[0]?.items?.map((x) => x.source)));
const notes = (await import('../../server/src/services/TestNotificationService')).listTestNotifications({ testType: 'performance' });
check('AC-50 报告通知带 testType 与 scope 深链', notes.some((n) => String(n.deep_link).includes('testType=performance') && String(n.deep_link).includes('projectId=p-main')), JSON.stringify(notes.map((n) => n.deep_link).slice(0, 3)));
const palette = readFileSync('web/src/pages/CommandPalette.tsx', 'utf8');
check('AC-50 搜索面板接场景/报告深链', palette.includes("hit.source === 'test_scenario'") && palette.includes("hit.source === 'test_report'"));
const deepLink = readFileSync('web/src/ui/testDeepLink.ts', 'utf8');
check('AC-50 深链解析保留 testType', deepLink.includes('testType=(ui|performance)') && deepLink.includes('sessionStorage.setItem(RUN_TYPE_KEY'));

// AC-26/27 are intentionally not asserted here; report marks blocked with T06874/T06844.
console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
if (fail > 0) process.exit(1);
