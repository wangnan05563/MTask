import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

/**
 * T06653（PRD §6.2 FR-1.6 / AC-28）：压测鉴权令牌脱敏与安全审计。
 *
 * - source 三选一：env / file / literal；literal 只进内存 vault，落库仅存引用 id。
 * - config_snapshot 与 run 结果只出现 `from/ref/masked`，不出现令牌明文。
 * - 报告导出前统一过 `assertPerfNoPlaintext`，命中已知令牌或敏感键即抛错。
 */

export type PerfAuthSource = 'env' | 'file' | 'literal';

export interface PerfAuthRef {
  from: PerfAuthSource;
  ref: string;
  masked: string | null;
  displayOnce?: boolean;
}

interface VaultEntry { token: string; projectId: string; createdAt: number; }

const VAULT = new Map<string, VaultEntry>();
const VAULT_TTL_MS = 30 * 60 * 1000;

export class PerfTokenError extends Error {
  constructor(readonly code: string, message: string, readonly hint = '') {
    super(message);
    this.name = 'PerfTokenError';
  }
}

export function maskPerfToken(token: string): string {
  const raw = String(token ?? '');
  if (!raw) return '****';
  if (raw.length <= 8) return '****';
  return `${raw.slice(0, 2)}****${raw.slice(-2)}`;
}

function cleanupVault(now = Date.now()): void {
  for (const [id, entry] of VAULT) if (now - entry.createdAt > VAULT_TTL_MS) VAULT.delete(id);
}

/** literal：令牌只存内存，返回可落库的引用（不含明文）。 */
export function storePerfLiteralToken(token: string, projectId: string): PerfAuthRef {
  const raw = String(token ?? '').trim();
  if (!raw) throw new PerfTokenError('PERF_400_AUTH_LITERAL', 'literal 令牌不能为空', '请在本地输入令牌，或改用 env/file');
  cleanupVault();
  const id = `vault-${randomUUID()}`;
  VAULT.set(id, { token: raw, projectId, createdAt: Date.now() });
  return { from: 'literal', ref: `perf-token:${id}`, masked: maskPerfToken(raw), displayOnce: true };
}

/** 执行器取令牌：env/file 现取；literal 从内存 vault 取，不落库。 */
export function resolvePerfAuthToken(ref: PerfAuthRef | null | undefined): string | null {
  if (!ref) return null;
  if (ref.from === 'literal') {
    const id = String(ref.ref ?? '').replace(/^perf-token:/, '');
    const entry = VAULT.get(id);
    if (!entry || Date.now() - entry.createdAt > VAULT_TTL_MS) return null;
    return entry.token;
  }
  if (ref.from === 'env') {
    const value = process.env[ref.ref];
    return value && value.trim() ? value.trim() : null;
  }
  if (ref.from === 'file') {
    try {
      if (!existsSync(ref.ref)) return null;
      const value = readFileSync(ref.ref, 'utf8').trim();
      return value || null;
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizePerfAuth(raw: unknown, projectId: string): PerfAuthRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const auth = raw as Record<string, unknown>;
  const fromRaw = String(auth.from ?? 'env').trim().toLowerCase();
  const from: PerfAuthSource = fromRaw === 'literal' || fromRaw === 'file' ? fromRaw : 'env';
  if (from === 'literal') {
    const token = String(auth.token ?? auth.value ?? '').trim();
    return storePerfLiteralToken(token, projectId);
  }
  const ref = String(auth.ref ?? '').trim();
  if (!ref) throw new PerfTokenError('PERF_400_AUTH_REF', `${from} 令牌必须给出 ref`, from === 'env' ? '请填写环境变量名，如 MTASK_PERF_TOKEN' : '请填写项目内令牌文件路径');
  if (from === 'env' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) {
    throw new PerfTokenError('PERF_400_AUTH_REF', 'env 令牌引用必须是合法环境变量名', '如 MTASK_PERF_TOKEN');
  }
  return { from, ref, masked: null };
}

const SECRET_KEY = /(token|authorization|password|passwd|secret|cookie|api[_-]?key|access[_-]?key|private[_-]?key)/i;

/** 递归脱敏：敏感键整体替换；字符串里的 Bearer/token= 片段也替换；保留结构便于核对。 */
export function redactPerfValue(value: unknown, secrets: string[] = [], seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    let text = value;
    for (const secret of secrets) if (secret && secret.length >= 4) text = text.split(secret).join('***');
    text = text
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
      .replace(/([?&](?:access_)?token=)[^\s&,;"']+/gi, '$1***')
      .replace(/(Authorization\s*[=:]\s*)[^\s,;"']+/gi, '$1***');
    return text;
  }
  if (Array.isArray(value)) return value.map((v) => redactPerfValue(v, secrets, seen));
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? '***' : redactPerfValue(v, secrets, seen);
    }
    return out;
  }
  return value;
}

/** 生成可落库/可展示的 config_snapshot：auth 仅保留引用与掩码。 */
export function buildPerfConfigSnapshot(input: Record<string, unknown>, auth: PerfAuthRef | null, extra: Record<string, unknown> = {}): string {
  const safe = redactPerfValue(input) as Record<string, unknown>;
  safe.auth = auth ? { from: auth.from, ref: auth.ref, masked: auth.masked, displayOnce: Boolean(auth.displayOnce) } : null;
  Object.assign(safe, redactPerfValue(extra) as Record<string, unknown>);
  return JSON.stringify(safe);
}

/** AC-28：报告/快照/日志出口的最后一刀；命中已知令牌或未脱敏键直接抛错，不静默放行。 */
export function assertPerfNoPlaintext(text: string, secrets: string[] = []): void {
  const sample = String(text ?? '');
  for (const secret of secrets) {
    if (secret && secret.length >= 4 && sample.includes(secret)) {
      throw new PerfTokenError('PERF_500_TOKEN_LEAK', '输出中检出令牌明文，已中止导出', '请检查报告模板是否直接拼接了 auth.token');
    }
  }
  const keyLeak = /"(?:token|authorization|password|secret|cookie|api[_-]?key|access[_-]?key)"\s*:\s*"[^"*]/.exec(sample);
  if (keyLeak) throw new PerfTokenError('PERF_500_TOKEN_LEAK', `输出中出现未脱敏字段 ${keyLeak[0]}`, '请改用 redactPerfValue/buildPerfConfigSnapshot');
}
