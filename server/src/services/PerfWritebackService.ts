import { createHash } from 'node:crypto';
import { getDb } from '../db/connection';
import { TaskService } from './TaskService';
import { assertPerfProjectMutable } from './PerfArchiveService'; // T06655：沉淀/归档项目只读，不可再回写

/**
 * T06640（PRD §6.8 FR-8.1/8.2/8.3 / AC-22）：性能缺陷回写。
 *
 * 只回写真实缺陷口径命中的端点（默认 000 / 405 / 5xx），标题与正文带 runId、
 * 样本路径、断言/HTTP/缺陷三口径；单次超过上限合并为 1 条汇总单；
 * run 由任务发起时，结论摘要追加到该任务「验证」段，不覆盖既有内容。
 * 7 天内同脚本 + 同端点 + 同码分布不重复建单（任务描述内隐藏指纹标记）。
 */

export interface PerfWritebackOptions {
  codes?: string[];
  max?: number;
  now?: Date;
}

export interface PerfWritebackResult {
  runId: string;
  created: Array<{ taskId: string; taskNo: string | null; title: string }>;
  skippedDedupe: Array<{ label: string; taskId: string; taskNo: string | null }>;
  candidates: number;
  summary: boolean;
  linkedTaskId: string | null;
  taskResultUpdated: boolean;
  message: string;
}

interface RunRow {
  id: string;
  project_id: string;
  task_id: string | null;
  linked_task_id: string | null;
  jmx_sha256: string;
  sample_path: string | null;
  report_path: string | null;
  status: string;
  archived: number;
  gate_result: string | null;
  err_rate_assert: number | null;
  err_rate_http: number | null;
  err_rate_defect: number | null;
  p95_ms: number | null;
  samples: number | null;
  scenario: string;
  created_at: string;
}

interface EndpointRow {
  label: string;
  method: string | null;
  path: string | null;
  samples: number;
  err_http: number;
  err_assert: number;
  err_defect: number;
  p95_ms: number | null;
  codes_json: string | null;
}

export class PerfWritebackError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly hint?: string) {
    super(message);
    this.name = 'PerfWritebackError';
  }
}

function fail(status: number, code: string, message: string, hint?: string): never {
  throw new PerfWritebackError(status, code, message, hint);
}

function normCodes(raw: unknown): string[] {
  const values = Array.isArray(raw) ? raw : ['000', '405', '5xx'];
  const cleaned = values.map((v) => String(v).trim().toLowerCase()).filter(Boolean);
  return cleaned.length ? cleaned : ['000', '405', '5xx'];
}

function codeMatches(code: string, rules: string[]): boolean {
  const c = String(code ?? '').trim();
  for (const rule of rules) {
    if (rule.endsWith('xx')) {
      if (c.startsWith(rule.slice(0, -2))) return true;
    } else if (rule === c) return true;
  }
  return false;
}

function parseCodes(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [String(k), Number(v) || 0]));
  } catch { return {}; }
}

interface Candidate {
  endpoint: EndpointRow;
  matchedCodes: Record<string, number>;
  matched: number;
}

function candidatesOf(endpoints: EndpointRow[], rules: string[]): Candidate[] {
  return endpoints.map((endpoint) => {
    const codes = parseCodes(endpoint.codes_json);
    const matchedCodes = Object.fromEntries(Object.entries(codes).filter(([code]) => codeMatches(code, rules)));
    const matched = Object.values(matchedCodes).reduce((a, b) => a + b, 0);
    return { endpoint, matchedCodes, matched };
  }).filter((c) => c.matched > 0)
    .sort((a, b) => b.matched - a.matched);
}

function ratePct(n: number, total: number): string {
  if (!total) return '0%';
  return `${(100 * n / total).toFixed(1)}%`;
}

function codeDistribution(codes: Record<string, number>, total: number): string {
  return Object.entries(codes).sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([code, n]) => `${code}×${n}(${ratePct(n, total)})`).join(' / ') || '无';
}

function fingerprint(run: RunRow, c: Candidate): string {
  const codes = Object.keys(c.matchedCodes).sort((a, b) => a.localeCompare(b)).join(',');
  return createHash('sha256').update(`${run.project_id}|${run.jmx_sha256}|${c.endpoint.label}|${c.endpoint.method ?? ''}|${c.endpoint.path ?? ''}|${codes}`).digest('hex').slice(0, 16);
}

