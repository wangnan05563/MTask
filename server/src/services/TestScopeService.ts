/**
 * T06480（十一期 M2.2）：项目/产品双维度作用域解析（PRD §4.11、FR-SCOPE-01/02/03、AC-34/35/36）。
 *
 * 口径：
 *  - dimension 同一时刻仅一个生效；projectId 为空 = 全部项目；productKey 为空 = 全部产品；
 *  - 活跃项目 = `history_at IS NULL AND archived=0`；产品列表 = 活跃项目 product_key ∪ 已有产品地图的 product_key；
 *  - 产品维度 P1 起可写（产品地图 rollup 发布、产品级草稿）；无活跃项目或聚合态仍只读；
 *  - 任务/运行的产品归属按所属项目**当前** projects.product_key，不读 test_task_meta 快照。
 */
import { getDb } from '../db/connection';
import { getSetting, setSetting } from './AppSettings';
import type { TestType } from '../domain/testEnums';
import { resolveTestType } from './TestProtocolService';

export type ScopeDimension = 'project' | 'product';

export interface ScopeInput {
  dimension?: string;
  projectId?: string;
  productKey?: string;
  testType?: string;
}

export interface ProductScopeView {
  productKey: string;
  /** T06855（R-09）：显示名映射（app_settings 的 test.productLabel.<productKey>），缺省回退 product_key 原文 */
  label: string;
  activeProjectIds: string[];
  activeProjectCount: number;
  hasProductMap: boolean;
  readOnly: boolean;
  message?: string;
}

export interface ScopeResolution {
  dimension: ScopeDimension;
  testType: TestType;
  projectId: string;
  productKey: string;
  /** T06855：产品显示名（仅产品维度有值，缺省=productKey） */
  productLabel?: string;
  scopeKey: string;
  aggregate: boolean;
  readOnly: boolean;
  projectIds: string[];
  reason?: string;
}

/** T06855（R-09）：产品显示名映射；空值回退 product_key 原文，映射键不参与作用域计算。 */
export function productLabelOf(productKey: string): string {
  const key = productKey.trim();
  if (!key) return '';
  const raw = getSetting(`test.productLabel.${key}`);
  return String(raw ?? '').trim() || key;
}

/** 设置产品显示名（空串=清除映射，回退原文）。 */
export function setProductLabel(productKey: string, label: string): string {
  const key = productKey.trim();
  if (!key) throw Object.assign(new Error('productKey 不能为空'), { code: 'TEST_422_PRODUCT_REQUIRED', status: 422 });
  const value = label.trim().slice(0, 60);
  setSetting(`test.productLabel.${key}`, value);
  return value || key;
}

const ACTIVE_PROJECT_SQL = 'COALESCE(history_at, \'\') = \'\' AND archived = 0';

export function activeProjectIds(): string[] {
  return (getDb().prepare(`SELECT id FROM projects WHERE ${ACTIVE_PROJECT_SQL} AND id <> 'sys-inbox' ORDER BY sort_weight ASC, created_at ASC`).all() as Array<{ id: string }>).map((r) => r.id);
}

function projectProductKey(projectId: string): string {
  const row = getDb().prepare('SELECT product_key FROM projects WHERE id = ?').get(projectId) as { product_key: string | null } | undefined;
  return String(row?.product_key ?? '').trim();
}

function activeProjectIdsOfProduct(productKey: string): string[] {
  return (getDb()
    .prepare(`SELECT id FROM projects WHERE ${ACTIVE_PROJECT_SQL} AND product_key = ? ORDER BY sort_weight ASC, created_at ASC`)
    .all(productKey) as Array<{ id: string }>).map((r) => r.id);
}

function hasProductMap(productKey: string, testType: TestType): boolean {
  return Boolean(
    getDb()
      .prepare("SELECT 1 FROM test_maps WHERE map_scope='product' AND scope_key=? AND test_type=? AND is_active=1")
      .get(`product:${productKey}`, testType),
  );
}

