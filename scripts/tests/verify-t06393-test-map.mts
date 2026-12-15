// T06470 门脚本：测试地图静态解析与指纹（PRD FR-MAP-01 / AC-02 / AC-03）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-map.mts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06470-gate-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { getDb, closeDb } = await import('../../server/src/db/connection');
const {
  parseNavGroups,
  parseTabs,
  extractFunctions,
  parseWorkspaceMap,
  startAnalyze,
  getJob,
  getMap,
  getMapNodes,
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
const projectId = 'p-t06470';
const repo = resolve(process.cwd());
db.prepare(
  `INSERT INTO projects (id, name, description, sort_weight, wip_limit, created_at, updated_at,
    product_key, workspace_path, memory_auto_extract, archived)
   VALUES (?,?,?,?,?,?,?,?,?,?,0)`,
).run(projectId, 'MTask十一期-门禁', '', 0, 10, now, now, 'mtask', repo, 1);

// ---- 解析器单测：导航/页签/功能点 ----
const navSample = `
export const NAV_GROUPS = [
  {
    key: 'project',
    label: '项目',
    icon: CalendarRange,
    defaultTab: 'plan',
    tabs: [
      { key: 'plan', label: '计划' },
      { key: 'req', label: '需求' },
    ],
  },
  {
    key: 'settings',
    label: '设置',
    icon: Settings,
    defaultTab: 'settings',
    tabs: [{ key: 'settings', label: '设置' }],
  },
];`;
const groups = parseNavGroups(navSample);
check('导航组解析数量', groups.length === 2, JSON.stringify(groups));
check('导航组二级页签', groups[0]?.tabs.length === 2, String(groups[0]?.tabs.length));
check('单页签组兜底', groups[1]?.tabs[0]?.key === 'settings', JSON.stringify(groups[1]));

const tabs = parseTabs(`
export const TABS = [
  { key: 'dashboard', label: '首页', icon: Home },
  { key: 'plan', label: '项目管理', icon: CalendarRange },
];`);
check('TABS 解析', tabs.length === 2 && tabs[1].key === 'plan', JSON.stringify(tabs));

const fnSource = `
<button aria-label="刷新列表" onClick={refresh}><RefreshCw /> 刷新</button>
<button onClick={handleSave}>保存草稿</button>
<input placeholder="搜索任务" />
<select aria-label="优先级筛选"><option>高</option></select>`;
const fns = extractFunctions('web/src/pages/X.tsx', fnSource);
check('功能点提取', fns.length >= 3, String(fns.length));
check('功能点带语义 key', fns.every((f) => Boolean(f.semanticKey)), JSON.stringify(fns.map((f) => f.semanticKey)));

// ---- 地图生成：真实工作空间静态解析 ----
// T08714 起 parseWorkspaceMap 必须显式给拆分范围（本门禁验证的是工作空间全量解析这条通道）
const parsed = await parseWorkspaceMap(projectId, { mode: 'workspace' });
check('发现节点', parsed.nodes.length > 20, `nodes=${parsed.nodes.length}`);
check('页面节点', parsed.stats.pages >= 5, `pages=${parsed.stats.pages}`);
check('功能点节点', parsed.stats.functions >= 20, `functions=${parsed.stats.functions}`);
check('工作空间指纹', /^[0-9a-f]{40}$/.test(parsed.workspaceFingerprint), parsed.workspaceFingerprint);
check('基线 commit 非空', Object.keys(parsed.baseCommit).length > 0, JSON.stringify(parsed.baseCommit));

const codes = parsed.nodes.map((n) => n.code);
check('节点 code 唯一', new Set(codes).size === codes.length, `${new Set(codes).size}/${codes.length}`);

const pages = parsed.nodes.filter((n) => n.level === 'page');
const pageWithEvidence = pages.filter((n) => n.route || n.sourceRefs.length > 0);
check('100% page 有 route 或 source_refs', pageWithEvidence.length === pages.length, `${pageWithEvidence.length}/${pages.length}`);

const functions = parsed.nodes.filter((n) => n.level === 'function');
check('100% function 有 source_refs', functions.every((n) => n.sourceRefs.length > 0), `${functions.filter((n) => n.sourceRefs.length > 0).length}/${functions.length}`);
check('function 父节点是 page', functions.every((n) => n.parentCode?.startsWith('page:')), functions.slice(0, 3).map((f) => `${f.code}<-${f.parentCode}`).join(','));

const menus = parsed.nodes.filter((n) => n.level === 'menu');
check('一级菜单存在', menus.some((n) => n.code === 'menu:project'), menus.map((m) => m.code).join(','));
check('页面指纹 sha1', pages.every((n) => /^[0-9a-f]{40}$/.test(n.fingerprint)), '');
const stable = await parseWorkspaceMap(projectId, { mode: 'workspace' });
check('同源码两次解析指纹一致', stable.nodes.every((n) => parsed.nodes.some((p) => p.code === n.code && p.fingerprint === n.fingerprint)), '');

// ---- 落库：draft 版本 + 节点树 ----
const job = startAnalyze({ projectId, testType: 'ui', createdBy: 'gate', scope: { mode: 'workspace' } });
let view = getJob(job.jobId);
for (let i = 0; i < 200 && view && view.status === 'running'; i += 1) {
  await new Promise((r) => setTimeout(r, 100));
  view = getJob(job.jobId);
}
check('分析 job 完成', view?.status === 'done', JSON.stringify(view));
const map = getMap(job.mapId);
check('地图状态 draft', map?.status === 'draft', String(map?.status));
check('地图节点计数', Number(map?.node_count) > 0, String(map?.node_count));
const rows = getMapNodes(job.mapId);
check('落库节点数一致', rows.length === Number(map?.node_count), `${rows.length}/${map?.node_count}`);
const root = rows.find((r) => r.code === 'menu:project');
check('树父节点落库', Boolean(root) && rows.some((r) => r.parent_id === root?.id), '');

// 第二版本：重分析继承 code（改名不改 code 的基础）
const job2 = startAnalyze({ projectId, testType: 'ui', createdBy: 'gate', baseMapId: job.mapId, scope: { mode: 'workspace' } });
let view2 = getJob(job2.jobId);
for (let i = 0; i < 200 && view2 && view2.status === 'running'; i += 1) {
  await new Promise((r) => setTimeout(r, 100));
  view2 = getJob(job2.jobId);
}
const rows2 = getMapNodes(job2.mapId);
check('重分析继承 node_code 比例', rows2.filter((r) => rows.some((p) => p.code === r.code)).length >= rows2.length * 0.9, `${rows2.filter((r) => rows.some((p) => p.code === r.code)).length}/${rows2.length}`);

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
closeDb();
rmSync(DIR, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
