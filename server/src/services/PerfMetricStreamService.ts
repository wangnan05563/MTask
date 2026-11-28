import { getDb } from '../db/connection';
import { liveWindowMetrics, type PerfDefectRules, type PerfLiveMetrics, type PerfRawSample } from './PerfAggregator';
import { emitPerfEvent } from './PerfRunStreamService';

/**
 * T06637（PRD §6.5 FR-5.1~5.4 / FR-5.7）：SSE 实时指标推送。
 *
 * 每 1s 只用最近 5s 样本聚合一次，推 `perf.metric`；原始样本只留在内存环形缓冲，
 * 不落库、不过网。指标口径全部复用 PerfAggregator（TPS/平均 RT/P95/HTTP 错误率同源）。
 */

export interface PerfMetricStreamOptions {
  activeThreads?: number;
  rules?: PerfDefectRules;
  intervalMs?: number;
  /** 样本保留窗口：只留最近 N 毫秒，默认 30s（5s 窗口的 6 倍，留重连余量）。 */
  retentionMs?: number;
}

interface StreamState {
  samples: PerfRawSample[];
  activeThreads: number;
  rules?: PerfDefectRules;
  timer: NodeJS.Timeout | null;
  intervalMs: number;
  retentionMs: number;
  frames: number;
  /** FR-5.6：本轮累计完成请求数，不随 5s 窗口淘汰而减少。 */
  totalSamples: number;
}

const streams = new Map<string, StreamState>();
const MAX_SAMPLES = 20_000;

function terminalStatus(runId: string): boolean {
  const row = getDb().prepare(`SELECT status FROM perf_runs WHERE id = ?`).get(runId) as { status?: string } | undefined;
  return !row || ['passed', 'failed', 'aborted', 'blocked'].includes(row.status ?? '');
}

export function isPerfMetricStreamActive(runId: string): boolean {
  return streams.has(runId);
}

export function startPerfMetricStream(runId: string, opts: PerfMetricStreamOptions = {}): void {
  if (streams.has(runId)) return;
  const state: StreamState = {
    samples: [],
    activeThreads: Math.max(0, Math.floor(opts.activeThreads ?? 0)),
    rules: opts.rules,
    timer: null,
    intervalMs: Math.max(250, opts.intervalMs ?? 1000),
    retentionMs: Math.max(5000, opts.retentionMs ?? 30_000),
    frames: 0,
    totalSamples: 0,
  };
  state.timer = setInterval(() => {
    try {
      tickPerfMetric(runId);
    } catch {
      stopPerfMetricStream(runId);
    }
  }, state.intervalMs);
  state.timer.unref?.();
  streams.set(runId, state);
}

export function stopPerfMetricStream(runId: string): void {
  const state = streams.get(runId);
  if (!state) return;
  if (state.timer) clearInterval(state.timer);
  streams.delete(runId);
}

/** 测试/直连调试用：立即聚合一次；正常运行时由 1s 定时器调用。 */
export function tickPerfMetric(runId: string, nowMs = Date.now()): PerfLiveMetrics | null {
  const state = streams.get(runId);
  if (!state) return null;
  if (terminalStatus(runId)) {
    stopPerfMetricStream(runId);
    return null;
  }
  state.samples = state.samples.filter((s) => s.ts >= nowMs - state.retentionMs);
  if (state.samples.length > MAX_SAMPLES) state.samples.splice(0, state.samples.length - MAX_SAMPLES);
  const frame = liveWindowMetrics(state.samples, nowMs, state.activeThreads, 5000, state.rules, state.totalSamples);
  state.frames += 1;
  emitPerfEvent(runId, 'perf.metric', { feature: 'perf', runId, ...frame });
  return frame;
}

export function appendPerfSample(runId: string, sample: PerfRawSample): void {
  const state = streams.get(runId);
  if (!state) return;
  if (!Number.isFinite(sample.ts) || sample.ts <= 0) sample.ts = Date.now();
  state.samples.push(sample);
  state.totalSamples += 1;
  if (state.samples.length > MAX_SAMPLES) state.samples.splice(0, state.samples.length - MAX_SAMPLES);
}

export function appendPerfSamples(runId: string, samples: PerfRawSample[]): void {
  for (const sample of samples) appendPerfSample(runId, sample);
}

export function setPerfMetricActiveThreads(runId: string, active: number): void {
  const state = streams.get(runId);
  if (state) state.activeThreads = Math.max(0, Math.floor(active));
}

export function perfMetricSnapshot(runId: string, nowMs = Date.now()): PerfLiveMetrics | null {
  const state = streams.get(runId);
  if (!state) return null;
  return liveWindowMetrics(state.samples, nowMs, state.activeThreads, 5000, state.rules, state.totalSamples);
}

export function resetPerfMetricStreamsForTests(): void {
  for (const runId of [...streams.keys()]) stopPerfMetricStream(runId);
}
