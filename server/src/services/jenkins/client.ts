import { createHash } from 'node:crypto';
import { getJenkinsConnection, type JenkinsConnection } from '../jenkinsSettings.js';

/**
 * T06681（十一期 FR-7 / AC-27）：Jenkins REST 客户端。
 * - Basic username:apiToken；CSRF 开启时自动取 crumb，404 表示未开启则降级放行。
 * - 连接 5s / 读 30s；创建/构建 60s；仅 GET 允许 2 次指数退避重试。
 * - 统一错误码与可执行 hint，禁止把 Jenkins 原始 HTML 直接抛给前端。
 */

export type JenkinsErrorCode =
  | 'JENKINS_NOT_READY'
  | 'JENKINS_AUTH'
  | 'JENKINS_CSRF'
  | 'JENKINS_JOB_NOT_FOUND'
  | 'JENKINS_JOB_EXISTS'
  | 'JENKINS_RESOURCE_NOT_FOUND'
  | 'JENKINS_UNREACHABLE'
  | 'JENKINS_QUEUE_CANCELLED'
  | 'JENKINS_HTTP';

export const JENKINS_ERROR_HINTS: Record<JenkinsErrorCode, string> = {
  JENKINS_NOT_READY: '配置未保存或健康检查未通过，请先在设置 → Jenkins 完成四项检测',
  JENKINS_AUTH: '用户名 / API Token 不正确或已过期，请到 Jenkins 个人设置重新生成 Token',
  JENKINS_CSRF: '在 Jenkins 全局安全配置中允许 API Token，或确认反向代理未剥离 crumb Header',
  JENKINS_JOB_NOT_FOUND: 'Job 可能已被他人删除，请刷新 CI/CD 列表后重试',
  JENKINS_JOB_EXISTS: '同名 Job 已存在，改走「更新」而不是重复创建',
  JENKINS_RESOURCE_NOT_FOUND: 'Jenkins 资源不存在，可能已被删除或路径不正确；请刷新列表后重试',
  JENKINS_UNREACHABLE: '控制器不可达，请检查地址、端口、防火墙与 Jenkins 是否在运行',
  JENKINS_QUEUE_CANCELLED: '排队项已被取消，请重新触发构建',
  JENKINS_HTTP: 'Jenkins 返回了未预期的响应，请查看 CI/CD 审计与 Jenkins 系统日志',
};

export class JenkinsApiError extends Error {
  readonly code: JenkinsErrorCode;
  readonly hint: string;
  readonly status: number;
  readonly detail: string;

  constructor(code: JenkinsErrorCode, message: string, status = 0, detail = '') {
    super(message);
    this.name = 'JenkinsApiError';
    this.code = code;
    this.hint = JENKINS_ERROR_HINTS[code];
    this.status = status;
    this.detail = detail.slice(0, 400);
  }
}

export interface JenkinsRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: string | URLSearchParams | null;
  contentType?: string;
  timeoutMs?: number;
  retryGet?: boolean;
  accept?: string;
}

export interface JenkinsResponse {
  status: number;
  text: string;
  json: unknown;
  headers: Headers;
}

export interface JenkinsTextResponse {
  status: number;
  text: string;
  contentType: string;
  headers: Headers;
}

const CRUMB_TTL_MS = 10 * 60 * 1000;
const crumbCache = new Map<string, { field: string; crumb: string; expiresAt: number }>();
const cookieCache = new Map<string, string>();

function cacheKey(conn: JenkinsConnection): string {
  return createHash('sha256').update(`${conn.url}\n${conn.username}\n${conn.token}`).digest('hex');
}

/** 从 Set-Cookie 中只保留 Jenkins 会话（JSESSIONID）；其余 Cookie 不落内存。 */
function sessionCookie(headers: Headers): string | null {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const values = typeof getSetCookie === 'function'
    ? getSetCookie.call(headers)
    : [headers.get('set-cookie') ?? ''];
  for (const value of values) {
    // Jenkins 的 Servlet 容器可能把会话 Cookie 命名为 JSESSIONID.<instance>（如 JSESSIONID.2f3a），
    // 只匹配精确的 JSESSIONID= 会漏掉会话，导致 crumb 与写请求不在同一 Session 而 403。
    const match = /(?:^|,\s*)(JSESSIONID(?:\.[^=;,\s]+)?)=([^;,\s]+)/i.exec(value);
    if (match?.[1] && match[2]) return `${match[1]}=${match[2]}`;
  }
  return null;
}

