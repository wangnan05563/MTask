/**
 * T06475（十一期 M1.5 续1）：运行收口与节点健康度回写（PRD §4.7、§4.8、FR-CLOSE-02）。
 *
 * 口径：
 *  - 终态不可回退；重复收口返回 alreadyFinished；
 *  - 节点 health：近 3 次 pass/fail 混合 → flaky；否则最近 1 次 passed → green、failed → red；无运行 → untested；
 *  - testType 必须与 run 一致，跨类型 404 TEST_404_TEST_TYPE_MISMATCH。
 */
import { randomUUID } from 'node:crypto';
import { assertValidMetrics, computePerformanceRegression, upsertPerformanceBaseline } from './TestPerformanceMetricsService';
import { queueAutomaticReport } from './TestRunReportService';
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';
import { assertEntityTestType, emitTestChange } from './TestProtocolService';
import { notifyTestEvent } from './TestNotificationService'; // T06486：run 失败站内信（按 testType 隔离）
import { TaskService } from './TaskService'; // T06490：质量门通过 + run_policy.auto_complete_on_pass 时置任务 done

export type TerminalRunStatus = 'passed' | 'failed' | 'blocked' | 'aborted';
export type NodeHealth = 'untested' | 'green' | 'red' | 'flaky' | 'stale';

export class TestRunError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestRunError';
  }
}

interface RunRow {
  id: string;
  test_type: string;
  task_id: string;
  project_id: string;
  node_id: string | null;
  map_id: string | null;
  status: string;
  started_at: string | null;
  ended_at: string | null;
  summary?: string | null;
}

/** 按最近 3 次终态运行计算节点健康度（§4.7 规则）。 */
export function computeNodeHealth(nodeId: string, testType: TestType): NodeHealth {
  const db = getDb();
  const last3 = db
    .prepare(
      `SELECT status, mode FROM test_runs WHERE node_id = ? AND test_type = ? AND status IN ('passed','failed')
       ORDER BY COALESCE(ended_at, updated_at) DESC LIMIT 3`,
    )
    .all(nodeId, testType) as Array<{ status: string; mode: string }>;
  if (last3.length === 0) return 'untested';
  // 回归运行是修复后的裁决：直接按回归结果定色，不把修复前的失败计入 flaky
  if (last3[0].mode === 'regression') return last3[0].status === 'passed' ? 'green' : 'red';
  const hasPass = last3.some((r) => r.status === 'passed');
  const hasFail = last3.some((r) => r.status === 'failed');
  if (hasPass && hasFail) return 'flaky';
  return last3[0].status === 'passed' ? 'green' : 'red';
}

export interface FinishRunInput {
  testType: TestType;
  status: TerminalRunStatus;
  durationMs?: number;
  counts?: {
    totalCases?: number;
    passed?: number;
    failed?: number;
    blocked?: number;
    skipped?: number;
    assertionsTotal?: number;
    assertionsPassed?: number;
    assertionsFailed?: number;
  };
  summary?: string;
  qualityScore?: number;
  optimizeRounds?: number;
  metrics?: {
    p50?: number; p95?: number; p99?: number; throughputRps?: number; errorRate?: number;
    requests?: number; failedRequests?: number;
    resource?: Record<string, unknown>; metricsIncomplete?: boolean;
  };
  metricsIncomplete?: boolean;
  /** 看门狗/系统收口时写入的可机读错误码（如 TEST_TIMEOUT_LEASE）。 */
  errorCode?: string;
  /** T06498：人工标记通过允许覆盖终态（PRD 运行状态机「终态不可回退，除人工重开」）。 */
  force?: boolean;
}

export interface FinishRunResult {
  runId: string;
  status: string;
  alreadyFinished: boolean;
  nodeHealth: NodeHealth | null;
  taskHealth: NodeHealth | null;
  qualityGatePassed?: boolean | null;
  taskCompleted?: boolean;
  regressionStatus?: string | null;
  baselineRunId?: string | null;
  metricsIncomplete?: boolean;
}

const TERMINAL = new Set(['passed', 'failed', 'blocked', 'aborted']);

