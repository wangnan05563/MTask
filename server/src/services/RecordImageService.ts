/**
 * T08751：提示词 / 通用需求记录的图片附件。
 *
 * 任务菜单已有 task_images；提示词与通用需求是两类独立记录，不能复用带
 * tasks 外键的 task_images，因此用 record_images 按 owner_type + owner_id 挂载。
 * 读取仍复用 GET /api/images/:id，前端无需区分图片来源。
 */
import { v4 as uuid } from 'uuid';
import { getDb } from '../db/connection';
import { MAX_IMAGE_BYTES } from './TaskImageService';

export type RecordImageOwner = 'prompt' | 'req';

/** 按文件魔数识别真实格式，避免把任意 base64 当图片入库 */
function sniffImageMime(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && buf.toString('ascii', 0, 6).startsWith('GIF8')) return 'image/gif';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  return null;
}

/** 归属类型 → 记录表（用于校验 owner 是否存在） */
const OWNER_TABLE: Record<RecordImageOwner, string> = {
  prompt: 'prompts',
  req: 'req_entries',
};

export interface RecordImageMeta {
  id: string;
  owner_type: RecordImageOwner;
  owner_id: string;
  mime_type: string;
  size: number;
  created_at: string;
}

interface ImageRow {
  id: string;
  owner_type: RecordImageOwner;
  owner_id: string;
  mime_type: string;
  data: Buffer;
  created_at: string;
}

function now(): string {
  return new Date().toISOString();
}

function toMeta(r: Omit<ImageRow, 'data'> & { size?: number }): RecordImageMeta {
  return {
    id: r.id,
    owner_type: r.owner_type,
    owner_id: r.owner_id,
    mime_type: r.mime_type,
    size: r.size ?? 0,
    created_at: r.created_at,
  };
}

function assertOwner(ownerType: RecordImageOwner, ownerId: string): void {
  const table = OWNER_TABLE[ownerType];
  if (!table) throw new Error('不支持的附件归属类型');
  if (!getDb().prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(ownerId)) {
    throw new Error(ownerType === 'prompt' ? '提示词不存在' : '通用需求不存在');
  }
}

export const RecordImageService = {
  /** 保存一张图片（base64 数据），返回元信息 */
  add(ownerType: RecordImageOwner, ownerId: string, base64: string): RecordImageMeta {
    assertOwner(ownerType, ownerId);
    const buf = Buffer.from(base64, 'base64');
    if (buf.length === 0) throw new Error('图片数据为空');
    if (buf.length > MAX_IMAGE_BYTES) throw new Error(`图片超过 ${MAX_IMAGE_BYTES / 1024 / 1024}MB 上限`);
    const mime = sniffImageMime(buf);
    if (!mime) throw new Error('不是有效的图片数据（支持 PNG/JPEG/WebP/GIF/BMP）');
    const id = uuid();
    getDb().prepare(
      'INSERT INTO record_images (id, owner_type, owner_id, mime_type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, ownerType, ownerId, mime, buf, now());
    // 附件变更属于记录内容变更：同步 updated_at，列表按更新时间排序时能反映有新附件
    const table = OWNER_TABLE[ownerType];
    getDb().prepare(`UPDATE ${table} SET updated_at = ? WHERE id = ?`).run(now(), ownerId);
    return this.getMeta(id)!;
  },

  /** 单张图片元信息 */
  getMeta(id: string): RecordImageMeta | null {
    const row = getDb().prepare(
      'SELECT id, owner_type, owner_id, mime_type, length(data) AS size, created_at FROM record_images WHERE id = ?',
    ).get(id) as (Omit<ImageRow, 'data'> & { size: number }) | undefined;
    return row ? toMeta(row) : null;
  },

  /** 单条记录的图片列表（按上传顺序，不含 BLOB） */
  listByOwner(ownerType: RecordImageOwner, ownerId: string): RecordImageMeta[] {
    const rows = getDb().prepare(
      'SELECT id, owner_type, owner_id, mime_type, length(data) AS size, created_at FROM record_images WHERE owner_type = ? AND owner_id = ? ORDER BY created_at',
    ).all(ownerType, ownerId) as (Omit<ImageRow, 'data'> & { size: number })[];
    return rows.map(toMeta);
  },

  /** 批量记录的图片映射（列表渲染用，一次查询避免 N+1；分片规避 SQLite 变量上限） */
  mapByOwners(ownerType: RecordImageOwner, ownerIds: string[]): Map<string, RecordImageMeta[]> {
    const map = new Map<string, RecordImageMeta[]>();
    if (ownerIds.length === 0) return map;
    const db = getDb();
    const BATCH = 200;
    for (let i = 0; i < ownerIds.length; i += BATCH) {
      const chunk = ownerIds.slice(i, i + BATCH);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = db.prepare(
        `SELECT id, owner_type, owner_id, mime_type, length(data) AS size, created_at
         FROM record_images
         WHERE owner_type = ? AND owner_id IN (${placeholders})
         ORDER BY created_at`,
      ).all(ownerType, ...chunk) as (Omit<ImageRow, 'data'> & { size: number })[];
      for (const r of rows) {
        const list = map.get(r.owner_id) ?? [];
        list.push(toMeta(r));
        map.set(r.owner_id, list);
      }
    }
    return map;
  },

  /** 给列表行附加 images 元信息（不改变原行字段） */
  attach<T extends { id: string }>(ownerType: RecordImageOwner, rows: T[]): Array<T & { images: RecordImageMeta[] }> {
    const map = this.mapByOwners(ownerType, rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, images: map.get(r.id) ?? [] }));
  },

  /** 读取图片二进制（供 GET /api/images/:id 输出） */
  getData(id: string): { mime_type: string; data: Buffer } | null {
    const row = getDb().prepare('SELECT mime_type, data FROM record_images WHERE id = ?').get(id) as
      | { mime_type: string; data: Buffer }
      | undefined;
    return row ?? null;
  },

  /** 删除单张图片 */
  remove(id: string): boolean {
    return getDb().prepare('DELETE FROM record_images WHERE id = ?').run(id).changes > 0;
  },
};
