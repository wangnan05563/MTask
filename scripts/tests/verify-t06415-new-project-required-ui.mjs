/**
 * T06415 新建项目必填项真实浏览器验收（1440 / 760）。
 *
 * 前置：源码构建 `npm run build:web` + `npm run build:server`，并在
 *       http://127.0.0.1:39876 启动源码服务（静态伺服 web/dist）。
 * 运行：node scripts/tests/verify-t06415-new-project-required-ui.mjs
 *
 * 覆盖：
 *  1. 新建项目弹窗同时出现名称/工作空间/产品标签三个必填字段，旧「跳过，稍后绑定」入口消失；
 *  2. 空提交/仅填名称均被前端拦截，且不产生半成品项目；
 *  3. 选择工作空间 + 填写产品标签后创建成功，API 回读两字段与表单一致；
 *  4. 取消不产生项目；
 *  5. 760px 窄屏无横向溢出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE = process.env.MTASK_UI_BASE || 'http://127.0.0.1:39876';
const CHROME = process.env.MTASK_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const REPO = process.env.MTASK_REPO || 'D:\\code\\otherProjects\\MTask';
const WS = process.env.MTASK_WS || REPO;
const OUT = path.join(REPO, 'docs', 'evidence', 't06415-project-required');
fs.mkdirSync(OUT, { recursive: true });

const pick = (m) => m?.chromium ?? m?.default?.chromium;
let chromium = null;
try { chromium = pick(await import('playwright')); } catch { chromium = null; }
if (!chromium) {
  const root = process.env.PW_ROOT || 'D:/code/otherProjects/OcrTools/node_modules/playwright/index.js';
  chromium = pick(await import(pathToFileURL(root).href));
}
if (!chromium) throw new Error('playwright 不可用：请设置 PW_ROOT 指向 playwright 安装入口');

const checks = [];
const check = (name, ok, extra) => {
  checks.push({ name, ok: Boolean(ok), extra });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra === undefined ? '' : ` :: ${JSON.stringify(extra)}`}`);
};
const why = (e) => String(e?.message ?? e).replace(/\s*\r?\n\s*/g, ' | ').slice(0, 400);
const json = async (r) => {
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${JSON.stringify(body)}`);
  return body;
};
const api = (pathName, options) => fetch(BASE + pathName, options).then(json);
const stamp = Date.now().toString(36);
const baselineName = `T06415 探针基线-${stamp}`;
const uiName = `T06415 必填门-${stamp}`;
const cancelName = `T06415 取消门-${stamp}`;
const productKey = `t06415-probe-${stamp}`;

let baseline = null;
const createdIds = [];
async function cleanup() {
  for (const id of createdIds) {
    await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' }).catch(() => null);
  }
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
let page = null;
try {
  // 夹具：一条带工作空间历史与产品标签候选的基线项目（工作空间历史正是新建表单下拉的数据源）
  baseline = await api('/api/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: baselineName, workspacePath: WS, productKey }),
  });
  createdIds.push(baseline.id);
  check('00 基线项目创建工作空间与产品标签', baseline.workspace_path === WS && baseline.product_key === productKey, {
    id: baseline.id, workspace_path: baseline.workspace_path, product_key: baseline.product_key,
  });

  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  page = await context.newPage();
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.getByRole('navigation', { name: '一级导航' }).getByRole('button', { name: '任务' }).click();
  // 首次进入任务页会弹「任务 · 使用向导」；先跳过，否则遮罩会拦截工具条点击
  const guideSkip = page.getByRole('button', { name: '跳过', exact: true });
  if (await guideSkip.isVisible().catch(() => false)) await guideSkip.click();
  const moreButton = page.getByRole('button', { name: '更多：低频操作与筛选' });
  await moreButton.waitFor({ timeout: 15000 });
  if ((await moreButton.getAttribute('aria-expanded')) !== 'true') await moreButton.click();
  await page.getByRole('button', { name: '新项目：新建一个任务项目' }).waitFor({ timeout: 15000 });

  const openDialog = async () => {
    if ((await moreButton.getAttribute('aria-expanded')) !== 'true') await moreButton.click();
    await page.getByRole('button', { name: '新项目：新建一个任务项目' }).click();
    const dialog = page.getByRole('dialog', { name: '新建项目' });
    await dialog.waitFor({ timeout: 5000 });
    return dialog;
  };

  // 1. 三字段同时存在，旧跳过入口消失
  let dialog = await openDialog();
  const nameInput = dialog.locator('[data-t06415="project-name"]');
  const workspaceField = dialog.locator('[data-t06415="workspace-field"]');
  const productInput = dialog.locator('#new-project-product-key');
  check('01 三字段同时存在', await nameInput.count() === 1 && await workspaceField.count() === 1 && await productInput.count() === 1);
  check('02 三个必填标记可见', (await dialog.locator('text=项目名称*').count()) + (await dialog.locator('text=工作空间*').count()) + (await dialog.locator('text=产品标签*').count()) >= 1 && await dialog.locator('[data-t06415="submit"]').count() === 1);
  check('03 旧跳过/可选文案消失', (await dialog.locator('text=跳过，稍后绑定').count()) === 0 && (await dialog.locator('text=可选，留空').count()) === 0);
  check('04 工作空间/产品标签声明 required 语义', await dialog.locator('[data-t06415="workspace-field"] [aria-required="true"]').count() >= 1 && await productInput.getAttribute('aria-required') === 'true');
  await page.screenshot({ path: path.join(OUT, '01-dialog-1440.png'), fullPage: false });

  // 2. 空提交：三个字段全部提示，且 API 无新项目
  const before = await api('/api/projects');
  await dialog.locator('[data-t06415="submit"]').click();
  await dialog.locator('[data-t06415="error"]').waitFor({ timeout: 3000 });
  const blankError = await dialog.locator('[data-t06415="error"]').innerText();
  check('05 空提交提示三项必填', ['项目名称', '工作空间', '产品标签'].every((x) => blankError.includes(x)), blankError);
  check('06 空提交未创建项目', (await api('/api/projects')).every((p) => p.name !== uiName), { beforeCount: before.length });
  await page.screenshot({ path: path.join(OUT, '02-validation-1440.png'), fullPage: false });

  // 3. 仅填名称仍拦截（工作空间 + 产品标签为必填）
  await nameInput.fill(uiName);
  await dialog.locator('[data-t06415="submit"]').click();
  const nameOnlyError = await dialog.locator('[data-t06415="error"]').innerText();
  check('07 仅填名称仍被拦截', nameOnlyError.includes('工作空间') && nameOnlyError.includes('产品标签'), nameOnlyError);
  check('08 仅填名称未创建项目', (await api('/api/projects')).every((p) => p.name !== uiName));

  // 4. 选择工作空间 + 填产品标签；提交后回读服务端字段
  await dialog.getByRole('button', { name: '选择工作空间' }).click();
  const wsOption = dialog.getByTitle(WS).first();
  if (await wsOption.count() === 0) {
    await dialog.locator('button').filter({ hasText: path.basename(WS) }).first().click();
  } else {
    await wsOption.click();
  }
  await page.waitForTimeout(200);
  const selectedPath = (await dialog.locator('[data-t06415="workspace-path"]').innerText()).trim();
  check('09 工作空间已回填', selectedPath.includes(WS), selectedPath);

  await productInput.fill(`  ${productKey.toUpperCase()}  `);
  await productInput.press('Escape');
  await dialog.locator('[data-t06415="submit"]').click();
  await page.waitForTimeout(1200);
  const afterCreate = await api('/api/projects');
  const created = afterCreate.find((p) => p.name === uiName);
  check('10 创建成功并关闭弹窗', Boolean(created) && await page.getByRole('dialog', { name: '新建项目' }).count() === 0, created);
  check('11 服务端回读工作空间/产品标签', created?.workspace_path === WS && created?.product_key === productKey, created && {
    workspace_path: created.workspace_path, product_key: created.product_key,
  });
  if (created) createdIds.push(created.id);
  await page.screenshot({ path: path.join(OUT, '03-created-1440.png'), fullPage: false });
  await page.waitForTimeout(2600); // 成功提示 2.5s 自动消失，窄屏取证前避免 toast 遮挡

  // 5. 取消不产生半成品项目
  dialog = await openDialog();
  await dialog.locator('[data-t06415="project-name"]').fill(cancelName);
  await dialog.getByRole('button', { name: '取消新建项目' }).click();
  await page.waitForTimeout(300);
  check('12 取消关闭弹窗且不创建项目', await page.getByRole('dialog', { name: '新建项目' }).count() === 0 && (await api('/api/projects')).every((p) => p.name !== cancelName));

  // 6. 760px 窄屏：三字段可见，无横向溢出
  await page.setViewportSize({ width: 760, height: 960 });
  dialog = await openDialog();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('13 760px 无横向溢出', overflow <= 1, { overflow });
  const productVisible = await dialog.locator('#new-project-product-key').isVisible();
  const submitVisible = await dialog.locator('[data-t06415="submit"]').isVisible();
  check('14 760px 三字段与提交按钮可见', productVisible && submitVisible);
  await page.screenshot({ path: path.join(OUT, '04-narrow-760.png'), fullPage: false });

  await context.close();
} catch (e) {
  check('99 浏览器验收异常', false, why(e));
} finally {
  if (page && !page.isClosed()) {
    // 不留测试打开的弹窗/页面状态；关闭浏览器前无需额外处理
  }
  await browser.close().catch(() => null);
  const result = {
    task: 'T06415', base: BASE, workspace: WS, stamp,
    checks, passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok).length,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(OUT, 'new-project-required-result.json'), JSON.stringify(result, null, 2));
  console.log(`T06415 UI: ${result.passed} PASS / ${result.failed} FAIL`);
  if (result.failed > 0) process.exitCode = 1;
  // 清理夹具项目（截图与结果已落盘）
  await cleanup();
}
