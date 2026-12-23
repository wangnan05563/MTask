import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent, type KeyboardEvent } from 'react';
import { FIELD_XS } from '../ui/primitives'; // PM-302 ① 单源 ui/primitives.ts（取值与整改前逐字段相同）
import { api, type Project, type AITool } from '../api/client';
import { ProjectListHint, useProjectList } from '../ui/projectList'; // T02201：项目列表取数容错层
import { WorkspaceFileInput } from '../ui/WorkspaceFileInput';
import { projectWorkspacePath } from '../ui/workspaceForFile';
import { useWorkspaceProjectIds } from '../ui/activeProject'; // T06329/T06770/T09234：顶栏工作区 → AI 工作台/控制台范围与能力卡片范围跟随
import { scopeSummary } from '../ui/projectScopePicker'; // T02857：范围多选器提到 ui 层（总结汇表面板复用同一份）
import { NoticeToast, useNotice } from '../ui/notice';
import { ResourceHint, useResource, type ResourceHintView } from '../ui/resourceState'; // T02213：开关状态取数改走可见失败态层
import { streamEvents, GATE_BUSY_MSG } from '../api/sse';
import { describeStreamFailure } from '../api/streamError'; // T03999：传输层断连不再只透出裸文案
import { reportStream, useReportStream, type ReportProvenanceView, type ReportArtifactView, type AiRunUsageView, type AiRunDeviationView } from '../reportStream';
import { ReportConsole } from './ReportConsole';
import { AiCapabilityCards } from './AiCapabilityCards'; // T06577：AI 分析能力卡区（FR-01）
import { AiAnalysisToolbar } from './AiAnalysisToolbar'; // T06578：AI Sheet 周期/范围工具条（FR-05）
import { AI_CAPABILITIES, type AiCapabilityKey, type AiConsoleSnapshot } from './aiCapabilities';
import { withContextCapacity } from '../utils/modelContext';
import { AiPlanImportPanel } from './AiPlanImportPanel';
import { PrdImportPanel } from './PrdImportPanel'; // T00662：从 PRD 导入项目计划
import { PrdGenPanel } from './PrdGenPanel'; // T00769：原始需求生成 PRD
import { TestCaseGenPanel } from './TestCaseGenPanel'; // T01492：从 PRD 生成测试用例
import { KickoffPptPanel } from './KickoffPptPanel'; // T02108：项目启动会 PPT 工作面板
import { SummaryPptPanel } from './SummaryPptPanel'; // T02857：阶段性项目总结汇报 PPT 工作面板
import { CodeReviewLecturePanel } from './CodeReviewLecturePanel'; // T02872：代码评审会议讲稿工作面板（三区布局）
import { GitExtractPanel } from './GitExtractPanel'; // T03366（八期 §3.3.1）：Git 增量资产提取工作面板（范围/方式/执行三段式）
import { SonarScanPanel } from './SonarScanPanel'; // T03377（八期 §3.4.2）：Sonar 质量扫描工作面板（范围/回写方式/执行三段式）
import { JmeterPerfPanel, JMETER_CARD_META } from './JmeterPerfPanel'; // T06641（十一期）：JMeter 性能测试卡（三段式，不消耗 AI 额度）
import { JenkinsPipelinePanel } from './JenkinsPipelinePanel'; // T06685~T06689（十一期）：Jenkins 流程编排五步向导
import { scopeWorkspace, useGitScope, type GitScope } from '../ui/gitScopePicker'; // T03366：范围与 Sonar 卡共享同一份会话级 state
import { useSessionState, usePersistentState } from '../ui/session';
import { usePrdGen } from '../stores/prdGenStore'; // T01038：PRD 生成卡片统一运行状态
import { useTestCaseGen } from '../stores/testCaseGenStore'; // T01492：测试用例生成卡片运行状态
import { useKickoffPpt } from '../stores/kickoffPptStore'; // T02109：启动会 PPT 卡片运行状态
import { useSummaryPpt } from '../stores/summaryPptStore'; // T02857：总结汇报 PPT 卡片运行状态
import { useCodeReviewLecture } from '../stores/codeReviewLectureStore'; // T02872：代码评审讲稿卡片运行状态
import { aiImportStore } from '../stores/aiImportStore'; // T01038：项目计划/PRD 导入运行态
import { RunStatusBadge, type RunStatus } from '../ui/runStatus'; // T01038：统一运行状态徽标
import { FlowButton } from '../ui/FlowButton'; // T01068-FR4.4：流光按钮（loading 态）
import { Download, Trash2, Upload, Sparkles, PanelRightOpen, Maximize, FileSpreadsheet, FileStack, Loader2, X, RotateCcw, Zap, FolderOpen, LayoutGrid, Star, GripVertical, ChevronDown, Pencil } from 'lucide-react';
import { ReportCardIcon } from '../ui/ReportCardIcon'; // T06016：能力卡片彩色图标（512 缩放版）
import { resetWorkbenchArtifacts, RESET_CONFIRM_CARD } from '../ui/consoleReset'; // T01042：卡片侧重置入口（与控制台重置共用核心）
import { askConfirm } from '../ui/dialogs'; // T01042 建议：重置二次确认统一走对话框（Electron 下原生 confirm 不可靠）
import { focusTaskByNo } from '../ui/focusTask'; // T01057 建议：就绪任务跳转按编号定位（跨项目可命中）
import { AiUnavailableHint, aiBlocked, aiBlockedTitle, useAiReadiness, type AiReadiness } from '../ui/aiReadiness'; // T03176（D-14）：AI 不可用主入口可见但禁用 + 原因/修复动作
import { startMaterialTiming, finishMaterialTiming } from '../ui/materialTiming'; // T03189（G-1）：汇报材料准备耗时采样
import { desktopApi } from '../ui/desktop'; // T03240（AI-101 ④）：产物「打开目录」桌面能力
import { CopyButton } from '../ui/CopyButton'; // T03240（AI-101 ④）：复制产物路径

interface ReportTemplate {
  id: string;
  filename: string;
  format: string;
  size: number;
}

/** T03244（AI-102⑥）：预估模型沿革——系数差异与读数前后对比由服务端单源给出 */
interface ModelRevisionView {
  version: string;
  previousVersion: string | null;
  changes: string[];
  coefficients: Array<{ key: string; label: string; from: number; to: number }>;
  sample: { calls: number; prevChars: number; nextChars: number; prevSeconds: number; nextSeconds: number } | null;
}

/** T03242（AI-102）：`GET /report/ai-preflight` 的回读形状（与 ReportService.ReportAiPreflightView 对齐） */
interface ReportAiPreflight {
  estimate: { calls: number; chars: number; charsBasis: 'context' | 'output'; seconds: number; secondsLow: number; secondsHigh: number; modelVersion: string };
  contextChars: number;
  notice: string;
  model: { version: string; secondsPerCall: number; secondsLowPerCall: number; secondsHighPerCall: number; outputCharsPerCall: number; history: ModelRevisionView[] };
  range: { periodLabel: string; startDate: string; endDate: string; projects: number; tasks: number; plans: number; scope: string[] };
}

const PERIODS = [
  { key: 'day', label: '日报' },
  { key: 'week', label: '周报' },
  { key: 'month', label: '月报' },
] as const;

type ReportFormat = 'xlsx' | 'docx' | 'pdf' | 'pptx';
/** 标准版式按输出格式对应的内置 skill 生成 */
const SKILL_BY_FORMAT: Record<ReportFormat, string> = { xlsx: 'xlsx-trae', docx: 'docx-trae', pdf: 'pdf-trae', pptx: 'pptx-trae' };

/** 内置技能：标准版式生成所依据的 office skill（已随应用内置） */
const BUILTIN_SKILLS = [
  { id: 'xlsx-trae', name: 'xlsx-trae', format: 'xlsx', desc: 'Excel 版式规范：浅表头填充、斑马纹、细浅边框、合计加粗强调' },
  { id: 'docx-trae', name: 'docx-trae', format: 'docx', desc: 'Word 文档规范：结构化标题、汇总表加粗表头' },
  { id: 'pdf-trae', name: 'pdf-trae', format: 'pdf', desc: 'PDF 处理技能（内置资源，供参考）' },
  { id: 'pptx-trae', name: 'pptx-trae', format: 'pptx', desc: '演示文稿技能（内置资源，供参考）' },
] as const;

/** Uint8Array 转 base64（分段避免栈溢出），供模板上传 JSON 承载 */
function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCodePoint(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

const labelStyle: CSSProperties = { fontSize: 'var(--fs-s)', color: 'var(--text-secondary)', marginBottom: 4 };
const fieldStyle: CSSProperties = FIELD_XS; // PM-302 ① 单源 ui/primitives.ts（取值与整改前逐字段相同）

/** 能力卡片配置 */
interface ReportCardCfg {
  readonly key: string;
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly desc: React.ReactNode;
  readonly hint: string;
  readonly aria: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  /** T03189（G-1）：卡片被展开时触发（收起不触发）——汇报材料耗时的起点就锚在这里 */
  readonly onOpen?: () => void;
  /** T00908：卡片右上角可选的动作按钮（如「已上传 PRD 文档」），点击不触发卡片展开 */
  readonly action?: React.ReactNode;
  /** T01042：卡片侧重置入口——效果与控制台重置按钮一致（共用 resetWorkbenchArtifacts） */
  readonly onReset?: () => Promise<void> | void;
  /** T01038：卡片底部可选的运行状态徽标（动画图标 + 实时秒数 + 最终耗时），统一各能力卡运行状态提示 */
  readonly statusNode?: React.ReactNode;
  /** T03176（D-14）：该卡片的能力依赖 AI 工具——AI 不可用时仍可见，但点击只给原因、不展开 */
  readonly needsAi?: boolean;
  /** T03366（八期 §3.3.1）：仅借用 blocked 视觉（灰化 + 警示文案），点击**照常展开**面板——
   *  与 needsAi 的 blocked 语义不同：那种情况展开也没有入口，这种情况的修复入口就在面板里。 */
  readonly blockedVisual?: boolean;
  /** T03366：blockedVisual 时的底部文案（自有口径，不复用 AI 不可用提示语） */
  readonly toneText?: string;
}

/** 卡片外框样式：展开高亮、灰化与光标由三个布尔量决定 */
function cardFrameStyle(open: boolean, blocked: boolean, dimmed: boolean): CSSProperties {
  return {
    position: 'relative', textAlign: 'left', padding: 14,
    border: open && !blocked ? '1px solid var(--accent)' : '1px solid var(--border)',
    borderRadius: 10, background: 'var(--card-bg)', cursor: blocked ? 'not-allowed' : 'pointer',
    opacity: dimmed ? 0.65 : 1, display: 'flex', gap: 10, alignItems: 'flex-start', width: '100%',
    // T06009：与右侧控制台同源的设计语言——细边框 + 极轻投影，悬浮时由 .card-btn 统一抬升
    boxShadow: open ? '0 2px 10px rgba(15, 23, 42, .06)' : '0 1px 2px rgba(15, 23, 42, .04)',
    transition: 'border-color .15s ease, box-shadow .15s ease, transform .15s ease',
  };
}

/** T06015：卡片操作按钮默认隐藏、悬浮/键盘聚焦时显示；标题下方预留固定操作行，避免出现布局跳动。 */
function cardActionBarStyle(): CSSProperties {
  return { display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 6, position: 'relative', zIndex: 2 };
}

/** 能力入口卡片（T00621，S3776 抽取；T00908 支持可选右上角动作按钮；T01038 支持底部运行状态徽标）
 *  T06015：移除卡片级说明文字与展开提示，操作按钮移到标题下方并改为 hover 显示。 */
function ReportCard({ icon, title, hint, aria, open, onToggle, onOpen, action, statusNode, onReset, glow, blocked, onBlocked, blockedVisual, maintenanceDisabled, favorite, onToggleFavorite, onCardDragStart, onCardDragEnd }: {
  readonly icon: React.ReactNode; readonly title: string;
  readonly hint: string; readonly aria: string; readonly open: boolean; readonly onToggle: () => void;
  /** T03189（G-1）：只在「展开」这一半触发，收起不算一轮材料准备的开始 */
  readonly onOpen?: () => void;
  readonly action?: React.ReactNode; readonly statusNode?: React.ReactNode;
  /** T01042：卡片侧重置入口——点击效果与控制台重置按钮一致（共用 resetWorkbenchArtifacts 核心，DRY） */
  readonly onReset?: () => Promise<void> | void;
  /** T01068-FR4.4：运行态流光延展——AI 运行中时卡片外框光晕呼吸（ai-shimmer 文字流光的容器延展形态） */
  readonly glow?: boolean;
  /** T03176（D-14）：AI 不可用——卡片保留可见与工具提示，点击只回显原因（不展开面板、不真隐藏） */
  readonly blocked?: boolean;
  readonly onBlocked?: () => void;
  /** T03366：blocked 视觉但点击照常展开（环境未就绪，修复入口在面板内） */
  readonly blockedVisual?: boolean;
  /** T09225：质保运维项目不可用——置灰、aria-disabled、右上角「质保不可用」角标，点击仅 toast 不请求 */
  readonly maintenanceDisabled?: boolean;
  /** T06008：常用视图星标状态 */
  readonly favorite?: boolean;
  readonly onToggleFavorite?: () => void;
  /** T06008：拖拽手柄（只在手柄上启动拖拽，避免与铺满卡片的展开按钮冲突） */
  readonly onCardDragStart?: (e: DragEvent<HTMLSpanElement>) => void;
  readonly onCardDragEnd?: () => void;
}) {
  // T02143：卡片右上角有动作/重置按钮，HTML 不允许按钮套按钮——因此外框仍是普通容器，
  //         可点击/可聚焦的部分改由铺满卡片的原生 <button> 承担（角标按钮是它的后续兄弟节点，
  //         叠在其上且各自 stopPropagation），键盘激活走原生按钮语义，无需自行补 onKeyDown。
  const [resetting, setResetting] = useState(false);
  async function handleReset() {
    if (resetting || !onReset) return;
    if (!await askConfirm(RESET_CONFIRM_CARD)) return; // 二次确认：防误操作
    setResetting(true);
    try { await onReset(); } finally { setResetting(false); }
  }
  const hasCorner = Boolean(action || onReset || onToggleFavorite || onCardDragStart);
  /** T03366：灰化与警示色可由 blockedVisual 触发，但光标/aria-disabled 仍只属于「点了没用」的真 blocked */
  const dimmed = Boolean(blocked) || Boolean(blockedVisual) || Boolean(maintenanceDisabled);
  const effectivelyBlocked = Boolean(blocked) || Boolean(maintenanceDisabled);
  const act = () => {
    if (effectivelyBlocked) { onBlocked?.(); return; }
    if (!open) onOpen?.();
    onToggle();
  };
  return (
    <div
      className={`card-btn ln${glow && !effectivelyBlocked ? ' flow-glow' : ''}`}
      data-t06009="function-card"
      data-maintenance-disabled={maintenanceDisabled ? 'true' : undefined}
      style={cardFrameStyle(open, effectivelyBlocked, dimmed)}
    >
      {maintenanceDisabled && (
        <span data-t09225="maintenance-unavailable-badge" style={{ position: 'absolute', top: 6, right: 8, zIndex: 3, padding: '1px 6px', borderRadius: 999, border: '1px solid #f59e0b', background: '#fffbeb', color: '#92400e', fontSize: 'var(--fs-2xs)', fontWeight: 600, pointerEvents: 'none' }}>质保不可用</span>
      )}
      <button
        type="button"
        onClick={act}
        aria-disabled={effectivelyBlocked || undefined}
        aria-expanded={effectivelyBlocked ? undefined : open}
        title={effectivelyBlocked ? (maintenanceDisabled ? `质保运维项目不可用：${title}` : hint) : (open ? `点击收起：${title}` : hint)}
        aria-label={aria}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', margin: 0, padding: 0, border: 'none', borderRadius: 10, background: 'transparent', cursor: effectivelyBlocked ? 'not-allowed' : 'pointer' }}
      />
      <span data-t06009="card-icon" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 30, height: 30, borderRadius: 8, background: 'transparent', border: 'none', flexShrink: 0 }}>{icon}</span>
      {/* 展开态给一个可见的收起提示：铺满卡片的按钮重复点击会折叠，没有指示时容易误以为「点了没反应」 */}
      {open && !blocked && (
        <span data-t06009="card-collapse-hint" aria-hidden title="点击卡片收起面板"
          style={{ position: 'absolute', bottom: 6, right: 8, display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', pointerEvents: 'none' }}>
          收起<ChevronDown size={12} style={{ transform: 'rotate(180deg)' }} />
        </span>
      )}
      <span style={{ flex: 1, minWidth: 0 }}>
        <span data-t06015="card-title" style={{ display: 'block', fontSize: 'var(--fs-l)', fontWeight: 600, color: 'var(--text)', whiteSpace: 'nowrap', lineHeight: 1.4 }}>{title}</span>
        {hasCorner && (
          // S6848/S1082：操作按钮各自 stopPropagation——冒泡到铺满卡片的按钮会连带触发展开/收起
          <span className="card-action-bar" style={cardActionBarStyle()}>
            {action}
            {onToggleFavorite && (
              <button
                type="button"
                data-t06008="favorite-toggle"
                onClick={(e) => { e.stopPropagation(); onToggleFavorite(); }}
                aria-pressed={Boolean(favorite)}
                title={favorite ? '取消常用 — 从「常用卡片」视图移除' : '设为常用 — 固定到「常用卡片」视图'}
                aria-label={favorite ? `取消常用：${title}` : `设为常用：${title}`}
                style={{
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22,
                  borderRadius: 6, border: '1px solid var(--border-strong)', cursor: 'pointer',
                  background: favorite ? 'var(--accent-soft)' : 'var(--card-bg)',
                  color: favorite ? 'var(--warning)' : 'var(--text-muted)',
                }}
              >
                <Star size={12} fill={favorite ? 'currentColor' : 'none'} />
              </button>
            )}
            {onReset && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); void handleReset(); }}
                disabled={resetting}
                title={resetting ? '重置中…' : '重置 — 清空控制台任务、该能力运行状态与关联草稿产物（与控制台重置等效）'}
                aria-label={`重置${title}的运行状态与关联草稿产物`}
                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text-muted)', cursor: resetting ? 'wait' : 'pointer', opacity: resetting ? 0.6 : 1 }}
              >
                {resetting ? <Loader2 size={12} className="aispin" /> : <RotateCcw size={12} />}
              </button>
            )}
            {onCardDragStart && (
              <span
                draggable
                data-t06008="card-drag-handle"
                onDragStart={(e) => { e.stopPropagation(); onCardDragStart(e); }}
                onDragEnd={() => onCardDragEnd?.()}
                role="button"
                tabIndex={0}
                title="拖拽调整卡片顺序"
                aria-label={`拖拽调整${title}的顺序`}
                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text-muted)', cursor: 'grab' }}
              >
                <GripVertical size={12} />
              </span>
            )}
          </span>
        )}
        {statusNode && <span style={{ display: 'block', marginTop: 6 }}>{statusNode}</span>}
      </span>
    </div>
  );
}

