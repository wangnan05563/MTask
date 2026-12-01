import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { bootEvidence, waitIsolatedServer } from '../lib/gate-boot.mts';
import { resolveServerLauncher } from '../isolated-server-launcher.mts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 39_800 + Math.floor(Math.random() * 200);
const DATA_DIR = mkdtempSync(join(tmpdir(), 'mtask-t06861-data-'));
const WS_DIR = mkdtempSync(join(tmpdir(), 'mtask-t06861-ws-'));
const BASE = `http://127.0.0.1:${PORT}/api`;

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, extra?: unknown) => {
  cond ? pass += 1 : fail += 1;
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}${cond || extra === undefined ? '' : ` -> ${JSON.stringify(extra).slice(0, 500)}`}`);
};

// 搜索夹具：120 个源文件，needle 分布在两组关键词上（handler_ / widget_），保证全预算扫描路径
for (let i = 0; i < 120; i += 1) {
  const lines: string[] = [];
  for (let j = 0; j < 30; j += 1) lines.push(`export const handler_${i}_${j} = () => ${i * j};`);
  if (i % 2 === 0) lines.push('const widget_marker = "widget_group";');
  writeFileSync(join(WS_DIR, `mod_${String(i).padStart(3, '0')}.ts`), lines.join('\n'));
}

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

type SearchBody = {
  items?: unknown[];
  count?: number;
  timing?: { source?: string; prepareMs?: number; walkMs?: number; finishMs?: number; totalMs?: number } | null;
  error?: string;
};
const search = async (projectId: string, q: string): Promise<{ status: number; body: SearchBody }> => {
  const res = await fetch(`${BASE}/workspace/search?projectId=${projectId}&q=${encodeURIComponent(q)}`);
  return { status: res.status, body: await res.json() as SearchBody };
};

try {
  const boot = await waitIsolatedServer({
    base: BASE.replace(/\/api$/, ''),
    budgetMs: 180_000,
    envName: 'MTASK_T06861_BOOT_BUDGET',
  });
  ok('H-00 隔离实例就绪', boot.up, boot.up ? { upMs: boot.upMs, attempts: boot.attempts } : bootEvidence(boot));

  if (boot.up) {
    const projRes = await fetch(BASE + '/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `T06861门-${Date.now()}`, workspacePath: WS_DIR }),
    });
    const proj = await projRes.json() as { id?: string; error?: string };
    ok('H-01 建项目并绑定夹具工作空间', projRes.status === 201 && !!proj.id, { status: projRes.status, body: proj });
    const pid = proj.id ?? '';

    const first = await search(pid, 'handler_7_3');
    ok('H-02 首次搜索 source=scan 且 timing 字段完整',
      first.status === 200 && first.body.timing?.source === 'scan'
      && typeof first.body.timing.prepareMs === 'number' && typeof first.body.timing.walkMs === 'number'
      && typeof first.body.timing.finishMs === 'number' && typeof first.body.timing.totalMs === 'number',
      { status: first.status, timing: first.body.timing });

    const second = await search(pid, 'handler_7_3');
    ok('H-03 立即重复搜索 source=cache 且结果一致',
      second.status === 200 && second.body.timing?.source === 'cache' && second.body.count === first.body.count,
      { timing: second.body.timing, count: [first.body.count, second.body.count] });

    const burst = await Promise.all(Array.from({ length: 10 }, () => search(pid, 'widget_marker')));
    const sources = burst.map((r) => r.body.timing?.source);
    const scanCount = sources.filter((s) => s === 'scan').length;
    const counts = new Set(burst.map((r) => r.body.count));
    ok('H-04 并发 10 同参请求仅触发 1 次扫描（single-flight）',
      scanCount === 1 && sources.every((s) => s === 'scan' || s === 'flight' || s === 'cache') && counts.size === 1,
      { sources, counts: [...counts] });

    const refresh = await fetch(BASE + '/workspace/symbols/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: pid }),
    });
    ok('H-05 符号刷新接口返回 200（失效触发前置）', refresh.status === 200, { status: refresh.status });
    const afterInvalidate = await search(pid, 'handler_7_3');
    ok('H-06 索引刷新后同参搜索回到 source=scan（结果缓存随 memo 同步失效）',
      afterInvalidate.status === 200 && afterInvalidate.body.timing?.source === 'scan',
      { timing: afterInvalidate.body.timing });

    const bad = await search(pid, 'x');
    ok('H-07 非法入参仍报错且不污染缓存',
      bad.status !== 200 && typeof bad.body.error === 'string' && bad.body.timing == null,
      { status: bad.status, body: bad.body });
  }
} catch (e) {
  ok('H-99 回归脚本执行完成', false, e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
  if (child.pid) {
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* 进程已退出 */ }
    }
  }
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 15_000))]);
  }
  let cleaned = true;
  for (const dir of [DATA_DIR, WS_DIR]) {
    // SQLite WAL 在进程退出瞬间仍可能被占用：带退避重试，避免误报清理失败
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); lastErr = null; break; }
      catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 1_000)); }
    }
    if (lastErr) cleaned = false;
  }
  ok('H-08 隔离实例与临时目录已清理', cleaned);
}

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
console.log(`启动器：${launcher.label}`);
if (fail > 0) console.log('服务日志尾部：\n' + serverLog.join('').slice(-2000));
process.exit(fail > 0 ? 1 : 0);
