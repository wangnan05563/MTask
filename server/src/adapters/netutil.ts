/**
 * 适配器共享工具：超时控制、HTTP 错误解析、模型列表归一化。
 * 参考 19_Karpathy 项目 ai.ts 的 normalizeModels / formatHttpError 实现。
 */
import { Agent, ProxyAgent, type Dispatcher } from 'undici';
import { getSetting } from '../services/AppSettings';

/**
 * T04000：把工具的 timeoutMs 真正接到 undici 的解析器计时器上。
 *
 * Node 全局 fetch 走内置 undici，其 headersTimeout/bodyTimeout 默认≈300s——实测静默 314~330s
 * 即 `TypeError: terminated` + cause `UND_ERR_BODY_TIMEOUT`。而适配器里的 timeoutMs 只驱动
 * `withTimeout` 竞速与流式的 AbortController，**够不到 undici 自己的计时器**，于是
 * 「把 timeoutMs 配到 600s，仍在 300s 断」——思考型模型（只回 reasoning、长时间一个字节都不发）
 * 的 PRD 解析 / 测试用例生成长流必踩。
 *
 * 这里按 timeoutMs 显式给一个 dispatcher，两个计时器都抬到 `timeoutMs + 余量`：
 * 上限改由配置决定，且永远晚于 JS 侧的超时/中断，用户看到的仍是「连接超时（超过 Xms）」
 * 而不是裸的 undici 断流错。
 */
const UNDICI_MARGIN_MS = 5_000;
/**
 * T08720（复验反馈）：连接阶段（TCP + TLS 握手）超时。
 *
 * undici 把 `connect.timeout` 硬编码成 10s，跟工具配置的 timeoutMs 毫无关系：Endpoint 不可达时
 * （LM Studio 的 Tailscale 地址离线、代理进程没起）请求会在 10s 被上游掐断，错误原文里带着
 * `timeout: 10000ms`——用户读成「超时配置还是 10s / 翻倍没生效 / 没到点就超时」。
 *
 * 这里把它显式化：默认 10s，可用 `MTASK_AI_CONNECT_TIMEOUT_MS` 覆盖（1s~60s）。上限刻意与
 * 「模型响应超时」解耦——连接阶段只回答「链路通不通」，不该陪 10 分钟级的响应超时一起等；
 * 归因文案由 types.ts 的 describeConnectFailure 单独给出，明确「连接阶段」与「模型响应」是两回事。
 */
export const DEFAULT_AI_CONNECT_TIMEOUT_MS = 10_000;
export const MAX_AI_CONNECT_TIMEOUT_MS = 60_000;
export function aiConnectTimeoutMs(): number {
  const raw = Number((process.env.MTASK_AI_CONNECT_TIMEOUT_MS ?? '').trim());
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_AI_CONNECT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(raw), 1_000), MAX_AI_CONNECT_TIMEOUT_MS);
}
/**
 * T08621：AI 调用没有代理出口，直连国际厂商被 TLS 重置（实测 `fetch failed（原因：read ECONNRESET）`）。
 * 系统代理（v2rayN/Clash）只被浏览器与 curl 读取，Node 侧 undici 不读注册表/系统代理，
 * 所以这里补一条显式出口：`app_settings['network.proxy']` > `MTASK_AI_PROXY` > 标准代理环境变量。
 * 空值即直连；代理改了以后下次调用即换新调度器（缓存键含代理串），无需重启。
 */
export const AI_PROXY_SETTING_KEY = 'network.proxy';
const dispatcherByKey = new Map<string, Dispatcher>();

export type AiProxySource = 'setting' | 'env' | 'none';

/** 当前 AI 请求出口代理（含来源，供设置页回显「这条代理是谁给的」） */
export function aiProxyInfo(): { url: string; source: AiProxySource } {
  let stored = '';
  try { stored = (getSetting(AI_PROXY_SETTING_KEY) ?? '').trim(); } catch { stored = ''; } // 库未就绪（脚本/门禁）时按未配置处理
  if (stored) return { url: stored, source: 'setting' };
  const env = (process.env.MTASK_AI_PROXY
    || process.env.HTTPS_PROXY || process.env.https_proxy
    || process.env.HTTP_PROXY || process.env.http_proxy || '').trim();
  return env ? { url: env, source: 'env' } : { url: '', source: 'none' };
}

