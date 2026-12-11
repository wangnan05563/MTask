/**
 * T06489（十一期 M3.2 / PRD §4.6、FR-PROT-02/03/04、AC-14/15/16）：Agent 测试执行上下文与运行上报。
 *
 * 口径：
 *  - 上下文 ≤8KB，返回任务/节点/验收/环境/历史失败（最多 3 条），敏感字段脱敏；
 *  - list_ready 只返回已确认（有 test_task_meta）、todo、未归档、无活跃 run 的同类型任务；
 *  - claim 事务原子创建 run（租约默认 90 分钟），只改 tasks.ai_state='running'，不改 tasks.status；
 *  - report_run 只允许 running/optimizing/failed/blocked，心跳/阶段/进度/计数/指标增量写。
 */
import { randomUUID } from 'node:crypto';
import { assertValidMetrics } from './TestPerformanceMetricsService';
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';
import { assertEntityTestType, emitTestChange } from './TestProtocolService';
import { redactSensitive } from './TestPermissionService';
import { assertRunnableScenario } from './TestPerformanceService'; // T06493：性能 claim 前二次校验场景
import { assertCanClaim } from './TestBudgetService'; // T06503：执行成本/并发/熔断
import { finishRun } from './TestRunService'; // 租约看门狗复用统一终态收口

export class TestAgentError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestAgentError';
  }
}

const ACTIVE_RUN = "status IN ('queued','running','optimizing')";
const MAX_CONTEXT_BYTES = 8192;

function nodePathOf(nodeId: string | null): string[] {
  if (!nodeId) return [];
  const db = getDb();
  const out: string[] = [];
  let cur: string | null = nodeId;
  for (let i = 0; i < 8 && cur; i += 1) {
    const row = db.prepare('SELECT parent_id,title FROM test_map_nodes WHERE id = ?').get(cur) as { parent_id: string | null; title: string } | undefined;
    if (!row) break;
    out.unshift(row.title);
    cur = row.parent_id;
  }
  return out;
}

function loadTestTask(taskNo: string, testType: TestType): {
  task: Record<string, unknown> & { id: string; project_id: string };
  meta: Record<string, unknown> & { test_type: string; node_id: string | null };
} {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE task_no = ?').get(String(taskNo ?? '').trim()) as
    | (Record<string, unknown> & { id: string; project_id: string })
    | undefined;
  if (!task) throw new TestAgentError('TEST_404_TASK_NOT_FOUND', 404, `任务不存在：${taskNo}`);
  const meta = db.prepare('SELECT * FROM test_task_meta WHERE task_id = ?').get(task.id) as
    | (Record<string, unknown> & { test_type: string; node_id: string | null })
    | undefined;
  if (!meta) throw new TestAgentError('TEST_404_TEST_TASK', 404, `任务 ${taskNo} 不是测试任务`);
  assertEntityTestType(meta.test_type, testType, '测试任务');
  return { task, meta };
}

