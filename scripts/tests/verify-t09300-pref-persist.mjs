/**
 * T09300 实测门：提示词 / 通用需求两页 UI 偏好持久化（localStorage）+ 取值校验 + 单键丢失回退 + 重启/重装保留。
 *
 * 覆盖：
 *  A. 全新用户默认值：两页 9 个偏好键各自独立写入 localStorage 初始默认值，页面控件为默认值。
 *  B. 修改即保存：在提示词页修改「当前分组 / 通用需求分类筛选 / 显示范围 / 排序字段 / 排序顺序」→
 *     每个偏好独立成键（JSON 值）、立即写入 localStorage，列表按组合筛选生效。
 *  C. 重启保留：关闭浏览器进程后用同一用户数据目录重启 → 五项偏好全部恢复并作用于列表。
 *  D. 重装保留：复制用户数据目录到新目录（模拟覆盖重装后保留用户数据目录）启动 → 偏好仍恢复。
 *  E. 需求页四项偏好修改 + 刷新恢复（当前分组 / 显示范围 / 排序字段 / 排序顺序，列表顺序与过滤生效）。
 *  F. 数据完整性：手动删除单个偏好键后重载 → 该字段回默认值并重新写回存储，其他偏好保持用户自定义值。
 *  G. 非法/损坏值校验：越界枚举、错误类型、指向已删除分类的 id、非 JSON 损坏 → 仅该项回默认并回写，
 *     同页其他合法偏好不被牵连（部分损坏不影响其他正常项）；分类 id 失效由分类加载后回落。
 *  H. 首屏不阻塞：拦截 API 响应期间提示词页框架与分组选择器已渲染（读偏好为同步小 JSON，不等网络）。
 *  I. 隐私：localStorage 仅出现 9 个 UI 偏好键（均为短 token / 分类 id），不含任何业务正文。
 *  Z. 无运行时异常 / console.error。
 *
 * 隔离运行：临时后端（默认 39939）+ 临时数据目录 + 独立 Chrome 用户数据目录；生产库全程不触碰。
 * 用法：node scripts/tests/verify-t09300-pref-persist.mjs
 * 前置：npm run build:server && npm run build:web
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync, appendFileSync, readFileSync, cpSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const OUT = process.env.T09300_OUT || 'C:/pyfix_tmp/t09300-pref-persist';
const DIST = process.env.T09300_DIST || join(ROOT, 'web', 'dist');
const PORT = Number(process.env.T09300_PORT || 39939);
const BASE = `http://127.0.0.1:${PORT}`;
const CDP_PORT_BASE = Number(process.env.T09300_CDP_PORT || 9345);
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const RUN_ID = Date.now().toString(36);

if (!existsSync(join(DIST, 'index.html'))) { console.error(`dist 不存在，请先构建：${DIST}`); process.exit(2); }
if (!existsSync(join(ROOT, 'server', 'dist', 'index.js'))) { console.error('server/dist 不存在，请先执行 npm run build:server'); process.exit(2); }
if (!existsSync(CHROME)) { console.error(`Chrome 不存在：${CHROME}`); process.exit(2); }

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'data'), { recursive: true });
const reportFile = join(OUT, 'report.txt');
appendFileSync(reportFile, '', 'utf8');

const checks = [];
const say = (name, okVal, extra) => {
  const item = { name, ok: Boolean(okVal), extra };
  checks.push(item);
  const line = `[${item.ok ? 'PASS' : 'FAIL'}] ${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 1500)}`}`;
  console.log(line);
  appendFileSync(reportFile, `${line}\n`, 'utf8');
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const killTree = (pid) => {
  try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 已退出 */ }
};

