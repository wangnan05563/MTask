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
import { normalizeNodeKey, type TestType } from '../domain/testEnums';
import { assertEntityTestType } from './TestProtocolService';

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
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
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

/** 菜单节点的全部后代页面（页面挂在二级页签下，不能只看直接子节点）。 */
function descendantPages(node: NodeRow, nodes: NodeRow[]): NodeRow[] {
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
    if (cur.level === 'page') out.push(cur);
    queue.push(...(children.get(cur.id) ?? []));
  }
  return out;
}

function descendantFunctions(node: NodeRow, nodes: NodeRow[]): NodeRow[] {
  const pages = node.level === 'page' ? [node] : descendantPages(node, nodes);
  return nodes.filter((n) => n.level === 'function' && n.parent_id && pages.some((p) => p.id === n.parent_id));
}

function shortVersion(version: string): string {
  const m = /(v\d{8}-\d+|v\d{4,})/.exec(version);
  return m?.[1] ?? version.slice(0, 18);
}

function titleOf(node: NodeRow, granularity: SplitGranularity, map: MapRow, targetName: string): string {
  const raw = `【测试】【UI】${node.title}·${GRANULARITY_LABEL[granularity]}｜${targetName}｜${shortVersion(map.version)}`;
  if (raw.length <= 60) return raw;
  const tail = `·${GRANULARITY_LABEL[granularity]}｜${targetName}｜${shortVersion(map.version)}`;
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
  const fns = descendantFunctions(node, nodes);
  const value = granularity === 'menu' ? pages.length : fns.length;
  return Math.min(5, Math.max(1, Math.ceil(value / 6)));
}

/** 菜单级模板（PRD §4.4.5 基准句式）。 */
function menuTemplate(node: NodeRow, nodes: NodeRow[], pathText: string, threshold = 95): string {
  const pages = descendantPages(node, nodes);
  const pageList = pages.map((p) => `  - ${p.title}（${p.route}）`).join('\n') || '  - （无页面节点）';
  return [
    '## 测试目标',
    `对「${pathText}」菜单页面，进行全面 UI 测试。`,
    '',
    '## 覆盖范围',
    `- 菜单入口可达：从首页可逐级进入，面包屑/页签正确。`,
    '- 页面清单：',
    pageList,
    '- 每个页面至少覆盖：首屏渲染、主操作路径、空数据态、异常提示。',
    '',
    '## 执行要求',
    '1. 按页面顺序执行，记录每一步操作、预期、实际与截图。',
    '2. 对生成物进行质量检查：截图完整性、断言有效性、失败原因可定位。',
    '3. 发现问题先登记缺陷，再继续执行，不中断整条任务。',
    '4. 全面优化：对失败步骤做最小修复或给出明确修复建议；优化过程单独记录为「repair」步骤。',
    '5. 循环「执行 → 质量检查 → 优化」直至通过高质量标准。',
    '',
    '## 验收标准',
    `- 通过率 ≥ ${threshold}%，无 P0/P1 未闭环缺陷。`,
    '- 每个页面至少 1 张关键截图；失败断言必须有实际值/截图。',
    '- 连续 2 轮运行通过（允许 1 轮优化）。',
    '',
    '## 回写要求',
    '使用 MTask 测试 MCP 工具回写 run/step/assertion/evidence；结束时提交 summary。',
  ].join('\n');
}

/** 页面级模板（PRD §4.4.5）。 */
function pageTemplate(node: NodeRow, nodes: NodeRow[], pathText: string, baseUrl: string, threshold = 95): string {
  const fns = nodes.filter((n) => n.level === 'function' && n.parent_id === node.id);
  const mainFlow = fns.slice(0, 5).map((f, i) => `${i + 1}. ${f.title}`).join('\n') || '1. 打开页面并完成主操作';
  return [
    '## 测试目标',
    `对「${pathText}」进行页面级 UI 自动化测试。`,
    '',
    '## 前置条件',
    '- 已登录测试账号；',
    `- 目标环境 ${baseUrl || '（由运行配置注入）'}。`,
    '- 依赖数据：（按页面实际准备）',
    '',
    '## 覆盖范围',
    '1. 页面加载：标题、面包屑、默认 Tab/空态正确。',
    '2. 主流程：',
    mainFlow,
    '3. 表单/筛选：必填校验、边界值、清空/重置。',
    '4. 异常：接口失败/空列表/无权限提示。',
    '5. 视觉：关键元素可见、无遮挡、无溢出（桌面 1280×800 与 1440×900）。',
    '',
    '## 验收标准',
    `- 通过率 ≥ ${threshold}%；P0/P1 缺陷 0；关键路径截图齐全。`,
  ].join('\n');
}

