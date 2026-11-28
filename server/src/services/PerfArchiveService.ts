import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir, getDb } from '../db/connection';

/**
 * T06655（PRD FR-8.5 / L-06）：性能资产随项目生命周期联动。
 *
 * 项目「沉淀 / 恢复 / 归档 / 恢复归档」时同步 perf_runs.history_at / archived，
 * 使性能 run 与项目快照同生命周期；归档/沉淀后只读，不允许再发起或回写。
 * 项目 purge 时删除 perf_runs / perf_run_stages / perf_endpoints 三表数据，
 * 报告文件不立即删除——登记到 DATA_DIR/perf-purged-reports.json，满 7 天再清；
 * 同时移除性能待办的「性能」标题前缀与 task_tags 标签。
 *
 * 不新增第四张库表：保留登记落 JSON 边车，避免 purge 后仍留 perf_* 表行。
 */

export const PERF_REPORT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export class PerfProjectStateError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly hint = '') {
    super(message);
    this.name = 'PerfProjectStateError';
  }
}

interface RetentionEntry {
  path: string;
  projectId: string;
  runId: string;
  purgedAt: string;
  deleteAfter: string;
}

function retentionPath(): string {
  return join(dataDir(), 'perf-purged-reports.json');
}

function readRetention(): RetentionEntry[] {
  const file = retentionPath();
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { entries?: unknown };
    if (!Array.isArray(parsed.entries)) return [];
    return parsed.entries.filter((e): e is RetentionEntry => {
      const row = e as Partial<RetentionEntry>;
      return typeof row.path === 'string' && row.path.length > 0
        && typeof row.purgedAt === 'string' && typeof row.deleteAfter === 'string';
    });
  } catch {
    return [];
  }
}

function writeRetention(entries: RetentionEntry[]): void {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  const file = retentionPath();
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2), 'utf8');
  renameSync(tmp, file);
}

/** 登记待清理报告；同路径重登时以最新 purge 时间为准。 */
export function schedulePerfReportRetention(
  reports: Array<{ path: string; runId: string }>,
  projectId: string,
  purgedAt = new Date(),
): number {
  const keep = new Set(reports.map((r) => r.path));
  if (keep.size === 0) return 0;
  const existing = readRetention().filter((e) => !keep.has(e.path));
  for (const r of reports) {
    if (!r.path) continue;
    existing.push({
      path: r.path,
      projectId,
      runId: r.runId,
      purgedAt: purgedAt.toISOString(),
      deleteAfter: new Date(purgedAt.getTime() + PERF_REPORT_RETENTION_MS).toISOString(),
    });
  }
  writeRetention(existing);
  return keep.size;
}

/** 清理已满 7 天的报告文件；启动维护与每次 purge 后调用（幂等）。 */
export function sweepPerfReportRetention(now = new Date()): { deletedFiles: number; kept: number } {
  const entries = readRetention();
  if (entries.length === 0) return { deletedFiles: 0, kept: 0 };
  let deletedFiles = 0;
  const remaining: RetentionEntry[] = [];
  for (const e of entries) {
    const due = Date.parse(e.deleteAfter);
    if (!Number.isFinite(due) || due > now.getTime()) { remaining.push(e); continue; }
    try {
      if (existsSync(e.path)) { unlinkSync(e.path); deletedFiles += 1; }
    } catch {
      // 文件被占用/权限不足：保留登记，下一轮再试，避免静默丢报告。
      remaining.push(e);
    }
  }
  writeRetention(remaining);
  return { deletedFiles, kept: remaining.length };
}

export function perfReportRetentionCount(): number {
  return readRetention().length;
}

/** 项目沉淀：perf_runs 打 history_at；已在归档态的项目不能沉淀（路由已拦）。 */
export function snapshotPerfAssets(projectId: string, at = new Date().toISOString()): number {
  return getDb().prepare('UPDATE perf_runs SET history_at = ?, archived = 0 WHERE project_id = ? AND deleted_at IS NULL')
    .run(at, projectId).changes;
}

/** 项目从历史快照恢复：清 history_at。 */
export function restorePerfAssets(projectId: string): number {
  return getDb().prepare('UPDATE perf_runs SET history_at = NULL, archived = 0 WHERE project_id = ? AND deleted_at IS NULL')
    .run(projectId).changes;
}

