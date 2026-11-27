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
