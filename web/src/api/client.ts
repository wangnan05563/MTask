/** 轻量 API 客户端：统一前缀 /api，错误统一抛出 */

/** Electron 壳（file:// 页面）走 api:// 自定义协议，由主进程转发到本地服务；浏览器访问用同源相对路径 */
/**
 * API 基础路径：从 document.baseURI 推导（页面地址 = index.html 落点）。
 * 为什么不能写死 '/api'：根绝对路径会绕过前缀型隧道路由——内网穿透 pathPrefix 模式
 * （如 Tailscale /mtask/）下页面在 /mtask/，'/api' 却打到 https://host/api，
 * 完全落在隧道挂载之外，数据面全断（内网穿透×移动端实测发现）。
 * baseURI 目录推导：根部署 '/?m=1' → '/api'（与旧行为一致）；前缀部署 '/mtask/?m=1' → '/mtask/api'。
 */
export const apiBase =
  typeof location !== 'undefined' && !/^https?:$/.test(location.protocol)
    ? 'api://mtask'
    : new URL('api', document.baseURI).toString();

// 访问令牌：启用内网穿透后，所有数据接口需携带 X-Access-Token。模块加载时从本地恢复，重启后仍生效
const TOKEN_KEY = 'mtask.accessToken';
let accessToken = (() => {
  try { return localStorage.getItem(TOKEN_KEY) ?? ''; } catch { return ''; }
})();

export function setAccessToken(token: string): void {
  accessToken = token;
  try { token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY); } catch { /* 忽略 */ }
}

/** 带 HTTP 状态的错误：T01115 合并预览需要识别 409 幂等命中并复用既有结果。 */
export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly hint: string;
  readonly code: string;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    const meta = body && typeof body === 'object' ? body as { hint?: unknown; code?: unknown } : {};
    this.hint = typeof meta.hint === 'string' ? meta.hint : '';
    this.code = typeof meta.code === 'string' ? meta.code : '';
  }
}

