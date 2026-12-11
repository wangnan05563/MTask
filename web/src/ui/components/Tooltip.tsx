/**
 * T06326：Design System Tooltip 原语。
 * 悬浮/聚焦延迟展示，Esc 关闭；内容只做说明，不承载交互。
 */
import { cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { createPortal } from 'react-dom';

export type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

export interface TooltipProps {
  readonly content: ReactNode;
  readonly children: ReactNode;
  readonly placement?: TooltipPlacement;
  readonly delay?: number;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly className?: string;
  readonly maxWidth?: number;
  /** 悬浮层挂到 body，避免被工具栏/卡片的 overflow 或 stacking context 裁剪 */
  readonly portal?: boolean;
}

export function Tooltip({
  content,
  children,
  placement = 'top',
  delay = 300,
  open,
  onOpenChange,
  className,
  maxWidth = 280,
  portal = false,
}: TooltipProps) {
  const autoId = useId();
  const tooltipId = `mt-tooltip-${autoId}`;
  const triggerRef = useRef<HTMLSpanElement>(null);
  const [coords, setCoords] = useState<{ left: number; top: number; transform: string } | null>(null);
  const showTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);
  const [innerOpen, setInnerOpen] = useState(false);
  const isOpen = open ?? innerOpen;

  const clearTimers = () => {
    if (showTimer.current !== null) window.clearTimeout(showTimer.current);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    showTimer.current = null;
    hideTimer.current = null;
  };

  const show = () => {
    clearTimers();
    showTimer.current = window.setTimeout(() => setInnerOpen(true), delay);
  };
  const hide = () => {
    clearTimers();
    hideTimer.current = window.setTimeout(() => setInnerOpen(false), 80);
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // controlled 模式不能只改内部 state，否则 isOpen = open ?? innerOpen 仍为 true。
      if (open === undefined) setInnerOpen(false);
      onOpenChange?.(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, open, onOpenChange]);

  useEffect(() => clearTimers, []);

  // T08744：portal 模式用 fixed 定位，脱离父级 overflow/层叠上下文，避免图标工具条的 Tooltip 被卡片裁剪。
  useLayoutEffect(() => {
    if (!portal || !isOpen || !triggerRef.current) { setCoords(null); return; }
    const update = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const gap = 8;
      let side = placement;
      if (side === 'top' && rect.top < 52) side = 'bottom';
      if (side === 'bottom' && rect.bottom > window.innerHeight - 52) side = 'top';
      const clampLeft = (value: number) => Math.min(Math.max(value, 12 + maxWidth / 2), window.innerWidth - 12 - maxWidth / 2);
      const left = side === 'left' ? rect.left - gap : side === 'right' ? rect.right + gap : clampLeft(rect.left + rect.width / 2);
      const top = side === 'top' ? rect.top - gap : side === 'bottom' ? rect.bottom + gap : rect.top + rect.height / 2;
      const transform = side === 'top' ? 'translate(-50%, -100%)'
        : side === 'bottom' ? 'translate(-50%, 0)'
          : side === 'left' ? 'translate(-100%, -50%)' : 'translate(0, -50%)';
      setCoords({ left, top, transform });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [portal, isOpen, placement, maxWidth]);

  // aria-describedby 必须落到真正可聚焦的子元素上；wrapper span 通常不可聚焦，挂在这里读屏无效。
  const describedBy = isOpen ? tooltipId : undefined;
  let triggerNode = children;
  if (isValidElement(children)) {
    const child = children as ReactElement<{ 'aria-describedby'?: string }>;
    const existing = child.props['aria-describedby'];
    triggerNode = cloneElement(child, {
      'aria-describedby': [existing, describedBy].filter(Boolean).join(' ') || undefined,
    });
  }

  const bubble = isOpen && (!portal || coords) ? (
    <span
      className="mt-tooltip__bubble"
      id={tooltipId}
      role="tooltip"
      style={portal && coords
        ? { position: 'fixed', left: coords.left, top: coords.top, transform: coords.transform, maxWidth }
        : { maxWidth }}
    >
      {content}
    </span>
  ) : null;

  return (
    <span
      ref={triggerRef}
      className={['mt-tooltip', className].filter(Boolean).join(' ')}
      data-placement={placement}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocusCapture={show}
      onBlurCapture={hide}
    >
      <span className="mt-tooltip__trigger">{triggerNode}</span>
      {portal ? (bubble ? createPortal(bubble, document.body) : null) : bubble}
    </span>
  );
}