/** 运行收口：写终态 + 统计 + 节点健康度 + test_task_meta.health（幂等）。 */
export function finishRun(runId: string, input: FinishRunInput): FinishRunResult {
  const db = getDb();
  const run = db.prepare('SELECT * FROM test_runs WHERE id = ?').get(runId) as RunRow | undefined;
  if (!run) throw new TestRunError('TEST_404_RUN', 404, `运行不存在：${runId}`);
  assertEntityTestType(run.test_type, input.testType, '运行');
  if (!TERMINAL.has(String(input.status))) {
    throw new TestRunError('TEST_422_RUN_STATUS', 422, `非法终态：${String(input.status)}`);
  }
  if (input.testType === 'performance' && input.status === 'aborted') {
    throw new TestRunError('TEST_422_RUN_STATUS', 422, '性能运行 aborted 只能通过 abort 接口产生');
  }
  if (TERMINAL.has(run.status)) {
    if (!(input.force === true && input.status === 'passed')) {
      return {
        runId,
        status: run.status,
        alreadyFinished: true,
        nodeHealth: run.node_id ? (computeNodeHealth(run.node_id, input.testType) as NodeHealth) : null,
        taskHealth: null,
        qualityGatePassed: null,
        taskCompleted: false,
      };
    }
  }
  if (input.testType === 'performance' && !input.metrics && !input.metricsIncomplete) {
    throw new TestRunError('TEST_422_METRICS_REQUIRED', 422, '性能运行收口必须带 metrics 或 metricsIncomplete=true');
  }

  const ts = new Date().toISOString();
  const c = input.counts ?? {};
  const m = input.metrics ?? {};
  const perf = input.testType === 'performance' && input.metrics ? assertValidMetrics(input.metrics) : null;
  const incomplete = perf ? perf.incomplete : Boolean(input.metricsIncomplete);
  let regressionStatus: string | null = null;
  let baselineRunId: string | null = null;
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE test_runs SET status=?, ended_at=?, duration_ms=?, total_cases=?, passed=?, failed=?, blocked=?, skipped=?,
        assertions_total=?, assertions_passed=?, assertions_failed=?, summary=?, quality_score=?,
        optimize_rounds=?, p50_ms=?, p95_ms=?, p99_ms=?, throughput_rps=?, error_rate=?, requests=?, failed_requests=?, resource_json=?, metrics_at=?,
        metrics_incomplete=?, error_code=?, updated_at=?
       WHERE id=?`,
    ).run(
      input.status,
      ts,
      Math.max(0, Number(input.durationMs ?? 0)),
      Number(c.totalCases ?? (Number(c.passed ?? 0) + Number(c.failed ?? 0))),
      Number(c.passed ?? 0),
      Number(c.failed ?? 0),
      Number(c.blocked ?? 0),
      Number(c.skipped ?? 0),
      Number(c.assertionsTotal ?? 0),
      Number(c.assertionsPassed ?? 0),
      Number(c.assertionsFailed ?? 0),
      String(input.summary ?? ''),
      input.qualityScore === undefined ? null : Number(input.qualityScore),
      Math.max(0, Number(input.optimizeRounds ?? 0)),
      perf?.p50 ?? Number(m.p50 ?? 0),
      perf?.p95 ?? Number(m.p95 ?? 0),
      perf?.p99 ?? Number(m.p99 ?? 0),
      perf?.throughputRps ?? Number(m.throughputRps ?? 0),
      perf?.errorRate ?? Number(m.errorRate ?? 0),
      perf?.requests ?? Number(m.requests ?? 0),
      perf?.failedRequests ?? Number(m.failedRequests ?? 0),
      JSON.stringify(perf?.resource ?? m.resource ?? {}),
      input.metrics || input.metricsIncomplete ? ts : null,
      incomplete ? 1 : 0,
      input.errorCode ?? '',
      ts,
      runId,
    );

    if (input.testType === 'performance') {
      const regression = computePerformanceRegression(runId);
      regressionStatus = regression.regressionStatus;
      baselineRunId = regression.baselineRunId;
      db.prepare('UPDATE test_runs SET regression_status=?, baseline_run_id=?, regression_json=? WHERE id=?').run(
        regression.regressionStatus, regression.baselineRunId, JSON.stringify(regression.regression), runId,
      );
      if (input.status === 'passed' && !incomplete) upsertPerformanceBaseline(runId);
    }

    let nodeHealth: NodeHealth | null = null;
    let taskHealth: NodeHealth | null = null;
    if (run.node_id) {
      nodeHealth = computeNodeHealth(run.node_id, input.testType);
      db.prepare('UPDATE test_map_nodes SET health=?, updated_at=? WHERE id=? AND test_type=?').run(
        nodeHealth,
        ts,
        run.node_id,
        input.testType,
      );
    }
    const meta = db.prepare('SELECT * FROM test_task_meta WHERE task_id=? AND test_type=?').get(run.task_id, input.testType) as
      | Record<string, unknown>
      | undefined;
    let qualityGatePassed = false;
    let autoComplete = false;
    if (meta) {
      taskHealth = nodeHealth;
      const policy = (() => {
        try { return JSON.parse(String(meta.run_policy ?? '{}')) as Record<string, unknown>; } catch { return {}; }
      })();
      const current = db.prepare('SELECT status,passed,failed,total_cases,assertions_failed,ended_at FROM test_runs WHERE id=?').get(runId) as
        | Record<string, unknown>
        | undefined;
      const last2 = db.prepare(
        `SELECT status,assertions_failed FROM test_runs WHERE task_id=? AND test_type=? AND status IN ('passed','failed')
         ORDER BY COALESCE(ended_at,updated_at) DESC LIMIT 2`,
      ).all(run.task_id, input.testType) as Array<{ status: string; assertions_failed: number }>;
      const openCritical = db.prepare(
        `SELECT COUNT(*) AS n FROM test_issues WHERE task_id=? AND test_type=? AND status IN ('open','fixing') AND severity IN ('P0','P1')`,
      ).get(run.task_id, input.testType) as { n: number };
      const assertionSteps = db.prepare(
        `SELECT id FROM test_run_steps WHERE run_id=? AND test_type=? AND kind='assertion'`,
      ).all(runId, input.testType) as Array<{ id: string }>;
      const evidenceSteps = db.prepare(
        `SELECT DISTINCT step_id FROM test_evidence WHERE run_id=? AND test_type=? AND step_id IS NOT NULL`,
      ).all(runId, input.testType) as Array<{ step_id: string }>;
      const hadFailure = db.prepare(
        `SELECT 1 FROM test_runs WHERE task_id=? AND test_type=? AND status='failed' LIMIT 1`,
      ).get(run.task_id, input.testType);
      const evidenceMode = String(policy.evidence ?? 'on_failure');
      const needEvidence = evidenceMode === 'required' || (evidenceMode === 'on_failure' && Boolean(hadFailure));
      const allAssertionsHaveEvidence = assertionSteps.every((s) => evidenceSteps.some((e) => e.step_id === s.id));
      const reportReady = input.testType === 'performance'
        ? Boolean(db.prepare("SELECT 1 FROM test_run_reports WHERE run_id=? AND test_type='performance' AND status='ready' LIMIT 1").get(runId))
        : true;
      const performanceGate = input.testType !== 'performance'
        || (Boolean(perf) && !incomplete && regressionStatus === 'within_threshold' && reportReady);
      qualityGatePassed =
        last2.length === 2 &&
        last2.every((r) => r.status === 'passed' && Number(r.assertions_failed) === 0) &&
        Number(openCritical.n) === 0 &&
        (!needEvidence || assertionSteps.length === 0 || allAssertionsHaveEvidence) &&
        performanceGate;
      autoComplete = qualityGatePassed && input.status === 'passed' && policy.auto_complete_on_pass === true;
      const passRate = Number(current?.total_cases ?? 0) > 0
        ? Number(((Number(current?.passed ?? 0) / Number(current?.total_cases ?? 1)) * 100).toFixed(1))
        : null;
      db.prepare(
        `UPDATE test_task_meta SET latest_run_id=?, last_run_at=?, pass_rate=?, run_count=COALESCE(run_count,0)+1,
           optimize_rounds=?, health=?, quality_gate_passed=?, updated_at=? WHERE task_id=? AND test_type=?`,
      ).run(
        runId, ts, passRate, Number(input.optimizeRounds ?? 0), taskHealth ?? String(meta.health ?? 'untested'),
        qualityGatePassed ? 1 : 0, ts, run.task_id, input.testType,
      );
      // 收口后清除任务执行态，避免任务中心长期显示 running；任务 status 是否完成仍由质量门/自动完成策略决定。
      db.prepare("UPDATE tasks SET ai_state='unread', ai_state_at=?, updated_at=? WHERE id=?").run(ts, ts, run.task_id);
      // T06855（L-11 P2）：任务挂接手选用例（test_task_meta.case_ids）时，运行收口回写用例 last_result。
      // 未关联用例（大多数由地图节点生成的测试任务）天然无回写对象，不造空关联。
      const caseIds = (() => {
        try {
          const arr = JSON.parse(String(meta.case_ids ?? '[]'));
          return Array.isArray(arr) ? arr.map(String).filter(Boolean) : [];
        } catch { return []; }
      })();
      if (caseIds.length > 0) {
        const lastResult = input.status === 'passed' ? 'passed' : input.status === 'failed' ? 'failed' : 'blocked';
        const ph = caseIds.map(() => '?').join(',');
        db.prepare(`UPDATE test_cases SET last_result=?, updated_at=? WHERE id IN (${ph})`).run(lastResult, ts, ...caseIds);
      }
    }
    db.prepare(
      `INSERT INTO test_audit_logs (id,test_type,at,actor_type,actor_id,action,target_type,target_id,detail_json,result,created_at)
       VALUES (?,?,?, 'system','run-service','run.finish','run',?,?,'ok',?)`,
    ).run(
      randomUUID(),
      input.testType,
      ts,
      runId,
      JSON.stringify({ status: input.status, nodeHealth, counts: c, qualityGatePassed, errorCode: input.errorCode ?? null }),
      ts,
    );
    return { nodeHealth, taskHealth, qualityGatePassed, autoComplete };
  });
  const result = tx();
  let taskCompleted = false;
  if (result.autoComplete) {
    try {
      TaskService.update(run.task_id, { status: 'done' });
      taskCompleted = true;
    } catch {
      taskCompleted = false;
    }
  }
  emitTestChange('runs', input.testType, { kind: 'run', id: runId }, { dimension: 'project', projectId: run.project_id });
  if (input.testType === 'performance') queueAutomaticReport(runId, 'performance');
  if (input.status === 'failed') {
    const task = db.prepare('SELECT task_no,title FROM tasks WHERE id = ?').get(run.task_id) as { task_no?: string; title?: string } | undefined;
    notifyTestEvent({
      kind: 'test.run.failed',
      testType: input.testType,
      entityId: runId,
      projectId: run.project_id,
      title: `${task?.task_no ?? run.task_id} 测试运行失败`,
      body: `${task?.title ?? ''}${task?.title ? ' · ' : ''}${input.summary ?? '运行收口为 failed'}`,
      deepLink: `/test-runs/${encodeURIComponent(runId)}?testType=${input.testType}&dimension=project&projectId=${encodeURIComponent(run.project_id)}`,
      severity: 'danger',
    });
  }
  return {
    runId, status: input.status, alreadyFinished: false, ...result, taskCompleted,
    regressionStatus,
    baselineRunId,
    metricsIncomplete: incomplete,
  };
}

/** T06494：仅显式中止产生 aborted；会话失联不自动改终态。保留已回写指标。 */
export function abortRun(runId: string, testType: TestType, reason = '用户中止'): Record<string, unknown> {
  const db = getDb();
  const run = db.prepare('SELECT * FROM test_runs WHERE id=?').get(runId) as RunRow | undefined;
  if (!run) throw new TestRunError('TEST_404_RUN', 404, `运行不存在：${runId}`);
  assertEntityTestType(run.test_type, testType, '运行');
  if (TERMINAL.has(String(run.status))) return { ...run, alreadyFinished: true };
  const ts = new Date().toISOString();
  const started = run.started_at ? Date.parse(String(run.started_at)) : Date.now();
  const duration = Math.max(0, Date.now() - (Number.isFinite(started) ? started : Date.now()));
  const tx = db.transaction(() => {
    db.prepare("UPDATE test_runs SET status='aborted', ended_at=?, duration_ms=?, summary=?, error_code='TEST_ABORTED', updated_at=? WHERE id=?")
      .run(ts, duration, `${String(run.summary ?? '')}${run.summary ? ' · ' : ''}${reason}`, ts, runId);
    const health = run.node_id ? computeNodeHealth(run.node_id, testType) : null;
    if (run.node_id) db.prepare('UPDATE test_map_nodes SET health=?, updated_at=? WHERE id=? AND test_type=?').run(health, ts, run.node_id, testType);
    db.prepare(
      `UPDATE test_task_meta SET latest_run_id=?, last_run_at=?, health=?, quality_gate_passed=0, updated_at=? WHERE task_id=? AND test_type=?`,
    ).run(runId, ts, health ?? 'untested', ts, run.task_id, testType);
    db.prepare("UPDATE tasks SET ai_state='unread', ai_state_at=?, updated_at=? WHERE id=?").run(ts, ts, run.task_id);
    db.prepare(
      `INSERT INTO test_audit_logs (id,test_type,at,actor_type,actor_id,action,target_type,target_id,detail_json,result,created_at)
       VALUES (?,?,?, 'user','local','run.abort','run',?,?,'ok',?)`,
    ).run(randomUUID(), testType, ts, runId, JSON.stringify({ reason }), ts);
  });
  tx.immediate();
  emitTestChange('runs', testType, { kind: 'run', id: runId }, { dimension: 'project', projectId: run.project_id });
  if (testType === 'performance') queueAutomaticReport(runId, 'performance');
  return db.prepare('SELECT * FROM test_runs WHERE id=?').get(runId) as Record<string, unknown>;
}

/** T06498/FR-MON-07：人工标记通过——必须给原因；允许覆盖 failed/aborted 终态，重算质量门。 */
export function markRunPassed(runId: string, testType: TestType, reason: string, actor = 'local'): Record<string, unknown> {
  const db = getDb();
  const run = db.prepare('SELECT * FROM test_runs WHERE id=?').get(runId) as RunRow | undefined;
  if (!run) throw new TestRunError('TEST_404_RUN', 404, `运行不存在：${runId}`);
  assertEntityTestType(run.test_type, testType, '运行');
  if (run.status === 'passed') return { ...run, alreadyFinished: true, reason: '' };
  const extra = run as unknown as Record<string, unknown>;
  const text = String(reason ?? '').trim();
  if (!text) throw new TestRunError('TEST_422_MARK_REASON', 422, '人工标记通过必须填写原因');
  const total = Math.max(1, Number(extra.total_cases ?? 0));
  const result = finishRun(runId, {
    testType,
    status: 'passed',
    force: true,
    durationMs: Number(extra.duration_ms ?? 0),
    counts: { totalCases: total, passed: total, failed: 0, blocked: 0, skipped: 0, assertionsTotal: Number(extra.assertions_total ?? 0), assertionsPassed: Number(extra.assertions_total ?? 0), assertionsFailed: 0 },
    summary: `${String(run.summary ?? '')}${run.summary ? ' · ' : ''}[人工通过] ${text}`,
    optimizeRounds: Number(extra.optimize_rounds ?? 0),
  });
  const ts = new Date().toISOString();
  db.prepare(
    `INSERT INTO test_audit_logs (id,test_type,at,actor_type,actor_id,action,target_type,target_id,detail_json,result,created_at)
     VALUES (?,?,?, 'user',?,'run.mark_passed','run',?,?,'ok',?)`,
  ).run(randomUUID(), testType, ts, actor, runId, JSON.stringify({ reason: text, previousStatus: run.status, qualityGatePassed: result.qualityGatePassed }), ts);
  emitTestChange('runs', testType, { kind: 'run', id: runId }, { dimension: 'project', projectId: run.project_id });
  return { ...(db.prepare('SELECT * FROM test_runs WHERE id=?').get(runId) as Record<string, unknown>), markPassed: true, reason: text, qualityGatePassed: result.qualityGatePassed, taskCompleted: result.taskCompleted };
}

/** T06498/FR-MON-07：重派——终止当前非终态 run（若有），清任务 ai_state，让任务回到 ready 由 Agent 重新 claim。 */
export function redispatchRun(runId: string, testType: TestType, reason = '人工重派'): Record<string, unknown> {
  const db = getDb();
  const run = db.prepare('SELECT * FROM test_runs WHERE id=?').get(runId) as RunRow | undefined;
  if (!run) throw new TestRunError('TEST_404_RUN', 404, `运行不存在：${runId}`);
  assertEntityTestType(run.test_type, testType, '运行');
  const ts = new Date().toISOString();
  const previous = String(run.status);
  const tx = db.transaction(() => {
    if (!TERMINAL.has(previous)) {
      db.prepare("UPDATE test_runs SET status='aborted', ended_at=?, summary=?, error_code='TEST_REDISPATCH', updated_at=? WHERE id=?")
        .run(ts, `${String(run.summary ?? '')}${run.summary ? ' · ' : ''}${reason}`, ts, runId);
    }
    db.prepare("UPDATE tasks SET ai_state='', ai_state_at=?, updated_at=? WHERE id=?").run(ts, ts, run.task_id);
    db.prepare(
      `INSERT INTO test_audit_logs (id,test_type,at,actor_type,actor_id,action,target_type,target_id,detail_json,result,created_at)
       VALUES (?,?,?, 'user','local','run.redispatch','run',?,?,'ok',?)`,
    ).run(randomUUID(), testType, ts, runId, JSON.stringify({ reason, previousStatus: previous, taskId: run.task_id }), ts);
  });
  tx.immediate();
  emitTestChange('runs', testType, { kind: 'run', id: runId }, { dimension: 'project', projectId: run.project_id });
  const task = db.prepare('SELECT task_no FROM tasks WHERE id=?').get(run.task_id) as { task_no?: string } | undefined;
  return { runId, taskNo: String(task?.task_no ?? ''), previousStatus: previous, status: 'ready', reason };
}

