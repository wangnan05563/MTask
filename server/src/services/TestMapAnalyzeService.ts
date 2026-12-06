/**
 * T06470（十一期 M1.1）：测试地图静态解析与指纹计算（PRD §4.3 / FR-MAP-01）。
 *
 * 口径（硬规则）：
 *  1. 静态事实优先：导航/路由/页面文件是事实来源，AI 只做语义补全（M1.2），不造页面；
 *  2. page 节点必须有 route 或 source_refs；function 节点必须有 source_refs；
 *  3. 分析过程可观测：job 内存态 + SSE 进度；分析失败落 failed 并保留错误；
 *  4. 所有实体带 testType，scope_key = product:{product_key} | project:{project_id}。
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection';
import { discoverNestedRepos, type NestedRepo } from './nestedRepos';
import { AIService } from './AIService';
import { ConfigService } from './ConfigService';
import { TEST_TYPES, normalizeNodeKey, type TestType } from '../domain/testEnums';
import { assertAnalysisBudget, withAnalysisDeadline } from './TestBudgetService'; // T06503：分析预算/超时熔断
import { discoverPerformanceNodes } from './TestPerformanceAnalyzeService'; // §4.14.2：性能地图服务/API 发现
import { buildPerformanceMap } from './TestPerformanceService'; // 性能地图持久化（循环引用仅发生在函数体内调用，模块初始化期无求值）
import {
  loadManualSnapshot,
  writeTestAudit,
  TestMapError,
} from './TestMapService';

export { TestMapError } from './TestMapService';

export type AnalysisJobStatus = 'running' | 'done' | 'failed';

export interface AnalysisJobView {
  jobId: string;
  mapId: string;
  projectId: string;
  productKey: string;
  testType: TestType;
  status: AnalysisJobStatus;
  phase: string;
  progress: number;
  nodeCount: number;
  error: string;
  startedAt: string;
  endedAt: string;
}

export interface AnalyzeMapOptions {
  projectId: string;
  testType?: TestType;
  createdBy?: string;
  /** 重分析时传入上一版 mapId，用于 node_code 继承（M1.4） */
  baseMapId?: string;
}

interface JobInternal extends AnalysisJobView {
  listeners: Set<(view: AnalysisJobView) => void>;
}

/** 内存 job 注册表（单进程单用户，与 ChangeBus 同口径）。 */
const jobs = new Map<string, JobInternal>();
/** 分析进度事件：SSE 路由按 jobId 过滤。 */
export const mapAnalyzeEvents = new EventEmitter();
mapAnalyzeEvents.setMaxListeners(50);

interface ProjectRow {
  id: string;
  name: string;
  workspace_path: string | null;
  product_key: string | null;
}

export interface ParsedNode {
  code: string;
  level: 'menu' | 'page' | 'capability' | 'function';
  title: string;
  parentCode: string | null;
  route: string;
  entry: string;
  description: string;
  sourceRefs: string[];
  fingerprint: string;
  confidence: number;
  sortOrder: number;
  /** AI 语义补全后置信度不足 0.6 / 证据薄弱时置 1，供人工复核（PRD §4.3.2） */
  needsReview?: boolean;
  /** 页面内小节标题（能力图归并证据，不落库正文） */
  headings?: string[];
}

export interface ParsedMap {
  workspacePath: string;
  baseCommit: Record<string, string>;
  workspaceFingerprint: string;
  nodes: ParsedNode[];
  edges: ParsedEdge[];
  stats: { nodes: number; menus: number; pages: number; functions: number; capabilities: number };
}

/** 能力图边（PRD §4.3.3）：capability --covers--> page/function。 */
export interface ParsedEdge {
  fromCode: string;
  toCode: string;
  type: 'covers' | 'belongs_to' | 'depends_on' | 'shares_component';
}

const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex');
const now = () => new Date().toISOString();
const posix = (p: string) => p.split(path.sep).join('/');

const JOB_PHASES = {
  discover: '工作空间发现',
  parse: '静态解析导航/路由/页面',
  functions: '提取功能点与证据',
  ai: 'AI 语义补全',
  evidence: '证据校验与置信度',
  persist: '版本落库',
  done: '完成',
} as const;

function emitJob(job: JobInternal): void {
  const view: AnalysisJobView = { ...job };
  delete (view as unknown as { listeners?: unknown }).listeners;
  for (const listener of job.listeners) listener(view);
  mapAnalyzeEvents.emit(job.jobId, view);
}

function progress(job: JobInternal, phase: string, pct: number): void {
  job.phase = phase;
  job.progress = Math.max(0, Math.min(99, pct));
  emitJob(job);
}

/** 读取项目工作空间；不存在时抛可读错误（分析直接 failed）。 */
function loadProject(projectId: string): ProjectRow {
  const db = getDb();
  const row = db.prepare('SELECT id, name, workspace_path, product_key FROM projects WHERE id = ?').get(projectId) as
    | ProjectRow
    | undefined;
  if (!row) throw new Error(`项目不存在：${projectId}`);
  if (!row.workspace_path || !row.workspace_path.trim()) throw new Error('项目未绑定工作空间，无法生成测试地图');
  return row;
}

/** 读取各仓库 HEAD；无 git 的目录跳过，不阻断地图生成。 */
function readBaseCommits(repos: NestedRepo[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const repo of repos) {
    try {
      const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.absPath, encoding: 'utf8' }).trim();
      if (sha) out[repo.subPath || '.'] = sha;
    } catch {
      /* 非 git 目录/无提交：留空，地图仍可生成 */
    }
  }
  return out;
}

interface NavTabDef {
  key: string;
  label: string;
  hidden?: boolean;
}

interface NavGroupDef {
  key: string;
  label: string;
  defaultTab: string;
  tabs: NavTabDef[];
}

/** 解析 primaryNavGroups.ts 的 NAV_GROUPS 常量（事实来源，失败时返回空）。 */
export function parseNavGroups(source: string): NavGroupDef[] {
  const groups: NavGroupDef[] = [];
  // 以 `key: 'x'` + `label: 'x'` 为组起点，向后截取到下一个组起点
  const starts = [...source.matchAll(/\n\s{2,}\{\s*\n\s*key:\s*'([^']+)'\s*,\s*\n\s*label:\s*'([^']+)'/g)];
  for (let i = 0; i < starts.length; i++) {
    const m = starts[i];
    const start = m.index ?? 0;
    const end = i + 1 < starts.length ? starts[i + 1].index ?? source.length : source.length;
    const block = source.slice(start, end);
    const defaultTab = /\bdefaultTab:\s*'([^']+)'/.exec(block)?.[1] ?? '';
    const tabs: NavTabDef[] = [];
    const tabsPart = /tabs:\s*\[([\s\S]*?)\]\s*,?\s*\}/.exec(block)?.[1] ?? '';
    for (const t of tabsPart.matchAll(/\{\s*key:\s*'([^']+)'\s*,\s*label:\s*'([^']+)'(?:\s*,[^}]*)?\s*\}/g)) {
      tabs.push({ key: t[1], label: t[2], hidden: /\bhidden:\s*true/.test(t[0]) });
    }
    if (tabs.length === 0) {
      // 单页签组可能写成一行：{ key: 'tasks', label: '任务' }
      const one = /\{\s*key:\s*'([^']+)'\s*,\s*label:\s*'([^']+)'\s*\}/.exec(block);
      if (one) tabs.push({ key: one[1], label: one[2] });
    }
    if (m[1] && m[2]) groups.push({ key: m[1], label: m[2], defaultTab, tabs });
  }
  return groups;
}

/** 解析 tabs.ts 的 TABS（用于补齐未挂在导航组里的页面键）。 */
export function parseTabs(source: string): NavTabDef[] {
  const tabs: NavTabDef[] = [];
  for (const m of source.matchAll(/\{\s*key:\s*'([^']+)'\s*,\s*label:\s*'([^']+)'/g)) {
    tabs.push({ key: m[1], label: m[2] });
  }
  return tabs;
}

/* ---------------- Vue 3 + vue-router 适配（MorningBrief 二期） ---------------- */

export interface VuePageDef {
  /** 稳定短键：route 去前导斜杠、斜杠/冒号转 - */
  key: string;
  label: string;
  route: string;
  /** import() 原始路径（相对 router 文件，或 @/ 别名） */
  componentFile: string;
}

export interface VueGroupDef {
  key: string;
  label: string;
  pages: VuePageDef[];
}

/** 从 `from` 处的开括号做配对，跳过字符串与注释；用于截取 routes/meta/children 字面量。 */
function sliceBalanced(text: string, from: number, open: string, close: string): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      if (nl < 0) break;
      i = nl;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return text.slice(from, i + 1);
    }
  }
  return '';
}