const api = async (path, init = {}) => {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers || {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};

const serverLog = join(OUT, 'server.log');
const server = spawn(process.execPath, [join(ROOT, 'server', 'dist', 'index.js')], {
  cwd: ROOT,
  env: { ...process.env, MTask_DATA_DIR: join(OUT, 'data'), MTask_BASE_URL: BASE, MTask_PORT: String(PORT), MTASK_STATIC_DIR: DIST },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => appendFileSync(serverLog, String(d), 'utf8'));
server.stderr.on('data', (d) => appendFileSync(serverLog, String(d), 'utf8'));
process.on('exit', () => killTree(server.pid));

/* ---------- 浏览器会话管理（多次启动，同一/复制用户数据目录） ---------- */
let cdpSeq = 0;
const allRuntimeErrors = [];
const allConsoleErrors = [];
let active = null;

async function startBrowser(profileDir, label) {
  const port = CDP_PORT_BASE + (cdpSeq++);
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1280,1000', '--disable-features=Translate', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = '';
  chrome.stderr.on('data', (d) => { tail = (tail + String(d)).slice(-500); });
  chrome.stdout.on('data', (d) => { tail = (tail + String(d)).slice(-500); });
  let targets = null;
  for (let i = 0; i < 120 && !targets; i += 1) {
    await sleep(400);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) targets = await res.json();
    } catch { /* 尚未就绪 */ }
  }
  if (!targets) { killTree(chrome.pid); throw new Error(`Chrome 未开放调试端口 ${port}（${label}）：${tail}`); }
  const target = targets.find((x) => x.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('CDP 连接失败')); });
  let seq = 0;
  const waits = new Map();
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq;
    waits.set(id, (msg) => resolve(msg.error ? { __err: msg.error.message } : msg.result));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const fetchState = { pause: false, paused: [], seen: [] };
  ws.onmessage = (message) => {
    const msg = JSON.parse(String(message.data));
    if (msg.id !== undefined && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      allRuntimeErrors.push(`[${label}] ` + String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || '').slice(0, 300));
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      allConsoleErrors.push(`[${label}] ` + (msg.params.args || []).map((a) => String(a.value ?? a.description ?? '')).join(' ').slice(0, 300));
    }
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params;
      fetchState.seen.push({ url: request?.url || '', method: request?.method || '' });
      if (fetchState.pause) fetchState.paused.push({ requestId, url: request?.url || '', method: request?.method || '' });
      else send('Fetch.continueRequest', { requestId });
    }
  };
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
      await sleep(150);
    }
    return null;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  active = { chrome, ws, send, evl, until, fetchState, label };
  return active;
}

async function closeBrowser(sess) {
  if (!sess) return;
  try { await sess.send('Browser.close'); } catch { /* 已断开 */ }
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    try { process.kill(sess.chrome.pid, 0); } catch { break; }
    await sleep(200);
  }
  try { process.kill(sess.chrome.pid, 0); killTree(sess.chrome.pid); } catch { /* 已退出 */ }
  try { sess.ws.close(); } catch { /* 忽略 */ }
}
process.on('exit', () => { try { if (active) killTree(active.chrome.pid); } catch { /* 忽略 */ } });

/* ---------- 页面操作辅助 ---------- */
const SKIP_GUIDE = `(() => {
  const guide = document.querySelector('dialog[open][aria-label*="使用向导"]');
  if (!guide) return 'none';
  const skip = [...guide.querySelectorAll('button')].find((b) => (b.innerText || '').trim() === '跳过' || (b.getAttribute('aria-label') || '') === '跳过');
  if (!skip) return 'no-skip';
  skip.click();
  return 'skipped';
})()`;

const storageSnapshot = `(() => {
  const o = {};
  for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); }
  return o;
})()`;

const setSelect = (selector, value) => `(() => {
  const sel = document.querySelector(${JSON.stringify(selector)});
  if (!sel) return 'missing';
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(sel, ${JSON.stringify(value)});
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return 'ok';
})()`;

const pickStored = (snap, keys) => {
  const out = {};
  for (const k of keys) out[k] = snap[k];
  return out;
};
const parseStored = (raw) => {
  if (raw === undefined) return undefined;
  try { return JSON.parse(raw); } catch { return { __invalidJson: raw }; }
};

const PROMPT_KEYS = ['prompts.reqFilter', 'prompts.viewScope', 'prompts.activeCat', 'prompts.sortKey', 'prompts.sortDir'];
const REQ_KEYS = ['req.activeCat', 'req.viewScope', 'req.sortKey', 'req.sortDir'];

const PROMPTS_UI = `(() => {
  const q = (s) => document.querySelector(s);
  const val = (s) => { const el = q(s); return el ? el.value : null; };
  const rows = [...document.querySelectorAll('li[id^="prompt-row-"]')].map((li) => {
    const m = /T09300-P-([A-C])/.exec(li.textContent || '');
    return m ? m[1] : '?';
  });
  return {
    group: val('[data-t09233="group-select"]'),
    reqFilter: val('select[aria-label^="通用需求分类筛选"]'),
    viewScope: val('[data-t03683="view-scope"]'),
    sortKey: val('select[aria-label^="排序字段"]'),
    sortDir: val('select[aria-label^="排序方式"]'),
    rows,
  };
})()`;

