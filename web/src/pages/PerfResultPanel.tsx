import React, { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, Download, FolderOpen, RefreshCw } from 'lucide-react';
import { api, type PerfReportEndpoint, type PerfRunResultView } from '../api/client';
import { desktopApi } from '../ui/desktop';
import { saveBlob } from '../utils/download';
import { PILL } from '../ui/primitives';
import { PerfGateBanner } from './PerfGateBanner';
import { PerfErrorNotice } from './PerfErrorNotice';

/**
 * T06647（PRD §6.6 FR-6.1~6.6 / AC-23）：结果四块 + 门禁 + 分组折叠 + 资源峰值 + 基线 + 报告导出。
 *
 * 数据全部来自 `GET /perf/run/:id`（服务端 buildResultView），前端不重算指标；
 * 导出走 `GET /perf/run/:id/report?format=md|csv|json`，落项目 output/results。
 */

function StatusLine({ children, tone = 'muted' }: { readonly children: React.ReactNode; readonly tone?: 'muted' | 'warn' | 'danger' | 'success' }) {
  const color = tone === 'danger' ? '#991b1b' : tone === 'warn' ? '#92400e' : tone === 'success' ? '#166534' : 'var(--text-muted)';
  return <div style={{ fontSize: 'var(--fs-xs)', color }}>{children}</div>;
}

type ResourcePoint = PerfRunResultView['resource']['series'][number];

/**
 * T06858（PRD FR-6.3 / P1 曲线图）：资源 CSV 时序曲线。
 * 纯 SVG，不引图表库；左轴内存 MB（RSS/私有），右轴 CPU %，max_rss_mb 以虚线标出。
 */
