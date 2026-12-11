// T06478 门禁脚本：任务模板变量渲染 + 任务标签写入/筛选（PRD §4.4.5/4.4.6、FR-SPLIT-09、AC-10/AC-12）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-template-tags.mts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06478-gate-'));
process.env.MTask_DATA_DIR = DIR;
process.env.MTASK_TEST_AI_TOOL = '';

const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { startAnalyze, getJob, publishMap } = await import('../../server/src/services/TestMapAnalyzeService');
const { createDraft, updateDraft, confirmDraft } = await import('../../server/src/services/TestDraftService');
const { listTaskTemplates, renderTaskTemplate, getTaskTemplate, templateKeyFor } = await import('../../server/src/services/TestTaskTemplateService');
const { TaskService } = await import('../../server/src/services/TaskService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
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
publishMap(job.mapId, 'gate');

// ---- 模板目录：三级 + 性能场景，变量声明齐全 ----
const templates = listTaskTemplates();
check('模板目录 4 套', templates.length === 4, templates.map((t) => t.key).join(','));
check('UI 三级粒度各一套', ['ui:menu', 'ui:page', 'ui:function'].every((k) => templates.some((t) => t.key === k), ''));
check('性能场景模板存在', templates.some((t) => t.key === 'performance:scenario'), '');
check('模板声明变量', templates.every((t) => t.variables.length >= 8), templates.map((t) => `${t.key}:${t.variables.length}`).join(' '));
check('粒度到模板键映射', templateKeyFor('menu') === 'ui:menu' && templateKeyFor('page') === 'ui:page' && templateKeyFor('function') === 'ui:function' && templateKeyFor('scenario', 'performance') === 'performance:scenario', '');
check('未知模板键报错', (() => { try { getTaskTemplate('nope' as never); return false; } catch { return true; } })(), '');

// ---- 变量渲染：全量变量替换后无残留占位 ----
const menuVars = { 菜单路径: '任务 / 任务列表', 页面清单: '  - 任务列表（/tasks）', 验收阈值: 95, 产品: 'MTask', 项目: 'MTask', 地图版本: 'v20261127-1', 测试类型: 'UI', 证据要求: '截图' };
const menuMd = renderTaskTemplate('ui:menu', menuVars);
check('菜单模板无残留变量', !menuMd.includes('{菜单路径}') && !menuMd.includes('{页面清单}') && !menuMd.includes('{验收阈值}'), menuMd.slice(0, 60));
check('菜单模板含目标任务路径', menuMd.includes('任务 / 任务列表'), '');
check('菜单模板含页面清单', menuMd.includes('任务列表（/tasks）'), '');
check('菜单模板阈值替换', menuMd.includes('≥ 95'), '');

const pageMd = renderTaskTemplate('ui:page', { 菜单路径: '任务', 页面: '任务列表', baseUrl: 'http://127.0.0.1:39877', 数据准备说明: '3 条待办', 主流程步骤: '1. 新建任务', 验收阈值: 95 });
check('页面模板替换页面与 baseUrl', pageMd.includes('任务 → 任务列表') && pageMd.includes('http://127.0.0.1:39877'), '');

const fnMd = renderTaskTemplate('ui:function', { 功能点: '新建任务', 页面: '任务列表', 前置条件: '已登录', '步骤 1': '点击新建', '预期 1': '弹窗出现', '步骤 2': '填写标题', '预期 2': '保存成功', 反向操作: '空标题提交', 边界值: '最大长度', 验收阈值: 95 });
check('功能模板含正向/反向/边界', fnMd.includes('正向用例') && fnMd.includes('反向用例') && fnMd.includes('边界用例'), '');
check('功能模板变量替换', fnMd.includes('新建任务') && fnMd.includes('最大长度'), '');

const perfMd = renderTaskTemplate('performance:scenario', { '服务 / API / 事务': '创建订单', 环境: 'test', 负载模型: 'constant', concurrency: 10, durationSec: 60, rampUpSec: 5, thinkTimeMs: 100, dataset: 'orders', fingerprint: 'abc12345' });
check('性能模板替换场景配置', perfMd.includes('创建订单') && perfMd.includes('并发：10') && perfMd.includes('时长：60s'), '');
check('未提供变量保留占位', renderTaskTemplate('ui:menu', { 菜单路径: 'X' }).includes('{页面清单}'), '');

// ---- 草稿生成落模板键与变量快照 ----
const draft = createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'function', name: 'T06478 模板' });
const first = draft.items[0];
const itemRow = db.prepare('SELECT template_key, template_vars_json, description_md FROM test_draft_items WHERE id=?').get(first.id) as { template_key: string; template_vars_json: string; description_md: string };
check('草稿条目落 template_key', itemRow.template_key === 'ui:function', itemRow.template_key);
const nodeTitle = String((db.prepare('SELECT title FROM test_map_nodes WHERE id=?').get(first.node_id) as { title: string }).title);
check('草稿条目落变量快照', JSON.parse(itemRow.template_vars_json).功能点 === nodeTitle, itemRow.template_vars_json.slice(0, 60));
check('描述由模板渲染且无关键残留', itemRow.description_md.includes('## 测试目标') && !itemRow.description_md.includes('{功能点}'), '');

// 只留 1 条勾选，确认生成 1 个任务
const keep = first.id;
updateDraft(String(draft.draft.id), 'ui', { items: draft.items.map((i) => ({ itemId: i.id, selected: i.id === keep })) });
const confirmed = confirmDraft(String(draft.draft.id), 'ui', 'gate');
check('确认生成 1 个任务', confirmed.createdCount === 1 && confirmed.skippedCount === 0, JSON.stringify(confirmed.created));
const createdTask = confirmed.created[0];
const tags = (db.prepare('SELECT tag FROM task_tags WHERE task_id=? ORDER BY tag').all(createdTask.taskId) as Array<{ tag: string }>).map((r) => r.tag);
check('任务标签含测试+UI自动化', tags.includes('测试') && tags.includes('UI自动化'), tags.join(','));
const meta = db.prepare('SELECT granularity,test_type,node_id FROM test_task_meta WHERE task_id=?').get(createdTask.taskId) as { granularity: string; test_type: string; node_id: string };
check('test_task_meta 关联 correct', meta.granularity === 'function' && meta.test_type === 'ui' && meta.node_id === first.node_id, JSON.stringify(meta));

// 非测试任务：不应被标签筛选命中
db.prepare(`INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`)
  .run('non-test-task', 'T99001', 'p1', '普通业务任务', 'normal', t0, t0);
db.prepare('INSERT INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run('non-test-task', '业务', t0);

const byAll = TaskService.list({ projectId: 'p1', tag: undefined, limit: 50 }) as Array<{ id: string }>;
const byTest = TaskService.list({ projectId: 'p1', tag: '测试', limit: 50 }) as Array<{ id: string }>;
const byBiz = TaskService.list({ projectId: 'p1', tag: '业务', limit: 50 }) as Array<{ id: string }>;
check('不筛标签返回全部', byAll.length === 2, String(byAll.length));
check('测试标签命中生成任务', byTest.length === 1 && byTest[0].id === createdTask.taskId, byTest.map((x) => x.id).join(','));
check('测试标签排除非测试任务', !byTest.some((x) => x.id === 'non-test-task'), '');
check('业务标签只命中普通任务', byBiz.length === 1 && byBiz[0].id === 'non-test-task', '');
check('标签计数 SQL 与筛选一致', Number((db.prepare("SELECT COUNT(*) AS c FROM task_tags WHERE tag='测试'").get() as { c: number }).c) === 1, '');

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
