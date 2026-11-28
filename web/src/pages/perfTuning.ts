/** T06656（FR-3.5 / FR-3.6）：JMeter 发起控件的纯参数构造，独立成模块便于门禁与复用。 */

export interface BaselineChoice {
  enabled: boolean;
  runId: string;
}

export const NO_BASELINE: BaselineChoice = { enabled: false, runId: '' };

export interface ResourceChoice {
  enabled: boolean;
  interval: string;
  maxRss: string;
}

export const DEFAULT_RESOURCE: ResourceChoice = { enabled: false, interval: '3', maxRss: '600' };

export interface PerfTuningPayload {
  baselineRunId: string | null;
  resourceMonitor: { enabled: boolean; sampleIntervalSec?: number; maxRssMb?: number };
}

/**
 * 基线必须选一条历史 run；资源监控参数只在本轮生效，非法值回落到安全默认。
 * 不把 UI 字符串直接塞进请求体，避免后端收到 NaN/0/超界值。
 */
export function buildPerfTuningPayload(baseline: BaselineChoice, resource: ResourceChoice): PerfTuningPayload {
  const interval = Number(resource.interval);
  const maxRss = Number(resource.maxRss);
  return {
    baselineRunId: baseline.enabled && baseline.runId.trim() ? baseline.runId.trim() : null,
    resourceMonitor: resource.enabled
      ? {
        enabled: true,
        sampleIntervalSec: Number.isFinite(interval) && interval >= 1 && interval <= 60 ? interval : Number(DEFAULT_RESOURCE.interval),
        maxRssMb: Number.isFinite(maxRss) && maxRss >= 1 && maxRss <= 10000 ? maxRss : Number(DEFAULT_RESOURCE.maxRss),
      }
      : { enabled: false },
  };
}
