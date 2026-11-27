import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FILE_INPUT_SR_ONLY } from '../ui/fileInput'; // T01674：file input 视觉隐藏但保留键盘焦点
import { api, type MergeLog } from '../api/client';
import { askConfirm, askInput } from '../ui/dialogs';
import { Database, Download, FileUp, Pencil, Plus, RefreshCw, Search, Table2, Trash2, X } from 'lucide-react';
import { SettingsHelpIcon } from '../ui/settingsHelp'; // T06019：子页说明文字改为语义图标

/**
 * 数据库维护 Tab（设置 > 数据维护，位于「数据迁移」右侧）。
 * 参考 17_xianyu DatabaseAdmin 页面实现的等效功能：业务表在线 CRUD +
 * 分页检索 + CSV/JSON 导入导出 + 表结构查看；危险操作需输入确认码。
 * 样式与设置页其余 Tab 一致：无 UI 库，CSS 变量适配主题。
 */

const CONFIRM_TOKEN = 'CONFIRM_DELETE';
const PAGE_SIZE = 50;

interface DbTableInfo {
  name: string;
  label: string;
  rows: number;
}

interface DbColumn {
  name: string;
  type: string;
  primary_key: boolean;
  nullable: boolean;
  default: string | null;
}

/** 表名 → 中文显示名（与后端 DbAdminService.TABLE_LABELS 一致） */
const TABLE_LABELS: Record<string, string> = {
  projects: '项目',
  tasks: '任务',
  task_categories: '任务分类',
  task_images: '任务图片',
  ai_tools: 'AI 工具',
  queues: '队列',
  queue_jobs: '队列作业',
  prompt_categories: '提示词分类',
  prompts: '提示词',
  app_settings: '应用设置',
};

type CellValue = string | number | boolean | null;

/** 单元格文本化：对象 JSON 化，其余 String()（NULL 由调用方单独处理） */
function formatCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'string') return v;
  return String(v); // NOSONAR - 前置 typeof 已排除 object 分支，此处仅剩 number/boolean 等基本类型
}

/** 按列类型推断表单控件类型（编辑/新增弹窗用）；BLOB 只读展示，不允许文本回写覆盖二进制 */
function inferFormType(colType: string): 'number' | 'checkbox' | 'textarea' | 'text' | 'blob' {
  const t = colType.toUpperCase();
  if (t.includes('BLOB')) return 'blob';
  if (t.includes('INT') || t.includes('REAL') || t.includes('FLOA') || t.includes('DOUB') || t.includes('NUMERIC')) return 'number';
  if (t.includes('BOOL')) return 'checkbox';
  if (t.includes('TEXT') || t.includes('JSON') || t.includes('CLOB')) return 'textarea';
  return 'text';
}

/** 去掉可能存在 UTF-8 BOM 的首字符 */
function stripBom(text: string): string {
  return text.codePointAt(0) === 0xfeff ? text.slice(1) : text;
}

/** 字段内的转义双引号（连续的 "" 且处于引号段内） */
function isEscapedQuote(text: string, i: number, inQuote: boolean): boolean {
  return inQuote && text[i + 1] === '"';
}

/** 行分隔符判定：CR/LF 且不在引号段内 */
function isRowBreak(ch: string, inQuote: boolean): boolean {
  return (ch === '\n' || ch === '\r') && !inQuote;
}

/** 行分隔为 CRLF 时跳过紧随的 \n，返回下一个游标位置 */
function afterRowBreak(text: string, i: number, ch: string): number {
  return ch === '\r' && text[i + 1] === '\n' ? i + 1 : i;
}

/** 简易 CSV 解析：支持双引号转义与 CRLF；首行表头，返回 [表头, ...行] */
function parseCSV(text: string): string[][] {
  const src = stripBom(text);
  const rows: string[][] = [];
  let cur: string[] = [];
  let val = '';
  let inQuote = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      if (isEscapedQuote(src, i, inQuote)) { val += '"'; i++; }
      else inQuote = !inQuote;
    } else if (ch === ',' && !inQuote) {
      cur.push(val); val = '';
    } else if (isRowBreak(ch, inQuote)) {
      i = afterRowBreak(src, i, ch);
      cur.push(val); val = '';
      rows.push(cur); cur = [];
    } else val += ch;
    i++;
  }
  if (val !== '' || cur.length > 0) { cur.push(val); rows.push(cur); }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ''));
}

/** 行数组 → CSV 文本（首行表头；值含逗号/引号/换行时加引号转义） */
function toCSV(headers: string[], rows: Record<string, unknown>[]): string {
  const esc = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
  const lines = [headers.join(',')];
  for (const r of rows) lines.push(headers.map((h) => esc(formatCell(r[h]))).join(','));
  return lines.join('\n');
}

