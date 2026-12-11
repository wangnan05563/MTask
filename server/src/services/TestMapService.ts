/**
 * T06473（十一期 M1.4）：地图节点人工校正、node_code 跨版本继承快照与墓碑机制（PRD §4.3.5 / FR-MAP-05、FR-MAP-06）。
 *
 * 口径（硬规则）：
 *  1. 仅 draft 版本可编辑；published / stale / archived 一律 TEST_409_MAP_IMMUTABLE；
 *  2. node_code 落库后不可修改；人工改名只改 title，不改 code；
 *  3. 合并 / 废弃写 test_map_node_tombstones(scope_key, code, reason, replaced_by)，重分析命中直接不入新版本；
 *  4. origin='manual' 的节点与人工字段按 code 继承到新版本；AI 与人工冲突时保留人工值、标 needs_review 并写审计。
 */
import { createHash } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';

export class TestMapError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'TestMapError';
  }
}

const now = () => new Date().toISOString();
const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex');
const trim = (s: unknown, max: number) => String(s ?? '').replaceAll(/\s+/g, ' ').trim().slice(0, max);

export type NodeEditAction = 'rename' | 'merge' | 'deprecate' | 'split' | 'restore';

export interface NodeEditInput {
  action: NodeEditAction;
  title?: string;
  description?: string;
  targetCode?: string;
  titles?: string[];
  actor?: string;
}

export interface MapNodeRow {
  id: string;
  test_type: string;
  map_id: string;
  parent_id: string | null;
  level: string;
  code: string;
  title: string;
  route: string;
  description: string;
  source_refs: string;
  fingerprint: string;
  confidence: number;
  needs_review: number;
  origin: string;
  status: string;
  health: string;
  sort_order: number;
}

export function writeTestAudit(
  testType: TestType | string,
  action: string,
  targetType: string,
  targetId: string,
  detail: Record<string, unknown>,
  actor = 'map-service',
  actorType: 'user' | 'agent' | 'system' = 'system',
): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO test_audit_logs (id, test_type, at, actor_type, actor_id, action, target_type, target_id, detail_json, result, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,'ok',?)`,
  ).run(uuidv4(), testType, now(), actorType, actor, action, targetType, targetId, JSON.stringify(detail), now());
}

function loadMapOrThrow(mapId: string): Record<string, unknown> {
  const db = getDb();
  const map = db.prepare('SELECT * FROM test_maps WHERE id = ?').get(mapId) as Record<string, unknown> | undefined;
  if (!map) throw new TestMapError('TEST_404_MAP', `地图不存在：${mapId}`);
  return map;
}

function loadNodeOrThrow(mapId: string, nodeId: string): MapNodeRow {
  const db = getDb();
  const node = db.prepare('SELECT * FROM test_map_nodes WHERE id = ? AND map_id = ?').get(nodeId, mapId) as
    | MapNodeRow
    | undefined;
  if (!node) throw new TestMapError('TEST_404_NODE', `节点不存在或不属于该版本：${nodeId}`);
  return node;
}

function assertDraft(map: Record<string, unknown>): void {
  if (map.status !== 'draft') {
    throw new TestMapError(
      'TEST_409_MAP_IMMUTABLE',
      `版本不可变：${String(map.status)} 版本只读，仅 draft 可编辑（请先重新分析生成草稿）`,
    );
  }
}

function upsertTombstone(map: Record<string, unknown>, code: string, reason: string, replacedBy: string, actor: string): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO test_map_node_tombstones (test_type, scope_key, code, reason, replaced_by, map_id, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(test_type, scope_key, code) DO UPDATE SET
       reason = excluded.reason, replaced_by = excluded.replaced_by, map_id = excluded.map_id,
       created_by = excluded.created_by, created_at = excluded.created_at`,
  ).run(String(map.test_type), String(map.scope_key), code, reason, replacedBy, String(map.id), actor, now());
}

function deleteTombstone(map: Record<string, unknown>, code: string): number {
  const db = getDb();
  const res = db
    .prepare('DELETE FROM test_map_node_tombstones WHERE test_type = ? AND scope_key = ? AND code = ?')
    .run(String(map.test_type), String(map.scope_key), code);
  return Number(res.changes ?? 0);
}

function manualCode(level: string, parentCode: string | null): string {
  const tag = uuidv4().replaceAll('-', '').slice(0, 8);
  if (level === 'function') {
    const pageKey = (parentCode ?? '').replace(/^page:/, '');
    return `fn:${pageKey || 'manual'}:manual:${tag}`;
  }
  if (level === 'page') return `page:manual:${tag}`;
  if (level === 'capability') return `cap:manual:${tag}`;
  if (level === 'menu') return `menu:manual:${tag}`;
  return `manual:${tag}`;
}

