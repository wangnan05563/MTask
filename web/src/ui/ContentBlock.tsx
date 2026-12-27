/**
 * T09291（按 T09289 规范）：语义内容区块。
 * 类型通过 data-content-type 切换 --mt-component-content-block-* 令牌，
 * 统一提供左侧竖条、类型边框/底色、24px 图标底与标题行；
 * 内层正文与操作区不直接写任何 hex 色值。
 */
import { createElement, type CSSProperties, type ReactNode } from 'react';

export type ContentBlockType = 'detail' | 'result' | 'error' | 'warn' | 'running' | 'neutral' | 'ai';

type ContentBlockProps = Readonly<{
  type: ContentBlockType;
  icon?: ReactNode;
  title?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  as?: 'div' | 'section' | 'article' | 'aside';
  className?: string;
  style?: CSSProperties;
  role?: string;
  ariaLive?: 'polite' | 'assertive' | 'off';
  extraAttrs?: Record<string, string>;
}>;

export function ContentBlock({
  type,
  icon,
  title,
  actions,
  children,
  as = 'div',
  className,
  style,
  role,
  ariaLive,
  extraAttrs,
}: ContentBlockProps) {
  const hasHeader = Boolean(icon || title || actions);
  const props: Record<string, unknown> = {
    'data-content-type': type,
    className: ['mt-content-block', className].filter(Boolean).join(' '),
    style,
  };
  if (role) props.role = role;
  if (ariaLive) props['aria-live'] = ariaLive;
  if (extraAttrs) Object.assign(props, extraAttrs);

  const header = hasHeader
    ? createElement(
        'div',
        { className: 'mt-content-block__header', key: 'header' },
        icon ? createElement('span', { className: 'mt-content-block__icon', 'aria-hidden': true, key: 'icon' }, icon) : null,
        title ? createElement('span', { className: 'mt-content-block__title', key: 'title' }, title) : null,
        actions ? createElement('span', { className: 'mt-content-block__actions', key: 'actions' }, actions) : null,
      )
    : null;

  const body = children !== undefined && children !== null
    ? createElement('div', { className: 'mt-content-block__body', key: 'body' }, children)
    : null;

  return createElement(as, props, header, body);
}