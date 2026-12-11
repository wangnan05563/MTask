/**
 * T06494（十一期 M3.7 / PRD §4.14.7、FR-PERF-05、AC-48）：
 * 性能运行报告 pending→ready/failed、失败重试、HTML/JSON/CSV 导出。
 *
 * 失败只改报告状态，不动 run 终态/指标/基线/任务；同 run+format 的 ready 幂等。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import { writeTestAudit } from './TestMapService';
import { emitTestChange } from './TestProtocolService';
import { notifyTestEvent } from './TestNotificationService';
import type { TestType } from '../domain/testEnums';

export class TestReportError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestReportError';
  }
}

const FORMATS = new Set(['html', 'json', 'csv', 'md']);
const TERMINAL = new Set(['passed', 'failed', 'blocked', 'aborted']);
const MIME: Record<string, string> = { html: 'text/html; charset=utf-8', json: 'application/json; charset=utf-8', csv: 'text/csv; charset=utf-8', md: 'text/markdown; charset=utf-8' };

interface ReportRow {
  id: string;
  test_type: string;
  run_id: string;
  scenario_id?: string | null;
  format: string;
  status: string;
  path: string;
  url: string;
  error_code: string;
  error_message: string;
  retry_count: number;
  created_at: string;
  ready_at?: string | null;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value === 'string') { try { return JSON.parse(value) as T; } catch { return fallback; } }
  return (value ?? fallback) as T;
}

function esc(value: unknown): string {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function dataDir(): string {
  return process.env.MTask_DATA_DIR ?? join(__dirname, '..', 'data');
}

function safeId(value: string): string {
  return String(value).replaceAll(/[^a-zA-Z0-9-]/g, '');
}

function loadRun(runId: string, testType: TestType): Record<string, unknown> {
  const run = getDb().prepare('SELECT * FROM test_runs WHERE id=?').get(runId) as Record<string, unknown> | undefined;
  if (!run) throw new TestReportError('TEST_404_RUN', 404, `运行不存在：${runId}`);
  if (String(run.test_type) !== testType) throw new TestReportError('TEST_404_TEST_TYPE_MISMATCH', 404, '运行类型不匹配');
  return run;
}

function loadReport(id: string, testType: TestType): ReportRow {
  const row = getDb().prepare('SELECT * FROM test_run_reports WHERE id=?').get(id) as ReportRow | undefined;
  if (!row) throw new TestReportError('TEST_404_REPORT', 404, `报告不存在：${id}`);
  if (String(row.test_type) !== testType) throw new TestReportError('TEST_404_TEST_TYPE_MISMATCH', 404, '报告类型不匹配');
  return row;
}

/** 报告内容数据：配置快照 + 指标 + 基线 + 阈值 + 回归 + 趋势。 */
function reportData(runId: string): Record<string, unknown> {
  const db = getDb();
  const run = loadRun(runId, 'performance');
  const scenario = run.scenario_id
    ? db.prepare('SELECT * FROM test_performance_scenarios WHERE id=?').get(String(run.scenario_id)) as Record<string, unknown> | undefined
    : undefined;
  const config = scenario ? parseJson(scenario.config_snapshot_json, {}) : {};
  const thresholds = scenario ? parseJson(scenario.thresholds_json, {}) : {};
  const baselineRun = run.baseline_run_id
    ? db.prepare('SELECT id,status,p50_ms,p95_ms,p99_ms,throughput_rps,error_rate,resource_json,requests,failed_requests,ended_at FROM test_runs WHERE id=?').get(String(run.baseline_run_id)) as Record<string, unknown> | undefined
    : undefined;
  const meta = db.prepare('SELECT health,quality_gate_passed FROM test_task_meta WHERE task_id=? AND test_type=?').get(String(run.task_id), 'performance') as { health?: string; quality_gate_passed?: number } | undefined;
  const trend = db.prepare(
    `SELECT id,status,ended_at,p50_ms,p95_ms,p99_ms,throughput_rps,error_rate
     FROM test_runs WHERE test_type='performance' AND scenario_id=? AND environment=? AND fingerprint=?
     ORDER BY COALESCE(ended_at,updated_at) DESC LIMIT 10`,
  ).all(String(run.scenario_id ?? ''), String(run.environment ?? ''), String(run.fingerprint ?? '')) as Array<Record<string, unknown>>;
  return {
    run: {
      id: run.id, taskId: run.task_id, scenarioId: run.scenario_id, scenarioVersion: run.scenario_version,
      status: run.status, environment: run.environment, fingerprint: run.fingerprint, mode: run.mode,
      startedAt: run.started_at, endedAt: run.ended_at, durationMs: run.duration_ms,
      p50: run.p50_ms, p95: run.p95_ms, p99: run.p99_ms, throughputRps: run.throughput_rps,
      errorRate: run.error_rate, requests: run.requests, failedRequests: run.failed_requests,
      resource: parseJson(run.resource_json, {}), metricsAt: run.metrics_at, metricsIncomplete: Number(run.metrics_incomplete ?? 0) === 1,
      summary: run.summary, regressionStatus: run.regression_status, baselineRunId: run.baseline_run_id,
      regression: parseJson(run.regression_json, {}),
      health: meta?.health ?? 'untested', qualityGatePassed: Number(meta?.quality_gate_passed ?? 0) === 1,
    },
    scenario: scenario ? {
      id: scenario.id, name: scenario.name, environment: scenario.environment, loadModel: scenario.load_model,
      concurrency: scenario.concurrency, durationSec: scenario.duration_sec, rampUpSec: scenario.ramp_up_sec,
      thinkTimeMs: scenario.think_time_ms, version: scenario.version, status: scenario.status,
    } : null,
    config, thresholds, baseline: baselineRun ?? null, trend,
  };
}

