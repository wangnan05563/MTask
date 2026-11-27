/**
 * T06485（十一期 M2.5 / PRD §4.13 L-03、L-06）：测试资产跨模块联动契约基础。
 *
 * 单源原则：
 *  - 任务 done / 归档 → 释放 test_task_dedupe，把同键 skipped 草稿条目复位 pending，并发 test:drafts + test:maps；
 *  - 生命周期广播按 ui、performance 分别发 test:archive；purge 额外补 test:drafts/test:maps；
 *  - 任务详情在 meta 已删但批次 purged 时返回 deleted 占位，不产生死链（AC-42/L-03）。
 */
import { getDb } from '../db/connection';
import { emitTestChange } from './TestProtocolService';
import type { TestType } from '../domain/testEnums';

export interface ReleaseResult {
  released: number;
  testType: TestType | null;
  draftIds: string[];
  mapId: string | null;
}

/** 任务关闭（done/归档）→ 释放 dedupe 并复位 skipped 行；幂等，可重复调用。 */
export function releaseTaskTestAssets(taskId: string, reason: string): ReleaseResult {
  const db = getDb();
  const meta = db
    .prepare('SELECT m.test_type, m.map_id, t.project_id FROM test_task_meta m JOIN tasks t ON t.id = m.task_id WHERE m.task_id = ?')
    .get(taskId) as { test_type: TestType; map_id: string | null; project_id: string } | undefined;
  if (!meta) return { released: 0, testType: null, draftIds: [], mapId: null };

  const keys = (db.prepare('SELECT dedupe_key FROM test_task_dedupe WHERE task_id = ?').all(taskId) as Array<{ dedupe_key: string }>)
    .map((r) => r.dedupe_key);
  if (keys.length === 0) return { released: 0, testType: meta.test_type, draftIds: [], mapId: meta.map_id };
  const draftIds = Array.from(
    new Set(
      (db
        .prepare(
          `SELECT DISTINCT draft_id FROM test_draft_items
            WHERE test_type = ? AND status = 'skipped' AND dedupe_key IN (${keys.map(() => '?').join(',')})`,
        )
        .all(meta.test_type, ...keys) as Array<{ draft_id: string }>).map((r) => r.draft_id),
    ),
  );

  const ts = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM test_task_dedupe WHERE task_id = ?').run(taskId);
    for (const key of keys) {
      db.prepare(
        "UPDATE test_draft_items SET status='pending', selected=0, updated_at=? WHERE test_type=? AND status='skipped' AND dedupe_key=?",
      ).run(ts, meta.test_type, key);
    }
    for (const draftId of draftIds) {
      const selectedCount = Number(
        (db.prepare("SELECT COUNT(*) AS c FROM test_draft_items WHERE draft_id=? AND selected=1 AND status='pending'").get(draftId) as { c: number }).c,
      );
      db.prepare('UPDATE test_drafts SET selected_count=?, updated_at=? WHERE id=?').run(selectedCount, ts, draftId);
    }
  });
  tx();

  for (const draftId of draftIds) {
    emitTestChange('drafts', meta.test_type, { kind: 'draft', id: draftId }, { dimension: 'project', projectId: meta.project_id });
  }
  if (meta.map_id) {
    emitTestChange('maps', meta.test_type, { kind: 'map', id: meta.map_id }, { dimension: 'project', projectId: meta.project_id });
  }
  void reason;
  return { released: keys.length, testType: meta.test_type, draftIds, mapId: meta.map_id };
}

/** 任务详情降级：meta 缺失时，若该项目存在 purged 批次且包含该任务 → deleted 占位。 */
export function purgedAssetOfTask(taskId: string, projectId: string): { batchId: string; purgedAt: string; testType: TestType | null } | null {
  const db = getDb();
  const batches = db
    .prepare("SELECT id, purged_at, stats_json FROM test_archive_batches WHERE project_id = ? AND state = 'purged' ORDER BY purged_at DESC LIMIT 20")
    .all(projectId) as Array<{ id: string; purged_at: string | null; stats_json: string }>;
  for (const b of batches) {
    try {
      const stats = JSON.parse(b.stats_json || '{}') as { purged_task_ids?: string[]; purged_task_types?: Record<string, string> };
      if (Array.isArray(stats.purged_task_ids) && stats.purged_task_ids.includes(taskId)) {
        return { batchId: b.id, purgedAt: b.purged_at ?? '', testType: (stats.purged_task_types?.[taskId] as TestType) ?? null };
      }
    } catch {
      // 非法 stats_json 忽略，不影响其它批次
    }
  }
  return null;
}

/** 生命周期广播：按 ui/performance 分别发 archive；purge 额外 drafts/maps。 */
export function emitLifecycleEvents(
  kind: 'snapshot' | 'restore' | 'archive' | 'purge',
  projectId: string,
  batchId: string,
  extra: { mapIds?: string[]; draftIds?: string[] } = {},
): void {
  for (const testType of ['ui', 'performance'] as TestType[]) {
    emitTestChange('archive', testType, { kind: 'batch', id: batchId }, { dimension: 'project', projectId });
  }
  if (kind !== 'purge') return;
  for (const testType of ['ui', 'performance'] as TestType[]) {
    for (const mapId of extra.mapIds ?? []) {
      emitTestChange('maps', testType, { kind: 'map', id: mapId }, { dimension: 'project', projectId });
    }
    for (const draftId of extra.draftIds ?? []) {
      emitTestChange('drafts', testType, { kind: 'draft', id: draftId }, { dimension: 'project', projectId });
    }
  }
}
