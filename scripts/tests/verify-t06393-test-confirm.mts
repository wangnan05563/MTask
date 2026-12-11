// T06477 门禁脚本：草稿审查/编辑/驳回、确认建任务、幂等与跨草稿去重（PRD §4.4.7、FR-SPLIT-05/06/08、AC-09/10/11）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-confirm.mts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06477-gate-'));
process.env.MTask_DATA_DIR = DIR;
process.env.MTASK_TEST_AI_TOOL = '';

const { initSchema } = await import('../../server/src/db/schema');
const { getDb, closeDb } = await import('../../server/src/db/connection');
const { startAnalyze, getJob, publishMap } = await import('../../server/src/services/TestMapAnalyzeService');
const { createDraft, getDraft, updateDraft, confirmDraft, TestDraftError } = await import(
  '../../server/src/services/TestDraftService'
);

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
publishMap(job.mapId, 'gate');

// 同键两草稿（模拟并发确认）
const draftA = createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'function' });
const draftB = createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'function' });
const itemsA = getDraft(String(draftA.draft.id), 'ui').items as Array<Record<string, unknown>>;
check('两草稿同键条目一致', itemsA.length > 0 && itemsA.every((i, idx) => i.dedupe_key === (getDraft(String(draftB.draft.id), 'ui').items as Array<Record<string, unknown>>)[idx].dedupe_key), String(itemsA.length));

// 驳回缺原因 → 422
try {
  updateDraft(String(draftA.draft.id), 'ui', { items: [{ itemId: String(itemsA[2].id), rejected: true }] });
  check('驳回必须填原因', false, '不应成功');
} catch (e) {
  check('驳回必须填原因', e instanceof TestDraftError && e.code === 'TEST_422_REJECT_REASON', String(e));
}

// 只勾选前 2 条，改标题，驳回第 3 条
const patches = itemsA.map((it, idx) => {
  if (idx === 0) return { itemId: String(it.id), selected: true, title: '人工改后的标题', priority: 'high' };
  if (idx === 1) return { itemId: String(it.id), selected: true };
  if (idx === 2) return { itemId: String(it.id), rejected: true, rejectReason: '误报' };
  return { itemId: String(it.id), selected: false };
});
const reviewed = updateDraft(String(draftA.draft.id), 'ui', { items: patches });
check('草稿进入 reviewing', reviewed.draft.status === 'reviewing', String(reviewed.draft.status));
check('勾选计数正确', Number(reviewed.draft.selected_count) === 2 && Number(reviewed.draft.item_count) === itemsA.length, `${reviewed.draft.selected_count}/${reviewed.draft.item_count}`);
const first = (reviewed.items as Array<Record<string, unknown>>)[0];
check('编辑标题已保存', first.title === '人工改后的标题' && first.priority === 'high', `${first.title}/${first.priority}`);
const rejected = (reviewed.items as Array<Record<string, unknown>>).find((i) => i.status === 'rejected');
check('驳回条目落原因且不勾选', Boolean(rejected) && rejected.reject_reason === '误报' && Number(rejected.selected) === 0, '');

// 确认 A → 建 2 个任务
const confirmA = confirmDraft(String(draftA.draft.id), 'ui', 'gate');
check('确认创建 2 个任务', confirmA.createdCount === 2 && confirmA.skippedCount === 0, JSON.stringify(confirmA.created));
const taskIds = confirmA.created.map((c) => c.taskId);
check('任务编号返回', confirmA.created.every((c) => /^T\d+$/.test(c.taskNo)), confirmA.created.map((c) => c.taskNo).join(','));
const task = db.prepare('SELECT id, task_no, project_id, title, priority, status FROM tasks WHERE id = ?').get(taskIds[0]) as Record<string, unknown>;
check('任务落到目标项目且带改后标题', task.project_id === 'p1' && String(task.title).includes('人工改后的标题') && task.priority === 'high' && task.status === 'todo', JSON.stringify(task));
check('任务标签含测试+UI自动化', (db.prepare("SELECT COUNT(*) AS c FROM task_tags WHERE task_id=? AND tag='测试'").get(taskIds[0]) as { c: number }).c === 1
  && (db.prepare("SELECT COUNT(*) AS c FROM task_tags WHERE task_id=? AND tag='UI自动化'").get(taskIds[0]) as { c: number }).c === 1, '');