function renderHtml(data: Record<string, unknown>): string {
  const run = data.run as Record<string, unknown>;
  const baseline = data.baseline as Record<string, unknown> | null;
  const regression = run.regression as Record<string, unknown>;
  const rows = [
    ['状态', run.status], ['环境', run.environment], ['指纹', run.fingerprint], ['场景版本', run.scenarioVersion],
    ['P50 (ms)', run.p50], ['P95 (ms)', run.p95], ['P99 (ms)', run.p99], ['吞吐 (req/s)', run.throughputRps],
    ['错误率', run.errorRate], ['请求数', run.requests], ['失败请求数', run.failedRequests],
    ['最后采样', run.metricsAt], ['指标完整', run.metricsIncomplete ? '否（不可建基线）' : '是'],
    ['回归结论', run.regressionStatus], ['基线 run', run.baselineRunId ?? '尚未建立基线'],
    ['health', run.health], ['质量门', run.qualityGatePassed ? '通过' : '未通过'],
  ];
  const comps = Array.isArray(regression.comparisons) ? regression.comparisons as Array<Record<string, unknown>> : [];
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>性能报告 ${esc(run.id)}</title>
<style>body{font-family:system-ui,"Microsoft YaHei",sans-serif;max-width:960px;margin:32px auto;color:#1f2937;line-height:1.6}h1{font-size:22px}h2{font-size:17px;margin-top:28px;border-left:4px solid #2f6fed;padding-left:8px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #d0d5dd;padding:6px 8px;text-align:left}th{background:#f2f4f7}pre{background:#f8fafc;border:1px solid #e4e7ec;padding:12px;overflow:auto;font-size:12px}.muted{color:#667085}</style>
</head><body><h1>性能运行报告</h1><p class="muted">run ${esc(run.id)} · 生成于 ${esc(new Date().toISOString())}</p>
<h2>运行指标</h2><table><tbody>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v ?? 'N/A')}</td></tr>`).join('')}</tbody></table>
<h2>基线对比与阈值</h2>${comps.length ? `<table><thead><tr><th>指标</th><th>基线</th><th>当前</th><th>阈值</th><th>突破</th></tr></thead><tbody>${comps.map((c) => `<tr><td>${esc(c.metric)}</td><td>${esc(c.baseline)}</td><td>${esc(c.current)}</td><td>${esc(c.limit)}</td><td>${c.breached ? '是' : '否'}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">无基线或指标不完整，未做回归判定。</p>'}
<p class="muted">基线：${esc(baseline ? `${baseline.id} (${String(baseline.ended_at ?? '')})` : '尚未建立基线')}</p>
<h2>场景配置快照</h2><pre>${esc(JSON.stringify(data.config ?? {}, null, 2))}</pre>
<h2>阈值</h2><pre>${esc(JSON.stringify(data.thresholds ?? {}, null, 2))}</pre>
<h2>趋势（最近 10 次）</h2><pre>${esc(JSON.stringify(data.trend ?? [], null, 2))}</pre>
</body></html>`;
}

function renderCsv(data: Record<string, unknown>): string {
  const run = data.run as Record<string, unknown>;
  const baseline = data.baseline as Record<string, unknown> | null;
  const rows: Array<Array<unknown>> = [
    ['metric', 'value'],
    ['runId', run.id], ['status', run.status], ['environment', run.environment], ['fingerprint', run.fingerprint],
    ['p50_ms', run.p50], ['p95_ms', run.p95], ['p99_ms', run.p99], ['throughput_rps', run.throughputRps],
    ['error_rate', run.errorRate], ['requests', run.requests], ['failed_requests', run.failedRequests],
    ['metrics_at', run.metricsAt], ['metrics_incomplete', run.metricsIncomplete],
    ['regression_status', run.regressionStatus], ['baseline_run_id', run.baselineRunId ?? ''],
    ['health', run.health], ['quality_gate_passed', run.qualityGatePassed],
    ['thresholds_json', JSON.stringify(data.thresholds ?? {})], ['scenario_config_json', JSON.stringify(data.config ?? {})],
    ['baseline_p95_ms', baseline?.p95_ms ?? ''], ['baseline_throughput_rps', baseline?.throughput_rps ?? ''],
  ];
  return rows.map((r) => r.map((v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  }).join(',')).join('\n') + '\n';
}

function renderMarkdown(data: Record<string, unknown>): string {
  const run = data.run as Record<string, unknown>;
  return `# 性能运行报告\n\n- run: ${run.id}\n- 状态: ${run.status}\n- 环境: ${run.environment}\n- P50/P95/P99: ${run.p50} / ${run.p95} / ${run.p99} ms\n- 吞吐: ${run.throughputRps} req/s\n- 错误率: ${run.errorRate}\n- 指标完整: ${run.metricsIncomplete ? '否' : '是'}\n- 回归结论: ${run.regressionStatus}\n- 基线 run: ${String(run.baselineRunId ?? '尚未建立基线')}\n\n## 阈值\n\n\`\`\`json\n${JSON.stringify(data.thresholds ?? {}, null, 2)}\n\`\`\`\n`;
}

function render(format: string, data: Record<string, unknown>): string {
  if (format === 'json') return JSON.stringify(data, null, 2);
  if (format === 'csv') return renderCsv(data);
  if (format === 'md') return renderMarkdown(data);
  return renderHtml(data);
}

export function listRunReports(runId: string, testType: TestType): Array<Record<string, unknown>> {
  loadRun(runId, testType);
  return getDb().prepare('SELECT * FROM test_run_reports WHERE run_id=? AND test_type=? ORDER BY created_at DESC').all(runId, testType) as Array<Record<string, unknown>>;
}

/** 创建 pending 报告；同 run+format 已有 pending/ready 幂等返回。 */
export function createRunReport(runId: string, testType: TestType, format = 'html'): { report: Record<string, unknown>; alreadyExists: boolean } {
  if (!FORMATS.has(format)) throw new TestReportError('TEST_422_REPORT_FORMAT', 422, `不支持的报告格式：${format}`);
  const run = loadRun(runId, testType);
  if (!TERMINAL.has(String(run.status))) throw new TestReportError('TEST_422_RUN_NOT_TERMINAL', 422, '仅终态运行可生成报告');
  const db = getDb();
  const existing = db.prepare('SELECT * FROM test_run_reports WHERE run_id=? AND format=? ORDER BY created_at DESC LIMIT 1').get(runId, format) as ReportRow | undefined;
  if (existing) return { report: existing as unknown as Record<string, unknown>, alreadyExists: true };
  const ts = new Date().toISOString();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO test_run_reports (id,test_type,run_id,scenario_id,format,status,metrics_snapshot_json,created_at,updated_at)
     VALUES (?,?,?,?,?,'pending','{}',?,?)`,
  ).run(id, testType, runId, run.scenario_id ?? null, format, ts, ts);
  writeTestAudit(testType, 'report.create', 'report', id, { runId, format }, 'report-service');
  emitTestChange('reports', testType, { kind: 'report', id }, { dimension: 'project', projectId: String(run.project_id ?? '') });
  return { report: db.prepare('SELECT * FROM test_run_reports WHERE id=?').get(id) as unknown as Record<string, unknown>, alreadyExists: false };
}

/** 生成/失败注入：失败只改报告状态，保留 run 指标与终态。 */
export function generateRunReport(id: string, opts: { fail?: boolean; actor?: string } = {}): Record<string, unknown> {
  const db = getDb();
  const report = loadReport(id, 'performance');
  const runProject = db.prepare('SELECT project_id FROM test_runs WHERE id=?').get(report.run_id) as { project_id?: string } | undefined;
  const refreshEvent = () => emitTestChange('reports', 'performance', { kind: 'report', id }, { dimension: 'project', projectId: String(runProject?.project_id ?? '') });
  // T06506（AC-50）：报告 ready/failed 带 testType + 项目维度深链通知。
  const notifyReport = (kind: 'test.report.ready' | 'test.report.failed', body: string) => {
    if (!runProject?.project_id) return;
    notifyTestEvent({
      kind,
      testType: 'performance',
      entityId: id,
      projectId: runProject.project_id,
      title: kind === 'test.report.ready' ? `性能报告已就绪 · ${report.format.toUpperCase()}` : `性能报告生成失败 · ${report.format.toUpperCase()}`,
      body,
      deepLink: `/test-runs/${encodeURIComponent(report.run_id)}?testType=performance&reportId=${encodeURIComponent(id)}&dimension=project&projectId=${encodeURIComponent(runProject.project_id)}`,
      severity: kind === 'test.report.ready' ? 'info' : 'danger',
    });
  };
  if (report.status === 'ready') return report as unknown as Record<string, unknown>;
  if (opts.fail) {
    const ts = new Date().toISOString();
    db.prepare("UPDATE test_run_reports SET status='failed', error_code=?, error_message=?, updated_at=? WHERE id=?")
      .run('TEST_500_REPORT_GENERATION', '报告生成失败（注入）', ts, id);
    writeTestAudit('performance', 'report.failed', 'report', id, { runId: report.run_id }, opts.actor ?? 'report-service');
    refreshEvent();
    notifyReport('test.report.failed', '报告生成失败（注入），可在运行详情重试');
    return db.prepare('SELECT * FROM test_run_reports WHERE id=?').get(id) as unknown as Record<string, unknown>;
  }
  try {
    const data = reportData(report.run_id);
    const content = render(report.format, data);
    const dir = join(dataDir(), 'test-reports', safeId(report.run_id));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${safeId(report.id)}.${report.format}`);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, file);
    const ts = new Date().toISOString();
    db.prepare(
      `UPDATE test_run_reports SET status='ready', path=?, url=?, error_code='', error_message='', metrics_snapshot_json=?, ready_at=?, updated_at=? WHERE id=?`,
    ).run(file, `/api/test/reports/${encodeURIComponent(id)}/download`, JSON.stringify(data.run), ts, ts, id);
    writeTestAudit('performance', 'report.generate', 'report', id, { runId: report.run_id, format: report.format, bytes: content.length }, opts.actor ?? 'report-service');
    refreshEvent();
    notifyReport('test.report.ready', `${report.format.toUpperCase()} 报告可下载`);
  } catch (e) {
    const ts = new Date().toISOString();
    const code = (e as { code?: string }).code ?? 'TEST_500_REPORT_GENERATION';
    const msg = e instanceof Error ? e.message : String(e);
    db.prepare("UPDATE test_run_reports SET status='failed', error_code=?, error_message=?, updated_at=? WHERE id=?")
      .run(code, msg, ts, id);
    writeTestAudit('performance', 'report.failed', 'report', id, { runId: report.run_id, error: msg }, opts.actor ?? 'report-service');
    refreshEvent();
    notifyReport('test.report.failed', msg.slice(0, 200));
  }
  return db.prepare('SELECT * FROM test_run_reports WHERE id=?').get(id) as unknown as Record<string, unknown>;
}