function ResourceCurve({ series, maxRssMb }: { readonly series: ResourcePoint[]; readonly maxRssMb: number | null }) {
  if (series.length < 2) return <StatusLine>样本不足，无法绘制资源曲线</StatusLine>;
  const W = 640; const H = 150; const L = 48; const R = 34; const T = 10; const B = 20;
  const iw = W - L - R; const ih = H - T - B;
  const memVals = series.flatMap((p) => [p.rssMb, p.privateMb]).filter((v): v is number => v !== null);
  if (!memVals.length) return <StatusLine>资源 CSV 无内存列，无法绘制曲线</StatusLine>;
  const memMax = Math.max(...memVals, 1) * 1.05;
  const tMin = series[0].t; const tMax = series[series.length - 1].t;
  const tx = (t: number) => L + (tMax === tMin ? 0.5 : (t - tMin) / (tMax - tMin)) * iw;
  const my = (v: number) => T + ih - (v / memMax) * ih;
  const cy = (v: number) => T + ih - (Math.min(v, 100) / 100) * ih;
  const path = (get: (p: ResourcePoint) => number | null, y: (v: number) => number) => {
    const d: string[] = []; let started = false;
    for (const p of series) {
      const v = get(p);
      if (v === null) { started = false; continue; }
      d.push(`${started ? 'L' : 'M'}${tx(p.t).toFixed(1)},${y(v).toFixed(1)}`);
      started = true;
    }
    return d.join(' ');
  };
  const grid = [0, 0.5, 1].map((r) => T + ih * r);
  return (
    <div style={{ marginTop: 4 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="资源曲线：RSS、私有内存与 CPU 时序"
        style={{ width: '100%', maxWidth: W, height: 'auto', display: 'block' }}>
        {grid.map((y, i) => <line key={i} x1={L} y1={y} x2={W - R} y2={y} stroke="var(--border)" strokeDasharray="2 3" />)}
        <text x={4} y={T + 4} fontSize={9} fill="var(--text-muted)">{Math.round(memMax)}MB</text>
        <text x={4} y={T + ih} fontSize={9} fill="var(--text-muted)">0</text>
        <text x={W - R + 4} y={T + 4} fontSize={9} fill="var(--text-muted)">100%</text>
        <text x={W - R + 4} y={T + ih} fontSize={9} fill="var(--text-muted)">0</text>
        {maxRssMb !== null && maxRssMb <= memMax && (
          <line data-t06858="max-rss-line" x1={L} y1={my(maxRssMb)} x2={W - R} y2={my(maxRssMb)}
            stroke="var(--warning)" strokeDasharray="4 3" />
        )}
        <path data-t06858="rss-line" d={path((p) => p.rssMb, my)} fill="none" stroke="var(--accent)" strokeWidth={1.6} />
        <path data-t06858="private-line" d={path((p) => p.privateMb, my)} fill="none" stroke="var(--text-muted)" strokeWidth={1.2} strokeDasharray="3 2" />
        <path data-t06858="cpu-line" d={path((p) => p.cpuPct, cy)} fill="none" stroke="var(--warning)" strokeWidth={1.4} />
      </svg>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        <span><span style={{ color: 'var(--accent)' }}>━</span> RSS</span>
        <span><span style={{ color: 'var(--text-muted)' }}>┅</span> 私有内存</span>
        <span><span style={{ color: 'var(--warning)' }}>━</span> CPU（右轴）</span>
        {maxRssMb !== null && <span>虚线 = max_rss_mb {maxRssMb}MB</span>}
      </div>
    </div>
  );
}

function EndpointTable({ endpoints }: { readonly endpoints: PerfReportEndpoint[] }) {
  if (!endpoints.length) return <StatusLine>无端点数据</StatusLine>;
  return (
    <div style={{ overflowX: 'auto' }}>
      <table data-t06647="endpoint-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-xs)' }}>
        <thead>
          <tr style={{ color: 'var(--text-muted)' }}>
            {['端点', '方法', '路径', '样本', 'HTTP 错误率', '真实缺陷率', 'P50', 'P95', 'P99', '断言失败'].map((h) => (
              <th key={h} style={{ textAlign: h === '端点' || h === '方法' || h === '路径' ? 'left' : 'right', padding: '3px 5px', borderBottom: '1px solid var(--border)' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {endpoints.map((ep) => (
            <tr key={ep.label} data-t06647="endpoint-row">
              <td style={{ padding: '3px 5px' }}>{ep.label}</td>
              <td style={{ padding: '3px 5px' }}>{ep.method || '—'}</td>
              <td style={{ padding: '3px 5px', wordBreak: 'break-all' }}>{ep.path || '—'}</td>
              <td style={{ padding: '3px 5px', textAlign: 'right' }}>{ep.samples}</td>
              <td style={{ padding: '3px 5px', textAlign: 'right' }}>{ep.errRateHttp}%</td>
              <td style={{ padding: '3px 5px', textAlign: 'right', color: ep.errRateDefect > 0 ? '#991b1b' : undefined }}>{ep.errRateDefect}%</td>
              <td style={{ padding: '3px 5px', textAlign: 'right' }}>{ep.p50Ms}</td>
              <td style={{ padding: '3px 5px', textAlign: 'right' }}>{ep.p95Ms}</td>
              <td style={{ padding: '3px 5px', textAlign: 'right' }}>{ep.p99Ms}</td>
              <td style={{ padding: '3px 5px', textAlign: 'right' }}>{ep.errAssert}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OverviewGrid({ view }: { readonly view: PerfRunResultView }) {
  const o = view.overview;
  const items: Array<[string, string, string]> = [
    ['请求数', String(o.samples), 'samples'],
    ['断言错误率', `${o.errRateAssertPct}%`, 'err-assert'],
    ['真实缺陷率', `${o.errRateDefectPct}%`, 'err-defect'],
    ['HTTP 错误率', `${o.errRateHttpPct}%`, 'err-http'],
    ['P50', `${o.p50Ms}ms`, 'p50'],
    ['P95', `${o.p95Ms}ms`, 'p95'],
    ['P99', `${o.p99Ms}ms`, 'p99'],
    ['平均 RT', `${o.avgMs}ms`, 'avg'],
    ['429 占比', `${o.rateLimitPct}%`, 'rate-limit'],
    ['执行模式', view.conclusion.modeLabel, 'mode'],
  ];
  return (
    <div data-t06647="overview" style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 5, marginTop: 6 }}>
      {items.map(([label, value, key]) => (
        <div key={key} data-t06647={`overview-${key}`} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '4px 6px', background: 'var(--card-bg, #fff)' }}>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{label}</div>
          <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
        </div>
      ))}
    </div>
  );
}

export function PerfResultPanel({ runId, initialView = null }: { readonly runId: string | null; readonly initialView?: PerfRunResultView | null }) {
  const [view, setView] = useState<PerfRunResultView | null>(initialView);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState('');
  const revealPath = desktopApi()?.revealPath;

  const load = () => {
    if (!runId) { setView(null); setError(''); return; }
    setError('');
    api.get<PerfRunResultView>(`/perf/run/${encodeURIComponent(runId)}`)
      .then((v) => setView(v))
      .catch((e: unknown) => { setView(null); setError(e instanceof Error ? e.message : String(e)); });
  };

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [runId]);

  const exportReport = async (format: 'md' | 'csv' | 'json') => {
    if (!runId || busy) return;
    setBusy(true); setFlash('');
    try {
      const r = await api.getDownload(`/perf/run/${encodeURIComponent(runId)}/report?format=${format}`);
      saveBlob(r.blob, r.filename);
      setFlash(`已生成 ${r.filename}（${Math.max(1, Math.round(r.blob.size / 1024))}KB）`);
      load();
    } catch (e) {
      setFlash(`导出失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  if (!runId) {
    return (
      <div data-t06647="result-panel" style={{ marginTop: 10, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        压测完成后展示结果四块（总览 / 关键端点 / 全端点 / 结论声明）与报告导出。
      </div>
    );
  }
  if (error) {
    return (
      <div data-t06647="result-panel" role="alert" style={{ marginTop: 10, fontSize: 'var(--fs-xs)', color: '#991b1b', border: '1px solid #fca5a5', background: '#fef2f2', borderRadius: 8, padding: '6px 8px' }}>
        结果读取失败：{error}
        <button type="button" onClick={load} style={{ ...PILL, marginLeft: 8, cursor: 'pointer' }}>重试</button>
      </div>
    );
  }
  if (!view) {
    return <div data-t06647="result-panel" style={{ marginTop: 10, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>结果加载中…</div>;
  }

  return (
    <div data-t06647="result-panel" style={{ marginTop: 10, border: '1px solid var(--border)', borderRadius: 10, padding: 9, background: 'var(--panel-bg, #f8fafc)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 'var(--fs-s)' }}>结果与报告</strong>
        <span style={{ ...PILL, fontSize: 'var(--fs-xs)' }}>{view.run.status} · {view.run.threads}T · {view.run.durationSec}s</span>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{view.run.scenario} · {view.conclusion.modeLabel}</span>
        <span style={{ flex: 1 }} />
        {view.conclusion.downloadAllowed ? (
          <>
            <button type="button" onClick={() => void exportReport('md')} disabled={busy}
              style={{ ...PILL, cursor: busy ? 'wait' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Download size={12} /> 导出 MD
            </button>
            <button type="button" onClick={() => void exportReport('csv')} disabled={busy} style={{ ...PILL, cursor: busy ? 'wait' : 'pointer' }}>导出 CSV</button>
            <button type="button" onClick={() => void exportReport('json')} disabled={busy} style={{ ...PILL, cursor: busy ? 'wait' : 'pointer' }}>导出 JSON</button>
          </>
        ) : (
          <span data-t06650="download-blocked" style={{ fontSize: 'var(--fs-xs)', color: '#991b1b', border: '1px solid #fca5a5', borderRadius: 5, padding: '1px 5px' }}>
            本轮失败/中止，不提供报告下载
          </span>
        )}
        <button type="button" onClick={load} title="重新读取结果" style={{ ...PILL, cursor: 'pointer' }}><RefreshCw size={12} /></button>
      </div>
      {flash && <div data-t06647="export-flash" role="status" style={{ marginTop: 5, fontSize: 'var(--fs-xs)', color: flash.includes('失败') ? '#991b1b' : '#166534' }}>{flash}</div>}

      {view.failure && <PerfErrorNotice error={view.failure} />}
      <PerfGateBanner result={view.gate} />
      <OverviewGrid view={view} />

      {view.run.comparable === false && view.baseline && (
        <div data-t06647="not-comparable" role="alert" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: '#92400e', background: '#fffbeb', border: '1px solid #f59e0b', borderRadius: 6, padding: '4px 7px' }}>
          <AlertTriangle size={12} aria-hidden="true" /> 非 apple-to-apple：{view.baseline.note}
        </div>
      )}

      <section data-t06647="key-endpoints" style={{ marginTop: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-s)' }}>
          <strong>② 关键端点</strong>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            {view.keyEndpointsSource === 'config' ? '配置 comparison.key_endpoints' : '配置未指定，按真实缺陷率 + HTTP 错误率 Top 5 兜底'}
          </span>
        </div>
        <EndpointTable endpoints={view.keyEndpoints} />
      </section>

      {view.baseline && (
        <section data-t06647="baseline" style={{ marginTop: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-s)' }}>
            <strong>基线对比</strong>
            <span style={{ fontSize: 'var(--fs-xs)', color: '#92400e' }}>{view.baseline.runId} · {view.baseline.comparable ? 'apple-to-apple' : '非 apple-to-apple'}</span>
          </div>
          <table data-t06647="baseline-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-xs)', marginTop: 3 }}>
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th style={{ textAlign: 'left', padding: '3px 5px', borderBottom: '1px solid var(--border)' }}>指标</th>
                <th style={{ textAlign: 'right', padding: '3px 5px', borderBottom: '1px solid var(--border)' }}>基线</th>
                <th style={{ textAlign: 'right', padding: '3px 5px', borderBottom: '1px solid var(--border)' }}>本轮</th>
                <th style={{ textAlign: 'right', padding: '3px 5px', borderBottom: '1px solid var(--border)' }}>变化%</th>
              </tr>
            </thead>
            <tbody>
              {view.baseline.rows.map((r) => (
                <tr key={r.key} data-t06647="baseline-row">
                  <td style={{ padding: '3px 5px' }}>{r.label}</td>
                  <td style={{ padding: '3px 5px', textAlign: 'right' }}>{r.baseline}{r.unit}</td>
                  <td style={{ padding: '3px 5px', textAlign: 'right' }}>{r.current}{r.unit}</td>
                  <td style={{ padding: '3px 5px', textAlign: 'right' }}>{r.changePct === null ? '—' : `${r.changePct}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {view.resource.available && (
        <section data-t06647="resource" style={{ marginTop: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-s)' }}>
            <strong>资源峰值</strong>
            {view.resource.warn && <span style={{ ...PILL, fontSize: 'var(--fs-xs)', color: '#92400e', borderColor: '#f59e0b' }}>超过 max_rss_mb</span>}
          </div>
          <div style={{ fontSize: 'var(--fs-xs)', color: view.resource.warn ? '#92400e' : 'var(--text-secondary)', display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 2 }}>
            <span>RSS 峰值 {view.resource.rssMb ?? '—'}MB</span>
            <span>私有内存 {view.resource.privateMb ?? '—'}MB</span>
            <span>CPU 峰值 {view.resource.cpuPct ?? '—'}%</span>
            <span>样本 {view.resource.samples}</span>
            <span>{view.resource.message}</span>
          </div>
          {view.resource.series.length > 1 && (
            <div data-t06858="resource-curve" style={{ marginTop: 6 }}>
              <ResourceCurve series={view.resource.series} maxRssMb={view.resource.maxRssMb} />
            </div>
          )}
        </section>
      )}

      <div data-t06647="groups" style={{ marginTop: 8 }}>
        {view.groups.map((g) => (
          <details key={g.name} data-t06647={`group-${g.name}`} open={g.defaultOpen} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '4px 7px', marginTop: 4, background: 'var(--card-bg, #fff)' }}>
            <summary style={{ cursor: 'pointer', fontSize: 'var(--fs-xs)', display: 'flex', alignItems: 'center', gap: 4 }}>
              <ChevronDown size={12} /> {g.name}（{g.endpoints.length} 端点）
            </summary>
            <EndpointTable endpoints={g.endpoints} />
          </details>
        ))}
        {!view.groups.length && <StatusLine>无端点聚合数据</StatusLine>}
      </div>

      <section data-t06647="conclusion" style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', borderTop: '1px dashed var(--border)', paddingTop: 6 }}>
        <div><strong>④ 结论声明</strong></div>
        <div>测试节点：<span data-t06656="node-code">{view.conclusion.nodeCode ?? '未关联（phases[] 未配置 node_code）'}</span> · 仅作性能体检数据源，不写 test_runs</div>
        <div>模式：{view.conclusion.mode}（{view.conclusion.modeLabel}） · 脚本 sha：{view.conclusion.jmxSha256.slice(0, 12)} · 配置 hash：{view.conclusion.configHash}</div>
        <div>样本文件：<code>{view.conclusion.samplePath ?? '—'}</code></div>
        <div data-t06647="report-path">报告路径：<code>{view.conclusion.reportRelativePath ?? '尚未导出（点上方导出生成）'}</code></div>
        {!view.conclusion.downloadAllowed && <div data-t06650="download-blocked-reason" style={{ color: '#991b1b' }}>不下载报告：{view.conclusion.downloadBlockedReason}</div>}
        <div>基线可比性：{view.conclusion.baselineNote}</div>
        {view.conclusion.diskWarning && <div style={{ color: '#92400e' }}>{view.conclusion.diskWarning}</div>}
        <button type="button" aria-label="打开目录" disabled={!revealPath || !view.conclusion.reportPath}
          title={revealPath ? (view.conclusion.reportPath ? '在文件管理器中定位报告' : '请先导出报告') : '仅桌面端可用'}
          onClick={() => { if (view.conclusion.reportPath) revealPath?.(view.conclusion.reportPath); }}
          style={{ ...PILL, marginTop: 4, cursor: revealPath && view.conclusion.reportPath ? 'pointer' : 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <FolderOpen size={12} /> 打开目录
        </button>
      </section>
    </div>
  );
}
