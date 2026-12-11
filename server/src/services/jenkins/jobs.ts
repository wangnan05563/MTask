import { randomUUID } from 'node:crypto';
import { getDb } from '../../db/connection.js';
import { JenkinsClient, JenkinsApiError } from './client.js';
import { assertJenkinsReady, recordJenkinsAudit } from '../jenkinsSettings.js';
import {
  SERVED_STAGES, SUPPORTED_ENVIRONMENTS, TEMPLATE_NAME, renderServedTemplate, validateJenkinsfile, jenkinsfileHash,
  type JenkinsEnvironment,
} from './templates/served.js';
import {
  FRONTEND_STAGES, FRONTEND_TEMPLATE_NAME, renderFrontendTemplate, validateFrontendJenkinsfile,
} from './templates/frontend.js';

/**
 * T06682（十一期 FR-7 / AC-16 / AC-17）：Job 创建与更新。
 * - 创建：先 GET 探测目标，不存在才 createItem；已存在且同产品同本地记录 → 更新。
 * - 更新：POST /job/<name>/config.xml，保留 Jenkins 侧构建历史。
 * - 冲突：Jenkins 已有同名 Job 但本地无记录，或本地记录属于其他产品 → 禁止覆盖。
 * - T06857（P1）：模板从固定 served 扩展为 served / frontend 两种，渲染与校验按模板分派。
 */

export type JenkinsTemplateKind = 'served' | 'frontend';

export interface JenkinsTemplateSpec {
  readonly kind: JenkinsTemplateKind;
  readonly name: string;
  readonly stages: ReadonlyArray<{ readonly key: string; readonly title: string; readonly skipParam: string }>;
  render(input: {
    productName: string; repoUrl: string; branch: string; installDir: string; scriptPath?: string;
    nodeLabel: string; environment: JenkinsEnvironment; stageEnabled: Record<string, boolean>;
  }): { version: string; content: string; lineCount: number; byteLength: number; stageCount: number; skipParamCount: number; configHash: string; validation: ReturnType<typeof validateJenkinsfile> };
  validate(content: string): ReturnType<typeof validateJenkinsfile>;
}

/** 模板注册表：Job 的 template 列存 kind，读 DTO 时据此选当前版本，避免升级提示跨模板误报。 */
export const JENKINS_TEMPLATES: Record<JenkinsTemplateKind, JenkinsTemplateSpec> = {
  served: {
    kind: 'served', name: TEMPLATE_NAME, stages: SERVED_STAGES,
    render: (input) => renderServedTemplate(input as never),
    validate: validateJenkinsfile,
  },
  frontend: {
    kind: 'frontend', name: FRONTEND_TEMPLATE_NAME, stages: FRONTEND_STAGES,
    render: (input) => renderFrontendTemplate(input as never),
    validate: validateFrontendJenkinsfile,
  },
};

export function templateSpec(kind: string | undefined): JenkinsTemplateSpec {
  return kind === 'frontend' ? JENKINS_TEMPLATES.frontend : JENKINS_TEMPLATES.served;
}

export interface CreateJobInput {
  productId: string;
  productName: string;
  repoUrl: string;
  branch: string;
  installDir: string;
  scriptPath?: string;
  nodeLabel: string;
  environment: JenkinsEnvironment;
  stageEnabled: Record<string, boolean>;
  /** T06857（P1）：缺省 served，保持既有调用方行为不变 */
  template?: JenkinsTemplateKind;
  jobName?: string;
  previewHash?: string;
  /**
   * T06688：脚本预览中被用户显式编辑后的全文；缺省用模板渲染结果。
   * T07153-followup：scriptMode 显式区分“按参数重新生成”和“保留自定义脚本”，
   * 避免只靠 script 是否存在推断用户意图。
   */
  script?: string;
  scriptMode?: 'custom' | 'regenerate';
}

export interface JobRow {
  id: string;
  product_id: string;
  product_name: string;
  environment: string;
  job_name: string;
  job_full_name: string;
  repo_url: string;
  branch: string;
  install_dir: string;
  script_path: string;
  node_label: string;
  template: string;
  template_version: string;
  stages_json: string;
  config_xml: string;
  status: string;
  last_build_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  archived: number;
}

