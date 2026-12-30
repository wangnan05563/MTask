import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, CalendarRange, ChevronDown, ChevronUp, FolderInput, FolderPlus, ListTodo, Loader2, Minimize2, Palette, Paperclip, Pencil, Plus, Save, Sparkles, SquarePen, Trash2, Wand2, X, UnfoldVertical, FoldVertical } from 'lucide-react';
import { CopyButton } from '../ui/CopyButton';
import { FontColorButton } from '../ui/FontColorButton';
import { api, type ReqCategory, type ReqEntry } from '../api/client';
import { askConfirm, askInput } from '../ui/dialogs';
import { clearSessionState, usePersistentState, useSessionState } from '../ui/session';
import { ProjectListHint, loadProjectList, projectListPlaceholder, useProjectList } from '../ui/projectList'; // T02201
import { MarkdownContent } from '../ui/Markdown';
import { PinToggle } from '../ui/PinToggle';
import { GroupSelect } from '../ui/GroupSelect'; // T09299：当前分组下拉选择器（Label 前内置置顶按钮）
import { FavoriteToggle } from '../ui/FavoriteToggle'; // T03683：收藏切换（与提示词页共用同一组件）
import { TaskMoreMenu } from '../ui/TaskMoreMenu'; // T05810：低频操作收进与任务菜单同款的「更多操作」
import { ALL_FAV, isAllFav, isViewScope } from '../ui/favScope'; // T05687：分类下拉「全部收藏」哨兵；T09300：显示范围校验
import { focusSettingsTab } from '../ui/settingsTabs'; // T03685：工具条「归档」直达归档管理页
import { applyDeepLink } from '../ui/deepLink'; // T03685：focusSettingsTab 只落页签，切一级菜单要靠 deepLink（与 SonarScanPanel.goSettings 同口径）
import { AiPolishButton, resolveAiToolId } from '../ui/AiPolishButton'; // T00796 二轮：通用需求正文 AI 美化
import { NoticeToast, useNotice } from '../ui/notice'; // T09120：成功/失败提示对齐任务页分级提示
import { PromptOptimizeButton } from '../ui/PromptOptimizeButton'; // T00842 二轮：正文改写为结构化提示词
import { OPTIMIZE_SCOPE_REQ, useOptimizeStore } from '../stores/optimizeStore'; // T03684：优化运行态切页保持
import { relTime } from '../ui/format';
import { useActiveProject } from '../ui/activeProject'; // T06329：转计划默认项目跟随顶栏全局上下文
import { FilterBar, PageHeader, PageShell } from '../ui/layout'; // T06327：核心页统一页面壳、页头与吸顶筛选条
import { Tooltip } from '../ui/components'; // T09078：截断标题悬浮显示全量文本
import { AiMergeDialog, AiMergeToolbar, MergeRowCheckbox, mergeLimitNotice, mergeSourceList, useMergeSelection } from '../ui/aiMerge'; // T01115：通用需求多选 AI 合并
import { PendingImageStrip, RecordImageGallery, appendPastedImage, buildImageThumb, readClipboardImages, type PastedImage } from '../ui/imageAttachments'; // T08751：记录录入图片粘贴/挂载
import { buildDraftSavePayload, handleEnterSaveKey } from '../ui/enterSave'; // T09170：标题 Enter / 内容 Ctrl(Cmd)+Enter 保存

type ReqSortKey = 'updated_at' | 'created_at' | 'title' | 'manual';

/** T09300：持久化偏好的排序字段合法性校验（与下拉可选项同集合；非法值回退默认 updated_at） */
const REQ_SORT_KEYS: readonly ReqSortKey[] = ['manual', 'updated_at', 'created_at', 'title'];
function isReqSortKey(value: unknown): value is ReqSortKey {
  return typeof value === 'string' && (REQ_SORT_KEYS as readonly string[]).includes(value);
}

/** 手动排序：权重升序（0 视为未排过、排在已排序行之后）；权重相同回落更新时间降序 */
function compareManualWeight(a: ReqEntry, b: ReqEntry): number {
  const wa = a.sort_weight || 0;
  const wb = b.sort_weight || 0;
  if (wa !== wb) {
    if (wa === 0) return 1;
    if (wb === 0) return -1;
    return wa - wb;
  }
  return (b.updated_at || '').localeCompare(a.updated_at || '');
}

/** 依据当前排序条件对条目排序（不改变原始数组）；置顶项始终排在最前 */
function sortReqEntries(list: ReqEntry[], sortKey: ReqSortKey, sortDir: 'asc' | 'desc'): ReqEntry[] {
  return [...list].sort((a, b) => {
    // 置顶优先：置顶项固定在最前，组内再按用户字段/方向排序
    const pa = Boolean(a.pinned);
    const pb = Boolean(b.pinned);
    if (pa !== pb) return pa ? -1 : 1;
    if (sortKey === 'manual') return compareManualWeight(a, b);
    // 时间字段为 ISO 字符串可直接比较；名称按中文语言规则比较（数字感知）
    const cmp = sortKey === 'title'
      ? a.title.localeCompare(b.title, 'zh-Hans-CN', { numeric: true })
      : a[sortKey].localeCompare(b[sortKey]);
    return sortDir === 'asc' ? cmp : -cmp;
  });
}

/** 行类名：高亮动画、拖拽态与按压态按当前状态拼装 */
function reqRowClass(
  id: string,
  state: { readonly flashAt: Record<string, number>; readonly dragId: string; readonly overId: string; readonly pressId: string },
): string {
  let cls = 'arena-row';
  if (state.flashAt[id]) cls += ' flush';
  if (state.dragId === id) cls += ' item-dragging';
  else if (state.overId === id) cls += ' item-over';
  if (state.pressId === id) cls += ' item-pressing';
  return cls;
}

/** 空态文案：分类为空 / 全部收藏为空 / 收藏筛选下无收藏 / 分类下确实没有数据，四种情形分别说清 */
function reqEmptyHint(categoryCount: number, total: number, viewScope: 'all' | 'fav', allFav = false): string {
  if (categoryCount === 0) return '暂无分类，请先新建分类。';
  if (allFav) return '还没有收藏任何通用需求 —— 点标题左侧星标加入收藏，这里会跨分类汇总。';
  if (viewScope === 'fav' && total > 0) {
    return `该分类下有 ${total} 条通用需求，但都未收藏 —— 点标题左侧星标加入收藏，或把「显示范围」切回「全部显示」。`;
  }
  return '该分类下暂无通用需求。';
}

/** 遮罩点击关闭：把「点空白处关闭」下沉为文档级监听，避免在非交互容器上挂鼠标事件 */
function useOverlayDismiss(active: boolean, busy: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!active) return;
    const onDocClick = (e: MouseEvent) => {
      if (e.target === ref.current && !busy) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) close();
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [active, busy, close]);
  return ref;
}

