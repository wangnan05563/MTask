/**
 * T09234 UI 实测门：AI 控制台切换顶栏项目时「范围：」字段跟随切换。
 *
 * 隔离运行：临时后端（默认 39938）+ 临时数据目录；生产 :39877 全程不触碰。
 * 用法：node scripts/tests/verify-t09234-scope-follow-ui.mjs
 * 前置：npm run build -w mtask-web（默认读取 web/dist）。
 * 产出默认：C:/pyfix_tmp/t09234-scope-follow
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const OUT = process.env.T09234_OUT || 'C:/pyfix_tmp/t09234-scope-follow';
const DIST = process.env.T09234_DIST || join(ROOT, 'web', 'dist');
const PORT = Number(process.env.T09234_PORT || 39938);
const BASE = `http://127.0.0.1:${PORT}`;
const CDP_PORT = Number(process.env.T09234_CDP_PORT || 9344);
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

const P1_NAME = '范围联动项目甲';
const P2_NAME = '范围联动项目乙';
let P1 = null;
let P2 = null;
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
  say('T09234-00 隔离后端就绪（生产 :39877 未被触碰）', booted, { port: PORT, dist: DIST, log: serverLog });
  if (!booted) throw new Error('后端未启动');

  P1 = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name: P1_NAME, description: 'T09234 UI 门夹具甲' }) });
  P2 = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name: P2_NAME, description: 'T09234 UI 门夹具乙' }) });
  const tool = await api('/api/aitools', {
    method: 'POST',
    body: JSON.stringify({
      name: 'T09234 Mock AI', type: 'api', endpoint: 'https://example.com/v1',
      apiKey: `sk-t09234-${'a'.repeat(32)}`, model: 't09234-mock-model', enabled: true,
    }),
  });
  const readiness = await api('/api/ai/readiness');
  say('T09234-01 隔离夹具创建（项目甲/项目乙 + 可用 AI 工具）',
    Boolean(P1?.id && P2?.id && tool?.id) && readiness?.ready === true,
    { p1: P1?.id, p2: P2?.id, tool: tool?.id, ready: readiness?.ready, reason: readiness?.reason });

  chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${join(OUT, `profile-${RUN_ID}`)}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1440,1000', '--disable-features=Translate', 'about:blank',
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
  const jobPosts = [];
  ws.onmessage = (message) => {
    const msg = JSON.parse(String(message.data));
    if (msg.id !== undefined && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') runtimeErrors.push(String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || '').slice(0, 300));
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params;
      if (request.method === 'POST' && /\/api\/console-jobs(\?|$)/.test(request.url)) {
        jobPosts.push(request.postData || '');
        send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(JSON.stringify({ id: 'mock-job-t09234' })).toString('base64'),
        });
      } else {
        send('Fetch.continueRequest', { requestId });
      }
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
    return { bytes: buf.length, size: pngSize(buf) };
  };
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
  await send('Page.navigate', { url: `${BASE}/` });
  const appReady = await until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  say('T09234-02 生产构建加载成功', Boolean(appReady));
  await evl(`(() => {
    localStorage.setItem('tasks.activeProject', ${JSON.stringify(P1.id)});
    localStorage.setItem('mtask.guide.seen.report', '1');
    return true;
  })()`);
  // 顶栏工作区 store 在首帧已缓存初值；同标签页改 localStorage 不会触发 storage 事件，重载让应用按项目甲启动。
  await send('Page.navigate', { url: `${BASE}/` });
  await until(`Boolean(document.querySelector('#root aside'))`, 30_000);
  await sleep(300);

  const measure = `(() => {
    const toolbar = document.querySelector('.ai-analysis-toolbar');
    const scopeBtn = toolbar?.querySelector('.ai-toolbar-scope-picker button');
    const chips = [...document.querySelectorAll('span[title^="分析范围："]')];
    const chip = chips[0] || null;
    const card = document.querySelector('.ai-cap-card[data-cap-key="summary"]');
    const sw = document.querySelector('.mt-project-switcher-button');
    return {
      toolbar: Boolean(toolbar),
      pickerText: (scopeBtn?.querySelector('span')?.textContent || '').trim(),
      pickerTitle: scopeBtn?.getAttribute('title') || '',
      hasChip: Boolean(chip),
      chipText: (chip?.innerText || '').trim(),
      chipTitle: chip?.getAttribute('title') || '',
      cardTitle: card?.getAttribute('title') || '',
      switcherLabel: (sw?.querySelector('.mt-project-switcher-label')?.textContent || '').trim(),
      activeStored: localStorage.getItem('tasks.activeProject'),
    };
  })()`;
  const clickSwitcherOption = async (name) => {
    await evl(`(() => { const b = document.querySelector('.mt-project-switcher-button'); if (b) b.click(); return Boolean(b); })()`);
    const opened = await until(`Boolean(document.querySelector('.mt-project-menu'))`, 5000);
    if (!opened) return false;
    await sleep(150);
    const clicked = await evl(`(() => {
      const opts = [...document.querySelectorAll('.mt-project-option')];
      const hit = opts.find((o) => (o.querySelector('.mt-project-option-name')?.textContent || '').trim() === ${JSON.stringify(name)});
      if (!hit) return opts.map((o) => (o.querySelector('.mt-project-option-name')?.textContent || '').trim());
      hit.click();
      return true;
    })()`);
    return clicked.value === true ? true : { options: clicked.value };
  };

  // 进入能力中心（report 页），初始顶栏项目 = 项目甲
  await evl(`(() => { window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: 'report' } })); return true; })()`);
  const pageReady = await until(`Boolean(document.querySelector('.ai-analysis-toolbar') && document.querySelector('span[title^="分析范围："]') && document.querySelector('.mt-project-switcher-button'))`, 20_000);
  await evl(SKIP_GUIDE);
  await sleep(400);
  const m0 = (await evl(measure)).value || {};
  say('T09234-03 初始进入：顶栏=项目甲，工具条范围/能力卡/控制台「范围：」一致回显项目甲',
    Boolean(pageReady) && m0.switcherLabel === P1_NAME && m0.pickerText === P1_NAME
    && m0.chipText === `范围：${P1_NAME}` && m0.chipTitle === `分析范围：${P1_NAME}`
    && m0.cardTitle.includes(`范围：${P1_NAME}`), m0);
  const shot0 = await shot('01-initial-project-a.png');
  say('T09234-04 初始态截图有效', Boolean(shot0 && shot0.bytes > 10_000 && shot0.size?.width >= 1200), shot0);

  // 核心场景：顶栏切换到项目乙 → 控制台「范围：」必须跟着切换
  const sw1 = await clickSwitcherOption(P2_NAME);
  const switchedToB = await until(`(() => {
    const chip = document.querySelector('span[title^="分析范围："]');
    const picker = document.querySelector('.ai-toolbar-scope-picker button');
    return chip && (chip.innerText || '').trim() === ${JSON.stringify(`范围：${P2_NAME}`)}
      && ((picker?.querySelector('span')?.textContent || '').trim() === ${JSON.stringify(P2_NAME)});
  })()`, 8000);
  await sleep(250);
  const m1 = (await evl(measure)).value || {};
  say('T09234-05 顶栏切换项目甲→项目乙：控制台「范围：」/ 工具条范围 / 能力卡提示同步切换为项目乙',
    sw1 === true && Boolean(switchedToB) && m1.switcherLabel === P2_NAME && m1.pickerText === P2_NAME
    && m1.chipText === `范围：${P2_NAME}` && m1.chipTitle === `分析范围：${P2_NAME}`
    && m1.cardTitle.includes(`范围：${P2_NAME}`) && m1.activeStored === P2.id, { sw1, m1 });
  const shot1 = await shot('02-switched-project-b.png');
  say('T09234-06 切换后截图有效', Boolean(shot1 && shot1.bytes > 10_000 && shot1.size?.width >= 1200), shot1);

  // 实际分析任务提交的 projectIds 也必须取新项目（显示与实际一致）
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/console-jobs*', requestStage: 'Request' }] });
  const cardClicked = await evl(`(() => {
    const card = document.querySelector('.ai-cap-card[data-cap-key="summary"]');
    if (!card) return 'no-card';
    if (card.disabled) return 'disabled';
    card.click();
    return 'clicked';
  })()`);
  let postBody = null;
  for (let i = 0; i < 40 && !postBody; i += 1) {
    await sleep(200);
    if (jobPosts.length > 0) {
      try { postBody = JSON.parse(jobPosts[0]); } catch { /* 等下一帧 */ }
    }
  }
  say('T09234-07 切换后点击能力卡发起分析：POST /api/console-jobs 携带新项目 projectIds=[项目乙]',
    cardClicked.value === 'clicked' && Array.isArray(postBody?.projectIds) && postBody.projectIds.length === 1
    && postBody.projectIds[0] === P2.id && postBody.category === 'summary',
    { clicked: cardClicked.value, postProjectIds: postBody?.projectIds, category: postBody?.category, posts: jobPosts.length });
  await send('Fetch.disable');

  // 顶栏切换到「全部项目」→ 范围清空（全部项目），「范围：」chip 隐藏
  const sw2 = await clickSwitcherOption('全部项目');
  const switchedAll = await until(`(() => {
    const picker = document.querySelector('.ai-toolbar-scope-picker button');
    const chip = document.querySelector('span[title^="分析范围："]');
    return !chip && ((picker?.querySelector('span')?.textContent || '').trim() === '全部项目');
  })()`, 8000);
  await sleep(250);
  const m2 = (await evl(measure)).value || {};
  say('T09234-08 顶栏切到「全部项目」：范围回到全部项目（chip 隐藏 / 工具条显示全部项目 / 卡片提示全部项目）',
    sw2 === true && Boolean(switchedAll) && m2.pickerText === '全部项目' && m2.hasChip === false
    && m2.cardTitle.includes('范围：全部项目') && m2.switcherLabel === '全部项目' && m2.activeStored === '',
    { sw2, switchedAll: Boolean(switchedAll), m2 });

  // 同工作区手动多选保留；再次切换顶栏才重新跟随
  await clickSwitcherOption(P2_NAME);
  await until(`(() => {
    const chip = document.querySelector('span[title^="分析范围："]');
    return chip && (chip.innerText || '').trim() === ${JSON.stringify(`范围：${P2_NAME}`)};
  })()`, 8000);
  const pickerOpened = await evl(`(() => {
    const b = document.querySelector('.ai-toolbar-scope-picker button');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await until(`Boolean(document.querySelector('input[aria-label=${JSON.stringify(`纳入项目 ${P1_NAME}`)}]'))`, 5000);
  await evl(`(() => {
    const cb = document.querySelector('input[aria-label=${JSON.stringify(`纳入项目 ${P1_NAME}`)}]');
    if (cb) cb.click();
    return Boolean(cb);
  })()`);
  await sleep(350);
  const m3 = (await evl(measure)).value || {};
  const manualMultiOk = m3.chipText === `范围：${P2_NAME} + ${P1_NAME}` && m3.pickerText === `${P2_NAME} + ${P1_NAME}`;
  // 关闭范围下拉（点击页面空白）
  await evl(`(() => { document.body.click(); return true; })()`);
  // 顶栏再切换到项目甲 → 手动多选被新工作区覆盖，范围回到 [项目甲]
  await clickSwitcherOption(P1_NAME);
  const switchedBack = await until(`(() => {
    const chip = document.querySelector('span[title^="分析范围："]');
    const picker = document.querySelector('.ai-toolbar-scope-picker button');
    return chip && (chip.innerText || '').trim() === ${JSON.stringify(`范围：${P1_NAME}`)}
      && ((picker?.querySelector('span')?.textContent || '').trim() === ${JSON.stringify(P1_NAME)});
  })()`, 8000);
  await sleep(250);
  const m4 = (await evl(measure)).value || {};
  say('T09234-09 同工作区手动多选保留（项目乙+项目甲），再次顶栏切换回项目甲时范围重新跟随 [项目甲]',
    Boolean(pickerOpened.value) && manualMultiOk && Boolean(switchedBack)
    && m4.chipText === `范围：${P1_NAME}` && m4.pickerText === P1_NAME && m4.activeStored === P1.id,
    { manualMulti: { chip: m3.chipText, picker: m3.pickerText }, switchedBack: Boolean(switchedBack), m4 });
  const shot2 = await shot('03-follow-back-project-a.png');
  say('T09234-10 回归截图有效', Boolean(shot2 && shot2.bytes > 10_000 && shot2.size?.width >= 1200), shot2);
  say('T09234-11 全程无未捕获运行时异常', runtimeErrors.length === 0, { runtimeErrors });
} catch (error) {
  say('T09234-EXCEPTION 执行异常', false, { message: error instanceof Error ? error.message : String(error) });
} finally {
  try { ws?.close(); } catch { /* 忽略 */ }
  if (chrome?.pid) killTree(chrome.pid);
  killTree(server.pid);
}

const pass = checks.filter((c) => c.ok).length;
const fail = checks.length - pass;
console.log(`T09234 UI 实测门：PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);