export interface JobDto {
  id: string;
  productId: string;
  productName: string;
  environment: string;
  jobName: string;
  jobFullName: string;
  repoUrl: string;
  branch: string;
  installDir: string;
  scriptPath: string;
  nodeLabel: string;
  template: string;
  /** T06857（P1）：创建时的模板版本与当前模板版本；不一致时前端显示「模板可升级」。 */
  templateVersion: string;
  currentTemplateVersion: string;
  templateUpgradeAvailable: boolean;
  stages: Record<string, boolean>;
  status: string;
  lastBuildId: string | null;
  createdAt: string;
  updatedAt: string;
}

export class JenkinsJobValidationError extends Error {
  readonly code: string;
  readonly hint: string;
  constructor(code: string, message: string, hint = '') {
    super(message);
    this.name = 'JenkinsJobValidationError';
    this.code = code;
    this.hint = hint;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

export function sanitizeJobSegment(value: string): string {
  return value.trim().replaceAll(/[^A-Za-z0-9_-]+/g, '-').replaceAll(/(?:^-+)|(?:-+$)/g, '').slice(0, 40) || 'product';
}

export function makeJobFullName(prefix: string, productName: string, environment: string, productId: string): string {
  const slug = sanitizeJobSegment(productName || productId);
  const base = `${prefix}${slug}-${environment}`;
  return base.length > 120 ? base.slice(0, 120) : base;
}

export function assertJobNameAllowed(prefix: string, jobName: string): void {
  if (!jobName.startsWith(prefix)) {
    throw new JenkinsJobValidationError('JOB_PREFIX_INVALID', `Job 名必须以配置前缀「${prefix}」开头`, '非当前前缀的 Job 不允许由 MTask 创建或覆盖');
  }
  const rest = jobName.slice(prefix.length);
  if (!rest || rest.length > 100 || !/^[A-Za-z0-9_-]+$/.test(rest)) {
    throw new JenkinsJobValidationError('JOB_NAME_INVALID', 'Job 名前缀后仅允许字母、数字、下划线与短横线，且长度 1-100', '请使用「前缀 + 产品 + 环境」格式');
  }
}

/** 把 Jenkinsfile 包装成 Pipeline Job 的 config.xml；CDATA 必须防止提前闭合。 */
export function buildPipelineConfigXml(
  jenkinsfile: string,
  description: string,
  options: {
    branch?: string;
    environment?: string;
    stageEnabled?: Record<string, boolean>;
    /** T06857：参数定义必须跟随模板阶段（served 9 / frontend 6），缺省按 served 兼容旧调用 */
    stages?: ReadonlyArray<{ readonly key: string; readonly title: string; readonly skipParam: string }>;
  } = {},
): string {
  const stages = options.stages ?? SERVED_STAGES;
  const xmlEscape = (value: string): string => value.replaceAll(/[<>&"']/g, (c) => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;',
  }[c] ?? c));
  const safeCdata = jenkinsfile.replaceAll(']]>', ']]]]><![CDATA[>');
  const safeDesc = xmlEscape(description);
  const branchValue = options.branch?.trim() || 'main';
  const environmentValue = SUPPORTED_ENVIRONMENTS.includes(options.environment as typeof SUPPORTED_ENVIRONMENTS[number])
    ? options.environment as typeof SUPPORTED_ENVIRONMENTS[number]
    : 'dev';
  const environmentChoices = [environmentValue, ...SUPPORTED_ENVIRONMENTS.filter((v) => v !== environmentValue)];
  const stageEnabled = options.stageEnabled
    ?? Object.fromEntries(stages.map((s) => [s.key, true])) as Record<string, boolean>;

  // 新建 Pipeline Job 时 Jenkinsfile 里的 parameters 通常要等首次运行才注册；
  // 先把参数写入 config.xml，保证“创建后立即 buildWithParameters”首跑可用（PRD FR-7）。
  const stringParameter = (name: string, desc: string, value: string): string => `      <hudson.model.StringParameterDefinition>
        <name>${xmlEscape(name)}</name>
        <description>${xmlEscape(desc)}</description>
        <defaultValue>${xmlEscape(value)}</defaultValue>
        <trim>false</trim>
      </hudson.model.StringParameterDefinition>`;
  const booleanParameter = (name: string, desc: string, value: boolean): string => `      <hudson.model.BooleanParameterDefinition>
        <name>${xmlEscape(name)}</name>
        <description>${xmlEscape(desc)}</description>
        <defaultValue>${value ? 'true' : 'false'}</defaultValue>
      </hudson.model.BooleanParameterDefinition>`;
  const parameterDefinitions = [
    stringParameter('GIT_BRANCH', '部署分支', branchValue),
    `      <hudson.model.ChoiceParameterDefinition>
        <name>DEPLOY_ENVIRONMENT</name>
        <description>部署环境</description>
        <choices class="java.util.Arrays$ArrayList">
          <a class="string-array">
${environmentChoices.map((v) => `            <string>${xmlEscape(v)}</string>`).join('\n')}
          </a>
        </choices>
      </hudson.model.ChoiceParameterDefinition>`,
    booleanParameter('FORCE_OVERWRITE', '强制覆盖', false),
    ...stages.map((stage) => booleanParameter(
      stage.skipParam,
      `跳过${stage.title}（启用该阶段时默认 false）`,
      stageEnabled[stage.key] !== true,
    )),
  ].join('\n');

  return `<?xml version='1.0' encoding='UTF-8'?>
<flow-definition plugin="workflow-job">
  <description>${safeDesc}</description>
  <keepDependencies>false</keepDependencies>
  <properties>
    <hudson.model.ParametersDefinitionProperty>
      <parameterDefinitions>
${parameterDefinitions}
      </parameterDefinitions>
    </hudson.model.ParametersDefinitionProperty>
  </properties>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsFlowDefinition" plugin="workflow-cps">
    <script><![CDATA[${safeCdata}]]></script>
    <sandbox>true</sandbox>
  </definition>
  <triggers/>
  <disabled>false</disabled>
  </flow-definition>
`;
}

export function extractPipelineScript(configXml: string): string {
  // 拼接所有 CDATA 段；buildPipelineConfigXml 会把脚本里的 ]]> 拆成
  // ]]]]><![CDATA[>，按段拼接后正好还原原文。
  return [...(configXml ?? '').matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)]
    .map((m) => m[1] ?? '')
    .join('');
}

