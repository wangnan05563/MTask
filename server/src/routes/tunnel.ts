/**
 * 内网穿透路由（移植自 19_Karpathy 项目，适配 Express）。
 *   GET  /api/tunnel/status                  查询运行状态
 *   POST /api/tunnel/start                   启动隧道
 *   POST /api/tunnel/stop                    停止隧道
 *   GET  /api/tunnel/config                  读取配置（authtoken 脱敏）
 *   POST /api/tunnel/config                  保存配置
 *   POST /api/tunnel/cloudflare/login        启动 cloudflared login（非阻塞）
 *   GET  /api/tunnel/cloudflare/login/status 轮询 login 状态
 *   POST /api/tunnel/cloudflare/create       创建命名隧道
 *   POST /api/tunnel/cloudflare/route-dns    配置 DNS CNAME
 */
import { Router } from 'express';
import {
  TunnelService,
  BinaryDownloadError,
  TailscaleFunnelAuthError,
  TailscaleNotReadyError,
  CloudflareLoginService,
} from '../tunnel/tunnel-service';
import {
  type TunnelConfig,
  loadTunnelConfig,
  saveTunnelConfig,
  saveTunnelField,
  backendPort,
  regenerateAccessToken,
} from '../tunnel/tunnel-config';
import { isLocalRequest } from '../util/local-request';

const router = Router();

/**
 * 隧道管理仅限本机：公网（经隧道转发）只放行运行状态与脱敏配置查询——
 * 前端需要它们判断「是否已配置访问令牌」并引导用户解锁；其余端点（启停、改配置、
 * 重置令牌、命名隧道向导）都能改变本机状态或夺取控制权，公网任意人可达即为越权面。
 */
router.use((req, res, next) => {
  if (isLocalRequest(req)) {
    next();
    return;
  }
  if (req.method === 'GET' && (req.path === '/status' || req.path === '/config')) {
    next();
    return;
  }
  res.status(403).json({ error: '隧道管理仅限本机操作' });
});

/** 隧道服务单例：管理 provider 生命周期（启动/停止/状态/URL） */
const tunnel = new TunnelService();

/** login 向导单例：login 是两阶段流程（start + poll status），状态须在同一实例上 */
let loginService: CloudflareLoginService | null = null;
function getLoginService(): CloudflareLoginService {
  loginService ??= new CloudflareLoginService();
  return loginService;
}

/**
 * T03312：最近一次「自动启动」尝试的结果。null = 本次进程尚未尝试（手动启动不影响此字段）。
 * 存在的意义是让「勾了却没起来」有迹可查：此前失败只剩一条无人看的 console，界面无一字。
 * T09309：增加 attempt（第几次尝试，首次=1，重试递增），便于排查启动期竞态。
 */
export interface TunnelAutoStartResult {
  at: string;
  started: boolean;
  reason: string;
  attempt?: number;
}
let autoStartResult: TunnelAutoStartResult | null = null;

/**
 * T09309：自动启动失败后的重试节奏（毫秒）。Windows 开机登录阶段 Tailscale 常先处于
 * NeedsLogin/Starting（用户会话拉起 tailscale-ipn 后才切到 Running）；MTask 若先于它就绪，
 * 单次 autoStart 会永远错过。短暂密集重试后按 60s 周期持续探测，直到成功、用户手动停止或配置变更。
 * 环境变量 MTASK_TUNNEL_AUTO_START_RETRY_DELAYS（逗号分隔毫秒）可覆盖，便于测试缩短等待。
 */
const AUTO_START_RETRY_DELAYS_MS = [3000, 5000, 10000, 15000, 30000, 60000];
let autoStartRetryTimer: NodeJS.Timeout | null = null;
let autoStartAttemptSeq = 0;

function autoStartRetryDelayMs(attempt: number): number {
  let delays = AUTO_START_RETRY_DELAYS_MS;
  const rawOverride = process.env.MTASK_TUNNEL_AUTO_START_RETRY_DELAYS?.trim();
  if (rawOverride) {
    const parsed = rawOverride.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
    if (parsed.length > 0) delays = parsed;
  }
  return delays[Math.min(Math.max(attempt - 1, 0), delays.length - 1)];
}

