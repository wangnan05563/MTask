/**
 * T06636（PRD §6.5 FR-5 / FR-6）：PerfAggregator 聚合。
 *
 * 三个错误率严格分列，禁止合并：
 * - errAssert：JMX 断言不通过（sample.ok=false）
 * - errHttp：非 2xx 且不在 expected_codes（HTTP 层口径）
 * - errDefect：命中 defect_codes / defect_prefixes（真实缺陷口径）
 *
 * 实时指标按 5s 滑窗计算，1s 一帧；离线报告与实时曲线共用同一 percentile 实现。
 */

export interface PerfRawSample {
  ts: number;
  label: string;
  code: string;
  ok: boolean;
  elapsedMs: number;
  method?: string;
  path?: string;
}

export interface PerfEndpointAgg {
  label: string;
  method: string;
  path: string;
  samples: number;
  errAssert: number;
  errHttp: number;
  errDefect: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  avgMs: number;
  codes: Record<string, number>;
}

export interface PerfSummary {
  samples: number;
  errAssert: number;
  errHttp: number;
  errDefect: number;
  errRateAssert: number;
  errRateHttp: number;
  errRateDefect: number;
  rateLimitHits: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  avgMs: number;
  tpsAvg: number;
  endpoints: PerfEndpointAgg[];
  codes: Record<string, number>;
}

export interface PerfLiveMetrics {
  t: number;
  tps: number;
  avgMs: number;
  p95Ms: number;
  httpErrPct: number;
  active: number;
  /** 5s 窗口内样本数（FR-5.1 的 TPS 分子）。 */
  samples: number;
  /** 本轮累计完成请求数（FR-5.6，用于识别 JTL 污染；不随窗口淘汰而减少）。 */
  totalSamples: number;
}

export interface PerfDefectRules {
  defectCodes?: string[];
  defectPrefixes?: string[];
  expectedCodes?: string[];
}

const DEFAULT_RULES: Required<PerfDefectRules> = {
  defectCodes: ['000', '405'],
  defectPrefixes: ['5'],
  expectedCodes: ['404'],
};

/** 线性插值百分位：实时 p95 与报告 p95 共用，避免两套算法。 */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

export function isHttpError(code: string, expectedCodes: string[] = DEFAULT_RULES.expectedCodes): boolean {
  if (/^2\d\d$/.test(code)) return false;
  return !expectedCodes.includes(code);
}

export function isDefect(code: string, rules: PerfDefectRules = DEFAULT_RULES): boolean {
  const r = { ...DEFAULT_RULES, ...rules };
  if (r.defectCodes.includes(code)) return true;
  return r.defectPrefixes.some((p) => p && code.startsWith(p));
}

function ratio(part: number, total: number): number {
  return total > 0 ? part / total : 0;
}

/** 实时 5s 窗口；active 为调用方传入的当前已启动线程数（FR-5.5）。 */
export function liveWindowMetrics(
  samples: PerfRawSample[],
  nowMs: number,
  activeThreads = 0,
  windowMs = 5000,
  rules: PerfDefectRules = DEFAULT_RULES,
  totalSamples = samples.length,
): PerfLiveMetrics {
  const from = nowMs - windowMs;
  const window = samples.filter((s) => s.ts >= from && s.ts <= nowMs);
  const elapsed = window.map((s) => s.elapsedMs);
  const httpErrors = window.filter((s) => isHttpError(s.code, rules.expectedCodes)).length;
  return {
    t: nowMs,
    tps: window.length / (windowMs / 1000),
    avgMs: window.length ? elapsed.reduce((a, b) => a + b, 0) / window.length : 0,
    p95Ms: percentile(elapsed, 95),
    httpErrPct: ratio(httpErrors, window.length) * 100,
    active: activeThreads,
    samples: window.length,
    totalSamples: Math.max(window.length, totalSamples),
  };
}

/**
 * AC-09：实时 TPS 必须与「累计样本增量 / 秒」一致（±5%）。
 * 调用方传入同一 5s 窗口两端的累计样本数；不足 5s 或样本未推进时不判定（返回 ok=true 但 checked=false）。
 */
