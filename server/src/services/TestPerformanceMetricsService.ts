/**
 * T06494（十一期 M3.7 / PRD §4.14.4-4.14.5、FR-PERF-03、AC-46）：
 * 性能指标校验、基线比较与回归结论。
 */
import { getDb } from '../db/connection';
import { writeTestAudit } from './TestMapService';

export class TestMetricsError extends Error {
  code: string;
  status: number;
  details?: Array<{ field: string; code: string; message: string }>;
  constructor(code: string, status: number, message: string, details?: Array<{ field: string; code: string; message: string }>) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestMetricsError';
    this.details = details;
  }
}

export interface PerformanceMetrics {
  p50?: number;
  p95?: number;
  p99?: number;
  throughputRps?: number;
  errorRate?: number;
  requests?: number;
  failedRequests?: number;
  resource?: Record<string, unknown>;
  metricsIncomplete?: boolean;
}

export interface NormalizedMetrics {
  p50: number | null;
  p95: number | null;
  p99: number | null;
  throughputRps: number | null;
  errorRate: number | null;
  requests: number;
  failedRequests: number;
  resource: Record<string, { p95?: number; peak?: number; unit?: string }>;
  incomplete: boolean;
  errors: Array<{ field: string; code: string; message: string }>;
}

function finite(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value === 'string') { try { return JSON.parse(value) as T; } catch { return fallback; } }
  return (value ?? fallback) as T;
}

/** 校验一批性能指标：分位顺序、错误率、请求数、资源结构；缺失项标记 incomplete。 */
export function normalizePerformanceMetrics(input: PerformanceMetrics): NormalizedMetrics {
  const errors: Array<{ field: string; code: string; message: string }> = [];
  const p50 = finite(input.p50);
  const p95 = finite(input.p95);
  const p99 = finite(input.p99);
  for (const [k, v] of [['p50', p50], ['p95', p95], ['p99', p99]] as Array<[string, number | null]>) {
    if (v !== null && v < 0) errors.push({ field: k, code: 'range', message: `${k} 必须为非负数` });
  }
  if (p50 !== null && p95 !== null && p50 > p95) errors.push({ field: 'p95', code: 'order', message: '必须满足 P50 ≤ P95' });
  if (p95 !== null && p99 !== null && p95 > p99) errors.push({ field: 'p99', code: 'order', message: '必须满足 P95 ≤ P99' });
  const throughput = finite(input.throughputRps);
  if (throughput !== null && throughput < 0) errors.push({ field: 'throughputRps', code: 'range', message: '吞吐必须为非负数' });
  const errorRate = finite(input.errorRate);
  if (errorRate !== null && (errorRate < 0 || errorRate > 1)) errors.push({ field: 'errorRate', code: 'range', message: '错误率必须 0~1' });
  const requests = finite(input.requests) ?? 0;
  const failedRequests = finite(input.failedRequests) ?? 0;
  if (!Number.isInteger(requests) || requests < 0) errors.push({ field: 'requests', code: 'range', message: '请求数必须为非负整数' });
  if (!Number.isInteger(failedRequests) || failedRequests < 0) errors.push({ field: 'failedRequests', code: 'range', message: '失败请求数必须为非负整数' });
  if (failedRequests > requests) errors.push({ field: 'failedRequests', code: 'range', message: '失败请求数不得大于总请求数' });
  const rawResource = input.resource && typeof input.resource === 'object' ? input.resource : {};
  const resource: Record<string, { p95?: number; peak?: number; unit?: string }> = {};
  for (const [name, value] of Object.entries(rawResource)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push({ field: `resource.${name}`, code: 'shape', message: '资源项必须是 {p95,peak,unit} 对象' });
      continue;
    }
    const item = value as Record<string, unknown>;
    const p95 = finite(item.p95);
    const peak = finite(item.peak);
    if (p95 !== null && p95 < 0) errors.push({ field: `resource.${name}.p95`, code: 'range', message: '资源 p95 必须非负' });
    if (peak !== null && peak < 0) errors.push({ field: `resource.${name}.peak`, code: 'range', message: '资源 peak 必须非负' });
    resource[name] = { ...(p95 !== null ? { p95 } : {}), ...(peak !== null ? { peak } : {}), unit: String(item.unit ?? '') };
  }
  const missing = p50 === null || p95 === null || p99 === null || throughput === null || errorRate === null || Object.keys(resource).length === 0;
  const incomplete = Boolean(input.metricsIncomplete) || missing;
  return { p50, p95, p99, throughputRps: throughput, errorRate, requests, failedRequests, resource, incomplete, errors };
}

