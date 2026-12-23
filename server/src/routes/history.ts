import express from 'express';
import { getDb } from '../db/connection';
import { notifyChange } from '../services/ChangeBus';
import { cacheClear } from '../util/ttl-cache';
import { ACTIVE_PROJECT_WHERE, findProjectNameOwners } from '../util/projectRouting'; // T02938：现行项目判据单源；T02943：快照恢复前的同名现行项目检查
import { archiveProject, restoreProject, snapshotProject, statsForProject } from '../services/TestArchiveService'; // T06475：测试资产随项目生命周期联动；T06481：历史卡片测试统计
import { archivePerfAssets, restoreArchivedPerfAssets, restorePerfAssets, snapshotPerfAssets } from '../services/PerfArchiveService'; // T06655：性能资产随项目生命周期联动
import { TaskService } from '../services/TaskService'; // T09268：任务结转复用既有跨项目迁移链路

function now(): string {
  return new Date().toISOString();
}

/**
 * 历史资产（T00589 二轮：**项目级快照**）——组织过程资产沉淀，与「归档」（软删除）语义独立。
 *
 * 状态流转（以**项目**为粒度）：
 *   活跃项目 --沉淀--> 历史快照（projects.history_at 非空）——该项目不再出现在任务/计划菜单的项目列表
 *   历史快照 --恢复--> 活跃项目（清 history_at）
 *   历史快照 --归档删除--> archived（项目 archived=1；其任务/计划全部转归档区，软删除可恢复）
 *
 * 命名约束：新建项目名不得与历史快照中的项目名重复（POST /projects 已校验）。
 */
export const historyApi = express.Router();

/** 已沉淀判据：写成可走部分索引 idx_projects_history_at 的形态（COALESCE 形态索引失效），语义等价 */
const SNAPSHOT_WHERE = "history_at IS NOT NULL AND history_at <> ''";

/** 统计：可沉淀项目数 / 历史快照数 / 快照内任务与计划总量 */
historyApi.get('/summary', (_req, res) => {
  const db = getDb();
  // T02938：「现行项目」判据取单源常量（与 GET /api/projects、MCP 按名解析同一串）
  const active = (db.prepare(`SELECT COUNT(*) AS c FROM projects WHERE ${ACTIVE_PROJECT_WHERE}`).get() as { c: number }).c;
  const snaps = (db.prepare(`SELECT COUNT(*) AS c FROM projects WHERE ${SNAPSHOT_WHERE}`).get() as { c: number }).c;
  const snapTasks = (db.prepare(`SELECT COUNT(*) AS c FROM tasks WHERE project_id IN (SELECT id FROM projects WHERE ${SNAPSHOT_WHERE})`).get() as { c: number }).c;
  const snapPlans = (db.prepare(`SELECT COUNT(*) AS c FROM plan_tasks WHERE project_id IN (SELECT id FROM projects WHERE ${SNAPSHOT_WHERE})`).get() as { c: number }).c;
  const span = db.prepare(`SELECT MIN(history_at) AS first, MAX(history_at) AS last FROM projects WHERE ${SNAPSHOT_WHERE}`).get() as { first: string | null; last: string | null };
  res.json({
    activeProjects: active,
    snapshotProjects: snaps,
    snapshotTasks: snapTasks,
    snapshotPlans: snapPlans,
    firstHistoryAt: span?.first ?? null,
    lastHistoryAt: span?.last ?? null,
  });
});

/** 历史快照列表：每个快照项目 + 其全部任务与计划（供项目级查看视图）+ 汇总统计
 *
 *  T00788：原实现为 N+1——对每个快照项目各执行 2 次全列查询（tasks + plans）。
 *  改为一次取全部快照项目 → 各一条 IN 查询取回相关任务/计划 → 内存按 project_id 分组。
 *  查询数由 1+2N 降为 3（与快照数无关），快照量增长后不再线性劣化。
 *  注：任务/计划的 description 与 handle_result 为前端 tooltip 实际消费字段（HistoryPage
 *  第 237/250 行），不可省略；本优化针对查询次数而非列裁剪。 */