export function checkTpsConsistency(
  prevTotalSamples: number,
  currTotalSamples: number,
  elapsedSec: number,
  tps: number,
  tolerance = 0.05,
): { ok: boolean; checked: boolean; sampleTps: number; deviationPct: number; detail: string } {
  if (elapsedSec <= 0) {
    return { ok: true, checked: false, sampleTps: 0, deviationPct: 0, detail: '窗口不足，未判定' };
  }
  const sampleTps = Math.max(0, currTotalSamples - prevTotalSamples) / elapsedSec;
  const base = Math.max(sampleTps, tps, 1e-9);
  const deviation = Math.abs(tps - sampleTps) / base;
  const ok = deviation <= tolerance;
  return {
    ok,
    checked: true,
    sampleTps,
    deviationPct: deviation * 100,
    detail: ok
      ? `TPS ${tps.toFixed(2)} 与样本增量 ${sampleTps.toFixed(2)}/s 偏差 ${(deviation * 100).toFixed(2)}%（≤5%）`
      : `TPS ${tps.toFixed(2)} 与样本增量 ${sampleTps.toFixed(2)}/s 偏差 ${(deviation * 100).toFixed(2)}%（>5%）`,
  };
}

/** 按 1s 节奏生成实时帧（服务端聚合，不推原始样本）。 */
export function buildLiveFrames(
  samples: PerfRawSample[],
  opts: { from: number; to: number; intervalMs?: number; activeThreads?: number; rules?: PerfDefectRules },
): PerfLiveMetrics[] {
  const interval = opts.intervalMs ?? 1000;
  const frames: PerfLiveMetrics[] = [];
  for (let t = opts.from; t <= opts.to; t += interval) {
    frames.push(liveWindowMetrics(samples, t, opts.activeThreads ?? 0, 5000, opts.rules));
  }
  return frames;
}

export function aggregateSamples(
  samples: PerfRawSample[],
  opts: { rules?: PerfDefectRules; durationSec?: number } = {},
): PerfSummary {
  const rules = { ...DEFAULT_RULES, ...(opts.rules ?? {}) };
  const byLabel = new Map<string, PerfRawSample[]>();
  const codes: Record<string, number> = {};
  let errAssert = 0;
  let errHttp = 0;
  let errDefect = 0;
  let rateLimitHits = 0;
  for (const s of samples) {
    if (!s.ok) errAssert += 1;
    if (isHttpError(s.code, rules.expectedCodes)) errHttp += 1;
    if (isDefect(s.code, rules)) errDefect += 1;
    if (s.code === '429') rateLimitHits += 1;
    codes[s.code] = (codes[s.code] ?? 0) + 1;
    const list = byLabel.get(s.label) ?? [];
    list.push(s);
    byLabel.set(s.label, list);
  }
  const elapsed = samples.map((s) => s.elapsedMs);
  const endpoints: PerfEndpointAgg[] = [...byLabel.entries()].map(([label, list]) => {
    const sum = list.reduce((a, b) => a + b.elapsedMs, 0);
    const epCodes: Record<string, number> = {};
    let epAssert = 0;
    let epHttp = 0;
    let epDefect = 0;
    for (const s of list) {
      epCodes[s.code] = (epCodes[s.code] ?? 0) + 1;
      if (!s.ok) epAssert += 1;
      if (isHttpError(s.code, rules.expectedCodes)) epHttp += 1;
      if (isDefect(s.code, rules)) epDefect += 1;
    }
    const epElapsed = list.map((s) => s.elapsedMs);
    return {
      label,
      method: list[0]?.method ?? '',
      path: list[0]?.path ?? '',
      samples: list.length,
      errAssert: epAssert,
      errHttp: epHttp,
      errDefect: epDefect,
      p50Ms: percentile(epElapsed, 50),
      p95Ms: percentile(epElapsed, 95),
      p99Ms: percentile(epElapsed, 99),
      avgMs: epElapsed.length ? sum / epElapsed.length : 0,
      codes: epCodes,
    };
  }).sort((a, b) => (ratio(b.errHttp + b.errAssert, b.samples) - ratio(a.errHttp + a.errAssert, a.samples)));
  const duration = opts.durationSec && opts.durationSec > 0 ? opts.durationSec : 1;
  return {
    samples: samples.length,
    errAssert, errHttp, errDefect,
    errRateAssert: ratio(errAssert, samples.length),
    errRateHttp: ratio(errHttp, samples.length),
    errRateDefect: ratio(errDefect, samples.length),
    rateLimitHits,
    p50Ms: percentile(elapsed, 50),
    p95Ms: percentile(elapsed, 95),
    p99Ms: percentile(elapsed, 99),
    avgMs: elapsed.length ? elapsed.reduce((a, b) => a + b, 0) / elapsed.length : 0,
    tpsAvg: samples.length / duration,
    endpoints,
    codes,
  };
}

