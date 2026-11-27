#!/usr/bin/env node
/**
 * T06489（M3.2）：mtask-test 薄 CLI —— 与 MCP mtask_test_* 共用同一服务层与 scope。
 *
 * 用法：
 *   node scripts/mtask-test.mjs ready   --testType=ui [--projectId=...] [--limit=20]
 *   node scripts/mtask-test.mjs context --taskNo=T06401 --testType=ui [--noHistory]
 *   node scripts/mtask-test.mjs claim   --taskNo=T06401 --testType=ui --platform=chrome --sessionId=s1
 *   node scripts/mtask-test.mjs report  --runId=... --testType=ui --status=running --phase=执行 --pct=30
 *   node scripts/mtask-test.mjs step    --runId=... --testType=ui --seq=1 --kind=assertion --status=passed --title=页面打开
 *   node scripts/mtask-test.mjs evidence --runId=... --testType=ui --stepSeq=1 --kind=image --path=./shot.png
 *   node scripts/mtask-test.mjs finish  --runId=... --testType=performance --status=passed --metrics='{"p50":100,"p95":200,"p99":300,"throughputRps":1000,"errorRate":0.01,"requests":1000,"failedRequests":10}'
 *   node scripts/mtask-test.mjs abort   --runId=... --testType=performance --reason="人工中止"
 *   node scripts/mtask-test.mjs reports --runId=... --testType=performance
 *   node scripts/mtask-test.mjs report-create --runId=... --testType=performance --format=html
 *   node scripts/mtask-test.mjs report-retry --reportId=... --testType=performance
 *   node scripts/mtask-test.mjs issue   --runId=... --testType=ui --stepSeq=1 --title="标题断言失败" --severity=P1
 *   node scripts/mtask-test.mjs issue-status --issueId=... --testType=ui --status=verified --regressionRunId=...
 *   node scripts/mtask-test.mjs analyze-incremental --mapId=... --changedFiles='["src/pages/a.tsx"]'
 *   node scripts/mtask-test.mjs incremental-stats --projectId=...
 *   node scripts/mtask-test.mjs draft-create --mapId=... --granularity=function --coverageMode=incremental --changedFiles='["src/pages/a.tsx"]'
 *   node scripts/mtask-test.mjs draft-reject --draftId=... --items='[{"itemId":"...","rejected":true,"rejectCode":"误报","rejectReason":"AI 误判"}]'
 *
 * 连接：MTASK_BASE_URL（默认 http://127.0.0.1:39876）；token 取 MTASK_TOKEN 或 ~/.workbuddy/mcp.json。
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.MTASK_BASE_URL ?? 'http://127.0.0.1:39876';

function token() {
  if (process.env.MTASK_TOKEN) return process.env.MTASK_TOKEN;
  try {
    const cfg = JSON.parse(readFileSync(join(homedir(), '.workbuddy', 'mcp.json'), 'utf8'));
    return cfg?.mcpServers?.mtask?.headers?.['X-Access-Token'] ?? '';
  } catch { return ''; }
}

function flags(argv) {
  const out = {};
  for (const a of argv) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    if (!m) continue;
    out[m[1]] = m[2] ?? true;
  }
  return out;
}

function listArg(value) {
  if (!value || value === true) return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  if (text.startsWith('[')) return JSON.parse(text);
  return text.split(',').map((x) => x.trim()).filter(Boolean);
}

async function call(method, path, body) {  const res = await fetch(`${BASE}/api/test${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-access-token': token() },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json?.code ? `${json.code}: ${json.error}` : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return json.data;
}

const [cmd, ...rest] = process.argv.slice(2);
const f = flags(rest);
const type = String(f.testType ?? 'ui');
try {
  if (cmd === 'ready') {
    const q = new URLSearchParams({ testType: type });
    for (const k of ['projectId', 'granularity', 'platform', 'limit']) if (f[k]) q.set(k, String(f[k]));
    console.log(JSON.stringify(await call('GET', `/agent/ready?${q}`), null, 2));
  } else if (cmd === 'context') {
    if (!f.taskNo && !f.taskId) throw new Error('缺 --taskNo 或 --taskId');
    const q = new URLSearchParams({ testType: type });
    if (f.taskNo) q.set('taskNo', String(f.taskNo));
    if (f.taskId) q.set('taskId', String(f.taskId));
    if (f.noHistory) q.set('includeHistory', '0');
    console.log(JSON.stringify(await call('GET', `/agent/context?${q}`), null, 2));
  } else if (cmd === 'claim') {
    if (!f.taskNo || !f.platform || !f.sessionId) throw new Error('缺 --taskNo / --platform / --sessionId');
    console.log(JSON.stringify(await call('POST', '/agent/claim', {
      taskNo: String(f.taskNo), testType: type, platform: String(f.platform), sessionId: String(f.sessionId),
      leaseMinutes: f.leaseMinutes ? Number(f.leaseMinutes) : undefined,
    }), null, 2));
  } else if (cmd === 'report') {
    if (!f.runId) throw new Error('缺 --runId');
    console.log(JSON.stringify(await call('POST', '/agent/report', {
      runId: String(f.runId), testType: type, status: String(f.status ?? 'running'),
      metrics: f.metrics ? JSON.parse(String(f.metrics)) : undefined,
      phase: f.phase ? String(f.phase) : undefined, pct: f.pct ? Number(f.pct) : undefined,
      tokens: f.tokens ? Number(f.tokens) : undefined, cost: f.cost ? Number(f.cost) : undefined,
      model: f.model ? String(f.model) : undefined, summary: f.summary ? String(f.summary) : undefined,
    }), null, 2));
  } else if (cmd === 'step') {
    if (!f.runId || !f.seq || !f.kind || !f.status || !f.title) throw new Error('缺 --runId / --seq / --kind / --status / --title');
    console.log(JSON.stringify(await call('POST', '/agent/steps', {
      runId: String(f.runId), testType: type, seq: Number(f.seq), kind: String(f.kind), status: String(f.status),
      title: String(f.title), expected: f.expected ? String(f.expected) : undefined, actual: f.actual ? String(f.actual) : undefined,
      durationMs: f.durationMs ? Number(f.durationMs) : undefined, screenshotPath: f.screenshotPath ? String(f.screenshotPath) : undefined,
    }), null, 2));
  } else if (cmd === 'evidence') {
    if (!f.runId || !f.kind || (!f.path && !f.url)) throw new Error('缺 --runId / --kind / --path|--url');
    console.log(JSON.stringify(await call('POST', '/agent/evidence', {
      runId: String(f.runId), testType: type, stepSeq: f.stepSeq ? Number(f.stepSeq) : undefined,
      kind: String(f.kind), path: f.path ? String(f.path) : undefined, url: f.url ? String(f.url) : undefined, caption: f.caption ? String(f.caption) : undefined,
    }), null, 2));
  } else if (cmd === 'finish') {
    if (!f.runId || !f.status) throw new Error('缺 --runId / --status');
    console.log(JSON.stringify(await call('POST', '/agent/finish', {
      runId: String(f.runId), testType: type, status: String(f.status),
      summary: f.summary ? String(f.summary) : undefined, durationMs: f.durationMs ? Number(f.durationMs) : undefined,
      optimizeRounds: f.optimizeRounds ? Number(f.optimizeRounds) : undefined,
      counts: f.totalCases ? { totalCases: Number(f.totalCases), passed: Number(f.passed ?? 0), failed: Number(f.failed ?? 0), assertionsTotal: Number(f.assertionsTotal ?? 0), assertionsFailed: Number(f.assertionsFailed ?? 0) } : undefined,
      metrics: f.metrics ? JSON.parse(String(f.metrics)) : undefined,
      metricsIncomplete: f.metricsIncomplete === true,
    }), null, 2));
  } else if (cmd === 'abort') {
    if (!f.runId) throw new Error('缺 --runId');
    console.log(JSON.stringify(await call('POST', `/runs/${encodeURIComponent(String(f.runId))}/abort?testType=${type}`, { reason: f.reason ? String(f.reason) : '人工中止' }), null, 2));
  } else if (cmd === 'reports') {
    if (!f.runId) throw new Error('缺 --runId');
    console.log(JSON.stringify(await call('GET', `/runs/${encodeURIComponent(String(f.runId))}/reports?testType=${type}`), null, 2));
  } else if (cmd === 'report-create') {
    if (!f.runId) throw new Error('缺 --runId');
    console.log(JSON.stringify(await call('POST', `/runs/${encodeURIComponent(String(f.runId))}/reports?testType=${type}`, { format: String(f.format ?? 'html') }), null, 2));
  } else if (cmd === 'report-retry') {
    if (!f.reportId) throw new Error('缺 --reportId');
    console.log(JSON.stringify(await call('POST', `/reports/${encodeURIComponent(String(f.reportId))}/retry?testType=${type}`, {}), null, 2));
  } else if (cmd === 'issue') {
    if (!f.runId || !f.title) throw new Error('缺 --runId / --title');
    console.log(JSON.stringify(await call('POST', `/runs/${encodeURIComponent(String(f.runId))}/issues?testType=${type}`, {
      stepSeq: f.stepSeq ? Number(f.stepSeq) : undefined, title: String(f.title),
      severity: f.severity ? String(f.severity) : 'P2', detail: f.detail ? String(f.detail) : undefined,
      createTask: f.createTask !== 'false',
    }), null, 2));
  } else if (cmd === 'issue-status') {
    if (!f.issueId || !f.status) throw new Error('缺 --issueId / --status');
    console.log(JSON.stringify(await call('PATCH', `/issues/${encodeURIComponent(String(f.issueId))}?testType=${type}`, {
      status: String(f.status), regressionRunId: f.regressionRunId ? String(f.regressionRunId) : undefined,
    }), null, 2));
  } else if (cmd === 'analyze-incremental') {
    if (!f.mapId) throw new Error('缺 --mapId');
    console.log(JSON.stringify(await call('POST', `/maps/${encodeURIComponent(String(f.mapId))}/incremental/analyze`, {
      testType: type, baseMapId: f.baseMapId ? String(f.baseMapId) : undefined,
      baseCommit: f.baseCommit ? String(f.baseCommit) : undefined, headCommit: f.headCommit ? String(f.headCommit) : undefined,
      changedFiles: listArg(f.changedFiles), changedRoutes: listArg(f.changedRoutes),
      changedFileRatio: f.changedFileRatio ? Number(f.changedFileRatio) : undefined,
    }), null, 2));
  } else if (cmd === 'incremental-stats') {
    const q = new URLSearchParams({ testType: type });
    if (f.projectId) q.set('projectId', String(f.projectId));
    console.log(JSON.stringify(await call('GET', `/incremental/stats?${q}`), null, 2));
  } else if (cmd === 'draft-create') {
    if (!f.mapId || !f.granularity) throw new Error('缺 --mapId / --granularity');
    const coverageMode = String(f.coverageMode ?? 'full');
    console.log(JSON.stringify(await call('POST', '/drafts', {
      mapId: String(f.mapId), testType: type, granularity: String(f.granularity), coverageMode,
      incremental: coverageMode === 'incremental' ? {
        changedFiles: listArg(f.changedFiles), changedRoutes: listArg(f.changedRoutes),
        force: f.force === true || f.force === 'true', reason: f.reason ? String(f.reason) : undefined,
      } : undefined,
    }), null, 2));
  } else if (cmd === 'draft-reject') {
    if (!f.draftId || !f.items) throw new Error('缺 --draftId / --items');
    console.log(JSON.stringify(await call('PATCH', `/drafts/${encodeURIComponent(String(f.draftId))}?testType=${type}`, {
      testType: type, items: JSON.parse(String(f.items)),
    }), null, 2));
  } else if (cmd === 'timeline') {
    if (!f.runId) throw new Error('缺 --runId');
    console.log(JSON.stringify(await call('GET', `/agent/runs/${encodeURIComponent(String(f.runId))}/timeline?testType=${type}`), null, 2));
  } else {
    console.error('命令：ready | context | claim | report | step | evidence | finish | abort | reports | report-create | report-retry | timeline | issue | issue-status | analyze-incremental | incremental-stats | draft-create | draft-reject');
    console.error('帮助：node scripts/mtask-test.mjs help');
    if (cmd !== 'help') process.exit(2);
  }
} catch (e) {
  console.error(`错误：${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
