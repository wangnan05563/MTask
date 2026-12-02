/**
 * T06959（T06393 补漏）：测试组共享 UI/性能类型状态。
 * 四页共用同一持久化 key，切换后所有测试页读取同一 testType；深链仍以链接参数为准。
 */
import { useSyncExternalStore } from 'react';

export type TestType = 'ui' | 'performance';

const KEY = 'mtask.testType';
const listeners = new Set<() => void>();

function readInitial(): TestType {
  try {
    return localStorage.getItem(KEY) === 'performance' ? 'performance' : 'ui';
  } catch {
    return 'ui';
  }
}

let current: TestType = readInitial();

export function getTestType(): TestType {
  return current;
}

export function setTestType(next: TestType): void {
  const normalized: TestType = next === 'performance' ? 'performance' : 'ui';
  if (normalized === current) return;
  current = normalized;
  try { localStorage.setItem(KEY, normalized); } catch { /* localStorage 不可用时仅本会话生效 */ }
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTestType(): readonly [TestType, (next: TestType) => void] {
  const value = useSyncExternalStore(subscribe, getTestType, getTestType);
  return [value, setTestType] as const;
}
