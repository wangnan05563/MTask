import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { getDb } from '../db/connection';
import { evaluatePerfGate, type PerfGateResult } from './PerfGateService';
import { perfErrorHint, perfErrorSpec } from './PerfErrors';
import { readPerfConfig } from './PerfConfigService';
import { assertPerfNoPlaintext } from './PerfTokenService';

/**
 * T06647（PRD §6.6 FR-6.1~6.6 / AC-23）：
 * 结果四块（总览 / 关键端点 / 全端点表 / 结论声明）+ 门禁 + 分组折叠 + 资源峰值 + 基线对比 + 报告导出。
 *
 * 一切数值都从 perf_runs / perf_endpoints 读，前端不再二次计算；报告与卡片读同一份视图，
 * 避免「页面一个数、导出另一个数」。导出落项目 workspace/output/results。
 */

export type PerfReportFormat = 'md' | 'csv' | 'json';

export interface PerfRunOverview {
  id: string;
  projectId: string;
  taskId: string | null;
  linkedTaskId: string | null;
  /** T06656（FR-8.6）：脚本 phases[].node_code 显式关联的测试节点；null=未联动。 */
  nodeCode: string | null;
  mode: string;
  scenario: string;
  targetBaseUrl: string;
  jmxPath: string;
  jmxSha256: string;
  threads: number;
  rampSec: number;
  durationSec: number;
  status: string;
  stage: string;
  stageIdx: number;
  startedAt: string | null;
  finishedAt: string | null;
  samples: number;
  errRateAssert: number;
  errRateHttp: number;
  errRateDefect: number;
  rateLimitHits: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  avgMs: number;
  tpsAvg: number;
  gateResult: string;
  baselineRunId: string | null;
  comparable: boolean | null;
  reportPath: string | null;
  samplePath: string | null;
  resourceCsv: string | null;
  createdAt: string;
}

export interface PerfEndpointView {
  label: string;
  method: string;
  path: string;
  group: string;
  samples: number;
  errHttp: number;
  errAssert: number;
  errDefect: number;
  errRateHttp: number;
  errRateAssert: number;
  errRateDefect: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  avgMs: number;
  codes: Record<string, number>;
}

export interface PerfEndpointGroupView {
  name: string;
  endpoints: PerfEndpointView[];
  /** FR-6.2：前两组非空默认展开。 */
  defaultOpen: boolean;
}

export interface PerfResourcePeaks {
  available: boolean;
  rssMb: number | null;
  privateMb: number | null;
  cpuPct: number | null;
  samples: number;
  maxRssMb: number | null;
  warn: boolean;
  message: string;
}

export interface PerfBaselineRow {
  key: string;
  label: string;
  unit: '%' | 'ms' | 'req/s';
  baseline: number;
  current: number;
  changePct: number | null;
}

export interface PerfBaselineView {
  runId: string;
  comparable: boolean;
  missingInCurrent: string[];
  missingInBaseline: string[];
  note: string;
  rows: PerfBaselineRow[];
}

export interface PerfFailureView {
  code: string;
  title: string;
  message: string;
  hint: string;
  action: string;
  stage: string;
  severity: 'error' | 'warn';
}

export interface PerfAbortView {
  requestedAt: string | null;
  confirmedAt: string | null;
  sandboxStarted: boolean;
  processReclaimed: boolean;
  processPids: number[];
}

export interface PerfConclusionView {
  mode: string;
  modeLabel: string;
  /** T06656：测试地图节点 code；显示为「性能体检」数据源，不写 test_runs。 */
  nodeCode: string | null;
  jmxSha256: string;
  configHash: string;
  samplePath: string | null;
  reportPath: string | null;
  /** FR-6.6：卡片展示用相对路径（项目 workspace 内），桌面端用 reportPath 绝对路径打开。 */
  reportRelativePath: string | null;
  diskWarning: string;
  baselineNote: string;
  /** T06650 / AC-06：失败/中止轮次不提供下载，避免把污染数据当结论。 */
  downloadAllowed: boolean;
  downloadBlockedReason: string;
}

