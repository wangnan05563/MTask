import React, { useEffect, useState } from 'react';
import { History, RefreshCw } from 'lucide-react';
import { api, type PerfHistoryItem, type PerfHistoryView } from '../api/client';
import { PILL } from '../ui/primitives';

/**
 * T06648（PRD §6.6 FR-6.7 / AC-24）：历史 run 列表。
 * 按时间倒序 ≤ keep_count（默认 10），只读——只提供「查看结果」，不提供重跑。
 */

export function historyTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function historyGateLabel(item: PerfHistoryItem): string {
  if (item.gateResult === 'passed') return '门禁通过';
  if (item.gateResult === 'blocked') return '门禁未通过';
  return '未门禁';
}

export function historyStatusLabel(item: PerfHistoryItem): string {
  if (item.status === 'passed') return '完成';
  if (item.status === 'blocked') return '未通过';
  if (item.status === 'failed') return '失败';
  if (item.status === 'aborted') return '已中止';
  if (item.status === 'running') return '运行中';
  return item.status;
}

export function PerfHistoryList({
  projectId, selectedRunId = null, onOpenRun, initialView = null,
}: {
  readonly projectId: string;
  readonly selectedRunId?: string | null;
  readonly onOpenRun: (runId: string) => void;
  readonly initialView?: PerfHistoryView | null;
}) {
  const [view, setView] = useState<PerfHistoryView | null>(initialView);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    if (!projectId) { setView(null); return; }
    setBusy(true);
    setError('');
    try {
      setView(await api.get<PerfHistoryView>(`/perf/runs?projectId=${encodeURIComponent(projectId)}&limit=10`));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, [projectId]);

  return (
    <div data-t06648="history" style={{ marginTop: 10, borderTop: '1px dashed var(--border, #e2e8f0)', paddingTop: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <History size={14} aria-hidden="true" style={{ color: 'var(--text-muted)' }} />
        <strong style={{ fontSize: 'var(--fs-s)' }}>历史运行</strong>
        <span style={{ ...PILL, color: 'var(--text-muted)' }}>
          {view ? `最近 ${view.runs.length} / ${view.total} 条 · keep_count ${view.keepCount}` : '最近 10 条'}
        </span>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>只读，不重跑</span>
        <button type="button" onClick={() => void load()} disabled={busy} title="刷新历史"
          style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-xs)' }}>
          <RefreshCw size={12} aria-hidden="true" />{busy ? '刷新中…' : '刷新'}
        </button>
      </div>
      {error && <div role="alert" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: '#991b1b' }}>历史加载失败：{error}</div>}
      {!error && view && view.runs.length === 0 && (
        <div data-t06648="history-empty" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无历史运行。</div>
      )}
      {view && view.runs.length > 0 && (
        <table data-t06648="history-table" style={{ width: '100%', marginTop: 6, borderCollapse: 'collapse', fontSize: 'var(--fs-xs)' }}>
          <thead>
            <tr style={{ color: 'var(--text-muted)', textAlign: 'left' }}>
              <th style={{ padding: '3px 4px' }}>时间</th>
              <th style={{ padding: '3px 4px' }}>场景</th>
              <th style={{ padding: '3px 4px' }}>档位</th>
              <th style={{ padding: '3px 4px' }}>结论</th>
              <th style={{ padding: '3px 4px' }}>门禁</th>
              <th style={{ padding: '3px 4px' }} />
            </tr>
          </thead>
          <tbody>
            {view.runs.map((item) => (
              <tr key={item.id} data-t06648="history-row" data-run-id={item.id} aria-selected={selectedRunId === item.id}>
                <td style={{ padding: '3px 4px' }}>{historyTime(item.createdAt)}</td>
                <td style={{ padding: '3px 4px' }}>{item.scenario} · {item.mode === 'python_replay' ? '回放' : 'JMeter'}</td>
                <td style={{ padding: '3px 4px' }}>{item.threads}T / {item.durationSec}s</td>
                <td style={{ padding: '3px 4px' }}>{historyStatusLabel(item)}</td>
                <td style={{ padding: '3px 4px', color: item.gateResult === 'blocked' ? '#991b1b' : undefined }}>{historyGateLabel(item)}</td>
                <td style={{ padding: '3px 4px', textAlign: 'right' }}>
                  <button type="button" onClick={() => onOpenRun(item.id)} disabled={item.status === 'running' || item.status === 'queued'}
                    title={item.status === 'running' || item.status === 'queued' ? '运行中的结果尚不可读' : '只查看结论，不重新执行'}>
                    查看结果
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