/** AC-14：任务上下文；响应体 ≤8KB（先放历史 3 条，超限逐条裁剪再脱敏）。 */
export function getTestContext(input: { taskNo?: string; taskId?: string; testType: TestType; includeHistory?: boolean }): Record<string, unknown> {
  const db = getDb();
  let task: (Record<string, unknown> & { id: string; project_id: string }) | undefined;
  if (input.taskNo) task = db.prepare('SELECT * FROM tasks WHERE task_no = ?').get(input.taskNo.trim()) as typeof task;
  else if (input.taskId) task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(input.taskId) as typeof task;
  if (!task) throw new TestAgentError('TEST_404_TASK_NOT_FOUND', 404, '任务不存在');
  const { meta } = loadTestTask(String(task.task_no ?? ''), input.testType);
  const node = meta.node_id ? (db.prepare('SELECT * FROM test_map_nodes WHERE id = ?').get(String(meta.node_id)) as Record<string, unknown> | undefined) : undefined;
  const map = meta.map_id ? (db.prepare('SELECT id,version,status FROM test_maps WHERE id = ?').get(String(meta.map_id)) as Record<string, unknown> | undefined) : undefined;
  const project = db.prepare('SELECT name,product_key FROM projects WHERE id = ?').get(task.project_id) as { name?: string; product_key?: string } | undefined;
  const tags = (db.prepare('SELECT tag FROM task_tags WHERE task_id = ?').all(task.id) as Array<{ tag: string }>).map((r) => r.tag);
  let acceptance: unknown = [];
  try { acceptance = JSON.parse(String(meta.acceptance_json ?? '[]')); } catch { acceptance = []; }
  const limit = input.includeHistory === false ? 0 : 3;
  const history = limit > 0
    ? (db.prepare(`SELECT id,status,phase,progress,summary,error_code,created_at FROM test_runs WHERE task_id=? AND test_type=? AND status IN ('failed','blocked','aborted','timeout') ORDER BY created_at DESC LIMIT ?`).all(task.id, input.testType, limit) as Array<Record<string, unknown>>)
    : [];
  const active = db.prepare(`SELECT id,status,lease_expire_at,heartbeat_at FROM test_runs WHERE task_id=? AND test_type=? AND ${ACTIVE_RUN}`).get(task.id, input.testType) as
    | { id: string; status: string; lease_expire_at: string | null; heartbeat_at: string | null }
    | undefined;
  const leaseWarning = active?.lease_expire_at && Date.parse(active.lease_expire_at) - Date.now() < 10 * 60_000 ? '租约将在 10 分钟内到期，请及时续约或收口' : '';
  const body: Record<string, unknown> = {
    testType: input.testType,
    taskNo: task.task_no,
    task: { title: task.title, priority: task.priority, status: task.status, project: project?.name ?? '', tags },
    node: {
      code: node?.code ?? '',
      path: nodePathOf(meta.node_id),
      level: node?.level ?? '',
      route: node?.route ?? '',
      entry: node?.entry ?? '',
      method: node?.method ?? '',
    },
    map: { id: map?.id ?? '', version: map?.version ?? '', status: map?.status ?? '' },
    acceptance,
    environment: meta.environment ?? '',
    granularity: meta.granularity,
    productKey: meta.product_key ?? project?.product_key ?? '',
    activeRun: active ? { runId: active.id, status: active.status, heartbeatAt: active.heartbeat_at, leaseExpireAt: active.lease_expire_at, leaseWarning } : null,
    history,
  };
  let clean = redactSensitive(body) as Record<string, unknown>;
  while (Buffer.byteLength(JSON.stringify(clean), 'utf8') > MAX_CONTEXT_BYTES && (clean.history as unknown[]).length > 0) {
    (clean.history as unknown[]).pop();
  }
  if (Buffer.byteLength(JSON.stringify(clean), 'utf8') > MAX_CONTEXT_BYTES) {
    clean = { ...clean, history: [], acceptance: [] };
  }
  if (Buffer.byteLength(JSON.stringify(clean), 'utf8') > MAX_CONTEXT_BYTES) {
    const taskObj = clean.task as Record<string, unknown>;
    clean = {
      ...clean,
      task: { ...taskObj, title: String(taskObj?.title ?? '').slice(0, 500) },
      node: { code: String((clean.node as Record<string, unknown>)?.code ?? '').slice(0, 200), path: ((clean.node as Record<string, unknown>)?.path as string[] ?? []).slice(0, 3).map((x) => x.slice(0, 100)) },
      environment: String(clean.environment ?? '').slice(0, 200),
    };
  }
  while (Buffer.byteLength(JSON.stringify(clean), 'utf8') > MAX_CONTEXT_BYTES) {
    delete clean[Object.keys(clean).filter((k) => !['testType', 'taskNo', 'task', 'node'].includes(k))[0] ?? ''];
  }
  return clean;
}