function dedupeTask(projectId: string, fp: string, now: Date): { id: string; task_no: string | null } | null {
  const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const marker = `[perf-fp:${fp}]`;
  const row = getDb().prepare(`SELECT id, task_no FROM tasks
    WHERE project_id = ? AND created_at >= ? AND archived = 0 AND description LIKE ?
    ORDER BY created_at DESC LIMIT 1`)
    .get(projectId, cutoff, `%${marker}%`) as { id: string; task_no: string | null } | undefined;
  return row ?? null;
}

function titleOf(c: Candidate): string {
  const method = (c.endpoint.method ?? '').toUpperCase() || 'HTTP';
  const path = c.endpoint.path || c.endpoint.label;
  return `【性能】${method} ${path} · ${codeDistribution(c.matchedCodes, c.endpoint.samples)}`;
}

function descriptionOf(run: RunRow, c: Candidate, fp: string, now: Date): string {
  const total = c.endpoint.samples;
  const body = [
    `来源：性能压测 run ${run.id}`,
    `深链：report?card=jmeter-perf&runId=${run.id}`,
    `样本路径：${run.sample_path ?? '（本轮未落样本文件）'}`,
    `脚本：${run.scenario} · sha256 ${run.jmx_sha256}`,
    `端点：${c.endpoint.label} · ${(c.endpoint.method ?? '').toUpperCase()} ${c.endpoint.path ?? ''}`,
    `码分布：${codeDistribution(c.matchedCodes, total)}`,
    `三口径（同一批 ${total} 样本，禁止合并）：`,
    `- 断言错误率：${ratePct(c.endpoint.err_assert, total)}`,
    `- HTTP 错误率：${ratePct(c.endpoint.err_http, total)}`,
    `- 真实缺陷率：${ratePct(c.endpoint.err_defect, total)}`,
    `门禁：${run.gate_result ?? '未配置'} · 本轮 P95 ${run.p95_ms == null ? '—' : `${run.p95_ms} ms`}`,
    `样本数：${run.samples ?? total}`,
    `检测时间：${now.toISOString()}`,
    `[perf-fp:${fp}]`,
  ];
  return body.join('\n');
}

function summaryDescription(run: RunRow, candidates: Candidate[], now: Date, fpHash: string): string {
  const total = candidates.reduce((a, c) => a + c.endpoint.samples, 0);
  const lines = [
    `性能压测 run ${run.id} 共 ${candidates.length} 个端点命中缺陷阈值。`,
    `深链：report?card=jmeter-perf&runId=${run.id}`,
    `样本路径：${run.sample_path ?? '（本轮未落样本文件）'}`,
    `脚本指纹：${run.jmx_sha256}`,
    `本轮 P95：${run.p95_ms == null ? '—' : `${run.p95_ms} ms`}；真实缺陷率：${run.err_rate_defect == null ? '—' : `${(run.err_rate_defect * 100).toFixed(2)}%`}`,
    '',
    'Top 5 端点：',
    ...candidates.slice(0, 5).map((c, i) => {
      const method = (c.endpoint.method ?? '').toUpperCase() || 'HTTP';
      return `${i + 1}. ${method} ${c.endpoint.path || c.endpoint.label} · ${codeDistribution(c.matchedCodes, c.endpoint.samples)} · 样本 ${c.endpoint.samples}`;
    }),
    '',
    `[perf-fp:summary:${fpHash}]`,
  ];
  return lines.join('\n');
}

function appendTaskVerification(run: RunRow): boolean {
  if (!run.task_id) return false;
  const task = TaskService.getById(run.task_id);
  if (!task) return false;
  const marker = `<!-- perf-run:${run.id} -->`;
  if ((task.handle_result ?? '').includes(marker)) return false;
  const verification = [
    marker,
    '',
    '### 验证（性能压测）',
    `- runId：${run.id}`,
    `- 门禁：${run.gate_result ?? '未配置'}`,
    `- 真实缺陷率：${run.err_rate_defect == null ? '—' : `${(run.err_rate_defect * 100).toFixed(2)}%`}；P95：${run.p95_ms == null ? '—' : `${run.p95_ms} ms`}`,
    `- 报告：${run.report_path ?? '（未生成）'}`,
  ].join('\n');
  TaskService.update(task.id, { handle_result: `${(task.handle_result ?? '').trimEnd()}${task.handle_result ? '\n\n' : ''}${verification}`, handleResultWriteKind: 'system' });
  return true;
}

