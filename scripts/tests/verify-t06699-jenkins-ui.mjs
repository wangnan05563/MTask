/**
 * T06699 UI E2E：CI/CD 核心链路在真实浏览器（Chrome CDP）里走通。
 *
 * 为什么要单独一条：T06699 的服务级门禁只覆盖「服务内状态机」（verify-jenkins-builds.mts），
 * 明确未验证浏览器交互；PRD 验收 AC-18/AC-125 要求核心链路可复核。本门禁用
 * 假 Jenkins + 隔离 MTask 实例 + 真实 SPA，覆盖：列表/KPI 渲染 → 触发构建 →
 * 状态轮询到 running/success → 详情抽屉阶段条与日志（脱敏）→ 中止到 aborted。
 *
 * 用法：node scripts/tests/verify-t06699-jenkins-ui.mjs [--port 39932] [--out C:/pyfix_tmp/t06699-ui]
 * 依赖：node >= 22（全局 WebSocket）、Chrome、server/dist 已构建、web/dist 已构建。
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(arg('--port', '39932'));
const OUT = arg('--out', 'C:/pyfix_tmp/t06699-ui');
const CHROME = arg('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

if (!existsSync(CHROME)) { console.error(`Chrome 不存在：${CHROME}`); process.exit(2); }
if (!existsSync(ELECTRON)) { console.error(`Electron 不存在：${ELECTRON}`); process.exit(2); }
if (!existsSync(join(ROOT, 'server', 'dist', 'index.js'))) { console.error('server/dist 未构建'); process.exit(2); }

mkdirSync(OUT, { recursive: true });
const checks = [];
const say = (name, okVal, extra) => {
  const item = { name, ok: Boolean(okVal), extra };
  checks.push(item);
  console.log(`[${item.ok ? 'PASS' : 'FAIL'}] ${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 700)}`}`);
};
const save = () => writeFileSync(join(OUT, 'ui-result.json'), JSON.stringify({
  pass: checks.filter((x) => x.ok).length, fail: checks.filter((x) => !x.ok).length, checks,
}, null, 2), 'utf8');
const log = (s) => appendFileSync(join(OUT, 'ui-run.log'), `${new Date().toISOString()} ${s}\n`, 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const killTree = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 已退出 */ } };

// ---------- 假 Jenkins：状态机 + 探针端点 + 构建端点 ----------
const jobs = new Map();          // jobFullName -> build 列表
let nextBuildNumber = 42;
let queueSeq = 7;
const nowMs = () => Date.now();

function makeBuild(jobFullName, holdMs) {
  const num = nextBuildNumber++;
  const build = { number: num, jobFullName, startedAt: nowMs(), holdMs, result: null, stopCalls: 0, executableAt: nowMs() + 2500 };
  if (!jobs.has(jobFullName)) jobs.set(jobFullName, []);
  jobs.get(jobFullName).push(build);
  return build;
}

function findBuild(jobFullName, num) {
  return (jobs.get(jobFullName) ?? []).find((b) => b.number === num) ?? null;
}

function buildJson(b) {
  const elapsed = nowMs() - b.startedAt;
  const final = b.result !== null || elapsed >= b.holdMs;
  const result = b.result ?? (final ? 'SUCCESS' : null);
  if (final && b.result === null) b.result = 'SUCCESS';
  return {
    number: b.number, result, building: !final,
    duration: final ? Math.max(1000, elapsed) : 0, timestamp: b.startedAt,
    url: `http://jenkins.local/job/${b.jobFullName}/${b.number}/`,
    artifacts: final ? [{ fileName: 'demo.zip', relativePath: 'dist/demo.zip' }] : [],
  };
}

const LOG_TEXT = ['[Pipeline] { (代码拉取)']
  .concat(Array.from({ length: 60 }, (_, i) => `line-${i} 构建输出`))
  .concat(['token=supersecret', 'password: hunter2', 'Authorization: Basic dTp0'])
  .join('\n');

