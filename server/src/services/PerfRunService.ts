import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { getDb } from '../db/connection';
import { getSetting } from './AppSettings';
import { engineSelectionFromEnv, PerfEngineError, type PerfEngineSelection } from './PerfEngineService';
import { probePerfEnv, resolvePerfNodeCode, type PerfMode } from './PerfEnvService';
import { writeTestAudit } from './TestMapService';
import { buildPerfConfigSnapshot, normalizePerfAuth, PerfTokenError, type PerfAuthRef } from './PerfTokenService';

/**
 * T06631（PRD §7.2 / §7.3）：POST /perf/run 的发起与参数校验。
 *
 * 这里只负责「校验 + 落一条 queued run」，真正执行由 T06634/T06635 的引擎与阶段机接管。
 * 沙箱端口与 dev/生产三分、写场景关闭沙箱二次确认是发起前的硬闸门；
 * 关闭沙箱的写场景确认后写 test_audit_logs（test_type=performance）。
 */

export type PerfRunStatus = 'queued' | 'running' | 'passed' | 'failed' | 'aborted' | 'blocked';
export type PerfRunMode = PerfMode | 'auto';

export interface PerfRunInput {
  projectId: string;
  taskId?: string | null;
  targetBaseUrl: string;
  auth?: PerfAuthRef | null;
  mode?: PerfRunMode;
  sandbox?: { enabled?: boolean; port?: number; cwd?: string } | null;
  scenario: string;
  jmxPath: string;
  /** T06656：由 phases[].node_code 解析，不允许调用方直接指定；缺省 null 不联动。 */
  nodeCode?: string | null;
  profile?: string;
  threads: number;
  rampSec: number;
  durationSec: number;
  gate?: { errPct?: number | null; p95Ms?: number | null } | null;
  resourceMonitor?: { enabled?: boolean; sampleIntervalSec?: number; maxRssMb?: number } | null;
  baselineRunId?: string | null;
  writeback?: { enabled?: boolean; codes?: string[]; max?: number } | null;
  confirmSandboxOff?: boolean;
  createdBy?: string;
}

export interface PerfRunRow {
  id: string;
  project_id: string;
  status: PerfRunStatus;
  stage: string;
  stage_idx: number;
  target_base_url: string;
  sandbox_port: number | null;
  jmx_sha256: string;
  created_at: string;
  /** T06634：落库的是实际生效引擎；requestedMode 保留在 config_snapshot。 */
  mode: PerfMode;
  engineLabel: string;
  engineFallback: boolean;
  /** T06653：literal 只回掩码引用，不回明文。 */
  authDisplay?: PerfAuthRef | null;
}

export class PerfRunError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly hint?: string) {
    super(message);
    this.name = 'PerfRunError';
  }
}

function fail(status: number, code: string, message: string, hint?: string): never {
  throw new PerfRunError(status, code, message, hint);
}

function intField(value: unknown, field: string, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) fail(400, 'PERF_400_PARAM', `${field} 必须是 ${min}~${max} 的整数`, `请修正 ${field} 后重试`);
  return n;
}

