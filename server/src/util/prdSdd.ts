/**
 * T08884：PRD ↔ SDD（方案设计文档）显式关联的写入/查询与批量绑定。
 *
 * 背景：T05208 只提供了「导入时自动建边」与「启动回填」，PRD 管理视图里没有手工补挂 SDD 的入口，
 * 需求跟踪矩阵也只能逐条改 PRD，无法把一批需求一次挂到同一份 PRD/SDD 上。
 * 本模块补齐三个能力（不改动既有的导入/回填链路）：
 *   1. attachSddDoc：在 PRD 管理视图「加 SDD」——解析后的正文落 prd_docs（doc_kind='design'），
 *      并把 related_prd_id 指向当前主 PRD；同名重复上传按覆盖处理，不堆重复行。
 *   2. listSddIndex：按项目返回「主 PRD → 已关联 SDD 列表」，供列表角标与矩阵批量选择共用。
 *   3. batchLinkRequirementsToDoc：矩阵多选后批量挂 PRD / SDD，单事务执行并逐条回报失败原因。
 */
import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import { effectiveDocKind } from './prdDocLink';

/** SDD 文档摘要（PRD 管理列表角标 / 矩阵下拉共用） */
export interface SddMeta {
  id: string;
  filename: string;
  chars: number;
  updated_at: string;
}

interface DocRow {
  id: string;
  project_id: string;
  filename: string;
  doc_kind: string;
  related_prd_id: string;
  archived: number;
  content_md?: string;
  updated_at: string;
}

const nowIso = () => new Date().toISOString();

function readDoc(id: string): DocRow | undefined {
  return getDb().prepare(
    'SELECT id, project_id, filename, doc_kind, related_prd_id, archived, updated_at FROM prd_docs WHERE id = ?',
  ).get(id) as DocRow | undefined;
}

/**
 * 给主 PRD 挂一份 SDD。
 * - 只允许挂到 `doc_kind='prd'` 的文档上（设计/测试文档不再嵌套关联，避免链路过深）；
 * - 同一主 PRD 下同文件名视为「替换」：更新正文与更新时间，返回 replaced=true；
 * - 一个主 PRD 可挂多份 SDD（如方案设计 + 接口设计），列表按更新时间倒序展示。
 */
export function attachSddDoc(primaryPrdId: string, filename: string, contentMd: string): { doc: SddMeta; replaced: boolean } {
  const db = getDb();
  const name = filename.trim();
  if (!name) throw new Error('SDD 文件名不能为空');
  if (!contentMd.trim()) throw new Error('SDD 内容为空：未从文件中提取到可读文本');
  const primary = readDoc(primaryPrdId);
  if (!primary) throw new Error('PRD 文档不存在');
  if (primary.archived) throw new Error('该 PRD 已归档，不能关联 SDD');
  if (effectiveDocKind(primary.filename, primary.doc_kind) !== 'prd') throw new Error('只能给主 PRD 关联 SDD');

  const t = nowIso();
  const existing = db.prepare(
    `SELECT id FROM prd_docs WHERE project_id = ? AND related_prd_id = ? AND filename = ? AND archived = 0`,
  ).get(primary.project_id, primary.id, name) as { id: string } | undefined;

  if (existing) {
    db.prepare('UPDATE prd_docs SET content_md = ?, doc_kind = ?, updated_at = ? WHERE id = ?')
      .run(contentMd, 'design', t, existing.id);
    return {
      doc: { id: existing.id, filename: name, chars: contentMd.length, updated_at: t },
      replaced: true,
    };
  }

  const id = randomUUID();
  db.prepare(
    `INSERT INTO prd_docs (id, project_id, filename, content_md, doc_kind, related_prd_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'design', ?, ?, ?)`,
  ).run(id, primary.project_id, name, contentMd, primary.id, t, t);
  return { doc: { id, filename: name, chars: contentMd.length, updated_at: t }, replaced: false };
}

/** 解除一条 SDD 关联（只清边，不删正文；文档仍在 PRD 列表内以「未关联主 PRD」呈现） */
export function unlinkSddDoc(sddDocId: string): boolean {
  const db = getDb();
  const row = readDoc(sddDocId);
  if (!row) throw new Error('SDD 文档不存在');
  if (!row.related_prd_id) return false;
  db.prepare('UPDATE prd_docs SET related_prd_id = ?, updated_at = ? WHERE id = ?').run('', nowIso(), sddDocId);
  return true;
}

