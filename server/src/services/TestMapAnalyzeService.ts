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
import { promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection';
import { discoverNestedRepos, type NestedRepo } from './nestedRepos';
import { AIService } from './AIService';
import { ConfigService } from './ConfigService';
import { TEST_TYPES, normalizeNodeKey, type TestType } from '../domain/testEnums';
import { assertAnalysisBudget, getTestBudget, withAnalysisDeadline } from './TestBudgetService'; // T06503：分析预算/超时熔断
import { discoverPerformanceNodes } from './TestPerformanceAnalyzeService'; // §4.14.2：性能地图服务/API 发现
import { buildPerformanceMap } from './TestPerformanceService'; // 性能地图持久化（循环引用仅发生在函数体内调用，模块初始化期无求值）
import {
  loadManualSnapshot,
  writeTestAudit,
  TestMapError,
} from './TestMapService';
// T08887：PRD 功能点拆分（只读 PRD 生成测试点，与页面级拆分并列的第二条通道）
import { buildPrdPointMap } from './TestPrdPointsService';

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
  /** T08714：拆分范围（UI 地图必填并会在 startAnalyze 内校验；性能地图忽略） */
  scope?: UiMapScope;
}

interface JobInternal extends AnalysisJobView {
  listeners: Set<(view: AnalysisJobView) => void>;
}

/** 内存 job 注册表（单进程单用户，与 ChangeBus 同口径）。 */
const jobs = new Map<string, JobInternal>();
/** 分析进度事件：SSE 路由按 jobId 过滤。 */
export const mapAnalyzeEvents = new EventEmitter();
mapAnalyzeEvents.setMaxListeners(50);

/** 固定并发窗口执行异步任务，结果按入参顺序返回（避免大工程逐文件串行读盘把分析拖成分钟级）。 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const width = Math.max(1, Math.min(limit, items.length || 1));
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: width }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Promise 超时兜底：到点返回 fallback；底层 promise 的异常由调用方预先 catch，避免未处理拒绝。 */
function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), Math.max(0, ms));
    promise.then(
      (value) => { if (timer) clearTimeout(timer); resolve(value); },
      () => { if (timer) clearTimeout(timer); resolve(fallback); },
    );
  });
}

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
  /** 解析口径诊断（如大型工程按预算抽样），随 source_json 落库 */
  diagnostics?: Record<string, unknown>;
}

/**
 * T08714：UI 地图拆分范围。
 * - prd：按所选 PRD 文档划定最小可行范围（非产品类项目的唯一通道）
 * - workspace：整工作空间全量拆分（仅绑定了产品标签的项目可用）
 */
export interface UiMapScope {
  /**
   * prd        ：页面级拆分（扫工作空间路由/页面，再用 PRD 词表裁剪）——只适用于 PRD 覆盖到具体页面的前端需求；
   * prd-points ：功能点级拆分（T08887，只读 PRD，按章节/异常/检查项/AC 生成测试点）——适用于「不新增页面」的后端业务 PRD；
   * workspace  ：整工作空间全量拆分（仅已绑定产品标签的项目）。
   */
  mode: 'prd' | 'prd-points' | 'workspace';
  prdId?: string;
  prdFilename?: string;
  prdText?: string;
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

/** 直接读 .git/HEAD 与 ref 文件，避免在大仓库上为 7 个子仓反复 spawn git（实测单次 1.5~12s）。 */
async function readGitHead(repoPath: string): Promise<string> {
  try {
    let gitDir = path.join(repoPath, '.git');
    const st = await fs.stat(gitDir).catch(() => null);
    if (!st) return '';
    if (st.isFile()) {
      // worktree/submodule 的 .git 是 `gitdir: <path>` 文本文件
      const link = await fs.readFile(gitDir, 'utf8').catch(() => '');
      const m = /^gitdir:\s*(.+)$/m.exec(link);
      if (!m) return '';
      gitDir = path.resolve(repoPath, m[1].trim());
    }
    const head = (await fs.readFile(path.join(gitDir, 'HEAD'), 'utf8').catch(() => '')).trim();
    if (!head) return '';
    if (!head.startsWith('ref:')) return /^[0-9a-f]{40,64}$/i.test(head) ? head : '';
    const ref = head.slice(4).trim();
    if (!ref || ref.includes('..')) return '';
    const sha = (await fs.readFile(path.join(gitDir, ref), 'utf8').catch(() => '')).trim();
    if (/^[0-9a-f]{40,64}$/i.test(sha)) return sha;
    const packed = await fs.readFile(path.join(gitDir, 'packed-refs'), 'utf8').catch(() => '');
    const line = packed.split('\n').find((l) => l.endsWith(` ${ref}`));
    return line ? line.split(' ')[0].trim() : '';
  } catch {
    return '';
  }
}

/** 读取各仓库 HEAD；无 git 的目录跳过，不阻断地图生成。纯读文件，不 spawn 子进程。 */
async function readBaseCommits(repos: NestedRepo[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const shas = await Promise.all(repos.map((repo) => readGitHead(repo.absPath)));
  repos.forEach((repo, i) => {
    if (shas[i]) out[repo.subPath || '.'] = shas[i];
  });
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
  /** 标题证据强度：strong=页面注释/标题直接给出，weak=文件名兜底 */
  quality?: 'strong' | 'weak';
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
  return `${base}/${child}`.replaceAll(/\/{2,}/g, '/') || '/';
}

const vuePageKey = (route: string) =>
  route
    .replace(/^\//, '')
    .replaceAll(/[/:]+/g, '-')
    .replaceAll(/[^\w-]/g, '') || 'home';

/**
 * 解析 vue-router 静态路由（`const routes = [...]`）：只取有 meta.title 且非 hidden 的记录。
 * 分组优先用 meta.group（Element Plus 后台侧栏约定），无分组归「其他页面」；
 * 支持主布局 children 嵌套；动态详情页（hidden: true）不建页面节点，避免把 :id 当页面。
 */
export function parseVueRoutes(source: string): VueGroupDef[] {
  // 兼容 `const routes = [...]`、`const routes: RouteRecordRaw[] = [...]`，
  // 以及 vue-element-admin 旧版 `export const constantRouterMap = [...]`。
  let routesAt = source.search(/const\s+routes\s*(?::[^=]+)?=\s*\[/);
  if (routesAt < 0) {
    routesAt = source.search(/export\s+const\s+\w*[Rr]out\w*\s*(?::[^=]+)?=\s*\[/);
  }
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
    const metaTitle = /(?:^|[,{\s])title:\s*['"]([^'"]+)['"]/.exec(meta)?.[1] ?? '';
    // 旧版 vue-router 常用中文 name 当菜单名（BEMP/MengJu）；英文 name 多为技术路由名，不作标题
    const nameTitle = /(?:^|[,{\s])name:\s*['"]([^'"]+)['"]/.exec(own)?.[1] ?? '';
    const title = metaTitle || (/[\u4e00-\u9fa5]/.test(nameTitle) ? nameTitle : '');
    const group = /(?:^|[,{\s])group:\s*['"]([^'"]+)['"]/.exec(meta)?.[1] ?? '';
    // hidden 既可能写在 meta 里，也可能写在路由对象顶层
    const hidden = /\bhidden:\s*true/.test(own);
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
  let abs: string;
  if (importPath.startsWith('@/')) {
    abs = path.join(srcRoot, importPath.slice(2));
  } else if (importPath.startsWith('@views/')) {
    // BEMP webpack 别名：@views -> src/views
    abs = path.join(srcRoot, 'views', importPath.slice('@views/'.length));
  } else {
    abs = path.resolve(path.dirname(routerFile), importPath);
  }
  if (!path.extname(abs)) abs += '.vue';
  return abs;
}

/**
 * 解析「路由 → 组件」映射表（vue-element-admin 系常见，如 BEMP 的 src/api/index.js）：
 *   `'/be/barter/xx': () => import('@views/bizViews/...vue')`
 * 这类工程的路由由服务端菜单动态注入，静态 router 只有登录壳；这张表才是页面事实来源。
 */
export function parseVueRouteMap(source: string): Array<{ route: string; componentFile: string }> {
  const out = new Map<string, string>();
  const re = /(['"])(\/[^'"\n]+)\1\s*:\s*(?:\(\s*\)\s*=>\s*)?import\(\s*(?:\/\*[\s\S]{0,200}?\*\/\s*)?(['"`])([^'"`]+)\3\s*\)/g;
  for (const m of source.matchAll(re)) {
    // 整行被注释掉的映射不是事实：跳过 // 开头的条目
    const lineStart = source.lastIndexOf('\n', m.index ?? 0) + 1;
    const beforeMatch = source.slice(lineStart, m.index ?? 0).trimStart();
    if (beforeMatch.startsWith('//')) continue;
    out.set(m[2], m[4]);
  }
  return [...out.entries()].map(([route, componentFile]) => ({ route, componentFile }));
}

/**
 * 解析旧版 Vue 中文语言包（BEMP：static/locale/lang/zh-CN.js 的嵌套对象）。
 * 只提取 `a.b.c: "文案"` 形式，够把 h-ui 组件的 $t('m.i...') 还原成可读标题。
 */
export function parseFlatJsStrings(source: string): Map<string, string> {
  const out = new Map<string, string>();
  const exportAt = source.search(/export\s+default\s*\{/);
  let i = exportAt >= 0 ? source.indexOf('{', exportAt) : source.indexOf('{');
  if (i < 0) return out;
  const stack: string[] = [];
  let pendingKey = '';
  let afterColon = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i);
      i = nl < 0 ? source.length : nl + 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      let value = '';
      i += 1;
      while (i < source.length) {
        const c = source[i];
        if (c === '\\') { value += source[i + 1] ?? ''; i += 2; continue; }
        if (c === quote) { i += 1; break; }
        value += c;
        i += 1;
      }
      if (afterColon && pendingKey) {
        out.set([...stack, pendingKey].filter(Boolean).join('.'), value);
      } else if (!afterColon) {
        pendingKey = value;
      }
      pendingKey = '';
      afterColon = false;
      continue;
    }
    if (ch === '{') {
      stack.push(pendingKey);
      pendingKey = '';
      afterColon = false;
      i += 1;
      continue;
    }
    if (ch === '}') {
      stack.pop();
      pendingKey = '';
      afterColon = false;
      i += 1;
      continue;
    }
    if (ch === ':') { afterColon = true; i += 1; continue; }
    if (ch === ',') { pendingKey = ''; afterColon = false; i += 1; continue; }
    if (/\s/.test(ch)) { i += 1; continue; }
    let j = i;
    while (j < source.length && /[\w$@\-.]/.test(source[j])) j += 1;
    if (j > i) { pendingKey = source.slice(i, j); i = j; continue; }
    i += 1;
  }
  return out;
}

/** 页面文件首选标题证据：<template> 前的中文注释（BEMP 每个页面首行形如 <!--保证增信申请查询-->）。 */
function vuePageTitleOf(content: string): { title: string; strong: boolean } {
  const templateAt = content.search(/<template\b/i);
  // 只看 <template> 之前的注释：模板内部的 <!--查询表单--> 是区块注释，不是页面标题
  const head = templateAt > 0 ? content.slice(0, templateAt) : '';
  for (const m of head.matchAll(/<!--([\s\S]{0,200}?)-->/g)) {
    const text = stripHtml(m[1] ?? '')
      .replaceAll(/(?:^[\s*=\-—~]+)|(?:[\s*=\-—~]+$)/g, '')
      .trim();
    if (text && text.length <= 40 && /[\u4e00-\u9fa5]/.test(text) && !/[{}<>?]/.test(text)) {
      return { title: text, strong: true };
    }
  }
  const h1 = /<h1\b[^>]*>([\s\S]{0,120}?)<\/h1>/i.exec(content)?.[1] ?? '';
  const hText = stripHtml(h1).trim();
  if (hText && hText.length <= 30 && /[\u4e00-\u9fa5]/.test(hText) && !/[{}?]/.test(hText)) {
    return { title: hText, strong: true };
  }
  return { title: '', strong: false };
}

/** 读取路由映射表里的模块中文注释（BEMP 用「be模块」注释分段），拿不到就用段名 + 模块。 */
function vueRouteMapModuleLabel(segment: string, source: string): string {
  const escaped = segment.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`/\\*+[^*\\n]*?\\b${escaped}\\s*模块`, 'i');
  return re.test(source) ? `${segment}模块` : `${segment} 模块`;
}

interface VueRouteMapBuildResult {
  groups: VueGroupDef[];
  candidates: number;
  resolved: number;
  sampled: number;
  /** PRD 预收敛结果；未触发收敛时为 undefined */
  pruned?: {
    totalModules: number;
    keptModules: number;
    droppedEntries: number;
  };
}

/**
 * 把「路由 → 组件」映射表收敛成「模块 → 页面」。
 * 大型老工程（BEMP 有 ~990 个页面）远超分析预算，因此按模块轮转抽样：
 * 每个模块先选标题证据强的页面，再均分剩余名额，保证所有业务模块都有覆盖。
 */
export async function buildVueRouteMapGroups(
  entries: Array<{ route: string; componentFile: string }>,
  opts: {
    routeMapFile: string; srcRoot: string; pageCap: number; routeMapSource?: string; fast?: boolean;
    /** PRD 范围词：先按模块收敛，避免为明确不相关的模块做 stat/读正文。 */
    prdTerms?: string[];
    prdText?: string;
  },
): Promise<VueRouteMapBuildResult> {
  const candidateTotal = entries.length;
  // PRD 模式先按模块名收敛；与调用方后续的模块过滤同一口径。
  // 没有任何模块命中时保留全量，避免 PRD 只写了页面名、没写模块名时漏页。
  // T087xx：模块判据同时接受「模块标签」「模块英文段」「该模块下任一静态路由路径」，
  // 防止 PRD 只写页面路径时把整模块静默丢掉；收敛结果带 pruned 统计供诊断。
  let pruned: VueRouteMapBuildResult['pruned'];
  if (opts.prdTerms?.length) {
    const segmentLabels = new Map<string, string>();
    const routesBySegment = new Map<string, string[]>();
    for (const entry of entries) {
      const segment = entry.route.split('/').filter(Boolean)[0] || 'root';
      if (!segmentLabels.has(segment)) {
        segmentLabels.set(segment, vueRouteMapModuleLabel(segment, opts.routeMapSource ?? ''));
      }
      const list = routesBySegment.get(segment) ?? [];
      const route = entry.route.toLowerCase();
      list.push(route);
      // 动态路由（/queue/:id）取静态前缀，PRD 里通常只写 /queue
      const staticPrefix = route.split('/:')[0];
      if (staticPrefix.length >= 4 && staticPrefix !== route) list.push(staticPrefix);
      routesBySegment.set(segment, list);
    }
    const prdLower = (opts.prdText ?? '').toLowerCase();
    // 至少两级路径（/ce/c、/test/map）才算定向证据；单级 /test 会命中整个站点的路由前缀。
    const pathTerms = opts.prdTerms.filter((t) => t.startsWith('/') && t.length >= 4 && t.split('/').filter(Boolean).length >= 2);
    const hitSegments = new Set<string>();
    for (const [segment, rawLabel] of segmentLabels) {
      const label = rawLabel.trim().toLowerCase();
      const labelUsable = label.length >= 2;
      const routes = routesBySegment.get(segment) ?? [];
      const segmentKey = segment.toLowerCase();
      const hit = (labelUsable && opts.prdTerms.some((t) => t.length >= 4 && label.includes(t)))
        || (labelUsable && !PRD_TERM_STOP.has(label) && prdLower.includes(label))
        || (labelUsable && prdScopeScore(label, opts.prdTerms) >= 6)
        || (segmentKey.length >= 4 && prdLower.includes(segmentKey))
        || pathTerms.some((t) => routes.some((r) => r.startsWith(t) || (r.length >= 5 && t.startsWith(r))));
      if (hit) hitSegments.add(segment);
    }
    if (hitSegments.size > 0 && hitSegments.size < segmentLabels.size) {
      const before = entries.length;
      entries = entries.filter((entry) => hitSegments.has(entry.route.split('/').filter(Boolean)[0] || 'root'));
      pruned = {
        totalModules: segmentLabels.size,
        keptModules: hitSegments.size,
        droppedEntries: before - entries.length,
      };
    }
  }
  const groups = new Map<string, { key: string; label: string; pages: VuePageDef[] }>();
  const order: string[] = [];
  let resolved = 0;
  // 大型工程（BEMP ~990 条）逐条读正文在慢盘上要一分多钟：只 stat 判存在，标题先用文件名兜底，
  // 等调用方按预算抽样后再对选中的几百页读正文并补中文标题。小工程仍走全量读，保留强标题优先。
  const fastMode = opts.fast ?? entries.length > 200;
  if (fastMode) {
    const existing = await mapWithConcurrency(entries, 24, async (entry) => {
      const abs = resolveVueComponent(opts.routeMapFile, opts.srcRoot, entry.componentFile);
      const relToSrc = path.relative(opts.srcRoot, abs);
      if (relToSrc.startsWith('..') || path.isAbsolute(relToSrc)) return null;
      const ok = await fs.access(abs).then(() => true).catch(() => false);
      return ok ? { entry, abs } : null;
    });
    for (const item of existing) {
      if (!item) continue;
      const { entry, abs } = item;
      resolved += 1;
      const segment = entry.route.split('/').filter(Boolean)[0] || 'root';
      if (!groups.has(segment)) {
        order.push(segment);
        groups.set(segment, {
          key: `vue-module-${sha1(segment).slice(0, 8)}`,
          label: vueRouteMapModuleLabel(segment, opts.routeMapSource ?? ''),
          pages: [],
        });
      }
      groups.get(segment)!.pages.push({
        key: vuePageKey(entry.route),
        label: humanizeUiName(path.basename(abs)).slice(0, 40),
        route: entry.route,
        componentFile: entry.componentFile,
        quality: 'weak',
      });
    }
  } else {
    const loaded = await mapWithConcurrency(entries, 12, async (entry) => {
      const abs = resolveVueComponent(opts.routeMapFile, opts.srcRoot, entry.componentFile);
      const relToSrc = path.relative(opts.srcRoot, abs);
      if (relToSrc.startsWith('..') || path.isAbsolute(relToSrc)) return null;
      const content = await fs.readFile(abs, 'utf8').catch(() => '');
      if (!content) return null;
      return { entry, abs, content };
    });
    for (const item of loaded) {
      if (!item) continue;
      const { entry, abs, content } = item;
      resolved += 1;
      const segment = entry.route.split('/').filter(Boolean)[0] || 'root';
      if (!groups.has(segment)) {
        order.push(segment);
        groups.set(segment, {
          key: `vue-module-${sha1(segment).slice(0, 8)}`,
          label: vueRouteMapModuleLabel(segment, opts.routeMapSource ?? ''),
          pages: [],
        });
      }
      const evidence = vuePageTitleOf(content);
      const fallback = humanizeUiName(path.basename(abs));
      groups.get(segment)!.pages.push({
        key: vuePageKey(entry.route),
        label: (evidence.title || fallback).slice(0, 40),
        route: entry.route,
        componentFile: entry.componentFile,
        quality: evidence.strong ? 'strong' : 'weak',
      });
    }
  }

  // 模块轮转抽样：强标题优先，保证小模块不被大模块挤掉
  for (const segment of order) {
    groups.get(segment)!.pages.sort((a, b) =>
      (a.quality === b.quality ? 0 : a.quality === 'strong' ? -1 : 1) || a.route.localeCompare(b.route));
  }
  const selected: VuePageDef[][] = order.map(() => []);
  let take = Math.max(0, opts.pageCap);
  while (take > 0) {
    let progressed = false;
    for (let i = 0; i < order.length && take > 0; i += 1) {
      const next = groups.get(order[i])!.pages[selected[i].length];
      if (!next) continue;
      selected[i].push(next);
      take -= 1;
      progressed = true;
    }
    if (!progressed) break;
  }

  const resultGroups: VueGroupDef[] = order
    .map((segment, i) => ({ ...groups.get(segment)!, pages: selected[i] }))
    .filter((g) => g.pages.length > 0);
  const sampled = resultGroups.reduce((n, g) => n + g.pages.length, 0);
  return { groups: resultGroups, candidates: candidateTotal, resolved, sampled, pruned };
}

/** 分析节点预算：与 assertAnalysisBudget 同口径（节点数 / 每节点 400 token 估算取更严者）。 */
function analysisNodeBudget(): number {
  try {
    const cfg = getTestBudget();
    return Math.max(30, Math.min(cfg.analysisMaxNodes, Math.floor(cfg.analysisMaxTokens / 400)));
  } catch {
    return 500;
  }
}

/**
 * T08714：PRD 精准拆分——把 PRD 原文转成「匹配词表」。
 * 只取标题行 / 列表项 / 表格行 / 短行里的短语与显式路径，正文长句不参与：
 * 否则「用户/支持/管理」这类高频词会让任意页面都算命中，范围退化成全量。
 *
 * T08887：删掉「长句切 4 字片段」这一层——实测 BEMP12 迭代 PRD 切出 3627 个词，
 * 其中大量是「客户信息 / 合并记录 / 业务处理」这类跨场景泛词，323 个页面里有 100 个被
 * 判成命中（实际业务是客户号合并，命中页里全是以物抵债、贴现批次等无关页面）。
 * 现在只保留「整段短语」证据：结构化行里长度 2~12 的完整中文短语 + 表格单元 + 显式路径 + 英文标识。
 */
const PRD_TERM_STOP = new Set([
  '功能', '需求', '页面', '系统', '用户', '支持', '配置', '数据', '信息', '列表', '详情',
  '目标', '背景', '约束', '流程', '规则', '说明', '场景', '步骤', '输入', '输出', '期望',
  '验收', '标准', '问题', '原因', '方案', '模块', '前端', '后端', '接口', '字段', '状态',
  '操作', '时间', '内容', '名称', '编号', '类型', '以及', '相关', '当前', '可以', '需要',
  '优化', '改造', '增加', '移除', '保证', '确保', '提供', '实现', '完成', '执行',
  '管理', '中心', '平台', '服务', '记录', '查询', '新增', '编辑', '删除',
  // T08887：域内高频词——任何页面/模块都带，不能作为「与本文档相关」的证据
  '客户', '账户', '账号', '票据', '业务', '机构', '交易', '银行', '企业', '客户信息',
  '业务处理', '业务记录', '客户资料', '票据业务', '客户管理', '账户管理', '业务管理',
  '合并记录', '合并处理', '处理结果', '数据来源', '提示信息', '异常场景', '触发条件',
  '处理方式', '验收标准', '功能说明', '业务流程', '业务规则', '界面要素', '其他说明',
  '用户原文', '补充', '来源', '依据', '说明', '备注', '示例', '样例',
]);
const PRD_PATH = /\/[A-Za-z0-9_-]{2,}(?:\/[A-Za-z0-9_.-]+)*/g;
const PRD_WORD = /[A-Za-z][A-Za-z0-9_-]{2,}/g;
const PRD_CJK_RUN = /[\u4e00-\u9fa5]{2,}/g;
/** T08887：只有「上下文明确在讲路由/接口地址」的行才把 /x/y 当路径证据，否则
 *  PRD 里的 ACTIVE_FLAG=0/MERGE_CUST_NO、1/2、Q20/R5 这类斜杠串会被当成路由，污染词表。 */
const PRD_PATH_CONTEXT = /(路由|路径|url|接口地址|接口路径|菜单地址|页面地址|api)/i;
const ROUTE_PATH_SEGMENT = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** 路径合法性：≥2 段，支持驼峰/下划线/短数字段；不接受 Q20/R5/N11 这类问题编号段。 */
function isRouteLikePath(candidate: string): boolean {
  const segments = candidate.split('/').filter(Boolean);
  if (segments.length < 2) return false;
  return segments.every((seg) => {
    const lower = seg.toLowerCase();
    if (/^[pmqrcnt]\d{1,2}$/.test(lower)) return false; // 排除 P0/P1、M1/M2、Q20/R5/N11 等编号段；保留 v1/api 等真实路由段
    return /^\d+$/.test(seg) || (ROUTE_PATH_SEGMENT.test(seg) && seg.length >= 2);
  });
}

export function prdScopeTerms(text: string): string[] {
  const terms = new Set<string>();
  const add = (raw: string, allowLong = false) => {
    const t = raw.trim().toLowerCase();
    if (t.length < 2 || (!allowLong && t.length > 12)) return;
    if (PRD_TERM_STOP.has(t)) return;
    // 纯数字/纯标点不构成证据
    if (!/[\u4e00-\u9fa5a-z]/.test(t)) return;
    terms.add(t);
  };
  const lines = text.split(/\r?\n/);
  // 路径证据单独先扫全文：代码块里的路由也是显式范围，不能因为跳过 fenced block 而丢失。
  let inFencePath = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) { inFencePath = !inFencePath; continue; }
    const contextOk = inFencePath || PRD_PATH_CONTEXT.test(line);
    if (!contextOk) continue;
    for (const p of line.match(PRD_PATH) ?? []) {
      if (isRouteLikePath(p)) add(p, true);
    }
  }
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    // 结构化行：标题 / 列表 / 表格 / 编号 / 引用 / 短行
    const structural = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>|（\d+）|\(\d+\))/.test(line) || line.trim().length <= 30;
    if (!structural) continue;
    const cells = line.includes('|') ? line.split('|') : [line];
    for (const cellText of cells) {
      for (const run of cellText.match(PRD_CJK_RUN) ?? []) {
        // 只收完整短语；不再切 4 字片段（T08887 根因）
        if (run.length <= 12) add(run);
      }
      for (const word of cellText.match(PRD_WORD) ?? []) add(word);
    }
  }
  return [...terms];
}

