import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { getDb } from '../db/connection';
import { probePerfEnv } from './PerfEnvService';
import { perfErrorHint } from './PerfErrors';

/**
 * T06643（PRD-JMeter性能测试卡片 §6.2 / §6.4 stage ②）：脚本自检。
 *
 * 两种执行模式共用同一个失败出口 `PERF_JMX_UNSUPPORTED`：
 *  - python_replay：`--selftest` 等价的结构/采样器检查（不发请求）；
 *  - jmeter：JMX 结构预检（标签配对 + 采样器白名单），无 CLI `-t` 的副作用。
 * 本轮先覆盖 AC-05 要求的不支持采样器（WebSocket/JSR223/BeanShell），
 * 真实发起仍由 `/perf/run` 与阶段机接管；本接口只回答「这份脚本能否进入冒烟」。
 */

export type PerfJmxUnsupportedKind = 'WebSocket' | 'JSR223' | 'BeanShell' | 'binary body';

export interface PerfJmxUnsupported {
  kind: PerfJmxUnsupportedKind;
  name: string;
}

export interface PerfJmxSelftestResult {
  ok: boolean;
  mode: 'jmeter' | 'python_replay' | null;
  jmxPath: string;
  sha256: string;
  samplers: number;
  assertions: number;
  unsupported: PerfJmxUnsupported[];
  code: string;
  message: string;
  /** T06650：与错误码同源的可执行提示；通过时为空。 */
  hint: string;
}

export interface PerfJmxSelftestError extends Error {
  code: string;
  status: number;
  hint?: string;
}

function selftestError(status: number, code: string, message: string): PerfJmxSelftestError {
  const err = new Error(message) as PerfJmxSelftestError;
  err.name = 'PerfJmxSelftestError';
  err.code = code;
  err.status = status;
  err.hint = perfErrorHint(code);
  return err;
}

function projectWorkspace(projectId: string): string {
  if (!projectId) return '';
  const row = getDb().prepare('SELECT workspace_path FROM projects WHERE id = ?').get(projectId) as { workspace_path?: string | null } | undefined;
  return (row?.workspace_path ?? '').trim();
}

/** 项目工作空间内的相对路径 → 绝对路径；拒绝绝对路径与 .. 越界。 */
export function resolvePerfJmxPath(workspace: string, jmxPath: string): string | null {
  const raw = (jmxPath ?? '').trim();
  if (!raw || path.isAbsolute(raw)) return null;
  const full = path.resolve(workspace, raw);
  const rel = path.relative(workspace, full).split(path.sep).join('/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (!rel.toLowerCase().endsWith('.jmx')) return null;
  return existsSync(full) ? full : null;
}

/** 轻量 XML 结构预检：注释/CDATA 先剥离，再检查标签配对；不引入 XML 依赖。 */
export function checkJmxStructure(content: string): string {
  const cleaned = content
    .replaceAll(/<!--[\s\S]*?-->/g, '')
    .replaceAll(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replaceAll(/<\?[\s\S]*?\?>/g, '');
  const stack: string[] = [];
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned))) {
    const [, closing, tag, , selfClosing] = m;
    if (closing) {
      const open = stack.pop();
      if (open !== tag) {
        const line = cleaned.slice(0, m.index).split(/\r?\n/).length;
        return `第 ${line} 行：</${tag}> 与 <${open ?? '?'}> 不配对`;
      }
    } else if (!selfClosing && !['br'].includes(tag.toLowerCase())) {
      stack.push(tag);
    }
  }
  if (stack.length) return `标签未闭合：<${stack.slice(-3).join('><')}>`;
  return '';
}

const UNSUPPORTED_SAMPLERS: Array<{ kind: PerfJmxUnsupportedKind; re: RegExp }> = [
  { kind: 'WebSocket', re: /<WebSocketSampler\b((?:[^>"']|"[^"]*"|'[^']*')*?)\/?>/gi },
  { kind: 'JSR223', re: /<JSR223Sampler\b((?:[^>"']|"[^"]*"|'[^']*')*?)\/?>/gi },
  { kind: 'BeanShell', re: /<BeanShellSampler\b((?:[^>"']|"[^"]*"|'[^']*')*?)\/?>/gi },
  { kind: 'binary body', re: /<binary\b((?:[^>"']|"[^"]*"|'[^']*')*?)\/?>/gi },
];

function testName(attrs: string, fallback: string): string {
  return attrs.match(/\btestname\s*=\s*"([^"]*)"/i)?.[1]?.trim() || fallback;
}

/** 扫描不支持采样器并返回可点名清单（AC-05 文案要求点名具体采样器）。 */
export function scanUnsupportedSamplers(content: string): PerfJmxUnsupported[] {
  const found: PerfJmxUnsupported[] = [];
  for (const item of UNSUPPORTED_SAMPLERS) {
    item.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = item.re.exec(content))) {
      found.push({ kind: item.kind, name: testName(m[1] ?? '', item.kind) });
    }
  }
  return found;
}

function count(content: string, re: RegExp): number {
  return content.match(re)?.length ?? 0;
}

export function unsupportedMessage(items: PerfJmxUnsupported[]): string {
  const names = items.map((x) => `${x.kind}「${x.name}」`).join('、');
  return `脚本含 ${names}；回放引擎不支持，请改用 jmeter 模式或裁剪脚本`;
}

export async function selftestPerfJmx(projectId: string, jmxPath: string): Promise<PerfJmxSelftestResult> {
  if (!projectId) throw selftestError(400, 'PERF_400_PROJECT_ID', 'projectId 不能为空');
  const workspace = projectWorkspace(projectId);
  if (!workspace) throw selftestError(400, 'PERF_400_WORKSPACE', '项目未绑定工作空间，无法自检脚本');
  const full = resolvePerfJmxPath(workspace, jmxPath);
  if (!full) throw selftestError(404, 'PERF_404_JMX', `脚本不存在或越界：${jmxPath}`);

  const content = readFileSync(full, 'utf8');
  const sha256 = createHash('sha256').update(content).digest('hex');
  const env = await probePerfEnv(projectId);
  const rel = path.relative(workspace, full).split(path.sep).join('/');
  const base = {
    mode: env.mode,
    jmxPath: rel,
    sha256,
    samplers: count(content, /<HTTPSamplerProxy\b/g) + count(content, /<HTTPSampler\b/g),
    assertions: count(content, /<ResponseAssertion\b/g),
  };

  const structureError = checkJmxStructure(content);
  if (structureError) {
    return { ...base, ok: false, unsupported: [], code: 'PERF_JMX_INVALID', message: `JMX 结构预检失败：${structureError}`, hint: perfErrorHint('PERF_JMX_INVALID') };
  }
  const unsupported = scanUnsupportedSamplers(content);
  if (unsupported.length) {
    return { ...base, ok: false, unsupported, code: 'PERF_JMX_UNSUPPORTED', message: unsupportedMessage(unsupported), hint: perfErrorHint('PERF_JMX_UNSUPPORTED') };
  }
  return { ...base, ok: true, unsupported: [], code: '', message: '脚本自检通过，可进入冒烟阶段', hint: '' };
}
