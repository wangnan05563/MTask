import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, formatApiError, type Project } from '../api/client';
import { resolveWorkspaceProject, useActiveProject, useWorkspaceProject } from '../ui/activeProject';
import { useProjectListPhase } from '../ui/projectList';
import { applyDeepLink } from '../ui/deepLink';
import { focusSettingsTab } from '../ui/settingsTabs';
import './jenkinsPipeline.css';

/**
 * T06685~T06689（十一期 PRD-Jenkins CI/CD 集成 §5.1 / FR-4 / FR-5 / FR-6）：
 * 能力中心「Jenkins 流程编排」五步向导。
 *
 * 步骤：产品 → 仓库与目录 → 参数与阶段开关 → 脚本预览/编辑 → 创建确认 → 结果。
 * 门禁：settings !configured || !healthy 时只显示引导卡，不展示向导。
 */

/** T06857（P1）：两种模板的阶段定义；前端只需渲染开关，脚本仍由服务端模板单源生成。 */
const SERVED_STAGES = [
  { key: 'code', title: '代码拉取', skip: 'SKIP_CODE_PULL' },
  { key: 'maven', title: 'Maven 打包', skip: 'SKIP_MAVEN_BUILD' },
  { key: 'sonar', title: 'Sonar 扫描', skip: 'SKIP_SONAR' },
  { key: 'backup', title: '备份', skip: 'SKIP_BACKUP' },
  { key: 'upload', title: '上传', skip: 'SKIP_UPLOAD' },
  { key: 'config', title: '配置替换', skip: 'SKIP_CONFIG_REPLACE' },
  { key: 'redis', title: 'Redis 启动', skip: 'SKIP_REDIS' },
  { key: 'zk', title: 'Zookeeper 启动', skip: 'SKIP_ZOOKEEPER' },
  { key: 'serve', title: 'bemp-served 启动', skip: 'SKIP_BEMP_SERVED' },
] as const;
const FRONTEND_STAGES = [
  { key: 'code', title: '代码拉取', skip: 'SKIP_CODE_PULL' },
  { key: 'npm', title: 'npm 打包', skip: 'SKIP_NPM_BUILD' },
  { key: 'sonar', title: 'Sonar 扫描', skip: 'SKIP_SONAR' },
  { key: 'backup', title: '备份', skip: 'SKIP_BACKUP' },
  { key: 'upload', title: '上传', skip: 'SKIP_UPLOAD' },
  { key: 'nginx', title: 'Nginx 启动', skip: 'SKIP_NGINX' },
] as const;

const TEMPLATE_SPECS = {
  served: { label: 'served 后端（Maven · 9 阶段）', short: 'served 模板', stages: SERVED_STAGES, artifactHint: '留空用安装目录/target/bemp-served.jar' },
  frontend: { label: 'frontend 前端（npm · 6 阶段）', short: 'frontend 模板', stages: FRONTEND_STAGES, artifactHint: '留空用安装目录/dist' },
} as const;
type TemplateKind = keyof typeof TEMPLATE_SPECS;
type StageFlags = Record<string, boolean>;
const ENVS = ['dev', 'test', 'staging', 'prod'] as const;
type Env = (typeof ENVS)[number];

const CARD: React.CSSProperties = { border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card-bg)', padding: 14 };
const LABEL: React.CSSProperties = { display: 'block', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 };
const FIELD: React.CSSProperties = { width: '100%', height: 32, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg)', color: 'var(--text)', padding: '0 8px', boxSizing: 'border-box' };
const BTN: React.CSSProperties = { height: 32, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)', padding: '0 12px', cursor: 'pointer' };
const PRIMARY: React.CSSProperties = { ...BTN, background: '#2563eb', borderColor: '#2563eb', color: '#fff' };
const MONO: React.CSSProperties = { margin: 0, padding: 10, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg)', color: 'var(--text)', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 12, lineHeight: 1.55, overflow: 'auto', boxSizing: 'border-box' };

interface SettingsView {
  url: string; username: string; configured: boolean; healthy: boolean;
  nodeLabel: string; jobPrefix: string; workspaceRoot: string; defaultBranch: string;
  tokenConfigured: boolean; healthCheckedAt: string;
}
interface RepoRow { repoUrl: string; branch: string; credentialId: string; lastCommit: string; workspacePath: string }
interface RepoResponse { repos: RepoRow[]; reason: string; hint?: string }
interface DirResponse { candidates: string[]; root?: string; hint?: string }
interface ValidationError { line: number; code: string; message: string }
interface Validation { ok: boolean; errors: ValidationError[] }
interface PreviewResponse {
  script: string; lineCount: number; byteLength: number; stageCount: number; skipParamCount: number;
  configHash: string; templateVersion: string; validation: Validation;
}
interface CreateResponse {
  jobId: string; jobName: string; jobFullName: string; jobUrl: string;
  action: 'created' | 'updated'; templateVersion: string; configHash: string;
}