/** 数组字面量里的顶层 `{...}` 路由对象（children 内的对象不算顶层）。 */
function topLevelObjects(literal: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let quote: string | null = null;
  for (let i = 0; i < literal.length; i += 1) {
    const ch = literal[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && literal[i + 1] === '/') {
      const nl = literal.indexOf('\n', i);
      if (nl < 0) break;
      i = nl;
      continue;
    }
    if (ch === '/' && literal[i + 1] === '*') {
      const end = literal.indexOf('*/', i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        out.push(literal.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return out;
}

function joinVuePath(parent: string, child: string): string {
  if (child.startsWith('/')) return child;
  const base = parent.replace(/\/+$/, '');
  return `${base}/${child}`.replace(/\/{2,}/g, '/') || '/';
}

const vuePageKey = (route: string) =>
  route
    .replace(/^\//, '')
    .replace(/[/:]+/g, '-')
    .replace(/[^\w-]/g, '') || 'home';

/**
 * 解析 vue-router 静态路由（`const routes = [...]`）：只取有 meta.title 且非 hidden 的记录。
 * 分组优先用 meta.group（Element Plus 后台侧栏约定），无分组归「其他页面」；
 * 支持主布局 children 嵌套；动态详情页（hidden: true）不建页面节点，避免把 :id 当页面。
 */
export function parseVueRoutes(source: string): VueGroupDef[] {
  const routesAt = source.search(/const\s+routes\s*(?::[^=]+)?=\s*\[/);
  if (routesAt < 0) return [];
  const openAt = source.indexOf('[', routesAt);
  const literal = sliceBalanced(source, openAt, '[', ']');
  if (!literal) return [];

  const pages: Array<{ route: string; title: string; group: string; component: string }> = [];
  const walk = (obj: string, parentPath: string) => {
    // children 是嵌套路由，不是当前路由的字段；先摘掉，避免父路由误取子路由的 meta/component
    const childAt = /\bchildren:\s*\[/.exec(obj);
    let childLiteral = '';
    let own = obj;
    if (childAt) {
      const childOpen = obj.indexOf('[', childAt.index);
      childLiteral = sliceBalanced(obj, childOpen, '[', ']');
      own = obj.slice(0, childAt.index) + obj.slice(childAt.index + childLiteral.length);
    }
    const pathM = /\bpath:\s*['"]([^'"]*)['"]/.exec(own);
    const fullPath = pathM ? joinVuePath(parentPath, pathM[1]) : parentPath;
    const metaAt = /\bmeta:\s*\{/.exec(own);
    const meta = metaAt ? sliceBalanced(own, own.indexOf('{', metaAt.index), '{', '}') : '';
    const title = /(?:^|[,{\s])title:\s*['"]([^'"]+)['"]/.exec(meta)?.[1] ?? '';
    const group = /(?:^|[,{\s])group:\s*['"]([^'"]+)['"]/.exec(meta)?.[1] ?? '';
    const hidden = /\bhidden:\s*true/.test(meta);
    const component =
      /component:\s*(?:\(\s*\)\s*=>\s*)?import\(\s*['"]([^'"]+)['"]\s*\)/.exec(own)?.[1] ?? '';
    if (pathM && title && !hidden && component) {
      pages.push({ route: fullPath, title, group: group || '其他页面', component });
    }
    if (childLiteral) {
      for (const child of topLevelObjects(childLiteral)) walk(child, fullPath);
    }
  };
  for (const obj of topLevelObjects(literal)) walk(obj, '');

  const groups: VueGroupDef[] = [];
  const byLabel = new Map<string, VueGroupDef>();
  for (const p of pages) {
    let group = byLabel.get(p.group);
    if (!group) {
      group = { key: `vue-${sha1(p.group).slice(0, 8)}`, label: p.group, pages: [] };
      byLabel.set(p.group, group);
      groups.push(group);
    }
    group.pages.push({
      key: vuePageKey(p.route),
      label: p.title,
      route: p.route,
      componentFile: p.component,
    });
  }
  return groups;
}

/** 解析 Vue 路由/菜单：vue-router 静态路由，或 src/config/menu.ts 的 menuItems。 */
export function resolveVueComponent(routerFile: string, srcRoot: string, importPath: string): string {
  let abs = importPath.startsWith('@/')
    ? path.join(srcRoot, importPath.slice(2))
    : path.resolve(path.dirname(routerFile), importPath);
  if (!path.extname(abs)) abs += '.vue';
  return abs;
}

/** 取 `export const NAME ... = [...]` 的数组字面量并切成顶层对象。 */
function exportArrayObjects(source: string, name: string): string[] {
  const at = new RegExp(`export\\s+const\\s+${name}\\b[^=]*=\\s*\\[`).exec(source);
  if (!at) return [];
  // 类型注解也可能含 `[]`（MenuGroupDef[]），必须从赋值号之后找数组字面量
  const eqAt = source.indexOf('=', at.index);
  const openAt = source.indexOf('[', eqAt);
  const literal = sliceBalanced(source, openAt, '[', ']');
  return literal ? topLevelObjects(literal) : [];
}

const tsString = (obj: string, field: string) =>
  new RegExp(`\\b${field}:\\s*['"]([^'"]+)['"]`).exec(obj)?.[1] ?? '';

/**
 * 解析无 vue-router 的 Vue SPA 菜单配置（`src/config/menu.ts`）：
 * menuGroupDefs 提供分组顺序与中文名，menuItems 提供页面 key/label/group；
 * 视图文件由调用方按 key 匹配 `src/views/<Name>.vue`（大小写不敏感）。
 */
export function parseVueMenu(source: string): VueGroupDef[] {
  const groupLabel = new Map<string, string>();
  const groupOrder: string[] = [];
  for (const obj of exportArrayObjects(source, 'menuGroupDefs')) {
    const key = tsString(obj, 'key');
    const label = tsString(obj, 'label');
    if (!key) continue;
    if (!groupLabel.has(key)) groupOrder.push(key);
    if (label) groupLabel.set(key, label);
  }

  const byGroup = new Map<string, VuePageDef[]>();
  for (const obj of exportArrayObjects(source, 'menuItems')) {
    const key = tsString(obj, 'key');
    const label = tsString(obj, 'label');
    if (!key || !label) continue;
    const group = tsString(obj, 'group') || '其他页面';
    if (!byGroup.has(group)) {
      byGroup.set(group, []);
      if (!groupOrder.includes(group)) groupOrder.push(group);
    }
    byGroup.get(group)!.push({
      key,
      label,
      route: `#/${key}`,
      componentFile: '',
    });
  }

  return groupOrder
    .filter((key) => (byGroup.get(key)?.length ?? 0) > 0)
    .map((key) => ({
      key: `vue-menu-${sha1(key).slice(0, 8)}`,
      label: groupLabel.get(key) ?? key,
      pages: byGroup.get(key) ?? [],
    }));
}

const PASCAL = (key: string) =>
  key
    .split(/[-_]/)
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join('');
/** 从页面文件中提取交互功能点（按钮/输入/选择/菜单项），只取有可见文案或 aria-label 的。 */
export function extractFunctions(fileRel: string, content: string): Array<{ title: string; symbol: string; semanticKey: string; text: string }> {
  const out: Array<{ title: string; symbol: string; semanticKey: string; text: string }> = [];
  const seen = new Set<string>();
  const push = (title: string, symbol: string, text: string) => {
    const clean = title.replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 60) return;
    const key = `${symbol}|${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    const i18n = /\bt\(\s*['"]([^'"]+)['"]\s*\)/.exec(text)?.[1];
    const semanticKey = i18n || `button:${clean.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '-')}`;
    out.push({ title: clean, symbol, semanticKey, text });
  };

  // 按钮：可见文本 / aria-label / title 兜底；兼容 Vue 的 el-button 与 @click
  for (const m of content.matchAll(/<(el-button|button)\b([^>]*)>([\s\S]{0,160}?)<\/\1>/g)) {
    const attrs = m[2] ?? '';
    const inner = m[3] ?? '';
    const aria = /aria-label=\{?['"`]([^'"`]+)['"`]/i.exec(attrs)?.[1] ?? '';
    const text = inner.replace(/<[^>]+>/g, ' ').replace(/\{\{[^}]*\}\}/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
    const handler =
      /(?:onClick|@click)=(?:\{([^}]+)\}|"([^"]+)"|'([^']+)')/.exec(attrs)?.slice(1).find(Boolean)?.trim() ?? '';
    const symbol = handler && /^[A-Za-z_$][\w$]*$/.test(handler) ? handler : `button:${text || aria || 'action'}`;
    push(aria || text, symbol, `${attrs}${inner}`);
  }

  // 输入/选择：placeholder 或 aria-label 作为功能点；兼容 Element Plus 的 el-input/el-select
  for (const m of content.matchAll(/<(input|textarea|select|el-input|el-select)\b([^>]*)\/?>/g)) {
    const attrs = m[2] ?? '';
    const label =
      /placeholder=\{?['"`]([^'"`]+)['"`]/i.exec(attrs)?.[1] ??
      /aria-label=\{?['"`]([^'"`]+)['"`]/i.exec(attrs)?.[1] ??
      /name=['"]([^'"]+)['"]/i.exec(attrs)?.[1] ??
      '';
    if (!label) continue;
    const tag = m[1];
    push(`填写${label}`.replace(/^填写填写/, '填写'), `${tag}:${label}`, attrs);
  }
  return out.slice(0, 80);
}

/* ------------------------------------------------------------------ *
 * T06471（M1.2）：AI 语义补全与证据校验
 * 硬规则：AI 只允许润色既有节点的标题/描述，不得新增节点、不得改 route/source_refs；
 * 输出必须通过结构校验；失败自动降级为机械命名并标 needs_review（confidence < 0.6）。
 * ------------------------------------------------------------------ */

interface AiNodePatch {
  code?: string;
  title?: string;
  description?: string;
  confidence?: number;
}

const ANALYZE_SYSTEM = `你是 MTask 测试地图的语义补全助手。输入是一批已由静态解析得到的页面与功能点节点（JSON）。
你的任务：为每个给定 code 的节点补充人类可读的标题与一句话描述。
硬约束：
1. 只能返回输入中出现的 code，禁止新增节点，禁止编造路由或文件；
2. 不得改变节点的技术含义（例如把「导出」改成「导入」）；
3. 标题不超过 40 个字，描述不超过 80 个字；
4. 仅输出 JSON 数组，元素形如 {"code":"...","title":"...","description":"...","confidence":0.0~1.0}；不要输出 Markdown 代码块或解释。`;

function stripFence(content: string): string {
  return content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
}

function resolveAnalyzeToolId(): string {
  const explicit = (process.env.MTASK_TEST_AI_TOOL ?? '').trim();
  if (explicit) return explicit;
  try {
    const defaults = ConfigService.getDefaults();
    return defaults.organize ?? defaults.develop ?? '';
  } catch {
    return '';
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 解析并校验模型输出的 JSON 数组：只允许输入中出现的 code；标题超长/非法结构抛错触发降级。 */
export function parseAiPatches(content: string, allowed: Set<string>): AiNodePatch[] {
  const parsed = JSON.parse(stripFence(content));
  if (!Array.isArray(parsed)) throw new Error('输出不是 JSON 数组');
  for (const item of parsed) {
    if (!item || typeof item.code !== 'string') throw new Error('元素缺少 code');
    if (!allowed.has(item.code)) throw new Error(`出现未授权节点：${item.code}`);
    if (item.title != null && String(item.title).length > 60) throw new Error('标题超出 40 字');
  }
  return parsed as AiNodePatch[];
}

/** 应用 AI 补丁：只改标题/描述/置信度，不触碰 code/route/source_refs；返回实际修改条数。 */
export function applyAiPatches(nodes: ParsedNode[], patches: AiNodePatch[]): number {
  let patched = 0;
  for (const patch of patches) {
    const node = nodes.find((n) => n.code === patch.code);
    if (!node) continue;
    if (patch.title && patch.title.trim()) node.title = patch.title.trim().slice(0, 60);
    if (patch.description && patch.description.trim()) node.description = patch.description.trim().slice(0, 200);
    const conf = typeof patch.confidence === 'number' ? Math.max(0, Math.min(1, patch.confidence)) : 0.7;
    node.confidence = Math.max(node.confidence, Math.min(0.95, conf));
    if (node.confidence < 0.6) node.needsReview = true;
    patched += 1;
  }
  return patched;
}

/**
 * AI 语义补全：按页面分批（每批 ≤20 个页面），只传结构化摘要，不传源码。
 * 未配置默认整理工具 / 调用失败 → 不阻断地图生成，保留机械命名并标 needs_review。
 */
export async function enrichNodesWithAi(
  nodes: ParsedNode[],
  projectName: string,
): Promise<{ aiUsed: boolean; reason: string; patched: number }> {
  const pages = nodes.filter((n) => n.level === 'page');
  if (pages.length === 0) return { aiUsed: false, reason: '无页面节点', patched: 0 };

  const toolId = resolveAnalyzeToolId();
  if (!toolId) {
    for (const n of nodes) if (n.confidence < 0.6) n.needsReview = true;
    return { aiUsed: false, reason: '未配置默认整理工具（ai_tools.is_default_organize），已降级为机械命名', patched: 0 };
  }

  let patched = 0;
  let failedBatches = 0;
  for (const batch of chunk(pages, 20)) {
    const payload = batch.map((p) => ({
      code: p.code,
      title: p.title,
      route: p.route,
      entry: p.entry,
      functions: nodes
        .filter((f) => f.level === 'function' && f.parentCode === p.code)
        .slice(0, 40)
        .map((f) => ({ code: f.code, title: f.title })),
    }));
    const allowed = new Set(payload.flatMap((p) => [p.code, ...p.functions.map((f) => f.code)]));
    const res = await AIService.askJson<AiNodePatch[]>(
      toolId,
      ANALYZE_SYSTEM,
      JSON.stringify({ project: projectName, nodes: payload }),
      (content) => parseAiPatches(content, allowed),
      { temperature: 0, timeoutMs: 120000, minMaxTokens: 2048 },
    ).catch(() => ({ ok: false as const, data: null, error: '调用异常' }));

    if (!res.ok || !res.data) {
      failedBatches += 1;
      for (const p of batch) {
        const node = nodes.find((n) => n.code === p.code);
        if (node) node.needsReview = true;
      }
      continue;
    }
    patched += applyAiPatches(nodes, res.data);
  }

  return {
    aiUsed: true,
    reason: failedBatches ? `${failedBatches} 批 AI 调用失败，已降级` : '',
    patched,
  };
}

/**
 * 证据校验（AC-03）：source_refs 指向的文件必须真实存在；page 若既无 route 又无有效证据则直接丢弃；
 * 函数节点的符号（非伪符号）在源文件里查不到时只降置信并标 needs_review，不丢弃（可能是动态 handler）。
 */
export function validateEvidenceAgainstWorkspace(
  nodes: ParsedNode[],
  workspacePath: string,
): { dropped: number; weak: number } {
  const fileCache = new Map<string, string | null>();
  const readFile = (abs: string): string | null => {
    if (fileCache.has(abs)) return fileCache.get(abs) ?? null;
    let content: string | null = null;
    try {
      content = readFileSync(abs, 'utf8');
    } catch {
      content = null;
    }
    fileCache.set(abs, content);
    return content;
  };

  let dropped = 0;
  let weak = 0;
  const kept: ParsedNode[] = [];
  for (const node of nodes) {
    const refs = node.sourceRefs.map((ref) => {
      const [file, symbol] = ref.split('#');
      return { file, symbol: symbol ?? '' };
    });
    const validRefs = refs.filter(({ file }) => Boolean(readFile(path.resolve(workspacePath, file))));
    if (validRefs.length === 0) {
      if (node.level === 'page' && node.route) {
        node.needsReview = true;
        node.confidence = Math.min(node.confidence, 0.55);
        weak += 1;
        kept.push(node);
        continue;
      }
      dropped += 1;
      continue;
    }
    node.sourceRefs = validRefs.map(({ file, symbol }) => (symbol ? `${file}#${symbol}` : file));
    for (const { file, symbol } of validRefs) {
      if (!symbol || /^(?:el-)?(?:button|input|select|textarea|menu):/.test(symbol)) continue;
      if (!/^[A-Za-z_$][\w$]*$/.test(symbol)) continue;
      const content = readFile(path.resolve(workspacePath, file));
      if (content && !content.includes(symbol)) {
        node.needsReview = true;
        node.confidence = Math.min(node.confidence, 0.55);
        weak += 1;
      }
    }
    kept.push(node);
  }
  nodes.splice(0, nodes.length, ...kept);
  return { dropped, weak };
}

interface RepoWebApp {
  repo: NestedRepo;
  /** react：web/src/pages + nav；vue：src/views + vue-router 静态路由 */
  kind: 'react' | 'vue';
  webRoot: string; // 绝对路径
  navFile: string;
  tabsFile: string;
  pagesDir: string;
  /** Vue：vue-router 配置文件绝对路径（src/router/index.js|ts） */
  routerFile?: string;
  /** Vue（无 router）：菜单配置文件绝对路径（src/config/menu.ts） */
  menuFile?: string;
  /** Vue：`@/` 别名根（webRoot/src） */
  srcRoot?: string;
}

const isDir = (p: string) => fs.stat(p).then((s) => s.isDirectory()).catch(() => false);
const isFile = (p: string) => fs.stat(p).then((s) => s.isFile()).catch(() => false);

async function firstFile(candidates: string[]): Promise<string> {
  for (const p of candidates) if (await isFile(p)) return p;
  return '';
}

async function findWebApps(repos: NestedRepo[]): Promise<RepoWebApp[]> {
  const apps: RepoWebApp[] = [];
  for (const repo of repos) {
    const candidates = new Set<string>([
      path.join(repo.absPath, 'web'),
      path.join(repo.absPath, 'frontend'),
      path.join(repo.absPath, 'client'),
      repo.absPath,
    ]);
    // 单仓多前端（monorepo）：apps/* 下的 admin-web / web 等独立前端
    const appsDir = path.join(repo.absPath, 'apps');
    for (const entry of await fs.readdir(appsDir, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory()) candidates.add(path.join(appsDir, entry.name));
    }
    for (const webRoot of candidates) {
      const navFile = path.join(webRoot, 'src', 'ui', 'nav', 'primaryNavGroups.ts');
      const tabsFile = path.join(webRoot, 'src', 'ui', 'tabs.ts');
      const pagesDir = path.join(webRoot, 'src', 'pages');
      const hasPages = await isDir(pagesDir);
      const hasNav = await isFile(navFile);
      if (hasPages || hasNav) {
        apps.push({ repo, kind: 'react', webRoot, navFile, tabsFile, pagesDir });
        continue;
      }
      // Vue 3 口径：src/views + vue-router 静态路由，或无 router 的 src/config/menu.ts 菜单
      const viewsDir = path.join(webRoot, 'src', 'views');
      const hasViews = await isDir(viewsDir);
      const routerFile = await firstFile([
        path.join(webRoot, 'src', 'router', 'index.ts'),
        path.join(webRoot, 'src', 'router', 'index.js'),
        path.join(webRoot, 'src', 'router', 'index.mjs'),
        path.join(webRoot, 'src', 'router.ts'),
        path.join(webRoot, 'src', 'router.js'),
      ]);
      const menuFile = await firstFile([
        path.join(webRoot, 'src', 'config', 'menu.ts'),
        path.join(webRoot, 'src', 'config', 'menu.js'),
      ]);
      if (hasViews && routerFile) {
        apps.push({
          repo,
          kind: 'vue',
          webRoot,
          navFile: '',
          tabsFile: '',
          pagesDir: viewsDir,
          routerFile,
          srcRoot: path.join(webRoot, 'src'),
        });
      } else if (hasViews && menuFile) {
        apps.push({
          repo,
          kind: 'vue',
          webRoot,
          navFile: '',
          tabsFile: '',
          pagesDir: viewsDir,
          menuFile,
          srcRoot: path.join(webRoot, 'src'),
        });
      }
    }
  }
  return apps;
}

/** 页面文件 → 页签 key 的映射：优先按命名约定，其次全目录扫描标题。 */
async function indexPages(pagesDir: string): Promise<Map<string, { file: string; component: string; content: string }>> {
  const map = new Map<string, { file: string; component: string; content: string }>();
  let entries: string[] = [];
  try {
    entries = (await fs.readdir(pagesDir)).filter((f) => f.endsWith('.tsx') || f.endsWith('.jsx'));
  } catch {
    return map;
  }
  const webRoot = path.dirname(path.dirname(pagesDir)); // pagesDir = webRoot/src/pages
  for (const file of entries) {
    const component = file.replace(/\.(tsx|jsx)$/, '');
    const abs = path.join(pagesDir, file);
    const content = await fs.readFile(abs, 'utf8').catch(() => '');
    if (!content) continue;
    map.set(component, { file: posix(path.relative(webRoot, abs)), component, content });
  }
  return map;
}

const stripHtml = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();

/** 提取页面内小节标题（h1~h3 可见文案），作为能力图归并证据。 */
export function extractHeadings(content: string): string[] {
  const out: string[] = [];
  for (const m of content.matchAll(/<h[1-3]\b[^>]*>([\s\S]{0,120}?)<\/h[1-3]>/g)) {
    const text = stripHtml(m[1] ?? '');
    if (text && text.length <= 40) out.push(text);
  }
  return [...new Set(out)].slice(0, 20);
}

/**
 * 能力图归并（PRD §4.3.3 / §6.2）：capability 不挂树，只通过 covers 边关联页面。
 * 证据不足 2 个节点不建 capability（硬规则）；本实现取：
 *  - 导航组（≥2 页面）→「{组}能力域」，作为结构可证的兜底能力；
 *  - 页面小节标题在 ≥2 个页面出现 → 该标题作为跨页面业务能力。
 */
export function buildCapabilities(nodes: ParsedNode[]): ParsedEdge[] {
  const byCode = new Map(nodes.map((n) => [n.code, n]));
  const edges: ParsedEdge[] = [];
  const usedCodes = new Set(nodes.map((n) => n.code));
  const titles = new Set<string>();
  let sort = nodes.reduce((max, n) => Math.max(max, n.sortOrder), 0) + 1;

  const addCapability = (title: string, evidence: ParsedNode[], confidence: number) => {
    if (evidence.length < 2 || titles.has(normalizeNodeKey(title))) return;
    const base = `cap:${normalizeNodeKey(title)}`;
    let code = base;
    let i = 2;
    while (usedCodes.has(code)) code = `${base}-${i++}`;
    usedCodes.add(code);
    titles.add(normalizeNodeKey(title));
    const refs = [...new Set(evidence.flatMap((e) => e.sourceRefs))].slice(0, 5);
    nodes.push({
      code,
      level: 'capability',
      title,
      parentCode: null,
      route: '',
      entry: title,
      description: `能力域：${title}（覆盖 ${evidence.length} 个节点）`,
      sourceRefs: refs,
      fingerprint: sha1(`cap|${title}|${evidence.map((e) => e.code).sort().join(',')}`),
      confidence,
      sortOrder: sort++,
    });
    for (const e of evidence) edges.push({ fromCode: code, toCode: e.code, type: 'covers' });
  };

  // 1) 导航组能力域：以「组 → 页签 → 页面」的父子链判定归属
  const groups = nodes.filter((n) => n.level === 'menu' && !n.parentCode);
  for (const group of groups) {
    const pages = nodes.filter((n) => {
      if (n.level !== 'page') return false;
      // React：group → tab → page；Vue：group → page（无二级页签）
      if (n.parentCode === group.code) return true;
      const tab = n.parentCode ? byCode.get(n.parentCode) : undefined;
      return tab?.parentCode === group.code;
    });
    if (pages.length >= 2) addCapability(`${group.title}能力域`, pages, 0.75);
  }

  // 2) 跨页面小节标题
  const headingPages = new Map<string, ParsedNode[]>();
  for (const page of nodes.filter((n) => n.level === 'page')) {
    for (const h of page.headings ?? []) {
      const key = normalizeNodeKey(h);
      if (!key) continue;
      const list = headingPages.get(key) ?? [];
      list.push(page);
      headingPages.set(key, list);
    }
  }
  for (const [key, pages] of headingPages) {
    const title = pages[0]?.headings?.find((h) => normalizeNodeKey(h) === key) ?? key;
    if (pages.length >= 2) addCapability(title, pages, 0.7);
  }

  return edges;
}

/** 解析工作空间并生成节点（纯函数式：不写库，便于单测）。 */
export async function parseWorkspaceMap(projectId: string): Promise<ParsedMap> {
  const project = loadProject(projectId);
  const workspacePath = path.resolve(project.workspace_path as string);
  const stat = await fs.stat(workspacePath).catch(() => null);
  if (!stat || !stat.isDirectory()) throw new Error(`工作空间不存在或不可访问：${workspacePath}`);

  const discovery = await discoverNestedRepos(workspacePath, { maxDepth: 2, maxCount: 40 });
  const webApps = await findWebApps(discovery.repos);
  if (webApps.length === 0) throw new Error('未在工作空间内发现前端工程（React 的 web/src/pages，或 Vue 的 src/views + src/router|src/config/menu.ts，或导航配置），无法生成 UI 地图');

  const nodes: ParsedNode[] = [];
  const fileHashes: string[] = [];
  const baseCommit = readBaseCommits(discovery.repos);
  let mediaRoot = '';
  let sort = 0;

  for (const app of webApps) {
    if (!mediaRoot) mediaRoot = posix(path.relative(workspacePath, app.webRoot)) || '.';

    // Vue 3：group → page（无二级页签）。有 router 走静态路由，无 router 走 src/config/menu.ts
    if (app.kind === 'vue') {
      const routerFile = app.routerFile ?? '';
      const menuFile = app.menuFile ?? '';
      if (!routerFile && !menuFile) throw new Error('Vue 工程缺少路由或菜单配置，无法生成 UI 地图');

      let groups: VueGroupDef[] = [];
      const configFile = routerFile || menuFile;
      let configAnchor = 'routes';
      let configLength = 0;
      let resolvePageFile: (page: VuePageDef) => string;

      if (routerFile) {
        const source = await fs.readFile(routerFile, 'utf8').catch(() => '');
        if (!source) throw new Error(`Vue 路由配置不可读：${routerFile}`);
        configLength = source.length;
        fileHashes.push(sha1(source));
        groups = parseVueRoutes(source);
        const srcRoot = app.srcRoot ?? path.join(app.webRoot, 'src');
        resolvePageFile = (page) => resolveVueComponent(routerFile, srcRoot, page.componentFile);
      } else {
        const source = await fs.readFile(menuFile, 'utf8').catch(() => '');
        if (!source) throw new Error(`Vue 菜单配置不可读：${menuFile}`);
        configLength = source.length;
        fileHashes.push(sha1(source));
        groups = parseVueMenu(source);
        configAnchor = 'menuItems';
        const entries = await fs.readdir(app.pagesDir).catch(() => []);
        const viewByKey = new Map<string, string>();
        for (const file of entries) {
          if (!file.toLowerCase().endsWith('.vue')) continue;
          viewByKey.set(file.slice(0, -4).toLowerCase(), path.join(app.pagesDir, file));
        }
        resolvePageFile = (page) => viewByKey.get(page.key.toLowerCase()) ?? '';
      }
      if (groups.length === 0) {
        throw new Error(routerFile
          ? '未能解析 Vue 路由配置（src/router/index.js 无静态路由或 meta.title）'
          : '未能解析 Vue 菜单配置（src/config/menu.ts 无 menuItems）');
      }

      const configRel = posix(path.relative(workspacePath, configFile));
      for (const group of groups) {
        const groupCode = `menu:${group.key}`;
        nodes.push({
          code: groupCode,
          level: 'menu',
          title: group.label,
          parentCode: null,
          route: '',
          entry: group.label,
          description: `${group.label}（导航分组）`,
          sourceRefs: [`${configRel}#${configAnchor}`],
          fingerprint: sha1(`menu|${group.key}|${group.label}|${configLength}`),
          confidence: 0.9,
          sortOrder: sort++,
        });

        for (const page of group.pages) {
          const abs = resolvePageFile(page);
          if (!abs) continue;
          const rel = path.relative(workspacePath, abs);
          if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
          const content = await fs.readFile(abs, 'utf8').catch(() => '');
          if (!content) continue; // 硬规则：无页面文件 = 无证据，不生成页面节点

          fileHashes.push(sha1(content));
          const relFile = posix(rel);
          const pageCode = `page:${page.key}`;
          nodes.push({
            code: pageCode,
            level: 'page',
            title: page.label,
            parentCode: groupCode,
            route: page.route,
            entry: `${group.label} → ${page.label}`,
            description: `${page.label}页面`,
            sourceRefs: [relFile],
            fingerprint: sha1(`page|${page.route}|${relFile}|${sha1(content)}`),
            confidence: 0.9,
            sortOrder: sort++,
            headings: extractHeadings(content),
          });

          const fns = extractFunctions(relFile, content);
          for (const fn of fns) {
            nodes.push({
              code: `fn:${pageCode.replace(/^page:/, '')}:${fn.semanticKey}`,
              level: 'function',
              title: fn.title,
              parentCode: pageCode,
              route: page.route,
              entry: `${group.label} → ${page.label} → ${fn.title}`,
              description: `${page.label}页面功能点：${fn.title}`,
              sourceRefs: [`${relFile}#${fn.symbol}`],
              fingerprint: sha1(`fn|${page.route}|${fn.semanticKey}|${fn.title}`),
              confidence: fn.title ? 0.72 : 0.45,
              sortOrder: sort++,
            });
          }
        }
      }
      break; // 首个前端工程即产品主地图（与 React 分支口径一致）
    }

    const navSource = await fs.readFile(app.navFile, 'utf8').catch(() => '');
    const tabsSource = await fs.readFile(app.tabsFile, 'utf8').catch(() => '');
    if (navSource) fileHashes.push(sha1(navSource));
    if (tabsSource) fileHashes.push(sha1(tabsSource));

    let groups = navSource ? parseNavGroups(navSource) : [];
    if (groups.length === 0) {
      // 降级：无导航配置时用 TABS 单页签组铺平，标记低置信（结构推测）
      const tabs = tabsSource ? parseTabs(tabsSource) : [];
      groups = tabs.map((t) => ({ key: t.key, label: t.label, defaultTab: t.key, tabs: [t] }));
    }
    if (groups.length === 0) throw new Error('未能解析导航配置（NAV_GROUPS/TABS 均为空）');

    const pageIndex = await indexPages(app.pagesDir);

    for (const group of groups) {
      const groupCode = `menu:${group.key}`;
      nodes.push({
        code: groupCode,
        level: 'menu',
        title: group.label,
        parentCode: null,
        route: '',
        entry: group.label,
        description: `${group.label}（一级导航）`,
        sourceRefs: [`${posix(path.relative(workspacePath, app.navFile))}#NAV_GROUPS.${group.key}`],
        fingerprint: sha1(`menu|${group.key}|${group.label}|${navSource.length}`),
        confidence: navSource ? 0.95 : 0.5,
        sortOrder: sort++,
      });

      const visibleTabs = group.tabs.filter((t) => !t.hidden);
      for (const tab of visibleTabs) {
        const tabCode = `menu:${group.key}.${tab.key}`;
        nodes.push({
          code: tabCode,
          level: 'menu',
          title: tab.label,
          parentCode: groupCode,
          route: tab.key,
          entry: `${group.label} → ${tab.label}`,
          description: `${group.label} / ${tab.label}（二级页签）`,
          sourceRefs: [`${posix(path.relative(workspacePath, app.navFile))}#NAV_GROUPS.${group.key}.tabs.${tab.key}`],
          fingerprint: sha1(`tab|${group.key}|${tab.key}|${tab.label}`),
          confidence: navSource ? 0.95 : 0.5,
          sortOrder: sort++,
        });

        const pageCode = `page:${tab.key}`;
        // 命名约定：PlanPage / TasksPage；找不到时按页签 label 搜索组件标题
        const pageEntry =
          pageIndex.get(`${PASCAL(tab.key)}Page`) ??
          [...pageIndex.values()].find((p) => stripHtml(p.content.slice(0, 400)).includes(tab.label));
        if (!pageEntry) continue; // 无页面文件 = 无证据，不生成页面节点（硬规则：AI 不造页面）

        fileHashes.push(sha1(pageEntry.content));
        const relFile = posix(path.relative(workspacePath, path.join(app.webRoot, pageEntry.file)));
        nodes.push({
          code: pageCode,
          level: 'page',
          title: tab.label,
          parentCode: tabCode,
          route: tab.key,
          entry: `${group.label} → ${tab.label}`,
          description: `${tab.label}页面`,
          sourceRefs: [`${relFile}#${pageEntry.component}`],
          fingerprint: sha1(`page|${tab.key}|${pageEntry.component}|${sha1(pageEntry.content)}`),
          confidence: 0.9,
          sortOrder: sort++,
          headings: extractHeadings(pageEntry.content),
        });

        const fns = extractFunctions(relFile, pageEntry.content);
        for (const fn of fns) {
          nodes.push({
            code: `fn:${pageCode.replace(/^page:/, '')}:${fn.semanticKey}`,
            level: 'function',
            title: fn.title,
            parentCode: pageCode,
            route: tab.key,
            entry: `${group.label} → ${tab.label} → ${fn.title}`,
            description: `${tab.label}页面功能点：${fn.title}`,
            sourceRefs: [`${relFile}#${fn.symbol}`],
            fingerprint: sha1(`fn|${tab.key}|${fn.semanticKey}|${fn.title}`),
            confidence: fn.title ? 0.72 : 0.45,
            sortOrder: sort++,
          });
        }
      }
    }
    break; // 首个前端工程即产品主地图；多前端工程留待产品 rollup（P1）
  }

  // 证据校验：page 必须有 route 或 source_refs；function 必须有 source_refs（不满足直接丢弃）
  const filtered = nodes.filter((n) => {
    if (n.level === 'page') return Boolean(n.route || n.sourceRefs.length);
    if (n.level === 'function') return n.sourceRefs.length > 0;
    return true;
  });
  // code 同版本唯一（PRD §4.3.5）：解析阶段即收敛，避免落库时才补序号导致跨版本不稳定
  const used = new Set<string>();
  const cleaned = filtered.map((n) => {
    let code = n.code;
    if (used.has(code)) {
      let i = 2;
      while (used.has(`${code}-${i}`)) i += 1;
      code = `${code}-${i}`;
    }
    used.add(code);
    return { ...n, code };
  });

  // 能力图归并（双地图之二）：capability 节点 + covers 边；证据不足不建
  const edges = buildCapabilities(cleaned);

  const stats = {
    nodes: cleaned.length,
    menus: cleaned.filter((n) => n.level === 'menu').length,
    pages: cleaned.filter((n) => n.level === 'page').length,
    functions: cleaned.filter((n) => n.level === 'function').length,
    capabilities: cleaned.filter((n) => n.level === 'capability').length,
  };

  return {
    workspacePath,
    baseCommit,
    workspaceFingerprint: sha1(fileHashes.sort().join('|')),
    nodes: cleaned,
    edges,
    stats,
  };
}

interface NodeIdentity {
  code: string;
  level: string;
  title: string;
  route: string;
  sourceRefs: string[];
  parentCode: string | null;
}

/**
 * 节点继承匹配（PRD §4.3.5，命中即停）：
 *  1. route 相同 且 source_refs 有交集；
 *  2. source_refs 有交集；
 *  3. 父节点 code 相同 且 normalize(title) 相同；
 *  4. 兜底：同层级同 code（生成规则稳定但证据路径变化时仍视为同一节点）。
 * claimed 防止上一版一个节点被多个候选重复认领。
 */
export function matchPreviousNode(
  previous: NodeIdentity[],
  candidate: NodeIdentity,
  claimed: Set<string> = new Set<string>(),
): NodeIdentity | null {
  const bind = (p: NodeIdentity) => {
    claimed.add(p.code);
    return p;
  };
  const sameLevel = previous.filter((p) => p.level === candidate.level && !claimed.has(p.code));
  const overlap = (p: NodeIdentity) => candidate.sourceRefs.some((r) => p.sourceRefs.includes(r));
  for (const p of sameLevel) {
    if (p.route && candidate.route && p.route === candidate.route && overlap(p)) return bind(p);
  }
  for (const p of sameLevel) if (overlap(p)) return bind(p);
  for (const p of sameLevel) {
    if (!candidate.parentCode || p.parentCode !== candidate.parentCode) continue;
    if (normalizeTitle(p.title) === normalizeTitle(candidate.title)) return bind(p);
  }
  for (const p of sameLevel) {
    if (p.code === candidate.code) return bind(p);
  }
  return null;
}

export function inheritNodeCodes(previous: NodeIdentity[], candidate: NodeIdentity): string {
  return matchPreviousNode(previous, candidate)?.code ?? candidate.code;
}

const normalizeTitle = (s: string) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

const levelRank = (level: string) => ({ menu: 0, page: 1, capability: 2, function: 3 })[level] ?? 9;

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 写入节点（事务）；返回 mapId 与统计。 */
function persistMap(
  opts: {
    mapId: string;
    projectId: string;
    productKey: string;
    testType: TestType;
    baseMapId?: string;
    diagnostics?: Record<string, unknown>;
  },
  parsed: ParsedMap,
): void {
  const db = getDb();
  const mapId = opts.mapId;
  const ts = now();
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE test_maps SET base_commit=?, workspace_fingerprint=?, node_count=?, page_count=?,
        function_count=?, capability_count=?, coverage_json=?, source_json=?, updated_at=?
       WHERE id = ?`,
    ).run(
      JSON.stringify(parsed.baseCommit),
      parsed.workspaceFingerprint,
      parsed.stats.nodes,
      parsed.stats.pages,
      parsed.stats.functions,
      parsed.stats.capabilities,
      JSON.stringify({
        nodes: parsed.stats.nodes,
        pages: parsed.stats.pages,
        functions: parsed.stats.functions,
        tested: 0,
        pageCoverage: 0,
      }),
      JSON.stringify({ workspacePath: parsed.workspacePath, generatedAt: ts, ...(opts.diagnostics ?? {}) }),
      ts,
      mapId,
    );

    // 继承基线：读取上一版节点与墓碑（显式 baseMapId 或同 scope 最近 published/stale 版本）
    const scopeKey = `project:${opts.projectId}`;
    let baseId = opts.baseMapId ?? '';
    if (!baseId) {
      const prevMap = db
        .prepare(
          `SELECT id FROM test_maps WHERE scope_key = ? AND test_type = ? AND id <> ? AND status IN ('published','stale')
           ORDER BY published_at DESC LIMIT 1`,
        )
        .get(scopeKey, opts.testType, mapId) as { id: string } | undefined;
      baseId = prevMap?.id ?? '';
    }
    const snapshot = loadManualSnapshot(baseId, opts.testType);
    const previousIdentity: NodeIdentity[] = snapshot.nodes.map((p) => ({
      code: p.code,
      level: p.level,
      title: p.title,
      route: p.route,
      sourceRefs: safeJson<string[]>(p.source_refs, []),
      parentCode: p.parent_code,
    }));

    const insert = db.prepare(
      `INSERT INTO test_map_nodes
       (id, test_type, map_id, parent_id, project_id, level, code, title, route, entry, description,
        source_refs, fingerprint, confidence, needs_review, origin, status, health, sort_order, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'untested', ?,?,?)`,
    );
    const idsByCandidateCode = new Map<string, string>();
    const idsByFinalCode = new Map<string, string>();
    const usedCodes = new Set<string>();
    const claimed = new Set<string>();
    const manualStats = { inherited: 0, reinserted: 0, tombstoned: 0, conflicts: 0 };
    const insertNode = (args: {
      id: string;
      parentId: string | null;
      level: string;
      code: string;
      title: string;
      route: string;
      entry: string;
      description: string;
      sourceRefs: string[];
      fingerprint: string;
      confidence: number;
      needsReview: boolean;
      origin: 'auto' | 'manual';
      status: 'active' | 'new';
      sortOrder: number;
    }) => {
      insert.run(
        args.id,
        opts.testType,
        mapId,
        args.parentId,
        opts.projectId,
        args.level,
        args.code,
        args.title,
        args.route,
        args.entry,
        args.description,
        JSON.stringify(args.sourceRefs),
        args.fingerprint,
        args.confidence,
        args.needsReview ? 1 : 0,
        args.origin,
        args.status,
        args.sortOrder,
        ts,
        ts,
      );
    };

    // 先写父节点（菜单），再页面/功能：按 sort_order 天然有序
    for (const node of parsed.nodes) {
      const matched = matchPreviousNode(previousIdentity, {
        code: node.code,
        level: node.level,
        title: node.title,
        route: node.route,
        sourceRefs: node.sourceRefs,
        parentCode: node.parentCode,
      }, claimed);
      let code = matched?.code || node.code;
      // 同版本内 code 唯一：同名功能点/按钮加序号，避免 UNIQUE(map_id,test_type,code) 冲突
      if (usedCodes.has(code)) {
        let i = 2;
        while (usedCodes.has(`${code}-${i}`)) i += 1;
        code = `${code}-${i}`;
      }
      usedCodes.add(code);

      // 墓碑命中：不复活、不入草稿、不生成任务（PRD §4.3.5）
      const tombstone = snapshot.tombstoneByCode.get(code);
      if (tombstone) {
        manualStats.tombstoned += 1;
        manualStats.conflicts += 1;
        writeTestAudit(opts.testType, 'map.manual_override_conflict', 'node', code, {
          mapId,
          code,
          reason: 'tombstone',
          tombstoneReason: tombstone.reason,
          replacedBy: tombstone.replaced_by,
        });
        continue;
      }

      // 人工值继承：以人工值为准，AI 冲突保留人工值并标 needs_review
      const manual = snapshot.manualByCode.get(code);
      let title = node.title;
      let description = node.description;
      let origin: 'auto' | 'manual' = 'auto';
      let needsReview = Boolean(node.needsReview);
      if (manual) {
        title = manual.title;
        description = manual.description || node.description;
        origin = 'manual';
        manualStats.inherited += 1;
        if (normalizeTitle(node.title) !== normalizeTitle(manual.title)) {
          needsReview = true;
          manualStats.conflicts += 1;
          writeTestAudit(opts.testType, 'map.manual_override_conflict', 'node', code, {
            mapId,
            code,
            field: 'title',
            manual: manual.title,
            ai: node.title,
          });
        }
      }

      const id = uuidv4();
      const parentId = node.parentCode ? idsByCandidateCode.get(node.parentCode) ?? null : null;
      insertNode({
        id,
        parentId,
        level: node.level,
        code,
        title,
        route: node.route,
        entry: node.entry,
        description,
        sourceRefs: node.sourceRefs,
        fingerprint: node.fingerprint,
        confidence: origin === 'manual' ? 1 : node.confidence,
        needsReview,
        origin,
        status: matched ? 'active' : 'new',
        sortOrder: node.sortOrder,
      });
      idsByCandidateCode.set(node.code, id);
      idsByFinalCode.set(code, id);
    }

    // 人工新增/拆分的节点静态解析不会再产出：按 code 原样克隆进新版本（仅非墓碑、非废弃）
    const manualPrev = snapshot.nodes
      .filter((n) => n.origin === 'manual' && n.status !== 'deprecated')
      .sort((a, b) => levelRank(a.level) - levelRank(b.level) || a.sort_order - b.sort_order);
    for (const prev of manualPrev) {
      if (usedCodes.has(prev.code) || snapshot.tombstoneByCode.has(prev.code)) continue;
      const parentId = prev.parent_code ? idsByFinalCode.get(prev.parent_code) ?? null : null;
      const id = uuidv4();
      insertNode({
        id,
        parentId,
        level: prev.level,
        code: prev.code,
        title: prev.title,
        route: prev.route,
        entry: `${prev.route || prev.title} → ${prev.title}（人工）`,
        description: prev.description,
        sourceRefs: safeJson<string[]>(prev.source_refs, []),
        fingerprint: prev.fingerprint,
        confidence: 1,
        needsReview: Boolean(prev.needs_review),
        origin: 'manual',
        status: 'active',
        sortOrder: prev.sort_order,
      });
      usedCodes.add(prev.code);
      idsByFinalCode.set(prev.code, id);
      manualStats.reinserted += 1;
    }

    // 能力图边：capability --covers--> page/function（两端节点必须已落库）
    const edgeInsert = db.prepare(
      `INSERT OR IGNORE INTO test_map_edges (id, test_type, map_id, from_node_id, to_node_id, type, created_at)
       VALUES (?,?,?,?,?,?,?)`,
    );
    for (const edge of parsed.edges) {
      const fromId = idsByCandidateCode.get(edge.fromCode);
      const toId = idsByCandidateCode.get(edge.toCode);
      if (!fromId || !toId) continue;
      edgeInsert.run(uuidv4(), opts.testType, mapId, fromId, toId, edge.type, ts);
    }

    // 人工继承统计并入 source_json，便于地图页与审计复核
    const curSource = db.prepare('SELECT source_json FROM test_maps WHERE id = ?').get(mapId) as
      | { source_json: string }
      | undefined;
    db.prepare('UPDATE test_maps SET source_json = ? WHERE id = ?').run(
      JSON.stringify({ ...safeJson<Record<string, unknown>>(curSource?.source_json, {}), manual: manualStats }),
      mapId,
    );

    db.prepare(`UPDATE test_maps SET status='draft', updated_at=? WHERE id=?`).run(ts, mapId);
  });
  tx();
}

/** 启动分析：先建 job 与 mapId 占位，异步跑解析。返回 job 视图（立即可用于订阅）。 */
/**
 * 性能地图分析（§4.14.2 / FR-PERF-01）：静态发现服务与 API，再由 buildPerformanceMap 落 draft 版本。
 * 不复用 UI 地图的 persistMap（层级/字段语义不同）；事务节点暂不自动生成，由人工/APM 证据补录。
 */
function startPerformanceAnalyze(opts: AnalyzeMapOptions, project: ProjectRow): AnalysisJobView {
  const job: JobInternal = {
    jobId: uuidv4(),
    mapId: '', // 地图行由 buildPerformanceMap 创建后回填，避免像 UI 分析那样预插一条空版本
    projectId: project.id,
    productKey: project.product_key ?? '',
    testType: 'performance',
    status: 'running',
    phase: '排队',
    progress: 0,
    nodeCount: 0,
    error: '',
    startedAt: now(),
    endedAt: '',
    listeners: new Set(),
  };
  jobs.set(job.jobId, job);
  void runPerformanceAnalyze(job, opts, project).catch((e) => {
    job.status = 'failed';
    job.error = e instanceof Error ? e.message : String(e);
    job.endedAt = now();
    emitJob(job);
  });
  return job;
}

async function runPerformanceAnalyze(job: JobInternal, opts: AnalyzeMapOptions, project: ProjectRow): Promise<void> {
  progress(job, '发现服务与 API', 15);
  const found = await withAnalysisDeadline(discoverPerformanceNodes(project.id), project.id, opts.createdBy ?? 'agent');
  if (found.nodes.length === 0) {
    throw new Error('未发现可分析的性能节点：工作空间需包含 OpenAPI/Swagger 文档，或使用 express/koa/fastify 的后端路由文件');
  }
  progress(job, '生成性能地图版本', 70);
  const built = buildPerformanceMap({
    projectId: project.id,
    productKey: project.product_key ?? '',
    createdBy: opts.createdBy ?? 'agent',
    nodes: found.nodes,
  });
  job.mapId = built.mapId;
  job.nodeCount = built.nodeCount;
  job.status = 'done';
  job.phase = JOB_PHASES.done;
  job.progress = 100;
  job.endedAt = now();
  emitJob(job);
}

export function startAnalyze(opts: AnalyzeMapOptions): AnalysisJobView {
  const db = getDb();
  const testType: TestType = (TEST_TYPES as readonly string[]).includes(opts.testType ?? 'ui')
    ? ((opts.testType ?? 'ui') as TestType)
    : 'ui';
  const project = loadProject(opts.projectId);
  if (testType === 'performance') return startPerformanceAnalyze(opts, project);
  const jobId = uuidv4();
  const mapId = uuidv4();
  // 先落 building 行：分析失败时仍能在列表里看到 failed 版本与错误原因（PRD 状态机）
  const scopeKey = `project:${project.id}`;
  const versionSeq =
    (db.prepare('SELECT COUNT(*) AS c FROM test_maps WHERE scope_key = ? AND test_type = ?').get(scopeKey, testType) as {
      c: number;
    }).c + 1;
  const stamp = new Date();
  const version = `v${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}-${versionSeq}`;
  const ts = now();
  db.prepare(
    `INSERT INTO test_maps
     (id, test_type, product_key, project_id, map_scope, scope_key, is_active, status, version,
      base_commit, workspace_fingerprint, default_project_id, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,0,'building',?,'{}','',?,?,?,?)`,
  ).run(mapId, testType, project.product_key ?? '', project.id, 'project', scopeKey, version, project.id, opts.createdBy ?? 'agent', ts, ts);

  const job: JobInternal = {
    jobId,
    mapId,
    projectId: project.id,
    productKey: project.product_key ?? '',
    testType,
    status: 'running',
    phase: '排队',
    progress: 0,
    nodeCount: 0,
    error: '',
    startedAt: now(),
    endedAt: '',
    listeners: new Set(),
  };
  jobs.set(jobId, job);
  void runAnalyze(job, opts, project).catch((e) => {
    job.status = 'failed';
    job.error = e instanceof Error ? e.message : String(e);
    job.endedAt = now();
    emitJob(job);
    try {
      db.prepare(`UPDATE test_maps SET status='failed', error=?, updated_at=? WHERE id=?`).run(job.error, now(), mapId);
    } catch {
      /* 忽略二次失败 */
    }
  });
  return job;
}

async function runAnalyze(job: JobInternal, opts: AnalyzeMapOptions, project: ProjectRow): Promise<void> {
  const db = getDb();
  progress(job, JOB_PHASES.discover, 10);
  const parsed = await withAnalysisDeadline(parseWorkspaceMap(project.id), project.id, opts.createdBy ?? 'agent');
  // T06503：静态解析后先做节点/估算 token 预算闸门，再进入 AI 补全（超限即中止并保留 failed 原因）
  assertAnalysisBudget(project.id, parsed.nodes.length, parsed.nodes.length * 400, opts.createdBy ?? 'agent');

  progress(job, JOB_PHASES.parse, 40);
  progress(job, JOB_PHASES.functions, 55);

  progress(job, JOB_PHASES.ai, 60);
  const ai = await withAnalysisDeadline(enrichNodesWithAi(parsed.nodes, project.name), project.id, opts.createdBy ?? 'agent');

  progress(job, JOB_PHASES.evidence, 75);
  const evidence = validateEvidenceAgainstWorkspace(parsed.nodes, parsed.workspacePath);
  parsed.stats = {
    nodes: parsed.nodes.length,
    menus: parsed.nodes.filter((n) => n.level === 'menu').length,
    pages: parsed.nodes.filter((n) => n.level === 'page').length,
    functions: parsed.nodes.filter((n) => n.level === 'function').length,
    capabilities: parsed.nodes.filter((n) => n.level === 'capability').length,
  };

  progress(job, JOB_PHASES.persist, 90);
  persistMap(
    {
      mapId: job.mapId,
      projectId: project.id,
      productKey: project.product_key ?? '',
      testType: job.testType,
      baseMapId: opts.baseMapId,
      diagnostics: {
        ai: { used: ai.aiUsed, patched: ai.patched, reason: ai.reason },
        evidence: { dropped: evidence.dropped, weak: evidence.weak },
      },
    },
    parsed,
  );
  const mapId = job.mapId;

  const count = (db.prepare('SELECT COUNT(*) AS c FROM test_map_nodes WHERE map_id = ?').get(mapId) as { c: number }).c;
  job.nodeCount = count;
  job.status = 'done';
  job.phase = JOB_PHASES.done;
  job.progress = 100;
  job.endedAt = now();
  emitJob(job);
  notifyJobDone(job);
}

/** 分析完成通知（SSE 关闭 + ChangeBus 刷新由路由层负责，此处只广播 job）。 */
function notifyJobDone(job: JobInternal): void {
  mapAnalyzeEvents.emit(`done:${job.jobId}`, job);
}

export function getJob(jobId: string): AnalysisJobView | null {
  const job = jobs.get(jobId);
  if (!job) return null;
  const view: AnalysisJobView = { ...job };
  delete (view as unknown as { listeners?: unknown }).listeners;
  return view;
}

export function subscribeJob(jobId: string, listener: (view: AnalysisJobView) => void): () => void {
  const job = jobs.get(jobId);
  if (!job) return () => {};
  job.listeners.add(listener);
  return () => job.listeners.delete(listener);
}

/** 读取地图列表（按项目/产品/状态/类型过滤；默认同项目）。 */
export function listMaps(filter: { projectId?: string; productKey?: string; mapScope?: string; testType?: TestType; status?: string; limit?: number; includeHidden?: boolean }): unknown[] {
  const db = getDb();
  const where: string[] = [];
  const args: unknown[] = [];
  // T06481：测试菜单默认只展示活跃项目的资产；历史沉淀/归档项目需从历史资产页/归档 sheet 查看
  if (!filter.includeHidden) {
    where.push("(m.project_id IS NULL OR EXISTS (SELECT 1 FROM projects pv WHERE pv.id = m.project_id AND COALESCE(pv.history_at,'') = '' AND pv.archived = 0))");
  }
  if (filter.projectId) {
    where.push('m.project_id = ?');
    args.push(filter.projectId);
  }
  // T06854：产品维度按 product_key 拉产品地图（map_scope='product'），与项目维度互斥
  if (filter.productKey) {
    where.push("m.map_scope = 'product' AND m.product_key = ?");
    args.push(filter.productKey);
  }
  if (filter.mapScope === 'project' || filter.mapScope === 'product') {
    where.push('m.map_scope = ?');
    args.push(filter.mapScope);
  }
  if (filter.testType) {
    where.push('m.test_type = ?');
    args.push(filter.testType);
  }
  if (filter.status) {
    where.push('m.status = ?');
    args.push(filter.status);
  }
  const sql = `SELECT m.*, p.name AS project_name FROM test_maps m
    LEFT JOIN projects p ON p.id = m.project_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY m.created_at DESC LIMIT ?`;
  args.push(Math.min(Math.max(filter.limit ?? 50, 1), 200));
  return db.prepare(sql).all(...args);
}

export function getMap(mapId: string): Record<string, unknown> | null {
  const db = getDb();
  const row = db.prepare('SELECT m.*, p.name AS project_name FROM test_maps m LEFT JOIN projects p ON p.id = m.project_id WHERE m.id = ?').get(mapId) as
    | Record<string, unknown>
    | undefined;
  return row ?? null;
}

export function getMapNodes(mapId: string, testType?: TestType): Array<Record<string, unknown>> {
  const db = getDb();
  const args: unknown[] = [mapId];
  let sql = 'SELECT * FROM test_map_nodes WHERE map_id = ?';
  if (testType) {
    sql += ' AND test_type = ?';
    args.push(testType);
  }
  sql += ' ORDER BY sort_order ASC, code ASC';
  return db.prepare(sql).all(...args) as Array<Record<string, unknown>>;
}

/* ------------------------------------------------------------------ *
 * T06472（M1.3）：双地图版本发布事务与差异对比
 * ------------------------------------------------------------------ */



/**
 * 发布地图版本（PRD §4.3.2 第 9 步）：
 * BEGIN IMMEDIATE → 本版本必须 draft → 同 scope+testType 旧 active 置 archived/0
 * → 本版本 published/active=1 → 审计 → 提交；任一步失败整体回滚。
 */
export function publishMap(mapId: string, actor = 'local'): Record<string, unknown> {
  const db = getDb();
  const map = getMap(mapId);
  if (!map) throw new TestMapError('TEST_404_MAP', `地图不存在：${mapId}`);
  const testType = map.test_type as TestType;
  if (map.status !== 'draft') {
    throw new TestMapError('TEST_422_STATE', `仅草稿版本可发布，当前状态：${String(map.status)}`);
  }
  const tx = db.transaction(() => {
    const ts = now();
    db.prepare(
      `UPDATE test_maps SET is_active = 0, status = 'archived', updated_at = ?
       WHERE scope_key = ? AND test_type = ? AND is_active = 1 AND id <> ?`,
    ).run(ts, String(map.scope_key), testType, mapId);
    db.prepare(
      `UPDATE test_maps SET status = 'published', is_active = 1, published_at = ?, updated_at = ? WHERE id = ?`,
    ).run(ts, ts, mapId);
    writeTestAudit(testType, 'map.publish', 'map', mapId, { version: map.version, actor, scopeKey: map.scope_key });
  });
  try {
    tx.immediate();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/UNIQUE constraint failed/i.test(msg)) {
      throw new TestMapError('TEST_409_MAP_ACTIVE_EXISTS', '同一范围已存在生效版本，并发发布被拒绝');
    }
    throw e;
  }
  return getMap(mapId) ?? {};
}

/** 版本差异（PRD FR-MAP-06）：按 node_code 对比新增/删除/改名/路由变更。 */
export function diffMaps(mapId: string, baseId: string): {
  added: Array<{ code: string; title: string; level: string }>;
  removed: Array<{ code: string; title: string; level: string }>;
  renamed: Array<{ code: string; from: string; to: string }>;
  routeChanged: Array<{ code: string; from: string; to: string }>;
} {
  const current = getMapNodes(mapId);
  const base = getMapNodes(baseId);
  if (current.length === 0 && base.length === 0) throw new TestMapError('TEST_404_MAP', '版本不存在或为空');
  const baseByCode = new Map(base.map((n) => [String(n.code), n]));
  const currentCodes = new Set(current.map((n) => String(n.code)));
  const added = current
    .filter((n) => !baseByCode.has(String(n.code)))
    .map((n) => ({ code: String(n.code), title: String(n.title), level: String(n.level) }));
  const removed = base
    .filter((n) => !currentCodes.has(String(n.code)))
    .map((n) => ({ code: String(n.code), title: String(n.title), level: String(n.level) }));
  const renamed: Array<{ code: string; from: string; to: string }> = [];
  const routeChanged: Array<{ code: string; from: string; to: string }> = [];
  for (const cur of current) {
    const prev = baseByCode.get(String(cur.code));
    if (!prev) continue;
    if (String(prev.title) !== String(cur.title)) {
      renamed.push({ code: String(cur.code), from: String(prev.title), to: String(cur.title) });
    }
    if (String(prev.route) !== String(cur.route)) {
      routeChanged.push({ code: String(cur.code), from: String(prev.route), to: String(cur.route) });
    }
  }
  return { added, removed, renamed, routeChanged };
}
