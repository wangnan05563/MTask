/**
 * T06495（十一期 M4.1 / PRD §4.4.3、FR-SPLIT-02、FR-MAP-06、AC-21/22）：
 * 增量分析：基线地图 + 代码变更 → 影响面节点 → 全量/增量建议与理由。
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { getDb } from '../db/connection';
import { writeTestAudit } from './TestMapService';
import { emitTestChange } from './TestProtocolService';
import type { TestType } from '../domain/testEnums';

export class TestIncrementalError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;
  constructor(code: string, status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestIncrementalError';
    this.details = details;
  }
}

export interface IncrementalInput {
  mapId: string;
  testType: TestType;
  baseMapId?: string;
  baseCommit?: string;
  headCommit?: string;
  changedFiles?: string[];
  changedRoutes?: string[];
  changedFileRatio?: number;
  navChangedRatio?: number;
}

interface NodeRow {
  id: string;
  parent_id: string | null;
  level: string;
  code: string;
  title: string;
  route: string;
  path: string;
  source_refs: string;
  fingerprint: string;
  status: string;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value === 'string') { try { return JSON.parse(value) as T; } catch { return fallback; } }
  return (value ?? fallback) as T;
}

function loadMap(mapId: string, testType: TestType): Record<string, unknown> {
  const map = getDb().prepare('SELECT * FROM test_maps WHERE id=?').get(mapId) as Record<string, unknown> | undefined;
  if (!map) throw new TestIncrementalError('TEST_404_MAP', 404, `地图不存在：${mapId}`);
  if (String(map.test_type) !== testType) throw new TestIncrementalError('TEST_404_TEST_TYPE_MISMATCH', 404, '地图类型不匹配');
  return map;
}

function gitChangedFiles(map: Record<string, unknown>, baseCommit: string, headCommit: string | undefined): { files: string[]; repo: string; head: string } {
  const source = parseJson<Record<string, unknown>>(map.source_json, {});
  const repo = String(source.repoPath ?? source.workspace ?? source.repo ?? '');
  if (!repo || !existsSync(repo)) return { files: [], repo: '', head: '' };
  const head = headCommit || execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const diff = execFileSync('git', ['-C', repo, 'diff', '--name-only', `${baseCommit}..${head}`], { encoding: 'utf8' });
  return { files: diff.split(/\r?\n/).map((x) => x.trim()).filter(Boolean), repo, head };
}

function routeMatches(node: NodeRow, routes: string[]): boolean {
  const route = String(node.route || '').trim();
  const path = String(node.path || '').trim();
  return routes.some((r) => {
    const v = String(r ?? '').trim();
    if (!v) return false;
    return (route && (route === v || route.startsWith(`${v}/`) || v.startsWith(`${route}/`))) || (path && path === v);
  });
}

function fileMatches(node: NodeRow, files: string[]): boolean {
  const refs = parseJson<string[]>(node.source_refs, []);
  return refs.some((raw) => {
    const ref = String(raw ?? '').replace(/^file:\/\//i, '').replace(/^repo:/i, '');
    const pathPart = ref.split('#')[0].replace(/^\/+/, '');
    return files.some((f) => {
      const changed = String(f ?? '').replace(/^\/+/, '');
      return pathPart === changed || pathPart.endsWith(`/${changed}`) || changed.endsWith(`/${pathPart}`);
    });
  });
}

function ancestorsOf(nodeId: string, byId: Map<string, NodeRow>): string[] {
  const out: string[] = [];
  let cur = byId.get(nodeId)?.parent_id ?? null;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = byId.get(cur)?.parent_id ?? null;
  }
  return out;
}

/** 分析增量影响面；无基线/基线丢失返回 available=false（不抛异常，UI 可解释禁用原因）。 */
export function analyzeIncremental(input: IncrementalInput): Record<string, unknown> {
  const db = getDb();
  const map = loadMap(input.mapId, input.testType);
  if (map.status !== 'published' || Number(map.is_active) !== 1) {
    return { mapId: input.mapId, testType: input.testType, projectId: String(map.project_id ?? ''), available: false, recommendation: 'full', reason: `当前地图不是 active 已发布版本（${String(map.status)}），只能全量`, changedFiles: [], affected: [], affectedNodeIds: [], ratio: 0, navChangedRatio: 0 };
  }
  const base = input.baseMapId
    ? loadMap(input.baseMapId, input.testType)
    : db.prepare(
        `SELECT * FROM test_maps WHERE test_type=? AND scope_key=? AND id<>? AND status IN ('published','archived','stale')
         ORDER BY COALESCE(published_at,updated_at) DESC LIMIT 1`,
      ).get(input.testType, String(map.scope_key), input.mapId) as Record<string, unknown> | undefined;
  if (!base) return { mapId: input.mapId, testType: input.testType, projectId: String(map.project_id ?? ''), available: false, recommendation: 'full', reason: '无基线地图，增量选项禁用；请先发布一版并积累基线', changedFiles: [], affected: [], affectedNodeIds: [], ratio: 0, navChangedRatio: 0 };
  const activeNodes = db.prepare("SELECT * FROM test_map_nodes WHERE map_id=? AND test_type=? AND status<>'deprecated' ORDER BY sort_order ASC")
    .all(input.mapId, input.testType) as NodeRow[];
  if (!activeNodes.length) return { mapId: input.mapId, testType: input.testType, projectId: String(map.project_id ?? ''), available: false, recommendation: 'full', reason: '当前地图没有可分析节点，需全量', changedFiles: [], affected: [], affectedNodeIds: [], ratio: 0, navChangedRatio: 0 };
  const baseCommit = String(input.baseCommit ?? '').trim();
  let changedFiles = Array.isArray(input.changedFiles) ? input.changedFiles.filter((f) => String(f).trim()) : [];
  const changedRoutes = Array.isArray(input.changedRoutes) ? input.changedRoutes.map((x) => String(x)) : [];
  let head = String(input.headCommit ?? '').trim();
  if (!changedFiles.length && !changedRoutes.length) {
    const commit = baseCommit || String(parseJson<Record<string, unknown>>(base.base_commit, {}).commit ?? '');
    if (!commit) return { mapId: input.mapId, testType: input.testType, projectId: String(map.project_id ?? ''), available: false, recommendation: 'full', reason: '基线 commit 缺失/不可达，需全量重建', changedFiles: [], affected: [], affectedNodeIds: [], ratio: 0, navChangedRatio: 0 };
    const diff = gitChangedFiles(base, commit, head);
    changedFiles = diff.files;
    head = diff.head;
  }
  if (!changedFiles.length && !changedRoutes.length) return { mapId: input.mapId, testType: input.testType, projectId: String(map.project_id ?? ''), available: true, recommendation: 'incremental', reason: '代码变更 0 文件，无可派生节点', changedFiles: [], affected: [], affectedNodeIds: [], ratio: 0, navChangedRatio: 0, baseMapId: String(base.id) };
  const baseNodes = db.prepare('SELECT code,fingerprint,route,path FROM test_map_nodes WHERE map_id=? AND test_type=?').all(String(base.id), input.testType) as Array<{ code: string; fingerprint: string; route: string; path: string }>;
  const baseFp = new Map(baseNodes.map((n) => [String(n.code), String(n.fingerprint)]));
  const byId = new Map(activeNodes.map((n) => [String(n.id), n]));
  const directReasons = new Map<string, string[]>();
  for (const node of activeNodes) {
    if (fileMatches(node, changedFiles)) directReasons.set(node.id, [...(directReasons.get(node.id) ?? []), 'source_changed']);
    if (changedRoutes.length && routeMatches(node, changedRoutes)) directReasons.set(node.id, [...(directReasons.get(node.id) ?? []), 'route_changed']);
    if (baseFp.has(node.code) && baseFp.get(node.code) !== node.fingerprint) directReasons.set(node.id, [...(directReasons.get(node.id) ?? []), 'fingerprint_changed']);
    if (!baseFp.has(node.code)) directReasons.set(node.id, [...(directReasons.get(node.id) ?? []), 'new_node']);
  }
  const affectedIds = new Set<string>(directReasons.keys());
  for (const id of [...affectedIds]) for (const anc of ancestorsOf(id, byId)) affectedIds.add(anc);
  const edges = db.prepare("SELECT from_node_id,to_node_id FROM test_map_edges WHERE map_id=? AND test_type=? AND type='shares_component'").all(input.mapId, input.testType) as Array<{ from_node_id: string; to_node_id: string }>;
  for (const e of edges) {
    if (affectedIds.has(e.from_node_id)) { affectedIds.add(e.to_node_id); for (const a of ancestorsOf(e.to_node_id, byId)) affectedIds.add(a); }
    if (affectedIds.has(e.to_node_id)) { affectedIds.add(e.from_node_id); for (const a of ancestorsOf(e.from_node_id, byId)) affectedIds.add(a); }
  }
  const affected = [...affectedIds].map((id) => {
    const node = byId.get(id)!;
    return { id, code: node.code, title: node.title, level: node.level, reasons: directReasons.get(id) ?? ['ancestor', 'shared_component'] };
  });
  const ratio = Number((affected.length / Math.max(1, activeNodes.length)).toFixed(4));
  const navNodes = activeNodes.filter((n) => ['menu', 'page'].includes(n.level) && routeMatches(n, changedRoutes));
  const navChangedRatio = changedRoutes.length ? Number((navNodes.length / Math.max(1, activeNodes.length)).toFixed(4)) : Number(input.navChangedRatio ?? 0);
  const changedFileRatio = input.changedFileRatio === undefined ? 0 : Math.max(0, Number(input.changedFileRatio));
  const days = base.published_at ? (Date.now() - Date.parse(String(base.published_at))) / 86_400_000 : 0;
  const reasons: string[] = [];
  if (navChangedRatio >= 0.1) reasons.push(`导航/路由结构变更节点占比 ${(navChangedRatio * 100).toFixed(1)}% ≥ 10%，推荐全量`);
  if (ratio >= 0.3) reasons.push(`受影响节点占比 ${(ratio * 100).toFixed(1)}% ≥ 30%，推荐全量`);
  if (days > 30 && changedFileRatio >= 0.3) reasons.push(`距上次发布 ${Math.floor(days)} 天且变更文件占比 ${(changedFileRatio * 100).toFixed(1)}% ≥ 30%，推荐全量`);
  const recommendation = reasons.length ? 'full' : 'incremental';
  return {
    mapId: input.mapId, testType: input.testType, projectId: String(map.project_id ?? ''),
    available: true, recommendation, reason: reasons.join('；') || `仅 ${affected.length} 个受影响节点（${(ratio * 100).toFixed(1)}%），可增量`,
    baseMapId: String(base.id), baseCommit: baseCommit || String(parseJson<Record<string, unknown>>(base.base_commit, {}).commit ?? ''),
    headCommit: head, changedFiles, changedRoutes, changedFileRatio,
    affected, affectedNodeIds: [...affectedIds], ratio, navChangedRatio, activeNodeCount: activeNodes.length,
    forced: false,
  };
}

