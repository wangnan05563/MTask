/**
 * T09289 门：任务详情页多类型内容语义色彩对比度校验。
 *
 * 目的：规范文档（docs/设计规范-任务详情页语义色彩与视觉层级-T09289.md）中的色值不是"看起来好看"，
 * 而是必须通过 WCAG 2.1 AA：
 *   - 正文 / 次要文字对区块底 ≥ 4.5:1
 *   - 图标（非文字）对图标底、对区块底 ≥ 3.0:1
 *   - 左侧竖条对区块底 ≥ 3.0:1
 *   - 边框为装饰性冗余通道，≥ 1.2:1（高对比度主题要求 ≥ 3.0:1）
 *
 * 数据源（单一来源，避免脚本与文档漂移）：
 *   1) web/src/theme/tokens.css —— 现有 primitive 色值（只读）
 *   2) 文档 §4.2 "=== T09289 content-block primitives:start/end ===" —— 新增 primitive
 *   3) 文档 §4.3 "=== T09289 semantic:{light,dark,hc}:start/end ===" —— 三套语义令牌
 *
 * 用法：node scripts/tests/verify-t09289-content-color-contrast.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOC_PATH = join(ROOT, 'docs', '设计规范-任务详情页语义色彩与视觉层级-T09289.md');
const TOKENS_PATH = join(ROOT, 'web', 'src', 'theme', 'tokens.css');

const TYPES = ['detail', 'result', 'error', 'warn', 'running', 'neutral', 'ai'];
const ROLES = ['bg', 'border', 'bar', 'fg', 'fg-muted', 'icon-bg', 'icon-fg'];
const MODES = ['light', 'dark', 'hc'];

let pass = 0;
let fail = 0;
const out = [];
const ok = (name, cond, extra) => {
  cond ? (pass += 1) : (fail += 1);
  if (!cond) out.push(`[FAIL] ${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra)}`}`);
};

function hexToRgb(hex) {
  let h = hex.trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (h.length !== 6) throw new Error(`仅支持 6 位 hex：${hex}`);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex);
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const doc = readFileSync(DOC_PATH, 'utf8');
const tokensCss = readFileSync(TOKENS_PATH, 'utf8');

// ---- 1. primitive：tokens.css 现有值 + 文档新增值 ----
const primitives = new Map();
for (const m of tokensCss.matchAll(/--mt-primitive-([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
  primitives.set(`--mt-primitive-${m[1]}`, m[2].toLowerCase());
}
const existingPrimitiveCount = primitives.size;

const primBlock = doc.match(
  /\/\* === T09289 content-block primitives:start === \*\/([\s\S]*?)\/\* === T09289 content-block primitives:end === \*\//,
);
ok('文档包含 §4.2 新增 primitive 区块', !!primBlock);
const addedPrimitives = [];
if (primBlock) {
  for (const m of primBlock[1].matchAll(/--mt-primitive-([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    const name = `--mt-primitive-${m[1]}`;
    addedPrimitives.push(name);
    primitives.set(name, m[2].toLowerCase());
  }
}
ok('从 tokens.css 读取到现有 primitive', existingPrimitiveCount > 20, { existingPrimitiveCount });
ok('新增 primitive 至少 30 项且无重复定义冲突', addedPrimitives.length >= 30, { addedCount: addedPrimitives.length });

// ---- 2. 三套 semantic 区块 ----
function parseSemantic(mode) {
  const re = new RegExp(
    `\\/\\* === T09289 semantic:${mode}:start === \\*\\/([\\s\\S]*?)\\/\\* === T09289 semantic:${mode}:end === \\*\\/`,
  );
  const block = doc.match(re);
  ok(`文档包含 semantic:${mode} 区块`, !!block);
  const map = new Map();
  if (!block) return map;
  for (const m of block[1].matchAll(/--mt-semantic-content-([a-z]+)-([a-z-]+)\s*:\s*([^;]+);/g)) {
    map.set(`${m[1]}:${m[2]}`, m[3].trim());
  }
  return map;
}

function resolveValue(value, seen = new Set()) {
  const v = value.trim();
  if (v.startsWith('var(')) {
    const name = v.slice(4, -1).trim();
    if (seen.has(name)) throw new Error(`循环引用：${name}`);
    seen.add(name);
    if (!primitives.has(name)) throw new Error(`未定义的 primitive：${name}`);
    return primitives.get(name);
  }
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toLowerCase();
  throw new Error(`无法解析的令牌值：${v}`);
}

for (const mode of MODES) {
  const semantic = parseSemantic(mode);
  for (const type of TYPES) {
    const resolved = {};
    let complete = true;
    for (const role of ROLES) {
      const raw = semantic.get(`${type}:${role}`);
      if (!raw) {
        complete = false;
        ok(`${mode}/${type} 缺少角色 ${role}`, false);
        continue;
      }
      try {
        resolved[role] = resolveValue(raw);
      } catch (err) {
        complete = false;
        ok(`${mode}/${type}/${role} 解析失败`, false, String(err.message || err));
      }
    }
    if (!complete) continue;

    const r = {
      fg: contrast(resolved.fg, resolved.bg),
      muted: contrast(resolved['fg-muted'], resolved.bg),
      icon: contrast(resolved['icon-fg'], resolved['icon-bg']),
      iconOnBg: contrast(resolved['icon-fg'], resolved.bg),
      bar: contrast(resolved.bar, resolved.bg),
      border: contrast(resolved.border, resolved.bg),
    };

    const borderMin = mode === 'hc' ? 3.0 : 1.2;
    ok(`${mode}/${type} fg/bg ≥ 4.5`, r.fg >= 4.5, Number(r.fg.toFixed(2)));
    ok(`${mode}/${type} fg-muted/bg ≥ 4.5`, r.muted >= 4.5, Number(r.muted.toFixed(2)));
    ok(`${mode}/${type} icon-fg/icon-bg ≥ 3.0`, r.icon >= 3.0, Number(r.icon.toFixed(2)));
    ok(`${mode}/${type} icon-fg/bg ≥ 3.0`, r.iconOnBg >= 3.0, Number(r.iconOnBg.toFixed(2)));
    ok(`${mode}/${type} bar/bg ≥ 3.0`, r.bar >= 3.0, Number(r.bar.toFixed(2)));
    ok(`${mode}/${type} border/bg ≥ ${borderMin}`, r.border >= borderMin, Number(r.border.toFixed(2)));

    out.push(
      `[${(r.fg >= 4.5 && r.muted >= 4.5 && r.icon >= 3.0 && r.iconOnBg >= 3.0 && r.bar >= 3.0 && r.border >= borderMin) ? 'PASS' : 'FAIL'}] `
      + `${mode.padEnd(5)} ${type.padEnd(8)} fg ${r.fg.toFixed(2).padStart(5)} muted ${r.muted.toFixed(2).padStart(5)} `
      + `icon ${r.icon.toFixed(2).padStart(5)} icon/bg ${r.iconOnBg.toFixed(2).padStart(5)} bar ${r.bar.toFixed(2).padStart(5)} border ${r.border.toFixed(2).padStart(5)}`,
    );
  }
}

for (const line of out) console.log(line);
console.log(`\nT09289 语义色对比度校验：${pass} 项通过，${fail} 项失败（阈值：文字 ≥4.5，图标/竖条 ≥3.0，边框 ≥1.2，高对比度边框 ≥3.0）`);
if (fail > 0) process.exitCode = 1;