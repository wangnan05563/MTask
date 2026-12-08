import { createHash, randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import { decrypt, encrypt, maskSecret } from '../util/crypto';

/**
 * T06676 / T06677 / T06679（十一期 PRD-Jenkins CI/CD 集成 §5.1、§7.4）：
 * 设置 → 数据 → Jenkins 的配置读写、Token 密文、审计与探针状态。
 *
 * 安全口径：
 * - Token 明文只允许出现在 `getJenkinsConnection()` 的返回值中，供 HTTP 头使用；
 * - 所有视图接口只回 `tokenMasked`，审计不记录明文；
 * - 服务地址禁止 URL 内嵌凭据，保存时统一去尾斜杠。
 */

const SETTINGS_ID = 'default';
const HTTP_TIMEOUT_MS = 5_000;
const DEFAULT_JOB_PREFIX = 'MTask-';
const DEFAULT_BRANCH = 'main';
const DEFAULT_TIMEOUT_SEC = 600;
const DEFAULT_POLL_SEC = 5;
/** 探针通过缓存：保存时同指纹可复用通过结果（AC-03）；10 分钟内有效，字段变化指纹即失效。 */
const PROBE_PASS_TTL_MS = 10 * 60_000;
const probePassCache = new Map<string, number>();

export type JenkinsConfigErrorKind =
  | 'bad-url'
  | 'bad-username'
  | 'bad-node-label'
  | 'bad-job-prefix'
  | 'bad-workspace-root'
  | 'bad-branch'
  | 'bad-timeout'
  | 'bad-poll'
  | 'bad-token'
  | 'confirm-required'
  | 'no-token';

export class JenkinsConfigError extends Error {
  constructor(readonly kind: JenkinsConfigErrorKind, message: string) {
    super(message);
    this.name = 'JenkinsConfigError';
  }
}

/** 写操作门禁：configured && healthy 任一不满足时返回 409，禁止进入 Jenkins 调用（PRD §7.4/AC-04）。 */
export class JenkinsNotReadyError extends Error {
  readonly code = 'JENKINS_NOT_READY';
  readonly hint = '配置未保存或健康检查未通过，请先在设置 → Jenkins 完成四项检测';
  constructor() {
    super('Jenkins 环境未就绪：请先在 设置 → Jenkins 保存配置并通过四项探针');
    this.name = 'JenkinsNotReadyError';
  }
}

export interface JenkinsSettingsRow {
  id: string;
  url: string;
  username: string;
  token_enc: string;
  node_label: string;
  job_prefix: string;
  workspace_root: string;
  default_branch: string;
  timeout_sec: number;
  poll_sec: number;
  configured: number;
  healthy: number;
  probe_hash: string;
  health_checked_at: string | null;
  updated_at: string;
}

export interface JenkinsConfigView {
  url: string;
  username: string;
  tokenConfigured: boolean;
  tokenMasked: string;
  tokenDecryptable: boolean;
  nodeLabel: string;
  jobPrefix: string;
  workspaceRoot: string;
  defaultBranch: string;
  timeoutSec: number;
  pollSec: number;
  configured: boolean;
  healthy: boolean;
  probeHash: string;
  healthCheckedAt: string;
  updatedAt: string;
}

export interface JenkinsConnection {
  url: string;
  username: string;
  token: string;
  nodeLabel: string;
  jobPrefix: string;
  workspaceRoot: string;
  defaultBranch: string;
  timeoutSec: number;
  pollSec: number;
  configured: boolean;
  healthy: boolean;
  probeHash: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function readRow(): JenkinsSettingsRow {
  const row = getDb().prepare('SELECT * FROM jenkins_settings WHERE id = ?').get(SETTINGS_ID) as JenkinsSettingsRow | undefined;
  if (row) return row;
  // 理论上 ensureJenkinsSchema 已插入默认行；这里兜底，避免只读接口 500。
  const fallback: JenkinsSettingsRow = {
    id: SETTINGS_ID, url: '', username: '', token_enc: '', node_label: '',
    job_prefix: DEFAULT_JOB_PREFIX, workspace_root: '', default_branch: DEFAULT_BRANCH,
    timeout_sec: DEFAULT_TIMEOUT_SEC, poll_sec: DEFAULT_POLL_SEC,
    configured: 0, healthy: 0, probe_hash: '', health_checked_at: null, updated_at: nowIso(),
  };
  getDb().prepare(`INSERT OR IGNORE INTO jenkins_settings
    (id, url, username, token_enc, node_label, job_prefix, workspace_root, default_branch,
     timeout_sec, poll_sec, configured, healthy, probe_hash, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(fallback.id, fallback.url, fallback.username, fallback.token_enc, fallback.node_label,
      fallback.job_prefix, fallback.workspace_root, fallback.default_branch,
      fallback.timeout_sec, fallback.poll_sec, fallback.configured, fallback.healthy,
      fallback.probe_hash, fallback.updated_at);
  return fallback;
}

function writeRow(patch: Partial<JenkinsSettingsRow>): JenkinsSettingsRow {
  const current = readRow();
  const next: JenkinsSettingsRow = { ...current, ...patch, updated_at: nowIso() };
  getDb().prepare(`UPDATE jenkins_settings SET
    url = ?, username = ?, token_enc = ?, node_label = ?, job_prefix = ?, workspace_root = ?,
    default_branch = ?, timeout_sec = ?, poll_sec = ?, configured = ?, healthy = ?,
    probe_hash = ?, health_checked_at = ?, updated_at = ?
    WHERE id = ?`)
    .run(next.url, next.username, next.token_enc, next.node_label, next.job_prefix,
      next.workspace_root, next.default_branch, next.timeout_sec, next.poll_sec,
      next.configured, next.healthy, next.probe_hash, next.health_checked_at, next.updated_at, next.id);
  return next;
}

/** 校验并归一 Jenkins 地址：http/https、去尾斜杠、禁止 URL 内嵌凭据与空白。 */
export function normalizeJenkinsUrl(raw: string): string {
  const value = (raw ?? '').trim();
  if (!value) return '';
  if (/\s/.test(value)) throw new JenkinsConfigError('bad-url', 'Jenkins 地址非法：地址中不能包含空格');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
    throw new JenkinsConfigError('bad-url', 'Jenkins 地址非法：请填写完整 URL（例：http://127.0.0.1:8080）');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new JenkinsConfigError('bad-url', 'Jenkins 地址非法：请填写完整 URL（例：http://127.0.0.1:8080）');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new JenkinsConfigError('bad-url', `Jenkins 地址非法：只允许 http/https，收到 ${url.protocol}`);
  }
  if (!url.hostname) throw new JenkinsConfigError('bad-url', 'Jenkins 地址非法：缺少主机名');
  if (url.username || url.password) {
    throw new JenkinsConfigError('bad-url', 'Jenkins 地址非法：凭据请填在「用户名 / API Token」里，不要写进地址');
  }
  return url.toString().replace(/\/+$/, '');
}

/** Job 前缀只允许 [A-Za-z0-9_-]，长度 1–20；空值回落默认。 */
export function normalizeJobPrefix(raw: string): string {
  const value = (raw ?? '').trim();
  if (!value) return DEFAULT_JOB_PREFIX;
  if (!/^[A-Za-z0-9_-]{1,20}$/.test(value)) {
    throw new JenkinsConfigError('bad-job-prefix', 'Job 前缀非法：仅允许字母、数字、下划线与短横线，最多 20 个字符');
  }
  return value;
}

/** 工作目录必须是 Windows 绝对路径，并统一为正斜杠（Jenkinsfile 里反斜杠会转义）。 */
export function normalizeWorkspaceRoot(raw: string): string {
  const value = (raw ?? '').trim().replaceAll('\\', '/');
  if (!value) return '';
  if (!/^[A-Za-z]:\/[^/]/.test(value) && !/^\/\/[^/]/.test(value)) {
    throw new JenkinsConfigError('bad-workspace-root', '工作目录非法：请填写 Windows 绝对路径（例：C:/workspace/mtask）');
  }
  if (value.includes('\0')) throw new JenkinsConfigError('bad-workspace-root', '工作目录非法：包含非法字符');
  return value.replace(/\/+$/, '');
}

export function normalizeBranch(raw: string): string {
  const value = (raw ?? '').trim();
  if (!value) return DEFAULT_BRANCH;
  if (!/^[A-Za-z0-9._/-]+$/.test(value) || /\.\./.test(value)) {
    throw new JenkinsConfigError('bad-branch', '默认分支非法：仅允许字母、数字、点、下划线、斜杠与短横线');
  }
  return value;
}

export function normalizeTimeoutSec(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 30 || n > 3600) {
    throw new JenkinsConfigError('bad-timeout', `超时时间非法：允许 30–3600 秒，收到 ${String(raw)}`);
  }
  return n;
}

export function normalizePollSec(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 3 || n > 30) {
    throw new JenkinsConfigError('bad-poll', `轮询间隔非法：允许 3–30 秒，收到 ${String(raw)}`);
  }
  return n;
}

function tokenPlain(row: JenkinsSettingsRow): { plain: string; decryptable: boolean } {
  if (!row.token_enc) return { plain: '', decryptable: false };
  try {
    return { plain: decrypt(row.token_enc), decryptable: true };
  } catch {
    // 主密钥变更/换机后旧密文解不开：页面不能整页 500，但必须如实告知不可用。
    return { plain: '', decryptable: false };
  }
}

/** probeHash 覆盖连接相关字段；Token 只参与 SHA-256，不把明文写进哈希输入之外的任何位置。 */
export function computeProbeHash(input: {
  url: string; username: string; token: string; nodeLabel: string; jobPrefix: string;
  workspaceRoot: string; defaultBranch: string; timeoutSec: number; pollSec: number;
}): string {
  const tokenDigest = input.token ? createHash('sha256').update(input.token).digest('hex') : '';
  return createHash('sha256').update(JSON.stringify({ ...input, token: tokenDigest })).digest('hex');
}

/** 当前已保存配置的指纹；Token 解密失败时用空串参与，绝不把密文当明文。 */
function currentProbeHash(row: JenkinsSettingsRow): string {
  const token = tokenPlain(row);
  return computeProbeHash({
    url: row.url, username: row.username, token: token.plain, nodeLabel: row.node_label,
    jobPrefix: row.job_prefix, workspaceRoot: row.workspace_root,
    defaultBranch: row.default_branch, timeoutSec: row.timeout_sec, pollSec: row.poll_sec,
  });
}

function markProbePass(hash: string): void {
  probePassCache.set(hash, Date.now());
  // 只保留最近 100 个指纹，避免长进程无限增长。
  if (probePassCache.size > 100) {
    const oldest = [...probePassCache.entries()].sort((a, b) => a[1] - b[1])[0];
    if (oldest) probePassCache.delete(oldest[0]);
  }
}

function hasFreshProbePass(hash: string): boolean {
  const at = probePassCache.get(hash);
  if (!at) return false;
  if (Date.now() - at > PROBE_PASS_TTL_MS) {
    probePassCache.delete(hash);
    return false;
  }
  return true;
}

function requiredConfigured(row: JenkinsSettingsRow): boolean {
  const token = tokenPlain(row);
  return Boolean(row.url && row.username && token.plain && row.workspace_root && row.node_label);
}

export function getJenkinsConfigView(): JenkinsConfigView {
  const row = readRow();
  const token = tokenPlain(row);
  const currentHash = currentProbeHash(row);
  return {
    url: row.url,
    username: row.username,
    tokenConfigured: Boolean(row.token_enc),
    tokenMasked: token.plain ? maskSecret(token.plain) : '',
    tokenDecryptable: token.decryptable,
    nodeLabel: row.node_label,
    jobPrefix: row.job_prefix,
    workspaceRoot: row.workspace_root,
    defaultBranch: row.default_branch,
    timeoutSec: row.timeout_sec,
    pollSec: row.poll_sec,
    configured: row.configured === 1,
    // 健康必须同时满足「已探测通过」与「当前指纹仍是那次通过的指纹」；任何字段变化都会失配。
    healthy: row.healthy === 1 && row.probe_hash === currentHash && token.decryptable,
    probeHash: row.probe_hash,
    healthCheckedAt: row.health_checked_at ?? '',
    updatedAt: row.updated_at,
  };
}

/** 写操作统一门禁：仅在 configured && healthy 时返回连接；否则抛 409 语义错误。 */
export function assertJenkinsReady(): JenkinsConnection {
  const view = getJenkinsConfigView();
  if (!view.configured || !view.healthy) throw new JenkinsNotReadyError();
  return getJenkinsConnection();
}

/** JenkinsClient 读取连接参数：Token 明文只在这里出现，任何日志都不得打印整个返回值。 */
export function getJenkinsConnection(): JenkinsConnection {
  const row = readRow();
  const token = tokenPlain(row);
  return {
    url: row.url,
    username: row.username,
    token: token.plain,
    nodeLabel: row.node_label,
    jobPrefix: row.job_prefix,
    workspaceRoot: row.workspace_root,
    defaultBranch: row.default_branch,
    timeoutSec: row.timeout_sec,
    pollSec: row.poll_sec,
    configured: row.configured === 1,
    healthy: row.healthy === 1,
    probeHash: row.probe_hash,
  };
}

export interface SaveJenkinsConfigInput {
  url?: string;
  username?: string;
  token?: string;
  clearToken?: boolean;
  nodeLabel?: string;
  jobPrefix?: string;
  workspaceRoot?: string;
  defaultBranch?: string;
  timeoutSec?: number;
  pollSec?: number;
}

/**
 * 保存配置。Token 留空=不改动；`clearToken=true` 才清空。
 * 任一连接相关字段变化都让 healthy 立即失效（AC-05），但保留 configured 以便界面区分
 * 「已保存 · 待检测」与「未配置」（AC-04）。探针通过后由 `markJenkinsProbeResult` 回写 healthy。
 */
export function saveJenkinsConfig(input: SaveJenkinsConfigInput): JenkinsConfigView {
  if (!input || typeof input !== 'object') throw new JenkinsConfigError('bad-url', '配置非法：请求体不是对象');
  const row = readRow();
  const changed: string[] = [];
  let tokenChanged: 'set' | 'clear' | 'unchanged' = 'unchanged';

  let nextUrl = row.url;
  if (input.url !== undefined) {
    if (typeof input.url !== 'string') throw new JenkinsConfigError('bad-url', 'Jenkins 地址非法：类型不是字符串');
    nextUrl = normalizeJenkinsUrl(input.url);
    if (nextUrl !== row.url) changed.push('url');
  }

  let nextUsername = row.username;
  if (input.username !== undefined) {
    if (typeof input.username !== 'string') throw new JenkinsConfigError('bad-username', '用户名非法：类型不是字符串');
    nextUsername = input.username.trim();
    if (nextUsername.length > 200) throw new JenkinsConfigError('bad-username', '用户名非法：最多 200 个字符');
    if (nextUsername !== row.username) changed.push('username');
  }

  let nextTokenEnc = row.token_enc;
  if (input.clearToken === true) {
    nextTokenEnc = '';
    if (row.token_enc) tokenChanged = 'clear';
    if (row.token_enc) changed.push('token');
  } else if (input.token !== undefined) {
    if (typeof input.token !== 'string') throw new JenkinsConfigError('bad-token', 'API Token 非法：类型不是字符串');
    const trimmed = input.token.trim();
    if (trimmed) {
      nextTokenEnc = encrypt(trimmed);
      tokenChanged = 'set';
      if (nextTokenEnc !== row.token_enc) changed.push('token');
    }
  }

  let nextNodeLabel = row.node_label;
  if (input.nodeLabel !== undefined) {
    if (typeof input.nodeLabel !== 'string') throw new JenkinsConfigError('bad-node-label', '节点标签非法：类型不是字符串');
    nextNodeLabel = input.nodeLabel.trim();
    if (nextNodeLabel.length > 100) throw new JenkinsConfigError('bad-node-label', '节点标签非法：最多 100 个字符');
    if (nextNodeLabel !== row.node_label) changed.push('nodeLabel');
  }

  let nextJobPrefix = row.job_prefix;
  if (input.jobPrefix !== undefined) {
    if (typeof input.jobPrefix !== 'string') throw new JenkinsConfigError('bad-job-prefix', 'Job 前缀非法：类型不是字符串');
    nextJobPrefix = normalizeJobPrefix(input.jobPrefix);
    if (nextJobPrefix !== row.job_prefix) changed.push('jobPrefix');
  }

  let nextWorkspaceRoot = row.workspace_root;
  if (input.workspaceRoot !== undefined) {
    if (typeof input.workspaceRoot !== 'string') throw new JenkinsConfigError('bad-workspace-root', '工作目录非法：类型不是字符串');
    nextWorkspaceRoot = normalizeWorkspaceRoot(input.workspaceRoot);
    if (nextWorkspaceRoot !== row.workspace_root) changed.push('workspaceRoot');
  }

  let nextBranch = row.default_branch;
  if (input.defaultBranch !== undefined) {
    if (typeof input.defaultBranch !== 'string') throw new JenkinsConfigError('bad-branch', '默认分支非法：类型不是字符串');
    nextBranch = normalizeBranch(input.defaultBranch);
    if (nextBranch !== row.default_branch) changed.push('defaultBranch');
  }

  let nextTimeout = row.timeout_sec;
  if (input.timeoutSec !== undefined) {
    nextTimeout = normalizeTimeoutSec(input.timeoutSec);
    if (nextTimeout !== row.timeout_sec) changed.push('timeoutSec');
  }

  let nextPoll = row.poll_sec;
  if (input.pollSec !== undefined) {
    nextPoll = normalizePollSec(input.pollSec);
    if (nextPoll !== row.poll_sec) changed.push('pollSec');
  }

  const nextRow: JenkinsSettingsRow = {
    ...row, url: nextUrl, username: nextUsername, token_enc: nextTokenEnc,
    node_label: nextNodeLabel, job_prefix: nextJobPrefix, workspace_root: nextWorkspaceRoot,
    default_branch: nextBranch, timeout_sec: nextTimeout, poll_sec: nextPoll,
  };
  nextRow.configured = requiredConfigured(nextRow) ? 1 : 0;
  const tokenForHash = tokenPlain(nextRow).plain;
  const nextHash = computeProbeHash({
    url: nextRow.url, username: nextRow.username, token: tokenForHash, nodeLabel: nextRow.node_label,
    jobPrefix: nextRow.job_prefix, workspaceRoot: nextRow.workspace_root,
    defaultBranch: nextRow.default_branch, timeoutSec: nextRow.timeout_sec, pollSec: nextRow.poll_sec,
  });
  // AC-03：探针 4/4 通过后保存同一份草稿，healthy 立即为 true；AC-05：字段变化后新指纹不在
  // 通过缓存，healthy 立即为 false。已在库中且指纹一致的旧健康状态也保留，避免「再点保存」误降级。
  const probePassed = nextRow.configured === 1
    && (hasFreshProbePass(nextHash) || (row.healthy === 1 && row.probe_hash === nextHash && tokenPlain(nextRow).decryptable));
  nextRow.healthy = probePassed ? 1 : 0;
  nextRow.probe_hash = probePassed ? nextHash : '';
  nextRow.health_checked_at = probePassed ? (row.health_checked_at ?? nowIso()) : null;

  const saved = writeRow(nextRow);
  recordJenkinsAudit('settings.jenkins.save', 'jenkins', {
    changed,
    tokenChanged,
    configured: saved.configured === 1,
    healthy: saved.healthy === 1,
  });
  return getJenkinsConfigView();
}

/** 探针通过后把 four-probe 结果落到 settings；probeHash 由调用方按当前草稿/已存配置计算传入。 */
export function markJenkinsProbeResult(probeHash: string, healthy: boolean): JenkinsConfigView {
  const row = readRow();
  if (healthy) markProbePass(probeHash);
  const next = writeRow({
    ...row,
    configured: requiredConfigured(row) ? 1 : 0,
    healthy: healthy && requiredConfigured(row) ? 1 : 0,
    probe_hash: healthy && requiredConfigured(row) ? probeHash : '',
    health_checked_at: nowIso(),
  });
  recordJenkinsAudit(healthy ? 'settings.jenkins.probe.ok' : 'settings.jenkins.probe.failed', 'jenkins', {
    probeHash,
    configured: next.configured === 1,
    healthy: next.healthy === 1,
  });
  return getJenkinsConfigView();
}

/** 显式清除 Token：独立审计 `token.clear`，并让配置/健康状态同步失效。 */
export function clearJenkinsToken(): JenkinsConfigView {
  const row = readRow();
  writeRow({
    ...row,
    token_enc: '',
    configured: 0,
    healthy: 0,
    probe_hash: '',
    health_checked_at: null,
  });
  recordJenkinsAudit('settings.jenkins.token.clear', 'jenkins', {});
  return getJenkinsConfigView();
}

/** 查看 Token 原文：必须显式二次确认；每次尝试都写审计（成功/失败都记），审计不含明文。 */
export function revealJenkinsToken(confirm: unknown): { token: string; revealedAt: string } {
  const revealedAt = nowIso();
  const row = readRow();
  if (confirm !== true) {
    recordJenkinsAudit('settings.jenkins.token.reveal', 'jenkins', { ok: false, note: 'confirm-required' });
    throw new JenkinsConfigError('confirm-required', '查看原文需要二次确认：请勾选确认后再试（此动作会写入审计记录）');
  }
  const token = tokenPlain(row);
  if (!token.plain) {
    recordJenkinsAudit('settings.jenkins.token.reveal', 'jenkins', {
      ok: false, note: token.decryptable ? 'no-token' : 'decrypt-failed',
    });
    throw new JenkinsConfigError('no-token', token.decryptable
      ? '尚未配置 API Token'
      : '既有 Token 密文无法解密（主密钥变更后需重新录入）');
  }
  recordJenkinsAudit('settings.jenkins.token.reveal', 'jenkins', { ok: true });
  return { token: token.plain, revealedAt };
}

export interface JenkinsAuditRow {
  id: string;
  event: string;
  actor: string;
  target: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

let lastAuditCleanupAt = 0;
/** FR-10：审计保留 90 天；启动时和每天首次写审计时清理，避免长期运行后无限增长。 */
export function cleanupJenkinsAudit(force = false): number {
  const now = Date.now();
  if (!force && now - lastAuditCleanupAt < 24 * 3600 * 1000) return 0;
  lastAuditCleanupAt = now;
  const cutoff = new Date(now - 90 * 24 * 3600 * 1000).toISOString();
  return getDb().prepare('DELETE FROM jenkins_audit WHERE created_at < ?').run(cutoff).changes;
}

export function recordJenkinsAudit(event: string, target: string, detail: Record<string, unknown>): void {
  cleanupJenkinsAudit();
  getDb().prepare(`INSERT INTO jenkins_audit (id, event, actor, target, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), event, 'local', target, JSON.stringify(detail), nowIso());
}

export function listJenkinsAudit(limit = 20): JenkinsAuditRow[] {
  const rows = getDb().prepare(`SELECT id, event, actor, target, detail_json, created_at
    FROM jenkins_audit ORDER BY created_at DESC LIMIT ?`).all(limit) as Array<{
    id: string; event: string; actor: string; target: string; detail_json: string; created_at: string;
  }>;
  return rows.map((r) => {
    let detail: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(r.detail_json) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) detail = parsed as Record<string, unknown>;
    } catch { /* 审计 detail 坏行不阻断列表 */ }
    return { id: r.id, event: r.event, actor: r.actor, target: r.target, detail, createdAt: r.created_at };
  });
}