/** 代理地址的可展示形态：去掉 user:pass（报错文案会进日志与会话记录） */
export function proxyLabel(url: string): string {
  const t = url.trim();
  if (!t) return '';
  try {
    const u = new URL(/:\/\//.test(t) ? t : `http://${t}`);
    if (u.username || u.password) { u.username = ''; u.password = ''; }
    return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}`;
  } catch { return t.replace(/\/\/[^@/]*@/, '//'); }
}

/** 代理地址校验：允许 http/https/socks5，允许省略协议的 host:port（补 http://） */
export function normalizeProxyUrl(raw: string): { url: string } | { error: string } {
  const t = raw.trim();
  if (!t) return { url: '' };
  const withScheme = /:\/\//.test(t) ? t : `http://${t}`;
  let parsed: URL;
  try { parsed = new URL(withScheme); } catch { return { error: '代理地址格式不对：应形如 http://127.0.0.1:10808' }; }
  if (!/^(https?:|socks:|socks5:|socks5h:)$/.test(parsed.protocol)) return { error: `不支持的代理协议 ${parsed.protocol}：仅支持 http/https/socks5` };
  if (!parsed.hostname || !parsed.port) return { error: '代理地址需要包含主机与端口：应形如 http://127.0.0.1:10808' };
  return { url: withScheme };
}

// 运行时（Node/undici）支持 fetch init 上的 dispatcher，但本仓 tsconfig 解析到的 RequestInit 未声明该字段，
// 在此集中补一次声明；不逐个调用点 cast，避免「cast 掉的那一行也cast掉了真正的拼写错误」。
declare global {
  interface RequestInit {
    /** undici 的调度器；用于把 headersTimeout/bodyTimeout 抬到 timeoutMs 之上（T04000） */
    dispatcher?: unknown;
  }
}

/** timeoutMs 对应的 undici 计时器上限（含余量）；抽成函数供判据直接断言「配置值真能生效」 */
export function undiciCeilingMs(timeoutMs: number): number {
  return Math.max(0, Math.round(timeoutMs)) + UNDICI_MARGIN_MS;
}

/** 按 timeoutMs + 当前代理复用 undici 调度器（直连与代理、不同超时各自一桶） */
export function modelDispatcher(timeoutMs: number): Dispatcher {
  const ceiling = undiciCeilingMs(timeoutMs);
  const connectTimeout = aiConnectTimeoutMs();
  const proxy = aiProxyInfo().url;
  const key = `${ceiling}|${connectTimeout}|${proxy}`;
  let dispatcher = dispatcherByKey.get(key);
  if (!dispatcher) {
    // T08720：connect 单独收紧到显式值（undici 缺省 10s 是隐式的，改配置也看不见）。
    // ProxyAgent 不吃顶层 connect：代理连接取 proxyTls、隧道目标连接取 requestTls（undici 7 源码
    // 分别 buildConnector({...proxyTls}) / buildConnector({...requestTls})），三处必须一起给。
    const connect = { timeout: connectTimeout };
    const opts = { headersTimeout: ceiling, bodyTimeout: ceiling, connect };
    dispatcher = proxy
      ? new ProxyAgent({ uri: proxy, ...opts, proxyTls: connect, requestTls: connect })
      : new Agent(opts);
    dispatcherByKey.set(key, dispatcher);
  }
  return dispatcher;
}

/**
 * T08621：出口连通性探测——用当前（或指定）代理发一个最小 GET。
 * `ok` 只代表「经该出口拿到了 HTTP 响应」（4xx 也算通，说明链路与 TLS 正常），
 * 不做厂商可用性判断，避免把代理探测与模型实调混为一谈。
 */
export async function probeProxy(
  proxyUrl: string,
  target = 'https://www.gstatic.com/generate_204',
  timeoutMs = 15_000,
): Promise<{ ok: boolean; status?: number; latencyMs: number; error?: string }> {
  const started = Date.now();
  const opts = { headersTimeout: timeoutMs, bodyTimeout: timeoutMs, connect: { timeout: timeoutMs } };
  const dispatcher = proxyUrl ? new ProxyAgent({ uri: proxyUrl, ...opts }) : new Agent(opts);
  try {
    const res = await fetch(target, { dispatcher, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    try { await res.body?.cancel(); } catch { /* 只测连通，不读体 */ }
    return { ok: true, status: res.status, latencyMs: Date.now() - started };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string; message?: string } };
    const cause = err.cause?.code || err.cause?.message || err.message;
    return { ok: false, latencyMs: Date.now() - started, error: `${err.message}${cause && cause !== err.message ? `（原因：${cause}）` : ''}` };
  } finally {
    try { await dispatcher.close(); } catch { /* 探测用完即关，避免残留连接池 */ }
  }
}

/**
 * T01289：超时错误的机器可读标记。上层据此把「超时」与其它网络失败区分开——
 * 超时属于链路级失败，重试往往只是把等待时间翻倍（监督决策要求「超时即降级」，见 NFR-1）。
 */
export const TIMEOUT_CODE = 'ETIMEDOUT';

/** 超时控制：Node 22 全局 fetch 与超时 Promise 竞速 */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, rej) => {
    timer = setTimeout(() => {
      const err = new Error(`连接超时（超过 ${ms}ms），请检查 Endpoint 或网络`) as Error & { code?: string };
      err.code = TIMEOUT_CODE;
      rej(err);
    }, ms);
  });
  // 竞速结束即清掉定时器：原实现让每次调用都残留一个最长 60s 的待触发定时器，
  // 长会话下持续累积，还会拖住进程退出（脚本/测试尤为明显）
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * T02207：厂商 HTTP 错误体的原文抽取。
 * 各家形状并不统一：OpenAI 兼容 `{error:{message}}`（`error` 也可能是字符串）、
 * 硅基流动等国内网关 `{code,message}` / `{msg}` / `{error_message}`，网关拦截干脆是 HTML/纯文本。
 * 只认 OpenAI 形状会让 402「账户门禁」退化成裸状态码，用户无从判断是计费还是请求问题（T02197 实测）。
 * 抽不到具名信息时回退原始文本前 200 字符——「厂商原文 + 状态码同时可见」是本函数的底线口径。
 */
