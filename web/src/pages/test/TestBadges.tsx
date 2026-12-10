/**
 * T08739：测试模块状态/优先级色彩标签的唯一渲染入口。
 *
 * 设计约束（对应任务 PRD）：
 * - 只给标签上色，不改正文颜色；背景走 --mt-semantic-status-*-bg，深浅主题自动跟随；
 * - 颜色之外再给形状：状态用圆点、优先级用 ↑/→/↓ 图标，色盲用户也能区分；
 * - 同一枚举在任务列表、草稿、场景、运行监控里复用同一套 tone 映射（testLabels.ts）。
 */
import { ArrowDown, ArrowRight, ArrowUp, Sparkles, type LucideIcon } from 'lucide-react';
import {
  testAiStateLabel, testAiStateTone, testArtifactStatusLabel, testArtifactStatusTone,
  testDraftItemStatusLabel, testDraftItemStatusTone, testPriorityDirection, testPriorityLabel,
  testPriorityTone, testRunStatusLabel, testRunStatusTone, testTaskStatusLabel, testTaskStatusTone,
  type TestBadgeTone,
} from './testLabels';
import './testBadges.css';

type BadgeSize = 'sm' | 'md';

interface ToneBadgeProps {
  tone: TestBadgeTone;
  label: string;
  kind: string;
  value?: string | null;
  icon?: LucideIcon;
  dot?: boolean;
  pulse?: boolean;
  size?: BadgeSize;
}

function ToneBadge({ tone, label, kind, value, icon: Icon, dot = false, pulse = false, size = 'md' }: ToneBadgeProps) {
  return (
    <span
      className={`t08739-badge t08739-tone-${tone}`}
      data-t08739={kind}
      data-t08739-value={String(value ?? '')}
      data-t08739-tone={tone}
      data-size={size}
      data-pulse={pulse ? 'true' : undefined}
      title={label}
    >
      {Icon ? <Icon className="t08739-icon" size={11} aria-hidden /> : dot ? <span className="t08739-dot" aria-hidden /> : null}
      <span className="t08739-label">{label}</span>
    </span>
  );
}

const isActive = (value?: string | null) => ['running', 'doing', 'optimizing', 'analyzing'].includes(String(value ?? '').trim());

/** 测试任务状态（todo/doing/done/failed/blocked/canceled…） */
export function TestTaskStatusBadge({ value, label, size }: Readonly<{ value?: string | null; label?: string; size?: BadgeSize }>) {
  return (
    <ToneBadge
      kind="task-status"
      value={value}
      tone={testTaskStatusTone(value)}
      label={label ?? testTaskStatusLabel(value)}
      dot
      pulse={isActive(value)}
      size={size}
    />
  );
}

/** AI 执行状态（running/unread/failed/done），使用 Sparkles 与任务状态区分 */
export function TestAiStateBadge({ value, size = 'sm' }: Readonly<{ value?: string | null; size?: BadgeSize }>) {
  const label = testAiStateLabel(value);
  if (!label) return null;
  return (
    <ToneBadge
      kind="ai-state"
      value={value}
      tone={testAiStateTone(value)}
      label={label}
      icon={Sparkles}
      pulse={String(value ?? '') === 'running'}
      size={size}
    />
  );
}

/** 优先级（high/normal/low，兼容 P0-P4）：颜色 + 方向箭头双重编码 */
export function TestPriorityBadge({ value, size }: Readonly<{ value?: string | null; size?: BadgeSize }>) {
  const direction = testPriorityDirection(value);
  const Icon = direction === 'up' ? ArrowUp : direction === 'down' ? ArrowDown : ArrowRight;
  return (
    <ToneBadge
      kind="priority"
      value={value}
      tone={testPriorityTone(value)}
      label={testPriorityLabel(value)}
      icon={Icon}
      size={size}
    />
  );
}

/** 场景/地图版本状态（草稿/已发布/启用/归档/失败/分析中） */
export function TestArtifactStatusBadge({ value, label, size }: Readonly<{ value?: string | null; label?: string; size?: BadgeSize }>) {
  return (
    <ToneBadge
      kind="artifact-status"
      value={value}
      tone={testArtifactStatusTone(value)}
      label={label ?? testArtifactStatusLabel(value)}
      dot
      pulse={String(value ?? '') === 'analyzing'}
      size={size}
    />
  );
}

/** 草稿条目状态（待确认/已通过/已驳回/已跳过/已生成任务/失败） */
export function TestDraftItemStatusBadge({ value, label, size }: Readonly<{ value?: string | null; label?: string; size?: BadgeSize }>) {
  return (
    <ToneBadge
      kind="draft-item-status"
      value={value}
      tone={testDraftItemStatusTone(value)}
      label={label ?? testDraftItemStatusLabel(value)}
      dot
      size={size}
    />
  );
}

/** 运行状态（排队/运行中/优化中/通过/失败/阻塞/终止/超时） */
export function TestRunStatusBadge({ value, label, size }: Readonly<{ value?: string | null; label?: string; size?: BadgeSize }>) {
  return (
    <ToneBadge
      kind="run-status"
      value={value}
      tone={testRunStatusTone(value)}
      label={label ?? testRunStatusLabel(value)}
      dot
      pulse={String(value ?? '') === 'running'}
      size={size}
    />
  );
}