/** 取消待执行的自动启动重试（手动启停、配置关闭或新一轮 autoStart 时调用） */
function cancelAutoStartRetry(): void {
  if (autoStartRetryTimer) {
    clearTimeout(autoStartRetryTimer);
    autoStartRetryTimer = null;
  }
}

/** 仅「Tailscale 尚未就绪」类瞬时失败可重试；未安装/未开 MagicDNS/需人工授权等确定性失败不空转 */
function isAutoStartRetryable(err: unknown): boolean {
  return err instanceof TailscaleNotReadyError
    && (err.reason === 'not_logged_in' || err.reason === 'status_unavailable');
}

/** 影响自动开启语义的配置快照：重试期间配置被改动则停止重试，避免把旧启动意图套到新配置上 */
function autoStartConfigKey(config: TunnelConfig): string {
  return JSON.stringify([
    config.provider, config.localPort, config.binaryPath, config.autoStart,
    config.tunnelMode, config.tunnelId, config.hostname, config.pathPrefix,
  ]);
}

async function runAutoStartAttempt(scheduleRetry: boolean, snapshotKey?: string): Promise<TunnelAutoStartResult> {
  const at = new Date().toISOString();
  const attempt = ++autoStartAttemptSeq;
  let configKey = snapshotKey;
  const record = (started: boolean, reason: string): TunnelAutoStartResult => {
    autoStartResult = { at, started, reason, attempt };
    return autoStartResult;
  };
  try {
    // 逃生舱：验收门/CI/并发会话不该被「上次勾过」的开关静默拉出真实公网隧道
    if (process.env.MTASK_TUNNEL_AUTO_START === '0' || process.env.MTASK_TUNNEL_AUTO_START === 'false') {
      return record(false, '已由环境变量 MTASK_TUNNEL_AUTO_START 关闭');
    }
    const config = loadTunnelConfig();
    configKey = autoStartConfigKey(config);
    if (snapshotKey !== undefined && configKey !== snapshotKey) {
      console.log('[mtask] tunnel auto-start retry cancelled: config changed');
      return autoStartResult ?? record(false, '配置已变更，自动重试已停止');
    }
    if (!config.autoStart) return record(false, '未勾选「后端启动时自动开启隧道」');
    if (tunnel.status !== 'stopped') return record(false, `隧道已在运行（${tunnel.status}），无需重复启动`);
    // T01341 同一条硬门禁：自动路径同样拒绝无令牌启动，否则等于把 /api 无鉴权裸奔到公网
    if (!config.accessToken) return record(false, '未配置访问令牌，拒绝无鉴权公网暴露');
    await tunnel.start(config, backendPort());
    return record(true, `已自动开启（${tunnel.providerName || config.provider}）`);
  } catch (err) {
    // TailscaleNotReadyError 等前置失败先留痕；可重试的瞬时失败按退避节奏再探测，
    // 用户下次点「启动」仍能拿到同样的可操作文案
    const reason = err instanceof Error ? err.message : String(err);
    if (scheduleRetry && isAutoStartRetryable(err)) {
      const delay = autoStartRetryDelayMs(attempt);
      const retrySnapshot = configKey ?? autoStartConfigKey(loadTunnelConfig());
      autoStartRetryTimer = setTimeout(() => {
        autoStartRetryTimer = null;
        void runAutoStartAttempt(true, retrySnapshot).then((r) => {
          if (r.started) console.log(`[mtask] tunnel auto-start retry #${r.attempt} succeeded: ${r.reason}`);
        });
      }, delay);
      // 不阻止进程退出（Electron 后端常驻，但在测试/退出场景不留悬挂句柄）
      autoStartRetryTimer.unref?.();
    }
    return record(false, reason);
  }
}

export async function tryAutoStartTunnel(): Promise<TunnelAutoStartResult> {
  // 新一轮自动启动：重置计数并取消上次遗留的定时器
  cancelAutoStartRetry();
  autoStartAttemptSeq = 0;
  return runAutoStartAttempt(true);
}

function statusBody() {
  return {
    status: tunnel.status,
    publicUrl: tunnel.publicUrl,
    provider: tunnel.providerName,
    autoStartResult,
  };
}

router.get('/status', (_req, res) => {
  res.json(statusBody());
});

