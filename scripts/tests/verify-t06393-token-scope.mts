// T06488 门禁脚本：Agent Token scope 与鉴权（PRD §4.8、FR-PROT-01、AC-31）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-token-scope.mts
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06488-gate-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { TokenService } = await import('../../server/src/services/RecurringService');
const { migrateLegacyTestScopes, assertTestTokenAccess, assertToolScope, requiredTestScope, scopesAllow, TestScopeError } = await import('../../server/src/services/TestTokenService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};
const denied = (fn: () => void): string => {
  try { fn(); return ''; } catch (e) { return e instanceof TestScopeError ? e.code : `OTHER:${String(e)}`; }
};

initSchema();
const db = getDb();
const t0 = '2026-11-27T08:00:00.000Z';
// 老库两条：read/write（scopes 故意留空，模拟升级前）
db.prepare('INSERT INTO api_tokens (id,name,token,scope,scopes,enabled,created_at) VALUES (?,?,?,?,?,1,?)')
  .run('legacy-read', '老只读', 'tok-legacy-read', 'read', '[]', t0);
db.prepare('INSERT INTO api_tokens (id,name,token,scope,scopes,enabled,created_at) VALUES (?,?,?,?,?,1,?)')
  .run('legacy-write', '老读写', 'tok-legacy-write', 'write', '[]', t0);

const migrated = migrateLegacyTestScopes();
const legacyReadScopes = TokenService.list().find((t) => t.id === 'legacy-read')?.scopes ?? [];
const legacyWriteScopes = TokenService.list().find((t) => t.id === 'legacy-write')?.scopes ?? [];
check('老 read 凭据迁移 test:read', migrated === 1 && legacyReadScopes.includes('test:read'), JSON.stringify(legacyReadScopes));
check('老 write 凭据保持空 test scopes（旧脚本不变）', legacyWriteScopes.length === 0, JSON.stringify(legacyWriteScopes));
check('迁移幂等', migrateLegacyTestScopes() === 0);

// 新凭据三类
const read = TokenService.create('test-read', 'read', ['test:read']);
const write = TokenService.create('test-write', 'write', ['test:read', 'test:write']);
const admin = TokenService.create('test-admin', 'write', ['test:admin']);
const defaults = TokenService.create('default-write', 'write');
check('新建 read 凭据 scopes=[' + "'test:read'" + ']', read.scopes.join(',') === 'test:read');
check('新建 write 凭据含 read+write', write.scopes.includes('test:read') && write.scopes.includes('test:write'));
check('新建 admin 凭据', admin.scopes.join(',') === 'test:admin');
check('缺省 scopes 给 test:read/test:write', defaults.scopes.join(',') === 'test:read,test:write');
check('TokenService.list 暴露 scopes', TokenService.list().find((t) => t.id === write.id)?.scopes.includes('test:write') === true);

// scope 判定
check('GET 需要 test:read', requiredTestScope('GET', '/maps') === 'test:read');
check('POST 需要 test:write', requiredTestScope('POST', '/drafts') === 'test:write');
check('purge 需要 test:admin', requiredTestScope('POST', '/archive-batches/b1/purge') === 'test:admin');
check('删除地图需要 admin', requiredTestScope('DELETE', '/maps/m1') === 'test:admin');
check('write 隐含 read', scopesAllow(['test:write'], 'test:read') && !scopesAllow(['test:read'], 'test:write'));
check('admin 隐含全部', scopesAllow(['test:admin'], 'test:read') && scopesAllow(['test:admin'], 'test:write'));

// 路由门禁
const req = (token: string, method: string, path: string) => ({ headers: { 'x-access-token': token }, method, path });
check('无 test:* 老 write 访问 /api/test GET → 403 TEST_403_SCOPE', denied(() => assertTestTokenAccess(req('tok-legacy-write', 'GET', '/maps')) === 'TEST_403_SCOPE'));
check('老 read 凭据 GET 放行', denied(() => assertTestTokenAccess(req('tok-legacy-read', 'GET', '/maps'))) === '');
check('老 read 凭据 claim → 403', denied(() => assertTestTokenAccess(req('tok-legacy-read', 'POST', '/runs/claim')) === 'TEST_403_SCOPE'));
check('test:read 凭据写操作 403', denied(() => assertTestTokenAccess(req(read.token, 'POST', '/drafts')) === 'TEST_403_SCOPE'));
check('test:write 凭据 claim 放行、purge 403', denied(() => assertTestTokenAccess(req(write.token, 'POST', '/runs/claim'))) === '' && denied(() => assertTestTokenAccess(req(write.token, 'POST', '/archive-batches/b1/purge')) === 'TEST_403_SCOPE'));
check('test:admin 凭据 purge 放行', denied(() => assertTestTokenAccess(req(admin.token, 'POST', '/archive-batches/b1/purge'))) === '');
check('主令牌/本地无令牌放行', denied(() => assertTestTokenAccess({ headers: {}, method: 'POST', path: '/archive-batches/b1/purge' })) === '');

// MCP 工具 scope
check('老 read 可调 get_context/list_ready', denied(() => assertToolScope('tok-legacy-read', 'mtask_test_get_context')) === '' && denied(() => assertToolScope('tok-legacy-read', 'mtask_test_list_ready')) === '');
check('老 read 调 claim → 403 TEST_403_SCOPE', denied(() => assertToolScope('tok-legacy-read', 'mtask_test_claim')) === 'TEST_403_SCOPE');
check('test:write 可 claim/report', denied(() => assertToolScope(write.token, 'mtask_test_claim')) === '' && denied(() => assertToolScope(write.token, 'mtask_test_report_run')) === '');
check('test:read 调 report → 403', denied(() => assertToolScope(read.token, 'mtask_test_report_run')) === 'TEST_403_SCOPE');
check('admin 工具需要 test:admin', denied(() => assertToolScope(write.token, 'mtask_test_admin_purge')) === 'TEST_403_SCOPE' && denied(() => assertToolScope(admin.token, 'mtask_test_admin_purge')) === '');

// 路由/管理端点源码
const routes = readFileSync('server/src/routes/test.ts', 'utf8');
const tokenRoutes = readFileSync('server/src/routes/index.ts', 'utf8');
check('test 路由挂 Token scope 门禁', routes.includes('assertTestTokenAccess(') && routes.includes('TEST_403_SCOPE'));
check('Token 创建/更新接受 scopes', tokenRoutes.includes('const scopes = Array.isArray(req.body?.scopes)') && tokenRoutes.includes('TokenService.setScopes'));
check('TokenService.list 含 scopes', readFileSync('server/src/services/RecurringService.ts', 'utf8').includes('scopes: parseTokenScopes'));

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
if (fail > 0) process.exit(1);
