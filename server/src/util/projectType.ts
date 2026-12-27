/**
 * T09225 质保运维项目（FR-01/FR-04/FR-05）领域单源。
 * 数据库列、REST 响应、MCP 返回值统一 snake_case project_type；写请求接受 projectType / project_type。
 */
import type { Request } from 'express';
import { getDb } from '../db/connection';

export type ProjectType = 'standard' | 'maintenance';
export const PROJECT_TYPES: readonly ProjectType[] = ['standard', 'maintenance'] as const;
export const DEFAULT_PROJECT_TYPE: ProjectType = 'standard';

export function isMaintenanceType(v: unknown): boolean {
  return v === 'maintenance';
}

export function normalizeProjectTypeInput(v: unknown): ProjectType | null {
  if (v === undefined || v === null || v === '') return DEFAULT_PROJECT_TYPE;
  if (typeof v === 'string') {
    const s = v.trim();
    if (s === '') return DEFAULT_PROJECT_TYPE;
    if ((PROJECT_TYPES as readonly string[]).includes(s)) return s as ProjectType;
  }
  return null;
}

export function getProjectType(projectId: string | null | undefined): ProjectType {
  if (!projectId) return DEFAULT_PROJECT_TYPE;
  try {
    const row = getDb().prepare('SELECT project_type FROM projects WHERE id = ?').get(projectId) as { project_type?: string | null } | undefined;
    return row?.project_type === 'maintenance' ? 'maintenance' : 'standard';
  } catch {
    return DEFAULT_PROJECT_TYPE;
  }
}

export function isMaintenanceProjectId(projectId: string | null | undefined): boolean {
  return getProjectType(projectId) === 'maintenance';
}

// ---------------- FR-04 处理结果三要素 ----------------

export const MAINTENANCE_REQUIRED_SECTIONS = ['根因分析', '临时解决方案', '彻底解决方案'] as const;
export type RequiredSectionKey = 'rootCause' | 'workaround' | 'permanentFix';
export const REQUIRED_SECTION_META: ReadonlyArray<{ key: RequiredSectionKey; label: string; aliases: string[]; field: string }> = [
  { key: 'rootCause', label: '根因分析', aliases: ['根因分析', '根因'], field: 'root_cause' },
  { key: 'workaround', label: '临时解决方案', aliases: ['临时解决方案', '临时方案', '止血方案', '临时措施'], field: 'workaround' },
  { key: 'permanentFix', label: '彻底解决方案', aliases: ['彻底解决方案', '彻底方案', '根治方案', '永久解决方案', '长期解决方案'], field: 'permanent_fix' },
];
export const MIN_BODY_CHARS = 10;
export const PLACEHOLDER_WORDS = ['无', '暂无', '待补充', 'n/a', 'na', '-', 'todo', '略'];
export const PLACEHOLDER_PATTERNS = ['请补充', '请填写', '待补充', '占位'];

export const MAINTENANCE_TEMPLATE = [
  '## 根因分析',
  '（请补充：触发问题的直接原因与根本原因；有证据链/日志/代码位置时写入）',
  '',
  '## 临时解决方案',
  '（请补充：已采取的止血/绕过措施，以及恢复服务所需步骤）',
  '',
  '## 彻底解决方案',
  '（请补充：根治措施；尚未完成时写成可执行、有边界、可判完成的行动项，并按需派生任务跟踪）',
  '',
  '## 影响范围',
  '（请补充：影响范围）',
  '',
  '## 修复',
  '（请补充：代码/配置改动点）',
  '',
  '## 验证',
  '（请补充：验证方式与结果）',
].join('\n');

export const MAINTENANCE_TEMPLATE_SKELETON = '## 根因分析\n\n## 临时解决方案\n\n## 彻底解决方案\n';

export interface MaintenanceValidationResult {
  ok: boolean;
  missing: RequiredSectionKey[];
  missingLabels: string[];
}