export function prdScopeScore(haystack: string, terms: string[]): number {
  const hay = haystack.toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (!hay.includes(term)) continue;
    // 2~3 字词（任务/计划/设置）在任何 PRD 里都常见，只给最低权重；长词才是指向性证据
    score += term.length >= 4 ? Math.min(term.length, 6) : 2;
  }
  return score;
}

interface PrdScopeResult {
  nodes: ParsedNode[];
  matchedPages: number;
  matchedMenus: number;
  /** 'module' 表示页面名与 PRD 对不上、退到模块级命中 */
  fallback: '' | 'module';
  /** T08887：命中证据（页面 → 命中的定向词），供诊断面板复核「为什么这些页面被纳入」 */
  evidence: Array<{ title: string; via: 'route' | 'path' | 'title' | 'term'; terms: string[] }>;
  /** T08887：命中率过高触发收敛（说明词表仍偏泛，已只保留强证据） */
  tightened: boolean;
}

/**
 * 按 PRD 词表裁剪节点树：命中页面 + 其祖先菜单 + 其下功能点。
 * 页面级全部落空时退到模块级（模块标题命中则保留该模块全部页面）——BEMP 这类
 * 中文 PRD 对英文文件名/路由的工程，页面级召回天然偏低。
 *
 * T08887 收紧判据（原判据「1 个 ≥4 字词命中 + 分数≥4」过于宽松）：
 *  - 路径命中（PRD 写了完整路由）；
 *  - 页面标题被 PRD 原样写出（≥4 字，非泛词）；
 *  - 或 ≥2 个不同的 ≥4 字定向词命中（单个词可能是「客户信息」这类泛词巧合）；
 *  - 命中页面超过候选的 25%（且 >12 页）时判定词表泛化，收敛为「标题/路径」两级强证据。
 */
export function filterNodesByPrd(nodes: ParsedNode[], terms: string[], prdText: string, label: string): PrdScopeResult {
  const prdLower = prdText.toLowerCase();
  const pages = nodes.filter((n) => n.level === 'page');
  const strongTerms = terms.filter((t) => t.length >= 4 && !t.includes('/'));
  const pathTerms = terms.filter((t) => t.includes('/'));
  const pathHit = (value: string): boolean => {
    const v = value.toLowerCase();
    if (!v) return false;
    return pathTerms.some((t) => v === t || v.startsWith(`${t}/`) || t.startsWith(`${v}/`));
  };

  const pageEvidence = (page: ParsedNode): { keep: boolean; via: PrdScopeResult['evidence'][number]['via']; terms: string[] } => {
    const routeText = `${page.route ?? ''} ${page.entry ?? ''}`.toLowerCase();
    const pageText = `${page.title} ${(page.headings ?? []).join(' ')} ${page.description ?? ''} ${routeText}`.toLowerCase();
    const title = page.title.trim().toLowerCase();
    if (pathHit(page.route) || pathHit(page.entry)) return { keep: true, via: 'route', terms: [page.route || page.entry] };
    if (title.length >= 4 && !PRD_TERM_STOP.has(title) && prdLower.includes(title)) {
      return { keep: true, via: 'title', terms: [title] };
    }
    const hits = strongTerms.filter((t) => pageText.includes(t));
    if (hits.length >= 2) return { keep: true, via: 'term', terms: hits.slice(0, 3) };
    if (hits.length === 1) {
      // 单词命中只在「词指向性强（≥6 字/标识）」且命中位置是页面名或路由时才算
      // （custCorp 这类英文标识在标题里可能写作「客户归并」，但路由一定是 custCorp）
      const only = hits[0];
      if (only.length >= 6 && (title.includes(only) || routeText.includes(only))) {
        return { keep: true, via: 'term', terms: [only] };
      }
    }
    return { keep: false, via: 'term', terms: hits.slice(0, 3) };
  };

  const evidenceByCode = new Map<string, { via: PrdScopeResult['evidence'][number]['via']; terms: string[] }>();
  let keepPages = pages.filter((p) => {
    const res = pageEvidence(p);
    if (res.keep) {
      evidenceByCode.set(p.code, { via: res.via, terms: res.terms.map((t) => t.slice(0, 24)) });
    }
    return res.keep;
  });

  // 命中率闸门：词表仍偏泛时只留标题/路径证据（宁可少召回，不要假范围）
  let tightened = false;
  const tooMany = keepPages.length > 12 && keepPages.length > Math.ceil(pages.length * 0.25);
  if (tooMany) {
    tightened = true;
    keepPages = keepPages.filter((p) => {
      const via = evidenceByCode.get(p.code)?.via;
      return via === 'route' || via === 'title';
    });
  }

  let fallback: '' | 'module' = '';
  let moduleEvidence: PrdScopeResult['evidence'] = [];
  if (keepPages.length === 0) {
    const hitMenus = nodes.filter((n) => {
      if (n.level !== 'menu') return false;
      const title = n.title.trim().toLowerCase();
      if (title.length < 2) return false;
      const exactTitle = !PRD_TERM_STOP.has(title) && title.length >= 3 && prdLower.includes(title);
      const strongTerm = strongTerms.some((t) => t.length >= 4 && title.includes(t));
      return exactTitle || strongTerm;
    });
    if (hitMenus.length > 0) {
      const codes = new Set(hitMenus.map((m) => m.code));
      keepPages = pages.filter((p) => Boolean(p.parentCode && codes.has(p.parentCode)));
      fallback = 'module';
      moduleEvidence = hitMenus.map((m) => ({ title: `模块：${m.title}`, via: 'term' as const, terms: [] }));
    }
  }
  if (keepPages.length === 0) {
    throw new Error(`PRD《${label}》未匹配到任何页面：请更换 PRD 文档，或改用「按 PRD 功能点拆分」（本需求不新增页面时请用功能点拆分）`);
  }

  // 只保留最终入选页面的证据；模块回退时附上命中的模块行，避免诊断面板与实际范围不一致。
  const evidence: PrdScopeResult['evidence'] = [
    ...moduleEvidence,
    ...keepPages.map((p) => {
      const hit = evidenceByCode.get(p.code);
      return hit
        ? { title: p.title, via: hit.via, terms: hit.terms }
        : { title: p.title, via: 'term' as const, terms: [] };
    }),
  ];

  const keep = new Set<string>();
  const byCode = new Map(nodes.map((n) => [n.code, n]));
  for (const page of keepPages) {
    let cur: string | null = page.code;
    while (cur && !keep.has(cur)) {
      keep.add(cur);
      cur = byCode.get(cur)?.parentCode ?? null;
    }
    for (const n of nodes) if (n.level === 'function' && n.parentCode === page.code) keep.add(n.code);
  }
  return {
    nodes: nodes.filter((n) => keep.has(n.code)),
    matchedPages: keepPages.length,
    matchedMenus: nodes.filter((n) => n.level === 'menu' && keep.has(n.code)).length,
    fallback,
    evidence: evidence.slice(0, 30),
    tightened,
  };
}

