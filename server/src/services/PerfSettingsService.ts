import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { getSetting, setSetting } from './AppSettings';
import { invalidatePerfEnvCache, type PerfModeSetting } from './PerfEnvService';
import { getDb } from '../db/connection';

/**
 * T06639（PRD §5.4 / FR-1.7 / AC-29）：「设置 → JMeter」环境类配置的唯一维护入口。
 *
 * 三层边界（L-08）：
 * - 环境类：JMeter 路径、JAVA_HOME、默认模式、沙箱默认开关/端口/工作目录、默认 profile、配置文件路径
 *   → 只落 app_settings，本服务读写；绝不改写 jmeter-config.yml。
 * - 配置默认值类：线程档/门禁/缺陷码/端点组/百分位 → 只读配置文件（本服务只给路径与只读标记）。
 * - 运行级 override：仍留在卡片与 localStorage，本服务不接触。
 */

export const PERF_SETTING_KEYS = {
  jmeterPath: 'perf.jmeterPath',
  javaHome: 'perf.javaHome',
  mode: 'perf.mode',
  sandboxEnabled: 'perf.sandboxEnabled',
  sandboxPort: 'perf.sandboxPort',
  sandboxCwd: 'perf.sandboxCwd',
  defaultProfile: 'perf.defaultProfile',
  configPath: 'perf.configPath',
} as const;

export interface PerfEnvSettings {
  jmeterPath: string;
  javaHome: string;
  defaultMode: PerfModeSetting;
  sandboxEnabled: boolean;
  sandboxPort: number;
  sandboxCwd: string;
  defaultProfile: string;
  configPath: string;
}

export interface PerfSettingsSource {
  /** 该字段当前值来自显式 app_settings 还是内置默认。 */
  explicit: Record<keyof PerfEnvSettings, boolean>;
  config: { path: string; exists: boolean; readonly: true; source: 'app_settings' | 'project' | 'default' };
}

export interface PerfSettingsView {
  settings: PerfEnvSettings;
  source: PerfSettingsSource;
  /** 配置默认值只读：本接口不返回也不允许编辑 yml 内的档位/门禁/缺陷码。 */
  readonlyConfig: { note: string };
}

export class PerfSettingsError extends Error {
  constructor(readonly status: number, readonly kind: string, message: string) {
    super(message);
    this.name = 'PerfSettingsError';
  }
}

function fail(status: number, kind: string, message: string): never {
  throw new PerfSettingsError(status, kind, message);
}

function raw(key: string): string {
  return (getSetting(key) ?? '').trim();
}

function defaults(): PerfEnvSettings {
  return {
    jmeterPath: '',
    javaHome: '',
    defaultMode: 'auto',
    sandboxEnabled: true,
    sandboxPort: 8011,
    sandboxCwd: 'perf/sandbox',
    defaultProfile: '',
    configPath: '',
  };
}

function parseMode(rawValue: string): PerfModeSetting {
  const v = rawValue.trim().toLowerCase();
  return v === 'jmeter' || v === 'python_replay' ? v : 'auto';
}

function parsePort(rawValue: string, fallback: number): number {
  const n = Number(rawValue.trim());
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : fallback;
}

function workspaceForProject(projectId: string | undefined): string {
  if (!projectId) return '';
  const row = getDb().prepare('SELECT workspace_path FROM projects WHERE id = ?').get(projectId) as { workspace_path?: string | null } | undefined;
  return (row?.workspace_path ?? '').trim();
}

function resolveConfigPath(projectId: string | undefined, configured: string): PerfSettingsSource['config'] {
  const workspace = workspaceForProject(projectId);
  if (configured) {
    const full = path.isAbsolute(configured) ? configured : path.resolve(workspace || process.cwd(), configured);
    return { path: full, exists: existsSync(full), readonly: true, source: 'app_settings' };
  }
  const candidates = workspace
    ? ['perf/config/jmeter-config.yml', 'perf/jmeter-config.yml', 'jmeter-config.yml'].map((rel) => path.join(workspace, rel))
    : [path.resolve(process.cwd(), 'perf/config/jmeter-config.yml'), path.resolve(process.cwd(), 'jmeter-config.yml')];
  for (const full of candidates) {
    if (existsSync(full)) return { path: full, exists: true, readonly: true, source: 'project' };
  }
  return { path: candidates[0], exists: false, readonly: true, source: 'default' };
}