function basicAuth(conn: JenkinsConnection): string {
  return `Basic ${Buffer.from(`${conn.username}:${conn.token}`, 'utf8').toString('base64')}`;
}

function jobPath(jobName: string): string {
  const segments = jobName.split('/').filter(Boolean).map(encodeURIComponent);
  if (segments.length === 0) throw new JenkinsApiError('JENKINS_JOB_NOT_FOUND', 'Job 名为空');
  return `/${segments.map((s) => `job/${s}`).join('/')}`;
}

export function encodeJobFullName(jobName: string): string {
  return jobName.split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

async function fetchText(url: string, init: RequestInit, timeoutMs: number): Promise<JenkinsTextResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal, redirect: 'manual' });
    const text = await res.text().catch(() => '');
    return {
      status: res.status,
      text,
      contentType: res.headers.get('content-type') ?? '',
      headers: res.headers,
    };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    const cause = err.cause?.code ?? '';
    if (err.name === 'AbortError') {
      throw new JenkinsApiError('JENKINS_UNREACHABLE', `连接 Jenkins 超时（${Math.round(timeoutMs / 1000)}s）`, 0, 'timeout');
    }
    throw new JenkinsApiError('JENKINS_UNREACHABLE', `无法连接 Jenkins：${err.message}`, 0, cause);
  } finally {
    clearTimeout(timer);
  }
}

function parseJson<T>(text: string, status: number): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new JenkinsApiError('JENKINS_HTTP', `Jenkins 返回不是合法 JSON（HTTP ${status}）`, status, text);
  }
}

function mapHttpError(status: number, text: string): JenkinsApiError {
  const lower = text.toLowerCase();
  if (status === 401) return new JenkinsApiError('JENKINS_AUTH', 'Jenkins 认证失败（401）', status, text);
  if (status === 403) {
    if (lower.includes('crumb') || lower.includes('csrf') || lower.includes('forbidden')) {
      return new JenkinsApiError('JENKINS_CSRF', 'Jenkins 拒绝了写请求（403，CSRF/crumb 相关）', status, text);
    }
    return new JenkinsApiError('JENKINS_AUTH', 'Jenkins 拒绝访问（403），请确认账号权限', status, text);
  }
  if (status === 404) {
    return new JenkinsApiError('JENKINS_RESOURCE_NOT_FOUND', 'Jenkins 资源不存在（404）', status, text);
  }
  if (status === 409) return new JenkinsApiError('JENKINS_JOB_EXISTS', 'Jenkins 冲突（409）：同名 Job 已存在', status, text);
  if (status === 502 || status === 503 || status === 504) {
    return new JenkinsApiError('JENKINS_UNREACHABLE', `Jenkins 控制器不可用（HTTP ${status}）`, status, text);
  }
  return new JenkinsApiError('JENKINS_HTTP', `Jenkins 请求失败（HTTP ${status}）`, status, text);
}

export class JenkinsClient {
  readonly conn: JenkinsConnection;

  constructor(conn?: JenkinsConnection) {
    this.conn = conn ?? getJenkinsConnection();
    if (!this.conn.url || !this.conn.username || !this.conn.token) {
      throw new JenkinsApiError('JENKINS_NOT_READY', 'Jenkins 地址 / 用户名 / Token 不完整');
    }
  }

  private rememberCookies(headers: Headers): void {
    const cookie = sessionCookie(headers);
    if (cookie) cookieCache.set(cacheKey(this.conn), cookie);
  }

  private cookieHeader(): string | undefined {
    return cookieCache.get(cacheKey(this.conn));
  }

