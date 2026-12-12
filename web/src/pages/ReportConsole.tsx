import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { parseCleanGroups, type CleanRow } from '../utils/cleanGroups'; // T00751：清洗分组解析抽为可测模块
import { cleanPrdStreamText } from '../utils/prdFence'; // T00815：控制台 PRD 实时正文去标记/解围栏
import { api, type AITool, type ReqCategory } from '../api/client';
import { MarkdownContent } from '../ui/Markdown';
import { lineDiff } from '../ui/ResultDiff';
import { useSessionState } from '../ui/session';
import { RunStatusBadge, type RunStatus } from '../ui/runStatus'; // T01038：统一运行状态徽标（动画图标 + 实时秒数 + 最终耗时）
import { Terminal, Sparkles, Plus, X, Loader2, CheckCircle2, AlertTriangle, RotateCw, RefreshCw, FileText, Download, Eye, ChevronDown, FolderInput, GitCompare, FileUp, FilePlus2, Maximize, PanelLeftOpen, OctagonX, ListChecks, Presentation, FileChartColumn, ScrollText, MessageSquare } from 'lucide-react';
import { aiImportStore } from '../stores/aiImportStore';
import { prdGenStore } from '../stores/prdGenStore'; // T00769 二轮：原始需求生成 PRD 的过程输出
import { testCaseGenStore } from '../stores/testCaseGenStore'; // T01491：从 PRD 生成测试用例的过程输出
import { kickoffPptStore } from '../stores/kickoffPptStore'; // T02109：项目启动会 PPT 的逐页装配过程输出
import { summaryPptStore } from '../stores/summaryPptStore'; // T02857：阶段性总结汇报 PPT 的逐页装配过程输出
import { codeReviewLectureStore } from '../stores/codeReviewLectureStore'; // T03301：代码评审讲稿的采集/大纲/逐节流式过程输出
import { reportStream, useReportStream } from '../reportStream'; // T00838：停止按钮需订阅周报流状态
import { resetWorkbenchArtifacts, RESET_CONFIRM_CONSOLE, CONSOLE_RESET_EVENT } from '../ui/consoleReset'; // T01042：控制台/卡片共用重置核心
import { askConfirm } from '../ui/dialogs'; // T01042 建议：重置二次确认统一走对话框（Electron 下原生 confirm 不可靠）
import { GENERIC_PROVIDER_LOGO, LOCAL_PROVIDER_LOGOS, inferProviderId } from '../ui/providerLogos';
import { ContextCapacitySelect } from '../ui/ContextCapacitySelect';
import { contextBadgeFor, contextProfileFor, selectedContextCapacity } from '../utils/modelContext';
import { AI_CATEGORY_OPTIONS, resolveCapabilityClick, type AiCapabilityKey, type AiCapabilityTrigger, type AiConsoleSnapshot } from './aiCapabilities'; // T06576/T06581：能力元数据与卡区快照

const CATEGORIES = AI_CATEGORY_OPTIONS;

/** 周期 key → 中文名：与左侧报表周期（日报/周报/月报）一一对应，供预设提示词与选项文案引用 */
const PERIOD_LABEL: Record<string, string> = { day: '日报', week: '周报', month: '月报' };

/** 报表周期取值集合（与左侧日报/周报/月报及 PERIOD_LABEL 一一对应） */
type ReportPeriod = 'day' | 'week' | 'month';

/**
 * 分析类别预设提示词（改为按所选报表周期动态拼装，使分析内容与周期强关联）：
 * 结论以 {pl}(日报/周报/月报) 为落点，小结在提示词中标注所依据周期，避免「周报」「月报」互串。
 */
function presetPrompt(key: AiCapabilityKey, periodLabel = '周期'): string {
  switch (key) {
    case 'summary': return `请根据当前任务信息，汇总本周期各项目的进展概况、完成情况与重点待办，输出为一则清晰的${periodLabel}要点（Markdown）。`;
    case 'risk': return `请基于当前任务信息（${periodLabel}），分析可能存在的风险、阻塞与积压问题，并按严重程度排序，给出简短说明（Markdown）。`;
    case 'suggestion': return `请基于当前任务信息（${periodLabel}），给出下一个周期的改进建议、优先级安排与资源投入建议（Markdown）。`;
    case 'lessons': return `请基于当前任务的「处理结果」与 AI 摘要（${periodLabel}），提炼本周期可复用的经验教训：按问题类型归纳根因与解法、识别成功实践与踩坑点，输出为准 QA/经验教训知识文档（Markdown，含「经验」「教训」「可复用方法」分节）。`;
    case 'generalize': return `请筛选当前${periodLabel}任务中属于「优化/改进」类型的任务（尤其含处理结果或 AI 摘要的），提炼其诉求与方案为不绑定具体项目的通用需求：归纳共性、剥离项目特有细节，识别具备跨项目复用价值的优秀功能与优化点，输出为通用需求清单（Markdown，含「需求标题」「适用场景」「实现要点」「复用价值」）。`;
    case 'clean': return [
      '请基于随附的「已完成任务」数据做数据清洗：仅在同一项目内识别语义重复或高度相似的任务（含措辞不同但目标相同的同类改写）。要求：',
      '1. 先输出一个 ```json 代码块，内容为数组，每元素形如 {"project":"项目名","keep":"保留的代表任务号","merge":["被合并任务号"],"reason":"判定重复的理由"}；',
      '2. 只在同一个项目内合并，跨项目的相似任务一律不要合并；同一目标的多步迭代（同一功能的不同阶段）可合并为一组，保留更完整的那条作为代表；',
      '3. 无法确定重复时不要勉强成组，宁缺毋滥；keep 必须是组内真实存在的任务号；',
      '4. 分组 JSON 之后，再用 Markdown 简要说明：共发现多少组、涉及多少条任务、合并后预计减少多少条，以及各组的一句话理由。',
    ].join('\n');
    default: return '';
  }
}

interface AnalysisTask {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly category: AiCapabilityKey;
  /** 发起时捕获的周期：周期类预设据此让后端注入该周期的真实数据（自定义问答不附加以保持纯对话） */
  readonly period?: ReportPeriod;
  status: 'busy' | 'done' | 'error';
  answer: string;
  error: string;
  /** T00839：本次发起的本地时间戳（ms），供 busy tab 展示实时耗时；轮询刷新不覆盖 */
  readonly startAt?: number;
  /** T06586：任务收敛为终态的本地/后端更新时间，供能力卡派生「N 分钟前完成」 */
  readonly endAt?: number;
}

/** T02213：一次对比任务的创建入参（失败时连同它一起登记，供「重试」原样复跑） */
interface CompareJob {
  readonly title: string;
  readonly body: Record<string, unknown>;
  readonly prompt: string;
  readonly category: AnalysisTask['category'];
  readonly period?: ReportPeriod;
  /** 仅失败登记时有值：展示给用户的失败原因 */
  readonly reason?: string;
}

/** 内置「AI 周报」tab 固定 id：始终存在，内容由父级传入的 SSE 流式状态驱动 */
const REPORT_TAB = '__report__';

/** 任务标题：自定义输入保留完整问题（过长再截断），预设分类取分类名（找不到分类时退回 key） */
function analysisTitle(category: AnalysisTask['category'], customText: string): string {
  if (category === 'custom') {
    const compact = customText.replace(/\s+/g, ' ').trim();
    return `自定义：${compact.length > 40 ? `${compact.slice(0, 40)}…` : compact}`;
  }
  return CATEGORIES.find((c) => c.key === category)?.label ?? category;
}

/** 周期口径：自定义问答与数据清洗不附带周期（后端按全量已完成任务取数） */
function periodForCategory(category: AnalysisTask['category'], period?: ReportPeriod): ReportPeriod | undefined {
  if (category === 'custom' || category === 'clean') return undefined;
  return period;
}

