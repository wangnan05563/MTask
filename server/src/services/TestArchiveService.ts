/**
 * T06475（十一期 M1.5 续1）：测试资产生命周期——沉淀 / 恢复 / 归档 / 彻底删除（PRD §4.12、FR-ARCH-03）。
 *
 * 单源原则：测试资产可见性由项目状态派生，不给 test_maps/test_runs 加 archived 标志；
 * test_archive_batches 只记录批次统计与状态。项目沉淀/归档不物理删除测试数据；只有 purge 清测试表，
 * 且不触碰 tasks / plan_tasks / prd_docs / prd_requirements / test_cases。
 */
import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';
import { writeTestAudit } from './TestMapService';
import { emitLifecycleEvents } from './TestLinkageService'; // T06485（M2.5）：生命周期事件按 ui/performance 分类型广播
import { purgePerfProjectAssets } from './PerfArchiveService'; // T06655：项目 purge 时性能三表/报告/标签联动

export type BatchState = 'active' | 'snapshotted' | 'archived' | 'purged';

export class TestArchiveError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestArchiveError';
  }
}

export interface TestAssetStats {
  maps: number;
  nodes: number;
  scenarios: number;
  drafts: number;
  testTasks: number;
  runs: number;
  reports: number;
  lastRunAt: string | null;
}

interface BatchRow {
  id: string;
  project_id: string;
  product_key: string;
  state: BatchState;
  snapshot_at: string | null;
  archived_at: string | null;
  restored_at: string | null;
  purged_at: string | null;
  stats_json: string;
  created_at: string;
  updated_at: string;
}

const now = () => new Date().toISOString();

function count(sql: string, ...args: unknown[]): number {
  return Number((getDb().prepare(sql).get(...args) as { c: number } | undefined)?.c ?? 0);
}

/** 项目测试资产统计（按 testType 拆分，供 sheet 列与 purge 预览）。 */
export function statsForProject(projectId: string): { overall: TestAssetStats; byType: Record<TestType, TestAssetStats> } {
  const build = (testType?: TestType): TestAssetStats => {
    const t = testType ? ' AND test_type = ?' : '';
    const a = testType ? [testType] : [];
    return {
      maps: count(`SELECT COUNT(*) AS c FROM test_maps WHERE project_id = ?${t}`, projectId, ...a),
      nodes: count(
        `SELECT COUNT(*) AS c FROM test_map_nodes WHERE map_id IN (SELECT id FROM test_maps WHERE project_id = ?${t})`,
        projectId,
        ...a,
      ),
      scenarios: count(`SELECT COUNT(*) AS c FROM test_performance_scenarios WHERE project_id = ?`, projectId),
      drafts: count(
        `SELECT COUNT(*) AS c FROM test_drafts WHERE map_id IN (SELECT id FROM test_maps WHERE project_id = ?${t})`,
        projectId,
        ...a,
      ),
      testTasks: count(`SELECT COUNT(*) AS c FROM test_task_meta WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)${t}`, projectId, ...a),
      runs: count(`SELECT COUNT(*) AS c FROM test_runs WHERE project_id = ?${t}`, projectId, ...a),
      reports: count(
        `SELECT COUNT(*) AS c FROM test_run_reports WHERE run_id IN (SELECT id FROM test_runs WHERE project_id = ?${t})`,
        projectId,
        ...a,
      ),
      lastRunAt:
        ((getDb().prepare(`SELECT MAX(created_at) AS m FROM test_runs WHERE project_id = ?${t}`).get(projectId, ...a) as { m: string | null })
          ?.m ?? null),
    };
  };
  return { overall: build(), byType: { ui: build('ui'), performance: build('performance') } };
}

