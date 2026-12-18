/**
 * T06476（十一期 M1.6）：拆分范围 / 三种粒度 / 草稿生成（PRD §4.4、FR-SPLIT-01/03/04、AC-06/07/08）。
 *
 * 口径：
 *  - 草稿只基于已发布（或 stale 仍 active）地图的 active 节点；
 *  - 菜单级=menu 节点、页面级=page 节点、功能点级=function 节点，各节点 1 条；
 *  - dedupe_key = sha1(testType|normalize(node_code)|granularity|target_project_id|scenario_id|fingerprint)；
 *    命中 test_task_dedupe（已有开放任务）→ 条目标「已存在（Txxxxx）」且默认不勾选；
 *  - 标题 / 优先级 / 复杂度 / 模板按 §4.4.5、§4.4.6。
 */
import { createHash, randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import { nextTaskNo } from './TaskService';
import { notifyChange } from './ChangeBus';
import { emitTestChange } from './TestProtocolService';
import { normalizeNodeKey, TEST_TYPE_LABELS, type TestType } from '../domain/testEnums';
import { assertEntityTestType } from './TestProtocolService';
import { DEFAULT_ACCEPTANCE_THRESHOLD, renderTaskTemplate, templateKeyFor } from './TestTaskTemplateService';
import { analyzeIncremental, auditIncrementalAnalysis, type IncrementalInput } from './TestIncrementalService';
import { writeTestAudit } from './TestMapService';

export type SplitGranularity = 'menu' | 'page' | 'function';
const GRANULARITIES = new Set(['menu', 'page', 'function']);
const LEVEL_BY_GRANULARITY: Record<SplitGranularity, string> = {
  menu: 'menu',
  page: 'page',
  function: 'function',
};
const GRANULARITY_LABEL: Record<SplitGranularity, string> = { menu: '菜单级', page: '页面级', function: '功能点级' };

export class TestDraftError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;
  constructor(code: string, status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
    this.name = 'TestDraftError';
  }
}

interface MapRow {
  id: string;
  test_type: string;
  status: string;
  is_active: number;
  version: string;
  project_id: string | null;
  product_key: string;
  map_scope: string;
  scope_key: string;
}

interface NodeRow {
  id: string;
  parent_id: string | null;
  level: string;
  code: string;
  title: string;
  route: string;
  description: string;
  fingerprint: string;
  status: string;
  sort_order: number;
  needs_review?: number;
  confidence?: number;
  source_refs?: string;
}

const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex');
const now = () => new Date().toISOString();

export function dedupeKeyOf(input: {
  testType: TestType;
  nodeCode: string;
  granularity: SplitGranularity | 'scenario';
  targetProjectId: string;
  scenarioId?: string;
  fingerprint: string;
}): string {
  return sha1(
    [input.testType, normalizeNodeKey(input.nodeCode).toLowerCase(), input.granularity, input.targetProjectId, input.scenarioId ?? '', input.fingerprint].join('|'),
  );
}

function loadMapOrThrow(mapId: string): MapRow {
  const map = getDb().prepare('SELECT * FROM test_maps WHERE id = ?').get(mapId) as MapRow | undefined;
  if (!map) throw new TestDraftError('TEST_404_MAP', 404, `地图不存在：${mapId}`);
  return map;
}

function nodePath(nodes: NodeRow[], node: NodeRow): string {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parts: string[] = [];
  let cur: NodeRow | undefined = node;
  while (cur) {
    parts.unshift(cur.title);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return parts.join(' → ');
}

function descendantNodes(node: NodeRow, nodes: NodeRow[]): NodeRow[] {
  const children = new Map<string, NodeRow[]>();
  for (const n of nodes) {
    if (!n.parent_id) continue;
    const list = children.get(n.parent_id) ?? [];
    list.push(n);
    children.set(n.parent_id, list);
  }
  const out: NodeRow[] = [];
  const queue = [...(children.get(node.id) ?? [])];
  while (queue.length > 0) {
    const cur = queue.shift() as NodeRow;
    out.push(cur);
    queue.push(...(children.get(cur.id) ?? []));
  }
  return out;
}

/** 菜单节点的全部后代页面（页面挂在二级页签下，不能只看直接子节点）。 */
function descendantPages(node: NodeRow, nodes: NodeRow[]): NodeRow[] {
  return descendantNodes(node, nodes).filter((n) => n.level === 'page');
}

/** T08887：功能点地图没有 page 节点，菜单下的能力节点（capability）也需纳入统计与模板。 */
function descendantCapabilities(node: NodeRow, nodes: NodeRow[]): NodeRow[] {
  return descendantNodes(node, nodes).filter((n) => n.level === 'capability');
}

function descendantFunctions(node: NodeRow, nodes: NodeRow[]): NodeRow[] {
  if (node.level === 'function') return [node];
  const ids = new Set<string>([node.id]);
  for (const d of descendantNodes(node, nodes)) ids.add(d.id);
  return nodes.filter((n) => n.level === 'function' && n.parent_id && ids.has(n.parent_id));
}

function shortVersion(version: string): string {
  const m = /(v\d{8}-\d+|v\d{4,})/.exec(version);
  return m?.[1] ?? version.slice(0, 18);
}

function sourceRefSymbol(node: NodeRow): string {
  const raw = String(node.source_refs ?? '').trim();
  let refs: string[] = [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) refs = parsed.map(String);
  } catch { /* 兼容逗号分隔的旧数据 */ }
  if (refs.length === 0) refs = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  const first = refs[0] ?? '';
  const hash = first.lastIndexOf('#');
  return hash >= 0 ? first.slice(hash + 1).trim() : '';
}

/** 旧地图可能已把表达式 placeholder 写成标题；拆分时不能再给它生成不可执行任务。 */
function isPlaceholderFunctionNode(node: NodeRow): boolean {
  if (node.level !== 'function') return false;
  const title = String(node.title ?? '').trim();
  if (!title) return true;
  if (/^填写\s*$/.test(title)) return true;
  if (/^填写\s*(?:请|如|例如|选填|URL|http|karpathy-|model|api|key|token)/i.test(title)) return true;
  // 填写p.placeholder / 填写matchedSharedPreset?.model ??
  if (/^填写\s*[A-Za-z_$][\w$]*(?:(?:\.[\w$]+)|(?:\?\.)[\w$]*)*(?:\s*\?\?[\s\S]*)?$/.test(title)) return true;
  const symbol = sourceRefSymbol(node);
  const control = /^(?:el-input|el-select|input|textarea|select|Input|InputNumber|Select|DatePicker|RangePicker):(.+)$/.exec(symbol);
  if (control) {
    const name = control[1].trim();
    if (/^[a-z_$][\w$]*$/.test(name)) return true;
    if (/^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$/.test(name)) return true;
    if (/\?\.|\?\?|===|&&|\|\||=>|[{}]/.test(name)) return true;
    if (/^[a-z][\w-]*$/.test(name)) return true;
    if (/^(?:如|例如|比如|请输入|请填写|选填)/.test(name)) return true;
  }
  if (symbol === 'button:action') return true;
  return false;
}