export function assertValidMetrics(input: PerformanceMetrics): NormalizedMetrics {  const normalized = normalizePerformanceMetrics(input);
  if (normalized.errors.length) {
    throw new TestMetricsError('TEST_422_PERF_METRICS', 422, `性能指标校验失败（${normalized.errors.length} 项）`, normalized.errors);
  }
  return normalized;
}

interface RunMetricRow {
  id: string;
  scenario_id?: string | null;
  environment?: string | null;
  fingerprint?: string | null;
  p50_ms?: number | null;
  p95_ms?: number | null;
  p99_ms?: number | null;
  throughput_rps?: number | null;
  error_rate?: number | null;
  resource_json?: string | null;
}

interface RegressionComparison {
  metric: string;
  baseline: number | null;
  current: number | null;
  limit: number | null;
  breached: boolean;
  rule: string;
}

function metricsOf(row: RunMetricRow): { p50: number; p95: number; p99: number; throughput: number; errorRate: number; resource: Record<string, number> } {
  const resource = parseJson<Record<string, unknown>>(row.resource_json, {});
  const resourceNumbers: Record<string, number> = {};
  for (const [k, v] of Object.entries(resource)) {
    if (v && typeof v === 'object') {
      const peak = Number((v as Record<string, unknown>).peak ?? (v as Record<string, unknown>).p95 ?? 0);
      if (Number.isFinite(peak)) resourceNumbers[k] = peak;
    }
  }
  return {
    p50: Number(row.p50_ms ?? 0), p95: Number(row.p95_ms ?? 0), p99: Number(row.p99_ms ?? 0),
    throughput: Number(row.throughput_rps ?? 0), errorRate: Number(row.error_rate ?? 0), resource: resourceNumbers,
  };
}

function thresholdNumber(thresholds: Record<string, unknown>, key: string, fallback: number): number {
  const v = Number(thresholds[key]);
  return Number.isFinite(v) ? v : fallback;
}