/** Jenkins 等模块的可执行错误提示：把后端 hint 一并展示，而不是只显示错误码文案。 */
export function formatApiError(error: unknown): string {
  if (error instanceof ApiError) {
    return error.hint ? `${error.message}（${error.hint}）` : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** 统一鉴权失败判定：不要依赖后端错误文案，服务端改文案不能把 401 当成可放行错误。 */
export function isAuthError(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${apiBase}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(accessToken ? { 'X-Access-Token': accessToken } : {}) },
    ...options,
  });
  if (res.status === 204) return undefined as T;
  // 任务页全局异常回归修复：成功响应如果是空体/截断体，res.json() 会 reject；此前 `.catch(() => ({}))`
  // 把解析失败静默当成 `{}` 返回，调用方随后在 `body.items.filter(...)` 处收到
  // "Cannot read properties of undefined (reading 'filter')" 的全局异步异常。
  // 这里对 2xx 的空响应/非法 JSON 直接抛错，让各调用方既有的 catch/错误态接管。
  const text = await res.text();
  let body: unknown = {};
  if (!text.trim()) {
    if (res.ok) throw new Error(`响应为空（HTTP ${res.status}）`);
  } else {
    try {
      body = JSON.parse(text) as unknown;
    } catch (e) {
      if (res.ok) {
        throw new Error(`响应不是合法 JSON（HTTP ${res.status}，${text.length} 字节）：${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  if (!res.ok) throw new ApiError((body as { error?: string }).error ?? `HTTP ${res.status}`, res.status, body);
  return body as T;
}

/** 从 Content-Disposition 提取 RFC 5987 的 UTF-8 文件名（filename*=UTF-8''… 格式） */
function filenameFromDisposition(cd: string): string {
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  return m ? decodeURIComponent(m[1]) : '';
}

/** 代理未透传 Content-Disposition 时按内容类型兜底扩展名，避免下载成 report.bin */
function extFromContentType(ct: string): string {
  if (ct.includes('spreadsheet')) return 'xlsx';
  if (ct.includes('wordprocessing')) return 'docx';
  if (ct.includes('presentation')) return 'pptx';
  if (ct.includes('pdf')) return 'pdf';
  return 'bin';
}

export const api = {
  /** T02201：可选 AbortSignal——取数容错层用它实现「短超时」，后端阻塞时不至于无限占着加载态 */
  get: <T>(path: string, signal?: AbortSignal) => request<T>(path, signal ? { signal } : {}),
  post: <T>(path: string, data?: unknown, signal?: AbortSignal) =>
    request<T>(path, { method: 'POST', body: data === undefined ? undefined : JSON.stringify(data), ...(signal ? { signal } : {}) }),
  /**
   * POST 已序列化 JSON（File/Blob 原样上传）：数据迁移导入 94MB 备份时跳过前端 JSON.stringify，
   * 避免大对象二次序列化把主线程冻结十几秒、并让进度态无法先绘制。
   */
  async postRaw<T>(path: string, body: BodyInit, contentType = 'application/json', signal?: AbortSignal): Promise<T> {
    const res = await fetch(`${apiBase}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': contentType, ...(accessToken ? { 'X-Access-Token': accessToken } : {}) },
      body,
      signal,
    });
    const resBody = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((resBody as { error?: string }).error ?? `HTTP ${res.status}`);
    return resBody as T;
  },
   patch: <T>(path: string, data?: unknown) =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(data ?? {}) }),
  put: <T>(path: string, data?: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(data ?? {}) }), // T00770：PRD 反向更新走全量覆盖 PUT
  del: <T>(path: string, data?: unknown) =>
    request<T>(path, { method: 'DELETE', body: data === undefined ? undefined : JSON.stringify(data) }),
  /** GET 二进制下载（xlsx 导出/模板等）：返回原始 ArrayBuffer，由调用方触发保存 */
  async getBinary(path: string): Promise<ArrayBuffer> {
    const res = await fetch(`${apiBase}${path}`, { headers: accessToken ? { 'X-Access-Token': accessToken } : {} });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
    }
    return res.arrayBuffer();
  },
  /**
   * T02043：GET 下载并带回响应头——给「文件名来自服务端、还要读自定义头做对账」的导出用
   * （`getBinary` 只给字节，Content-Disposition 与 `X-Estimate-Snapshot` 就丢了，
   * 前端只能再拼一套命名规则，形成 §6.1 反对的第二套口径）。
   */
  async getDownload(path: string): Promise<{ blob: Blob; filename: string; headers: Headers }> {
    const res = await fetch(`${apiBase}${path}`, { headers: accessToken ? { 'X-Access-Token': accessToken } : {} });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
    }
    const filename = filenameFromDisposition(res.headers.get('Content-Disposition') ?? '')
      || `export.${extFromContentType(res.headers.get('Content-Type') ?? '')}`;
    return { blob: await res.blob(), filename, headers: res.headers };
  },
  /** T01480：POST 下载——JSON 请求体换二进制文件（Content-Disposition 取文件名） */
  async postDownload(path: string, data: unknown): Promise<{ blob: Blob; filename: string }> {
    const res = await fetch(`${apiBase}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(accessToken ? { 'X-Access-Token': accessToken } : {}) },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
    }
    const cd = res.headers.get('Content-Disposition') ?? '';
    let filename = filenameFromDisposition(cd);
    if (!filename) filename = `export.${extFromContentType(res.headers.get('Content-Type') ?? '')}`;
    return { blob: await res.blob(), filename };
  },
  /**
   * POST 二进制上传（xlsx 导入等），Content-Type 固定 octet-stream 以跳过全局 JSON 解析。
   * `signal`（T03185 / UX-07②）：PRD 解析这类长耗时逐文件调用需要真正可中断——不接 signal 时
   * 「停止」只能清前端状态，请求仍会跑完并落结果，等于取消无效。
   */
  async postBinary<T>(path: string, data: ArrayBuffer, opts?: { signal?: AbortSignal }): Promise<T> {
    const res = await fetch(`${apiBase}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', ...(accessToken ? { 'X-Access-Token': accessToken } : {}) },
      body: data,
      signal: opts?.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
    return body as T;
  },
  /**
   * T00444：订阅后端数据变更 SSE 通知（/api/events）。token 经 query 传递
   * （EventSource 无法自定义请求头）；EventSource 原生断线重连。返回取消订阅函数。
   */
  openChangeStream(onChange: (kind: string) => void): () => void {
    const tokenQuery = accessToken ? `?token=${encodeURIComponent(accessToken)}` : '';
    const url = `${apiBase}/events${tokenQuery}`;
    const es = new EventSource(url);
    es.onmessage = (ev) => {
      try { onChange(String(JSON.parse(ev.data).kind ?? '')); } catch { onChange(''); }
    };
    return () => es.close();
  },
  /**
   * T06646（PRD §7.4 / FR-5）：订阅某 run 的 `/perf/run/stream` SSE。
   * SSE 事件是命名事件（perf.metric / perf.stage / ...），不能只靠 onmessage。
   * token 经 query 传递（EventSource 无法自定义请求头）；返回取消订阅函数。
   */
  openPerfStream(runId: string, handlers: PerfStreamHandlers): () => void {
    const tokenQuery = accessToken ? `&token=${encodeURIComponent(accessToken)}` : '';
    const url = `${apiBase}/perf/run/stream?runId=${encodeURIComponent(runId)}${tokenQuery}`;
    const es = new EventSource(url);
    const bind = (event: string, fn?: (payload: unknown) => void) => {
      if (!fn) return;
      es.addEventListener(event, (ev) => {
        try { fn(JSON.parse((ev as MessageEvent).data)); } catch { /* 坏帧忽略，不让整条流断掉 */ }
      });
    };
    bind('perf.metric', handlers.onMetric as ((payload: unknown) => void) | undefined);
    bind('perf.stage', handlers.onStage);
    bind('perf.log', handlers.onLog);
    bind('perf.done', handlers.onDone);
    bind('perf.aborted', handlers.onAborted);
    bind('perf.error', handlers.onError);
    bind('perf.report', handlers.onReport);
    es.onerror = () => handlers.onDisconnect?.();
    return () => es.close();
  },
  /**
   * T06857（P1）：订阅构建日志 SSE（jenkins.log / jenkins.log.end / jenkins.log.error）。
   * token 经 query 传递（EventSource 无法自定义请求头）；服务端终态会推 end 并断开。
   */
  openJenkinsLogStream(buildId: string, handlers: {
    onLog: (payload: {
      logTail: string; logStartLine?: number; logLineCount?: number; logRedactedCount?: number;
      redactedCount?: number; logStale?: boolean; status: string; updatedAt?: string;
    }) => void;
    onEnd?: (payload: { status: string }) => void;
    onError?: (payload: { error?: string; code?: string }) => void;
  }): () => void {
    const tokenQuery = accessToken ? `?token=${encodeURIComponent(accessToken)}` : '';
    const es = new EventSource(`${apiBase}/jenkins/builds/${encodeURIComponent(buildId)}/log/stream${tokenQuery}`);
    es.addEventListener('jenkins.log', (ev) => {
      try { handlers.onLog(JSON.parse((ev as MessageEvent).data)); } catch { /* 坏帧忽略，等下一条 */ }
    });
    if (handlers.onEnd) {
      es.addEventListener('jenkins.log.end', (ev) => {
        try { handlers.onEnd!(JSON.parse((ev as MessageEvent).data)); } catch { /* 坏帧忽略 */ }
        es.close(); // 服务端已结束，避免 EventSource 自动重连把终态构建再拉一遍
      });
    }
    if (handlers.onError) {
      es.addEventListener('jenkins.log.error', (ev) => {
        try { handlers.onError!(JSON.parse((ev as MessageEvent).data)); } catch { /* 坏帧忽略 */ }
        es.close();
      });
    }
    return () => es.close();
  },
  /** 生成类接口的二进制下载：POST 返回文件流，附带 Content-Disposition 文件名 */
  async download(path: string, data: unknown): Promise<{ blob: Blob; filename: string }> {
    const res = await fetch(`${apiBase}${path}`, {
      method: 'POST',
      // 与 request() 一致地附带访问令牌：启用内网穿透后 accessTokenGuard 校验 X-Access-Token，缺失会返回 401 报 unauthorized
      headers: { 'Content-Type': 'application/json', ...(accessToken ? { 'X-Access-Token': accessToken } : {}) },
      body: JSON.stringify(data ?? {}),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    let filename = filenameFromDisposition(res.headers.get('Content-Disposition') ?? '');
    if (!filename) filename = `report.${extFromContentType(res.headers.get('Content-Type') ?? '')}`;
    return { blob, filename };
  },
};

export interface Project {
  id: string;
  name: string;
  description: string;
  sort_weight: number;
  /** T00655：创建时间（项目排序「创建时间」维度用） */
  created_at?: string;
  /** T00496：每项目待办/未验证计数（徽标展示） */
  todo_count?: number;
  /** T00922：每项目已完成计数（看板/列表统计首屏即显示全量，无需加载更多后才能看到准确值） */
  done_count?: number;
  unverified_count?: number;
  /** T00505：计划任务统计（计划菜单下拉徽标） */
  plan_done?: number;
  plan_doing?: number;
  plan_open?: number;
  /** T00771：项目工作空间根路径（空=未绑定；任务菜单工作空间下拉条 / AI 上下文消费） */
  workspace_path?: string;
  /** T03209（PM-101）：项目级 WIP 软上限（默认 10，1~50），仅提示不阻断 */
  wip_limit?: number;
  /** T03268（PRD 4.2 时区）：项目时区（IANA 名，空串＝跟随系统时区） */
  timezone?: string;
  /** T04133（PRD MEM-101③）：产品标签（后端归一化，''＝未绑定产品）——产品维度记忆的唯一隔离边界 */
  product_key?: string;
  /** T09225：项目类型（standard 普通 / maintenance 质保运维） */
  project_type?: 'standard' | 'maintenance';
}

/** T08751：记录附件元信息（提示词 / 通用需求共用的图片元数据，不含二进制） */
export interface EntityImage {
  id: string;
  mime_type: string;
  size: number;
  created_at: string;
  owner_type?: 'prompt' | 'req';
  owner_id?: string;
}

export interface TaskImage extends EntityImage {
  task_id: string;
}

/** T06642（PRD §7.2）：GET /perf/env 的环境探测回包（与 server PerfEnvView 同构） */
export interface PerfExecProbe {
  available: boolean;
  path: string;
  version: string;
  hint: string;
}

export interface PerfJmxStage {
  name: string;
  jmx: string;
  /** T06656：phases[].node_code；null=不联动测试节点。 */
  nodeCode: string | null;
  threads: number;
  durationSec: number;
  threadsOverride: number | null;
  durationOverride: number | null;
  enabled: boolean;
}

export interface PerfJmxFile {
  path: string;
  scenario: string;
  /** 该脚本首个显式 node_code。 */
  nodeCode: string | null;
  samplers: number;
  assertions: number;
  sha256: string;
  size: number;
  mtime: string;
  threads: number;
  durationSec: number;
  stages: PerfJmxStage[];
  phaseName: string;
}

export interface PerfEnvView {
  ok: boolean;
  java: PerfExecProbe;
  jmeter: PerfExecProbe;
  python: PerfExecProbe;
  mode: 'jmeter' | 'python_replay' | null;
  modeSetting: 'auto' | 'jmeter' | 'python_replay';
  sandbox: { enabled: boolean; port: number; cwd: string };
  jmx: PerfJmxFile[];
  jmxCount: number;
  limits: { maxThreads: number; maxDurationSec: number; keepCount: number };
  busyBy: 'sonar' | 'perf' | null;
  reasons: string[];
}

/** T06646（PRD §6.5 FR-5）：`perf.metric` 聚合帧；服务端每 1s 推一次，5s 滑窗。 */
export interface PerfMetricFrame {
  t: number;
  tps: number;
  avgMs: number;
  p95Ms: number;
  httpErrPct: number;
  active: number;
  samples: number;
  totalSamples: number;
  runId?: string;
  feature?: string;
}

export interface PerfStreamHandlers {
  onMetric?: (frame: PerfMetricFrame) => void;
  onStage?: (payload: unknown) => void;
  onLog?: (payload: unknown) => void;
  onDone?: (payload: unknown) => void;
  onAborted?: (payload: unknown) => void;
  onError?: (payload: unknown) => void;
  onReport?: (payload: unknown) => void;
  onDisconnect?: () => void;
}

/** T06643：POST /perf/jmx/selftest 的阶段②自检结果（失败码用于展示）。 */
export interface PerfJmxSelftestResult {
  ok: boolean;
  mode: 'jmeter' | 'python_replay' | null;
  jmxPath: string;
  sha256: string;
  samplers: number;
  assertions: number;
  unsupported: Array<{ kind: string; name: string }>;
  code: string;
  message: string;
  hint: string;
}

/** T06644：GET /perf/config 的只读默认值（卡片只展示，不提供编辑）。 */
export interface PerfConfigView {
  projectId: string;
  path: string;
  exists: boolean;
  gate: { defectPct: number; p95Ms: number };
  gateSource: 'config' | 'default';
  minOutputLines: number;
  profiles: Array<{ name: string; threads: number; rampSec: number; durationSec: number }>;
  profileSource: 'config' | 'default';
  defaultProfile: string;
}

/** T06644：门禁结论（报告结论区顶部与卡片徽标共用）。 */
export interface PerfGateResult {
  status: 'passed' | 'blocked' | 'not_gated';
  passed: boolean;
  blocked: boolean;
  allowSuccessWriteback: boolean;
  summary: string;
  exceeded: Array<{ key: 'defectPct' | 'p95Ms'; label: string; actual: number; limit: number; unit: '%' | 'ms' }>;
}

/** T06645：POST /perf/run 的 dryRun 回执（只校验 + 写审计，不落 run）。 */
export interface PerfRunPreview {
  dryRun: true;
  auditRequired: boolean;
  auditWritten: boolean;
  isWrite: boolean;
  targetBaseUrl: string;
  sandbox: { enabled: boolean; port: number; cwd: string };
  jmx: { path: string; sha256: string };
  mode: 'jmeter' | 'python_replay';
}

/** T06647（PRD §6.6 / AC-23）：`GET /perf/run/:id` 的结果四块视图。 */
export interface PerfReportEndpoint {
  label: string;
  method: string;
  path: string;
  group: string;
  samples: number;
  errHttp: number;
  errAssert: number;
  errDefect: number;
  errRateHttp: number;
  errRateAssert: number;
  errRateDefect: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  avgMs: number;
  codes: Record<string, number>;
}

export interface PerfFailureView {
  code: string;
  title: string;
  message: string;
  hint: string;
  action: string;
  stage: string;
  severity: 'error' | 'warn';
}

/** T06651（FR-4.4 / FR-4.5）：进行中 run 与中止回执。 */
export interface PerfRunningRunView {
  runId: string;
  projectId: string;
  status: string;
  stage: string;
  stageIdx: number;
  sandboxStarted: boolean;
  sandboxPort: number | null;
  abortRequestedAt: string | null;
}

export interface PerfStopReceipt {
  runId: string;
  requested: boolean;
  alreadyFinished: boolean;
  status: string;
  stage: string;
  sandboxStarted: boolean;
  sandboxPort: number | null;
  abortRequestedAt: string | null;
  message: string;
}

export interface PerfAbortView {
  requestedAt: string | null;
  confirmedAt: string | null;
  sandboxStarted: boolean;
  processReclaimed: boolean;
  processPids: number[];
}

export interface PerfRunResultView {
  run: {
    id: string; scenario: string; mode: string; nodeCode: string | null; targetBaseUrl: string; jmxPath: string; jmxSha256: string;
    threads: number; rampSec: number; durationSec: number; status: string;
    startedAt: string | null; finishedAt: string | null; createdAt: string;
    reportPath: string | null; samplePath: string | null; baselineRunId: string | null; comparable: boolean | null;
    gateResult: string;
  };
  failure: PerfFailureView | null;
  abort: PerfAbortView;
  gate: PerfGateResult;
  overview: {
    samples: number; errRateAssertPct: number; errRateHttpPct: number; errRateDefectPct: number; rateLimitPct: number;
    p50Ms: number; p95Ms: number; p99Ms: number; avgMs: number; tpsAvg: number;
  };
  groups: Array<{ name: string; endpoints: PerfReportEndpoint[]; defaultOpen: boolean }>;
  endpoints: PerfReportEndpoint[];
  keyEndpoints: PerfReportEndpoint[];
  keyEndpointsSource: 'config' | 'fallback';
  resource: {
    available: boolean; rssMb: number | null; privateMb: number | null; cpuPct: number | null;
    samples: number; maxRssMb: number | null; warn: boolean; message: string;
    /** T06858：CSV 时序（最多 240 点），用于结果页资源曲线。 */
    series: Array<{ t: number; rssMb: number | null; privateMb: number | null; cpuPct: number | null }>;
  };
  baseline: null | {
    runId: string; comparable: boolean; missingInCurrent: string[]; missingInBaseline: string[]; note: string;
    rows: Array<{ key: string; label: string; unit: '%' | 'ms' | 'req/s'; baseline: number; current: number; changePct: number | null }>;
  };
  conclusion: {
    mode: string; modeLabel: string; nodeCode: string | null; jmxSha256: string; configHash: string;
    samplePath: string | null; reportPath: string | null; reportRelativePath: string | null;
    diskWarning: string; baselineNote: string;
    downloadAllowed: boolean; downloadBlockedReason: string;
  };
}

/** T06648（PRD §6.6 FR-6.7 / AC-24）：GET /perf/runs 的历史行；只读，不重跑。 */
export interface PerfHistoryItem {
  id: string;
  scenario: string;
  mode: string;
  threads: number;
  rampSec: number;
  durationSec: number;
  status: string;
  stage: string;
  gateResult: string;
  createdAt: string;
  finishedAt: string | null;
  reportPath: string | null;
  reportRelativePath: string | null;
}

export interface PerfHistoryView {
  projectId: string;
  limit: number;
  keepCount: number;
  total: number;
  runs: PerfHistoryItem[];
}

/** T06649（PRD §5.4 FR-1.7 / AC-29）：GET/PUT /settings/perf 的环境类配置视图。 */
export interface PerfEnvSettings {
  jmeterPath: string;
  javaHome: string;
  defaultMode: 'auto' | 'jmeter' | 'python_replay';
  sandboxEnabled: boolean;
  sandboxPort: number;
  sandboxCwd: string;
  defaultProfile: string;
  configPath: string;
}

export interface PerfSettingsView {
  settings: PerfEnvSettings;
  source: {
    explicit: Record<keyof PerfEnvSettings, boolean>;
    config: { path: string; exists: boolean; readonly: true; source: 'app_settings' | 'project' | 'default' };
  };
  readonlyConfig: { note: string };
  configSummary?: { path: string; exists: boolean; bytes: number; sha256Prefix: string };
}

/** 图片直链（<img src> 直接用；Electron 壳内由 api:// 协议转发到本地服务） */
// T00580：<img src> 无法自定义请求头，携带 ?token= 通过服务端图片路径的 query 授权
// （accessToken 为空即纯本地模式，服务端 guard 整体放行，拼空串不影响）
// T08751：thumb=1 请求记录附件缩略图；无缩略图（旧数据/任务截图）由服务端回退原图
export const imageUrl = (id: string, opts: { thumb?: boolean } = {}) => {
  const params = new URLSearchParams();
  if (opts.thumb) params.set('thumb', '1');
  if (accessToken) params.set('token', accessToken);
  const qs = params.toString();
  return `${apiBase}/images/${id}${qs ? `?${qs}` : ''}`;
};

/** 取图片 blob（复制到剪贴板用）。经 api:// 代理返回，代理已加 CORS 头，渲染进程可跨源读取 */
export async function fetchImage(id: string): Promise<Blob> {
  const res = await fetch(imageUrl(id));
  if (!res.ok) throw new Error(`图片加载失败 HTTP ${res.status}`);
  return res.blob();
}

/** 取图片 dataURL（富文本复制时内嵌到 HTML 用） */
export async function imageDataURL(id: string): Promise<string> {
  const blob = await fetchImage(id);
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
    r.onerror = () => reject(new Error("图片转 dataURL 失败"));
    r.readAsDataURL(blob);
  });
}