export function requireHttpUrl(raw: string, field = 'targetBaseUrl'): string {
  const value = String(raw ?? '').trim();
  if (!value) fail(400, 'PERF_400_TARGET', `${field} 不能为空`, '请填写 http/https 目标地址');
  let url: URL;
  try { url = new URL(value); } catch { fail(400, 'PERF_400_TARGET', `${field} 不是合法 URL`, '示例：http://127.0.0.1:8011'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail(400, 'PERF_400_TARGET', `${field} 只允许 http/https`, '请以 http:// 或 https:// 开头');
  if (url.username || url.password) fail(400, 'PERF_400_TARGET', `${field} 不能内嵌账号密码`, '认证信息请走 auth 配置，避免进入日志');
  return value;
}

/** 允许 {port} 占位：沙箱开启时替换为沙箱端口；沙箱关闭时无端口可替换则拒绝。 */
export function resolveTargetUrl(raw: string, sandboxEnabled: boolean, sandboxPort: number): string {
  const value = String(raw ?? '').trim();
  if (!value) fail(400, 'PERF_400_TARGET', 'targetBaseUrl 不能为空', '请填写 http/https 目标地址');
  if (!value.includes('{port}')) return requireHttpUrl(value);
  if (!sandboxEnabled) fail(400, 'PERF_400_TARGET_PORT', '目标地址含 {port}，但沙箱关闭时没有可替换端口', '请开启沙箱或写成明确端口');
  return requireHttpUrl(value.replaceAll('{port}', String(sandboxPort)));
}

function workspaceForProject(projectId: string): string {
  const row = getDb().prepare('SELECT workspace_path FROM projects WHERE id = ?').get(projectId) as { workspace_path?: string | null } | undefined;
  return (row?.workspace_path ?? '').trim();
}

function resolveJmx(workspace: string, jmxPathRaw: string): { path: string; sha256: string } {
  const raw = String(jmxPathRaw ?? '').trim();
  if (!raw) fail(400, 'PERF_400_JMX', 'jmxPath 不能为空', '请选择项目内的 .jmx 脚本');
  if (!workspace) fail(400, 'PERF_400_WORKSPACE', '项目未绑定工作空间，无法读取 JMX', '请先为项目设置工作空间');
  const root = path.resolve(workspace);
  const full = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
  if (full !== root && !full.startsWith(root + path.sep)) fail(400, 'PERF_403_JMX_PATH', 'JMX 路径越出项目工作空间', '只允许项目工作空间内的脚本');
  if (!full.toLowerCase().endsWith('.jmx')) fail(400, 'PERF_400_JMX', '只允许 .jmx 脚本');
  if (!existsSync(full) || !statSync(full).isFile()) fail(404, 'PERF_404_JMX', `JMX 不存在：${raw}`, '请刷新脚本列表后重选');
  const content = readFileSync(full, 'utf8');
  if (!/<TestPlan\b/i.test(content)) fail(400, 'PERF_JMX_INVALID', 'JMX 缺少 TestPlan 根节点', '请用 JMeter 保存合法 TestPlan');
  return { path: path.relative(root, full).split(path.sep).join('/'), sha256: createHash('sha256').update(content).digest('hex') };
}

function sandboxDefaults(): { enabled: boolean; port: number; cwd: string } {
  return {
    enabled: getSetting('perf.sandboxEnabled') !== '0',
    port: Number((getSetting('perf.sandboxPort') ?? '8011').trim()) || 8011,
    cwd: (getSetting('perf.sandboxCwd') ?? 'perf/sandbox').trim() || 'perf/sandbox',
  };
}

function portOfSetting(key: string, fallback: number): number {
  const n = Number((getSetting(key) ?? '').trim());
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : fallback;
}

function gateValue(value: unknown, field: string, max: number): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0 || n > max) fail(400, 'PERF_400_GATE', `${field} 超出允许范围`, `${field} 需在 0~${max}`);
  return n;
}

export interface PerfRunValidation {
  input: PerfRunInput;
  targetBaseUrl: string;
  sandbox: { enabled: boolean; port: number; cwd: string };
  jmx: { path: string; sha256: string };
  isWrite: boolean;
  auditRequired: boolean;
  engine: PerfEngineSelection;
}

