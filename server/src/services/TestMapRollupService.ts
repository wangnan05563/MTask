import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';
import { publishMap } from './TestMapAnalyzeService';
import { writeTestAudit } from './TestMapService';
import { emitTestChange } from './TestProtocolService';

/**
 * T06854（P1 / PRD §4.11.2、AC-37）：产品地图 rollup。
 *
 * 产品地图不扫描代码：输入是同 product_key 下活跃项目的 active 项目地图，按 node_code 合并：
 *  - `variants_json` 记录每个来源项目的标题/路由/health，供前端「变体抽屉」展示差异；
 *  - health 取最差（red > flaky > stale > untested > green），避免聚合视图掩盖红节点；
 *  - 发布复用项目地图同一 publishMap 事务（旧 active 归档、新版本 active 唯一）。
 *
 * 失效：源项目地图发布新版本、项目沉淀/归档、产品归属变化时，产品 active 地图转 `stale`；
 * 读取产品地图时再做一次惰性校验（源集合变化即标 stale），保证「重建期间旧版本仍可读」。
 */

export class TestRollupError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = 'TestRollupError';
    this.code = code;
    this.status = status;
  }
}

const HEALTH_RANK: Record<string, number> = { green: 0, untested: 1, stale: 2, flaky: 3, red: 4 };
const worstHealth = (a: string, b: string): string => ((HEALTH_RANK[b] ?? 1) > (HEALTH_RANK[a] ?? 1) ? b : a);
const now = () => new Date().toISOString();

interface SourceMapRow {
  id: string;
  project_id: string;
  version: string;
  status: string;
  project_name: string;
}