/** 产品下拉数据：活跃项目去重 ∪ 已存在产品地图；空 product_key 排除。 */
export function listProductScopes(testType: TestType): ProductScopeView[] {
  const active = getDb()
    .prepare(`SELECT product_key FROM projects WHERE ${ACTIVE_PROJECT_SQL} AND TRIM(COALESCE(product_key,'')) <> '' GROUP BY product_key`)
    .all() as Array<{ product_key: string }>;
  const mapProducts = getDb()
    .prepare("SELECT scope_key FROM test_maps WHERE map_scope='product' AND test_type=? AND is_active=1")
    .all(testType) as Array<{ scope_key: string }>;
  const keys = new Set<string>();
  for (const p of active) keys.add(p.product_key.trim());
  for (const m of mapProducts) {
    const key = m.scope_key.replace(/^product:/, '').trim();
    if (key) keys.add(key);
  }
  return Array.from(keys)
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b))
    .map((productKey) => {
      const ids = activeProjectIdsOfProduct(productKey);
      const hasMap = hasProductMap(productKey, testType);
      return {
        productKey,
        label: productLabelOf(productKey),
        activeProjectIds: ids,
        activeProjectCount: ids.length,
        hasProductMap: hasMap,
        readOnly: true,
        ...(ids.length === 0 ? { message: '该产品下暂无活跃项目，仅展示历史产品地图（只读）' } : {}),
      };
    });
}

/** 解析业务作用域；非法/失效值回落「全部项目」。 */
export function resolveScope(input: ScopeInput = {}): ScopeResolution {
  const testType = resolveTestType(input.testType, { fallback: 'ui' });
  const dimension: ScopeDimension = input.dimension === 'product' ? 'product' : 'project';
  const all = activeProjectIds();

  if (dimension === 'product') {
    const requested = String(input.productKey ?? '').trim();
    const available = listProductScopes(testType).map((p) => p.productKey);
    const productKey = requested && available.includes(requested) ? requested : '';
    if (!productKey) {
      return {
        dimension,
        testType,
        projectId: '',
        productKey: '',
        scopeKey: 'product:all',
        aggregate: true,
        readOnly: true,
        projectIds: all,
        reason: '全部产品为只读聚合；请选择具体产品',
      };
    }
    const ids = activeProjectIdsOfProduct(productKey);
    return {
      dimension,
      testType,
      projectId: '',
      productKey,
      productLabel: productLabelOf(productKey),
      scopeKey: `product:${productKey}`,
      aggregate: false,
      // T06854（P1）：具体产品可发布 rollup 地图、创建产品级草稿；无活跃项目时仍只读（只有历史地图）
      readOnly: ids.length === 0,
      projectIds: ids,
      reason: ids.length === 0 ? '该产品下暂无活跃项目，仅展示历史产品地图（只读）' : '',
    };
  }

  const requested = String(input.projectId ?? '').trim();
  const projectId = requested && all.includes(requested) ? requested : '';
  if (!projectId) {
    return {
      dimension,
      testType,
      projectId: '',
      productKey: '',
      scopeKey: 'project:all',
      aggregate: true,
      readOnly: true,
      projectIds: all,
      reason: '全部项目为只读聚合；请选择具体项目',
    };
  }
  return {
    dimension,
    testType,
    projectId,
    productKey: projectProductKey(projectId),
    scopeKey: `project:${projectId}`,
    aggregate: false,
    readOnly: false,
    projectIds: [projectId],
  };
}

/** 写操作闸门：聚合态/产品维度 P0 一律拒绝，文案点名原因。 */
export function assertScopeWritable(scope: ScopeResolution): void {
  if (scope.readOnly) {
    throw Object.assign(new Error(scope.reason ?? '当前作用域只读'), { code: 'TEST_409_SCOPE_READONLY', status: 409 });
  }
}
