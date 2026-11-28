import { AlertTriangle, BarChart3, BookOpen, Filter, Info, Layers, Lightbulb, MessageSquare, Sparkles } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  AI_CAPABILITIES,
  AI_CAPABILITY_GROUPS,
  type AiCapability,
  type AiCapabilityKey,
} from './aiCapabilities';
import './aiCapabilityCards.css';

const ICONS: Record<string, LucideIcon> = {
  'bar-chart': BarChart3,
  'alert-triangle': AlertTriangle,
  lightbulb: Lightbulb,
  'book-open': BookOpen,
  layers: Layers,
  filter: Filter,
  'message-square': MessageSquare,
};

const PERIOD_LABEL: Record<string, string> = { day: '日报', week: '周报', month: '月报' };

export interface AiCapabilityCardsProps {
  /** 当前报表周期：周期类卡片副标右侧实时显示徽标 */
  readonly period?: 'day' | 'week' | 'month';
  /** 范围摘要：周期类卡片 hover 时回显项目名；空=全部项目 */
  readonly scopeLabel?: string;
  /** 无可用 AI 工具时 7 张卡整体禁用 */
  readonly disabled?: boolean;
  /** 卡片点击：由页面把 category 交给控制台（不在卡区直接造 job） */
  readonly onRun: (key: AiCapabilityKey) => void;
}

function CapabilityCard({
  capability,
  period,
  scopeLabel,
  disabled,
  onRun,
}: {
  readonly capability: AiCapability;
  readonly period?: 'day' | 'week' | 'month';
  readonly scopeLabel?: string;
  readonly disabled?: boolean;
  readonly onRun: (key: AiCapabilityKey) => void;
}) {
  const Icon = ICONS[capability.icon] ?? BarChart3;
  const periodLabel = capability.usesPeriod && period ? PERIOD_LABEL[period] : '';
  const scopeHint = capability.usesPeriod ? ` · 范围：${scopeLabel || '全部项目'}` : '';
  return (
    <button
      type="button"
      className="ai-cap-card"
      data-cap-key={capability.key}
      data-group={capability.group}
      disabled={disabled}
      title={`${capability.label} — ${capability.subtitle}${scopeHint}`}
      aria-label={`${capability.label}：${capability.subtitle}`}
      onClick={() => onRun(capability.key)}
    >
      <span className="ai-cap-icon" data-group={capability.group} aria-hidden="true">
        <Icon size={16} />
      </span>
      <span className="ai-cap-body">
        <span className="ai-cap-name">
          <span className="ai-cap-name-text">{capability.label}</span>
          {periodLabel && <span className="ai-period-badge" data-period-badge>{periodLabel}</span>}
        </span>
        <span className="ai-cap-sub">{capability.subtitle}</span>
      </span>
      <span className="ai-cap-foot" data-state="idle">
        <span className="ai-state-dot" aria-hidden="true" />
        <span className="ai-cap-state-text">待命</span>
        <span className="ai-cap-run">运行 →</span>
      </span>
      <span className="ai-cap-progress" aria-hidden="true" />
    </button>
  );
}

/**
 * T06577：AI 分析能力卡区（FR-01）。
 * 7 张能力卡按「报告洞察 5 / 数据治理 1 / 自由提问 1」固定顺序渲染；
 * 布局由 CSS 断点控制（≥1281 三列、801-1280 两列、≤800 单列，最小宽 220px）。
 */
export function AiCapabilityCards({ period, scopeLabel, disabled = false, onRun }: AiCapabilityCardsProps) {
  return (
    <section className="ai-capabilities" aria-label="AI 分析能力">
      <div className="ai-cap-head">
        <Sparkles size={14} className="ai-cap-head-icon" aria-hidden="true" />
        <h3 className="ai-cap-head-title">AI 分析能力</h3>
        <span className="ai-cap-count">{AI_CAPABILITIES.length} 项</span>
        <span
          className="ai-cap-help-wrap"
          title="点击能力卡即可发起分析；运行状态与结果都回显在卡片和右侧控制台"
          aria-label="说明：点击能力卡即可发起分析；运行状态与结果回显在卡片和右侧控制台"
        >
          <Info size={13} className="ai-cap-help" aria-hidden="true" />
        </span>
      </div>
      {AI_CAPABILITY_GROUPS.map((group) => {
        const items = AI_CAPABILITIES.filter((capability) => capability.group === group.key);
        return (
          <div className="ai-cap-group" data-group={group.key} key={group.key}>
            <div className="ai-cap-group-head">
              <span className="ai-cap-group-name">{group.name}</span>
              <span className="ai-cap-group-count">{items.length}</span>
              <span className="ai-cap-group-line" aria-hidden="true" />
            </div>
            <div className="ai-cap-grid" role="group" aria-label={group.name}>
              {items.map((capability) => (
                <CapabilityCard
                  key={capability.key}
                  capability={capability}
                  period={period}
                  scopeLabel={scopeLabel}
                  disabled={disabled}
                  onRun={onRun}
                />
              ))}
            </div>
          </div>
        );
      })}
    </section>
  );
}