function upsertBatch(projectId: string, state: BatchState, patch: Partial<Record<'snapshot_at' | 'archived_at' | 'restored_at' | 'purged_at', string | null>>): BatchRow {
  const db = getDb();
  const stats = statsForProject(projectId);
  const ts = now();
  const existing = db.prepare('SELECT * FROM test_archive_batches WHERE project_id = ?').get(projectId) as BatchRow | undefined;
  if (!existing) {
    db.prepare(
      `INSERT INTO test_archive_batches (id,project_id,product_key,state,snapshot_at,archived_at,restored_at,purged_at,stats_json,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      randomUUID(),
      projectId,
      String((db.prepare('SELECT product_key FROM projects WHERE id = ?').get(projectId) as { product_key: string } | undefined)?.product_key ?? ''),
      state,
      patch.snapshot_at ?? null,
      patch.archived_at ?? null,
      patch.restored_at ?? null,
      patch.purged_at ?? null,
      JSON.stringify(stats),
      ts,
      ts,
    );
  } else {
    db.prepare(
      `UPDATE test_archive_batches SET state=?, snapshot_at=?, archived_at=?, restored_at=?, purged_at=?, stats_json=?, updated_at=?
       WHERE project_id=?`,
    ).run(
      state,
      patch.snapshot_at === undefined ? existing.snapshot_at : patch.snapshot_at,
      patch.archived_at === undefined ? existing.archived_at : patch.archived_at,
      patch.restored_at === undefined ? existing.restored_at : patch.restored_at,
      patch.purged_at === undefined ? existing.purged_at : patch.purged_at,
      JSON.stringify(stats),
      ts,
      projectId,
    );
  }
  return db.prepare('SELECT * FROM test_archive_batches WHERE project_id = ?').get(projectId) as BatchRow;
}

/** 阻塞项目在途 run：queued/running/optimizing → blocked，清租约。 */
function blockActiveRuns(projectId: string, errorCode: string): number {
  const db = getDb();
  return Number(
    db
      .prepare(
        `UPDATE test_runs SET status='blocked', error_code=?, ended_at=?, lease_expire_at=NULL, updated_at=?
         WHERE project_id=? AND status IN ('queued','running','optimizing')`,
      )
      .run(errorCode, now(), now(), projectId).changes ?? 0,
  );
}

/** 关联产品地图标 stale（项目生命周期变化后下次读取重建）。 */
function staleProductMaps(projectId: string, includeSourcePurged = false): number {
  const db = getDb();
  const rows = db
    .prepare(`SELECT id, source_json FROM test_maps WHERE map_scope='product' AND source_json LIKE ?`)
    .all(`%${projectId}%`) as Array<{ id: string; source_json: string }>;
  for (const row of rows) {
    let source: Record<string, unknown> = {};
    try {
      source = JSON.parse(row.source_json) as Record<string, unknown>;
    } catch {
      source = {};
    }
    if (includeSourcePurged) {
      const list = new Set(Array.isArray(source.purged_project_ids) ? (source.purged_project_ids as string[]) : []);
      list.add(projectId);
      source.purged_project_ids = [...list];
    }
    const ts = now();
    db.prepare(`UPDATE test_maps SET status='stale', ${includeSourcePurged ? 'is_active=0,' : ''}source_json=?, updated_at=? WHERE id=?`)
      .run(JSON.stringify(source), ts, row.id);
  }
  return rows.length;
}

/** 项目沉淀为历史资产（在项目事务内调用；不物理删除测试数据）。 */
export function snapshotProject(projectId: string, actor = 'history'): BatchRow {
  const db = getDb();
  const batch = upsertBatch(projectId, 'snapshotted', { snapshot_at: now() });
  const blocked = blockActiveRuns(projectId, 'PROJECT_SNAPSHOTTED');
  const staled = staleProductMaps(projectId);
  writeTestAudit('ui', 'test.batch.snapshot', 'archive-batch', batch.id, {
    projectId,
    blockedRuns: blocked,
    staleProductMaps: staled,
    stats: JSON.parse(batch.stats_json),
  }, actor);
  emitLifecycleEvents('snapshot', projectId, batch.id);
  return batch;
}

/** 项目恢复（历史资产/归档 → 活跃）：测试资产原样恢复，不自动重跑。 */
export function restoreProject(projectId: string, actor = 'history'): BatchRow {
  const batch = upsertBatch(projectId, 'active', { restored_at: now(), purged_at: null });
  const staled = staleProductMaps(projectId);
  writeTestAudit('ui', 'test.batch.restore', 'archive-batch', batch.id, { projectId, staleProductMaps: staled }, actor);
  emitLifecycleEvents('restore', projectId, batch.id);
  return batch;
}

/** T06962（FR-ARCH-03）：批次级恢复——快照清 history_at，归档项目反向恢复任务/计划/PRD/用例并置活跃。 */
export function restoreBatch(batchId: string, actor = 'archive'): BatchRow {
  const db = getDb();
  const batch = getBatch(batchId);
  const projectId = String(batch.project_id);
  const ts = now();
  const tx = db.transaction(() => {
    if (String(batch.state) === 'archived') {
      db.prepare("UPDATE tasks SET archived=0, archived_at=NULL, updated_at=? WHERE project_id=? AND archived=1").run(ts, projectId);
      db.prepare("UPDATE plan_tasks SET archived=0, archived_at=NULL, updated_at=? WHERE project_id=? AND archived=1").run(ts, projectId);
      db.prepare("UPDATE prd_docs SET archived=0, archived_at=NULL WHERE project_id=? AND archived=1").run(projectId);
      db.prepare("UPDATE prd_requirements SET archived=0, archived_at=NULL WHERE project_id=? AND archived=1").run(projectId);
      db.prepare("UPDATE test_cases SET archived=0, archived_at=NULL WHERE project_id=? AND archived=1").run(projectId);
      db.prepare('UPDATE projects SET archived=0, history_at=NULL, updated_at=? WHERE id=?').run(ts, projectId);
    } else {
      db.prepare('UPDATE projects SET history_at=NULL, updated_at=? WHERE id=?').run(ts, projectId);
    }
    restoreProject(projectId, actor);
  });
  tx();
  return getBatch(batchId);
}

/** 历史快照归档删除（不物理删除测试数据）。 */
export function archiveProject(projectId: string, actor = 'history'): BatchRow {
  const batch = upsertBatch(projectId, 'archived', { archived_at: now() });
  const blocked = blockActiveRuns(projectId, 'PROJECT_ARCHIVED');
  const staled = staleProductMaps(projectId);
  writeTestAudit('ui', 'test.batch.archive', 'archive-batch', batch.id, { projectId, blockedRuns: blocked, staleProductMaps: staled }, actor);
  emitLifecycleEvents('archive', projectId, batch.id);
  return batch;
}

function emptyStats(): ReturnType<typeof purgePreview>['delete'] {
  return {
    maps: 0, nodes: 0, scenarios: 0, drafts: 0, testTasks: 0, runs: 0, reports: 0, lastRunAt: null,
    issues: 0, evidence: 0, tombstones: 0, testTaskMeta: 0, dedupe: 0, perfRuns: 0, perfEndpoints: 0,
  };
}

function purgePreviewCounts(stats: Record<string, unknown>): ReturnType<typeof purgePreview>['delete'] {
  const src = (stats.previous && typeof stats.previous === 'object'
    ? stats.previous
    : stats.overall && typeof stats.overall === 'object'
      ? stats.overall
      : {}) as Record<string, unknown>;
  return { ...emptyStats(), ...src } as ReturnType<typeof purgePreview>['delete'];
}

export function getBatch(batchId: string): BatchRow {  const batch = getDb().prepare('SELECT * FROM test_archive_batches WHERE id = ?').get(batchId) as BatchRow | undefined;
  if (!batch) throw new TestArchiveError('TEST_404_BATCH', 404, `测试资产批次不存在：${batchId}`);
  return batch;
}

export interface ArchiveBatchView extends BatchRow {
  project_name: string;
  stats: { overall: TestAssetStats; byType: Record<TestType, TestAssetStats> };
}

/** 归档 sheet 列表：默认只列 snapshotted/archived，purged 仅审计筛选可见。 */
export function listBatches(filter: { state?: string; testType?: TestType; productKey?: string; includePurged?: boolean; limit?: number }): ArchiveBatchView[] {
  const db = getDb();
  const where: string[] = [];
  const args: unknown[] = [];
  if (filter.state) {
    where.push('b.state = ?');
    args.push(filter.state);
  } else if (!filter.includePurged) {
    where.push("b.state IN ('snapshotted','archived')");
  }
  if (filter.productKey) {
    where.push('b.product_key = ?');
    args.push(filter.productKey);
  }
  const sql = `SELECT b.*, p.name AS project_name FROM test_archive_batches b
    LEFT JOIN projects p ON p.id = b.project_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY COALESCE(b.archived_at, b.snapshot_at) DESC LIMIT ?`;
  args.push(Math.min(Math.max(Number(filter.limit ?? 50), 1), 200));
  const rows = db.prepare(sql).all(...args) as Array<BatchRow & { project_name: string }>;
  const views = rows.map((row) => {
    let stats: { overall: TestAssetStats; byType: Record<TestType, TestAssetStats> };
    try {
      stats = JSON.parse(row.stats_json) as { overall: TestAssetStats; byType: Record<TestType, TestAssetStats> };
    } catch {
      stats = statsForProject(row.project_id);
    }
    return { ...row, stats };
  });
  if (!filter.testType) return views;
  const type = filter.testType;
  return views.filter((v) => {
    const s = v.stats?.byType?.[type];
    return Boolean(s && (s.maps + s.testTasks + s.runs + s.scenarios + s.drafts + s.reports) > 0);
  });
}

/** purge 影响预览：各表将删除计数 + 明确不动的对象。 */
export function purgePreview(batchId: string): {
  batchId: string;
  projectId: string;
  state: BatchState;
  delete: TestAssetStats & { issues: number; evidence: number; tombstones: number; testTaskMeta: number; dedupe: number; perfRuns: number; perfEndpoints: number };
  keep: string[];
} {
  const batch = getBatch(batchId);
  if (batch.state === 'purged') {
    throw new TestArchiveError('TEST_409_BATCH_PURGED', 409, '批次已彻底删除（幂等）');
  }
  if (batch.state !== 'snapshotted' && batch.state !== 'archived') {
    throw new TestArchiveError('TEST_409_BATCH_NOT_ARCHIVED', 409, '仅已沉淀/已归档批次可彻底删除');
  }
  const stats = statsForProject(batch.project_id);
  return {
    batchId,
    projectId: batch.project_id,
    state: batch.state,
    delete: {
      ...stats.overall,
      issues: count('SELECT COUNT(*) AS c FROM test_issues WHERE run_id IN (SELECT id FROM test_runs WHERE project_id = ?)', batch.project_id),
      evidence: count('SELECT COUNT(*) AS c FROM test_evidence WHERE run_id IN (SELECT id FROM test_runs WHERE project_id = ?)', batch.project_id),
      tombstones: count("SELECT COUNT(*) AS c FROM test_map_node_tombstones WHERE scope_key = ?", `project:${batch.project_id}`),
      testTaskMeta: count('SELECT COUNT(*) AS c FROM test_task_meta WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)', batch.project_id),
      dedupe: count('SELECT COUNT(*) AS c FROM test_task_dedupe WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)', batch.project_id),
      perfRuns: count('SELECT COUNT(*) AS c FROM perf_runs WHERE project_id = ? AND deleted_at IS NULL', batch.project_id),
      perfEndpoints: count('SELECT COUNT(*) AS c FROM perf_endpoints WHERE run_id IN (SELECT id FROM perf_runs WHERE project_id = ?)', batch.project_id),
    },
    keep: ['任务', '计划', 'PRD 文档', '需求矩阵', '手工用例', '项目快照', '既有审计日志', '性能报告文件（保留 7 天）'],
  };
}

/** 彻底删除测试资产（BEGIN IMMEDIATE；不触碰任务/计划/PRD/需求/手工用例）。 */
export function purgeBatch(batchId: string, actor = 'archive'): {
  ok: boolean;
  alreadyPurged: boolean;
  batchId: string;
  counts: ReturnType<typeof purgePreview>['delete'];
} {
  const db = getDb();
  const batch = getBatch(batchId);
  if (batch.state === 'purged') {
    return {
      ok: true,
      alreadyPurged: true,
      batchId,
      counts: purgePreviewCounts(JSON.parse(batch.stats_json || '{}') as Record<string, unknown>),
    };
  }
  const preview = purgePreview(batchId);
  const projectId = preview.projectId;
  const deleted = { ...preview.delete };
  const ts = now();

  let purgedMapIds: string[] = [];
  let purgedDraftIds: string[] = [];
  const tx = db.transaction(() => {
    const taskRows = db
      .prepare(
        `SELECT t.id, m.test_type FROM tasks t LEFT JOIN test_task_meta m ON m.task_id = t.id WHERE t.project_id = ?`,
      )
      .all(projectId) as Array<{ id: string; test_type: TestType | null }>;
    const taskIds = taskRows.map((r) => r.id);
    const purgedTaskTypes: Record<string, string> = {};
    for (const r of taskRows) if (r.test_type) purgedTaskTypes[r.id] = r.test_type;
    const mapIds = (db.prepare("SELECT id FROM test_maps WHERE project_id = ? AND map_scope = 'project'").all(projectId) as Array<{ id: string }>)
      .map((r) => r.id);
    const draftIds = (db.prepare('SELECT id FROM test_drafts WHERE map_id IN (SELECT id FROM test_maps WHERE project_id = ?)').all(projectId) as Array<{ id: string }>)
      .map((r) => r.id);
    purgedMapIds = mapIds;
    purgedDraftIds = draftIds;

    db.prepare('DELETE FROM test_runs WHERE project_id = ?').run(projectId);
    db.prepare("DELETE FROM test_maps WHERE project_id = ? AND map_scope = 'project'").run(projectId);
    db.prepare('DELETE FROM test_performance_scenarios WHERE project_id = ?').run(projectId);
    for (const taskId of taskIds) {
      db.prepare('DELETE FROM test_task_meta WHERE task_id = ?').run(taskId);
      db.prepare('DELETE FROM test_task_dedupe WHERE task_id = ?').run(taskId);
      // T07152：UI 任务类型标签改用「UI」；旧名「UI自动化」保留在清理清单里，兜住迁移前后可能残留的行
      db.prepare("DELETE FROM task_tags WHERE task_id = ? AND tag IN ('测试','UI','UI自动化','性能测试')").run(taskId);
    }
    db.prepare('DELETE FROM test_map_node_tombstones WHERE scope_key = ?').run(`project:${projectId}`);
    staleProductMaps(projectId, true);
    // T06655：性能资产随项目 purge 一并清三表；报告文件转 7 天保留登记，性能待办标签/前缀移除。
    const perf = purgePerfProjectAssets(projectId, new Date(ts));
    deleted.perfRuns = perf.runs;
    deleted.perfEndpoints = perf.endpoints;

    db.prepare(
      `UPDATE test_archive_batches SET state='purged', purged_at=?, stats_json=?, updated_at=? WHERE id=?`,
    ).run(
      ts,
      JSON.stringify({ overall: deleted, purged_at: ts, previous: preview.delete, purged_task_ids: taskIds, purged_task_types: purgedTaskTypes }),
      ts,
      batchId,
    );
    writeTestAudit('ui', 'test.batch.purge', 'archive-batch', batchId, { projectId, counts: deleted, kept: preview.keep, taskIds }, actor);
  });
  tx.immediate();
  // T06485：事务提交后广播（禁止事务内发），供测试四页/任务详情自动降级刷新。
  emitLifecycleEvents('purge', projectId, batchId, { mapIds: purgedMapIds, draftIds: purgedDraftIds });
  return { ok: true, alreadyPurged: false, batchId, counts: deleted };
}


