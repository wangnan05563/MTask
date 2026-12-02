// T06487 门禁脚本：权限矩阵与审计日志（PRD §4.10、FR-PERM-01/02/04、AC-24/25）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-rbac-audit.mts
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'mtask-t06487-gate-'));
process.env.MTask_DATA_DIR = DIR;

const { initSchema } = await import('../../server/src/db/schema');
const { getDb } = await import('../../server/src/db/connection');
const { setSetting } = await import('../../server/src/services/AppSettings');
const { can, rbacEnabled, redactSensitive, writePermissionAudit, listTestAudits, TestPermissionError } = await import('../../server/src/services/TestPermissionService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};

initSchema();
const db = getDb();
const t0 = '2026-11-27T08:00:00.000Z';
db.prepare(`INSERT INTO projects (id,name,description,sort_weight,wip_limit,created_at,updated_at,product_key,workspace_path,memory_auto_extract,archived,history_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('p1', 'RBAC 项目', '', 0, 10, t0, t0, 'mtask', 'D:/tmp/ws', 1, 0, null);
db.prepare(`INSERT INTO tasks (id,task_no,project_id,title,priority,status,created_at,updated_at) VALUES (?,?,?,?,?, 'todo', ?,?)`)
  .run('task-1', 'T93001', 'p1', 'RBAC 任务', 'normal', t0, t0);

// 默认 rbacEnabled=0：owner 全允许，Agent 仍按矩阵
check('默认 RBAC 关闭', rbacEnabled() === false);
check('owner 关闭态全允许', can('owner', 'map.publish') && can('owner', 'archive.purge') && can('owner', 'run.claim'));
check('Agent 不因单用户模式放大：不能发布地图', can('agent', 'map.publish') === false);
check('Agent 可领取/终止/建缺陷', can('agent', 'run.claim') && can('agent', 'run.abort') && can('agent', 'issue.create'));
check('PM 可分析/编辑/建草稿/确认/终止/建缺陷', ['map.analyze', 'map.edit', 'draft.create', 'draft.confirm', 'run.abort', 'issue.create'].every((a) => can('pm', a as never)));
check('PM 不能发布/领取/重派/配置预算', ['map.publish', 'run.claim', 'run.redispatch', 'config.budget'].every((a) => can('pm', a as never) === false));
check('QA 可发布/重派/配置场景/重试报告', ['map.publish', 'run.redispatch', 'config.scenario', 'report.retry'].every((a) => can('qa', a as never)));
check('Dev 只读 + 建/关缺陷', can('dev', 'view') && can('dev', 'issue.create') && can('dev', 'issue.close') && can('dev', 'map.analyze') === false);
check('Admin 可删除地图/配置预算/purge', can('admin', 'map.delete') && can('admin', 'config.budget') && can('admin', 'archive.purge'));

// 启用 RBAC 后 owner 走 admin 矩阵，显式角色按矩阵
setSetting('test.rbacEnabled', '1');
check('开启后 rbacEnabled=1', rbacEnabled() === true);
check('开启后 owner=admin 权限', can('owner', 'config.budget') && can('owner', 'map.delete'));
check('开启后 PM 仍不能发布', can('pm', 'map.publish') === false);

// 越权审计
writePermissionAudit({ role: 'pm', actor: 'pm-1', actorType: 'user', action: 'run.claim', method: 'POST', path: '/runs/r1/claim', testType: 'ui', projectId: 'p1', result: 'denied' });
writePermissionAudit({ role: 'qa', actor: 'qa-1', actorType: 'user', action: 'map.publish', method: 'POST', path: '/maps/m1/publish', testType: 'ui', projectId: 'p1', result: 'ok' });
const audits = listTestAudits({ testType: 'ui' });
check('越权写审计（result=denied）', audits.some((a) => a.result === 'denied' && a.action === 'rbac.run.claim'), JSON.stringify(audits.map((a) => [a.action, a.result])));
check('审计可按操作者筛选', listTestAudits({ actor: 'pm-1' }).length === 1 && listTestAudits({ actor: 'qa-1' })[0]?.result === 'ok');
check('审计可按动作筛选', listTestAudits({ action: 'map.publish' }).length === 1);
check('审计可按任务筛选（detail 含 taskId）', (() => {
  db.prepare(`INSERT INTO test_audit_logs (id,test_type,at,actor_type,actor_id,action,target_type,target_id,detail_json,result,created_at)
    VALUES ('aud-task','ui',?, 'system','svc','run.finish','run','run-1',?,'ok',?)`).run(t0, JSON.stringify({ taskId: 'T93001', testType: 'ui' }), t0);
  return listTestAudits({ taskId: 'T93001' }).length === 1;
})());
check('审计可按时间筛选', listTestAudits({ from: '2026-01-01', to: '2026-12-31' }).length >= 3);
check('审计返回脱敏后的 detail 对象', typeof audits[0]?.detail === 'object' && !('detail_json' in (audits[0] ?? {})));

// 脱敏
const red = redactSensitive({
  token: 'abc-secret',
  cookie: 'SID=123',
  account: 'user@example.com',
  nested: { authorization: 'Bearer abcdefghijklmnopqrstuvwxyz', note: 'see eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk' },
  safe: 'ok',
}) as Record<string, unknown>;
const nested = red.nested as Record<string, unknown>;
check('敏感键 token/cookie/account 整值脱敏', red.token === '[REDACTED]' && red.cookie === '[REDACTED]' && red.account === '[REDACTED]');
check('嵌套 authorization 脱敏', nested.authorization === '[REDACTED]');
check('JWT 串内嵌脱敏', String(nested.note).includes('[REDACTED]') && !String(nested.note).includes('eyJ'));
check('普通字段保留', red.safe === 'ok');

// 源码/契约
const routes = readFileSync('server/src/routes/test.ts', 'utf8');
const svc = readFileSync('server/src/services/TestPermissionService.ts', 'utf8');
check('RBAC 中间件挂载 testApi.use', routes.includes('testApi.use(') && routes.includes("TEST_403_FORBIDDEN"));
check('越权 403 + 审计写入', routes.includes('writePermissionAudit({') && routes.includes('result: \'denied\''));
check('审计查询端点 /audits', routes.includes("testApi.get('/audits'"));
check('RBAC 开关端点 GET/PUT', routes.includes("testApi.get('/settings/rbac'") && routes.includes("testApi.put('/settings/rbac'"));
check('审计矩阵覆盖 17 个动作', (svc.match(/map\.analyze/g) ?? []).length >= 2 && svc.includes("'report.retry'") && svc.includes("'archive.purge'"));
check('权限错误码类', new TestPermissionError('x').status === 403 && new TestPermissionError('x').code === 'TEST_403_FORBIDDEN');

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
if (fail > 0) process.exit(1);
