/**
 * T06503（十一期 M5.2 / PRD §4.10/§4.14、FR-PERM-03、AC-26）：
 * 测试分析与执行成本预算、并发/失败熔断。
 *
 * 口径：
 *  - 配置存 AppSettings `test.budget.config`，仅 `test:admin/config.budget` 可改；
 *  - 分析：节点数上限 + 超时 + 估算 token 上限；超限抛 429 TEST_429_ANALYSIS_BUDGET / TEST_429_ANALYSIS_TIMEOUT；
 *  - 执行：同项目同类型活跃 run 并发上限、当月成本上限、连续失败熔断；超限抛 429 TEST_429_RUN_BUDGET / TEST_429_CIRCUIT_OPEN；
 *  - 默认阈值宽松（不改变既有生产口径），管理员可收紧；所有拒绝写审计。
 */
import { getDb } from '../db/connection';
import { getSetting, setSetting } from './AppSettings';
import { writeTestAudit } from './TestMapService';

export class TestBudgetError extends Error {
  code: string;
  status: number;
  detail?: Record<string, unknown>;
  constructor(code: string, status: number, message: string, detail?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.detail = detail;
    this.name = 'TestBudgetError';
  }
}

export interface TestBudgetConfig {
  analysisMaxNodes: number;
  analysisTimeoutMs: number;
  analysisMaxTokens: number;
  runMaxConcurrent: number;
  runMonthlyCost: number;
  circuitFailureThreshold: number;
}

const KEY = 'test.budget.config';
const DEFAULTS: TestBudgetConfig = {
  analysisMaxNodes: 1000,
  analysisTimeoutMs: 180_000,
  analysisMaxTokens: 200_000,
  runMaxConcurrent: 20,
  runMonthlyCost: 1000,
  circuitFailureThreshold: 10,
};

function num(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
}

export function getTestBudget(): TestBudgetConfig {
  let parsed: Partial<TestBudgetConfig> = {};
  try { parsed = JSON.parse(getSetting(KEY) || '{}') as Partial<TestBudgetConfig>; } catch { parsed = {}; }
  return {
    analysisMaxNodes: num(parsed.analysisMaxNodes, DEFAULTS.analysisMaxNodes, 10, 20_000),
    analysisTimeoutMs: num(parsed.analysisTimeoutMs, DEFAULTS.analysisTimeoutMs, 5_000, 1_800_000),
    analysisMaxTokens: num(parsed.analysisMaxTokens, DEFAULTS.analysisMaxTokens, 1_000, 20_000_000),
    runMaxConcurrent: num(parsed.runMaxConcurrent, DEFAULTS.runMaxConcurrent, 1, 200),
    runMonthlyCost: num(parsed.runMonthlyCost, DEFAULTS.runMonthlyCost, 0, 1_000_000),
    circuitFailureThreshold: num(parsed.circuitFailureThreshold, DEFAULTS.circuitFailureThreshold, 1, 100),
  };
}

export function updateTestBudget(patch: Partial<TestBudgetConfig>, actor = 'local'): TestBudgetConfig {
  const current = getTestBudget();
  const next: TestBudgetConfig = { ...current };
  for (const key of Object.keys(DEFAULTS) as Array<keyof TestBudgetConfig>) {
    if (patch[key] !== undefined) next[key] = num(patch[key], current[key], key === 'runMonthlyCost' ? 0 : 1, key === 'analysisTimeoutMs' ? 1_800_000 : key === 'analysisMaxTokens' ? 20_000_000 : 20_000);
  }
  setSetting(KEY, JSON.stringify(next));
  writeTestAudit('ui', 'config.budget.update', 'setting', KEY, { before: current, after: next }, actor);
  return next;
}

interface ActiveRunRow { status: string; cost: number | null; created_at: string; started_at: string | null }