/** 探针单请求超时统一 5 秒（PRD FR-2）；供后续 JenkinsClient/探针复用。 */
export const JENKINS_PROBE_TIMEOUT_MS = HTTP_TIMEOUT_MS;

export type JenkinsProbeKey = 'version' | 'auth' | 'node' | 'csrf';

export interface JenkinsProbe {
  key: JenkinsProbeKey;
  label: string;
  ok: boolean;
  value: string;
  hint: string;
}

export interface JenkinsProbeResult {
  probes: JenkinsProbe[];
  allOk: boolean;
  passed: number;
  probeHash: string;
  configured: boolean;
  healthy: boolean;
}

interface ProbeHttpResult {
  status: number;
  json: unknown;
  timedOut: boolean;
  error: string;
  versionHeader: string;
}

async function probeJson(url: string, conn: JenkinsConnection): Promise<ProbeHttpResult> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (conn.username || conn.token) {
    headers.Authorization = `Basic ${Buffer.from(`${conn.username}:${conn.token}`, 'utf8').toString('base64')}`;
  }
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) as unknown : null; } catch { json = null; }
    return {
      status: res.status, json, timedOut: false, error: '',
      versionHeader: (res.headers.get('x-jenkins') ?? '').trim(),
    };
  } catch (e) {
    const name = (e as Error)?.name;
    return {
      status: 0, json: null,
      timedOut: name === 'TimeoutError' || name === 'AbortError',
      error: (e as Error)?.message ?? String(e),
      versionHeader: '',
    };
  }
}

