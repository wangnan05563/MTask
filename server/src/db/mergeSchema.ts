import { getDb } from './connection';

/**
 * T01115：任务 / 通用需求 / 提示词三模块 AI 合并的增量表与列。
 *
 * - 三张业务表各补 `merged_into TEXT`：非空表示「已被合并」，活跃列表默认隐藏，归档/详情仍可见。
 * - `merge_logs` 独立审计：预览入参摘要、出参全文、耗时、Token 与最终落库产物。
 *   `merge_key` 唯一索引承担幂等键，避免同一组记录重复调用模型、重复计费。
 *
 * 幂等：只加列/建表，不重建既有表；老库/新库均可重复执行。
 */
export function ensureMergeSchema(): void {
  const db = getDb();
  for (const table of ['tasks', 'req_entries', 'prompts']) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'merged_into')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN merged_into TEXT`);
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS merge_logs (
      id            TEXT PRIMARY KEY,
      merge_key     TEXT NOT NULL UNIQUE,
      module        TEXT NOT NULL,
      ids_json      TEXT NOT NULL,
      tool_id       TEXT,
      model         TEXT,
      title         TEXT NOT NULL DEFAULT '',
      content       TEXT NOT NULL DEFAULT '',
      input_digest  TEXT NOT NULL DEFAULT '',
      duration_ms   INTEGER NOT NULL DEFAULT 0,
      tokens        INTEGER NOT NULL DEFAULT 0,
      status        TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','applied')),
      new_task_no   TEXT,
      new_record_id TEXT,
      created_at    TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_merge_logs_created ON merge_logs(created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_merge_logs_status ON merge_logs(status)');
}
