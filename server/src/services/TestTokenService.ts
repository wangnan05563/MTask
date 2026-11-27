/**
 * T06488（十一期 M3.1 / PRD §4.8、FR-PROT-01、AC-31）：Agent Token scope 与鉴权。
 *
 * scope 分层：test:read（GET/上下文/就绪列表）、test:write（claim/report/草稿等写）、test:admin（purge/RBAC）。
 * 兼容：老库 read 凭据迁移为 test:read；老库 write 凭据保持空 test scopes（旧脚本行为不变，
 * 但访问 /api/test/* 返回 403 TEST_403_SCOPE）；主令牌（隧道 accessToken）视为全 scope。
 */
import { getDb } from '../db/connection';
import { loadTunnelConfig } from '../tunnel/tunnel-config';
import { parseTokenScopes, type TestTokenScope } from './RecurringService';

export class TestScopeError extends Error {
  code = 'TEST_403_SCOPE';
  status = 403;
  constructor(message: string) {
    super(message);
    this.name = 'TestScopeError';
  }
}

/** 老库一次性迁移：仅 scopes 为空的行；read→test:read，write 保持空（旧脚本行为不变）。 */
export function migrateLegacyTestScopes(): number {
  const db = getDb();
  const rows = db.prepare("SELECT id, scope FROM api_tokens WHERE COALESCE(scopes,'[]') IN ('','[]')").all() as Array<{ id: string; scope: string }>;
  let migrated = 0;
  for (const row of rows) {
    if (row.scope !== 'read') continue;
    db.prepare('UPDATE api_tokens SET scopes = ? WHERE id = ?').run(JSON.stringify(['test:read']), row.id);
    migrated += 1;
  }
  return migrated;
}

function tokenRow(token: string): { id: string; scopes: TestTokenScope[]; scope: string } | null {
  const row = getDb()
    .prepare('SELECT id, scopes, scope FROM api_tokens WHERE token = ? AND enabled = 1')
    .get(token) as { id: string; scopes?: unknown; scope?: unknown } | undefined;
  if (!row) return null;
  return { id: row.id, scopes: parseTokenScopes(row.scopes), scope: String(row.scope ?? 'write') };
}

/** 测试路由所需 scope：GET→read；purge/RBAC/删除→admin；其余写→write。 */
export function requiredTestScope(method: string, path: string): TestTokenScope {
  const m = method.toUpperCase();
  const p = path.replace(/\/+$/, '') || '/';
  if (p.includes('/purge') || p.includes('/settings') || (m === 'DELETE' && p.startsWith('/maps'))) return 'test:admin';
  if (m === 'GET') return 'test:read';
  return 'test:write';
}

export function scopesAllow(scopes: readonly string[], required: TestTokenScope): boolean {
  if (scopes.includes('test:admin')) return true;
  if (scopes.includes(required)) return true;
  return required === 'test:read' && scopes.includes('test:write');
}

/** /api/test/* 门禁：主令牌或无令牌配置直接放行；api_tokens 凭据按 test scopes 判定。 */
export function assertTestTokenAccess(req: { headers: Record<string, unknown>; method: string; path: string }): void {
  const master = loadTunnelConfig().accessToken;
  const provided = String(req.headers['x-access-token'] ?? '');
  const row = provided ? tokenRow(provided) : null;
  if (row) {
    const required = requiredTestScope(req.method, req.path);
    if (!scopesAllow(row.scopes, required)) {
      throw new TestScopeError(`凭据缺少 ${required}（当前 scopes=${row.scopes.join(',') || '无'}）`);
    }
    return;
  }
  if (!master || provided === master || !provided) return;
  throw new TestScopeError('凭据无效或已停用');
}

/** MCP 工具 scope：read 类 get_context/list_ready；write 类 claim/report/finish/abort/issue；admin 类归档/purge。 */
export function requiredToolScope(toolName: string): TestTokenScope {
  const n = toolName.replace(/^mtask_/, '');
  if (['test_get_context', 'test_list_ready', 'test_get_map', 'test_list_runs', 'test_list_scenarios', 'test_list_run_reports'].includes(n)) return 'test:read';
  if (n.startsWith('test_admin') || n.includes('purge')) return 'test:admin';
  return 'test:write';
}

export function assertToolScope(token: string, toolName: string): void {
  const master = loadTunnelConfig().accessToken;
  const row = token ? tokenRow(token) : null;
  if (row) {
    const required = requiredToolScope(toolName);
    if (!scopesAllow(row.scopes, required)) throw new TestScopeError(`凭据缺少 ${required}`);
    return;
  }
  if (!master || token === master || !token) return;
  throw new TestScopeError('凭据无效或已停用');
}

export function scopesOfToken(token: string): TestTokenScope[] {
  if (!token) return ['test:read', 'test:write', 'test:admin'];
  const row = tokenRow(token);
  return row?.scopes ?? [];
}