/**
 * 读取 PRD 原文（服务端内部用；只取文件名与正文，不暴露给前端）。
 * 注意：这里不按 archived 过滤——重分析需要复用历史 PRD 口径；新分析入口已在
 * requireUiScope 中拒绝归档文档，重分析则允许。
 */
function loadPrdDocForScope(prdId: string, projectId: string): { filename: string; content: string } {
  const row = getDb().prepare('SELECT filename, content_md FROM prd_docs WHERE id = ? AND project_id = ?')
    .get(prdId, projectId) as { filename: string; content_md: string } | undefined;
  if (!row) throw new Error('PRD 文档不存在或不属于当前项目，无法按文档划分拆分范围');
  return { filename: row.filename || prdId, content: String(row.content_md ?? '') };
}

/** 加载旧版 Vue 中文语言包（BEMP 静态 locale），供 h-ui 组件的 $t(key) 还原标题。 */
async function loadLegacyZhDictionary(webRoot: string): Promise<Map<string, string>> {
  const file = await firstFile([
    path.join(webRoot, 'static', 'locale', 'lang', 'zh-CN.js'),
    path.join(webRoot, 'src', 'locale', 'lang', 'zh-CN.js'),
    path.join(webRoot, 'src', 'i18n', 'lang', 'zh-CN.js'),
    path.join(webRoot, 'src', 'lang', 'zh-CN.js'),
  ]);
  if (!file) return new Map();
  const source = await fs.readFile(file, 'utf8').catch(() => '');
  return source ? parseFlatJsStrings(source) : new Map();
}

/** 取 `export const NAME ... = [...]` 的数组字面量并切成顶层对象。 */
function exportArrayObjects(source: string, name: string): string[] {
  const at = new RegExp(String.raw`export\s+const\s+${name}\b[^=]*=\s*\[`).exec(source);
  if (!at) return [];
  // 类型注解也可能含 `[]`（MenuGroupDef[]），必须从赋值号之后找数组字面量
  const eqAt = source.indexOf('=', at.index);
  const openAt = source.indexOf('[', eqAt);
  const literal = sliceBalanced(source, openAt, '[', ']');
  return literal ? topLevelObjects(literal) : [];
}

const tsString = (obj: string, field: string) =>
  new RegExp(String.raw`\b${field}:\s*['"]([^'"]+)['"]`).exec(obj)?.[1] ?? '';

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
/** 从 JSX/Vue 属性串里取属性原值（支持 :aria-label="t('key')" 这类表达式）。 */
function readUiAttr(attrs: string, name: string): string {
  const re = new RegExp(String.raw`(?:^|\s):?${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^{}]*)\}|\{?\x60([^\x60]*)\x60\}?)`, 'i');
  const m = re.exec(attrs);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4] ?? '').trim();
}

/** 把模板里的引号字面量还原成文案；`${...}` 插值直接清空，避免把表达式拼进标题。 */
function normalizeUiText(raw: string): string {
  let text = String(raw ?? '').trim();
  const quoted = /^(['"`])([\s\S]*)\1$/.exec(text);
  if (quoted) text = quoted[2];
  text = text.replaceAll(/\$\{[^}]*\}/g, '').replaceAll(/\s+/g, ' ').trim();
  return text;
}

/**
 * 是否是源码表达式（而非人类可读文案）。
 * 典型误报：`:placeholder="p.placeholder"`、`:placeholder="matchedSharedPreset?.model ??"`、
 * `:placeholder="aiModelPlaceholder"`；这些值在运行时根本不存在，不能生成功能点任务。
 */
function isUiExpression(text: string): boolean {
  const value = normalizeUiText(text);
  if (!value) return true;
  if (/^t\s*\(/.test(value)) return true;
  if (/[{}]|===|!==|&&|\|\||\?\?|\?\.|=>/.test(value)) return true;
  // 三元表达式：testRunning ? '停止' : '试运行'
  if (/\?[^?]*:/.test(value)) return true;
  // 成员访问/裸变量：p.placeholder、matchedSharedPreset、aiModelPlaceholder
  if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+$/.test(value)) return true;
  if (/^[a-z_$][\w$]*$/.test(value)) return true;
  // 纯 ASCII 且带函数调用/成员访问/箭头等代码符号的，视为表达式而非文案
  if (!/[\u4e00-\u9fa5]/.test(value) && /[()[\]$=<>|]/.test(value)) return true;
  if (!/[\u4e00-\u9fa5]/.test(value) && /^[a-z][A-Za-z0-9]*[A-Z]/.test(value)) return true;
  return false;
}

/** 把 t('key') / {{ t('key') }} 解析为中文；拿不到译文时返回空串，避免把表达式当功能名。 */
function resolveUiText(raw: string, translate?: (key: string) => string | undefined): string {
  const key = /\bt\(\s*['"]([^'"]+)['"]\s*\)/.exec(raw)?.[1] ?? '';
  if (key) return (translate?.(key) ?? '').trim();
  const value = normalizeUiText(raw);
  if (!value || isUiExpression(value)) return '';
  return value.split('｜')[0].trim();
}

/** Vue 只解析模板；script/style/HTML 注释里的字符串不是界面事实，必须排除。 */
function uiMarkupOf(fileRel: string, content: string): string {
  let text = content;
  if (/\.vue$/i.test(fileRel)) {
    text = text
      .replaceAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replaceAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  } else if (/\.(tsx|jsx)$/i.test(fileRel)) {
    text = text.replaceAll(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '');
  }
  return text.replaceAll(/<!--[\s\S]*?-->/g, '');
}

const stripUiTags = (s: string) => s.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\{[^}]*\}/g, ' ').replaceAll(/\s+/g, ' ').trim();