/** 组装创建 job 的请求体：周期类预设附带周期与项目范围，工具总是按当前选择附带 */
function buildJobBody(p: {
  readonly title: string;
  readonly prompt: string;
  readonly category: AnalysisTask['category'];
  readonly period?: ReportPeriod;
  readonly projectIds: readonly string[];
  readonly toolId: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = { title: p.title, prompt: p.prompt, category: p.category };
  // 周期类预设（非自定义）附带当前周期，后端据此聚合真实任务数据注入；自定义问答不附带以保持纯对话
  if (p.period) body.period = p.period;
  // T02165：周期类分析附带项目范围（空数组=全部项目，与改造前一致）。范围由后端写入 job 行，
  // 「重新分析」沿用同一范围，不必担心切页后前端状态丢失导致复跑口径变化
  if (p.period && p.projectIds.length > 0) body.projectIds = p.projectIds;
  if (p.toolId) body.toolId = p.toolId;
  return body;
}

/** 勾选的对比模型 → 一个同 prompt 的对比任务；跳过当前工具与已不存在的工具 */
function compareJobFor(toolIdOfCompare: string, ctx: {
  readonly title: string;
  readonly body: Record<string, unknown>;
  readonly prompt: string;
  readonly category: AnalysisTask['category'];
  readonly period?: ReportPeriod;
  readonly tools: readonly AITool[];
  readonly toolId: string;
}): CompareJob | null {
  if (toolIdOfCompare === ctx.toolId) return null;
  const ctool = ctx.tools.find((x) => x.id === toolIdOfCompare);
  if (!ctool) return null;
  const jobTitle = `${ctx.title}【对比·${ctool.name}】`;
  return { title: jobTitle, body: { ...ctx.body, title: jobTitle, toolId: toolIdOfCompare }, prompt: ctx.prompt, category: ctx.category, period: ctx.period };
}

/** T00569 三轮：内置「AI 项目计划导入」tab 固定 id——导入执行日志统一在此滚动输出（与周报/分析并列） */
const AI_IMPORT_TAB = '__aiimport__';

/** T00769 二轮：内置「原始需求生成 PRD」tab 固定 id——此前该卡片只写模块级 store、控制台无订阅，表现即「右侧控制台无任何输出」 */
const PRD_GEN_TAB = '__prdgen__';

/** T01491：内置「从 PRD 生成测试用例」tab 固定 id（仿 PRD_GEN_TAB）——生成阶段日志 + 流式正文在此实时滚动 */
const TEST_CASE_GEN_TAB = '__testcasegen__';

/** T02109（PRD FR-1.4）：内置「启动会 PPT 生成」tab 固定 id——逐页装配 stage 事件在此实时滚动 */
const KICKOFF_PPT_TAB = '__kickoffppt__';

/** T02857（PRD-阶段性项目总结汇报PPT FR-1.4）：内置「阶段性项目总结汇报 PPT」tab 固定 id */
const SUMMARY_PPT_TAB = '__summaryppt__';

/** T03301：内置「代码评审讲稿生成」tab 固定 id——该卡片只写模块级 store、控制台未订阅，表现即「运行中控制台无日志」 */
const REVIEW_LECTURE_TAB = '__reviewlecture__';

/**
 * AI 控制台模型选择器：收拢态与展开项都只显示「厂商 logo + 模型名」，
 * 不展示厂商全称与工具类型；无匹配厂商时统一用中性 AI 徽标兜底。
 */
function ConsoleModelLogo({ tool, size = 14 }: { readonly tool: AITool; readonly size?: number }) {
  const provider = inferProviderId({ name: tool.name, endpoint: tool.endpoint, model: tool.model ?? '' });
  const src = (provider ? LOCAL_PROVIDER_LOGOS[provider] : undefined) ?? GENERIC_PROVIDER_LOGO;
  return (
    <img
      data-ai-console="model-vendor-logo"
      src={src}
      alt=""
      width={size}
      height={size}
      referrerPolicy="no-referrer"
      style={{ width: size, height: size, flex: `0 0 ${size}px`, objectFit: 'contain' }}
    />
  );
}

function modelName(tool: AITool): string {
  return tool.model?.trim() || '未配模型';
}

function ToolSelect({
  tools,
  toolId,
  onChange,
  onContextChange,
  unavailableReason = '',
}: {
  readonly tools: AITool[];
  readonly toolId: string;
  readonly onChange: (id: string) => void;
  /** T06088：就地切换所选模型的上下文容量并立即持久化 */
  readonly onContextChange?: (toolId: string, capacity: string) => void;
  /** T03176（D-14）：空列表时区分「未配置」与「配了但不可用」 */
  readonly unavailableReason?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const selected = tools.find((t) => t.id === toolId) ?? null;
  const selectedBadge = selected ? contextBadgeFor(selected) : null;
  const selectedProfile = selected ? contextProfileFor(selected) : null;

  // 收拢态文案与完整提示：先判断是否配置了可用工具，再区分是否已选中，避免用嵌套三元表达三重分支
  let label = '选择工具';
  let title = '选择 AI 工具';
  if (tools.length === 0) {
    label = '未配置工具';
    title = '未配置可用工具';
  } else if (selected) {
    label = modelName(selected);
    title = `当前模型：${label}${selectedBadge ? ` · 上下文 ${selectedBadge.label}` : ''}`;
  }

  // 展开时点击外部关闭（文档级事件委托 + 容器包含性判断）
  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [open]);

  return (
    <div ref={wrapRef} data-ai-console-model-select="1" style={{ position: 'relative', flex: '0 1 300px', minWidth: 240 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <button
        onClick={() => setOpen((o) => !o)}
        title={title}
        aria-label={selected ? `AI 工具：${label}` : 'AI 工具：选择用于分析的工具'}
        className="mt-dropdown-bare"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 8px', flex: '1 1 auto', minWidth: 0,
          border: '1px solid var(--border-strong)', borderRadius: 6, fontSize: 'var(--fs-s)', cursor: 'pointer',
          background: 'var(--card-bg)', color: 'var(--text)',
        }}
      >
        {selected ? <ConsoleModelLogo tool={selected} /> : <img src={GENERIC_PROVIDER_LOGO} alt="" width={14} height={14} style={{ width: 14, height: 14, flex: '0 0 14px', objectFit: 'contain', opacity: 0.6 }} />}
        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' }}>
          {selected ? label : (tools.length === 0 ? label : '选择工具')}
        </span>
        {selectedBadge && !selectedProfile && (
          <span
            data-t06088="context-capacity-badge"
            title={selectedBadge.title}
            style={{
              flexShrink: 0, padding: '0 4px', borderRadius: 4, fontSize: 'var(--fs-xs)',
              color: selectedBadge.configured ? 'var(--accent)' : 'var(--text-muted)',
              border: '1px solid var(--border)', background: 'var(--surface-2)',
            }}
          >
            {selectedBadge.label}
          </span>
        )}
        <ChevronDown size={12} style={{ flex: '0 0 auto' }} />
      </button>
      {selected && selectedProfile && (
        <ContextCapacitySelect
          profile={selectedProfile}
          value={selectedContextCapacity(selected)}
          label="上下文容量"
          disabled={!onContextChange}
          onChange={(capacity) => onContextChange?.(selected.id, capacity)}
        />
      )}
      </div>
      {open && (
        <div
          role="listbox"
          aria-label="AI 模型列表"
          style={{
            position: 'absolute', top: '100%', left: 0, marginTop: 4, zIndex: 30,
            background: 'var(--card-bg)', border: '1px solid var(--border-strong)', borderRadius: 6,
            boxShadow: '0 6px 20px rgba(0,0,0,0.12)', minWidth: 230, maxHeight: 240, overflowY: 'auto',
          }}
        >
          {tools.length === 0 && <div style={{ padding: 8, fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>{unavailableReason ? `（不可用：${unavailableReason}）` : '（未配置可用工具）'}</div>}
          {tools.map((t) => {
            const badge = contextBadgeFor(t);
            return (
              <button
                key={t.id}
                role="option"
                aria-selected={t.id === toolId}
                data-ai-console-model-option={t.id}
                title={`模型：${modelName(t)}${badge ? ` · 上下文 ${badge.label}` : ''}`}
                onClick={() => { onChange(t.id); setOpen(false); }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 7, width: '100%', textAlign: 'left', padding: '6px 8px', border: 'none',
                  background: t.id === toolId ? 'var(--surface-2)' : 'transparent', color: 'var(--text)', fontSize: 'var(--fs-s)', cursor: 'pointer',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface-2)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = t.id === toolId ? 'var(--surface-2)' : 'transparent'; }}
              >
                <ConsoleModelLogo tool={t} />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{modelName(t)}</span>
                {badge && (
                  <span
                    data-t06088="context-capacity-badge"
                    title={badge.title}
                    style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}
                  >
                    {badge.label}
                  </span>
                )}
                {t.id === toolId && <span style={{ color: 'var(--accent)', fontSize: 'var(--fs-xs)' }}>当前</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * T00652 数据清洗弹窗：列出 AI 判定的重复分组，勾选确认后合并（保留代表任务、把关键信息并入其处理结果）
 * 并归档被合并任务。归档可逆（归档菜单可还原），故此处不做二次危险确认，仅展示影响条数。
 */
function CleanModal({
  rows,
  onPatch,
  cleanMsg,
  cleanError,
  cleaning,
  cleanDone,
  onClean,
  onClose,
}: {
  readonly rows: CleanRow[];
  readonly onPatch: (i: number, patch: Partial<CleanRow>) => void;
  readonly cleanMsg: string;
  readonly cleanError: string;
  readonly cleaning: boolean;
  readonly cleanDone: boolean;
  readonly onClean: () => void;
  readonly onClose: () => void;
}) {
  const picked = rows.filter((r) => r.include);
  const archiveCount = picked.reduce((n, r) => n + r.merge.length, 0);
  // T06596（FR-07/AC-21）：弹窗焦点陷阱、Esc/遮罩关闭与关闭后焦点归还触发按钮
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const cleaningRef = useRef(cleaning);
  cleaningRef.current = cleaning;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    previousFocusRef.current = previous instanceof HTMLElement ? previous : null;
    panelRef.current?.focus();

    const focusables = (): HTMLElement[] => {
      const panel = panelRef.current;
      if (!panel) return [];
      return Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      )).filter((el) => el.getAttribute('aria-hidden') !== 'true');
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (cleaningRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panelRef.current?.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panelRef.current?.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && panelRef.current && !panelRef.current.contains(event.target)) {
        focusables()[0]?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn);
      previousFocusRef.current?.focus();
    };
  }, []);
  return (
    <div data-t06582="clean-modal" role="dialog" aria-modal="true" aria-label="数据清洗 — 合并重复任务" style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      {/* 遮罩层由原生 button 承担「点空白关闭」（清洗中禁用），弹窗内的关闭按钮仍是主要入口；
          面板是它的后续兄弟且 relative 定位，天然叠在遮罩之上，无需再阻断事件冒泡 */}
      <button type="button" aria-label="关闭清洗弹窗" disabled={cleaning} onClick={onClose} tabIndex={-1}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', margin: 0, padding: 0, border: 'none', background: 'transparent' }} />
      <div
        ref={panelRef}
        tabIndex={-1}
        data-t06596="clean-modal-panel"
        style={{ position: 'relative', background: 'var(--card-bg)', borderRadius: 8, width: 'min(680px, 92vw)', display: 'flex', flexDirection: 'column', boxShadow: '0 8px 30px rgba(0,0,0,0.18)', outline: 'none' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 14px', borderBottom: '1px solid var(--border)', fontSize: 'var(--fs-m)', fontWeight: 600 }}>
          <Sparkles size={14} style={{ color: 'var(--accent)' }} /> 数据清洗 — 合并重复任务
          <span style={{ flex: 1 }} />
          <button
            onClick={onClose}
            disabled={cleaning}
            title="关闭 — 取消本次清洗"
            aria-label="关闭清洗弹窗"
            style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer', background: 'transparent', border: 'none', color: 'var(--text)' }}
          >
            <X size={15} />
          </button>
        </div>
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 'var(--fs-s)', flex: 1, overflowY: 'auto', minHeight: 0 }}>
          {rows.length === 0 ? (
            <div style={{ color: 'var(--text-muted)' }}>
              未从 AI 结论中解析到可执行的合并分组（需要含 keep 与非空 merge 的 JSON 数组）。可重跑分析，或改用自定义提问让模型严格按格式输出。
            </div>
          ) : (
            rows.map((row, i) => (
              <div key={row.id} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 3 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="checkbox" checked={row.include} aria-label={`勾选第 ${i + 1} 组`}
                    onChange={(e) => onPatch(i, { include: e.target.checked })} />
                  <span style={{ fontWeight: 600 }}>保留 {row.keep}</span>
                  {row.project && <span style={{ color: 'var(--text-muted)' }}>（{row.project}）</span>}
                  <span style={{ flex: 1 }} />
                  <span style={{ color: 'var(--text-muted)' }}>归档 {row.merge.length} 条</span>
                </div>
                <div style={{ color: 'var(--text-secondary)' }}>合并归档：{row.merge.join('、')}</div>
                {row.reason && <div style={{ color: 'var(--text-muted)' }}>理由：{row.reason}</div>}
              </div>
            ))
          )}
          {cleanMsg && <div style={{ color: 'var(--success)' }}>✓ {cleanMsg}</div>}
          {cleanError && <div style={{ color: 'var(--danger)' }}>{cleanError}</div>}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid var(--border)' }}>
          <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            共 {rows.length} 组，已选 {picked.length} 组（将归档 {archiveCount} 条重复任务，可在归档菜单还原）
          </span>
          <button
            onClick={onClose}
            disabled={cleaning}
            title="取消 — 放弃本次清洗"
            aria-label="取消清洗"
            style={{ padding: '5px 12px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)' }}
          >
            取消
          </button>
          <button
            onClick={onClean}
            disabled={cleaning || cleanDone || picked.length === 0}
            title={cleanDone ? '本次清洗已执行' : '确认合并 — 归档被合并任务并把关键信息并入代表任务'}
            aria-label="确认合并"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 12px', borderRadius: 6, cursor: 'pointer', border: 'none', background: 'var(--accent)', color: 'var(--accent-text)' }}
          >
            {cleaning && <Loader2 size={12} className="mconsole-loader" />}
            确认合并
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 右侧 AI 控制台：受控组件，AI 工具列表/选中项由父级（ReportPage）统一持有。
 * 参考 18_comparePakage 的 AI 分析栏实现：普通手动分析采用「并行多任务 tab」模型，
 * 每次「开始分析」生成一个独立任务 tab，各请求互不阻塞并行执行；内置「AI 周报」tab
 * 承载父级传进的 SSE 流式生成（阶段日志 + 实时洞察）。选中任务的内容在下方滚动窗口展示，
 * 底部右下角提供「打开预览」「下载」两个操作按钮。
 */
/**
 * 把「提炼通用需求」清单按 Markdown 二级以上标题切分为若干条 {title, content}。
 * generalize 预设的输出以“需求标题/适用场景/实现要点/复用价值”分节组织；若清单不含任何标题分节，
 * 则整份退回为单条（title 取首个非空行），保证手动分组在任何输出形态下都可用。
 */
function parseAnswerItems(md: string): { title: string; content: string }[] {
  const lines = md.split('\n');
  const items: { title: string; content: string }[] = [];
  let cur: { title: string; body: string[] } | null = null;
  for (const line of lines) {
    const m = /^\s*(#{2,4})\s+(.+?)\s*$/.exec(line);
    if (m) {
      if (cur) items.push({ title: cur.title, content: cur.body.join('\n').trim() });
      cur = { title: m[2].trim(), body: [] };
    } else if (cur) {
      cur.body.push(line);
    }
  }
  if (cur) items.push({ title: cur.title, content: cur.body.join('\n').trim() });
  if (items.some((i) => i.title) && items.some((i) => i.content)) return items.filter((i) => i.title && i.content);
  // 无有效标题分节：整份作为单条转存，标题取首个非空行兜底
  const first = lines.find((l) => l.trim()) ?? '通用需求清单';
  return [{ title: first.replace(/^\s*#+\s*/, '').slice(0, 40), content: md }];
}

/** T00652 数据清洗：AI 结论中的一个合并分组（keep=保留的代表任务号，merge=被判定重复、将归档的任务号） */


/**
 * 解析 AI 结论中的「合并分组」。
 * ① 快路径：整段含合法 JSON 数组 → 直接使用；
 * ② 回退：逐对象扫描（兼容**数组元素间缺逗号**、NDJSON、夹杂说明文本、尾部截断）——
 *    T00652 修复：模型输出常缺元素间逗号，原实现整体 parse 失败后静默返回空数组，
 *    导致「控制台有结论、点击执行清洗弹窗却无数据」。
 */


/** 后端持久化任务行 → 前端任务快照：字段一一对应，仅做空值归一（answer/error 为 null 时置空串） */
function rowToTask(r: {
  id: string;
  title: string;
  prompt: string;
  category: string;
  period: string | null;
  status: 'busy' | 'done' | 'error';
  answer: string | null;
  error: string | null;
  created_at?: string;
  updated_at?: string;
}): AnalysisTask {
  const created = r.created_at ? Date.parse(r.created_at) : Number.NaN;
  const updated = r.updated_at ? Date.parse(r.updated_at) : Number.NaN;
  return {
    id: r.id,
    title: r.title,
    prompt: r.prompt,
    category: r.category as AnalysisTask['category'],
    period: r.period ? (r.period as ReportPeriod) : undefined,
    status: r.status,
    answer: r.answer ?? '',
    error: r.error ?? '',
    startAt: Number.isFinite(created) ? created : undefined,
    endAt: r.status !== 'busy' && Number.isFinite(updated) ? updated : undefined,
  };
}

/** T06856（PRD §12 P2）：同一能力两次运行的结果快照（localStorage，按 category 保留最近 2 条）。 */
interface ResultSnapshot { readonly answer: string; readonly at: number }
const RESULT_HISTORY_KEY = 'mtask.report.caps.resultHistory';
function readResultHistory(): Record<string, ResultSnapshot[]> {
  try {
    const raw = localStorage.getItem(RESULT_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed as Record<string, ResultSnapshot[]> : {};
  } catch { return {}; }
}

/** 是否正在生成内容（AI 周报流式或手动任务进行中）：驱动结果区自动滚动 */
function isLive(onReportTab: boolean, streaming: boolean, streamText: string, activeTask: AnalysisTask | null): boolean {
  if (onReportTab) return streaming || (streamText?.length ?? 0) > 0;
  return activeTask?.status === 'busy';
}

/** 周期 key → 中文名（未选周期时返回 undefined，供预设提示词与选项文案引用） */
function periodLabelOf(period?: ReportPeriod): string | undefined {
  return period ? PERIOD_LABEL[period] : undefined;
}

/** T00839：运行耗时短格式——45s / 1m05s / 2h03m，供运行 tab 紧凑展示「已运行」 */
function fmtElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (m < 60) return rs ? `${m}m${String(rs).padStart(2, '0')}s` : `${m}m`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

/** 已运行时长短文案——无起始时间返回空串，供各 tab title 拼接「已运行 xx」 */
function startedElapsedText(startedAt: number | undefined): string {
  if (startedAt == null) return '';
  return fmtElapsed(Date.now() - startedAt);
}

/** T01038：运行状态徽标三态——运行中优先，结束后有最终耗时判成功，否则空闲 */
function runStatus(busy: boolean, finalElapsed: number | undefined): 'running' | 'success' | 'idle' {
  if (busy) return 'running';
  if (finalElapsed == null) return 'idle';
  return 'success';
}

/** 手动任务 tab 悬停文案：运行中展示实时耗时，结束态展示完成/失败 */
function taskTabTitle(t: AnalysisTask): string {
  if (t.status === 'busy') {
    return `${t.title} · 运行中 · 已运行 ${startedElapsedText(t.startAt)}（切换卡片不中断，返回即恢复）`;
  }
  return `${t.title} · ${t.status === 'done' ? '已完成' : '失败'}`;
}

/** tab 按钮配色单源（选中态）：强调底+强调字；与未选中态同口径，由调用点按选中与否取用 */
function selectedTabTone(): { background: string; color: string } {
  return { background: 'var(--accent)', color: 'var(--accent-text)' };
}

/** tab 按钮配色单源（未选中态）：卡片底+主文本（各 tab 按钮同一口径） */
function unselectedTabTone(): { background: string; color: string } {
  return { background: 'var(--card-bg)', color: 'var(--text)' };
}

/**
 * 控制台 tab 按钮（模块级展示组件）：六个内置 tab 的样式、选中态与状态徽标只在这里写一遍，
 * 各 tab 只负责「何时出现 + 文案」（S3776：tab 栏不再堆叠条件与内联标记）。
 */
function ConsoleTabButton({ onClick, title, ariaLabel, active, maxWidth, icon, label, status, startedAt, finalElapsed }: {
  readonly onClick: () => void;
  readonly title: string;
  readonly ariaLabel: string;
  readonly active: boolean;
  readonly maxWidth: number;
  readonly icon: ReactNode;
  readonly label: ReactNode;
  readonly status: RunStatus;
  readonly startedAt?: number;
  readonly finalElapsed?: number;
}) {
  return (
    <button
      className="console-tab-btn"
      onClick={onClick}
      title={title}
      aria-label={ariaLabel}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-xs)', padding: '3px 8px', borderRadius: 6, cursor: 'pointer',
        border: '1px solid var(--border-strong)', ...(active ? selectedTabTone() : unselectedTabTone()), maxWidth,
      }}
    >
      {icon}
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      {/* T01038：运行中显示统一动画图标 + 实时秒数；结束后保留最终耗时 */}
      <RunStatusBadge status={status} startedAt={startedAt} finalElapsed={finalElapsed} size={10} showLabel={false} />
    </button>
  );
}

/** T00839：轮询重建快照时保留上一次的本地发起时间（startAt），使耗时全程连续、不随刷新重置 */
function mergeJobSnapshots(prev: AnalysisTask[], jobs: Parameters<typeof rowToTask>[0][]): AnalysisTask[] {
  return jobs.map((rj) => {
    const old = prev.find((p) => p.id === rj.id);
    const t = rowToTask(rj);
    return {
      ...t,
      startAt: old?.startAt ?? t.startAt,
      // 终态时间优先沿用首次观测值；从 busy 首次收敛时用当前时间兜底，避免后端无 updated_at
      endAt: t.status === 'busy'
        ? undefined
        : (old?.endAt ?? t.endAt ?? (old?.status === 'busy' ? Date.now() : undefined)),
    };
  });
}

/** 手动分组表格行：id 为列表内稳定唯一键（避免用数组索引作 React key） */
interface SaveRow {
  id: string;
  title: string;
  content: string;
  include: boolean;
}

/** 手动模式的目标分类选择：加载中 / 无分类 / 正常三态；label 通过 htmlFor 与 select 关联 */
function CategoryPicker({
  loading,
  cats,
  value,
  onChange,
}: {
  readonly loading: boolean;
  readonly cats: ReqCategory[];
  readonly value: string;
  readonly onChange: (id: string) => void;
}) {
  let control: React.ReactNode;
  if (loading) {
    control = (
      <div style={{ color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Loader2 size={12} className="mconsole-loader" /> 加载分类…
      </div>
    );
  } else if (cats.length === 0) {
    control = <div style={{ color: 'var(--danger)' }}>暂无分类，请先在「通用需求」菜单新建分类。</div>;
  } else {
    control = (
      <select
        id="rpt-save-category"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ flex: 1, padding: 6, borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)', fontSize: 'var(--fs-s)' }}
      >
        {cats.map((c) => <option key={c.id} value={c.id}>{c.name}（{c.reqCount ?? 0}）</option>)}
      </select>
    );
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <label htmlFor="rpt-save-category" style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>目标分类：</label>
      {control}
    </div>
  );
}

/** 「转存到通用需求」弹窗：AI 智能分组 / 手动分组两模式；手动模式为可交互条目表格 */
function SaveReqModal({
  saveMode,
  onSaveModeChange,
  saveLoading,
  reqCats,
  saveCategoryId,
  onCategoryChange,
  saveRows,
  onPatchRow,
  saveMsg,
  saveError,
  saving,
  saveDone,
  onSave,
  onClose,
}: {
  readonly saveMode: 'ai' | 'manual';
  readonly onSaveModeChange: (mode: 'ai' | 'manual') => void;
  readonly saveLoading: boolean;
  readonly reqCats: ReqCategory[];
  readonly saveCategoryId: string;
  readonly onCategoryChange: (id: string) => void;
  readonly saveRows: SaveRow[];
  readonly onPatchRow: (i: number, patch: Partial<SaveRow>) => void;
  readonly saveMsg: string;
  readonly saveError: string;
  readonly saving: boolean;
  readonly saveDone: boolean;
  readonly onSave: () => void;
  readonly onClose: () => void;
}) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      {/* 遮罩层由原生 button 承担「点空白关闭」（保存中禁用），键盘聚焦同样可关；面板叠在其上，无需阻断冒泡 */}
      <button type="button" aria-label="关闭转存弹窗" disabled={saving} onClick={onClose}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', margin: 0, padding: 0, border: 'none', background: 'transparent' }} />
      <div
        style={{ position: 'relative', background: 'var(--card-bg)', borderRadius: 8, width: 'min(640px, 92vw)', maxHeight: '88vh', display: 'flex', flexDirection: 'column', boxShadow: '0 8px 30px rgba(0,0,0,0.18)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 14px', borderBottom: '1px solid var(--border)', fontSize: 'var(--fs-m)', fontWeight: 600 }}>
          <FolderInput size={14} style={{ color: 'var(--accent)' }} /> 转存到通用需求
          <span style={{ flex: 1 }} />
          <button
            onClick={onClose}
            disabled={saving}
            title="关闭 — 取消转存"
            aria-label="关闭转存弹窗"
            style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer', background: 'transparent', border: 'none', color: 'var(--text)' }}
          >
            <X size={15} />
          </button>
        </div>
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 'var(--fs-s)', flex: 1, overflowY: 'auto', minHeight: 0 }}>
          {/* 分组模式选择 */}
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              onClick={() => onSaveModeChange('ai')}
              style={{ flex: '40%', padding: '6px 0', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: saveMode === 'ai' ? 'var(--accent)' : 'var(--card-bg)', color: saveMode === 'ai' ? 'var(--accent-text)' : 'var(--text)' }}
              title="AI 智能分组 — 由 AI 自动把清单拆成多条并归入最贴切分类"
            >
              AI 智能分组
            </button>
            <button
              onClick={() => onSaveModeChange('manual')}
              style={{ flex: '60%', padding: '6px 0', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: saveMode === 'manual' ? 'var(--accent)' : 'var(--card-bg)', color: saveMode === 'manual' ? 'var(--accent-text)' : 'var(--text)' }}
              title="手动分组 — 选择目标分类，把清单按标题分节批量写入"
            >
              手动分组
            </button>
          </div>
          {saveMode === 'ai' ? (
            <div style={{ color: 'var(--text-secondary)', lineHeight: 1.6 }}>
              由 AI 解析当前清单，抽取其中的通用需求，为每条自动归入最贴切分类（必要时自动新建分类），批量写入「通用需求」菜单。需使用当前已选 AI 工具。内容重复的条目会被自动跳过。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <CategoryPicker loading={saveLoading} cats={reqCats} value={saveCategoryId} onChange={onCategoryChange} />
              {/* T00437：可交互条目表格——勾选控制是否转存，标题/内容可在线编辑 */}
              {saveRows.map((row, i) => (
                <div key={row.id} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input type="checkbox" checked={row.include} aria-label={`勾选第 ${i + 1} 条`}
                      onChange={(e) => onPatchRow(i, { include: e.target.checked })} />
                    <input value={row.title} aria-label={`第 ${i + 1} 条标题`}
                      onChange={(e) => onPatchRow(i, { title: e.target.value })}
                      style={{ flex: 1, padding: '3px 6px', borderRadius: 4, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)', fontSize: 'var(--fs-s)', fontWeight: 600 }} />
                  </div>
                  <textarea value={row.content} rows={3} aria-label={`第 ${i + 1} 条内容`}
                    onChange={(e) => onPatchRow(i, { content: e.target.value })}
                    style={{ width: '100%', boxSizing: 'border-box', padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', resize: 'vertical' }} />
                </div>
              ))}
              <div style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-xs)' }}>
                勾选要转存的条目（共 {saveRows.filter((r) => r.include).length}/{saveRows.length} 条）；内容重复的条目转存时会被自动跳过。
              </div>
            </div>
          )}
          {saveMsg && <div style={{ color: 'var(--success)' }}>✓ {saveMsg}</div>}
          {saveError && <div style={{ color: 'var(--danger)' }}>{saveError}</div>}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, padding: '10px 14px', borderTop: '1px solid var(--border)' }}>
          <button
            onClick={onClose}
            disabled={saving}
            title="取消 — 放弃本次转存"
            aria-label="取消转存"
            style={{ padding: '5px 12px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)' }}
          >
            取消
          </button>
          <button
            onClick={onSave}
            disabled={saving || saveDone || (saveMode === 'manual' && (!saveCategoryId || reqCats.length === 0))}
            title={saveDone ? '已转存完成' : '确认转存 — 写入通用需求菜单'}
            aria-label="确认转存"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 12px', borderRadius: 6, cursor: 'pointer', border: 'none', background: 'var(--accent)', color: 'var(--accent-text)' }}
          >
            {saving && <Loader2 size={12} className="mconsole-loader" />}
            确认转存
          </button>
        </div>
      </div>
    </div>
  );
}

export function ReportConsole({
  tools,
  toolId,
  onToolIdChange,
  onToolContextChange,
  period,
  projectIds = [],
  scopeLabel = '',
  streaming = false,
  logs = [],
  streamText = '',
  onCollapse,
  collapsed = false,
  unavailableReason = '',
  trigger = null,
  onSnapshot,
}: {
  readonly tools: AITool[];
  readonly toolId: string;
  readonly onToolIdChange: (id: string) => void;
  /** T06581：左侧能力卡点击意图；控制台负责查 busy/已完成、复用 tab 或新建 job */
  readonly trigger?: AiCapabilityTrigger | null;
  /** T06581/T06586：任务快照回传卡区，卡区只用元数据派生五态，不自行轮询 */
  readonly onSnapshot?: (snapshot: AiConsoleSnapshot) => void;
  /** T06088：在模型选择旁切换上下文容量并立即持久化 */
  readonly onToolContextChange?: (toolId: string, capacity: string) => void;
  /** 当前分析周期；周期类预设（汇总/风险/建议）据此附带周期让后端注入真实数据 */
  readonly period?: ReportPeriod;
  /** T02165：页面顶部勾选的项目范围（空=全部项目），随 job 落库供后端按范围取数 */
  readonly projectIds?: string[];
  /** T02165：范围的可读摘要（如「项目A + 项目B」），仅用于控制台回显 */
  readonly scopeLabel?: string;
  /** T03176（D-14）：AI 不可用的具体原因（未配置/全停用/未填模型/配置不符）——开始按钮与工具选择的禁用文案据此说清 */
  readonly unavailableReason?: string;
  readonly streaming?: boolean;
  readonly logs?: string[];
  readonly streamText?: string;
  /** T00816：控制台窗格全屏切换回调（触发后由父级隐藏另一侧，实现本窗格全屏） */
  readonly onCollapse?: () => void;
  /** T00816：是否处于全屏态（父级传入，决定按钮图标与呼吸动画） */
  readonly collapsed?: boolean;
}) {
  // 分析选项与自定义问题改为会话级持久化（useSessionState）：切换页面返回保留输入选择
  const [category, setCategory] = useSessionState<AiCapabilityKey>('rptconsole.category', 'summary');
  const [custom, setCustom] = useSessionState('rptconsole.custom', '');
  // T06583：底部输入区默认收起一行；点 custom 卡或折叠条后展开 3 行并聚焦
  const [customOpen, setCustomOpen] = useState(false);
  const customInputRef = useRef<HTMLTextAreaElement>(null);
  // 并行任务与聚焦 tab 为内存态：与参考实现的 in-memory 模型一致，避免大量分析结果写入 sessionStorage 触发配额告警
  const [tasks, setTasks] = useState<AnalysisTask[]>([]);
  const [activeId, setActiveId] = useState<string>(REPORT_TAB);
  // T06856（PRD §12 P2）：结果对比——记录每次完成结果，供同一能力与上次运行做行级 diff
  const [resultHistory, setResultHistory] = useState<Record<string, ResultSnapshot[]>>(() => readResultHistory());
  const [diffOpen, setDiffOpen] = useState(false);
  useEffect(() => {
    let next = resultHistory;
    let changed = false;
    for (const t of tasks) {
      if (t.status !== 'done' || !t.answer || t.title.includes('【对比·')) continue;
      const list = next[t.category] ?? [];
      if (list[0]?.answer === t.answer) continue;
      next = { ...next, [t.category]: [{ answer: t.answer, at: t.endAt ?? Date.now() }, ...list].slice(0, 2) };
      changed = true;
    }
    if (!changed) return;
    setResultHistory(next);
    try { localStorage.setItem(RESULT_HISTORY_KEY, JSON.stringify(next)); } catch { /* 配额不足时仅内存保留 */ }
  }, [tasks, resultHistory]);
  // 切换结果 tab 时收起对比，避免把 A 卡的 diff 带到 B 卡
  useEffect(() => { setDiffOpen(false); }, [activeId]);
  // T06581/T06592：能力卡点击的防重窗口 + 已消费 nonce（StrictMode 双跑 effect 也只会入队一次）
  const pendingCapabilityRef = useRef<Set<AiCapabilityKey>>(new Set());
  const lastCapabilityNonceRef = useRef(0);
  // 「打开预览」临时正文与开关：全屏遮罩，仅承载当前聚焦任务的 Markdown 结论
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewMd, setPreviewMd] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);
  // T05816：输出流默认跟随最新内容；用户主动向上滚动阅读历史时暂停跟随，避免每来一个 chunk 就被拽回底部。
  const followRef = useRef(true);
  const [autoFollow, setAutoFollow] = useState(true);
  // 「转存到通用需求」弹窗状态：打开时懒加载 req 分类，支持 AI 智能分组 / 手动选分组两种模式
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveMode, setSaveMode] = useState<'ai' | 'manual'>('ai');
  const [reqCats, setReqCats] = useState<ReqCategory[]>([]);
  const [saveLoading, setSaveLoading] = useState(false);
  const [saveCategoryId, setSaveCategoryId] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  // T02157：AI 报表 tab 名 / 状态文案 / 下载文件名随所选周期联动。
  // 修复前这些位置一律写死「AI 周报」，选「月报」点生成后全程仍显示周报——与后端提示词串台属同一类口吻问题。
  const aiReportLabel = `AI ${periodLabelOf(period) ?? '周报'}`;
  const [saveError, setSaveError] = useState('');
  // T00443 / PRD AI-6：多模型对比模式——勾选的对比模型与主模型并行运行同一分析，结果 tab 并列对比
  const [compareMode, setCompareMode] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  // T00437：手动模式的可交互条目表格（标题/内容可编辑、勾选控制是否转存）与「本次已转存」标记
  const [saveRows, setSaveRows] = useState<SaveRow[]>([]);
  const [saveDone, setSaveDone] = useState(false);
  // T00652：数据清洗弹窗状态（AI 判定重复分组 → 勾选确认 → 合并并归档）
  const [cleanOpen, setCleanOpen] = useState(false);
  const [cleanRows, setCleanRows] = useState<CleanRow[]>([]);
  const [cleanMsg, setCleanMsg] = useState('');
  const [cleanError, setCleanError] = useState('');
  const [cleaning, setCleaning] = useState(false);
  const [cleanDone, setCleanDone] = useState(false);

  // T00569 三轮：AI 项目计划导入——模块级 store 订阅（切页保持，日志统一在本控制台 tab 输出）
  const aiSnap = useSyncExternalStore(aiImportStore.subscribe, aiImportStore.getSnapshot);
  const onAiImportTab = activeId === AI_IMPORT_TAB;
  // T00769 二轮：订阅 PRD 生成 store（流式正文 + 阶段日志在此滚动，修复「右侧控制台无任何输出」）
  const prdSnap = useSyncExternalStore(prdGenStore.subscribe, prdGenStore.get);
  const onPrdGenTab = activeId === PRD_GEN_TAB;
  // T01491：订阅测试用例生成 store（流式正文 + 阶段日志在此滚动，与 PRD 生成链路同构）
  const tcSnap = useSyncExternalStore(testCaseGenStore.subscribe, testCaseGenStore.get);
  const onTestCaseGenTab = activeId === TEST_CASE_GEN_TAB;
  // T02109：订阅启动会 PPT store（逐页装配 stage 在此滚动）
  const kfSnap = useSyncExternalStore(kickoffPptStore.subscribe, kickoffPptStore.get);
  const onKickoffPptTab = activeId === KICKOFF_PPT_TAB;
  // T02857：订阅总结汇报 PPT store（逐页 stage 在此滚动）
  const sumSnap = useSyncExternalStore(summaryPptStore.subscribe, summaryPptStore.get);
  const onSummaryPptTab = activeId === SUMMARY_PPT_TAB;
  // T03301：订阅代码评审讲稿 store（采集 / 大纲 / 逐节流式的 stage 在此滚动）
  const lecSnap = useSyncExternalStore(codeReviewLectureStore.subscribe, codeReviewLectureStore.get);
  const onReviewLectureTab = activeId === REVIEW_LECTURE_TAB;
  const activeTask = tasks.find((t) => t.id === activeId) ?? null;
  // T06585（FR-04）：操作栏只读 chip 回显当前聚焦任务的能力；没有聚焦任务时显示「待命」。
  const chipLabel = activeTask ? (CATEGORIES.find((c) => c.key === activeTask.category)?.label ?? activeTask.category) : '待命';
  const onReportTab = activeId === REPORT_TAB;
  const runningCount = tasks.filter((t) => t.status === 'busy').length;
  const noTool = !toolId;
  const customInvalid = category === 'custom' && !custom.trim();

  // T00838：停止按钮订阅各运行态（周报流 / PRD 流 / AI 导入 / 手动 job），据此判断可用与逐项停止
  const report = useReportStream();
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState('');
  // 轻量 toast：本面板无全局 flash，就近以底部 transient 文本反馈结果/失败
  const flash = (m: string) => { setNotice(m); globalThis.setTimeout(() => setNotice(''), 3000); };
  // T02213：对比任务创建失败的登记簿。此前吞异常后只是「少一个结果 tab」，
  // 用户会以为是该模型没答上来；失败需点名到模型并给重试入口。
  const [compareFailed, setCompareFailed] = useState<CompareJob[]>([]);
  const canStop = report.streaming || prdSnap.streaming || tcSnap.streaming || kfSnap.streaming || sumSnap.streaming || lecSnap.streaming || aiSnap.busy || runningCount > 0;

  // T00839：1s 心跳触发重渲染，使运行中 tab 的「已运行 xx」实时增长（store 变更不会带动计时刷新）
  const [, bumpClock] = useReducer((c: number) => c + 1, 0);
  useEffect(() => {
    const t = globalThis.setInterval(() => bumpClock(), 1000);
    return () => globalThis.clearInterval(t);
  }, []);

  const stopAll = useCallback(async () => {
    if (stopping) return; // busy 防御：进行中再置 loading，避免重复点击并发
    setStopping(true);
    try {
      // 1) 运行中的手动分析 job：调后端 stop 真实中止并清理记录，幂等
      const busy = tasks.filter((t) => t.status === 'busy');
      await Promise.allSettled(busy.map((t) => api.post(`/console-jobs/${t.id}/stop`)));
      // 本地移除对应 tab（后端记录已删）
      if (busy.length > 0) setTasks((prev) => prev.filter((t) => t.status !== 'busy'));
      // 2) PRD 生成流：abort SSE + 清 store
      if (prdSnap.streaming) prdGenStore.abort();
      // 2b) T01491：测试用例生成流：abort SSE + 清 store
      if (tcSnap.streaming) testCaseGenStore.abort();
      // 2c) T02109：启动会 PPT 逐页装配流：abort SSE（后端随 signal 结束装配）
      if (kfSnap.streaming) kickoffPptStore.abort();
      // 2d) T02857：阶段性总结汇报 PPT 逐页装配流：abort SSE（后端随 signal 结束装配）
      if (sumSnap.streaming) summaryPptStore.abort();
      // 2e) T03301：讲稿流优先「只掐流不清产物」——已生成的节要留着才能「从第 n 节继续」，与卡片内停止同口径
      if (lecSnap.streaming) codeReviewLectureStore.stop();
      // 3) T03185（UX-07②）：PRD 解析请求已挂 AbortSignal——先真中断（取消句柄在模块级 store，
      //    面板切页卸载后照样掐得掉），不再只是清 store 让后端白跑一轮。
      //    中断成功时保留 store 状态：解析侧会自己写「已取消」日志并退出忙态，清掉反而把原因抹平。
      if (aiSnap.busy && !aiImportStore.cancelByUser()) aiImportStore.reset();
      // 4) 周报生成流：abort SSE + 清 store
      if (report.streaming) reportStream.abort();
      flash('已停止并清理相关产物');
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      setStopping(false);
    }
  }, [stopping, tasks, prdSnap.streaming, tcSnap.streaming, kfSnap.streaming, sumSnap.streaming, lecSnap.streaming, aiSnap.busy, report.streaming]);

  // 阶段日志没有天然 id，按「内容 + 同内容出现序号」派生稳定 key：
  // 追加式日志的前缀条目 key 不变，避免用数组索引作 key 在重排时错误复用 DOM
  const logItems = useMemo(() => {
    const seen = new Map<string, number>();
    return logs.map((log) => {
      const n = (seen.get(log) ?? 0) + 1;
      seen.set(log, n);
      return { id: n > 1 ? `${log}#${n}` : log, log };
    });
  }, [logs]);

  // T00569 三轮：AI 导入首次产生日志时自动切到该 tab（保证执行过程可见）
  const aiLogCount = aiSnap.logs.length;
  const prevAiLogCount = useRef(0);
  useEffect(() => {
    if (aiLogCount > 0 && prevAiLogCount.current === 0) setActiveId(AI_IMPORT_TAB);
    prevAiLogCount.current = aiLogCount;
  }, [aiLogCount]);

  // T00769 二轮：PRD 生成首次产生日志时自动切到该 tab（与 AI 导入同款可见性保障）
  const prdLogCount = prdSnap.logs.length;
  const prevPrdLogCount = useRef(0);
  useEffect(() => {
    if (prdLogCount > 0 && prevPrdLogCount.current === 0) setActiveId(PRD_GEN_TAB);
    prevPrdLogCount.current = prdLogCount;
  }, [prdLogCount]);

  // T01491：测试用例生成一开始输出阶段日志就自动切到该 tab（与 PRD 生成同款机制，仅首次日志出现时切）
  const tcLogCount = tcSnap.logs.length;
  const prevTcLogCount = useRef(0);
  useEffect(() => {
    if (tcLogCount > 0 && prevTcLogCount.current === 0) setActiveId(TEST_CASE_GEN_TAB);
    prevTcLogCount.current = tcLogCount;
  }, [tcLogCount]);

  // T02109：启动会 PPT 逐页装配一开始输出 stage 日志就自动切到该 tab（同款机制）
  const kfLogCount = kfSnap.logs.length;
  const prevKfLogCount = useRef(0);
  useEffect(() => {
    if (kfLogCount > 0 && prevKfLogCount.current === 0) setActiveId(KICKOFF_PPT_TAB);
    prevKfLogCount.current = kfLogCount;
  }, [kfLogCount]);

  // T02857：总结汇报 PPT 逐页装配一开始输出 stage 日志就自动切到该 tab（同款机制）
  const sumLogCount = sumSnap.logs.length;
  const prevSumLogCount = useRef(0);
  useEffect(() => {
    if (sumLogCount > 0 && prevSumLogCount.current === 0) setActiveId(SUMMARY_PPT_TAB);
    prevSumLogCount.current = sumLogCount;
  }, [sumLogCount]);

  // T03301：讲稿一开始输出阶段日志就自动切到该 tab（同款机制）——此前卡片会写 store 但控制台无 tab，用户看到的是「无任何输出」
  const lecLogCount = lecSnap.logs.length;
  const prevLecLogCount = useRef(0);
  useEffect(() => {
    if (lecLogCount > 0 && prevLecLogCount.current === 0) setActiveId(REVIEW_LECTURE_TAB);
    prevLecLogCount.current = lecLogCount;
  }, [lecLogCount]);

  // 正在生成（AI 周报流式或手动任务进行中）时随内容滚到底部，保证流式输出始终跟随最新内容
  const live = isLive(onReportTab, streaming, streamText, activeTask) || onAiImportTab || onPrdGenTab || onTestCaseGenTab || onKickoffPptTab || onSummaryPptTab || onReviewLectureTab;
  // T05816：新一轮输出开始即恢复跟随；滚动事件里再按「是否贴底」动态暂停/恢复。
  useEffect(() => {
    if (!live) return;
    followRef.current = true;
    setAutoFollow(true);
  }, [live]);
  useEffect(() => {
    if (live && followRef.current) bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
  }, [live, streamText, streamsLen(activeTask), prdSnap.streamText, prdSnap.logs.length, tcSnap.streamText, tcSnap.logs.length, kfSnap.logs.length, sumSnap.logs.length, lecSnap.logs.length]);

  /** T05816：贴底判定——离底部 24px 内视为跟随；用户向上滚读历史即暂停自动跟随。 */
  function handleBodyScroll() {
    const el = bodyRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
    followRef.current = atBottom;
    setAutoFollow(atBottom);
  }

  /** T05816：「回到底部」——恢复跟随并立即贴底，不改变当前生成任务。 */
  function jumpToBottom() {
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    followRef.current = true;
    setAutoFollow(true);
  }

  // 统一按 id 局部更新任务字段，避免在并发更新中因闭包持有旧 tasks 而互相覆盖
  const updateTask = useCallback((id: string, patch: Partial<AnalysisTask>) => {
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  /** T06583：展开自定义提问输入区并聚焦；只改 UI 状态，不发请求。 */
  function focusCustomComposer() {
    setCategory('custom');
    setCustomOpen(true);
    requestAnimationFrame(() => {
      const input = customInputRef.current;
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    });
  }

  // 后端持久化任务快照：任务存服务器，本地 tasks 仅作为「已展示的 job 快照」。
  // 切换/刷新页面后运行中的任务后端照常继续，挂载时重新拉取即可恢复
  const refreshJobs = useCallback(async () => {
    try {
      const jobs = await api.get<Parameters<typeof rowToTask>[0][]>('/console-jobs');
      // T00839：轮询重建快照时保留上一次的本地发起时间（startAt），使耗时全程连续、不随刷新重置
      setTasks((prev) => mergeJobSnapshots(prev, jobs));
    } catch {
      // 后端暂不可用：静默，等待下次轮询再试，不打断既有展示
    }
  }, []);

  // 挂载即恢复全部任务；此后每 2s 轮询一次，让运行中任务的 status/answer/error 实时收敛为完成态。
  // 组件卸载会取消本定时器，但任务已在后端持久化并继续运行——这正是「切页不中断」的落点
  useEffect(() => {
    void refreshJobs();
    const timer = setInterval(() => void refreshJobs(), 2000);
    return () => clearInterval(timer);
  }, [refreshJobs]);

  /** T02213：创建单个对比任务。成功即并入任务列表并撤销该条失败登记；
   *  失败不再吞成「少一个 tab」，而是带原因登记，底部条给出模型名与重试入口。 */
  async function createCompareJob(job: CompareJob): Promise<void> {
    try {
      const cr = await api.post<{ id: string }>('/console-jobs', job.body);
      setTasks((prev) => [...prev, {
        id: cr.id, title: job.title, prompt: job.prompt, category: job.category, period: job.period,
        status: 'busy', answer: '', error: '', startAt: Date.now(),
      }]);
      setCompareFailed((prev) => prev.filter((x) => x.title !== job.title));
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      setCompareFailed((prev) => [...prev.filter((x) => x.title !== job.title), { ...job, reason }]);
    }
  }

  /** T02213：重试全部失败的对比任务（先清空登记，成功者自然不再回来） */
  function retryFailedCompares() {
    const pending = compareFailed;
    setCompareFailed([]);
    for (const job of pending) void createCompareJob(job);
  }

  /** 新建一个并行分析任务：创建持久化 job 并聚焦它。发起时固化 prompt 与周期，供「重新分析」复用。
   *  T06581：支持卡区覆盖 category；非 custom 同类 busy 时只聚焦已有 tab，不重复建 job。 */
  async function newAnalysis(override?: { key: AiCapabilityKey; text?: string }) {
    const cat = override?.key ?? category;
    const customText = cat === 'custom' ? (override?.text ?? custom).trim() : '';
    if (cat === 'custom' && !customText) {
      flash('请先输入自定义问题');
      return;
    }
    if (cat !== 'custom') {
      const busy = tasks.filter((t) => t.category === cat && t.status === 'busy').at(-1);
      if (busy) {
        setActiveId(busy.id);
        flash(`「${CATEGORIES.find((c) => c.key === cat)?.label ?? cat}」正在分析中`);
        return;
      }
      if (pendingCapabilityRef.current.has(cat)) return;
    }
    setCategory(cat);
    pendingCapabilityRef.current.add(cat);
    const user = cat === 'custom' ? customText : presetPrompt(cat, periodLabel);
    // T00652：数据清洗不依赖报表周期，后端改按「全量已完成任务」注入数据，故不附带 period
    const per = periodForCategory(cat, period);
    const title = analysisTitle(cat, user);
    const body = buildJobBody({ title, prompt: user, category: cat, period: per, projectIds, toolId });
    try {
      // 后端受理即创建 busy job 并后台异步运行；本地仅持有其 id 作为展示快照
      const r = await api.post<{ id: string }>('/console-jobs', body);
      const task: AnalysisTask = { id: r.id, title, prompt: user, category: cat, period: per, status: 'busy', answer: '', error: '', startAt: Date.now() }; // T00839：记录发起时间以展示耗时
      setTasks((prev) => [...prev, task]);
      setActiveId(r.id);
      if (cat === 'custom') setCustom(''); // T06583/AC-12：发送成功后清空输入，卡片由快照进入 busy
      // T00443 / PRD AI-6：对比模式——为每个勾选的对比模型创建同 prompt 任务并行运行（结果 tab 并列对比）
      for (const ct of compareIds) {
        const job = compareJobFor(ct, { title, body, prompt: user, category: cat, period: per, tools, toolId });
        if (job) void createCompareJob(job);
      }
    } catch (e) {
      // 创建失败（如后端未就绪）：不写入本地视图，避免出现无后端实体的假任务，等待用户重试
      // T02213：同函数的主任务失败此前也是全静默——补一句可读原因（重试入口就是再次点「分析」）
      flash(`分析任务创建失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      pendingCapabilityRef.current.delete(cat);
    }
  }

  /** 重新分析某任务：后端将该 job 复位并异步重跑（复用其固化 prompt 与周期） */
  async function restart(id: string) {
    // 先把本地重置为 busy 即时反馈，最终结果由轮询收敛
    updateTask(id, { status: 'busy', answer: '', error: '', startAt: Date.now(), endAt: undefined }); // T00839/T06586：重跑视为新一次运行，重置耗时与终态时间
    setActiveId(id);
    try {
      await api.post(`/console-jobs/${id}/restart`, { toolId });
    } catch {
      // 重跑受理失败：本地保持 busy 交由后端兜底，不做回滚以免闪跳
    }
  }

  /** 关闭某任务 tab：若关的是当前聚焦则激活邻居（优先前一个，否则后一个），没有其它任务则回到 AI 周报 tab */
  function closeTask(id: string) {
    const idx = tasks.findIndex((t) => t.id === id);
    setTasks((prev) => prev.filter((t) => t.id !== id));
    if (activeId === id) {
      const prevT = idx > 0 ? tasks[idx - 1] : tasks[idx + 1];
      setActiveId(prevT ? prevT.id : REPORT_TAB);
    }
    void api.del(`/console-jobs/${id}`).catch(() => { /* 删除失败：本地先移除，残留由下次轮询/重置兜底 */ });
  }

  /** T06581（FR-02）：消费左侧能力卡点击——busy 复用并提示，已完成打开最近结果，失败重试，否则新建。
   *  nonce 单调消费，保证同一 key 连点与 StrictMode effect 双跑都只处理一次。 */
  useEffect(() => {
    if (!trigger || trigger.nonce <= lastCapabilityNonceRef.current) return;
    lastCapabilityNonceRef.current = trigger.nonce;
    const key = trigger.key;
    // custom 的展开/聚焦在 T06583 接线；clean 的确认弹窗在 T06582 接线
    if (key === 'custom') {
      // T06856（PRD §12 P3）：自定义能力模板直接带 prompt 发起，不再要求用户二次输入
      if (trigger.text?.trim()) {
        void newAnalysis({ key: 'custom', text: trigger.text });
        return;
      }
      focusCustomComposer();
      return;
    }
    const action = resolveCapabilityClick(tasks, key);
    if (action.kind === 'focus') {
      setActiveId(action.taskId);
      if (action.busy) flash(`「${CATEGORIES.find((c) => c.key === key)?.label ?? key}」正在分析中`);
      return;
    }
    if (action.kind === 'retry') {
      void restart(action.taskId);
      return;
    }
    void newAnalysis({ key });
  }, [trigger, tasks, newAnalysis, restart]);

  /** T06581：把控制台任务快照回传卡区；只传元数据字段，不复制 answer/prompt 大文本 */
  useEffect(() => {
    onSnapshot?.({
      tasks: tasks.map((t) => ({
        id: t.id,
        title: t.title,
        category: t.category,
        status: t.status,
        startAt: t.startAt,
        endAt: t.endAt,
      })),
      activeTaskId: activeId,
      chipCategory: activeTask?.category ?? null,
      cleanConfirmTaskId: cleanOpen && activeTask?.category === 'clean' ? activeTask.id : '',
    });
  }, [tasks, activeId, activeTask, onSnapshot, cleanOpen]);


  const [resetting, setResetting] = useState(false);
  async function resetConsole() {
    if (resetting) return;
    if (!await askConfirm(RESET_CONFIRM_CONSOLE)) return;
    setResetting(true);
    const r = await resetWorkbenchArtifacts();
    setResetting(false);
    if (!r.ok) flash(`重置失败：${r.error ?? '未知错误'}（本地状态已清理，可再次重置兜底）`);
  }

  // T01042：监听重置广播（控制台自身按钮与工作台卡片侧入口共用）——同步重置本地 state
  useEffect(() => {
    const onReset = () => {
      setTasks([]);
      setActiveId(REPORT_TAB);
      setCategory('summary');
      setCustom('');
    };
    globalThis.addEventListener(CONSOLE_RESET_EVENT, onReset);
    return () => globalThis.removeEventListener(CONSOLE_RESET_EVENT, onReset);
  }, [setCategory, setCustom]);

  /** 对比模型勾选切换：已选则移除，未选则追加 */
  function toggleCompareModel(id: string) {
    setCompareIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  /** 更新手动分组表格中的某一行：仅替换目标行，保持其余行对象引用不变 */
  function patchSaveRow(i: number, patch: Partial<SaveRow>) {
    setSaveRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  }

  /** 打开预览：全屏遮罩渲染当前聚焦内容（AI 周报流式正文或手动任务结论） */
  function openPreview() {
    const md = onReportTab ? streamText : activeTask?.answer;
    if (!md) return;
    setPreviewMd(md);
    setPreviewOpen(true);
  }

  /** 下载当前聚焦内容为 .md 文件（本地 Blob，不经后端） */
  function downloadActive() {
    const md = onReportTab ? streamText : activeTask?.answer;
    if (!md) return;
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const name = onReportTab ? aiReportLabel.replaceAll(/\s/g, '') : (activeTask?.title || 'analysis');
    const a = document.createElement('a');
    a.href = url;
    // 非法文件名字符按字符集合逐个替换为下划线（replaceAll 支持全局正则，等价于原 replace 写法）
    a.download = `mtask-ai-${name.replaceAll(/[\\/:*?"<>|]/g, '_')}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** 打开「转存到通用需求」弹窗：懒加载 req 分类（每次打开重拉保证分类新鲜）；
   *  同时预解析清单条目供手动模式的可交互表格使用（T00437） */
  async function openSave() {
    if (!activeTask?.answer) return;
    setSaveOpen(true);
    setSaveMode('ai');
    setSaveMsg('');
    setSaveError('');
    setSaving(false);
    setSaveDone(false);
    setSaveLoading(true);
    setSaveRows(parseAnswerItems(activeTask.answer).map((it, i) => ({ ...it, id: `rpt-row-${i}`, include: true })));
    try {
      const cats = await api.get<ReqCategory[]>('/req-categories');
      setReqCats(cats);
      setSaveCategoryId((cur) => (cats.some((c) => c.id === cur) ? cur : (cats[0]?.id ?? '')));
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaveLoading(false);
    }
  }

  /** 提交转存：AI 模式走后端智能分组解析+归类；手动模式提交表格中勾选的条目（可编辑标题/内容）。
   *  成功后短暂展示结果并自动关闭弹窗（T00434：防重复点击二次转存）；后端按内容指纹跳过重复条目（T00435）。 */
  async function doSave() {
    if (!activeTask?.answer || saving || saveDone) return;
    setSaving(true);
    setSaveMsg('');
    setSaveError('');
    try {
      let r: { ok: boolean; count: number; skipped?: string[]; error?: string };
      if (saveMode === 'ai') {
        r = await api.post<{ ok: boolean; count: number; skipped?: string[]; error?: string }>('/ai/generalize-to-req', { mode: 'ai', toolId, answer: activeTask.answer });
      } else {
        if (!saveCategoryId) {
          setSaveError('请先选择目标分类');
          setSaving(false);
          return;
        }
        const items = saveRows.filter((row) => row.include && row.title.trim());
        if (items.length === 0) {
          setSaveError('请至少勾选一条要转存的条目');
          setSaving(false);
          return;
        }
        r = await api.post<{ ok: boolean; count: number; skipped?: string[]; error?: string }>('/ai/generalize-to-req', { mode: 'manual', categoryId: saveCategoryId, items });
      }
      if (r.ok) {
        const skipN = r.skipped?.length ?? 0;
        const dupHint = skipN > 0 ? `，跳过重复 ${skipN} 条` : '';
        setSaveMsg(`已转存 ${r.count} 条通用需求${dupHint}到「通用需求」菜单`);
        setSaveDone(true);
        // T00434：成功后延迟自动关闭（留出结果可见时间），杜绝未关弹窗导致的重复点击二次转存
        setTimeout(() => setSaveOpen(false), 1500);
      } else {
        setSaveError(r.error ?? '转存失败');
      }
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  /** T00652：打开「数据清洗」弹窗——解析 AI 结论中的合并分组，供勾选确认后执行 */
  function openClean() {
    if (!activeTask?.answer) return;
    setCleanRows(parseCleanGroups(activeTask.answer));
    setCleanOpen(true);
    setCleanMsg('');
    setCleanError('');
    setCleaning(false);
    setCleanDone(false);
  }

  /** T00652：更新清洗分组某一行（仅勾选状态需要变更） */
  function patchCleanRow(i: number, patch: Partial<CleanRow>) {
    setCleanRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  }

  /**
   * T06597（AC-20）：合并/归档仍调用既有 `/ai/clean-tasks`，勾选与合并策略保持 T00652 原实现；
   * 本页只承载清洗结果的展示、确认与焦点管理，不在前端复制或改写后端清洗逻辑。
   * T00652：提交数据清洗——按勾选分组调用 /ai/clean-tasks 合并并归档。
   * 后端写入走 TaskService.update（合并内容）+ ArchiveService.archive（归档，可还原），前端仅展示结果计数。
   */
  async function doClean() {
    const picked = cleanRows.filter((r) => r.include);
    if (picked.length === 0) {
      setCleanError('请至少勾选一个合并分组');
      return;
    }
    setCleaning(true);
    setCleanMsg('');
    setCleanError('');
    try {
      const r = await api.post<{ ok: boolean; merged: number; archived: number; missing?: string[] }>('/ai/clean-tasks', {
        groups: picked.map(({ keep, merge, reason }) => ({ keep, merge, reason })),
      });
      const skipHint = r.missing?.length ? `，${r.missing.length} 个任务号未匹配已跳过` : '';
      setCleanMsg(`已合并 ${r.merged} 组，归档重复任务 ${r.archived} 条${skipHint}`);
      setCleanDone(true);
      // 成功后延迟自动关闭，留出结果可见时间（与转存需求弹窗一致）
      setTimeout(() => setCleanOpen(false), 2000);
    } catch (e) {
      setCleanError(e instanceof Error ? e.message : String(e));
    } finally {
      setCleaning(false);
    }
  }

  function statusIcon(s: AnalysisTask['status']) {
    switch (s) {
      case 'busy': return <Loader2 size={12} className="mconsole-loader" />;
      case 'done': return <CheckCircle2 size={12} style={{ color: 'var(--accent)' }} />;
      default: return <AlertTriangle size={12} style={{ color: 'var(--danger)' }} />;
    }
  }

  /** 结果区内容：AI 周报流或聚焦任务按 tab 分支渲染（各 tab 正文单独成函数，各自计认知复杂度，避免一处超阈值） */
  function renderBody() {
    // T00769 二轮：原始需求生成 PRD tab——阶段日志 + 正文增量实时滚动（修复「右侧控制台无任何输出」）
    if (onPrdGenTab) return renderPrdGenBody();
    // T01491：从 PRD 生成测试用例 tab——阶段日志 + 流式协议正文实时滚动（仿 PRD_GEN_TAB）
    if (onTestCaseGenTab) return renderTestCaseGenBody();
    // T02109（PRD FR-1.4）：启动会 PPT tab——逐页装配 stage 日志 + 产物摘要（仿 TEST_CASE_GEN_TAB，无流式正文只有分页进度）
    if (onKickoffPptTab) return renderKickoffPptBody();
    // T02857（PRD FR-1.4）：阶段性总结汇报 PPT tab——逐页装配 stage 日志 + 产物摘要（同款结构）
    if (onSummaryPptTab) return renderSummaryPptBody();
    // T03301：代码评审讲稿 tab——采集/大纲/逐节流式 stage 日志 + 产物摘要
    if (onReviewLectureTab) return renderReviewLectureBody();
    // T00569 三轮：AI 项目计划导入 tab——控制台式滚动输出执行日志（与导入面板深度整合）
    if (onAiImportTab) return renderAiImportBody();
    if (onReportTab) return renderReportBody();
    if (!activeTask) return null;
    return renderFocusTaskBody(activeTask);
  }

  function renderPrdGenBody() {
    return (
      <div>
        <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <FilePlus2 size={13} style={{ color: 'var(--accent)' }} /> 原始需求生成 PRD
          {prdSnap.streaming && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', fontWeight: 400 }}>生成中…</span>}
          {prdSnap.result && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 400 }}>PRD {prdSnap.result.prdMd.length} 字符 / 待确认问题 {prdSnap.result.issues.length} 条</span>}
        </div>
        {prdSnap.logs.map((l, i) => (
          <div key={`${l}-${i}`} style={{ fontSize: 'var(--fs-xs)', color: /⚠|失败|错误/.test(l) ? 'var(--warn)' : 'var(--text-secondary)', padding: '2px 0', fontFamily: 'monospace' }}>• {l}</div>
        ))}
        {!!prdSnap.streamText && (
          <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed var(--border)' }}>
            <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, marginBottom: 4 }}>PRD 正文（实时）</div>
            <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text)' }}>
              <MarkdownContent content={cleanPrdStreamText(prdSnap.streamText)} />
            </div>
          </div>
        )}
        {!prdSnap.streaming && prdSnap.result && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', marginTop: 6 }}>✓ 生成完成 —— 请在左侧交互表格填写问题结论后录入 PRD 管理视图。</div>
        )}
      </div>
    );
  }

  function renderTestCaseGenBody() {
    return (
      <div>
        <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <ListChecks size={13} style={{ color: 'var(--accent)' }} /> 从 PRD 生成测试用例
          {tcSnap.streaming && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', fontWeight: 400 }}>生成中…</span>}
          {tcSnap.result && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 400 }}>
              需求 {tcSnap.result.requirements.length} 条 / 用例 {tcSnap.result.cases.length} 条 / 覆盖 {tcSnap.result.coverage.rate}%{tcSnap.result.truncated ? ' · ⚠ 本轮可能被截断' : ''}
            </span>
          )}
        </div>
        {tcSnap.logs.map((l, i) => (
          <div key={`${l}-${i}`} style={{ fontSize: 'var(--fs-xs)', color: /⚠|warn|失败|错误/i.test(l) ? 'var(--warn)' : 'var(--text-secondary)', padding: '2px 0', fontFamily: 'monospace' }}>• {l}</div>
        ))}
        {!!tcSnap.streamText && (
          <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed var(--border)' }}>
            <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, marginBottom: 4 }}>生成输出（实时·协议原文）</div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'monospace', maxHeight: 260, overflowY: 'auto' }}>{tcSnap.streamText}</div>
          </div>
        )}
        {!tcSnap.streaming && tcSnap.result && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', marginTop: 6 }}>✓ 生成完成 —— 请在左侧「从 PRD 生成测试用例」卡片草稿视图勾选确认后导入。</div>
        )}
      </div>
    );
  }

  function renderKickoffPptBody() {
    return (
      <div>
        <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <Presentation size={13} style={{ color: 'var(--accent)' }} /> 启动会 PPT 生成
          {kfSnap.streaming && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', fontWeight: 400 }}>生成中…</span>}
          {kfSnap.result && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 400 }}>
              {kfSnap.result.pageCount} 页 · {kfSnap.result.fileName}
              {kfSnap.result.warnings.length > 0 ? ` · ⚠ 降级 ${kfSnap.result.warnings.length} 处` : ''}
            </span>
          )}
        </div>
        {kfSnap.logs.map((l, i) => (
          <div key={`${l}-${i}`} style={{ fontSize: 'var(--fs-xs)', color: /⚠|失败|错误/.test(l) ? 'var(--warn)' : 'var(--text-secondary)', padding: '2px 0', fontFamily: 'monospace' }}>• {l}</div>
        ))}
        {!kfSnap.streaming && kfSnap.result && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', marginTop: 6 }}>✓ 生成完成 —— 请在左侧「启动会 PPT 生成」卡片点击下载（文件名为服务端校验值）。</div>
        )}
      </div>
    );
  }

  function renderSummaryPptBody() {
    return (
      <div>
        <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <FileChartColumn size={13} style={{ color: 'var(--accent)' }} /> 阶段总结 PPT 生成
          {sumSnap.streaming && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', fontWeight: 400 }}>生成中…</span>}
          {sumSnap.result && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 400 }}>
              {sumSnap.result.pageCount} 页 · {sumSnap.result.fileName}
              {sumSnap.result.warnings.length > 0 ? ` · ⚠ 降级 ${sumSnap.result.warnings.length} 处` : ''}
            </span>
          )}
        </div>
        {sumSnap.logs.map((l, i) => (
          <div key={`${l}-${i}`} style={{ fontSize: 'var(--fs-xs)', color: /⚠|失败|错误/.test(l) ? 'var(--warn)' : 'var(--text-secondary)', padding: '2px 0', fontFamily: 'monospace' }}>• {l}</div>
        ))}
        {!sumSnap.streaming && sumSnap.result && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', marginTop: 6 }}>✓ 生成完成 —— 请在左侧「阶段总结 PPT 生成」卡片点击下载（文件名为服务端校验值）。</div>
        )}
      </div>
    );
  }

  function renderReviewLectureBody() {
    const r = lecSnap.result;
    const okCount = r ? r.sections.filter((s) => s.ok).length : 0;
    return (
      <div>
        <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
          <ScrollText size={13} style={{ color: 'var(--accent)' }} /> 代码评审讲稿生成
          {lecSnap.streaming && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', fontWeight: 400 }}>生成中…</span>}
          {lecSnap.streaming && lecSnap.stage && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 400 }}>当前阶段：{lecSnap.stage.phase} · {lecSnap.stage.progress}%</span>
          )}
          {r && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 400 }}>
              {okCount}/{r.sections.length} 节 · 锚点 {r.stats.anchors} 个{r.stats.anchorIssues > 0 ? ` · ⚠ 落点存疑 ${r.stats.anchorIssues} 处` : ''}
              {r.warnings.length > 0 ? ` · 降级 ${r.warnings.length} 处` : ''}
            </span>
          )}
        </div>
        {lecSnap.logs.length === 0
          ? <span style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>在「代码评审讲稿生成」卡片点「采集变更 / 生成讲稿」后，采集、大纲与逐节流式过程将在此逐行输出。</span>
          : lecSnap.logs.map((l, i) => (
            <div key={`${l}-${i}`} style={{ fontSize: 'var(--fs-xs)', color: /⚠|失败|错误|降级/.test(l) ? 'var(--warn)' : 'var(--text-secondary)', padding: '2px 0', fontFamily: 'monospace' }}>• {l}</div>
          ))}
        {!lecSnap.streaming && r && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', marginTop: 6 }}>✓ 生成完成 —— 请在左侧「代码评审讲稿生成」卡片查看逐节正文/标记，或直接导出。</div>
        )}
      </div>
    );
  }

  function renderAiImportBody() {
    const lv = logLevelColor;
    return (
      <div>
        <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <FileUp size={13} style={{ color: 'var(--accent)' }} /> {aiImportStore.label()}
          {aiSnap.busy && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', fontWeight: 400 }}>执行中…</span>}
          {aiSnap.fileName && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 400 }}>{aiSnap.fileName}</span>}
          {aiSnap.rows.length > 0 && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 400 }}>草稿 {aiSnap.rows.length} 条</span>}
          {aiSnap.lastSaved > 0 && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--success, var(--accent))', fontWeight: 400 }}>最近保存 {aiSnap.lastSaved} 条</span>}
        </div>
        {aiSnap.logs.length === 0
          ? <span style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>在「AI 工作台」展开「AI 项目计划导入」卡片并选择文件后，解析与入库过程将在此逐行滚动输出。</span>
          : aiSnap.logs.map((l, i) => (
            <div key={`${l.t}-${i}`} style={{ fontSize: 'var(--fs-xs)', color: lv(l.level), padding: '2px 0', fontFamily: 'monospace' }}>
              [{l.t}] {l.msg}
            </div>
          ))}
      </div>
    );
  }

  function renderReportBody() {
    const hasStream = streaming || logs.length > 0 || !!streamText;
    if (!hasStream) {
      return <span style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>选择分析内容后点击「开始分析」，AI 结果会在下方以 Markdown 展示；点击左侧「{aiReportLabel}生成」此处会实时滚动生成全过程。</span>;
    }
    return (
      <div>
        {/* 生成中提示 + 阶段进度日志 */}
        <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <Sparkles size={13} style={{ color: 'var(--accent)' }} /> {aiReportLabel}生成
          {streaming && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', fontWeight: 400 }}>生成中…</span>}
        </div>
        {logItems.map(({ id, log }) => (
          <div key={id} style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', padding: '2px 0' }}>• {log}</div>
        ))}
        {/* AI 洞察正文：流式增量实时渲染（T05816：与豆包消息气泡同构的 AI 气泡） */}
        {!!streamText && (
          <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed var(--border)' }}>
            <div className="mconsole-msg-row">
              <span className="mconsole-avatar" aria-label="AI" title="AI"><Sparkles size={12} /></span>
              <div className="mconsole-bubble">
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>AI 洞察（实时）</div>
                <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text)' }}>
                  <MarkdownContent content={streamText} />
                  {streaming && <span className="mconsole-caret" aria-hidden="true">▍</span>}
                </div>
              </div>
            </div>
          </div>
        )}
        {!streaming && !!streamText && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', marginTop: 6 }}>✓ 洞察生成完成，可在左侧下载文件。</div>
        )}
      </div>
    );
  }

  function renderFocusTaskBody(focused: AnalysisTask) {
    return (
      <div className="mconsole-focus-task" data-task-id={focused.id} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {/* T05816：参考豆包工作任务的消息气泡——用户提问右对齐、AI 回答左对齐带头像，输出过程有轻微升起动画 */}
        {/* T06591：正文始终绑定 focused 任务自身的 prompt/answer，切换 tab 不读取其他任务文本 */}
        {!!focused.prompt && (
          <div className="mconsole-user-bubble" title={focused.prompt}>{focused.prompt}</div>
        )}
        <div className="mconsole-msg-row">
          <span className="mconsole-avatar" aria-label="AI" title="AI"><Sparkles size={12} /></span>
          <div className="mconsole-bubble">
            {focused.status === 'busy' && (
              <>
                {focused.answer
                  ? <MarkdownContent content={focused.answer} />
                  : <span className="mconsole-typing" aria-label="AI 正在分析"><i /><i /><i /></span>}
                {focused.answer && <span className="mconsole-caret" aria-hidden="true">▍</span>}
              </>
            )}
            {focused.status === 'done' && (
              <>
                <MarkdownContent content={focused.answer} />
                {(() => {
                  const prev = (resultHistory[focused.category] ?? []).find((s) => s.answer !== focused.answer);
                  if (!prev) return null;
                  return (
                    <div style={{ marginTop: 8, borderTop: '1px dashed var(--border)', paddingTop: 6 }}>
                      <button
                        type="button"
                        data-t06856="result-diff-toggle"
                        aria-expanded={diffOpen}
                        onClick={() => setDiffOpen((v) => !v)}
                        style={{ padding: '2px 8px', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)', fontSize: 'var(--fs-xs)', cursor: 'pointer' }}
                      >
                        {diffOpen ? '收起对比' : '对比上次运行'}
                      </button>
                      {diffOpen && (
                        <div data-t06856="result-diff" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', fontFamily: 'monospace', maxHeight: 260, overflow: 'auto' }}>
                          {lineDiff(prev.answer, focused.answer).map((row, i) => (
                            <div key={i} style={{
                              whiteSpace: 'pre-wrap', padding: '1px 4px',
                              background: row.t === 'add' ? 'rgba(22,163,74,.10)' : row.t === 'del' ? 'rgba(220,38,38,.08)' : 'transparent',
                              color: row.t === 'add' ? 'var(--success, #16a34a)' : row.t === 'del' ? 'var(--danger)' : 'var(--text-secondary)',
                            }}>
                              {row.t === 'add' ? '+ ' : row.t === 'del' ? '- ' : '  '}{row.s}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </>
            )}
            {focused.status === 'error' && (
              <span style={{ fontSize: 'var(--fs-s)', color: 'var(--danger)' }}>{focused.error || '分析失败'}</span>
            )}
          </div>
        </div>
      </div>
    );
  }

  /** 底部状态文案 */
  function statusText() {
    if (onReportTab) {
      if (streaming) return <span className="ai-shimmer" style={{ fontWeight: 600, fontSize: 'var(--fs-s)' }}>{aiReportLabel}生成中…</span>;
      if (logs.length > 0 || (streamText?.length ?? 0) > 0) return <span style={{ color: 'var(--accent)' }}>✓ 生成完成</span>;
      return <span>就绪</span>;
    }
    switch (activeTask?.status) {
      case 'busy': return <span className="ai-shimmer" style={{ fontWeight: 600, fontSize: 'var(--fs-s)' }}>分析中…</span>;
      case 'done': return <span style={{ color: 'var(--accent)' }}>✓ 分析完成</span>;
      case 'error': return <span style={{ color: 'var(--danger)' }}>失败</span>;
      default: return <span>就绪</span>;
    }
  }

  const periodLabel = periodLabelOf(period);
  // 当前聚焦内容是否有正文：AI 周报 tab 看流式洞察正文，手动任务看其 answer；驱动预览/下载按钮可用性
  const hasAnswer = onReportTab ? !!streamText : !!activeTask?.answer;
  // 「开始分析」按钮文案：无工具 / 自定义问题为空 / 正常三种状态，顺序判断避免嵌套三元
  let startBtnTitle = '开始分析 — 发起一个并行分析任务（不会阻塞其它任务）';
  if (noTool) startBtnTitle = unavailableReason ? `开始分析 — 暂不可用：${unavailableReason}（去「模型管理」修复后可继续）` : '开始分析 — 请先选择 AI 工具';
  else if (customInvalid) startBtnTitle = '开始分析 — 请先输入分析问题';

  /** 头部与操作栏：AI 工具 / 分析内容 / 开始分析 / 对比 / 重置；自定义输入在底部常驻输入区 */
  function renderToolbar() {
    return (
      <>
        {/* 头部 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-m)', fontWeight: 600 }}>
          <Terminal size={14} /> AI 控制台
          {runningCount > 0 && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', fontWeight: 400 }}>{runningCount} 进行中</span>
          )}
          <span style={{ flex: 1 }} />
          {/* T00816：去掉收起按钮，改为「AI 控制台」窗格单一全屏切换按钮（无文字、带动画）——
              onCollapse 由父级切换本窗格全屏/还原；图标在 Maximize 与还原间切换，breathe 表示全屏态 */}
          {onCollapse && (
            <button
              onClick={onCollapse}
              title={collapsed ? '还原 — 退出全屏（Esc），并排展示 AI 工作台与控制台' : '全屏 — 隐藏左侧 AI 工作台，让 AI 控制台占满整行（Esc 还原）'}
              aria-label={collapsed ? '还原：退出全屏（Esc）' : '全屏：隐藏 AI 工作台（Esc 还原）'}
              aria-keyshortcuts={collapsed ? 'Escape' : undefined}
              data-t06595="console-fullscreen-toggle"
              className={`tbtn-anim${collapsed ? ' task-breathe' : ''}`}
              style={{ display: 'inline-flex', alignItems: 'center', padding: 4, borderRadius: 6, cursor: 'pointer', background: 'var(--card-bg)', color: 'var(--text)' }}
            >
              {collapsed ? <PanelLeftOpen size={14} /> : <Maximize size={14} />}
            </button>
          )}
        </div>

        {/* 操作栏：AI 工具 / 分析内容 / 开始分析 / 重置 合并为一行；自定义输入在底部常驻输入区 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <ToolSelect tools={tools} toolId={toolId} onChange={onToolIdChange} onContextChange={onToolContextChange} unavailableReason={unavailableReason} />
          {/* T06584/T06585（FR-04）：旧「分析内容」下拉已删除；能力只由左侧卡区选择，此处只读回显 */}
          <span
            className="current-capability-chip"
            data-t06585="current-capability"
            role="status"
            aria-live="polite"
            aria-label={`当前能力：${chipLabel}`}
            title="请在左侧能力卡中选择"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              maxWidth: 160,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontSize: 'var(--fs-xs)',
              color: 'var(--text-muted)',
              border: '1px solid var(--border)',
              borderRadius: 10,
              padding: '2px 8px',
              background: 'var(--card-bg)',
              cursor: 'default',
              flex: '0 1 auto',
            }}
          >
            当前能力：{chipLabel}
          </span>
          {/* T02165：回显本次分析的项目范围——分析结论出来后最容易忘记的就是「这是哪几个项目的」 */}
          {projectIds.length > 0 && (
            <span
              title={`分析范围：${scopeLabel || projectIds.join('、')}`}
              style={{ maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', border: '1px solid var(--border)', borderRadius: 10, padding: '2px 8px', flex: '0 1 auto' }}
            >
              范围：{scopeLabel || `${projectIds.length} 个项目`}
            </span>
          )}
          <button
            onClick={() => void newAnalysis()}
            disabled={noTool || customInvalid}
            title={startBtnTitle}
            aria-label="开始分析：发起并行分析任务"
            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '5px', background: 'var(--accent)', color: 'var(--accent-text)', borderRadius: 6, cursor: 'pointer', border: 'none', flex: '0 0 auto' }}
          >
            <Plus size={13} />
          </button>
          {compareMode && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', flex: '1 1 auto' }}>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>对比模型：</span>
              {tools.filter((t) => t.id !== toolId).map((t) => {
                const on = compareIds.includes(t.id);
                return (
                  <button key={t.id}
                    onClick={() => toggleCompareModel(t.id)}
                    title={on ? `取消对比：${t.name}` : `加入对比：${t.name}`}
                    style={{ fontSize: 'var(--fs-xs)', padding: '2px 8px', borderRadius: 10, cursor: 'pointer', border: `1px solid ${on ? 'var(--accent)' : 'var(--border-strong)'}`, background: on ? 'var(--accent)' : 'transparent', color: on ? 'var(--accent-text)' : 'var(--text)' }}>
                    {t.name}
                  </button>
                );
              })}
              {compareIds.length === 0 && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>点击模型名加入对比</span>}
            </div>
          )}
          <button
            onClick={resetConsole}
            disabled={resetting}
            title={resetting ? '重置中…' : '重置 — 清空全部分析任务、各能力运行状态与关联草稿产物'}
            aria-label="重置：清空全部分析任务、各能力运行状态与关联草稿产物"
            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '5px', borderRadius: 6, cursor: resetting ? 'wait' : 'pointer', border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)', flex: '0 0 auto', opacity: resetting ? 0.6 : 1 }}
          >
            {resetting ? <Loader2 size={13} className="aispin" /> : <RefreshCw size={13} />}
          </button>
          {/* T00443 / PRD AI-6：多模型对比模式开关 */}
          <button
            onClick={() => { setCompareMode((v) => !v); setCompareIds([]); }}
            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 5, borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: compareMode ? 'var(--accent-soft, rgba(9,105,218,.10))' : 'var(--card-bg)', color: compareMode ? 'var(--accent)' : 'var(--text)', flex: '0 0 auto' }}
            title="多模型对比 — 同一问题并行发给多个模型，结果并列对比"
            aria-label="多模型对比模式"
          >
            <GitCompare size={13} />
          </button>
        </div>
        {/* T06583：自定义输入已移至控制台底部常驻输入区；操作栏不再内联 textarea */}
      </>
    );
  }

  /** T03301：讲稿 tab 按钮单独成函数——控制台 tab 栏已很长，内联再加一层条件会让 S3776 认知复杂度顶到阈值 */
  const renderReviewLectureTabButton = () => {
    if (!(lecSnap.logs.length > 0 || lecSnap.streaming)) return null;
    return (
      <button
        onClick={() => setActiveId(REVIEW_LECTURE_TAB)}
        title={lecSnap.streaming
          ? `代码评审讲稿生成中 · 已运行 ${startedElapsedText(lecSnap.startedAt ?? Date.now())} · 当前阶段：${lecSnap.stage?.msg ?? '准备中'}（切换卡片不中断，返回即恢复）`
          : '代码评审讲稿生成 — 采集/大纲/逐节流式过程在此实时滚动输出'}
        aria-label="代码评审讲稿生成 tab"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-xs)', padding: '3px 8px', borderRadius: 6, cursor: 'pointer',
          border: '1px solid var(--border-strong)', ...(onReviewLectureTab ? selectedTabTone() : unselectedTabTone()), maxWidth: 150,
        }}
      >
        <ScrollText size={11} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>代码评审讲稿</span>
        <RunStatusBadge
          status={runStatus(lecSnap.streaming, lecSnap.finalElapsed)}
          startedAt={lecSnap.startedAt}
          finalElapsed={lecSnap.finalElapsed}
          size={10}
          showLabel={false}
        />
      </button>
    );
  };

  // 渲染辅助：将整组件 return 内的密集 JSX 拆成独立函数，各自单独计认知复杂度，避免单一函数超 S3776 阈值
  /** AI 报表 tab（常驻） */
  const renderReportTab = () => (
    <ConsoleTabButton
      onClick={() => setActiveId(REPORT_TAB)}
      title={report.streaming ? `${aiReportLabel}生成中 · 已运行 ${startedElapsedText(report.startedAt)} · 已输出 ${streamText.length} 字符（切换卡片不中断，返回即恢复）` : `${aiReportLabel} — 左侧生成触发的流式过程在此展示`}
      ariaLabel={`${aiReportLabel} tab`}
      active={onReportTab}
      maxWidth={120}
      icon={<Sparkles size={11} />}
      label={aiReportLabel}
      status={runStatus(report.streaming, report.finalElapsed)}
      startedAt={report.startedAt}
      finalElapsed={report.finalElapsed}
    />
  );

  /** T00569 三轮：AI 项目计划导入 tab——有执行记录或进行中时显示 */
  const renderAiImportTab = () => {
    if (!(aiSnap.logs.length > 0 || aiSnap.busy)) return null;
    return (
      <ConsoleTabButton
        onClick={() => setActiveId(AI_IMPORT_TAB)}
        title={aiSnap.busy ? `AI 项目计划导入执行中 · 已运行 ${startedElapsedText(aiSnap.startedAt)}（切换卡片不中断，返回即恢复）` : 'AI 项目计划导入 — 导入执行日志在此滚动输出'}
        ariaLabel="AI 项目计划导入 tab"
        active={onAiImportTab}
        maxWidth={150}
        icon={<FileUp size={11} />}
        label={aiImportStore.label()}
        status={runStatus(aiSnap.busy, aiSnap.finalElapsed)}
        startedAt={aiSnap.startedAt}
        finalElapsed={aiSnap.finalElapsed}
      />
    );
  };

  /** T00769 二轮：原始需求生成 PRD tab——有日志或生成中时显示，流式正文与阶段日志在此滚动 */
  const renderPrdGenTab = () => {
    if (!(prdSnap.logs.length > 0 || prdSnap.streaming)) return null;
    return (
      <ConsoleTabButton
        onClick={() => setActiveId(PRD_GEN_TAB)}
        title={prdSnap.streaming ? `生成 PRD 中 · 已运行 ${startedElapsedText(prdSnap.startedAt)} · 已输出 ${prdSnap.streamText.length} 字符（切换卡片不中断，返回即恢复）` : '原始需求生成 PRD — 生成过程与正文增量在此实时滚动输出'}
        ariaLabel="原始需求生成 PRD tab"
        active={onPrdGenTab}
        maxWidth={150}
        icon={<FilePlus2 size={11} />}
        label="原始需求生成 PRD"
        status={runStatus(prdSnap.streaming, prdSnap.finalElapsed)}
        startedAt={prdSnap.startedAt}
        finalElapsed={prdSnap.finalElapsed}
      />
    );
  };

  /** T01491：从 PRD 生成测试用例 tab——有日志或生成中时显示，阶段日志与协议正文增量在此实时滚动 */
  const renderTestCaseGenTab = () => {
    if (!(tcSnap.logs.length > 0 || tcSnap.streaming)) return null;
    return (
      <ConsoleTabButton
        onClick={() => setActiveId(TEST_CASE_GEN_TAB)}
        title={tcSnap.streaming ? `生成测试用例中 · 已运行 ${startedElapsedText(tcSnap.startedAt)} · 已输出 ${tcSnap.streamText.length} 字符（切换卡片不中断，返回即恢复）` : '从 PRD 生成测试用例 — 生成过程与协议正文增量在此实时滚动输出'}
        ariaLabel="从 PRD 生成测试用例 tab"
        active={onTestCaseGenTab}
        maxWidth={150}
        icon={<ListChecks size={11} />}
        label="生成测试用例"
        status={runStatus(tcSnap.streaming, tcSnap.finalElapsed)}
        startedAt={tcSnap.startedAt}
        finalElapsed={tcSnap.finalElapsed}
      />
    );
  };

  /** T02109（PRD FR-1.4）：项目启动会 PPT tab——逐页装配 stage 与产物摘要在此实时滚动 */
  const renderKickoffPptTab = () => {
    if (!(kfSnap.logs.length > 0 || kfSnap.streaming)) return null;
    return (
      <ConsoleTabButton
        onClick={() => setActiveId(KICKOFF_PPT_TAB)}
        title={kfSnap.streaming
          ? `启动会 PPT 生成中 · 已运行 ${startedElapsedText(kfSnap.startedAt)} · 大纲 ${kfSnap.outline.length} 页（切换卡片不中断，返回即恢复）`
          : '启动会 PPT 生成 — 逐页装配过程与产物摘要在此实时滚动输出'}
        ariaLabel="启动会 PPT 生成 tab"
        active={onKickoffPptTab}
        maxWidth={150}
        icon={<Presentation size={11} />}
        label="启动会 PPT"
        status={runStatus(kfSnap.streaming, kfSnap.finalElapsed)}
        startedAt={kfSnap.startedAt}
        finalElapsed={kfSnap.finalElapsed}
      />
    );
  };

  /** T02857（PRD FR-1.4）：阶段性总结汇报 PPT tab——逐页装配 stage 与产物摘要在此实时滚动 */
  const renderSummaryPptTab = () => {
    if (!(sumSnap.logs.length > 0 || sumSnap.streaming)) return null;
    return (
      <ConsoleTabButton
        onClick={() => setActiveId(SUMMARY_PPT_TAB)}
        title={sumSnap.streaming
          ? `总结汇报 PPT 生成中 · 已运行 ${startedElapsedText(sumSnap.startedAt)} · 大纲 ${sumSnap.outline.length} 页（切换卡片不中断，返回即恢复）`
          : '阶段总结 PPT 生成 — 逐页装配过程与产物摘要在此实时滚动输出'}
        ariaLabel="阶段总结 PPT 生成 tab"
        active={onSummaryPptTab}
        maxWidth={150}
        icon={<FileChartColumn size={11} />}
        label="总结汇报 PPT"
        status={runStatus(sumSnap.streaming, sumSnap.finalElapsed)}
        startedAt={sumSnap.startedAt}
        finalElapsed={sumSnap.finalElapsed}
      />
    );
  };

  const renderTabBar = () => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
      {renderReportTab()}
      {renderAiImportTab()}
      {renderPrdGenTab()}
      {renderTestCaseGenTab()}
      {renderKickoffPptTab()}
      {renderSummaryPptTab()}
      {renderReviewLectureTabButton()}
      {tasks.map((t) => (
        <div
          key={t.id}
          title={taskTabTitle(t)}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-xs)', padding: '3px 4px', borderRadius: 6,
            border: '1px solid var(--border-strong)', ...(activeId === t.id ? selectedTabTone() : unselectedTabTone()), maxWidth: 150,
          }}
        >
          {/* 切换 tab 与关闭拆成两个并列原生 button：避免 button 嵌套 button 的非法 DOM，也满足可访问性要求 */}
          <button
            type="button"
            className="console-tab-btn"
            onClick={() => setActiveId(t.id)}
            aria-label={`${t.title} tab`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'transparent', border: 'none', color: 'inherit', fontSize: 'var(--fs-xs)', cursor: 'pointer', padding: 0, maxWidth: 110 }}
          >
            {statusIcon(t.status)}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</span>
          </button>
          {t.status === 'busy' && t.startAt != null && <span style={{ fontSize: 'var(--fs-2xs)', opacity: 0.85 }}>{fmtElapsed(Date.now() - t.startAt)}</span>}
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); closeTask(t.id); }}
            title="关闭此分析"
            aria-label={`关闭${t.title}`}
            style={{ fontSize: 'var(--fs-s)', opacity: 0.7, cursor: 'pointer', marginLeft: 2, background: 'transparent', border: 'none', color: 'inherit', padding: 0, display: 'inline-flex' }}
          >
            <X size={11} />
          </button>
        </div>
      ))}
    </div>
  );

  const renderBottomBar = () => (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 'var(--fs-xs)' }}>
      <span style={{ color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center' }}>{statusText()}</span>
      <span style={{ color: 'var(--accent)', opacity: notice ? 1 : 0, transition: 'opacity .2s', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 180 }}>{notice}</span>
      {/* T02213：对比任务创建失败点名到模型并给重试入口，不再只剩「tab 少一个」 */}
      {compareFailed.length > 0 && (
        <output data-t02213="compare-error" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', color: 'var(--danger)' }}>
          对比任务创建失败：{compareFailed.map((x) => x.title).join('、')} · {compareFailed[0].reason ?? '请求失败'}
          <button
            onClick={retryFailedCompares}
            title="重新创建失败的对比任务"
            aria-label="重试创建对比任务"
            style={{ fontSize: 'var(--fs-xs)', padding: '2px 8px', background: 'var(--accent)', color: 'var(--accent-text)', border: 'none', borderRadius: 6, cursor: 'pointer' }}
          >
            重试
          </button>
        </output>
      )}
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        {/* T00838：停止按钮——任一任务运行中即可用，点击中止对应后端 AI 请求并清理产物（幂等） */}
        <button
          onClick={() => void stopAll()}
          disabled={!canStop}
          title={`停止 — 中止正在进行的 PRD 生成 / ${aiReportLabel}生成 / 手动分析 / PRD 导入，并清理相关产物`}
          aria-label="停止：中止运行中的 AI 任务并清理相关产物"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 7px', borderRadius: 6, cursor: canStop ? 'pointer' : 'not-allowed', border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: canStop ? 'var(--danger)' : 'var(--text-muted)', opacity: canStop ? 1 : 0.5 }}
        >
          {stopping ? <Loader2 size={12} className="aispin" /> : <OctagonX size={12} />} 停止
        </button>
        {!onReportTab && activeTask?.status === 'done' && (
          <>
            {/* T00652/T06582：数据清洗分析完成后提供「生成清洗方案」入口——按 AI 分组合并重复任务 */}
            {activeTask.category === 'clean' && (
              <button
                data-t06582="generate-clean-plan"
                onClick={() => openClean()}
                title="生成清洗方案 — 按 AI 判定的重复分组生成待确认方案；确认前不改动任何数据"
                aria-label="生成清洗方案"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 7px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--accent)' }}
              >
                <ListChecks size={12} /> 生成清洗方案
              </button>
            )}
            <button
              onClick={() => void openSave()}
              title="转存到通用需求 — 把这份通用需求清单写入「通用需求」菜单的指定分组"
              aria-label="转存到通用需求"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 7px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--accent)' }}
            >
              <FolderInput size={12} /> 转存需求
            </button>
            <button
              onClick={() => void restart(activeTask.id)}
              title="重新分析 — 复用相同问题与周期重新发起"
              aria-label="重新分析"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 7px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)' }}
            >
              <RotateCw size={12} /> 重跑
            </button>
          </>
        )}
        <button
          onClick={openPreview}
          disabled={!hasAnswer}
          title="打开预览 — 新窗口查看完整 Markdown 报告"
          aria-label="打开预览"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 7px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--accent)' }}
        >
          <Eye size={12} /> 打开预览
        </button>
        <button
          onClick={downloadActive}
          disabled={!hasAnswer}
          title="下载 — 导出分析结果为 Markdown 文件"
          aria-label="下载"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 7px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--accent)' }}
        >
          <Download size={12} /> 下载
        </button>
      </span>
    </div>
  );

  /** T06583（FR-06）：底部常驻输入区——收起一行「问点什么…」，custom 卡点击后展开 3 行并聚焦。
   *  Esc 只收起输入区，不取消已在运行的自定义任务；空输入发送禁用。 */
  function renderComposer() {
    const collapsed = category !== 'custom' || !customOpen;
    if (collapsed) {
      return (
        <button
          type="button"
          data-t06583="custom-collapsed"
          onClick={focusCustomComposer}
          disabled={noTool}
          title={noTool ? (unavailableReason || 'AI 工具不可用') : '自定义提问 — 点击展开输入区'}
          aria-label="自定义提问：问点什么…"
          style={{ display: 'flex', alignItems: 'center', gap: 7, width: '100%', padding: '7px 10px', border: '1px dashed var(--border-strong)', borderRadius: 8, background: 'var(--surface)', color: 'var(--text-muted)', fontSize: 'var(--fs-s)', cursor: noTool ? 'not-allowed' : 'text', textAlign: 'left', opacity: noTool ? 0.55 : 1 }}
        >
          <MessageSquare size={13} style={{ color: 'var(--accent)' }} />
          <span>问点什么…</span>
          <span style={{ marginLeft: 'auto', color: 'var(--accent)', fontSize: 'var(--fs-xs)' }}>自定义提问</span>
        </button>
      );
    }
    return (
      <div data-t06583="custom-composer" style={{ display: 'flex', flexDirection: 'column', gap: 5, padding: 7, border: '1px solid var(--accent)', borderRadius: 8, background: 'var(--surface)' }}>
        <textarea
          ref={customInputRef}
          aria-label="自定义分析问题"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          rows={3}
          placeholder="问点什么…（Enter 发送，Shift+Enter 换行）"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setCustomOpen(false);
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (!noTool && custom.trim()) void newAnalysis();
            }
          }}
          style={{ width: '100%', padding: 6, border: '1px solid var(--border-strong)', borderRadius: 6, fontSize: 'var(--fs-s)', boxSizing: 'border-box', background: 'var(--card-bg)', color: 'var(--text)', resize: 'vertical' }}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>Enter 发送 · Shift+Enter 换行 · Esc 收起</span>
          <span style={{ flex: 1 }} />
          <button type="button" onClick={() => setCustomOpen(false)} title="收起输入区（不取消已运行任务）" aria-label="收起自定义输入区" style={{ display: 'inline-flex', alignItems: 'center', padding: '4px 7px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)' }}>
            <ChevronDown size={12} />
          </button>
          <button
            type="button"
            data-t06583="custom-send"
            onClick={() => { if (!noTool && custom.trim()) void newAnalysis(); }}
            disabled={noTool || !custom.trim()}
            title={noTool ? (unavailableReason || 'AI 工具不可用') : custom.trim() ? '发送自定义提问' : '请先输入问题'}
            aria-label="发送自定义提问"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '4px 10px', borderRadius: 6, border: 0, background: 'var(--accent)', color: 'var(--accent-text)', cursor: noTool || !custom.trim() ? 'not-allowed' : 'pointer', opacity: noTool || !custom.trim() ? 0.5 : 1 }}
          >
            <Sparkles size={12} /> 发送
          </button>
        </div>
      </div>
    );
  }

  const renderModals = () => (
    <>
      {/* 预览遮罩：渲染当前任务 Markdown 结论 */}
      {previewOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
          {/* 遮罩层由原生 button 承担「点空白关闭」，原生 X 按钮仍是主要入口；面板叠在其上，无需阻断冒泡 */}
          <button type="button" aria-label="关闭预览" onClick={() => setPreviewOpen(false)}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', margin: 0, padding: 0, border: 'none', background: 'transparent' }} />
          <div
            style={{ position: 'relative', background: 'var(--card-bg)', borderRadius: 8, width: 'min(800px, 90vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column', boxShadow: '0 8px 30px rgba(0,0,0,0.18)' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 14px', borderBottom: '1px solid var(--border)', fontSize: 'var(--fs-m)', fontWeight: 600 }}>
              <FileText size={14} /> AI 分析预览
              <span style={{ flex: 1 }} />
              <button
                onClick={() => setPreviewOpen(false)}
                title="关闭预览 — 关闭当前 Markdown 预览窗口"
                aria-label="关闭预览"
                style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer', background: 'transparent', border: 'none', color: 'var(--text)' }}
              >
                <X size={15} />
              </button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: 14, background: 'var(--surface)' }}>
              <MarkdownContent content={previewMd} />
            </div>
          </div>
        </div>
      )}

      {/* 转存到通用需求弹窗：AI 智能分组 / 手动分组，确认后写入 req_entries */}
      {saveOpen && (
        <SaveReqModal
          saveMode={saveMode}
          onSaveModeChange={setSaveMode}
          saveLoading={saveLoading}
          reqCats={reqCats}
          saveCategoryId={saveCategoryId}
          onCategoryChange={setSaveCategoryId}
          saveRows={saveRows}
          onPatchRow={patchSaveRow}
          saveMsg={saveMsg}
          saveError={saveError}
          saving={saving}
          saveDone={saveDone}
          onSave={() => void doSave()}
          onClose={() => setSaveOpen(false)}
        />
      )}

      {/* T00652：数据清洗弹窗——AI 判定的重复分组，勾选确认后合并并归档 */}
      {cleanOpen && (
        <CleanModal
          rows={cleanRows}
          onPatch={patchCleanRow}
          cleanMsg={cleanMsg}
          cleanError={cleanError}
          cleaning={cleaning}
          cleanDone={cleanDone}
          onClean={() => void doClean()}
          onClose={() => setCleanOpen(false)}
        />
      )}
    </>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, border: '1px solid var(--border)', borderRadius: 8, padding: 12, background: 'var(--card-bg)', height: '100%', minHeight: 420 }}>
      <style>{`@keyframes mconsole-spin { from { transform: rotate(0); } to { transform: rotate(360deg); } }
        @keyframes mconsole-blink { 0%, 100% { opacity: 1; } 50% { opacity: 0; } }
        @keyframes mconsole-rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes mconsole-dot { 0%, 80%, 100% { transform: scale(.55); opacity: .35; } 40% { transform: scale(1); opacity: 1; } }
        .mconsole-caret { display: inline-block; margin-left: 2px; color: var(--accent); animation: mconsole-blink 1s steps(1) infinite; }
        .mconsole-loader { display: inline-flex; animation: mconsole-spin 1s linear infinite; }
        .mconsole-msg-row { display: flex; gap: 8px; align-items: flex-start; animation: mconsole-rise .26s ease both; }
        .mconsole-avatar { width: 24px; height: 24px; flex: 0 0 24px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; color: var(--accent); background: var(--accent-soft, rgba(9,105,218,.10)); border: 1px solid var(--border); margin-top: 2px; }
        .mconsole-bubble { min-width: 0; max-width: min(760px, 92%); padding: 9px 12px; border-radius: 14px 14px 14px 4px; background: var(--card-bg); border: 1px solid var(--border); box-shadow: 0 2px 9px rgba(0,0,0,.045); animation: mconsole-rise .26s ease both; }
        .mconsole-user-bubble { align-self: flex-end; max-width: 82%; padding: 7px 11px; border-radius: 14px 14px 4px 14px; background: var(--accent-soft, rgba(9,105,218,.10)); border: 1px solid var(--border); color: var(--text); font-size: var(--fs-s); white-space: pre-wrap; word-break: break-word; animation: mconsole-rise .26s ease both; }
        .mconsole-typing { display: inline-flex; gap: 4px; align-items: center; padding: 3px 0; }
        .mconsole-typing i { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); display: inline-block; animation: mconsole-dot 1.2s infinite ease-in-out; }
        .mconsole-typing i:nth-child(2) { animation-delay: .16s; } .mconsole-typing i:nth-child(3) { animation-delay: .32s; }
        /* T06594（FR-09/AC-16）：系统开启减少动效时，仅保留透明度/文案，不旋转、不上浮、不脉冲 */
        @media (prefers-reduced-motion: reduce) {
          .mconsole-loader,
          .mconsole-msg-row,
          .mconsole-bubble,
          .mconsole-user-bubble,
          .mconsole-typing i,
          .mconsole-caret { animation: none !important; }
          .mconsole-caret { opacity: .85; }
          .mconsole-msg-row, .mconsole-bubble, .mconsole-user-bubble { transform: none !important; }
        }`}</style>

      {renderToolbar()}
      {renderTabBar()}

      {/* 结果区：当前聚焦任务/流式滚动展示（data-console-body 供门做「控制台确有日志输出」的真实 DOM 断言）
          T05816：外层 relative + 内层 onScroll 负责「用户滚读历史时暂停跟随」，右下角给出回到底部入口 */}
      <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
        <div
          ref={bodyRef}
          data-console-body
          onScroll={handleBodyScroll}
          style={{ height: '100%', overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6, padding: 8, background: 'var(--surface)' }}
        >
          {renderBody()}
        </div>
        {live && !autoFollow && (
          <button
            type="button"
            onClick={jumpToBottom}
            title="回到底部 — 恢复跟随最新输出（当前已暂停自动跟随）"
            aria-label="回到底部并恢复跟随"
            style={{
              position: 'absolute', right: 12, bottom: 10, zIndex: 5,
              display: 'inline-flex', alignItems: 'center', gap: 3, padding: '4px 9px',
              borderRadius: 999, border: '1px solid var(--border-strong)', background: 'var(--card-bg)',
              color: 'var(--text)', fontSize: 'var(--fs-xs)', cursor: 'pointer', boxShadow: '0 4px 12px rgba(0,0,0,.12)',
            }}
          >
            <ChevronDown size={12} /> 回到底部
          </button>
        )}
      </div>

      {renderComposer()}
      {renderBottomBar()}
      {renderModals()}
    </div>
  );
}

/** 供 useEffect 依赖计算活跃手动任务的内容长度；仅作用依赖值，避免流式时每次整数组重建触发额外滚动 */
function streamsLen(t: AnalysisTask | null): string {
  return t ? (t.answer.length + '|' + t.status) : '';
}

/** 阶段日志级别 → 颜色样式（抽离嵌套三元，便于阅读与复用） */
function logLevelColor(level: string): string {
  if (level === 'ok') return 'var(--success)';
  if (level === 'error') return 'var(--danger)';
  return 'var(--text-secondary)';
}