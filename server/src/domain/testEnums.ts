/**
 * T06470（十一期 M1.1）：测试菜单模块枚举与类型单源（PRD §6.4）。
 *
 * 前后端共用：Web 侧通过 `import type` 引用本文件，禁止在组件里硬编码字符串枚举。
 * 所有测试实体、API、事件、搜索、深链都必须带 testType，服务端二次校验。
 */

export const TEST_TYPES = ['ui', 'performance'] as const;
export type TestType = (typeof TEST_TYPES)[number];

export const TEST_MAP_STATUSES = ['building', 'draft', 'published', 'stale', 'failed', 'archived'] as const;
export type TestMapStatus = (typeof TEST_MAP_STATUSES)[number];

export const TEST_NODE_LEVELS = ['menu', 'page', 'capability', 'function', 'service', 'api', 'transaction'] as const;
export type TestNodeLevel = (typeof TEST_NODE_LEVELS)[number];

export const TEST_NODE_HEALTHS = ['untested', 'green', 'red', 'flaky', 'stale'] as const;
export type TestNodeHealth = (typeof TEST_NODE_HEALTHS)[number];

export const TEST_NODE_ORIGINS = ['auto', 'manual', 'merged'] as const;
export type TestNodeOrigin = (typeof TEST_NODE_ORIGINS)[number];

export const TEST_NODE_STATUSES = ['active', 'deprecated', 'new'] as const;
export type TestNodeStatus = (typeof TEST_NODE_STATUSES)[number];

export const TEST_DRAFT_STATUSES = ['draft', 'reviewing', 'confirmed', 'discarded'] as const;
export type TestDraftStatus = (typeof TEST_DRAFT_STATUSES)[number];

export const TEST_DRAFT_ITEM_STATUSES = ['pending', 'approved', 'rejected', 'skipped', 'task_created', 'failed'] as const;
export type TestDraftItemStatus = (typeof TEST_DRAFT_ITEM_STATUSES)[number];

export const TEST_RUN_STATUSES = ['queued', 'running', 'optimizing', 'passed', 'failed', 'blocked', 'aborted'] as const;
export type TestRunStatus = (typeof TEST_RUN_STATUSES)[number];

export const TEST_STEP_KINDS = ['action', 'assertion', 'observation', 'repair', 'artifact'] as const;
export type TestStepKind = (typeof TEST_STEP_KINDS)[number];

export const TEST_STEP_STATUSES = ['pending', 'running', 'passed', 'failed', 'skipped', 'blocked'] as const;
export type TestStepStatus = (typeof TEST_STEP_STATUSES)[number];

export const TEST_ISSUE_SEVERITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type TestIssueSeverity = (typeof TEST_ISSUE_SEVERITIES)[number];

export const TEST_ISSUE_STATUSES = ['open', 'fixing', 'fixed', 'verified', 'wontfix'] as const;
export type TestIssueStatus = (typeof TEST_ISSUE_STATUSES)[number];

export const TEST_MAP_SCOPES = ['product', 'project'] as const;
export type TestMapScope = (typeof TEST_MAP_SCOPES)[number];

export const TEST_COVERAGE_MODES = ['full', 'incremental'] as const;
export type TestCoverageMode = (typeof TEST_COVERAGE_MODES)[number];

export const TEST_GRANULARITIES = ['menu', 'page', 'function', 'scenario'] as const;
export type TestGranularity = (typeof TEST_GRANULARITIES)[number];

export const TEST_ARCHIVE_STATES = ['active', 'snapshotted', 'archived', 'purged'] as const;
export type TestArchiveState = (typeof TEST_ARCHIVE_STATES)[number];

export const TEST_SCENARIO_STATUSES = ['draft', 'published', 'archived'] as const;
export type TestScenarioStatus = (typeof TEST_SCENARIO_STATUSES)[number];

export const TEST_LOAD_MODELS = ['constant', 'ramp', 'step', 'spike'] as const;
export type TestLoadModel = (typeof TEST_LOAD_MODELS)[number];

export const TEST_REGRESSION_STATUSES = ['none', 'no_baseline', 'within_threshold', 'regressed'] as const;
export type TestRegressionStatus = (typeof TEST_REGRESSION_STATUSES)[number];

export const TEST_REPORT_STATUSES = ['pending', 'ready', 'failed'] as const;
export type TestReportStatus = (typeof TEST_REPORT_STATUSES)[number];

export const TEST_REPORT_FORMATS = ['html', 'json', 'csv', 'md'] as const;
export type TestReportFormat = (typeof TEST_REPORT_FORMATS)[number];

export const TEST_EVIDENCE_KINDS = ['image', 'video', 'log', 'trace', 'html', 'other'] as const;
export type TestEvidenceKind = (typeof TEST_EVIDENCE_KINDS)[number];

/** 测试类型中文标签（统一 UI 文案，禁止页面各写一套）。 */
export const TEST_TYPE_LABELS: Record<TestType, string> = {
  ui: 'UI',
  performance: '性能',
};

export const TEST_HEALTH_LABELS: Record<TestNodeHealth, string> = {
  untested: '未测',
  green: '通过',
  red: '失败',
  flaky: '不稳定',
  stale: '过期',
};

export const TEST_GRANULARITY_LABELS: Record<TestGranularity, string> = {
  menu: '菜单级',
  page: '页面级',
  function: '功能点级',
  scenario: '场景级',
};

export const TEST_MAP_STATUS_LABELS: Record<TestMapStatus, string> = {
  building: '构建中',
  draft: '草稿',
  published: '已发布',
  stale: '已过期',
  failed: '失败',
  archived: '已归档',
};

export const TEST_RUN_STATUS_LABELS: Record<TestRunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  optimizing: '优化中',
  passed: '通过',
  failed: '失败',
  blocked: '阻塞',
  aborted: '已终止',
};

/** 枚举值收敛：非法输入返回 fallback，避免越界值进入 SQL。 */
export function normalizeEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

export function isTestType(value: unknown): value is TestType {
  return (TEST_TYPES as readonly string[]).includes(String(value));
}

/** PRD §4.3.5 的 normalize：去首尾空白、转小写、空白与标点折叠为 '-'、全角转半角。 */
export function normalizeNodeKey(input: string): string {
  const halfWidth = input
    .replaceAll(/[\uFF01-\uFF5E]/g, (ch) => String.fromCodePoint(ch.charCodeAt(0) - 0xfee0))
    .replaceAll('　', ' ');
  return halfWidth
    .trim()
    .toLowerCase()
    .replaceAll(/[\s\p{P}\p{S}]+/gu, '-')
    .replaceAll(/(?:^-+)|(?:-+$)/g, '');
}
