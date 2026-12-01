/**
 * FR-1.5（PRD-九期-B0 主动派发入口）：队列页「待派发」任务选择器。
 *
 * 这里不是第二套派发引擎：批量动作只有两条——
 *   1) 把选中任务 + B0 工具通过 `POST /queues/:id/jobs` 加入人工队列；
 *   2) 可选地立即 `POST /queues/:id/submit`，由 QueueService 统一提交。
 * 因此回执、失败重试、暂停等语义全部复用人工队列，不绕过队列逐条调 `/dispatch/task`。
 *
 * 「一条失败不阻断其余」：逐条加入并计数，汇总条给出成功/失败/跳过；
 * 已在人工队列中的任务由服务端标 `queued`，这里禁选并从本次加入中跳过。
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { AlertTriangle, ArrowLeft, Loader2, RefreshCw, Search, Send, UserCheck } from 'lucide-react';
import { api, type AITool, type DispatchConfigView, type DispatchPendingItem, type Project, type Queue } from '../api/client';
import { askConfirm, askInput } from '../ui/dialogs';
import { BADGE, BADGE_TONE, BTN_PRIMARY, BTN_SECONDARY_MD, FIELD_QUIET, FIELD_SM } from '../ui/primitives';

const card: CSSProperties = {
  border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card-bg)', padding: 12,
};
const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' };
const hint: CSSProperties = { fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' };

/** 上次派发状态的展示口径（与 DispatchStatus 的机器值一致，空串=从未派发）。 */
const LAST_STATE: Record<string, string> = {
  running: '进行中', done: '已完成', ready: '已就绪', manual: '待人工确认', failed: '失败',
};

function fmtTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
}

