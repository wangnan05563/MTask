/**
 * T06497（十一期 M4.3 / PRD §6.5、FR-MAP-08、AC-33）：
 * 地图与草稿导出（md/json/csv），内容直读 DB，写导出审计。
 */
import { getDb } from '../db/connection';
import { writeTestAudit } from './TestMapService';
import { TestMapError } from './TestMapService';
import { TestDraftError } from './TestDraftService';
import type { TestType } from '../domain/testEnums';

export type ExportFormat = 'md' | 'json' | 'csv';
const FORMATS = new Set<ExportFormat>(['md', 'json', 'csv']);

export interface ExportResult {
  filename: string;
  content: string;
  contentType: string;
  format: ExportFormat;
  rowCount: number;
  target: 'map' | 'draft';
}

function now(): string {
  return new Date().toISOString();
}

function csv(value: unknown): string {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function assertFormat(format: string): ExportFormat {
  const f = String(format || 'json').toLowerCase() as ExportFormat;
  if (!FORMATS.has(f)) throw new TestMapError('TEST_422_EXPORT_FORMAT', `非法导出格式：${format}（仅 md|json|csv）`);
  return f;
}

function contentDisposition(filename: string): string {
  return `attachment; filename="${filename.replaceAll(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function attachmentHeader(filename: string): string {
  return contentDisposition(filename);
}

interface NodeExportRow {
  code: string; title: string; level: string; parent_code: string; route: string; path: string; method: string;
  transaction_name: string; environment: string; fingerprint: string; status: string; health: string; sort_order: number; source_refs: string;
}

function loadNodes(mapId: string, testType: TestType): NodeExportRow[] {
  const db = getDb();
  const rows = db.prepare(
    `SELECT n.code,n.title,n.level,n.route,n.path,n.method,n.transaction_name,n.environment,n.fingerprint,n.status,n.health,n.sort_order,n.source_refs,
            COALESCE(p.code,'') AS parent_code
     FROM test_map_nodes n LEFT JOIN test_map_nodes p ON p.id=n.parent_id
     WHERE n.map_id=? AND n.test_type=? ORDER BY n.sort_order ASC, n.code ASC`,
  ).all(mapId, testType) as NodeExportRow[];
  return rows;
}

/** 导出地图（published/draft/stale/archived 均可；节点清单与 DB 一致）。 */
export function exportMap(mapId: string, testType: TestType, format: string, actor = 'local'): ExportResult {
  const db = getDb();
  const fmt = assertFormat(format);
  const map = db.prepare('SELECT * FROM test_maps WHERE id=?').get(mapId) as Record<string, unknown> | undefined;
  if (!map) throw new TestMapError('TEST_404_MAP', `地图不存在：${mapId}`);
  if (String(map.test_type) !== testType) throw new TestMapError('TEST_404_TEST_TYPE_MISMATCH', '地图类型不匹配');
  const nodes = loadNodes(mapId, testType);
  const stamp = now();
  const baseName = `test-map-${String(map.version || mapId)}-${testType}`;
  let content = '';
  if (fmt === 'json') {
    content = JSON.stringify({
      map: {
        id: map.id, testType: map.test_type, productKey: map.product_key, projectId: map.project_id,
        mapScope: map.map_scope, scopeKey: map.scope_key, version: map.version, status: map.status,
        isActive: Number(map.is_active), baseCommit: map.base_commit, workspaceFingerprint: map.workspace_fingerprint,
        nodeCount: map.node_count, pageCount: map.page_count, functionCount: map.function_count,
        publishedAt: map.published_at, updatedAt: map.updated_at,
      },
      nodes,
      exportedAt: stamp,
    }, null, 2);
  } else if (fmt === 'csv') {
    const headers = ['code', 'title', 'level', 'parent_code', 'route', 'path', 'method', 'transaction_name', 'environment', 'fingerprint', 'status', 'health', 'sort_order', 'source_refs'];
    const lines = [headers.join(',')];
    for (const n of nodes) lines.push([n.code, n.title, n.level, n.parent_code, n.route, n.path, n.method, n.transaction_name, n.environment, n.fingerprint, n.status, n.health, n.sort_order, n.source_refs].map(csv).join(','));
    content = `${lines.join('\n')}\n`;
  } else {
    const lines = [
      `# 测试地图 ${String(map.version)}（${testType}）`,
      '',
      `- 地图 ID：${String(map.id)}`,
      `- 状态：${String(map.status)} / active=${Number(map.is_active)}`,
      `- 作用域：${String(map.map_scope)} / ${String(map.scope_key)}`,
      `- 节点：${nodes.length}（DB node_count=${String(map.node_count)}）`,
      `- 导出时间：${stamp}`,
      '',
      '| code | title | level | parent | route | status | health |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (const n of nodes) lines.push(`| ${[n.code, n.title, n.level, n.parent_code, n.route, n.status, n.health].map((x) => String(x ?? '').replaceAll('|', '\\|')).join(' | ')} |`);
    content = `${lines.join('\n')}\n`;
  }
  const filename = `${baseName}.${fmt}`;
  writeTestAudit(testType, 'map.export', 'map', mapId, { format: fmt, rowCount: nodes.length, filename, mapVersion: map.version, mapStatus: map.status }, actor);
  return { filename, content, contentType: fmt === 'json' ? 'application/json; charset=utf-8' : fmt === 'csv' ? 'text/csv; charset=utf-8' : 'text/markdown; charset=utf-8', format: fmt, rowCount: nodes.length, target: 'map' };
}