/** AC-15：就绪列表——已确认、todo、未归档、无活跃 run、类型匹配。 */
export function listReadyTestTasks(filter: { testType: TestType; projectId?: string; granularity?: string; limit?: number; platform?: string }): Array<Record<string, unknown>> {
  const db = getDb();
  const where: string[] = [
    'm.test_type = ?', 't.status = ?', 't.archived = 0', "COALESCE(t.history_at,'') = ''", `NOT EXISTS (SELECT 1 FROM test_runs r WHERE r.task_id=t.id AND r.test_type=m.test_type AND r.${ACTIVE_RUN})`,
  ];
  const args: unknown[] = [filter.testType, 'todo'];
  if (filter.projectId) { where.push('t.project_id = ?'); args.push(filter.projectId); }
  if (filter.granularity) { where.push('m.granularity = ?'); args.push(filter.granularity); }
  args.push(Math.min(Math.max(Number(filter.limit ?? 50), 1), 200));
  const rows = db
    .prepare(
      `SELECT t.id,t.task_no,t.title,t.priority,t.project_id,m.granularity,m.health,m.node_id,m.map_id,
              p.name AS project_name, pm.version AS map_version
         FROM tasks t JOIN test_task_meta m ON m.task_id=t.id
         LEFT JOIN projects p ON p.id=t.project_id
         LEFT JOIN test_maps pm ON pm.id=m.map_id
        WHERE ${where.join(' AND ')} ORDER BY t.priority DESC,t.created_at ASC LIMIT ?`,
    )
    .all(...args) as Array<Record<string, unknown> & { node_id: string | null }>;
  return rows.map((r) => ({
    taskNo: r.task_no,
    title: r.title,
    priority: r.priority,
    projectId: r.project_id,
    projectName: r.project_name,
    testType: filter.testType,
    granularity: r.granularity,
    health: r.health,
    mapVersion: r.map_version,
    nodePath: nodePathOf(r.node_id),
  }));
}

export interface ClaimResult {
  runId: string;
  taskNo: string;
  testType: TestType;
  status: 'running';
  leaseMinutes: number;
  leaseExpireAt: string;
  alreadyClaimed: boolean;
}

