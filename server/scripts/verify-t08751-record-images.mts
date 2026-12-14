/**
 * T08751 门禁：记录图片缩略图、单条上限、事务与删除回写。
 *
 * 用临时数据目录跑真实 schema，验证：
 * - add 保存原图 + 缩略图，meta.has_thumb=true，getData({thumb:true}) 返回缩略图；
 * - 第 13 张被单条记录上限拦截；
 * - 无效图片不会留下半成品（owner.updated_at 不变）；
 * - remove 删除后同步 owner.updated_at。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'mtask-t08751-'));
process.env.MTask_DATA_DIR = dataDir;
process.env.MTASK_QUERY_METRICS = '0';

const { initSchema } = await import('../src/db/schema.ts');
const { getDb, closeDb } = await import('../src/db/connection.ts');
const { RecordImageService } = await import('../src/services/RecordImageService.ts');

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

try {
  // 模拟旧库：record_images 只有上线时的 6 列，没有 thumb/thumb_mime。
  // initSchema 里的 ensureColumn 必须能原地补列，否则老用户升级后缩略图读取会 500。
  const legacy = getDb();
  legacy.exec(`
    CREATE TABLE record_images (
      id TEXT PRIMARY KEY,
      owner_type TEXT NOT NULL CHECK (owner_type IN ('prompt', 'req')),
      owner_id TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'image/png',
      data BLOB NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  closeDb();
  initSchema();
  const db = getDb();
  const cols = db.pragma('table_info(record_images)') as Array<{ name: string }>;
  assert.ok(cols.some((c) => c.name === 'thumb'), '旧库升级应补出 thumb 列');
  assert.ok(cols.some((c) => c.name === 'thumb_mime'), '旧库升级应补出 thumb_mime 列');
  db.prepare("INSERT INTO prompt_categories (id, name, created_at, updated_at) VALUES ('c1', '测试', '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')").run();
  db.prepare("INSERT INTO prompts (id, category_id, title, content, created_at, updated_at) VALUES ('p1', 'c1', 't', '', '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')").run();

  const first = RecordImageService.add('prompt', 'p1', PNG_1PX, PNG_1PX);
  assert.equal(first.has_thumb, true, '带缩略图时 meta.has_thumb 应为 true');
  const full = RecordImageService.getData(first.id);
  const thumb = RecordImageService.getData(first.id, { thumb: true });
  assert.equal(full?.mime_type, 'image/png');
  assert.equal(thumb?.mime_type, 'image/png');
  assert.ok((thumb?.data.length ?? 0) > 0, 'thumb=1 应返回缩略图数据');

  for (let i = 1; i < 12; i += 1) RecordImageService.add('prompt', 'p1', PNG_1PX);
  assert.equal(RecordImageService.listByOwner('prompt', 'p1').length, 12, '应恰好 12 张');
  assert.throws(() => RecordImageService.add('prompt', 'p1', PNG_1PX), /最多 12 张/, '第 13 张应被拦截');

  const before = db.prepare("SELECT updated_at FROM prompts WHERE id = 'p1'").get() as { updated_at: string };
  assert.throws(() => RecordImageService.add('prompt', 'p1', 'not-an-image'), /不是有效的图片/, '非法图片应失败');
  const after = db.prepare("SELECT updated_at FROM prompts WHERE id = 'p1'").get() as { updated_at: string };
  assert.equal(after.updated_at, before.updated_at, '失败上传不应改动 owner.updated_at');

  db.prepare("UPDATE prompts SET updated_at = '2000-01-01T00:00:00.000Z' WHERE id = 'p1'").run();
  assert.equal(RecordImageService.remove(first.id), true);
  const removedOwner = db.prepare("SELECT updated_at FROM prompts WHERE id = 'p1'").get() as { updated_at: string };
  assert.notEqual(removedOwner.updated_at, '2000-01-01T00:00:00.000Z', 'remove 后应回写 owner.updated_at');

  closeDb();
  console.log('[verify:t08751] PASS 旧库补列 / 缩略图 / 12 张上限 / 失败回滚 / 删除回写');
} finally {
  closeDb();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
}
