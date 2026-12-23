/**
 * T09225 质保运维处理结果展示：置顶三要素卡片（根因分析 / 临时解决方案 / 彻底解决方案）+ 缺项提示条。
 * 旧数据/缺项时仅提示不报错，不阻塞查看。
 */
import { SearchX, LifeBuoy, ShieldCheck, ShieldAlert } from 'lucide-react';
import { MAINTENANCE_SECTIONS, validateMaintenanceResult, type MaintenanceSectionKey } from '../util/maintenanceResult';

const TONES: Record<string, { color: string; bg: string; border: string }> = {
  danger: { color: '#be123c', bg: 'color-mix(in srgb, #be123c 6%, transparent)', border: 'color-mix(in srgb, #be123c 35%, transparent)' },
  warn: { color: '#b45309', bg: '#fffbeb', border: '#f59e0b' },
  success: { color: '#15803d', bg: 'color-mix(in srgb, #15803d 6%, transparent)', border: 'color-mix(in srgb, #15803d 35%, transparent)' },
};
const ICONS: Record<string, typeof SearchX> = { danger: SearchX, warn: LifeBuoy, success: ShieldCheck };

export function MaintenanceMissingBar({ markdown, onComplete }: {
  readonly markdown: string;
  readonly onComplete?: (missing: MaintenanceSectionKey[]) => void;
}) {
  const v = validateMaintenanceResult(markdown);
  if (v.ok) return null;
  return (
    <div data-t09225="missing-bar" role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '7px 10px', margin: '6px 0', borderRadius: 6, border: '1px solid #f59e0b', background: '#fffbeb', color: '#92400e', fontSize: 'var(--fs-s)' }}>
      <span>处理结果缺少必填项：{v.missingLabels.join('、')}（共缺 {v.missingLabels.length} 项）</span>
      {onComplete && (
        <button type="button" data-t09225="complete-btn" onClick={() => onComplete(v.missing)} style={{ padding: '2px 8px', borderRadius: 5, border: '1px solid #f59e0b', background: '#fff', color: '#92400e', fontSize: 'var(--fs-xs)', cursor: 'pointer', flexShrink: 0 }}>
          去补全
        </button>
      )}
    </div>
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
        const tone = TONES[s.tone];
        const Icon = ICONS[s.tone];
        return (
          <section key={s.key} data-t09225={`card-${s.key}`} style={{ border: `1px solid ${tone.border}`, borderLeft: `4px solid ${tone.color}`, background: tone.bg, borderRadius: 8, padding: '8px 10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: tone.color, fontWeight: 700, fontSize: 'var(--fs-s)' }}>
              <Icon size={15} aria-hidden="true" />
              <span>{s.label}</span>
              <span style={{ fontSize: 'var(--fs-2xs)', fontWeight: 600, padding: '0 6px', borderRadius: 999, border: `1px solid ${tone.border}`, background: 'var(--card-bg)' }}>{s.badge}</span>
            </div>
            <div style={{ marginTop: 5, whiteSpace: 'pre-wrap', fontSize: 'var(--fs-s)', color: 'var(--text)', lineHeight: 1.6 }}>{byKey.get(s.key)?.body}</div>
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
      style={{ display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 'var(--fs-2xs)', lineHeight: '16px', padding: '0 5px', borderRadius: 4, border: '1px solid #f59e0b', background: '#fffbeb', color: '#b45309', whiteSpace: 'nowrap' }}
    >
      <ShieldAlert size={10} aria-hidden="true" />质保
    </span>
  );
}