import React, { useEffect, useState } from 'react';
import { Square, RefreshCw } from 'lucide-react';
import { api, type PerfRunningRunView, type PerfRunResultView, type PerfStopReceipt } from '../api/client';
import { PILL } from '../ui/primitives';

/**
 * T06651（PRD §6.4 FR-4.4 / FR-4.5 / AC-13~15）：中止与断流找回条。
 *
 * 中止后最多轮询 15s：确认 aborted 才显示「已中止」；未确认如实显示「状态未知，请刷新核对」。
 * 沙箱未真正启动过时只说“本轮未启动”，不出现“已回收”；回收完成必须有服务端进程证据。
 */

export interface PerfAbortState {
  state: 'confirmed' | 'unknown';
  message: string;
  processMessage: string;
}

/** AC-13/14 前端兜底口径，与服务端 `abortOutcome` 同文案。 */
export function abortOutcomeView(input: {
  confirmed: boolean;
  sandboxStarted: boolean;
  processReclaimed?: boolean;
  processPids?: number[];
  sandboxPort?: number | null;
}): PerfAbortState {
  if (!input.confirmed) {
    return {
      state: 'unknown',
      message: '已发出中止指令，状态未知，请刷新核对。',
      processMessage: input.sandboxStarted
        ? '进程/沙箱：状态未知，未获服务端确认，不可声明回收完成。'
        : '进程/沙箱：本轮未启动，无需回收。',
    };
  }
  if (!input.sandboxStarted) {
    return { state: 'confirmed', message: '已中止。', processMessage: '本轮未启动沙箱、未拉起 SUT，无需回收。' };
  }
  if (input.processReclaimed) {
    const pids = (input.processPids ?? []).filter((p) => Number.isInteger(p) && p > 0);
    const pidText = pids.length ? `进程（pid ${pids.join('、')}）` : '进程';
    const portText = input.sandboxPort ? `与沙箱端口 ${input.sandboxPort}` : '与沙箱';
    return { state: 'confirmed', message: '已中止。', processMessage: `服务端已确认：${pidText}${portText} 已回收。` };
  }
  return { state: 'confirmed', message: '已中止。', processMessage: '进程/沙箱回收未获确认，请刷新核对。' };
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export function PerfRuntimeBar({
  projectId,
  runId = null,
  initialRunning,
  initialAbort = null,
  onRecovered,
}: {
  readonly projectId: string;
  readonly runId?: string | null;
  /** 测试注入；不传时按 projectId 读 `/perf/run/running`。 */
  readonly initialRunning?: PerfRunningRunView | null;
  readonly initialAbort?: PerfAbortState | null;
  readonly onRecovered?: (runId: string | null) => void;
}) {
  const injected = initialRunning !== undefined;
  const [running, setRunning] = useState<PerfRunningRunView | null>(initialRunning ?? null);
  const [abort, setAbort] = useState<PerfAbortState | null>(initialAbort);
  const [busy, setBusy] = useState(false);
  const [recovered, setRecovered] = useState(Boolean(initialRunning));

  useEffect(() => {
    if (injected || !projectId) return;
    let cancelled = false;
    setRecovered(false);
    api.get<{ run: PerfRunningRunView | null }>(`/perf/run/running?projectId=${encodeURIComponent(projectId)}`)
      .then((r) => {
        if (cancelled) return;
        setRunning(r.run);
        setRecovered(Boolean(r.run));
        if (r.run && !runId) onRecovered?.(r.run.runId);
      })
      .catch(() => { if (!cancelled) setRunning(null); });
    return () => { cancelled = true; };
  }, [projectId, runId, injected, onRecovered]);

  const targetRunId = runId || running?.runId || '';
  const targetRunning = runId ? true : Boolean(running);

  async function stop() {
    if (!targetRunId || busy) return;
    setBusy(true);
    setAbort(null);
    try {
      const receipt = await api.post<PerfStopReceipt>('/perf/run/stop', { runId: targetRunId });
      if (receipt.alreadyFinished) {
        setAbort(abortOutcomeView({
          confirmed: true, sandboxStarted: receipt.sandboxStarted,
          processPids: [], processReclaimed: false, sandboxPort: receipt.sandboxPort,
        }));
        setRunning(null);
        return;
      }
      for (let i = 0; i < 15; i += 1) {
        await wait(1000);
        const poll = await api.get<{ run: PerfRunningRunView | null }>(`/perf/run/running?projectId=${encodeURIComponent(projectId)}`);
        if (poll.run?.runId === targetRunId) continue;
        const view = await api.get<PerfRunResultView>(`/perf/run/${encodeURIComponent(targetRunId)}`).catch(() => null);
        const confirmed = view?.run.status === 'aborted';
        setAbort(abortOutcomeView({
          confirmed,
          sandboxStarted: view?.abort.sandboxStarted ?? receipt.sandboxStarted,
          processReclaimed: view?.abort.processReclaimed,
          processPids: view?.abort.processPids,
          sandboxPort: receipt.sandboxPort,
        }));
        setRunning(null);
        return;
      }
      setAbort(abortOutcomeView({
        confirmed: false, sandboxStarted: receipt.sandboxStarted, sandboxPort: receipt.sandboxPort,
      }));
    } catch (e) {
      setAbort({
        state: 'unknown',
        message: '中止请求未成功：' + (e instanceof Error ? e.message : String(e)),
        processMessage: '状态未知，请刷新核对。',
      });
    } finally {
      setBusy(false);
    }
  }

  if (!targetRunning && !running && !abort) {
    return (
      <div data-t06651="runtime-bar" style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        当前没有进行中的压测；开始后此处显示中止与找回状态。
      </div>
    );
  }

  return (
    <div data-t06651="runtime-bar" style={{ marginTop: 8, border: '1px solid var(--border)', borderRadius: 8, padding: '6px 8px', fontSize: 'var(--fs-xs)' }}>
      {(running || runId) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <RefreshCw size={12} aria-hidden="true" />
          <strong>{recovered ? '已找回进行中的 run' : '当前运行'}</strong>
          <span>{targetRunId} · 阶段 {running?.stage ?? '—'}（idx {running?.stageIdx ?? '—'}）</span>
          {recovered && <span data-t06651="recover-note" style={{ color: '#92400e' }}>实时输出需重新发起；阶段与 runId 已回填。</span>}
          <span style={{ flex: 1 }} />
          <button type="button" onClick={() => void stop()} disabled={busy}
            style={{ ...PILL, cursor: busy ? 'wait' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Square size={11} /> {busy ? '中止中…' : '中止'}
          </button>
        </div>
      )}
      {abort && (
        <div data-t06651={abort.state === 'confirmed' ? 'abort-confirmed' : 'abort-unknown'}
          role={abort.state === 'confirmed' ? 'status' : 'alert'}
          style={{ marginTop: 5, borderRadius: 6, padding: '4px 7px', border: '1px solid', borderColor: abort.state === 'confirmed' ? '#86efac' : '#f59e0b', background: abort.state === 'confirmed' ? '#f0fdf4' : '#fffbeb', color: abort.state === 'confirmed' ? '#166534' : '#92400e' }}>
          <div data-t06651="abort-message">{abort.message}</div>
          <div data-t06651="abort-process">{abort.processMessage}</div>
        </div>
      )}
    </div>
  );
}
