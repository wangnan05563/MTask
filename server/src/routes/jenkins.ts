import { Router } from 'express';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getDb } from '../db/connection.js';
import { getJenkinsConnection, getJenkinsConfigView, recordJenkinsAudit } from '../services/jenkinsSettings.js';
import { JenkinsApiError } from '../services/jenkins/client.js';
import {
  createOrUpdateJob, deleteJob, getJobById, getJobRowById, listJobs, JenkinsJobValidationError,
  type CreateJobInput,
} from '../services/jenkins/jobs.js';
import {
  abortBuild, getBuildById, getBuildLog, JenkinsBuildError, listBuildAudit, listBuilds, pollBuild, triggerBuild,
} from '../services/jenkins/builds.js';
import { renderServedTemplate, validateJenkinsfile, type JenkinsEnvironment } from '../services/jenkins/templates/served.js';

/**
 * T06680~T06689：Jenkins 业务端点（预览、产品仓库采集、目录建议、Job 列表/创建/删除）。
 * 设置端点仍由 `jenkinsSettings.ts` 提供；这里只消费已保存且健康的连接。
 */
export const jenkinsApi = Router();

function fail(res: import('express').Response, e: unknown): void {
  if (e instanceof JenkinsJobValidationError) {
    res.status(400).json({ error: e.message, code: e.code, hint: e.hint });
    return;
  }
  if (e instanceof JenkinsBuildError) {
    res.status(e.code === 'BUILD_ALREADY_RUNNING' ? 409 : 400).json({ error: e.message, code: e.code, hint: e.hint });
    return;
  }
  if (e instanceof JenkinsApiError) {
    const status = e.code === 'JENKINS_NOT_READY' ? 409 : (e.status >= 400 && e.status < 600 ? e.status : 502);
    res.status(status).json({ error: e.message, code: e.code, hint: e.hint, detail: e.detail });
    return;
  }
  res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
}

function projectRow(id: string): { id: string; name: string; workspace_path?: string } | null {
  const row = getDb().prepare(`SELECT id, name, workspace_path FROM projects WHERE id = ?`).get(id) as
    | { id: string; name: string; workspace_path?: string }
    | undefined;
  return row ?? null;
}

function runGit(cwd: string, args: string[]): string | null {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
  if (r.status !== 0) return null;
  return (r.stdout ?? '').trim();
}