/** 导出草稿条目（默认 csv，兼容 md/json）。 */
export function exportDraft(draftId: string, testType: TestType, format: string, actor = 'local'): ExportResult {
  const db = getDb();
  const fmt = assertFormat(format);
  const draft = db.prepare('SELECT * FROM test_drafts WHERE id=?').get(draftId) as Record<string, unknown> | undefined;
  if (!draft) throw new TestDraftError('TEST_404_DRAFT', 404, `草稿不存在：${draftId}`);
  if (String(draft.test_type) !== testType) throw new TestDraftError('TEST_404_TEST_TYPE_MISMATCH', 404, '草稿类型不匹配');
  const items = db.prepare(
    `SELECT i.id,i.node_id,i.node_path,i.title,i.priority,i.complexity,i.target_project_id,i.dedupe_key,i.selected,i.status,i.template_key,i.reject_reason,
            COALESCE(n.code,'') AS node_code, COALESCE(n.level,'') AS node_level
     FROM test_draft_items i LEFT JOIN test_map_nodes n ON n.id=i.node_id
     WHERE i.draft_id=? AND i.test_type=? ORDER BY i.node_path ASC, i.title ASC`,
  ).all(draftId, testType) as Array<Record<string, unknown>>;
  const stamp = now();
  let content = '';
  if (fmt === 'json') {
    content = JSON.stringify({ draft: { id: draft.id, name: draft.name, status: draft.status, coverageMode: draft.coverage_mode, granularity: draft.granularity, baseVersion: draft.base_version, itemCount: draft.item_count, selectedCount: draft.selected_count, rules: draft.rules_json }, items, exportedAt: stamp }, null, 2);
  } else if (fmt === 'md') {
    const lines = [`# 测试草稿 ${String(draft.name)}`, '', `- 状态：${String(draft.status)} / 粒度：${String(draft.granularity)} / 模式：${String(draft.coverage_mode)}`, `- 条目：${items.length}`, '', '| code | title | path | priority | status | selected |', '| --- | --- | --- | --- | --- | --- |'];
    for (const i of items) lines.push(`| ${[i.node_code, i.title, i.node_path, i.priority, i.status, i.selected].map((x) => String(x ?? '').replaceAll('|', '\\|')).join(' | ')} |`);
    content = `${lines.join('\n')}\n`;
  } else {
    const headers = ['node_code', 'node_level', 'title', 'node_path', 'priority', 'complexity', 'status', 'selected', 'dedupe_key', 'target_project_id', 'reject_reason'];
    const lines = [headers.join(',')];
    for (const i of items) lines.push([i.node_code, i.node_level, i.title, i.node_path, i.priority, i.complexity, i.status, i.selected, i.dedupe_key, i.target_project_id, i.reject_reason].map(csv).join(','));
    content = `${lines.join('\n')}\n`;
  }
  const filename = `test-draft-${String(draft.name || draftId).replaceAll(/[^\w\u4e00-\u9fa5.-]+/g, '_')}-${testType}.${fmt}`;
  writeTestAudit(testType, 'draft.export', 'draft', draftId, { format: fmt, rowCount: items.length, filename, draftStatus: draft.status, coverageMode: draft.coverage_mode }, actor);
  return { filename, content, contentType: fmt === 'json' ? 'application/json; charset=utf-8' : fmt === 'csv' ? 'text/csv; charset=utf-8' : 'text/markdown; charset=utf-8', format: fmt, rowCount: items.length, target: 'draft' };
}
