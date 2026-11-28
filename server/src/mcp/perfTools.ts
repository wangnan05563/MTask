import { z } from 'zod';
import { McpServer, type CallToolResult } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getDb } from '../db/connection';
import { loadTunnelConfig } from '../tunnel/tunnel-config';
import { probePerfEnv } from '../services/PerfEnvService';
import { createPerfRun } from '../services/PerfRunService';
import { buildResultView } from '../services/PerfReportService';
import { requestPerfStop } from '../services/PerfRunControlService';
import { writebackPerfRun } from '../services/PerfWritebackService';

/**
 * T06654（PRD §7.5 / AC-25）：6 个 mtask_perf_* Agent 工具。
 *
 * 与卡片复用同一份 perf_runs / perf_endpoints 数据，不另建执行或结论口径：
 * env→PerfEnvService、start→PerfRunService、status/report→PerfReportService、
 * abort→PerfRunControlService、writeback→PerfWritebackService。
 * 权限按 L-10 方案 A：读类需有效 token；写类需 legacy `scope=write` 或 test:write/admin。
 */

const json = (value: unknown) => JSON.stringify(value, null, 2);
function ok(text: string, data?: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text }], structuredContent: data ?? {} };
}
function fail(msg: string): CallToolResult {
  return { content: [{ type: 'text', text: `错误：${msg}` }], isError: true };
}
function failError(e: unknown): CallToolResult {
  const code = String((e as { code?: unknown })?.code ?? '');
  const msg = e instanceof Error ? e.message : String(e);
  return fail(code ? `${code}: ${msg}` : msg);
}

export class PerfToolError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
    this.name = 'PerfToolError';
  }
}
export class PerfToolScopeError extends PerfToolError {
  constructor(message: string) { super('PERF_403_SCOPE', message, 403); this.name = 'PerfToolScopeError'; }
}

/** L-10 方案 A：主令牌/无令牌放行；api_tokens 读类有效即可，写类要求 write 或 test:write/admin。 */
export function assertPerfToolAccess(token: string, write: boolean): void {
  const master = loadTunnelConfig().accessToken;
  if (!master || !token || token === master) return;
  const row = getDb().prepare('SELECT scope, scopes FROM api_tokens WHERE token = ? AND enabled = 1')
    .get(token) as { scope?: string | null; scopes?: string | null } | undefined;
  if (!row) throw new PerfToolScopeError('凭据无效或已停用');
  if (!write) return;
  let scopes: string[] = [];
  try { const parsed = JSON.parse(String(row.scopes ?? '[]')); if (Array.isArray(parsed)) scopes = parsed.map(String); } catch { scopes = []; }
  const writeAllowed = String(row.scope ?? '') === 'write' || scopes.includes('test:write') || scopes.includes('test:admin');
  if (!writeAllowed) throw new PerfToolScopeError('凭据缺少 tasks:write 同级写权限（scope=write）');
}

async function guard<T>(token: string, write: boolean, fn: () => T | Promise<T>): Promise<T> {
  assertPerfToolAccess(token, write);
  return await fn();
}

export async function perfEnvTool(token: string, args: { projectId: string; force?: boolean }) {
  return await guard(token, false, () => probePerfEnv(args.projectId, args.force === true));
}

export async function perfRunStartTool(token: string, args: Record<string, unknown>) {
  return await guard(token, true, async () => {
    const row = await createPerfRun({ ...args, createdBy: 'mcp' });
    return { runId: row.id, run: row, execution: 'queued', note: 'run 已落库；真实阶段执行由执行器接管，状态请用 mtask_perf_run_status 轮询。' };
  });
}

export function perfRunStatusTool(token: string, args: { runId: string }) {
  return guard(token, false, () => {
    const row = getDb().prepare(`SELECT id, status, stage, stage_idx, created_at, finished_at, gate_result
      FROM perf_runs WHERE id = ? AND deleted_at IS NULL`).get(args.runId) as Record<string, unknown> | undefined;
    if (!row) throw new PerfToolError('PERF_404_RUN', '压测运行不存在', 404);
    let view: ReturnType<typeof buildResultView> | null = null;
    try { view = buildResultView(args.runId); } catch { view = null; }
    return {
      runId: String(row.id), status: row.status, stage: row.stage, stageIdx: row.stage_idx,
      gateResult: row.gate_result, createdAt: row.created_at, finishedAt: row.finished_at,
      overview: view?.overview ?? null, gate: view?.gate ?? null, failure: view?.failure ?? null,
      abort: view?.abort ?? null,
    };
  });
}

