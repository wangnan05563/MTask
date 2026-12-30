/**
 * T09309 验证：Tailscale 启动竞态导致的「实际可访问但状态误显未运行」修复。
 *
 * 背景（生产实测）：Windows 开机登录时 MTask 后端先于 tailscale-ipn 就绪，
 * tryAutoStartTunnel 在 21:32:03 只尝试一次，tailscale 当时 BackendState=NeedsLogin，
 * 被记为「跳过」后永不重试；10 秒后 tailscale 进入 Running，持久化的 Funnel 配置继续
 * 转发 /mtask/，但 MTask 内存状态一直是 stopped，页面恒显「未运行 · tailscale」。
 *
 * 覆盖场景（每个场景独立子进程 + 独立数据目录 + 假 tailscale CLI，不触碰真实 Tailscale）：
 *  1) main      ：前两次 status --json 返回 NeedsLogin（模拟开机竞态），第三次 Running；此时 Funnel 尚未配置，
 *                 断言自动重试成功、funnel --bg 参数正确、状态变 running、publicUrl 正确、重试停止。
 *  2) nonretry  ：BackendState=Running 但 MagicDNS 未开（确定性失败）→ 只尝试一次，不空转重试。
 *  3) adopt     ：复现生产当前形态：Funnel 配置已在 tailscaled 持久生效且反代目标=后端端口 →
 *                 只读探测直接接管为 running，不重复执行 funnel --bg。
 *  4) transient ：启动后 funnel status 连续 CLI 失败：1~2 次失败仍保持 running（不误判宕机），
 *                 第 3 次连续失败才置 stopped 并清空 publicUrl。
 *
 * 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t09309-tunnel-status.mts
 * 产物：C:/pyfix_tmp/t09309-tunnel-status/（result.json / report.txt / 各场景 workDir）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outRoot = 'C:/pyfix_tmp/t09309-tunnel-status';
const tsxCli = path.join(root, 'node_modules/tsx/dist/cli.mjs');
const selfFile = fileURLToPath(import.meta.url);

type CheckResult = { name: string; ok: boolean; detail: string };
const results: CheckResult[] = [];
function check(name: string, cond: boolean, detail = ''): void {
  results.push({ name, ok: Boolean(cond), detail });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// 子进程场景实现
// ---------------------------------------------------------------------------
async function runScenarioChild(scenario: string): Promise<void> {
  const workDir = path.join(outRoot, scenario);
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(workDir, 'tunnel'), { recursive: true });

  // 假 tailscale CLI：用 node 可执行文件当 binaryPath，把无扩展名脚本 status / funnel 放到 cwd，
  // 这样 `node status --json` / `node funnel status --json` / `node funnel --bg ...` 都会被 Node 当脚本执行。
  const fakeScript = `
const fs = require('node:fs');
const path = require('node:path');
const dir = __dirname;
const statePath = path.join(dir, 'fake-state.json');
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'fake-calls.log'), JSON.stringify(args) + '\\n');
const mode = path.basename(process.argv[1]);
if (mode === 'status') {
  state.statusCalls = (state.statusCalls || 0) + 1;
  save();
  if (state.backendState === 'magicdns_off') {
    console.log(JSON.stringify({ BackendState: 'Running', Self: { DNSName: '' } }));
    process.exit(0);
  }
  const readyAfter = state.readyAfter ?? 0;
  if (state.statusCalls <= readyAfter) {
    console.log(JSON.stringify({ BackendState: 'NeedsLogin' }));
    process.exit(0);
  }
  console.log(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'fake-tailnet.ts.net.' } }));
  process.exit(0);
}
if (mode === 'funnel') {
  if (args[0] === 'status') {
    if (state.funnelConfigured !== true) {
      console.log(JSON.stringify({ AllowFunnel: {}, Web: {} }));
      process.exit(0);
    }
    if ((state.funnelStatusFailRemaining ?? 0) > 0) {
      state.funnelStatusFailRemaining -= 1;
      save();
      console.error('simulated tailscale cli failure');
      process.exit(1);
    }
    console.log(JSON.stringify({
      TCP: { '443': { HTTPS: true } },
      Web: { 'fake-tailnet.ts.net:443': { Handlers: { '/mtask/': { Proxy: 'http://127.0.0.1:' + state.port } } } },
      AllowFunnel: { 'fake-tailnet.ts.net:443': true },
    }));
    process.exit(0);
  }
  if (args[0] === '--bg') {
    state.funnelConfigured = true;
    save();
    console.log('Funnel started');
    process.exit(0);
  }
  process.exit(0);
}
process.exit(2);
`;
  fs.writeFileSync(path.join(workDir, 'status'), fakeScript, 'utf8');
  fs.writeFileSync(path.join(workDir, 'funnel'), fakeScript, 'utf8');

  const port = scenario === 'main' ? 39931 : scenario === 'nonretry' ? 39932 : scenario === 'transient' ? 39933 : 39934;
  const baseState = { backendState: 'running', statusCalls: 0, readyAfter: 0, port, funnelStatusFailRemaining: 0, funnelConfigured: false };
  const fakeState = scenario === 'main'
    ? { ...baseState, readyAfter: 2 }
    : scenario === 'nonretry'
      ? { ...baseState, backendState: 'magicdns_off' }
      : scenario === 'transient'
        ? { ...baseState, funnelStatusFailRemaining: 999 }
        : { ...baseState, funnelConfigured: true }; // adopt：Funnel 配置已持久生效
  fs.writeFileSync(path.join(workDir, 'fake-state.json'), JSON.stringify(fakeState), 'utf8');
  fs.writeFileSync(path.join(workDir, 'fake-calls.log'), '', 'utf8');

  const config = {
    provider: 'tailscale',
    localPort: port,
    cpolarAuthtoken: '',
    binaryPath: process.execPath,
    autoStart: true,
    tunnelMode: 'quick',
    tunnelId: '',
    tunnelName: '',
    credentialsFile: '',
    hostname: '',
    certFile: '',
    pathPrefix: '/mtask/',
    accessToken: 'test-token-t09309',
  };
  fs.writeFileSync(path.join(workDir, 'tunnel', 'tunnel-config.json'), JSON.stringify(config, null, 2), 'utf8');

  const readCalls = (): string[][] => fs.readFileSync(path.join(workDir, 'fake-calls.log'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as string[]);
  const readState = (): Record<string, number | string> => JSON.parse(fs.readFileSync(path.join(workDir, 'fake-state.json'), 'utf8'));

  process.env.MTask_DATA_DIR = workDir;
  process.env.MTASK_TUNNEL_AUTO_START_RETRY_DELAYS = '150,150,200';
  delete process.env.MTASK_TUNNEL_AUTO_START;
  delete process.env.TUNNEL_PORT;
  process.chdir(workDir);

  const express = (await import('express')).default;
  const tunnelModule = await import('../../server/src/routes/tunnel');
  const { tryAutoStartTunnel } = tunnelModule;
  const app = express();
  app.use(express.json());
  app.use('/api/tunnel', tunnelModule.default);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const httpPort = (server.address() as AddressInfo).port;
  const statusUrl = `http://127.0.0.1:${httpPort}/api/tunnel/status`;
  const getStatus = async (): Promise<Record<string, any>> => (await fetch(statusUrl)).json() as Promise<Record<string, any>>;
  const postStop = async (): Promise<void> => { await fetch(statusUrl.replace('/status', '/stop'), { method: 'POST' }); };

  try {
    if (scenario === 'main') {
      const first = await tryAutoStartTunnel();
      check('[main] 首次自动启动失败并留痕（尚未登录）', first.started === false && first.reason.includes('尚未登录') && first.attempt === 1, JSON.stringify(first));
      const st1 = await getStatus();
      check('[main] 首次失败后状态 stopped', st1.status === 'stopped' && st1.autoStartResult?.started === false && st1.autoStartResult?.attempt === 1, JSON.stringify(st1.autoStartResult));

      // 等重试把状态推到 running
      let st: Record<string, any> = st1;
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline && st.status !== 'running') {
        await sleep(30);
        st = await getStatus();
      }
      check('[main] 重试后状态 running', st.status === 'running', JSON.stringify({ status: st.status, publicUrl: st.publicUrl, provider: st.provider }));
      check('[main] publicUrl 正确（host + pathPrefix）', st.publicUrl === 'https://fake-tailnet.ts.net/mtask/', String(st.publicUrl));
      check('[main] provider 上报 tailscale', st.provider === 'tailscale', String(st.provider));
      const auto = st.autoStartResult ?? {};
      check('[main] autoStartResult 最终 started=true 且 attempt=3', auto.started === true && auto.attempt === 3 && String(auto.reason).includes('已自动开启'), JSON.stringify(auto));

      await sleep(350); // 等 start() 后异步 refreshStatus 落盘
      const calls = readCalls();
      const statusCalls = calls.filter((c) => c.length === 1 && c[0] === '--json');
      const funnelBg = calls.filter((c) => c[0] === '--bg');
      const funnelStatus = calls.filter((c) => c[0] === 'status');
      check('[main] status --json 调用 3 次（2 次竞态 + 1 次成功）', statusCalls.length === 3, `count=${statusCalls.length}`);
      check('[main] 仅执行一次 funnel --bg，参数含 --set-path /mtask/ 与目标端口',
        funnelBg.length === 1 && funnelBg[0].includes('--yes') && funnelBg[0].includes('--set-path') && funnelBg[0].includes('/mtask/') && funnelBg[0].includes(`http://127.0.0.1:${port}`),
        JSON.stringify(funnelBg));
      check('[main] 启动后刷新过 funnel status --json', funnelStatus.length >= 1, `count=${funnelStatus.length}`);

      await sleep(500);
      const statusCallsLater = readCalls().filter((c) => c.length === 1 && c[0] === '--json').length;
      check('[main] 成功后不再继续重试', statusCallsLater === 3, `count=${statusCallsLater}`);

      const stAfter = await getStatus();
      check('[main] 稳定后仍为 running 且 publicUrl 保留', stAfter.status === 'running' && stAfter.publicUrl === 'https://fake-tailnet.ts.net/mtask/', `${stAfter.status}/${stAfter.publicUrl}`);
    } else if (scenario === 'nonretry') {
      const first = await tryAutoStartTunnel();
      check('[nonretry] MagicDNS 未开被判定为不可重试失败', first.started === false && first.reason.includes('MagicDNS') && first.attempt === 1, JSON.stringify(first));
      await sleep(700);
      const st = await getStatus();
      const calls = readCalls();
      const statusCalls = calls.filter((c) => c.length === 1 && c[0] === '--json');
      check('[nonretry] 不重试：status --json 仅 1 次', statusCalls.length === 1, `count=${statusCalls.length}`);
      check('[nonretry] 未执行 funnel --bg，状态仍 stopped', st.status === 'stopped' && st.autoStartResult?.attempt === 1 && calls.every((c) => c[0] !== '--bg'), JSON.stringify(st.autoStartResult));
    } else if (scenario === 'adopt') {
      // 复现生产当前形态：tailscaled 里 Funnel 配置早已持久生效，MTask 重启后首次 autoStart 即 Running
      const first = await tryAutoStartTunnel();
      check('[adopt] Funnel 配置已持久生效时首次即接管成功', first.started === true && first.attempt === 1, JSON.stringify(first));
      await sleep(350);
      const st = await getStatus();
      check('[adopt] 状态 running 且 publicUrl 正确（未运行→运行中）',
        st.status === 'running' && st.publicUrl === 'https://fake-tailnet.ts.net/mtask/' && st.provider === 'tailscale',
        JSON.stringify({ status: st.status, publicUrl: st.publicUrl, provider: st.provider }));
      const calls = readCalls();
      const funnelBg = calls.filter((c) => c[0] === '--bg');
      const statusCalls = calls.filter((c) => c.length === 1 && c[0] === '--json');
      const funnelProbe = calls.filter((c) => c[0] === 'status' && c[1] === '--json');
      check('[adopt] 接管不重复执行 funnel --bg（不触碰已有 Funnel 配置）', funnelBg.length === 0, JSON.stringify(funnelBg));
      check('[adopt] 只读探测/刷新 funnel status（探测 + 周期刷新）', statusCalls.length === 1 && funnelProbe.length >= 2, `status=${statusCalls.length}, funnelStatus=${funnelProbe.length}`);
    } else if (scenario === 'transient') {
      const first = await tryAutoStartTunnel();
      check('[transient] 首次即成功（Running）', first.started === true && first.attempt === 1, JSON.stringify(first));
      await sleep(500); // 首轮 refresh（失败 #1）已发生
      let st = await getStatus();
      let failCount = readState().funnelStatusFailRemaining as number;
      check('[transient] 第 1 次 CLI 失败不误判 stopped', st.status === 'running' && st.publicUrl !== null && failCount === 998, `status=${st.status}, remain=${failCount}`);

      // 等第 2 次失败发生（下一次 5s 周期）
      const deadline2 = Date.now() + 8000;
      while (Date.now() < deadline2 && (readState().funnelStatusFailRemaining as number) > 997) await sleep(50);
      st = await getStatus();
      failCount = readState().funnelStatusFailRemaining as number;
      check('[transient] 第 2 次 CLI 失败仍保持 running', failCount === 997 && st.status === 'running' && st.publicUrl !== null, `status=${st.status}, remain=${failCount}`);

      // 等第 3 次连续失败 → stopped + publicUrl 清空
      const deadline3 = Date.now() + 9000;
      while (Date.now() < deadline3 && (readState().funnelStatusFailRemaining as number) > 996) await sleep(50);
      await sleep(150);
      st = await getStatus();
      failCount = readState().funnelStatusFailRemaining as number;
      check('[transient] 第 3 次连续失败才判 stopped 并清空 publicUrl', failCount === 996 && st.status === 'stopped' && st.publicUrl === null, `status=${st.status}, publicUrl=${st.publicUrl}, remain=${failCount}`);
    }
  } finally {
    await postStop().catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// ---------------------------------------------------------------------------
// 父进程：顺序跑子场景 + 静态断言 + 汇总
// ---------------------------------------------------------------------------
async function runChild(scenario: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [tsxCli, selfFile, 'child', scenario], {
      cwd: root,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (d: Buffer) => { output += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { output += d.toString(); });
    child.on('exit', (code) => resolve({ code: code ?? 1, output }));
  });
}

async function main(): Promise<void> {
  fs.rmSync(outRoot, { recursive: true, force: true });
  fs.mkdirSync(outRoot, { recursive: true });
  let childFail = 0;
  const lines: string[] = [];
  for (const scenario of ['main', 'nonretry', 'adopt', 'transient']) {
    console.log(`\n===== scenario: ${scenario} =====`);
    const r = await runChild(scenario);
    process.stdout.write(r.output);
    lines.push(`--- ${scenario} (exit=${r.code}) ---\n${r.output}`);
    const fails = r.output.split(/\r?\n/).filter((l) => l.startsWith('FAIL ')).length;
    const passes = r.output.split(/\r?\n/).filter((l) => l.startsWith('PASS ')).length;
    for (const l of r.output.split(/\r?\n/).filter((x) => x.startsWith('PASS ') || x.startsWith('FAIL '))) {
      const m = /^(PASS|FAIL) ([^:]+)/.exec(l);
      if (m) results.push({ name: `${scenario}:${m[2].trim()}`, ok: m[1] === 'PASS', detail: '' });
    }
    if (r.code !== 0 || fails > 0) childFail += 1;
    void passes;
  }

  // 静态断言：界面轮询 /tunnel/status，后端状态恢复后页面无需手动刷新
  const panelSrc = fs.readFileSync(path.join(root, 'web/src/pages/TunnelPanel.tsx'), 'utf8');
  const pollOk = /setInterval\(\(\) => \{[\s\S]*?\/tunnel\/status[\s\S]*?\}, 3000\)/.test(panelSrc);
  check('[ui] TunnelPanel 每 3s 轮询 /tunnel/status（隐藏页签暂停）', pollOk && panelSrc.includes("document.visibilityState === 'hidden'"));
  const routeSrc = fs.readFileSync(path.join(root, 'server/src/routes/tunnel.ts'), 'utf8');
  check('[static] /stop 与 /start 均取消待执行的自动重试', (routeSrc.match(/cancelAutoStartRetry\(\)/g) ?? []).length >= 3);

  const pass = results.filter((r) => r.ok).length;
  const fail = results.filter((r) => !r.ok).length;
  const summary = {
    task: 'T09309',
    scenario: 'fake-tailscale auto-start retry + status accuracy',
    pass,
    fail,
    childFail,
    checks: results,
  };
  fs.writeFileSync(path.join(outRoot, 'result.json'), JSON.stringify(summary, null, 2), 'utf8');
  const report = results.map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.detail ? ` :: ${r.detail}` : ''}`).join('\n');
  fs.writeFileSync(path.join(outRoot, 'report.txt'), report + `\n\nRESULT pass=${pass} fail=${fail}\n`, 'utf8');
  console.log(`\n===== RESULT: pass=${pass} fail=${fail} =====`);
  process.exit(fail > 0 || childFail > 0 ? 1 : 0);
}

if (process.argv[2] === 'child') {
  runScenarioChild(process.argv[3]).catch((err) => {
    console.error('child scenario crashed:', err);
    process.exit(1);
  });
} else {
  void main();
}