/** T00908：PRD 管理视图文档行（弹出列表中呈现） */
interface PrdDocRow {
  id: string;
  filename: string;
  /** 'prd'=草稿/评审中 | 'confirmed'=确认版 */
  status: string;
  content_chars: number;
  updated_at: string;
}

/** T00908：AI 工作台「已上传 PRD 文档」弹层——列出当前项目 PRD 管理视图的全部文档，点击即关联到导入流程 */
function PrdDocsPopup({ open, projectId, onAssociate, onClose }: {
  readonly open: boolean;
  readonly projectId: string;
  readonly onAssociate: (docId: string, filename: string) => void;
  readonly onClose: () => void;
}) {
  const [docs, setDocs] = useState<PrdDocRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [assocDoc, setAssocDoc] = useState<string>('');

  // T00908：打开即拉取当前项目 PRD 管理视图文档，保证与「PRD 管理」视图数据实时同步
  useEffect(() => {
    if (!open) return;
    setLoading(true); setError(''); setDocs([]); setAssocDoc('');
    void api.get<PrdDocRow[]>(`/plans/prd-docs?projectId=${projectId}`)
      .then((ds) => setDocs(ds))
      .catch((e) => setError(String((e as Error).message ?? e)))
      .finally(() => setLoading(false));
  }, [open, projectId]);

  if (!open) return null;
  const doAssociate = (d: PrdDocRow) => {
    setAssocDoc(d.id);
    onAssociate(d.id, d.filename);
  };
  return (
    // T01361：遮罩为纯装饰层（aria-hidden），点击关闭是鼠标便捷通路
    <div
      aria-hidden="true"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div
        style={{ width: 480, maxWidth: '92vw', maxHeight: '72vh', overflow: 'auto', background: 'var(--card-bg)', border: '1px solid var(--border-strong)', borderRadius: 12, padding: 16, boxShadow: '0 12px 32px rgba(0,0,0,.2)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10 }}>
          <FileStack size={15} style={{ color: 'var(--accent)' }} />
          <strong style={{ fontSize: 'var(--fs-l)' }}>已上传 PRD 文档</strong>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>点击文档即关联到当前计划导入流程</span>
          <span style={{ flex: 1 }} />
          <button onClick={onClose} className="ln" title="关闭" aria-label="关闭已上传 PRD 文档"
            style={{ border: '1px solid var(--border-strong)', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: 'pointer', display: 'inline-flex', padding: '3px 6px' }}><X size={13} /></button>
        </div>
        {loading && <div style={{ display: 'flex', alignItems: 'center', fontSize: 'var(--fs-s)' }}><span className="ai-shimmer" style={{ fontWeight: 600 }}>加载中…</span></div>}
        {!loading && error && <div style={{ fontSize: 'var(--fs-s)', color: 'var(--danger)' }}>{error}</div>}
        {!loading && !error && docs.length === 0 && (
          <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)', padding: '8px 0' }}>当前项目还没有 PRD 文档——请先在「项目管理 → PRD 管理」中导入或生成。</div>
        )}
        {!loading && !error && docs.length > 0 && docs.map((d) => (
          <button key={d.id} type="button" disabled={assocDoc === d.id}
            className="ln" title={`关联「${d.filename}」到计划导入流程`} aria-label={`关联 PRD 文档 ${d.filename}`}
            onClick={() => doAssociate(d)}
            style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', padding: '7px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'var(--text)', cursor: assocDoc === d.id ? 'default' : 'pointer', marginBottom: 6 }}>
            <FileStack size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span style={{ flex: 1, fontSize: 'var(--fs-s)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.filename}</span>
            <span style={{ fontSize: 'var(--fs-xs)', color: d.status === 'confirmed' ? 'var(--success)' : 'var(--text-muted)', flexShrink: 0 }}>
              {d.status === 'confirmed' ? '确认版' : '草稿'}
            </span>
            {assocDoc === d.id ? <Loader2 size={13} className="aispin" style={{ color: 'var(--accent)' }} /> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 三块 AI 工作面板的条件渲染（S3776：条件块下沉为独立组件） */
function ReportWorkPanels({ aiToolId, cardProjectId, cardProjectIds, onProjectIdsChange, projects, scopeNote, showKickoffPpt, closeKickoffPpt, showSummaryPpt, closeSummaryPpt, showReviewLecture, closeReviewLecture, showGitExtract, closeGitExtract, gitScope, onGitScopeChange, onGitEnvDown, showSonarScan, closeSonarScan, onSonarEnvDown, showJmeterPerf, closeJmeterPerf, onJmeterEnvDown, showJenkinsPipeline, closeJenkinsPipeline, onFlash, openCard, showPrdGen, closePrdGen, prdGenSaved, showTcGen, closeTcGen, tcImported, showPrdImport, closePrdImport, prdImportSaved, showAiImport, closeAiImport, aiImportSaved, prdImportKey }: {
  readonly aiToolId: string;
  /** T06770：能力卡片单项目范围（取卡片多选的首项）；与顶部报表范围 report.projects 分离。 */
  readonly cardProjectId: string;
  /** T06770：能力卡片范围默认跟随顶栏当前工作区（空=全部项目）；顶栏切换后同步刷新。 */
  readonly cardProjectIds: string[];
  /** T06770：讲稿卡内改范围只写回能力卡片范围，不再覆盖顶部报表范围，避免把报表聚合范围意外收窄。 */
  readonly onProjectIdsChange: (ids: string[]) => void;
  readonly projects: Project[];
  /** T02190：多项目范围时单项目工件卡片的明示文案（见 ReportPage 的 singleScopeNote） */
  readonly scopeNote: string;
  readonly showKickoffPpt: boolean; readonly closeKickoffPpt: () => void;
  readonly showSummaryPpt: boolean; readonly closeSummaryPpt: () => void;
  /** T02872：代码评审讲稿面板（第 9 张卡，三区布局） */
  readonly showReviewLecture: boolean; readonly closeReviewLecture: () => void;
  /** T03366（八期 §3.3.1）：第 10 张卡——Git 增量资产提取；范围与 Sonar 卡共享同一份会话级 state，由本页单存 */
  readonly showGitExtract: boolean; readonly closeGitExtract: () => void;
  readonly gitScope: GitScope; readonly onGitScopeChange: (next: GitScope) => void;
  /** T03366：面板取数发现的「非仓库 / 无 git」上抛给卡片（页面层算不出这两种 kind） */
  readonly onGitEnvDown: (down: boolean) => void;
  /** T03377（八期 §3.4.2）：第 11 张卡——Sonar 质量扫描；范围与 Git 卡共享同一份 `git.scope` */
  readonly showSonarScan: boolean; readonly closeSonarScan: () => void;
  readonly onSonarEnvDown: (down: boolean) => void;
  /** T06641：第 12 张卡——JMeter 性能测试；范围与 Sonar/Git 卡共享同一份 `git.scope` */
  readonly showJmeterPerf: boolean; readonly closeJmeterPerf: () => void;
  readonly onJmeterEnvDown: (down: boolean) => void;
  /** T06685（十一期 §5.1）：第 13 张卡——Jenkins 流程编排；门禁状态由页面读取 settings 后传入 */
  readonly showJenkinsPipeline: boolean; readonly closeJenkinsPipeline: () => void;
  /** T03366：面板内的短提示（绑定成功/下载失败等）沿用本页统一的 flash */
  readonly onFlash: (m: string) => void;
  /** T02108：启动会校验清单的「去补充」深链落到本页对应能力卡片（report?card=prd-import / tc-gen） */
  readonly openCard: (key: 'prd-import' | 'tc-gen') => void;
  readonly showPrdGen: boolean; readonly closePrdGen: () => void; readonly prdGenSaved: (r: { issues: number }) => void;
  readonly showTcGen: boolean; readonly closeTcGen: () => void; readonly tcImported: (r: { imported: number }) => void;
  readonly showPrdImport: boolean; readonly closePrdImport: () => void; readonly prdImportSaved: (r: { requirements: number; plans: number; tasks: number }) => void;
  readonly showAiImport: boolean; readonly closeAiImport: () => void; readonly aiImportSaved: (n: number) => void;
  /** T00908：PRD 导入面板重挂载键——从弹层关联文档后递增，强制面板重挂以读取新会话标记 */
  readonly prdImportKey: number;
}) {
  return (
    <>
      {/* T02108（PRD §5.2）：项目启动会 PPT 面板（第 7 张卡）——逐页装配日志走右侧控制台，停止/重置已接进控制台链 */}
      {showKickoffPpt && (
        <KickoffPptPanel projectId={cardProjectId} toolId={aiToolId} onClose={closeKickoffPpt} openCard={openCard} scopeNote={scopeNote} />
      )}
      {/* T02857（PRD-阶段性项目总结汇报PPT §3.1 FR-1.3）：第 8 张卡——默认跟随顶栏当前工作区（A-6 例外仅限本卡片） */}
      {showSummaryPpt && (
        <SummaryPptPanel projectIds={cardProjectIds} projects={projects} toolId={aiToolId} onClose={closeSummaryPpt} openCard={openCard} />
      )}
      {/* T02872（PRD §6.1）：第 9 张卡——三区布局自带左 diff / 右讲稿，阶段日志同时进右侧控制台 */}
      {showReviewLecture && (
        <CodeReviewLecturePanel projectIds={cardProjectIds} onProjectIdsChange={onProjectIdsChange} projects={projects} toolId={aiToolId} onClose={closeReviewLecture} />
      )}
      {/* T03366（八期 §3.3.1）：第 10 张卡——范围/方式/执行三段式；不消耗 AI 额度，日志不进右侧控制台（面板内自带阶段进度） */}
      {showGitExtract && (
        <GitExtractPanel projects={projects} scope={gitScope} onScopeChange={onGitScopeChange} onClose={closeGitExtract} onEnvState={onGitEnvDown} flash={onFlash} />
      )}
      {/* T03377（八期 §3.4.2）：第 11 张卡——范围沿用 Git 卡那份（PRD「与 Sonar 卡互相沿用上次范围」），
          环境未就绪时面板给指引与去设置页入口，不弹错误框（AC-16） */}
      {showSonarScan && (
        <SonarScanPanel projects={projects} scope={gitScope} onScopeChange={onGitScopeChange} onClose={closeSonarScan} onEnvState={onSonarEnvDown} flash={onFlash} />
      )}
      {/* T06641（十一期 §5.1）：第 12 张卡——JMeter 性能测试；三段式骨架，环境/执行能力由后续任务接入 */}
      {showJmeterPerf && (
        <JmeterPerfPanel projects={projects} scope={gitScope} onScopeChange={onGitScopeChange} onClose={closeJmeterPerf} onEnvState={onJmeterEnvDown} />
      )}
      {/* T06685~T06689（十一期 §5.1 / FR-4~6）：第 13 张卡——Jenkins 流程编排五步向导；模板固定，不消耗 AI 额度 */}
      {showJenkinsPipeline && (
        <JenkinsPipelinePanel projects={projects} initialProjectId={cardProjectId} onClose={closeJenkinsPipeline} onFlash={onFlash} />
      )}
      {/* T01492：从 PRD 生成测试用例面板（日志/正文同走右侧控制台；停止已接进控制台 stopAll） */}
      {showTcGen && (
        <TestCaseGenPanel toolId={aiToolId} onClose={closeTcGen} onImported={tcImported} />
      )}
      {/* T00769：原始需求生成 PRD 面板（插在「从 PRD 导入项目计划」面板前；日志/正文同走右侧控制台） */}
      {showPrdGen && (
        <PrdGenPanel toolId={aiToolId} onClose={closePrdGen} onSaved={prdGenSaved} />
      )}
      {/* T00662：从 PRD 导入面板——AI 拆 WBS + 需求跟踪矩阵（日志同走控制台） */}
      {showPrdImport && (
        <PrdImportPanel key={prdImportKey} toolId={aiToolId} initialProjectId={cardProjectId} onClose={closePrdImport} onSaved={prdImportSaved} />
      )}
      {/* T00569 二轮：AI 项目计划导入面板——功能完整迁移至本页内联执行（含控制台滚动输出） */}
      {showAiImport && (
        <AiPlanImportPanel toolId={aiToolId} onClose={closeAiImport} onSaved={aiImportSaved} />
      )}
    </>
  );
}

/** T03240（AI-101 ①）：窄屏判定——桌面默认展开溯源，窄屏默认折叠（按卡片记忆优先） */
function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(() => globalThis.matchMedia?.('(max-width: 820px)').matches ?? false);
  useEffect(() => {
    const mq = globalThis.matchMedia?.('(max-width: 820px)');
    if (!mq) return undefined;
    const on = (e: MediaQueryListEvent) => setNarrow(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/**
 * T03240（AI-101 ①③）：溯源面板。行文案来自服务端 reportProvenance 单源（与导出稿逐字一致）；
 * 展开态按卡片记忆（localStorage `report.prov.<cardKey>`）——用户折叠后再进不回到默认值。
 */
function ProvenancePanel({ provenance }: { readonly provenance: ReportProvenanceView }) {
  const narrow = useNarrowViewport();
  const [remembered, setRemembered] = usePersistentState<boolean | null>(`report.prov.${provenance.cardKey}`, null);
  const expanded = remembered ?? !narrow;
  return (
    <details open={expanded} data-t03240="provenance" data-card={provenance.cardKey}
      onToggle={(e) => setRemembered((e.currentTarget as HTMLDetailsElement).open)}
      style={{ marginTop: 10, border: '1px solid var(--border)', borderRadius: 6, padding: '6px 10px', background: 'var(--surface-1)' }}>
      <summary style={{ cursor: 'pointer', fontSize: 'var(--fs-s)', color: 'var(--text-secondary)', fontWeight: 600 }}>
        溯源（数据来源 / 时间窗 / 截断 / 模型）
      </summary>
      <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--fs-s)', lineHeight: 1.5 }}>
        {provenance.rows.map((r) => (
          <div key={r.label}>
            <span style={{ color: 'var(--text-muted)' }}>{r.label}：</span>
            <span style={{ color: r.label === '截断' && provenance.truncation ? 'var(--warn)' : 'var(--text-secondary)' }}>{r.value}</span>
          </div>
        ))}
      </div>
    </details>
  );
}

/** 打开目录按钮的提示语：文件已被清理 > 非桌面端 > 正常 */
function revealTitle(gone: boolean, hasReveal: boolean): string {
  if (gone) return '文件已不在（可能已被清理）';
  return hasReveal ? '在文件管理器中定位该产物' : '仅桌面端可用';
}

/** T03240（AI-101 ④）：产物路径常驻 + 复制路径 + 打开目录；文件被清理时照实提示，不给死链 */
function ArtifactStrip({ artifact }: { readonly artifact: ReportArtifactView }) {
  const revealPath = desktopApi()?.revealPath;
  const gone = artifact.exists === false;
  return (
    <div data-t03240="artifact" style={{ marginTop: 8, fontSize: 'var(--fs-s)', color: 'var(--text-secondary)' }}>
      <div style={{ wordBreak: 'break-all' }}>产物路径：<code style={{ fontSize: 'var(--fs-xs)' }}>{artifact.path}</code></div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 4 }}>
        <CopyButton getText={() => artifact.path} title="复制产物路径" ariaLabel="复制产物路径" />
        <button
          type="button"
          onClick={() => { revealPath?.(artifact.path); }}
          disabled={!revealPath || gone}
          title={revealTitle(gone, Boolean(revealPath))}
          aria-label="打开目录"
          style={{ padding: '2px 8px', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-s)', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', cursor: revealPath && !gone ? 'pointer' : 'not-allowed', color: revealPath && !gone ? 'var(--text-secondary)' : 'var(--text-muted)' }}
        >
          <FolderOpen size={12} /> 打开目录
        </button>
        {gone && <span style={{ color: 'var(--danger)' }}>文件已不在</span>}
      </div>
    </div>
  );
}

/** AI 报表生成成功后的下载入口（S3776：条件块下沉为独立组件）
 *  T02157：按钮文案随所选周期联动——选月报时不再显示「下载 AI 周报」。
 *  T03240：结果区追加产物路径（④）与溯源面板（①）。
 *  T03243：再追加实际用量与偏差（AI-102②③）。 */
function AiResultDownload({ aiResult, onDownload, periodLabel }: {
  readonly aiResult: {
    filename: string;
    provenance?: ReportProvenanceView;
    artifact?: ReportArtifactView;
    usage?: AiRunUsageView;
    deviation?: AiRunDeviationView;
  };
  readonly onDownload: () => Promise<void>; readonly periodLabel: string;
}) {
  return (
    <div style={{ marginTop: 12, borderTop: '1px solid var(--surface-2)', paddingTop: 10 }}>
      <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text-secondary)', marginBottom: 8 }}>
        «{aiResult.filename}» 已生成，洞察过程见右侧控制台。
      </div>
      <button
        onClick={() => void onDownload()}
        title={`下载 AI ${periodLabel} — 经令牌从后台取回（下载即删）`}
        aria-label={`下载 AI ${periodLabel}`}
        style={{ padding: '6px 16px', background: 'var(--accent)', color: 'var(--accent-text)', borderRadius: 6, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
      >
        <Download size={14} /> 下载 AI {periodLabel}
      </button>
      {aiResult.usage && <AiRunActuals usage={aiResult.usage} deviation={aiResult.deviation} />}
      {aiResult.artifact && <ArtifactStrip artifact={aiResult.artifact} />}
      {aiResult.provenance && <ProvenancePanel provenance={aiResult.provenance} />}
    </div>
  );
}

/** 偏差百分比文案：无可比基数时直说，否则带符号百分比 */
function deviationPct(d: { expected: number; actual: number; deviation: number | null }): string {
  if (d.deviation == null) return '无可比基数';
  const sign = d.actual >= d.expected ? '+' : '−';
  return `${sign}${(d.deviation * 100).toFixed(1)}%`;
}

/**
 * T03243（AI-102②③）：实际用量 + 与「生成前确认的预估」的偏差。
 * 字符量与耗时各自独立计算相对偏差，任一绝对偏差 >50% 明示但不阻断；调用次数只列实际值。
 */
function AiRunActuals({ usage, deviation }: { readonly usage: AiRunUsageView; readonly deviation?: AiRunDeviationView }) {
  const fmt = (n: number) => n.toLocaleString('zh-CN');
  return (
    <div data-t03243="actuals" style={{ marginTop: 10, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface-1)', fontSize: 'var(--fs-s)', color: 'var(--text-secondary)' }}>
      <div data-t03243="usage">
        实际用量：调用 <b style={{ color: 'var(--text)' }}>{usage.calls} 次</b>
        {' · '}字符量 <b style={{ color: 'var(--text)' }}>{fmt(usage.chars)} 字</b>
        {' · '}耗时 <b style={{ color: 'var(--text)' }}>{usage.seconds.toFixed(1)} 秒</b>
      </div>
      {deviation && (
        <div data-t03243="deviation" data-notice={deviation.noticeRequired ? '1' : '0'} style={{ marginTop: 4, lineHeight: 1.6 }}>
          <div style={{ color: deviation.chars.overThreshold ? 'var(--warn)' : undefined }}>
            字符量偏差：{deviationPct(deviation.chars)}（预估 {fmt(deviation.chars.expected)} 字 → 实际 {fmt(deviation.chars.actual)} 字）
          </div>
          <div style={{ color: deviation.seconds.overThreshold ? 'var(--warn)' : undefined }}>
            耗时偏差：{deviationPct(deviation.seconds)}（点值预估 {deviation.seconds.expected.toFixed(1)} 秒 → 实际 {deviation.seconds.actual.toFixed(1)} 秒）
          </div>
          {deviation.noticeRequired && (
            <div data-t03243="deviation-notice" style={{ marginTop: 4, color: 'var(--warn)', fontWeight: 600 }}>
              实际与预估偏差超过 50%（预估模型 {deviation.modelVersion}）：偏差仅供核对，不影响本次已生成的结果。
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** T03243（AI-102④）：ai_usage 回看——报表这张卡近 30 天的实测调用（调用次数/字符量/耗时） */
interface UsageRowView {
  created_at: string; model: string; tool_name: string;
  ok: number; duration_ms: number; content_chars: number; card_key?: string | null;
}

function ReportUsageLookback({ revision }: { readonly revision: number }) {
  const [rows, setRows] = useState<UsageRowView[]>([]);
  useEffect(() => {
    let alive = true;
    void api.get<{ recent: UsageRowView[] }>(`/ai/usage?days=30&limit=5&cardKey=${encodeURIComponent('ai.weekly_report')}`)
      .then((r) => { if (alive) setRows(r.recent ?? []); })
      .catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, [revision]);
  if (rows.length === 0) return null;
  return (
    <details data-t03243="usage-lookback" style={{ marginTop: 10, borderTop: '1px solid var(--surface-2)', paddingTop: 8 }}>
      <summary style={{ cursor: 'pointer', fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>
        历史实测（ai_usage 近 30 天 {rows.length} 次）
      </summary>
      <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0', display: 'grid', gap: 3, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
        {rows.map((r) => (
          <li key={`${r.created_at}-${r.model}-${r.duration_ms}`} data-t03243="usage-row" data-ok={r.ok ? '1' : '0'}>
            {r.created_at.slice(0, 16).replace('T', ' ')} · {r.model || '—'} · {r.ok ? '成功' : '失败'}
            {' · '}{r.content_chars.toLocaleString('zh-CN')} 字 · {(r.duration_ms / 1000).toFixed(1)} 秒
          </li>
        ))}
      </ul>
    </details>
  );
}

/** T03242（AI-102①⑤⑥）：生成前预估确认块——三项预估齐全、代理指标注记常驻、模型版本可见。
 *  预检只读（零 AI 调用），用户确认「开始生成」后才真正发起流式生成。 */
function AiEstimateConfirm({ view, label, busy, onConfirm, onCancel }: {
  readonly view: ReportAiPreflight;
  readonly label: string;
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { estimate, model, range } = view;
  const fmt = (n: number) => n.toLocaleString('zh-CN');
  const span = (s: number) => (s >= 60 ? `${(s / 60).toFixed(1)} 分钟` : `${s} 秒`);
  return (
    <div data-t03242="estimate" style={{ marginTop: 10, padding: '10px 12px', border: '1px solid var(--accent)', borderRadius: 8, background: 'var(--surface-2, transparent)' }}>
      <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, color: 'var(--text)', marginBottom: 6 }}>
        生成前预估 · {range.periodLabel} {range.startDate} ~ {range.endDate}
        <span style={{ marginLeft: 6, fontWeight: 400, color: 'var(--text-muted)' }}>
          （{range.projects} 个项目 / {range.tasks} 条任务 / {range.plans} 条计划）
        </span>
      </div>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 3, fontSize: 'var(--fs-s)', color: 'var(--text-secondary)' }}>
        <li data-t03242="calls">调用次数：<b style={{ color: 'var(--text)' }}>{estimate.calls} 次</b></li>
        <li data-t03242="chars">字符量：<b style={{ color: 'var(--text)' }}>≈ {fmt(estimate.chars)} 字</b>（预计产出；进上下文 {fmt(view.contextChars)} 字）</li>
        <li data-t03242="seconds">耗时：<b style={{ color: 'var(--text)' }}>{span(estimate.secondsLow)} ~ {span(estimate.secondsHigh)}</b></li>
      </ul>
      <div data-t03242="proxy-notice" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{view.notice}</div>
      <div data-t03242="model-version" style={{ marginTop: 3, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        预估模型 {model.version}（单次产出基线 {fmt(model.outputCharsPerCall)} 字 · {model.secondsLowPerCall}~{model.secondsHighPerCall} 秒/次）
      </div>
      {/* T03244（AI-102⑥）：系数变过之后，读数为什么和上次不一样——版本沿革与前后读数对比 */}
      {model.history.length > 1 && (
        <details data-t03244="model-history" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          <summary style={{ cursor: 'pointer' }}>预估模型版本沿革（{model.history.length} 个版本，当前 {model.version}）</summary>
          <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0', display: 'grid', gap: 6 }}>
            {model.history.map((rev) => (
              <li key={rev.version} data-t03244="model-revision" data-current={rev.version === model.version ? '1' : '0'}>
                <div style={{ color: 'var(--text-secondary)', fontWeight: rev.version === model.version ? 600 : 400 }}>
                  {rev.version}
                  {rev.previousVersion ? `（上一版 ${rev.previousVersion}）` : '（首版）'}
                  {rev.version === model.version ? ' · 当前生效' : ''}
                </div>
                {rev.changes.map((c, i) => (
                  <div key={`${rev.version}-change-${i}`} data-t03244="model-change" style={{ marginTop: 2 }}>· {c}</div>
                ))}
                {rev.coefficients.map((d) => (
                  <div key={`${rev.version}-${d.key}`} data-t03244="coeff-delta">{d.label}：{d.from} → {d.to}</div>
                ))}
                {rev.sample && (
                  <div data-t03244="model-sample">
                    同样 {rev.sample.calls} 次调用的预估读数：字符量 {fmt(rev.sample.prevChars)} → {fmt(rev.sample.nextChars)} 字，耗时 {rev.sample.prevSeconds} → {rev.sample.nextSeconds} 秒
                  </div>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
        <FlowButton onClick={onConfirm} disabled={busy} loading={busy} loadingText="生成中…" aria-label={`确认生成${label}`} data-t03242="confirm">
          <><Sparkles size={14} /> 开始生成</>
        </FlowButton>
        <button type="button" onClick={onCancel} disabled={busy} data-t03242="cancel" aria-label={`取消本次预估（${label}）`}
          style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'transparent', color: 'var(--text)', cursor: busy ? 'not-allowed' : 'pointer', fontSize: 'var(--fs-s)' }}>
          取消
        </button>
      </div>
    </div>
  );
}

// ---- 页面级推导与工作面板（S3776：从 ReportPage 主体下沉为模块级函数/组件，口径逐字不变） ----

/** 各模块级 store 共用的运行三字段 */
interface RunSnap {
  readonly streaming: boolean;
  readonly startedAt?: number;
  readonly finalElapsed?: number;
}

interface CardStatusCtx {
  readonly aiStreaming: boolean;
  readonly aiStartedAt?: number;
  readonly aiFinalElapsed?: number;
  readonly prd: RunSnap;
  readonly tc: RunSnap & { readonly error?: string };
  readonly kickoff: RunSnap;
  readonly summary: RunSnap;
  readonly lecture: RunSnap;
  readonly aiImport: { readonly busy: boolean; readonly kind: 'plan' | 'prd'; readonly startedAt?: number; readonly finalElapsed?: number };
  readonly offline: { readonly busy: boolean; readonly startedAt?: number; readonly finalElapsed?: number };
}

/** S3358/S7735：状态推导收敛为独立函数（运行中优先；无最终耗时为 idle，否则 success） */
function deriveStatus(streaming: boolean, finalElapsed?: number): RunStatus {
  if (streaming) return 'running';
  if (finalElapsed == null) return 'idle';
  return 'success';
}

/** T01038：卡片运行状态徽标口径——按 store 运行态推导状态/起始时间/最终耗时 */
function cardStatusOf(key: string, ctx: CardStatusCtx): { status: RunStatus; startedAt?: number; finalElapsed?: number } {
  switch (key) {
    case 'ai-live':
      return { status: deriveStatus(ctx.aiStreaming, ctx.aiFinalElapsed), startedAt: ctx.aiStartedAt, finalElapsed: ctx.aiFinalElapsed };
    case 'prd-gen':
      return { status: deriveStatus(ctx.prd.streaming, ctx.prd.finalElapsed), startedAt: ctx.prd.startedAt, finalElapsed: ctx.prd.finalElapsed };
    case 'tc-gen':
      // T03592：失败必须显示失败——原来只看 finalElapsed，生成报错/零产出后卡片照样挂「完成」绿标
      return { status: ctx.tc.error ? 'error' : deriveStatus(ctx.tc.streaming, ctx.tc.finalElapsed), startedAt: ctx.tc.startedAt, finalElapsed: ctx.tc.finalElapsed };
    case 'kickoff-ppt':
      return { status: deriveStatus(ctx.kickoff.streaming, ctx.kickoff.finalElapsed), startedAt: ctx.kickoff.startedAt, finalElapsed: ctx.kickoff.finalElapsed };
    case 'summary-ppt':
      return { status: deriveStatus(ctx.summary.streaming, ctx.summary.finalElapsed), startedAt: ctx.summary.startedAt, finalElapsed: ctx.summary.finalElapsed };
    case 'review-lecture':
      return { status: deriveStatus(ctx.lecture.streaming, ctx.lecture.finalElapsed), startedAt: ctx.lecture.startedAt, finalElapsed: ctx.lecture.finalElapsed };
    case 'ai-import':
    case 'prd-import': {
      // 两面板共用同一 store——按运行类型 kind 分流，避免「从 PRD 导入」运行时「AI 项目计划导入」卡片也转圈
      const mine = (key === 'prd-import') === (ctx.aiImport.kind === 'prd');
      if (!mine) return { status: 'idle' };
      return { status: deriveStatus(ctx.aiImport.busy, ctx.aiImport.finalElapsed), startedAt: ctx.aiImport.startedAt, finalElapsed: ctx.aiImport.finalElapsed };
    }
    case 'offline':
      return { status: deriveStatus(ctx.offline.busy, ctx.offline.finalElapsed), startedAt: ctx.offline.startedAt, finalElapsed: ctx.offline.finalElapsed };
    default:
      return { status: 'idle' };
  }
}

/** T03366/T03377：环境未就绪文案——范围侧（无共同工作空间）优先于环境侧（面板探测结果） */
function envUnreadyText(blocked: boolean, down: boolean, downText: string): string {
  if (blocked) return '未就绪：所选项目没有共同的工作空间';
  return down ? `未就绪：${downText}` : '';
}

/** 多项目范围提示（仅在真实多选时出文案，单项目/全部项目保持干净） */
function multiProjectNote(text: string, count: number): string {
  return count > 1 ? text : '';
}

/** T02190：单项目产物在多用例下的口径提示 */
function scopedNote(subject: string, count: number, scopeName: string): string {
  return count > 1 ? `${subject}按首个项目「${scopeName}」生成，多项目范围仅作用于周报/报表` : '';
}

/** 卡片描述 + 范围提示（无提示时原样返回描述，不产生多余节点） */
function withScopeNote(d: React.ReactNode, note: string): React.ReactNode {
  if (!note) return d;
  return <>{d}<span style={{ display: 'block', marginTop: 4, fontSize: 'var(--fs-xs)', color: 'var(--warn)' }}>{note}</span></>;
}

/** T03366：Git 卡 blockedVisual 底部文案——无共同工作空间 / 其它原因各一句（S2301：不再用布尔入参分流） */
const GIT_TONE_NO_WORKSPACE = '环境未就绪 — 展开面板绑定工作空间后即可提取';
const GIT_TONE_OTHER = '环境未就绪 — 展开面板查看原因与修复入口';

/** T03377：Sonar 卡 blockedVisual 底部文案——无共同工作空间 / 其它原因各一句（S2301） */
const SONAR_TONE_NO_WORKSPACE = '环境未就绪 — 展开面板绑定工作空间后即可扫描';
const SONAR_TONE_OTHER = '环境未就绪 — 展开面板查看原因与设置入口';
/** T06685（十一期 §5.1）：Jenkins 卡门禁文案（settings 未 configured/healthy） */
const JENKINS_TONE_DOWN = '环境未就绪 — 展开面板完成四项检测后即可创建 Job';

/** AI 工具未配置时的通用提示（S2301：与「AI 不可用」诊断文案拆开，各自独立） */
const AI_TOOL_MISSING_DEFAULT = '请先在「模型管理」配置并选择 AI 工具';

function consoleAsideStyle(consoleCollapsed: boolean, splitCollapsed: boolean): CSSProperties {
  return {
    boxSizing: 'border-box', alignSelf: 'stretch', display: consoleCollapsed ? 'none' : undefined,
    ...(splitCollapsed ? { width: '100%' } : { flex: '0 0 360px', maxWidth: '44vw' }),
  };
}

/** AI 工具缺失但已给出诊断：按诊断原文（S2301：与通用提示拆成两个调用口径） */
function aiToolDownText(readiness: AiReadiness): string {
  return `AI 暂不可用：${readiness.reason}`;
}

interface ReportFailure {
  readonly aborted: boolean;
  readonly queued: boolean;
  readonly raw: string;
  readonly flashText: string;
}

/** T02142 §5：被并发闸拒不是「生成失败」——与启动会面板同口径走排队态文案（PRD §5 R6） */
function classifyReportFailure(e: unknown, aborted: boolean): ReportFailure {
  if (aborted) return { aborted: true, queued: false, raw: '', flashText: '' };
  const raw = e instanceof Error ? e.message : String(e);
  const queued = raw.includes(GATE_BUSY_MSG);
  // T03999：传输层断连补可操作说明；排队态不含断连特征串，归一函数会原样返回，两条路互不干扰
  const text = describeStreamFailure(raw);
  const flashText = queued ? `${text}——前面有周报/启动会稿在装配，稍后重试即可（不是失败）` : text;
  return { aborted: false, queued, raw: text, flashText };
}

interface ReportFrameCtx {
  readonly clearEstimate: () => void;
  readonly bumpUsage: () => void;
}

/** 周报 SSE 帧处理：stage/chunk 进流，done 落结果，error 交回调用方抛出 */
function applyReportFrame(name: string, payload: unknown, ctx: ReportFrameCtx): string {
  if (name === 'stage') {
    reportStream.pushLog((payload as { msg: string }).msg);
    return '';
  }
  if (name === 'chunk') {
    reportStream.appendText((payload as { text: string }).text);
    return '';
  }
  if (name === 'done') {
    const { token, filename, provenance, artifact, usage, deviation } = payload as {
      token: string; filename: string; provenance?: ReportProvenanceView; artifact?: ReportArtifactView;
      usage?: AiRunUsageView; deviation?: AiRunDeviationView;
    };
    reportStream.setResult({ token, filename, provenance, artifact, usage, deviation });
    ctx.clearEstimate();
    ctx.bumpUsage();
    return '';
  }
  if (name === 'error') return (payload as { error: string }).error;
  return '';
}

/** 卡片开关互斥：只展开目标卡片，其余收起（同一份 setter 表） */
function toggleExclusive<P extends string>(setters: Record<P, (v: boolean) => void>, open: Record<P, boolean>, key: P): void {
  for (const k of Object.keys(setters) as P[]) setters[k](k === key && !open[k]);
}

/** T01058-FR1.3：就绪任务推荐项 */
interface ReadyPlanRow {
  id: string;
  title: string;
  duration_days: number;
  complexity: number | null;
  start_date: string;
  task_no: string | null;
}

function ReadyPlanChip({ plan }: { readonly plan: ReadyPlanRow }) {
  // S4624：内层模板抽出为局部常量，避免嵌套模板字符串
  const complexityPart = plan.complexity ? `，复杂度 ${plan.complexity}/5` : '';
  const taskNoPart = plan.task_no ? ` ${plan.task_no}` : '';
  return (
    <button
      type="button"
      onClick={() => {
        // T01568：就绪条的意图是「现在做这个」——要看的是任务正文而非一行高亮，直达抽屉「描述」页
        void focusTaskByNo(plan.task_no, 'desc');
      }}
      title={`就绪任务：前置依赖均已完成${complexityPart} — 点击打开任务详情${taskNoPart}`}
      aria-label={`前往就绪任务 ${plan.title}`}
      style={{ fontSize: 'var(--fs-s)', padding: '4px 10px', borderRadius: 6, border: '1px solid var(--accent)', background: 'var(--card-bg)', color: 'var(--accent)', cursor: 'pointer', whiteSpace: 'nowrap' }}
    >
      {plan.title}（{plan.duration_days} 天{plan.complexity ? ` · 复杂度${plan.complexity}` : ''}）→
    </button>
  );
}

/** T01058-FR1.3：「现在做这个」就绪任务推荐条——deps 前置均完成的执行行（有就绪项时置顶展示） */
function ReadyPlansBar({ plans }: { readonly plans: readonly ReadyPlanRow[] }) {
  if (plans.length === 0) return null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '14px 0 0', padding: '10px 14px', border: '1px solid var(--accent)', borderRadius: 10, background: 'var(--accent-soft)' }}>
      <Zap size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
      <span style={{ fontSize: 'var(--fs-s)', fontWeight: 600, color: 'var(--text)', flexShrink: 0 }}>现在做：</span>
      {plans.map((rp) => <ReadyPlanChip key={rp.id} plan={rp} />)}
      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>前置依赖已完成的就绪任务（来自项目计划依赖图）</span>
    </div>
  );
}

/** T06013：工作台标题行——T06580 起改为两个 Sheet 页签（AI 分析能力 / 功能卡片）+ 右侧视图与全屏控件。 */
type WorkbenchSheet = 'capabilities' | 'functions';

function WorkbenchHeader({ consoleCollapsed, onToggleConsole, sheet, onSheetChange, capabilityCount, cardCount, favoriteCount, cardView, onCardView }: {
  readonly consoleCollapsed: boolean;
  readonly onToggleConsole: () => void;
  readonly sheet: WorkbenchSheet;
  readonly onSheetChange: (sheet: WorkbenchSheet) => void;
  readonly capabilityCount: number;
  readonly cardCount: number;
  readonly favoriteCount: number;
  readonly cardView: 'all' | 'favorite';
  readonly onCardView: (view: 'all' | 'favorite') => void;
}) {
  const tabs: readonly { key: WorkbenchSheet; label: string; count: number; panelId: string; tabId: string }[] = [
    { key: 'capabilities', label: 'AI 分析能力', count: capabilityCount, panelId: 'workbench-sheet-capabilities', tabId: 'workbench-tab-capabilities' },
    { key: 'functions', label: '功能卡片', count: cardCount, panelId: 'workbench-sheet-functions', tabId: 'workbench-tab-functions' },
  ];
  const iconTab = (active: boolean): CSSProperties => ({
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 24,
    borderRadius: 6, border: `1px solid ${active ? 'var(--accent)' : 'transparent'}`,
    background: active ? 'var(--accent-soft)' : 'transparent',
    color: active ? 'var(--accent)' : 'var(--text)', cursor: 'pointer', padding: 0,
  });
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    if (event.key === 'ArrowLeft') nextIndex = (index + tabs.length - 1) % tabs.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = tabs.length - 1;
    if (nextIndex == null) return;
    event.preventDefault();
    onSheetChange(tabs[nextIndex].key);
    requestAnimationFrame(() => document.getElementById(tabs[nextIndex].tabId)?.focus());
  };
  return (
    <div data-t06580="workbench-sheet-header" style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '14px 0 0', padding: '0 2px 0', borderBottom: '1px solid var(--border)' }}>
      <div role="tablist" aria-label="工作台页面" style={{ display: 'inline-flex', alignItems: 'stretch', gap: 4, minWidth: 0 }}>
        {tabs.map((tab, index) => {
          const selected = sheet === tab.key;
          return (
            <button
              key={tab.key}
              id={tab.tabId}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={tab.panelId}
              tabIndex={selected ? 0 : -1}
              className={`workbench-sheet-tab${selected ? ' is-active' : ''}`}
              title={`${tab.label}（${tab.count} 项）`}
              onClick={() => onSheetChange(tab.key)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
            >
              {tab.key === 'capabilities' ? <Sparkles size={14} aria-hidden="true" /> : <LayoutGrid size={14} aria-hidden="true" />}
              <span>{tab.label}</span>
              <span className="workbench-sheet-count">{tab.count} 项</span>
            </button>
          );
        })}
      </div>
      <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {sheet === 'functions' && (
          <div role="tablist" aria-label="功能卡片视图" style={{ display: 'inline-flex', alignItems: 'center', gap: 2, padding: 2, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface-2)' }}>
            <button type="button" role="tab" data-t06008="view-all" aria-selected={cardView === 'all'} title={`全量卡片（${cardCount}）`} aria-label={`全量卡片（${cardCount}）`} onClick={() => onCardView('all')} style={iconTab(cardView === 'all')}>
              <LayoutGrid size={13} />
            </button>
            <button type="button" role="tab" data-t06008="view-favorite" aria-selected={cardView === 'favorite'} title={`常用卡片（${favoriteCount}）`} aria-label={`常用卡片（${favoriteCount}）`} onClick={() => onCardView('favorite')} style={iconTab(cardView === 'favorite')}>
              <Star size={13} />
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={onToggleConsole}
          title={consoleCollapsed ? '还原 — 退出全屏，并排展示 AI 工作台与控制台' : '全屏 — 隐藏右侧 AI 控制台，让 AI 工作台占满整行'}
          aria-label={consoleCollapsed ? '还原：退出全屏' : '全屏：隐藏 AI 控制台'}
          className={`tbtn-anim${consoleCollapsed ? ' task-breathe' : ''}`}
          style={{ display: 'inline-flex', alignItems: 'center', padding: 4, borderRadius: 6, cursor: 'pointer', background: 'var(--card-bg)', color: 'var(--text)' }}
        >
          {consoleCollapsed ? <PanelRightOpen size={14} /> : <Maximize size={14} />}
        </button>
      </div>
    </div>
  );
}

/** T00908：「已上传 PRD 文档」角标按钮（无文字图标入口）——未选项目时不弹层，先提示确定范围 */
function PrdDocsActionButton({ hasScope, onOpen, onNoScope, disabled }: {
  readonly hasScope: boolean;
  readonly onOpen: () => void;
  readonly onNoScope: () => void;
  readonly disabled?: boolean;
}) {
  const onClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    if (!hasScope) { onNoScope(); return; }
    onOpen();
  };
  return (
    <button type="button"
      onClick={onClick}
      disabled={disabled}
      aria-disabled={disabled || undefined}
      data-t09225="prd-docs-disabled"
      title={disabled ? '质保运维项目不可用：已上传 PRD 文档' : '已上传 PRD 文档 — 查看当前项目已上传的 PRD 文档并关联到导入计划'}
      aria-label="已上传 PRD 文档：查看当前项目已上传的 PRD 文档并关联到导入计划"
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, borderRadius: 7, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--accent)', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.45 : 1 }}>
      {/* T01558：去除文档面板专属的 3D 倾斜，改为与其余卡片一致的扁平卡片按钮（chrome 与卡片重置按钮同源） */}
      <FileStack size={14} />
    </button>
  );
}

/** 离线报表工作面板：本地聚合 + 模板管理（模板列表/导入/编辑整合于此） */
function OfflineWorkPanel({ label, templates, templateId, onTemplateChange, format, periodLabel, scopeLabel, busy, onRequestUpload, onUpdateTemplate, onRemoveTemplate, onGenerate, onClose }: {
  readonly label: string;
  readonly templates: readonly ReportTemplate[];
  readonly templateId: string;
  readonly onTemplateChange: (id: string) => void;
  readonly format: ReportFormat;
  readonly periodLabel: string;
  readonly scopeLabel: string;
  readonly busy: boolean;
  readonly onRequestUpload: () => void;
  readonly onUpdateTemplate: (id: string, patch: { filename: string; data?: string }) => Promise<void>;
  readonly onRemoveTemplate: (id: string, name: string) => void;
  readonly onGenerate: () => void;
  readonly onClose: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editFile, setEditFile] = useState<File | null>(null);
  const [editError, setEditError] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  function beginEdit(t: ReportTemplate) {
    setEditingId(t.id);
    setEditName(t.filename);
    setEditFile(null);
    setEditError('');
  }

  async function saveEdit(id: string) {
    const name = editName.trim();
    if (!name) { setEditError('模板文件名不能为空'); return; }
    if (!/\.(xlsx|docx)$/i.test(name)) { setEditError('仅支持 .xlsx / .docx 模板文件'); return; }
    if (editFile && !/\.(xlsx|docx)$/i.test(editFile.name)) { setEditError('仅支持 .xlsx / .docx 模板文件'); return; }
    setEditSaving(true);
    setEditError('');
    try {
      let data: string | undefined;
      if (editFile) {
        const buf = await editFile.arrayBuffer();
        data = bytesToBase64(new Uint8Array(buf));
      }
      await onUpdateTemplate(id, data === undefined ? { filename: name } : { filename: name, data });
      setEditingId(null);
      setEditFile(null);
    } catch (e) {
      setEditError(e instanceof Error ? e.message : String(e));
    } finally {
      setEditSaving(false);
    }
  }

  return (
    <div style={{ flex: '1 1 320px', border: '1px solid var(--accent)', borderRadius: 10, padding: 14, background: 'var(--card-bg)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-l)', fontWeight: 600, marginBottom: 4 }}>
        <FileSpreadsheet size={15} style={{ color: 'var(--accent)' }} /> {label} · 工作面板
        <span style={{ flex: 1 }} />
        <button type="button" onClick={onClose} className="tbtn-anim" title="收起工作面板" aria-label={`收起 ${label}工作面板`}
          style={{ border: '1px solid var(--border-strong)', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: 'pointer', fontSize: 'var(--fs-xs)', padding: '1px 6px' }}>收起 ↑</button>
      </div>
      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 10 }}>本地聚合本周期任务数据，按模板或标准版式直接合成文件，无需联网。</div>
      <div style={{ marginBottom: 12 }}>
        <div style={labelStyle}>模板</div>
        <select aria-label="报表模板" value={templateId} onChange={(e) => onTemplateChange(e.target.value)} style={{ ...fieldStyle, width: '100%' }}>
          <option value="">标准模板（内置 skill）</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.filename}</option>)}
        </select>
        {templateId === '' && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
            使用内置 skill「{SKILL_BY_FORMAT[format]}」生成标准版式
          </div>
        )}
      </div>
      {/* T00621：模板管理整合到离线报表工作面板（导入 / 列表 / 删除） */}
      <div style={{ marginBottom: 12, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface-2, transparent)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-secondary)' }}>模板管理（{templates.length}）</span>
          <span style={{ flex: 1 }} />
          <button type="button" onClick={onRequestUpload} className="tbtn-anim"
            title="导入模板 — 选择 .xlsx / .docx 模板文件上传" aria-label="导入模板"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 'var(--fs-xs)', padding: '2px 8px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'transparent', color: 'var(--text)', cursor: 'pointer' }}>
            <Upload size={11} /> 导入模板
          </button>
        </div>
        {templates.length === 0
          ? <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无自定义模板，可导入 .xlsx/.docx 模板文件后在上方「模板」下拉中选择。</div>
          : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 120, overflowY: 'auto' }}>
              {templates.map((t) => (
                <li key={t.id} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--fs-s)', padding: '2px 0', borderBottom: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <FileSpreadsheet size={11} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.filename}</span>
                    <button type="button" onClick={() => beginEdit(t)} className="tbtn-anim"
                      title="编辑该模板" aria-label={`编辑模板 ${t.filename}`} data-t07101="edit-template-btn"
                      style={{ border: 'none', background: 'transparent', color: 'var(--accent)', cursor: 'pointer', display: 'inline-flex', padding: 0 }}>
                      <Pencil size={12} />
                    </button>
                    <button type="button" onClick={() => onRemoveTemplate(t.id, t.filename)} className="tbtn-anim"
                      title="删除该模板" aria-label={`删除模板 ${t.filename}`}
                      style={{ border: 'none', background: 'transparent', color: 'var(--danger)', cursor: 'pointer', display: 'inline-flex', padding: 0 }}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                  {editingId === t.id && (
                    <div data-t07101="template-editor" style={{ display: 'flex', flexDirection: 'column', gap: 5, padding: '6px 8px', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)' }}>
                      <input type="text" value={editName} onChange={(e) => setEditName(e.target.value)}
                        aria-label="模板文件名" data-t07101="template-name-input" placeholder="模板文件名（.xlsx / .docx）"
                        style={{ ...fieldStyle, width: '100%' }} />
                      <input type="file" accept=".xlsx,.docx" aria-label="替换模板文件（可选）" data-t07101="template-file-input"
                        onChange={(e) => setEditFile(e.target.files?.[0] ?? null)}
                        style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }} />
                      {editError && <div role="alert" data-t07101="template-edit-error" style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>{editError}</div>}
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" onClick={() => { void saveEdit(t.id); }} disabled={editSaving} className="tbtn-anim"
                          aria-label="保存模板修改" data-t07101="save-template-btn"
                          style={{ fontSize: 'var(--fs-xs)', padding: '2px 8px', borderRadius: 6, border: '1px solid var(--accent)', background: 'var(--accent)', color: '#fff', cursor: editSaving ? 'wait' : 'pointer' }}>
                          {editSaving ? '保存中…' : '保存'}
                        </button>
                        <button type="button" onClick={() => { setEditingId(null); setEditFile(null); setEditError(''); }} disabled={editSaving}
                          aria-label="取消编辑模板"
                          style={{ fontSize: 'var(--fs-xs)', padding: '2px 8px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'transparent', color: 'var(--text)', cursor: 'pointer' }}>
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
      </div>
      <FlowButton
        onClick={onGenerate}
        disabled={busy}
        title={`${label} — 本地聚合数据生成报表`}
        aria-label={`${label}：本地聚合数据生成报表`}
        loading={busy}
        loadingText="生成中…"
      >
        <><Download size={14} /> 离线生成{periodLabel}（{scopeLabel}）</>
      </FlowButton>
    </div>
  );
}

/** T00558 / PRD AI-5：生成后把摘要写入收集箱任务（状态未经服务端确认时禁用并如实标注） */
function SummaryInboxToggle({ label, view, checked, onChange }: {
  readonly label: string;
  readonly view: ResourceHintView;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const ready = view.phase === 'ready';
  const cursor = ready ? 'pointer' : 'not-allowed';
  return (
    <>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: 'var(--fs-s)', color: 'var(--text-secondary)', cursor }}
        title={`勾选后，${label}时会把洞察摘要写入「收集箱」项目的一条待办任务（便于后续跟进）`}>
        <input type="checkbox" checked={checked} disabled={!ready} style={{ cursor }}
          onChange={(e) => onChange(e.target.checked)} />
        {' '}
        生成后把摘要写入收集箱任务
      </label>
      <ResourceHint view={view} label="摘要写入收集箱开关状态" showLoading style={{ marginLeft: 6 }} />
    </>
  );
}

/** AI 报表工作面板：AI 洞察 + 内置技能说明 + 预估确认门 + 结果下载/找回 */
function AiLiveWorkPanel({ label, format, periodLabel, aiStreaming, aiDown, aiPreflighting, readiness, aiEstimate, aiResult, aiAttemptFailed, lastArtifact, summaryView, summaryChecked, onSummaryChange, usageRevision, onClose, onPreflight, onGenerate, onCancelEstimate, onDownload }: {
  readonly label: string;
  readonly format: ReportFormat;
  readonly periodLabel: string;
  readonly aiStreaming: boolean;
  readonly aiDown: boolean;
  readonly aiPreflighting: boolean;
  readonly readiness: AiReadiness | null;
  readonly aiEstimate: ReportAiPreflight | null;
  readonly aiResult: Parameters<typeof AiResultDownload>[0]['aiResult'] | null;
  readonly aiAttemptFailed: boolean;
  readonly lastArtifact: ReportArtifactView | null;
  readonly summaryView: ResourceHintView;
  readonly summaryChecked: boolean;
  readonly onSummaryChange: (checked: boolean) => void;
  readonly usageRevision: number;
  readonly onClose: () => void;
  readonly onPreflight: () => void;
  readonly onGenerate: () => void;
  readonly onCancelEstimate: () => void;
  readonly onDownload: () => Promise<void>;
}) {
  return (
    <div style={{ flex: '1 1 320px', border: '1px solid var(--accent)', borderRadius: 10, padding: 14, background: 'var(--card-bg)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-l)', fontWeight: 600, marginBottom: 4 }}>
        <Sparkles size={15} style={{ color: 'var(--accent)' }} /> {label} · 工作面板
        <span style={{ flex: 1 }} />
        <button type="button" onClick={onClose} className="tbtn-anim" title="收起工作面板" aria-label={`收起 ${label}工作面板`}
          style={{ border: '1px solid var(--border-strong)', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: 'pointer', fontSize: 'var(--fs-xs)', padding: '1px 6px' }}>收起 ↑</button>
      </div>
      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 10 }}>
        结合真实任务数据调用 AI 生成洞察，按内置 skill 版式智能合成；洞察生成过程在右侧 AI 控制台实时滚动展示。
      </div>
      {/* T00621：内置技能整合到 AI 报表工作面板 */}
      <div style={{ marginBottom: 12, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface-2, transparent)' }}>
        <div style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>内置技能（标准版式依据）</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-s)', color: 'var(--text)' }}>
          <Sparkles size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <code style={{ fontSize: 'var(--fs-s)', color: 'var(--accent)' }}>{SKILL_BY_FORMAT[format]}</code>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            — 当前报表格式 {format.toUpperCase()} 对应的内置版式技能；AI 生成时按该 skill 的标准结构组织内容
          </span>
        </div>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 6 }}>
          切换上方「报表格式」即自动匹配对应技能：xlsx-trae / docx-trae / pdf-trae / pptx-trae
        </div>
      </div>
      <div style={{ marginBottom: 12, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        AI 工具统一使用「模型菜单」的默认整理工具（无需在此重复选择）。
      </div>
      <FlowButton
        onClick={onPreflight}
        disabled={aiStreaming || aiDown || aiPreflighting}
        title={aiDown ? aiBlockedTitle(readiness, `${label} — 结合任务数据调用 AI 生成${periodLabel}`) : `${label} — 先预估用量与耗时，确认后再生成${periodLabel}`}
        aria-label={`${label}：先预估用量与耗时再生成${periodLabel}`}
        loading={aiPreflighting}
        loadingText="正在预估…"
      >
        <><Sparkles size={14} /> {label}</>
      </FlowButton>
      {/* T03242（AI-102①⑤⑥）：预检结果 + 确认门——不点「开始生成」不会发起调用 */}
      {aiEstimate && !aiStreaming && !aiResult && (
        <AiEstimateConfirm
          view={aiEstimate}
          label={label}
          busy={aiPreflighting}
          onConfirm={onGenerate}
          onCancel={onCancelEstimate}
        />
      )}
      <SummaryInboxToggle label={label} view={summaryView} checked={summaryChecked} onChange={onSummaryChange} />
      {/* AI 洞察已移至右侧控制台流式展示，左侧仅在生成成功后保留下载入口 */}
      {aiResult && <AiResultDownload aiResult={aiResult} onDownload={onDownload} periodLabel={periodLabel} />}
      {/* T03240（AI-101 ④）：无当次结果时给出上一次产物的找回入口（刷新/重进后仍在） */}
      {!aiResult && lastArtifact && !aiAttemptFailed && (
        <div data-t03240="artifact-restore" style={{ marginTop: 12, borderTop: '1px solid var(--surface-2)', paddingTop: 10 }}>
          <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text-secondary)' }}>
            上一次生成的{periodLabel}产物«{lastArtifact.filename}»（从任务记录恢复）
          </div>
          <ArtifactStrip artifact={lastArtifact} />
          {lastArtifact.provenanceView && <ProvenancePanel provenance={lastArtifact.provenanceView} />}
        </div>
      )}
      {/* T03243（AI-102④）：ai_usage 按卡回看实际值（刷新/重进后仍可查） */}
      <ReportUsageLookback revision={usageRevision} />
    </div>
  );
}

/** 周报/报表页面：按周期与格式生成报表，支持模板导入与管理 */
export function ReportPage() {
  // 用户选项与已产生结果改为会话级持久化（useSessionState）：切换页面返回后仍保留选择与上次分析结果
  const [period, setPeriod] = useSessionState<'day' | 'week' | 'month'>('report.period', 'week');
  const [format, setFormat] = useSessionState<ReportFormat>('report.format', 'xlsx');
  // T02201：项目列表走统一容错层（加载中/失败可见 + 重试；空范围仍是合法的「全部项目」口径，故只显式提示不锁死）
  const projectList = useProjectList();
  const { projects } = projectList;
  // T02165：项目范围多选（sessionStorage 键 report.projects）；空数组 = 全部项目（与原单选「全部项目」口径一致），
  // 勾选顺序即报表与 AI 里的项目分块顺序。
  // T09234：AI 控制台「范围：」与顶栏项目脱节——改用工作区跟随状态：
  // 顶栏切换项目 → 范围同步为新项目（顶栏「全部项目」→ 空数组）；同一工作区周期内仍保留用户在工具条「范围」里的手动多选。
  const [projectIds, setProjectIds] = useWorkspaceProjectIds('report.projects', projects);
  // T06770：能力卡片有自己的范围状态——默认等于顶栏当前工作区，顶栏切换时自动跟随；
  // 与顶部「范围」并存：卡片内改范围只写回能力卡片范围，不改写顶部报表范围。
  const [cardProjectIds, setCardProjectIds] = useWorkspaceProjectIds('report.cardProjects', projects);
  const cardProjectId = cardProjectIds[0] ?? '';
  const templateWorkspacePath = projectWorkspacePath(cardProjectId, projects);
  // 顶部报表范围首项（projectId）仅服务就绪任务推荐与离线/AI 周报计时样本；
  // 能力卡片的单项目目标统一由 cardProjectId 驱动，两者不互相覆盖。
  const projectId = projectIds[0] ?? '';
  // T01058-FR1.3：就绪任务推荐——deps 前置均完成的执行行（跟随工作台项目选择刷新）
  const [readyPlans, setReadyPlans] = useState<ReadyPlanRow[]>([]);
  // T09225：质保运维项目作用域不请求 /api/plans/ready（质保项目不适用项目计划）
  const mainPanelProject = projects.find((p) => p.id === projectIds[0]) ?? undefined;
  const mainPanelIsMaintenance = mainPanelProject?.project_type === 'maintenance'
    || (projectIds.length === 0 && projects.length > 0 && projects.every((p) => p.project_type === 'maintenance'));
  useEffect(() => {
    if (!projectId || mainPanelIsMaintenance) { setReadyPlans([]); return; }
    let alive = true;
    void api.get<ReadyPlanRow[]>(`/plans/ready?projectId=${encodeURIComponent(projectId)}&limit=2`)
      .then((rows) => { if (alive) setReadyPlans(Array.isArray(rows) ? rows : []); })
      .catch(() => { if (alive) setReadyPlans([]); });
    return () => { alive = false; };
  }, [projectId, mainPanelIsMaintenance]);
  const [templates, setTemplates] = useState<ReportTemplate[]>([]);
  const [templateId, setTemplateId] = useSessionState('report.template', '');
  const [busy, setBusy] = useState(false);
  // T01038：离线生成卡片的本地计时（短时任务，页面卸载即清空；长任务见下方模块级 store）
  const [offlineStartedAt, setOfflineStartedAt] = useState<number | undefined>(undefined);
  const [offlineFinal, setOfflineFinal] = useState<number | undefined>(undefined);
  // T03241（AI-101⑥）：本次生成失败后隐藏「上一次产物」找回块——避免把旧路径读成本次失败的产物
  const [aiAttemptFailed, setAiAttemptFailed] = useState(false);
  // T03242（AI-102）：生成前预检结果——用户确认后才发起；周期/格式/范围一变就作废，避免拿旧预估去生成
  const [aiEstimate, setAiEstimate] = useState<ReportAiPreflight | null>(null);
  const [aiPreflighting, setAiPreflighting] = useState(false);
  // T03243（AI-102④）：每次生成完成后递增，驱动 ai_usage 回看刷新
  const [usageRevision, setUsageRevision] = useState(0);
  // S2004：流式回调里只传这一层已稳定的回调，不在回调内再嵌三层箭头
  const clearAiEstimate = useCallback(() => setAiEstimate(null), []);
  const bumpUsage = useCallback(() => setUsageRevision((v) => v + 1), []);
  // 文档区收起态：为让 AI 控制台全屏浏览，提供收起/展开动态按钮切换左侧文档区显隐
  const [splitCollapsed, setSplitCollapsed] = useState(false);
  // T00816：AI 控制台收起态——与文档区互为反操作（收起控制台让左侧文档区全屏），二者互斥避免两侧同隐的空屏
  const [consoleCollapsed, setConsoleCollapsed] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // AI 周报：AI 工具选择会话级保留；生成运行态打入模块级 store（useReportStream），
  // 以便切页期间 SSE 照常写入、返回后立即恢复进度（见 reportStream.ts 设计说明）
  // T00569 二轮：AI 项目计划导入面板展开态
  // T00769 二轮：五个工作面板的展开态统一改为会话级持久化 —— 反馈「点击展开工作面板需要页面切换状态保持」，
  // 此前 useState 在切页卸载组件后丢失，切回即收起（生成/填写中途切页回到面板会看不到内容与进度）。
  const [showAiImport, setShowAiImport] = useSessionState('report.showAiImport', false);
  // T00621：三卡片各自的工作面板展开态（互斥，保持左侧简洁）
  const [showOffline, setShowOffline] = useSessionState('report.showOffline', false);
  const [showAiLive, setShowAiLive] = useSessionState('report.showAiLive', false);
  // T00662：从 PRD 导入面板展开态（与其余三卡互斥）
  const [showPrdImport, setShowPrdImport] = useSessionState('report.showPrdImport', false);
  // T00769：原始需求生成 PRD 面板展开态（插在「从 PRD 导入项目计划」前一位，与其余卡片互斥）
  const [showPrdGen, setShowPrdGen] = useSessionState('report.showPrdGen', false);
  // T01492：从 PRD 生成测试用例面板展开态（第 6 张卡，与其余卡片互斥）
  const [showTcGen, setShowTcGen] = useSessionState('report.showTcGen', false);
  // T02107（PRD FR-1.3）：项目启动会 PPT 面板展开态（第 7 张卡）——同样走会话级持久化，
  // 生成是分钟级长任务，切页返回必须回到展开态，否则用户看不到进行中的大纲与进度
  const [showKickoffPpt, setShowKickoffPpt] = useSessionState('report.showKickoffPpt', false);
  // T02857：阶段性项目总结汇报 PPT 面板展开态（第 8 张卡，互斥）——分钟级长任务，切页返回要回到展开态
  const [showSummaryPpt, setShowSummaryPpt] = useSessionState('report.showSummaryPpt', false);
  // T02872（PRD §6.1）：代码评审会议讲稿面板展开态（第 9 张卡，互斥）——生成分钟级长任务，切页返回要回到展开态
  const [showReviewLecture, setShowReviewLecture] = useSessionState('report.showReviewLecture', false);
  // T03366（八期 §3.3.1）：Git 增量资产提取面板展开态（第 10 张卡，插在讲稿卡之后，互斥）。
  // 范围由页面层持有（useGitScope → 会话键 git.scope）：卡片要按「环境是否就绪」出 blocked 视觉，
  // 面板要出同一份范围——两处各存一份必然漂移，故由本页单存单向下传。
  const [showGitExtract, setShowGitExtract] = useSessionState('report.showGitExtract', false);
  const [gitScope, setGitScope] = useGitScope(projects);
  /** T03366：面板取数后上抛的「环境不可用」（非仓库 / 无 git）——这类只有服务端知道，页面层无从算 */
  const [gitEnvDown, setGitEnvDown] = useState(false);
  // T03377（八期 §3.4.2）：Sonar 质量扫描面板展开态（第 11 张卡，插在提取卡之后，互斥）。
  // 范围不另存一份——PRD 要求与提取卡互相沿用，故复用上面那份 git.scope。
  const [showSonarScan, setShowSonarScan] = useSessionState('report.showSonarScan', false);
  /** T06641（十一期）：JMeter 性能测试面板展开态（第 12 张卡，紧随 Sonar 之后，互斥） */
  const [showJmeterPerf, setShowJmeterPerf] = useSessionState('report.showJmeterPerf', false);
  /** T06685（十一期）：Jenkins 流程编排面板展开态（第 13 张卡，紧随 JMeter 之后，互斥） */
  const [showJenkinsPipeline, setShowJenkinsPipeline] = useSessionState('report.showJenkinsPipeline', false);
  /** T06685：Jenkins settings 门禁——configured && healthy 才点亮卡片；失败按未就绪灰化 */
  const [jenkinsReady, setJenkinsReady] = useState(false);
  /** T03377：缺 scanner / Java / 服务器地址 / projectKey 由面板探测后上抛（页面层不重复探测，两处探测会打两次子进程） */
  const [sonarEnvDown, setSonarEnvDown] = useState(false);
  /** T06641：JMeter 卡环境缺失由面板探测后上抛（页面层不重复探测） */
  const [jmeterEnvDown, setJmeterEnvDown] = useState(false);
  // T06685：卡片门禁取一次 settings 快照；用户去设置后重新进入本页会刷新（不做轮询）
  useEffect(() => {
    let alive = true;
    void api.get<{ configured: boolean; healthy: boolean }>('/settings/jenkins')
      .then((v) => { if (alive) setJenkinsReady(Boolean(v.configured && v.healthy)); })
      .catch(() => { if (alive) setJenkinsReady(false); });
    return () => { alive = false; };
  }, []);
  // T00908：「已上传 PRD 文档」弹层展开态 + 导入面板强制重挂载计数（选择文档后递增 key 触发面板重挂，
  //          使 useSessionState 重新读取 sessionStorage 中的目标项目与 docId，保证自动带入生效）
  // T06008：能力卡片视图偏好——全量/常用双视图、收藏集合、卡片顺序全部走 localStorage，刷新/重开保持。
  const [cardView, setCardView] = usePersistentState<'all' | 'favorite'>('mtask.report.cards.view', 'all');
  const [cardFavorites, setCardFavorites] = usePersistentState<string[]>('mtask.report.cards.favorites', []);
  const [cardOrder, setCardOrder] = usePersistentState<string[]>('mtask.report.cards.order', []);
  // T06580：工作台两个 Sheet；默认 AI 分析能力，选择值会话级保留
  const [workbenchSheet, setWorkbenchSheet] = usePersistentState<WorkbenchSheet>('mtask.report.workbench.sheet', 'capabilities');
  const workbenchHeaderRef = useRef<HTMLDivElement>(null);
  const sheetScrollRef = useRef<Record<WorkbenchSheet, number>>({ capabilities: 0, functions: 0 });
  // T06593：记录待恢复的 Sheet，等 React 提交后再按新面板高度恢复，避免 rAF 读到旧 DOM
  const pendingSheetScrollRef = useRef<WorkbenchSheet | null>(null);
  // T06581/T06592：能力卡只向控制台递「点击意图」，job 的构造/防重留在 ReportConsole
  const [capabilityTrigger, setCapabilityTrigger] = useState<{ key: AiCapabilityKey; nonce: number; text?: string } | null>(null);
  // T06592：nonce 用单调递增计数器，避免 Date.now() 同毫秒连点得到相同值而被误判为重复
  const capabilityTriggerNonceRef = useRef(0);
  // T06581/T06586：控制台任务快照回传；卡区只读该快照派生状态，不另发轮询
  const [consoleSnapshot, setConsoleSnapshot] = useState<AiConsoleSnapshot>({
    tasks: [], activeTaskId: '__report__', chipCategory: null,
  });
  const [draggingCardKey, setDraggingCardKey] = useState<string | null>(null);
  const [dragOverCardKey, setDragOverCardKey] = useState<string | null>(null);
  const [prdDocsOpen, setPrdDocsOpen] = useState(false);
  const [prdRemountKey, setPrdRemountKey] = useState(0);
  const [aiTools, setAiTools] = useState<AITool[]>([]);
  const [aiToolId, setAiToolId] = useSessionState('report.aiTool', '');
  // T08885：控制台内手动换过模型 → 本次会话不再被「模型菜单默认项」覆盖；刷新/新会话重置为菜单默认
  const [aiToolManual, setAiToolManual] = useSessionState('report.aiToolManual', false);
  // T00558 / PRD AI-5：周报摘要写入收集箱开关（服务端 report.aiSummaryToInbox）——开关状态持久于服务端
  // T02213：取值改走可见失败态层。此前 GET 失败被 `.catch(() => undefined)` 吞掉，界面按初始 false
  // 渲染成「后端是关的」——而真实值可能是开的，回显与后端不一致会直接误导一次生成结果的去向。
  const summaryInboxView = useResource<{ enabled: boolean }>(() => api.get<{ enabled: boolean }>('/settings/ai-summary-inbox'));
  const summaryToInbox = summaryInboxView.data?.enabled ?? false;
  // T01038：订阅各模块级 store 的运行态，供卡片统一状态徽标 + 导航 Tab 旋转指示共用（跨 Tab 切换天然保持）
  const { streaming: aiStreaming, logs: aiLogs, streamText: aiStreamText, result: aiResult, startedAt: reportStartedAt, finalElapsed: reportFinal } = useReportStream();
  // T03240（AI-101 ④）：刷新/重进后从任务记录找回上一次产物——读 ai_artifacts 最近一份持久副本；
  // 取数失败不打断页面（找回是辅助入口，不该把主流程拖成错误态）
  const [lastArtifact, setLastArtifact] = useState<ReportArtifactView | null>(null);
  useEffect(() => {
    let alive = true;
    api.get<{ ok: boolean; artifacts: ReportArtifactView[] }>('/report/artifacts?cardKey=ai.weekly_report&limit=1')
      .then((r) => { if (alive) setLastArtifact(r.artifacts?.[0] ?? null); })
      .catch(() => { /* 忽略：无历史产物或接口异常时保持空 */ });
    return () => { alive = false; };
  }, []);
  // T03242（AI-102①）：周期/格式/范围一变就作废旧预估——预估与生成必须同一口径，不拿旧数字确认新范围
  useEffect(() => { setAiEstimate(null); }, [period, format, projectIds]);
  const prdSnap = usePrdGen();
  const tcSnap = useTestCaseGen(); // T01492：测试用例生成卡片运行状态供徽标共用
  const kfSnap = useKickoffPpt(); // T02109：启动会 PPT 卡片运行状态供徽标共用
  const sumSnap = useSummaryPpt(); // T02857：总结汇报 PPT 卡片运行状态供徽标共用
  const lectureSnap = useCodeReviewLecture(); // T02872：代码评审讲稿卡片运行状态供徽标共用
  const aiImp = useSyncExternalStore(aiImportStore.subscribe, aiImportStore.getSnapshot);
  // T03176（D-14）：AI 可用性走单源诊断（与后端 runtimeWithModel 同口径）——
  // 不可用时本页 8 张 AI 卡仍可见但禁用，页面顶部给一次原因 + 「去模型管理」修复动作。
  const readiness = useAiReadiness();
  const aiDown = aiBlocked(readiness);
  // T06588（FR-08）：卡区与控制台共用同一条不可用原因原文
  const aiUnavailableReason = aiDown ? (readiness?.reason ?? '') : '';
  // 显式选中/持久化的工具优先（控制台选择器仍在），仅在为空时落到诊断给出的可用工具，
  // 避免与用户选择打架；loadAiTools 已排除停用工具，故 aiToolId 不会指向停用项。
  const activeToolId = aiToolId || readiness?.toolId || '';

  // T03241（AI-101⑤）：提示走主题内分级组件（错误常驻且可复制/关闭），不再调用原生 alert
  const { notice, flash, dismiss: dismissNotice } = useNotice();

  // T00558：摘要写入收集箱开关（S3776：回调下沉）
  const changeSummaryInbox = (v: boolean) => {
    summaryInboxView.setData({ enabled: v });
    void api.post('/settings/ai-summary-inbox', { enabled: v }).catch((e) => {
      summaryInboxView.setData({ enabled: !v });
      flash(`开关保存失败，已回退：${e instanceof Error ? e.message : String(e)}`);
    });
  };

  // T00662：PRD 导入完成回调（S4624：内层模板抽出为变量，避免嵌套模板字符串）
  const prdImportSaved = (r: { requirements: number; plans: number; tasks: number }) => {
    const taskPart = r.tasks ? `、待办任务 ${r.tasks} 条` : '';
    flash(`PRD 导入完成：需求 ${r.requirements} 条、计划 ${r.plans} 条${taskPart}（矩阵见项目计划页「需求跟踪矩阵」）`);
  };

  // T00908：从「已上传 PRD 文档」弹层选择文档→关联到当前计划导入流程。
  // 与 PrdPanel.goImportPrd 同语义：写入目标项目与 docId 会话标记，展开并重挂导入面板，
  // 使其挂载时读取标记自动带入所选 PRD（见 PrdImportPanel 的 prd-import.docId 消费）
  const associatePrdDoc = (docId: string, filename: string) => {
    try {
      sessionStorage.setItem('prd-import.project', JSON.stringify(cardProjectId));
      sessionStorage.setItem('prd-import.docId', docId);
    } catch { /* 会话写入异常静默，不影响面板手动选择 */ }
    setShowPrdImport(true);
    setPrdRemountKey((k) => k + 1);
    setPrdDocsOpen(false);
    flash(`已关联 PRD「${filename}」——请在打开的导入面板中确认并开始解析`);
  };

  // T00769 二轮：五张卡片互斥开关统一由 togglePanel 处理。
  // 原实现各写一份 setX(!v) + 手挑几个 setY(false)，prd-import 漏关 prd-gen、两个旧卡片漏关新卡片，
  // 展开态持久化后会留下「两面板同时展开」的脏状态，故改为按 key 全量互斥。
  const panelSetters = {
    aiImport: setShowAiImport,
    offline: setShowOffline,
    aiLive: setShowAiLive,
    prdImport: setShowPrdImport,
    prdGen: setShowPrdGen,
    tcGen: setShowTcGen,
    kickoffPpt: setShowKickoffPpt,
    summaryPpt: setShowSummaryPpt,
    reviewLecture: setShowReviewLecture,
    gitExtract: setShowGitExtract,
    sonarScan: setShowSonarScan,
    jmeterPerf: setShowJmeterPerf,
    jenkinsPipeline: setShowJenkinsPipeline,
  } as const;
  type PanelKey = keyof typeof panelSetters;
  const panelOpen: Record<PanelKey, boolean> = {
    aiImport: showAiImport, offline: showOffline, aiLive: showAiLive, prdImport: showPrdImport, prdGen: showPrdGen, tcGen: showTcGen,
    kickoffPpt: showKickoffPpt,
    summaryPpt: showSummaryPpt,
    reviewLecture: showReviewLecture,
    gitExtract: showGitExtract,
    sonarScan: showSonarScan,
    jmeterPerf: showJmeterPerf,
    jenkinsPipeline: showJenkinsPipeline,
  };
  /** T03366：卡片 blocked 视觉的判据——勾了项目但没有共同工作空间（未绑定 / 跨空间）。
   *  注意与 needsAi 的 AI 不可用是两套语义：这里点击**仍展开**面板（要的就是面板里的绑定入口）。 */
  const gitWs = scopeWorkspace(projects, gitScope.projectIds);
  const gitEnvBlocked = gitWs.blocked;
  /** 环境未就绪 = 页面层能算的（未绑定 / 跨空间）+ 只有面板取数才知道的（非仓库 / 无 git） */
  const gitEnvUnready = gitEnvBlocked || gitEnvDown;
  const gitEnvText = envUnreadyText(gitEnvBlocked, gitEnvDown, '工作空间不是 Git 仓库或未找到 git 命令');
  /** T03377：Sonar 卡的 blocked 判据 = 范围侧（同一份 git.scope 的工作空间约束）+ 环境侧（面板探测的 scanner/Java/地址） */
  const sonarEnvUnready = gitEnvBlocked || sonarEnvDown;
  const sonarEnvText = envUnreadyText(gitEnvBlocked, sonarEnvDown, '缺扫描器 / Java / 服务器地址 / projectKey，展开面板查看指引');
  /** 点击卡片：已展开则收起，否则只展开它（其余全部收起） */
  function togglePanel(key: PanelKey) {
    toggleExclusive(panelSetters, panelOpen, key);
  }

  // T00908：「已上传 PRD 文档」倾斜动画按钮——无文字图标入口，置于「从 PRD 导入项目计划」卡片右上角。
  // 未选项目时不弹层，改用 flash 提示先确定范围（弹层需按项目拉取 PRD 管理视图）
  // T09225：质保运维项目在能力卡片的判定（按真实目标项目，而非只看全局 activeProject）
  const scopeIdsForCards = cardProjectIds.length > 0 ? cardProjectIds : projects.map((p) => p.id);
  const excludedMaintIds = scopeIdsForCards.filter((id) => projects.find((p) => p.id === id)?.project_type === 'maintenance');
  const excludedMaintCount = excludedMaintIds.length;
  const standardCardIds = scopeIdsForCards.filter((id) => !excludedMaintIds.includes(id));
  const allScopeMaintenance = excludedMaintCount > 0 && standardCardIds.length === 0;
  const cardTargetIsMaintenance = cardProjectId
    ? projects.find((p) => p.id === cardProjectId)?.project_type === 'maintenance'
    : allScopeMaintenance;
  const MAINT_DISABLED_SINGLE = ['prd-import', 'ai-import', 'prd-gen', 'tc-gen', 'kickoff-ppt'];
  const MAINT_DISABLED_MULTI = ['summary-ppt', 'review-lecture'];
  const maintDisabledKeys = [
    ...(cardTargetIsMaintenance ? MAINT_DISABLED_SINGLE : []),
    ...(allScopeMaintenance ? MAINT_DISABLED_MULTI : []),
  ];
  const scopedCardProjectIdsForPanels = cardProjectIds.filter((id) => !excludedMaintIds.includes(id));
  const prdDocsAction = (
    <PrdDocsActionButton hasScope={Boolean(cardProjectId)} disabled={cardTargetIsMaintenance}
      onOpen={() => setPrdDocsOpen(true)}
      onNoScope={() => flash('请先在顶部选择当前项目/工作区，再查看已上传 PRD 文档')} />
  );

  // 五张能力卡片配置（S3776：数据驱动替代五段重复 JSX）
  // T01042：有产物/草稿的四张卡提供卡片侧重置入口（共用 resetWorkbenchArtifacts 核心，效果与控制台重置一致）
  const resetArtifacts = async () => {
    const r = await resetWorkbenchArtifacts();
    if (!r.ok) flash(`重置失败：${r.error ?? '未知错误'}（本地状态已清理，可再次重置兜底）`, 'error');
  };
  // T02157：AI 报表侧文案随所选周期联动——选「月报」时不再写死显示「AI 周报生成」
  const periodLabel = PERIODS.find((p) => p.key === period)?.label ?? '周报';
  const aiReportLabel = `AI ${periodLabel}生成`;
  const offlineReportLabel = `离线${periodLabel}生成`;

  // T02190：顶部范围选择器可多选（T02165 起周报/报表链路按 projectIds 聚合），但「启动会 PPT」
  // 是**单项目工件**（一份 PPT 只属于一个项目，后端无多项目入参），面板整体取范围首个项目；
  // 「从 PRD 导入项目计划」面板自带目标项目下拉，只有卡片角标的「已上传 PRD 文档」入口取能力卡片范围首项。
  // 多选时不标注就会形成「范围显示 3 个项目、产物只按第 1 个生成」的口径分裂，
  // 故按各自真实落位分别明示（口径 1：提示优先，产物仍单项目；不改动 projectIds 语义）。
  const scopeName = projects.find((p) => p.id === cardProjectId)?.name ?? cardProjectId;
  const scopeNoteOf = (subject: string): string => scopedNote(subject, cardProjectIds.length, scopeName);

  // T03189（G-1）：材料准备耗时从「卡片展开」起算——只埋四类有成品下载的卡种；
  // 离线/AI 周报仍属报表范围（projectId=报表范围首项）；kickoff/summary 已改由能力卡片范围驱动。
  const openOfflineTiming = () => { void startMaterialTiming('offline-report', projectId); };
  const openAiReportTiming = () => { void startMaterialTiming('ai-report', projectId); };
  const openKickoffTiming = () => { void startMaterialTiming('kickoff-ppt', cardProjectId); };
  const openSummaryTiming = () => { void startMaterialTiming('summary-ppt', cardProjectId); };

  const reportCards: ReportCardCfg[] = [
    { key: 'ai-import', needsAi: true, icon: <ReportCardIcon name="ai-import" />, title: 'AI 项目计划导入',
      desc: '上传 Excel/需求文档，AI 解析为项目计划草稿（工期/依赖/负责人），确认后批量入库',
      hint: 'AI 项目计划导入 — 上传 Excel/需求文档，AI 解析为计划草稿并批量入库（本页直接执行）', aria: 'AI 项目计划导入',
      open: showAiImport,
      onReset: resetArtifacts,
      onToggle: () => togglePanel('aiImport') },
    // T06579（FR-01A）：离线周报生成 / AI 周报生成已迁至 AI 分析能力 Sheet 的「周报生成」组，
    // 功能卡片 Sheet 只保留其余 9 张；原 work 面板与生成逻辑不变。
    { key: 'prd-gen', needsAi: true, icon: <ReportCardIcon name="prd-gen" />, title: '原始需求生成 PRD',
      desc: '上传原始需求（Word/Excel/Markdown/文本），内置技能结合源码上下文生成 PRD + 待确认问题，确认后录入 PRD 管理视图',
      hint: '原始需求生成 PRD — 上传原始需求文件，内置技能结合项目源码上下文生成标准化 PRD 与待确认问题，确认后录入 PRD 管理视图', aria: '原始需求生成 PRD',
      open: showPrdGen,
      onReset: resetArtifacts,
      onToggle: () => togglePanel('prdGen') },
    { key: 'prd-import', needsAi: true, icon: <ReportCardIcon name="prd-import" />, title: '从 PRD 导入项目计划',
      desc: withScopeNote('AI 拆分 WBS + 逐条提取需求 → 生成计划与需求跟踪矩阵（可选同步待办任务）',
        multiProjectNote(`角标「已上传 PRD 文档」只列首个项目「${scopeName}」的文档；导入目标项目以面板内下拉为准`, cardProjectIds.length)),
      hint: '从 PRD 导入项目计划 — 上传 PRD（Word/Excel/Markdown/文本/PDF），AI 拆分 WBS 并逐条提取需求，确认后导入计划与需求跟踪矩阵', aria: '从 PRD 导入项目计划',
      open: showPrdImport,
      action: prdDocsAction,
      onReset: resetArtifacts,
      onToggle: () => togglePanel('prdImport') },
    { key: 'tc-gen', needsAi: true, icon: <ReportCardIcon name="tc-gen" />, title: '从 PRD 生成测试用例',
      desc: '选择内部 PRD 或上传需求文档，内置技能拆分需求 + 分块生成用例 + 覆盖校验，草稿确认后入库（同一 PRD 重跑幂等）',
      hint: '从 PRD 生成测试用例 — 内部 PRD 文档或外部上传，内置技能 testcase-generate 结合项目源码上下文生成用例草稿，勾选确认后入库', aria: '从 PRD 生成测试用例',
      open: showTcGen,
      onReset: resetArtifacts,
      onToggle: () => togglePanel('tcGen') },
    // T02107（PRD FR-1.1/1.2）：第 7 张卡——数组尾部追加，标题/描述/hint 逐字取 PRD 口径，
    // 复用 ReportCard 与既有图标风格（色值只走 CSS 变量，不新造卡片组件）
    { key: 'kickoff-ppt', needsAi: true, icon: <ReportCardIcon name="kickoff-ppt" />, title: '启动会 PPT 生成',
      desc: withScopeNote('按项目资料自动装配 Kickoff 材料（原生可编辑 .pptx）', scopeNoteOf('本卡片')),
      hint: '需 PRD/需求矩阵/计划至少各 1 条', aria: '启动会 PPT 生成',
      open: showKickoffPpt,
      onOpen: openKickoffTiming,
      onReset: resetArtifacts,
      onToggle: () => togglePanel('kickoffPpt') },
    // T02857（PRD-阶段性项目总结汇报PPT §3.1 FR-1.1）：第 8 张卡——文案逐字取 PRD 口径；
    // 与 kickoff 的单项目口径不同，本卡片的多项目合并产物是 T02190 的首个例外（A-6），范围默认跟随当前工作区
    { key: 'summary-ppt', needsAi: true, icon: <ReportCardIcon name="summary-ppt" />, title: '阶段总结 PPT 生成',
      desc: withScopeNote('按汇报周期与项目范围自动装配阶段总结汇报材料（原生可编辑 .pptx）',
        multiProjectNote(`合并版：${cardProjectIds.length} 个项目将在同一份 deck 内分区呈现`, cardProjectIds.length)),
      hint: '周期内至少有 1 个项目有活动数据', aria: '阶段总结 PPT 生成',
      open: showSummaryPpt,
      onOpen: openSummaryTiming,
      onReset: resetArtifacts,
      onToggle: () => togglePanel('summaryPpt') },
    // T02872（PRD §1 术语表「卡位冲突声明」）：本卡与总结汇报卡同争尾部位，PRD 已按落地时点定序——
    // 总结汇报先落地为第 8 张，本卡为第 9 张，标题逐字取 PRD §1 口径（T03300 起精简为「代码评审讲稿生成」），不改写、不顶替。
    { key: 'review-lecture', needsAi: true, icon: <ReportCardIcon name="review-lecture" />, title: '代码评审讲稿生成',
      desc: withScopeNote('按评审范围采集阶段性增量（Git Diff / Commit 日志），装配可直接照念的八段评审会议讲稿——左 diff、右讲稿、锚点可定位',
        multiProjectNote(`多项目：按「总-分-总」装配，每项目独立成章（${cardProjectIds.length} 个项目）`, cardProjectIds.length)),
      hint: '项目已配置工作空间路径，或可粘贴 patch 走降级通道', aria: '代码评审讲稿生成',
      open: showReviewLecture,
      onReset: resetArtifacts,
      onToggle: () => togglePanel('reviewLecture') },
    // T03366（八期 §3.3.1）：第 10 张卡——位置逐字按 PRD「插在代码评审会议讲稿之后」；
    // needsAi=false（纯 Git 只读取数与打包，不消耗模型额度），故不进 aiBlocked 那条链路。
    // 环境未就绪时卡片呈 blocked 视觉但**仍可展开**（用户要的就是面板里的绑定入口），
    // 文案用自有口径，不套 AiUnavailableHint（语义不同：那是额度/配置问题，这是工作空间问题）。
    { key: 'git-extract', needsAi: false, icon: <ReportCardIcon name="git-extract" />, title: 'Git 增量资产提取',
      desc: withScopeNote('按勾选任务提取增量资产：源文件包（zip，保留目录结构）/ Excel 清单 / Markdown 清单——只读采集，不动被采集仓库',
        gitEnvText),
      hint: '任务需已回写 commit id；多项目必须同一工作空间；单次上限 2000 文件 / 50MB', aria: 'Git 增量资产提取',
      open: showGitExtract,
      blockedVisual: gitEnvUnready,
      toneText: gitEnvBlocked ? GIT_TONE_NO_WORKSPACE : GIT_TONE_OTHER,
      onToggle: () => togglePanel('gitExtract') },
    // T03377（八期 §3.4.2）：第 11 张卡——位置逐字按 PRD「插在 Git 增量资产提取之后」；
    // needsAi=false（扫描走本地 scanner 子进程，不消耗模型额度）；blocked 视觉与提取卡同语义：
    // 点击照常展开，因为修复入口（去设置页配 projectKey / 扫描器路径）就在面板里。
    { key: 'sonar-scan', needsAi: false, icon: <ReportCardIcon name="sonar-scan" />, title: 'Sonar 质量扫描',
      desc: withScopeNote('对任务关联提交的内容快照发起 SonarQube 扫描：七阶段进度 + 按严重度分组结果 + 高危问题自动回写为待办子任务——只扫快照，不动工作树',
        sonarEnvText),
      hint: '需已配置服务器地址 / 扫描器 / Java 与项目 projectKey；单次并发上限默认 1（可调 2），超限不排队', aria: 'Sonar 质量扫描',
      open: showSonarScan,
      blockedVisual: sonarEnvUnready,
      toneText: gitEnvBlocked ? SONAR_TONE_NO_WORKSPACE : SONAR_TONE_OTHER,
      onToggle: () => togglePanel('sonarScan') },
    // T06641（十一期 PRD §5.1 / AC-01）：第 12 张卡，紧随 Sonar 之后；needsAi=false，压测是确定性执行。
    // 标题/描述/hint 逐字取 §5.1（JMETER_CARD_META 单一来源，设置页与门禁共用）。
    { key: 'jmeter-perf', needsAi: false, icon: <ReportCardIcon name="jmeter-perf" />, title: JMETER_CARD_META.title,
      desc: withScopeNote(JMETER_CARD_META.desc,
        jmeterEnvDown ? '环境不可用：未找到 JMeter/Java 或 Python，展开面板查看回退指引' : ''),
      hint: JMETER_CARD_META.hint, aria: JMETER_CARD_META.title,
      open: showJmeterPerf,
      blockedVisual: jmeterEnvDown,
      toneText: jmeterEnvDown ? '未找到 JMeter，将回退 Python 回放模式' : '',
      onToggle: () => togglePanel('jmeterPerf') },
    // T06685（十一期 PRD §5.1 / AC-02）：第 13 张卡，紧随 JMeter 之后；needsAi=false，模板渲染/校验是确定性执行。
    // 门禁只看 settings（configured && healthy），未就绪灰化但可展开查看引导，不弹错误框。
    { key: 'jenkins-pipeline', needsAi: false, icon: <ReportCardIcon name="jenkins-pipeline" />, title: 'Jenkins 流程编排',
      desc: withScopeNote('按固定 served 模板生成 Jenkinsfile → 预览/行级校验 → 创建或更新 Job → 构建日志与审计', jenkinsReady ? '' : '环境未就绪：先到设置 → Jenkins 完成四项检测'),
      hint: 'Jenkins 流程编排 — 固定 served 模板、9 阶段、Windows Agent；五步向导完成仓库采集、参数配置、脚本预览与 Job 创建/更新',
      aria: 'Jenkins 流程编排',
      open: showJenkinsPipeline,
      blockedVisual: !jenkinsReady,
      toneText: jenkinsReady ? '' : JENKINS_TONE_DOWN,
      onToggle: () => togglePanel('jenkinsPipeline') },
  ];

  // T06008：顺序还原——localStorage 里的旧顺序优先，已下线的新卡片自动追加到末尾，避免历史配置把新能力吞掉。
  const defaultCardKeys = reportCards.map((c) => c.key);
  const orderedReportCards = [
    ...cardOrder.filter((k) => defaultCardKeys.includes(k)),
    ...defaultCardKeys.filter((k) => !cardOrder.includes(k)),
  ]
    .map((k) => reportCards.find((c) => c.key === k))
    .filter((c): c is ReportCardCfg => Boolean(c));
  const effectiveCardView = cardView === 'favorite' ? 'favorite' : 'all';
  const favoriteCount = orderedReportCards.filter((c) => cardFavorites.includes(c.key)).length;
  const visibleReportCards = effectiveCardView === 'favorite'
    ? orderedReportCards.filter((c) => cardFavorites.includes(c.key))
    : orderedReportCards;

  const toggleCardFavorite = (key: string) => {
    setCardFavorites((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };
  const startCardDrag = (e: DragEvent<HTMLSpanElement>, key: string) => {
    setDraggingCardKey(key);
    setDragOverCardKey(null);
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', key);
    } catch { /* 老浏览器可能限制 dataTransfer，拖拽状态仍由本地 state 兜底 */ }
  };
  const endCardDrag = () => {
    setDraggingCardKey(null);
    setDragOverCardKey(null);
  };
  const overCard = (e: DragEvent<HTMLDivElement>, key: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverCardKey(draggingCardKey && key !== draggingCardKey ? key : null);
  };
  const dropCard = (e: DragEvent<HTMLDivElement>, targetKey: string) => {
    e.preventDefault();
    const fromKey = e.dataTransfer.getData('text/plain') || draggingCardKey;
    if (fromKey && fromKey !== targetKey) {
      const keys = orderedReportCards.map((c) => c.key);
      const fromIndex = keys.indexOf(fromKey);
      const targetIndex = keys.indexOf(targetKey);
      if (fromIndex >= 0 && targetIndex >= 0) {
        const next = [...keys];
        next.splice(fromIndex, 1);
        next.splice(targetIndex, 0, fromKey);
        setCardOrder(next);
      }
    }
    endCardDrag();
  };

  // 工作面板开关回调（S3776：从 JSX 内联箭头下沉）
  const closePrdGen = () => setShowPrdGen(false);
  const prdGenSaved = (r: { issues: number }) => flash(`PRD 已录入管理视图（含问题 ${r.issues} 条）——可在「项目管理」页的 PRD 管理视图中查看`);
  // T01492：从 PRD 生成测试用例面板关闭与导入回调
  const closeTcGen = () => setShowTcGen(false);
  const tcImported = (r: { imported: number }) => flash(`已导入 ${r.imported} 条测试用例——可在「项目管理 → 测试用例视图」查看`);
  const closePrdImport = () => setShowPrdImport(false);
  const closeAiImport = () => setShowAiImport(false);
  const aiImportSaved = (n: number) => flash(`AI 导入完成：已创建 ${n} 条计划（可在「项目计划」查看）`);
  // T02108（PRD §5.2）：启动会面板关闭 + 校验清单深链落位——深链走「确保展开」而非卡片点击的 toggle
  //（面板已展开时 toggle 会把它收起，用户点「去补充」反而看不到入口）；互斥仍复用 togglePanel 单一口径
  const closeKickoffPpt = () => setShowKickoffPpt(false);
  const openCard = (key: 'prd-import' | 'tc-gen') => {
    const panel: PanelKey = key === 'prd-import' ? 'prdImport' : 'tcGen';
    if (panelOpen[panel]) return;
    togglePanel(panel);
    flash(key === 'prd-import' ? '已切到「从 PRD 导入项目计划」——补齐 PRD 与需求矩阵后回到启动会卡片重开校验' : '已切到「从 PRD 生成测试用例」——生成用例后回到启动会卡片重开校验');
  };

  // T01038：统一各能力卡片运行状态徽标——按 store 运行态推导状态/起始时间/最终耗时，集中映射避免散落。
  // ai-import 与 prd-import 共用 aiImportStore（kind: 'plan'|'prd'）；offline 仅本地短时计时。
  const cardStatus = (key: string): { status: RunStatus; startedAt?: number; finalElapsed?: number } => cardStatusOf(key, {
    aiStreaming,
    aiStartedAt: reportStartedAt,
    aiFinalElapsed: reportFinal,
    prd: prdSnap,
    tc: tcSnap,
    kickoff: kfSnap,
    summary: sumSnap,
    lecture: lectureSnap,
    aiImport: aiImp,
    offline: { busy, startedAt: offlineStartedAt, finalElapsed: offlineFinal },
  });

  const loadTemplates = useCallback(async () => {
    try {
      setTemplates(await api.get<ReportTemplate[]>('/report/templates'));
    } catch {
      setTemplates([]);
    }
  }, []);

  // 加载已配置模型的 AI 工具，供 AI 周报生成使用。
  // T00534：统一以模型菜单配置为准——默认取「默认整理」工具（isDefaultOrganize），而非列表首项；
  // T08885：已有合法选择（会话内切换过模型）时保留，避免每次进页/刷新被重置回同一个模型。
  const loadAiTools = useCallback(async () => {
    try {
      const list = await api.get<AITool[]>('/aitools');
      // T03176：排除停用工具——此前只筛 model，停用但仍带 model 的工具会被选成默认，运行时直接报「未配置」
      const valid = list.filter((t) => t.model && t.enabled !== false);
      setAiTools(valid);
      const preferred = valid.find((t) => t.isDefaultOrganize) ?? valid[0];
      if (!preferred) return;
      setAiToolId((prev) => {
        // 当前选择已失效（被停用/删除）→ 必回落到菜单默认；未手动选择 → 始终跟随菜单默认
        if (!prev || !valid.some((t) => t.id === prev)) return preferred.id;
        return aiToolManual ? prev : preferred.id;
      });
    } catch { /* 工具列表加载失败静默：aiToolId 为空时由 UI 提示先配置模型 */ }
  }, [setAiToolId, aiToolManual]);

  useEffect(() => {
    void loadTemplates();
    void loadAiTools();
  }, [loadTemplates, loadAiTools]);

  /** T06088：控制台模型选择旁切换上下文容量，原位更新并立即持久化，避免重拉列表重置当前选择。 */
  async function changeAiToolContext(targetId: string, capacity: string) {
    const target = aiTools.find((t) => t.id === targetId);
    if (!target) return;
    const previous = target.model_notes;
    const modelNotes = withContextCapacity(previous, capacity);
    setAiTools((prev) => prev.map((t) => (t.id === targetId ? { ...t, model_notes: modelNotes } : t)));
    try {
      await api.patch(`/aitools/${targetId}`, { modelNotes });
      flash(`已将「${target.name}」上下文容量切换为 ${capacity}`);
    } catch (e) {
      setAiTools((prev) => prev.map((t) => (t.id === targetId ? { ...t, model_notes: previous } : t)));
      flash(`上下文容量保存失败，已回退：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** 生成报表并下载（后端按周期聚合任务数据，xlsx/docx） */
  async function generate() {
    const t0 = Date.now();
    setOfflineStartedAt(t0);
    setOfflineFinal(undefined); // T01038：新一轮开始，清除上次最终耗时
    setBusy(true);
    try {
      const { blob, filename } = await api.download('/report/generate', {
        period,
        format,
        projectIds,
        templateId: templateId || undefined,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      flash(`已生成 ${filename} 并开始下载`);
      await finishMaterialTiming('offline-report'); // T03189：成品已交付，本轮材料准备结束
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setOfflineFinal(Date.now() - t0); // T01038：保留最终耗时
    }
  }

  /** AI 周报生成（流式）：SSE 实时推送阶段日志与洞察正文到右侧控制台，完成后获得下载令牌。
   * 状态直接写入模块级 store，切换页面期间生成照常推进，返回后恢复进度。 */
  async function aiPreflight() {
    if (!activeToolId) {
      flash(aiDown && readiness ? aiToolDownText(readiness) : AI_TOOL_MISSING_DEFAULT);
      return;
    }
    setAiPreflighting(true);
    setAiAttemptFailed(false);
    try {
      const qs = new URLSearchParams({ period, format });
      if (projectIds.length > 0) qs.set('projectIds', projectIds.join(','));
      setAiEstimate(await api.get<ReportAiPreflight>(`/report/ai-preflight?${qs.toString()}`));
    } catch (e) {
      setAiEstimate(null);
      flash(`预估失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setAiPreflighting(false);
    }
  }

  async function aiGenerate() {
    if (!activeToolId) {
      // T03176：诊断已给出具体缺失项（未配置工具/全部停用/未填默认模型）时按诊断原文提示，不再泛化成一句「去配置」
      flash(aiDown && readiness ? aiToolDownText(readiness) : AI_TOOL_MISSING_DEFAULT);
      return;
    }
    // T03242/T03243：把用户确认过的那份预估整体带给服务端——偏差要与「他看到的数字」比，不能临时重算
    const confirmed = aiEstimate?.estimate;
    setAiAttemptFailed(false);
    reportStream.begin();
    // T00838：登记本次生成的 AbortController，供控制台「停止」按钮跨组件中止
    const ac = new AbortController();
    reportStream.setAbortCtrl(ac);
    let errMsg = '';
    try {
      await streamEvents(
        '/report/ai-generate-stream',
        { period, format, projectIds, toolId: activeToolId, estimate: confirmed },
        (name, payload) => {
          const frameErr = applyReportFrame(name, payload, { clearEstimate: clearAiEstimate, bumpUsage });
          if (frameErr) errMsg = frameErr;
        },
        ac.signal,
      );
      if (errMsg) throw new Error(errMsg);
      reportStream.finish();
    } catch (e) {
      // 用户「停止」主动中止：状态已由 reportStream.abort() 清空，不再追加失败日志
      const fail = classifyReportFailure(e, ac.signal.aborted);
      if (fail.aborted) return;
      flash(fail.flashText, fail.queued ? 'info' : 'error');
      if (!fail.queued) setAiAttemptFailed(true);
      reportStream.finish(fail.queued ? `并发闸排队：${fail.raw}` : `生成失败：${fail.raw}`);
    } finally {
      reportStream.setAbortCtrl(null);
    }
  }

  /** 下载 AI 生成的周报：经临时令牌从后台取回（下载即删） */
  async function aiDownload() {
    if (!aiResult) return;
    try {
      const { blob, filename } = await api.download('/report/ai-download', { token: aiResult.token, filename: aiResult.filename });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      reportStream.setResult(null);
      flash(`已下载 AI ${periodLabel} ${filename}`);
      await finishMaterialTiming('ai-report'); // T03189：成品已交付，本轮材料准备结束
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  /** 选择本地 .xlsx/.docx 模板，转 base64 上传 */
  async function uploadTemplateFile(f: File) {
    if (!/(\.xlsx|\.docx)$/i.test(f.name)) {
      flash('仅支持 .xlsx / .docx 模板文件');
      return;
    }
    const buf = await f.arrayBuffer();
    try {
      await api.post<{ ok: boolean }>('/report/templates', { filename: f.name, data: bytesToBase64(new Uint8Array(buf)) });
      await loadTemplates();
      flash(`已导入模板「${f.name}」`);
    } catch (err) {
      flash(err instanceof Error ? err.message : String(err));
    }
  }

  /** 编辑已导入模板（重命名与/或替换内容） */
  async function updateReportTemplate(id: string, patch: { filename: string; data?: string }) {
    const res = await api.patch<{ ok: boolean; template: ReportTemplate }>(`/report/templates/${encodeURIComponent(id)}`, patch);
    if (templateId === id) setTemplateId(res.template.id);
    await loadTemplates();
    flash(`已更新模板「${res.template.filename}」`);
  }

  /** 删除已导入模板 */
  async function removeTemplate(id: string, name: string) {
    try {
      await api.del(`/report/templates/${encodeURIComponent(id)}`);
      if (templateId === id) setTemplateId('');
      await loadTemplates();
      flash(`已删除模板「${name}」`);
    } catch (err) {
      flash(err instanceof Error ? err.message : String(err));
    }
  }

  /** T02165：范围摘要（全部项目 / 单项目名 / 「A + B 等 N 个项目」），生成按钮与 AI 控制台回显共用 */
  const scopeLabel = scopeSummary(projectIds.map((id) => projects.find((p) => p.id === id)?.name ?? id));

  /** T06580/T06593：切换 Sheet 前记录相对页头的滚动偏移；提交后由 effect 恢复目标面板自己的偏移 */
  const changeWorkbenchSheet = (next: WorkbenchSheet) => {
    if (next === workbenchSheet) return;
    const headerTop = workbenchHeaderRef.current?.getBoundingClientRect().top ?? 0;
    sheetScrollRef.current[workbenchSheet] = Math.max(0, -headerTop);
    pendingSheetScrollRef.current = next;
    setWorkbenchSheet(next);
  };

  // T06593（FR-01A/AC-26）：两个面板常驻只切 hidden；切回时按各自 scrollTop 恢复，控制台在面板外不重建
  useEffect(() => {
    const next = pendingSheetScrollRef.current;
    if (!next) return;
    pendingSheetScrollRef.current = null;
    const headerTop = workbenchHeaderRef.current?.getBoundingClientRect().top ?? 0;
    const viewportTop = window.scrollY + headerTop;
    const maxTop = document.documentElement.scrollHeight - window.innerHeight;
    const desired = Math.max(0, sheetScrollRef.current[next]);
    window.scrollTo({ top: Math.min(maxTop, viewportTop + desired), behavior: 'auto' });
  }, [workbenchSheet]);

  // T06595（FR-04/AC-24）：控制台全屏时 Esc 还原为并排；弹窗内 Esc 留给弹窗，不误退全屏
  useEffect(() => {
    if (!splitCollapsed) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (event.target instanceof HTMLElement && event.target.closest('[role="dialog"]')) return;
      event.preventDefault();
      setSplitCollapsed(false);
    };
    globalThis.addEventListener('keydown', onKeyDown);
    return () => globalThis.removeEventListener('keydown', onKeyDown);
  }, [splitCollapsed]);

  return (
    <section>
      {/* T06015：卡片操作按钮默认隐藏，hover/focus 时显现；触屏设备常显，避免无法操作。 */}
      <style>{`
        .card-action-bar { opacity: 0; visibility: hidden; pointer-events: none; transition: opacity .15s ease, visibility .15s ease; }
        .card-btn:hover .card-action-bar, .card-btn:focus-within .card-action-bar { opacity: 1; visibility: visible; pointer-events: auto; }
        @media (hover: none) { .card-action-bar { opacity: 1; visibility: visible; pointer-events: auto; } }
      `}</style>
      {/* 左主区 + 右侧 AI 控制台：两栏布局，参考企业对比工具 AI 分析栏。
          收起文档区后左侧主区隐藏，控制台 flex 自动占满整行，实现全屏浏览 AI 洞察 */}
      <div className="report-workbench-layout" data-t06590="responsive-layout" style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        <div className="report-workbench-main" style={{ flex: 1, minWidth: 0, display: splitCollapsed ? 'none' : 'block' }}>
      <div ref={workbenchHeaderRef} data-t06580="sheet-header-anchor">
      <WorkbenchHeader
        consoleCollapsed={consoleCollapsed}
        onToggleConsole={() => setConsoleCollapsed((v) => !v)}
        sheet={workbenchSheet}
        onSheetChange={changeWorkbenchSheet}
        capabilityCount={AI_CAPABILITIES.length + 2}
        cardCount={reportCards.length}
        favoriteCount={favoriteCount}
        cardView={effectiveCardView}
        onCardView={setCardView}
      />
      </div>

      {/* T01058-FR1.3：「现在做这个」就绪任务推荐条——deps 前置均完成的执行行（有就绪项时置顶展示，点击定位任务） */}
      {projectId && <ReadyPlansBar plans={readyPlans} />}

      {/* T06580（FR-01A）：两个 Sheet 始终保持挂载，只切换 hidden；任务/周期/展开状态不重建 */}
      <div
        id="workbench-sheet-capabilities"
        role="tabpanel"
        aria-labelledby="workbench-tab-capabilities"
        className="workbench-sheet-panel"
        data-t06593="sheet-capabilities"
        hidden={workbenchSheet !== 'capabilities'}
      >
        {/* T03176（D-14）：AI 不可用只提示一次（而非每张卡重复一遍），卡片本身保留可见但禁用 */}
        {aiDown && readiness && <AiUnavailableHint r={readiness} style={{ margin: '14px 0 0' }} />}

        {/* T06578（FR-05）：周期/范围工具条固定在 AI Sheet 顶部，周期类卡徽标与 job 参数共用同一状态 */}
        <AiAnalysisToolbar
          period={period}
          onPeriodChange={setPeriod}
          format={format}
          onFormatChange={setFormat}
          projects={projects}
          projectIds={projectIds}
          onProjectIdsChange={setProjectIds}
          scopeLabel={scopeLabel}
          projectHint={<ProjectListHint view={projectList} />}
        />

        {/* T06577（FR-01）：AI 分析能力卡区——7 张卡按固定分组与断点布局展示 */}
        <AiCapabilityCards
          period={period}
          scopeLabel={scopeLabel}
          disabled={aiDown}
          unavailableReason={aiUnavailableReason}
          snapshot={consoleSnapshot}
          reportCards={{
            offline: {
              label: offlineReportLabel,
              subtitle: `基于本周期任务数据生成${periodLabel}`,
              active: showOffline,
              onClick: () => { openOfflineTiming(); togglePanel('offline'); },
            },
            aiLive: {
              label: aiReportLabel,
              subtitle: `调用 AI 生成完整${periodLabel}正文`,
              active: showAiLive,
              disabled: aiDown,
              onClick: () => { openAiReportTiming(); togglePanel('aiLive'); },
            },
          }}
          onRun={(key) => setCapabilityTrigger({ key, nonce: ++capabilityTriggerNonceRef.current })}
          onRunCustom={(prompt) => setCapabilityTrigger({ key: 'custom', text: prompt, nonce: ++capabilityTriggerNonceRef.current })}
          onRunCombo={(keys) => {
            // T06856（PRD §12 P2）：组合分析——分 tick 投递 trigger，避免同一批 state 更新只保留最后一次
            keys.forEach((key, i) => {
              setTimeout(() => setCapabilityTrigger({ key, nonce: ++capabilityTriggerNonceRef.current }), i * 80);
            });
          }}
        />

        {/* T00621：周报生成工作面板区——由 AI Sheet 的两张周报卡展开（互斥，默认收起） */}
        <div style={{ display: 'flex', gap: 16, margin: '12px 0', flexWrap: 'wrap' }}>
          {showOffline && (
            <OfflineWorkPanel label={offlineReportLabel} templates={templates} templateId={templateId}
              onTemplateChange={setTemplateId} format={format} periodLabel={periodLabel} scopeLabel={scopeLabel} busy={busy}
              onRequestUpload={() => fileRef.current?.click()} onUpdateTemplate={updateReportTemplate} onRemoveTemplate={(id, name) => { void removeTemplate(id, name); }}
              onGenerate={() => { void generate(); }} onClose={() => setShowOffline(false)} />
          )}
          {showAiLive && (
            <AiLiveWorkPanel label={aiReportLabel} format={format} periodLabel={periodLabel}
              aiStreaming={aiStreaming} aiDown={aiDown} aiPreflighting={aiPreflighting} readiness={readiness}
              aiEstimate={aiEstimate} aiResult={aiResult} aiAttemptFailed={aiAttemptFailed} lastArtifact={lastArtifact}
              summaryView={summaryInboxView} summaryChecked={summaryToInbox} onSummaryChange={changeSummaryInbox}
              usageRevision={usageRevision} onClose={() => setShowAiLive(false)}
              onPreflight={() => { void aiPreflight(); }} onGenerate={() => { void aiGenerate(); }}
              onCancelEstimate={() => setAiEstimate(null)} onDownload={aiDownload} />
          )}
        </div>

        <div style={{ marginTop: 12, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          说明：报表按本周期内更新过的任务（未归档）聚合，包含各项目汇总与任务明细；选用 Word 模板时以 {`{period}`}、{`{periodLabel}`}、{`{startDate}`}、{`{endDate}`}、{`{projects}`}、{`{tasks}`} 占位符渲染。模板导入入口在「{offlineReportLabel}」工作面板内（仅支持 .xlsx / .docx，≤10MB）。
        </div>
      </div>

      <div
        id="workbench-sheet-functions"
        role="tabpanel"
        aria-labelledby="workbench-tab-functions"
        className="workbench-sheet-panel"
        data-t06593="sheet-functions"
        hidden={workbenchSheet !== 'functions'}
      >
        {excludedMaintCount > 0 && (
          <div data-t09225="excluded-maint-note" role="status" style={{ margin: '10px 0 0', padding: '6px 10px', borderRadius: 6, border: '1px solid #f59e0b', background: '#fffbeb', color: '#92400e', fontSize: 'var(--fs-s)' }}>
            已排除 {excludedMaintCount} 个质保运维项目
          </div>
        )}
        {/* T00621：功能入口九卡片同行（统一风格：图标 + 标题 + 描述 + 底部展开提示；S3776 数据驱动抽取） */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12, margin: '14px 0 0' }}>
          {visibleReportCards.map((c) => {
            const st = cardStatus(c.key);
            const cardDown = Boolean(c.needsAi) && aiDown;
            const maintenanceDisabled = maintDisabledKeys.includes(c.key);
            return (
              <div
                key={c.key}
                data-t06008="function-card-shell"
                onDragOver={(e) => overCard(e, c.key)}
                onDrop={(e) => dropCard(e, c.key)}
                style={{
                  position: 'relative', borderRadius: 10,
                  opacity: draggingCardKey === c.key ? 0.45 : 1,
                  transition: 'opacity .15s ease',
                }}
              >
                {dragOverCardKey === c.key && draggingCardKey !== c.key && (
                  <div style={{ position: 'absolute', inset: 0, border: '2px dashed var(--accent)', borderRadius: 10, background: 'var(--accent-soft)', opacity: 0.55, pointerEvents: 'none', zIndex: 2 }} />
                )}
                <ReportCard
                  icon={c.icon}
                  title={c.title}
                  hint={cardDown ? aiBlockedTitle(readiness, c.hint) : c.hint}
                  aria={c.aria}
                  open={c.open}
                  action={c.action}
                  onReset={c.onReset}
                  blocked={cardDown || maintenanceDisabled}
                  maintenanceDisabled={maintenanceDisabled}
                  blockedVisual={c.blockedVisual}
                  favorite={cardFavorites.includes(c.key)}
                  onToggleFavorite={() => toggleCardFavorite(c.key)}
                  onCardDragStart={(e) => startCardDrag(e, c.key)}
                  onCardDragEnd={endCardDrag}
                  onBlocked={() => {
                    if (maintenanceDisabled) { flash(`「${c.title}」在质保运维项目中不可用`); return; }
                    flash(`「${c.title}」暂不可用：${readiness?.reason ?? 'AI 未就绪'}——点击上方「去模型管理」配置后重试`);
                  }}
                  glow={st.status === 'running'} /* T01068-FR4.4：运行中卡片光晕呼吸 */
                  onOpen={c.onOpen}
                  onToggle={c.onToggle}
                  statusNode={<RunStatusBadge status={st.status} startedAt={st.startedAt} finalElapsed={st.finalElapsed} size={12} showLabel={false} />}
                />
              </div>
            );
          })}
          {visibleReportCards.length === 0 && (
            <div data-t06008="favorites-empty" style={{ gridColumn: '1 / -1', padding: '24px 16px', border: '1px dashed var(--border-strong)', borderRadius: 10, background: 'var(--card-bg)', textAlign: 'center' }}>
              <Star size={20} style={{ color: 'var(--text-muted)' }} />
              <div style={{ marginTop: 8, fontSize: 'var(--fs-m)', fontWeight: 600, color: 'var(--text)' }}>常用卡片为空</div>
              <div style={{ marginTop: 4, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>切到「全量卡片」，点击卡片右上角星标即可固定到这里；再次点击星标可取消。</div>
            </div>
          )}
        </div>

        <ReportWorkPanels aiToolId={activeToolId} cardProjectId={cardTargetIsMaintenance ? '' : cardProjectId} cardProjectIds={scopedCardProjectIdsForPanels} onProjectIdsChange={setCardProjectIds} projects={projects} scopeNote={scopeNoteOf('本面板')}
          showKickoffPpt={showKickoffPpt} closeKickoffPpt={closeKickoffPpt} openCard={openCard}
          showSummaryPpt={showSummaryPpt} closeSummaryPpt={() => setShowSummaryPpt(false)}
          showReviewLecture={showReviewLecture} closeReviewLecture={() => setShowReviewLecture(false)}
          showGitExtract={showGitExtract} closeGitExtract={() => setShowGitExtract(false)}
          gitScope={gitScope} onGitScopeChange={setGitScope} onGitEnvDown={setGitEnvDown} onFlash={flash}
          showSonarScan={showSonarScan} closeSonarScan={() => setShowSonarScan(false)} onSonarEnvDown={setSonarEnvDown}
          showJmeterPerf={showJmeterPerf} closeJmeterPerf={() => setShowJmeterPerf(false)} onJmeterEnvDown={setJmeterEnvDown}
          showJenkinsPipeline={showJenkinsPipeline} closeJenkinsPipeline={() => setShowJenkinsPipeline(false)}
          showPrdGen={showPrdGen} closePrdGen={closePrdGen} prdGenSaved={prdGenSaved}
          showTcGen={showTcGen} closeTcGen={closeTcGen} tcImported={tcImported}
          showPrdImport={showPrdImport} closePrdImport={closePrdImport} prdImportSaved={prdImportSaved}
          showAiImport={showAiImport} closeAiImport={closeAiImport} aiImportSaved={aiImportSaved}
          prdImportKey={prdRemountKey} />
      </div>

      {/* T00908：「已上传 PRD 文档」弹层——选择文档即关联到计划导入流程 */}
      <PrdDocsPopup open={prdDocsOpen} projectId={cardProjectId} onAssociate={associatePrdDoc} onClose={() => setPrdDocsOpen(false)} />

      <NoticeToast notice={notice} onDismiss={dismissNotice} />

      {/* T00621：原「内置技能」「模板管理」独立区块已整合进各自工作面板（AI 周报面板=内置技能；离线周报面板=模板管理），此处仅保留隐藏的上传入口与占位符说明 */}
      <WorkspaceFileInput ref={fileRef} accept=".xlsx,.docx" aria-label="上传 Word 模板文件（.xlsx / .docx）"
        workspacePath={templateWorkspacePath} onPickError={(m) => flash(m, 'error')}
        onFiles={(files) => { const f = files[0]; if (f) void uploadTemplateFile(f); }} />
        </div>
        <aside className="report-workbench-console" style={consoleAsideStyle(consoleCollapsed, splitCollapsed)}>
          <ReportConsole tools={aiTools} toolId={activeToolId} onToolIdChange={(id) => { setAiToolManual(true); setAiToolId(id); }} onToolContextChange={(id, capacity) => void changeAiToolContext(id, capacity)} period={period} projectIds={projectIds} scopeLabel={scopeLabel} streaming={aiStreaming} logs={aiLogs} streamText={aiStreamText}
            trigger={capabilityTrigger}
            onSnapshot={setConsoleSnapshot}
            unavailableReason={aiUnavailableReason}
            onCollapse={() => setSplitCollapsed((v) => !v)} collapsed={splitCollapsed} />
        </aside>
      </div>
    </section>
  );
}