/**
 * T06479（十一期 M2.1）：测试深链页注册（PRD §4.2、FR-MON-01、AC-01/AC-29）。
 *
 * 支持两种形态：
 *  - 路径：`/test-runs/:runId`、`/test/tasks/:taskNo/monitor`
 *  - hash：`#/test-runs/:runId`、`#/test/tasks/:taskNo/monitor`
 * 均归一为 `test-run-detail` / `test-task-monitor` 两个隐藏页签，侧栏 group 仍为「测试」。
 * 实体标识暂存 sessionStorage，页面挂载后取用；同一标签页内多次跳转以最后一次为准。
 */
import type { Tab } from './tabs';

export type TestDeepLink =
  | { tab: 'test-run-detail'; runId: string; testType?: 'ui' | 'performance' }
  | { tab: 'test-task-monitor'; taskNo: string; testType?: 'ui' | 'performance' }
  | { tab: 'test-map'; mapId: string; testType?: 'ui' | 'performance' };

const RUN_KEY = 'test.runId';
const RUN_TYPE_KEY = 'test.runType';
const TASK_KEY = 'test.taskNo';
const TASK_TYPE_KEY = 'test.taskType';
const MAP_KEY = 'test.mapId';
const MAP_TYPE_KEY = 'test.mapType';

function decode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** 从任意 URL 片段解析测试深链；不是测试深链返回 null。 */
export function parseTestDeepLink(raw: string): TestDeepLink | null {
  const text = decode(String(raw ?? ''));
  const run = /(?:^|\/)test-runs\/([^/?#]+)(?:\?[^#]*testType=(ui|performance))?/.exec(text);
  if (run?.[1] && run[1] !== 'undefined') return { tab: 'test-run-detail', runId: decode(run[1]), ...(run[2] ? { testType: run[2] as 'ui' | 'performance' } : {}) };
  const map = /(?:^|\/)test\/maps\/([^/?#]+)(?:\?[^#]*testType=(ui|performance))?/.exec(text);
  if (map?.[1] && map[1] !== 'undefined') return { tab: 'test-map', mapId: decode(map[1]), ...(map[2] ? { testType: map[2] as 'ui' | 'performance' } : {}) };
  const monitor = /(?:^|\/)test\/tasks\/([^/?#]+)\/monitor(?:\?[^#]*testType=(ui|performance))?/.exec(text);
  if (monitor?.[1] && monitor[1] !== 'undefined') return { tab: 'test-task-monitor', taskNo: decode(monitor[1]), ...(monitor[2] ? { testType: monitor[2] as 'ui' | 'performance' } : {}) };
  return null;
}

export function testRunDetailPath(runId: string, testType?: 'ui' | 'performance'): string {
  return `/test-runs/${encodeURIComponent(runId)}${testType ? `?testType=${testType}` : ''}`;
}

export function testMapPath(mapId: string, testType?: 'ui' | 'performance'): string {
  return `/test/maps/${encodeURIComponent(mapId)}${testType ? `?testType=${testType}` : ''}`;
}

export function testTaskMonitorPath(taskNo: string): string {
  return `/test/tasks/${encodeURIComponent(taskNo)}/monitor`;
}

/** 记录并返回深链实体；页面读取用 consumeTestDeepLinkTarget。 */
export function rememberTestDeepLink(link: TestDeepLink): void {
  try {
    if (link.tab === 'test-run-detail') {
      sessionStorage.setItem(RUN_KEY, link.runId);
      if (link.testType) sessionStorage.setItem(RUN_TYPE_KEY, link.testType); else sessionStorage.removeItem(RUN_TYPE_KEY);
    } else if (link.tab === 'test-map') {
      sessionStorage.setItem(MAP_KEY, link.mapId);
      if (link.testType) sessionStorage.setItem(MAP_TYPE_KEY, link.testType); else sessionStorage.removeItem(MAP_TYPE_KEY);
    } else {
      sessionStorage.setItem(TASK_KEY, link.taskNo);
      if (link.testType) sessionStorage.setItem(TASK_TYPE_KEY, link.testType);
      else sessionStorage.removeItem(TASK_TYPE_KEY);
    }
  } catch { /* 无 sessionStorage 环境忽略 */ }
}

export function readTestRunId(): string {
  try { return sessionStorage.getItem(RUN_KEY) ?? ''; } catch { return ''; }
}

export function readTestTaskNo(): string {
  try { return sessionStorage.getItem(TASK_KEY) ?? ''; } catch { return ''; }
}

/** 性能任务监控深链的测试类型；旧链接无值时默认 ui。 */
export function readTestTaskType(): 'ui' | 'performance' {
  try { return sessionStorage.getItem(TASK_TYPE_KEY) === 'performance' ? 'performance' : 'ui'; } catch { return 'ui'; }
}

/** 运行详情深链的测试类型；旧链接无值时按 ui 兼容。 */
export function readTestRunType(): 'ui' | 'performance' {
  try { return sessionStorage.getItem(RUN_TYPE_KEY) === 'performance' ? 'performance' : 'ui'; } catch { return 'ui'; }
}

/** 地图深链的目标 mapId / 类型（消费后不清除，便于同页刷新保持）。 */
export function readTestMapId(): string {
  try { return sessionStorage.getItem(MAP_KEY) ?? ''; } catch { return ''; }
}

export function readTestMapType(): 'ui' | 'performance' {
  try { return sessionStorage.getItem(MAP_TYPE_KEY) === 'ui' ? 'ui' : 'performance'; } catch { return 'performance'; }
}

/** 命令面板默认类型：优先当前 URL 的 testType，其次最近一次测试深链的类型记忆。 */
export function readTestContextType(): 'ui' | 'performance' {
  const hash = typeof globalThis !== 'undefined' ? globalThis.location.hash : '';
  if (/[?&]testType=performance/.test(hash)) return 'performance';
  if (/[?&]testType=ui/.test(hash)) return 'ui';
  try {
    const taskType = sessionStorage.getItem(TASK_TYPE_KEY);
    const runType = sessionStorage.getItem(RUN_TYPE_KEY);
    const mapType = sessionStorage.getItem(MAP_TYPE_KEY);
    if (runType === 'performance' || taskType === 'performance' || mapType === 'performance') return 'performance';
  } catch { /* 忽略 */ }
  return 'ui';
}

/** 供其他页面/命令面板跳转：更新 URL(hash) 并派发导航事件。 */
export function openTestDeepLink(link: TestDeepLink, opts: { replace?: boolean } = {}): void {
  rememberTestDeepLink(link);
  const hash = link.tab === 'test-run-detail'
    ? `#${testRunDetailPath(link.runId, link.testType)}`
    : link.tab === 'test-map'
      ? `#${testMapPath(link.mapId, link.testType)}`
      : `#${testTaskMonitorPath(link.taskNo)}${link.testType && link.testType !== 'ui' ? `?testType=${link.testType}` : ''}`;
  try {
    if (opts.replace === false) location.hash = hash;
    else history.replaceState(null, '', hash);
  } catch { /* 非浏览器环境忽略 */ }
  globalThis.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: link.tab, link } }));
}

/** 从当前 location 读取并记忆（App 首帧/外部直达用）。 */
export function applyTestDeepLinkFromLocation(): TestDeepLink | null {
  const link = parseTestDeepLink(`${location.pathname}${location.hash}${location.search}`);
  if (link) rememberTestDeepLink(link);
  return link;
}

export const TEST_DEEP_LINK_TABS: readonly Tab[] = ['test-run-detail', 'test-task-monitor'];
