/**
 * 任务事件时间线（T01064-FR1.5）：状态流转/回传/验证历史自动记录展示。
 * T01442：从 TasksPage 抽为共享组件——桌面任务行与移动端详情抽屉复用。
 * T09291：接入 neutral 内容区块；失败/完成/进行中事件分别用 error/result/running 语义色。
 */
import { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { api } from '../api/client';
import { ContentBlock, type ContentBlockType } from '../ui/ContentBlock';

function eventType(detail: string): ContentBlockType {
  if (detail.includes('失败')) return 'error';
  if (/完成|通过|成功/.test(detail)) return 'result';
  if (/进行中|处理中|运行中|排队/.test(detail)) return 'running';
  return 'neutral';
}

export function TaskEventTimeline({ taskId }: { readonly taskId: string }) {
  const [events, setEvents] = useState<Array<{ kind: string; detail: string; created_at: string }> | null>(null);
  useEffect(() => {
    let alive = true;
    void api.get<Array<{ kind: string; detail: string; created_at: string }>>(`/events/by-task/${taskId}`)
      .then((d) => { if (alive) setEvents(Array.isArray(d) ? d : []); })
      .catch(() => { if (alive) setEvents([]); });
    return () => { alive = false; };
  }, [taskId]);
  if (!events || events.length === 0) return null;
  return (
    <ContentBlock
      type="neutral"
      icon={<History size={15} />}
      title="时间线 · 事件自动记录"
      style={{ margin: '8px 0 0' }}
    >
      {events.map((ev) => {
        const type = eventType(ev.detail);
        return (
          <div key={`${ev.created_at}|${ev.kind}|${ev.detail}`} data-content-type={type} style={{ display: 'flex', gap: 8, fontSize: 'var(--fs-xs)', alignItems: 'baseline', marginTop: 3 }}>
            <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--mt-component-content-block-bar)', flexShrink: 0, transform: 'translateY(-1px)' }} />
            <span style={{ color: 'var(--mt-component-content-block-fg-muted)', whiteSpace: 'nowrap', flexShrink: 0 }}>{ev.created_at.slice(5, 16).replace('T', ' ')}</span>
            <span style={{ color: 'var(--mt-component-content-block-fg)', overflowWrap: 'anywhere', minWidth: 0 }}>{ev.detail}</span>
          </div>
        );
      })}
    </ContentBlock>
  );
}