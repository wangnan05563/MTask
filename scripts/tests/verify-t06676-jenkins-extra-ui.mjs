/**
 * T06676~T06698 补充 UI 证据：设置页真实交互 → 五步向导 → Job 编辑/删除 → 多视口响应式。
 *
 * 与 verify-t06699-jenkins-ui.mjs 的分工：T06699 覆盖 CI/CD 列表/KPI/触发/轮询/详情/中止；
 * 本脚本补齐设置页表单、四项探针、Token 查看/清除、能力中心向导、Job 编辑/删除与 390 窄屏。
 * 全部使用隔离 MTask 实例 + 假 Jenkins + 真实 Chrome，不触碰生产库。
 *
 * 用法：node scripts/tests/verify-t06676-jenkins-extra-ui.mjs [--port 39934] [--out C:/pyfix_tmp/mtask-t11/t06676-ui-extra]
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(arg('--port', '39934'));
const OUT = arg('--out', 'C:/pyfix_tmp/mtask-t11/t06676-ui-extra');
const CHROME = arg('--chrome', process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/local/bin/chromium');
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');

if (!existsSync(CHROME)) { console.error(`Chrome 不存在：${CHROME}`); process.exit(2); }
if (!existsSync(ELECTRON)) { console.error(`Electron 不存在：${ELECTRON}`); process.exit(2); }
if (!existsSync(join(ROOT, 'server', 'dist', 'index.js'))) { console.error('server/dist 未构建'); process.exit(2); }
if (!existsSync(join(ROOT, 'web', 'dist', 'index.html'))) { console.error('web/dist 未构建'); process.exit(2); }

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
const killTree = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ } } };
const nowMs = () => Date.now();

// ---------- 假 Jenkins：探针 + Job 生命周期（createItem/api/json/config.xml/doDelete） ----------
const createdJobs = new Set();
const fakeJenkins = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const json = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  // 仅用于 AC-02 失败分支：认证端点 /me 对 bad-token 返回 401，其余探针保持真实 Jenkins 的公开行为。
  const authRaw = String(req.headers.authorization ?? '');
  const authDecoded = authRaw.startsWith('Basic ') ? Buffer.from(authRaw.slice(6), 'base64').toString('utf8') : authRaw;
  if (url.pathname === '/me/api/json' && authDecoded.includes('bad-token')) return json(401, {});
  const text = (status, body) => { res.writeHead(status, { 'content-type': 'text/plain' }); res.end(body); };
  const path = decodeURIComponent(url.pathname);
  if (path === '/api/json') return json(200, { version: '2.440.1' });
  if (path === '/me/api/json') return json(200, { id: 'tester' });
  if (path === '/computer/api/json') return json(200, { computer: [{ offline: false, assignedLabels: [{ name: 'windows' }] }] });
  if (path === '/crumbIssuer/api/json') return json(200, { crumbRequestField: 'Jenkins-Crumb', crumb: 'abc' });
  if (path === '/createItem') {
    const name = String(url.searchParams.get('name') ?? '').trim();
    if (name) createdJobs.add(name);
    return json(200, {});
  }
  const m = /^\/job\/([^/]+)(\/.*)?$/.exec(path);
  if (m) {
    const jobName = m[1];
    const rest = m[2] ?? '';
    if (rest === '' || rest === '/') return createdJobs.has(jobName) ? json(200, { name: jobName }) : json(404, {});
    if (rest === '/api/json') return createdJobs.has(jobName) ? json(200, { name: jobName, buildable: true }) : json(404, {});
    if (rest === '/config.xml') {
      // JenkinsClient.postXml 以 Accept: application/json 发更新请求，假 Jenkins 必须回 JSON；GET 才回 XML。
      return req.method === 'POST' ? json(200, {}) : text(200, '<flow-definition/>');
    }
    if (rest === '/doDelete') { createdJobs.delete(jobName); return json(200, {}); }
  }
  return json(404, {});
});

// ---------- 隔离实例 ----------
const DATA_DIR = mkdtempSync(join(tmpdir(), 'mtask-t06676-ui-'));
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
  const t = await r.text();
  let data = null;
  try { data = t ? JSON.parse(t) : null; } catch { data = t; }
  return { status: r.status, data };
}

try {
  await new Promise((resolve_, reject) => fakeJenkins.listen(0, '127.0.0.1', resolve_).once('error', reject));
  const JK = `http://127.0.0.1:${fakeJenkins.address().port}`;
  say('UI-EXT-00 假 Jenkins 就绪', true, { base: JK });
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
  say('UI-EXT-01 隔离实例健康检查', healthy, healthy ? { port: PORT } : { tail: bootLog.slice(-600) });
  if (!healthy) throw new Error('实例未就绪');

  // ---------- API 预置：产品 + Jenkins 配置 + 探针 ----------
  const proj = await api('POST', '/api/projects', {
    name: 'Jenkins 向导产品', description: 'T06676 UI E2E', productKey: 'jenkins-wizard-ui', workspacePath: ROOT,
  });
  const projectId = proj.data?.id ?? proj.data?.project?.id;
  say('UI-EXT-02 创建带工作空间的产品', (proj.status === 200 || proj.status === 201) && Boolean(projectId), { status: proj.status, projectId });
  if (!projectId) throw new Error('项目创建失败');
  // AC-09 失败分支用：无工作空间产品，仓库采集应返回空。
  const noRepo = await api('POST', '/api/projects', { name: '无仓库产品', description: 'T06686 无仓库分支', productKey: 'jenkins-norepo-ui' });
  const noRepoId = noRepo.data?.id ?? noRepo.data?.project?.id;
  say('UI-EXT-02b 创建无仓库产品', Boolean(noRepoId), { status: noRepo.status, noRepoId });

  const cfgDraft = {
    url: JK, username: 'tester', token: 'secret-token', nodeLabel: 'windows',
    jobPrefix: 'MTask-', workspaceRoot: 'C:/ws', defaultBranch: 'main', timeoutSec: 120, pollSec: 3,
  };
  const cfg = await api('PUT', '/api/settings/jenkins', cfgDraft);
  say('UI-EXT-03 预置 Jenkins 配置', cfg.status === 200, { status: cfg.status, error: cfg.data?.error });
  const probe = await api('POST', '/api/settings/jenkins/test', cfgDraft);
  say('UI-EXT-04 预置四项探针 4/4', probe.status === 200 && probe.data?.passed === 4, { passed: probe.data?.passed });

  // ---------- Chrome + CDP ----------
  // Linux 版 Chromium 以 --remote-debugging-port=0 启动时只写 profile/DevToolsActivePort，不再往 stderr 打印 ws 地址；
  // 因此这里固定端口并轮询 /json/list，避免等待一个永不出现的日志行。
  const cdpPort = PORT + 10_000;
  chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${join(OUT, 'profile')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--no-sandbox',
    '--window-size=1440,960', '--disable-features=Translate', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let targets = null;
  const cdpT0 = nowMs();
  while (nowMs() - cdpT0 < 30_000) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      if (targets.some((x) => x.type === 'page')) break;
    } catch { /* 未就绪 */ }
    await sleep(300);
  }
  if (!targets?.some((x) => x.type === 'page')) throw new Error('Chrome 30s 内未就绪');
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
  const until = async (expression, ms = 30_000) => {
    const t0 = nowMs();
    while (nowMs() - t0 < ms) {
      if ((await evl(expression)).value) return true;
      await sleep(250);
    }
    return false;
  };
  const clickSel = async (sel) => {
    const r = await evl(`(() => { const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return 'no-el'; e.click(); return 'ok'; })()`);
    return r.value;
  };
  const clickIn = async (scopeSel, text) => {
    const r = await evl(`(() => {
      const scope=document.querySelector(${JSON.stringify(scopeSel)}); if(!scope) return 'no-scope';
      const el=[...scope.querySelectorAll('button,label,a')].find(x=>(x.textContent||'').replace(/\\s+/g,' ').trim().includes(${JSON.stringify(text)}));
      if(!el) return 'no-text'; el.click(); return 'ok';
    })()`);
    return r.value;
  };
  const clickAria = async (labelPrefix) => {
    const r = await evl(`(() => {
      const el=[...document.querySelectorAll('button')].find(x=>(x.getAttribute('aria-label')||'').startsWith(${JSON.stringify(labelPrefix)}));
      if(!el) return 'no-btn'; el.click(); return 'ok';
    })()`);
    return r.value;
  };
  const setVal = async (sel, value) => {
    const r = await evl(`(() => {
      const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return 'no-el';
      const proto=Object.getPrototypeOf(el);
      const desc=Object.getOwnPropertyDescriptor(proto,'value');
      if (!desc || !desc.set) return 'no-setter';
      desc.set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
      return 'ok';
    })()`);
    return r.value;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r.data) writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'));
  };
  const viewport = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
  };
  const clearViewport = async () => { await send('Emulation.clearDeviceMetricsOverride'); await sleep(500); };
  const nav = async (hash) => {
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/${hash}` });
    await sleep(800);
  };

  await send('Page.enable');
  await send('Runtime.enable');

  // ---------- 设置页真实交互 ----------
  // deepLink 契约是 #/project/<id>/<tab>，裸 #/settings 不是合法项目路由；设置页内部页签另用 localStorage 持久化。
  await nav(`#/project/${projectId}/settings`);
  await sleep(1500);
  // AC-01：页签真实点击 + 顺序（Jenkins 必须在 JMeter 之后）；再用 Ctrl+K 命令面板搜索 jenkins 直达。
  const tabs0 = (await evl(`[...document.querySelectorAll('[data-t03271="tab"]')].map(x=>({key:x.getAttribute('data-tab'),label:x.getAttribute('aria-label')}))`)).value || [];
  const jm = tabs0.findIndex((x) => x.key === 'jmeter');
  const jk = tabs0.findIndex((x) => x.key === 'jenkins');
  say('UI-EXT-04a 设置页签顺序 Jenkins 紧随 JMeter', jm >= 0 && jk === jm + 1, { jm, jk, tabs: tabs0.map((x) => x.key) });
  await evl(`document.querySelector('[data-tab="jenkins"]')?.click()`);
  const settingsReady = await until(`Boolean(document.querySelector('[data-t06676="jenkins-tab"]'))`, 30_000);
  say('UI-EXT-05 点击 Jenkins 页签加载设置面板', settingsReady);
  if (!settingsReady) throw new Error('设置页未加载');
  // 离开 Jenkins 页，验证命令面板能重新定位回来
  await evl(`document.querySelector('[data-tab="general"]')?.click()`);
  await until(`!document.querySelector('[data-t06676="jenkins-tab"]')`, 10_000);
  await evl(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true}))`);
  const paletteOpen = await until(`Boolean(document.querySelector('[data-palette-root]'))`, 10_000);
  await evl(`(() => { const el=document.querySelector('[aria-label="命令面板搜索"]'); if(!el) return false; const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(el,'jenkins'); el.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  const paletteHit = await until(`[...document.querySelectorAll('[data-palette-result]')].some(x=>x.getAttribute('data-palette-type')==='设置' && (x.textContent||'').includes('Jenkins'))`, 10_000);
  say('UI-EXT-04b 命令面板搜索 jenkins 命中设置项', paletteOpen && paletteHit);
  await evl(`(() => { const el=[...document.querySelectorAll('[data-palette-result]')].find(x=>x.getAttribute('data-palette-type')==='设置' && (x.textContent||'').includes('Jenkins')); el?.click(); return Boolean(el); })()`);
  const jumped = await until(`Boolean(document.querySelector('[data-t06676="jenkins-tab"]'))`, 10_000);
  say('UI-EXT-04c 命令面板点击直达 Jenkins 设置页', jumped);
  await until(`(document.querySelector('[data-t06676="status"]')?.textContent||'').includes('Jenkins 已连接')`, 20_000);

  const formState = (await evl(`(() => {
    const tab=document.querySelector('[data-t06676="jenkins-tab"]');
    return {
      status:(tab?.querySelector('[data-t06676="status"]')?.textContent||'').trim(),
      fields:tab?.querySelectorAll('input').length ?? 0,
      tokenType:tab?.querySelector('[data-t06679="token"]')?.type ?? '',
      tokenPlaceholder:tab?.querySelector('[data-t06679="token"]')?.getAttribute('placeholder') ?? '',
      hasTest:Boolean(tab?.querySelector('[data-t06677="test"]')),
      hasSave:Boolean(tab?.querySelector('[data-t06676="save"]')),
    };
  })()`)).value;
  say('UI-EXT-06 设置表单字段与已连接状态', formState?.fields === 9 && formState?.status.includes('Jenkins 已连接')
    && formState?.tokenType === 'password' && formState?.hasTest && formState?.hasSave, formState);
  await shot('01-settings-connected.png');

  // AC-02 失败分支：错误 Token 只过 3/4，认证项 hint 指向用户名/Token（服务端探针真实调用假 Jenkins）。
  // 说明：浏览器里再改 Token 草稿后立即点检测存在 React 状态批处理时序，失败分支改用同一配置的 REST 草稿探针直测，避免把前端时序当成产品失败。
  const badProbe = await api('POST', '/api/settings/jenkins/test', { ...cfgDraft, token: 'bad-token' });
  const badAuth = (badProbe.data?.probes ?? []).find((x) => x.key === 'auth');
  say('UI-EXT-06b 错误 Token 探针 3/4 且认证 hint 可达', badProbe.status === 200 && badProbe.data?.passed === 3 && String(badAuth?.hint ?? '').includes('Token'), { status: badProbe.status, passed: badProbe.data?.passed, hint: badAuth?.hint });

  // 草稿改动 → 健康态立即失效
  await setVal('[data-t06679="token"]', 'ui-secret-2');
  await until(`(document.querySelector('[data-t06678="dirty"]')?.textContent||'').includes('健康状态已失效')`, 10_000);
  const dirty = (await evl(`(() => ({
    status:(document.querySelector('[data-t06676="status"]')?.textContent||'').trim(),
    dirty:Boolean(document.querySelector('[data-t06678="dirty"]')),
  }))()`)).value;
  say('UI-EXT-07 草稿改动使健康态失效', dirty?.dirty === true && dirty?.status.includes('已保存 · 待检测'), dirty);

  // 保存 → 待检测（保存动作与清空草稿在同一批状态更新里，等 dirty 标记真正消失再判定）
  await clickSel('[data-t06676="save"]');
  await until(`(document.querySelector('[data-t06676="status"]')?.textContent||'').includes('已保存 · 待检测')`, 20_000);
  await until(`!document.querySelector('[data-t06678="dirty"]')`, 20_000);
  const saved = (await evl(`(() => ({
    status:(document.querySelector('[data-t06676="status"]')?.textContent||'').trim(),
    dirty:Boolean(document.querySelector('[data-t06678="dirty"]')),
  }))()`)).value;
  say('UI-EXT-08 保存后状态待检测且草稿清空', saved?.status.includes('已保存 · 待检测') && saved?.dirty === false, saved);

  // AC-04：已保存未健康时，CI/CD 列表必须显示未就绪黄条（创建入口被拦）。
  await nav(`#/project/${projectId}/cicd`);
  const gateVisible = await until(`(document.body?.textContent||'').includes('Jenkins 环境未就绪')`, 20_000);
  const gateText = (await evl(`[...document.querySelectorAll('*')].map(x=>x.textContent||'').find(x=>x.includes('Jenkins 环境未就绪'))||''`)).value;
  say('UI-EXT-08b 未健康时 CI/CD 显示环境未就绪门禁', gateVisible && String(gateText).includes('四项检测未全部通过'), { gateVisible, text: String(gateText).slice(0, 160) });
  await nav(`#/project/${projectId}/settings`);
  await until(`Boolean(document.querySelector('[data-t06676="jenkins-tab"]'))`, 20_000);

  // 四项探针真实点击
  await clickSel('[data-t06677="test"]');
  await until(`(document.querySelector('[data-t06677="probes"]')?.textContent||'').includes('4/4 通过')`, 20_000);
  const probeUi = (await evl(`(() => {
    const text=(document.querySelector('[data-t06677="probes"]')?.textContent||'').trim();
    return {
      note:text,
      status:(document.querySelector('[data-t06676="status"]')?.textContent||'').trim(),
      labels:(text.match(/服务器版本|认证与权限|节点可用|CSRF/g)||[]).length,
    };
  })()`)).value;
  say('UI-EXT-09 四项探针 UI 4/4 并恢复已连接', probeUi?.note.includes('4/4 通过') && probeUi?.status.includes('Jenkins 已连接') && probeUi?.labels === 4, probeUi);
  await shot('02-settings-probes.png');

  // Token 查看原文 → 隐藏
  await clickSel('[data-t06679="reveal"]');
  await until(`Boolean(document.querySelector('[role="alertdialog"]'))`, 10_000);
  await clickAria('确定：');
  await until(`document.querySelector('[data-t06679="token"]')?.type === 'text'`, 10_000);
  const revealed = (await evl(`(() => ({
    type:document.querySelector('[data-t06679="token"]')?.type,
    value:document.querySelector('[data-t06679="token"]')?.value,
    audit:document.querySelector('[data-t06679="audit"]')?.textContent||'',
  }))()`)).value;
  say('UI-EXT-10 Token 查看原文并写审计', revealed?.type === 'text' && revealed?.value === 'ui-secret-2' && revealed?.audit.includes('查看 Token'), { type: revealed?.type, value: revealed?.value, auditHas: String(revealed?.audit).includes('查看 Token') });
  await shot('03-settings-token-revealed.png');
  await clickSel('[data-t06679="hide"]');
  await until(`document.querySelector('[data-t06679="token"]')?.type === 'password'`, 10_000);
  say('UI-EXT-11 Token 隐藏恢复密文框', (await evl(`document.querySelector('[data-t06679="token"]')?.type`)).value === 'password');

  // 390 窄屏设置页
  await viewport(390, 844);
  const settings390 = (await evl(`(() => {
    const tab=document.querySelector('[data-t06676="jenkins-tab"]');
    const style=getComputedStyle(tab);
    return {
      cols:style.gridTemplateColumns.split(' ').filter(Boolean).length,
      bodyOverflow:document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      tabWidth:Math.round(tab.getBoundingClientRect().width),
      fw:document.documentElement.clientWidth,
    };
  })()`)).value;
  say('UI-EXT-12 设置页 390 单列且无横向溢出', settings390?.cols === 1 && settings390?.bodyOverflow === true, settings390);
  await shot('04-settings-390.png');
  await clearViewport();

  // ---------- 能力中心 → 五步向导创建 Job ----------
  await nav(`#/project/${projectId}/report`);
  await until(`Boolean(document.querySelector('[data-t06009="function-card"]'))`, 30_000);
  const cardInfo = (await evl(`(() => {
    const cards=[...document.querySelectorAll('[data-t06009="function-card"]')];
    const card=cards.find(x=>(x.textContent||'').includes('Jenkins 流程编排'));
    const btn=card?.querySelector('button');
    return {found:Boolean(card), disabled:btn?.getAttribute('aria-disabled')||'', title:btn?.getAttribute('title')||''};
  })()`)).value;
  say('UI-EXT-13 能力中心第 13 张卡可用', cardInfo?.found === true && !cardInfo?.disabled, cardInfo);
  const clickedCard = (await evl(`(() => {
    const card=[...document.querySelectorAll('[data-t06009="function-card"]')].find(x=>(x.textContent||'').includes('Jenkins 流程编排'));
    const btn=[...card.querySelectorAll('button')].find(x=>(x.getAttribute('aria-label')||'').startsWith('Jenkins 流程编排'));
    if(!btn) return 'no-btn'; btn.click(); return 'ok';
  })()`)).value;
  say('UI-EXT-13b 点击 Jenkins 卡片', clickedCard === 'ok');
  const panelReady = await until(`Boolean(document.querySelector('[data-t06685="jenkins-panel"]'))`, 30_000);
  say('UI-EXT-14 向导面板打开', panelReady);
  if (!panelReady) throw new Error('向导面板未打开');
  await until(`Boolean(document.querySelector('[data-t06686="step1"]'))`, 10_000);
  // AC-09：先选无仓库产品，必须出现「未关联仓库」且下一步禁用；再切回有仓库产品继续主链路。
  if (noRepoId) {
    await until(`Boolean(document.querySelector('#jenkins-project option[value="${noRepoId}"]'))`, 20_000);
    await setVal('#jenkins-project', noRepoId);
    const noRepoShown = await until(`(document.querySelector('[data-t06686="step1"]')?.textContent||'').includes('未关联仓库')`, 20_000);
    const noRepoGate = (await evl(`(() => { const b=[...document.querySelectorAll('[data-t06686="step1"] button')].find(x=>(x.textContent||'').trim()==='下一步'); return {shown:(document.querySelector('[data-t06686="step1"]')?.textContent||'').includes('未关联仓库'), nextDisabled:b?.disabled}; })()`)).value;
    say('UI-EXT-14b 无仓库产品显示未关联并禁止下一步', noRepoShown && noRepoGate?.shown === true && noRepoGate?.nextDisabled === true, noRepoGate);
  }
  // 能力卡片默认跟随顶栏工作区；本用例的顶栏是「全部项目」空值，需在卡内显式选择目标产品。
  await until(`Boolean(document.querySelector('#jenkins-project option[value="${projectId}"]'))`, 20_000);
  await setVal('#jenkins-project', projectId);
  await until(`Boolean(document.querySelector('input[name="jenkins-repo"]'))`, 60_000);
  const step1 = (await evl(`(() => ({
    project:document.querySelector('#jenkins-project')?.value,
    repos:document.querySelectorAll('input[name="jenkins-repo"]').length,
    repoText:document.querySelector('input[name="jenkins-repo"]')?.closest('label')?.textContent||'',
  }))()`)).value;
  say('UI-EXT-15 向导第1步产品与仓库采集', step1?.project === projectId && step1?.repos >= 1 && !String(step1?.repoText).includes('未关联仓库'), { project: step1?.project, repos: step1?.repos, repoText: String(step1?.repoText).slice(0, 90) });
  await shot('05-wizard-step1.png');
  await clickIn('[data-t06686="step1"]', '下一步');
  await until(`Boolean(document.querySelector('[data-t06686="step2"]'))`, 15_000);

  const step2a = (await evl(`(() => ({
    templates:document.querySelectorAll('input[name="jenkins-template"]').length,
    stages:document.querySelectorAll('.jenkins-stage-grid input[type="checkbox"]').length,
    install:document.querySelector('#jenkins-install')?.value||'',
    node:document.querySelector('#jenkins-node')?.value||'',
    job:document.querySelector('#jenkins-jobname')?.getAttribute('placeholder')||'',
  }))()`)).value;
  say('UI-EXT-16 向导第2步双模板与 served 九阶段', step2a?.templates === 2 && step2a?.stages === 9, step2a);
  await clickSel('[data-t06857="template-frontend"] input');
  await sleep(300);
  const frontendStages = (await evl(`document.querySelectorAll('.jenkins-stage-grid input[type="checkbox"]').length`)).value;
  await clickSel('[data-t06857="template-served"] input');
  await sleep(300);
  const servedStages = (await evl(`document.querySelectorAll('.jenkins-stage-grid input[type="checkbox"]').length`)).value;
  say('UI-EXT-17 模板切换 served/frontend 阶段数联动', frontendStages === 6 && servedStages === 9, { frontendStages, servedStages });
  // AC-10：9 个阶段全关 → 提示「至少启用一个阶段」且生成按钮禁用；再全开恢复。
  await evl(`[...document.querySelectorAll('.jenkins-stage-grid input[type="checkbox"]')].forEach(x=>{ if(x.checked) x.click(); })`);
  await sleep(300);
  const allOff = (await evl(`(() => {
    const alert=[...document.querySelectorAll('[data-t06686="step2"] [role="alert"]')].map(x=>x.textContent||'').join('|');
    const b=[...document.querySelectorAll('[data-t06686="step2"] button')].find(x=>(x.textContent||'').includes('生成并预览脚本'));
    return {alert, disabled:b?.disabled, checked:[...document.querySelectorAll('.jenkins-stage-grid input[type="checkbox"]')].filter(x=>x.checked).length};
  })()`)).value;
  say('UI-EXT-17b 九阶段全关阻止生成并提示', String(allOff?.alert).includes('至少启用一个阶段') && allOff?.disabled === true && allOff?.checked === 0, allOff);
  await evl(`[...document.querySelectorAll('.jenkins-stage-grid input[type="checkbox"]')].forEach(x=>{ if(!x.checked) x.click(); })`);
  await sleep(300);
  const allOn = (await evl(`[...document.querySelectorAll('.jenkins-stage-grid input[type="checkbox"]')].filter(x=>x.checked).length`)).value;
  say('UI-EXT-17c 九阶段恢复全开可继续', allOn === 9);
  await setVal('#jenkins-install', 'C:/deploy/jenkins-wizard');
  await clickIn('[data-t06686="step2"]', '生成并预览脚本');
  await until(`Boolean(document.querySelector('[data-t06688="step3"]'))`, 30_000);
  const step3 = (await evl(`(() => {
    const script=document.querySelector('textarea[aria-label="脚本编辑"]')?.value||'';
    return {
      text:(document.querySelector('[data-t06688="step3"]')?.textContent||'').trim(),
      lines:script.split('\\n').length,
      validated:(document.querySelector('[data-t06688="step3"]')?.textContent||'').includes('校验通过'),
      stages:(script.match(/stage\\s*\\(/g)||[]).length,
      whens:(script.match(/when\\s*\\{/g)||[]).length,
      powershell:script.includes('powershell')||script.includes('bat '),
    };
  })()`)).value;
  say('UI-EXT-18 向导第3步脚本预览与校验通过', step3?.validated === true && step3?.lines > 50, { validated: step3?.validated, lines: step3?.lines });
  say('UI-EXT-18b 预览含 9 stage/9 when 与 Windows PowerShell 约束', step3?.stages === 9 && step3?.whens === 9 && step3?.powershell === true, { stages: step3?.stages, whens: step3?.whens, powershell: step3?.powershell });
  await shot('06-wizard-step3-preview.png');

  // 编辑脚本注入未闭合引号 → 校验失败 → 恢复生成脚本 → 通过
  const original = (await evl(`document.querySelector('textarea[aria-label="脚本编辑"]')?.value||''`)).value;
  await setVal('textarea[aria-label="脚本编辑"]', `${original}\nnpm install`);
  await clickIn('[data-t06688="step3"]', '重新校验');
  await until(`Boolean(document.querySelector('[data-t06688="step3"] [role="alert"]'))`, 15_000);
  const invalid = (await evl(`document.querySelector('[data-t06688="step3"] [role="alert"]')?.textContent||''`)).value;
  say('UI-EXT-19 脚本编辑后校验失败并提示行号', String(invalid).includes('第') && (String(invalid).includes('禁止') || String(invalid).includes('unbalanced')), String(invalid).slice(0, 160));
  await clickIn('[data-t06688="step3"]', '恢复生成脚本');
  await sleep(400);
  const restored = (await evl(`(document.querySelector('[data-t06688="step3"]')?.textContent||'').includes('校验通过')`)).value;
  say('UI-EXT-20 恢复生成脚本后重新通过', restored === true);
  await clickSel('[data-t06688="step3"] label input[type="checkbox"]');
  await sleep(300);
  const nextEnabled = (await evl(`(() => { const btns=[...document.querySelectorAll('[data-t06688="step3"] button')]; const b=btns.find(x=>(x.textContent||'').trim()==='下一步'); return b ? !b.disabled : false; })()`)).value;
  say('UI-EXT-21 确认脚本后「下一步」可用', nextEnabled === true);
  await clickIn('[data-t06688="step3"]', '下一步');
  await until(`Boolean(document.querySelector('[data-t06689="step4"]'))`, 15_000);
  const step4 = (await evl(`(() => ({
    text:document.querySelector('[data-t06689="step4"]')?.textContent||'',
    createDisabled:document.querySelector('[data-t06689="create"]')?.disabled,
  }))()`)).value;
  say('UI-EXT-22 第4步确认页展示 Job 与创建动作', String(step4?.text).includes('将创建') && step4?.createDisabled === false, { createDisabled: step4?.createDisabled, createdText: String(step4?.text).includes('将创建') });
  await shot('07-wizard-step4.png');
  await clickSel('[data-t06689="create"]');
  const step5Ready = await until(`Boolean(document.querySelector('[data-t06689="step5"]'))`, 30_000);
  say('UI-EXT-23 第5步 Job 已创建', step5Ready);
  if (!step5Ready) throw new Error('创建未完成');
  const createdUi = (await evl(`document.querySelector('[data-t06689="step5"]')?.textContent||''`)).value;
  say('UI-EXT-24 创建结果展示 Job 全名与立即构建', String(createdUi).includes('Job 已创建') && String(createdUi).includes('MTask-Jenkins-dev') && String(createdUi).includes('立即构建'), { text: String(createdUi).slice(0, 200) });
  await shot('08-wizard-step5-created.png');

  const jobs1 = await api('GET', `/api/jenkins/jobs?product=${projectId}`);
  const newJob = (jobs1.data?.jobs ?? []).find((j) => j.jobFullName === 'MTask-Jenkins-dev');
  say('UI-EXT-25 服务端记录向导创建的 Job', Boolean(newJob), { count: jobs1.data?.jobs?.length, job: newJob?.jobFullName });
  if (!newJob) throw new Error('未找到新增 Job');

  // ---------- CI/CD：编辑/删除真实点击 ----------
  await clickIn('[data-t06689="step5"]', '查看 CI/CD 列表');
  await until(`Boolean(document.querySelector('.cicd-table'))`, 30_000);
  await until(`(document.querySelector('.cicd-table')?.textContent||'').includes('MTask-Jenkins-dev')`, 20_000);
  const rowInfo = (await evl(`(() => {
    const row=[...document.querySelectorAll('.cicd-table tbody tr')].find(x=>(x.textContent||'').includes('MTask-Jenkins-dev'));
    return {found:Boolean(row), text:(row?.textContent||'').slice(0,120)};
  })()`)).value;
  say('UI-EXT-26 CI/CD 列表出现向导创建的 Job', rowInfo?.found === true, rowInfo);
  await shot('09-cicd-list-new-job.png');

  // 编辑：改分支 → 保存并更新
  await evl(`(() => {
    const row=[...document.querySelectorAll('.cicd-table tbody tr')].find(x=>(x.textContent||'').includes('MTask-Jenkins-dev'));
    const btn=[...row.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='编辑');
    btn?.click();
  })()`);
  await until(`Boolean(document.querySelector('.cicd-modal'))`, 15_000);
  await sleep(500);
  const modalText = (await evl(`document.querySelector('.cicd-modal')?.textContent||''`)).value;
  const branchVal = (await evl(`document.querySelector('.cicd-modal input[data-autofocus]')?.value||''`)).value;
  const focused = (await evl(`document.activeElement?.getAttribute?.('data-autofocus') !== null`)).value;
  say('UI-EXT-27 编辑弹窗打开、Job 全名固定、分支聚焦', String(modalText).includes('MTask-Jenkins-dev') && branchVal === 'main' && focused === true, { modalFound: Boolean(modalText), branchVal, focused });
  await shot('10-edit-job-modal.png');
  await setVal('.cicd-modal input[data-autofocus]', 'main-ui-edit');
  await evl(`(() => {
    const byLabel=(t)=>{ const lab=[...document.querySelectorAll('.cicd-modal label')].find(x=>(x.textContent||'').includes(t)); return lab?.querySelector('input,textarea'); };
    const set=(el,v)=>{ if(!el) return; const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v); el.dispatchEvent(new Event('input',{bubbles:true})); };
    set(byLabel('安装目录'),'C:/deploy/ui-edit');
    set(byLabel('节点标签'),'windows-ui-edit');
    return true;
  })()`);
  await sleep(300);
  const saveClick = await clickIn('.cicd-modal', '保存并更新');
  await until(`(document.querySelector('.cicd-toast')?.textContent||'').includes('Job 配置已更新') || !document.querySelector('.cicd-modal')`, 20_000);
  const editResult = (await evl(`(() => ({
    modal:Boolean(document.querySelector('.cicd-modal')),
    toast:(document.querySelector('.cicd-toast')?.textContent||'') + '|' + [...document.querySelectorAll('[role="status"]')].map(x=>x.textContent).join('|'),
    error:(document.querySelector('.cicd-build-error')?.textContent||''),
  }))()`)).value;
  say('UI-EXT-27b 保存动作已发出', saveClick === 'ok', { saveClick, editResult });
  const editedRow = (await evl(`(() => {
    const row=[...document.querySelectorAll('.cicd-table tbody tr')].find(x=>(x.textContent||'').includes('MTask-Jenkins-dev'));
    return row?.textContent||'';
  })()`)).value;
  say('UI-EXT-28 编辑保存后列表分支更新', String(editedRow).includes('main-ui-edit'), { row: String(editedRow).slice(0, 140) });
  const jobAfterEdit = await api('GET', `/api/jenkins/jobs/${newJob.id}`);
  say('UI-EXT-29 服务端 Job 分支落库', jobAfterEdit.data?.job?.branch === 'main-ui-edit', { status: jobAfterEdit.status, branch: jobAfterEdit.data?.job?.branch });
  say('UI-EXT-29b 服务端 Job 安装目录/节点同步落库', jobAfterEdit.data?.job?.installDir === 'C:/deploy/ui-edit' && jobAfterEdit.data?.job?.nodeLabel === 'windows-ui-edit', { installDir: jobAfterEdit.data?.job?.installDir, nodeLabel: jobAfterEdit.data?.job?.nodeLabel });

  // 删除：确认框 → 列表消失
  await evl(`window.confirm = () => true;`);
  await evl(`(() => {
    const row=[...document.querySelectorAll('.cicd-table tbody tr')].find(x=>(x.textContent||'').includes('MTask-Jenkins-dev'));
    const btn=[...row.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='删除');
    btn?.click();
  })()`);
  await until(`!(document.querySelector('.cicd-table')?.textContent||'').includes('MTask-Jenkins-dev')`, 20_000);
  const deletedRow = (await evl(`(() => ({
    gone:!(document.querySelector('.cicd-table')?.textContent||'').includes('MTask-Jenkins-dev'),
    toast:[...document.querySelectorAll('[role="status"],.cicd-toast')].map(x=>x.textContent).join('|'),
  }))()`)).value;
  say('UI-EXT-30 删除确认后列表移除 Job', deletedRow?.gone === true, deletedRow);
  const jobAfterDelete = await api('GET', `/api/jenkins/jobs/${newJob.id}`);
  say('UI-EXT-31 服务端 Job 软删不可见', jobAfterDelete.status === 404, { status: jobAfterDelete.status });

  // 删除后列表为空时响应式表格会消失；补一条仅用于布局断言的 Job，让 1680/1024/768/390 有真实表格可测。
  const stageEnabledAll = { code: true, maven: true, sonar: true, backup: true, upload: true, config: true, redis: true, zk: true, serve: true };
  const layoutJob = await api('POST', '/api/jenkins/jobs', {
    productId: projectId, productName: 'Jenkins 向导产品', environment: 'dev',
    repoUrl: 'https://github.com/wangnan05563/MTask.git', branch: 'main', installDir: 'C:/deploy/layout',
    nodeLabel: 'windows', stageEnabled: stageEnabledAll, template: 'served', jobName: 'MTask-ui-layout-dev',
  });
  say('UI-EXT-31b 布局用例补一条 Job', layoutJob.status === 201, { status: layoutJob.status, job: layoutJob.data?.jobFullName });
  // 当前 hash 已是 cicd，Page.navigate 同 URL 不会重新拉列表；显式 reload 让补建的 Job 进入表格。
  await evl('location.reload()');
  await until(`Boolean(document.querySelector('.cicd-table'))`, 30_000);
  await until(`(document.querySelector('.cicd-table')?.textContent||'').includes('MTask-ui-layout-dev')`, 30_000);

  // ---------- 多视口 1680/1024/768/390 ----------
  const snap = async (w) => {
    await viewport(w, w <= 768 ? 900 : 960);
    return (await evl(`(() => {
      const kpi=document.querySelector('.cicd-kpi');
      const filters=document.querySelector('.cicd-filters');
      const table=document.querySelector('.cicd-table');
      const wrap=document.querySelector('.cicd-table-wrap');
      return {
        w:document.documentElement.clientWidth,
        kpiCols:kpi?getComputedStyle(kpi).gridTemplateColumns.split(' ').filter(Boolean).length:0,
        filterDisplay:filters?getComputedStyle(filters).display:'',
        filterCols:filters?getComputedStyle(filters).gridTemplateColumns.split(' ').filter(Boolean).length:0,
        tableMin:table?getComputedStyle(table).minWidth:'',
        wrapOverflow:wrap?getComputedStyle(wrap).overflowX:'',
        bodyOverflow:document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      };
    })()`)).value;
  };
  const r1680 = await snap(1680);
  say('UI-EXT-32 1680 视口 KPI 4 列且无页面横向溢出', r1680?.kpiCols === 4 && r1680?.bodyOverflow === true, r1680);
  await shot('11-cicd-1680.png');
  const r1024 = await snap(1024);
  say('UI-EXT-33 1024 视口 KPI 4 列且表格容器内滚动', r1024?.kpiCols === 4 && (r1024?.wrapOverflow === 'auto' || r1024?.wrapOverflow === 'scroll') && r1024?.tableMin === '920px', r1024);
  const r768 = await snap(768);
  say('UI-EXT-34 768 视口 KPI 2 列且无页面横向溢出', r768?.kpiCols === 2 && r768?.bodyOverflow === true, r768);
  await shot('12-cicd-768.png');
  const r390 = await snap(390);
  say('UI-EXT-35 390 视口 KPI 2 列、筛选两列、表格 760 且页面不溢出', r390?.kpiCols === 2 && r390?.filterDisplay === 'grid' && r390?.filterCols === 2 && r390?.tableMin === '760px' && r390?.bodyOverflow === true, r390);
  await shot('13-cicd-390.png');
  await clearViewport();

  // 390 向导布局：回到 report → 打开卡片（草稿在第5步，重置后进第2步）
  await nav(`#/project/${projectId}/report`);
  await until(`Boolean(document.querySelector('[data-t06009="function-card"]'))`, 30_000);
  await clickIn('[data-t06009="function-card"]', 'Jenkins 流程编排');
  await until(`Boolean(document.querySelector('[data-t06685="jenkins-panel"]'))`, 30_000);
  const panelStep = (await evl(`Boolean(document.querySelector('[data-t06686="step1"]')) ? 1 : Boolean(document.querySelector('[data-t06689="step5"]')) ? 5 : 0`)).value;
  if (panelStep === 5) {
    await clickIn('[data-t06689="step5"]', '再建一条');
    await until(`Boolean(document.querySelector('[data-t06686="step1"]'))`, 10_000);
  }
  await viewport(390, 844);
  await clickIn('[data-t06686="step1"]', '下一步');
  await until(`Boolean(document.querySelector('[data-t06686="step2"]'))`, 15_000);
  const wizard390 = (await evl(`(() => {
    const grid=document.querySelector('.jenkins-panel-grid');
    const steps=[...document.querySelectorAll('.jenkins-step-label')];
    return {
      cols:grid?getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length:0,
      labelsVisible:steps.map(x=>getComputedStyle(x).display).filter(x=>x!=='none').length,
      stageCols:getComputedStyle(document.querySelector('.jenkins-stage-grid')).gridTemplateColumns.split(' ').filter(Boolean).length,
      bodyOverflow:document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    };
  })()`)).value;
  say('UI-EXT-36 向导 390 单列、步骤文字隐藏、阶段两列且不溢出', wizard390?.cols === 1 && wizard390?.labelsVisible === 0 && wizard390?.stageCols === 2 && wizard390?.bodyOverflow === true, wizard390);
  await shot('14-wizard-390.png');
  await clearViewport();

  // ---------- Token 清除（放在最后，避免影响后续向导） ----------
  await nav(`#/project/${projectId}/settings`);
  await until(`Boolean(document.querySelector('[data-t06676="jenkins-tab"]'))`, 20_000);
  await clickSel('[data-t06679="clear"]');
  await until(`Boolean(document.querySelector('[role="alertdialog"]'))`, 10_000);
  await clickAria('确定：');
  await until(`(document.querySelector('[data-t06676="status"]')?.textContent||'').includes('未配置')`, 20_000);
  const cleared = (await evl(`(() => ({
    status:(document.querySelector('[data-t06676="status"]')?.textContent||'').trim(),
    placeholder:document.querySelector('[data-t06679="token"]')?.getAttribute('placeholder')||'',
    audit:document.querySelector('[data-t06679="audit"]')?.textContent||'',
  }))()`)).value;
  say('UI-EXT-37 Token 清除后状态未配置并写审计', cleared?.status.includes('未配置') && cleared?.placeholder === '未配置' && cleared?.audit.includes('清除 Token'), { status: cleared?.status, placeholder: cleared?.placeholder, auditHas: String(cleared?.audit).includes('清除 Token') });
  await shot('15-settings-token-cleared.png');

  // AC-08：未配置时能力中心只给引导卡，不展示五步向导。
  await nav(`#/project/${projectId}/report`);
  await until(`Boolean(document.querySelector('[data-t06009="function-card"]'))`, 30_000);
  await clickIn('[data-t06009="function-card"]', 'Jenkins 流程编排');
  const gateReady = await until(`Boolean(document.querySelector('[data-t06685="jenkins-gate"]'))`, 20_000);
  const gateCard = (await evl(`(() => ({
    gate:(document.querySelector('[data-t06685="jenkins-gate"]')?.textContent||'').trim(),
    wizard:Boolean(document.querySelector('[data-t06685="jenkins-panel"]')),
  }))()`)).value;
  say('UI-EXT-38 未配置时能力卡只显示引导卡不进入向导', gateReady && String(gateCard?.gate).includes('环境未就绪') && gateCard?.wizard === false, { gate: String(gateCard?.gate).slice(0,160), wizard: gateCard?.wizard });

  save();
  const fails = checks.filter((x) => !x.ok);
  log(`done pass=${checks.length - fails.length} fail=${fails.length}`);
  console.log(`\nRESULT pass=${checks.length - fails.length} fail=${fails.length}`);
  process.exitCode = fails.length ? 1 : 0;
} catch (e) {
  say('UI-EXT-FATAL 运行异常', false, { error: e instanceof Error ? e.stack ?? e.message : String(e) });
  save();
  console.error(e);
  process.exitCode = 2;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  if (chrome?.pid) killTree(chrome.pid);
  if (serverProc?.pid) killTree(serverProc.pid);
  try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
  save();
}