historyApi.get('/list', (_req, res) => {
  const db = getDb();
  const projects = db.prepare(`SELECT id, name, description, history_at, product_key FROM projects WHERE ${SNAPSHOT_WHERE} ORDER BY history_at DESC`).all() as Array<{ id: string; name: string; description: string; history_at: string; product_key: string | null }>;
  if (projects.length === 0) return res.json({ snapshots: [] });

  // 占位符按项目数动态生成；IN 查询一次取回全部快照的任务/计划
  const ids = projects.map((p) => p.id);
  const ph = ids.map(() => '?').join(',');
  const allTasks = db
    .prepare(`SELECT id, project_id, task_no, title, description, status, verified, priority, category_id, handle_result, created_at FROM tasks WHERE project_id IN (${ph}) ORDER BY task_no`)
    .all(...ids) as Array<Record<string, unknown> & { project_id: string }>;
  const allPlans = db
    .prepare(`SELECT id, project_id, title, description, kind, status, progress, start_date, end_date, duration_days FROM plan_tasks WHERE project_id IN (${ph}) ORDER BY sort_order`)
    .all(...ids) as Array<Record<string, unknown> & { project_id: string }>;
  const perfStats = db
    .prepare(`SELECT project_id, COUNT(*) AS runs, MAX(created_at) AS latest_at FROM perf_runs
      WHERE project_id IN (${ph}) AND deleted_at IS NULL GROUP BY project_id`)
    .all(...ids) as Array<{ project_id: string; runs: number; latest_at: string | null }>;

  // 内存分组：每组保持查询的 ORDER BY 顺序（任务按 task_no，计划按 sort_order）
  const tasksByProject = new Map<string, Array<Record<string, unknown>>>();
  for (const t of allTasks) {
    const { project_id, ...rest } = t;
    const bucket = tasksByProject.get(project_id);
    if (bucket) bucket.push(rest);
    else tasksByProject.set(project_id, [rest]);
  }
  const plansByProject = new Map<string, Array<Record<string, unknown>>>();
  for (const p of allPlans) {
    const { project_id, ...rest } = p;
    const bucket = plansByProject.get(project_id);
    if (bucket) bucket.push(rest);
    else plansByProject.set(project_id, [rest]);
  }
  const perfByProject = new Map(perfStats.map((r) => [r.project_id, { runs: Number(r.runs) || 0, latestAt: r.latest_at }]));

  const snapshots = projects.map((p) => {
    const tasks = tasksByProject.get(p.id) ?? [];
    const plans = plansByProject.get(p.id) ?? [];
    return {
      ...p,
      stats: {
        tasks: tasks.length,
        doneTasks: tasks.filter((t) => t.status === 'done').length,
        plans: plans.length,
        donePlans: plans.filter((x) => x.status === 'done').length,
        perfRuns: perfByProject.get(p.id)?.runs ?? 0,
      },
      // T06655：性能 run 结论/报告随项目快照保留；历史页只展示统计，不再是活跃压测入口。
      perf: perfByProject.get(p.id) ?? { runs: 0, latestAt: null },
      // T06481（AC-38）：历史卡片展示测试统计——数据仍在库，只是测试菜单隐藏
      testStats: statsForProject(p.id).overall,
      tasks,
      plans,
    };
  });
  res.json({ snapshots });
});