router.post('/start', async (_req, res) => {
  // T09309：用户手动启动接管，取消待执行的自动重试，避免两条启动路径并发
  cancelAutoStartRetry();
  try {
    const config = loadTunnelConfig();
    // T01341：未配置访问令牌时拒绝启动公网穿透。
    // accessTokenGuard 的既有设计是「未配令牌即整体放行」（保持本地单机零门槛），
    // 但该语义一旦叠加隧道，就等于把全部 /api 数据接口无鉴权暴露到公网。
    // 这里把「公网暴露」与「已鉴权」绑定：先生成令牌才能穿透，避免静默裸奔。
    // 逃生舱：令牌由本机 `POST /api/tunnel/reset-token` 随时生成， refused 只拦本次启动。
    if (!config.accessToken) {
      res.status(400).json({
        error: '未配置访问令牌：启动公网穿透会把全部数据接口无鉴权暴露，请先生成访问令牌后再启动',
        errorType: 'access_token_required',
      });
      return;
    }
    await tunnel.start(config, backendPort());
    res.json(statusBody());
  } catch (err) {
    // 二进制下载失败：返回结构化指引，前端渲染手动下载链接
    if (err instanceof BinaryDownloadError) {
      res.status(500).json({
        detail: err.message,
        errorType: 'binary_download_failed',
        manualPath: err.manualPath,
        downloadUrls: err.downloadUrls,
      });
      return;
    }
    // Tailscale Funnel 首次授权：返回授权链接，前端渲染授权向导
    if (err instanceof TailscaleFunnelAuthError) {
      res.status(500).json({
        detail: err.message,
        errorType: 'tailscale_funnel_auth',
        authUrl: err.authUrl,
      });
      return;
    }
    // T02149：前置条件不满足（未安装/未登录/未开 MagicDNS/状态读不到）是用户侧可修复状态，
    // 归 400 + errorType + reason——此前后置失败也走 500，用户看到「服务器错误」无从下手
    if (err instanceof TailscaleNotReadyError) {
      res.status(400).json({
        detail: err.message,
        errorType: 'tailscale_not_ready',
        reason: err.reason,
      });
      return;
    }
    res.status(500).json({ detail: `隧道启动失败: ${err instanceof Error ? err.message : String(err)}` });
    return;
  }
});

router.post('/stop', (_req, res) => {
  // T09309：用户主动停止后不得被自动重试再次拉起
  cancelAutoStartRetry();
  tunnel.stop();
  res.json(statusBody());
});

router.get('/config', (req, res) => {
  const t = loadTunnelConfig();
  res.json({
    provider: t.provider,
    localPort: t.localPort,
    cpolarAuthtokenMasked: maskToken(t.cpolarAuthtoken),
    cpolarAuthtokenConfigured: Boolean(t.cpolarAuthtoken),
    binaryPath: t.binaryPath,
    autoStart: t.autoStart,
    tunnelMode: t.tunnelMode,
    tunnelName: t.tunnelName,
    tunnelId: t.tunnelId,
    credentialsFile: t.credentialsFile,
    hostname: t.hostname,
    certFileConfigured: Boolean(t.certFile),
    pathPrefix: t.pathPrefix,
    // 明文令牌只在本机下发（前端据此自动解锁，无需手工输入）；公网仅给脱敏串与「是否已配置」标志——
    // 否则任何拿到隧道 URL 的人都能读走令牌，从而完全接管数据接口与隧道管理。
    accessToken: isLocalRequest(req) ? t.accessToken : '',
    accessTokenMasked: maskToken(t.accessToken),
    accessTokenConfigured: Boolean(t.accessToken),
    // 仅用于界面判断“重新生成”等本机管理动作是否可用，不包含令牌内容。
    localRequest: isLocalRequest(req),
  });
});

/** 生成/重置访问令牌：用于公网保护数据接口 */
router.post('/reset-token', (req, res) => {
  // 公网持有旧令牌的访问者不能轮换令牌，否则会把本机所有者锁在门外。
  if (!isLocalRequest(req)) {
    res.status(403).json({ detail: '仅本机可重新生成访问令牌' });
    return;
  }
  const token = regenerateAccessToken();
  res.json({ ok: true, accessToken: token, message: '访问令牌已更新，旧的令牌将立即失效' });
});

