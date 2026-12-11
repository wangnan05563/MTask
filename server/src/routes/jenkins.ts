import { Router } from 'express';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getDb } from '../db/connection.js';
import { getJenkinsConnection, getJenkinsConfigView, recordJenkinsAudit, JenkinsNotReadyError } from '../services/jenkinsSettings.js';
import { JenkinsApiError } from '../services/jenkins/client.js';
import {
  createOrUpdateJob, deleteJob, extractPipelineScript, getJobById, getJobRowById, isCustomScriptRow, listJobs, templateSpec,
  JenkinsJobValidationError, type CreateJobInput,
} from '../services/jenkins/jobs.js';
import {
  abortBuild, getBuildById, getBuildLog, JenkinsBuildError, listBuildArtifacts, listBuildAudit, listBuilds, listLatestBuilds, pollBuild, triggerBuild,
} from '../services/jenkins/builds.js';
import type { JenkinsEnvironment } from '../services/jenkins/templates/served.js';

/**
 * T06680~T06689：Jenkins 业务端点（预览、产品仓库采集、目录建议、Job 列表/创建/删除）。
 * 设置端点仍由 `jenkinsSettings.ts` 提供；这里只消费已保存且健康的连接。
 */
export const jenkinsApi = Router();

type AsyncRoute = (req: import('express').Request, res: import('express').Response) => Promise<void>;

/** Express 4 的 RequestHandler 返回 void；异步 handler 必须显式接住 rejection，避免未处理 Promise。 */
function asRoute(handler: AsyncRoute): import('express').RequestHandler {
  return (req, res, next) => {
    handler(req, res).catch(next);
  };
}

function fail(res: import('express').Response, e: unknown): void {
  if (e instanceof JenkinsNotReadyError) {
    res.status(409).json({ error: e.message, message: e.message, code: e.code, hint: e.hint });
    return;
  }
  if (e instanceof JenkinsJobValidationError) {
    res.status(400).json({ error: e.message, message: e.message, code: e.code, hint: e.hint });
    return;
  }
  if (e instanceof JenkinsBuildError) {
    res.status(e.code === 'BUILD_ALREADY_RUNNING' ? 409 : 400).json({ error: e.message, message: e.message, code: e.code, hint: e.hint });
    return;
  }
  if (e instanceof JenkinsApiError) {
    const status = e.code === 'JENKINS_NOT_READY' ? 409 : (e.status >= 400 && e.status < 600 ? e.status : 502);
    res.status(status).json({ error: e.message, message: e.message, code: e.code, hint: e.hint, detail: e.detail });
    return;
  }
  const message = e instanceof Error ? e.message : String(e);
  res.status(500).json({ error: message, message, code: 'INTERNAL_ERROR' });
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

/** Git remote 可能内嵌 user:token；采集时剥离，避免进入 config.xml/数据库/UI。 */
function scrubRepoUrl(raw: string): string {
  const value = raw.trim();
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      return parsed.toString();
    }
  } catch { /* SCP-like URL 不是标准 URL，走下方正则兜底 */ }
  return value.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, '$1');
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
    const rawRepoUrl = runGit(workspace, ['remote', 'get-url', 'origin']);
    if (!rawRepoUrl) {
      res.json({ repos: [], reason: 'not-a-repo', hint: '工作空间不是 Git 仓库或未配置 origin' });
      return;
    }
    const repoUrl = scrubRepoUrl(rawRepoUrl);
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
    const terms = [product, product.replaceAll(/[^A-Za-z0-9_-]/g, '')].filter(Boolean).map((s) => s.toLowerCase());
    const dirs = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .filter((name) => terms.some((t) => t && name.toLowerCase().includes(t)))
      .slice(0, 3)
      .map((name) => join(root, name).replaceAll('\\', '/'));
    res.json({ candidates: dirs, root: root.replaceAll('\\', '/') });
  } catch (e) { fail(res, e); }
});