/** 人工校正单个节点（仅 draft）。 */
export function patchMapNode(mapId: string, nodeId: string, input: NodeEditInput): { node: MapNodeRow; created?: MapNodeRow[] } {
  const db = getDb();
  const map = loadMapOrThrow(mapId);
  assertDraft(map);
  const testType = String(map.test_type);
  const node = loadNodeOrThrow(mapId, nodeId);
  const actor = trim(input.actor ?? 'local', 80) || 'local';
  const ts = now();

  if (input.action === 'rename') {
    const title = trim(input.title, 120);
    if (!title) throw new TestMapError('TEST_422_BAD_ACTION', '改名必须提供非空 title');
    const description = input.description === undefined ? node.description : trim(input.description, 500);
    db.prepare(
      `UPDATE test_map_nodes SET title=?, description=?, origin='manual', confidence=1, needs_review=0, updated_at=?
       WHERE id = ?`,
    ).run(title, description, ts, node.id);
    writeTestAudit(
      testType,
      'map.node_rename',
      'node',
      node.id,
      { mapId, code: node.code, from: node.title, to: title, splitFrom: '' },
      actor,
      'user',
    );
    return { node: loadNodeOrThrow(mapId, nodeId) };
  }

  if (input.action === 'merge') {
    const targetCode = trim(input.targetCode, 200);
    if (!targetCode) throw new TestMapError('TEST_422_BAD_ACTION', '合并必须提供 targetCode');
    if (targetCode === node.code) throw new TestMapError('TEST_422_BAD_ACTION', '合并目标不能是自身');
    const db2 = getDb();
    const target = db2
      .prepare('SELECT * FROM test_map_nodes WHERE map_id = ? AND code = ?')
      .get(mapId, targetCode) as MapNodeRow | undefined;
    if (!target) throw new TestMapError('TEST_404_NODE', `合并目标不存在：${targetCode}`);
    if (target.status === 'deprecated') throw new TestMapError('TEST_422_BAD_ACTION', '合并目标已废弃');
    const tx = db.transaction(() => {
      db2.prepare(`UPDATE test_map_nodes SET status='deprecated', origin='manual', updated_at=? WHERE id=?`).run(ts, node.id);
      upsertTombstone(map, node.code, 'merge', target.code, actor);
      writeTestAudit(
        testType,
        'map.node_merge',
        'node',
        node.id,
        { mapId, code: node.code, replacedBy: target.code },
        actor,
        'user',
      );
    });
    tx();
    return { node: loadNodeOrThrow(mapId, nodeId) };
  }

  if (input.action === 'deprecate') {
    const tx = db.transaction(() => {
      db.prepare(`UPDATE test_map_nodes SET status='deprecated', origin='manual', updated_at=? WHERE id=?`).run(ts, node.id);
      upsertTombstone(map, node.code, 'deprecate', '', actor);
      writeTestAudit(testType, 'map.node_deprecate', 'node', node.id, { mapId, code: node.code }, actor, 'user');
    });
    tx();
    return { node: loadNodeOrThrow(mapId, nodeId) };
  }

  if (input.action === 'restore') {
    const tx = db.transaction(() => {
      db.prepare(`UPDATE test_map_nodes SET status='active', origin='manual', updated_at=? WHERE id=?`).run(ts, node.id);
      deleteTombstone(map, node.code);
      writeTestAudit(testType, 'map.node_restore', 'node', node.id, { mapId, code: node.code }, actor, 'user');
    });
    tx();
    return { node: loadNodeOrThrow(mapId, nodeId) };
  }

  if (input.action === 'split') {
    const titles = (input.titles ?? []).map((t) => trim(t, 120)).filter(Boolean).slice(0, 9);
    if (titles.length === 0) throw new TestMapError('TEST_422_BAD_ACTION', '拆分必须提供 titles（主节点标题 + 至少 1 个新节点标题）');
    const db2 = getDb();
    const created: MapNodeRow[] = [];
    const parentRow = node.parent_id
      ? (db2.prepare('SELECT code FROM test_map_nodes WHERE id = ?').get(node.parent_id) as { code: string } | undefined)
      : undefined;
    const tx = db2.transaction(() => {
      const mainTitle = titles[0];
      db2
        .prepare(`UPDATE test_map_nodes SET title=?, origin='manual', confidence=1, needs_review=0, updated_at=? WHERE id=?`)
        .run(mainTitle, ts, node.id);
      for (let i = 1; i < titles.length; i += 1) {
        const code = manualCode(node.level, parentRow?.code ?? null);
        const id = uuidv4();
        db2
          .prepare(
            `INSERT INTO test_map_nodes
             (id, test_type, map_id, parent_id, project_id, level, code, title, route, entry, description,
              source_refs, fingerprint, confidence, needs_review, origin, status, health, sort_order, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?, '[]', ?, 1, 0, 'manual', 'new', 'untested', ?, ?, ?)`,
          )
          .run(
            id,
            testType,
            mapId,
            node.parent_id,
            String(map.project_id ?? ''),
            node.level,
            code,
            titles[i],
            node.route,
            `${node.route} → ${titles[i]}`,
            `由「${node.title}」拆分`,
            sha1(`manual-split|${node.code}|${titles[i]}`),
            node.sort_order + i,
            ts,
            ts,
          );
        created.push(loadNodeOrThrow(mapId, id));
      }
      writeTestAudit(
        testType,
        'map.node_split',
        'node',
        node.id,
        { mapId, splitFrom: node.code, mainTitle, created: created.map((c) => c.code) },
        actor,
        'user',
      );
    });
    tx();
    return { node: loadNodeOrThrow(mapId, nodeId), created };
  }

  throw new TestMapError('TEST_422_BAD_ACTION', `不支持的操作：${String((input as { action?: string }).action)}`);
}

