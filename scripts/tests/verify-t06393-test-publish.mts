// T06472 门脚本：双地图（菜单树 + 能力图）与版本发布事务（PRD FR-MAP-03/04、AC-04、AC-30）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-publish.mts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06472-gate-'));
process.env.MTask_DATA_DIR = DIR;
process.env.MTASK_TEST_AI_TOOL = '';

const { initSchema } = await import('../../server/src/db/schema');
const { getDb, closeDb } = await import('../../server/src/db/connection');
const {
  parseWorkspaceMap,
  startAnalyze,
  getJob,
  getMap,
  getMapNodes,
  publishMap,
  diffMaps,
  TestMapError,
} = await import('../../server/src/services/TestMapAnalyzeService');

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
  for (let i = 0; i < 300 && v?.status === 'running'; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    v = getJob(jobId);
  }
  return v;
};

// ---- 双地图：菜单树 + 能力图 ----
const parsed = await parseWorkspaceMap('p1');
check('能力节点存在', parsed.stats.capabilities >= 1, `capabilities=${parsed.stats.capabilities}`);
check('covers 边存在', parsed.edges.length >= parsed.stats.capabilities, `edges=${parsed.edges.length}`);
check('能力节点不挂树', parsed.nodes.filter((n) => n.level === 'capability').every((n) => n.parentCode === null), '');
check('能力证据>=2', parsed.edges.length >= 4, String(parsed.edges.length));

const a = startAnalyze({ projectId: 'p1', testType: 'ui', createdBy: 'gate' });
await wait(a.jobId);
const mapA = getMap(a.mapId) as Record<string, unknown>;
const edgesA = db.prepare('SELECT * FROM test_map_edges WHERE map_id = ?').all(a.mapId);
check('能力边落库', edgesA.length > 0, String(edgesA.length));
check('能力计数落库', Number(mapA.capability_count) >= 1, String(mapA.capability_count));

// ---- 发布事务 ----
const published = publishMap(a.mapId, 'gate') as Record<string, unknown>;
check('发布后状态 published', published.status === 'published', String(published.status));
check('发布后 active', Number(published.is_active) === 1, String(published.is_active));
check('published_at 写入', Boolean(published.published_at), String(published.published_at));

const b = startAnalyze({ projectId: 'p1', testType: 'ui', createdBy: 'gate', baseMapId: a.mapId });
await wait(b.jobId);
publishMap(b.mapId, 'gate');
const mapAAfter = getMap(a.mapId) as Record<string, unknown>;
const mapB = getMap(b.mapId) as Record<string, unknown>;
check('新版本发布后旧版归档', mapAAfter.status === 'archived' && Number(mapAAfter.is_active) === 0, `${mapAAfter.status}/${mapAAfter.is_active}`);
check('仅一个 active', Number(mapB.is_active) === 1 && mapB.status === 'published', `${mapB.status}/${mapB.is_active}`);
const activeCount = (db.prepare("SELECT COUNT(*) AS c FROM test_maps WHERE scope_key='project:p1' AND test_type='ui' AND is_active=1").get() as { c: number }).c;
check('部分唯一索引生效', activeCount === 1, String(activeCount));

try {
  publishMap(a.mapId, 'gate');
  check('归档版本禁止再发布', false, '不应成功');
} catch (e) {
  check('归档版本禁止再发布', e instanceof TestMapError && e.code === 'TEST_422_STATE', String(e));
}

// ---- 差异 ----
const diff = diffMaps(b.mapId, a.mapId);
check('无凭空新增', diff.added.length === 0, String(diff.added.length));
check('无凭空删除', diff.removed.length === 0, String(diff.removed.length));
check('同内容无改名', diff.renamed.length === 0, String(diff.renamed.length));

// 人工改标题 → diff 识别改名
const node = getMapNodes(b.mapId).find((n) => n.level === 'page') as Record<string, unknown>;
db.prepare('UPDATE test_map_nodes SET title = ? WHERE id = ?').run('改名后的页面', node.id);
const diff2 = diffMaps(b.mapId, a.mapId);
check('改名被识别', diff2.renamed.some((r) => r.code === node.code), JSON.stringify(diff2.renamed.slice(0, 2)));

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
closeDb();
rmSync(DIR, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
