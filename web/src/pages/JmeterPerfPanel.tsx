import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Gauge, RefreshCw, Settings2, X } from 'lucide-react';
import { api, type PerfConfigView, type PerfEnvView, type PerfHistoryItem, type PerfHistoryView, type PerfJmxFile, type PerfJmxSelftestResult, type PerfRunPreview, type Project } from '../api/client';
import { FIELD_QUIET, PILL } from '../ui/primitives';
import type { GitScope } from '../ui/gitScopePicker';
import { applyDeepLink } from '../ui/deepLink';
import { usePersistentState, useSessionState } from '../ui/session';
import { PerfLiveMetrics } from './PerfLiveMetrics';
import { PerfResultPanel } from './PerfResultPanel';
import { PerfHistoryList } from './PerfHistoryList';
import { PerfRuntimeBar } from './PerfRuntimeBar';
import { buildPerfTuningPayload, DEFAULT_RESOURCE, NO_BASELINE, type BaselineChoice, type ResourceChoice } from './perfTuning';
import './jmeterPerfPanel.css';

/**
 * T06641（PRD-JMeter性能测试卡片 T06418 §5.1 / AC-01）：「JMeter 性能测试」三段式面板。
 *
 * 本阶段先落卡片入口与面板骨架：范围 → 参数与门禁 → 执行。环境探测、脚本选择、
 * 实时指标、结果报告与设置页分别由 T06642~T06649 接管，避免一个组件里堆完所有能力。
 * 卡片与面板均不消耗 AI 额度（压测是确定性执行）。
 */

const JMETER_TITLE = 'JMeter 性能测试';
const JMETER_DESC = '对目标服务发起分阶段压测：实时 TPS / 响应时间 / HTTP 错误率 + P95/P99 + 基线对比 + 报告导出——真实缺陷可一键回写为待办';
const JMETER_HINT = '需 JMeter 或 Python 回放（无 Java 自动回退）；沙箱端口须与 dev/生产三分；目标若有限流须先放行';

export const JMETER_CARD_META = { title: JMETER_TITLE, desc: JMETER_DESC, hint: JMETER_HINT } as const;

/** 缺环境时的出口：只切一级菜单；JMeter 页签由 T06649 接入 settingsTabs 后再补页签直达。 */
function goJmeterSettings(): void {
  applyDeepLink({ projectId: '', tab: 'settings' });
}

/** 右上角环境摘要：AC-02 要求「JMeter x.y / Java z」；版本缺失用 —，不编造。 */
export function envSummary(env: PerfEnvView): string {
  const jmeter = env.jmeter.available ? `JMeter ${env.jmeter.version || '—'}` : 'JMeter —';
  const java = env.java.available ? `Java ${env.java.version || '—'}` : 'Java —';
  const mode = env.mode === 'python_replay' ? ' · Python 回放' : env.mode === 'jmeter' ? ' · 原生 JMeter' : '';
  return `${jmeter} / ${java}${mode}`;
}

export function envDownOf(env: PerfEnvView | null, envError: string): boolean {
  if (envError) return true;
  return Boolean(env && (!env.ok || !env.mode));
}

/** FR-2.2 指纹行：`reads.jmx · 4 samplers · 3 assertions · sha a1b2c3`。 */
export function jmxFingerprintLabel(file: PerfJmxFile): string {
  const name = file.path.split('/').pop() || file.path;
  return `${name} · ${file.samplers} samplers · ${file.assertions} assertions · sha ${file.sha256.slice(0, 6)}`;
}

/** T06656：脚本显式映射的测试节点；未配置时明确显示「未关联」，不按文件名猜。 */
export function jmxNodeLabel(file: Pick<PerfJmxFile, 'nodeCode'>): string {
  return file.nodeCode ? `节点 ${file.nodeCode}` : '未关联节点';
}

/** FR-2.1 选择项：阶段名 / 线程 / 时长 / 断言 / 采样器 / 节点。 */
export function jmxOptionLabel(file: PerfJmxFile): string {
  const name = file.path.split('/').pop() || file.path;
  return `${file.phaseName} · ${name} · ${file.threads}T · ${file.durationSec}s · ${file.samplers} 采样 / ${file.assertions} 断言 · ${jmxNodeLabel(file)}`;
}

interface SelftestState {
  running: boolean;
  result: PerfJmxSelftestResult | null;
  error: string;
}

/** FR-3.8：运行级 override 落 localStorage；`set=false` 表示仍用配置默认值。 */
interface GateOverride {
  set: boolean;
  defectPct: string;
  p95Ms: string;
}