/** 输入框/选择器优先取关联 label；placeholder 只是提示语，不能当控件名。 */
function readControlLabel(content: string, index: number, attrs: string, translate?: (key: string) => string | undefined): string {
  const aria = resolveUiText(readUiAttr(attrs, 'aria-label'), translate);
  if (aria) return aria.replaceAll(/(?:^[*＊\s]+)|(?:[:：\s]+$)/g, '').trim();

  const id = readUiAttr(attrs, 'id');
  if (id) {
    const escaped = id.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const label = new RegExp(String.raw`<label\b[^>]*\bfor\s*=\s*["']${escaped}["'][^>]*>([\s\S]*?)<\/label>`, 'i').exec(content);
    const text = label ? resolveUiText(stripUiTags(label[1]), translate) : '';
    if (text) return text.replaceAll(/(?:^[*＊\s]+)|(?:[:：\s]+$)/g, '').trim();
  }

  const before = content.slice(Math.max(0, index - 800), index);
  const formItems = [...before.matchAll(/<(el-form-item|h-form-item)\b([^>]*)>/gi)];
  const lastForm = formItems.at(-1)!;
  const lastFormClose = Math.max(
    before.lastIndexOf('</el-form-item>'),
    before.lastIndexOf('</h-form-item>'),
  );
  if (lastForm && lastFormClose < (lastForm.index ?? 0)) {
    const text = resolveUiText(readUiAttr(lastForm[2] ?? '', 'label'), translate);
    if (text) return text.replaceAll(/(?:^[*＊\s]+)|(?:[:：\s]+$)/g, '').trim();
  }

  const labelCandidates: Array<{ index: number; end: number; attrs: string; inner: string }> = [];
  for (const m of before.matchAll(/<(label|span)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    labelCandidates.push({ index: m.index ?? 0, end: (m.index ?? 0) + m[0].length, attrs: m[2] ?? '', inner: m[3] ?? '' });
  }
  for (const m of before.matchAll(/<div\b([^>]*(?:filter-label|form-label|field-label)[^>]*)>([\s\S]*?)<\/div>/gi)) {
    labelCandidates.push({ index: m.index ?? 0, end: (m.index ?? 0) + m[0].length, attrs: m[1] ?? '', inner: m[2] ?? '' });
  }
  labelCandidates.sort((a, b) => a.index - b.index);
  for (let i = labelCandidates.length - 1; i >= 0; i -= 1) {
    const candidate = labelCandidates[i];
    if (!/(?:filter-label|form-label|field-label|\blabel\b)/i.test(candidate.attrs)) continue;
    // label 与控件之间如果已经隔着另一个输入控件，说明这个 label 不属于当前控件
    if (/<(?:input|textarea|select|el-input|el-select|Input|Select|DatePicker|RangePicker|h-input|h-select|h-textarea|h-date-picker)\b/i.test(before.slice(candidate.end))) continue;
    const text = resolveUiText(stripUiTags(candidate.inner), translate);
    if (text) return text.replaceAll(/(?:^[*＊\s]+)|(?:[:：\s]+$)/g, '').trim();
  }
  return '';
}

/** placeholder 去掉“请输入/选填/如”等提示语后，作为无 label 控件的兜底名称。 */
function readPlaceholderLabel(raw: string, translate?: (key: string) => string | undefined): string {
  const text = resolveUiText(raw, translate);
  if (!text) return '';
  if (/^(如|例如|比如|示例|eg\.?|e\.g\.?)/i.test(text)) return '';
  const cleaned = text
    .replace(/^(请输入|请填写|输入|填写|选填|留空|显示)\s*[，,：:]?\s*/, '')
    .replace(/[，,（(]\s*(?:如|例如|比如|示例).*$/, '')
    .replaceAll(/(?:^[*＊\s]+)|(?:[:：\s]+$)/g, '')
    .trim();
  if (!cleaned || !/[\u4e00-\u9fa5]/.test(cleaned)) return '';
  return cleaned;
}

interface UiStateHint {
  requiresState: boolean;
  context: string;
}

const UI_VOID_TAGS = new Set(['input', 'img', 'br', 'hr', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);

/** 用轻量标签栈找出控件所在的弹层/页签/v-if/v-for，作为任务前置条件。 */
function uiStateHintOf(content: string, index: number, attrs: string): UiStateHint {
  const stack: Array<{ tag: string; attrs: string }> = [];
  const prefix = content.slice(0, index);
  for (const m of prefix.matchAll(/<(\/?)([A-Za-z][\w:.-]*)\b([^>]*)>/g)) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const raw = m[0];
    if (closing) {
      const at = [...stack].reverse().findIndex((t) => t.tag === tag);
      if (at >= 0) stack.splice(stack.length - 1 - at, 1);
      continue;
    }
    if (raw.endsWith('/>') || UI_VOID_TAGS.has(tag)) continue;
    stack.push({ tag, attrs: m[3] ?? '' });
  }

  const reasons: string[] = [];
  const add = (reason: string) => {
    if (reason && !reasons.includes(reason)) reasons.push(reason);
  };
  const conditionReason = (expr: string): string => {
    const value = expr.trim();
    if (!value || /^(true|false)$/i.test(value) || /\b(loading|error|ready|mounted|destroyed)\b/i.test(value)) return '';
    if (/\bisAdmin\b/.test(value)) return '需管理员账号';
    const mode = /mode\s*===\s*['"]([^'"]+)['"]/.exec(value)?.[1] ?? '';
    if (mode) {
      const label: Record<string, string> = { knowledge: '知识浏览', draft: '草稿审核', tags: 'AI 标签' };
      return `需切换到「${label[mode] ?? mode}」模式`;
    }
    if (/\b(selected|current|active|detail|row|item|draft|tag|page|node|record|target)\b/i.test(value)) return '需先准备或选中对应数据';
    if (/\.length\b|\bempty\b|\bnoData\b|\blist\b|\bdata\b/i.test(value)) return '需对应列表有数据';
    if (/\b(editing|edit)\b/i.test(value)) return '需先进入编辑态';
    if (/\b(visible|open|show|dialog|modal|popover|drawer)\b/i.test(value)) return '需先打开对应弹层';
    return '';
  };

  for (const tag of [...stack].reverse()) {
    if (/^(el-dialog|el-drawer|a-modal|modal|appmodal|el-popover|el-tooltip)$/i.test(tag.tag)) {
      const title = readUiAttr(tag.attrs, 'title') || readUiAttr(tag.attrs, 'label');
      add(title ? `需先打开「${title}」弹层` : '需先打开对应弹层');
    } else if (tag.tag === 'el-tab-pane') {
      const label = readUiAttr(tag.attrs, 'label');
      add(label ? `需切换到「${label}」页签` : '需先切换到对应页签');
    }
    if (/\bv-for\b/.test(tag.attrs)) add('需对应列表有数据');
    const condition = /\b(v-if|v-show|v-else-if)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag.attrs);
    if (condition) add(conditionReason(condition[2] ?? condition[3] ?? ''));
  }
  const ownCondition = /\b(v-if|v-show|v-else-if)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  if (ownCondition) add(conditionReason(ownCondition[2] ?? ownCondition[3] ?? ''));

  const context = reasons.filter(Boolean).join('；');
  const requiresState = reasons.some((r) => /需先|需切换|需对应|需满足/.test(r) && !/管理员/.test(r));
  return { requiresState, context };
}

/** 从页面文件中提取交互功能点（按钮/输入/选择/菜单项），只取有可见文案或可访问名称的。 */
export interface ExtractedUiFunction {
  title: string;
  symbol: string;
  semanticKey: string;
  text: string;
  kind: 'button' | 'input' | 'select';
  /** strong：控件自身有可访问名称；fallback：只能从 placeholder 等提示语推断 */
  quality: 'strong' | 'fallback';
  /** 依赖弹层/页签/选中行/列表数据等前置状态，默认视图不一定渲染 */
  requiresState: boolean;
  context: string;
}

export function extractFunctions(
  fileRel: string,
  content: string,
  translate?: (key: string) => string | undefined,
): ExtractedUiFunction[] {
  const markup = uiMarkupOf(fileRel, content);
  const out: ExtractedUiFunction[] = [];
  const seen = new Set<string>();
  const push = (
    title: string,
    symbol: string,
    text: string,
    kind: ExtractedUiFunction['kind'],
    quality: ExtractedUiFunction['quality'],
    index: number,
    attrs: string,
  ) => {
    const clean = normalizeUiText(title)
      .replaceAll(/\s+/g, ' ')
      .replace(/[：:]\s*$/, '')
      .trim();
    if (!clean || clean.length > 60) return;
    if (/^(?:填写|选择|请输入|请选择)$/.test(clean)) return;
    if (isUiExpression(clean)) return;
    if (/[「『“"][」』”"]/.test(clean)) return;
    if (/^[\s×xX+\-—…·.]+$/.test(clean)) return;
    const key = `${symbol}|${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    const state = uiStateHintOf(markup, index, attrs);
    const i18n = /\bt\(\s*['"]([^'"]+)['"]\s*\)/.exec(text)?.[1];
    const semanticKey = i18n || symbol;
    out.push({
      title: clean,
      symbol,
      semanticKey,
      text,
      kind,
      quality,
      requiresState: state.requiresState,
      context: state.context,
    });
  };

  // 按钮：可见文本 / aria-label / title / data-tip 兜底；兼容 Vue 的 el-button、h-ui 的 h-button、原生 button 与 Ant Design Button
  for (const m of markup.matchAll(/<(el-button|h-button|button|Button|IconButton|ButtonGroup)\b([^>]*)>([\s\S]{0,200}?)<\/\1>/g)) {
    const attrs = m[2] ?? '';
    const inner = m[3] ?? '';
    const attrText = readUiAttr(attrs, 'aria-label') || readUiAttr(attrs, 'data-tip') || readUiAttr(attrs, 'title');
    const innerText = inner.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' ').trim();
    const attrLabel = resolveUiText(attrText, translate);
    const innerLabel = resolveUiText(innerText, translate);
    const title = attrLabel || innerLabel;
    const handler =
      /(?:onClick|@click)=(?:\{([^}]+)\}|"([^"]+)"|'([^']+)')/.exec(attrs)?.slice(1).find(Boolean)?.trim() ?? '';
    const symbol = handler && /^[A-Za-z_$][\w$]*$/.test(handler) ? handler : `button:${title || 'action'}`;
    push(title, symbol, `${attrs}${inner}`, 'button', attrLabel || innerLabel ? 'strong' : 'fallback', m.index ?? 0, attrs);
  }

  // 业务自定义按钮组件：TipButton / IconActionButton 等（Ant Design Button 已在上方处理）
  for (const m of markup.matchAll(/<([A-Z][\w.]*(?:Button|Btn))\b/g)) {
    const tag = m[1];
    if (/^(Button|IconButton|ButtonGroup)$/.test(tag)) continue;
    const openAt = m.index ?? 0;
    const end = findJsxTagEnd(markup, openAt);
    if (end < 0) continue;
    const attrs = markup.slice(openAt + m[0].length, end);
    const attrText = readUiAttr(attrs, 'tip') || readUiAttr(attrs, 'label')
      || readUiAttr(attrs, 'aria-label') || readUiAttr(attrs, 'title');
    const title = resolveUiText(attrText, translate);
    if (!title) continue;
    const handler =
      /(?:onClick|@click)=(?:\{([^}]+)\}|"([^"]+)"|'([^']+)')/.exec(attrs)?.slice(1).find(Boolean)?.trim() ?? '';
    const symbol = handler && /^[A-Za-z_$][\w$]*$/.test(handler) ? handler : `button:${tag}`;
    push(title, symbol, attrs, 'button', 'strong', openAt, attrs);
  }

  // 输入/选择：优先关联 label；没有 label 时才回退到中文 placeholder，表达式型 placeholder 直接丢弃
  for (const m of markup.matchAll(/<(input|textarea|select|el-input|el-select|Input|InputNumber|Input\.Search|Select|DatePicker|RangePicker|h-input|h-select|h-textarea|h-date-picker)\b([^>]*)\/?>/g)) {
    const attrs = m[2] ?? '';
    const tag = m[1];
    const isFile = /type\s*=\s*["']file["']/i.test(attrs);
    const kind: ExtractedUiFunction['kind'] = isFile || /select|DatePicker|RangePicker|h-date-picker/i.test(tag) ? 'select' : 'input';
    const label = readControlLabel(markup, m.index ?? 0, attrs, translate);
    const placeholder = readPlaceholderLabel(readUiAttr(attrs, 'placeholder'), translate);
    const name = label || placeholder;
    if (!name) continue;
    const action = kind === 'select' ? '选择' : '填写';
    const actionName = kind === 'select' ? name.replace(/^选择\s*/, '') : name;
    const title = `${action}${actionName}`.replace(/^填写填写/, '填写');
    push(title, `${tag}:${name}`, attrs, kind, label ? 'strong' : 'fallback', m.index ?? 0, attrs);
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

  // BEMP 这类 300+ 页面的工程按 20 页一批要 16 批；串行调 AI 时每批最长 120s，必然撞穿整体分析超时。
  // 固定并发 + 总预算：AI 只做锦上添花，超时/失败必须降级为静态命名并继续落库，不能把整张地图拖死。
  const batches = chunk(pages, 20);
  const aiBudgetMs = 60_000;
  const perBatchMs = 30_000;
  const startedAt = Date.now();
  let patched = 0;
  let failedBatches = 0;
  let skippedBatches = 0;
  const markReview = (batch: ParsedNode[]) => {
    for (const p of batch) {
      const node = nodes.find((n) => n.code === p.code);
      if (node) node.needsReview = true;
    }
  };

  await mapWithConcurrency(batches, 4, async (batch) => {
    const remaining = aiBudgetMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      skippedBatches += 1;
      markReview(batch);
      return;
    }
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
    const request = AIService.askJson<AiNodePatch[]>(
      toolId,
      ANALYZE_SYSTEM,
      JSON.stringify({ project: projectName, nodes: payload }),
      (content) => parseAiPatches(content, allowed),
      { temperature: 0, timeoutMs: Math.min(perBatchMs, remaining), minMaxTokens: 2048 },
    ).catch(() => ({ ok: false as const, data: null, error: '调用异常' }));
    const res = await withTimeout(
      request,
      Math.min(perBatchMs, remaining),
      { ok: false as const, data: null, error: '调用超时' },
    );

    if (!res.ok || !res.data) {
      failedBatches += 1;
      markReview(batch);
      return;
    }
    patched += applyAiPatches(nodes, res.data);
  });

  const failed = failedBatches + skippedBatches;
  return {
    aiUsed: true,
    reason: failed ? `${failed} 批 AI 调用失败/超时，已降级为静态命名并标记待复核` : '',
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
  /**
   * react：web/src/pages + nav；vue：src/views + vue-router 静态路由；
   * 其余为无统一框架约定的界面形态（React Router、单文件 React、组件式 Vue、
   * 静态 HTML、Android、Python Tk）。
   */
  kind: 'react' | 'vue' | 'vue-pages' | 'react-router' | 'react-views' | 'vue-components' | 'static-html' | 'android' | 'python-tk';
  webRoot: string; // 绝对路径
  navFile: string;
  tabsFile: string;
  pagesDir: string;
  /** Vue：vue-router 配置文件绝对路径（src/router/index.js|ts） */
  routerFile?: string;
  /** Vue（无 router）：菜单配置文件绝对路径（src/config/menu.ts） */
  menuFile?: string;
  /** Vue 2 动态权限路由：路由→组件映射表（src/api/index.js 等） */
  routeMapFile?: string;
  /** Vue：`@/` 别名根（webRoot/src） */
  srcRoot?: string;
  /** React Router：含 <Routes>/<Route> 的入口文件（src/App.tsx） */
  routerAppFile?: string;
  /** React 单文件多视图：用 type View / viewTitles / VALID_VIEWS 切页的 App.tsx */
  viewsAppFile?: string;
  /** 组件式 Vue：src/components 目录 */
  componentsDir?: string;
  /** 静态/Electron HTML：入口 index.html */
  htmlFile?: string;
  /** Android：app/src/main 目录（含 AndroidManifest.xml） */
  androidRoot?: string;
  manifestFile?: string;
  /** Python Tk：主窗口入口 .py */
  entryFile?: string;
}

const isDir = (p: string) => fs.stat(p).then((s) => s.isDirectory()).catch(() => false);
const isFile = (p: string) => fs.stat(p).then((s) => s.isFile()).catch(() => false);

async function firstFile(candidates: string[]): Promise<string> {
  for (const p of candidates) if (await isFile(p)) return p;
  return '';
}

async function readPackageJson(webRoot: string): Promise<Record<string, unknown> | null> {
  const raw = await fs.readFile(path.join(webRoot, 'package.json'), 'utf8').catch(() => '');
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function packageHas(pkg: Record<string, unknown> | null, name: string): boolean {
  if (!pkg) return false;
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const deps = pkg[key];
    if (deps && typeof deps === 'object' && name in (deps as Record<string, unknown>)) return true;
  }
  return false;
}

/** 递归找工作空间内的 UI 入口文件（限制深度，避免扫 node_modules）。 */
async function walkUiFiles(root: string, depth: number, accept: (name: string) => boolean): Promise<string[]> {
  if (depth < 0) return [];
  const out: string[] = [];
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === 'build') continue;
    const abs = path.join(root, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walkUiFiles(abs, depth - 1, accept)));
    } else if (accept(entry.name)) {
      out.push(abs);
    }
  }
  return out;
}

async function findWebApps(repos: NestedRepo[]): Promise<RepoWebApp[]> {
  const apps: RepoWebApp[] = [];
  // 先按「有 src/views 的仓库优先」排一遍：BEMP 有 7 个子仓，逐个仓全量试探会在慢盘上耗 30s+，
  // 而 UI 地图只用第一个可识别前端，命中后立刻返回，后续仓不再扫描。
  const ranked = await Promise.all(repos.map(async (repo) => {
    let score = 2;
    for (const root of [path.join(repo.absPath, 'frontend'), path.join(repo.absPath, 'web'), repo.absPath]) {
      if (await isDir(path.join(root, 'src', 'views'))) { score = 0; break; }
      if (await isDir(path.join(root, 'src', 'pages'))) score = 1;
    }
    return { repo, score };
  }));
  const orderedRepos = ranked.sort((a, b) => a.score - b.score).map((x) => x.repo);
  for (const repo of orderedRepos) {
    const candidates = new Set<string>([
      path.join(repo.absPath, 'web'),
      path.join(repo.absPath, 'frontend'),
      path.join(repo.absPath, 'client'),
      path.join(repo.absPath, 'webui'),
      path.join(repo.absPath, 'console'),
      path.join(repo.absPath, 'desktop-app'),
      path.join(repo.absPath, 'app-chat-reply-tool'),
      repo.absPath,
    ]);
    // 单仓多前端（monorepo）：apps/* 下的 admin-web / web 等独立前端
    const appsDir = path.join(repo.absPath, 'apps');
    for (const entry of await fs.readdir(appsDir, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory()) candidates.add(path.join(appsDir, entry.name));
    }
    // 一层子目录中的前端（如 BempDiff 的 bempdiff/webui、MengJu 的 manju-client）
    for (const entry of await fs.readdir(repo.absPath, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const child = path.join(repo.absPath, entry.name);
      if (await isFile(path.join(child, 'package.json'))) candidates.add(child);
      for (const uiName of ['webui', 'web', 'frontend', 'client', 'console', 'desktop-app', 'app-chat-reply-tool']) {
        candidates.add(path.join(child, uiName));
      }
    }
    for (const webRoot of candidates) {
      if (!(await isDir(webRoot))) continue;
      const srcRoot = path.join(webRoot, 'src');
      const navFile = path.join(srcRoot, 'ui', 'nav', 'primaryNavGroups.ts');
      const tabsFile = path.join(srcRoot, 'ui', 'tabs.ts');
      const pagesDir = path.join(srcRoot, 'pages');
      const hasPages = await isDir(pagesDir);
      const hasNav = await isFile(navFile);
      const routerFile = await firstFile([
        path.join(srcRoot, 'router', 'index.ts'),
        path.join(srcRoot, 'router', 'index.js'),
        path.join(srcRoot, 'router', 'index.mjs'),
        path.join(srcRoot, 'router.ts'),
        path.join(srcRoot, 'router.js'),
      ]);
      const menuFile = await firstFile([
        path.join(srcRoot, 'config', 'menu.ts'),
        path.join(srcRoot, 'config', 'menu.js'),
      ]);
      const pkg = await readPackageJson(webRoot);
      const vueAppFile = path.join(srcRoot, 'App.vue');
      const isVueProject = packageHas(pkg, 'vue') || (await isFile(vueAppFile));
      // Vue 2 常见的 src/pages + router 结构（MengJu）：页面目录不一定叫 views
      if (hasPages && isVueProject && (routerFile || menuFile)) {
        apps.push({
          repo,
          kind: 'vue-pages',
          webRoot,
          navFile: '',
          tabsFile: '',
          pagesDir,
          routerFile: routerFile || undefined,
          menuFile: menuFile || undefined,
          srcRoot,
        });
        continue;
      }
      if (hasPages || hasNav) {
        const appFile = await firstFile([
          path.join(srcRoot, 'App.tsx'),
          path.join(srcRoot, 'App.jsx'),
          path.join(srcRoot, 'App.ts'),
          path.join(srcRoot, 'App.js'),
        ]);
        const routerAppFile = hasPages && packageHas(pkg, 'react-router-dom') && appFile ? appFile : '';
        apps.push({ repo, kind: routerAppFile ? 'react-router' : 'react', webRoot, navFile, tabsFile, pagesDir, routerAppFile });
        continue;
      }
      // Vue 3 口径：src/views + vue-router 静态路由，或无 router 的 src/config/menu.ts 菜单
      const viewsDir = path.join(srcRoot, 'views');
      const hasViews = await isDir(viewsDir);
      if (hasViews && routerFile) {
        // Vue 2 动态权限路由（BEMP）：router 只实例化路由，业务页面在「路由→组件」映射表里
        const routerSource = await fs.readFile(routerFile, 'utf8').catch(() => '');
        let routeMapFile = '';
        if (parseVueRoutes(routerSource).length === 0) {
          const candidate = await firstFile([
            path.join(srcRoot, 'api', 'index.js'),
            path.join(srcRoot, 'api', 'index.ts'),
            path.join(srcRoot, 'router', 'routerMap.js'),
            path.join(srcRoot, 'router', 'routerMap.ts'),
            path.join(srcRoot, 'router', 'routes.js'),
            path.join(srcRoot, 'router', 'routes.ts'),
            path.join(srcRoot, 'config', 'routerMap.js'),
            path.join(srcRoot, 'config', 'routerMap.ts'),
          ]);
          if (candidate) {
            const mapSource = await fs.readFile(candidate, 'utf8').catch(() => '');
            if (parseVueRouteMap(mapSource).length >= 5) routeMapFile = candidate;
          }
        }
        apps.push({
          repo,
          kind: 'vue',
          webRoot,
          navFile: '',
          tabsFile: '',
          pagesDir: viewsDir,
          routerFile,
          routeMapFile: routeMapFile || undefined,
          srcRoot,
        });
        continue;
      }
      if (hasViews && menuFile) {
        apps.push({
          repo,
          kind: 'vue',
          webRoot,
          navFile: '',
          tabsFile: '',
          pagesDir: viewsDir,
          menuFile,
          srcRoot,
        });
        continue;
      }
      // React 单文件视图切换（Tauri/Electron 常见）：type View = 'monitor' | ...，无 src/pages
      const viewsAppFile = await firstFile([path.join(srcRoot, 'App.tsx'), path.join(srcRoot, 'App.jsx')]);
      if (viewsAppFile) {
        const source = await fs.readFile(viewsAppFile, 'utf8').catch(() => '');
        if (/\btype\s+\w*View\s*=/.test(source) && /(viewTitles|VALID_VIEWS|setView\s*\()/.test(source)) {
          apps.push({ repo, kind: 'react-views', webRoot, navFile: '', tabsFile: '', pagesDir: '', viewsAppFile });
          continue;
        }
      }
      // Vue 组件式单页（无 views/router）：App.vue + src/components/*.vue
      const componentsDir = path.join(srcRoot, 'components');
      if ((await isFile(vueAppFile)) && (await isDir(componentsDir))) {
        apps.push({ repo, kind: 'vue-components', webRoot, navFile: '', tabsFile: '', pagesDir: componentsDir, componentsDir });
        continue;
      }
      // 静态 HTML / Electron renderer：入口 index.html 直接承载可见界面（非 <div id="root"> 壳）
      const htmlFile = path.join(webRoot, 'index.html');
      if (await isFile(htmlFile)) {
        const html = await fs.readFile(htmlFile, 'utf8').catch(() => '');
        const hasVisibleShell = /<h1\b/i.test(html) || /data-page\s*=/i.test(html);
        const hasControls = /<button\b/i.test(html);
        const isViteShell = /<div\s+id=["']root["']\s*>\s*<\/div>/i.test(html) && !hasVisibleShell;
        if (hasVisibleShell && hasControls && !isViteShell) {
          apps.push({ repo, kind: 'static-html', webRoot, navFile: '', tabsFile: '', pagesDir: '', htmlFile });
          continue;
        }
      }
      // Android 原生（Kotlin/Java + Manifest）：Activity 即页面
      const androidRoot = path.join(webRoot, 'app', 'src', 'main');
      const manifestFile = path.join(androidRoot, 'AndroidManifest.xml');
      if (await isFile(manifestFile)) {
        apps.push({ repo, kind: 'android', webRoot, navFile: '', tabsFile: '', pagesDir: '', androidRoot, manifestFile });
        continue;
      }
      // Python Tk 桌面应用：入口文件中的 _create_page / nav_buttons 即页签
      const pyEntries = (await fs.readdir(webRoot, { withFileTypes: true }).catch(() => []))
        .filter((e) => e.isFile() && e.name.endsWith('.py'))
        .map((e) => path.join(webRoot, e.name));
      for (const pyFile of pyEntries) {
        const source = await fs.readFile(pyFile, 'utf8').catch(() => '');
        if (/\btk\.Tk\s*\(/.test(source) && (/_create_page\s*\(/.test(source) || /nav_buttons\s*=/.test(source))) {
          apps.push({ repo, kind: 'python-tk', webRoot, navFile: '', tabsFile: '', pagesDir: '', entryFile: pyFile });
          break;
        }
      }
    }
    if (apps.length > 0) return apps;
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

const stripHtml = (s: string) => s.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\{[^}]*\}/g, ' ').replaceAll(/\s+/g, ' ').trim();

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
      fingerprint: sha1(`cap|${title}|${evidence.map((e) => e.code).sort((a, b) => a.localeCompare(b)).join(',')}`),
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

/* ------------------------------------------------------------------ *
 * 非标准前端形态的 UI 地图适配
 *
 * 现实项目并不都遵循 React `src/pages + NAV_GROUPS` 或 Vue `src/views + router`：
 *  - React Router 项目把页面路径写在 `<Route path element>` 里；
 *  - Tauri/Electron 用 `type View = ...` + 条件渲染切页；
 *  - 单页 Vue 把界面拆成 `src/components/*.vue`；
 *  - 静态 HTML/Electron renderer 没有构建期路由；
 *  - Android 以 Activity 为页面；
 *  - Python Tk 以 `_create_page` + 左侧导航为页签。
 * 这些形态统一映射为「分组 → 页面 → 功能点」，证据仍只取真实源文件。
 * ------------------------------------------------------------------ */

interface UiPageSpec {
  key: string;
  label: string;
  route: string;
  fileAbs: string;
  fileRel: string;
  content: string;
  symbol?: string;
  headings?: string[];
}

interface UiGroupSpec {
  key: string;
  label: string;
  pages: UiPageSpec[];
  sourceRef: string;
}

function humanizeUiName(name: string): string {
  const clean = name.replace(/\.(vue|tsx|jsx|ts|js|kt|java|py)$/i, '').replace(/(Page|View|Activity|Dialog)$/i, '');
  const spaced = clean
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll(/[-_]+/g, ' ')
    .trim();
  return spaced || name;
}

const UI_NAME_ZH: Record<string, string> = {
  Dashboard: '总览',
  Opportunities: '机会中心',
  OpportunitiesPage: '机会中心',
  TaskList: '任务列表',
  TaskEditor: '任务编辑',
  TaskDetail: '任务详情',
  ItemList: '商品库',
  Orders: '订单',
  Evaluations: '评估记录',
  Timeline: '时间线',
  PriceDashboard: '价格行情',
  PriceStrategy: '价格策略',
  EvalRules: '评估规则',
  NotifierChannels: '通知渠道',
  DevicePairing: '设备配对',
  VersionManager: '版本管理',
  AIConfig: 'AI 配置',
  SearchConfig: '搜索配置',
  BuyerStrategy: '买家策略',
  Maintenance: '维护中心',
  DatabaseAdmin: '数据库维护',
  BatchRefresh: '批量刷新',
  Tunnel: '隧道管理',
  AntiCrawl: '风控中心',
  AccountMatrix: '账号矩阵',
  Notifications: '通知中心',
  Chatbot: 'AI 副驾',
  ChatbotConfig: '客服配置',
  MenuAdmin: '菜单管理',
  Export: '数据导出',
  Proposals: '提案审批',
  ConfirmBuy: '确认抢单',
  Inbox: '行动收件箱',
  Login: '登录',
  Onboarding: '新手引导',
  Help: '帮助文档',
  About: '关于',
  Logs: '日志',
  ErrorLogs: '错误日志',
  NotFound: '未找到',
  // Vue 组件式单页（BempDiff）
  ToolBar: '主工具栏',
  CompareBar: '对比操作栏',
  DiffTree: '差异树',
  DiffView: '差异内容',
  InfoPanel: '信息面板',
  InsightPanel: 'AI 洞察面板',
  Launchpad: '启动台',
  StatusBar: '状态栏',
  ConfigDialog: '配置中心',
  CompareOverlay: '对比浮层',
  ReportPreview: '报告预览',
  CostGateDialog: '成本确认',
  PreflightDialog: '预检确认',
  GuideOverlay: '新手引导',
  ShortcutHelp: '快捷键帮助',
  DragDropOverlay: '拖拽导入',
  AiAnalysisDialog: 'AI 分析',
  AiConsole: 'AI 控制台',
  Downloads: '下载中心',
  HelpDoc: '帮助文档',
  ThemeStudio: '主题工作室',
  ReviewNoteEditor: '评审备注',
  // Android Activity
  MainActivity: '主界面',
  SenderActivity: '发送端',
  ReceiverActivity: '接收端',
  AboutActivity: '关于',
};

function uiName(name: string): string {
  return UI_NAME_ZH[name] ?? humanizeUiName(name);
}

function sliceFunction(source: string, index: number): string {
  if (index < 0) return '';
  const next = source.indexOf('\nfunction ', index + 1);
  return next > index ? source.slice(index, next) : source.slice(index);
}

async function appendUiGroups(
  nodes: ParsedNode[],
  groups: UiGroupSpec[],
  workspacePath: string,
  fileHashes: string[],
  sortRef: { value: number },
  description: string,
  translate?: (key: string) => string | undefined,
): Promise<void> {
  for (const group of groups) {
    const pages = group.pages.filter((p) => p.content);
    if (pages.length === 0) continue;
    const groupCode = `menu:${group.key}`;
    nodes.push({
      code: groupCode,
      level: 'menu',
      title: group.label,
      parentCode: null,
      route: '',
      entry: group.label,
      description: `${group.label}（${description}）`,
      sourceRefs: [group.sourceRef],
      fingerprint: sha1(`menu|${group.key}|${group.label}|${pages.length}`),
      confidence: 0.85,
      sortOrder: sortRef.value++,
    });

    for (const page of pages) {
      fileHashes.push(sha1(page.content));
      const pageCode = `page:${page.key}`;
      nodes.push({
        code: pageCode,
        level: 'page',
        title: page.label,
        parentCode: groupCode,
        route: page.route,
        entry: `${group.label} → ${page.label}`,
        description: `${page.label}页面（${description}）`,
        sourceRefs: [page.symbol ? `${page.fileRel}#${page.symbol}` : page.fileRel],
        fingerprint: sha1(`page|${page.route}|${page.fileRel}|${sha1(page.content)}`),
        confidence: 0.85,
        sortOrder: sortRef.value++,
        headings: page.headings ?? extractHeadings(page.content),
      });

      for (const fn of extractFunctions(page.fileRel, page.content, translate).slice(0, 30)) {
        nodes.push({
          code: `fn:${page.key}:${fn.semanticKey}`,
          level: 'function',
          title: fn.title,
          parentCode: pageCode,
          route: page.route,
          entry: `${group.label} → ${page.label} → ${fn.title}`,
          description: `${page.label}页面功能点：${fn.title}${fn.context ? `；前置：${fn.context}` : ''}`,
          sourceRefs: [`${page.fileRel}#${fn.symbol}`],
          fingerprint: sha1(`fn|${page.route}|${fn.semanticKey}|${fn.title}`),
          confidence: fn.quality === 'strong' ? 0.82 : 0.66,
          needsReview: fn.requiresState,
          sortOrder: sortRef.value++,
        });
      }
    }
  }
}

async function resolveUiModule(webRoot: string, fromFile: string, spec: string): Promise<string> {
  if (!spec.startsWith('.') && !spec.startsWith('@/')) return '';
  const base = spec.startsWith('@/')
    ? path.join(webRoot, 'src', spec.slice(2))
    : path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    `${base}.tsx`, `${base}.jsx`, `${base}.ts`, `${base}.js`, `${base}.vue`,
    path.join(base, 'index.tsx'), path.join(base, 'index.jsx'),
    path.join(base, 'index.ts'), path.join(base, 'index.js'),
  ];
  return firstFile(candidates);
}

/** 找到 JSX 标签的结束位置，跳过 element={<...>} 里的 `>`。 */
function findJsxTagEnd(source: string, start: number): number {
  let brace = 0;
  let quote = '';
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === quote && source[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') brace += 1;
    else if (ch === '}') brace -= 1;
    else if (ch === '>' && brace === 0) return i;
  }
  return -1;
}

interface ReactRouteDef { route: string; component: string; fileAbs: string; }

async function parseReactRouterRoutes(app: RepoWebApp): Promise<ReactRouteDef[]> {
  const appFile = app.routerAppFile ?? '';
  const source = await fs.readFile(appFile, 'utf8').catch(() => '');
  if (!source) return [];

  const imports = new Map<string, string>();
  for (const m of source.matchAll(/const\s+(\w+)\s*=\s*(?:lazyRetry|lazy)\s*\(\s*\(\s*\)\s*=>\s*import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    imports.set(m[1], m[2]);
  }
  for (const m of source.matchAll(/import\s+(\w+)\s+from\s+['"]([^'"]*\/pages\/[^'"]+)['"]/g)) {
    imports.set(m[1], m[2]);
  }
  for (const m of source.matchAll(/import\s+(\w+)\s+from\s+['"](\.\/pages\/[^'"]+)['"]/g)) {
    imports.set(m[1], m[2]);
  }

  const resolved = new Map<string, string>();
  for (const [component, spec] of imports) {
    const abs = await resolveUiModule(app.webRoot, appFile, spec);
    if (abs) resolved.set(component, abs);
  }

  const routes: ReactRouteDef[] = [];
  const seen = new Set<string>();
  let pos = 0;
  while (pos < source.length) {
    const open = source.indexOf('<Route', pos);
    if (open < 0) break;
    const end = findJsxTagEnd(source, open);
    if (end < 0) break;
    const rawTag = source.slice(open, end + 1);
    pos = end + 1;
    if (!/\/\s*>$/.test(rawTag)) continue; // 只取自闭合叶子路由，父级布局由子路由表达
    const attrs = rawTag.slice(6, -2);
    if (/<Navigate\b/.test(attrs)) continue;
    const pathMatch = /path\s*=\s*["']([^"']*)["']/.exec(attrs);
    const isIndex = /\bindex\b/.test(attrs) && !pathMatch;
    if (!pathMatch && !isIndex) continue;
    const routePath = isIndex ? '/' : (pathMatch?.[1] ?? '');
    if (!routePath || routePath.includes('*') || routePath.includes(':')) continue;
    if (routePath.startsWith('/m')) continue;
    const component = [...attrs.matchAll(/<([A-Z]\w*)/g)]
      .map((m) => m[1])
      .find((name) => resolved.has(name));
    if (!component) continue;
    const route = routePath.startsWith('/') ? routePath : `/${routePath}`;
    const fileAbs = resolved.get(component) ?? '';
    if (!fileAbs || seen.has(component)) continue;
    seen.add(component);
    routes.push({ route, component, fileAbs });
  }
  return routes;
}

/** Vue 2 的 src/pages + 静态 import 路由（MengJu）：没有 meta.title 时用路由 name / 页面 h1 兜底。 */
async function parseVuePageGroups(app: RepoWebApp, workspacePath: string): Promise<UiGroupSpec[]> {
  const routerFile = app.routerFile ?? '';
  const source = await fs.readFile(routerFile, 'utf8').catch(() => '');
  if (!source) return [];
  const imports = new Map<string, string>();
  for (const m of source.matchAll(/import\s+(\w+)\s+from\s+['"]([^'"]+\.vue)['"]/g)) {
    imports.set(m[1], m[2]);
  }
  const routesAt = source.search(/const\s+routes\s*(?::[^=]+)?=\s*\[/);
  if (routesAt < 0) return [];
  const openAt = source.indexOf('[', routesAt);
  const literal = sliceBalanced(source, openAt, '[', ']');
  if (!literal) return [];

  const groupLabels: Record<string, string> = {
    home: '首页',
    promo: '推广中心',
    quick: '快速创作',
    voices: '声音库',
    courses: '课程中心',
    dedup: '去重工具',
    accounts: '账号管理',
    channels: '渠道管理',
    profile: '个人中心',
    login: '登录',
  };
  const pageLabels: Record<string, string> = {
    Home: '首页',
    HomePage: '首页',
    Promo: '爆款引流视频',
    PromoPage: '爆款引流视频',
    Drama: '剧集详情',
    DramaPage: '剧集详情',
    Video: '视频项目',
    VideoPage: '视频项目',
    QuickList: '快速任务列表',
    QuickListPage: '快速任务列表',
    QuickReplace: '快速替换',
    QuickReplacePage: '快速替换',
    Quick: '快速创作',
    QuickPage: '快速创作',
    QuickIp: 'IP 创作',
    QuickIpPage: 'IP 创作',
    Voices: '声音库',
    VoiceLibraryPage: '声音库',
    Courses: '课程中心',
    CoursesPage: '课程中心',
    Dedup: '去重工具',
    DedupPage: '去重工具',
    Accounts: '账号管理',
    AccountsPage: '账号管理',
    Channels: '渠道管理',
    ChannelsPage: '渠道管理',
    Profile: '个人中心',
    ProfilePage: '个人中心',
    Login: '登录',
  };

  const pages = new Map<string, UiPageSpec>();
  const walk = (obj: string) => {
    const pathM = /\bpath:\s*['"]([^'"]*)['"]/.exec(obj);
    const redirectOnly = /\bredirect\s*:/.test(obj) && !/\bcomponent\s*:/.test(obj);
    const metaAt = /\bmeta:\s*\{/.exec(obj);
    const meta = metaAt ? sliceBalanced(obj, obj.indexOf('{', metaAt.index), '{', '}') : '';
    const metaTitle = /(?:^|[,{\s])title:\s*['"]([^'"]+)['"]/.exec(meta)?.[1] ?? '';
    const componentExpr =
      /component:\s*\(\s*\)\s*=>\s*import\(\s*['"]([^'"]+)['"]\s*\)/.exec(obj)?.[1]
      ?? /\bcomponent:\s*([A-Z]\w*)/.exec(obj)?.[1]
      ?? '';
    const childAt = /\bchildren:\s*\[/.exec(obj);
    if (pathM && componentExpr && !redirectOnly) {
      const route = joinVuePath('', pathM[1]);
      if (route !== '/' && route !== '*' && !route.includes('*')) {
        const importPath = imports.get(componentExpr) ?? componentExpr;
        const abs = importPath.includes('/')
          ? resolveVueComponent(routerFile, app.srcRoot ?? path.join(app.webRoot, 'src'), importPath)
          : '';
        if (abs) {
          const key = vuePageKey(route);
          if (!pages.has(key)) pages.set(key, {
            key: `vue-page-${key}`,
            label: metaTitle,
            route,
            fileAbs: abs,
            fileRel: '',
            content: '',
            symbol: componentExpr,
          });
        }
      }
    }
    if (childAt) {
      const childOpen = obj.indexOf('[', childAt.index);
      const childLiteral = sliceBalanced(obj, childOpen, '[', ']');
      for (const child of topLevelObjects(childLiteral)) walk(child);
    }
  };
  for (const obj of topLevelObjects(literal)) walk(obj);

  const groups = new Map<string, UiGroupSpec>();
  for (const page of pages.values()) {
    const content = await fs.readFile(page.fileAbs, 'utf8').catch(() => '');
    if (!content) continue;
    const seg = page.route.replace(/^\//, '').split('/')[0] || 'home';
    const groupLabel = groupLabels[seg] ?? uiName(seg);
    if (!groups.has(seg)) {
      groups.set(seg, {
        key: `vue-pages-${seg}`,
        label: groupLabel,
        pages: [],
        sourceRef: `${posix(path.relative(workspacePath, routerFile))}#routes`,
      });
    }
    const h1 = /<h1\b[^>]*>([\s\S]{0,100}?)<\/h1>/i.exec(content)?.[1] ?? '';
    const h1Text = stripHtml(h1).trim();
    const h1Label = /[\u4e00-\u9fa5]/.test(h1Text) && !/[{}?]/.test(h1Text) ? h1Text.slice(0, 30) : '';
    const label = page.label || pageLabels[page.symbol ?? ''] || h1Label || uiName(page.symbol ?? '');
    groups.get(seg)!.pages.push({
      ...page,
      label: label.slice(0, 40),
      fileRel: posix(path.relative(workspacePath, page.fileAbs)),
      content,
      headings: extractHeadings(content),
    });
  }
  const order = ['home', 'promo', 'quick', 'voices', 'courses', 'dedup', 'accounts', 'channels', 'profile', 'login'];
  return [...groups.values()].sort((a, b) => {
    const ai = order.indexOf(a.key.replace(/^vue-pages-/, ''));
    const bi = order.indexOf(b.key.replace(/^vue-pages-/, ''));
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });
}

function routeGroupOf(route: string): { key: string; label: string } {
  if (/^\/(login|onboarding)/.test(route)) return { key: 'access', label: '登录与引导' };
  if (route === '/' || /^\/(overview|dashboard)/.test(route)) return { key: 'overview', label: '总览' };
  if (/^\/(opportunities|items|orders|evaluations|timeline|price|export|proposals|confirm-buy)/.test(route)) {
    return { key: 'trading', label: '交易运营' };
  }
  if (/^\/tasks/.test(route)) return { key: 'tasks', label: '任务中心' };
  if (/^\/(accounts|inbox|notifications|copilot|chatbot|anticrawl|menu-admin)/.test(route)) {
    return { key: 'growth', label: '账号与增长' };
  }
  if (/^\/config/.test(route)) return { key: 'config', label: '系统配置' };
  if (/^\/(maintenance|logs|batch-refresh)/.test(route)) return { key: 'ops', label: '运维治理' };
  if (/^\/(help|about)/.test(route)) return { key: 'help', label: '帮助与关于' };
  return { key: 'other', label: '其他页面' };
}

async function parseReactRouterGroups(app: RepoWebApp, workspacePath: string): Promise<UiGroupSpec[]> {
  const routes = await parseReactRouterRoutes(app);
  if (routes.length === 0) return [];
  const order = ['overview', 'trading', 'tasks', 'growth', 'config', 'ops', 'access', 'help', 'other'];
  const groups = new Map<string, UiGroupSpec>();
  const usedKeys = new Set<string>();

  for (const item of routes) {
    const content = await fs.readFile(item.fileAbs, 'utf8').catch(() => '');
    if (!content) continue;
    const rel = posix(path.relative(workspacePath, item.fileAbs));
    const groupDef = routeGroupOf(item.route);
    if (!groups.has(groupDef.key)) {
      groups.set(groupDef.key, {
        key: `router-${groupDef.key}`,
        label: groupDef.label,
        pages: [],
        sourceRef: `${posix(path.relative(workspacePath, app.routerAppFile ?? ''))}#Routes`,
      });
    }
    const headerTitle = /<PageHeader\b[\s\S]{0,800}?title\s*=\s*["']([^"']+)["']/.exec(content)?.[1]
      ?? /<DsPageHeader\b[\s\S]{0,800}?title\s*=\s*["']([^"']+)["']/.exec(content)?.[1]
      ?? '';
    const directChinese = /(?:title|aria-label)\s*=\s*["']([^"']{2,30}[\u4e00-\u9fa5][^"']*)["']/.exec(content.slice(0, 12000))?.[1] ?? '';
    const label = (UI_NAME_ZH[item.component] || headerTitle || directChinese || humanizeUiName(item.component)).trim().slice(0, 40);
    let key = item.route === '/' ? 'dashboard' : item.route.replaceAll(/(?:^\/+)|(?:\/+$)/g, '').replaceAll(/[^\w]+/g, '-');
    if (!key) key = 'root';
    if (usedKeys.has(key)) key = `${key}-${item.component.toLowerCase()}`;
    usedKeys.add(key);
    groups.get(groupDef.key)!.pages.push({
      key,
      label,
      route: item.route,
      fileAbs: item.fileAbs,
      fileRel: rel,
      content,
      symbol: item.component,
    });
  }

  return [...groups.values()].sort((a, b) => {
    const ai = order.indexOf(a.key.replace(/^router-/, ''));
    const bi = order.indexOf(b.key.replace(/^router-/, ''));
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });
}

async function parseReactViewsGroups(app: RepoWebApp, workspacePath: string): Promise<UiGroupSpec[]> {
  const appFile = app.viewsAppFile ?? '';
  const source = await fs.readFile(appFile, 'utf8').catch(() => '');
  if (!source) return [];
  const typeBlock = /type\s+\w*View\s*=\s*([^;]+);/.exec(source)?.[1] ?? '';
  let keys = [...typeBlock.matchAll(/["']([\w-]+)["']/g)].map((m) => m[1]);
  if (keys.length === 0) {
    const validBlock = /VALID_VIEWS[^=]*=\s*\[([\s\S]*?)\]/.exec(source)?.[1] ?? '';
    keys = [...validBlock.matchAll(/["']([\w-]+)["']/g)].map((m) => m[1]);
  }
  keys = [...new Set(keys)];
  if (keys.length === 0) return [];

  const titlesBlock = /viewTitles[^=]*=\s*\{([\s\S]*?)\}/.exec(source)?.[1] ?? '';
  const titles = new Map<string, string>();
  for (const m of titlesBlock.matchAll(/(\w+)\s*:\s*["']([^"']+)["']/g)) titles.set(m[1], m[2]);
  const navLabels = [...source.matchAll(/<NavButton\b[^>]*\blabel=["']([^"']+)["']/g)].map((m) => m[1]);

  const rel = posix(path.relative(workspacePath, appFile));
  const pages: UiPageSpec[] = [];
  keys.forEach((key, index) => {
    const fnName = `${PASCAL(key)}Page`;
    const fnStart = source.search(new RegExp(String.raw`function\s+${fnName}\s*\(`));
    let section = fnStart >= 0 ? sliceFunction(source, fnStart) : '';
    if (!section) {
      const marker = new RegExp(String.raw`view\s*===\s*["']${key}["']`);
      const at = source.search(marker);
      if (at >= 0) {
        const next = source.slice(at + 1).search(/view\s*===\s*["']/);
        section = next > 0 ? source.slice(at, at + 1 + next) : source.slice(at, at + 6000);
      }
    }
    pages.push({
      key,
      label: titles.get(key) ?? navLabels[index] ?? uiName(key),
      route: `#/${key}`,
      fileAbs: appFile,
      fileRel: rel,
      content: section || source,
      symbol: fnStart >= 0 ? fnName : `view:${key}`,
      headings: extractHeadings(section || source).slice(0, 12),
    });
  });

  return [{
    key: 'console-views',
    label: '控制台导航',
    pages,
    sourceRef: `${rel}#VALID_VIEWS`,
  }];
}

function componentGroupOf(name: string): { key: string; label: string } {
  if (/^(ToolBar|CompareBar|PathBar|StatusBar|MoreMenu)$/.test(name)) return { key: 'shell', label: '工作台框架' };
  if (/^(DiffTree|DiffView|InfoPanel|InsightPanel|CompareOverlay|ReviewNoteEditor)$/.test(name)) {
    return { key: 'diff', label: '差异分析' };
  }
  if (/^(Launchpad|DragDropOverlay)$/.test(name)) return { key: 'launch', label: '启动与导入' };
  if (/^(ConfigDialog|PreflightDialog|CostGateDialog|AiAnalysisDialog|AiConsole)$/.test(name)) {
    return { key: 'config', label: '配置与诊断' };
  }
  if (/^(ReportPreview|Downloads|ExportPanel)$/.test(name)) return { key: 'report', label: '报告与导出' };
  if (/^(ThemeStudio)$/.test(name)) return { key: 'appearance', label: '外观主题' };
  if (/^(HelpDoc|ShortcutHelp|About|GuideOverlay)$/.test(name)) return { key: 'help', label: '帮助与关于' };
  return { key: 'others', label: '其他组件' };
}

/** 轻量读取 Vue 项目的中文字典（BempDiff 的 src/lib/i18n.js 为 `zh-CN: { 'key': '文案' }`）。 */
async function loadVueZhDictionary(webRoot: string): Promise<Map<string, string>> {
  const dict = new Map<string, string>();
  const file = await firstFile([
    path.join(webRoot, 'src', 'lib', 'i18n.js'),
    path.join(webRoot, 'src', 'lib', 'i18n.ts'),
    path.join(webRoot, 'src', 'i18n.ts'),
    path.join(webRoot, 'src', 'i18n', 'zh-CN.ts'),
    path.join(webRoot, 'src', 'locales', 'zh-CN.ts'),
  ]);
  if (!file) return dict;
  const source = await fs.readFile(file, 'utf8').catch(() => '');
  if (!source) return dict;
  const start = source.search(/['"]zh(?:-CN)?['"]\s*:\s*\{/);
  if (start < 0) return dict;
  const open = source.indexOf('{', start);
  let depth = 0;
  let end = source.length;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  const block = source.slice(open + 1, end);
  // 只取扁平 key（业务文案），嵌套命名空间由调用方按前缀自行命中
  for (const m of block.matchAll(/^\s*['"]?([\w.-]+)['"]?\s*:\s*(['"])([\s\S]*?)\2\s*,?\s*$/gm)) {
    const value = m[3]?.replace(/\\n/g, ' ').trim();
    if (value) dict.set(m[1], value);
  }
  return dict;
}

async function parseVueComponentsGroups(app: RepoWebApp, workspacePath: string): Promise<UiGroupSpec[]> {
  const componentsDir = app.componentsDir ?? app.pagesDir;
  const appFile = path.join(app.webRoot, 'src', 'App.vue');
  const appSource = await fs.readFile(appFile, 'utf8').catch(() => '');
  const dict = await loadVueZhDictionary(app.webRoot);
  const translate = (key: string) => dict.get(key);
  const importFiles = new Map<string, string>();
  for (const m of appSource.matchAll(/import\s+(\w+)\s+from\s+['"]\.\/components\/([^'"]+\.vue)['"]/g)) {
    importFiles.set(m[1], path.join(componentsDir, m[2]));
  }
  let files = [...new Set(importFiles.values())];
  if (files.length === 0) {
    files = (await fs.readdir(componentsDir).catch(() => []))
      .filter((f) => f.endsWith('.vue'))
      .map((f) => path.join(componentsDir, f));
  }

  const order = ['shell', 'diff', 'launch', 'config', 'report', 'appearance', 'help', 'others'];
  const groups = new Map<string, UiGroupSpec>();
  for (const fileAbs of files) {
    const rawContent = await fs.readFile(fileAbs, 'utf8').catch(() => '');
    if (!rawContent) continue;
    const content = rawContent
      .replaceAll(/\{\{\s*t\(\s*['"]([^'"]+)['"]\s*\)\s*\}\}/g, (m, key: string) => dict.get(key) ?? '')
      .replaceAll(/\bt\(\s*['"]([^'"]+)['"]\s*\)/g, (m, key: string) => dict.get(key) ?? '');
    const name = path.basename(fileAbs, '.vue');
    const heading = /<h[1-3]\b[^>]*>([\s\S]{0,80}?)<\/h[1-3]>/.exec(content)?.[1] ?? '';
    const aria = /(?:aria-label|title)\s*=\s*["']([^"']{2,30}[\u4e00-\u9fa5][^"']*)["']/.exec(content)?.[1] ?? '';
    const label = uiName(name) || stripHtml(heading) || aria || name;
    const groupDef = componentGroupOf(name);
    if (!groups.has(groupDef.key)) {
      groups.set(groupDef.key, {
        key: `vue-component-${groupDef.key}`,
        label: groupDef.label,
        pages: [],
        sourceRef: `${posix(path.relative(workspacePath, appFile))}#template`,
      });
    }
    groups.get(groupDef.key)!.pages.push({
      key: `component-${name.toLowerCase()}`,
      label,
      route: `component:${name}`,
      fileAbs,
      fileRel: posix(path.relative(workspacePath, fileAbs)),
      content,
      symbol: name,
      headings: extractHeadings(content),
    });
  }
  return [...groups.values()].sort((a, b) => {
    const ai = order.indexOf(a.key.replace(/^vue-component-/, ''));
    const bi = order.indexOf(b.key.replace(/^vue-component-/, ''));
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });
}

function htmlLabel(inner: string, attrs = ''): string {
  const aria = /aria-label=["']([^"']+)["']/i.exec(attrs)?.[1]
    ?? /data-tip=["']([^"']+)["']/i.exec(attrs)?.[1]
    ?? '';
  const text = stripHtml(inner);
  return (aria || text).split('｜')[0].trim().slice(0, 40);
}

function extractHtmlBlock(source: string, ids: string[]): string {
  for (const id of ids) {
    const esc = id.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const main = new RegExp(String.raw`<main\b[^>]*id=["']${esc}["'][^>]*>([\s\S]*?)<\/main>`, 'i').exec(source);
    if (main) return main[1];
    const section = new RegExp(String.raw`<section\b[^>]*id=["']${esc}["'][^>]*>([\s\S]*?)<\/section>`, 'i').exec(source);
    if (section) return section[1];
    const dialog = new RegExp(String.raw`<dialog\b[^>]*id=["']${esc}["'][^>]*>([\s\S]*?)<\/dialog>`, 'i').exec(source);
    if (dialog) return dialog[1];
  }
  return '';
}

async function parseStaticHtmlGroups(app: RepoWebApp, workspacePath: string): Promise<UiGroupSpec[]> {
  const htmlFile = app.htmlFile ?? '';
  const source = await fs.readFile(htmlFile, 'utf8').catch(() => '');
  if (!source) return [];
  const rel = posix(path.relative(workspacePath, htmlFile));
  const groups: UiGroupSpec[] = [];
  const navPages: UiPageSpec[] = [];
  const seen = new Set<string>();

  for (const m of source.matchAll(/<button\b([^>]*\bdata-page=["']([\w-]+)["'][^>]*)>([\s\S]*?)<\/button>/gi)) {
    const attrs = m[1] ?? '';
    const key = m[2] ?? '';
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const content = extractHtmlBlock(source, [`pg-${key}`, `v-${key}`, key]);
    if (!content) continue;
    navPages.push({
      key: `html-${key}`,
      label: htmlLabel(m[3] ?? '', attrs) || uiName(key),
      route: `#/${key}`,
      fileAbs: htmlFile,
      fileRel: rel,
      content,
      symbol: `data-page=${key}`,
      headings: extractHeadings(content),
    });
  }
  if (navPages.length > 0) {
    groups.push({ key: 'html-nav', label: '页面导航', pages: navPages, sourceRef: `${rel}#nav` });
  }

  // 同一页面内的视图分区（如 Evaluation 的 history/upload/review/result）
  const viewPages: UiPageSpec[] = [];
  const viewLabels: Record<string, string> = {
    history: '历史记录',
    upload: '上传评估',
    review: '评审工作台',
    result: '评估结果',
    edit: '编辑',
    gen: '生成',
    in: '录入',
  };
  for (const m of source.matchAll(/<section\b[^>]*\bid=["']v-([\w-]+)["'][^>]*>([\s\S]*?)<\/section>/gi)) {
    const key = m[1] ?? '';
    if (!key || seen.has(key)) continue;
    seen.add(key);
    viewPages.push({
      key: `html-view-${key}`,
      label: viewLabels[key] ?? uiName(key),
      route: `#/v-${key}`,
      fileAbs: htmlFile,
      fileRel: rel,
      content: m[2] ?? '',
      symbol: `view:${key}`,
      headings: extractHeadings(m[2] ?? ''),
    });
  }
  if (viewPages.length >= 2) {
    groups.push({ key: 'html-flow', label: '业务流程', pages: viewPages, sourceRef: `${rel}#views` });
  }

  if (navPages.length === 0) {
    const titleMatch = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(source);
    const mainTitle = titleMatch ? stripHtml(titleMatch[1]).slice(0, 40) : '';
    const pages: UiPageSpec[] = [{
      key: 'html-main',
      label: mainTitle || '主界面',
      route: '#/',
      fileAbs: htmlFile,
      fileRel: rel,
      content: source,
      symbol: 'main',
      headings: extractHeadings(source),
    }];
    const settings = /<dialog\b([^>]*id=["']settings\w*["'][^>]*)>([\s\S]*?)<\/dialog>/i.exec(source);
    if (settings) {
      pages.push({
        key: 'html-settings',
        label: htmlLabel('', settings[1] ?? '') || '设置中心',
        route: '#/settings',
        fileAbs: htmlFile,
        fileRel: rel,
        content: settings[2] ?? '',
        symbol: 'settings',
        headings: extractHeadings(settings[2] ?? ''),
      });
    }
    groups.push({ key: 'html-pages', label: '桌面端页面', pages, sourceRef: `${rel}#main` });
  }
  return groups;
}

function extractAndroidFunctions(fileRel: string, content: string) {
  const out: Array<{ title: string; symbol: string; semanticKey: string; text: string }> = [];
  const seen = new Set<string>();
  const push = (title: string, symbol: string, text: string) => {
    const clean = title.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push({
      title: clean,
      symbol,
      semanticKey: `button:${clean.toLowerCase().replaceAll(/[\s\p{P}\p{S}]+/gu, '-')}`,
      text,
    });
  };
  // 开源 UiKit.button(context, "文案", ...)
  for (const m of content.matchAll(/UiKit\.button\s*\([^,]+,\s*["']([^"']{1,40})["']/g)) {
    push(m[1], `button:${m[1]}`, m[0]);
  }
  // Compose Button { Text("文案") } / contentDescription
  for (const m of content.matchAll(/(?:OutlinedButton|TextButton|IconButton|Button)\s*\(/g)) {
    const start = m.index ?? 0;
    const block = content.slice(start, start + 600);
    const title = /Text\s*\(\s*["']([^"']{1,40})["']/.exec(block)?.[1]
      ?? /contentDescription\s*=\s*["']([^"']{1,40})["']/.exec(block)?.[1]
      ?? '';
    push(title, `button:${title}`, block);
    if (out.length >= 40) break;
  }
  return out;
}

async function parseAndroidGroups(app: RepoWebApp, workspacePath: string): Promise<UiGroupSpec[]> {
  const manifestFile = app.manifestFile ?? '';
  const manifest = await fs.readFile(manifestFile, 'utf8').catch(() => '');
  if (!manifest) return [];
  const javaRoot = path.join(app.androidRoot ?? '', 'java');
  const sourceFiles = await walkUiFiles(javaRoot, 10, (n) => n.endsWith('.kt') || n.endsWith('.java'));
  const bySimple = new Map<string, string>();
  for (const file of sourceFiles) bySimple.set(path.basename(file).replace(/\.(kt|java)$/, ''), file);

  const pages: UiPageSpec[] = [];
  for (const m of manifest.matchAll(/<activity\b([\s\S]*?)>/g)) {
    const attrs = m[1] ?? '';
    const fullName = /android:name=["']([^"']+)["']/.exec(attrs)?.[1] ?? '';
    const simple = fullName.split('.').pop() ?? '';
    if (!simple) continue;
    const fileAbs = bySimple.get(simple) ?? '';
    if (!fileAbs) continue;
    const content = await fs.readFile(fileAbs, 'utf8').catch(() => '');
    if (!content) continue;
    const texts = [...content.matchAll(/Text\s*\(\s*["']([^"']{2,30}[\u4e00-\u9fa5][^"']*)["']/g)]
      .map((x) => x[1])
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .slice(0, 12);
    pages.push({
      key: `android-${simple.toLowerCase()}`,
      label: uiName(simple),
      route: `android://${simple}`,
      fileAbs,
      fileRel: posix(path.relative(workspacePath, fileAbs)),
      content,
      symbol: simple,
      headings: texts,
    });
  }
  if (pages.length === 0) return [];
  const extraFns = new Map<string, ReturnType<typeof extractAndroidFunctions>>();
  for (const p of pages) extraFns.set(p.key, extractAndroidFunctions(p.fileRel, p.content));
  // appendUiGroups 只调用 extractFunctions；Android 的 Compose 按钮通过临时映射补充
  const group: UiGroupSpec = { key: 'android-pages', label: '移动端页面（Android）', pages, sourceRef: posix(path.relative(workspacePath, manifestFile)) };
  // 把 Android 按钮先塞进 content 的通用按钮语法，避免改动 appendUiGroups 的签名
  for (const p of pages) {
    const fns = extraFns.get(p.key) ?? [];
    if (fns.length === 0) continue;
    p.content += `\n${fns.map((f) => `<button>${f.title}</button>`).join('\n')}`;
  }
  return [group];
}

function extractTkFunctions(fileRel: string, content: string) {
  const out: Array<{ title: string; symbol: string; semanticKey: string; text: string }> = [];
  const seen = new Set<string>();
  for (const m of content.matchAll(/(?:ttk|tk)\.(?:Button|Checkbutton|Radiobutton)\s*\(([\s\S]{0,500}?)\)/g)) {
    const args = m[1] ?? '';
    const title = /\btext\s*=\s*["']([^"']{1,40})["']/.exec(args)?.[1] ?? '';
    const clean = title.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push({
      title: clean,
      symbol: `button:${clean}`,
      semanticKey: `button:${clean.toLowerCase().replaceAll(/[\s\p{P}\p{S}]+/gu, '-')}`,
      text: args,
    });
    if (out.length >= 60) break;
  }
  return out;
}

async function parsePythonTkGroups(app: RepoWebApp, workspacePath: string): Promise<UiGroupSpec[]> {
  const entryFile = app.entryFile ?? '';
  const source = await fs.readFile(entryFile, 'utf8').catch(() => '');
  if (!source) return [];
  const pagesMeta: Array<{ key: string; attr: string; index: number }> = [];
  for (const m of source.matchAll(/self\.(\w+)\s*=\s*self\._create_page\s*\([^,]+,\s*["']([\w-]+)["']/g)) {
    pagesMeta.push({ attr: m[1], key: m[2], index: m.index ?? 0 });
  }
  if (pagesMeta.length === 0) return [];

  const labels = new Map<string, string>();
  for (const m of source.matchAll(/\bkey,\s*label\s+in\s*\(([\s\S]*?)\)\s*:/g)) {
    for (const pair of (m[1] ?? '').matchAll(/\(\s*["']([\w-]+)["']\s*,\s*["']([^"']+)["']\s*\)/g)) {
      labels.set(pair[1], pair[2]);
    }
  }
  const fallback: Record<string, string> = { run: '运行台', rules: '规则', records: '记录', settings: '设置' };
  const rel = posix(path.relative(workspacePath, entryFile));
  const pages: UiPageSpec[] = [];
  pagesMeta.sort((a, b) => a.index - b.index);
  pagesMeta.forEach((meta, i) => {
    const usage = source.indexOf(`self.${meta.attr}.`, meta.index);
    const nextStart = i + 1 < pagesMeta.length
      ? source.indexOf(`self.${pagesMeta[i + 1].attr}.`, meta.index)
      : -1;
    const nextMethod = usage >= 0 ? source.indexOf('\n    def ', usage + 1) : -1;
    const endCandidates = [nextStart, nextMethod].filter((v) => v > (usage >= 0 ? usage : meta.index));
    const end = endCandidates.length ? Math.min(...endCandidates) : undefined;
    const section = usage >= 0 ? source.slice(usage, end) : source.slice(meta.index, nextMethod > meta.index ? nextMethod : undefined);
    const headings = [...section.matchAll(/LabelFrame\s*\([\s\S]{0,200}?text\s*=\s*["']([^"']{2,30})["']/g)]
      .map((m) => m[1])
      .filter((v, idx, arr) => arr.indexOf(v) === idx)
      .slice(0, 12);
    const tkFns = extractTkFunctions(rel, section);
    const content = `${section}\n${tkFns.map((f) => `<button>${f.title}</button>`).join('\n')}`;
    pages.push({
      key: `tk-${meta.key}`,
      label: labels.get(meta.key) ?? fallback[meta.key] ?? uiName(meta.key),
      route: `tk://${meta.key}`,
      fileAbs: entryFile,
      fileRel: rel,
      content,
      symbol: meta.attr,
      headings,
    });
  });
  return [{ key: 'tk-nav', label: '桌面端导航', pages, sourceRef: `${rel}#nav_buttons` }];
}

/** 解析工作空间并生成节点（纯函数式：不写库，便于单测）。 */
export async function parseWorkspaceMap(projectId: string, scope: UiMapScope): Promise<ParsedMap> {
  const project = loadProject(projectId);
  if (!scope || (scope.mode !== 'prd' && scope.mode !== 'workspace')) {
    throw new TestMapError('TEST_422_SCOPE_REQUIRED', 'UI 地图分析必须指定拆分范围（按 PRD 或工作空间整体）');
  }
  const workspacePath = path.resolve(project.workspace_path as string);
  const stat = await fs.stat(workspacePath).catch(() => null);
  if (!stat || !stat.isDirectory()) throw new Error(`工作空间不存在或不可访问：${workspacePath}`);

  // T08714：PRD 模式先取词表——后续按模块/页面裁剪；实际扫描范围仍由各解析器决定。
  let prdScope: { id: string; label: string; terms: string[]; text: string } | undefined;
  if (scope.mode === 'prd') {
    const prdId = String(scope.prdId ?? '').trim();
    if (!prdId) throw new Error('按 PRD 拆分必须指定 prdId');
    const doc = scope.prdText
      ? { filename: scope.prdFilename ?? prdId, content: scope.prdText }
      : loadPrdDocForScope(prdId, projectId);
    if (!doc.content.trim()) throw new Error(`PRD《${doc.filename}》正文为空，无法划定拆分范围`);
    const terms = prdScopeTerms(doc.content);
    if (terms.length === 0) throw new Error(`PRD《${doc.filename}》未能提取出可匹配的页面/模块关键词`);
    prdScope = { id: prdId, label: doc.filename, terms, text: doc.content };
  }

  const discovery = await discoverNestedRepos(workspacePath, { maxDepth: 2, maxCount: 40 });
  const webApps = await findWebApps(discovery.repos);
  if (webApps.length === 0) throw new Error('未在工作空间内发现可识别的界面入口（React pages/React Router、Vue views 或组件、静态 HTML、Android Manifest、Python Tk），无法生成 UI 地图');

  const nodes: ParsedNode[] = [];
  const fileHashes: string[] = [];
  const baseCommit = await readBaseCommits(discovery.repos);
  let mediaRoot = '';
  let sort = 0;
  let mapDiagnostics: Record<string, unknown> | undefined;

  const app = webApps[0];
  if (!mediaRoot) mediaRoot = posix(path.relative(workspacePath, app.webRoot)) || '.';

    // Vue 3：group → page（无二级页签）。有 router 走静态路由，无 router 走 src/config/menu.ts
    if (app.kind === 'vue') {
      const routerFile = app.routerFile ?? '';
      const menuFile = app.menuFile ?? '';
      if (!routerFile && !menuFile) throw new Error('Vue 工程缺少路由或菜单配置，无法生成 UI 地图');

      let groups: VueGroupDef[] = [];
      let configFile = routerFile || menuFile;
      let configAnchor = 'routes';
      let configLength = 0;
      let mode: 'router' | 'menu' | 'route-map' = routerFile ? 'router' : 'menu';
      let routeMapStats: { candidates: number; resolved: number; sampled: number; cap: number; pruned?: { totalModules: number; keptModules: number; droppedEntries: number } } | undefined;
      let resolvePageFile: (page: VuePageDef) => string;
      const srcRoot = app.srcRoot ?? path.join(app.webRoot, 'src');

      if (routerFile) {
        const source = await fs.readFile(routerFile, 'utf8').catch(() => '');
        if (!source) throw new Error(`Vue 路由配置不可读：${routerFile}`);
        configLength = source.length;
        fileHashes.push(sha1(source));
        groups = parseVueRoutes(source);
        resolvePageFile = (page) => resolveVueComponent(routerFile, srcRoot, page.componentFile);

        // Vue 2 动态权限路由（BEMP）：静态 router 只有登录壳，页面清单在「路由→组件」映射表里
        if (groups.length === 0 && app.routeMapFile) {
          const mapSource = await fs.readFile(app.routeMapFile, 'utf8').catch(() => '');
          if (!mapSource) throw new Error(`Vue 路由映射表不可读：${app.routeMapFile}`);
          const entries = parseVueRouteMap(mapSource);
          const nodeCap = analysisNodeBudget();
          const modules = new Set(entries.map((e) => e.route.split('/').filter(Boolean)[0] || 'root'));
          const fnReserve = Math.floor(Math.max(0, nodeCap - modules.size) * 0.3);
          const pageCap = Math.max(5, nodeCap - modules.size * 2 - fnReserve - 5);
          const built = await buildVueRouteMapGroups(entries, {
            routeMapFile: app.routeMapFile,
            srcRoot,
            pageCap,
            routeMapSource: mapSource,
            prdTerms: prdScope?.terms,
            prdText: prdScope?.text,
          });
          groups = built.groups;
          // PRD 预收敛已在 buildVueRouteMapGroups 内完成（含模块标签/英文段/静态路由证据），
          // 这里不再用旧判据二次过滤，避免“标签命中但路径未命中”的模块被重复裁剪。
          mode = 'route-map';
          configFile = app.routeMapFile;
          configAnchor = 'routerMap';
          configLength = mapSource.length;
          fileHashes.push(sha1(mapSource));
          routeMapStats = {
            candidates: built.candidates,
            resolved: built.resolved,
            sampled: built.sampled,
            cap: pageCap,
            pruned: built.pruned,
          };
          const mapFile = app.routeMapFile;
          resolvePageFile = (page) => resolveVueComponent(mapFile, srcRoot, page.componentFile);
        }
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
        if (routerFile && app.routeMapFile) {
          throw new Error(
            `未能解析 Vue 动态路由：${posix(path.relative(workspacePath, routerFile))} 无静态路由，`
            + `路由映射表 ${posix(path.relative(workspacePath, app.routeMapFile))} 也没有可解析的「路由→组件」页面`,
          );
        }
        throw new Error(routerFile
          ? `未能解析 Vue 路由配置（${posix(path.relative(workspacePath, routerFile))} 无静态路由或 meta.title）`
          : '未能解析 Vue 菜单配置（src/config/menu.ts 无 menuItems）');
      }

      const configRel = posix(path.relative(workspacePath, configFile));
      const zhDict = mode === 'route-map' ? await loadLegacyZhDictionary(app.webRoot) : undefined;
      const translate = zhDict ? (key: string) => zhDict.get(key) : undefined;
      const pageTotal = groups.reduce((n, g) => n + g.pages.length, 0);
      const nodeCap = mode === 'route-map' ? analysisNodeBudget() : Number.POSITIVE_INFINITY;
      // 预留菜单与能力节点后，剩余节点按「页面优先、功能点补足」分配
      let fnRemaining = mode === 'route-map'
        ? Math.max(0, nodeCap - groups.length - pageTotal - groups.length * 2 - 8)
        : Number.POSITIVE_INFINITY;
      const fnCandidates: Array<{
        page: VuePageDef;
        groupLabel: string;
        pageCode: string;
        relFile: string;
        content: string;
      }> = [];

      // route-map 模式已按预算选好页，只需并发读这 300 多页；未选中的近 700 条不再读正文。
      const preloadedPages = new Map<string, { abs: string; rel: string; content: string }>();
      if (mode === 'route-map') {
        const selectedPages = groups.flatMap((g) => g.pages);
        const loaded = await mapWithConcurrency(selectedPages, 8, async (page) => {
          const abs = resolvePageFile(page);
          if (!abs) return null;
          const rel = path.relative(workspacePath, abs);
          if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
          const content = await fs.readFile(abs, 'utf8').catch(() => '');
          return content ? { abs, rel, content } : null;
        });
        selectedPages.forEach((page, i) => {
          const item = loaded[i];
          if (item) preloadedPages.set(page.key, item);
        });
      }

      for (const group of groups) {
        const groupCode = `menu:${group.key}`;
        nodes.push({
          code: groupCode,
          level: 'menu',
          title: group.label,
          parentCode: null,
          route: '',
          entry: group.label,
          description: `${group.label}（${mode === 'route-map' ? '业务模块' : '导航分组'}）`,
          sourceRefs: [`${configRel}#${configAnchor}`],
          fingerprint: sha1(`menu|${group.key}|${group.label}|${configLength}`),
          confidence: 0.9,
          sortOrder: sort++,
        });

        for (const page of group.pages) {
          const pre = preloadedPages.get(page.key);
          const abs = pre?.abs ?? resolvePageFile(page);
          if (!abs) continue;
          const rel = pre?.rel ?? path.relative(workspacePath, abs);
          if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
          const content = pre?.content ?? await fs.readFile(abs, 'utf8').catch(() => '');
          if (!content) continue; // 硬规则：无页面文件 = 无证据，不生成页面节点
          if (mode === 'route-map') {
            const evidence = vuePageTitleOf(content);
            if (evidence.title) {
              page.label = evidence.title.slice(0, 40);
              page.quality = evidence.strong ? 'strong' : 'weak';
            }
          }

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
            confidence: page.quality === 'weak' ? 0.68 : 0.9,
            needsReview: page.quality === 'weak' ? true : undefined,
            sortOrder: sort++,
            headings: extractHeadings(content),
          });

          if (mode === 'route-map') {
            // 功能点稍后按模块轮转统一分配，避免预算被前几个模块吃光
            fnCandidates.push({ page, groupLabel: group.label, pageCode, relFile, content });
            continue;
          }
          const fns = extractFunctions(relFile, content);
          for (const fn of fns) {
            nodes.push({
              code: `fn:${pageCode.replace(/^page:/, '')}:${fn.semanticKey}`,
              level: 'function',
              title: fn.title,
              parentCode: pageCode,
              route: page.route,
              entry: `${group.label} → ${page.label} → ${fn.title}`,
              description: `${page.label}页面功能点：${fn.title}${fn.context ? `；前置：${fn.context}` : ''}`,
              sourceRefs: [`${relFile}#${fn.symbol}`],
              fingerprint: sha1(`fn|${page.route}|${fn.semanticKey}|${fn.title}`),
              confidence: fn.quality === 'strong' ? 0.82 : 0.66,
              needsReview: fn.requiresState,
              sortOrder: sort++,
            });
          }
        }
      }

      // 路由映射表模式：功能点按模块轮转取，保证每个业务模块都有可操作功能点
      if (mode === 'route-map' && fnCandidates.length > 0 && fnRemaining > 0) {
        const byGroup = new Map<string, typeof fnCandidates>();
        for (const candidate of fnCandidates) {
          const list = byGroup.get(candidate.groupLabel) ?? [];
          list.push(candidate);
          byGroup.set(candidate.groupLabel, list);
        }
        const queue: typeof fnCandidates = [];
        for (let round = 0; queue.length < fnCandidates.length; round += 1) {
          let progressed = false;
          for (const list of byGroup.values()) {
            if (!list[round]) continue;
            queue.push(list[round]);
            progressed = true;
          }
          if (!progressed) break;
        }
        const perPage = Math.max(1, Math.min(6, Math.ceil(fnRemaining / Math.max(1, queue.length))));
        // 老业务页面第一个按钮常是「查询/重置」，优先取有业务含义的动作（新增/记账/撤回/导出等）
        const genericAction = /^(查询|重置|清空|刷新|关闭|取消|返回|更多|收起|展开|高级查询)$/;
        for (const candidate of queue) {
          if (fnRemaining <= 0) break;
          const fns = extractFunctions(candidate.relFile, candidate.content, translate);
          const specific = fns.filter((fn) => !genericAction.test(fn.title.trim()));
          const pool = specific.length > 0 ? specific : fns;
          let added = 0;
          for (const fn of pool) {
            if (fnRemaining <= 0 || added >= perPage) break;
            const pageCode = candidate.pageCode;
            nodes.push({
              code: `fn:${pageCode.replace(/^page:/, '')}:${fn.semanticKey}`,
              level: 'function',
              title: fn.title,
              parentCode: pageCode,
              route: candidate.page.route,
              entry: `${candidate.groupLabel} → ${candidate.page.label} → ${fn.title}`,
              description: `${candidate.page.label}页面功能点：${fn.title}${fn.context ? `；前置：${fn.context}` : ''}`,
              sourceRefs: [`${candidate.relFile}#${fn.symbol}`],
              fingerprint: sha1(`fn|${candidate.page.route}|${fn.semanticKey}|${fn.title}`),
              confidence: fn.quality === 'strong' ? 0.82 : 0.66,
              needsReview: fn.requiresState,
              sortOrder: sort++,
            });
            fnRemaining -= 1;
            added += 1;
          }
        }
      }
      if (mode === 'route-map' && routeMapStats) {
        mapDiagnostics = {
          uiMap: {
            mode: 'vue-route-map',
            config: configRel,
            candidates: routeMapStats.candidates,
            resolved: routeMapStats.resolved,
            sampled: routeMapStats.sampled,
            pageCap: routeMapStats.cap,
            pruned: routeMapStats.pruned,
            nodeCap,
            functions: nodes.filter((n) => n.level === 'function').length,
          },
        };
      }
    }

    // 以下为无统一 NAV_GROUPS/views 约定的界面形态，逐个适配为「分组 → 页面 → 功能点」
    else if (app.kind === 'vue-pages' || app.kind === 'react-router' || app.kind === 'react-views' || app.kind === 'vue-components'
      || app.kind === 'static-html' || app.kind === 'android' || app.kind === 'python-tk') {
      const sortRef = { value: sort };
      let groups: UiGroupSpec[] = [];
      let description = '';
      if (app.kind === 'vue-pages') {
        groups = await parseVuePageGroups(app, workspacePath);
        description = 'Vue 路由页面';
      } else if (app.kind === 'react-router') {
        groups = await parseReactRouterGroups(app, workspacePath);
        description = 'React Router 路由';
      } else if (app.kind === 'react-views') {
        groups = await parseReactViewsGroups(app, workspacePath);
        description = 'React 视图切换';
      } else if (app.kind === 'vue-components') {
        groups = await parseVueComponentsGroups(app, workspacePath);
        description = 'Vue 组件';
      } else if (app.kind === 'static-html') {
        groups = await parseStaticHtmlGroups(app, workspacePath);
        description = '静态 HTML';
      } else if (app.kind === 'android') {
        groups = await parseAndroidGroups(app, workspacePath);
        description = 'Android Activity';
      } else {
        groups = await parsePythonTkGroups(app, workspacePath);
        description = 'Python Tk 页签';
      }
      if (groups.length === 0) {
        throw new Error(`已识别到 ${description} 界面，但未能解析出页面结构（无可见页面/页签/Activity）`);
      }
      await appendUiGroups(nodes, groups, workspacePath, fileHashes, sortRef, description);
      sort = sortRef.value;
    } else {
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
            description: `${tab.label}页面功能点：${fn.title}${fn.context ? `；前置：${fn.context}` : ''}`,
            sourceRefs: [`${relFile}#${fn.symbol}`],
            fingerprint: sha1(`fn|${tab.key}|${fn.semanticKey}|${fn.title}`),
            confidence: fn.quality === 'strong' ? 0.82 : 0.66,
            needsReview: fn.requiresState,
            sortOrder: sort++,
          });
        }
      }
    }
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

  // T08714：PRD 精准拆分——按词表把节点树裁到 PRD 覆盖的页面/模块，杜绝非产品项目的全站范围
  let scopedNodes = cleaned;
  if (prdScope) {
    const scopedRes = filterNodesByPrd(cleaned, prdScope.terms, prdScope.text, prdScope.label);
    scopedNodes = scopedRes.nodes;
    mapDiagnostics = {
      ...(mapDiagnostics ?? {}),
      prd: {
        mode: 'prd',
        prdId: prdScope.id,
        filename: prdScope.label,
        terms: prdScope.terms.length,
        candidates: cleaned.filter((n) => n.level === 'page').length,
        matchedPages: scopedRes.matchedPages,
        matchedMenus: scopedRes.matchedMenus,
        fallback: scopedRes.fallback || '',
        // T08887：把「为什么纳入这些页面」写进诊断，避免范围不可解释
        tightened: scopedRes.tightened,
        evidence: scopedRes.evidence,
      },
    };
  } else if (scope.mode === 'workspace') {
    mapDiagnostics = { ...(mapDiagnostics ?? {}), prd: { mode: 'workspace' } };
  }

  // 能力图归并（双地图之二）：capability 节点 + covers 边；证据不足不建
  const edges = buildCapabilities(scopedNodes);

  const stats = {
    nodes: scopedNodes.length,
    menus: scopedNodes.filter((n) => n.level === 'menu').length,
    pages: scopedNodes.filter((n) => n.level === 'page').length,
    functions: scopedNodes.filter((n) => n.level === 'function').length,
    capabilities: scopedNodes.filter((n) => n.level === 'capability').length,
  };

  return {
    workspacePath,
    baseCommit,
    workspaceFingerprint: sha1(fileHashes.sort((a, b) => a.localeCompare(b)).join('|')),
    nodes: scopedNodes,
    edges,
    stats,
    diagnostics: mapDiagnostics,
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

const normalizeTitle = (s: string) => s.toLowerCase().replaceAll(/[\s\p{P}\p{S}]+/gu, '');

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

/** UI 地图的服务层范围闸门：HTTP/MCP/重分析都必须经过这里，不能只依赖路由层校验。 */
function requireUiScope(opts: AnalyzeMapOptions, project: ProjectRow): UiMapScope {
  const scope = opts.scope;
  if (!scope) {
    throw new TestMapError('TEST_422_SCOPE_REQUIRED', 'UI 地图分析必须指定拆分范围（按 PRD 或工作空间整体）');
  }
  if (scope.mode === 'workspace') {
    if (!String(project.product_key ?? '').trim()) {
      throw new TestMapError(
        'TEST_422_WORKSPACE_MODE_PRODUCT_ONLY',
        '非产品类项目必须选择 PRD 文档做精准拆分；整工作空间拆分仅对已绑定产品标签的项目开放',
      );
    }
    return scope;
  }
  if (scope.mode !== 'prd' && scope.mode !== 'prd-points') {
    throw new TestMapError('TEST_422_SCOPE_INVALID', `不支持的拆分范围：${String((scope as { mode?: unknown }).mode)}`);
  }
  const prdId = String(scope.prdId ?? '').trim();
  if (!prdId) throw new TestMapError('TEST_422_PRD_REQUIRED', '按 PRD 拆分必须指定 prdId');
  // prdText 是服务内部测试/调用方显式注入的正文；正常入口只传 prdId，需要在服务边界复核归属与归档态。
  if (!scope.prdText) {
    const row = getDb()
      .prepare('SELECT archived FROM prd_docs WHERE id = ? AND project_id = ?')
      .get(prdId, project.id) as { archived?: number | null } | undefined;
    if (!row) {
      throw new TestMapError('TEST_422_PRD_NOT_FOUND', 'PRD 文档不存在或不属于当前项目');
    }
    // 新分析必须使用未归档 PRD；重分析允许复用归档 PRD，保证历史版本口径可复现。
    if (Number(row.archived ?? 0) !== 0 && !opts.baseMapId) {
      throw new TestMapError('TEST_422_PRD_ARCHIVED', 'PRD 文档已归档，不能用于新的 UI 地图分析');
    }
  }
  return scope;
}

/** 显式基线只能继承同项目、同测试类型、项目级地图，避免 MCP 传入其他项目/产品地图。 */
function assertBaseMapScope(opts: AnalyzeMapOptions, project: ProjectRow): void {
  if (!opts.baseMapId) return;
  const base = getDb()
    .prepare('SELECT id, project_id, test_type, map_scope, scope_key FROM test_maps WHERE id = ?')
    .get(opts.baseMapId) as {
      id: string;
      project_id: string | null;
      test_type: string;
      map_scope: string | null;
      scope_key: string | null;
    } | undefined;
  if (!base) throw new TestMapError('TEST_404_MAP', `基线地图不存在：${opts.baseMapId}`);
  if (base.test_type !== 'ui' || base.map_scope !== 'project'
    || base.project_id !== project.id || base.scope_key !== `project:${project.id}`) {
    throw new TestMapError('TEST_422_BASE_MAP_SCOPE', '基线地图必须属于当前项目，且为项目级 UI 地图');
  }
}

export function startAnalyze(opts: AnalyzeMapOptions): AnalysisJobView {
  const db = getDb();
  const testType: TestType = (TEST_TYPES as readonly string[]).includes(opts.testType ?? 'ui')
    ? ((opts.testType ?? 'ui') as TestType)
    : 'ui';
  const project = loadProject(opts.projectId);
  if (testType === 'performance') return startPerformanceAnalyze(opts, project);
  assertBaseMapScope(opts, project);
  const scope = requireUiScope(opts, project);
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
  void runAnalyze(job, { ...opts, scope }, project).catch((e) => {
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
  const scope = opts.scope;
  if (!scope) throw new TestMapError('TEST_422_SCOPE_REQUIRED', 'UI 地图分析缺少拆分范围');
  // T08887：功能点级拆分（只读 PRD）与页面级拆分是两条通道，前者不扫工作空间、不调 AI
  if (scope.mode === 'prd-points') {
    await runPrdPointAnalyze(job, opts, project, scope);
    return;
  }
  progress(job, JOB_PHASES.discover, 10);
  const parsed = await withAnalysisDeadline(parseWorkspaceMap(project.id, scope), project.id, opts.createdBy ?? 'agent');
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
        ...(parsed.diagnostics ?? {}),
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

/**
 * T08887：按 PRD 功能点拆分（只读 PRD）。
 * 与页面级拆分的差别：不扫工作空间、不调 AI、不做证据校验——节点全部来自 PRD 原文结构，
 * 因此同一份 PRD 反复拆分结果完全一致（可用于版本继承与质量复核）。
 */
async function runPrdPointAnalyze(
  job: JobInternal,
  opts: AnalyzeMapOptions,
  project: ProjectRow,
  scope: UiMapScope,
): Promise<void> {
  const db = getDb();
  const prdId = String(scope.prdId ?? '').trim();
  if (!prdId) throw new TestMapError('TEST_422_PRD_REQUIRED', '按 PRD 功能点拆分必须指定 prdId');
  progress(job, JOB_PHASES.discover, 10);
  const doc = scope.prdText
    ? { filename: scope.prdFilename ?? prdId, content: scope.prdText }
    : loadPrdDocForScope(prdId, project.id);
  progress(job, JOB_PHASES.parse, 40);
  const built = buildPrdPointMap({
    prdId,
    projectId: project.id,
    filename: doc.filename,
    contentMd: doc.content,
  });
  const parsed = built.parsed;
  assertAnalysisBudget(project.id, parsed.nodes.length, parsed.nodes.length * 400, opts.createdBy ?? 'agent');
  progress(job, JOB_PHASES.evidence, 75);
  progress(job, JOB_PHASES.persist, 90);
  persistMap(
    {
      mapId: job.mapId,
      projectId: project.id,
      productKey: project.product_key ?? '',
      testType: job.testType,
      baseMapId: opts.baseMapId,
      diagnostics: {
        ai: { used: false, patched: 0, reason: 'prd-points 通道不依赖 AI 语义补全' },
        evidence: { dropped: 0, weak: 0 },
        ...built.diagnostics,
      },
    },
    parsed,
  );
  const count = (db.prepare('SELECT COUNT(*) AS c FROM test_map_nodes WHERE map_id = ?').get(job.mapId) as { c: number }).c;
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