/** 项目快照转归档：perf_runs 只读，不可再发起/回写。 */
export function archivePerfAssets(projectId: string, at = new Date().toISOString()): number {
  return getDb().prepare('UPDATE perf_runs SET archived = 1, history_at = NULL WHERE project_id = ? AND deleted_at IS NULL')
    .run(projectId).changes;
}

/** 归档项目恢复为活跃：解除 perf_runs 只读。 */
export function restoreArchivedPerfAssets(projectId: string): number {
  return getDb().prepare('UPDATE perf_runs SET archived = 0, history_at = NULL WHERE project_id = ? AND deleted_at IS NULL')
    .run(projectId).changes;
}

/** 沉淀/归档项目只读：发起与回写共用同一条守卫。 */
export function assertPerfProjectMutable(projectId: string): void {
  const row = getDb().prepare('SELECT archived, history_at FROM projects WHERE id = ?').get(projectId) as
    | { archived: number; history_at: string | null }
    | undefined;
  if (!row) throw new PerfProjectStateError(404, 'PERF_404_PROJECT', '项目不存在', '请刷新项目列表后重试');
  if (row.archived || row.history_at) {
    throw new PerfProjectStateError(
      409,
      'PERF_409_PROJECT_READONLY',
      '项目已沉淀/归档，性能历史只读，不能发起压测或回写缺陷',
      '恢复项目到活跃态后再发起；历史结论与报告仍可查看/导出',
    );
  }
}

export interface PerfPurgeResult {
  runs: number;
  stages: number;
  endpoints: number;
  reportsRetained: number;
  taskTagsRemoved: number;
  titleLabelsRemoved: number;
}

/**
 * 项目彻底删除时清理性能资产：三表行全删，报告文件登记 7 天保留；
 * 性能待办移除 `【性能】` 标题前缀与 `性能/性能测试/perf` 标签，不删除任务本身。
 */
export function purgePerfProjectAssets(projectId: string, purgedAt = new Date()): PerfPurgeResult {
  const db = getDb();
  const reports = db.prepare("SELECT id, report_path FROM perf_runs WHERE project_id = ? AND COALESCE(report_path,'') <> ''")
    .all(projectId) as Array<{ id: string; report_path: string }>;
  const perfTaskIds = db.prepare(
    `SELECT task_id FROM perf_runs WHERE project_id = ? AND COALESCE(task_id,'') <> ''
     UNION SELECT linked_task_id FROM perf_runs WHERE project_id = ? AND COALESCE(linked_task_id,'') <> ''`,
  ).all(projectId, projectId) as Array<{ task_id: string }>;
  const taskIds = perfTaskIds.map((r) => r.task_id);
  const ts = purgedAt.toISOString();

  const stages = db.prepare('DELETE FROM perf_run_stages WHERE run_id IN (SELECT id FROM perf_runs WHERE project_id = ?)').run(projectId).changes;
  const endpoints = db.prepare('DELETE FROM perf_endpoints WHERE run_id IN (SELECT id FROM perf_runs WHERE project_id = ?)').run(projectId).changes;
  const runs = db.prepare('DELETE FROM perf_runs WHERE project_id = ?').run(projectId).changes;

  let taskTagsRemoved = 0;
  let titleLabelsRemoved = 0;
  for (const taskId of taskIds) {
    taskTagsRemoved += db.prepare("DELETE FROM task_tags WHERE task_id = ? AND tag IN ('性能','性能测试','perf','perf-test')")
      .run(taskId).changes;
    titleLabelsRemoved += db.prepare(
      `UPDATE tasks SET title = substr(title, 5), updated_at = ?
        WHERE id = ? AND instr(title, '【性能】') = 1 AND length(title) > 4`,
    ).run(ts, taskId).changes;
  }
  // 兜底：项目内其他带「性能」标签的手工任务也清标签；标题前缀只动 perf 关联任务，避免误改普通标题。
  taskTagsRemoved += db.prepare(
    `DELETE FROM task_tags WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)
      AND tag IN ('性能','性能测试','perf','perf-test')`,
  ).run(projectId).changes;

  const reportsRetained = schedulePerfReportRetention(
    reports.map((r) => ({ path: r.report_path, runId: r.id })), projectId, purgedAt,
  );
  return { runs, stages, endpoints, reportsRetained, taskTagsRemoved, titleLabelsRemoved };
}
