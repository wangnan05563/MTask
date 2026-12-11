/**
 * T06019 验收门（真浏览器）：设置子页「说明图标」窄屏展开策略——覆盖全部渲染该组件的子页。
 *
 * 为什么必须上浏览器、必须跨子页：`.settings-help-tip` 是**隐藏态绝对定位**气泡
 * （`visibility:hidden` + `left:calc(100%+8px)`），隐藏态仍计入文档横向溢出，
 * 而修复落在共享组件 `web/src/ui/settingsHelp.tsx` 上——单页验收会漏掉「被子页自己的
 * overflow 容器裁切」这类跨页后果（SonarQube 子页实测就被 `.sonar-config-left` 裁掉过）。
 *
 * 判据分四组（打在渲染后的 DOM 与真实布局读数上）：
 *  A 组 文档级：`scrollingElement.scrollWidth <= innerWidth`，且视口切换后必须**连续两次读数一致**
 *      才算稳定（断点重排中的中间态既可能假绿也可能假红）。
 *  B 组 收起态：≤700px 走行内折叠（`position:static` + `max-height:0`，高度必须为 0 且不越界）；
 *      >700px 保持原 `visibility:hidden` 且不得越界。读取前先移开鼠标并 blur，
 *      再等 `visibility` 的 160ms 延迟过渡结束——上一档点击留下的焦点会经 `:focus-within` 保持展开。
 *  C 组 展开态：点击后 `is-open` + 可见 + 完整在视口内；祖先只允许 `auto|scroll`（可滚动查看），
 *      出现 `hidden|clip` 裁切即判失败。
 *  D 组 单源守卫：页签清单从 `web/src/ui/settingsTabs.ts` 现读，新增子页不会静默脱离覆盖；
 *      不渲染该图标的子页单独计 BLOCKED 并列清单，绝不静默跳过。
 *
 * 隔离纪律：DATA_DIR 与日志全落临时目录，不触碰 server/data/mtask.db；`web/dist` 由门内构建到临时目录；
 *            退出时回收本门服务进程树。
 *
 * 用法：node ./node_modules/tsx/dist/cli.mjs scripts/verify/T06019-settings-help-narrow-ui.mts
 * 可选环境变量：T06019_PORT(39962) / T06019_CHROME / T06019_TMP_ROOT / T06019_SKIP_BUILD=1
 *              T06019_TABS=sonar,jmeter / T06019_WIDTHS=390,720（缩小复跑）
 * Playwright：本仓未装 node playwright 时用 PW_ROOT 指向安装入口。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeGateResults } from '../lib/gate-results.mts';
import { bootEvidence, waitIsolatedServer } from '../lib/gate-boot.mts';
import { resolveServerLauncher } from '../isolated-server-launcher.mts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT_DIR = join(ROOT, '.workbuddy');
const TMP_ROOT = process.env.T06019_TMP_ROOT ?? 'C:/pyfix_tmp';
const TMP = mkdtempSync(join(TMP_ROOT, 't06019-help-'));
const DATA_DIR = join(TMP, 'data');
const BUILD_DIR = process.env.T06019_SKIP_BUILD === '1' ? join(TMP_ROOT, 't06019-help-dist') : join(TMP, 'dist');
const PORT = Number(process.env.T06019_PORT ?? 39962);
const CHROME = process.env.T06019_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = `http://127.0.0.1:${PORT}`;
const WIDTHS = (process.env.T06019_WIDTHS ?? '390,560,720,900').split(',').map((x) => Number(x.trim())).filter(Boolean);
const TOLERANCE = 1;
mkdirSync(DATA_DIR, { recursive: true });

let pass = 0;
let fail = 0;
let blocked = 0;
const lines: string[] = [];
const ok = (name: string, cond: boolean, extra?: unknown) => {
  cond ? (pass += 1) : (fail += 1);
  lines.push(`[${cond ? 'PASS' : 'FAIL'}] ${name}${cond || extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 700)}`}`);
  console.log(lines[lines.length - 1]);
};
const blockedSite = (name: string, reason: string) => {
  blocked += 1;
  lines.push(`[BLOCKED] ${name} :: ${reason}`);
  console.log(lines[lines.length - 1]);
};
const why = (e: unknown) => String((e as Error)?.message ?? e).replaceAll(/\s*\r?\n\s*/g, ' | ').slice(0, 260);