export interface Task {
  id: string;
  /** 任务编号：全局唯一（T+5位数字），供 AI Agent 通过 MCP 按编号定位 */
  task_no: string | null;
  project_id: string;
  /** T09225：所属项目类型（maintenance=质保运维，结果须含三要素） */
  project_type?: 'standard' | 'maintenance';
  /** T09225：质保项目任务必填结果章节标题 */
  required_result_sections?: string[];
  title: string;
  description: string;
  priority: string;
  status: 'todo' | 'done';
  /** 已完成任务的验证状态：true=已验证，false=未验证 */
  verified: boolean;
  archived: boolean;
  archived_at: string | null;
  ai_summary: string | null;
  /** T02164：AI 摘要生成时刻（ISO）——摘要视图强制标注「更新时间」并据此判断时效性 */
  ai_summary_at?: string | null;
  /** 处理结果：AI 分析结论（根因/解决方案）等，可查看/编辑 */
  handle_result: string | null;
  /** T00566：AI 处理状态动画（'' 已读/无 | running 运行中 | failed 运行失败 | unread 未读） */
  ai_state: string;
  /** T01057-FR1.2：失败重试次数（手动重试 +1；历史在 handle_result 追加段） */
  retry_count?: number;
  /** T00577：派生单溯源——原任务编号（如 T00422） */
  derived_from: string | null;
  /** T02949：派生单裁决状态（'' 无 | '待裁决' | '已裁决'）——独立列，不占用 status 的待办/完成语义 */
  ruling_state?: string;
  /** T02949：裁决内容（预设选项值或自定义文本） */
  ruling_result?: string;
  /** T02949：裁决/标记时刻（ISO） */
  ruling_at?: string | null;
  /** T00589：历史资产时间（非空即已沉淀至历史资产，与归档独立） */
  history_at?: string | null;
  /** T00719：搁置标记——true 时任务从待办/已完成列表与 MCP 查询隔离，仅出现在搁置列表 */
  shelved?: boolean;
  /** T00462/T00451：项目计划联动任务——值为来源计划标题（区分徽标+反向引用） */
  fromPlanTitle?: string;
  /** T01037：来源计划类型——milestone=里程碑联动任务（徽标显示「里程碑」），其余显示「计划」 */
  fromPlanKind?: string;
  /** T06478：任务标签（task_tags；列表接口加性返回，空数组=无标签） */
  tags?: string[];
  /** T02196：来源计划行 id——点击「计划/里程碑」徽标时据此在计划 WBS 视图定位该节点 */
  fromPlanId?: string;
  /** T03229（PM-202②）：在途阻塞方摘要——列表/看板「阻塞 N」徽标据此显示，tooltip 点名是谁挡的。
   *  仅列表类读法带出（单条详情改读 `/tasks/:id/blocked-by`），故为可选。 */
  blocked_by?: Array<{ id: string; task_no: string | null; title: string }>;
  /** T03231（PM-203②）：项目自定义字段的值——仅非空项；`display` 已是给人看的文本（单选项回 label） */
  field_values?: TaskFieldValue[];
  /** T06302（REQ-009）：任务到期日（YYYY-MM-DD，纯日期；null=未排期）——日历视图据此排布与拖拽改期 */
  due_date: string | null;
  /** T00446：手动排序权重（拖拽排序结果；manual 排序模式生效） */
  user_sort: number | null;
  /** 置顶：true=固定到列表顶部 */
  pinned: boolean;
  /** 所属任务分类 id；null 表示未分类 */
  category_id: string | null;
  /** T00450：父任务 id（epic→task 两级层级） */
  parent_id: string | null;
  /** T01115：AI 合并产物引用；非空表示已被合并，活跃列表默认隐藏 */
  merged_into?: string | null;
  /** T00490：记录字体颜色（Excel 风格颜色按钮），空串=默认色 */
  color?: string;
  /** 八期 §3.1.6：`GET /tasks` 内联的本任务**最新一条**关联提交（无关联为空数组；裸数组契约不变） */
  gitLinks?: GitInlineLink[];
  /** 八期 §3.1.1：关联总数——列表「+N」角标据此显示（N = gitLinkCount − 1） */
  gitLinkCount?: number;
  /** T06247：最近一次派发时间/结果（详情页「最近派发」与自动闸门回显） */
  dispatch_last_at?: string | null;
  dispatch_last_state?: string;
  /** T06244：任务级自动派发闸门（null/未返回=跟随全局，0=禁止，1=允许） */
  dispatch_auto?: number | null;
  created_at: string;
  updated_at: string;
  images: TaskImage[];
}

