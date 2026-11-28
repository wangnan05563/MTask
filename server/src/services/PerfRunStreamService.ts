import { getDb } from '../db/connection';

/**
 * T06632（PRD §7.4 / FR-8.4）：perf run 的 SSE 事件广播。
 *
 * 引擎、中止、报告完成都只调用 emitPerfEvent；路由只负责把订阅者接到 HTTP SSE。
 * 每个 run 保留最近 100 帧，断线重连可先补发阶段/终态，避免刷新后只剩一条 job。
 * 不把原始样本入内存，metric 帧由调用方聚合后传入。
 */

export type PerfWireEvent =
  | 'perf.job'
  | 'perf.stage'
  | 'perf.metric'
  | 'perf.log'
  | 'perf.done'
  | 'perf.aborted'
  | 'perf.error'
  | 'perf.report';

type Listener = (event: PerfWireEvent, payload: unknown) => void;

const listeners = new Map<string, Set<Listener>>();
const recent = new Map<string, Array<{ event: PerfWireEvent; payload: unknown }>>();
const MAX_RECENT = 100;

export function perfRunHeader(runId: string): { id: string; mode: string; status: string; stage: string; stage_idx: number; project_id: string } | null {
  const row = getDb().prepare(
    `SELECT id, mode, status, stage, stage_idx, project_id FROM perf_runs WHERE id = ?`,
  ).get(runId) as { id: string; mode: string; status: string; stage: string; stage_idx: number; project_id: string } | undefined;
  return row ?? null;
}

export function emitPerfEvent(runId: string, event: PerfWireEvent, payload: unknown): void {
  const log = recent.get(runId) ?? [];
  log.push({ event, payload });
  if (log.length > MAX_RECENT) log.splice(0, log.length - MAX_RECENT);
  recent.set(runId, log);
  for (const listener of listeners.get(runId) ?? []) {
    try { listener(event, payload); } catch { /* 单个订阅者断线不影响其它订阅者 */ }
  }
}

 /** 订阅某 run；返回取消函数。 */
export function subscribePerfRun(runId: string, listener: Listener): () => void {
  const set = listeners.get(runId) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(runId, set);
  return () => {
    const current = listeners.get(runId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(runId);
  };
}

/** 重连补发：返回该 run 最近事件（最多 100 条）。 */
export function perfRunReplay(runId: string): Array<{ event: PerfWireEvent; payload: unknown }> {
  return [...(recent.get(runId) ?? [])];
}

export function resetPerfStreamForTests(): void {
  listeners.clear();
  recent.clear();
}