const fakeJenkins = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const json = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const text = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'text/plain', ...headers }); res.end(body); };
  const path = decodeURIComponent(url.pathname);

  if (path === '/api/json') return json(200, { version: '2.440.1' });
  if (path === '/me/api/json') return json(200, { id: 'tester' });
  if (path === '/computer/api/json') return json(200, { computer: [{ offline: false, assignedLabels: [{ name: 'windows' }] }] });
  if (path === '/crumbIssuer/api/json') return json(200, { crumbRequestField: 'Jenkins-Crumb', crumb: 'abc' });
  // postXml/postForm 的 Accept 是 application/json，客户端会解析响应体；这里必须回 JSON 而非纯文本
  if (path === '/createItem') return json(200, {});
  if (path === '/queue/cancelItem') return json(200, {});

  // job 路径解析：/job/A/job/B/<num>/...；这里 MTask job 全名无嵌套，按 /job/<name>/... 处理
  const m = /^\/job\/([^/]+)(\/.*)?$/.exec(path);
  if (m) {
    const jobName = m[1];
    const rest = m[2] ?? '';
    if (rest === '' || rest === '/') return json(404, {});
    if (rest === '/api/json') return json(404, {}); // 本地新建：Jenkins 侧不存在，走 createItem
    if (rest === '/buildWithParameters') {
      // 中止场景给足 60s running 窗口：前端列表 10s 轮询，6s 会被 success 抢先，中止按钮就永远禁用了
      const b = makeBuild(jobName, jobName.includes('abort') ? 60_000 : 6000);
      res.writeHead(201, { location: `/queue/item/${queueSeq}/` });
      res.end('');
      b.queueId = String(queueSeq);
      queueSeq += 1;
      return undefined;
    }
    const bm = /^\/(\d+)(\/.*)$/.exec(rest);
    if (bm) {
      const b = findBuild(jobName, Number(bm[1]));
      if (!b) return json(404, {});
      const sub = bm[2];
      if (sub === '/api/json') return json(200, buildJson(b));
      if (sub === '/wfapi/describe') {
        return json(200, { stages: [
          { name: '代码拉取', status: b.result === 'ABORTED' ? 'ABORTED' : 'SUCCESS', durationMillis: 800 },
          { name: 'Maven 打包', status: b.result === 'ABORTED' ? 'ABORTED' : (b.result ? 'SUCCESS' : 'RUNNING'), durationMillis: 600 },
        ] });
      }
      if (sub.startsWith('/logText/progressiveText')) {
        const start = Number(url.searchParams.get('start') ?? 0);
        const body = start === 0 ? LOG_TEXT : '';
        return text(200, body, { 'x-text-size': String(Buffer.byteLength(LOG_TEXT, 'utf8')) });
      }
      if (sub === '/consoleText') return text(200, LOG_TEXT);
      if (sub === '/stop') {
        b.stopCalls += 1;
        b.result = 'ABORTED';
        return json(200, {});
      }
    }
  }
  // 队列项：前 2 次查不到 executable（模拟排队），之后给出构建号
  const q = /^\/queue\/item\/(\d+)\/api\/json$/.exec(path);
  if (q) {
    const build = [...jobs.values()].flat().find((b) => b.queueId === q[1]);
    if (!build) return json(404, {});
    if (nowMs() < build.executableAt) return json(200, {});
    return json(200, { executable: { number: build.number } });
  }
  return json(404, {});
});

// ---------- 隔离 MTask 实例 ----------
const DATA_DIR = mkdtempSync(join(tmpdir(), 'mtask-t06699-ui-'));
let serverProc = null;
let chrome = null;
let ws = null;