/** AC-15：原子领取；重复领取 409 TEST_409_ALREADY_CLAIMED（事务 BEGIN IMMEDIATE）。 */
export function claimTestTask(input: { taskNo: string; testType: TestType; platform: string; sessionId: string; leaseMinutes?: number }): ClaimResult {
  const db = getDb();
  const { task, meta } = loadTestTask(input.taskNo, input.testType);
  if (String(task.status) !== 'todo') throw new TestAgentError('TEST_409_TASK_NOT_READY', 409, `任务状态 ${String(task.status)} 不可领取`);
  if (Number(task.archived) === 1) throw new TestAgentError('TEST_409_TASK_ARCHIVED', 409, '任务已归档');
  assertCanClaim(String(task.project_id), input.testType, input.sessionId || 'agent');
  let scenario: Record<string, unknown> | null = null;
  if (input.testType === 'performance') {
    if (!meta.scenario_id) throw new TestAgentError('TEST_422_SCENARIO_CONFIG', 422, '性能任务缺少 scenario_id，不能启动运行');
    scenario = assertRunnableScenario(String(meta.scenario_id));
    if (String(scenario.map_id) !== String(meta.map_id)) throw new TestAgentError('TEST_422_SCENARIO_CONFIG', 422, '场景与任务地图不一致');
  }
  const lease = Math.min(Math.max(Number(input.leaseMinutes ?? 90), 5), 1440);
  const ts = new Date().toISOString();
  const expire = new Date(Date.now() + lease * 60_000).toISOString();
  const runId = randomUUID();
  const tx = db.transaction(() => {
    const active = db.prepare(`SELECT id FROM test_runs WHERE task_id=? AND test_type=? AND ${ACTIVE_RUN}`).get(task.id, input.testType) as { id: string } | undefined;
    if (active) throw new TestAgentError('TEST_409_ALREADY_CLAIMED', 409, `任务已被领取，活跃 run=${active.id}`);
    db.prepare(
      `INSERT INTO test_runs (id,test_type,task_id,project_id,node_id,map_id,scenario_id,scenario_version,config_snapshot_json,environment,fingerprint,
         platform,session_id,trigger_type,mode,status,phase,progress,heartbeat_at,lease_expire_at,lease_minutes,started_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      runId, input.testType, task.id, task.project_id, meta.node_id, meta.map_id, meta.scenario_id ?? null,
      scenario ? Number(scenario.version) : null, scenario ? String(scenario.config_snapshot_json ?? '{}') : '{}',
      scenario ? String(scenario.environment ?? meta.environment ?? '') : String(meta.environment ?? ''),
      scenario ? String(scenario.fingerprint ?? meta.fingerprint ?? '') : String(meta.fingerprint ?? ''),
      input.platform, input.sessionId, 'api', 'full',
      'running', 'claimed', 0, ts, expire, lease, ts, ts, ts,
    );
    db.prepare("UPDATE tasks SET ai_state='running', ai_state_at=?, updated_at=? WHERE id=?").run(ts, ts, task.id);
  });
  tx.immediate();
  emitTestChange('runs', input.testType, { kind: 'run', id: runId }, { dimension: 'project', projectId: task.project_id });
  return { runId, taskNo: String(task.task_no ?? ''), testType: input.testType, status: 'running', leaseMinutes: lease, leaseExpireAt: expire, alreadyClaimed: false };
}

const REPORT_STATUS = new Set(['running', 'optimizing', 'failed', 'blocked']);

/** AC-16：进度/心跳回写；类型不匹配 404；状态只允许运行态或 failed/blocked。 */
export function reportTestRun(input: {
  runId: string; testType: TestType; status: string; phase?: string; pct?: number;
  counts?: Record<string, number>; metrics?: Record<string, unknown>; model?: string; tokens?: number; cost?: number; summary?: string;
}): Record<string, unknown> {
  const db = getDb();
  const run = db.prepare('SELECT * FROM test_runs WHERE id = ?').get(input.runId) as Record<string, unknown> | undefined;
  if (!run) throw new TestAgentError('TEST_404_RUN', 404, `运行不存在：${input.runId}`);
  assertEntityTestType(run.test_type, input.testType, '运行');
  if (!REPORT_STATUS.has(input.status)) throw new TestAgentError('TEST_422_RUN_STATUS', 422, `report_run 不支持状态 ${input.status}（收口请用 finish_run）`);
  if (String(run.status) === 'blocked' && String(run.error_code) === 'TEST_TIMEOUT_LEASE') {
    throw new TestAgentError('TEST_409_RUN_TERMINAL', 409, '运行已由租约看门狗收口为 blocked/timeout，不能再上报');
  }
  const ts = new Date().toISOString();
  const c = input.counts ?? {};
  const m = input.metrics ?? {};
  if (input.testType === 'ui' && input.metrics && Object.keys(input.metrics).length) {
    throw new TestAgentError('TEST_422_SCENARIO_CONFIG', 422, 'UI 运行不接受性能指标');
  }
  const perf = input.testType === 'performance' && input.metrics ? assertValidMetrics(input.metrics) : null;
  const leaseMinutes = Math.min(Math.max(Number(run.lease_minutes ?? 90), 5), 1440);
  const leaseExpireAt = new Date(Date.now() + leaseMinutes * 60_000).toISOString();
  const sets: string[] = ['status=?', 'phase=?', 'progress=?', 'heartbeat_at=?', 'lease_expire_at=?', 'updated_at=?'];
  const args: unknown[] = [input.status, String(input.phase ?? run.phase ?? ''), Math.max(0, Math.min(100, Number(input.pct ?? run.progress ?? 0))), ts, leaseExpireAt, ts];
  if (input.counts) {
    sets.push('total_cases=?', 'passed=?', 'failed=?', 'blocked=?', 'skipped=?');
    args.push(Number(c.totalCases ?? run.total_cases ?? 0), Number(c.passed ?? run.passed ?? 0), Number(c.failed ?? run.failed ?? 0), Number(c.blocked ?? run.blocked ?? 0), Number(c.skipped ?? run.skipped ?? 0));
  }
  if (input.metrics) {
    sets.push('p50_ms=?', 'p95_ms=?', 'p99_ms=?', 'throughput_rps=?', 'error_rate=?', 'requests=?', 'failed_requests=?', 'resource_json=?', 'metrics_at=?', 'metrics_incomplete=?');
    args.push(
      perf?.p50 ?? Number(m.p50 ?? run.p50_ms ?? 0), perf?.p95 ?? Number(m.p95 ?? run.p95_ms ?? 0), perf?.p99 ?? Number(m.p99 ?? run.p99_ms ?? 0),
      perf?.throughputRps ?? Number(m.throughputRps ?? run.throughput_rps ?? 0), perf?.errorRate ?? Number(m.errorRate ?? run.error_rate ?? 0),
      perf?.requests ?? Number(m.requests ?? run.requests ?? 0), perf?.failedRequests ?? Number(m.failedRequests ?? run.failed_requests ?? 0),
      JSON.stringify(perf?.resource ?? m.resource ?? {}), ts, perf ? (perf.incomplete ? 1 : 0) : (m.metricsIncomplete ? 1 : 0),
    );
  }
  if (input.model !== undefined) { sets.push('model=?'); args.push(input.model); }
  if (input.tokens !== undefined) { sets.push('tokens=?'); args.push(Number(input.tokens)); }
  if (input.cost !== undefined) { sets.push('cost=?'); args.push(Number(input.cost)); }
  if (input.summary !== undefined) { sets.push('summary=?'); args.push(input.summary); }
  args.push(input.runId);
  db.prepare(`UPDATE test_runs SET ${sets.join(',')} WHERE id=?`).run(...args);
  emitTestChange('runs', input.testType, { kind: 'run', id: input.runId }, { dimension: 'project', projectId: String(run.project_id) });
  return db.prepare('SELECT id,status,phase,progress,heartbeat_at,lease_expire_at,lease_minutes,updated_at FROM test_runs WHERE id=?').get(input.runId) as Record<string, unknown>;
}

/** 心跳超过该阈值即视为执行者失联（PRD L-08 / 性能卡默认 180s）。 */
export const TEST_RUN_HEARTBEAT_TIMEOUT_MS = 180_000;

const STALE_RUN_STATUSES = "status IN ('queued','running','optimizing')";
let testRunSweepInFlight = false;

/**
 * 租约/心跳看门狗：把长期无心跳的活跃 run 收口为 blocked/timeout。
 * - 只扫描 queued/running/optimizing，避免重复收口终态；
 * - 以 heartbeat_at 为主，lease_expire_at 为兜底（兼容旧数据/外部直接改库）；
 * - 统一走 finishRun，保证 test_task_meta、节点健康、ai_state 和审计同步更新；
 * - 单进程串行，避免定时器与请求并发重复处理同一 run。
 */
export function expireStaleTestRuns(nowMs = Date.now(), heartbeatTimeoutMs = TEST_RUN_HEARTBEAT_TIMEOUT_MS): number {
  if (testRunSweepInFlight) return 0;
  testRunSweepInFlight = true;
  try {
    const db = getDb();
    const nowIso = new Date(nowMs).toISOString();
    const heartbeatCutoff = new Date(nowMs - Math.max(1, heartbeatTimeoutMs)).toISOString();
    const rows = db.prepare(
      `SELECT id,test_type,status,created_at,started_at,heartbeat_at,lease_expire_at
         FROM test_runs
        WHERE ${STALE_RUN_STATUSES}
          AND (
            COALESCE(heartbeat_at, started_at, created_at) < ?
            OR (lease_expire_at IS NOT NULL AND lease_expire_at < ?)
          )
        ORDER BY COALESCE(heartbeat_at, started_at, created_at) ASC
        LIMIT 200`,
    ).all(heartbeatCutoff, nowIso) as Array<Record<string, unknown>>;

    let swept = 0;
    for (const row of rows) {
      const runId = String(row.id);
      const testType = String(row.test_type) as TestType;
      const lastBeat = String(row.heartbeat_at ?? row.started_at ?? row.created_at ?? '');
      const lastBeatMs = Date.parse(lastBeat);
      const reason = `执行者超过 ${Math.round(heartbeatTimeoutMs / 60_000)} 分钟无心跳（last=${lastBeat || 'none'}，lease=${String(row.lease_expire_at ?? 'none')}），租约看门狗已收口为 blocked/timeout`;
      try {
        const result = finishRun(runId, {
          testType,
          status: 'blocked',
          durationMs: Number.isFinite(lastBeatMs) ? Math.max(0, nowMs - lastBeatMs) : 0,
          summary: reason,
          errorCode: 'TEST_TIMEOUT_LEASE',
          metricsIncomplete: true,
        });
        if (!result.alreadyFinished) swept += 1;
      } catch (e) {
        console.error(`[test-run-watchdog] run ${runId} 收口失败:`, e);
      }
    }
    return swept;
  } finally {
    testRunSweepInFlight = false;
  }
}
