#!/usr/bin/env node
/**
 * T06489（M3.2）：mtask-test 薄 CLI —— 与 MCP mtask_test_* 共用同一服务层与 scope。
 *
 * 用法：
 *   node scripts/mtask-test.mjs ready   --testType=ui [--projectId=...] [--limit=20]
 *   node scripts/mtask-test.mjs context --taskNo=T06401 --testType=ui [--noHistory]
 *   node scripts/mtask-test.mjs claim   --taskNo=T06401 --testType=ui --platform=chrome --sessionId=s1
 *   node scripts/mtask-test.mjs report  --runId=... --testType=ui --status=running --phase=执行 --pct=30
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

async function call(method, path, body) {
  const res = await fetch(`${BASE}/api/test${path}`, {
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
      phase: f.phase ? String(f.phase) : undefined, pct: f.pct ? Number(f.pct) : undefined,
      tokens: f.tokens ? Number(f.tokens) : undefined, cost: f.cost ? Number(f.cost) : undefined,
      model: f.model ? String(f.model) : undefined, summary: f.summary ? String(f.summary) : undefined,
    }), null, 2));
  } else {
    console.error('命令：ready | context | claim | report');
    process.exit(2);
  }
} catch (e) {
  console.error(`错误：${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
