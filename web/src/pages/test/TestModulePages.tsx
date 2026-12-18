/**
 * T06479（M2.1）：测试一级导航的四个二级页 + 两个深链页入口壳。
 * 具体数据/交互由 M2.2+ 逐条补齐；这里保证路由可落、深链可读、侧栏高亮正确。
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  FlaskConical, Gauge, ListChecks, Map as MapIcon, PlayCircle, CheckCircle2, AlertTriangle, Image as ImageIcon,
  FileText, Clock, Archive, ArrowUpDown, BadgeCheck, Ban, Bot, Boxes, Bug, CheckSquare, ChevronDown,
  ChevronLeft, ChevronRight, ChevronUp, ClipboardCheck, Clock3, Combine, Download, FileArchive, FileDown, FilePlus2,
  FilterX, FlipHorizontal2, FolderInput, GitCompare, LayoutGrid, List, ListPlus, ListTree, Loader2, Network, Pencil,
  Plus, RefreshCw, ScanSearch, ShieldCheck, ShieldOff, Sparkles, Split, Square, Trash2, Upload, Wrench, X,
  XCircle, Eye,
} from 'lucide-react';
import { TestIconButton } from './TestIconButton';
import { api } from '../../api/client';
import { readTestRunId, readTestTaskNo, readTestTaskType, readTestRunType, readTestMapId, readTestMapType, parseTestDeepLink, openTestDeepLink, type TestDeepLink } from '../../ui/testDeepLink';
import { scopeQuery, useActiveScope } from '../../ui/activeScope';
import { useTestType } from '../../ui/testType';
import { useProjectList } from '../../ui/projectList';
import { useTestRefresh } from '../../ui/testEvents'; // T06485：测试事件 300ms 防抖刷新
import { saveBlob } from '../../utils/download';
import { askInput } from '../../ui/dialogs'; // Electron 不支持 window.prompt，统一走自绘输入弹窗
import { TaskTagBadge } from '../../ui/TaskTagBadge'; // T07152：任务标签带颜色与图标（测试/UI/性能测试/缺陷）
// T08715：状态/粒度/健康度/优先级与任务标题去项目名——展示层统一中文口径
import {
  testArtifactStatusLabel, testGranularityLabel, testHealthLabel, testLevelLabel, stripTestTitleProject,
} from './testLabels';
// T08739：状态/优先级统一渲染为色彩标签（颜色 + 圆点/方向图标，深浅主题自动跟随）
import {
  TestAiStateBadge, TestArtifactStatusBadge, TestDraftItemStatusBadge, TestPriorityBadge,
  TestRunStatusBadge, TestTaskStatusBadge,
} from './TestBadges';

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
  const [testType] = useTestType();
  const [resolved, setResolved] = useState<ResolvedScope | null>(null);
  const [tick, setTick] = useState(0);
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:archive'] });
  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ dimension: scope.dimension, testType });
    if (scope.dimension === 'product') q.set('productKey', scope.lastProductKey);
    else q.set('projectId', scope.lastProjectId);
    void api.get<{ data: ResolvedScope }>(`/test/scopes/resolve?${q.toString()}`)
      .then((r) => { if (alive) setResolved(r?.data ?? null); })
      .catch(() => { if (alive) setResolved(null); });
    return () => { alive = false; };
  }, [scope.dimension, scope.lastProjectId, scope.lastProductKey, testType, tick]);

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
  const [testType, setTestType] = useTestType();
  return (
    <section data-t06479="test-page" style={{ padding: 20, maxWidth: 1280, margin: '0 auto' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
        {icon}
        <h1 style={{ margin: 0, fontSize: 'var(--fs-xl)' }}>{title}</h1>
        <div role="group" aria-label="测试类型切换" data-t06959="test-type-switch" style={{ display: 'inline-flex', gap: 6, marginLeft: 'auto', padding: 3, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface-2)' }}>
          {(['ui', 'performance'] as const).map((t) => (
            <TestIconButton
              key={t}
              icon={t === 'ui' ? Bot : Gauge}
              label={t === 'ui' ? 'UI 自动化' : '性能测试'}
              hint={t === 'ui' ? '切换 UI 自动化测试视图' : '切换性能测试视图'}
              text={t === 'ui' ? 'UI 自动化' : '性能测试'}
              aria-pressed={testType === t}
              data-test-type={t}
              onClick={() => setTestType(t)}
              variant={testType === t ? 'primary' : 'ghost'}
            />
          ))}
        </div>
      </header>
      <p style={{ margin: '0 0 12px', color: 'var(--text-secondary)', fontSize: 'var(--fs-s)' }}>{subtitle}</p>
      <TestScopeBanner />
      {children}
    </section>
  );
}

const card: React.CSSProperties = { border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface)' };
const issueBtn: React.CSSProperties = { border: '1px solid var(--border)', borderRadius: 6, padding: '2px 8px', background: 'var(--surface)', cursor: 'pointer', fontSize: 'var(--fs-xs)' };

function Empty({ text }: { text: string }) {
  return <div style={{ ...card, color: 'var(--text-muted)', fontSize: 'var(--fs-s)' }}>{text}</div>;
}

interface KpiBox { value: number | null; numerator: number | null; denominator: number | null; unit: string; formula: string; note?: string }
interface OverviewData {
  scope: { dimension: string; testType: string; projectId: string; productKey: string; scopeKey: string; readOnly: boolean; projectIds: string[]; reason?: string | null };
  window: { days: number; start: string; trendDays: number };
  maps: { count: number; activeIds: string[]; nodeCount: number };
  kpis: {
    coverage: { menu: KpiBox | null; page: KpiBox | null; function: KpiBox | null; weighted: KpiBox | null; execution: KpiBox | null };
    passRate: KpiBox; assertionRate: KpiBox; fpr: KpiBox; flakyRate: KpiBox; flakyCount: number; flakyEligible: number;
    optimizeRounds: KpiBox | null; cost: KpiBox; tokens: KpiBox; perPassedCase: KpiBox | null; openIssues: KpiBox; mttr: KpiBox | null;
  };
  heatmap: Array<{ id: string; code: string; title: string; level: string; parentId: string | null; health: string; taskCount: number; lastRun: { at: string; status: string } | null; covered: boolean }>;
  trend: Array<{ date: string; passRate: number | null; failed: number; runs: number; fpr: number | null }>;
  topFailures: Array<{ title: string; nodeId: string | null; nodeTitle: string; runId: string | null; failures: number }>;
  flaky: Array<{ taskId: string; nodeId: string; fingerprint: string; runs: number; passed: number; failed: number; nodeTitle: string }>;
  costs: Array<{ platform: string; model: string; node: string; tokens: number; cost: number; runs: number }>;
  performance: null | { scenarios: number; scenarioCoverage: Array<{ level: string; total: number; covered: number; rate: number | null }>; p95: number | null; throughput: number | null; errorRate: number | null; regressedCount: number; baselineCount: number };
}

interface BudgetData {
  activeRuns: number;
  monthlyCost: number;
  consecutiveFailures: number;
  circuitOpen: boolean;
  remainingRuns: number;
  remainingCost: number;
  config: { analysisMaxNodes: number; analysisTimeoutMs: number; analysisMaxTokens: number; runMaxConcurrent: number; runMonthlyCost: number; circuitFailureThreshold: number };
}

const kpiText = (k: KpiBox | null | undefined): string => {
  if (!k || k.value === null || k.value === undefined) return 'N/A';
  if (k.unit === '%') return `${(k.value * 100).toFixed(1)}%`;
  const n = Number(k.value);
  if (k.unit === '元' || k.unit === '元/用例') return `¥${n.toFixed(n < 1 ? 4 : 2)}`;
  if (k.unit === 'ms' || k.unit === 's' || k.unit === '次' || k.unit === '个' || k.unit === 'tok') return `${n.toLocaleString()} ${k.unit}`;
  return String(n);
};
const kpiSub = (k: KpiBox | null | undefined): string => (!k ? '' : k.denominator === null ? k.formula : `${k.numerator ?? 0}/${k.denominator ?? 0} · ${k.formula}`);
const HEALTH_COLOR: Record<string, string> = { green: '#12a150', red: '#d92d20', flaky: '#b26a00', stale: '#8a94a6', untested: '#c4c9d2' };

function KpiCard({ label, k, hint }: { label: string; k: KpiBox | null | undefined; hint?: string }) {
  return (
    <div style={card} data-t06501="kpi">
      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 700, marginTop: 6 }}>{kpiText(k)}</div>
      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>{hint ?? kpiSub(k)}</div>
    </div>
  );
}

/** T07006：聚合视图只按 testType 分组展示 KPI，禁止混合分母。 */
function AggregateKpiGroup({ label, data }: { label: string; data: OverviewData | null | undefined }) {
  return (
    <div style={{ ...card, display: 'grid', gap: 10 }} data-t06501="aggregate-group" data-t06501-type={label}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong>{label}</strong>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>独立分母 · 不与另一类型混算</span>
      </div>
      {data ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 10 }}>
          <KpiCard label="加权覆盖率" k={data.kpis.coverage.weighted} />
          <KpiCard label="总体通过率" k={data.kpis.passRate} />
          <KpiCard label="首次通过率 FPR" k={data.kpis.fpr} />
          <KpiCard label="Flaky 率" k={data.kpis.flakyRate} hint={`${data.kpis.flakyCount}/${data.kpis.flakyEligible} 组合`} />
          <KpiCard label="开放缺陷" k={data.kpis.openIssues} />
          <KpiCard label={`${data.window.days} 日成本`} k={data.kpis.cost} hint={kpiText(data.kpis.tokens)} />
        </div>
      ) : <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>加载中…</div>}
    </div>
  );
}

/** T07006：覆盖率热力图按 parentId 递归渲染菜单树，支持展开/折叠。 */
function CoverageTree({ nodes }: { nodes: OverviewData['heatmap'] }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const ids = new Set(nodes.map((n) => n.id));
  const childrenOf = (id: string) => nodes.filter((n) => n.parentId === id);
  const roots = nodes.filter((n) => !n.parentId || !ids.has(n.parentId));
  const toggle = (id: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const renderNode = (n: OverviewData['heatmap'][number], depth: number): ReactNode => {
    const kids = childrenOf(n.id);
    const expanded = !collapsed.has(n.id);
    return (
      <div key={n.id}>
        <div
          title={`${n.code} · 任务 ${n.taskCount} · 最近 ${n.lastRun ? `${n.lastRun.status} ${new Date(n.lastRun.at).toLocaleString()}` : '无运行'}`}
          style={{ display: 'flex', gap: 6, alignItems: 'center', padding: `3px 0 3px ${depth * 16}px`, fontSize: 12, borderTop: depth === 0 ? '1px solid var(--border)' : 'none' }}
        >
          {kids.length > 0 ? (
            <TestIconButton
              icon={expanded ? ChevronDown : ChevronRight}
              label={expanded ? '收起' : '展开'}
              hint={`${expanded ? '收起' : '展开'} ${n.title} 的子节点`}
              aria-expanded={expanded}
              onClick={() => toggle(n.id)}
              variant="ghost"
              className="mt-test-icon-btn--tree"
            />
          ) : <span style={{ width: 18 }} />}
          <span style={{ width: 8, height: 8, borderRadius: 4, background: HEALTH_COLOR[n.health] ?? '#c4c9d2', flex: '0 0 auto' }} />
          <span style={{ color: n.covered ? 'inherit' : 'var(--text-muted)' }}>{n.title}</span>
          <span style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontSize: 11 }}>{`${n.level} · ${n.taskCount} 任务`}</span>
        </div>
        {kids.length > 0 && expanded ? kids.map((kid) => renderNode(kid, depth + 1)) : null}
      </div>
    );
  };
  return <div style={{ marginTop: 8, display: 'grid', gap: 0 }} data-t06501="heatmap-tree">{roots.map((n) => renderNode(n, 0))}</div>;
}

const KNOWN_FLAKY_KEY = 'mtask.test-known-flaky';
const flakyKey = (f: OverviewData['flaky'][number]): string => `${f.taskId}|${f.nodeId}|${f.fingerprint}`;
const loadKnownFlaky = (): Record<string, true> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(KNOWN_FLAKY_KEY) ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => v === true)) as Record<string, true>;
  } catch { return {}; }
};

export function TestDashboardPage() {
  const [scope] = useActiveScope();
  const [testType, setTestTypeGlobal] = useTestType();
  const [viewMode, setViewMode] = useState<'aggregate' | 'ui' | 'performance'>(testType);
  const [days, setDays] = useState<7 | 30>(7);
  const [dataMap, setDataMap] = useState<Partial<Record<'ui' | 'performance', OverviewData>>>({});
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState<{ totalRejects: number; falsePositive: number; falsePositiveRate: number } | null>(null);
  const [budget, setBudget] = useState<BudgetData | null>(null);
  const [tick, setTick] = useState(0);
  const [costOpen, setCostOpen] = useState(true);
  const [knownFlaky, setKnownFlaky] = useState<Record<string, true>>(loadKnownFlaky);
  const [issueBusy, setIssueBusy] = useState('');
  const [issueMsg, setIssueMsg] = useState('');
  const [createdIssues, setCreatedIssues] = useState<Record<string, true>>({});

  useEffect(() => {
    if (viewMode !== 'aggregate') setViewMode(testType);
  }, [testType]);

  useEffect(() => {
    if (viewMode !== 'aggregate' && viewMode !== testType) setTestTypeGlobal(viewMode);
  }, [viewMode]);

  useEffect(() => {
    let alive = true;
    const types: Array<'ui' | 'performance'> = viewMode === 'aggregate' ? ['ui', 'performance'] : [viewMode];
    Promise.all(types.map(async (t) => {
      const q = `${scopeQuery(scope, t)}&windowDays=${days}`;
      const r = await api.get<{ data: OverviewData }>(`/test/overview?${q}`);
      return [t, r.data] as const;
    })).then((rows) => {
      if (!alive) return;
      setDataMap((prev) => ({ ...prev, ...Object.fromEntries(rows) }));
      setError('');
    }).catch((e) => { if (alive) { setError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, [scope.dimension, scope.lastProjectId, scope.lastProductKey, viewMode, days, tick]);

  const data = viewMode === 'aggregate' ? null : (dataMap[viewMode] ?? null);

  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ testType });
    if (scope.dimension === 'project' && scope.lastProjectId) q.set('projectId', scope.lastProjectId);
    void api.get<{ data: { totalRejects: number; falsePositive: number; falsePositiveRate: number } }>(`/test/incremental/stats?${q.toString()}`)
      .then((r) => { if (alive) setFeedback(r?.data ?? null); })
      .catch(() => { if (alive) setFeedback(null); });
    return () => { alive = false; };
  }, [scope.dimension, scope.lastProjectId, testType]);

  useEffect(() => {
    let alive = true;
    const projectId = scope.dimension === 'project' ? scope.lastProjectId ?? '' : '';
    if (!projectId) { setBudget(null); return; }
    const q = new URLSearchParams({ projectId, testType });
    void api.get<{ data: BudgetData }>(`/test/budget?${q.toString()}`)
      .then((r) => { if (alive) setBudget(r.data); })
      .catch(() => { if (alive) setBudget(null); });
    return () => { alive = false; };
  }, [scope.dimension, scope.lastProjectId, testType, tick]);

  const fpRate = feedback?.falsePositiveRate === undefined ? '—' : `${(feedback.falsePositiveRate * 100).toFixed(1)}%`;
  const createTopIssue = async (f: OverviewData['topFailures'][number]) => {
    if (!f.runId) { setIssueMsg('该失败没有可关联的最近运行，无法生成缺陷'); return; }
    const key = `${f.runId}|${f.title}`;
    setIssueBusy(key); setIssueMsg('');
    try {
      const r = await api.post<{ data: { issue: { id: string }; defectTaskNo?: string | null; created: boolean } }>(
        `/test/runs/${encodeURIComponent(f.runId)}/issues?testType=${testType}`,
        { severity: 'P2', title: `${f.title} 失败`, detail: `来源看板 Top 失败：节点 ${f.nodeTitle || f.nodeId || '—'}；窗口 ${days} 天；失败 ${f.failures} 次`, createTask: true },
      );
      setCreatedIssues((prev) => ({ ...prev, [key]: true }));
      setIssueMsg(r.data.created ? `已生成缺陷任务 ${r.data.defectTaskNo ?? r.data.issue.id}` : `已存在缺陷 ${r.data.defectTaskNo ?? r.data.issue.id}`);
    } catch (e) {
      setIssueMsg(`生成缺陷失败：${e instanceof Error ? e.message : String(e)}`);
    } finally { setIssueBusy(''); }
  };
  const toggleKnownFlaky = (f: OverviewData['flaky'][number]) => {
    const key = flakyKey(f);
    setKnownFlaky((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key]; else next[key] = true;
      try { localStorage.setItem(KNOWN_FLAKY_KEY, JSON.stringify(next)); } catch { /* localStorage 不可用时仅保留本次会话 */ }
      return next;
    });
  };
  const exportCosts = () => {
    if (!data) return;
    const header = ['平台', '模型', '节点', '运行数', 'tokens', '成本'];
    const lines = [header, ...data.costs.map((c) => [c.platform, c.model, c.node, String(c.runs), String(c.tokens), c.cost.toFixed(4)])]
      .map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(','));
    saveBlob(new Blob([`\ufeff${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' }), `test-costs-${data.window.start.slice(0, 10)}.csv`);
  };
  const exportWeekly = async (format: 'md' | 'pdf') => {
    try {
      const q = scopeQuery(scope, testType);
      const r = await api.getDownload(`/test/weekly-report?${q}&format=${format}`);
      saveBlob(r.blob, r.filename || `test-weekly.${format}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const trendMax = Math.max(1, ...(data?.trend.map((t) => t.passRate ?? 0) ?? [0]));
  return (
    <PageShell title="测试看板" subtitle="覆盖率、通过率、FPR、Flaky、趋势、Top 失败与成本（KPI 服务端单源）" icon={<FlaskConical size={18} />}>
      <div style={{ ...card, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }} data-t06501="toolbar">
        <div role="group" aria-label="看板视图" data-t06501="view" style={{ display: 'inline-flex', gap: 6 }}>
          {(['aggregate', 'ui', 'performance'] as const).map((v) => (
            <TestIconButton
              key={v}
              icon={v === 'aggregate' ? LayoutGrid : v === 'ui' ? Bot : Gauge}
              label={v === 'aggregate' ? '聚合' : v === 'ui' ? 'UI 自动化' : '性能测试'}
              hint={v === 'aggregate' ? '合并展示 UI 与性能 KPI' : v === 'ui' ? '查看 UI 自动化测试指标' : '查看性能测试指标'}
              aria-pressed={viewMode === v}
              onClick={() => { setViewMode(v); if (v !== 'aggregate') setTestTypeGlobal(v); }}
              variant={viewMode === v ? 'primary' : 'secondary'}
            />
          ))}
        </div>
        <select aria-label="统计周期" value={days} onChange={(e) => setDays(Number(e.target.value) === 30 ? 30 : 7)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }} data-t06501="window">
          <option value={7}>近 7 天</option>
          <option value={30}>近 30 天</option>
        </select>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{`作用域 ${data?.scope.scopeKey ?? '—'} · 窗口 ${data?.window.days ?? days} 天 · 地图 ${data?.maps.count ?? 0} 个 / 节点 ${data?.maps.nodeCount ?? 0}`}</span>
        {data?.scope.reason ? <span style={{ fontSize: 12, color: 'var(--warning)' }}>{data.scope.reason}</span> : null}
        <TestIconButton icon={FileText} label="导出周报" hint="下载 Markdown 格式周报" onClick={() => void exportWeekly('md')} data-t06504="weekly-md" className="mt-test-icon-btn--push-right" />
        <TestIconButton icon={FileDown} label="导出 PDF" hint="下载 PDF 格式周报" onClick={() => void exportWeekly('pdf')} data-t06504="weekly-pdf" />
        <TestIconButton icon={RefreshCw} label="刷新" hint="重新加载看板数据" onClick={() => setTick((n) => n + 1)} />
      </div>
      {error ? <div style={{ ...card, color: 'var(--danger)' }} data-t06501="error">{`看板加载失败：${error}`}</div> : null}
      {budget ? (
        <div style={{ ...card, display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'center' }} data-t06503="budget">
          <span style={{ fontWeight: 700 }}>预算与熔断</span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{`并发 ${budget.activeRuns}/${budget.config.runMaxConcurrent} · 当月成本 ¥${budget.monthlyCost.toFixed(2)}/${budget.config.runMonthlyCost}`}</span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{`剩余并发 ${budget.remainingRuns} · 剩余预算 ¥${budget.remainingCost}`}</span>
          <span style={{ fontSize: 12, color: budget.circuitOpen ? 'var(--danger)' : 'var(--text-secondary)' }}>{budget.circuitOpen ? `熔断中：连续失败 ${budget.consecutiveFailures} 次` : `连续失败 ${budget.consecutiveFailures}/${budget.config.circuitFailureThreshold}`}</span>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{`分析上限 ${budget.config.analysisMaxNodes} 节点 / ${Math.round(budget.config.analysisTimeoutMs / 1000)}s / ${budget.config.analysisMaxTokens.toLocaleString()} tok`}</span>
        </div>
      ) : null}
      {!data && viewMode !== 'aggregate' && !error ? <div style={card}>加载中…</div> : null}
      {viewMode === 'aggregate' ? (
        <div style={{ display: 'grid', gap: 10 }} data-t06501="aggregate">
          <AggregateKpiGroup label="UI 自动化" data={dataMap.ui} />
          <AggregateKpiGroup label="性能测试" data={dataMap.performance} />
          <div style={{ ...card, fontSize: 12, color: 'var(--text-secondary)' }}>
            聚合视图按测试类型分组展示 KPI，分母不混合；覆盖率热力图、趋势、Top 失败、Flaky、成本明细请切换到「UI 自动化」或「性能测试」查看。
          </div>
        </div>
      ) : null}
      {data ? (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 10 }}>
            <KpiCard label="加权覆盖率" k={data.kpis.coverage.weighted} />
            <KpiCard label="总体通过率" k={data.kpis.passRate} />
            <KpiCard label="首次通过率 FPR" k={data.kpis.fpr} />
            <KpiCard label="Flaky 率" k={data.kpis.flakyRate} hint={`${data.kpis.flakyCount}/${data.kpis.flakyEligible} 组合`} />
            <KpiCard label="开放缺陷" k={data.kpis.openIssues} />
            <KpiCard label={`${data.window.days} 日成本`} k={data.kpis.cost} hint={`${kpiText(data.kpis.tokens)} · 每通过用例 ${kpiText(data.kpis.perPassedCase)}`} />
            <div style={card} data-t06495="incremental-fp">
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>增量误报率</div>
              <div style={{ fontSize: 24, fontWeight: 700, marginTop: 6 }}>{fpRate}</div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>{`误报 ${feedback?.falsePositive ?? 0} / 驳回 ${feedback?.totalRejects ?? 0}`}</div>
            </div>
          </div>

          <div style={{ ...card, display: 'grid', gap: 6, fontSize: 12 }} data-t06501="coverage">
            <strong style={{ fontSize: 13 }}>分层覆盖率</strong>
            {[
              ['菜单', data.kpis.coverage.menu], ['页面', data.kpis.coverage.page], ['功能', data.kpis.coverage.function], ['执行覆盖率（7 天）', data.kpis.coverage.execution],
            ].map(([label, k]) => {
              const box = k as KpiBox | null;
              return (
                <div key={label as string} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span style={{ width: 120, color: 'var(--text-secondary)' }}>{label as string}</span>
                  <div style={{ flex: 1, height: 8, borderRadius: 4, background: 'var(--surface-2)', overflow: 'hidden' }}>
                    <div style={{ width: `${box?.value == null ? 0 : Math.min(100, box.value * 100)}%`, height: '100%', background: '#2f6fed' }} />
                  </div>
                  <span style={{ width: 64, textAlign: 'right' }}>{kpiText(box)}</span>
                  <span style={{ width: 90, color: 'var(--text-muted)', fontSize: 11 }}>{box ? `${box.numerator ?? 0}/${box.denominator ?? 0}` : ''}</span>
                </div>
              );
            })}
          </div>

          {data.performance ? (
            <div style={{ ...card, display: 'grid', gap: 8 }} data-t06501="perf-kpi">
              <strong>性能扩展</strong>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
                <span>{`场景数 ${data.performance.scenarios}`}</span>
                <span>{`P95 均值 ${data.performance.p95 === null ? 'N/A' : `${data.performance.p95} ms`}`}</span>
                <span>{`吞吐 ${data.performance.throughput === null ? 'N/A' : `${data.performance.throughput.toFixed(1)} req/s`}`}</span>
                <span>{`错误率 ${data.performance.errorRate === null ? 'N/A' : `${(data.performance.errorRate * 100).toFixed(2)}%`}`}</span>
                <span style={{ color: data.performance.regressedCount ? 'var(--danger)' : 'inherit' }}>{`regressed ${data.performance.regressedCount}`}</span>
                <span>{`基线 ${data.performance.baselineCount}`}</span>
              </div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12, color: 'var(--text-secondary)' }}>
                {data.performance.scenarioCoverage.map((c) => <span key={c.level}>{`${c.level}: ${c.rate === null ? 'N/A' : `${(c.rate * 100).toFixed(1)}%`} (${c.covered}/${c.total})`}</span>)}
              </div>
            </div>
          ) : null}

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)', gap: 10 }}>
            <div style={{ ...card, overflow: 'auto', maxHeight: 360 }} data-t06501="heatmap">
              <strong>覆盖率热力图（菜单树 · 展开/折叠）</strong>
              {data.heatmap.length === 0 ? <Empty text="active 地图暂无节点。" /> : <CoverageTree nodes={data.heatmap} />}
            </div>
            <div style={{ ...card, display: 'grid', gap: 6 }} data-t06501="trend">
              <strong>近 {data.window.trendDays} 天通过率</strong>
              {data.trend.every((t) => t.runs === 0) ? <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>窗口内暂无终态运行。</div> : (
                <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 180, paddingTop: 8 }}>
                  {data.trend.map((t) => (
                    <div key={t.date} title={`${t.date} 通过率 ${t.passRate === null ? 'N/A' : `${t.passRate}%`} · ${t.runs} runs`} style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', height: '100%' }}>
                      <div style={{ height: `${t.passRate === null ? 0 : Math.max(2, t.passRate / trendMax * 100)}%`, background: t.failed > 0 ? '#b26a00' : '#2f6fed', borderRadius: 2 }} />
                    </div>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-muted)' }}><span>{data.trend[0]?.date}</span><span>{data.trend.at(-1)!?.date}</span></div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 10 }}>
            <div style={{ ...card, overflow: 'auto', maxHeight: 320 }} data-t06501="top-failures">
              <strong>Top 失败</strong>
              {issueMsg ? <div role="status" style={{ marginTop: 6, fontSize: 12, color: issueMsg.includes('失败') ? 'var(--danger)' : 'var(--text-secondary)' }}>{issueMsg}</div> : null}
              {data.topFailures.length === 0 ? <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-muted)' }}>窗口内无失败断言。</div> : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginTop: 8 }}>
                  <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>断言</th><th>节点</th><th>次数</th><th>操作</th></tr></thead>
                  <tbody>{data.topFailures.map((f, i) => {
                    const key = `${f.runId ?? ''}|${f.title}`;
                    return (
                      <tr key={`${f.title}-${i}`} style={{ borderTop: '1px solid var(--border)' }}>
                        <td>{f.title}</td><td>{f.nodeTitle || '—'}</td><td>{f.failures}</td>
                        <td>
                          <TestIconButton
                            icon={createdIssues[key] ? CheckCircle2 : Bug}
                            label={createdIssues[key] ? '已生成缺陷' : '生成缺陷'}
                            hint={createdIssues[key] ? '该失败已创建缺陷任务' : '按最近失败运行创建缺陷任务'}
                            data-t06501="top-failure-issue"
                            disabled={!f.runId || issueBusy === key || Boolean(createdIssues[key])}
                            loading={issueBusy === key}
                            onClick={() => void createTopIssue(f)}
                            variant={createdIssues[key] ? 'success' : 'secondary'}
                          />
                        </td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              )}
            </div>
            <div style={{ ...card, overflow: 'auto', maxHeight: 320 }} data-t06501="flaky">
              <strong>Flaky 组合（7 天）</strong>
              {data.flaky.length === 0 ? <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-muted)' }}>无翻转组合。</div> : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginTop: 8 }}>
                  <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>节点</th><th>指纹</th><th>pass/fail</th><th>操作</th></tr></thead>
                  <tbody>{data.flaky.map((f) => {
                    const marked = Boolean(knownFlaky[flakyKey(f)]);
                    return (
                      <tr key={`${f.taskId}-${f.nodeId}-${f.fingerprint}`} style={{ borderTop: '1px solid var(--border)' }}>
                        <td>{f.nodeTitle || f.nodeId.slice(0, 8)}{marked ? <span style={{ marginLeft: 6, color: 'var(--warning)' }}>已知不稳定</span> : null}</td>
                        <td style={{ fontFamily: 'monospace' }}>{f.fingerprint.slice(0, 10)}…</td><td>{`${f.passed}/${f.failed}`}</td>
                        <td>
                          <TestIconButton
                            icon={marked ? ShieldOff : ShieldCheck}
                            label={marked ? '取消标记' : '标记已知'}
                            hint={marked ? '取消该 Flaky 组合的已知标记' : '把该组合标记为已知不稳定'}
                            data-t06501="flaky-known"
                            onClick={() => toggleKnownFlaky(f)}
                            variant={marked ? 'warning' : 'secondary'}
                          />
                        </td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              )}
            </div>
          </div>

          <div style={{ ...card, overflow: 'auto' }} data-t06501="costs">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong>成本表</strong>
              <TestIconButton icon={costOpen ? ChevronUp : ChevronDown} label={costOpen ? '收起' : '展开'} hint={costOpen ? '收起成本表明细' : '展开成本表明细'} onClick={() => setCostOpen((v) => !v)} data-t06501="cost-toggle" variant="ghost" />
              <TestIconButton icon={Download} label="导出 CSV" hint="下载成本明细 CSV" onClick={exportCosts} data-t06501="cost-export" />
            </div>
            {!costOpen ? <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-muted)' }}>成本表已收起。</div> : data.costs.length === 0 ? <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-muted)' }}>窗口内暂无成本数据（N/A，不显示 0）。</div> : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginTop: 8 }}>
                <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>平台</th><th>模型</th><th>节点</th><th>运行</th><th>tokens</th><th>成本</th></tr></thead>
                <tbody>{data.costs.map((c, i) => <tr key={`${c.platform}-${c.model}-${c.node}-${i}`} style={{ borderTop: '1px solid var(--border)' }}><td>{c.platform || '—'}</td><td>{c.model || '—'}</td><td>{c.node || '—'}</td><td>{c.runs}</td><td>{c.tokens.toLocaleString()}</td><td>{`¥${c.cost.toFixed(2)}`}</td></tr>)}</tbody>
              </table>
            )}
          </div>
        </>
      ) : null}
    </PageShell>
  );
}

