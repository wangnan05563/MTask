import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { usePersistentState } from '../ui/session';
import { registerDict, t, useLang } from '../i18n';

// T06856（PRD §12）：能力卡文案的中英词条单源；未接入的语言回退中文，不阻断现有界面。
registerDict('en', {
  'AI 分析能力': 'AI Analysis',
  '默认顺序': 'Default order',
  '最近使用': 'Recent',
  '项': 'items',
  '报告洞察': 'Report Insights',
  '数据治理': 'Data Governance',
  '自由提问': 'Free-form',
  '周报生成': 'Report generation',
  '周期要点汇总': 'Period Summary',
  '汇总本周期进展、完成情况与重点待办': 'Summarize progress, completions and key to-dos',
  '风险与阻塞分析': 'Risk & Blockers',
  '按严重程度列出风险、阻塞与积压': 'List risks, blockers and backlog by severity',
  '改进建议与优先级': 'Suggestions & Priority',
  '给出下周期改进项与资源投入建议': 'Next-cycle improvements and resource suggestions',
  '经验教训提炼': 'Lessons Learned',
  '归纳根因与解法，沉淀可复用经验': 'Capture root causes and reusable practices',
  '提炼通用需求': 'Generalize Requirements',
  '剥离项目细节，提炼跨项目可复用需求': 'Extract reusable requirements across projects',
  '数据清洗（去重合并）': 'Data Cleanup (dedupe & merge)',
  '同项目内识别重复任务，确认后合并': 'Find duplicate tasks and merge after confirmation',
  '自定义提问…': 'Custom question…',
  '用自己的问题直接对话，不套模板': 'Ask your own question without a template',
  '待命': 'Ready',
  '运行中': 'Running',
  '已完成': 'Done',
  '失败 · 点击重试': 'Failed · click to retry',
  '待确认 · 清洗方案': 'Confirm cleanup plan',
  '运行 →': 'Run →',
  '功能入口已保留': 'Entry preserved',
  '离线周报生成': 'Offline report',
  'AI 周报生成': 'AI report',
});
import { AlertTriangle, BarChart3, BookOpen, FileSpreadsheet, Filter, Info, Layers, Lightbulb, MessageSquare, Sparkles } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  AI_CAPABILITIES,
  AI_CAPABILITY_GROUPS,
  activeCapabilityCategory,
  capabilityStateText,
  deriveCapabilityState,
  type AiCapability,
  type AiCapabilityKey,
  type AiConsoleSnapshot,
  type AiCapabilityState,
} from './aiCapabilities';
import './aiCapabilityCards.css';

const ICONS: Record<string, LucideIcon> = {
  'bar-chart': BarChart3,
  'alert-triangle': AlertTriangle,
  lightbulb: Lightbulb,
  'book-open': BookOpen,
  layers: Layers,
  filter: Filter,
  'message-square': MessageSquare,
};

const PERIOD_LABEL: Record<string, string> = { day: '日报', week: '周报', month: '月报' };

export interface AiCapabilityCardsProps {
  /** 当前报表周期：周期类卡片副标右侧实时显示徽标 */
  readonly period?: 'day' | 'week' | 'month';
  /** 范围摘要：周期类卡片 hover 时回显项目名；空=全部项目 */
  readonly scopeLabel?: string;
  /** 无可用 AI 工具时 7 张卡整体禁用 */
  readonly disabled?: boolean;
  /** T06588（FR-08）：AI 不可用原因原文；非空时卡区顶部展示原因条并整体禁用 */
  readonly unavailableReason?: string;
  /** 周报生成 2 卡：由页面注入动态标题/展开状态/原行为 */
  readonly reportCards?: AiReportCardSet;
  /** T06586（FR-03）：控制台任务快照，用于派生五态；卡区不另发轮询 */
  readonly snapshot?: AiConsoleSnapshot;
  /** 卡片点击：由页面把 category 交给控制台（不在卡区直接造 job） */
  readonly onRun: (key: AiCapabilityKey) => void;
  /** T06856（PRD §12 P3）：自定义能力模板——带 prompt 直接发起 custom 分析 */
  readonly onRunCustom?: (prompt: string) => void;
  /** T06856（PRD §12 P2）：能力组合——一次发起多个能力，结果以独立 tab 并列 */
  readonly onRunCombo?: (keys: readonly AiCapabilityKey[]) => void;
}