const meta = db.prepare('SELECT * FROM test_task_meta WHERE task_id = ?').get(taskIds[0]) as Record<string, unknown>;
check('test_task_meta 关联正确', meta.test_type === 'ui' && meta.node_id === first.node_id && meta.map_id === job.mapId && meta.granularity === 'function' && meta.dedupe_key === first.dedupe_key, JSON.stringify({ node: meta.node_id, map: meta.map_id, gran: meta.granularity }));
check('dedupe 占用 2 行', (db.prepare("SELECT COUNT(*) AS c FROM test_task_dedupe WHERE test_type='ui'").get() as { c: number }).c === 2, '');
check('条目状态 task_created', (db.prepare("SELECT COUNT(*) AS c FROM test_draft_items WHERE draft_id=? AND status='task_created'").get(String(draftA.draft.id)) as { c: number }).c === 2, '');

// 同草稿重复确认 → 首次结果
const again = confirmDraft(String(draftA.draft.id), 'ui', 'gate');
check('重复确认幂等返回首次结果', again.alreadyConfirmed && again.createdCount === 2 && again.created[0].taskId === confirmA.created[0].taskId, JSON.stringify(again.created));
check('重复确认不新增任务', (db.prepare("SELECT COUNT(*) AS c FROM tasks WHERE project_id='p1'").get() as { c: number }).c === 2, '');

// 跨草稿同键确认 → 全部 skipped
const confirmB = confirmDraft(String(draftB.draft.id), 'ui', 'gate');
check('并发草稿确认同键只落 skipped', confirmB.createdCount === itemsA.length - 2 && confirmB.skippedCount === 2, `${confirmB.createdCount}/${confirmB.skippedCount}`);
check('skipped 原因含已存在任务号', String(confirmB.skipped[0]?.reason).includes(confirmA.created[0].taskNo) || String(confirmB.skipped[0]?.reason).includes('已存在'), String(confirmB.skipped[0]?.reason));
check('第二草稿同键条目标 skipped', (db.prepare("SELECT COUNT(*) AS c FROM test_draft_items WHERE draft_id=? AND status='skipped'").get(String(draftB.draft.id)) as { c: number }).c === 2, '');

// 跨类型校验
try {
  confirmDraft(String(draftA.draft.id), 'performance');
  check('跨类型确认 404', false, '不应成功');
} catch (e) {
  check('跨类型确认 404', (e as { code?: string }).code === 'TEST_404_TEST_TYPE_MISMATCH', String(e));
}

// 放弃草稿不可确认
const draftC = createDraft({ mapId: job.mapId, testType: 'ui', granularity: 'page' });
updateDraft(String(draftC.draft.id), 'ui', { status: 'discarded' });
try {
  confirmDraft(String(draftC.draft.id), 'ui');
  check('已放弃草稿禁止确认', false, '不应成功');
} catch (e) {
  check('已放弃草稿禁止确认', (e as { code?: string }).code === 'TEST_409_DRAFT_DISCARDED', String(e));
}

// 确认后草稿不可再编辑
try {
  updateDraft(String(draftA.draft.id), 'ui', { items: [{ itemId: String(itemsA[0].id), title: '再改' }] });
  check('confirmed 草稿不可编辑', false, '不应成功');
} catch (e) {
  check('confirmed 草稿不可编辑', (e as { code?: string }).code === 'TEST_409_DRAFT_IMMUTABLE', String(e));
}

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
closeDb();
rmSync(DIR, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