/** 计算回归结论并返回将写入 run 的 baseline/regression 字段。 */
export function computePerformanceRegression(runId: string): {
  regressionStatus: 'none' | 'no_baseline' | 'within_threshold' | 'regressed';
  baselineRunId: string | null;
  regression: Record<string, unknown>;
} {
  const db = getDb();
  const run = db.prepare('SELECT * FROM test_runs WHERE id=? AND test_type=?').get(runId, 'performance') as (RunMetricRow & Record<string, unknown>) | undefined;
  if (!run) throw new TestMetricsError('TEST_404_RUN', 404, `性能运行不存在：${runId}`);
  if (Number(run.metrics_incomplete) === 1) {
    return { regressionStatus: 'none', baselineRunId: null, regression: { reason: 'metrics_incomplete', comparisons: [] } };
  }
  const baseline = db.prepare(
    `SELECT * FROM test_runs WHERE test_type='performance' AND scenario_id=? AND environment=? AND fingerprint=?
       AND status='passed' AND metrics_incomplete=0 AND id<>? ORDER BY COALESCE(ended_at,updated_at) DESC LIMIT 1`,
  ).get(String(run.scenario_id ?? ''), String(run.environment ?? ''), String(run.fingerprint ?? ''), runId) as RunMetricRow | undefined;
  if (!baseline) return { regressionStatus: 'no_baseline', baselineRunId: null, regression: { reason: 'no_baseline', comparisons: [] } };
  const scenario = db.prepare('SELECT thresholds_json FROM test_performance_scenarios WHERE id=?').get(String(run.scenario_id ?? '')) as { thresholds_json?: string } | undefined;
  const thresholds = parseJson<Record<string, unknown>>(scenario?.thresholds_json, {});
  const base = metricsOf(baseline);
  const cur = metricsOf(run);
  const comparisons: RegressionComparison[] = [];
  const p95Pct = thresholdNumber(thresholds, 'p95RegressionPct', 10);
  const p95Abs = finite(thresholds.p95);
  comparisons.push({
    metric: 'p95', baseline: base.p95, current: cur.p95,
    limit: base.p95 > 0 ? base.p95 * (1 + p95Pct / 100) : p95Abs,
    breached: (base.p95 > 0 && cur.p95 > base.p95 * (1 + p95Pct / 100)) || (p95Abs !== null && cur.p95 > p95Abs),
    rule: `p95 ≤ baseline×${(1 + p95Pct / 100).toFixed(2)}${p95Abs !== null ? ` 且 ≤ ${p95Abs}` : ''}`,
  });
  const errDelta = thresholdNumber(thresholds, 'errorRateDelta', 0.005);
  const errAbs = finite(thresholds.errorRate);
  comparisons.push({
    metric: 'errorRate', baseline: base.errorRate, current: cur.errorRate, limit: base.errorRate + errDelta,
    breached: cur.errorRate > base.errorRate + errDelta || (errAbs !== null && cur.errorRate > errAbs),
    rule: `errorRate ≤ baseline+${errDelta}${errAbs !== null ? ` 且 ≤ ${errAbs}` : ''}`,
  });
  const dropPct = thresholdNumber(thresholds, 'throughputDropPct', 10);
  const thrAbs = finite(thresholds.throughputMin) ?? finite(thresholds.throughputRps);
  comparisons.push({
    metric: 'throughput', baseline: base.throughput, current: cur.throughput,
    limit: base.throughput > 0 ? base.throughput * (1 - dropPct / 100) : thrAbs,
    breached: (base.throughput > 0 && cur.throughput < base.throughput * (1 - dropPct / 100)) || (thrAbs !== null && cur.throughput < thrAbs),
    rule: `throughput ≥ baseline×${(1 - dropPct / 100).toFixed(2)}${thrAbs !== null ? ` 且 ≥ ${thrAbs}` : ''}`,
  });
  const growthPct = thresholdNumber(thresholds, 'resourceGrowthPct', 15);
  for (const [name, baseVal] of Object.entries(base.resource)) {
    const curVal = cur.resource[name];
    if (curVal === undefined || baseVal <= 0) continue;
    comparisons.push({
      metric: `resource.${name}`, baseline: baseVal, current: curVal, limit: baseVal * (1 + growthPct / 100),
      breached: curVal > baseVal * (1 + growthPct / 100), rule: `resource.${name} ≤ baseline×${(1 + growthPct / 100).toFixed(2)}`,
    });
  }
  const breached = comparisons.some((c) => c.breached);
  return {
    regressionStatus: breached ? 'regressed' : 'within_threshold',
    baselineRunId: baseline.id,
    regression: {
      baselineRunId: baseline.id, baselineEndedAt: (baseline as unknown as Record<string, unknown>).ended_at ?? null,
      thresholds, comparisons, breached, evaluatedAt: new Date().toISOString(),
    },
  };
}

