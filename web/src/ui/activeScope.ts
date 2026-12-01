/**
 * T06480（M2.2）：项目/产品双维度作用域单源（PRD §4.11.1、FR-SCOPE-01、AC-34）。
 *
 * - `localStorage` 键 `mtask.activeScope.v1` 持久化 dimension / lastProjectId / lastProductKey；
 * - 同一时刻仅一个维度生效；另一维度选择保留但不可见；
 * - 深链 `?dimension=product&productKey=` 只覆盖本次打开，不写回持久化（见 readScopeOverride）。
 */
import { useCallback, useEffect, useState } from 'react';

export type ScopeDimension = 'project' | 'product';

export interface ActiveScope {
  dimension: ScopeDimension;
  lastProjectId: string;
  lastProductKey: string;
}

export const ACTIVE_SCOPE_KEY = 'mtask.activeScope.v1';
export const ACTIVE_SCOPE_EVENT = 'mtaskActiveScope';

const EMPTY: ActiveScope = { dimension: 'project', lastProjectId: '', lastProductKey: '' };

/** 深链覆盖仅本次会话有效：不进 localStorage，任何显式写入（顶栏选择/维度切换）即失效。 */
let sessionOverride: ActiveScope | null = null;

function normalize(raw: unknown): ActiveScope {
  const o = (raw ?? {}) as Partial<ActiveScope>;
  return {
    dimension: o.dimension === 'product' ? 'product' : 'project',
    lastProjectId: typeof o.lastProjectId === 'string' ? o.lastProjectId : '',
    lastProductKey: typeof o.lastProductKey === 'string' ? o.lastProductKey : '',
  };
}

function readPersisted(): ActiveScope {
  try {
    return normalize(JSON.parse(localStorage.getItem(ACTIVE_SCOPE_KEY) ?? '{}'));
  } catch {
    return { ...EMPTY };
  }
}

export function readActiveScope(): ActiveScope {
  return sessionOverride ? { ...sessionOverride } : readPersisted();
}

/** 深链覆盖只读：优先 URL 的 dimension/productKey/projectId，不落地；非法值忽略。 */
export function readScopeOverride(): Partial<ActiveScope> | null {
  try {
    const q = new URLSearchParams(location.search);
    const dimension = q.get('dimension');
    if (dimension !== 'project' && dimension !== 'product') return null;
    return {
      dimension,
      lastProjectId: q.get('projectId') ?? '',
      lastProductKey: q.get('productKey') ?? '',
    };
  } catch {
    return null;
  }
}

/** 应用一次深链覆盖（仅内存）；返回是否生效。 */
export function applyScopeOverride(): boolean {
  const o = readScopeOverride();
  if (!o) return false;
  sessionOverride = normalize({ ...readPersisted(), ...o });
  globalThis.dispatchEvent(new CustomEvent(ACTIVE_SCOPE_EVENT, { detail: sessionOverride }));
  return true;
}

export function hasScopeOverride(): boolean {
  return sessionOverride !== null;
}

export function writeActiveScope(next: ActiveScope): void {
  sessionOverride = null;
  try { localStorage.setItem(ACTIVE_SCOPE_KEY, JSON.stringify(next)); } catch { /* 隐私模式忽略 */ }
  globalThis.dispatchEvent(new CustomEvent(ACTIVE_SCOPE_EVENT, { detail: next }));
}

export function setScopeDimension(dimension: ScopeDimension): ActiveScope {
  const next = { ...readActiveScope(), dimension };
  writeActiveScope(next);
  return next;
}

export function setScopeProject(projectId: string): ActiveScope {
  const next = { ...readActiveScope(), lastProjectId: projectId };
  writeActiveScope(next);
  return next;
}

export function setScopeProduct(productKey: string): ActiveScope {
  const next = { ...readActiveScope(), lastProductKey: productKey };
  writeActiveScope(next);
  return next;
}

/** 离开测试 group 强制回项目维度（保留 lastProjectId），返回是否发生收敛。 */
export function collapseToProjectDimension(): boolean {
  const cur = readActiveScope();
  if (cur.dimension !== 'product') return false;
  writeActiveScope({ ...cur, dimension: 'project' });
  return true;
}

export function useActiveScope(): [ActiveScope, (next: ActiveScope) => void] {
  const [scope, setScope] = useState<ActiveScope>(() => readActiveScope());
  useEffect(() => {
    const onChange = (e: Event) => setScope(normalize((e as CustomEvent).detail));
    const onStorage = () => setScope(readActiveScope());
    globalThis.addEventListener(ACTIVE_SCOPE_EVENT, onChange);
    globalThis.addEventListener('storage', onStorage);
    return () => {
      globalThis.removeEventListener(ACTIVE_SCOPE_EVENT, onChange);
      globalThis.removeEventListener('storage', onStorage);
    };
  }, []);
  const update = useCallback((next: ActiveScope) => { writeActiveScope(next); }, []);
  return [scope, update];
}

/** 当前生效作用域参数（给测试页请求用）：产品维度传 productKey，项目维度传 projectId。 */
export function scopeQuery(scope: ActiveScope, testType: 'ui' | 'performance' = 'ui'): string {
  const p = new URLSearchParams({ dimension: scope.dimension, testType });
  if (scope.dimension === 'product') p.set('productKey', scope.lastProductKey);
  else p.set('projectId', scope.lastProjectId);
  return p.toString();
}
