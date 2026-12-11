/**
 * T07152：任务标签 chip 的桌面单源实现——给已知标签配颜色与图标，未知标签保持中性灰。
 *
 * 需求只认「测试」+「UI」两枚（UI 地图生成的待办），另外把性能测试/缺陷一并纳入同一张表，
 * 避免各页再写一套 if-else。颜色全部走 CSS 变量（dark 自动跟随），图标统一 lucide
 * （T03393 §3.5：不用字符图标、不硬编码品牌色）。
 */
import { Bug, FlaskConical, Gauge, MonitorSmartphone, Tag, type LucideIcon } from 'lucide-react';
import { Badge, type BadgeTone } from './Badge';

/** 标签 → 色档 + 图标；新增标签只改这张表 */
const TAG_STYLE: Record<string, { tone: BadgeTone; Icon: LucideIcon }> = {
  测试: { tone: 'accent', Icon: FlaskConical },
  UI: { tone: 'success', Icon: MonitorSmartphone },
  性能测试: { tone: 'warning', Icon: Gauge },
  缺陷: { tone: 'danger', Icon: Bug },
};

export function TaskTagBadge({ tag }: Readonly<{ tag: string }>) {
  const style = TAG_STYLE[tag];
  const Icon = style?.Icon ?? Tag;
  return (
    <span data-task-tag={tag} title={tag} style={{ display: 'inline-flex' }}>
      <Badge tone={style?.tone ?? 'neutral'} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
        <Icon size={11} aria-hidden />
        <span>{tag}</span>
      </Badge>
    </span>
  );
}
