/**
 * T06501（十一期 M4.7 / PRD §4.5.3-4.5.4、FR-MON-06/08、FR-MAP-07、AC-23）：
 * 测试 KPI 单源计算与看板聚合。
 *
 * 口径（全部带 testType，禁止跨类型合并分子/分母）：
 *  - 覆盖率：active 地图节点按 node_code 去重；节点自身或后代有已确认测试任务即覆盖；加权=0.3 菜单+0.4 页面+0.3 功能；任一分母为 0 → null。
 *  - 通过率=passed/(passed+failed)，blocked/skipped 不进分母；0/0 → null。
 *  - FPR=任务首次非 aborted 终态 run 即 passed 的任务数/有首次 run 的任务数；重跑不算首次。
 *  - Flaky=最近 7 天同（任务,节点,指纹）执行≥3 次且既 pass 又 fail 的组合数 / 同口径 eligible 组合数。
 *  - 看板趋势近 14 天；Top 失败按节点聚合 failed assertion；成本按平台/模型/节点聚合。
 */
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';
import { resolveScope } from './TestScopeService';

export interface StatsInput {
  testType?: string;
  dimension?: string;
  projectId?: string;
  productKey?: string;
  windowDays?: number;
  trendDays?: number;
  /** T06504：按指定时点回溯 N 天（周报用），缺省当前时间。 */
  asOf?: string;
}

export interface KpiValue {
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  unit: string;
  formula: string;
  note?: string;
}

type NodeRow = {
  id: string; code: string; title: string; level: string; parent_id: string | null;
  health: string; map_id: string; project_id: string | null; status: string;
};

function ratio(numerator: number, denominator: number, unit: string, formula: string, note?: string): KpiValue {
  if (!denominator) return { value: null, numerator, denominator, unit, formula, note: note ?? 'N/A：分母为 0' };
  return { value: Number((numerator / denominator).toFixed(4)), numerator, denominator, unit, formula, ...(note ? { note } : {}) };
}

function flat(value: number | null, unit: string, formula: string): KpiValue {
  return { value, numerator: null, denominator: null, unit, formula };
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value === 'string') { try { return JSON.parse(value) as T; } catch { return fallback; } }
  return (value ?? fallback) as T;
}