/** T06856（PRD §12 P3）：用户保存的常用提问模板（localStorage，单机自用）。 */
interface CustomRecipe {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
}

/** T06586（FR-03）：五态文案由纯函数派生，便于门禁直接断言。 */
function CapabilityCard({
  capability,
  period,
  scopeLabel,
  disabled,
  onRun,
  state,
  now,
  active,
  hotkey,
  dragging,
  dragOver,
  onCardDragStart,
  onCardDragOver,
  onCardDrop,
  onCardDragEnd,
}: {
  readonly capability: AiCapability;
  readonly period?: 'day' | 'week' | 'month';
  readonly scopeLabel?: string;
  readonly disabled?: boolean;
  readonly onRun: (key: AiCapabilityKey) => void;
  readonly state: AiCapabilityState;
  readonly now: number;
  /** T06587（FR-03）：当前激活结果 tab 对应的能力卡高亮 */
  readonly active?: boolean;
  /** T06856（PRD §12）：Alt+1..7 快捷键序号；禁用时不显示也不响应 */
  readonly hotkey?: number;
  /** T06856（PRD §12）：组内拖拽排序与落点反馈 */
  readonly dragging?: boolean;
  readonly dragOver?: boolean;
  readonly onCardDragStart?: (e: DragEvent<HTMLButtonElement>) => void;
  readonly onCardDragOver?: (e: DragEvent<HTMLButtonElement>) => void;
  readonly onCardDrop?: (e: DragEvent<HTMLButtonElement>) => void;
  readonly onCardDragEnd?: () => void;
}) {
  const Icon = ICONS[capability.icon] ?? BarChart3;
  const label = t(capability.label);
  const subtitle = t(capability.subtitle);
  const periodLabel = capability.usesPeriod && period ? PERIOD_LABEL[period] : '';
  const scopeHint = capability.usesPeriod ? ` · 范围：${scopeLabel || '全部项目'}` : '';
  const stateText = t(capabilityStateText(state, now));
  return (
    <button
      type="button"
      className={`ai-cap-card${dragging ? ' is-dragging' : ''}${dragOver ? ' is-dragover' : ''}`}
      data-cap-key={capability.key}
      data-group={capability.group}
      data-state={state.status}
      data-active={active ? 'true' : 'false'}
      disabled={disabled}
      draggable={!disabled}
      onDragStart={onCardDragStart}
      onDragOver={onCardDragOver}
      onDrop={onCardDrop}
      onDragEnd={onCardDragEnd}
      title={`${label} — ${subtitle}${scopeHint}${disabled ? '' : '（拖拽可调整组内顺序）'}`}
      aria-label={`${label}：${subtitle}`}
      aria-keyshortcuts={hotkey && !disabled ? `Alt+${hotkey}` : undefined}
      onClick={() => onRun(capability.key)}
    >
      <span className="ai-cap-icon" data-group={capability.group} aria-hidden="true">
        <Icon size={16} />
      </span>
      <span className="ai-cap-body">
        <span className="ai-cap-name">
          <span className="ai-cap-name-text">{label}</span>
          {periodLabel && <span className="ai-period-badge" data-period-badge>{periodLabel}</span>}
        </span>
        <span className="ai-cap-sub">{subtitle}</span>
      </span>
      <span className="ai-cap-foot" data-state={state.status}>
        <span className="ai-state-dot" aria-hidden="true">
          {state.status === 'done' ? '✓' : state.status === 'error' ? '!' : ''}
        </span>
        <span className="ai-cap-state-text">{stateText}</span>
        {state.status === 'idle' && <span className="ai-cap-run">{t('运行 →')}</span>}
      </span>
      <span className="ai-cap-progress" aria-hidden="true" />
      {hotkey && !disabled && <span className="ai-cap-hotkey" aria-hidden="true">Alt+{hotkey}</span>}
    </button>
  );
}