/** 重试：failed→pending 重新生成；ready/pending 幂等直返。 */
export function retryRunReport(id: string, testType: TestType, actor = 'local'): Record<string, unknown> {
  const report = loadReport(id, testType);
  if (report.status === 'ready' || report.status === 'pending') return report as unknown as Record<string, unknown>;
  const ts = new Date().toISOString();
  getDb().prepare("UPDATE test_run_reports SET status='pending', retry_count=retry_count+1, error_code='', error_message='', updated_at=? WHERE id=?")
    .run(ts, id);
  writeTestAudit(testType, 'report.retry', 'report', id, { runId: report.run_id, retryCount: report.retry_count + 1 }, actor);
  return generateRunReport(id, { actor });
}

/** 终态性能 run 自动建 html 报告（已有则跳过），并异步生成。 */
export function queueAutomaticReport(runId: string, testType: TestType): void {
  if (testType !== 'performance') return;
  const run = getDb().prepare('SELECT status FROM test_runs WHERE id=?').get(runId) as { status?: string } | undefined;
  if (!run || !TERMINAL.has(String(run.status ?? ''))) return;
  const created = createRunReport(runId, 'performance', 'html');
  if (!created.alreadyExists) setTimeout(() => { try { generateRunReport(String(created.report.id)); } catch { /* 失败状态已落库 */ } }, 20);
}

