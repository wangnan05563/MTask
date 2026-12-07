// T06476 门禁脚本：三种拆分粒度 + 草稿生成 + 去重占用（PRD §4.4、FR-SPLIT-01/03/04、AC-06/07/08）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-draft.mts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06476-gate-'));
process.env.MTask_DATA_DIR = DIR;
process.env.MTASK_TEST_AI_TOOL = '';

const { initSchema } = await import('../../server/src/db/schema');
const { getDb, closeDb } = await import('../../server/src/db/connection');
const { startAnalyze, getJob, getMap, publishMap } = await import('../../server/src/services/TestMapAnalyzeService');
const { createDraft, getDraft, dedupeKeyOf, TestDraftError } = await import('../../server/src/services/TestDraftService');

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
const t0 = new Date().toISOString();
db.prepare(
  `INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived)
   VALUES (?,?,?,?,?,?,?,?,?,?,0)`,
).run('p1', 'MTask', '', 0, 10, t0, t0, 'mtask', resolve(process.cwd()), 1);

const wait = async (jobId: string) => {
  let v = getJob(jobId);
  for (let i = 0; i < 400 && v?.status === 'running'; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    v = getJob(jobId);
  }
  return v;
};

const job = startAnalyze({ projectId: 'p1', testType: 'ui', createdBy: 'gate' });
await wait(job.jobId);
const map = getMap(job.mapId) as Record<string, unknown>;
const counts = {
  menu: (db.prepare("SELECT COUNT(*) AS c FROM test_map_nodes WHERE map_id=? AND test_type='ui' AND level='menu' AND status<>'deprecated'").get(job.mapId) as { c: number }).c,
  page: (db.prepare("SELECT COUNT(*) AS c FROM test_map_nodes WHERE map_id=? AND test_type='ui' AND level='page' AND status<>'deprecated'").get(job.mapId) as { c: number }).c,
  function: (db.prepare("SELECT COUNT(*) AS c FROM test_map_nodes WHERE map_id=? AND test_type='ui' AND level='function' AND status<>'deprecated'").get(job.mapId) as { c: number }).c,
};
check('地图节点计数', counts.menu > 0 && counts.page > 0 && counts.function > 0, JSON.stringify(counts));

// 未发布版本禁止拆分
try {
  createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'menu' });
  check('未发布地图禁止拆分', false, '不应成功');
} catch (e) {
  check('未发布地图禁止拆分', e instanceof TestDraftError && e.code === 'TEST_409_MAP_NOT_PUBLISHED', String(e));
}

publishMap(job.mapId, 'gate');
check('地图已发布', (getMap(job.mapId) as Record<string, unknown>).status === 'published', '');

// ---- 菜单级 ----
const menuDraft = createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'menu' });
check('菜单级条目数 = active 菜单节点数', menuDraft.stats.itemCount === counts.menu && menuDraft.stats.nodeCount === counts.menu, `${menuDraft.stats.itemCount}/${counts.menu}`);
check('菜单级全部默认勾选', menuDraft.stats.selectedCount === counts.menu && menuDraft.stats.occupied === 0, JSON.stringify(menuDraft.stats));
check('菜单级标题格式', menuDraft.items.every((i) => i.title.startsWith('【测试】【UI】') && i.title.includes('菜单级') && i.title.length <= 60), menuDraft.items[0]?.title);
check('菜单级模板含覆盖范围/验收标准', menuDraft.items[0] && (getDraft(String(menuDraft.draft.id), 'ui').items[0] as { description_md: string }).description_md.includes('## 覆盖范围')
  && (getDraft(String(menuDraft.draft.id), 'ui').items[0] as { description_md: string }).description_md.includes('## 验收标准'), '');
check('菜单级目标项目落当前项目', menuDraft.items.every((i) => i.target_project_id === 'p1'), '');
check('菜单级去重键同草稿唯一', new Set(menuDraft.items.map((i) => i.dedupe_key)).size === menuDraft.items.length, String(menuDraft.items.length));