export function getTestStats(input: StatsInput = {}): Record<string, unknown> {
  const scope = resolveScope({ dimension: input.dimension, projectId: input.projectId, productKey: input.productKey, testType: input.testType });
  const testType = scope.testType as TestType;
  const dimension = scope.dimension;
  const projectIds = scope.projectIds;
  const productKey = scope.productKey;
  const windowDays = Math.min(Math.max(Number(input.windowDays ?? 7), 1), 90);
  const trendDays = Math.min(Math.max(Number(input.trendDays ?? 14), 1), 90);
  const db = getDb();
  const asOfRaw = input.asOf ? new Date(input.asOf) : new Date();
  const now = Number.isNaN(asOfRaw.getTime()) ? new Date() : asOfRaw;
  const windowStart = new Date(now.getTime() - windowDays * 86400_000).toISOString();
  const trendStart = new Date(now.getTime() - (trendDays - 1) * 86400_000).toISOString().slice(0, 10);

  // ---------- 地图与节点 ----------
  let maps: Array<{ id: string; project_id: string | null; scope_key: string; map_scope: string }> = [];
  if (dimension === 'product' && productKey) {
    const productMap = db.prepare("SELECT id,project_id,scope_key,map_scope FROM test_maps WHERE test_type=? AND map_scope='product' AND scope_key=? AND is_active=1")
      .get(testType, `product:${productKey}`) as { id: string; project_id: string | null; scope_key: string; map_scope: string } | undefined;
    if (productMap) maps.push(productMap);
  }
  if (maps.length === 0 && projectIds.length > 0) {
    maps = db.prepare(
      `SELECT id,project_id,scope_key,map_scope FROM test_maps WHERE test_type=? AND map_scope='project' AND is_active=1 AND project_id IN (${projectIds.map(() => '?').join(',')})`,
    ).all(testType, ...projectIds) as Array<{ id: string; project_id: string | null; scope_key: string; map_scope: string }>;
  }
  const mapIds = maps.map((m) => m.id);
  let nodes: NodeRow[] = [];
  if (mapIds.length > 0) {
    nodes = db.prepare(
      `SELECT id,code,title,level,parent_id,health,map_id,project_id,status FROM test_map_nodes
       WHERE test_type=? AND map_id IN (${mapIds.map(() => '?').join(',')}) ORDER BY sort_order ASC, code ASC`,
    ).all(testType, ...mapIds) as NodeRow[];
  }
  // 同 node_code 去重（产品地图 variants / 多项目聚合）：保留最差 health，父节点取第一条。
  const deduped: NodeRow[] = [];
  const seenCode = new Map<string, NodeRow>();
  const healthRank: Record<string, number> = { red: 4, flaky: 3, stale: 2, untested: 1, green: 0 };
  for (const n of nodes) {
    const key = n.code || n.id;
    const prev = seenCode.get(key);
    if (!prev) { seenCode.set(key, n); deduped.push(n); }
    else if ((healthRank[n.health] ?? 0) > (healthRank[prev.health] ?? 0)) prev.health = n.health;
  }
  const nodeById = new Map(deduped.map((n) => [n.id, n]));
  const nodeIds = deduped.map((n) => n.id);

  // 已确认测试任务：test_task_meta 存在且任务未删除
  const confirmed = new Set<string>();
  if (nodeIds.length > 0) {
    const rows = db.prepare(
      `SELECT m.node_id FROM test_task_meta m JOIN tasks t ON t.id=m.task_id
       WHERE m.test_type=? AND m.node_id IS NOT NULL AND m.node_id IN (${nodeIds.map(() => '?').join(',')})`,
    ).all(testType, ...nodeIds) as Array<{ node_id: string }>;
    for (const r of rows) confirmed.add(r.node_id);
  }
  // 祖先覆盖：自身或后代有任务
  const covered = new Set<string>(confirmed);
  for (const id of confirmed) {
    let cur = nodeById.get(id)?.parent_id ?? null;
    for (let depth = 0; depth < 10 && cur; depth += 1) {
      covered.add(cur);
      cur = nodeById.get(cur)?.parent_id ?? null;
    }
  }
  const levelCount = (level: string) => deduped.filter((n) => n.level === level && n.status === 'active').length;
  const levelCovered = (level: string) => deduped.filter((n) => n.level === level && n.status === 'active' && covered.has(n.id)).length;
  const menu = levelCount('menu') ? ratio(levelCovered('menu'), levelCount('menu'), '%', '有已确认任务的 active menu 节点 / active menu 节点') : null;
  const page = levelCount('page') ? ratio(levelCovered('page'), levelCount('page'), '%', '有已确认任务的 active page 节点 / active page 节点') : null;
  const func = levelCount('function') ? ratio(levelCovered('function'), levelCount('function'), '%', '有已确认任务的 active function 节点 / active function 节点') : null;
  const weighted = menu && page && func && menu.value !== null && page.value !== null && func.value !== null
    ? flat(Number((0.3 * menu.value + 0.4 * page.value + 0.3 * func.value).toFixed(4)), '%', '0.3×菜单+0.4×页面+0.3×功能')
    : null;

  // 执行覆盖率（近 7 天有 run 的已确认节点 / 已确认节点）
  let executedNodeIds = new Set<string>();
  if (confirmed.size > 0) {
    const rows = db.prepare(
      `SELECT DISTINCT node_id FROM test_runs WHERE test_type=? AND node_id IS NOT NULL AND status<>'aborted' AND created_at>=?`,
    ).all(testType, windowStart) as Array<{ node_id: string }>;
    executedNodeIds = new Set(rows.map((r) => r.node_id));
  }
  const execution = confirmed.size ? ratio([...confirmed].filter((id) => executedNodeIds.has(id)).length, confirmed.size, '%', '近 7 天有 run 的已确认节点 / 已确认节点') : null;

  // ---------- 运行类 KPI ----------
  const projectClause = projectIds.length ? ` AND r.project_id IN (${projectIds.map(() => '?').join(',')})` : '';
  const projectArgs = projectIds;
  const terminal = db.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(r.passed),0) AS passed, COALESCE(SUM(r.failed),0) AS failed,
       COALESCE(SUM(r.tokens),0) AS tokens, COALESCE(SUM(r.cost),0) AS cost,
       COALESCE(SUM(r.optimize_rounds),0) AS optimize, COALESCE(SUM(r.assertions_passed),0) AS ap,
       COALESCE(SUM(r.assertions_failed),0) AS af
     FROM test_runs r WHERE r.test_type=? AND r.status IN ('passed','failed') AND r.created_at>=?${projectClause}`,
  ).get(testType, windowStart, ...projectArgs) as Record<string, number>;
  const passRate = ratio(Number(terminal.passed), Number(terminal.passed) + Number(terminal.failed), '%', 'passed/(passed+failed)');
  const assertionRate = ratio(Number(terminal.ap), Number(terminal.ap) + Number(terminal.af), '%', 'assertions_passed/(assertions_passed+assertions_failed)');
  const optimize = Number(terminal.n) ? flat(Number((Number(terminal.optimize) / Number(terminal.n)).toFixed(2)), '次', 'SUM(optimize_rounds)/运行数') : null;
  // 成本按 PRD 计入 aborted 等全部运行（无成本字段 → 0，不做假 N/A）。
  const costAll = db.prepare(
    `SELECT COALESCE(SUM(r.tokens),0) AS tokens, COALESCE(SUM(r.cost),0) AS cost FROM test_runs r
     WHERE r.test_type=? AND r.created_at>=?${projectClause}`,
  ).get(testType, windowStart, ...projectArgs) as Record<string, number>;
  const cost = flat(Number(costAll.cost), '元', 'SUM(cost)');
  const tokens = flat(Number(costAll.tokens), 'tok', 'SUM(tokens)');
  const perPassedCase = Number(terminal.passed) ? flat(Number((Number(costAll.cost) / Number(terminal.passed)).toFixed(4)), '元/用例', 'cost/passed_cases') : null;

  // FPR：任务首次非 aborted 终态 run
  const firstRows = db.prepare(
    `SELECT task_id,status FROM test_runs r WHERE r.test_type=? AND r.status IN ('passed','failed','blocked')${projectClause}
     ORDER BY r.task_id ASC, r.created_at ASC, r.updated_at ASC`,
  ).all(testType, ...projectArgs) as Array<{ task_id: string; status: string }>;
  const firstStatus = new Map<string, string>();
  for (const r of firstRows) if (!firstStatus.has(r.task_id)) firstStatus.set(r.task_id, r.status);
  const taskDen = firstStatus.size;
  const taskPass = [...firstStatus.values()].filter((s) => s === 'passed').length;
  const fpr = ratio(taskPass, taskDen, '%', '首次 run passed 的任务数/有首次 run 的任务数', 'aborted run 不进分母');

  // Flaky：同任务+节点+指纹近窗口≥3 次且结果翻转
  const flakyRows = db.prepare(
    `SELECT task_id,node_id,fingerprint,COUNT(*) AS n,
       SUM(CASE WHEN status='passed' THEN 1 ELSE 0 END) AS pass_n,
       SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS fail_n
     FROM test_runs r WHERE r.test_type=? AND r.status IN ('passed','failed') AND r.node_id IS NOT NULL AND r.created_at>=?${projectClause}
     GROUP BY task_id,node_id,fingerprint HAVING COUNT(*)>=3`,
  ).all(testType, windowStart, ...projectArgs) as Array<{ task_id: string; node_id: string; fingerprint: string; n: number; pass_n: number; fail_n: number }>;
  const eligible = flakyRows.length;
  const flakyCombos = flakyRows.filter((r) => Number(r.pass_n) > 0 && Number(r.fail_n) > 0);
  const flakyRate = ratio(flakyCombos.length, eligible, '%', 'flaky_cases/eligible_cases', '同任务+节点+指纹≥3 次的组合');
  const flakyList = flakyCombos.map((r) => ({
    taskId: r.task_id, nodeId: r.node_id, fingerprint: r.fingerprint, runs: Number(r.n),
    passed: Number(r.pass_n), failed: Number(r.fail_n), nodeTitle: nodeById.get(r.node_id)?.title ?? '',
  })).sort((a, b) => b.failed - a.failed).slice(0, 20);

  // 缺陷
  const issues = db.prepare(
    `SELECT COUNT(*) AS open FROM test_issues i LEFT JOIN test_runs r ON r.id=i.run_id
     WHERE i.test_type=? AND i.status IN ('open','fixing','fixed')${projectIds.length ? ` AND r.project_id IN (${projectIds.map(() => '?').join(',')})` : ''}`,
  ).get(testType, ...projectArgs) as { open: number };
  const mttrRows = db.prepare(
    `SELECT COUNT(*) AS n, AVG((julianday(i.closed_at)-julianday(i.created_at))*86400000) AS mttr
     FROM test_issues i LEFT JOIN test_runs r ON r.id=i.run_id
     WHERE i.test_type=? AND i.status IN ('verified','wontfix') AND i.closed_at IS NOT NULL${projectIds.length ? ` AND r.project_id IN (${projectIds.map(() => '?').join(',')})` : ''}`,
  ).get(testType, ...projectArgs) as { n: number; mttr: number | null };
  const mttr = Number(mttrRows.n) ? flat(Number((Number(mttrRows.mttr) / 1000).toFixed(1)), 's', 'AVG(closed_at-created_at)') : null;

  // ---------- 趋势 ----------
  const trendRuns = db.prepare(
    `SELECT substr(COALESCE(r.ended_at,r.created_at),1,10) AS day, r.status, r.passed, r.failed
     FROM test_runs r WHERE r.test_type=? AND r.status IN ('passed','failed') AND r.created_at>=?${projectClause}`,
  ).all(testType, `${trendStart}T00:00:00.000Z`, ...projectArgs) as Array<{ day: string; status: string; passed: number; failed: number }>;
  const trend: Array<{ date: string; passRate: number | null; failed: number; runs: number; fpr: number | null }> = [];
  for (let i = trendDays - 1; i >= 0; i -= 1) {
    const d = new Date(now.getTime() - i * 86400_000).toISOString().slice(0, 10);
    const rows = trendRuns.filter((r) => r.day === d);
    const p = rows.reduce((s, r) => s + Number(r.passed), 0);
    const f = rows.reduce((s, r) => s + Number(r.failed), 0);
    trend.push({ date: d, passRate: p + f ? Number((p / (p + f) * 100).toFixed(1)) : null, failed: rows.filter((r) => r.status === 'failed').length, runs: rows.length, fpr: null });
  }

  // ---------- Top 失败 / 成本 ----------
  const topFails = db.prepare(
    `SELECT s.title, r.node_id, n.title AS node_title, MAX(r.id) AS run_id, COUNT(*) AS failures
     FROM test_run_steps s JOIN test_runs r ON r.id=s.run_id AND r.test_type=s.test_type
     LEFT JOIN test_map_nodes n ON n.id=r.node_id
     WHERE s.test_type=? AND s.status='failed' AND r.created_at>=?${projectClause}
     GROUP BY s.title, r.node_id ORDER BY failures DESC LIMIT 10`,
  ).all(testType, windowStart, ...projectArgs) as Array<{ title: string; node_id: string | null; node_title: string | null; run_id: string | null; failures: number }>;
  const costRows = db.prepare(
    `SELECT COALESCE(r.platform,'') AS platform, COALESCE(r.model,'') AS model, COALESCE(n.title,'') AS node,
       SUM(r.tokens) AS tokens, SUM(r.cost) AS cost, COUNT(*) AS runs
     FROM test_runs r LEFT JOIN test_map_nodes n ON n.id=r.node_id
     WHERE r.test_type=? AND r.created_at>=?${projectClause}
     GROUP BY r.platform,r.model,r.node_id ORDER BY cost DESC LIMIT 20`,
  ).all(testType, windowStart, ...projectArgs) as Array<{ platform: string; model: string; node: string; tokens: number; cost: number; runs: number }>;

  // ---------- 热力图（节点树 + 任务数 + 最近运行） ----------
  const taskCounts = new Map<string, number>();
  if (nodeIds.length > 0) {
    const rows = db.prepare(
      `SELECT node_id,COUNT(*) AS n FROM test_task_meta WHERE test_type=? AND node_id IN (${nodeIds.map(() => '?').join(',')}) GROUP BY node_id`,
    ).all(testType, ...nodeIds) as Array<{ node_id: string; n: number }>;
    for (const r of rows) taskCounts.set(r.node_id, Number(r.n));
  }
  const lastRuns = new Map<string, { at: string; status: string }>();
  if (nodeIds.length > 0) {
    const rows = db.prepare(
      `SELECT node_id,status,COALESCE(ended_at,updated_at) AS at FROM test_runs WHERE test_type=? AND node_id IS NOT NULL ORDER BY COALESCE(ended_at,updated_at) DESC`,
    ).all(testType) as Array<{ node_id: string; status: string; at: string }>;
    for (const r of rows) if (!lastRuns.has(r.node_id)) lastRuns.set(r.node_id, { at: r.at, status: r.status });
  }
  const heatmap = deduped.map((n) => ({
    id: n.id, code: n.code, title: n.title, level: n.level, parentId: n.parent_id,
    health: n.health, taskCount: taskCounts.get(n.id) ?? 0, lastRun: lastRuns.get(n.id) ?? null,
    covered: covered.has(n.id),
  }));

  // ---------- 性能扩展 ----------
  let performance: Record<string, unknown> | null = null;
  if (testType === 'performance') {
    const published = db.prepare(
      `SELECT service_node_id,api_node_id,transaction_node_id FROM test_performance_scenarios
       WHERE project_id IN (${projectIds.length ? projectIds.map(() => '?').join(',') : "''"}) AND status='published'`,
    ).all(...projectIds) as Array<{ service_node_id: string | null; api_node_id: string | null; transaction_node_id: string | null }>;
    const scenarioCovered = new Set<string>();
    for (const s of published) for (const id of [s.service_node_id, s.api_node_id, s.transaction_node_id]) if (id) scenarioCovered.add(id);
    const levels = ['service', 'api', 'transaction'];
    const scenarioCoverage = levels.map((level) => {
      const total = deduped.filter((n) => n.level === level && n.status === 'active').length;
      const cov = deduped.filter((n) => n.level === level && n.status === 'active' && scenarioCovered.has(n.id)).length;
      return { level, total, covered: cov, rate: total ? Number((cov / total).toFixed(4)) : null };
    });
    const perfRuns = db.prepare(
      `SELECT p95_ms,throughput_rps,error_rate,requests,duration_ms,regression_status FROM test_runs r
       WHERE r.test_type='performance' AND r.status IN ('passed','failed') AND r.metrics_incomplete=0 AND r.created_at>=?${projectClause}`,
    ).all(windowStart, ...projectArgs) as Array<Record<string, number | string | null>>;
    const weighted = (field: string, weightField: string) => {
      const usable = perfRuns.filter((r) => Number(r[field]) > 0 && Number(r[weightField]) > 0);
      if (!usable.length) return null;
      return usable.reduce((s, r) => s + Number(r[field]) * Number(r[weightField]), 0) / usable.reduce((s, r) => s + Number(r[weightField]), 0);
    };
    performance = {
      scenarios: published.length,
      scenarioCoverage,
      p95: perfRuns.length ? Number((perfRuns.reduce((s, r) => s + Number(r.p95_ms ?? 0), 0) / perfRuns.length).toFixed(1)) : null,
      throughput: weighted('throughput_rps', 'duration_ms'),
      errorRate: weighted('error_rate', 'requests'),
      regressedCount: perfRuns.filter((r) => r.regression_status === 'regressed').length,
      baselineCount: projectIds.length ? (db.prepare(
        `SELECT COUNT(*) AS n FROM test_performance_baselines b JOIN test_performance_scenarios s ON s.id=b.scenario_id
         WHERE s.project_id IN (${projectIds.map(() => '?').join(',')})`,
      ).get(...projectIds) as { n: number }).n : 0,
    };
  }

  return {
    scope: { dimension, testType, projectId: scope.projectId, productKey, scopeKey: scope.scopeKey, readOnly: scope.readOnly, projectIds, reason: scope.reason ?? null },
    window: { days: windowDays, start: windowStart, trendDays },
    maps: { count: maps.length, activeIds: mapIds, nodeCount: deduped.length },
    kpis: {
      coverage: { menu, page, function: func, weighted, execution },
      passRate, assertionRate, fpr, flakyRate, flakyCount: flakyCombos.length, flakyEligible: eligible,
      optimizeRounds: optimize, cost, tokens, perPassedCase, openIssues: flat(Number(issues.open), '个', 'open 缺陷数'),
      mttr,
    },
    heatmap,
    trend,
    topFailures: topFails.map((r) => ({ title: r.title, nodeId: r.node_id, nodeTitle: r.node_title ?? '', runId: r.run_id, failures: Number(r.failures) })),
    flaky: flakyList,
    costs: costRows.map((r) => ({ platform: r.platform, model: r.model, node: r.node, tokens: Number(r.tokens), cost: Number(r.cost), runs: Number(r.runs) })),
    performance,
  };
}
