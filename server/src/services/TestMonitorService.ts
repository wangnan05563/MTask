/**
 * T06483（十一期 M2.4）：运行列表与任务专属监控聚合（PRD §4.5、FR-MON-01/02/07、AC-13b）。
 *
 * 口径：
 *  - 运行列表只返回活跃项目的运行（历史沉淀/归档项目不进测试菜单）；可按项目/平台/状态/任务筛选；
 *  - 监控页按 taskNo 聚合：任务头 + 地图节点路径 + 全部 run + 最新进度 + KPI + 缺陷 + 回归；
 *  - 运行结论与任务状态分离：本服务只读，不改 tasks.status。
 */
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';
import { resolveTestType } from './TestProtocolService';
import { purgedAssetOfTask } from './TestLinkageService'; // T06485：purge 后任务详情降级占位（L-03）

export class TestMonitorError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestMonitorError';
  }
}

const ACTIVE_PROJECT = "COALESCE(p.history_at,'') = '' AND p.archived = 0";

export interface RunListFilter {
  testType?: string;
  projectId?: string;
  productKey?: string;
  platform?: string;
  status?: string;
  taskNo?: string;
  limit?: number;
  includeHidden?: boolean;
}

const RUN_COLUMNS = `r.id, r.test_type, r.task_id, r.project_id, r.node_id, r.map_id, r.scenario_id,
  r.environment, r.fingerprint, r.platform, r.session_id, r.trigger_type, r.mode, r.status, r.phase,
  r.progress, r.heartbeat_at, r.lease_expire_at, r.live_url, r.started_at, r.ended_at, r.duration_ms,
  r.total_cases, r.passed, r.failed, r.blocked, r.skipped, r.assertions_total, r.assertions_passed,
  r.assertions_failed, r.optimize_rounds, r.quality_score, r.tokens, r.cost, r.summary, r.error_code,
  r.p50_ms, r.p95_ms, r.p99_ms, r.throughput_rps, r.error_rate, r.requests, r.failed_requests, r.resource_json,
  r.metrics_at, r.metrics_incomplete, r.regression_status, r.baseline_run_id,
  r.created_at, r.updated_at`;

function passRateOf(run: { passed: number; failed: number; blocked?: number }): number | null {
  const denom = Number(run.passed) + Number(run.failed);
  return denom > 0 ? Number(((Number(run.passed) / denom) * 100).toFixed(1)) : null;
}

export function listRuns(filter: RunListFilter = {}): unknown[] {
  const db = getDb();
  const testType = resolveTestType(filter.testType, { fallback: 'ui' }) as TestType;
  const where: string[] = ['r.test_type = ?'];
  const args: unknown[] = [testType];
  if (!filter.includeHidden) where.push(`EXISTS (SELECT 1 FROM projects p WHERE p.id = r.project_id AND ${ACTIVE_PROJECT})`);
  if (filter.projectId) { where.push('r.project_id = ?'); args.push(filter.projectId); }
  if (filter.productKey) { where.push("p.product_key = ?"); args.push(filter.productKey); }
  if (filter.platform) { where.push('r.platform = ?'); args.push(filter.platform); }
  if (filter.status) { where.push('r.status = ?'); args.push(filter.status); }
  if (filter.taskNo) {
    where.push('r.task_id IN (SELECT id FROM tasks WHERE task_no = ?)');
    args.push(filter.taskNo);
  }
  args.push(Math.min(Math.max(Number(filter.limit ?? 100), 1), 300));
  const rows = db
    .prepare(
      `SELECT ${RUN_COLUMNS}, t.task_no, t.title AS task_title, p.name AS project_name,
        n.title AS node_title, m.version AS map_version
       FROM test_runs r
       LEFT JOIN tasks t ON t.id = r.task_id
       LEFT JOIN projects p ON p.id = r.project_id
       LEFT JOIN test_map_nodes n ON n.id = r.node_id
       LEFT JOIN test_maps m ON m.id = r.map_id
       WHERE ${where.join(' AND ')}
       ORDER BY r.created_at DESC LIMIT ?`,
    )
    .all(...args) as Array<Record<string, unknown> & { passed: number; failed: number }>;
  return rows.map((r) => ({ ...r, pass_rate: passRateOf(r) }));
}

export interface TestTaskListFilter {
  testType: TestType;
  projectId?: string;
  productKey?: string;
  status?: string;
  limit?: number;
}

