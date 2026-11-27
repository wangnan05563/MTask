import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckSquare, Loader2, Sparkles, X } from 'lucide-react';
import { ApiError, api, type MergeConfirmResult, type MergeModule, type MergePreviewResult, type MergeSource } from '../api/client';

/** 三模块共用的多选状态：只保留当前列表仍存在的 id，避免筛选后对不可见行操作。 */
export function useMergeSelection(ids: string[]) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const idKey = useMemo(() => ids.join('\u0001'), [ids]);
  useEffect(() => {
    const live = new Set(idKey ? idKey.split('\u0001') : []);
    setSelectedIds((prev) => {
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [idKey]);
  const toggle = (id: string) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const clear = () => setSelectedIds(new Set());
  const allSelected = ids.length > 0 && ids.every((id) => selectedIds.has(id));
  const someSelected = selectedIds.size > 0 && !allSelected;
  const selectAll = () => setSelectedIds(allSelected ? new Set() : new Set(ids));
  return { selectedIds, toggle, clear, selectAll, allSelected, someSelected };
}

/** 行首多选列：与任务页同款方形勾选，点击不冒泡到整行的展开/拖拽。 */
export function MergeRowCheckbox({ checked, onChange, label }: {
  readonly checked: boolean; readonly onChange: () => void; readonly label: string;
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      aria-label={`选中${label}`}
      title={`选中${label}`}
      style={{ width: 14, height: 14, flexShrink: 0, cursor: 'pointer', accentColor: 'var(--accent)' }}
    />
  );
}

/** 多选工具条：全选 + 已选计数 + AI 合并入口（少于 2 条置灰，超过 10 条由页面提示）。 */
export function AiMergeToolbar({ total, selectedCount, allSelected, someSelected, onSelectAll, onClear, onMerge }: {
  readonly total: number;
  readonly selectedCount: number;
  readonly allSelected: boolean;
  readonly someSelected: boolean;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  readonly onMerge: () => void;
}) {
  const allRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = someSelected;
  }, [someSelected]);
  if (total === 0) return null;
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
      padding: '7px 10px', marginBottom: 10, borderRadius: 8,
      border: '1px solid var(--border-strong)', background: 'var(--surface-2)', fontSize: 'var(--fs-s)',
    }}>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
        <input ref={allRef} type="checkbox" checked={allSelected} onChange={onSelectAll} aria-label="全选当前列表"
          title="全选当前列表中的记录" style={{ width: 14, height: 14, accentColor: 'var(--accent)' }} />
        全选当前 {total} 条
      </label>
      <strong style={{ color: selectedCount ? 'var(--accent)' : 'var(--text-muted)' }}>已选 {selectedCount} 条</strong>
      <span style={{ color: 'var(--text-muted)' }}>可合并 2–10 条</span>
      <button onClick={onMerge} disabled={selectedCount < 2} className="tbtn-anim"
        title={selectedCount < 2 ? '至少选择 2 条记录才能 AI 合并' : 'AI 合并 — 预览合并结果后确认'}
        aria-label="AI 合并选中记录"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 12px', borderRadius: 6,
          border: 'none', background: selectedCount < 2 ? 'var(--border-strong)' : 'var(--accent)',
          color: 'var(--accent-text)', cursor: selectedCount < 2 ? 'not-allowed' : 'pointer',
        }}>
        <Sparkles size={13} /> AI 合并
      </button>
      {selectedCount > 0 && (
        <button onClick={onClear} title="清空选择" aria-label="清空选择"
          style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 6px', background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
          <X size={12} /> 清空
        </button>
      )}
    </div>
  );
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isIdempotentPreview(e: unknown): e is ApiError & { body: MergePreviewResult } {
  if (!(e instanceof ApiError) || e.status !== 409) return false;
  const body = e.body as Partial<MergePreviewResult> | null;
  return Boolean(body && typeof body.mergeId === 'string' && typeof body.content === 'string' && body.content.length > 0);
}

/**
 * 合并预览/确认弹窗：加载 → 可编辑标题与 Markdown 正文 → 原文对照 → 重新生成 → 确认。
 * 409 幂等命中直接复用已有结果，不重复计费；60s 超时由服务端 504 回传，可点重试。
 */
