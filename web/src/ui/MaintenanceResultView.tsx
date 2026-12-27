/**
 * T09225 质保运维处理结果展示：置顶三要素卡片（根因分析 / 临时解决方案 / 彻底解决方案）+ 缺项提示条。
 * T09291：缺项条接入 content-warn 区块，内层三要素小卡保持 neutral，移除硬编码琥珀色。
 * 旧数据/缺项时仅提示不报错，不阻塞查看。
 */
import { AlertTriangle, SearchX, LifeBuoy, ShieldCheck, ShieldAlert } from 'lucide-react';
import { MAINTENANCE_SECTIONS, validateMaintenanceResult, type MaintenanceSectionKey } from '../util/maintenanceResult';
import { ContentBlock } from './ContentBlock';

const TONES: Record<string, { icon: typeof SearchX }> = {
  danger: { icon: SearchX },
  warn: { icon: LifeBuoy },
  success: { icon: ShieldCheck },
};

export function MaintenanceMissingBar({ markdown, onComplete }: {
  readonly markdown: string;
  readonly onComplete?: (missing: MaintenanceSectionKey[]) => void;
}) {
  const v = validateMaintenanceResult(markdown);
  if (v.ok) return null;
  return (
    <ContentBlock
      type="warn"
      role="status"
      icon={<AlertTriangle size={15} />}
      title={`处理结果缺少必填项：${v.missingLabels.join('、')}（共缺 ${v.missingLabels.length} 项）`}
      style={{ margin: '6px 0' }}
      extraAttrs={{ 'data-t09225': 'missing-bar' }}
      actions={onComplete ? (
        <button
          type="button"
          data-t09225="complete-btn"
          onClick={() => onComplete(v.missing)}
          style={{
            padding: '2px 8px', borderRadius: 5, border: '1px solid var(--mt-component-content-block-border)',
            background: 'var(--mt-semantic-bg-elevated)', color: 'var(--mt-component-content-block-fg)',
            fontSize: 'var(--fs-xs)', cursor: 'pointer', flexShrink: 0,
          }}
        >
          去补全
        </button>
      ) : undefined}
    />
  );
}

export function MaintenanceResultCards({ markdown }: { readonly markdown: string }) {
  const v = validateMaintenanceResult(markdown);
  const byKey = new Map(v.parsed.map((p) => [p.key, p]));
  const shown = MAINTENANCE_SECTIONS.filter((s) => {
    const p = byKey.get(s.key);
    return p?.hasHeading && !v.missing.includes(s.key);
  });
  if (shown.length === 0) return null;
  return (
    <div data-t09225="result-cards" style={{ display: 'grid', gap: 8, margin: '6px 0 10px' }}>
      {shown.map((s) => {
        const Icon = TONES[s.tone].icon;
        return (
          <section
            key={s.key}
            data-t09225={`card-${s.key}`}
            style={{
              border: '1px solid var(--mt-semantic-content-neutral-border)',
              borderLeft: '4px solid var(--mt-semantic-content-neutral-bar)',
              background: 'var(--mt-semantic-content-neutral-bg)',
              color: 'var(--mt-semantic-content-neutral-fg)',
              borderRadius: 8,
              padding: '8px 10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--mt-semantic-content-neutral-fg)', fontWeight: 700, fontSize: 'var(--fs-s)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, borderRadius: 6, background: 'var(--mt-semantic-content-neutral-icon-bg)', color: 'var(--mt-semantic-content-neutral-icon-fg)', flexShrink: 0 }}>
                <Icon size={15} aria-hidden="true" />
              </span>
              <span>{s.label}</span>
              <span style={{ fontSize: 'var(--fs-2xs)', fontWeight: 600, padding: '0 6px', borderRadius: 999, border: '1px solid var(--mt-semantic-content-neutral-border)', background: 'var(--mt-semantic-bg-elevated)', color: 'var(--mt-semantic-content-neutral-fg-muted)' }}>{s.badge}</span>
            </div>
            <div style={{ marginTop: 5, whiteSpace: 'pre-wrap', fontSize: 'var(--fs-s)', color: 'var(--mt-semantic-content-neutral-fg)', lineHeight: 1.6 }}>{byKey.get(s.key)?.body}</div>
          </section>
        );
      })}
    </div>
  );
}

export function MaintenanceBadge() {
  return (
    <span
      data-maintenance-badge
      title="质保运维任务 — 所属项目为质保运维类型，处理结果须包含根因分析 / 临时解决方案 / 彻底解决方案"
      aria-label="质保运维任务"
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 'var(--fs-2xs)', lineHeight: '16px',
        padding: '0 5px', borderRadius: 4,
        border: '1px solid var(--mt-semantic-content-warn-border)',
        background: 'var(--mt-semantic-content-warn-bg)',
        color: 'var(--mt-semantic-content-warn-fg)',
        whiteSpace: 'nowrap',
      }}
    >
      <ShieldAlert size={10} aria-hidden="true" />质保
    </span>
  );
}