function probeValueError(r: ProbeHttpResult): string {
  if (r.timedOut) return `超时（${Math.round(HTTP_TIMEOUT_MS / 1000)}s）`;
  if (r.status) return `HTTP ${r.status}`;
  return `无法连接：${r.error}`;
}

function versionProbe(r: ProbeHttpResult): JenkinsProbe {
  const body = r.json as { version?: unknown } | null;
  // Jenkins 2.570 的 /api/json 不再返回 version，只在响应头 X-Jenkins 暴露版本。
  const version = r.versionHeader || (typeof body?.version === 'string' ? body.version.trim() : '');
  if (r.status === 200 && version) {
    return { key: 'version', label: '服务器版本', ok: true, value: `Jenkins ${version}`, hint: '' };
  }
  return {
    key: 'version', label: '服务器版本', ok: false,
    value: r.status === 200 ? '响应缺少 version / X-Jenkins' : probeValueError(r),
    hint: '确认地址与端口；HTTPS 证书是否受信',
  };
}

function authProbe(r: ProbeHttpResult): JenkinsProbe {
  const body = r.json as { id?: unknown } | null;
  const id = typeof body?.id === 'string' ? body.id.trim() : '';
  if (r.status === 200 && id) {
    return { key: 'auth', label: '认证与权限', ok: true, value: `用户 ${id}`, hint: '' };
  }
  return {
    key: 'auth', label: '认证与权限', ok: false,
    value: r.status === 200 ? '响应缺少用户 id' : probeValueError(r),
    hint: '检查用户名/API Token；Token 是否过期',
  };
}