/** 沉淀：把**整个项目**转为历史快照（项目从任务/计划菜单的项目列表消失，内容随快照保留） */
historyApi.post('/transfer', (req, res) => {
  const { projectId } = (req.body ?? {}) as { projectId?: unknown };
  if (typeof projectId !== 'string' || !projectId) return res.status(400).json({ error: 'projectId 必填' });
  const db = getDb();
  const proj = db.prepare('SELECT id, name, history_at, archived FROM projects WHERE id = ?').get(projectId) as { id: string; name: string; history_at: string | null; archived: number } | undefined;
  if (!proj) return res.status(400).json({ error: '项目不存在' });
  if (proj.archived) return res.status(400).json({ error: '该项目已归档，无法沉淀' });
  if (proj.history_at) return res.status(400).json({ error: '该项目已在历史资产中' });
  const t = now();
  const tasks = (db.prepare('SELECT COUNT(*) AS c FROM tasks WHERE project_id = ?').get(projectId) as { c: number }).c;
  const plans = (db.prepare('SELECT COUNT(*) AS c FROM plan_tasks WHERE project_id = ?').get(projectId) as { c: number }).c;
  db.transaction(() => {
    db.prepare('UPDATE projects SET history_at = ?, updated_at = ? WHERE id = ?').run(t, t, projectId);
    snapshotProject(projectId); // T06475：批次 snapshotted + 阻塞在途 run + 产品地图 stale（同一事务）
    snapshotPerfAssets(projectId, t); // T06655：perf_runs 随项目快照打 history_at，报告/结论保留只读
  })();
  cacheClear('projects'); // 项目列表 5s TTL 缓存即时失效——沉淀后立即从任务/计划菜单的项目列表消失
  notifyChange('projects');
  notifyChange('tasks');
  res.json({ ok: true, projects: 1, tasks, plans, projectName: proj.name });
});

/** T09268：任务结转——把源项目的未完成（遗留/待办）任务直接迁移到其他现行项目。
 *  复用 TaskService.moveProject 仅切换 tasks.project_id，原任务行（task_no/created_at/created_by/
 *  description/handle_result/task_images 等元数据）原样保留；已归档/历史沉淀任务、已完成任务、
 *  同项目与已沉淀/归档目标项目一律拒绝。返回源项目剩余待办数，供前端提示可沉淀为历史资产。 */