const NO_GATE_OVERRIDE: GateOverride = { set: false, defectPct: '', p95Ms: '' };
const FALLBACK_GATE = { defectPct: 1, p95Ms: 800 };
/** PRD FR-3.1 固定四档；配置缺失时仍能展示，避免空面板。 */
export const FALLBACK_PROFILES = [
  { name: 'smoke', threads: 1, rampSec: 1, durationSec: 30 },
  { name: 'load10', threads: 10, rampSec: 10, durationSec: 120 },
  { name: 'load50', threads: 50, rampSec: 10, durationSec: 60 },
  { name: 'load100', threads: 100, rampSec: 10, durationSec: 60 },
];
const DEFAULT_PROFILE = 'load50';

interface RampOverride {
  set: boolean;
  sec: string;
}
const NO_RAMP_OVERRIDE: RampOverride = { set: false, sec: '' };

/** FR-3.2：ramp > 时长 1/2 时稳态样本不足，必须显式提示而不是静默接受。 */
export function rampWarning(rampSec: number, durationSec: number): string {
  if (!Number.isFinite(rampSec) || !Number.isFinite(durationSec) || durationSec <= 0) return '';
  return rampSec > durationSec / 2 ? '爬坡过长会导致稳态样本不足' : '';
}

/** FR-3.4 / AC-27：写场景（writes/mixed/写）在关闭沙箱时必须二次确认。 */
export function isWriteScenario(file: Pick<PerfJmxFile, 'path' | 'phaseName'> | null): boolean {
  if (!file) return false;
  return /writ|write|mixed|写/i.test(`${file.path} ${file.phaseName}`);
}

