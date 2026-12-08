import { createHash } from 'node:crypto';
import { v4 as uuid } from 'uuid';
import { getDb } from '../db/connection';
import { AIService } from './AIService';
import { ConfigService } from './ConfigService';
import { TaskService, nextTaskNo } from './TaskService';
import { cacheClear } from '../util/ttl-cache';

/** T01115：AI 合并支持的三模块。 */
export type MergeModule = 'task' | 'req' | 'prompt';
export const MERGE_MODULES: readonly MergeModule[] = ['task', 'req', 'prompt'];

const MAX_ITEMS = 10;
const MIN_ITEMS = 2;
const MAX_ITEM_CHARS = 5000;
const MAX_TOTAL_CHARS = 20000;

/** 带 HTTP 状态的业务错误：409 幂等/并发冲突，413 超长，504 AI 超时。 */
export class MergeError extends Error {
  readonly statusCode: number;
  readonly payload: Record<string, unknown>;

  constructor(statusCode: number, message: string, payload: Record<string, unknown> = {}) {
    super(message);
    this.name = 'MergeError';
    this.statusCode = statusCode;
    this.payload = payload;
  }
}

interface MergeSource {
  id: string;
  label: string;
  title: string;
  content: string;
  group_id: string | null;
  archived: number;
  merged_into: string | null;
  /** 任务优先级 / 分类归属：合并产物需继承，避免新记录静默丢字段。 */
  priority?: string | null;
  category_id?: string | null;
}

