import React from 'react';
import { AlertTriangle, CheckCircle2, MinusCircle } from 'lucide-react';
import type { PerfGateResult } from '../api/client';

/**
 * T06644（PRD §6.6 FR-6.1 / AC-11 / AC-12）：门禁结论区顶部一条。
 * 通过绿色、未通过红色并逐项列出超限；未设置阈值时中性说明「不门禁」。
 * 卡片徽标直接映射 status：passed / blocked / 不显示。
 */
export function PerfGateBanner({ result }: { readonly result: PerfGateResult | null }) {
  if (!result) return null;
  if (result.status === 'passed') {
    return (
      <div data-t06644="gate-banner" data-gate-status="passed" role="status"
        style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', borderRadius: 8, border: '1px solid #86efac', background: '#f0fdf4', color: '#166534', fontSize: 'var(--fs-xs)' }}>
        <CheckCircle2 size={14} aria-hidden="true" />
        <strong>门禁通过</strong>
        <span>{result.summary}</span>
      </div>
    );
  }
  if (result.status === 'blocked') {
    return (
      <div data-t06644="gate-banner" data-gate-status="blocked" role="alert"
        style={{ padding: '6px 8px', borderRadius: 8, border: '1px solid #fca5a5', background: '#fef2f2', color: '#991b1b', fontSize: 'var(--fs-xs)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <AlertTriangle size={14} aria-hidden="true" />
          <strong>门禁未通过</strong>
          <span>{result.exceeded.length} 项超限</span>
        </div>
        <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
          {result.exceeded.map((x) => (
            <li key={x.key} data-gate-exceeded={x.key}>
              {x.label} {Number(x.actual.toFixed(2))}{x.unit} &gt; 阈值 {Number(x.limit.toFixed(2))}{x.unit}
            </li>
          ))}
        </ul>
        {!result.allowSuccessWriteback && <div style={{ marginTop: 2 }}>本轮不回写成功结论。</div>}
      </div>
    );
  }
  return (
    <div data-t06644="gate-banner" data-gate-status="not_gated" role="status"
      style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-muted)', fontSize: 'var(--fs-xs)' }}>
      <MinusCircle size={14} aria-hidden="true" />
      <span>{result.summary}</span>
    </div>
  );
}
