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
  const value = (raw ?? '').trim().replace(/\\/g, '/');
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

function requiredConfigured(row: JenkinsSettingsRow): boolean {
  const token = tokenPlain(row);
  return Boolean(row.url && row.username && token.plain && row.workspace_root && row.node_label);
}

export function getJenkinsConfigView(): JenkinsConfigView {
  const row = readRow();
  const token = tokenPlain(row);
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
    healthy: row.healthy === 1,
    probeHash: row.probe_hash,
    healthCheckedAt: row.health_checked_at ?? '',
    updatedAt: row.updated_at,
  };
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
  if (changed.length > 0) {
    // AC-04/AC-05：已保存未检测不能冒充已连接；探针通过前 healthy 一律 false。
    nextRow.healthy = 0;
    nextRow.probe_hash = '';
    nextRow.health_checked_at = null;
  } else if (row.configured === 1 && nextRow.configured === 0) {
    // 清空任一必填字段后也不应继续宣称健康。
    nextRow.healthy = 0;
    nextRow.probe_hash = '';
    nextRow.health_checked_at = null;
  }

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
  const next = writeRow({
    ...row,
    configured: requiredConfigured(row) ? 1 : 0,
    healthy: healthy && requiredConfigured(row) ? 1 : 0,
    probe_hash: probeHash,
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

export function recordJenkinsAudit(event: string, target: string, detail: Record<string, unknown>): void {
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
  };
}
