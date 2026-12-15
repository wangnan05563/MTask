import type { ButtonHTMLAttributes } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Loader2 } from 'lucide-react';
import { Tooltip } from '../../ui/components/Tooltip';
import './testIconButton.css';

export type TestIconButtonVariant = 'secondary' | 'primary' | 'success' | 'warning' | 'danger' | 'ghost';

interface TestIconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  readonly icon: LucideIcon;
  /** 按钮名称，≤12 字 */
  readonly label: string;
  /** 功能说明，hover/focus 时与名称一起显示 */
  readonly hint: string;
  /**
   * T08886：图标右侧的功能简称（2~4 字）。
   * 地图工具条里同款纯图标按钮过多（尤其三个 Download 导出按钮），仅靠 Tooltip 无法在点击前分辨；
   * 传了 text 的按钮改为「图标 + 简称」自适应宽度，未传则维持纯图标尺寸。
   */
  readonly text?: string;
  readonly loading?: boolean;
  readonly variant?: TestIconButtonVariant;
}

/**
 * T08744：测试模块四页统一图标按钮。
 * 文字默认不渲染；名称 + 功能说明只通过 Tooltip 与 aria-label 暴露，点击由 CSS :active 缩放反馈。
 */
export function TestIconButton({
  icon: Icon,
  label,
  hint,
  text,
  loading = false,
  variant = 'secondary',
  className,
  disabled,
  type = 'button',
  ...rest
}: TestIconButtonProps) {
  const tip = `${label}：${hint}`;
  return (
    <Tooltip content={tip} delay={180} portal className={className}>
      <button
        {...rest}
        type={type}
        className="mt-test-icon-btn"
        data-t08744="icon-button"
        data-icon-label={label}
        data-with-text={text ? 'true' : undefined}
        data-variant={variant}
        aria-label={tip}
        title={tip}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
      >
        {loading
          ? <Loader2 size={16} className="aispin" aria-hidden="true" />
          : <Icon size={16} strokeWidth={1.9} aria-hidden="true" />}
        {text ? <span className="mt-test-icon-btn__text" aria-hidden="true">{text}</span> : null}
      </button>
    </Tooltip>
  );
}
