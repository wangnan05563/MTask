import React, { useEffect, useMemo, useState } from 'react';
import { Activity } from 'lucide-react';
import { api, type PerfMetricFrame } from '../api/client';
import { PerfErrorNotice, type PerfErrorLike } from './PerfErrorNotice';
import { PILL } from '../ui/primitives';

/**
 * T06646（PRD §6.5 FR-5.1~5.7 / AC-09）：实时指标与曲线图。
 *
 * 口径：
 * - TPS = 最近 5s 窗口完成请求数 / 5（服务端 PerfAggregator 聚合，前端不再二次计算）；
 * - P95 与报告共用同一线性插值实现，前端只展示；
 * - 前端环形缓冲固定 120 点（2 分钟），超出丢弃最旧点；
 * - 活跃线程取服务端帧的 active；样本数取累计 totalSamples；
 * - AC-09 自检：当前 TPS 与「累计样本增量 / 秒」偏差必须 ≤ 5%。
 */

export const LIVE_MAX_POINTS = 120;

export type PerfLivePoint = PerfMetricFrame;

/** 环形缓冲：固定 120 点，超出丢最旧；同 t 只保留最新一帧（重连补发时防重复点）。 */
export function appendLiveFrame(frames: PerfLivePoint[], next: PerfLivePoint, max = LIVE_MAX_POINTS): PerfLivePoint[] {
  if (!Number.isFinite(next.t)) return frames;
  const deduped = frames.length && frames[frames.length - 1].t === next.t ? frames.slice(0, -1) : frames;
  const merged = [...deduped, next];
  return merged.length > max ? merged.slice(merged.length - max) : merged;
}

export interface TpsConsistency {
  checked: boolean;
  ok: boolean;
  tps: number;
  sampleTps: number;
  deviationPct: number;
  detail: string;
}

/**
 * AC-09：取最近 5s 两点（约 5 帧）累计样本差 / 秒，与当前 TPS 比较，容差 5%。
 * 帧不足 5s 或帧时间差 ≤0 时 checked=false（不误报）。
 */
export function tpsWindowConsistency(frames: PerfLivePoint[], windowSec = 5, tolerance = 0.05): TpsConsistency {
  const last = frames[frames.length - 1];
  if (!last) return { checked: false, ok: true, tps: 0, sampleTps: 0, deviationPct: 0, detail: '暂无指标' };
  const target = last.t - windowSec * 1000;
  let base: PerfLivePoint | undefined;
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    if (frames[i].t <= target) { base = frames[i]; break; }
  }
  if (!base || base.t >= last.t || !Number.isFinite(base.totalSamples) || !Number.isFinite(last.totalSamples)) {
    return { checked: false, ok: true, tps: last.tps, sampleTps: 0, deviationPct: 0, detail: '窗口不足 5s，暂不判定' };
  }
  const elapsedSec = (last.t - base.t) / 1000;
  const sampleTps = Math.max(0, last.totalSamples - base.totalSamples) / elapsedSec;
  const denom = Math.max(sampleTps, last.tps, 1e-9);
  const deviation = Math.abs(last.tps - sampleTps) / denom;
  const ok = deviation <= tolerance;
  return {
    checked: true,
    ok,
    tps: last.tps,
    sampleTps,
    deviationPct: deviation * 100,
    detail: ok
      ? `TPS ${last.tps.toFixed(1)} ≈ 样本增量 ${sampleTps.toFixed(1)}/s（偏差 ${(deviation * 100).toFixed(1)}%，≤5%）`
      : `TPS ${last.tps.toFixed(1)} 与样本增量 ${sampleTps.toFixed(1)}/s 偏差 ${(deviation * 100).toFixed(1)}%（>5%）`,
  };
}

