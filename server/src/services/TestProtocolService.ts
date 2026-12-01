/**
 * T06474（十一期 M1.5）：UI / 性能类型隔离底座（PRD §6.5 类型契约、§4.14.1、FR-TYPE-01/02、AC-43）。
 *
 * 硬约束：
 *  1. 读接口 testType 缺省 ui；写接口必须显式传 testType；
 *  2. 路径实体 test_type 与请求 testType 不一致 → TEST_404_TEST_TYPE_MISMATCH（不返回跨类型详情）；
 *  3. 列表 SQL 必须下推 test_type，禁止先查全量再前端过滤；
 *  4. 变更事件 payload 必须携带 testType / scope / entity，供前端按类型订阅。
 */
import { v4 as uuidv4 } from 'uuid';
import { changeBus } from './ChangeBus';
import { TEST_TYPES, normalizeEnum, type TestType } from '../domain/testEnums';

export class TestProtocolError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestProtocolError';
  }
}

export interface ResolveTestTypeOptions {
  fallback?: TestType;
  required?: boolean;
}

/** 解析 testType：非法值 422，缺失时读接口回落 ui、写接口 422 必填。 */
export function resolveTestType(raw: unknown, opts: ResolveTestTypeOptions = {}): TestType {
  const value = String(raw ?? '').trim();
  if (!value) {
    if (opts.required) {
      throw new TestProtocolError('TEST_422_TEST_TYPE_REQUIRED', 422, '写接口必须显式传 testType=ui|performance');
    }
    return opts.fallback ?? normalizeEnum('', TEST_TYPES, 'ui');
  }
  if (!(TEST_TYPES as readonly string[]).includes(value)) {
    throw new TestProtocolError('TEST_422_TEST_TYPE_INVALID', 422, `非法 testType：${value}（仅 ui|performance）`);
  }
  return value as TestType;
}

/** 实体与请求类型的一致性校验；不一致一律 404，禁止跨类型详情。 */
export function assertEntityTestType(
  entityType: unknown,
  requested: TestType,
  label = '实体',
): void {
  const actual = String(entityType ?? '').trim();
  if (actual !== requested) {
    throw new TestProtocolError(
      'TEST_404_TEST_TYPE_MISMATCH',
      404,
      `${label}存在但 testType 不匹配：请求 ${requested}，实体 ${actual || '(空)'}`,
    );
  }
}

export interface TestChangeEvent {
  eventId: string;
  testType: TestType;
  scope: { dimension: 'project' | 'product'; projectId?: string; productKey?: string };
  entity: { kind: string; id: string; scenarioId?: string };
  occurredAt: string;
}

/** 测试域变更事件：payload 强制带 testType/scope/entity（§6.7）。 */
export function emitTestChange(
  kind: 'maps' | 'drafts' | 'runs' | 'issues' | 'archive' | 'scenarios' | 'reports',
  testType: TestType,
  entity: { kind: string; id: string; scenarioId?: string },
  scope?: TestChangeEvent['scope'],
): TestChangeEvent {
  const event: TestChangeEvent = {
    eventId: uuidv4(),
    testType,
    scope: scope ?? { dimension: 'project' },
    entity,
    occurredAt: new Date().toISOString(),
  };
  changeBus.emit(`test:${kind}`, event);
  changeBus.emit('test-change', event);
  // SSE 端点只转发通用 change 事件；不桥接时前端 useTestRefresh 永远收不到 test:* 刷新信号。
  changeBus.emit('change', `test:${kind}`);
  return event;
}

/** 地图作用域 → 事件 scope（project / product 两种维度）。 */
export function scopeOfMap(map: Record<string, unknown>): TestChangeEvent['scope'] {
  if (String(map.map_scope ?? '') === 'product') {
    return { dimension: 'product', productKey: String(map.product_key ?? '') };
  }
  return { dimension: 'project', projectId: String(map.project_id ?? '') };
}