export function getPerfEnvSettings(projectId?: string): PerfSettingsView {
  const base = defaults();
  const modeRaw = raw(PERF_SETTING_KEYS.mode);
  const sandboxEnabledRaw = getSetting(PERF_SETTING_KEYS.sandboxEnabled);
  const configPath = raw(PERF_SETTING_KEYS.configPath);
  const settings: PerfEnvSettings = {
    jmeterPath: raw(PERF_SETTING_KEYS.jmeterPath),
    javaHome: raw(PERF_SETTING_KEYS.javaHome),
    defaultMode: parseMode(modeRaw),
    sandboxEnabled: sandboxEnabledRaw === null ? base.sandboxEnabled : sandboxEnabledRaw !== '0',
    sandboxPort: parsePort(raw(PERF_SETTING_KEYS.sandboxPort), base.sandboxPort),
    sandboxCwd: raw(PERF_SETTING_KEYS.sandboxCwd) || base.sandboxCwd,
    defaultProfile: raw(PERF_SETTING_KEYS.defaultProfile),
    configPath,
  };
  return {
    settings,
    source: {
      explicit: {
        jmeterPath: Boolean(settings.jmeterPath),
        javaHome: Boolean(settings.javaHome),
        defaultMode: Boolean(modeRaw),
        sandboxEnabled: sandboxEnabledRaw !== null,
        sandboxPort: Boolean(raw(PERF_SETTING_KEYS.sandboxPort)),
        sandboxCwd: Boolean(raw(PERF_SETTING_KEYS.sandboxCwd)),
        defaultProfile: Boolean(settings.defaultProfile),
        configPath: Boolean(configPath),
      },
      config: resolveConfigPath(projectId, configPath),
    },
    readonlyConfig: { note: '线程档/门禁/缺陷码/端点组/百分位来自 jmeter-config.yml，只读生效值，不在此处编辑' },
  };
}

function checkExistingPath(value: string, field: string): void {
  if (!value) return;
  if (!existsSync(value)) fail(400, 'PERF_SETTINGS_PATH_NOT_FOUND', `${field} 不存在：${value}`);
  if (field === 'jmeterPath' && statSync(value).isDirectory()) {
    const candidates = [path.join(value, 'bin', 'jmeter'), path.join(value, 'bin', 'jmeter.bat'), path.join(value, 'jmeter.bat')];
    if (!candidates.some((p) => existsSync(p))) fail(400, 'PERF_SETTINGS_PATH_NOT_FOUND', `JMeter 目录下未找到可执行文件：${value}`);
  }
}

function portValue(value: unknown, field: string): number {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(n) || n < 1 || n > 65535) fail(400, 'PERF_SETTINGS_PORT', `${field} 必须是 1~65535 的整数`);
  return n;
}

