/**
 * T06485（十一期 M2.5 / PRD §4.13 L-07、AC-42）：测试事件订阅——300ms 防抖局部刷新。
 *
 * 后端 `ChangeBus` 只把事件名作为 SSE kind 推送（`test:drafts` 等）；测试四页与 scope 下拉
 * 订阅统一事件名集合，按防抖窗口合并连续事件，避免 run 高频回写造成请求风暴。
 */
import { useEffect, useRef } from 'react';
import { api } from '../api/client';

export const TEST_EVENT_KINDS = [
  'test:maps',
  'test:drafts',
  'test:runs',
  'test:issues',
  'test:archive',
  'test:scenarios',
  'test:reports',
] as const;

export function useTestRefresh(onRefresh: () => void, opts: { delayMs?: number; kinds?: readonly string[] } = {}): void {
  const ref = useRef(onRefresh);
  ref.current = onRefresh;
  const delay = opts.delayMs ?? 300;
  const kindsKey = (opts.kinds ?? TEST_EVENT_KINDS).join(',');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const allowed = new Set(kindsKey.split(','));
    const stop = api.openChangeStream((kind) => {
      if (!allowed.has(kind)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = undefined; ref.current(); }, delay);
    });
    return () => { stop(); if (timer) clearTimeout(timer); };
  }, [delay, kindsKey]);
}
