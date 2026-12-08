import { existsSync, readFileSync } from 'node:fs';
import { getPerfEnvSettings } from './PerfSettingsService';

/**
 * T06644（PRD §6.3 FR-3.3 / L-08）：只读配置默认值。
 *
 * `jmeter-config.yml` 是配置默认值的单一来源；设置页与卡片只能展示，不提供编辑。
 * 这里只解析本轮需要的门禁阈值与最小样本数，不引入 yaml 依赖，也不回写配置。
 */

export interface PerfGateDefaults {
  defectPct: number;
  p95Ms: number;
}

export interface PerfThreadProfile {
  name: string;
  threads: number;
  rampSec: number;
  durationSec: number;
}

export interface PerfConfigView {
  projectId: string;
  path: string;
  exists: boolean;
  gate: PerfGateDefaults;
  gateSource: 'config' | 'default';
  minOutputLines: number;
  profiles: PerfThreadProfile[];
  profileSource: 'config' | 'default';
  defaultProfile: string;
}

const DEFAULT_GATE: PerfGateDefaults = { defectPct: 1, p95Ms: 800 };
const DEFAULT_MIN_OUTPUT_LINES = 10;

/** PRD §6.3 FR-3.1 / 附录 C：P0 固定四档。 */
export const DEFAULT_THREAD_PROFILES: PerfThreadProfile[] = [
  { name: 'smoke', threads: 1, rampSec: 1, durationSec: 30 },
  { name: 'load10', threads: 10, rampSec: 10, durationSec: 120 },
  { name: 'load50', threads: 50, rampSec: 10, durationSec: 60 },
  { name: 'load100', threads: 100, rampSec: 10, durationSec: 60 },
];

export const DEFAULT_PROFILE = 'load50';

/** 取顶层 `name:` 段落到下一个顶层键之间的行。 */
function section(text: string, name: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(String.raw`^${name}\s*:`).test(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i]) && !/^\s*#/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out;
}

function numberIn(lines: string[], keys: string[]): number | null {
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    for (const key of keys) {
      const m = line.match(new RegExp(String.raw`^\s*${key}\s*:\s*([0-9]+(?:\.[0-9]+)?)`));
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n >= 0) return n;
      }
    }
  }
  return null;
}

function nestedValue(lines: string[], sectionName: string, keys: string[]): number | null {
  const sub = section(lines.join('\n'), sectionName);
  return sub.length ? numberIn(sub, keys) : null;
}

/** 解析 `scenarios.thread_profiles` 的固定档位；只读取，不改写。 */
export function parseThreadProfiles(content: string): PerfThreadProfile[] {
  const lines = content.split(/\r?\n/);
  const header = lines.findIndex((l) => /^\s+thread_profiles\s*:\s*$/.test(l));
  if (header < 0) return [];
  const indent = (lines[header].match(/^\s*/)?.[0] ?? '').length;
  const found: PerfThreadProfile[] = [];
  for (let i = header + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const lineIndent = (line.match(/^\s*/)?.[0] ?? '').length;
    if (lineIndent <= indent) break;
    const m = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*\{\s*threads\s*:\s*(\d+)\s*,\s*ramp\s*:\s*(\d+)\s*,\s*duration\s*:\s*(\d+)\s*\}/);
    if (!m) continue;
    const threads = Number(m[2]);
    const rampSec = Number(m[3]);
    const durationSec = Number(m[4]);
    if (threads > 0 && durationSec > 0 && rampSec >= 0) found.push({ name: m[1], threads, rampSec, durationSec });
  }
  return found;
}

/** 解析只读默认值；缺失键回落到 PRD 默认（1% / 800ms / 10 行 / 四档）。 */
export function parsePerfConfigDefaults(content: string): { gate: PerfGateDefaults; minOutputLines: number; profiles: PerfThreadProfile[] } {
  const lines = content.split(/\r?\n/);
  const defectPct = numberIn(lines, ['defect_rate_max_pct', 'defect_pct', 'max_defect_pct'])
    ?? nestedValue(lines, 'gate', ['defect_rate_max_pct', 'defect_pct', 'max_defect_pct']);
  const p95Ms = numberIn(lines, ['p95_max_ms', 'p95_ms', 'max_p95_ms'])
    ?? nestedValue(lines, 'gate', ['p95_max_ms', 'p95_ms', 'max_p95_ms']);
  const minOutputLines = numberIn(lines, ['min_output_lines']) ?? DEFAULT_MIN_OUTPUT_LINES;
  return {
    gate: {
      defectPct: defectPct !== null && defectPct <= 100 ? defectPct : DEFAULT_GATE.defectPct,
      p95Ms: p95Ms !== null ? p95Ms : DEFAULT_GATE.p95Ms,
    },
    minOutputLines: minOutputLines > 0 ? Math.floor(minOutputLines) : DEFAULT_MIN_OUTPUT_LINES,
    profiles: parseThreadProfiles(content),
  };
}

export function readPerfConfig(projectId: string): PerfConfigView {
  const view = getPerfEnvSettings(projectId);
  const configPath = view.source.config.path;
  const defaultProfile = view.settings.defaultProfile || DEFAULT_PROFILE;
  if (!view.source.config.exists || !existsSync(configPath)) {
    return {
      projectId, path: configPath, exists: false, gate: { ...DEFAULT_GATE }, gateSource: 'default',
      minOutputLines: DEFAULT_MIN_OUTPUT_LINES, profiles: DEFAULT_THREAD_PROFILES.map((p) => ({ ...p })), profileSource: 'default', defaultProfile,
    };
  }
  let parsed: { gate: PerfGateDefaults; minOutputLines: number; profiles: PerfThreadProfile[] };
  let content = '';
  try {
    content = readFileSync(configPath, 'utf8');
    parsed = parsePerfConfigDefaults(content);
  } catch {
    parsed = { gate: { ...DEFAULT_GATE }, minOutputLines: DEFAULT_MIN_OUTPUT_LINES, profiles: [] };
  }
  const configHasGate = /^\s*(?:gate|defect_rate_max_pct|defect_pct|max_defect_pct|p95_max_ms|p95_ms|max_p95_ms)\s*:/m.test(content);
  return {
    projectId,
    path: configPath,
    exists: true,
    gate: parsed.gate,
    gateSource: configHasGate ? 'config' : 'default',
    minOutputLines: parsed.minOutputLines,
    profiles: parsed.profiles.length ? parsed.profiles : DEFAULT_THREAD_PROFILES.map((p) => ({ ...p })),
    profileSource: parsed.profiles.length ? 'config' : 'default',
    defaultProfile,
  };
}
