import { Pin, PinOff } from 'lucide-react';

/**
 * 统一「置顶/取消置顶」切换组件，供任务/配置/提示词三页面的记录列表标题复用。
 * - 未置顶：PinOff 灰色；已置顶：Pin 金色实心，点击以旋转+缩放动画切换。
 * - 动画通过 button 上的 key 变化触发重挂载来播放（与任务页 verify-pop 同一模式）。
 * - tooltip 与 aria-label 遵循项目统一格式「按钮名称 — 用途说明」/「按钮名称：用途说明」。
 * - T09299：可选 disabled 用于请求进行中防连点（分组下拉选择器复用），默认不禁用，既有调用方行为不变。
 */
interface PinToggleProps {
  readonly pinned: boolean;
  readonly onToggle: () => void;
  /** T09299：请求进行中禁用，避免连点产生冗余请求或状态错乱 */
  readonly disabled?: boolean;
}

export function PinToggle({ pinned, onToggle, disabled = false }: PinToggleProps) {
  return (
    <>
      <style>{`@keyframes pin-pop { 0% { transform: rotate(-180deg) scale(0.4); opacity: 0; } 60% { transform: rotate(0) scale(1.3); } 100% { transform: rotate(0) scale(1); opacity: 1; } }`}</style>
      <button
        key={pinned ? 'pin-on' : 'pin-off'}
        type="button"
        disabled={disabled}
        aria-busy={disabled || undefined}
        // 防止点击冒泡到祖先可点击容器（如提示词标题展开按钮），置顶与展开互不干扰
        onClick={(e) => { e.stopPropagation(); if (disabled) return; onToggle(); }}
        title={pinned ? '取消置顶 — 取消固定，恢复原有排序' : '置顶 — 将该记录固定到列表顶部'}
        aria-label={pinned ? '取消置顶：取消固定该记录' : '置顶：将该记录固定到列表顶部'}
        style={{
          fontSize: 'var(--fs-s)',
          display: 'inline-flex',
          alignItems: 'center',
          padding: '2px',
          cursor: disabled ? 'progress' : 'pointer',
          border: 'none',
          background: 'transparent',
          color: pinned ? 'var(--warn)' : 'var(--text-muted)',
          opacity: disabled ? 0.6 : 1,
          animation: 'pin-pop 0.35s ease',
          flexShrink: 0,
        }}
      >
        {pinned ? <Pin size={13} fill="currentColor" /> : <PinOff size={13} />}
      </button>
    </>
  );
}