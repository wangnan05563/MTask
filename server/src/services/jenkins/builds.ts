import { randomUUID } from 'node:crypto';
import { getDb } from '../../db/connection.js';
import { JenkinsApiError, JenkinsClient } from './client.js';
import { assertJenkinsReady, recordJenkinsAudit } from '../jenkinsSettings.js';
import { getJobRowById, JenkinsJobValidationError, jobDto, type JobRow } from './jobs.js';

/**
 * T06690~T06696（十一期 PRD-Jenkins CI/CD 集成 §5.2 / FR-8~FR-10）：
 * 构建触发、状态轮询、阶段三源降级、日志尾 500 行与脱敏、审计、中止。
 *
 * 事实来源是本地 `jenkins_builds`；Jenkins 只在触发/轮询/日志/中止时被访问。
 * 列表与详情不依赖 Jenkins，Jenkins 不可达时仍能看历史。
 */

export type BuildStatus = 'idle' | 'queue' | 'running' | 'success' | 'failure' | 'aborted' | 'unknown';
export type StageSource = 'wfapi' | 'blueocean' | 'log';
export type StageState = 'pending' | 'running' | 'success' | 'failure' | 'aborted' | 'skipped' | 'unknown';

export interface BuildStage {
  name: string;
  status: StageState;
  startedAt?: string;
  durationMs?: number;
}