function sourceEvidenceOf(node: NodeRow): string {
  const raw = String(node.source_refs ?? '').trim();
  let refs: string[] = [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) refs = parsed.map(String);
  } catch { /* ignore */ }
  if (refs.length === 0) refs = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  return refs.length ? refs.slice(0, 3).map((r) => `  - ${r}`).join('\n') : '  - 无（静态分析未记录到控件源码位置）';
}

function pageContextOf(node: NodeRow): string {
  const description = String(node.description ?? '');
  const m = /(?:前置|页面上下文)[:：]\s*([^；）]+)/.exec(description);
  return (m?.[1] ?? '').trim();
}

/**
 * T08715：标题不再拼接项目名——同一项目里每条任务都带同样的项目名只是视觉冗余，
 * 项目上下文由顶部项目选择器/面包屑承载。保留粒度与地图版本用于区分颗粒度与来源。
 * 历史任务标题里的「｜项目名｜」由前端展示层 stripTestTitleProject 去掉。
 */
function titleOf(node: NodeRow, granularity: SplitGranularity, map: MapRow): string {
  const raw = `【测试】【UI】${node.title}·${GRANULARITY_LABEL[granularity]}｜${shortVersion(map.version)}`;
  if (raw.length <= 60) return raw;
  const tail = `·${GRANULARITY_LABEL[granularity]}｜${shortVersion(map.version)}`;
  return `${`【测试】【UI】${node.title}`.slice(0, Math.max(6, 60 - tail.length))}${tail}`.slice(0, 60);
}

function priorityOf(node: NodeRow, granularity: SplitGranularity, nodes: NodeRow[]): string {
  if (granularity === 'menu') {
    return ['首页', '任务', '项目'].some((k) => node.title.includes(k)) ? 'high' : 'normal';
  }
  if (granularity === 'function') return 'normal';
  return descendantFunctions(node, nodes).length >= 8 ? 'high' : 'normal';
}

function complexityOf(node: NodeRow, granularity: SplitGranularity, nodes: NodeRow[]): number {
  if (granularity === 'function') return 1;
  const pages = granularity === 'menu' ? descendantPages(node, nodes) : [node];
  const capabilities = granularity === 'menu' ? descendantCapabilities(node, nodes) : [];
  const fns = descendantFunctions(node, nodes);
  const value = granularity === 'menu' ? (pages.length || capabilities.length || fns.length) : fns.length;
  return Math.min(5, Math.max(1, Math.ceil(value / 6)));
}

/** 组装模板变量（PRD §4.4.5）：只填当前粒度需要的键，未填的占位由模板保留。 */
function buildTemplateVars(
  node: NodeRow,
  granularity: SplitGranularity,
  nodes: NodeRow[],
  pathText: string,
  map: MapRow,
 targetProject: { name: string; product_key: string },
  testType: TestType,
): Record<string, unknown> {
  const pages = descendantPages(node, nodes);
  const capabilities = descendantCapabilities(node, nodes);
  // 菜单粒度在 prd-points 地图下没有 page 层：主流程步骤改由后代 function 提供，避免退化为通用占位步骤。
  const fns = granularity === 'menu'
    ? descendantFunctions(node, nodes)
    : nodes.filter((n) => n.level === 'function' && n.parent_id === node.id);
  const pageList = pages.length
    ? pages.map((p) => `  - ${p.title}（${p.route}）`).join('\n')
    : capabilities.length
      ? capabilities.map((c) => `  - ${c.title}（PRD 能力）`).join('\n')
      : '  - （无页面节点）';
  const menuPath = granularity === 'function' ? pathText.split(/\s*(?:→|\/)\s*/).filter(Boolean).slice(0, -1).join(' / ') || pathText : pathText;
  const context = granularity === 'function' ? pageContextOf(node) : '';
  const pathParts = pathText.split(/\s*(?:→|\/)\s*/).filter(Boolean);
  const pageName = node.level === 'page'
    ? node.title
    : node.level === 'function'
      ? (pathParts.at(-2)! || node.title)
      : (pathParts.at(-1)! || node.title);
  return {
    产品: targetProject.product_key || targetProject.name,
    项目: targetProject.name,
    地图版本: map.version,
    测试类型: TEST_TYPE_LABELS[testType] ?? testType,
    验收阈值: DEFAULT_ACCEPTANCE_THRESHOLD,
    证据要求: '截图 + 断言实际值 + 失败日志',
    菜单路径: menuPath,
    页面: pageName,
    功能点: node.title,
    页面清单: pageList,
    能力清单: capabilities.length ? capabilities.map((c) => `  - ${c.title}`).join('\n') : '  - （无能力节点）',
    baseUrl: '（由运行配置注入）',
    数据准备说明: '按页面实际准备；空态与正常态各一份数据',
    主流程步骤: fns.length ? fns.slice(0, 5).map((f, i) => `${i + 1}. ${f.title}`).join('\n') : '1. 打开页面并完成主操作',
    前置条件: `已进入「${pageName}」页面，测试账号具备操作权限。${context ? `执行前需满足：${context}。` : ''}`,
    页面上下文: context || '默认视图（无额外页签/弹层/数据态依赖）',
    控件证据: sourceEvidenceOf(node),
    '步骤 1': context ? `先准备前置状态（${context}），再触发「${node.title}」并完成主操作` : `触发「${node.title}」并完成主操作`,
    '预期 1': '功能成功、页面状态正确刷新',
    '步骤 2': `连续执行「${node.title}」两次`,
    '预期 2': '幂等或明确提示，不产生脏数据',
    反向操作: '缺少必填/无权限/非法输入时执行',
    边界值: '空值 / 最大长度 / 重复提交',
  };
}

/** 标题与优先级辅助 */

export interface CreateDraftInput {
  mapId: string;
  testType: TestType;
  granularity: SplitGranularity;
  coverageMode?: 'full' | 'incremental';
  incremental?: Omit<IncrementalInput, 'mapId' | 'testType'> & { force?: boolean; reason?: string };
  name?: string;
  targetProjectId?: string;
  createdBy?: string;
}

export interface DraftItemView {
  id: string;
  node_id: string;
  node_code: string;
  node_path: string;
  title: string;
  priority: string;
  complexity: number;
  target_project_id: string;
  dedupe_key: string;
  template_key?: string;
  template_vars?: Record<string, unknown>;
  selected: number;
  status: string;
  occupied_task_no: string;
}

