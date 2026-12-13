/**
 * T06874：查询级耗时指标（慢查询 / 分段计时）。
 *
 * 目标：为 60 分钟 soak 与长窗口归因提供“具体是哪条 SQL 慢”的证据，
 * 而不是只有 HTTP 端点级的 P95。只观测，不改变 SQL 语义与事务边界。
 *
 * 设计取舍：
 * - better-sqlite3 没有查询钩子，只能在连接层包一层 Statement；包装发生在
 *   `getDb()` 建连后，覆盖所有直接 `db.prepare()` 与 `cachedPrepare()` 路径。
 * - 使用固定容量环形缓冲，内存上限恒定；按 SQL 文本分组出 P50/P95/P99，
 *   参数值不在 SQL 文本里，另对单引号字面量做掩码，避免把内联值带进诊断。
 * - 容量默认 5 万条（可 `MTASK_QUERY_SAMPLES` 覆盖），出数时返回真实覆盖时长
 *   `coverageMs` 与 `truncated`：高 QPS 下 2000 条只能覆盖几秒，不能继续把
 *   它当成 15 分钟/60 分钟窗口的统计口径。
 * - 采样本身是同步的 `performance.now()` 两次，开销远小于一次 SQLite 查询；
 *   默认开启，便于环境就绪后直接压测取数。
 */

import type Database from 'better-sqlite3';

export type QueryMethod = 'run' | 'get' | 'all' | 'iterate';

interface QuerySample {
  sql: string;
  method: QueryMethod;
  durationMs: number;
  at: number;
  failed: boolean;
}

export interface QueryGroupStat {
  sql: string;
  count: number;
  errors: number;
  totalMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  lastAt: string;
}

export interface QueryMetricsSnapshot {
  windowMs: number;
  /** 采样缓冲真实覆盖的时长（受容量与 windowMs 双重限制），0 表示窗口内无样本 */
  coverageMs: number;
  /** 缓冲已发生过覆盖（当前结果不代表完整窗口） */
  truncated: boolean;
  /** 缓冲容量 */
  capacity: number;
  /** 自上次 reset 以来被环形缓冲覆盖掉的样本数 */
  dropped: number;
  /** 当前窗口内最早样本时间（ISO）；无样本为 null */
  oldestAt: string | null;
  slowThresholdMs: number;
  total: number;
  slow: number;
  errors: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  bySql: QueryGroupStat[];
  recentSlow: Array<{
    sql: string;
    method: QueryMethod;
    durationMs: number;
    at: string;
    failed: boolean;
  }>;
}

/** 环形缓冲默认容量：5 万条约覆盖 100 QPS 下 8 分钟，内存增量约 5~8MB。 */
const DEFAULT_MAX_SAMPLES = 50_000;
const MAX_SAMPLES_LIMIT = 200_000;
const DEFAULT_WINDOW_MS = 15 * 60_000;
const MIN_WINDOW_MS = 60_000;
const MAX_WINDOW_MS = 24 * 60 * 60_000;
const SQL_MAX_CHARS = 400;
/** 慢 SQL 告警最小间隔：soak 下按条打印会洪泛日志并反向干扰测量 */
const SLOW_LOG_INTERVAL_MS = 10_000;
/** 阈值缓存时长：避免每条查询都读 env 并做 Number 转换 */
const THRESHOLD_CACHE_MS = 60_000;

function resolveCapacity(): number {
  const raw = Number(process.env.MTASK_QUERY_SAMPLES ?? DEFAULT_MAX_SAMPLES);
  if (!Number.isFinite(raw) || raw < 2_000) return DEFAULT_MAX_SAMPLES;
  return Math.min(MAX_SAMPLES_LIMIT, Math.floor(raw));
}

const MAX_SAMPLES = resolveCapacity();
const samples: Array<QuerySample | undefined> = new Array(MAX_SAMPLES);
let cursor = 0;
let filled = 0;
/** 自上次 reset 以来被覆盖的样本数（用于 truncated 判定） */
let dropped = 0;
/** 慢 SQL 日志节流状态 */
let lastSlowLogAt = 0;
let suppressedSlowLogs = 0;
let thresholdCache: { value: number; at: number } | null = null;

