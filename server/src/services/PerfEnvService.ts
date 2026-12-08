import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { getDb } from '../db/connection';
import { getSetting } from './AppSettings';
import { listRunningScans } from './sonarScan';

const execFileAsync = promisify(execFile);

/**
 * T06630（PRD-JMeter性能测试卡片 §7.2）：GET /perf/env 的环境探测与脚本清单。
 *
 * 只读、不启动压测、不写库。所有路径/模式优先读「设置 → JMeter」的 app_settings；
 * 未配置时回退 PATH 探测，auto 模式最终生效值写进 `mode`。
 * JMX 清单只扫描项目工作空间的 perf / performance / jmx 目录，避免把 node_modules 扫穿。
 */

export type PerfMode = 'jmeter' | 'python_replay';
export type PerfModeSetting = 'auto' | PerfMode;

export interface PerfExecProbe {
  available: boolean;
  path: string;
  version: string;
  hint: string;
}

export interface PerfJmxStage {
  name: string;
  jmx: string;
  /** T06656（FR-8.6 / L-07）：phases[].node_code 可选；缺省 null 表示不做测试地图联动。 */
  nodeCode: string | null;
  threads: number;
  durationSec: number;
  threadsOverride: number | null;
  durationOverride: number | null;
  enabled: boolean;
}

export interface PerfJmxFile {
  path: string;
  scenario: string;
  /** 该脚本在 phases[] 中首个显式 node_code；同一脚本多阶段时取第一个非空值。 */
  nodeCode: string | null;
  samplers: number;
  assertions: number;
  sha256: string;
  size: number;
  mtime: string;
  /** T06633：JMX ThreadGroup 默认值（配置 phases 未覆盖时使用）。 */
  threads: number;
  durationSec: number;
  /** 配置 phases[] 中引用本脚本的阶段；同脚本可被多个阶段复用。 */
  stages: PerfJmxStage[];
  /** 阶段名汇总（无配置映射时回退 scenario），便于前端一行展示。 */
  phaseName: string;
}

export interface PerfEnvView {
  ok: boolean;
  java: PerfExecProbe;
  jmeter: PerfExecProbe;
  python: PerfExecProbe;
  mode: PerfMode | null;
  modeSetting: PerfModeSetting;
  sandbox: { enabled: boolean; port: number; cwd: string };
  jmx: PerfJmxFile[];
  /** T06642（FR-1.5）：脚本数由 jmx[].length 派生，避免前端各自再算一遍。 */
  jmxCount: number;
  limits: { maxThreads: number; maxDurationSec: number; keepCount: number };
  busyBy: 'sonar' | 'perf' | null;
  reasons: string[];
}

const JMX_DIR_NAMES = ['perf', 'performance', 'jmx'];
const JMX_MAX_FILES = 50;
const JMX_MAX_DEPTH = 5;
const PROBE_TTL_MS = 60_000;
let probeCache: { at: number; java: PerfExecProbe; jmeter: PerfExecProbe; python: PerfExecProbe } | null = null;

function cleanVersion(raw: string, pattern: RegExp): string {
  const m = raw.match(pattern);
  return m?.[1]?.trim() ?? raw.split(/\r?\n/)[0]?.trim() ?? '';
}

async function probeExecutable(command: string, args: string[], pattern: RegExp, hint: string): Promise<PerfExecProbe> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { timeout: 15_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
    const text = `${stdout}\n${stderr}`;
    return { available: true, path: command, version: cleanVersion(text, pattern), hint: '' };
  } catch (err) {
    const e = err as { code?: string; stdout?: string; stderr?: string };
    // Windows 的 `where` 失败与命令不存在都走同一提示；不把原始报错全文塞给前端。
    return { available: false, path: '', version: '', hint: hint || (e.code === 'ENOENT' ? `未找到 ${command}` : `执行 ${command} 失败`) };
  }
}