type WizardState = {
  step: number;
  projectId: string;
  repoIndex: number;
  branch: string;
  installDir: string;
  scriptPath: string;
  nodeLabel: string;
  environment: Env;
  template: TemplateKind;
  stageEnabled: StageFlags;
  jobName: string;
  script: string;
  confirmed: boolean;
};

const ALL_ON: Record<TemplateKind, StageFlags> = {
  served: Object.fromEntries(TEMPLATE_SPECS.served.stages.map((s) => [s.key, true])) as StageFlags,
  frontend: Object.fromEntries(TEMPLATE_SPECS.frontend.stages.map((s) => [s.key, true])) as StageFlags,
};
const SESSION_KEY = 'jenkins.wizard';

function readDraft(): Partial<WizardState> {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? '{}') as Partial<WizardState>; } catch { return {}; }
}

function saveDraft(state: WizardState): void {
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(state)); } catch { /* 草稿持久化失败不阻断 */ }
}

function stepName(n: number): string {
  return ['选择产品', '构建参数', '脚本预览', '创建确认', '创建结果'][n - 1] ?? '';
}

function productSlug(name: string): string {
  return name.trim().replaceAll(/[^A-Za-z0-9_-]+/g, '-').replaceAll(/(?:^-+)|(?:-+$)/g, '').slice(0, 40) || 'product';
}

/** 缺环境时的出口：先写 Jenkins 页签再切设置菜单（顺序反了设置页会按上次页签挂载、错过定位）。
 *  打包态是 app:// 单页应用，不能用 `<a href="/settings">`——整页导航会去找 dist/settings 而报 ENOENT。 */
function goJenkinsSettings(): void {
  focusSettingsTab('jenkins');
  applyDeepLink({ projectId: '', tab: 'settings' });
}

/** Git 配置不在 Jenkins 页签内，只切设置一级菜单（与原 href 的落点一致）。 */
function goSettings(): void {
  applyDeepLink({ projectId: '', tab: 'settings' });
}

