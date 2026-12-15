import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { askConfirm } from '../ui/dialogs';
import { MarkdownContent } from '../ui/Markdown'; // T00763：PRD 原文 Markdown 渲染弹窗
import { Check, FileSpreadsheet, FileText, ListChecks, Loader2, Plus, RefreshCw, Table2, Trash2, Upload, X } from 'lucide-react'; // T00763：查看PRD；T00773：多选模式；T00824：跳转导入入口；T00825：关联PRD；T00959：导出 Excel（行渲染相关的图标随 MatrixTable 一并迁出）
import { EXPORT_MIME, safeExportName, saveBinary } from '../utils/download'; // T00959：导出下载
import { MatrixTable } from './MatrixTable'; // T01486：表格主体拆出子组件（新增「用例」下钻列）
import { resolveAiToolId } from '../ui/AiPolishButton'; // 矩阵行 AI 美化/简化与需求条目共用同一套工具解析
import type { CaseCoverage } from './testCaseModel'; // T01486：覆盖度响应形状

/**
 * 矩阵行：需求 + 其关联的计划与待办（T00662）。
 * 导出给 `MatrixTable`（T01486 拆出的表格子组件）复用，避免两份行类型定义漂移。
 */
export interface MatrixReq {
  id: string;
  project_id: string;
  req_no: string;
  title: string;
  content: string;
  source_ref: string;
  priority: string;
  status: string;
  /** T00763：需求关联的 PRD 原文文档摘要（null=该需求未挂 PRD） */
  prdDoc: { id: string; filename: string } | null;
  /** T05208（方案 B）：主 PRD 显式关联的设计文档（SDD）；null=无配套设计文档 */
  sddDoc: { id: string; filename: string } | null;
  linkedPlans: Array<{ id: string; title: string; status: string }>;
  linkedTasks: Array<{ id: string; taskNo: string | null; title: string; status: string; verified: boolean }>;
}
interface PlanLite { id: string; title: string; status: string; }

export const STATUS_OPTIONS: Array<{ key: string; label: string }> = [
  { key: 'todo', label: '待开始' },
  { key: 'doing', label: '进行中' },
  { key: 'done', label: '已完成' },
  { key: 'changed', label: '已变更' },
];

/**
 * 需求跟踪矩阵面板（T00662）：按项目展示 PRD 需求 → 计划/待办 的关联与状态；
 * 支持增（新增需求）/ 删 / 改（标题、编号、状态行内编辑）/ 关联调整（勾选计划或待办建立/解除关联）。
 */