/** 项目内「主 PRD id → 已关联 SDD 列表」索引（仅 design 类型、未归档；按更新时间倒序） */
export function listSddIndex(projectId: string): Record<string, SddMeta[]> {
  const rows = getDb().prepare(
    `SELECT id, filename, doc_kind, related_prd_id, LENGTH(content_md) AS chars, updated_at
       FROM prd_docs
      WHERE project_id = ? AND COALESCE(related_prd_id, '') <> '' AND archived = 0
      ORDER BY updated_at DESC`,
  ).all(projectId) as Array<{ id: string; filename: string; doc_kind: string; related_prd_id: string; chars: number; updated_at: string }>;
  const out: Record<string, SddMeta[]> = {};
  for (const r of rows) {
    if (effectiveDocKind(r.filename, r.doc_kind) !== 'design') continue;
    (out[r.related_prd_id] ??= []).push({ id: r.id, filename: r.filename, chars: Number(r.chars ?? 0), updated_at: r.updated_at });
  }
  return out;
}

/** 批量关联入参：kind='prd' 直接把需求挂到该 PRD；kind='sdd' 先解析 SDD 的主 PRD 再挂 */
export interface BatchLinkInput {
  projectId: string;
  reqIds: string[];
  kind: 'prd' | 'sdd';
  docId: string;
}

export interface BatchLinkResult {
  /** 实际生效的目标主 PRD（SDD 场景为 its related_prd_id） */
  prdId: string;
  docFilename: string;
  updated: number;
  unchanged: number;
  failed: Array<{ id: string; reason: string }>;
}

/**
 * 批量把选中的需求挂到同一份 PRD 或 SDD 所属的主 PRD。
 * 事务一致性：有效行在一个事务里全量更新；无效行（不存在/跨项目）不改动并逐条返回原因，
 * 避免出现「部分更新后前端不知道哪些没生效」的黑箱。
 */
export function batchLinkRequirementsToDoc(input: BatchLinkInput): BatchLinkResult {
  const db = getDb();
  const projectId = String(input.projectId ?? '').trim();
  if (!projectId) throw new Error('projectId 必填');
  const kind = input.kind === 'sdd' ? 'sdd' : 'prd';
  const doc = readDoc(String(input.docId ?? ''));
  if (!doc) throw new Error('目标文档不存在');
  if (doc.archived) throw new Error('目标文档已归档，不能建立关联');
  if (doc.project_id !== projectId) throw new Error('目标文档不属于当前项目');

  let targetPrdId = doc.id;
  if (kind === 'sdd') {
    if (effectiveDocKind(doc.filename, doc.doc_kind) !== 'design') throw new Error('所选文档不是 SDD（方案设计文档）');
    const parent = doc.related_prd_id?.trim();
    if (!parent) throw new Error('该 SDD 尚未关联主 PRD，请先在 PRD 管理视图为它指定主 PRD');
    const parentDoc = readDoc(parent);
    if (!parentDoc) throw new Error('该 SDD 关联的主 PRD 已不存在');
    targetPrdId = parentDoc.id;
  } else if (effectiveDocKind(doc.filename, doc.doc_kind) !== 'prd') {
    throw new Error('所选文档不是主 PRD，请改用「批量关联 SDD」');
  }

  const ids = [...new Set(input.reqIds.map((x) => String(x ?? '').trim()).filter(Boolean))];
  if (ids.length === 0) throw new Error('未选择需求');
  if (ids.length > 500) throw new Error('单次最多关联 500 条需求，请分批处理');

  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT id, prd_id FROM prd_requirements WHERE project_id = ? AND id IN (${placeholders})`,
  ).all(projectId, ...ids) as Array<{ id: string; prd_id: string | null }>;
  const found = new Map(rows.map((r) => [r.id, r.prd_id ?? '']));
  const failed: Array<{ id: string; reason: string }> = [];
  const pending: string[] = [];
  let unchanged = 0;
  for (const id of ids) {
    if (!found.has(id)) {
      failed.push({ id, reason: '需求不存在或不属于当前项目' });
      continue;
    }
    if (found.get(id) === targetPrdId) unchanged += 1;
    else pending.push(id);
  }

  let updated = 0;
  if (pending.length > 0) {
    const t = nowIso();
    const run = db.transaction(() => {
      const stmt = db.prepare('UPDATE prd_requirements SET prd_id = ?, updated_at = ? WHERE id = ? AND project_id = ?');
      for (const id of pending) updated += stmt.run(targetPrdId, t, id, projectId).changes;
    });
    run();
  }

  return { prdId: targetPrdId, docFilename: doc.filename, updated, unchanged, failed };
}