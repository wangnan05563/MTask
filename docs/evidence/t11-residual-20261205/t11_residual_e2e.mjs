/**
 * MTask 十一期剩余未验证任务实测（隔离实例 + 真实 Jenkins + Chrome CDP）
 * 覆盖：T06689 前缀保护 / T06693 失败诊断 / T06697 编辑配置 / T06695 审计 90 天清理
 * 用法：node C:/pyfix_tmp/t11_residual_e2e.mjs
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = 'D:/code/otherProjects/MTask';
const OUT = 'C:/pyfix_tmp/t11-residual-evidence';
const PORT = 39963;
const CLEANUP_PORT = 39964;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const JK = 'http://127.0.0.1:8081';
const JK_AUTH = 'Basic ' + Buffer.from('wangnan:wangnan').toString('base64');

for (const p of [CHROME, ELECTRON, join(ROOT, 'server', 'dist', 'index.js'), join(ROOT, 'web', 'dist', 'index.html')]) {
  if (!existsSync(p)) { console.error(`缺少依赖：${p}`); process.exit(2); }
}
mkdirSync(OUT, { recursive: true });
const AUDIT_HELPER = join(OUT, 'audit-insert.cjs');
writeFileSync(AUDIT_HELPER, `const Database = require('D:/code/otherProjects/MTask/node_modules/better-sqlite3');
const db = new Database(process.argv[2]);
const rows = JSON.parse(process.argv[3]);
const ins = db.prepare('INSERT INTO jenkins_audit (id,event,actor,target,detail_json,created_at) VALUES (?,?,?,?,?,?)');
for (const r of rows) ins.run(r.id, r.event, 'local', 'jenkins', '{}', r.created_at);
db.close();
`, 'utf8');
function insertAuditRows(dbPath, rows) {
  execFileSync(ELECTRON, [AUDIT_HELPER, dbPath, JSON.stringify(rows)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'pipe',
    timeout: 30_000,
  });
}
const checks = [];
const say = (name, ok, extra) => {
  const item = { name, ok: Boolean(ok), extra };
  checks.push(item);
  console.log(`[${item.ok ? 'PASS' : 'FAIL'}] ${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 1000)}`}`);
};
const save = () => writeFileSync(join(OUT, 'result.json'), JSON.stringify({
  startedAt, finishedAt: new Date().toISOString(), pass: checks.filter((x) => x.ok).length,
  fail: checks.filter((x) => !x.ok).length, checks,
}, null, 2), 'utf8');
const log = (s) => appendFileSync(join(OUT, 'run.log'), `${new Date().toISOString()} ${s}\n`, 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const killTree = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* */ } };
const startedAt = new Date().toISOString();

function makeApi(port) {
  return async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: r.status, data };
  };
}

async function waitHealth(port, timeoutMs = 150_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return true;
    } catch { /* */ }
    await sleep(300);
  }
  return false;
}