export class MaintenanceResultValidationError extends Error {
  readonly code = 'MAINTENANCE_RESULT_INVALID';
  readonly missing: RequiredSectionKey[];
  readonly missingLabels: string[];
  readonly template = MAINTENANCE_TEMPLATE;
  constructor(result: MaintenanceValidationResult) {
    super(`质保运维任务的处理结果缺少必填字段：${result.missingLabels.join('、')}`);
    this.name = 'MaintenanceResultValidationError';
    this.missing = result.missing;
    this.missingLabels = result.missingLabels;
  }
}

/** fenced code（``` / ~~~）内的示例文字不参与章节识别 */
function fencedMask(lines: string[]): boolean[] {
  const masked: boolean[] = new Array(lines.length).fill(false);
  let open: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const m = /^(```|~~~)/.exec(t);
    if (m) {
      if (!open) { open = m[1]; masked[i] = true; continue; }
      if (open === m[1]) { open = null; masked[i] = true; continue; }
    }
    if (open) masked[i] = true;
  }
  return masked;
}

function stripAliasSpaces(s: string): string {
  return s.replace(/\s+/g, '');
}

function matchRequiredHeading(line: string): RequiredSectionKey | null {
  // 注意：先保留行内原始空白再做标题语法匹配；仅在别名比对时去空白。
  const cleaned = line.trim();
  // 加粗独占行
  const bold = /^\*\*([^*]+)\*\*\s*[:：]?\s*$/.exec(cleaned);
  const heading = /^#{1,4}\s+([^#]+?)\s*[:：]?\s*$/.exec(cleaned);
  const raw = bold ? bold[1] : heading ? heading[1] : null;
  if (!raw) return null;
  const alias = stripAliasSpaces(raw).replace(/[:：]+$/, '');
  for (const meta of REQUIRED_SECTION_META) {
    if (meta.aliases.some((a) => stripAliasSpaces(a) === alias)) return meta.key;
  }
  return null;
}

/** 任意章节边界：1~6 级 ATX 标题 或 加粗独占行 */
function isAnyBoundary(line: string): boolean {
  const t = line.trim();
  return /^#{1,6}\s+/.test(t) || /^\*\*[^*]+\*\*\s*[:：]?\s*$/.test(t);
}

export function isPlaceholderBody(body: string): boolean {
  const compact = body.replace(/\s+/g, '');
  if (compact.length < MIN_BODY_CHARS) return true;
  const stripped = body.trim().replace(/^[。.;；,，!！?？]+|[。.;；,，!！?？]+$/g, '').toLowerCase();
  if (PLACEHOLDER_WORDS.includes(stripped)) return true;
  if (/^[（(].*[）)]$/s.test(body.trim())) return true;
  if (PLACEHOLDER_PATTERNS.some((p) => body.includes(p))) return true;
  return false;
}

export function validateMaintenanceResult(markdown: string | null | undefined): MaintenanceValidationResult {
  const text = String(markdown ?? '');
  const lines = text.split(/\r?\n/);
  const fenced = fencedMask(lines);
  const sections = new Map<RequiredSectionKey, string[]>();
  let current: RequiredSectionKey | null = null;
  let bucket: string[] = [];
  const flush = () => {
    if (current && !sections.has(current)) sections.set(current, bucket);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fenced[i]) {
      if (current) bucket.push(line);
      continue;
    }
    if (isAnyBoundary(line)) {
      flush();
      current = matchRequiredHeading(line);
      bucket = [];
      continue;
    }
    if (current) bucket.push(line);
  }
  flush();
  const missing: RequiredSectionKey[] = [];
  const missingLabels: string[] = [];
  for (const meta of REQUIRED_SECTION_META) {
    const body = (sections.get(meta.key) ?? []).join('\n').trim();
    if (!body || isPlaceholderBody(body)) {
      missing.push(meta.key);
      missingLabels.push(meta.label);
    }
  }
  return { ok: missing.length === 0, missing, missingLabels };
}

export function maintenanceValidationErrorText(r: MaintenanceValidationResult): string {
  return `质保运维任务的处理结果缺少必填字段：${r.missingLabels.join('、')}。请按以下模板补充（将括号内提示替换为正文）后重试：\n\n${MAINTENANCE_TEMPLATE}`;
}

// ---------------- FR-05 能力互斥 ----------------

export const MAINTENANCE_BLOCKED_FEATURES = [
  'plans',
  'prd-import-plan',
  'prd-matrix',
  'estimates',
  'ceremony-ppt',
  'iterations',
] as const;
export type MaintenanceFeature = typeof MAINTENANCE_BLOCKED_FEATURES[number];

const FEATURE_LABELS: Record<MaintenanceFeature, string> = {
  plans: '项目计划',
  'prd-import-plan': '从 PRD 导入项目计划',
  'prd-matrix': 'PRD 文档与需求矩阵',
  estimates: '估算视图与工作量评估',
  'ceremony-ppt': '项目启动会 / 总结汇报材料',
  iterations: '迭代与燃尽',
};

export const MAINTENANCE_BLOCKED_TOOLS: ReadonlyArray<{ tool: string; feature: MaintenanceFeature }> = [
  { tool: 'mtask_list_plans', feature: 'plans' },
  { tool: 'mtask_create_plans', feature: 'plans' },
  { tool: 'mtask_update_plan', feature: 'plans' },
  { tool: 'mtask_delete_plan', feature: 'plans' },
  { tool: 'mtask_import_prd', feature: 'prd-import-plan' },
  { tool: 'mtask_list_matrix', feature: 'prd-matrix' },
  { tool: 'mtask_update_matrix', feature: 'prd-matrix' },
  { tool: 'mtask_get_prd', feature: 'prd-matrix' },
  { tool: 'mtask_get_prd_demo', feature: 'prd-matrix' },
  { tool: 'mtask_update_prd', feature: 'prd-matrix' },
  { tool: 'mtask_get_estimates', feature: 'estimates' },
  { tool: 'mtask_update_estimates', feature: 'estimates' },
  { tool: 'mtask_export_estimate_workload', feature: 'estimates' },
];

export class PlanTaskMoveBlockedError extends Error {
  readonly code = 'PLAN_TASK_MOVE_BLOCKED';
  constructor() {
    super('任务已关联项目计划，不可移入质保运维项目，请先解除计划联动');
    this.name = 'PlanTaskMoveBlockedError';
  }
}

export function maintenanceFeatureLabel(feature: MaintenanceFeature): string {
  return FEATURE_LABELS[feature] ?? '项目管理能力';
}

export function maintenanceBlockedMessage(feature: MaintenanceFeature): string {
  return `该项目为「质保运维」类型，不适用「${maintenanceFeatureLabel(feature)}」。如需使用，请新建普通项目。`;
}

export function assertFeatureAllowed(projectId: string | null | undefined, feature: MaintenanceFeature): string | null {
  if (!projectId) return null;
  return isMaintenanceProjectId(projectId) ? maintenanceBlockedMessage(feature) : null;
}

/** 多项目范围：名单里任意质保项目即返回 403 文案（列出项目名） */
export function assertFeatureAllowedForProjects(projectIds: string[], feature: MaintenanceFeature): string | null {
  const ids = [...new Set(projectIds.filter(Boolean))];
  if (ids.length === 0) return null;
  const db = getDb();
  const names: string[] = [];
  for (const id of ids) {
    const row = db.prepare('SELECT name, project_type FROM projects WHERE id = ?').get(id) as { name: string; project_type?: string | null } | undefined;
    if (row && row.project_type === 'maintenance') names.push(row.name);
  }
  if (names.length === 0) return null;
  return `选择范围包含质保运维项目「${names.join('、')}」，不适用「${maintenanceFeatureLabel(feature)}」。请移除后重试。`;
}

export function resolveProjectIdForRequest(req: Request): string {
  const q = (req.query ?? {}) as Record<string, unknown>;
  const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const p = (req.params ?? {}) as Record<string, string | undefined>;
  const pick = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const direct = pick(q.projectId) || pick(b.projectId) || pick(p.projectId);
  if (direct) return direct;
  // 路由级中间件早于 Express 路由参数绑定执行，req.params 此刻为空；优先从实际路径反查项目，避免漏拦无 projectId 的路径参数接口
  const path = req.path || '';
  const scopedProject = /^\/projects\/([^/]+)\/(?:iterations|burndown)(?:\/|$)/.exec(path);
  if (scopedProject) return decodeURIComponent(scopedProject[1]);
  const pathId = p.id || (/^\/(?:plans|estimates|iterations)\/([^/]+)(?:\/|$)/.exec(path)?.[1] ?? '');
  if (pathId) {
    const hit = lookupResourceProjectId(path, decodeURIComponent(pathId));
    if (hit) return hit;
  }
  const taskId = pick(b.taskId) || pick(q.taskId) || pick(p.taskId);
  if (taskId) {
    const row = getDb().prepare('SELECT project_id FROM tasks WHERE id = ?').get(taskId) as { project_id?: string } | undefined;
    if (row?.project_id) return row.project_id;
  }
  return '';
}

function lookupResourceProjectId(path: string, id: string): string {
  const db = getDb();
  const tryTable = (table: string): string => {
    try {
      const row = db.prepare(`SELECT project_id FROM ${table} WHERE id = ?`).get(id) as { project_id?: string } | undefined;
      return row?.project_id ?? '';
    } catch { return ''; }
  };
  if (/^\/plans\/prd-docs\//.test(path)) return tryTable('prd_docs');
  if (/^\/plans\/prd-requirements\//.test(path)) return tryTable('prd_requirements');
  if (/^\/plans\/prd-issues\//.test(path)) return tryTable('prd_issues');
  if (/^\/plans\//.test(path)) return tryTable('plan_tasks') || tryTable('prd_docs');
  if (/^\/estimates\//.test(path)) return tryTable('plan_tasks');
  if (/^\/iterations\//.test(path)) return tryTable('iterations');
  return '';
}

export function resolveProjectIdsForRequest(req: Request): string[] {
  const q = (req.query ?? {}) as Record<string, unknown>;
  const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const arr = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
  const many = [...arr(q.projectIds), ...arr(b.projectIds)];
  if (many.length) return many;
  const one = resolveProjectIdForRequest(req);
  return one ? [one] : [];
}

/** 按路径与优先级判定 /plans /estimates /iterations /projects/:id/iterations|burndown 的 feature；非受控路径返回 null */
export function matchBlockedFeature(method: string, path: string): { feature: MaintenanceFeature } | { filtered: 'code-review-projects' } | null {
  const m = method.toUpperCase();
  const p = path.replace(/\/+$/, '') || '/';
  if (p.startsWith('/estimates')) {
    if (m === 'GET' && p === '/estimates/meta') return null;
    return { feature: 'estimates' };
  }
  if (/^\/projects\/[^/]+\/(iterations|burndown)(\/|$)/.test(p) || p.startsWith('/iterations')) return { feature: 'iterations' };
  if (!p.startsWith('/plans')) return null;
  // 白名单：测试用例库全部放行、节假日只读、模板只读
  if (p === '/plans/test-cases' || p.startsWith('/plans/test-cases/')) return null;
  if (m === 'GET' && p === '/plans/holidays') return null;
  if (m === 'GET' && p === '/plans/template') return null;
  if (m === 'GET' && p === '/plans/code-review-lecture/projects') return { filtered: 'code-review-projects' };
  if (/^\/plans\/(kickoff-|summary-|code-review-lecture)/.test(p)) return { feature: 'ceremony-ppt' };
  if (/^\/plans\/(import-prd|ai-parse|import$|from-req)/.test(p)) return { feature: 'prd-import-plan' };
  if (/^\/plans\/(prd-docs|prd-requirements|prd-issues|prd-parse-failures|prd-sdd-index|prd-generate-stream|testcase-generate-stream)/.test(p)) return { feature: 'prd-matrix' };
  return { feature: 'plans' };
}