function nodeProbe(r: ProbeHttpResult, label: string): JenkinsProbe {
  const body = r.json as { computer?: unknown } | null;
  const nodes = Array.isArray(body?.computer) ? body.computer as Array<Record<string, unknown>> : [];
  const online = nodes.filter((n) => n?.offline !== true);
  const labelHit = label
    ? nodes.some((n) => Array.isArray(n?.assignedLabels)
      && (n.assignedLabels as Array<Record<string, unknown>>).some((l) => l?.name === label))
    : false;
  if (r.status === 200 && nodes.length > 0 && (online.length > 0 || labelHit)) {
    return {
      key: 'node', label: '节点可用', ok: true,
      value: `在线 ${online.length}/${nodes.length}${labelHit && label ? ` · 命中标签 ${label}` : ''}`,
      hint: '',
    };
  }
  return {
    key: 'node', label: '节点可用', ok: false,
    value: r.status === 200 ? `无在线节点${label ? `或未命中标签 ${label}` : ''}` : probeValueError(r),
    hint: '在 Jenkins → 节点管理 启动 Agent；或改节点标签',
  };
}

function csrfProbe(r: ProbeHttpResult): JenkinsProbe {
  const body = r.json as { crumbRequestField?: unknown } | null;
  if (r.status === 404) {
    return { key: 'csrf', label: 'CSRF', ok: true, value: '未开启（API Token 模式可放行）', hint: '' };
  }
  if (r.status === 200 && typeof body?.crumbRequestField === 'string' && body.crumbRequestField.trim()) {
    return { key: 'csrf', label: 'CSRF', ok: true, value: `已开启 · ${body.crumbRequestField}`, hint: '' };
  }
  return {
    key: 'csrf', label: 'CSRF', ok: false, value: probeValueError(r),
    hint: '已开启 CSRF：需允许 API Token 访问；确认反向代理未剥离 Header',
  };
}

