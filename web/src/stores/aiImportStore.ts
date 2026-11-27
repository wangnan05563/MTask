/**
 * AI 项目计划导入模块级 store（T00569 三轮）：
 * 导入过程状态（文件/草稿/日志/忙碌）提升到模块级——**页面切换不中断、切回即恢复**，
 * 并由 AI 控制台（ReportConsole）以独立 tab 统一输出执行日志（与周报/分析任务并列）。
 *
 * 设计要点：
 * - 状态常驻模块（不随组件卸载销毁）：解析中切页 → 返回后日志与结果仍在；
 * - 日志与草稿仅存内存（会话级语义）——图片/大文本不入 sessionStorage，避免配额问题；
 * - ReportConsole 通过 subscribe 订阅变更并渲染「AI 项目计划导入」tab。
 */
import { loadRun, persistRun, clearRun, type RunStatus } from '../ui/runStatus';

export interface AiImportLog {
  t: string;
  level: 'info' | 'ok' | 'error';
  msg: string;
}

export interface AiImportDraftRow {
  title: string;
  description: string;
  durationDays: number;
  assignee: string;
  status: string;
  startDate: string;
  include: boolean;
  rowKey: string;
}

/** T06424：PRD 导入面板未提交的选择态——File 不能 JSON 序列化，随模块级 store 存活，切卡/切页不丢 */
export interface PrdImportDesignDocDraft {
  name: string; text: string; docKind: 'design' | 'test'; includeInParse?: boolean; file?: File;
}
export type DraftUpdater<T> = T | ((prev: T) => T);

interface AiImportState {
  /** T00662：当前导入类型——控制台 tab 标题随类型变化（plan=AI 项目计划导入 / prd=从 PRD 导入） */
  kind: 'plan' | 'prd';
  busy: boolean;
  fileName: string;
  error: string;
  logs: AiImportLog[];
  rows: AiImportDraftRow[];
  /** 最近一次保存成功条数（用于控制台摘要展示） */
  lastSaved: number;
  /** T00839：本次执行开始时间戳（ms），供控制台 tab 展示实时耗时与悬停进度；非 busy 时为 undefined */
  startedAt?: number;
  /** T01038：结束后保留的最终耗时（ms） */
  finalElapsed?: number;
  /**
   * T03185（UX-07②）：本轮执行是否可被用户取消。
   * 必须进状态而不是只读模块变量——useSyncExternalStore 在快照引用未变时不会重渲染，
   * 面板的「取消」按钮会停在旧可见性上。
   */
  canCancel?: boolean;
  /**
   * T06424：已选但未点「确认」的 PRD 文件。置于模块级而非组件 state——切换能力卡片会卸载面板，
   * 原实现随组件销毁，切回后「确认」按钮因文件列表为空而消失。File 体积大且不可序列化，不落 sessionStorage。
   */
  prdPickedFiles: File[];
  /** T06424：关联设计/测试文档同样是确认前草稿，与 pickedFiles 同生命周期（避免切卡后已添加文档丢失） */
  prdDesignDocs: PrdImportDesignDocDraft[];
  /**
   * T00982：解析结果完成戳（ms）——解析结果写入会话存储后递增。
   * 解析期间切换页面会让面板组件卸载，若解析在卸载之后才完成，已挂载的实例看不到那次 setState；
   * 面板据此戳重新从会话存储载入结果，避免"控制台显示解析完成、结果却一条都没有"。
   */
  parseStamp?: number;
  /**
   * T06509：重置轮次。每次 reset 递增；长请求（PRD 解析）开工时记住轮次，
   * 回来时轮次已变即说明本轮被重置/被更替，直接丢弃结果，避免旧响应把已清空的草稿填回来。
   */
  resetSeq: number;
}

const initial: AiImportState = {
  kind: 'plan', busy: false, fileName: '', error: '', logs: [], rows: [], lastSaved: 0, startedAt: undefined,
  prdPickedFiles: [], prdDesignDocs: [], resetSeq: 0,
};

// T01038+：kind 随运行态持久化——刷新水合 finalElapsed 后成功徽标才能挂对卡片（plan/prd 两卡片共用本 store）
const KIND_KEY = 'mtask.run.aiimport.kind';
const persistKind = (k: AiImportState['kind']): void => { try { sessionStorage.setItem(KIND_KEY, k); } catch { /* ignore */ } };
const loadKind = (): AiImportState['kind'] | null => { try { return sessionStorage.getItem(KIND_KEY) as AiImportState['kind'] | null; } catch { return null; } };

// T01038：模块初始化时水合刷新前持久化的最终耗时
let state: AiImportState = (() => {
  const base: AiImportState = { ...initial };
  const h = loadRun('aiimport');
  if (h?.finalElapsed != null) {
    base.finalElapsed = h.finalElapsed;
    const k = loadKind();
    if (k === 'prd' || k === 'plan') base.kind = k;
  }
  return base;
})();
const listeners = new Set<() => void>();