const REQ_UI = `(() => {
  const q = (s) => document.querySelector(s);
  const val = (s) => { const el = q(s); return el ? el.value : null; };
  const rows = [...document.querySelectorAll('#root li')]
    .map((li) => /T09300-R-([A-C])/.exec(li.textContent || '')).filter(Boolean)
    .map((m) => m[1]);
  return {
    group: val('[data-t09233="group-select"]'),
    viewScope: val('[data-t03683="view-scope"]'),
    sortKey: val('select[aria-label^="排序字段"]'),
    sortDir: val('select[aria-label^="排序方式"]'),
    rows,
  };
})()`;

async function bootApp(sess, tab) {
  await sess.send('Page.navigate', { url: `${BASE}/` });
  const aside = await sess.until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  if (!aside) throw new Error('应用外壳未加载');
  await sess.evl(`(() => {
    localStorage.setItem('mtask.guide.seen.prompts', '1');
    localStorage.setItem('mtask.guide.seen.req', '1');
    localStorage.setItem('mtask.guide.seen.tasks', '1');
    return true;
  })()`);
  if (tab) {
    await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: ${JSON.stringify(tab)} } })); return true; })()`);
    await sess.until(`Boolean(document.querySelector('[data-t09233="group-select"]'))`, 20_000);
    await sleep(300);
    await sess.evl(SKIP_GUIDE);
  }
  await sleep(250);
}

async function waitPromptsLoaded(sess, expectGroup) {
  return sess.until(`(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    if (!sel || sel.getAttribute('aria-busy') === 'true') return false;
    if (${JSON.stringify(expectGroup)} && sel.value !== ${JSON.stringify(expectGroup)}) return false;
    return Boolean(document.querySelector('select[aria-label^="通用需求分类筛选"]'));
  })()`, 15_000);
}
async function waitReqLoaded(sess, expectGroup) {
  return sess.until(`(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    if (!sel || sel.getAttribute('aria-busy') === 'true') return false;
    if (${JSON.stringify(expectGroup)} && sel.value !== ${JSON.stringify(expectGroup)}) return false;
    return Boolean(document.querySelector('select[aria-label^="排序字段"]'));
  })()`, 15_000);
}

const waitRows = async (sess, expr, expected) => sess.until(`(() => {
  const ui = ${expr};
  return JSON.stringify(ui.rows) === JSON.stringify(${JSON.stringify(expected)}) ? true : false;
})()`, 12_000);

async function main() {
  let pA = ''; let pB = ''; let rA = ''; let rB = '';

  /* ---------- 静态断言（源码接线） ---------- */
  const srcPrompts = readFileSync(join(ROOT, 'web', 'src', 'pages', 'PromptsPage.tsx'), 'utf8');
  const srcReq = readFileSync(join(ROOT, 'web', 'src', 'pages', 'ReqPage.tsx'), 'utf8');
  const srcPalette = readFileSync(join(ROOT, 'web', 'src', 'pages', 'CommandPalette.tsx'), 'utf8');
  const srcSession = readFileSync(join(ROOT, 'web', 'src', 'ui', 'session.ts'), 'utf8');
  const srcStatic = srcSession.includes('validate?: (value: T) => boolean')
    && PROMPT_KEYS.every((k) => srcPrompts.includes(`usePersistentState`) && srcPrompts.includes(`'${k}'`))
    && REQ_KEYS.every((k) => srcReq.includes(`usePersistentState`) && srcReq.includes(`'${k}'`))
    && srcPrompts.includes('isPromptSortKey') && srcPrompts.includes('isViewScope')
    && srcReq.includes('isReqSortKey') && srcReq.includes('isViewScope')
    && srcPalette.includes("setPersistentState('prompts.activeCat'");
  say('T09300-S-01 源码接线：两页 9 项偏好均走 usePersistentState + 值域校验；命令面板跳转写 localStorage', srcStatic);

  /* ---------- 后端就绪 + 夹具 ---------- */
  const booted = await (async () => {
    for (let i = 0; i < 120; i += 1) {
      try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch { /* 还没起 */ }
      await sleep(1000);
    }
    return false;
  })();
  say('T09300-S-02 隔离后端就绪（生产库未被触碰）', booted, { port: PORT, log: serverLog });
  if (!booted) throw new Error('后端未启动');

  pA = (await api('/api/prompt-categories', { method: 'POST', body: JSON.stringify({ name: 'T09300提示词分组甲' }) })).id;
  pB = (await api('/api/prompt-categories', { method: 'POST', body: JSON.stringify({ name: 'T09300提示词分组乙' }) })).id;
  rA = (await api('/api/req-categories', { method: 'POST', body: JSON.stringify({ name: 'T09300需求分类甲' }) })).id;
  rB = (await api('/api/req-categories', { method: 'POST', body: JSON.stringify({ name: 'T09300需求分类乙' }) })).id;
  // 提示词：A（rA + 收藏）、B（rA + 未收藏）、C（rB + 收藏）
  const mkPrompt = async (title, reqCat, fav) => {
    const p = await api('/api/prompts', { method: 'POST', body: JSON.stringify({ categoryId: pB, title, content: `T09300 夹具正文 ${title}` }) });
    await api(`/api/prompts/${p.id}`, { method: 'PATCH', body: JSON.stringify({ reqCategoryId: reqCat, isFavorited: fav }) });
    return p.id;
  };
  const pIdA = await mkPrompt('T09300-P-A', rA, true);
  const pIdB = await mkPrompt('T09300-P-B', rA, false);
  const pIdC = await mkPrompt('T09300-P-C', rB, true);
  // 通用需求：A（收藏）、B（未收藏）、C（收藏）
  const mkReq = async (title, fav) => {
    const e = await api('/api/req-entries', { method: 'POST', body: JSON.stringify({ categoryId: rB, title, content: `T09300 夹具正文 ${title}` }) });
    await api(`/api/req-entries/${e.id}`, { method: 'PATCH', body: JSON.stringify({ isFavorited: fav }) });
    return e.id;
  };
  await mkReq('T09300-R-A', true);
  await mkReq('T09300-R-B', false);
  await mkReq('T09300-R-C', true);
  say('T09300-S-03 夹具：提示词分组 2 个 / 通用需求分类 2 个 / 提示词 3 条 / 需求 3 条',
    Boolean(pA && pB && rA && rB && pIdA && pIdB && pIdC), { pA, pB, rA, rB });

  const profile1 = join(OUT, `profile-${RUN_ID}-1`);
  const profile2 = join(OUT, `profile-${RUN_ID}-reinstalled`);

  /* ============ A. 全新默认值 ============ */
  let sess = await startBrowser(profile1, 's1');
  await bootApp(sess, 'prompts');
  const p0Loaded = await waitPromptsLoaded(sess, '__fav__');
  const p0Ui = (await sess.evl(PROMPTS_UI)).value || {};
  const snap0 = (await sess.evl(storageSnapshot)).value || {};
  const p0Vals = PROMPT_KEYS.map((k) => parseStored(snap0[k]));
  say('T09300-A-01 全新用户：提示词页 5 项偏好为默认值（__fav__ / 空分类筛选 / all / updated_at / desc）且各自独立写入 localStorage 初始值',
    Boolean(p0Loaded) && p0Ui.group === '__fav__' && p0Ui.reqFilter === '' && p0Ui.viewScope === 'all' && p0Ui.sortKey === 'updated_at' && p0Ui.sortDir === 'desc'
      && JSON.stringify(p0Vals) === JSON.stringify(['', 'all', '__fav__', 'updated_at', 'desc']),
    { ui: p0Ui, stored: pickStored(snap0, PROMPT_KEYS) });

  await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'req' } })); return true; })()`);
  const r0Loaded = await waitReqLoaded(sess, '__fav__');
  await sess.evl(SKIP_GUIDE);
  const r0Ui = (await sess.evl(REQ_UI)).value || {};
  const snap0r = (await sess.evl(storageSnapshot)).value || {};
  const r0Vals = REQ_KEYS.map((k) => parseStored(snap0r[k]));
  say('T09300-A-02 全新用户：需求页 4 项偏好为默认值（__fav__ / all / updated_at / desc）且各自独立写入 localStorage 初始值',
    Boolean(r0Loaded) && r0Ui.group === '__fav__' && r0Ui.viewScope === 'all' && r0Ui.sortKey === 'updated_at' && r0Ui.sortDir === 'desc'
      && JSON.stringify(r0Vals) === JSON.stringify(['__fav__', 'all', 'updated_at', 'desc']),
    { ui: r0Ui, stored: pickStored(snap0r, REQ_KEYS) });

  /* ============ B. 修改提示词页 5 项偏好 → 即时持久化 ============ */
  await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'prompts' } })); return true; })()`);
  await waitPromptsLoaded(sess);
  await sess.evl(SKIP_GUIDE);
  const setRes = [];
  setRes.push((await sess.evl(setSelect('[data-t09233="group-select"]', pB))).value);
  await sleep(300);
  setRes.push((await sess.evl(setSelect('select[aria-label^="通用需求分类筛选"]', rA))).value);
  setRes.push((await sess.evl(setSelect('[data-t03683="view-scope"]', 'fav'))).value);
  setRes.push((await sess.evl(setSelect('select[aria-label^="排序字段"]', 'title'))).value);
  setRes.push((await sess.evl(setSelect('select[aria-label^="排序方式"]', 'asc'))).value);
  await sleep(300);
  const pRowsB = await waitRows(sess, PROMPTS_UI, ['A']);
  const pUiB = (await sess.evl(PROMPTS_UI)).value || {};
  await sleep(500);
  const snapB = (await sess.evl(storageSnapshot)).value || {};
  const pValsB = PROMPT_KEYS.map((k) => parseStored(snapB[k]));
  say('T09300-B-01 提示词页修改 5 项偏好：控件生效（分组乙 + 分类甲 + 收藏 + 名称升序 → 仅 P-A）+ 逐键 JSON 写入 localStorage',
    setRes.every((x) => x === 'ok') && Boolean(pRowsB) && pUiB.group === pB && pUiB.reqFilter === rA && pUiB.viewScope === 'fav'
      && pUiB.sortKey === 'title' && pUiB.sortDir === 'asc' && JSON.stringify(pUiB.rows) === JSON.stringify(['A'])
      && JSON.stringify(pValsB) === JSON.stringify([rA, 'fav', pB, 'title', 'asc']),
    { ui: pUiB, stored: pickStored(snapB, PROMPT_KEYS) });

  /* ============ C. 重启（关闭进程 → 同用户数据目录重新启动） ============ */
  await sleep(800);
  await closeBrowser(sess);
  sess = await startBrowser(profile1, 's2-restart');
  await bootApp(sess, 'prompts');
  const pRestartLoaded = await waitPromptsLoaded(sess, pB);
  const pRestartRows = await waitRows(sess, PROMPTS_UI, ['A']);
  const pUiC = (await sess.evl(PROMPTS_UI)).value || {};
  say('T09300-C-01 关闭并重启应用（保留用户数据目录）：提示词页 5 项偏好全部恢复，列表仍按组合筛选只显示 P-A',
    Boolean(pRestartLoaded) && Boolean(pRestartRows) && pUiC.group === pB && pUiC.reqFilter === rA && pUiC.viewScope === 'fav'
      && pUiC.sortKey === 'title' && pUiC.sortDir === 'asc' && JSON.stringify(pUiC.rows) === JSON.stringify(['A']),
    pUiC);

  /* ============ D. 重装（复制保留的用户数据目录） ============ */
  await sleep(600);
  await closeBrowser(sess);
  cpSync(profile1, profile2, { recursive: true });
  sess = await startBrowser(profile2, 's3-reinstall');
  await bootApp(sess, 'prompts');
  const pReinstallLoaded = await waitPromptsLoaded(sess, pB);
  const pReinstallRows = await waitRows(sess, PROMPTS_UI, ['A']);
  const pUiD = (await sess.evl(PROMPTS_UI)).value || {};
  say('T09300-D-01 模拟覆盖重装（安装本体更换、用户数据目录保留）：提示词页偏好仍完整恢复并生效',
    Boolean(pReinstallLoaded) && Boolean(pReinstallRows) && pUiD.group === pB && pUiD.reqFilter === rA && pUiD.viewScope === 'fav'
      && pUiD.sortKey === 'title' && pUiD.sortDir === 'asc' && JSON.stringify(pUiD.rows) === JSON.stringify(['A']),
    pUiD);

  /* ============ E. 需求页修改 4 项偏好 + 刷新恢复 ============ */
  await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'req' } })); return true; })()`);
  await waitReqLoaded(sess, '__fav__');
  await sess.evl(SKIP_GUIDE);
  await sess.evl(setSelect('[data-t09233="group-select"]', rB));
  await sleep(300);
  await sess.evl(setSelect('[data-t03683="view-scope"]', 'fav'));
  await sess.evl(setSelect('select[aria-label^="排序字段"]', 'title'));
  await sess.evl(setSelect('select[aria-label^="排序方式"]', 'asc'));
  await sleep(300);
  const rRowsE = await waitRows(sess, REQ_UI, ['A', 'C']);
  const rUiE = (await sess.evl(REQ_UI)).value || {};
  await sleep(500);
  const snapE = (await sess.evl(storageSnapshot)).value || {};
  const rValsE = REQ_KEYS.map((k) => parseStored(snapE[k]));
  say('T09300-E-01 需求页修改 4 项偏好：收藏 + 名称升序 → 仅显示 R-A、R-C 且按名称升序；逐键写入 localStorage',
    Boolean(rRowsE) && rUiE.group === rB && rUiE.viewScope === 'fav' && rUiE.sortKey === 'title' && rUiE.sortDir === 'asc'
      && JSON.stringify(rUiE.rows) === JSON.stringify(['A', 'C'])
      && JSON.stringify(rValsE) === JSON.stringify([rB, 'fav', 'title', 'asc']),
    { ui: rUiE, stored: pickStored(snapE, REQ_KEYS) });

  await sess.send('Page.reload');
  await sess.until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'req' } })); return true; })()`);
  const rReloadLoaded = await waitReqLoaded(sess, rB);
  const rReloadRows = await waitRows(sess, REQ_UI, ['A', 'C']);
  const rUiE2 = (await sess.evl(REQ_UI)).value || {};
  say('T09300-E-02 刷新页面后需求页 4 项偏好全部恢复（分组乙 / 收藏 / 名称升序 → R-A、R-C）',
    Boolean(rReloadLoaded) && Boolean(rReloadRows) && rUiE2.group === rB && rUiE2.viewScope === 'fav' && rUiE2.sortKey === 'title' && rUiE2.sortDir === 'asc'
      && JSON.stringify(rUiE2.rows) === JSON.stringify(['A', 'C']),
    rUiE2);

  /* ============ F. 删除单个偏好键 → 该字段回默认，其余保持 ============ */
  await sess.evl(`(() => { localStorage.removeItem('prompts.sortKey'); return true; })()`);
  await sess.send('Page.reload');
  await sess.until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'prompts' } })); return true; })()`);
  await waitPromptsLoaded(sess, pB);
  await sess.evl(SKIP_GUIDE);
  const pUiF = (await sess.evl(PROMPTS_UI)).value || {};
  await sleep(500);
  const snapF = (await sess.evl(storageSnapshot)).value || {};
  say('T09300-F-01 手动删除 prompts.sortKey 后重载：该字段回默认 updated_at 并重新写回，其余 4 项（分组乙/分类甲/收藏/升序）保持自定义',
    pUiF.group === pB && pUiF.reqFilter === rA && pUiF.viewScope === 'fav' && pUiF.sortKey === 'updated_at' && pUiF.sortDir === 'asc'
      && JSON.stringify(pUiF.rows) === JSON.stringify(['A']) && parseStored(snapF['prompts.sortKey']) === 'updated_at'
      && parseStored(snapF['prompts.activeCat']) === pB && parseStored(snapF['prompts.reqFilter']) === rA
      && parseStored(snapF['prompts.viewScope']) === 'fav' && parseStored(snapF['prompts.sortDir']) === 'asc',
    { ui: pUiF, sortKeyStored: snapF['prompts.sortKey'], others: pickStored(snapF, ['prompts.activeCat', 'prompts.reqFilter', 'prompts.viewScope', 'prompts.sortDir']) });

  await sess.evl(`(() => { localStorage.removeItem('req.viewScope'); return true; })()`);
  await sess.send('Page.reload');
  await sess.until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'req' } })); return true; })()`);
  await waitReqLoaded(sess, rB);
  await sess.evl(SKIP_GUIDE);
  const rRowsF = await waitRows(sess, REQ_UI, ['A', 'B', 'C']);
  const rUiF = (await sess.evl(REQ_UI)).value || {};
  await sleep(500);
  const snapF2 = (await sess.evl(storageSnapshot)).value || {};
  say('T09300-F-02 手动删除 req.viewScope 后重载：回默认 all 并写回，分组乙/名称升序/升序顺序保持，列表恢复显示 R-A、R-B、R-C',
    Boolean(rRowsF) && rUiF.group === rB && rUiF.viewScope === 'all' && rUiF.sortKey === 'title' && rUiF.sortDir === 'asc'
      && JSON.stringify(rUiF.rows) === JSON.stringify(['A', 'B', 'C']) && parseStored(snapF2['req.viewScope']) === 'all'
      && parseStored(snapF2['req.activeCat']) === rB && parseStored(snapF2['req.sortKey']) === 'title' && parseStored(snapF2['req.sortDir']) === 'asc',
    { ui: rUiF, reqViewScopeStored: snapF2['req.viewScope'] });

  /* ============ G. 非法/损坏值回退 + 部分损坏隔离 ============ */
  await sess.evl(`(() => {
    localStorage.setItem('prompts.sortDir', JSON.stringify('sideways'));
    localStorage.setItem('prompts.sortKey', JSON.stringify('bogus_key'));
    localStorage.setItem('prompts.viewScope', JSON.stringify(123));
    localStorage.setItem('prompts.reqFilter', JSON.stringify('deleted-cat-id'));
    localStorage.setItem('prompts.activeCat', JSON.stringify('deleted-cat-id'));
    return true;
  })()`);
  await sess.send('Page.reload');
  await sess.until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'prompts' } })); return true; })()`);
  await waitPromptsLoaded(sess, '__fav__');
  await sess.evl(SKIP_GUIDE);
  // 等 reqFilter 校验效应与若干数据加载完成
  const pFallbackOk = await sess.until(`(() => {
    const ui = ${PROMPTS_UI};
    return ui.sortDir === 'desc' && ui.sortKey === 'updated_at' && ui.viewScope === 'all' && ui.reqFilter === '' ? true : false;
  })()`, 10_000);
  await sleep(700);
  const pUiG = (await sess.evl(PROMPTS_UI)).value || {};
  const snapG = (await sess.evl(storageSnapshot)).value || {};
  const pRowsG = await waitRows(sess, PROMPTS_UI, ['C', 'A']);
  say('T09300-G-01 提示词页非法值回退：排序方向越界→desc、排序字段未知→updated_at、类型错误→all、分类筛选指向已删分类→全部、当前分组指向已删分类→全部收藏；非法值已回写默认且页面正常',
    Boolean(pFallbackOk) && Boolean(pRowsG) && pUiG.group === '__fav__' && pUiG.reqFilter === '' && pUiG.viewScope === 'all'
      && pUiG.sortKey === 'updated_at' && pUiG.sortDir === 'desc' && JSON.stringify(pUiG.rows) === JSON.stringify(['C', 'A'])
      && parseStored(snapG['prompts.sortDir']) === 'desc' && parseStored(snapG['prompts.sortKey']) === 'updated_at'
      && parseStored(snapG['prompts.viewScope']) === 'all' && parseStored(snapG['prompts.reqFilter']) === ''
      && parseStored(snapG['prompts.activeCat']) === '__fav__',
    { ui: pUiG, stored: pickStored(snapG, PROMPT_KEYS) });

  // req：仅损坏 req.viewScope（非 JSON），其余三个合法自定义值不受牵连
  await sess.evl(`(() => { localStorage.setItem('req.viewScope', '{broken-json'); return true; })()`);
  await sess.send('Page.reload');
  await sess.until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'req' } })); return true; })()`);
  await waitReqLoaded(sess, rB);
  await sess.evl(SKIP_GUIDE);
  const rRowsG = await waitRows(sess, REQ_UI, ['A', 'B', 'C']);
  const rUiG = (await sess.evl(REQ_UI)).value || {};
  await sleep(500);
  const snapG2 = (await sess.evl(storageSnapshot)).value || {};
  say('T09300-G-02 需求页单项存储损坏（req.viewScope 非法 JSON）：仅该项回默认 all 并回写，其余三项（分组乙/名称/升序）保持正常恢复，列表 R-A、R-B、R-C 升序',
    Boolean(rRowsG) && rUiG.group === rB && rUiG.viewScope === 'all' && rUiG.sortKey === 'title' && rUiG.sortDir === 'asc'
      && JSON.stringify(rUiG.rows) === JSON.stringify(['A', 'B', 'C']) && parseStored(snapG2['req.viewScope']) === 'all'
      && parseStored(snapG2['req.activeCat']) === rB && parseStored(snapG2['req.sortKey']) === 'title' && parseStored(snapG2['req.sortDir']) === 'asc',
    { ui: rUiG, stored: pickStored(snapG2, REQ_KEYS) });

  /* ============ H. 首屏不阻塞（API 挂起期间页面框架已渲染） ============ */
  await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'tasks' } })); return true; })()`);
  await sleep(400);
  sess.fetchState.pause = true;
  sess.fetchState.paused.splice(0);
  sess.fetchState.seen.splice(0);
  await sess.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/prompt-categories*', requestStage: 'Request' }, { urlPattern: '*/api/prompts*', requestStage: 'Request' }] });
  await sess.evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'prompts' } })); return true; })()`);
  const shellDuringPending = await sess.until(`Boolean(document.querySelector('[data-t09299="group-select-box"]') && document.querySelector('[data-t09233="group-select"]'))`, 8_000);
  await sleep(300);
  const pendingCats = sess.fetchState.paused.filter((x) => x.url.includes('/api/prompt-categories'));
  const pendingPrompts = sess.fetchState.paused.filter((x) => x.url.includes('/api/prompts'));
  const busyDuring = (await sess.evl(`(() => { const s = document.querySelector('[data-t09233="group-select"]'); return s ? s.getAttribute('aria-busy') : null; })()`)).value;
  say('T09300-H-01 首屏不阻塞：/api/prompt-categories 与 /api/prompts 仍在挂起时，页面壳与分组选择器已渲染（等待数据态 aria-busy=true），不因读取持久化偏好而阻塞首屏',
    Boolean(shellDuringPending) && pendingCats.length >= 1 && pendingPrompts.length >= 1,
    { shell: Boolean(shellDuringPending), busyDuring, pendingCats: pendingCats.length, pendingPrompts: pendingPrompts.length, seen: sess.fetchState.seen });
  sess.fetchState.pause = false;
  for (const item of sess.fetchState.paused.splice(0)) await sess.send('Fetch.continueRequest', { requestId: item.requestId });
  await sess.send('Fetch.disable');
  await waitPromptsLoaded(sess, '__fav__');
  await sess.evl(SKIP_GUIDE);

  /* ============ I. 隐私：localStorage 仅 UI 偏好键 ============ */
  await sleep(500);
  const snapFinal = (await sess.evl(storageSnapshot)).value || {};
  const prefKeys = Object.keys(snapFinal).filter((k) => k.startsWith('prompts.') || k.startsWith('req.'));
  const expectedKeys = [...PROMPT_KEYS, ...REQ_KEYS].sort();
  const valuesShort = expectedKeys.every((k) => typeof snapFinal[k] === 'string' && snapFinal[k].length <= 80);
  const noBiz = expectedKeys.every((k) => !String(snapFinal[k] || '').includes('T09300') && !String(snapFinal[k] || '').includes('夹具'));
  say('T09300-I-01 仅存 UI 偏好：localStorage 中 prompts.* / req.* 恰好 9 个独立偏好键，值为短 token / 分类 id，不含业务正文或标题',
    JSON.stringify([...prefKeys].sort()) === JSON.stringify(expectedKeys) && valuesShort && noBiz,
    { prefKeys: prefKeys.sort(), expected: expectedKeys });

  /* ============ Z. 无控制台错误 ============ */
  say('T09300-Z-01 全流程无未捕获异常、无 console.error',
    allRuntimeErrors.length === 0 && allConsoleErrors.length === 0,
    { runtimeErrors: allRuntimeErrors.slice(-3), consoleErrors: allConsoleErrors.slice(-3) });

  void renameSync;
}

try {
  await main();
} catch (e) {
  say('T09300-FATAL 测试异常', false, String(e?.stack || e).slice(0, 1200));
} finally {
  try { if (active) await closeBrowser(active); } catch { /* 忽略 */ }
  try { killTree(server.pid); } catch { /* 忽略 */ }
  const summary = { generatedAt: new Date().toISOString(), pass: checks.filter((x) => x.ok).length, fail: checks.filter((x) => !x.ok).length, checks };
  writeFileSync(join(OUT, 'result.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(`\n[t09300-pref-persist] pass=${summary.pass} fail=${summary.fail} out=${OUT}`);
  process.exit(summary.fail ? 1 : 0);
}
