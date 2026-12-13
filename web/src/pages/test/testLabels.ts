/**
 * T08715：测试模块的枚举展示统一走这里——界面只出简体中文，底层数据仍是英文枚举。
 * 未收录的值原样返回（新增枚举时不会静默显示成「未知」），便于发现遗漏。
 */

export const TEST_TASK_STATUS_LABEL: Record<string, string> = {
  todo: '待处理',
  doing: '处理中',
  running: '执行中',
  success: '成功',
  done: '已完成',
  failed: '失败',
  blocked: '阻塞',
  canceled: '已取消',
  archived: '已归档',
  pending: '等待中',
  unread: '待查看',
};

export const TEST_AI_STATE_LABEL: Record<string, string> = {
  running: 'AI 执行中',
  unread: '待查看',
  failed: 'AI 失败',
  done: 'AI 完成',
  '': '',
};

export const TEST_GRANULARITY_LABEL: Record<string, string> = {
  menu: '菜单级',
  page: '页面级',
  function: '功能点级',
  scenario: '场景级',
};

export const TEST_HEALTH_LABEL: Record<string, string> = {
  green: '健康',
  red: '异常',
  flaky: '不稳定',
  stale: '陈旧',
  untested: '未测',
};

export const TEST_PRIORITY_LABEL: Record<string, string> = {
  urgent: '紧急',
  critical: '紧急',
  high: '高',
  normal: '中',
  medium: '中',
  low: '低',
  p0: 'P0',
  p1: 'P1',
  p2: 'P2',
  p3: 'P3',
  p4: 'P4',
};

export const TEST_LEVEL_LABEL: Record<string, string> = {
  menu: '菜单',
  page: '页面',
  function: '功能点',
  capability: '能力',
};

/** 地图/场景版本状态（building 生成中、draft 草稿、published 已发布、failed 分析失败、stale 已过期） */
export const TEST_ARTIFACT_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  building: '生成中',
  published: '已发布',
  active: '启用',
  archived: '已归档',
  failed: '失败',
  analyzing: '分析中',
  stale: '已过期',
};

/** 测试运行状态（监控页、运行列表、看板共用） */
export const TEST_RUN_STATUS_LABEL: Record<string, string> = {
  queued: '排队',
  running: '运行中',
  optimizing: '优化中',
  passed: '通过',
  failed: '失败',
  blocked: '阻塞',
  aborted: '已终止',
  timeout: '超时',
};

/** T08739：色彩标签色档。颜色由 testBadges.css 映射到语义 Token（深/浅色自动跟随）。 */
export type TestBadgeTone = 'neutral' | 'muted' | 'info' | 'success' | 'warning' | 'danger';

/** 任务状态 → 色档：待处理灰、进行中蓝、完成绿、失败红、阻塞琥珀、取消/归档弱化 */
export const TEST_TASK_STATUS_TONE: Record<string, TestBadgeTone> = {
  todo: 'neutral',
  pending: 'neutral',
  unread: 'warning',
  doing: 'info',
  running: 'info',
  success: 'success',
  done: 'success',
  failed: 'danger',
  blocked: 'warning',
  canceled: 'muted',
  archived: 'muted',
};

/** AI 执行状态 → 色档：执行中蓝、待查看琥珀、失败红、完成绿 */
export const TEST_AI_STATE_TONE: Record<string, TestBadgeTone> = {
  '': 'muted',
  running: 'info',
  unread: 'warning',
  failed: 'danger',
  done: 'success',
};

/** 优先级 → 色档：高红、中蓝、低灰；P0/P1 视同高，P2 中，P3/P4 低 */
export const TEST_PRIORITY_TONE: Record<string, TestBadgeTone> = {
  urgent: 'danger',
  critical: 'danger',
  high: 'danger',
  p0: 'danger',
  p1: 'danger',
  normal: 'info',
  medium: 'info',
  p2: 'info',
  low: 'neutral',
  p3: 'neutral',
  p4: 'neutral',
};

/** 场景/地图版本状态 → 色档 */
export const TEST_ARTIFACT_STATUS_TONE: Record<string, TestBadgeTone> = {
  draft: 'neutral',
  building: 'info',
  published: 'success',
  active: 'success',
  archived: 'muted',
  failed: 'danger',
  analyzing: 'info',
  stale: 'warning',
};

/** 草稿条目状态 → 色档 */
export const TEST_DRAFT_ITEM_STATUS_TONE: Record<string, TestBadgeTone> = {
  pending: 'neutral',
  approved: 'success',
  rejected: 'danger',
  skipped: 'warning',
  task_created: 'success',
  failed: 'danger',
};

