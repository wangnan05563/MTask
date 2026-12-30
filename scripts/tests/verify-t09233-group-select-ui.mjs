/**
 * T09233 UI 实测门：提示词 / 需求菜单「分组选择下拉框」分组名称悬浮展示（加载前隐藏/加载后常显+悬浮提示）
 * + 顶部无标题图标按钮样式统一（tbtn-anim / 6px 7px / 1px 边框 / 6px 圆角）。
 *
 * 隔离运行：临时后端（默认 39937）+ 临时数据目录 + 全新分类；生产 :39877 全程不触碰。
 * 用法：node scripts/tests/verify-t09233-group-select-ui.mjs
 * 前置：npm run build -w mtask-web（默认读取 web/dist）。
 * 产出默认：C:/pyfix_tmp/t09233-group-select
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = join(import.meta.dirname, '..', '..');
const OUT = process.env.T09233_OUT || 'C:/pyfix_tmp/t09233-group-select';
const DIST = process.env.T09233_DIST || join(ROOT, 'web', 'dist');
const PORT = Number(process.env.T09233_PORT || 39937);
const BASE = `http://127.0.0.1:${PORT}`;
const CDP_PORT = Number(process.env.T09233_CDP_PORT || 9343);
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
  const line = `[${item.ok ? 'PASS' : 'FAIL'}] ${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 1600)}`}`;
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
const sha = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 16);

const api = async (path, init = {}) => {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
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

const PGROUP = '提示词分组甲';
const RGROUP = '需求分组乙';
let promptCatId = '';
let reqCatId = '';
let chrome = null;
let ws = null;

try {
  const booted = await (async () => {
    for (let i = 0; i < 120; i += 1) {
      try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch { /* 还没起 */ }
      await sleep(1000);
    }
    return false;
  })();
  say('T09233-00 隔离后端就绪（生产 :39877 未被触碰）', booted, { port: PORT, dist: DIST, log: serverLog });
  if (!booted) throw new Error('后端未启动');

  const pcat = await api('/api/prompt-categories', { method: 'POST', body: JSON.stringify({ name: PGROUP }) });
  const rcat = await api('/api/req-categories', { method: 'POST', body: JSON.stringify({ name: RGROUP }) });
  promptCatId = pcat.id;
  reqCatId = rcat.id;
  say('T09233-01 隔离夹具创建（提示词分类 + 通用需求分类）', Boolean(promptCatId) && Boolean(reqCatId), { promptCatId, reqCatId });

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
  ws.onmessage = (message) => {
    const msg = JSON.parse(String(message.data));
    if (msg.id !== undefined && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') runtimeErrors.push(String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || '').slice(0, 300));
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params;
      if (fetchState.pause) fetchState.paused.push({ requestId, url: request?.url || '' });
      else send('Fetch.continueRequest', { requestId });
    }
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq;
    waits.set(id, (msg) => resolve(msg.error ? { __err: msg.error.message } : msg.result));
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
      await sleep(200);
    }
    return null;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (!r?.data) return null;
    const buf = Buffer.from(r.data, 'base64');
    writeFileSync(join(OUT, name), buf);
    return { bytes: buf.length, sha: sha(buf), size: pngSize(buf) };
  };
  const moveMouse = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const pointOf = async (jsSelectorExpr) => evl(`(() => {
    const el = ${jsSelectorExpr};
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  const SKIP_GUIDE = `(() => {
    const guide = document.querySelector('dialog[open][aria-label*="使用向导"]');
    if (!guide) return 'none';
    const skip = [...guide.querySelectorAll('button')].find((b) => (b.innerText || '').trim() === '跳过' || (b.getAttribute('aria-label') || '') === '跳过');
    if (!skip) return 'no-skip';
    skip.click();
    return 'skipped';
  })()`;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('DOM.enable');
  await send('CSS.enable');
  await send('Page.navigate', { url: `${BASE}/` });
  const appReady = await until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  say('T09233-02 生产构建加载成功', Boolean(appReady));
  await evl(`(() => { localStorage.setItem('mtask.guide.seen.prompts', '1'); localStorage.setItem('mtask.guide.seen.req', '1'); localStorage.setItem('mtask.guide.seen.tasks', '1'); return true; })()`);

  /* ============================================================
   * 第一段：提示词菜单
   * ============================================================ */
  const measureSelect = `(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    if (!sel) return null;
    const tip = sel.closest('.mt-tooltip');
    const opts = [...sel.options].map((o) => ({ v: o.value, t: (o.textContent || '').trim(), d: o.disabled, pending: o.getAttribute('data-t09233') === 'group-name-pending' }));
    return {
      busy: sel.getAttribute('aria-busy'),
      titleAttr: sel.getAttribute('title'),
      wrapped: Boolean(tip) && tip.classList.contains('mt-tooltip') && tip.getAttribute('data-placement') === 'bottom',
      ariaLabel: sel.getAttribute('aria-label'),
      value: sel.value,
      selectedText: (sel.selectedOptions[0]?.textContent || '').trim(),
      opts,
      hasPending: Boolean(sel.querySelector('[data-t09233="group-name-pending"]')),
    };
  })()`;
  const measureTooltip = `(() => {
    const bubble = document.querySelector('body > .mt-tooltip__bubble');
    if (!bubble) return null;
    const r = bubble.getBoundingClientRect();
    const inner = bubble.querySelector('[data-t09233="group-name-tooltip"]');
    return {
      text: (bubble.innerText || '').trim(),
      hasSpan: Boolean(inner), role: bubble.getAttribute('role'),
      width: Math.round(r.width), height: Math.round(r.height),
      left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom),
      vw: window.innerWidth, vh: window.innerHeight,
    };
  })()`;
  const measureToolbar = (barLabel) => `(() => {
    const fb = document.querySelector('div[role="search"][aria-label="${barLabel}"]');
    if (!fb) return null;
    // T09299：分组选择器 Label 前的置顶按钮复用 PinToggle（置顶按钮家族，不属于 tbtn-anim 图标按钮基线），排除之
    const btns = [...fb.querySelectorAll('button')].filter((b) => (b.textContent || '').trim() === '' && b.querySelector('svg') && !b.closest('[data-t09299="group-pin"]'));
    return btns.map((b) => {
      const cs = getComputedStyle(b);
      const svg = b.querySelector('svg');
      const ss = getComputedStyle(svg);
      const r = b.getBoundingClientRect();
      return {
        label: b.getAttribute('aria-label') || b.getAttribute('title') || '',
        cls: String(b.className),
        padding: cs.padding,
        border: cssBorder(cs),
        radius: cs.borderTopLeftRadius,
        h: Math.round(r.height), w: Math.round(r.width),
        svgTransitionDuration: ss.transitionDuration, svgTransitionProperty: ss.transitionProperty,
        bg: cs.backgroundColor, color: cs.color,
      };
    });
    function cssBorder(c) { return c.borderTopWidth + ' ' + c.borderTopStyle + ' ' + c.borderTopColor; }
  })()`;
  const assessToolbar = (tag, list) => {
    const arr = Array.isArray(list) ? list : [];
    const labels = arr.map((x) => x.label);
    const badCls = arr.filter((x) => !/\btbtn-anim\b/.test(x.cls) || /\btbtn\b/.test(x.cls.replace(/\btbtn-anim\b/g, '')));
    const badPad = arr.filter((x) => x.padding !== '6px 7px');
    const badBorder = arr.filter((x) => !/^1px solid /.test(x.border));
    const badRadius = arr.filter((x) => x.radius !== '6px');
    const badTrans = arr.filter((x) => x.svgTransitionDuration !== '0.18s' || x.svgTransitionProperty !== 'transform');
    const hs = arr.map((x) => x.h);
    const hSpread = hs.length ? Math.max(...hs) - Math.min(...hs) : 99;
    say(`T09233-${tag}-B1 顶部无标题图标按钮均复用 tbtn-anim 统一动效类（不新增独立 CSS 类）`,
      arr.length >= 5 && badCls.length === 0, { count: arr.length, labels, bad: badCls.map((x) => [x.label, x.cls]) });
    say(`T09233-${tag}-B2 顶部无标题图标按钮尺寸基线统一：padding 6px 7px / 1px 边框 / 6px 圆角`,
      arr.length >= 5 && badPad.length === 0 && badBorder.length === 0 && badRadius.length === 0,
      { badPad: badPad.map((x) => [x.label, x.padding]), badBorder: badBorder.map((x) => [x.label, x.border]), badRadius: badRadius.map((x) => [x.label, x.radius]), sample: arr.slice(0, 2) });
    say(`T09233-${tag}-B3 顶部无标题图标按钮同高（高度差 ≤ 1px）且沿用 .tbtn-anim svg 动效参数（transform .18s）`,
      arr.length >= 5 && hSpread <= 1 && badTrans.length === 0, { heights: hs, hSpread, badTrans: badTrans.map((x) => [x.label, x.svgTransitionDuration, x.svgTransitionProperty]) });
  };

  /* ---------- 提示词：暂停 /api/prompt-categories 观测加载态 ---------- */
  fetchState.pause = true;
  fetchState.paused = [];
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/prompt-categories*', requestStage: 'Request' }] });
  await evl(`(() => {
    sessionStorage.setItem('prompts.activeCat', JSON.stringify(${JSON.stringify(promptCatId)}));
    window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'prompts' } }));
    return true;
  })()`);
  const selShown = await until(`Boolean(document.querySelector('[data-t09233="group-select"]'))`, 20_000);
  await sleep(500);
  await evl(SKIP_GUIDE);
  const pLoading = await evl(measureSelect);
  const pl = pLoading.value || {};
  const pausedUrls = fetchState.paused.map((x) => x.url);
  say('T09233-P-01 提示词页分组下拉框渲染（加载请求被拦截期间）', Boolean(selShown) && Boolean(pl.value !== undefined) && pl.wrapped === true && pl.titleAttr === null && pausedUrls.some((u) => /\/api\/prompt-categories/.test(u)),
    { pausedUrls, wrapped: pl.wrapped, titleAttr: pl.titleAttr, ariaLabel: pl.ariaLabel });
  say('T09233-P-02 加载完成前分组名称默认隐藏：无可见名称，仅「★ 全部收藏」+ 空白占位项承接当前值（disabled）',
    pl.busy === 'true' && pl.hasPending === true && pl.selectedText === '' && pl.opts?.some((o) => o.pending && o.d && o.t === '' && o.v === promptCatId)
      && pl.opts?.some((o) => o.v === '__fav__' && o.t === '★ 全部收藏'),
    { busy: pl.busy, selectedText: pl.selectedText, opts: pl.opts });

  // 悬浮加载中下拉框 → 统一 Tooltip 显示「分组加载中…」
  const pSelPt = await pointOf(`document.querySelector('[data-t09233="group-select"]')`);
  if (pSelPt.value) { await moveMouse(pSelPt.value.x, pSelPt.value.y); await sleep(500); }
  const pTipLoading = await evl(measureTooltip);
  const ptl = pTipLoading.value || {};
  say('T09233-P-03 加载中悬浮下拉框：Design System Tooltip 挂 body 显示「分组加载中…」',
    ptl.text === '分组加载中…' && ptl.hasSpan === true && ptl.role === 'tooltip' && ptl.width >= 60 && ptl.height >= 20
      && ptl.left >= 0 && ptl.right <= ptl.vw && ptl.top >= 0 && ptl.bottom <= ptl.vh, ptl);
  await shot('prompts-loading-tooltip.png');
  await moveMouse(2, 2);
  await sleep(250);
  const pTipGone = await evl(`!document.querySelector('body > .mt-tooltip__bubble')`);
  say('T09233-P-04 移出后加载中 Tooltip 气泡收起', pTipGone.value === true);

  // 放行分类请求
  fetchState.pause = false;
  for (const item of fetchState.paused.splice(0)) await send('Fetch.continueRequest', { requestId: item.requestId });
  const pLoaded = await until(`(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    if (!sel) return null;
    const hit = [...sel.options].some((o) => o.value === ${JSON.stringify(promptCatId)} && (o.textContent || '').includes(${JSON.stringify(PGROUP)}));
    return hit ? true : null;
  })()`, 15_000);
  await send('Fetch.disable');
  await sleep(300);
  const pAfter = await evl(measureSelect);
  const pa = pAfter.value || {};
  say('T09233-P-05 加载完成后分组名称常显：选中项显示「分组名（数量）」，占位项移除、aria-busy 清除',
    Boolean(pLoaded) && pa.busy === null && pa.hasPending === false && pa.value === promptCatId
      && pa.selectedText === `${PGROUP}（0）`, { selectedText: pa.selectedText, busy: pa.busy, hasPending: pa.hasPending, opts: pa.opts });

  if (pSelPt.value) { await moveMouse(pSelPt.value.x, pSelPt.value.y); await sleep(500); }
  const pTipLoaded = await evl(measureTooltip);
  const ptld = pTipLoaded.value || {};
  say('T09233-P-06 加载完成后悬浮下拉框：Tooltip 显示「当前分组：<分组名>」',
    ptld.text === `当前分组：${PGROUP}` && ptld.hasSpan === true && ptld.width >= 60 && ptld.height >= 20
      && ptld.left >= 0 && ptld.right <= ptld.vw && ptld.top >= 0 && ptld.bottom <= ptld.vh, ptld);
  await shot('prompts-loaded-tooltip.png');
  await moveMouse(2, 2);
  await sleep(250);

  // 切到「★ 全部收藏」→ 悬浮提示「当前分组：全部收藏」
  const favSwitched = await evl(`(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    if (!sel) return null;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, '__fav__');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(400);
  const pFav = await evl(measureSelect);
  if (pSelPt.value) { await moveMouse(pSelPt.value.x, pSelPt.value.y); await sleep(500); }
  const pTipFav = await evl(measureTooltip);
  say('T09233-P-07 切到「★ 全部收藏」后名称常显且悬浮提示「当前分组：全部收藏」',
    Boolean(favSwitched.value) && pFav.value?.selectedText === '★ 全部收藏' && (pTipFav.value?.text === '当前分组：全部收藏'), { selectedText: pFav.value?.selectedText, tip: pTipFav.value?.text });
  await moveMouse(2, 2);
  await sleep(200);
  // 切回具体分类，供工具栏/截图状态使用
  await evl(`(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, ${JSON.stringify(promptCatId)});
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(350);

  // 顶部无标题图标按钮：样式基线
  const pBtns = await evl(measureToolbar('提示词筛选'));
  assessToolbar('P', pBtns.value);
  // 实际 hover 动效：CDP 强制 :hover 观测 svg transform 生效
  const docP = await send('DOM.getDocument', { depth: 0 });
  const btnP = await send('DOM.querySelector', { nodeId: docP.root.nodeId, selector: 'div[role="search"][aria-label="提示词筛选"] button[aria-label="全部展开或收起提示词内容"]' });
  await send('CSS.forcePseudoState', { nodeId: btnP.nodeId, forcedPseudoClasses: ['hover'] });
  await sleep(450);
  const pHover = await evl(`(() => {
    const b = document.querySelector('div[role="search"][aria-label="提示词筛选"] button[aria-label="全部展开或收起提示词内容"]');
    if (!b) return null;
    const svg = b.querySelector('svg');
    return { svgTransform: getComputedStyle(svg).transform, btnTransform: getComputedStyle(b).transform };
  })()`);
  await send('CSS.forcePseudoState', { nodeId: btnP.nodeId, forcedPseudoClasses: [] });
  const phv = pHover.value || {};
  say('T09233-P-08 顶部图标按钮悬浮时触发 .tbtn-anim 动效（svg transform 非 none）',
    Boolean(phv.svgTransform && phv.svgTransform !== 'none'), phv);

  await moveMouse(2, 2);
  await sleep(200);
  const pShot = await shot('prompts-toolbar.png');
  say('T09233-P-09 提示词页工具栏截图有效', Boolean(pShot && pShot.bytes > 10_000 && pShot.size?.width >= 1000), pShot);

  /* ============================================================
   * 第二段：通用需求菜单
   * ============================================================ */
  fetchState.pause = true;
  fetchState.paused = [];
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/req-categories*', requestStage: 'Request' }] });
  await evl(`(() => {
    sessionStorage.setItem('req.activeCat', JSON.stringify(${JSON.stringify(reqCatId)}));
    window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'req' } }));
    return true;
  })()`);
  const rSelShown = await until(`Boolean(document.querySelector('[data-t09233="group-select"]'))`, 20_000);
  await sleep(500);
  await evl(SKIP_GUIDE);
  const rLoading = await evl(measureSelect);
  const rl = rLoading.value || {};
  say('T09233-R-01 需求页分组下拉框渲染（加载请求被拦截期间）',
    Boolean(rSelShown) && rl.wrapped === true && rl.titleAttr === null && fetchState.paused.some((x) => /\/api\/req-categories/.test(x.url)),
    { pausedUrls: fetchState.paused.map((x) => x.url), wrapped: rl.wrapped, titleAttr: rl.titleAttr, ariaLabel: rl.ariaLabel });
  say('T09233-R-02 加载完成前分组名称默认隐藏：无可见名称，仅「★ 全部收藏」+ 空白占位项承接当前值（disabled）',
    rl.busy === 'true' && rl.hasPending === true && rl.selectedText === '' && rl.opts?.some((o) => o.pending && o.d && o.t === '' && o.v === reqCatId)
      && rl.opts?.some((o) => o.v === '__fav__' && o.t === '★ 全部收藏'),
    { busy: rl.busy, selectedText: rl.selectedText, opts: rl.opts });

  const rSelPt = await pointOf(`document.querySelector('[data-t09233="group-select"]')`);
  if (rSelPt.value) { await moveMouse(rSelPt.value.x, rSelPt.value.y); await sleep(500); }
  const rTipLoading = await evl(measureTooltip);
  const rtl = rTipLoading.value || {};
  say('T09233-R-03 加载中悬浮下拉框：Design System Tooltip 挂 body 显示「分组加载中…」',
    rtl.text === '分组加载中…' && rtl.hasSpan === true && rtl.role === 'tooltip' && rtl.width >= 60 && rtl.height >= 20
      && rtl.left >= 0 && rtl.right <= rtl.vw && rtl.top >= 0 && rtl.bottom <= rtl.vh, rtl);
  await shot('req-loading-tooltip.png');
  await moveMouse(2, 2);
  await sleep(250);

  fetchState.pause = false;
  for (const item of fetchState.paused.splice(0)) await send('Fetch.continueRequest', { requestId: item.requestId });
  const rLoaded = await until(`(() => {
    const sel = document.querySelector('[data-t09233="group-select"]');
    if (!sel) return null;
    const hit = [...sel.options].some((o) => o.value === ${JSON.stringify(reqCatId)} && (o.textContent || '').includes(${JSON.stringify(RGROUP)}));
    return hit ? true : null;
  })()`, 15_000);
  await send('Fetch.disable');
  await sleep(300);
  const rAfter = await evl(measureSelect);
  const ra = rAfter.value || {};
  say('T09233-R-04 加载完成后分组名称常显：选中项显示「分组名（数量）」，占位项移除、aria-busy 清除',
    Boolean(rLoaded) && ra.busy === null && ra.hasPending === false && ra.value === reqCatId
      && ra.selectedText === `${RGROUP}（0）`, { selectedText: ra.selectedText, busy: ra.busy, hasPending: ra.hasPending, opts: ra.opts });

  if (rSelPt.value) { await moveMouse(rSelPt.value.x, rSelPt.value.y); await sleep(500); }
  const rTipLoaded = await evl(measureTooltip);
  const rtld = rTipLoaded.value || {};
  say('T09233-R-05 加载完成后悬浮下拉框：Tooltip 显示「当前分组：<分组名>」',
    rtld.text === `当前分组：${RGROUP}` && rtld.hasSpan === true && rtld.width >= 60 && rtld.height >= 20
      && rtld.left >= 0 && rtld.right <= rtld.vw && rtld.top >= 0 && rtld.bottom <= rtld.vh, rtld);
  await shot('req-loaded-tooltip.png');
  await moveMouse(2, 2);
  await sleep(250);

  const rBtns = await evl(measureToolbar('通用需求筛选'));
  assessToolbar('R', rBtns.value);
  const docR = await send('DOM.getDocument', { depth: 0 });
  const btnR = await send('DOM.querySelector', { nodeId: docR.root.nodeId, selector: 'div[role="search"][aria-label="通用需求筛选"] button[aria-label="全部展开或收起通用需求内容"]' });
  await send('CSS.forcePseudoState', { nodeId: btnR.nodeId, forcedPseudoClasses: ['hover'] });
  await sleep(450);
  const rHover = await evl(`(() => {
    const b = document.querySelector('div[role="search"][aria-label="通用需求筛选"] button[aria-label="全部展开或收起通用需求内容"]');
    if (!b) return null;
    const svg = b.querySelector('svg');
    return { svgTransform: getComputedStyle(svg).transform, btnTransform: getComputedStyle(b).transform };
  })()`);
  await send('CSS.forcePseudoState', { nodeId: btnR.nodeId, forcedPseudoClasses: [] });
  const rhv = rHover.value || {};
  say('T09233-R-06 需求页顶部图标按钮悬浮时触发 .tbtn-anim 动效（svg transform 非 none）',
    Boolean(rhv.svgTransform && rhv.svgTransform !== 'none'), rhv);
  // 归档管理按钮也在统一基线内（tbtn-anim + 6px 7px + 1px 边框）
  const rArchive = await evl(`(() => {
    const b = document.querySelector('div[role="search"][aria-label="通用需求筛选"] button[aria-label="归档管理：打开归档管理页"]');
    if (!b) return null;
    const cs = getComputedStyle(b);
    return { cls: String(b.className), padding: cs.padding, border: cs.borderTopWidth + ' ' + cs.borderTopStyle, radius: cs.borderTopLeftRadius };
  })()`);
  const rarch = rArchive.value || {};
  say('T09233-R-07 归档管理图标按钮纳入统一基线（tbtn-anim / 6px 7px / 1px 边框 / 6px 圆角）',
    /\btbtn-anim\b/.test(rarch.cls || '') && rarch.padding === '6px 7px' && rarch.border === '1px solid' && rarch.radius === '6px', rarch);

  const rShot = await shot('req-toolbar.png');
  say('T09233-R-08 需求页工具栏截图有效', Boolean(rShot && rShot.bytes > 10_000 && rShot.size?.width >= 1000), rShot);

  // 深色主题下再取一张悬浮提示（验证 Tooltip 在暗色主题下依旧可用）
  await evl(`document.documentElement.setAttribute('data-theme', 'dark'); true`);
  await sleep(300);
  if (rSelPt.value) { await moveMouse(rSelPt.value.x, rSelPt.value.y); await sleep(500); }
  const rTipDark = await evl(measureTooltip);
  say('T09233-R-09 暗色主题下加载完成悬浮提示仍显示「当前分组：<分组名>」', rTipDark.value?.text === `当前分组：${RGROUP}`, rTipDark.value);
  await shot('req-loaded-tooltip-dark.png');
  await evl(`document.documentElement.setAttribute('data-theme', 'light'); true`);
  await moveMouse(2, 2);
  await sleep(200);

  await evl(`window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'tasks' } })); true`);
  await sleep(400);
  say('T09233-Z-01 页面无运行时异常', runtimeErrors.length === 0, runtimeErrors.slice(-3));
} catch (e) {
  say('T09233-FATAL 测试异常', false, String(e?.stack || e).slice(0, 1200));
} finally {
  try { if (ws) ws.close(); } catch { /* 忽略 */ }
  try { if (chrome) killTree(chrome.pid); } catch { /* 忽略 */ }
  try { killTree(server.pid); } catch { /* 忽略 */ }
  const summary = { generatedAt: new Date().toISOString(), promptCatId, reqCatId, pass: checks.filter((x) => x.ok).length, fail: checks.filter((x) => !x.ok).length, checks };
  writeFileSync(join(OUT, 'result.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(`\n[t09233-group-select-ui] pass=${summary.pass} fail=${summary.fail} out=${OUT}`);
  if (existsSync(reportFile)) {
    try {
      const wb = join(ROOT, '.workbuddy');
      mkdirSync(wb, { recursive: true });
      writeFileSync(join(wb, 't09233-ui-results.txt'), `${readFileSync(reportFile, 'utf8')}\n`, 'utf8');
    } catch { /* 忽略 */ }
  }
  process.exit(summary.fail ? 1 : 0);
}