/**
 * PRD-测试菜单模块 §4.14.2（FR-PERF-01）：性能地图的服务/API 发现。
 *
 * 口径与 UI 地图一致——静态事实优先：
 *  - 只从 OpenAPI/Swagger 文档与后端路由定义（express/koa/fastify/装饰器）提取节点；
 *  - 每个节点必须带 `文件#行号` 证据，缺证据的节点不入库（性能地图发布校验会拦截）；
 *  - 不做 AI 猜测：扫描不到的 service/api 由页面人工补录，宁缺毋滥。
 *
 * environment 在 OpenAPI 里按 servers[0].url 推断，后端代码无法判断环境时落 `default`，
 * 由人工在性能地图里修正；这与场景配置要求 environment 一致的口径兼容。
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getDb } from '../db/connection';

export interface PerfNodeDraft {
  level: 'service' | 'api';
  code: string;
  title: string;
  environment: string;
  method?: string;
  path?: string;
  serviceCode?: string;
  sourceRefs: string[];
  origin: 'auto';
}

export interface PerfDiscoveryResult {
  nodes: PerfNodeDraft[];
  scannedFiles: number;
  openapiFiles: string[];
  routeFiles: number;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'release', 'build-artifacts', 'coverage', '.next', '.cache', 'out', 'target', 'vendor']);
const MAX_FILES = 4000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_NODES = 500;
const ROUTE_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;

function slug(text: string): string {
  return String(text ?? '').trim().toLowerCase().replaceAll(/[^a-z0-9\u4e00-\u9fa5]+/gi, '-').replaceAll(/(?:^-+)|(?:-+$)/g, '') || 'node';
}

function posix(p: string): string {
  return p.split(path.sep).join('/');
}

function inferEnvironment(url: string): string {
  const u = String(url ?? '').toLowerCase();
  if (!u) return 'default';
  if (/\b(test|testing|staging|uat|pre|dev)\b/.test(u)) return 'test';
  if (/\bprod(uction)?\b/.test(u)) return 'prod';
  return 'default';
}

/** 只递归读取可能承载路由/接口定义的文本文件，避免把二进制与构建产物读进内存。 */
async function walk(root: string, rel: string, out: string[], depth: number): Promise<void> {
  if (depth > 10 || out.length >= MAX_FILES) return;
  const dir = path.join(root, rel);
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (out.length >= MAX_FILES) return;
    if (entry.name.startsWith('.') && entry.name !== '.well-known') continue;
    const childRel = rel ? path.join(rel, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walk(root, childRel, out, depth + 1);
      continue;
    }
    if (/\.(json|ya?ml|ts|js|mjs|cjs|tsx|jsx)$/i.test(entry.name)) out.push(childRel);
  }
}

function readJsonPaths(doc: Record<string, unknown>, rel: string, env: string): { service: PerfNodeDraft; apis: PerfNodeDraft[] } | null {
  const info = doc.info as { title?: unknown } | undefined;
  const paths = doc.paths as Record<string, unknown> | undefined;
  if (!paths || typeof paths !== 'object') return null;
  const servers = Array.isArray(doc.servers) ? doc.servers as Array<{ url?: unknown }> : [];
  const environment = inferEnvironment(String(servers[0]?.url ?? '')) || env;
  const title = String(info?.title ?? path.basename(rel)).trim() || path.basename(rel);
  const serviceCode = `openapi.${slug(title)}`;
  const service: PerfNodeDraft = {
    level: 'service', code: serviceCode, title, environment,
    sourceRefs: [rel], origin: 'auto',
  };
  const apis: PerfNodeDraft[] = [];
  for (const [apiPath, item] of Object.entries(paths)) {
    if (!item || typeof item !== 'object') continue;
    for (const method of ROUTE_METHODS) {
      if (!(method in (item as Record<string, unknown>))) continue;
      apis.push({
        level: 'api', code: `${serviceCode}.${method}.${slug(apiPath)}`,
        title: `${method.toUpperCase()} ${apiPath}`, environment,
        method: method.toUpperCase(), path: apiPath, serviceCode,
        sourceRefs: [rel], origin: 'auto',
      });
    }
  }
  return { service, apis };
}