/** 人工新增节点（仅 draft），node_code 用 manual: 段，后续重分析按 code 继承。 */
export function addManualNode(
  mapId: string,
  input: { level?: string; title?: string; parentId?: string | null; actor?: string },
): MapNodeRow {
  const db = getDb();
  const map = loadMapOrThrow(mapId);
  assertDraft(map);
  const level = String(input.level ?? 'function');
  if (!['menu', 'page', 'capability', 'function'].includes(level)) {
    throw new TestMapError('TEST_422_BAD_ACTION', `不支持新增该层级：${level}`);
  }
  const title = trim(input.title, 120);
  if (!title) throw new TestMapError('TEST_422_BAD_ACTION', '新增节点必须提供 title');
  let parent: MapNodeRow | null = null;
  if (input.parentId) parent = loadNodeOrThrow(mapId, input.parentId);
  const code = manualCode(level, parent?.code ?? null);
  const id = uuidv4();
  const ts = now();
  const actor = trim(input.actor ?? 'local', 80) || 'local';
  const sortOrder =
    ((db.prepare('SELECT MAX(sort_order) AS m FROM test_map_nodes WHERE map_id = ?').get(mapId) as { m: number | null }).m ??
      0) + 1;
  db.prepare(
    `INSERT INTO test_map_nodes
     (id, test_type, map_id, parent_id, project_id, level, code, title, route, entry, description,
      source_refs, fingerprint, confidence, needs_review, origin, status, health, sort_order, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?, '[]', ?, 1, 0, 'manual', 'new', 'untested', ?, ?, ?)`,
  ).run(
    id,
    String(map.test_type),
    mapId,
    parent?.id ?? null,
    String(map.project_id ?? ''),
    level,
    code,
    title,
    parent?.route ?? '',
    `${parent?.title ? `${parent.title} → ` : ''}${title}（人工新增）`,
    '',
    sha1(`manual-add|${mapId}|${code}`),
    sortOrder,
    ts,
    ts,
  );
  writeTestAudit(
    String(map.test_type),
    'map.node_add_manual',
    'node',
    id,
    { mapId, code, level, title, parentCode: parent?.code ?? '' },
    actor,
    'user',
  );
  return loadNodeOrThrow(mapId, id);
}

export interface TombstoneRow {
  code: string;
  reason: string;
  replaced_by: string;
}

export function listTombstones(mapId: string): TombstoneRow[] {
  const db = getDb();
  const map = loadMapOrThrow(mapId);
  return db
    .prepare('SELECT code, reason, replaced_by FROM test_map_node_tombstones WHERE test_type = ? AND scope_key = ?')
    .all(String(map.test_type), String(map.scope_key)) as TombstoneRow[];
}

export interface SnapshotNode extends MapNodeRow {
  parent_code: string | null;
}

export interface ManualSnapshot {
  nodes: SnapshotNode[];
  tombstones: TombstoneRow[];
  manualByCode: Map<string, SnapshotNode>;
  tombstoneByCode: Map<string, TombstoneRow>;
}

/** 读取继承基线（上一版节点 + 墓碑），供重分析继承/克隆/冲突裁决。 */
export function loadManualSnapshot(baseMapId: string, testType: string): ManualSnapshot {
  const db = getDb();
  if (!baseMapId) {
    return { nodes: [], tombstones: [], manualByCode: new Map(), tombstoneByCode: new Map() };
  }
  const rows = db
    .prepare(
      `SELECT id, test_type, map_id, parent_id, level, code, title, route, description, source_refs, fingerprint,
              confidence, needs_review, origin, status, health, sort_order
       FROM test_map_nodes WHERE map_id = ? AND test_type = ? ORDER BY sort_order ASC, code ASC`,
    )
    .all(baseMapId, testType) as MapNodeRow[];
  const idToCode = new Map(rows.map((r) => [r.id, r.code]));
  const nodes: SnapshotNode[] = rows.map((r) => ({ ...r, parent_code: r.parent_id ? idToCode.get(r.parent_id) ?? null : null }));
  const map = db.prepare('SELECT scope_key FROM test_maps WHERE id = ?').get(baseMapId) as { scope_key: string } | undefined;
  const tombstones = map
    ? (db
        .prepare('SELECT code, reason, replaced_by FROM test_map_node_tombstones WHERE test_type = ? AND scope_key = ?')
        .all(testType, map.scope_key) as TombstoneRow[])
    : [];
  return {
    nodes,
    tombstones,
    manualByCode: new Map(nodes.filter((n) => n.origin === 'manual' && n.status !== 'deprecated').map((n) => [n.code, n])),
    tombstoneByCode: new Map(tombstones.map((t) => [t.code, t])),
  };
}