/**
 * FR-5.6：样本数与 threads × duration 理论值偏差 >30% 时给黄条；
 * 只有 durationSec>0 且 samples>0 才判定，避免空跑误报。
 */
export function sampleCountWarning(samples: number, threads: number, durationSec: number): { warn: boolean; detail: string } {
  if (threads <= 0 || durationSec <= 0 || samples <= 0) return { warn: false, detail: '' };
  const expected = threads * durationSec;
  const deviation = Math.abs(samples - expected) / expected;
  if (deviation <= 0.3) return { warn: false, detail: '' };
  return {
    warn: true,
    detail: `样本数 ${samples} 与理论值 threads×duration=${expected} 偏差 ${(deviation * 100).toFixed(1)}%（>30%），可能 JTL 污染或被中断`,
  };
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i += 1; }
      else quoted = !quoted;
    } else if (ch === ',' && !quoted) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** 解析 JMeter JTL CSV（有/无表头），保留 timeStamp 供 5s 窗口使用。 */
export function parseJtlCsv(text: string): PerfRawSample[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length === 0) return [];
  const first = splitCsvLine(lines[0]);
  const hasHeader = first.some((h) => h.toLowerCase() === 'label' || h.toLowerCase() === 'elapsed');
  const idx = (name: string, fallback: number) => {
    const i = first.findIndex((h) => h.toLowerCase() === name.toLowerCase());
    return i >= 0 ? i : fallback;
  };
  const iLabel = hasHeader ? idx('label', 2) : 2;
  const iElapsed = hasHeader ? idx('elapsed', 1) : 1;
  const iCode = hasHeader ? idx('responseCode', 3) : 3;
  const iSuccess = hasHeader ? idx('success', 4) : -1;
  const iTs = hasHeader ? idx('timeStamp', 0) : 0;
  const rows = hasHeader ? lines.slice(1) : lines;
  const out: PerfRawSample[] = [];
  for (const line of rows) {
    const cols = splitCsvLine(line);
    if (cols.length <= Math.max(iLabel, iElapsed, iCode)) continue;
    const label = cols[iLabel];
    const code = cols[iCode] || '000';
    const elapsed = Number(cols[iElapsed]) || 0;
    const ts = Number(cols[iTs]) || 0;
    const success = iSuccess >= 0 ? cols[iSuccess].toLowerCase() !== 'false' : /^[23]\d\d$/.test(code);
    out.push({ ts, label, code, ok: success, elapsedMs: elapsed });
  }
  return out;
}

/** 解析 Python 回放 jsonl（{label, code, ok, el}）；ts 可由 ts/timeStamp/start 提供。 */
export function parseReplayJsonl(text: string): PerfRawSample[] {
  const out: PerfRawSample[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      const label = String(row.label ?? row.name ?? '');
      if (!label) continue;
      const code = String(row.code ?? row.responseCode ?? '000');
      const elapsed = Number(row.el ?? row.elapsed ?? row.elapsedMs ?? 0) || 0;
      const ts = Number(row.ts ?? row.timeStamp ?? row.start ?? 0) || 0;
      const ok = row.ok === false ? false : row.success === false ? false : row.ok === true || row.success === true ? true : /^[23]\d\d$/.test(code);
      out.push({ ts, label, code, ok, elapsedMs: elapsed, method: row.method ? String(row.method) : undefined, path: row.path ? String(row.path) : undefined });
    } catch { /* 坏行跳过，不阻断整份聚合 */ }
  }
  return out;
}