/* ---------- T06296（REQ-003 / PRD §A3）：全局搜索 ---------- */

export type SearchHitType = 'task' | 'run' | 'prd';
export type SearchHitSource = 'task' | 'agent_run' | 'exec_session' | 'test_run' | 'test_scenario' | 'test_report' | 'test_node' | 'prd_doc';
export type SearchMatch = 'exact' | 'prefix' | 'contains' | 'recent';

export interface SearchHit {
  type: SearchHitType;
  id: string;
  title: string;
  subtitle: string;
  snippet: string;
  status: string;
  taskId: string | null;
  taskNo: string | null;
  projectId: string | null;
  projectName: string;
  updatedAt: string | null;
  source: SearchHitSource;
  testType?: 'ui' | 'performance' | null;
  runId?: string | null;
  scenarioId?: string | null;
  reportId?: string | null;
  mapId?: string | null;
  /** PRD 文档命中的深链字段（source=prd_doc） */
  docId?: string | null;
  docKind?: string | null;
  match: SearchMatch;
  score: number;
}

export interface SearchGroup {
  type: SearchHitType;
  label: string;
  total: number;
  items: SearchHit[];
}

export interface SearchOutOfSight {
  total: number;
  archived: number;
  history: number;
  shelved: number;
}

export interface SearchResponse {
  query: string;
  normalizedQuery: string;
  groups: SearchGroup[];
  total: number;
  limit: number;
  elapsedMs: number;
  degraded: boolean;
  hint: string;
  zeroResult: boolean;
  suggestions: string[];
  outOfSight: SearchOutOfSight;
}