/** 功能点级模板：正向 / 反向 / 边界（PRD §4.4.5）。 */
function functionTemplate(node: NodeRow, pathText: string): string {
  const fn = node.title;
  return [
    '## 测试目标',
    `验证功能点「${fn}」（所属页面：${pathText}）。`,
    '',
    '## 前置条件',
    '已进入所属页面，测试账号具备操作权限。',
    '',
    '## 测试步骤',
    `1. 正向用例：触发「${fn}」并完成主操作 → 预期：功能成功、页面状态正确刷新。`,
    `2. 反向用例：在缺少必填/无权限/非法输入时执行「${fn}」 → 预期：错误提示明确、不可提交。`,
    `3. 边界用例：空值/最大长度/重复提交 → 预期：边界行为符合约束、无脏数据。`,
    '',
    '## 验收标准',
    '- 正向/反向/边界全部执行；断言逐条回写。',
    '- 失败必须附实际结果与截图；修复后回归通过。',
  ].join('\n');
}

export interface CreateDraftInput {
  mapId: string;
  testType: TestType;
  granularity: SplitGranularity;
  coverageMode?: 'full' | 'incremental';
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
  selected: number;
  status: string;
  occupied_task_no: string;
}

/** 生成草稿（幂等入草稿：同 draft 内 dedupe_key 唯一）。 */
export function createDraft(input: CreateDraftInput): {
  draft: Record<string, unknown>;
  items: DraftItemView[];
  stats: { nodeCount: number; itemCount: number; selectedCount: number; occupied: number };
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
  const candidates = activeNodes.filter((n) => n.level === level);
  if (candidates.length === 0) throw new TestDraftError('TEST_422_EMPTY_SCOPE', 422, `地图没有可拆分的 ${level} 节点`);

  const ts = now();
  const draftId = randomUUID();
  const draftName = String(input.name ?? `${map.version} · ${GRANULARITY_LABEL[granularity]} · 全量`).slice(0, 120);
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
      JSON.stringify({ granularity, targetProjectId, scope: map.map_scope, source: 'manual' }),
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
      const baseTitle = titleOf(node, granularity, map, targetProject.name);
      const title = occupiedTaskNo ? `${baseTitle}（已存在 ${occupiedTaskNo}）`.slice(0, 80) : baseTitle;
      const description = granularity === 'menu'
        ? menuTemplate(node, activeNodes, pathText)
        : granularity === 'page'
          ? pageTemplate(node, activeNodes, pathText, '')
          : functionTemplate(node, pathText);
      const priority = priorityOf(node, granularity, activeNodes);
      const complexity = complexityOf(node, granularity, activeNodes);
      const selected = occupiedTaskNo ? 0 : 1;
      if (occupiedTaskNo) occupiedCount += 1;
      const itemId = randomUUID();
      db.prepare(
        `INSERT INTO test_draft_items
         (id,test_type,draft_id,node_id,node_path,title,description_md,priority,complexity,target_project_id,dedupe_key,selected,status,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'pending', ?,?)`,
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
    stats: { nodeCount: candidates.length, itemCount: items.length, selectedCount: items.filter((i) => i.selected === 1).length, occupied: occupiedCount },
  };
}

export function listDrafts(filter: { testType: TestType; mapId?: string; projectId?: string; status?: string; limit?: number }): unknown[] {
  const db = getDb();
  const where: string[] = ['d.test_type = ?'];
  const args: unknown[] = [filter.testType];
  if (filter.mapId) {
    where.push('d.map_id = ?');
    args.push(filter.mapId);
  }
  if (filter.projectId) {
    where.push('m.project_id = ?');
    args.push(filter.projectId);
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
  rejected?: boolean;
}

export interface UpdateDraftInput {
  status?: 'reviewing' | 'draft' | 'discarded';
  items?: DraftItemPatch[];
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
        set.push("status='rejected'", 'reject_reason=?', 'selected=0');
        args.push(reason.slice(0, 200));
        if (patch.title !== undefined) {
          set.push('title=?');
          args.push(String(patch.title).trim().slice(0, 120));
        }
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
export function confirmDraft(draftId: string, testType: TestType, actor = 'local'): ConfirmDraftResult {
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
        testType === 'performance' ? '性能测试' : 'UI自动化',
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
