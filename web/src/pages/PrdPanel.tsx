import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { useProjectList } from '../ui/projectList';
import { WorkspaceFileInput } from '../ui/WorkspaceFileInput';
import { projectWorkspacePath } from '../ui/workspaceForFile';
import { askConfirm, askInput } from '../ui/dialogs';
import { MarkdownContent } from '../ui/Markdown';
import { EXPORT_MIME, safeExportName, saveBinary } from '../utils/download'; // T00959：导出下载
import { AlertTriangle, Check, CircleAlert, Eye, FileCode2, FileDown, FilePenLine, FilePlus2, FileText, FileType, FileUp, Info, Loader2, Pencil, Plus, RefreshCw, SendToBack, Trash2, Undo2, Upload, X, type LucideIcon } from 'lucide-react'; // T00770；T06417：Demo 状态/预览

/** PRD 文档行（列表轻量；T00770 增加 status 流转） */
interface PrdDoc {
  id: string;
  filename: string;
  /** 'prd'=草稿/评审中 | 'confirmed'=确认版 */
  status: string;
  content_chars: number;
  updated_at: string;
  /** T06417：HTML Demo 关联状态与元信息 */
  has_demo?: number;
  demo_filename?: string;
  demo_size?: number;
  demo_updated_at?: string;
  /** T08884：'prd'=主 PRD | 'design'=SDD 方案设计文档 | 'test'=测试文档 */
  doc_kind?: string;
}

/** T08884：SDD 摘要（/plans/prd-sdd-index 返回，按主 PRD 分组） */
interface SddMeta {
  id: string;
  filename: string;
  chars: number;
  updated_at: string;
}

/** T06417：Demo 元信息（详情接口返回；无 Demo 为 null） */
interface PrdDemoMeta {
  prdId: string;
  filename: string;
  size: number;
  updatedAt: string;
  url: string;
  path: string;
  available: boolean;
}
/** 待确认问题（T00770） */
interface PrdIssue {
  id: string;
  prd_id: string | null;
  question: string;
  answer: string;
  /** 'open'=待确认 | 'resolved'=已确认 */
  status: string;
  updated_at: string;
  /** T00817：AI 建议选项（可为空） */
  suggestion?: string;
  /** T00822：问题级别——blocker/suggested/info/custom，与 AI 控制台生成批次一致 */
  level?: string;
}

/**
 * T00822：问题级别展示映射（对齐 AI 控制台「原始需求生成 PRD」的待确认问题标签）。
 * T03655：三档色点从 emoji 换成 lucide——emoji 随系统字体变样、不可着色，与「图标统一 lucide」相悖。
 */
const ISSUE_LEVEL_META: Record<string, { label: string; color: string; Icon?: LucideIcon }> = {
  blocker: { label: '阻塞', color: 'var(--danger)', Icon: CircleAlert },
  suggested: { label: '建议', color: 'var(--warning)', Icon: AlertTriangle },
  info: { label: '提示', color: 'var(--success)', Icon: Info },
  custom: { label: '自定义', color: 'var(--accent)' },
};

/** 级别标签：颜色 + 图标 + 文案（图标 aria-hidden，语义由文案承担） */
function IssueLevelTag({ level }: Readonly<{ level: string }>) {
  const meta = ISSUE_LEVEL_META[level];
  if (!meta) return null;
  const Icon = meta.Icon;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 'var(--fs-2xs)', padding: '1px 6px', borderRadius: 8, flex: 'none', marginTop: 1, color: meta.color }}>
      {Icon && <Icon size={10} aria-hidden />}
      {meta.label}
    </span>
  );
}

/** T02218：批量操作响应（成功/失败逐项明细；失败项供结果面板展开原因） */
interface BatchReport {
  succeeded: Array<{ id: string; question: string; prdId?: string; filename?: string }>;
  failed: Array<{ id: string; question: string; reason: string }>;
}

/** T02218：单次批量操作上限（与服务端 MAX_BATCH_ISSUES 一致，超限前端拦截提示分批） */
const BATCH_MAX_ISSUES = 100;

/** T00959：PRD 下载支持的格式（选项菜单顺序与图标） */
const PRD_DOWNLOAD_FORMATS = [
  { key: 'md', label: 'Markdown（.md）', desc: '导出 PRD 正文原文，便于二次编辑与纳入版本管理', Icon: FileText },
  { key: 'docx', label: 'Word（.docx）', desc: '按文档结构排版导出，可直接评审/批注', Icon: FileType },
  { key: 'pdf', label: 'PDF（.pdf）', desc: '固定版式导出，便于对外发送与留档', Icon: FileDown },
] as const;

/**
 * T00959：PRD 文档下载按钮——无文字图标按钮 + 悬浮倾斜动效（prd-tilt-btn）+ 两行中文浮层提示；
 * 点击弹出格式菜单（md / docx / pdf），由服务端合成文件后触发下载。
 * 未选中文档时按钮禁用，浮层说明原因（避免"点了没反应"）。
 */
