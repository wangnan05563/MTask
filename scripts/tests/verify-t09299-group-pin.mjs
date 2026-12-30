/**
 * T09299 实测门：提示词 / 通用需求两页「当前分组」下拉选择器在分组名称（Label）前内置统一置顶按钮。
 *
 * 覆盖：
 *  A. 接口契约：prompt_categories / req_categories 新增 pinned 列；PATCH { pinned } 置顶/取消置顶；
 *     GET 列表置顶分组排最前；非法入参 400；仅 name 的旧 PATCH（重命名）兼容。
 *  B. UI：置顶按钮位于分组名称（select）之前、同一外框内、不重叠不挤占点击区；
 *     与列表行 PinToggle 的样式/尺寸/动画/文案逐项一致；
 *     点击时 PATCH 期间按钮 disabled + aria-busy 防连点；成功后置顶分组排到选项最前、图标/配色翻转；
 *     再次点击取消置顶恢复原序；切到「★ 全部收藏」不渲染置顶按钮；需求页同样生效。
 *
 * 隔离运行：临时后端（默认 39938）+ 临时数据目录 + 全新分类；生产库全程不触碰。
 * 用法：node scripts/tests/verify-t09299-group-pin.mjs
 * 前置：npm run build:server && npm run build:web
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const OUT = process.env.T09299_OUT || 'C:/pyfix_tmp/t09299-group-pin';
const DIST = process.env.T09299_DIST || join(ROOT, 'web', 'dist');
const PORT = Number(process.env.T09299_PORT || 39938);
const BASE = `http://127.0.0.1:${PORT}`;
const CDP_PORT = Number(process.env.T09299_CDP_PORT || 9344);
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
  const line = `[${item.ok ? 'PASS' : 'FAIL'}] ${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 1400)}`}`;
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
const apiStatus = async (path, init = {}) => {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers || {}) } });
  const text = await res.text();
  return { status: res.status, text };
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

let chrome = null;
let ws = null;
let promptB = '';
let promptA = '';
let promptC = '';
let promptRowId = '';
let reqA = '';
let reqB = '';
let reqC = '';

try {
  const booted = await (async () => {
    for (let i = 0; i < 120; i += 1) {
      try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch { /* 还没起 */ }
      await sleep(1000);
    }
    return false;
  })();
  say('T09299-00 隔离后端就绪（生产库未被触碰）', booted, { port: PORT, dist: DIST, log: serverLog });
  if (!booted) throw new Error('后端未启动');

  /* ============================================================
   * A. 接口契约
   * ============================================================ */
  const pA = await api('/api/prompt-categories', { method: 'POST', body: JSON.stringify({ name: '提示词分组甲' }) });
  const pB = await api('/api/prompt-categories', { method: 'POST', body: JSON.stringify({ name: '提示词分组乙' }) });
  const pC = await api('/api/prompt-categories', { method: 'POST', body: JSON.stringify({ name: '提示词分组丙' }) });
  promptA = pA.id; promptB = pB.id; promptC = pC.id;
  const rA = await api('/api/req-categories', { method: 'POST', body: JSON.stringify({ name: '需求分组甲' }) });
  const rB = await api('/api/req-categories', { method: 'POST', body: JSON.stringify({ name: '需求分组乙' }) });
  const rC = await api('/api/req-categories', { method: 'POST', body: JSON.stringify({ name: '需求分组丙' }) });
  reqA = rA.id; reqB = rB.id; reqC = rC.id;
  say('T09299-A-01 夹具：提示词分类 3 个 + 通用需求分类 3 个', Boolean(promptA && promptB && promptC && reqA && reqB && reqC));

  // 服务端会预置内置提示词分类（通用提示词/编程开发/…），因此排序断言只比较本次新建的三个分组
  const pickThree = (list) => list.map((c) => c.id).filter((id) => [promptA, promptB, promptC].includes(id));
  const p0 = await api('/api/prompt-categories');
  say('T09299-A-02 新建分类默认 pinned=0，初始相对顺序按创建时间（甲→乙→丙）',
    pickThree(p0).join(',') === [promptA, promptB, promptC].join(',') && p0.every((c) => Number(c.pinned) === 0),
    p0.map((c) => [c.name, c.pinned]));

  const pPatch = await api(`/api/prompt-categories/${promptC}`, { method: 'PATCH', body: JSON.stringify({ pinned: true }) });
  const p1 = await api('/api/prompt-categories');
  say('T09299-A-03 PATCH /prompt-categories/:id {pinned:true} 生效：pinned 翻转且置顶分组排最前（内置分类之前）',
    Number(pPatch.pinned) === 1 && p1[0]?.id === promptC && Number(p1[0]?.pinned) === 1 && pickThree(p1.slice(1)).join(',') === [promptA, promptB].join(','),
    { patched: pPatch.pinned, order: p1.map((c) => [c.name, c.pinned]) });

  await api(`/api/prompt-categories/${promptC}`, { method: 'PATCH', body: JSON.stringify({ pinned: false }) });
  const p2 = await api('/api/prompt-categories');
  say('T09299-A-04 取消置顶后恢复原相对顺序（甲→乙→丙）',
    pickThree(p2).join(',') === [promptA, promptB, promptC].join(',') && Number(p2[0].pinned) === 0,
    p2.map((c) => [c.name, c.pinned]));

  const pEmpty = await apiStatus(`/api/prompt-categories/${promptA}`, { method: 'PATCH', body: JSON.stringify({}) });
  say('T09299-A-05 PATCH /prompt-categories/:id 无更新字段仍返回 400', pEmpty.status === 400, pEmpty);

  const rPatch = await api(`/api/req-categories/${reqB}`, { method: 'PATCH', body: JSON.stringify({ pinned: true }) });
  const r1 = await api('/api/req-categories');
  say('T09299-A-06 PATCH /req-categories/:id {pinned:true} 生效：置顶分组排最前且保留计数',
    Number(rPatch.pinned) === 1 && r1[0]?.id === reqB && r1[0]?.reqCount === 0 && r1.slice(1).map((c) => c.id).join(',') === [reqA, reqC].join(','),
    { patched: rPatch.pinned, order: r1.map((c) => [c.name, c.pinned]) });

  const rRename = await api(`/api/req-categories/${reqB}`, { method: 'PATCH', body: JSON.stringify({ name: '需求分组乙改' }) });
  say('T09299-A-07 PATCH /req-categories/:id 仅 name 仍可重命名（兼容旧调用），置顶位保持不变',
    rRename.name === '需求分组乙改' && Number(rRename.pinned) === 1, { name: rRename.name, pinned: rRename.pinned });
  await api(`/api/req-categories/${reqB}`, { method: 'PATCH', body: JSON.stringify({ name: '需求分组乙' }) });

  const rBad = await apiStatus(`/api/req-categories/${reqA}`, { method: 'PATCH', body: JSON.stringify({ pinned: 'yes' }) });
  const rNone = await apiStatus(`/api/req-categories/${reqA}`, { method: 'PATCH', body: JSON.stringify({}) });
  say('T09299-A-08 PATCH /req-categories/:id 非法 pinned / 无字段均返回 400', rBad.status === 400 && rNone.status === 400, { bad: rBad.status, none: rNone.status });

  const rUnpin = await api(`/api/req-categories/${reqB}`, { method: 'PATCH', body: JSON.stringify({ pinned: false }) });
  const r2 = await api('/api/req-categories');
  const rNotFound = await apiStatus('/api/req-categories/not-exist-id', { method: 'PATCH', body: JSON.stringify({ pinned: true }) });
  say('T09299-A-09 取消置顶恢复原序；不存在的分类返回 404',
    Number(rUnpin.pinned) === 0 && r2.map((c) => c.id).join(',') === [reqA, reqB, reqC].join(',') && rNotFound.status === 404,
    { order: r2.map((c) => c.name), notFound: rNotFound.status });

  // 列表行 PinToggle 对照样本：给提示词分组乙建一条提示词
  const createdPrompt = await api('/api/prompts', { method: 'POST', body: JSON.stringify({ categoryId: promptB, title: 'T09299 对照行', content: '对照置顶按钮样式' }) });
  promptRowId = createdPrompt.id;

  /* ============================================================
   * B. UI（headless Chrome CDP）
   * ============================================================ */
  chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${join(OUT, `profile-${RUN_ID}`)}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1280,1000', '--disable-features=Translate', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let chromeTail = '';
  chrome.stderr.on('data', (d) => { chromeTail = (chromeTail + String(d)).slice(-400); });
  chrome.stdout.on('data', (d) => { chromeTail = (chromeTail + String(d)).slice(-400); });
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
  const fetchState = { pause: false, paused: [] };
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq;
    waits.set(id, (msg) => resolve(msg.error ? { __err: msg.error.message } : msg.result));
    ws.send(JSON.stringify({ id, method, params }));
  });
  ws.onmessage = (message) => {
    const msg = JSON.parse(String(message.data));
    if (msg.id !== undefined && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') runtimeErrors.push(String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || '').slice(0, 300));
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params;
      if (fetchState.pause) fetchState.paused.push({ requestId, url: request?.url || '', method: request?.method || '', postData: request?.postData || '' });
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
      await sleep(200);
    }
    return null;
  };
  const SKIP_GUIDE = `(() => {
    const guide = document.querySelector('dialog[open][aria-label*="使用向导"]');
    if (!guide) return 'none';
    const skip = [...guide.querySelectorAll('button')].find((b) => (b.innerText || '').trim() === '跳过' || (b.getAttribute('aria-label') || '') === '跳过');
    if (!skip) return 'no-skip';
    skip.click();
    return 'skipped';
  })()`;

  const selMeasure = `(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    if (!sel) return null;
    const box = sel.closest('[data-t09299="group-select-box"]');
    const pinWrap = box ? box.querySelector('[data-t09299="group-pin"]') : null;
    const pin = pinWrap ? pinWrap.querySelector('button') : null;
    const sr = sel.getBoundingClientRect();
    const pr = pin ? pin.getBoundingClientRect() : null;
    const br = box ? box.getBoundingClientRect() : null;
    const bcs = box ? getComputedStyle(box) : null;
    return {
      value: sel.value,
      options: [...sel.options].map((o) => ({ v: o.value, t: (o.textContent || '').trim() })),
      busy: sel.getAttribute('aria-busy'),
      wrapped: Boolean(sel.closest('.mt-tooltip')) && sel.closest('.mt-tooltip').getAttribute('data-placement') === 'bottom',
      titleAttr: sel.getAttribute('title'),
      hasPin: Boolean(pin),
      pinBeforeSelect: Boolean(pinWrap && (pinWrap.compareDocumentPosition(sel) & Node.DOCUMENT_POSITION_FOLLOWING)),
      pinRect: pr ? { left: Math.round(pr.left), right: Math.round(pr.right), top: Math.round(pr.top), bottom: Math.round(pr.bottom), w: Math.round(pr.width), h: Math.round(pr.height) } : null,
      selRect: { left: Math.round(sr.left), right: Math.round(sr.right), top: Math.round(sr.top), bottom: Math.round(sr.bottom), w: Math.round(sr.width), h: Math.round(sr.height) },
      boxRect: br ? { left: Math.round(br.left), right: Math.round(br.right), top: Math.round(br.top), bottom: Math.round(br.bottom) } : null,
      boxBorder: bcs ? bcs.borderTopWidth + ' ' + bcs.borderTopStyle + ' ' + bcs.borderTopColor : null,
      boxRadius: bcs ? bcs.borderTopLeftRadius : null,
      pinLabel: pin ? (pin.getAttribute('aria-label') || '') : null,
      pinTitle: pin ? (pin.getAttribute('title') || '') : null,
      pinDisabled: pin ? Boolean(pin.disabled) : null,
      pinBusyAttr: pin ? pin.getAttribute('aria-busy') : null,
      pinSvgFill: pin && pin.querySelector('svg') ? pin.querySelector('svg').getAttribute('fill') : null,
      pinColor: pin ? getComputedStyle(pin).color : null,
    };
  })()`;
  const pinSnapshot = (expr) => `(() => {
    const pin = ${expr};
    if (!pin) return null;
    const cs = getComputedStyle(pin);
    const svg = pin.querySelector('svg');
    const sr = svg ? svg.getBoundingClientRect() : null;
    return {
      padding: cs.padding,
      border: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor,
      radius: cs.borderTopLeftRadius,
      fontSize: cs.fontSize,
      bg: cs.backgroundColor,
      color: cs.color,
      cursor: cs.cursor,
      animationName: cs.animationName,
      animationDuration: cs.animationDuration,
      svgW: sr ? Math.round(sr.width) : null,
      svgH: sr ? Math.round(sr.height) : null,
      svgFill: svg ? svg.getAttribute('fill') : null,
      label: pin.getAttribute('aria-label'),
      title: pin.getAttribute('title'),
    };
  })()`;
  const GROUP_PIN = `document.querySelector('[data-t09299="group-pin"] button')`;
  const ROW_PIN = `[...document.querySelectorAll('.arena-row button')].find((b) => /置顶|取消置顶/.test(b.getAttribute('aria-label') || ''))`;
  const setSelectValue = (value) => `(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    if (!sel) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, ${JSON.stringify(value)});
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `${BASE}/` });
  const appReady = await until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  say('T09299-B-00 生产构建加载成功', Boolean(appReady));
  await evl(`(() => { localStorage.setItem('mtask.guide.seen.prompts', '1'); localStorage.setItem('mtask.guide.seen.req', '1'); localStorage.setItem('mtask.guide.seen.tasks', '1'); return true; })()`);

  /* ---------- 提示词页 ---------- */
  await evl(`(() => {
    sessionStorage.setItem('prompts.activeCat', JSON.stringify(${JSON.stringify(promptB)}));
    window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'prompts' } }));
    return true;
  })()`);
  const pSelShown = await until(`Boolean(document.querySelector('[data-t09233="group-select"]'))`, 20_000);
  await sleep(400);
  await evl(SKIP_GUIDE);
  const pLoaded = await until(`(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    if (!sel || sel.value !== ${JSON.stringify(promptB)}) return false;
    const vals = [...sel.options].map((o) => o.value);
    const mine = [${JSON.stringify(promptA)}, ${JSON.stringify(promptB)}, ${JSON.stringify(promptC)}];
    return vals.includes('__fav__') && mine.every((id) => vals.includes(id)) && Boolean(document.querySelector('[data-t09299="group-pin"] button'));
  })()`, 15_000);
  const pm = (await evl(selMeasure)).value || {};
  say('T09299-P-01 提示词页「当前分组」选择器已加载且渲染置顶按钮（原生 select / T09233 Tooltip 口径保留）',
    Boolean(pSelShown) && Boolean(pLoaded) && pm.hasPin === true && pm.wrapped === true && pm.titleAttr === null && pm.busy === null,
    { value: pm.value, hasPin: pm.hasPin, wrapped: pm.wrapped, titleAttr: pm.titleAttr, busy: pm.busy });

  const layoutOk = pm.hasPin && pm.pinBeforeSelect === true
    && pm.pinRect.right <= pm.selRect.left + 1.5
    && pm.pinRect.left >= pm.boxRect.left && pm.pinRect.bottom <= pm.boxRect.bottom && pm.pinRect.top >= pm.boxRect.top
    && pm.selRect.left >= pm.boxRect.left && pm.selRect.right <= pm.boxRect.right + 1.5
    && (pm.pinRect.top + pm.pinRect.bottom) / 2 >= pm.selRect.top && (pm.pinRect.top + pm.pinRect.bottom) / 2 <= pm.selRect.bottom
    && pm.boxBorder === '1px solid' + pm.boxBorder.slice(9) && /^1px solid /.test(pm.boxBorder) && pm.boxRadius === '6px'
    && pm.selRect.w >= 180;
  say('T09299-P-02 置顶按钮位于分组名称（select）之前、同一外框内、与 select 不重叠且不挤占其点击区',
    layoutOk, { pin: pm.pinRect, sel: pm.selRect, box: pm.boxRect, border: pm.boxBorder, radius: pm.boxRadius });

  const rowPinReady = await until(`Boolean(${ROW_PIN})`, 10_000);
  const gSnap = (await evl(pinSnapshot(GROUP_PIN))).value || {};
  const rSnap = (await evl(pinSnapshot(ROW_PIN))).value || {};
  const sameStyle = Boolean(rowPinReady) && gSnap.padding === rSnap.padding && gSnap.border === rSnap.border && gSnap.radius === rSnap.radius
    && gSnap.fontSize === rSnap.fontSize && gSnap.bg === rSnap.bg && gSnap.color === rSnap.color && gSnap.cursor === rSnap.cursor
    && gSnap.animationName === rSnap.animationName && gSnap.animationDuration === rSnap.animationDuration
    && gSnap.svgW === rSnap.svgW && gSnap.svgH === rSnap.svgH && gSnap.svgFill === rSnap.svgFill
    && gSnap.label === rSnap.label && gSnap.title === rSnap.title;
  say('T09299-P-03 置顶按钮与列表行既有 PinToggle 完全一致（内边距/边框/圆角/字号/底色/文字色/动画曲线/图标尺寸/文案）',
    sameStyle && gSnap.animationName === 'pin-pop' && gSnap.svgW === 13 && gSnap.svgH === 13, { group: gSnap, row: rSnap });

  /* 点击置顶：拦住 PATCH 观测 loading 防连点 */
  fetchState.pause = true;
  fetchState.paused = [];
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/prompt-categories/*', requestStage: 'Request' }] });
  await evl(`(() => { ${GROUP_PIN}.click(); return true; })()`);
  await until(`(${GROUP_PIN}.disabled === true)`, 5_000);
  await sleep(200);
  const inflight = (await evl(selMeasure)).value || {};
  const patchReqs = fetchState.paused.filter((x) => x.method === 'PATCH');
  // 连点测试：请求未返回期间再次点击，不应再发出第二个 PATCH
  await evl(`(() => { ${GROUP_PIN}.click(); ${GROUP_PIN}.click(); return true; })()`);
  await sleep(400);
  const patchReqsAfterRepeat = fetchState.paused.filter((x) => x.method === 'PATCH');
  say('T09299-P-04 点击置顶发出 PATCH /prompt-categories/:id {pinned:true}；请求中按钮 disabled + aria-busy 且连点不重复请求',
    patchReqs.length === 1 && patchReqs[0].url.endsWith(`/api/prompt-categories/${promptB}`) && patchReqs[0].postData === '{"pinned":true}'
      && patchReqsAfterRepeat.length === 1 && inflight.pinDisabled === true && inflight.pinBusyAttr === 'true',
    { patch: patchReqs.map((x) => ({ url: x.url, postData: x.postData })), repeatCount: patchReqsAfterRepeat.length, inflightDisabled: inflight.pinDisabled, inflightBusy: inflight.pinBusyAttr });

  fetchState.pause = false;
  for (const item of fetchState.paused.splice(0)) await send('Fetch.continueRequest', { requestId: item.requestId });
  const pPinned = await until(`(() => {
    const m = ${selMeasure};
    return m && m.pinLabel && m.pinLabel.startsWith('取消置顶') && m.options[1] && m.options[1].v === ${JSON.stringify(promptB)} ? true : null;
  })()`, 10_000);
  await send('Fetch.disable');
  await sleep(300);
  const pa = (await evl(selMeasure)).value || {};
  say('T09299-P-05 置顶成功：置顶分组升到选项首位（紧随「★ 全部收藏」），按钮高亮为已置顶态（金色实心 Pin）',
    Boolean(pPinned) && pa.options[0]?.v === '__fav__' && pa.options[1]?.v === promptB && pa.pinLabel?.startsWith('取消置顶')
      && pa.pinSvgFill === 'currentColor' && pa.pinColor !== gSnap.color && pa.pinDisabled === false,
    { order: pa.options.map((o) => o.v), pinLabel: pa.pinLabel, pinSvgFill: pa.pinSvgFill, colorBefore: gSnap.color, colorAfter: pa.pinColor });
  const noticeShown = await until(`document.body.innerText.includes('已置顶分组')`, 3_000);
  say('T09299-P-06 置顶成功给出可见反馈文案（NoticeToast「已置顶分组」）', Boolean(noticeShown));

  /* 再次点击取消置顶（不拦请求） */
  await evl(`(() => { ${GROUP_PIN}.click(); return true; })()`);
  const pUnpinned = await until(`(() => {
    const m = ${selMeasure};
    const mine = [${JSON.stringify(promptA)}, ${JSON.stringify(promptB)}, ${JSON.stringify(promptC)}];
    const rel = (m ? m.options : []).filter((o) => mine.includes(o.v)).map((o) => o.v).join(',');
    return m && m.pinDisabled === false && m.pinLabel && m.pinLabel.startsWith('置顶：')
      && rel === mine.join(',') ? true : null;
  })()`, 10_000);
  const pu = (await evl(selMeasure)).value || {};
  say('T09299-P-07 再次点击取消置顶：恢复原顺序（甲→乙→丙），按钮恢复未置顶灰态',
    Boolean(pUnpinned) && pu.pinSvgFill === 'none' && pu.pinColor === gSnap.color && pu.pinDisabled === false,
    { order: pu.options.map((o) => o.v), pinLabel: pu.pinLabel, pinSvgFill: pu.pinSvgFill, color: pu.pinColor });

  /* 切到「★ 全部收藏」：无分组可置顶 → 不渲染置顶按钮 */
  await evl(setSelectValue('__fav__'));
  const favOk = await until(`(() => {
    const m = ${selMeasure};
    return m && m.value === '__fav__' && m.hasPin === false ? true : null;
  })()`, 5_000);
  const pf = (await evl(selMeasure)).value || {};
  say('T09299-P-08 切换到「★ 全部收藏」时不渲染置顶按钮，选择器仍可正常切换',
    Boolean(favOk) && pf.hasPin === false && pf.value === '__fav__' && pf.selRect.w >= 180, { value: pf.value, hasPin: pf.hasPin, selW: pf.selRect.w });
  await evl(setSelectValue(promptB));
  await until(`(() => { const m = ${selMeasure}; return Boolean(m && m.hasPin); })()`, 5_000);
  await sleep(300);

  /* ---------- 通用需求页 ---------- */
  await evl(`(() => {
    sessionStorage.setItem('req.activeCat', JSON.stringify(${JSON.stringify(reqB)}));
    window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'req' } }));
    return true;
  })()`);
  const rLoaded = await until(`(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    return Boolean(sel && sel.value === ${JSON.stringify(reqB)} && document.querySelector('[data-t09299="group-pin"] button'));
  })()`, 15_000);
  await sleep(300);
  await evl(SKIP_GUIDE);
  const rm = (await evl(selMeasure)).value || {};
  say('T09299-R-01 需求页「当前分组」选择器同样渲染置顶按钮且位于名称之前、不重叠',
    Boolean(rLoaded) && rm.hasPin === true && rm.pinBeforeSelect === true && rm.pinRect.right <= rm.selRect.left + 1.5
      && rm.boxBorder === '1px solid' + rm.boxBorder.slice(9) && rm.boxRadius === '6px',
    { pin: rm.pinRect, sel: rm.selRect, border: rm.boxBorder });
  const rSnap0 = (await evl(pinSnapshot(GROUP_PIN))).value || {};
  say('T09299-R-02 需求页置顶按钮与提示词页/列表行同一 PinToggle（未置顶灰态，动画 pin-pop 0.35s）',
    rSnap0.animationName === 'pin-pop' && rSnap0.animationDuration === '0.35s' && rSnap0.svgW === 13 && rSnap0.color === gSnap.color
      && rSnap0.label === gSnap.label && rSnap0.title === gSnap.title,
    rSnap0);

  await evl(`(() => { ${GROUP_PIN}.click(); return true; })()`);
  const rPinned = await until(`(() => {
    const m = ${selMeasure};
    return m && m.pinLabel && m.pinLabel.startsWith('取消置顶')
      && m.options.map((o) => o.v).join(',') === ${JSON.stringify(['__fav__', reqB, reqA, reqC].join(','))} ? true : null;
  })()`, 10_000);
  const rl = await api('/api/req-categories');
  const ra = (await evl(selMeasure)).value || {};
  say('T09299-R-03 需求页点击置顶：选项置顶优先（乙→甲→丙）、按钮高亮，后端列表同样置顶优先',
    Boolean(rPinned) && ra.pinSvgFill === 'currentColor' && ra.pinColor !== rSnap0.color
      && rl.map((c) => c.id).join(',') === [reqB, reqA, reqC].join(',') && Number(rl[0].pinned) === 1,
    { uiOrder: ra.options.map((o) => o.v), apiOrder: rl.map((c) => [c.name, c.pinned]) });

  await evl(`(() => { ${GROUP_PIN}.click(); return true; })()`);
  const rUnpinnedUi = await until(`(() => {
    const m = ${selMeasure};
    return m && m.pinLabel && m.pinLabel.startsWith('置顶：')
      && m.options.map((o) => o.v).join(',') === ${JSON.stringify(['__fav__', reqA, reqB, reqC].join(','))} ? true : null;
  })()`, 10_000);
  const rl2 = await api('/api/req-categories');
  const ra2 = (await evl(selMeasure)).value || {};
  say('T09299-R-04 需求页再次点击取消置顶：恢复原序（甲→乙→丙）、按钮恢复灰态，后端同步',
    Boolean(rUnpinnedUi) && ra2.pinSvgFill === 'none' && ra2.pinColor === rSnap0.color
      && rl2.map((c) => c.id).join(',') === [reqA, reqB, reqC].join(',') && Number(rl2[1].pinned) === 0,
    { uiOrder: ra2.options.map((o) => o.v), apiOrder: rl2.map((c) => [c.name, c.pinned]), pinColor: ra2.pinColor });

  say('T09299-Z-01 页面无运行时异常', runtimeErrors.length === 0, runtimeErrors.slice(-3));
  void promptRowId;
} catch (e) {
  say('T09299-FATAL 测试异常', false, String(e?.stack || e).slice(0, 1200));
} finally {
  try { if (ws) ws.close(); } catch { /* 忽略 */ }
  try { if (chrome) killTree(chrome.pid); } catch { /* 忽略 */ }
  try { killTree(server.pid); } catch { /* 忽略 */ }
  const summary = { generatedAt: new Date().toISOString(), pass: checks.filter((x) => x.ok).length, fail: checks.filter((x) => !x.ok).length, checks };
  writeFileSync(join(OUT, 'result.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(`\n[t09299-group-pin] pass=${summary.pass} fail=${summary.fail} out=${OUT}`);
  process.exit(summary.fail ? 1 : 0);
}