export interface AiReportShortcut {
  /** 动态标题：离线周报生成 / AI 月报生成 */
  readonly label: string;
  readonly subtitle: string;
  readonly active: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}

export interface AiReportCardSet {
  readonly offline: AiReportShortcut;
  readonly aiLive: AiReportShortcut;
}

function ReportShortcutCard({ shortcut, icon }: {
  readonly shortcut: AiReportShortcut;
  readonly icon: ReactNode;
}) {
  return (
    <button
      type="button"
      className="ai-cap-card ai-report-card"
      data-report-card
      data-active={shortcut.active ? 'true' : 'false'}
      disabled={shortcut.disabled}
      title={`${t(shortcut.label)} — ${t(shortcut.subtitle)}`}
      aria-label={`${t(shortcut.label)}：${t(shortcut.subtitle)}`}
      onClick={shortcut.onClick}
    >
      <span className="ai-cap-icon" data-group="governance" aria-hidden="true">{icon}</span>
      <span className="ai-cap-body">
        <span className="ai-cap-name"><span className="ai-cap-name-text">{t(shortcut.label)}</span></span>
        <span className="ai-cap-sub">{t(shortcut.subtitle)}</span>
      </span>
      <span className="ai-cap-foot" data-state="done">
        <span className="ai-cap-state-text">{t('功能入口已保留')}</span>
      </span>
    </button>
  );
}

/** 周报生成组（2 卡，T06579 从功能卡迁入）：沿用原展开行为，不参与 7 张分析卡状态派生。 */
function ReportShortcutGroup({ cards }: { readonly cards: AiReportCardSet }) {
  return (
    <div className="ai-cap-group" data-group="reports">
      <div className="ai-cap-group-head">
        <span className="ai-cap-group-name">{t('周报生成')}</span>
        <span className="ai-cap-group-count">2</span>
        <span className="ai-cap-group-line" aria-hidden="true" />
      </div>
      <div className="ai-cap-grid" role="group" aria-label="周报生成">
        <ReportShortcutCard shortcut={cards.offline} icon={<FileSpreadsheet size={16} />} />
        <ReportShortcutCard shortcut={cards.aiLive} icon={<Sparkles size={16} />} />
      </div>
    </div>
  );
}

/**
 * T06577：AI 分析能力卡区（FR-01）。
 * 7 张能力卡按「报告洞察 5 / 数据治理 1 / 自由提问 1」固定顺序渲染；
 * 布局由 CSS 断点控制（≥1281 三列、801-1280 两列、≤800 单列，最小宽 220px）。
 */