interface MergeLogRow {
  id: string;
  merge_key: string;
  module: string;
  ids_json: string;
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

interface PreviewResult {
  mergeId: string;
  title: string;
  content: string;
  usage: { model: string; durationMs: number; tokens: number };
  sources: Array<{ id: string; label: string; title: string; content: string }>;
  status: 'pending' | 'applied';
  idempotent?: boolean;
}

interface ConfirmInput {
  mergeId?: unknown;
  module?: unknown;
  ids?: unknown;
  title?: unknown;
  content?: unknown;
  toolId?: unknown;
}

function now(): string {
  return new Date().toISOString();
}

function asModule(v: unknown): MergeModule {
  if (v === 'task' || v === 'req' || v === 'prompt') return v;
  throw new MergeError(400, 'module 必须是 task / req / prompt 之一');
}

function asIds(v: unknown): string[] {
  if (!Array.isArray(v)) throw new MergeError(400, 'ids 必须为数组');
  const ids = v.map((id) => (typeof id === 'string' ? id.trim() : ''));
  if (ids.some((id) => !id)) throw new MergeError(400, 'ids 不能为空');
  const unique = [...new Set(ids)];
  if (unique.length !== ids.length) throw new MergeError(400, 'ids 不能重复');
  if (unique.length < MIN_ITEMS) throw new MergeError(400, `至少选择 ${MIN_ITEMS} 条记录`);
  if (unique.length > MAX_ITEMS) throw new MergeError(400, `最多选择 ${MAX_ITEMS} 条记录`);
  return unique;
}

function quoteIds(ids: string[]): string {
  return ids.map(() => '?').join(', ');
}

/** 记录定位/展示按模块取字段；表名来自白名单，不拼接用户输入。 */
function loadSources(module: MergeModule, ids: string[]): MergeSource[] {
  const db = getDb();
  const sql = module === 'task'
    ? `SELECT id, COALESCE(task_no, '') AS label, title, COALESCE(description, '') AS content,
              project_id AS group_id, COALESCE(archived, 0) AS archived, merged_into,
              COALESCE(priority, 'normal') AS priority, category_id
         FROM tasks WHERE id IN (${quoteIds(ids)})`
    : module === 'req'
      ? `SELECT id, '' AS label, title, COALESCE(content, '') AS content,
                category_id AS group_id, COALESCE(archived, 0) AS archived, merged_into, category_id
           FROM req_entries WHERE id IN (${quoteIds(ids)})`
      : `SELECT id, '' AS label, title, COALESCE(content, '') AS content,
                category_id AS group_id, COALESCE(archived, 0) AS archived, merged_into, category_id
           FROM prompts WHERE id IN (${quoteIds(ids)})`;
  const rows = db.prepare(sql).all(...ids) as MergeSource[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is MergeSource => Boolean(r));
}

function assertSources(module: MergeModule, ids: string[], sources: MergeSource[]): void {
  if (sources.length !== ids.length) {
    throw new MergeError(400, '部分记录不存在，请刷新列表后重试');
  }
  const inactive = sources.find((r) => r.archived || (r.merged_into ?? '') !== '');
  if (inactive) {
    throw new MergeError(409, `记录「${inactive.title}」已归档或已被合并，不能再次合并`);
  }
  const totalChars = sources.reduce((sum, r) => sum + r.content.length, 0);
  const tooLong = sources.find((r) => r.content.length > MAX_ITEM_CHARS);
  if (tooLong) {
    throw new MergeError(413, `记录「${tooLong.title}」正文 ${tooLong.content.length} 字，超过单条 ${MAX_ITEM_CHARS} 字上限`);
  }
  if (totalChars > MAX_TOTAL_CHARS) {
    throw new MergeError(413, `所选记录正文合计 ${totalChars} 字，超过 ${MAX_TOTAL_CHARS} 字上限`);
  }
  const groups = new Set(sources.map((r) => r.group_id ?? ''));
  if (groups.size > 1) {
    const label = module === 'task' ? '同一项目' : '同一分类';
    throw new MergeError(400, `只能合并${label}下的记录`);
  }
}

function resolveToolId(raw: unknown): string {
  const requested = typeof raw === 'string' ? raw.trim() : '';
  const defaultId = ConfigService.getDefaults().organize;
  const fallback = ConfigService.list().find((t) => t.enabled)?.id ?? '';
  const toolId = requested || defaultId || fallback;
  if (!toolId) {
    throw new MergeError(400, '未配置可用的 AI 整理工具，请先在「模型管理」添加并选择一个工具');
  }
  const tool = ConfigService.getById(toolId);
  if (!tool) throw new MergeError(400, '指定的 AI 工具不存在');
  if (!tool.enabled) throw new MergeError(400, '指定的 AI 工具已停用');
  return toolId;
}

function mergeKey(module: MergeModule, ids: string[]): string {
  const sorted = [...ids].sort((a, b) => a.localeCompare(b));
  return createHash('sha256').update(JSON.stringify([module, ...sorted])).digest('hex');
}

function digestOf(sources: MergeSource[]): string {
  return sources.map((r, i) => `${i + 1}. ${r.title}（${r.content.length}字）`).join('；').slice(0, 500);
}

function previewPayload(row: MergeLogRow): PreviewResult {
  let sources: PreviewResult['sources'] = [];
  try {
    const ids = JSON.parse(row.ids_json) as string[];
    sources = loadSources(row.module as MergeModule, ids).map((s) => ({ id: s.id, label: s.label, title: s.title, content: s.content }));
  } catch {
    sources = [];
  }
  return {
    mergeId: row.id,
    title: row.title,
    content: row.content,
    usage: { model: row.model ?? '', durationMs: row.duration_ms, tokens: row.tokens },
    sources,
    status: row.status,
  };
}

function conflictPayload(row: MergeLogRow, idempotent: boolean): Record<string, unknown> {
  return { ...previewPayload(row), idempotent };
}

function parseMergeJson(content: string): { title: string; content: string } {
  const fenced = /```(?:json|markdown|md)?\s*([\s\S]*?)```/i.exec(content);
  const raw = (fenced ? fenced[1] : content).trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('输出不是 JSON 对象');
  const parsed = JSON.parse(raw.slice(start, end + 1)) as { title?: unknown; content?: unknown };
  if (typeof parsed.title !== 'string' || !parsed.title.trim()) throw new Error('JSON 缺少 title');
  if (typeof parsed.content !== 'string' || !parsed.content.trim()) throw new Error('JSON 缺少 content');
  return { title: parsed.title.trim().slice(0, 40), content: parsed.content.trim() };
}

function buildPrompt(module: MergeModule, sources: MergeSource[]): { system: string; user: string; retrySystem: string } {
  const moduleName = module === 'task' ? '任务' : module === 'req' ? '通用需求' : '提示词';
  const system = [
    `你是 MTask 的${moduleName}合并助手。请把多条${moduleName}记录合并为一条可独立使用的${moduleName}。`,
    '硬约束：',
    '1. 只能使用给定记录中的原文信息，禁止虚构、猜测或补全不存在的细节；',
    '2. 完全相同的信息去重，冲突信息并列保留并标注来源，格式为〔记录2〕；',
    '3. 必须保留编号、路径、接口名、参数、命令、配置值等可执行细节；',
    '4. 输出必须是一个 JSON 对象，不得包含 Markdown 代码围栏或解释文字，结构为：',
    '{"title":"不超过40字的标题","content":"Markdown 正文"}',
    '5. title 严格不超过 40 个字符；content 用 Markdown 分节组织，先给结论/目标，再给要点与细节。',
  ].join('\n');
  const user = [
    `【待合并的${moduleName}记录】`,
    ...sources.map((r, i) => {
      const label = r.label ? `[${r.label}] ` : '';
      return `〔记录${i + 1}〕${label}${r.title}\n${r.content}`;
    }),
    '请直接输出符合要求的 JSON。',
  ].join('\n\n');
  const retrySystem = [
    '只输出一个合法 JSON 对象，不要 Markdown 代码围栏、不要解释。',
    '结构：{"title":"不超过40字","content":"Markdown"}。',
    'content 压缩到 800 字以内，但仍必须保留编号、路径、参数等关键细节。',
  ].join('\n');
  return { system, user, retrySystem };
}

function deletePending(logId: string, status: 'pending' | 'applied', hadContent: boolean): void {
  if (status !== 'pending' || hadContent) return;
  getDb().prepare('DELETE FROM merge_logs WHERE id = ? AND status = ?').run(logId, 'pending');
}

/**
 * 生成合并预览：幂等键先落 pending 行，重复预览不会再调用模型。
 * `force=true` 供预览弹窗「重新生成」使用，只允许覆盖仍在 pending 的同一 mergeId。
 */
export async function previewMerge(body: Record<string, unknown>): Promise<PreviewResult> {
  const module = asModule(body.module);
  const ids = asIds(body.ids);
  const key = mergeKey(module, ids);
  const db = getDb();
  // 幂等命中必须先于源记录校验：已 applied 的记录必然带 merged_into，
  // 若先跑 assertSources 会把它误判成 409「已合并」而非可复用的幂等结果。
  const existing = db.prepare('SELECT * FROM merge_logs WHERE merge_key = ?').get(key) as MergeLogRow | undefined;
  const force = Boolean(body.force);

  if (existing) {
    if (existing.status === 'applied') {
      throw new MergeError(409, '该组记录已经完成合并，请刷新列表', conflictPayload(existing, true));
    }
    if (!existing.content) {
      throw new MergeError(409, '该组记录正在生成合并预览，请稍候', conflictPayload(existing, false));
    }
    if (!force) {
      throw new MergeError(409, '该组记录已生成过合并预览，可直接确认或点击重新生成', conflictPayload(existing, true));
    }
  }

  const toolId = resolveToolId(body.toolId);
  const sources = loadSources(module, ids);
  assertSources(module, ids, sources);

  const logId = existing?.id ?? uuid();
  const createdAt = existing?.created_at ?? now();
  const prevContent = existing?.content ?? '';
  if (!existing) {
    try {
      db.prepare(
        `INSERT INTO merge_logs (id, merge_key, module, ids_json, tool_id, model, title, content, input_digest,
                                 duration_ms, tokens, status, created_at)
         VALUES (?, ?, ?, ?, ?, '', '', '', ?, 0, 0, 'pending', ?)`,
      ).run(logId, key, module, JSON.stringify([...ids].sort((a, b) => a.localeCompare(b))), toolId, digestOf(sources), createdAt);
    } catch {
      const raced = db.prepare('SELECT * FROM merge_logs WHERE merge_key = ?').get(key) as MergeLogRow | undefined;
      if (raced) throw new MergeError(409, '该组记录正在生成合并预览，请稍候', conflictPayload(raced, false));
      throw new MergeError(500, '合并审计记录创建失败');
    }
  }

  const model = ConfigService.getById(toolId)?.model ?? '';
  const startedAt = Date.now();
  const { system, user, retrySystem } = buildPrompt(module, sources);
  const result = await AIService.askJson<{ title: string; content: string }>(
    toolId,
    system,
    user,
    parseMergeJson,
    { maxTokens: 8192, timeoutMs: 60_000, retrySystem },
  );
  const durationMs = Date.now() - startedAt;

  if (!result.ok || !result.data) {
    deletePending(logId, existing?.status ?? 'pending', Boolean(prevContent));
    const timeout = /超时|timeout|timed\s*out/i.test(result.error ?? '');
    throw new MergeError(timeout ? 504 : 502, result.error ?? 'AI 合并失败，请稍后重试');
  }

  const title = result.data.title.slice(0, 40);
  const content = result.data.content;
  const tokens = result.usage?.totalTokens ?? 0;
  db.prepare(
    `UPDATE merge_logs
        SET title = ?, content = ?, model = ?, duration_ms = ?, tokens = ?, tool_id = ?
      WHERE id = ? AND status = 'pending'`,
  ).run(title, content, model, durationMs, tokens, toolId, logId);

  return {
    mergeId: logId,
    title,
    content,
    usage: { model, durationMs, tokens },
    sources: sources.map((s) => ({ id: s.id, label: s.label, title: s.title, content: s.content })),
    status: 'pending',
  };
}

function highestPriority(sources: MergeSource[]): string {
  const rank: Record<string, number> = { urgent: 4, high: 3, normal: 2, low: 1 };
  // 初值取首条而不是 'normal'：否则「全 low」会被抬成 normal，丢掉原优先级
  return sources.reduce((best, s) => {
    const p = s.priority ?? 'normal';
    return (rank[p] ?? 0) > (rank[best] ?? 0) ? p : best;
  }, sources[0]?.priority ?? 'normal');
}

function commonCategory(sources: Array<MergeSource & { category_id?: string | null }>): string | null {
  const first = sources[0]?.category_id ?? null;
  return sources.every((s) => (s.category_id ?? null) === first) ? first : null;
}

/** 确认合并：单事务内重校验 → 建新记录 → 回写原记录 merged_into → 审计置 applied。 */
export function confirmMerge(body: ConfirmInput): { newRecord: Record<string, unknown> } {
  if (typeof body.mergeId !== 'string' || !body.mergeId.trim()) throw new MergeError(400, 'mergeId 必填');
  const module = asModule(body.module);
  const ids = asIds(body.ids);
  if (typeof body.title !== 'string' || !body.title.trim()) throw new MergeError(400, 'title 必填');
  if (body.title.trim().length > 40) throw new MergeError(400, 'title 不能超过 40 字');
  if (typeof body.content !== 'string' || !body.content.trim()) throw new MergeError(400, 'content 必填');
  if (body.content.length > 100_000) throw new MergeError(413, 'content 过长，最多 100000 字');
  const finalTitle = body.title.trim();
  const finalContent = body.content.trim();

  const db = getDb();
  const log = db.prepare('SELECT * FROM merge_logs WHERE id = ?').get(body.mergeId.trim()) as MergeLogRow | undefined;
  if (!log) throw new MergeError(404, '合并预览不存在或已过期');
  if (log.module !== module) throw new MergeError(400, 'module 与合并预览不一致');
  if (log.status === 'applied') throw new MergeError(409, '该合并已经确认，不能重复提交', conflictPayload(log, true));
  let storedIds: string[] = [];
  try {
    storedIds = JSON.parse(log.ids_json) as string[];
  } catch {
    throw new MergeError(400, '合并预览入参损坏，请重新生成');
  }
  const sameIds = storedIds.length === ids.length && [...storedIds].sort((a, b) => a.localeCompare(b)).every((id, i) => id === [...ids].sort((a, b) => a.localeCompare(b))[i]);
  if (!sameIds) throw new MergeError(409, '合并预览与当前选中记录不一致，请重新生成');

  const sources = loadSources(module, ids);
  assertSources(module, ids, sources);

  const newId = uuid();
  const t = now();
  const refOf = (record: Record<string, unknown>) => (module === 'task' ? String(record.task_no ?? newId) : newId);
  let newRecord: Record<string, unknown> = { id: newId, title: finalTitle, content: finalContent };

  db.transaction(() => {
    if (module === 'task') {
      const taskNo = nextTaskNo();
      const categoryId = commonCategory(sources);
      const priority = highestPriority(sources);
      db.prepare(
        `INSERT INTO tasks (id, task_no, project_id, title, description, priority, status, verified, category_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'todo', 0, ?, ?, ?)`,
      ).run(newId, taskNo, sources[0].group_id, finalTitle, finalContent, priority, categoryId ?? null, t, t);
      newRecord = { id: newId, task_no: taskNo, project_id: sources[0].group_id, title: finalTitle, description: finalContent, priority, status: 'todo', verified: false, category_id: categoryId };
    } else if (module === 'req') {
      db.prepare(
        `INSERT INTO req_entries (id, category_id, title, content, fingerprint, pinned, sort_weight, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', 0, 0, ?, ?)`,
      ).run(newId, sources[0].group_id, finalTitle, finalContent, t, t);
      newRecord = { id: newId, category_id: sources[0].group_id, title: finalTitle, content: finalContent, pinned: 0, sort_weight: 0, created_at: t, updated_at: t };
    } else {
      db.prepare(
        'INSERT INTO prompts (id, category_id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(newId, sources[0].group_id, finalTitle, finalContent, t, t);
      newRecord = { id: newId, category_id: sources[0].group_id, title: finalTitle, content: finalContent, created_at: t, updated_at: t };
    }

    const ref = refOf(newRecord);
    const table = module === 'task' ? 'tasks' : module === 'req' ? 'req_entries' : 'prompts';
    const upd = db.prepare(
      `UPDATE ${table} SET merged_into = ?, updated_at = ? WHERE id IN (${quoteIds(ids)}) AND COALESCE(merged_into, '') = ''`,
    ).run(ref, t, ...ids);
    if (upd.changes !== ids.length) throw new MergeError(409, '部分记录已被其他人合并，已整体回滚，请刷新列表');

    const logUpd = db.prepare(
      `UPDATE merge_logs
          SET status = 'applied', title = ?, content = ?, new_task_no = ?, new_record_id = ?
        WHERE id = ? AND status = 'pending'`,
    ).run(finalTitle, finalContent, ref, newId, log.id);
    if (logUpd.changes !== 1) throw new MergeError(409, '该合并已被其他人确认，已整体回滚');
  })();

  // 分类计数带 5s TTL 缓存：合并产物是新条目、原条目被隐藏，缓存不失效会短暂显示旧计数
  if (module === 'prompt') cacheClear('prompt-categories');
  if (module === 'req') cacheClear('req-categories');

  if (module === 'task') {
    const task = TaskService.getById(newId);
    if (task) newRecord = task as unknown as Record<string, unknown>;
  } else if (module === 'req') {
    newRecord = db.prepare('SELECT * FROM req_entries WHERE id = ?').get(newId) as Record<string, unknown>;
  } else {
    newRecord = db.prepare('SELECT * FROM prompts WHERE id = ?').get(newId) as Record<string, unknown>;
  }
  return { newRecord };
}

/** P2 审计列表：入参摘要 + 出参全文 + 耗时/Token；只读。 */
export function listMergeLogs(limit = 50): Array<MergeLogRow & { ids: string[] }> {
  const lim = Math.min(200, Math.max(1, Number.isFinite(limit) ? limit : 50));
  const rows = getDb().prepare('SELECT * FROM merge_logs ORDER BY created_at DESC LIMIT ?').all(lim) as MergeLogRow[];
  return rows.map((row) => {
    let ids: string[] = [];
    try { ids = JSON.parse(row.ids_json) as string[]; } catch { ids = []; }
    return { ...row, ids };
  });
}
