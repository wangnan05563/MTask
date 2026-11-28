/**
 * T06644（PRD §6.3 FR-3.3 / §6.6 FR-6.1）：压测门禁判定。
 *
 * 门禁只看「真实缺陷率」与 P95，不用断言错误率/HTTP 错误率兜底——断言口径会把
 * 预期 4xx 混进缺陷，导致同一份结果在两套口径下给出相反结论。阈值留空即不门禁；
 * 未通过的结论必须列出每一项超限，且禁止再回写“成功”结论。
 */

export interface PerfGateThresholds {
  /** 真实缺陷率上限（%）；null = 不门禁 */
  defectPct: number | null;
  /** P95 上限（ms）；null = 不门禁 */
  p95Ms: number | null;
}

export interface PerfGateMetrics {
  defectPct: number;
  p95Ms: number;
}

export type PerfGateMetricKey = 'defectPct' | 'p95Ms';

export interface PerfGateExceeded {
  key: PerfGateMetricKey;
  label: string;
  actual: number;
  limit: number;
  unit: '%' | 'ms';
}

export type PerfGateStatus = 'passed' | 'blocked' | 'not_gated';

export interface PerfGateResult {
  status: PerfGateStatus;
  passed: boolean;
  blocked: boolean;
  exceeded: PerfGateExceeded[];
  summary: string;
  /** 未通过时不得回写「成功」结论；未门禁视为不阻断。 */
  allowSuccessWriteback: boolean;
}

export class PerfGateError extends Error {
  constructor(readonly kind: string, message: string) {
    super(message);
    this.name = 'PerfGateError';
  }
}

function validThreshold(value: number | null, max: number): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value) || value < 0 || value > max) return null;
  return value;
}

function text(value: number, unit: '%' | 'ms'): string {
  return `${Number(value.toFixed(2))}${unit}`;
}

/** 纯判定函数：报告结论与卡片徽标共用同一份，不在 UI 侧再算一遍。 */
export function evaluatePerfGate(metrics: PerfGateMetrics, thresholds: PerfGateThresholds): PerfGateResult {
  if (!Number.isFinite(metrics.defectPct) || metrics.defectPct < 0) {
    throw new PerfGateError('PERF_GATE_METRIC', '真实缺陷率必须是非负数');
  }
  if (!Number.isFinite(metrics.p95Ms) || metrics.p95Ms < 0) {
    throw new PerfGateError('PERF_GATE_METRIC', 'P95 必须是非负数');
  }
  const errLimit = validThreshold(thresholds.defectPct, 100);
  const p95Limit = validThreshold(thresholds.p95Ms, 3_600_000);
  const exceeded: PerfGateExceeded[] = [];
  if (errLimit !== null && metrics.defectPct > errLimit) {
    exceeded.push({ key: 'defectPct', label: '真实缺陷率', actual: metrics.defectPct, limit: errLimit, unit: '%' });
  }
  if (p95Limit !== null && metrics.p95Ms > p95Limit) {
    exceeded.push({ key: 'p95Ms', label: 'P95', actual: metrics.p95Ms, limit: p95Limit, unit: 'ms' });
  }
  if (errLimit === null && p95Limit === null) {
    return { status: 'not_gated', passed: true, blocked: false, exceeded: [], summary: '未设置门禁阈值，不做通过/未通过判定', allowSuccessWriteback: true };
  }
  if (exceeded.length) {
    const parts = exceeded.map((x) => `${x.label} ${text(x.actual, x.unit)} > ${text(x.limit, x.unit)}`);
    return { status: 'blocked', passed: false, blocked: true, exceeded, summary: `门禁未通过：${parts.join('；')}`, allowSuccessWriteback: false };
  }
  const limits = [
    errLimit !== null ? `真实缺陷率 ${text(metrics.defectPct, '%')} ≤ ${text(errLimit, '%')}` : '',
    p95Limit !== null ? `P95 ${text(metrics.p95Ms, 'ms')} ≤ ${text(p95Limit, 'ms')}` : '',
  ].filter(Boolean).join(' · ');
  return { status: 'passed', passed: true, blocked: false, exceeded: [], summary: `门禁通过：${limits}`, allowSuccessWriteback: true };
}
