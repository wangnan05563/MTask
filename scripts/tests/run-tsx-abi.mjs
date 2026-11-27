/**
 * T06414 验收启动器：本机 better-sqlite3 的 ABI 与 PATH 里的 node 可能不一致，
 * 自动探测可加载原生模块的 launcher（node → Electron-as-node），再跑 tsx。
 *
 * 用法：node scripts/tests/run-tsx-abi.mjs <script.mts> [...args]
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const args = process.argv.slice(2);
if (!args.length) {
  console.error('用法：node scripts/tests/run-tsx-abi.mjs <script.mts> [...args]');
  process.exit(2);
}
if (!existsSync(TSX)) {
  console.error(`tsx 不存在：${TSX}`);
  process.exit(2);
}

const candidates = [
  { exec: process.execPath, env: {}, label: 'node' },
  { exec: join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), env: { ELECTRON_RUN_AS_NODE: '1' }, label: 'electron-as-node' },
];
let launcher = null;
for (const c of candidates) {
  if (!existsSync(c.exec)) continue;
  try {
    execFileSync(c.exec, ['-e', "new (require('better-sqlite3'))(':memory:').close();"], {
      cwd: ROOT,
      env: { ...process.env, ...c.env },
      stdio: 'pipe',
      timeout: 30_000,
    });
    launcher = c;
    break;
  } catch { /* 换下一个 */ }
}
if (!launcher) {
  console.error('没有可用的 Node/Electron 启动器（better-sqlite3 原生模块加载失败）');
  process.exit(2);
}

const child = spawn(launcher.exec, [TSX, ...args], {
  cwd: ROOT,
  env: { ...process.env, ...launcher.env },
  stdio: 'inherit',
});
child.on('error', (e) => {
  console.error(`启动失败：${e.message}`);
  process.exitCode = 2;
});
child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`子进程被信号终止：${signal}`);
    process.exitCode = 1;
  } else {
    process.exitCode = code ?? 1;
  }
});
