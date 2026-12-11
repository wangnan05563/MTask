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
  failure: '执行失败',
  timeout: '执行超时',
  aborted: '已中止',
  unknown: '结果未知',
};

/** 与服务端增量协议对齐；text 只在首帧/reset 时给全量，chunk 给增量。 */
type Snapshot = {
  status?: string;
  phase?: string;
  text?: string;
  chunk?: string;
  reset?: boolean;
  error?: string | null;
};

const MAX_CONSOLE_CHARS = 200_000;

function appendText(prev: string, chunk: string): string {
  const next = `${prev}${chunk}`;
  return next.length > MAX_CONSOLE_CHARS ? next.slice(-MAX_CONSOLE_CHARS) : next;
}

function capText(value: string): string {
  return value.length > MAX_CONSOLE_CHARS ? value.slice(-MAX_CONSOLE_CHARS) : value;
}

interface QueueConsoleProps {
  readonly jobs: QueueJob[];
  readonly now: number;
}

function jobLabel(job: QueueJob): string {
  return job.task_no || job.task_title || job.id.slice(0, 8);
}

export function QueueConsole({ jobs, now }: QueueConsoleProps) {
  // 只自动展开有发送中任务的场景；但已选中的任务结束后继续保留，便于回看最终输出。
  const running = jobs.filter((j) => j.status === 'sending');
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [text, setText] = useState('');
  const [phase, setPhase] = useState('');
  const [error, setError] = useState('');
  const [live, setLive] = useState(false);
  const [follow, setFollow] = useState(true);
  const preRef = useRef<HTMLPreElement | null>(null);
  const runningKey = running.map((j) => j.id).join(',');

  useEffect(() => {
    const current = selectedId ? jobs.find((j) => j.id === selectedId) : null;
    if (current) {
      // 收起状态下出现新的发送中任务时，切到新任务；展开状态保留用户正在看的终态输出。
      if (!open && running.length > 0 && current.status !== 'sending') setSelectedId(running[0].id);
      return;
    }
    const next = running[0] ?? jobs[0];
    setSelectedId(next?.id ?? '');
    // runningKey 覆盖正在发送的 id 集合；jobs 每次轮询都是新数组，不能直接进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningKey, jobs, open, selectedId]);

  const selected = jobs.find((j) => j.id === selectedId) ?? running[0] ?? jobs[0] ?? null;
  const selectable = selected && !running.some((j) => j.id === selected.id)
    ? [selected, ...running]
    : running;

  useEffect(() => {
    if (!open || !selected?.id) return undefined;
    const jobId = selected.id;
    const ac = new AbortController();
    let sawDone = false;
    setText('');
    setPhase('');
    setError('');
    setFollow(true);
    setLive(selected.status === 'sending');
    void streamEvents(`/queues/jobs/${jobId}/stream`, {}, (name, payload) => {
      if (ac.signal.aborted) return;
      const p = (payload ?? {}) as Snapshot;
      if (name === 'snapshot') {
        setPhase(p.phase ?? '');
        setError(p.error ?? '');
        if (p.reset) setText(capText(p.text ?? p.chunk ?? ''));
        else if (p.text !== undefined) setText(capText(p.text));
        else if (p.chunk) setText((prev) => appendText(prev, p.chunk ?? ''));
      } else if (name === 'done') {
        sawDone = true;
        if (p.text !== undefined) setText(capText(p.text));
        setPhase(p.status ?? 'done');
        setError(p.error ?? '');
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
    }).finally(() => {
      if (ac.signal.aborted) return;
      setLive(false);
      // 服务端/代理正常 EOF 但没有 done：必须复位绿点，否则界面会一直显示“实时输出中”。
      if (!sawDone) setError((prev) => prev || '控制台连接已断开，请刷新后重试');
    });
    return () => ac.abort();
  }, [open, selected?.id]);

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

  if (!selected || (!open && running.length === 0)) return null;
  const elapsed = jobElapsedMs(selected, now);
  const phaseText = PHASE_LABEL[phase] ?? PHASE_LABEL[selected.status] ?? phase ?? '等待输出';

  return (
    <section data-t07003="queue-console" style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card-bg)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', flexWrap: 'wrap' }}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? 'queue-console-body' : undefined}
          onClick={() => setOpen((v) => !v)}
          style={{
            display: 'flex', alignItems: 'center', gap: 6, border: 0, background: 'transparent',
            color: 'var(--text)', cursor: 'pointer', padding: 0, font: 'inherit', fontWeight: 600,
          }}
        >
          <Terminal size={15} aria-hidden="true" />
          运行控制台
          {live && <span role="status" aria-live="polite" aria-label="实时输出中" style={{ width: 7, height: 7, borderRadius: 999, background: 'var(--success)' }} />}
          {open ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
        </button>
        {selectable.length > 1 ? (
          <select
            aria-label="选择要查看的任务项"
            value={selected.id}
            onChange={(e) => setSelectedId(e.target.value)}
            style={{ maxWidth: 240, fontSize: 'var(--fs-xs)', padding: '2px 6px' }}
          >
            {selectable.map((j) => <option key={j.id} value={j.id}>{jobLabel(j)} · {PHASE_LABEL[j.status] ?? j.status}</option>)}
          </select>
        ) : (
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{jobLabel(selected)}</span>
        )}
        <span style={{ marginLeft: 'auto', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          {phaseText} · {elapsed == null ? '—' : `${fmtElapsed(elapsed)}…`}
        </span>
      </div>
      {open && (
        <div id="queue-console-body" style={{ position: 'relative', borderTop: '1px solid var(--border)' }}>
          {error && (
            <div role="alert" style={{ padding: '7px 12px', borderBottom: '1px solid var(--border)', color: 'var(--danger)', fontSize: 'var(--fs-xs)' }}>
              [error] {error}
            </div>
          )}
          <pre
            ref={preRef}
            role="log"
            aria-live="polite"
            aria-atomic="false"
            onScroll={onScroll}
            data-t07003-follow={follow ? 'live' : 'paused'}
            style={{
              margin: 0, padding: '10px 12px', maxHeight: 220, overflow: 'auto',
              background: 'var(--code-bg)', color: 'var(--text)', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
              fontSize: 12, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            }}
          >
            {text || '等待工具输出…'}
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