export interface PerfRunResultView {
  run: PerfRunOverview;
  /** T06650：失败轮次的错误码 + 可执行提示；非失败轮次为 null。 */
  failure: PerfFailureView | null;
  /** T06651：中止请求/确认与定向回收证据。 */
  abort: PerfAbortView;
  gate: PerfGateResult;
  overview: {
    samples: number;
    errRateAssertPct: number;
    errRateHttpPct: number;
    errRateDefectPct: number;
    rateLimitPct: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    avgMs: number;
    tpsAvg: number;
  };
  groups: PerfEndpointGroupView[];
  endpoints: PerfEndpointView[];
  /** ② 关键端点：配置未指定时按「真实缺陷率 + HTTP 错误率」Top 5 兜底，并明确标注来源。 */
  keyEndpoints: PerfEndpointView[];
  keyEndpointsSource: 'config' | 'fallback';
  resource: PerfResourcePeaks;
  baseline: PerfBaselineView | null;
  conclusion: PerfConclusionView;
}

export class PerfReportError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly hint = '') {
    super(message);
    this.name = 'PerfReportError';
  }
}

interface RunRow {
  id: string; project_id: string; task_id: string | null; linked_task_id: string | null;
  /** T06656：脚本显式映射的测试节点 code；旧库由 ensurePerfSchema 自动补列。 */
  node_code: string | null;
  mode: string; scenario: string; target_base_url: string; jmx_path: string; jmx_sha256: string;
  sandbox_enabled: number; sandbox_port: number | null;
  threads: number; ramp_sec: number; duration_sec: number; status: string; stage: string; stage_idx: number;
  started_at: string | null; finished_at: string | null; samples: number | null;
  err_rate_assert: number | null; err_rate_http: number | null; err_rate_defect: number | null;
  rate_limit_hits: number | null; p50_ms: number | null; p95_ms: number | null; p99_ms: number | null;
  avg_ms: number | null; tps_avg: number | null; gate_result: string | null; baseline_run_id: string | null;
  /** T06650：失败信息列（旧库由 ensurePerfSchema 自动补）。 */
  error_code: string | null; error_message: string | null; error_hint: string | null; error_stage: string | null;
  abort_requested_at: string | null; abort_confirmed_at: string | null;
  abort_process_reclaimed: number | null; abort_process_pids: string | null;
  gate_err_pct: number | null; gate_p95_ms: number | null;
  comparable: number | null; report_path: string | null; sample_path: string | null; resource_csv: string | null;
  config_snapshot: string; created_at: string;
}

interface EndpointRow {
  label: string; method: string | null; path: string | null; group_name: string | null;
  samples: number; err_http: number; err_assert: number; err_defect: number;
  p50_ms: number | null; p95_ms: number | null; p99_ms: number | null; avg_ms: number | null; codes_json: string | null;
}

const DEFAULT_GROUPS: Array<{ name: string; patterns: string[] }> = [
  { name: '重计算读', patterns: ['/report', '/export', '/dbadmin', '/ai/usage'] },
  { name: 'AI 导出', patterns: ['/prompt', '/to-task', '/to-prompt', '/to-req', '/ai/'] },
];

function pct(value: number | null): number {
  return Number(((value ?? 0) * 100).toFixed(2));
}

function num(value: number | null): number {
  return Number((value ?? 0));
}

function groupFor(endpoint: Pick<EndpointRow, 'label' | 'path' | 'group_name'>): string {
  if (endpoint.group_name && endpoint.group_name.trim()) return endpoint.group_name.trim();
  const text = `${endpoint.path ?? ''} ${endpoint.label}`;
  for (const group of DEFAULT_GROUPS) {
    if (group.patterns.some((p) => text.includes(p))) return group.name;
  }
  return '其它';
}