/** 增量草稿误报统计（来自 draft.item_reject 审计；看板/API 共用）。 */
export function getIncrementalFeedbackStats(testType: TestType, projectId?: string): Record<string, unknown> {
  const rows = getDb().prepare(
    `SELECT detail_json FROM test_audit_logs WHERE test_type=? AND action='draft.item_reject' ${projectId ? "AND json_extract(detail_json,'$.projectId')=?" : ''}`,
  ).all(...(projectId ? [testType, projectId] : [testType])) as Array<{ detail_json: string }>;
  let falsePositive = 0;
  let total = 0;
  for (const r of rows) {
    total += 1;
    const d = parseJson<Record<string, unknown>>(r.detail_json, {});
    if (String(d.reasonCode ?? '') === '误报') falsePositive += 1;
  }
  return { testType, totalRejects: total, falsePositive, falsePositiveRate: total ? Number((falsePositive / total).toFixed(4)) : 0 };
}

/** 写入增量分析审计，供阈值调优与误报率复盘。 */
export function auditIncrementalAnalysis(result: Record<string, unknown>, actor = 'local'): void {
  const db = getDb();
  const mapId = String((result as { mapId?: string }).mapId ?? '');
  if (!mapId) return;
  const testType = String((result as { testType?: string }).testType ?? 'ui') as TestType;
  writeTestAudit(testType, 'map.incremental_analyze', 'map', mapId, {
    recommendation: result.recommendation, affected: (result.affectedNodeIds as string[] | undefined)?.length ?? 0,
    changedFiles: result.changedFiles, reason: result.reason, forced: result.forced === true,
  }, actor);
  emitTestChange('maps', testType, { kind: 'incremental', id: mapId }, { dimension: 'project', projectId: String((result as { projectId?: string }).projectId ?? '') });
}
