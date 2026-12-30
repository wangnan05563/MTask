/**
 * T09299：提示词 / 通用需求两页共用的「当前分组」下拉选择器。
 * 在原生 <select> 的 Label 区域（分组名称前方）内置统一置顶按钮 PinToggle：
 * - 复用 PinToggle（同一图标/配色/pin-pop 动画/提示语序），与列表项目的置顶按钮完全一致；
 * - 置顶按钮与 <select> 同处一个外框并排在分组名称之前，是独立兄弟节点，不遮挡/不挤占 select 的点击区域；
 * - 仅当前选中的是具体分组（非「全部收藏」、且分类已加载）时才有置顶对象；请求进行中传 busy 禁用防连点；
 * - T09233 的 data-t09233 标记 / Tooltip 悬浮名称 / aria-busy 口径原样保留（仍是原生 select，键盘与读屏行为不变）。
 */
import type { ReactNode } from 'react';
import { PinToggle } from './PinToggle';
import { Tooltip } from './components';

export interface GroupSelectPin {
  readonly pinned: boolean;
  /** 置顶请求进行中：禁用按钮，防止连点产生冗余请求或状态错乱 */
  readonly busy: boolean;
  readonly onToggle: () => void;
}

export interface GroupSelectProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly ariaLabel: string;
  /** 分类首次加载中：select 带 aria-busy，页面借此隐藏分组名称（T09233） */
  readonly busy: boolean;
  /** 悬浮提示文案（T09233：当前分组：<名称> / 分组加载中… / 分组加载失败） */
  readonly tip: string;
  /** 当前分组的置顶状态与回调；null/缺省 = 不渲染置顶按钮（「全部收藏」/ 分类未加载成） */
  readonly pin?: GroupSelectPin | null;
  readonly children: ReactNode;
}

export function GroupSelect({ value, onChange, ariaLabel, busy, tip, pin, children }: GroupSelectProps) {
  return (
    <span className="mt-group-select" data-t09299="group-select-box">
      {pin && (
        <span className="mt-group-select__pin" data-t09299="group-pin">
          <PinToggle pinned={pin.pinned} disabled={pin.busy} onToggle={pin.onToggle} />
        </span>
      )}
      <Tooltip portal placement="bottom" content={<span data-t09233="group-name-tooltip">{tip}</span>}>
        <select
          data-t09233="group-select"
          className="mt-group-select__native"
          value={value}
          aria-label={ariaLabel}
          aria-busy={busy || undefined}
          onChange={(e) => onChange(e.target.value)}
        >
          {children}
        </select>
      </Tooltip>
    </span>
  );
}