function endpointView(row: EndpointRow): PerfEndpointView {
  const samples = Number(row.samples) || 0;
  let codes: Record<string, number> = {};
  try { codes = row.codes_json ? JSON.parse(row.codes_json) as Record<string, number> : {}; } catch { codes = {}; }
  return {
    label: row.label,
    method: row.method ?? '',
    path: row.path ?? '',
    group: groupFor(row),
    samples,
    errHttp: Number(row.err_http) || 0,
    errAssert: Number(row.err_assert) || 0,
    errDefect: Number(row.err_defect) || 0,
    errRateHttp: pct(samples ? (Number(row.err_http) || 0) / samples : 0),
    errRateAssert: pct(samples ? (Number(row.err_assert) || 0) / samples : 0),
    errRateDefect: pct(samples ? (Number(row.err_defect) || 0) / samples : 0),
    p50Ms: num(row.p50_ms), p95Ms: num(row.p95_ms), p99Ms: num(row.p99_ms), avgMs: num(row.avg_ms),
    codes,
  };
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') { if (quoted && line[i + 1] === '"') { cur += '"'; i += 1; } else quoted = !quoted; }
    else if (ch === ',' && !quoted) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** FR-6.3：sidecar CSV 取峰值；文件缺失如实返回 available=false，不编造。 */
export function parseResourcePeaks(csvPath: string | null, maxRssMb: number | null): PerfResourcePeaks {
  const base: PerfResourcePeaks = { available: false, rssMb: null, privateMb: null, cpuPct: null, samples: 0, maxRssMb, warn: false, message: '' };
  if (!csvPath || !existsSync(csvPath)) return { ...base, message: '未启用资源监控 sidecar 或未找到 CSV' };
  const lines = readFileSync(csvPath, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { ...base, message: '资源监控 CSV 为空' };
  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const idx = (name: string) => header.findIndex((h) => h.includes(name));
  const iRss = idx('rss');
  const iPrivate = idx('private');
  const iCpu = idx('cpu');
  if (iRss < 0 && iPrivate < 0 && iCpu < 0) return { ...base, message: '资源监控 CSV 缺少 rss/private/cpu 列' };
  let rss: number | null = null;
  let priv: number | null = null;
  let cpu: number | null = null;
  let count = 0;
  for (const line of lines.slice(1)) {
    const cols = splitCsvLine(line);
    const r = iRss >= 0 ? Number(cols[iRss]) : NaN;
    const p = iPrivate >= 0 ? Number(cols[iPrivate]) : NaN;
    const c = iCpu >= 0 ? Number(cols[iCpu]) : NaN;
    if (Number.isFinite(r)) rss = rss === null ? r : Math.max(rss, r);
    if (Number.isFinite(p)) priv = priv === null ? p : Math.max(priv, p);
    if (Number.isFinite(c)) cpu = cpu === null ? c : Math.max(cpu, c);
    count += 1;
  }
  const warn = maxRssMb !== null && rss !== null && rss > maxRssMb;
  return {
    available: true, rssMb: rss, privateMb: priv, cpuPct: cpu, samples: count, maxRssMb, warn,
    message: warn
      ? `RSS 峰值 ${rss}MB 超过 max_rss_mb ${maxRssMb}MB，逼近 -Xmx 堆上限，建议降低线程档或抬高 -Xmx`
      : maxRssMb !== null && rss !== null
        ? `RSS 峰值 ${rss}MB，max_rss_mb ${maxRssMb}MB（未超限）`
        : '',
  };
}

function compareRow(key: string, label: string, unit: PerfBaselineRow['unit'], baseline: number, current: number): PerfBaselineRow {
  const changePct = baseline === 0 ? null : Number((((current - baseline) / baseline) * 100).toFixed(2));
  return { key, label, unit, baseline, current, changePct };
}

/** FR-6.4 / AC-19 / AC-20：基线三列表 + 端点集合可比性。 */
export function buildBaselineView(current: RunRow, baseline: RunRow | undefined, currentEndpoints: EndpointRow[], baselineEndpoints: EndpointRow[]): PerfBaselineView | null {
  if (!baseline) return null;
  const currSet = new Set(currentEndpoints.map((e) => e.label));
  const baseSet = new Set(baselineEndpoints.map((e) => e.label));
  const missingInCurrent = [...baseSet].filter((x) => !currSet.has(x));
  const missingInBaseline = [...currSet].filter((x) => !baseSet.has(x));
  const comparable = missingInCurrent.length === 0 && missingInBaseline.length === 0;
  const note = comparable
    ? 'apple-to-apple：两端点集合一致'
    : `非 apple-to-apple：基线多 ${missingInCurrent.length} 个当前已消失端点、当前多 ${missingInBaseline.length} 个基线未覆盖端点`;
  return {
    runId: baseline.id,
    comparable,
    missingInCurrent,
    missingInBaseline,
    note,
    rows: [
      compareRow('tpsAvg', 'TPS', 'req/s', num(baseline.tps_avg), num(current.tps_avg)),
      compareRow('avgMs', '平均 RT', 'ms', num(baseline.avg_ms), num(current.avg_ms)),
      compareRow('p50Ms', 'P50', 'ms', num(baseline.p50_ms), num(current.p50_ms)),
      compareRow('p95Ms', 'P95', 'ms', num(baseline.p95_ms), num(current.p95_ms)),
      compareRow('p99Ms', 'P99', 'ms', num(baseline.p99_ms), num(current.p99_ms)),
      compareRow('errHttpPct', 'HTTP 错误率', '%', pct(baseline.err_rate_http), pct(current.err_rate_http)),
      compareRow('errDefectPct', '真实缺陷率', '%', pct(baseline.err_rate_defect), pct(current.err_rate_defect)),
    ],
  };
}

function projectWorkspace(projectId: string): string {
  const db = getDb();
  const row = db.prepare(`SELECT workspace_path FROM projects WHERE id = ?`).get(projectId) as { workspace_path?: string } | undefined;
  return (row?.workspace_path ?? '').trim();
}

function displayReportPath(projectId: string, stored: string | null): { absolute: string | null; relativePath: string | null } {
  if (!stored) return { absolute: null, relativePath: null };
  if (!isAbsolute(stored)) return { absolute: null, relativePath: stored };
  const workspace = projectWorkspace(projectId);
  if (workspace && stored.startsWith(resolve(workspace))) {
    return { absolute: stored, relativePath: relative(workspace, stored).replace(/\\/g, '/') };
  }
  return { absolute: stored, relativePath: stored.replace(/\\/g, '/') };
}

function failureOf(run: RunRow): PerfFailureView | null {
  if (run.status !== 'failed') return null;
  const code = String(run.error_code ?? '').trim() || 'PERF_RUN_FAILED';
  const spec = perfErrorSpec(code);
  return {
    code,
    title: spec.title,
    message: String(run.error_message ?? '').trim() || '压测失败',
    hint: String(run.error_hint ?? '').trim() || perfErrorHint(code),
    action: spec.action ?? '查看阶段日志',
    stage: String(run.error_stage ?? run.stage ?? '').trim(),
    severity: spec.severity,
  };
}

function abortViewOf(run: RunRow): PerfAbortView {
  let pids: number[] = [];
  try {
    const parsed = run.abort_process_pids ? JSON.parse(run.abort_process_pids) as unknown : [];
    if (Array.isArray(parsed)) pids = parsed.filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p > 0);
  } catch { pids = []; }
  const sandboxStarted = Boolean(run.sandbox_enabled) && Number(run.stage_idx) >= 2 && !(run.status === 'failed' && run.stage === 'sandbox');
  return {
    requestedAt: run.abort_requested_at ?? null,
    confirmedAt: run.abort_confirmed_at ?? null,
    sandboxStarted,
    processReclaimed: run.abort_process_reclaimed === 1,
    processPids: pids,
  };
}

export function buildResultView(runId: string): PerfRunResultView {
  const db = getDb();
  const run = db.prepare(`SELECT * FROM perf_runs WHERE id = ? AND deleted_at IS NULL`).get(runId) as RunRow | undefined;
  if (!run) throw new PerfReportError(404, 'PERF_404_RUN', '压测运行不存在', '请检查 runId');
  if (['queued', 'running'].includes(run.status)) {
    throw new PerfReportError(409, 'PERF_409_NOT_FINISHED', '压测尚未结束，暂无结果', '等待阶段⑦报告完成后再查看');
  }
  const rows = db.prepare(`SELECT * FROM perf_endpoints WHERE run_id = ? ORDER BY label`).all(runId) as EndpointRow[];
  const endpoints = rows.map(endpointView).sort((a, b) => (b.errRateDefect + b.errRateHttp) - (a.errRateDefect + a.errRateHttp));

  const groupsMap = new Map<string, PerfEndpointView[]>();
  for (const ep of endpoints) {
    const list = groupsMap.get(ep.group) ?? [];
    list.push(ep);
    groupsMap.set(ep.group, list);
  }
  const groupOrder = ['重计算读', 'AI 导出', '其它'];
  const groupNames = [...groupsMap.keys()].sort((a, b) => {
    const ia = groupOrder.indexOf(a);
    const ib = groupOrder.indexOf(b);
    return (ia >= 0 ? ia : 99) - (ib >= 0 ? ib : 99);
  });
  let opened = 0;
  const groups: PerfEndpointGroupView[] = groupNames.map((name) => {
    const nonEmpty = (groupsMap.get(name) ?? []).length > 0;
    const defaultOpen = nonEmpty && opened < 2;
    if (defaultOpen) opened += 1;
    return { name, endpoints: groupsMap.get(name) ?? [], defaultOpen };
  });

  const gate = evaluatePerfGate(
    { defectPct: pct(run.err_rate_defect), p95Ms: num(run.p95_ms) },
    { defectPct: run.gate_err_pct, p95Ms: run.gate_p95_ms },
  );

  const configPath = readPerfConfig(run.project_id).path;
  let maxRssMb: number | null = 600;
  if (existsSync(configPath)) {
    const m = readFileSync(configPath, 'utf8').match(/^\s*max_rss_mb\s*:\s*(\d+)/m);
    if (m) maxRssMb = Number(m[1]);
  }
  const resource = parseResourcePeaks(run.resource_csv, maxRssMb);

  let baselineRow: RunRow | undefined;
  let baselineEndpoints: EndpointRow[] = [];
  if (run.baseline_run_id) {
    baselineRow = db.prepare(`SELECT * FROM perf_runs WHERE id = ? AND deleted_at IS NULL`).get(run.baseline_run_id) as RunRow | undefined;
    if (baselineRow) baselineEndpoints = db.prepare(`SELECT * FROM perf_endpoints WHERE run_id = ?`).all(run.baseline_run_id) as EndpointRow[];
  }
  const baseline = buildBaselineView(run, baselineRow, rows, baselineEndpoints);

  const configHash = createHash('sha256').update(run.config_snapshot ?? '{}').digest('hex').slice(0, 12);
  const reportLocation = displayReportPath(run.project_id, run.report_path ?? null);
  const failure = failureOf(run);
  const abort = abortViewOf(run);
  const downloadAllowed = !['failed', 'aborted'].includes(run.status);
  const downloadBlockedReason = downloadAllowed
    ? ''
    : failure
      ? `${failure.code}：${failure.message}`
      : '本轮已中止，未产出可复核的完整结论；不提供报告下载。';
  const conclusion: PerfConclusionView = {
    mode: run.mode,
    modeLabel: run.mode === 'python_replay' ? '回放（非原生）' : '原生 JMeter',
    nodeCode: run.node_code ?? null,
    jmxSha256: run.jmx_sha256,
    configHash,
    samplePath: run.sample_path,
    reportPath: reportLocation.absolute,
    reportRelativePath: reportLocation.relativePath,
    diskWarning: run.sample_path && !existsSync(run.sample_path) ? '样本文件已不在（可能被清理），报告为落库聚合结果' : '',
    baselineNote: baseline?.note ?? '未启用基线对比',
    downloadAllowed,
    downloadBlockedReason,
  };

  return {
    run: {
      id: run.id, projectId: run.project_id, taskId: run.task_id, linkedTaskId: run.linked_task_id,
      nodeCode: run.node_code ?? null,
      mode: run.mode, scenario: run.scenario, targetBaseUrl: run.target_base_url,
      jmxPath: run.jmx_path, jmxSha256: run.jmx_sha256,
      threads: Number(run.threads), rampSec: Number(run.ramp_sec), durationSec: Number(run.duration_sec),
      status: run.status, stage: run.stage, stageIdx: Number(run.stage_idx),
      startedAt: run.started_at, finishedAt: run.finished_at,
      samples: Number(run.samples ?? 0),
      errRateAssert: Number(run.err_rate_assert ?? 0), errRateHttp: Number(run.err_rate_http ?? 0),
      errRateDefect: Number(run.err_rate_defect ?? 0), rateLimitHits: Number(run.rate_limit_hits ?? 0),
      p50Ms: num(run.p50_ms), p95Ms: num(run.p95_ms), p99Ms: num(run.p99_ms), avgMs: num(run.avg_ms),
      tpsAvg: num(run.tps_avg), gateResult: run.gate_result ?? gate.status,
      baselineRunId: run.baseline_run_id, comparable: run.comparable === null ? null : Boolean(run.comparable),
      reportPath: reportLocation.absolute, samplePath: run.sample_path, resourceCsv: run.resource_csv, createdAt: run.created_at,
    },
    failure,
    abort,
    gate,
    overview: {
      samples: Number(run.samples ?? 0),
      errRateAssertPct: pct(run.err_rate_assert),
      errRateHttpPct: pct(run.err_rate_http),
      errRateDefectPct: pct(run.err_rate_defect),
      rateLimitPct: Number(run.samples ?? 0) > 0 ? Number(((Number(run.rate_limit_hits ?? 0) / Number(run.samples)) * 100).toFixed(2)) : 0,
      p50Ms: num(run.p50_ms), p95Ms: num(run.p95_ms), p99Ms: num(run.p99_ms),
      avgMs: num(run.avg_ms), tpsAvg: num(run.tps_avg),
    },
    groups,
    endpoints,
    keyEndpoints: endpoints.slice(0, 5),
    keyEndpointsSource: 'fallback',
    resource,
    baseline,
    conclusion,
  };
}

/**
 * FR-6.1：run 落库时已算过门禁（gate_result），结果页必须复用该值；
 * 这里只在 run 未存 gate 字段时按当前阈值补算，避免 UI 另起一套判定。
 */
export function resolveGateForView(view: PerfRunResultView, thresholds: { defectPct: number | null; p95Ms: number | null }): PerfGateResult {
  if (view.run.gateResult === 'passed' || view.run.gateResult === 'blocked' || view.run.gateResult === 'not_gated') {
    return view.gate;
  }
  return evaluatePerfGate({ defectPct: view.overview.errRateDefectPct, p95Ms: view.overview.p95Ms }, thresholds);
}

function groupMarkdown(group: PerfEndpointGroupView): string[] {
  const lines = [`### ${group.name}（${group.endpoints.length} 端点）`, '', '| 端点 | 方法 | 路径 | 样本 | 错误率% | P50 | P95 | P99 | 断言失败 |', '|---|---|---|---:|---:|---:|---:|---:|---:|'];
  for (const ep of group.endpoints) {
    lines.push(`| ${ep.label} | ${ep.method} | ${ep.path} | ${ep.samples} | ${ep.errRateHttp} | ${ep.p50Ms} | ${ep.p95Ms} | ${ep.p99Ms} | ${ep.errAssert} |`);
  }
  return lines;
}

/** AC-23：Markdown 必须含四块，数值与结果页同源。 */
export function renderMarkdownReport(view: PerfRunResultView): string {
  const o = view.overview;
  const r = view.run;
  const lines: string[] = [
    `# JMeter 性能测试报告 · ${r.scenario}`,
    '',
    `- runId：\`${r.id}\``,
    `- 目标：${r.targetBaseUrl}`,
    `- 脚本：\`${r.jmxPath}\` · sha \`${r.jmxSha256.slice(0, 12)}\``,
    `- 档位：${r.threads}T / ramp ${r.rampSec}s / ${r.durationSec}s`,
    `- 执行模式：${view.conclusion.modeLabel}`,
    `- 测试节点：${view.conclusion.nodeCode ?? '未关联（phases[] 未配置 node_code）'}`,
    `- 开始/结束：${r.startedAt ?? '—'} → ${r.finishedAt ?? '—'}`,
    `- 门禁：${view.gate.status}（${view.gate.summary}）`,
    '',
    '## ① 总览',
    '',
    `- 请求数：${o.samples}`,
    `- 断言错误率：${o.errRateAssertPct}%`,
    `- HTTP 错误率：${o.errRateHttpPct}%`,
    `- 真实缺陷率：${o.errRateDefectPct}%`,
    `- P50 / P95 / P99：${o.p50Ms}ms / ${o.p95Ms}ms / ${o.p99Ms}ms`,
    `- 平均 RT：${o.avgMs}ms`,
    `- TPS：${o.tpsAvg}/s`,
    `- 429 占比：${o.rateLimitPct}%`,
    `- 执行模式：${view.conclusion.modeLabel}`,
    '',
    '## ② 关键端点',
    '',
    `来源：${view.keyEndpointsSource === 'config' ? '配置 comparison.key_endpoints' : '配置未指定，按真实缺陷率 + HTTP 错误率 Top 5 兜底'}`,
    '',
    '| 端点 | 方法 | 路径 | 样本 | HTTP 错误率% | 真实缺陷率% | P95 |',
    '|---|---|---|---:|---:|---:|---:|',
    ...view.keyEndpoints.map((ep) => `| ${ep.label} | ${ep.method} | ${ep.path} | ${ep.samples} | ${ep.errRateHttp} | ${ep.errRateDefect} | ${ep.p95Ms} |`),
    '',
    ...(view.baseline ? [
      `基线：\`${view.baseline.runId}\` · ${view.baseline.comparable ? 'apple-to-apple' : '非 apple-to-apple'}`,
      '',
      '| 指标 | 基线 | 本轮 | 变化% |',
      '|---|---:|---:|---:|',
      ...view.baseline.rows.map((x) => `| ${x.label} | ${x.baseline}${x.unit} | ${x.current}${x.unit} | ${x.changePct === null ? '—' : `${x.changePct}%`} |`),
    ] : ['未启用基线对比。']),
    '',
    '## ③ 全端点表',
    '',
    ...(view.groups.length ? view.groups.flatMap((g) => [...groupMarkdown(g), '']) : ['无端点聚合数据。']),
    '## ④ 结论声明',
    '',
    `- 模式：${view.conclusion.mode}（${view.conclusion.modeLabel}）`,
    `- 脚本指纹：\`${view.conclusion.jmxSha256}\``,
    `- 配置快照 hash：\`${view.conclusion.configHash}\``,
    `- 样本文件：${view.conclusion.samplePath ?? '—'}`,
    `- 报告文件：${view.conclusion.reportPath ?? '—'}`,
    `- 磁盘告警：${view.conclusion.diskWarning || '无'}`,
    `- 基线可比性：${view.conclusion.baselineNote}`,
    '',
  ];
  return lines.join('\n');
}

/** AC-23：CSV 与全端点表同列、同顺序（按缺陷率+HTTP 错误率降序）。 */
export function renderEndpointsCsv(view: PerfRunResultView): string {
  const header = ['label', 'method', 'path', 'group', 'samples', 'err_http', 'err_assert', 'err_defect', 'err_rate_http_pct', 'p50_ms', 'p95_ms', 'p99_ms', 'avg_ms', 'codes'];
  const rows = view.endpoints.map((ep) => [
    ep.label, ep.method, ep.path, ep.group, String(ep.samples), String(ep.errHttp), String(ep.errAssert),
    String(ep.errDefect), String(ep.errRateHttp), String(ep.p50Ms), String(ep.p95Ms), String(ep.p99Ms),
    String(ep.avgMs), JSON.stringify(ep.codes),
  ]);
  const escape = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [header, ...rows].map((r) => r.map(escape).join(',')).join('\n');
}

export function renderJsonReport(view: PerfRunResultView): string {
  return JSON.stringify(view, null, 2);
}

/** FR-6.5：`perf-<scenario>-<threads>-<yyyyMMddHHmm>.<ext>`。 */
export function reportFileName(run: Pick<PerfRunOverview, 'scenario' | 'threads' | 'createdAt'>, format: PerfReportFormat): string {
  const date = new Date(run.createdAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = Number.isNaN(date.getTime())
    ? '000000000000'
    : `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`;
  const scenario = (run.scenario || 'run').replace(/[^A-Za-z0-9_-]/g, '-');
  return `perf-${scenario}-${run.threads}-${stamp}.${format}`;
}

export interface PerfReportExport {
  filename: string;
  absolutePath: string;
  relativePath: string;
  content: string;
  format: PerfReportFormat;
}

 /** FR-6.6：落项目 workspace/output/results；未绑定 workspace 落数据目录，避免写穿到用户目录。 */
export function exportPerfReport(runId: string, format: PerfReportFormat): PerfReportExport {
  const view = buildResultView(runId);
  if (!view.conclusion.downloadAllowed) {
    throw new PerfReportError(409, 'PERF_409_NO_REPORT', view.conclusion.downloadBlockedReason || '本轮失败，不提供报告下载', perfErrorHint('PERF_409_NO_REPORT'));
  }
  const workspace = projectWorkspace(view.run.projectId);
  const base = workspace || process.env.MTask_DATA_DIR || process.cwd();
  const outputDir = join(base, 'output', 'results');
  mkdirSync(outputDir, { recursive: true });
  const filename = reportFileName(view.run, format);
  const absolutePath = join(outputDir, filename);
  const content = format === 'md' ? renderMarkdownReport(view) : format === 'csv' ? renderEndpointsCsv(view) : renderJsonReport(view);
  // T06653（AC-28）：报告出口最后一刀；命中令牌/未脱敏键直接拒绝落盘。
  assertPerfNoPlaintext(content);
  writeFileSync(absolutePath, content, 'utf8');
  const db = getDb();
  db.prepare(`UPDATE perf_runs SET report_path = ? WHERE id = ?`).run(absolutePath, runId);
  const relativePath = workspace ? relative(workspace, absolutePath).replace(/\\/g, '/') : `output/results/${filename}`;
  return { filename, absolutePath, relativePath, content, format };
}

export function reportBasenameForRun(runId: string): string {
  const row = getDb().prepare(`SELECT report_path FROM perf_runs WHERE id = ?`).get(runId) as { report_path?: string } | undefined;
  return row?.report_path ? basename(row.report_path) : '';
}