/** 草稿条目状态中文（此前散落在 TestModulePages 内） */
export const TEST_DRAFT_ITEM_STATUS_LABEL: Record<string, string> = {
  pending: '待确认',
  approved: '已通过',
  rejected: '已驳回',
  skipped: '已跳过',
  task_created: '已生成任务',
  failed: '失败',
};

/** 运行状态 → 色档：排队灰、运行/优化蓝、通过绿、失败/超时红、阻塞琥珀、终止弱化 */
export const TEST_RUN_STATUS_TONE: Record<string, TestBadgeTone> = {
  queued: 'neutral',
  running: 'info',
  optimizing: 'info',
  passed: 'success',
  failed: 'danger',
  blocked: 'warning',
  aborted: 'muted',
  timeout: 'danger',
};

const toneOf = (map: Record<string, TestBadgeTone>, value?: string | null): TestBadgeTone => {
  const key = String(value ?? '').trim();
  return map[key] ?? 'neutral';
};

export const testTaskStatusTone = (value?: string | null) => toneOf(TEST_TASK_STATUS_TONE, value);
export const testAiStateTone = (value?: string | null) => toneOf(TEST_AI_STATE_TONE, value);
export const testPriorityTone = (value?: string | null) => toneOf(TEST_PRIORITY_TONE, value);
export const testArtifactStatusTone = (value?: string | null) => toneOf(TEST_ARTIFACT_STATUS_TONE, value);
export const testDraftItemStatusTone = (value?: string | null) => toneOf(TEST_DRAFT_ITEM_STATUS_TONE, value);
export const testRunStatusTone = (value?: string | null) => toneOf(TEST_RUN_STATUS_TONE, value);

/** 优先级方向用于图标（色盲友好：颜色之外再用 ↑ → ↓ 区分高/中/低） */
export function testPriorityDirection(value?: string | null): 'up' | 'flat' | 'down' {
  const key = String(value ?? '').trim().toLowerCase();
  if (['urgent', 'critical', 'high', 'p0', 'p1'].includes(key)) return 'up';
  if (['low', 'p3', 'p4'].includes(key)) return 'down';
  return 'flat';
}

const pick = (map: Record<string, string>, value?: string | null, fallback = '—') => {
  const key = String(value ?? '').trim();
  if (!key) return fallback;
  return map[key] ?? key;
};

export const testTaskStatusLabel = (value?: string | null, fallback = '—') => pick(TEST_TASK_STATUS_LABEL, value, fallback);
export const testAiStateLabel = (value?: string | null) => pick(TEST_AI_STATE_LABEL, value, '');
export const testGranularityLabel = (value?: string | null, fallback = '—') => pick(TEST_GRANULARITY_LABEL, value, fallback);
export const testHealthLabel = (value?: string | null, fallback = '未测') => pick(TEST_HEALTH_LABEL, value, fallback);
export const testPriorityLabel = (value?: string | null) => pick(TEST_PRIORITY_LABEL, value, '—');
export const testLevelLabel = (value?: string | null) => pick(TEST_LEVEL_LABEL, value, '—');
export const testArtifactStatusLabel = (value?: string | null) => pick(TEST_ARTIFACT_STATUS_LABEL, value, '—');
export const testRunStatusLabel = (value?: string | null, fallback = '—') => pick(TEST_RUN_STATUS_LABEL, value, fallback);
export const testDraftItemStatusLabel = (value?: string | null, fallback = '—') => pick(TEST_DRAFT_ITEM_STATUS_LABEL, value, fallback);

/**
 * 历史测试任务标题里带着自动拼接的「｜项目名｜」（T08715 前的生成规则）。
 * 展示时按当前项目名去掉该段，让新旧任务在列表里视觉一致；生成侧已不再拼接。
 */
export function stripTestTitleProject(title: string, projectName?: string | null): string {
  const raw = String(title ?? '');
  const name = String(projectName ?? '').trim();
  if (!raw) return raw;
  if (name) {
    const cleaned = raw.split(`｜${name}｜`).join('｜').trim();
    if (cleaned && cleaned !== raw) return cleaned;
  }
  // 项目改名后当前名称匹配不到旧标题：按旧生成格式「·粒度｜项目名｜版本」兜底去掉中间段。
  if (!raw.startsWith('【测试】')) return raw;
  return raw.replace(/(·(?:菜单级|页面级|功能点级|场景级)｜)[^｜]{1,40}｜([^｜]+)$/, '$1$2');
}