export function JenkinsPipelinePanel({ projects, initialProjectId, onClose, onFlash }: {
  readonly projects: Project[];
  readonly initialProjectId?: string;
  readonly onClose: () => void;
  readonly onFlash?: (message: string) => void;
}) {
  const draft = useRef(readDraft()).current;
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [globalProject] = useActiveProject();
  const projectsReady = useProjectListPhase() === 'ready';
  const workspaceId = resolveWorkspaceProject(globalProject, projects, projectsReady);
  const [projectId, setProjectId] = useWorkspaceProject('jenkins.project', projects, initialProjectId ?? workspaceId);
  const draftProject = draft.projectId ?? '';
  // 草稿只恢复给同一目标项目：顶栏切到 P1 而草稿属于 P2 时，整组派生字段从空态开始，避免跨项目串参数
  const canRestoreDraft = Boolean(draftProject) && draftProject === projectId;
  const [step, setStep] = useState<number>(Math.min(Math.max(canRestoreDraft ? draft.step ?? 1 : 1, 1), 2));
  const [repos, setRepos] = useState<RepoResponse | null>(null);
  const [reposLoading, setReposLoading] = useState(false);
  const [repoIndex, setRepoIndex] = useState(canRestoreDraft ? draft.repoIndex ?? 0 : 0);
  const [dirs, setDirs] = useState<DirResponse | null>(null);
  const [branch, setBranch] = useState(canRestoreDraft ? draft.branch ?? '' : '');
  const [installDir, setInstallDir] = useState(canRestoreDraft ? draft.installDir ?? '' : '');
  const [scriptPath, setScriptPath] = useState(canRestoreDraft ? draft.scriptPath ?? '' : '');
  const [nodeLabel, setNodeLabel] = useState(canRestoreDraft ? draft.nodeLabel ?? '' : '');
  const [environment, setEnvironment] = useState<Env>(canRestoreDraft ? draft.environment ?? 'dev' : 'dev');
  const draftTemplate: TemplateKind = draft.template === 'frontend' ? 'frontend' : 'served';
  // 旧草稿没有 template 字段时按 served 恢复；stageEnabled 只有键集合匹配当前模板才复用
  const [template, setTemplate] = useState<TemplateKind>(canRestoreDraft ? draftTemplate : 'served');
  const [stageEnabled, setStageEnabled] = useState<StageFlags>(
    canRestoreDraft && draft.stageEnabled && Object.keys(ALL_ON[draftTemplate]).every((k) => typeof draft.stageEnabled?.[k] === 'boolean')
      ? draft.stageEnabled
      : ALL_ON[canRestoreDraft ? draftTemplate : 'served'],
  );
  const [jobName, setJobName] = useState(canRestoreDraft ? draft.jobName ?? '' : '');
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [script, setScript] = useState(canRestoreDraft ? draft.script ?? '' : '');
  const [validation, setValidation] = useState<Validation | null>(null);
  const [confirmed, setConfirmed] = useState(canRestoreDraft ? Boolean(draft.confirmed) : false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [createResult, setCreateResult] = useState<CreateResponse | null>(null);
  const [existingJobs, setExistingJobs] = useState<Array<{ id: string; productId: string; jobFullName: string }>>([]);
  const [existingJobsLoading, setExistingJobsLoading] = useState(false);
  const [existingJobsError, setExistingJobsError] = useState('');
  const [checkOutput, setCheckOutput] = useState('');

  /** 项目切换时让在途的仓库/预览/校验/创建响应失效，避免旧项目结果回填到新项目 */
  const projectEpoch = useRef(0);
  const resetProjectDerived = useCallback(() => {
    projectEpoch.current += 1;
    setStep(1);
    setRepoIndex(0);
    setRepos(null);
    setReposLoading(false);
    setDirs(null);
    setBranch(settings?.defaultBranch ?? '');
    setInstallDir('');
    setScriptPath('');
    setNodeLabel(settings?.nodeLabel ?? '');
    setEnvironment('dev');
    setTemplate('served');
    setStageEnabled(ALL_ON.served);
    setJobName('');
    setPreview(null);
    setScript('');
    setValidation(null);
    setConfirmed(false);
    setCreateResult(null);
    setExistingJobs([]);
    setExistingJobsLoading(false);
    setExistingJobsError('');
    setError('');
    setCheckOutput('');
    setBusy('');
  }, [settings?.defaultBranch, settings?.nodeLabel]);

  const syncedGlobal = useRef<string | null>(null);
  const lastProjectId = useRef(projectId);
  const initialised = useRef(false);
  useLayoutEffect(() => {
    // 首次挂载已经按 canRestoreDraft 初始化，不能被“首次同步”误清草稿
    if (!initialised.current) {
      initialised.current = true;
      syncedGlobal.current = workspaceId;
      lastProjectId.current = projectId;
      return;
    }
    if (lastProjectId.current === projectId && syncedGlobal.current === workspaceId) return;
    lastProjectId.current = projectId;
    syncedGlobal.current = workspaceId;
    resetProjectDerived();
  }, [projectId, workspaceId, resetProjectDerived]);


  const project = projects.find((p) => p.id === projectId) ?? null;
  const selectedRepo = repos?.repos[repoIndex] ?? null;

  const defaultJobName = useMemo(
    () => `${settings?.jobPrefix || 'MTask-'}${productSlug(project?.name || '')}-${environment}`,
    [settings?.jobPrefix, project?.name, environment],
  );
  const jobPrefix = settings?.jobPrefix || 'MTask-';
  /** AC-15：非当前前缀的输入必须原样暴露并阻止创建，不能静默补前缀掩盖用户输入。 */
  const rawJobName = jobName.trim();
  const nonPrefixInput = Boolean(rawJobName && !rawJobName.startsWith(jobPrefix));
  const jobSuffix = rawJobName.startsWith(jobPrefix) ? rawJobName.slice(jobPrefix.length) : '';
  const invalidJobSuffix = Boolean(rawJobName && !nonPrefixInput && (!jobSuffix || !/^[A-Za-z0-9_-]{1,100}$/.test(jobSuffix)));
  const invalidJobName = nonPrefixInput || invalidJobSuffix;
  const effectiveJobFullName = useMemo(() => {
    if (!rawJobName) return defaultJobName;
    return rawJobName;
  }, [rawJobName, defaultJobName]);

  useEffect(() => {
    void api.get<SettingsView>('/settings/jenkins')
      .then((v) => {
        setSettings(v);
        if (!canRestoreDraft || !draft.nodeLabel) setNodeLabel(v.nodeLabel);
        if (!canRestoreDraft || !draft.branch) setBranch(v.defaultBranch);
      })
      .catch((e) => setError(formatApiError(e)));
  }, [canRestoreDraft, draft.branch, draft.nodeLabel]);

  useEffect(() => {
    if (!projectId || repos) return;
    void loadRepos(projectId);
    // 草稿恢复/初始产品：只按 projectId 触发一次；repos 已加载后不重复采集
  }, [projectId]);

  useEffect(() => {
    if (step !== 4) return;
    const epoch = projectEpoch.current;
    setExistingJobsLoading(true);
    setExistingJobsError('');
    void api.get<{ jobs: Array<{ id: string; productId: string; jobFullName: string }> }>('/jenkins/jobs')
      .then((r) => {
        if (epoch === projectEpoch.current) setExistingJobs(r.jobs);
      })
      .catch(() => {
        if (epoch === projectEpoch.current) {
          setExistingJobs([]);
          setExistingJobsError('同名 Job 检查失败，暂时无法确认是否会覆盖已有 Job；请关闭后重试');
        }
      })
      .finally(() => {
        if (epoch === projectEpoch.current) setExistingJobsLoading(false);
      });
  }, [step]);

  useEffect(() => {
    // 创建成功后停在结果页；不要再把 step5 写回草稿，否则下次打开无可恢复的 preview。
    if (!projectId || step === 5) return;
    saveDraft({ step, projectId, repoIndex, branch, installDir, scriptPath, nodeLabel, environment, template, stageEnabled, jobName, script, confirmed });
  }, [step, projectId, repoIndex, branch, installDir, scriptPath, nodeLabel, environment, template, stageEnabled, jobName, script, confirmed]);

  async function loadRepos(id: string): Promise<void> {
    const epoch = projectEpoch.current;
    const productName = projects.find((p) => p.id === id)?.name || id;
    setReposLoading(true);
    setRepos(null);
    setDirs(null);
    setError('');
    try {
      const r = await api.get<RepoResponse>(`/jenkins/products/${encodeURIComponent(id)}/repos`);
      if (epoch !== projectEpoch.current) return;
      setRepos(r);
      if (r.repos[0]) {
        setBranch(r.repos[0].branch);
        setInstallDir((prev) => prev || r.repos[0].workspacePath);
      }
      const d = await api.get<DirResponse>(`/jenkins/suggest-dirs?product=${encodeURIComponent(productName)}`);
      if (epoch !== projectEpoch.current) return;
      setDirs(d);
    } catch (e) {
      if (epoch !== projectEpoch.current) return;
      setError(formatApiError(e));
    } finally {
      if (epoch === projectEpoch.current) setReposLoading(false);
    }
  }

  function selectProject(id: string): void {
    setProjectId(id);
    resetProjectDerived();
  }

  async function testAgain(): Promise<void> {
    setBusy('test');
    setError('');
    setCheckOutput('');
    try {
      const r = await api.post<{ allOk: boolean; passed: number; probes: Array<{ label: string; ok: boolean; value: string; hint: string }> }>('/settings/jenkins/test', {});
      setCheckOutput(`${r.passed}/4 通过`);
      if (r.allOk) {
        const v = await api.get<SettingsView>('/settings/jenkins');
        setSettings(v);
      }
      if (!r.allOk) setError(r.probes.filter((p) => !p.ok).map((p) => `${p.label}: ${p.hint || p.value}`).join('；'));
    } catch (e) {
      setError(formatApiError(e));
    } finally { setBusy(''); }
  }

  /**
   * T06857：切模板必须同时重置阶段开关与预览结果——两种模板的阶段键不同，
   * 沿用旧开关会让「至少启用一个阶段」与提交校验读到不存在的键。
   */
  function switchTemplate(next: TemplateKind): void {
    setTemplate(next);
    setStageEnabled(ALL_ON[next]);
    setPreview(null);
    setValidation(null);
    setScript('');
    setConfirmed(false);
    setError('');
  }

  async function generatePreview(): Promise<boolean> {
    const epoch = projectEpoch.current;
    setBusy('preview');
    setError('');
    setPreview(null);
    setValidation(null);
    setConfirmed(false);
    try {
      const r = await api.post<PreviewResponse>('/jenkins/preview', {
        productName: project?.name ?? '',
        repoUrl: selectedRepo?.repoUrl ?? '',
        branch, installDir, scriptPath, nodeLabel, environment, template, stageEnabled,
      });
      if (epoch !== projectEpoch.current) return false;
      setPreview(r);
      setScript(r.script);
      setValidation(r.validation);
      return true;
    } catch (e) {
      if (epoch !== projectEpoch.current) return false;
      setError(formatApiError(e));
      // 服务端 400 带 validation 时尽量展示行级错误
      const maybe = (e as { body?: { validation?: Validation } })?.body;
      if (maybe?.validation) setValidation(maybe.validation);
      return false;
    } finally {
      if (epoch === projectEpoch.current) setBusy('');
    }
  }

  async function validateEdited(): Promise<void> {
    const epoch = projectEpoch.current;
    setBusy('validate');
    setError('');
    try {
      const r = await api.post<Validation>('/jenkins/validate', { script, template });
      if (epoch !== projectEpoch.current) return;
      setValidation(r);
      if (!r.ok) setConfirmed(false);
    } catch (e) {
      if (epoch !== projectEpoch.current) return;
      setError(formatApiError(e));
    } finally {
      if (epoch === projectEpoch.current) setBusy('');
    }
  }

  async function create(): Promise<void> {
    if (!preview || !validation?.ok) return;
    if (existingJobsLoading) { setError('正在检查同名 Job，请稍候'); return; }
    if (existingJobsError) { setError(existingJobsError); return; }
    if (nonPrefixInput) { setError(`Job 名必须以当前前缀「${jobPrefix}」开头，禁止创建非当前前缀 Job`); return; }
    if (invalidJobSuffix) { setError('Job 名前缀后只能包含字母、数字、下划线、短横线，且不能为空（最长 100 字符）'); return; }
    if (crossProductConflict) { setError('该 Job 全名已被其他产品占用，禁止跨产品覆盖'); return; }
    if (environment === 'prod' && !globalThis.confirm('当前环境为 prod。请确认分支、安装目录与 Job 全名无误，继续创建/更新？')) return;
    const epoch = projectEpoch.current;
    setBusy('create');
    setError('');
    try {
      const r = await api.post<CreateResponse>('/jenkins/jobs', {
        productId: projectId, productName: project?.name ?? '',
        environment, jobName: effectiveJobFullName,
        repoUrl: selectedRepo?.repoUrl ?? '', branch, installDir, scriptPath, nodeLabel,
        template, stageEnabled, script, previewHash: script === preview.script ? preview.configHash : undefined, confirmedPreview: true,
      });
      if (epoch !== projectEpoch.current) return;
      setCreateResult(r);
      setStep(5);
      try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
      onFlash?.(r.action === 'created' ? `已创建 ${r.jobFullName}` : `已更新 ${r.jobFullName}`);
    } catch (e) {
      if (epoch !== projectEpoch.current) return;
      setError(formatApiError(e));
    } finally {
      if (epoch === projectEpoch.current) setBusy('');
    }
  }

  async function buildNow(): Promise<void> {
    if (!createResult) return;
    setBusy('build');
    setError('');
    try {
      await api.post(`/jenkins/jobs/${createResult.jobId}/build`, {});
      onFlash?.('已触发构建');
      applyDeepLink({ projectId, tab: 'cicd' });
    } catch (e) {
      setError(formatApiError(e));
    } finally { setBusy(''); }
  }

  function resetWizard(): void {
    projectEpoch.current += 1;
    setStep(1);
    setJobName('');
    setPreview(null);
    setScript('');
    setValidation(null);
    setConfirmed(false);
    setCreateResult(null);
    setError('');
    try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
  }

  const gate = !settings || !settings.configured || !settings.healthy;
  const existingMatch = existingJobs.find((j) => j.jobFullName === effectiveJobFullName) ?? null;
  const crossProductConflict = Boolean(existingMatch && existingMatch.productId !== projectId);

  if (gate) {
    return (
      <div style={{ ...CARD, margin: '10px 0' }} data-t06685="jenkins-gate">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <div style={{ fontSize: 'var(--fs-m)', fontWeight: 700 }}>Jenkins 流程编排</div>
          <span style={{ fontSize: 'var(--fs-xs)', padding: '2px 8px', borderRadius: 999, background: 'rgba(245,158,11,.14)', color: '#b45309' }}>环境未就绪</span>
          <button type="button" style={{ ...BTN, marginLeft: 'auto' }} onClick={onClose}>关闭</button>
        </div>
        <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)', lineHeight: 1.7 }}>
          {settings
            ? (settings.configured ? '配置已保存，但四项连接测试尚未全部通过。' : '尚未保存 Jenkins 配置。')
            : '正在读取 Jenkins 配置…'}
          <br />请先到「设置 → Jenkins」填写地址、用户名、API Token 并完成四项检测；通过后才能创建 Job。
        </div>
        {checkOutput && <div style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>本次检测：{checkOutput}</div>}
        {error && <div role="alert" style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button type="button" onClick={goJenkinsSettings} style={{ ...PRIMARY, display: 'inline-flex', alignItems: 'center' }}>去设置</button>
          <button type="button" style={BTN} onClick={() => void testAgain()} disabled={busy === 'test'}>{busy === 'test' ? '检测中…' : '重新检测'}</button>
          <button type="button" style={BTN} onClick={onClose}>稍后</button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ ...CARD, margin: '10px 0' }} data-t06685="jenkins-panel">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 'var(--fs-m)', fontWeight: 700 }}>Jenkins 流程编排</div>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{TEMPLATE_SPECS[template].short} · {TEMPLATE_SPECS[template].stages.length} 阶段 · Windows Agent</span>
        <span style={{ marginLeft: 'auto', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{settings?.url}</span>
        <button type="button" style={BTN} onClick={onClose}>关闭</button>
      </div>
      <div className="jenkins-wizard-steps" aria-label="向导步骤">
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} data-t06685="step" className="jenkins-step" style={{
            background: step === n ? '#2563eb' : (step > n ? 'rgba(37,99,235,.12)' : 'var(--bg)'),
            color: step === n ? '#fff' : (step > n ? '#2563eb' : 'var(--text-muted)'),
          }}><b>{n}</b><span className="jenkins-step-label">{stepName(n)}</span></span>
        ))}
      </div>

      {step === 1 && (
        <section data-t06686="step1">
          <label style={LABEL} htmlFor="jenkins-project">目标产品</label>
          <select id="jenkins-project" style={FIELD} value={projectId} onChange={(e) => selectProject(e.target.value)}>
            <option value="">请选择产品</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {reposLoading && <div style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>正在采集仓库…</div>}
          {repos && repos.repos.length === 0 && (
            <div style={{ marginTop: 8, padding: 10, border: '1px dashed var(--border-strong)', borderRadius: 8, fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>
              未关联仓库：{repos.hint || repos.reason}
              <div style={{ marginTop: 6 }}>
                <button type="button" onClick={goSettings} style={{ color: 'var(--accent)', background: 'none', border: 0, padding: 0, font: 'inherit', cursor: 'pointer' }}>去 Git 配置</button>
              </div>
            </div>
          )}
          {repos && repos.repos.length > 0 && (
            <>
              <div style={{ marginTop: 10, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>仓库与分支（只读采集，不改 Git 配置）</div>
              {repos.repos.map((r, i) => (
                <label key={r.repoUrl} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 6, fontSize: 'var(--fs-xs)', padding: 8, border: '1px solid var(--border)', borderRadius: 8 }}>
                  <input type="radio" name="jenkins-repo" checked={repoIndex === i} onChange={() => { setRepoIndex(i); setBranch(r.branch); }} />
                  <span style={{ minWidth: 0 }}>
                    <span style={{ display: 'block', wordBreak: 'break-all' }}>{r.repoUrl}</span>
                    <span style={{ color: 'var(--text-muted)' }}>{r.branch} · {r.lastCommit || '无提交信息'}</span>
                  </span>
                </label>
              ))}
              {dirs && dirs.candidates.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <label style={LABEL}>安装目录候选（可手填）</label>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {dirs.candidates.map((d) => <button key={d} type="button" style={BTN} onClick={() => setInstallDir(d)}>{d}</button>)}
                  </div>
                </div>
              )}
            </>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button type="button" style={PRIMARY} disabled={!projectId || !selectedRepo} onClick={() => setStep(2)}>下一步</button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section data-t06686="step2">
          <div style={{ marginBottom: 10 }}>
            <label style={LABEL}>构建模板</label>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 'var(--fs-s)' }}>
              {(Object.keys(TEMPLATE_SPECS) as TemplateKind[]).map((k) => (
                <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 6 }} data-t06857={`template-${k}`}>
                  <input type="radio" name="jenkins-template" checked={template === k} onChange={() => switchTemplate(k)} />
                  {TEMPLATE_SPECS[k].label}
                </label>
              ))}
            </div>
          </div>
          <div className="jenkins-panel-grid">
            <div><label style={LABEL} htmlFor="jenkins-branch">分支</label><input id="jenkins-branch" style={FIELD} value={branch} onChange={(e) => setBranch(e.target.value)} /></div>
            <div><label style={LABEL} htmlFor="jenkins-env">部署环境</label>
              <select id="jenkins-env" style={FIELD} value={environment} onChange={(e) => setEnvironment(e.target.value as Env)}>
                {ENVS.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </div>
            <div><label style={LABEL} htmlFor="jenkins-install">安装目录（Windows 绝对路径）</label><input id="jenkins-install" style={FIELD} value={installDir} onChange={(e) => setInstallDir(e.target.value)} placeholder="C:/deploy/product" /></div>
            <div><label style={LABEL} htmlFor="jenkins-script">产物路径（可选）</label><input id="jenkins-script" style={FIELD} value={scriptPath} onChange={(e) => setScriptPath(e.target.value)} placeholder={TEMPLATE_SPECS[template].artifactHint} /></div>
            <div><label style={LABEL} htmlFor="jenkins-node">节点标签</label><input id="jenkins-node" style={FIELD} value={nodeLabel} onChange={(e) => setNodeLabel(e.target.value)} /></div>
          </div>
          <div style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>Job 全名将在第 4 步确认，必须以当前前缀「{jobPrefix}」开头。</div>
          <div style={{ marginTop: 12, fontSize: 'var(--fs-xs)', fontWeight: 600 }}>阶段开关（关闭只跳过执行，保留 stage 定义）</div>
          <div className="jenkins-stage-grid">
            {TEMPLATE_SPECS[template].stages.map((s) => (
              <label key={s.key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)' }}>
                <input type="checkbox" checked={stageEnabled[s.key] === true} onChange={(e) => setStageEnabled((prev) => ({ ...prev, [s.key]: e.target.checked }))} />
                {s.title}
              </label>
            ))}
          </div>
          {Object.values(stageEnabled).every((v) => !v) && (
            <div role="alert" style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>至少启用一个阶段后才能生成脚本。</div>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button type="button" style={BTN} onClick={() => setStep(1)}>上一步</button>
            <button type="button" style={PRIMARY} disabled={busy !== '' || Object.values(stageEnabled).every((v) => !v)}
              onClick={async () => { const ok = await generatePreview(); if (ok) setStep(3); }}>生成并预览脚本</button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section data-t06688="step3">
          {busy === 'preview' && <div style={{ fontSize: 'var(--fs-s)', color: 'var(--text-muted)' }}>正在生成 Jenkinsfile…</div>}
          {preview && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                <span>{preview.templateVersion}</span><span>{preview.lineCount} 行</span><span>{preview.byteLength} 字节</span>
                <span>{preview.stageCount} stage / {preview.skipParamCount} SKIP</span>
                <span style={{ color: validation?.ok ? '#15803d' : 'var(--danger)' }}>{validation?.ok ? '校验通过' : '校验未通过'}</span>
                <button type="button" style={{ ...BTN, height: 26, marginLeft: 'auto' }} onClick={() => void generatePreview()} disabled={busy !== ''}>重新生成</button>
              </div>
              <div style={{ position: 'relative', marginTop: 8 }}>
                <textarea aria-label="脚本编辑" aria-invalid={validation ? !validation.ok : false} style={{ ...MONO, width: '100%', minHeight: 260, resize: 'vertical' }}
                  value={script} onChange={(e) => { setScript(e.target.value); setValidation(null); setConfirmed(false); }} spellCheck={false} />
                <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                  <button type="button" style={BTN} onClick={() => void validateEdited()} disabled={busy === 'validate'}>{busy === 'validate' ? '校验中…' : '重新校验'}</button>
                  <button type="button" style={BTN} onClick={() => { setScript(preview.script); setValidation(preview.validation); setConfirmed(false); }}>恢复生成脚本</button>
                </div>
              </div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 10, fontSize: 'var(--fs-s)' }}>
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                我已确认脚本内容（{TEMPLATE_SPECS[template].stages.length} 个阶段、{TEMPLATE_SPECS[template].stages.length} 个 SKIP 参数、Windows PowerShell 约束）
              </label>
            </>
          )}
          {validation && !validation.ok && (
            <ul role="alert" style={{ margin: '8px 0', paddingLeft: 18, color: 'var(--danger)', fontSize: 'var(--fs-xs)' }}>
              {validation.errors.map((e) => <li key={`${e.line}-${e.code}`}>第 {e.line} 行：{e.message}</li>)}
            </ul>
          )}
          {!preview && busy !== 'preview' && <div role="alert" style={{ fontSize: 'var(--fs-s)', color: 'var(--danger)' }}>预览未生成，请返回上一步修正参数后重试。</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button type="button" style={BTN} onClick={() => setStep(2)}>上一步</button>
            <button type="button" style={PRIMARY} disabled={!preview || !validation?.ok || !confirmed} onClick={() => { setExistingJobsLoading(true); setStep(4); }}>下一步</button>
          </div>
        </section>
      )}

      {step === 4 && (
        <section data-t06689="step4">
          <div style={{ marginBottom: 10 }}>
            <label style={LABEL} htmlFor="jenkins-job-fullname">Job 全名（必须以「{jobPrefix}」开头）</label>
            <input
              id="jenkins-job-fullname"
              data-t06689="job-name"
              style={FIELD}
              value={jobName}
              onChange={(e) => setJobName(e.target.value)}
              placeholder={defaultJobName}
              aria-invalid={invalidJobName}
              aria-describedby={invalidJobName ? 'jenkins-job-name-error' : undefined}
            />
            {nonPrefixInput && (
              <div id="jenkins-job-name-error" role="alert" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>
                Job 名必须以当前前缀「{jobPrefix}」开头，禁止创建或覆盖非当前前缀的 Job。
              </div>
            )}
            {invalidJobSuffix && (
              <div id="jenkins-job-name-error" role="alert" style={{ marginTop: 6, fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>
                前缀后只能包含字母、数字、下划线、短横线，且不能为空（最长 100 个字符）。
              </div>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px', fontSize: 'var(--fs-s)' }}>
            <span style={{ color: 'var(--text-muted)' }}>产品</span><span>{project?.name}</span>
            <span style={{ color: 'var(--text-muted)' }}>Job 全名</span><span><b>{effectiveJobFullName}</b> <span style={{ color: existingMatch ? '#15803d' : 'var(--text-muted)', fontSize: 'var(--fs-xs)' }}>{existingJobsLoading ? '（正在检查同名 Job…）' : existingJobsError ? '（检查失败）' : existingMatch ? '（将更新，保留构建历史）' : '（将创建）'}</span></span>
            <span style={{ color: 'var(--text-muted)' }}>环境</span><span>{environment}</span>
            <span style={{ color: 'var(--text-muted)' }}>分支</span><span>{branch}</span>
            <span style={{ color: 'var(--text-muted)' }}>安装目录</span><span style={{ wordBreak: 'break-all' }}>{installDir}</span>
            <span style={{ color: 'var(--text-muted)' }}>目标 Jenkins</span><span style={{ wordBreak: 'break-all' }}>{settings?.url}</span>
            <span style={{ color: 'var(--text-muted)' }}>脚本</span><span>{preview?.lineCount} 行 · {preview?.byteLength} 字节 · 版本 {preview?.templateVersion}</span>
          </div>
          <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: 'rgba(37,99,235,.06)', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.7 }}>
            同名且同产品的 Job 将走更新并保留构建历史；当前前缀下跨产品同名、或非当前前缀的 Job 会被拒绝。{environment === 'prod' ? '这是生产环境，请再次确认目录与分支。' : ''}
          </div>
          {error && <div role="alert" style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>{error}</div>}
          {existingJobsError && <div role="alert" style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>{existingJobsError}</div>}
          {crossProductConflict && <div role="alert" style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>该 Job 全名已被其他产品占用，禁止跨产品覆盖。请修改 Job 名或返回上一步更换产品。</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button type="button" style={BTN} onClick={() => setStep(3)}>上一步</button>
            <button type="button" style={PRIMARY} data-t06689="create" disabled={busy === 'create' || crossProductConflict || invalidJobName || existingJobsLoading || Boolean(existingJobsError)} onClick={() => void create()}>{busy === 'create' ? '创建中…' : '确认创建 / 更新'}</button>
          </div>
        </section>
      )}

      {step === 5 && createResult && (
        <section data-t06689="step5">
          <div style={{ fontSize: 'var(--fs-m)', fontWeight: 700 }}>{createResult.action === 'created' ? 'Job 已创建' : 'Job 已更新'}</div>
          <div style={{ marginTop: 8, fontSize: 'var(--fs-s)', lineHeight: 1.8 }}>
            <div><b>{createResult.jobFullName}</b></div>
            <div style={{ wordBreak: 'break-all' }}><a href={createResult.jobUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>{createResult.jobUrl}</a></div>
            <div style={{ color: 'var(--text-muted)' }}>模板 {createResult.templateVersion} · {new Date().toLocaleString('zh-CN')}</div>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            <button type="button" style={PRIMARY} data-t06689="build-now" disabled={busy === 'build'} onClick={() => void buildNow()}>{busy === 'build' ? '触发中…' : '立即构建'}</button>
            <button type="button" style={BTN} onClick={() => applyDeepLink({ projectId: '', tab: 'cicd' })}>查看 CI/CD 列表</button>
            <button type="button" style={BTN} onClick={resetWizard}>再建一条</button>
            <button type="button" style={BTN} onClick={onClose}>关闭</button>
          </div>
        </section>
      )}

      {error && step !== 4 && <div role="alert" style={{ marginTop: 10, fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>{error}</div>}
    </div>
  );
}
