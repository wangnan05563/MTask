import React from 'react';

/**
 * T06650（PRD §6.7 / AC-06、AC-07、AC-17）：错误码 + 可执行提示的统一展示块。
 *
 * 后端 `PERF_ERROR_SPECS` 是文案单源；本组件只做「码 → 标题」的展示兜底，
 * 不在这里另写处置步骤，避免同一错误码在结果页与实时区给出不同建议。
 */

export interface PerfErrorLike {
  code: string;
  message: string;
  hint?: string;
  stage?: string;
  title?: string;
  action?: string;
  severity?: 'error' | 'warn';
}

const FALLBACK_TITLES: Record<string, string> = {
  PERF_ENV_MISSING: '压测环境缺失',
  PERF_TARGET_UNREACHABLE: '目标不可达',
  PERF_JMX_UNSUPPORTED: '脚本含不支持的采样器',
  PERF_RATE_LIMITED: '目标限流未关闭',
  PERF_SAMPLE_LOW: '有效样本不足',
  PERF_SANDBOX_FAILED: '沙箱起服失败',
  PERF_409_RUN_BUSY: '已有压测在跑',
  PERF_IO_FAILED: '结果写入失败',
  PERF_AGGREGATE_FAILED: '聚合失败',
  PERF_RUN_STALE: '运行超时被回收',
  PERF_409_NO_REPORT: '本轮失败，不提供报告下载',
};

export function errorTitle(error: PerfErrorLike): string {
  return (error.title ?? '').trim() || FALLBACK_TITLES[error.code] || '压测失败';
}

export function errorTone(error: PerfErrorLike): { fg: string; bg: string; border: string } {
  return error.severity === 'warn'
    ? { fg: '#92400e', bg: '#fffbeb', border: '#f59e0b' }
    : { fg: '#991b1b', bg: '#fef2f2', border: '#fca5a5' };
}

export function PerfErrorNotice({ error, compact = false }: { readonly error: PerfErrorLike; readonly compact?: boolean }) {
  const tone = errorTone(error);
  return (
    <div data-t06650="perf-error" role="alert"
      style={{ marginTop: compact ? 4 : 8, border: `1px solid ${tone.border}`, background: tone.bg, color: tone.fg, borderRadius: 8, padding: compact ? '4px 7px' : '7px 9px', fontSize: 'var(--fs-xs)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <strong data-t06650="error-title">{errorTitle(error)}</strong>
        <span data-t06650="error-code" style={{ fontFamily: 'monospace', fontSize: 'var(--fs-xs)', border: `1px solid ${tone.border}`, borderRadius: 4, padding: '0 4px' }}>{error.code}</span>
        {error.stage && <span data-t06650="error-stage" style={{ color: 'var(--text-muted)' }}>阶段：{error.stage}</span>}
      </div>
      <div data-t06650="error-message" style={{ marginTop: 2 }}>{error.message}</div>
      <div data-t06650="error-hint" style={{ marginTop: 2 }}>
        <strong>可执行提示：</strong>{error.hint || '查看阶段日志定位原因；处置后重跑。'}
      </div>
      {error.action && <div data-t06650="error-action" style={{ marginTop: 2, color: 'var(--text-secondary)' }}>建议动作：{error.action}</div>}
    </div>
  );
}