export interface BuildRow {
  id: string;
  job_id: string;
  queue_id: string | null;
  build_number: number | null;
  status: BuildStatus;
  stage_source: StageSource;
  params_json: string;
  stages_json: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  log_text: string;
  error_code: string | null;
  error_message: string | null;
  error_hint: string | null;
  abort_requested_at: string | null;
  abort_confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BuildDto {
  id: string;
  jobId: string;
  queueId: string | null;
  buildNumber: number | null;
  status: BuildStatus;
  stageSource: StageSource;
  params: Record<string, unknown>;
  stages: BuildStage[];
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  logTail: string;
  logLineCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  errorHint: string | null;
  abortRequestedAt: string | null;
  abortConfirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export class JenkinsBuildError extends Error {
  readonly code: string;
  readonly hint: string;
  constructor(code: string, message: string, hint = '') {
    super(message);
    this.name = 'JenkinsBuildError';
    this.code = code;
    this.hint = hint;
  }
}

function nowIso(): string { return new Date().toISOString(); }
function parseJson<T>(text: string, fallback: T): T {
  try { return JSON.parse(text) as T; } catch { return fallback; }
}
function intOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

const STAGE_STATUS: Record<string, StageState> = {
  SUCCESS: 'success', FAILED: 'failure', FAILURE: 'failure', ABORTED: 'aborted',
  IN_PROGRESS: 'running', RUNNING: 'running', PAUSED_PENDING_INPUT: 'running',
  NOT_EXECUTED: 'skipped', SKIPPED: 'skipped', QUEUED: 'pending', UNKNOWN: 'unknown',
};

function mapStages(raw: unknown, source: StageSource): BuildStage[] {
  const list = Array.isArray(raw) ? raw : [];
  const stages: BuildStage[] = [];
  for (const item of list as Array<Record<string, unknown>>) {
    const name = String(item.name ?? item.displayName ?? '').trim();
    if (!name) continue;
    const status = STAGE_STATUS[String(item.status ?? item.result ?? '').toUpperCase()] ?? 'unknown';
    const startedAt = typeof item.startTimeMillis === 'number' ? new Date(item.startTimeMillis).toISOString()
      : (typeof item.startTime === 'string' ? item.startTime : undefined);
    const durationMs = intOrNull(item.durationMillis) ?? intOrNull(item.durationInMillis) ?? undefined;
    stages.push({ name, status, startedAt, durationMs });
  }
  return source === 'log' ? list.map((name) => ({ name: String(name), status: 'unknown' as const })) : stages;
}

/** T06692：wfapi → blueocean → 日志三段式降级；每段失败不阻断，最终至少能给出 source。 */
async function resolveStages(client: JenkinsClient, jobName: string, buildNumber: number, logText?: string): Promise<{ stages: BuildStage[]; source: StageSource }> {
  try {
    const wf = await client.getWorkflowStages(jobName, buildNumber) as { stages?: unknown };
    const stages = mapStages(wf?.stages, 'wfapi');
    if (stages.length > 0) return { stages, source: 'wfapi' };
  } catch { /* 无 workflow-api 插件，降级 */ }
  try {
    const blue = await client.getBlueOceanStages(jobName, buildNumber);
    const stages = mapStages(blue, 'blueocean');
    if (stages.length > 0) return { stages, source: 'blueocean' };
  } catch { /* 无 Blue Ocean，降级 */ }
  const logTextFinal = logText ?? await client.getBuildLog(jobName, buildNumber)
    .then((r) => r.text).catch(() => '');
  const names = [...logTextFinal.matchAll(/\[Pipeline\] \{ \(([^)]+)\)/g)].map((m) => m[1]?.trim() ?? '').filter(Boolean);
  return { stages: mapStages(names, 'log'), source: 'log' };
}

/** T06694：日志脱敏（Token/密码/Authorization/Bearer 等）并只保留尾 500 行。 */
export function sanitizeBuildLog(raw: string, keepLines = 500): { text: string; redacted: number } {
  let redacted = 0;
  const patterns: Array<[RegExp, string]> = [
    [/(Authorization\s*:\s*Basic\s+)[A-Za-z0-9+/=._-]+/gi, '$1***'],
    [/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***'],
    [/((?:api[_-]?token|access[_-]?token|token|password|passwd|secret|client[_-]?secret|access[_-]?key)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1***'],
    [/((?:^|\s)--(?:token|password|secret)[=\s]+)[^\s]+/gi, '$1***'],
  ];
  let text = (raw ?? '').replace(/\r\n/g, '\n');
  for (const [re, replacement] of patterns) {
    text = text.replace(re, (...args: unknown[]) => {
      redacted += 1;
      return String(args[0]).replace(/(=\s*|:\s*)(.*)$/s, (_m, sep: string) => `${sep}***`);
    });
  }
  const lines = text.split('\n');
  const tail = lines.length > keepLines ? lines.slice(-keepLines) : lines;
  return { text: tail.join('\n'), redacted };
}

function rowToDto(row: BuildRow): BuildDto {
  return {
    id: row.id,
    jobId: row.job_id,
    queueId: row.queue_id,
    buildNumber: row.build_number,
    status: row.status,
    stageSource: row.stage_source,
    params: parseJson(row.params_json, {}),
    stages: parseJson<BuildStage[]>(row.stages_json, []),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    logTail: row.log_text,
    logLineCount: row.log_text ? row.log_text.split('\n').length : 0,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    errorHint: row.error_hint,
    abortRequestedAt: row.abort_requested_at,
    abortConfirmedAt: row.abort_confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function readBuild(id: string): BuildRow | null {
  return (getDb().prepare(`SELECT * FROM jenkins_builds WHERE id = ?`).get(id) as BuildRow | undefined) ?? null;
}

function updateBuild(id: string, patch: Partial<BuildRow>): void {
  const entries = Object.entries(patch);
  if (entries.length === 0) return;
  const sets = entries.map(([k]) => `${k} = ?`).join(', ');
  getDb().prepare(`UPDATE jenkins_builds SET ${sets}, updated_at = ? WHERE id = ?`)
    .run(...entries.map(([, v]) => v), nowIso(), id);
}

function setJobStatus(jobId: string, status: BuildStatus, buildId?: string): void {
  getDb().prepare(`UPDATE jenkins_jobs SET status = ?, last_build_id = COALESCE(?, last_build_id), updated_at = ? WHERE id = ?`)
    .run(status, buildId ?? null, nowIso(), jobId);
}

function getJobRowOrThrow(jobId: string): JobRow {
  const row = getJobRowById(jobId);
  if (!row) throw new JenkinsJobValidationError('JOB_NOT_FOUND', 'Job 不存在或已删除');
  return row;
}

/** T06691：触发构建。参数来自 Job 配置；每次构建独立 queue/build 记录。 */
export async function triggerBuild(jobId: string, overrides: { gitBranch?: string; environment?: string } = {}): Promise<BuildDto> {
  const job = getJobRowOrThrow(jobId);
  if (job.status === 'queue' || job.status === 'running') {
    throw new JenkinsBuildError('BUILD_ALREADY_RUNNING', '该 Job 正在排队或构建中，请等待结束或先中止', '同一 Job 不并发触发，避免部署互相覆盖');
  }
  const conn = assertJenkinsReady();
  const client = new JenkinsClient(conn);
  const stages = parseJson<Record<string, boolean>>(job.stages_json, {});
  const params: Record<string, string | boolean> = {
    GIT_BRANCH: overrides.gitBranch?.trim() || job.branch,
    DEPLOY_ENVIRONMENT: overrides.environment?.trim() || job.environment,
    FORCE_OVERWRITE: false,
  };
  for (const [key, enabled] of Object.entries(stages)) {
    const skipKey = `SKIP_${key.replace(/^code$/, 'CODE_PULL').replace(/^maven$/, 'MAVEN_BUILD').replace(/^sonar$/, 'SONAR')
      .replace(/^backup$/, 'BACKUP').replace(/^upload$/, 'UPLOAD').replace(/^config$/, 'CONFIG_REPLACE')
      .replace(/^redis$/, 'REDIS').replace(/^zk$/, 'ZOOKEEPER').replace(/^serve$/, 'BEMP_SERVED')}`;
    params[skipKey] = !enabled;
  }
  const { queueUrl } = await client.buildWithParameters(job.job_full_name, params);
  const queueMatch = queueUrl?.match(/\/queue\/item\/(\d+)/);
  const queueId = queueMatch?.[1] ?? null;
  const timestamp = nowIso();
  const id = randomUUID();
  getDb().prepare(`INSERT INTO jenkins_builds (id, job_id, queue_id, build_number, status, stage_source, params_json,
    stages_json, started_at, finished_at, duration_ms, log_text, created_at, updated_at)
    VALUES (?, ?, ?, NULL, 'queue', 'wfapi', ?, '[]', NULL, NULL, NULL, '', ?, ?)`).run(
    id, jobId, queueId, JSON.stringify(params), timestamp, timestamp,
  );
  setJobStatus(jobId, 'queue', id);
  recordJenkinsAudit('build.trigger', job.job_full_name, {
    buildId: id, queueId, branch: params.GIT_BRANCH, environment: params.DEPLOY_ENVIRONMENT,
    params: Object.keys(params),
  });
  return rowToDto(readBuild(id) as BuildRow);
}

/** T06691/T06692：轮询一次（幂等；队列→构建号→终态）。 */
export async function pollBuild(buildId: string): Promise<BuildDto> {
  const row = readBuild(buildId);
  if (!row) throw new JenkinsBuildError('BUILD_NOT_FOUND', '构建记录不存在');
  if (['success', 'failure', 'aborted', 'unknown'].includes(row.status) && row.log_text) return rowToDto(row);
  const job = getJobRowById(row.job_id);
  if (!job) throw new JenkinsBuildError('JOB_NOT_FOUND', '关联 Job 不存在');
  const conn = assertJenkinsReady();
  const client = new JenkinsClient(conn);
  let buildNumber = row.build_number;
  let queueId = row.queue_id;
  let status: BuildStatus = row.status;

  if (!buildNumber && queueId) {
    try {
      const q = await client.getQueueItem(queueId);
      if (q.cancelled) {
        status = 'aborted';
        updateBuild(row.id, {
          status, finished_at: nowIso(), error_code: 'JENKINS_QUEUE_CANCELLED',
          error_message: '排队项已被取消', error_hint: '重新触发构建即可',
        });
        setJobStatus(job.id, status, row.id);
        return rowToDto(readBuild(row.id) as BuildRow);
      }
      if (q.executable?.number) {
        buildNumber = q.executable.number;
        status = 'running';
        updateBuild(row.id, { build_number: buildNumber, status, started_at: row.started_at ?? nowIso() });
      } else {
        return rowToDto(row);
      }
    } catch (e) {
      if (e instanceof JenkinsApiError && e.code === 'JENKINS_HTTP' && e.status === 404) {
        // 队列项 404：可能已丢失，标记 unknown 让用户重试，不无限转圈
        updateBuild(row.id, { status: 'unknown', finished_at: nowIso(), error_code: 'JENKINS_QUEUE_LOST', error_message: 'Jenkins 队列项不存在', error_hint: '请重新触发构建' });
        setJobStatus(job.id, 'unknown', row.id);
        return rowToDto(readBuild(row.id) as BuildRow);
      }
      throw e;
    }
  }

  if (buildNumber) {
    const raw = await client.getBuild(job.job_full_name, buildNumber);
    const building = raw.building === true;
    const result = String(raw.result ?? '').toUpperCase();
    const mapped: BuildStatus = building || !result ? 'running'
      : result === 'SUCCESS' ? 'success' : result === 'ABORTED' ? 'aborted'
        : (result === 'FAILURE' || result === 'UNSTABLE') ? 'failure' : 'unknown';
    const startedAt = typeof raw.timestamp === 'number' ? new Date(raw.timestamp).toISOString() : row.started_at;
    let stages = parseJson<BuildStage[]>(row.stages_json, []);
    let stageSource = row.stage_source;
    if (mapped === 'running' || stages.length === 0) {
      const resolved = await resolveStages(client, job.job_full_name, buildNumber);
      stages = resolved.stages;
      stageSource = resolved.source;
    }
    updateBuild(row.id, {
      build_number: buildNumber, status: mapped,
      started_at: startedAt, duration_ms: intOrNull(raw.duration),
      finished_at: mapped === 'running' ? null : nowIso(),
      stages_json: JSON.stringify(stages), stage_source: stageSource,
    });
    setJobStatus(job.id, mapped, row.id);
    return rowToDto(readBuild(row.id) as BuildRow);
  }
  return rowToDto(row);
}

/** T06693/T06694：详情历史从本地读；日志按需拉取并脱敏、截断尾 500 行。 */
export async function getBuildLog(buildId: string): Promise<BuildDto & { redactedCount: number }> {
  const row = readBuild(buildId);
  if (!row) throw new JenkinsBuildError('BUILD_NOT_FOUND', '构建记录不存在');
  let redacted = 0;
  if (row.build_number) {
    const job = getJobRowById(row.job_id);
    if (job) {
      const conn = assertJenkinsReady();
      const client = new JenkinsClient(conn);
      try {
        const raw = (await client.getBuildLog(job.job_full_name, row.build_number)).text;
        const clean = sanitizeBuildLog(raw, 500);
        redacted = clean.redacted;
        updateBuild(row.id, { log_text: clean.text });
      } catch (e) {
        if (row.log_text) return { ...rowToDto(row), redactedCount: 0 };
        throw e;
      }
    }
  }
  return { ...rowToDto(readBuild(row.id) as BuildRow), redactedCount: redacted };
}

/** T06696：中止。排队→取消队列；运行中→stop；已终态→拒绝（幂等重复中止返回当前）。 */
export async function abortBuild(buildId: string): Promise<BuildDto> {
  const row = readBuild(buildId);
  if (!row) throw new JenkinsBuildError('BUILD_NOT_FOUND', '构建记录不存在');
  if (['success', 'failure', 'aborted', 'unknown'].includes(row.status)) {
    throw new JenkinsBuildError('BUILD_NOT_ACTIVE', '构建已结束，不能中止', '刷新详情查看最终状态');
  }
  const job = getJobRowById(row.job_id);
  if (!job) throw new JenkinsBuildError('JOB_NOT_FOUND', '关联 Job 不存在');
  const conn = assertJenkinsReady();
  const client = new JenkinsClient(conn);
  const timestamp = nowIso();
  if (row.status === 'queue') {
    if (row.queue_id) await client.cancelQueue(row.queue_id);
    updateBuild(row.id, { status: 'aborted', finished_at: timestamp, abort_requested_at: timestamp, abort_confirmed_at: timestamp });
    setJobStatus(job.id, 'aborted', row.id);
    recordJenkinsAudit('build.abort', job.job_full_name, { buildId, queueId: row.queue_id, phase: 'queue', result: 'aborted' });
    return rowToDto(readBuild(row.id) as BuildRow);
  }
  if (!row.build_number) throw new JenkinsBuildError('BUILD_NOT_STARTED', '构建尚未分配构建号，无法中止');
  await client.stopBuild(job.job_full_name, row.build_number);
  updateBuild(row.id, { abort_requested_at: row.abort_requested_at ?? timestamp, abort_confirmed_at: timestamp });
  recordJenkinsAudit('build.abort', job.job_full_name, { buildId, buildNumber: row.build_number, phase: 'running', result: 'requested' });
  return rowToDto(readBuild(row.id) as BuildRow);
}

/** T06690：列表 + KPI（KPI 按当前 job 过滤，不按状态过滤）。 */
export function listBuilds(filter: { jobId?: string; status?: string; q?: string; limit?: number } = {}): {
  builds: BuildDto[]; kpi: Record<'total' | 'queue' | 'running' | 'success' | 'failure' | 'aborted' | 'todaySuccess' | 'todayFailure', number> & { avgDurationMs: number };
} {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter.jobId) { clauses.push('b.job_id = ?'); params.push(filter.jobId); }
  if (filter.status && ['queue', 'running', 'success', 'failure', 'aborted', 'unknown'].includes(filter.status)) {
    clauses.push('b.status = ?'); params.push(filter.status);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = getDb().prepare(`SELECT b.* FROM jenkins_builds b ${where} ORDER BY b.created_at DESC LIMIT ?`)
    .all(...params, Math.min(Math.max(filter.limit ?? 100, 1), 500)) as BuildRow[];
  let filtered = rows;
  if (filter.q?.trim()) {
    const q = filter.q.trim().toLowerCase();
    filtered = rows.filter((r) => (
      String(r.build_number ?? '').includes(q) || r.status.includes(q) || r.error_message?.toLowerCase().includes(q)
    ));
  }
  const kpi = { total: 0, queue: 0, running: 0, success: 0, failure: 0, aborted: 0, todaySuccess: 0, todayFailure: 0, avgDurationMs: 0 };
  const countRows = getDb().prepare(`SELECT status, COUNT(*) AS n FROM jenkins_builds ${filter.jobId ? 'WHERE job_id = ?' : ''} GROUP BY status`)
    .all(...(filter.jobId ? [filter.jobId] : [])) as Array<{ status: string; n: number }>;
  kpi.total = countRows.reduce((sum, r) => sum + r.n, 0);
  for (const r of countRows) {
    if (r.status in kpi) { kpi[r.status as keyof typeof kpi] += r.n; }
  }
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const scope = filter.jobId ? 'AND job_id = ?' : '';
  const todayRows = getDb().prepare(`SELECT status, COUNT(*) AS n FROM jenkins_builds
    WHERE finished_at >= ? ${scope} GROUP BY status`).all(todayStart.toISOString(), ...(filter.jobId ? [filter.jobId] : [])) as Array<{ status: string; n: number }>;
  for (const r of todayRows) {
    if (r.status === 'success') kpi.todaySuccess += r.n;
    if (r.status === 'failure') kpi.todayFailure += r.n;
  }
  const avg = getDb().prepare(`SELECT AVG(duration_ms) AS avg FROM jenkins_builds
    WHERE finished_at >= ? AND duration_ms IS NOT NULL ${scope}`).get(sevenDaysAgo.toISOString(), ...(filter.jobId ? [filter.jobId] : [])) as { avg: number | null };
  kpi.avgDurationMs = Math.round(avg?.avg ?? 0);
  return { builds: filtered.map(rowToDto), kpi };
}

export function getBuildById(buildId: string): BuildDto | null {
  const row = readBuild(buildId);
  return row ? rowToDto(row) : null;
}

/** T06695：审计查询（事件/目标/起始时间过滤）。 */
export function listBuildAudit(filter: { event?: string; target?: string; since?: string; limit?: number } = {}): Array<{
  id: string; event: string; actor: string; target: string; detail: Record<string, unknown>; createdAt: string;
}> {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter.event) { clauses.push('event = ?'); params.push(filter.event); }
  if (filter.target) { clauses.push('target LIKE ?'); params.push(`%${filter.target}%`); }
  if (filter.since) { clauses.push('created_at >= ?'); params.push(filter.since); }
  const rows = getDb().prepare(`SELECT * FROM jenkins_audit ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY created_at DESC LIMIT ?`).all(...params, Math.min(Math.max(filter.limit ?? 50, 1), 200)) as Array<{
    id: string; event: string; actor: string; target: string; detail_json: string; created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id, event: r.event, actor: r.actor, target: r.target,
    detail: parseJson(r.detail_json, {}), createdAt: r.created_at,
  }));
}

/** T06697：Job 配置编辑后的重渲染（复用 createOrUpdateJob 的冲突与审计；这里只做保护校验）。 */
export function jobToEditDefaults(jobId: string): Record<string, unknown> | null {
  const job = getJobRowOrThrow(jobId);
  return {
    ...jobDto(job),
    script: String(job.config_xml).match(/<!\[CDATA\[([\s\S]*?)\]\]>/)?.[1] ?? '',
  };
}

export { stringOrNull };