/** T06960（FR-MON-02）：测试任务中心列表——test_task_meta 关联任务/项目，按类型隔离。 */
export function listTestTasks(filter: TestTaskListFilter): unknown[] {
  const db = getDb();
  const where: string[] = ['m.test_type = ?', `EXISTS (SELECT 1 FROM projects p2 WHERE p2.id = t.project_id AND ${ACTIVE_PROJECT.replace(/p\./g, 'p2.')})`];
  const args: unknown[] = [filter.testType];
  if (filter.projectId) { where.push('t.project_id = ?'); args.push(filter.projectId); }
  if (filter.productKey) { where.push('m.product_key = ?'); args.push(filter.productKey); }
  if (filter.status) { where.push('t.status = ?'); args.push(filter.status); }
  const limit = Math.min(Math.max(Number(filter.limit ?? 100), 1), 300);
  return db.prepare(
    `SELECT t.id, t.task_no, t.title, t.status, t.priority, t.project_id, t.ai_state, t.updated_at,
       m.test_type, m.granularity, m.health, m.pass_rate, m.run_count, m.optimize_rounds,
       m.scenario_id, m.map_id, m.node_id, m.product_key, m.quality_gate_passed, m.latest_run_id, m.last_run_at,
       p.name AS project_name, s.name AS scenario_name, s.environment,
       (SELECT ar.id FROM test_runs ar WHERE ar.task_id=t.id AND ar.test_type=m.test_type AND ar.status IN ('queued','running','optimizing') ORDER BY ar.created_at DESC LIMIT 1) AS active_run_id,
       (SELECT ar.status FROM test_runs ar WHERE ar.task_id=t.id AND ar.test_type=m.test_type AND ar.status IN ('queued','running','optimizing') ORDER BY ar.created_at DESC LIMIT 1) AS active_run_status,
       (SELECT ar.heartbeat_at FROM test_runs ar WHERE ar.task_id=t.id AND ar.test_type=m.test_type AND ar.status IN ('queued','running','optimizing') ORDER BY ar.created_at DESC LIMIT 1) AS active_run_heartbeat_at,
       (SELECT ar.lease_expire_at FROM test_runs ar WHERE ar.task_id=t.id AND ar.test_type=m.test_type AND ar.status IN ('queued','running','optimizing') ORDER BY ar.created_at DESC LIMIT 1) AS active_run_lease_expire_at
     FROM test_task_meta m
     JOIN tasks t ON t.id = m.task_id
     LEFT JOIN projects p ON p.id = t.project_id
     LEFT JOIN test_performance_scenarios s ON s.id = m.scenario_id
     WHERE ${where.join(' AND ')}
     ORDER BY t.updated_at DESC LIMIT ?`,
  ).all(...args, limit);
}

export interface TaskMonitorView {
  deleted?: { batchId: string; purgedAt: string; testType: string | null } | null;
  task: Record<string, unknown>;
  meta: Record<string, unknown>;
  nodePath: string;
  map: Record<string, unknown> | null;
  runs: Array<Record<string, unknown>>;
  latestRun: Record<string, unknown> | null;
  kpis: {
    passRate: number | null;
    assertionsTotal: number;
    assertionsFailed: number;
    optimizeRounds: number;
    avgDurationMs: number | null;
    tokens: number;
    cost: number;
    firstPass: boolean | null;
  };
  issues: Array<Record<string, unknown>>;
  regressions: Array<Record<string, unknown>>;
  live: boolean;
}

function nodePathOf(nodeId: string): string {
  const db = getDb();
  const titles: string[] = [];
  let cur = nodeId;
  for (let i = 0; i < 8 && cur; i += 1) {
    const row = db.prepare('SELECT id,parent_id,title FROM test_map_nodes WHERE id = ?').get(cur) as
      | { id: string; parent_id: string | null; title: string }
      | undefined;
    if (!row) break;
    titles.unshift(row.title);
    cur = row.parent_id ?? '';
  }
  return titles.join(' / ');
}

