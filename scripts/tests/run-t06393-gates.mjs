/**
 * T06967：批量执行既有 T06393 门禁脚本，采集 PASS/FAIL 原始证据。
 * 每个脚本用 electron-as-node（better-sqlite3 ABI 130），独立临时库，超时 180s。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const OUT = 'C:/pyfix_tmp/mtask-t06967/gates';
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
mkdirSync(OUT, { recursive: true });
const tests = readdirSync(join(ROOT, 'scripts', 'tests')).filter((f) => f.startsWith('verify-t06393-') && f.endsWith('.mts')).filter((f) => !process.env.GATE_FILTER || f.includes(process.env.GATE_FILTER)).sort();
const results = [];
const runOne = (file) => new Promise((resolve) => {
  const child = spawn(ELECTRON, [TSX, join(ROOT, 'scripts', 'tests', file)], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MTask_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 180_000);
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { out += String(d); });
  child.on('exit', (code) => {
    clearTimeout(timer);
    writeFileSync(join(OUT, file.replace(/\.mts$/, '.log')), out, 'utf8');
    const pass = (out.match(/PASS /g) ?? []).length;
    const fail = (out.match(/FAIL /g) ?? []).length;
    results.push({ file, code, pass, fail, tail: out.slice(-400) });
    console.log(`[${code === 0 && fail === 0 ? 'PASS' : 'FAIL'}] ${file} code=${code} pass=${pass} fail=${fail}`);
    resolve();
  });
  child.on('error', (e) => { clearTimeout(timer); results.push({ file, code: -1, pass: 0, fail: 1, tail: String(e) }); resolve(); });
});

for (const file of tests) await runOne(file);
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(results, null, 2), 'utf8');
const bad = results.filter((r) => r.code !== 0 || r.fail > 0);
console.log(`\nT06393 gates: ${results.length - bad.length}/${results.length} green`);
if (bad.length) process.exitCode = 1;
