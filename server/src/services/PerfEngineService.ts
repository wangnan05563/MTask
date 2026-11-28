import path from 'node:path';

/**
 * T06634（PRD §6.1 FR-1.3 / AC-04）：压测引擎双模式适配。
 *
 * 只做「选哪种引擎 + 怎么起进程 + 结论怎么声明」，不执行、不写阶段。
 * 选型优先级：显式 jmeter/python_replay 必须满足依赖；auto 先 JMeter 原生，
 * 缺 Java/JMeter 时回退 Python 回放，并在声明里明确「回放（非原生）」。
 */

export type PerfEngineMode = 'jmeter' | 'python_replay';
export type PerfRequestedMode = PerfEngineMode | 'auto';

export interface PerfEngineAvailability {
  java: boolean;
  jmeter: boolean;
  python: boolean;
  javaVersion?: string;
  jmeterVersion?: string;
  pythonVersion?: string;
}

export interface PerfEngineSelection {
  requestedMode: PerfRequestedMode;
  mode: PerfEngineMode;
  label: string;
  /** 结论区/报告首行使用的模式声明（AC-04 要求回退时必须含「回放（非原生）」）。 */
  declaration: string;
  fallback: boolean;
  reason: string;
}

export class PerfEngineError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly hint?: string) {
    super(message);
    this.name = 'PerfEngineError';
  }
}

const HINT_ENV = '未找到可用压测引擎。可安装 JMeter/Java 后重试，或安装 Python 使用内置回放引擎';
const HINT_JMETER = '强制 JMeter 模式需要 Java 与 JMeter；也可切回 auto 使用回放引擎';
const HINT_PYTHON = '强制回放模式需要 Python；也可切回 auto 尝试 JMeter';

function normalizedMode(raw: string | undefined): PerfRequestedMode {
  return raw === 'jmeter' || raw === 'python_replay' ? raw : 'auto';
}

export function engineLabel(mode: PerfEngineMode): string {
  return mode === 'jmeter' ? '原生 JMeter' : '回放（非原生）';
}

export function engineDeclaration(mode: PerfEngineMode, version = ''): string {
  if (mode === 'jmeter') return `原生 JMeter${version ? ` ${version}` : ''}`;
  return `回放（非原生）${version ? ` · Python ${version}` : ''}`;
}

/** 纯函数选型：便于门禁覆盖「auto 无 Java 回退」等 AC-04 分支。 */
export function resolvePerfEngine(requestedRaw: string | undefined, availability: PerfEngineAvailability): PerfEngineSelection {
  const requestedMode = normalizedMode(requestedRaw);
  const jmeterReady = availability.java && availability.jmeter;
  if (requestedMode === 'jmeter') {
    if (!jmeterReady) throw new PerfEngineError(400, 'PERF_ENV_MISSING', '强制 JMeter 模式，但未检测到 Java/JMeter', HINT_JMETER);
    return {
      requestedMode, mode: 'jmeter', label: engineLabel('jmeter'),
      declaration: engineDeclaration('jmeter', availability.jmeterVersion), fallback: false, reason: '',
    };
  }
  if (requestedMode === 'python_replay') {
    if (!availability.python) throw new PerfEngineError(400, 'PERF_ENV_MISSING', '强制回放模式，但未检测到 Python', HINT_PYTHON);
    return {
      requestedMode, mode: 'python_replay', label: engineLabel('python_replay'),
      declaration: engineDeclaration('python_replay', availability.pythonVersion), fallback: false, reason: '',
    };
  }
  if (jmeterReady) {
    return {
      requestedMode, mode: 'jmeter', label: engineLabel('jmeter'),
      declaration: engineDeclaration('jmeter', availability.jmeterVersion), fallback: false, reason: '',
    };
  }
  if (availability.python) {
    const reason = !availability.jmeter
      ? (!availability.java ? '未检测到 Java/JMeter，自动回退回放引擎' : '未检测到 JMeter，自动回退回放引擎')
      : '未检测到可用 JMeter 运行时，自动回退回放引擎';
    return {
      requestedMode, mode: 'python_replay', label: engineLabel('python_replay'),
      declaration: engineDeclaration('python_replay', availability.pythonVersion), fallback: true, reason,
    };
  }
  throw new PerfEngineError(400, 'PERF_ENV_MISSING', '未检测到 JMeter/Java 或 Python，无法发起压测', HINT_ENV);
}

