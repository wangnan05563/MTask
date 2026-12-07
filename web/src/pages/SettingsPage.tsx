import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import aboutBusinessCard from '../assets/about-business-card.webp'; // 关于页顶部品牌名片（由 docs/assets 名片稿生成 WebP，避免直接打包 2.6MB PNG）
import { FILE_INPUT_SR_ONLY } from '../ui/fileInput'; // T01674：file input 视觉隐藏但保留键盘焦点
import { api, type TaskCategory } from '../api/client';
import { askConfirm, askInput } from '../ui/dialogs';
import { FONT_OPTIONS, FONT_SIZE_OPTIONS, useSettings, type ImportMode } from '../settings';
import { ACCENT_PRESETS, DEFAULT_ACCENT, THEME_PRESETS } from '../theme/presets'; // T06290：主题预设单源
import { AlignLeft, AlertTriangle, ArrowLeftRight, Ban, CheckCircle2, Contrast, Download, ExternalLink, FileUp, FolderPlus, LayoutGrid, Loader2, MonitorCog, Moon, Pencil, PlugZap, RefreshCw, RotateCcw, Save, Settings2, Sun, Tags, Trash2 } from 'lucide-react';
import { getLang, setLang, onLangChange, type Lang } from '../i18n'; // T01071-FR5.4：i18n 底座
import { usePersistentState } from '../ui/session'; // T03271（UX-09③）：Tab 选中态跨页面/跨会话保持（沿用 T02977 口径）
import { PageHeader, PageShell } from '../ui/layout'; // T06327：核心页统一页面壳与页头（仪表盘子页自带页头时让位）
import { SETTINGS_TAB_LABELS, filterSettingsGroups, normalizeSettingsTab } from '../ui/settingsTabs'; // T03271（UX-09①②）：页签与分组单源
import { SettingsHelpIcon } from '../ui/settingsHelp'; // T06019：子页说明文字改为语义图标
import { updateCardStore, shownProgressOf, type UpdateCheckInfo } from '../stores/updateCardStore';

import { desktopApi } from '../ui/desktop'; // T00878：Electron 壳内一键下载并静默安装更新包
import { isInFlightStatus, updateProgressView, type UpdateProgressView } from '../ui/updateProgress'; // T02977 复验补：下载进度文案单源
import { TunnelPanel } from './TunnelPanel';
import { HistoryPage } from './HistoryPage'; // T00756：历史资产嵌入设置
import { HelpTab } from './HelpTab';
import { DbAdminTab } from './DbAdminTab';
import { LogsPage } from './LogsPage';
import { ArchivePage } from './ArchivePage';
import { RecurringTab, ApiTokensTab } from './RecurringTokensTabs'; // T01073：循环任务 + API Token
import { SupervisorPanel } from './SupervisorPanel'; // T01286：监督状态与审计（FR-5.2~5.4）
import { DispatchPolicyPanel } from './DispatchPolicyPanel'; // T06264：十期自动派发策略与 CodeBuddy 网关状态
import { DashboardPage } from './DashboardPage'; // T01154：仪表盘迁入设置页
import { CustomFieldsTab } from './CustomFieldsTab'; // T03231（PM-203）：项目级自定义字段
import { SonarSettingsTab } from './SonarSettingsTab'; // T03371（八期 §3.4.1）：SonarQube 环境配置子页
import { JmeterSettingsTab } from './JmeterSettingsTab'; // T06649（十一期 §5.4）：JMeter 环境配置独立菜单
import { JenkinsSettingsTab } from './JenkinsSettingsTab'; // T06676（十一期 FR-1 / AC-01）：Jenkins 配置独立菜单
import { MemoryTab } from './MemoryTab'; // T04152（PRD MEM-502）：产品维度长期记忆管理

/** 应用信息（与根 package.json 保持一致） */
const APP_NAME = 'MTask';
const APP_VERSION = '0.1.0';
const APP_DESC = 'AI 任务开发管理工具：项目维度任务管理 + AI 梳理 + 队列分发。';

/** 导入策略文案映射：显式枚举映射替代嵌套三元，新增策略时只需补一行 */
const IMPORT_MODE_LABELS: Record<ImportMode, string> = { merge: '合并', keep: '保留', overwrite: '覆盖' };

