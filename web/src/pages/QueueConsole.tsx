import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Terminal } from 'lucide-react';
import type { QueueJob } from '../api/client';
import { streamEvents } from '../api/sse';
import { jobElapsedMs } from './queueMetrics';
import { fmtElapsed } from '../ui/runStatus';

/**
 * T07003：队列执行控制台。
 *
 * 默认收起；展开后按 job 订阅服务端 SSE。CodeBuddy 网关任务会收到真实 streaming 片段，
 * 其他工具至少收到 queued/connecting/waiting 的阶段变化，不伪造不存在的日志。
 */
const PHASE_LABEL: Record<string, string> = {
  queued: '排队中',
  connecting: '正在连接工具',
  waiting: '已受理，等待输出',
  success: '已完成',
  failed: '执行失败',
  timeout: '执行超时',
};

type Snapshot = {
  status?: string;
  phase?: string;
  text?: string;
  error?: string | null;
};

interface QueueConsoleProps {
  readonly jobs: QueueJob[];
  readonly now: number;
}

function jobLabel(job: QueueJob): string {
  return job.task_no || job.task_title || job.id.slice(0, 8);
}

export function QueueConsole({ jobs, now }: QueueConsoleProps) {
  const active = jobs.filter((j) => j.status === 'sending');
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [text, setText] = useState('');
  const [phase, setPhase] = useState('');
  const [error, setError] = useState('');
  const [live, setLive] = useState(false);
  const [follow, setFollow] = useState(true);
  const preRef = useRef<HTMLPreElement | null>(null);
  const activeKey = active.map((j) => j.id).join(',');

  useEffect(() => {
    if (active.length === 0) {
      setOpen(false);
      return;
    }
    if (!selectedId || !active.some((j) => j.id === selectedId)) setSelectedId(active[0].id);
    // activeKey 已覆盖 id 集合；active 每次轮询都是新数组，不能直接进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, selectedId]);

  useEffect(() => {
    if (!open || !selectedId) return undefined;
    const ac = new AbortController();
    setText('');
    setPhase('');
    setError('');
    setFollow(true);
    setLive(true);
    void streamEvents(`/queues/jobs/${selectedId}/stream`, {}, (name, payload) => {
      const p = (payload ?? {}) as Snapshot;
      if (name === 'snapshot') {
        setText(p.text ?? '');
        setPhase(p.phase ?? '');
        setError(p.error ?? '');
      } else if (name === 'done') {
        setText(p.text ?? '');
        setPhase(p.status ?? 'done');
        setLive(false);
      } else if (name === 'error') {
        setError(p.error ?? '控制台流异常');
        setLive(false);
      }
    }, ac.signal).catch((e: unknown) => {
      if (!ac.signal.aborted) {
        setError(e instanceof Error ? e.message : String(e));
        setLive(false);
      }
    });
    return () => ac.abort();
  }, [open, selectedId]);

  useEffect(() => {
    const el = preRef.current;
    if (el && open && follow) el.scrollTop = el.scrollHeight;
  }, [text, open, follow]);

  // 用户向上翻看历史时暂停自动跟随；回到底部后恢复，避免每次增量都把视口拽走。
  const onScroll = () => {
    const el = preRef.current;
    if (!el) return;
    setFollow(el.scrollTop + el.clientHeight >= el.scrollHeight - 12);
  };

  const scrollToBottom = () => {
    const el = preRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setFollow(true);
  };

  if (active.length === 0) return null;
  const selected = active.find((j) => j.id === selectedId) ?? active[0];
  const elapsed = jobElapsedMs(selected, now);

  return (
    <section data-t07003="queue-console" style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card-bg)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', flexWrap: 'wrap' }}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="queue-console-body"
          onClick={() => setOpen((v) => !v)}
          style={{
            display: 'flex', alignItems: 'center', gap: 6, border: 0, background: 'transparent',
            color: 'var(--text)', cursor: 'pointer', padding: 0, font: 'inherit', fontWeight: 600,
          }}
        >
          <Terminal size={15} aria-hidden="true" />
          运行控制台
          {live && <span aria-label="实时输出中" style={{ width: 7, height: 7, borderRadius: 999, background: 'var(--success)' }} />}
          {open ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
        </button>
        {active.length > 1 ? (
          <select
            aria-label="选择要查看的任务项"
            value={selected.id}
            onChange={(e) => setSelectedId(e.target.value)}
            style={{ maxWidth: 240, fontSize: 'var(--fs-xs)', padding: '2px 6px' }}
          >
            {active.map((j) => <option key={j.id} value={j.id}>{jobLabel(j)} · {j.status}</option>)}
          </select>
        ) : (
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{jobLabel(selected)}</span>
        )}
        <span style={{ marginLeft: 'auto', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          {PHASE_LABEL[phase] ?? phase ?? '等待输出'} · {elapsed == null ? '—' : `${fmtElapsed(elapsed)}…`}
        </span>
      </div>
      {open && (
        <div id="queue-console-body" style={{ position: 'relative', borderTop: '1px solid var(--border)' }}>
          <pre
            ref={preRef}
            onScroll={onScroll}
            data-t07003-follow={follow ? 'live' : 'paused'}
            style={{
              margin: 0, padding: '10px 12px', maxHeight: 220, overflow: 'auto',
              background: 'var(--code-bg)', color: 'var(--text)', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
              fontSize: 12, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            }}
          >
            {error ? `[error] ${error}` : (text || '等待工具输出…')}
          </pre>
          {!follow && (
            <button
              type="button"
              onClick={scrollToBottom}
              title="回到底部 — 恢复自动跟随最新输出"
              aria-label="回到底部并恢复自动跟随"
              style={{
                position: 'absolute', right: 12, bottom: 10, border: '1px solid var(--border-strong)',
                borderRadius: 999, background: 'var(--card-bg)', color: 'var(--text)', cursor: 'pointer',
                fontSize: 'var(--fs-xs)', padding: '3px 10px', boxShadow: '0 2px 8px rgba(0,0,0,.16)',
              }}
            >
              回到底部
            </button>
          )}
        </div>
      )}
    </section>
  );
}