function startServer(port, dataDir, label) {
  const proc = spawn(ELECTRON, [join(ROOT, 'server', 'dist', 'index.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      MTask_PORT: String(port),
      MTask_DATA_DIR: dataDir,
      MTASK_SKIP_STARTUP_MAINTENANCE: '1',
      MTASK_STARTUP_DELAY_MS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (d) => { out += String(d); });
  proc.stderr.on('data', (d) => { out += String(d); });
  return { proc, boot: () => out.slice(-2000), label };
}

async function jkFetch(method, path, { body, headers = {}, raw = false } = {}) {
  const r = await fetch(`${JK}${path}`, { method, headers: { Authorization: JK_AUTH, ...headers }, body });
  const text = await r.text();
  return { status: r.status, text, headers: r.headers, data: raw ? text : (() => { try { return JSON.parse(text); } catch { return text; } })() };
}

async function jkSession() {
  const r = await jkFetch('GET', '/crumbIssuer/api/json');
  if (r.status !== 200 || !r.data?.crumb) throw new Error(`Jenkins crumb 获取失败 status=${r.status}`);
  const cookies = r.headers.getSetCookie?.() ?? [];
  const cookie = cookies.map((c) => String(c).split(';')[0]).join('; ');
  return { crumb: r.data, cookie };
}

async function jkPostForm(session, path, form) {
  const body = new URLSearchParams(form).toString();
  return jkFetch('POST', path, {
    body,
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      [session.crumb.crumbRequestField]: session.crumb.crumb,
      ...(session.cookie ? { cookie: session.cookie } : {}),
    },
    raw: true,
  });
}

async function getJenkinsConfig(jobFullName) {
  const r = await jkFetch('GET', `/job/${encodeURIComponent(jobFullName)}/config.xml`, { raw: true });
  return r;
}

async function setFailScript(jobFullName) {
  const cfg = await getJenkinsConfig(jobFullName);
  if (cfg.status !== 200) throw new Error(`读取 config.xml 失败 ${cfg.status}`);
  const failScript = `pipeline {
  agent any
  stages {
    stage('上传') {
      steps {
        echo 'T06693 intentional failure before upload'
        error 'T06693 intentional failure: upload command exit 17'
      }
    }
  }
}`;
  const xmlEscape = (v) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c] ?? c));
  const next = cfg.text.replace(/<script>[\s\S]*?<\/script>/, `<script>${xmlEscape(failScript)}</script>`);
  if (next === cfg.text) throw new Error('config.xml 未匹配到 <script> 段');
  const sess = await jkSession();
  const r = await jkFetch('POST', `/job/${encodeURIComponent(jobFullName)}/config.xml`, {
    body: next,
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      [sess.crumb.crumbRequestField]: sess.crumb.crumb,
      ...(sess.cookie ? { cookie: sess.cookie } : {}),
    },
    raw: true,
  });
  return { status: r.status, body: r.text.slice(0, 300) };
}

async function pollBuildUntil(api, jobId, buildId, timeoutMs = 180_000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    // 服务端不驻留轮询循环，必须显式 POST /poll 推进队列→构建→终态（UI 也是 5s 调这个端点）。
    const p = await api('POST', `/api/jenkins/builds/${buildId}/poll`);
    last = p.data ?? null;
    if (last && ['success', 'failure', 'aborted', 'unstable'].includes(last.status)) return last;
    await sleep(2000);
  }
  return last;
}

let chrome = null; let ws = null; let server = null; let server2 = null;
let DATA_DIR = ''; let CLEANUP_DIR = '';