/** 模板首行带生成时间，比较“是否模板生成”时必须先剥掉，否则每次渲染都会被判成自定义脚本。 */
function normalizeGeneratedScript(content: string): string {
  return (content ?? '')
    .replaceAll('\r\n', '\n')
    .replace(/^\/\/ 由 MTask 生成[^\n]*\n/, '')
    .trim();
}

/**
 * 判断库内 config.xml 的 Jenkinsfile 是否仍与“当前模板 + 当前参数”的渲染结果一致。
 * 用于编辑 Job 时保护手工定制的 Jenkinsfile，避免省略 script 的 PATCH 静默覆盖。
 * 参数不合法/模板无法渲染时按“自定义脚本”保守处理，宁可要求确认也不误删。
 */
export function isCustomScriptRow(row: JobRow): boolean {
  const stored = extractPipelineScript(row.config_xml ?? '');
  if (!stored.trim()) return false;
  let stages: Record<string, boolean> = {};
  try {
    stages = JSON.parse(row.stages_json || '{}') as Record<string, boolean>;
  } catch {
    return true;
  }
  const render = (() => {
    try {
      return templateSpec(row.template).render({
        productName: row.product_name,
        repoUrl: row.repo_url,
        branch: row.branch,
        installDir: row.install_dir,
        scriptPath: row.script_path,
        nodeLabel: row.node_label,
        environment: row.environment as JenkinsEnvironment,
        stageEnabled: stages,
      });
    } catch {
      return null;
    }
  })();
  if (!render || !render.validation.ok) return true;
  return normalizeGeneratedScript(stored) !== normalizeGeneratedScript(render.content);
}