async function probeAll(force = false): Promise<{ java: PerfExecProbe; jmeter: PerfExecProbe; python: PerfExecProbe }> {
  if (!force && probeCache && Date.now() - probeCache.at < PROBE_TTL_MS) {
    return { java: probeCache.java, jmeter: probeCache.jmeter, python: probeCache.python };
  }
  const javaHome = (getSetting('perf.javaHome') ?? '').trim();
  const jmeterPath = (getSetting('perf.jmeterPath') ?? '').trim();
  const javaCmd = javaHome ? path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
  const jmeterCmd = jmeterPath || (process.platform === 'win32' ? 'jmeter.bat' : 'jmeter');
  const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
  const [java, jmeter, python] = await Promise.all([
    probeExecutable(javaCmd, ['-version'], /version\s+"([^"]+)"/i, '未检测到 Java；原生 JMeter 不可用，可走 Python 回放'),
    probeExecutable(jmeterCmd, ['-v'], /Apache JMeter\s+(\d[^\s]*)/i, '未检测到 JMeter；可在「设置 → JMeter」配置路径或使用 Python 回放'),
    probeExecutable(pythonCmd, ['--version'], /Python\s+(\d[^\s]*)/i, '未检测到 Python；无法使用内置回放引擎'),
  ]);
  probeCache = { at: Date.now(), java, jmeter, python };
  return { java, jmeter, python };
}

/** 清空探测缓存：设置保存后下一次 /perf/env 必须拿新值 */
export function invalidatePerfEnvCache(): void {
  probeCache = null;
}

function resolveMode(setting: PerfModeSetting, java: PerfExecProbe, jmeter: PerfExecProbe, python: PerfExecProbe): { mode: PerfMode | null; reason: string } {
  if (setting === 'jmeter') {
    if (!jmeter.available) return { mode: null, reason: '强制 JMeter 模式，但未检测到 JMeter' };
    return { mode: 'jmeter', reason: '' };
  }
  if (setting === 'python_replay') {
    if (!python.available) return { mode: null, reason: '强制回放模式，但未检测到 Python' };
    return { mode: 'python_replay', reason: '' };
  }
  if (jmeter.available && java.available) return { mode: 'jmeter', reason: '' };
  if (python.available) return { mode: 'python_replay', reason: jmeter.available ? 'Java 缺失，自动回退 Python 回放' : 'JMeter/Java 缺失，自动回退 Python 回放' };
  return { mode: null, reason: '未检测到 JMeter/Java 或 Python，无法发起压测' };
}

function projectWorkspace(projectId: string): string {
  if (!projectId) return '';
  const row = getDb().prepare('SELECT workspace_path FROM projects WHERE id = ?').get(projectId) as { workspace_path?: string | null } | undefined;
  return (row?.workspace_path ?? '').trim();
}