historyApi.post('/carryover', (req, res) => {
  const { taskId, projectId } = (req.body ?? {}) as { taskId?: unknown; projectId?: unknown };
  if (typeof taskId !== 'string' || !taskId) return res.status(400).json({ error: 'taskId 必填' });
  if (typeof projectId !== 'string' || !projectId) return res.status(400).json({ error: '目标项目 projectId 必填' });
  const db = getDb();
  const task = db.prepare('SELECT id, task_no, title, project_id, status, archived, history_at FROM tasks WHERE id = ?').get(taskId) as
    | { id: string; task_no: string | null; title: string; project_id: string; status: string; archived: number; history_at: string | null }
    | undefined;
  if (!task) return res.status(404).json({ error: '任务不存在' });
  if (task.archived || task.history_at) return res.status(400).json({ error: '已归档或已沉淀历史资产的任务不可结转' });
  if (task.status !== 'todo') return res.status(400).json({ error: '仅未完成（待办）的遗留任务可结转；已完成任务请随项目沉淀至历史资产' });
  const src = db.prepare('SELECT id, name, archived, history_at FROM projects WHERE id = ?').get(task.project_id) as
    | { id: string; name: string; archived: number; history_at: string | null }
    | undefined;
  if (!src) return res.status(400).json({ error: '源项目不存在' });
  if (src.archived || src.history_at) return res.status(400).json({ error: '源项目已归档或已沉淀为历史资产，无法结转' });
  if (projectId === task.project_id) return res.status(400).json({ error: '目标项目不能与当前项目相同' });
  const target = db.prepare('SELECT id, name, archived, history_at FROM projects WHERE id = ?').get(projectId) as
    | { id: string; name: string; archived: number; history_at: string | null }
    | undefined;
  if (!target) return res.status(400).json({ error: '目标项目不存在' });
  if (target.archived || target.history_at) return res.status(400).json({ error: '目标项目已归档或已沉淀为历史资产，请选择现行项目' });
  try {
    TaskService.moveProject([taskId], projectId);
  } catch (e) {
    return res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
  const remainingRow = db.prepare(
    "SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND archived = 0 AND COALESCE(history_at, '') = '' AND status = 'todo'",
  ).get(src.id) as { c: number } | undefined;
  const sourceRemaining = Number(remainingRow?.c ?? 0);
  cacheClear('projects');
  notifyChange('projects');
  notifyChange('tasks');
  res.json({
    ok: true,
    taskId,
    taskNo: task.task_no,
    fromProject: { id: src.id, name: src.name },
    toProject: { id: target.id, name: target.name },
    sourceRemaining,
    sourceCleared: sourceRemaining === 0,
  });
});

/** 恢复：整个项目快照回到活跃（任务/计划菜单的项目列表重新可见） */
historyApi.post('/restore', (req, res) => {
  const { projectId } = (req.body ?? {}) as { projectId?: unknown };
  if (typeof projectId !== 'string' || !projectId) return res.status(400).json({ error: 'projectId 必填' });
  const db = getDb();
  // T02943：恢复前必须确认没有别的**现行**同名项目——此前这里直接 `history_at = NULL`，
  // 快照期间若该行原名被改名/新建通道造出同名现行项目，恢复成功即得到「两行同名现行项目」，
  // 按名解析只能靠创建时间猜（T02938 的 U-05 告警分支是兜底，不该是常态）。
  // 同名归档/历史行不拦：那是 T02481 允许的既有形态，解析侧已按现行优先。
  const self = db.prepare('SELECT id, name FROM projects WHERE id = ?').get(projectId) as { id: string; name: string } | undefined;
  if (!self) return res.status(400).json({ error: '项目不存在' });
  const clash = findProjectNameOwners(self.name, { excludeId: projectId, activeOnly: true }, db);
  if (clash.length > 0) {
    return res.status(400).json({
      error: `项目名「${self.name}」已有 ${clash.length} 行现行项目（id=${clash.map((c) => c.id).join('、')}），`
        + '恢复该快照会造出同名多行现行项目——请先给现行项目改名，或把快照行改名后再恢复',
    });
  }
  const r = db.transaction(() => {
    const updated = db.prepare('UPDATE projects SET history_at = NULL, updated_at = ? WHERE id = ?').run(now(), projectId);
    if (updated.changes > 0) restoreProject(projectId); // T06475：批次 active + 产品地图 stale
    if (updated.changes > 0) restorePerfAssets(projectId); // T06655：清 perf_runs.history_at，恢复活跃只读态
    return updated;
  })();
  if (r.changes === 0) return res.status(400).json({ error: '项目不存在或未沉淀' });
  cacheClear('projects');
  notifyChange('projects');
  notifyChange('tasks');
  res.json({ ok: true, projects: r.changes });
});

/** 归档删除：整个快照转归档区（项目标记 archived；其任务/计划全部软删除，可经归档菜单恢复） */
historyApi.post('/to-archive', (req, res) => {
  const { projectId } = (req.body ?? {}) as { projectId?: unknown };
  if (typeof projectId !== 'string' || !projectId) return res.status(400).json({ error: 'projectId 必填' });
  const db = getDb();
  const t = now();
  let tasks = 0;
  let plans = 0;
  let prds = 0;
  let requirements = 0;
  let cases = 0;
  db.transaction(() => {
    tasks = db.prepare('UPDATE tasks SET archived = 1, archived_at = ?, updated_at = ? WHERE project_id = ? AND archived = 0').run(t, t, projectId).changes;
    plans = db.prepare('UPDATE plan_tasks SET archived = 1, archived_at = ?, updated_at = ? WHERE project_id = ? AND archived = 0').run(t, t, projectId).changes;
    // T05080：项目沉淀为快照后归档删除，须一并归档 PRD/需求矩阵/测试用例，否则这几类数据会以孤儿形式残留且不进归档菜单
    prds = db.prepare('UPDATE prd_docs SET archived = 1, archived_at = ? WHERE project_id = ? AND archived = 0').run(t, projectId).changes;
    requirements = db.prepare('UPDATE prd_requirements SET archived = 1, archived_at = ? WHERE project_id = ? AND archived = 0').run(t, projectId).changes;
    cases = db.prepare('UPDATE test_cases SET archived = 1, archived_at = ? WHERE project_id = ? AND archived = 0').run(t, projectId).changes;
    db.prepare('UPDATE projects SET archived = 1, history_at = NULL, updated_at = ? WHERE id = ?').run(t, projectId);
    archiveProject(projectId); // T06475：批次 archived + 阻塞在途 run + 产品地图 stale（同一事务）
    archivePerfAssets(projectId, t); // T06655：perf_runs 转只读归档，报告/结论随项目保留
  })();
  cacheClear('projects');
  notifyChange('projects');
  notifyChange('tasks');
  if (plans > 0) notifyChange('plans');
  res.json({ ok: true, tasks, plans, prds, requirements, cases });
});

/** T06475：归档 → 活跃（归档 sheet「恢复项目及全部资产」），测试资产随项目一并恢复；被阻塞 run 保持终态。 */
historyApi.post('/restore-archived', (req, res) => {
  const { projectId } = (req.body ?? {}) as { projectId?: unknown };
  if (typeof projectId !== 'string' || !projectId) return res.status(400).json({ error: 'projectId 必填' });
  const db = getDb();
  const self = db.prepare('SELECT id, name, archived FROM projects WHERE id = ?').get(projectId) as
    | { id: string; name: string; archived: number }
    | undefined;
  if (!self) return res.status(400).json({ error: '项目不存在' });
  if (!self.archived) return res.status(409).json({ code: 'TEST_409_PROJECT_NOT_ARCHIVED', error: '项目未归档，无需恢复' });
  const clash = findProjectNameOwners(self.name, { excludeId: projectId, activeOnly: true }, db);
  if (clash.length > 0) {
    return res.status(409).json({
      code: 'TEST_409_PROJECT_NAME_CONFLICT',
      error: `项目名「${self.name}」已有 ${clash.length} 行现行项目，恢复会造出同名多行——请先改名`,
    });
  }
  const t = now();
  let tasks = 0;
  let plans = 0;
  let prds = 0;
  let requirements = 0;
  let cases = 0;
  db.transaction(() => {
    tasks = db.prepare('UPDATE tasks SET archived = 0, archived_at = NULL, updated_at = ? WHERE project_id = ? AND archived = 1').run(t, projectId).changes;
    plans = db.prepare('UPDATE plan_tasks SET archived = 0, archived_at = NULL, updated_at = ? WHERE project_id = ? AND archived = 1').run(t, projectId).changes;
    prds = db.prepare('UPDATE prd_docs SET archived = 0, archived_at = NULL WHERE project_id = ? AND archived = 1').run(projectId).changes;
    requirements = db.prepare('UPDATE prd_requirements SET archived = 0, archived_at = NULL WHERE project_id = ? AND archived = 1').run(projectId).changes;
    cases = db.prepare('UPDATE test_cases SET archived = 0, archived_at = NULL WHERE project_id = ? AND archived = 1').run(projectId).changes;
    db.prepare('UPDATE projects SET archived = 0, history_at = NULL, updated_at = ? WHERE id = ?').run(t, projectId);
    restoreProject(projectId);
    restoreArchivedPerfAssets(projectId); // T06655：归档项目恢复为活跃，perf_runs 解除只读
  })();
  cacheClear('projects');
  notifyChange('projects');
  notifyChange('tasks');
  if (plans > 0) notifyChange('plans');
  res.json({ ok: true, projects: 1, tasks, plans, prds, requirements, cases });
});
