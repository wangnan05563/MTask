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
  high: '高',
  normal: '中',
  low: '低',
};

export const TEST_LEVEL_LABEL: Record<string, string> = {
  menu: '菜单',
  page: '页面',
  function: '功能点',
  capability: '能力',
};

/** 地图/场景版本状态（draft 草稿、published 已发布、failed 分析失败） */
export const TEST_ARTIFACT_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  active: '启用',
  archived: '已归档',
  failed: '失败',
  analyzing: '分析中',
};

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

/**
 * 历史测试任务标题里带着自动拼接的「｜项目名｜」（T08715 前的生成规则）。
 * 展示时按当前项目名去掉该段，让新旧任务在列表里视觉一致；生成侧已不再拼接。
 */
export function stripTestTitleProject(title: string, projectName?: string | null): string {
  const raw = String(title ?? '');
  const name = String(projectName ?? '').trim();
  if (!raw || !name) return raw;
  const cleaned = raw.split(`｜${name}｜`).join('｜').trim();
  return cleaned || raw;
}