/** 保存环境类设置：不传=不改，空串=清除；先全量校验再落库，避免半套配置。 */
export function savePerfEnvSettings(patch: Record<string, unknown>, projectId?: string): PerfSettingsView {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) fail(400, 'PERF_SETTINGS_BODY', '请求体必须是对象');
  const updates: Array<[string, string]> = [];
  if ('jmeterPath' in patch) {
    const value = String(patch.jmeterPath ?? '').trim();
    checkExistingPath(value, 'jmeterPath');
    updates.push([PERF_SETTING_KEYS.jmeterPath, value]);
  }
  if ('javaHome' in patch) {
    const value = String(patch.javaHome ?? '').trim();
    checkExistingPath(value, 'javaHome');
    updates.push([PERF_SETTING_KEYS.javaHome, value]);
  }
  const modeProvided = 'defaultMode' in patch || 'mode' in patch;
  let modeValue = 'auto';
  if (modeProvided) {
    modeValue = String(patch.defaultMode ?? patch.mode ?? '').trim().toLowerCase();
    if (modeValue && modeValue !== 'auto' && modeValue !== 'jmeter' && modeValue !== 'python_replay') {
      fail(400, 'PERF_SETTINGS_MODE', 'defaultMode 只允许 auto / jmeter / python_replay');
    }
  }
  let sandboxEnabled: boolean | null = null;
  if ('sandboxEnabled' in patch) {
    if (patch.sandboxEnabled !== true && patch.sandboxEnabled !== false) fail(400, 'PERF_SETTINGS_SANDBOX', 'sandboxEnabled 必须是布尔值');
    sandboxEnabled = patch.sandboxEnabled;
  }
  let sandboxPort: number | null = null;
  if ('sandboxPort' in patch) {
    sandboxPort = portValue(patch.sandboxPort, 'sandboxPort');
    const dev = parsePort(raw('perf.devPort'), 3000);
    const prod = parsePort(raw('perf.prodPort'), 8001);
    if (sandboxPort === dev || sandboxPort === prod) fail(400, 'PERF_SETTINGS_PORT_COLLISION', `沙箱端口必须与 dev ${dev}/生产 ${prod} 三分`);
  }
  let sandboxCwd: string | null = null;
  if ('sandboxCwd' in patch) {
    sandboxCwd = String(patch.sandboxCwd ?? '').trim();
    if (sandboxCwd.includes('\0')) fail(400, 'PERF_SETTINGS_SANDBOX', 'sandboxCwd 非法');
  }
  let defaultProfile: string | null = null;
  if ('defaultProfile' in patch) {
    defaultProfile = String(patch.defaultProfile ?? '').trim();
    if (defaultProfile.length > 100) fail(400, 'PERF_SETTINGS_PROFILE', 'defaultProfile 过长');
  }
  let configPath: string | null = null;
  if ('configPath' in patch) {
    configPath = String(patch.configPath ?? '').trim();
    if (configPath) {
      const resolved = path.isAbsolute(configPath) ? configPath : path.resolve(workspaceForProject(projectId) || process.cwd(), configPath);
      if (!existsSync(resolved) || !statSync(resolved).isFile()) fail(400, 'PERF_SETTINGS_PATH_NOT_FOUND', `配置文件不存在：${configPath}`);
      if (!/\.(yml|yaml)$/i.test(resolved)) fail(400, 'PERF_SETTINGS_CONFIG', '配置文件必须是 .yml/.yaml');
    }
  }
  // 全部校验通过后才写，保证保存是原子的。
  for (const [key, value] of updates) setSetting(key, value);
  if (modeProvided) setSetting(PERF_SETTING_KEYS.mode, modeValue || 'auto');
  if (sandboxEnabled !== null) setSetting(PERF_SETTING_KEYS.sandboxEnabled, sandboxEnabled ? '1' : '0');
  if (sandboxPort !== null) setSetting(PERF_SETTING_KEYS.sandboxPort, String(sandboxPort));
  if (sandboxCwd !== null) setSetting(PERF_SETTING_KEYS.sandboxCwd, sandboxCwd || defaults().sandboxCwd);
  if (defaultProfile !== null) setSetting(PERF_SETTING_KEYS.defaultProfile, defaultProfile);
  if (configPath !== null) setSetting(PERF_SETTING_KEYS.configPath, configPath);
  invalidatePerfEnvCache();
  return getPerfEnvSettings(projectId);
}

/** 只读配置合同的轻量摘要：供设置页右侧展示「默认值来源」，不解析成第二套可编辑表单。 */
export function readPerfConfigSummary(projectId?: string): { path: string; exists: boolean; bytes: number; sha256Prefix: string } {
  const view = getPerfEnvSettings(projectId);
  const p = view.source.config.path;
  if (!view.source.config.exists) return { path: p, exists: false, bytes: 0, sha256Prefix: '' };
  const content = readFileSync(p);
  return { path: p, exists: true, bytes: content.byteLength, sha256Prefix: createHash('sha256').update(content).digest('hex').slice(0, 12) };
}
