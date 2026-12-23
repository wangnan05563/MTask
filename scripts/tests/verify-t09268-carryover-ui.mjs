/**
 * T09268 隔离实测门：任务菜单「更多操作」任务结转（API 契约 + 真实 Chrome UI 闭环）。
 *
 * 隔离运行：临时后端（随机高位端口）+ 临时数据目录 + 本次 worktree 构建产物；生产 :39877 全程不触碰。
 * 用法：node scripts/tests/verify-t09268-carryover-ui.mjs
 * 前置：npm run build -w mtask-web && npm run build -w mtask-server
 * 产出默认：C:/pyfix_tmp/t09268-carryover
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const ROOT = join(import.meta.dirname, '..', '..');
const OUT = process.env.T09268_OUT || 'C:/pyfix_tmp/t09268-carryover';
const DIST = process.env.T09268_DIST || join(ROOT, 'web', 'dist');
const PORT = Number(process.env.T09268_PORT || (40500 + Math.floor(Math.random() * 900)));
const BASE = `http://127.0.0.1:${PORT}`;
const CDP_PORT = Number(process.env.T09268_CDP_PORT || (9400 + Math.floor(Math.random() * 400)));
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const RUN_ID = Date.now().toString(36);

if (!existsSync(join(DIST, 'index.html'))) { console.error(`dist 不存在，请先构建：${DIST}`); process.exit(2); }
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
const pngSize = (buf) => {
  if (buf.length < 24 || buf.subarray(1, 4).toString() !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
};
const raw = async (path, init = {}) => {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, ok: res.ok, data };
};
const api = async (path, init = {}) => {
  const r = await raw(path, init);
  if (!r.ok) throw new Error(`${init.method || 'GET'} ${path} → ${r.status} ${typeof r.data === 'string' ? r.data : JSON.stringify(r.data)}`);
  return r.data;
};
const post = (p, body) => api(p, { method: 'POST', body: JSON.stringify(body ?? {}) });
const patch = (p, body) => api(p, { method: 'PATCH', body: JSON.stringify(body ?? {}) });

const serverLog = join(OUT, 'server.log');
const server = spawn(process.execPath, [join(ROOT, 'server', 'dist', 'index.js')], {
  cwd: ROOT,
  env: { ...process.env, MTask_DATA_DIR: join(OUT, 'data'), MTask_BASE_URL: BASE, MTask_PORT: String(PORT), MTASK_STATIC_DIR: DIST, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => appendFileSync(serverLog, String(d), 'utf8'));
server.stderr.on('data', (d) => appendFileSync(serverLog, String(d), 'utf8'));
process.on('exit', () => killTree(server.pid));

const P1_NAME = 'T09268结转源项目';
const P2_NAME = 'T09268结转目标项目';
const P3_NAME = 'T09268历史资产项目';
const T_A = 'T09268遗留任务甲';
const T_B = 'T09268遗留任务乙';
const T_C = 'T09268已完成任务';
const T_D = 'T09268已归档任务';
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let P1 = null; let P2 = null; let P3 = null;
let A = null; let B = null; let C = null; let D = null;
let chrome = null; let ws = null;

try {
  const booted = await (async () => {
    for (let i = 0; i < 120; i += 1) {
      try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch { /* 还没起 */ }
      await sleep(1000);
    }
    return false;
  })();
  say('T09268-00 隔离后端就绪（生产 :39877 未被触碰）', booted, { port: PORT, dist: DIST, log: serverLog });
  if (!booted) throw new Error('后端未启动');

  /* ================= A. API 契约与数据口径 ================= */
  P1 = await post('/api/projects', { name: P1_NAME, description: 'T09268 源项目夹具' });
  P2 = await post('/api/projects', { name: P2_NAME, description: 'T09268 目标项目夹具' });
  P3 = await post('/api/projects', { name: P3_NAME, description: 'T09268 历史资产目标夹具' });
  A = await post('/api/tasks', { projectId: P1.id, title: T_A, description: '遗留问题详细描述-甲：保留原始记录与附件', priority: 'high', status: 'todo' });
  A = await patch(`/api/tasks/${A.id}`, { handleResult: '处理结果-甲：已有排查记录，结转后应保留' });
  B = await post('/api/tasks', { projectId: P1.id, title: T_B, description: '遗留问题详细描述-乙', priority: 'normal', status: 'todo' });
  C = await post('/api/tasks', { projectId: P1.id, title: T_C, description: '已完成任务不可结转', priority: 'normal', status: 'done' });
  D = await post('/api/tasks', { projectId: P1.id, title: T_D, description: '归档任务不可结转', priority: 'normal', status: 'todo' });
  await patch(`/api/tasks/${D.id}`, { archived: true });
  const img = await post(`/api/tasks/${A.id}/images`, { data: `data:image/png;base64,${TINY_PNG}`, mimeType: 'image/png' });
  // 「原始记录人」夹具：直接补 created_by 字段（隔离临时库），验证结转后原行元数据保留
  const db = new Database(join(OUT, 'data', 'mtask.db'));
  db.pragma('busy_timeout = 5000');
  db.prepare('UPDATE tasks SET created_by = ? WHERE id = ?').run('原始记录人-老张', A.id);
  db.close();
  const imgBefore = await api(`/api/tasks/${A.id}/images`);
  say('T09268-01 隔离夹具创建（项目甲乙 + 历史项目丙 + 遗留任务甲乙/完成任务丙/归档任务丁 + 甲截图附件）',
    Boolean(P1?.id && P2?.id && P3?.id && A?.id && B?.id && C?.id && D?.id && imgBefore?.length === 1),
    { p1: P1?.id, p2: P2?.id, p3: P3?.id, A: A?.task_no, img: imgBefore?.length });

  // 项目丙沉淀为历史资产（应不能作为结转目标）
  const transferP3 = await post('/api/history/transfer', { projectId: P3.id });
  const activeProjects = await api('/api/projects');
  const activeList = Array.isArray(activeProjects) ? activeProjects : (activeProjects?.items ?? activeProjects?.projects ?? []);
  say('T09268-02 项目丙已沉淀为历史资产（从现行项目列表消失）',
    transferP3?.ok === true && !activeList.some((p) => p.id === P3.id),
    { transferOk: transferP3?.ok, activeHasP3: activeList.some((p) => p.id === P3.id), activeCount: activeList.length });

  // 负向：同项目 / 已完成 / 已归档 / 历史资产目标 / 缺参
  const negSame = await raw('/api/history/carryover', { method: 'POST', body: JSON.stringify({ taskId: A.id, projectId: P1.id }) });
  const negDone = await raw('/api/history/carryover', { method: 'POST', body: JSON.stringify({ taskId: C.id, projectId: P2.id }) });
  const negArchived = await raw('/api/history/carryover', { method: 'POST', body: JSON.stringify({ taskId: D.id, projectId: P2.id }) });
  const negHistory = await raw('/api/history/carryover', { method: 'POST', body: JSON.stringify({ taskId: A.id, projectId: P3.id }) });
  const negMissing = await raw('/api/history/carryover', { method: 'POST', body: JSON.stringify({ taskId: '', projectId: P2.id }) });
  const p1AfterNeg = await api(`/api/tasks?projectId=${P1.id}&archived=0`);
  say('T09268-03 负向校验：同项目/已完成/已归档/历史资产目标/缺参均 400 且任务仍留在源项目',
    negSame.status === 400 && negDone.status === 400 && negArchived.status === 400 && negHistory.status === 400 && negMissing.status === 400
    && p1AfterNeg.filter((t) => !t.archived).some((t) => t.id === A.id),
    { same: negSame.status, done: negDone.status, archived: negArchived.status, history: negHistory.status, missing: negMissing.status });

  // 正向①：结转任务甲到项目乙
  const rA = await raw('/api/history/carryover', { method: 'POST', body: JSON.stringify({ taskId: A.id, projectId: P2.id }) });
  const db2 = new Database(join(OUT, 'data', 'mtask.db'), { readonly: true });
  const rowA = db2.prepare('SELECT * FROM tasks WHERE id = ?').get(A.id);
  const imgAfterCount = db2.prepare('SELECT COUNT(*) AS c FROM task_images WHERE task_id = ?').get(A.id)?.c ?? 0;
  db2.close();
  const imgAfter = await api(`/api/tasks/${A.id}/images`);
  const p1List1 = await api(`/api/tasks?projectId=${P1.id}&archived=0`);
  const p2List1 = await api(`/api/tasks?projectId=${P2.id}&archived=0`);
  say('T09268-04 结转任务甲→项目乙成功：源项目移除、目标项目出现，返回 sourceRemaining=1/sourceCleared=false',
    rA.status === 200 && rA.data?.ok === true && rA.data?.sourceRemaining === 1 && rA.data?.sourceCleared === false
    && !p1List1.some((t) => t.id === A.id) && p2List1.some((t) => t.id === A.id),
    { status: rA.status, res: rA.data, p1Has: p1List1.some((t) => t.id === A.id), p2Has: p2List1.some((t) => t.id === A.id) });
  say('T09268-05 结转保留核心元数据：任务编号/创建时间/原始记录人/详细描述/处理结果/优先级/附件原样保留',
    rowA?.project_id === P2.id && rowA?.task_no === A.task_no && rowA?.created_at === A.created_at
    && rowA?.created_by === '原始记录人-老张' && rowA?.description === A.description
    && rowA?.handle_result === '处理结果-甲：已有排查记录，结转后应保留' && rowA?.priority === 'high'
    && imgAfterCount === 1 && imgAfter?.[0]?.id === imgBefore?.[0]?.id,
    { project_id: rowA?.project_id, task_no: rowA?.task_no, created_atEqual: rowA?.created_at === A.created_at,
      created_by: rowA?.created_by, descEqual: rowA?.description === A.description, handle: rowA?.handle_result,
      priority: rowA?.priority, imgAfterCount, imgSameId: imgAfter?.[0]?.id === imgBefore?.[0]?.id });

  // 正向②：结转任务乙（最后一条待办）→ 源项目无遗留待办，可沉淀为历史资产
  const rB = await raw('/api/history/carryover', { method: 'POST', body: JSON.stringify({ taskId: B.id, projectId: P2.id }) });
  const p1RemainingTodo = (await api(`/api/tasks?projectId=${P1.id}&archived=0`)).filter((t) => t.status === 'todo');
  const transferP1 = await raw('/api/history/transfer', { method: 'POST', body: JSON.stringify({ projectId: P1.id }) });
  say('T09268-06 结转最后一条待办：sourceRemaining=0/sourceCleared=true，源项目无遗留后可平滑沉淀为历史资产',
    rB.status === 200 && rB.data?.sourceRemaining === 0 && rB.data?.sourceCleared === true
    && p1RemainingTodo.length === 0 && transferP1.status === 200 && transferP1.data?.ok === true,
    { res: rB.data, p1RemainingTodo: p1RemainingTodo.length, transferP1: transferP1.status, transferData: transferP1.data });

  /* ================= B. 真实 Chrome UI 闭环 ================= */
  // UI 阶段重新准备活跃项目（项目甲已被沉淀）——新建两组活跃项目保证 UI 演示与 API 夹具互不干扰
  const U1 = await post('/api/projects', { name: 'UI结转源项目', description: 'T09268 UI 源' });
  const U2 = await post('/api/projects', { name: 'UI结转目标项目', description: 'T09268 UI 目标' });
  const U3 = await post('/api/projects', { name: 'UI历史资产项目', description: 'T09268 UI 历史目标' });
  await post('/api/history/transfer', { projectId: U3.id });
  const UA = await post('/api/tasks', { projectId: U1.id, title: 'UI遗留任务甲', description: 'UI 遗留问题甲描述', priority: 'high', status: 'todo' });
  const UB = await post('/api/tasks', { projectId: U1.id, title: 'UI遗留任务乙', description: 'UI 遗留问题乙描述', priority: 'normal', status: 'todo' });

  chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${join(OUT, `profile-${RUN_ID}`)}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1440,1000', '--disable-features=Translate', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let chromeTail = '';
  chrome.stderr.on('data', (d) => { chromeTail = (chromeTail + String(d)).slice(-500); });
  chrome.stdout.on('data', (d) => { chromeTail = (chromeTail + String(d)).slice(-500); });
  let targets = null;
  for (let i = 0; i < 120 && !targets; i += 1) {
    await sleep(500);
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) targets = await res.json();
    } catch { /* 尚未就绪 */ }
  }
  if (!targets) throw new Error(`Chrome 20s 内未开放调试端口 ${CDP_PORT}：${chromeTail}`);
  const target = targets.find((x) => x.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('CDP 连接失败')); });

  let seq = 0;
  const waits = new Map();
  const runtimeErrors = [];
  ws.onmessage = (message) => {
    const msg = JSON.parse(String(message.data));
    if (msg.id !== undefined && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') runtimeErrors.push(String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || '').slice(0, 300));
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq;
    const timer = setTimeout(() => { if (waits.delete(id)) resolve({ __err: `CDP ${method} 超时` }); }, 20_000);
    waits.set(id, (msg) => { clearTimeout(timer); resolve(msg.error ? { __err: msg.error.message } : msg.result); });
    try { ws.send(JSON.stringify({ id, method, params })); } catch (e) { clearTimeout(timer); waits.delete(id); resolve({ __err: String(e) }); }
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
      await sleep(150);
    }
    return null;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (!r?.data) return null;
    const buf = Buffer.from(r.data, 'base64');
    writeFileSync(join(OUT, name), buf);
    return { bytes: buf.length, size: pngSize(buf) };
  };
  const key = async (k, code, vk) => {
    const functional = !/^.$/.test(k);
    const base = { key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(functional ? {} : { text: k }) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `localStorage.setItem('tasks.activeProject', ${JSON.stringify(JSON.stringify(U1.id))});
for (const k of ['tasks','aitools','prompts','req','report','history','queue','exec-sessions','settings','plan']) localStorage.setItem('mtask.guide.seen.' + k, '1');
localStorage.setItem('mtask.projectGuide.seen', '1');`,
  });
  await send('Page.navigate', { url: `${BASE}/` });
  const shellReady = await until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  await sleep(400);
  await evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'tasks' } })); return true; })()`);
  const pageReady = await until(`document.querySelectorAll('li.task-item').length >= 2`, 25_000);
  const rowTitles = await evl(`[...document.querySelectorAll('li.task-item')].map((li) => li.innerText.slice(0, 120))`);
  say('T09268-07 生产构建任务页加载成功并渲染 UI 夹具任务行', Boolean(pageReady), { rows: rowTitles.value });

  const openTaskMenu = async (title) => {
    const r = await evl(`(() => {
      const li = [...document.querySelectorAll('li.task-item')].find((x) => x.innerText.includes(${JSON.stringify(title)}));
      if (!li) return 'no-row';
      const btn = li.querySelector('[data-t05712="more-trigger"]');
      if (!btn) return 'no-trigger';
      btn.click();
      return 'clicked';
    })()`);
    if (r.value !== 'clicked') return { ok: false, detail: r.value ?? r.__err };
    const opened = await until(`Boolean(document.querySelector('[data-t05712="more-menu"]'))`, 5000);
    return { ok: Boolean(opened) };
  };
  const clickMoreItem = (keyName) => evl(`(() => {
    const el = document.querySelector('[data-t05712="item-' + ${JSON.stringify(keyName)} + '"]');
    if (!el) return 'missing';
    if (el.disabled) return 'disabled';
    el.click();
    return 'clicked';
  })()`);
  const setSearch = (text) => evl(`(() => {
    const inp = document.querySelector('[data-t09268="carryover-search"]');
    if (!inp) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(inp, ${JSON.stringify(text)});
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const noticeText = async () => (await evl(`(() => { const n = document.querySelector('[data-t03214="notice"]'); return n ? n.textContent : ''; })()`)).value || '';

  // 打开任务甲「更多操作」，检查「任务结转」项与周边项目样式一致
  const menu1 = await openTaskMenu('UI遗留任务甲');
  const itemInfo = (await evl(`(() => {
    const item = document.querySelector('[data-t09268="more-carryover"]');
    const reuse = document.querySelector('[data-t05712="item-reuse"]');
    if (!item) return { has: false };
    const st = (b) => { const s = getComputedStyle(b); return { fontSize: s.fontSize, padding: s.padding, minHeight: s.minHeight, borderRadius: s.borderRadius, width: s.width, display: s.display, borderStyle: s.borderStyle, fontFamily: s.fontFamily, fontWeight: s.fontWeight }; };
    return {
      has: true, role: item.getAttribute('role'), label: item.innerText.trim(), title: item.getAttribute('title') || '',
      aria: item.getAttribute('aria-label') || '', itemDisabled: item.disabled,
      style: st(item), reuseStyle: reuse ? st(reuse) : null,
    };
  })()`)).value || {};
  say('T09268-08 「更多操作」菜单出现「任务结转」项，位于 TaskMoreMenu 统一样式中且对未完成遗留任务可用',
    menu1.ok && itemInfo.has && itemInfo.role === 'menuitem' && itemInfo.label.includes('任务结转')
    && itemInfo.title.includes('保留编号、创建时间、描述与附件') && itemInfo.aria.includes('UI遗留任务甲') && itemInfo.itemDisabled === false,
    { menu1, itemInfo });
  say('T09268-09 「任务结转」按钮计算样式与同菜单「复用此任务」一致（字体/内边距/行高/圆角/宽度/边框同源）',
    Boolean(itemInfo.reuseStyle) && JSON.stringify(itemInfo.style) === JSON.stringify(itemInfo.reuseStyle),
    { carry: itemInfo.style, reuse: itemInfo.reuseStyle });

  const clickCarry = await clickMoreItem('carryover');
  const dialogOpened = await until(`Boolean(document.querySelector('[data-t09268="carryover-dialog"]'))`, 5000);
  const dialogInfo = (await evl(`(() => {
    const d = document.querySelector('[data-t09268="carryover-dialog"]');
    if (!d) return { open: false };
    const opts = [...d.querySelectorAll('[role="option"]')].map((b) => ({ id: b.getAttribute('data-t09268'), text: b.innerText.trim(), selected: b.getAttribute('aria-selected') }));
    return {
      open: true, text: d.innerText.slice(0, 400), options: opts,
      hasSrc: !!d.querySelector('[data-t09268="carryover-target-${U1.id}"]'),
      hasTarget: !!d.querySelector('[data-t09268="carryover-target-${U2.id}"]'),
      hasHistory: !!d.querySelector('[data-t09268="carryover-target-${U3.id}"]'),
      submitDisabled: d.querySelector('[data-t09268="carryover-submit"]')?.disabled,
    };
  })()`)).value || {};
  const optionTexts = (dialogInfo.options || []).map((o) => o.text);
  say('T09268-10 点击「任务结转」弹出目标项目选择器：展示任务/源项目信息，候选仅列其他现行项目（排除本项目和历史资产项目）',
    clickCarry.value === 'clicked' && Boolean(dialogOpened) && dialogInfo.open
    && dialogInfo.text.includes('任务结转') && dialogInfo.text.includes('UI遗留任务甲') && dialogInfo.text.includes('UI结转源项目')
    && dialogInfo.hasSrc === false && dialogInfo.hasTarget === true && dialogInfo.hasHistory === false
    && optionTexts.includes('UI结转目标项目') && !optionTexts.includes('UI结转源项目') && !optionTexts.includes('UI历史资产项目')
    && !dialogInfo.options.some((o) => String(o.id).includes(U1.id) || String(o.id).includes(U3.id))
    && dialogInfo.submitDisabled === true,
    { clickCarry: clickCarry.value, dialogOpened: Boolean(dialogOpened), dialogInfo });
  await shot('01-carryover-dialog.png');

  // 搜索过滤：无匹配 → 提示无匹配；搜索目标名 → 恢复候选
  await setSearch('不存在的项目ZZZ');
  await sleep(200);
  const noMatch = (await evl(`(() => { const d = document.querySelector('[data-t09268="carryover-dialog"]'); return { options: d.querySelectorAll('[role="option"]').length, text: d.innerText }; })()`)).value || {};
  await setSearch('UI结转目标');
  await sleep(200);
  const matched = (await evl(`(() => { const d = document.querySelector('[data-t09268="carryover-dialog"]'); return { options: d.querySelectorAll('[role="option"]').length, hasTarget: !!d.querySelector('[data-t09268="carryover-target-${U2.id}"]') }; })()`)).value || {};
  say('T09268-11 目标项目选择器支持搜索过滤（无匹配提示 / 关键字命中目标项目）',
    noMatch.options === 0 && String(noMatch.text).includes('无匹配项目') && matched.options === 1 && matched.hasTarget === true,
    { noMatch: { options: noMatch.options, hasText: String(noMatch.text).includes('无匹配项目') }, matched });

  // 选择目标项目 → 确认结转
  await evl(`(() => { const b = document.querySelector('[data-t09268="carryover-target-${U2.id}"]'); if (b) b.click(); return Boolean(b); })()`);
  await sleep(150);
  const selectedInfo = (await evl(`(() => {
    const d = document.querySelector('[data-t09268="carryover-dialog"]');
    const btn = d.querySelector('[data-t09268="carryover-target-${U2.id}"]');
    const submit = d.querySelector('[data-t09268="carryover-submit"]');
    return { selected: btn?.getAttribute('aria-selected'), submitDisabled: submit?.disabled };
  })()`)).value || {};
  await evl(`(() => { const b = document.querySelector('[data-t09268="carryover-submit"]'); if (b) b.click(); return Boolean(b); })()`);
  let firstNotice = '';
  const firstDone = await (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      if (!(await evl(`Boolean(document.querySelector('[data-t09268="carryover-dialog"]'))`)).value) {
        firstNotice = await noticeText();
        if (firstNotice.includes('已结转')) return true;
      }
      await sleep(100);
    }
    return false;
  })();
  const firstToast = firstNotice;
  const rowAStill = await until(`![...document.querySelectorAll('li.task-item')].some((x) => x.innerText.includes('UI遗留任务甲'))`, 8000);
  const rowBStill = (await evl(`[...document.querySelectorAll('li.task-item')].some((x) => x.innerText.includes('UI遗留任务乙'))`)).value === true;
  say('T09268-12 选择目标项目并确认结转：弹窗关闭、提示已结转至目标项目、源项目列表移除该任务并保留另一条待办',
    selectedInfo.selected === 'true' && selectedInfo.submitDisabled === false && firstDone
    && firstToast.includes('已结转「UI遗留任务甲」至「UI结转目标项目」') && !firstToast.includes('源项目已无遗留待办')
    && Boolean(rowAStill) && rowBStill,
    { selectedInfo, firstDone, firstToast, rowAStill: Boolean(rowAStill), rowBStill });

  // 结转最后一条待办 → 提示源项目已无遗留待办，可前往设置→历史版本沉淀
  const menu2 = await openTaskMenu('UI遗留任务乙');
  await clickMoreItem('carryover');
  await until(`Boolean(document.querySelector('[data-t09268="carryover-dialog"]'))`, 5000);
  await evl(`(() => { const b = document.querySelector('[data-t09268="carryover-target-${U2.id}"]'); if (b) b.click(); return Boolean(b); })()`);
  await sleep(120);
  await evl(`(() => { const b = document.querySelector('[data-t09268="carryover-submit"]'); if (b) b.click(); return Boolean(b); })()`);
  let secondNotice = '';
  const secondDone = await (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      if (!(await evl(`Boolean(document.querySelector('[data-t09268="carryover-dialog"]'))`)).value) {
        secondNotice = await noticeText();
        if (secondNotice.includes('已结转') || secondNotice.includes('历史版本')) return true;
      }
      await sleep(100);
    }
    return false;
  })();
  const sourceEmpty = await until(`document.querySelectorAll('li.task-item').length === 0`, 8000);
  say('T09268-13 结转源项目最后一条遗留任务：提示源项目已无遗留待办、可前往「设置 → 历史版本」沉淀为历史资产',
    menu2.ok && secondDone && secondNotice.includes('已结转「UI遗留任务乙」至「UI结转目标项目」')
    && secondNotice.includes('源项目已无遗留待办') && secondNotice.includes('设置 → 历史版本') && Boolean(sourceEmpty),
    { menu2, secondDone, secondNotice, sourceEmpty: Boolean(sourceEmpty) });
  await shot('02-source-cleared.png');

  // 切换到目标项目（顶栏项目切换器），目标项目出现结转任务
  await evl(`(() => { const b = document.querySelector('.mt-project-switcher-button'); if (b) b.click(); return Boolean(b); })()`);
  await until(`Boolean(document.querySelector('.mt-project-menu'))`, 5000);
  await sleep(150);
  const sw = await evl(`(() => {
    const opts = [...document.querySelectorAll('.mt-project-option')];
    const hit = opts.find((o) => (o.querySelector('.mt-project-option-name')?.textContent || '').trim() === ${JSON.stringify('UI结转目标项目')});
    if (!hit) return { ok: false, names: opts.map((o) => (o.querySelector('.mt-project-option-name')?.textContent || '').trim()) };
    hit.click();
    return { ok: true };
  })()`);
  const targetRows = await until(`(() => {
    const lis = [...document.querySelectorAll('li.task-item')];
    const txt = lis.map((x) => x.innerText).join('\\n');
    return txt.includes('UI遗留任务甲') && txt.includes('UI遗留任务乙') ? lis.length : 0;
  })()`, 12_000);
  const targetUi = await evl(`(() => ({
    switcher: (document.querySelector('.mt-project-switcher-label')?.textContent || '').trim(),
    rows: [...document.querySelectorAll('li.task-item')].map((x) => x.innerText.slice(0, 160)),
  }))()`);
  say('T09268-14 切换至目标项目：结转的两条遗留任务均在目标项目任务列表可检索管理',
    sw.value?.ok === true && Boolean(targetRows) && targetUi.value?.switcher === 'UI结转目标项目'
    && targetUi.value?.rows?.some((t) => t.includes('UI遗留任务甲')) && targetUi.value?.rows?.some((t) => t.includes('UI遗留任务乙')),
    { sw: sw.value, targetRows, targetUi: targetUi.value });
  await shot('03-target-project.png');
  const ledger = await api(`/api/tasks?projectId=${U2.id}&archived=0`);
  say('T09268-15 目标项目 API 侧数据核对：两条任务归属目标项目且主键/编号不重复',
    ledger.length === 2 && ledger.some((t) => t.id === UA.id && t.task_no === UA.task_no) && ledger.some((t) => t.id === UB.id && t.task_no === UB.task_no),
    { ledger: ledger.map((t) => ({ id: t.id, no: t.task_no, title: t.title })) });
  say('T09268-16 全程无未捕获运行时异常', runtimeErrors.length === 0, { runtimeErrors });
} catch (error) {
  say('T09268-EXCEPTION 执行异常', false, { message: error instanceof Error ? error.message : String(error) });
} finally {
  try { ws?.close(); } catch { /* 忽略 */ }
  if (chrome?.pid) killTree(chrome.pid);
  killTree(server.pid);
}

const pass = checks.filter((c) => c.ok).length;
const fail = checks.length - pass;
console.log(`T09268 隔离实测门：PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);