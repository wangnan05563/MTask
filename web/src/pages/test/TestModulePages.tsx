/**
 * T06479（M2.1）：测试一级导航的四个二级页 + 两个深链页入口壳。
 * 具体数据/交互由 M2.2+ 逐条补齐；这里保证路由可落、深链可读、侧栏高亮正确。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { FlaskConical, Gauge, ListChecks, Map as MapIcon, PlayCircle } from 'lucide-react';
import { api } from '../../api/client';
import { readTestRunId, readTestTaskNo, openTestDeepLink } from '../../ui/testDeepLink';
import { useActiveScope } from '../../ui/activeScope';
import { useTestRefresh } from '../../ui/testEvents'; // T06485：测试事件 300ms 防抖刷新

interface ResolvedScope {
  dimension: 'project' | 'product';
  projectId: string;
  productKey: string;
  scopeKey: string;
  aggregate: boolean;
  readOnly: boolean;
  projectIds: string[];
  reason?: string;
}

/** T06480：测试页统一作用域横幅——数据随项目/产品维度切换，聚合态明确只读原因。 */
function TestScopeBanner() {
  const [scope] = useActiveScope();
  const [resolved, setResolved] = useState<ResolvedScope | null>(null);
  const [tick, setTick] = useState(0);
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:archive'] });
  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ dimension: scope.dimension, testType: 'ui' });
    if (scope.dimension === 'product') q.set('productKey', scope.lastProductKey);
    else q.set('projectId', scope.lastProjectId);
    void api.get<{ data: ResolvedScope }>(`/test/scopes/resolve?${q.toString()}`)
      .then((r) => { if (alive) setResolved(r?.data ?? null); })
      .catch(() => { if (alive) setResolved(null); });
    return () => { alive = false; };
  }, [scope.dimension, scope.lastProjectId, scope.lastProductKey, tick]);

  const label = resolved?.aggregate
    ? (scope.dimension === 'product' ? '全部产品' : '全部项目')
    : (scope.dimension === 'product' ? `产品 ${resolved?.productKey ?? ''}` : '当前项目');
  return (
    <div data-t06480="scope-banner" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-2)', fontSize: 'var(--fs-s)' }}>
      <strong>{`作用域：${label}`}</strong>
      <span style={{ color: 'var(--text-secondary)' }}>{`${resolved?.projectIds?.length ?? 0} 个活跃项目`}</span>
      {resolved?.readOnly && (
        <span data-t06480="scope-readonly" style={{ color: 'var(--warning)' }}>{`只读：${resolved.reason ?? '聚合态不可写'}`}</span>
      )}
    </div>
  );
}

function PageShell({ title, subtitle, icon, children }: { title: string; subtitle: string; icon: ReactNode; children?: ReactNode }) {
  return (
    <section data-t06479="test-page" style={{ padding: 20, maxWidth: 1280, margin: '0 auto' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        {icon}
        <h1 style={{ margin: 0, fontSize: 'var(--fs-xl)' }}>{title}</h1>
      </header>
      <p style={{ margin: '0 0 12px', color: 'var(--text-secondary)', fontSize: 'var(--fs-s)' }}>{subtitle}</p>
      <TestScopeBanner />
      {children}
    </section>
  );
}

const card: React.CSSProperties = { border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface)' };

function Empty({ text }: { text: string }) {
  return <div style={{ ...card, color: 'var(--text-muted)', fontSize: 'var(--fs-s)' }}>{text}</div>;
}

export function TestDashboardPage() {
  return (
    <PageShell title="测试看板" subtitle="覆盖率、通过率、趋势、Top 失败与成本（M2.2 起接入真实聚合）" icon={<FlaskConical size={18} />}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 10 }}>
        {['UI 覆盖率', 'UI 通过率', '性能达标率', '开放缺陷'].map((k) => (
          <div key={k} style={card}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{k}</div>
            <div style={{ fontSize: 24, fontWeight: 700, marginTop: 6 }}>—</div>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 14 }}>
        <Empty text="暂无看板数据：先发布测试地图并生成运行。" />
      </div>
    </PageShell>
  );
}

export function TestMapPage() {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    void api.get<{ data: unknown[] }>('/test/maps?testType=ui')
      .then((r) => setCount(Array.isArray(r?.data) ? r.data.length : 0))
      .catch(() => setCount(0));
  }, []);
  return (
    <PageShell title="测试地图" subtitle="双地图浏览 / 编辑 / 版本 / 重分析（M2 起逐条开放）" icon={<MapIcon size={18} />}>
      <div style={{ ...card, display: 'flex', gap: 10, alignItems: 'center' }}>
        <strong>UI 地图版本</strong>
        <span style={{ color: 'var(--text-secondary)' }}>{count === null ? '加载中…' : `共 ${count} 个版本`}</span>
      </div>
    </PageShell>
  );
}

