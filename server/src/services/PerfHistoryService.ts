import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { getDb } from '../db/connection';
import { readPerfConfig } from './PerfConfigService';

/**
 * T06648（PRD §6.6 FR-6.7 / AC-24）：
 * 历史 run 列表：按项目取最近 N 条，只读，不触发重跑。
 * 默认 10 条来自 `results.keep_count`，上限 50；`deleted_at` 置位的行不返回。
 */

export interface PerfHistoryItem {
  id: string;
  scenario: string;
  mode: string;
  threads: number;
  rampSec: number;
  durationSec: number;
  status: string;
  stage: string;
  gateResult: string;
  createdAt: string;
  finishedAt: string | null;
  reportPath: string | null;
  reportRelativePath: string | null;
}

export interface PerfHistoryView {
  projectId: string;
  limit: number;
  keepCount: number;
  total: number;
  runs: PerfHistoryItem[];
}

interface HistoryRow {
  id: string; scenario: string; mode: string; threads: number; ramp_sec: number; duration_sec: number;
  status: string; stage: string; gate_result: string | null; created_at: string; finished_at: string | null;
  report_path: string | null;
}

export class PerfHistoryError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly hint = '') {
    super(message);
    this.name = 'PerfHistoryError';
  }
}

function keepCount(projectId: string): number {
  const path = readPerfConfig(projectId).path;
  if (!existsSync(path)) return 10;
  const m = readFileSync(path, 'utf8').match(/^\s*keep_count\s*:\s*(\d+)/m);
  return m ? Math.max(1, Number(m[1])) : 10;
}

function relativeReport(projectId: string, stored: string | null): string | null {
  if (!stored) return null;
  if (!isAbsolute(stored)) return stored.replaceAll('\\', '/');
  const row = getDb().prepare(`SELECT workspace_path FROM projects WHERE id = ?`).get(projectId) as { workspace_path?: string } | undefined;
  const workspace = (row?.workspace_path ?? '').trim();
  return workspace && stored.startsWith(resolve(workspace))
    ? relative(workspace, stored).replaceAll('\\', '/')
    : stored.replaceAll('\\', '/');
}

/** AC-24：按 created_at 倒序取最近 limit 条；limit 缺省 10、硬上限 50，超过 keepCount 不扩大。 */
export function listPerfRuns(projectId: string, limit?: number): PerfHistoryView {
  const trimmed = projectId.trim();
  if (!trimmed) throw new PerfHistoryError(400, 'PERF_400_PROJECT', '缺少 projectId', '历史 run 必须限定项目');
  const keep = keepCount(trimmed);
  const requested = Number.isFinite(limit) && (limit as number) > 0 ? Math.floor(limit as number) : 10;
  const effective = Math.min(requested, keep, 50);
  const rows = getDb().prepare(
    `SELECT id, scenario, mode, threads, ramp_sec, duration_sec, status, stage, gate_result, created_at, finished_at, report_path
       FROM perf_runs
      WHERE project_id = ? AND deleted_at IS NULL
      ORDER BY created_at DESC
      LIMIT ?`,
  ).all(trimmed, effective) as HistoryRow[];
  const total = (getDb().prepare(`SELECT COUNT(*) AS n FROM perf_runs WHERE project_id = ? AND deleted_at IS NULL`).get(trimmed) as { n: number }).n;
  return {
    projectId: trimmed,
    limit: effective,
    keepCount: keep,
    total: Number(total) || 0,
    runs: rows.map((r) => ({
      id: r.id,
      scenario: r.scenario,
      mode: r.mode,
      threads: Number(r.threads) || 0,
      rampSec: Number(r.ramp_sec) || 0,
      durationSec: Number(r.duration_sec) || 0,
      status: r.status,
      stage: r.stage,
      gateResult: r.gate_result ?? (r.status === 'passed' ? 'passed' : r.status === 'blocked' ? 'blocked' : 'not_gated'),
      createdAt: r.created_at,
      finishedAt: r.finished_at,
      reportPath: r.report_path,
      reportRelativePath: relativeReport(trimmed, r.report_path),
    })),
  };
}