async function waitHealth(timeoutMs = 60_000) {
  const t0 = nowMs();
  while (nowMs() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/health`);
      if (r.ok) return true;
    } catch { /* 未就绪 */ }
    await sleep(300);
  }
  return false;
}

async function api(method, path, body) {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: r.status, data };
}

try {
  await new Promise((resolve_, reject) => fakeJenkins.listen(0, '127.0.0.1', resolve_).once('error', reject));
  const jkPort = fakeJenkins.address().port;
  const JK = `http://127.0.0.1:${jkPort}`;
  say('UI-00 假 Jenkins 就绪', true, { base: JK });
  log(`fake jenkins ${JK}`);

  serverProc = spawn(ELECTRON, [join(ROOT, 'server', 'dist', 'index.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      MTask_PORT: String(PORT),
      MTask_DATA_DIR: DATA_DIR,
      MTASK_SKIP_STARTUP_MAINTENANCE: '1',
      MTASK_STARTUP_DELAY_MS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let bootLog = '';
  serverProc.stdout.on('data', (d) => { bootLog += String(d); });
  serverProc.stderr.on('data', (d) => { bootLog += String(d); });
  const healthy = await waitHealth();
  say('UI-01 隔离实例健康检查', healthy, healthy ? { port: PORT } : { tail: bootLog.slice(-600) });
  if (!healthy) throw new Error('实例未就绪');

  // ---------- 通过真实 API 预置：项目 → Jenkins 配置 → 探针 → Job ----------
  const proj = await api('POST', '/api/projects', { name: 'T06699 UI 产品', description: 'UI E2E', productKey: 't06699-ui' });
  const projectId = proj.data?.id ?? proj.data?.project?.id;
  say('UI-02 创建产品/项目', (proj.status === 200 || proj.status === 201) && Boolean(projectId), { status: proj.status, projectId });

  const jenkinsDraft = {
    url: JK, username: 'tester', token: 'secret-token', nodeLabel: 'windows',
    jobPrefix: 'MTask-', workspaceRoot: 'C:/ws', defaultBranch: 'main', timeoutSec: 120, pollSec: 3,
  };
  const cfg = await api('PUT', '/api/settings/jenkins', jenkinsDraft);
  say('UI-03 保存 Jenkins 配置', cfg.status === 200, { status: cfg.status, error: cfg.data?.error });

  // 探针显式传草稿：空 body 依赖服务端回读已存配置，显式传可避免两处回退口径差异
  const probe = await api('POST', '/api/settings/jenkins/test', jenkinsDraft);
  say('UI-04 四项探针 4/4', probe.status === 200 && probe.data?.passed === 4, probe.data?.probes?.map((p) => `${p.key}:${p.ok}`));

  const stageEnabled = { code: true, maven: true, sonar: true, backup: true, upload: true, config: true, redis: true, zk: true, serve: true };
  const jobBody = {
    productId: projectId, productName: 'T06699 UI 产品', environment: 'dev',
    repoUrl: 'https://git.example/demo.git', branch: 'main', installDir: 'C:/deploy/demo',
    nodeLabel: 'windows', stageEnabled, template: 'served',
  };
  const created = await api('POST', '/api/jenkins/jobs', jobBody);
  say('UI-05 创建 Job', created.status === 201, { status: created.status, error: created.data?.error, jobId: created.data?.jobId });
  const jobId = created.data?.jobId;

  // 第二个 Job 专用于中止场景：给足 running 窗口，避免被 6s 成功窗口挤掉
  const abortJob = await api('POST', '/api/jenkins/jobs', { ...jobBody, jobName: 'MTask-ui-abort-dev', environment: 'test' });
  say('UI-06 创建中止场景 Job', abortJob.status === 201, { status: abortJob.status, error: abortJob.data?.error });
  const abortJobId = abortJob.data?.jobId;

  // ---------- Chrome + CDP ----------
  chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(OUT, 'profile')}`,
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
    chrome.stderr.on('data', on);
    chrome.stdout.on('data', on);
    chrome.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome 提前退出 code=${code}`)); });
  });
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const target = targets.find((x) => x.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve_, reject) => { ws.onopen = resolve_; ws.onerror = () => reject(new Error('CDP 连接失败')); });
  let seq = 0;
  const waits = new Map();
  let dialogHandler = null;
  ws.onmessage = (message) => {
    const msg = JSON.parse(String(message.data));
    if (msg.id !== undefined && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); return; }
    if (msg.method === 'Page.javascriptDialogOpening' && dialogHandler) dialogHandler(msg.params);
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
    const t0 = nowMs();
    while (nowMs() - t0 < ms) {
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
  const clickByText = (scopeSel, text) => evl(`(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSel)});
    if (!scope) return 'no-scope';
    const btn = [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)});
    if (!btn) return 'no-button';
    btn.click();
    return 'ok';
  })()`);
  const rowState = async () => (await evl(`(() => {
    const rows = [...document.querySelectorAll('[data-t06690="job-row"]')];
    return rows.map((r) => ({ status: r.getAttribute('data-status'), text: r.innerText.replace(/\\s+/g, ' ').slice(0, 160) }));
  })()`)).value ?? [];

  dialogHandler = async () => { await send('Page.handleJavaScriptDialog', { accept: true }); };
  await send('Page.enable');
  await send('Runtime.enable');

  // ---------- 场景 1：列表 → 触发 → running → success → 详情/日志 ----------
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/#/project/${projectId}/cicd` });
  const listReady = await until(`Boolean(document.querySelector('[data-t06690="cicd-list"]'))`, 30_000);
  say('UI-07 CI/CD 列表渲染', Boolean(listReady));
  const rows0 = await until(`document.querySelectorAll('[data-t06690="job-row"]').length >= 2`, 20_000);
  say('UI-08 列出 2 个 Job（UI 数据来自本地事实源）', Boolean(rows0), await rowState());
  const kpiText = (await evl(`(() => { const el = document.querySelector('[data-t06690="kpi"]'); return el ? el.innerText.replace(/\\s+/g, ' ') : ''; })()`)).value ?? '';
  say('UI-09 KPI 卡片渲染', /运行中/.test(kpiText) && /今日成功/.test(kpiText) && /平均耗时/.test(kpiText), kpiText.slice(0, 120));
  await shot('ui-01-list.png');

  const before = await rowState();
  const idleRow = before.find((r) => r.status === 'idle');
  say('UI-10 初始状态为未构建', Boolean(idleRow), before.map((r) => r.status));

  const clicked = await clickByText('[data-t06690="job-row"]', '构建');
  say('UI-11 点击行内「构建」', clicked.value === 'ok', clicked);
  const sawRunning = await until(`[...document.querySelectorAll('[data-t06690="job-row"]')].some((r) => ['queue','running','building'].includes(r.getAttribute('data-status')))`, 25_000);
  const runningState = await rowState();
  say('UI-12 列表进入排队/构建中', Boolean(sawRunning), runningState.map((r) => r.status));
  await shot('ui-02-running.png');

  // 打开详情：真实交互里状态推进靠抽屉内 3~30s 轮询（列表只读本地事实源，不主动 poll Jenkins）
  const detailClicked = await clickByText('[data-t06690="job-row"]', '详情');
  say('UI-13 打开构建详情抽屉', detailClicked.value === 'ok', detailClicked);
  const drawerReady = await until(`Boolean(document.querySelector('[data-t06693="drawer"]'))`, 15_000);
  say('UI-14 详情抽屉可见', Boolean(drawerReady));

  const drawerSuccess = await until(`(() => {
    const el = document.querySelector('[data-t06693="drawer"]');
    if (!el) return null;
    const text = el.innerText;
    return /成功/.test(text) && !/构建中|排队/.test(text) ? text.slice(0, 200) : null;
  })()`, 90_000);
  say('UI-15 抽屉轮询推进到构建成功', Boolean(drawerSuccess), drawerSuccess);
  await shot('ui-03-success.png');

  const stageText = (await evl(`(() => { const el = document.querySelector('[data-t06692="stagebar"]'); return el ? el.innerText.replace(/\\s+/g, ' ') : ''; })()`)).value ?? '';
  say('UI-16 阶段进度条渲染阶段', /代码拉取/.test(stageText) && /Maven 打包/.test(stageText), stageText.slice(0, 160));
  const logText = await until(`(() => { const el = document.querySelector('[role="log"]'); return el && el.innerText.length > 40 ? el.innerText : null; })()`, 25_000);
  say('UI-17 构建日志已展示', Boolean(logText), (logText ?? '').slice(-160));
  say('UI-18 日志敏感值脱敏', Boolean(logText) && !String(logText).includes('supersecret') && !String(logText).includes('hunter2'), { hasSecret: String(logText ?? '').includes('supersecret') });
  await shot('ui-04-detail.png');
  const closed = await clickByText('[data-t06693="drawer"]', '关闭');
  const drawerGone = await until(`!document.querySelector('[data-t06693="drawer"]')`, 8000);
  say('UI-19 关闭抽屉', closed.value === 'ok' && Boolean(drawerGone), closed);

  const listSynced = await until(`[...document.querySelectorAll('[data-t06690="job-row"]')].some((r) => r.getAttribute('data-status') === 'success')`, 30_000);
  const successState = await rowState();
  say('UI-19b 关闭后列表状态同步为成功', Boolean(listSynced), successState.map((r) => r.status));

  // ---------- 场景 2：触发第二个 Job → 中止 → aborted ----------
  const clicked2 = await evl(`(() => {
    const rows = [...document.querySelectorAll('[data-t06690="job-row"]')];
    const row = rows.find((r) => r.innerText.includes('MTask-ui-abort-dev'));
    if (!row) return 'no-row';
    const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '构建');
    if (!btn) return 'no-button';
    btn.click();
    return 'ok';
  })()`);
  say('UI-20 触发中止场景 Job', clicked2.value === 'ok', clicked2);
  const sawRunning2 = await until(`(() => {
    const rows = [...document.querySelectorAll('[data-t06690="job-row"]')];
    const row = rows.find((r) => r.innerText.includes('MTask-ui-abort-dev'));
    return row && ['queue','running'].includes(row.getAttribute('data-status'));
  })()`, 30_000);
  say('UI-21 中止场景进入构建中', Boolean(sawRunning2), await rowState());
  const openAbortDetail = await evl(`(() => {
    const rows = [...document.querySelectorAll('[data-t06690="job-row"]')];
    const row = rows.find((r) => r.innerText.includes('MTask-ui-abort-dev'));
    if (!row) return 'no-row';
    const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '详情');
    if (!btn) return 'no-button';
    btn.click();
    return 'ok';
  })()`);
  say('UI-22 打开中止场景详情', openAbortDetail.value === 'ok', openAbortDetail);
  const abortBtnReady = await until(`(() => { const b = document.querySelector('[data-t06696="abort"]'); return b && !b.disabled; })()`, 15_000);
  say('UI-23 中止按钮可用（运行中才启用）', Boolean(abortBtnReady));
  const abortClick = await evl(`(() => { const b = document.querySelector('[data-t06696="abort"]'); if (!b) return 'no-btn'; b.click(); return 'ok'; })()`);
  say('UI-24 点击中止并确认对话框', abortClick.value === 'ok', abortClick);
  const sawAborted = await until(`(() => {
    const rows = [...document.querySelectorAll('[data-t06690="job-row"]')];
    const row = rows.find((r) => r.innerText.includes('MTask-ui-abort-dev'));
    return row && row.getAttribute('data-status') === 'aborted';
  })()`, 40_000);
  say('UI-25 中止后状态为已中止', Boolean(sawAborted), await rowState());
  await shot('ui-05-aborted.png');

  // 审计：UI 侧不可见，但后端要求有记录。首行点「构建」命中的是 abort Job（列表按更新时间排序），
  // 因此这里必须查它自己的 jobId，而不是另一个从未触发的 Job。
  const auditResp = await api('GET', '/api/jenkins/jobs/' + abortJobId);
  const auditRows = auditResp.data?.audit ?? [];
  const events = auditRows.map((r) => String(r.event ?? ''));
  const buildRows = auditResp.data?.builds ?? [];
  say('UI-26 构建记录留存（成功 + 中止）', buildRows.some((b) => b.status === 'success') && buildRows.some((b) => b.status === 'aborted'),
    { status: auditResp.status, builds: buildRows.map((b) => `${b.buildNumber}:${b.status}`) });
  say('UI-27 触发/中止审计留存', events.includes('build.trigger') && events.includes('build.abort'), { n: auditRows.length, events });

  save();
  console.log(`\nUI 结果：PASS=${checks.filter((x) => x.ok).length} FAIL=${checks.filter((x) => !x.ok).length}，证据目录 ${OUT}`);
} catch (e) {
  say('UI-EXCEPTION 未捕获异常', false, String(e?.message ?? e).slice(0, 600));
  save();
  console.log(`\nUI 结果：PASS=${checks.filter((x) => x.ok).length} FAIL=${checks.filter((x) => !x.ok).length}，证据目录 ${OUT}`);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  if (chrome?.pid) killTree(chrome.pid);
  if (serverProc?.pid) killTree(serverProc.pid);
  try { fakeJenkins.close(); } catch { /* ignore */ }
  try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* 句柄未释放时留给系统临时目录 */ }
  save();
  const failed = checks.filter((x) => !x.ok).length;
  if (failed > 0) process.exitCode = 1;
}