export function extractVendorError(errText: string): string {
  if (!errText) return '';
  try {
    const j = JSON.parse(errText) as Record<string, unknown>;
    const pick = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '');
    const err = j.error as Record<string, unknown> | string | undefined;
    const msg = pick(err)
      || (err && typeof err === 'object' ? pick(err.message) || pick(err.type) : '')
      || pick(j.message) || pick(j.msg) || pick(j.error_message) || pick(j.detail);
    if (msg) {
      const code = typeof j.code === 'string' || typeof j.code === 'number' ? `（code ${j.code}）` : '';
      return msg + code;
    }
  } catch { /* 非 JSON：落到原始文本 */ }
  return errText.slice(0, 200);
}

/**
 * T02207：状态码定向提示——只给「用户自己就能核对」的方向，不替厂商下结论。
 * 402 是计费/余额门禁（请求本身没问题，重试无意义）；401/403 高发原因是密钥与 Endpoint 厂商不匹配。
 * 404 的排障文案由调用方各自维持（措辞已成形，不在此重排），429 保留厂商原文不加戏。
 */
export function statusHint(status: number): string {
  if (status === 402) return '402 为厂商侧计费/余额门禁（请求本身无误，重试无效）：请到厂商控制台确认额度或充值后重试';
  if (status === 401 || status === 403) return '401/403 多为密钥与该 Endpoint 的厂商不匹配：OpenRouter 须 sk-or-v1- 前缀、Groq 须 gsk_ 前缀，另核对是否漏填/重复 Bearer 前缀';
  return '';
}

/** 解析厂商 HTTP 错误响应：优先提取错误体原文（多形状兼容），并附状态码定向提示 */
export function formatHttpError(status: number, errText: string): string {
  const detail = extractVendorError(errText);
  let out = detail ? `API 返回 ${status}: ${detail}` : `API 返回 ${status}`;
  // T01346：404 多为 Base URL 路径不对（多/少版本段），补一句可操作提示
  if (status === 404) out += '（404 多为 Base URL 路径不对：请检查是否重复/缺失版本段）';
  else {
    const hint = statusHint(status);
    if (hint) out += `（${hint}）`;
  }
  return out;
}

/** 归一化服务商返回的模型列表为统一的 string[]。
 *
 * 兼容两种主流形态：
 *   - OpenAI 兼容 / Anthropic：{ data: [{ id: 'gpt-4o' }] }
 *   - Ollama 原生：{ models: [{ name: 'qwen2.5:7b' }] }
 * 未知形态或空列表返回 []，调用方据此提示"不支持模型列表接口"。
 */
export function normalizeModels(json: unknown): string[] {
  if (!json || typeof json !== 'object') return [];
  const obj = json as Record<string, unknown>;

  const pick = (list: unknown[]): string[] =>
    list
      .map((m) => {
        if (typeof m === 'string') return m;
        const rec = m as Record<string, unknown> | null;
        const v = rec?.id ?? rec?.name;
        return typeof v === 'string' ? v : undefined;
      })
      .filter((id): id is string => typeof id === 'string' && id.length > 0);

  if (Array.isArray(obj.data)) return pick(obj.data);
  if (Array.isArray(obj.models)) return pick(obj.models);
  return [];
}

/**
 * T02208：「连接测试」成功文案的统一口径。
 * 这条通道只做目录型探测（GET /models、GET /api/tags、中继 ping），而各厂商该接口的
 * 鉴权/计费门禁并不统一——实测：OpenRouter 行填 Groq 密钥仍「连接成功」（/models 近乎公开目录）、
 * 硅基流动欠费 402 时 /models 依旧 200（不受余额门禁约束）。
 * 因此文案只声明它真正证明过的东西（网关可达 + 目录可读），不写「连接成功」这种
 * 会被读成「可以调用」的字样，并把能否实调显式指向「实调探测」。
 */
export function probeOkMessage(scope: string, extra = ''): string {
  return `${scope}${extra}——仅代表服务可达与目录可读，不代表该模型可调用；请用「实调探测」确认`;
}

/**
 * 逐行读取 HTTP 响应流：将 response body 按行回调（按 \n 切分，去除行尾 \r）。
 * OpenAI 兼容（data: 行）、Claude（data: 行）与 Ollama（纯 JSON 行）的流式响应均可复用。
 * 超时/中断由调用方用 AbortController 控制，此处不做额外竞速。
 */
export async function readStreamLines(res: Response, onLine: (line: string) => void): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      onLine(line);
    }
  }
  if (buf) onLine(buf);
}
