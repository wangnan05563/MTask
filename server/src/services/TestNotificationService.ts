/**
 * T06486（十一期 M2.6 / PRD §4.13 L-10、AC-43）：测试通知类型隔离。
 *
 * 复用既有收件箱表（不新建通知系统）：在 inbox_items 上补 test_type / test_kind / deep_link 三列，
 * 事件键含 testType 与实体 ID，保证 UI/性能同编号通知不会互相覆盖；列表查询按 testType 严格过滤。
 */
import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';

export type TestNotificationKind =
  | 'test.map.ready'
  | 'test.map.failed'
  | 'test.run.failed'
  | 'test.report.failed'
  | 'test.report.ready'
  | 'test.gate.passed'
  | 'test.batch.snapshot'
  | 'test.batch.restore'
  | 'test.batch.archive'
  | 'test.batch.purge';

export interface TestNotificationInput {
  kind: TestNotificationKind;
  testType: TestType;
  entityId: string;
  projectId: string;
  title: string;
  body?: string;
  deepLink?: string;
  severity?: 'info' | 'warning' | 'danger';
}

/** 写入（幂等：同 kind+testType+entityId 只保留一条站内信）。返回是否新插入。 */
export function notifyTestEvent(input: TestNotificationInput): boolean {
  const db = getDb();
  const eventKey = `${input.kind}:${input.testType}:${input.entityId}`;
  if (db.prepare('SELECT 1 FROM inbox_items WHERE event_key = ?').get(eventKey)) return false;
  const ts = new Date().toISOString();
  db.prepare(
    `INSERT INTO inbox_items
       (id,type,source,task_id,run_id,project_id,title,body,severity,status,event_key,event_version,unread,
        resolution,created_at,updated_at,last_seen_at,test_type,test_kind,deep_link)
     VALUES (?, 'system', 'manual', NULL, ?, ?, ?, ?, ?, 'open', ?, ?, 1, '', ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    input.entityId,
    input.projectId,
    input.title,
    input.body ?? '',
    input.severity ?? (input.kind === 'test.run.failed' ? 'danger' : 'info'),
    eventKey,
    input.kind,
    ts,
    ts,
    ts,
    input.testType,
    input.kind,
    input.deepLink ?? '',
  );
  return true;
}

export interface TestNotificationRow {
  id: string;
  title: string;
  body: string;
  severity: string;
  status: string;
  test_type: string;
  test_kind: string;
  deep_link: string;
  run_id: string | null;
  project_id: string | null;
  created_at: string;
}

/** 测试通知列表：严格按 testType 过滤；另一类型永远不可见（AC-43）。 */
export function listTestNotifications(filter: { testType: TestType; projectId?: string; status?: string; limit?: number }): TestNotificationRow[] {
  const db = getDb();
  const where: string[] = ["test_kind LIKE 'test.%'", 'test_type = ?'];
  const args: unknown[] = [filter.testType];
  if (filter.projectId) { where.push('project_id = ?'); args.push(filter.projectId); }
  if (filter.status) { where.push('status = ?'); args.push(filter.status); }
  args.push(Math.min(Math.max(Number(filter.limit ?? 50), 1), 200));
  return db
    .prepare(
      `SELECT id,title,body,severity,status,test_type,test_kind,deep_link,run_id,project_id,created_at
         FROM inbox_items WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`,
    )
    .all(...args) as TestNotificationRow[];
}
