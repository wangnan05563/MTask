#!/usr/bin/env node
/**
 * T09173：存量修复——仅被审计/覆盖核对卡关联、没有真实计划/待办承接的需求，
 * 若被审计卡 done 误驱动为 done/doing，回退为 todo。
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs server/scripts/repair-audit-only-req-status.mts [--dry-run|--apply] [--data-dir=<dir>] [--project=<projectId>]
 * 默认 dry-run 只打印清单不改库；显式 --apply 才会写库。
 */
const args = process.argv.slice(2);
const apply = args.includes('--apply');
if (apply && args.includes('--dry-run')) {
  console.error('参数冲突：--apply 与 --dry-run 只能二选一');
  process.exit(2);
}
const dataDirArg = args.find((a) => a.startsWith('--data-dir='));
if (dataDirArg) process.env.MTask_DATA_DIR = dataDirArg.slice('--data-dir='.length);
const projectArg = args.find((a) => a.startsWith('--project='));
const projectId = projectArg ? projectArg.slice('--project='.length).trim() : undefined;

const { initSchema } = await import('../src/db/schema.ts');
initSchema();
const { getDb, closeDb } = await import('../src/db/connection.ts');
const { repairAuditOnlyReqStatuses } = await import('../src/services/reqStatusSync.ts');

const rows = repairAuditOnlyReqStatuses(getDb(), { projectId, dryRun: !apply });
console.log(JSON.stringify({
  mode: apply ? 'apply' : 'dry-run',
  dataDir: process.env.MTask_DATA_DIR ?? null,
  projectId: projectId ?? null,
  count: rows.length,
  rows,
}, null, 2));
closeDb();