export async function validatePerfRun(body: Record<string, unknown>): Promise<PerfRunValidation> {
  const projectId = String(body.projectId ?? '').trim();
  if (!projectId) fail(400, 'PERF_400_PROJECT', 'projectId 不能为空', '请先选择项目');
  const project = getDb().prepare('SELECT id, archived, history_at FROM projects WHERE id = ?').get(projectId) as
    | { id: string; archived: number; history_at: string | null }
    | undefined;
  if (!project) fail(404, 'PERF_404_PROJECT', '项目不存在');
  if (project.archived || project.history_at) {
    fail(409, 'PERF_409_PROJECT_READONLY', '项目已沉淀/归档，性能历史只读，不能发起压测',
      '恢复项目到活跃态后再发起；历史结论与报告仍可查看/导出');
  }
  const scenario = String(body.scenario ?? '').trim();
  if (!scenario) fail(400, 'PERF_400_SCENARIO', 'scenario 不能为空', '请选择读/写场景');
  const threads = intField(body.threads, 'threads', 1, 1000);
  const rampSec = intField(body.rampSec ?? 0, 'rampSec', 0, 600);
  const durationSec = intField(body.durationSec, 'durationSec', 1, 3600);
  const defaults = sandboxDefaults();
  const sb = (body.sandbox ?? {}) as Record<string, unknown>;
  const sandboxEnabled = sb.enabled === undefined ? defaults.enabled : sb.enabled === true;
  const providedPort = sb.port === undefined ? null : intField(sb.port, 'sandbox.port', 0, 65535);
  const sandbox = {
    enabled: sandboxEnabled,
    port: sandboxEnabled ? (providedPort && providedPort > 0 ? providedPort : defaults.port) : 0,
    cwd: typeof sb.cwd === 'string' && sb.cwd.trim() ? sb.cwd.trim() : defaults.cwd,
  };
  const devPort = portOfSetting('perf.devPort', 3000);
  const prodPort = portOfSetting('perf.prodPort', 8001);
  if (sandbox.enabled && (sandbox.port === devPort || sandbox.port === prodPort)) {
    fail(400, 'PERF_400_SANDBOX_PORT_COLLISION', '沙箱端口必须与 dev/生产三分', `当前沙箱 ${sandbox.port} 与 dev ${devPort}/生产 ${prodPort} 冲突，请更换`);
  }
  const targetBaseUrl = resolveTargetUrl(String(body.targetBaseUrl ?? ''), sandbox.enabled, sandbox.port);
  const workspace = workspaceForProject(projectId);
  const jmx = resolveJmx(workspace, String(body.jmxPath ?? ''));
  const isWrite = /writ|write|写/i.test(scenario) || body.write === true;
  const auditRequired = isWrite && !sandbox.enabled;
  if (auditRequired && body.confirmSandboxOff !== true) {
    fail(409, 'PERF_400_CONFIRM_REQUIRED', '将在目标实例真实写数据，请确认后重试', '沙箱关闭的写场景必须二次确认');
  }
  const modeRaw = String(body.mode ?? 'auto').trim();
  const mode: PerfRunMode = modeRaw === 'jmeter' || modeRaw === 'python_replay' || modeRaw === 'auto' ? modeRaw : 'auto';
  const env = await probePerfEnv(projectId);
  let engine: PerfEngineSelection;
  try {
    engine = engineSelectionFromEnv(mode, env);
  } catch (e) {
    if (e instanceof PerfEngineError) fail(e.status, e.code, e.message, e.hint);
    throw e;
  }
  const gate = (body.gate ?? {}) as Record<string, unknown>;
  let auth: PerfAuthRef | null;
  try {
    auth = normalizePerfAuth(body.auth, projectId);
  } catch (e) {
    if (e instanceof PerfTokenError) fail(400, e.code, e.message, e.hint);
    throw e;
  }
  const input: PerfRunInput = {
    projectId,
    taskId: body.taskId ? String(body.taskId) : null,
    targetBaseUrl,
    auth,
    mode,
    sandbox,
    scenario,
    jmxPath: jmx.path,
    nodeCode: resolvePerfNodeCode(projectId, jmx.path),
    profile: typeof body.profile === 'string' ? body.profile : undefined,
    threads,
    rampSec,
    durationSec,
    gate: {
      errPct: gateValue(gate.errPct, 'gate.errPct', 100),
      p95Ms: gateValue(gate.p95Ms, 'gate.p95Ms', 10000),
    },
    resourceMonitor: (body.resourceMonitor ?? null) as PerfRunInput['resourceMonitor'],
    baselineRunId: body.baselineRunId ? String(body.baselineRunId) : null,
    writeback: (body.writeback ?? null) as PerfRunInput['writeback'],
    confirmSandboxOff: body.confirmSandboxOff === true,
    createdBy: typeof body.createdBy === 'string' && body.createdBy.trim() ? body.createdBy.trim() : 'local',
  };
  return { input, targetBaseUrl, sandbox, jmx, isWrite, auditRequired, engine };
}

/** T06638（FR-4.3）：同项目并发闸，默认 1、可配 2；超限直接 409，不排队。 */
export function perfConcurrencyLimit(): number {
  const n = Number((getSetting('perf.maxConcurrentRuns') ?? '1').trim());
  return Number.isInteger(n) && n >= 1 && n <= 2 ? n : 1;
}

export function countActivePerfRuns(projectId: string): number {
  const row = getDb().prepare(`SELECT COUNT(*) AS n FROM perf_runs WHERE project_id = ? AND status IN ('queued','running')`)
    .get(projectId) as { n: number };
  return Number(row?.n ?? 0);
}