/* ---------- D 组：页签清单现读，避免与 settingsTabs.ts 脱钩 ---------- */
const TABS_SOURCE = readFileSync(join(ROOT, 'web', 'src', 'ui', 'settingsTabs.ts'), 'utf8');
const ALL_TABS = [...TABS_SOURCE.matchAll(/\{\s*key:\s*'([a-z]+)'/g)].map((m) => m[1])
  .filter((k) => k !== 'preference' && k !== 'data' && k !== 'ops');
const TABS = (process.env.T06019_TABS ? process.env.T06019_TABS.split(',').map((x) => x.trim()) : ALL_TABS)
  .filter(Boolean);
ok('D-01 页签清单取自 settingsTabs.ts 单源（≥12 个可渲染子页）', ALL_TABS.length >= 12, { 读到: ALL_TABS.length, 本轮: TABS.length });

/* ---------- Playwright（本仓未装则走 PW_ROOT） ---------- */
const pick = (m: any) => m?.chromium ?? m?.default?.chromium;
let chromium: any = null;
try { chromium = pick(await import('playwright')); } catch { chromium = null; }
if (!chromium) {
  const pwRoot = process.env.PW_ROOT || 'D:/code/otherProjects/OcrTools/node_modules/playwright/index.js';
  if (existsSync(pwRoot)) chromium = pick(await import(pathToFileURL(pwRoot).href));
}
if (!chromium) {
  writeGateResults(OUT_DIR, 't06019-settings-help-narrow', lines.concat('[FAIL] playwright 不可用').join('\n'), { port: PORT, dataDir: DATA_DIR });
  throw new Error('playwright 不可用：请安装或设置 PW_ROOT 指向 playwright 安装入口');
}

/* ---------- 门内构建前端产物（测的是本工作树代码） ---------- */
if (process.env.T06019_SKIP_BUILD !== '1') {
  mkdirSync(BUILD_DIR, { recursive: true });
  const r = spawnSync('npm', ['run', 'build', '--', '--outDir', BUILD_DIR, '--emptyOutDir'], {
    cwd: join(ROOT, 'web'), encoding: 'utf8', shell: true,
  });
  if (r.status !== 0) { console.log(String(r.stdout ?? '').slice(-1200)); console.log(String(r.stderr ?? '').slice(-1200)); }
  ok('A-00 门内构建前端产物成功', r.status === 0, { outDir: BUILD_DIR });
}

/* ---------- 隔离实例 ---------- */
const LAUNCHER = resolveServerLauncher(ROOT, join(ROOT, 'server', 'src', 'index.ts'));
const logFile = join(DATA_DIR, 'server.log');
const server = spawn(LAUNCHER.exec, LAUNCHER.tsx, {
  cwd: ROOT,
  env: { ...process.env, ...LAUNCHER.env, MTask_PORT: String(PORT), MTask_DATA_DIR: DATA_DIR, MTask_LOG_DIR: DATA_DIR, MTASK_STATIC_DIR: BUILD_DIR },
  stdio: ['ignore', openSync(logFile, 'a'), openSync(logFile, 'a')],
});
const killTree = (pid?: number) => { if (pid) { try { spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* */ } } };
process.on('exit', () => { if (server?.pid) killTree(server.pid); });
const boot = await waitIsolatedServer({ base: BASE, budgetMs: 240_000, envName: 'T06019_BOOT_BUDGET' });
ok('A-01 隔离实例就绪（判据来自 gate-boot 的身份校验）', boot.up, boot.up ? undefined : { 读数: bootEvidence(boot), 日志: logFile });

const SHOTS = join(TMP, 'shots');
mkdirSync(SHOTS, { recursive: true });

const GUIDE_KEYS = ['settings', 'tasks', 'aitools', 'prompts', 'req', 'report', 'history', 'queue', 'exec-sessions'];
const INIT = `(() => { try {
  ${JSON.stringify(GUIDE_KEYS)}.forEach((k) => localStorage.setItem('mtask.guide.seen.' + k, '1'));
} catch (e) {} })();`;

const SIZES_JS = () => ({ w: innerWidth, s: document.scrollingElement.scrollWidth });
const TABS_JS = () => document.querySelectorAll('[data-t03271="tab"]').length > 0;
const ACTIVE_JS = () => document.querySelector('[data-t03271="tab"][aria-current="page"]')?.dataset?.tab || '';
const BLUR_JS = () => { const a = document.activeElement; if (a && a.blur) a.blur(); };
const IS_OPEN_JS = () => document.querySelector('[data-t06019="help"] .settings-help-tip').classList.contains('is-open');
const CLOSED_JS = () => { const t=document.querySelector('[data-t06019="help"] .settings-help-tip'); const r=t.getBoundingClientRect(); return {l:Math.round(r.left), r:Math.round(r.right), h:Math.round(r.height), v:getComputedStyle(t).visibility}; };

/** 越界元素：被 overflow:auto|scroll|hidden|clip 祖先裁掉的不算文档溢出源（那些内容仍可滚动触达） */
const OFFENDORS_JS = () => {
  const clipped = (el) => { for (let p = el.parentElement; p; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') return true; } return false; };
  return [...document.querySelectorAll('body *')].filter((el) => !clipped(el))
    .map((el) => { const r = el.getBoundingClientRect(); return {
      tag: el.tagName.toLowerCase(), cls: (typeof el.className === 'string' ? el.className : '').slice(0, 40),
      l: Math.round(r.left), w: Math.round(r.width), r: Math.round(r.right) }; })
    .filter((o) => o.r > innerWidth + 1).sort((a, b) => b.r - a.r).slice(0, 6);
};

const TIP_JS = () => {
  const wrap = document.querySelector('[data-t06019="help"]');
  if (!wrap) return { present: false };
  const tip = wrap.querySelector('.settings-help-tip');
  const btn = wrap.querySelector('.settings-help-btn');
  if (!tip || !btn) return { present: true, broken: 'tip/button 缺失' };
  const tb = tip.getBoundingClientRect();
  let clippedBy = '', scrollableBy = '';
  for (let p = wrap.parentElement; p; p = p.parentElement) {
    const cs = getComputedStyle(p);
    const hard = (cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.overflowY === 'hidden' || cs.overflowY === 'clip');
    const soft = (cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowY === 'auto' || cs.overflowY === 'scroll');
    if (!hard && !soft) continue;
    const pr = p.getBoundingClientRect();
    if (tb.right > pr.right + 1 || tb.left < pr.left - 1 || tb.bottom > pr.bottom + 1 || tb.top < pr.top - 1) {
      const name = p.tagName.toLowerCase() + '.' + (typeof p.className === 'string' ? p.className.slice(0, 26) : '');
      if (hard && !clippedBy) clippedBy = name;
      if (soft && !scrollableBy) scrollableBy = name;
    }
  }
  return { present: true, open: tip.classList.contains('is-open'),
    visibility: getComputedStyle(tip).visibility, opacity: Number(getComputedStyle(tip).opacity),
    pos: getComputedStyle(tip).position, wrapDisplay: getComputedStyle(wrap).display,
    tip: { left: Math.round(tb.left), right: Math.round(tb.right), top: Math.round(tb.top), bottom: Math.round(tb.bottom) },
    vw: innerWidth, vh: innerHeight, clippedBy, scrollableBy };
};

/** 视口切换后 React 按断点重排，单次采样会读到过渡中间态 → 连续两次一致才算稳定 */
async function stableSizes(page: any): Promise<[{ w: number; s: number }, boolean]> {
  let prev = await page.evaluate(SIZES_JS);
  for (let i = 0; i < 6; i += 1) {
    await page.waitForTimeout(260);
    const cur = await page.evaluate(SIZES_JS);
    if (cur.w === prev.w && cur.s === prev.s) return [cur, true];
    prev = cur;
  }
  return [prev, false];
}

/** settings.tab 由 usePersistentState 在挂载时读取 → 写存储后整页重载；仅改 hash 属同文档导航不会重读。
 *  冷启动竞态：首帧应用会把默认页签回写覆盖注入值，故首跳先等稳定，注入后校验 aria-current 并重试。 */
async function openTab(page: any, pid: string, tab: string, warmed: { v: boolean }): Promise<boolean> {
  if (!warmed.v) {
    await page.goto(`${BASE}/#/project/${pid}/settings`, { waitUntil: 'load' });
    await page.waitForFunction(TABS_JS, null, { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(1200);
    warmed.v = true;
  }
  let last = '';
  for (let i = 0; i < 3; i += 1) {
    await page.evaluate((t: string) => { localStorage.setItem('settings.tab', JSON.stringify(t)); }, tab);
    await page.reload({ waitUntil: 'load' });
    try {
      await page.waitForFunction(TABS_JS, null, { timeout: 25_000 });
    } catch (e) {
      last = why(e);
      continue;
    }
    await page.waitForTimeout(300);
    if (await page.evaluate(ACTIVE_JS) === tab) { await page.waitForTimeout(200); return true; }
    last = `aria-current=${await page.evaluate(ACTIVE_JS)}`;
    await page.waitForTimeout(900);
  }
  ok(`${tab} 页签生效`, false, `3 次注入后仍 ${last}`);
  return false;
}

async function runTab(page: any, tab: string, w: number) {
  const tag = `${tab}@${w}`;
  await page.setViewportSize({ width: w, height: 900 });
  const [sizes, settled] = await stableSizes(page);
  const hasHelp = (await page.locator('[data-t06019="help"]').count()) > 0;
  if (!settled) ok(`${tag} 布局收敛`, false, `视口切换后宽度持续变化，最后采样 ${JSON.stringify(sizes)}`);
  else if (sizes.s <= sizes.w + TOLERANCE) ok(`${tag} 无横向溢出${hasHelp ? '（说明图标子页）' : '（无说明图标子页）'}`, true);
  else {
    const offenders = await page.evaluate(OFFENDORS_JS);
    await page.screenshot({ path: join(SHOTS, `overflow-${tag}.png`) });
    ok(`${tag} 无横向溢出`, false, { sizes, offenders });
  }
  if (!hasHelp) {
    blockedSite(`${tag} 气泡取证`, '该子页未渲染 data-t06019="help"');
    return;
  }

  await page.mouse.move(2, 2);
  await page.evaluate(BLUR_JS);
  await page.waitForTimeout(320); // visibility 收起带 160ms 延迟过渡
  if (await page.evaluate(IS_OPEN_JS)) {
    await page.locator('[data-t06019="help"] .settings-help-btn').first().click();
    await page.mouse.move(2, 2);
    await page.evaluate(BLUR_JS);
    await page.waitForTimeout(320);
  }
  const closed = await page.evaluate(CLOSED_JS);
  if (w <= 700) ok(`${tag} 收起态折叠且不越界`, closed.h <= 2 && closed.r <= w + TOLERANCE && closed.l >= -1, closed);
  else ok(`${tag} 收起态隐藏且不越界`, closed.v === 'hidden' && closed.r <= w + TOLERANCE, closed);

  await page.locator('[data-t06019="help"] .settings-help-btn').first().click();
  await page.waitForTimeout(260);
  const info: any = await page.evaluate(TIP_JS);
  await page.screenshot({ path: join(SHOTS, `tip-${tag}.png`) });
  if (info.broken) { ok(`${tag} 气泡结构`, false, info.broken); return; }
  ok(`${tag} 点击后气泡展开`, Boolean(info.open) && info.visibility === 'visible' && info.opacity >= 0.9, info);
  if (w <= 700) {
    ok(`${tag} 窄屏转行内展开（position:static + wrap:block）`, info.pos === 'static' && info.wrapDisplay === 'block',
      { pos: info.pos, wrapDisplay: info.wrapDisplay });
  }
  const t = info.tip;
  if (t.left < -1 || t.right > w + TOLERANCE || t.top < -1) ok(`${tag} 展开态完整可见`, false, { tip: t, vw: info.vw });
  else if (info.clippedBy) ok(`${tag} 展开态未被祖先裁切`, false, { clippedBy: info.clippedBy, tip: t });
  else if (t.bottom > info.vh && !info.scrollableBy) ok(`${tag} 展开态超出视口且不可滚动`, false, { tip: t, vh: info.vh });
  else ok(`${tag} 展开态可见/未裁切${t.bottom > info.vh ? '（可滚动查看）' : ''}`, true);
}

/* ---------- 主流程 ---------- */
if (boot.up) {
  const stamp = Date.now();
  const created: any = await fetch(`${BASE}/api/projects`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `T06019 说明图标门项目-${stamp}`, description: '设置子页窄屏回归夹具' }),
  }).then((r) => r.json());
  const pid = created?.id;
  ok('A-02 夹具项目已建（隔离库内，不触碰生产实例）', Boolean(pid), created);

  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--lang=zh-CN'] });
  const errors: string[] = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 900 }, locale: 'zh-CN' });
    await ctx.addInitScript(INIT);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(String(e).slice(0, 160)));
    const warmed = { v: false };
    for (const tab of TABS) {
      if (await openTab(page, pid, tab, warmed)) {
        for (const w of WIDTHS) {
          try { await runTab(page, tab, w); } catch (e) { ok(`${tab}@${w} 执行`, false, why(e)); }
        }
      }
    }
    ok('Z-01 全程无页面脚本错误', errors.length === 0, errors.slice(0, 3));
    await ctx.close();
  } finally {
    await browser.close().catch(() => {});
  }
}

killTree(server.pid);
await new Promise((r) => setTimeout(r, 1500));
try {
  rmSync(TMP, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
} catch {
  lines.push(`[WARN] 临时目录未回收（服务句柄释放滞后，可手动删除）：${TMP}`);
}

const verdict = [
  `T06019 说明图标窄屏门：PASS=${pass} FAIL=${fail} BLOCKED=${blocked}`,
  `页签=${TABS.length} 宽度=${WIDTHS.join('/')}`,
  '', ...lines, '',
  `BLOCKED 清单（未渲染该图标的子页，属正常覆盖边界）：${blocked}`,
].join('\n');
const written = writeGateResults(OUT_DIR, 't06019-settings-help-narrow', verdict, { port: PORT, dataDir: TMP });
console.log(`\n${verdict.split('\n').slice(0, 2).join('\n')}`);
console.log(`门结果：${written}`);
if (fail > 0) process.exitCode = 1;