function optionalNumber(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 覆盖值与配置默认值是否不同（仅 set=true 才算覆盖）。 */
export function gateOverridden(override: GateOverride, defaults: { defectPct: number; p95Ms: number }): boolean {
  if (!override.set) return false;
  return optionalNumber(override.defectPct) !== defaults.defectPct || optionalNumber(override.p95Ms) !== defaults.p95Ms;
}

export function JmeterPerfPanel({
  projects, scope, onScopeChange, onClose, onEnvState, runId = null,
}: {
  readonly projects: Project[];
  readonly scope: GitScope;
  readonly onScopeChange: (next: GitScope) => void;
  readonly onClose: () => void;
  /** 环境不可用状态上抛：卡片 blocked 视觉由真实探测结果驱动（AC-03）。 */
  readonly onEnvState: (down: boolean) => void;
  /** T06646：当前运行 runId；传入后面板订阅 `/perf/run/stream` 实时指标。 */
  readonly runId?: string | null;
}) {
  // T06770：范围为空时保持未选中（不再偷偷回退到 projects[0]），由顶栏工作区/本卡片范围显式决定。
  const projectId = scope.projectIds[0] ?? '';
  const project = projects.find((p) => p.id === projectId);
  const [env, setEnv] = useState<PerfEnvView | null>(null);
  const [config, setConfig] = useState<PerfConfigView | null>(null);
  const [envBusy, setEnvBusy] = useState(false);
  const [envError, setEnvError] = useState('');
  const [runHint, setRunHint] = useState('');
  const [selectedPath, setSelectedPath] = useSessionState<string>('perf.jmx.selected', '');
  const [shaAtSelection, setShaAtSelection] = useSessionState<string>('perf.jmx.sha', '');
  const [gateOverride, setGateOverride] = usePersistentState<GateOverride>('perf.gate.override', NO_GATE_OVERRIDE);
  const [profileChoice, setProfileChoice] = usePersistentState<string>('perf.profile', '');
  const [sandboxChoice, setSandboxChoice] = usePersistentState<boolean | null>('perf.sandboxEnabled', null);
  const [rampOverride, setRampOverride] = usePersistentState<RampOverride>('perf.ramp', NO_RAMP_OVERRIDE);
  const [baselineChoice, setBaselineChoice] = usePersistentState<BaselineChoice>('perf.baseline', NO_BASELINE);
  const [resourceChoice, setResourceChoice] = usePersistentState<ResourceChoice>('perf.resource', DEFAULT_RESOURCE);
  const [historyRuns, setHistoryRuns] = useState<PerfHistoryItem[]>([]);
  const [targetUrl, setTargetUrl] = useState('http://127.0.0.1:{port}');
  const [confirmSandboxOff, setConfirmSandboxOff] = useState(false);
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditMessage, setAuditMessage] = useState('');
  const [selftest, setSelftest] = useState<SelftestState>({ running: false, result: null, error: '' });
  /** T06648：历史列表选中的只读 run；当前运行 runId 变化时回到本轮。 */
  const [viewRunId, setViewRunId] = useState<string | null>(runId);
  const [recoveredRunId, setRecoveredRunId] = useState<string | null>(null);
  const effectiveRunId = runId ?? recoveredRunId;
  useEffect(() => { if (runId) setViewRunId(runId); }, [runId]);
  const handleRecovered = useCallback((id: string | null) => {
    setRecoveredRunId(id);
    if (id) setViewRunId(id);
  }, []);
  const envDown = envDownOf(env, envError);
  const envReady = Boolean(env?.ok && env.mode && !envError);
  const jmxCount = env?.jmxCount ?? 0;
  const files = env?.jmx ?? [];
  const selectedFile = files.find((f) => f.path === selectedPath) ?? null;
  const shaChanged = Boolean(selectedFile && shaAtSelection && selectedFile.sha256 !== shaAtSelection);
  const configGate = config?.gate ?? FALLBACK_GATE;
  const effectiveGate = gateOverride.set
    ? { defectPct: optionalNumber(gateOverride.defectPct), p95Ms: optionalNumber(gateOverride.p95Ms) }
    : configGate;
  const gateIsOverridden = gateOverridden(gateOverride, configGate);
  const profiles = config?.profiles?.length ? config.profiles : FALLBACK_PROFILES;
  const defaultProfile = config?.defaultProfile || DEFAULT_PROFILE;
  const activeProfile = profiles.find((p) => p.name === (profileChoice || defaultProfile)) ?? profiles[0] ?? FALLBACK_PROFILES[2];
  const profileIsOverride = Boolean(profileChoice && profileChoice !== defaultProfile);
  const sandboxEnabled = sandboxChoice === null ? (env?.sandbox?.enabled ?? true) : sandboxChoice;
  const sandboxIsOverride = sandboxChoice !== null && Boolean(env) && sandboxChoice !== env?.sandbox.enabled;
  const rampSec = rampOverride.set ? (optionalNumber(rampOverride.sec) ?? 0) : activeProfile.rampSec;
  const rampIsOverride = rampOverride.set && optionalNumber(rampOverride.sec) !== activeProfile.rampSec;
  const rampWarn = rampWarning(rampSec, activeProfile.durationSec);
  const writeScenario = isWriteScenario(selectedFile);
  const baselineRuns = historyRuns.filter((r) => r.status === 'passed');
  const tuningPayload = buildPerfTuningPayload(baselineChoice, resourceChoice);
  const baselineMissing = baselineChoice.enabled && !tuningPayload.baselineRunId;

  const refreshEnv = useCallback(async () => {
    if (!projectId) { setEnv(null); setEnvError(''); return; }
    setEnvBusy(true);
    setEnvError('');
    try {
      const [envView, configView] = await Promise.all([
        api.get<PerfEnvView>(`/perf/env?projectId=${encodeURIComponent(projectId)}`),
        api.get<PerfConfigView>(`/perf/config?projectId=${encodeURIComponent(projectId)}`).catch(() => null),
      ]);
      setEnv(envView);
      setConfig(configView);
    } catch (e) {
      // 探测失败不能装作可用（FR-1.5）：置空、禁用开始，并把原因留在黄条里
      setEnv(null);
      setConfig(null);
      setEnvError(e instanceof Error ? e.message : String(e));
    } finally {
      setEnvBusy(false);
    }
  }, [projectId]);

  useEffect(() => { void refreshEnv(); }, [refreshEnv]);
  useEffect(() => { onEnvState(envDown); }, [envDown, onEnvState]);

  /** T06656：基线下拉只列已完成的 run；选中项失效时清空，避免提交悬空 runId。 */
  useEffect(() => {
    if (!projectId) { setHistoryRuns([]); return; }
    let alive = true;
    void api.get<PerfHistoryView>(`/perf/runs?projectId=${encodeURIComponent(projectId)}&limit=20`)
      .then((view) => {
        if (!alive) return;
        const runs = Array.isArray(view?.runs) ? view.runs : [];
        setHistoryRuns(runs);
        if (baselineChoice.runId && !runs.some((r) => r.id === baselineChoice.runId)) {
          setBaselineChoice({ enabled: baselineChoice.enabled, runId: '' });
        }
      })
      .catch(() => { if (alive) setHistoryRuns([]); });
    return () => { alive = false; };
  }, [projectId, baselineChoice.runId, baselineChoice.enabled, setBaselineChoice]);

  // 脚本选择走会话级（FR-3.8）；刷新后列表变化时：已选脚本消失 → 换第一个并提示，绝不沿用悬空路径。
  useEffect(() => {
    if (!env) return;
    const current = env.jmx.find((f) => f.path === selectedPath);
    if (current) return;
    const first = env.jmx[0] ?? null;
    setSelectedPath(first?.path ?? '');
    setShaAtSelection(first?.sha256 ?? '');
    setSelftest({ running: false, result: null, error: '' });
    if (selectedPath && !first) setRunHint('脚本已不在当前范围，已清空选择');
  }, [env, selectedPath, setSelectedPath, setShaAtSelection]);

  function selectScript(pathValue: string) {
    const file = files.find((f) => f.path === pathValue) ?? null;
    setSelectedPath(pathValue);
    // 选中即记下当前指纹：之后刷新若 sha 变了，就能提示「基线不可直接对比」
    setShaAtSelection(file?.sha256 ?? '');
    setSelftest({ running: false, result: null, error: '' });
    setRunHint('');
  }

  async function runSelftest() {
    if (!selectedFile) { setSelftest({ running: false, result: null, error: '请先选择一份 JMX 脚本' }); return; }
    setSelftest({ running: true, result: null, error: '' });
    setRunHint('');
    try {
      const result = await api.post<PerfJmxSelftestResult>('/perf/jmx/selftest', { projectId, jmxPath: selectedFile.path });
      setSelftest({ running: false, result, error: '' });
      if (result.ok) setRunHint('脚本自检通过；实际发起运行将在后续步骤接入');
    } catch (e) {
      const body = (e as { body?: { code?: string; error?: string; hint?: string } }).body;
      setSelftest({
        running: false, result: null,
        error: `${body?.code ? `[${body.code}] ` : ''}${body?.error ?? (e instanceof Error ? e.message : String(e))}${body?.hint ? ` · 可执行提示：${body.hint}` : ''}`,
      });
    }
  }

  /** AC-27：沙箱关闭 + 写场景先弹确认；其余直接走阶段②自检。 */
  function beginStart() {
    if (!selectedFile) return;
    setAuditMessage('');
    if (writeScenario && !sandboxEnabled) {
      setConfirmSandboxOff(true);
      return;
    }
    void runSelftest();
  }

  function cancelSandboxOff() {
    setConfirmSandboxOff(false);
    setAuditMessage('已取消：未发起压测，未写审计');
  }

  /** 确认后先走 /perf/run 的 dryRun 校验并写审计；失败则不开跑。 */
  async function confirmSandboxOffStart() {
    if (!selectedFile) return;
    setConfirmSandboxOff(false);
    setAuditBusy(true);
    setAuditMessage('正在校验参数并写审计…');
    try {
      const preview = await api.post<PerfRunPreview>('/perf/run', {
        dryRun: true,
        confirmSandboxOff: true,
        write: true,
        projectId,
        targetBaseUrl: targetUrl,
        mode: env?.mode ?? 'auto',
        sandbox: { enabled: false, port: 0 },
        scenario: selectedFile.phaseName || selectedFile.path,
        jmxPath: selectedFile.path,
        profile: activeProfile.name,
        threads: activeProfile.threads,
        rampSec,
        durationSec: activeProfile.durationSec,
        ...tuningPayload,
      });
      if (!preview.auditWritten) throw new Error('审计未写入，已阻止发起');
      setAuditMessage(`已写审计（${selectedFile.path}，沙箱关闭的写场景），继续阶段②自检`);
      await runSelftest();
    } catch (e) {
      const body = (e as { body?: { code?: string; error?: string; hint?: string } }).body;
      setAuditMessage(`审计/校验失败，未发起：${body?.code ? `[${body.code}] ` : ''}${body?.error ?? (e instanceof Error ? e.message : String(e))}${body?.hint ? ` · 可执行提示：${body.hint}` : ''}`);
    } finally {
      setAuditBusy(false);
    }
  }

  function updateGate(patch: Partial<Pick<GateOverride, 'defectPct' | 'p95Ms'>>) {
    if (gateOverride.set) setGateOverride({ ...gateOverride, ...patch });
    else setGateOverride({ set: true, defectPct: String(configGate.defectPct), p95Ms: String(configGate.p95Ms), ...patch });
  }

  /** 开始按钮悬浮说明：环境未就绪优先，其次说明本阶段尚未接入发起 */
  const startDisabled = !envReady || !selectedFile || selftest.running || auditBusy || baselineMissing;
  const startTitle = !envReady
    ? envError ? `环境探测失败：${envError}` : !env ? '正在探测 JMeter/Java/Python 环境' : '环境不可用：请先在设置页补齐 JMeter/Java 或 Python'
    : !selectedFile ? '请先选择一份 JMX 脚本'
      : baselineMissing ? '已勾选基线对比，但未选择已完成的基线 run'
      : writeScenario && !sandboxEnabled ? '沙箱关闭的写场景：开始前会弹「将在目标实例真实写数据」确认'
        : '开始即执行阶段②脚本自检；实际压测发起将在后续步骤接入';

  return (
    <div data-t06641="jmeter-perf-panel" className="jmeter-perf-panel" style={{ marginTop: 12, border: '1px solid var(--accent)', borderRadius: 10, background: 'var(--card-bg)', padding: 12 }}>
      <header className="jmpp-header" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <Gauge size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
        <strong style={{ fontSize: 'var(--fs-l)' }}>{JMETER_TITLE}</strong>
        <span style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>分阶段压测，不消耗 AI 额度；运行级参数不写回 jmeter-config.yml</span>
        <span data-t06642="env-summary" style={{ marginLeft: 'auto', fontSize: 'var(--fs-xs)', color: envReady ? 'var(--text-muted)' : 'var(--warning, #b45309)' }}>
          {envBusy ? '环境探测中…' : env ? envSummary(env) : '环境未知'}
        </span>
        <button type="button" onClick={() => void refreshEnv()} disabled={envBusy} title="重新探测 JMeter/Java/Python 环境"
          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: envBusy ? 'wait' : 'pointer' }} aria-label="重新探测环境">
          <RefreshCw size={14} />
        </button>
        <button type="button" onClick={onClose} title="收起面板" aria-label="收起 JMeter 性能测试面板"
          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
          <X size={16} />
        </button>
      </header>

      {envDown && (
        <div data-t06642="env-down" role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10, padding: '6px 8px', border: '1px solid var(--warning-border, #f59e0b)', borderRadius: 8, background: 'var(--warning-bg, #fffbeb)', fontSize: 'var(--fs-xs)' }}>
          <AlertTriangle size={14} color="#b45309" aria-hidden="true" />
          <span style={{ color: '#92400e' }}>{envError ? `环境探测失败：${envError}` : (env?.reasons?.join('；') || '未检测到可用的压测执行环境')}</span>
          <button type="button" onClick={goJmeterSettings} style={{ ...PILL, marginLeft: 'auto', cursor: 'pointer' }}>去设置页</button>
        </div>
      )}

      {/* ① 压测范围 */}
      <section aria-label="压测范围" data-t06641="section-scope" style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>① 压测范围（单项目；脚本与报告归属该项目）</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)' }}>
            项目
            <select
              aria-label="选择压测项目"
              value={projectId}
              onChange={(e) => onScopeChange({ ...scope, projectIds: [e.target.value].filter(Boolean), taskIds: [] })}
              style={{ ...FIELD_QUIET, minWidth: 180 }}
            >
              <option value="">请选择项目</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="jmpp-field" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)', minWidth: 260, flex: 1 }}>
            目标地址
            <input aria-label="压测目标地址" value={targetUrl} onChange={(e) => setTargetUrl(e.target.value)} placeholder="http://127.0.0.1:{port}"
              style={{ ...FIELD_QUIET, flex: 1, minWidth: 200 }} />
          </label>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8, fontSize: 'var(--fs-xs)' }}>
          <label data-t06645="sandbox-toggle" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
            <input type="checkbox" checked={sandboxEnabled} onChange={(e) => setSandboxChoice(e.target.checked)} />
            本轮沙箱
          </label>
          <span style={{ ...PILL, color: sandboxEnabled ? 'var(--text-muted)' : '#b45309' }}>
            {sandboxEnabled ? `端口 ${env?.sandbox.port ?? '—'}（与 dev/生产三分）` : '已关闭：写场景必须二次确认并写审计'}
          </span>
          {sandboxIsOverride && <span data-t06645="sandbox-override" style={{ ...PILL, color: '#b45309', borderColor: '#f59e0b' }}>已覆盖配置默认值</span>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8, fontSize: 'var(--fs-xs)' }}>
          <label className="jmpp-field" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 360 }}>
            脚本
            <select aria-label="选择 JMX 脚本" data-t06643="jmx-select" className="jmpp-jmx-select"
              value={selectedFile?.path ?? ''}
              onChange={(e) => selectScript(e.target.value)}
              disabled={!envReady || files.length === 0}
              style={{ ...FIELD_QUIET, flex: 1, minWidth: 300 }}>
              {files.length === 0 && <option value="">{envBusy ? '探测中…' : '未发现 perf/*.jmx'}</option>}
              {files.map((f) => <option key={f.path} value={f.path}>{jmxOptionLabel(f)}</option>)}
            </select>
          </label>
          <span style={{ ...PILL, color: selectedFile ? 'var(--text-muted)' : 'var(--warning, #b45309)' }}>
            {selectedFile ? '选择即计算 sha256 / mtime' : '需先在项目 perf/ 下落 JMX 脚本'}
          </span>
        </div>
        {selectedFile && (
          <div data-t06643="jmx-fingerprint" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono, ui-monospace)' }}>
            {jmxFingerprintLabel(selectedFile)} · mtime {new Date(selectedFile.mtime).toLocaleString()}
            <span data-t06656="jmx-node" style={{ marginLeft: 8, color: selectedFile.nodeCode ? '#1d4ed8' : 'var(--text-muted)' }}>
              {jmxNodeLabel(selectedFile)}
            </span>
          </div>
        )}
        {shaChanged && selectedFile && (
          <div data-t06643="jmx-sha-changed" role="alert" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: '#92400e', background: 'var(--warning-bg, #fffbeb)', border: '1px solid var(--warning-border, #f59e0b)', borderRadius: 6, padding: '4px 7px' }}>
            脚本已变更（sha {shaAtSelection.slice(0, 6)} → {selectedFile.sha256.slice(0, 6)}），基线不可直接对比
          </div>
        )}
        <div style={{ ...PILL, display: 'inline-flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
          <span>{project ? `范围 ${project.name}` : '尚未选择项目'}</span>
          <span>· 脚本 {jmxCount} 个</span>
          <span>· 沙箱端口 {env?.sandbox.port ?? '—'}{env?.sandbox.enabled === false ? '（已关闭）' : ''}</span>
          {env?.busyBy && <span style={{ color: '#b45309' }}>· 当前 {env.busyBy === 'perf' ? '压测' : 'Sonar 扫描'} 占用中</span>}
        </div>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 6 }}>
          环境配置（JMeter 路径 / JAVA_HOME / 默认模式 / 沙箱默认值）只在「设置 → JMeter」维护；本面板只罗列本轮会话配置。
        </div>
      </section>

      {/* ② 参数与门禁 */}
      <section aria-label="参数与门禁" data-t06641="section-tuning" style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>② 参数与门禁（本轮 override；刷新后回显并标记已覆盖默认值）</div>
        <div data-t06644="gate-config" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 'var(--fs-xs)' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            真实缺陷率 ≤
            <input aria-label="真实缺陷率门禁百分比" type="number" min={0} max={100} step={0.01}
              value={gateOverride.set ? gateOverride.defectPct : String(configGate.defectPct)}
              onChange={(e) => updateGate({ defectPct: e.target.value })}
              placeholder="清空=不门禁" style={{ ...FIELD_QUIET, width: 86 }} />
            %
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            P95 ≤
            <input aria-label="P95 门禁毫秒" type="number" min={0} step={1}
              value={gateOverride.set ? gateOverride.p95Ms : String(configGate.p95Ms)}
              onChange={(e) => updateGate({ p95Ms: e.target.value })}
              placeholder="清空=不门禁" style={{ ...FIELD_QUIET, width: 96 }} />
            ms
          </label>
          {gateIsOverridden && <span data-t06644="gate-override" style={{ ...PILL, color: '#b45309', borderColor: '#f59e0b' }}>已覆盖配置默认值</span>}
          {gateOverride.set && <button type="button" onClick={() => setGateOverride(NO_GATE_OVERRIDE)} style={{ ...PILL, cursor: 'pointer' }}>恢复配置默认值</button>}
          {!gateOverride.set && <span style={{ ...PILL, color: 'var(--text-muted)' }}>默认来源：{config?.gateSource === 'config' ? 'jmeter-config.yml' : 'PRD 默认值'}</span>}
        </div>
        <div style={{ fontSize: 'var(--fs-xs)', color: config ? 'var(--text-muted)' : '#b45309', marginTop: 4 }}>
          {config
            ? `配置默认值 ${config.gate.defectPct}% / ${config.gate.p95Ms}ms；${effectiveGate.defectPct === null && effectiveGate.p95Ms === null ? '本轮不门禁' : '未填项即不门禁'}。阈值只影响本轮，不写回 jmeter-config.yml。`
            : '正在读取配置默认值；读取失败时仍可手动填写阈值。'}
        </div>
        <div data-t06644="profile-chips" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 'var(--fs-xs)', marginTop: 8 }}>
          <span style={{ color: 'var(--text-muted)' }}>线程档</span>
          {profiles.map((p) => {
            const active = p.name === activeProfile.name;
            return (
              <button key={p.name} type="button" aria-pressed={active} data-profile={p.name}
                onClick={() => { setProfileChoice(p.name); setRampOverride(NO_RAMP_OVERRIDE); }}
                style={{
                  ...PILL, cursor: 'pointer',
                  ...(active ? { borderColor: '#2563eb', color: '#1d4ed8', background: '#eff6ff', fontWeight: 600 } : {}),
                }}>
                {p.name} {p.threads}T/{p.durationSec}s
              </button>
            );
          })}
          {profileIsOverride && <span data-t06644="profile-override" style={{ ...PILL, color: '#b45309', borderColor: '#f59e0b' }}>已覆盖配置默认值</span>}
        </div>
        <div data-t06644="profile-summary" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
          当前档位 {activeProfile.name}：{activeProfile.threads} 线程 · ramp {activeProfile.rampSec}s · 时长 {activeProfile.durationSec}s；默认 {defaultProfile}（{config?.profileSource === 'config' ? 'jmeter-config.yml' : 'PRD 默认值'}）。
        </div>
        <div data-t06645="ramp-row" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 'var(--fs-xs)', marginTop: 6 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            Ramp
            <input aria-label="爬坡秒数" type="number" min={0} max={600} step={1}
              value={rampOverride.set ? rampOverride.sec : String(activeProfile.rampSec)}
              onChange={(e) => setRampOverride({ set: true, sec: e.target.value })}
              style={{ ...FIELD_QUIET, width: 80 }} />
            s
          </label>
          <span style={{ color: 'var(--text-muted)' }}>默认按档位 {activeProfile.rampSec}s</span>
          {rampIsOverride && <span data-t06645="ramp-override" style={{ ...PILL, color: '#b45309', borderColor: '#f59e0b' }}>已覆盖配置默认值</span>}
        </div>
        {rampWarn && (
          <div data-t06645="ramp-warning" role="alert" style={{ marginTop: 5, fontSize: 'var(--fs-xs)', color: '#92400e', background: 'var(--warning-bg, #fffbeb)', border: '1px solid var(--warning-border, #f59e0b)', borderRadius: 6, padding: '4px 7px' }}>
            {rampWarn}（ramp {rampSec}s &gt; 时长 {activeProfile.durationSec}s 的 1/2）
          </div>
        )}
        <div data-t06645="data-quality-policy" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 6 }}>
          数据有效性：min_output_lines {config?.minOutputLines ?? 10} 条；样本不足自动重跑一次；429 占比 &gt; 0 时结论首行标「限流污染」。
        </div>
        <div data-t06656="tuning-row" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 'var(--fs-xs)', marginTop: 6 }}>
          <label data-t06656="baseline-toggle" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
            <input type="checkbox" checked={baselineChoice.enabled}
              onChange={(e) => setBaselineChoice({ enabled: e.target.checked, runId: e.target.checked ? baselineChoice.runId : '' })} />
            基线对比
          </label>
          {baselineChoice.enabled && (
            <select aria-label="选择基线 run" data-t06656="baseline-select" value={baselineChoice.runId}
              onChange={(e) => setBaselineChoice({ enabled: true, runId: e.target.value })}
              style={{ ...FIELD_QUIET, maxWidth: 260 }}>
              <option value="">{baselineRuns.length ? '选择已完成的 run' : '暂无已完成的 run'}</option>
              {baselineRuns.map((r) => (
                <option key={r.id} value={r.id}>{`${r.scenario} · ${r.createdAt.slice(0, 16).replace('T', ' ')} · ${r.gateResult === 'passed' ? '门禁通过' : r.status}`}</option>
              ))}
            </select>
          )}
          {baselineChoice.enabled && !baselineRuns.length && <span data-t06656="baseline-empty" style={{ color: '#b45309' }}>先完成一轮压测，才有可对比基线</span>}
          <label data-t06656="resource-toggle" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
            <input type="checkbox" checked={resourceChoice.enabled}
              onChange={(e) => setResourceChoice({ ...resourceChoice, enabled: e.target.checked })} />
            资源监控
          </label>
          {resourceChoice.enabled && (
            <>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                间隔
                <input aria-label="资源采样间隔秒" type="number" min={1} max={60} step={1} value={resourceChoice.interval}
                  onChange={(e) => setResourceChoice({ ...resourceChoice, interval: e.target.value })} style={{ ...FIELD_QUIET, width: 62 }} />
                s
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                RSS 上限
                <input aria-label="RSS 上限 MB" type="number" min={1} max={10000} step={1} value={resourceChoice.maxRss}
                  onChange={(e) => setResourceChoice({ ...resourceChoice, maxRss: e.target.value })} style={{ ...FIELD_QUIET, width: 76 }} />
                MB
              </label>
            </>
          )}
          <span style={{ ...PILL, color: 'var(--text-muted)' }}>缺陷回写：结果页按 defect_rules 选择</span>
        </div>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
          基线 run 在结果页按端点集合校验可比性（不可比会显式黄条）；资源监控优先读 pid_file 的 RSS/CPU，缺失则标记 N/A。
          {selectedFile?.nodeCode ? ` 本轮结果将作为节点 ${selectedFile.nodeCode} 的性能体检，不写 test_runs。` : ''}
        </div>
        {baselineMissing && (
          <div data-t06656="baseline-missing" role="alert" style={{ marginTop: 5, fontSize: 'var(--fs-xs)', color: '#92400e' }}>
            已勾选基线对比但未选择基线 run；请选择或取消勾选后再开始。
          </div>
        )}
      </section>

      {/* ③ 执行 */}
      <section aria-label="执行" data-t06641="section-run">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" disabled={startDisabled} title={startTitle}
            onClick={beginStart}
            style={{ ...PILL, padding: '6px 12px', cursor: startDisabled ? 'not-allowed' : 'pointer', color: startDisabled ? 'var(--text-muted)' : 'var(--text)', border: '1px solid var(--border)' }}>
            {selftest.running ? '自检中…' : '开始压测'}
          </button>
          {envReady && env && <span data-t06642="mode" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>生效模式：{env.mode === 'jmeter' ? '原生 JMeter' : 'Python 回放'}</span>}
          {runHint && <span role="status" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{runHint}</span>}
          {auditMessage && <span data-t06645="audit-status" role="status" style={{ fontSize: 'var(--fs-xs)', color: auditMessage.includes('失败') || auditMessage.includes('未发起') ? '#b91c1c' : 'var(--text-muted)' }}>{auditMessage}</span>}
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>开始即执行阶段②自检；通过后才允许进入冒烟</span>
        </div>
        {(selftest.error || selftest.result) && (
          <div data-t06643="selftest-result" role="alert"
            style={{ marginTop: 8, fontSize: 'var(--fs-xs)', borderRadius: 8, padding: '6px 8px', border: '1px solid', borderColor: selftest.result?.ok ? 'var(--success-border, #86efac)' : 'var(--danger-border, #fca5a5)', background: selftest.result?.ok ? 'var(--success-bg, #f0fdf4)' : 'var(--danger-bg, #fef2f2)', color: selftest.result?.ok ? '#166534' : '#991b1b' }}>
            {selftest.result?.ok
              ? `阶段②脚本自检通过：${selftest.result.samplers} 采样 / ${selftest.result.assertions} 断言 · sha ${selftest.result.sha256.slice(0, 6)}`
              : <>
                  阶段②脚本自检失败{selftest.result?.code || selftest.error ? `（${selftest.result?.code || selftest.error}）` : ''}：{selftest.result?.message ?? selftest.error}
                  {selftest.result?.unsupported?.length ? `；点名：${selftest.result.unsupported.map((x) => `${x.kind}「${x.name}」`).join('、')}` : ''}
                  {selftest.result?.hint ? <span data-t06650="selftest-hint" style={{ display: 'block', marginTop: 2 }}>可执行提示：{selftest.result.hint}</span> : null}
                  <span style={{ display: 'block', marginTop: 2 }}>未进入冒烟阶段。</span>
                </>}
          </div>
        )}
        <div className="jmpp-stage-grid" style={{ marginTop: 8, display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6 }} aria-label="压测阶段">
          {['预检', '自检', '沙箱', '冒烟', '全量', '聚合', '报告'].map((label, i) => {
            const stageFailed = !selftest.result?.ok && !!selftest.result && i === 1;
            const stageDone = selftest.result?.ok && i <= 1;
            return (
              <span key={label} data-t06641="stage-placeholder" data-stage-index={i}
                style={{ ...PILL, textAlign: 'center', fontSize: 'var(--fs-xs)', color: stageFailed ? '#991b1b' : stageDone ? '#166534' : 'var(--text-muted)', borderColor: stageFailed ? '#fca5a5' : stageDone ? '#86efac' : undefined }}>
                {stageFailed ? '✕' : stageDone ? '✓' : i + 1} {label}
              </span>
            );
          })}
        </div>
        <PerfRuntimeBar projectId={projectId} runId={effectiveRunId} onRecovered={handleRecovered} />
        <PerfLiveMetrics runId={effectiveRunId} />
        <PerfResultPanel runId={viewRunId} />
        <PerfHistoryList projectId={projectId} selectedRunId={viewRunId} onOpenRun={setViewRunId} />
        <div style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          实时指标已接入（5s 滑窗 / 1s 帧 / 120 点环形缓冲）；结果四块与报告导出于本任务接入，控制台随后。
        </div>
      </section>

      {confirmSandboxOff && (
        <div data-t06645="sandbox-off-confirm" role="presentation"
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}>
          <div role="dialog" aria-modal="true" aria-labelledby="perf-sandbox-off-title"
            style={{ width: 'min(440px, 92vw)', background: 'var(--card-bg, #fff)', borderRadius: 10, border: '1px solid #fca5a5', padding: 14, boxShadow: '0 12px 32px rgba(15,23,42,0.28)' }}>
            <strong id="perf-sandbox-off-title" style={{ display: 'block', color: '#991b1b', fontSize: 'var(--fs-l)' }}>将在目标实例真实写数据</strong>
            <div style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: 'var(--text)', lineHeight: 1.6 }}>
              沙箱已关闭，脚本 <code>{selectedFile?.path ?? '—'}</code> 属于写场景。确认后会先写审计日志，再进入阶段②自检；取消则不发起、不写审计。
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
              <button type="button" onClick={cancelSandboxOff} style={{ ...PILL, cursor: 'pointer' }}>取消</button>
              <button type="button" onClick={() => void confirmSandboxOffStart()} disabled={auditBusy}
                style={{ ...PILL, cursor: auditBusy ? 'wait' : 'pointer', borderColor: '#fca5a5', color: '#991b1b', background: '#fef2f2' }}>
                {auditBusy ? '写审计中…' : '确认并写审计'}
              </button>
            </div>
          </div>
        </div>
      )}

      <footer style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        <Settings2 size={12} aria-hidden="true" />
        环境缺失时卡片呈灰卡，面板内给黄条与「JMeter 设置」入口，不弹错误框。
      </footer>
    </div>
  );
}

/** 卡片入口使用的 meta（与 §5.1 逐字一致，测试与设置页共用一份常量）。 */
export function jmeterCardMeta(): typeof JMETER_CARD_META {
  return JMETER_CARD_META;
}