/**
 * T03185（UX-07②）：正在执行的解析/导入的**取消句柄**。
 * 放在模块级与状态同生命周期：面板可能因切页卸载，但请求仍在跑——句柄不随组件消失，
 * 控制台与面板任一入口都能真正中断（AbortSignal），而不是只把前端日志清干净、请求照跑照落库。
 */
let abortFn: (() => void) | null = null;

function emit(): void {
  for (const l of listeners) l();
}

export const aiImportStore = {
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  getSnapshot(): AiImportState {
    return state;
  },
  /** 追加一行执行日志（控制台滚动输出） */
  log(msg: string, level: AiImportLog['level'] = 'info'): void {
    const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    state = { ...state, logs: [...state.logs, { t, level, msg }] };
    emit();
  },
  patch(p: Partial<AiImportState>): void {
    const next = { ...state, ...p };
    // T00839：仅在「非忙 → 忙」的瞬时记录起始（同一次执行内的再次置忙不重置）；离开忙态即清空，tab 不再残留时长
    if (p.busy === true && !state.busy) {
      next.startedAt = Date.now();
      next.finalElapsed = undefined;
      persistKind(next.kind);
      persistRun('aiimport', { status: 'running' as RunStatus, startedAt: next.startedAt });
    } else if (p.busy === false) {
      // T01038：离开忙态时由 startedAt 算最终耗时并保留（停止计时但保留最终耗时）
      const finalElapsed = next.startedAt ? Date.now() - next.startedAt : next.finalElapsed;
      next.startedAt = undefined;
      next.finalElapsed = finalElapsed;
      persistRun('aiimport', { status: 'success' as RunStatus, finalElapsed });
    }
    state = next;
    emit();
  },
  setRows(rows: AiImportDraftRow[]): void {
    state = { ...state, rows };
    emit();
  },
  /** T06424：已选 PRD 文件的草稿更新；支持函数式更新，调用处语义与 useState 一致 */
  setPrdPickedFiles(next: DraftUpdater<File[]>): void {
    const prev = state.prdPickedFiles;
    const files = typeof next === 'function' ? next(prev) : next;
    if (files === prev) return;
    state = { ...state, prdPickedFiles: files };
    emit();
  },
  /** T06424：关联设计/测试文档草稿更新；面板卸载后重新挂载仍可恢复 */
  setPrdDesignDocs(next: DraftUpdater<PrdImportDesignDocDraft[]>): void {
    const prev = state.prdDesignDocs;
    const docs = typeof next === 'function' ? next(prev) : next;
    if (docs === prev) return;
    state = { ...state, prdDesignDocs: docs };
    emit();
  },
  /** 重置执行区（保留面板选择态，如项目由会话级状态承载）。T00662：可指定导入类型。
   *  T06424：解析开始时（parseAll 已通过确认消费掉 pickedFiles）需保留确认前添加的关联文档草稿，
   *  否则解析后到最终导入之间 designDocs 被清空，随主 PRD 归档的设计/测试文档会丢。 */
  reset(kind: AiImportState['kind'] = 'plan', opts: { preservePrdDraft?: boolean } = {}): void {
    const preserved = opts.preservePrdDraft
      ? { prdPickedFiles: state.prdPickedFiles, prdDesignDocs: state.prdDesignDocs }
      : {};
    // T06509：轮次必须跨 reset 累计，不能被 initial 的 0 覆盖；长请求据此判断自己是否已过期
    const nextSeq = state.resetSeq + 1;
    state = { ...initial, kind, resetSeq: nextSeq, ...preserved };
    abortFn = null; // 重置即「本轮没有在跑」，避免留下指向上一轮的取消句柄
    persistKind(kind);
    clearRun('aiimport');
    emit();
  },
  /**
   * T03185（UX-07②）：登记/清除取消句柄。传 null 表示本轮已结束（发起方在 finally 里清）。
   * 同一时刻只允许一轮执行，后登记者覆盖前者——覆盖即说明上一轮已被更替，不是并发。
   */
  setAbort(fn: (() => void) | null): void {
    abortFn = fn;
    state = { ...state, canCancel: fn !== null };
    emit();
  },
  /** 是否存在可取消的执行中轮次（面板据此决定「取消解析」按钮是否可见/可用） */
  hasAbort(): boolean {
    return abortFn !== null;
  },
  /**
   * 用户发起的中断：调用句柄并清除，返回是否真的中断了一轮。
   * 没有句柄时返回 false，调用方（控制台「停止」）据此回落到原来的清态逻辑，不假装已取消。
   */
  cancelByUser(): boolean {
    if (!abortFn) return false;
    const fn = abortFn;
    this.setAbort(null);
    fn();
    return true;
  },
  /** T00662：控制台 tab 标题（随导入类型变化） */
  label(): string {
    return state.kind === 'prd' ? 'PRD 导入' : 'AI 项目计划导入';
  },
};
