import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import { emitPerfEvent } from './PerfRunStreamService';
import { startPerfMetricStream, stopPerfMetricStream } from './PerfMetricStreamService';
import { perfErrorHint } from './PerfErrors';
import { redactPerfValue } from './PerfTokenService';
import type { PerfRunStatus } from './PerfRunService';

/**
 * T06635（PRD §6.4 FR-4.1 / §8）：7 阶段状态机。
 *
 * 状态机只负责「阶段单调推进 + 阶段流水落库 + SSE stage/终态广播 + 终态映射」；
 * 每个阶段的真实动作通过 executor 注入（预检/自检/沙箱/压测/聚合/报告由后续模块接管），
 * 这样阶段语义只有一份，测试也能用假执行器稳定覆盖 7 阶段与失败/中止/门禁分支。
 */

export const PERF_STAGES = [
  { key: 'preflight', name: '预检' },
  { key: 'selftest', name: '脚本自检' },
  { key: 'sandbox', name: '沙箱起服' },
  { key: 'smoke', name: '冒烟' },
  { key: 'load', name: '全量' },
  { key: 'aggregate', name: '聚合' },
  { key: 'report', name: '报告' },
] as const;

export type PerfStageKey = typeof PERF_STAGES[number]['key'];

export interface PerfStageRunRow {
  id: string;
  project_id: string;
  mode: string;
  scenario: string;
  status: PerfRunStatus;
  stage: string;
  stage_idx: number;
  gate_result: string | null;
  created_at: string;
  /** T06651：中止文案只在真正拉起过沙箱时声明回收。 */
  sandbox_enabled: number;
  sandbox_port: number | null;
}

export interface PerfStageOutcome {
  ok?: boolean;
  skipped?: boolean;
  detail?: string;
  gateResult?: 'pass' | 'fail' | 'skip';
}

export interface PerfStageContext {
  runId: string;
  run: PerfStageRunRow;
  stage: PerfStageKey;
  idx: number;
  stageName: string;
}

export type PerfStageExecutor = (ctx: PerfStageContext) => Promise<PerfStageOutcome | void> | PerfStageOutcome | void;

export class PerfStageFailure extends Error {
  readonly hint: string;
  constructor(readonly code: string, message: string, readonly detail = '', hint = '') {
    super(message);
    this.name = 'PerfStageFailure';
    this.hint = hint || perfErrorHint(code);
  }
}

export class PerfStageAbort extends Error {
  constructor(message = '用户中止') {
    super(message);
    this.name = 'PerfStageAbort';
  }
}

function stageMeta(stage: string): { key: PerfStageKey; name: string; idx: number } | null {
  const idx = PERF_STAGES.findIndex((s) => s.key === stage);
  return idx < 0 ? null : { key: PERF_STAGES[idx].key, name: PERF_STAGES[idx].name, idx };
}

export function perfStageIndex(stage: string): number {
  return PERF_STAGES.findIndex((s) => s.key === stage);
}

export function getPerfStageRun(runId: string): PerfStageRunRow | null {
  return (getDb().prepare(
    `SELECT id, project_id, mode, scenario, status, stage, stage_idx, gate_result, created_at, sandbox_enabled, sandbox_port
     FROM perf_runs WHERE id = ? AND deleted_at IS NULL`,
  ).get(runId) as PerfStageRunRow | undefined) ?? null;
}

/** T06651：沙箱是否真正进入过（stage_idx>=2 且不是 sandbox 阶段失败）。 */
export function perfSandboxStarted(run: Pick<PerfStageRunRow, 'sandbox_enabled' | 'stage_idx' | 'status' | 'stage'>): boolean {
  if (!run.sandbox_enabled) return false;
  if (run.status === 'failed' && run.stage === 'sandbox') return false;
  return run.stage_idx >= 2;
}

function emitStage(runId: string, stage: PerfStageKey, idx: number, status: 'running', startedAt: string, detail = '', elapsedMs = 0): void {
  emitPerfEvent(runId, 'perf.stage', {
    feature: 'perf', runId, stage, idx, stageName: stageMeta(stage)?.name ?? stage,
    status, detail, startedAt, elapsedMs,
  });
}

