import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Gauge, RefreshCw, Settings2, X } from 'lucide-react';
import { api, type PerfEnvView, type Project } from '../api/client';
import { FIELD_QUIET, PILL } from '../ui/primitives';
import type { GitScope } from '../ui/gitScopePicker';
import { applyDeepLink } from '../ui/deepLink';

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

export function JmeterPerfPanel({
  projects, scope, onScopeChange, onClose, onEnvState,
}: {
  readonly projects: Project[];
  readonly scope: GitScope;
  readonly onScopeChange: (next: GitScope) => void;
  readonly onClose: () => void;
  /** 环境不可用状态上抛：卡片 blocked 视觉由真实探测结果驱动（AC-03）。 */
  readonly onEnvState: (down: boolean) => void;
}) {
  const projectId = scope.projectIds[0] ?? projects[0]?.id ?? '';
  const project = projects.find((p) => p.id === projectId);
  const [env, setEnv] = useState<PerfEnvView | null>(null);
  const [envBusy, setEnvBusy] = useState(false);
  const [envError, setEnvError] = useState('');
  const [runHint, setRunHint] = useState('');
  const envDown = envDownOf(env, envError);
  const envReady = Boolean(env?.ok && env.mode && !envError);
  const jmxCount = env?.jmxCount ?? 0;

  const refreshEnv = useCallback(async () => {
    if (!projectId) { setEnv(null); setEnvError(''); return; }
    setEnvBusy(true);
    setEnvError('');
    try {
      setEnv(await api.get<PerfEnvView>(`/perf/env?projectId=${encodeURIComponent(projectId)}`));
    } catch (e) {
      // 探测失败不能装作可用（FR-1.5）：置空、禁用开始，并把原因留在黄条里
      setEnv(null);
      setEnvError(e instanceof Error ? e.message : String(e));
    } finally {
      setEnvBusy(false);
    }
  }, [projectId]);

  useEffect(() => { void refreshEnv(); }, [refreshEnv]);
  useEffect(() => { onEnvState(envDown); }, [envDown, onEnvState]);

  /** 开始按钮悬浮说明：环境未就绪优先，其次说明本阶段尚未接入发起 */
  const startTitle = !envReady
    ? envError ? `环境探测失败：${envError}` : !env ? '正在探测 JMeter/Java/Python 环境' : '环境不可用：请先在设置页补齐 JMeter/Java 或 Python'
    : '环境已就绪；脚本选择与发起将在后续步骤接入';

  return (
    <div data-t06641="jmeter-perf-panel" style={{ marginTop: 12, border: '1px solid var(--accent)', borderRadius: 10, background: 'var(--card-bg)', padding: 12 }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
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
              onChange={(e) => onScopeChange({ ...scope, projectIds: [e.target.value], taskIds: [] })}
              style={{ ...FIELD_QUIET, minWidth: 180 }}
            >
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)', minWidth: 260, flex: 1 }}>
            目标地址
            <input aria-label="压测目标地址" defaultValue="http://127.0.0.1:{port}" placeholder="http://127.0.0.1:{port}"
              style={{ ...FIELD_QUIET, flex: 1, minWidth: 200 }} />
          </label>
        </div>
        <div style={{ ...PILL, display: 'inline-flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
          <span>{project ? `范围 ${project.name}` : '尚未选择项目'}</span>
          <span>· 脚本 {jmxCount} 个</span>
          <span>· 沙箱端口 {env?.sandbox.port ?? '—'}{env?.sandbox.enabled === false ? '（已关闭）' : ''}</span>
          {env?.busyBy && <span style={{ color: '#b45309' }}>· 当前 {env.busyBy === 'perf' ? '压测' : 'Sonar 扫描'} 占用中</span>}
        </div>
        {env && env.jmx.length > 0 && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 6 }}>
            已发现脚本：{env.jmx.slice(0, 4).map((f) => f.path).join('、')}{env.jmx.length > 4 ? ` 等 ${env.jmx.length} 个` : ''}（脚本选择与指纹校验随后接入）
          </div>
        )}
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 6 }}>
          环境配置（JMeter 路径 / JAVA_HOME / 默认模式 / 沙箱默认值）只在「设置 → JMeter」维护；本面板只罗列本轮会话配置。
        </div>
      </section>

      {/* ② 参数与门禁 */}
      <section aria-label="参数与门禁" data-t06641="section-tuning" style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>② 参数与门禁（本轮 override；刷新后回显并标记已覆盖默认值）</div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 'var(--fs-xs)' }}>
          <span style={PILL}>档位 smoke / load10 / load50 / load100（随后接入配置默认值）</span>
          <span style={PILL}>门禁 真实缺陷率 ≤ 1% · P95 ≤ 800ms</span>
          <span style={PILL}>资源监控 · 基线对比 · 缺陷回写（随后接入开关）</span>
        </div>
      </section>

      {/* ③ 执行 */}
      <section aria-label="执行" data-t06641="section-run">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" disabled={!envReady} title={startTitle}
            onClick={() => setRunHint('环境已就绪；脚本选择与发起将在下一步接入，本阶段不发压测请求。')}
            style={{ ...PILL, padding: '6px 12px', cursor: envReady ? 'pointer' : 'not-allowed', color: envReady ? 'var(--text)' : 'var(--text-muted)', border: '1px solid var(--border)' }}>
            开始压测
          </button>
          {envReady && env && <span data-t06642="mode" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>生效模式：{env.mode === 'jmeter' ? '原生 JMeter' : 'Python 回放'}</span>}
          {runHint && <span role="status" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{runHint}</span>}
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>执行链：7 阶段进度 / 实时指标 / 控制台 / 结果与报告</span>
        </div>
        <div style={{ marginTop: 8, display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6 }} aria-label="压测阶段">
          {['预检', '自检', '沙箱', '冒烟', '全量', '聚合', '报告'].map((label, i) => (
            <span key={label} data-t06641="stage-placeholder" data-stage-index={i}
              style={{ ...PILL, textAlign: 'center', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{i + 1} {label}</span>
          ))}
        </div>
        <div style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          实时曲线、控制台与结果四块将在后续任务接入；本轮先完成卡片入口与三段式骨架。
        </div>
      </section>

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