interface PerfMapRow { id: string; version: string; status: string; is_active: number; node_count?: number; service_count?: number; api_count?: number; transaction_count?: number; updated_at?: string }
interface PerfNodeHealth {
  runId: string;
  status: string;
  gateResult: string;
  p95Ms: number;
  errRateDefectPct: number;
  samples: number;
  createdAt: string;
}
interface PerfNodeRow {
  id: string; level: string; code: string; title: string; environment?: string; method?: string; path?: string;
  transaction_name?: string; source_refs?: string; needs_review?: number; confidence?: number; fingerprint?: string; parent_id?: string;
  /** T06656：来自 perf_runs.node_code 的「性能体检」只读摘要；null=未跑过。 */
  perf_health?: PerfNodeHealth | null;
}
interface PerfScenarioRow { id: string; name: string; environment: string; load_model: string; concurrency: number; duration_sec: number; status: string; version: number; fingerprint: string }
interface PerfBaselineRow { scenarioId: string; scenarioName?: string; mapId?: string; environment: string; fingerprint: string; runId: string; metrics: Record<string, unknown>; updatedAt?: string }

const btn = (bg: string): React.CSSProperties => ({ padding: '4px 10px', borderRadius: 7, border: 0, background: bg, color: '#fff', cursor: 'pointer', fontSize: 12 });

function InlineLoadError({ text, retryLabel, onRetry, attr }: { text: string; retryLabel: string; onRetry: () => void; attr: string }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', color: 'var(--danger)', fontSize: 13 }} role="alert" data-t06493={attr}>
      <span>{text}</span>
      <TestIconButton icon={RefreshCw} label={retryLabel} hint="重新加载失败的数据" onClick={onRetry} />
    </div>
  );
}

const mapMsgTone = (msg: string): string => {
  if (/^(失败|校验失败)/.test(msg)) return 'var(--danger)';
  if (/[1-9]\d* 项待修/.test(msg) || msg.includes('已存在')) return 'var(--warning)';
  return '#12a150';
};

type MapViewMode = 'menu' | 'capability' | 'service';
const MAP_VIEW_LABEL: Record<MapViewMode, string> = { menu: '菜单树', capability: '能力图', service: '服务图' };

function MapViewSwitch({ value, onChange }: { readonly value: MapViewMode; readonly onChange: (v: MapViewMode) => void }) {
  return (
    <div role="tablist" aria-label="地图视图" data-t06493="map-view-switch" style={{ display: 'inline-flex', gap: 2, padding: 2, borderRadius: 8, background: 'var(--surface-2)' }}>
      {(['menu', 'capability', 'service'] as const).map((v) => (
        <TestIconButton
          key={v}
          icon={v === 'menu' ? ListTree : v === 'capability' ? Network : Boxes}
          label={MAP_VIEW_LABEL[v]}
          hint={`切换为${MAP_VIEW_LABEL[v]}视图`}
          text={MAP_VIEW_LABEL[v]}
          role="tab"
          aria-selected={value === v}
          data-t06493={`map-view-${v}`}
          onClick={() => onChange(v)}
          variant={value === v ? 'primary' : 'ghost'}
        />
      ))}
    </div>
  );
}

const healthDot = (health?: string) => (
  <span
    aria-label={`健康度 ${testHealthLabel(health)}`}
    style={{
      display: 'inline-block', width: 8, height: 8, borderRadius: 4, flex: '0 0 auto',
      background: health === 'green' ? '#12a150' : health === 'red' ? '#d92d20' : health === 'flaky' ? '#f79009' : 'var(--text-muted)',
    }}
  />
);

interface TreeNode { node: UiNodeRow; children: TreeNode[] }
function buildNodeTree(nodes: UiNodeRow[]): TreeNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string, UiNodeRow[]>();
  const roots: UiNodeRow[] = [];
  for (const n of nodes) {
    if (n.parent_id && byId.has(n.parent_id)) {
      const list = children.get(n.parent_id) ?? [];
      list.push(n);
      children.set(n.parent_id, list);
    } else roots.push(n);
  }
  const walk = (n: UiNodeRow): TreeNode => ({
    node: n,
    children: (children.get(n.id) ?? []).slice().sort((a, b) => String(a.title).localeCompare(String(b.title))).map(walk),
  });
  return roots.slice().sort((a, b) => String(a.title).localeCompare(String(b.title))).map(walk);
}

function confidenceSummary(nodes: Array<{ confidence?: number }>): string {
  let high = 0; let mid = 0; let low = 0;
  for (const n of nodes) {
    const c = Number.isFinite(n.confidence) ? Number(n.confidence) : 0;
    if (c >= 0.8) high += 1; else if (c >= 0.6) mid += 1; else low += 1;
  }
  return `高 ${high} / 中 ${mid} / 低 ${low}`;
}

