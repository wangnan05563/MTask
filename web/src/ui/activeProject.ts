/**
 * T06329 全局项目/工作区上下文。
 *
 * 存储键沿用 `tasks.activeProject`，避免升级后丢失用户原有选择：
 * - 空串 = 全部项目（显式视图，不再偷偷回退到首个项目）
 * - 项目 id = 单项目作用域
 *
 * 顶层顶栏切换器与任务、计划、通用需求、队列等页面共用同一份值。
 */
import { useCallback, useLayoutEffect, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import { useSessionState } from './session';
import { useProjectListPhase } from './projectList';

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
export function resolveWorkspaceProject(
  globalProject: string,
  projects?: readonly { id: string }[],
  projectsReady?: boolean,
): string {
  if (!globalProject) return '';
  // M4：projectsReady 用来区分「列表仍在加载」与「列表确实为空」；未显式传入时沿用旧的“有数据即校验”口径。
  const ready = projectsReady ?? Boolean(projects && projects.length > 0);
  if (ready && projects && !projects.some((p) => p.id === globalProject)) return '';
  return globalProject;
}

/** 判断卡片里的项目 id 是否仍有效；列表未加载完（空数组）时先不判死，避免首帧误清空。 */
export function isWorkspaceProjectValid(
  projectId: string,
  projects?: readonly { id: string }[],
  projectsReady?: boolean,
): boolean {
  if (!projectId) return true;
  const ready = projectsReady ?? Boolean(projects && projects.length > 0);
  if (!ready) return true;
  return projects ? projects.some((p) => p.id === projectId) : true;
}

/** 多选范围的逐项有效性校验。 */
export function areWorkspaceProjectsValid(
  ids: readonly string[],
  projects?: readonly { id: string }[],
  projectsReady?: boolean,
): boolean {
  const ready = projectsReady ?? Boolean(projects && projects.length > 0);
  if (!ready) return true;
  return ids.every((id) => isWorkspaceProjectValid(id, projects, ready));
}

/**
 * T06770「能力卡片目标项目」：默认等于顶栏当前工作区，顶栏切换后自动跟随。
 *
 * 为什么用 layout effect：useSessionState 会先从 sessionStorage 水合旧值；若等到普通 effect 再纠正，
 * 首帧会先闪一下旧项目（验收明确要求「无视觉闪烁」）。layout effect 在浏览器绘制前回写，
 * 首个可见帧就是当前工作区。
 *
 * 卡片内 onChange 仍只写回本卡片的会话键，不反向改顶栏——顶栏是用户显式选择的全局上下文。
 * 另把「上次同步的工作区」写入会话键：卡片内手动选择在同一个工作区周期内要保留，
 * 只有顶栏真正切换时才重新跟随；否则关闭/重挂面板会把用户选择误清掉。
 */
export function useWorkspaceProject(
  key: string,
  projects?: readonly { id: string }[],
  preferredProjectId?: string,
): readonly [string, Dispatch<SetStateAction<string>>] {
  const [value, setValue] = useSessionState<string>(key, preferredProjectId ?? '');
  const [syncedWorkspace, setSyncedWorkspace] = useSessionState<string | null>(`${key}.workspace`, null);
  const [globalProject] = useActiveProject();
  // M4：phase=ready 才把空列表当成“确实没有项目”；加载中/失败仍先保留旧值，避免首帧闪空。
  const projectsReady = useProjectListPhase() === 'ready';
  const target = resolveWorkspaceProject(globalProject, projects, projectsReady);
  const preferred = resolveWorkspaceProject(preferredProjectId ?? '', projects, projectsReady);

  useLayoutEffect(() => {
    // 同一工作区且当前值仍有效：保留用户/显式传入的卡片选择，不再被全局值覆盖
    if (syncedWorkspace === globalProject && isWorkspaceProjectValid(value, projects, projectsReady)) return;
    // 首次挂载若有显式目标（如「已上传 PRD 文档」带入的项目），优先用它；顶栏切换仍跟工作区
    const next = syncedWorkspace === null && preferred ? preferred : target;
    setSyncedWorkspace(globalProject);
    setValue((prev) => (prev === next ? prev : next));
  }, [globalProject, preferred, projects, projectsReady, syncedWorkspace, target, value, setSyncedWorkspace, setValue]);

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
  const [syncedWorkspace, setSyncedWorkspace] = useSessionState<string | null>(`${key}.workspace`, null);
  const [globalProject] = useActiveProject();
  const projectsReady = useProjectListPhase() === 'ready';
  const target = resolveWorkspaceProject(globalProject, projects, projectsReady);

  useLayoutEffect(() => {
    // 同一工作区且旧值仍全部有效时，保留卡片内手动多选；只有顶栏真正切换才恢复到工作区
    if (syncedWorkspace === globalProject && areWorkspaceProjectsValid(value, projects, projectsReady)) return;
    setSyncedWorkspace(globalProject);
    setValue((prev) => {
      const next = target ? [target] : [];
      return prev.length === next.length && prev.every((id, i) => id === next[i]) ? prev : next;
    });
  }, [globalProject, projects, projectsReady, syncedWorkspace, target, value, setSyncedWorkspace, setValue]);

  return [value, setValue] as const;
}

/** 顶栏展示名：空串统一为「全部项目」；项目已删/未加载时给出明确的未知态，而不是冒充全部。 */
export function activeProjectLabel(projectId: string, projects: readonly { id: string; name: string }[]): string {
  if (!projectId) return '全部项目';
  return projects.find((p) => p.id === projectId)?.name ?? '项目已删除';
}
