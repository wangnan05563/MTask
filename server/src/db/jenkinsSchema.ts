import { getDb } from './connection';

/**
 * T06676（十一期 PRD-Jenkins CI/CD 集成 §7.3）：Jenkins 模块增量表。
 *
 * 设计口径：
 * - `jenkins_settings` 单行（id='default'）保存环境配置；Token 只存 AES-256-GCM 密文，
 *   任何列表/详情接口都不回明文；
 * - `jenkins_jobs` / `jenkins_builds` / `jenkins_artifacts` 是 Job 与构建的事实来源，
 *   软删只写 deleted_at，孤儿对账也据此识别；
 * - `jenkins_audit` 是设置与写操作的审计流水，**不记录 Token 原文**。
 *
 * 纯增量：只 CREATE TABLE IF NOT EXISTS，老库启动时由 ensureJenkinsSchema 自动建表。
 */
export const JENKINS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS jenkins_settings (
  id                 TEXT PRIMARY KEY,
  url                TEXT NOT NULL DEFAULT '',
  username           TEXT NOT NULL DEFAULT '',
  token_enc          TEXT NOT NULL DEFAULT '',
  node_label         TEXT NOT NULL DEFAULT '',
  job_prefix         TEXT NOT NULL DEFAULT 'MTask-',
  workspace_root     TEXT NOT NULL DEFAULT '',
  default_branch     TEXT NOT NULL DEFAULT 'main',
  timeout_sec        INTEGER NOT NULL DEFAULT 600,
  poll_sec           INTEGER NOT NULL DEFAULT 5,
  configured         INTEGER NOT NULL DEFAULT 0 CHECK (configured IN (0,1)),
  healthy            INTEGER NOT NULL DEFAULT 0 CHECK (healthy IN (0,1)),
  probe_hash         TEXT NOT NULL DEFAULT '',
  health_checked_at  TEXT,
  updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jenkins_jobs (
  id             TEXT PRIMARY KEY,
  product_id     TEXT NOT NULL,
  product_name   TEXT NOT NULL DEFAULT '',
  environment    TEXT NOT NULL DEFAULT 'dev',
  job_name       TEXT NOT NULL,
  job_full_name  TEXT NOT NULL,
  repo_url       TEXT NOT NULL DEFAULT '',
  branch         TEXT NOT NULL DEFAULT 'main',
  install_dir    TEXT NOT NULL DEFAULT '',
  script_path    TEXT NOT NULL DEFAULT '',
  node_label     TEXT NOT NULL DEFAULT '',
  template       TEXT NOT NULL DEFAULT 'served',
  /** T06857（PRD §10 P1）：创建/更新时的模板版本；与当前 TEMPLATE_NAME 不同即提示「模板可升级」。 */
  template_version TEXT NOT NULL DEFAULT '',
  stages_json    TEXT NOT NULL DEFAULT '{}',
  config_xml     TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'idle',
  last_build_id  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT,
  archived       INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jenkins_jobs_full_name ON jenkins_jobs(job_full_name) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_jenkins_jobs_product ON jenkins_jobs(product_id, created_at DESC);

CREATE TABLE IF NOT EXISTS jenkins_builds (
  id                TEXT PRIMARY KEY,
  job_id            TEXT NOT NULL REFERENCES jenkins_jobs(id) ON DELETE CASCADE,
  queue_id          TEXT,
  build_number      INTEGER,
  status            TEXT NOT NULL DEFAULT 'queue',
  stage_source      TEXT NOT NULL DEFAULT 'wfapi',
  idempotency_key   TEXT,
  params_json       TEXT NOT NULL DEFAULT '{}',
  stages_json       TEXT NOT NULL DEFAULT '[]',
  started_at        TEXT,
  finished_at       TEXT,
  duration_ms       INTEGER,
  log_text          TEXT NOT NULL DEFAULT '',
  log_offset        INTEGER NOT NULL DEFAULT 0,
  log_start_line    INTEGER NOT NULL DEFAULT 1,
  log_redacted_count INTEGER NOT NULL DEFAULT 0,
  error_code        TEXT,
  error_message     TEXT,
  error_hint        TEXT,
  abort_requested_at TEXT,
  abort_confirmed_at TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jenkins_builds_job ON jenkins_builds(job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jenkins_builds_status ON jenkins_builds(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jenkins_builds_finished ON jenkins_builds(finished_at);

CREATE TABLE IF NOT EXISTS jenkins_artifacts (
  id          TEXT PRIMARY KEY,
  build_id    TEXT NOT NULL REFERENCES jenkins_builds(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  path        TEXT NOT NULL DEFAULT '',
  url         TEXT NOT NULL DEFAULT '',
  size_bytes  INTEGER NOT NULL DEFAULT 0,
  kind        TEXT NOT NULL DEFAULT 'artifact',
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jenkins_artifacts_build ON jenkins_artifacts(build_id);

CREATE TABLE IF NOT EXISTS jenkins_audit (
  id          TEXT PRIMARY KEY,
  event       TEXT NOT NULL,
  actor       TEXT NOT NULL DEFAULT 'local',
  target      TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jenkins_audit_created ON jenkins_audit(created_at DESC);
`;

export function ensureJenkinsSchema(): void {
  const db = getDb();
  db.exec(JENKINS_SCHEMA_SQL);
  // SQLite 的 CREATE TABLE IF NOT EXISTS 不会给旧库补列；这里做一次幂等迁移。
  const addColumnIfMissing = (table: string, column: string, ddl: string): void => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
    if (!columns.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  };
  addColumnIfMissing('jenkins_builds', 'log_offset', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing('jenkins_builds', 'log_start_line', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing('jenkins_builds', 'log_redacted_count', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing('jenkins_builds', 'idempotency_key', 'TEXT');
  addColumnIfMissing('jenkins_jobs', 'template_version', "TEXT NOT NULL DEFAULT ''");
  // 旧库必须补列后再建唯一索引，否则 CREATE INDEX 会引用不存在的列。
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_jenkins_builds_idem ON jenkins_builds(job_id, idempotency_key) WHERE idempotency_key IS NOT NULL');
  // FR-10：审计保留 90 天；本地单机无登录体系，actor 明确记为 local，启动时清一次过期流水。
  const auditCutoff = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString();
  db.prepare('DELETE FROM jenkins_audit WHERE created_at < ?').run(auditCutoff);
  db.prepare(`INSERT OR IGNORE INTO jenkins_settings (id, updated_at) VALUES ('default', ?)`)
    .run(new Date().toISOString());
}
