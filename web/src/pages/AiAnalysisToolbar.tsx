import type { ReactNode } from 'react';
import type { Project } from '../api/client';
import { ProjectScopePicker } from '../ui/projectScopePicker';

export type ReportPeriodKey = 'day' | 'week' | 'month';
export type ReportFormatKey = 'xlsx' | 'docx' | 'pdf' | 'pptx';

const PERIODS: readonly { key: ReportPeriodKey; label: string }[] = [
  { key: 'day', label: '日报' },
  { key: 'week', label: '周报' },
  { key: 'month', label: '月报' },
];

const FORMATS: readonly { key: ReportFormatKey; label: string }[] = [
  { key: 'xlsx', label: 'Excel (.xlsx)' },
  { key: 'docx', label: 'Word (.docx)' },
  { key: 'pdf', label: 'PDF (.pdf)' },
  { key: 'pptx', label: 'PPT (.pptx)' },
];

export interface AiAnalysisToolbarProps {
  readonly period: ReportPeriodKey;
  readonly onPeriodChange: (period: ReportPeriodKey) => void;
  readonly format: ReportFormatKey;
  readonly onFormatChange: (format: ReportFormatKey) => void;
  readonly projects: readonly Project[];
  readonly projectIds: readonly string[];
  readonly onProjectIdsChange: (ids: string[]) => void;
  readonly scopeLabel?: string;
  /** 项目列表加载/失败提示，由页面注入，工具条不重复取数 */
  readonly projectHint?: ReactNode;
}

/**
 * T06578（FR-05）：AI 分析能力 Sheet 顶部工具条。
 * 周期与范围直接绑定页面现有状态；切换周期时周期类卡片徽标随 props 实时更新。
 */
export function AiAnalysisToolbar({
  period,
  onPeriodChange,
  format,
  onFormatChange,
  projects,
  projectIds,
  onProjectIdsChange,
  scopeLabel,
  projectHint,
}: AiAnalysisToolbarProps) {
  return (
    <div className="ai-analysis-toolbar" data-ai-analysis-toolbar>
      <div className="ai-toolbar-field">
        <span className="ai-toolbar-label">报表周期</span>
        <div className="ai-toolbar-seg" role="group" aria-label="报表周期">
          {PERIODS.map((item) => (
            <button
              key={item.key}
              type="button"
              data-period={item.key}
              aria-pressed={period === item.key}
              title={`切换到${item.label}`}
              onClick={() => onPeriodChange(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="ai-toolbar-field">
        <span className="ai-toolbar-label">输出格式</span>
        <select
          aria-label="报表输出格式"
          className="ai-toolbar-select"
          value={format}
          onChange={(event) => onFormatChange(event.target.value as ReportFormatKey)}
        >
          {FORMATS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </select>
      </div>
      <div className="ai-toolbar-field ai-toolbar-scope">
        <span className="ai-toolbar-label">范围</span>
        <span className="ai-toolbar-scope-picker" title={scopeLabel ? `当前分析范围：${scopeLabel}` : '当前分析范围：全部项目'}>
          <ProjectScopePicker projects={[...projects]} value={[...projectIds]} onChange={onProjectIdsChange} />
        </span>
      </div>
      {projectHint}
    </div>
  );
}
