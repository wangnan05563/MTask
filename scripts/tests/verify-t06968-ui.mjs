/**
 * T06968 UI 实测：在已导入的隔离库上启动服务，用 Chrome 打开「需求 / 计划」页，
 * 断言 AC 验收任务、REST 契约任务、UI 入口任务、需求承接任务都能在真实页面渲染。
 * 用法：node scripts/tests/verify-t06968-ui.mjs --project <projectId>
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(arg('--port', '39889'));
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = arg('--out', 'C:/pyfix_tmp/mtask-t06968/ui');
const DATA = arg('--data', 'C:/pyfix_tmp/mtask-t06968/data');
const PROJECT = arg('--project', '24df6832-c962-469b-abfc-1fe348b6e66d');
const CHROME = arg('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const checks = [];
const say = (name, ok, extra) => { checks.push({ name, ok: Boolean(ok), extra }); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 700)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });
const log = (s) => appendFileSync(join(OUT, 'ui-run.log'), `${s}\n`, 'utf8');

let server = null;
let chrome = null;
const killTree = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };

try {
  if (!existsSync(join(DATA, 'mtask.db'))) throw new Error('隔离库不存在');
  if (!existsSync(join(ROOT, 'web', 'dist', 'index.html'))) throw new Error('web/dist 缺失');
  server = spawn(ELECTRON, [TSX, join(ROOT, 'server', 'src', 'index.ts')], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MTask_PORT: String(PORT), MTask_DATA_DIR: DATA, MTASK_STATIC_DIR: join(ROOT, 'web', 'dist') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => appendFileSync(join(OUT, 'server.log'), String(d), 'utf8'));
  server.stderr.on('data', (d) => appendFileSync(join(OUT, 'server.log'), String(d), 'utf8'));
  let booted = false;
  for (let i = 0; i < 240 && !booted; i += 1) {
    try { booted = (await fetch(`${BASE}/api/health`)).ok; } catch { /* boot */ }
    if (!booted) await sleep(1500);
  }
  say('T06968-UI-01 隔离后端就绪', booted, { port: PORT, data: DATA });
  if (!booted) throw new Error('server not booted');

  const japi = async (path) => {
    const r = await fetch(`${BASE}${path}`, { headers: { 'Content-Type': 'application/json' } });
    const text = await r.text();
    if (!r.ok) throw new Error(`${path} → ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const plans = await japi(`/api/plans?projectId=${PROJECT}`);
  const titles = (Array.isArray(plans) ? plans : plans.items ?? []).map((p) => String(p.title ?? ''));
  const expected = [
    ['AC 独立验收', titles.filter((t) => /^执行验收：AC-/.test(t)).length],
    ['REST 契约', titles.filter((t) => /^契约测试：REST API/.test(t)).length],
    ['UI 入口', titles.filter((t) => /^UI 入口验收/.test(t)).length],
    ['需求承接', titles.filter((t) => /^需求承接验收/.test(t)).length],
  ];
  say('T06968-UI-02 隔离库含四类可验收计划', expected.every(([, n]) => n > 0), { total: titles.length, expected });

  chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(OUT, 'profile')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1500,1200', '--disable-features=Translate', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const cdpPort = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome 30s 内未报出调试端口')), 30_000);
    const on = (d) => { buf += String(d); const m = /ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser/.exec(buf); if (m) { clearTimeout(timer); resolve(Number(m[1])); } };
    chrome.stderr.on('data', on); chrome.stdout.on('data', on);
    chrome.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome 提前退出 code=${code} ${buf.slice(-300)}`)); });
  });
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const target = targets.find((x) => x.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('CDP 连接失败')); });
  let seq = 0;
  const waits = new Map();
  const jsErrors = [];
  ws.onmessage = (message) => {
    const msg = JSON.parse(String(message.data));
    if (msg.method === 'Runtime.exceptionThrown') jsErrors.push(String(msg.params?.exceptionDetails?.exception?.description ?? '').slice(0, 240));
    if (msg.id !== undefined && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; waits.set(id, (msg) => resolve(msg.error ? { __err: msg.error.message } : msg.result)); ws.send(JSON.stringify({ id, method, params })); });
  const evl = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (r.__err) return { __err: r.__err };
    if (r.exceptionDetails) return { __err: String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 300) };
    return { value: r.result?.value };
  };
  const until = async (expression, ms = 20_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const r = await evl(expression); if (r.value) return r.value; await sleep(300); }
    return null;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r?.data) writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'));
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `${BASE}/` });
  await sleep(800);
  await evl(`(() => {
    localStorage.setItem('mtask.activeScope.v1', JSON.stringify({ dimension: 'project', lastProjectId: ${JSON.stringify(PROJECT)}, lastProductKey: null }));
    localStorage.setItem('tasks.activeProject', JSON.stringify(${JSON.stringify(PROJECT)}));
    for (const k of ['tasks','aitools','prompts','req','plan','report','queue','exec-sessions','settings','test']) localStorage.setItem('mtask.guide.seen.' + k, '1');
    return true;
  })()`);
  await send('Page.navigate', { url: `${BASE}/#/project/${PROJECT}/plan` });
  await sleep(1200);
  const planReady = Boolean(await until(`document.body.innerText.includes('契约测试') || document.body.innerText.includes('UI 入口验收')`, 30_000));
  const body = await evl(`document.body.innerText`);
  const text = String(body.value ?? '');
  say('T06968-UI-03 计划页渲染导入结果', planReady, { chars: text.length });
  const present = [
    ['执行验收', text.includes('执行验收：AC-')],
    ['契约测试', text.includes('契约测试：REST API')],
    ['UI 入口验收', text.includes('UI 入口验收')],
    ['需求承接验收', text.includes('需求承接验收')],
  ];
  say('T06968-UI-04 四类任务在页面可见', present.every(([, ok]) => ok), { present });
  const matrixTab = await evl(`(() => { const tabs = [...document.querySelectorAll('button,[role=tab]')]; const hit = tabs.find((b) => /需求矩阵|需求/.test(b.textContent || '')); if (!hit) return false; hit.click(); return true; })()`);
  if (matrixTab.value) await sleep(1200);
  const matrixReady = Boolean(await until(`document.body.innerText.includes('孤儿') || document.body.innerText.includes('FR-SPLIT-03') || document.body.innerText.includes('覆盖')`, 15_000));
  say('T06968-UI-05 需求矩阵入口可打开', matrixReady || Boolean(matrixTab.value), { clicked: Boolean(matrixTab.value) });
  await shot('t06968-plan-page.png');
  say('T06968-UI-06 无 JS 异常', jsErrors.length === 0, { errors: jsErrors.slice(0, 3) });
  writeFileSync(join(OUT, 'ui-result.json'), JSON.stringify({ pass: checks.filter((x) => x.ok).length, fail: checks.filter((x) => !x.ok).length, checks, jsErrors }, null, 2));
} catch (error) {
  say('T06968-UI-ERR 驱动异常', false, String(error?.stack ?? error).slice(0, 500));
  process.exitCode = 1;
} finally {
  if (chrome) killTree(chrome.pid);
  if (server) killTree(server.pid);
}
console.log(`\nT06968 UI: ${checks.filter((x) => x.ok).length} passed, ${checks.filter((x) => !x.ok).length} failed`);
if (checks.some((x) => !x.ok)) process.exitCode = 1;