/** 任务专属监控页聚合。无 test_task_meta → 404 TEST_404_TEST_TASK。 */
export function getTaskMonitor(taskNo: string, testTypeRaw?: string): TaskMonitorView {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE task_no = ?').get(String(taskNo ?? '').trim()) as
    | Record<string, unknown> & { id: string; project_id: string }
    | undefined;
  if (!task) throw new TestMonitorError('TEST_404_TASK_NOT_FOUND', 404, `任务不存在：${taskNo}`);
  const meta = db.prepare('SELECT * FROM test_task_meta WHERE task_id = ?').get(task.id) as
    | (Record<string, unknown> & { test_type: string; node_id: string | null; map_id: string | null })
    | undefined;
  // T06500/AC-46：未显式传 testType 时以任务 meta 为准，性能任务深链不再被默认 ui 拦成 404。
  const effectiveType = String(testTypeRaw ?? '').trim() || (meta?.test_type ?? 'ui');
  const testType = resolveTestType(effectiveType, { fallback: 'ui' }) as TestType;
  if (!meta) {
    // T06485 / L-03：purge 后 meta 已删，但批次审计仍保留任务清单 → 返回 deleted 占位，不报 404 死链。
    const deleted = purgedAssetOfTask(task.id, task.project_id);
    if (deleted) {
      const projectName = String((db.prepare('SELECT name FROM projects WHERE id = ?').get(task.project_id) as { name?: string } | undefined)?.name ?? '');
      return {
        deleted,
        task: {
          id: task.id,
          task_no: task.task_no,
          title: task.title,
          status: task.status,
          project_id: task.project_id,
          project_name: projectName,
          tags: [],
        },
        meta: { test_type: deleted.testType ?? testType, granularity: '', health: 'stale', quality_gate_passed: 0 },
        nodePath: '',
        map: null,
        runs: [],
        latestRun: null,
        kpis: { passRate: null, assertionsTotal: 0, assertionsFailed: 0, optimizeRounds: 0, avgDurationMs: null, tokens: 0, cost: 0, firstPass: null },
        issues: [],
        regressions: [],
        live: false,
      };
    }
    throw new TestMonitorError('TEST_404_TEST_TASK', 404, `任务 ${taskNo} 不是测试任务（缺少 test_task_meta）`);
  }
  if (meta.test_type !== testType) {
    throw new TestMonitorError('TEST_404_TEST_TYPE_MISMATCH', 404, `任务 ${taskNo} 测试类型为 ${meta.test_type}，请求 ${testType}`);
  }

  const tags = (db.prepare('SELECT tag FROM task_tags WHERE task_id = ? ORDER BY tag').all(task.id) as Array<{ tag: string }>).map((r) => r.tag);
  const projectName = String((db.prepare('SELECT name FROM projects WHERE id = ?').get(task.project_id) as { name?: string } | undefined)?.name ?? '');
  const runs = listRuns({ testType, taskNo, limit: 300, includeHidden: true }) as Array<Record<string, unknown>>;
  const latestRun = runs[0] ?? null;
  const firstRun = runs.length ? runs[runs.length - 1] : null;
  const recent = runs.slice(0, 5);
  const assertionTotal = recent.reduce((n, r) => n + Number(r.assertions_total ?? 0), 0);
  const assertionFailed = recent.reduce((n, r) => n + Number(r.assertions_failed ?? 0), 0);
  const passDenom = recent.reduce((n, r) => n + Number(r.passed ?? 0) + Number(r.failed ?? 0), 0);
  const passNum = recent.reduce((n, r) => n + Number(r.passed ?? 0), 0);
  const durations = recent.map((r) => Number(r.duration_ms ?? 0)).filter((v) => v > 0);
  const map = meta.map_id
    ? (db.prepare('SELECT id,version,status,is_active FROM test_maps WHERE id = ?').get(String(meta.map_id)) as Record<string, unknown> | undefined) ?? null
    : null;
  const issues = db
    .prepare(`SELECT i.id,i.run_id,i.step_id,i.defect_task_id,i.severity,i.title,i.status,i.created_at,i.closed_at,
                     t.task_no AS defect_task_no
                FROM test_issues i LEFT JOIN tasks t ON t.id=i.defect_task_id
               WHERE i.test_type = ? AND i.run_id IN (SELECT id FROM test_runs WHERE task_id = ?)
               ORDER BY i.created_at DESC LIMIT 50`)
    .all(testType, task.id) as Array<Record<string, unknown>>;
  const regressions = runs.filter((r) => ['regressed', 'within_threshold', 'no_baseline'].includes(String(r.regression_status ?? ''))).slice(0, 20);
  const live = runs.some((r) => ['queued', 'running', 'optimizing'].includes(String(r.status)));

  return {
    task: {
      id: task.id,
      task_no: task.task_no,
      title: task.title,
      status: task.status,
      project_id: task.project_id,
      project_name: projectName,
      tags,
    },
    meta,
    nodePath: meta.node_id ? nodePathOf(String(meta.node_id)) : '',
    map,
    runs,
    latestRun,
    kpis: {
      passRate: passDenom > 0 ? Number(((passNum / passDenom) * 100).toFixed(1)) : null,
      assertionsTotal: assertionTotal,
      assertionsFailed: assertionFailed,
      optimizeRounds: recent.reduce((n, r) => n + Number(r.optimize_rounds ?? 0), 0),
      avgDurationMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
      tokens: recent.reduce((n, r) => n + Number(r.tokens ?? 0), 0),
      cost: Number(recent.reduce((n, r) => n + Number(r.cost ?? 0), 0).toFixed(4)),
      firstPass: firstRun ? String(firstRun.status) === 'passed' : null,
    },
    issues,
    regressions,
    live,
  };
}
