/**
 * T06329 全局项目/工作区上下文。
 *
 * 存储键沿用 `tasks.activeProject`，避免升级后丢失用户原有选择：
 * - 空串 = 全部项目（显式视图，不再偷偷回退到首个项目）
 * - 项目 id = 单项目作用域
 *
 * 顶层顶栏切换器与任务、计划、通用需求、队列等页面共用同一份值。
 */
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import { useSessionState } from './session';

export const ACTIVE_PROJECT_KEY = 'tasks.activeProject';
/** 任务页沿用的全部项目哨兵；全局 store 对外仍用空串表示全部，入页时再映射。 */
export const ALL_PROJECTS = '__all__';

const listeners = new Set<() => void>();
let snapshot: string | null = null;

/**
 * T06329 迁移兼容：旧实现用 usePersistentState 写入 JSON 字符串（例如 `"p1"` / `""`），
 * 新 store 直接写裸串。这里同时接受两种格式，并把旧哨兵 `__all__` 统一归一化为空串。
 */
export function normalizeActiveProject(raw: string | null): string {
  if (!raw) return '';
  let value = raw;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'string') value = parsed;
    else if (parsed === null) value = '';
  } catch {
    /* 新格式是裸串，JSON.parse 失败时按原值处理 */
  }
  return value === ALL_PROJECTS ? '' : value;
}

function readStored(): string {
  let storage: Storage | undefined;
  let raw: string | null = null;
  try {
    storage = globalThis.localStorage;
    raw = storage?.getItem(ACTIVE_PROJECT_KEY) ?? null;
  } catch {
    return '';
  }
  const value = normalizeActiveProject(raw);
  // 读到旧 JSON 值时顺手迁移成新格式，避免每次启动重复解析与再次被误判为项目 ID。
  if (storage && raw !== null && raw !== value) {
    try {
      storage.setItem(ACTIVE_PROJECT_KEY, value);
    } catch {
      /* 隐私模式/配额失败不影响本次内存值 */
    }
  }
  return value;
}

function emit(): void {
  for (const fn of listeners) fn();
}

export function getActiveProject(): string {
  if (snapshot === null) snapshot = readStored();
  return snapshot;
}

export function setActiveProject(projectId: string): void {
  const next = projectId === ALL_PROJECTS ? '' : (projectId || '');
  if (next === getActiveProject()) return;
  snapshot = next;
  try {
    globalThis.localStorage?.setItem(ACTIVE_PROJECT_KEY, next);
  } catch {
    /* 隐私模式/存储禁用：仍在本会话内生效 */
  }
  emit();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== ACTIVE_PROJECT_KEY) return;
    snapshot = readStored();
    emit();
  });
}

export function useActiveProject(): readonly [string, (projectId: string) => void] {
  const value = useSyncExternalStore(subscribe, getActiveProject, getActiveProject);
  const update = useCallback((projectId: string) => setActiveProject(projectId), []);
  return [value, update] as const;
}

/** T06770：把顶栏工作区解析成卡片可用的单项目值——空串保持空；项目列表已加载但目标不存在时也按空处理。 */
export function resolveWorkspaceProject(globalProject: string, projects?: readonly { id: string }[]): string {
  if (!globalProject) return '';
  if (projects && projects.length > 0 && !projects.some((p) => p.id === globalProject)) return '';
  return globalProject;
}

/**
 * T06770「能力卡片目标项目」：默认等于顶栏当前工作区，顶栏切换后自动跟随。
 *
 * 为什么用 layout effect：useSessionState 会先从 sessionStorage 水合旧值；若等到普通 effect 再纠正，
 * 首帧会先闪一下旧项目（验收明确要求「无视觉闪烁」）。layout effect 在浏览器绘制前回写，
 * 首个可见帧就是当前工作区。
 *
 * 卡片内 onChange 仍只写回本卡片的会话键，不反向改顶栏——顶栏是用户显式选择的全局上下文。
 */
export function useWorkspaceProject(
  key: string,
  projects?: readonly { id: string }[],
): readonly [string, Dispatch<SetStateAction<string>>] {
  const [value, setValue] = useSessionState<string>(key, '');
  const [globalProject] = useActiveProject();
  const target = resolveWorkspaceProject(globalProject, projects);
  const synced = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (synced.current === target) return;
    synced.current = target;
    setValue((prev) => (prev === target ? prev : target));
  }, [target, setValue]);

  return [value, setValue] as const;
}

/**
 * T06770「能力卡片项目范围」：多选场景（总结汇报、代码评审等）默认/跟随顶栏当前工作区。
 * 顶栏为空（全部项目）时回到空范围，保持「全部项目」既有语义；不保留上一次的单项目脏选择。
 */
export function useWorkspaceProjectIds(
  key: string,
  projects?: readonly { id: string }[],
): readonly [string[], Dispatch<SetStateAction<string[]>>] {
  const [value, setValue] = useSessionState<string[]>(key, []);
  const [globalProject] = useActiveProject();
  const target = resolveWorkspaceProject(globalProject, projects);
  const synced = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (synced.current === target) return;
    synced.current = target;
    setValue((prev) => {
      const next = target ? [target] : [];
      return prev.length === next.length && prev.every((id, i) => id === next[i]) ? prev : next;
    });
  }, [target, setValue]);

  return [value, setValue] as const;
}

/** 顶栏展示名：空串统一为「全部项目」；项目已删/未加载时给出明确的未知态，而不是冒充全部。 */
export function activeProjectLabel(projectId: string, projects: readonly { id: string; name: string }[]): string {
  if (!projectId) return '全部项目';
  return projects.find((p) => p.id === projectId)?.name ?? '项目已删除';
}