function autoLabel(value: number | null): string {
  if (value === 0) return '禁止自动';
  if (value === 1) return '允许自动';
  return '跟随全局';
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

interface AddSummary {
  ok: number;
  failed: number;
  skipped: number;
  submitted: boolean;
}

export function PendingDispatchPanel({ onBack }: { readonly onBack: () => void }) {
  const [items, setItems] = useState<DispatchPendingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [projectId, setProjectId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tools, setTools] = useState<AITool[]>([]);
  const [toolId, setToolId] = useState('');
  const [queues, setQueues] = useState<Queue[]>([]);
  const [queueId, setQueueId] = useState('');
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<AddSummary | null>(null);
  const [notice, setNotice] = useState('');

  const loadPending = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ limit: '300' });
      if (projectId) qs.set('projectId', projectId);
      const r = await api.get<{ items: DispatchPendingItem[] }>(`/dispatch/pending?${qs.toString()}`);
      setItems(r.items ?? []);
      setUpdatedAt(Date.now());
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  const loadMeta = useCallback(async () => {
    try {
      const [ps, ts, qs, cfg] = await Promise.all([
        api.get<Project[]>('/projects'),
        api.get<AITool[]>('/aitools'),
        api.get<Queue[]>('/queues'),
        api.get<DispatchConfigView>('/dispatch/config'),
      ]);
      setProjects(ps.filter((p) => !(p as Project & { archived?: boolean }).archived));
      setTools(ts.filter((t) => t.enabled));
      setQueues(qs);
      // 默认预选派发策略里的 B0 工具；没配置就落到第一条启用的网关工具
      setToolId((prev) => prev || cfg.b0ToolId || ts.find((t) => t.enabled && t.type === 'codebuddy-gateway')?.id || '');
      setQueueId((prev) => prev || qs[0]?.id || '');
    } catch (e) {
      setNotice(`基础数据加载失败：${errText(e)}`);
    }
  }, []);

  useEffect(() => { void loadMeta(); }, [loadMeta]);
  useEffect(() => { void loadPending(); }, [loadPending]);

  const b0Tools = useMemo(() => tools.filter((t) => t.type === 'codebuddy-gateway'), [tools]);
  const visible = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return items.filter((t) => !kw || `${t.task_no ?? ''} ${t.title} ${t.project_name}`.toLowerCase().includes(kw));
  }, [items, keyword]);
  const selectable = visible.filter((t) => !t.queued);
  const allChecked = selectable.length > 0 && selectable.every((t) => picked.includes(t.id));
  const canRun = Boolean(queueId && toolId && picked.length > 0) && !busy;

  async function createQueue(): Promise<string> {
    const name = await askInput({
      title: '新建人工队列',
      defaultValue: `${today()} B0 派发队列`,
      placeholder: '例如：网关批量派发（9月28日）',
    });
    if (name == null || !name.trim()) return '';
    try {
      const q = await api.post<Queue>('/queues', { name: name.trim(), date: today() });
      setQueues((prev) => [q, ...prev]);
      setQueueId(q.id);
      setNotice(`已创建队列「${q.name}」`);
      return q.id;
    } catch (e) {
      setNotice(`新建队列失败：${errText(e)}`);
      return '';
    }
  }

  async function addSelected(andSubmit: boolean) {
    if (!canRun) return;
    const targetId = queueId;
    const selected = items.filter((t) => picked.includes(t.id));
    const skipped = selected.filter((t) => t.queued).length;
    const runnable = selected.filter((t) => !t.queued);
    if (andSubmit && !(await askConfirm(`把选中的 ${runnable.length} 条任务加入队列并立即发送？\n\n发送由队列统一提交，结果在「队列」视图查看回执。`))) return;
    setBusy(true);
    setSummary(null);
    setNotice('');
    let ok = 0;
    let failed = 0;
    for (const item of runnable) {
      try {
        await api.post(`/queues/${targetId}/jobs`, { items: [{ taskId: item.id, toolId }] });
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    let submitted = false;
    if (andSubmit && ok > 0) {
      try {
        await api.post(`/queues/${targetId}/submit`);
        submitted = true;
      } catch (e) {
        setNotice(`已加入队列，但提交失败：${errText(e)}（可在「队列」视图重试发送）`);
      }
    }
    setSummary({ ok, failed, skipped, submitted });
    setPicked([]);
    await loadPending();
    setBusy(false);
  }

  return (
    <div data-pending-dispatch="1">
      <div style={{ ...row, marginBottom: 8 }}>
        <button onClick={onBack} style={BTN_SECONDARY_MD}><ArrowLeft size={13} /> 返回人工队列</button>
        <h2 style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0, fontSize: 'var(--fs-title)', fontWeight: 700 }}>
          <UserCheck size={17} style={{ color: 'var(--accent)' }} /> 待派发
        </h2>
        <span style={hint}>选任务与 B0 工具 → 加入人工队列（可选立即发送）；不绕过队列直接派发</span>
        <span style={{ flex: 1 }} />
        {updatedAt && <span style={hint}>刷新于 {new Date(updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}</span>}
        <button onClick={() => void loadPending()} disabled={loading} style={BTN_SECONDARY_MD} title="刷新待派发任务">
          {loading ? <Loader2 size={12} className="aispin" /> : <RefreshCw size={12} />} 刷新
        </button>
      </div>

      <div style={{ ...row, marginBottom: 8 }}>
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="按项目筛选待派发任务"
          style={{ ...FIELD_SM, minWidth: 150, cursor: 'pointer' }}>
          <option value="">全部项目</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <div style={{ ...row, gap: 4, minWidth: 180 }}>
          <Search size={12} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          <input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="搜索任务编号 / 标题 / 项目"
            aria-label="搜索待派发任务" style={{ ...FIELD_QUIET, minWidth: 150 }} />
        </div>
        <span style={hint}>{loading ? '加载中…' : `待派发 ${visible.length} 条${picked.length ? ` · 已选 ${picked.length}` : ''}`}</span>
        <button onClick={() => setPicked(allChecked ? [] : selectable.map((t) => t.id))} style={BTN_SECONDARY_MD}
          title="全选当前筛选（已在队列中的任务不会被打勾）">
          {allChecked ? '取消全选' : '全选'}
        </button>
        {picked.length > 0 && <button onClick={() => setPicked([])} style={BTN_SECONDARY_MD}>清空已选（{picked.length}）</button>}
      </div>

      {error && (
        <output style={{ ...card, borderColor: 'var(--danger)', color: 'var(--danger)', marginBottom: 8, display: 'flex', gap: 6 }}>
          <AlertTriangle size={13} /> 待派发任务加载失败：{error}
          <button onClick={() => void loadPending()} style={BTN_SECONDARY_MD}>重试</button>
        </output>
      )}
      {notice && (
        <output style={{ ...card, borderColor: 'var(--warn)', color: 'var(--warn)', marginBottom: 8 }}>{notice}</output>
      )}
      {summary && (
        <output data-pending-summary style={{ ...card, marginBottom: 8, display: 'flex', gap: 14, alignItems: 'center' }}>
          <b>批量结果</b>
          <span style={{ color: 'var(--success)' }}>成功 {summary.ok}</span>
          <span style={{ color: summary.failed > 0 ? 'var(--danger)' : 'var(--text-muted)' }}>失败 {summary.failed}</span>
          <span style={{ color: 'var(--text-muted)' }}>跳过 {summary.skipped}</span>
          <span style={{ color: 'var(--accent)' }}>{summary.submitted ? '已提交队列，结果见「队列」视图' : '已加入队列，可在「队列」视图发送'}</span>
        </output>
      )}

      <div style={{ ...card, marginBottom: 8, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={hint}>目标人工队列</span>
          <span style={{ ...row, gap: 4 }}>
            <select value={queueId} onChange={(e) => { if (e.target.value === '__new') void createQueue(); else setQueueId(e.target.value); }}
              aria-label="选择目标人工队列" style={{ ...FIELD_SM, minWidth: 190, cursor: 'pointer' }}>
              {queues.length === 0 && <option value="">暂无人工队列</option>}
              {queues.map((q) => <option key={q.id} value={q.id}>{q.name}（{q.status}）</option>)}
              <option value="__new">＋ 新建队列…</option>
            </select>
          </span>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={hint}>B0 工具（CodeBuddy 网关）</span>
          <select value={toolId} onChange={(e) => setToolId(e.target.value)} aria-label="选择 B0 工具"
            style={{ ...FIELD_SM, minWidth: 200, cursor: 'pointer' }}>
            {b0Tools.length === 0 && <option value="">没有启用的网关工具</option>}
            {b0Tools.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <span style={{ flex: 1 }} />
        <button onClick={() => void addSelected(false)} disabled={!canRun} style={BTN_SECONDARY_MD}
          title="把选中任务加入目标队列，稍后在「队列」视图发送">
          {busy ? <Loader2 size={12} className="aispin" /> : <UserCheck size={12} />} 加入队列
        </button>
        <button onClick={() => void addSelected(true)} disabled={!canRun} style={BTN_PRIMARY}
          title="加入后立即提交队列，由 QueueService 统一发送">
          {busy ? <Loader2 size={12} className="aispin" /> : <Send size={12} />} 加入并立即派发
        </button>
      </div>
      {b0Tools.length === 0 && (
        <div style={{ ...hint, marginBottom: 8 }}>
          没有已启用的 codebuddy-gateway 工具：先到「模型」菜单新增并启用，或在「设置 → 派发策略」检查 B0 工具。
        </div>
      )}

      <div style={{ ...card, padding: 0, overflow: 'hidden' }}>
        {loading && items.length === 0 ? (
          <div style={{ padding: 18, ...hint }}>待派发任务加载中…</div>
        ) : visible.length === 0 ? (
          <div style={{ padding: 18, ...hint }}>
            {keyword.trim() ? '没有匹配的待派发任务，换个关键词试试。' : '当前范围没有待派发任务——待办且未归档、AI 未运行的任务会出现在这里。'}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-s)' }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--text-muted)' }}>
                  <th style={{ padding: '5px 8px', width: 28 }}>
                    <input type="checkbox" checked={allChecked} aria-label="全选待派发任务"
                      onChange={() => setPicked(allChecked ? [] : selectable.map((t) => t.id))} style={{ cursor: 'pointer' }} />
                  </th>
                  <th style={{ padding: '5px 6px' }}>任务</th>
                  <th style={{ padding: '5px 6px' }}>项目</th>
                  <th style={{ padding: '5px 6px' }}>自动派发</th>
                  <th style={{ padding: '5px 6px' }}>上次派发</th>
                  <th style={{ padding: '5px 6px' }}>状态</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((t) => {
                  const checked = picked.includes(t.id);
                  return (
                    <tr key={t.id} style={{ borderTop: '1px solid var(--border)', opacity: t.queued ? 0.62 : 1 }}>
                      <td style={{ padding: '5px 8px' }}>
                        <input type="checkbox" checked={checked} disabled={t.queued}
                          onChange={() => setPicked((prev) => prev.includes(t.id) ? prev.filter((x) => x !== t.id) : [...prev, t.id])}
                          aria-label={`选择任务 ${t.task_no ?? t.title}`}
                          title={t.queued ? '该任务已在人工队列中排队/执行' : '选择该任务'}
                          style={{ cursor: t.queued ? 'not-allowed' : 'pointer' }} />
                      </td>
                      <td style={{ padding: '5px 6px', minWidth: 0 }}>
                        <div style={{ display: 'flex', gap: 6, minWidth: 0 }}>
                          {t.task_no && <span style={{ color: 'var(--accent)', flexShrink: 0 }}>{t.task_no}</span>}
                          <span title={t.title} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</span>
                        </div>
                      </td>
                      <td style={{ padding: '5px 6px', color: 'var(--text-secondary)' }}>{t.project_name || '—'}</td>
                      <td style={{ padding: '5px 6px', color: t.dispatch_auto === 0 ? 'var(--warn)' : 'var(--text-secondary)' }}>
                        {autoLabel(t.dispatch_auto)}
                      </td>
                      <td style={{ padding: '5px 6px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                        {t.dispatch_last_at ? `${LAST_STATE[t.dispatch_last_state] ?? t.dispatch_last_state ?? '已派发'} · ${fmtTime(t.dispatch_last_at)}` : '未派发'}
                      </td>
                      <td style={{ padding: '5px 6px' }}>
                        {t.queued
                          ? <span style={{ ...BADGE, ...BADGE_TONE.accent }}>已在队列</span>
                          : <span style={{ ...BADGE, ...BADGE_TONE.neutral }}>可派发</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div style={{ ...hint, marginTop: 6 }}>
        口径：只列 status=todo、未归档/未搁置、AI 状态非 running 的任务；已在人工队列中的任务禁选，避免重复执行。
      </div>
    </div>
  );
}