/** 阶段入口：idx 必须严格 = 当前 + 1，禁止回退/跳阶。 */
export function enterPerfStage(runId: string, stage: PerfStageKey): { idx: number; startedAt: string } {
  const run = getPerfStageRun(runId);
  if (!run) throw new PerfStageFailure('PERF_404_RUN', '压测运行不存在');
  const meta = stageMeta(stage);
  if (!meta) throw new PerfStageFailure('PERF_400_STAGE', `未知阶段：${stage}`);
  if (meta.idx !== run.stage_idx + 1) throw new PerfStageFailure('PERF_400_STAGE_ORDER', `阶段不可回退/跳阶：当前 ${run.stage_idx}，请求 ${meta.idx}`);
  const now = new Date().toISOString();
  getDb().prepare(`UPDATE perf_runs SET status = 'running', stage = ?, stage_idx = ?, started_at = COALESCE(started_at, ?) WHERE id = ?`)
    .run(stage, meta.idx, now, runId);
  getDb().prepare(`INSERT INTO perf_run_stages (id, run_id, stage, idx, entered_at) VALUES (?,?,?,?,?)`)
    .run(`stage-${randomUUID()}`, runId, stage, meta.idx, now);
  emitStage(runId, stage, meta.idx, 'running', now);
  return { idx: meta.idx, startedAt: now };
}

export function leavePerfStage(runId: string, stage: PerfStageKey, status: 'ok' | 'failed' | 'skipped', detail = '', elapsedMs = 0): void {
  const meta = stageMeta(stage);
  if (!meta) throw new PerfStageFailure('PERF_400_STAGE', `未知阶段：${stage}`);
  const now = new Date().toISOString();
  getDb().prepare(`UPDATE perf_run_stages SET left_at = ?, ok = ?, detail = ? WHERE run_id = ? AND stage = ? AND left_at IS NULL`)
    .run(now, status === 'ok' ? 1 : status === 'skipped' ? null : 0, detail, runId, stage);
}

export interface PerfFinalizeInput {
  status: PerfRunStatus;
  gateResult?: 'pass' | 'fail' | 'skip' | null;
  errorCode?: string;
  errorMessage?: string;
  errorHint?: string;
  errorStage?: string;
  detail?: string;
  /** T06651：中止确认后由执行器显式传入；未传时前端不得声称“已回收”。 */
  processReclaimed?: boolean;
  processPids?: number[];
}

export function finalizePerfRun(runId: string, input: PerfFinalizeInput): PerfRunStatus {
  const run = getPerfStageRun(runId);
  if (!run) throw new PerfStageFailure('PERF_404_RUN', '压测运行不存在');
  const now = new Date().toISOString();
  const failed = input.status === 'failed';
  getDb().prepare(`UPDATE perf_runs SET status = ?, gate_result = ?, finished_at = ?,
    error_code = ?, error_message = ?, error_hint = ?, error_stage = ? WHERE id = ?`)
    .run(input.status, input.gateResult ?? run.gate_result, now,
      failed ? (input.errorCode ?? 'PERF_RUN_FAILED') : null,
      failed ? (input.errorMessage ?? input.detail ?? '压测失败') : null,
      failed ? (input.errorHint ?? perfErrorHint(input.errorCode)) : null,
      failed ? (input.errorStage ?? run.stage) : null,
      runId);
  if (input.status === 'aborted') {
    getDb().prepare(`UPDATE perf_runs SET abort_confirmed_at = COALESCE(abort_confirmed_at, ?),
      abort_process_reclaimed = ?, abort_process_pids = ? WHERE id = ?`)
      .run(now, input.processReclaimed === true ? 1 : 0, JSON.stringify(input.processPids ?? []), runId);
  }
  stopPerfMetricStream(runId);
  const sandboxStarted = perfSandboxStarted(run);
  const base = {
    feature: 'perf', runId, status: input.status, gateResult: input.gateResult ?? null, finishedAt: now,
    detail: input.detail ?? '', sandboxStarted, sandboxPort: run.sandbox_port ?? null,
    processReclaimed: input.processReclaimed === true,
    processPids: input.processPids ?? [],
  };
  if (input.status === 'aborted') emitPerfEvent(runId, 'perf.aborted', base);
  else if (failed) emitPerfEvent(runId, 'perf.error', {
    ...base,
    code: input.errorCode ?? 'PERF_RUN_FAILED',
    message: input.errorMessage ?? input.detail ?? '压测失败',
    hint: input.errorHint ?? perfErrorHint(input.errorCode),
    stage: input.errorStage ?? run.stage,
  });
  else emitPerfEvent(runId, 'perf.done', base);
  return input.status;
}

