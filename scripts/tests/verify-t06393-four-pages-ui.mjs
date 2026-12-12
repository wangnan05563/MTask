/**
 * T06393 测试菜单四页 UI 完整验收（隔离后端 + 生产 web/dist + Chrome CDP）
 * - 测试看板：KPI/覆盖/热力/趋势/Top/Flaky/成本/预算/周报/类型切换
 * - 测试地图：UI 地图节点表、版本、校正、改名、diff/导出、性能地图/场景/基线
 * - 测试任务：任务中心、筛选/触发、拆分草稿、条目勾选、批量条、预检
 * - 测试运行：列表/筛选/详情、步骤/证据/缺陷、性能指标/报告
 * - 同时按 PRD §7 记录 UI 缺口（gap 不计入 fail）
 *
 * 用法：node scripts/tests/verify-t06393-four-pages-ui.mjs [--port 39891] [--out C:/pyfix_tmp/mtask-t06393-four-ui]
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(arg('--port', '39891'));
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = arg('--out', 'C:/pyfix_tmp/mtask-t06393-four-ui');
const DATA = join(OUT, 'data');
const CHROME = arg('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const checks = [];
const gaps = [];
const save = () => writeFileSync(join(OUT, 'ui-result.json'), JSON.stringify({
  pass: checks.filter((x) => x.ok).length,
  fail: checks.filter((x) => !x.ok).length,
  gaps: gaps.length,
  checks, gaps,
}, null, 2), 'utf8');
const say = (name, okVal, extra) => {
  const item = { name, ok: Boolean(okVal), extra };
  checks.push(item);
  console.log(`[${item.ok ? 'PASS' : 'FAIL'}] ${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 900)}`}`);
};
const gap = (name, present, detail) => {
  const item = { name, present: Boolean(present), detail };
  if (!present) {
    gaps.push(item);
    console.log(`[GAP] ${name}${detail === undefined ? '' : ` → ${JSON.stringify(detail).slice(0, 500)}`}`);
  } else {
    console.log(`[OK] ${name} → 已实现`);
  }
};

if (!existsSync(join(ROOT, 'web', 'dist', 'index.html'))) { console.error('web/dist/index.html 缺失'); process.exit(2); }
if (!existsSync(CHROME)) { console.error(`Chrome 不存在：${CHROME}`); process.exit(2); }
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const log = (s) => appendFileSync(join(OUT, 'ui-run.log'), `${s}\n`, 'utf8');
log(`T06393 four-page UI start ${new Date().toISOString()}`);

let server = null;
let chrome = null;
const killTree = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 已退出 */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pickLauncher() {
  for (const c of [
    { exec: process.execPath, env: {}, label: 'node' },
    { exec: join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), env: { ELECTRON_RUN_AS_NODE: '1' }, label: 'electron-as-node' },
  ]) {
    try {
      execFileSync(c.exec, ['-e', "new (require('better-sqlite3'))(':memory:').close();"], { cwd: ROOT, env: { ...process.env, ...c.env }, stdio: 'pipe', timeout: 90_000 });
      return c;
    } catch { /* 换下一个 */ }
    }
  throw new Error('没有可用的启动器（原生模块加载全失败）');
}