// ---- 页面级 ----
const pageDraft = createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'page' });
check('页面级条目数 = active page 节点数', pageDraft.stats.itemCount === counts.page, `${pageDraft.stats.itemCount}/${counts.page}`);
check('页面级标题含页面级', pageDraft.items.every((i) => i.title.includes('页面级')), pageDraft.items[0]?.title);
const pageDesc = (getDraft(String(pageDraft.draft.id), 'ui').items[0] as { description_md: string }).description_md;
check('页面级模板含前置条件/覆盖范围', pageDesc.includes('## 前置条件') && pageDesc.includes('## 覆盖范围'), '');
check('页面级节点路径含菜单', pageDraft.items.every((i) => i.node_path.includes('→')), pageDraft.items[0]?.node_path);

// ---- 功能点级 ----
const fnDraft = createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'function' });
check('功能点级条目数 = 可执行 function 节点数', fnDraft.stats.itemCount === counts.function - (fnDraft.stats.weakSkipped ?? 0), `${fnDraft.stats.itemCount}/${counts.function} weak=${fnDraft.stats.weakSkipped}`);
const fnItems = getDraft(String(fnDraft.draft.id), 'ui').items as Array<{ description_md: string; complexity: number; node_level: string }>;
check('功能点级模板含正向/反向/边界', fnItems.every((i) => i.description_md.includes('正向用例') && i.description_md.includes('反向用例') && i.description_md.includes('边界用例')), '');
check('功能点级模板含控件证据/页面上下文', fnItems.every((i) => i.description_md.includes('## 控件证据') && i.description_md.includes('## 页面上下文')), '');
check('功能点级复杂度=1', fnItems.every((i) => i.complexity === 1), '');
check('功能点级每条挂 function 节点', fnItems.every((i) => i.node_level === 'function'), '');

// ---- 去重占用：已被开放任务占用 → 默认不勾选 ----
const targetFn = fnDraft.items[0];
const taskId = 'task-occupied';
db.prepare(
  `INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`,
).run(taskId, 'T91001', 'p1', '已占用任务', 'normal', t0, t0);
db.prepare(
  `INSERT INTO test_task_dedupe (dedupe_key,task_id,test_type,node_id,granularity,target_project_id,product_key,created_at)
   VALUES (?,?,?,?,?,?,?,?)`,
).run(targetFn.dedupe_key, taskId, 'ui', targetFn.node_id, 'function', 'p1', 'mtask', t0);
const fnDraft2 = createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'function' });
check('占用条目默认不勾选并标已存在', fnDraft2.items.some((i) => i.dedupe_key === targetFn.dedupe_key && i.selected === 0 && i.title.includes('T91001')), '');
check('占用统计正确', fnDraft2.stats.occupied === 1 && fnDraft2.stats.selectedCount === counts.function - (fnDraft.stats.weakSkipped ?? 0) - 1, JSON.stringify(fnDraft2.stats));

// ---- 类型/粒度校验 ----
try {
  createDraft({ mapId: job.mapId, testType: 'performance', granularity: 'menu' });
  check('跨类型拆分 404', false, '不应成功');
} catch (e) {
  check('跨类型拆分 404', (e as { code?: string }).code === 'TEST_404_TEST_TYPE_MISMATCH', String(e));
}
try {
  createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'scenario' as never });
  check('非法粒度 422', false, '不应成功');
} catch (e) {
  check('非法粒度 422', (e as { code?: string }).code === 'TEST_422_GRANULARITY', String(e));
}

// 去重键公式稳定性
const k1 = dedupeKeyOf({ testType: 'ui', nodeCode: 'page:plan', granularity: 'page', targetProjectId: 'p1', fingerprint: 'fp' });
const k2 = dedupeKeyOf({ testType: 'ui', nodeCode: 'page:plan', granularity: 'page', targetProjectId: 'p1', fingerprint: 'fp' });
const k3 = dedupeKeyOf({ testType: 'performance', nodeCode: 'page:plan', granularity: 'page', targetProjectId: 'p1', scenarioId: 'S1', fingerprint: 'fp' });
check('去重键可复现且类型隔离', k1 === k2 && k1 !== k3 && k1.length === 40, `${k1.slice(0, 8)}/${k3.slice(0, 8)}`);

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
closeDb();
rmSync(DIR, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