/* ---------- 八期（§3.1/§3.2）任务 ↔ Git 提交：客户端类型，字段名与服务端下发一致 ---------- */

/** 关联来源（开放枚举，`ci` 预留给未来 CI 回写） */
export type GitLinkSource = 'agent' | 'manual' | 'ci';

export interface GitInlineLink {
  sha: string;
  shortSha: string;
  source: GitLinkSource;
  createdAt: string;
  /** T04576：关联来自工作空间目录内的哪个仓库（空/缺省 = 项目根仓库） */
  repoSub?: string;
}

/** 外链信息：`commitBase` 由服务端算好（凭据已剥离），前端只拼 SHA */
export interface GitRemoteInfo {
  url: string;
  display: string;
  platform: string | null;
  commitBase: string | null;
  noRemote: boolean;
}

export interface GitDegraded {
  kind: string;
  message: string;
}

/** 提交摘要（列表批量解析 + 抽屉首屏共用） */
export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  subject: string;
  refs: string[];
  parents: string[];
}

/** 抽屉提交卡（§3.2.1 五层结构的原料） */
export interface GitCommitCard extends GitCommitSummary {
  source: GitLinkSource;
  linkedAt: string;
  /** T04576：该关联来自工作空间目录内的哪个仓库（空 = 项目根仓库） */
  repoSub?: string;
  stats: { files: number; additions: number | null; deletions: number | null };
  isInitial: boolean;
  /** 提交时刻晚于任务 updated_at（§3.2.2，仅提示不改状态） */
  laterThanTask: boolean;
  workspaceDrift: boolean;
  commitUrl?: string;
}

export interface GitTaskView {
  commits: GitCommitCard[];
  missing: string[];
  degraded?: GitDegraded;
  remote?: GitRemoteInfo;
}

