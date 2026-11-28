import { getDb } from '../db/connection';
import { emitPerfEvent } from './PerfRunStreamService';
import { getPerfStageRun, perfSandboxStarted, type PerfStageRunRow } from './PerfStageMachine';

/**
 * T06651（PRD §6.4 FR-4.4 / FR-4.5 / AC-13~15）：中止、断流找回与确认口径。
 *
 * 中止请求只写 abort_requested_at；真正回收进程/沙箱的确认由执行器写 abort_confirmed_at，
 * 因此“已回收”永远不能由请求接口凭空宣称。前端 15s 轮询仍未确认时按「状态未知」收口。
 */

export interface PerfRunningRunView {
  runId: string;
  projectId: string;
  status: string;
  stage: string;
  stageIdx: number;
  sandboxStarted: boolean;
  sandboxPort: number | null;
  abortRequestedAt: string | null;
}

export interface PerfStopReceipt {
  runId: string;
  requested: boolean;
  alreadyFinished: boolean;
  status: string;
  stage: string;
  sandboxStarted: boolean;
  sandboxPort: number | null;
  abortRequestedAt: string | null;
  message: string;
}

export class PerfControlError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly hint = '') {
    super(message);
    this.name = 'PerfControlError';
  }
}

function rowOf(runId: string): (PerfStageRunRow & { abort_requested_at: string | null }) | null {
  const row = getDb().prepare(
    `SELECT id, project_id, mode, scenario, status, stage, stage_idx, gate_result, created_at,
       sandbox_enabled, sandbox_port, abort_requested_at
     FROM perf_runs WHERE id = ? AND deleted_at IS NULL`,
  ).get(runId) as (PerfStageRunRow & { abort_requested_at: string | null }) | undefined;
  return row ?? null;
}

function runningView(row: PerfStageRunRow & { abort_requested_at?: string | null }): PerfRunningRunView {
  return {
    runId: row.id,
    projectId: row.project_id,
    status: row.status,
    stage: row.stage,
    stageIdx: row.stage_idx,
    sandboxStarted: perfSandboxStarted(row),
    sandboxPort: row.sandbox_port ?? null,
    abortRequestedAt: row.abort_requested_at ?? null,
  };
}

/** FR-4.5：重进面板找回该项目的 queued/running run；没有则返回 null。 */
export function findRunningPerfRun(projectId: string): PerfRunningRunView | null {
  const pid = String(projectId ?? '').trim();
  if (!pid) return null;
  const row = getDb().prepare(
    `SELECT id, project_id, mode, scenario, status, stage, stage_idx, gate_result, created_at,
       sandbox_enabled, sandbox_port, abort_requested_at
     FROM perf_runs WHERE project_id = ? AND status IN ('queued','running') AND deleted_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
  ).get(pid) as (PerfStageRunRow & { abort_requested_at: string | null }) | undefined;
  return row ? runningView(row) : null;
}

/** FR-4.4：中止请求；不直接改业务终态，避免未杀进程就宣称已中止。 */
export function requestPerfStop(runId: string): PerfStopReceipt {
  const id = String(runId ?? '').trim();
  if (!id) throw new PerfControlError(400, 'PERF_400_RUN_ID', 'runId 不能为空', '请传入要中止的 runId');
  const row = rowOf(id);
  if (!row) throw new PerfControlError(404, 'PERF_404_RUN', '压测运行不存在', '请刷新历史列表后重试');
  const terminal = !['queued', 'running'].includes(row.status);
  if (terminal) {
    return {
      runId: row.id, requested: false, alreadyFinished: true, status: row.status, stage: row.stage,
      sandboxStarted: perfSandboxStarted(row), sandboxPort: row.sandbox_port ?? null,
      abortRequestedAt: row.abort_requested_at ?? null,
      message: `该 run 已是 ${row.status}，无需中止。`,
    };
  }
  const now = new Date().toISOString();
  getDb().prepare(`UPDATE perf_runs SET abort_requested_at = COALESCE(abort_requested_at, ?) WHERE id = ?`).run(now, id);
  emitPerfEvent(id, 'perf.log', {
    feature: 'perf', runId: id, level: 'warn', source: 'stop',
    message: '已发出中止指令，等待执行器定向回收进程与沙箱；未确认前不声明已回收。',
  });
  return {
    runId: row.id, requested: true, alreadyFinished: false, status: row.status, stage: row.stage,
    sandboxStarted: perfSandboxStarted(row), sandboxPort: row.sandbox_port ?? null,
    abortRequestedAt: row.abort_requested_at ?? now,
    message: '已发出中止指令，等待服务端确认。',
  };
}

export interface PerfAbortOutcome {
  state: 'confirmed' | 'unknown';
  message: string;
  processMessage: string;
}

/** AC-13/14：确认与超时文案单源；超时分支不出现“已回收”。 */
export function abortOutcome(input: {
  confirmed: boolean;
  sandboxStarted: boolean;
  processReclaimed?: boolean;
  processPids?: number[];
  sandboxPort?: number | null;
}): PerfAbortOutcome {
  if (!input.confirmed) {
    return {
      state: 'unknown',
      message: '已发出中止指令，状态未知，请刷新核对。',
      processMessage: input.sandboxStarted
        ? '进程/沙箱：状态未知，未获服务端确认，不可声明回收完成。'
        : '进程/沙箱：本轮未启动，无需回收。',
    };
  }
  if (!input.sandboxStarted) {
    return {
      state: 'confirmed',
      message: '已中止。',
      processMessage: '本轮未启动沙箱、未拉起 SUT，无需回收。',
    };
  }
  if (input.processReclaimed) {
    const pids = (input.processPids ?? []).filter((p) => Number.isInteger(p) && p > 0);
    const pidText = pids.length ? `进程（pid ${pids.join('、')}）` : '进程';
    const portText = input.sandboxPort ? `与沙箱端口 ${input.sandboxPort}` : '与沙箱';
    return {
      state: 'confirmed',
      message: '已中止。',
      processMessage: `服务端已确认：${pidText}${portText} 已回收。`,
    };
  }
  return {
    state: 'confirmed',
    message: '已中止。',
    processMessage: '进程/沙箱回收未获确认，请刷新核对。',
  };
}