interface DraftRow {
  id: string;
  name: string;
  status: string;
  version?: string;
  item_count: number;
  selected_count: number;
}

interface DraftItem {
  id: string;
  title: string;
  node_path: string;
  priority: string;
  status: 'pending' | 'approved' | 'rejected' | 'skipped' | 'task_created' | 'failed';
  selected: number;
  dedupe_key: string;
}

export function TestTasksPage() {
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [activeId, setActiveId] = useState('');
  const [items, setItems] = useState<DraftItem[]>([]);
  const [tick, setTick] = useState(0);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:drafts', 'test:maps', 'test:archive'] });

  useEffect(() => {
    let alive = true;
    void api.get<{ data: DraftRow[] }>('/test/drafts?testType=ui')
      .then((r) => {
        if (!alive) return;
        const list = Array.isArray(r?.data) ? r.data : [];
        setDrafts(list);
        setActiveId((cur) => (cur && list.some((d) => d.id === cur) ? cur : (list[0]?.id ?? '')));
      })
      .catch(() => { if (alive) setDrafts([]); });
    return () => { alive = false; };
  }, [tick]);

  useEffect(() => {
    if (!activeId) { setItems([]); return; }
    let alive = true;
    void api.get<{ data: { draft: DraftRow; items: DraftItem[] } }>(`/test/drafts/${encodeURIComponent(activeId)}?testType=ui`)
      .then((r) => { if (alive) setItems(Array.isArray(r?.data?.items) ? r.data.items : []); })
      .catch(() => { if (alive) setItems([]); });
    return () => { alive = false; };
  }, [activeId, tick]);

  const active = drafts.find((d) => d.id === activeId);
  const toggle = async (item: DraftItem, selected: boolean) => {
    if (!active) return;
    setBusy(true);
    try {
      const r = await api.patch<{ data: { items: DraftItem[] } }>(`/test/drafts/${active.id}`, {
        testType: 'ui',
        items: [{ itemId: item.id, selected }],
      });
      setItems(Array.isArray(r?.data?.items) ? r.data.items : items);
      setMsg('');
    } catch (e) {
      setMsg(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };
  const confirm = async () => {
    if (!active) return;
    setBusy(true);
    try {
      const r = await api.post<{ data: { createdCount: number; skippedCount: number; skipped: Array<{ reason: string }> } }>(
        `/test/drafts/${active.id}/confirm`,
        { testType: 'ui', actor: 'local' },
      );
      setMsg(`已创建 ${r.data.createdCount} 个任务${r.data.skippedCount ? `，跳过 ${r.data.skippedCount} 条（${r.data.skipped.map((s) => s.reason).join('；')}）` : ''}`);
      setTick((n) => n + 1);
    } catch (e) {
      setMsg(`确认失败：${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  return (
    <PageShell title="测试任务" subtitle="拆分草稿、审查、确认、任务清单（事件到达后 300ms 内自动刷新）" icon={<ListChecks size={18} />}>
      <div style={{ ...card, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }} data-t06485="draft-bar">
        <strong>草稿</strong>
        <select value={activeId} onChange={(e) => setActiveId(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
          {drafts.length === 0 ? <option value="">暂无草稿</option> : drafts.map((d) => <option key={d.id} value={d.id}>{`${d.name} · ${d.status} · ${d.selected_count}/${d.item_count}`}</option>)}
        </select>
        <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>共 {drafts.length} 份</span>
        {active && ['draft', 'reviewing'].includes(active.status) ? (
          <button disabled={busy} onClick={() => void confirm()} style={{ marginLeft: 'auto', padding: '5px 14px', borderRadius: 8, border: 0, background: '#2f6fed', color: '#fff', cursor: 'pointer' }}>确认生成任务</button>
        ) : null}
      </div>
      {msg ? <div style={{ ...card, color: msg.includes('失败') ? '#d92d20' : '#12a150', fontSize: 13 }} data-t06485="draft-msg">{msg}</div> : null}
      <div style={card} data-t06485="draft-items">
        {!active ? <Empty text="暂无草稿：先在地图页拆分生成草稿。" /> : items.length === 0 ? <Empty text="该草稿暂无条目。" /> : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th style={{ width: 36 }}>选</th><th>标题</th><th>节点</th><th>优先级</th><th>状态</th></tr></thead>
            <tbody>{items.map((it) => {
              const editable = it.status === 'pending' && ['draft', 'reviewing'].includes(active.status);
              return (
                <tr key={it.id} data-item-status={it.status} style={{ borderTop: '1px solid var(--border)', opacity: editable ? 1 : 0.7 }}>
                  <td><input type="checkbox" checked={Boolean(it.selected)} disabled={!editable || busy} onChange={(e) => void toggle(it, e.target.checked)} /></td>
                  <td>{it.title}</td><td style={{ color: 'var(--text-secondary)' }}>{it.node_path}</td><td>{it.priority}</td>
                  <td>{it.status === 'skipped' ? <span style={{ color: '#b26a00' }}>已存在，占用中</span> : it.status === 'pending' ? (editable ? '可确认' : '待确认') : it.status}</td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
      </div>
    </PageShell>
  );
}

interface RunRow {
  id: string;
  task_no?: string;
  task_title?: string;
  status: string;
  phase?: string;
  progress?: number;
  pass_rate?: number | null;
  duration_ms?: number | null;
  platform?: string;
  project_name?: string;
  node_title?: string;
  created_at?: string;
  heartbeat_at?: string;
}

const RUN_STATUS: Record<string, { label: string; color: string }> = {
  queued: { label: '排队', color: '#8a94a6' },
  running: { label: '运行中', color: '#2f6fed' },
  optimizing: { label: '优化中', color: '#7a5af8' },
  passed: { label: '通过', color: '#12a150' },
  failed: { label: '失败', color: '#d92d20' },
  blocked: { label: '阻塞', color: '#b26a00' },
  aborted: { label: '已终止', color: '#8a94a6' },
  timeout: { label: '超时', color: '#d92d20' },
};

function fmtDur(ms?: number | null): string {
  if (!ms) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function StatusChip({ status }: { status: string }) {
  const s = RUN_STATUS[status] ?? { label: status, color: '#8a94a6' };
  return (
    <span style={{ color: s.color, border: `1px solid ${s.color}`, borderRadius: 10, padding: '1px 8px', fontSize: 12 }}>
      {s.label}
    </span>
  );
}

export function TestRunsPage() {
  const [filter, setFilter] = useState('');
  const [rows, setRows] = useState<RunRow[]>([]);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:runs', 'test:issues', 'test:archive', 'test:maps'] });
  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ testType: 'ui' });
    if (filter) q.set('status', filter);
    void api.get<{ data: RunRow[] }>(`/test/runs?${q.toString()}`)
      .then((r) => { if (alive) setRows(Array.isArray(r?.data) ? r.data : []); })
      .catch((e) => { if (alive) { setRows([]); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, [filter, tick]);
  const tabs = [['', '全部'], ['running', '运行中'], ['queued', '排队'], ['passed', '通过'], ['failed', '失败']];
  return (
    <PageShell title="测试运行" subtitle="运行列表/看板；点击运行进入详情，点击任务标题进入专属监控" icon={<PlayCircle size={18} />}>
      <div style={{ ...card, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }} data-t06483="run-filters">
        {tabs.map(([key, label]) => (
          <button key={key || 'all'} onClick={() => setFilter(key)} style={{ padding: '4px 12px', borderRadius: 12, border: '1px solid var(--border)', background: filter === key ? '#eef4ff' : 'transparent', color: filter === key ? '#2f6fed' : 'inherit' }}>{label}</button>
        ))}
        <span style={{ marginLeft: 'auto', color: 'var(--text-secondary)', fontSize: 12 }}>共 {rows.length} 条</span>
      </div>
      {error ? <Empty text={`运行列表加载失败：${error}`} /> : null}
      <div style={card} data-t06483="run-list">
        {rows.length === 0 ? <Empty text="暂无运行记录：Agent 认领测试任务并上报后出现。" /> : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
              <th style={{ padding: 6 }}>任务</th><th>状态</th><th>阶段/进度</th><th>通过率</th><th>耗时</th><th>平台</th><th>时间</th>
            </tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id} data-run-id={r.id} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={{ padding: 6 }}>
                  {r.task_no ? <button onClick={() => openTestDeepLink({ tab: 'test-task-monitor', taskNo: r.task_no! })} style={{ border: 0, background: 'none', color: '#2f6fed', cursor: 'pointer', padding: 0 }}>{r.task_no}</button> : '—'}
                  <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{r.task_title || r.node_title || ''}</div>
                </td>
                <td><StatusChip status={r.status} /></td>
                <td>{r.phase || '—'} {r.progress != null ? `${r.progress}%` : ''}</td>
                <td>{r.pass_rate == null ? '—' : `${r.pass_rate}%`}</td>
                <td>{fmtDur(r.duration_ms)}</td>
                <td>{r.platform || '—'}</td>
                <td>{r.created_at ? new Date(r.created_at).toLocaleString() : '—'}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </PageShell>
  );
}

export function TestRunDetailPage({ runId }: { runId?: string }) {
  const id = runId || readTestRunId();
  return (
    <PageShell title="测试运行详情" subtitle="运行步骤 / 断言 / 证据 / 缺陷（深链页，不占二级页签）" icon={<FlaskConical size={18} />}>
      {id ? <div style={card}>运行 ID：<code>{id}</code></div> : <Empty text="缺少 runId：请从运行列表或任务详情进入。" />}
    </PageShell>
  );
}

interface MonitorView {
  deleted?: { batchId: string; purgedAt: string; testType: string | null } | null;
  task: { task_no: string; title: string; status: string; project_name: string; tags: string[] };
  meta: { test_type: string; granularity: string; health: string; quality_gate_passed: number };
  nodePath: string;
  map: { version: number; status: string } | null;
  runs: RunRow[];
  latestRun: RunRow | null;
  kpis: { passRate: number | null; assertionsTotal: number; assertionsFailed: number; optimizeRounds: number; avgDurationMs: number | null; tokens: number; cost: number; firstPass: boolean | null };
  issues: Array<{ id: string; title: string; severity: string; status: string; defect_task_id?: string | null }>;
  regressions: RunRow[];
  live: boolean;
}

export function TestTaskMonitorPage({ taskNo }: { taskNo?: string }) {
  const no = taskNo || readTestTaskNo();
  const [view, setView] = useState<MonitorView | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:runs', 'test:issues', 'test:archive'] });
  useEffect(() => {
    if (!no) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const r = await api.get<{ data: MonitorView }>(`/test/tasks/${encodeURIComponent(no)}/monitor?testType=ui`);
        if (!alive) return;
        setView(r.data); setError('');
        if (r.data.live) timer = setTimeout(load, 2000);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [no, tick]);

  if (!no) return <PageShell title="测试任务监控" subtitle="该任务全部运行、最新进度、KPI、缺陷与回归（深链页）" icon={<Gauge size={18} />}><Empty text="缺少 taskNo：请从任务详情「打开监控视图」进入。" /></PageShell>;
  if (error) return <PageShell title="测试任务监控" subtitle={no} icon={<Gauge size={18} />}><Empty text={`监控数据加载失败：${error}`} /></PageShell>;
  if (!view) return <PageShell title="测试任务监控" subtitle={no} icon={<Gauge size={18} />}><div style={card}>加载中…</div></PageShell>;
  if (view.deleted) {
    return (
      <PageShell title={String(view.task.title)} subtitle={`${no} · 测试资产已删除`} icon={<Gauge size={18} />}>
        <div style={card} data-t06485="deleted">
          <strong>测试资产已删除</strong>
          <div style={{ marginTop: 6, fontSize: 13, color: 'var(--text-secondary)' }}>
            批次 {view.deleted.batchId} 已彻底删除（{view.deleted.purgedAt ? new Date(view.deleted.purgedAt).toLocaleString() : '时间未知'}，类型 {view.deleted.testType ?? 'unknown'}）。
            任务本身保留，运行与报告不可再查询。
          </div>
        </div>
      </PageShell>
    );
  }

  const k = view.kpis;
  const kpis: Array<[string, string, string]> = [
    ['通过率', k.passRate == null ? '—' : `${k.passRate}%`, '#2f6fed'],
    ['断言', `${k.assertionsTotal}`, 'inherit'],
    ['失败断言', `${k.assertionsFailed}`, k.assertionsFailed > 0 ? '#d92d20' : 'inherit'],
    ['优化轮次', `${k.optimizeRounds}`, 'inherit'],
    ['平均耗时', fmtDur(k.avgDurationMs), 'inherit'],
    ['成本', `${k.tokens.toLocaleString()} tok / ¥${k.cost}`, 'inherit'],
    ['首次通过', k.firstPass == null ? '—' : (k.firstPass ? '是' : '否'), k.firstPass ? '#12a150' : '#b26a00'],
  ];
  return (
    <PageShell title={view.task.title} subtitle={`${view.task.task_no} · ${view.meta.test_type === 'performance' ? '性能测试' : 'UI 自动化'}`} icon={<Gauge size={18} />}>
      <div style={{ ...card, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }} data-t06483="task-header">
        <StatusChip status={view.meta.test_type} />
        {view.task.tags.map((t) => <span key={t} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '1px 8px', fontSize: 12 }}>{t}</span>)}
        <span>{view.task.project_name}</span>
        {view.map ? <span style={{ color: view.map.status === 'active' ? '#12a150' : '#b26a00' }}>地图 v{view.map.version}</span> : null}
        <span>粒度 {view.meta.granularity}</span>
        <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-secondary)' }}>实时刷新 {view.live ? '中（2s）' : '已停止（无活跃运行）'}</span>
      </div>
      <div style={{ ...card, fontSize: 13, display: 'flex', gap: 14, flexWrap: 'wrap' }} data-t06483="task-status">
        <span>任务状态 <strong>{view.task.status}</strong></span>
        <span>健康度 <strong style={{ color: view.meta.health === 'green' ? '#12a150' : view.meta.health === 'red' ? '#d92d20' : 'inherit' }}>{view.meta.health}</strong></span>
        <span>质量门 <strong>{view.meta.quality_gate_passed ? '通过' : '未通过'}</strong></span>
        <span>最近运行 {view.latestRun ? <StatusChip status={view.latestRun.status} /> : '—'}</span>
        {view.latestRun && ['failed', 'blocked', 'timeout'].includes(view.latestRun.status) ? <span style={{ color: '#b26a00' }}>运行结论独立承载，不影响任务状态</span> : null}
        <span style={{ color: 'var(--text-secondary)' }}>节点：{view.nodePath || '—'}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 10 }} data-t06483="kpi">
        {kpis.map(([label, value, color]) => <div key={label} style={card}><div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{label}</div><div style={{ fontSize: 20, fontWeight: 700, color }}>{value}</div></div>)}
      </div>

      {view.runs.length === 0 ? (
        <div style={card} data-t06483="empty">
          <div>该任务尚未运行。Agent 可通过 mtask_test_claim 领取，或手动触发运行。</div>
          <button onClick={() => setTick((n) => n + 1)} style={{ marginTop: 10, padding: '6px 14px', borderRadius: 8, border: '1px solid #2f6fed', color: '#2f6fed', background: '#fff', cursor: 'pointer' }}>重新检查</button>
        </div>
      ) : (
        <>
          <div style={card} data-t06483="latest-run">
            <strong>最新运行</strong>
            <div style={{ marginTop: 8, display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
              <StatusChip status={view.latestRun!.status} />
              <span>阶段 {view.latestRun!.phase || '—'}</span>
              <span>进度 {view.latestRun!.progress ?? 0}%</span>
              <span>心跳 {view.latestRun!.heartbeat_at ? new Date(view.latestRun!.heartbeat_at).toLocaleTimeString() : '—'}</span>
              <button onClick={() => openTestDeepLink({ tab: 'test-run-detail', runId: view.latestRun!.id })} style={{ border: 0, background: 'none', color: '#2f6fed', cursor: 'pointer' }}>打开运行详情</button>
            </div>
          </div>
          <div style={card} data-t06483="run-history">
            <strong>全部运行（{view.runs.length}）</strong>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginTop: 8 }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>runId</th><th>状态</th><th>通过率</th><th>耗时</th><th>平台</th><th>时间</th></tr></thead>
              <tbody>{view.runs.map((r) => (
                <tr key={r.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td><button onClick={() => openTestDeepLink({ tab: 'test-run-detail', runId: r.id })} style={{ border: 0, background: 'none', color: '#2f6fed', cursor: 'pointer', padding: 0 }}>{String(r.id).slice(0, 8)}</button></td>
                  <td><StatusChip status={r.status} /></td><td>{r.pass_rate == null ? '—' : `${r.pass_rate}%`}</td>
                  <td>{fmtDur(r.duration_ms)}</td><td>{r.platform || '—'}</td><td>{r.created_at ? new Date(r.created_at).toLocaleString() : '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
      <div style={card} data-t06483="issues">
        <strong>缺陷（{view.issues.length}）</strong>
        {view.issues.length === 0 ? <div style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 6 }}>暂无缺陷</div> : view.issues.map((i) => (
          <div key={i.id} style={{ display: 'flex', gap: 10, fontSize: 13, marginTop: 6 }}>
            <span style={{ color: i.severity === 'critical' || i.severity === 'high' ? '#d92d20' : '#b26a00' }}>{i.severity}</span>
            <span>{i.title}</span><span style={{ color: 'var(--text-secondary)' }}>{i.status}</span>
          </div>
        ))}
      </div>
    </PageShell>
  );
}