/** 变更文件清单行：`status` 为 `A|M|D|R` 等 git name-status 字母 */
export interface GitCommitFile {
  path: string;
  oldPath?: string;
  status: string;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

export interface GitFilesResult {
  files: GitCommitFile[];
  truncated?: boolean;
  missing?: string[];
  degraded?: GitDegraded;
  diffs?: Record<string, { hunks: GitDiffHunk[]; truncated: boolean }>;
}

/** unified diff 的一个 hunk（行首保留 diff 前缀）；与 `utils/lectureDiff.LectureDiffHunk` 同形，
 *  在此重述是为了让 api/client 保持零依赖的叶子模块（结构化类型可直接传给 hunkToRows） */
export interface GitDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

/** `POST /git/commit-summaries` 的分组回执（同「workspace + 仓库」一组，页内零逐行请求） */
export interface GitSummaryGroup {
  workspacePath: string;
  /** T04576：该组来自工作空间目录内的哪个仓库（空串 = 项目根仓库） */
  repoSub?: string;
  available: boolean;
  kind?: string;
  message?: string;
  commits: GitCommitSummary[];
  missing: string[];
  truncated: boolean;
  remote?: GitRemoteInfo;
}

export interface TaskCategory {
  id: string;
  name: string;
  sort_weight: number;
  created_at: string;
  updated_at: string;
}

/** T03231（PM-203）：项目级自定义字段——与服务端 `ProjectFieldView` 同形（snake_case 直通） */
export type CustomFieldType = 'text' | 'number' | 'date' | 'select';

export interface CustomFieldOption {
  id: string;
  label: string;
  /** 已被引用的选项只能停用（仍按 label 展示历史值），不进填写候选 */
  archived: boolean;
  /** 当前仍指向该选项的任务值行数；>0 时禁止硬删 */
  usage_count: number;
}

export interface CustomField {
  id: string;
  project_id: string;
  name: string;
  type: CustomFieldType;
  options: CustomFieldOption[];
  sort_weight: number;
  archived: boolean;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  /** 当前仍指向该字段的任务值行数；用于展示引用量并禁止改类型 */
  usage_count: number;
}

export interface TaskFieldValue {
  field_id: string;
  name: string;
  type: CustomFieldType;
  value: string;
  display: string;
}

/** 抽屉「自定义字段」页的取数形状：可编辑字段 + 当前值（值只含未归档字段） */
export interface TaskFieldValuesPayload {
  fields: CustomField[];
  values: Record<string, string>;
}

/**
 * T02208：服务端本地配置体检回传的问题项（与 server/src/adapters/configCheck.ts 同形状）。
 * `fixed` 存在即表示可一键规范化（非 ASCII / 形近字符已换成 ASCII 等价物）。
 */
export interface ConfigIssue {
  field: 'apiKey' | 'endpoint' | 'model';
  message: string;
  fixed?: string;
}

export interface AITool {
  id: string;
  name: string;
  type: string;
  purpose: string;
  endpoint: string;
  model: string | null;
  /** 模型配置说明 */
  model_notes: string;
  temperature: number;
  max_tokens: number;
  timeout_ms: number;
  enabled: boolean;
  isDefaultOrganize: boolean;
  isDefaultDevelop: boolean;
  /** 置顶：true=固定到列表顶部 */
  pinned: boolean;
  /** 备注 */
  remark: string;
  /** 厂商官方控制台页面 URL */
  console_url: string | null;
  /** T05784：厂商业务属性（国内直连/国际直连/聚合路由/本地部署），与 type（适配器协议）分离 */
  provider_type: string;
  hasApiKey: boolean;
  apiKeyMasked: string | null;
}

/**
 * T05784：后端厂商预制目录条目。
 * 前端只消费该接口，不在页面里硬编码厂商名/Base URL/图标。
 */
export interface AIProviderPreset {
  id: string;
  provider_name: string;
  provider_type: string;
  adapter_type: string;
  base_url: string;
  console_url: string;
  icon_url: string;
  default_model: string;
  docs_url: string;
  description: string;
}

/** T06076：服务端回执质量提示 */
export interface ReceiptWarning {
  code: 'stale' | 'no_source' | 'placeholder' | 'format';
  label: string;
  detail: string;
  blocking: boolean;
}

export interface QueueJob {
  id: string;
  queue_id: string;
  task_id: string;
  tool_id: string;
  order_index: number;
  status: string;
  request_payload: string | null;
  response_payload: string | null;
  error: string | null;
  /** 进入发送态的时刻（耗时统计起点） */
  sent_at?: string | null;
  /** 收口时刻（success/failed/timeout 才有） */
  finished_at?: string | null;
  /** 异步受理标识（CodeBuddy 网关 / CLI / 中继类工具） */
  ticket?: string | null;
  /** 异步提交时刻（超时判定基准） */
  submitted_at?: string | null;
  /** T06076：回执已采纳（写入任务处理结果）的时刻；空 = 未采纳 */
  adopted_at?: string | null;
  /** T06076：回执质量提示（服务端随队列详情下发） */
  quality_warnings?: ReceiptWarning[];
  /** 队列详情接口 JOIN 附带（可能为 null：任务/工具已被删除） */
  task_title?: string | null;
  task_no?: string | null;
  task_priority?: string | null;
  task_status?: string | null;
  task_project_id?: string | null;
  task_project_name?: string | null;
  tool_name?: string | null;
  /** T06837：工具类型（用于区分同步 HTTP / CLI 长任务） */
  tool_type?: string | null;
  /** T06837：服务端折算后的有效超时（发送阶段判定阈值） */
  tool_timeout_ms?: number | null;
  /** T06837：服务端阶段（connecting=发送中无 ticket；waiting=已受理有 ticket） */
  sending_phase?: 'queued' | 'connecting' | 'waiting' | 'done';
}

/** GET /queues/summary：每个队列的消费汇总（列表进度条数据源） */
export interface QueueJobSummary {
  id: string;
  job_total: number;
  job_success: number;
  job_failed: number;
  job_timeout: number;
  job_pending: number;
  job_unadopted: number;
  last_activity_at: string | null;
}

export interface Queue {
  id: string;
  name: string;
  date: string;
  status: string;
  created_at: string;
  /** T01434：队列级暂停——true 时发送/提交被拒绝 */
  paused?: number;
  /** T06245：manual=人工编排队列；dispatch/relay=内部派发队列（只在派发记录中展示） */
  kind?: 'manual' | 'dispatch' | 'relay';
  jobs?: QueueJob[];
}

/* ---------- T06247/T06261：派发菜单、策略与审计 ---------- */

export type DispatchChannel = 'auto' | 'b0' | 'c' | 'a' | 'd';
export type DispatchState = 'running' | 'done' | 'ready' | 'manual' | 'failed';

export interface DispatchAttemptView {
  channel: 'B0' | 'C' | 'A' | 'D';
  ok: boolean;
  state: DispatchState;
  detail: string;
  queueId?: string;
  jobId?: string;
  ticket?: string;
  code?: string;
  attemptId?: string;
}

export interface DispatchResultView {
  ok: boolean;
  taskNo: string;
  state: DispatchState;
  channel: 'B0' | 'C' | 'A' | 'D';
  attempts: DispatchAttemptView[];
  fallbackReason?: string;
  detail: string;
  code?: string;
  attemptId?: string;
}

export interface DispatchAttemptRow {
  id: string;
  task_id: string;
  task_no: string | null;
  channel: 'B0' | 'C' | 'A' | 'D' | string;
  state: DispatchState | string;
  queue_id: string | null;
  job_id: string | null;
  ticket: string | null;
  fallback_reason: string;
  detail: string;
  actor: 'manual' | 'auto' | 'api' | string;
  idempotency_key: string;
  created_at: string;
}

export interface DispatchCandidateView {
  id: string;
  task_no: string | null;
  title: string;
  project_id: string;
  project_name: string;
  priority: string;
  created_at: string;
  dispatch_auto: number | null;
  dispatch_last_at: string | null;
  dispatch_last_state: string;
  monitor_preferred_platform: string | null;
  cooldown_remaining_ms: number;
  failed_attempts: number;
  eligible: boolean;
  skip_reason: string;
}

/** FR-1.5：队列页「待派发」任务选择器条目（不受自动策略范围/冷却限制）。 */
export interface DispatchPendingItem {
  id: string;
  task_no: string | null;
  title: string;
  project_id: string;
  project_name: string;
  priority: string;
  created_at: string;
  ai_state: string;
  dispatch_auto: number | null;
  dispatch_last_at: string | null;
  dispatch_last_state: string;
  /** true=已在人工队列中排队/执行，选择器禁选防重复 */
  queued: boolean;
}

export interface DispatchConfigView {
  autoEnabled: boolean;
  defaultChannel: 'auto' | 'b0' | 'c';
  b0ToolId: string;
  cToolId: string;
  scopeProjectIds: string[];
  trigger: 'ready' | 'interval';
  intervalMs: number;
  cooldownMs: number;
  maxPerTick: number;
  maxAttempts: number;
  allowFallbackA: boolean;
  allowAutoD: false;
  retentionDays: number;
  updatedAt: string;
  b0: {
    configured: boolean;
    toolId: string | null;
    toolName: string | null;
    endpoint: string;
    reason: string | null;
  };
  c: {
    configured: boolean;
    toolId: string | null;
    toolName: string | null;
    reason: string | null;
  };
  runnable: boolean;
  blockedReason: string;
}

export interface DispatchRuntimeView {
  running: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  intervalMs: number;
  candidates: number;
  eligibleCandidates: number;
  today: { success: number; failed: number; skipped: number };
  lastResult?: {
    ran: boolean;
    reason: string;
    candidateCount: number;
    dispatched: number;
    success: number;
    failed: number;
    skipped: number;
    durationMs: number;
    finishedAt: string;
    results: Array<{ taskNo: string; ok: boolean; state: string; channel: string; detail: string; code?: string }>;
  } | null;
}

export interface DispatchAutoStatus extends DispatchRuntimeView {
  enabled: boolean;
  defaultChannel: 'auto' | 'b0' | 'c';
  b0ToolId: string;
  cToolId: string;
  scopeProjectIds: string[];
  trigger: 'ready' | 'interval';
  cooldownMs: number;
  maxPerTick: number;
  maxAttempts: number;
  allowFallbackA: boolean;
  allowAutoD: false;
  retentionDays: number;
  runnable?: boolean;
  blockedReason?: string;
}

export interface DispatchStatusView {
  defaultChannel: DispatchChannel;
  order: string[];
  b0: { configured: boolean; toolId: string | null; toolName: string | null; endpoint: string; reason: string | null };
  c: { configured: boolean; toolId: string | null; toolName: string | null; reason: string | null };
  a: { supervisorEnabled: boolean; readyTasks: number; note: string };
  d: { manualOnly: boolean; failedTasks: number; platform: string };
  auto: DispatchAutoStatus;
}

/** T01271-FR1.4：执行会话关联任务摘要 */
export interface ExecSessionTaskBrief {
  id: string;
  task_no: string | null;
  title: string;
  /** 重派按钮前置判定：仅 todo 且未归档可重派；旧版服务端未返回时按未知处理 */
  status?: string;
  archived?: number;
  /** T04065：所属项目（多项目并行时用于识别归属） */
  project_id: string;
  project_name: string | null;
}

/** T01271-FR1.4：外部平台执行会话（「执行会话」面板数据源） */
export interface ExecSession {
  id: string;
  platform: string;
  session_id: string | null;
  task_ids: string;
  /** active 存活 | stalled 停滞 | done 完成 | failed | aborted */
  status: string;
  progress: number;
  /** T06056：1=平台显式上报过进度；0/缺省=未上报（卡片显示「待上报」而不是伪造 0%） */
  progress_reported?: number;
  phase: string;
  last_heartbeat: string;
  started_at: string;
  finished_at: string | null;
  tasks: ExecSessionTaskBrief[];
}

/** T06298（REQ-036 / PRD §B6）：单 Run 追踪详情的只读契约，对应 GET /runs/:id。 */
export type RunTraceStatus = 'queued' | 'running' | 'paused' | 'awaiting_approval' | 'succeeded' | 'failed' | 'cancelled';
export type RunTraceStepType = 'prompt' | 'tool' | 'observation' | 'decision' | 'artifact' | 'approval';
export type RunTraceStepStatus = 'pending' | 'running' | 'awaiting_approval' | 'succeeded' | 'failed' | 'skipped';
export type RunTraceRisk = 'R0' | 'R1' | 'R2' | 'R3';

export interface RunTraceStep {
  id: string;
  seq: number;
  type: RunTraceStepType;
  status: RunTraceStepStatus;
  input: string;
  output: string;
  durationMs: number;
  cost: number;
  riskLevel: RunTraceRisk;
  createdAt: string;
  updatedAt: string;
  /** 旧执行会话合成步骤：UI 明确提示，不能当作原始 RunStep */
  synthetic: boolean;
}

export interface RunCostSlice {
  key: string;
  label: string;
  cost: number;
  pct: number;
}

export interface RunApprovalInfo {
  status: 'none' | 'pending' | 'approved' | 'rejected' | 'skipped';
  label: string;
  stepId: string | null;
  updatedAt: string | null;
}

export type RunRiskLevel = 'R0' | 'R1' | 'R2' | 'R3';
export type RunRiskDecision = 'allow' | 'ask' | 'block';
export type RunApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';

/** T06300（REQ-007）：审批弹窗消费的审批实体；字段与 /api/run-risk/approvals 同形。 */
export interface RunRiskApproval {
  id: string;
  runId: string;
  stepId: string | null;
  approvalStepId: string | null;
  projectId: string;
  riskLevel: RunRiskLevel;
  action: string;
  impact: string;
  diff: string;
  preview: string;
  requester: string;
  status: RunApprovalStatus;
  reason: string;
  decidedBy: string;
  decidedAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface RunRiskPolicy {
  projectId: string;
  levels: Record<RunRiskLevel, RunRiskDecision>;
  source: 'default' | 'project';
  updatedBy: string;
  updatedAt: string | null;
}

export interface RunRiskAuditEvent {
  id: string;
  runId: string;
  stepId: string;
  approvalId: string;
  projectId: string;
  eventType: 'allowed' | 'approval_requested' | 'approved' | 'rejected' | 'expired' | 'blocked' | 'policy_changed' | 'override';
  riskLevel: RunRiskLevel | '';
  action: string;
  actor: string;
  reason: string;
  detail: string;
  createdAt: string;
}


export interface RunTrace {
  id: string;
  taskId: string;
  taskNo: string | null;
  taskTitle: string | null;
  projectId: string;
  projectName: string | null;
  status: RunTraceStatus;
  triggerType: 'manual' | 'queue' | 'api' | 'schedule' | 'retry' | 'legacy';
  model: string;
  promptVersion: string;
  tokens: number;
  cost: number;
  executor: string;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  errorCode: string;
  legacySource: '' | 'queue_job' | 'exec_session' | 'ai_usage';
  legacyRef: string;
  source: 'native' | 'legacy_exec_session';
  legacy: boolean;
  steps: RunTraceStep[];
  stepCostTotal: number;
  unattributedCost: number;
  costBreakdown: RunCostSlice[];
  approval: RunApprovalInfo;
  warnings: string[];
  generatedAt: string;
}

/** T06294（REQ-001）：首页 Today 三组行动卡片的数据契约；与 /stats/today 返回同形。 */
export type TodayWaitReason = 'ai_failed' | 'ai_unread' | 'verify_pending' | 'ruling_pending';

export interface TodayTaskItem {
  id: string;
  task_no: string | null;
  title: string;
  priority: string;
  status: string;
  ai_state: string;
  verified: number;
  pinned: number;
  updated_at: string;
  project_id: string;
  project_name: string | null;
  reason?: TodayWaitReason;
}

export interface TodayRunningItem {
  kind: 'session' | 'task';
  id: string;
  task_id: string | null;
  task_no: string | null;
  title: string;
  project_id: string;
  project_name: string | null;
  platform: string | null;
  progress: number;
  progress_reported: boolean;
  phase: string;
  started_at: string;
  other_tasks: number;
}

export interface TodayAlert {
  id: string;
  level: 'danger' | 'warning';
  title: string;
  detail: string;
  count: number;
}

export interface TodayView {
  generated_at: string;
  summary: { today: number; today_candidates: number; waiting: number; running: number; alerts: number };
  today: TodayTaskItem[];
  waiting: {
    items: TodayTaskItem[];
    counts: {
      total: number;
      ai_failed: number;
      ai_unread: number;
      verify_pending: number;
      ruling_pending: number;
    };
  };
  running: { items: TodayRunningItem[]; active_sessions: number };
  alerts: TodayAlert[];
}

/** T06295（REQ-032）：收件箱条目；分类与状态枚举与后端 DDL 一致 */
export type InboxType = 'decision' | 'ai_failed' | 'verify_pending' | 'system';
export type InboxStatus = 'open' | 'ignored' | 'resolved';
export type InboxSeverity = 'info' | 'warning' | 'danger';

export interface InboxItem {
  id: string;
  type: InboxType;
  source: 'task' | 'exec_session' | 'manual';
  task_id: string | null;
  task_no: string | null;
  task_status: string | null;
  run_id: string | null;
  project_id: string | null;
  project_name: string | null;
  title: string;
  body: string;
  severity: InboxSeverity;
  status: InboxStatus;
  assignee: string;
  unread: boolean;
  resolution: string;
  created_at: string;
  updated_at: string;
  claimed_at: string | null;
  claim_expires_at: string | null;
  resolved_at: string | null;
}

export interface InboxCounts {
  open: number;
  unread: number;
  decision: number;
  ai_failed: number;
  verify_pending: number;
  system: number;
}

export interface InboxListResult {
  items: InboxItem[];
  total: number;
  counts: InboxCounts;
  /** 服务端解析的当前操作者，用于「我认领的」判断，前端不再硬编码身份 */
  viewer: string;
  generated_at: string;
}

export interface InboxSummary {
  counts: InboxCounts;
  generated_at: string;
}


export interface PromptCategory {
  id: string;
  name: string;
  description: string;
  sort_weight: number;
  builtin: boolean;
  /** T09299：分组置顶（后端返回 0/1，前端按布尔使用）——置顶分组在分组下拉中排最前 */
  pinned?: boolean | number;
  /** 分类列表接口附带的提示词数量 */
  promptCount?: number;
}

export interface Prompt {
  id: string;
  category_id: string;
  title: string;
  content: string;
  /** 置顶：true=固定到列表顶部（后端返回 0/1，前端按布尔使用） */
  pinned: boolean;
  /** T03683：收藏标记——与置顶正交（置顶管排序、收藏管筛选；后端返回 0/1，前端按布尔使用） */
  is_favorited?: boolean;
  /** T00494：手动排序权重（拖拽保存；0=默认序） */
  sort_weight: number;
  /** T00490：记录字体颜色，空串=默认色 */
  color?: string;
  /** T00837：可选的「通用需求分类」归属（指向 req_categories；空=未归属） */
  req_category_id?: string;
  created_at: string;
  updated_at: string;
  /** T00872：归档标记与归档时间——归档页按 archived=true + archived_at 展示可还原 */
  archived?: boolean;
  archived_at?: string | null;
  /** T03248（AI-104③）：模板累计成功发起次数（老库补列前为 0；失败预检不计数，可归零） */
  usage_count?: number;
  /** T01115：AI 合并产物引用；非空表示已被合并，活跃列表默认隐藏 */
  merged_into?: string | null;
  /** T08751：记录录入时粘贴/上传的图片附件（列表接口带元信息，不含 BLOB） */
  images?: EntityImage[];
}

export interface ReqCategory {
  id: string;
  name: string;
  sort_weight: number;
  /** T09299：分组置顶（后端返回 0/1，前端按布尔使用）——与 PromptCategory.pinned 同口径 */
  pinned?: boolean | number;
  created_at: string;
  updated_at: string;
  /** 分类列表接口附带的条目数量（未归档） */
  reqCount?: number;
  /** 分类列表接口附带的已归档条目数量；删除分类会级联删除，确认文案需覆盖 */
  archivedCount?: number;
}

export interface ReqEntry {
  id: string;
  category_id: string;
  title: string;
  content: string;
  /** 置顶：true=固定到列表顶部（后端返回 0/1，前端按布尔使用） */
  pinned: boolean;
  /** T03683：收藏标记——与 Prompt.is_favorited 同语义同口径（后端返回 0/1） */
  is_favorited?: boolean;
  /** T03685：归档标记与归档时间——与 prompts 同构（删除改归档，归档视图可还原） */
  archived?: boolean;
  archived_at?: string | null;
  /** T00494：手动排序权重（拖拽保存；0=默认序） */
  sort_weight: number;
  /** T00490：记录字体颜色，空串=默认色 */
  color?: string;
  /** T09176：批量复制为待办任务的可选映射元数据（旧数据可为空） */
  req_no?: string;
  priority?: string;
  plan_start_date?: string;
  plan_end_date?: string;
  owner?: string;
  created_at: string;
  updated_at: string;
  /** T01115：AI 合并产物引用；非空表示已被合并，活跃列表默认隐藏 */
  merged_into?: string | null;
  /** T08751：记录录入时粘贴/上传的图片附件（列表接口带元信息，不含 BLOB） */
  images?: EntityImage[];
}

// T01115：任务/通用需求/提示词 AI 合并
export type MergeModule = 'task' | 'req' | 'prompt';
export interface MergeUsage { model: string; durationMs: number; tokens: number }
export interface MergeSource { id: string; label: string; title: string; content: string }
export interface MergePreviewResult {
  mergeId: string;
  title: string;
  content: string;
  usage: MergeUsage;
  sources: MergeSource[];
  status: 'pending' | 'applied';
  idempotent?: boolean;
}
export interface MergeConfirmResult { newRecord: Record<string, unknown> }
export interface MergeLog {
  id: string;
  merge_key: string;
  module: MergeModule;
  ids_json: string;
  ids: string[];
  tool_id: string | null;
  model: string | null;
  title: string;
  content: string;
  input_digest: string;
  duration_ms: number;
  tokens: number;
  status: 'pending' | 'applied';
  new_task_no: string | null;
  new_record_id: string | null;
  created_at: string;
}
export type SavedViewType = 'list' | 'board' | 'table' | 'calendar';
export type SavedViewVisibility = 'private' | 'project';

export interface SavedViewConfig {
  /** 视图模式；缺省按视图行的 type 回退。 */
  viewMode?: SavedViewType;
  search?: string;
  catFilter?: string;
  priorityFilter?: string;
  fieldFilterField?: string;
  fieldFilterOp?: string;
  fieldFilterValue?: string;
  fieldSort?: string;
  density?: string;
  boardHideEmpty?: boolean;
  doneFilter?: string;
  todoSort?: string;
  doneSort?: string;
  [key: string]: unknown;
}

export interface SavedView {
  id: string;
  projectId: string;
  name: string;
  type: SavedViewType;
  config: SavedViewConfig;
  visibility: SavedViewVisibility;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

// T06305（REQ-010 / PRD §B2）：任务/项目模板——无宏变量，实例化直接落库
export type TemplateType = 'task' | 'project';

export interface TemplateTaskBody {
  title: string;
  description?: string;
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  status?: 'todo' | 'done';
}

export interface ProjectTemplateBody {
  description?: string;
  tasks?: TemplateTaskBody[];
}

export interface Template {
  id: string;
  type: TemplateType;
  name: string;
  description: string;
  schema: TemplateTaskBody | ProjectTemplateBody;
  version: number;
  builtin: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateInstanceResult {
  instanceId: string;
  templateId: string;
  type: TemplateType;
  projectId: string;
  projectName: string;
  tasks: Array<{ id: string; task_no: string | null; title: string }>;
  undoHint: string;
}

export interface TemplateUndoResult {
  ok: boolean;
  undoneTaskIds: string[];
  deletedProjectId: string | null;
}
