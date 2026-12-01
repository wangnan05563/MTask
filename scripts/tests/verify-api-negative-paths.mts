import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootEvidence, waitIsolatedServer } from '../lib/gate-boot.mts';
import { resolveServerLauncher } from '../isolated-server-launcher.mts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 39_800 + Math.floor(Math.random() * 200);
const DATA_DIR = mkdtempSync(join(tmpdir(), 'mtask-negative-paths-'));
const BASE = `http://127.0.0.1:${PORT}/api`;

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, extra?: unknown) => {
  cond ? pass += 1 : fail += 1;
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}${cond || extra === undefined ? '' : ` -> ${JSON.stringify(extra).slice(0, 500)}`}`);
};

const launcher = resolveServerLauncher(ROOT, join(ROOT, 'server', 'src', 'index.ts'));
const child: ChildProcess = spawn(launcher.exec, launcher.tsx, {
  cwd: ROOT,
  env: {
    ...process.env,
    ...launcher.env,
    MTask_PORT: String(PORT),
    MTask_DATA_DIR: DATA_DIR,
    MTASK_SKIP_STARTUP_MAINTENANCE: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: process.platform !== 'win32',
});
const serverLog: string[] = [];
child.stdout?.on('data', (b: Buffer) => serverLog.push(b.toString()));
child.stderr?.on('data', (b: Buffer) => serverLog.push(b.toString()));

const countRows = async (path: string): Promise<number> => {
  const res = await fetch(BASE + path);
  const body = await res.json() as { data?: unknown };
  return res.status === 200 && Array.isArray(body.data) ? body.data.length : -1;
};

try {
  const boot = await waitIsolatedServer({
    base: BASE.replace(/\/api$/, ''),
    budgetMs: 180_000,
    envName: 'MTASK_NEGATIVE_PATH_BOOT_BUDGET',
  });
  ok('N-00 隔离实例就绪', boot.up, boot.up ? { upMs: boot.upMs, attempts: boot.attempts } : bootEvidence(boot));

  if (boot.up) {
    const before = {
      drafts: await countRows('/test/drafts?testType=ui&limit=1000'),
      runs: await countRows('/test/runs?testType=ui&limit=1000&includeHidden=1'),
    };

    const malformed = await fetch(BASE + '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    });
    const malformedBody = await malformed.json() as { error?: string; code?: string };
    ok('N-01 POST /api/mcp 畸形 JSON 返回 400 + INVALID_JSON',
      malformed.status === 400 && malformedBody.code === 'INVALID_JSON' && malformedBody.error === '请求体不是合法 JSON',
      { status: malformed.status, body: malformedBody });

    const missingIssueId = randomUUID();
    const getMissing = await fetch(`${BASE}/test/issues/${missingIssueId}/regression-draft?testType=ui`);
    const getMissingBody = await getMissing.json() as { error?: string; code?: string };
    ok('N-02 GET 缺失 issue 的回归草稿返回 404 + TEST_404_ISSUE',
      getMissing.status === 404 && getMissingBody.code === 'TEST_404_ISSUE' && getMissingBody.error === `缺陷不存在：${missingIssueId}`,
      { status: getMissing.status, body: getMissingBody });

    const postMissing = await fetch(`${BASE}/test/issues/${missingIssueId}/regression-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testType: 'ui' }),
    });
    const postMissingBody = await postMissing.json() as { error?: string; code?: string };
    ok('N-03 POST 缺失 issue 的回归草稿返回 404 + TEST_404_ISSUE',
      postMissing.status === 404 && postMissingBody.code === 'TEST_404_ISSUE' && postMissingBody.error === `缺陷不存在：${missingIssueId}`,
      { status: postMissing.status, body: postMissingBody });

    const after = {
      drafts: await countRows('/test/drafts?testType=ui&limit=1000'),
      runs: await countRows('/test/runs?testType=ui&limit=1000&includeHidden=1'),
    };
    ok('N-04 三条负向路径均无写入副作用',
      before.drafts === 0 && before.runs === 0 && after.drafts === before.drafts && after.runs === before.runs,
      { before, after });
  }
} catch (e) {
  ok('N-99 回归脚本执行完成', false, e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
  if (child.pid) {
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* 进程已退出 */ }
    }
  }
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 5_000))]);
  }
  try {
    rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    ok('N-05 隔离实例与临时数据目录已清理', true);
  } catch (e) {
    ok('N-05 隔离实例与临时数据目录已清理', false, e instanceof Error ? e.message : String(e));
  }
}

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
console.log(`启动器：${launcher.label}`);
if (fail > 0) console.log('服务日志尾部：\n' + serverLog.join('').slice(-2000));
process.exit(fail > 0 ? 1 : 0);