  /**
   * 跟随同源 3xx。Jenkins 的 createItem / config.xml / doDelete / stop 成功后
   * 常返回 302，旧实现把 302 当 SSO 拦截，导致动作已成功却报 502。
   * 301/302/303 按浏览器语义把 POST 降级为 GET；307/308 保留方法与 body。
   */
  private async fetchFollowing(url: string, init: RequestInit, timeoutMs: number): Promise<JenkinsTextResponse> {
    let current = url;
    let method = String(init.method ?? 'GET').toUpperCase();
    let body = init.body;
    for (let hop = 0; hop < 5; hop += 1) {
      const res = await fetchText(current, { ...init, method, body, redirect: 'manual' }, timeoutMs);
      this.rememberCookies(res.headers);
      if (res.status < 300 || res.status >= 400) return res;
      const location = res.headers.get('location');
      if (!location) return res;
      const next = new URL(location, current);
      if (next.origin !== new URL(this.conn.url).origin) {
        throw new JenkinsApiError('JENKINS_AUTH', 'Jenkins 重定向到非同源地址，已拒绝跟随', res.status, next.toString());
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      current = next.toString();
    }
    throw new JenkinsApiError('JENKINS_HTTP', 'Jenkins 重定向次数超过 5 次');
  }

  private async getCrumb(): Promise<{ field: string; crumb: string } | null> {
    const key = cacheKey(this.conn);
    const cached = crumbCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return { field: cached.field, crumb: cached.crumb };
    try {
      const res = await this.fetchFollowing(`${this.conn.url}/crumbIssuer/api/json`, {
        method: 'GET',
        headers: { Authorization: basicAuth(this.conn), Accept: 'application/json' },
      }, 5000);
      if (res.status === 404) {
        crumbCache.delete(key);
        return null;
      }
      if (res.status === 401 || res.status === 403) throw mapHttpError(res.status, res.text);
      if (res.status >= 400) throw mapHttpError(res.status, res.text);
      const json = parseJson<{ crumbRequestField?: string; crumb?: string }>(res.text, res.status);
      if (!json.crumbRequestField || !json.crumb) {
        throw new JenkinsApiError('JENKINS_HTTP', 'crumbIssuer 返回缺少 crumbRequestField/crumb', res.status, res.text);
      }
      crumbCache.set(key, { field: json.crumbRequestField, crumb: json.crumb, expiresAt: Date.now() + CRUMB_TTL_MS });
      return { field: json.crumbRequestField, crumb: json.crumb };
    } catch (e) {
      if (e instanceof JenkinsApiError && e.status === 404) return null;
      throw e;
    }
  }

  /** 底层请求；GET 默认重试 2 次（300ms / 900ms），写请求绝不自动重试。 */
  async request(path: string, opts: JenkinsRequestOptions = {}): Promise<JenkinsResponse> {
    if (!path.startsWith('/')) throw new JenkinsApiError('JENKINS_HTTP', `非法路径：${path}`);
    const method = opts.method ?? 'GET';
    // GET 保持 30s；写请求用设置页的 timeoutSec（30~3600s），避免固定 60s 与配置脱节。
    const writeTimeoutMs = Math.max(this.conn.timeoutSec || 60, 30) * 1000;
    const timeoutMs = opts.timeoutMs ?? (method === 'GET' ? 30_000 : writeTimeoutMs);
    const attempts = method === 'GET' && opts.retryGet !== false ? 3 : 1;
    const headers: Record<string, string> = {
      Authorization: basicAuth(this.conn),
      Accept: opts.accept ?? 'application/json',
    };
    if (opts.body) headers['Content-Type'] = opts.contentType ?? 'application/x-www-form-urlencoded';
    if (method !== 'GET') {
      const crumb = await this.getCrumb();
      if (crumb) headers[crumb.field] = crumb.crumb;
    }
    const cookie = this.cookieHeader();
    if (cookie) headers.Cookie = cookie;

    let lastError: JenkinsApiError | undefined;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const res = await this.fetchFollowing(`${this.conn.url}${path}`, { method, headers, body: opts.body ?? undefined }, timeoutMs);
        if (res.status === 403 && method !== 'GET') crumbCache.delete(cacheKey(this.conn));
        if (res.status >= 400) {
          const err = mapHttpError(res.status, res.text);
          // 仅 5xx / 网络错误可重试；4xx 立刻失败。
          if (res.status < 500) throw err;
          lastError = err;
        } else {
          const text = res.text.trim();
          const looksJson = text.startsWith('{') || text.startsWith('[');
          const json = res.text && (res.contentType.includes('json') || ((opts.accept ?? '').includes('json') && looksJson))
            ? parseJson<unknown>(res.text, res.status) : undefined;
          return { status: res.status, text: res.text, json, headers: res.headers };
        }
      } catch (e) {
        const err = e instanceof JenkinsApiError ? e : new JenkinsApiError('JENKINS_UNREACHABLE', (e as Error).message);
        if (err.status >= 300 && err.status < 400) lastError = err;
        else if (err.status >= 400 && err.status < 500) throw err;
        else lastError = err;
      }
      if (attempt < attempts - 1) await new Promise((r) => setTimeout(r, attempt === 0 ? 300 : 900));
    }
    throw lastError ?? new JenkinsApiError('JENKINS_UNREACHABLE', 'Jenkins 请求失败');
  }

  async getJson<T>(path: string): Promise<T> {
    const res = await this.request(path, { method: 'GET', accept: 'application/json' });
    return res.json as T;
  }

  async getText(path: string, timeoutMs = 30_000, accept = 'text/plain'): Promise<string> {
    return (await this.request(path, { method: 'GET', accept, timeoutMs })).text;
  }

  async postForm(path: string, params?: Record<string, string | undefined>): Promise<{ status: number; text: string }> {
    const body = params ? new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined) as [string, string][]) : undefined;
    return await this.request(path, { method: 'POST', body: body ?? null, contentType: 'application/x-www-form-urlencoded' });
  }

  async postXml(path: string, xml: string): Promise<{ status: number; text: string }> {
    return await this.request(path, { method: 'POST', body: xml, contentType: 'application/xml', accept: 'application/json' });
  }

  async getJob(jobName: string): Promise<{ name: string; url?: string; color?: string; buildable?: boolean }> {
    return await this.getJson(`${jobPath(jobName)}/api/json?tree=name,url,color,buildable`);
  }

  async jobExists(jobName: string): Promise<boolean> {
    try {
      await this.getJob(jobName);
      return true;
    } catch (e) {
      if (e instanceof JenkinsApiError && (e.code === 'JENKINS_RESOURCE_NOT_FOUND' || e.code === 'JENKINS_JOB_NOT_FOUND')) {
        return false;
      }
      throw e;
    }
  }

  async getJobConfig(jobName: string): Promise<string> {
    return await this.getText(`${jobPath(jobName)}/config.xml`, 30_000, 'application/xml');
  }

  async createItem(jobName: string, configXml: string): Promise<void> {
    await this.postXml(`/createItem?name=${encodeURIComponent(jobName)}`, configXml);
  }

  async updateJobConfig(jobName: string, configXml: string): Promise<void> {
    await this.postXml(`${jobPath(jobName)}/config.xml`, configXml);
  }

  async deleteJob(jobName: string): Promise<void> {
    try {
      await this.postForm(`${jobPath(jobName)}/doDelete`);
    } catch (e) {
      // doDelete 成功后会 302 到父级；若父级/Job 已不可见，最终 404 仍应视为删除成功。
      if (e instanceof JenkinsApiError && e.code === 'JENKINS_RESOURCE_NOT_FOUND') return;
      throw e;
    }
  }

  async buildWithParameters(jobName: string, params: Record<string, string | boolean>): Promise<{ queueUrl: string | null }> {
    const body = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    const res = await this.request(`${jobPath(jobName)}/buildWithParameters`, {
      method: 'POST', body, contentType: 'application/x-www-form-urlencoded', accept: 'text/plain',
    });
    // 真实 Jenkins 的队列地址在 Location 头；响应体为空时不能把空串当队列 URL。
    // 部分反向代理/旧版本会把 URL 放在 body，保留兜底兼容。
    const location = res.headers.get('location')?.trim() ?? '';
    return { queueUrl: location || res.text.trim() || null };
  }

  async getQueueItem(queueId: number | string): Promise<{ cancelled?: boolean; executable?: { number: number; url?: string } }> {
    return await this.getJson(`/queue/item/${encodeURIComponent(String(queueId))}/api/json`);
  }

  async cancelQueue(queueId: number | string): Promise<void> {
    await this.postForm(`/queue/cancelItem?id=${encodeURIComponent(String(queueId))}`);
  }

  async getBuild(jobName: string, buildNumber: number): Promise<Record<string, unknown>> {
    return await this.getJson(`${jobPath(jobName)}/${buildNumber}/api/json?tree=number,result,building,duration,timestamp,url,artifacts[fileName,relativePath],actions[queueId,causes[shortDescription]]`);
  }

  /** FR-8：Jenkins 构建产物清单；大小需另行 HEAD，先落相对路径供 UI 展示。 */
  async getBuildArtifacts(jobName: string, buildNumber: number): Promise<{ baseUrl: string; artifacts: Array<{ fileName: string; relativePath: string }> }> {
    const raw = await this.getJson<{ url?: string; artifacts?: Array<{ fileName?: string; relativePath?: string }> }>(
      `${jobPath(jobName)}/${buildNumber}/api/json?tree=url,artifacts[fileName,relativePath]`,
    );
    const artifacts = (raw?.artifacts ?? [])
      .map((a) => ({ fileName: String(a.fileName ?? '').trim(), relativePath: String(a.relativePath ?? '').trim() }))
      .filter((a) => a.fileName && a.relativePath);
    return { baseUrl: String(raw?.url ?? '').trim(), artifacts };
  }

  /** 产物大小：仅对同一 Jenkins 主机做 HEAD，失败返回 0（UI 显示未知），不伪造。 */
  async headArtifactSize(url: string): Promise<number> {
    if (!url.startsWith(this.conn.url)) return 0;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(url, {
        method: 'HEAD',
        headers: { Authorization: basicAuth(this.conn) },
        redirect: 'follow',
        signal: controller.signal,
      });
      if (res.status >= 300) return 0;
      const len = Number(res.headers.get('content-length'));
      return Number.isFinite(len) && len > 0 ? len : 0;
    } catch {
      return 0;
    } finally {
      clearTimeout(timer);
    }
  }

  async getBuildLog(jobName: string, buildNumber: number, start = 0): Promise<{ text: string; nextStart: number | null }> {
    const safeStart = Math.max(0, Math.floor(start));
    try {
      const res = await this.request(`${jobPath(jobName)}/${buildNumber}/logText/progressiveText?start=${safeStart}`, {
        method: 'GET', accept: 'text/plain',
      });
      const header = res.headers.get('x-text-size');
      const nextStart = header && /^\d+$/.test(header.trim()) ? Number(header.trim()) : null;
      return { text: res.text, nextStart };
    } catch (e) {
      // 老版本/代理未开放 progressiveText 时退回 consoleText；只接受 404 降级。
      if (!(e instanceof JenkinsApiError && e.status === 404)) throw e;
    }
    const res = await this.fetchFollowing(`${this.conn.url}${jobPath(jobName)}/${buildNumber}/consoleText`, {
      method: 'GET',
      headers: { Authorization: basicAuth(this.conn), Accept: 'text/plain', ...(this.cookieHeader() ? { Cookie: this.cookieHeader()! } : {}) },
    }, 30_000);
    if (res.status >= 400) throw mapHttpError(res.status, res.text);
    return { text: res.text, nextStart: null };
  }

  async stopBuild(jobName: string, buildNumber: number): Promise<void> {
    await this.postForm(`${jobPath(jobName)}/${buildNumber}/stop`);
  }

  async getWorkflowStages(jobName: string, buildNumber: number): Promise<unknown> {
    return await this.getJson(`${jobPath(jobName)}/${buildNumber}/wfapi/describe`);
  }

  /** T06692：wfapi 不可用时的第二来源（Blue Ocean nodes；无插件/未安装时由上层降级到日志）。 */
  async getBlueOceanStages(jobName: string, buildNumber: number): Promise<unknown[]> {
    const pipeline = jobName.split('/').filter(Boolean).map((s) => encodeURIComponent(s)).join('/');
    const raw = await this.getJson<{ nodes?: unknown[] }>(
      `/blue/rest/organizations/jenkins/pipelines/${pipeline}/runs/${buildNumber}/nodes/?limit=100`,
    );
    return Array.isArray(raw?.nodes) ? raw.nodes : [];
  }
}
