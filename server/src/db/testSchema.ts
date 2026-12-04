import type Database from 'better-sqlite3';
import { getDb } from './connection';

/**
 * T06470（十一期 M1.1）：测试菜单模块增量表（PRD §6.2）。
 *
 * 设计口径：
 *  - 纯增量：只 CREATE TABLE IF NOT EXISTS，不改 tasks / test_cases 结构；
 *  - 所有实体带 test_type，查询/唯一索引/事件/深链按类型隔离；
 *  - 地图 active 唯一由部分索引 `idx_test_maps_active(scope_key, test_type) WHERE is_active=1` 兜底；
 *  - 任务标签走 task_tags，测试扩展走 test_task_meta，不复制任务表。
 *
 * 老库启动即幂等建表；后续枚举演进需整表重建迁移（参考 queue_jobs 迁移套路）。
 */
export const TEST_SCHEMA_SQL = `
-- 地图版本
CREATE TABLE IF NOT EXISTS test_maps (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  product_key TEXT NOT NULL DEFAULT '',
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  map_scope TEXT NOT NULL CHECK(map_scope IN ('product','project')),
  scope_key TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'building'
    CHECK(status IN ('building','draft','published','stale','failed','archived')),
  version TEXT NOT NULL,
  base_commit TEXT NOT NULL DEFAULT '{}',
  workspace_fingerprint TEXT NOT NULL DEFAULT '',
  default_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  node_count INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER NOT NULL DEFAULT 0,
  function_count INTEGER NOT NULL DEFAULT 0,
  capability_count INTEGER NOT NULL DEFAULT 0,
  service_count INTEGER NOT NULL DEFAULT 0,
  api_count INTEGER NOT NULL DEFAULT 0,
  transaction_count INTEGER NOT NULL DEFAULT 0,
  coverage_json TEXT NOT NULL DEFAULT '{}',
  source_json TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_maps_version
  ON test_maps(scope_key, test_type, version);
CREATE INDEX IF NOT EXISTS idx_test_maps_status ON test_maps(test_type, status, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_maps_active
  ON test_maps(scope_key, test_type) WHERE is_active = 1;

-- 地图节点
CREATE TABLE IF NOT EXISTS test_map_nodes (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  map_id TEXT NOT NULL REFERENCES test_maps(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES test_map_nodes(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  level TEXT NOT NULL CHECK(level IN ('menu','page','capability','function','service','api','transaction')),
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  route TEXT NOT NULL DEFAULT '',
  entry TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  transaction_name TEXT NOT NULL DEFAULT '',
  environment TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  source_refs TEXT NOT NULL DEFAULT '[]',
  variants_json TEXT NOT NULL DEFAULT '[]',
  fingerprint TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'auto' CHECK(origin IN ('auto','manual','merged')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active','deprecated','new')),
  health TEXT NOT NULL DEFAULT 'untested'
    CHECK(health IN ('untested','green','red','flaky','stale')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_map_nodes_code ON test_map_nodes(map_id, test_type, code);
CREATE INDEX IF NOT EXISTS idx_test_map_nodes_parent ON test_map_nodes(map_id, test_type, parent_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_test_map_nodes_level ON test_map_nodes(map_id, test_type, level, status);
CREATE INDEX IF NOT EXISTS idx_test_map_nodes_env ON test_map_nodes(test_type, environment, fingerprint);

-- 地图边（能力图）
CREATE TABLE IF NOT EXISTS test_map_edges (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  map_id TEXT NOT NULL REFERENCES test_maps(id) ON DELETE CASCADE,
  from_node_id TEXT NOT NULL REFERENCES test_map_nodes(id) ON DELETE CASCADE,
  to_node_id TEXT NOT NULL REFERENCES test_map_nodes(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK(type IN ('belongs_to','depends_on','shares_component','covers')),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_map_edges_unique
  ON test_map_edges(map_id, test_type, from_node_id, to_node_id, type);

-- 节点墓碑（人工合并/废弃）
CREATE TABLE IF NOT EXISTS test_map_node_tombstones (
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  scope_key TEXT NOT NULL,
  code TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  replaced_by TEXT NOT NULL DEFAULT '',
  map_id TEXT REFERENCES test_maps(id) ON DELETE SET NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (test_type, scope_key, code)
);

-- 性能场景
CREATE TABLE IF NOT EXISTS test_performance_scenarios (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'performance' CHECK(test_type = 'performance'),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  product_key TEXT NOT NULL DEFAULT '',
  map_id TEXT NOT NULL REFERENCES test_maps(id) ON DELETE CASCADE,
  service_node_id TEXT REFERENCES test_map_nodes(id) ON DELETE SET NULL,
  api_node_id TEXT REFERENCES test_map_nodes(id) ON DELETE SET NULL,
  transaction_node_id TEXT REFERENCES test_map_nodes(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  environment TEXT NOT NULL,
  load_model TEXT NOT NULL CHECK(load_model IN ('constant','ramp','step','spike')),
  concurrency INTEGER NOT NULL DEFAULT 1 CHECK(concurrency BETWEEN 1 AND 10000),
  duration_sec INTEGER NOT NULL DEFAULT 300 CHECK(duration_sec BETWEEN 60 AND 86400),
  ramp_up_sec INTEGER NOT NULL DEFAULT 0 CHECK(ramp_up_sec >= 0),
  think_time_ms INTEGER NOT NULL DEFAULT 0 CHECK(think_time_ms BETWEEN 0 AND 600000),
  dataset_json TEXT NOT NULL DEFAULT '{}',
  thresholds_json TEXT NOT NULL DEFAULT '{}',
  config_snapshot_json TEXT NOT NULL DEFAULT '{}',
  fingerprint TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
  validation_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_test_perf_scenarios_project
  ON test_performance_scenarios(project_id, test_type, status, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_perf_scenarios_fingerprint
  ON test_performance_scenarios(map_id, environment, fingerprint, version);

-- 拆分草稿
CREATE TABLE IF NOT EXISTS test_drafts (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  map_id TEXT NOT NULL REFERENCES test_maps(id) ON DELETE CASCADE,
  scenario_id TEXT REFERENCES test_performance_scenarios(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  coverage_mode TEXT NOT NULL CHECK(coverage_mode IN ('full','incremental')),
  granularity TEXT NOT NULL CHECK(granularity IN ('menu','page','function','scenario')),
  base_version TEXT NOT NULL DEFAULT '',
  baseline_commit TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK(status IN ('draft','reviewing','confirmed','discarded')),
  rules_json TEXT NOT NULL DEFAULT '{}',
  item_count INTEGER NOT NULL DEFAULT 0,
  selected_count INTEGER NOT NULL DEFAULT 0,
  confirmed_at TEXT,
  confirmed_by TEXT NOT NULL DEFAULT '',
  result_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_test_drafts_map ON test_drafts(test_type, map_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_test_drafts_status ON test_drafts(test_type, status, updated_at DESC);

-- 草稿条目
CREATE TABLE IF NOT EXISTS test_draft_items (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  draft_id TEXT NOT NULL REFERENCES test_drafts(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES test_map_nodes(id) ON DELETE CASCADE,
  scenario_id TEXT REFERENCES test_performance_scenarios(id) ON DELETE SET NULL,
  scenario_snapshot_json TEXT NOT NULL DEFAULT '{}',
  node_path TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  description_md TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'normal'
    CHECK(priority IN ('low','normal','high','urgent')),
  complexity INTEGER NOT NULL DEFAULT 1 CHECK(complexity BETWEEN 1 AND 5),
  target_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  dedupe_key TEXT NOT NULL,
  template_key TEXT NOT NULL DEFAULT '',
  template_vars_json TEXT NOT NULL DEFAULT '{}',
  selected INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','approved','rejected','skipped','task_created','failed')),
  reject_reason TEXT NOT NULL DEFAULT '',
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_draft_items_dedupe
  ON test_draft_items(draft_id, test_type, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_test_draft_items_dedupe_lookup ON test_draft_items(test_type, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_test_draft_items_status ON test_draft_items(draft_id, test_type, status);

-- 任务标签（通用）
CREATE TABLE IF NOT EXISTS task_tags (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_task_tags_tag ON task_tags(tag, task_id);

-- 测试任务扩展
CREATE TABLE IF NOT EXISTS test_task_meta (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  draft_item_id TEXT REFERENCES test_draft_items(id) ON DELETE SET NULL,
  node_id TEXT REFERENCES test_map_nodes(id) ON DELETE SET NULL,
  map_id TEXT REFERENCES test_maps(id) ON DELETE SET NULL,
  scenario_id TEXT REFERENCES test_performance_scenarios(id) ON DELETE SET NULL,
  environment TEXT NOT NULL DEFAULT '',
  fingerprint TEXT NOT NULL DEFAULT '',
  product_key TEXT NOT NULL DEFAULT '',
  granularity TEXT NOT NULL CHECK(granularity IN ('menu','page','function','scenario')),
  test_kind TEXT NOT NULL DEFAULT 'ui_e2e'
    CHECK(test_kind IN ('ui_e2e','ui_a11y','performance')),
  run_policy TEXT NOT NULL DEFAULT '{}',
  acceptance_json TEXT NOT NULL DEFAULT '[]',
  req_ids TEXT NOT NULL DEFAULT '[]',
  case_ids TEXT NOT NULL DEFAULT '[]',
  latest_run_id TEXT,
  last_run_at TEXT,
  pass_rate REAL,
  run_count INTEGER NOT NULL DEFAULT 0,
  optimize_rounds INTEGER NOT NULL DEFAULT 0,
  health TEXT NOT NULL DEFAULT 'untested'
    CHECK(health IN ('untested','green','red','flaky','stale')),
  quality_gate_passed INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_test_task_meta_node ON test_task_meta(test_type, node_id);
CREATE INDEX IF NOT EXISTS idx_test_task_meta_product ON test_task_meta(test_type, product_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_test_task_meta_scenario ON test_task_meta(test_type, scenario_id, environment, fingerprint);

-- 归档批次（项目生命周期驱动，不复制业务数据）
CREATE TABLE IF NOT EXISTS test_archive_batches (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  product_key TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'active'
    CHECK(state IN ('active','snapshotted','archived','purged')),
  snapshot_at TEXT,
  archived_at TEXT,
  restored_at TEXT,
  purged_at TEXT,
  stats_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_test_archive_batches_state
  ON test_archive_batches(state, archived_at DESC);

-- 跨草稿去重占用
CREATE TABLE IF NOT EXISTS test_task_dedupe (
  dedupe_key TEXT PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  node_id TEXT,
  scenario_id TEXT,
  fingerprint TEXT NOT NULL DEFAULT '',
  granularity TEXT NOT NULL,
  target_project_id TEXT,
  product_key TEXT NOT NULL DEFAULT '',
  map_scope TEXT NOT NULL DEFAULT '',
  draft_item_id TEXT,
  created_at TEXT NOT NULL
);

-- 测试运行
CREATE TABLE IF NOT EXISTS test_runs (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id TEXT REFERENCES test_map_nodes(id) ON DELETE SET NULL,
  map_id TEXT REFERENCES test_maps(id) ON DELETE SET NULL,
  scenario_id TEXT REFERENCES test_performance_scenarios(id) ON DELETE SET NULL,
  scenario_version INTEGER,
  environment TEXT NOT NULL DEFAULT '',
  fingerprint TEXT NOT NULL DEFAULT '',
  config_snapshot_json TEXT NOT NULL DEFAULT '{}',
  agent_run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
  platform TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  trigger_type TEXT NOT NULL DEFAULT 'manual'
    CHECK(trigger_type IN ('manual','schedule','api','retry','supervisor')),
  mode TEXT NOT NULL DEFAULT 'full' CHECK(mode IN ('full','smoke','regression')),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK(status IN ('queued','running','optimizing','passed','failed','blocked','aborted')),
  phase TEXT NOT NULL DEFAULT '',
  progress REAL NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 100),
  heartbeat_at TEXT,
  lease_expire_at TEXT,
  lease_minutes INTEGER NOT NULL DEFAULT 90,
  live_url TEXT NOT NULL DEFAULT '',
  started_at TEXT,
  ended_at TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  total_cases INTEGER NOT NULL DEFAULT 0,
  passed INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  assertions_total INTEGER NOT NULL DEFAULT 0,
  assertions_passed INTEGER NOT NULL DEFAULT 0,
  assertions_failed INTEGER NOT NULL DEFAULT 0,
  optimize_rounds INTEGER NOT NULL DEFAULT 0,
  quality_score REAL,
  p50_ms REAL,
  p95_ms REAL,
  p99_ms REAL,
  throughput_rps REAL,
  error_rate REAL CHECK(error_rate IS NULL OR error_rate BETWEEN 0 AND 1),
  requests INTEGER NOT NULL DEFAULT 0,
  failed_requests INTEGER NOT NULL DEFAULT 0,
  resource_json TEXT NOT NULL DEFAULT '{}',
  metrics_at TEXT,
  metrics_incomplete INTEGER NOT NULL DEFAULT 0,
  baseline_run_id TEXT REFERENCES test_runs(id) ON DELETE SET NULL,
  regression_status TEXT NOT NULL DEFAULT 'none'
    CHECK(regression_status IN ('none','no_baseline','within_threshold','regressed')),
  regression_json TEXT NOT NULL DEFAULT '{}',
  tokens INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  model TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  error_code TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_test_runs_task ON test_runs(test_type, task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_test_runs_status ON test_runs(test_type, status, heartbeat_at DESC);
CREATE INDEX IF NOT EXISTS idx_test_runs_project ON test_runs(test_type, project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_test_runs_baseline
  ON test_runs(test_type, scenario_id, environment, fingerprint, status, ended_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_runs_active_task
  ON test_runs(task_id, test_type) WHERE status IN ('queued','running','optimizing');

-- 性能基线
CREATE TABLE IF NOT EXISTS test_performance_baselines (
  scenario_id TEXT NOT NULL REFERENCES test_performance_scenarios(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  test_type TEXT NOT NULL DEFAULT 'performance' CHECK(test_type = 'performance'),
  run_id TEXT NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  metrics_json TEXT NOT NULL,
  passed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (scenario_id, environment, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_test_perf_baselines_run ON test_performance_baselines(run_id);

-- 运行报告
CREATE TABLE IF NOT EXISTS test_run_reports (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  run_id TEXT NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  scenario_id TEXT REFERENCES test_performance_scenarios(id) ON DELETE SET NULL,
  format TEXT NOT NULL CHECK(format IN ('html','json','csv','md')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready','failed')),
  path TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  error_code TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  retry_count INTEGER NOT NULL DEFAULT 0,
  metrics_snapshot_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ready_at TEXT,
  CHECK(path <> '' OR url <> '' OR status <> 'ready')
);
CREATE INDEX IF NOT EXISTS idx_test_run_reports_run ON test_run_reports(test_type, run_id, format, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_run_reports_ready
  ON test_run_reports(run_id, format) WHERE status = 'ready';

-- 运行步骤
CREATE TABLE IF NOT EXISTS test_run_steps (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  run_id TEXT NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK(seq >= 1),
  kind TEXT NOT NULL CHECK(kind IN ('action','assertion','observation','repair','artifact')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','running','passed','failed','skipped','blocked')),
  title TEXT NOT NULL,
  expected TEXT NOT NULL DEFAULT '',
  actual TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  screenshot_path TEXT NOT NULL DEFAULT '',
  evidence_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_run_steps_seq ON test_run_steps(run_id, test_type, seq);
CREATE INDEX IF NOT EXISTS idx_test_run_steps_status ON test_run_steps(run_id, test_type, status);

-- 证据
CREATE TABLE IF NOT EXISTS test_evidence (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  run_id TEXT NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  step_id TEXT REFERENCES test_run_steps(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('image','video','log','trace','html','other')),
  path TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT '',
  bytes INTEGER NOT NULL DEFAULT 0,
  caption TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  CHECK(path <> '' OR url <> '')
);
CREATE INDEX IF NOT EXISTS idx_test_evidence_run ON test_evidence(test_type, run_id, created_at);

-- 缺陷
CREATE TABLE IF NOT EXISTS test_issues (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  run_id TEXT NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  step_id TEXT REFERENCES test_run_steps(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  defect_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  severity TEXT NOT NULL DEFAULT 'P2' CHECK(severity IN ('P0','P1','P2','P3')),
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK(status IN ('open','fixing','fixed','verified','wontfix')),
  regression_run_id TEXT REFERENCES test_runs(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_test_issues_status ON test_issues(test_type, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_test_issues_run ON test_issues(test_type, run_id);

-- 审计
CREATE TABLE IF NOT EXISTS test_audit_logs (
  id TEXT PRIMARY KEY,
  test_type TEXT NOT NULL DEFAULT 'ui' CHECK(test_type IN ('ui','performance')),
  at TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK(actor_type IN ('user','agent','system')),
  actor_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  result TEXT NOT NULL DEFAULT 'ok',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_test_audit_at ON test_audit_logs(test_type, at DESC);
CREATE INDEX IF NOT EXISTS idx_test_audit_target ON test_audit_logs(test_type, target_type, target_id);
`;