export function AiCapabilityCards({ period, scopeLabel, disabled = false, unavailableReason = '', reportCards, snapshot, onRun, onRunCustom, onRunCombo }: AiCapabilityCardsProps) {
  // T06856（PRD §12）：订阅语言变化，切换中英后本卡区立即重渲染。
  useLang();
  // T06588（FR-08）：AI 不可用时 7 张分析卡整体禁用；离线周报卡不在此列，保持可用。
  const cardsDisabled = disabled || Boolean(unavailableReason);
  // T06856（PRD §12）：最近使用排序与 Alt+1..7 快捷键；只在本组件自持，跨会话保留。
  const [sortMode, setSortMode] = usePersistentState<'default' | 'recent'>('mtask.report.caps.sort', 'default');
  const [lastUsed, setLastUsed] = usePersistentState<Record<string, number>>('mtask.report.caps.lastUsed', {});
  // T06856（PRD §12）：组内拖拽排序；顺序与功能卡分离，独立 key 避免互相覆盖。
  const [capOrder, setCapOrder] = usePersistentState<string[]>('mtask.report.caps.order', []);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const suppressClickRef = useRef<string | null>(null);
  // onRun 每次渲染都可能是新函数；用 ref 固定引用，快捷键监听只绑定一次，避免反复解绑。
  const onRunRef = useRef(onRun);
  onRunRef.current = onRun;
  const runCapability = (key: AiCapabilityKey) => {
    setLastUsed((prev) => ({ ...prev, [key]: Date.now() }));
    onRunRef.current(key);
  };
  /** 组内顺序：手动顺序优先，未列出的保持元数据顺序；最近使用模式在组内再按时间降序。 */
  const orderWithin = (items: readonly AiCapability[]) => {
    const manual = capOrder.filter((k) => items.some((i) => i.key === k)).map((k) => items.find((i) => i.key === k)!);
    const rest = items.filter((i) => !capOrder.includes(i.key));
    const merged = [...manual, ...rest];
    return sortMode === 'recent'
      ? [...merged].sort((a, b) => (lastUsed[b.key] ?? 0) - (lastUsed[a.key] ?? 0))
      : merged;
  };
  const cardDragStart = (e: DragEvent<HTMLButtonElement>, key: string) => {
    setDraggingKey(key);
    setDragOverKey(null);
    try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', key); } catch { /* 老浏览器限制 dataTransfer，状态仍由本地 state 兜底 */ }
  };
  const cardDragOver = (e: DragEvent<HTMLButtonElement>, key: string) => {
    if (!draggingKey || draggingKey === key) return;
    const from = AI_CAPABILITIES.find((c) => c.key === draggingKey);
    const to = AI_CAPABILITIES.find((c) => c.key === key);
    // 跨组拖拽会破坏「洞察 / 治理 / 自由提问」分组语义，只允许组内排序
    if (!from || !to || from.group !== to.group) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverKey(key);
  };
  const cardDrop = (e: DragEvent<HTMLButtonElement>, key: string) => {
    e.preventDefault();
    const from = draggingKey;
    setDraggingKey(null);
    setDragOverKey(null);
    if (!from || from === key) return;
    const fromCap = AI_CAPABILITIES.find((c) => c.key === from);
    const toCap = AI_CAPABILITIES.find((c) => c.key === key);
    if (!fromCap || !toCap || fromCap.group !== toCap.group) return;
    suppressClickRef.current = from; // 拖拽落点后的 click 不应当成「运行」
    setCapOrder((prev) => {
      const base = prev.filter((k) => k !== from);
      const idx = base.indexOf(key);
      if (idx >= 0) base.splice(idx, 0, from);
      else base.push(from);
      return base;
    });
  };
  const runCard = (key: AiCapabilityKey) => {
    if (suppressClickRef.current === key) { suppressClickRef.current = null; return; }
    runCapability(key);
  };
  // T06856（PRD §12 P3）：自定义能力——把常用提问保存为卡，点击直接带 prompt 发起
  const [recipes, setRecipes] = usePersistentState<CustomRecipe[]>('mtask.report.caps.customRecipes', []);
  const [recipeOpen, setRecipeOpen] = useState(false);
  const [recipeName, setRecipeName] = useState('');
  const [recipePrompt, setRecipePrompt] = useState('');
  const saveRecipe = () => {
    const name = recipeName.trim();
    const prompt = recipePrompt.trim();
    if (!name || !prompt) return;
    setRecipes((prev) => [...prev, { id: `r${Date.now()}`, name, prompt }]);
    setRecipeName('');
    setRecipePrompt('');
  };
  const runRecipe = (prompt: string) => {
    setLastUsed((prev) => ({ ...prev, custom: Date.now() }));
    setRecipeOpen(false);
    onRunCustom?.(prompt);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (cardsDisabled) return;
      // 能力卡 Sheet 被隐藏时（功能卡片页签）快捷键不生效，避免用户看不见却触发
      const panel = document.getElementById('workbench-sheet-capabilities');
      if (panel?.hidden) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1 || n > AI_CAPABILITIES.length) return;
      e.preventDefault();
      runCapability(AI_CAPABILITIES[n - 1].key);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [cardsDisabled, setLastUsed]);
  // T06586（FR-03）：只在存在运行中任务时启动 1s ticker，避免空转；完成态相对时间也随 ticker 更新。
  const hasBusy = snapshot?.tasks.some((task) => task.status === 'busy') ?? false;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hasBusy) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasBusy]);

  // T06587（FR-03）：结果 tab 激活时，把对应能力卡滚动到可见；后台任务完成不会改 activeTaskId，不会抢滚动。
  const activeCategory = activeCapabilityCategory(snapshot);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!activeCategory) return;
    const card = sectionRef.current?.querySelector<HTMLElement>(`[data-cap-key="${activeCategory}"]`);
    if (!card) return;
    const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    card.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  }, [activeCategory]);

  return (
    <section className="ai-capabilities" aria-label="AI 分析能力" ref={sectionRef}>
      <div className="ai-cap-head">
        <Sparkles size={14} className="ai-cap-head-icon" aria-hidden="true" />
        <h3 className="ai-cap-head-title">{t('AI 分析能力')}</h3>
        <span className="ai-cap-count">{AI_CAPABILITIES.length} {t('项')}</span>
        <button
          type="button"
          className="ai-cap-sort"
          data-t06856="caps-sort"
          aria-pressed={sortMode === 'recent'}
          title={sortMode === 'recent' ? '当前按最近使用排序，点击恢复默认顺序' : '当前按默认顺序，点击按最近使用排序'}
          onClick={() => setSortMode(sortMode === 'recent' ? 'default' : 'recent')}
        >
          {t(sortMode === 'recent' ? '最近使用' : '默认顺序')}
        </button>
        <span
          className="ai-cap-help-wrap"
          title="点击能力卡即可发起分析；Alt+1..7 可直接触发；拖拽卡片可调整组内顺序；运行状态与结果回显在卡片和右侧控制台"
          aria-label="说明：点击能力卡即可发起分析；Alt+1 到 Alt+7 可直接触发；拖拽卡片可调整组内顺序；运行状态与结果回显在卡片和右侧控制台"
        >
          <Info size={13} className="ai-cap-help" aria-hidden="true" />
        </span>
      </div>
      {unavailableReason && (
        <div className="ai-cap-unavailable" role="alert" data-t06588="unavailable-reason">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{unavailableReason}</span>
        </div>
      )}
      {reportCards && <ReportShortcutGroup cards={reportCards} />}
      {AI_CAPABILITY_GROUPS.map((group) => {
        const items = AI_CAPABILITIES.filter((capability) => capability.group === group.key);
        const orderedItems = orderWithin(items);
        return (
          <div className="ai-cap-group" data-group={group.key} key={group.key}>
            <div className="ai-cap-group-head">
              <span className="ai-cap-group-name">{t(group.name)}</span>
              <span className="ai-cap-group-count">{items.length}</span>
              <span className="ai-cap-group-line" aria-hidden="true" />
            </div>
            <div className="ai-cap-grid" role="group" aria-label={group.name}>
              {orderedItems.map((capability) => (
                <CapabilityCard
                  key={capability.key}
                  capability={capability}
                  period={period}
                  scopeLabel={scopeLabel}
                  disabled={cardsDisabled}
                  onRun={runCard}
                  state={deriveCapabilityState(snapshot?.tasks ?? [], capability.key, snapshot?.cleanConfirmTaskId)}
                  now={now}
                  active={capability.key === activeCategory}
                  hotkey={AI_CAPABILITIES.findIndex((c) => c.key === capability.key) + 1}
                  dragging={draggingKey === capability.key}
                  dragOver={dragOverKey === capability.key}
                  onCardDragStart={(e) => cardDragStart(e, capability.key)}
                  onCardDragOver={(e) => cardDragOver(e, capability.key)}
                  onCardDrop={(e) => cardDrop(e, capability.key)}
                  onCardDragEnd={() => { setDraggingKey(null); setDragOverKey(null); }}
                />
              ))}
              {group.key === 'free' && onRunCombo && (
                <button
                  type="button"
                  className="ai-cap-card ai-recipe-card"
                  data-t06856="combo-run"
                  disabled={cardsDisabled}
                  title="组合分析 — 一次生成「风险与阻塞分析」和「改进建议与优先级」两份结果，便于对照"
                  onClick={() => {
                    onRunCombo(['risk', 'suggestion']);
                    setLastUsed((prev) => ({ ...prev, risk: Date.now(), suggestion: Date.now() }));
                  }}
                >
                  <span className="ai-cap-icon" data-group="free" aria-hidden="true"><Layers size={16} /></span>
                  <span className="ai-cap-body">
                    <span className="ai-cap-name"><span className="ai-cap-name-text">组合分析：风险 + 建议</span></span>
                    <span className="ai-cap-sub">一次生成两份结果，便于对照</span>
                  </span>
                  <span className="ai-cap-foot" data-state="idle">
                    <span className="ai-cap-state-text">{t('运行 →')}</span>
                  </span>
                </button>
              )}
              {group.key === 'free' && onRunCustom && (
                <button
                  type="button"
                  className="ai-cap-card ai-recipe-card"
                  data-t06856="custom-recipe"
                  disabled={cardsDisabled}
                  aria-expanded={recipeOpen}
                  title="自定义能力 — 把常用提问保存为模板，点击即可直接分析"
                  onClick={() => setRecipeOpen((v) => !v)}
                >
                  <span className="ai-cap-icon" data-group="free" aria-hidden="true"><Sparkles size={16} /></span>
                  <span className="ai-cap-body">
                    <span className="ai-cap-name"><span className="ai-cap-name-text">自定义能力</span></span>
                    <span className="ai-cap-sub">{recipes.length ? `已保存 ${recipes.length} 个模板` : '保存常用提问为一张卡'}</span>
                  </span>
                  <span className="ai-cap-foot" data-state="idle">
                    <span className="ai-cap-state-text">{recipeOpen ? '收起模板' : '管理模板'}</span>
                  </span>
                </button>
              )}
            </div>
            {group.key === 'free' && onRunCustom && recipeOpen && (
              <div className="ai-recipe-panel" data-t06856="custom-recipe-panel">
                {recipes.map((r) => (
                  <div className="ai-recipe-row" key={r.id}>
                    <span className="ai-recipe-name" title={r.prompt}>{r.name}</span>
                    <button type="button" className="ai-recipe-action" onClick={() => runRecipe(r.prompt)}>运行</button>
                    <button type="button" className="ai-recipe-action" onClick={() => setRecipes((prev) => prev.filter((x) => x.id !== r.id))}>删除</button>
                  </div>
                ))}
                <div className="ai-recipe-form">
                  <input value={recipeName} onChange={(e) => setRecipeName(e.target.value)} placeholder="模板名称，如：发布前风险清单" aria-label="自定义能力模板名称" />
                  <textarea value={recipePrompt} onChange={(e) => setRecipePrompt(e.target.value)} placeholder="提问内容（会原样作为 custom 分析 prompt）" aria-label="自定义能力提问内容" rows={2} />
                  <button type="button" className="ai-recipe-action" disabled={!recipeName.trim() || !recipePrompt.trim()} onClick={saveRecipe}>保存模板</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
