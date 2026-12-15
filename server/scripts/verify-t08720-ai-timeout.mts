/**
 * T08720 门禁：AI 短任务超时精确翻倍 + 连接阶段/响应阶段超时归因不串台。
 *
 * 背景（复验反馈）：Endpoint 不可达时请求在 10s 被 undici 的隐式 connect.timeout 掐断，
 * 错误原文带 `timeout: 10000ms`，被读成「超时配置只有 10s / 翻倍没生效 / 没到点就超时」。
 * 本门禁同时覆盖：
 * - withDoubledTimeout / polishTimeoutMs 的精确翻倍与硬上限；
 * - aiConnectTimeoutMs 的默认值、环境变量覆盖与上下界；
 * - describeConnectFailure 对连接阶段错误的归因（含真实不可路由地址的行为验证）；
 * - 响应阶段超时仍由工具配置（翻倍后）决定，不会被 connect 超时抢先。
 *
 * 运行：node node_modules/tsx/dist/cli.mjs server/scripts/verify-t08720-ai-timeout.mts
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const {
  withDoubledTimeout,
  polishTimeoutMs,
  DEFAULT_TOOL_TIMEOUT_MS,
  SHORT_TASK_TIMEOUT_FACTOR,
  MAX_SHORT_TASK_TIMEOUT_MS,
} = await import('../src/util/aiTimeout.ts');
const { aiConnectTimeoutMs, DEFAULT_AI_CONNECT_TIMEOUT_MS, MAX_AI_CONNECT_TIMEOUT_MS } = await import('../src/adapters/netutil.ts');
const { describeError, describeConnectFailure } = await import('../src/adapters/types.ts');
const { OpenAICompatAdapter } = await import('../src/adapters/openaiCompat.ts');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};

// ---------- 1. 翻倍口径 ----------
type Config = { timeoutMs?: number; model?: string; maxTokens?: number; cli?: { timeoutMs?: number } };

check('系数为 2', SHORT_TASK_TIMEOUT_FACTOR === 2, String(SHORT_TASK_TIMEOUT_FACTOR));
check('兜底默认 60s', DEFAULT_TOOL_TIMEOUT_MS === 60_000, String(DEFAULT_TOOL_TIMEOUT_MS));
check('短任务硬上限 10 分钟', MAX_SHORT_TASK_TIMEOUT_MS === 600_000, String(MAX_SHORT_TASK_TIMEOUT_MS));

const cases: Array<[Config, number]> = [
  [{ timeoutMs: 60_000 }, 120_000],
  [{}, 120_000],
  [{ timeoutMs: 15_000 }, 30_000],
  [{ timeoutMs: 90_000 }, 180_000],
  // 覆盖 82594289 引入的硬上限：900s 翻倍后封顶 600s
  [{ timeoutMs: 900_000 }, 600_000],
];
for (const [cfg, expected] of cases) {
  const got = withDoubledTimeout(cfg).timeoutMs;
  check(`标题类超时 ${cfg.timeoutMs ?? '缺省'} → ${expected}`, got === expected, String(got));
}

const origin: Config = { timeoutMs: 60_000, model: 'm1', maxTokens: 4096 };
const out = withDoubledTimeout(origin);
check('不修改入参对象', origin.timeoutMs === 60_000, String(origin.timeoutMs));
check('其余字段原样保留', out.model === 'm1' && out.maxTokens === 4096, JSON.stringify(out));

const cliCfg: Config = { timeoutMs: 60_000, cli: { timeoutMs: 30_000 } };
check('CLI 通道同步翻倍', withDoubledTimeout(cliCfg).cli?.timeoutMs === 60_000, String(withDoubledTimeout(cliCfg).cli?.timeoutMs));

const polish: Array<[Config, number]> = [
  [{ timeoutMs: 60_000 }, 240_000], // 原 max(60s,120s)=120s → ×2
  [{}, 240_000],
  [{ timeoutMs: 120_000 }, 240_000],
  [{ timeoutMs: 200_000 }, 400_000],
];
for (const [cfg, expected] of polish) {
  const got = polishTimeoutMs(cfg);
  check(`正文美化超时 ${cfg.timeoutMs ?? '缺省'} → ${expected}`, got === expected, String(got));
}

// ---------- 2. 连接阶段超时显式化 ----------
const savedEnv = process.env.MTASK_AI_CONNECT_TIMEOUT_MS;
delete process.env.MTASK_AI_CONNECT_TIMEOUT_MS;
check('connect 默认 10s', aiConnectTimeoutMs() === DEFAULT_AI_CONNECT_TIMEOUT_MS, String(aiConnectTimeoutMs()));
process.env.MTASK_AI_CONNECT_TIMEOUT_MS = '2500';
check('connect 可被环境变量覆盖', aiConnectTimeoutMs() === 2500, String(aiConnectTimeoutMs()));
process.env.MTASK_AI_CONNECT_TIMEOUT_MS = '10';
check('connect 下界 1s', aiConnectTimeoutMs() === 1000, String(aiConnectTimeoutMs()));
process.env.MTASK_AI_CONNECT_TIMEOUT_MS = '999999';
check(`connect 上界 ${MAX_AI_CONNECT_TIMEOUT_MS}ms`, aiConnectTimeoutMs() === MAX_AI_CONNECT_TIMEOUT_MS, String(aiConnectTimeoutMs()));
process.env.MTASK_AI_CONNECT_TIMEOUT_MS = 'abc';
check('connect 非数字回落默认', aiConnectTimeoutMs() === DEFAULT_AI_CONNECT_TIMEOUT_MS, String(aiConnectTimeoutMs()));

const netutilSrc = fs.readFileSync(path.join(root, 'server/src/adapters/netutil.ts'), 'utf8');
check('modelDispatcher 显式设置 connect.timeout', netutilSrc.includes('const connect = { timeout: connectTimeout }'), '');
check('代理链路同时设置 proxyTls/requestTls 超时', /proxyTls:\s*connect/.test(netutilSrc) && /requestTls:\s*connect/.test(netutilSrc), '');
check('缓存键含 connect 超时', /\$\{ceiling\}\|\$\{connectTimeout\}\|\$\{proxy\}/.test(netutilSrc), '');

// ---------- 3. 连接阶段归因 ----------
const cause = (code: string, message: string) => new TypeError('fetch failed', {
  cause: Object.assign(new Error(message), { code }),
});
const undiciTimeout = cause('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error (attempted address: 100.100.101.83:1234, timeout: 10000ms)');
const msg = describeError(undiciTimeout);
check('连接超时归因含目标地址', msg.includes('100.100.101.83:1234'), msg);
check('连接超时归因点明连接阶段', msg.includes('连接阶段失败') && msg.includes('模型响应超时'), msg);
check('连接超时归因不复述 undici 的 10000ms', !msg.includes('10000ms'), msg);
check('connect 超时秒数换算', describeConnectFailure(undiciTimeout)?.includes('10 秒内') === true, String(describeConnectFailure(undiciTimeout)));

const refused = describeError(cause('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:10808'));
check('连接被拒绝归因', refused.includes('连接被拒绝') && refused.includes('127.0.0.1:10808'), refused);
const dns = describeError(cause('ENOTFOUND', 'getaddrinfo ENOTFOUND api.example.invalid'));
check('域名解析失败归因', dns.includes('域名解析失败'), dns);
const unreachable = describeError(cause('EHOSTUNREACH', 'connect EHOSTUNREACH 10.1.2.3:80'));
check('网络不可达归因', unreachable.includes('网络不可达'), unreachable);
const socks = describeError(cause('', 'SOCKS5 connection timeout'));
check('SOCKS5 固定 5s 超时归因', socks.includes('SOCKS5') && socks.includes('与「模型响应超时」无关'), socks);
check('未知错误不走连接归因', describeConnectFailure(cause('UND_ERR_SOCKET', 'other side closed')) === null, '');
check('非连接错误保持原文', describeError(cause('ECONNRESET', 'read ECONNRESET')).includes('read ECONNRESET'), describeError(cause('ECONNRESET', 'read ECONNRESET')));

// ---------- 4. 行为验证：连接阶段（不可路由地址） ----------
process.env.MTASK_AI_CONNECT_TIMEOUT_MS = '1200';
const adapter = new OpenAICompatAdapter();
{
  const t0 = Date.now();
  const r = await adapter.chat('s', 'u', { endpoint: 'http://192.0.2.1:81', model: 'm', timeoutMs: 30_000 });
  const ms = Date.now() - t0;
  check('不可达 Endpoint 走连接阶段归因', !r.ok && String(r.error).includes('连接阶段失败'), String(r.error).slice(0, 120));
  check('不可达 Endpoint 不等到响应超时', ms < 8_000, `${ms}ms`);
  check('连接阶段失败不标记为模型超时', r.timedOut !== true, String(r.timedOut));
}

// ---------- 5. 行为验证：响应阶段仍由配置决定 ----------
{
  const delayMs = 800;
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      }, delayMs);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const endpoint = `http://127.0.0.1:${port}`;
  try {
    const t0 = Date.now();
    const shortCfg = withDoubledTimeout({ endpoint, model: 'm', timeoutMs: 400 }); // 生效 800ms
    const r1 = await adapter.chat('s', 'u', shortCfg);
    check('响应超时按翻倍后的值触发', !r1.ok && String(r1.error).includes('超过 800ms') && r1.timedOut === true, `${Date.now() - t0}ms ${r1.error}`);
    const longCfg = withDoubledTimeout({ endpoint, model: 'm', timeoutMs: 1200 }); // 生效 2400ms
    const r2 = await adapter.chat('s', 'u', longCfg);
    check('响应时长落在翻倍窗口内可成功', r2.ok === true && r2.content === 'ok', String(r2.error ?? ''));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// ---------- 6. 源码口径：四个入口仍走翻倍 ----------
const src = fs.readFileSync(path.join(root, 'server/src/services/AIService.ts'), 'utf8');
const fnBody = (name: string) => {
  const start = src.indexOf(`async ${name}(`);
  if (start < 0) return '';
  const end = src.indexOf('\n  },', start);
  return src.slice(start, end < 0 ? start + 4000 : end);
};
check('标题美化翻倍', fnBody('beautifyTitle').includes('withDoubledTimeout(config)'), '');
check('标题简化翻倍', fnBody('simplifyTitle').includes('withDoubledTimeout(config)'), '');
check('提示词优化翻倍', fnBody('optimizeText').includes('withDoubledTimeout(config)'), '');
check('正文美化翻倍', fnBody('polishText').includes('withPolishTimeout(config)'), '');
for (const name of ['beautifyTitle', 'simplifyTitle', 'optimizeText']) {
  check(`${name} 不再直接用原始 config 调模型`, !/adapter\.chat\([^;]*?,\s*config\)/.test(fnBody(name)), '');
}
check('任务总结仍用工具原超时', src.includes('adapter.chat(SUMMARY_SYSTEM, user, config)'), '');
check('ask 通道仍按调用方入参', src.includes('const effective = timeoutMs == null ? config : { ...config, timeoutMs };'), '');

if (savedEnv === undefined) delete process.env.MTASK_AI_CONNECT_TIMEOUT_MS;
else process.env.MTASK_AI_CONNECT_TIMEOUT_MS = savedEnv;

console.log(`\nT08720 门禁：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);