export function ReqMatrixPanel({ projectId, onClose, onDrillCases, locateReqId, onLocateHandled }: {
  readonly projectId: string;
  readonly onClose: () => void;
  /** T01486 §4.3：点「用例」列 chip 下钻用例视图（reqId 为空表示只看该项目全部用例） */
  readonly onDrillCases?: (reqId: string) => void;
  /** T01486 §4.3：用例侧点「关联需求」chip 反向跳转过来时要定位并高亮的需求 id */
  readonly locateReqId?: string;
  /** 定位请求已消费，请父级清掉会话键（否则刷新或再挂载会重复跳转） */
  readonly onLocateHandled?: () => void;
}) {
  const [rows, setRows] = useState<MatrixReq[]>([]);
  const [plans, setPlans] = useState<PlanLite[]>([]);
  const [tasks, setTasks] = useState<Array<{ id: string; taskNo: string | null; title: string }>>([]);
  const [busy, setBusy] = useState(false);
  // T00959：导出 Excel 的进行态（与 busy 分开，避免导出时禁用新增/批量等其它操作）
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [linkFor, setLinkFor] = useState<string>('');       // 正在调整关联的需求 id
  const [linkKind, setLinkKind] = useState<'plan' | 'task' | 'prd'>('plan');
  const [queryId, setQueryId] = useState<string>(''); // T00765：正在查看详情的需求 id（点击标题旁 chevron 切换）
  // T00763：undefined=关闭，null=加载中，对象=展示中；T00825：locate 字段承载定位关键词（需求标题/编号）
  const [prdModal, setPrdModal] = useState<{ filename: string; content: string; locateTitle?: string; locateNo?: string } | null | undefined>(undefined);
  // T00825：项目内 PRD 文档列表——「关联调整·PRD」选项卡可选对象
  const [prdDocs, setPrdDocs] = useState<Array<{ id: string; filename: string; doc_kind?: string }>>([]);
  // T08884：项目内已关联主 PRD 的 SDD 列表（批量关联 SDD 用；prdName 供下拉展示归属）
  const [sddDocs, setSddDocs] = useState<Array<{ id: string; filename: string; prdId: string; prdName: string }>>([]);
  const [newTitle, setNewTitle] = useState('');
  // T01486：需求 id → 关联用例条数。走 `GET /test-cases/coverage` 的 `byReq`（服务端一次 GROUP BY），
  // 「用例」列计数、删除需求的连带条数、下钻入口三处共用同一个口径，不在前端另数一遍
  const [caseCounts, setCaseCounts] = useState<Record<string, number>>({});
  // T01486：反向跳转的瞬时态——滚到该行并加底色高亮，2.5s 后自行消退
  const [flashReqId, setFlashReqId] = useState('');
  // T01867：修复前增量导入撞下的重复编号组——新导入已不会再产生，此处只用于暴露历史脏数据
  // T01873：ids 为该组命中行（矩阵顺序，ids[0] 是最靠前的一行），供行内标记与「点提示直达」使用
  const [dupGroups, setDupGroups] = useState<Array<{ reqNo: string; count: number; variants: string[]; ids: string[] }>>([]);
  const [dupCursor, setDupCursor] = useState(0); // T01873：同一 banner 反复点击时按组轮换定位
  // T04064：按来源 PRD 筛选——多文档导入后，矩阵里要能只看某一份文档带来的需求
  const [prdFilter, setPrdFilter] = useState('');
  // 消退定时器与「已消费过哪个跳转意图」都走 ref：既不参与渲染，也不会被 effect 重跑干扰
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locatedRef = useRef('');
  // 首次取数是否完成：定位 effect 必须等它，否则刚挂载时 rows 还是空数组，
  // 会把「没加载完」误判成「需求已不在矩阵中」，顺手把跳转意图也消费掉了
  const [loaded, setLoaded] = useState(false);
  // T00773：多选模式（参考项目计划 T00564）——批量更改状态 / 批量删除
  const [multi, setMulti] = useState(false);
  // 矩阵行级 AI 改写进行态：按需求 id 记录 beautify/simplify，行内按钮据此显示加载态
  const [aiTitleBusy, setAiTitleBusy] = useState<Record<string, '' | 'beautify' | 'simplify'>>({});
  const [selIds, setSelIds] = useState<string[]>([]);
  const allRef = useRef<HTMLInputElement>(null);
  // T00825：PRD 原文弹窗内容容器——渲染后按定位关键词 scrollIntoView + 高亮
  const prdBodyRef = useRef<HTMLDivElement>(null);

  /** T00763/T00825：查看 PRD 原文——拉取完整 Markdown 后弹窗渲染；可带定位关键词（需求标题/编号）滚动高亮 */
  async function openPrd(doc: { id: string; filename: string }, locate?: { title: string; reqNo: string }) {
    setPrdModal(null); // null = 加载中
    try {
      const d = await api.get<{ filename: string; content_md: string }>(`/plans/prd-docs/${doc.id}`);
      setPrdModal({ filename: d.filename || doc.filename || '未命名 PRD', content: d.content_md, locateTitle: locate?.title, locateNo: locate?.reqNo });
    } catch (e) {
      setPrdModal(undefined);
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  const flash = (m: string) => { setNotice(m); setTimeout(() => setNotice(''), 3000); };

  /**
   * T00959：导出当前项目的需求跟踪矩阵为 Excel。
   * 数据由服务端按同一 service 重新取（与界面同源，避免用前端过滤后的子集导出），
   * 列序/中文标签由服务端 prdExport.buildMatrixXlsx 统一，客户端只负责下载落盘。
   */
  async function exportMatrix() {
    if (exporting || rows.length === 0) return;
    setExporting(true);
    try {
      const buf = await api.getBinary(`/plans/prd-requirements/export?projectId=${encodeURIComponent(projectId)}`);
      const ts = new Date().toISOString().slice(0, 10);
      const baseName = `需求跟踪矩阵-${ts}`;
      saveBinary(buf, `${safeExportName(baseName, '需求跟踪矩阵')}.xlsx`, EXPORT_MIME.xlsx);
      flash(`已导出需求跟踪矩阵（${rows.length} 条需求）`);
    } catch (e) {
      flash(`导出失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExporting(false);
    }
  }

  const load = useCallback(async () => {
    if (!projectId) return;
    const [r, p, t, d, cv, dup, sddIdx] = await Promise.all([
      api.get<MatrixReq[]>(`/plans/prd-requirements?projectId=${projectId}`),
      api.get<PlanLite[]>(`/plans?projectId=${projectId}`).catch(() => []),
      api.get<Array<{ id: string; task_no: string | null; title: string }>>(`/tasks?projectId=${projectId}&archived=false`).catch(() => []),
      api.get<Array<{ id: string; filename: string; doc_kind?: string }>>(`/plans/prd-docs?projectId=${projectId}`).catch(() => []),
      // 用例覆盖度取不到不能拖累矩阵主体：退化成「全部未覆盖」，矩阵照常渲染
      api.get<CaseCoverage>(`/plans/test-cases/coverage?projectId=${projectId}`).catch(() => null),
      api.get<{ groups: Array<{ reqNo: string; count: number; variants: string[]; ids: string[] }> }>(`/plans/prd-requirements/duplicates?projectId=${projectId}`).catch(() => ({ groups: [] })),
      // T08884：SDD 索引取不到时批量关联 SDD 下拉为空，不影响矩阵其它操作
      api.get<Record<string, Array<{ id: string; filename: string }>>>(`/plans/prd-sdd-index?projectId=${projectId}`).catch(() => ({})),
    ]);
    setRows(r);
    setPlans(p);
    setTasks(t.map((x) => ({ id: x.id, taskNo: x.task_no, title: x.title })));
    setPrdDocs(d);
    const nameById = new Map(d.map((x) => [x.id, x.filename]));
    const sddList: Array<{ id: string; filename: string; prdId: string; prdName: string }> = [];
    for (const [prdId, list] of Object.entries(sddIdx ?? {})) {
      for (const s of list) sddList.push({ id: s.id, filename: s.filename, prdId, prdName: nameById.get(prdId) ?? '未命名 PRD' });
    }
    setSddDocs(sddList);
    setCaseCounts(Object.fromEntries((cv?.byReq ?? []).map((x) => [x.reqId, x.caseCount])));
    setDupGroups(dup.groups);
    setLoaded(true);
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  /**
   * T01557：单独刷新 PRD 文档列表。
   * prdDocs 原仅在 load()（依赖 projectId）时拉取——刚上传的 PRD 不会进列表，
   * 必须切走页面重挂载才可见。打开「关联」面板时按需重拉，保证关联目标始终为最新。
   */
  const loadPrdDocs = useCallback(async () => {
    if (!projectId) return;
    const d = await api.get<Array<{ id: string; filename: string }>>(`/plans/prd-docs?projectId=${projectId}`).catch(() => []);
    setPrdDocs(d);
  }, [projectId]);

  // T01557（按建议增强）：任一 PRD 上传/录入成功后，其它页面派发 'mtask:prdDocsChanged'，
  // 此处立即重拉候选列表——即使矩阵页未切页、关联面板未重开也即时同步（与「打开面板时刷新」互补）。
  useEffect(() => {
    const onPrdDocsChanged = () => { void loadPrdDocs(); };
    globalThis.addEventListener('mtask:prdDocsChanged', onPrdDocsChanged);
    return () => globalThis.removeEventListener('mtask:prdDocsChanged', onPrdDocsChanged);
  }, [loadPrdDocs]);

  // T00825：PRD 原文弹窗渲染完成后定位高亮——优先按需求标题匹配标题行，其次编号；
  // 命中 → scrollIntoView + 加高亮 class（2.5s 后移除）；未命中标题退化到任意含标题的段落；仍无则滚动顶部，不报错
  useEffect(() => {
    if (!prdModal?.content || !prdBodyRef.current) return;
    const locate = prdModal.locateTitle || prdModal.locateNo;
    if (!locate) return;
    const root = prdBodyRef.current;
    const targets: Array<[Element, number]> = [];
    root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((el) => {
      const txt = (el.textContent ?? '').trim();
      if (!txt) return;
      let score = 0;
      if (prdModal.locateTitle && txt.includes(prdModal.locateTitle)) score = 2;
      else if (prdModal.locateNo && txt.includes(prdModal.locateNo)) score = 1;
      if (score > 0) targets.push([el, score]);
    });
    targets.sort((a, b) => b[1] - a[1]);
    let hit: Element | null = targets[0]?.[0] ?? null;
    const locateTitle = prdModal.locateTitle ?? '';
    if (!hit && locateTitle) {
      hit = Array.from(root.querySelectorAll('p,li,td')).find((el) => (el.textContent ?? '').includes(locateTitle)) ?? null;
    }
    const container = root;
    if (hit) {
      try { hit.scrollIntoView({ block: 'center' }); } catch { /* 忽略滚动异常 */ }
      hit.classList.add('prd-hl');
      globalThis.setTimeout(() => hit?.classList.remove('prd-hl'), 2500);
    } else {
      container.scrollTop = 0;
    }
  }, [prdModal]);

  // T01486：用例侧反向跳转——定位到该需求行，滚动 + 底色高亮，并立刻回销父级会话键。
  // 高亮用内联底色而不是加 class：全站样式集中在 App.tsx 的内联 <style>，为一个临时态再开
  // 一份 CSS 资产不划算；内联值也更容易被 `getComputedStyle` 直接断言。
  // 两个坑（均由 ui-probe 实测出来）：
  //  1. 不能在 id 变空时 `setFlashReqId('')`：回销会话键必然让 locateReqId 从 id 变成空串并
  //     重跑本 effect，高亮会在设置后的下一帧就被抹掉，用户根本看不见（定时器也会被 cleanup 抢走）；
  //     空串只用来重置「已处理过哪个 id」，消退交给定时器自己完成，定时器不挂在 effect 生命周期上。
  //  2. 不能只按 id 去重：同一条需求连续跳两次（验收 A4「双向跳转各 3 次」）必须都能重新高亮，
  //     所以要去重的标记在回到空串时一并复位。
  useEffect(() => {
    if (!loaded) return;
    const id = locateReqId ?? '';
    if (!id) { locatedRef.current = ''; return; }
    if (locatedRef.current === id) return;
    locatedRef.current = id;
    if (!rows.some((x) => x.id === id)) {
      onLocateHandled?.();
      flash('该需求已不在矩阵中（可能已删除）');
      return;
    }
    onLocateHandled?.();
    document.querySelector(`[data-req-id="${id}"]`)?.scrollIntoView({ block: 'center' });
    setFlashReqId(id);
    if (fadeTimer.current) clearTimeout(fadeTimer.current);
    fadeTimer.current = setTimeout(() => setFlashReqId(''), 2500);
  }, [locateReqId, rows, loaded, onLocateHandled]);

  // 定时器只跟组件卸载走，不跟 effect 重跑走；否则跳转高亮会被下一次依赖变更瞬间抹掉
  useEffect(() => () => { if (fadeTimer.current) clearTimeout(fadeTimer.current); }, []);

  /**
   * T01873：重复编号的行内标记文案（需求 id → 悬浮说明）。
   * duplicates 只给分组，这里补上「与本行同号的其他行是谁」，
   * 让用户在标红的单元格里就看出这是同一编号的多行（可能是 REQ-01 / REQ-001 混写）而不是两个号。
   */
  const dupInfo: Record<string, string> = {};
  for (const g of dupGroups) {
    for (const id of g.ids) {
      const others = g.ids.filter((x) => x !== id).map((x) => rows.find((r) => r.id === x)).filter((x): x is MatrixReq => !!x);
      const othersDesc = others.map((o) => `「${o.req_no} ${o.title}」`).join('、'); // S4624：内层模板串先赋值再插值
      dupInfo[id] = `此编号在本项目有 ${g.count} 行，另一行为 ${othersDesc}——按编号定位需求会命中不确定行，建议把本行改为唯一编号`;
    }
  }
  // S4624：banner 悬浮说明的重复编号清单「REQ-01/REQ-001×2」——内层模板串先赋值再插值
  const dupGroupsDesc = dupGroups.map((g) => `${g.variants.join('/')}×${g.count}`).join('、');

  /** T01873：点 banner 直达重复行——滚动 + 复用 flashReqId 瞬时高亮；连点按组轮换，不必刷新页面 */
  function locateDuplicateGroup() {
    const id = dupGroups[dupCursor % Math.max(dupGroups.length, 1)]?.ids[0];
    if (!id) return;
    setDupCursor((c) => c + 1);
    document.querySelector(`[data-req-id="${id}"]`)?.scrollIntoView({ block: 'center' });
    setFlashReqId(id);
    if (fadeTimer.current) clearTimeout(fadeTimer.current);
    fadeTimer.current = setTimeout(() => setFlashReqId(''), 2500);
  }

  /** T00824：从本视图跳转 AI 工作台并自动展开「从 PRD 导入项目计划」面板，目标项目随跳转带出 */
  function goImportPrd() {
    try {
      sessionStorage.setItem('report.showPrdImport', JSON.stringify(true));
      sessionStorage.setItem('prd-import.project', JSON.stringify(projectId));
      globalThis.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'report' } }));
    } catch { /* 跳转异常静默，不影响当前视图 */ }
  }

  async function addReq() {
    if (!newTitle.trim()) return flash('请输入需求标题');
    setBusy(true);
    try {
      await api.post('/plans/prd-requirements', { projectId, title: newTitle.trim() });
      setNewTitle('');
      flash('已新增需求');
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function updateReq(id: string, patch: Partial<Pick<MatrixReq, 'title' | 'req_no' | 'status' | 'priority'>>) {
    try {
      await api.patch(`/plans/prd-requirements/${id}`, patch);
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  /**
   * 矩阵行标题级 AI 改写：结果直接 PATCH 落库并刷新矩阵。
   * 与通用需求的「先入草稿」不同——矩阵是行内直存模型，没有独立编辑态可承接草稿。
   */
  async function aiRewriteReq(r: MatrixReq, mode: 'beautify' | 'simplify') {
    if (aiTitleBusy[r.id]) return;
    if (mode === 'simplify' && !r.content.trim()) {
      flash('AI 简化需先有需求详情——请展开该需求并补充内容后再试');
      return;
    }
    setAiTitleBusy((prev) => ({ ...prev, [r.id]: mode }));
    try {
      const toolId = await resolveAiToolId();
      if (!toolId) { flash('请先在「模型」菜单添加并选择 AI 工具'); return; }
      const endpoint = mode === 'beautify' ? '/ai/beautify' : '/ai/simplify';
      const body = mode === 'beautify'
        ? { toolId, title: r.title }
        : { toolId, title: r.title, description: r.content };
      const res = await api.post<{ ok: boolean; content?: string; error?: string }>(endpoint, body);
      if (!res.ok) { flash(res.error ?? (mode === 'beautify' ? 'AI 美化失败' : 'AI 简化失败')); return; }
      const next = (res.content ?? '').trim();
      if (!next) { flash(mode === 'beautify' ? 'AI 未返回美化标题' : 'AI 未返回简化标题'); return; }
      await updateReq(r.id, { title: next });
      flash(mode === 'beautify' ? 'AI 美化完成，标题已更新' : 'AI 简化完成，标题已更新');
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
    finally { setAiTitleBusy((prev) => ({ ...prev, [r.id]: '' })); }
  }

  async function removeReq(r: MatrixReq) {
    // T01486 A15：`test_cases.req_id` 是 CASCADE 外键，删需求会连带删掉其下用例（物理删除），
    // 条数必须弹前先给用户看——事后提示等于没提示
    const n = caseCounts[r.id] ?? 0;
    const caseHint = n > 0 ? `\n\n⚠ 将一并归档 ${n} 条测试用例（及其步骤），可在归档菜单还原。` : '';
    if (!(await askConfirm(`归档需求「${r.title}」？\n\n其与计划/待办的关联将一并清理（计划与任务本身不受影响）。${caseHint}`))) return;
    try {
      await api.del(`/plans/prd-requirements/${r.id}`);
      flash(n > 0 ? `已归档需求，其 ${n} 条测试用例一并归档` : '已归档需求并清理关联');
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  /** 关联调整：勾选 = 建立关联；取消勾选 = 解除关联 */
  async function toggleLink(reqId: string, kind: 'plan' | 'task', targetId: string, linked: boolean) {
    try {
      await api.post(`/plans/prd-requirements/${reqId}/link`, { kind, targetId, linked });
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  /** T00825：设置/解除需求↔PRD 关联（单选，传空串解除） */
  async function setPrdLink(reqId: string, docId: string, linked: boolean) {
    try {
      await api.patch(`/plans/prd-requirements/${reqId}`, { prdId: linked ? docId : '' });
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  /** T00773：批量更改选中需求的状态（复用单条 PATCH，循环提交） */
  async function batchSetStatus(st: string) {
    const ids = [...selIds];
    if (ids.length === 0 || !st) return;
    setBusy(true);
    try {
      for (const id of ids) await api.patch(`/plans/prd-requirements/${id}`, { status: st });
      setSelIds([]);
      flash(`已把 ${ids.length} 条需求状态设为 ${STATUS_OPTIONS.find((s) => s.key === st)?.label ?? st}`);
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  /** T08884：批量把选中需求关联到同一份 PRD 或 SDD 所属主 PRD——单事务执行，失败项逐条回报 */
  async function batchLinkDoc(kind: 'prd' | 'sdd', docId: string) {
    const ids = [...selIds];
    if (ids.length === 0 || !docId) return;
    const prd = prdDocs.find((x) => x.id === docId);
    const sdd = sddDocs.find((x) => x.id === docId);
    const label = kind === 'prd' ? (prd?.filename || '未命名 PRD') : `${sdd?.filename || '未命名 SDD'}（主 PRD：${sdd?.prdName || '—'}）`;
    if (!(await askConfirm(`把选中的 ${ids.length} 条需求关联到${kind === 'prd' ? ' PRD ' : ' SDD '}「${label}」？\n\n${kind === 'sdd' ? 'SDD 关联最终落到其主 PRD；' : ''}批量操作单事务执行，无效行会逐条列出原因。`))) return;
    setBusy(true);
    try {
      const r = await api.post<{ updated: number; unchanged: number; failed: Array<{ id: string; reason: string }>; docFilename: string }>(
        '/plans/prd-requirements/batch-link-doc', { projectId, reqIds: ids, kind, docId },
      );
      const failHint = r.failed.length ? `，失败 ${r.failed.length} 条（${r.failed[0].reason}${r.failed.length > 1 ? ' 等' : ''}）` : '';
      const skipHint = r.unchanged > 0 ? `，${r.unchanged} 条原本已关联` : '';
      flash(`已关联 ${r.updated} 条需求到「${r.docFilename}」${skipHint}${failHint}`);
      setSelIds([]);
      await load();
    } catch (e) { flash(`批量关联失败：${e instanceof Error ? e.message : String(e)}`); } finally { setBusy(false); }
  }

  /** T00773：批量删除选中需求（逐条清理关联，与单条删除同语义） */
  async function batchDeleteReqs() {
    const ids = [...selIds];
    if (ids.length === 0) return;
    // T01486 A15：汇总本批需求名下的用例条数；选中 10 条但其中 3 条有用例时，
    // 只说“10 条需求”会让人低估破坏面，所以单独报“涉及 N 条”而不逐条列举
    const withCases = ids.map((id) => caseCounts[id] ?? 0).filter((n) => n > 0);
    const total = withCases.reduce((a, b) => a + b, 0);
    const caseHint = total > 0
      ? `\n\n⚠ 其中 ${withCases.length} 条需求名下共 ${total} 条测试用例会被一并归档（及其步骤），可在归档菜单还原。`
      : '';
    if (!(await askConfirm(`归档选中的 ${ids.length} 条需求？\n\n其与计划/待办的关联将一并清理（计划与任务本身不受影响）。${caseHint}`))) return;
    setBusy(true);
    try {
      for (const id of ids) await api.del(`/plans/prd-requirements/${id}`);
      setSelIds([]);
      flash(total > 0 ? `已归档 ${ids.length} 条需求，其 ${total} 条测试用例一并归档` : `已归档 ${ids.length} 条需求并清理关联`);
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  // T04064：来源筛选项取自已加载行（只列真正带需求的文档）；筛选值失效时自动回落「全部来源」，不留空表
  const prdDocOptions = [...new Map(rows.flatMap((r) => (r.prdDoc ? [[r.prdDoc.id, r.prdDoc.filename || '未命名 PRD'] as [string, string]] : []))).entries()];
  const activePrdFilter = prdDocOptions.some(([id]) => id === prdFilter) ? prdFilter : '';
  const visibleRows = activePrdFilter ? rows.filter((r) => r.prdDoc?.id === activePrdFilter) : rows;
  const covered = visibleRows.filter((r) => r.linkedPlans.length > 0 || r.linkedTasks.length > 0).length;
  // T00773：全选框半选态（部分选中时显示短横线）；T04064：口径跟随来源筛选后的可见行
  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = selIds.length > 0 && selIds.length < visibleRows.length;
  }, [selIds, visibleRows.length]);

  // 渲染辅助：将整组件 return 内的密集 JSX 拆成独立函数，各自单独计认知复杂度，避免单一函数超 S3776 阈值
  const renderToolbar = () => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
      <Table2 size={15} style={{ color: 'var(--accent)' }} />
      <strong style={{ fontSize: 'var(--fs-l)' }}>需求跟踪矩阵</strong>
      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        {visibleRows.length === rows.length
          ? `共 ${rows.length} 条需求，已关联计划/待办 ${covered} 条；可增删改与调整关联`
          : `共 ${visibleRows.length}/${rows.length} 条需求（已按来源筛选），其中已关联计划/待办 ${covered} 条`}
      </span>
      {/* T01867：重复编号会让「按编号定位需求」（矩阵导出、用例导入复用）命中不确定行——只提示历史脏数据，不阻断操作
          T01921：一组内可能同时有 REQ-01 / REQ-001 两种写法，展平 variants 才看得出是同一编号混写而非两个号
          T01873：整条改为可点按钮——点一次滚到该组最靠前的行并瞬时高亮；连点在各组间轮换 */}
      {dupGroups.length > 0 && (
        <button onClick={locateDuplicateGroup} className="tbtn-anim"
          title={`点击定位到重复编号的行（连点切换下一组）。以下编号在本项目出现多行，按编号定位需求会命中不确定行，建议手动改为唯一编号：${dupGroupsDesc}`}
          aria-label="定位重复需求编号的行"
          style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)', border: '1px solid var(--danger)', borderRadius: 6, padding: '1px 6px', background: 'transparent', cursor: 'pointer' }}>
          ⚠ 重复需求编号 {dupGroups.length} 组：{dupGroups.slice(0, 3).map((g) => `${g.variants.join('/')}×${g.count}`).join('、')}{dupGroups.length > 3 ? ` 等 ${dupGroups.length} 组` : ''}
        </button>
      )}
      {/* T04064：多文档导入后按来源 PRD 收窄矩阵；单来源或无来源时不显示控件 */}
      {prdDocOptions.length > 1 && (
        <select value={activePrdFilter} onChange={(e) => { setPrdFilter(e.target.value); setSelIds([]); }}
          data-t04064="prd-filter" title="按来源 PRD 筛选需求" aria-label="按来源 PRD 筛选"
          style={{ fontSize: 'var(--fs-xs)', padding: 2, border: '1px solid var(--border-strong)', borderRadius: 4, background: 'var(--card-bg)', color: 'var(--text)' }}>
          <option value="">全部来源（{rows.length} 条）</option>
          {prdDocOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      )}
      <span style={{ flex: 1 }} />
      {/* T00773：多选模式开关（参考项目计划 T00564）——勾选需求后批量改状态/删除 */}
      <button onClick={() => { setMulti((m) => !m); setSelIds([]); }} className="tbtn-anim"
        title={multi ? '退出多选模式' : '多选模式 — 勾选需求后批量更改状态/归档'} aria-label={multi ? '退出多选模式' : '进入多选模式'}
        style={{ display: 'inline-flex', alignItems: 'center', fontSize: 'var(--fs-xs)', border: '1px solid var(--border-strong)', borderRadius: 6, background: multi ? 'var(--accent)' : 'transparent', color: multi ? 'var(--accent-text)' : 'var(--text)', cursor: 'pointer', padding: '3px 7px' }}>
        {multi ? <Check size={12} /> : <ListChecks size={12} />}
      </button>
      {multi && selIds.length > 0 && (
        <span className="op-host" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', border: '1px solid var(--accent)', borderRadius: 6, padding: '2px 8px', background: 'var(--card-bg)' }}>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>已选 {selIds.length}</span>
          <button onClick={() => setSelIds(selIds.length === visibleRows.length ? [] : visibleRows.map((r) => r.id))} className="task-op"
            title={selIds.length === visibleRows.length ? '取消全选' : '全选当前需求'} style={{ fontSize: 'var(--fs-xs)', border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text)' }}>
            {selIds.length === visibleRows.length ? '取消全选' : '全选'}
          </button>
          <select value="" onChange={(e) => { const v = e.target.value; if (v) void batchSetStatus(v); }}
            title="批量设置状态" aria-label="批量设置需求状态"
            style={{ padding: 2, fontSize: 'var(--fs-xs)', border: '1px solid var(--border-strong)', borderRadius: 4, background: 'var(--card-bg)', color: 'var(--text)' }}>
            <option value="">批量状态…</option>
            {STATUS_OPTIONS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
          {/* T08884：批量关联 PRD / SDD——SDD 选项展示其归属主 PRD，避免同名文档挂错 */}
          <select value="" disabled={busy || prdDocs.filter((d) => d.doc_kind !== 'design').length === 0}
            onChange={(e) => { const v = e.target.value; if (v) void batchLinkDoc('prd', v); }}
            title="批量关联 PRD — 把选中需求挂到同一份主 PRD" aria-label="批量关联 PRD"
            style={{ padding: 2, fontSize: 'var(--fs-xs)', border: '1px solid var(--border-strong)', borderRadius: 4, background: 'var(--card-bg)', color: 'var(--text)', maxWidth: 150 }}>
            <option value="">批量关联 PRD…</option>
            {prdDocs.filter((d) => d.doc_kind !== 'design').map((d) => <option key={d.id} value={d.id}>{d.filename || '未命名 PRD'}</option>)}
          </select>
          <select value="" disabled={busy || sddDocs.length === 0}
            onChange={(e) => { const v = e.target.value; if (v) void batchLinkDoc('sdd', v); }}
            title={sddDocs.length === 0 ? '当前项目还没有已关联主 PRD 的 SDD' : '批量关联 SDD — 选中需求落到该 SDD 的主 PRD'}
            aria-label="批量关联 SDD"
            style={{ padding: 2, fontSize: 'var(--fs-xs)', border: '1px solid var(--border-strong)', borderRadius: 4, background: 'var(--card-bg)', color: 'var(--text)', maxWidth: 200 }}>
            <option value="">{sddDocs.length === 0 ? '暂无已关联 SDD' : '批量关联 SDD…'}</option>
            {sddDocs.map((s) => <option key={s.id} value={s.id}>{`${s.filename} → ${s.prdName}`}</option>)}
          </select>
          <button onClick={() => void batchDeleteReqs()} disabled={busy} className="task-op"
            title="归档选中需求 — 一并清理其与计划/待办的关联" aria-label="批量归档选中需求"
            style={{ display: 'inline-flex', alignItems: 'center', fontSize: 'var(--fs-xs)', border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--danger)', padding: 2 }}>
            <Trash2 size={13} />
          </button>
        </span>
      )}
      {/* T00824：跳转 AI 工作台导入入口——文件多选在导入面板内完成 */}
      <button onClick={goImportPrd} className="tbtn-anim"
        title="选择PRD导入 — 跳转 AI 工作台，从 PRD 批量导入需求矩阵与项目计划"
        aria-label="选择PRD导入"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 3, border: '1px solid var(--accent)', borderRadius: 6, background: 'transparent', color: 'var(--accent)', cursor: 'pointer', fontSize: 'var(--fs-xs)', padding: '2px 8px' }}>
        <Upload size={12} />
      </button>
      {/* T00959：导出 Excel——无文字图标按钮 + 悬浮倾斜 + 两行中文浮层；导出当前项目矩阵（与界面同源数据） */}
      <button onClick={() => void exportMatrix()} disabled={exporting || rows.length === 0} className="tbtn-anim prd-tilt-btn"
        title={rows.length === 0 ? '导出 Excel\n当前项目没有需求可导出' : '导出 Excel\n下载需求跟踪矩阵表格（含关联计划/待办）'}
        aria-label="导出需求跟踪矩阵 Excel"
        style={{ display: 'inline-flex', alignItems: 'center', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: (exporting || rows.length === 0) ? 'default' : 'pointer', padding: '3px 6px', opacity: rows.length === 0 ? 0.45 : 1 }}>
        {exporting ? <Loader2 size={13} className="aispin" /> : <FileSpreadsheet size={13} />}
      </button>
      <button onClick={() => void load()} className="tbtn-anim" title="刷新矩阵" aria-label="刷新矩阵"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 3, border: '1px solid var(--border-strong)', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: 'pointer', fontSize: 'var(--fs-xs)', padding: '2px 8px' }}>
        <RefreshCw size={12} />
      </button>
      <button onClick={onClose} className="tbtn-anim" title="收起矩阵面板" aria-label="收起需求跟踪矩阵"
        style={{ display: 'inline-flex', alignItems: 'center', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: 'pointer', padding: '3px 6px' }}>
        <X size={13} />
      </button>
    </div>
  );

  const renderNewReqRow = () => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
      <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') void addReq(); }}
        placeholder="新增需求标题（回车提交）" aria-label="新增需求标题"
        style={{ flex: 1, maxWidth: 320, padding: '5px 8px', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)', fontSize: 'var(--fs-s)' }} />
      <button onClick={() => void addReq()} disabled={busy} className="tbtn-anim"
        title="新增一条需求（编号自动生成）" aria-label="新增需求"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 10px', borderRadius: 6, border: '1px solid var(--accent)', background: 'transparent', color: 'var(--accent)', fontSize: 'var(--fs-s)', cursor: 'pointer' }}>
        <Plus size={13} />
      </button>
      {notice && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>{notice}</span>}
    </div>
  );

  /** T01486：表格主体已拆到 `MatrixTable`（纯搬迁 + 新增「用例」下钻列），这里只组装它需要的状态与动作 */
  const tableProps = {
    rows: visibleRows, // T04064：来源筛选后的可见行（导出仍走服务端全量，不受此处影响）
    emptyHint: activePrdFilter
      ? `该来源下暂无需求——「${prdDocOptions.find(([id]) => id === activePrdFilter)?.[1] ?? '已选 PRD'}」没有关联需求，切回「全部来源」可查看其它需求。`
      : undefined,
    multi, selIds, caseCounts, queryId, linkFor,
    locateReqId: flashReqId, allRef,
    dupInfo, // T01873：重复编号行内的标红与悬浮说明（无重复时为空对象，渲染零变化）
    setSelIds, setQueryId,
    onUpdate: (id: string, patch: Partial<Pick<MatrixReq, 'title' | 'req_no' | 'status' | 'priority'>>) => { void updateReq(id, patch); },
    onToggleLink: (reqId: string, kind: 'plan' | 'task', targetId: string, linked: boolean) => { void toggleLink(reqId, kind, targetId, linked); },
    // T01557：打开关联面板时刷新 PRD 文档列表（避免刚上传的 PRD 需切页才可见）
    onSetLinkFor: (reqId: string) => {
      const opening = linkFor !== reqId;
      setLinkFor(opening ? reqId : '');
      setLinkKind('plan');
      if (opening) void loadPrdDocs();
    },
    onRemove: (r: MatrixReq) => { void removeReq(r); },
    aiBusy: aiTitleBusy,
    onAiRewrite: (r: MatrixReq, mode: 'beautify' | 'simplify') => { void aiRewriteReq(r, mode); },
    onOpenPrd: (doc: { id: string; filename: string }, locate?: { title: string; reqNo: string }) => { void openPrd(doc, locate); },
    onDrillCases: (reqId: string) => { onDrillCases?.(reqId); },
  };

  /** M6-6.4：PRD 单选按钮（提取以消除 S2004 深嵌套）。 */
  const renderPrdDocOption = (cur: MatrixReq, x: { id: string; filename: string }) => {
    const on = cur.prdDoc?.id === x.id;
    return (
      <button key={x.id} onClick={() => void setPrdLink(cur.id, x.id, !on)} className="tbtn-anim"
        title={on ? `解除与「${x.filename}」的关联` : `关联到「${x.filename}」`}
        aria-label={on ? `解除关联 PRD ${x.filename}` : `关联 PRD ${x.filename}`}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-s)', cursor: 'pointer', border: `1px solid ${on ? 'var(--accent)' : 'var(--border)'}`, borderRadius: 6, padding: '2px 8px', background: on ? 'var(--accent-soft, transparent)' : 'transparent', color: on ? 'var(--accent)' : 'var(--text)', maxWidth: 260 }}>
        {on && <Check size={11} />}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.filename || '未命名 PRD'}</span>
      </button>
    );
  };

  /** M6-6.4：计划/待办多选勾选项（提取以消除 S2004 深嵌套）。kind 显式传参避免 'prd' 分支的类型污染。 */
  const renderLinkOption = (cur: MatrixReq, kind: 'plan' | 'task', x: { id: string; label: string }) => {
    const linkedIds = kind === 'plan' ? cur.linkedPlans.map((y) => y.id) : cur.linkedTasks.map((y) => y.id);
    const on = linkedIds.includes(x.id);
    return (
      <label key={x.id} title={x.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-s)', color: 'var(--text)', cursor: 'pointer', border: `1px solid ${on ? 'var(--accent)' : 'var(--border)'}`, borderRadius: 6, padding: '2px 8px', maxWidth: 260 }}>
        <input type="checkbox" checked={on} onChange={(e) => void toggleLink(cur.id, kind, x.id, e.target.checked)} style={{ cursor: 'pointer' }} />
        {on && <Check size={11} style={{ color: 'var(--accent)' }} />}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.label}</span>
      </label>
    );
  };

  const renderLinkPanel = () => (
    linkFor && (
      <div style={{ marginTop: 10, border: '1px solid var(--border-strong)', borderRadius: 8, padding: 10, background: 'var(--surface-2, transparent)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <span style={{ fontSize: 'var(--fs-s)', fontWeight: 600 }}>关联调整</span>
          <fieldset style={{ display: 'inline-flex', margin: 0, padding: 0, minWidth: 0, border: '1px solid var(--border-strong)', borderRadius: 6, overflow: 'hidden' }}>
            <button onClick={() => setLinkKind('plan')} title="关联到项目计划" aria-label="关联到计划"
              style={{ padding: '2px 10px', fontSize: 'var(--fs-xs)', border: 'none', cursor: 'pointer', background: linkKind === 'plan' ? 'var(--accent)' : 'transparent', color: linkKind === 'plan' ? 'var(--accent-text)' : 'var(--text)' }}>计划</button>
            <button onClick={() => setLinkKind('task')} title="关联到待办任务" aria-label="关联到待办"
              style={{ padding: '2px 10px', fontSize: 'var(--fs-xs)', border: 'none', borderLeft: '1px solid var(--border-strong)', cursor: 'pointer', background: linkKind === 'task' ? 'var(--accent)' : 'transparent', color: linkKind === 'task' ? 'var(--accent-text)' : 'var(--text)' }}>待办</button>
            {/* T00825：PRD 选项卡——单选关联一份 PRD 文档（取消=解除） */}
            <button onClick={() => setLinkKind('prd')} title="关联到 PRD 文档" aria-label="关联到 PRD"
              style={{ padding: '2px 10px', fontSize: 'var(--fs-xs)', border: 'none', borderLeft: '1px solid var(--border-strong)', cursor: 'pointer', background: linkKind === 'prd' ? 'var(--accent)' : 'transparent', color: linkKind === 'prd' ? 'var(--accent-text)' : 'var(--text)' }}>PRD</button>
          </fieldset>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>勾选即建立关联，取消勾选解除</span>
          <span style={{ flex: 1 }} />
          <button onClick={() => setLinkFor('')} title="收起关联调整" aria-label="收起关联调整"
            style={{ border: '1px solid var(--border-strong)', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: 'pointer', fontSize: 'var(--fs-xs)', padding: '2px 8px' }}>收起</button>
        </div>
        {(() => {
          const cur = rows.find((x) => x.id === linkFor);
          if (!cur) return <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>{busy ? <Loader2 size={12} className="aispin" /> : '需求已变更，请刷新'}</div>;
          // T00825：PRD 为单值关联（radio 风格），计划/待办保持多选勾选
          // 用 if/else 而非 early-return：让 TS 在 else 分支自然收窄 linkKind 为 'plan' | 'task'（免类型断言 S4325）
          if (linkKind === 'prd') {
            if (prdDocs.length === 0) return <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>该项目暂无 PRD 文档可选。</div>;
            return (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, maxHeight: 180, overflowY: 'auto' }}>
                {prdDocs.map((x) => renderPrdDocOption(cur, x))}
              </div>
            );
          } else {
            const list = linkKind === 'plan'
              ? plans.map((p) => ({ id: p.id, label: p.title }))
              : tasks.map((t) => ({ id: t.id, label: `${t.taskNo ?? '—'} ${t.title}` }));
            if (list.length === 0) return <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>该项目暂无{linkKind === 'plan' ? '计划' : '待办任务'}可选。</div>;
            return (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, maxHeight: 180, overflowY: 'auto' }}>
                {list.map((x) => renderLinkOption(cur, linkKind, x))}
              </div>
            );
          }
        })()}
      </div>
    )
  );

  const renderPrdModal = () => (
    prdModal !== undefined && (
      <dialog open
        aria-label={`PRD 原文：${prdModal === null ? '加载中' : prdModal.filename}`}
        style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        {/* T00825：定位章节高亮样式（accent 柔和底 + 左强调条，随主题变量） */}
        <style>{'.prd-hl { background: var(--accent-soft); box-shadow: 0 0 0 3px var(--accent-soft); border-radius: 4px; transition: background .3s ease; }'}</style>
        <div
          style={{ width: 'min(860px, 100%)', maxHeight: '82vh', display: 'flex', flexDirection: 'column', background: 'var(--card-bg)', color: 'var(--text)', border: '1px solid var(--border-strong)', borderRadius: 10, boxShadow: '0 12px 40px rgba(0,0,0,0.25)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
            <FileText size={15} style={{ color: 'var(--accent)' }} />
            <strong style={{ fontSize: 'var(--fs-m)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              PRD 原文：{prdModal === null ? '加载中…' : prdModal.filename}
            </strong>
            <span style={{ flex: 1 }} />
            <button onClick={() => setPrdModal(undefined)} className="tbtn-anim" title="关闭" aria-label="关闭 PRD 原文弹窗"
              style={{ display: 'inline-flex', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: 'pointer', padding: '3px 6px' }}>
              <X size={13} />
            </button>
          </div>
          <div ref={prdBodyRef} style={{ padding: '12px 16px', overflowY: 'auto', fontSize: 'var(--fs-m)' }}>
            {prdModal === null
              ? <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-muted)' }}><Loader2 size={14} className="aispin" /> 加载 PRD 原文…</div>
              : <MarkdownContent content={prdModal.content} />}
          </div>
        </div>
      </dialog>
    )
  );

  return (
    // T01486：给面板加可访问名——双向跳转需要稳定地定位「矩阵侧」DOM（与用例面板的
    // `section[aria-label="测试用例面板"]` 同约定），同时让读屏用户知道这片区域是什么
    <section aria-label="需求跟踪矩阵面板"
      style={{ marginTop: 12, border: '1px solid var(--accent)', borderRadius: 10, background: 'var(--card-bg)', padding: 14 }}>
      {renderToolbar()}
      {renderNewReqRow()}
      <MatrixTable p={tableProps} />
      {renderLinkPanel()}
      {renderPrdModal()}
    </section>
  );
}