function sceneOf(file: string): string {
  return path.basename(file, path.extname(file)).replaceAll(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase() || 'default';
}

function countJmx(content: string, tagPattern: RegExp): number {
  return content.match(tagPattern)?.length ?? 0;
}

function scalarValue(content: string, name: string): string {
  const m = content.match(new RegExp(`<(?:stringProp|intProp|longProp|booleanProp) name="${name.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')}">([^<]*)<`));
  return (m?.[1] ?? '').trim();
}

/** T06633：JMX ThreadGroup 默认线程/时长，作为 phases 未覆盖时的回填值。 */
export function parseJmxDefaults(content: string): { threads: number; durationSec: number } {
  const threads = Number(scalarValue(content, 'ThreadGroup.num_threads'));
  const duration = Number(scalarValue(content, 'ThreadGroup.duration'));
  return {
    threads: Number.isFinite(threads) && threads > 0 ? threads : 1,
    durationSec: Number.isFinite(duration) && duration > 0 ? duration : 0,
  };
}

interface PhaseConfigRow {
  name: string;
  jmx: string;
  nodeCode: string | null;
  enabled: boolean;
  threadsOverride: number | null;
  durationOverride: number | null;
}

function parseNullableInt(raw: string): number | null {
  const value = raw.trim();
  if (!value || value === 'null' || value === '~') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * T06633：轻量解析 jmeter-config.yml 的 `phases[]`（只取脚本选择需要的五个字段）。
 * 不引入 yaml 依赖：配置由本项目维护，字段固定；逐行解析可保留注释与引号，失败只返回空阶段。
 */
export function parsePhaseConfig(content: string): PhaseConfigRow[] {
  const lines = content.split(/\r?\n/);
  const rows: PhaseConfigRow[] = [];
  let inPhases = false;
  let current: PhaseConfigRow | null = null;
  const push = () => {
    if (current?.name && current.jmx) rows.push(current);
    current = null;
  };
  for (const raw of lines) {
    const line = raw.replaceAll('\t', ' ');
    if (/^phases\s*:/.test(line)) { inPhases = true; continue; }
    if (inPhases && /^\S/.test(line) && !/^phases\s*:/.test(line)) { push(); break; }
    if (!inPhases) continue;
    const item = line.match(/^\s*-\s+(.*)$/);
    if (item) {
      push();
      const name = item[1].match(/name\s*:\s*["']?([^"'#]+)["']?/);
      current = { name: (name?.[1] ?? '').trim(), jmx: '', nodeCode: null, enabled: true, threadsOverride: null, durationOverride: null };
      continue;
    }
    if (!current) continue;
    const field = line.match(/^\s+([a-zA-Z_]+)\s*:\s*(.*)$/);
    if (!field) continue;
    const key = field[1];
    const value = field[2].replace(/\s+#.*$/, '').trim().replaceAll(/(?:^["'])|(?:["']$)/g, '');
    if (key === 'jmx') current.jmx = value;
    else if (key === 'node_code') current.nodeCode = value || null;
    else if (key === 'enabled') current.enabled = value !== 'false';
    else if (key === 'threads_override') current.threadsOverride = parseNullableInt(value);
    else if (key === 'duration_override') current.durationOverride = parseNullableInt(value);
  }
  push();
  return rows;
}

function findPhaseConfig(workspace: string): { path: string; dir: string } | null {
  for (const rel of ['perf/config/jmeter-config.yml', 'perf/jmeter-config.yml', 'jmeter-config.yml']) {
    const full = path.join(workspace, rel);
    if (existsSync(full)) return { path: full, dir: path.dirname(full) };
  }
  return null;
}

function resolvePhaseJmx(workspace: string, configDir: string, jmx: string): string {
  const candidates = [path.resolve(configDir, jmx), path.resolve(workspace, jmx)];
  for (const full of candidates) {
    if (existsSync(full)) return path.relative(workspace, full).split(path.sep).join('/');
  }
  return jmx.split(path.sep).join('/');
}

function walkJmx(dir: string, depth: number, out: string[]): void {
  if (depth > JMX_MAX_DEPTH || out.length >= JMX_MAX_FILES || !existsSync(dir)) return;
  let entries: string[] = [];
  try { entries = readdirSync(dir); } catch { return; }
  for (const name of entries) {
    if (out.length >= JMX_MAX_FILES) return;
    const full = path.join(dir, name);
    let stat: ReturnType<typeof statSync>;
    try { stat = statSync(full); } catch { continue; }
    if (stat.isDirectory()) walkJmx(full, depth + 1, out);
    else if (stat.isFile() && name.toLowerCase().endsWith('.jmx')) out.push(full);
  }
}

export function listPerfJmx(projectId: string): PerfJmxFile[] {
  const workspace = projectWorkspace(projectId);
  if (!workspace || !existsSync(workspace)) return [];
  const roots = JMX_DIR_NAMES.map((n) => path.join(workspace, n)).filter((p) => existsSync(p));
  const files: string[] = [];
  for (const root of roots) walkJmx(root, 0, files);
  const phaseConfig = findPhaseConfig(workspace);
  const phases = phaseConfig ? parsePhaseConfig(readFileSync(phaseConfig.path, 'utf8')) : [];
  const seen = new Set<string>();
  const result: PerfJmxFile[] = [];
  for (const full of files) {
    const rel = path.relative(workspace, full).split(path.sep).join('/');
    if (seen.has(rel)) continue;
    seen.add(rel);
    try {
      const content = readFileSync(full, 'utf8');
      const stat = statSync(full);
      const defaults = parseJmxDefaults(content);
      const matched = phaseConfig
        ? phases.map((p) => ({ ...p, resolved: resolvePhaseJmx(workspace, phaseConfig.dir, p.jmx) }))
          .filter((p) => p.resolved === rel)
        : [];
      const stages: PerfJmxStage[] = matched.map((p) => ({
        name: p.name,
        jmx: p.resolved,
        nodeCode: p.nodeCode,
        threads: p.threadsOverride ?? defaults.threads,
        durationSec: p.durationOverride ?? defaults.durationSec,
        threadsOverride: p.threadsOverride,
        durationOverride: p.durationOverride,
        enabled: p.enabled,
      }));
      result.push({
        path: rel,
        scenario: sceneOf(full),
        samplers: countJmx(content, /<HTTPSamplerProxy\b/g) + countJmx(content, /<HTTPSampler\b/g),
        assertions: countJmx(content, /<ResponseAssertion\b/g),
        sha256: createHash('sha256').update(content).digest('hex'),
        size: stat.size,
        mtime: stat.mtime.toISOString(),
        nodeCode: stages.find((s) => s.nodeCode)?.nodeCode ?? null,
        threads: stages[0]?.threads ?? defaults.threads,
        durationSec: stages[0]?.durationSec ?? defaults.durationSec,
        stages,
        phaseName: stages.length ? stages.map((s) => s.name).join(' / ') : sceneOf(full),
      });
    } catch { /* 单个脚本读失败不影响其它脚本 */ }
  }
  return result.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * T06656（FR-8.6 / L-07）：按脚本显式映射解析测试节点 code。
 * 只读 `phases[].node_code`，禁止用 path/title 猜测；配置缺省或脚本不在 phases[] 时返回 null。
 */
export function resolvePerfNodeCode(projectId: string, jmxPath: string): string | null {
  const workspace = projectWorkspace(projectId);
  if (!workspace || !jmxPath.trim()) return null;
  const config = findPhaseConfig(workspace);
  if (!config || !existsSync(config.path)) return null;
  let phases: PhaseConfigRow[] = [];
  try { phases = parsePhaseConfig(readFileSync(config.path, 'utf8')).filter((p) => p.nodeCode); } catch { return null; }
  if (!phases.length) return null;
  const absWorkspace = path.resolve(workspace);
  let rel = jmxPath.split(path.sep).join('/');
  if (path.isAbsolute(jmxPath)) {
    const absJmx = path.resolve(jmxPath);
    if (!absJmx.startsWith(absWorkspace)) return null;
    rel = path.relative(absWorkspace, absJmx).split(path.sep).join('/');
  }
  const match = phases.find((p) => resolvePhaseJmx(workspace, config.dir, p.jmx) === rel);
  return match?.nodeCode?.trim() || null;
}

function busyBy(projectId: string): 'sonar' | 'perf' | null {
  if (projectId) {
    const perf = getDb().prepare(`SELECT 1 FROM perf_runs WHERE project_id = ? AND status IN ('queued','running') AND archived = 0 LIMIT 1`).get(projectId);
    if (perf) return 'perf';
  }
  if (listRunningScans().length > 0) return 'sonar';
  return null;
}

export async function probePerfEnv(projectId: string, force = false): Promise<PerfEnvView> {
  const { java, jmeter, python } = await probeAll(force);
  const modeSettingRaw = (getSetting('perf.mode') ?? 'auto').trim().toLowerCase();
  const modeSetting: PerfModeSetting = modeSettingRaw === 'jmeter' || modeSettingRaw === 'python_replay' ? modeSettingRaw : 'auto';
  const effective = resolveMode(modeSetting, java, jmeter, python);
  const sandboxEnabled = getSetting('perf.sandboxEnabled') !== '0';
  const sandboxPort = Number((getSetting('perf.sandboxPort') ?? '8011').trim()) || 8011;
  const sandboxCwd = (getSetting('perf.sandboxCwd') ?? 'perf/sandbox').trim() || 'perf/sandbox';
  const reasons = [
    java.available ? '' : java.hint,
    jmeter.available ? '' : jmeter.hint,
    python.available ? '' : python.hint,
    effective.reason,
  ].filter(Boolean);
  const jmx = listPerfJmx(projectId);
  return {
    ok: effective.mode !== null && !(modeSetting === 'jmeter' && !java.available),
    java, jmeter, python,
    mode: effective.mode, modeSetting,
    sandbox: { enabled: sandboxEnabled, port: sandboxPort, cwd: sandboxCwd },
    jmx,
    jmxCount: jmx.length,
    limits: { maxThreads: 1000, maxDurationSec: 3600, keepCount: 10 },
    busyBy: busyBy(projectId),
    reasons,
  };
}