function slowThresholdMs(): number {
  const now = Date.now();
  if (thresholdCache && now - thresholdCache.at < THRESHOLD_CACHE_MS) return thresholdCache.value;
  const raw = Number(process.env.MTASK_SLOW_SQL_MS ?? 50);
  const value = Number.isFinite(raw) && raw >= 0 ? raw : 50;
  thresholdCache = { value, at: now };
  return value;
}

/** 慢 SQL 日志按时间节流：保留首条与每 10s 一条，其余只计数。 */
function logSlowQuery(method: QueryMethod, durationMs: number, sql: string): void {
  const now = Date.now();
  if (now - lastSlowLogAt < SLOW_LOG_INTERVAL_MS) {
    suppressedSlowLogs += 1;
    return;
  }
  const suppressed = suppressedSlowLogs;
  suppressedSlowLogs = 0;
  lastSlowLogAt = now;
  console.warn(`[mtask][slow-sql] ${method} ${durationMs.toFixed(1)}ms ${sql}${suppressed ? ` (+${suppressed} 条同类慢查询已折叠)` : ''}`);
}

/** 应急开关：`MTASK_QUERY_METRICS=0|false|off` 时完全不包装 prepare，零采样开销。 */
export function queryMetricsEnabled(): boolean {
  const raw = String(process.env.MTASK_QUERY_METRICS ?? '1').trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}

/** 去掉换行/缩进，掩码单引号字面量，限制长度；不保留绑定参数。 */
function normalizeSql(sql: string): string {
  const compact = sql.replace(/\s+/g, ' ').trim();
  const masked = compact.replace(/'(?:''|[^'])*'/g, "'?'");
  return masked.length > SQL_MAX_CHARS ? `${masked.slice(0, SQL_MAX_CHARS)}…` : masked;
}

function nowMs(): number {
  return Number(process.hrtime.bigint()) / 1e6;
}

function recordQuery(sql: string, method: QueryMethod, durationMs: number, failed: boolean): void {
  const sample: QuerySample = { sql, method, durationMs, at: Date.now(), failed };
  samples[cursor] = sample;
  cursor = (cursor + 1) % MAX_SAMPLES;
  if (filled === MAX_SAMPLES) dropped += 1;
  else filled += 1;
  if (durationMs >= slowThresholdMs()) logSlowQuery(method, durationMs, sql);
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const value = sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  return Math.round(value * 100) / 100;
}

function windowSamples(windowMs: number): QuerySample[] {
  const cutoff = Date.now() - windowMs;
  const out: QuerySample[] = [];
  for (let i = 0; i < filled; i += 1) {
    const s = samples[i];
    if (s && s.at >= cutoff) out.push(s);
  }
  return out;
}

/** 清空缓冲，便于 soak 前建立干净基线。 */
export function resetQueryMetrics(): void {
  samples.fill(undefined);
  cursor = 0;
  filled = 0;
  dropped = 0;
  lastSlowLogAt = 0;
  suppressedSlowLogs = 0;
  thresholdCache = null;
}

