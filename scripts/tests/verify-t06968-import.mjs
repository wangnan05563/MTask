/**
 * T06968：用 T06393 PRD 在隔离库回归「按 AC/API/UI 入口生成可验收任务」。
 * 不触碰生产 39877；复制生产库到临时目录，加载生产 web/dist。
 */
import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const PORT = 39888;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = 'C:/pyfix_tmp/mtask-t06968';
const DATA = join(OUT, 'data');
const PROD_DB = 'C:/Users/hspcadmin/AppData/Roaming/MTask/data/mtask.db';
const PRD = join(ROOT, 'docs', 'PRD-测试菜单模块-T06393.md');
const TOOL_ID = '8867281b-ca6a-4c06-a4f3-36c85c3c1d5c';
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const checks = [];
const say = (name, ok, extra) => { checks.push({ name, ok: Boolean(ok), extra }); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 700)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => appendFileSync(join(OUT, 'run.log'), `${s}\n`, 'utf8');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
say('T06968-00 隔离库使用全新数据目录（AI 配置随后从生产库复制）', true, { data: DATA });

let server;
try {
  // better-sqlite3 原生模块按 Electron ABI 编译；Node 22 ABI 不匹配，直接使用 electron-as-node。
  const launcher = { exec: ELECTRON, env: { ELECTRON_RUN_AS_NODE: '1' }, label: 'electron-as-node' };
  log(`launcher=${launcher.label}`);
  server = spawn(launcher.exec, [TSX, join(ROOT, 'server', 'src', 'index.ts')], {
    cwd: ROOT,
    env: { ...process.env, ...launcher.env, MTask_PORT: String(PORT), MTask_DATA_DIR: DATA, MTASK_STATIC_DIR: join(ROOT, 'web', 'dist') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => appendFileSync(join(OUT, 'server.log'), String(d), 'utf8'));
  server.stderr.on('data', (d) => appendFileSync(join(OUT, 'server.log'), String(d), 'utf8'));
  let booted = false;
  for (let i = 0; i < 240 && !booted; i += 1) {
    try { booted = (await fetch(`${BASE}/api/health`)).ok; } catch { /* booting */ }
    if (!booted) await sleep(1500);
  }
  say('T06968-01 隔离后端就绪', booted, { port: PORT, data: DATA });
  if (!booted) throw new Error('server not booted');

  // 只把 AI 工具配置复制进新库；不复制 237MB 生产业务库，避免启动迁移长时间锁表。
  const py = `import sqlite3
src=sqlite3.connect(r'${PROD_DB}')
dst=sqlite3.connect(r'${join(DATA, 'mtask.db')}')
rows=src.execute('SELECT * FROM ai_tools').fetchall()
cols=[d[1] for d in src.execute('PRAGMA table_info(ai_tools)')]
sql='INSERT OR REPLACE INTO ai_tools ('+','.join(cols)+') VALUES ('+','.join(['?']*len(cols))+')'
dst.executemany(sql, rows); dst.commit(); print(len(rows))`;
  const copied = execFileSync('python', ['-c', py], { encoding: 'utf8' }).trim();
  say('T06968-01b 复制 AI 工具配置', Number(copied) > 0, { tools: copied });

  const japi = async (path, init = {}) => {
    const r = await fetch(`${BASE}${path}`, { headers: { 'Content-Type': 'application/json' }, ...init });
    const text = await r.text();
    if (!r.ok) throw new Error(`${path} → ${r.status} ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : null;
  };
  const project = await japi('/api/projects', { method: 'POST', body: JSON.stringify({ name: `T06968 PRD 拆分回归 ${Date.now() % 100000}`, description: 'T06968 隔离回归' }) });
  say('T06968-02 新建隔离项目', Boolean(project.id), { projectId: project.id });

  const prdBytes = readFileSync(PRD);
  const qs = new URLSearchParams({ projectId: project.id, toolId: TOOL_ID, filename: 'PRD-测试菜单模块-T06393.md' });
  const started = Date.now();
  const parseResp = await fetch(`${BASE}/api/plans/ai-parse-prd?${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: prdBytes });
  const parseText = await parseResp.text();
  log(`parse ${parseResp.status} ${Date.now() - started}ms ${parseText.slice(0, 200)}`);
  if (!parseResp.ok) throw new Error(`ai-parse-prd → ${parseResp.status} ${parseText.slice(0, 800)}`);
  const parsed = JSON.parse(parseText);
  const reqs = parsed.requirements ?? [];
  const plans = parsed.plans ?? parsed.drafts ?? [];
  writeFileSync(join(OUT, 'parsed-summary.json'), JSON.stringify({ requirements: reqs, plans }, null, 2));
  say('T06968-03 AI 解析返回需求与计划', reqs.length > 0 && plans.length > 0, { requirements: reqs.length, plans: plans.length, parsePath: parsed.parsePath, quality: parsed.quality?.ok ?? parsed.quality?.pass });

  const acReqs = reqs.filter((r) => String(r.type ?? '').toUpperCase() === 'AC' || /^AC[-_.]?\d/i.test(String(r.reqNo ?? '')));
  const normals = plans.filter((p) => String(p.kind ?? 'normal') === 'normal');
  const normalRefs = new Set();
  const reqKey = (s) => String(s).trim().toUpperCase().replace(/\s+/g, '');
  for (const p of normals) {
    for (const no of p.reqNos ?? []) normalRefs.add(reqKey(no));
    for (const no of p.acceptanceRefs ?? []) normalRefs.add(reqKey(no));
  }
  const uncoveredAc = acReqs.map((r) => String(r.reqNo)).filter((no) => !normalRefs.has(reqKey(no)));
  const acceptanceTasks = normals.filter((p) => p.taskType === 'test' || p.taskType === 'verify' || /验收|回归/.test(String(p.title ?? '')));
  const contractTasks = normals.filter((p) => p.taskType === 'api' || /契约|REST|API/.test(String(p.title ?? '')));
  const entryTasks = normals.filter((p) => /UI 入口|页面入口|入口验收/.test(String(p.title ?? '')));
  const missingSteps = normals.filter((p) => !/验收步骤/.test(String(p.description ?? '')));
  const missingEvidence = normals.filter((p) => !/证据要求/.test(String(p.description ?? '')));
  say('T06968-04 每条 AC 均有 normal 任务承接', acReqs.length > 0 && uncoveredAc.length === 0, { ac: acReqs.length, uncovered: uncoveredAc.slice(0, 10), acceptanceTasks: acceptanceTasks.length });
  say('T06968-05 生成独立 REST 契约测试任务', contractTasks.length > 0, { count: contractTasks.length, titles: contractTasks.slice(0, 5).map((x) => x.title) });
  say('T06968-06 生成独立 UI 入口任务', entryTasks.length > 0, { count: entryTasks.length, titles: entryTasks.slice(0, 5).map((x) => x.title) });
  say('T06968-07 所有执行任务含验收步骤', normals.length > 0 && missingSteps.length === 0, { normals: normals.length, missing: missingSteps.length });
  say('T06968-08 所有执行任务含证据要求', normals.length > 0 && missingEvidence.length === 0, { normals: normals.length, missing: missingEvidence.length });

  const importPayload = {
    projectId: project.id,
    requirements: reqs,
    plans,
    createTasks: true,
    prdMd: parsed.textMd ?? '',
    prdFilename: 'PRD-测试菜单模块-T06393.md',
    allowQualityOverride: true,
  };
  const previewResp = await fetch(`${BASE}/api/plans/import-prd/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(importPayload) });
  const previewText = await previewResp.text();
  log(`preview ${previewResp.status} ${previewText.slice(0, 200)}`);
  if (!previewResp.ok) throw new Error(`preview → ${previewResp.status} ${previewText.slice(0, 800)}`);
  const preview = JSON.parse(previewText);
  say('T06968-09 导入预演可计算连带影响', Boolean(preview), { summary: preview.summary ?? preview.stats ?? preview });

  const importResp = await fetch(`${BASE}/api/plans/import-prd`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(importPayload) });
  const importText = await importResp.text();
  log(`import ${importResp.status} ${importText.slice(0, 200)}`);
  if (!importResp.ok) throw new Error(`import → ${importResp.status} ${importText.slice(0, 800)}`);
  const imported = JSON.parse(importText);
  say('T06968-10 实导入成功', Boolean(imported), { result: imported });

  const rows = await japi(`/api/plans/prd-requirements?projectId=${project.id}`);
  const orphanReq = Array.isArray(rows) ? rows.filter((r) => !((r.linkedPlans?.length ?? 0) || (r.linkedTasks?.length ?? 0))).length : -1;
  say('T06968-11 需求矩阵无孤儿需求', Array.isArray(rows) && rows.length > 0 && orphanReq === 0, { requirements: rows.length, orphan: orphanReq });
  const tasks = await japi(`/api/tasks?projectId=${project.id}`);
  say('T06968-12 生成待办可查询', Array.isArray(tasks) && tasks.length > 0, { tasks: tasks.length });

  writeFileSync(join(OUT, 'report.json'), JSON.stringify({ checks, requirements: reqs.length, plans: plans.length, ac: acReqs.length, contractTasks: contractTasks.length, entryTasks: entryTasks.length, parsePath: parsed.parsePath, importResult: imported, matrixRows: rows.length, orphanReq, tasks: tasks.length }, null, 2));
} catch (error) {
  say('T06968-ERR 驱动异常', false, String(error?.stack ?? error).slice(0, 500));
  process.exitCode = 1;
} finally {
  if (server) { try { execFileSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } }
  const failed = checks.filter((x) => !x.ok);
  console.log(`\nT06968: ${checks.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) process.exitCode = 1;
}