/** 设置页面：三组页签（偏好 / 数据 / 运维与诊断）+ 组内搜索（T03271 / UX-09）。 */
export function SettingsPage() {
  // T03271（UX-09③）：沿用 T02977 口径——切走返回、整页刷新后仍停原页签；脏值由单源兜底回「通用设置」
  const [st, setSt] = usePersistentState<string>('settings.tab', 'general');
  const active = normalizeSettingsTab(st);
  // T03271（UX-09②）：命令面板直达时设置页可能已挂载——只写存储不会重渲染，故另派事件即时切页签
  useEffect(() => {
    const onFocus = (e: Event) => setSt(normalizeSettingsTab((e as CustomEvent<{ key?: string }>).detail?.key));
    globalThis.addEventListener('mtaskSettingsTab', onFocus);
    return () => globalThis.removeEventListener('mtaskSettingsTab', onFocus);
  }, [setSt]);
  const [q, setQ] = useState('');
  // T06019：设置菜单默认以简洁图标呈现（仅图标 + 悬浮/点击回显名称），
  // 沿用 T05815 的图标与状态样式；偏好仍可切回明文模式。
  const [menuMode, setMenuMode] = useState<'detailed' | 'compact'>(() => {
    try { return localStorage.getItem('mtask.settingsMenuMode.v2') === 'detailed' ? 'detailed' : 'compact'; }
    catch { return 'compact'; }
  });
  useEffect(() => {
    try { localStorage.setItem('mtask.settingsMenuMode.v2', menuMode); } catch { /* 隐私模式/存储禁用时静默降级 */ }
  }, [menuMode]);
  const compactMenu = menuMode === 'compact';
  const groups = filterSettingsGroups(q);
  // T05815 复查：简化模式必须收敛为「单行图标」，点击后用短浮动标签回显名称；
  // 原实现仍按三个 fieldset 分组渲染，视觉上还是三行，未达到工单的空间目标。
  const [compactHint, setCompactHint] = useState('');
  const compactHintTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (compactHintTimer.current !== null) window.clearTimeout(compactHintTimer.current);
  }, []);
  const activateTab = (key: string, label: string) => {
    setSt(key);
    if (!compactMenu) return;
    setCompactHint(label);
    if (compactHintTimer.current !== null) window.clearTimeout(compactHintTimer.current);
    compactHintTimer.current = window.setTimeout(() => setCompactHint(''), 1800);
  };
  type SettingsTabEntry = (typeof groups)[number]['tabs'][number];
  const renderTabButton = (t: SettingsTabEntry) => {
    const on = active === t.key;
    const Icon = t.icon;
    return (
      <button
        key={t.key}
        onClick={() => activateTab(t.key, t.label)}
        aria-current={on ? 'page' : undefined}
        aria-label={t.label}
        data-t03271="tab"
        data-tab={t.key}
        data-t05815-mode={menuMode}
        title={SETTINGS_TAB_LABELS[t.key]}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: compactMenu ? 0 : 5,
          fontSize: 'var(--fs-m)',
          padding: compactMenu ? '7px' : '6px 12px',
          borderRadius: 6,
          background: on ? 'var(--accent)' : 'var(--card-bg)',
          color: on ? 'var(--accent-text)' : 'var(--text)',
          cursor: 'pointer',
          flex: compactMenu ? '0 0 auto' : undefined,
        }}
      >
        {compactMenu ? (
          <Icon size={16} aria-hidden="true" />
        ) : (
          <>
            <Icon size={14} aria-hidden="true" />
            {t.label}
          </>
        )}
      </button>
    );
  };
  return (
    <PageShell className="mt-settings-page">
      {active !== 'dashboard' && (
        <PageHeader
          title="设置"
          minimal
          description="集中管理偏好、数据与运维能力；页签按用途分组，支持关键词检索直达。"
        />
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="搜索设置项"
          placeholder="搜索设置项（如：主题 / 备份 / 日志）…"
          style={{ width: 260, maxWidth: '100%', padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)', fontSize: 'var(--fs-m)' }}
        />
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          {groups.reduce((n, g) => n + g.tabs.length, 0)} 项
        </span>
        {/* T05815：搜索框右侧的模式切换——图标按钮无文字，悬浮提示说明当前动作；localStorage 持久化 */}
        <button
          type="button"
          data-t05815="menu-mode"
          aria-label={compactMenu ? '切换为明文详情模式' : '切换为简化图标模式'}
          aria-pressed={compactMenu}
          title={compactMenu ? '明文详情 — 显示菜单文字，当前为简化图标模式' : '简化图标 — 只显示图标，当前为明文详情模式'}
          onClick={() => setMenuMode(compactMenu ? 'detailed' : 'compact')}
          style={{
            width: 32, height: 32, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            background: compactMenu ? 'var(--accent-soft, rgba(9,105,218,.10))' : 'var(--card-bg)',
            border: `1px solid ${compactMenu ? 'var(--accent)' : 'var(--border-strong)'}`,
            borderRadius: 8, cursor: 'pointer', color: compactMenu ? 'var(--accent)' : 'var(--text-secondary)',
            transition: 'background .15s ease, border-color .15s ease, color .15s ease, transform .15s ease',
          }}
          onMouseEnter={(e) => { e.currentTarget.style.transform = 'translateY(-1px)'; }}
          onMouseLeave={(e) => { e.currentTarget.style.transform = 'translateY(0)'; }}
        >
          {compactMenu ? <AlignLeft size={16} /> : <LayoutGrid size={16} />}
        </button>
      </div>
      <nav aria-label="设置分组" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 12 }}>
        {compactMenu ? (
          <div style={{ position: 'relative' }}>
            <div
              data-t05815="compact-row"
              style={{ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: 4, overflowX: 'auto', paddingBottom: 2 }}
            >
              {groups.flatMap((g) => g.tabs).map(renderTabButton)}
            </div>
            <span
              data-t05815="compact-label"
              aria-live="polite"
              style={{
                position: 'absolute', left: 0, top: 'calc(100% + 5px)', zIndex: 5, pointerEvents: 'none',
                padding: '3px 9px', borderRadius: 999, background: 'var(--accent)', color: 'var(--accent-text)',
                fontSize: 'var(--fs-xs)', whiteSpace: 'nowrap', boxShadow: '0 4px 14px rgba(0,0,0,.18)',
                opacity: compactHint ? 1 : 0,
                transform: compactHint ? 'translateY(0)' : 'translateY(-4px)',
                transition: 'opacity .18s ease, transform .18s ease',
              }}
            >
              {compactHint || ' '}
            </span>
          </div>
        ) : (
          groups.map((g) => {
            const GroupIcon = g.icon;
            return (
              <fieldset key={g.key} aria-label={g.label} data-t03271="group" data-group={g.key}
                style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, border: 'none', margin: 0, padding: 0, minWidth: 0 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 80 }}>
                  <GroupIcon size={13} aria-hidden="true" />
                  {g.label}
                </span>
                {g.tabs.map(renderTabButton)}
              </fieldset>
            );
          })
        )}
        {groups.length === 0 && (
          <output data-t03271="empty" style={{ display: 'block', padding: '8px 0', fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>
            无匹配设置项
          </output>
        )}
      </nav>

      {/* T05789：去掉设置子页的标题图标（原 T05772 统一图标头），子页直接接内容。 */}
      {active === 'general' && <GeneralTab />}
      {active === 'dashboard' && <DashboardPage />} {/* T01154：仪表盘迁入设置页 */}
      {active === 'supervisor' && <SupervisorPanel />} {/* T01286：监督状态与审计（FR-5.2~5.4） */}
      {active === 'dispatch' && <DispatchPolicyPanel />} {/* T06264：派发策略页签 */}
      {active === 'migration' && <MigrationTab />}
      {active === 'dbadmin' && <DbAdminTab />}
      {active === 'categories' && <CategoriesTab />}
      {active === 'fields' && <CustomFieldsTab />}
      {active === 'recurring' && <RecurringTab />}
      {active === 'apitokens' && <ApiTokensTab />}
      {active === 'sonar' && <SonarSettingsTab />} {/* T03371（八期 §3.4.1）：SonarQube 环境配置，位于 API Token 之后 */}
      {active === 'jmeter' && <JmeterSettingsTab />} {/* T06649（十一期 §5.4 / AC-29）：JMeter 独立设置菜单 */}
      {active === 'jenkins' && <JenkinsSettingsTab />} {/* T06676（十一期 FR-1 / AC-01）：Jenkins 连接配置 */}
      {active === 'tunnel' && <TunnelPanel />}
      {/* T00441：日志/归档入口从顶部菜单迁入设置页（内网穿透下方） */}
      {active === 'logs' && <LogsPage />}
      {active === 'archive' && <ArchivePage />}
      {active === 'memory' && <MemoryTab />} {/* T04152（PRD MEM-502）：记忆管理页签 */}
      {active === 'history' && <HistoryPage />} {/* T00756：历史资产（项目快照）嵌入设置页 */}
      {active === 'help' && <HelpTab />}
      {active === 'about' && <AboutTab />}
    </PageShell>
  );
}

