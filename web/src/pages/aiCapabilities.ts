/**
 * T06576（PRD-AI 控制台能力卡片化 FR-01 / FR-03 / §7.1）：
 * AI 分析能力的唯一元数据源与纯派生逻辑。
 *
 * 约束：
 * - 卡区渲染、控制台 chip、埋点与快捷键提示都只读本文件，避免两处维护漂移；
 * - 本文件不依赖 React / 浏览器 API，便于门禁脚本直接做纯函数断言；
 * - 运行态完全由 console_jobs 快照派生，不新建独立轮询或本地状态机。
 */

export type AiCapabilityKey =
  | 'summary'
  | 'risk'
  | 'suggestion'
  | 'lessons'
  | 'generalize'
  | 'clean'
  | 'custom';

export type CapabilityBehavior = 'oneclick' | 'confirm' | 'input';
export type CapabilityGroup = 'insight' | 'governance' | 'free';

export interface AiCapability {
  readonly key: AiCapabilityKey;
  /** 与控制台预设/CATEGORIES 的展示名保持同一口径 */
  readonly label: string;
  /** 卡片副标：≤18 字，最多两行 */
  readonly subtitle: string;
  /** lucide 图标语义名；由卡区映射成具体组件 */
  readonly icon: string;
  readonly group: CapabilityGroup;
  readonly behavior: CapabilityBehavior;
  /** clean / custom 不携带报表周期 */
  readonly usesPeriod: boolean;
}

/** 固定顺序：报告洞察（5）→ 数据治理（1）→ 自由提问（1） */
export const AI_CAPABILITIES: readonly AiCapability[] = [
  {
    key: 'summary',
    label: '周期要点汇总',
    subtitle: '汇总本周期进展、完成情况与重点待办',
    icon: 'bar-chart',
    group: 'insight',
    behavior: 'oneclick',
    usesPeriod: true,
  },
  {
    key: 'risk',
    label: '风险与阻塞分析',
    subtitle: '按严重程度列出风险、阻塞与积压',
    icon: 'alert-triangle',
    group: 'insight',
    behavior: 'oneclick',
    usesPeriod: true,
  },
  {
    key: 'suggestion',
    label: '改进建议与优先级',
    subtitle: '给出下周期改进项与资源投入建议',
    icon: 'lightbulb',
    group: 'insight',
    behavior: 'oneclick',
    usesPeriod: true,
  },
  {
    key: 'lessons',
    label: '经验教训提炼',
    subtitle: '归纳根因与解法，沉淀可复用经验',
    icon: 'book-open',
    group: 'insight',
    behavior: 'oneclick',
    usesPeriod: true,
  },
  {
    key: 'generalize',
    label: '提炼通用需求',
    subtitle: '剥离项目细节，提炼跨项目可复用需求',
    icon: 'layers',
    group: 'insight',
    behavior: 'oneclick',
    usesPeriod: true,
  },
  {
    key: 'clean',
    label: '数据清洗（去重合并）',
    subtitle: '同项目内识别重复任务，确认后合并',
    icon: 'filter',
    group: 'governance',
    behavior: 'confirm',
    usesPeriod: false,
  },
  {
    key: 'custom',
    label: '自定义提问…',
    subtitle: '用自己的问题直接对话，不套模板',
    icon: 'message-square',
    group: 'free',
    behavior: 'input',
    usesPeriod: false,
  },
];

export const AI_CAPABILITY_GROUPS: readonly {
  readonly key: CapabilityGroup;
  readonly name: string;
}[] = [
  { key: 'insight', name: '报告洞察' },
  { key: 'governance', name: '数据治理' },
  { key: 'free', name: '自由提问' },
];

/** ReportConsole 的 CATEGORIES 由此派生：key 类型与顺序单一来源 */
export const AI_CATEGORY_OPTIONS: readonly { readonly key: AiCapabilityKey; readonly label: string }[] =
  AI_CAPABILITIES.map(({ key, label }) => ({ key, label }));

const CAPABILITY_BY_KEY = new Map<AiCapabilityKey, AiCapability>(
  AI_CAPABILITIES.map((capability) => [capability.key, capability]),
);

export function getAiCapability(key: AiCapabilityKey): AiCapability {
  const capability = CAPABILITY_BY_KEY.get(key);
  if (!capability) throw new Error(`未知的 AI 能力：${key}`);
  return capability;
}

export function isAiCapabilityKey(value: string): value is AiCapabilityKey {
  return CAPABILITY_BY_KEY.has(value as AiCapabilityKey);
}

/** 卡片只关心运行态所需的任务快照字段 */
export interface AiCapabilityTaskSnapshot {
  readonly id: string;
  readonly category: string;
  readonly status: 'busy' | 'done' | 'error';
  /** 本地发起时间（轮询保留）；旧快照可能没有 */
  readonly startAt?: number;
  /** 任务收敛为终态的本地时间；后端恢复时可由 updated_at 推导 */
  readonly endAt?: number;
}

export type AiCapabilityRunStatus = 'idle' | 'busy' | 'done' | 'error' | 'confirm';

/** 右侧控制台向上层卡区回传的最小视图快照（不包含回答正文，避免复制大文本） */
export interface AiConsoleTaskSnapshot extends AiCapabilityTaskSnapshot {
  readonly title: string;
}