/** SVG 折线几何：x 按点序均分，y 按数值线性映射；空数组返回 null。 */
export function chartGeometry(
  frames: PerfLivePoint[],
  key: 'tps' | 'p95Ms',
  width: number,
  height: number,
  pad = 6,
): { points: string; min: number; max: number } | null {
  if (frames.length === 0) return null;
  const values = frames.map((f) => Number(f[key]) || 0);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  const points = values.map((v, i) => {
    const x = frames.length === 1 ? pad + innerW / 2 : pad + (i / (frames.length - 1)) * innerW;
    const y = pad + (1 - (v - min) / span) * innerH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return { points, min, max };
}

function Sparkline({
  title, color, frames, metric, label,
}: {
  readonly title: string;
  readonly color: string;
  readonly frames: PerfLivePoint[];
  readonly metric: 'tps' | 'p95Ms';
  readonly label: (v: number) => string;
}) {
  const width = 240;
  const height = 72;
  const geometry = chartGeometry(frames, metric, width, height);
  return (
    <div data-t06646={`chart-${metric}`} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '5px 7px', background: 'var(--card-bg, #fff)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        <span>{title}</span>
        <span>{frames.length ? label(frames[frames.length - 1][metric]) : '—'}</span>
      </div>
      {geometry ? (
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role="img" aria-label={`${title}曲线`} preserveAspectRatio="none">
          <line x1={6} y1={height - 6} x2={width - 6} y2={height - 6} stroke="var(--border)" strokeWidth={1} />
          <polyline fill="none" stroke={color} strokeWidth={1.6} points={geometry.points} />
          <circle cx={geometry.points.split(' ').at(-1)?.split(',')[0]} cy={geometry.points.split(' ').at(-1)?.split(',')[1]} r={2.4} fill={color} />
          <text x={6} y={11} fontSize={9} fill="var(--text-muted)">{label(geometry.max)}</text>
          <text x={6} y={height - 9} fontSize={9} fill="var(--text-muted)">{label(geometry.min)}</text>
        </svg>
      ) : (
        <div style={{ height, display: 'grid', placeItems: 'center', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>等待首帧</div>
      )}
    </div>
  );
}

function Kpi({ name, value, unit, attr }: { readonly name: string; readonly value: string; readonly unit?: string; readonly attr: string }) {
  return (
    <div data-t06646={attr} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '6px 8px', background: 'var(--card-bg, #fff)' }}>
      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{name}</div>
      <div style={{ fontSize: 'var(--fs-l, 15px)', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
        {value}{unit ? <span style={{ marginLeft: 2, fontSize: 'var(--fs-xs)', fontWeight: 400, color: 'var(--text-muted)' }}>{unit}</span> : null}
      </div>
    </div>
  );
}

export function PerfLiveMetrics({
  runId = null,
  frames: injectedFrames,
}: {
  readonly runId?: string | null;
  /** 测试/上层注入用；不传时按 runId 自行订阅 SSE。 */
  readonly frames?: PerfLivePoint[];
}) {
  const [streaming, setStreaming] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const [failure, setFailure] = useState<PerfErrorLike | null>(null);
  const [ownFrames, setOwnFrames] = useState<PerfLivePoint[]>([]);
  const frames = injectedFrames ?? ownFrames;

  useEffect(() => {
    if (injectedFrames || !runId) return;
    setOwnFrames([]);
    setDisconnected(false);
    setFailure(null);
    setStreaming(true);
    const off = api.openPerfStream(runId, {
      onMetric: (frame) => setOwnFrames((prev) => appendLiveFrame(prev, frame)),
      onDone: () => setStreaming(false),
      onAborted: () => setStreaming(false),
      onError: (payload) => {
        setStreaming(false);
        const p = (payload ?? {}) as { code?: unknown; message?: unknown; hint?: unknown; stage?: unknown };
        setFailure({
          code: String(p.code ?? 'PERF_RUN_FAILED'),
          message: String(p.message ?? '压测失败'),
          hint: typeof p.hint === 'string' ? p.hint : '',
          stage: typeof p.stage === 'string' ? p.stage : '',
          severity: 'error',
        });
      },
      onDisconnect: () => { setDisconnected(true); setStreaming(false); },
    });
    return off;
  }, [runId, injectedFrames]);

  const last = frames[frames.length - 1];
  const consistency = useMemo(() => tpsWindowConsistency(frames), [frames]);
  const totalSamples = last?.totalSamples ?? 0;

  return (
    <div data-t06646="live-metrics" style={{ marginTop: 10, border: '1px solid var(--border)', borderRadius: 10, padding: 9, background: 'var(--panel-bg, #f8fafc)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Activity size={13} aria-hidden="true" />
        <strong style={{ fontSize: 'var(--fs-s)' }}>实时指标</strong>
        <span style={{ ...PILL, fontSize: 'var(--fs-xs)', color: streaming ? '#166534' : 'var(--text-muted)' }}>
          {streaming ? 'SSE 已连接 · 1s/帧' : runId ? (disconnected ? '流已断开' : '未连接') : '等待压测运行'}
        </span>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>5s 滑窗 · 前端保留最近 {LIVE_MAX_POINTS} 点（2 分钟）</span>
      </div>

      {failure && <PerfErrorNotice error={failure} compact />}

      {!last ? (
        <div data-t06646="live-empty" style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          开始压测后展示 TPS / RT / P95 / HTTP 错误率 / 活跃线程 / 样本数；实时曲线每 1 秒追加一点。
        </div>
      ) : (
        <>
          <div style={{ marginTop: 8, display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 6 }}>
            <Kpi name="当前 TPS" value={last.tps.toFixed(1)} attr="kpi-tps" />
            <Kpi name="平均 RT" value={last.avgMs.toFixed(0)} unit="ms" attr="kpi-avg" />
            <Kpi name="P95 RT" value={last.p95Ms.toFixed(0)} unit="ms" attr="kpi-p95" />
            <Kpi name="HTTP 错误率" value={last.httpErrPct.toFixed(2)} unit="%" attr="kpi-http-err" />
            <Kpi name="活跃线程" value={String(last.active)} attr="kpi-active" />
            <Kpi name="样本数（累计）" value={String(totalSamples)} attr="kpi-samples" />
          </div>
          <div style={{ marginTop: 8, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
            <Sparkline title="TPS 曲线" color="#2563eb" frames={frames} metric="tps" label={(v) => `${v.toFixed(1)}/s`} />
            <Sparkline title="P95 曲线" color="#7c3aed" frames={frames} metric="p95Ms" label={(v) => `${v.toFixed(0)}ms`} />
          </div>
          <div data-t06646="tps-consistency" role="status"
            style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: !consistency.checked ? 'var(--text-muted)' : consistency.ok ? '#166534' : '#b91c1c' }}>
            {consistency.checked ? `${consistency.ok ? '✓' : '✕'} AC-09 ${consistency.detail}` : consistency.detail}
          </div>
        </>
      )}
    </div>
  );
}