/** 任务分类管理：增删改分类。删除分类会使其下任务的分类置空（任务保留、回到未分类） */
function CategoriesTab() {
  const [cats, setCats] = useState<TaskCategory[]>([]);
  const [notice, setNotice] = useState('');

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(''), 3000);
  };

  const load = async () => {
    try { setCats(await api.get<TaskCategory[]>('/task-categories')); } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  };

  const add = async () => {
    const name = await askInput({ title: '新增任务分类', placeholder: '请输入分类名称' });
    if (!name) return;
    try {
      await api.post('/task-categories', { name });
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  };

  const rename = async (c: TaskCategory) => {
    const name = await askInput({ title: '重命名分类', defaultValue: c.name, placeholder: '请输入新的分类名称' });
    if (!name || name === c.name) return;
    try {
      await api.patch(`/task-categories/${c.id}`, { name });
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  };

  const remove = async (c: TaskCategory) => {
    const ok = await askConfirm(`确认删除分类「${c.name}」？\n该分类下的任务不会被删除，将回到「未分类」。此操作不可恢复。`);
    if (!ok) return;
    try {
      await api.del(`/task-categories/${c.id}`);
      await load();
    } catch (e) { flash(e instanceof Error ? e.message : String(e)); }
  };

  useEffect(() => { void load(); }, []);

  const rowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '10px 12px',
    border: '1px solid var(--border)',
    borderRadius: 6,
    background: 'var(--card-bg)',
    marginBottom: 8,
  };

  return (
    <div style={{ maxWidth: 560 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <SettingsHelpIcon icon={Tags} label="任务分类" ariaDescription="管理任务归类选项；删除分类后其下任务回到「未分类」。" description="管理任务归类选项；删除分类后其下任务回到「未分类」。" />
        <button onClick={() => void add()} title="新增分类 — 新建一个任务分类选项" aria-label="新增分类：新建任务分类选项" style={{ fontSize: 'var(--fs-m)', padding: '6px 14px', background: 'var(--accent)', color: 'var(--accent-text)', border: 'none', borderRadius: 6, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <FolderPlus size={13} /> 新增分类
        </button>
      </div>

      {cats.length === 0 && <p style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-m)' }}>暂无分类，点击「新增分类」创建。分类用于在任务页对任务进行归类与筛选。</p>}

      {cats.map((c) => (
        <div key={c.id} style={rowStyle}>
          <FolderPlus size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          <span style={{ flex: 1, fontWeight: 600 }}>{c.name}</span>
          <button onClick={() => void rename(c)} title="编辑 — 修改该分类名称" aria-label="编辑：修改分类名称" style={{ fontSize: 'var(--fs-s)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}><Pencil size={13} /></button>
          <button onClick={() => void remove(c)} title="删除 — 删除该分类，其下任务回到未分类" aria-label="删除：删除该分类" style={{ fontSize: 'var(--fs-s)', color: 'var(--danger)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}><Trash2 size={13} /></button>
        </div>
      ))}

      {notice && <output className="flash-toast">{notice}</output>}
    </div>
  );
}

/**
 * T03776：桌面壳关闭交互偏好的形状（与 electron/close-prefs.js 的落盘字段一一对应）。
 * rememberChoice=false 时每次关闭都弹窗；true 时按 closeAction 直接执行。
 */
interface ClosePrefs {
  closeAction: 'minimize_to_tray' | 'exit_app';
  rememberChoice: boolean;
}

/** 通用设置：主题 / 字体 / 字号，改动即时生效并持久化 */
function GeneralTab() {
  const { prefs, update } = useSettings();
  // T01057-FR1.1：任务通知开关——AI 任务完成/失败时弹系统通知（仅 Electron 桌面壳环境提供）
  const desktop = (globalThis as unknown as {
    mtaskDesktop?: {
      getNotifyEnabled?: () => Promise<boolean>;
      setNotifyEnabled?: (v: boolean) => Promise<boolean>;
      /** T03776：关闭交互偏好（主进程 userData/close-prefs.json） */
      getClosePrefs?: () => Promise<ClosePrefs>;
      setClosePrefs?: (patch: Partial<ClosePrefs>) => Promise<ClosePrefs>;
      /** T08598：开机自动启动（主进程登录项） */
      getAutoStart?: () => Promise<boolean>;
      setAutoStart?: (enabled: boolean) => Promise<boolean>;
    };
  }).mtaskDesktop;
  const [notifyOn, setNotifyOn] = useState<boolean | null>(null);
  useEffect(() => { desktop?.getNotifyEnabled?.().then(setNotifyOn); }, [desktop]);
  // T03776：点关闭按钮是「最小化到托盘」还是「直接关闭」，以及是否还弹窗询问
  const [closePrefs, setClosePrefsState] = useState<ClosePrefs | null>(null);
  useEffect(() => { desktop?.getClosePrefs?.().then(setClosePrefsState); }, [desktop]);
  // T08598：开机自动启动——状态以系统登录项为准，切换后按主进程返回值回显
  const [autoStartOn, setAutoStartOn] = useState<boolean | null>(null);
  const [autoStartBusy, setAutoStartBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    desktop?.getAutoStart?.().then((v) => { if (alive) setAutoStartOn(v); }).catch(() => {});
    return () => { alive = false; };
  }, [desktop]);
  const toggleAutoStart = async () => {
    if (autoStartOn === null || autoStartBusy) return;
    setAutoStartBusy(true);
    try {
      const next = await desktop?.setAutoStart?.(!autoStartOn);
      if (typeof next === 'boolean') setAutoStartOn(next);
    } catch { /* 写入失败保持原态，避免界面与系统登录项不一致 */ } finally {
      setAutoStartBusy(false);
    }
  };
  const patchClosePrefs = async (patch: Partial<ClosePrefs>) => {
    try {
      const next = await desktop?.setClosePrefs?.(patch);
      if (next) setClosePrefsState(next);
    } catch { /* 写入失败保持原态，避免界面显示与主进程配置不一致 */ }
  };
  // T03256（AI-203③）：任务分类建议总开关 + 采纳率（分母为已展示数；无展示时显示「暂无数据」而非 0%）
  const [suggestState, setSuggestState] = useState<{ enabled: boolean; shown: number; accepted: number; adoptionRate: number | null } | null>(null);
  useEffect(() => {
    let alive = true;
    api.get<{ enabled: boolean; shown: number; accepted: number; adoptionRate: number | null }>('/ai/suggestions/stats')
      .then((r) => { if (alive) setSuggestState(r); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  const toggleSuggest = async (enabled: boolean) => {
    try {
      const r = await api.put<{ ok: boolean; enabled: boolean }>('/ai/suggestions/enabled', { enabled });
      setSuggestState((cur) => (cur ? { ...cur, enabled: r.enabled } : cur));
    } catch { /* 保存失败保持原态，避免界面显示与服务端不一致 */ }
  };
  // T01071-FR5.4：界面语言（i18n 底座，渐进式接入）
  const [langState, setLangState] = useState<Lang>(getLang());
  const forceRender = useReducer((x: number) => x + 1, 0)[1];
  useEffect(() => onLangChange(() => { setLangState(getLang()); forceRender(); }), []);
  const changeLang = (l: Lang) => { setLang(l); };

  const segButton = (active: boolean): React.CSSProperties => ({
    fontSize: 'var(--fs-m)',
    padding: '4px 12px',
    background: active ? 'var(--accent)' : 'var(--card-bg)',
    color: active ? 'var(--accent-text)' : 'var(--text)',
    cursor: 'pointer',
    borderRadius: 4,
  });

  const field = (title: string, desc: string) => (
    <div style={{ marginBottom: 18 }}>
      <div style={{ fontSize: 'var(--fs-l)', fontWeight: 600, marginBottom: 2 }}>{title}</div>
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 8 }}>{desc}</div>
    </div>
  );

  return (
    <div data-t06006="general-layout" style={{ maxWidth: '100%' }}>
      <style>{`
        .settings-general-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 24px; align-items: start; }
        .settings-general-col { display: grid; gap: 18px; align-content: start; min-width: 0; }
        @media (max-width: 1200px) { .settings-general-grid { grid-template-columns: 1fr; gap: 0; } }
      `}</style>
      <div style={{ marginBottom: 16 }}>
        <SettingsHelpIcon icon={Settings2} label="通用设置" ariaDescription="以下偏好会立即应用并自动保存，刷新或重开应用后保持。" description="以下偏好会立即应用并自动保存，刷新或重开应用后保持。" />
      </div>

      <div className="settings-general-grid">
      <div className="settings-general-col">

      <div style={{ marginBottom: 0 }}>
        {field('主题', '选择界面配色风格')}
        <div style={{ display: 'flex', gap: 6 }}>
          <button onClick={() => update('theme', 'light')} style={segButton(prefs.theme === 'light')} title="浅色主题" aria-label="主题：浅色">
            <Sun size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />浅色
          </button>
          <button onClick={() => update('theme', 'dark')} style={segButton(prefs.theme === 'dark')} title="深色主题" aria-label="主题：深色">
            <Moon size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />深色
          </button>
          {/* T01060-FR4.2：跟随系统——auto 由 matchMedia 动态解析明暗 */}
          <button onClick={() => update('theme', 'auto')} style={segButton(prefs.theme === 'auto')} title="跟随系统 — 随操作系统明暗设置自动切换" aria-label="主题：跟随系统">
            <MonitorCog size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />跟随系统
          </button>
          {/* 高对比档位：tokens.css / themeCss 已提供黑底黄字令牌，此前只缺设置入口 */}
          <button onClick={() => update('theme', 'high-contrast')} style={segButton(prefs.theme === 'high-contrast')} title="高对比 — 纯黑底 + 高亮强调色，适合强光或低视力场景" aria-label="主题：高对比">
            <Contrast size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />高对比
          </button>
        </div>
      </div>

      {/* T01068-FR4.3：主题预设库——主题+强调色的开箱组合，一键应用（当前命中项高亮描边） */}
      <div style={{ marginBottom: 18 }}>
        {field('主题预设', '一键应用成套的主题与强调色组合；应用后仍可在上方微调')}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {THEME_PRESETS.map((p) => {
            const active = prefs.theme === p.theme && prefs.accent === p.accent;
            let themeLabel = '浅色';
            if (p.theme === 'dark') themeLabel = '深色';
            else if (p.theme === 'auto') themeLabel = '跟随系统';
            const accentSuffix = p.accent ? ` · ${p.accent}` : ' · 默认强调色';
            return (
              <button key={p.label}
                onClick={() => { update('theme', p.theme); update('accent', p.accent); }}
                title={`应用预设「${p.label}」（${themeLabel}${accentSuffix}）`}
                aria-label={`主题预设：${p.label}`}
                style={{ ...segButton(active), display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ width: 12, height: 12, borderRadius: '50%', background: p.accent || 'var(--accent)', display: 'inline-block', border: '1px solid var(--border-strong)' }} />
                {p.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* T01071-FR5.4：界面语言（i18n 框架底座——渐进式接入，见 web/src/i18n.ts） */}
      <div style={{ marginBottom: 18 }}>
        {field('界面语言 / Language', '切换界面语言；语言包为渐进式接入，未覆盖的页面仍显示中文')}
        <select
          aria-label="界面语言 / Language"
          value={langState}
          onChange={(e) => changeLang(e.target.value === 'en' ? 'en' : 'zh')}
          style={{ padding: 6, fontSize: 'var(--fs-m)', border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)' }}
        >
          <option value="zh">中文（默认）</option>
          <option value="en">English (Beta)</option>
        </select>
      </div>

      {/* T01060-FR4.1：自定义强调色——全站 --accent 变量即时生效（按钮文字按亮度自动取深/白） */}
      <div style={{ marginBottom: 18 }}>
        {field('强调色', '全站主按钮/链接/高亮的主色调；恢复默认则回到主题内置配色')}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          {ACCENT_PRESETS.map((c) => (
            <button key={c} onClick={() => update('accent', c)} title={`强调色 ${c}`}
              aria-label={`强调色 ${c}`}
              style={{ width: 26, height: 26, borderRadius: 6, border: prefs.accent === c ? '2px solid var(--text)' : '1px solid var(--border-strong)', background: c, cursor: 'pointer' }} />
          ))}
          <input type="color" value={prefs.accent || DEFAULT_ACCENT} onChange={(e) => update('accent', e.target.value)}
            title="自定义强调色（取色器）" aria-label="自定义强调色取色器"
            style={{ width: 34, height: 26, padding: 0, border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', cursor: 'pointer' }} />
          <button onClick={() => update('accent', '')} style={segButton(prefs.accent === '')} title="恢复主题默认强调色" aria-label="恢复默认强调色">
            恢复默认
          </button>
        </div>
      </div>
      </div>

      <div className="settings-general-col">
      {notifyOn !== null && desktop?.setNotifyEnabled && (
        <div style={{ marginBottom: 18 }}>
          {field('任务通知', 'AI 任务处理完成或失败时弹出系统通知，点击通知可跳转到对应任务（仅桌面应用内可用）')}
          <button
            onClick={() => desktop.setNotifyEnabled?.(!notifyOn).then(setNotifyOn)}
            title={notifyOn ? '任务通知：已开启（点击关闭）' : '任务通知：已关闭（点击开启）'}
            aria-label="任务通知开关"
            style={{ ...segButton(notifyOn), minWidth: 150 }}
          >
            {notifyOn ? '已开启（点击关闭）' : '已关闭（点击开启）'}
          </button>
        </div>
      )}

      {closePrefs && desktop?.setClosePrefs && (
        <div style={{ marginBottom: 18 }} data-t03776="close-prefs">
          {field('关闭窗口行为', '点标题栏关闭按钮时：最小化到托盘＝应用继续运行（正在跑的 AI 任务不打断，托盘图标可唤回窗口）；直接关闭＝退出应用。切换即保存并视为「已记住」，下次不再弹窗；选「每次询问」恢复关闭时的选择弹窗。')}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              onClick={() => void patchClosePrefs({ closeAction: 'minimize_to_tray' })}
              title="关闭主窗口时最小化到系统托盘"
              aria-label="关闭窗口行为：最小化到托盘"
              aria-pressed={closePrefs.rememberChoice && closePrefs.closeAction === 'minimize_to_tray'}
              style={segButton(closePrefs.rememberChoice && closePrefs.closeAction === 'minimize_to_tray')}
            >
              最小化到托盘
            </button>
            <button
              onClick={() => void patchClosePrefs({ closeAction: 'exit_app' })}
              title="关闭主窗口时直接退出应用"
              aria-label="关闭窗口行为：直接关闭应用"
              aria-pressed={closePrefs.rememberChoice && closePrefs.closeAction === 'exit_app'}
              style={segButton(closePrefs.rememberChoice && closePrefs.closeAction === 'exit_app')}
            >
              直接关闭
            </button>
            <button
              onClick={() => void patchClosePrefs({ rememberChoice: false })}
              title="关闭主窗口时弹窗询问，并可选是否记住"
              aria-label="关闭窗口行为：每次询问"
              aria-pressed={!closePrefs.rememberChoice}
              style={segButton(!closePrefs.rememberChoice)}
            >
              每次询问
            </button>
          </div>
        </div>
      )}

      {autoStartOn !== null && desktop?.setAutoStart && (
        <div style={{ marginBottom: 18 }} data-t08598="auto-start">
          {field('开机自动启动', '登录 Windows 后自动启动 MTask；仅桌面应用内可用，状态以当前用户登录项为准。')}
          <button
            onClick={() => void toggleAutoStart()}
            disabled={autoStartBusy}
            title={autoStartOn ? '开机自动启动：已开启（点击关闭）' : '开机自动启动：已关闭（点击开启）'}
            aria-label="开机自动启动开关"
            aria-pressed={autoStartOn}
            style={{ ...segButton(autoStartOn), minWidth: 150, opacity: autoStartBusy ? 0.6 : 1, cursor: autoStartBusy ? 'wait' : 'pointer' }}
          >
            {autoStartBusy ? '正在保存…' : autoStartOn ? '已开启（点击关闭）' : '已关闭（点击开启）'}
          </button>
        </div>
      )}

      {suggestState && (
        <div style={{ marginBottom: 18 }} data-t03256="suggest-settings">
          {field('任务分类建议', '在新建/编辑任务时按标题与同项目历史给出分类、优先级和理由；关闭后入口隐藏且不再生成建议')}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <button
              onClick={() => void toggleSuggest(!suggestState.enabled)}
              title={suggestState.enabled ? '任务分类建议：已开启（点击关闭）' : '任务分类建议：已关闭（点击开启）'}
              aria-label="任务分类建议开关"
              style={{ ...segButton(suggestState.enabled), minWidth: 150 }}
            >
              {suggestState.enabled ? '已开启（点击关闭）' : '已关闭（点击开启）'}
            </button>
            <span style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }} data-t03256="suggest-stats">
              {suggestState.shown > 0
                ? `采纳率 ${((suggestState.adoptionRate ?? 0) * 100).toFixed(1)}%（${suggestState.accepted}/${suggestState.shown} 条已展示）`
                : '采纳率：暂无数据（尚未展示过建议）'}
            </span>
          </div>
        </div>
      )}

      <div style={{ marginBottom: 18 }}>
        {field('字体', '选择界面显示字体')}
        <select
          aria-label="字体"
          value={prefs.font}
          onChange={(e) => update('font', e.target.value as typeof prefs.font)}
          style={{ fontSize: 'var(--fs-m)', padding: 6, border: '1px solid var(--border-strong)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)' }}
        >
          {FONT_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
        <div style={{ marginTop: 6, fontSize: 'var(--fs-l)', color: 'var(--text-secondary)' }}>
          实时预览：MTask 任务开发管理，AI 梳理与队列分发。
        </div>
      </div>

      <div>
        {field('字体大小', '调节整体字号，实时预览')}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {FONT_SIZE_OPTIONS.map((o) => (
            <button key={o.key} onClick={() => update('fontSize', o.key)} style={segButton(prefs.fontSize === o.key)} title={`字号：${o.label}`} aria-label={`字号：${o.label}`}>
              {o.label}
            </button>
          ))}
        </div>
        <div style={{ marginTop: 8, fontSize: 'var(--fs-l)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 6, padding: '10px 12px', background: 'var(--card-bg)' }}>
          这是一段用于预览字号的正文——随着档位变化，它的字号也会随之缩放。
        </div>
        <div style={{ marginTop: 6, fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
          生效范围：桌面与移动端的页面正文、控件、表格与弹层均已接入字号令牌；导出的 PDF/PPT/Excel 保持固定版式，不随档位缩放。
        </div>
      </div>
      </div>
      </div>
    </div>
  );
}

type MigrationNotice = { kind: 'success' | 'error'; text: string };
type MigrationBusy = 'export' | 'read' | 'import' | null;

const MIGRATION_CORE_TABLES = ['projects', 'tasks', 'ai_tools', 'prompts', 'prompt_categories', 'queues', 'queue_jobs', 'task_images'] as const;
const MIGRATION_IMPORT_MAX_BYTES = 250 * 1024 * 1024;

function formatMigrationBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** 导入前做与后端一致的核心表校验：避免用户确认破坏性覆盖后才发现选错文件。 */
function validateMigrationBundle(raw: unknown): { ok: true; rowCount: number } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '顶层不是对象' };
  const obj = raw as Record<string, unknown>;
  if (obj.app !== 'mtask') return { ok: false, error: '缺少 app=mtask 标识，不是 MTask 备份' };
  if (obj.version !== 1) return { ok: false, error: `版本 ${String(obj.version)} 不受支持（当前仅支持 version 1）` };
  if (!obj.data || typeof obj.data !== 'object' || Array.isArray(obj.data)) return { ok: false, error: '缺少 data 数据体' };
  const tables = obj.data as Record<string, unknown>;
  const missing = MIGRATION_CORE_TABLES.filter((t) => !Array.isArray(tables[t]));
  if (missing.length) return { ok: false, error: `缺少核心表：${missing.join('、')}` };
  let rowCount = 0;
  for (const rows of Object.values(tables)) if (Array.isArray(rows)) rowCount += rows.length;
  return { ok: true, rowCount };
}

/** 数据迁移：全量导出 / 导入。明确面向换机重装场景 */
function MigrationTab() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<ImportMode>('merge');
  const [busy, setBusy] = useState<MigrationBusy>(null);
  const [notice, setNotice] = useState<MigrationNotice | null>(null);
  const [fileMeta, setFileMeta] = useState<{ name: string; size: number } | null>(null);
  const noticeTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
  }, []);

  const flash = (text: string, kind: MigrationNotice['kind'] = 'success') => {
    setNotice({ text, kind });
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimer.current = null;
    }, 5000);
  };

  /** 全量导出：直接下载服务端字节流，不再「解析成对象→重新 stringify」，避免大库双份内存。 */
  async function doExport() {
    if (busy) return;
    setBusy('export');
    try {
      const { blob, filename } = await api.getDownload('/settings/export');
      if (blob.size <= 2) throw new Error('导出内容为空，请稍后重试');
      const dt = new Date().toISOString().slice(0, 10);
      const safeName = filename.endsWith('.json') ? filename : `mtask-backup-${dt}.json`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      flash(`导出成功：${safeName}（${formatMigrationBytes(blob.size)}）`);
    } catch (e) {
      flash(`导出失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  /** 读取所选文件 → 校验 → 确认 → 导入。破坏性确认放在文件合法性校验之后。 */
  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // 允许再次选择同一文件
    if (!file) return;
    setFileMeta({ name: file.name, size: file.size });
    setNotice(null);
    if (file.size === 0) {
      setFileMeta(null);
      flash('导入失败：备份文件为空', 'error');
      return;
    }
    if (file.size > MIGRATION_IMPORT_MAX_BYTES) {
      setFileMeta(null);
      flash(`导入失败：备份文件 ${formatMigrationBytes(file.size)}，超过 ${formatMigrationBytes(MIGRATION_IMPORT_MAX_BYTES)} 上限`, 'error');
      return;
    }
    const selectedMode = mode;
    setBusy('read');
    try {
      let text: string;
      try {
        text = await file.text();
      } catch {
        setFileMeta(null);
        flash('导入失败：无法读取该文件', 'error');
        return;
      }
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        setFileMeta(null);
        flash('文件解析失败：不是有效的 JSON 备份文件', 'error');
        return;
      }
      const checked = validateMigrationBundle(data);
      if (!checked.ok) {
        setFileMeta(null);
        flash(`备份文件无效：${checked.error}`, 'error');
        return;
      }
      // 校验完即释放 94MB 级对象/字符串，后续直接把原文件交给浏览器流式上传，避免二次 stringify 冻结主线程。
      data = null;
      text = '';
      setBusy(null);
      const ok = await askConfirm(
        `将从「${file.name}」导入备份数据（策略：${IMPORT_MODE_LABELS[selectedMode]}；共 ${checked.rowCount} 条记录）。\n` +
        (selectedMode === 'overwrite'
          ? '覆盖会清空并替换当前应用内的全部数据。导入前会自动创建数据库快照，可在「设置 → 数据库维护」恢复；快照创建失败则中止导入、数据保持不变。确认继续？'
          : selectedMode === 'keep'
            ? '仅导入当前不存在的记录，已有记录不会被覆盖。确认继续？'
            : '同 ID 记录会用备份值覆盖，新记录追加；项目重名行会跳过。确认继续？'),
      );
      if (!ok) {
        setFileMeta(null);
        return;
      }
      setBusy('import');
      const r = await api.postRaw<{ imported: number; skippedDuplicateNames?: number; skippedDependents?: number; snapshot?: { name: string; size: number } | null; nameConflicts?: Array<{ name: string; owners: Array<{ id: string; name: string }> }> }>(
        `/settings/import?mode=${encodeURIComponent(selectedMode)}`,
        file,
      );
      const skipped = r.skippedDuplicateNames ?? 0;
      const skippedDependents = r.skippedDependents ?? 0;
      const conflictNames = (r.nameConflicts ?? []).map((c) => c.name).filter(Boolean);
      const shownNames = conflictNames.slice(0, 3).join('、') + (conflictNames.length > 3 ? ` 等 ${conflictNames.length} 个` : '');
      let msg = r.imported === 0 && selectedMode === 'keep' && skipped === 0
        ? '导入完成：备份记录均已存在，按「保留现有」策略未改动。'
        : `导入完成，共写入 ${r.imported} 条记录。`;
      if (r.snapshot) msg += ` 覆盖前快照已保存为 ${r.snapshot.name}（${formatMigrationBytes(r.snapshot.size)}），可在「设置 → 数据库维护」恢复。`;
      if (skipped > 0) msg += ` ${skipped} 个项目因名称与库内重名被跳过${shownNames ? `（${shownNames}）` : ''}${skippedDependents > 0 ? `，其关联的 ${skippedDependents} 条任务/图片未导入` : ''}，请核对相关数据。`;
      else if (r.imported > 0) msg += ' 可切换到其他页面查看，或刷新以重载列表。';
      flash(msg);
      setFileMeta(null);
    } catch (err) {
      setFileMeta(null);
      flash(`导入失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  const subOpts = (label: string, desc: string, m: ImportMode) => (
    // aria-label 显式提供可访问名称：label 文本嵌在 span 内，部分辅助技术难以聚合
    <label key={m} data-migration-mode={m} aria-label={`${label}：${desc}`} style={{ display: 'flex', gap: 8, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--card-bg)', cursor: busy ? 'default' : 'pointer', alignItems: 'flex-start', opacity: busy ? .7 : 1 }}>
      <input type="radio" name="mode" checked={mode === m} disabled={!!busy} onChange={() => setMode(m)} />
      <span>
        <span style={{ fontWeight: 600 }}>{label}</span>
        <span style={{ display: 'block', fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>{desc}</span>
      </span>
    </label>
  );

  const busyText: Record<Exclude<MigrationBusy, null>, string> = {
    export: '正在导出全部数据，文件较大时可能需要数秒…',
    read: '正在读取并校验备份文件…',
    import: '正在写入备份数据，请勿关闭页面…',
  };

  return (
    <div data-migration-page aria-label="数据迁移" aria-busy={busy ? 'true' : undefined} style={{ maxWidth: 620 }}>
      <div style={{ marginBottom: 14 }}>
        <SettingsHelpIcon
          icon={ArrowLeftRight}
          label="数据迁移"
          ariaDescription="用于换电脑或重装系统时迁移核心用户数据：先在旧机导出备份文件，再到新机安装本应用后导入即可。先导出、后导入，覆盖导入会自动留快照。"
          description={<>用于<strong>换电脑或重装系统</strong>时迁移核心用户数据：先在旧机导出备份文件，再到新机安装本应用后导入即可。</>}
        />
      </div>

      <div data-migration-export-card style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 14, marginBottom: 14, background: 'var(--card-bg)' }}>
        <div role="heading" aria-level={2} style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 6 }}><Download size={14} aria-hidden="true" /> 数据导出</div>
        <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 6 }}>
          将当前应用的核心数据（项目、任务、图片、提示词、记忆、队列与配置）打包为单个 JSON 文件。
        </div>
        <div data-migration-scope-note style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)', marginBottom: 10 }}>
          当前备份范围暂不含计划、PRD、需求矩阵、测试用例等业务数据。
        </div>
        <div data-migration-sensitive-warning style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 'var(--fs-s)', color: 'var(--warn)', marginBottom: 10, lineHeight: 1.6 }}>
          <AlertTriangle size={13} aria-hidden="true" style={{ flex: '0 0 auto', marginTop: 1 }} />
          <span>备份包含 API 密钥等敏感信息，请仅保存在可信位置，不要公开分享。</span>
        </div>
        <button
          onClick={() => void doExport()}
          disabled={!!busy}
          aria-busy={busy === 'export'}
          title="导出数据 — 把全部用户数据下载为备份文件"
          aria-label="导出数据：导出核心数据备份文件"
          style={{ fontSize: 'var(--fs-m)', padding: '6px 14px', minHeight: 36, background: 'var(--accent)', color: 'var(--accent-text)', border: 'none', borderRadius: 6, cursor: busy ? 'default' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          {busy === 'export' ? <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true" /> : <Save size={13} aria-hidden="true" />} {busy === 'export' ? '导出中…' : '导出备份'}
        </button>
      </div>

      <div data-migration-import-card style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 14, background: 'var(--card-bg)' }}>
        <div role="heading" aria-level={2} style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 6 }}><FileUp size={14} aria-hidden="true" /> 数据导入</div>
        <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 10 }}>
          选择之前导出的备份文件，校验通过后再确认导入。请先选择冲突处理策略。
        </div>
        <div role="radiogroup" aria-label="冲突处理策略" data-migration-modes style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
          {subOpts('合并（推荐）', '导入记录与现有记录合并：ID 相同则用导入值覆盖，新记录追加。', 'merge')}
          {subOpts('保留现有', '仅导入当前不存在的记录，不覆盖已有数据。', 'keep')}
          {subOpts('覆盖全部', '清空并完全替换当前全部数据，以备份文件为准；覆盖前自动留快照。', 'overwrite')}
        </div>
        {fileMeta && (
          <div data-migration-filename style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 8, overflowWrap: 'anywhere' }}>
            已选择：{fileMeta.name}（{formatMigrationBytes(fileMeta.size)}）
          </div>
        )}
        <button
          onClick={() => fileRef.current?.click()}
          disabled={!!busy}
          aria-busy={busy === 'read' || busy === 'import'}
          title="选择备份文件 — 打开文件选择器选取 JSON 备份并导入"
          aria-label="选择备份文件：选取 JSON 备份并导入"
          style={{ fontSize: 'var(--fs-m)', padding: '6px 14px', minHeight: 36, background: 'var(--card-bg)', color: 'var(--text)', borderRadius: 6, cursor: busy ? 'default' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          {busy === 'read' || busy === 'import' ? <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true" /> : <FileUp size={13} aria-hidden="true" />}
          {busy === 'read' ? '解析中…' : busy === 'import' ? '导入中…' : '选择文件导入'}
        </button>
        <input ref={fileRef} type="file" accept=".json,application/json" disabled={!!busy} aria-label="选择备份文件（.json）导入" style={FILE_INPUT_SR_ONLY} onChange={(e) => void onFile(e)} />
      </div>

      {busy && (
        <div data-migration-progress role="status" aria-live="polite" style={{ marginTop: 10, fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
          <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true" /> {busyText[busy]}
        </div>
      )}
      {notice && (
        <div
          data-migration-notice={notice.kind}
          role={notice.kind === 'error' ? 'alert' : 'status'}
          aria-live={notice.kind === 'error' ? 'assertive' : 'polite'}
          aria-atomic="true"
          style={{
            marginTop: 10,
            padding: '9px 12px',
            border: `1px solid ${notice.kind === 'error' ? 'var(--danger)' : 'var(--success)'}`,
            borderRadius: 8,
            background: 'var(--card-bg)',
            color: notice.kind === 'error' ? 'var(--danger)' : 'var(--success)',
            fontSize: 'var(--fs-m)',
            lineHeight: 1.6,
            display: 'flex',
            gap: 8,
            alignItems: 'flex-start',
            overflowWrap: 'anywhere',
          }}
        >
          {notice.kind === 'error' ? <AlertTriangle size={15} aria-hidden="true" style={{ flex: '0 0 auto', marginTop: 1 }} /> : <CheckCircle2 size={15} aria-hidden="true" style={{ flex: '0 0 auto', marginTop: 1 }} />}
          <span>{notice.text}</span>
        </div>
      )}
    </div>
  );
}

/** 关于：应用信息、版本更新（GitHub Releases 自动检测）、团队与开源协议 */
function AboutTab() {
  const [version, setVersion] = useState(APP_VERSION);

  // 回显真实版本：从后端 /update/version 读取（与 package.json 一致），失败回退编译期常量
  useEffect(() => {
    void (async () => {
      try {
        const r = await api.get<{ version: string }>('/update/version');
        if (r.version && r.version !== '0.0.0') setVersion(r.version);
      } catch { /* 接口异常时保留编译期常量，不影响页面展示 */ }
    })();
  }, []);

  return (
    <div style={{ maxWidth: 760 }}>
      {/* 关于页顶部原「应用信息简洁栏」替换为品牌名片；版本与许可状态以轻量浮层保留，
          下方只留一行应用标识与许可说明，邮箱由名片图承载，避免重复。 */}
      <div
        data-about-business-card="true"
        style={{
          marginTop: 12,
          position: 'relative',
          overflow: 'hidden',
          border: '1px solid var(--border)',
          borderRadius: 12,
          background: 'var(--brand-card-bg)',
          boxShadow: '0 16px 40px rgba(0, 0, 0, 0.22)',
        }}
      >
        <img
          src={aboutBusinessCard}
          alt="南屿轻舟 · 赛博朋克亚克力名片"
          style={{ display: 'block', width: '100%', height: 'auto' }}
        />
        <div
          aria-label={`当前版本 v${version}，MIT 开源许可`}
          style={{
            position: 'absolute', top: 12, right: 12, display: 'flex', alignItems: 'center', gap: 6,
            pointerEvents: 'none',
          }}
        >
          <span style={{
            padding: '5px 9px', borderRadius: 999, fontSize: 'var(--fs-xs)', fontWeight: 600,
            color: 'var(--brand-card-text)',
            background: 'rgba(3, 8, 20, 0.72)',
            border: '1px solid rgba(89, 196, 255, 0.55)',
            boxShadow: '0 0 18px rgba(89, 196, 255, 0.22)',
            backdropFilter: 'blur(8px)',
          }}>v{version}</span>
          <span style={{
            padding: '5px 8px', borderRadius: 999, fontSize: 'var(--fs-xs)',
            color: 'var(--brand-card-pink)',
            background: 'rgba(30, 4, 24, 0.72)',
            border: '1px solid rgba(255, 122, 205, 0.45)',
          }}>MIT</span>
        </div>
      </div>

      <div style={{
        marginTop: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 12px',
        fontSize: 'var(--fs-m)', color: 'var(--text-secondary)',
      }}>
        <span style={{ fontWeight: 600, color: 'var(--text)' }}>{APP_NAME}</span>
        <span>{APP_DESC}</span>
      </div>

      {/* 纵向 flex + gap 提供显式间距：两个文本都包 span，消除 JSX 换行产生的歧义空格 */}
      <div style={{ marginTop: 8, fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span>本应用基于 MIT 协议开源，界面组件使用开源图标库 lucide-react。</span>
        <span>如有问题与建议，请在项目仓库提交 Issue。</span>
      </div>

      {/* 版本更新模块：GitHub 仓库配置 + 自动检测最新 Release */}
      <UpdateSection />
    </div>
  );
}

/** 版本更新接口的展示配置（检查结果结构见 stores/updateCardStore） */
interface UpdateConfigView {
  /** 已保存的手动地址（空串＝未配置，回退内置地址） */
  repo: string;
  /** T02977：内置兜底地址 */
  builtinRepo: string;
  /** T02977：当前实际生效的地址来源 */
  source: 'manual' | 'builtin';
  tokenConfigured: boolean;
  tokenMasked: string;
}

/** 版本更新模块在途操作的类型（与 updateCardStore.busy 同口径） */
type UpdateBusy = 'save' | 'test' | 'check' | 'download' | 'install' | null;

const UPDATE_INPUT_STYLE: React.CSSProperties = {
  flex: 1, minWidth: 0, fontSize: 'var(--fs-m)', padding: '6px 10px',
  border: '1px solid var(--border-strong)', borderRadius: 6,
  background: 'var(--card-bg)', color: 'var(--text)', boxSizing: 'border-box',
};

/** 更新区按钮外观：主/次两种（模块级，避免组件内再挂一层闭包） */
function updateBtnStyle(primary: boolean): React.CSSProperties {
  return {
    fontSize: 'var(--fs-m)', padding: '6px 14px', borderRadius: 6, cursor: 'pointer',
    whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4,
    background: primary ? 'var(--accent)' : 'var(--card-bg)',
    color: primary ? 'var(--accent-text)' : 'var(--text)',
    border: primary ? 'none' : '1px solid var(--border-strong)',
  };
}

/** 更新区图标按钮外观：与文字按钮同色系，但收成 32×32 的方形热区；名称与功能靠 title/aria-label 承载 */
function updateIconBtnStyle(primary: boolean): React.CSSProperties {
  return {
    ...updateBtnStyle(primary),
    width: 32,
    height: 32,
    padding: 0,
    justifyContent: 'center',
    borderRadius: 8,
    boxSizing: 'border-box',
    flex: '0 0 auto',
  };
}

/** 更新按钮文案：在途阶段优先，其后才是半截包（«继续下载»）与默认态 */
function updateButtonLabel(busy: UpdateBusy, cancelledPart: number | null, pct: number | null | undefined, inFlight: boolean): string {
  const downloading = pct == null ? '下载中…' : `下载中 ${pct}%`;
  if (busy === 'download') return downloading;
  if (busy === 'install') return '正在安装…';
  if (inFlight) return downloading;
  if (cancelledPart === null) return '立即更新';
  return '继续下载';
}

/** 检查结果卡片外观：有更新时用成功色描边 + 浅底 */
function resultCardStyle(hasUpdate: boolean): React.CSSProperties {
  if (hasUpdate) {
    return {
      marginTop: 12, padding: 12, borderRadius: 6, fontSize: 'var(--fs-m)',
      border: '1px solid var(--success)', background: 'rgba(46, 125, 50, 0.06)',
    };
  }
  return { marginTop: 12, padding: 12, borderRadius: 6, fontSize: 'var(--fs-m)', border: '1px solid var(--border)', background: 'transparent' };
}

/** 「下载来源」一行文案（手动地址 / 内置地址 + 可选仓库名） */
function downloadSourceText(source: 'manual' | 'builtin', repo: string): string {
  const label = source === 'manual' ? '手动配置地址' : '内置地址';
  return repo ? `下载来源：${label} ${repo}` : `下载来源：${label}`;
}

/** 上次安装回执对账：成功给提示，失败落成可重试的回执条（无 Electron API 时自然跳过） */
async function reconcilePendingInstall(): Promise<void> {
  const desk = desktopApi();
  if (!desk?.getUpdatePendingResult) return;
  try {
    const r = await desk.getUpdatePendingResult();
    if (!r) return;
    if (r.status === 'installed') {
      const versionSuffix = r.targetVersion ? `（v${r.targetVersion}）` : '';
      updateCardStore.flash(`上次更新已安装完成${versionSuffix}，重启后即为新版本`);
      return;
    }
    updateCardStore.patch({ installError: { message: r.reason ?? '上次安装未生效', filePath: r.filePath ?? '', targetVersion: r.targetVersion ?? '' } });
  } catch { /* 无待回执时静默，不影响页面 */ }
}

/** 仓库地址/令牌表单与三个动作按钮（S3776 抽取，主组件只装配结果区） */
function UpdateConfigForm({ cfg, repoDraft, tokenDraft, busy, onRepoDraft, onTokenDraft, onSave, onTest, onCheck }: {
  readonly cfg: UpdateConfigView;
  readonly repoDraft: string;
  readonly tokenDraft: string;
  readonly busy: UpdateBusy;
  readonly onRepoDraft: (v: string) => void;
  readonly onTokenDraft: (v: string) => void;
  readonly onSave: () => void;
  readonly onTest: () => void;
  readonly onCheck: () => void;
}) {
  return (
    <>
      {/* 仓库地址 */}
      <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
        <label style={{ fontSize: 'var(--fs-m)', whiteSpace: 'nowrap' }} htmlFor="update-repo">仓库地址</label>
        <input
          id="update-repo"
          value={repoDraft}
          onChange={(e) => onRepoDraft(e.target.value)}
          placeholder={cfg.builtinRepo ? `留空使用内置地址 ${cfg.builtinRepo}` : 'owner/repo 或 https://github.com/owner/repo'}
          style={UPDATE_INPUT_STYLE}
        />
      </div>
      <div style={{ marginTop: 4, marginLeft: 64, fontSize: 'var(--fs-s, 12px)', color: 'var(--text-secondary)' }}>
        当前生效：{cfg.source === 'manual' ? `手动地址 ${cfg.repo}` : `内置地址 ${cfg.builtinRepo || '—'}`}
      </div>
      {/* 认证凭据（可选）：password 型避免旁观泄露；已配置时 placeholder 展示掩码 */}
      <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center' }}>
        <label style={{ fontSize: 'var(--fs-m)', whiteSpace: 'nowrap' }} htmlFor="update-token">访问令牌</label>
        <input
          id="update-token"
          type="password"
          value={tokenDraft}
          onChange={(e) => onTokenDraft(e.target.value)}
          placeholder={cfg.tokenConfigured ? `已配置（${cfg.tokenMasked}），留空表示不修改` : '可选：私有仓库填 GitHub Token（公开仓库留空）'}
          style={UPDATE_INPUT_STYLE}
          autoComplete="new-password"
        />
      </div>

      <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          onClick={onSave}
          disabled={busy !== null}
          title={busy === 'save' ? '保存配置 — 正在保存…' : '保存配置 — 仓库地址留空表示回退内置地址'}
          aria-label="保存更新配置"
          aria-busy={busy === 'save'}
          style={updateIconBtnStyle(true)}
        >
          <Save size={16} aria-hidden="true" />
        </button>
        <button
          onClick={onTest}
          disabled={busy !== null}
          title={busy === 'test' ? '测试连接 — 正在验证…' : '测试连接 — 验证地址可达并读取最新 Release 版本号；留空测试内置地址'}
          aria-label="测试 GitHub 连接"
          aria-busy={busy === 'test'}
          style={updateIconBtnStyle(false)}
        >
          <PlugZap size={16} aria-hidden="true" />
        </button>
        <button
          onClick={onCheck}
          disabled={busy !== null}
          title={busy === 'check' ? '检查更新 — 正在检查…' : '检查更新 — 拉取当前生效地址的最新 Release 并与当前版本比较'}
          aria-label="检查更新"
          aria-busy={busy === 'check'}
          style={updateIconBtnStyle(false)}
        >
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}

/** 下载进度：有总量的画真实百分比，无总量的画整条弱色（S3776 抽取，卡片侧只做装配） */
function UpdateProgressBlock({ view }: { readonly view: UpdateProgressView }) {
  let bar: React.ReactNode;
  if (view.showBar) {
    bar = <div style={{ height: '100%', width: `${view.pct}%`, background: 'var(--accent)', transition: 'width .2s' }} />;
  } else {
    // 总量未知：不画假百分比，用整条弱色表示「确实在跑」
    bar = <div style={{ height: '100%', width: '100%', background: 'var(--accent-soft, var(--border))', opacity: .45 }} />;
  }
  return (
    <div style={{ marginTop: 10 }} data-update-progress>
      <div style={{ height: 6, borderRadius: 3, background: 'var(--border-strong)', overflow: 'hidden' }}>
        {bar}
      </div>
      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', marginTop: 4 }}>
        {view.text}
      </div>
    </div>
  );
}

/** 检查结果卡片（发现更新 / 已是最新两态 + 下载与取消入口） */
function UpdateResultCard({ result, busy, downloadInFlight, cancelledPart, updateBtnLabel: label, progressView, onDownload, onCancelDownload, onOpenRelease }: {
  readonly result: UpdateCheckInfo;
  readonly busy: UpdateBusy;
  readonly downloadInFlight: boolean;
  readonly cancelledPart: number | null;
  readonly updateBtnLabel: string;
  readonly progressView: UpdateProgressView | null;
  readonly onDownload: () => void;
  readonly onCancelDownload: () => void;
  readonly onOpenRelease: () => void;
}) {
  return (
    <div style={resultCardStyle(result.hasUpdate)}>
      {result.hasUpdate ? (
        <>
          <div style={{ fontWeight: 600 }}>
            发现新版本：v{result.latestVersion}（当前 v{result.currentVersion}）
          </div>
          {result.publishedAt && (
            <div style={{ color: 'var(--text-secondary)', marginTop: 4 }}>
              发布时间：{result.publishedAt.slice(0, 10)}
            </div>
          )}
          <div style={{ color: 'var(--text-secondary)', marginTop: 4 }}>
            {downloadSourceText(result.source, result.repo)}
          </div>
          {result.changelog && (
            <div style={{ marginTop: 8, whiteSpace: 'pre-wrap', color: 'var(--text-secondary)', maxHeight: 220, overflowY: 'auto', lineHeight: 1.6 }}>
              {result.changelog}
            </div>
          )}
          <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button onClick={onDownload} disabled={downloadInFlight || busy === 'install'} title={cancelledPart === null ? '下载新版本 — 应用内下载安装包并静默安装重启' : '继续下载 — 从上次取消的断点续传'} aria-label="下载并静默安装新版本" style={updateBtnStyle(true)}>
              <Download size={13} />
              {/* T00878：按当前阶段给按钮友好文案 */}
              {label}
            </button>
            {/* T02071 缺口 1：下载中给出取消入口（取消保留 .part，可继续）；
                T02976 补：菜单发起的下载同样可在这里取消，不必回去找菜单 */}
            {downloadInFlight && (
              <button onClick={onCancelDownload} title="取消下载 — 中断本次下载并保留已下载部分，稍后可从断点继续" aria-label="取消当前下载" style={updateBtnStyle(false)}>
                <Ban size={13} /> 取消下载
              </button>
            )}
            <button onClick={onOpenRelease} title="查看 Release 页 — 浏览完整更新说明与历史版本" aria-label="查看 Release 页面" style={updateBtnStyle(false)}>
              <ExternalLink size={13} /> 查看发布页
            </button>
          </div>
          {/* T00878：下载进度——Electron 壳内下载时展示 received/total；
              T02976 补：菜单通道的下载同样在此显示（shownProgress 已按来源选好）；
              T02977 复验补：只要有下载在途就必有可见进度行（起步/无总量也不例外），
              否则「点了下载却什么都没提示」又回来了 */}
          {progressView && <UpdateProgressBlock view={progressView} />}
        </>
      ) : (
        <>
          <div>当前已是最新版本：v{result.currentVersion}（远端最新 v{result.latestVersion}）</div>
          <div style={{ color: 'var(--text-secondary)', marginTop: 4 }}>
            {downloadSourceText(result.source, result.repo)}
          </div>
        </>
      )}
    </div>
  );
}

/** 安装失败回执条：「重试安装」复用已下载的安装包（不重新下载） */
function UpdateInstallErrorCard({ error, busy, onRetry, onDismiss }: {
  readonly error: { message: string; filePath: string; targetVersion: string };
  readonly busy: UpdateBusy;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
}) {
  return (
    <div style={{
      marginTop: 12, padding: 12, borderRadius: 6, fontSize: 'var(--fs-m)',
      border: '1px solid var(--danger)', background: 'rgba(198, 40, 40, 0.06)',
    }}>
      <div style={{ fontWeight: 600 }}>安装失败：{error.message}</div>
      <div style={{ color: 'var(--text-secondary)', marginTop: 4 }}>
        当前版本未改变，应用仍在运行。安装包已保留{error.filePath ? `（${error.filePath}）` : ''}，可直接重试。
      </div>
      <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button onClick={onRetry} disabled={busy !== null || !error.filePath} title="重试安装 — 用已下载的安装包重新静默安装" aria-label="重试安装新版本" style={updateBtnStyle(true)}>
          <RotateCcw size={13} /> 重试安装
        </button>
        <button onClick={onDismiss} title="关闭提示" aria-label="关闭安装失败提示" style={updateBtnStyle(false)}>关闭</button>
      </div>
    </div>
  );
}

/** 版本更新模块：仓库地址 + 可选 Token 配置（加密存储、不回显明文），一键检测 GitHub 最新 Release。
 *  T02977：手动仓库地址会覆盖菜单内置下载地址；留空＝回退内置地址。
 *  T02977 复验补：在途下载/检查结果/失败回执一律取自 updateCardStore——切页回来现场还在，
 *  进度也不会因为组件卸载而看不见。 */
function UpdateSection() {
  const [cfg, setCfg] = useState<UpdateConfigView>({ repo: '', builtinRepo: '', source: 'builtin', tokenConfigured: false, tokenMasked: '' });
  const [repoDraft, setRepoDraft] = useState('');
  const [tokenDraft, setTokenDraft] = useState('');
  const card = useSyncExternalStore(updateCardStore.subscribe, updateCardStore.getSnapshot);
  const { busy, result, cancelledPart, installError, notice } = card;

  const flash = (msg: string) => updateCardStore.flash(msg);
  // busy/result 也归 store：切页回来仍知道「正在下载」还是「空闲」
  const setBusy = updateCardStore.setBusy;
  const setResult = updateCardStore.setResult;

  // T02976 补 → T02977 复验补：现场改由 store 持有。挂载时只保证「进度订阅在位 + 恢复正在进行的那条下载」，
  // 组件卸载不再拆订阅、也不再丢进度（菜单自驱、切页、刷新回来都仍是同一份现场）。
  useEffect(() => { updateCardStore.attach(); }, []);

  // 提示条仍保持「5 秒自动消失」的旧观感：文案存在 store 里（切页不丢），消失计时归界面
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => updateCardStore.clearNotice(), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  // T02071：安装成功时应用被安装器接管退出，当场收不到回执——下次启动向主进程对账取回，
  // 成功给一条提示，失败直接进入可重试的回执条（浏览器环境无该 API，自然跳过）
  useEffect(() => { void reconcilePendingInstall(); }, []);

  useEffect(() => {
    void (async () => {
      try {
        const c = await api.get<UpdateConfigView>('/update/config');
        setCfg(c);
        setRepoDraft(c.repo);
      } catch { /* 配置读取失败不阻塞页面，检查更新时会有明确提示 */ }
    })();
  }, []);

  /** 保存配置：token 留空=不改动已保存值；填入新值=覆盖；私有仓库才需要 Token */
  async function doSave() {
    try {
      setBusy('save');
      const body: Record<string, string> = { repo: repoDraft };
      if (tokenDraft.trim()) body.token = tokenDraft.trim();
      const c = await api.post<UpdateConfigView>('/update/config', body);
      setCfg(c);
      setRepoDraft(c.repo);
      setTokenDraft('');
      flash('配置已保存');
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  /** 连通性测试：用当前表单草稿验证仓库可达（不落库）；留空则测试内置地址 */
  async function doTest() {
    const targetRepo = repoDraft.trim() || cfg.builtinRepo;
    const sourceLabel = repoDraft.trim() ? '手动地址' : '内置地址';
    try {
      setBusy('test');
      const r = await api.post<{ ok: boolean; latestVersion?: string; error?: string }>('/update/test', { repo: targetRepo, token: tokenDraft || undefined });
      flash(r.ok
        ? `连接成功（${sourceLabel} ${targetRepo}），最新 Release 版本：v${r.latestVersion}`
        : `连接失败：${r.error ?? '未知错误'}`);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  /** 检查更新：与当前版本比较，展示最新版本、更新日志与下载入口 */
  async function doCheck() {
    try {
      setBusy('check');
      setResult(null);
      const r = await api.post<UpdateCheckInfo>('/update/check', { force: true });
      setResult(r);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  // T00878：应用内一键下载更新包并静默安装（仅 Electron 壳；浏览器环境仍回退 window.open）
  // T02071：下载阶段可中途取消（保留 .part，再点续传）；安装阶段回收退出码，失败给回执条 + 重试
  // T02977 复验补：链路本体搬进 updateCardStore——组件卸载不再打断下载，回来仍看得见进度与取消入口
  async function doDownload() {
    if (!result?.hasUpdate) return;
    const desk = desktopApi();
    if (!desk?.downloadUpdate || !desk.installUpdate) { window.open(result.downloadUrl, '_blank'); return; }
    await updateCardStore.downloadAndInstall(result);
  }

  /** T02071：下载中途取消——断连但保留 .part；结果经 store 的 await 收口为「继续下载」态 */
  async function doCancelDownload() {
    await updateCardStore.cancelDownload();
  }

  /** T02071：安装独立成入口——「重试安装」复用已下载的安装包，不重新下载 */
  async function runInstall(filePath: string, targetVersion: string) {
    await updateCardStore.install(filePath, targetVersion);
  }

  // T00878：按当前阶段给更新按钮友好文案（T02071 增加「继续下载」与取消入口）
  // T02976 补：菜单发起的下载也走同一套按钮/进度呈现，文案上标明来源
  const shownProgress = shownProgressOf(card);
  // T02977 复验补：进度视图走单源纯函数——起步（还没收到首帧）与无总量也都有话可说
  const progressView = shownProgress ? updateProgressView(shownProgress) : null;
  // 下载在途（含刚点下去、主进程还没回第一帧）——这一段此前界面只有按钮文案，容易被当成「没反应」
  const downloadInFlight = busy === 'download' || (card.externalDl !== null && isInFlightStatus(card.externalDl.status));
  const updateBtnLabel = updateButtonLabel(busy, cancelledPart, progressView?.pct, downloadInFlight);

  return (
    <div style={{ marginTop: 14, padding: 16, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--card-bg)' }}>
      <div style={{ fontSize: 'var(--fs-l)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}><RefreshCw size={14} /> 版本更新</div>
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginTop: 4 }}>
        通过 GitHub Releases 自动检测新版本。菜单「帮助 → 检查在线更新」默认使用内置地址；下方手动填写的仓库地址会覆盖内置地址，留空则回退内置地址
        {cfg.builtinRepo ? `（内置：${cfg.builtinRepo}）` : ''}。公开仓库无需认证；私有仓库请配置具有读取权限的 Token（加密存储，不会回显明文）。
      </div>

      <UpdateConfigForm cfg={cfg} repoDraft={repoDraft} tokenDraft={tokenDraft} busy={busy}
        onRepoDraft={setRepoDraft} onTokenDraft={setTokenDraft}
        onSave={() => void doSave()} onTest={() => void doTest()} onCheck={() => void doCheck()} />

      {/* 检查结果卡片 */}
      {result && (
        <UpdateResultCard result={result} busy={busy} downloadInFlight={downloadInFlight} cancelledPart={cancelledPart}
          updateBtnLabel={updateBtnLabel} progressView={progressView}
          onDownload={() => void doDownload()} onCancelDownload={() => void doCancelDownload()}
          onOpenRelease={() => window.open(result.releaseUrl, '_blank')} />
      )}

      {/* T02071 缺口 2：安装失败回执条——当场失败或下次启动对账为失败都会出现在这里，
          应用保持存活，「重试安装」复用已下载的安装包（不重新下载） */}
      {installError && (
        <UpdateInstallErrorCard error={installError} busy={busy}
          onRetry={() => void runInstall(installError.filePath, installError.targetVersion)}
          onDismiss={() => updateCardStore.patch({ installError: null })} />
      )}

      {notice && <div style={{ marginTop: 8, fontSize: 'var(--fs-m)', color: 'var(--accent)' }}>{notice}</div>}
    </div>
  );
}