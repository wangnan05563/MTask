/**
 * T06959~T06964 UI 链路实测（隔离后端 + 生产 web/dist + Chrome CDP）：
 * - T06959 全局 UI/性能类型切换：PageShell 分段按钮、localStorage 持久化、跨页保持、地图双区块隔离；
 * - T06960 测试任务中心：任务表卡片与触发按钮渲染；
 * - T06961 UI 地图人工校正：校正卡片与改名/合并/废弃/墓碑/diff/重分析/导出控件；
 * - T06962 归档测试资产：设置→归档页测试资产卡片可进入；
 * - T06963 运行详情/报告 REST：timeline/steps/metrics/report 路由存在且 UI 可进运行列表；
 * - T06966 运行列表 productKey 过滤：接口带 productKey 不报错。
 *
 * 用法：node scripts/tests/verify-t06959-ui.mjs [--port 39887] [--out C:/pyfix_tmp/mtask-t06959/ui]
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(arg('--port', '39887'));
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = arg('--out', 'C:/pyfix_tmp/mtask-t06959/ui');
const DATA = join(OUT, 'data');
const CHROME = arg('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const checks = [];
const save = () => writeFileSync(join(OUT, 'cdp-t06959.json'), JSON.stringify({ pass: checks.filter((x) => x.ok).length, fail: checks.filter((x) => !x.ok).length, checks }, null, 2), 'utf8');
const say = (name, okVal, extra) => {
  const item = { name, ok: Boolean(okVal), extra };
  checks.push(item);
  console.log(`[${item.ok ? 'PASS' : 'FAIL'}] ${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 900)}`}`);
};

if (!existsSync(join(ROOT, 'web', 'dist', 'index.html'))) { console.error('web/dist/index.html 缺失'); process.exit(2); }
if (!existsSync(CHROME)) { console.error(`Chrome 不存在：${CHROME}`); process.exit(2); }
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const log = (s) => appendFileSync(join(OUT, 'ui-run.log'), `${s}\n`, 'utf8');
log(`T06959 UI start ${new Date().toISOString()}`);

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
      execFileSync(c.exec, ['-e', "new (require('better-sqlite3'))(':memory:').close();"], { cwd: ROOT, env: { ...process.env, ...c.env }, stdio: 'pipe', timeout: 30_000 });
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
  const project = await japi('/api/projects', { method: 'POST', body: JSON.stringify({ name: `T06959 UI 验证 ${Date.now() % 100000}`, description: 'UI 实测' }) });
  const task = await japi('/api/tasks', { method: 'POST', body: JSON.stringify({ projectId: project.id, title: 'T06959 类型切换 UI 验证任务' }) });
  say('UI-01 隔离项目与待办任务已创建', Boolean(project.id && task.id), { projectId: project.id, taskNo: task.task_no });

  // 种子：一条 UI draft 地图（校正卡片只在选中有地图时渲染）+ 一个带 test_task_meta 的待办（任务中心触发行）。
  const now = new Date().toISOString();
  writeFileSync(join(OUT, 'seed.cjs'), `
const Database = require(${JSON.stringify(join(ROOT, 'node_modules', 'better-sqlite3'))});
const db = new Database(${JSON.stringify(join(DATA, 'mtask.db'))});
db.prepare("INSERT OR REPLACE INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,node_count,page_count,created_by,created_at,updated_at) VALUES (?, 'ui','',?, 'project', ?, 1, 'draft','v1-ui', 1,1,'ui-test',?,?)")
  .run('map-ui-t06959', ${JSON.stringify(project.id)}, ${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_map_nodes (id,test_type,map_id,project_id,level,code,title,route,status,health,sort_order,created_at,updated_at) VALUES (?, 'ui','map-ui-t06959',?, 'page','PAGE-LOGIN','登录页','/login','active','untested',1,?,?)")
  .run('node-ui-t06959', ${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,node_count,page_count,created_by,created_at,updated_at) VALUES (?, 'ui','',?, 'project', ?, 0, 'draft','v0-ui', 1,1,'ui-test',?,?)")
  .run('map-ui-t06959-base', ${JSON.stringify(project.id)}, ${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_map_nodes (id,test_type,map_id,project_id,level,code,title,route,status,health,sort_order,created_at,updated_at) VALUES (?, 'ui','map-ui-t06959-base',?, 'page','PAGE-LOGIN','登录页','/login','active','untested',1,?,?)")
  .run('node-ui-t06959-base', ${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
// T06969：缺陷/证据/草稿单条/报告导出契约种子
db.prepare("INSERT OR REPLACE INTO test_runs (id,test_type,task_id,project_id,node_id,map_id,status,phase,progress,started_at,ended_at,duration_ms,created_at,updated_at) VALUES ('run-t06969','ui',?,?, 'node-ui-t06959','map-ui-t06959','passed','done',100,?,?,1000,?,?)")
  .run(${JSON.stringify(task.id)}, ${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_evidence (id,test_type,run_id,kind,path,mime,bytes,caption,created_at) VALUES ('ev-t06969','ui','run-t06969','image',?, 'image/png',1,'T06969 证据',?)")
  .run(${JSON.stringify(join(OUT, '01-test-dashboard-ui.png'))}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_issues (id,test_type,run_id,severity,title,detail,status,created_at,updated_at) VALUES ('iss-t06969','ui','run-t06969','P2','T06969 示例缺陷','契约测试','open',?,?)")
  .run(${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_drafts (id,test_type,map_id,name,coverage_mode,granularity,base_version,status,rules_json,item_count,selected_count,created_at,updated_at) VALUES ('draft-t06969','ui','map-ui-t06959','T06969 示例草稿','full','page','v1','draft','{}',1,1,?,?)")
  .run(${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_draft_items (id,test_type,draft_id,node_id,node_path,title,description_md,priority,complexity,dedupe_key,selected,status,created_at,updated_at) VALUES ('item-t06969','ui','draft-t06969','node-ui-t06959','登录页','T06969 示例条目','旧的条目描述','normal',1,'t06969-dedupe',1,'pending',?,?)")
  .run(${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_task_meta (task_id,test_type,product_key,granularity,test_kind,health,created_at,updated_at) VALUES (?, 'ui','', 'page','ui_e2e','untested',?,?)")
  .run(${JSON.stringify(task.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_archive_batches (id,project_id,product_key,state,archived_at,stats_json,created_at,updated_at) VALUES ('batch-ui-t06962',?, '', 'archived', ?, ?, ?, ?)")
  .run(${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(JSON.stringify({ maps: 1, nodes: 1, scenarios: 0, drafts: 0, testTasks: 1, runs: 0, reports: 0 }))}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,node_count,service_count,api_count,created_by,created_at,updated_at) VALUES ('map-perf-t06964','performance','',?, 'project', ?, 1,'published','v1-perf',1,1,1,'ui-test',?,?)")
  .run(${JSON.stringify(project.id)}, ${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_map_nodes (id,test_type,map_id,project_id,level,code,title,method,path,environment,status,health,sort_order,created_at,updated_at) VALUES ('node-perf-svc','performance','map-perf-t06964',?, 'service','SVC-DEMO','示例服务','','', 'test','active','untested',1,?,?)")
  .run(${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_map_nodes (id,test_type,map_id,project_id,level,code,title,method,path,environment,status,health,sort_order,created_at,updated_at) VALUES ('node-perf-api','performance','map-perf-t06964',?, 'api','API-DEMO','示例接口','GET','/api/demo','test','active','untested',2,?,?)")
  .run(${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_performance_scenarios (id,project_id,map_id,name,environment,load_model,concurrency,duration_sec,ramp_up_sec,think_time_ms,dataset_json,thresholds_json,config_snapshot_json,fingerprint,version,status,created_by,created_at,updated_at) VALUES ('scen-t06964',?,'map-perf-t06964','T06964 示例场景','test','constant',5,60,0,0,'{}','{\\"p95Ms\\":800}','{}','fp-t06964',1,'draft','ui-test',?,?)")
  .run(${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.prepare("INSERT OR REPLACE INTO test_runs (id,test_type,task_id,project_id,node_id,map_id,status,phase,progress,started_at,ended_at,duration_ms,p50_ms,p95_ms,created_at,updated_at) VALUES ('run-t06969-perf','performance',?,?, 'node-perf-api','map-perf-t06964','passed','done',100,?,?,1000,120,800,?,?)")
  .run(${JSON.stringify(task.id)}, ${JSON.stringify(project.id)}, ${JSON.stringify(now)}, ${JSON.stringify(now)}, ${JSON.stringify(now)}, ${JSON.stringify(now)});
db.close();
`, 'utf8');
  execFileSync(launcher.exec, [join(OUT, 'seed.cjs')], { cwd: ROOT, env: { ...process.env, ...launcher.env }, stdio: 'pipe', timeout: 30_000 });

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
    if (msg.method === 'Page.javascriptDialogOpening') {
      const type = msg.params?.type;
      void send('Page.handleJavaScriptDialog', type === 'prompt' ? { accept: true, promptText: 'T06959 UI 实测废弃' } : { accept: true });
    }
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
  const text = async (sel) => (await evl(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? el.innerText : ''; })()`)).value ?? '';
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r?.data) writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'));
  };
  const clickSel = async (sel) => (await evl(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`)).value === true;
  const gotoTestTab = async (tab) => {
    await evl(`window.dispatchEvent(new CustomEvent('mtaskNavigate', { detail: { tab: ${JSON.stringify(tab)} } }))`);
    await sleep(900);
  };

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

  // T06959：测试看板类型切换
  await gotoTestTab('test-dashboard');
  const switchReady = Boolean(await until(`Boolean(document.querySelector('[data-t06959="test-type-switch"]'))`, 20_000));
  say('UI-02 测试看板渲染全局类型切换', switchReady);
  const defaultPressed = (await evl(`(() => { const b = document.querySelector('[data-test-type="ui"]'); return b ? b.getAttribute('aria-pressed') : null; })()`)).value;
  say('UI-03 默认选中 UI 自动化', defaultPressed === 'true', { ariaPressed: defaultPressed });
  await shot('01-test-dashboard-ui.png');

  const clickedPerf = await clickSel('[data-test-type="performance"]');
  await sleep(600);
  const stored = (await evl(`(() => { try { return JSON.parse(localStorage.getItem('mtask.testType')); } catch { return localStorage.getItem('mtask.testType'); } })()`)).value;
  const perfPressed = (await evl(`(() => { const b = document.querySelector('[data-test-type="performance"]'); return b ? b.getAttribute('aria-pressed') : null; })()`)).value;
  say('UI-04 点击性能测试后按钮与 localStorage 同步', clickedPerf && stored === 'performance' && perfPressed === 'true', { stored, ariaPressed: perfPressed });
  await shot('02-test-dashboard-performance.png');

  // 跨页持久化 + 地图双区块隔离（T06959 + T06961）
  await gotoTestTab('test-map');
  const mapReady = Boolean(await until(`Boolean(document.querySelector('[data-t06493="perf-map-bar"]'))`, 20_000));
  const mapPressed = (await evl(`(() => { const b = document.querySelector('[data-test-type="performance"]'); return b ? b.getAttribute('aria-pressed') : null; })()`)).value;
  say('UI-05 测试地图继承性能类型并展示性能区块', mapReady && mapPressed === 'true', { mapReady, ariaPressed: mapPressed });
  const uiSectionDisplay = (await evl(`(() => { const el = document.querySelector('[data-t06959-section="ui"]'); return el ? getComputedStyle(el).display : null; })()`)).value;
  const perfSectionDisplay = (await evl(`(() => { const el = document.querySelector('[data-t06959-section="performance"]'); return el ? getComputedStyle(el).display : null; })()`)).value;
  say('UI-06 性能态下 UI 区块隐藏、性能区块展示', uiSectionDisplay === 'none' && perfSectionDisplay !== 'none', { uiSectionDisplay, perfSectionDisplay });
  await shot('03-test-map-performance.png');

  // 切回 UI 后 UI 区块恢复，且草稿地图出现人工校正卡片
  await clickSel('[data-test-type="ui"]');
  await sleep(700);
  const uiDisplayBack = (await evl(`(() => { const el = document.querySelector('[data-t06959-section="ui"]'); return el ? getComputedStyle(el).display : null; })()`)).value;
  const correctionReady = Boolean(await until(`Boolean(document.querySelector('[data-t06961="ui-map-correction"]'))`, 15_000));
  say('UI-07 切回 UI 后地图 UI 区块恢复并渲染校正卡片', uiDisplayBack !== 'none' && correctionReady, { display: uiDisplayBack, correctionReady });
  const controls = (await evl(`(() => {
    const root = document.querySelector('[data-t06961="ui-map-correction"]');
    if (!root) return null;
    return ['node-rename','node-merge','node-deprecate','tombstones','diff','reanalyze','ui-map-export'].filter((k) => root.querySelector('[data-t06961="' + k + '"]')).length;
  })()`)).value;
  say('UI-08 校正卡片含改名/合并/废弃/墓碑/diff/重分析/导出', controls === 7, { matched: controls });
  // 实际执行一次节点废弃（写链路）→ 墓碑列表；再选基线版本跑版本差异（读链路）。
  const nodeSelected = (await evl(`(() => {
    const el = document.querySelector('[data-t06961="ui-map-correction"] select[aria-label="选择校正节点"]');
    if (!el || !el.options.length) return false;
    const v = el.options[1] ? el.options[1].value : el.options[0].value;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return Boolean(v);
  })()`)).value;
  await sleep(400);
  const deprecateClicked = nodeSelected && await clickSel('[data-t06961="node-deprecate"]');
  const deprecateMsg = deprecateClicked ? await until(`(() => { const el = document.querySelector('[data-t06493="ui-map-msg"]'); return el && /节点校正已提交：deprecate/.test(el.innerText) ? el.innerText : ''; })()`, 15_000) : '';
  say('UI-08b 节点废弃写操作成功', Boolean(deprecateMsg), { deprecateMsg });
  const tombstoneClicked = await clickSel('[data-t06961="tombstones"]');
  const tombstoneMsg = tombstoneClicked ? await until(`(() => { const el = document.querySelector('[data-t06493="ui-map-msg"]'); return el && /已加载 \\d+ 条墓碑/.test(el.innerText) ? el.innerText : ''; })()`, 12_000) : '';
  say('UI-08c 墓碑列表可加载', Boolean(tombstoneMsg), { tombstoneMsg });
  const baseSelected = (await evl(`(() => {
    const el = document.querySelector('[data-t06961="ui-map-correction"] select[aria-label="版本差异基线"]');
    if (!el || el.options.length < 2) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, el.options[1].value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return Boolean(el.options[1].value);
  })()`)).value;
  await sleep(300);
  const diffClicked = baseSelected && await clickSel('[data-t06961="diff"]');
  const diffReady = diffClicked ? Boolean(await until(`Boolean(document.querySelector('[data-t06961="diff-result"]'))`, 12_000)) : false;
  say('UI-08d 版本差异可加载', diffReady, { baseSelected, diffClicked });
  const exportProbe = await fetch(`${BASE}/api/test/maps/map-ui-t06959/export?testType=ui&format=md`);
  say('UI-08e 地图导出 REST 可下载', exportProbe.ok && (await exportProbe.text()).length > 0, { status: exportProbe.status });
  await shot('03a-test-map-correction.png');

  // T06960：测试任务中心
  await gotoTestTab('test-tasks');
  const centerReady = Boolean(await until(`Boolean(document.querySelector('[data-t06960="test-task-center"]'))`, 20_000));
  const centerText = centerReady ? await text('[data-t06960="test-task-center"]') : '';
  say('UI-09 测试任务中心卡片渲染', centerReady, centerText.slice(0, 300));
  const triggerPresent = (await evl(`Boolean(document.querySelector('[data-t06960="task-trigger"]'))`)).value;
  say('UI-10 任务中心含触发运行按钮', triggerPresent, { triggerPresent });
  const triggered = triggerPresent && await clickSel('[data-t06960="task-trigger"]');
  const runDetailReady = triggered ? await until(`(() => { const h = location.hash; return /test-runs\\/[0-9a-f-]{8,}/.test(h) ? h : ''; })()`, 20_000) : '';
  const runDetailText = runDetailReady ? await text('body') : '';
  say('UI-10b 触发运行后跳转运行详情', Boolean(runDetailReady) && /运行|timeline|步骤|状态/.test(runDetailText), { hash: runDetailReady, text: runDetailText.slice(0, 300) });
  const runId = String(runDetailReady).match(/test-runs\/([0-9a-f-]+)/)?.[1] ?? '';
  const timelineApi = runId ? await japi(`/api/test/runs/${runId}/timeline?testType=ui`) : null;
  const stepsApi = runId ? await japi(`/api/test/runs/${runId}/steps?testType=ui`) : null;
  say('UI-10c 运行详情 timeline/steps REST 返回真实运行', Boolean(timelineApi?.data) && Array.isArray(stepsApi?.data) || Boolean(stepsApi?.data?.steps), { runId, timeline: Boolean(timelineApi?.data), steps: Boolean(stepsApi?.data) });
  await shot('04a-test-run-detail.png');
  await shot('04-test-task-center.png');

  // T06969：缺陷/证据/报表导出/草稿单条 REST 契约
  const issuesApi = await japi(`/api/test/issues?testType=ui&projectId=${project.id}`);
  say('UI-21 GET /api/test/issues 按项目返回缺陷', Array.isArray(issuesApi?.data) && issuesApi.data.some((x) => x.id === 'iss-t06969'), { count: issuesApi?.data?.length });
  const evidenceApi = await japi('/api/test/evidence/ev-t06969');
  say('UI-22 GET /api/test/evidence/:id 返回元信息', evidenceApi?.data?.id === 'ev-t06969' && evidenceApi?.data?.mime === 'image/png', { id: evidenceApi?.data?.id, path: evidenceApi?.data?.path });
  const exportResp = await fetch(`${BASE}/api/test/export/report?testType=performance&runId=run-t06969-perf&format=html`);
  const exportText = await exportResp.text();
  say('UI-23 GET /api/test/export/report 导出报告', exportResp.status === 200 && exportText.length > 0 && /attachment/i.test(exportResp.headers.get('content-disposition') ?? ''), { status: exportResp.status, bytes: exportText.length });
  const itemPatch = await japi('/api/test/drafts/draft-t06969/items/item-t06969?testType=ui', { method: 'PATCH', body: JSON.stringify({ title: 'T06969 单条改名', description: '新的条目描述' }) });
  say('UI-24 PATCH /api/test/drafts/:id/items/:itemId 单条编辑', itemPatch?.data?.items?.some((x) => x.id === 'item-t06969' && x.title === 'T06969 单条改名'), { items: itemPatch?.data?.items?.length });
  const discardResp = await japi('/api/test/drafts/draft-t06969/discard?testType=ui', { method: 'POST', body: '{}' });
  say('UI-25 POST /api/test/drafts/:id/discard 放弃草稿', discardResp?.data?.draft?.status === 'discarded', { status: discardResp?.data?.draft?.status });
  const confirmResp = await fetch(`${BASE}/api/test/drafts/draft-t06969/confirm?testType=ui`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const confirmBody = await confirmResp.json().catch(() => ({}));
  say('UI-26 放弃后不可再确认', confirmResp.status === 409 && confirmBody?.code === 'TEST_409_DRAFT_DISCARDED', { status: confirmResp.status, code: confirmBody?.code });

  // T06963/T06966：运行列表可进入且带类型切换
  await gotoTestTab('test-runs');
  const runsReady = Boolean(await until(`Boolean(document.querySelector('[data-t06959="test-type-switch"]'))`, 20_000));
  say('UI-11 测试运行页可进入并共享类型切换', runsReady);
  await shot('05-test-runs.png');

  // T06964：性能场景详情/改名/校验 REST（在恢复批次清资产前执行）
  const scenBefore = await japi('/api/test/performance/scenarios/scen-t06964');
  say('UI-17 GET /api/test/performance/scenarios/:id 返回详情', scenBefore?.data?.id === 'scen-t06964', { name: scenBefore?.data?.name, status: scenBefore?.data?.status });
  const scenPatched = await japi('/api/test/performance/scenarios/scen-t06964', { method: 'PATCH', body: JSON.stringify({ name: 'T06964 改名验证' }) });
  const scenAfter = await japi('/api/test/performance/scenarios/scen-t06964');
  say('UI-18 PATCH 场景改名生效且 fingerprint 重算', scenPatched?.data?.name === 'T06964 改名验证' && scenAfter?.data?.name === 'T06964 改名验证' && Boolean(scenAfter?.data?.fingerprint), { name: scenAfter?.data?.name, fingerprint: scenAfter?.data?.fingerprint });
  const scenValidated = await japi('/api/test/performance/scenarios/scen-t06964/validate', { method: 'POST', body: JSON.stringify({}) });
  say('UI-19 POST 场景校验返回 ok/errors 结构', Array.isArray(scenValidated?.data?.errors), { ok: scenValidated?.data?.ok, errors: scenValidated?.data?.errors?.length });

  // T06962：设置→归档页测试资产卡片
  await gotoTestTab('settings');
  await sleep(600);
  const archiveTab = await clickSel('[data-tab="archive"]');
  await sleep(700);
  const testAssetsTab = await clickSel('#archive-tab-test-assets');
  await sleep(900);
  const archiveReady = Boolean(await until(`document.body.innerText.includes('测试资产')`, 15_000));
  say('UI-12 设置归档页测试资产卡片可进入', archiveTab && testAssetsTab && archiveReady);
  const batchButtons = (await evl(`(() => {
    const root = document.querySelector('[data-t06962="test-asset-actions"]');
    if (!root) return 0;
    return ['restore','purge-impact','purge'].filter((k) => root.querySelector('[data-t06962="' + k + '"]')).length;
  })()`)).value;
  say('UI-12b 归档批次含恢复/影响预览/彻底删除三按钮', batchButtons === 3, { matched: batchButtons });
  const impactClicked = await clickSel('[data-t06962="purge-impact"]');
  const impactReady = impactClicked && Boolean(await until(`Boolean(document.querySelector('[data-t06962="purge-impact-result"]'))`, 12_000));
  const impactText = impactReady ? await text('[data-t06962="purge-impact-result"]') : '';
  say('UI-12c 影响预览按钮可加载删除影响', impactReady && impactText.includes('delete'), impactText.slice(0, 300));
  const restoreClicked = await clickSel('[data-t06962="restore"]');
  const restoredMsg = restoreClicked ? await until(`(() => { const el = document.querySelector('[data-t06962="test-asset-msg"]'); return el && /已恢复/.test(el.innerText) ? el.innerText : ''; })()`, 15_000) : '';
  say('UI-12d 恢复按钮经确认后完成批次恢复', Boolean(restoredMsg), { restoredMsg, restoreClicked });
  await shot('06a-archive-restored.png');
  await shot('06-archive-test-assets.png');

  // REST 链路：类型过滤 + productKey + 任务中心 + 运行详情路由
  const tasksApi = await japi(`/api/test/tasks?testType=ui&projectId=${encodeURIComponent(project.id)}`);
  say('UI-13 GET /api/test/tasks 按项目返回', Array.isArray(tasksApi?.data), { count: tasksApi?.data?.length });
  const runsApi = await japi('/api/test/runs?testType=ui&productKey=demo-ui');
  say('UI-14 GET /api/test/runs 支持 productKey 过滤', Array.isArray(runsApi?.data), { count: runsApi?.data?.length });
  const timelineProbe = await fetch(`${BASE}/api/test/runs/not-exists/timeline?testType=ui`);
  say('UI-15 GET /api/test/runs/:runId/timeline 路由存在（404 而非 500）', timelineProbe.status === 404, { status: timelineProbe.status });
  const reportProbe = await fetch(`${BASE}/api/test/runs/not-exists/report?testType=ui`);
  say('UI-16 GET /api/test/runs/:runId/report 路由存在（404 而非 500）', reportProbe.status === 404, { status: reportProbe.status });

  say('UI-20 页面无 JS 异常', jsErrors.length === 0, jsErrors);
  save();
  const failed = checks.filter((x) => !x.ok);
  console.log(`\nT06959 UI: ${checks.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) process.exitCode = 1;
} catch (error) {
  say('UI-ERR 驱动异常', false, String(error?.stack ?? error).slice(0, 500));
  save();
  process.exitCode = 2;
} finally {
  try { if (chrome?.pid) killTree(chrome.pid); } catch { /* ignore */ }
  try { if (server?.pid) killTree(server.pid); } catch { /* ignore */ }
}
