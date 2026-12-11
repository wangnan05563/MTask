/**
 * 豆包 CLI 适配器（T06414）：把官方 `doubao` CLI 封装成 MTask 的 AI 工具类型。
 *
 * 为什么不复用通用 `cli-process` 配置：
 * - 豆包是当前唯一要落地的平台，固定 `doubao -p "{prompt}"`，避免让用户手填命令/参数；
 * - 认证由 `doubao login` 在终端完成，不把账号密码/Token 写进 ai_tools；
 * - Windows 的 npm 全局包装是 `doubao.cmd`，直接 spawn 会 EINVAL，因此解析到真正的
 *   `node + @bytedance/doubao-cli/scripts/run.cjs` 再执行，避免 shell 拼接任务正文。
 *
 * 测试可通过 `MTASK_DOUBAO_CLI_COMMAND` 或工具 cli_json 的 command 指向假 CLI。
 */
import path from 'node:path';
import fs from 'node:fs';
import type {
  AIAdapter, TaskContext, ToolConfig, JobResult, AdapterType, ModelsResult,
  StreamResult, SubmitResult, PollResult,
} from './types';
import { CliProcessAdapter } from './cliProcess';

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_ARGS = ['-p', '-', '--permission-mode', 'always_allow'];
const DEFAULT_PROBE_ARGS = ['--version'];

interface DoubaoLaunch {
  command: string;
  argsPrefix: string[];
}

function isNodeScript(value: string): boolean {
  return /\.(?:cjs|mjs|js)$/i.test(value);
}

function candidateDirs(): string[] {
  return (process.env.PATH ?? '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
}

/** 从 npm 的 cmd shim 旁的 node_modules 找出真正的 JS 入口。 */
function scriptFromCmd(cmdPath: string): string | null {
  const dir = path.dirname(cmdPath);
  const candidates = [
    path.join(dir, 'node_modules', '@bytedance', 'doubao-cli', 'scripts', 'run.cjs'),
    path.join(dir, '..', 'node_modules', '@bytedance', 'doubao-cli', 'scripts', 'run.cjs'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* 继续找 */ }
  }
  return null;
}

function resolveFromPath(raw: string): string | null {
  // Windows 下 npm 同时留下 `doubao`（Unix 风格 shim）和 `doubao.cmd`；
  // 必须优先 .exe/.cmd，不能先命中那个无法 spawn 的无扩展名文件。
  const names = /[\\/]/.test(raw) || /\.[a-z0-9]+$/i.test(raw)
    ? [raw]
    : process.platform === 'win32'
      ? [`${raw}.exe`, `${raw}.cmd`, `${raw}.bat`, raw]
      : [raw];
  for (const dir of candidateDirs()) {
    for (const name of names) {
      const candidate = path.isAbsolute(name) ? name : path.join(dir, name);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch { /* 继续找 */ }
    }
  }
  if (path.isAbsolute(raw)) {
    try {
      if (fs.statSync(raw).isFile()) return raw;
    } catch { /* 不存在 */ }
  }
  return null;
}

/**
 * 解析实际可 spawn 的入口：
 * - .cjs/.js → 当前 Node + 脚本；
 * - Windows .cmd/.bat → 读取 npm shim 同目录的 run.cjs；
 * - .exe / Unix 可执行 → 直接执行。
 * 解析失败时给出可操作的中文错误，而不是让 spawn 只报 ENOENT。
 */
function resolveLaunch(raw: string): DoubaoLaunch {
  const configured = (raw ?? '').trim();
  if (!configured) throw new Error('豆包 CLI 命令为空');
  const located = resolveFromPath(configured);
  if (!located) {
    if (isNodeScript(configured)) throw new Error(`豆包 CLI 脚本不存在：${configured}`);
    throw new Error('未找到豆包 CLI。请先执行 npm install -g "@bytedance/doubao-cli" --registry=https://registry.npmjs.org/，然后重试');
  }
  const found = located;

  if (isNodeScript(found)) {
    return { command: process.execPath, argsPrefix: [found] };
  }

  if (process.platform === 'win32') {
    if (/\.(?:cmd|bat)$/i.test(found)) {
      const script = scriptFromCmd(found);
      if (!script) throw new Error(`豆包 CLI 包装脚本旁未找到 @bytedance/doubao-cli/scripts/run.cjs：${found}`);
      return { command: process.execPath, argsPrefix: [script] };
    }
    if (!fs.existsSync(found)) throw new Error(`豆包 CLI 路径不存在：${found}`);
  }
  return { command: found, argsPrefix: [] };
}

function forcedConfig(config: ToolConfig, probeArgsOverride?: string[]): ToolConfig {
  const rawCommand = (config.cli?.command ?? process.env.MTASK_DOUBAO_CLI_COMMAND ?? 'doubao').trim();
  const launch = resolveLaunch(rawCommand);
  const args = config.cli?.args ?? DEFAULT_ARGS;
  const probeArgs = probeArgsOverride ?? config.cli?.probeArgs ?? DEFAULT_PROBE_ARGS;
  // MTask 后端在打包态是 Electron 子进程；用 process.execPath 跑 JS 时必须带
  // ELECTRON_RUN_AS_NODE，否则会再拉起一个 MTask 窗口而不是执行 run.cjs。
  const isElectron = Boolean((process.versions as NodeJS.ProcessVersions & { electron?: string }).electron);
  const env = isElectron ? { ...(config.cli?.env ?? {}), ELECTRON_RUN_AS_NODE: '1' } : config.cli?.env;
  return {
    ...config,
    endpoint: config.endpoint || 'doubao://cli',
    // CLI 不消耗模型额度，model 仅作为旧链路的兼容占位；不强制用户填写。
    model: config.model,
    timeoutMs: Math.max(config.timeoutMs ?? DEFAULT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    cli: {
      command: launch.command,
      args: [...launch.argsPrefix, ...args],
      probeArgs: [...launch.argsPrefix, ...probeArgs],
      promptMode: config.cli?.promptMode ?? 'stdin',
      cwd: config.cli?.cwd ?? 'project',
      output: config.cli?.output ?? 'markdown',
      timeoutMs: config.cli?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      successExitCodes: config.cli?.successExitCodes ?? [0],
      maxOutputBytes: config.cli?.maxOutputBytes ?? 2 * 1024 * 1024,
      env,
    },
  };
}

function normalizeCliError(error: string | undefined): string {
  // Electron-as-node 在 Windows 会额外打印注册协议调试噪声；过滤掉，保留真正的 CLI 错误。
  const cleaned = (error ?? '')
    .replaceAll(/\[[^\]]*registration_protocol_win\.cc[^\]]*\]\s*/gi, '')
    .replaceAll(/TransactNamedPipe:[^\r\n]*/gi, '')
    .trim();
  const raw = cleaned || '豆包 CLI 执行失败';
  if (/login_required|需要登录|请先登录|未登录/i.test(raw)) {
    return `豆包 CLI 未登录：请在终端运行 doubao login 完成扫码后重试。原始信息：${raw}`;
  }
  if (/未安装|未找到豆包 CLI|脚本不存在|ENOENT|不是内部或外部命令/i.test(raw)) {
    return `豆包 CLI 未安装或不在 PATH：请执行 npm install -g "@bytedance/doubao-cli" --registry=https://registry.npmjs.org/。原始信息：${raw}`;
  }
  return raw;
}