interface SourceNodeRow {
  id: string;
  map_id: string;
  parent_id: string | null;
  project_id: string | null;
  level: string;
  code: string;
  title: string;
  route: string;
  entry: string;
  method: string;
  path: string;
  transaction_name: string;
  environment: string;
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

export interface ProductMapRow {
  id: string;
  product_key: string;
  scope_key: string;
  test_type: string;
  status: string;
  is_active: number;
  version: string;
  source_json: string;
}

export function productScopeKey(productKey: string): string {
  return `product:${productKey.trim()}`;
}

/** 同产品下可参与 rollup 的活跃项目地图（published/stale + is_active=1）。 */
export function listRollupSourceMaps(productKey: string, testType: TestType): SourceMapRow[] {
  return getDb()
    .prepare(
      `SELECT m.id, m.project_id, m.version, m.status, p.name AS project_name
       FROM test_maps m JOIN projects p ON p.id = m.project_id
       WHERE m.map_scope = 'project' AND m.test_type = ? AND m.is_active = 1
         AND m.status IN ('published','stale')
         AND p.product_key = ? AND COALESCE(p.history_at,'') = '' AND p.archived = 0
       ORDER BY p.sort_weight ASC, p.created_at ASC`,
    )
    .all(testType, productKey) as SourceMapRow[];
}

function activeProductMap(productKey: string, testType: TestType): ProductMapRow | undefined {
  return getDb()
    .prepare(
      `SELECT * FROM test_maps WHERE map_scope='product' AND scope_key=? AND test_type=? AND is_active=1`,
    )
    .get(productScopeKey(productKey), testType) as ProductMapRow | undefined;
}

function parseJson<T>(raw: string, fallback: T): T {
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

/**
 * 标记产品地图 stale（源变化信号）。仅 published → stale；draft/building 不动，
 * archived 不复活。返回受影响行数。
 */
export function markProductMapStale(projectId: string, testType: TestType): number {
  const db = getDb();
  const project = db.prepare('SELECT product_key FROM projects WHERE id = ?').get(projectId) as
    | { product_key: string | null }
    | undefined;
  const productKey = String(project?.product_key ?? '').trim();
  if (!productKey) return 0;
  const res = db
    .prepare(
      `UPDATE test_maps SET status = 'stale', updated_at = ?
       WHERE map_scope='product' AND scope_key=? AND test_type=? AND is_active=1 AND status='published'`,
    )
    .run(now(), productScopeKey(productKey), testType);
  return Number(res.changes ?? 0);
}

/** 显式按产品标 stale（产品归属调整等无明确项目的事件）。 */
export function markProductKeyStale(productKey: string, testType: TestType): number {
  const key = productKey.trim();
  if (!key) return 0;
  const res = getDb()
    .prepare(
      `UPDATE test_maps SET status = 'stale', updated_at = ?
       WHERE map_scope='product' AND scope_key=? AND test_type=? AND is_active=1 AND status='published'`,
    )
    .run(now(), productScopeKey(key), testType);
  return Number(res.changes ?? 0);
}

/**
 * 惰性新鲜度校验（AC-37「查看产品地图」）：把 source_json 记录的源地图集合与当前的对比，
 * 不一致则把 published 标 stale。重建期间旧 active 仍可读。
 */
export function refreshProductMapFreshness(mapId: string): boolean {
  const db = getDb();
  const map = db.prepare('SELECT * FROM test_maps WHERE id = ? AND map_scope = \'product\'').get(mapId) as
    | ProductMapRow
    | undefined;
  if (!map || map.status !== 'published') return false;
  const source = parseJson<{ maps?: Array<{ mapId: string }> }>(map.source_json, {});
  const recorded = new Set((source.maps ?? []).map((m) => m.mapId).filter(Boolean));
  const current = new Set(listRollupSourceMaps(map.product_key, map.test_type as TestType).map((m) => m.id));
  const same = recorded.size === current.size && [...recorded].every((id) => current.has(id));
  if (same) return false;
  db.prepare(`UPDATE test_maps SET status='stale', updated_at=? WHERE id=?`).run(now(), mapId);
  return true;
}

export interface RollupResult {
  mapId: string;
  productKey: string;
  testType: TestType;
  version: string;
  status: string;
  sourceMaps: Array<{ mapId: string; projectId: string; projectName: string; version: string }>;
  nodeCount: number;
  variantCount: number;
}

/** 构建产品地图；`publish=false` 时保留 draft（供产品地图人工校正后再发布，T06855 P2）。 */
export function rollupProductMap(input: { productKey: string; testType: TestType; actor?: string; publish?: boolean }): RollupResult {
  const db = getDb();
  const productKey = String(input.productKey ?? '').trim();
  if (!productKey) throw new TestRollupError('TEST_422_PRODUCT_REQUIRED', 422, '必须指定 productKey');
  const testType = input.testType;
  const actor = String(input.actor ?? 'local').slice(0, 80) || 'local';
  const sources = listRollupSourceMaps(productKey, testType);
  if (sources.length === 0) {
    throw new TestRollupError('TEST_422_ROLLUP_NO_SOURCE', 422, `产品「${productKey}」下没有可聚合的活跃项目地图（published/stale）`);
  }

  // 上次失败遗留的 draft：整行删除（节点级联），避免同版本序号膨胀
  const drafts = db
    .prepare(`SELECT id FROM test_maps WHERE map_scope='product' AND scope_key=? AND test_type=? AND status='draft'`)
    .all(productScopeKey(productKey), testType) as Array<{ id: string }>;
  for (const d of drafts) db.prepare('DELETE FROM test_maps WHERE id = ?').run(d.id);

  const versionSeq =
    (db.prepare('SELECT COUNT(*) AS c FROM test_maps WHERE scope_key = ? AND test_type = ?').get(productScopeKey(productKey), testType) as { c: number }).c + 1;
  const stamp = new Date();
  const version = `p${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}-${versionSeq}`;
  const mapId = uuidv4();
  const ts = now();
  const sourceJson = JSON.stringify({
    rolledUpAt: ts,
    maps: sources.map((s) => ({
      mapId: s.id, projectId: s.project_id, projectName: s.project_name, version: s.version, status: s.status,
    })),
  });
  db.prepare(
    `INSERT INTO test_maps
     (id, test_type, product_key, project_id, map_scope, scope_key, is_active, status, version,
      base_commit, workspace_fingerprint, default_project_id, source_json, created_by, created_at, updated_at)
     VALUES (?,?,?,NULL,'product',?,0,'draft',?,'{}','',NULL,?,?,?,?)`,
  ).run(mapId, testType, productKey, productScopeKey(productKey), version, sourceJson, actor, ts, ts);

  // 按 code 合并；parent 关系先记录 code，插入后第二遍回填 parent_id
  const placeholders = sources.map(() => '?').join(',');
  const nodeRows = db
    .prepare(`SELECT * FROM test_map_nodes WHERE map_id IN (${placeholders}) AND status <> 'deprecated' ORDER BY sort_order ASC`)
    .all(...sources.map((s) => s.id)) as SourceNodeRow[];
  const idToCodeByMap = new Map<string, Map<string, string>>();
  for (const n of nodeRows) {
    let m = idToCodeByMap.get(n.map_id);
    if (!m) { m = new Map(); idToCodeByMap.set(n.map_id, m); }
    m.set(n.id, n.code);
  }
  const sourceByMap = new Map(sources.map((s) => [s.id, s]));
  interface Merged {
    node: SourceNodeRow;
    variantOf: Array<{ projectId: string; projectName: string; mapId: string; title: string; route: string; health: string; sourceRefs: unknown[] }>;
    parentCode: string | null;
    health: string;
    needsReview: number;
    origin: string;
    confidence: number;
    refs: Set<string>;
  }
  const merged = new Map<string, Merged>();
  for (const n of nodeRows) {
    const map = sourceByMap.get(n.map_id);
    const projectId = String(n.project_id ?? map?.project_id ?? '');
    const projectName = map?.project_name ?? '';
    const sourceRefs = parseJson<unknown[]>(n.source_refs, []);
    const variant = {
      projectId, projectName, mapId: n.map_id, title: n.title, route: n.route, health: n.health, sourceRefs,
    };
    const cur = merged.get(n.code);
    if (!cur) {
      const parentCode = n.parent_id ? (idToCodeByMap.get(n.map_id)?.get(n.parent_id) ?? null) : null;
      merged.set(n.code, {
        node: n,
        variantOf: [variant],
        parentCode,
        health: n.health,
        needsReview: n.needs_review,
        origin: n.origin,
        confidence: Number(n.confidence ?? 0),
        refs: new Set(sourceRefs.map((r) => String(r))),
      });
    } else {
      cur.variantOf.push(variant);
      cur.health = worstHealth(cur.health, n.health);
      cur.needsReview = Math.max(cur.needsReview, n.needs_review);
      if (n.origin === 'manual') cur.origin = 'manual';
      cur.confidence = Math.min(cur.confidence, Number(n.confidence ?? 0));
      for (const r of sourceRefs) cur.refs.add(String(r));
      // 父级 code 只在首个来源缺失时补：不同项目树形状可能不同，保留首个非空的父路径
      if (!cur.parentCode && n.parent_id) {
        cur.parentCode = idToCodeByMap.get(n.map_id)?.get(n.parent_id) ?? null;
      }
    }
  }

  const newIdByCode = new Map<string, string>();
  for (const code of merged.keys()) newIdByCode.set(code, uuidv4());
  const insert = db.prepare(
    `INSERT INTO test_map_nodes
     (id, test_type, map_id, parent_id, project_id, level, code, title, route, entry, method, path, transaction_name,
      environment, description, source_refs, variants_json, fingerprint, confidence, needs_review, origin, status,
      health, sort_order, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  let variantCount = 0;
  const tx = db.transaction(() => {
    for (const [code, m] of merged.entries()) {
      const parentId = m.parentCode ? (newIdByCode.get(m.parentCode) ?? null) : null;
      const variants = m.variantOf;
      variantCount += variants.length;
      insert.run(
        newIdByCode.get(code), testType, mapId, parentId, m.node.project_id, m.node.level, code, m.node.title,
        m.node.route, m.node.entry, m.node.method, m.node.path, m.node.transaction_name, m.node.environment,
        m.node.description, JSON.stringify([...m.refs]), JSON.stringify(variants), m.node.fingerprint,
        m.confidence, m.needsReview, 'merged', 'active',
        m.health, m.node.sort_order, ts, ts,
      );
    }
    const counts = {
      total: merged.size,
      page: [...merged.values()].filter((m) => m.node.level === 'page').length,
      fn: [...merged.values()].filter((m) => m.node.level === 'function').length,
      cap: [...merged.values()].filter((m) => m.node.level === 'capability').length,
      service: [...merged.values()].filter((m) => m.node.level === 'service').length,
      api: [...merged.values()].filter((m) => m.node.level === 'api').length,
      tx: [...merged.values()].filter((m) => m.node.level === 'transaction').length,
    };
    db.prepare(
      `UPDATE test_maps SET node_count=?, page_count=?, function_count=?, capability_count=?,
       service_count=?, api_count=?, transaction_count=?, updated_at=? WHERE id=?`,
    ).run(counts.total, counts.page, counts.fn, counts.cap, counts.service, counts.api, counts.tx, ts, mapId);
  });
  tx();

  const published = input.publish === false ? null : publishMap(mapId, actor);
  writeTestAudit(testType, 'map.product_rollup', 'map', mapId, {
    productKey, version, sources: sources.map((s) => s.id), nodeCount: merged.size, variantCount,
    published: published !== null,
  }, actor, 'system');
  emitTestChange('maps', testType, { kind: 'map', id: mapId }, { dimension: 'product', productKey });

  return {
    mapId,
    productKey,
    testType,
    version,
    status: published ? String(published.status ?? 'published') : 'draft',
    sourceMaps: sources.map((s) => ({ mapId: s.id, projectId: s.project_id, projectName: s.project_name, version: s.version })),
    nodeCount: merged.size,
    variantCount,
  };
}