/** 仅 passed + 指标完整的 run 更新基线；更新前已完成比较。 */
export function upsertPerformanceBaseline(runId: string): void {
  const db = getDb();
  const run = db.prepare(
    `SELECT * FROM test_runs WHERE id=? AND test_type='performance' AND status='passed' AND metrics_incomplete=0`,
  ).get(runId) as Record<string, unknown> | undefined;
  if (!run || !run.scenario_id) return;
  const metrics = {
    p50: Number(run.p50_ms ?? 0), p95: Number(run.p95_ms ?? 0), p99: Number(run.p99_ms ?? 0),
    throughput: Number(run.throughput_rps ?? 0), errorRate: Number(run.error_rate ?? 0),
    requests: Number(run.requests ?? 0), failedRequests: Number(run.failed_requests ?? 0),
    resource: parseJson(run.resource_json, {}), metricsAt: run.metrics_at ?? null, runId,
  };
  const ts = new Date().toISOString();
  db.prepare(
    `INSERT INTO test_performance_baselines (scenario_id,environment,fingerprint,test_type,run_id,metrics_json,passed_at,updated_at)
     VALUES (?,?,?,'performance',?,?,?,?)
     ON CONFLICT(scenario_id,environment,fingerprint) DO UPDATE SET run_id=excluded.run_id, metrics_json=excluded.metrics_json,
       passed_at=excluded.passed_at, updated_at=excluded.updated_at`,
  ).run(String(run.scenario_id), String(run.environment ?? ''), String(run.fingerprint ?? ''), runId, JSON.stringify(metrics), ts, ts);
}

/** T06499/AC-47：列出基线（可按场景/地图/环境/指纹筛选），返回指标快照供“绝对指标/对比”展示。 */
export function listPerformanceBaselines(filter: { scenarioId?: string; mapId?: string; environment?: string; fingerprint?: string }): Array<Record<string, unknown>> {
  const db = getDb();
  const where: string[] = [];
  const args: unknown[] = [];
  if (filter.scenarioId) { where.push('b.scenario_id=?'); args.push(filter.scenarioId); }
  if (filter.mapId) { where.push('s.map_id=?'); args.push(filter.mapId); }
  if (filter.environment) { where.push('b.environment=?'); args.push(filter.environment); }
  if (filter.fingerprint) { where.push('b.fingerprint=?'); args.push(filter.fingerprint); }
  const rows = db.prepare(
    `SELECT b.scenario_id,b.environment,b.fingerprint,b.run_id,b.metrics_json,b.passed_at,b.updated_at,s.name AS scenario_name,s.map_id
     FROM test_performance_baselines b LEFT JOIN test_performance_scenarios s ON s.id=b.scenario_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY b.updated_at DESC`,
  ).all(...args) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    scenarioId: r.scenario_id, scenarioName: r.scenario_name, mapId: r.map_id,
    environment: r.environment, fingerprint: r.fingerprint, runId: r.run_id,
    metrics: parseJson<Record<string, unknown>>(r.metrics_json, {}), passedAt: r.passed_at, updatedAt: r.updated_at,
  }));
}

/** T06499/AC-47：删除基线（同场景+环境+指纹唯一定位）；后续 run 回到 no_baseline，只显示绝对指标。 */
export function deletePerformanceBaseline(scenarioId: string, environment: string, fingerprint: string, actor = 'local'): Record<string, unknown> {
  const db = getDb();
  const row = db.prepare('SELECT * FROM test_performance_baselines WHERE scenario_id=? AND environment=? AND fingerprint=?')
    .get(scenarioId, environment, fingerprint) as Record<string, unknown> | undefined;
  if (!row) throw new TestMetricsError('TEST_404_BASELINE', 404, '基线不存在');
  db.prepare('DELETE FROM test_performance_baselines WHERE scenario_id=? AND environment=? AND fingerprint=?')
    .run(scenarioId, environment, fingerprint);
  writeTestAudit('performance', 'baseline.delete', 'scenario', scenarioId, { environment, fingerprint, runId: row.run_id }, actor);
  return { scenarioId, environment, fingerprint, deleted: true, runId: row.run_id };
}

