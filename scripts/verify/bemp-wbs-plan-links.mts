/**
 * 隔离验证：mtask_update_plan 的 reqNos 全量替换会同步镜像待办、校验同项目需求，
 * 并重算需求状态；MCP 任务截止日期与 REST 共用真实日期校验。
 * 运行：node node_modules/tsx/dist/cli.mjs scripts/verify/bemp-wbs-plan-links.mts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'mtask-plan-link-'));
process.env.MTask_DATA_DIR = dataDir;

const { getDb, closeDb } = await import('../../server/src/db/connection.ts');
const { initSchema } = await import('../../server/src/db/schema.ts');
const { PlanService } = await import('../../server/src/services/PlanService.ts');
const { TaskService } = await import('../../server/src/services/TaskService.ts');
const { normalizeDueDateInput } = await import('../../server/src/util/taskDueDate.ts');

try {
  initSchema();
  const db = getDb();
  const now = new Date().toISOString();
  const pid = 'proj-plan-link-test';
  db.prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
    .run(pid, '隔离计划关联测试', now, now);

  const mkReq = (id: string, no: string) => {
    db.prepare(`INSERT INTO prd_requirements (id, project_id, req_no, title, content, source_ref, priority, status, sort_order, created_at, updated_at, archived)
      VALUES (?, ?, ?, ?, '', '§1', 'p0', 'todo', 0, ?, ?, 0)`).run(id, pid, no, no, now, now);
  };
  mkReq('req-a', 'FR-T-01');
  mkReq('req-b', 'AC-01');
  mkReq('req-other', 'FR-X-01');
  db.prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('other-project', '其他项目', ?, ?)").run(now, now);
  db.prepare(`INSERT INTO prd_requirements (id, project_id, req_no, title, content, source_ref, priority, status, sort_order, created_at, updated_at, archived)
    VALUES ('req-cross', 'other-project', 'FR-X-02', '跨项目', '', '§1', 'p0', 'todo', 0, ?, ?, 0)`).run(now, now);

  const plan = PlanService.create({ projectId: pid, title: '隔离任务', durationDays: 2, startDate: '2026-12-14' });
  const task = TaskService.create({ projectId: pid, title: '[PRD] 隔离任务' });
  db.prepare('UPDATE plan_tasks SET linked_task_id = ? WHERE id = ?').run(task.id, plan.id);

  const linked = PlanService.update(plan.id, { reqIds: ['FR-T-01', 'AC-01'] })!;
  assert.deepEqual(JSON.parse(linked.req_ids ?? '[]').sort(), ['req-a', 'req-b']);
  const taskAfterLink = TaskService.getById(task.id)!;
  assert.deepEqual(JSON.parse(taskAfterLink.req_ids ?? '[]').sort(), ['req-a', 'req-b']);

  const replaced = PlanService.update(plan.id, { reqIds: ['FR-T-01'] })!;
  assert.deepEqual(JSON.parse(replaced.req_ids ?? '[]'), ['req-a']);
  assert.deepEqual(JSON.parse(TaskService.getById(task.id)!.req_ids ?? '[]'), ['req-a']);

  const withComplexity = PlanService.update(plan.id, { complexity: 5 })!;
  assert.equal(withComplexity.complexity, 5);

  const emptied = PlanService.update(plan.id, { reqIds: [] })!;
  assert.equal(emptied.req_ids, null);
  assert.equal(TaskService.getById(task.id)!.req_ids, null);

  assert.throws(() => PlanService.update(plan.id, { reqIds: ['FR-NOPE-99'] }), /不存在或不属于本项目/);
  assert.throws(() => PlanService.update(plan.id, { reqIds: ['FR-X-02'] }), /不存在或不属于本项目/);
  assert.equal(PlanService.get(plan.id)!.req_ids, null, '失败事务不得留下部分关联');

  assert.deepEqual(normalizeDueDateInput('2026-12-31'), { value: '2026-12-31' });
  assert.equal(normalizeDueDateInput('2026-02-30').error !== undefined, true);
  assert.equal(normalizeDueDateInput('2026/12/31').error !== undefined, true);
  assert.deepEqual(normalizeDueDateInput(null), { value: null });

  const dueTask = TaskService.update(task.id, { due_date: '2026-12-31' });
  assert.equal(dueTask.due_date, '2026-12-31');

  console.log('PASS plan reqNos 全量替换/镜像待办同步/清空/未知与跨项目拒绝/复杂度更新');
  console.log('PASS dueDate 合法日期、非法日期与清空口径');
} finally {
  closeDb();
  rmSync(dataDir, { recursive: true, force: true });
}