function PrdDownloadButton({ doc, onError }: {
  readonly doc: PrdDoc | null;
  readonly onError: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const hostRef = useRef<HTMLSpanElement>(null);
  // 点击面板外部关闭菜单（菜单是轻量浮层，不做模态遮挡）
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (hostRef.current && !hostRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  async function download(format: string) {
    if (!doc) return;
    setBusy(format);
    try {
      const buf = await api.getBinary(`/plans/prd-docs/${doc.id}/export?format=${format}`);
      const base = safeExportName((doc.filename || 'PRD').replace(/\.[^.]+$/, ''), 'PRD');
      saveBinary(buf, `${base}.${format}`, EXPORT_MIME[format as keyof typeof EXPORT_MIME] ?? 'application/octet-stream');
      setOpen(false);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <span ref={hostRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button onClick={() => setOpen((v) => !v)} disabled={!doc || !!busy} className="tbtn-anim prd-tilt-btn"
        title={doc ? 'PRD 文档下载\n选择格式导出需求文档' : 'PRD 文档下载\n请先在上方文档列表中选中一份 PRD'}
        aria-label="PRD 文档下载" aria-expanded={open}
        style={{ display: 'inline-flex', alignItems: 'center', fontSize: 'var(--fs-xs)', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: doc ? 'pointer' : 'not-allowed', padding: '3px 7px', opacity: doc ? 1 : 0.45 }}>
        {busy ? <Loader2 size={12} className="aispin" /> : <FileDown size={12} />}
      </button>
      {open && doc && (
        <div style={{ position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 60, minWidth: 214, padding: 4,
          background: 'var(--card-bg)', border: '1px solid var(--border-strong)', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.16)' }}>
          {PRD_DOWNLOAD_FORMATS.map((f) => (
            <button key={f.key} onClick={() => void download(f.key)} disabled={!!busy}
              title={`${f.label}\n${f.desc}`} aria-label={`导出 ${f.label}`}
              style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', textAlign: 'left', padding: '6px 8px', fontSize: 'var(--fs-s)',
                border: 'none', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: busy ? 'default' : 'pointer' }}>
              <f.Icon size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              {f.label}
              {busy === f.key && <Loader2 size={12} className="aispin" style={{ marginLeft: 'auto' }} />}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/**
 * PRD 管理视图（T00770）：项目内 PRD 文档全生命周期（导入/新建/编辑/查看/删除/状态流转）
 * + 待确认问题记录（新增/编辑/确认/回写 PRD）。位于需求跟踪矩阵面板上方展开，与其同风格。
 */
export function PrdPanel({ projectId, projectType, onClose }: {
  readonly projectType?: string;
  readonly projectId: string;
  readonly onClose: () => void;
}) {
  const [docs, setDocs] = useState<PrdDoc[]>([]);
  const [issues, setIssues] = useState<PrdIssue[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [detail, setDetail] = useState<{ filename: string; content_md: string; demo?: PrdDemoMeta | null } | null>(null);
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [editMd, setEditMd] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  // T06417：Demo 预览（srcDoc + sandbox iframe）与上传中的文档 id
  const [demoPreview, setDemoPreview] = useState<{ filename: string; html: string; url: string } | null>(null);
  const [demoBusyId, setDemoBusyId] = useState('');
  // T08884：主 PRD → 已关联 SDD 列表（PRD 管理视图角标/详情条与矩阵批量下拉共用同一接口）
  const [sddIndex, setSddIndex] = useState<Record<string, SddMeta[]>>({});
  const [sddBusyId, setSddBusyId] = useState('');
  // T06508：Demo 读取/iframe 首帧渲染的过渡态——点「Demo/预览」立即开预览层并显示骨架，
  // 避免等待后端返回的数秒里只有一颗按钮转圈、甚至误以为白屏卡死
  const [demoLoadingId, setDemoLoadingId] = useState('');
  const [demoPending, setDemoPending] = useState<{ id: string; filename: string } | null>(null);
  const [demoFetchError, setDemoFetchError] = useState('');
  const [demoFrameReady, setDemoFrameReady] = useState(false);
  const [demoFrameError, setDemoFrameError] = useState('');
  const [demoReloadKey, setDemoReloadKey] = useState(0);
  const demoReqSeq = useRef(0);
  // T02218：批量勾选与操作——勾选集按 id 存放（列表刷新不丢，随行消失自动剔除）；
  // batchResult 记录最近一次批量操作的成功/失败明细，供结果面板展开
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState<'' | 'writeback' | 'delete'>('');
  const [batchResult, setBatchResult] = useState<null | { kind: 'writeback' | 'delete'; ok: number; failed: BatchReport['failed'] }>(null);
  const headCbRef = useRef<HTMLInputElement>(null);
  const projectList = useProjectList();
  const workspacePath = projectWorkspacePath(projectId, projectList.projects);

  const flash = (m: string) => { setNotice(m); setTimeout(() => setNotice(''), 3000); };
  const selected = docs.find((d) => d.id === selectedId) ?? null;
  const confirmedCount = docs.filter((d) => d.status === 'confirmed').length;
  const openIssues = issues.filter((i) => i.status === 'open').length;

  // T02218：勾选集随列表存活度收敛——行删除/刷新后自动剔除失效 id；size 不变时保持原引用避免多余重渲染
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(issues.map((i) => i.id));
      const next = new Set([...prev].filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [issues]);

  // T02218：切换项目重置勾选与结果面板（面板组件跨项目复用同一实例）
  // T06508：同时关闭 Demo 预览，避免上一个项目的 iframe 骨架/错误状态残留
  useEffect(() => {
    setSelectedIds(new Set());
    setBatchResult(null);
    setDemoPreview(null);
    setDemoPending(null);
    setDemoLoadingId('');
    setDemoFetchError('');
    setDemoFrameReady(false);
    setDemoFrameError('');
  }, [projectId]);

  const selIssues = issues.filter((i) => selectedIds.has(i.id));
  const allSelected = issues.length > 0 && selIssues.length === issues.length;
  const someSelected = selIssues.length > 0 && !allSelected;
  const eligibleWriteback = selIssues.filter((i) => i.status === 'resolved' && i.prd_id).length;
  // T06508：预览层在「读取中」就打开（demoPending），不再等后端返回才出现；错误只有一个出口
  const demoOpen = demoPreview !== null || demoPending !== null;
  const demoOverlayError = demoFrameError || demoFetchError;
  const demoRetry = demoFetchError ? retryDemoFetch : retryDemoFrame;
  const demoFilename = demoPreview?.filename ?? demoPending?.filename ?? '';
  // 表头全选框的「部分选中」态只能用 DOM 属性表达（React 无 indeterminate prop）
  useEffect(() => { if (headCbRef.current) headCbRef.current.indeterminate = someSelected; }, [someSelected]);

  function toggleIssue(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  /** 全选/取消全选：作用于当前列表集（本视图无分页/筛选，即全部条目；对齐「全选仅当前结果集」约束） */
  function toggleAll() {
    setSelectedIds(allSelected ? new Set() : new Set(issues.map((i) => i.id)));
  }

  /** T02218：批量回写前的前端拦截（超限提示分批）；执行结果成功项取消勾选、失败项保留便于修正后重试 */
  async function batchWriteback() {
    const ids = selIssues.map((i) => i.id);
    if (ids.length === 0) return;
    if (ids.length > BATCH_MAX_ISSUES) return flash(`已选 ${ids.length} 条超出单次上限 ${BATCH_MAX_ISSUES} 条，请分批处理`);
    if (!(await askConfirm(`批量回写：把已选 ${ids.length} 条中已确认（${eligibleWriteback} 条）问题的结论回写到各自 PRD？\n\n未确认 / 未关联文档的条目将跳过，并在结果中列出原因。`))) return;
    setBatchBusy('writeback');
    try {
      const r = await api.post<BatchReport>('/plans/prd-issues/batch-writeback', { ids });
      setBatchResult({ kind: 'writeback', ok: r.succeeded.length, failed: r.failed });
      const okIds = new Set(r.succeeded.map((x) => x.id));
      setSelectedIds((prev) => new Set([...prev].filter((id) => !okIds.has(id))));
      flash(`批量回写完成：成功 ${r.succeeded.length} 条，失败 ${r.failed.length} 条`);
      await load();
      // 回写命中的文档就是当前展开的文档时刷新详情（与单条回写同口径）
      if (selectedId && r.succeeded.some((x) => x.prdId === selectedId)) {
        const d = await api.get<{ filename: string; content_md: string; demo?: PrdDemoMeta | null }>(`/plans/prd-docs/${selectedId}`);
        setDetail({ filename: d.filename, content_md: d.content_md, demo: d.demo });
        setMode('view');
      }
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); } finally { setBatchBusy(''); }
  }

  /** T02218：批量删除（软删除）——确认弹窗列出数量与摘要；被删行随 load 消失，勾选经收敛 effect 自动剔除 */
  async function batchDelete() {
    const targets = selIssues;
    if (targets.length === 0) return;
    if (targets.length > BATCH_MAX_ISSUES) return flash(`已选 ${targets.length} 条超出单次上限 ${BATCH_MAX_ISSUES} 条，请分批处理`);
    const preview = targets.slice(0, 3).map((i) => `· ${i.question.slice(0, 40)}`).join('\n');
    const more = targets.length > 3 ? `\n· …等共 ${targets.length} 条` : '';
    if (!(await askConfirm(`批量删除已选 ${targets.length} 条待确认问题？\n\n${preview}${more}\n\n删除为软删除：数据保留，可由管理员在「设置 → 数据维护」恢复，操作写入日志。`))) return;
    setBatchBusy('delete');
    try {
      const r = await api.post<BatchReport>('/plans/prd-issues/batch-delete', { ids: targets.map((i) => i.id) });
      setBatchResult({ kind: 'delete', ok: r.succeeded.length, failed: r.failed });
      flash(`批量删除完成：成功 ${r.succeeded.length} 条，失败 ${r.failed.length} 条`);
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); } finally { setBatchBusy(''); }
  }

  const load = useCallback(async () => {
    const [ds, is, idx] = await Promise.all([
      api.get<PrdDoc[]>(`/plans/prd-docs?projectId=${projectId}`),
      api.get<PrdIssue[]>(`/plans/prd-issues?projectId=${projectId}`).catch(() => []),
      // T08884：SDD 索引取不到不能拖垮 PRD 列表——降级为空索引（角标显示未关联）
      api.get<Record<string, SddMeta[]>>(`/plans/prd-sdd-index?projectId=${projectId}`).catch((): Record<string, SddMeta[]> => ({})),
    ]);
    setDocs(ds);
    setIssues(is);
    setSddIndex(idx ?? {});
    return ds;
  }, [projectId]);

  const focusConsumed = useRef(false);
  useEffect(() => {
    void load().then((ds) => {
      // 全局搜索命中 PRD 文档：消费一次「定位哪一篇」的会话意图（读后即删），命中才打开
      if (focusConsumed.current) return;
      focusConsumed.current = true;
      let focusId = '';
      try { focusId = sessionStorage.getItem('plan.prdFocusId') ?? ''; } catch { /* 忽略 */ }
      if (!focusId) return;
      try { sessionStorage.removeItem('plan.prdFocusId'); } catch { /* 忽略 */ }
      if (ds.some((d) => d.id === focusId)) void openDoc(focusId);
    });
  }, [load]);

  // 面板已挂载时，命令面板定位走事件即时生效（会话键路径只负责首次挂载）
  useEffect(() => {
    const onFocus = (e: Event) => {
      const docId = String((e as CustomEvent).detail?.docId ?? '');
      if (docId) void openDoc(docId);
    };
    globalThis.addEventListener('mtask:prdFocus', onFocus);
    return () => globalThis.removeEventListener('mtask:prdFocus', onFocus);
  }, []);

  // T06508：iframe 首帧超时兜底——15s 仍未 load 就给出可操作错误，避免一直停在骨架屏
  useEffect(() => {
    if (!demoPreview || demoFrameReady || demoFrameError) return;
    const timer = setTimeout(() => {
      setDemoFrameError('Demo 内容加载较慢，可重试或在新窗口打开。');
    }, 15000);
    return () => clearTimeout(timer);
  }, [demoPreview, demoFrameReady, demoFrameError]);

  // T06508：Demo 文件读取也设 15s 上限——后端/隧道卡住时不能让骨架无限转
  useEffect(() => {
    if (!demoPending || demoPreview || demoFetchError) return;
    const timer = setTimeout(() => {
      setDemoFetchError('读取 Demo 超过 15 秒。可重试，或在新窗口直接打开该文件。');
      setDemoLoadingId('');
    }, 15000);
    return () => clearTimeout(timer);
  }, [demoPending, demoPreview, demoFetchError]);

  /** 选中/切换文档：拉详情，进入查看态 */
  async function openDoc(id: string) {
    if (id === selectedId && mode === 'view') { setSelectedId(''); setDetail(null); return; }
    // T00783-L4：编辑态点击同一文档行会重新拉详情覆盖 editMd，静默丢弃未保存编辑——直接忽略本次点击
    if (id === selectedId && mode === 'edit') return;
    setSelectedId(id);
    setMode('view');
    setDetail(null); // null = 加载中
    try {
      const d = await api.get<{ filename: string; content_md: string; demo?: PrdDemoMeta | null }>(`/plans/prd-docs/${id}`);
      setDetail({ filename: d.filename, content_md: d.content_md, demo: d.demo });
    } catch (e) {
      setDetail(null);
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  async function createDoc() {
    const name = await askInput({ title: '新建 PRD 文档', placeholder: '文档名（如：订单中心 PRD v1）' });
    if (name === null) return;
    if (!name.trim()) return flash('文档名不能为空');
    try {
      const d = await api.post<PrdDoc>('/plans/prd-docs', { projectId, filename: name.trim(), contentMd: `# ${name.trim()}\n\n` });
      flash('已新建 PRD 文档');
      globalThis.dispatchEvent(new CustomEvent('mtask:prdDocsChanged')); // T01557：通知矩阵「关联」候选列表即时同步
      await load();
      await openDoc(d.id);
      setMode('edit');
      setEditMd(`# ${name.trim()}\n\n`);
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  /** 导入 Markdown 文档（.md/.markdown/.txt 纯文本直读；.docx 请走「AI PRD 导入」流程提取正文） */
  async function importFile(file: File) {
    if (!/\.(md|markdown|txt)$/i.test(file.name)) {
      flash('仅支持 .md / .markdown / .txt 纯文本导入；.docx 请用「AI PRD 导入」解析后落库');
      return;
    }
    // T00964：命名弹窗预填文件原始名（不含路径）；allowEmpty 让"清空后直接确认"也走默认名导入，
    // 修复原先空输入被 InputDialog 当成取消（resolve null）→ 直接 return 的静默无响应
    const name = await askInput({
      title: '导入 PRD 文档',
      defaultValue: file.name,
      placeholder: '文档名（默认取文件名）',
      allowEmpty: true,
    });
    if (name === null) return;
    try {
      const text = await file.text();
      const d = await api.post<PrdDoc>('/plans/prd-docs', { projectId, filename: name.trim() || file.name, contentMd: text });
      flash(`已导入「${d.filename}」`);
      globalThis.dispatchEvent(new CustomEvent('mtask:prdDocsChanged')); // T01557：通知矩阵「关联」候选列表即时同步
      await load();
      await openDoc(d.id);
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  async function toggleStatus(d: PrdDoc) {
    const target = d.status === 'confirmed' ? 'prd' : 'confirmed';
    if (target === 'confirmed' && !(await askConfirm(`确认把「${d.filename}」流转为确认版？\n\n确认版 PRD 是进入需求跟踪矩阵的正式基线。`))) return;
    try {
      await api.patch(`/plans/prd-docs/${d.id}/status`, { status: target });
      flash(target === 'confirmed' ? '已确认为确认版 PRD' : '已转回草稿（PRD）');
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  async function removeDoc(d: PrdDoc) {
    if (!(await askConfirm(`归档 PRD 文档「${d.filename}」？\n\n其下待确认问题将一并归档，可于「归档管理」菜单还原或彻底删除。`))) return;
    try {
      await api.del(`/plans/prd-docs/${d.id}`);
      if (selectedId === d.id) { setSelectedId(''); setDetail(null); }
      flash('已归档 PRD 文档');
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  /** T06417：读取 Demo HTML（带访问令牌），用 srcDoc 沙箱预览，不把 HTML 直接挂到当前页面 DOM
   *  T06508：先开预览层显示骨架，再异步读取；失败/超时留在层内给出可操作出口 */
  async function openDemo(d: PrdDoc | { id: string; filename: string; demo_filename?: string | null }) {
    const seq = ++demoReqSeq.current;
    setDemoPending({ id: d.id, filename: d.demo_filename || d.filename });
    setDemoPreview(null);
    setDemoFetchError('');
    setDemoFrameReady(false);
    setDemoFrameError('');
    setDemoLoadingId(d.id);
    try {
      const { blob } = await api.getDownload(`/plans/prd-docs/${d.id}/demo`);
      if (seq !== demoReqSeq.current) return;
      const html = await blob.text();
      if (seq !== demoReqSeq.current) return;
      if (!html.trim()) {
        setDemoFetchError('Demo 文件为空，请重新上传后再试。');
        return;
      }
      // T06417：标题展示 Demo 文件名；旧数据缺 demo_filename 时回退 PRD 文件名
      setDemoPreview({ filename: d.demo_filename || d.filename, html, url: `/api/plans/prd-docs/${d.id}/demo` });
      setDemoPending(null);
      setDemoFrameReady(false); // T06508：先挂骨架，iframe load 后再淡入
      setDemoFrameError('');
      setDemoReloadKey((k) => k + 1);
    } catch (e) {
      if (seq !== demoReqSeq.current) return;
      setDemoFetchError(`读取 Demo 失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (seq === demoReqSeq.current) setDemoLoadingId('');
    }
  }

  /** T06508：关闭 Demo 预览并清空过渡/错误状态，避免下次复用时残留 */
  function closeDemo() {
    demoReqSeq.current += 1;
    setDemoPending(null);
    setDemoPreview(null);
    setDemoFetchError('');
    setDemoFrameReady(false);
    setDemoFrameError('');
    setDemoLoadingId('');
  }

  /** T06508：读取失败后重试当前 Demo（文件已在上传后重新读取，不依赖旧 blob） */
  function retryDemoFetch() {
    if (!demoPending) return;
    void openDemo({ id: demoPending.id, filename: demoPending.filename, demo_filename: demoPending.filename });
  }

  /** T06508：iframe 重挂载重试——srcDoc 不变时用 key 强制重新加载 */
  function retryDemoFrame() {
    setDemoFrameReady(false);
    setDemoFrameError('');
    setDemoReloadKey((k) => k + 1);
  }

  /** T06417：上传/替换 Demo——文件本体由服务端落 DATA_DIR/prd-demos，返回稳定元信息 */
  async function attachDemo(d: PrdDoc, file: File) {
    if (!/\.html?$/i.test(file.name)) return flash('HTML Demo 仅支持 .html / .htm 文件');
    if (file.size > 8 * 1024 * 1024) return flash('HTML Demo 超过 8MB 上限，请压缩内嵌资源后再上传');
    setDemoBusyId(d.id);
    try {
      const text = await file.text();
      if (!text.trim()) throw new Error('文件内容为空');
      const meta = await api.post<PrdDemoMeta>(`/plans/prd-docs/${d.id}/demo`, { filename: file.name, contentHtml: text });
      await load();
      if (selectedId === d.id) {
        const fresh = await api.get<{ filename: string; content_md: string; demo?: PrdDemoMeta | null }>(`/plans/prd-docs/${d.id}`);
        setDetail({ filename: fresh.filename, content_md: fresh.content_md, demo: fresh.demo });
      }
      flash(`已关联 HTML Demo：${meta.filename}`);
      globalThis.dispatchEvent(new CustomEvent('mtask:prdDocsChanged'));
    } catch (e) { flash(`上传 Demo 失败：${e instanceof Error ? e.message : String(e)}`); }
    finally { setDemoBusyId(''); }
  }

  async function removeDemo(d: PrdDoc) {
    if (!(await askConfirm(`移除「${d.filename}」关联的 HTML Demo？\n\n文件将从稳定目录删除，已生成待办里的引用文字会保留但指向失效，请同步更新相关待办。`))) return;
    setDemoBusyId(d.id);
    try {
      await api.del(`/plans/prd-docs/${d.id}/demo`);
      await load();
      if (selectedId === d.id) {
        const fresh = await api.get<{ filename: string; content_md: string; demo?: PrdDemoMeta | null }>(`/plans/prd-docs/${d.id}`);
        setDetail({ filename: fresh.filename, content_md: fresh.content_md, demo: fresh.demo });
      }
      flash('已移除 HTML Demo');
    } catch (e) { flash(`移除 Demo 失败：${e instanceof Error ? e.message : String(e)}`); }
    finally { setDemoBusyId(''); }
  }

  /** T08884：上传 SDD（方案设计文档）并关联当前主 PRD——服务端复用 PRD 文本提取链路，正文落 prd_docs */
  async function attachSdd(d: PrdDoc, file: File) {
    if (!/\.(md|markdown|txt|docx|pdf|xlsx|csv|html?)$/i.test(file.name)) {
      return flash('SDD 支持 .md / .markdown / .txt / .docx / .pdf / .xlsx / .csv / .html');
    }
    if (file.size > 30 * 1024 * 1024) return flash('SDD 超过 30MB 上限，请压缩后再上传');
    setSddBusyId(d.id);
    try {
      const buf = await file.arrayBuffer();
      const r = await api.postBinary<{ doc: SddMeta; replaced: boolean; warnings: string[] }>(
        `/plans/prd-docs/${d.id}/sdd?filename=${encodeURIComponent(file.name)}`, buf,
      );
      await load();
      const extra = r.warnings?.length ? `（${r.warnings.length} 条提取提示，见服务端日志）` : '';
      flash(`${r.replaced ? '已更新' : '已关联'} SDD：${r.doc.filename}${extra}`);
      globalThis.dispatchEvent(new CustomEvent('mtask:prdDocsChanged'));
    } catch (e) { flash(`上传 SDD 失败：${e instanceof Error ? e.message : String(e)}`); }
    finally { setSddBusyId(''); }
  }

  /** T08884：解除某份 SDD 与主 PRD 的关联（只清边，正文保留在列表中，可重新挂接） */
  async function unlinkSdd(prd: PrdDoc, sdd: SddMeta) {
    if (!(await askConfirm(`解除「${sdd.filename}」与「${prd.filename || '未命名 PRD'}」的 SDD 关联？\n\n只解除关联，文档正文仍保留在 PRD 管理列表，可再挂到其它主 PRD。`))) return;
    setSddBusyId(sdd.id);
    try {
      await api.post(`/plans/prd-docs/${sdd.id}/sdd/unlink`, {});
      await load();
      flash(`已解除 SDD 关联：${sdd.filename}`);
      globalThis.dispatchEvent(new CustomEvent('mtask:prdDocsChanged'));
    } catch (e) { flash(`解除 SDD 失败：${e instanceof Error ? e.message : String(e)}`); }
    finally { setSddBusyId(''); }
  }

  /** T06417：新窗口打开同一份 HTML——走服务端 GET /demo，由 CSP sandbox 强制独立源，避免 blob 继承 MTask 来源 */
  function openDemoWindow() {
    const target = demoPreview?.url ?? (demoPending ? `/api/plans/prd-docs/${demoPending.id}/demo` : '');
    if (target) globalThis.open(target, '_blank', 'noopener,noreferrer');
  }

  // T03158（U16）：未保存编辑实时落 sessionStorage 草稿——切换面板/菜单/文档时不再静默丢弃 Markdown
  const prdDraftKey = (id: string) => `prd-edit-draft.${projectId}.${id}`;
  useEffect(() => {
    if (mode !== 'edit' || !selectedId) return;
    try { sessionStorage.setItem(prdDraftKey(selectedId), editMd); } catch { /* 会话存储不可用：不阻断编辑 */ }
  }, [mode, selectedId, editMd, projectId]);

  function startEdit() {
    if (!detail) return;
    const draft = selectedId ? sessionStorage.getItem(prdDraftKey(selectedId)) : null;
    if (draft !== null && draft !== detail.content_md) {
      setEditMd(draft);
      flash('已恢复上次未保存的草稿');
    } else {
      setEditMd(detail.content_md);
    }
    setMode('edit');
  }

  async function saveEdit() {
    if (!selectedId) return;
    setBusy(true);
    try {
      await api.put(`/plans/prd-docs/${selectedId}`, { contentMd: editMd });
      const d = await api.get<{ filename: string; content_md: string; demo?: PrdDemoMeta | null }>(`/plans/prd-docs/${selectedId}`);
      setDetail({ filename: d.filename, content_md: d.content_md, demo: d.demo });
      // T03158（U16）：保存成功后清除草稿，避免陈旧草稿覆盖下次编辑
      try { sessionStorage.removeItem(prdDraftKey(selectedId)); } catch { /* 忽略 */ }
      setMode('view');
      flash('PRD 内容已保存');
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  // ---- 待确认问题 ----

  async function addIssue() {
    // T00823：未显式选中文档时，默认挂到「当前项目最新创建的一份 PRD」——避免产生无归属的项目级问题，
    // 后续确认后无法回写；仅当项目完全没有任何 PRD 文档时才回落为项目级。
    const prd = selected ?? docs[0] ?? null;
    const q = await askInput({
      title: prd ? `新增待确认问题（挂到「${prd.filename}」）` : '新增待确认问题（项目级，尚未有 PRD 文档可关联回写）',
      placeholder: '待确认的问题描述',
    });
    if (q === null) return;
    if (!q.trim()) return flash('问题描述不能为空');
    try {
      await api.post('/plans/prd-issues', { projectId, prdId: prd?.id, question: q.trim() });
      flash(prd ? `已新增待确认问题（关联「${prd.filename}」）` : '已新增项目级待确认问题（无可回写 PRD）');
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  async function editIssue(i: PrdIssue) {
    const q = await askInput({ title: '编辑待确认问题', placeholder: '问题描述', defaultValue: i.question });
    if (!q?.trim()) return;
    try {
      await api.patch(`/plans/prd-issues/${i.id}`, { question: q.trim() });
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  /** 确认：填写结论并把状态置 resolved */
  async function resolveIssue(i: PrdIssue) {
    const a = await askInput({ title: `确认问题 — ${i.question}`, placeholder: '确认结论（将可回写 PRD）' });
    if (a === null) return;
    if (!a.trim()) return flash('结论不能为空');
    try {
      await api.patch(`/plans/prd-issues/${i.id}`, { answer: a.trim(), status: 'resolved' });
      flash('问题已确认，可回写 PRD');
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  async function reopenIssue(i: PrdIssue) {
    try {
      await api.patch(`/plans/prd-issues/${i.id}`, { status: 'open' });
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  async function writeback(i: PrdIssue) {
    const docName = docs.find((d) => d.id === i.prd_id)?.filename ?? '对应 PRD';
    if (!(await askConfirm(`把「${i.question}」的结论回写到「${docName}」？\n\n将写入文档的「待确认问题结论」节。`))) return;
    try {
      await api.post(`/plans/prd-issues/${i.id}/writeback`);
      flash('结论已回写 PRD');
      await load();
      if (selectedId === i.prd_id) {
        const d = await api.get<{ filename: string; content_md: string; demo?: PrdDemoMeta | null }>(`/plans/prd-docs/${selectedId}`);
        setDetail({ filename: d.filename, content_md: d.content_md, demo: d.demo });
        setMode('view');
      }
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  /** T00824：从本视图跳转 AI 工作台并自动展开「从 PRD 导入项目计划」面板，目标项目随跳转带出。
   *  T00907：docId 为该行 PRD 文档——跳转后面板自动读取该文档并作为「已选文件」填充确认栏，无需用户重新选文件 */
  function goImportPrd(docId?: string) {
    try {
      sessionStorage.setItem('report.showPrdImport', JSON.stringify(true));
      sessionStorage.setItem('prd-import.project', JSON.stringify(projectId));
      if (docId) sessionStorage.setItem('prd-import.docId', docId);
      globalThis.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'report' } }));
    } catch { /* 跳转异常静默，不影响当前视图 */ }
  }

  async function removeIssue(i: PrdIssue) {
    if (!(await askConfirm(`删除待确认问题「${i.question}」？`))) return;
    try {
      await api.del(`/plans/prd-issues/${i.id}`);
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  }

  const opBtn = { display: 'inline-flex', alignItems: 'center', fontSize: 'var(--fs-xs)', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'transparent', color: 'var(--text)', cursor: 'pointer', padding: '3px 7px' } as const;

  return (
    <div style={{ marginTop: 12, border: '1px solid var(--accent)', borderRadius: 10, background: 'var(--card-bg)', padding: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
        <FilePenLine size={15} style={{ color: 'var(--accent)' }} />
        <strong style={{ fontSize: 'var(--fs-l)' }}>PRD 管理</strong>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          共 {docs.length} 份文档（确认版 {confirmedCount} 份），待确认问题 {openIssues} 个；PRD → 确认版 → 需求跟踪矩阵
        </span>
        <span style={{ flex: 1 }} />
        {/* T00959：PRD 下载（md/docx/pdf 三格式菜单）——作用于当前选中的文档 */}
        <PrdDownloadButton doc={selected} onError={(m) => flash(`导出失败：${m}`)} />
        <button onClick={() => { void createDoc(); }} className="tbtn-anim" title="新建 PRD 文档" aria-label="新建" style={opBtn}><FilePlus2 size={12} /></button>
        <label className="tbtn-anim" title="导入 PRD 文档（.md / .markdown / .txt；.docx 请用 AI PRD 导入）"
          style={{ ...opBtn, display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }}>
          <Upload size={12} />
          <WorkspaceFileInput accept=".md,.markdown,.txt" workspacePath={workspacePath} onPickError={flash}
            onFiles={(files) => { const f = files[0]; if (f) void importFile(f); }} />
        </label>
        <button onClick={() => { void load(); }} className="tbtn-anim" title="刷新" aria-label="刷新 PRD 列表" style={opBtn}><RefreshCw size={12} /></button>
        <button onClick={onClose} className="tbtn-anim" title="关闭" aria-label="关闭 PRD 管理" style={opBtn}><X size={12} /></button>
      </div>

      {/* 文档列表 */}
      {docs.length === 0 && <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)', padding: '8px 0' }}>当前项目还没有 PRD 文档——新建一份或导入 Markdown 文件开始。</div>}
      {docs.map((d) => (
        <div key={d.id}
          style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderRadius: 6, flexWrap: 'wrap',
            background: selectedId === d.id ? 'var(--accent-weak, rgba(0,0,0,.04))' : 'transparent',
            border: selectedId === d.id ? '1px solid var(--accent)' : '1px solid transparent' }}>
          <button type="button" onClick={() => { void openDoc(d.id); }}
            title="点击展开/收起文档内容"
            style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, flexWrap: 'wrap', border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, textAlign: 'left', color: 'inherit', font: 'inherit' }}>
            <FilePenLine size={13} style={{ color: d.status === 'confirmed' ? 'var(--success)' : 'var(--text-muted)', flex: 'none' }} />
            <span style={{ fontSize: 'var(--fs-s)', color: 'var(--text)', fontWeight: 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.filename || '未命名'}</span>
            <span title={d.status === 'confirmed' ? '确认版 PRD' : 'PRD（草稿/评审中）'}
              style={{ fontSize: 'var(--fs-2xs)', padding: '1px 6px', borderRadius: 8, flex: 'none',
                border: `1px solid ${d.status === 'confirmed' ? 'var(--success)' : 'var(--border-strong)'}`,
                color: d.status === 'confirmed' ? 'var(--success)' : 'var(--text-muted)' }}>
              {d.status === 'confirmed' ? '确认版' : 'PRD'}
            </span>
            <span style={{ fontSize: 'var(--fs-2xs)', color: 'var(--text-muted)' }}>{d.content_chars} 字 · {d.updated_at.slice(0, 10)}</span>
            {/* T06417：Demo 关联状态可视化——绿=已导入（可点开预览），灰=未导入 */}
            <span data-t06417="demo-state" data-state={d.has_demo ? 'linked' : 'unlinked'}
              title={d.has_demo ? `已关联 HTML Demo：${d.demo_filename ?? ''}` : '未关联 HTML Demo，可通过右侧「加 Demo」上传'}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 'var(--fs-2xs)', padding: '1px 6px', borderRadius: 8, flex: 'none',
                border: `1px solid ${d.has_demo ? 'var(--success)' : 'var(--border-strong)'}`,
                color: d.has_demo ? 'var(--success)' : 'var(--text-muted)' }}>
              <FileCode2 size={10} aria-hidden /> {d.has_demo ? 'Demo 已导入' : '未导入 Demo'}
            </span>
            {/* T08884：SDD 关联状态——主 PRD 显示已挂份数，SDD 行自身标注类型 */}
            <span data-t08884="sdd-state" data-state={(sddIndex[d.id] ?? []).length > 0 ? 'linked' : 'unlinked'}
              title={d.doc_kind === 'design'
                ? '本行是 SDD（方案设计文档）'
                : (sddIndex[d.id] ?? []).length > 0
                  ? `已关联 SDD：${(sddIndex[d.id] ?? []).map((s) => s.filename).join('、')}`
                  : '未关联 SDD，可通过右侧「加 SDD」上传方案设计文档'}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 'var(--fs-2xs)', padding: '1px 6px', borderRadius: 8, flex: 'none',
                border: `1px solid ${(sddIndex[d.id] ?? []).length > 0 || d.doc_kind === 'design' ? 'var(--accent)' : 'var(--border-strong)'}`,
                color: (sddIndex[d.id] ?? []).length > 0 || d.doc_kind === 'design' ? 'var(--accent)' : 'var(--text-muted)' }}>
              <FileType size={10} aria-hidden /> {d.doc_kind === 'design' ? 'SDD' : `SDD ${(sddIndex[d.id] ?? []).length}`}
            </span>
          </button>
          <span style={{ display: 'inline-flex', gap: 5 }}>
            {/* T06417：已导入 → 一键沙箱预览；未导入 → 直接上传（无需先展开详情） */}
            {d.has_demo ? (
              <button onClick={() => { void openDemo(d); }} disabled={demoLoadingId === d.id} className="tbtn-anim" title="预览该 PRD 关联的 HTML Demo（沙箱 iframe，不执行同源 API）" aria-label="预览 HTML Demo" aria-busy={demoLoadingId === d.id} style={{ ...opBtn, cursor: demoLoadingId === d.id ? 'wait' : 'pointer', opacity: demoLoadingId === d.id ? 0.7 : 1 }}>
                {demoLoadingId === d.id ? <Loader2 size={11} className="task-breathe" /> : <Eye size={11} />} {demoLoadingId === d.id ? '加载中' : 'Demo'}
              </button>
            ) : (
              <label className="tbtn-anim" title="上传 HTML Demo（.html/.htm，单文件，≤8MB）" aria-label="上传 HTML Demo"
                style={{ ...opBtn, cursor: demoBusyId === d.id ? 'wait' : 'pointer', opacity: demoBusyId === d.id ? 0.6 : 1 }}>
                {demoBusyId === d.id ? <Loader2 size={11} className="task-breathe" /> : <FileCode2 size={11} />} 加 Demo
                <WorkspaceFileInput accept=".html,.htm" workspacePath={workspacePath} onPickError={flash} disabled={demoBusyId === d.id}
                  onFiles={(files) => { const f = files[0]; if (f) void attachDemo(d, f); }} />
              </label>
            )}
            {/* T08884：「加 SDD」与「加 Demo」同排同款——上传方案设计文档并挂到本行主 PRD；已有 SDD 时先给查看入口 */}
            {d.doc_kind !== 'design' && (sddIndex[d.id] ?? []).length > 0 && (
              <button onClick={() => { const first = (sddIndex[d.id] ?? [])[0]; if (first) void openDoc(first.id); }} className="tbtn-anim"
                title={`查看已关联的 SDD：${(sddIndex[d.id] ?? []).map((s) => s.filename).join('、')}`} aria-label="查看已关联的 SDD" style={{ ...opBtn, color: 'var(--accent)', borderColor: 'var(--accent)' }}>
                <FileType size={11} /> SDD {(sddIndex[d.id] ?? []).length}
              </button>
            )}
            {d.doc_kind !== 'design' && (
              <label className="tbtn-anim" title="加 SDD — 上传方案设计文档（.md/.docx/.pdf/.xlsx/.html），解析正文后关联到本 PRD" aria-label="加 SDD"
                style={{ ...opBtn, cursor: sddBusyId === d.id ? 'wait' : 'pointer', opacity: sddBusyId === d.id ? 0.6 : 1 }}>
                {sddBusyId === d.id ? <Loader2 size={11} className="task-breathe" /> : <FileType size={11} />} 加 SDD
                <WorkspaceFileInput accept=".md,.markdown,.txt,.docx,.pdf,.xlsx,.csv,.html,.htm" workspacePath={workspacePath} onPickError={flash} disabled={sddBusyId === d.id}
                  onFiles={(files) => { const f = files[0]; if (f) void attachSdd(d, f); }} />
              </label>
            )}
            {/* T00824：跳转 AI 工作台导入入口——位于文档标题后、状态流转按钮前；T00907：带入该行文档，跳转后自动填充确认栏 */}
            {/* T09225：质保运维项目不提供「从 PRD 导入项目计划」入口 */}
            {projectType !== 'maintenance' && (
            <button onClick={() => goImportPrd(d.id)} className="tbtn-anim"
              title="从PRD导入项目计划 — 跳转 AI 工作台，AI 拆 WBS 并提取需求到需求跟踪矩阵与项目计划"
              aria-label="从PRD导入项目计划"
              style={{ ...opBtn, gap: 3 }}>
              <FileUp size={11} /> 从PRD导入项目计划
            </button>
            )}
            <button onClick={() => { void toggleStatus(d); }} className="tbtn-anim" title={d.status === 'confirmed' ? '转回草稿（PRD）' : '确认为确认版 PRD'} aria-label={d.status === 'confirmed' ? '把该文档转回草稿' : '把该文档确认为正式版'} style={opBtn}>
              {d.status === 'confirmed' ? <Undo2 size={11} /> : <Check size={11} />}
            </button>
            <button onClick={() => { void removeDoc(d); }} className="tbtn-anim" title="归档文档" aria-label="归档该 PRD 文档" style={{ ...opBtn, color: 'var(--danger)' }}><Trash2 size={11} /></button>
          </span>
        </div>
      ))}

      {/* 文档详情：查看（渲染）/ 编辑（Markdown 源码） */}
      {selectedId && (
        <div style={{ marginTop: 10, border: '1px solid var(--border-strong)', borderRadius: 8, padding: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 'var(--fs-s)' }}>{detail?.filename || selected?.filename}</strong>
            <span style={{ flex: 1 }} />
            {mode === 'view' && (
              <button onClick={startEdit} className="tbtn-anim" title="编辑 Markdown 原文" style={opBtn} disabled={!detail}><Pencil size={11} /> 编辑</button>
            )}
            {mode === 'edit' && (
              <>
                <button onClick={() => { void saveEdit(); }} className="tbtn-anim" title="保存（全量覆盖）" style={{ ...opBtn, borderColor: 'var(--accent)', color: 'var(--accent)' }} disabled={busy}>
                  {busy ? <Loader2 size={11} className="task-breathe" /> : <Check size={11} />} 保存
                </button>
                <button onClick={() => { setMode('view'); }} title="取消编辑" style={opBtn}>取消</button>
              </>
            )}
          </div>
          {/* T06417：Demo 详情条——已关联显示文件名/大小/更新时间 + 预览/替换/移除；未关联给出上传入口 */}
          {selected && (
            <div data-t06417="demo-detail" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8, padding: '6px 8px', borderRadius: 6, border: `1px dashed ${detail?.demo ? 'var(--success)' : 'var(--border-strong)'}`, background: 'var(--accent-weak, rgba(0,0,0,.02))' }}>
              <FileCode2 size={12} style={{ color: detail?.demo ? 'var(--success)' : 'var(--text-muted)' }} />
              {detail === null ? (
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>Demo 信息加载中…</span>
              ) : detail.demo ? (
                <>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--success)', fontWeight: 600 }}>HTML Demo 已关联</span>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text)' }}>{detail.demo.filename}</span>
                  <span style={{ fontSize: 'var(--fs-2xs)', color: 'var(--text-muted)' }}>
                    {Math.max(1, Math.round(detail.demo.size / 1024))}KB · {detail.demo.updatedAt.slice(0, 16).replace('T', ' ')}
                  </span>
                  <span style={{ flex: 1 }} />
                  <button onClick={() => { void openDemo(selected); }} disabled={demoLoadingId === selected.id} className="tbtn-anim" title="打开沙箱预览" aria-busy={demoLoadingId === selected.id} style={{ ...opBtn, cursor: demoLoadingId === selected.id ? 'wait' : 'pointer', opacity: demoLoadingId === selected.id ? 0.7 : 1 }}>
                    {demoLoadingId === selected.id ? <Loader2 size={11} className="task-breathe" /> : <Eye size={11} />} {demoLoadingId === selected.id ? '加载中' : '预览'}
                  </button>
                  <label className="tbtn-anim" title="替换为新的 HTML Demo" style={{ ...opBtn, cursor: demoBusyId === selected.id ? 'wait' : 'pointer', opacity: demoBusyId === selected.id ? 0.6 : 1 }}>
                    {demoBusyId === selected.id ? <Loader2 size={11} className="task-breathe" /> : <Upload size={11} />} 替换
                    <WorkspaceFileInput accept=".html,.htm" workspacePath={workspacePath} onPickError={flash} disabled={demoBusyId === selected.id}
                      onFiles={(files) => { const f = files[0]; if (f) void attachDemo(selected, f); }} />
                  </label>
                  <button onClick={() => { void removeDemo(selected); }} className="tbtn-anim" title="移除 Demo" style={{ ...opBtn, color: 'var(--danger)' }} disabled={demoBusyId === selected.id}><Trash2 size={11} /> 移除</button>
                </>
              ) : (
                <>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>未关联 HTML Demo——上传后可在本视图预览，并成为派生待办的视觉参考</span>
                  <span style={{ flex: 1 }} />
                  <label className="tbtn-anim" title="上传 HTML Demo（.html/.htm，单文件，≤8MB）" style={{ ...opBtn, cursor: demoBusyId === selected.id ? 'wait' : 'pointer', opacity: demoBusyId === selected.id ? 0.6 : 1 }}>
                    {demoBusyId === selected.id ? <Loader2 size={11} className="task-breathe" /> : <FileCode2 size={11} />} 上传 Demo
                    <WorkspaceFileInput accept=".html,.htm" workspacePath={workspacePath} onPickError={flash} disabled={demoBusyId === selected.id}
                      onFiles={(files) => { const f = files[0]; if (f) void attachDemo(selected, f); }} />
                  </label>
                </>
              )}
            </div>
          )}
          {/* T08884：SDD 详情条——已关联的方案设计文档可逐个查看/解除；主 PRD 自身不显示本行 */}
          {selected && selected.doc_kind !== 'design' && (
            <div data-t08884="sdd-detail" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8, padding: '6px 8px', borderRadius: 6, border: `1px dashed ${(sddIndex[selected.id] ?? []).length > 0 ? 'var(--accent)' : 'var(--border-strong)'}`, background: 'var(--accent-weak, rgba(0,0,0,.02))' }}>
              <FileType size={12} style={{ color: (sddIndex[selected.id] ?? []).length > 0 ? 'var(--accent)' : 'var(--text-muted)' }} />
              <span style={{ fontSize: 'var(--fs-xs)', color: (sddIndex[selected.id] ?? []).length > 0 ? 'var(--accent)' : 'var(--text-muted)', fontWeight: 600 }}>
                {(sddIndex[selected.id] ?? []).length > 0 ? `SDD 已关联 ${(sddIndex[selected.id] ?? []).length} 份` : '未关联 SDD'}
              </span>
              {(sddIndex[selected.id] ?? []).map((s) => (
                <span key={s.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-2xs)', border: '1px solid var(--border)', borderRadius: 6, padding: '1px 6px' }}>
                  <button type="button" onClick={() => { void openDoc(s.id); }} title={`查看 SDD 原文：${s.filename}`} style={{ border: 0, background: 'transparent', color: 'var(--text)', cursor: 'pointer', fontSize: 'var(--fs-2xs)', padding: 0, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.filename}
                  </button>
                  <button type="button" onClick={() => { void unlinkSdd(selected, s); }} disabled={sddBusyId === s.id} title="解除该 SDD 与主 PRD 的关联" aria-label="解除 SDD 关联" style={{ border: 0, background: 'transparent', color: 'var(--danger)', cursor: 'pointer', padding: 0 }}>
                    {sddBusyId === s.id ? <Loader2 size={10} className="task-breathe" /> : <X size={10} />}
                  </button>
                </span>
              ))}
              <span style={{ flex: 1 }} />
              <label className="tbtn-anim" title="加 SDD — 上传方案设计文档并关联到本 PRD" style={{ ...opBtn, cursor: sddBusyId === selected.id ? 'wait' : 'pointer', opacity: sddBusyId === selected.id ? 0.6 : 1 }}>
                {sddBusyId === selected.id ? <Loader2 size={11} className="task-breathe" /> : <FileType size={11} />} 加 SDD
                <WorkspaceFileInput accept=".md,.markdown,.txt,.docx,.pdf,.xlsx,.csv,.html,.htm" workspacePath={workspacePath} onPickError={flash} disabled={sddBusyId === selected.id}
                  onFiles={(files) => { const f = files[0]; if (f) void attachSdd(selected, f); }} />
              </label>
            </div>
          )}
          {mode === 'view' && (
            detail
              ? <MarkdownContent content={detail.content_md} style={{ fontSize: 'var(--fs-s)', maxHeight: 360, overflow: 'auto', padding: '2px 4px' }} />
              : (
                <div data-t06508="prd-detail-loading" aria-busy="true" style={{ display: 'grid', gap: 7, padding: '6px 4px 10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                    <Loader2 size={12} className="task-breathe" /> 正在加载 PRD 预览…
                  </div>
                  <div className="mt-skeleton" style={{ height: 13, width: '42%' }} />
                  <div className="mt-skeleton" style={{ height: 10, width: '94%' }} />
                  <div className="mt-skeleton" style={{ height: 10, width: '82%' }} />
                  <div className="mt-skeleton" style={{ height: 10, width: '88%' }} />
                  <div className="mt-skeleton" style={{ height: 10, width: '55%' }} />
                </div>
              )
          )}
          {mode === 'edit' && (
            <textarea value={editMd} onChange={(e) => setEditMd(e.target.value)} spellCheck={false}
              aria-label="编辑 PRD 原文（Markdown）"
              placeholder="Markdown 原文（# 标题 / - 列表 / **加粗** …）"
              style={{ width: '100%', minHeight: 260, fontSize: 'var(--fs-s)', lineHeight: 1.6, padding: 8, borderRadius: 6,
                border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)', resize: 'vertical', boxSizing: 'border-box' }} />
          )}
        </div>
      )}

      {/* 待确认问题区 */}
      <div style={{ marginTop: 10, border: '1px solid var(--border-strong)', borderRadius: 8, padding: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          {/* T02218：全选框——勾选/取消当前列表全部条目；部分选中显示 indeterminate */}
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', cursor: issues.length ? 'pointer' : 'default' }}
            title="全选 / 取消全选（作用于当前列表全部条目）">
            <input ref={headCbRef} type="checkbox" checked={allSelected} disabled={issues.length === 0}
              onChange={toggleAll} aria-label="全选待确认问题" style={{ accentColor: 'var(--accent)', cursor: issues.length ? 'pointer' : 'default', margin: 0 }} />
            <span>全选</span>
          </label>
          <strong style={{ fontSize: 'var(--fs-s)' }}>待确认问题</strong>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>确认后可把结论回写到对应 PRD</span>
          <span style={{ flex: 1 }} />
          <button onClick={() => { void addIssue(); }} className="tbtn-anim" title={selected ? '新增问题（挂到当前选中文档）' : '新增项目级问题（先选中文档可自动挂靠）'} aria-label="新增待确认问题" style={opBtn}>
            <Plus size={11} />
          </button>
        </div>
        {/* T02218：批量操作栏——有勾选才浮现；显示已选与可回写数量，按钮执行期间禁用并显示进度 */}
        {selIssues.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', marginBottom: 6, borderRadius: 6, border: '1px solid var(--accent)', background: 'var(--accent-weak, rgba(0,0,0,.04))', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 'var(--fs-s)' }}>已选 <strong>{selIssues.length}</strong> 条</span>
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>其中可回写 {eligibleWriteback} 条（需已确认且关联 PRD）</span>
            <span style={{ flex: 1 }} />
            <button onClick={() => { void batchWriteback(); }} disabled={!!batchBusy} className="tbtn-anim"
              title="批量回写 PRD — 把所选已确认问题的结论写入各自 PRD 文档；未确认/未关联条目计入失败明细"
              aria-label="批量回写 PRD" style={{ ...opBtn, opacity: batchBusy ? 0.6 : 1 }}>
              {batchBusy === 'writeback' ? <Loader2 size={11} className="task-breathe" /> : <SendToBack size={11} />} 批量回写 PRD
            </button>
            <button onClick={() => { void batchDelete(); }} disabled={!!batchBusy} className="tbtn-anim"
              title="批量删除 — 软删除所选条目（数据保留可在「设置 → 数据维护」恢复，操作写入日志）"
              aria-label="批量删除" style={{ ...opBtn, color: 'var(--danger)', opacity: batchBusy ? 0.6 : 1 }}>
              {batchBusy === 'delete' ? <Loader2 size={11} className="task-breathe" /> : <Trash2 size={11} />} 批量删除
            </button>
            <button onClick={() => setSelectedIds(new Set())} disabled={!!batchBusy} className="tbtn-anim"
              title="取消选择" aria-label="取消选择" style={opBtn}>取消选择</button>
          </div>
        )}
        {issues.length === 0 && <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)', padding: '4px 0' }}>暂无待确认问题。</div>}
        {issues.map((i) => {
          const docName = docs.find((d) => d.id === i.prd_id)?.filename ?? '';
          return (
            <div key={i.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '4px 2px', flexWrap: 'wrap', borderBottom: '1px dashed var(--border-weak, var(--border-strong))' }}>
              {/* T02218：行勾选框——批量操作的选择入口 */}
              <input type="checkbox" checked={selectedIds.has(i.id)} onChange={() => toggleIssue(i.id)}
                aria-label={`选择问题：${i.question.slice(0, 30)}`} title="勾选后可批量回写 / 批量删除"
                style={{ marginTop: 3, flex: 'none', accentColor: 'var(--accent)', cursor: 'pointer' }} />
              <span title={i.status === 'resolved' ? '已确认' : '待确认'}
                style={{ fontSize: 'var(--fs-2xs)', padding: '1px 6px', borderRadius: 8, flex: 'none', marginTop: 1,
                  border: `1px solid ${i.status === 'resolved' ? 'var(--success)' : 'var(--warning)'}`,
                  color: i.status === 'resolved' ? 'var(--success)' : 'var(--warning)' }}>
                {i.status === 'resolved' ? '已确认' : '待确认'}
              </span>
              {/* T00822：问题级别标签——对齐 AI 控制台生成面板的级别展示（阻塞/建议/提示/自定义） */}
              {i.level && <IssueLevelTag level={i.level} />}
              <span style={{ fontSize: 'var(--fs-s)', color: 'var(--text)', minWidth: 0, flex: '1 1 260px' }}>
                {i.question}
                {/* T00817：AI 建议字段——展示 AI 为该问题生成的建议选项，辅助决策 */}
                {i.suggestion && (
                  <span style={{ display: 'block', fontSize: 'var(--fs-xs)', color: 'var(--accent)', marginTop: 2, whiteSpace: 'pre-line' }}>AI建议：{i.suggestion}</span>
                )}
                {i.status === 'resolved' && i.answer && (
                  <span style={{ display: 'block', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 2 }}>结论：{i.answer}</span>
                )}
              </span>
              {docName && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 'var(--fs-2xs)', color: 'var(--text-muted)', flex: 'none' }} title="问题挂靠的 PRD 文档"><FileText size={10} aria-hidden /> {docName}</span>}
              <span style={{ display: 'inline-flex', gap: 5, flex: 'none' }}>
                <button onClick={() => { void editIssue(i); }} className="tbtn-anim" title="编辑问题" aria-label="编辑该问题" style={opBtn}><Pencil size={11} /></button>
                {i.status === 'open'
                  ? <button onClick={() => { void resolveIssue(i); }} className="tbtn-anim" title="填写结论并确认" aria-label="填写结论并确认该问题" style={opBtn}><Check size={11} /></button>
                  : <>
                      {i.prd_id && <button onClick={() => { void writeback(i); }} className="tbtn-anim" title="把结论回写 PRD" aria-label="把结论回写 PRD" style={opBtn}><SendToBack size={11} /></button>}
                      <button onClick={() => { void reopenIssue(i); }} className="tbtn-anim" title="重开（转回待确认）" aria-label="重开该问题（转回待确认）" style={opBtn}><Undo2 size={11} /></button>
                    </>}
                <button onClick={() => { void removeIssue(i); }} className="tbtn-anim" title="删除问题" aria-label="删除该问题" style={{ ...opBtn, color: 'var(--danger)' }}><Trash2 size={11} /></button>
              </span>
            </div>
          );
        })}
        {/* T02218：最近一次批量操作的结果反馈——成功/失败计数 + 可展开的失败明细 */}
        {batchResult && (
          <div style={{ marginTop: 8, border: '1px solid var(--border-strong)', borderRadius: 6, padding: '6px 10px', fontSize: 'var(--fs-s)' }}
            data-t02218="batch-result">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>{batchResult.kind === 'writeback' ? '批量回写' : '批量删除'}完成：成功<strong style={{ color: 'var(--success)' }}> {batchResult.ok} </strong>条，失败<strong style={{ color: batchResult.failed.length ? 'var(--danger)' : 'var(--text-muted)' }}> {batchResult.failed.length} </strong>条</span>
              {batchResult.failed.length === 0 && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>全部处理成功</span>}
              <span style={{ flex: 1 }} />
              <button onClick={() => setBatchResult(null)} className="tbtn-anim" title="关闭结果" aria-label="关闭批量结果" style={{ ...opBtn, padding: '1px 5px' }}><X size={11} /></button>
            </div>
            {batchResult.failed.length > 0 && (
              <details style={{ marginTop: 4 }}>
                <summary style={{ cursor: 'pointer', fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>展开失败明细（{batchResult.failed.length} 条）</summary>
                {batchResult.failed.map((f) => (
                  <div key={f.id} style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 2 }}>
                    「{f.question ? f.question.slice(0, 40) : f.id.slice(0, 8)}」— {f.reason}
                  </div>
                ))}
              </details>
            )}
          </div>
        )}
      </div>

      {/* T06417：Demo 预览层——srcDoc + sandbox（allow-scripts 但不给 allow-same-origin），
          脚本可演示交互，但无法以 MTask 同源身份读 localStorage / 调 API
          T06508：点击后立即开层显示读取骨架；iframe 首帧用骨架 + 淡入，读取/首帧超时均可重试 */}
      {demoOpen && (
        <div data-t06417="demo-preview" role="dialog" aria-modal="true" aria-label="HTML Demo 预览"
          style={{ position: 'fixed', inset: 0, zIndex: 9500, background: 'rgba(0,0,0,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ width: 'min(1180px, 96vw)', height: 'min(820px, 92vh)', display: 'flex', flexDirection: 'column', background: 'var(--card-bg)', borderRadius: 10, border: '1px solid var(--border-strong)', overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid var(--border-strong)' }}>
              <FileCode2 size={14} style={{ color: 'var(--success)' }} />
              <strong style={{ fontSize: 'var(--fs-s)' }}>HTML Demo 预览</strong>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{demoFilename}</span>
              <span style={{ flex: 1 }} />
              <button onClick={openDemoWindow} className="tbtn-anim" title="在新窗口打开同一份 Demo" style={opBtn}>新窗口</button>
              <button onClick={closeDemo} className="tbtn-anim" title="关闭预览" aria-label="关闭 Demo 预览" style={opBtn}><X size={12} /></button>
            </div>
            <div data-t06508="demo-frame-wrap" style={{ position: 'relative', flex: 1, minHeight: 0, background: '#fff', overflow: 'hidden' }}>
              {demoPreview && (
                <iframe key={`${demoPreview.url}-${demoReloadKey}`} title="HTML Demo 预览" sandbox="allow-scripts allow-forms allow-modals allow-popups"
                  srcDoc={demoPreview.html}
                  onLoad={() => { setDemoFrameReady(true); setDemoFrameError(''); }}
                  style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none', background: '#fff', opacity: demoFrameReady ? 1 : 0, transition: 'opacity .28s ease' }} />
              )}
              {(!demoPreview || !demoFrameReady) && (
                <div data-t06508={demoOverlayError ? (demoFrameError ? 'demo-frame-error' : 'demo-fetch-error') : (demoPreview ? 'demo-frame-loading' : 'demo-fetch-loading')} aria-busy={!demoOverlayError}
                  style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, background: 'var(--card-bg)' }}>
                  {demoOverlayError ? (
                    <>
                      <AlertTriangle size={22} style={{ color: 'var(--warning)' }} />
                      <strong style={{ fontSize: 'var(--fs-s)', color: 'var(--text)' }}>{demoFrameError ? 'Demo 预览加载超时' : 'Demo 读取失败'}</strong>
                      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', textAlign: 'center', maxWidth: 520 }}>{demoOverlayError}</span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button onClick={demoRetry} className="tbtn-anim" style={{ ...opBtn, gap: 4 }}><RefreshCw size={12} /> 重试</button>
                        <button onClick={openDemoWindow} className="tbtn-anim" style={{ ...opBtn, gap: 4 }}>新窗口打开</button>
                        <button onClick={closeDemo} className="tbtn-anim" style={{ ...opBtn, gap: 4 }}>关闭</button>
                      </div>
                    </>
                  ) : (
                    <>
                      <Loader2 size={20} className="task-breathe" style={{ color: 'var(--accent)' }} />
                      <strong style={{ fontSize: 'var(--fs-s)', color: 'var(--text)' }}>{demoPreview ? '正在准备 Demo 预览…' : '正在读取 Demo 文件…'}</strong>
                      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                        {demoPreview ? '首次打开可能需要几秒，内容就绪后会平滑淡入' : '正在从服务端读取 HTML，读取完成后会自动打开安全预览'}
                      </span>
                      <div style={{ width: 'min(520px, 78vw)', display: 'grid', gap: 8, marginTop: 6 }}>
                        <div className="mt-skeleton" style={{ height: 12, width: '38%' }} />
                        <div className="mt-skeleton" style={{ height: 10, width: '92%' }} />
                        <div className="mt-skeleton" style={{ height: 10, width: '76%' }} />
                        <div className="mt-skeleton" style={{ height: 10, width: '84%' }} />
                        <div className="mt-skeleton" style={{ height: 10, width: '48%' }} />
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
            <div style={{ padding: '5px 12px', borderTop: '1px solid var(--border-strong)', fontSize: 'var(--fs-2xs)', color: 'var(--text-muted)' }}>
              沙箱预览：脚本可运行，但 Demo 与 MTask 不同源，无法读取登录态或调用管理 API。
            </div>
          </div>
        </div>
      )}

      {notice && <output className="flash-toast">{notice}</output>}
    </div>
  );
}