/**
 * T06505（P2/AC-48）：按 run + 格式一键导出。
 * 已有 ready 直接导出；缺失同步创建并生成；failed 提示重试；导出写 `report.export` 审计（真实操作者）。
 */
export function exportRunReportBundle(
  runId: string,
  testType: TestType,
  format: string,
  actor = 'local',
  actorType: 'user' | 'agent' | 'system' = 'user',
): { content: string; mime: string; fileName: string; report: Record<string, unknown> } {
  const fmt = String(format || 'html').toLowerCase();
  if (!new Set(['html', 'json', 'csv']).has(fmt)) throw new TestReportError('TEST_422_REPORT_FORMAT', 422, `不支持的报告导出格式：${format}（仅 html|json|csv）`);
  if (testType !== 'performance') throw new TestReportError('TEST_409_TEST_TYPE_MISMATCH', 409, '性能报告仅适用于 performance 运行');
  loadRun(runId, testType);
  const db = getDb();
  let report = db.prepare(
    `SELECT * FROM test_run_reports WHERE run_id=? AND test_type=? AND format=? AND status='ready' ORDER BY created_at DESC LIMIT 1`,
  ).get(runId, testType, fmt) as ReportRow | undefined;
  if (!report) {
    const created = createRunReport(runId, testType, fmt);
    report = created.report as unknown as ReportRow;
  }
  if (report.status === 'failed') throw new TestReportError('TEST_409_REPORT_FAILED', 409, `报告生成失败：${report.error_message || '请重试'}`);
  if (report.status !== 'ready') {
    generateRunReport(report.id, { actor });
    report = loadReport(report.id, testType);
  }
  if (report.status !== 'ready') throw new TestReportError('TEST_409_REPORT_NOT_READY', 409, `报告未就绪：${report.status}`);
  const out = getRunReport(report.id, testType);
  auditReportExport(report.id, testType, actor, actorType);
  return {
    content: out.content,
    mime: out.mime,
    fileName: `test-report-${safeId(runId).slice(0, 8)}.${fmt}`,
    report: report as unknown as Record<string, unknown>,
  };
}

export function getRunReport(id: string, testType: TestType): { report: Record<string, unknown>; content: string; mime: string; fileName: string } {
  const report = loadReport(id, testType);
  if (report.status !== 'ready' || !report.path || !existsSync(report.path)) {
    throw new TestReportError('TEST_409_REPORT_NOT_READY', 409, `报告未就绪：${report.status}`);
  }
  const content = readFileSync(report.path, 'utf8');
  const ext = report.format;
  return {
    report: report as unknown as Record<string, unknown>,
    content,
    mime: MIME[ext] ?? 'application/octet-stream',
    fileName: `test-report-${safeId(report.run_id).slice(0, 8)}-${safeId(report.id).slice(0, 8)}.${ext}`,
  };
}

/** 导出时写审计（AC-48：P2 导出鉴权审计）。 */
export function auditReportExport(id: string, testType: TestType, actor: string, actorType: 'user' | 'agent' | 'system' = 'user'): void {
  const report = loadReport(id, testType);
  writeTestAudit(testType, 'report.export', 'report', id, { runId: report.run_id, format: report.format }, actor, actorType);
}