try {
  // ---------- 主隔离实例 ----------
  DATA_DIR = mkdtempSync(join(tmpdir(), 'mtask-t11-main-'));
  server = startServer(PORT, DATA_DIR, 'main');
  const healthy = await waitHealth(PORT);
  say('ENV-01 主隔离实例健康检查', healthy, healthy ? { port: PORT } : { boot: server.boot() });
  if (!healthy) throw new Error('主实例未就绪');
  const api = makeApi(PORT);

  const projectName = `MTask十一期-残留验证-${Date.now()}`;
  const proj = await api('POST', '/api/projects', {
    name: projectName, description: 'T06689/T06693/T06697 隔离验证', productKey: 'mtask-t11-residual',
    workspacePath: 'D:/code/otherProjects/MTask',
  });
  const projectId = proj.data?.id;
  say('ENV-02 创建隔离项目（绑定真实仓库工作区）', (proj.status === 201 || proj.status === 200) && Boolean(projectId), { status: proj.status, projectId, error: proj.data?.error });
  if (!projectId) throw new Error('项目创建失败');

  const repos = await api('GET', `/api/jenkins/products/${projectId}/repos`);
  say('ENV-03 仓库采集（向导第 1 步）', repos.status === 200 && Array.isArray(repos.data?.repos) && repos.data.repos.length > 0,
    { status: repos.status, repos: repos.data?.repos, reason: repos.data?.reason, hint: repos.data?.hint });

  const draft = {
    url: JK, username: 'wangnan', token: 'wangnan', nodeLabel: 'built-in verify-node',
    jobPrefix: 'MTask-', workspaceRoot: 'C:/pyfix_tmp/mtask-ui-verify', defaultBranch: 'main', timeoutSec: 600, pollSec: 5,
  };
  const cfg = await api('PUT', '/api/settings/jenkins', draft);
  say('ENV-04 保存真实 Jenkins 配置', cfg.status === 200 && cfg.data?.configured === true, { status: cfg.status, error: cfg.data?.error, configured: cfg.data?.configured });
  const probe = await api('POST', '/api/settings/jenkins/test', draft);
  say('ENV-05 真实 Jenkins 四项探针 4/4', probe.status === 200 && probe.data?.passed === 4,
    probe.data?.probes?.map((p) => `${p.key}:${p.ok}`) ?? probe.data);

  // 模板校验要求至少一个阶段；只开 Sonar（无 sonar-project.properties 时模板自身跳过并成功），
  // 避免在本机执行 git/maven/部署动作，同时保留真实 Jenkins 构建链路。
  const onlySonar = { code: false, maven: false, sonar: true, backup: false, upload: false, config: false, redis: false, zk: false, serve: false };
  const baseJob = {
    productId: projectId, productName: projectName, environment: 'dev',
    repoUrl: 'https://github.com/wangnan05563/MTask.git', branch: 'main',
    installDir: 'C:/pyfix_tmp/t11-ui/t06697-before', scriptPath: '', nodeLabel: 'built-in',
    stageEnabled: onlySonar, template: 'served',
    jobName: 'MTask-T06697-dev',
  };

  // ---------- T06689：非当前前缀必须原样暴露且阻止创建 ----------
  const badCreate = await api('POST', '/api/jenkins/jobs', { ...baseJob, jobName: 'NotAllowed-Job' });
  say('T06689-API 非前缀 Job 创建被拒', badCreate.status === 400 && badCreate.data?.code === 'JOB_PREFIX_INVALID',
    { status: badCreate.status, code: badCreate.data?.code, error: badCreate.data?.error });

  // ---------- T06697：创建 → 编辑分支/目录/节点 → config.xml 与构建日志 ----------
  const created = await api('POST', '/api/jenkins/jobs', baseJob);
  const t97Id = created.data?.jobId;
  say('T06697-01 创建 Job', created.status === 201 && Boolean(t97Id), { status: created.status, jobId: t97Id, error: created.data?.error });
  const cfgBefore = await getJenkinsConfig('MTask-T06697-dev');
  say('T06697-02 创建时 config.xml 旧目录生效', cfgBefore.status === 200 && cfgBefore.text.includes('t06697-before'), { status: cfgBefore.status });

  const updated = await api('PUT', `/api/jenkins/jobs/${t97Id}`, {
    branch: 'main', installDir: 'C:/pyfix_tmp/t11-ui/t06697-after', nodeLabel: 'verify-node',
    scriptPath: 't06697-after/target/bemp-served.jar', stageEnabled: onlySonar,
    repoUrl: 'https://github.com/wangnan05563/MTask.git',
  });
  say('T06697-03 编辑 Job（分支/目录/节点）', updated.status === 200, { status: updated.status, error: updated.data?.error, action: updated.data?.action });
  const jobAfter = await api('GET', `/api/jenkins/jobs/${t97Id}`);
  const jd = jobAfter.data?.job;
  say('T06697-04 详情使用新配置', jd?.branch === 'main' && jd?.installDir === 'C:/pyfix_tmp/t11-ui/t06697-after' && jd?.nodeLabel === 'verify-node' && jd?.scriptPath === 't06697-after/target/bemp-served.jar',
    { branch: jd?.branch, installDir: jd?.installDir, nodeLabel: jd?.nodeLabel, scriptPath: jd?.scriptPath });
  const cfgAfter = await getJenkinsConfig('MTask-T06697-dev');
  const cfgAfterDecoded = cfgAfter.text.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const hasAfterDir = cfgAfter.status === 200 && cfgAfterDecoded.includes('t06697-after');
  const hasNode = cfgAfter.status === 200 && /label\s+'verify-node'/.test(cfgAfterDecoded);
  say('T06697-05 config.xml 更新目录与节点标签', hasAfterDir && hasNode, { status: cfgAfter.status, hasAfterDir, hasNode });

  const trig97 = await api('POST', `/api/jenkins/jobs/${t97Id}/builds`, { gitBranch: 'main' });
  const b97Id = trig97.data?.id;
  say('T06697-06 触发编辑后的构建', trig97.status === 201 && Boolean(b97Id), { status: trig97.status, buildId: b97Id, error: trig97.data?.error });
  const b97 = b97Id ? await pollBuildUntil(api, t97Id, b97Id) : null;
  say('T06697-07 构建成功', b97?.status === 'success', { status: b97?.status, buildNumber: b97?.buildNumber, errorCode: b97?.errorCode });
  const b97log = b97Id ? await api('GET', `/api/jenkins/builds/${b97Id}/log`) : null;
  const b97logText = String(b97log?.data?.logTail ?? b97log?.data?.log ?? b97log?.data?.text ?? b97log?.data?.content ?? '');
  say('T06697-08 构建日志使用新安装目录', /t06697-after/.test(b97logText), { logTail: b97logText.slice(-500), status: b97log?.status });

  // ---------- T06693：真实失败构建 → error_code / error_hint → UI 抽屉 ----------
  const failJob = await api('POST', '/api/jenkins/jobs', { ...baseJob, jobName: 'MTask-T06693-Fail-dev', installDir: 'C:/pyfix_tmp/t11-ui/t06693-fail' });
  const t93Id = failJob.data?.jobId;
  say('T06693-01 创建失败场景 Job', failJob.status === 201 && Boolean(t93Id), { status: failJob.status, jobId: t93Id, error: failJob.data?.error });
  const failCfg = await setFailScript('MTask-T06693-Fail-dev');
  say('T06693-02 写入真实失败 Pipeline', failCfg.status === 200, failCfg);
  const trig93 = await api('POST', `/api/jenkins/jobs/${t93Id}/builds`, { gitBranch: 'main' });
  const b93Id = trig93.data?.id;
  say('T06693-03 触发失败构建', trig93.status === 201 && Boolean(b93Id), { status: trig93.status, buildId: b93Id, error: trig93.data?.error });
  const b93 = b93Id ? await pollBuildUntil(api, t93Id, b93Id) : null;
  say('T06693-04 构建状态为失败', b93?.status === 'failure', { status: b93?.status, buildNumber: b93?.buildNumber });
  say('T06693-05 失败构建写入结构化 error_code', b93?.errorCode === 'JENKINS_BUILD_FAILED' && Boolean(b93?.errorMessage) && Boolean(b93?.errorHint),
    { errorCode: b93?.errorCode, errorMessage: b93?.errorMessage, errorHint: b93?.errorHint });
  const b93Detail = b93Id ? await api('GET', `/api/jenkins/builds/${b93Id}`) : null;
  say('T06693-06 构建详情 DTO 返回错误诊断', b93Detail?.data?.errorCode === 'JENKINS_BUILD_FAILED' && Boolean(b93Detail?.data?.errorHint),
    { errorCode: b93Detail?.data?.errorCode, errorHint: b93Detail?.data?.errorHint });

  // ---------- Chrome + CDP ----------
  chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(OUT, 'chrome-profile')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1440,960', '--disable-features=Translate', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const cdpPort = await new Promise((resolve_, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome 30s 内未报出调试端口')), 30_000);
    const on = (d) => {
      buf += String(d);
      const m = /ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser/.exec(buf);
      if (m) { clearTimeout(timer); resolve_(Number(m[1])); }
    };
    chrome.stderr.on('data', on); chrome.stdout.on('data', on);
    chrome.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome 提前退出 code=${code}`)); });
  });
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const target = targets.find((x) => x.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve_, reject) => { ws.onopen = resolve_; ws.onerror = () => reject(new Error('CDP 连接失败')); });
  let seq = 0; const waits = new Map();
  ws.onmessage = (message) => {
    const msg = JSON.parse(String(message.data));
    if (msg.id !== undefined && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise((resolve_) => {
    const id = ++seq;
    waits.set(id, (msg) => resolve_(msg.error ? { __err: msg.error.message } : msg.result));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evl = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.__err) return { __err: r.__err };
    if (r.exceptionDetails) return { __err: String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 400) };
    return { value: r.result?.value };
  };
  const until = async (expression, ms = 20_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const r = await evl(expression);
      if (r.value) return r.value;
      await sleep(250);
    }
    return null;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r?.data) writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'));
  };
  const setInput = async (selector, value) => evl(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return 'no-el';
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter) return 'no-setter';
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value;
  })()`);
  const clickButtonIn = (scopeSel, text) => evl(`(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSel)});
    if (!scope) return 'no-scope';
    const btn = [...scope.querySelectorAll('button')].find((b) => b.textContent.trim().includes(${JSON.stringify(text)}));
    if (!btn) return 'no-button';
    btn.click(); return 'ok';
  })()`);
  const clickRowButton = (rowText, text) => evl(`(() => {
    const rows = [...document.querySelectorAll('[data-t06690="job-row"]')];
    const row = rows.find((r) => r.innerText.includes(${JSON.stringify(rowText)}));
    if (!row) return 'no-row';
    const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)});
    if (!btn) return 'no-button';
    btn.click(); return 'ok';
  })()`);
  const panelText = () => evl(`(() => { const el = document.querySelector('[data-t06685="jenkins-panel"]'); return el ? el.innerText.replace(/\\s+/g, ' ') : ''; })()`).then((r) => r.value ?? '');

  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/#/project/${projectId}/report` });
  await until(`Boolean(document.querySelector('[data-t06008="function-card-shell"]'))`, 30_000);
  // 首次进入能力中心会弹 1/3 使用向导，会遮挡卡片点击；等它渲染出来后跳过。
  const visibleSkip = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '跳过' && b.getBoundingClientRect().width > 0)`;
  const skipReady = await until(`Boolean(${visibleSkip})`, 8000);
  const skipResult = await evl(`(() => { const btn = ${visibleSkip}; if (!btn) return 'none'; btn.click(); return 'skipped'; })()`);
  const modalGone = await until(`!(${visibleSkip})`, 5000);
  say('T06689-00 关闭能力中心使用向导', skipResult.value === 'none' || (skipResult.value === 'skipped' && Boolean(modalGone)), { skipReady, skipResult, modalGone });
  const reportReady = await until(`Boolean([...document.querySelectorAll('[data-t06008="function-card-shell"]')].find((x) => x.innerText.includes('Jenkins 流程编排')))`, 30_000);
  say('T06689-01 能力中心页面加载', Boolean(reportReady));
  const openCard = await evl(`(() => {
    const shell = [...document.querySelectorAll('[data-t06008="function-card-shell"]')].find((x) => x.innerText.includes('Jenkins 流程编排'));
    if (!shell) return 'no-card';
    const btn = shell.querySelector('button[aria-label="Jenkins 流程编排"]') ?? shell.querySelector('button');
    if (!btn) return 'no-button';
    btn.click(); return 'ok';
  })()`);
  say('T06689-02 打开 Jenkins 流程编排卡', openCard.value === 'ok', openCard);
  const step1 = await until(`Boolean(document.querySelector('[data-t06686="step1"]'))`, 15_000);
  say('T06689-03 向导第 1 步可见', Boolean(step1));
  const selectedProject = await evl(`document.querySelector('#jenkins-project')?.value ?? ''`);
  if (!selectedProject.value) await setInput('#jenkins-project', projectId);
  const repoReady = await until(`Boolean(document.querySelector('[data-t06686="step1"] input[type="radio"]'))`, 30_000);
  const step1Text = await panelText();
  say('T06689-04 第 1 步采集到仓库', Boolean(repoReady), step1Text.slice(0, 600));
  await shot('t06689-01-step1.png');
  if (!repoReady) throw new Error('第 1 步未采集到仓库，无法继续向导');
  const next1 = await clickButtonIn('[data-t06686="step1"]', '下一步');
  const step2 = await until(`Boolean(document.querySelector('[data-t06686="step2"]'))`, 10_000);
  say('T06689-05 进入第 2 步', next1.value === 'ok' && Boolean(step2));

  // 保持默认九个阶段全开（不执行，仅生成预览），避免人为缩阶段触发模板校验口径差异。
  const installSet = await setInput('#jenkins-install', 'C:/pyfix_tmp/t11-ui/t06689');
  const nodeSet = await setInput('#jenkins-node', 'built-in');
  say('T06689-06 填写安装目录与节点标签', installSet.value === 'C:/pyfix_tmp/t11-ui/t06689' && nodeSet.value === 'built-in', { installSet, nodeSet });
  const gen = await clickButtonIn('[data-t06686="step2"]', '生成并预览脚本');
  const step3 = await until(`Boolean(document.querySelector('[data-t06688="step3"] textarea'))`, 30_000);
  say('T06689-07 生成并进入第 3 步', gen.value === 'ok' && Boolean(step3), { gen, stepText: (await panelText()).slice(0, 400) });
  await evl(`(() => { const c = document.querySelector('[data-t06688="step3"] input[type="checkbox"]'); if (c && !c.checked) c.click(); return c ? c.checked : null; })()`);
  const next3 = await clickButtonIn('[data-t06688="step3"]', '下一步');
  const step4 = await until(`Boolean(document.querySelector('[data-t06689="step4"]'))`, 10_000);
  say('T06689-08 进入第 4 步', next3.value === 'ok' && Boolean(step4));
  const inputSet = await setInput('[data-t06689="job-name"]', 'NotAllowed-Job');
  await sleep(500);
  const state = await evl(`(() => {
    const input = document.querySelector('[data-t06689="job-name"]');
    const btn = document.querySelector('[data-t06689="create"]');
    const alert = document.querySelector('#jenkins-job-prefix-error');
    return {
      value: input?.value ?? null,
      ariaInvalid: input?.getAttribute('aria-invalid') ?? null,
      disabled: btn ? btn.disabled : null,
      alert: alert ? alert.innerText.replace(/\\s+/g, ' ') : null,
      panel: document.querySelector('[data-t06685="jenkins-panel"]')?.innerText.replace(/\\s+/g, ' ').slice(0, 800) ?? '',
    };
  })()`);
  const s = state.value ?? {};
  say('T06689-09 非前缀输入原样保留，不再静默补前缀', inputSet.value === 'NotAllowed-Job' && s.value === 'NotAllowed-Job', { inputSet, value: s.value });
  say('T06689-10 非前缀即时提示前缀限制', s.ariaInvalid === 'true' && /必须以当前前缀/.test(s.alert ?? '') && /禁止创建或覆盖非当前前缀/.test(s.alert ?? ''),
    { ariaInvalid: s.ariaInvalid, alert: s.alert });
  say('T06689-11 非前缀禁用创建按钮', s.disabled === true, { disabled: s.disabled });
  await evl(`document.querySelector('[data-t06689="step4"]')?.scrollIntoView({ block: 'center' })`);
  await sleep(300);
  await shot('t06689-02-step4-nonprefix.png');

  // ---------- T06693 UI：失败行 + 抽屉诊断 ----------
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/#/project/${projectId}/cicd` });
  const cicdReady = await until(`Boolean(document.querySelector('[data-t06690="cicd-list"]'))`, 30_000);
  say('T06693-07 CI/CD 列表加载', Boolean(cicdReady));
  const failRow = await until(`(() => {
    const rows = [...document.querySelectorAll('[data-t06690="job-row"]')];
    const row = rows.find((r) => r.innerText.includes('MTask-T06693-Fail-dev'));
    return row ? { status: row.getAttribute('data-status'), text: row.innerText.replace(/\\s+/g, ' ').slice(0, 200) } : null;
  })()`, 20_000);
  say('T06693-08 失败 Job 行可见且标红', Boolean(failRow) && failRow.status === 'failure', failRow);
  const openDetail = await clickRowButton('MTask-T06693-Fail-dev', '详情');
  const drawer = await until(`Boolean(document.querySelector('[data-t06693="drawer"]'))`, 15_000);
  say('T06693-09 打开失败构建详情', openDetail.value === 'ok' && Boolean(drawer), openDetail);
  const drawerState = await until(`(() => {
    const el = document.querySelector('[data-t06693="drawer"]');
    if (!el) return null;
    const text = el.innerText.replace(/\\s+/g, ' ');
    const stages = [...el.querySelectorAll('[data-t06692="stagebar"] .cicd-stage')].map((n) => {
      const node = n.querySelector('.cicd-stage-node');
      return { name: n.innerText.trim(), cls: n.className, bg: node ? getComputedStyle(node).backgroundColor : '' };
    });
    const failed = stages.find((s) => s.cls.split(/\\s+/).includes('failure'));
    const failedRed = Boolean(failed) && ['rgb(220, 38, 38)', 'rgb(185, 28, 28)', 'rgb(239, 68, 68)'].includes(failed.bg);
    return { text: text.slice(0, 1200), stages, failed, failedRed, hasCode: text.includes('JENKINS_BUILD_FAILED'), hasHint: /失败阶段|检查命令退出码|重试/.test(text) };
  })()`, 30_000);
  say('T06693-10 抽屉将失败阶段「上传」标红', Boolean(drawerState?.failedRed) && String(drawerState?.failed?.name ?? '').includes('上传'),
    { failed: drawerState?.failed, failedRed: drawerState?.failedRed, stages: drawerState?.stages });
  say('T06693-11 抽屉显示 error_code 与可执行 error_hint', Boolean(drawerState?.hasCode && drawerState?.hasHint), { hasCode: drawerState?.hasCode, hasHint: drawerState?.hasHint, text: drawerState?.text?.slice(0, 800) });
  await shot('t06693-01-failure-drawer.png');

  save();
  log(`main checks pass=${checks.filter((x) => x.ok).length} fail=${checks.filter((x) => !x.ok).length}`);

  // ---------- T06695：隔离库注入 91 天前审计，首次写审计时清理 ----------
  CLEANUP_DIR = mkdtempSync(join(tmpdir(), 'mtask-t11-audit-'));
  server2 = startServer(CLEANUP_PORT, CLEANUP_DIR, 'audit');
  const h2 = await waitHealth(CLEANUP_PORT);
  say('T06695-01 审计隔离实例健康检查', h2, { port: CLEANUP_PORT });
  if (!h2) throw new Error('审计实例未就绪');
  const api2 = makeApi(CLEANUP_PORT);
  const dbPath = join(CLEANUP_DIR, 'mtask.db');
  const oldTs = new Date(Date.now() - 91 * 24 * 3600 * 1000).toISOString();
  const newTs = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString();
  // better-sqlite3 原生模块按 Electron ABI 编译，必须用 Electron 的 Node 运行时写隔离库。
  insertAuditRows(dbPath, [
    { id: 't11-old-audit', event: 'settings.jenkins.save', created_at: oldTs },
    { id: 't11-10day-audit', event: 'settings.jenkins.probe.ok', created_at: newTs },
  ]);
  const beforeAudit = await api2('GET', '/api/settings/jenkins/audit?limit=100');
  const beforeIds = (beforeAudit.data?.rows ?? []).map((r) => r.id);
  say('T06695-02 注入 91 天前与 10 天前审计', beforeIds.includes('t11-old-audit') && beforeIds.includes('t11-10day-audit'), { beforeIds });
  const save2 = await api2('PUT', '/api/settings/jenkins', draft);
  const afterAudit = await api2('GET', '/api/settings/jenkins/audit?limit=100');
  const afterRows = afterAudit.data?.rows ?? [];
  const afterIds = afterRows.map((r) => r.id);
  say('T06695-03 首次写审计触发 90 天清理', save2.status === 200 && !afterIds.includes('t11-old-audit') && afterIds.includes('t11-10day-audit'),
    { saveStatus: save2.status, afterIds, events: afterRows.map((r) => r.event) });
  say('T06695-04 清理后仍保留新写入审计', afterRows.some((r) => r.event === 'settings.jenkins.save'), { events: afterRows.map((r) => r.event) });

  save();
} catch (e) {
  say('EXCEPTION 未捕获异常', false, String(e?.stack ?? e?.message ?? e).slice(0, 1500));
  save();
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* */ }
  if (chrome?.pid) killTree(chrome.pid);
  if (server?.proc?.pid) killTree(server.proc.pid);
  if (server2?.proc?.pid) killTree(server2.proc.pid);
  try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* */ }
  try { rmSync(CLEANUP_DIR, { recursive: true, force: true }); } catch { /* */ }
  save();
  const failed = checks.filter((x) => !x.ok).length;
  console.log(`\n结果：PASS=${checks.filter((x) => x.ok).length} FAIL=${failed}，证据 ${OUT}`);
  if (failed > 0) process.exitCode = 1;
}