export function AiMergeDialog({ open, module, ids, sourceRecords, toolId, onClose, onApplied, onNotice }: {
  readonly open: boolean;
  readonly module: MergeModule;
  readonly ids: string[];
  readonly sourceRecords: MergeSource[];
  readonly toolId?: string;
  readonly onClose: () => void;
  readonly onApplied: (newRecord: Record<string, unknown>) => void;
  readonly onNotice?: (message: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<MergePreviewResult | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const seqRef = useRef(0);
  const idKey = ids.join('\u0001');

  async function preview(force: boolean): Promise<void> {
    const seq = ++seqRef.current;
    setLoading(true);
    setError('');
    try {
      const result = await api.post<MergePreviewResult>('/merge/preview', { module, ids, toolId, force });
      if (seq !== seqRef.current) return;
      setData(result);
      setTitle(result.title);
      setContent(result.content);
    } catch (e) {
      if (seq !== seqRef.current) return;
      if (isIdempotentPreview(e)) {
        setData(e.body);
        setTitle(e.body.title);
        setContent(e.body.content);
        setError('');
        onNotice?.('该组记录已有合并预览，已复用上次结果（未重复计费）');
      } else {
        setError(errorMessage(e));
      }
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (!open || ids.length < 2) return;
    setData(null);
    setTitle('');
    setContent('');
    void preview(false);
    // ids 以 idKey 作为稳定依赖；preview 只使用当前闭包参数
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, idKey, module]);

  async function confirm(): Promise<void> {
    if (!data || !title.trim() || !content.trim()) return;
    const seq = ++seqRef.current;
    setConfirming(true);
    setError('');
    try {
      const result = await api.post<MergeConfirmResult>('/merge/confirm', {
        mergeId: data.mergeId, module, ids, title: title.trim(), content, toolId,
      });
      if (seq !== seqRef.current) return;
      onApplied(result.newRecord);
      onClose();
    } catch (e) {
      if (seq === seqRef.current) setError(errorMessage(e));
    } finally {
      if (seq === seqRef.current) setConfirming(false);
    }
  }

  if (!open) return null;
  const sources = data?.sources?.length ? data.sources : sourceRecords;
  const busy = loading || confirming;

  return (
    <div aria-hidden="true" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
      style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div role="dialog" aria-modal="true" aria-label="AI 合并预览"
        style={{ background: 'var(--card-bg)', borderRadius: 10, width: 'min(980px, 96vw)', maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 8px 30px rgba(0,0,0,.2)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '11px 16px', borderBottom: '1px solid var(--border)', fontSize: 'var(--fs-l)', fontWeight: 600 }}>
          <Sparkles size={16} style={{ color: 'var(--accent)' }} /> AI 合并 · {ids.length} 条记录
          <span style={{ flex: 1 }} />
          <button onClick={onClose} disabled={busy} title="关闭" aria-label="关闭 AI 合并弹窗"
            style={{ background: 'transparent', border: 'none', color: 'var(--text)', fontSize: 'var(--fs-l)', cursor: busy ? 'default' : 'pointer' }}>×</button>
        </div>

        <div style={{ padding: 16, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {loading && (
            <div aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 24, justifyContent: 'center', color: 'var(--text-secondary)' }}>
              <Loader2 size={22} className="aispin" /> AI 正在合并，最长约 60 秒…
            </div>
          )}

          {!loading && error && !data && (
            <div role="alert" style={{ border: '1px solid var(--danger)', borderRadius: 8, padding: 12, color: 'var(--danger)', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span style={{ flex: 1, whiteSpace: 'pre-wrap' }}>{error}</span>
              <button onClick={() => void preview(false)} title="重新尝试生成" aria-label="重试生成合并预览"
                style={{ padding: '3px 10px', borderRadius: 5, border: '1px solid var(--danger)', background: 'transparent', color: 'var(--danger)', cursor: 'pointer' }}>重试</button>
            </div>
          )}

          {data && !loading && (
            <>
              <div>
                <label htmlFor="ai-merge-title" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>合并后标题（≤40 字）</label>
                <input id="ai-merge-title" value={title} maxLength={40} onChange={(e) => setTitle(e.target.value)}
                  aria-label="合并后的标题" style={{ width: '100%', boxSizing: 'border-box', marginTop: 4, padding: '7px 9px', fontSize: 'var(--fs-l)', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)' }} />
              </div>
              <div>
                <label htmlFor="ai-merge-content" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>合并后正文（Markdown，可直接编辑）</label>
                <textarea id="ai-merge-content" value={content} onChange={(e) => setContent(e.target.value)} rows={16}
                  aria-label="合并后的正文" style={{ width: '100%', boxSizing: 'border-box', marginTop: 4, padding: '9px 10px', fontSize: 'var(--fs-m)', fontFamily: 'inherit', lineHeight: 1.55, border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)', resize: 'vertical' }} />
              </div>
              <details style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px' }}>
                <summary style={{ cursor: 'pointer', fontSize: 'var(--fs-s)', color: 'var(--text-secondary)' }}>原文对照（{sources.length} 条）</summary>
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 260, overflowY: 'auto' }}>
                  {sources.map((s, i) => (
                    <div key={s.id} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 8 }}>
                      <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600 }}>〔记录{i + 1}〕{s.label ? `[${s.label}] ` : ''}{s.title}</div>
                      <pre style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', fontFamily: 'inherit', maxHeight: 140, overflow: 'auto' }}>{s.content || '（空正文）'}</pre>
                    </div>
                  ))}
                </div>
              </details>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                {data.usage.model || '默认模型'} · {(data.usage.durationMs / 1000).toFixed(1)}s · {data.usage.tokens.toLocaleString()} tokens
                <span style={{ marginLeft: 10 }}><CheckSquare size={12} style={{ verticalAlign: '-2px' }} /> 确认后原记录将标记为已合并，不再出现在活跃列表</span>
              </div>
            </>
          )}

          {error && data && (
            <div role="alert" style={{ color: 'var(--danger)', fontSize: 'var(--fs-s)', whiteSpace: 'pre-wrap' }}>{error}</div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center', padding: '10px 16px', borderTop: '1px solid var(--border)' }}>
          <button onClick={() => void preview(true)} disabled={busy || !data} title="重新调用模型生成一版预览（会覆盖当前未确认的编辑）"
            aria-label="重新生成合并预览"
            style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'transparent', color: 'var(--text)', fontSize: 'var(--fs-s)', cursor: busy || !data ? 'default' : 'pointer' }}>
            重新生成
          </button>
          <button onClick={onClose} disabled={busy} title="关闭并放弃本次合并" aria-label="取消合并"
            style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'transparent', color: 'var(--text)', fontSize: 'var(--fs-s)', cursor: busy ? 'default' : 'pointer' }}>
            取消
          </button>
          <button onClick={() => void confirm()} disabled={busy || !data || !title.trim() || !content.trim()} title="确认合并 — 创建新记录并回写原记录标记"
            aria-label="确认合并" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 14px', borderRadius: 6, border: 'none', background: 'var(--accent)', color: 'var(--accent-text)', fontSize: 'var(--fs-s)', cursor: busy || !data ? 'wait' : 'pointer' }}>
            {confirming ? <Loader2 size={13} className="aispin" /> : <Sparkles size={13} />} 确认合并
          </button>
        </div>
      </div>
    </div>
  );
}

/** 合并弹窗的紧凑占位（页面无记录时不渲染）。 */
export function mergeSourceOf(row: { id: string; title: string; content?: string; description?: string; task_no?: string | null }): MergeSource {
  return { id: row.id, label: row.task_no ?? '', title: row.title, content: row.content ?? row.description ?? '' };
}

/** 生成给 Dialog 的“原文对照”数据。 */
export function mergeSourceList(rows: Array<{ id: string; title: string; content?: string; description?: string; task_no?: string | null }>): MergeSource[] {
  return rows.map(mergeSourceOf);
}

/** 统一按钮文案辅助（避免页面重复拼提示）。 */
export function mergeLimitNotice(count: number): string {
  if (count < 2) return '至少选择 2 条记录才能 AI 合并';
  if (count > 10) return '一次最多合并 10 条，请减少选择后再试';
  return '';
}