/**
 * 四项探针：用草稿连接参数并行请求，不落库；全部完成后汇总 4/4。
 * 若草稿与已保存配置指纹一致，顺带把健康状态落库（成功→healthy=true，失败→false）。
 */
export async function testJenkinsProbes(input: {
  url?: string; username?: string; token?: string; nodeLabel?: string; jobPrefix?: string;
  workspaceRoot?: string; defaultBranch?: string; timeoutSec?: number; pollSec?: number;
}): Promise<JenkinsProbeResult> {
  const conn = draftJenkinsConnection(input ?? {});
  const hash = computeProbeHash({
    url: conn.url, username: conn.username, token: conn.token, nodeLabel: conn.nodeLabel,
    jobPrefix: conn.jobPrefix, workspaceRoot: conn.workspaceRoot,
    defaultBranch: conn.defaultBranch, timeoutSec: conn.timeoutSec, pollSec: conn.pollSec,
  });

  if (!conn.url) {
    const missing = '未填写 Jenkins 地址';
    const probes: JenkinsProbe[] = [
      { key: 'version', label: '服务器版本', ok: false, value: missing, hint: '请先填写 Jenkins 地址' },
      { key: 'auth', label: '认证与权限', ok: false, value: missing, hint: '请先填写 Jenkins 地址' },
      { key: 'node', label: '节点可用', ok: false, value: missing, hint: '请先填写 Jenkins 地址' },
      { key: 'csrf', label: 'CSRF', ok: false, value: missing, hint: '请先填写 Jenkins 地址' },
    ];
    return { probes, allOk: false, passed: 0, probeHash: hash, configured: getJenkinsConfigView().configured, healthy: false };
  }

  const [version, auth, node, csrf] = await Promise.all([
    probeJson(`${conn.url}/api/json`, conn).then(versionProbe),
    probeJson(`${conn.url}/me/api/json`, conn).then(authProbe),
    probeJson(`${conn.url}/computer/api/json`, conn).then((r) => nodeProbe(r, conn.nodeLabel)),
    probeJson(`${conn.url}/crumbIssuer/api/json`, conn).then(csrfProbe),
  ]);
  const probes = [version, auth, node, csrf];
  const passed = probes.filter((p) => p.ok).length;
  const allOk = passed === probes.length;

  const savedHash = currentProbeHash(readRow());
  if (hash === savedHash) {
    markJenkinsProbeResult(hash, allOk);
  } else if (allOk) {
    // 草稿测试通过：记住指纹，用户随后保存同一份配置时直接得到 healthy=true。
    markProbePass(hash);
  }

  const view = getJenkinsConfigView();
  return { probes, allOk, passed, probeHash: hash, configured: view.configured, healthy: view.healthy };
}