/** 通用需求仓库：按分类管理"通用优秀实现/解决方案"，支持增删改查与一键复制 */
export function ReqPage() {
  const [categories, setCategories] = useState<ReqCategory[]>([]);
  // T09233：分类加载态——加载完成前分组下拉框不展示分组名称（占位承接当前值），悬浮用统一 Tooltip 提示
  const [categoriesPhase, setCategoriesPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  // T09299：分组置顶请求进行中——禁用置顶按钮，防止连点产生冗余请求或状态错乱
  const [catPinBusy, setCatPinBusy] = useState(false);
  // 当前分类：跨切换会话记忆用户选择，便于切回后继续操作
  // T09300：改为 localStorage 持久化偏好（重启/覆盖重装保留）；分类被删除时由 loadCategories 回落「全部收藏」
  const [activeCat, setActiveCat] = usePersistentState('req.activeCat', ALL_FAV);
  const [entries, setEntries] = useState<ReqEntry[]>([]);
  // T03684：搜索词/排序条件/显示范围跨页面切换保持——此前是组件级 useState，
  // App.tsx 切 tab 会卸载整页，回到本页即被重置（用户报「切页面后筛选/排序全丢」）
  const [search, setSearch] = useSessionState('req.search', '');
  const { notice, flash, dismiss: dismissNotice } = useNotice();

  // T00629：复制到待办任务——目标项目选择弹窗（与提示词页一致）
  const [taskCopyEntry, setTaskCopyEntry] = useState<ReqEntry | null>(null);
  const [taskCopyProjectId, setTaskCopyProjectId] = useState('');
  const [taskCopyBusy, setTaskCopyBusy] = useState(false);
  // T09176：需求菜单批量复制为待办任务——勾选集、批量队列进度与结果统计
  // 用哨兵值区分“默认记事项目（收集箱）”与“跟随当前项目”，否则有 currentProject 时收件箱选项永远被覆盖。
  const BATCH_INBOX = '__default__';
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [batchProjectId, setBatchProjectId] = useState('');
  const [batchResult, setBatchResult] = useState<{
    total: number; created: number; skipped: number; overwritten: number; failed: number;
    failures: Array<{ id: string; title: string; error: string }>;
    projectName?: string; transportError?: string;
  } | null>(null);
  // T03185（UX-05①②③④）：转计划的目标项目——同样只走「下拉 + 携带 ID」，不再让用户手输项目名。
  // 手输项目名会把名称送进 projectId 槽位，后端按 ID 校验直接报「目标项目不存在」（U13）。
  const [planEntry, setPlanEntry] = useState<ReqEntry | null>(null);
  const [planProjectId, setPlanProjectId] = useState('');
  const [planBusy, setPlanBusy] = useState(false);
  const [noteProject, setNoteProject] = useState<{ projectId: string; inboxId: string } | null>(null);
  const [currentProject] = useActiveProject(); // 当前全局项目，作转计划的默认预选
  const projectList = useProjectList(); // T02201：项目列表统一走容错层
  const { projects } = projectList;
  // 排序条件：sortKey 排序字段，sortDir 升降序（默认时间降序，与后端默认一致）
  // T03684：同 search，升为会话级持久（切菜单回来保持上次的排序选择）
  // T09300：排序字段/顺序改为 localStorage 持久化并做值域校验（非法值回退 updated_at / desc）
  const [sortKey, setSortKey] = usePersistentState<ReqSortKey>('req.sortKey', 'updated_at', isReqSortKey);
  const [sortDir, setSortDir] = usePersistentState<'asc' | 'desc'>('req.sortDir', 'desc', (v) => v === 'asc' || v === 'desc');
  // T03683：显示范围（'all' 全部显示 | 'fav' 只看收藏），与提示词页同键格式、同语义
  // T09300：改为持久化偏好 + 取值校验（非法值回退 all）
  const [viewScope, setViewScope] = usePersistentState<'all' | 'fav'>('req.viewScope', 'all', isViewScope);
  // 新建条目表单：录入状态跨会话持久化，切页后可续写
  const [creating, setCreating] = useSessionState('req.new.creating', false);
  const [newTitle, setNewTitle] = useSessionState('req.new.title', '');
  const [newContent, setNewContent] = useSessionState('req.new.content', '');
  const [newImages, setNewImages] = useState<PastedImage[]>([]);
  // 编辑草稿：entryId -> 草稿
  // T03684：草稿与展开态升为会话级——切到别的菜单再回来，编辑到一半的正文和展开的行都还在
  // （此前是组件级 useState，页面卸载即丢；这是用户报「状态保持失效」的主症状）
  const [drafts, setDrafts] = useSessionState<Record<string, { title: string; content: string; categoryId: string }>>('req.drafts', {});
  // 读取最新草稿用于异步 AI 结果回填时防并发覆盖。
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  // T09170：保存/新建请求进行中去重，避免快速连按 Enter 或重复点击产生多次请求。
  const savingRef = useRef<Set<string>>(new Set());
  const NEW_SAVE_KEY = '__new__';
  // 内容 展开/收起：expandedIds 记录已展开的条目 id，默认全部收起（点击标题切换，降低信息密度）
  const [expandedIds, setExpandedIds] = useSessionState<Record<string, boolean>>('req.expandedIds', {});
  // T03684：「提示词优化」的运行态与结果提升到模块级 store（键域 `req:`）。
  // 此前按钮的忙碌态在组件内、结果经 onOptimized 闭包回填：切一级菜单整页卸载后，
  // 呼吸态消失且 AI 回来时回填打在已卸载组件上被丢弃——用户等了半天「什么都没发生」。
  // 现在结果先 park 在 store，本页挂载即排入对应条目的编辑草稿（等价当场回填）。
  useOptimizeStore(OPTIMIZE_SCOPE_REQ, (id, result) => {
    const draft = drafts[id];
    // 编辑态已关闭（草稿不在）时不凭空造一条空标题草稿——那会把行渲染成「标题空着」的编辑态
    if (!draft) { flash('提示词优化已完成，但该条的编辑态已关闭，请重新进入编辑后再优化'); return; }
    setDrafts((prev) => ({ ...prev, [id]: { ...(prev[id] ?? draft), content: result.text } }));
    // T04808：完成文案标明本次输入来源（内容 / 标题），与提示词菜单口径一致
    flash(`提示词优化完成（输入来源：${result.source}），请核对后保存`);
  });
  // 记录高亮：保存/新增成功后对目标行打标记，flashAt 值变化触发行动画重放
  const [flashAt, setFlashAt] = useState<Record<string, number>>({});
  function dropReorder(targetId: string) {
    // 复查：「全部收藏」是跨分类子集，服务端按该哨兵 categoryId 找不到任何行，重排会返回 0 条却提示已保存。
    if (isAllFav(activeCat) || viewScope === 'fav') {
      setDragId(''); setOverId('');
      flash(isAllFav(activeCat) ? '「全部收藏」是跨分类汇总视图，不支持拖拽排序；请先选择具体分类' : '收藏筛选视图不支持拖拽排序；请切回「全部显示」');
      return;
    }
    if (!dragId || dragId === targetId) { setDragId(''); setOverId(''); return; }
    const ids = sortedEntries.map((x) => x.id); // T00494 修正：按显示顺序计算拖拽映射（此前用原始数组顺序，与界面所见不一致导致拖拽错乱）
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    setDragId(''); setOverId('');
    void api.post('/req-entries/reorder', { categoryId: activeCat, orderedIds: ids }).then(() => {
      flash('顺序已保存');
      void loadEntries(activeCat, search);
    }).catch((e) => flash(String((e as Error).message ?? e)));
  }

  // T00463：条目拖拽排序状态
  const [dragId, setDragId] = useState('');
  // T00489：按住行 200ms 才缩放（快速点击/点行内按钮不触发）
  const [pressId, setPressId] = useState('');
  const pressTimer = useRef<Record<string, ReturnType<typeof setTimeout>>>({}); // dragId 供 dropReorder 读取，setDragId 用于拖拽态重渲染
  const [overId, setOverId] = useState(''); // overId 供列表行接入拖拽高亮后读取，setOverId 用于拖拽悬停态重渲染
  // 调整分组：moveOpenId 记录当前展开分组选择器的条目 id（单开），'' 表示全部收起
  const [moveOpenId, setMoveOpenId] = useState('');
  // T05811：标题级 AI 美化/简化运行态；按条目隔离，避免一行操作把整页按钮都锁住
  const [aiTitleBusy, setAiTitleBusy] = useState<Record<string, 'beautify' | 'simplify' | ''>>({});
  // 分组选择器容器引用：用于判断点击是否落在菜单外部（点击外部收起）
  const moveRef = useRef<HTMLDivElement | null>(null);

  const loadCategories = useCallback(async () => {
    try {
      const cats = await api.get<ReqCategory[]>('/req-categories');
      setCategories(cats);
      setCategoriesPhase('ready');
      // 保持当前选中；选中项被删除或首次加载时回落到第一个分类
      setActiveCat((cur) => (isAllFav(cur) || cats.some((c) => c.id === cur) ? cur : ALL_FAV));
    } catch (e) {
      // T09233：分类取数失败显式化（此前静默为空，下拉恒空且无因由）
      setCategoriesPhase('error');
      flash(`通用需求分类加载失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  }, [flash]);

  const loadEntries = useCallback(async (categoryId: string, keyword: string) => {
    if (!categoryId) { setEntries([]); return; }
    const qs = new URLSearchParams();
    // T05687：「全部收藏」不传 categoryId，只带 favorited=1 —— 后端据此跨分组聚合
    if (isAllFav(categoryId)) qs.set('favorited', '1');
    else qs.set('categoryId', categoryId);
    if (keyword.trim()) qs.set('keyword', keyword.trim());
    setEntries(await api.get<ReqEntry[]>(`/req-entries?${qs.toString()}`));
  }, []);

  useEffect(() => { void loadCategories(); }, [loadCategories]);
  useEffect(() => { void loadEntries(activeCat, search); }, [activeCat, search, loadEntries]);

  // ---------- 分类管理 ----------
  async function addCategory() {
    const name = await askInput({ title: '新建通用需求分类', placeholder: '请输入分类名称' });
    if (!name) return;
    try {
      const created = await api.post<ReqCategory>('/req-categories', { name });
      await loadCategories();
      setActiveCat(created.id);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  async function renameCategory(cat: ReqCategory) {
    const name = await askInput({ title: '重命名分类', defaultValue: cat.name });
    if (!name || name === cat.name) return;
    try {
      await api.patch(`/req-categories/${cat.id}`, { name });
      void loadCategories();
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  async function removeCategory(cat: ReqCategory) {
    const cnt = cat.reqCount ?? 0;
    const archivedCnt = cat.archivedCount ?? 0;
    // 影响面文案先算好再插值：避免模板字面量嵌套（内层模板写在外层 ${} 里）
    // 已归档条目也会随 ON DELETE CASCADE 物理删除，必须显式提示，避免「只删分类」的误判
    const parts: string[] = [];
    if (cnt > 0) parts.push(`其下 ${cnt} 条未归档通用需求`);
    if (archivedCnt > 0) parts.push(`${archivedCnt} 条已归档通用需求`);
    const impact = parts.length ? `将一并删除：${parts.join('、')}，` : '';
    const ok = await askConfirm(`确认删除分类「${cat.name}」？${impact}此操作不可恢复。`);
    if (!ok) return;
    try {
      await api.del(`/req-categories/${cat.id}`);
      void loadCategories();
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  /** T09299：分组置顶/取消置顶——PATCH /req-categories/:id { pinned }，成功后重拉分类（后端按置顶优先排序） */
  async function toggleCategoryPin(cat: ReqCategory) {
    if (catPinBusy) return;
    const next = !cat.pinned;
    setCatPinBusy(true);
    try {
      await api.patch(`/req-categories/${cat.id}`, { pinned: next });
      await loadCategories();
      flash(next ? `已置顶分组「${cat.name}」` : `已取消置顶分组「${cat.name}」`);
    } catch (e) {
      flash(`分组置顶操作失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setCatPinBusy(false);
    }
  }

  // ---------- 条目增删改查 ----------
  /** 新建表单：把粘贴图片加入待上传列表（数量/总字节上限与服务端一致） */
  function addNewImage(url: string) {
    setNewImages((prev) => appendPastedImage(prev, url, (message) => flash(message)));
  }

  /** 新建表单：移除尚未上传的粘贴图片 */
  function removeNewImage(id: string) {
    setNewImages((prev) => prev.filter((img) => img.id !== id));
  }

  /** 已保存记录：删除单张附件（与任务截图共用 /images/:id） */
  async function removeSavedImage(_entryId: string, imageId: string) {
    if (!(await askConfirm('删除该附件？删除后不可恢复。'))) return;
    try {
      await api.del(`/images/${imageId}`);
      void loadEntries(activeCat, search);
      flash('附件已删除');
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  async function createEntry() {
    const title = newTitle.trim();
    if (!title) { flash('标题不能为空，未保存', 'error'); return; }
    if (!activeCat || isAllFav(activeCat)) { flash('请先选择具体分类，再保存通用需求', 'error'); return; }
    if (savingRef.current.has(NEW_SAVE_KEY)) return;
    savingRef.current.add(NEW_SAVE_KEY);
    try {
      // T08751：图片随记录同事务落库
      // T08751：原图 + 缩略图一起提交；缩略图失败由服务端回退原图
      const images = await Promise.all(
        newImages.map(async (img) => ({ data: img.url, thumb: await buildImageThumb(img.url) })),
      );
      await api.post('/req-entries', {
        categoryId: activeCat,
        title,
        content: newContent,
        images,
      });
      setNewTitle('');
      setNewContent('');
      setNewImages([]);
      setCreating(false);
      // 提交成功后清空持久化缓存，避免下次继续显示旧录入内容
      clearSessionState('req.new.creating');
      clearSessionState('req.new.title');
      clearSessionState('req.new.content');
      clearSessionState('req.new.images');
      flash('已保存');
      void loadEntries(activeCat, search);
      void loadCategories();
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      savingRef.current.delete(NEW_SAVE_KEY);
    }
  }

  async function saveDraft(p: ReqEntry) {
    const savedDraft = drafts[p.id];
    const validation = buildDraftSavePayload(savedDraft, p);
    if (!validation.ok) { flash(validation.error, 'error'); return; }
    if (savingRef.current.has(p.id)) return;
    savingRef.current.add(p.id);
    try {
      await api.patch(`/req-entries/${p.id}`, validation.payload);
      setDrafts((prev) => {
        // 请求期间用户取消后又进入编辑生成的新草稿不能被旧响应删掉。
        if (!prev[p.id] || prev[p.id] !== savedDraft) return prev;
        const next = { ...prev };
        delete next[p.id];
        return next;
      });
      setFlashAt((prev) => ({ ...prev, [p.id]: Date.now() }));
      flash('已保存');
      void loadEntries(activeCat, search);
      void loadCategories();
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      savingRef.current.delete(p.id);
    }
  }

  async function removeEntry(p: ReqEntry) {
    if (!(await askConfirm(`删除通用需求「${p.title}」？此操作不可恢复。`))) return;
    try {
      await api.del(`/req-entries/${p.id}`);
      void loadEntries(activeCat, search);
      void loadCategories();
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * T05811：把标题级 AI 美化/简化的结果落进**编辑草稿**，不直接改库。
   * 用户可在草稿里核对/继续修改，再点保存才真正覆盖原记录；失败与空文本都在按钮层给出明确反馈。
   */
  async function aiRewriteTitle(p: ReqEntry, mode: 'beautify' | 'simplify') {
    if (aiTitleBusy[p.id]) return;
    const draft = drafts[p.id];
    const baseTitle = draft?.title ?? p.title;
    const baseContent = draft?.content ?? p.content;
    if (!baseTitle.trim()) {
      flash('该需求无标题可操作', 'error');
      return;
    }
    if (mode === 'simplify' && !baseContent.trim()) {
      flash('AI 简化需先有正文内容 —— 请先展开并补充这条通用需求的描述', 'error');
      return;
    }
    setAiTitleBusy((prev) => ({ ...prev, [p.id]: mode }));
    try {
      const toolId = await resolveAiToolId();
      if (!toolId) { flash('请先在「模型管理」页添加并选择 AI 工具', 'error'); return; }
      const endpoint = mode === 'beautify' ? '/ai/beautify' : '/ai/simplify';
      const body = mode === 'beautify'
        ? { toolId, title: baseTitle }
        : { toolId, title: baseTitle, description: baseContent };
      const r = await api.post<{ ok: boolean; content?: string; error?: string }>(endpoint, body);
      if (!r.ok) { flash(r.error ?? (mode === 'beautify' ? 'AI 美化失败' : 'AI 简化失败'), 'error'); return; }
      const nextTitle = (r.content ?? '').trim();
      if (!nextTitle) { flash(mode === 'beautify' ? 'AI 未返回美化标题' : 'AI 未返回简化标题', 'error'); return; }
      // 请求期间用户可能已修改标题或关闭编辑态：以请求发起时的快照为准，禁止异步结果覆盖用户输入。
      const latest = draftsRef.current[p.id];
      const actionLabel = mode === 'beautify' ? '美化' : '简化';
      if (draft && !latest) {
        flash(`编辑态已关闭，AI ${actionLabel}结果未应用；请重新进入编辑后再操作`, 'error');
        return;
      }
      if (draft && latest && latest.title !== draft.title) {
        flash(`标题已被修改，AI ${actionLabel}结果未覆盖；请核对后重新操作`, 'error');
        return;
      }
      if (!draft && latest && latest.title.trim() !== p.title.trim()) {
        flash(`标题已被修改，AI ${actionLabel}结果未覆盖；请核对后重新操作`, 'error');
        return;
      }
      // 复查：只替换标题，保留用户尚未保存的正文/分类草稿，不能把编辑中的内容回退成服务端旧值。
      setDrafts((prev) => ({
        ...prev,
        [p.id]: {
          title: nextTitle,
          content: prev[p.id]?.content ?? baseContent,
          categoryId: prev[p.id]?.categoryId ?? draft?.categoryId ?? p.category_id,
        },
      }));
      setFlashAt((prev) => ({ ...prev, [p.id]: Date.now() }));
      flash(mode === 'beautify'
        ? 'AI 美化完成，已填入标题草稿，请核对后保存'
        : '已简化（限 40 字），已填入标题草稿，请核对后保存');
    } catch (e) {
      flash(`${mode === 'beautify' ? 'AI 美化失败' : 'AI 简化失败'}：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setAiTitleBusy((prev) => ({ ...prev, [p.id]: '' }));
    }
  }

  /**
   * T03185（UX-05①②④）：转计划——打开目标项目选择弹窗。
   * 此前是「输入项目名称」的文本框，名称被直接塞进 projectId 字段，后端 `WHERE id = ?` 必然落空，
   * 用户看到「目标项目不存在」却不知道为什么；同名项目更无从区分。改为下拉携带 ID 后由构造消除。
   */
  function toPlan(p: ReqEntry) {
    setPlanEntry(p);
    setPlanProjectId('');
    setNoteProject(null);
    void loadProjectList(true);
    void api.get<{ projectId: string; inboxId: string }>('/settings/note-project')
      .then(setNoteProject)
      .catch(() => setNoteProject(null)); // 读不到默认项目不影响：仍可手选
  }

  /**
   * 默认项目预选（UX-05①）：弹窗打开且项目列表就绪后，按「当前正在看的项目 → 默认记事项目 → 收集箱」
   * 依次取第一个仍然有效的 ID。合法性以列表为准，持久化的项目指针可能已随项目删除而失效。
   */
  useEffect(() => {
    if (!planEntry || planProjectId || projects.length === 0) return;
    const valid = (id: string) => (id && projects.some((x) => x.id === id) ? id : '');
    const fallback = valid(currentProject) || valid(noteProject?.projectId ?? '') || valid(noteProject?.inboxId ?? '');
    if (fallback) setPlanProjectId(fallback);
  }, [planEntry, planProjectId, projects, currentProject, noteProject]);

  /** T03185：确认转计划（项目必选——计划必须挂在具体项目下，无项目时按钮禁用并给出出口） */
  async function confirmToPlan() {
    if (!planEntry || !planProjectId) return;
    const p = planEntry;
    const targetName = projects.find((x) => x.id === planProjectId)?.name ?? '所选项目';
    setPlanBusy(true);
    try {
      const r = await api.post<{ plan: unknown; reused?: boolean }>('/plans/from-req', { reqEntryId: p.id, projectId: planProjectId });
      flash(r?.reused
        ? `该需求已转存为计划任务，请勿重复转存`
        : `已将「${p.title}」转存到「${targetName}」的项目计划`);
      setPlanEntry(null);
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
    finally { setPlanBusy(false); }
  }

  /** T00629：复制到待办任务——支持**指定目标项目**（弹窗选择；不选则落默认记事项目/收集箱） */
  async function copyToTask(p: ReqEntry) {
    setTaskCopyEntry(p);
    setTaskCopyProjectId('');
    // T02201：弹窗打开时强制刷新一次（单飞 + 超时 + 重试由容错层承担），
    // 失败不再静默——下拉显示占位文案并可点重试；不选项目仍落默认收集箱。
    void loadProjectList(true);
  }

  /** T00629：确认复制到待办（目标项目可选） */
  async function confirmCopyToTask() {
    if (!taskCopyEntry) return;
    const p = taskCopyEntry;
    const targetName = taskCopyProjectId
      ? (projects.find((x) => x.id === taskCopyProjectId)?.name ?? '所选项目')
      : '默认记事项目（收集箱）';
    setTaskCopyBusy(true);
    try {
      const r = await api.post<{ ok: boolean; reused: boolean }>(`/req-entries/${p.id}/to-task`,
        taskCopyProjectId ? { projectId: taskCopyProjectId } : {});
      flash(r.reused
        ? `目标项目已有同标题待办，已复用（${targetName}）`
        : `已复制「${p.title}」到待办任务（${targetName}）`);
      setTaskCopyEntry(null);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      setTaskCopyBusy(false);
    }
  }

  /** 复制到剪贴板：统一走 Clipboard API，失败时给出可见提示（S1874：不再使用已废弃的 execCommand） */
  async function copyEntry(p: ReqEntry) {
    try {
      await navigator.clipboard.writeText(p.content);
      flash('已复制到剪贴板');
    } catch {
      flash('复制失败：当前环境不允许访问剪贴板，请手动选择文本复制');
    }
  }

  /** 置顶/取消置顶：切换后重新拉取，置顶项经前端排序始终排在最前 */
  async function togglePin(p: ReqEntry) {
    try {
      await api.patch(`/req-entries/${p.id}`, { pinned: !p.pinned });
      void loadEntries(activeCat, search);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  /** T03683：收藏/取消收藏——乐观改本地行，失败回滚并提示（与提示词页 toggleFavorite 同口径）。
   *  条目列表是本页自持的 useState（非 useResource），直接 setEntries 即可，无需整表 reload。 */
  async function toggleFavorite(p: ReqEntry) {
    const next = !p.is_favorited;
    const withFlag = (favorited: boolean) => entries.map((x) => (x.id === p.id ? { ...x, is_favorited: favorited } : x));
    setEntries(withFlag(next));
    try {
      await api.patch(`/req-entries/${p.id}`, { isFavorited: next });
      flash(next ? `已收藏「${p.title}」` : `已取消收藏「${p.title}」`);
    } catch (e) {
      setEntries(withFlag(!next));
      flash(`收藏失败，已还原：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** T03685：归档条目（删除改归档）——与提示词页 T00525 同语义：列表不再显示、数据保留，
   *  可在「设置 → 归档 → 归档通用需求」区还原或彻底删除。 */
  async function archiveEntry(p: ReqEntry) {
    if (!(await askConfirm(`归档通用需求「${p.title}」？归档后列表不再显示（数据保留），可在「设置 → 归档」还原。`))) return;
    try {
      await api.patch(`/req-entries/${p.id}`, { archived: true });
      flash('已归档');
      void loadEntries(activeCat, search);
      void loadCategories(); // 分类计数随归档变化
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  /** 调整分组：切换条目所属分类；目标与当前相同则仅提示不发请求 */
  async function moveEntry(p: ReqEntry, targetId: string) {
    setMoveOpenId('');
    if (targetId === p.category_id) {
      flash('已在该分组');
      return;
    }
    try {
      await api.patch(`/req-entries/${p.id}`, { categoryId: targetId });
      const cat = categories.find((c) => c.id === targetId);
      flash('已调整至「' + (cat?.name ?? '未分类') + '」分组');
      void loadEntries(activeCat, search);
      void loadCategories();
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  // 分组选择器：点击外部区域自动收起（仅在打开时挂载监听，避免全局事件常驻）
  useEffect(() => {
    if (!moveOpenId) return;
    const onDocClick = (e: MouseEvent) => {
      if (moveRef.current && !moveRef.current.contains(e.target as Node)) setMoveOpenId('');
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [moveOpenId]);

  // ---- 行级交互回调（S3776/S6847：从 JSX 内联箭头下沉；指针事件统一走 pointer 系列，兼容触屏长按） ----
  const startPress = (id: string, target: EventTarget | null) => {
    if ((target as HTMLElement).closest('button, input, select, a, textarea, label')) return;
    pressTimer.current[id] = globalThis.setTimeout(() => setPressId(id), 200);
  };
  const endPress = (id: string) => {
    clearTimeout(pressTimer.current[id]);
    if (pressId) setPressId('');
  };
  const endPressRow = (id: string) => {
    clearTimeout(pressTimer.current[id]);
    if (pressId === id) setPressId('');
  };
  const rowCls = (id: string) => reqRowClass(id, { flashAt, dragId, overId, pressId });
  const dragStartRow = (id: string, e: React.DragEvent) => { setDragId(id); e.dataTransfer.effectAllowed = 'move'; };
  const dragEndRow = () => { setDragId(''); setOverId(''); };
  const dragOverRow = (id: string, e: React.DragEvent) => { e.preventDefault(); if (id !== dragId) setOverId(id); };

  /** 依据当前排序条件对条目排序（不改变原始 state）；置顶项始终排在最前 */
  const sortedEntries = sortReqEntries(entries, sortKey, sortDir);

  /** T03683：显示范围「收藏」= 只看已收藏的行。
   *  收藏视图下禁用拖拽（draggable 判定见列表行）：拖拽提交的 orderedIds 只覆盖子集，
   *  重排语义会作用不到未显示的兄弟条目，容易把权重写得与用户所见不符。 */
  const visibleEntries = viewScope === 'fav' ? sortedEntries.filter((p) => Boolean(p.is_favorited)) : sortedEntries;
  // T09176：批量复制待办——勾选当前列表条目，分片队列提交避免大数量卡死界面；网络失败保留勾选
  const visibleIds = useMemo(() => visibleEntries.map((p) => p.id), [visibleEntries]);
  const visibleIdKey = visibleIds.join('\u0001');
  // 切换分类/搜索/收藏视图后清理不可见条目的勾选，避免“已选 N 条”统计/批量复制到隐藏行。
  useEffect(() => {
    setBatchSelected((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(visibleIds);
      const next = new Set(Array.from(prev).filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleIdKey]);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => batchSelected.has(id));
  function toggleBatchSelect(id: string, checked: boolean) {
    setBatchSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  }
  function toggleBatchSelectAllVisible() {
    setBatchSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visibleIds.forEach((id) => next.delete(id));
      else visibleIds.forEach((id) => next.add(id));
      return next;
    });
  }
  async function runBatchCopyToTasks() {
    const ids = Array.from(batchSelected);
    if (ids.length === 0) { flash('请先勾选需求'); return; }
    if (batchBusy) return;
    setBatchBusy(true);
    setBatchResult(null);
    setBatchProgress({ done: 0, total: ids.length });
    let created = 0; let skipped = 0; let overwritten = 0; let failed = 0;
    const failures: Array<{ id: string; title: string; error: string }> = [];
    let projectName: string | undefined;
    let transportError: string | undefined;
    const CHUNK_SIZE = 20;
    const batchTargetProjectId = batchProjectId === BATCH_INBOX ? '' : (batchProjectId || currentProject || '');
    try {
      for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const chunk = ids.slice(i, i + CHUNK_SIZE);
        try {
          const r = await api.post<{
            ok: boolean; total: number; created: number; skipped: number; overwritten: number; failed: number;
            projectId: string; projectName?: string; operator?: string;
            failures?: Array<{ id: string; title: string; error: string }>;
          }>('/req-entries/batch-to-task', {
            ids: chunk,
            ...(batchTargetProjectId ? { projectId: batchTargetProjectId } : {}),
            onDuplicate: 'skip',
          });
          created += r.created ?? 0;
          skipped += r.skipped ?? 0;
          overwritten += r.overwritten ?? 0;
          failed += r.failed ?? 0;
          projectName = r.projectName ?? projectName;
          if (Array.isArray(r.failures)) failures.push(...r.failures);
        } catch (e) {
          // 网络/服务异常：提示操作失败，保留当前全部勾选状态，可重试
          transportError = e instanceof Error ? e.message : String(e);
          break;
        } finally {
          setBatchProgress({ done: Math.min(i + chunk.length, ids.length), total: ids.length });
        }
      }
      if (transportError) {
        setBatchResult({ total: ids.length, created, skipped, overwritten, failed, failures, projectName, transportError });
        flash('操作失败，请重试');
        return;
      }
      const result = { total: ids.length, created, skipped, overwritten, failed: Math.max(failed, failures.length), failures, projectName };
      setBatchResult(result);
      // 成功/跳过项取消勾选，失败项保留勾选便于重试
      const failedIds = new Set(failures.map((f) => f.id));
      setBatchSelected(new Set(Array.from(failedIds)));
      flash(`批量复制完成：成功 ${created} 条，跳过 ${skipped} 条${failures.length ? `，失败 ${failures.length} 条` : ''}`);
    } finally {
      setBatchBusy(false);
      setBatchProgress(null);
    }
  }
  // T01115：多选 + AI 合并弹窗；只对当前离线列表内的条目生效
  const merge = useMergeSelection(visibleEntries.map((p) => p.id));
  const [mergeOpen, setMergeOpen] = useState(false);
  function openMerge() {
    const notice = mergeLimitNotice(merge.selectedIds.size);
    if (notice) { flash(notice); return; }
    setMergeOpen(true);
  }
  /** T01115：确认后刷新当前分类，置顶高亮新记录并清空多选。 */
  async function handleMergeApplied(newRecord: Record<string, unknown>) {
    const newId = String(newRecord.id ?? '');
    const count = merge.selectedIds.size;
    merge.clear();
    setMergeOpen(false);
    await loadEntries(activeCat, search);
    if (newId) setFlashAt((prev) => ({ ...prev, [newId]: Date.now() }));
    flash(`AI 合并完成：${count} 条通用需求已生成新记录`);
  }

  /** 全部展开/收起的当前判定：列表非空且每行都已展开才显示「收起」（标题与图标共用同一结果） */
  const allExpanded = entries.length > 0 && entries.every((x) => expandedIds[x.id]);

  // 遮罩点击关闭：文档级监听替代遮罩容器上的鼠标事件（容器保持非交互语义）
  const taskCopyOverlayRef = useOverlayDismiss(taskCopyEntry !== null, taskCopyBusy, () => setTaskCopyEntry(null));
  const planOverlayRef = useOverlayDismiss(planEntry !== null, planBusy, () => setPlanEntry(null));

  /* T09233：分组下拉框的加载态与悬浮名称——首次加载完成前不展示分组名称（占位项承接当前选中值），
     悬浮经 Design System Tooltip 提示；加载完成后名称常显，悬浮仍可看到当前分组名称。 */
  const categoriesLoading = categoriesPhase === 'loading' && categories.length === 0;
  const categoriesUnavailable = categoriesPhase === 'error' && categories.length === 0;
  // T09299：当前选中的具体分组（「全部收藏」/ 分类尚未加载到时为 undefined，不渲染置顶按钮）
  const activeReqCat = isAllFav(activeCat) ? undefined : categories.find((c) => c.id === activeCat);
  const activeCatLabel = isAllFav(activeCat) ? '全部收藏' : (activeReqCat?.name ?? '');
  const groupNameTip = categoriesLoading ? '分组加载中…' : (activeCatLabel ? `当前分组：${activeCatLabel}` : '分组加载失败');
  const showPendingGroupOption = (categoriesLoading || categoriesUnavailable) && !isAllFav(activeCat);

  return (
    <PageShell className="mt-req-page">
      <PageHeader
        title="通用需求"
        minimal
        description="沉淀可复用的优秀实现与方案；按分类维护，支持收藏、排序、转计划与测试用例追溯。"
      />
      {/* 悬浮操作按钮 + 行 hover 高亮 + 记录高亮动画：类名与任务页体验一致 */}
      <style>{`
        .arena-row { transition: background-color .15s ease, transform .12s ease; }
        /* T00467/T00468：图标按钮 hover 动画 */
        .tbtn-anim svg { transition: transform .18s ease; }
        .tbtn-anim:hover svg { transform: scale(1.2) rotate(8deg); }
        .tbtn-anim:active svg { transform: scale(.88); }
        .arena-row.item-pressing { transform: scale(.985); } /* T00489：仅按住行触发 */
        .arena-row:hover { background: var(--surface-2); }
        .abtn { opacity: 0; visibility: visible; pointer-events: none; transition: opacity .15s ease; }
        /* T00469 的 hover/active 两档曾在本页原样再抄一遍：页面级样式在文档里更靠后且特异性更高，
           会把 App.tsx 修正过特异性后的「按下回弹」盖成 0.9 档。T04547 收回单源，
           本页只保留自己独有的「行悬浮才显形」规则。 */
        .abtn svg { transition: transform .15s ease; }
        .arena-row:hover .abtn, .arena-row:focus-within .abtn { opacity: 1; pointer-events: auto; }
        /* 触屏没有 hover：行内复制/编辑/归档/更多必须常显，否则移动端完全点不到 */
        @media (hover: none), (pointer: coarse) { .abtn { opacity: 1; pointer-events: auto; } }
        /* 窄屏：行内操作常显后会挤占标题宽度（390px 实测标题被压成 0）。
           让头部换行：星标/置顶 → 标题独占一行 → 操作按钮一行，保证标题始终可读。 */
        @media (max-width: 640px) {
          .arena-row .row-head { flex-wrap: wrap; }
          .arena-row .row-title-btn { flex: 1 0 100%; order: 2; }
          .arena-row .row-head > .abtn { order: 3; }
        }
        @keyframes rowflush { 0% { background: var(--accent-soft); } 100% { background: transparent; } }
        .arena-row.flush { animation: rowflush 1.4s ease; }
        .item-dragging { opacity: .5; box-shadow: 0 8px 20px rgba(0,0,0,.25); border-color: var(--accent) !important; }
        .item-over { box-shadow: inset 0 3px 0 var(--accent); border-color: var(--accent) !important; }
        .move-btn:hover { color: var(--accent); }
      `}</style>
      {/* 工具栏：分类切换与管理 */}
      <FilterBar className="op-host" ariaLabel="通用需求筛选" style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        {/* T09299：分组下拉选择器——Label（分组名称）前内置统一置顶按钮；T09233 的加载态与悬浮名称口径不变 */}
        <GroupSelect
          value={activeCat}
          onChange={setActiveCat}
          ariaLabel="需求分类筛选"
          busy={categoriesLoading}
          tip={groupNameTip}
          pin={activeReqCat ? {
            pinned: Boolean(activeReqCat.pinned),
            busy: catPinBusy,
            onToggle: () => void toggleCategoryPin(activeReqCat),
          } : null}
        >
          {/* T05687：首项固定「全部收藏」，跨分组聚合；主题色底与普通分类区分 */}
          <option value={ALL_FAV} style={{ background: 'var(--accent)', color: 'var(--accent-text)', fontWeight: 600 }}>★ 全部收藏</option>
          {showPendingGroupOption && (
            <option data-t09233="group-name-pending" value={activeCat} disabled>{categoriesUnavailable ? '分组加载失败' : ' '}</option>
          )}
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}（{c.reqCount ?? 0}）</option>)}
        </GroupSelect>
        {/* T00510 调整：分类管理三按钮与任务菜单项目按钮组同款——纯图标+边框、同组紧跟下拉、悬浮显示。
            T09233：无标题图标按钮统一复用 tbtn-anim 动效与任务菜单图标按钮基线（padding 6px 7px / 1px 边框）。 */}
        <span className="op-hidden" style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
        <button onClick={() => void addCategory()} title="新建分类 — 新增一个通用需求分类" aria-label="新建分类：新增一个通用需求分类"
          className="tbtn-anim"
          style={{ display: 'inline-flex', alignItems: 'center', padding: '6px 7px', fontSize: 'var(--fs-s)', background: 'transparent', border: '1px solid var(--border-strong)', borderRadius: 6, cursor: 'pointer' }}>
          <FolderPlus size={13} />
        </button>
        {activeCat && !isAllFav(activeCat) && (
          <>
          <button onClick={() => { const c = categories.find((c) => c.id === activeCat); if (c) void renameCategory(c); }} className="tbtn-anim"
            style={{ display: 'inline-flex', alignItems: 'center', padding: '6px 7px', fontSize: 'var(--fs-s)', background: 'transparent', border: '1px solid var(--border-strong)', borderRadius: 6, cursor: 'pointer' }}
            title="重命名 — 修改当前分类名称" aria-label="重命名：修改当前分类名称">
            <SquarePen size={13} />
          </button>
          <button onClick={() => { const c = categories.find((c) => c.id === activeCat); if (c) void removeCategory(c); }} className="tbtn-anim"
            style={{ display: 'inline-flex', alignItems: 'center', padding: '6px 7px', fontSize: 'var(--fs-s)', color: 'var(--danger)', background: 'transparent', border: '1px solid var(--danger)', borderRadius: 6, cursor: 'pointer' }}
            title="删除分类 — 删除当前分类及其下通用需求" aria-label="删除分类：删除当前分类及其下通用需求">
            <Trash2 size={13} />
          </button>
          </>
        )}
        </span>
        {activeCat && (
            <button className="tbtn-anim op-hidden" onClick={() => { // T00760：默认隐藏悬浮显示
              const ids = entries.map((x) => x.id);
              setExpandedIds(allExpanded ? {} : Object.fromEntries(ids.map((id) => [id, true])));
            }} title={allExpanded ? '全部收起 — 收起全部通用需求内容' : '全部展开 — 展开全部通用需求内容'} aria-label="全部展开或收起通用需求内容"
              style={{ display: 'inline-flex', alignItems: 'center', padding: '6px 7px', fontSize: 'var(--fs-s)', background: 'transparent', color: 'var(--text)', border: '1px solid var(--border-strong)', borderRadius: 6, cursor: 'pointer' }}>
              {allExpanded ? <FoldVertical size={13} /> : <UnfoldVertical size={13} />}
            </button>
        )}
        <button
          onClick={() => { setCreating(!creating); setNewTitle(''); setNewContent(''); setNewImages([]); }}
          disabled={!activeCat || isAllFav(activeCat)}
          // 无文字纯图标按钮：悬浮提示随状态切换（新建/收起）；T09233：统一复用 tbtn-anim 动效与图标按钮基线
          // T00760：默认隐藏悬浮显示
          title={isAllFav(activeCat) ? '请先切换到具体分类，再新建通用需求' : creating ? '收起 — 收起新建通用需求表单' : '新建通用需求 — 展开新建通用需求表单'}
          aria-label={creating ? '收起：收起新建通用需求表单' : '新建通用需求：展开新建通用需求表单'}
          className="op-hidden tbtn-anim"
          style={{ marginLeft: 12, background: 'var(--accent)', color: 'var(--accent-text)', border: '1px solid var(--accent)', padding: '6px 7px', borderRadius: 6, cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
        >
          <Plus size={13} />
        </button>
        {/* T05811：标题级 AI 美化/简化已落到每条需求的工具栏（结果进草稿不覆盖原文）。
            顶部工具栏不再保留「未排期」占位，避免同一能力出现两套入口语义。 */}
        <span className="op-hidden" style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
          {/* T03685：工具条「归档」由未开放占位转为真实入口——进入归档管理页（还原/彻底删除都在那里），
              行内归档按钮负责把条目送进来，两者构成完整闭环 */}
          <button className="tbtn-anim" data-t03685="archive-hub"
            onClick={() => { focusSettingsTab('archive'); applyDeepLink({ projectId: '', tab: 'settings' }); }}
            title="归档管理 — 打开「设置 → 归档」查看并还原/彻底删除已归档的通用需求"
            aria-label="归档管理：打开归档管理页"
            style={{ display: 'inline-flex', alignItems: 'center', padding: '6px 7px', fontSize: 'var(--fs-s)', background: 'transparent', border: '1px solid var(--border-strong)', borderRadius: 6, cursor: 'pointer' }}>
            <Archive size={13} />
          </button>
        </span>
        {/* T03683：显示范围（全部显示 / 收藏）——与提示词页同位置同口径的筛选控件 */}
        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <select
            data-t03683="view-scope"
            value={viewScope}
            onChange={(e) => setViewScope(e.target.value as 'all' | 'fav')}
            title="显示范围 — 全部通用需求或只看已收藏"
            aria-label="显示范围：选择显示全部通用需求还是只看已收藏"
            style={{ padding: 6, fontSize: 'var(--fs-s)', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)' }}
          >
            <option value="all">全部显示</option>
            <option value="fav">收藏</option>
          </select>
        </span>
        <span className="op-hidden" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <span className="op-hidden" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <select
          value={sortKey}
          onChange={(e) => setSortKey(e.target.value as ReqSortKey)}
          title="排序字段" aria-label="排序字段"
          style={{ padding: 6, fontSize: 'var(--fs-s)' }}
        >
          <option value="manual">手动排序</option>
          <option value="updated_at">更新时间</option>
          <option value="created_at">创建时间</option>
          <option value="title">名称</option>
        </select>
        </span>
        </span>
        <span className="op-hidden" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <span className="op-hidden" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <select
          value={sortDir}
          onChange={(e) => setSortDir(e.target.value as 'asc' | 'desc')}
          title="排序方式" aria-label="排序方式"
          style={{ padding: 6, fontSize: 'var(--fs-s)' }}
        >
          <option value="desc">降序</option>
          <option value="asc">升序</option>
        </select>
        </span>
        </span>
        <input
          className="op-hidden" // T00893：搜索框对齐其它工具栏控件的「默认隐藏、悬浮宿主区显示」约定
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="搜索需求（标题或内容）" placeholder="搜索标题/内容…" data-page-search
          style={{ padding: '6px 8px', border: '1px solid var(--border-strong)', borderRadius: 6, fontSize: 'var(--fs-s)', marginLeft: 'auto' }}
        />
        <NoticeToast notice={notice} onDismiss={dismissNotice} />
      </FilterBar>

      {/* 新建条目表单 */}
      {creating && (
        <div style={{ border: '1px solid var(--border-strong)', borderRadius: 8, padding: 12, marginBottom: 12 }}>
          <PendingImageStrip images={newImages} onRemove={removeNewImage} onAdd={addNewImage} onError={(message) => flash(`图片处理失败：${message}`)} />
          <input
            value={newTitle}
            aria-label="新需求的标题"
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => handleEnterSaveKey('title', e, () => { void createEntry(); })}
            onPaste={(e) => readClipboardImages(e, addNewImage, (message) => flash(`图片处理失败：${message}`))}
            placeholder="通用需求标题（可在框内 Ctrl+V 粘贴截图）"
            style={{ width: '100%', padding: 8, border: '1px solid var(--border-strong)', borderRadius: 6, fontSize: 'var(--fs-l)', boxSizing: 'border-box', marginBottom: 8 }}
          />
          <textarea
            value={newContent}
            aria-label="新需求的内容"
            onChange={(e) => setNewContent(e.target.value)}
            onKeyDown={(e) => handleEnterSaveKey('content', e, () => { void createEntry(); })}
            onPaste={(e) => readClipboardImages(e, addNewImage, (message) => flash(`图片处理失败：${message}`))}
            rows={6}
            placeholder="通用需求内容（描述该优秀实现/解决方案，可用 {占位符} 标记使用时需替换的部分；可在框内 Ctrl+V 粘贴截图）"
            style={{ width: '100%', padding: 8, border: '1px solid var(--border-strong)', borderRadius: 6, fontSize: 'var(--fs-m)', boxSizing: 'border-box', fontFamily: 'inherit' }}
          />
          <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
            {/* T00796 二轮：新建内容接入正文美化（工具缺省时自动取模型管理首个已配置工具） */}
            <AiPolishButton
              value={newContent}
              onPolished={setNewContent}
              flash={flash}
              title="AI 美化 — 润色这段通用需求正文（保留全部实现要点，仅规范表达），结果回填后请核对再保存"
            />
            <button
              onClick={() => void createEntry()}
              disabled={!newTitle.trim()}
              title="保存 — 创建这条通用需求"
              aria-label="保存：创建这条通用需求"
              className="tbtn-anim"
              style={{ background: 'var(--success)', color: 'var(--on-solid)', border: 'none', padding: '6px', borderRadius: 6, cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
            >
              <Save size={13} />
            </button>
            <button onClick={() => setCreating(false)} title="取消 — 放弃新建并收起表单" aria-label="取消：放弃新建并收起表单" className="tbtn-anim"
              style={{ display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}>
              <X size={13} style={{ display: 'inline-block', verticalAlign: '-2px' }} />
            </button>
          </div>
        </div>
      )}

      {/* T01115：多选与 AI 合并入口（全选当前筛选结果，最多合并 10 条） */}
      <AiMergeToolbar total={visibleEntries.length} selectedCount={merge.selectedIds.size}
        allSelected={merge.allSelected} someSelected={merge.someSelected}
        onSelectAll={merge.selectAll} onClear={merge.clear} onMerge={openMerge} />

      {/* T09176：需求菜单批量复制为待办任务——勾选/全选当前页 + 批量队列提交 + 成功/失败统计 */}
      <div data-t09176="batch-bar" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', marginBottom: 10, background: 'var(--card-bg)' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 'var(--fs-s)', cursor: 'pointer' }}>
          <input type="checkbox" data-t09176="select-all-current" checked={allVisibleSelected}
            ref={(el) => { if (el) el.indeterminate = batchSelected.size > 0 && !allVisibleSelected; }}
            onChange={toggleBatchSelectAllVisible} disabled={batchBusy || visibleEntries.length === 0}
            aria-label="全选当前页需求" />
          全选当前页
        </label>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>已选 {batchSelected.size} 条</span>
        <select value={batchProjectId === '' ? (currentProject || BATCH_INBOX) : batchProjectId}
          onChange={(e) => setBatchProjectId(e.target.value)}
          disabled={batchBusy} aria-label="批量复制待办目标项目"
          title="目标项目 — 批量生成的待办任务落到该项目（缺省当前项目/默认收集箱）"
          style={{ padding: '4px 6px', fontSize: 'var(--fs-xs)', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)', maxWidth: 180 }}>
          <option value={BATCH_INBOX}>默认记事项目（收集箱）</option>
          {projects.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
        </select>
        <button data-t09176="batch-copy-btn" className="tbtn-anim"
          onClick={() => void runBatchCopyToTasks()}
          disabled={batchSelected.size === 0 || batchBusy}
          title={batchSelected.size === 0 ? '请先勾选需求' : `批量复制 ${batchSelected.size} 条需求为待办任务（相同需求编号默认“已存在，跳过”）`}
          aria-label="批量复制到待办任务"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '6px 12px', borderRadius: 6, border: 'none',
            background: batchSelected.size === 0 || batchBusy ? 'var(--border-strong)' : 'var(--accent)',
            color: batchSelected.size === 0 || batchBusy ? 'var(--text-muted)' : 'var(--accent-text)',
            fontSize: 'var(--fs-s)', cursor: batchSelected.size === 0 || batchBusy ? 'not-allowed' : 'pointer' }}>
          {batchBusy ? <Loader2 size={13} className="aispin" /> : <ListTodo size={13} />}
          {batchBusy && batchProgress ? `复制中 ${batchProgress.done}/${batchProgress.total}` : `批量复制到待办任务${batchSelected.size ? `（${batchSelected.size}）` : ''}`}
        </button>
        {batchSelected.size > 0 && !batchBusy && (
          <button onClick={() => setBatchSelected(new Set())} style={{ fontSize: 'var(--fs-xs)', padding: '3px 8px', background: 'transparent', border: '1px solid var(--border-strong)', borderRadius: 6, cursor: 'pointer', color: 'var(--text-secondary)' }}>
            清空勾选
          </button>
        )}
        {batchResult && (
          <div role="status" data-t09176="batch-result" style={{ width: '100%', fontSize: 'var(--fs-xs)', borderTop: '1px solid var(--border)', paddingTop: 6 }}>
            {batchResult.transportError ? (
              <span style={{ color: 'var(--danger)' }}>操作失败，请重试（已保留勾选状态）：{batchResult.transportError}</span>
            ) : (
              <>
                <span style={{ color: 'var(--text)' }}>
                  批量复制完成：成功 {batchResult.created} 条，跳过 {batchResult.skipped} 条{batchResult.overwritten ? `，覆盖 ${batchResult.overwritten} 条` : ''}，
                  <span style={{ color: batchResult.failed ? 'var(--danger)' : 'var(--success)' }}>失败 {batchResult.failed} 条</span>
                  {batchResult.projectName ? `（目标：${batchResult.projectName}）` : ''}
                </span>
                {batchResult.failures.length > 0 && (
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18, color: 'var(--danger)' }}>
                    {batchResult.failures.slice(0, 20).map((f) => (
                      <li key={f.id}>{f.title ? `${f.title}（${f.id}）` : f.id}：{f.error}</li>
                    ))}
                    {batchResult.failures.length > 20 && <li>… 另有 {batchResult.failures.length - 20} 条失败</li>}
                  </ul>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* 条目列表 */}
      {visibleEntries.length === 0 && (
        <p style={{ color: 'var(--text-muted)' }}>
          {reqEmptyHint(categories.length, sortedEntries.length, viewScope, isAllFav(activeCat))}
        </p>
      )}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {visibleEntries.map((p) => {
          const draft = drafts[p.id];
          const editing = draft !== undefined;
          const imageCount = p.images?.length ?? 0;
          return (
            <li key={flashAt[p.id] ? `f${flashAt[p.id]}-${p.id}` : p.id}
              onPointerDown={(e) => startPress(p.id, e.target)}
              onPointerUp={() => endPress(p.id)}
              onPointerLeave={() => endPressRow(p.id)}
              draggable={sortKey === 'manual' && viewScope !== 'fav' && !isAllFav(activeCat)} // T03683 + 复查：收藏子集/全部收藏视图下禁用拖拽重排
              onDragStart={(e) => dragStartRow(p.id, e)}
              onDragEnd={dragEndRow}
              onDragOver={(e) => dragOverRow(p.id, e)}
              onDrop={(e) => { e.preventDefault(); dropReorder(p.id); }}
              className={rowCls(p.id)}
              style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, marginBottom: 10, cursor: 'grab' }}>
              {editing ? (
                <>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <input
                      value={draft.title}
                      aria-label="编辑需求标题"
                      onChange={(e) => setDrafts((prev) => ({ ...prev, [p.id]: { ...draft, title: e.target.value } }))}
                      onKeyDown={(e) => handleEnterSaveKey('title', e, () => { void saveDraft(p); })}
                      style={{ flex: 1, padding: 6, border: '1px solid var(--border-strong)', borderRadius: 6, fontSize: 'var(--fs-l)' }}
                    />
                    <select
                      value={draft.categoryId}
                      aria-label="编辑需求分类"
                      onChange={(e) => setDrafts((prev) => ({ ...prev, [p.id]: { ...draft, categoryId: e.target.value } }))}
                      style={{ padding: 6 }}
                    >
                      {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <textarea
                    value={draft.content}
                    aria-label="编辑需求内容"
                    onChange={(e) => setDrafts((prev) => ({ ...prev, [p.id]: { ...draft, content: e.target.value } }))}
                    onKeyDown={(e) => handleEnterSaveKey('content', e, () => { void saveDraft(p); })}
                    rows={6}
                    style={{ width: '100%', padding: 8, border: '1px solid var(--border-strong)', borderRadius: 6, fontSize: 'var(--fs-m)', boxSizing: 'border-box', fontFamily: 'inherit' }}
                  />
                  <RecordImageGallery images={p.images ?? []} onRemove={(id) => void removeSavedImage(p.id, id)} />
                  <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                    {/* T00796 二轮：编辑态同样接入正文美化，结果只回填草稿不直接落库 */}
                    <AiPolishButton
                      value={draft.content}
                      onPolished={(text) => setDrafts((prev) => ({ ...prev, [p.id]: { ...draft, content: text } }))}
                      flash={flash}
                      title="AI 美化 — 润色这段通用需求正文（保留全部实现要点，仅规范表达），结果回填后请核对再保存"
                    />
                    {/* T00842 二轮：编辑态详情输入框下方「提示词优化」——把正文改写为结构化提示词，功能对齐任务菜单同名操作。
                        T03684：给出 storeKey 后结果由本页挂载时排干落进 drafts，不再经当场回填闭包 */}
                    <PromptOptimizeButton
                      title={draft.title}
                      content={draft.content}
                      storeKey={p.id}
                      flash={flash}
                    />
                    <button onClick={() => void saveDraft(p)} disabled={!draft.title.trim()} className="tbtn-anim" style={{ fontSize: 'var(--fs-s)', color: 'var(--success)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}
                      title="保存 — 保存对这条通用需求的修改" aria-label="保存：保存对这条通用需求的修改">
                      <Save size={13} style={{ display: 'inline-block', verticalAlign: '-2px' }} />
                    </button>
                    <button onClick={() => setDrafts((prev) => {
                      const next = { ...prev };
                      delete next[p.id];
                      return next;
                    })} className="tbtn-anim" style={{ fontSize: 'var(--fs-s)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }} title="取消 — 放弃编辑修改"
                      aria-label="取消：放弃编辑修改">
                      <X size={13} style={{ display: 'inline-block', verticalAlign: '-2px' }} />
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {/* T00494 调整：去掉拖拽把手图标（整行即可拖拽） */}
<div className="row-head" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {/* 标题可点击，切换内容展开/收起（默认收起，降低信息密度） */}
                    {/* T02146：置顶图标提到标题按钮的**兄弟位**——HTML 不允许 button 套 button
                        （dev React 报 validateDOMNesting，生产构建只是剥掉告警，DOM 依旧非法）。
                        PinToggle 自带 stopPropagation，提到外面后「置顶」与「展开」互不干扰的行为不变，
                        视觉位置仍是标题左侧。 */}
                    {/* T03683：收藏星标与置顶图标并列标题左侧（同 T02146 约束：button 不能套 button），
                        星标在前；两者都自带 stopPropagation，与「展开/收起」互不干扰 */}
                    {/* T09176：批量复制待办勾选框（与 AI 合并勾选独立，互不影响） */}
                    <input type="checkbox" data-t09176="batch-check" checked={batchSelected.has(p.id)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => toggleBatchSelect(p.id, e.target.checked)}
                      aria-label={`勾选需求 ${p.title}`} title="勾选后可批量复制到待办任务"
                      style={{ flexShrink: 0, cursor: 'pointer' }} />
                    <MergeRowCheckbox checked={merge.selectedIds.has(p.id)} onChange={() => merge.toggle(p.id)} label={`通用需求 ${p.title}`} />
                    <FavoriteToggle favorited={Boolean(p.is_favorited)} onToggle={() => void toggleFavorite(p)} />
                    <PinToggle pinned={Boolean(p.pinned)} onToggle={() => void togglePin(p)} />
                    <button
                      onClick={() => setExpandedIds((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}
                      aria-label={expandedIds[p.id] ? '收起：收起通用需求内容' : '展开：展开通用需求内容'}
                      className="row-title-btn"
                      style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 6, border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', minWidth: 0 }}
                    >
                      {/* T09078：标题被 ellipsis 截断时，悬浮用 Design System Tooltip 展示全量文本（portal 挂 body 防裁剪并自动避让视口） */}
                      <Tooltip content={<span data-t09078="title-tooltip" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{p.title}</span>} portal placement="bottom">
                        <span data-t09078="req-title" style={{ fontWeight: 600, fontSize: 'var(--fs-l)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: p.color || undefined }}>{p.title}</span>
                      </Tooltip>
                      {/* 展开/收起箭头：与任务页统一使用 lucide 图标，蓝色 13px；操作提示 title 移到此箭头，避免原生 title 与标题 Tooltip 重叠 */}
                      <span title={expandedIds[p.id] ? '点击收起通用需求内容' : '点击展开通用需求内容'} style={{ color: 'var(--accent)', flexShrink: 0, display: 'inline-flex', alignItems: 'center' }}>{expandedIds[p.id] ? <ChevronUp size={13} /> : <ChevronDown size={13} />}</span>
                    </button>
                    {/* T05687 二轮（验证失败回填）：来源不再独占一行，改为标题同行末尾、时间字段之前，
                        长分组名截断并保留悬浮全文，保证记录始终单行列示 */}
                    {isAllFav(activeCat) && (
                      <span data-t05687="fav-source" title={`来源分组：${categories.find((c) => c.id === p.category_id)?.name ?? '未分类'}`}
                        style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 1, minWidth: 0, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        来源：{categories.find((c) => c.id === p.category_id)?.name ?? '未分类'}
                      </span>
                    )}
                    <span className="abtn" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 0 }} title={`更新于 ${p.updated_at}`}>{relTime(p.updated_at)}</span>
                    {/* T08751：附件数量常驻可见 */}
                    {imageCount > 0 && (
                      <span title={`附件 ${imageCount} 张`} style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 0, padding: '1px 6px', borderRadius: 10, border: '1px solid var(--border-strong)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <Paperclip size={11} />{imageCount}
                      </span>
                    )}
                    <CopyButton getText={() => p.title + (p.content ? '\n' + p.content : '')} title="复制 — 复制通用需求内容到剪贴板" ariaLabel="复制：复制通用需求内容" />
                    {/* T00436：复制到待办任务 — 转成收集箱项目的待办，悬浮提示按任务规格 */}
                    <button className="abtn" onClick={() => void copyToTask(p)} style={{ fontSize: 'var(--fs-s)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}
                      title="复制到待办任务 — 以该通用需求创建一条待办任务（收集箱项目）" aria-label="复制到待办任务">
                      <ListTodo size={13} style={{ display: 'inline-block', verticalAlign: '-2px' }} />
                    </button>
                    <button
                      className="abtn"
                      onClick={() => setDrafts((prev) => ({ ...prev, [p.id]: { title: p.title, content: p.content, categoryId: p.category_id } }))}
                      style={{ fontSize: 'var(--fs-s)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}
                      title="编辑 — 编辑这条通用需求" aria-label="编辑：编辑这条通用需求"
                    >
                      <Pencil size={13} style={{ display: 'inline-block', verticalAlign: '-2px' }} />
                    </button>
                    {/* T05811/T09120：标题级 AI 美化/简化改为真实可交互入口；结果只进编辑草稿，不覆盖历史原文。
                        动效与任务页对齐：task-op 悬浮/点击缩放 + task-breathe 呼吸 + aispin 加载旋转。 */}
                    {(() => {
                      const busy = aiTitleBusy[p.id];
                      const hasContent = Boolean((drafts[p.id]?.content ?? p.content).trim());
                      const btnBase = {
                        fontSize: 'var(--fs-s)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: '2px 4px',
                        background: busy ? 'var(--accent)' : 'transparent',
                        color: busy ? 'var(--accent-text)' : 'var(--text)',
                      } as const;
                      return (
                        <>
                          <button className={`abtn task-op tbtn-anim${busy === 'beautify' ? ' task-breathe' : ''}`}
                            data-t05811="ai-beautify" onClick={() => void aiRewriteTitle(p, 'beautify')}
                            disabled={Boolean(busy)}
                            title={busy === 'beautify' ? 'AI 美化进行中…' : 'AI 美化 — 润色该需求标题，结果先填入编辑草稿，核对后保存'}
                            aria-label={busy === 'beautify' ? 'AI 美化进行中' : 'AI 美化：润色通用需求标题'}
                            style={btnBase}>
                            {busy === 'beautify' ? <Loader2 size={13} className="aispin" /> : <Sparkles size={13} />}
                          </button>
                          <button className={`abtn task-op tbtn-anim${busy === 'simplify' ? ' task-breathe' : ''}`}
                            data-t05811="ai-simplify" onClick={() => void aiRewriteTitle(p, 'simplify')}
                            disabled={Boolean(busy)}
                            title={busy === 'simplify'
                              ? 'AI 简化进行中…'
                              : hasContent
                                ? 'AI 简化 — 依据正文高度概括标题（≤40 字），结果先填入编辑草稿，核对后保存'
                                : 'AI 简化不可用 — 该需求暂无正文内容，请先补充后再简化'}
                            aria-label={busy === 'simplify' ? 'AI 简化进行中' : 'AI 简化：依据正文概括通用需求标题'}
                            style={{ ...btnBase, color: busy ? 'var(--accent-text)' : hasContent ? 'var(--text)' : 'var(--text-muted)' }}>
                            {busy === 'simplify' ? <Loader2 size={13} className="aispin" /> : <Minimize2 size={13} />}
                          </button>
                        </>
                      );
                    })()}
                    {/* T03685：归档由「未开放」转真实可用——需求侧补齐 archived/archived_at 列后，
                        与提示词页 T00525 同语义（软删、可在归档管理页还原） */}
                    <button className="abtn" data-t03685="archive-entry" onClick={() => void archiveEntry(p)}
                      style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}
                      title="归档 — 归档这条通用需求（数据保留，列表不再显示，可在「设置 → 归档」还原）" aria-label="归档：归档这条通用需求">
                      <Archive size={13} style={{ display: 'inline-block', verticalAlign: '-2px' }} />
                    </button>
                    {/* T05810：字体颜色、转计划、调整分组、删除统一收进与任务菜单同款的「更多操作」 */}
                    <span className="abtn" style={{ display: 'inline-flex', alignItems: 'center' }}>
                      <TaskMoreMenu
                        taskTitle={p.title}
                        items={[
                          {
                            key: 'color', label: '字体颜色', icon: <Palette size={13} />,
                            title: '字体颜色 — 修改该通用需求标题的颜色',
                            trailing: <FontColorButton current={p.color ?? ''} onApply={(c) => { void api.patch(`/req-entries/${p.id}`, { color: c }).then(() => { void loadEntries(activeCat, search); }); }} />,
                          },
                          {
                            key: 'to-plan', label: '转计划', icon: <CalendarRange size={13} />,
                            title: '转计划 — 把该通用需求转为目标项目的计划任务（下拉选择项目）',
                            onClick: () => toPlan(p),
                          },
                          {
                            key: 'move', label: '调整分组', icon: <FolderInput size={13} />,
                            title: '调整分组 — 移动该通用需求到其他分组',
                            onClick: () => setMoveOpenId(p.id),
                          },
                          {
                            key: 'delete', label: '删除', icon: <Trash2 size={13} />, danger: true,
                            title: '删除 — 删除这条通用需求（不可恢复）',
                            onClick: () => void removeEntry(p),
                          },
                        ]}
                      />
                    </span>
                    {/* 调整分组弹层：由「更多操作」打开，位置仍贴行尾；点击外部收起 */}
                    <div ref={moveOpenId === p.id ? moveRef : undefined} style={{ position: 'relative', display: 'inline-flex' }}>
                      {moveOpenId === p.id && (
                        <div style={{ position: 'absolute', top: '100%', right: 0, marginTop: 4, background: 'var(--card-bg)', border: '1px solid var(--border-strong)', borderRadius: 6, boxShadow: '0 4px 12px rgba(0,0,0,.12)', padding: 4, zIndex: 30, minWidth: 140 }}>
                          {categories.map((c) => (
                            <button key={c.id} onClick={() => void moveEntry(p, c.id)}
                              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '4px 8px', fontSize: 'var(--fs-s)', borderRadius: 4, background: 'transparent', color: c.id === p.category_id ? 'var(--accent)' : 'var(--text)' }}>
                              {c.name}{c.id === p.category_id ? '（当前）' : ''}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                  {expandedIds[p.id] && (
                    // MarkdownContent 默认渲染富文本、可切源码视图，右上角切换/复制按钮悬浮于内容之上
                    <div style={{ marginTop: 6 }}>
                      <MarkdownContent content={p.content} showCopy />
                      <RecordImageGallery images={p.images ?? []} onRemove={(id) => void removeSavedImage(p.id, id)} />
                      {/* T00842 位置4「详细信息框下方」：展示区为只读，点击进入编辑态可对正文做提示词优化 */}
                      <div style={{ marginTop: 6, display: 'flex', gap: 4, alignItems: 'center' }}>
                        <button onClick={() => {
                          // 编辑态继承当前已存的数据，进入后下方出现真实优化按钮可改写正文
                          setDrafts((prev) => (prev[p.id] ? prev : { ...prev, [p.id]: { title: p.title, content: p.content, categoryId: p.category_id } }));
                        }} className="abtn"
                          title="提示词优化 — 进入编辑并把需求内容改写为结构化提示词" aria-label="提示词优化：把需求内容改写为结构化提示词"
                          style={{ fontSize: 'var(--fs-s)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}>
                          <Wand2 size={13} style={{ display: 'inline-block', verticalAlign: '-2px' }} />
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>

      {/* T00629：复制到待办任务——目标项目选择弹窗（与提示词页一致） */}
      {taskCopyEntry && (
        <div ref={taskCopyOverlayRef}
          style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div role="dialog" aria-modal="true" aria-label="复制到待办任务"
            style={{ background: 'var(--card-bg)', borderRadius: 8, width: 'min(420px, 92vw)', boxShadow: '0 8px 30px rgba(0,0,0,.18)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 14px', borderBottom: '1px solid var(--border)', fontSize: 'var(--fs-m)', fontWeight: 600 }}>
              <ListTodo size={14} style={{ color: 'var(--accent)' }} /> 复制到待办任务
              <span style={{ flex: 1 }} />
              <button onClick={() => setTaskCopyEntry(null)} disabled={taskCopyBusy} title="关闭" aria-label="关闭复制到待办弹窗"
                style={{ background: 'transparent', border: 'none', color: 'var(--text)', fontSize: 'var(--fs-l)', cursor: taskCopyBusy ? 'default' : 'pointer' }}>×</button>
            </div>
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 'var(--fs-s)' }}>
              <div style={{ color: 'var(--text-muted)' }}>
                将通用需求「<strong style={{ color: 'var(--text)' }}>{taskCopyEntry.title}</strong>」复制为一条**待办任务**（内容写入任务描述，不改动需求本身）。
              </div>
              <div>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>目标项目</div>
                <select value={taskCopyProjectId} onChange={(e) => setTaskCopyProjectId(e.target.value)} disabled={taskCopyBusy}
                  aria-label="目标项目" title="选择待办任务落到哪个项目"
                  style={{ width: '100%', padding: 6, border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)', fontSize: 'var(--fs-s)' }}>
                  <option value="">默认记事项目（收集箱）</option>
                  {projects.map((pj) => <option key={pj.id} value={pj.id}>{pj.name}</option>)}
                </select>
                <div style={{ marginTop: 4 }}>
                  <ProjectListHint view={projectList} />
                </div>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
                  目标项目若已存在同标题待办，将自动复用（不重复创建）。
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '10px 14px', borderTop: '1px solid var(--border)' }}>
              <button onClick={() => setTaskCopyEntry(null)} disabled={taskCopyBusy} className="tbtn-anim"
                style={{ padding: '5px 12px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: 'transparent', color: 'var(--text)', fontSize: 'var(--fs-s)' }}>取消</button>
              <button onClick={() => void confirmCopyToTask()} disabled={taskCopyBusy} className="tbtn-anim"
                title="确认复制到所选项目的待办任务" aria-label="确认复制到待办"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 14px', borderRadius: 6, cursor: taskCopyBusy ? 'default' : 'pointer', border: 'none', background: 'var(--accent)', color: 'var(--accent-text)', fontSize: 'var(--fs-s)' }}>
                {taskCopyBusy ? <><Loader2 size={12} className="aispin" />复制中…</> : '复制到待办'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* T03185（UX-05①②③④）：转计划的目标项目选择弹窗——下拉携带 ID，默认项目合法即可直接提交 */}
      {planEntry && (
        <div ref={planOverlayRef}
          style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div role="dialog" aria-modal="true" aria-label="转计划 — 选择目标项目"
            style={{ background: 'var(--card-bg)', borderRadius: 8, width: 'min(420px, 92vw)', boxShadow: '0 8px 30px rgba(0,0,0,.18)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 14px', borderBottom: '1px solid var(--border)', fontSize: 'var(--fs-m)', fontWeight: 600 }}>
              <CalendarRange size={14} style={{ color: 'var(--accent)' }} /> 转计划 — 选择目标项目
              <span style={{ flex: 1 }} />
              <button onClick={() => setPlanEntry(null)} disabled={planBusy} title="关闭" aria-label="关闭转计划弹窗"
                style={{ background: 'transparent', border: 'none', color: 'var(--text)', fontSize: 'var(--fs-l)', cursor: planBusy ? 'default' : 'pointer' }}>×</button>
            </div>
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 'var(--fs-s)' }}>
              <div style={{ color: 'var(--text-muted)' }}>
                将通用需求「<strong style={{ color: 'var(--text)' }}>{planEntry.title}</strong>」转为所选项目的计划任务（追加到计划尾部自动排期，不改动需求本身）。
              </div>
              <div>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>目标项目</div>
                <select value={planProjectId} onChange={(e) => setPlanProjectId(e.target.value)} disabled={planBusy}
                  aria-label="目标项目" title="选择计划任务落到哪个项目"
                  style={{ width: '100%', padding: 6, border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)', fontSize: 'var(--fs-s)' }}>
                  <option value="">{projectListPlaceholder(projectList, '请选择所属项目')}</option>
                  {projects.map((pj) => <option key={pj.id} value={pj.id}>{pj.name}</option>)}
                </select>
                <div style={{ marginTop: 4 }}>
                  <ProjectListHint view={projectList} />
                </div>
                {/* UX-05③：没有可选项目时给出口，而不是让提交按钮静默失败 */}
                {projectList.phase === 'ready' && projects.length === 0 && (
                  <output data-t03185="no-project" style={{ display: 'block', marginTop: 6, color: 'var(--danger)' }}>
                    请选择/创建所属项目 —— 当前没有可用项目，请先到「项目管理」或「任务」菜单新建项目，再回来转计划。
                  </output>
                )}
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
                  同名项目按 ID 区分，不会串单；若该需求已转过，会提示重复而不是再生成一条。
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '10px 14px', borderTop: '1px solid var(--border)' }}>
              <button onClick={() => setPlanEntry(null)} disabled={planBusy} className="tbtn-anim"
                style={{ padding: '5px 12px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border-strong)', background: 'transparent', color: 'var(--text)', fontSize: 'var(--fs-s)' }}>取消</button>
              <button onClick={() => void confirmToPlan()} disabled={planBusy || !planProjectId} className="tbtn-anim"
                title={planProjectId ? '确认转为所选项目的计划任务' : '请先选择所属项目'}
                aria-label={planProjectId ? '确认转计划' : '确认转计划（需先选择项目）'}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 14px', borderRadius: 6, cursor: (planBusy || !planProjectId) ? 'default' : 'pointer', border: 'none', background: 'var(--accent)', color: 'var(--accent-text)', fontSize: 'var(--fs-s)' }}>
                {planBusy ? <><Loader2 size={12} className="aispin" />转计划中…</> : '转为计划'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* T01115：通用需求 AI 合并预览/确认 */}
      {mergeOpen && (
        <AiMergeDialog open module="req" ids={[...merge.selectedIds]}
          sourceRecords={mergeSourceList(visibleEntries.filter((p) => merge.selectedIds.has(p.id)))}
          onClose={() => setMergeOpen(false)} onApplied={handleMergeApplied} onNotice={flash} />
      )}
    </PageShell>
  );
}