import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, formatApiError } from '../api/client';
import { useProjectList } from '../ui/projectList';
import { applyDeepLink } from '../ui/deepLink';
import { focusSettingsTab } from '../ui/settingsTabs';
import './cicdPage.css';

/**
 * T06690~T06699（十一期 PRD-Jenkins CI/CD 集成 §5.2 / FR-8~FR-10）：
 * CI/CD 列表、KPI、筛选、构建触发/轮询、详情抽屉（阶段条/日志/历史/产物）、
 * 中止、编辑、删除与键盘焦点管理。
 */

interface JobDto {
  id: string; productId: string; productName: string; environment: string;
  jobName: string; jobFullName: string; repoUrl: string; branch: string;
  /** T06857（P1）：模板升级提示字段 */
  templateVersion?: string; currentTemplateVersion?: string; templateUpgradeAvailable?: boolean;
  installDir: string; scriptPath: string; nodeLabel: string; template: string;
  stages: Record<string, boolean>; status: string; lastBuildId: string | null;
  latestBuild?: BuildDto | null;
  createdAt: string; updatedAt: string;
}
interface BuildStage { name: string; status: string; startedAt?: string; durationMs?: number }
interface BuildDto {
  id: string; jobId: string; queueId: string | null; buildNumber: number | null;
  status: string; stageSource: string; params: Record<string, unknown>; stages: BuildStage[];
  startedAt: string | null; finishedAt: string | null; durationMs: number | null;
  logTail: string; logLineCount: number; logStartLine?: number; logOffset?: number;
  logRedactedCount?: number; logStale?: boolean;
  errorCode: string | null; errorMessage: string | null;
  errorHint: string | null; abortRequestedAt: string | null; abortConfirmedAt: string | null;
  createdAt: string; updatedAt: string; redactedCount?: number;
}
interface Kpi {
  total: number; queue: number; running: number; success: number; failure: number;
  aborted: number; todaySuccess: number; todayFailure: number; avgDurationMs: number;
}
interface JobDetail { job: JobDto; script: string; scriptCustomized?: boolean; builds: BuildDto[]; kpi: Kpi }
interface SettingsView { configured: boolean; healthy: boolean; url: string; jobPrefix: string; pollSec?: number }
interface ArtifactDto { id: string; name: string; path: string; url: string; sizeBytes: number; kind: string }

interface EditDraft {
  job: JobDto; branch: string; installDir: string; nodeLabel: string; scriptPath: string;
  script: string; scriptDirty: boolean; scriptCustomized: boolean;
}

function editParamsChanged(edit: EditDraft): boolean {
  return edit.branch !== edit.job.branch
    || edit.installDir.replaceAll('\\', '/') !== edit.job.installDir.replaceAll('\\', '/')
    || edit.nodeLabel !== edit.job.nodeLabel
    || edit.scriptPath !== edit.job.scriptPath;
}

const STAGE_NAMES = ['代码拉取', 'Maven 打包', 'Sonar 扫描', '备份', '上传', '配置替换', 'Redis 启动', 'Zookeeper 启动', 'bemp-served 启动'];
const STATUS_TEXT: Record<string, string> = {
  idle: '未构建', queue: '排队', running: '构建中', success: '成功', failure: '失败', aborted: '已中止', unknown: '结果未知',
};
const STAGE_STATUS_TEXT: Record<string, string> = {
  SUCCESS: '成功', FAILURE: '失败', RUNNING: '构建中', PENDING: '待执行', ABORTED: '已中止', SKIPPED: '已跳过',
  success: '成功', failure: '失败', running: '构建中', pending: '待执行', aborted: '已中止', skipped: '已跳过',
};
const STATUS_CLASS: Record<string, string> = {
  idle: 'idle', queue: 'queue', running: 'running', success: 'success', failure: 'failure', aborted: 'aborted', unknown: 'unknown',
};

/** 打包态是 app:// 单页应用，绝对路径锚点会触发整页导航（dist/settings 不存在 → ENOENT），
 *  统一改走深链：先写 Jenkins 页签，再切设置一级菜单。 */
function goJenkinsSettings(): void {
  focusSettingsTab('jenkins');
  applyDeepLink({ projectId: '', tab: 'settings' });
}

function goReportCenter(): void {
  applyDeepLink({ projectId: '', tab: 'report' });
}