function MapTreeNode({ item, depth, selectedId, onSelect }: { readonly item: TreeNode; readonly depth: number; readonly selectedId: string; readonly onSelect: (n: UiNodeRow) => void }) {
  const [open, setOpen] = useState(true);
  const hasChildren = item.children.length > 0;
  return (
    <div style={{ marginLeft: depth ? 14 : 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 6px', borderRadius: 6, background: selectedId === item.node.id ? 'var(--surface-2)' : 'transparent' }}>
        {hasChildren ? (
          <TestIconButton
            icon={open ? ChevronDown : ChevronRight}
            label={open ? '折叠' : '展开'}
            hint={`${open ? '折叠' : '展开'} ${item.node.title} 的子节点`}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            variant="ghost"
            className="mt-test-icon-btn--tree"
          />
        ) : <span style={{ width: 16 }} />}
        {healthDot(item.node.health)}
        <button
          type="button"
          data-node-id={item.node.id}
          onClick={() => onSelect(item.node)}
          style={{ border: 0, background: 'transparent', textAlign: 'left', cursor: 'pointer', padding: 0, color: 'inherit', fontSize: 13, flex: 1 }}
        >
          <span>{item.node.title}</span>
          <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--text-muted)' }}>{item.node.level}</span>
        </button>
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{Number(item.node.confidence ?? 0) >= 0.8 ? '置信度高' : '置信度待审'}</span>
      </div>
      {hasChildren && open ? item.children.map((c) => <MapTreeNode key={c.node.id} item={c} depth={depth + 1} selectedId={selectedId} onSelect={onSelect} />) : null}
    </div>
  );
}

function MapTree({ roots, selectedId, onSelect }: { readonly roots: TreeNode[]; readonly selectedId: string; readonly onSelect: (n: UiNodeRow) => void }) {
  return (
    <div data-t06493="map-tree" style={{ padding: 4 }}>
      {roots.length === 0 ? <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>暂无节点</div> : roots.map((r) => <MapTreeNode key={r.node.id} item={r} depth={0} selectedId={selectedId} onSelect={onSelect} />)}
    </div>
  );
}

function MapStatusBar({ nodeCount, pageCount, coveredPages, coverageLabel = '页面', scenarios, confidence, updatedAt }: {
  readonly nodeCount: number; readonly pageCount: number; readonly coveredPages: number; readonly coverageLabel?: string;
  readonly scenarios: number; readonly confidence: string; readonly updatedAt?: string;
}) {
  return (
    <div data-t06493="map-status-bar" style={{ display: 'flex', gap: 18, flexWrap: 'wrap', padding: '8px 10px', marginTop: 8, borderRadius: 8, background: 'var(--surface-2)', fontSize: 12, color: 'var(--text-secondary)' }}>
      <span>{`节点总数 ${nodeCount}`}</span>
      <span>{`${coverageLabel} ${pageCount} · 已覆盖 ${coveredPages}`}</span>
      <span>{`场景覆盖 ${scenarios}`}</span>
      <span>{`置信度分布 ${confidence}`}</span>
      <span>{`最近分析 ${updatedAt ? new Date(updatedAt).toLocaleString() : '—'}`}</span>
    </div>
  );
}

/** T06493（M3.6）：性能地图（service/api/transaction）与场景配置入口。 */
/** T06854（P1 / AC-37）：产品地图面板——rollup 状态、立即重建、节点与变体抽屉。 */
function ProductMapPanel({ productKey }: { readonly productKey: string }) {
  interface ProductMapRow { id: string; version: string; status: string; is_active: number; node_count: number; source_json: string }
  interface ProductNode { id: string; level: string; code: string; title: string; health: string; variants_json: string }
  interface VariantRow { projectId: string; projectName: string; title: string; route: string; health: string }
  const [maps, setMaps] = useState<ProductMapRow[]>([]);
  const [activeId, setActiveId] = useState('');
  const [nodes, setNodes] = useState<ProductNode[]>([]);
  const [variantNode, setVariantNode] = useState<ProductNode | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [tick, setTick] = useState(0);
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:maps'] });

  useEffect(() => {
    let alive = true;
    void api.get<{ data: ProductMapRow[] }>(`/test/maps?testType=ui&productKey=${encodeURIComponent(productKey)}&mapScope=product&limit=50`)
      .then((r) => {
        if (!alive) return;
        const list = Array.isArray(r?.data) ? r.data : [];
        setMaps(list);
        setActiveId((cur) => (cur && list.some((m) => m.id === cur) ? cur : (list.find((m) => Number(m.is_active) === 1)?.id ?? list[0]?.id ?? '')));
      })
      .catch((e) => { if (alive) setMsg(`产品地图加载失败：${e instanceof Error ? e.message : String(e)}`); });
    return () => { alive = false; };
  }, [productKey, tick]);

  useEffect(() => {
    if (!activeId) { setNodes([]); return undefined; }
    let alive = true;
    // 读取详情会触发服务端惰性 stale 校验（AC-37：源项目地图发布后产品地图自动标 stale）
    void api.get<{ data: { nodes?: ProductNode[] } }>(`/test/maps/${activeId}?testType=ui`)
      .then((r) => { if (alive) setNodes(Array.isArray(r?.data?.nodes) ? r.data.nodes : []); })
      .catch(() => { if (alive) setNodes([]); });
    return () => { alive = false; };
  }, [activeId, tick]);

  const active = maps.find((m) => m.id === activeId);
  let sourceCount = 0;
  try { sourceCount = (JSON.parse(active?.source_json ?? '{}') as { maps?: unknown[] }).maps?.length ?? 0; } catch { sourceCount = 0; }
  const stale = active?.status === 'stale';
  let variants: VariantRow[] = [];
  if (variantNode) {
    try { variants = JSON.parse(variantNode.variants_json) as VariantRow[]; } catch { variants = []; }
  }

  const rollup = async (draft = false) => {
    setBusy(true);
    setMsg('');
    try {
      const r = await api.post<{ data: { version: string; nodeCount: number; variantCount: number; status: string } }>('/test/maps/rollup', {
        productKey, testType: 'ui', ...(draft ? { draft: true } : {}),
      });
      setMsg(draft
        ? `已生成草稿版本 ${r.data.version}（${r.data.nodeCount} 节点）：可人工校正节点后发布`
        : `已重建 ${r.data.version}：${r.data.nodeCount} 节点 / ${r.data.variantCount} 变体`);
      setTick((n) => n + 1);
    } catch (e) {
      setMsg(`重建失败：${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  return (
    <div style={{ ...card, display: 'grid', gap: 8 }} data-t06854="product-map">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong>{`产品地图 · ${productKey}`}</strong>
        <select aria-label="产品地图版本" value={activeId} onChange={(e) => setActiveId(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
          {maps.length === 0 ? <option value="">暂无产品地图</option> : maps.map((m) => <option key={m.id} value={m.id}>{`${m.version} · ${testArtifactStatusLabel(m.status)}${Number(m.is_active) === 1 ? ' · active' : ''} · ${m.node_count ?? 0} 节点`}</option>)}
        </select>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{active ? `来源项目 ${sourceCount} 个` : ''}</span>
        <TestIconButton icon={RefreshCw} label="重建地图" hint="重建产品地图并生成新版本" disabled={busy} loading={busy} onClick={() => void rollup()} data-t06854="rollup" variant="warning" />
        {/* T06855 P2：先出草稿版本，人工校正节点（PATCH /maps/:id/nodes）后再发布 */}
        <TestIconButton icon={FilePlus2} label="草稿版本" hint="先生成可人工校正的草稿版本" disabled={busy} onClick={() => void rollup(true)} data-t06855="rollup-draft" />
        {msg ? <span role="status" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{msg}</span> : null}
      </div>
      {stale ? <div role="alert" style={{ fontSize: 12, color: 'var(--warning)' }}>产品地图已过期：源项目地图已更新。点击「立即重建」生成新版本；重建期间当前版本仍可读。</div> : null}
      {nodes.length > 0 ? (
        <div style={{ maxHeight: 320, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8 }} data-t06854="product-nodes">
          {nodes.map((n) => {
            let count = 0;
            try { count = (JSON.parse(n.variants_json) as unknown[]).length; } catch { count = 0; }
            return (
              <button key={n.id} type="button" onClick={() => setVariantNode(n)} style={{ display: 'flex', gap: 8, width: '100%', textAlign: 'left', padding: '5px 8px', background: 'none', border: 0, borderBottom: '1px solid var(--border)', cursor: 'pointer', color: 'inherit', fontSize: 12 }}>
                <span style={{ color: 'var(--text-secondary)', width: 78 }}>{testLevelLabel(n.level)}</span>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.title}</span>
                <span style={{ color: n.health === 'red' ? 'var(--danger)' : n.health === 'flaky' ? 'var(--warning)' : 'var(--text-secondary)' }}>{testHealthLabel(n.health)}</span>
                <span style={{ color: 'var(--text-secondary)' }}>{`${count} 变体`}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      {variantNode ? (
        <div role="dialog" aria-label="变体抽屉" data-t06854="variant-drawer" onMouseDown={(e) => { if (e.target === e.currentTarget) setVariantNode(null); }} onKeyDown={(e) => { if (e.key === 'Escape') setVariantNode(null); }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', zIndex: 50, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(720px, 100%)', maxHeight: '60vh', overflow: 'auto', background: 'var(--surface)', borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <strong>{`变体：${variantNode.title}`}</strong>
              <TestIconButton icon={X} label="关闭" hint="关闭变体抽屉" onClick={() => setVariantNode(null)} className="mt-test-icon-btn--push-right" variant="ghost" />
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '6px 0' }}>{`${variantNode.code} · ${variants.length} 个来源`}</div>
            {variants.map((v, i) => (
              <div key={`${v.projectName}-${i}`} style={{ borderTop: '1px solid var(--border)', padding: '6px 0', fontSize: 12 }}>
                <div><strong>{v.projectName || '(未知项目)'}</strong> <span style={{ color: 'var(--text-secondary)' }}>{testHealthLabel(v.health)}</span></div>
                <div>{v.title}</div>
                {v.route ? <div style={{ color: 'var(--text-secondary)', fontFamily: 'monospace' }}>{v.route}</div> : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function TestMapPage() {
  const [scope] = useActiveScope();
  const [testType] = useTestType();
  const [uiMaps, setUiMaps] = useState<TestMapRow[]>([]);
  const [uiActiveId, setUiActiveId] = useState('');
  const [uiNodes, setUiNodes] = useState<UiNodeRow[]>([]);
  const [uiNodesLoading, setUiNodesLoading] = useState(false);
  const [uiNodesError, setUiNodesError] = useState('');
  const [uiLoading, setUiLoading] = useState(true);
  const [uiBusy, setUiBusy] = useState(false);
  const [uiMsg, setUiMsg] = useState('');
  const [uiError, setUiError] = useState('');
  const [uiSelectedNode, setUiSelectedNode] = useState('');
  const [uiEditTitle, setUiEditTitle] = useState('');
  const [uiTombstones, setUiTombstones] = useState<Array<{ code: string; reason?: string; replaced_by?: string; created_at?: string }>>([]);
  const [uiDiffBase, setUiDiffBase] = useState('');
  const [uiDiff, setUiDiff] = useState<string>('');
  const [mapView, setMapView] = useState<MapViewMode>('menu');
  const [splitPct, setSplitPct] = useState(55);
  const splitRef = useRef<HTMLDivElement>(null);
  const splitDragging = useRef(false);
  const [uiAddLevel, setUiAddLevel] = useState('page');
  const [uiAddTitle, setUiAddTitle] = useState('');
  const [uiAddParent, setUiAddParent] = useState('');
  const [uiAddOpen, setUiAddOpen] = useState(false);
  const [uiSplitTitles, setUiSplitTitles] = useState('');
  const [uiSplitOpen, setUiSplitOpen] = useState(false);
  // T08714：AI 分析 UI 地图前先定拆分范围——按 PRD 精准拆分（默认）或整工作空间拆分（仅产品类项目）
  // T08887：新增「按 PRD 功能点拆分」——PRD 属后端业务逻辑（不新增页面）时，页面级拆分必然跑偏
  const [uiScopeOpen, setUiScopeOpen] = useState(false);
  const [uiScopeMode, setUiScopeMode] = useState<'prd' | 'prd-points' | 'workspace'>('prd');
  const [uiScopeLoading, setUiScopeLoading] = useState(false);
  const [uiScopeError, setUiScopeError] = useState('');
  const [uiPrdDocs, setUiPrdDocs] = useState<Array<{ id: string; filename: string; status: string; content_chars: number }>>([]);
  const [uiPrdId, setUiPrdId] = useState('');
  const [uiProductKey, setUiProductKey] = useState('');
  const [uiScopeLabel, setUiScopeLabel] = useState('');
  const uiScopeProjectRef = useRef(scope.lastProjectId);
  const uiScopeRequestRef = useRef(0);
  // 切换项目时清空上一项目的拆分口径/PRD/产品标签，避免弹窗显示 A 的 PRD 或让 B 误选 workspace。
  useEffect(() => {
    uiScopeProjectRef.current = scope.lastProjectId;
    uiScopeRequestRef.current += 1;
    setUiScopeOpen(false);
    setUiScopeMode('prd');
    setUiScopeLoading(false);
    setUiScopeError('');
    setUiPrdDocs([]);
    setUiPrdId('');
    setUiProductKey('');
    setUiScopeLabel('');
    setUiBusy(false);
    setUiMsg('');
  }, [scope.lastProjectId]);
  const [maps, setMaps] = useState<PerfMapRow[]>([]);
  const [mapsLoading, setMapsLoading] = useState(true);
  const [mapsError, setMapsError] = useState('');
  const [activeId, setActiveId] = useState('');
  const [nodes, setNodes] = useState<PerfNodeRow[]>([]);
  const [nodesLoading, setNodesLoading] = useState(false);
  const [nodesError, setNodesError] = useState('');
  const [perfSelectedNode, setPerfSelectedNode] = useState('');
  const [scenarios, setScenarios] = useState<PerfScenarioRow[]>([]);
  const [scenariosLoading, setScenariosLoading] = useState(false);
  const [scenariosError, setScenariosError] = useState('');
  const [baselines, setBaselines] = useState<PerfBaselineRow[]>([]);
  const [baselinesLoading, setBaselinesLoading] = useState(false);
  const [baselinesError, setBaselinesError] = useState('');
  const [tick, setTick] = useState(0);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [showBuild, setShowBuild] = useState(false);
  const scenarioDirtyRef = useRef(false);
  const [nodesText, setNodesText] = useState('[\n  {"level":"service","code":"svc.example","title":"示例服务","environment":"prod","sourceRefs":["manual:input"]},\n  {"level":"api","code":"api.example.get","title":"示例接口","environment":"prod","method":"GET","path":"/api/example","serviceCode":"svc.example","sourceRefs":["manual:input"]}\n]');
  const [scenarioText, setScenarioText] = useState('');
  const canBuild = scope.dimension === 'project' && Boolean(scope.lastProjectId);
  const uiScopeQs = scope.dimension === 'product' && scope.lastProductKey
    ? `&productKey=${encodeURIComponent(scope.lastProductKey)}`
    : (scope.dimension === 'project' && scope.lastProjectId ? `&projectId=${encodeURIComponent(scope.lastProjectId)}` : '');
  const buildHint = canBuild ? '' : (scope.dimension === 'product' ? '产品维度只读；切回项目维度并选择具体项目后可生成地图。' : '请先在顶栏选择具体项目后可生成地图。');
  const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:maps', 'test:scenarios'] });

  useEffect(() => {
    if (testType !== 'ui') { setUiLoading(false); return undefined; }
    let alive = true;
    setUiLoading(true);
    setUiError('');
    void api.get<{ data: TestMapRow[] }>(`/test/maps?testType=ui${uiScopeQs}`)
      .then((r) => {
        if (!alive) return;
        const list = Array.isArray(r?.data) ? r.data : [];
        setUiMaps(list);
        setUiActiveId((cur) => (cur && list.some((m) => m.id === cur) ? cur : (list.find((m) => Number(m.is_active) === 1)?.id ?? list[0]?.id ?? '')));
      })
      .catch((e) => { if (alive) { setUiMaps([]); setUiError(errorText(e)); } })
      .finally(() => { if (alive) setUiLoading(false); });
    return () => { alive = false; };
  }, [tick, uiScopeQs, testType]);
  useEffect(() => {
    if (testType !== 'ui' || !uiActiveId) { setUiNodes([]); setUiNodesError(''); return undefined; }
    let alive = true;
    setUiNodesLoading(true);
    setUiNodesError('');
    void api.get<{ data: { nodes?: UiNodeRow[] } }>(`/test/maps/${encodeURIComponent(uiActiveId)}?testType=ui`)
      .then((r) => { if (alive) setUiNodes(Array.isArray(r?.data?.nodes) ? r.data.nodes : []); })
      .catch((e) => { if (alive) { setUiNodes([]); setUiNodesError(errorText(e)); } })
      .finally(() => { if (alive) setUiNodesLoading(false); });
    return () => { alive = false; };
  }, [uiActiveId, tick, testType]);
  useEffect(() => {
    if (testType !== 'performance') { setMapsLoading(false); return undefined; }
    let alive = true;
    setMapsLoading(true);
    setMapsError('');
    void api.get<{ data: PerfMapRow[] }>('/test/maps?testType=performance')
      .then((r) => {
        if (!alive) return;
        const list = Array.isArray(r?.data) ? r.data : [];
        setMaps(list);
        const requested = readTestMapId();
        setActiveId((cur) => (cur && list.some((m) => m.id === cur) ? cur : (requested && list.some((m) => m.id === requested) ? requested : (list.find((m) => Number(m.is_active) === 1)?.id ?? list[0]?.id ?? ''))));
      })
      .catch((e) => { if (alive) setMapsError(errorText(e)); })
      .finally(() => { if (alive) setMapsLoading(false); });
    return () => { alive = false; };
  }, [tick, testType]);

  useEffect(() => {
    if (testType !== 'performance' || !activeId) { setNodes([]); setNodesError(''); setNodesLoading(false); return; }
    let alive = true;
    setNodes([]);
    setNodesLoading(true);
    setNodesError('');
    void api.get<{ data: { nodes?: PerfNodeRow[] } }>(`/test/maps/${activeId}?testType=performance`)
      .then((r) => { if (alive) setNodes(Array.isArray(r?.data?.nodes) ? r.data.nodes : []); })
      .catch((e) => { if (alive) { setNodes([]); setNodesError(errorText(e)); } })
      .finally(() => { if (alive) setNodesLoading(false); });
    return () => { alive = false; };
  }, [activeId, tick, testType]);

  useEffect(() => {
    if (testType !== 'performance' || !activeId) { setScenarios([]); setScenariosError(''); setScenariosLoading(false); return; }
    let alive = true;
    setScenarios([]);
    setScenariosLoading(true);
    setScenariosError('');
    void api.get<{ data: PerfScenarioRow[] }>(`/test/performance/scenarios?mapId=${encodeURIComponent(activeId)}`)
      .then((r) => { if (alive) setScenarios(Array.isArray(r?.data) ? r.data : []); })
      .catch((e) => { if (alive) { setScenarios([]); setScenariosError(errorText(e)); } })
      .finally(() => { if (alive) setScenariosLoading(false); });
    return () => { alive = false; };
  }, [activeId, tick, testType]);

  useEffect(() => {
    if (testType !== 'performance' || !activeId) { setBaselines([]); setBaselinesError(''); setBaselinesLoading(false); return; }
    let alive = true;
    setBaselines([]);
    setBaselinesLoading(true);
    setBaselinesError('');
    void api.get<{ data: PerfBaselineRow[] }>(`/test/performance/baselines?mapId=${encodeURIComponent(activeId)}`)
      .then((r) => { if (alive) setBaselines(Array.isArray(r?.data) ? r.data : []); })
      .catch((e) => { if (alive) { setBaselines([]); setBaselinesError(errorText(e)); } })
      .finally(() => { if (alive) setBaselinesLoading(false); });
    return () => { alive = false; };
  }, [activeId, tick, testType]);

  useEffect(() => { scenarioDirtyRef.current = false; }, [activeId]);
  useEffect(() => {
    const mapId = readTestMapId();
    if (mapId && readTestMapType() === 'ui') {
      setUiActiveId(mapId);
      setMsg('已定位 UI 地图深链；可在上方版本下拉继续切换。');
    }
  }, []);
  useEffect(() => {
    const apply = (link: TestDeepLink | null) => {
      if (!link || link.tab !== 'test-map') return;
      if (link.testType === 'ui') {
        if (link.mapId) {
          setUiActiveId(link.mapId);
          setMsg('已定位 UI 地图深链；可在上方版本下拉继续切换。');
        }
        return;
      }
      if (!maps.some((m) => m.id === link.mapId)) {
        setMsg('深链地图不可用：不存在、已归档或不是性能地图。');
        return;
      }
      setMsg('');
      scenarioDirtyRef.current = false;
      setActiveId(link.mapId);
    };
    const onNavigate = (e: Event) => apply(((e as CustomEvent<{ link?: TestDeepLink }>).detail?.link) ?? null);
    const onLocation = () => apply(parseTestDeepLink(`${location.pathname}${location.hash}${location.search}`));
    globalThis.addEventListener('mtaskNavigate', onNavigate);
    globalThis.addEventListener('hashchange', onLocation);
    globalThis.addEventListener('popstate', onLocation);
    return () => {
      globalThis.removeEventListener('mtaskNavigate', onNavigate);
      globalThis.removeEventListener('hashchange', onLocation);
      globalThis.removeEventListener('popstate', onLocation);
    };
  }, [maps]);
  useEffect(() => {
    if (scenarioDirtyRef.current) return;
    const svc = nodes.find((n) => n.level === 'service');
    const apiNode = nodes.find((n) => n.level === 'api');
    if (!activeId || !svc) { setScenarioText(''); return; }
    setScenarioText(JSON.stringify({
      mapId: activeId, serviceNodeId: svc.id, ...(apiNode ? { apiNodeId: apiNode.id } : {}),
      name: '基线场景', environment: svc.environment || 'prod', loadModel: 'constant',
      concurrency: 10, durationSec: 120, rampUpSec: 0, thinkTimeMs: 100,
      datasetJson: {}, thresholdsJson: { p95: 500, errorRate: 0.01 },
    }, null, 2));
  }, [activeId, nodes]);

  useEffect(() => {
    if (!canBuild) setShowBuild(false);
  }, [canBuild]);

  const active = maps.find((m) => m.id === activeId);
  const uiActive = uiMaps.find((m) => m.id === uiActiveId);
  const failText = (e: unknown) => `失败：${e instanceof Error ? e.message : String(e)}`;

  /** 性能地图 AI 分析：后端扫描 OpenAPI/后端路由生成 draft，前端轮询 job 进度 */
  const analyzeMap = async () => {
    if (!canBuild) { setMsg('失败：请先在顶栏选择具体项目，再分析性能地图'); return; }
    setBusy(true); setMsg('正在发现服务与 API…');
    try {
      const r = await api.post<{ data: { jobId: string; mapId: string; status: string; phase: string; progress: number; nodeCount: number; error: string } }>('/test/maps/analyze', {
        projectId: scope.lastProjectId, testType: 'performance',
      });
      let job = r.data;
      while (job.status === 'running') {
        await new Promise((resolve) => setTimeout(resolve, 800));
        const s = await api.get<{ data: typeof job }>(`/test/maps/analyze/${job.jobId}?testType=performance`);
        job = s.data;
        setMsg(`${job.phase} · ${job.progress}%`);
      }
      if (job.status === 'failed') { setMsg(`分析失败：${job.error || '未发现可分析的节点'}`); return; }
      setActiveId(job.mapId);
      setMsg(`性能地图分析完成：${job.nodeCount} 个节点（draft；补录事务节点并通过校验后可发布）`);
      setTick((n) => n + 1);
    } catch (e) { setMsg(failText(e)); } finally { setBusy(false); }
  };

  /** T08714：点「AI 分析 UI 地图」先弹范围选择——默认按 PRD 精准拆分；产品类项目可选整工作空间。 */
  const openUiScopeDialog = async () => {
    if (!canBuild) { setUiMsg('失败：请先在顶栏选择具体项目，再分析 UI 地图'); return; }
    const projectId = scope.lastProjectId;
    const requestId = ++uiScopeRequestRef.current;
    setUiScopeOpen(true);
    setUiScopeLoading(true);
    setUiScopeError('');
    try {
      const [projects, docs] = await Promise.all([
        api.get<Array<{ id: string; product_key?: string }>>('/projects'),
        api.get<Array<{ id: string; filename: string; status: string; content_chars: number }>>(`/plans/prd-docs?projectId=${encodeURIComponent(projectId)}`),
      ]);
      if (uiScopeProjectRef.current !== projectId || uiScopeRequestRef.current !== requestId) return;
      const current = Array.isArray(projects) ? projects.find((p) => p.id === projectId) : undefined;
      const pk = String(current?.product_key ?? '').trim();
      const list = Array.isArray(docs) ? docs : [];
      setUiProductKey(pk);
      setUiPrdDocs(list);
      setUiPrdId((cur) => (cur && list.some((d) => d.id === cur) ? cur : (list[0]?.id ?? '')));
      setUiScopeMode(list.length === 0 && pk ? 'workspace' : 'prd');
    } catch (e) {
      if (uiScopeProjectRef.current !== projectId || uiScopeRequestRef.current !== requestId) return;
      setUiScopeError(`PRD 文档加载失败：${e instanceof Error ? e.message : String(e)}`);
      setUiPrdDocs([]);
      setUiPrdId('');
      setUiProductKey('');
    } finally {
      if (uiScopeProjectRef.current === projectId && uiScopeRequestRef.current === requestId) {
        setUiScopeLoading(false);
      }
    }
  };

  /** UI 地图 AI 分析：与性能地图共用异步 job 协议，但固定 testType=ui（M1.1 主流程入口）。 */
  const analyzeUiMap = async () => {
    if (!canBuild) { setUiMsg('失败：请先在顶栏选择具体项目，再分析 UI 地图'); return; }
    if (uiScopeMode !== 'workspace' && !uiPrdId) { setUiScopeError('请选择一份 PRD 文档；该项目没有 PRD 时，请先在「项目计划 → PRD」导入'); return; }
    const projectId = scope.lastProjectId;
    const prdLabel = uiPrdDocs.find((d) => d.id === uiPrdId)?.filename ?? '';
    const modeLabel = uiScopeMode === 'prd'
      ? `基于 PRD《${prdLabel}》精准拆分`
      : uiScopeMode === 'prd-points'
        ? `基于 PRD《${prdLabel}》功能点拆分`
        : `工作空间整体拆分（产品 ${uiProductKey || '—'}）`;
    setUiScopeOpen(false);
    setUiScopeLabel(modeLabel);
    setUiBusy(true); setUiMsg(`${modeLabel}：正在发现菜单、页面与功能点…`);
    try {
      const r = await api.post<{ data: { jobId: string; mapId: string; status: string; phase: string; progress: number; nodeCount: number; error: string } }>('/test/maps/analyze', {
        projectId,
        testType: 'ui',
        scopeMode: uiScopeMode,
        ...(uiScopeMode !== 'workspace' ? { prdId: uiPrdId } : {}),
      });
      let job = r.data;
      while (job.status === 'running') {
        await new Promise((resolve) => setTimeout(resolve, 800));
        if (uiScopeProjectRef.current !== projectId) return;
        const s = await api.get<{ data: typeof job }>(`/test/maps/analyze/${job.jobId}?testType=ui`);
        job = s.data;
        setUiMsg(`${modeLabel} · ${job.phase} · ${job.progress}%`);
      }
      if (uiScopeProjectRef.current !== projectId) return;
      if (job.status === 'failed') { setUiMsg(`分析失败：${job.error || '未发现可分析的节点'}`); return; }
      setUiActiveId(job.mapId);
      setUiMsg(`UI 地图分析完成（${modeLabel}）：${job.nodeCount} 个节点（draft；可在「测试任务」选择该版本生成草稿）`);
      setTick((n) => n + 1);
    } catch (e) { if (uiScopeProjectRef.current === projectId) setUiMsg(failText(e)); } finally {
      if (uiScopeProjectRef.current === projectId) setUiBusy(false);
    }
  };

  const publishUiMap = async () => {
    if (!uiActiveId) return;
    setUiBusy(true); setUiMsg('');
    try {
      await api.post(`/test/maps/${encodeURIComponent(uiActiveId)}/publish?testType=ui`, { actor: 'local' });
      setUiMsg('UI 地图已发布：同范围仅保留一个 active 版本');
      setTick((n) => n + 1);
    } catch (e) { setUiMsg(failText(e)); } finally { setUiBusy(false); }
  };

  // T06961（FR-MAP-05/06）：UI 地图人工校正、墓碑、diff、重分析、导出。
  const runUiNodeAction = async (action: 'rename' | 'merge' | 'deprecate' | 'restore') => {
    if (!uiActiveId || !uiSelectedNode) { setUiMsg('失败：请先选择节点'); return; }
    const node = uiNodes.find((n) => n.id === uiSelectedNode);
    if (!node) { setUiMsg('失败：节点不存在'); return; }
    let title = uiEditTitle.trim();
    let targetCode: string | undefined;
    let reason: string | undefined;
    if (action === 'rename') {
      if (!title) { setUiMsg('失败：新标题不能为空'); return; }
    } else if (action === 'merge') {
      targetCode = (await askInput({
        title: `合并 ${node.code}`,
        description: '将当前节点合并到目标 code，保留目标节点；当前节点标记为合并来源。',
        placeholder: '目标节点 code，如 project.plan.pert',
        okText: '合并',
      }) ?? '').trim();
      if (!targetCode) return;
    } else if (action === 'deprecate') {
      reason = (await askInput({
        title: `废弃 ${node.code}`,
        description: '废弃后节点进入墓碑态，可在 diff 中追溯；原因必填。',
        placeholder: '废弃原因，如页面已下线',
        okText: '废弃',
      }) ?? '').trim();
      if (!reason) return;
      title = undefined as unknown as string;
    }
    setUiBusy(true); setUiMsg('');
    try {
      const r = await api.patch<{ data: Record<string, unknown> }>(`/test/maps/${encodeURIComponent(uiActiveId)}/nodes/${encodeURIComponent(node.id)}`, {
        testType: 'ui', action, ...(title ? { title } : {}), ...(targetCode ? { targetCode } : {}), ...(reason ? { description: reason } : {}), actor: 'local',
      });
      setUiMsg(`节点校正已提交：${action} ${node.code}${targetCode ? ` → ${targetCode}` : ''}（${Object.keys(r.data ?? {}).length} 字段）`);
      setUiSelectedNode('');
      setUiEditTitle('');
      setTick((n) => n + 1);
    } catch (e) { setUiMsg(failText(e)); } finally { setUiBusy(false); }
  };

  const addUiNode = async () => {
    if (!uiActiveId) return;
    const title = uiAddTitle.trim();
    if (!title) { setUiMsg('失败：新增节点标题不能为空'); return; }
    setUiBusy(true); setUiMsg('');
    try {
      const r = await api.post<{ data: UiNodeRow }>(`/test/maps/${encodeURIComponent(uiActiveId)}/nodes`, {
        testType: 'ui', level: uiAddLevel, title, parentId: uiAddParent || undefined, actor: 'local',
      });
      setUiMsg(`已新增节点：${r.data.level} · ${r.data.code} · ${r.data.title}`);
      setUiAddTitle('');
      setUiAddOpen(false);
      if (r.data?.id) { setUiSelectedNode(r.data.id); setUiEditTitle(r.data.title); }
      setTick((n) => n + 1);
    } catch (e) { setUiMsg(failText(e)); } finally { setUiBusy(false); }
  };

  const splitUiNode = async () => {
    if (!uiActiveId || !uiSelectedNode) { setUiMsg('失败：请先选择要拆分的节点'); return; }
    const node = uiNodes.find((n) => n.id === uiSelectedNode);
    if (!node) { setUiMsg('失败：节点不存在'); return; }
    const titles = uiSplitTitles.split(/[\n,，]/).map((s) => s.trim()).filter(Boolean);
    if (titles.length < 2) { setUiMsg('失败：拆分至少填写 2 个标题（第 1 个为主节点新标题）'); return; }
    setUiBusy(true); setUiMsg('');
    try {
      const r = await api.patch<{ data: { node: UiNodeRow; created?: UiNodeRow[] } }>(`/test/maps/${encodeURIComponent(uiActiveId)}/nodes/${encodeURIComponent(node.id)}`, {
        testType: 'ui', action: 'split', titles, actor: 'local',
      });
      setUiMsg(`节点已拆分：${node.code} → 主节点「${r.data.node.title}」+ ${r.data.created?.length ?? 0} 个新节点`);
      setUiSplitTitles('');
      setUiSplitOpen(false);
      setTick((n) => n + 1);
    } catch (e) { setUiMsg(failText(e)); } finally { setUiBusy(false); }
  };

  const beginSplitDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    splitDragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moveSplitDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!splitDragging.current || !splitRef.current) return;
    const rect = splitRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    setSplitPct(Math.max(30, Math.min(70, ((e.clientX - rect.left) / rect.width) * 100)));
  };
  const endSplitDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    splitDragging.current = false;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  };

  const loadUiTombstones = async () => {
    if (!uiActiveId) return;
    setUiBusy(true); setUiMsg('');
    try {
      const r = await api.get<{ data: Array<{ code: string; reason?: string; replaced_by?: string; created_at?: string }> }>(`/test/maps/${encodeURIComponent(uiActiveId)}/tombstones?testType=ui`);
      setUiTombstones(Array.isArray(r?.data) ? r.data : []);
      setUiMsg(`已加载 ${r?.data?.length ?? 0} 条墓碑`);
    } catch (e) { setUiMsg(failText(e)); } finally { setUiBusy(false); }
  };

  const runUiDiff = async () => {
    if (!uiActiveId || !uiDiffBase) { setUiMsg('失败：请选择对比基线版本'); return; }
    setUiBusy(true); setUiMsg('');
    try {
      const r = await api.get<{ data: Record<string, unknown> }>(`/test/maps/${encodeURIComponent(uiActiveId)}/diff/${encodeURIComponent(uiDiffBase)}?testType=ui`);
      setUiDiff(JSON.stringify(r.data ?? {}, null, 2).slice(0, 800));
      setUiMsg('版本差异已加载（见下方预览）');
    } catch (e) { setUiMsg(failText(e)); } finally { setUiBusy(false); }
  };

  const reanalyzeUiMap = async () => {
    if (!uiActiveId) return;
    setUiBusy(true); setUiMsg('正在基于当前版本重分析…');
    try {
      const r = await api.post<{ data: { jobId: string; mapId: string; status: string; nodeCount: number } }>(`/test/maps/${encodeURIComponent(uiActiveId)}/reanalyze`, { testType: 'ui' });
      setUiMsg(`重分析任务已创建：${r.data.jobId}（新版本 ${r.data.mapId}，${r.data.status}）`);
      setUiActiveId(r.data.mapId);
      setTick((n) => n + 1);
    } catch (e) { setUiMsg(failText(e)); } finally { setUiBusy(false); }
  };

  const exportUiMap = async (format: 'md' | 'json' | 'csv') => {
    if (!uiActiveId) return;
    setUiBusy(true); setUiMsg('');
    try {
      const r = await api.getDownload(`/test/maps/${encodeURIComponent(uiActiveId)}/export?testType=ui&format=${format}`);
      saveBlob(r.blob, r.filename || `test-map.${format}`);
      setUiMsg(`已导出 UI 地图 ${format.toUpperCase()}：${r.filename}`);
    } catch (e) { setUiMsg(failText(e)); } finally { setUiBusy(false); }
  };

  const buildMap = async () => {
    setBusy(true); setMsg('');
    try {
      const parsed = JSON.parse(nodesText) as unknown[];
      const r = await api.post<{ data: { mapId: string; nodeCount: number; errors: Array<{ field: string; message: string }>; published: unknown } }>('/test/performance/maps', {
        projectId: scope.lastProjectId, nodes: parsed, productKey: '', publish: false,
      });
      setActiveId(r.data.mapId);
      setShowBuild(false);
      setMsg(`已生成性能地图：${r.data.nodeCount} 个节点，${r.data.errors.length} 项待修${r.data.errors.length ? `（${r.data.errors.slice(0, 3).map((e) => `${e.field}: ${e.message}`).join('；')}）` : ''}`);
      setTick((n) => n + 1);
    } catch (e) { setMsg(failText(e)); } finally { setBusy(false); }
  };
  const validateMap = async () => {
    if (!activeId) return;
    setBusy(true); setMsg('');
    try {
      const r = await api.get<{ data: { ok: boolean; errors: Array<{ field: string; message: string }> } }>(`/test/performance/maps/${activeId}/validate`);
      setMsg(r.data.ok ? '地图校验通过，可发布' : `校验失败 ${r.data.errors.length} 项：${r.data.errors.slice(0, 4).map((e) => `${e.field} ${e.message}`).join('；')}`);
    } catch (e) { setMsg(failText(e)); } finally { setBusy(false); }
  };
  const publishMapNow = async () => {
    if (!activeId) return;
    setBusy(true); setMsg('');
    try {
      await api.post(`/test/performance/maps/${activeId}/publish`, {});
      setMsg('性能地图已发布（同范围仅保留一个 active 版本）');
      setTick((n) => n + 1);
    } catch (e) { setMsg(failText(e)); } finally { setBusy(false); }
  };
  const createScenario = async () => {
    setBusy(true); setMsg('');
    try {
      const parsed = JSON.parse(scenarioText) as Record<string, unknown>;
      const r = await api.post<{ data: { scenario: PerfScenarioRow; alreadyExists?: boolean } }>('/test/performance/scenarios', parsed);
      setMsg(r.data.alreadyExists ? '相同配置已存在，返回原场景' : `场景已创建为 draft（版本 v${r.data.scenario.version}）`);
      setTick((n) => n + 1);
    } catch (e) { setMsg(failText(e)); } finally { setBusy(false); }
  };
  const scenarioAction = async (s: PerfScenarioRow, action: 'publish' | 'task') => {
    setBusy(true); setMsg('');
    try {
      if (action === 'publish') {
        await api.post(`/test/performance/scenarios/${s.id}/publish`, {});
        setMsg(`场景「${s.name}」已发布，可生成任务/被 Agent claim`);
      } else {
        const r = await api.post<{ data: { taskNo: string } }>(`/test/performance/scenarios/${s.id}/create-task`, {});
        setMsg(`已生成性能任务 ${r.data.taskNo}`);
      }
      setTick((n) => n + 1);
    } catch (e) { setMsg(failText(e)); } finally { setBusy(false); }
  };
  const exportMapNow = async (format: 'md' | 'json' | 'csv') => {
    if (!activeId) return;
    setBusy(true); setMsg('');
    try {
      const r = await api.getDownload(`/test/maps/${encodeURIComponent(activeId)}/export?testType=performance&format=${format}`);
      saveBlob(r.blob, r.filename || `test-map.${format}`);
      setMsg(`已导出 ${format.toUpperCase()}：${r.filename}`);
    } catch (e) { setMsg(failText(e)); } finally { setBusy(false); }
  };

  const deleteBaseline = async (b: PerfBaselineRow) => {    if (!globalThis.confirm(`删除基线 ${b.scenarioName ?? b.scenarioId} / ${b.environment} / ${b.fingerprint}？删除后该组合只显示绝对指标。`)) return;
    setBusy(true); setMsg('');
    try {
      await api.del(`/test/performance/baselines/${encodeURIComponent(b.scenarioId)}?environment=${encodeURIComponent(b.environment)}&fingerprint=${encodeURIComponent(b.fingerprint)}`);
      setMsg('基线已删除；后续同场景/环境/指纹运行回到 no_baseline。');
      setTick((n) => n + 1);
    } catch (e) { setMsg(failText(e)); } finally { setBusy(false); }
  };

  const chooseMap = (id: string) => {
    setMsg('');
    scenarioDirtyRef.current = false;
    setActiveId(id);
  };

  const uiTree = buildNodeTree(uiNodes);
  const uiDetailNode = uiNodes.find((n) => n.id === uiSelectedNode);
  const uiPageNodes = uiNodes.filter((n) => n.level === 'page');
  const uiCapabilityNodes = uiNodes.filter((n) => n.level === 'capability');
  const uiCoveredPages = uiPageNodes.filter((n) => n.health && n.health !== 'untested').length;
  const uiCoveredCapabilities = uiCapabilityNodes.filter((n) => n.health && n.health !== 'untested').length;
  // T08887：prd-points 地图为 menu → capability → function，没有 page 层；能力图在没有页面节点时改用能力节点渲染。
  const uiUseCapabilityCoverage = uiPageNodes.length === 0 && uiCapabilityNodes.length > 0;
  const uiGraphNodes = uiUseCapabilityCoverage ? uiCapabilityNodes : uiPageNodes;
  const uiGraphChildren = (parentId: string) => uiNodes.filter((n) => n.level === 'function' && n.parent_id === parentId);
  const perfServices = nodes.filter((n) => n.level === 'service');
  const perfDetailNode = nodes.find((n) => n.id === perfSelectedNode);
  const perfServiceChildren = (svc: PerfNodeRow) => nodes.filter((n) => n.level !== 'service' && (n.parent_id === svc.id || n.code.startsWith(`${svc.code}.`) || n.path?.includes(svc.code)));

  return (
    <PageShell title="测试地图" subtitle="双地图生成 / 版本 / 场景 / 基线（UI 与性能按 testType 隔离）" icon={<MapIcon size={18} />}>
      <div style={{ display: testType === 'ui' ? 'contents' : 'none' }} data-t06959-section="ui">
      <div style={{ ...card, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }} data-t06493="ui-map-bar">
        <strong>UI 地图</strong>
        <MapViewSwitch value={mapView} onChange={setMapView} />
        {uiLoading && uiMaps.length === 0 ? <span style={{ color: 'var(--text-secondary)' }}>加载中…</span> : uiMaps.length === 0 ? (
          <span style={{ color: 'var(--text-secondary)' }}>{uiError ? '地图加载失败' : '暂无 UI 地图'}</span>
        ) : (
          <select aria-label="UI 地图版本" value={uiActiveId} onChange={(e) => setUiActiveId(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
            {uiMaps.map((m) => <option key={m.id} value={m.id}>{`${m.version} · ${testArtifactStatusLabel(m.status)}${Number(m.is_active) === 1 ? ' · active' : ''} · ${m.node_count ?? 0} 节点`}</option>)}
          </select>
        )}
        {!uiLoading && uiMaps.length > 0 ? <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{`共 ${uiMaps.length} 个版本`}</span> : null}
        <TestIconButton icon={RefreshCw} label="刷新" hint="重新加载 UI 地图列表" text="刷新" disabled={uiLoading} onClick={() => setTick((n) => n + 1)} data-t06493="ui-map-refresh" />
        <TestIconButton icon={Sparkles} label="AI 分析" hint={buildHint || '按 PRD 范围分析并生成 UI 地图草稿'} text="AI 分析" disabled={busy || uiBusy || !canBuild} loading={uiBusy} onClick={() => void openUiScopeDialog()} data-t06493="ui-map-analyze" variant="primary" />
        {uiScopeLabel && !uiBusy ? <span style={{ fontSize: 12, color: 'var(--text-secondary)' }} data-t08714="scope-label">{`拆分模式：${uiScopeLabel}`}</span> : null}
        {!canBuild ? <span style={{ color: 'var(--warning)', fontSize: 12 }}>{buildHint}</span> : null}
      </div>
      {uiScopeOpen ? (
        <div role="dialog" aria-label="选择拆分范围" data-t08714="scope-dialog" onMouseDown={(e) => { if (e.target === e.currentTarget) setUiScopeOpen(false); }} onKeyDown={(e) => { if (e.key === 'Escape') setUiScopeOpen(false); }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(660px, 94vw)', maxHeight: '80vh', overflow: 'auto', background: 'var(--surface)', borderRadius: 12, padding: 16, display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong>AI 分析 UI 地图 · 选择拆分范围</strong>
              <TestIconButton icon={X} label="关闭" hint="关闭拆分范围对话框" onClick={() => setUiScopeOpen(false)} className="mt-test-icon-btn--push-right" variant="ghost" />
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>默认按一份 PRD 文档划定最小可行范围；仅绑定了产品标签的项目可选择整工作空间拆分。</div>
            {uiScopeLoading ? <div style={{ fontSize: 12 }}>正在加载 PRD 文档…</div> : (
              <>
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: 8, border: '1px solid var(--border)', borderRadius: 8 }}>
                  <input type="radio" name="ui-scope-mode" checked={uiScopeMode === 'prd'} onChange={() => setUiScopeMode('prd')} disabled={uiPrdDocs.length === 0} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <strong style={{ fontSize: 13 }}>按 PRD 精准拆分（页面级）</strong>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{uiPrdDocs.length === 0 ? '当前项目还没有 PRD 文档：请先在「项目计划 → PRD」导入' : '解析 PRD 覆盖的页面/模块，适合需求会落到具体页面的前端改造'}</div>
                  </span>
                </label>
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: 8, border: '1px solid var(--border)', borderRadius: 8 }} data-t08887="scope-prd-points">
                  <input type="radio" name="ui-scope-mode" checked={uiScopeMode === 'prd-points'} onChange={() => setUiScopeMode('prd-points')} disabled={uiPrdDocs.length === 0} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <strong style={{ fontSize: 13 }}>按 PRD 功能点拆分（测试点）</strong>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>只读 PRD，按功能点/检查项/异常场景/验收标准拆出测试点；适合「不新增页面」的后端业务需求（如客户号合并）</div>
                  </span>
                </label>
                {uiScopeMode !== 'workspace' && uiPrdDocs.length > 0 ? (
                  <select aria-label="选择 PRD 文档" value={uiPrdId} onChange={(e) => setUiPrdId(e.target.value)} style={{ width: '100%', padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
                    {uiPrdDocs.map((d) => <option key={d.id} value={d.id}>{`${d.filename} · ${d.status} · ${d.content_chars ?? 0} 字`}</option>)}
                  </select>
                ) : null}
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: 8, border: '1px solid var(--border)', borderRadius: 8, opacity: uiProductKey ? 1 : 0.55 }}>
                  <input type="radio" name="ui-scope-mode" checked={uiScopeMode === 'workspace'} onChange={() => setUiScopeMode('workspace')} disabled={!uiProductKey} />
                  <span>
                    <strong style={{ fontSize: 13 }}>工作空间整体拆分</strong>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{uiProductKey ? `产品「${uiProductKey}」：扫描整个工作空间（范围最大，耗时最长）` : '仅绑定了产品标签的项目可用；当前项目未绑定产品标签'}</div>
                  </span>
                </label>
                {uiScopeError ? <div role="alert" style={{ fontSize: 12, color: 'var(--danger)' }}>{uiScopeError}</div> : null}
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <TestIconButton icon={X} label="取消" hint="放弃本次分析并关闭" onClick={() => setUiScopeOpen(false)} />
                  <TestIconButton icon={ScanSearch} label="开始分析" hint="按选定范围生成 UI 地图草稿" onClick={() => { setUiScopeError(''); void analyzeUiMap(); }} data-t08714="scope-confirm" variant="primary" />
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}
      {uiError ? (
        <div style={{ ...card, borderColor: 'var(--danger)' }} role="alert" data-t06493="ui-map-error">
          <span style={{ color: 'var(--danger)', fontSize: 13 }}>{`UI 地图加载失败：${uiError}`}</span>
          <TestIconButton icon={RefreshCw} label="重试" hint="重新加载 UI 地图" onClick={() => setTick((n) => n + 1)} className="mt-test-icon-btn--inline-right" />
        </div>
      ) : null}
      {uiMsg ? <div role="status" aria-live="polite" style={{ ...card, fontSize: 13, color: uiMsg.startsWith('失败') || uiMsg.startsWith('分析失败') ? 'var(--danger)' : 'var(--text-secondary)' }} data-t06493="ui-map-msg">{uiMsg}</div> : null}
      {uiActiveId ? (
        <div style={card} data-t06493="ui-map-detail">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <strong>{`UI 地图 ${uiActive?.version ?? ''}`}</strong>
            <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{`${testArtifactStatusLabel(uiActive?.status)} · ${uiNodes.length} 节点`}</span>
            {uiActive?.status === 'draft' ? <TestIconButton icon={Upload} label="发布地图" hint="发布当前 UI 地图草稿" text="发布" disabled={uiBusy} loading={uiBusy} onClick={() => void publishUiMap()} data-t06493="ui-map-publish" variant="success" /> : null}
            <TestIconButton icon={RefreshCw} label="刷新节点" hint="重新加载 UI 地图节点" text="刷新节点" disabled={uiNodesLoading} onClick={() => setTick((n) => n + 1)} className="mt-test-icon-btn--push-right" />
          </div>
          {uiNodesLoading ? <Empty text="UI 地图节点加载中…" /> : uiNodesError ? (
            <InlineLoadError text={`UI 地图节点加载失败：${uiNodesError}`} retryLabel="重试加载节点" onRetry={() => setTick((n) => n + 1)} attr="ui-map-nodes-error" />
          ) : uiNodes.length === 0 ? <Empty text="UI 地图暂无节点：重新分析或检查工作空间导航/页面配置。" /> : (
            <>
              <div ref={splitRef} data-t06493="map-split" style={{ display: 'flex', gap: 0, alignItems: 'stretch', minHeight: 360 }}>
                <div style={{ width: `${splitPct}%`, minWidth: 220, overflow: 'auto', paddingRight: 6 }} data-t06493="map-left-pane">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <strong style={{ fontSize: 13 }}>{mapView === 'menu' ? '菜单树' : mapView === 'capability' ? '能力图' : '服务图'}</strong>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{`${uiNodes.length} 节点 · 点击节点查看详情`}</span>
                  </div>
                  {mapView === 'menu' ? <MapTree roots={uiTree} selectedId={uiSelectedNode} onSelect={(n) => { setUiSelectedNode(n.id); setUiEditTitle(n.title); }} /> : mapView === 'capability' ? (
                    <div data-t06493="capability-graph" style={{ display: 'grid', gap: 6, padding: 4 }}>
                      {uiGraphNodes.map((p) => {
                        const children = uiGraphChildren(p.id);
                        return (
                          <div key={p.id} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8, background: 'var(--card-bg)' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>{healthDot(p.health)}<strong style={{ fontSize: 13 }}>{p.title}</strong><span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{uiUseCapabilityCoverage ? 'capability' : 'page'}</span></div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                              {children.map((f) => (
                                <button key={f.id} type="button" data-node-id={f.id} onClick={() => { setUiSelectedNode(f.id); setUiEditTitle(f.title); }} style={{ ...btn('#eef4ff'), color: '#1d4ed8', border: '1px solid #c7d7fe' }}>{f.title}</button>
                              ))}
                              {children.length === 0 ? <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>暂无功能点</span> : null}
                            </div>
                          </div>
                        );
                      })}
                      {uiGraphNodes.length === 0 ? <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>暂无页面或能力节点，能力图暂不可用。</div> : null}
                    </div>
                  ) : (
                    <div data-t06493="service-graph-placeholder" style={{ fontSize: 12, color: 'var(--text-secondary)', padding: 8 }}>
                      服务图用于性能地图（service → api/transaction）；UI 地图请切换「菜单树 / 能力图」。
                    </div>
                  )}
                  <details style={{ marginTop: 8 }}>
                    <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text-secondary)' }}>节点清单（表格）</summary>
                    <div style={{ overflowX: 'auto', marginTop: 4 }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                        <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>层级</th><th>code</th><th>标题</th><th>路由/描述</th><th>健康度</th></tr></thead>
                        <tbody>{uiNodes.map((n) => (
                          <tr key={n.id} style={{ borderTop: '1px solid var(--border)' }}>
                            <td>{testLevelLabel(n.level)}</td><td style={{ fontFamily: 'monospace' }}>{n.code}</td><td>{n.title}</td>
                            <td>{n.route || n.description || '—'}</td>
                            <td data-t08715="node-health" style={{ color: n.health === 'red' ? 'var(--danger)' : n.health === 'green' ? 'var(--success)' : 'var(--text-secondary)' }}>{testHealthLabel(n.health)}</td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                  </details>
                </div>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="拖拽调整地图分栏"
                  data-t06493="map-resizer"
                  onPointerDown={beginSplitDrag}
                  onPointerMove={moveSplitDrag}
                  onPointerUp={endSplitDrag}
                  onPointerCancel={endSplitDrag}
                  style={{ width: 8, cursor: 'col-resize', flex: '0 0 8px', background: 'linear-gradient(90deg, transparent 3px, var(--border) 3px, var(--border) 5px, transparent 5px)' }}
                />
                <aside role="dialog" aria-label="节点详情抽屉" data-t06961="node-drawer" style={{ flex: 1, minWidth: 220, overflow: 'auto', paddingLeft: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}><strong style={{ fontSize: 13 }}>节点 / 场景详情</strong><span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{uiDetailNode ? '只读预览' : '选择节点后显示'}</span></div>
                  {uiDetailNode ? (
                    <div style={{ display: 'grid', gap: 6, fontSize: 12 }} data-t06961="node-detail">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>{healthDot(uiDetailNode.health)}<strong>{uiDetailNode.title}</strong><span style={{ color: 'var(--text-muted)' }}>{testLevelLabel(uiDetailNode.level)}</span></div>
                      <div><span style={{ color: 'var(--text-secondary)' }}>code：</span><code>{uiDetailNode.code}</code></div>
                      <div><span style={{ color: 'var(--text-secondary)' }}>路由：</span>{uiDetailNode.route || '—'}</div>
                      <div><span style={{ color: 'var(--text-secondary)' }}>描述：</span>{uiDetailNode.description || '—'}</div>
                      <div><span style={{ color: 'var(--text-secondary)' }}>父节点：</span>{uiNodes.find((n) => n.id === uiDetailNode.parent_id)?.title || '—'}</div>
                      <div><span style={{ color: 'var(--text-secondary)' }}>健康度 / 状态：</span>{`${testHealthLabel(uiDetailNode.health)} / ${uiDetailNode.status === 'active' || !uiDetailNode.status ? '启用' : uiDetailNode.status}`}</div>
                      <div><span style={{ color: 'var(--text-secondary)' }}>置信度 / 来源：</span>{`${uiDetailNode.confidence ?? '—'} / ${uiDetailNode.origin || 'analyze'}`}</div>
                      <div><span style={{ color: 'var(--text-secondary)' }}>指纹：</span><code style={{ wordBreak: 'break-all' }}>{uiDetailNode.fingerprint || '—'}</code></div>
                      <div><span style={{ color: 'var(--text-secondary)' }}>证据：</span>{uiDetailNode.source_refs && uiDetailNode.source_refs !== '[]' ? uiDetailNode.source_refs : (Number(uiDetailNode.confidence ?? 0) >= 0.6 ? '已有来源证据' : '缺失/待审')}</div>
                      <TestIconButton icon={Pencil} label="编辑节点" hint="定位到人工校正区编辑该节点" text="编辑" onClick={() => { const el = document.querySelector('[data-t06961="ui-map-correction"]'); el?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }} variant="primary" />
                    </div>
                  ) : <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>点击左侧节点，查看路由、指纹、证据、健康度与编辑入口。</div>}
                </aside>
              </div>
              <MapStatusBar
                nodeCount={uiNodes.length}
                pageCount={uiGraphNodes.length}
                coveredPages={uiUseCapabilityCoverage ? uiCoveredCapabilities : uiCoveredPages}
                coverageLabel={uiUseCapabilityCoverage ? '能力' : '页面'}
                scenarios={0}
                confidence={confidenceSummary(uiNodes)}
                updatedAt={uiActive?.updated_at}
              />
            </>
          )}
        </div>
      ) : null}
      {uiActiveId ? (
        <div style={{ ...card, display: 'grid', gap: 8 }} data-t06961="ui-map-correction">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong>人工校正 / 版本操作</strong>
            <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>仅 draft 可编辑；published/stale 返回 409</span>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <select aria-label="选择校正节点" value={uiSelectedNode} onChange={(e) => { setUiSelectedNode(e.target.value); setUiEditTitle(uiNodes.find((n) => n.id === e.target.value)?.title ?? ''); }} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit', maxWidth: 320 }}>
              <option value="">选择节点…</option>
              {uiNodes.map((n) => <option key={n.id} value={n.id}>{`${n.level} · ${n.code} · ${n.title}`}</option>)}
            </select>
            <input aria-label="节点新标题" value={uiEditTitle} onChange={(e) => setUiEditTitle(e.target.value)} placeholder="新标题（改名）" style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', width: 200 }} />
            <TestIconButton icon={Pencil} label="改名" hint="重命名选中的 UI 地图节点" text="改名" data-t06961="node-rename" disabled={uiBusy || !uiSelectedNode} onClick={() => void runUiNodeAction('rename')} variant="primary" />
            <TestIconButton icon={Combine} label="合并" hint="把选中节点合并到目标节点" text="合并" data-t06961="node-merge" disabled={uiBusy || !uiSelectedNode} onClick={() => void runUiNodeAction('merge')} variant="warning" />
            <TestIconButton icon={Archive} label="废弃" hint="把选中节点标记为废弃" text="废弃" data-t06961="node-deprecate" disabled={uiBusy || !uiSelectedNode} onClick={() => void runUiNodeAction('deprecate')} variant="danger" />
            <TestIconButton icon={Plus} label={uiAddOpen ? '收起新增' : '新增节点'} hint={uiAddOpen ? '收起新增节点表单' : '展开新增节点表单'} text={uiAddOpen ? '收起' : '新增'} aria-expanded={uiAddOpen} data-t06961="node-add" disabled={uiBusy || uiActive?.status !== 'draft'} onClick={() => setUiAddOpen((v) => !v)} variant="success" />
            <TestIconButton icon={Split} label={uiSplitOpen ? '收起拆分' : '拆分节点'} hint={uiSplitOpen ? '收起拆分节点表单' : '展开拆分节点表单'} text={uiSplitOpen ? '收起' : '拆分'} aria-expanded={uiSplitOpen} data-t06961="node-split" disabled={uiBusy || !uiSelectedNode || uiActive?.status !== 'draft'} onClick={() => setUiSplitOpen((v) => !v)} variant="secondary" />
            <TestIconButton icon={FileArchive} label="墓碑" hint="加载已废弃节点记录" text="墓碑" data-t06961="tombstones" disabled={uiBusy} onClick={() => void loadUiTombstones()} />
          </div>
          {uiAddOpen ? (
            <div data-t06961="node-add-form" style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', padding: 8, borderRadius: 8, background: 'var(--surface-2)' }}>
              <select aria-label="新增节点层级" value={uiAddLevel} onChange={(e) => setUiAddLevel(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
                {['menu', 'page', 'capability', 'function'].map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
              <input aria-label="新增节点标题" value={uiAddTitle} onChange={(e) => setUiAddTitle(e.target.value)} placeholder="节点标题" style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', width: 180 }} />
              <select aria-label="新增节点父节点" value={uiAddParent} onChange={(e) => setUiAddParent(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
                <option value="">无父节点</option>
                {uiNodes.map((n) => <option key={n.id} value={n.id}>{`${n.level} · ${n.title}`}</option>)}
              </select>
              <TestIconButton icon={CheckCircle2} label="确认新增" hint="提交新增节点" text="确认新增" data-t06961="node-add-submit" disabled={uiBusy || !uiAddTitle.trim()} loading={uiBusy} onClick={() => void addUiNode()} variant="success" />
            </div>
          ) : null}
          {uiSplitOpen ? (
            <div data-t06961="node-split-form" style={{ display: 'grid', gap: 6, padding: 8, borderRadius: 8, background: 'var(--surface-2)' }}>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>第 1 行为主节点新标题，其后每行生成一个同层级新节点（1~8 个）。当前节点：{uiNodes.find((n) => n.id === uiSelectedNode)?.title || '未选择'}</div>
              <textarea aria-label="拆分后节点标题" value={uiSplitTitles} onChange={(e) => setUiSplitTitles(e.target.value)} rows={4} placeholder={'例如：\n测试运行（主）\n运行状态筛选\n运行详情'} style={{ width: '100%', fontSize: 12 }} />
              <TestIconButton icon={CheckCircle2} label="确认拆分" hint="按标题列表创建拆分节点" text="确认拆分" data-t06961="node-split-submit" disabled={uiBusy || !uiSelectedNode} loading={uiBusy} onClick={() => void splitUiNode()} variant="primary" />
            </div>
          ) : null}
          {uiTombstones.length > 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }} data-t06961="tombstone-list">
              {uiTombstones.slice(0, 10).map((t) => <div key={t.code}>{`${t.code} → ${t.replaced_by || '已废弃'}（${t.reason || '—'}）`}</div>)}
            </div>
          ) : null}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <select aria-label="版本差异基线" value={uiDiffBase} onChange={(e) => setUiDiffBase(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
              <option value="">选择基线版本…</option>
              {uiMaps.filter((m) => m.id !== uiActiveId).map((m) => <option key={m.id} value={m.id}>{`${m.version} · ${testArtifactStatusLabel(m.status)}`}</option>)}
            </select>
            <TestIconButton icon={GitCompare} label="版本差异" hint="对比选中基线版本" text="版本差异" data-t06961="diff" disabled={uiBusy || !uiDiffBase} onClick={() => void runUiDiff()} variant="primary" />
            <TestIconButton icon={Sparkles} label="重分析" hint="重新分析 UI 地图节点" text="重分析" data-t06961="reanalyze" disabled={uiBusy} loading={uiBusy} onClick={() => void reanalyzeUiMap()} variant="warning" />
            {(['md', 'json', 'csv'] as const).map((fmt) => (
              <TestIconButton key={fmt} icon={Download} label={`导出 ${fmt.toUpperCase()}`} hint={`下载 ${fmt.toUpperCase()} 格式地图`} text={fmt.toUpperCase()} data-t06961="ui-map-export" disabled={uiBusy} onClick={() => void exportUiMap(fmt)} />
            ))}
          </div>
          {uiDiff ? <pre data-t06961="diff-result" style={{ maxHeight: 180, overflow: 'auto', fontSize: 12, background: 'var(--surface-2)', padding: 8, borderRadius: 6 }}>{uiDiff}</pre> : null}
        </div>
      ) : null}
      {testType === 'ui' && scope.dimension === 'product' && scope.lastProductKey ? <ProductMapPanel productKey={scope.lastProductKey} /> : null}
      </div>

      <div style={{ display: testType === 'performance' ? 'contents' : 'none' }} data-t06959-section="performance">
      <div style={{ ...card, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }} data-t06493="perf-map-bar">
        <strong>性能地图</strong>
        <MapViewSwitch value={mapView} onChange={setMapView} />
        <select aria-label="性能地图版本" value={activeId} onChange={(e) => chooseMap(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
          {mapsLoading && maps.length === 0 ? <option value="">加载中…</option> : maps.length === 0 ? <option value="">{mapsError ? '地图加载失败' : '暂无性能地图'}</option> : maps.map((m) => <option key={m.id} value={m.id}>{`${m.version} · ${testArtifactStatusLabel(m.status)}${Number(m.is_active) === 1 ? ' · active' : ''} · ${m.node_count ?? 0} 节点`}</option>)}
        </select>
        <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{mapsLoading ? '加载中…' : `共 ${maps.length} 个版本`}</span>
        <TestIconButton icon={RefreshCw} label="刷新" hint="重新加载性能地图列表" text="刷新" disabled={busy} onClick={() => setTick((n) => n + 1)} data-t06493="map-refresh" />
        <TestIconButton icon={Sparkles} label="AI 分析" hint={buildHint || '扫描 OpenAPI 与后端路由生成地图'} text="AI 分析" disabled={busy || !canBuild} loading={busy} onClick={() => void analyzeMap()} data-t06493="perf-ai-analyze" variant="primary" />
        <TestIconButton icon={Wrench} label={showBuild ? '收起生成' : '生成地图'} hint={showBuild ? '收起手动生成面板' : '展开手动生成地图面板'} text={showBuild ? '收起' : '生成'} aria-expanded={showBuild} disabled={busy || !canBuild} onClick={() => setShowBuild((v) => !v)} />
        {buildHint ? <span style={{ color: 'var(--warning)', fontSize: 12 }} data-t06493="build-hint">{buildHint}</span> : null}
        <TestIconButton icon={BadgeCheck} label="校验" hint="校验当前性能地图" text="校验" disabled={busy || !active} onClick={() => void validateMap()} variant="primary" />
        <TestIconButton icon={Upload} label="发布" hint="发布当前性能地图草稿" text="发布" disabled={busy || !active || active.status !== 'draft'} onClick={() => void publishMapNow()} variant="success" />
        {(['md', 'json', 'csv'] as const).map((fmt) => (
          <TestIconButton key={fmt} icon={Download} label={`导出 ${fmt.toUpperCase()}`} hint={`下载 ${fmt.toUpperCase()} 格式性能地图`} text={fmt.toUpperCase()} disabled={busy || !activeId} onClick={() => void exportMapNow(fmt)} data-t06497="map-export" />
        ))}
      </div>

      {mapsError ? (
        <div style={{ ...card }} role="alert" data-t06493="map-error">
          <InlineLoadError text={`性能地图列表加载失败：${mapsError}`} retryLabel="重试加载地图列表" onRetry={() => setTick((n) => n + 1)} attr="map-error-inline" />
        </div>
      ) : null}

      {showBuild ? (
        <div style={{ ...card, display: 'grid', gap: 8 }} data-t06493="perf-map-build">
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>节点 JSON：service 为根；api 需 serviceCode + method/path；transaction 需 serviceCode + transactionName；sourceRefs 缺失不可发布。</div>
          <textarea aria-label="性能地图节点 JSON" value={nodesText} onChange={(e) => setNodesText(e.target.value)} rows={8} style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }} />
          <TestIconButton icon={FilePlus2} label="生成草稿" hint="按节点 JSON 生成性能地图草稿" text="生成草稿" disabled={busy || !canBuild} loading={busy} onClick={() => void buildMap()} variant="primary" />
        </div>
      ) : null}

      {msg ? <div role="status" aria-live="polite" style={{ ...card, fontSize: 13, color: mapMsgTone(msg) }} data-t06493="perf-msg">{msg}</div> : null}

      <div style={card} data-t06493="perf-nodes">
        {nodesLoading ? <Empty text="地图节点加载中…" /> : nodesError ? (
          <InlineLoadError text={`地图节点加载失败：${nodesError}`} retryLabel="重试加载节点" onRetry={() => setTick((n) => n + 1)} attr="nodes-error" />
        ) : !active ? <Empty text="暂无性能地图：点击「生成地图」从 OpenAPI/APM/人工证据创建。" /> : nodes.length === 0 ? <Empty text="地图暂无节点。" /> : (
          <>
            <div data-t06493="service-graph" style={{ display: 'grid', gap: 6, marginBottom: 10 }}>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>服务依赖图（service → API / 事务；点击节点查看详情）</div>
              {perfServices.length === 0 ? <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>暂无 service 根节点，下方表格仍可查看全部节点。</div> : perfServices.map((svc) => (
                <div key={svc.id} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8, background: 'var(--card-bg)' }}>
                  <button type="button" data-node-id={svc.id} onClick={() => setPerfSelectedNode(svc.id)} style={{ border: 0, background: 'transparent', padding: 0, cursor: 'pointer', color: 'inherit', fontWeight: 600, fontSize: 13 }}>{svc.title}<span style={{ marginLeft: 6, fontSize: 11, color: 'var(--text-muted)' }}>service</span></button>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                    {perfServiceChildren(svc).map((n) => (
                      <button key={n.id} type="button" data-node-id={n.id} onClick={() => setPerfSelectedNode(n.id)} style={{ ...btn(n.level === 'api' ? '#eef4ff' : '#f4f3ff'), color: n.level === 'api' ? '#1d4ed8' : '#5b21b6', border: '1px solid var(--border)' }}>
                        {`${n.level === 'api' ? `${n.method ?? ''} ${n.path ?? n.title}` : (n.transaction_name || n.title)}`}
                      </button>
                    ))}
                    {perfServiceChildren(svc).length === 0 ? <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>暂无 API / 事务子节点</span> : null}
                  </div>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
              <div style={{ flex: 1, minWidth: 0, overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>层级</th><th>code</th><th>标题</th><th>环境</th><th>method / path / 事务</th><th>证据</th><th>性能体检</th></tr></thead>
                  <tbody>{nodes.map((n) => (
                    <tr key={n.id} style={{ borderTop: '1px solid var(--border)', cursor: 'pointer' }} onClick={() => setPerfSelectedNode(n.id)}>
                      <td>{n.level}</td><td style={{ fontFamily: 'monospace' }}>{n.code}</td><td>{n.title}</td><td>{n.environment || '—'}</td>
                      <td>{n.level === 'api' ? `${n.method ?? ''} ${n.path ?? ''}` : n.level === 'transaction' ? n.transaction_name : '—'}</td>
                      <td style={{ color: Number(n.needs_review) === 1 ? '#d92d20' : 'var(--text-secondary)' }}>{Number(n.needs_review) === 1 ? '缺失/待审' : '已有证据'}</td>
                      <td data-t06656="perf-health" style={{ fontSize: 12 }} title={n.perf_health ? `${n.perf_health.runId} · ${n.perf_health.createdAt}` : '无可联动的 perf_runs（脚本 phases[] 未配置 node_code）'}>
                        {n.perf_health ? (
                          <>
                            <span style={{ color: n.perf_health.gateResult === 'passed' ? '#12a150' : n.perf_health.gateResult === 'blocked' ? '#d92d20' : 'var(--text-secondary)' }}>
                              {n.perf_health.gateResult === 'passed' ? '通过' : n.perf_health.gateResult === 'blocked' ? '未过门禁' : '未门禁'}
                            </span>
                            <span style={{ color: 'var(--text-secondary)' }}> · P95 {n.perf_health.p95Ms}ms · 缺陷 {n.perf_health.errRateDefectPct}%</span>
                          </>
                        ) : <span style={{ color: 'var(--text-muted)' }}>—（未跑 JMeter）</span>}
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <aside role="dialog" aria-label="性能节点详情抽屉" data-t06961="perf-node-drawer" style={{ flex: '0 0 280px', borderLeft: '1px solid var(--border)', paddingLeft: 10, fontSize: 12 }}>
                <strong>节点 / 场景详情</strong>
                {perfDetailNode ? (
                  <div style={{ display: 'grid', gap: 5, marginTop: 6 }}>
                    <div><strong>{perfDetailNode.title}</strong> <span style={{ color: 'var(--text-muted)' }}>{perfDetailNode.level}</span></div>
                    <div><span style={{ color: 'var(--text-secondary)' }}>code：</span><code>{perfDetailNode.code}</code></div>
                    <div><span style={{ color: 'var(--text-secondary)' }}>环境：</span>{perfDetailNode.environment || '—'}</div>
                    <div><span style={{ color: 'var(--text-secondary)' }}>方法 / 路径：</span>{perfDetailNode.level === 'api' ? `${perfDetailNode.method ?? ''} ${perfDetailNode.path ?? ''}` : '—'}</div>
                    <div><span style={{ color: 'var(--text-secondary)' }}>事务：</span>{perfDetailNode.transaction_name || '—'}</div>
                    <div><span style={{ color: 'var(--text-secondary)' }}>来源证据：</span>{perfDetailNode.source_refs && perfDetailNode.source_refs !== '[]' ? perfDetailNode.source_refs : (Number(perfDetailNode.needs_review) === 1 ? '缺失/待审' : '已有证据')}</div>
                    <div><span style={{ color: 'var(--text-secondary)' }}>性能体检：</span>{perfDetailNode.perf_health ? `${perfDetailNode.perf_health.gateResult} · P95 ${perfDetailNode.perf_health.p95Ms}ms` : '未跑 JMeter'}</div>
                  </div>
                ) : <div style={{ marginTop: 6, color: 'var(--text-muted)' }}>点击服务图或表格节点查看方法、路径、事务、环境、证据与性能体检。</div>}
              </aside>
            </div>
            <MapStatusBar nodeCount={nodes.length} pageCount={0} coveredPages={0} scenarios={scenarios.length} confidence={confidenceSummary(nodes)} updatedAt={active?.updated_at} />
          </>
        )}
        <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-muted)' }}>性能体检只读自 JMeter 运行（perf_runs.node_code），不写 test_runs；未配置 node_code 的脚本不联动。</div>
      </div>

      <div style={{ ...card, display: 'grid', gap: 8 }} data-t06493="perf-scenarios">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><strong>性能场景</strong><span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>校验通过 → 创建 draft → 发布 → 生成性能任务</span></div>
        {scenariosLoading ? <Empty text="性能场景加载中…" /> : scenariosError ? (
          <InlineLoadError text={`性能场景加载失败：${scenariosError}`} retryLabel="重试加载场景" onRetry={() => setTick((n) => n + 1)} attr="scenarios-error" />
        ) : scenarios.length === 0 ? <Empty text="暂无场景：在下方编辑配置并创建。" /> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>场景</th><th>环境</th><th>负载</th><th>状态</th><th>版本</th><th>操作</th></tr></thead>
              <tbody>{scenarios.map((s) => (
                <tr key={s.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td>{s.name}</td><td>{s.environment}</td><td>{`${s.load_model} / ${s.concurrency} 并发 / ${s.duration_sec}s`}</td><td data-t08715="scenario-status"><TestArtifactStatusBadge value={s.status} /></td><td>v{s.version}</td>
                  <td style={{ display: 'flex', gap: 6 }}>
                    {s.status === 'draft' ? <TestIconButton icon={Upload} label="发布" hint="发布当前性能场景" text="发布" disabled={busy} onClick={() => void scenarioAction(s, 'publish')} variant="success" /> : null}
                    {s.status === 'published' ? <TestIconButton icon={ListPlus} label="生成任务" hint="按该场景生成性能测试任务" text="生成任务" disabled={busy} onClick={() => void scenarioAction(s, 'task')} variant="primary" /> : null}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {scenarioText ? (
          <div style={{ display: 'grid', gap: 6 }}>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>场景 JSON（mapId/节点 ID 已按当前地图预填；创建前逐字段校验，非法配置会返回 field/code/message）。</div>
            <textarea aria-label="性能场景 JSON" value={scenarioText} onChange={(e) => { scenarioDirtyRef.current = true; setScenarioText(e.target.value); }} rows={12} style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }} />
            <TestIconButton icon={Plus} label="创建场景" hint="校验配置并创建性能场景" text="创建场景" disabled={busy} loading={busy} onClick={() => void createScenario()} variant="primary" />
          </div>
        ) : null}
      </div>

      <div style={{ ...card, display: 'grid', gap: 8 }} data-t06499="perf-baselines">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><strong style={{ whiteSpace: 'nowrap' }}>性能基线</strong><span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>仅同场景+同环境+同指纹最近一次 passed 且指标完整的 run 入库；默认 P95×1.10 / 错误率 +0.005 / 吞吐×0.90 / 资源×1.15，可按场景阈值覆盖。</span></div>
        {baselinesLoading ? <Empty text="性能基线加载中…" /> : baselinesError ? (
          <InlineLoadError text={`性能基线加载失败：${baselinesError}`} retryLabel="重试加载基线" onRetry={() => setTick((n) => n + 1)} attr="baselines-error" />
        ) : baselines.length === 0 ? <Empty text="当前地图暂无基线：先跑出一条 passed 且指标完整的性能运行。" /> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>场景</th><th>环境</th><th>指纹</th><th>P95 / 吞吐 / 错误率</th><th>来源 run</th><th>更新时间</th><th>操作</th></tr></thead>
              <tbody>{baselines.map((b) => (
                <tr key={`${b.scenarioId}-${b.environment}-${b.fingerprint}`} style={{ borderTop: '1px solid var(--border)' }}>
                  <td>{b.scenarioName ?? b.scenarioId}</td><td>{b.environment || '—'}</td><td style={{ fontFamily: 'monospace', fontSize: 12 }}>{b.fingerprint.slice(0, 12)}…</td>
                  <td>{`${String(b.metrics.p95 ?? '—')}ms / ${String(b.metrics.throughput ?? '—')}rps / ${String(b.metrics.errorRate ?? '—')}`}</td>
                  <td style={{ fontFamily: 'monospace', fontSize: 12 }}>{b.runId.slice(0, 8)}</td><td>{b.updatedAt ? new Date(b.updatedAt).toLocaleString() : '—'}</td>
                  <td><TestIconButton icon={Trash2} label="删除基线" hint="删除该场景基线" text="删除基线" disabled={busy} onClick={() => void deleteBaseline(b)} variant="danger" /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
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
  granularity?: string;
  description?: string;
}

interface TestTaskRow {
  id: string;
  task_no: string;
  title: string;
  status: string;
  priority?: string;
  project_id: string;
  project_name?: string;
  ai_state?: string | null;
  test_type?: string;
  granularity?: string;
  health?: string;
  pass_rate?: number | null;
  run_count?: number;
  scenario_id?: string | null;
  scenario_name?: string | null;
  environment?: string;
  map_id?: string | null;
  latest_run_id?: string | null;
  last_run_at?: string | null;
  active_run_id?: string | null;
  active_run_status?: string | null;
  active_run_heartbeat_at?: string | null;
  active_run_lease_expire_at?: string | null;
  updated_at?: string | null;
}

interface DraftItem {
  id: string;
  title: string;
  description?: string;
  node_path: string;
  priority: string;
  complexity?: number;
  granularity?: string;
  status: 'pending' | 'approved' | 'rejected' | 'skipped' | 'task_created' | 'failed';
  selected: number;
  dedupe_key: string;
  target_project_id?: string | null;
}

type RejectCode = '误报' | '已覆盖' | '优先级低' | '其他';
const DRAFT_STATUS_LABEL: Record<string, string> = { draft: '草稿', reviewing: '审查中', confirmed: '已确认', discarded: '已放弃' };
const draftStatusLabel = (status: string): string => DRAFT_STATUS_LABEL[status] ?? status;

interface DraftPreflightIssue {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  itemId?: string;
  title?: string;
  taskNo?: string;
  requiresConfirm?: boolean;
}
interface DraftPreflightResult {
  ok: boolean;
  requiresConfirmation: boolean;
  draftStatus: string;
  mapVersion: string;
  mapStatus: string;
  selectedCount: number;
  blocking: DraftPreflightIssue[];
  warnings: DraftPreflightIssue[];
}

interface TestMapRow { id: string; version: string; status: string; is_active: number; node_count?: number; updated_at?: string }
interface UiNodeRow {
  id: string; level: string; code: string; title: string; route?: string; description?: string; health?: string;
  parent_id?: string; status?: string; origin?: string; confidence?: number; fingerprint?: string; source_refs?: string;
}
interface IncrementalAnalysis {
  available: boolean;
  recommendation: 'full' | 'incremental';
  reason: string;
  affectedNodeIds?: string[];
  affected?: Array<{ id: string; code: string; title: string; level: string; reasons?: string[] }>;
  ratio?: number;
  navChangedRatio?: number;
  changedFiles?: string[];
}

export function TestTasksPage() {
  const [testType] = useTestType();
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [activeId, setActiveId] = useState('');
  const [items, setItems] = useState<DraftItem[]>([]);
  const [tick, setTick] = useState(0);
  const [taskRows, setTaskRows] = useState<TestTaskRow[]>([]);
  const [tasksError, setTasksError] = useState('');
  const [taskStatusFilter, setTaskStatusFilter] = useState('');
  const [msg, setMsg] = useState('');
  const [msgTone, setMsgTone] = useState<'ok' | 'warn' | 'error'>('ok');
  const [busy, setBusy] = useState(false);
  const [maps, setMaps] = useState<TestMapRow[]>([]);
  const [mapId, setMapId] = useState('');
  const [granularity, setGranularity] = useState<'menu' | 'page' | 'function'>('function');
  const [coverageMode, setCoverageMode] = useState<'full' | 'incremental'>('full');
  const [changedText, setChangedText] = useState('');
  const [analysis, setAnalysis] = useState<IncrementalAnalysis | null>(null);
  const [forceIncremental, setForceIncremental] = useState(false);
  const [forceReason, setForceReason] = useState('');
  const [rejectCodeByItem, setRejectCodeByItem] = useState<Record<string, RejectCode>>({});
  const [mapsError, setMapsError] = useState('');
  const [draftsError, setDraftsError] = useState('');
  const [itemsError, setItemsError] = useState('');
  // T06507（FR-SPLIT-07/10）：批量操作与确认预检
  const [preflight, setPreflight] = useState<DraftPreflightResult | null>(null);
  const [batchPriority, setBatchPriority] = useState('normal');
  const [batchProjectId, setBatchProjectId] = useState('');
  const [draftSearch, setDraftSearch] = useState('');
  const [itemEdits, setItemEdits] = useState<Record<string, { title?: string; description?: string }>>({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [confirmSnapshot, setConfirmSnapshot] = useState<DraftPreflightResult | null>(null);
  const { projects } = useProjectList({ excludeInbox: true });
  const [scope] = useActiveScope();
  // T06854（P1）：产品维度可写——产品地图 rollup 与产品级草稿；聚合态（全部产品/全部项目）仍只读
  const scopeProjectId = scope.dimension === 'project' ? scope.lastProjectId : '';
  const scopeProductKey = scope.dimension === 'product' ? scope.lastProductKey : '';
  const scopeQs = scopeProjectId
    ? `&projectId=${encodeURIComponent(scopeProjectId)}`
    : (scopeProductKey ? `&productKey=${encodeURIComponent(scopeProductKey as string)}` : '');
  const canWrite = Boolean(scopeProjectId) || Boolean(scopeProductKey);
  // 产品级草稿必须落到具体项目：目标项目由产品下活跃项目选择，缺省不猜
  const [targetProjectId, setTargetProjectId] = useState('');
  const [productProjects, setProductProjects] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    if (!scopeProductKey) { setProductProjects([]); setTargetProjectId(''); return undefined; }
    let alive = true;
    void api.get<{ data: { projectIds?: string[] } }>(`/test/scopes/resolve?dimension=product&testType=${testType}&productKey=${encodeURIComponent(scopeProductKey as string)}`)
      .then((r) => {
        if (!alive) return;
        const ids = Array.isArray(r?.data?.projectIds) ? r.data.projectIds : [];
        const list = ids.map((id) => ({ id, name: projects.find((p) => p.id === id)?.name ?? id }));
        setProductProjects(list);
        setTargetProjectId((cur) => (cur && list.some((p) => p.id === cur) ? cur : (list[0]?.id ?? '')));
      })
      .catch(() => { if (alive) { setProductProjects([]); } });
    return () => { alive = false; };
  }, [scopeProductKey, projects, testType]);
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:drafts', 'test:maps', 'test:archive'] });

  const notify = (text: string, tone: 'ok' | 'warn' | 'error' = 'ok') => {
    setMsg(text);
    setMsgTone(tone);
  };

  // T06960：测试任务中心——项目内所有测试任务（不依赖草稿/深链反查）。
  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ testType });
    if (scopeProjectId) q.set('projectId', scopeProjectId);
    if (scopeProductKey) q.set('productKey', scopeProductKey);
    if (taskStatusFilter) q.set('status', taskStatusFilter);
    setTasksError('');
    void api.get<{ data: TestTaskRow[] }>(`/test/tasks?${q.toString()}`)
      .then((r) => { if (alive) setTaskRows(Array.isArray(r?.data) ? r.data : []); })
      .catch((e) => { if (alive) { setTaskRows([]); setTasksError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, [testType, scopeProjectId, scopeProductKey, taskStatusFilter, tick]);

  useEffect(() => {
    let alive = true;
    void api.get<{ data: TestMapRow[] }>(`/test/maps?testType=${testType}${scopeQs}`)
      .then((r) => {
        if (!alive) return;
        const list = Array.isArray(r?.data) ? r.data : [];
        setMaps(list);
        setMapsError('');
        setMapId((cur) => (cur && list.some((m) => m.id === cur) ? cur : (list.find((m) => Number(m.is_active) === 1)?.id ?? list[0]?.id ?? '')));
      })
      .catch((e) => { if (alive) setMapsError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [tick, scopeQs, testType]);

  useEffect(() => {
    let alive = true;
    void api.get<{ data: DraftRow[] }>(`/test/drafts?testType=${testType}${scopeQs}`)
      .then((r) => {
        if (!alive) return;
        const list = Array.isArray(r?.data) ? r.data : [];
        setDrafts(list);
        setDraftsError('');
        setActiveId((cur) => (cur && list.some((d) => d.id === cur) ? cur : (list[0]?.id ?? '')));
      })
      .catch((e) => { if (alive) setDraftsError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [tick, scopeQs, testType]);

  useEffect(() => {
    setItemsError('');
    if (!activeId) { setItems([]); return; }
    let alive = true;
    void api.get<{ data: { draft: DraftRow; items: DraftItem[] } }>(`/test/drafts/${encodeURIComponent(activeId)}?testType=${testType}`)
      .then((r) => { if (alive) { setItems(Array.isArray(r?.data?.items) ? r.data.items : []); setItemsError(''); } })
      .catch((e) => { if (alive) { setItems([]); setItemsError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, [activeId, tick, testType]);
  useEffect(() => { setPreflight(null); }, [activeId]);

  const active = drafts.find((d) => d.id === activeId);
  const changedFiles = (): string[] => {
    const text = changedText.trim();
    if (!text) return [];
    if (text.startsWith('[')) {
      try { return (JSON.parse(text) as unknown[]).map((x) => String(x)).filter(Boolean); } catch { return []; }
    }
    return text.split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean);
  };
  const analyze = async () => {
    if (!mapId) return;
    setBusy(true);
    setAnalysis(null);
    try {
      const r = await api.post<{ data: IncrementalAnalysis }>(`/test/maps/${encodeURIComponent(mapId)}/incremental/analyze`, {
        testType, changedFiles: changedFiles(),
      });
      setAnalysis(r?.data ?? null);
      notify('');
    } catch (e) {
      notify(`增量分析失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };
  /** T06854：产品地图 rollup——由产品下活跃项目的 active 地图合并发布，不扫描代码。 */
  const rollupProduct = async () => {
    if (!scopeProductKey) return;
    setBusy(true);
    try {
      const r = await api.post<{ data: { mapId: string; nodeCount: number; variantCount: number; version: string } }>('/test/maps/rollup', {
        productKey: scopeProductKey, testType,
      });
      notify(`产品地图已重建：${r.data.version} · ${r.data.nodeCount} 节点 / ${r.data.variantCount} 变体`);
      setTick((n) => n + 1);
    } catch (e) {
      notify(`重建失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };

  const create = async () => {
    if (!mapId) return;
    if (!canWrite) { notify('聚合维度只读：请先在顶栏选择具体项目或产品', 'error'); return; }
    if (scopeProductKey && !targetProjectId) {
      notify('产品级草稿必须选择目标项目：请先在「目标项目」中选择产品下的活跃项目', 'error');
      return;
    }
    if (coverageMode === 'incremental' && analysis?.available === false) {
      notify(`增量不可用：${analysis.reason}`, 'error');
      return;
    }
    if (coverageMode === 'incremental' && forceIncremental && !forceReason.trim()) {
      notify('强制增量必须填写原因（审计）', 'error');
      return;
    }
    setBusy(true);
    try {
      const r = await api.post<{ data: { draft: DraftRow; analysis?: IncrementalAnalysis; stats?: { weakSkipped?: number } } }>('/test/drafts', {
        testType, mapId, granularity, coverageMode,
        // T06854：产品地图没有 project_id，必须显式指定草稿落到哪个活跃项目
        ...(scopeProductKey && targetProjectId ? { targetProjectId } : {}),
        ...(coverageMode === 'incremental' ? {
          incremental: { changedFiles: changedFiles(), force: forceIncremental, reason: forceReason },
        } : {}),
      });
      const weakSkipped = Number(r.data.stats?.weakSkipped ?? 0);
      notify(`已生成草稿：${r.data.draft.name}（${draftStatusLabel(r.data.draft.status)}）${weakSkipped ? `；已跳过 ${weakSkipped} 个占位/依赖前置状态的功能点` : ''}`);
      setAnalysis(r.data.analysis ?? analysis);
      setActiveId(r.data.draft.id);
      setTick((n) => n + 1);
    } catch (e) {
      notify(`生成失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };
  const reject = async (item: DraftItem) => {
    if (!active) return;
    if (!canWrite) { notify('聚合/产品维度只读：请先在顶栏选择具体项目', 'error'); return; }
    const code = rejectCodeByItem[item.id] ?? '误报';
    const reason = code === '其他'
      ? (await askInput({ title: '驳回原因（必填）', placeholder: '说明为何驳回该草稿条目', okText: '驳回' }) ?? '').trim()
      : code;
    if (!reason) return;
    setBusy(true);
    try {
      const r = await api.patch<{ data: { items: DraftItem[] } }>(`/test/drafts/${active.id}`, {
        testType, items: [{ itemId: item.id, rejected: true, rejectCode: code, rejectReason: reason }],
      });
      setItems(Array.isArray(r?.data?.items) ? r.data.items : items);
      setPreflight(null);
      notify(`已驳回：${item.title}（${code}）`);
      setTick((n) => n + 1);
    } catch (e) {
      notify(`驳回失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };
  const toggle = async (item: DraftItem, selected: boolean) => {
    if (!active) return;
    if (!canWrite) { notify('聚合/产品维度只读：请先在顶栏选择具体项目', 'error'); return; }
    setBusy(true);
    try {
      const r = await api.patch<{ data: { items: DraftItem[] } }>(`/test/drafts/${active.id}`, {
        testType,
        items: [{ itemId: item.id, selected }],
      });
      setItems(Array.isArray(r?.data?.items) ? r.data.items : items);
      setPreflight(null);
      notify('');
      setTick((n) => n + 1);
    } catch (e) {
      notify(`保存失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };
  const exportDraftNow = async () => {
    if (!active) return;
    setBusy(true);
    try {
      const r = await api.getDownload(`/test/drafts/${active.id}/export?testType=${testType}&format=csv`);
      saveBlob(r.blob, r.filename || 'test-draft.csv');
      notify(`已导出草稿 CSV：${r.filename}`);
    } catch (e) {
      notify(`导出失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };
  const saveItem = async (item: DraftItem, patch: { title?: string; description?: string }) => {
    if (!active || !canWrite) return;
    setBusy(true);
    try {
      const r = await api.patch<{ data: { items?: DraftItem[] } }>(`/test/drafts/${encodeURIComponent(active.id)}/items/${encodeURIComponent(item.id)}`, {
        testType, ...patch,
      });
      if (Array.isArray(r?.data?.items)) setItems(r.data.items);
      setItemEdits((cur) => {
        const next = { ...cur };
        delete next[item.id];
        return next;
      });
      setPreflight(null);
      notify(`条目已保存：${patch.title ?? item.title}`);
      setTick((n) => n + 1);
    } catch (e) {
      notify(`条目保存失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };
  const invertSelection = async () => {
    if (!active) return;
    if (!canWrite) { notify('聚合/产品维度只读：请先在顶栏选择具体项目', 'error'); return; }
    const pending = items.filter((it) => it.status === 'pending');
    if (pending.length === 0) return;
    setBusy(true);
    try {
      const r = await api.patch<{ data: { items?: DraftItem[] } }>(`/test/drafts/${encodeURIComponent(active.id)}`, {
        testType, items: pending.map((it) => ({ itemId: it.id, selected: !it.selected })),
      });
      if (Array.isArray(r?.data?.items)) setItems(r.data.items);
      setPreflight(null);
      notify(`已反选 ${pending.length} 条待确认条目`);
      setTick((n) => n + 1);
    } catch (e) {
      notify(`反选失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };
  const selectedPending = items.filter((it) => it.status === 'pending' && Boolean(it.selected));
  const visibleItems = items.filter((it) => {
    const q = draftSearch.trim().toLowerCase();
    if (!q) return true;
    return `${it.title} ${it.node_path}`.toLowerCase().includes(q);
  });
  const toggleAll = async (select: boolean) => {
    if (!active) return;
    if (!canWrite) { notify('聚合/产品维度只读：请先在顶栏选择具体项目', 'error'); return; }
    setBusy(true);
    try {
      const r = await api.post<{ data: { items: DraftItem[] } }>(`/test/drafts/${encodeURIComponent(active.id)}/items/batch`, {
        testType, action: select ? 'select' : 'unselect', itemIds: items.filter((it) => it.status === 'pending').map((it) => it.id),
      });
      setItems(Array.isArray(r?.data?.items) ? r.data.items : items);
      setPreflight(null);
      notify(select ? '已全选待确认条目' : '已取消全选');
      setTick((n) => n + 1);
    } catch (e) {
      notify(`全选失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };
  const batchApply = async (action: 'priority' | 'target_project' | 'delete') => {
    if (!active || selectedPending.length === 0) return;
    if (!canWrite) { notify('聚合/产品维度只读：请先在顶栏选择具体项目', 'error'); return; }
    if (action === 'target_project' && !batchProjectId) { notify('请选择目标项目', 'error'); return; }
    if (action === 'delete' && !globalThis.confirm(`删除已选 ${selectedPending.length} 条草稿条目？该操作不可恢复。`)) return;
    setBusy(true);
    try {
      const r = await api.post<{ data: { updated: number; deleted: number; items: DraftItem[] } }>(`/test/drafts/${encodeURIComponent(active.id)}/items/batch`, {
        testType, action,
        itemIds: selectedPending.map((it) => it.id),
        ...(action === 'priority' ? { priority: batchPriority } : {}),
        ...(action === 'target_project' ? { targetProjectId: batchProjectId } : {}),
      });
      setItems(Array.isArray(r?.data?.items) ? r.data.items : items);
      setPreflight(null);
      setTick((n) => n + 1);
      notify(action === 'delete' ? `已删除 ${r.data.deleted} 条` : `已更新 ${r.data.updated} 条`);
    } catch (e) {
      notify(`批量操作失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };
  const runPreflight = async (): Promise<DraftPreflightResult | null> => {
    if (!active) return null;
    try {
      const r = await api.get<{ data: DraftPreflightResult }>(`/test/drafts/${encodeURIComponent(active.id)}/preflight?testType=${testType}`);
      setPreflight(r?.data ?? null);
      return r?.data ?? null;
    } catch (e) {
      notify(`预检失败：${e instanceof Error ? e.message : String(e)}`, 'error');
      return null;
    }
  };
  const openConfirm = async () => {
    if (!active) return;
    if (!canWrite) { notify('聚合/产品维度只读：请先在顶栏选择具体项目', 'error'); return; }
    setBusy(true);
    try {
      const p = await runPreflight();
      if (!p) return;
      if (!p.ok) { notify(`预检未通过：${p.blocking.map((b) => b.message).join('；')}`, 'error'); return; }
      setConfirmSnapshot(p);
      setConfirmChecked(false);
      setConfirmOpen(true);
    } finally { setBusy(false); }
  };
  const doConfirm = async () => {
    if (!active || !confirmSnapshot || !confirmChecked) return;
    setBusy(true);
    try {
      const r = await api.post<{ data: { createdCount: number; skippedCount: number; skipped: Array<{ reason: string }> } }>(
        `/test/drafts/${active.id}/confirm`,
        { testType, actor: 'local', acknowledgeWarnings: confirmSnapshot.requiresConfirmation },
      );
      notify(`已创建 ${r.data.createdCount} 个任务${r.data.skippedCount ? `，跳过 ${r.data.skippedCount} 条（${r.data.skipped.map((s) => s.reason).join('；')}）` : ''}`);
      setConfirmOpen(false);
      setConfirmChecked(false);
      setConfirmSnapshot(null);
      setPreflight(null);
      setTick((n) => n + 1);
    } catch (e) {
      notify(`确认失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBusy(false); }
  };
  const confirmTargets = Array.from(new Set(selectedPending.map((it) => it.target_project_id ?? ''))).filter(Boolean);
  const confirmTargetText = confirmTargets.length
    ? confirmTargets.map((id) => projects.find((pr) => pr.id === id)?.name ?? id).join('、')
    : '目标项目（未指定）';
  const confirmSkipCount = confirmSnapshot
    ? confirmSnapshot.warnings.filter((w) => w.requiresConfirm || /占用|已存在|跳过|dedupe/i.test(`${w.code} ${w.message}`)).length
    : 0;

  return (
    <PageShell title="测试任务" subtitle="拆分草稿、审查、确认、任务清单（事件到达后 300ms 内自动刷新）" icon={<ListChecks size={18} />}>
      <div style={{ ...card, display: 'grid', gap: 8 }} data-t06960="test-task-center">
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <strong>测试任务中心</strong>
          <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{`${testType === 'ui' ? 'UI 自动化' : '性能测试'}任务 · 共 ${taskRows.length} 条`}</span>
          <select aria-label="任务状态筛选" value={taskStatusFilter} onChange={(e) => setTaskStatusFilter(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
            <option value="">全部状态</option><option value="todo">待处理</option><option value="done">已完成</option>
          </select>
          <TestIconButton icon={RefreshCw} label="刷新任务" hint="重新加载测试任务列表" onClick={() => setTick((n) => n + 1)} className="mt-test-icon-btn--push-right" />
        </div>
        {tasksError ? <div role="alert" data-t06960="task-list-error" style={{ color: 'var(--danger)', fontSize: 13 }}>{`任务列表加载失败：${tasksError}`}</div> : null}
        {taskRows.length === 0 ? <Empty text={tasksError ? '任务列表不可用' : '当前项目暂无测试任务：先从草稿确认生成，或在性能地图中生成任务。'} /> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>任务</th><th>状态</th><th style={{ width: 78 }}>优先级</th><th>粒度/健康度</th><th>通过率/运行</th><th>场景/环境</th><th>更新时间</th><th>执行入口</th></tr></thead>
              <tbody>{taskRows.map((row) => (
                <tr key={row.id} style={{ borderTop: '1px solid var(--border)' }} data-task-no={row.task_no}>
                  <td><button onClick={() => openTestDeepLink({ tab: 'test-task-monitor', taskNo: row.task_no, testType })} style={{ border: 0, background: 'none', color: '#2f6fed', cursor: 'pointer', padding: 0 }}>{row.task_no}</button><div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{stripTestTitleProject(row.title, projects.find((p) => p.id === row.project_id)?.name)}</div></td>
                  {/* T08715：状态与 AI 状态、粒度与健康度全部走中文口径，不再露英文枚举 */}
                  {/* T08739：状态与 AI 状态用色彩标签；状态变更后随 useTestRefresh 重渲染自动换色 */}
                  <td data-t08715="task-status" data-t08739-cell="task-status">
                    <div className="t08739-stack">
                      <TestTaskStatusBadge value={row.status} />
                      {row.ai_state ? <TestAiStateBadge value={row.ai_state} /> : null}
                    </div>
                  </td>
                  <td data-t08739-cell="task-priority"><TestPriorityBadge value={row.priority} /></td>
                  <td data-t08715="task-granularity">{`${testGranularityLabel(row.granularity)} · ${testHealthLabel(row.health)}`}</td>
                  <td>{`${row.pass_rate == null ? '—' : `${row.pass_rate}%`} / ${row.run_count ?? 0} 次`}</td>
                  <td>{row.scenario_name ? `${row.scenario_name} · ${row.environment ?? ''}` : '—'}</td>
                  <td>{row.updated_at ? new Date(row.updated_at).toLocaleString() : '—'}</td>
                  <td data-t06960="task-agent-entry">
                    {row.active_run_status ? (
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ color: row.active_run_status === 'running' ? '#2f6fed' : '#8a94a6', fontSize: 12 }}>
                          {row.active_run_status === 'running' ? 'Agent 执行中' : row.active_run_status === 'optimizing' ? 'Agent 优化中' : 'Agent 排队中'}
                        </span>
                        {row.active_run_id ? <TestIconButton icon={Eye} label="查看运行" hint="打开当前任务的运行详情" data-t06960="task-run-view" onClick={() => openTestDeepLink({ tab: 'test-run-detail', runId: row.active_run_id!, testType })} variant="ghost" /> : null}
                      </div>
                    ) : row.status === 'todo' ? (
                      <span title="页面为只读入口，不发起执行；由外部 Agent 通过 mtask_test_claim 领取" style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
                        等待 Agent 领取
                      </span>
                    ) : (
                      <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>—</span>
                    )}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
      <div style={{ ...card, display: 'grid', gap: 8 }} data-t06495="split-bar">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <strong>新建拆分</strong>
          <input type="search" aria-label="搜索草稿条目" value={draftSearch} onChange={(e) => setDraftSearch(e.target.value)} placeholder="搜索标题/节点路径" data-t06495="draft-search" style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', width: 180 }} />
          <select aria-label="拆分地图版本" value={mapId} onChange={(e) => { setMapId(e.target.value); setAnalysis(null); }} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
            {maps.length === 0 ? <option value="">{mapsError ? '地图加载失败' : '暂无已发布地图'}</option> : maps.map((m) => <option key={m.id} value={m.id}>{`${m.version} · ${testArtifactStatusLabel(m.status)}${Number(m.is_active) === 1 ? ' · active' : ''}`}</option>)}
          </select>
          <select aria-label="拆分粒度" value={granularity} onChange={(e) => setGranularity(e.target.value as 'menu' | 'page' | 'function')} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
            <option value="menu">菜单级</option><option value="page">页面级</option><option value="function">功能点级</option>
          </select>
          <select aria-label="覆盖方式" value={coverageMode} onChange={(e) => { setCoverageMode(e.target.value as 'full' | 'incremental'); setAnalysis(null); }} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
            <option value="full">全量</option><option value="incremental">增量</option>
          </select>
          {coverageMode === 'incremental' ? <TestIconButton icon={ScanSearch} label="影响面分析" hint="按代码变更文件分析受影响节点" disabled={busy || !mapId || !canWrite} onClick={() => void analyze()} /> : null}
          {/* T06854：产品级草稿必须落到具体项目——目标项目来自产品下活跃项目 */}
          {scopeProductKey ? (
            <select aria-label="目标项目" value={targetProjectId} onChange={(e) => setTargetProjectId(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
              {productProjects.length === 0 ? <option value="">产品下无活跃项目</option> : productProjects.map((p) => <option key={p.id} value={p.id}>{`目标项目：${p.name}`}</option>)}
            </select>
          ) : null}
          <TestIconButton icon={FilePlus2} label="生成草稿" hint="按当前地图与粒度拆分测试草稿" disabled={busy || !mapId || !canWrite || (scopeProductKey !== '' && !targetProjectId) || (coverageMode === 'incremental' && analysis?.available === false)} onClick={() => void create()} variant="primary" />
          {scopeProductKey && maps.length === 0 ? (
            <TestIconButton icon={RefreshCw} label="重建地图" hint="重建产品级聚合地图" data-t06854="rollup" disabled={busy} onClick={() => void rollupProduct()} variant="warning" />
          ) : null}
          {!canWrite ? <span data-t06495="split-hint" style={{ fontSize: 12, color: 'var(--warning)' }}>{scope.dimension === 'product' ? '全部产品为只读聚合' : '聚合只读'}：请先在顶栏选择具体项目或产品后可生成草稿</span> : null}
        </div>
        {mapsError ? (
          <div data-t06495="maps-error" role="alert" style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: 'var(--danger)' }}>
            <span>{`地图加载失败：${mapsError}`}</span>
            <TestIconButton icon={RefreshCw} label="重试" hint="重新加载地图列表" type="button" onClick={() => setTick((n) => n + 1)} variant="ghost" />
          </div>
        ) : null}
        {coverageMode === 'incremental' ? (
          <div style={{ display: 'grid', gap: 6 }}>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>代码变更文件（每行一个或 JSON 数组；留空则按地图基线 commit 自动 git diff）</div>
            <textarea aria-label="代码变更文件" data-t06495="changed-files" value={changedText} onChange={(e) => setChangedText(e.target.value)} rows={2} placeholder="src/pages/foo.tsx" style={{ fontFamily: 'monospace', fontSize: 12 }} />
            {analysis ? (
              <div data-t06495="analyze-result" style={{ fontSize: 12, border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                <strong style={{ color: !analysis.available || analysis.recommendation === 'full' ? '#b26a00' : '#12a150' }}>
                  {analysis.available ? (analysis.recommendation === 'full' ? '推荐全量' : '可增量') : '增量禁用'}
                </strong>
                <div style={{ color: 'var(--text-secondary)' }}>{`${analysis.reason}（受影响 ${analysis.affectedNodeIds?.length ?? 0}，占比 ${((analysis.ratio ?? 0) * 100).toFixed(1)}%）`}</div>
                {analysis.recommendation === 'full' && analysis.available ? (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
                    <label><input type="checkbox" checked={forceIncremental} onChange={(e) => setForceIncremental(e.target.checked)} /> 强制增量</label>
                    <input aria-label="强制增量原因" value={forceReason} onChange={(e) => setForceReason(e.target.value)} placeholder="强制原因（审计）" style={{ flex: 1, padding: '3px 6px', borderRadius: 6, border: '1px solid var(--border)' }} />
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <div style={{ ...card, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }} data-t06485="draft-bar">
        <strong>草稿</strong>
        <select aria-label="当前草稿" value={activeId} onChange={(e) => setActiveId(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}>
          {drafts.length === 0 ? <option value="">{draftsError ? '草稿加载失败' : '暂无草稿'}</option> : drafts.map((d) => <option key={d.id} value={d.id}>{`${d.name} · ${draftStatusLabel(d.status)} · ${d.selected_count}/${d.item_count}`}</option>)}
        </select>
        <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>共 {drafts.length} 份</span>
        {draftsError ? (
          <span data-t06485="drafts-error" role="alert" style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: 'var(--danger)' }}>
            {`草稿加载失败：${draftsError}`}
            <TestIconButton icon={RefreshCw} label="重试" hint="重新加载草稿列表" onClick={() => setTick((n) => n + 1)} variant="ghost" />
          </span>
        ) : null}
        {active && !canWrite ? <span data-t06485="readonly-hint" style={{ fontSize: 12, color: 'var(--warning)' }}>聚合只读：选择具体项目后可批量/确认</span> : null}
        {active ? <TestIconButton icon={Download} label="导出草稿" hint="导出当前草稿为 CSV" data-t06497="draft-export" disabled={busy} onClick={() => void exportDraftNow()} className="mt-test-icon-btn--push-right" /> : null}
        {active && ['draft', 'reviewing'].includes(active.status) ? (
          <TestIconButton icon={CheckCircle2} label="确认生成" hint="确认拆分范围并生成任务" data-t06507="confirm" disabled={busy || !canWrite} title={canWrite ? undefined : '聚合/产品维度只读，请先选择具体项目'} onClick={() => void openConfirm()} variant="primary" />
        ) : null}
      </div>
      {active && ['draft', 'reviewing'].includes(active.status) ? (
        <div style={{ ...card, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }} data-t06507="draft-batch-bar">
          <strong>批量</strong>
          <span style={{ color: 'var(--text-secondary)' }}>{`已选 ${selectedPending.length} 条`}</span>
          <TestIconButton icon={CheckSquare} label="全选" hint="选中全部待确认条目" data-t06507="select-all" disabled={busy || !canWrite} onClick={() => void toggleAll(true)} />
          <TestIconButton icon={Square} label="取消全选" hint="取消全部选择" data-t06507="select-none" disabled={busy || !canWrite} onClick={() => void toggleAll(false)} />
          <TestIconButton icon={FlipHorizontal2} label="反选" hint="反转当前选择" data-t06507="select-invert" disabled={busy || !canWrite || items.filter((it) => it.status === 'pending').length === 0} onClick={() => void invertSelection()} />
          <select aria-label="批量优先级" value={batchPriority} onChange={(e) => setBatchPriority(e.target.value)} style={{ padding: '3px 6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }} data-t06507="batch-priority">
            <option value="low">低</option><option value="normal">普通</option><option value="high">高</option><option value="urgent">紧急</option>
          </select>
          <TestIconButton icon={ArrowUpDown} label="应用优先级" hint="把批量优先级应用到选中条目" disabled={busy || !canWrite || selectedPending.length === 0} onClick={() => void batchApply('priority')} />
          <select aria-label="批量目标项目" value={batchProjectId} onChange={(e) => setBatchProjectId(e.target.value)} style={{ padding: '3px 6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }} data-t06507="batch-project">
            <option value="">目标项目…</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <TestIconButton icon={FolderInput} label="应用目标" hint="把批量目标项目应用到选中条目" disabled={busy || !canWrite || selectedPending.length === 0 || !batchProjectId} onClick={() => void batchApply('target_project')} />
          <TestIconButton icon={Trash2} label="删除条目" hint="删除选中的草稿条目" data-t06507="batch-delete" disabled={busy || !canWrite || selectedPending.length === 0} onClick={() => void batchApply('delete')} variant="danger" />
          <TestIconButton icon={ClipboardCheck} label="确认预检" hint="检查选中条目的地图与目标项目" data-t06507="preflight" disabled={busy || !canWrite || selectedPending.length === 0} onClick={() => void runPreflight()} className="mt-test-icon-btn--push-right" />
        </div>
      ) : null}
      {preflight ? (
        <div style={{ ...card, display: 'grid', gap: 6, fontSize: 13 }} data-t06507="draft-preflight">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <strong style={{ color: preflight.ok ? '#12a150' : '#d92d20' }}>{preflight.ok ? '预检通过' : '预检阻断'}</strong>
            <span style={{ color: 'var(--text-secondary)' }}>{`地图 ${preflight.mapVersion} · ${preflight.mapStatus} · 已选 ${preflight.selectedCount} 条`}</span>
          </div>
          {preflight.blocking.length > 0 ? (
            <div data-t06507="preflight-blocking" style={{ color: '#d92d20' }}>
              {preflight.blocking.map((b) => <div key={`${b.code}-${b.itemId ?? ''}`}>{`${b.code}：${b.message}`}</div>)}
            </div>
          ) : null}
          {preflight.warnings.length > 0 ? (
            <div data-t06507="preflight-warnings" style={{ color: '#b26a00' }}>
              {preflight.warnings.map((w) => <div key={`${w.code}-${w.itemId ?? ''}`}>{`${w.code}${w.requiresConfirm ? '（需确认）' : ''}：${w.message}`}</div>)}
            </div>
          ) : null}
          {preflight.ok ? (
            <TestIconButton icon={CheckCircle2} label="生成任务" hint="按预检结果创建测试任务" data-t06507="preflight-confirm" disabled={busy} onClick={() => void openConfirm()} variant="primary" className="mt-test-icon-btn--justify-start" />
          ) : null}
        </div>
      ) : null}
      {msg ? (
        <div
          role={msgTone === 'error' ? 'alert' : 'status'}
          aria-live={msgTone === 'error' ? 'assertive' : 'polite'}
          style={{ ...card, color: msgTone === 'error' ? 'var(--danger)' : msgTone === 'warn' ? 'var(--warning)' : '#12a150', fontSize: 13 }}
          data-t06485="draft-msg"
        >
          {msg}
        </div>
      ) : null}
      {confirmOpen && confirmSnapshot ? (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} data-t06507="confirm-dialog" role="dialog" aria-modal="true" aria-label="确认生成测试任务">
          <div style={{ ...card, width: 'min(560px, 92vw)', display: 'grid', gap: 10, maxHeight: '85vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 15 }}>确认拆分范围</strong>
              <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{`地图 ${confirmSnapshot.mapVersion} · ${confirmSnapshot.mapStatus}`}</span>
            </div>
            <div style={{ fontSize: 13 }}>{`将创建 ${confirmSnapshot.selectedCount} 个任务到 ${confirmTargetText}`}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{`已选 ${confirmSnapshot.selectedCount} 条 · 预计跳过/阻断 ${confirmSkipCount} 条 · 地图 ${confirmSnapshot.mapVersion}`}</div>
            {confirmSnapshot.warnings.length > 0 ? (
              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8, display: 'grid', gap: 4, fontSize: 12, color: '#b26a00' }}>
                {confirmSnapshot.warnings.map((w) => <div key={`${w.code}-${w.itemId ?? ''}`}>{`${w.code}${w.requiresConfirm ? '（需确认）' : ''}：${w.message}`}</div>)}
              </div>
            ) : null}
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={confirmChecked} onChange={(e) => setConfirmChecked(e.target.checked)} data-t06507="confirm-ack" />
              我已确认拆分范围（含跳过/占用与目标项目）
            </label>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <TestIconButton icon={X} label="取消" hint="关闭确认弹窗" data-t06507="confirm-cancel" type="button" disabled={busy} onClick={() => { setConfirmOpen(false); setConfirmChecked(false); setConfirmSnapshot(null); }} variant="ghost" />
              <TestIconButton icon={CheckCircle2} label="确认生成" hint="创建已确认范围的测试任务" data-t06507="confirm-submit" type="button" disabled={busy || !confirmChecked} onClick={() => void doConfirm()} variant="primary" />
            </div>
          </div>
        </div>
      ) : null}
      <div data-t06485="draft-workspace" style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <aside data-t06485="draft-list" style={{ width: 280, flex: '0 0 280px', ...card, boxSizing: 'border-box', display: 'grid', gap: 6, maxHeight: 520, overflowY: 'auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <strong style={{ fontSize: 13 }}>草稿列表</strong>
            <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{`${drafts.length} 份`}</span>
          </div>
          {draftsError ? <div role="alert" style={{ color: 'var(--danger)', fontSize: 12 }}>{`草稿加载失败：${draftsError}`}</div> : null}
          {drafts.length === 0 ? <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>暂无草稿</div> : drafts.map((d) => {
            const current = d.id === activeId;
            return (
              <button key={d.id} type="button" data-draft-row-id={d.id} onClick={() => setActiveId(d.id)} style={{
                textAlign: 'left', padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
                border: `1px solid ${current ? '#2f6fed' : 'var(--border)'}`,
                background: current ? 'rgba(47,111,237,0.08)' : 'transparent', color: 'inherit',
              }}>
                <div style={{ fontSize: 12, fontWeight: current ? 600 : 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>{`${draftStatusLabel(d.status)} · ${d.selected_count}/${d.item_count}`}</div>
              </button>
            );
          })}
        </aside>
        <div style={{ ...card, flex: 1, minWidth: 0 }} data-t06485="draft-items">
        {!active ? <Empty text="暂无草稿：先在地图页拆分生成草稿。" /> : itemsError ? (
          <div data-t06485="items-error" role="alert" style={{ display: 'flex', gap: 8, alignItems: 'center', color: 'var(--danger)', fontSize: 13 }}>
            <span>{`条目加载失败：${itemsError}`}</span>
            <TestIconButton icon={RefreshCw} label="重试" hint="重新加载草稿条目" onClick={() => setTick((n) => n + 1)} variant="ghost" />
          </div>
        ) : items.length === 0 ? <Empty text="该草稿暂无条目。" /> : visibleItems.length === 0 ? <Empty text={`无匹配条目：${draftSearch}`} /> : (
          <div data-t06485="draft-table-scroll" style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: 1240, borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th style={{ width: 36 }}>选</th><th style={{ width: 260 }}>标题/描述（可编辑）</th><th>节点</th><th>目标项目</th><th>复杂度</th><th>粒度</th><th>优先级</th><th>去重提示</th><th>状态</th><th style={{ width: 150 }}>驳回</th></tr></thead>
              <tbody>{visibleItems.map((it) => {
                const editable = it.status === 'pending' && ['draft', 'reviewing'].includes(active.status);
                const edit = itemEdits[it.id] ?? {};
                const targetName = it.target_project_id ? (projects.find((pr) => pr.id === it.target_project_id)?.name ?? it.target_project_id) : '—';
                return (
                  <tr key={it.id} data-item-status={it.status} style={{ borderTop: '1px solid var(--border)', opacity: editable ? 1 : 0.7 }}>
                    <td><input aria-label={`选择条目：${it.title}`} type="checkbox" checked={Boolean(it.selected)} disabled={!editable || busy || !canWrite} onChange={(e) => void toggle(it, e.target.checked)} /></td>
                    <td>
                      {editable ? (
                        <div style={{ display: 'grid', gap: 4 }}>
                          <input
                            aria-label={`条目标题：${it.title}`}
                            value={edit.title ?? it.title}
                            disabled={busy || !canWrite}
                            onChange={(e) => setItemEdits((cur) => ({ ...cur, [it.id]: { ...cur[it.id], title: e.target.value } }))}
                            onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== it.title) void saveItem(it, { title: v }); }}
                            style={{ padding: '3px 6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }}
                          />
                          <input
                            aria-label={`条目描述：${it.title}`}
                            value={edit.description ?? it.description ?? ''}
                            placeholder="补充描述（可编辑）"
                            disabled={busy || !canWrite}
                            onChange={(e) => setItemEdits((cur) => ({ ...cur, [it.id]: { ...cur[it.id], description: e.target.value } }))}
                            onBlur={(e) => { const v = e.target.value; if (v !== (it.description ?? '')) void saveItem(it, { description: v }); }}
                            style={{ padding: '3px 6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit', fontSize: 12 }}
                          />
                        </div>
                      ) : (
                        <div><div>{it.title}</div>{it.description ? <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{it.description}</div> : null}</div>
                      )}
                    </td>
                    <td style={{ color: 'var(--text-secondary)' }}>{it.node_path}</td>
                    <td>{targetName}</td>
                    <td>{it.complexity ?? '—'}</td>
                    <td data-t08715="draft-granularity">{testGranularityLabel(it.granularity ?? active.granularity)}</td>
                    <td data-t08715="draft-priority" data-t08739-cell="draft-priority"><TestPriorityBadge value={it.priority} /></td>
                    <td style={{ color: it.status === 'skipped' ? '#b26a00' : 'var(--text-secondary)', fontSize: 12 }}>{it.status === 'skipped' ? '已存在（去重命中）' : `键 ${String(it.dedupe_key ?? '').slice(0, 8)}…`}</td>
                    <td data-t08739-cell="draft-item-status">
                      {it.status === 'skipped'
                        ? <TestDraftItemStatusBadge value="skipped" label="已存在，占用中" />
                        : it.status === 'pending'
                          ? <TestDraftItemStatusBadge value="pending" label={editable ? '可确认' : '待确认'} />
                          : <TestDraftItemStatusBadge value={it.status} />}
                    </td>
                    <td>{editable ? (
                      <span style={{ display: 'flex', gap: 4 }}>
                        <select aria-label={`驳回原因：${it.title}`} value={rejectCodeByItem[it.id] ?? '误报'} onChange={(e) => setRejectCodeByItem((cur) => ({ ...cur, [it.id]: e.target.value as RejectCode }))} style={{ fontSize: 11 }} data-t06495="reject-code">
                          <option value="误报">误报</option><option value="已覆盖">已覆盖</option><option value="优先级低">优先级低</option><option value="其他">其他</option>
                        </select>
                        <TestIconButton icon={Ban} label="驳回" hint="按所选原因驳回该草稿条目" disabled={busy || !canWrite} onClick={() => void reject(it)} data-t06495="reject" variant="danger" />
                      </span>
                    ) : '—'}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
        </div>
      </div>
    </PageShell>
  );
}

interface RunRow {
  id: string;
  task_no?: string;
  task_title?: string;
  test_type?: string;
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
  p50_ms?: number | null; p95_ms?: number | null; p99_ms?: number | null;
  throughput_rps?: number | null; error_rate?: number | null;
  requests?: number; failed_requests?: number; resource_json?: string | null;
  metrics_at?: string | null; metrics_incomplete?: number;
  error_code?: string | null;
  regression_status?: string | null; baseline_run_id?: string | null;
}

function fmtDur(ms?: number | null): string {
  if (!ms) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function StatusChip({ status, errorCode }: { status: string; errorCode?: string | null }) {
  // T08739：运行状态复用统一色彩标签；租约超时保留专门文案
  if (status === 'blocked' && errorCode === 'TEST_TIMEOUT_LEASE') {
    return <TestRunStatusBadge value="timeout" label="租约超时" size="sm" />;
  }
  return <TestRunStatusBadge value={status} size="sm" />;
}

export function TestRunsPage() {
  const [scope] = useActiveScope();
  const [testType, setTestType] = useTestType();
  const [filter, setFilter] = useState('');
  const [platform, setPlatform] = useState('');
  const [view, setView] = useState<'list' | 'board'>('list');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<RunRow[]>([]);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:runs', 'test:issues', 'test:archive', 'test:maps'] });
  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ testType });
    if (filter) q.set('status', filter);
    if (platform) q.set('platform', platform);
    if (scope.dimension === 'project' && scope.lastProjectId) q.set('projectId', scope.lastProjectId);
    if (scope.dimension === 'product' && scope.lastProductKey) q.set('productKey', scope.lastProductKey);
    setPage(1);
    setError('');
    void api.get<{ data: RunRow[] }>(`/test/runs?${q.toString()}`)
      .then((r) => { if (alive) setRows(Array.isArray(r?.data) ? r.data : []); })
      .catch((e) => { if (alive) { setRows([]); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, [filter, platform, testType, tick, scope.dimension, scope.lastProjectId, scope.lastProductKey]);
  const pageSize = 50;
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const pageRows = rows.slice((page - 1) * pageSize, page * pageSize);
  const boardColumns = [
    ['queued', '排队'], ['running', '运行中'], ['optimizing', '优化中'], ['passed', '通过'], ['failed', '失败'], ['blocked', '阻塞'], ['aborted', '已终止'],
  ] as Array<[string, string]>;
  const tabs = [['', '全部'], ['running', '运行中'], ['queued', '排队'], ['passed', '通过'], ['failed', '失败']];
  return (
    <PageShell title="测试运行" subtitle="运行列表/看板；点击详情查看步骤与证据，点击任务标题进入专属监控" icon={<PlayCircle size={18} />}>
      <div role="group" aria-label="测试类型" style={{ ...card, display: 'flex', gap: 6, alignItems: 'center' }} data-t06483="run-type">
        {(['ui', 'performance'] as const).map((t) => (
          <TestIconButton key={t} icon={t === 'ui' ? Bot : Gauge} label={t === 'ui' ? 'UI 自动化' : '性能测试'} hint={t === 'ui' ? '查看 UI 自动化运行' : '查看性能测试运行'} aria-pressed={testType === t} onClick={() => setTestType(t)} variant={testType === t ? 'primary' : 'secondary'} />
        ))}
      </div>
      <div role="group" aria-label="运行状态筛选" style={{ ...card, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }} data-t06483="run-filters">
        {tabs.map(([key, label]) => (
          <TestIconButton
            key={key || 'all'}
            icon={key === '' ? List : key === 'running' ? Loader2 : key === 'queued' ? Clock3 : key === 'passed' ? CheckCircle2 : XCircle}
            label={label}
            hint={key === '' ? '显示全部状态的运行' : `只显示${label}状态的运行`}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            variant={filter === key ? 'primary' : 'secondary'}
          />
        ))}
        <select aria-label="平台筛选" value={platform} onChange={(e) => setPlatform(e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'inherit' }} data-t06483="platform-filter">
          <option value="">全部平台</option><option value="chrome">chrome</option><option value="chromium">chromium</option><option value="jmeter">压测平台（jmeter）</option>
        </select>
        <span role="group" aria-label="运行视图" style={{ display: 'flex', gap: 4 }}>
          <TestIconButton icon={List} label="列表视图" hint="以表格查看运行记录" aria-pressed={view === 'list'} onClick={() => setView('list')} data-t06483="run-view-list" variant={view === 'list' ? 'primary' : 'secondary'} />
          <TestIconButton icon={LayoutGrid} label="看板视图" hint="按状态分栏查看运行记录" aria-pressed={view === 'board'} onClick={() => setView('board')} data-t06483="run-view-board" variant={view === 'board' ? 'primary' : 'secondary'} />
        </span>
        <span data-t06483="run-count" style={{ marginLeft: 'auto', color: 'var(--text-secondary)', fontSize: 12 }}>共 {rows.length} 条{totalPages > 1 ? ` · 第 ${page}/${totalPages} 页` : ''}</span>
      </div>
      {error ? (
        <div role="alert" aria-live="assertive" data-t06483="runs-error" style={{ ...card, marginBottom: 10, borderColor: 'var(--danger)', color: 'var(--danger)', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
          <span>{`运行列表加载失败：${error}`}</span>
          <TestIconButton icon={RefreshCw} label="重试" hint="重新加载运行列表" onClick={() => setTick((n) => n + 1)} variant="ghost" />
        </div>
      ) : null}
      <div style={card} data-t06483="run-list">
        {rows.length === 0 ? (error ? null : filter ? (
          <div data-t06483="runs-empty" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', color: 'var(--text-muted)', fontSize: 13 }}>
            <span>没有符合筛选条件的运行。</span>
            <TestIconButton icon={FilterX} label="清除筛选" hint="清除当前状态筛选" onClick={() => setFilter('')} variant="ghost" />
          </div>
        ) : (
          <div data-t06483="runs-empty" style={{ color: 'var(--text-muted)', fontSize: 13 }}>暂无运行记录：Agent 认领测试任务并上报后出现。</div>
        )) : (
          <div data-t06483="list-scroll" style={{ overflowX: 'auto', display: view === 'list' ? 'block' : 'none' }}>
            <table style={{ width: '100%', minWidth: 900, borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
                <th style={{ padding: 6 }}>任务</th><th>状态</th><th>阶段/进度</th><th>通过率</th><th>耗时</th><th>平台</th><th>时间</th><th>操作</th>
              </tr></thead>
              <tbody>{pageRows.map((r) => (
                <tr key={r.id} data-run-id={r.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={{ padding: 6 }}>
                    {r.task_no ? <button onClick={() => openTestDeepLink({ tab: 'test-task-monitor', taskNo: r.task_no!, testType: r.test_type === 'performance' ? 'performance' : 'ui' })} style={{ border: 0, background: 'none', color: '#2f6fed', cursor: 'pointer', padding: 0 }}>{r.task_no}</button> : '—'}
                    <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{r.task_title || r.node_title || ''}</div>
                  </td>
                  <td><StatusChip status={r.status} errorCode={r.error_code} /></td>
                  <td>{r.phase || '—'} {r.progress != null ? `${r.progress}%` : ''}</td>
                  <td>{r.pass_rate == null ? '—' : `${r.pass_rate}%`}</td>
                  <td>{fmtDur(r.duration_ms)}</td>
                  <td>{r.platform || '—'}</td>
                  <td>{r.created_at ? new Date(r.created_at).toLocaleString() : '—'}</td>
                  <td style={{ padding: '6px 0', whiteSpace: 'nowrap' }}>
                    <TestIconButton icon={Eye} label="运行详情" hint="查看步骤、证据与报告" data-t06483="run-open" data-run-id={r.id} onClick={() => openTestDeepLink({ tab: 'test-run-detail', runId: r.id, testType: r.test_type === 'performance' ? 'performance' : 'ui' })} variant="ghost" />
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <div data-t06483="run-board" style={{ display: view === 'board' ? 'grid' : 'none', gridTemplateColumns: 'repeat(7,minmax(170px,1fr))', gap: 8, overflowX: 'auto', minWidth: 1220, paddingBottom: 4 }} data-board-columns="7">
          {boardColumns.map(([status, label]) => {
            const colRows = pageRows.filter((r) => (r.status || 'running') === status);
            return (
              <div key={status} data-run-column={status} style={{ border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface-2)', minHeight: 120, padding: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <strong style={{ fontSize: 12 }}>{label}</strong>
                  <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)' }}>{colRows.length}</span>
                </div>
                <div style={{ display: 'grid', gap: 6 }}>
                  {colRows.map((r) => (
                    <button key={r.id} type="button" data-run-id={r.id} onClick={() => openTestDeepLink({ tab: 'test-run-detail', runId: r.id, testType: r.test_type === 'performance' ? 'performance' : 'ui' })} style={{ textAlign: 'left', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--card-bg)', color: 'inherit', padding: '6px 8px', cursor: 'pointer', fontSize: 11 }}>
                      <div style={{ fontWeight: 600 }}>{r.task_no || r.id.slice(0, 8)}</div>
                      <div style={{ color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.task_title || r.node_title || '—'}</div>
                      <div style={{ color: 'var(--text-muted)', marginTop: 2 }}>{`${r.platform || '—'} · ${fmtDur(r.duration_ms)}`}</div>
                    </button>
                  ))}
                  {colRows.length === 0 ? <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>暂无</span> : null}
                </div>
              </div>
            );
          })}
        </div>
        <div data-t06483="run-pagination" style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end', marginTop: 10, fontSize: 12 }}>
          <span style={{ color: 'var(--text-secondary)' }}>{`共 ${rows.length} 条 · 每页 ${pageSize}`}</span>
          <TestIconButton icon={ChevronLeft} label="上一页" hint="查看上一页运行记录" type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} />
          {Array.from({ length: totalPages }, (_, i) => i + 1).slice(0, 8).map((n) => (
            <button key={n} type="button" aria-current={page === n ? 'page' : undefined} onClick={() => setPage(n)} style={{ ...issueBtn, fontWeight: page === n ? 700 : 400, color: page === n ? '#2f6fed' : 'inherit' }}>{n}</button>
          ))}
          <TestIconButton icon={ChevronRight} label="下一页" hint="查看下一页运行记录" type="button" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} />
        </div>
      </div>
    </PageShell>
  );
}

interface RunEvidence {
  id: string;
  step_id?: string | null;
  kind: string;
  path?: string;
  url?: string;
  fileUrl?: string;
  mime?: string;
  caption?: string;
}

interface RunIssueRow {
  id: string;
  run_id: string;
  step_id?: string | null;
  severity: string;
  title: string;
  detail?: string;
  status: string;
  regression_run_id?: string | null;
  defect_task_id?: string | null;
  task_no?: string | null;
  created_at: string;
  closed_at?: string | null;
}

interface RunStep {
  id: string;
  seq: number;
  kind: 'action' | 'assertion' | 'observation' | 'repair' | 'artifact';
  status: string;
  title: string;
  expected?: string;
  actual?: string;
  duration_ms?: number;
  screenshot_path?: string;
  evidence: RunEvidence[];
}

interface RunReportRow {
  id: string; format: string; status: string; retry_count: number; error_message?: string;
  created_at: string; ready_at?: string | null; url?: string;
}

interface RunDetailView {
  run: {
    id: string; status: string; phase?: string; progress?: number; test_type?: string;
    heartbeat_at?: string | null; lease_expire_at?: string | null; started_at?: string | null; ended_at?: string | null;
    duration_ms?: number; total_cases?: number; passed?: number; failed?: number; blocked?: number; skipped?: number;
    assertions_total?: number; assertions_passed?: number; assertions_failed?: number; summary?: string;
    platform?: string; taskNo?: string; taskTitle?: string; projectName?: string; task_id?: string;
    error_code?: string | null;
    p50_ms?: number | null; p95_ms?: number | null; p99_ms?: number | null; throughput_rps?: number | null;
    error_rate?: number | null; requests?: number; failed_requests?: number; resource_json?: string;
    metrics_at?: string | null; metrics_incomplete?: number; baseline_run_id?: string | null;
    regression_status?: string; health?: string | null; quality_gate_passed?: boolean;
  };
  steps: RunStep[];
}

const RUN_LIVE = new Set(['queued', 'running', 'optimizing']);
const RUN_TERMINAL = new Set(['passed', 'failed', 'blocked', 'aborted']);
const STEP_KIND_LABEL: Record<string, string> = { action: '动作', assertion: '断言', observation: '观察', repair: '修复', artifact: '产物' };
const STEP_STATUS_LABEL: Record<string, string> = { pending: '待执行', running: '运行中', passed: '通过', failed: '失败', blocked: '阻塞', skipped: '跳过', aborted: '已终止' };
const REPORT_STATUS_LABEL: Record<string, string> = { pending: '待生成', ready: '就绪', failed: '失败' };
const REGRESSION_LABEL: Record<string, string> = { none: '未评估', no_baseline: '无基线', within_threshold: '阈值内', regressed: '回归' };
const HEALTH_LABEL: Record<string, string> = { green: '健康', red: '异常', flaky: '不稳定', stale: '陈旧', untested: '未测' };

function runStatusTone(status: string, errorCode?: string | null): { color: string; bg: string; label: string } {
  if (status === 'passed') return { color: 'var(--success)', bg: 'var(--success-soft, rgba(22,163,74,.12))', label: '通过' };
  if (status === 'failed') return { color: 'var(--danger)', bg: 'var(--danger-soft, rgba(220,38,38,.12))', label: '失败' };
  if (status === 'blocked' && errorCode === 'TEST_TIMEOUT_LEASE') return { color: 'var(--danger)', bg: 'var(--danger-soft, rgba(220,38,38,.12))', label: '租约超时' };
  if (status === 'blocked') return { color: 'var(--warning)', bg: 'var(--warning-soft, rgba(245,158,11,.12))', label: '阻塞' };
  if (status === 'aborted') return { color: 'var(--text-muted)', bg: 'var(--surface-2)', label: '已终止' };
  if (status === 'optimizing') return { color: 'var(--accent)', bg: 'var(--accent-soft, rgba(37,99,235,.12))', label: '优化中' };
  if (status === 'queued') return { color: 'var(--text-muted)', bg: 'var(--surface-2)', label: '排队' };
  return { color: 'var(--accent)', bg: 'var(--accent-soft, rgba(37,99,235,.12))', label: '运行中' };
}

function fmtDuration(ms?: number | null): string {
  const n = Number(ms ?? 0);
  if (!n) return '-';
  if (n < 1000) return `${n}ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
  return `${Math.floor(n / 60000)}m ${Math.round((n % 60000) / 1000)}s`;
}

function timeAgo(iso?: string | null): string {
  if (!iso) return '无';
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff)) return '无';
  if (diff < 0) return '刚刚';
  if (diff < 60000) return `${Math.max(0, Math.round(diff / 1000))}s 前`;
  return `${Math.round(diff / 60000)}m 前`;
}

export function TestRunDetailPage({ runId }: { runId?: string }) {
  const id = runId || readTestRunId();
  const testType = new URLSearchParams(globalThis.location.search).get('testType') === 'performance' || readTestRunType() === 'performance' ? 'performance' : 'ui';
  const [scope] = useActiveScope();
  const canWrite = scope.dimension === 'project' && Boolean(scope.lastProjectId);
  const [view, setView] = useState<RunDetailView | null>(null);
  const [error, setError] = useState('');
  const [issueMsg, setIssueMsg] = useState('');
  const [busyStep, setBusyStep] = useState('');
  const [tick, setTick] = useState(0);
  const [reports, setReports] = useState<RunReportRow[]>([]);
  const [reportsError, setReportsError] = useState('');
  const [reportMsg, setReportMsg] = useState('');
  const [busyReport, setBusyReport] = useState('');
  const [runMsg, setRunMsg] = useState('');
  const [busyRun, setBusyRun] = useState('');
  const [activeTab, setActiveTab] = useState('overview');
  const [issues, setIssues] = useState<RunIssueRow[]>([]);
  const [history, setHistory] = useState<RunRow[]>([]);
  const [lightbox, setLightbox] = useState('');
  const [evidenceCollapsed, setEvidenceCollapsed] = useState(false);
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:runs', 'test:reports'] });
  useEffect(() => {
    if (!id) return;
    let alive = true;
    setReportsError('');
    void api.get<{ data: RunReportRow[] }>(`/test/runs/${encodeURIComponent(id)}/reports?testType=${testType}`)
      .then((r) => { if (alive) setReports(Array.isArray(r?.data) ? r.data : []); })
      .catch((e) => { if (alive) { setReports([]); setReportsError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, [id, testType, tick]);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const r = await api.get<{ data: RunDetailView }>(`/test/runs/${encodeURIComponent(id)}/timeline?testType=${testType}`);
        if (!alive) return;
        setView(r.data); setError('');
        if (RUN_LIVE.has(r.data.run.status)) timer = setTimeout(load, 2000);
      } catch (e) {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [id, testType, tick]);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    void api.get<{ data: RunIssueRow[] }>(`/test/issues?runId=${encodeURIComponent(id)}&testType=${testType}&limit=100`)
      .then((r) => { if (alive) setIssues(Array.isArray(r?.data) ? r.data : []); })
      .catch(() => { if (alive) setIssues([]); });
    return () => { alive = false; };
  }, [id, testType, tick]);
  useEffect(() => {
    const taskNo = view?.run.taskNo;
    if (!taskNo) return;
    let alive = true;
    void api.get<{ data: RunRow[] }>(`/test/runs?testType=${testType}&taskNo=${encodeURIComponent(taskNo)}&limit=100`)
      .then((r) => { if (alive) setHistory(Array.isArray(r?.data) ? r.data : []); })
      .catch(() => { if (alive) setHistory([]); });
    return () => { alive = false; };
  }, [testType, tick, view?.run.taskNo]);

  const backToRuns = () => globalThis.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'test-runs' } }));
  const backBtn = <button data-t06491="run-back" onClick={backToRuns} style={{ ...issueBtn, padding: '5px 12px', fontSize: 'var(--fs-s)' }}>返回运行列表</button>;
  if (!id) return <PageShell title="测试运行详情" subtitle="运行步骤 / 断言 / 证据 / 缺陷" icon={<FlaskConical size={18} />}><div data-t06491="run-error" role="alert" style={card}>缺少 runId：请从运行列表或任务详情进入。</div><div style={{ marginTop: 10 }}>{backBtn}</div></PageShell>;
  if (error) return (
    <PageShell title="测试运行详情" subtitle={id} icon={<FlaskConical size={18} />}>
      <div data-t06491="run-error" role="alert" style={{ ...card, borderColor: 'var(--danger)', color: 'var(--danger)' }}>
        <div>{`加载失败：${error}`}</div>
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button onClick={() => setTick((n) => n + 1)} style={issueBtn}>重试</button>
          {backBtn}
        </div>
      </div>
    </PageShell>
  );
  if (!view) return <PageShell title="测试运行详情" subtitle={id} icon={<FlaskConical size={18} />}><Empty text="加载中…" /></PageShell>;

  const run = view.run;
  const tone = runStatusTone(run.status, run.error_code);
  const live = RUN_LIVE.has(run.status);
  const current = view.steps.find((s) => s.status === 'running') ?? view.steps.filter((s) => s.status !== 'pending').slice(-1)[0];
  const hbAge = run.heartbeat_at ? Date.now() - Date.parse(run.heartbeat_at) : Infinity;
  const leaseLeft = run.lease_expire_at ? Date.parse(run.lease_expire_at) - Date.now() : Infinity;
  const terminal = !live;
  const hasHeartbeat = Boolean(run.heartbeat_at);
  const pulseTone = terminal ? 'var(--text-muted)' : !hasHeartbeat ? 'var(--warning)' : leaseLeft <= 0 || hbAge > 180000 ? 'var(--danger)' : (hbAge > 60000 || leaseLeft < 10 * 60000) ? 'var(--warning)' : 'var(--success)';
  const pulseLabel = terminal ? '已结束' : !hasHeartbeat ? '心跳未上报' : leaseLeft <= 0 ? '租约已过期' : hbAge > 180000 ? '心跳超时' : hbAge > 60000 ? '心跳偏慢' : leaseLeft < 10 * 60000 ? '租约将到期' : '心跳正常';
  const allEvidence = view.steps.flatMap((s) => s.evidence.map((e) => ({ ...e, seq: s.seq, stepTitle: s.title })));
  const passRate = Number(run.passed ?? 0) + Number(run.failed ?? 0) > 0
    ? Number(((Number(run.passed ?? 0) / (Number(run.passed ?? 0) + Number(run.failed ?? 0))) * 100).toFixed(1)) : null;
  const createIssue = async (step: RunStep) => {
    setBusyStep(step.id); setIssueMsg('');
    try {
      const r = await api.post<{ data: { issue: { id: string }; defectTaskNo?: string | null; created: boolean } }>(
        `/test/runs/${encodeURIComponent(run.id)}/issues?testType=${testType}`,
        {
          stepSeq: step.seq, severity: 'P1', title: `${step.title} 失败`,
          detail: `预期：${step.expected || '-'}\n实际：${step.actual || '-'}\n步骤：#${step.seq} ${STEP_KIND_LABEL[step.kind] ?? step.kind}`,
          createTask: true,
        },
      );
      setIssueMsg(r.data.created ? `已生成缺陷任务 ${r.data.defectTaskNo ?? r.data.issue.id}` : `该步骤已有缺陷 ${r.data.defectTaskNo ?? r.data.issue.id}`);
      setTick((n) => n + 1);
    } catch (e) {
      setIssueMsg(`生成缺陷失败：${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusyStep(''); }
  };

  const openRunAction = async (action: 'abort' | 'redispatch' | 'mark-passed') => {
    setRunMsg('');
    const reason = await askInput({
      title: action === 'mark-passed' ? '标记通过原因（必填）' : action === 'abort' ? '终止运行原因' : '重派原因',
      description: action === 'abort'
        ? '终止后运行收口为已终止，任务可重新领取或重派。'
        : action === 'redispatch' ? '重派会终止当前 run，并把任务放回 ready。' : '人工覆盖终态为通过，原因必填并写入审计。',
      defaultValue: action === 'abort' ? '人工中止' : action === 'redispatch' ? '人工重派' : '',
      placeholder: action === 'mark-passed' ? '如：人工复核关键断言通过' : '可选，留空表示未填原因',
      okText: action === 'abort' ? '终止' : action === 'redispatch' ? '重派' : '标记通过',
      allowEmpty: action !== 'mark-passed',
    });
    if (reason === null) return;
    if (action === 'mark-passed' && !reason) { setRunMsg('标记通过必须填写原因'); return; }
    setBusyRun(action);
    try {
      const r = await api.post<{ data: Record<string, unknown> }>(`/test/runs/${encodeURIComponent(run.id)}/${action}?testType=${testType}`, { reason });
      setRunMsg(action === 'mark-passed' ? `已标记通过（质量门 ${r.data.qualityGatePassed ? '通过' : '未通过'}）` : action === 'abort' ? '运行已终止' : '已重派，任务回到 ready');
      setTick((n) => n + 1);
    } catch (e) {
      setRunMsg(`操作失败：${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusyRun(''); }
  };

  const createReport = async (format: string) => {
    setBusyReport(format); setReportMsg('');
    try {
      const r = await api.post<{ data: { report: RunReportRow; alreadyExists: boolean } }>(`/test/runs/${encodeURIComponent(run.id)}/reports?testType=${testType}`, { format });
      const statusLabel = REPORT_STATUS_LABEL[r.data.report.status] ?? r.data.report.status;
      setReportMsg(r.data.alreadyExists ? `同格式报告已存在（${statusLabel}）` : `报告已创建（${statusLabel}），正在生成…`);
      setTick((n) => n + 1);
    } catch (e) { setReportMsg(`生成报告失败：${e instanceof Error ? e.message : String(e)}`); } finally { setBusyReport(''); }
  };
  const retryReport = async (reportId: string) => {
    setBusyReport(reportId); setReportMsg('');
    try {
      const r = await api.post<{ data: RunReportRow }>(`/test/reports/${encodeURIComponent(reportId)}/retry?testType=${testType}`, {});
      setReportMsg(`报告重试：${REPORT_STATUS_LABEL[r.data.status] ?? r.data.status}${r.data.error_message ? `（${r.data.error_message}）` : ''}`);
      setTick((n) => n + 1);
    } catch (e) { setReportMsg(`重试失败：${e instanceof Error ? e.message : String(e)}`); } finally { setBusyReport(''); }
  };
  const exportReport = async (format: 'html' | 'json' | 'csv') => {
    setBusyReport(format); setReportMsg('');
    try {
      const r = await api.getDownload(`/test/runs/${encodeURIComponent(run.id)}/reports/export?testType=${testType}&format=${format}`);
      saveBlob(r.blob, r.filename || `test-report.${format}`);
      setReportMsg(`已导出 ${format.toUpperCase()}：${r.filename || ''}`);
    } catch (e) { setReportMsg(`导出失败：${e instanceof Error ? e.message : String(e)}`); } finally { setBusyReport(''); }
  };
  const resourceRows = (() => {
    try {
      const obj = JSON.parse(String(run.resource_json ?? '{}')) as Record<string, { p95?: number; peak?: number; unit?: string }>;
      return Object.entries(obj);
    } catch { return [] as Array<[string, { p95?: number; peak?: number; unit?: string }]>; }
  })();
  const isPerf = String(run.test_type ?? testType) === 'performance';
  const detailTabs: Array<[string, string]> = isPerf
    ? [['overview', '概览'], ['metrics', '性能指标'], ['timeline', '时间线'], ['evidence', '证据'], ['reports', '报告'], ['history', '历史']]
    : [['overview', '概览'], ['timeline', '时间线'], ['assertions', '断言'], ['evidence', '证据'], ['issues', '缺陷'], ['history', '历史']];
  const assertionRows = view.steps.filter((s) => s.kind === 'assertion');
  const issueMttrMs = (() => {
    const closed = issues.filter((i) => i.closed_at);
    if (closed.length === 0) return null;
    return Math.round(closed.reduce((sum, i) => sum + Math.max(0, Date.parse(i.closed_at!) - Date.parse(i.created_at)), 0) / closed.length);
  })();
  const regressionTone = run.regression_status === 'regressed' ? 'var(--danger)' : run.regression_status === 'within_threshold' ? 'var(--success)' : 'var(--text-muted)';
  return (
    <PageShell title="测试运行详情" subtitle={`${run.taskNo ?? ''} ${run.taskTitle ?? ''} · ${run.projectName ?? ''}`} icon={<FlaskConical size={18} />}>
      <section data-t06491="run-detail" style={card}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span data-t06491="run-status" style={{ color: tone.color, background: tone.bg, borderRadius: 999, padding: '3px 10px', fontSize: 'var(--fs-s)', fontWeight: 600 }}>{tone.label}</span>
          <strong style={{ fontSize: 'var(--fs-l)' }}>{run.taskNo} {run.taskTitle}</strong>
          <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-xs)' }}>{`run ${run.id.slice(0, 8)} · ${run.platform ?? ''} · ${run.test_type ?? testType}`}</span>
          {live && (
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }} data-t06498="run-ops">
              <button disabled={!canWrite || busyRun !== ''} onClick={() => void openRunAction('abort')} style={issueBtn}>终止</button>
              <button disabled={!canWrite || busyRun !== ''} onClick={() => void openRunAction('redispatch')} style={issueBtn}>重派</button>
            </span>
          )}
          {!live && run.status !== 'passed' && (
            <button disabled={!canWrite || busyRun !== ''} onClick={() => void openRunAction('mark-passed')} style={{ ...issueBtn, marginLeft: 'auto' }} data-t06498="run-mark-passed">标记通过</button>
          )}
        </div>
        {!canWrite && <div data-t06491="run-readonly" style={{ marginTop: 8, fontSize: 'var(--fs-s)', color: 'var(--warning)' }}>只读聚合：请在顶栏选择具体项目后执行写操作</div>}
        {runMsg && <div role={runMsg.includes('失败') || runMsg.includes('必须') ? 'alert' : 'status'} aria-live={runMsg.includes('失败') || runMsg.includes('必须') ? 'assertive' : 'polite'} data-t06498="run-msg" style={{ marginTop: 8, fontSize: 'var(--fs-s)', color: runMsg.includes('失败') || runMsg.includes('必须') ? 'var(--danger)' : 'var(--success)' }}>{runMsg}</div>}
        <div style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-s)', marginBottom: 4 }}>
            <span>{`阶段：${run.phase || (live ? '等待上报' : '已收口')}`}</span>
            <strong>{`${Number(run.progress ?? 0).toFixed(0)}%`}</strong>
          </div>
          <div role="progressbar" aria-label="运行进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Number(run.progress ?? 0))} style={{ height: 8, borderRadius: 4, background: 'var(--surface-2)', overflow: 'hidden' }}>
            <div style={{ width: `${Math.max(0, Math.min(100, Number(run.progress ?? 0)))}%`, height: '100%', background: tone.color, transition: 'width .3s' }} />
          </div>
          <div style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
            {`当前步骤：${current ? `#${current.seq} ${current.title}` : '尚未回写步骤'}`}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 10, fontSize: 'var(--fs-s)' }}>
          <span style={{ color: pulseTone }} data-t06491="heartbeat">{`● ${pulseLabel} · 心跳 ${timeAgo(run.heartbeat_at)}`}</span>
          <span style={{ color: 'var(--text-secondary)' }}>{`租约：${run.lease_expire_at ? new Date(run.lease_expire_at).toLocaleString() : '无'}`}</span>
          <span style={{ color: 'var(--text-secondary)' }}>{`耗时：${fmtDuration(run.duration_ms)}`}</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(110px,1fr))', gap: 8, marginTop: 12 }}>
          {[
            ['用例', `${Number(run.passed ?? 0)}/${Number(run.total_cases ?? 0)}`],
            ['失败', String(Number(run.failed ?? 0))],
            ['阻塞/跳过', `${Number(run.blocked ?? 0)}/${Number(run.skipped ?? 0)}`],
            ['断言', `${Number(run.assertions_passed ?? 0)}/${Number(run.assertions_total ?? 0)}`],
            ['通过率', passRate === null ? '-' : `${passRate}%`],
          ].map(([k, v]) => (
            <div key={k} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', background: 'var(--surface-2)' }}>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{k}</div>
              <div style={{ fontWeight: 600 }}>{v}</div>
            </div>
          ))}
        </div>
        {run.summary && <div style={{ marginTop: 10, fontSize: 'var(--fs-s)', color: 'var(--text-secondary)' }}>{`收口摘要：${run.summary}`}</div>}
        {issueMsg && <div role={issueMsg.startsWith('生成缺陷失败') ? 'alert' : 'status'} aria-live={issueMsg.startsWith('生成缺陷失败') ? 'assertive' : 'polite'} data-t06492="issue-msg" style={{ marginTop: 10, fontSize: 'var(--fs-s)', color: issueMsg.startsWith('生成缺陷失败') ? 'var(--danger)' : 'var(--success)' }}>{issueMsg}</div>}
      </section>

      <div role="tablist" aria-label="运行详情分区" data-t06508="detail-tabs" style={{ ...card, marginTop: 14, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
        {detailTabs.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            data-detail-tab={key}
            aria-selected={activeTab === key}
            onClick={() => setActiveTab(key)}
            style={{
              padding: '6px 14px', borderRadius: 8, border: '1px solid var(--border)',
              background: activeTab === key ? '#eef4ff' : 'transparent',
              color: activeTab === key ? '#2f6fed' : 'inherit', cursor: 'pointer', fontWeight: activeTab === key ? 600 : 400,
            }}
          >{label}</button>
        ))}
      </div>

      <section data-t06508="overview" style={{ ...card, marginTop: 14, display: activeTab === 'overview' ? 'block' : 'none' }}>
        <strong>运行概览</strong>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 8, marginTop: 10, fontSize: 'var(--fs-s)' }}>
          <div>任务：<strong>{run.taskNo ?? '—'}</strong></div>
          <div>平台：<strong>{run.platform ?? '—'}</strong></div>
          <div>状态：<strong style={{ color: tone.color }}>{tone.label}</strong></div>
          <div>当前阶段：<strong>{run.phase || (live ? '等待上报' : '已收口')}</strong></div>
          <div>步骤：<strong>{view.steps.length}</strong></div>
          <div>证据：<strong>{allEvidence.length}</strong></div>
          <div>缺陷：<strong>{issues.length}</strong></div>
          <div>历史运行：<strong>{history.length}</strong></div>
        </div>
        {run.summary ? <div style={{ marginTop: 10, fontSize: 'var(--fs-s)', color: 'var(--text-secondary)' }}>{`收口摘要：${run.summary}`}</div> : <div style={{ marginTop: 10, fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>暂无收口摘要；按 Tab 查看时间线、断言、证据与缺陷。</div>}
      </section>

      {isPerf ? (
        <section data-t06494="perf-metrics" style={{ ...card, marginTop: 14, display: activeTab === 'metrics' ? 'block' : 'none' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <strong>性能指标</strong>
            {Number(run.metrics_incomplete) === 1 && <span style={{ color: 'var(--warning)', fontSize: 'var(--fs-xs)' }}>指标不完整 · 不得建基线/通过质量门</span>}
            <span style={{ marginLeft: 'auto', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{`最后采样：${run.metrics_at ? new Date(run.metrics_at).toLocaleTimeString() : '暂无采样'}`}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(110px,1fr))', gap: 8, marginTop: 10 }}>
            {[
              ['P50', `${Number(run.p50_ms ?? 0)} ms`], ['P95', `${Number(run.p95_ms ?? 0)} ms`], ['P99', `${Number(run.p99_ms ?? 0)} ms`],
              ['吞吐', `${Number(run.throughput_rps ?? 0)} req/s`], ['错误率', `${(Number(run.error_rate ?? 0) * 100).toFixed(2)}%`],
              ['请求', `${Number(run.failed_requests ?? 0)}/${Number(run.requests ?? 0)}`],
            ].map(([k, v]) => (
              <div key={k} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', background: 'var(--surface-2)' }}>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{k}</div><div style={{ fontWeight: 600 }}>{v}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 10, fontSize: 'var(--fs-s)' }}>
            <span>运行状态：<strong>{tone.label}</strong></span>
            <span style={{ color: regressionTone }}>回归：<strong>{REGRESSION_LABEL[run.regression_status ?? 'none'] ?? run.regression_status}</strong></span>
            <span>健康：<strong>{HEALTH_LABEL[run.health ?? 'untested'] ?? run.health ?? '未测'}</strong></span>
            <span>质量门：<strong>{run.quality_gate_passed ? '通过' : '未通过'}</strong></span>
            <span style={{ color: 'var(--text-muted)' }}>{`基线：${run.baseline_run_id ? run.baseline_run_id.slice(0, 8) : '尚未建立'}`}</span>
          </div>
          {resourceRows.length > 0 && (
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 10, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
              {resourceRows.map(([name, v]) => <span key={name}>{`${name}: p95 ${v?.p95 ?? 'N/A'} / peak ${v?.peak ?? 'N/A'} ${v?.unit ?? ''}`}</span>)}
            </div>
          )}
        </section>
      ) : null}

      {isPerf ? (
      <section data-t06494="reports" style={{ ...card, marginTop: 14, display: activeTab === 'reports' ? 'block' : 'none' }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <strong>性能报告</strong>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>待生成 → 就绪 / 失败；失败不动运行终态与指标</span>
          {['html', 'json', 'csv'].map((f) => (
            <button key={f} disabled={!canWrite || !RUN_TERMINAL.has(run.status) || Boolean(busyReport)} onClick={() => void createReport(f)} style={{ border: '1px solid var(--border)', background: 'var(--surface)', color: 'inherit', borderRadius: 6, padding: '3px 9px', cursor: 'pointer', fontSize: 'var(--fs-xs)' }}>{`生成 ${f.toUpperCase()}`}</button>
          ))}
          {(['html', 'json', 'csv'] as const).map((f) => (
            <button key={`export-${f}`} disabled={!canWrite || !RUN_TERMINAL.has(run.status) || Boolean(busyReport)} onClick={() => void exportReport(f)} style={{ border: '1px solid var(--accent)', background: 'transparent', color: 'var(--accent)', borderRadius: 6, padding: '3px 9px', cursor: 'pointer', fontSize: 'var(--fs-xs)' }} data-t06505="report-export">{`导出 ${f.toUpperCase()}`}</button>
          ))}
        </div>
        {reportMsg && <div role={reportMsg.includes('失败') ? 'alert' : 'status'} aria-live={reportMsg.includes('失败') ? 'assertive' : 'polite'} data-t06494="report-msg" style={{ marginTop: 8, fontSize: 'var(--fs-s)', color: reportMsg.includes('失败') ? 'var(--danger)' : 'var(--success)' }}>{reportMsg}</div>}
        {reportsError ? (
          <div role="alert" aria-live="assertive" data-t06494="reports-error" style={{ marginTop: 8, fontSize: 'var(--fs-s)', color: 'var(--danger)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>{`报告列表加载失败：${reportsError}`}</span>
            <button onClick={() => setTick((n) => n + 1)} style={issueBtn}>重试</button>
          </div>
        ) : reports.length === 0 ? <div style={{ marginTop: 8 }}><Empty text="暂无报告：运行终态后可生成 HTML/JSON/CSV。" /></div> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: 720, borderCollapse: 'collapse', fontSize: 'var(--fs-s)', marginTop: 8 }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>格式</th><th>状态</th><th>重试次数</th><th>创建时间</th><th>操作</th></tr></thead>
              <tbody>{reports.map((rep) => (
                <tr key={rep.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td>{rep.format.toUpperCase()}</td>
                  <td style={{ color: rep.status === 'failed' ? 'var(--danger)' : rep.status === 'ready' ? 'var(--success)' : 'var(--warning)' }}>{REPORT_STATUS_LABEL[rep.status] ?? rep.status}{rep.status === 'failed' && rep.error_message ? ` · ${rep.error_message}` : ''}</td>
                  <td>{rep.retry_count}</td><td>{new Date(rep.created_at).toLocaleString()}</td>
                  <td style={{ display: 'flex', gap: 8 }}>
                    {rep.status === 'ready' && <a href={`/api/test/reports/${encodeURIComponent(rep.id)}/content?testType=${testType}`} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>查看</a>}
                    {rep.status === 'ready' && <a href={`/api/test/reports/${encodeURIComponent(rep.id)}/download?testType=${testType}`} style={{ color: 'var(--accent)' }}>导出</a>}
                    {rep.status === 'failed' && <button disabled={!canWrite || busyReport === rep.id} onClick={() => void retryReport(rep.id)} style={{ border: '1px solid var(--warning)', color: 'var(--warning)', background: 'transparent', borderRadius: 6, padding: '2px 8px', cursor: 'pointer', fontSize: 'var(--fs-xs)' }}>{busyReport === rep.id ? '重试中…' : '重试'}</button>}
                    {rep.status === 'pending' && <span style={{ color: 'var(--text-muted)' }}>生成中…</span>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>
      ) : null}

      <section data-t06508="timeline-pane" style={{ display: activeTab === 'timeline' ? 'block' : 'none' }}>
      <h2 style={{ fontSize: 'var(--fs-l)', margin: '18px 0 8px' }}>{`步骤时间线（${view.steps.length}）`}</h2>
      {view.steps.length === 0 ? <Empty text="暂无步骤。Agent 可通过 mtask_test_append_step 回写动作/断言。" /> : (
        <ol data-t06491="timeline" style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {view.steps.map((s) => {
            const st = runStatusTone(s.status);
            const Icon = s.kind === 'assertion' ? CheckCircle2 : s.kind === 'repair' ? AlertTriangle : s.kind === 'artifact' ? FileText : Clock;
            return (
              <li key={s.id} style={{ ...card, borderLeft: `4px solid ${st.color}` }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-xs)', fontVariantNumeric: 'tabular-nums' }}>{`#${s.seq}`}</span>
                  <Icon size={15} color={st.color} />
                  <strong>{s.title}</strong>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{STEP_KIND_LABEL[s.kind] ?? s.kind}</span>
                  <span data-step-status={s.status} style={{ color: st.color, fontSize: 'var(--fs-xs)' }}>{STEP_STATUS_LABEL[s.status] ?? s.status}</span>
                  {Number(s.duration_ms) > 0 && <span style={{ marginLeft: 'auto', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{fmtDuration(s.duration_ms)}</span>}
                  {['failed', 'blocked'].includes(s.status) && (
                    <button
                      data-t06492="create-issue"
                      disabled={!canWrite || busyStep === s.id}
                      onClick={() => void createIssue(s)}
                      style={{ border: '1px solid var(--warning)', color: 'var(--warning)', background: 'transparent', borderRadius: 6, padding: '2px 8px', cursor: 'pointer', fontSize: 'var(--fs-xs)' }}
                    >{busyStep === s.id ? '生成中…' : '生成缺陷'}</button>
                  )}
                </div>
                {(s.expected || s.actual) && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8, fontSize: 'var(--fs-s)' }}>
                    <div><span style={{ color: 'var(--text-muted)' }}>预期：</span>{s.expected || '-'}</div>
                    <div><span style={{ color: 'var(--text-muted)' }}>实际：</span>{s.actual || '-'}</div>
                  </div>
                )}
                {s.evidence.length > 0 && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                    {s.evidence.map((e) => {
                      const href = e.fileUrl || e.url || '';
                      return href ? (
                        <a key={e.id} href={href} target="_blank" rel="noreferrer" style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <ImageIcon size={12} />{e.caption || `${e.kind} 证据`}
                        </a>
                      ) : <span key={e.id} style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{e.caption || e.kind}</span>;
                    })}
                  </div>
                )}
                {s.screenshot_path && !s.evidence.some((e) => e.path === s.screenshot_path) && (
                  <div style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{`截图：${s.screenshot_path}`}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      </section>

      <section data-t06491="assertions" data-t06508="assertions-pane" style={{ ...card, marginTop: 14, display: activeTab === 'assertions' ? 'block' : 'none' }}>
        <strong>断言明细</strong>
        {assertionRows.length === 0 ? <div style={{ marginTop: 8 }}><Empty text="本运行没有断言步骤。" /></div> : (
          <div style={{ overflowX: 'auto', marginTop: 8 }}>
            <table style={{ width: '100%', minWidth: 820, borderCollapse: 'collapse', fontSize: 'var(--fs-s)' }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>步骤</th><th>断言</th><th>结果</th><th>严重级别</th><th>置信度</th><th>失败分类</th><th>预期 / 实际</th></tr></thead>
              <tbody>{assertionRows.map((s) => {
                const failed = s.status === 'failed' || s.status === 'blocked';
                const confidence = s.evidence.length > 0 ? '高' : (s.expected && s.actual) ? '中' : '低';
                const failureClass = s.status === 'failed' ? (s.expected && s.actual && s.expected !== s.actual ? '断言不符' : '执行异常') : s.status === 'blocked' ? '环境阻塞' : '—';
                return (
                  <tr key={s.id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td>{`#${s.seq}`}</td>
                    <td>{s.title}</td>
                    <td style={{ color: failed ? 'var(--danger)' : 'var(--success)' }}>{STEP_STATUS_LABEL[s.status] ?? s.status}</td>
                    <td>{failed ? 'P1' : 'P3'}</td>
                    <td>{confidence}</td>
                    <td>{failureClass}</td>
                    <td style={{ color: 'var(--text-secondary)' }}>{`${s.expected || '—'} / ${s.actual || '—'}`}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </section>

      <section data-t06508="evidence-pane" style={{ display: activeTab === 'evidence' ? 'grid' : 'none', gridTemplateColumns: evidenceCollapsed ? 'minmax(0,1fr) 52px' : 'minmax(0,1fr) 300px', gap: 12, marginTop: 14, alignItems: 'start' }}>
        <div style={card}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2 style={{ fontSize: 'var(--fs-l)', margin: 0 }}>{`证据画廊（${allEvidence.length}）`}</h2>
            <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-xs)' }}>点击卡片打开灯箱</span>
          </div>
          {allEvidence.length === 0 ? <div style={{ marginTop: 8 }}><Empty text="暂无证据。Agent 可通过 mtask_test_attach_evidence 挂截图/录屏/日志/trace。" /></div> : (
            <div data-t06491="evidence" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(180px,1fr))', gap: 10, marginTop: 10 }}>
              {allEvidence.map((e) => {
                const href = e.fileUrl || e.url || '';
                const isImage = e.kind === 'image' && href;
                const body = (
                  <>
                    {isImage ? <img src={href} alt={e.caption || '证据'} style={{ width: '100%', height: 110, objectFit: 'cover', borderRadius: 6, background: 'var(--surface-2)' }} /> : (
                      <div style={{ height: 110, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--surface-2)', borderRadius: 6, color: 'var(--text-muted)' }}><FileText size={24} /></div>
                    )}
                    <div style={{ marginTop: 6, fontSize: 'var(--fs-s)', fontWeight: 600 }}>{e.caption || `${e.kind} 证据`}</div>
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{`步骤 #${e.seq} · ${e.kind}`}</div>
                  </>
                );
                return href ? (
                  <button key={e.id} type="button" data-lightbox={href} onClick={() => setLightbox(href)} style={{ ...card, textAlign: 'left', color: 'inherit', display: 'block', cursor: 'zoom-in', padding: 8 }}>{body}</button>
                ) : (
                  <div key={e.id} style={card}>{body}</div>
                );
              })}
            </div>
          )}
        </div>
        <aside data-t06508="evidence-rail" style={{ ...card, display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {!evidenceCollapsed ? <strong style={{ fontSize: 'var(--fs-s)' }}>证据栏</strong> : null}
            <button type="button" data-t06508="evidence-rail-toggle" aria-label={evidenceCollapsed ? '展开证据栏' : '折叠证据栏'} onClick={() => setEvidenceCollapsed((v) => !v)} style={{ ...issueBtn, marginLeft: 'auto', padding: '2px 8px' }}>{evidenceCollapsed ? '展开' : '折叠'}</button>
          </div>
          {!evidenceCollapsed ? (
            <div style={{ display: 'grid', gap: 6 }}>
              {allEvidence.length === 0 ? <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无证据</span> : allEvidence.map((e) => (
                <button key={`rail-${e.id}`} type="button" onClick={() => { const href = e.fileUrl || e.url || ''; if (href) setLightbox(href); }} style={{ textAlign: 'left', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', color: 'inherit', padding: '5px 8px', cursor: 'pointer', fontSize: 'var(--fs-xs)' }}>
                  <div style={{ fontWeight: 600 }}>{e.caption || `${e.kind} 证据`}</div>
                  <div style={{ color: 'var(--text-muted)' }}>{`步骤 #${e.seq} · ${e.kind}`}</div>
                </button>
              ))}
            </div>
          ) : null}
        </aside>
      </section>

      <section data-t06491="issues" data-t06508="issues-pane" style={{ ...card, marginTop: 14, display: activeTab === 'issues' ? 'block' : 'none' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong>缺陷</strong>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{`共 ${issues.length} 条 · MTTR ${issueMttrMs === null ? '暂无' : fmtDuration(issueMttrMs)}`}</span>
        </div>
        {issues.length === 0 ? <div style={{ marginTop: 8 }}><Empty text="本运行暂无缺陷；失败/阻塞步骤可在时间线行内生成缺陷。" /></div> : (
          <div style={{ overflowX: 'auto', marginTop: 8 }}>
            <table style={{ width: '100%', minWidth: 760, borderCollapse: 'collapse', fontSize: 'var(--fs-s)' }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>严重级别</th><th>缺陷</th><th>状态</th><th>回归 run</th><th>创建时间</th></tr></thead>
              <tbody>{issues.map((i) => (
                <tr key={i.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td>{i.severity}</td>
                  <td>{i.title}<div style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-xs)' }}>{i.detail || ''}</div></td>
                  <td>{i.status}</td>
                  <td>{i.regression_run_id ? <button type="button" onClick={() => openTestDeepLink({ tab: 'test-run-detail', runId: i.regression_run_id!, testType })} style={{ border: 0, background: 'none', color: '#2f6fed', cursor: 'pointer', padding: 0 }}>{i.regression_run_id.slice(0, 8)}</button> : '—'}</td>
                  <td>{new Date(i.created_at).toLocaleString()}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>

      <section data-t06491="history" data-t06508="history-pane" style={{ ...card, marginTop: 14, display: activeTab === 'history' ? 'block' : 'none' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong>回归历史</strong>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{`同任务最近 ${history.length} 次运行`}</span>
        </div>
        {history.length === 0 ? <div style={{ marginTop: 8 }}><Empty text="暂无历史运行。" /></div> : (
          <div style={{ overflowX: 'auto', marginTop: 8 }}>
            <table style={{ width: '100%', minWidth: 720, borderCollapse: 'collapse', fontSize: 'var(--fs-s)' }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>运行</th><th>状态</th><th>通过率</th><th>平台</th><th>耗时</th><th>时间</th></tr></thead>
              <tbody>{history.map((h) => (
                <tr key={h.id} style={{ borderTop: '1px solid var(--border)', fontWeight: h.id === run.id ? 600 : 400 }}>
                  <td><button type="button" onClick={() => openTestDeepLink({ tab: 'test-run-detail', runId: h.id, testType })} style={{ border: 0, background: 'none', color: '#2f6fed', cursor: 'pointer', padding: 0 }}>{h.id.slice(0, 8)}</button>{h.id === run.id ? ' · 当前' : ''}</td>
                  <td>{h.status}</td>
                  <td>{h.pass_rate == null ? '—' : `${h.pass_rate}%`}</td>
                  <td>{h.platform || '—'}</td>
                  <td>{fmtDuration(h.duration_ms)}</td>
                  <td>{h.created_at ? new Date(h.created_at).toLocaleString() : '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>

      {lightbox ? (
        <div role="dialog" aria-modal="true" aria-label="证据灯箱" data-t06508="lightbox" onMouseDown={(e) => { if (e.target === e.currentTarget) setLightbox(''); }} onKeyDown={(e) => { if (e.key === 'Escape') setLightbox(''); }} style={{ position: 'fixed', inset: 0, zIndex: 70, background: 'rgba(15,23,42,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div onMouseDown={(e) => e.stopPropagation()} style={{ maxWidth: '92vw', maxHeight: '90vh', display: 'grid', gap: 8, justifyItems: 'center' }}>
            <img src={lightbox} alt="证据灯箱" style={{ maxWidth: '92vw', maxHeight: '82vh', borderRadius: 8, background: '#000' }} />
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <a href={lightbox} target="_blank" rel="noreferrer" style={{ color: '#fff', fontSize: 12 }}>新窗口打开</a>
              <button type="button" onClick={() => setLightbox('')} style={{ ...issueBtn, padding: '3px 12px' }}>关闭</button>
            </div>
          </div>
        </div>
      ) : null}
      {run.taskNo && (
        <div style={{ marginTop: 14 }}>
          <button onClick={() => openTestDeepLink({ tab: 'test-task-monitor', taskNo: run.taskNo!, testType: run.test_type === 'performance' ? 'performance' : 'ui' })} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', background: 'var(--surface)', cursor: 'pointer' }}>返回任务监控</button>
        </div>
      )}
    </PageShell>
  );
}

interface MonitorView {
  deleted?: { batchId: string; purgedAt: string; testType: string | null } | null;
  task: { task_no: string; title: string; status: string; priority?: string; project_name: string; tags: string[] };
  meta: { test_type: string; granularity: string; health: string; quality_gate_passed: number };
  nodePath: string;
  map: { version: number; status: string } | null;
  runs: RunRow[];
  latestRun: RunRow | null;
  kpis: { passRate: number | null; assertionsTotal: number; assertionsFailed: number; optimizeRounds: number; avgDurationMs: number | null; tokens: number; cost: number; firstPass: boolean | null };
  issues: Array<{ id: string; title: string; severity: string; status: string; defect_task_id?: string | null; defect_task_no?: string | null }>;
  regressions: RunRow[];
  live: boolean;
}

export function TestTaskMonitorPage({ taskNo }: { taskNo?: string }) {
  const no = taskNo || readTestTaskNo();
  const deepType = readTestTaskType();
  const [view, setView] = useState<MonitorView | null>(null);
  const [error, setError] = useState('');
  const [issueBusy, setIssueBusy] = useState('');
  const [issueMsg, setIssueMsg] = useState('');
  const [tick, setTick] = useState(0);
  useTestRefresh(() => setTick((n) => n + 1), { kinds: ['test:runs', 'test:issues', 'test:archive'] });
  useEffect(() => {
    if (!no) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const r = await api.get<{ data: MonitorView }>(`/test/tasks/${encodeURIComponent(no)}/monitor?testType=${deepType}`);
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
  const updateIssue = async (issueId: string, status: string) => {
    setIssueBusy(issueId);
    setIssueMsg('');
    try {
      await api.patch(`/test/issues/${encodeURIComponent(issueId)}?testType=${encodeURIComponent(view.meta.test_type)}`, {
        status,
        regressionRunId: status === 'verified' ? view.latestRun?.status === 'passed' ? view.latestRun.id : undefined : undefined,
      });
      setTick((n) => n + 1);
      if (status === 'fixed') setIssueMsg('已标记修复；系统已自动生成回归草稿，可在「测试任务」页确认。');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setIssueBusy(''); }
  };

  const createRegressionDraft = async (issueId: string) => {
    setIssueBusy(issueId);
    setIssueMsg('');
    try {
      const r = await api.post<{ data: { draft: { id: string }; created: boolean } }>(`/test/issues/${encodeURIComponent(issueId)}/regression-draft?testType=${encodeURIComponent(view.meta.test_type)}`, {});
      setIssueMsg(`${r.data.created ? '已生成' : '已存在'}回归草稿 ${r.data.draft.id.slice(0, 8)}；请到「测试任务」页确认并派发。`);
      setTick((n) => n + 1);
    } catch (e) {
      setIssueMsg(`生成回归草稿失败：${e instanceof Error ? e.message : String(e)}`);
    } finally { setIssueBusy(''); }
  };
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
    <PageShell title={stripTestTitleProject(view.task.title, view.task.project_name)} subtitle={`${view.task.task_no} · ${view.meta.test_type === 'performance' ? '性能测试' : 'UI 自动化'}`} icon={<Gauge size={18} />}>
      <div style={{ ...card, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }} data-t06483="task-header">
        {view.task.tags.map((t) => <TaskTagBadge key={t} tag={t} />)}
        <span>{view.task.project_name}</span>
        {view.map ? <span style={{ color: view.map.status === 'active' ? '#12a150' : '#b26a00' }}>地图 v{view.map.version}</span> : null}
        <span>粒度 {testGranularityLabel(view.meta.granularity)}</span>
        <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-secondary)' }}>实时刷新 {view.live ? '中（2s）' : '已停止（无活跃运行）'}</span>
      </div>
      <div style={{ ...card, fontSize: 13, display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }} data-t06483="task-status">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>任务状态 <TestTaskStatusBadge value={view.task.status} /></span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>优先级 <TestPriorityBadge value={String(view.task.priority ?? '')} /></span>
        <span>健康度 <strong data-t08715="monitor-health" style={{ color: view.meta.health === 'green' ? '#12a150' : view.meta.health === 'red' ? '#d92d20' : 'inherit' }}>{testHealthLabel(view.meta.health)}</strong></span>
        <span>质量门 <strong>{view.meta.quality_gate_passed ? '通过' : '未通过'}</strong></span>
        <span>最近运行 {view.latestRun ? <StatusChip status={view.latestRun.status} errorCode={view.latestRun.error_code} /> : '—'}</span>
        {view.latestRun && ['failed', 'blocked', 'timeout'].includes(view.latestRun.status) ? <span style={{ color: '#b26a00' }}>运行结论独立承载，不影响任务状态</span> : null}
        <span style={{ color: 'var(--text-secondary)' }}>节点：{view.nodePath || '—'}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 10 }} data-t06483="kpi">
        {kpis.map(([label, value, color]) => <div key={label} style={card}><div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{label}</div><div style={{ fontSize: 20, fontWeight: 700, color }}>{value}</div></div>)}
      </div>

      {view.runs.length === 0 ? (
        <div style={card} data-t06483="empty">
          <div>该任务尚未运行。页面为只读入口，等待外部 Agent 通过 mtask_test_claim 领取。</div>
          <button onClick={() => setTick((n) => n + 1)} style={{ marginTop: 10, padding: '6px 14px', borderRadius: 8, border: '1px solid #2f6fed', color: '#2f6fed', background: '#fff', cursor: 'pointer' }}>重新检查</button>
        </div>
      ) : (
        <>
          <div style={card} data-t06483="latest-run">
            <strong>最新运行</strong>
            <div style={{ marginTop: 8, display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
              <StatusChip status={view.latestRun!.status} errorCode={view.latestRun!.error_code} />
              <span>阶段 {view.latestRun!.phase || '—'}</span>
              <span>进度 {view.latestRun!.progress ?? 0}%</span>
              <span>心跳 {view.latestRun!.heartbeat_at ? new Date(view.latestRun!.heartbeat_at).toLocaleTimeString() : '—'}</span>
              {view.latestRun!.error_code === 'TEST_TIMEOUT_LEASE' ? <span style={{ color: '#d92d20' }}>租约看门狗已收口</span> : null}
              <button onClick={() => openTestDeepLink({ tab: 'test-run-detail', runId: view.latestRun!.id })} style={{ border: 0, background: 'none', color: '#2f6fed', cursor: 'pointer' }}>打开运行详情</button>
            </div>
            {view.meta.test_type === 'performance' ? (
              <div style={{ marginTop: 10, display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 13 }} data-t06500="monitor-perf">
                <span>{`P50/P95/P99：${Number(view.latestRun!.p50_ms ?? 0)} / ${Number(view.latestRun!.p95_ms ?? 0)} / ${Number(view.latestRun!.p99_ms ?? 0)} ms`}</span>
                <span>{`吞吐：${Number(view.latestRun!.throughput_rps ?? 0)} req/s`}</span>
                <span>{`错误率：${(Number(view.latestRun!.error_rate ?? 0) * 100).toFixed(2)}%`}</span>
                <span>{`资源：${(() => { try { return Object.keys(JSON.parse(String(view.latestRun!.resource_json ?? '{}'))).length; } catch { return 0; } })()} 项`}</span>
                <span style={{ color: 'var(--text-muted)' }}>{`最后采样：${view.latestRun!.metrics_at ? new Date(view.latestRun!.metrics_at).toLocaleTimeString() : '暂无采样'}`}</span>
                {Number(view.latestRun!.metrics_incomplete) === 1 ? <span style={{ color: 'var(--warning)' }}>指标不完整（不得建基线/通过质量门）</span> : null}
                <span style={{ color: 'var(--text-secondary)' }}>{`回归：${view.latestRun!.regression_status ?? 'none'}`}</span>
              </div>
            ) : null}
          </div>
          <div style={card} data-t06483="run-history">
            <strong>全部运行（{view.runs.length}）</strong>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginTop: 8 }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th>runId</th><th>状态</th><th>通过率</th><th>耗时</th><th>平台</th><th>时间</th></tr></thead>
              <tbody>{view.runs.map((r) => (
                <tr key={r.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td><button onClick={() => openTestDeepLink({ tab: 'test-run-detail', runId: r.id })} style={{ border: 0, background: 'none', color: '#2f6fed', cursor: 'pointer', padding: 0 }}>{String(r.id).slice(0, 8)}</button></td>
                  <td><StatusChip status={r.status} errorCode={r.error_code} /></td><td>{r.pass_rate == null ? '—' : `${r.pass_rate}%`}</td>
                  <td>{fmtDur(r.duration_ms)}</td><td>{r.platform || '—'}</td><td>{r.created_at ? new Date(r.created_at).toLocaleString() : '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
      <div style={card} data-t06483="issues">
        <strong>缺陷（{view.issues.length}，Open {view.issues.filter((i) => ['open', 'fixing', 'fixed'].includes(i.status)).length}）</strong>
        {view.issues.length === 0 ? <div style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 6 }}>暂无缺陷</div> : view.issues.map((i) => (
          <div key={i.id} data-t06492="issue-row" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
            <span style={{ color: ['P0', 'P1'].includes(i.severity) ? 'var(--danger)' : 'var(--warning)', fontWeight: 600 }}>{i.severity}</span>
            <span style={{ fontWeight: 500 }}>{i.title}</span>
            <span style={{ color: 'var(--text-secondary)' }}>{i.status}</span>
            {i.defect_task_no && <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-xs)' }}>{`缺陷任务 ${i.defect_task_no}`}</span>}
            {i.status === 'open' && <button disabled={issueBusy === i.id} onClick={() => void updateIssue(i.id, 'fixing')} style={issueBtn}>开始修复</button>}
            {i.status === 'fixing' && <button disabled={issueBusy === i.id} onClick={() => void updateIssue(i.id, 'fixed')} style={issueBtn}>标记修复</button>}
            {i.status === 'fixed' && <button disabled={issueBusy === i.id} onClick={() => void createRegressionDraft(i.id)} style={issueBtn} data-t06502="regression-draft">回归草稿</button>}
            {i.status === 'fixed' && <button disabled={issueBusy === i.id || view.latestRun?.status !== 'passed'} title={view.latestRun?.status !== 'passed' ? '需最新运行 passed' : '用最新通过运行验证'} onClick={() => void updateIssue(i.id, 'verified')} style={issueBtn}>回归验证</button>}
            {['open', 'fixing'].includes(i.status) && <button disabled={issueBusy === i.id} onClick={() => void updateIssue(i.id, 'wontfix')} style={issueBtn}>忽略</button>}
          </div>
        ))}
      </div>
      {issueMsg ? <div data-t06502="issue-msg" style={{ ...card, color: issueMsg.startsWith('生成回归草稿失败') ? 'var(--danger)' : 'var(--success)' }}>{issueMsg}</div> : null}
    </PageShell>
  );
}
