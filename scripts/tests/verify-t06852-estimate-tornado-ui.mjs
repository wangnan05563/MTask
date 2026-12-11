/**
 * T06852 UI 证据：估算面板 E14 龙卷风图在真实浏览器里按服务端 σ 渲染。
 *
 * 预置：产品 + 3 条计划行 + 三点估算（O/M/P 方差差异明显）→ 时间线视图 → 打开估算面板
 * → 断言 SVG 存在、3 条 bar、条长按 σ 降序、无「暂无 σ 数据」。
 *
 * 用法：node scripts/tests/verify-t06852-estimate-tornado-ui.mjs --port 39935 --out /home/user/mtask-t06852-ui
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(arg('--port', '39935'));
const OUT = arg('--out', '/home/user/mtask-t06852-ui');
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
const nowMs = () => Date.now();
const killTree = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ } } };

const DATA_DIR = mkdtempSync(join(tmpdir(), 'mtask-t06852-ui-'));
let serverProc = null;
let chrome = null;
let ws = null;

async function waitHealth(timeoutMs = 60_000) {
  const t0 = nowMs();
  while (nowMs() - t0 < timeoutMs) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/health`); if (r.ok) return true; } catch { /* 未就绪 */ }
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
  serverProc = spawn(ELECTRON, [join(ROOT, 'server', 'dist', 'index.js')], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MTask_PORT: String(PORT), MTask_DATA_DIR: DATA_DIR, MTASK_SKIP_STARTUP_MAINTENANCE: '1', MTASK_STARTUP_DELAY_MS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let bootLog = '';
  serverProc.stdout.on('data', (d) => { bootLog += String(d); });
  serverProc.stderr.on('data', (d) => { bootLog += String(d); });
  const healthy = await waitHealth();
  say('UI-E14-01 隔离实例健康检查', healthy, healthy ? { port: PORT } : { tail: bootLog.slice(-600) });
  if (!healthy) throw new Error('实例未就绪');

  const proj = await api('POST', '/api/projects', { name: 'T06852 龙卷风产品', description: 'E14 UI', productKey: 't06852-ui' });
  const projectId = proj.data?.id ?? proj.data?.project?.id;
  say('UI-E14-02 创建产品', proj.status === 201 && Boolean(projectId), { status: proj.status, projectId });
  if (!projectId) throw new Error('项目创建失败');

  const plans = [];
  for (const [i, title] of ['需求澄清', '接口开发', '验收测试'].entries()) {
    const p = await api('POST', '/api/plans', {
      projectId, title, description: `T06852 估算行 ${i + 1}`,
      startDate: `2026-12-${String(3 + i).padStart(2, '0')}`, durationDays: 3 + i,
    });
    const id = p.data?.id ?? p.data?.plan?.id;
    if (id) plans.push(id);
  }
  say('UI-E14-03 创建三条计划行', plans.length === 3, { status: plans.length, ids: plans });
  if (plans.length !== 3) throw new Error('计划行创建失败');

  // 三点差异放大 σ 排序：第三条 P 最远 → σ 最大；第一条最窄 → σ 最小
  const estimates = [
    { planId: plans[0], phase: 'dev', unit: 'man_day', optimistic: 2, likely: 3, pessimistic: 4, source: 'manual', note: '窄' },
    { planId: plans[1], phase: 'dev', unit: 'man_day', optimistic: 4, likely: 6, pessimistic: 8, source: 'manual', note: '中' },
    { planId: plans[2], phase: 'dev', unit: 'man_day', optimistic: 3, likely: 8, pessimistic: 20, source: 'manual', note: '宽' },
  ];
  const batch = await api('POST', `/api/estimates/batch?projectId=${projectId}`, { mode: 'set', items: estimates });
  say('UI-E14-04 写入三点估算', batch.status === 200, { status: batch.status, error: batch.data?.error, written: batch.data?.written });
  const snap = await api('GET', `/api/estimates?projectId=${projectId}`);
  const items = snap.data?.items ?? [];
  const sigmas = (snap.data?.summary?.rowRatios ?? []).map((r) => Number(r.sigma ?? 0));
  say('UI-E14-05 服务端返回三条估算与 σ', items.length === 3 && sigmas.length === 3 && sigmas.every((s) => s > 0), { items: items.length, sigmas });

  const cdpPort = PORT + 10_000;
  chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${join(OUT, 'profile')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--no-sandbox',
    '--window-size=1440,960', '--disable-features=Translate', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let targets = null;
  const t0 = nowMs();
  while (nowMs() - t0 < 30_000) {
    try { targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json(); if (targets.some((x) => x.type === 'page')) break; } catch { /* 未就绪 */ }
    await sleep(300);
  }
  if (!targets?.some((x) => x.type === 'page')) throw new Error('Chrome 未就绪');
  const target = targets.find((x) => x.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP 连接失败')); });
  let seq = 0;
  const waits = new Map();
  ws.onmessage = (m) => { const msg = JSON.parse(String(m.data)); if (msg.id !== undefined && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); } };
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; waits.set(id, (msg) => res(msg.error ? { __err: msg.error.message } : msg.result)); ws.send(JSON.stringify({ id, method, params })); });
  const evl = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.__err) return { __err: r.__err };
    if (r.exceptionDetails) return { __err: String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 400) };
    return { value: r.result?.value };
  };
  const until = async (expression, ms = 30_000) => {
    const t = nowMs();
    while (nowMs() - t < ms) { if ((await evl(expression)).value) return true; await sleep(250); }
    return false;
  };
  const clickText = async (text) => {
    const r = await evl(`(() => { const el=[...document.querySelectorAll('button,a,label')].find(x=>(x.textContent||'').replace(/\\s+/g,' ').trim()===${JSON.stringify(text)}); if(!el) return 'no-text'; el.click(); return 'ok'; })()`);
    return r.value;
  };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r.data) writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64')); };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/#/project/${projectId}/plan` });
  // 首次进入项目会弹「项目管理 · 使用向导」；不关掉它会挡住时间线按钮，UI 验证必须按真实用户路径先跳过。
  if (await until(`(document.body?.textContent||'').includes('项目管理 · 使用向导')`, 10_000)) {
    await clickText('跳过');
    await until(`!(document.body?.textContent||'').includes('项目管理 · 使用向导')`, 10_000);
  }
  await sleep(500);
  const planInputs = (await evl(`[...document.querySelectorAll('input')].map(x=>x.value)`)).value || [];
  const planText = (await evl(`document.body?.textContent||''`)).value || '';
  const titlesOk = ['需求澄清', '接口开发', '验收测试'].every((t) => planInputs.includes(t));
  say('UI-E14-06 计划页加载三条计划', titlesOk && planText.includes('项目计划') && !planText.includes('加载失败'), { titles: planInputs.filter((x) => ['需求澄清', '接口开发', '验收测试'].includes(x)), hasPage: planText.includes('项目计划') });
  await shot('01-plan-list.png');

  await clickText('时间线');
  await until(`Boolean([...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes('估算面板')))`, 20_000);
  say('UI-E14-07 切换到时间线视图', true);
  await clickText('估算面板 ⤢');
  const panelReady = await until(`Boolean(document.querySelector('svg[aria-label="龙卷风图（E14 敏感性）"]'))`, 30_000);
  const panel = (await evl(`(() => {
    const svg=document.querySelector('svg[aria-label="龙卷风图（E14 敏感性）"]');
    const text=document.body.textContent||'';
    return {
      hasPanel:text.includes('龙卷风（E14 · 敏感性，σ 降序）'),
      hasEmpty:text.includes('暂无 σ 数据'),
      bars:svg?svg.querySelectorAll('rect').length:0,
      widths:svg?[...svg.querySelectorAll('rect')].map(x=>Number(x.getAttribute('width')||0)):[],
      labels:svg?[...svg.querySelectorAll('text')].map(x=>x.textContent||''):[],
    };
  })()`)).value;
  say('UI-E14-08 估算面板打开并渲染龙卷风图', panelReady === true && panel?.hasPanel === true && panel?.hasEmpty === false, { panelReady, hasPanel: panel?.hasPanel, hasEmpty: panel?.hasEmpty });
  say('UI-E14-09 三条 σ 横条且宽度降序', panel?.bars === 3 && panel?.widths?.length === 3 && panel.widths[0] >= panel.widths[1] && panel.widths[1] >= panel.widths[2], { bars: panel?.bars, widths: panel?.widths });
  say('UI-E14-10 条尾展示 σ 数值', panel?.labels?.filter((x) => /^\d+(\.\d+)?$/.test(x)).length >= 3, { labels: panel?.labels });
  await shot('02-estimate-tornado.png');
  await evl(`document.querySelector('svg[aria-label="龙卷风图（E14 敏感性）"]')?.scrollIntoView({block:'center'})`);
  await sleep(500);
  await shot('02b-estimate-tornado-chart.png');

  save();
  const fails = checks.filter((x) => !x.ok);
  log(`done pass=${checks.length - fails.length} fail=${fails.length}`);
  console.log(`\nRESULT pass=${checks.length - fails.length} fail=${fails.length}`);
  process.exitCode = fails.length ? 1 : 0;
} catch (e) {
  say('UI-E14-FATAL 运行异常', false, { error: e instanceof Error ? e.stack ?? e.message : String(e) });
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