export function perfRunReportTool(token: string, args: { runId: string }) {
  return guard(token, false, () => buildResultView(args.runId));
}

export function perfRunAbortTool(token: string, args: { runId: string }) {
  return guard(token, true, () => {
    const receipt = requestPerfStop(args.runId);
    return { ...receipt, note: '中止只落请求标记；确认以 aborted 帧或 /perf/run/running 轮询为准，不提前宣称已回收。' };
  });
}

export function perfIssueWritebackTool(token: string, args: { runId: string; codes?: string[]; max?: number }) {
  return guard(token, true, () => writebackPerfRun(args.runId, { codes: args.codes, max: args.max ?? 50 }));
}

/** 注册 6 个工具到 MCP server；handler 只做参数整形，业务全部复用 REST 同一服务。 */
export function registerPerfTools(server: McpServer, accessToken = ''): void {
  server.registerTool('mtask_perf_env', {
    title: '压测环境探测',
    description: '读取项目压测环境（Java/JMeter/Python、JMX 清单、沙箱与 busyBy），只读；需有效 token。',
    inputSchema: {
      projectId: z.string().describe('项目 id'),
      force: z.boolean().optional().describe('跳过 60s 缓存强制重探'),
    },
  }, async ({ projectId, force }) => {
    try { return ok(json(await perfEnvTool(accessToken, { projectId, force }))); } catch (e) { return failError(e); }
  });

  server.registerTool('mtask_perf_run_start', {
    title: '发起压测 run',
    description: '按项目/目标地址/JMX/线程档发起一次 run，返回 runId；与卡片同一份 run 记录。写权限（tasks:write 同级）。',
    inputSchema: {
      projectId: z.string(), targetBaseUrl: z.string(), scenario: z.string(), jmxPath: z.string(),
      threads: z.number().int().min(1).max(1000), rampSec: z.number().int().min(0).max(600).optional(),
      durationSec: z.number().int().min(1).max(3600), mode: z.enum(['jmeter', 'python_replay', 'auto']).optional(),
      sandbox: z.object({ enabled: z.boolean().optional(), port: z.number().int().optional(), cwd: z.string().optional() }).optional(),
      auth: z.object({ from: z.enum(['env', 'file', 'literal']).optional(), ref: z.string().optional(), token: z.string().optional() }).optional(),
      gate: z.object({ errPct: z.number().optional(), p95Ms: z.number().optional() }).optional(),
      baselineRunId: z.string().optional(), taskId: z.string().optional(),
    },
  }, async (args) => {
    try {
      const data = await perfRunStartTool(accessToken, args as Record<string, unknown>);
      return ok(json(data), data as unknown as Record<string, unknown>);
    } catch (e) { return failError(e); }
  });

  server.registerTool('mtask_perf_run_status', {
    title: '压测 run 状态',
    description: '返回 run 状态/阶段/最近总览指标/门禁/中止视图；只读，与卡片同一份记录。',
    inputSchema: { runId: z.string() },
  }, async ({ runId }) => {
    try { return ok(json(await perfRunStatusTool(accessToken, { runId }))); } catch (e) { return failError(e); }
  });

  server.registerTool('mtask_perf_run_report', {
    title: '压测 run 结论',
    description: '返回总览/关键端点/全端点/门禁/结论声明/基线/资源；与卡片结论同源，只读。',
    inputSchema: { runId: z.string() },
  }, async ({ runId }) => {
    try { return ok(json(await perfRunReportTool(accessToken, { runId }))); } catch (e) { return failError(e); }
  });

  server.registerTool('mtask_perf_run_abort', {
    title: '中止压测 run',
    description: '发出中止请求并返回回执；不提前宣称进程/沙箱已回收，确认需 aborted 帧或状态轮询。写权限。',
    inputSchema: { runId: z.string() },
  }, async ({ runId }) => {
    try { return ok(json(await perfRunAbortTool(accessToken, { runId }))); } catch (e) { return failError(e); }
  });

  server.registerTool('mtask_perf_issue_writeback', {
    title: '压测缺陷回写',
    description: '把 run 的真实缺陷按码分布回写为待办，7 天内同指纹去重；写权限。',
    inputSchema: { runId: z.string(), codes: z.array(z.string()).optional(), max: z.number().int().min(1).max(200).optional() },
  }, async ({ runId, codes, max }) => {
    try { return ok(json(await perfIssueWritebackTool(accessToken, { runId, codes, max }))); } catch (e) { return failError(e); }
  });
}
