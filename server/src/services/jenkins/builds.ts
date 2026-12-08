import { randomUUID } from 'node:crypto';
import { getDb } from '../../db/connection.js';
import { JenkinsApiError, JenkinsClient } from './client.js';
import { assertJenkinsReady, recordJenkinsAudit } from '../jenkinsSettings.js';
import { getJobRowById, JenkinsJobValidationError, type JobRow } from './jobs.js';
import { SERVED_STAGES } from './templates/served.js';

const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/**
 * T06690~T06696（十一期 PRD-Jenkins CI/CD 集成 §5.2 / FR-8~FR-10）：
 * 构建触发、状态轮询、阶段三源降级、日志尾 500 行与脱敏、审计、中止。
 *
 * 事实来源是本地 `jenkins_builds`；Jenkins 只在触发/轮询/日志/中止时被访问。
 * 列表与详情不依赖 Jenkins，Jenkins 不可达时仍能看历史。
 */

export type BuildStatus = 'idle' | 'queue' | 'running' | 'success' | 'failure' | 'aborted' | 'unknown';
export type StageSource = 'wfapi' | 'blueocean' | 'log' | 'unknown';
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
  idempotency_key: string | null;
  params_json: string;
  stages_json: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  log_text: string;
  log_offset: number;
  log_start_line: number;
  log_redacted_count: number;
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
  idempotencyKey?: string | null;
  params: Record<string, unknown>;
  stages: BuildStage[];
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  logTail: string;
  logLineCount: number;
  logStartLine: number;
  logOffset: number;
  logRedactedCount: number;
  logStale?: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  errorHint: string | null;
  abortRequestedAt: string | null;
  abortConfirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BuildArtifactDto {
  id: string;
  name: string;
  path: string;
  url: string;
  sizeBytes: number;
  kind: string;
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

const STAGE_STATUS: Record<string, StageState> = {
  SUCCESS: 'success', FAILED: 'failure', FAILURE: 'failure', ABORTED: 'aborted',
  IN_PROGRESS: 'running', RUNNING: 'running', PAUSED_PENDING_INPUT: 'running',
  NOT_EXECUTED: 'skipped', SKIPPED: 'skipped', QUEUED: 'pending', UNKNOWN: 'unknown',
};

function mapStages(raw: unknown): BuildStage[] {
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
  return stages;
}

/** T06692：日志降级时按“实际执行到的最后一个阶段”推导状态，避免 9 个阶段全 unknown。 */
function mapLogStages(logText: string, overallStatus: BuildStatus): BuildStage[] {
  const text = logText.replaceAll(ANSI_ESCAPE_RE, '');
  const starts = [...text.matchAll(/\[Pipeline\] \{ \(([^)]+)\)/g)];
  const stages: BuildStage[] = [];
  for (let i = 0; i < starts.length; i++) {
    const name = starts[i][1]?.trim() ?? '';
    if (!name) continue;
    const segEnd = starts[i + 1]?.index ?? text.length;
    const segment = text.slice(starts[i].index, segEnd);
    stages.push({
      name,
      status: /skipped due to (when conditional|earlier failure)/.test(segment) ? 'skipped' : 'unknown',
    });
  }
  if (stages.length === 0) return stages;

  // Declarative 的 post actions 在失败后仍会执行，不能拿它当失败阶段。
  const isPost = (name: string) => /^Declarative:\s*Post Actions$/i.test(name);
  const executed = stages.map((s, i) => ({ s, i })).filter(({ s }) => s.status !== 'skipped' && !isPost(s.name));
  const lastExecuted = executed.length > 0 ? executed.at(-1)!.i : -1;

  for (let i = 0; i < stages.length; i++) {
    if (stages[i].status === 'skipped') continue;
    if (isPost(stages[i].name)) {
      stages[i].status = overallStatus === 'unknown' ? 'unknown' : 'success';
      continue;
    }
    if (overallStatus === 'success') {
      stages[i].status = 'success';
    } else if (overallStatus === 'failure' || overallStatus === 'aborted') {
      if (i < lastExecuted) stages[i].status = 'success';
      else if (i === lastExecuted) stages[i].status = overallStatus === 'failure' ? 'failure' : 'aborted';
      else stages[i].status = 'skipped';
    } else if (overallStatus === 'running') {
      if (i < lastExecuted) stages[i].status = 'success';
      else if (i === lastExecuted) stages[i].status = 'running';
      else stages[i].status = 'skipped';
    }
  }
  return stages;
}

/** T06692：wfapi → blueocean → 日志三段式降级；每段失败不阻断，最终至少能给出 source。 */
async function resolveStages(client: JenkinsClient, jobName: string, buildNumber: number, logText?: string, overallStatus: BuildStatus = 'unknown'): Promise<{ stages: BuildStage[]; source: StageSource }> {
  try {
    const wf = await client.getWorkflowStages(jobName, buildNumber) as { stages?: unknown };
    const stages = mapStages(wf?.stages);
    if (stages.length > 0) return { stages, source: 'wfapi' };
  } catch { /* 无 workflow-api 插件，降级 */ }
  try {
    const blue = await client.getBlueOceanStages(jobName, buildNumber);
    const stages = mapStages(blue);
    if (stages.length > 0) return { stages, source: 'blueocean' };
  } catch { /* 无 Blue Ocean，降级 */ }
  // 日志来源只使用调用方已缓存的文本；这里不再每次都拉完整 consoleText。
  if (logText) {
    const stages = mapLogStages(logText, overallStatus);
    if (stages.length > 0) return { stages, source: 'log' };
  }
  return {
    stages: SERVED_STAGES.map((s) => ({ name: s.title, status: 'unknown' as const })),
    source: 'unknown',
  };
}

/** T06694：日志脱敏（Token/密码/Authorization/Bearer 等）并只保留尾 500 行。 */
export function sanitizeBuildLog(raw: string, keepLines = 500): { text: string; redacted: number } {
  let redacted = 0;
  const patterns: RegExp[] = [
    /(Authorization\s*:\s*Basic\s+)[A-Za-z0-9+/=._-]+/gi,
    /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi,
    /((?:api[_-]?token|access[_-]?token|token|password|passwd|secret|client[_-]?secret|access[_-]?key)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
    /("(?:api[_-]?token|access[_-]?token|token|password|passwd|secret|client[_-]?secret|access[_-]?key)"\s*:\s*)("[^"]*")/gi,
    /((?:^|\s)--(?:token|password|secret)[=\s]+)[^\s]+/gi,
  ];
  let text = (raw ?? '').replaceAll('\r\n', '\n');
  for (const re of patterns) {
    text = text.replace(re, (...args: unknown[]) => {
      redacted += 1;
      // 用匹配到的前缀（Authorization: Basic / Bearer / token= / --token 等）原样返回，
      // 只替换值，避免 Bearer 与 CLI 形式因为缺少 `=`/`:` 而漏遮。
      return `${String(args[1] ?? '')}***`;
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
    idempotencyKey: row.idempotency_key,
    params: parseJson(row.params_json, {}),
    stages: parseJson<BuildStage[]>(row.stages_json, []),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    logTail: row.log_text,
    logLineCount: row.log_text ? row.log_text.split('\n').length : 0,
    logStartLine: row.log_start_line ?? 1,
    logOffset: row.log_offset ?? 0,
    logRedactedCount: row.log_redacted_count ?? 0,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    errorHint: row.error_hint,
    abortRequestedAt: row.abort_requested_at,
    abortConfirmedAt: row.abort_confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** AC-21：失败构建必须落可执行的 error_code/error_hint，详情抽屉与日志页才能给出下一步动作。 */
function failureDiagnosis(
  stages: BuildStage[],
  unstable = false,
): Pick<BuildRow, 'error_code' | 'error_message' | 'error_hint'> {
  const failed = stages.filter((stage) => stage.status === 'failure' || stage.status === 'aborted');
  const failedNames = [...new Set(failed.map((stage) => stage.name).filter(Boolean))];
  const reason = unstable ? '构建结果为 UNSTABLE（测试失败/质量门禁未通过）' : '构建失败';
  const stageHint = failedNames.length > 0
    ? `${reason}，失败阶段「${failedNames.slice(0, 3).join('、')}」${failedNames.length > 3 ? `等 ${failedNames.length} 个阶段` : ''}：查看该阶段日志中的第一条错误，检查命令退出码、测试报告、依赖下载、路径与目录权限后重试。`
    : `${reason}：查看日志尾部第一条错误，检查命令退出码、测试报告、依赖下载、路径与目录权限后重试。`;
  return {
    error_code: unstable ? 'JENKINS_BUILD_UNSTABLE' : 'JENKINS_BUILD_FAILED',
    error_message: unstable ? '构建不稳定（测试失败）' : '构建失败',
    error_hint: stageHint,
  };
}

/** 长日志只缓存尾 500 行；阶段标记在日志开头，缓存里没有时必须回源完整日志。 */
function hasStageMarkers(logText: string | undefined): boolean {
  return Boolean(logText && /\[Pipeline\] \{ \(/.test(logText.replaceAll(ANSI_ESCAPE_RE, '')));
}

function hasTerminalStage(stages: BuildStage[]): boolean {
  return stages.some((stage) => stage.status === 'failure' || stage.status === 'aborted');
}

/** 失败日志回源有成本；同一构建 60s 内只尝试一次，避免日志 SSE 每 2s 重拉整份 consoleText。 */
const fullLogStageParseAt = new Map<string, number>();
const FULL_LOG_STAGE_PARSE_COOLDOWN_MS = 60_000;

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

/** FR-8：终态构建的产物落库；大小暂缺省 0，UI 明确显示“未知”，不伪造数字。 */
async function syncBuildArtifacts(client: JenkinsClient, buildId: string, jobName: string, buildNumber: number): Promise<void> {
  let payload: { baseUrl: string; artifacts: Array<{ fileName: string; relativePath: string }> };
  try {
    payload = await client.getBuildArtifacts(jobName, buildNumber);
  } catch {
    return; // 产物是增强信息，Jenkins 老版本/代理拦截不应阻断状态轮询
  }
  if (payload.artifacts.length === 0) return;
  const rawBase = payload.baseUrl || `${jobPathFallback(jobName)}/${buildNumber}/`;
  const base = /^https?:\/\//i.test(rawBase) ? rawBase : `${client.conn.url}${rawBase}`;
  const db = getDb();
  db.prepare('DELETE FROM jenkins_artifacts WHERE build_id = ?').run(buildId);
  const insert = db.prepare(`INSERT INTO jenkins_artifacts (id, build_id, name, path, url, size_bytes, kind, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'artifact', ?)`);
  const createdAt = nowIso();
  const rows = payload.artifacts.map((a) => {
    const encodedPath = a.relativePath.split('/').filter(Boolean).map((s) => encodeURIComponent(s)).join('/');
    const url = `${base.replace(/\/?$/, '/')}artifact/${encodedPath}`;
    return { a, url };
  });
  const sizes = await Promise.all(rows.map(({ url }) => client.headArtifactSize(url)));
  rows.forEach(({ a, url }, i) => {
    insert.run(randomUUID(), buildId, a.fileName, a.relativePath, url, sizes[i] ?? 0, createdAt);
  });
}

function jobPathFallback(jobName: string): string {
  return `/job/${jobName.split('/').filter(Boolean).map((s) => encodeURIComponent(s)).join('/job/')}`;
}

/** FR-8：读取本地已落库的产物；无记录返回空数组，由 UI 区分“暂无”与“读取失败”。 */
export function listBuildArtifacts(buildId: string): BuildArtifactDto[] {
  const rows = getDb().prepare(`SELECT id, name, path, url, size_bytes, kind FROM jenkins_artifacts
    WHERE build_id = ? ORDER BY created_at ASC, name ASC`).all(buildId) as Array<{
    id: string; name: string; path: string; url: string; size_bytes: number; kind: string;
  }>;
  return rows.map((r) => ({ id: r.id, name: r.name, path: r.path, url: r.url, sizeBytes: r.size_bytes, kind: r.kind }));
}

function setJobStatus(jobId: string, status: BuildStatus, buildId?: string): void {  getDb().prepare(`UPDATE jenkins_jobs SET status = ?, last_build_id = COALESCE(?, last_build_id), updated_at = ? WHERE id = ?`)
    .run(status, buildId ?? null, nowIso(), jobId);
}

function getJobRowOrThrow(jobId: string): JobRow {
  const row = getJobRowById(jobId);
  if (!row) throw new JenkinsJobValidationError('JOB_NOT_FOUND', 'Job 不存在或已删除');
  return row;
}

/** T06691：触发构建。参数来自 Job 配置；每次构建独立 queue/build 记录。 */
export async function triggerBuild(
  jobId: string,
  overrides: { gitBranch?: string; environment?: string; idempotencyKey?: string } = {},
): Promise<BuildDto> {
  const job = getJobRowOrThrow(jobId);
  const idempotencyKey = String(overrides.idempotencyKey ?? '').trim().slice(0, 128) || null;
  if (idempotencyKey) {
    const existing = getDb().prepare(`SELECT * FROM jenkins_builds WHERE job_id = ? AND idempotency_key = ?`)
      .get(jobId, idempotencyKey) as BuildRow | undefined;
    if (existing) return rowToDto(existing);
  }
  // M16：Job 记录存在不等于仓库仍有效；无仓库/分支时禁止触发，避免部署空包或拉到错误分支。
  if (!job.repo_url?.trim() || !job.branch?.trim()) {
    throw new JenkinsBuildError('JOB_NO_REPOSITORY', '该 Job 未绑定有效仓库或分支，不能触发构建',
      '请先在项目设置中配置工作空间/仓库，或编辑 Job 补齐仓库地址与分支');
  }
  const conn = assertJenkinsReady();
  const client = new JenkinsClient(conn);
  const timestamp = nowIso();
  // 先把 Job 条件更新为 queue，避免两个请求同时通过内存里的状态检查；
  // 若 Jenkins 触发失败，再恢复原状态并留下可诊断的本地记录。
  const claimed = getDb().prepare(`UPDATE jenkins_jobs SET status='queue', updated_at=?
    WHERE id = ? AND status NOT IN ('queue', 'running')`).run(timestamp, jobId);
  if (claimed.changes === 0) {
    throw new JenkinsBuildError('BUILD_ALREADY_RUNNING', '该 Job 正在排队或构建中，请等待结束或先中止', '同一 Job 不并发触发，避免部署互相覆盖');
  }
  const previousStatus = job.status as BuildStatus;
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
  const id = randomUUID();
  try {
    getDb().prepare(`INSERT INTO jenkins_builds (id, job_id, queue_id, build_number, status, stage_source, idempotency_key, params_json,
      stages_json, started_at, finished_at, duration_ms, log_text, created_at, updated_at)
      VALUES (?, ?, NULL, NULL, 'queue', 'unknown', ?, ?, '[]', NULL, NULL, NULL, '', ?, ?)`).run(
      id, jobId, idempotencyKey, JSON.stringify(params), timestamp, timestamp,
    );
  } catch (e) {
    // 同一幂等键的并发请求：唯一索引兜底，返回已存在记录而不是 500。
    if (idempotencyKey) {
      const existing = getDb().prepare(`SELECT * FROM jenkins_builds WHERE job_id = ? AND idempotency_key = ?`)
        .get(jobId, idempotencyKey) as BuildRow | undefined;
      if (existing) {
        setJobStatus(jobId, existing.status, existing.id);
        return rowToDto(existing);
      }
    }
    setJobStatus(jobId, job.status as BuildStatus);
    throw e;
  }
  try {
    const { queueUrl } = await client.buildWithParameters(job.job_full_name, params);
    const queueMatch = queueUrl?.match(/\/queue\/item\/(\d+)/);
    const queueId = queueMatch?.[1] ?? null;
    if (!queueId) {
      updateBuild(id, {
        status: 'unknown', finished_at: nowIso(),
        error_code: 'JENKINS_QUEUE_UNKNOWN', error_message: 'Jenkins 未返回可解析的队列编号',
        error_hint: '请确认反向代理未剥离 Location 响应头；可到 Jenkins 队列页手工确认本次构建',
      });
      setJobStatus(jobId, previousStatus);
      throw new JenkinsBuildError(
        'JENKINS_QUEUE_UNKNOWN',
        'Jenkins 已接受请求但未返回可解析的队列编号',
        '请确认反向代理未剥离 Location 响应头，或到 Jenkins 队列页确认构建是否已排队',
      );
    }
    updateBuild(id, { queue_id: queueId, status: 'queue' });
    setJobStatus(jobId, 'queue', id);
    recordJenkinsAudit('build.trigger', job.job_full_name, {
      buildId: id, queueId, branch: params.GIT_BRANCH, environment: params.DEPLOY_ENVIRONMENT,
      params: Object.keys(params),
    });
    return rowToDto(readBuild(id) as BuildRow);
  } catch (e) {
    if (e instanceof JenkinsBuildError) throw e;
    const code = e instanceof JenkinsApiError ? e.code : 'JENKINS_TRIGGER_FAILED';
    const message = e instanceof Error ? e.message : String(e);
    const hint = e instanceof JenkinsApiError ? e.hint : '请检查 Jenkins 连接与 Job 配置';
    updateBuild(id, {
      status: 'unknown', finished_at: nowIso(), error_code: code,
      error_message: message, error_hint: hint,
    });
    setJobStatus(jobId, previousStatus);
    throw e;
  }
}

/** T06691/T06692：轮询一次（幂等；队列→构建号→终态）。 */
export async function pollBuild(buildId: string): Promise<BuildDto> {
  const row = readBuild(buildId);
  if (!row) throw new JenkinsBuildError('BUILD_NOT_FOUND', '构建记录不存在');
  if (['success', 'failure', 'aborted', 'unknown'].includes(row.status)) return rowToDto(row);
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
        const timestamp = nowIso();
        status = 'aborted';
        updateBuild(row.id, {
          status, finished_at: timestamp, error_code: 'JENKINS_QUEUE_CANCELLED',
          error_message: '排队项已被取消', error_hint: '重新触发构建即可',
          abort_confirmed_at: row.abort_requested_at ? timestamp : row.abort_confirmed_at,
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
      if (e instanceof JenkinsApiError && e.status === 404) {
        // 队列项 404：可能已丢失，标记 unknown 让用户重试，不无限转圈
        updateBuild(row.id, { status: 'unknown', finished_at: nowIso(), error_code: 'JENKINS_QUEUE_LOST', error_message: 'Jenkins 队列项不存在', error_hint: '请重新触发构建' });
        setJobStatus(job.id, 'unknown', row.id);
        return rowToDto(readBuild(row.id) as BuildRow);
      }
      throw e;
    }
  }

  if (buildNumber) {
    let raw: Record<string, unknown>;
    try {
      raw = await client.getBuild(job.job_full_name, buildNumber);
    } catch (e) {
      if (e instanceof JenkinsApiError && e.status === 404) {
        updateBuild(row.id, {
          status: 'unknown', finished_at: nowIso(), error_code: 'JENKINS_BUILD_LOST',
          error_message: 'Jenkins 构建记录不存在', error_hint: '可能已被清理，请重新触发构建',
        });
        setJobStatus(job.id, 'unknown', row.id);
        return rowToDto(readBuild(row.id) as BuildRow);
      }
      throw e;
    }
    const building = raw.building === true;
    const result = String(raw.result ?? '').toUpperCase();
    const unstable = result === 'UNSTABLE';
    const mapped: BuildStatus = building || !result ? 'running'
      : result === 'SUCCESS' ? 'success' : result === 'ABORTED' ? 'aborted'
        : (result === 'FAILURE' || unstable) ? 'failure' : 'unknown';
    const startedAt = typeof raw.timestamp === 'number' ? new Date(raw.timestamp).toISOString() : row.started_at;
    const finishedAt = typeof raw.timestamp === 'number' && typeof raw.duration === 'number'
      ? new Date(raw.timestamp + raw.duration).toISOString()
      : (row.finished_at ?? nowIso());
    let stages = parseJson<BuildStage[]>(row.stages_json, []);
    let stageSource = row.stage_source;
    // 默认的 9 阶段占位也会让 stages.length > 0；只看长度会永久停在 unknown，
    // 后续拿到日志缓存后也不再重试降级。阶段来源仍为 unknown 时必须继续重算。
    if (mapped === 'running'
      || stages.length === 0
      || stageSource === 'unknown'
      // 运行中缓存的阶段可能停在 running/success；终态必须再解析一次，否则失败阶段会一直缺失。
      || (['failure', 'aborted'].includes(mapped) && !hasTerminalStage(stages))) {
      let stageLog = row.log_text || undefined;
      let resolved = await resolveStages(client, job.job_full_name, buildNumber, stageLog, mapped);
      // AC-21：尾 500 行缓存可能早已把开头的 [Pipeline] { (Stage) 截掉；
      // 失败终态且尚未落 error_code 时，回源一次完整日志做阶段降级。
      const needFullLog = mapped === 'failure'
        && !row.error_code
        && (!hasStageMarkers(stageLog) || !hasTerminalStage(resolved.stages));
      if (needFullLog) {
        try {
          stageLog = (await client.getBuildLog(job.job_full_name, buildNumber)).text;
          const retry = await resolveStages(client, job.job_full_name, buildNumber, stageLog, mapped);
          if (retry.source !== 'unknown' || !hasTerminalStage(resolved.stages)) resolved = retry;
        } catch { /* 日志不可用则保留已有阶段来源 */ }
      }
      stages = resolved.stages;
      stageSource = resolved.source;
    }
    updateBuild(row.id, {
      build_number: buildNumber, status: mapped,
      started_at: startedAt, duration_ms: intOrNull(raw.duration),
      finished_at: mapped === 'running' ? null : (row.finished_at ?? finishedAt),
      stages_json: JSON.stringify(stages), stage_source: stageSource,
      // UNSTABLE 仍按 failure 收口给列表/KPI，但错误码与文案必须区分“测试不稳定”和“构建失败”。
      ...(mapped === 'failure' && (!row.error_code || row.error_code === 'JENKINS_BUILD_FAILED' || row.error_code === 'JENKINS_BUILD_UNSTABLE')
        ? failureDiagnosis(stages, unstable)
        : {}),
      abort_confirmed_at: mapped !== 'running' && row.abort_requested_at && !row.abort_confirmed_at
        ? nowIso() : row.abort_confirmed_at,
    });
    if (mapped !== 'running') await syncBuildArtifacts(client, row.id, job.job_full_name, buildNumber);
    setJobStatus(job.id, mapped, row.id);
    return rowToDto(readBuild(row.id) as BuildRow);
  }
  return rowToDto(row);
}

/** T06693/T06694：详情历史从本地读；日志按需增量拉取、脱敏、截断尾 500 行。 */
export async function getBuildLog(buildId: string, requestedOffset?: number): Promise<BuildDto & { redactedCount: number }> {
  const row = readBuild(buildId);
  if (!row) throw new JenkinsBuildError('BUILD_NOT_FOUND', '构建记录不存在');
  const job = getJobRowById(row.job_id);
  if (!row.build_number || !job) {
    return { ...rowToDto(row), redactedCount: row.log_redacted_count ?? 0 };
  }
  let redacted = 0;
  try {
    // 健康门禁放在 try 内：Jenkins 故障时仍有本地缓存可看（FR-8）。
    const conn = assertJenkinsReady();
    const client = new JenkinsClient(conn);
    const start = Math.max(0, Math.floor(requestedOffset ?? row.log_offset ?? 0));
    const raw = await client.getBuildLog(job.job_full_name, row.build_number, start);
    // progressiveText 返回的是增量；旧版回退 consoleText 时 nextStart=null，按全量处理，避免重复拼接。
    const append = start > 0 && raw.nextStart !== null && Boolean(row.log_text);
    const combined = append ? `${row.log_text}${raw.text}` : raw.text;
    const clean = sanitizeBuildLog(combined, 500);
    const combinedLines = combined.split('\n').length;
    const droppedLines = Math.max(0, combinedLines - 500);
    const startLine = append
      ? (row.log_start_line ?? 1) + droppedLines
      : Math.max(1, combinedLines - 500 + 1);
    const nextOffset = raw.nextStart ?? (start === 0 ? Buffer.byteLength(raw.text, 'utf8') : 0);
    redacted = clean.redacted;
    updateBuild(row.id, {
      log_text: clean.text,
      log_offset: nextOffset,
      log_start_line: startLine,
      log_redacted_count: clean.redacted,
    });
    // 终态轮询早退时日志尚未缓存，pollBuild 只能用空日志探测阶段而落为 unknown。
    // 详情/SSE 拉到日志后必须再降级一次，否则 AC-28 的“日志标记”来源永远不会生效。
    // 解析必须用完整 combined（阶段标记在日志开头），存储时仍只保留脱敏后的尾 500 行。
    const currentStages = parseJson<BuildStage[]>(row.stages_json, []);
    const needStageRefresh = row.stage_source === 'unknown'
      || (['failure', 'aborted'].includes(row.status) && !hasTerminalStage(currentStages));
    if (needStageRefresh) {
      // combined 可能是“旧尾 500 行 + 本次增量”，阶段标记仍在更早的历史里；
      // 终态失败且缓存无标记时回源完整 consoleText，仅用于解析，不落库。
      let parseLog = combined;
      const lastFullLogParse = fullLogStageParseAt.get(row.id) ?? 0;
      if (['failure', 'aborted'].includes(row.status)
        && !hasStageMarkers(parseLog)
        && Date.now() - lastFullLogParse > FULL_LOG_STAGE_PARSE_COOLDOWN_MS) {
        fullLogStageParseAt.set(row.id, Date.now());
        if (fullLogStageParseAt.size > 512) fullLogStageParseAt.clear();
        try { parseLog = (await client.getBuildLog(job.job_full_name, row.build_number, 0)).text; } catch { /* 保留 combined */ }
      }
      const resolved = await resolveStages(client, job.job_full_name, row.build_number, parseLog, row.status);
      const patch: Partial<BuildRow> = {
        stages_json: JSON.stringify(resolved.stages),
        stage_source: resolved.source,
      };
      if (row.status === 'failure'
        && (!row.error_code || row.error_code === 'JENKINS_BUILD_FAILED' || row.error_code === 'JENKINS_BUILD_UNSTABLE')) {
        Object.assign(patch, failureDiagnosis(resolved.stages, row.error_code === 'JENKINS_BUILD_UNSTABLE'));
      }
      updateBuild(row.id, patch);
    }
  } catch (e) {
    if (row.log_text) {
      return {
        ...rowToDto(row),
        redactedCount: row.log_redacted_count ?? 0,
        logStale: true,
      };
    }
    throw e;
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
  if (row.abort_requested_at) return rowToDto(row);
  const job = getJobRowById(row.job_id);
  if (!job) throw new JenkinsBuildError('JOB_NOT_FOUND', '关联 Job 不存在');
  const conn = assertJenkinsReady();
  const client = new JenkinsClient(conn);
  const timestamp = nowIso();
  if (row.status === 'queue') {
    if (!row.queue_id) {
      throw new JenkinsBuildError('BUILD_NOT_STARTED', '排队编号缺失，无法向 Jenkins 发送取消请求', '请刷新详情或到 Jenkins 队列页手工取消');
    }
    try {
      await client.cancelQueue(row.queue_id);
    } catch (e) {
      // 404 常见于队列项刚好已启动；保留 abort_requested，让下一轮 poll 接管。
      if (!(e instanceof JenkinsApiError && e.status === 404)) throw e;
      updateBuild(row.id, { abort_requested_at: timestamp });
      return rowToDto(readBuild(row.id) as BuildRow);
    }
    updateBuild(row.id, {
      status: 'aborted', finished_at: timestamp,
      abort_requested_at: timestamp, abort_confirmed_at: timestamp,
    });
    setJobStatus(job.id, 'aborted', row.id);
    recordJenkinsAudit('build.abort', job.job_full_name, { buildId, queueId: row.queue_id, phase: 'queue', result: 'aborted' });
    return rowToDto(readBuild(row.id) as BuildRow);
  }
  if (!row.build_number) throw new JenkinsBuildError('BUILD_NOT_STARTED', '构建尚未分配构建号，无法中止');
  try {
    await client.stopBuild(job.job_full_name, row.build_number);
  } catch (e) {
    // 构建刚好结束/被清理时，404 不应把本地记录误标成已确认中止；交给 poll 决定终态。
    if (!(e instanceof JenkinsApiError && e.status === 404)) throw e;
    updateBuild(row.id, { abort_requested_at: timestamp });
    return rowToDto(readBuild(row.id) as BuildRow);
  }
  updateBuild(row.id, { abort_requested_at: timestamp });
  recordJenkinsAudit('build.abort', job.job_full_name, { buildId, buildNumber: row.build_number, phase: 'running', result: 'requested' });
  return rowToDto(readBuild(row.id) as BuildRow);
}

/** T06690：每个 Job 的最新构建（列表页不依赖全局 200 条窗口）。 */
export function listLatestBuilds(): Record<string, BuildDto> {
  const rows = getDb().prepare(`SELECT b.* FROM jenkins_builds b
    WHERE NOT EXISTS (
      SELECT 1 FROM jenkins_builds b2
      WHERE b2.job_id = b.job_id
        AND (b2.created_at > b.created_at OR (b2.created_at = b.created_at AND b2.id > b.id))
    )`).all() as BuildRow[];
  return Object.fromEntries(rows.map((row) => [row.job_id, rowToDto(row)]));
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
  if (filter.q?.trim()) {
    const q = `%${filter.q.trim().toLowerCase()}%`;
    clauses.push(`(CAST(b.build_number AS TEXT) LIKE ? OR LOWER(b.status) LIKE ? OR LOWER(COALESCE(b.error_message, '')) LIKE ?)`);
    params.push(q, q, q);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = getDb().prepare(`SELECT b.* FROM jenkins_builds b ${where} ORDER BY b.created_at DESC LIMIT ?`)
    .all(...params, Math.min(Math.max(filter.limit ?? 100, 1), 500)) as BuildRow[];
  const filtered = rows;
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

/** T06697：Job 配置编辑后的重渲染已由 `routes/jenkins.ts` 直接读取详情完成，死代码已清理。 */
