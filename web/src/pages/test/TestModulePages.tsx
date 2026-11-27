/**
 * T06479（M2.1）：测试一级导航的四个二级页 + 两个深链页入口壳。
 * 具体数据/交互由 M2.2+ 逐条补齐；这里保证路由可落、深链可读、侧栏高亮正确。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { FlaskConical, Gauge, ListChecks, Map as MapIcon, PlayCircle } from 'lucide-react';
import { api } from '../../api/client';
import { readTestRunId, readTestTaskNo } from '../../ui/testDeepLink';
import { useActiveScope } from '../../ui/activeScope';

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
  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ dimension: scope.dimension, testType: 'ui' });
    if (scope.dimension === 'product') q.set('productKey', scope.lastProductKey);
    else q.set('projectId', scope.lastProjectId);
    void api.get<{ data: ResolvedScope }>(`/test/scopes/resolve?${q.toString()}`)
      .then((r) => { if (alive) setResolved(r?.data ?? null); })
      .catch(() => { if (alive) setResolved(null); });
    return () => { alive = false; };
  }, [scope.dimension, scope.lastProjectId, scope.lastProductKey]);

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

export function TestTasksPage() {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    void api.get<{ data: unknown[] }>('/test/drafts?testType=ui')
      .then((r) => setCount(Array.isArray(r?.data) ? r.data.length : 0))
      .catch(() => setCount(0));
  }, []);
  return (
    <PageShell title="测试任务" subtitle="拆分草稿、审查、确认、任务清单" icon={<ListChecks size={18} />}>
      <div style={{ ...card, display: 'flex', gap: 10, alignItems: 'center' }}>
        <strong>待审草稿</strong>
        <span style={{ color: 'var(--text-secondary)' }}>{count === null ? '加载中…' : `共 ${count} 份`}</span>
      </div>
    </PageShell>
  );
}

export function TestRunsPage() {
  return (
    <PageShell title="测试运行" subtitle="运行列表/看板；点击运行进入详情，点击任务标题进入专属监控" icon={<PlayCircle size={18} />}>
      <Empty text="暂无运行记录：M2.4 接入运行列表与看板。" />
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

export function TestTaskMonitorPage({ taskNo }: { taskNo?: string }) {
  const no = taskNo || readTestTaskNo();
  return (
    <PageShell title="测试任务监控" subtitle="该任务全部运行、最新进度、KPI、缺陷与回归（深链页）" icon={<Gauge size={18} />}>
      {no ? <div style={card}>任务编号：<code>{no}</code></div> : <Empty text="缺少 taskNo：请从任务详情「打开监控视图」进入。" />}
    </PageShell>
  );
}