function rowToDto(row: JobRow): JobDto {
  let stages: Record<string, boolean> = {};
  try { stages = JSON.parse(row.stages_json) as Record<string, boolean>; } catch { stages = {}; }
  const spec = templateSpec(row.template);
  return {
    id: row.id, productId: row.product_id, productName: row.product_name,
    environment: row.environment, jobName: row.job_name, jobFullName: row.job_full_name,
    repoUrl: row.repo_url, branch: row.branch, installDir: row.install_dir,
    scriptPath: row.script_path, nodeLabel: row.node_label, template: row.template,
    templateVersion: row.template_version,
    // T06857：升级提示必须按 Job 自己的模板比对；served/frontend 版本号不同，跨模板比较会全员误报
    currentTemplateVersion: spec.name,
    // 旧行没有版本记录（空串）时不误报升级；只有明确记录过旧版本才提示
    templateUpgradeAvailable: Boolean(row.template_version) && row.template_version !== spec.name,
    stages, status: row.status, lastBuildId: row.last_build_id,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export function jobDto(row: JobRow): JobDto {
  return rowToDto(row);
}

function readActiveJob(fullName: string): JobRow | undefined {
  return getDb().prepare(`SELECT * FROM jenkins_jobs WHERE job_full_name = ? AND deleted_at IS NULL`).get(fullName) as JobRow | undefined;
}

function validateInput(input: CreateJobInput): void {
  if (!input?.productId?.trim()) throw new JenkinsJobValidationError('JOB_PRODUCT_REQUIRED', '产品不能为空');
  if (!input.productName?.trim()) throw new JenkinsJobValidationError('JOB_PRODUCT_REQUIRED', '产品名不能为空');
  if (!SUPPORTED_ENVIRONMENTS.includes(input.environment)) {
    throw new JenkinsJobValidationError('JOB_ENV_INVALID', `环境非法：${String(input.environment)}`);
  }
  if (!input.stageEnabled || typeof input.stageEnabled !== 'object') {
    throw new JenkinsJobValidationError('JOB_STAGE_REQUIRED', '缺少阶段开关');
  }
  if (input.template !== undefined && input.template !== 'served' && input.template !== 'frontend') {
    throw new JenkinsJobValidationError('JOB_TEMPLATE_INVALID', `模板非法：${String(input.template)}`, '仅支持 served / frontend');
  }
  for (const s of templateSpec(input.template).stages) {
    if (typeof input.stageEnabled[s.key] !== 'boolean') {
      throw new JenkinsJobValidationError('JOB_STAGE_REQUIRED', `阶段 ${s.title} 缺少开关`);
    }
  }
  const branch = (input.branch ?? '').trim();
  if (!branch || !/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes('..')) {
    throw new JenkinsJobValidationError('JOB_BRANCH_INVALID', `分支非法：${input.branch ?? ''}`, '仅允许字母、数字、点、下划线、斜杠与短横线');
  }
  const installDir = (input.installDir ?? '').trim().replaceAll('\\', '/');
  if (!/^[A-Za-z]:\/[^/]/.test(installDir)) {
    throw new JenkinsJobValidationError('JOB_INSTALL_DIR_INVALID', `安装目录非法：${input.installDir ?? ''}`, '请填写 Windows 绝对路径（例：D:/workspace/mtask）');
  }
}

/**
 * 创建或更新 Job。成功返回 action 与脚本，不把 Token 或 config.xml 原文回给前端。
 */
export async function createOrUpdateJob(input: CreateJobInput): Promise<{
  jobId: string; jobName: string; jobFullName: string; jobUrl: string;
  action: 'created' | 'updated'; templateVersion: string; configHash: string;
  script: string; validation: ReturnType<typeof validateJenkinsfile>;
}> {
  validateInput(input);
  const conn = assertJenkinsReady();
  const jobFullName = input.jobName?.trim() || makeJobFullName(conn.jobPrefix, input.productName, input.environment, input.productId);
  assertJobNameAllowed(conn.jobPrefix, jobFullName);

  const spec = templateSpec(input.template);
  const stageEnabled = Object.fromEntries(spec.stages.map((s) => [s.key, input.stageEnabled[s.key] === true])) as Record<string, boolean>;
  const render = spec.render({
    productName: input.productName, repoUrl: input.repoUrl, branch: input.branch,
    installDir: input.installDir, scriptPath: input.scriptPath, nodeLabel: input.nodeLabel || conn.nodeLabel,
    environment: input.environment, stageEnabled,
  });
  if (input.scriptMode !== undefined && input.scriptMode !== 'custom' && input.scriptMode !== 'regenerate') {
    throw new JenkinsJobValidationError('JOB_SCRIPT_MODE_INVALID', `脚本模式非法：${String(input.scriptMode)}`, '仅支持 custom / regenerate');
  }
  const submittedScript = (input.script ?? '').replaceAll('\r\n', '\n');
  const hasSubmittedScript = submittedScript.trim() !== '';
  if (input.scriptMode === 'custom' && !hasSubmittedScript) {
    throw new JenkinsJobValidationError('JOB_SCRIPT_REQUIRED', '自定义脚本模式必须提供 Jenkinsfile 内容');
  }
  // regenerate 明确要求按参数重渲染；未传 script 的旧调用方也保持“模板生成”语义；
  // 只有显式 custom（或传了非空 script 且未指定模式）才原样使用用户脚本。
  const useTemplateScript = input.scriptMode === 'regenerate' || !hasSubmittedScript;
  const finalScript = useTemplateScript ? render.content : submittedScript;
  if (useTemplateScript && !render.validation.ok) {
    throw new JenkinsJobValidationError(
      'JOB_SCRIPT_INVALID',
      `模板参数校验失败：${render.validation.errors.map((e) => e.message).join('；')}`,
      '请返回构建参数修正后再预览',
    );
  }
  const finalValidation = spec.validate(finalScript);
  if (!finalValidation.ok) {
    throw new JenkinsJobValidationError(
      'JOB_SCRIPT_INVALID',
      `脚本校验失败：${finalValidation.errors.map((e) => `第 ${e.line} 行 ${e.message}`).join('；')}`,
      '请回到脚本预览修正错误后再创建',
    );
  }
  const configHash = jenkinsfileHash(finalScript);
  if (input.previewHash && input.previewHash !== configHash) {
    throw new JenkinsJobValidationError(
      'JOB_PREVIEW_MISMATCH', '当前参数与预览脚本不一致', '请重新预览脚本后再创建',
    );
  }

  const local = readActiveJob(jobFullName);
  if (local && local.product_id !== input.productId) {
    throw new JenkinsApiError('JENKINS_JOB_EXISTS', `Job「${jobFullName}」已属于产品 ${local.product_name}`, 409, '');
  }

  const client = new JenkinsClient(conn);
  const existsOnJenkins = await client.jobExists(jobFullName);
  if (existsOnJenkins && !local) {
    throw new JenkinsApiError(
      'JENKINS_JOB_EXISTS', `Jenkins 已存在 Job「${jobFullName}」，但本地没有同产品记录`, 409, '',
    );
  }

  const configXml = buildPipelineConfigXml(
    finalScript,
    `由 MTask 生成 · ${spec.name} · 产品 ${input.productName} · 环境 ${input.environment}`,
    { branch: input.branch || conn.defaultBranch, environment: input.environment, stageEnabled, stages: spec.stages },
  );
  const action: 'created' | 'updated' = existsOnJenkins ? 'updated' : 'created';
  if (existsOnJenkins) await client.updateJobConfig(jobFullName, configXml);
  else await client.createItem(jobFullName, configXml);

  const jobUrl = `${conn.url}${jobFullName.split('/').filter(Boolean).map((s) => `/job/${encodeURIComponent(s)}`).join('')}/`;
  const timestamp = nowIso();
  const id = local?.id ?? randomUUID();
  const stagesJson = JSON.stringify(stageEnabled);
  const db = getDb();
  try {
    if (local) {
      db.prepare(`UPDATE jenkins_jobs SET
      product_id=?, product_name=?, environment=?, job_name=?, job_full_name=?, repo_url=?, branch=?, install_dir=?,
      script_path=?, node_label=?, template=?, template_version=?, stages_json=?, config_xml=?, status=CASE WHEN status='deleted' THEN 'idle' ELSE status END,
      updated_at=?, deleted_at=NULL, archived=0
      WHERE id=?`).run(
        input.productId, input.productName, input.environment, jobFullName.split('/').pop() ?? jobFullName, jobFullName,
        input.repoUrl, input.branch, input.installDir.replaceAll('\\', '/'), input.scriptPath ?? '', input.nodeLabel || conn.nodeLabel,
        spec.kind, spec.name, stagesJson, configXml, timestamp, id,
      );
    } else {
      db.prepare(`INSERT INTO jenkins_jobs (id, product_id, product_name, environment, job_name, job_full_name, repo_url, branch,
      install_dir, script_path, node_label, template, template_version, stages_json, config_xml, status, last_build_id, created_at, updated_at, archived)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', NULL, ?, ?, 0)`).run(
        id, input.productId, input.productName, input.environment, jobFullName.split('/').pop() ?? jobFullName, jobFullName,
        input.repoUrl, input.branch, input.installDir.replaceAll('\\', '/'), input.scriptPath ?? '', input.nodeLabel || conn.nodeLabel,
        spec.kind, spec.name, stagesJson, configXml, timestamp, timestamp,
      );
    }
  } catch (e) {
    // Jenkins 已写入但本地落库失败：新建 Job 反向删除，更新 Job 尝试恢复旧 config.xml，避免孤儿/配置漂移。
    if (!local) {
      try { await client.deleteJob(jobFullName); } catch { /* 补偿失败保留原错误，由审计排障 */ }
    } else if (local.config_xml) {
      try { await client.updateJobConfig(jobFullName, local.config_xml); } catch { /* 同上 */ }
    }
    throw e;
  }

  recordJenkinsAudit(action === 'created' ? 'job.create' : 'job.update', jobFullName, {
    productId: input.productId, environment: input.environment, jobUrl, template: spec.name, templateKind: spec.kind,
  });
  return {
    jobId: id, jobName: jobFullName.split('/').pop() ?? jobFullName, jobFullName, jobUrl,
    action, templateVersion: spec.name, configHash,
    script: finalScript, validation: finalValidation,
  };
}

export function getJobById(id: string): JobDto | null {
  const row = getDb().prepare(`SELECT * FROM jenkins_jobs WHERE id = ? AND deleted_at IS NULL`).get(id) as JobRow | undefined;
  return row ? rowToDto(row) : null;
}

export function getJobRowById(id: string): JobRow | null {
  return (getDb().prepare(`SELECT * FROM jenkins_jobs WHERE id = ? AND deleted_at IS NULL`).get(id) as JobRow | undefined) ?? null;
}

/**
 * T06683（FR-7 / AC-18）：删除 Jenkins Job 并软删本地记录。
 * - 必须 confirm:true（前端二次确认）；
 * - 排队或构建中的 Job 不允许删除；
 * - Jenkins 侧 404 视为已被他人删除，本地仍做软删并留审计，不阻断收口。
 */
export async function deleteJob(id: string, confirm: unknown): Promise<{ jobId: string; action: 'deleted'; jenkinsDeleted: boolean }> {
  if (confirm !== true) {
    throw new JenkinsJobValidationError('JOB_DELETE_CONFIRM', '删除 Job 需要二次确认', '请勾选「构建历史将一并删除」后再提交');
  }
  const row = getJobRowById(id);
  if (!row) throw new JenkinsJobValidationError('JOB_NOT_FOUND', 'Job 不存在或已删除');
  if (row.status === 'queue' || row.status === 'running') {
    throw new JenkinsJobValidationError('JOB_BUSY', 'Job 正在排队或构建中，不能删除', '请先中止构建，等状态结束后再删除');
  }
  const conn = assertJenkinsReady();
  const client = new JenkinsClient(conn);
  let jenkinsDeleted = false;
  try {
    await client.deleteJob(row.job_full_name);
    jenkinsDeleted = true;
  } catch (e) {
    if (!(e instanceof JenkinsApiError && (e.status === 404 || e.code === 'JENKINS_JOB_NOT_FOUND' || e.code === 'JENKINS_RESOURCE_NOT_FOUND'))) throw e;
  }
  const timestamp = nowIso();
  getDb().prepare(`UPDATE jenkins_jobs SET status='deleted', deleted_at=?, updated_at=? WHERE id=?`).run(timestamp, timestamp, id);
  recordJenkinsAudit('job.delete', row.job_full_name, {
    productId: row.product_id, environment: row.environment, jenkinsDeleted, historyDeleted: true,
  });
  return { jobId: id, action: 'deleted', jenkinsDeleted };
}

export function listJobs(filter: { product?: string; env?: string; status?: string } = {}): JobDto[] {
  const clauses = ['deleted_at IS NULL'];
  const params: string[] = [];
  if (filter.product) { clauses.push('product_id = ?'); params.push(filter.product); }
  if (filter.env) { clauses.push('environment = ?'); params.push(filter.env); }
  if (filter.status) { clauses.push('status = ?'); params.push(filter.status); }
  const rows = getDb().prepare(`SELECT * FROM jenkins_jobs WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC`).all(...params) as JobRow[];
  return rows.map(rowToDto);
}
