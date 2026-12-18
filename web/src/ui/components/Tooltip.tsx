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
  const bubbleRef = useRef<HTMLSpanElement>(null);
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
      const effectiveMaxWidth = Math.max(1, Math.min(maxWidth, window.innerWidth - 24));
      const clampLeft = (value: number) => Math.min(
        Math.max(value, 12 + effectiveMaxWidth / 2),
        Math.max(12 + effectiveMaxWidth / 2, window.innerWidth - 12 - effectiveMaxWidth / 2),
      );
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

  // T09078：已知气泡 maxWidth 只能按单行高度估算；标题全量文本是多行气泡，触发元素位于视口下半部时
  // 仅靠上面的 52px 阈值会在底部溢出。这里在气泡真正挂载后按实测宽高二次校正：
  // 水平按实际宽度夹在视口内（含 padding，content-box 下比 maxWidth 宽 16px）；
  // 垂直溢出时优先翻到触发元素另一侧，另一侧也放不下则整体夹回视口内，保证全量文本不被视口截掉。
  useLayoutEffect(() => {
    if (!portal || !isOpen || !coords) return;
    const trigger = triggerRef.current;
    const bubble = bubbleRef.current;
    if (!trigger || !bubble) return;
    const tr = trigger.getBoundingClientRect();
    const br = bubble.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 8;
    const edge = 12;
    let { left, top, transform } = coords;
    let changed = false;
    if (transform === 'translate(-50%, 0)' || transform === 'translate(-50%, -100%)') {
      const half = br.width / 2;
      const minCenter = edge + half;
      const maxCenter = vw - edge - half;
      const clampedCenter = Math.min(Math.max(left, minCenter), Math.max(minCenter, maxCenter));
      if (Math.abs(clampedCenter - left) > 0.5) {
        left = clampedCenter;
        changed = true;
      }
      if (transform === 'translate(-50%, 0)' && br.bottom > vh - edge) {
        const flippedTop = tr.top - gap - br.height;
        if (flippedTop >= edge) {
          top = tr.top - gap;
          transform = 'translate(-50%, -100%)';
        } else {
          top = Math.max(edge, vh - edge - br.height);
        }
      } else if (transform === 'translate(-50%, -100%)' && br.top < edge) {
        const flippedBottom = tr.bottom + gap + br.height;
        if (flippedBottom <= vh - edge) {
          top = tr.bottom + gap;
          transform = 'translate(-50%, 0)';
        } else {
          // 翻到下方也放不下：切换到 top 锚点后整体夹回视口，不能保留 -100% 位移导致气泡跑出屏幕。
          transform = 'translate(-50%, 0)';
          top = Math.max(edge, Math.min(vh - edge - br.height, tr.bottom + gap));
        }
      }
      if (Math.abs(top - coords.top) > 0.5 || transform !== coords.transform) changed = true;
    }
    if (changed) setCoords({ left, top, transform });
  }, [coords, isOpen, portal, placement, maxWidth, content]);

  // aria-describedby 必须落到真正可聚焦的子元素上；wrapper span 通常不可聚焦，挂在这里读屏无效。
  const describedBy = isOpen ? tooltipId : undefined;
  useEffect(() => {
    if (!isOpen) return;
    const root = triggerRef.current;
    if (!root) return;
    const focusable = root.querySelector<HTMLElement>('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if (!focusable) return;
    const prev = focusable.getAttribute('aria-describedby');
    if (prev && prev.split(/\s+/).includes(tooltipId)) return;
    focusable.setAttribute('aria-describedby', [prev, tooltipId].filter(Boolean).join(' '));
    return () => {
      if (prev === null) focusable.removeAttribute('aria-describedby');
      else focusable.setAttribute('aria-describedby', prev);
    };
  }, [isOpen, tooltipId]);

  let triggerNode = children;
  if (isValidElement(children)) {
    const child = children as ReactElement<{ 'aria-describedby'?: string }>;
    const existing = child.props['aria-describedby'];
    triggerNode = cloneElement(child, {
      'aria-describedby': [existing, describedBy].filter(Boolean).join(' ') || undefined,
    });
  }

  const responsiveMaxWidth = `min(${maxWidth}px, calc(100vw - 24px))`;
  const bubble = isOpen && (!portal || coords) ? (
    <span
      ref={bubbleRef}
      className="mt-tooltip__bubble"
      id={tooltipId}
      role="tooltip"
      style={portal && coords
        ? { position: 'fixed', left: coords.left, top: coords.top, transform: coords.transform, maxWidth: responsiveMaxWidth }
        : { maxWidth: responsiveMaxWidth }}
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
