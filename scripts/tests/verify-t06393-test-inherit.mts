// T06473 门禁脚本：node_code 跨版本继承 + 墓碑机制（PRD §4.3.5、FR-MAP-05/06、AC-32）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-inherit.mts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06473-gate-'));
process.env.MTask_DATA_DIR = DIR;
process.env.MTASK_TEST_AI_TOOL = '';

const { initSchema } = await import('../../server/src/db/schema');
const { getDb, closeDb } = await import('../../server/src/db/connection');
const {
  startAnalyze,
  getJob,
  getMap,
  getMapNodes,
  diffMaps,
  publishMap,
  TestMapError,
} = await import('../../server/src/services/TestMapAnalyzeService');
const { patchMapNode, addManualNode, listTombstones } = await import('../../server/src/services/TestMapService');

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

const a = startAnalyze({ projectId: 'p1', testType: 'ui', createdBy: 'gate' });
await wait(a.jobId);
const mapA = getMap(a.mapId) as Record<string, unknown>;
const nodesA = getMapNodes(a.mapId);
const byId = new Map(nodesA.map((n) => [String(n.id), n]));
const page = nodesA.find((n) => n.code === 'page:plan');
check('page:plan 存在', Boolean(page), String(page?.title));
const fns = nodesA.filter((n) => n.level === 'function' && String(n.parent_id) === String(page?.id));
const uniq = (arr: Array<Record<string, unknown>>) => {
  const seen = new Set<string>();
  return arr.filter((n) => {
    const sym = String(n.source_refs).split('#')[1] ?? String(n.code);
    if (seen.has(sym)) return false;
    seen.add(sym);
    return true;
  });
};
const picked = uniq(fns).slice(0, 4);
check('Plan 页功能点≥4（唯一符号）', picked.length >= 4, `${fns.length}/${picked.length}`);
const [fn1, fn2, fn3, fn4] = picked as Array<Record<string, unknown>>;

// 人工校正：改名 / 合并 / 废弃 / 拆分 / 新增
patchMapNode(a.mapId, String(page?.id), { action: 'rename', title: '计划（人工改名）', actor: 'gate' });
patchMapNode(a.mapId, String(fn1.id), { action: 'merge', targetCode: String(fn2.code), actor: 'gate' });
patchMapNode(a.mapId, String(fn3.id), { action: 'deprecate', actor: 'gate' });
patchMapNode(a.mapId, String(fn4.id), { action: 'split', titles: ['G1 人工主标题', 'G2 拆分副标题'], actor: 'gate' });
const added = addManualNode(a.mapId, { level: 'function', title: '人工补充功能点', parentId: String(page?.id), actor: 'gate' });
check('人工新增 code 为 manual 段', /^fn:plan:manual:[0-9a-f]{8}$/.test(String(added.code)), String(added.code));
const tombstonesA = listTombstones(a.mapId);
check('墓碑两条（合并+废弃）', tombstonesA.length === 2, JSON.stringify(tombstonesA));
check('合并墓碑 replaced_by 指向目标', tombstonesA.some((t) => t.code === String(fn1.code) && t.reason === 'merge' && t.replaced_by === String(fn2.code)), '');

publishMap(a.mapId, 'gate');
const nodesPublished = getMapNodes(a.mapId);
const renamedInV1 = nodesPublished.find((n) => n.code === 'page:plan') as Record<string, unknown>;
check('v1 改名落库 origin=manual', renamedInV1.origin === 'manual' && renamedInV1.title === '计划（人工改名）', `${renamedInV1.title}/${renamedInV1.origin}`);

// 已发布版本不可变
try {
  patchMapNode(a.mapId, String(page?.id), { action: 'rename', title: 'v1 再改', actor: 'gate' });
  check('published PATCH 返回 409', false, '不应成功');
} catch (e) {
  check('published PATCH 返回 409', e instanceof TestMapError && e.code === 'TEST_409_MAP_IMMUTABLE', String(e));
}

// 重分析 v2（显式基于 v1）
const b = startAnalyze({ projectId: 'p1', testType: 'ui', createdBy: 'gate', baseMapId: a.mapId });
await wait(b.jobId);
const nodesB = getMapNodes(b.mapId);
const codeSet = new Set(nodesB.map((n) => String(n.code)));
const mapB = getMap(b.mapId) as Record<string, unknown>;
const source = JSON.parse(String(mapB.source_json ?? '{}')) as { manual?: Record<string, number> };

check('改名节点 code 不变且继承人工标题', nodesB.some((n) => n.code === 'page:plan' && n.title === '计划（人工改名）' && n.origin === 'manual'), '');
check('AI 冲突标 needs_review', nodesB.some((n) => n.code === 'page:plan' && Number(n.needs_review) === 1), '');
check('合并源节点不复活', !codeSet.has(String(fn1.code)), String(fn1.code));
check('废弃节点不复活', !codeSet.has(String(fn3.code)), String(fn3.code));
check('拆分主节点保留原 code', nodesB.some((n) => n.code === String(fn4.code) && n.title === 'G1 人工主标题'), '');
check('拆分新增节点继承', nodesB.some((n) => n.title === 'G2 拆分副标题' && String(n.code).startsWith('fn:plan:manual:')), '');
check('人工新增节点继承', codeSet.has(String(added.code)), String(added.code));
check('墓碑统计入 source_json', Number(source.manual?.tombstoned) === 2 && Number(source.manual?.conflicts) >= 3, JSON.stringify(source.manual));

const diff = diffMaps(b.mapId, a.mapId);
check('diff 不把改名节点判为新增', !diff.added.some((n) => n.code === 'page:plan'), JSON.stringify(diff.added.map((n) => n.code)));
check('diff 无改名项（人工标题已继承）', !diff.renamed.some((n) => n.code === 'page:plan'), JSON.stringify(diff.renamed.slice(0, 3)));
check('diff 将合并/废弃判为删除', diff.removed.some((n) => n.code === String(fn1.code)) && diff.removed.some((n) => n.code === String(fn3.code)), JSON.stringify(diff.removed.map((n) => n.code)));
check('手动 override 冲突写审计', (db.prepare("SELECT COUNT(*) AS c FROM test_audit_logs WHERE action='map.manual_override_conflict'").get() as { c: number }).c >= 3, '');
check('v2 节点数 = v1 - 2（墓碑剔除）', nodesB.length === nodesPublished.length - 2, `${nodesPublished.length}->${nodesB.length}`);

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
closeDb();
rmSync(DIR, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