/** 触发浏览器下载 */
function download(name: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // 立即 revoke 会让部分 Chromium/Electron 版本取消尚未开始的下载；延迟释放覆盖点击后的读取窗口。
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const btnStyle = (primary = false, danger = false): React.CSSProperties => {
  let color = 'var(--text)';
  if (danger) color = 'var(--danger)';
  else if (primary) color = 'var(--accent-text)';
  return {
    fontSize: 'var(--fs-m)', padding: '5px 12px', borderRadius: 6, cursor: 'pointer',
    display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap',
    background: primary ? 'var(--accent)' : 'var(--card-bg)',
    color,
    border: primary ? 'none' : '1px solid var(--border-strong)',
  };
};

export function DbAdminTab() {
  const [tables, setTables] = useState<DbTableInfo[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [columns, setColumns] = useState<DbColumn[]>([]);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [orderBy, setOrderBy] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [ioBusy, setIoBusy] = useState<'export-csv' | 'export-json' | 'import' | ''>('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ mode: 'create' | 'update'; row?: Record<string, unknown> } | null>(null);
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: 'success' | 'error' | 'info' } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flash = (msg: string, tone: 'success' | 'error' | 'info' = 'success') => {
    // 旧提示的 4s 定时器必须清掉：否则连续操作时，上一条提示的定时器会把新提示提前清空（错误提示尤其明显）。
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice({ text: msg, tone });
    noticeTimer.current = setTimeout(() => setNotice(null), 4000);
  };
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  // T01061-FR5.1：数据库自动备份/恢复（BackupService online backup，不停机）
  const [backups, setBackups] = useState<Array<{ name: string; size: number; mtime: string }>>([]);
  const [backupsLoading, setBackupsLoading] = useState(true);
  const [lastBackup, setLastBackup] = useState('加载中…');
  const [lastError, setLastError] = useState('');
  const [bkBusy, setBkBusy] = useState('');
  const describeLastRun = (lr: { file: string; at: string; reason: string } | null): string => {
    if (!lr) return '暂无';
    const mode = lr.reason === 'manual' ? '手动' : lr.reason === 'history' ? '历史快照' : '自动';
    return `${lr.file}（${mode}，${lr.at.slice(0, 19).replace('T', ' ')}）`;
  };
  const loadBackups = useCallback(async () => {
    setBackupsLoading(true);
    try {
      const d = await api.get<{ backups: Array<{ name: string; size: number; mtime: string }>; status: { lastRun: { file: string; at: string; reason: string } | null; lastError: string | null } }>('/backups');
      setBackups(d.backups);
      setLastBackup(describeLastRun(d.status.lastRun));
      setLastError(d.status.lastError ?? '');
    } catch (e) {
      // 加载失败不能显示「暂无」误导为没有备份；明确区分失败态，保留 lastError 供排障。
      setLastBackup('加载失败');
      setLastError(e instanceof Error ? e.message : String(e));
      flash(`备份列表加载失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBackupsLoading(false);
    }
  }, []);
  useEffect(() => { void loadBackups(); }, [loadBackups]);

  // T01115：AI 合并审计（只读）——入参摘要、出参全文、耗时与 Token
  const [mergeLogs, setMergeLogs] = useState<MergeLog[]>([]);
  const [mergeLogsLoading, setMergeLogsLoading] = useState(true);
  const loadMergeLogs = useCallback(async () => {
    setMergeLogsLoading(true);
    try {
      setMergeLogs(await api.get<MergeLog[]>('/merge/logs?limit=50'));
    } catch (e) {
      flash(`合并记录加载失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setMergeLogsLoading(false);
    }
  }, []);
  useEffect(() => { void loadMergeLogs(); }, [loadMergeLogs]);
  async function backupNow() {
    setBkBusy('now');
    try {
      const d = await api.post<{ backups: typeof backups; status: { lastRun: { file: string; at: string; reason: string } | null } }>('/backups/now', {});
      setBackups(d.backups); setLastBackup(describeLastRun(d.status.lastRun));
      flash('备份完成（online 备份，无需停机）');
    } catch (e) {
      flash(`备份失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBkBusy(''); }
  }
  async function restoreBackup(name: string) {
    if (bkBusy) return;
    if (!(await askConfirm(`从快照「${name}」恢复整个数据库？\n\n恢复前会先自动备份当前状态；恢复将覆盖当前全部数据。`))) return;
    setBkBusy(name);
    try {
      const d = await api.post<{ message: string }>('/backups/restore', { name });
      flash(d.message);
      await reloadAfterRestore();
    } catch (e) {
      flash(`恢复失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBkBusy(''); }
  }
  /** T05791：删除指定备份快照——二次确认（本页危险操作统一 CONFIRM_DELETE 确认码），成功后同步列表与最近状态 */
  async function deleteBackupFile(name: string) {
    if (bkBusy) return;
    const ok = await confirmDanger(`确认删除备份快照「${name}」？`, '物理备份文件将被永久删除、不可恢复；数据库当前数据不受影响。');
    if (!ok) return;
    const busyKey = `del:${name}`;
    setBkBusy(busyKey);
    try {
      const d = await api.del<{ ok: boolean; deleted: string; backups: typeof backups; status: { lastRun: { file: string; at: string; reason: string } | null; lastError: string | null } }>(
        `/backups/${encodeURIComponent(name)}`, { confirm: CONFIRM_TOKEN },
      );
      setBackups(d.backups);
      setLastBackup(describeLastRun(d.status.lastRun));
      setLastError(d.status.lastError ?? '');
      flash(`已删除备份「${name}」`);
    } catch (e) {
      flash(`删除备份失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { setBkBusy(''); }
  }

  // T01064 后续：task_events 保留期（默认 90 天，0 = 不清理）+ 手动立即清理
  const [retDays, setRetDays] = useState('');
  const [retTotal, setRetTotal] = useState(0);
  const loadRetention = useCallback(async () => {
    try {
      const d = await api.get<{ days: number; total: number }>('/events/retention');
      setRetDays(String(d.days));
      setRetTotal(d.total);
    } catch { /* 加载失败不打断页面 */ }
  }, []);
  useEffect(() => { void loadRetention(); }, [loadRetention]);
  async function saveRetention() {
    const n = Number(retDays);
    if (!Number.isFinite(n) || !Number.isInteger(n)) { flash('保留天数必须为整数（0 = 不清理）', 'error'); return; }
    if (n < 0 || n > 3650) { flash('保留天数范围为 0–3650 天（0 = 不清理）', 'error'); return; }
    try {
      const d = await api.put<{ days: number; total: number }>('/events/retention', { days: n });
      setRetDays(String(d.days)); setRetTotal(d.total);
      flash(d.days > 0 ? `事件保留期已设为 ${d.days} 天（每日自动清理一次）` : '事件保留期已关闭（保留全部事件）');
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), 'error');
    }
  }
  async function purgeEvents() {
    const days = Number(retDays);
    if (!Number.isFinite(days) || !Number.isInteger(days) || days <= 0 || days > 3650) { flash('保留天数为 0（不清理）或超出 0–3650 时无需手动清理', 'error'); return; }
    if (!(await askConfirm(`立即清理 ${days} 天前的任务事件？\n\n当前共 ${retTotal} 条事件，过期部分将被永久删除（不可恢复）。`))) return;
    try {
      const d = await api.post<{ deleted: number; total: number }>('/events/purge', {});
      setRetTotal(d.total);
      flash(d.deleted > 0 ? `已清理 ${d.deleted} 条过期事件，剩余 ${d.total} 条` : '没有过期事件需要清理');
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  const pkCol = useMemo(() => columns.find((c) => c.primary_key)?.name ?? 'id', [columns]);

  const loadTables = useCallback(async (keepActive = true) => {
    try {
      const list = await api.get<DbTableInfo[]>('/dbadmin/tables');
      setTables(list);
      setActive((prev) => (keepActive && prev && list.some((t) => t.name === prev) ? prev : list[0]?.name ?? null));
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), 'error');
    }
  }, []);

  const loadRows = useCallback(async () => {
    if (!active) return;
    setLoading(true);
    setSelected(new Set());
    try {
      const r = await api.get<{ rows: Record<string, unknown>[]; total: number }>(
        `/dbadmin/tables/${active}/rows?limit=${PAGE_SIZE}&offset=${(page - 1) * PAGE_SIZE}` +
        `&search=${encodeURIComponent(search)}` + (orderBy ? `&order_by=${encodeURIComponent(orderBy)}` : ''),
      );
      setRows(r.rows);
      setTotal(r.total);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setLoading(false);
    }
  }, [active, page, search, orderBy]);

  /** 恢复快照后当前库内容已变化：重新拉备份状态、表清单与当前页行，避免继续展示旧数据 */
  async function reloadAfterRestore() {
    await loadBackups();
    await loadTables();
    await loadRows();
  }

  // 切表：重置分页/搜索/排序；结构 + 数据一起加载
  useEffect(() => {
    if (!active) return;
    setPage(1); setSearch(''); setOrderBy(undefined);
    api.get<DbColumn[]>(`/dbadmin/tables/${active}/schema`).then(setColumns).catch((e) => flash(e instanceof Error ? e.message : String(e)));
  }, [active]);

  useEffect(() => { void loadRows(); }, [loadRows]);
  useEffect(() => { void loadTables(false); }, [loadTables]);

  /** 危险操作确认：必须输入 CONFIRM_DELETE；前端校验 + 后端 403 复核，避免「只提示不校验」 */
  async function confirmDanger(title: string, detail: string): Promise<boolean> {
    const code = await askInput({
      title,
      description: `${detail}\n\n请输入确认码 ${CONFIRM_TOKEN} 以继续（区分大小写）。`,
      placeholder: CONFIRM_TOKEN,
      okText: '确认执行',
    });
    if (code === null) return false;
    if (code.trim() !== CONFIRM_TOKEN) {
      flash('确认码不正确，操作已取消', 'error');
      return false;
    }
    return true;
  }

  async function handleDelete(pkValue: string) {
    if (!active) return;
    const ok = await confirmDanger(`确认删除表 ${active} 的一行记录？`, `主键：${pkValue}。此操作不可恢复。`);
    if (!ok) return;
    try {
      await api.del(`/dbadmin/tables/${active}/rows/${encodeURIComponent(pkValue)}`, { confirm: CONFIRM_TOKEN });
      flash('已删除');
      await Promise.all([loadRows(), loadTables()]);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), 'error');
    }
  }

  async function handleBatchDelete() {
    if (!active || selected.size === 0) return;
    const ok = await confirmDanger(`确认批量删除 ${selected.size} 行？`, `表 ${active} 中选中的记录将全部删除，此操作不可恢复。`);
    if (!ok) return;
    try {
      const r = await api.post<{ affected: number; requested: number }>(`/dbadmin/tables/${active}/batch-delete`, { pks: [...selected], confirm: CONFIRM_TOKEN });
      flash(`已删除 ${r.affected}/${r.requested} 行`);
      await Promise.all([loadRows(), loadTables()]);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), 'error');
    }
  }

  async function handleExport(format: 'csv' | 'json') {
    if (!active || ioBusy) return;
    setIoBusy(format === 'csv' ? 'export-csv' : 'export-json');
    try {
      const data = await api.get<Record<string, unknown>[]>(`/dbadmin/tables/${active}/export`);
      const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '').replaceAll('T', '');
      if (format === 'json') {
        download(`${active}_${stamp}.json`, JSON.stringify(data, null, 2), 'application/json');
      } else {
        const headers = data.length > 0 ? Object.keys(data[0]) : columns.map((c) => c.name);
        download(`${active}_${stamp}.csv`, '\ufeff' + toCSV(headers, data), 'text/csv;charset=utf-8');
      }
      flash(`导出成功（${data.length} 行）`);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setIoBusy('');
    }
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!active || !file) return;
    setIoBusy('import');
    try {
      const text = await file.text();
      let data: Record<string, unknown>[];
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(text) as unknown;
        if (!Array.isArray(parsed) || parsed.length === 0) { flash('JSON 必须是非空对象数组', 'error'); return; }
        data = parsed as Record<string, unknown>[];
      } else {
        const all = parseCSV(text);
        if (all.length < 2) { flash('CSV 至少需要表头 + 1 行数据', 'error'); return; }
        const headers = all[0];
        data = all.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])));
      }
      const ok = await askConfirm(`将向表「${active}」导入 ${data.length} 行（单行失败自动跳过）。确认继续？`);
      if (!ok) return;
      const r = await api.post<{ inserted: number; skipped: number; errors: string[] }>(`/dbadmin/tables/${active}/import`, { rows: data });
      const errHint = r.errors.length ? `；首条错误：${r.errors[0]}` : '';
      flash(`导入完成：${r.inserted} 成功，${r.skipped} 跳过${errHint}`, r.inserted > 0 ? 'success' : 'error');
      await Promise.all([loadRows(), loadTables()]);
    } catch (err) {
      flash(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setIoBusy('');
    }
  }

  const inputStyle: React.CSSProperties = {
    fontSize: 'var(--fs-m)', padding: '5px 10px', border: '1px solid var(--border-strong)',
    borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)',
  };

  return (
    <div className="dbadmin-page" data-dbadmin-page>
      <div style={{ marginBottom: 12 }}>
        <SettingsHelpIcon
          icon={Database}
          label="数据库维护"
          ariaDescription={`业务表在线增删改查。删除操作需确认码 ${CONFIRM_TOKEN}；建议先「导出」备份再修改。`}
          description={<>业务表在线增删改查。删除操作需确认码 <b>{CONFIRM_TOKEN}</b>；建议先「导出」备份再修改。</>}
        />
      </div>

      {/* T01061-FR5.1：自动备份/恢复区——每日自动备份（保留 14 份），手动备份/恢复不停机 */}
      <div style={{ border: '1px solid var(--accent)', borderRadius: 8, padding: 12, marginBottom: 16, background: 'var(--accent-soft)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 'var(--fs-l)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Database size={14} /> 自动备份
          </div>
          <span style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>每日自动备份一次，保留最近 14 份；最近：{lastBackup}{lastError && <span style={{ color: 'var(--danger)' }}>　⚠ 最近失败：{lastError}</span>}</span>
          <span style={{ flex: 1 }} />
          <button onClick={() => void backupNow()} disabled={bkBusy === 'now'} title="立即备份 — online 备份，无需停机"
            style={{ fontSize: 'var(--fs-m)', padding: '5px 12px', background: 'var(--accent)', color: 'var(--accent-text)', border: 'none', borderRadius: 6, cursor: bkBusy === 'now' ? 'wait' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {bkBusy === 'now' ? '备份中…' : '立即备份'}
          </button>
        </div>
        {backups.length > 0 ? (
          <div className="dbadmin-backup-list" style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }} data-backup-count={backups.length}>
            {backups.map((b) => (
              <div key={b.name} className="dbadmin-backup-row" data-backup-name={b.name} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 'var(--fs-m)', minHeight: 32 }}>
                <span style={{ color: 'var(--text)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b.name}>{b.name}</span>
                <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{(b.size / 1048576).toFixed(1)} MB</span>
                <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{b.mtime.slice(0, 19).replace('T', ' ')}</span>
                <button onClick={() => void restoreBackup(b.name)} disabled={bkBusy !== ''} aria-label={`从快照 ${b.name} 恢复数据库`} aria-busy={bkBusy === b.name}
                  title="从该快照恢复整个数据库 — 恢复前会先自动备份当前状态"
                  style={{ fontSize: 'var(--fs-xs)', padding: '6px 8px', minHeight: 32, border: '1px solid var(--border-strong)', borderRadius: 5, background: 'var(--card-bg)', color: 'var(--danger)', cursor: bkBusy ? 'wait' : 'pointer', whiteSpace: 'nowrap' }}>
                  {bkBusy === b.name ? '恢复中…' : '恢复'}
                </button>
                {/* T05791：删除指定备份快照——二次确认（CONFIRM_DELETE），物理文件移除且不影响当前库 */}
                <button onClick={() => void deleteBackupFile(b.name)} disabled={bkBusy !== ''} aria-label={`删除快照 ${b.name}`} aria-busy={bkBusy === `del:${b.name}`}
                  title="删除该备份快照 — 物理删除备份文件，需确认码；当前数据库不受影响"
                  style={{ fontSize: 'var(--fs-xs)', padding: '6px 8px', minHeight: 32, border: '1px solid var(--border-strong)', borderRadius: 5, background: 'var(--card-bg)', color: 'var(--text-secondary)', cursor: bkBusy ? 'wait' : 'pointer', whiteSpace: 'nowrap' }}>
                  {bkBusy === `del:${b.name}` ? '删除中…' : '删除'}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ marginTop: 8, fontSize: 'var(--fs-m)', color: backupsLoading ? 'var(--text-muted)' : 'var(--text-secondary)' }} data-backup-empty>
            {backupsLoading ? '备份列表加载中…' : '暂无备份快照'}
          </div>
        )}
      </div>

      {/* T01064 后续：task_events 保留期——事件流长期增长，默认保留 90 天，每日自动清理一次 */}
      <div style={{ border: '1px solid var(--border-strong)', borderRadius: 8, padding: 12, marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 'var(--fs-l)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Trash2 size={14} /> 事件保留期
          </div>
          <span style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
            任务事件（通知中心/时间线数据源）当前共 {retTotal} 条
          </span>
          <span style={{ flex: 1 }} />
          <label style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }} htmlFor="db-event-retention">保留</label>
          <input id="db-event-retention" value={retDays} onChange={(e) => setRetDays(e.target.value)}
            title="保留天数 — 0 表示不清理（保留全部事件）"
            style={{ width: 64, fontSize: 'var(--fs-m)', padding: '4px 6px', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)' }} />
          <span style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>天</span>
          <button onClick={() => void saveRetention()} title="保存保留期 — 即时生效，无需重启"
            style={{ fontSize: 'var(--fs-m)', padding: '5px 12px', background: 'var(--accent)', color: 'var(--accent-text)', border: 'none', borderRadius: 6, cursor: 'pointer' }}>
            保存
          </button>
          <button onClick={() => void purgeEvents()} title="立即清理过期事件 — 跳过每日节流，过期部分永久删除"
            style={{ fontSize: 'var(--fs-m)', padding: '5px 12px', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)', cursor: 'pointer' }}>
            立即清理
          </button>
        </div>
      </div>

      {/* T01115：AI 合并审计（P2 只读）——看最近 50 次合并的入参摘要、出参全文、耗时与 Token */}
      <div style={{ border: '1px solid var(--border-strong)', borderRadius: 8, padding: 12, marginBottom: 16 }} data-merge-logs>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 'var(--fs-l)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Table2 size={14} /> AI 合并记录
          </div>
          <span style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
            最近 {mergeLogs.length} 条 · 任务 / 通用需求 / 提示词三模块共用审计
          </span>
          <span style={{ flex: 1 }} />
          <button onClick={() => void loadMergeLogs()} disabled={mergeLogsLoading} title="刷新合并记录" aria-label="刷新 AI 合并记录"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-m)', padding: '5px 10px', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)', cursor: mergeLogsLoading ? 'wait' : 'pointer' }}>
            <RefreshCw size={13} /> {mergeLogsLoading ? '加载中…' : '刷新'}
          </button>
        </div>
        {!mergeLogsLoading && mergeLogs.length === 0 && (
          <p style={{ margin: '8px 0 0', fontSize: 'var(--fs-m)', color: 'var(--text-muted)' }}>暂无 AI 合并记录。完成一次合并后，这里会留下审计行。</p>
        )}
        {mergeLogs.length > 0 && (
          <div style={{ marginTop: 8, maxHeight: 360, overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-s)' }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--text-muted)' }}>
                  <th style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>时间</th>
                  <th style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>模块</th>
                  <th style={{ padding: '4px 6px' }}>标题 / 入参摘要</th>
                  <th style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>状态</th>
                  <th style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>耗时</th>
                  <th style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>Tokens</th>
                  <th style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>产物</th>
                </tr>
              </thead>
              <tbody>
                {mergeLogs.map((l) => (
                  <tr key={l.id} style={{ borderTop: '1px solid var(--border)', verticalAlign: 'top' }}>
                    <td style={{ padding: '5px 6px', whiteSpace: 'nowrap' }}>{l.created_at.slice(0, 19).replace('T', ' ')}</td>
                    <td style={{ padding: '5px 6px', whiteSpace: 'nowrap' }}>{l.module === 'task' ? '任务' : l.module === 'req' ? '通用需求' : '提示词'}</td>
                    <td style={{ padding: '5px 6px' }}>
                      <div style={{ fontWeight: 600 }}>{l.title || '（未生成）'}</div>
                      <div style={{ color: 'var(--text-muted)' }} title={l.input_digest}>{l.input_digest}</div>
                      {l.content && (
                        <details style={{ marginTop: 2 }}>
                          <summary style={{ cursor: 'pointer', color: 'var(--accent)' }}>出参全文</summary>
                          <pre style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 180, overflow: 'auto', fontFamily: 'inherit', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>{l.content}</pre>
                        </details>
                      )}
                    </td>
                    <td style={{ padding: '5px 6px', whiteSpace: 'nowrap', color: l.status === 'applied' ? 'var(--success, var(--accent))' : 'var(--text-muted)' }}>{l.status === 'applied' ? '已落库' : '待确认'}</td>
                    <td style={{ padding: '5px 6px', whiteSpace: 'nowrap' }}>{(l.duration_ms / 1000).toFixed(1)}s</td>
                    <td style={{ padding: '5px 6px', whiteSpace: 'nowrap' }}>{l.tokens.toLocaleString()}</td>
                    <td style={{ padding: '5px 6px', whiteSpace: 'nowrap' }}>{l.new_task_no || l.new_record_id || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="dbadmin-layout" style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        {/* 左侧表清单 */}
        <div className="dbadmin-sidebar" style={{ width: 190, flexShrink: 0, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--card-bg)', overflow: 'hidden' }}>
          <div style={{ padding: '10px 12px', fontWeight: 600, borderBottom: '1px solid var(--border)', fontSize: 'var(--fs-m)' }}>业务表</div>
          {tables.map((t) => (
            <button
              key={t.name}
              onClick={() => setActive(t.name)}
              style={{
                display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px', cursor: 'pointer',
                background: active === t.name ? 'var(--accent)' : 'transparent',
                color: active === t.name ? 'var(--accent-text)' : 'var(--text)',
                border: 'none', borderBottom: '1px solid var(--border)',
              }}
            >
              <div style={{ fontSize: 'var(--fs-m)', fontWeight: active === t.name ? 600 : 400 }}>{t.label}</div>
              <div style={{ fontSize: 'var(--fs-xs)', opacity: 0.7 }}>{t.name} · {t.rows >= 0 ? `${t.rows} 行` : '?'}</div>
            </button>
          ))}
        </div>

        {/* 右侧数据区 */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {active ? (
            <>
              <div className="dbadmin-toolbar" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
                <button style={btnStyle(true)} onClick={() => setEditing({ mode: 'create' })} title="新增一行记录"><Plus size={13} /> 新增</button>
                <button style={btnStyle(false, true)} disabled={selected.size === 0} onClick={() => void handleBatchDelete()} title="批量删除选中行（需确认码）">
                  <Trash2 size={13} /> 删除{selected.size > 0 ? `(${selected.size})` : ''}
                </button>
                <label className="dbadmin-file-label" style={{ ...btnStyle(false), marginBottom: 0, opacity: ioBusy ? 0.6 : 1 }} title="从 CSV / JSON 文件导入数据">
                  <FileUp size={13} /> {ioBusy === 'import' ? '导入中…' : '导入'}
                  <input type="file" accept=".csv,.json" aria-busy={ioBusy === 'import'} disabled={!!ioBusy} style={FILE_INPUT_SR_ONLY} onChange={(e) => void handleImportFile(e)} />
                </label>
                <button style={btnStyle(false)} disabled={!!ioBusy} aria-busy={ioBusy === 'export-csv'} onClick={() => void handleExport('csv')} title="导出当前表全部数据为 CSV"><Download size={13} /> {ioBusy === 'export-csv' ? '导出中…' : 'CSV'}</button>
                <button style={btnStyle(false)} disabled={!!ioBusy} aria-busy={ioBusy === 'export-json'} onClick={() => void handleExport('json')} title="导出当前表全部数据为 JSON"><Download size={13} /> {ioBusy === 'export-json' ? '导出中…' : 'JSON'}</button>
                <button style={btnStyle(false)} onClick={() => setSchemaOpen(true)} title="查看当前表字段结构"><Table2 size={13} /> 表结构</button>
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { setPage(1); void loadRows(); } }}
                  aria-label="搜索文本列" placeholder="搜索文本列"
                  style={{ ...inputStyle, width: 180 }}
                />
                <button style={btnStyle(false)} onClick={() => { setPage(1); void loadRows(); }} title="按关键词查询"><Search size={13} /> 查询</button>
                <button style={{ ...btnStyle(false), marginLeft: 'auto' }} onClick={() => { void loadRows(); void loadTables(); }} title="刷新数据与表清单" aria-label="刷新数据与表清单"><RefreshCw size={13} /></button>
              </div>

              <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflowX: 'auto', background: 'var(--card-bg)' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-m)' }}>
                  <thead>
                    <tr>
                      <th style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', width: 30 }}>
                        <input
                          type="checkbox"
                          aria-label="全选当前页所有行"
                          checked={rows.length > 0 && selected.size === rows.length}
                          onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => formatCell(r[pkCol]))) : new Set())}
                        />
                      </th>
                      {columns.map((c) => (
                        <th
                          key={c.name}
                          onClick={() => setOrderBy((o) => (o === c.name ? `-${c.name}` : c.name))}
                          title={`${c.type}${c.nullable ? '' : ' NOT NULL'}（点击排序）`}
                          style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', textAlign: 'left', cursor: 'pointer', whiteSpace: 'nowrap', userSelect: 'none' }}
                        >
                          {c.name}{c.primary_key && <span style={{ marginLeft: 4, fontSize: 'var(--fs-2xs)', color: 'var(--accent)' }}>PK</span>}
                          {orderBy === c.name && ' ↑'}{orderBy === `-${c.name}` && ' ↓'}
                        </th>
                      ))}
                      <th style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', width: 90 }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const pk = formatCell(r[pkCol]);
                      return (
                        <tr key={pk}>
                          <td style={{ padding: '5px 8px' }}>
                            <input
                              type="checkbox"
                              aria-label={`选择主键为 ${pk} 的行`}
                              checked={selected.has(pk)}
                              onChange={(e) => {
                                const next = new Set(selected);
                                if (e.target.checked) next.add(pk); else next.delete(pk);
                                setSelected(next);
                              }}
                            />
                          </td>
                          {columns.map((c) => {
                            const v = r[c.name];
                            const text = formatCell(v);
                            return (
                              <td key={c.name} style={{ padding: '5px 8px', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={text}>
                                {v === null || v === undefined ? <span style={{ opacity: 0.45 }}>NULL</span> : text}
                              </td>
                            );
                          })}
                          <td style={{ padding: '5px 8px', whiteSpace: 'nowrap' }}>
                            <button style={{ ...btnStyle(false), padding: '2px 6px', marginRight: 4 }} onClick={() => setEditing({ mode: 'update', row: r })} title="编辑该行" aria-label="编辑该行"><Pencil size={12} /></button>
                            <button style={{ ...btnStyle(false, true), padding: '2px 6px' }} onClick={() => void handleDelete(pk)} title="删除该行（需确认码）" aria-label="删除该行（需确认码）"><Trash2 size={12} /></button>
                          </td>
                        </tr>
                      );
                    })}
                    {rows.length === 0 && (
                      <tr><td colSpan={columns.length + 2} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>{loading ? '加载中…' : '无数据'}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8, fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
                <span>共 {total} 行 · 第 {page}/{Math.max(Math.ceil(total / PAGE_SIZE), 1)} 页</span>
                <button style={{ ...btnStyle(false), padding: '3px 10px' }} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>上一页</button>
                <button style={{ ...btnStyle(false), padding: '3px 10px' }} disabled={page >= Math.ceil(total / PAGE_SIZE)} onClick={() => setPage((p) => p + 1)}>下一页</button>
              </div>
            </>
          ) : (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>请从左侧选择一张表</div>
          )}
        </div>
      </div>

      {editing && active && (
        <EditModal
          table={active}
          mode={editing.mode}
          row={editing.row}
          columns={columns}
          pkCol={pkCol}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => {
            setEditing(null);
            flash(msg);
            await Promise.all([loadRows(), loadTables()]);
          }}
        />
      )}

      {schemaOpen && active && (
        <div /* NOSONAR - 遮罩点击空白关闭为便捷辅助，正式关闭入口为弹窗内原生按钮，无需对背景遮罩聚焦键盘 */
          style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }} onClick={() => setSchemaOpen(false)}>
          <div /* NOSONAR - 阻断点击冒泡属事件传递逻辑而非独立交互控件，可访问关闭入口仍为原生按钮 */
            role="dialog" aria-modal="true" aria-labelledby="dbadmin-schema-title"
            style={{ background: 'var(--card-bg)', borderRadius: 8, padding: 16, minWidth: 420, maxWidth: 640, maxHeight: '70vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div id="dbadmin-schema-title" style={{ fontWeight: 600 }}>表结构 - {active}</div>
              <button style={{ ...btnStyle(false), padding: '2px 6px' }} onClick={() => setSchemaOpen(false)} title="关闭表结构预览" aria-label="关闭表结构预览"><X size={13} /></button>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-m)' }}>
              <thead>
                <tr>
                  {['列名', '类型', '主键', '可空', '默认值'].map((h) => (
                    <th key={h} style={{ padding: '5px 8px', borderBottom: '1px solid var(--border)', textAlign: 'left' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {columns.map((c) => (
                  <tr key={c.name}>
                    <td style={{ padding: '4px 8px' }}>{c.name}</td>
                    <td style={{ padding: '4px 8px' }}>{c.type}</td>
                    <td style={{ padding: '4px 8px' }}>{c.primary_key ? '✓' : ''}</td>
                    <td style={{ padding: '4px 8px' }}>{c.nullable ? 'YES' : 'NO'}</td>
                    <td style={{ padding: '4px 8px' }}>{c.default ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {notice && (
        <output
          className={notice.tone === 'error' ? 'flash-toast is-error' : 'flash-toast'}
          role={notice.tone === 'error' ? 'alert' : 'status'}
          data-notice-tone={notice.tone}
          style={notice.tone === 'error' ? { borderColor: 'var(--danger)', color: 'var(--danger)' } : undefined}
        >
          {notice.text}
        </output>
      )}
    </div>
  );
}

/** 表单值 → 提交值：checkbox 归一为 0/1；更新模式允许清空（文本 → ''，数值 → null）；新增模式空串不提交（走列默认/可空语义） */
function formValue(v: string | boolean | undefined, type: 'number' | 'checkbox' | 'textarea' | 'text' | 'blob', forUpdate: boolean): unknown {
  if (type === 'blob') return undefined;
  if (type === 'checkbox') return v ? 1 : 0;
  const s = typeof v === 'string' ? v.trim() : '';
  if (s === '') {
    if (!forUpdate) return undefined;
    return type === 'number' ? null : '';
  }
  return type === 'number' ? Number(s) : s;
}

/** 编辑/新增弹窗：按列类型动态生成表单项 */
function EditModal(props: {
  readonly table: string;
  readonly mode: 'create' | 'update';
  readonly row?: Record<string, unknown>;
  readonly columns: DbColumn[];
  readonly pkCol: string;
  readonly onClose: () => void;
  readonly onSaved: (msg: string) => void | Promise<void>;
}) {
  const { table, mode, row, columns, pkCol, onClose, onSaved } = props;
  const [values, setValues] = useState<Record<string, string | boolean>>(() => {
    const init: Record<string, string | boolean> = {};
    for (const c of columns) {
      const v = row?.[c.name];
      const type = inferFormType(c.type);
      init[c.name] = type === 'checkbox' ? Boolean(v) : formatCell(v);
    }
    return init;
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function submit() {
    setBusy(true);
    setErr('');
    try {
      const data: Record<string, unknown> = {};
      for (const c of columns) {
        const type = inferFormType(c.type);
        if (type === 'blob') continue; // BLOB 列表只回占位符，文本回写会破坏二进制；本轮不支持在 UI 编辑
        const v = formValue(values[c.name], type, mode === 'update');
        if (v !== undefined) data[c.name] = v;
      }
      if (mode === 'create') {
        await api.post(`/dbadmin/tables/${table}/rows`, data);
        await onSaved('已新增');
      } else {
        await api.patch(`/dbadmin/tables/${table}/rows/${encodeURIComponent(String(row?.[pkCol]))}`, data);
        await onSaved('已更新');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const fieldStyle: React.CSSProperties = {
    width: '100%', fontSize: 'var(--fs-m)', padding: '5px 8px',
    border: '1px solid var(--border-strong)', borderRadius: 6,
    background: 'var(--card-bg)', color: 'var(--text)', boxSizing: 'border-box',
  };

  // 「保存/更新」按钮文案：busy 优先展示保存中，其余按模式
  let submitLabel = mode === 'create' ? '新增' : '更新';
  if (busy) submitLabel = '保存中…';

  return (
    <div /* NOSONAR - 遮罩点击空白关闭为便捷辅助，正式关闭入口为弹窗内原生按钮，无需对背景遮罩聚焦键盘 */
      style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }} onClick={onClose}>
      <div /* NOSONAR - 阻断点击冒泡属事件传递逻辑而非独立交互控件，可访问关闭入口仍为原生按钮 */
        role="dialog" aria-modal="true" aria-labelledby="dbadmin-edit-title"
        style={{ background: 'var(--card-bg)', borderRadius: 8, padding: 20, minWidth: 380, maxWidth: 560, maxHeight: '80vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div id="dbadmin-edit-title" style={{ fontWeight: 600, marginBottom: 12 }}>{mode === 'create' ? `新增 → ${table}` : `编辑 → ${table}`}</div>
        {columns.map((c) => {
          const type = inferFormType(c.type);
          const isBlob = type === 'blob';
          const editable = !(mode === 'update' && (c.primary_key || isBlob));
          let control: React.ReactNode;
          if (isBlob) {
            control = (
              <textarea aria-label={`${c.name}（二进制只读）`} readOnly rows={2} value={String(values[c.name] ?? '')}
                title="BLOB 二进制列不在页面内编辑，避免文本回写破坏数据；如需替换请走导入（base64: 前缀）"
                style={{ ...fieldStyle, opacity: 0.7, fontFamily: 'var(--font-mono, monospace)' }} />
            );
          } else if (type === 'checkbox') {
            control = <input type="checkbox" aria-label={c.name} disabled={!editable} checked={Boolean(values[c.name])} onChange={(e) => setValues((p) => ({ ...p, [c.name]: e.target.checked }))} />;
          } else if (type === 'textarea') {
            control = <textarea aria-label={c.name} rows={3} disabled={!editable} value={String(values[c.name])} onChange={(e) => setValues((p) => ({ ...p, [c.name]: e.target.value }))} style={fieldStyle} />;
          } else {
            control = (
              <input
                type={type === 'number' ? 'number' : 'text'}
                aria-label={c.name}
                step="any"
                disabled={!editable}
                value={String(values[c.name])}
                onChange={(e) => setValues((p) => ({ ...p, [c.name]: e.target.value }))}
                style={fieldStyle}
              />
            );
          }
          return (
            <div key={c.name} style={{ marginBottom: 10 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-m)', marginBottom: 3 }}>
                <span style={{ fontWeight: 600 }}>{c.name}</span>
                {c.primary_key && <span style={{ fontSize: 'var(--fs-2xs)', color: 'var(--accent)' }}>PK</span>}
                {isBlob && <span style={{ fontSize: 'var(--fs-2xs)', color: 'var(--text-muted)' }}>BLOB · 只读</span>}
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{c.type}</span>
              </label>
              {control}
            </div>
          );
        })}
        {err && <div style={{ color: 'var(--danger)', fontSize: 'var(--fs-m)', marginBottom: 8 }}>{err}</div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button style={btnStyle(false)} onClick={onClose}>取消</button>
          <button style={btnStyle(true)} disabled={busy} aria-busy={busy} onClick={() => void submit()}>{submitLabel}</button>
        </div>
      </div>
    </div>
  );
}