/** T06686：产品（项目）关联仓库采集；只读，不改 Git 配置。 */
jenkinsApi.get('/jenkins/products/:id/repos', (req, res) => {
  try {
    const project = projectRow(req.params.id);
    if (!project) { res.status(404).json({ error: '产品不存在', code: 'PRODUCT_NOT_FOUND' }); return; }
    const workspace = (project.workspace_path ?? '').trim();
    if (!workspace) {
      res.json({ repos: [], reason: 'no-workspace', hint: '该项目未绑定工作空间路径，请先在项目设置中配置' });
      return;
    }
    if (!existsSync(workspace)) {
      res.json({ repos: [], reason: 'workspace-missing', hint: `工作空间不存在：${workspace}` });
      return;
    }
    const repoUrl = runGit(workspace, ['remote', 'get-url', 'origin']);
    if (!repoUrl) {
      res.json({ repos: [], reason: 'not-a-repo', hint: '工作空间不是 Git 仓库或未配置 origin' });
      return;
    }
    const branch = runGit(workspace, ['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'main';
    const lastCommit = runGit(workspace, ['log', '-1', '--format=%h\t%ci\t%s']);
    res.json({
      repos: [{ repoUrl, branch, credentialId: '', lastCommit: lastCommit ?? '', workspacePath: workspace }],
      reason: '',
    });
  } catch (e) { fail(res, e); }
});

/** T06686：安装目录候选；按产品名/ID 在工作目录根下匹配前 3 个存在的目录。 */
jenkinsApi.get('/jenkins/suggest-dirs', (req, res) => {
  try {
    const product = String(req.query.product ?? '').trim();
    const conn = getJenkinsConnection();
    const root = conn.workspaceRoot;
    if (!root || !existsSync(root)) { res.json({ candidates: [], hint: '请先在设置 → Jenkins 配置工作目录根' }); return; }
    const terms = [product, product.replace(/[^A-Za-z0-9_-]/g, '')].filter(Boolean).map((s) => s.toLowerCase());
    const dirs = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .filter((name) => terms.some((t) => t && name.toLowerCase().includes(t)))
      .slice(0, 3)
      .map((name) => join(root, name).replace(/\\/g, '/'));
    res.json({ candidates: dirs, root: root.replace(/\\/g, '/') });
  } catch (e) { fail(res, e); }
});

/** T06688：脚本预览（不落库）；失败时返回行级校验错误，前端可定位到行。 */
jenkinsApi.post('/jenkins/preview', (req, res) => {
  try {
    const body = (req.body ?? {}) as Partial<CreateJobInput>;
    const conn = getJenkinsConfigView();
    const render = renderServedTemplate({
      productName: body.productName ?? '',
      repoUrl: body.repoUrl ?? '',
      branch: body.branch ?? conn.defaultBranch,
      installDir: body.installDir ?? '',
      scriptPath: body.scriptPath ?? '',
      nodeLabel: body.nodeLabel ?? conn.nodeLabel,
      environment: (body.environment ?? 'dev') as JenkinsEnvironment,
      stageEnabled: body.stageEnabled as never,
    });
    if (!render.validation.ok) {
      res.status(400).json({
        error: '脚本校验失败', code: 'JOB_SCRIPT_INVALID', hint: '按行号修正后再继续',
        validation: render.validation,
      });
      return;
    }
    res.json({
      script: render.content, lineCount: render.lineCount, byteLength: render.byteLength,
      stageCount: render.stageCount, skipParamCount: render.skipParamCount,
      configHash: render.configHash, templateVersion: render.version, validation: render.validation,
    });
  } catch (e) { fail(res, e); }
});

/** T06690：CI/CD 列表（本地事实来源；筛选用 query）。 */
jenkinsApi.get('/jenkins/jobs', (req, res) => {
  try {
    const rows = listJobs({
      product: String(req.query.product ?? '').trim() || undefined,
      env: String(req.query.env ?? '').trim() || undefined,
      status: String(req.query.status ?? '').trim() || undefined,
    });
    res.json({ jobs: rows, items: rows, total: rows.length, summary: {
      total: rows.length,
      idle: rows.filter((r) => r.status === 'idle').length,
      running: rows.filter((r) => r.status === 'running' || r.status === 'queue').length,
      failed: rows.filter((r) => r.status === 'failure').length,
    } });
  } catch (e) { fail(res, e); }
});

/** T06682/T06689：创建/更新 Job；同名同产品走更新，跨产品/无主同名拒绝。 */
jenkinsApi.post('/jenkins/jobs', async (req, res) => {
  try {
    const result = await createOrUpdateJob((req.body ?? {}) as CreateJobInput);
    res.status(201).json(result);
  } catch (e) { fail(res, e); }
});

jenkinsApi.get('/jenkins/jobs/:id', (req, res) => {
  try {
    const job = getJobById(req.params.id);
    if (!job) { res.status(404).json({ error: 'Job 不存在', code: 'JENKINS_JOB_NOT_FOUND' }); return; }
    const row = getJobRowById(req.params.id);
    const script = row?.config_xml.match(/<!\[CDATA\[([\s\S]*?)\]\]>/)?.[1] ?? '';
    const builds = listBuilds({ jobId: req.params.id, limit: 20 });
    res.json({ job, script, audit: listBuildAudit({ target: job.jobFullName, limit: 20 }), builds: builds.builds, kpi: builds.kpi });
  } catch (e) { fail(res, e); }
});

/** T06690：Job 维度的构建历史（近 20），供详情/历史 Tab 与外部 Agent 使用。 */
jenkinsApi.get('/jenkins/jobs/:id/builds', (req, res) => {
  try {
    const job = getJobById(req.params.id);
    if (!job) { res.status(404).json({ error: 'Job 不存在', code: 'JENKINS_JOB_NOT_FOUND' }); return; }
    const list = listBuilds({ jobId: req.params.id, limit: 20 });
    res.json({ builds: list.builds, items: list.builds, total: list.kpi.total });
  } catch (e) { fail(res, e); }
});

/** T06697：Job 参数与配置编辑——沿用原 Job 全名，只允许同产品覆盖；脚本可编辑但必须再次校验。 */
jenkinsApi.put('/jenkins/jobs/:id', async (req, res) => {
  try {
    const row = getJobRowById(req.params.id);
    if (!row) { res.status(404).json({ error: 'Job 不存在', code: 'JENKINS_JOB_NOT_FOUND' }); return; }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const currentStages = JSON.parse(row.stages_json || '{}') as Record<string, boolean>;
    const stageEnabled = body.stageEnabled && typeof body.stageEnabled === 'object'
      ? body.stageEnabled as Record<string, boolean>
      : currentStages;
    const result = await createOrUpdateJob({
      productId: row.product_id,
      productName: row.product_name,
      environment: String(body.environment ?? row.environment) as JenkinsEnvironment,
      jobName: row.job_full_name,
      repoUrl: String(body.repoUrl ?? row.repo_url),
      branch: String(body.branch ?? row.branch),
      installDir: String(body.installDir ?? row.install_dir),
      scriptPath: String(body.scriptPath ?? row.script_path),
      nodeLabel: String(body.nodeLabel ?? row.node_label),
      stageEnabled: stageEnabled as CreateJobInput['stageEnabled'],
      script: typeof body.script === 'string' ? body.script : undefined,
      previewHash: typeof body.previewHash === 'string' ? body.previewHash : undefined,
    });
    recordJenkinsAudit('job.edit', row.job_full_name, {
      environment: String(body.environment ?? row.environment),
      fields: Object.keys(body).filter((k) => k !== 'script' && k !== 'previewHash'),
    });
    res.json(result);
  } catch (e) { fail(res, e); }
});

/** T06683：删除；确认由前端 body 显式传 confirm:true。 */
jenkinsApi.delete('/jenkins/jobs/:id', async (req, res) => {
  try {
    res.json(await deleteJob(req.params.id, (req.body as { confirm?: unknown } | undefined)?.confirm));
  } catch (e) { fail(res, e); }
});

/** T06688：用户编辑后的脚本再次校验（不落库）。 */
jenkinsApi.post('/jenkins/validate', (req, res) => {
  try {
    const script = String((req.body as { script?: unknown } | undefined)?.script ?? '');
    res.json(validateJenkinsfile(script));
  } catch (e) { fail(res, e); }
});

/** T06690：CI/CD 构建列表 + KPI；按 Job/状态/关键词过滤。 */
jenkinsApi.get('/jenkins/builds', (req, res) => {
  try {
    res.json(listBuilds({
      jobId: String(req.query.jobId ?? '').trim() || undefined,
      status: String(req.query.status ?? '').trim() || undefined,
      q: String(req.query.q ?? '').trim() || undefined,
      limit: Number(req.query.limit ?? 100) || 100,
    }));
  } catch (e) { fail(res, e); }
});

/** T06691：触发构建（同 Job 不并发）。 */
jenkinsApi.post('/jenkins/jobs/:id/builds', async (req, res) => {
  try {
    const body = (req.body ?? {}) as { gitBranch?: string; environment?: string };
    res.status(201).json(await triggerBuild(req.params.id, body));
  } catch (e) { fail(res, e); }
});

jenkinsApi.get('/jenkins/builds/:id', (req, res) => {
  try {
    const build = getBuildById(req.params.id);
    if (!build) { res.status(404).json({ error: '构建不存在', code: 'BUILD_NOT_FOUND' }); return; }
    res.json(build);
  } catch (e) { fail(res, e); }
});

/** T06691：显式轮询一次（前端 5s 定时器调用；服务端不驻留轮询循环）。 */
jenkinsApi.post('/jenkins/builds/:id/poll', async (req, res) => {
  try { res.json(await pollBuild(req.params.id)); } catch (e) { fail(res, e); }
});

/** T06694：日志尾 500 行 + 脱敏；返回脱敏计数供界面提示。 */
jenkinsApi.get('/jenkins/builds/:id/log', async (req, res) => {
  try { res.json(await getBuildLog(req.params.id)); } catch (e) { fail(res, e); }
});

/** T06696：中止；queue 取消排队，running 发 stop；已终态拒绝。 */
jenkinsApi.post('/jenkins/builds/:id/abort', async (req, res) => {
  try { res.json(await abortBuild(req.params.id)); } catch (e) { fail(res, e); }
});

/** T06695：审计查询（event/target/since/limit）。 */
jenkinsApi.get('/jenkins/audit', (req, res) => {
  try {
    res.json({ items: listBuildAudit({
      event: String(req.query.event ?? '').trim() || undefined,
      target: String(req.query.target ?? '').trim() || undefined,
      since: String(req.query.since ?? '').trim() || undefined,
      limit: Number(req.query.limit ?? 50) || 50,
    }) });
  } catch (e) { fail(res, e); }
});
