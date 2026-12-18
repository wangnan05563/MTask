/**
 * T09170：「需求和提示词」页面回车保存的共用键盘/校验逻辑。
 * - 标题（单行）：Enter 保存（IME 组合确认与 Alt 组合键除外）。
 * - 内容（多行）：普通 Enter 保持换行；Ctrl/Cmd+Enter 保存。
 * 把纯逻辑放在这里，页面只负责绑定事件与提交，便于单元门禁验证。
 */
export type EnterSaveField = 'title' | 'content';

export interface EnterSaveKeyEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
  preventDefault?: () => void;
}

export const EMPTY_TITLE_ERROR = '标题不能为空，未保存';

export function isImeComposing(e: EnterSaveKeyEvent): boolean {
  return Boolean(
    e.nativeEvent?.isComposing
    || e.isComposing
    || e.keyCode === 229
    || e.nativeEvent?.keyCode === 229,
  );
}

/** 判断当前按键是否应触发保存；不修改事件，纯函数便于测试。 */
export function shouldSaveOnEnter(field: EnterSaveField, e: EnterSaveKeyEvent): boolean {
  if (e.key !== 'Enter' || e.altKey || isImeComposing(e)) return false;
  if (field === 'title') return true;
  return Boolean(e.ctrlKey || e.metaKey);
}

/**
 * React onKeyDown 适配：命中保存快捷键时 preventDefault 后调用 onSave。
 * 返回 true 表示已命中并阻止默认行为（textarea 普通 Enter 返回 false，保留换行）。
 */
export function handleEnterSaveKey(
  field: EnterSaveField,
  e: EnterSaveKeyEvent,
  onSave: () => void,
): boolean {
  if (!shouldSaveOnEnter(field, e)) return false;
  e.preventDefault?.();
  onSave();
  return true;
}

export interface DraftSaveSnapshot {
  readonly title: string;
  readonly content: string;
  readonly categoryId?: string | null;
}

export interface DraftOriginalSnapshot {
  readonly title: string;
  readonly content: string;
  readonly category_id?: string | null;
}

export interface DraftSavePayload {
  title: string;
  content?: string;
  categoryId?: string;
}

export type DraftSaveValidation =
  | { ok: true; title: string; payload: DraftSavePayload }
  | { ok: false; error: string };

/**
 * 校验草稿并生成 PATCH 载荷：
 * - 标题为空：返回校验错误，不调用保存接口；
 * - 标题回车只改标题时：payload 仅含 title，不重复提交未变化的 content/categoryId；
 * - 内容或分类有修改时按需携带对应字段。
 */
export function buildDraftSavePayload(
  draft: DraftSaveSnapshot | undefined | null,
  original: DraftOriginalSnapshot,
): DraftSaveValidation {
  const title = (draft?.title ?? '').trim();
  if (!title) return { ok: false, error: EMPTY_TITLE_ERROR };
  const payload: DraftSavePayload = { title };
  if (draft && draft.content !== original.content) payload.content = draft.content;
  const originalCategory = original.category_id ?? undefined;
  if (draft && typeof draft.categoryId === 'string' && draft.categoryId !== originalCategory) {
    payload.categoryId = draft.categoryId;
  }
  return { ok: true, title, payload };
}