router.post('/config', (req, res) => {
  const body = (req.body ?? {}) as Partial<TunnelConfig>;
  if (body.provider && body.provider !== 'cloudflare' && body.provider !== 'cpolar' && body.provider !== 'tailscale') {
    res.status(400).json({ detail: `不支持的 provider: ${body.provider}` });
    return;
  }
  try {
    saveTunnelConfig(body);
    // T09309：关闭自动开启时立即取消待执行重试；其他字段改动由重试前的配置快照比对拦截
    if (body.autoStart === false) cancelAutoStartRetry();
    res.json({ ok: true, message: '配置已保存，下次启动隧道时生效' });
  } catch (err) {
    res.status(500).json({ detail: `配置保存失败: ${err instanceof Error ? err.message : String(err)}` });
  }
});

// ---------- Cloudflare Named Tunnel 向导 ----------

router.post('/cloudflare/login', async (_req, res) => {
  const config = loadTunnelConfig();
  const svc = getLoginService();
  try {
    const result = await svc.startLogin(config.binaryPath);
    if (result.status === 'failed') loginService = null;
    res.json(result);
  } catch (err) {
    loginService = null;
    res.status(500).json({ detail: `login 启动失败: ${err instanceof Error ? err.message : String(err)}` });
  }
});

router.get('/cloudflare/login/status', async (_req, res) => {
  const svc = getLoginService();
  const result = svc.checkLoginStatus();
  if (result.status === 'success' && result.certFile) {
    saveTunnelField('certFile', result.certFile);
    loginService = null;
  } else if (result.status === 'failed') {
    loginService = null;
  }
  res.json(result);
});

router.post('/cloudflare/create', async (req, res) => {
  const body = (req.body ?? {}) as { tunnelName?: string; certFile?: string };
  if (!body.tunnelName?.trim()) {
    res.status(400).json({ detail: '请输入隧道名称' });
    return;
  }
  const config = loadTunnelConfig();
  const certFile = body.certFile || config.certFile;
  if (!certFile) {
    res.status(400).json({ detail: '请先执行 login 步骤获取 cert.pem' });
    return;
  }
  try {
    const result = await getLoginService().createTunnel(body.tunnelName.trim(), certFile, config.binaryPath);
    saveTunnelField('tunnelId', result.tunnelId);
    saveTunnelField('credentialsFile', result.credentialsFile);
    saveTunnelField('tunnelName', result.tunnelName);
    res.json({ ok: true, ...result, message: '隧道创建成功，可以继续配置 DNS 路由' });
  } catch (err) {
    res.status(500).json({ detail: `创建隧道失败: ${err instanceof Error ? err.message : String(err)}` });
  }
});

router.post('/cloudflare/route-dns', async (req, res) => {
  const body = (req.body ?? {}) as { hostname?: string; certFile?: string };
  if (!body.hostname?.trim()) {
    res.status(400).json({ detail: '请输入固定域名' });
    return;
  }
  const config = loadTunnelConfig();
  const certFile = body.certFile || config.certFile;
  if (!certFile) {
    res.status(400).json({ detail: '请先执行 login 步骤获取 cert.pem' });
    return;
  }
  const tunnelNameOrId = config.tunnelName || config.tunnelId;
  if (!tunnelNameOrId) {
    res.status(400).json({ detail: '请先执行创建隧道步骤' });
    return;
  }
  try {
    const publicUrl = await getLoginService().routeDns(tunnelNameOrId, body.hostname.trim(), certFile, config.binaryPath);
    saveTunnelField('hostname', body.hostname.trim());
    saveTunnelField('tunnelMode', 'named');
    res.json({ ok: true, publicUrl, message: 'DNS 路由配置成功，已自动切换到固定域名模式' });
  } catch (err) {
    res.status(500).json({ detail: `DNS 路由配置失败: ${err instanceof Error ? err.message : String(err)}` });
  }
});

/** authtoken 脱敏：长度 > 4 显示末 4 位，<=4 全遮罩 */
function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 4) return '?'.repeat(token.length);
  return token.slice(-4).padStart(token.length, '?');
}

// 保持既有导出面不变：TunnelProvider 仅供本路由的消费者透传使用
export { TunnelProvider } from '../tunnel/tunnel-config';
export default router;