/** T06688：脚本预览（不落库）；失败时返回行级校验错误，前端可定位到行。 */
jenkinsApi.post('/jenkins/preview', (req, res) => {
  try {
    const body = (req.body ?? {}) as Partial<CreateJobInput>;
    const conn = getJenkinsConfigView();
    // T06857（P1）：模板由请求显式选择，缺省 served 保持既有卡片行为
    const spec = templateSpec(body.template);
    const render = spec.render({
      productName: body.productName ?? '',
      repoUrl: body.repoUrl ?? '',
      branch: body.branch ?? conn.defaultBranch,
      installDir: body.installDir ?? '',
      scriptPath: body.scriptPath ?? '',
      nodeLabel: body.nodeLabel ?? conn.nodeLabel,
      environment: (body.environment ?? 'dev') as JenkinsEnvironment,
      stageEnabled: (body.stageEnabled ?? {}) as Record<string, boolean>,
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
    const latestBuilds = listLatestBuilds();
    const jobs = rows.map((job) => ({ ...job, latestBuild: latestBuilds[job.id] ?? null }));
    res.json({ jobs, items: jobs, total: jobs.length, summary: {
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
    const script = extractPipelineScript(row?.config_xml ?? '');
    const builds = listBuilds({ jobId: req.params.id, limit: 20 });
    res.json({
      job, script,
      // 编辑弹窗据此区分“模板生成的脚本”和“用户自定义脚本”，避免无提示覆盖。
      scriptCustomized: row ? isCustomScriptRow(row) : false,
      audit: listBuildAudit({ target: job.jobFullName, limit: 20 }), builds: builds.builds, kpi: builds.kpi,
    });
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
const updateJobHandler = asRoute(async (req, res) => {
  try {
    const row = getJobRowById(req.params.id);
    if (!row) { res.status(404).json({ error: 'Job 不存在', code: 'JENKINS_JOB_NOT_FOUND' }); return; }
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.script !== undefined && typeof body.script !== 'string') {
      res.status(400).json({ error: 'Jenkinsfile 必须是字符串', code: 'JOB_SCRIPT_INVALID' });
      return;
    }
    const currentStages = JSON.parse(row.stages_json || '{}') as Record<string, boolean>;
    const stageEnabled = body.stageEnabled && typeof body.stageEnabled === 'object'
      ? body.stageEnabled as Record<string, boolean>
      : currentStages;
    const nextBranch = String(body.branch ?? row.branch);
    const nextRepoUrl = String(body.repoUrl ?? row.repo_url);
    const nextInstallDir = String(body.installDir ?? row.install_dir);
    const nextScriptPath = String(body.scriptPath ?? row.script_path);
    const nextNodeLabel = String(body.nodeLabel ?? row.node_label);
    const nextEnvironment = String(body.environment ?? row.environment);
    const stableStages = (value: Record<string, boolean>) => JSON.stringify(
      Object.keys(value).sort((a, b) => a.localeCompare(b)).map((key) => [key, value[key] === true]),
    );
    const paramsChanged = nextBranch !== row.branch
      || nextRepoUrl !== row.repo_url
      || nextInstallDir.replaceAll('\\', '/') !== row.install_dir
      || nextScriptPath !== row.script_path
      || nextNodeLabel !== row.node_label
      || nextEnvironment !== row.environment
      || stableStages(stageEnabled) !== stableStages(currentStages);

    const rawScriptMode = body.scriptMode;
    if (rawScriptMode !== undefined && rawScriptMode !== 'custom' && rawScriptMode !== 'regenerate') {
      res.status(400).json({
        error: 'scriptMode 仅支持 custom / regenerate',
        code: 'JOB_SCRIPT_MODE_INVALID',
        hint: '自定义脚本传 scriptMode=custom；按新参数重渲染传 scriptMode=regenerate',
      });
      return;
    }
    let scriptMode = rawScriptMode as 'custom' | 'regenerate' | undefined;
    let script = typeof body.script === 'string' && body.script.trim() ? body.script : undefined;
    const existingScript = extractPipelineScript(row.config_xml ?? '');
    const customScript = isCustomScriptRow(row);

    // 没传脚本也没声明模式时，先判断库内脚本是否仍等于模板生成结果：
    // - 模板脚本：参数变了直接重渲染；
    // - 自定义脚本：参数没变就原样保留；参数变了必须显式确认，禁止静默覆盖。
    if (!script && !scriptMode) {
      if (customScript) {
        if (paramsChanged && body.confirmOverwriteScript !== true) {
          res.status(409).json({
            error: '该 Job 使用自定义 Jenkinsfile，修改参数会覆盖自定义内容',
            code: 'JOB_SCRIPT_CUSTOM_CONFIRM',
            hint: '确认覆盖请传 confirmOverwriteScript:true；否则先传 script 合并自定义内容',
          });
          return;
        }
        if (paramsChanged) {
          scriptMode = 'regenerate';
        } else {
          script = existingScript;
          scriptMode = 'custom';
        }
      } else {
        scriptMode = 'regenerate';
      }
    } else if (scriptMode === 'custom' && !script) {
      // custom 必须显式提交要保留的脚本；不再用库内原文兜底，
      // 否则外部调用方可在参数已变化时不带脚本、绕过“配置漂移”确认。
      res.status(400).json({ error: '自定义脚本模式必须提供 Jenkinsfile 内容', code: 'JOB_SCRIPT_REQUIRED' });
      return;
    }
    if (scriptMode === 'custom' && !script?.trim()) {
      res.status(400).json({ error: '自定义脚本模式必须提供 Jenkinsfile 内容', code: 'JOB_SCRIPT_REQUIRED' });
      return;
    }

    const result = await createOrUpdateJob({
      productId: row.product_id,
      productName: row.product_name,
      // T06857：编辑必须沿用 Job 自己的模板，否则前端模板 Job 一编辑就被 served 规则覆盖
      template: row.template === 'frontend' ? 'frontend' : 'served',
      environment: nextEnvironment as JenkinsEnvironment,
      jobName: row.job_full_name,
      repoUrl: nextRepoUrl,
      branch: nextBranch,
      installDir: nextInstallDir,
      scriptPath: nextScriptPath,
      nodeLabel: nextNodeLabel,
      stageEnabled: stageEnabled as CreateJobInput['stageEnabled'],
      // T06697：编辑参数时由模板按新参数重新生成 Jenkinsfile（agent/环境/目录/节点随之更新）；
      // scriptMode 显式区分“自定义脚本”和“按参数重生成”，不再只靠 script 是否存在猜测。
      script,
      scriptMode,
      previewHash: typeof body.previewHash === 'string' ? body.previewHash : undefined,
    });
    recordJenkinsAudit('job.edit', row.job_full_name, {
      environment: nextEnvironment,
      scriptMode: scriptMode ?? 'custom',
      paramsChanged,
      fields: Object.keys(body).filter((k) => k !== 'script' && k !== 'previewHash' && k !== 'confirmOverwriteScript'),
    });
    res.json(result);
  } catch (e) { fail(res, e); }
});
jenkinsApi.put('/jenkins/jobs/:id', updateJobHandler);
// PRD M14 契约使用 PATCH；PUT 保留给现有调用方，二者共用同一处理。
jenkinsApi.patch('/jenkins/jobs/:id', updateJobHandler);

/** T06683：删除；确认由前端 body 显式传 confirm:true。 */
jenkinsApi.delete('/jenkins/jobs/:id', async (req, res) => {
  try {
    res.json(await deleteJob(req.params.id, (req.body as { confirm?: unknown } | undefined)?.confirm));
  } catch (e) { fail(res, e); }
});

/** T06688：用户编辑后的脚本再次校验（不落库）；T06857 按 template 参数选择校验口径。 */
jenkinsApi.post('/jenkins/validate', (req, res) => {
  try {
    const body = (req.body ?? {}) as { script?: unknown; template?: unknown };
    res.json(templateSpec(String(body.template ?? 'served')).validate(String(body.script ?? '')));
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
const triggerBuildHandler = asRoute(async (req, res) => {
  try {
    const body = (req.body ?? {}) as { gitBranch?: string; environment?: string; idempotencyKey?: string };
    res.status(201).json(await triggerBuild(req.params.id, body));
  } catch (e) { fail(res, e); }
});
jenkinsApi.post('/jenkins/jobs/:id/builds', triggerBuildHandler);
// PRD M14 契约使用 /build；保留 /builds 兼容现有 UI 与外部脚本。
jenkinsApi.post('/jenkins/jobs/:id/build', triggerBuildHandler);

/**
 * T06857（PRD §10 P1）：GitLab/GitHub Webhook 自动触发。
 * 单机场景用共享 secret（环境变量 MTASK_JENKINS_WEBHOOK_SECRET）校验；未配置时禁用，
 * 避免端点默认敞开。支持 x-mtask-idempotency-key 防重复投递。
 */
jenkinsApi.post('/jenkins/webhook/:jobId', async (req, res) => {
  const expected = (process.env.MTASK_JENKINS_WEBHOOK_SECRET ?? '').trim();
  if (!expected) {
    res.status(503).json({ error: 'Webhook 未启用：请设置环境变量 MTASK_JENKINS_WEBHOOK_SECRET', code: 'WEBHOOK_DISABLED' });
    return;
  }
  const provided = String(req.header('x-mtask-webhook-secret') ?? '').trim();
  if (!provided || provided !== expected) {
    res.status(401).json({ error: 'Webhook secret 无效', code: 'WEBHOOK_UNAUTHORIZED' });
    return;
  }
  try {
    const idempotencyKey = String(req.header('x-mtask-idempotency-key') ?? (req.body as { idempotencyKey?: unknown } | undefined)?.idempotencyKey ?? '')
      .trim().slice(0, 128) || undefined;
    const build = await triggerBuild(req.params.jobId, { idempotencyKey });
    res.status(202).json({ ok: true, build });
  } catch (e) { fail(res, e); }
});

jenkinsApi.get('/jenkins/builds/:id', (req, res) => {
  try {
    const build = getBuildById(req.params.id);
    if (!build) { res.status(404).json({ error: '构建不存在', code: 'BUILD_NOT_FOUND' }); return; }
    res.json(build);
  } catch (e) { fail(res, e); }
});

/** FR-8：构建产物（终态轮询时从 Jenkins 落库）。 */
jenkinsApi.get('/jenkins/builds/:id/artifacts', (req, res) => {
  try {
    if (!getBuildById(req.params.id)) { res.status(404).json({ error: '构建不存在', message: '构建不存在', code: 'BUILD_NOT_FOUND' }); return; }
    res.json({ artifacts: listBuildArtifacts(req.params.id) });
  } catch (e) { fail(res, e); }
});

/** T06691：显式轮询一次（前端 5s 定时器调用；服务端不驻留轮询循环）。 */
jenkinsApi.post('/jenkins/builds/:id/poll', async (req, res) => {
  try { res.json(await pollBuild(req.params.id)); } catch (e) { fail(res, e); }
});

/** T06694：日志尾 500 行 + 脱敏；支持 offset 增量读取。 */
jenkinsApi.get('/jenkins/builds/:id/log', async (req, res) => {
  try {
    const rawOffset = Number(req.query.offset);
    res.json(await getBuildLog(req.params.id, Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : undefined));
  } catch (e) { fail(res, e); }
});

/**
 * T06857（P1）：构建日志 SSE 增量流。
 * 原链路是「状态轮询 → updatedAt 变化 → 抽屉整段重取」，日志新鲜度被 pollSec 钳住；
 * 这里以固定 2s 拉增量并推送，终态推 end 后主动断开，前端不必再等状态变化。
 * 拉取仍复用 getBuildLog：脱敏、尾 500 行截断、Jenkins 不可达时回本地缓存的口径与 REST 完全一致。
 */
jenkinsApi.get('/jenkins/builds/:id/log/stream', async (req, res) => {
  const buildId = req.params.id;
  if (!getBuildById(buildId)) {
    res.status(404).json({ error: '构建不存在', message: '构建不存在', code: 'BUILD_NOT_FOUND' });
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // 隧道/反向代理可能缓冲 SSE；声明禁用，避免日志帧被攒到连接结束才到浏览器
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');

  let closed = false;
  let busy = false;
  let offset: number | undefined;
  const heartbeat = setInterval(() => {
    if (!closed) { try { res.write(': hb\n\n'); } catch { /* 客户端已断开 */ } }
  }, 25000);
  const stop = (): void => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearInterval(timer);
    try { res.end(); } catch { /* 已断开 */ }
  };
  const send = (event: string, payload: unknown): void => {
    if (closed || res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  const tick = async (): Promise<void> => {
    // getBuildLog 会同步访问 Jenkins，慢于 2s 时跳过本拍，防止并发重叠把同一 offset 拉两遍
    if (closed || busy) return;
    busy = true;
    try {
      const dto = await getBuildLog(buildId, offset);
      offset = dto.logOffset;
      send('jenkins.log', {
        logTail: dto.logTail,
        logStartLine: dto.logStartLine,
        logLineCount: dto.logLineCount,
        logRedactedCount: dto.logRedactedCount,
        redactedCount: dto.redactedCount,
        logStale: dto.logStale === true,
        status: dto.status,
        updatedAt: dto.updatedAt,
      });
      if (['success', 'failure', 'aborted', 'unknown'].includes(dto.status)) {
        send('jenkins.log.end', { status: dto.status });
        stop();
      }
    } catch (e) {
      const code = e instanceof JenkinsBuildError ? e.code : 'LOG_STREAM_FAILED';
      send('jenkins.log.error', { error: e instanceof Error ? e.message : String(e), code });
      stop();
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => { void tick(); }, 2000);
  req.on('close', stop);
  res.on('close', stop);
  await tick();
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