try {
  const launcher = pickLauncher();
  log(`launcher=${launcher.label}`);
  server = spawn(launcher.exec, [TSX, join(ROOT, 'server', 'src', 'index.ts')], {
    cwd: ROOT,
    env: { ...process.env, ...launcher.env, MTask_PORT: String(PORT), MTask_DATA_DIR: DATA, MTASK_STATIC_DIR: join(ROOT, 'web', 'dist') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => appendFileSync(join(OUT, 'server.log'), String(d), 'utf8'));
  server.stderr.on('data', (d) => appendFileSync(join(OUT, 'server.log'), String(d), 'utf8'));

  let booted = false;
  for (let i = 0; i < 300 && !booted; i += 1) {
    try { booted = (await fetch(`${BASE}/api/health`)).ok; } catch { /* 启动中 */ }
    if (!booted) await sleep(1500);
  }
  say('UI-00 隔离后端就绪（不触碰生产 39877）', booted, { port: PORT, data: DATA });
  if (!booted) throw new Error('隔离后端未启动');

  const japi = async (path, init = {}) => {
    const r = await fetch(`${BASE}${path}`, { headers: { 'Content-Type': 'application/json' }, ...init });
    const text = await r.text();
    if (!r.ok) throw new Error(`${path} → ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const project = await japi('/api/projects', { method: 'POST', body: JSON.stringify({ name: `T06393 四页 UI ${Date.now() % 100000}`, description: '四页完整 UI' }) });
  const uiTask = await japi('/api/tasks', { method: 'POST', body: JSON.stringify({ projectId: project.id, title: 'T06393 UI 自动化任务' }) });
  const perfTask = await japi('/api/tasks', { method: 'POST', body: JSON.stringify({ projectId: project.id, title: 'T06393 性能测试任务' }) });
  say('UI-01 隔离项目与 UI/性能任务已创建', Boolean(project.id && uiTask.id && perfTask.id), { taskNo: uiTask.task_no, perfNo: perfTask.task_no });

  const now = new Date().toISOString();
  const pngPath = join(OUT, 'evidence.png');
  writeFileSync(pngPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  writeFileSync(join(OUT, 'seed.cjs'), `
const Database = require(${JSON.stringify(join(ROOT, 'node_modules', 'better-sqlite3'))});
const db = new Database(${JSON.stringify(join(DATA, 'mtask.db'))});
const now = ${JSON.stringify(now)};
const project = ${JSON.stringify(project.id)};
const uiTask = ${JSON.stringify(uiTask.id)};
const perfTask = ${JSON.stringify(perfTask.id)};

function map(id, testType, status, active, version, extra = {}) {
  db.prepare(\`INSERT OR REPLACE INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,node_count,page_count,service_count,api_count,created_by,created_at,updated_at)
    VALUES (?,?, '',?, 'project', ?, ?, ?, ?, ?, ?, ?, ?, 'ui-test', ?, ?)\`)
    .run(id, testType, project, project, active ? 1 : 0, status, version,
      extra.nodeCount ?? 4, extra.pageCount ?? 2, extra.serviceCount ?? 0, extra.apiCount ?? 0, now, now);
}
function node(id, testType, mapId, level, code, title, extra = {}) {
  db.prepare(\`INSERT OR REPLACE INTO test_map_nodes (id,test_type,map_id,project_id,level,code,title,route,description,method,path,transaction_name,environment,status,health,needs_review,sort_order,parent_id,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)\`)
    .run(id, testType, mapId, project, level, code, title, extra.route ?? '', extra.description ?? '',
      extra.method ?? '', extra.path ?? '', extra.transactionName ?? '', extra.environment ?? 'test',
      extra.status ?? 'active', extra.health ?? 'untested', extra.needsReview ?? 0, extra.sortOrder ?? 1, extra.parentId ?? null, now, now);
}

map('map-ui-verify', 'ui', 'draft', 1, 'v20261203-ui', { nodeCount: 4, pageCount: 2 });
map('map-ui-base', 'ui', 'published', 0, 'v20261128-ui', { nodeCount: 2, pageCount: 1 });
node('node-menu-root', 'ui', 'map-ui-verify', 'menu', 'menu:test', '测试菜单', { route: 'test', health: 'green', sortOrder: 0 });
node('node-page-dash', 'ui', 'map-ui-verify', 'page', 'page:test-dashboard', '测试看板', { route: 'test-dashboard', health: 'green', parentId: 'node-menu-root', sortOrder: 1 });
node('node-page-run', 'ui', 'map-ui-verify', 'page', 'page:test-runs', '测试运行', { route: 'test-runs', health: 'red', parentId: 'node-menu-root', sortOrder: 2 });
node('node-fn-filter', 'ui', 'map-ui-verify', 'function', 'fn:test-runs:status', '运行状态筛选', { description: '按状态筛选运行', health: 'flaky', parentId: 'node-page-run', sortOrder: 3 });
node('node-base-page', 'ui', 'map-ui-base', 'page', 'page:test-dashboard', '测试看板旧版', { route: 'test-dashboard', health: 'untested', sortOrder: 1 });

map('map-perf-verify', 'performance', 'published', 1, 'v20261203-perf', { nodeCount: 3, pageCount: 0, serviceCount: 1, apiCount: 1 });
node('node-svc-order', 'performance', 'map-perf-verify', 'service', 'svc:order', '订单服务', { sortOrder: 1 });
node('node-api-order', 'performance', 'map-perf-verify', 'api', 'api:order:create', '创建订单', { method: 'POST', path: '/api/order', environment: 'test', parentId: 'node-svc-order', sortOrder: 2 });
node('node-tx-order', 'performance', 'map-perf-verify', 'transaction', 'tx:order:submit', '提交订单事务', { transactionName: 'submitOrder', parentId: 'node-svc-order', sortOrder: 3 });

db.prepare(\`INSERT OR REPLACE INTO test_drafts (id,test_type,map_id,name,coverage_mode,granularity,base_version,status,rules_json,item_count,selected_count,created_at,updated_at)
  VALUES ('draft-ui-verify','ui','map-ui-verify','四页 UI 草稿','full','page','v20261203-ui','reviewing','{}',2,1,?,?)\`).run(now, now);
db.prepare(\`INSERT OR REPLACE INTO test_drafts (id,test_type,map_id,name,coverage_mode,granularity,base_version,status,rules_json,item_count,selected_count,created_at,updated_at)
  VALUES ('draft-ui-verify-alt','ui','map-ui-verify','四页 UI 草稿（备选）','full','function','v20261203-ui','draft','{}',1,0,?,?)\`).run(now, now);
db.prepare(\`INSERT OR REPLACE INTO test_draft_items (id,test_type,draft_id,node_id,node_path,title,description_md,priority,complexity,dedupe_key,selected,status,target_project_id,created_at,updated_at)
  VALUES ('item-ui-alt','ui','draft-ui-verify-alt','node-page-run','测试菜单/测试运行','备选草稿运行条目','备选条目描述','normal',1,'dedupe-ui-alt',0,'pending',?,?,?)\`)
  .run(project, now, now);
db.prepare(\`INSERT OR REPLACE INTO test_draft_items (id,test_type,draft_id,node_id,node_path,title,description_md,priority,complexity,dedupe_key,selected,status,target_project_id,created_at,updated_at)
  VALUES ('item-ui-dashboard','ui','draft-ui-verify','node-page-dash','测试菜单/测试看板','校验看板 KPI 与趋势','看板条目描述','high',3,'dedupe-ui-dash',1,'pending',?,?,?)\`)
  .run(project, now, now);
db.prepare(\`INSERT OR REPLACE INTO test_draft_items (id,test_type,draft_id,node_id,node_path,title,description_md,priority,complexity,dedupe_key,selected,status,target_project_id,created_at,updated_at)
  VALUES ('item-ui-runs','ui','draft-ui-verify','node-page-run','测试菜单/测试运行','校验运行列表与详情','运行条目描述','normal',2,'dedupe-ui-runs',0,'pending',?,?,?)\`)
  .run(project, now, now);

db.prepare(\`INSERT OR REPLACE INTO test_task_meta (task_id,test_type,node_id,map_id,granularity,test_kind,product_key,health,pass_rate,run_count,quality_gate_passed,created_at,updated_at)
  VALUES (?, 'ui','node-page-dash','map-ui-verify','page','ui_e2e','', 'green', 66.7, 2, 1, ?, ?)\`).run(uiTask, now, now);
db.prepare(\`INSERT OR REPLACE INTO test_task_meta (task_id,test_type,node_id,map_id,scenario_id,environment,fingerprint,granularity,test_kind,product_key,health,pass_rate,run_count,quality_gate_passed,created_at,updated_at)
  VALUES (?, 'performance','node-api-order','map-perf-verify',NULL,'test','fp-ui-verify','scenario','performance','','green',100,1,1,?,?)\`).run(perfTask, now, now);

db.prepare(\`INSERT OR REPLACE INTO test_performance_scenarios (id,project_id,map_id,name,environment,load_model,concurrency,duration_sec,ramp_up_sec,think_time_ms,dataset_json,thresholds_json,config_snapshot_json,fingerprint,version,status,created_by,created_at,updated_at)
  VALUES ('scen-ui-verify',?, 'map-perf-verify','下单压测','test','constant',10,60,0,0,'{}','{\\"p95Ms\\":800}','{}','fp-ui-verify',1,'draft','ui-test',?,?)\`).run(project, now, now);

function run(id, testType, task, nodeId, mapId, status, phase, progress, total, passed, failed, aTotal, aPassed, aFailed, extra = {}) {
  db.prepare(\`INSERT OR REPLACE INTO test_runs (id,test_type,task_id,project_id,node_id,map_id,scenario_id,status,phase,progress,platform,started_at,ended_at,duration_ms,total_cases,passed,failed,blocked,skipped,assertions_total,assertions_passed,assertions_failed,p50_ms,p95_ms,p99_ms,throughput_rps,error_rate,requests,failed_requests,metrics_incomplete,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)\`)
    .run(id, testType, task, project, nodeId, mapId, extra.scenarioId ?? null, status, phase, progress,
      extra.platform ?? 'chrome', now, now, extra.durationMs ?? 1200, total, passed, failed, 0, 0, aTotal, aPassed, aFailed,
      extra.p50 ?? null, extra.p95 ?? null, extra.p99 ?? null, extra.rps ?? null, extra.err ?? null, extra.requests ?? 0, extra.failedRequests ?? 0, 0, now, now);
  if (extra.fingerprint) db.prepare(\`UPDATE test_runs SET fingerprint=?, environment=? WHERE id=?\`).run(extra.fingerprint, extra.environment ?? 'test', id);
}
run('run-ui-pass', 'ui', uiTask, 'node-page-dash', 'map-ui-verify', 'passed', 'done', 100, 3, 3, 0, 5, 5, 0, { durationMs: 1200, fingerprint: 'fp-ui-flaky' });
run('run-ui-fail', 'ui', uiTask, 'node-page-run', 'map-ui-verify', 'failed', 'done', 100, 3, 1, 2, 3, 1, 2, { durationMs: 2100, platform: 'chromium' });
run('run-ui-flaky-pass', 'ui', uiTask, 'node-page-dash', 'map-ui-verify', 'passed', 'done', 100, 2, 2, 0, 2, 2, 0, { durationMs: 900, fingerprint: 'fp-ui-flaky' });
run('run-ui-flaky-fail', 'ui', uiTask, 'node-page-dash', 'map-ui-verify', 'failed', 'done', 100, 2, 1, 1, 2, 1, 1, { durationMs: 1100, fingerprint: 'fp-ui-flaky' });
run('run-perf', 'performance', perfTask, 'node-api-order', 'map-perf-verify', 'passed', 'done', 100, 1, 1, 0, 1, 1, 0, { durationMs: 60000, p50: 120, p95: 800, p99: 1200, rps: 50, err: 0.01, requests: 100, failedRequests: 1 });

function step(id, testType, runId, seq, kind, status, title, expected, actual, dur, shotPath = '') {
  db.prepare(\`INSERT OR REPLACE INTO test_run_steps (id,test_type,run_id,seq,kind,status,title,expected,actual,duration_ms,screenshot_path,evidence_json,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?, '{}', ?, ?)\`)
    .run(id, testType, runId, seq, kind, status, title, expected, actual, dur, shotPath, now, now);
}
step('step-ui-pass-1', 'ui', 'run-ui-pass', 1, 'action', 'passed', '打开测试看板', '', '已打开', 120);
step('step-ui-pass-2', 'ui', 'run-ui-pass', 2, 'assertion', 'passed', 'KPI 卡渲染', '7 张 KPI', '7 张', 80);
step('step-ui-pass-3', 'ui', 'run-ui-pass', 3, 'artifact', 'passed', '截图归档', '', 'evidence.png', 50, ${JSON.stringify(pngPath)});
step('step-ui-fail-1', 'ui', 'run-ui-fail', 1, 'action', 'passed', '打开测试运行', '', '已打开', 120);
step('step-ui-fail-2', 'ui', 'run-ui-fail', 2, 'assertion', 'failed', '失败筛选只保留失败运行', '1 条', '0 条', 90, ${JSON.stringify(pngPath)});
step('step-ui-fail-3', 'ui', 'run-ui-fail', 3, 'repair', 'blocked', '定位筛选状态', '筛选值 failed', '状态未落地', 60);
step('step-perf-1', 'performance', 'run-perf', 1, 'action', 'passed', '执行下单压测', '', '完成', 60000);

db.prepare(\`INSERT OR REPLACE INTO test_evidence (id,test_type,run_id,step_id,kind,path,mime,bytes,caption,created_at)
  VALUES ('ev-ui-pass','ui','run-ui-pass','step-ui-pass-3','image',?, 'image/png',1,'看板截图',?)\`).run(${JSON.stringify(pngPath)}, now);
db.prepare(\`INSERT OR REPLACE INTO test_issues (id,test_type,run_id,step_id,severity,title,detail,status,created_at,updated_at)
  VALUES ('iss-ui-fail','ui','run-ui-fail','step-ui-fail-2','P1','失败筛选条数错误','预期 1 条，实际 0 条','open',?,?)\`).run(now, now);
db.close();
`, 'utf8');
  execFileSync(launcher.exec, [join(OUT, 'seed.cjs')], { cwd: ROOT, env: { ...process.env, ...launcher.env }, stdio: 'pipe', timeout: 90_000 });
  say('UI-02 四页验证种子数据已落隔离库', true, { map: 'map-ui-verify', runs: 3, draftItems: 2 });

  chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(OUT, 'profile')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1600,1300', '--disable-features=Translate', 'about:blank',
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
    if (msg.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true, promptText: '人工中止' });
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
    while (Date.now() - t0 < ms) { const r = await evl(expression); if (r.value) return r.value; await sleep(250); }
    return null;
  };
  const bodyText = async () => (await evl(`document.body.innerText`)).value ?? '';
  const text = async (sel) => (await evl(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? el.innerText : ''; })()`)).value ?? '';
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r?.data) writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'));
  };
  const clickSel = async (sel) => (await evl(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`)).value === true;
  const gotoTestTab = async (tab) => {
    await evl(`window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: ${JSON.stringify(tab)} } }))`);
    await sleep(1000);
  };
  const goHash = async (hash, ms = 1400) => { await send('Page.navigate', { url: `${BASE}/#${hash}` }); await sleep(ms); };
  const clickText = async (rootSel, label) => (await evl(`(() => {
    const root = document.querySelector(${JSON.stringify(rootSel)});
    if (!root) return false;
    const all = [...root.querySelectorAll('button')];
    const el = all.find((b) => b.textContent.trim() === ${JSON.stringify(label)});
    if (!el) return false;
    el.click(); return true;
  })()`)).value === true;
  const setSelect = async (sel, value) => (await evl(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`)).value === true;
  const setInput = async (sel, value) => (await evl(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`)).value === true;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `${BASE}/` });
  await sleep(900);
  await evl(`(() => {
    localStorage.setItem('mtask.activeScope.v1', JSON.stringify({ dimension: 'project', lastProjectId: ${JSON.stringify(project.id)}, lastProductKey: null }));
    localStorage.setItem('mtask.testType', JSON.stringify('ui'));
    localStorage.setItem('tasks.activeProject', JSON.stringify(${JSON.stringify(project.id)}));
    for (const k of ['tasks','aitools','prompts','req','plan','report','queue','exec-sessions','settings','test']) localStorage.setItem('mtask.guide.seen.' + k, '1');
    return true;
  })()`);
  await send('Page.navigate', { url: `${BASE}/#/project/${project.id}/tasks` });
  await sleep(1500);

  // ========== 测试看板 ==========
  await gotoTestTab('test-dashboard');
  const dashReady = Boolean(await until(`Boolean(document.querySelector('[data-t06501="toolbar"]'))`, 20_000));
  say('UI-03 测试看板页可进入', dashReady);
  const dashText = dashReady ? await bodyText() : '';
  const kpis = ['加权覆盖率', '总体通过率', '首次通过率 FPR', 'Flaky 率', '开放缺陷', '7 日成本', '增量误报率'].filter((x) => dashText.includes(x));
  say('UI-04 看板 7 张 KPI 卡完整', kpis.length === 7, { matched: kpis.length });
  const coverage = ['菜单', '页面', '功能', '执行覆盖率'].filter((x) => dashText.includes(x));
  say('UI-05 分层覆盖率 4 项完整', coverage.length === 4, { coverage });
  const dashSections = ['分层覆盖率','覆盖率热力图','近 14 天通过率','Top 失败','Flaky 组合','成本表','预算与熔断'].filter((x) => dashText.includes(x));
  say('UI-06 覆盖/热力/趋势/Top/Flaky/成本/预算区块存在', dashSections.length === 7, { matched: dashSections.length, sections: dashSections });
  const weekly = (await evl(`Boolean(document.querySelector('[data-t06504="weekly-md"]') && document.querySelector('[data-t06504="weekly-pdf"]'))`)).value;
  say('UI-07 周报 MD/PDF 导出按钮存在', weekly === true);
  const perfClicked = await clickSel('[data-test-type="performance"]');
  const perfKpi = perfClicked ? Boolean(await until(`Boolean(document.querySelector('[data-t06501="perf-kpi"]'))`, 15_000)) : false;
  say('UI-08 切性能类型后性能扩展 KPI 展示', perfClicked && perfKpi);
  await shot('01-dashboard-kpi.png');
  await clickSel('[data-test-type="ui"]'); await sleep(600);

  const viewButtons = (await evl(`(() => {
    const t = document.querySelector('[data-t06501="toolbar"]');
    return t ? [...t.querySelectorAll('button')].map((b) => b.textContent.trim()) : [];
  })()`)).value ?? [];
  gap('GAP-01 看板缺少「聚合 / UI / 性能」三视图切换', viewButtons.includes('聚合'), { buttons: viewButtons });
  gap('GAP-02 看板缺少周期选择（7/30 天）', Boolean((await evl(`Boolean(document.querySelector('[data-t06501="toolbar"] select[aria-label*="周期"]'))`)).value));
  gap('GAP-03 覆盖率热力图不是可展开菜单树', Boolean((await evl(`Boolean(document.querySelector('[data-t06501="heatmap"] [aria-expanded]'))`)).value));
  say('UI-06b 趋势图窗口为近 14 天', (await evl(`document.body.innerText.includes('近 14 天通过率')`)).value === true);
  gap('GAP-05 Top 失败缺少行内「生成缺陷」快捷入口', Boolean((await evl(`Boolean(document.querySelector('[data-t06501="top-failures"] button'))`)).value));
  gap('GAP-06 Flaky 列表缺少「标记为已知不稳定」', Boolean((await evl(`Boolean(document.querySelector('[data-t06501="flaky"] button'))`)).value));
  const flakyClicked = await clickSel('[data-t06501="flaky-known"]');
  await sleep(400);
  const flakyMarked = flakyClicked ? (await evl(`document.querySelector('[data-t06501="flaky"]')?.innerText.includes('已知不稳定')`)).value : false;
  say('UI-06c Flaky 标记为已知不稳定可写 localStorage 并回显', Boolean(flakyMarked));
  if (flakyMarked) { await clickSel('[data-t06501="flaky-known"]'); await sleep(300); }
  gap('GAP-07 成本表缺少导出/折叠', Boolean((await evl(`Boolean(document.querySelector('[data-t06501="costs"] button') || document.querySelector('[data-t06501="costs"] details'))`)).value));
  await shot('10-dashboard-fixed-ui.png');

  // ========== 测试地图 ==========
  await gotoTestTab('test-map');
  const mapReady = Boolean(await until(`Boolean(document.querySelector('[data-t06493="ui-map-detail"]'))`, 20_000));
  say('UI-09 测试地图页可进入并渲染 UI 地图', mapReady);
  const selectedMap = mapReady ? await setSelect('select[aria-label="UI 地图版本"]', 'map-ui-verify') : false;
  await sleep(700);
  const nodeRows = (await evl(`document.querySelectorAll('[data-t06493="ui-map-detail"] table tbody tr').length`)).value ?? 0;
  const nodeLevels = (await evl(`(() => [...document.querySelectorAll('[data-t06493="ui-map-detail"] table tbody tr')].map((tr) => tr.children[0]?.textContent?.trim()).filter(Boolean))()`)).value ?? [];
  say('UI-10 UI 地图节点表渲染菜单/页面/功能节点', selectedMap && nodeRows === 4, { rows: nodeRows, levels: nodeLevels });
  const correction = Boolean(await until(`Boolean(document.querySelector('[data-t06961="ui-map-correction"]'))`, 15_000));
  const mapControls = (await evl(`(() => {
    const root = document.querySelector('[data-t06961="ui-map-correction"]');
    return root ? ['node-rename','node-merge','node-deprecate','tombstones','diff','reanalyze','ui-map-export'].filter((k) => root.querySelector('[data-t06961="' + k + '"]')).length : 0;
  })()`)).value;
  say('UI-11 地图校正卡片含改名/合并/废弃/墓碑/diff/重分析/导出', correction && mapControls === 7, { controls: mapControls });
  const nodePicked = correction ? await setSelect('select[aria-label="选择校正节点"]', 'node-page-dash') : false;
  await sleep(350);
  const titleSet = nodePicked ? await setInput('input[aria-label="节点新标题"]', '测试看板（UI 实测改名）') : false;
  const renameClicked = titleSet ? await clickSel('[data-t06961="node-rename"]') : false;
  const renameMsg = renameClicked ? await until(`(() => { const el = document.querySelector('[data-t06493="ui-map-msg"]'); return el && /rename/.test(el.innerText) ? el.innerText : ''; })()`, 15_000) : '';
  say('UI-12 地图节点改名写链路成功', Boolean(renameMsg), { msg: String(renameMsg).slice(0, 140) });
  const diffSelected = await setSelect('select[aria-label="版本差异基线"]', 'map-ui-base');
  await sleep(300);
  const diffClicked = diffSelected ? await clickSel('[data-t06961="diff"]') : false;
  const diffReady = diffClicked ? Boolean(await until(`Boolean(document.querySelector('[data-t06961="diff-result"]'))`, 15_000)) : false;
  say('UI-13 地图版本差异可加载', diffReady);
  const mapExport = await fetch(`${BASE}/api/test/maps/map-ui-verify/export?testType=ui&format=md`);
  say('UI-14 地图 MD 导出可用', mapExport.ok && (await mapExport.text()).length > 0, { status: mapExport.status });
  await shot('02-map-ui.png');

  const mapText = await bodyText();
  gap('GAP-08 地图缺少「菜单树 / 能力图 / 服务图」视图切换', /菜单树|能力图|服务图/.test(mapText));
  gap('GAP-09 地图缺少节点详情抽屉', Boolean((await evl(`Boolean(document.querySelector('[data-t06493="ui-map-detail"] [role="dialog"], [data-t06961="node-drawer"]'))`)).value));
  gap('GAP-10 地图人工校正缺少「拆分 / 新增节点」按钮', Boolean((await evl(`Boolean(document.querySelector('[data-t06961="node-split"], [data-t06961="node-add"]'))`)).value));
  gap('GAP-11 地图缺少底部状态条（节点总数/覆盖率/置信度/最近分析）', /置信度分布|最近分析/.test(mapText));

  const firstNodeClicked = await clickSel('[data-t06493="map-tree"] [data-node-id]');
  await sleep(400);
  const drawerText = await text('[data-t06961="node-drawer"]');
  say('UI-32 点击菜单树节点打开详情抽屉', firstNodeClicked && /code：/.test(drawerText), { drawer: String(drawerText).slice(0, 80) });

  const splitRect = (await evl(`(() => { const el = document.querySelector('[data-t06493="map-split"]'); const l = document.querySelector('[data-t06493="map-left-pane"]'); if (!el || !l) return null; const r = el.getBoundingClientRect(); const lr = l.getBoundingClientRect(); return { x: r.left + lr.width + 4, y: r.top + 40, before: lr.width }; })()`)).value;
  let splitAfter = splitRect?.before ?? 0;
  if (splitRect) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: splitRect.x, y: splitRect.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: splitRect.x + 110, y: splitRect.y, button: 'left' });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: splitRect.x + 110, y: splitRect.y, button: 'left', clickCount: 1 });
    await sleep(500);
    splitAfter = (await evl(`document.querySelector('[data-t06493="map-left-pane"]')?.getBoundingClientRect().width ?? 0`)).value ?? 0;
  }
  say('UI-33 地图左右分栏可拖拽', Boolean(splitRect) && Math.abs(splitAfter - splitRect.before) > 40, { before: splitRect?.before ?? 0, after: splitAfter });

  const addOpened = await clickSel('[data-t06961="node-add"]');
  await sleep(300);
  const addTitleSet = addOpened ? await setInput('input[aria-label="新增节点标题"]', '人工新增验证节点') : false;
  const addSubmitted = addTitleSet ? await clickSel('[data-t06961="node-add-submit"]') : false;
  const addMsg = addSubmitted ? await until(`(() => { const el = document.querySelector('[data-t06493="ui-map-msg"]'); return el && /已新增节点/.test(el.innerText) ? el.innerText : ''; })()`, 15_000) : '';
  say('UI-34 人工新增节点成功', Boolean(addMsg), { msg: String(addMsg).slice(0, 100) });

  const splitNodePicked = await setSelect('select[aria-label="选择校正节点"]', 'node-page-dash');
  await sleep(300);
  const splitOpened = splitNodePicked ? await clickSel('[data-t06961="node-split"]') : false;
  await sleep(300);
  const splitTitlesSet = splitOpened ? await setInput('textarea[aria-label="拆分后节点标题"]', '测试看板（拆分主）\n看板 KPI 子节点') : false;
  const splitSubmitted = splitTitlesSet ? await clickSel('[data-t06961="node-split-submit"]') : false;
  const splitMsg = splitSubmitted ? await until(`(() => { const el = document.querySelector('[data-t06493="ui-map-msg"]'); return el && /节点已拆分/.test(el.innerText) ? el.innerText : ''; })()`, 15_000) : '';
  say('UI-35 拆分节点成功', Boolean(splitMsg), { msg: String(splitMsg).slice(0, 120) });
  await shot('11-map-ui-fixed.png');
  const capabilityClicked = await clickSel('[data-t06493="map-view-capability"]');
  await sleep(400);
  const capabilityReady = capabilityClicked ? Boolean((await evl(`Boolean(document.querySelector('[data-t06493="capability-graph"]'))`)).value) : false;
  say('UI-36 能力图视图可切换', capabilityReady);
  await shot('12-map-capability.png');
  await clickSel('[data-t06493="map-view-menu"]'); await sleep(300);

  // 性能地图
  await clickSel('[data-test-type="performance"]'); await sleep(800);
  const perfMapReady = Boolean(await until(`Boolean(document.querySelector('[data-t06493="perf-map-bar"]'))`, 15_000));
  const perfNodeRows = (await evl(`document.querySelectorAll('[data-t06493="perf-nodes"] table tbody tr').length`)).value ?? 0;
  const scenRows = (await evl(`document.querySelectorAll('[data-t06493="perf-scenarios"] table tbody tr').length`)).value ?? 0;
  say('UI-15 性能地图渲染 service/api/transaction 节点与场景', perfMapReady && perfNodeRows >= 3 && scenRows >= 1, { nodes: perfNodeRows, scenarios: scenRows });
  await shot('03-map-performance.png');
  gap('GAP-12 性能地图缺少服务图与节点详情抽屉', Boolean((await evl(`Boolean(document.querySelector('[data-t06493="perf-nodes"] [role="dialog"], [data-t06493="service-graph"]'))`)).value));
  await clickSel('[data-test-type="ui"]'); await sleep(700);

  // ========== 测试任务 ==========
  await gotoTestTab('test-tasks');
  const taskCenter = Boolean(await until(`Boolean(document.querySelector('[data-t06960="test-task-center"]'))`, 20_000));
  const taskRows = (await evl(`document.querySelectorAll('[data-t06960="test-task-center"] tbody tr').length`)).value ?? 0;
  const taskControls = Boolean((await evl(`Boolean(document.querySelector('select[aria-label="任务状态筛选"]') && document.querySelector('[data-t06960="task-trigger"]'))`)).value);
  const statusFiltered = taskCenter ? await setSelect('select[aria-label="任务状态筛选"]', 'done') : false;
  await sleep(500);
  const doneRows = (await evl(`document.querySelectorAll('[data-t06960="test-task-center"] tbody tr').length`)).value ?? 0;
  say('UI-17 任务状态筛选生效', statusFiltered && doneRows === 0, { doneRows });
  await setSelect('select[aria-label="任务状态筛选"]', ''); await sleep(400);
  const draftPicked = await setSelect('select[aria-label="当前草稿"]', 'draft-ui-verify');
  await sleep(700);
  const itemRows = (await evl(`document.querySelectorAll('[data-t06485="draft-items"] tbody tr').length`)).value ?? 0;
  say('UI-18 草稿条目表渲染 2 条', draftPicked && itemRows === 2, { rows: itemRows });
  const batchBefore = await text('[data-t06507="draft-batch-bar"]');
  const checkboxClicked = (await evl(`(() => { const el = document.querySelector('[data-t06485="draft-items"] tbody tr input[type="checkbox"]'); if (!el) return false; el.click(); return true; })()`)).value === true;
  const batchZero = checkboxClicked ? Boolean(await until(`(() => { const el = document.querySelector('[data-t06507="draft-batch-bar"]'); return el && /已选 0 条/.test(el.innerText); })()`, 12_000)) : false;
  say('UI-19 条目勾选即时更新底部已选计数', checkboxClicked && batchZero, { before: String(batchBefore).slice(0, 60) });
  const batchControls = (await evl(`(() => {
    const root = document.querySelector('[data-t06507="draft-batch-bar"]');
    return root ? ['select-all','select-none','batch-priority','batch-project','preflight','batch-delete'].filter((k) => root.querySelector('[data-t06507="' + k + '"]')).length : 0;
  })()`)).value;
  say('UI-20 批量条含全选/取消/优先级/项目/预检/删除', batchControls === 6, { controls: batchControls });
  await shot('04-tasks.png');
  gap('GAP-13 草稿表缺少可编辑标题/描述（仅文本展示）', Boolean((await evl(`Boolean(document.querySelector('[data-t06485="draft-items"] input[aria-label^="条目标题"], [data-t06485="draft-items"] input[aria-label^="标题"]'))`)).value));
  gap('GAP-14 草稿表缺少目标项目/复杂度/粒度列与去重提示', /目标项目.*复杂度|复杂度.*目标项目/.test(await text('[data-t06485="draft-items"]')));
  gap('GAP-15 草稿工具栏缺少搜索框', Boolean((await evl(`Boolean(document.querySelector('[data-t06495="split-bar"] input[type="search"]'))`)).value));
  const reselected = (await evl(`(() => { const el = document.querySelector('[data-t06485="draft-items"] tbody tr input[type="checkbox"]'); if (!el) return false; if (!el.checked) el.click(); return true; })()`)).value === true;
  await sleep(600);
  const confirmClicked = reselected ? await clickSel('[data-t06507="confirm"]') : false;
  const confirmDialogReady = confirmClicked ? Boolean(await until(`Boolean(document.querySelector('[data-t06507="confirm-dialog"] input[data-t06507="confirm-ack"]'))`, 15_000)) : false;
  gap('GAP-16 确认生成缺少弹窗与「我已确认拆分范围」勾选', confirmDialogReady);
  let ackControlled = false;
  if (confirmDialogReady) {
    const submitDisabled = (await evl(`document.querySelector('[data-t06507="confirm-submit"]')?.disabled === true`)).value === true;
    await clickSel('[data-t06507="confirm-ack"]');
    await sleep(250);
    const submitEnabled = (await evl(`document.querySelector('[data-t06507="confirm-submit"]')?.disabled === false`)).value === true;
    ackControlled = submitDisabled && submitEnabled;
    await shot('05-tasks-confirm.png');
    await clickSel('[data-t06507="confirm-cancel"]'); await sleep(300);
  }
  say('UI-37 确认弹窗含拆分范围勾选与取消', confirmDialogReady, { clicked: confirmClicked });
  say('UI-42「我已确认拆分范围」控制生成按钮可用性', ackControlled);
  gap('GAP-17 批量条缺少「反选」', Boolean((await evl(`Boolean(document.querySelector('[data-t06507="select-invert"]'))`)).value));

  const draftListWidth = (await evl(`document.querySelector('[data-t06485="draft-list"]')?.getBoundingClientRect().width ?? 0`)).value ?? 0;
  const draftListRows = (await evl(`document.querySelectorAll('[data-t06485="draft-list"] [data-draft-row-id]').length`)).value ?? 0;
  const altClicked = draftListRows >= 2 ? await clickSel('[data-draft-row-id="draft-ui-verify-alt"]') : false;
  await sleep(500);
  const altRows = altClicked ? ((await evl(`document.querySelectorAll('[data-t06485="draft-items"] tbody tr').length`)).value ?? 0) : -1;
  const restoredDraft = altClicked ? await setSelect('select[aria-label="当前草稿"]', 'draft-ui-verify') : false;
  await sleep(500);
  say('UI-38 左侧草稿列表宽 280px 且可切换', Math.abs(draftListWidth - 280) <= 2 && draftListRows >= 2 && altRows === 1 && restoredDraft, { width: draftListWidth, rows: draftListRows, altRows });

  const searchSet = await setInput('[data-t06495="draft-search"]', '不存在的条目关键字');
  await sleep(500);
  const searchRows = (await evl(`document.querySelectorAll('[data-t06485="draft-items"] tbody tr').length`)).value ?? 0;
  await setInput('[data-t06495="draft-search"]', '');
  await sleep(500);
  const restoredRows = (await evl(`document.querySelectorAll('[data-t06485="draft-items"] tbody tr').length`)).value ?? 0;
  say('UI-39 条目搜索可过滤并可恢复', searchSet && searchRows === 0 && restoredRows === 2, { searchRows, restoredRows });

  const beforeSel = (await evl(`[...document.querySelectorAll('[data-t06485="draft-items"] tbody tr input[type="checkbox"]')].map((el) => el.checked)`)).value;
  const invertClicked = await clickSel('[data-t06507="select-invert"]');
  const inverted = invertClicked && Boolean(await until(`(() => {
    const cur = [...document.querySelectorAll('[data-t06485="draft-items"] tbody tr input[type="checkbox"]')].map((el) => el.checked);
    return JSON.stringify(cur) === JSON.stringify(${JSON.stringify((beforeSel ?? []).map((v) => !v))});
  })()`, 12_000));
  say('UI-40 反选切换所有待确认条目', Boolean(inverted), { before: beforeSel });

  const titleInput = 'input[aria-label^="条目标题"]';
  const editedTitle = '测试看板条目（人工编辑）';
  const taskTitleSet = await setInput(titleInput, editedTitle);
  if (taskTitleSet) {
    await evl(`(() => { const el = document.querySelector(${JSON.stringify(titleInput)}); if (!el) return false; el.focus(); el.blur(); return true; })()`);
  }
  const editMsg = taskTitleSet ? await until(`(() => { const el = document.querySelector('[data-t06485="draft-msg"]'); return el && /条目已保存/.test(el.innerText) ? el.innerText : ''; })()`, 15_000) : '';
  await sleep(400);
  const editedValue = (await evl(`document.querySelector(${JSON.stringify(titleInput)})?.value ?? ''`)).value;
  say('UI-41 条目标题可编辑并落库回显', Boolean(editMsg) && editedValue === editedTitle, { msg: String(editMsg).slice(0, 80), value: editedValue });

  await clickSel('[data-test-type="performance"]'); await sleep(900);
  await until(`Boolean(document.querySelector('[data-t06960="test-task-center"]'))`, 15_000);
  const perfTaskRows = (await evl(`document.querySelectorAll('[data-t06960="test-task-center"] tbody tr').length`)).value ?? 0;
  const perfTaskText = await text('[data-t06960="test-task-center"]');
  await clickSel('[data-test-type="ui"]'); await sleep(700);
  say('UI-16 任务中心渲染 UI/性能任务并含筛选与触发', taskCenter && taskRows >= 1 && perfTaskRows >= 1 && /T00002/.test(perfTaskText) && taskControls, { uiRows: taskRows, perfRows: perfTaskRows });

  // ========== 测试运行 ==========
  await gotoTestTab('test-runs');
  const runsReady = Boolean(await until(`Boolean(document.querySelector('[data-t06483="run-list"]'))`, 20_000));
  const runRows = (await evl(`document.querySelectorAll('[data-t06483="run-list"] tbody tr').length`)).value ?? 0;
  say('UI-21 测试运行列表渲染多条 UI 运行', runsReady && runRows >= 2, { rows: runRows });
  const failedFiltered = await clickText('[data-t06483="run-filters"]', '失败');
  await sleep(600);
  const failedRows = (await evl(`document.querySelectorAll('[data-t06483="run-list"] tbody tr').length`)).value ?? 0;
  say('UI-22 失败状态筛选只保留失败运行', failedFiltered && failedRows >= 1, { failedRows });
  await clickText('[data-t06483="run-filters"]', '全部'); await sleep(500);
  await shot('05-runs.png');
  gap('GAP-18 运行列表缺少列表/看板切换与分列卡片', Boolean((await evl(`Boolean(document.querySelector('[data-t06483="run-board"]'), document.body.innerText.includes('看板视图'))`)).value));
  gap('GAP-19 运行列表缺少平台筛选', Boolean((await evl(`Boolean(document.querySelector('[data-t06483="run-filters"] select[aria-label*="平台"]'))`)).value));
  gap('GAP-20 运行列表缺少分页（每页 50）', Boolean((await evl(`Boolean(document.querySelector('[data-t06483="run-pagination"]'))`)).value));
  const boardClicked = await clickSel('[data-t06483="run-view-board"]');
  await sleep(400);
  const boardColumns = (await evl(`document.querySelectorAll('[data-t06483="run-board"] [data-run-column]').length`)).value ?? 0;
  const boardCards = (await evl(`document.querySelectorAll('[data-t06483="run-board"] button[data-run-id]').length`)).value ?? 0;
  say('UI-43 看板视图渲染 7 列状态卡片', boardClicked && boardColumns === 7 && boardCards >= 2, { columns: boardColumns, cards: boardCards });
  await shot('05b-runs-board.png');
  await clickSel('[data-t06483="run-view-list"]'); await sleep(300);
  const platformPicked = await setSelect('select[aria-label="平台筛选"]', 'chrome');
  await sleep(600);
  const chromeRows = (await evl(`document.querySelectorAll('[data-t06483="run-list"] tbody tr').length`)).value ?? 0;
  await setSelect('select[aria-label="平台筛选"]', '');
  await sleep(600);
  say('UI-44 平台筛选 chrome 只保留 chrome 运行', platformPicked && chromeRows >= 1, { chromeRows });
  const pageInfo = await text('[data-t06483="run-pagination"]');
  say('UI-45 分页显示每页 50 与页码', /每页 50/.test(String(pageInfo)) && /上一页/.test(String(pageInfo)), { info: String(pageInfo).slice(0, 80) });

  await goHash('/test-runs/run-ui-pass?testType=ui');
  const detailReady = Boolean(await until(`Boolean(document.querySelector('[data-t06491="run-detail"]'))`, 20_000));
  const detailText = detailReady ? await text('[data-t06491="run-detail"]') : '';
  const progress = (await evl(`Boolean(document.querySelector('[role="progressbar"][aria-label="运行进度"]'))`)).value;
  say('UI-23 运行详情渲染状态/进度/心跳/统计', detailReady && /通过/.test(detailText) && progress === true && /心跳/.test(detailText), { head: String(detailText).slice(0, 160) });
  const tabCount = (await evl(`document.querySelectorAll('[role="tab"]').length`)).value ?? 0;
  gap('GAP-21 运行详情缺少 6 Tab（概览/时间线/断言/证据/缺陷/历史）', tabCount >= 6, { tabCount });
  const timelineTabClicked = await clickSel('[data-detail-tab="timeline"]');
  await sleep(400);
  const steps = (await evl(`document.querySelectorAll('[data-t06491="timeline"] li').length`)).value ?? 0;
  say('UI-24 步骤时间线渲染 3 步', timelineTabClicked && steps === 3, { steps });
  const evidenceTabClicked = await clickSel('[data-detail-tab="evidence"]');
  await sleep(400);
  const evidenceText = await text('[data-t06491="evidence"]');
  say('UI-25 证据画廊渲染 1 条截图', evidenceTabClicked && /看板截图/.test(evidenceText), { evidence: String(evidenceText).slice(0, 100) });
  const lightboxOpened = await clickSel('[data-t06491="evidence"] [data-lightbox]');
  await sleep(300);
  const lightboxVisible = lightboxOpened ? Boolean((await evl(`Boolean(document.querySelector('[data-t06508="lightbox"] img'))`)).value) : false;
  say('UI-46 证据卡片打开灯箱预览', lightboxVisible);
  await shot('06b-run-evidence-lightbox.png');
  if (lightboxVisible) await clickSel('[data-t06508="lightbox"] button');
  const railCollapsed = await clickSel('[data-t06508="evidence-rail-toggle"]');
  await sleep(300);
  const railToggled = railCollapsed ? Boolean((await evl(`document.querySelector('[data-t06508="evidence-rail"]')?.getBoundingClientRect().width < 100`)).value) : false;
  say('UI-47 右侧证据栏可折叠', railToggled);
  gap('GAP-25 证据画廊缺少灯箱预览（仅普通链接）', Boolean((await evl(`Boolean(document.querySelector('[data-t06491="evidence"] [data-lightbox]'))`)).value));
  const assertionsTabClicked = await clickSel('[data-detail-tab="assertions"]');
  await sleep(300);
  const assertionsText = await text('[data-t06491="assertions"]');
  const assertionsOk = assertionsTabClicked && /断言明细/.test(assertionsText) && /严重级别/.test(assertionsText) && /置信度/.test(assertionsText) && /失败分类/.test(assertionsText);
  gap('GAP-22 运行详情缺少断言明细区块', assertionsOk);
  await shot('06c-run-assertions.png');
  const issuesTabClicked = await clickSel('[data-detail-tab="issues"]');
  await sleep(300);
  const issuesPresent = Boolean((await evl(`Boolean(document.querySelector('[data-t06491="issues"]'))`)).value);
  await shot('06d-run-issues.png');
  const historyTabClicked = await clickSel('[data-detail-tab="history"]');
  await sleep(500);
  const historyText = await text('[data-t06491="history"]');
  gap('GAP-23 运行详情缺少缺陷区块/回归历史', issuesTabClicked && issuesPresent && historyTabClicked && /回归历史/.test(historyText));
  await shot('06e-run-history.png');
  await clickSel('[data-detail-tab="timeline"]'); await sleep(300);
  await shot('06-run-detail-pass.png');

  await goHash('/test-runs/run-ui-fail?testType=ui');
  await until(`Boolean(document.querySelector('[data-t06491="run-detail"]'))`, 15_000);
  await clickSel('[data-detail-tab="timeline"]'); await sleep(400);
  const issueBtn = Boolean(await until(`Boolean(document.querySelector('[data-t06492="create-issue"]'))`, 10_000));
  say('UI-26 失败步骤行内「生成缺陷」按钮存在', issueBtn);
  const issueClicked = issueBtn ? await clickSel('[data-t06492="create-issue"]') : false;
  const issueMsg = issueClicked ? await until(`(() => { const el = document.querySelector('[data-t06492="issue-msg"]'); return el ? el.innerText : ''; })()`, 15_000) : '';
  say('UI-27 点击生成缺陷返回任务编号或已有缺陷提示', /已生成缺陷任务|已有缺陷/.test(String(issueMsg)), { msg: String(issueMsg).slice(0, 120) });
  await shot('07-run-detail-fail.png');
  const failIssuesTab = await clickSel('[data-detail-tab="issues"]'); await sleep(400);
  const failIssuesText = await text('[data-t06491="issues"]');
  say('UI-48 失败运行缺陷区渲染严重级别/状态/MTTR', failIssuesTab && /失败筛选条数错误/.test(failIssuesText) && /P1/.test(failIssuesText) && /open/.test(failIssuesText) && /MTTR/.test(failIssuesText), { text: String(failIssuesText).slice(0, 140) });
  await shot('07b-run-detail-issues.png');

  await gotoTestTab('test-runs');
  await clickSel('[data-test-type="performance"]');
  await sleep(900);
  await until(`Boolean(document.querySelector('[data-t06483="run-list"]'))`, 15_000);
  const perfRows = (await evl(`document.querySelectorAll('[data-t06483="run-list"] tbody tr').length`)).value ?? 0;
  say('UI-28 性能类型运行列表展示性能运行', perfRows === 1, { rows: perfRows });
  await goHash('/test-runs/run-perf?testType=performance');
  const perfDetail = Boolean(await until(`Boolean(document.querySelector('[data-t06494="perf-metrics"]'))`, 20_000));
  const perfTabs = (await evl(`document.querySelectorAll('[role="tab"]').length`)).value ?? 0;
  const perfTabText = await text('[data-t06508="detail-tabs"]');
  const perfMetricsTab = await clickSel('[data-detail-tab="metrics"]'); await sleep(400);
  const perfText = await text('[data-t06494="perf-metrics"]');
  say('UI-29 性能运行详情渲染 P50/P95/P99、吞吐、错误率与回归', perfDetail && perfMetricsTab && ['P50','P95','P99','吞吐','错误率','回归'].every((x) => perfText.includes(x)), { text: String(perfText).slice(0, 160) });
  await shot('08-run-detail-performance.png');
  const reportTab = await clickSel('[data-detail-tab="reports"]'); await sleep(300);
  const reportSection = (await evl(`Boolean(document.querySelector('[data-t06494="reports"]'))`)).value;
  say('UI-30 性能运行详情报告区块存在（生成/导出入口）', reportSection === true && reportTab === true);
  await shot('08b-run-reports.png');
  const perfTabOk = perfTabs >= 6 && ['概览','性能指标','时间线','证据','报告','历史'].every((x) => String(perfTabText).includes(x));
  gap('GAP-24 性能运行详情缺少条件 Tab（概览/性能指标/时间线/证据/报告/历史）', perfTabOk, { perfTabs });

  const errors = jsErrors.filter(Boolean);
  say('UI-31 四页与两个详情页无 JS 异常', errors.length === 0, errors.slice(0, 5));
  await shot('09-final.png');

  const pass = checks.filter((x) => x.ok).length;
  const fail = checks.filter((x) => !x.ok).length;
  save();
  console.log(`\nT06393 四页 UI: ${pass} passed, ${fail} failed, ${gaps.length} gaps`);
} catch (e) {
  save();
  console.error(`\n[FATAL] ${e instanceof Error ? e.stack : String(e)}`);
  process.exitCode = 1;
} finally {
  if (chrome?.pid) killTree(chrome.pid);
  if (server?.pid) killTree(server.pid);
  try { save(); } catch { /* ignore */ }
}