export function writebackPerfRun(runId: string, opts: PerfWritebackOptions = {}): PerfWritebackResult {
  const id = String(runId ?? '').trim();
  if (!id) fail(400, 'PERF_400_RUN_ID', 'runId 不能为空');
  const db = getDb();
  const run = db.prepare(`SELECT id, project_id, task_id, linked_task_id, jmx_sha256, sample_path, report_path,
    status, archived, gate_result, err_rate_assert, err_rate_http, err_rate_defect, p95_ms, samples, scenario, created_at
    FROM perf_runs WHERE id = ?`).get(id) as RunRow | undefined;
  if (!run) fail(404, 'PERF_404_RUN', '压测运行不存在');
  assertPerfProjectMutable(run.project_id); // T06655：项目已沉淀/归档时只读
  if (run.archived) fail(409, 'PERF_409_ARCHIVED', '该 run 已归档，只读不可回写');
  if (!['passed', 'failed', 'blocked', 'aborted'].includes(run.status)) {
    fail(409, 'PERF_409_RUN_ACTIVE', `run 当前状态 ${run.status}，结束后才能回写`);
  }
  const endpoints = db.prepare(`SELECT label, method, path, samples, err_http, err_assert, err_defect, p95_ms, codes_json
    FROM perf_endpoints WHERE run_id = ?`).all(id) as EndpointRow[];
  if (!endpoints.length) fail(409, 'PERF_409_NO_ENDPOINTS', '本轮没有端点聚合数据', '请等待聚合阶段完成后再回写');

  const rules = normCodes(opts.codes);
  const max = Math.min(500, Math.max(1, Math.floor(Number(opts.max ?? 50) || 50)));
  const now = opts.now ?? new Date();
  const candidates = candidatesOf(endpoints, rules);
  const created: PerfWritebackResult['created'] = [];
  const skippedDedupe: PerfWritebackResult['skippedDedupe'] = [];

  if (!candidates.length) {
    return {
      runId: id, created, skippedDedupe, candidates: 0, summary: false,
      linkedTaskId: run.linked_task_id, taskResultUpdated: appendTaskVerification(run),
      message: '没有命中缺陷阈值的端点，未建待办',
    };
  }

  const createFor = (title: string, description: string) => TaskService.create({
    projectId: run.project_id,
    title,
    description,
    priority: 'high',
    status: 'todo',
    derived_from: (run.task_id ? TaskService.getById(run.task_id)?.task_no : null) ?? run.task_id ?? run.project_id,
  });

  if (candidates.length > max) {
    const fpHash = createHash('sha256').update(`${run.project_id}|${run.jmx_sha256}|${candidates.length}`).digest('hex').slice(0, 16);
    const existing = dedupeTask(run.project_id, `summary:${fpHash}`, now);
    if (existing) {
      skippedDedupe.push({ label: 'summary', taskId: existing.id, taskNo: existing.task_no });
    } else {
      const task = createFor(`【性能】本轮 ${candidates.length} 个端点异常`, summaryDescription(run, candidates, now, fpHash));
      created.push({ taskId: task.id, taskNo: task.task_no, title: task.title });
      if (!run.linked_task_id) db.prepare('UPDATE perf_runs SET linked_task_id = ? WHERE id = ?').run(task.id, id);
    }
  } else {
    for (const c of candidates) {
      const fp = fingerprint(run, c);
      const existing = dedupeTask(run.project_id, fp, now);
      if (existing) {
        skippedDedupe.push({ label: c.endpoint.label, taskId: existing.id, taskNo: existing.task_no });
        continue;
      }
      const task = createFor(titleOf(c), descriptionOf(run, c, fp, now));
      created.push({ taskId: task.id, taskNo: task.task_no, title: task.title });
      if (!run.linked_task_id) db.prepare('UPDATE perf_runs SET linked_task_id = ? WHERE id = ?').run(task.id, id);
    }
  }

  const linked = created[0]?.taskId ?? run.linked_task_id ?? skippedDedupe[0]?.taskId ?? null;
  if (linked && run.linked_task_id !== linked) db.prepare('UPDATE perf_runs SET linked_task_id = ? WHERE id = ?').run(linked, id);
  const taskResultUpdated = appendTaskVerification(run);

  return {
    runId: id, created, skippedDedupe, candidates: candidates.length, summary: candidates.length > max,
    linkedTaskId: linked, taskResultUpdated,
    message: created.length
      ? `已创建 ${created.length} 条性能待办${skippedDedupe.length ? `，跳过 ${skippedDedupe.length} 条 7 天内重复` : ''}`
      : `命中 ${candidates.length} 个端点，但 7 天内均已建单，未重复创建`,
  };
}
