import React from 'react';
import { Gauge, Settings2, X } from 'lucide-react';
import type { Project } from '../api/client';
import { FIELD_QUIET, PILL } from '../ui/primitives';
import type { GitScope } from '../ui/gitScopePicker';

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

export function JmeterPerfPanel({
  projects, scope, onScopeChange, onClose, onEnvState: _onEnvState,
}: {
  readonly projects: Project[];
  readonly scope: GitScope;
  readonly onScopeChange: (next: GitScope) => void;
  readonly onClose: () => void;
  /** T06642 起由环境探测上抛；本阶段仅保留接线口，卡片不被误标灰。 */
  readonly onEnvState: (down: boolean) => void;
}) {
  const projectId = scope.projectIds[0] ?? projects[0]?.id ?? '';
  const project = projects.find((p) => p.id === projectId);

  return (
    <div data-t06641="jmeter-perf-panel" style={{ marginTop: 12, border: '1px solid var(--accent)', borderRadius: 10, background: 'var(--card-bg)', padding: 12 }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <Gauge size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
        <strong style={{ fontSize: 'var(--fs-l)' }}>{JMETER_TITLE}</strong>
        <span style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>分阶段压测，不消耗 AI 额度；运行级参数不写回 jmeter-config.yml</span>
        <button type="button" onClick={onClose} title="收起面板" aria-label="收起 JMeter 性能测试面板"
          style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
          <X size={16} />
        </button>
      </header>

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
        <div style={{ ...PILL, display: 'inline-flex', gap: 6, marginTop: 6 }}>
          {project ? `范围 ${project.name}` : '尚未选择项目'} · 环境探测与脚本列表随后接入
        </div>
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
          <button type="button" disabled title="环境探测接入后可用"
            style={{ ...PILL, padding: '6px 12px', cursor: 'not-allowed', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
            开始压测
          </button>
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
