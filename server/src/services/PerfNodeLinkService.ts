import { getDb } from '../db/connection';

/**
 * T06656（PRD FR-8.6 / L-07）：测试地图节点「性能体检」数据源。
 *
 * 关联只来自脚本显式映射 `phases[].node_code`（由 PerfEnvService.resolvePerfNodeCode 落库到
 * `perf_runs.node_code`）；这里只读 perf_runs，不写 test_runs、不改地图节点 health，
 * 避免与测试菜单的 UI/性能两套运行语义混用。
 */

export interface PerfNodeHealth {
  runId: string;
  status: string;
  gateResult: string;
  p95Ms: number;
  errRateDefectPct: number;
  samples: number;
  createdAt: string;
}

interface HealthRow {
  id: string;
  node_code: string;
  status: string;
  gate_result: string | null;
  p95_ms: number | null;
  err_rate_defect: number | null;
  samples: number | null;
  created_at: string;
}

function gateOf(row: HealthRow): string {
  if (row.gate_result === 'passed' || row.gate_result === 'blocked' || row.gate_result === 'not_gated') return row.gate_result;
  if (row.status === 'passed') return 'passed';
  if (row.status === 'blocked') return 'blocked';
  return 'not_gated';
}

/** 每个 node_code 只取最新一条已结束 run（queued/running 不作为体检结论）。 */
export function getPerfNodeHealthMap(projectId: string, nodeCodes: string[]): Map<string, PerfNodeHealth> {
  const codes = [...new Set(nodeCodes.map((c) => c.trim()).filter(Boolean))];
  if (!projectId.trim() || codes.length === 0) return new Map();
  const placeholders = codes.map(() => '?').join(',');
  const rows = getDb().prepare(
    `SELECT id, node_code, status, gate_result, p95_ms, err_rate_defect, samples, created_at
       FROM perf_runs
      WHERE project_id = ? AND node_code IN (${placeholders})
        AND deleted_at IS NULL AND status NOT IN ('queued','running')
      ORDER BY created_at DESC, id DESC`,
  ).all(projectId.trim(), ...codes) as HealthRow[];
  const map = new Map<string, PerfNodeHealth>();
  for (const row of rows) {
    if (map.has(row.node_code)) continue;
    map.set(row.node_code, {
      runId: row.id,
      status: row.status,
      gateResult: gateOf(row),
      p95Ms: Number(row.p95_ms ?? 0),
      errRateDefectPct: Number(((Number(row.err_rate_defect ?? 0)) * 100).toFixed(2)),
      samples: Number(row.samples ?? 0),
      createdAt: row.created_at,
    });
  }
  return map;
}

/**
 * 给性能地图节点挂 `perf_health`；无项目、无 node_code 或未跑过时保留 null。
 * 返回新对象，避免测试地图服务层直接耦合 perf 读模型。
 */
export function attachPerfHealthToNodes(
  projectId: string | null,
  nodes: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  if (!projectId) return nodes;
  const codes = nodes.map((n) => String(n.code ?? '')).filter(Boolean);
  const health = getPerfNodeHealthMap(projectId, codes);
  return nodes.map((n) => ({ ...n, perf_health: health.get(String(n.code ?? '')) ?? null }));
}
