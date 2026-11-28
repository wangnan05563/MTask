import React from 'react';
import { AlertTriangle } from 'lucide-react';

/**
 * T06645（PRD FR-3.4 / AC 说明）：数据有效性提示。
 *
 * - `min_output_lines` 常显，并说明样本不足会自动重跑一次；
 * - 429 占比 > 0 时首行标「限流污染」——否则用户会把它当成服务性能问题。
 * 放在结论区最前，后续结果块不得抢在它上面。
 */
export interface PerfDataQualityInput {
  samples: number;
  rateLimitHits: number;
  minOutputLines: number;
}

export function rateLimitPct(hits: number, samples: number): number {
  if (!Number.isFinite(hits) || !Number.isFinite(samples) || hits <= 0 || samples <= 0) return 0;
  return (hits / samples) * 100;
}

export function rateLimitLine(input: PerfDataQualityInput): string | null {
  const pct = rateLimitPct(input.rateLimitHits, input.samples);
  if (pct <= 0) return null;
  return `限流污染：429 占比 ${Number(pct.toFixed(2))}%（${input.rateLimitHits}/${input.samples}），结论不作为纯性能结论`;
}

export function PerfDataQualityNotice({ input }: { readonly input: PerfDataQualityInput }) {
  const pct = rateLimitPct(input.rateLimitHits, input.samples);
  return (
    <div data-t06645="data-quality" style={{ display: 'grid', gap: 4, fontSize: 'var(--fs-xs)' }}>
      {pct > 0 && (
        <div data-t06645="rate-limit" role="alert" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', borderRadius: 8, border: '1px solid #fca5a5', background: '#fef2f2', color: '#991b1b' }}>
          <AlertTriangle size={14} aria-hidden="true" />
          <strong>{rateLimitLine(input)}</strong>
        </div>
      )}
      <div data-t06645="sample-quality" style={{ color: 'var(--text-muted)' }}>
        样本 {input.samples} 条 · min_output_lines {input.minOutputLines} 条；样本不足将自动重跑一次，仍不足才判 `PERF_SAMPLE_LOW`。
      </div>
    </div>
  );
}