export interface AiConsoleSnapshot {
  readonly tasks: readonly AiConsoleTaskSnapshot[];
  readonly activeTaskId: string;
  /** 当前聚焦任务的 category；无任务时为 null（chip 显示「待命」） */
  readonly chipCategory: AiCapabilityKey | null;
  /** T06582：清洗确认弹窗打开时指向最近完成 clean 任务，卡片派生「待确认」 */
  readonly cleanConfirmTaskId?: string;
}

/** 左侧卡区 → 控制台的一次点击意图；nonce 保证同一 key 重复点击也会触发新 effect */
export interface AiCapabilityTrigger {
  readonly key: AiCapabilityKey;
  readonly nonce: number;
  readonly text?: string;
}

export interface AiCapabilityState {
  readonly status: AiCapabilityRunStatus;
  readonly taskId?: string;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  /** clean 弹窗仍打开、等待用户确认合并 */
  readonly awaitingConfirmation?: boolean;
}

const EMPTY_STATE: AiCapabilityState = { status: 'idle' };

function timeOf(task: AiCapabilityTaskSnapshot): number {
  return task.startAt ?? task.endAt ?? 0;
}

/**
 * 从任务快照派生能力卡五态。
 *
 * 优先级：busy > 最近一次任务的 error / confirm / done / idle。
 * - 任意同 category 的 busy 都视为运行中（自定义提问允许并行，此时该能力仍在分析）；
 * - 终态只看最近一次任务（数组顺序即后端创建顺序），旧失败不会覆盖新成功；
 * - clean 的 confirm 只在“最近一次任务已完成且弹窗仍打开”时生效。
 */
export function deriveCapabilityState(
  tasks: readonly AiCapabilityTaskSnapshot[],
  category: AiCapabilityKey,
  cleanConfirmTaskId = '',
): AiCapabilityState {
  const scoped = tasks.filter((task) => task.category === category);
  if (scoped.length === 0) return EMPTY_STATE;

  const busy = scoped
    .filter((task) => task.status === 'busy')
    .sort((a, b) => timeOf(a) - timeOf(b))
    .at(-1);
  if (busy) return { status: 'busy', taskId: busy.id, startedAt: busy.startAt };

  const latest = scoped.at(-1);
  if (!latest) return EMPTY_STATE;

  if (cleanConfirmTaskId && latest.id === cleanConfirmTaskId && latest.status === 'done') {
    return {
      status: 'confirm',
      taskId: latest.id,
      finishedAt: latest.endAt ?? latest.startAt,
      awaitingConfirmation: true,
    };
  }

  if (latest.status === 'done') {
    return { status: 'done', taskId: latest.id, finishedAt: latest.endAt ?? latest.startAt };
  }
  if (latest.status === 'error') {
    return { status: 'error', taskId: latest.id, finishedAt: latest.endAt ?? latest.startAt };
  }
  return EMPTY_STATE;
}

/** T06581：点击能力卡后的纯决策（不触碰网络/React），便于门禁直接断言 */
export type AiCapabilityClickAction =
  | { readonly kind: 'create' }
  | { readonly kind: 'focus'; readonly taskId: string; readonly busy: boolean }
  | { readonly kind: 'retry'; readonly taskId: string };

export function resolveCapabilityClick(
  tasks: readonly AiCapabilityTaskSnapshot[],
  category: AiCapabilityKey,
): AiCapabilityClickAction {
  const matching = tasks.filter((task) => task.category === category);
  const busy = matching.filter((task) => task.status === 'busy').at(-1);
  if (busy) return { kind: 'focus', taskId: busy.id, busy: true };
  const latest = matching.at(-1);
  if (latest?.status === 'done') return { kind: 'focus', taskId: latest.id, busy: false };
  if (latest?.status === 'error') return { kind: 'retry', taskId: latest.id };
  return { kind: 'create' };
}

/** T06587（FR-03）：结果 tab 当前激活任务对应的能力；无任务或停在非能力 tab 时为 null。 */
export function activeCapabilityCategory(snapshot: AiConsoleSnapshot | null | undefined): string | null {
  if (!snapshot) return null;
  return snapshot.tasks.find((task) => task.id === snapshot.activeTaskId)?.category ?? null;
}

/** 相对完成时间：刚刚 / N 分钟前 / N 小时前 / N 天前；无终态时间时退回“已完成” */
export function formatCompletedAgo(endAt: number | undefined, now = Date.now()): string {
  if (!endAt || endAt <= 0) return '已完成';
  const seconds = Math.max(0, Math.floor((now - endAt) / 1000));
  if (seconds < 60) return '刚刚完成';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前完成`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前完成`;
  return `${Math.floor(hours / 24)} 天前完成`;
}

/** T06586（FR-03）：能力卡状态区文案——busy 实时秒数、done 相对完成时间、error/confirm 固定文案。 */
export function capabilityStateText(state: AiCapabilityState, now = Date.now()): string {
  switch (state.status) {
    case 'busy': {
      const seconds = state.startedAt && state.startedAt > 0
        ? Math.max(0, Math.floor((now - state.startedAt) / 1000))
        : 0;
      return `分析中 · ${seconds}s`;
    }
    case 'done':
      return formatCompletedAgo(state.finishedAt, now);
    case 'error':
      return '失败 · 点击重试';
    case 'confirm':
      return '待确认 · 清洗方案';
    default:
      return '待命';
  }
}
