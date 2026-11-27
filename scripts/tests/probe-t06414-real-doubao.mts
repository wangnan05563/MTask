/**
 * T06414 真实豆包 CLI 探针：只验证安装 + 登录状态，不执行任务、不改文件。
 * 运行：ELECTRON_RUN_AS_NODE=1 electron node_modules/tsx/dist/cli.mjs scripts/tests/probe-t06414-real-doubao.mts
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const TMP = `D:/tmp/t06414-real-${process.pid}`;
process.env.MTask_DATA_DIR = join(TMP, 'data');
mkdirSync(process.env.MTask_DATA_DIR, { recursive: true });

const schema = await import('../../server/src/db/schema.ts');
schema.initSchema();
const conn = await import('../../server/src/db/connection.ts');
const db = conn.getDb();
const { ConfigService } = await import('../../server/src/services/ConfigService.ts');
const { cacheClear } = await import('../../server/src/util/ttl-cache.ts');

const now = new Date().toISOString();
db.prepare(`INSERT INTO ai_tools (id, name, type, purpose, endpoint, model, timeout_ms, enabled, created_at, updated_at)
  VALUES ('real-doubao', '真实豆包 CLI', 'doubao-cli', 'develop', 'doubao://cli', '', 60000, 1, ?, ?)`)
  .run(now, now);
cacheClear('aitools');

const result = await ConfigService.testConnection('real-doubao');
console.log(JSON.stringify({
  type: 'doubao-cli',
  ok: result.ok,
  message: result.message,
  checkedAt: new Date().toISOString(),
}, null, 2));

conn.closeDb();
try { rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
