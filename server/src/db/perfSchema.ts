import { getDb } from './connection';

/**
 * T06629（十一期 PRD-JMeter性能测试卡片-T06418 §7.1）：性能压测三表。
 *
 * 纯增量：只 CREATE TABLE IF NOT EXISTS，不动 tasks / test_runs；
 * perf_runs 是一次压测运行的唯一事实来源，perf_run_stages 记录阶段流水，
 * perf_endpoints 保存端点聚合（报告/基线对比均由它生成）。
 * 实时曲线不落库，避免每秒写库。
 */
export const PERF_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS perf_runs (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id           TEXT,
  linked_task_id    TEXT,
  auth_ref          TEXT,
  mode              TEXT NOT NULL,
  target_base_url   TEXT NOT NULL,
  sandbox_enabled   INTEGER NOT NULL DEFAULT 1 CHECK (sandbox_enabled IN (0,1)),
  sandbox_port      INTEGER,
  scenario          TEXT NOT NULL,
  /** T06656（FR-8.6 / L-07）：脚本 phases[].node_code 显式映射的测试节点；缺省 NULL 不联动。 */
  node_code         TEXT,
  jmx_path          TEXT NOT NULL,
  jmx_sha256        TEXT NOT NULL,
  threads           INTEGER NOT NULL CHECK (threads > 0),
  ramp_sec          INTEGER NOT NULL CHECK (ramp_sec >= 0),
  duration_sec      INTEGER NOT NULL CHECK (duration_sec > 0),
  gate_err_pct      REAL CHECK (gate_err_pct IS NULL OR gate_err_pct BETWEEN 0 AND 100),
  gate_p95_ms       REAL CHECK (gate_p95_ms IS NULL OR gate_p95_ms >= 0),
  config_snapshot   TEXT NOT NULL,
  status            TEXT NOT NULL,
  stage             TEXT NOT NULL,
  stage_idx         INTEGER NOT NULL DEFAULT -1,
  started_at        TEXT,
  finished_at       TEXT,
  samples           INTEGER CHECK (samples IS NULL OR samples >= 0),
  err_rate_assert   REAL CHECK (err_rate_assert IS NULL OR err_rate_assert BETWEEN 0 AND 1),
  err_rate_http     REAL CHECK (err_rate_http IS NULL OR err_rate_http BETWEEN 0 AND 1),
  err_rate_defect   REAL CHECK (err_rate_defect IS NULL OR err_rate_defect BETWEEN 0 AND 1),
  rate_limit_hits   INTEGER CHECK (rate_limit_hits IS NULL OR rate_limit_hits >= 0),
  p50_ms            REAL CHECK (p50_ms IS NULL OR p50_ms >= 0),
  p95_ms            REAL CHECK (p95_ms IS NULL OR p95_ms >= 0),
  p99_ms            REAL CHECK (p99_ms IS NULL OR p99_ms >= 0),
  avg_ms            REAL CHECK (avg_ms IS NULL OR avg_ms >= 0),
  tps_avg           REAL CHECK (tps_avg IS NULL OR tps_avg >= 0),
  gate_result       TEXT,
  /** T06650：失败轮次的错误码/提示/阶段，供结果页与 SSE 同源展示；非失败轮次为 NULL。 */
  error_code        TEXT,
  error_message     TEXT,
  error_hint        TEXT,
  error_stage       TEXT,
  /** T06651：中止请求/确认时间；请求只落标记，真实进程回收由执行器确认后写 confirmed。 */
  abort_requested_at TEXT,
  abort_confirmed_at TEXT,
  abort_process_reclaimed INTEGER,
  abort_process_pids TEXT,
  baseline_run_id   TEXT,
  comparable        INTEGER,
  report_path       TEXT,
  sample_path       TEXT,
  resource_csv      TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  deleted_at        TEXT,
  archived          INTEGER NOT NULL DEFAULT 0,
  history_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_perf_runs_proj ON perf_runs(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_perf_runs_status ON perf_runs(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_perf_runs_baseline ON perf_runs(baseline_run_id);
CREATE INDEX IF NOT EXISTS idx_perf_runs_node ON perf_runs(project_id, node_code, created_at DESC);

CREATE TABLE IF NOT EXISTS perf_run_stages (
  id        TEXT PRIMARY KEY,
  run_id    TEXT NOT NULL REFERENCES perf_runs(id) ON DELETE CASCADE,
  stage     TEXT NOT NULL,
  idx       INTEGER NOT NULL,
  entered_at TEXT NOT NULL,
  left_at   TEXT,
  ok        INTEGER,
  detail    TEXT
);
CREATE INDEX IF NOT EXISTS idx_perf_stage_run ON perf_run_stages(run_id, idx);

CREATE TABLE IF NOT EXISTS perf_endpoints (
  id        TEXT PRIMARY KEY,
  run_id    TEXT NOT NULL REFERENCES perf_runs(id) ON DELETE CASCADE,
  label     TEXT NOT NULL,
  method    TEXT,
  path      TEXT,
  group_name TEXT,
  samples   INTEGER NOT NULL CHECK (samples >= 0),
  err_http  INTEGER NOT NULL CHECK (err_http >= 0),
  err_assert INTEGER NOT NULL CHECK (err_assert >= 0),
  err_defect INTEGER NOT NULL CHECK (err_defect >= 0),
  p50_ms REAL,
  p95_ms REAL,
  p99_ms REAL,
  avg_ms REAL,
  codes_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_perf_ep_run ON perf_endpoints(run_id);
`;

export function ensurePerfSchema(): void {
  getDb().exec(PERF_SCHEMA_SQL);
  // T06650：旧库 perf_runs 已存在时 CREATE IF NOT EXISTS 不会补列，按需 ALTER。
  const columns = new Set((getDb().prepare(`PRAGMA table_info(perf_runs)`).all() as Array<{ name: string }>).map((c) => c.name));
  for (const [name, type] of [
    ['error_code', 'TEXT'],
    ['error_message', 'TEXT'],
    ['error_hint', 'TEXT'],
    ['error_stage', 'TEXT'],
    ['abort_requested_at', 'TEXT'],
    ['abort_confirmed_at', 'TEXT'],
    ['abort_process_reclaimed', 'INTEGER'],
    ['abort_process_pids', 'TEXT'],
    ['node_code', 'TEXT'],
  ] as const) {
    if (!columns.has(name)) getDb().exec(`ALTER TABLE perf_runs ADD COLUMN ${name} ${type}`);
  }
  // 旧库补列后索引才会生效；CREATE INDEX IF NOT EXISTS 可重复执行。
  getDb().exec('CREATE INDEX IF NOT EXISTS idx_perf_runs_node ON perf_runs(project_id, node_code, created_at DESC)');
}
