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

/** 单条记录的附件硬上限：与前端提示保持一致，避免 JSON 请求体撞 30MB 上限。 */
export const MAX_IMAGES_PER_RECORD = 12;
/** 单条记录附件总字节上限（不含缩略图）。 */
export const MAX_TOTAL_IMAGE_BYTES = 24 * 1024 * 1024;
/** 前端生成的缩略图上限；超过视为无效缩略图，降级回原图。 */
const MAX_THUMB_BYTES = 512 * 1024;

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
  /** 是否带客户端生成的缩略图（无缩略图时前端回退原图） */
  has_thumb: boolean;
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

function toMeta(r: Omit<ImageRow, 'data'> & { size?: number; has_thumb?: number | boolean }): RecordImageMeta {
  return {
    id: r.id,
    owner_type: r.owner_type,
    owner_id: r.owner_id,
    mime_type: r.mime_type,
    size: r.size ?? 0,
    created_at: r.created_at,
    has_thumb: Boolean(r.has_thumb),
  };
}

/** 缩略图只接受浏览器 canvas 生成的 JPEG/PNG；魔法数不符时返回 null（降级原图）。 */
function normalizeThumb(base64?: string): { buf: Buffer; mime: string } | null {
  if (!base64) return null;
  const buf = Buffer.from(base64, 'base64');
  if (buf.length === 0 || buf.length > MAX_THUMB_BYTES) return null;
  const mime = sniffImageMime(buf);
  return mime ? { buf, mime } : null;
}

function assertOwner(ownerType: RecordImageOwner, ownerId: string): void {
  const table = OWNER_TABLE[ownerType];
  if (!table) throw new Error('不支持的附件归属类型');
  if (!getDb().prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(ownerId)) {
    throw new Error(ownerType === 'prompt' ? '提示词不存在' : '通用需求不存在');
  }
}

export const RecordImageService = {
  /**
   * 保存一张图片（base64 数据）及可选缩略图，返回元信息。
   * 归属校验、数量/总字节上限、INSERT 与 updated_at 更新在同一事务内完成，
   * 独立上传接口与“建记录时批量带图”都不会留下半成品。
   */
  add(ownerType: RecordImageOwner, ownerId: string, base64: string, thumbBase64?: string): RecordImageMeta {
    const db = getDb();
    const tx = db.transaction((): RecordImageMeta => {
      assertOwner(ownerType, ownerId);
      const buf = Buffer.from(base64, 'base64');
      if (buf.length === 0) throw new Error('图片数据为空');
      if (buf.length > MAX_IMAGE_BYTES) throw new Error(`图片超过 ${MAX_IMAGE_BYTES / 1024 / 1024}MB 上限`);
      const mime = sniffImageMime(buf);
      if (!mime) throw new Error('不是有效的图片数据（支持 PNG/JPEG/WebP/GIF/BMP）');

      const stats = db.prepare(
        'SELECT COUNT(*) AS count, COALESCE(SUM(length(data)), 0) AS total FROM record_images WHERE owner_type = ? AND owner_id = ?',
      ).get(ownerType, ownerId) as { count: number; total: number };
      if (stats.count >= MAX_IMAGES_PER_RECORD) throw new Error(`单条记录最多 ${MAX_IMAGES_PER_RECORD} 张图片`);
      if (stats.total + buf.length > MAX_TOTAL_IMAGE_BYTES) {
        throw new Error(`单条记录图片总大小超过 ${MAX_TOTAL_IMAGE_BYTES / 1024 / 1024}MB 上限`);
      }

      const thumb = normalizeThumb(thumbBase64);
      const id = uuid();
      db.prepare(
        'INSERT INTO record_images (id, owner_type, owner_id, mime_type, data, thumb, thumb_mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(id, ownerType, ownerId, mime, buf, thumb?.buf ?? null, thumb?.mime ?? null, now());
      // 附件变更属于记录内容变更：同步 updated_at，列表按更新时间排序时能反映有新附件
      db.prepare(`UPDATE ${OWNER_TABLE[ownerType]} SET updated_at = ? WHERE id = ?`).run(now(), ownerId);
      return this.getMeta(id)!;
    });
    return tx();
  },

  /** 单张图片元信息 */
  getMeta(id: string): RecordImageMeta | null {
    const row = getDb().prepare(
      'SELECT id, owner_type, owner_id, mime_type, length(data) AS size, created_at, thumb IS NOT NULL AS has_thumb FROM record_images WHERE id = ?',
    ).get(id) as (Omit<ImageRow, 'data'> & { size: number; has_thumb: number }) | undefined;
    return row ? toMeta(row) : null;
  },

  /** 单条记录的图片列表（按上传顺序，不含 BLOB） */
  listByOwner(ownerType: RecordImageOwner, ownerId: string): RecordImageMeta[] {
    const rows = getDb().prepare(
      'SELECT id, owner_type, owner_id, mime_type, length(data) AS size, created_at, thumb IS NOT NULL AS has_thumb FROM record_images WHERE owner_type = ? AND owner_id = ? ORDER BY created_at',
    ).all(ownerType, ownerId) as (Omit<ImageRow, 'data'> & { size: number; has_thumb: number })[];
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
        `SELECT id, owner_type, owner_id, mime_type, length(data) AS size, created_at, thumb IS NOT NULL AS has_thumb
         FROM record_images
         WHERE owner_type = ? AND owner_id IN (${placeholders})
         ORDER BY created_at`,
      ).all(ownerType, ...chunk) as (Omit<ImageRow, 'data'> & { size: number; has_thumb: number })[];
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

  /** 读取图片二进制（供 GET /api/images/:id 输出）；thumb=true 时优先缩略图，无缩略图返回 null */
  getData(id: string, opts: { thumb?: boolean } = {}): { mime_type: string; data: Buffer } | null {
    const db = getDb();
    if (opts.thumb) {
      const row = db.prepare('SELECT thumb_mime, thumb FROM record_images WHERE id = ?').get(id) as
        | { thumb_mime: string | null; thumb: Buffer | null }
        | undefined;
      return row?.thumb && row.thumb_mime ? { mime_type: row.thumb_mime, data: row.thumb } : null;
    }
    const row = db.prepare('SELECT mime_type, data FROM record_images WHERE id = ?').get(id) as
      | { mime_type: string; data: Buffer }
      | undefined;
    return row ?? null;
  },

  /** 删除单张图片，并同步记录 updated_at */
  remove(id: string): boolean {
    const db = getDb();
    const tx = db.transaction((): boolean => {
      const row = db.prepare('SELECT owner_type, owner_id FROM record_images WHERE id = ?').get(id) as
        | { owner_type: RecordImageOwner; owner_id: string }
        | undefined;
      if (!row) return false;
      const deleted = db.prepare('DELETE FROM record_images WHERE id = ?').run(id).changes > 0;
      if (deleted) {
        db.prepare(`UPDATE ${OWNER_TABLE[row.owner_type]} SET updated_at = ? WHERE id = ?`).run(now(), row.owner_id);
      }
      return Boolean(deleted);
    });
    return tx();
  },
};