/** 并发闸放行检查；返回当前活跃数与上限，便于日志与提示。 */
export function assertPerfConcurrencyAvailable(projectId: string): { active: number; limit: number } {
  const limit = perfConcurrencyLimit();
  const active = countActivePerfRuns(projectId);
  if (active >= limit) {
    fail(409, 'PERF_409_RUN_BUSY',
      `项目已有 ${active} 个压测在跑（上限 ${limit}）`,
      '不排队避免两个压测同时打满目标；请等待当前 run 结束后再发起');
  }
  return { active, limit };
}

export interface PerfRunPreview {
  dryRun: true;
  auditRequired: boolean;
  auditWritten: boolean;
  isWrite: boolean;
  targetBaseUrl: string;
  sandbox: { enabled: boolean; port: number; cwd: string };
  jmx: { path: string; sha256: string };
  engine: PerfEngineSelection;
  mode: PerfMode;
}

/**
 * T06645（AC-27）：只做发起前校验与「关闭沙箱的写场景」审计，不落 queued run。
 * 供卡片二次确认使用——执行器尚未接线时不能留下卡死的 queued run。
 */
export async function previewPerfRun(body: Record<string, unknown>): Promise<PerfRunPreview> {
  const v = await validatePerfRun(body);
  if (v.auditRequired) {
    writeTestAudit('performance', 'perf.sandbox_off', 'run', `perf-preview-${randomUUID()}`, {
      projectId: v.input.projectId, scenario: v.input.scenario, target: v.targetBaseUrl, jmxPath: v.jmx.path, preview: true,
    }, v.input.createdBy ?? 'local', 'user');
  }
  return {
    dryRun: true,
    auditRequired: v.auditRequired,
    auditWritten: v.auditRequired,
    isWrite: v.isWrite,
    targetBaseUrl: v.targetBaseUrl,
    sandbox: v.sandbox,
    jmx: v.jmx,
    engine: v.engine,
    mode: v.engine.mode,
  };
}

/** 校验通过后落 queued run；执行器由后续阶段机接手。 */
export async function createPerfRun(body: Record<string, unknown>): Promise<PerfRunRow> {
  const v = await validatePerfRun(body);
  const id = `perf-${randomUUID()}`;
  const now = new Date().toISOString();
  const input = v.input;
  const authRef = input.auth?.ref ?? null;
  const configSnapshot = buildPerfConfigSnapshot(
    { ...input, requestedMode: input.mode ?? 'auto', engine: v.engine },
    input.auth ?? null,
  );
  if (v.auditRequired) {
    writeTestAudit('performance', 'perf.sandbox_off', 'run', id, {
      projectId: input.projectId, scenario: input.scenario, target: v.targetBaseUrl, jmxPath: v.jmx.path,
    }, input.createdBy ?? 'local', 'user');
  }
  const db = getDb();
  // 先取写锁再数活跃 run，避免并发请求同时通过检查。
  db.transaction(() => {
    assertPerfConcurrencyAvailable(input.projectId);
    db.prepare(`INSERT INTO perf_runs
      (id, project_id, task_id, auth_ref, mode, target_base_url, sandbox_enabled, sandbox_port, scenario, node_code,
       jmx_path, jmx_sha256, threads, ramp_sec, duration_sec, gate_err_pct, gate_p95_ms, config_snapshot,
       status, stage, stage_idx, created_by, created_at, baseline_run_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'queued', 'preflight', -1, ?, ?, ?)`)
      .run(id, input.projectId, input.taskId ?? null, authRef, v.engine.mode, v.targetBaseUrl,
        v.sandbox.enabled ? 1 : 0, v.sandbox.enabled ? v.sandbox.port : null, input.scenario, input.nodeCode ?? null,
        v.jmx.path, v.jmx.sha256, input.threads, input.rampSec, input.durationSec,
        input.gate?.errPct ?? null, input.gate?.p95Ms ?? null, configSnapshot,
        input.createdBy ?? 'local', now, input.baselineRunId ?? null);
  }).immediate();
  return {
    id, project_id: input.projectId, status: 'queued', stage: 'preflight', stage_idx: -1,
    target_base_url: v.targetBaseUrl, sandbox_port: v.sandbox.enabled ? v.sandbox.port : null,
    jmx_sha256: v.jmx.sha256, created_at: now,
    mode: v.engine.mode, engineLabel: v.engine.label, engineFallback: v.engine.fallback,
    authDisplay: input.auth,
  };
}