/**
 * 依次执行 7 阶段。executor 返回 ok=false / 抛 PerfStageFailure → failed；
 * 抛 PerfStageAbort → aborted；全阶段 ok 后 gateResult=fail → blocked，否则 passed。
 */
export async function runPerfStageMachine(runId: string, executor: PerfStageExecutor): Promise<PerfRunStatus> {
  const run = getPerfStageRun(runId);
  if (!run) throw new PerfStageFailure('PERF_404_RUN', '压测运行不存在');
  if (run.status !== 'queued' && run.status !== 'running') throw new PerfStageFailure('PERF_409_STATE', `当前状态 ${run.status} 不允许执行`);
  let gateResult: 'pass' | 'fail' | 'skip' = 'pass';
  for (const stage of PERF_STAGES) {
    const started = Date.now();
    const enter = enterPerfStage(runId, stage.key);
    if (stage.key === 'smoke') startPerfMetricStream(runId);
    try {
      const outcome = (await executor({ runId, run, stage: stage.key, idx: enter.idx, stageName: stage.name })) ?? {};
      if (outcome.gateResult) gateResult = outcome.gateResult;
      if (outcome.ok === false) {
        throw new PerfStageFailure('PERF_STAGE_FAILED', `${stage.name}失败`, outcome.detail ?? '');
      }
      leavePerfStage(runId, stage.key, outcome.skipped ? 'skipped' : 'ok', outcome.detail ?? '', Date.now() - started);
    } catch (e) {
      if (e instanceof PerfStageAbort) {
        leavePerfStage(runId, stage.key, 'failed', e.message, Date.now() - started);
        return finalizePerfRun(runId, { status: 'aborted', detail: e.message });
      }
      const failure = e instanceof PerfStageFailure ? e : new PerfStageFailure('PERF_STAGE_FAILED', e instanceof Error ? e.message : String(e), '');
      leavePerfStage(runId, stage.key, 'failed', failure.detail || failure.message, Date.now() - started);
      return finalizePerfRun(runId, {
        status: 'failed', errorCode: failure.code, errorMessage: failure.message,
        errorHint: failure.hint, errorStage: stage.key, detail: failure.detail,
      });
    }
  }
  return finalizePerfRun(runId, { status: gateResult === 'fail' ? 'blocked' : 'passed', gateResult });
}

/**
 * FR-4.6：失败后重试用同一配置与脚本指纹新开 runId；基线默认指向本次的上一轮。
 * 不复活旧记录，旧 run 状态保持原样。
 */
export function retryPerfRun(prevRunId: string, createdBy?: string): string {
  const row = getDb().prepare(`SELECT * FROM perf_runs WHERE id = ? AND deleted_at IS NULL`).get(prevRunId) as Record<string, unknown> | undefined;
  if (!row) throw new PerfStageFailure('PERF_404_RUN', '压测运行不存在');
  const id = `perf-${randomUUID()}`;
  const now = new Date().toISOString();
  let snapshot: Record<string, unknown> = {};
  try { snapshot = JSON.parse(String(row.config_snapshot ?? '{}')); } catch { snapshot = {}; }
  // T06653：历史快照可能带明文令牌，重试复制前先脱敏。
  snapshot = redactPerfValue(snapshot) as Record<string, unknown>;
  snapshot.baselineRunId = prevRunId;
  getDb().prepare(`INSERT INTO perf_runs
    (id, project_id, task_id, linked_task_id, auth_ref, mode, target_base_url, sandbox_enabled, sandbox_port, scenario,
     jmx_path, jmx_sha256, threads, ramp_sec, duration_sec, gate_err_pct, gate_p95_ms, config_snapshot,
     status, stage, stage_idx, created_by, created_at, baseline_run_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'queued', 'preflight', -1, ?, ?, ?)`)
    .run(id, row.project_id, row.task_id ?? null, row.linked_task_id ?? null, row.auth_ref ?? null, row.mode,
      row.target_base_url, row.sandbox_enabled, row.sandbox_port ?? null, row.scenario,
      row.jmx_path, row.jmx_sha256, row.threads, row.ramp_sec, row.duration_sec,
      row.gate_err_pct ?? null, row.gate_p95_ms ?? null, JSON.stringify(snapshot),
      createdBy?.trim() || String(row.created_by ?? 'local'), now, prevRunId);
  return id;
}
