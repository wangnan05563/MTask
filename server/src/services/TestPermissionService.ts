/**
 * T06487（十一期 M2.7 / PRD §4.10、FR-PERM-01/02/04、AC-24/25）：权限矩阵与审计日志。
 *
 * 口径：
 *  - `test.rbacEnabled=0`（默认）时 owner 全允许；Agent 仍按矩阵收敛（不因单用户模式放大）；
 *  - 角色由请求头 `x-test-role` 显式声明（pm/qa/dev/agent/admin/owner），缺省 owner；
 *  - 越权 403 `TEST_403_FORBIDDEN` 并写 test_audit_logs（result=denied）；
 *  - 审计只追加，支持按任务/操作者/动作/时间筛选；detail_json 返回前做敏感字段脱敏。
 */
import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import { getSetting } from './AppSettings';
import type { TestType } from '../domain/testEnums';

export type TestRole = 'owner' | 'pm' | 'qa' | 'dev' | 'agent' | 'admin';
export type TestAction =
  | 'view'
  | 'map.analyze'
  | 'map.edit'
  | 'map.publish'
  | 'map.delete'
  | 'draft.create'
  | 'draft.confirm'
  | 'run.claim'
  | 'run.abort'
  | 'run.redispatch'
  | 'issue.create'
  | 'issue.close'
  | 'config.budget'
  | 'config.scenario'
  | 'report.retry'
  | 'archive.purge'
  | 'audit.change';

export class TestPermissionError extends Error {
  code = 'TEST_403_FORBIDDEN';
  status = 403;
  constructor(message: string) {
    super(message);
    this.name = 'TestPermissionError';
  }
}

/** §4.10.1 矩阵（owner 仅在 rbacEnabled=0 时全允许；agent 始终按矩阵）。 */
const MATRIX: Record<TestRole, Set<TestAction>> = {
  owner: new Set(),
  admin: new Set(['view', 'map.analyze', 'map.edit', 'map.publish', 'map.delete', 'draft.create', 'draft.confirm', 'run.abort', 'run.redispatch', 'issue.create', 'issue.close', 'config.budget', 'config.scenario', 'report.retry', 'archive.purge', 'audit.change']),
  pm: new Set(['view', 'map.analyze', 'map.edit', 'draft.create', 'draft.confirm', 'run.abort', 'issue.create']),
  qa: new Set(['view', 'map.analyze', 'map.edit', 'map.publish', 'draft.create', 'draft.confirm', 'run.abort', 'run.redispatch', 'issue.create', 'issue.close', 'config.scenario', 'report.retry']),
  dev: new Set(['view', 'issue.create', 'issue.close']),
  agent: new Set(['view', 'run.claim', 'run.abort', 'issue.create']),
};

export function rbacEnabled(): boolean {
  return String(getSetting('test.rbacEnabled') ?? '') === '1';
}

export function roleOf(req: { headers?: Record<string, unknown> }): TestRole {
  const raw = String(req.headers?.['x-test-role'] ?? '').toLowerCase();
  return (['owner', 'pm', 'qa', 'dev', 'agent', 'admin'].includes(raw) ? raw : 'owner') as TestRole;
}

export function actorOf(req: { headers?: Record<string, unknown> }): { id: string; type: 'user' | 'agent' | 'system' } {
  const role = roleOf(req);
  const id = String(req.headers?.['x-test-actor'] ?? role);
  return { id, type: role === 'agent' ? 'agent' : 'user' };
}

export function can(role: TestRole, action: TestAction): boolean {
  if (role === 'owner') return !rbacEnabled() ? true : MATRIX.admin.has(action);
  return MATRIX[role].has(action);
}

export function writePermissionAudit(input: {
  role: TestRole; actor: string; actorType: 'user' | 'agent' | 'system';
  action: TestAction; method: string; path: string; testType: TestType; projectId?: string;
  result: 'ok' | 'denied';
}): void {
  const db = getDb();
  const ts = new Date().toISOString();
  db.prepare(
    `INSERT INTO test_audit_logs (id,test_type,at,actor_type,actor_id,action,target_type,target_id,detail_json,result,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    randomUUID(),
    input.testType,
    ts,
    input.actorType,
    input.actor,
    `rbac.${input.action}`,
    'request',
    `${input.method} ${input.path}`,
    JSON.stringify({ role: input.role, method: input.method, path: input.path, projectId: input.projectId ?? '', testType: input.testType }),
    input.result,
    ts,
  );
}

/** 审计列表（只读、追加写无修改接口）；testType 可选，按任务/操作者/动作/时间筛选。 */
export interface TestAuditFilter {
  testType?: TestType;
  taskId?: string;
  actor?: string;
  action?: string;
  result?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export function listTestAudits(filter: TestAuditFilter = {}): Array<Record<string, unknown>> {
  const db = getDb();
  const where: string[] = [];
  const args: unknown[] = [];
  if (filter.testType) { where.push('test_type = ?'); args.push(filter.testType); }
  if (filter.actor) { where.push('actor_id LIKE ?'); args.push(`%${filter.actor}%`); }
  if (filter.action) { where.push('action LIKE ?'); args.push(`%${filter.action}%`); }
  if (filter.result) { where.push('result = ?'); args.push(filter.result); }
  if (filter.from) { where.push('at >= ?'); args.push(filter.from); }
  if (filter.to) { where.push('at <= ?'); args.push(filter.to); }
  if (filter.taskId) {
    where.push("(target_id = ? OR detail_json LIKE ?)");
    args.push(filter.taskId, `%${filter.taskId}%`);
  }
  args.push(Math.min(Math.max(Number(filter.limit ?? 100), 1), 500));
  const rows = db
    .prepare(
      `SELECT id,test_type,at,actor_type,actor_id,action,target_type,target_id,detail_json,result,created_at
         FROM test_audit_logs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC LIMIT ?`,
    )
    .all(...args) as Array<Record<string, unknown>>;
  return rows.map((r) => {
    let detail: unknown = {};
    try { detail = JSON.parse(String(r.detail_json ?? '{}')); } catch { detail = {}; }
    const { detail_json: _raw, ...rest } = r;
    void _raw;
    return { ...rest, detail: redactSensitive(detail) };
  });
}

const SENSITIVE_KEY = /token|authorization|cookie|password|secret|account|credential/i;
const BEARER = /\b(Bearer\s+)?[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;

/** 递归脱敏：敏感键整值替换，长 JWT/Bearer 串在普通字符串中替换（FR-PERM-04）。 */
export function redactSensitive(value: unknown): unknown {
  if (typeof value === 'string') return value.replaceAll(BEARER, '[REDACTED]').replaceAll(/(Bearer\s+)[^\s"']+/gi, '$1[REDACTED]').replaceAll(/((?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*)[^\s,;"']+/gi, '$1[REDACTED]');
  if (Array.isArray(value)) return value.map((v) => redactSensitive(v));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[REDACTED]' : redactSensitive(v);
    }
    return out;
  }
  return value;
}