/** 出数：按 SQL 文本聚合，返回窗口内分位值与最近慢查询。 */
export function queryMetricsSnapshot(options: { windowMs?: number; limit?: number; slowLimit?: number } = {}): QueryMetricsSnapshot {
  const rawWindow = options.windowMs ?? DEFAULT_WINDOW_MS;
  const windowMs = Math.min(MAX_WINDOW_MS, Math.max(MIN_WINDOW_MS, Number.isFinite(rawWindow) ? rawWindow : DEFAULT_WINDOW_MS));
  const rawLimit = options.limit ?? 20;
  const limit = Math.min(100, Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 20));
  // 分组与慢查询明细各自有上限：此前共用一个 limit，调用方要 100 条慢查询就得把分页也放大。
  const rawSlowLimit = options.slowLimit ?? limit;
  const slowLimit = Math.min(100, Math.max(1, Number.isFinite(rawSlowLimit) ? Math.floor(rawSlowLimit) : limit));
  const current = windowSamples(windowMs);
  const threshold = slowThresholdMs();
  let oldestAt = 0;
  for (const s of current) if (!oldestAt || s.at < oldestAt) oldestAt = s.at;
  const now = Date.now();

  const allDurations = current.map((s) => s.durationMs).sort((a, b) => a - b);
  const groups = new Map<string, QuerySample[]>();
  for (const s of current) {
    const list = groups.get(s.sql);
    if (list) list.push(s);
    else groups.set(s.sql, [s]);
  }

  const bySql: QueryGroupStat[] = [];
  for (const [sql, list] of groups) {
    const durations = list.map((s) => s.durationMs).sort((a, b) => a - b);
    const totalMs = durations.reduce((sum, n) => sum + n, 0);
    bySql.push({
      sql,
      count: list.length,
      errors: list.filter((s) => s.failed).length,
      totalMs: Math.round(totalMs * 100) / 100,
      avgMs: Math.round((totalMs / list.length) * 100) / 100,
      p50Ms: quantile(durations, 0.5),
      p95Ms: quantile(durations, 0.95),
      p99Ms: quantile(durations, 0.99),
      maxMs: Math.round(durations[durations.length - 1] * 100) / 100,
      lastAt: new Date(Math.max(...list.map((s) => s.at))).toISOString(),
    });
  }
  bySql.sort((a, b) => b.totalMs - a.totalMs || b.count - a.count || a.sql.localeCompare(b.sql));

  const recentSlow = current
    .filter((s) => s.durationMs >= threshold)
    .sort((a, b) => b.at - a.at)
    .slice(0, slowLimit)
    .map((s) => ({
      sql: s.sql,
      method: s.method,
      durationMs: Math.round(s.durationMs * 100) / 100,
      at: new Date(s.at).toISOString(),
      failed: s.failed,
    }));

  return {
    windowMs,
    coverageMs: oldestAt ? Math.max(0, now - oldestAt) : 0,
    truncated: dropped > 0,
    capacity: MAX_SAMPLES,
    dropped,
    oldestAt: oldestAt ? new Date(oldestAt).toISOString() : null,
    slowThresholdMs: threshold,
    total: current.length,
    slow: current.filter((s) => s.durationMs >= threshold).length,
    errors: current.filter((s) => s.failed).length,
    p50Ms: quantile(allDurations, 0.5),
    p95Ms: quantile(allDurations, 0.95),
    p99Ms: quantile(allDurations, 0.99),
    maxMs: allDurations.length ? Math.round(allDurations[allDurations.length - 1] * 100) / 100 : 0,
    bySql: bySql.slice(0, limit),
    recentSlow,
  };
}

type AnyStatement = {
  run: (...args: unknown[]) => unknown;
  get: (...args: unknown[]) => unknown;
  all: (...args: unknown[]) => unknown[];
  iterate: (...args: unknown[]) => IterableIterator<unknown>;
  [key: string]: unknown;
};

function wrapStatement(statement: AnyStatement, sql: string): AnyStatement {
  const normalized = normalizeSql(sql);
  let proxy: AnyStatement;

  const timed = (method: QueryMethod, fn: (...args: unknown[]) => unknown) => (...args: unknown[]): unknown => {
    const t0 = nowMs();
    try {
      const result = fn(...args);
      recordQuery(normalized, method, nowMs() - t0, false);
      return result;
    } catch (e) {
      recordQuery(normalized, method, nowMs() - t0, true);
      throw e;
    }
  };

  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    run: timed('run', (...args) => statement.run(...args)),
    get: timed('get', (...args) => statement.get(...args)),
    all: timed('all', (...args) => statement.all(...args)),
    // iterate 的真实执行分散在多次 next()；这里只计创建成本，避免把调用方处理时间
    // 误算成 SQL 耗时，也避免大结果集把环形缓冲瞬间冲满。
    iterate: timed('iterate', (...args) => statement.iterate(...args)),
  };

  proxy = new Proxy(statement, {
    get(target, prop) {
      if (prop === 'run' || prop === 'get' || prop === 'all' || prop === 'iterate') return handlers[prop as string];
      const value = Reflect.get(target, prop);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = value.apply(target, args);
        return result === target ? proxy : result;
      };
    },
  });
  return proxy;
}

/**
 * 给连接装查询计时。幂等；只包装 `prepare`，不改变事务、pragma 与连接生命周期。
 * 必须在 `getDb()` 建连后调用，确保后续所有 Statement 都经过这里。
 */
export function instrumentDatabase(db: Database.Database): void {
  if (!queryMetricsEnabled()) return;
  const target = db as unknown as {
    __mtaskQueryMetrics?: boolean;
    prepare: (sql: string) => AnyStatement;
  };
  if (target.__mtaskQueryMetrics) return;
  const originalPrepare = target.prepare.bind(db);
  target.prepare = (sql: string) => wrapStatement(originalPrepare(sql), sql);
  target.__mtaskQueryMetrics = true;
}