/** 极简 YAML 支持：只提 `paths:` 下两空格缩进的路径与四空格缩进的方法，覆盖常见 OpenAPI 文档排版。 */
function readYamlPaths(text: string, rel: string): { service: PerfNodeDraft; apis: PerfNodeDraft[] } | null {
  if (!/^\s*paths:\s*$/m.test(text)) return null;
  const title = /^\s*title:\s*(.+)$/m.exec(text)?.[1]?.trim().replaceAll(/(?:^['"])|(?:['"]$)/g, '') || path.basename(rel);
  const serversUrl = /^\s*-\s*url:\s*(.+)$/m.exec(text)?.[1]?.trim().replaceAll(/(?:^['"])|(?:['"]$)/g, '') ?? '';
  const environment = inferEnvironment(serversUrl);
  const serviceCode = `openapi.${slug(title)}`;
  const service: PerfNodeDraft = { level: 'service', code: serviceCode, title, environment, sourceRefs: [rel], origin: 'auto' };
  const apis: PerfNodeDraft[] = [];
  let currentPath = '';
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const pathMatch = /^ {2}(\/[^:]+):\s*$/.exec(line);
    if (pathMatch) { currentPath = pathMatch[1].trim(); continue; }
    if (!currentPath) continue;
    const methodMatch = /^ {4}(get|post|put|patch|delete|head|options):\s*$/i.exec(line);
    if (!methodMatch) continue;
    const method = methodMatch[1].toUpperCase();
    apis.push({
      level: 'api', code: `${serviceCode}.${method.toLowerCase()}.${slug(currentPath)}`,
      title: `${method} ${currentPath}`, environment, method, path: currentPath, serviceCode,
      sourceRefs: [`${rel}#${i + 1}`], origin: 'auto',
    });
  }
  return apis.length ? { service, apis } : null;
}

/** express/koa/fastify 的 `router.get('/x')` 与 Nest 风格 `@Get('/x')`；要求文件确实引用了后端框架，避免误伤前端。 */
function readCodeRoutes(text: string, rel: string): { service: PerfNodeDraft; apis: PerfNodeDraft[] } | null {
  if (!/\b(express|koa|fastify)\b|@Controller\(/.test(text)) return null;
  const base = path.basename(rel).replace(/\.(ts|js|mjs|cjs|tsx|jsx)$/i, '');
  const dir = posix(path.dirname(rel)).split('/').pop() ?? '';
  const serviceName = base === 'index' && dir ? dir : base;
  const serviceCode = `svc.${slug(serviceName)}`;
  const environment = 'default';
  const service: PerfNodeDraft = {
    level: 'service', code: serviceCode, title: serviceName, environment,
    sourceRefs: [rel], origin: 'auto',
  };
  const apis: PerfNodeDraft[] = [];
  const lines = text.split(/\r?\n/);
  // 路由对象名不固定（app/router/server 或业务前缀如 queueApi/testApi），
  // 文件级已限定后端框架，这里放宽标识符以覆盖业务前缀命名
  const expr = /\b[A-Za-z_$][\w$]*\.(get|post|put|patch|delete|head|options)\s*\(\s*(['"`])([^'"`]+)\2/gi;
  const deco = /@(Get|Post|Put|Patch|Delete|Head|Options)\(\s*['"`]([^'"`]+)['"`]/g;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const match of line.matchAll(expr)) {
      const method = match[1].toUpperCase();
      const apiPath = match[3];
      if (!apiPath.startsWith('/')) continue;
      apis.push({
        level: 'api', code: `${serviceCode}.${method.toLowerCase()}.${slug(apiPath)}`,
        title: `${method} ${apiPath}`, environment, method, path: apiPath, serviceCode,
        sourceRefs: [`${rel}#${i + 1}`], origin: 'auto',
      });
    }
    for (const match of line.matchAll(deco)) {
      const method = match[1].toUpperCase();
      const apiPath = match[2];
      if (!apiPath.startsWith('/')) continue;
      apis.push({
        level: 'api', code: `${serviceCode}.${method.toLowerCase()}.${slug(apiPath)}`,
        title: `${method} ${apiPath}`, environment, method, path: apiPath, serviceCode,
        sourceRefs: [`${rel}#${i + 1}`], origin: 'auto',
      });
    }
  }
  return apis.length ? { service, apis } : null;
}

/** 扫描项目工作空间，产出可直接交给 buildPerformanceMap 的 service/api 节点（事务由人工/APM 补录）。 */
export async function discoverPerformanceNodes(projectId: string): Promise<PerfDiscoveryResult> {
  const project = getDb().prepare('SELECT id, workspace_path FROM projects WHERE id = ?').get(String(projectId)) as
    | { id: string; workspace_path: string | null } | undefined;
  if (!project) throw new Error(`项目不存在：${projectId}`);
  const root = path.resolve(String(project.workspace_path ?? ''));
  const stat = await fs.stat(root).catch(() => null);
  if (!stat?.isDirectory()) throw new Error(`项目未绑定有效工作空间，无法分析性能地图：${root}`);

  const files: string[] = [];
  await walk(root, '', files, 0);
  const nodes = new Map<string, PerfNodeDraft>();
  const seenApi = new Set<string>();
  const openapiFiles: string[] = [];
  let routeFiles = 0;

  for (const rel of files) {
    const abs = path.join(root, rel);
    const info = await fs.stat(abs).catch(() => null);
    if (!info?.isFile() || info.size > MAX_FILE_BYTES) continue;
    const isOpenapi = /(?:^|[/\\])(?:openapi|swagger)[^/\\]*\.(?:json|ya?ml)$/i.test(rel);
    if (!isOpenapi && !/\.(ts|js|mjs|cjs|tsx|jsx)$/i.test(rel)) continue;
    const text = await fs.readFile(abs, 'utf8').catch(() => '');
    if (!text) continue;

    let found: { service: PerfNodeDraft; apis: PerfNodeDraft[] } | null = null;
    if (isOpenapi) {
      if (/\.json$/i.test(rel)) {
        try { found = readJsonPaths(JSON.parse(text) as Record<string, unknown>, rel, 'default'); } catch { found = null; }
      } else {
        found = readYamlPaths(text, rel);
      }
      if (found) openapiFiles.push(rel);
    } else {
      found = readCodeRoutes(text, rel);
      if (found) routeFiles += 1;
    }
    if (!found) continue;
    if (!nodes.has(found.service.code)) nodes.set(found.service.code, found.service);
    for (const api of found.apis) {
      const key = `${api.serviceCode}|${api.method}|${api.path}`;
      if (seenApi.has(key)) continue;
      seenApi.add(key);
      nodes.set(api.code, api);
      if (nodes.size >= MAX_NODES) break;
    }
    if (nodes.size >= MAX_NODES) break;
  }

  const list = [...nodes.values()].sort((a, b) => (a.level === b.level ? a.code.localeCompare(b.code) : a.level === 'service' ? -1 : 1));
  return { nodes: list, scannedFiles: files.length, openapiFiles, routeFiles };
}