/** 生成草稿（幂等入草稿：同 draft 内 dedupe_key 唯一）。 */
export function createDraft(input: CreateDraftInput): {
  draft: Record<string, unknown>;
  items: DraftItemView[];
  stats: { nodeCount: number; itemCount: number; selectedCount: number; occupied: number; weakSkipped?: number; affectedCount?: number; recentSkipped?: number };
  analysis?: Record<string, unknown> | null;
} {
  const db = getDb();
  const map = loadMapOrThrow(input.mapId);
  assertEntityTestType(map.test_type, input.testType, '地图');
  if (!['published', 'stale'].includes(map.status) || Number(map.is_active) !== 1) {
    throw new TestDraftError('TEST_409_MAP_NOT_PUBLISHED', 409, `仅 active 的已发布/过期版本可拆分，当前：${map.status}/active=${map.is_active}`);
  }
  const granularity = String(input.granularity ?? '') as SplitGranularity;
  if (!GRANULARITIES.has(granularity)) {
    throw new TestDraftError('TEST_422_GRANULARITY', 422, `非法粒度：${String(input.granularity)}（仅 menu|page|function）`);
  }
  const targetProjectId = String(input.targetProjectId ?? map.project_id ?? '');
  if (!targetProjectId) throw new TestDraftError('TEST_422_TARGET_PROJECT', 422, '无法解析目标项目');
  const targetProject = db.prepare('SELECT id, name, product_key FROM projects WHERE id = ?').get(targetProjectId) as
    | { id: string; name: string; product_key: string }
    | undefined;
  if (!targetProject) throw new TestDraftError('TEST_404_PROJECT', 404, `目标项目不存在：${targetProjectId}`);

  const nodes = db
    .prepare('SELECT * FROM test_map_nodes WHERE map_id = ? AND test_type = ? ORDER BY sort_order ASC')
    .all(input.mapId, input.testType) as NodeRow[];
  const activeNodes = nodes.filter((n) => n.status !== 'deprecated');
  const level = LEVEL_BY_GRANULARITY[granularity];
  let candidates = activeNodes.filter((n) => n.level === level);
  const coverageMode: 'full' | 'incremental' = input.coverageMode === 'incremental' ? 'incremental' : 'full';
  let analysis: Record<string, unknown> | null = null;
  let recentSkipped = 0;
  let weakSkipped = 0;
  if (coverageMode === 'incremental') {
    analysis = analyzeIncremental({ mapId: input.mapId, testType: input.testType, ...(input.incremental ?? {}) });
    if (analysis.available !== true) {
      throw new TestDraftError('TEST_409_INCREMENTAL_BASELINE_REQUIRED', 409, String(analysis.reason ?? '基线不可用，增量禁用'), analysis);
    }
    if (analysis.recommendation === 'full' && input.incremental?.force !== true) {
      throw new TestDraftError('TEST_422_INCREMENTAL_RECOMMEND_FULL', 422, String(analysis.reason ?? '影响面超过阈值，推荐全量'), analysis);
    }
    const affected = new Set((analysis.affectedNodeIds as string[] | undefined) ?? []);
    candidates = candidates.filter((n) => affected.has(n.id));
    if (candidates.length === 0) throw new TestDraftError('TEST_422_EMPTY_SCOPE', 422, '增量影响面未命中当前粒度的节点', analysis);
    // PRD §4.4.3：跳过指纹未变且 7 天内已通过的节点；新节点始终保留。
    candidates = candidates.filter((n) => {
      if (n.status === 'new') return true;
      const recent = db.prepare(
        `SELECT 1 FROM test_task_meta m JOIN test_runs r ON r.id=m.latest_run_id
         WHERE m.node_id=? AND m.test_type=? AND m.fingerprint=? AND r.status='passed'
           AND COALESCE(m.last_run_at, r.ended_at, r.created_at) >= datetime('now','-7 days') LIMIT 1`,
      ).get(n.id, input.testType, n.fingerprint);
      if (recent) { recentSkipped += 1; return false; }
      return true;
    });
    if (candidates.length === 0) throw new TestDraftError('TEST_422_EMPTY_SCOPE', 422, '受影响节点均已在 7 天内通过且指纹未变，无需增量拆分', analysis);
    analysis.forced = input.incremental?.force === true;
    analysis.forceReason = String(input.incremental?.reason ?? '');
    auditIncrementalAnalysis(analysis, String(input.createdBy ?? 'local'));
  }
  // 功能点任务只拆可执行控件：占位标题、表达式 placeholder、条件渲染节点不进待办，避免自动审计“找不到控件”。
  if (granularity === 'function') {
    const before = candidates.length;
    candidates = candidates.filter((n) => {
      const weak = Number(n.needs_review ?? 0) === 1 || isPlaceholderFunctionNode(n);
      if (weak) weakSkipped += 1;
      return !weak;
    });
    if (before > 0 && candidates.length === 0) {
      throw new TestDraftError(
        'TEST_422_NO_EXECUTABLE_FUNCTIONS',
        422,
        `该地图的 ${before} 个功能点均为占位/依赖前置状态，已全部跳过；请先重新分析 UI 地图并复核被标记节点`,
      );
    }
  }
  if (candidates.length === 0 && analysis === null) throw new TestDraftError('TEST_422_EMPTY_SCOPE', 422, `地图没有可拆分的 ${level} 节点`);

  const ts = now();
  const draftId = randomUUID();
  const draftName = String(input.name ?? `${map.version} · ${GRANULARITY_LABEL[granularity]} · ${coverageMode === 'incremental' ? '增量' : '全量'}`).slice(0, 120);
  const items: DraftItemView[] = [];
  let occupiedCount = 0;
  const selectedSet = new Set<string>();

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO test_drafts (id,test_type,map_id,name,coverage_mode,granularity,base_version,status,rules_json,item_count,selected_count,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?, 'draft', ?, 0, 0, ?, ?)`,
    ).run(
      draftId,
      input.testType,
      input.mapId,
      draftName,
      input.coverageMode === 'incremental' ? 'incremental' : 'full',
      granularity,
      map.version,
      JSON.stringify({
        granularity, targetProjectId, scope: map.map_scope, source: 'manual',
        coverageMode,
        weakSkipped,
        ...(analysis ? {
          baseMapId: analysis.baseMapId, baseCommit: analysis.baseCommit, changedFiles: analysis.changedFiles,
          affected: (analysis.affectedNodeIds as string[] | undefined)?.length ?? 0, ratio: analysis.ratio,
          navChangedRatio: analysis.navChangedRatio, recommendation: analysis.recommendation,
          reason: analysis.reason, forced: analysis.forced === true, forceReason: analysis.forceReason,
          recentSkipped,
        } : {}),
      }),
      ts,
      ts,
    );

    for (const node of candidates) {
      const dedupeKey = dedupeKeyOf({
        testType: input.testType,
        nodeCode: node.code,
        granularity,
        targetProjectId,
        fingerprint: node.fingerprint,
      });
      if (selectedSet.has(dedupeKey)) continue;
      selectedSet.add(dedupeKey);
      const pathText = nodePath(activeNodes, node);
      const occupation = db
        .prepare("SELECT task_id FROM test_task_dedupe WHERE dedupe_key = ? AND test_type = ?")
        .get(dedupeKey, input.testType) as { task_id: string } | undefined;
      const occupiedTaskNo = occupation
        ? String((db.prepare('SELECT task_no FROM tasks WHERE id = ?').get(occupation.task_id) as { task_no: string | null } | undefined)?.task_no ?? occupation.task_id.slice(0, 8))
        : '';
      const baseTitle = titleOf(node, granularity, map);
      const title = occupiedTaskNo ? `${baseTitle}（已存在 ${occupiedTaskNo}）`.slice(0, 80) : baseTitle;
      const templateKey = templateKeyFor(granularity, input.testType);
      const templateVars = buildTemplateVars(node, granularity, activeNodes, pathText, map, targetProject, input.testType);
      const description = renderTaskTemplate(templateKey, templateVars);
      const templateVarsJson = JSON.stringify(templateVars);
      const priority = priorityOf(node, granularity, activeNodes);
      const complexity = complexityOf(node, granularity, activeNodes);
      const selected = occupiedTaskNo ? 0 : 1;
      if (occupiedTaskNo) occupiedCount += 1;
      const itemId = randomUUID();
      db.prepare(
        `INSERT INTO test_draft_items
         (id,test_type,draft_id,node_id,node_path,title,description_md,priority,complexity,target_project_id,dedupe_key,selected,status,template_key,template_vars_json,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'pending',?,?, ?,?)`,
      ).run(
        itemId,
        input.testType,
        draftId,
        node.id,
        pathText,
        title,
        description,
        priority,
        complexity,
        targetProjectId,
        dedupeKey,
        selected,
        templateKey,
        templateVarsJson,
        ts,
        ts,
      );
      items.push({
        id: itemId,
        node_id: node.id,
        node_code: node.code,
        node_path: pathText,
        title,
        priority,
        complexity,
        target_project_id: targetProjectId,
        dedupe_key: dedupeKey,
        template_key: templateKey,
        template_vars: templateVars,
        selected,
        status: 'pending',
        occupied_task_no: occupiedTaskNo,
      });
    }

    db.prepare('UPDATE test_drafts SET item_count=?, selected_count=?, updated_at=? WHERE id=?').run(
      items.length,
      items.filter((i) => i.selected === 1).length,
      now(),
      draftId,
    );
  });
  tx();
  const draft = db.prepare('SELECT * FROM test_drafts WHERE id = ?').get(draftId) as Record<string, unknown>;
  return {
    draft,
    items,
    stats: {
      nodeCount: candidates.length, itemCount: items.length, selectedCount: items.filter((i) => i.selected === 1).length, occupied: occupiedCount,
      weakSkipped,
      ...(coverageMode === 'incremental' ? { affectedCount: (analysis?.affectedNodeIds as string[] | undefined)?.length ?? 0, recentSkipped } : {}),
    },
    analysis,
  };
}

export function listDrafts(filter: { testType: TestType; mapId?: string; projectId?: string; productKey?: string; status?: string; limit?: number; includeHidden?: boolean }): unknown[] {
  const db = getDb();
  const where: string[] = ['d.test_type = ?'];
  const args: unknown[] = [filter.testType];
  // T06481：默认隐藏历史沉淀/归档项目的数据（测试菜单可见性由项目状态派生）。
  // T06854：产品地图的 project_id 为 NULL，但来源项目是否活跃由 rollup 保证，不能按 NULL 过滤掉。
  if (!filter.includeHidden) {
    where.push("(m.map_scope = 'product' OR EXISTS (SELECT 1 FROM projects pv WHERE pv.id = m.project_id AND COALESCE(pv.history_at,'') = '' AND pv.archived = 0))");
  }
  if (filter.mapId) {
    where.push('d.map_id = ?');
    args.push(filter.mapId);
  }
  if (filter.projectId) {
    where.push('m.project_id = ?');
    args.push(filter.projectId);
  }
  // T06854：产品维度草稿列表（产品地图产生的草稿按 map.product_key 归属）
  if (filter.productKey) {
    where.push("m.map_scope = 'product' AND m.product_key = ?");
    args.push(filter.productKey);
  }
  if (filter.status) {
    where.push('d.status = ?');
    args.push(filter.status);
  }
  args.push(Math.min(Math.max(Number(filter.limit ?? 50), 1), 200));
  return db
    .prepare(
      `SELECT d.*, m.version, m.project_id, m.product_key FROM test_drafts d
       LEFT JOIN test_maps m ON m.id = d.map_id
       WHERE ${where.join(' AND ')} ORDER BY d.created_at DESC LIMIT ?`,
    )
    .all(...args);
}

export function getDraft(draftId: string, testType: TestType): { draft: Record<string, unknown>; items: unknown[] } {
  const db = getDb();
  const draft = db.prepare('SELECT * FROM test_drafts WHERE id = ?').get(draftId) as Record<string, unknown> | undefined;
  if (!draft) throw new TestDraftError('TEST_404_DRAFT', 404, `草稿不存在：${draftId}`);
  assertEntityTestType(draft.test_type, testType, '草稿');
  const items = db
    .prepare(
      `SELECT i.*, n.code AS node_code, n.level AS node_level FROM test_draft_items i
       LEFT JOIN test_map_nodes n ON n.id = i.node_id
       WHERE i.draft_id = ? AND i.test_type = ? ORDER BY n.sort_order ASC`,
    )
    .all(draftId, testType);
  return { draft, items };
}

/* ------------------------------------------------------------------ *
 * T06477（M1.7）：草稿审查与确认生成任务（PRD §4.4.7、FR-SPLIT-05/06/08、AC-09/10/11）
 * ------------------------------------------------------------------ */

export interface DraftItemPatch {
  itemId: string;
  selected?: boolean;
  title?: string;
  description?: string;
  priority?: string;
  rejectReason?: string;
  rejectCode?: '误报' | '已覆盖' | '优先级低' | '其他';
  rejected?: boolean;
}

export interface UpdateDraftInput {
  status?: 'reviewing' | 'draft' | 'discarded';
  items?: DraftItemPatch[];
}

/** T06507（FR-SPLIT-10）：拆分预检问题；blocking 阻断确认，warning 展示/按需二次确认。 */
export interface DraftPreflightIssue {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  itemId?: string;
  title?: string;
  targetProjectId?: string;
  taskNo?: string;
  requiresConfirm?: boolean;
}

export interface DraftPreflightResult {
  ok: boolean;
  requiresConfirmation: boolean;
  draftStatus: string;
  mapVersion: string;
  mapStatus: string;
  selectedCount: number;
  blocking: DraftPreflightIssue[];
  warnings: DraftPreflightIssue[];
  items: Array<{ itemId: string; title: string; targetProjectId: string; dedupeKey: string; occupiedTaskNo: string }>;
}

interface ProjectRow {
  id: string;
  name: string;
  product_key: string | null;
  archived: number | null;
  history_at: string | null;
}

function loadDraftOrThrow(draftId: string, testType: TestType): Record<string, unknown> {
  const db = getDb();
  const draft = db.prepare('SELECT * FROM test_drafts WHERE id = ?').get(draftId) as Record<string, unknown> | undefined;
  if (!draft) throw new TestDraftError('TEST_404_DRAFT', 404, `草稿不存在：${draftId}`);
  assertEntityTestType(draft.test_type, testType, '草稿');
  return draft;
}

function loadProjectRow(projectId: string): ProjectRow | undefined {
  return getDb()
    .prepare('SELECT id,name,product_key,archived,history_at FROM projects WHERE id = ?')
    .get(projectId) as ProjectRow | undefined;
}

function dedupeKeyForItem(item: Record<string, unknown>, draft: Record<string, unknown>, targetProjectId: string, testType: TestType): string {
  const code = String(
    String((getDb().prepare('SELECT code FROM test_map_nodes WHERE id=?').get(String(item.node_id)) as { code?: string } | undefined)?.code ?? item.node_id ?? ''),
  );
  const fingerprint = String(
    (getDb().prepare('SELECT fingerprint FROM test_map_nodes WHERE id=?').get(String(item.node_id)) as { fingerprint?: string } | undefined)?.fingerprint ?? '',
  );
  return dedupeKeyOf({
    testType,
    nodeCode: code,
    granularity: String(draft.granularity) as SplitGranularity | 'scenario',
    targetProjectId,
    scenarioId: String(item.scenario_id ?? draft.scenario_id ?? '') || undefined,
    fingerprint,
  });
}

/**
 * T06507（FR-SPLIT-10）：确认前预检——目标项目存在/未归档、产品归属、地图版本、同名/占用、节点归属。
 * 返回 blocking（必须修复）与 warning（可确认但需二次确认）；dedupe 占用按既有口径在确认事务内跳过。
 */
export function preflightDraft(draftId: string, testType: TestType): DraftPreflightResult {
  const db = getDb();
  const draft = loadDraftOrThrow(draftId, testType);
  const map = db.prepare('SELECT id,version,status,is_active,product_key,map_scope,project_id FROM test_maps WHERE id=?').get(String(draft.map_id)) as
    | { id: string; version: string; status: string; is_active: number; product_key: string; map_scope: string; project_id: string | null }
    | undefined;
  const blocking: DraftPreflightIssue[] = [];
  const warnings: DraftPreflightIssue[] = [];
  if (!map) {
    blocking.push({ code: 'TEST_404_MAP', severity: 'blocking', message: `草稿关联地图不存在：${String(draft.map_id)}` });
  } else {
    if (map.status === 'archived') blocking.push({ code: 'TEST_409_MAP_ARCHIVED', severity: 'blocking', message: `地图版本 ${map.version} 已归档，不能确认` });
    if (Number(map.is_active) !== 1) blocking.push({ code: 'TEST_409_MAP_INACTIVE', severity: 'blocking', message: `地图版本 ${map.version} 非 active，不能确认` });
    if (map.status === 'stale') warnings.push({ code: 'TEST_409_MAP_STALE', severity: 'warning', message: `地图版本 ${map.version} 已过期（stale），建议重新分析发布后再拆分` });
  }
  const draftStatus = String(draft.status);
  if (!['draft', 'reviewing'].includes(draftStatus)) {
    blocking.push({ code: 'TEST_422_STATE', severity: 'blocking', message: `草稿状态为 ${draftStatus}，仅 draft/reviewing 可确认` });
  } else if (draftStatus === 'draft') {
    warnings.push({ code: 'TEST_422_NOT_REVIEWING', severity: 'warning', message: '草稿仍为 draft，确认前建议进入 reviewing（勾选/编辑会自动进入审查）' });
  }
  const selected = db
    .prepare("SELECT * FROM test_draft_items WHERE draft_id=? AND test_type=? AND selected=1 AND status='pending' ORDER BY created_at ASC")
    .all(draftId, testType) as Array<Record<string, unknown>>;
  const rules = (() => {
    try { return JSON.parse(String(draft.rules_json || '{}')) as Record<string, unknown>; } catch { return {}; }
  })();
  const scope = String(rules.scope ?? map?.map_scope ?? 'project');
  const items: DraftPreflightResult['items'] = [];
  for (const item of selected) {
    const targetProjectId = String(item.target_project_id ?? '');
    const target = targetProjectId ? loadProjectRow(targetProjectId) : undefined;
    const dedupeKey = String(item.dedupe_key || dedupeKeyForItem(item, draft, targetProjectId, testType));
    const occupation = db.prepare('SELECT task_id FROM test_task_dedupe WHERE dedupe_key=?').get(dedupeKey) as { task_id: string } | undefined;
    const occupiedTaskNo = occupation
      ? String((db.prepare('SELECT task_no FROM tasks WHERE id=?').get(occupation.task_id) as { task_no?: string } | undefined)?.task_no ?? occupation.task_id.slice(0, 8))
      : '';
    items.push({ itemId: String(item.id), title: String(item.title), targetProjectId, dedupeKey, occupiedTaskNo });
    if (!targetProjectId || !target) {
      blocking.push({ code: 'TEST_422_TARGET_PROJECT', severity: 'blocking', message: `目标项目不存在：${targetProjectId || '（空）'}`, itemId: String(item.id), title: String(item.title) });
      continue;
    }
    if (Number(target.archived ?? 0) === 1 || target.history_at) {
      blocking.push({ code: 'TEST_409_TARGET_PROJECT_ARCHIVED', severity: 'blocking', message: `目标项目已归档/沉淀：${target.name}`, itemId: String(item.id), title: String(item.title), targetProjectId });
    }
    if (scope === 'product' && map?.product_key && target.product_key && target.product_key !== map.product_key) {
      blocking.push({ code: 'TEST_422_TARGET_PROJECT_PRODUCT', severity: 'blocking', message: `目标项目产品归属不一致（地图 ${map.product_key} / 项目 ${target.product_key}）`, itemId: String(item.id), targetProjectId });
    }
    const node = db.prepare('SELECT id,project_id,title FROM test_map_nodes WHERE id=?').get(String(item.node_id)) as
      | { id: string; project_id: string | null; title: string }
      | undefined;
    if (node?.project_id && node.project_id !== targetProjectId) {
      warnings.push({ code: 'TEST_422_NODE_NOT_IN_PROJECT', severity: 'warning', message: `节点「${node.title}」不属于目标项目，需确认后再生成`, itemId: String(item.id), targetProjectId, requiresConfirm: true });
    }
    if (occupiedTaskNo) {
      warnings.push({ code: 'TEST_409_DEDUPE_OCCUPIED', severity: 'warning', message: `条目已存在开放任务 ${occupiedTaskNo}，确认时将跳过`, itemId: String(item.id), taskNo: occupiedTaskNo });
    } else {
      const sameTitle = db
        .prepare("SELECT task_no FROM tasks WHERE project_id=? AND title=? AND status IN ('todo','doing') AND archived=0 LIMIT 1")
        .get(targetProjectId, String(item.title)) as { task_no?: string } | undefined;
      if (sameTitle?.task_no) {
        warnings.push({ code: 'TEST_409_TITLE_EXISTS', severity: 'warning', message: `目标项目存在同名任务 ${sameTitle.task_no}，请确认是否仍需生成`, itemId: String(item.id), taskNo: sameTitle.task_no, requiresConfirm: true });
      }
    }
  }
  return {
    ok: blocking.length === 0,
    requiresConfirmation: warnings.some((w) => w.requiresConfirm === true),
    draftStatus,
    mapVersion: String(map?.version ?? ''),
    mapStatus: String(map?.status ?? ''),
    selectedCount: selected.length,
    blocking,
    warnings,
    items,
  };
}

/** T06507（FR-SPLIT-07）：草稿条目批量操作——改优先级/目标项目/删除/勾选；目标项目变更重算 dedupe_key。 */
export interface BatchDraftItemsInput {
  action: 'priority' | 'target_project' | 'delete' | 'select' | 'unselect';
  itemIds?: string[];
  priority?: string;
  targetProjectId?: string;
}

export function batchUpdateDraftItems(draftId: string, testType: TestType, input: BatchDraftItemsInput, actor = 'local'): {
  action: string;
  updated: number;
  deleted: number;
  draft: Record<string, unknown>;
  items: unknown[];
} {
  const db = getDb();
  const draft = loadDraftOrThrow(draftId, testType);
  if (!['draft', 'reviewing'].includes(String(draft.status))) {
    throw new TestDraftError('TEST_409_DRAFT_IMMUTABLE', 409, `草稿已定稿（${String(draft.status)}），不可批量编辑`);
  }
  const rows = db.prepare('SELECT * FROM test_draft_items WHERE draft_id=? AND test_type=? ORDER BY created_at ASC').all(draftId, testType) as Array<Record<string, unknown>>;
  const wanted = new Set((input.itemIds ?? []).map(String));
  const picked = rows.filter((r) => (wanted.size === 0 ? true : wanted.has(String(r.id))));
  if (picked.length === 0) throw new TestDraftError('TEST_422_NO_SELECTION', 422, '请选择至少 1 条草稿条目');
  const pending = picked.filter((r) => String(r.status) === 'pending');
  const ts = now();
  let updated = 0;
  let deleted = 0;
  const tx = db.transaction(() => {
    if (input.action === 'priority') {
      const priority = String(input.priority ?? '');
      if (!ITEM_PRIORITIES.has(priority)) throw new TestDraftError('TEST_422_PRIORITY', 422, `非法优先级：${priority}`);
      for (const item of pending) {
        db.prepare('UPDATE test_draft_items SET priority=?, updated_at=? WHERE id=?').run(priority, ts, String(item.id));
        updated += 1;
      }
    } else if (input.action === 'target_project') {
      const targetProjectId = String(input.targetProjectId ?? '');
      const target = targetProjectId ? loadProjectRow(targetProjectId) : undefined;
      if (!target) throw new TestDraftError('TEST_422_TARGET_PROJECT', 422, `目标项目不存在：${targetProjectId || '（空）'}`);
      if (Number(target.archived ?? 0) === 1 || target.history_at) {
        throw new TestDraftError('TEST_409_TARGET_PROJECT_ARCHIVED', 409, `目标项目已归档/沉淀：${target.name}`);
      }
      const map = db.prepare('SELECT product_key,map_scope FROM test_maps WHERE id=?').get(String(draft.map_id)) as { product_key?: string; map_scope?: string } | undefined;
      const rules = (() => { try { return JSON.parse(String(draft.rules_json || '{}')) as Record<string, unknown>; } catch { return {}; } })();
      const scope = String(rules.scope ?? map?.map_scope ?? 'project');
      if (scope === 'product' && map?.product_key && target.product_key && target.product_key !== map.product_key) {
        throw new TestDraftError('TEST_422_TARGET_PROJECT_PRODUCT', 422, `目标项目产品归属不一致（地图 ${map.product_key} / 项目 ${target.product_key}）`);
      }
      for (const item of pending) {
        const dedupeKey = dedupeKeyForItem(item, draft, targetProjectId, testType);
        try {
          db.prepare('UPDATE test_draft_items SET target_project_id=?, dedupe_key=?, updated_at=? WHERE id=?').run(targetProjectId, dedupeKey, ts, String(item.id));
        } catch (e) {
          throw new TestDraftError('TEST_422_DUPLICATE_TARGET', 422, `目标项目变更后条目与草稿内其它条目重复：${String(item.title)}`, { error: String(e) });
        }
        updated += 1;
      }
    } else if (input.action === 'delete') {
      for (const item of picked) {
        if (String(item.status) === 'task_created') {
          throw new TestDraftError('TEST_409_ITEM_HAS_TASK', 409, `条目已生成任务，不能删除：${String(item.title)}`);
        }
        db.prepare('DELETE FROM test_draft_items WHERE id=?').run(String(item.id));
        deleted += 1;
      }
    } else if (input.action === 'select' || input.action === 'unselect') {
      for (const item of pending) {
        db.prepare('UPDATE test_draft_items SET selected=?, updated_at=? WHERE id=?').run(input.action === 'select' ? 1 : 0, ts, String(item.id));
        updated += 1;
      }
    } else {
      throw new TestDraftError('TEST_422_BATCH_ACTION', 422, `非法批量动作：${String(input.action)}`);
    }
    const itemCount = Number((db.prepare('SELECT COUNT(*) AS c FROM test_draft_items WHERE draft_id=?').get(draftId) as { c: number }).c);
    const selectedCount = Number(
      (db.prepare("SELECT COUNT(*) AS c FROM test_draft_items WHERE draft_id=? AND selected=1 AND status='pending'").get(draftId) as { c: number }).c,
    );
    db.prepare('UPDATE test_drafts SET status=?, item_count=?, selected_count=?, updated_at=? WHERE id=?').run(
      draft.status === 'draft' ? 'draft' : 'reviewing', itemCount, selectedCount, ts, draftId,
    );
    writeTestAudit(testType, `draft.items_batch`, 'draft', draftId, { action: input.action, updated, deleted, priority: input.priority ?? '', targetProjectId: input.targetProjectId ?? '' }, actor);
  });
  tx();
  const detail = getDraft(draftId, testType) as { draft: Record<string, unknown>; items: unknown[] };
  return { action: input.action, updated, deleted, draft: detail.draft, items: detail.items };
}

const ITEM_PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);

/** 草稿审查：勾选/编辑/驳回（驳回必填原因）；仅 draft/reviewing 可改。 */
export function updateDraft(draftId: string, testType: TestType, input: UpdateDraftInput): { draft: Record<string, unknown>; items: unknown[] } {
  const db = getDb();
  const draft = db.prepare('SELECT * FROM test_drafts WHERE id = ?').get(draftId) as Record<string, unknown> | undefined;
  if (!draft) throw new TestDraftError('TEST_404_DRAFT', 404, `草稿不存在：${draftId}`);
  assertEntityTestType(draft.test_type, testType, '草稿');
  if (!['draft', 'reviewing'].includes(String(draft.status))) {
    throw new TestDraftError('TEST_409_DRAFT_IMMUTABLE', 409, `草稿已定稿（${String(draft.status)}），不可再编辑`);
  }
  if (input.status && !['reviewing', 'draft', 'discarded'].includes(input.status)) {
    throw new TestDraftError('TEST_422_DRAFT_STATUS', 422, `非法草稿状态：${input.status}`);
  }
  const ts = now();
  const tx = db.transaction(() => {
    for (const patch of input.items ?? []) {
      const item = db
        .prepare('SELECT * FROM test_draft_items WHERE id = ? AND draft_id = ?')
        .get(patch.itemId, draftId) as Record<string, unknown> | undefined;
      if (!item) throw new TestDraftError('TEST_404_DRAFT_ITEM', 404, `草稿条目不存在：${patch.itemId}`);
      if (String(item.status) !== 'pending') continue;
      const set: string[] = [];
      const args: unknown[] = [];
      if (patch.rejected) {
        const reason = String(patch.rejectReason ?? '').trim();
        if (!reason) throw new TestDraftError('TEST_422_REJECT_REASON', 422, '驳回必须填写原因');
        const reasonCode = String(
          patch.rejectCode ?? (reason.includes('误报') ? '误报' : reason.includes('已覆盖') ? '已覆盖' : reason.includes('优先级') ? '优先级低' : '其他'),
        );
        if (!['误报', '已覆盖', '优先级低', '其他'].includes(reasonCode)) {
          throw new TestDraftError('TEST_422_REJECT_CODE', 422, `非法驳回原因分类：${reasonCode}`);
        }
        set.push("status='rejected'", 'reject_reason=?', 'selected=0');
        args.push(reason.slice(0, 200));
        if (patch.title !== undefined) {
          set.push('title=?');
          args.push(String(patch.title).trim().slice(0, 120));
        }
        const nodeCode = String(String((db.prepare('SELECT code FROM test_map_nodes WHERE id=?').get(String(item.node_id)) as { code?: string } | undefined)?.code ?? item.node_id ?? ''));
        const draftRules = (() => { try { return JSON.parse(String(draft.rules_json || '{}')) as Record<string, unknown>; } catch { return {}; } })();
        writeTestAudit(String(draft.test_type), 'draft.item_reject', 'draft_item', String(patch.itemId), {
          draftId, nodeCode, nodePath: String(item.node_path ?? ''),
          reasonCode, reason: reason.slice(0, 200), projectId: String(draftRules.targetProjectId ?? ''),
          coverageMode: String(draft.coverage_mode ?? 'full'),
        }, 'local');
      } else {
        if (patch.title !== undefined) {
          const title = String(patch.title).trim();
          if (!title) throw new TestDraftError('TEST_422_TITLE_REQUIRED', 422, '条目标题不能为空');
          set.push('title=?');
          args.push(title.slice(0, 120));
        }
        if (patch.description !== undefined) {
          set.push('description_md=?');
          args.push(String(patch.description).slice(0, 6000));
        }
        if (patch.priority !== undefined) {
          if (!ITEM_PRIORITIES.has(String(patch.priority))) {
            throw new TestDraftError('TEST_422_PRIORITY', 422, `非法优先级：${String(patch.priority)}`);
          }
          set.push('priority=?');
          args.push(String(patch.priority));
        }
        if (patch.selected !== undefined) {
          set.push('selected=?');
          args.push(patch.selected ? 1 : 0);
        }
      }
      if (set.length === 0) continue;
      set.push('updated_at=?');
      args.push(ts, patch.itemId, draftId);
      db.prepare(`UPDATE test_draft_items SET ${set.join(', ')} WHERE id=? AND draft_id=?`).run(...args);
    }
    const itemCount = Number((db.prepare('SELECT COUNT(*) AS c FROM test_draft_items WHERE draft_id=?').get(draftId) as { c: number }).c);
    const selectedCount = Number(
      (db.prepare("SELECT COUNT(*) AS c FROM test_draft_items WHERE draft_id=? AND selected=1 AND status='pending'").get(draftId) as { c: number }).c,
    );
    const status = input.status === 'discarded' ? 'discarded' : input.status ?? 'reviewing';
    db.prepare('UPDATE test_drafts SET status=?, item_count=?, selected_count=?, updated_at=? WHERE id=?').run(
      status,
      itemCount,
      selectedCount,
      ts,
      draftId,
    );
  });
  tx();
  return getDraft(draftId, testType) as { draft: Record<string, unknown>; items: unknown[] };
}

export interface ConfirmDraftResult {
  draftId: string;
  alreadyConfirmed: boolean;
  created: Array<{ itemId: string; taskId: string; taskNo: string }>;
  skipped: Array<{ itemId: string; reason: string }>;
  createdCount: number;
  skippedCount: number;
}

/** 确认草稿：事务锁内建任务 + 标签 + test_task_meta + test_task_dedupe；幂等重放返回首次结果。 */
export function confirmDraft(draftId: string, testType: TestType, actor = 'local', opts: { acknowledgeWarnings?: boolean } = {}): ConfirmDraftResult {
  const db = getDb();
  const draft = db.prepare('SELECT * FROM test_drafts WHERE id = ?').get(draftId) as Record<string, unknown> | undefined;
  if (!draft) throw new TestDraftError('TEST_404_DRAFT', 404, `草稿不存在：${draftId}`);
  assertEntityTestType(draft.test_type, testType, '草稿');

  if (draft.status === 'confirmed') {
    let stored: ConfirmDraftResult | null = null;
    try {
      stored = JSON.parse(String(draft.result_json || 'null')) as ConfirmDraftResult;
    } catch {
      stored = null;
    }
    return {
      draftId,
      alreadyConfirmed: true,
      created: stored?.created ?? [],
      skipped: stored?.skipped ?? [],
      createdCount: stored?.createdCount ?? 0,
      skippedCount: stored?.skippedCount ?? 0,
    };
  }
  if (draft.status === 'discarded') {
    throw new TestDraftError('TEST_409_DRAFT_DISCARDED', 409, '草稿已放弃，不能确认');
  }
  const items = db
    .prepare("SELECT * FROM test_draft_items WHERE draft_id=? AND test_type=? AND selected=1 AND status='pending'")
    .all(draftId, testType) as Array<Record<string, unknown>>;
  if (items.length === 0) throw new TestDraftError('TEST_422_NO_SELECTION', 422, '至少勾选 1 条草稿条目');

  // T06507（FR-SPLIT-10）：确认前统一预检，blocking 整批失败；需确认警告必须显式 ack。
  const preflight = preflightDraft(draftId, testType);
  if (!preflight.ok) {
    throw new TestDraftError(
      'TEST_422_PREFLIGHT',
      422,
      `拆分预检失败：${preflight.blocking.map((b) => b.message).join('；')}`,
      { preflight },
    );
  }
  if (preflight.requiresConfirmation && opts.acknowledgeWarnings !== true) {
    throw new TestDraftError(
      'TEST_422_PREFLIGHT_CONFIRM',
      422,
      `预检存在需确认警告：${preflight.warnings.filter((w) => w.requiresConfirm).map((w) => w.message).join('；')}`,
      { preflight },
    );
  }

  const map = db.prepare('SELECT * FROM test_maps WHERE id = ?').get(String(draft.map_id)) as
    | { id: string; version: string; product_key: string }
    | undefined;
  const created: ConfirmDraftResult['created'] = [];
  const skipped: ConfirmDraftResult['skipped'] = [];
  const ts = now();

  const tx = db.transaction(() => {
    for (const item of items) {
      const dedupeKey = String(item.dedupe_key);
      const occupation = db
        .prepare('SELECT task_id FROM test_task_dedupe WHERE dedupe_key = ?')
        .get(dedupeKey) as { task_id: string } | undefined;
      if (occupation) {
        const taskNo = String(
          (db.prepare('SELECT task_no FROM tasks WHERE id = ?').get(occupation.task_id) as { task_no: string | null } | undefined)?.task_no ??
            occupation.task_id.slice(0, 8),
        );
        db.prepare(`UPDATE test_draft_items SET status='skipped', reject_reason=?, updated_at=? WHERE id=?`).run(
          `已存在（${taskNo}）`,
          ts,
          String(item.id),
        );
        skipped.push({ itemId: String(item.id), reason: `已存在（${taskNo}）` });
        continue;
      }
      const taskId = randomUUID();
      const taskNo = nextTaskNo();
      const title = String(item.title).replace(/（已存在 [^）]+）$/, '').slice(0, 120);
      db.prepare(
        `INSERT INTO tasks (id, task_no, project_id, title, description, priority, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?, 'todo', ?, ?)`,
      ).run(taskId, taskNo, String(item.target_project_id), title, String(item.description_md ?? ''), String(item.priority ?? 'normal'), ts, ts);

      // 并发防重：主键冲突则回滚本任务并标 skipped
      const dedupeInsert = db
        .prepare(
          `INSERT OR IGNORE INTO test_task_dedupe
           (dedupe_key,task_id,test_type,node_id,scenario_id,fingerprint,granularity,target_project_id,product_key,map_scope,draft_item_id,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          dedupeKey,
          taskId,
          testType,
          String(item.node_id),
          null,
          String((db.prepare('SELECT fingerprint FROM test_map_nodes WHERE id=?').get(String(item.node_id)) as { fingerprint: string } | undefined)?.fingerprint ?? ''),
          String(draft.granularity),
          String(item.target_project_id),
          String(map?.product_key ?? ''),
          'project',
          String(item.id),
          ts,
        );
      if (Number(dedupeInsert.changes ?? 0) === 0) {
        db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
        const winner = db.prepare('SELECT task_id FROM test_task_dedupe WHERE dedupe_key = ?').get(dedupeKey) as { task_id: string } | undefined;
        const reason = `并发草稿已创建 ${winner ? String((db.prepare('SELECT task_no FROM tasks WHERE id=?').get(winner.task_id) as { task_no: string | null } | undefined)?.task_no ?? '') : ''}`;
        db.prepare(`UPDATE test_draft_items SET status='skipped', reject_reason=?, updated_at=? WHERE id=?`).run(reason, ts, String(item.id));
        skipped.push({ itemId: String(item.id), reason });
        continue;
      }

      db.prepare('INSERT OR IGNORE INTO task_tags (task_id, tag, created_at) VALUES (?,?,?)').run(taskId, '测试', ts);
      db.prepare('INSERT OR IGNORE INTO task_tags (task_id, tag, created_at) VALUES (?,?,?)').run(
        taskId,
        testType === 'performance' ? '性能测试' : 'UI', // T07152：UI 地图任务固定「测试」+「UI」两枚标签

        ts,
      );
      db.prepare(
        `INSERT INTO test_task_meta
         (task_id,test_type,draft_item_id,node_id,map_id,product_key,granularity,test_kind,fingerprint,dedupe_key,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        taskId,
        testType,
        String(item.id),
        String(item.node_id),
        String(draft.map_id),
        String(map?.product_key ?? ''),
        String(draft.granularity),
        testType === 'performance' ? 'performance' : 'ui_e2e',
        String((db.prepare('SELECT fingerprint FROM test_map_nodes WHERE id=?').get(String(item.node_id)) as { fingerprint: string } | undefined)?.fingerprint ?? ''),
        dedupeKey,
        ts,
        ts,
      );
      db.prepare(`UPDATE test_draft_items SET status='task_created', task_id=?, updated_at=? WHERE id=?`).run(taskId, ts, String(item.id));
      created.push({ itemId: String(item.id), taskId, taskNo: String(taskNo) });
    }

    const result: ConfirmDraftResult = {
      draftId,
      alreadyConfirmed: false,
      created,
      skipped,
      createdCount: created.length,
      skippedCount: skipped.length,
    };
    const itemCount = Number((db.prepare('SELECT COUNT(*) AS c FROM test_draft_items WHERE draft_id=?').get(draftId) as { c: number }).c);
    db.prepare(
      `UPDATE test_drafts SET status='confirmed', item_count=?, selected_count=?, confirmed_at=?, confirmed_by=?, result_json=?, updated_at=? WHERE id=?`,
    ).run(itemCount, created.length, ts, actor, JSON.stringify(result), ts, draftId);
    db.prepare(
      `INSERT INTO test_audit_logs (id,test_type,at,actor_type,actor_id,action,target_type,target_id,detail_json,result,created_at)
       VALUES (?,?,?, 'user',?, 'draft.confirm','draft',?,?,'ok',?)`,
    ).run(randomUUID(), testType, ts, actor, draftId, JSON.stringify({ created: created.length, skipped: skipped.length, version: map?.version ?? '' }), ts);
    return result;
  });
  const result = tx.immediate();
  notifyChange('tasks');
  emitTestChange('drafts', testType, { kind: 'draft', id: draftId }, { dimension: 'project' });
  return result;
}