/** 当前用量与熔断状态（看板/设置页展示）。 */
export function budgetUsage(projectId: string, testType: 'ui' | 'performance'): Record<string, unknown> {
  const db = getDb();
  const cfg = getTestBudget();
  const monthStart = `${new Date().toISOString().slice(0, 7)}-01T00:00:00.000Z`;
  const active = db.prepare("SELECT COUNT(*) AS n FROM test_runs WHERE project_id=? AND test_type=? AND status IN ('queued','running','optimizing')")
    .get(projectId, testType) as { n: number };
  const monthCost = db.prepare("SELECT COALESCE(SUM(cost),0) AS cost FROM test_runs WHERE project_id=? AND test_type=? AND created_at>=?")
    .get(projectId, testType, monthStart) as { cost: number };
  const recent = db.prepare(
    `SELECT status FROM test_runs WHERE project_id=? AND test_type=? AND status IN ('passed','failed','blocked','aborted')
     ORDER BY COALESCE(ended_at,updated_at) DESC LIMIT ?`,
  ).all(projectId, testType, cfg.circuitFailureThreshold) as Array<{ status: string }>;
  let consecutiveFail = 0;
  for (const r of recent) { if (r.status === 'passed') break; consecutiveFail += 1; }
  return {
    projectId, testType, config: cfg,
    activeRuns: Number(active.n), monthlyCost: Number(monthCost.cost),
    consecutiveFailures: consecutiveFail,
    circuitOpen: consecutiveFail >= cfg.circuitFailureThreshold,
    remainingRuns: Math.max(0, cfg.runMaxConcurrent - Number(active.n)),
    remainingCost: Math.max(0, Number((cfg.runMonthlyCost - Number(monthCost.cost)).toFixed(4))),
    monthStart,
  };
}

/** 领取前闸门：并发/月成本/连续失败熔断。 */
export function assertCanClaim(projectId: string, testType: 'ui' | 'performance', actor = 'agent'): void {
  const usage = budgetUsage(projectId, testType);
  const cfg = usage.config as TestBudgetConfig;
  if (usage.circuitOpen) {
    writeTestAudit(testType, 'budget.circuit_reject', 'project', projectId, { consecutiveFailures: usage.consecutiveFailures, threshold: cfg.circuitFailureThreshold }, actor);
    throw new TestBudgetError('TEST_429_CIRCUIT_OPEN', 429, `连续失败 ${usage.consecutiveFailures} 次，熔断中`, usage);
  }
  if (Number(usage.activeRuns) >= cfg.runMaxConcurrent) {
    writeTestAudit(testType, 'budget.concurrent_reject', 'project', projectId, { activeRuns: usage.activeRuns, limit: cfg.runMaxConcurrent }, actor);
    throw new TestBudgetError('TEST_429_RUN_BUDGET', 429, `并发运行 ${usage.activeRuns} 已达上限 ${cfg.runMaxConcurrent}`, usage);
  }
  if (Number(usage.monthlyCost) >= cfg.runMonthlyCost && cfg.runMonthlyCost > 0) {
    writeTestAudit(testType, 'budget.cost_reject', 'project', projectId, { monthlyCost: usage.monthlyCost, limit: cfg.runMonthlyCost }, actor);
    throw new TestBudgetError('TEST_429_RUN_BUDGET', 429, `当月执行成本 ${usage.monthlyCost} 已达上限 ${cfg.runMonthlyCost}`, usage);
  }
}

/** 分析前/解析后闸门；节点超限或估算 token 超限直接中止。 */
export function assertAnalysisBudget(projectId: string, nodeCount: number | null, estimatedTokens: number | null, actor = 'agent'): void {
  const cfg = getTestBudget();
  if (nodeCount !== null && nodeCount > cfg.analysisMaxNodes) {
    writeTestAudit('ui', 'budget.analysis_reject', 'project', projectId, { reason: 'nodes', nodeCount, limit: cfg.analysisMaxNodes }, actor);
    throw new TestBudgetError('TEST_429_ANALYSIS_BUDGET', 429, `分析节点 ${nodeCount} 超过上限 ${cfg.analysisMaxNodes}`, { nodeCount, limit: cfg.analysisMaxNodes });
  }
  if (estimatedTokens !== null && estimatedTokens > cfg.analysisMaxTokens) {
    writeTestAudit('ui', 'budget.analysis_reject', 'project', projectId, { reason: 'tokens', estimatedTokens, limit: cfg.analysisMaxTokens }, actor);
    throw new TestBudgetError('TEST_429_ANALYSIS_BUDGET', 429, `分析估算 ${estimatedTokens} tokens 超过上限 ${cfg.analysisMaxTokens}`, { estimatedTokens, limit: cfg.analysisMaxTokens });
  }
}

/** 以超时熔断包裹分析步骤；超时抛 429。 */
export async function withAnalysisDeadline<T>(promise: Promise<T>, projectId: string, actor = 'agent'): Promise<T> {
  const cfg = getTestBudget();
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          writeTestAudit('ui', 'budget.analysis_timeout', 'project', projectId, { timeoutMs: cfg.analysisTimeoutMs }, actor);
          reject(new TestBudgetError('TEST_429_ANALYSIS_TIMEOUT', 429, `分析超时 ${cfg.analysisTimeoutMs}ms`, { timeoutMs: cfg.analysisTimeoutMs }));
        }, cfg.analysisTimeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