function fmtDuration(ms: number | null): string {
  if (!ms || ms < 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}
function fmtTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function fmtBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '大小未知';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function statusOf(job: JobDto, latest?: BuildDto): string {
  return latest?.status ?? job.status ?? 'idle';
}
function latestBuild(builds: BuildDto[], job: JobDto): BuildDto | undefined {
  if (job.latestBuild !== undefined) return job.latestBuild ?? undefined;
  return builds.find((b) => b.jobId === job.id);
}

function StatusPill({ status }: { readonly status: string }) {
  return <span className={`cicd-status ${STATUS_CLASS[status] ?? 'unknown'}`} data-status={status}><i aria-hidden="true" />{STATUS_TEXT[status] ?? status}</span>;
}

export function CicdPage() {
  const { projects } = useProjectList();
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [jobs, setJobs] = useState<JobDto[]>([]);
  const [builds, setBuilds] = useState<BuildDto[]>([]);
  const [kpi, setKpi] = useState<Kpi | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [product, setProduct] = useState('');
  const [env, setEnv] = useState('');
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const [drawer, setDrawer] = useState<{ detail: JobDetail; build: BuildDto | null } | null>(null);
  const [drawerTab, setDrawerTab] = useState<'log' | 'history' | 'artifacts'>('log');
  const [drawerLog, setDrawerLog] = useState<{ text: string; redacted: number; startLine: number }>({ text: '', redacted: 0, startLine: 1 });
  const [artifacts, setArtifacts] = useState<ArtifactDto[]>([]);
  const [artifactsError, setArtifactsError] = useState('');
  const [drawerError, setDrawerError] = useState('');
  const [drawerLogError, setDrawerLogError] = useState('');
  const [logRetry, setLogRetry] = useState(0);
  const [autoFollow, setAutoFollow] = useState(true);
  const [edit, setEdit] = useState<EditDraft | null>(null);
  const [editError, setEditError] = useState('');
  const editTriggerRef = useRef<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    setError('');
    try {
      const [j, b, s] = await Promise.all([
        api.get<{ jobs: JobDto[] }>('/jenkins/jobs'),
        api.get<{ builds: BuildDto[]; kpi: Kpi }>('/jenkins/builds?limit=200'),
        api.get<SettingsView>('/settings/jenkins'),
      ]);
      setJobs(j.jobs); setBuilds(b.builds); setKpi(b.kpi); setSettings(s);
    } catch (e) {
      setError(formatApiError(e));
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const productJobs = useMemo(
    () => (product ? jobs.filter((j) => j.productId === product) : jobs),
    [jobs, product],
  );
  const filtered = useMemo(() => productJobs.filter((j) => {
    if (env && j.environment !== env) return false;
    const l = latestBuild(builds, j);
    if (status && statusOf(j, l) !== status) return false;
    if (query.trim() && !j.jobFullName.toLowerCase().includes(query.trim().toLowerCase())) return false;
    return true;
  }), [productJobs, builds, env, status, query]);
  const hasFilters = Boolean(product || env || status || query.trim());

  const canWrite = Boolean(settings?.configured && settings?.healthy);

  function clearFilters(): void {
    setProduct(''); setEnv(''); setStatus(''); setQuery('');
  }

  async function runJob(job: JobDto): Promise<void> {
    const inDrawer = drawer?.detail.job.id === job.id;
    setBusy(`run-${job.id}`);
    if (inDrawer) { setDrawerError(''); } else { setError(''); }
    try {
      const b = await api.post<BuildDto>(`/jenkins/jobs/${job.id}/build`, {});
      setToast(`已触发 ${job.jobFullName} · 队列 ${b.queueId ?? '已提交'}`);
      if (inDrawer) setDrawer((prev) => (prev && prev.detail.job.id === job.id ? { ...prev, build: b } : prev));
      await refresh();
    } catch (e) {
      const msg = formatApiError(e);
      if (inDrawer) setDrawerError(msg); else setError(msg);
    } finally { setBusy(''); }
  }

  async function openDetail(job: JobDto, trigger?: HTMLElement): Promise<void> {
    triggerRef.current = trigger ?? null;
    setError(''); setDrawerError(''); setDrawerLogError(''); setLogRetry(0);
    try {
      const d = await api.get<JobDetail>(`/jenkins/jobs/${job.id}`);
      const b = d.builds[0] ?? null;
      setDrawer({ detail: d, build: b });
      setDrawerTab('log');
      setDrawerLog({ text: b?.logTail ?? '', redacted: 0, startLine: b?.logStartLine ?? 1 });
    } catch (e) { setError(formatApiError(e)); }
  }

  useEffect(() => {
    if (!drawer) return undefined;
    closeRef.current?.focus();
    const main = document.querySelector('main');
    main?.setAttribute('inert', '');
    return () => {
      main?.removeAttribute('inert');
      triggerRef.current?.focus();
    };
  }, [drawer?.detail.job.id]); // 只在打开/切换 Job 时移动焦点

  // T06691：列表有活动构建时 10s 轻量刷新；页面隐藏时暂停，避免后台打爆 Jenkins
  const anyActive = jobs.some((j) => ['queue', 'running'].includes(statusOf(j, latestBuild(builds, j))));
  useEffect(() => {
    if (!anyActive) return undefined;
    const timer = globalThis.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 10000);
    return () => globalThis.clearInterval(timer);
  }, [anyActive, refresh]);

  // T06691：运行中轮询；默认 5s，可在设置中调整（3~30s）。页面隐藏时暂停（R6）。
  const pollMs = Math.max(3, Math.min(30, settings?.pollSec ?? 5)) * 1000;
  useEffect(() => {
    const b = drawer?.build;
    if (!b || !['queue', 'running'].includes(b.status)) return undefined;
    const timer = globalThis.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void api.post<BuildDto>(`/jenkins/builds/${b.id}/poll`, {}).then((next) => {
        setDrawer((prev) => (prev ? { ...prev, build: next } : prev));
        if (['success', 'failure', 'aborted', 'unknown'].includes(next.status)) void refresh();
      }).catch(() => { /* 轮询失败保留旧状态，下一轮再试 */ });
    }, pollMs);
    return () => globalThis.clearInterval(timer);
  }, [drawer?.build?.id, drawer?.build?.status, pollMs, refresh]);

  // T06693/T06694：日志按需读取；构建每次更新（updatedAt/构建号/状态）都重取增量。
  // T06857（P1）：运行中改由 SSE 增量推送，这里只负责非活跃构建的首帧/终态完整尾 500 行。
  const buildActive = Boolean(drawer?.build && ['queue', 'running'].includes(drawer.build.status));
  useEffect(() => {
    if (!drawer || drawerTab !== 'log' || !drawer.build?.id || buildActive) return;
    let alive = true;
    setDrawerLogError('');
    void api.get<BuildDto & { redactedCount: number }>(`/jenkins/builds/${drawer.build.id}/log`)
      .then((r) => { if (alive) setDrawerLog({ text: r.logTail, redacted: r.redactedCount, startLine: r.logStartLine ?? 1 }); })
      .catch((e) => { if (alive) setDrawerLogError(formatApiError(e)); });
    return () => { alive = false; };
  }, [drawer?.build?.id, drawer?.build?.buildNumber, drawer?.build?.status, drawer?.build?.updatedAt, drawerTab, logRetry, buildActive]);

  // T06857（P1）：运行中构建订阅日志 SSE；服务端 2s 推送一次，终态推 end 后关闭。
  // end 时主动 poll 一次把抽屉状态收口（日志先到、状态后到是常态，不能等 5s 的轮询拍）。
  useEffect(() => {
    if (!drawer?.build?.id || drawerTab !== 'log' || !buildActive) return undefined;
    const buildId = drawer.build.id;
    return api.openJenkinsLogStream(buildId, {
      onLog: (p) => {
        setDrawerLogError('');
        setDrawerLog({ text: p.logTail, redacted: p.redactedCount ?? p.logRedactedCount ?? 0, startLine: p.logStartLine ?? 1 });
      },
      onEnd: () => {
        void api.post<BuildDto>(`/jenkins/builds/${buildId}/poll`, {})
          .then((next) => {
            setDrawer((prev) => (prev ? { ...prev, build: next } : prev));
            void refresh();
          })
          .catch(() => { void refresh(); });
      },
      onError: (p) => setDrawerLogError(p.error ?? '日志流中断，可重新打开详情重试'),
    });
  }, [drawer?.build?.id, drawerTab, buildActive, refresh]);

  useEffect(() => {
    if (!drawer || drawerTab !== 'artifacts' || !drawer.build?.id) return;
    let alive = true;
    setArtifacts([]);
    setArtifactsError('');
    void api.get<{ artifacts: ArtifactDto[] }>(`/jenkins/builds/${drawer.build.id}/artifacts`)
      .then((r) => { if (alive) setArtifacts(r.artifacts); })
      .catch((e) => { if (alive) setArtifactsError(formatApiError(e)); });
    return () => { alive = false; };
  }, [drawer?.build?.id, drawer?.build?.updatedAt, drawerTab]);

  useEffect(() => {
    if (autoFollow && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [drawerLog.text, autoFollow]);

  function onDrawerKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (e.key === 'Escape') { e.preventDefault(); setDrawer(null); return; }
    if (e.key !== 'Tab') return;
    const nodes = drawerRef.current?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if (!nodes || nodes.length === 0) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  async function abortBuild(): Promise<void> {
    const b = drawer?.build;
    if (!b) return;
    if (!globalThis.confirm(`确定中止构建 #${b.buildNumber ?? '（排队）'}？已执行的阶段不会回滚。`)) return;
    setBusy('abort'); setDrawerError('');
    try {
      const next = await api.post<BuildDto>(`/jenkins/builds/${b.id}/abort`, {});
      setDrawer((prev) => (prev ? { ...prev, build: next } : prev));
      setToast(next.status === 'aborted' ? '已中止构建' : '已发送中止请求');
      await refresh();
    } catch (e) { setDrawerError(formatApiError(e)); }
    finally { setBusy(''); }
  }

  function closeEdit(): void {
    setEdit(null); setEditError('');
  }

  async function openEdit(job: JobDto, trigger?: HTMLElement): Promise<void> {
    editTriggerRef.current = trigger ?? null;
    setError(''); setEditError('');
    try {
      const detail = await api.get<JobDetail>(`/jenkins/jobs/${job.id}`);
      setEdit({
        job: detail.job, branch: detail.job.branch, installDir: detail.job.installDir,
        nodeLabel: detail.job.nodeLabel, scriptPath: detail.job.scriptPath,
        script: detail.script, scriptDirty: false, scriptCustomized: Boolean(detail.scriptCustomized),
      });
    } catch (e) { setError(formatApiError(e)); }
  }

  async function regenerateEditScript(): Promise<void> {
    if (!edit) return;
    if (edit.scriptDirty && !globalThis.confirm('重新生成会丢弃当前手工修改的 Jenkinsfile，继续？')) return;
    setBusy('edit-preview'); setEditError('');
    try {
      const r = await api.post<{ script: string; validation: { ok: boolean } }>('/jenkins/preview', {
        productName: edit.job.productName,
        repoUrl: edit.job.repoUrl,
        branch: edit.branch,
        installDir: edit.installDir,
        scriptPath: edit.scriptPath,
        nodeLabel: edit.nodeLabel,
        environment: edit.job.environment,
        template: edit.job.template,
        stageEnabled: edit.job.stages,
      });
      if (!r.validation.ok) {
        setEditError('按当前参数生成的脚本未通过校验，请检查分支、安装目录与节点标签');
        return;
      }
      setEdit({ ...edit, script: r.script, scriptDirty: false, scriptCustomized: false });
      setToast('已按当前参数重新生成 Jenkinsfile');
    } catch (e) { setEditError(formatApiError(e)); }
    finally { setBusy(''); }
  }

  async function saveEdit(): Promise<void> {
    if (!edit) return;
    const paramsChanged = editParamsChanged(edit);
    if (edit.scriptCustomized && paramsChanged && !edit.scriptDirty) {
      if (!globalThis.confirm('该 Job 当前使用自定义 Jenkinsfile。继续保存会按新参数重新生成脚本，并覆盖你的自定义内容。确定继续？')) return;
    }
    if (edit.scriptDirty && paramsChanged) {
      if (!globalThis.confirm('参数已修改，但 Jenkinsfile 是手工编辑的。保存后脚本中的变量不会自动同步，可能出现配置漂移。仍要保存自定义脚本？')) return;
    }
    // 手工改过脚本 -> custom；否则自定义脚本且参数未变 -> 原样保留；
    // 其余情况交给服务端按当前参数重渲染，避免把旧脚本再次写回 config.xml。
    let scriptMode: 'custom' | 'regenerate';
    let script: string | undefined;
    if (edit.scriptDirty) {
      scriptMode = 'custom'; script = edit.script;
    } else if (edit.scriptCustomized && !paramsChanged) {
      scriptMode = 'custom'; script = edit.script;
    } else {
      scriptMode = 'regenerate';
    }
    setBusy('edit'); setEditError('');
    try {
      await api.patch(`/jenkins/jobs/${edit.job.id}`, {
        branch: edit.branch, installDir: edit.installDir, nodeLabel: edit.nodeLabel,
        scriptPath: edit.scriptPath, scriptMode, ...(script !== undefined ? { script } : {}),
      });
      setToast(paramsChanged && scriptMode === 'regenerate' ? 'Job 配置已更新，Jenkinsfile 已按新参数生成' : 'Job 配置已更新');
      closeEdit();
      await refresh();
    } catch (e) { setEditError(formatApiError(e)); }
    finally { setBusy(''); }
  }

  async function removeJob(job: JobDto): Promise<void> {
    if (!globalThis.confirm(`删除「${job.jobFullName}」会同时删除 Jenkins 构建历史，且不可恢复。确定继续？`)) return;
    setBusy(`del-${job.id}`);
    try {
      await api.del(`/jenkins/jobs/${job.id}`, { confirm: true });
      setToast('Job 已删除');
      await refresh();
    } catch (e) { setError(formatApiError(e)); }
    finally { setBusy(''); }
  }

  async function copyWebhook(): Promise<void> {
    if (!drawer?.detail.job.id) return;
    try {
      await navigator.clipboard.writeText(`${globalThis.location.origin}/api/jenkins/webhook/${drawer.detail.job.id}`);
      setToast('Webhook 地址已复制');
    } catch { setToast('复制失败，请手动选择地址'); }
  }

  async function copyLog(): Promise<void> {
    try { await navigator.clipboard.writeText(drawerLog.text); setToast('日志已复制'); }
    catch { setError('复制失败，请手动选择日志文本'); }
  }

  return (
    <div className="cicd-page" data-t06690="cicd-list">
      <div className="cicd-head">
        <div>
          <h2>CI/CD</h2>
          <p>Job 列表、构建历史、阶段进度与日志；脚本编辑请回能力中心「Jenkins 流程编排」。</p>
        </div>
        <div className="cicd-head-actions">
          <button type="button" className="cicd-btn" onClick={goReportCenter}>去能力中心建流水线</button>
          <button type="button" className="cicd-btn" onClick={() => void refresh()}>刷新</button>
        </div>
      </div>

      {!canWrite && (
        <div className="cicd-banner" role="status">
          <b>Jenkins 环境未就绪</b>：{settings ? (settings.configured ? '配置已保存但四项检测未全部通过。' : '尚未保存 Jenkins 配置。') : '正在读取配置…'}
          <button type="button" className="cicd-link-btn" onClick={goJenkinsSettings}>去设置</button>
        </div>
      )}
      {error && <div className="cicd-error" role="alert">{error}<button type="button" onClick={() => setError('')}>关闭</button></div>}
      {toast && <div className="cicd-toast" role="status">{toast}<button type="button" onClick={() => setToast('')}>×</button></div>}

      <div className="cicd-kpi" data-t06690="kpi">
        {[
          ['运行中', String(kpi?.running ?? 0), '运行中任务数'],
          ['今日成功', String(kpi?.todaySuccess ?? 0), '今日已完成成功构建'],
          ['今日失败', String(kpi?.todayFailure ?? 0), '今日已完成失败构建'],
          ['平均耗时', fmtDuration(kpi?.avgDurationMs ?? 0), '近 7 天已完成构建'],
        ].map(([label, value, hint]) => (
          <div className="cicd-kpi-card" key={label} title={hint}><span>{label}</span><b>{value}</b></div>
        ))}
      </div>

      <div className="cicd-filters">
        <label>产品<select value={product} onChange={(e) => setProduct(e.target.value)}><option value="">全部产品</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>环境<select value={env} onChange={(e) => setEnv(e.target.value)}><option value="">全部环境</option>{['dev', 'test', 'staging', 'prod'].map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
        <label>状态<select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">全部状态</option>{Object.entries(STATUS_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="cicd-search">搜索 Job 名<input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="输入 Job 名筛选" /></label>
      </div>

      {loading ? <div className="cicd-empty">加载中…</div> : filtered.length === 0 && !error ? (
        <div className="cicd-empty" data-t06690="empty">
          <div className="cicd-empty-art" aria-hidden="true">⌁</div>
          <b>{productJobs.length === 0 ? '还没有流水线' : '没有符合筛选的 Job'}</b>
          <span>{productJobs.length === 0 ? '去能力中心用五步向导创建第一条 Jenkins 流水线。' : '调整产品/环境/状态或清空搜索。'}</span>
          {productJobs.length === 0 ? (
            <button type="button" className="cicd-btn primary" onClick={goReportCenter}>去能力中心建第一条流水线</button>
          ) : (
            <button type="button" className="cicd-btn" onClick={clearFilters}>清空筛选</button>
          )}
        </div>
      ) : (
        <div className="cicd-table-wrap">
          <table className="cicd-table">
            <thead><tr><th>Job 名</th><th>产品</th><th>环境</th><th>最近构建</th><th>状态</th><th>耗时</th><th>完成时间</th><th>操作</th></tr></thead>
            <tbody>
              {filtered.map((j) => {
                const l = latestBuild(builds, j);
                const st = statusOf(j, l);
                return (
                  <tr key={j.id} data-t06690="job-row" data-status={st}>
                    <td className="cicd-job">
                      <b>{j.jobFullName}</b>
                      <span title={j.repoUrl}>{j.branch}</span>
                      {j.templateUpgradeAvailable && (
                        <span
                          data-t06857="template-upgrade"
                          title={`创建时模板 ${j.templateVersion}，当前模板 ${j.currentTemplateVersion}；重新编辑并保存即可升级`}
                          style={{ marginLeft: 6, padding: '0 6px', borderRadius: 999, border: '1px solid var(--warning)', color: 'var(--warning)', fontSize: 'var(--fs-xs)', whiteSpace: 'nowrap' }}
                        >
                          模板可升级
                        </span>
                      )}
                    </td>
                    <td>{j.productName}</td><td>{j.environment}</td>
                    <td>{l?.buildNumber ? `#${l.buildNumber}` : (j.status === 'idle' ? '—' : `#${j.lastBuildId ? '…' : '—'}`)}</td>
                    <td><StatusPill status={st} /></td>
                    <td>{fmtDuration(l?.durationMs ?? null)}</td>
                    <td>{fmtTime(l?.finishedAt ?? null)}</td>
                    <td className="cicd-actions">
                      <button type="button" className="cicd-btn sm" disabled={!canWrite || busy === `run-${j.id}` || ['queue', 'running'].includes(st)} onClick={() => void runJob(j)}>{busy === `run-${j.id}` ? '触发中…' : '构建'}</button>
                      <button type="button" className="cicd-btn sm" onClick={(e) => void openDetail(j, e.currentTarget)}>详情</button>
                      <button type="button" className="cicd-btn sm" disabled={!canWrite} onClick={(e) => void openEdit(j, e.currentTarget)}>编辑</button>
                      <button type="button" className="cicd-btn sm danger" disabled={!canWrite || busy === `del-${j.id}` || ['queue', 'running'].includes(st)} onClick={() => void removeJob(j)}>删除</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {drawer && createPortal(
        <div className="cicd-drawer-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) setDrawer(null); }}>
          <div ref={drawerRef} className="cicd-drawer" role="dialog" aria-modal="true" aria-label={`构建详情 ${drawer.detail.job.jobFullName}`} onKeyDown={onDrawerKeyDown} data-t06693="drawer">
            <div className="cicd-drawer-head">
              <div>
                <h3>{drawer.detail.job.jobFullName}</h3>
                <div className="cicd-drawer-meta">
                  <span>{drawer.build?.buildNumber ? `#${drawer.build.buildNumber}` : '尚未构建'}</span>
                  <StatusPill status={drawer.build?.status ?? 'idle'} />
                  <span>分支 {String(drawer.build?.params?.GIT_BRANCH ?? drawer.detail.job.branch)}</span>
                  <span>手动触发</span>
                  <span>{fmtDuration(drawer.build?.durationMs ?? null)}</span>
                </div>
              </div>
              <button ref={closeRef} type="button" className="cicd-btn sm" aria-label="关闭构建详情" onClick={() => setDrawer(null)}>关闭</button>
            </div>

            {drawerError && <div className="cicd-build-error" role="alert">{drawerError}<button type="button" className="cicd-link-btn" onClick={() => setDrawerError('')}>关闭</button></div>}
            <div className="cicd-stagebar" aria-label="阶段进度" data-t06692="stagebar" data-stage-source={drawer.build?.stageSource ?? 'unknown'}>
              {(drawer.build?.stages.length ? drawer.build.stages : STAGE_NAMES.map((name) => ({ name, status: 'pending' }))).map((s, i) => (
                <div key={`${s.name}-${i}`} className={`cicd-stage ${s.status}`} title={`${s.name} · ${STAGE_STATUS_TEXT[s.status] ?? s.status}`}>
                  <span className="cicd-stage-node" aria-hidden="true" />
                  <span className="cicd-stage-name">{s.name}</span>
                </div>
              ))}
            </div>
            <div className="cicd-stage-hint">阶段来源：{drawer.build?.stageSource ?? '尚无构建'}（wfapi → Blue Ocean → 日志标记降级）</div>

            <div className="cicd-tabs" role="tablist">
              {(['log', 'history', 'artifacts'] as const).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={drawerTab === k} className={drawerTab === k ? 'active' : ''} onClick={() => setDrawerTab(k)}>
                  {k === 'log' ? '日志' : k === 'history' ? '历史' : '产物'}
                </button>
              ))}
              <span className="cicd-tabs-spacer" />
              {drawerTab === 'log' && <label className="cicd-follow"><input type="checkbox" checked={autoFollow} onChange={(e) => setAutoFollow(e.target.checked)} />自动跟随</label>}
            </div>

            {drawerTab === 'log' && (
              <div className="cicd-log-pane">
                {drawerLogError && (
                  <div className="cicd-build-error" role="alert">
                    <span>{drawerLogError}</span>
                    <button type="button" className="cicd-btn sm" onClick={() => setLogRetry((n) => n + 1)}>重试日志</button>
                  </div>
                )}
                {!drawer.build?.buildNumber ? (
                  <div className="cicd-muted">{drawer.build?.status === 'queue' ? '构建排队中，尚无日志。' : '尚未构建，不显示伪造日志。'}</div>
                ) : (
                  <>
                    {drawerLog.redacted > 0 && <div className="cicd-redact">已脱敏 {drawerLog.redacted} 处敏感值（Token/密码等显示为 ***）</div>}
                    {drawer.build?.logStale && <div className="cicd-muted">Jenkins 暂不可达，当前显示本地缓存日志。</div>}
                    <div ref={logRef} className="cicd-log" role="log" aria-label="构建日志尾部">
                      {drawerLog.text.split('\n').map((line, i) => (
                        <div className={`cicd-log-line${/error|failed|exception|错误|失败/i.test(line) ? ' err' : ''}`} key={`${i}-${line.slice(0, 20)}`}>
                          <span className="cicd-ln">{drawerLog.startLine + i}</span><code>{line || ' '}</code>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {drawer.build?.errorCode && <div className="cicd-build-error"><b>{drawer.build.errorCode}</b><span>{drawer.build.errorMessage}</span><em>{drawer.build.errorHint}</em></div>}
              </div>
            )}

            {drawerTab === 'history' && (
              <div className="cicd-history">
                {drawer.detail.builds.length === 0 ? <div className="cicd-muted">暂无构建历史。</div> : drawer.detail.builds.slice(0, 20).map((b) => (
                  <button key={b.id} type="button" className="cicd-history-row" onClick={() => { setDrawer((prev) => (prev ? { ...prev, build: b } : prev)); setDrawerTab('log'); }}>
                    <span>#{b.buildNumber ?? '—'}</span><StatusPill status={b.status} /><span>{fmtDuration(b.durationMs)}</span><span>{fmtTime(b.finishedAt ?? b.createdAt)}</span>
                  </button>
                ))}
              </div>
            )}

            {drawerTab === 'artifacts' && (
              <div className="cicd-artifacts">
                {artifactsError && <div role="alert" className="cicd-build-error">{artifactsError}</div>}
                {!artifactsError && artifacts.length === 0 && (
                  <div className="cicd-muted">{drawer.build?.buildNumber ? '当前构建没有 Jenkins 产物；部署包/备份目录请查看日志中的上传与备份段落。' : '构建尚未开始，暂无产物。'}</div>
                )}
                {artifacts.map((a) => (
                  <div className="cicd-art-row" key={a.id}>
                    <b>{a.name}</b>
                    <span>{a.path} · {fmtBytes(a.sizeBytes)}</span>
                    {a.url ? <a href={a.url} target="_blank" rel="noreferrer">下载</a> : null}
                  </div>
                ))}
                <div className="cicd-art-row"><b>安装目录</b><span>{drawer.detail.job.installDir || '未配置安装目录'}</span></div>
                <div className="cicd-art-row"><b>Sonar 报告</b><span>{drawer.detail.job.stages.sonar ? '已启用 Sonar 阶段，报告链接见日志' : '该 Job 未启用 Sonar 阶段'}</span></div>
              </div>
            )}

            <div className="cicd-drawer-actions">
              <button type="button" className="cicd-btn" disabled={!canWrite} onClick={() => { void runJob(drawer.detail.job); }}>重新构建</button>
              <button type="button" className="cicd-btn danger" data-t06696="abort" disabled={!canWrite || !['queue', 'running'].includes(drawer.build?.status ?? '') || busy === 'abort'} onClick={() => void abortBuild()}>{busy === 'abort' ? '中止中…' : '中止'}</button>
              <button type="button" className="cicd-btn" onClick={() => void copyLog()}>复制日志</button>
              <a className="cicd-btn" href={settings?.url ? `${settings.url}/job/${drawer.detail.job.jobFullName.split('/').filter(Boolean).map((s) => encodeURIComponent(s)).join('/job/')}` : '#'} target="_blank" rel="noreferrer">打开 Jenkins</a>
            </div>
            <div data-t06857="webhook-hint" className="cicd-muted" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span>Webhook：<code>POST /api/jenkins/webhook/{drawer.detail.job.id}</code></span>
              <button type="button" className="cicd-btn sm" onClick={() => void copyWebhook()}>复制地址</button>
              <span>请求头 <code>x-mtask-webhook-secret</code>；secret 由环境变量 <code>MTASK_JENKINS_WEBHOOK_SECRET</code> 配置</span>
            </div>
          </div>
        </div>, document.body)}

      {edit && createPortal(
        <EditJobModal
          edit={edit}
          editError={editError}
          busy={busy === 'edit'}
          regenerating={busy === 'edit-preview'}
          onPatch={(patch) => setEdit({ ...edit, ...patch })}
          onRegenerate={() => void regenerateEditScript()}
          onSave={() => void saveEdit()}
          onClose={closeEdit}
          triggerRef={editTriggerRef}
        />, document.body)}
    </div>
  );
}

/** T06695：编辑 Job 弹窗的可访问性行为（初始焦点、背景 inert、Esc/遮罩关闭、Tab 焦点环、焦点归还）。 */
function EditJobModal({ edit, editError, busy, regenerating, onPatch, onRegenerate, onSave, onClose, triggerRef }: {
  readonly edit: EditDraft;
  readonly editError: string;
  readonly busy: boolean;
  readonly regenerating: boolean;
  readonly onPatch: (patch: Partial<EditDraft>) => void;
  readonly onRegenerate: () => void;
  readonly onSave: () => void;
  readonly onClose: () => void;
  readonly triggerRef: React.MutableRefObject<HTMLElement | null>;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const main = document.querySelector('main');
    main?.setAttribute('inert', '');
    const previous = document.activeElement as HTMLElement | null;
    const timer = globalThis.setTimeout(() => panelRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus(), 0);
    return () => {
      globalThis.clearTimeout(timer);
      main?.removeAttribute('inert');
      (triggerRef.current ?? previous)?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (e.key !== 'Tab' || !panelRef.current) return;
    const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    )).filter((n) => n.getClientRects().length > 0);
    if (nodes.length === 0) return;
    const first = nodes[0];
    const last = nodes.at(-1)!;
    const active = document.activeElement;
    if (!panelRef.current.contains(active)) { e.preventDefault(); first.focus(); return; }
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  };

  const paramsChanged = editParamsChanged(edit);
  const scriptNote = paramsChanged
    ? (edit.scriptDirty
      ? '参数与脚本都已修改：保存会保留手工脚本，但脚本中的目录/分支变量不会自动同步。'
      : edit.scriptCustomized
        ? '参数已修改：保存会按新参数重新生成 Jenkinsfile，并覆盖当前自定义脚本。'
        : '参数已修改：保存时会按新参数重新生成 Jenkinsfile。')
    : (edit.scriptCustomized
      ? '当前为自定义 Jenkinsfile，参数未变时保存会原样保留。'
      : '参数未变时保存会按当前参数重新生成 Jenkinsfile。');

  return (
    <div className="cicd-modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={panelRef} className="cicd-modal" role="dialog" aria-modal="true" aria-label="编辑 Job" tabIndex={-1} onKeyDown={onKeyDown}>
        <h3>编辑 Job</h3>
        <p className="cicd-muted">{edit.job.jobFullName} · Job 名固定，保存后更新 config.xml</p>
        {editError && <div className="cicd-build-error" role="alert">{editError}</div>}
        <label>分支<input data-autofocus value={edit.branch} onChange={(e) => onPatch({ branch: e.target.value })} /></label>
        <label>安装目录<input value={edit.installDir} onChange={(e) => onPatch({ installDir: e.target.value })} /></label>
        <label>产物路径<input value={edit.scriptPath} onChange={(e) => onPatch({ scriptPath: e.target.value })} /></label>
        <label>节点标签<input value={edit.nodeLabel} onChange={(e) => onPatch({ nodeLabel: e.target.value })} /></label>
        <label>Jenkinsfile<textarea rows={10} value={edit.script} onChange={(e) => onPatch({ script: e.target.value, scriptDirty: true })} spellCheck={false} /></label>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <p className="cicd-muted" style={{ flex: '1 1 260px', margin: '4px 0' }}>{scriptNote}</p>
          <button type="button" className="cicd-btn" disabled={busy || regenerating} onClick={onRegenerate}>
            {regenerating ? '生成中…' : '按当前参数重新生成'}
          </button>
        </div>
        <div className="cicd-modal-actions">
          <button type="button" className="cicd-btn" onClick={onClose}>取消</button>
          <button type="button" className="cicd-btn primary" disabled={busy || regenerating} onClick={onSave}>{busy ? '保存中…' : '保存并更新'}</button>
        </div>
      </div>
    </div>
  );
}