/** 供 T06677 草稿探针：未保存的地址/用户名/Token 也能构造连接参数。 */
export function draftJenkinsConnection(input: {
  url?: string; username?: string; token?: string; nodeLabel?: string; jobPrefix?: string;
  workspaceRoot?: string; defaultBranch?: string; timeoutSec?: number; pollSec?: number;
}): JenkinsConnection {
  const saved = getJenkinsConnection();
  const token = typeof input.token === 'string' && input.token.trim() ? input.token.trim() : saved.token;
  return {
    ...saved,
    url: typeof input.url === 'string' ? normalizeJenkinsUrl(input.url) : saved.url,
    username: typeof input.username === 'string' ? input.username.trim() : saved.username,
    token,
    nodeLabel: typeof input.nodeLabel === 'string' ? input.nodeLabel.trim() : saved.nodeLabel,
    jobPrefix: typeof input.jobPrefix === 'string' ? normalizeJobPrefix(input.jobPrefix) : saved.jobPrefix,
    workspaceRoot: typeof input.workspaceRoot === 'string' ? normalizeWorkspaceRoot(input.workspaceRoot) : saved.workspaceRoot,
    defaultBranch: typeof input.defaultBranch === 'string' ? normalizeBranch(input.defaultBranch) : saved.defaultBranch,
    timeoutSec: input.timeoutSec !== undefined ? normalizeTimeoutSec(input.timeoutSec) : saved.timeoutSec,
    pollSec: input.pollSec !== undefined ? normalizePollSec(input.pollSec) : saved.pollSec,
  };
}
