// T06480 门禁脚本：项目/产品维度作用域（PRD §4.11、FR-SCOPE-01/02/03、AC-34/35/36）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-scope.mts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06480-gate-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { listProductScopes, resolveScope, assertScopeWritable, activeProjectIds } = await import('../../server/src/services/TestScopeService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};

initSchema();
const db = getDb();
const t0 = new Date().toISOString();
const addProject = (id: string, name: string, productKey: string, extra: { history?: boolean; archived?: boolean } = {}) => {
  db.prepare(
    `INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived,history_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, name, '', 0, 10, t0, t0, productKey, 'D:/tmp/ws', 1, extra.archived ? 1 : 0, extra.history ? t0 : null);
};
addProject('p1', 'MTask A', 'mtask');
addProject('p2', 'MTask B', 'mtask');
addProject('p3', 'AirMirror', 'airmirror');
addProject('p4', 'History', 'mtask', { history: true });
addProject('p5', 'Archived', 'mtask', { archived: true });
addProject('p6', 'NoProduct', '');

check('活跃项目排除历史/归档/空产品不影响项目计数', activeProjectIds().length === 4 && activeProjectIds().includes('p6'), activeProjectIds().join(','));

// 产品 D：仅有历史产品地图、无活跃项目
db.prepare(
  `INSERT INTO test_maps (id,test_type,product_key,map_scope,scope_key,is_active,status,version,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?)`,
).run('map-d', 'ui', 'legacyD', 'product', 'product:legacyD', 1, 'published', 'v1', t0, t0);

const uiProducts = listProductScopes('ui');
const keys = uiProducts.map((p) => p.productKey);
check('产品列表含活跃产品与历史产品', keys.includes('mtask') && keys.includes('airmirror') && keys.includes('legacyD'), keys.join(','));
check('空 product_key 不进入产品下拉', !keys.includes(''), keys.join(','));
check('同产品多项目聚合计数', uiProducts.find((p) => p.productKey === 'mtask')?.activeProjectCount === 2, String(uiProducts.find((p) => p.productKey === 'mtask')?.activeProjectCount));
check('历史/归档项目不计入产品', uiProducts.find((p) => p.productKey === 'mtask')?.activeProjectIds.join(',') === 'p1,p2', '');
check('无活跃项目的产品标只读与空态文案', uiProducts.find((p) => p.productKey === 'legacyD')?.activeProjectCount === 0 && uiProducts.find((p) => p.productKey === 'legacyD')?.message?.includes('暂无活跃项目'), '');
const perfProducts = listProductScopes('performance');
check('产品列表按 testType 隔离（性能无 ui 产品地图）', !perfProducts.some((p) => p.productKey === 'legacyD') && perfProducts.some((p) => p.productKey === 'mtask'), perfProducts.map((p) => p.productKey).join(','));

// 具体产品 mtask：只统计 p1/p2
const productScope = resolveScope({ dimension: 'product', productKey: 'mtask' });
check('具体产品 scopeKey', productScope.scopeKey === 'product:mtask', productScope.scopeKey);
check('具体产品仅聚合活跃项目', productScope.projectIds.join(',') === 'p1,p2', productScope.projectIds.join(','));
check('具体产品 P1 可写（有活跃项目）', productScope.readOnly === false && !productScope.reason, String(productScope.reason));
check('具体产品非聚合态', productScope.aggregate === false, '');

// 产品 D：无活跃项目，只读 + 空态
const legacy = resolveScope({ dimension: 'product', productKey: 'legacyD' });
check('无活跃项目产品可解析且只读', legacy.productKey === 'legacyD' && legacy.readOnly === true && legacy.projectIds.length === 0 && Boolean(legacy.reason), String(legacy.reason));

// 全部产品：只读聚合，覆盖全部活跃项目
const allProducts = resolveScope({ dimension: 'product' });
check('全部产品为只读聚合', allProducts.aggregate === true && allProducts.readOnly === true && allProducts.scopeKey === 'product:all', allProducts.scopeKey);
check('全部产品覆盖全部活跃项目', allProducts.projectIds.length === 4, allProducts.projectIds.join(','));

// 项目维度
const projectScope = resolveScope({ dimension: 'project', projectId: 'p1' });
check('具体项目 scopeKey', projectScope.scopeKey === 'project:p1' && projectScope.projectId === 'p1', projectScope.scopeKey);
check('具体项目可写', projectScope.readOnly === false && projectScope.aggregate === false, '');
check('具体项目带产品归属', projectScope.productKey === 'mtask', projectScope.productKey);
const allProjects = resolveScope({ dimension: 'project' });
check('全部项目为只读聚合', allProjects.aggregate === true && allProjects.readOnly === true, '');
check('全部项目不排除空产品项目', allProjects.projectIds.includes('p6'), allProjects.projectIds.join(','));
const fallback = resolveScope({ dimension: 'project', projectId: 'p4' });
check('历史项目回落全部项目', fallback.aggregate === true && fallback.projectId === '', fallback.projectId);
const badProduct = resolveScope({ dimension: 'product', productKey: '不存在' });
check('失效产品回落全部产品', badProduct.aggregate === true && badProduct.productKey === '', '');
const badDim = resolveScope({ dimension: 'nope' as never, projectId: 'p1' });
check('非法维度回落项目', badDim.dimension === 'project' && badDim.projectId === 'p1', badDim.dimension);
check('resolve 带 testType', resolveScope({ dimension: 'product', productKey: 'mtask', testType: 'performance' }).testType === 'performance', '');

// 写闸门
try {
  assertScopeWritable(allProjects);
  check('聚合态拒绝写', false, '不应成功');
} catch (e) {
  check('聚合态拒绝写', (e as { code?: string }).code === 'TEST_409_SCOPE_READONLY', String(e));
}
try {
  assertScopeWritable(productScope);
  check('具体产品 P1 允许写', true, '');
} catch (e) {
  check('具体产品 P1 允许写', false, String(e));
}
assertScopeWritable(projectScope);
check('具体项目允许写', true, '');

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