export interface PerfEngineCommandInput {
  runId: string;
  workspace: string;
  jmxPath: string;
  /** Python 回放按配置里的 phase 名选择阶段；JMeter 模式忽略。 */
  phase: string;
  threads: number;
  rampSec: number;
  durationSec: number;
  targetBaseUrl: string;
  configPath?: string;
  outputDir?: string;
  jmeterPath?: string;
  pythonPath?: string;
  pythonEnginePath?: string;
}

export interface PerfEngineCommand {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export function resolvePerfConfigPath(workspace: string, override?: string): string {
  if (override?.trim()) return path.resolve(workspace, override.trim());
  return path.join(workspace, 'perf', 'config', 'jmeter-config.yml');
}

export function resolvePerfOutputDir(workspace: string, runId: string, override?: string): string {
  const base = override?.trim() ? path.resolve(workspace, override.trim()) : path.join(workspace, 'output', 'results');
  return path.join(base, runId);
}

/**
 * 构造双模式命令；python 回放复用技能既有 CLI（--config/--phase/--report）。
 * 只解析路径，不检查文件存在——存在性与依赖检查由 preflight 阶段负责。
 */
export function buildPerfEngineCommand(
  mode: PerfEngineMode,
  input: PerfEngineCommandInput,
): PerfEngineCommand {
  const workspace = path.resolve(input.workspace);
  const jmxAbs = path.isAbsolute(input.jmxPath) ? input.jmxPath : path.resolve(workspace, input.jmxPath);
  const outputDir = resolvePerfOutputDir(workspace, input.runId, input.outputDir);
  if (mode === 'jmeter') {
    const base = ['-n', '-t', jmxAbs, '-Jthreads=' + input.threads, '-Jramp=' + input.rampSec, '-Jduration=' + input.durationSec,
      '-l', path.join(outputDir, 'samples.jtl'), '-j', path.join(outputDir, 'jmeter.log'), '-e', '-o', path.join(outputDir, 'html')];
    return {
      command: input.jmeterPath?.trim() || 'jmeter',
      args: base,
      cwd: workspace,
      env: { PERF_RUN_ID: input.runId, PERF_TARGET: input.targetBaseUrl },
    };
  }
  const configPath = resolvePerfConfigPath(workspace, input.configPath);
  const enginePath = input.pythonEnginePath?.trim()
    ? path.resolve(workspace, input.pythonEnginePath.trim())
    : path.join(workspace, 'perf', 'scripts', 'python_replay_engine.py');
  return {
    command: input.pythonPath?.trim() || 'python',
    args: [enginePath, '--config', configPath, '--phase', input.phase, '--report'],
    cwd: workspace,
    env: {
      PERF_RUN_ID: input.runId,
      PERF_TARGET: input.targetBaseUrl,
      PERF_OUTPUT_DIR: outputDir,
      PERF_THREADS: String(input.threads),
      PERF_RAMP_SEC: String(input.rampSec),
      PERF_DURATION_SEC: String(input.durationSec),
    },
  };
}

export function engineSelectionFromEnv(requestedRaw: string | undefined, env: {
  java: { available: boolean; version: string };
  jmeter: { available: boolean; version: string };
  python: { available: boolean; version: string };
}): PerfEngineSelection {
  return resolvePerfEngine(requestedRaw, {
    java: env.java.available,
    jmeter: env.jmeter.available,
    python: env.python.available,
    javaVersion: env.java.version,
    jmeterVersion: env.jmeter.version,
    pythonVersion: env.python.version,
  });
}