/** 启动时幂等建表；独立导出便于门禁脚本在临时库执行同一份 DDL。 */
export function ensureTestSchema(db: Database.Database = getDb()): void {
  db.exec(TEST_SCHEMA_SQL);
  // v1.2/v1.3 增量列：旧库可能已建表，用 ensureColumn 语义补齐（避免重复 ALTER 报错）
  ensureColumn(db, 'test_map_nodes', 'variants_json', "variants_json TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'test_map_nodes', 'environment', "environment TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'test_map_nodes', 'needs_review', 'needs_review INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'test_runs', 'lease_minutes', 'lease_minutes INTEGER NOT NULL DEFAULT 90');
  ensureColumn(db, 'test_task_meta', 'product_key', "product_key TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'test_draft_items', 'template_key', "template_key TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'test_draft_items', 'template_vars_json', "template_vars_json TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'test_task_dedupe', 'product_key', "product_key TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'test_task_dedupe', 'map_scope', "map_scope TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'api_tokens', 'scopes', "scopes TEXT NOT NULL DEFAULT '[]'");
  // T06488（M3.1）：老库 read 凭据迁移 test:read（write 保持空，旧脚本行为不变）；
  // 只处理空 scopes，重复执行幂等，不覆盖用户显式配置。
  db.prepare("UPDATE api_tokens SET scopes = '[\"test:read\"]' WHERE scope = 'read' AND COALESCE(scopes,'') IN ('','[]')").run();
  // T07152：UI 地图任务的类型标签由「UI自动化」收敛为「UI」（任务列表只认「测试」+「UI」两枚 chip）。
  // 先按主键 (task_id,tag) 补写新名再删旧名：同一任务已有「UI」时 INSERT OR IGNORE 吃掉，不会冲突；
  // 重复执行幂等（第二次执行旧名已无行，两条语句都是空操作）。
  db.exec(`
    INSERT OR IGNORE INTO task_tags (task_id, tag, created_at)
      SELECT task_id, 'UI', created_at FROM task_tags WHERE tag = 'UI自动化';
    DELETE FROM task_tags WHERE tag = 'UI自动化';
  `);
}

function ensureColumn(db: Database.Database, table: string, column: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