/** 适配器只负责协议转换，进程/ticket/输出解析全部复用通用 CliProcessAdapter。 */
export class DoubaoCliAdapter implements AIAdapter {
  readonly type = 'doubao-cli' as AdapterType;
  private readonly inner = new CliProcessAdapter();

  async testConnection(config: ToolConfig) {
    try {
      const version = await this.inner.testConnection(forcedConfig(config, ['--version']));
      if (!version.ok) return { ok: false, message: normalizeCliError(version.message) };
      // version 只证明装上了；auth status --verify 才证明当前账号会话可用，避免用户误以为可派发。
      const auth = await this.inner.testConnection(forcedConfig(config, ['auth', 'status', '--verify']));
      if (!auth.ok) {
        return { ok: false, message: `豆包 CLI 已安装，但${normalizeCliError(auth.message)}` };
      }
      return { ok: true, message: `${version.message}；登录状态有效` };
    } catch (e) {
      return { ok: false, message: normalizeCliError(e instanceof Error ? e.message : String(e)) };
    }
  }

  async listModels(_config: ToolConfig): Promise<ModelsResult> {
    return { ok: false, message: '豆包 CLI 不提供模型列表；认证在终端通过 doubao login 管理' };
  }

  async submit(context: TaskContext, config: ToolConfig): Promise<SubmitResult> {
    try {
      const cfg = forcedConfig(config);
      const result = await this.inner.submit(context, cfg);
      if (!result.ok) return { ...result, error: normalizeCliError(result.error) };
      return result;
    } catch (e) {
      return { ok: false, error: normalizeCliError(e instanceof Error ? e.message : String(e)) };
    }
  }

  async poll(ticket: string, config: ToolConfig): Promise<PollResult> {
    try {
      const result = await this.inner.poll(ticket, forcedConfig(config));
      if (result.status === 'failed' || result.status === 'timeout') {
        return { ...result, error: normalizeCliError(result.error) };
      }
      return result;
    } catch (e) {
      return { status: 'failed', error: normalizeCliError(e instanceof Error ? e.message : String(e)) };
    }
  }

  async send(context: TaskContext, config: ToolConfig): Promise<JobResult> {
    try {
      const result = await this.inner.send(context, forcedConfig(config));
      return result.ok ? result : { ...result, error: normalizeCliError(result.error) };
    } catch (e) {
      return { ok: false, error: normalizeCliError(e instanceof Error ? e.message : String(e)) };
    }
  }

  async chat(system: string, user: string, config: ToolConfig, signal?: AbortSignal): Promise<JobResult> {
    try {
      const result = await this.inner.chat(system, user, forcedConfig(config), signal);
      return result.ok ? result : { ...result, error: normalizeCliError(result.error) };
    } catch (e) {
      return { ok: false, error: normalizeCliError(e instanceof Error ? e.message : String(e)) };
    }
  }

  async chatStream(system: string, user: string, config: ToolConfig, onDelta: (text: string) => void, signal?: AbortSignal): Promise<StreamResult> {
    const result = await this.chat(system, user, config, signal);
    if (result.ok && result.content) onDelta(result.content);
    return result;
  }
}
