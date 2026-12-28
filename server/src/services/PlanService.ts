/**
 * 项目计划服务（T00431）：计划任务 CRUD、串行瀑布时间线重排（避开周末与节假日）、
 * Excel 导入/导出（exceljs）、计划→待办状态联动。设计文档见 docs/PRD-项目计划.md。
 */
import { getDb } from '../db/connection';
import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto'; // T01156-3：PRD 导入内容哈希——同名/同内容覆盖去重
import { v4 as uuid } from 'uuid';
import ExcelJS from 'exceljs';
import { AIService } from './AIService';
import { clampComplexity } from './PlanComplexity'; // T02122：复杂度钳位单源
import { nextTaskNo } from './TaskService'; // T00662：PRD 导入生成待办复用统一编号生成器
import { ArchiveService } from './ArchiveService'; // T01874：计划彻底删除时连带归档其派生孤儿待办，走既有归档通道（含父进度重算）
import { notifyChange } from './ChangeBus';
// pizzip：docxtemplater 既有依赖，用于解压 .docx 提取 word/document.xml（T00439）
import PizZip from 'pizzip';
import { scalarText } from '../util/scalarText';
import { stripWordFieldCodes } from '../util/wordFields'; // T00814：清洗 Word 域代码（目录/页码/交叉引用）
import { logService } from './LogService'; // T00821：覆盖录入行为留痕（覆盖时间/文件名/项目，单机无账号故操作人留空）
import { parsePlanDeps, depsSatisfied } from '../util/planDeps'; // T01284：deps 判定统一实现（FR-3.7）
import { addChildEdge, childParentIds, hasChildEdge, intervalChildEdges } from '../util/milestoneChild'; // T02090 口径 A：child 边纯函数单源
import { recalcMilestoneProgress, recalcMilestonesOfChild, milestoneHasChildren } from './milestoneProgress'; // T02090：里程碑进度聚合
import { resolveReqNo, groupDuplicateReqNos, isReqNoTaken } from '../util/reqNo'; // T01867：需求编号项目内唯一顺延
import { inferDocKindFromFilename, linkImportedPrdDocs, listSddDocIndex } from '../util/prdDocLink'; // T05208：方案 B 显式关联（导入建边 / 矩阵 SDD 列）
import { syncReqStatuses } from './reqStatusSync'; // T02087：需求状态随计划/待办完成度派生
import { nextPlanTitle } from '../util/planTitle'; // T01875：计划标题撞名让号（与需求编号顺延同构）
import { touchCompletedAt } from './IterationService'; // T03186（PM-201④）：完成时刻单点维护（燃尽回溯依赖它）
import { WebhookService } from './WebhookService'; // T03196（PM-401）：计划事件外发
import { isRateLimitError, sleepMs, rateLimitBackoffMs } from '../util/rateLimit'; // T03700：限流识别与退避单源
import { htmlToMarkdown, decodeHtmlBuffer } from './htmlDoc'; // T03730：HTML 版 PRD → 层级文本（零新依赖）
import { attachPrdDemo, formatPrdDemoReference, getPrdDemoMeta, normalizeDemoFilename, purgePrdDemoFiles } from './PrdDemoService'; // T06417：PRD 关联 HTML Demo 的稳定存储与元信息
import { dedupeDraftsByNormalizedTitle, detectWbsGroups, formatWbsNote, isGapFillPlan, normalizeWbsGroups, collapseRepeatedWbsGroups, deriveWbsTree, structuralChildEdges, wbsCodeOf, parentCodeOf } from '../util/prdWbs'; // 2026-11-10：分片 WBS 归一化 / 补齐行判定（质量复核优化）+ 2026-11-17：结构树与 parentCode 口径 + 2026-11-18：分片 WBS 全局折叠

/** T01361：需求跟踪矩阵行（prd_requirements 全列 + 联表摘要）——具体化类型替代 Record<string, unknown>（Sonar S6551） */
export interface RequirementRow {
  id: string;
  project_id: string;
  req_no: string | null;
  title: string | null;
  content: string | null;
  source_ref: string | null;
  priority: string | null;
  status: string | null;
  sort_order: number | null;
  created_at: string | null;
  updated_at: string | null;
  prd_id: string | null;
  linkedPlans: Array<{ id: string; title: string; status: string }>;
  linkedTasks: Array<{ taskNo: string | null; title: string | null; status: string; verified: boolean }>;
  prdDoc: { id: string; filename: string } | null;
  /** T05208（方案 B）：该需求所属主 PRD 的配套设计文档（SDD，显式关联边；无则 null） */
  sddDoc?: { id: string; filename: string } | null;
}

export interface PlanTaskRow {
  id: string;
  project_id: string;
  title: string;
  description: string;
  start_date: string; // YYYY-MM-DD
  end_date: string;   // YYYY-MM-DD（含当天）
  duration_days: number;
  progress: number;
  status: PlanStatus;
  assignee: string;
  sort_order: number;
  /** 关联待办 tasks.id；待办已删除时保留原值并由查询附带 linked_task_missing 提示 */
  linked_task_id: string | null;
  /** 需求追溯关联：本计划覆盖的需求编号数组（JSON），供矩阵「需求→计划」关联与计划完成态向待办传播 */
  req_ids: string | null;
  /** T00490：记录字体颜色，空串=默认色 */
  color: string;
  /** T00499：前置依赖 JSON [{id,type:'serial'|'parallel'}]，空=无依赖 */
  deps: string;
  /** T01058-FR2.1：AI 复杂度评级（1~5，≥4 建议拆分）；DB 列经 ensureColumn 补齐，历史行/未评估行为 NULL（T01689 起随 MCP 露出） */
  complexity?: number | null;
  /** T00506：任务类型 normal=普通、milestone=阶段里程碑、daily=日常任务 */
  kind: string;
  /** 归档标记（T00442 扩展）：1=已归档（时间线移除，归档菜单可恢复/彻底删除） */
  archived: number;
  /** T09173：审计/覆盖核对卡标记（1=只做核对，不驱动需求/待办状态派生） */
  audit_only?: number;
  archived_at: string | null;
  /** T03186（PRD PM-201③）：所属迭代 id（project_iterations.id）；NULL=未规划。单列即单归属约束。 */
  iteration_id?: string | null;
  /** T03186（PRD PM-201④）：迁入 done 的时刻；燃尽实际线按它回溯，不能用 updated_at 顶替 */
  completed_at?: string | null;
  created_at: string;
  updated_at: string;
  /** 查询附带：关联待办标题（不存在则为 null） */
  linked_task_title?: string | null;
  /** 查询附带：关联待办是否已删除 */
  linked_task_missing?: boolean;
}

export type PlanStatus = 'todo' | 'doing' | 'done' | 'blocked';

/** T01001：计划条目类型——normal=普通任务、milestone=阶段里程碑、daily=日常任务（对齐 plan_tasks.kind） */
export type PlanKind = 'normal' | 'milestone' | 'daily';

/** 结构字段：wbsCode/parentCode 是父子关系的新口径；其余字段用于质量门、范围闸门与任务卡。 */
type PrdPlanExtras = {
  wbsCode?: string;
  parentCode?: string;
  phaseCode?: string;
  priority?: string;
  sourceSection?: string;
  deliverable?: string;
  acceptanceRefs?: string[];
  dependsOn?: string[];
  taskType?: string;
  estimateDays?: number;
  /** T09173：审计/覆盖核对类计划标记（不承接实现、不驱动需求状态派生） */
  auditOnly?: boolean;
};

type PrdPlanDraftBase = {
  title: string;
  description: string;
  durationDays: number;
  startDate: string;
  reqNos: string[];
  status: PlanStatus;
  kind: PlanKind;
  complexity?: number;
} & PrdPlanExtras;

const PLAN_STATUSES = new Set<PlanStatus>(['todo', 'doing', 'done', 'blocked']);

/** T09173：审计/覆盖核对类计划标题兜底（历史数据/外部调用未带 auditOnly 时仍可识别）。 */
export function isAuditPlanTitle(title?: string): boolean {
  return /需求追溯与覆盖核对/.test(title ?? '');
}

/** T09173：集中判定审计/覆盖核对类计划——显式 auditOnly 优先，标题只作历史兼容兜底。 */
export function isAuditPlan(p: { title?: string | null; auditOnly?: boolean | null }): boolean {
  return p.auditOnly === true || isAuditPlanTitle(p.title ?? '');
}

/** AI 解析输入的行数上限：超出的内容截断，避免超大文件拖垮模型上下文（T00438） */
const MAX_PARSE_ROWS = 300;
/** T01156：PRD 解析首轮输出预算下限。
 *  PRD 拆 WBS + 逐条需求可能产出较长 JSON，工具默认 max_tokens(4096) 常被触顶截断 → 触发精简重试硬砍 requirements≤20，静默丢需求。
 *  但预算也绝非越大越好：本轮实测把 16384 顶上去后，上游网关对单次输出上限/响应体大小有硬限制，或生成过久导致网关自身超时 → 直接报 HTTP 502（Bad Gateway）。
 *  实测该 PRD 实际输出约 4000 token，8192 给 2 倍余量既不截断、又远离网关上限，是最稳取值。 */
// T03296（G-2 覆盖率）：本文件通用通道的显式卡归属（按导入来源区分，避免落 unknown）
const PRD_IMPORT_CARD = 'ai.prd_import';
const PLAN_IMPORT_CARD = 'ai.plan_import';
const PRD_PARSE_MIN_OUTPUT_TOKENS = 12_288;
/** 2026-11-18：单轮 PRD 解析的推荐输出预算。低于该值时不再白跑一次长单轮，
 *  直接走「骨架模式」；避免 30k 字符输出被截断后静默落到分片路径。 */
const PRD_PARSE_OUTPUT_BUDGET_MIN = 16_000;
 /** 2026-11-18：单轮硬覆盖预算。模型支持更高输出时一次吃饱；供应商拒收会由 AIService 回退到 minMaxTokens。 */
const PRD_PARSE_SINGLE_MAX_TOKENS = 32_768;
 /** 2026-11-18：骨架模式输出预算——只输出 5 个里程碑 + 30~40 条 normal 标题/关联，不写长描述。 */
const PRD_PARSE_SKELETON_MAX_TOKENS = 16_384;
 /** 2026-11-18：单次 PRD 解析的最终需求上限（FR/NFR/AC/EX 四类），防止分片把风险/开放项也算成需求。
  *  2026-11-27：原文含 58 FR + 51 AC 时 65 会先保住 AC、挤掉整块 FR；上限抬到 160，
  *  且原文需求由 extractPrdSourceRequirements 全量重建，不参与该上限裁剪。 */
const PRD_PARSE_MAX_REQUIREMENTS = 160;
 /** 2026-11-18：单次 PRD 解析的可执行 normal 上限。超过时先按优先级/关联度保留，再交给质量门复核。 */
const PRD_PARSE_MAX_NORMALS = 45;
/** 2026-11-18：PRD 解析失败的可执行错误码——路由层原样回传，前端据此提示「调模型」还是「改文档」。 */
class PrdParseError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PrdParseError';
    this.code = code;
  }
}
/** T01156-4：PRD 解析超时下限。maxTokens 抬到 16K 后生成更耗时，工具默认 timeoutMs(60000) 必触顶 →
 *  「连接超时（超过 60000ms）」报错（与上一轮抬高预算是同一连锁反应）。显式给 300s 兜底。 */
const PRD_PARSE_TIMEOUT_MS = 300_000;
/** T02401-A：PRD 解析**总预算**。桌面壳 api 代理与 Node fetch 的默认 headers/body 超时都是 300s，
 *  一旦首轮 + 精简重试 + 分片多轮串起来超过它，前端只会收到 `api proxy error: fetch failed`，
 *  真实原因（分片解析还在跑）被代理层吞掉。这里把整次解析压到 270s 内，超预算即明确报错，
 *  不让请求活到代理层被无声掐断。 */
const PRD_PARSE_TOTAL_TIMEOUT_MS = 270_000;
/** T02401-B：长 PRD 分片参数——按标题边界切到 ≤6k 字、最多 8 片，控制多轮 AI 成本与等待。 */
const PRD_CHUNK_CHARS = 6_000;
const PRD_CHUNK_MAX = 8;
/** T02270 复议：长文档直接分片阈值——实测 25k 字文档先跑单轮全模式白耗 147s、精简重试再耗 19s，
 *  留给分片的预算只剩 104s，5 片根本跑不完就被总预算中止。超过该阈值直接走分片，把预算全留给
 *  有效轮次；小文档仍走原单轮路径（行为逐字不变）。 */
const PRD_DIRECT_CHUNK_CHARS = 200_000;
/** T02983：分片并发度——25k 文档切 5 片，并发 2 要跑 3 波（实测 208.9~218s）；提到 5 后 5 片同一波起跑，
 *  实测总耗时 106~157s（瓶颈是供应商单次尾延迟 28~191s，不是排队）。3 并发实测反被重试拖到 270s 总预算中止，
 *  故取「片数即并发」：再多也没有第 6 片可并行。 */
const PRD_CHUNK_CONCURRENCY = 5;
/** T03700：限流自适应——单条分片最多解析轮数（首轮 + 2 次退避重试）；首次撞 429 后波次并发降到该值，
 *  给免费档供应商的并发/RPM 限制让路（实测：7 片并发 5 + 立即重试，第 6/7 片撞 429 整链作废）。 */
const PRD_CHUNK_RATE_ROUNDS = 3;
const PRD_CHUNK_RATE_CONCURRENCY = 2;

/**
 * T03700+：缺失分片诊断——片号、原因类别与**该片原文**。
 * 只回一句「第 8 片失败」时用户无从补处理；把原文带回前端，界面就能展示/复制/另存并支持单片补解析。
 */
export interface PrdFailedChunk {
  /** 1-based 片号（与提示文案同口径） */
  index: number;
  total: number;
  /** rate-limit=限流退避后仍失败；error=其它解析错误；aborted=总预算中止；not-run=中止后未发起 */
  reason: 'rate-limit' | 'error' | 'aborted' | 'not-run';
  /** 最近一次失败原因（截断 300 字） */
  message?: string;
  chars: number;
  /** T04010：该片在 PRD 全文中的字符区间（左闭右开）——落库只存区间，原文按 prd_docs.content_md 现切 */
  start: number;
  end: number;
  /** 该片原文，供查看/复制/单独补解析 */
  text: string;
}

/** T02401-C：分片解析的中间结果类型（与 aiParsePrd 返回值同构，供合并去重）。 */
interface PrdParsePart {
  requirements: Array<{ reqNo: string; title: string; content: string; sourceRef: string; priority: string; type?: string; acceptanceRefs?: string[] }>;
  drafts: PrdPlanDraftBase[];
}

/** T00500 验证修正：计划表共用美化（模板/导出同源）——冻结首行由 addWorksheet views 配置，
 *  此处负责深蓝表头白字加粗 + 指定列居中；centerKeys 由调用方显式传入（getColumn 对未知 key 会新建列导致越界，T00516 冒烟实测） */
function applyPlanSheetStyle(ws: ExcelJS.Worksheet, centerKeys: string[]): void {
  const header = ws.getRow(1);
  header.height = 22;
  header.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
    c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    c.alignment = { vertical: 'middle', horizontal: 'center' };
    c.border = { bottom: { style: 'thin', color: { argb: 'FF1F4E79' } } };
  });
  for (const key of centerKeys) ws.getColumn(key).alignment = { horizontal: 'center' };
}

/** 日期列写成真日期（Date 值）而不是文本：排序/筛选/公式才能按时间比较。
 *  空日期保持 null，交给 Excel 显示为空白。 */
function planDateValue(s: string | null | undefined): Date | null {
  if (!s) return null;
  const d = new Date(`${String(s).slice(0, 10)}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 数据区样式：细底线 + 垂直居中 + 描述列换行。表头样式由 applyPlanSheetStyle 负责。 */
function applyPlanDataStyle(ws: ExcelJS.Worksheet, wrapKeys: string[]): void {
  const keyByCol = new Map<number, string>();
  ws.columns.forEach((col, idx) => { if (col.key) keyByCol.set(idx + 1, col.key); });
  for (let r = 2; r <= ws.rowCount; r += 1) {
    const row = ws.getRow(r);
    row.eachCell({ includeEmpty: true }, (c, colNo) => {
      c.border = { bottom: { style: 'hair', color: { argb: 'FFE5E7EB' } } };
      const key = keyByCol.get(colNo) ?? '';
      c.alignment = { vertical: 'middle', horizontal: c.alignment?.horizontal ?? 'left', wrapText: wrapKeys.includes(key) };
    });
  }
}

/**
 * 从 AI 输出中提取 JSON 数组，带截断恢复（T00439）：
 * 大文档拆分时输出可能被 max_tokens 截断（JSON 未闭合），此时退化到
 * 「最后一个完整对象 + ]」补全重试，尽量抢救已生成的大部分条目。
 */
/** T00652+：扫描文本中所有**顶层 {...} 对象**（括号配平，跳过字符串与转义）。
 *  兼容大模型 JSON 瑕疵：数组元素间缺逗号、NDJSON、夹杂说明文字、尾部截断。 */
function extractTopLevelObjects(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let depth = 0;
  let startIdx = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      const next = nextStringState(ch, inStr, esc);
      inStr = next.inStr;
      esc = next.esc;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') {
      if (depth === 0) startIdx = i;
      depth += 1;
      continue;
    }
    if (ch === '}') {
      const r = flushCloseBrace(text, depth, startIdx, i, out);
      depth = r.depth;
      startIdx = r.startIdx;
    }
  }
  return out;
}

/** 字符串内逐字符推进状态机（跳过转义）：返回新的 inStr/esc */
function nextStringState(ch: string, inStr: boolean, esc: boolean): { inStr: boolean; esc: boolean } {
  if (esc) return { inStr, esc: false };
  if (ch === String.fromCodePoint(92)) return { inStr, esc: true };
  if (ch === '"') return { inStr: false, esc };
  return { inStr, esc };
}

/** 解析 [startIdx, endIdx] 区间内的顶层对象并追加到 out（解析失败则跳过） */
function pushTopLevelObject(text: string, startIdx: number, endIdx: number, out: Record<string, unknown>[]): void {
  try {
    const o = JSON.parse(text.slice(startIdx, endIdx + 1)) as unknown;
    if (o && typeof o === 'object' && !Array.isArray(o)) out.push(o as Record<string, unknown>);
  } catch { /* 跳过损坏对象 */ }
}

/** 处理右花括号：depth-1 后若闭合顶层对象则解析入列；越界 depth 归零 */
function flushCloseBrace(text: string, depth: number, startIdx: number, endIdx: number, out: Record<string, unknown>[]): { depth: number; startIdx: number } {
  const newDepth = depth - 1;
  if (newDepth === 0 && startIdx >= 0) {
    pushTopLevelObject(text, startIdx, endIdx, out);
    return { depth: newDepth, startIdx: -1 };
  }
  if (newDepth < 0) return { depth: 0, startIdx };
  return { depth: newDepth, startIdx };
}

function parseJsonArrayWithRecovery(text: string, notFoundMsg: string): unknown[] {
  const bare = text.replaceAll(/```json/gi, '').replaceAll(/```/gi, '').trim();
  const start = bare.indexOf('[');
  if (start === -1) throw new Error(notFoundMsg);
  const end = bare.lastIndexOf(']');
  try {
    const arr: unknown = JSON.parse(bare.slice(start, end > start ? end + 1 : start + 1));
    if (Array.isArray(arr)) return arr;
  } catch {
    // 截断恢复：JSON.parse 完整数组失败，尝试到「最后一个 }」为止补 ]
    const lastObj = bare.lastIndexOf('}');
    if (lastObj > start) {
      try {
        const arr: unknown = JSON.parse(bare.slice(start, lastObj + 1) + ']');
        if (Array.isArray(arr)) return arr;
      } catch { /* 落到对象扫描回退 */ }
    }
  }
  // T00652+ 回退：逐对象扫描——模型常在数组元素间**漏写逗号**（整体 parse 必失败），
  // 逐对象提取可完整救回（原实现直接抛错，导致「有结论却无数据」）
  const objs = extractTopLevelObjects(bare);
  if (objs.length > 0) return objs;
  throw new Error(notFoundMsg);
}

/** T00662：对象型 JSON 恢复解析（PRD 解析返回 {requirements, plans}）——剥离围栏、截断续补 */
function parseJsonObjectWithRecovery(text: string, notFoundMsg: string): Record<string, unknown> {
  const bare = text.replaceAll(/```json/gi, '').replaceAll(/```/gi, '').trim();
  const start = bare.indexOf('{');
  if (start === -1) throw new Error(notFoundMsg);
  const end = bare.lastIndexOf('}');
  if (end <= start) throw new Error(notFoundMsg);
  let obj: unknown;
  try {
    obj = JSON.parse(bare.slice(start, end + 1));
  } catch {
    throw new Error(notFoundMsg);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(notFoundMsg);
  return obj as Record<string, unknown>;
}

/** CSV 行文本：按行拆分 + 逗号切分（含引号单元格原样保留，粒度足够 AI 理解） */
function csvToText(buffer: Buffer): string {
  return buffer.toString('utf-8')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(0, MAX_PARSE_ROWS)
    .map((l) => l.split(',').map((c) => c.trim()).join(' | '))
    .join('\n');
}

function now(): string {
  return new Date().toISOString();
}

// ---------- 工作日计算 ----------

/** YYYY-MM-DD → 本地零点 Date（避免 toISOString 时区偏移） */
function parseDate(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error(`日期格式非法：${s}（应为 YYYY-MM-DD）`);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // 回写不一致说明是非法日（如 02-31 会被 Date 进位到 3 月）
  if (fmt(d) !== s) throw new Error(`日期非法：${s}`);
  return d;
}

function fmt(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 本地时区标签：Windows 上 Intl 会把 UTC+8 报成 Asia/Hong_Kong，对内地用户是误导，
 *  这里统一按实际偏移输出 UTC+08:00，跨平台口径稳定。 */
function localTzLabel(): string {
  const off = -new Date().getTimezoneOffset();
  const p = (n: number) => String(n).padStart(2, '0');
  return `UTC${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}
/** 本地时间戳（YYYY-MM-DD HH:mm:ss）：导出正文的「生成时间」必须与本机时区一致。
 *  此前用 toISOString() 直接截断，UTC 下比用户本地早 8 小时——凌晨导出会显示成前一天。 */
function fmtDateTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${fmt(d)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * Excel 单元格值 → 文本：Date 走 fmt，富文本对象取其 text，其余 object 显式 JSON 化
 * （避免隐式 String() 得到 "[object Object]"）。
 */
function cellValueText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return fmt(v);
  if (typeof v === 'object' && 'text' in v) return String((v as { text: unknown }).text);
  if (typeof v === 'object') return JSON.stringify(v);
  // 到这里只剩标量：交给 scalarText 统一转文本（与 HTTP/AI 回包同一口径）
  return scalarText(v);
}

/** T00764：日历上下文——holidays=放假日（工作日排除），overtime=加班日（周末/节假日上班，强制算工作日） */
interface WorkdayCal { holidays: Set<string>; overtime: Set<string>; }

function loadCalendar(): WorkdayCal {
  const rows = getDb().prepare('SELECT date, kind FROM holidays').all() as { date: string; kind: string | null }[];
  const cal: WorkdayCal = { holidays: new Set(), overtime: new Set() };
  for (const r of rows) (r.kind === 'overtime' ? cal.overtime : cal.holidays).add(r.date);
  return cal;
}

/** 工作日 = 加班日优先视为工作日；否则非周六日 且 不在节假日表 */
function isWorkday(d: Date, cal: WorkdayCal): boolean {
  if (cal.overtime.has(fmt(d))) return true;
  const wd = d.getDay();
  if (wd === 0 || wd === 6) return false;
  return !cal.holidays.has(fmt(d));
}

/** 起始日起 duration_days 个工作日的含尾结束日 */
/** T02090：本次 update 可能影响的里程碑集合——自身（若本就是里程碑，聚合可能改写其 status/progress）
 *  + deps 变更前后的全部父里程碑（child 边指向它们的行）。 */
function affectedMilestones(row: PlanTaskRow, patch: { deps?: string }): string[] {
  const ids = new Set<string>();
  if (row.kind === 'milestone') ids.add(row.id);
  for (const d of childParentIds(row.deps ?? '')) ids.add(d);
  if (patch.deps !== undefined) for (const d of childParentIds(patch.deps)) ids.add(d);
  return [...ids];
}

/** T01704：[start, end] 闭区间内的工作日数（含首尾，跳过周末/节假日、含加班日） */
function workdaysInRange(start: string, end: string, cal: WorkdayCal): number {
  const d = parseDate(start);
  const last = parseDate(end);
  let n = 0;
  while (d <= last) {
    if (isWorkday(d, cal)) n += 1;
    d.setDate(d.getDate() + 1);
  }
  return Math.max(1, n);
}

/** 定宽 YYYY-MM-DD 日期串比较器：与 Array#sort 默认的 UTF-16 码元字典序逐字等价，不抛、不用三元 */
function byIsoDateOrder(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** T01704：里程碑包络重算——里程碑的起止与工期取自其下子任务（deps 内 type='child' 指向该里程碑）
 *  的包络，替代 durationDays 推导值（swork 20 条日期失真痛点：里程碑止期晚于其子任务包络）。
 *  无子任务或包络未变时不动。
 *  T02090：子项枚举改走 util/milestoneChild 单源（与进度聚合、导入补边同一判据）。 */
function recalcMilestoneEnvelope(db: ReturnType<typeof getDb>, milestoneId: string): void {
  const m = db.prepare('SELECT id, project_id, start_date, end_date FROM plan_tasks WHERE id = ?').get(milestoneId) as
    | { id: string; project_id: string; start_date: string; end_date: string }
    | undefined;
  if (!m) return;
  const rows = db.prepare('SELECT start_date, end_date, duration_days, deps FROM plan_tasks WHERE project_id = ? AND archived = 0').all(m.project_id) as
    Array<{ start_date: string; end_date: string; duration_days: number; deps: string }>;
  const kids = rows.filter((r) => hasChildEdge(r.deps, milestoneId));
  if (kids.length === 0) return;
  // 包络取最早开始日 / 最晚结束日：日期串定宽 YYYY-MM-DD，字典序即时间序。
  // 显式比较器排序后取首尾，与旧「无比较器 sort() 取 [0]/.at(-1)」逐字等价（UTF-16 码元序），
  // 且不抛——上一版 `reduce((min,d)=>…)` 无初值，空 kids 会抛 TypeError（S6959），此处还原为不抛口径。
  const startDates = kids.map((k) => k.start_date).sort(byIsoDateOrder);
  const endDates = kids.map((k) => k.end_date).sort(byIsoDateOrder);
  const start = startDates[0];
  const end = endDates.at(-1);
  if (!start || !end || (start === m.start_date && end === m.end_date)) return;
  // T05438（P0-2）：工期口径统一——日历包络与「子项工期之和」取较大者。
  // 旧实现直接用包络覆盖 duration_days：子项并行（同一天起跑）时包络只有几天，
  // 会把 milestoneDurations() 刚写好的汇总值（如 51）冲成 4，造成「4 天 / 24 个子项 51 天」。
  // 串行排期下两者相等，行为与改造前一致；并行时工期保留工作量语义，start/end 仍是真实跨度。
  const cal = loadCalendar();
  const envelope = workdaysInRange(start, end, cal);
  const sumKids = kids.reduce((n, k) => n + Math.max(1, Math.round(Number(k.duration_days) || 1)), 0);
  const duration = Math.max(envelope, sumKids);
  // 工期取到「子项之和」时，end 必须同步按工期推移，否则会出现「工期 51 天 / 跨度 4 天」的自相矛盾。
  // 取舍：数据自洽优先于 T01704 的「止期不长于子任务」——并行排期下里程碑代表工作量，跨度本就短于工作量。
  const endFinal = duration > envelope ? calcEndDate(start, duration, cal) : end;
  db.prepare('UPDATE plan_tasks SET start_date = ?, end_date = ?, duration_days = ?, updated_at = ? WHERE id = ?')
    .run(start, endFinal, duration, now(), milestoneId);
}

function calcEndDate(start: string, durationDays: number, cal: WorkdayCal): string {
  const d = parseDate(start);
  let left = durationDays;
  while (left > 0) {
    if (isWorkday(d, cal)) left -= 1;
    if (left > 0) d.setDate(d.getDate() + 1);
  }
  return fmt(d);
}

/** 某结束日之后的下一个工作日（串行重排用） */
function nextWorkday(after: string, cal: WorkdayCal): string {
  const d = parseDate(after);
  do { d.setDate(d.getDate() + 1); } while (!isWorkday(d, cal));
  return fmt(d);
}

// ---------- T00561：显式依赖驱动排期（去掉默认串行链） ----------
// 旧行为：rescheduleFrom 把全部任务按串行瀑布隐式串联——任意任务日期/工期变动，后续全部顺延。
// 新行为：任务默认无依赖（各自保持日期）；仅当显式配置 deps（serial/parallel 指向前置任务）时联动：
//   serial：start = 全部串行前置 end 的下一工作日；parallel：start = 前置任务 start。
// 传播：从变更任务出发沿 deps 引用关系 BFS，日期有变化才继续向下传播。

/** 单任务工期收尾：end = start 起按工作日计 duration 天 */
function refreshTaskEnd(db: ReturnType<typeof getDb>, id: string, start: string, duration: number): void {
  const end = calcEndDate(start, Math.max(1, duration), loadCalendar());
  db.prepare("UPDATE plan_tasks SET start_date = COALESCE(NULLIF(?, ''), start_date), end_date = ?, updated_at = ? WHERE id = ?")
    .run(start, end, now(), id);
}

/** 沿显式 deps 依赖图传播重算（BFS）：serial 后移 / parallel 对齐前置开始日。
 *  T02090：本地 parseDeps 副本删除，统一走 util/planDeps.parsePlanDeps（T01284 单源）；
 *  `child` 边（结构性归属）**不参与**日期传播——否则子任务 start 会被对齐到里程碑 start
 *  （里程碑 start 又取自子任务包络，互为前提造成日期污染与抖动）。 */
function rescheduleDependents(db: ReturnType<typeof getDb>, projectId: string, seedId: string): void {
  const cal = loadCalendar();
  const all = db.prepare(
    'SELECT id, title, start_date, end_date, duration_days, deps, kind FROM plan_tasks WHERE project_id = ? AND archived = 0',
  ).all(projectId) as Array<{ id: string; title: string; start_date: string; end_date: string; duration_days: number; deps: string; kind: string }>;
  const map = new Map(all.map((r) => [r.id, { ...r }]));
  const upd = db.prepare('UPDATE plan_tasks SET start_date = ?, end_date = ?, updated_at = ? WHERE id = ?');
  const t = now();
  const queue = [seedId];
  const touched = new Set<string>([seedId]);

  const dependStart = (
    rel: { id: string; type: string },
    seed: { id: string; start_date: string; end_date: string },
    deps: Array<{ id: string; type: string }>,
  ): string | null => {
    if (rel.type === 'serial') {
      const ends = deps.filter((d) => d.type === 'serial')
        .map((d) => map.get(d.id)?.end_date)
        .filter(isDate)
        .sort((a, b) => a.localeCompare(b));
      if (ends.length > 0) return nextWorkday(ends.at(-1)!, cal);
      return null;
    }
    if (rel.type !== 'parallel') return null; // child（T02090）：归属边，不排期
    if (!isDate(seed.start_date)) return null;
    return seed.start_date;
  };
  const commit = (row: { id: string; start_date: string; end_date: string }, start: string, end: string): void => {
    if (start !== row.start_date || end !== row.end_date) {
      upd.run(start, end, t, row.id);
      row.start_date = start; row.end_date = end;
      touched.add(row.id); queue.push(row.id);
    }
  };

  while (queue.length > 0) {
    const seed = map.get(queue.shift()!);
    if (!seed) continue;
    for (const row of all) {
      if (touched.has(row.id)) continue;
      const deps = parsePlanDeps(row.deps);
      const rel = deps.find((d) => d.id === seed.id);
      if (!rel) continue;
      const start = dependStart(rel, seed, deps);
      if (start === null) continue;
      const end = calcEndDate(start, Math.max(1, row.duration_days), cal);
      commit(row, start, end);
    }
  }
}

// ---------- 时间线重排 ----------

interface RescheduleOpts {
  /** 首行显式开始日（用户改开始日时传入；缺省=首行保持自身 start_date 作锚点） */
  firstStartDate?: string;
  /** 前一任务结束日（中间删除/改工期时传入，后续从其下一工作日顺延） */
  afterEndDate?: string;
}

/**
 * 从指定 sort_order 起向后串行重排（单事务）：
 * 首行开始日 = firstStartDate ?? afterEndDate 的下一工作日 ?? 自身 start_date；
 * 后续每行开始日 = 前一任务结束日之后的下一个工作日（串行瀑布，跳过周末与节假日）。
 *
 * 性能：UPDATE 语句**预编译一次**（原实现把 db.prepare 放在循环体内，重排 N 行要编译 N 次语句，
 * 在 2000+ 计划规模下是主要开销）；updated_at 取同一次 now()，避免逐行构造时间戳。
 */
function rescheduleFrom(db: ReturnType<typeof getDb>, projectId: string, fromOrder: number, opts: RescheduleOpts = {}): void {
  const cal = loadCalendar();
  const rows = db.prepare(
    'SELECT id, start_date, duration_days, sort_order FROM plan_tasks WHERE project_id = ? AND archived = 0 AND sort_order >= ? ORDER BY sort_order',
  ).all(projectId, fromOrder) as Array<Pick<PlanTaskRow, 'id' | 'start_date' | 'duration_days' | 'sort_order'>>;
  if (rows.length === 0) return;
  const upd = db.prepare('UPDATE plan_tasks SET start_date = ?, end_date = ?, updated_at = ? WHERE id = ?');
  const t = now();
  let prevEnd: string | null = null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    let start: string;
    if (i === 0) {
      start = opts.firstStartDate ?? (opts.afterEndDate ? nextWorkday(opts.afterEndDate, cal) : (r.start_date || fmt(new Date())));
    } else {
      start = nextWorkday(prevEnd!, cal);
    }
    const end = calcEndDate(start, Math.max(1, r.duration_days), cal);
    upd.run(start, end, t, r.id);
    prevEnd = end;
  }
}

/** 合法 YYYY-MM-DD 判定（用于容忍建行后尚未重排的 end_date='' 过渡态） */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function isDate(s: string | null | undefined): s is string {
  return typeof s === 'string' && DATE_RE.test(s);
}

/**
 * 首个「可能受某日期变更影响」行的 sort_order；无则 null（该项目在该日期前已全部结束，时间线不受影响）。
 *
 * 依据：串行瀑布下 end_date 随 sort_order 单调不减，故 end_date < sinceDate 的行不可能受影响
 * （其 start/end 全落在 sinceDate 之前，工作日计数与串行推导均不变）。
 * end_date='' （建行后未重排的过渡态）视为受影响，避免漏排。
 */
function firstAffectedOrder(db: ReturnType<typeof getDb>, projectId: string, sinceDate: string): number | null {
  const row = db.prepare(
    "SELECT sort_order FROM plan_tasks WHERE project_id = ? AND archived = 0 AND (end_date = '' OR end_date >= ?) ORDER BY sort_order LIMIT 1",
  ).get(projectId, sinceDate) as { sort_order: number } | undefined;
  return row ? row.sort_order : null;
}

/** 某 sort_order 之前最近一行的结束日（用于「从某位置起衔接」时取锚点） */
function prevEndBefore(db: ReturnType<typeof getDb>, projectId: string, sortOrder: number): string | null {
  const prev = db.prepare(
    'SELECT end_date FROM plan_tasks WHERE project_id = ? AND archived = 0 AND sort_order < ? ORDER BY sort_order DESC LIMIT 1',
  ).get(projectId, sortOrder) as { end_date: string } | undefined;
  return prev && isDate(prev.end_date) ? prev.end_date : null;
}

/**
 * T00470：启动对账——待办与计划状态一致性兜底。
 * 背景：AI/脚本可能直写 sqlite（绕过 TaskService.update 的 syncPlanOnStatusChange），
 * 导致 task=done 而关联 plan 仍非 done。启动时按「task done → plan done + progress 100」
 * 单向对齐（保守：不反向改写 plan→待办/doing，避免覆盖用户手动排期语义）。
 * T02090：**带子项的里程碑除外**——其状态由进度聚合作主（recalcMilestoneProgress，
 * 见下方启动链末尾），若这里按关联待办抢先置 done，会出现「子项未齐里程碑已 done」
 * （正是 T02042 红线要防的）。聚合作主意味着：子项没齐，即使关联待办 done 也不放行。
 * 返回对齐行数（用于启动日志观测）。
 */
export function reconcileLinkedPlanStatuses(): number {
  const db = getDb();
  const cands = db.prepare(
    `SELECT p.id FROM plan_tasks p JOIN tasks t ON t.id = p.linked_task_id
      WHERE p.archived = 0 AND p.status != 'done' AND t.status = 'done'`,
  ).all() as Array<{ id: string }>;
  const own = cands.map((c) => c.id).filter((id) => !milestoneHasChildren(db, id));
  if (own.length === 0) return 0;
  // T03186：对账也是一条「置 done」的写入路径，须同步记完成时刻——否则燃尽图会把它们
  // 归入 unknownCompleted（既非缺失也不画下降点），完成日口径失真。
  const upd = db.prepare("UPDATE plan_tasks SET status = 'done', progress = 100, completed_at = COALESCE(completed_at, ?), updated_at = ? WHERE id = ?");
  let fixed = 0;
  db.transaction(() => {
    for (const id of own) {
      const ts = now();
      fixed += upd.run(ts, ts, id).changes;
    }
  })();
  return fixed;
}

/** 计划状态 → 关联待办状态映射（MTask 待办仅「待办/完成」两态） */
function taskStatusForPlan(ps: PlanStatus): 'todo' | 'done' {
  return ps === 'done' ? 'done' : 'todo';
}

/**
 * T01266：需求追溯维度（req_ids）的计划→待办状态同步。
 * 需求跟踪矩阵里「需求→计划」与「需求→待办」是通过 req_ids 建立的追溯关联，
 * 与计划页 plan_tasks.linked_task_id 直接关联是两套独立机制。仅 linked_task_id 关联的
 * 待办会在计划完成时被同步（见 update / linkTodo），而矩阵 req_ids 关联的待办不会跟随——
 * 表现为「矩阵里关联了待办、再把计划标记完成，待办状态不动」。本函数把计划状态传播到
 * 所有与该计划共享至少一个需求的未归档待办，实现需求闭环。语义与 linked_task_id 同步一致：
 * 计划完成→待办同步完成；其余→待办回到待办（可回退）。
 */
function syncReqLinkedTasks(db: ReturnType<typeof getDb>, projectId: string, planReqIds: string[], planStatus: PlanStatus): void {
  if (planReqIds.length === 0) return;
  const tasks = db.prepare(
    `SELECT id, req_ids FROM tasks
      WHERE project_id = ? AND archived = 0 AND COALESCE(audit_only, 0) = 0
        AND req_ids IS NOT NULL AND req_ids != '' AND req_ids != '[]'`,
  ).all(projectId) as Array<{ id: string; req_ids: string | null }>;
  if (tasks.length === 0) return;
  const ts = taskStatusForPlan(planStatus);
  const upd = db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?');
  for (const tk of tasks) {
    const tIds = parseLinkIds(tk.req_ids);
    if (tIds.some((x) => planReqIds.includes(x))) upd.run(ts, now(), tk.id);
  }
}

/**
 * 计划解除旧需求关联后，重算与该需求共享关联的真实待办：
 * 仍有已完成真实计划覆盖其任一需求 → done，否则回到 todo（避免旧计划完成态永久滞留在待办上）。
 * 审计计划/审计待办不参与推导。
 */
function rederiveReqLinkedTasks(db: ReturnType<typeof getDb>, projectId: string, reqIds: string[]): void {
  if (reqIds.length === 0) return;
  const tasks = db.prepare(
    `SELECT id, req_ids FROM tasks
      WHERE project_id = ? AND archived = 0 AND COALESCE(audit_only, 0) = 0
        AND req_ids IS NOT NULL AND req_ids != '' AND req_ids != '[]'`,
  ).all(projectId) as Array<{ id: string; req_ids: string | null }>;
  if (tasks.length === 0) return;
  const donePlans = db.prepare(
    `SELECT req_ids FROM plan_tasks
      WHERE project_id = ? AND archived = 0 AND COALESCE(audit_only, 0) = 0 AND status = 'done'
        AND req_ids IS NOT NULL AND req_ids != '' AND req_ids != '[]'`,
  ).all(projectId) as Array<{ req_ids: string }>;
  const doneReqIds = new Set(donePlans.flatMap((p) => parseLinkIds(p.req_ids)));
  const removed = new Set(reqIds);
  const setStatus = db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?');
  for (const tk of tasks) {
    const tIds = parseLinkIds(tk.req_ids);
    if (!tIds.some((id) => removed.has(id))) continue;
    const next = tIds.some((id) => doneReqIds.has(id)) ? 'done' : 'todo';
    setStatus.run(next, now(), tk.id);
  }
}

/** AI 条目标准结构（草稿） */
type PlanDraft = { title: string; description: string; startDate: string; durationDays: number; assignee: string; status: PlanStatus };

/** AI 原始条目 → 标准计划草稿：title 必填，startDate 规范化，durationDays≥1，status 枚举兜底；非法条目返回 null */
function normalizeDraft(entry: unknown): PlanDraft | null {
  if (!entry || typeof entry !== 'object') return null;
  const o = entry as Record<string, unknown>;
  const title = typeof o.title === 'string' ? o.title.trim() : '';
  if (!title) return null;
  const statusRaw = String(o.status);
  const status = PLAN_STATUSES.has(statusRaw as PlanStatus) ? (statusRaw as PlanStatus) : 'todo';
  const startDate = typeof o.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.startDate.trim()) ? o.startDate.trim() : '';
  return {
    title,
    description: typeof o.description === 'string' ? o.description : '',
    startDate,
    durationDays: Math.max(1, Math.floor(Number(o.durationDays) || 1)),
    assignee: typeof o.assignee === 'string' ? o.assignee : '',
    status,
  };
}

// ---------- 服务 ----------

/** 工期归一：直接整数≥1 或 由 开始/结束日期 自然日差换算（≥1）；否则返回 null（调用方报错） */
function resolveDuration(durationRaw: string, start: string, endDate: string): number | null {
  let duration = Number(durationRaw);
  if (!Number.isInteger(duration) || duration < 1) {
    if (endDate) {
      try {
        const s0 = new Date(start).getTime();
        const e0 = new Date(fmt(parseDate(endDate))).getTime();
        if (Number.isFinite(s0) && Number.isFinite(e0) && e0 >= s0) duration = Math.max(1, Math.round((e0 - s0) / 86400000) + 1);
      } catch { /* 保持非法判定 */ }
    }
  }
  return (!Number.isInteger(duration) || duration < 1) ? null : duration;
}

/** 解析 req_ids JSON 字段为字符串数组（非法/空 → 空数组） */
function parseLinkIds(json: string | null): string[] {
  try {
    const a = json ? (JSON.parse(json) as unknown) : [];
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * M6-6.1（T01156）：反向覆盖检查——需求清单中有、却未被任何 WBS 计划 reqNos 关联的需求编号。
 * 旧 coverageWarn 仅当「所有计划 reqNos 全空」时才告警，漏掉了「部分需求无人认领」的静默缺口
 * （典型表现：需求清单 25 条、WBS 22 条，但仅前 15 条需求被关联，后 10 条 REQ-016…REQ-025 不可追溯）。
 */
function collectUncoveredReqNos(
  requirements: Array<{ reqNo: string }>,
  drafts: Array<{ reqNos: string[]; title?: string; auditOnly?: boolean }>,
): string[] {
  // T03700+：归一化编号比对；T09171：覆盖核对/审计卡不是真实交付任务，不计入「已覆盖」统计。
  const referenced = new Set<string>();
  for (const d of drafts) {
    if (isAuditPlan(d)) continue;
    for (const n of d.reqNos) referenced.add(normalizedReqNoKey(n));
  }
  return requirements.map((r) => r.reqNo).filter((no) => !referenced.has(normalizedReqNoKey(no)));
}

/** T09171/T09175：结构化未覆盖需求条目（reqNo/标题/优先级/覆盖状态/是否仅覆盖卡）。 */
export interface PrdUncoveredRequirement {
  reqNo: string;
  title: string;
  priority: string;
  /** only_audit=仅被审计/覆盖核对卡承接；uncovered=没有任何计划承接 */
  coverage: 'only_audit' | 'uncovered';
  onlyCoverage: boolean;
  blocking: boolean;
}

/** T09171/T09175：覆盖质量门结构化结果（预览/导入/解析响应共用同一判定，避免口径分叉）。 */
export interface PrdCoverageGate {
  ok: boolean;
  blocked: boolean;
  needsConfirm: boolean;
  blockingReqNos: string[];
  onlyCoverageReqNos: string[];
  uncovered: PrdUncoveredRequirement[];
  message: string;
}

export function buildPrdCoverageGate(
  reqs: Array<{ reqNo?: string; title?: string; priority?: string }>,
  plans: Array<{ title?: string; kind?: PlanKind; wbsCode?: string; auditOnly?: boolean; reqNos?: string[]; acceptanceRefs?: string[] }>,
): PrdCoverageGate {
  const empty: PrdCoverageGate = { ok: true, blocked: false, needsConfirm: false, blockingReqNos: [], onlyCoverageReqNos: [], uncovered: [], message: '' };
  // 仅导入需求、不导入任何计划时覆盖门不适用（合法场景）。
  if (plans.length === 0) return empty;
  const realRefs = new Set<string>();
  const auditRefs = new Set<string>();
  for (const p of plans) {
    if (resolvePrdKind(p.title ?? '', p.kind, p.wbsCode) !== 'normal') continue;
    const refs = [...(p.reqNos ?? []), ...(p.acceptanceRefs ?? [])]
      .map((x) => normalizedReqNoKey(x)).filter(Boolean);
    const bucket = isAuditPlan(p) ? auditRefs : realRefs;
    for (const ref of refs) bucket.add(ref);
  }
  const uncovered: PrdUncoveredRequirement[] = [];
  for (const r of reqs) {
    const reqNo = (r.reqNo ?? '').trim();
    if (!reqNo || /p[23]/i.test(r.priority ?? '')) continue;
    const key = normalizedReqNoKey(reqNo);
    if (!key || realRefs.has(key)) continue;
    const onlyCoverage = auditRefs.has(key);
    uncovered.push({
      reqNo,
      title: r.title ?? '',
      priority: (r.priority ?? 'p1').toLowerCase(),
      coverage: onlyCoverage ? 'only_audit' : 'uncovered',
      onlyCoverage,
      blocking: true,
    });
  }
  const blockingReqNos = uncovered.map((x) => x.reqNo);
  const onlyCoverageReqNos = uncovered.filter((x) => x.onlyCoverage).map((x) => x.reqNo);
  const p0 = uncovered.filter((x) => x.priority === 'p0');
  const p1 = uncovered.filter((x) => x.priority !== 'p0');
  const sample = uncovered.slice(0, 8).map((x) => `${x.reqNo}《${x.title.slice(0, 16)}》`).join('、');
  const message = uncovered.length === 0
    ? ''
    : `有 ${uncovered.length} 条 P0/P1 需求未被真实任务承接（P0 ${p0.length} 条、P1 ${p1.length} 条；其中只被覆盖核对卡承接 ${onlyCoverageReqNos.length} 条：${sample}${uncovered.length > 8 ? '…' : ''}）——请补真实交付任务`;
  return {
    ok: uncovered.length === 0,
    blocked: uncovered.length > 0,
    needsConfirm: uncovered.length > 0,
    blockingReqNos,
    onlyCoverageReqNos,
    uncovered,
    message,
  };
}

/** M6-6.1：可追溯性缺口 → 人话告警（全未关联 / 部分未关联两种情况文案不同）
 *  T03700+：只报编号会让用户无法跨次比对（编号每次解析都按出现顺序重排，缺口集合看起来「每次都不一样」），
 *  因此带出需求标题，并明确说明编号会重排。 */
function buildCoverageWarn(draftCount: number, requirements: Array<{ reqNo: string; title: string; priority?: string }>, uncovered: string[]): string {
  if (draftCount === 0 || requirements.length === 0) return '';
  if (uncovered.length === 0) return '';
  if (uncovered.length === requirements.length) return '本次解析的计划节点未关联到任何需求编号——可在矩阵面板中手动建立关联';
  const priorityOf = new Map(requirements.map((r) => [r.reqNo, (r.priority ?? '').toLowerCase()]));
  // 2026-11-18：P2/P3 未排期是范围闸门的正常结果，不是「不可追溯」，不要和 P0/P1 缺口混为一谈。
  const outOfScope = uncovered.filter((no) => /p[23]/i.test(priorityOf.get(no) ?? ''));
  const inScope = uncovered.filter((no) => !/p[23]/i.test(priorityOf.get(no) ?? ''));
  const scopeNote = outOfScope.length > 0
    ? `；另有 ${outOfScope.length} 条 P2/P3 按范围闸门未进入本期 WBS（仍保留在需求矩阵）`
    : '';
  if (inScope.length === 0) {
    return `有 ${uncovered.length} 条 P2/P3 需求按范围闸门未进入本期 WBS（仍保留在需求矩阵）——如需本期交付，请在矩阵面板手动关联计划`;
  }
  const titleOf = new Map(requirements.map((r) => [r.reqNo, r.title]));
  const list = inScope.slice(0, 8).map((no) => `${no}《${(titleOf.get(no) ?? '').slice(0, 16)}》`).join('、');
  const more = inScope.length > 8 ? '…' : '';
  return `有 ${inScope.length} 条本期需求未被任何 WBS 计划关联（${list}${more}）——这些需求当前不可追溯，建议补计划或在矩阵面板手动关联${scopeNote}；`
    + '编号每次解析会按出现顺序重排，跨次比对请以需求标题为准';
}

// T09172：旧的 applyAutoGapFill 死代码已清理；解析主流程改由 finalizePrdParseResult →
// ensurePrdRequirementCoverage({ autoFillGap: true }) 确定性补拆真实「实现：/执行验收：」任务。
type PrdPlanDraft = PrdPlanDraftBase;

/** M6-6.1：导出 Markdown 的单元格转义（管道符转义 + 换行压平，避免撑坏表格） */
type MdCell = (s: string | null | undefined) => string;

/** M6-6.1：WBS 类型 → 表内人话标签 */
function planKindLabel(kind: string | undefined): string {
  if (kind === 'milestone') return '里程碑';
  if (kind === 'daily') return '日常';
  return '任务';
}

/** M6-6.1：追加「任务清单」表到导出正文 */
function pushTaskTable(
  lines: string[],
  tasks: Array<{ task_no: string | null; title: string; status: string; priority: string; verified: number }>,
  esc: MdCell,
): void {
  // P2-9：显式锚点——中文标题在不同 Markdown 渲染器里的 slug 规则不一（有的保留中文、有的转码），
  // 目录链接若依赖标题自动 slug 会指空；固定 <a id> 让飞书/GitHub/VSCode 都能跳。
  lines.push('<a id="mtask-tasks"></a>', '', `## 任务清单（${tasks.length} 条）`, '', '| 编号 | 标题 | 状态 | 优先级 | 验证 |', '| --- | --- | --- | --- | --- |');
  for (const t of tasks) {
    lines.push(`| ${t.task_no ?? '—'} | ${esc(t.title)} | ${t.status} | ${t.priority} | ${t.verified ? '✓' : ''} |`);
  }
  lines.push('');
}

/** M6-6.1：追加「项目计划 / WBS」表到导出正文 */
function pushPlanTable(lines: string[], plans: PlanTaskRow[], esc: MdCell): void {
  lines.push('<a id="mtask-plans"></a>', '', `## 项目计划 / WBS（${plans.length} 条）`, '', '| 类型 | 标题 | 开始 | 结束 | 工期 | 进度 | 状态 | 负责人 |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const p of plans) {
    const kindLabel = planKindLabel((p as { kind?: string }).kind);
    lines.push(`| ${kindLabel} | ${esc(p.title)} | ${p.start_date} | ${p.end_date} | ${p.duration_days} | ${p.progress}% | ${p.status} | ${esc(p.assignee) || '—'} |`);
  }
  lines.push('');
}

/** M6-6.1：追加「需求跟踪矩阵」表（T01361：关联计划读真实字段 linkedPlans，与界面矩阵同源） */
function pushReqTable(lines: string[], reqs: RequirementRow[], esc: MdCell): void {
  lines.push('<a id="mtask-reqs"></a>', '', `## 需求跟踪矩阵（${reqs.length} 条）`, '', '| 编号 | 需求 | 状态 | 关联计划 |', '| --- | --- | --- | --- |');
  for (const r of reqs) {
    const reqNo = r.req_no == null ? '—' : String(r.req_no);
    const status = r.status == null ? 'todo' : String(r.status);
    lines.push(`| ${reqNo} | ${esc(r.title)} | ${status} | ${r.linkedPlans.map((x) => esc(x.title)).join('、') || '—'} |`);
  }
  lines.push('');
}

function applyLinkToggle(ids: string[], reqId: string, linked: boolean): { ids: string[]; added: boolean } {
  const has = ids.includes(reqId);
  if (linked && !has) ids.push(reqId);
  if (!linked && has) ids.splice(ids.indexOf(reqId), 1);
  return { ids, added: linked && !has };
}

/**
 * M6-6.1（T01266）：需求追溯的反向同步——把待办关联到某需求时，若该需求已被某个「已完成」计划覆盖，
 * 则该待办同步标记完成（与计划页 linked_task_id 同步语义一致），避免「先完成计划、后关联待办」的状态滞后。
 */
function syncTaskCoveredDone(db: ReturnType<typeof getDb>, projectId: string, taskId: string, reqId: string): void {
  const donePlans = db.prepare(
    `SELECT req_ids FROM plan_tasks
      WHERE project_id = ? AND archived = 0 AND COALESCE(audit_only, 0) = 0 AND status = 'done'
        AND req_ids IS NOT NULL AND req_ids != ''`,
  ).all(projectId) as Array<{ req_ids: string }>;
  if (!donePlans.some((p) => parseLinkIds(p.req_ids).includes(reqId))) return;
  db.prepare("UPDATE tasks SET status = 'done', updated_at = ? WHERE id = ? AND COALESCE(audit_only, 0) = 0").run(now(), taskId);
}

/**
 * T03700+：需求编号归一化——只用于**匹配**，不改变文档语义。
 * 模型对同一编号的写法会漂移（REQ-1 / REQ-001 / 需求1 / 001），按字符串精确匹配会让计划
 * 的 reqNos 关联整条落空，进而把「已覆盖」误报成「不可追溯」（实测同一份覆盖关系仅因写法
 * 不补零就产生 24/24 条假缺口）。无法识别的写法（如 NFR-001、REQ-001-2）原样保留。
 */
function normalizedReqNoKey(raw: string): string {
  const s = raw.trim().replaceAll(/\s+/g, '').replaceAll(/[０-９]/g, (d) => String.fromCodePoint(d.charCodeAt(0) - 0xFEE0)).replaceAll('－', '-');
  if (!s) return '';
  // 2026-11-17：AC 是独立编号空间（AC-1/AC-01/AC_01 视为同一条验收项）。
  // 旧实现只归一 REQ，导致计划写的 AC-1 与需求行的 AC-01 匹配不上，质量门误报「AC 未映射」。
  // 2026-11-21：模型在覆盖卡里把验收项写成 REQ-AC-01，旧正则只认 AC-01，
  // 导致同一批 AC 被当成两套编号，预览/导入二次兜底生成重复覆盖卡。
  const ac = /^(?:REQ[-_:：]?)?AC[-_:：]?0*(\d+)$/i.exec(s);
  if (ac) return `AC-${String(Number(ac[1])).padStart(2, '0')}`;
  const m = /^(?:REQ(?:UIREMENT)?|R|需求(?:编号)?|要求)?[-_:：]?0*(\d+)$/i.exec(s);
  if (!m) return s.toUpperCase();
  return `REQ-${String(Number(m[1])).padStart(3, '0')}`;
}

/** 2026-12-05：R-域-序号 与 FR-域-序号 是同一需求族的两种写法（猛剧 PRD 用 R-COM-01，
 * 模型习惯改写成 FR-COM-01）。只做「域-序号」级兜底映射，不把 NFR-01/FR-01 混为一谈。
 * 2026-12-06：序号补零也归一（FR-COM-1 与 R-COM-01 视为同一族），域名不再限制 8 个字符。 */
function prdReqFamilyKey(raw: string): string {
  const s = normalizedReqNoKey(raw ?? '');
  const m = /^(?:FR|R)[-_:：]([A-Z][A-Z0-9_-]*?)[-_](\d+)([A-Za-z]?)$/i.exec(s);
  if (!m) return '';
  const domain = m[1].toUpperCase().replaceAll('_', '-');
  const seq = String(Number(m[2]));
  const suffix = (m[3] ?? '').toUpperCase();
  return `${domain}-${seq}${suffix}`;
}

/** T04010：PRD 正文内容哈希——失败片索引与 prd_docs 正文按同一哈希对齐，正文改过则不拿旧区间硬切 */
function prdDocHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** T03700+：模型常把多个编号塞进一个字符串（"REQ-001、REQ-002" / "REQ-001 REQ-002"），先拆后归一 */
function splitReqNoRefs(raw: string): string[] {
  return raw.split(/[,，、;；/|]+/).map((x) => x.trim()).filter(Boolean).flatMap((part) => {
    // 空白分隔仅在**每一段都像编号**时才拆，避免把 "REQ-001 实现" 里的说明文字当成编号
    const segs = part.split(/\s+/);
    return segs.length > 1 && segs.every((s) => /^(?:REQ(?:UIREMENT)?|R|需求(?:编号)?|要求)?[-_:：]?\d+$/i.test(s)) ? segs : [part];
  });
}

/** PRD 解析：单条原始需求 → 归一化需求（reqNo 查重去重 + priority 枚举兜底；标题缺失返回 null） */
function normalizeRequirement(
  r: unknown,
  requirements: Array<{ reqNo: string; title: string; content: string; sourceRef: string; priority: string; type?: string; acceptanceRefs?: string[] }>,
  seenNo: Set<string>,
): void {
  if (!r || typeof r !== 'object') return;
  const o = r as Record<string, unknown>;
  let title = typeof o.title === 'string' ? o.title.trim() : '';
  if (!title) return;
  const type = typeof o.type === 'string' ? o.type.trim().toUpperCase() : undefined;
  // 2026-11-18：AC 与 EX 可能同标题（实测 REQ-027/AC-14 都叫“重启不重发在途任务”）。
  // 验收项统一加前缀，既区分类型也让需求矩阵一眼可读；已带前缀的不重复加。
  if (type === 'AC' && !/^验收标准[:：]/.test(title)) title = `验收标准：${title}`;
  let reqNo = typeof o.reqNo === 'string' && o.reqNo.trim() ? o.reqNo.trim() : `REQ-${String(requirements.length + 1).padStart(3, '0')}`;
  // T03700+：编号统一为 REQ-### 形式再查重——REQ-1 与 REQ-001 是同一个编号，不能各占一行
  reqNo = normalizedReqNoKey(reqNo) || reqNo;
  if (seenNo.has(reqNo)) reqNo = `${reqNo}-${requirements.length + 1}`;
  seenNo.add(reqNo);
  const prRaw = typeof o.priority === 'string' ? o.priority.trim().toLowerCase() : '';
  const pr = ['low', 'normal', 'high', 'urgent', 'p0', 'p1', 'p2', 'p3'].includes(prRaw) ? prRaw : 'normal';
  requirements.push({
    reqNo,
    title,
    content: typeof o.content === 'string' ? o.content : '',
    sourceRef: typeof o.sourceRef === 'string' ? o.sourceRef : '',
    priority: pr,
    type,
    acceptanceRefs: Array.isArray(o.acceptanceRefs) ? o.acceptanceRefs.filter((x): x is string => typeof x === 'string') : undefined,
  });
}

/** PRD 解析：原始需求条目 → 归一化需求数组（reqNo 顺序编号 + 查重去重，priority 枚举兜底） */
function normalizeRequirements(raw: unknown[]): Array<{ reqNo: string; title: string; content: string; sourceRef: string; priority: string; type?: string; acceptanceRefs?: string[] }> {
  const requirements: Array<{ reqNo: string; title: string; content: string; sourceRef: string; priority: string; type?: string; acceptanceRefs?: string[] }> = [];
  const seenNo = new Set<string>();
  for (const r of raw) {
    normalizeRequirement(r, requirements, seenNo);
  }
  return requirements;
}

/** T01001：解析 AI 是否已明确给出计划类型；未给时按 WBS 编号的层级结构兜底判定里程碑。
 *  多级编号（如 "1.1 需求评审"）必为明细任务；一级编号开头（如 "1 M1 平台搭建"）即顶层=阶段里程碑。
 *  用结构（WBS 层级）而非关键词识别，避免把普通任务误判为里程碑。 */
function resolvePrdKind(title: string, kindRaw: unknown, wbsCode?: string): PlanKind {
  // T01361（S6551）：kindRaw 非 string 时不再做 String() 兜底——来源均为 TEXT 列/JSON 字符串，
  // 非字符串值原本也匹配不到任何 PlanKind，行为等价（同样落按编号兜底分支）
  const k = (typeof kindRaw === 'string' ? kindRaw : '').trim().toLowerCase();
  if (k === 'milestone' || k === 'normal' || k === 'daily') return k as PlanKind;
  // 结构字段优先：带点层级的一律明细；单段 code（M1/1/P0-1/EX/Q/F/R-1）为阶段顶层
  if (wbsCode) {
    if (wbsCode.includes('.')) return 'normal';
    if (/^(?:M\d+|\d+|P[01]-\d+|EX|Q|F|R-\d+)$/i.test(wbsCode)) return 'milestone';
  }
  // 多级编号（1.1/2.3）→ 明细任务
  if (/^\s*\d+(\.\d+)+\s*[.\sA-Za-z0-9]/.test(title)) return 'normal';
  // 单级编号开头（1 xxx / M1 xxx）→ 该 PRD 的两级结构中顶层即阶段里程碑
  if (/^\s*(?:\d+|M\d+|P[01]-\d+|EX|Q|F|R-\d+)\s+/.test(title)) return 'milestone';
  return 'normal';
}

/**
 * T01001 二轮：里程碑工期汇总——里程碑的工期 = 其下明细任务工期之和（原地改写）。
 * 口径与项目管理页「里程碑汇总（milestoneMeta）」一致：本里程碑之后、下一里程碑之前的非里程碑条目即其明细。
 * 目的：AI 给出的里程碑工期常与其明细合计不相等（实测 M1=4、明细合计 5），导入后两边对不上；
 * 这里在落库前统一按明细汇总，保证里程碑工期与其子任务合计恒等（无明细时保留原值）。
 */
function milestoneDurations(
  items: Array<{ kind?: PlanKind; durationDays?: number; title?: string; wbsCode?: string; parentCode?: string }>,
  /** 2026-11-10 质量复核：系统补齐占位行不计入里程碑汇总（与 intervalChildEdges 的 child 归属口径一致） */
  skip?: (index: number) => boolean,
): number[] {
  const out = items.map((it) => Math.max(1, Math.floor(Number(it?.durationDays) || 1)));
  // 2026-11-22：覆盖核对卡是管理动作，不是交付任务——不计入里程碑工期（否则 6 张卡会把 M5 抬高 6 天）。
  const isCoverage = (idx: number): boolean => isAuditPlan(items[idx] ?? {});
  // 结构优先：有 wbsCode/parentCode 时按树汇总，行序不再参与父子判定
  const tree = deriveWbsTree(items.map((it) => ({
    title: it.title ?? '',
    kind: it.kind,
    wbsCode: it.wbsCode,
    parentCode: it.parentCode,
  })));
  if (tree.hasStructure) {
    const sumDescendants = (root: number): number => {
      let sum = 0;
      const walk = (idx: number): void => {
        for (const child of tree.childrenOf[idx]) {
          if (skip?.(child) || isCoverage(child)) continue;
          if (items[child]?.kind !== 'milestone') sum += out[child] ?? 1;
          walk(child);
        }
      };
      walk(root);
      return sum;
    };
    for (let i = 0; i < items.length; i += 1) {
      if (items[i]?.kind !== 'milestone') continue;
      const sum = sumDescendants(i);
      if (sum > 0) out[i] = sum;
    }
    return out;
  }
  // legacy：无结构字段的旧数据仍按「本里程碑之后、下一里程碑之前」的区间口径
  for (let i = 0; i < items.length; i++) {
    if (items[i]?.kind !== 'milestone') continue;
    let sum = 0;
    for (let j = i + 1; j < items.length; j++) {
      if (items[j]?.kind === 'milestone') break;
      if (skip?.(j) || isCoverage(j)) continue;
      sum += out[j] ?? 1;
    }
    if (sum > 0) out[i] = sum; // 无明细的里程碑保留 AI 给的工期
  }
  return out;
}

/** 2026-11-18：读取 PRD 解析所用模型的输出预算。用于导入前 preflight；
 *  读不到按 0 处理（不阻断，只让调用方决定是否改走骨架模式）。 */
function prdToolOutputBudget(toolId: string): number {
  try {
    const row = getDb().prepare('SELECT max_tokens FROM ai_tools WHERE id = ? AND COALESCE(archived, 0) = 0').get(toolId) as
      { max_tokens?: number | null } | undefined;
    return Math.max(0, Number(row?.max_tokens) || 0);
  } catch {
    return 0;
  }
}

/** 2026-11-18：按需求类型做范围过滤。只丢掉模型显式标成 RISK/OPEN/REF/CONTEXT 的条目；
 *  未标 type 的历史输出保持原样，避免把老模型的有效需求误杀。 */
function filterPrdRequirements<T extends { reqNo: string; title: string; type?: string }>(requirements: T[]): T[] {
  const nonScope = new Set(['RISK', 'OPEN', 'REF', 'CONTEXT', 'DECISION', 'BACKGROUND', 'QUESTION']);
  return requirements.filter((r) => !(r.type && nonScope.has(r.type.toUpperCase())));
}

/** 2026-11-18：需求总量硬上限。AC 是最重要的验收依据，必须优先保留；
 *  其余按 FR/NFR/EX + P0/P1 排序，超出部分不进入矩阵（但仍会由覆盖告警暴露）。 */
function capPrdRequirements<T extends { reqNo: string; title: string; priority?: string; type?: string }>(requirements: T[]): T[] {
  if (requirements.length <= PRD_PARSE_MAX_REQUIREMENTS) return requirements;
  const rank = (r: T): number => {
    const type = (r.type ?? '').toUpperCase();
    const typeRank = type === 'AC' ? 0 : type === 'FR' ? 1 : type === 'NFR' ? 2 : type === 'EX' ? 3 : 4;
    const priRank = /p0/i.test(r.priority ?? '') ? 0 : /p1/i.test(r.priority ?? '') ? 1 : 2;
    return typeRank * 10 + priRank;
  };
  return [...requirements].sort((a, b) => rank(a) - rank(b)).slice(0, PRD_PARSE_MAX_REQUIREMENTS);
}

/** 2026-11-18：补齐模型常漏的结构字段。骨架模式只要求模型输出
 *  wbsCode/parentCode/priority/title/kind/durationDays/reqNos/acceptanceRefs；
 *  description/deliverable/sourceSection/taskType/estimateDays/dependsOn/complexity 一律由系统补，
 *  既压缩模型输出，也保证质量门看到的是完整结构。 */
function applyPrdPlanDefaults(drafts: PrdPlanDraft[]): void {
  const usedCodes = new Set(drafts.map((d) => (d.wbsCode ?? '').trim()).filter(Boolean));
  const nextMilestoneCode = (): string => {
    for (let i = 1; i <= 99; i += 1) if (!usedCodes.has(`M${i}`)) { usedCodes.add(`M${i}`); return `M${i}`; }
    return `M${drafts.length + 1}`;
  };
  let currentMilestone = '';
  const siblingSeq = new Map<string, number>();
  for (const d of drafts) {
    const kind = resolvePrdKind(d.title, d.kind, d.wbsCode);
    d.kind = kind;
    if (kind === 'milestone') {
      if (!d.wbsCode) d.wbsCode = nextMilestoneCode();
      d.parentCode = '';
      d.phaseCode = d.wbsCode;
      if (!d.priority) d.priority = 'p0';
      if (!d.deliverable) d.deliverable = d.title;
      if (!d.estimateDays) d.estimateDays = d.durationDays;
      const msDescLen = (d.description ?? '').replaceAll(/\s/g, '').length;
      if (msDescLen < 50) {
        const req = (d.reqNos ?? []).slice(0, 4).join('、');
        const suffix = `阶段目标：交付「${d.title}」；覆盖${req ? ` ${req}` : '本阶段相关需求'}；完成定义：阶段产物齐备并通过阶段评审，形成可复核记录。`;
        d.description = [ (d.description ?? '').trim(), suffix ].filter(Boolean).join(' ');
      }
      currentMilestone = d.wbsCode || d.title;
      continue;
    }
    const parent = (d.parentCode ?? '').trim()
      || (d.wbsCode ?? '').trim().replace(/\.\d+$/, '')
      || currentMilestone
      || drafts.find((x) => resolvePrdKind(x.title, x.kind, x.wbsCode) === 'milestone')?.wbsCode
      || 'M1';
    if (!d.parentCode) d.parentCode = parent;
    if (!d.phaseCode) d.phaseCode = parent;
    if (!d.wbsCode) {
      let n = (siblingSeq.get(parent) ?? 0) + 1;
      let code = `${parent}.${n}`;
      while (usedCodes.has(code)) {
        n += 1;
        code = `${parent}.${n}`;
      }
      siblingSeq.set(parent, n);
      usedCodes.add(code);
      d.wbsCode = code;
    }
    if (!d.priority) d.priority = 'p1';
    if (!d.deliverable) d.deliverable = d.title;
    // 2026-11-18：不再把缺失章节写成「§?」——占位符会让覆盖匹配误命中，也会污染计划表。
    // 没有真实章节时保持空值；跟踪矩阵以 reqNo 为准，章节不参与硬质量门。
    if (!d.taskType) {
      // 2026-12-05：骨架模式不输出 taskType，旧兜底把「实现素材上传端点」这类卡全判成 enabler，
      // 既误导执行类型，也会让真正的实现卡享受 enabler 的零关联放行。按动词/对象细化：
      const title = d.title.trim();
      const verification = /测试|验收|回归|验证|压测|稳定性|巡检|复核/.test(title)
        && !/验证码|验证器/.test(title);
      d.taskType = verification ? 'test'
        : /设计|架构|方案|评审|规范/.test(title) ? 'design'
        : /前端|页面|界面|交互|样式|UI/i.test(title) ? 'frontend'
        : /部署|发布|上线|运维|安装包|构建|打包|迁移|环境|密钥|配置/.test(title) ? 'ops'
        : /后端|接口|端点|服务|调度|队列|存储|数据库|日志|埋点|账本|积分/.test(title) ? 'backend'
        : /实现|开发|新增|补齐|接入|构建|改造|编写|完善|增强|支持|落盘|下载|上传/.test(title) ? 'backend'
        : 'enabler';
    }
    if (!d.complexity) d.complexity = inferPrdComplexity(d.title, d.taskType);
    normalizeNormalPlanDuration(d);
    if (!d.estimateDays) d.estimateDays = d.durationDays;
    if (!d.dependsOn || d.dependsOn.length === 0) {
      const prev = [...drafts].slice(0, drafts.indexOf(d)).reverse()
        .find((x) => resolvePrdKind(x.title, x.kind, x.wbsCode) === 'normal' && (x.parentCode ?? '') === parent);
      if (prev?.wbsCode) d.dependsOn = [prev.wbsCode];
    }
    // 2026-11-18：骨架模式不要求模型写 description；但质量门对 P0/P1 有「描述≥50字」硬闸门，
    // 空描述会让整批导入被 blocked。这里确定性补「做什么/边界/完成定义」，不依赖模型二次输出。
    const descLen = (d.description ?? '').replaceAll(/\s/g, '').length;
    if (descLen < 50) {
      const req = (d.reqNos ?? []).filter(Boolean).slice(0, 4).join('、');
      const ac = (d.acceptanceRefs ?? []).filter(Boolean).slice(0, 4).join('、');
      const suffix = `做什么：${d.title}；边界：不扩展本期范围外功能，不改变既有生产口径；完成定义：交付${d.deliverable || '可验收结果'}${req ? `，关联 ${req}` : ''}${ac ? `，通过 ${ac}` : ''}，并有可复核证据。`;
      d.description = [ (d.description ?? '').trim(), suffix ].filter(Boolean).join(' ');
    }
  }
}

/** 2026-11-18：分片/骨架后的全局收敛（确定性，不依赖模型二次输出）。
 *  ① 只保留一套里程碑；② normal 超过上限时优先保留覆盖 AC/FR 的条目；
 *  ③ 丢弃没有 milestone 归属的 normal（质量门会判孤儿，不如在解析阶段直接暴露）。 */
function consolidatePrdPlanDrafts(drafts: PrdPlanDraft[]): PrdPlanDraft[] {
  const kinds = drafts.map((d) => resolvePrdKind(d.title, d.kind, d.wbsCode));
  // 2026-11-22：覆盖核对卡是管理动作，不占 PRD_PARSE_MAX_NORMALS=45 的真实任务配额；
  // 若先被 AC 兜底插入再参与裁剪，可能挤掉真实交付任务，甚至自己也被裁掉。
  const coverageRows = drafts.filter((_, i) => kinds[i] === 'normal' && isAuditPlan(drafts[i]));
  const normals = drafts.filter((_, i) => kinds[i] === 'normal'
    && !/p[23]/i.test(drafts[i].priority ?? '')
    && !isAuditPlan(drafts[i]));
  let kept = normals;
  if (normals.length > PRD_PARSE_MAX_NORMALS) {
    const rank = (d: PrdPlanDraft): number => {
      const ac = (d.acceptanceRefs?.length ?? 0) > 0 ? 0 : 1;
      const p = /p0/i.test(d.priority ?? '') ? 0 : /p1/i.test(d.priority ?? '') ? 1 : 2;
      return ac * 10 + p;
    };
    kept = [...normals].sort((a, b) => rank(a) - rank(b)).slice(0, PRD_PARSE_MAX_NORMALS);
  }
  const keptSet = new Set(kept);
  /** P2/P3 里程碑本身也属于范围闸门：模型常把 R3 批次直接写成第 5 个里程碑，子项全被 P2/P3 过滤后
   *  只剩一个空里程碑，前端质量门仍按「P2/P3 条目进入排期」阻断。这里同步收敛里程碑骨架：
   *  - 无本期子项：整条丢弃（需求矩阵保留，后续批次再排）；
   *  - 仍有 P0/P1 子项：把里程碑优先级提升到子项最高优先级，避免父节点 P2/P3 误伤本期任务。 */
  const activeMilestones = new Set<PrdPlanDraft>();
  const milestoneCodes = new Set<string>();
  for (let i = 0; i < drafts.length; i += 1) {
    if (kinds[i] !== 'milestone') continue;
    const d = drafts[i];
    const code = (d.wbsCode ?? '').trim();
    if (!/p[23]/i.test(d.priority ?? '')) {
      activeMilestones.add(d);
      if (code) milestoneCodes.add(code);
      continue;
    }
    const scopedChildren = kept.filter((n) => {
      if (!code) return false;
      const parent = (n.parentCode ?? '').trim();
      return parent === code || (n.wbsCode ?? '').trim().startsWith(`${code}.`);
    });
    if (scopedChildren.length === 0) continue;
    d.priority = scopedChildren.some((n) => /p0/i.test(n.priority ?? '')) ? 'p0' : 'p1';
    activeMilestones.add(d);
    milestoneCodes.add(code);
  }
  if (normals.length === 0) return drafts.filter((_, i) => activeMilestones.has(drafts[i]) || coverageRows.includes(drafts[i]));
  const out: PrdPlanDraft[] = [];
  for (const d of drafts) {
    const kind = resolvePrdKind(d.title, d.kind, d.wbsCode);
    if (kind === 'milestone') {
      if (activeMilestones.has(d)) out.push(d);
      continue;
    }
    // 覆盖核对卡不受 45 条真实任务配额与 P2/P3 范围过滤影响，统一保留（后续 compact 重分组）。
    if (kind === 'normal' && isAuditPlan(d)) { out.push(d); continue; }
    // 本期质量门硬闸门：P2/P3 不进入排期（需求矩阵仍保留，后续批次再排）。
    if (/p[23]/i.test(d.priority ?? '')) continue;
    if (!keptSet.has(d)) continue;
    const parent = (d.parentCode ?? '').trim();
    if (milestoneCodes.size > 0 && parent && !milestoneCodes.has(parent)) {
      // 父节点不存在：尝试按 wbsCode 前缀回收，否则丢弃（质量门不会再看到孤儿）
      const prefix = (d.wbsCode ?? '').replace(/\.\d+$/, '');
      if (milestoneCodes.has(prefix)) d.parentCode = prefix;
      else if (!milestoneCodes.has(parent)) continue;
    }
    out.push(d);
  }
  return out;
}

/** 2026-11-18：单轮/骨架两条路径共用的收口——AC 兜底、全局收敛、反向覆盖。
 *  注意：调用方必须先把 requirements 做类型过滤与 65 条上限。 */
/** 2026-11-18：计划缺 sourceSection 时，用其 reqNos 对应需求的 sourceRef 回填。
 *  骨架模式常只写 reqNos、不写章节；回填后矩阵/计划页与质量门的章节定位一致。 */
function fillPlanSourceSectionsFromRequirements(
  requirements: PrdRequirementLite[],
  drafts: PrdCoveragePlan[],
): void {
  const reqByKey = new Map<string, PrdRequirementLite>();
  for (const r of requirements) {
    const key = normalizedReqNoKey(r.reqNo ?? '');
    if (key && !reqByKey.has(key)) reqByKey.set(key, r);
  }
  for (const d of drafts) {
    if (usableSourceSection(d.sourceSection)) continue;
    for (const no of d.reqNos ?? []) {
      const req = reqByKey.get(normalizedReqNoKey(no));
      const ref = usableSourceSection(req?.sourceRef);
      if (ref) {
        d.sourceSection = ref;
        break;
      }
    }
  }
}

/** 2026-11-19：模型会为了“每条需求都有计划”自行生成一批「需求追溯与覆盖核对」卡，
 *  这些卡不是交付物，且会把 normal 条数撑爆。解析收口前先移除，统一交给系统覆盖兜底重建。 */
function dropPrdCoveragePlans(drafts: PrdCoveragePlan[]): number {
  let removed = 0;
  for (let i = drafts.length - 1; i >= 0; i -= 1) {
    const d = drafts[i];
    if (resolvePrdKind(d.title, d.kind, d.wbsCode) !== 'normal') continue;
    if (!isAuditPlan(d)) continue;
    drafts.splice(i, 1);
    removed += 1;
  }
  return removed;
}

/** 2026-11-19：系统兜底生成的覆盖核对卡也可能多于所需（模型先写了一部分、系统再补一部分）。
 *  2026-11-22：不再只在「卡多于所需」时压缩——覆盖卡单卡超 6 条或跨卡重复引用时，
 *  即使卡数刚好，也必须按唯一引用重分组；否则质量门会因跨卡重复永久阻断。
 *  按每条最多 6 个关联的容量重新分组，保留前 N 张并删除多余卡。 */
function compactPrdCoveragePlans(drafts: PrdCoveragePlan[], requirements: PrdRequirementLite[]): number {
  const coverage = drafts.filter((d) =>
    resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal'
    && isAuditPlan(d));
  if (coverage.length <= 0) return 0;
  const refs: string[] = [];
  const seen = new Set<string>();
  const acRefs = new Set<string>();
  let hasDup = false;
  let oversized = false;
  for (const p of coverage) {
    const cardRefs = new Set<string>();
    for (const no of p.reqNos ?? []) {
      const key = normalizedReqNoKey(no);
      if (key) cardRefs.add(key);
    }
    for (const no of p.acceptanceRefs ?? []) {
      const key = normalizedReqNoKey(no);
      if (key) { cardRefs.add(key); acRefs.add(key); }
    }
    for (const key of cardRefs) {
      if (seen.has(key)) hasDup = true;
      else { seen.add(key); refs.push(key); }
    }
    if (cardRefs.size > PRD_COVERAGE_GROUP_SIZE) oversized = true;
  }
  if (refs.length === 0) return 0;
  const needed = Math.ceil(refs.length / PRD_COVERAGE_GROUP_SIZE);
  if (coverage.length === needed && !hasDup && !oversized) return 0;
  const sorted = [...coverage].sort((a, b) => {
    const ac = (a.wbsCode ?? '').localeCompare(b.wbsCode ?? '', undefined, { numeric: true });
    if (ac !== 0) return ac;
    return a.title.localeCompare(b.title);
  });
  const keep = sorted.slice(0, needed);
  // 唯一引用数超过现有卡容量时，克隆模板卡补足（正常情况下 ensure 已生成足够卡，这里只做防御）。
  const template = sorted[0];
  for (let i = keep.length; i < needed; i += 1) {
    const clone: PrdCoveragePlan = {
      ...template,
      title: `需求追溯与覆盖核对（${i + 1}）`,
      wbsCode: template.wbsCode ? `${template.wbsCode}-${i + 1}` : template.wbsCode,
      reqNos: [],
      acceptanceRefs: undefined,
    };
    drafts.push(clone);
    keep.push(clone);
  }
  for (const p of sorted.slice(needed)) {
    const idx = drafts.indexOf(p);
    if (idx >= 0) drafts.splice(idx, 1);
  }
  const reqByKey = new Map(requirements.map((r) => [normalizedReqNoKey(r.reqNo ?? ''), r]));
  for (let i = 0; i < keep.length; i += 1) {
    const p = keep[i];
    const group = refs.slice(i * PRD_COVERAGE_GROUP_SIZE, (i + 1) * PRD_COVERAGE_GROUP_SIZE);
    p.reqNos = group;
    const acs = group.filter((no) => acRefs.has(no));
    p.acceptanceRefs = acs.length > 0 ? acs : undefined;
    p.sourceSection = undefined;
    const labels = group.map((no) => {
      const req = reqByKey.get(no);
      return `${no}《${(req?.title ?? '').slice(0, 18)}》`;
    }).join('、');
    if (p.description) {
      p.description = p.description.replace(
        /逐条核对以下需求是否已有计划\/待办承接：[^。]*。/,
        `逐条核对以下需求是否已有计划/待办承接：${labels}。`,
      );
    }
  }
  return Math.max(0, coverage.length - keep.length);
}

export function finalizePrdParseResult(
  requirements: PrdParsePart['requirements'],
  drafts: PrdPlanDraft[],
  docText: string,
): {
  requirements: PrdParsePart['requirements'];
  drafts: PrdPlanDraft[];
  coverageWarn?: string;
  uncoveredReqNos?: string[];
  missedReqNos?: string[];
  coverageGate?: PrdCoverageGate;
  parseWarnings?: string[];
  wbsGroups: number;
} {
  // 2026-11-27 P0：原文编号/原文条目优先。模型常把 FR-MAP-01 改写成 REQ-001，
  // 或把 51 条 AC 压缩/改题；这里先以原文表格重建权威需求，再把计划引用重映射回原文编号。
  const reconciled = reconcilePrdRequirements(requirements, docText);
  requirements = reconciled.requirements;
  remapPrdPlanRefs(drafts, reconciled.remap);
  // 2026-11-29：模型生成但未进入矩阵的 AC/REQ 引用必须同步剪掉，否则质量门阻断。
  pruneUnmappedPrdPlanRefs(requirements, drafts);
  // 2026-12-05：剪掉自造 AC 后只剩空壳的「执行验收：…」卡直接移除，避免转成孤儿任务阻断。
  dropUnbackedPrdAcceptancePlans(drafts);
  // 2026-11-19：模型自造的「需求追溯与覆盖核对」卡先移除，避免把 normal 总数撑过质量门；
  // 真正的未覆盖需求由 ensurePrdAcceptanceCoverage / ensurePrdRequirementCoverage 统一兜底。
  dropPrdCoveragePlans(drafts);
  let finalDrafts = consolidatePrdPlanDrafts(drafts);
  // 2026-11-18：骨架路径也由模型生成 plan，实测会偶发输出两套并行 WBS（M1…M5 + P0/P1 标签族），
  // 此时不能只靠「分片合并」里的折叠。收口统一做归一 + 折叠，保证单轮/骨架/分片都只有一套 WBS。
  if (finalDrafts.length > 0) {
    const normalized = normalizeWbsGroups(finalDrafts);
    finalDrafts = normalized.drafts as PrdPlanDraft[];
    const wbsInfo = detectWbsGroups(finalDrafts);
    if (wbsInfo.groups > 1 || wbsInfo.milestones > 5) {
      finalDrafts = collapseRepeatedWbsGroups(finalDrafts, 5).drafts as PrdPlanDraft[];
    }
  }
  // T09172：解析主流程开启确定性二轮补拆——未被任何真实实现/验收任务覆盖的 P0/P1
  // 直接生成「实现：<reqNo 标题>」/验收真实任务，不再只进覆盖核对卡。
  ensurePrdRequirementCoverage(requirements, finalDrafts, { autoFillGap: true });
  compactPrdCoveragePlans(finalDrafts, requirements);
  // T06968：AC 独立验收、§6.5 REST 契约、§7 页面入口必须在合并/裁剪之后生成，
  // 否则会被 compactPrdCoveragePlans 当作冗余覆盖卡吞掉（AC-13b 消失即此因）。
  ensurePrdAcceptanceCoverage(requirements, finalDrafts, docText);
  ensurePrdContractAndEntryPlans(requirements, finalDrafts);
  ensurePrdEveryRequirementLinked(requirements, finalDrafts);
  fillPlanSourceSectionsFromRequirements(requirements, finalDrafts);
  ensurePrdExecutableTaskDescriptions(finalDrafts);
  // 2026-12-04：计划侧关联兜底必须排在描述补全之后（enabler 判定要求描述 ≥50 字、章节非占位），
  // 且在 syncPrdPlanLinksFromText 之前——先按语义/章节兜底，再让文本回填做最后补挂。
  ensurePrdEveryPlanLinked(requirements, finalDrafts);
  // 2026-12-05：所有兜底（覆盖/AC/契约/承接/关联）完成后再做 45 条硬闸门收口，
  // 否则后续 ensure 新增行会把 consolidate 的 45 条上限再次顶穿（猛剧 48 条即此路径）。
  const p2Refs = new Set<string>();
  const p0Refs = new Set<string>();
  for (const r of requirements) {
    if (!r.reqNo) continue;
    const key = normalizedReqNoKey(r.reqNo);
    if (/p[23]/i.test(r.priority ?? '')) p2Refs.add(key);
    if (/p0/i.test(r.priority ?? '')) p0Refs.add(key);
  }
  const quota = ensurePrdExecutableQuota(finalDrafts, p2Refs, p0Refs);
  if (!quota.converged) {
    console.warn(`[prd] 可执行任务仍超限：${quota.remaining}/${PRD_PARSE_MAX_NORMALS}，交由质量门阻断`);
  }
  // 2026-11-21：解析预览也必须走与导入相同的 normal 工期归一。否则预览里 M5=18（normal 多为 1 天），
  // 导入时 normal 被改成 1~5 天、M5 变 24，用户看到的计划与最终落库不一致。
  for (const p of finalDrafts) {
    p.kind = p.kind ?? resolvePrdKind(p.title, p.kind, p.wbsCode);
    normalizeNormalPlanDuration(p);
  }
  // 2026-11-18：解析预览阶段就把里程碑工期收敛为「子项合计」，否则质量门会持续报工期不符。
  const planDurations = milestoneDurations(
    finalDrafts,
    (i) => isGapFillPlan({ title: finalDrafts[i]?.title, description: finalDrafts[i]?.description }),
  );
  for (let i = 0; i < finalDrafts.length; i += 1) {
    if (resolvePrdKind(finalDrafts[i].title, finalDrafts[i].kind, finalDrafts[i].wbsCode) !== 'milestone') continue;
    finalDrafts[i].durationDays = Math.max(1, planDurations[i] ?? 1);
    finalDrafts[i].estimateDays = finalDrafts[i].durationDays;
  }
  // 2026-11-27：所有合并/覆盖/裁剪完成后再按描述补齐关联——此前同步会被后续 consolidate 覆盖，
  // 前端质量门仍会看到「描述点名 FR-MAP-06、req_ids 没有」的假阻断。
  // 2026-12-06：配额已剥掉 P2/P3 引用，这里同步时必须跳过它们，并清掉描述里的残留编号。
  syncPrdPlanLinksFromText(finalDrafts, requirements, p2Refs);
  for (const p of finalDrafts) {
    p.description = stripDeferredPrdRefsFromText(p.description ?? '', p2Refs);
  }
  const uncoveredReqNos = collectUncoveredReqNos(requirements, finalDrafts);
  const coverageGate = buildPrdCoverageGate(requirements, finalDrafts);
  return {
    requirements,
    drafts: finalDrafts,
    coverageWarn: buildCoverageWarn(finalDrafts.length, requirements, uncoveredReqNos),
    uncoveredReqNos,
    missedReqNos: coverageGate.blockingReqNos,
    coverageGate,
    parseWarnings: extractPrdSourceRequirementsDetailed(docText).warnings,
    wbsGroups: detectWbsGroups(finalDrafts).groups,
  };
}

/** 2026-11-18：骨架模式单轮——只建 5 个里程碑 + 30~40 条 normal 的骨架，
 *  不要求模型写长描述/结构字段；用于「单轮输出被截断」或模型输出预算偏低时，
 *  避免直接落到「每片各造一套 WBS」的分片路径。 */
/** 2026-11-18：骨架兜底计划——低预算模型只吐需求不吐计划时，至少保证有一套可导入的 5 阶段 WBS。
 *  只在两级 AI 调用都拿不到合格骨架时使用；标题/关联来自已识别需求，不臆造业务范围。 */
export function buildEmergencyPrdSkeleton(requirements: PrdParsePart['requirements']): PrdPlanDraft[] {
  const usable = requirements.filter((r) => !!r.reqNo && !!r.title);
  if (usable.length === 0) return [];
  const phases = ['入口与校验', '调度与策略', '队列与执行', '异常与安全', '验收与迁移'];
  const drafts: PrdPlanDraft[] = phases.map((name, i) => ({
    title: `M${i + 1} ${name}`,
    description: '',
    durationDays: 10,
    startDate: '',
    reqNos: [],
    status: 'todo' as PlanStatus,
    kind: 'milestone' as PlanKind,
    wbsCode: `M${i + 1}`,
    parentCode: '',
    phaseCode: `M${i + 1}`,
    priority: 'p0',
    deliverable: name,
  }));
  // 每条任务承接 1~2 条需求；5 个阶段均分，保证 20~40 条可执行任务。
  const perTask = usable.length >= 40 ? 2 : 1;
  const tasksPerPhase = Math.max(1, Math.ceil(Math.ceil(usable.length / perTask) / 5));
  const seenTitles = new Set<string>();
  for (let p = 0; p < phases.length; p += 1) {
    const bucket = usable.slice(p * tasksPerPhase * perTask, (p + 1) * tasksPerPhase * perTask);
    if (bucket.length === 0) continue;
    for (let i = 0, seq = 1; i < bucket.length; i += perTask, seq += 1) {
      const group = bucket.slice(i, i + perTask);
      const first = group[0];
      const allAc = group.every((r) => (r.type ?? '').toUpperCase() === 'AC');
      const base = (first.title ?? '').replace(/^验收标准：/, '').replaceAll('§', '').trim();
      const reqNos = group.map((r) => normalizedReqNoKey(r.reqNo ?? '')).filter(Boolean);
      const acceptanceRefs = group
        .filter((r) => (r.type ?? '').toUpperCase() === 'AC')
        .map((r) => normalizedReqNoKey(r.reqNo ?? ''))
        .filter(Boolean);
      const priority = group.some((r) => /p0/i.test(r.priority ?? '')) ? 'p0' : 'p1';
      // 2026-12-05：不同模块常有同名需求（素材/账号/生成），兜底骨架直接拼「实现+标题」会产出同题任务；
      // 追加序号保证每行标题唯一，避免质量门同题重复告警与待办歧义。
      let title = `${allAc ? '验收' : '实现'}${base.slice(0, 18)}`;
      let suffix = 2;
      while (seenTitles.has(title)) {
        title = `${allAc ? '验收' : '实现'}${base.slice(0, 14)}（${suffix}）`;
        suffix += 1;
      }
      seenTitles.add(title);
      drafts.push({
        title,
        description: '',
        durationDays: 2,
        startDate: '',
        reqNos,
        status: 'todo' as PlanStatus,
        kind: 'normal' as PlanKind,
        wbsCode: `M${p + 1}.${seq}`,
        parentCode: `M${p + 1}`,
        phaseCode: `M${p + 1}`,
        priority,
        sourceSection: usableSourceSection(first.sourceRef),
        deliverable: base.slice(0, 24),
        acceptanceRefs: acceptanceRefs.length > 0 ? acceptanceRefs : undefined,
        taskType: allAc ? 'verify' : 'backend',
        complexity: 3,
        estimateDays: 2,
      });
    }
  }
  applyPrdPlanDefaults(drafts);
  return drafts;
}

async function parsePrdSkeleton(
  toolId: string,
  docText: string,
  signal: AbortSignal,
  budgetWarn?: string,
): Promise<{
  requirements: PrdParsePart['requirements'];
  drafts: PrdPlanDraft[];
  coverageWarn?: string;
  uncoveredReqNos?: string[];
  missedReqNos?: string[];
  coverageGate?: PrdCoverageGate;
  parseWarnings?: string[];
  truncatedNote?: string;
  parseNote?: string;
  budgetWarn?: string;
  parsePath: 'skeleton';
  wbsGroups?: number;
} | null> {
  // 2026-11-18：4K 输出预算下，单次同时吐 60 条需求 + 40 条计划会截断（实测只回需求、plans=0）。
  // 拆成两次小调用：先需求清单，再基于需求清单生成计划，避免「计划整块丢失」。
  const reqSystem = [
    '你是 MTask 的 PRD 需求抽取助手。只输出需求清单，不生成计划。',
    '输出 JSON：{"requirements":[{"reqNo":"FR-XXX-01","title":"需求简述","type":"FR|NFR|UX|UI|AC|EX","priority":"P0|P1|P2|P3","sourceRef":"§x.y"}]}',
    '硬性要求：只保留 FR/NFR/UX/UI/AC/EX 六类（UX=体验需求、UI=界面需求，原文用这两个编号族时必须原样保留；原文用 R-域-序号 时视为 FR 并原样保留）；最多 160 条；title ≤24 字；AC 与 FR 均不得省略；按 PRD 章节顺序；'
      + '**reqNo 必须原样沿用原文编号（如 FR-MAP-01、R-COM-01、NFR-01、UX-03、UI-02、AC-13b）；原文没有编号时才用 REQ-001 起编，禁止把 FR/R/NFR/AC 改写成 REQ-###**；'
      + '**原文只有行内「验收：」段落、没有 AC-xx 编号时，不要臆造 AC-01/AC-02。**'
      + '只输出完整闭合 JSON，不要解释或代码围栏。',
  ].join('\n');
  // 2026-11-27 P0：原文已有 FR/NFR/AC/EX 编号时，先确定性重建需求清单，再让模型只生成计划。
  // 旧实现让模型从 REQ-001 起编，导致 58 条 FR 全部变成 13 条自造 REQ；这里不再把编号权交回模型。
  const sourceRequirements = extractPrdSourceRequirements(docText);
  let requirements: PrdParsePart['requirements'] = [];
  if (sourceRequirements.length > 0) {
    const reconciled = reconcilePrdRequirements([], docText);
    requirements = reconciled.requirements;
  } else {
    const reqAi = await AIService.askJson(toolId, reqSystem, `【PRD 文档】\n${docText}`, (content) =>
      parseJsonObjectWithRecovery(content, 'AI 未返回有效的 PRD 需求清单（需 JSON 对象）'),
      {
        timeoutMs: PRD_PARSE_TIMEOUT_MS,
        maxTokens: PRD_PARSE_SKELETON_MAX_TOKENS,
        minMaxTokens: 4_096,
        signal,
        cardKey: PRD_IMPORT_CARD,
        rateLimitBackoffMs: 15_000,
        retrySystem: `${reqSystem}\n【需求压缩重试】requirements ≤30 条；只输出 reqNo/title/type/priority，必须闭合。`,
      },
    );
    if (reqAi.ok) {
      const obj = reqAi.data as Record<string, unknown>;
      requirements = normalizeRequirements(Array.isArray(obj.requirements) ? obj.requirements : []);
      requirements = capPrdRequirements(filterPrdRequirements(requirements));
    }
    // 低预算模型可能只写少量 FR；原文标题与 AC 表确定性补齐，避免计划清单里没有可引用的编号。
    ensurePrdSourceRequirements(requirements, docText);
    for (const ac of extractPrdAcceptanceCriteria(docText)) {
      const key = normalizedReqNoKey(ac.reqNo);
      if (key && !requirements.some((r) => normalizedReqNoKey(r.reqNo ?? '') === key)) requirements.push(ac);
    }
    requirements = capPrdRequirements(filterPrdRequirements(requirements));
  }

  const planSystemBase = [
    '你是 MTask 的 PRD WBS 骨架计划助手。只输出计划数组，不输出需求清单、不写长描述。',
    '输出 JSON：{"plans":[{"wbsCode":"M1","title":"阶段交付名","kind":"milestone","priority":"P0","durationDays":10},'
      + '{"wbsCode":"M1.1","parentCode":"M1","title":"动词开头的可交付任务","kind":"normal","priority":"P0|P1","durationDays":2,"reqNos":["FR-XXX-01"],"acceptanceRefs":["AC-01"],"sourceSection":"§x.y"}]}',
    '硬性要求：',
    '1. 只建一套 WBS，正好 5 个里程碑 M1…M5；每个里程碑 6~8 条 normal，总计 30~40 条；只允许 P0/P1 进入 plans。',
    '2. 每条 normal 只写一个可交付动作，标题 ≤24 字，不要求 description；系统会自动补完成定义。',
    '3. reqNos 只能引用下方【需求清单】里的 reqNo，每个 normal 只挂直接承接的 1~3 条；AC 必须放进 acceptanceRefs。',
    '3.5. reqNos/acceptanceRefs 必须使用需求清单里的原文编号（FR-…/R-…/NFR-…/AC-…），不得改写成 REQ-001，也不得引用清单外编号。',
    '4. 禁止把全部未覆盖需求堆到同一条测试任务；无法确定 sourceSection 时留空，禁止写 §?。',
    '5. **禁止生成“需求追溯/覆盖核对/矩阵核对”类任务**：这类任务不是交付物，系统会在解析后统一兜底；不要为了“每条需求都有计划”而增加核对卡。',
    '6. 不要输出解释、Markdown 围栏、startDate、deliverable、dependsOn、taskType、complexity；只输出完整闭合 JSON。',
    '7. **否定口径约束（必须遵守）**：不新增/不变/不改造/不实施/不修正/不实现/不删/不迁移/不做/不得/废止/失效/禁止/保持现状/已闭环/已落地/无需开发/不参与/不新增下发的条目，不得仅因这些否定表述生成 plans；但仍保留在 requirements，确需验证“不变”时只生成标题含“验证”或“回归”的任务。',
  ];
  if (!requirements.some((r) => (r.type ?? '').toUpperCase() === 'AC')) {
    planSystemBase.push('8. **本文没有 AC-xx 编号**：acceptanceRefs 留空；行内验收要求写进任务标题/系统补全的完成定义，不要生成「全量AC验收测试」这类无编号可挂的任务。');
  }
  const planSystem = planSystemBase.join('\n');
  const reqList = requirements.map((r) => ({ reqNo: r.reqNo, title: r.title, type: r.type, priority: r.priority }));
  const planAi = await AIService.askJson(toolId, planSystem, `【PRD 文档】\n${docText}\n【需求清单】\n${JSON.stringify(reqList)}`, (content) =>
    parseJsonObjectWithRecovery(content, 'AI 未返回有效的 PRD 骨架计划（需 JSON 对象）'),
    {
      timeoutMs: PRD_PARSE_TIMEOUT_MS,
      maxTokens: PRD_PARSE_SKELETON_MAX_TOKENS,
      minMaxTokens: 4_096,
      signal,
      cardKey: PRD_IMPORT_CARD,
      rateLimitBackoffMs: 15_000,
      retrySystem: `${planSystem}\n【骨架压缩重试】plans ≤25 条；只输出 wbsCode/title/kind/reqNos，必须闭合。`,
    },
  );
  let drafts: PrdPlanDraft[] = [];
  if (planAi.ok) {
    const obj = planAi.data as Record<string, unknown>;
    drafts = normalizePrdPlans(Array.isArray(obj.plans) ? obj.plans : []);
  }
  let fallbackNote = '';
  const ms = drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'milestone').length;
  const normals = drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal').length;
  if (drafts.length === 0 || ms < 5 || normals < 20) {
    drafts = buildEmergencyPrdSkeleton(requirements);
    fallbackNote = '；模型计划未达质量下限，已按已识别需求生成 5 阶段兜底 WBS';
  }
  if (requirements.length === 0 && drafts.length === 0) return null;
  const final = finalizePrdParseResult(requirements, drafts, docText);
  return {
    ...final,
    parsePath: 'skeleton',
    parseNote: '单轮输出超限或模型输出预算偏低，已切换骨架模式（分两次生成需求清单与 5 阶段 WBS，未使用分片解析）' + fallbackNote,
    budgetWarn,
  };
}

/** PRD 解析：原始计划条目 → 归一化计划草稿数组（reqNos 字符串过滤，durationDays≥1，status 固定为待办初始态）
 *  T01001：新增 kind 字段——AI 显式输出优先，否则按 WBS 层级推断里程碑。 */
function normalizePrdPlans(raw: unknown[]): PrdPlanDraft[] {
  const drafts: PrdPlanDraft[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const title = typeof o.title === 'string' ? o.title.trim() : '';
    if (!title) continue;
    const rawReqNos = Array.isArray(o.reqNos) ? o.reqNos.filter((x): x is string => typeof x === 'string') : [];
    // T03700+：编号写法漂移必须在落库前摊平——"REQ-001、REQ-002" 拆成两条、"REQ-1" 补零为 REQ-001，
    // 否则分片合并按字符串精确匹配会整条丢掉关联（表现为随机的「需求不可追溯」）
    const reqNos = [...new Set(rawReqNos.flatMap(splitReqNoRefs).map(normalizedReqNoKey).filter(Boolean))];
    // T01058-FR2.1 / T02122：AI 复杂度评级（1~5；非法/缺失为 undefined），钳位走单源函数
    const cClamped = clampComplexity(o.complexity);
    const complexity = cClamped ?? undefined;
    const wbsCode = typeof o.wbsCode === 'string' ? o.wbsCode.trim() : '';
    const parentCode = typeof o.parentCode === 'string' ? o.parentCode.trim() : '';
    const phaseCode = typeof o.phaseCode === 'string' ? o.phaseCode.trim() : '';
    const priority = typeof o.priority === 'string' ? o.priority.trim().toLowerCase() : '';
    const sourceSection = typeof o.sourceSection === 'string' ? o.sourceSection.trim() : '';
    // 2026-11-18：§? / 待补 / 未知不是真实章节，归一化阶段直接丢弃，避免被覆盖匹配误用。
    const normalizedSection = usableSourceSection(sourceSection);
    const deliverable = typeof o.deliverable === 'string' ? o.deliverable.trim() : '';
    const acceptanceRefs = Array.isArray(o.acceptanceRefs) ? o.acceptanceRefs.filter((x): x is string => typeof x === 'string') : [];
    // 2026-11-17：AC 只落在 acceptanceRefs 时不会写进 plan.req_ids，导入后会被当成孤儿需求。
    // 验收标准本身也是需求，故把 AC 同步进 reqNos（DB 关联字段），acceptanceRefs 仍保留原语义。
    for (const ref of acceptanceRefs) {
      const no = normalizedReqNoKey(ref);
      if (no && !reqNos.includes(no)) reqNos.push(no);
    }
    const dependsOn = Array.isArray(o.dependsOn) ? o.dependsOn.filter((x): x is string => typeof x === 'string') : [];
    const taskType = typeof o.taskType === 'string' ? o.taskType.trim() : '';
    const estimateRaw = Number(o.estimateDays ?? o.durationDays);
    const estimateDays = Number.isFinite(estimateRaw) ? Math.max(1, Math.round(estimateRaw)) : undefined;
    const durationRaw = Number(o.durationDays ?? o.estimateDays);
    const parsedDuration = Number.isFinite(durationRaw) && durationRaw > 0 ? Math.max(1, Math.floor(durationRaw)) : 0;
    drafts.push({
      title,
      description: typeof o.description === 'string' ? o.description : '',
      // 2026-11-18：缺工期不要先写 1 天——0 表示「模型未给」，交给 applyPrdPlanDefaults 按 complexity 映射。
      durationDays: parsedDuration,
      startDate: '',
      reqNos,
      status: 'todo',
      kind: resolvePrdKind(title, o.kind, wbsCode),
      complexity,
      wbsCode: wbsCode || undefined,
      parentCode: parentCode || undefined,
      phaseCode: phaseCode || undefined,
      priority: priority || undefined,
      sourceSection: normalizedSection,
      deliverable: deliverable || undefined,
      acceptanceRefs: acceptanceRefs.length > 0 ? acceptanceRefs : undefined,
      dependsOn: dependsOn.length > 0 ? dependsOn : undefined,
      taskType: taskType || undefined,
      estimateDays,
      auditOnly: isAuditPlan({ title, auditOnly: o.auditOnly === true }) || undefined,
    });
  }
  applyPrdPlanDefaults(drafts);
  ensurePrdPlanDepth(drafts);
  return drafts;
}

/** 设计/运维/工程治理类支撑任务（enabler）：架构评审、风险登记册、环境准备、代码审查与清理等。
 *  带 §章节溯源 + 足够描述时允许零需求关联；工程治理类标题可在无章节时按标题识别。
 *  实现/测试类零关联仍按孤儿阻断。 */
function isPrdEnablerPlan(p: PrdImportPlanItem): boolean {
  const type = (p.taskType ?? '').toLowerCase();
  // 与前端 prdQuality.isEnablerPlan 同口径：仅设计/运维/支撑类带章节溯源可零直接关联；
  // 测试/验证类零关联仍按孤儿阻断（C-05：单模块压测不能靠 enabler 放行）。
  const explicitSupport = type === 'design' || type === 'ops' || type === 'enabler';
  const sourced = /§\s*\d+(?:\.\d+)*/.test(p.sourceSection ?? '');
  const descOk = (p.description ?? '').replaceAll(/\s/g, '').length >= 50;
  if (explicitSupport) return sourced && descOk;
  // 2026-11-22：AirMirror「代码审查与清理」被模型标成 verify 且未关联需求——它是跨需求的工程治理动作，
  // 不是某条功能的实现/验收卡。标题语义足够明确时按 enabler 放行，避免为了过门强行挂一条无关需求。
  const engineeringGovernance = /代码审查|代码评审|代码清理|代码重构|技术债|静态代码检查|静态扫描|死代码|重复代码|编码规范|依赖清理|依赖升级/.test(p.title ?? '')
    && !/^(?:实现|开发|新增|接入|支持)/.test((p.title ?? '').trim());
  return engineeringGovernance && descOk;
}

/** 关键遗留项：优先级标成 P2/P3，但内容属于上线前必须关闭的契约/范围/通道项。
 *  与前端 prdQuality.isCriticalDeferredItem 同口径：这类项不能被范围闸门静默排除，
 *  否则前端勾选保留、服务端却按「P2/P3 进入排期」阻断，双端结论互相打架。 */
const PRD_CRITICAL_DEFERRED_RE =
  /范围确认|文件规格|传输方式|调度时点|命名规范|非合并通道|接口契约|回执|基线确认|上线前|联调前|回滚|合规|报备|性能指标|审计保留/;

function isPrdCriticalDeferredItem(p: PrdImportPlanItem): boolean {
  if (!/p[23]/i.test(p.priority ?? '')) return false;
  return PRD_CRITICAL_DEFERRED_RE.test(`${p.title ?? ''} ${p.description ?? ''}`);
}

/** 需求标题归一（用于同号不同题校验）：去 AC 前缀、省略号、空白与标点。 */
function normalizedPrdTitle(raw: string): string {
  return (raw ?? '')
    .replace(/^验收标准[:：]/, '')
    .replace(/…$/, '')
    .replaceAll(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
}

/** 文本里的需求/验收编号（用于比对计划描述与 req_ids 是否同源）。 */
function extractPrdRefsFromText(text: string): string[] {
  return [...(text ?? '').matchAll(/(?:UX|UI|NFR|FR|EX|AC|R(?=[-_]))[-_:：]?[A-Za-z0-9][A-Za-z0-9._-]*/gi)]
    .map((m) => normalizedReqNoKey(m[0]))
    .filter(Boolean);
}

/**
 * 2026-11-27 P0：原文—矩阵—计划三方追溯校验。
 * 仅当传入 PRD 原文时启用；阻断项围绕「编号丢失/自造、同号不同题、计划引用不在 req_ids」，
 * 避免模型改题后仍以 ready 状态落库（本次十一期 37/38 张计划引用错位即此类）。
 */
function validatePrdSourceTraceability(
  docText: string,
  plans: PrdImportPlanItem[],
  reqs: Array<{ reqNo?: string; title: string; sourceRef?: string; type?: string; priority?: string; acceptanceRefs?: string[] }>,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const source = extractPrdSourceRequirements(docText);
  if (source.length === 0) return { errors, warnings };
  const sourceByKey = new Map(source.map((r) => [normalizedReqNoKey(r.reqNo), r]));
  const reqByKey = new Map<string, { reqNo?: string; title: string }>();
  for (const r of reqs) {
    const key = normalizedReqNoKey(r.reqNo ?? '');
    if (key && !reqByKey.has(key)) reqByKey.set(key, r);
  }
  const missing = source.filter((r) => !reqByKey.has(normalizedReqNoKey(r.reqNo)));
  if (missing.length > 0) {
    const acMissing = missing.filter((r) => r.type === 'AC');
    const frMissing = missing.filter((r) => r.type !== 'AC');
    errors.push(
      `原文需求未进入矩阵 ${missing.length} 条`
      + (acMissing.length ? `（AC ${acMissing.length}：${acMissing.slice(0, 6).map((r) => r.reqNo).join('、')}${acMissing.length > 6 ? '…' : ''}）` : '')
      + (frMissing.length ? `（FR/NFR/EX ${frMissing.length}：${frMissing.slice(0, 6).map((r) => r.reqNo).join('、')}${frMissing.length > 6 ? '…' : ''}）` : '')
      + '——请重新解析原文，禁止用模型自造编号替代',
    );
  }
  // 与前端 evaluateSourceTraceability 同口径：原文有 FR 编号时 REQ-### 属于改写，必须阻断；
  // 原文只有 AC/EX/Q 时，REQ-### 是解析器补的派生需求，降级为告警，避免设计文档条目被一刀切判造假。
  const sourceHasFr = source.some((r) => /^FR$/i.test(r.type ?? '') || /^R[-_]/i.test(r.reqNo ?? ''));
  const sourceHasAc = source.some((r) => r.type === 'AC');
  const syntheticReq = reqs.filter((r) => {
    const key = normalizedReqNoKey(r.reqNo ?? '');
    return !!key && !sourceByKey.has(key) && isSyntheticPrdReqNo(r.reqNo ?? '');
  });
  const syntheticAc = reqs.filter((r) => {
    const key = normalizedReqNoKey(r.reqNo ?? '');
    return !!key && !sourceByKey.has(key) && /^AC[-_:：]/i.test(r.reqNo ?? '');
  });
  if (syntheticReq.length > 0) {
    if (sourceHasFr) {
      errors.push(`矩阵存在 ${syntheticReq.length} 条原文没有的需求编号（${syntheticReq.slice(0, 8).map((r) => r.reqNo).join('、')}）——不得把 FR 改写成 REQ-###`);
    } else {
      const dupWithSource = syntheticReq.filter((r) => source.some((s) => {
        const a = normalizedPrdTitle(s.title);
        const b = normalizedPrdTitle(r.title);
        return !!a && !!b && (a === b || a.includes(b) || b.includes(a));
      }));
      warnings.push(`矩阵有 ${syntheticReq.length} 条派生 REQ 编号（原文无 FR 编号体系，允许保留）`
        + (dupWithSource.length > 0
          ? `；其中 ${dupWithSource.length} 条与原文需求同题（${dupWithSource.slice(0, 5).map((r) => r.reqNo).join('、')}），建议归并到对应 AC/EX/Q 行`
          : '；请确认这些派生需求是否确有必要独立成行'));
    }
  }
  if (syntheticAc.length > 0) {
    if (sourceHasAc) {
      errors.push(`矩阵存在 ${syntheticAc.length} 条原文没有的 AC 编号（${syntheticAc.slice(0, 8).map((r) => r.reqNo).join('、')}）——不得凭空造 AC`);
    } else {
      warnings.push(`原文没有 AC 编号体系，矩阵新增 ${syntheticAc.length} 条 AC 行（按行内验收派生）——请确认编号与验收内容对应`);
    }
  }
  const mismatched: string[] = [];
  for (const r of reqs) {
    const key = normalizedReqNoKey(r.reqNo ?? '');
    const src = key ? sourceByKey.get(key) : undefined;
    if (!src) continue;
    const a = normalizedPrdTitle(src.title);
    const b = normalizedPrdTitle(r.title);
    if (a && b && a !== b && !a.includes(b) && !b.includes(a)) mismatched.push(`${src.reqNo}「${src.title}」≠「${r.title}」`);
  }
  if (mismatched.length > 0) {
    errors.push(`矩阵有 ${mismatched.length} 条同号不同题（${mismatched.slice(0, 5).join('；')}${mismatched.length > 5 ? '…' : ''}）——请以原文标题为准重新解析`);
  }
  const reqKeys = new Set(reqs.map((r) => normalizedReqNoKey(r.reqNo ?? '')).filter(Boolean));
  const unknownRefs = new Set<string>();
  const descRefIssues: string[] = [];
  for (const p of plans) {
    const linked = new Set([
      ...(p.reqNos ?? []).map((x) => normalizedReqNoKey(x)),
      ...(p.acceptanceRefs ?? []).map((x) => normalizedReqNoKey(x)),
    ].filter(Boolean));
    for (const ref of linked) if (!reqKeys.has(ref)) unknownRefs.add(ref);
    // 描述/交付物里点名了原文编号，却没有写进 reqNos/acceptanceRefs → 执行卡与矩阵断链。
    const textRefs = extractPrdRefsFromText(`${p.title ?? ''}\n${p.description ?? ''}\n${p.deliverable ?? ''}`)
      .filter((ref) => reqKeys.has(ref) && !linked.has(ref));
    if (textRefs.length > 0) descRefIssues.push(`「${p.title}」描述引用 ${[...new Set(textRefs)].slice(0, 4).join('、')} 未写入 req_ids`);
  }
  if (unknownRefs.size > 0) {
    errors.push(`计划引用了 ${unknownRefs.size} 个矩阵中不存在的需求编号（${[...unknownRefs].slice(0, 8).join('、')}）——请修正 reqNos/acceptanceRefs`);
  }
  if (descRefIssues.length > 0) {
    errors.push(`有 ${descRefIssues.length} 条计划描述与 req_ids 不一致（${descRefIssues.slice(0, 4).join('；')}${descRefIssues.length > 4 ? '…' : ''}）——请把描述中的验收编号同步进关联字段`);
  }
  // 原文 AC 必须至少被一条计划承接；只看矩阵内 AC 会漏掉「AC 行干脆没导入」的上一类错误。
  const planLinked = new Set<string>();
  for (const p of plans) {
    for (const ref of [...(p.reqNos ?? []), ...(p.acceptanceRefs ?? [])].map((x) => normalizedReqNoKey(x))) if (ref) planLinked.add(ref);
  }
  const sourceAc = source.filter((r) => r.type === 'AC');
  const unmappedAc = sourceAc.filter((r) => !planLinked.has(normalizedReqNoKey(r.reqNo)));
  if (unmappedAc.length > 0) {
    errors.push(`原文 AC 未映射 ${unmappedAc.length} 条（${unmappedAc.slice(0, 8).map((r) => r.reqNo).join('、')}${unmappedAc.length > 8 ? '…' : ''}）——验收标准必须由实现/验收任务承接`);
  }
  return { errors, warnings };
}

/** 2026-12-04：行内验收段落计数（`**验收**：…` / `**验收（12a）**：…` / `验收标准：…`）。
 *  行内验收是合法写法，只是没有 AC 编号；此时不能报「未识别到 AC 类型需求」。 */
function countInlineAcceptanceLines(docText: string): number {
  return [...(docText ?? '').matchAll(/(?:^|\n)\s*(?:[-*]\s*)?(?:\*\*)?验收(?:标准)?(?:\s*[（(][^)）]*[)）])?(?:\*\*)?\s*[：:]/g)].length;
}

/** 2026-11-17：导入前质量门（服务端二次校验）。
 *  前端预演负责让用户看见问题；这里负责「即使绕开前端/MCP 直调，也不把坏结构落库」。
 *  只对带 PRD 结构信号（wbsCode/parentCode/prdDocs/prdMd）的导入生效，普通计划回写不受影响。 */
export function validatePrdImportDraft(
  plans: PrdImportPlanItem[],
  reqs: Array<{ reqNo?: string; title: string; sourceRef?: string; type?: string; priority?: string; acceptanceRefs?: string[] }>,
  docText?: string,
): { errors: string[]; warnings: string[]; coverageGate: PrdCoverageGate } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (docText?.trim()) {
    const trace = validatePrdSourceTraceability(docText, plans, reqs);
    errors.push(...trace.errors);
    warnings.push(...trace.warnings);
  }
  const kinds = plans.map((p) => resolvePrdKind(p.title, p.kind, p.wbsCode));
  const normalRowsAll = plans.filter((_, i) => kinds[i] === 'normal');
  // 2026-11-22：覆盖核对卡是管理动作，不是交付任务——不占 45 条可执行上限，也不计入里程碑工期。
  // 用户 AutoClicker 的「51 条超过 45」正是 45 条真实任务 + 6 张覆盖卡被一起计数造成的假阻断。
  const coverageRows = normalRowsAll.filter((p) => isAuditPlan(p));
  const normalRows = normalRowsAll.filter((p) => !isAuditPlan(p));
  const normalCount = normalRows.length;
  const milestones = kinds.filter((k) => k === 'milestone').length;
  // 必须带上 wbsCode：两套 M1~M5 合并后标题只有阶段名，编号在字段里，只读标题会漏判成 1 套。
  const groups = detectWbsGroups(plans.map((p, i) => ({ title: p.title, kind: kinds[i], wbsCode: p.wbsCode })));
  if (groups.groups > 1) errors.push(`检测到 ${groups.groups} 套并行 WBS（${groups.groupStartTitles.slice(0, 6).join(' / ')}…）——必须收敛为一套 5~6 个里程碑后再导入`);
  if (milestones > 8) errors.push(`里程碑 ${milestones} 个，超过上限 8 个——请合并阶段，保留 5~6 个交付阶段`);
  if (milestones < 5) warnings.push(`里程碑只有 ${milestones} 个，低于建议的 5~6 个`);
  if (normalCount > 45) errors.push(`可执行任务 ${normalCount} 条，超过上限 45 条——粒度过细，请合并同一交付物`);
  if (normalCount < 20) warnings.push(`可执行任务只有 ${normalCount} 条，低于建议的 30~40 条，可能漏项`);
  if (normalCount === 0) errors.push('没有任何可执行任务（normal）——里程碑不能独立交付');
  // 2026-11-21：工期不符不能只放在导入质量摘要里；否则界面 ready、库里却是 58 天里程碑配 19 天子项。
  // 与 milestoneDurations 同一口径（结构优先，系统补齐行/覆盖核对卡跳过），在落库前阻断。
  const planDurations = milestoneDurations(
    plans.map((p, i) => ({ kind: kinds[i], durationDays: p.durationDays, title: p.title, wbsCode: p.wbsCode, parentCode: p.parentCode })),
    (i) => isGapFillPlan({ title: plans[i]?.title, description: plans[i]?.description }),
  );
  for (let i = 0; i < plans.length; i += 1) {
    if (kinds[i] !== 'milestone') continue;
    const declared = Math.max(1, Math.round(Number(plans[i].durationDays) || 1));
    const computed = Math.max(1, Math.round(Number(planDurations[i]) || 1));
    if (declared !== computed) {
      errors.push(`里程碑「${plans[i].title}」工期 ${declared} 天与子项合计 ${computed} 天不一致——请重算里程碑工期后再导入`);
    }
  }
  // 2026-11-21：零关联 normal 不是可验收执行卡；本次 AirMirror 的「P1预留接口验证」就是此类。
  // 2026-11-22：设计/运维类支撑任务（架构评审、风险登记册等）带章节溯源时是合法 enabler，放行并提示；
  // 实现/测试/验证类零关联仍必须阻断，避免把真正的孤儿任务混进待办。
  const zeroLinkedRows = normalRows.filter((p) => {
    if (isGapFillPlan({ title: p.title, description: p.description })) return false;
    const links = new Set([...(p.reqNos ?? []), ...(p.acceptanceRefs ?? [])].map(normalizedReqNoKey).filter(Boolean));
    return links.size === 0;
  });
  const zeroLinkedEnablers = zeroLinkedRows.filter(isPrdEnablerPlan);
  const zeroLinkedImplementations = zeroLinkedRows.filter((p) => !isPrdEnablerPlan(p));
  if (zeroLinkedImplementations.length > 0) {
    const detail = zeroLinkedImplementations.slice(0, 5).map((p) => {
      const code = (p.wbsCode ?? '').trim();
      return `「${p.title}」${code ? `（${code}）` : ''}`;
    }).join('、');
    errors.push(`有 ${zeroLinkedImplementations.length} 条 normal 未关联任何需求/验收项（${detail}）——在「关联需求」列补编号，或取消勾选该执行卡`);
  }
  if (zeroLinkedEnablers.length > 0) {
    warnings.push(`有 ${zeroLinkedEnablers.length} 条设计/运维/工程治理类支撑任务未关联需求（${zeroLinkedEnablers.slice(0, 3).map((p) => `「${p.title}」`).join('、')}）——已按章节溯源或标题语义放行，确认是否本期交付`);
  }
  // 2026-11-21：覆盖核对卡若把同一需求拆进两张卡，会生成两条“同一件事做两遍”的待办。
  // 按唯一引用数与单卡容量校验，既拦重复引用，也拦模型自造的多余覆盖卡。
  const coverageRefs = new Set<string>();
  if (coverageRows.length > 0) {
    const seen = new Set<string>();
    let dup = 0;
    for (const p of coverageRows) {
      // 同一张卡里 reqNos 与 acceptanceRefs 允许重叠（AC 同时是需求与验收引用），
      // 只统计跨卡重复；否则每张卡都会把自己的 AC 算成重复。
      const cardRefs = new Set([
        ...(p.reqNos ?? []).map(normalizedReqNoKey),
        ...(p.acceptanceRefs ?? []).map(normalizedReqNoKey),
      ].filter(Boolean));
      for (const ref of cardRefs) {
        coverageRefs.add(ref);
        if (seen.has(ref)) dup += 1; else seen.add(ref);
      }
    }
    if (dup > 0) {
      errors.push(`覆盖核对卡有 ${dup} 个跨卡重复需求引用（如「${coverageRows[0].title}」）——同一需求只能由一张覆盖卡承接`);
    }
    const needed = Math.ceil(seen.size / PRD_MAX_REQS_PER_NORMAL);
    if (coverageRows.length > needed) {
      errors.push(`覆盖核对卡 ${coverageRows.length} 张，超过 ${seen.size} 条需求所需 ${needed} 张——请合并重复卡`);
    }
  }
  // T09171：覆盖核对只是管理动作，不能替代实现/验收卡；P0/P1 仅被覆盖卡承接或未被真实任务承接
  // 一律按 error 阻断（不再对 P1 降级为 warning），且不得静默放行——放行必须显式确认并留痕。
  const coverageGate = buildPrdCoverageGate(reqs, plans);
  if (coverageGate.blocked) errors.push(coverageGate.message);
  const heavyRows = normalRows.filter((p) => new Set([
    ...(p.reqNos ?? []).map((x) => normalizedReqNoKey(x)),
    ...(p.acceptanceRefs ?? []).map((x) => normalizedReqNoKey(x)),
  ].filter(Boolean)).size > PRD_MAX_REQS_PER_NORMAL);
  if (heavyRows.length > 0) {
    warnings.push(`有 ${heavyRows.length} 条 normal 关联需求超过 ${PRD_MAX_REQS_PER_NORMAL} 条（如「${heavyRows[0].title}」）——建议拆分或迁移到语义相近的任务`);
  }
  // 关键遗留项即使标 P2/P3 也要保留，不能再被「必须写 P0/P1」这道闸门反向阻断。
  const missingPriority = normalRows.filter((p) => !/p[01]/i.test(p.priority ?? '') && !isPrdCriticalDeferredItem(p));
  if (missingPriority.length > 0) errors.push(`有 ${missingPriority.length} 条 normal 未写 P0/P1 优先级（如「${missingPriority[0].title}」）——PRD 导入必须显式标注优先级`);
  const missingStructure = normalRows.filter((p) => !p.wbsCode || !p.parentCode);
  if (missingStructure.length > 0) errors.push(`有 ${missingStructure.length} 条 normal 缺少 wbsCode/parentCode（如「${missingStructure[0].title}」）——无法挂到里程碑，会成为孤儿`);
  const gap = plans.filter((p) => isGapFillPlan({ title: p.title, description: p.description }));
  if (gap.length > 0) errors.push(`存在 ${gap.length} 条系统补齐占位行（如「${gap[0].title}」）——占位行不是可执行任务，请改写或移除`);
  const fragmentRe = /(?:[§|`])|(?:\.(?:tsx?|jsx?|json|md|sql|py)$)/i;
  const fragments = plans.filter((p) => fragmentRe.test(p.title.trim()));
  if (fragments.length > 0) errors.push(`存在 ${fragments.length} 条碎片标题（如「${fragments[0].title}」）——标题应是可交付动作，不是原文条目/文件路径`);
  const thinP0 = plans.filter((p, i) => kinds[i] === 'normal' && /p[01]/i.test(p.priority ?? '') && (p.description ?? '').replaceAll(/\s/g, '').length < 50);
  if (thinP0.length > 0) errors.push(`P0/P1 任务 ${thinP0.length} 条描述不足 50 字（如「${thinP0[0].title}」）——执行卡必须写清动作、边界与验收`);
  const tree = deriveWbsTree(plans.map((p, i) => ({ title: p.title, kind: kinds[i], wbsCode: p.wbsCode, parentCode: p.parentCode })));
  if (tree.hasStructure) {
    const orphanIssues = tree.issues.filter((x) => x.includes('缺少 parentCode') || x.includes('找不到父节点'));
    if (orphanIssues.length > 0) errors.push(`存在 ${orphanIssues.length} 条父节点缺失/孤儿任务（如「${orphanIssues[0]}」）`);
    const edges = structuralChildEdges(plans.map((p, i) => ({ title: p.title, kind: kinds[i], wbsCode: p.wbsCode, parentCode: p.parentCode })));
    if (edges.length === 0) errors.push('0 条真实父子依赖——任务没有挂到任何里程碑，无法按阶段推进');
  }
  // P2/P3 验收项按范围闸门不进入本期计划；它们未映射不是质量缺陷，不能阻断本期导入。
  // 2026-12-04：第三条改为查 title——旧实现查 sourceRef（只有 §x.y），永远不命中。
  const acReqs = reqs.filter((r) => !/p[23]/i.test(r.priority ?? '')
    && (r.type === 'AC' || /^AC[-_.]?\d/i.test(r.reqNo ?? '') || /^\s*验收/.test(r.title ?? '')));
  if (acReqs.length > 0) {
    const mapped = new Set<string>();
    for (const p of plans) {
      for (const ref of p.acceptanceRefs ?? []) mapped.add(normalizedReqNoKey(ref));
      for (const r of p.reqNos ?? []) mapped.add(normalizedReqNoKey(r));
    }
    const unmapped = acReqs.filter((r) => !!r.reqNo && !mapped.has(normalizedReqNoKey(r.reqNo)));
    if (unmapped.length > 0) errors.push(`AC 未映射：${unmapped.length} 条验收标准没有任何任务承接（${unmapped.slice(0, 5).map((x) => x.reqNo).join('、')}）`);
  } else if (countInlineAcceptanceLines(docText ?? '') === 0) {
    // 2026-12-04：行内验收（`**验收**：…`）没有 AC 编号但内容齐全，不算缺口；只在两种写法都没有时才提示。
    warnings.push('未识别到 AC 类型需求——验收标准覆盖无法校验，请确认需求矩阵含 type=AC 的条目');
  }
  const criticalDeferred = plans.filter((p, i) => kinds[i] !== 'milestone' && isPrdCriticalDeferredItem(p));
  if (criticalDeferred.length > 0) {
    warnings.push(`识别到 ${criticalDeferred.length} 条关键遗留项（${criticalDeferred.slice(0, 5).map((p) => `「${p.title}」`).join('')}）——即使标为 P2/P3 也按上线前必须关闭项保留`);
  }
  // 关键遗留项已按「上线前必须关闭」保留，不能再被范围闸门按 P2/P3 阻断。
  const p2p3 = plans.filter((p) => /p[23]/i.test(p.priority ?? '') && !isPrdCriticalDeferredItem(p));
  if (p2p3.length > 0) errors.push(`P2/P3 条目 ${p2p3.length} 条进入了本次排期（如「${p2p3[0].title}」）——P2/P3 不进入当前计划，请取消勾选或拆到后续批次`);
  return { errors, warnings, coverageGate };
}

/** T02401-D：把长文档切成多片供多轮 AI 解析。策略与安装版 T02401 同口径：
 *  1) 文档不超 targetChars 直接单片段（调用方据此回退单轮路径）；
 *  2) 按行贪心装箱到 targetChars，优先在 Markdown/中文序号/数字编号标题行断开，保住语义完整性；
 *  3) 片数超 maxChunks 时合并最小相邻对，保证总轮次有上界（AI 调用成本可控）。 */
/** 切片边界行：Markdown 标题 / 中文序号 / 数字编号标题（在这些行断开语义更完整） */
function isPrdBoundaryLine(line: string): boolean {
  return /^\s*#{1,6}\s/.test(line)
    || /^\s*[一二三四五六七八九十]+\s*[、.]/.test(line)
    || /^\s*\d+(\.\d+)*\s+\S/.test(line);
}

/** 片数超上限：合并体量最小的一对相邻片（保证总轮次有上界） */
function mergeSmallestChunkPair(chunks: string[]): void {
  let idx = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < chunks.length - 1; i += 1) {
    const sum = chunks[i].length + chunks[i + 1].length;
    if (sum < best) {
      best = sum;
      idx = i;
    }
  }
  chunks.splice(idx, 2, `${chunks[idx]}\n${chunks[idx + 1]}`);
}

function splitPrdChunks(docText: string, targetChars: number, maxChunks: number): string[] {
  if (docText.length <= targetChars) return [docText];
  const target = Math.max(targetChars, Math.ceil(docText.length / maxChunks));
  const chunks: string[] = [];
  let buf: string[] = [];
  let lastBoundary = -1;
  for (const line of docText.split('\n')) {
    buf.push(line);
    if (isPrdBoundaryLine(line)) lastBoundary = buf.length - 1;
    if (buf.join('\n').length >= target) {
      if (lastBoundary > 0) {
        chunks.push(buf.slice(0, lastBoundary).join('\n'));
        buf = buf.slice(lastBoundary);
      } else {
        chunks.push(buf.join('\n'));
        buf = [];
      }
      lastBoundary = -1;
    }
  }
  if (buf.length) chunks.push(buf.join('\n'));
  while (chunks.length > maxChunks) mergeSmallestChunkPair(chunks);
  return chunks.filter((c) => c.trim().length > 0);
}

/** 标题归一：去空白 + 小写，作为跨片去重键 */
function normalizedReqTitle(t: string): string {
  return t.replaceAll(/\s+/g, '').toLowerCase();
}

/** 同标题需求合并：保留正文更长者，补齐 sourceRef 与非 normal 优先级 */
function mergeRequirementInto(
  kept: PrdParsePart['requirements'][number],
  r: PrdParsePart['requirements'][number],
): void {
  if ((r.content?.length ?? 0) > (kept.content?.length ?? 0)) kept.content = r.content;
  if (!kept.sourceRef && r.sourceRef) kept.sourceRef = r.sourceRef;
  if (r.priority && r.priority !== 'normal' && kept.priority === 'normal') kept.priority = r.priority;
}

/** 跨片需求去重与全局编号的累积状态 */
interface ChunkMergeState {
  requirements: PrdParsePart['requirements'];
  reqNoByKey: Map<string, string>;
  seq: number;
}

/** 一片的需求并入全局：重复标题计入原编号，新标题分配全局 REQ-NNN；返回片内编号 → 全局编号映射 */
function mergePartRequirements(part: PrdParsePart, st: ChunkMergeState): Map<string, string> {
  const partNoMap = new Map<string, string>();
  // T03700+：片内同一编号被多条需求重复使用时（模型常见写法），关联归**首条**——旧实现后写覆盖先写，
  // 会让先出现那条需求凭空变成「无关联」，且随模型输出顺序漂移。
  const setRef = (ref: string, no: string): void => {
    if (!partNoMap.has(ref)) partNoMap.set(ref, no);
    const key = normalizedReqNoKey(ref);
    if (key && !partNoMap.has(key)) partNoMap.set(key, no);
  };
  for (const r of part.requirements) {
    const k = normalizedReqTitle(r.title);
    const exist = st.reqNoByKey.get(k);
    if (exist) {
      const kept = st.requirements.find((x) => x.reqNo === exist);
      if (kept) mergeRequirementInto(kept, r);
      setRef(r.reqNo, exist);
      continue;
    }
    st.seq += 1;
    const no = `REQ-${String(st.seq).padStart(3, '0')}`;
    st.requirements.push({ ...r, reqNo: no });
    st.reqNoByKey.set(k, no);
    setRef(r.reqNo, no);
  }
  return partNoMap;
}

/** 一片的计划并入全局：按标题精确去重（首见优先），reqNos 改写为全局编号后取并集 */
function mergePartDrafts(part: PrdParsePart, partNoMap: Map<string, string>, drafts: PrdParsePart['drafts']): void {
  for (const d of part.drafts) {
    // T03700+：除精确命中外再按归一化编号兜底——旧编号写法（REQ-1 / 需求1）不再被静默丢弃
    const mapped = [...new Set(d.reqNos.map((no) => partNoMap.get(no) ?? partNoMap.get(normalizedReqNoKey(no))).filter((x): x is string => !!x))];
    const exist = drafts.find((x) => x.title.trim() === d.title.trim());
    if (exist) {
      exist.reqNos = [...new Set([...exist.reqNos, ...mapped])];
      continue;
    }
    drafts.push({ ...d, reqNos: mapped });
  }
}

/** T02401-E：合并各分片解析结果。
 *  需求：按规范化标题去重，重复条目保留信息量最大者，然后按文档顺序全局重排 REQ-001..N；
 *  计划：按标题精确去重（首见优先，reqNos 并集），reqNos 经片内映射改写为全局编号。 */
function mergeChunkedPrdParts(parts: PrdParsePart[]): PrdParsePart {
  const requirements: PrdParsePart['requirements'] = [];
  const drafts: PrdParsePart['drafts'] = [];
  const st: ChunkMergeState = { requirements, reqNoByKey: new Map(), seq: 0 };
  for (const part of parts) {
    const partNoMap = mergePartRequirements(part, st);
    mergePartDrafts(part, partNoMap, drafts);
  }
  return { requirements, drafts };
}

/** T01874：计划彻底删除时的派生待办清点——命中返回待办 id，否则 null */
interface PurgePlanRow {
  id: string;
  title: string;
  req_ids: string | null;
  linked_task_id: string | null;
}

/**
 * 「无源孤儿」判定（T01874）：计划→待办的派生关系只存在 plan_tasks.linked_task_id 上（tasks 表无来源列），
 * 计划行一删关系即消失，待办留下「来源计划已删除」的孤儿——标题带派生前缀却无任何入口解释它为何存在。
 * 派生用两条创建通道的命名约定识别：createLinkedTodo 写 `[计划] <标题>`、importPrd 写 `[PRD] <标题>`；
 * 手工建好后仅「关联」到计划的待办不在其中。仍另有来源的一律不动：被其它未归档计划行指向、
 * 或本身挂在别的任务下（parent_id）。需求关联（req_ids）不算来源——它是追溯维度，随待办一并归档，
 * 条数由 purge 的破坏面回传并写进前端确认文案，不再静默变化。
 */
function derivedTaskOfPurgedPlan(db: ReturnType<typeof getDb>, plan: PurgePlanRow): string | null {
  const lid = plan.linked_task_id;
  if (!lid) return null;
  const t = db.prepare('SELECT id, title, parent_id FROM tasks WHERE id = ? AND archived = 0').get(lid) as
    { id: string; title: string; parent_id: string | null } | undefined;
  if (!t || t.parent_id) return null;
  const base = (plan.title ?? '').replaceAll('\n', ''); // 对齐 createLinkedTodo 的 REPLACE(title, char(10)) 去重口径
  const title = t.title.replaceAll('\n', '');
  if (title !== `[计划] ${base}` && title !== `[PRD] ${base}`) return null;
  if (db.prepare('SELECT 1 FROM plan_tasks WHERE archived = 0 AND linked_task_id = ? AND id != ? LIMIT 1').get(lid, plan.id)) return null;
  return t.id;
}

/** 计划行 req_ids 里仍存活的需求行数——物理删除计划行会连带抹掉这些「已关联计划」指向 */
function countLiveReqLinks(db: ReturnType<typeof getDb>, reqIdsJson: string | null): number {
  const ids = parseLinkIds(reqIdsJson);
  if (ids.length === 0) return 0;
  const exists = db.prepare('SELECT 1 FROM prd_requirements WHERE id = ? LIMIT 1');
  return ids.filter((x) => exists.get(x)).length;
}

// ---------- PRD 导入（importPrd）的分段辅助：自原方法体逐段搬移，行为与落库口径完全不变，抽出仅为降认知复杂度 ----------

/** importPrd 的 plans 入参行（与该方法内联签名同构，供下面的辅助按此传参） */
type PrdImportPlanItem = { title: string; description?: string; durationDays?: number; startDate?: string; reqNos?: string[]; assignee?: string; kind?: PlanKind; complexity?: number; status?: PlanStatus } & PrdPlanExtras;

/** importPrd 的 requirements 入参行（与该方法内联签名同构） */
type PrdImportReqItem = { reqNo?: string; title: string; content?: string; sourceRef?: string; priority?: string; sourceIndex?: number };

/** T04064：批量导入时每个来源文件各自落一条 prd_docs；filename 保留原名，同名批内加序号。
 *  T04897：docKind 标注文档类型（'prd'/'design'/'test'），缺省 'prd'——主 PRD 与设计/测试文档据此区分 */
type PrdImportDocItem = { filename?: string; contentMd?: string; docKind?: 'prd' | 'design' | 'test' };

/** T06417：本次导入关联的 HTML Demo 引用（同一批导入默认挂主 PRD，所有派生待办/计划共享） */
interface PrdImportDemoRef {
  prdId: string;
  filename: string;
  size: number;
  url: string;
  path: string;
}

/** importPrd 的 planTargets 元素：实际落库标题 + 复用的原行 id（null=新建） */
interface PrdImportPlanTarget { title: string; reuseId: string | null }

/** importPrd 的同名计划回传明细（T01869 只回传事实，T01875 定处置口径） */
interface PrdImportDupPlanTitle { title: string; existing: number; renamedTo?: string; reusedPlanId?: string }

/**
 * T00763：PRD 原文完整保留（Markdown 不截断），导入即生成文档记录并关联需求行。
 * T01156-3：同名/同内容覆盖——重复导入不再堆重复文档（对齐 createPrdDoc 的 T00821 覆盖模式）：
 *   ① 同项目 + 同内容哈希(origin_hash) → 覆盖复用该行；② 同项目 + 同文件名 → 覆盖复用（保留状态流转）。
 *   此前每次导入都 INSERT 新行，同一 PRD 导 N 次堆 N 份相同文档，旧需求删除后沦为孤儿（aimsg 实测 3 份同文档、2 份零引用）。
 * 返回本次导入使用的 prd_docs.id；未带原文（或原文全空白）时返回 undefined（与原实现一致：整段不执行）。
 */
/**
 * T02300：PRD 原文判重的**纯读半段**（口径与 T01156-3 一字不改，抽出来供 import 与 preview 共用）。
 * preview 若在自身里另写一套「同内容/同名」判定，两边会立刻分叉——这正是本单「边界」段落禁止的事。
 */
type PrdDocTarget = { action: 'none' } | { action: 'reuse'; id: string; by: 'hash' | 'name' } | { action: 'create' };

function resolvePrdDocTarget(
  db: ReturnType<typeof getDb>, projectId: string, rawPrdMd: string | undefined, rawFilename: string | undefined,
): { target: PrdDocTarget; prdMd: string; filename: string; contentHash: string } {
  const prdMd = typeof rawPrdMd === 'string' ? rawPrdMd : '';
  const filename = (rawFilename ?? '').trim();
  if (!prdMd.trim()) return { target: { action: 'none' }, prdMd, filename, contentHash: '' };
  const contentHash = createHash('sha256').update(prdMd).digest('hex').slice(0, 24);
  const byHash = db.prepare('SELECT id FROM prd_docs WHERE project_id = ? AND origin_hash = ?').get(projectId, contentHash) as { id: string } | undefined;
  const byName = filename
    ? db.prepare('SELECT id FROM prd_docs WHERE project_id = ? AND filename = ? ORDER BY created_at DESC LIMIT 1').get(projectId, filename) as { id: string } | undefined
    : undefined;
  const existing = byHash ?? byName;
  return existing
    ? { target: { action: 'reuse', id: existing.id, by: byHash ? 'hash' : 'name' }, prdMd, filename, contentHash }
    : { target: { action: 'create' }, prdMd, filename, contentHash };
}

function persistPrdDocForImport(
  db: ReturnType<typeof getDb>, projectId: string, rawPrdMd: string | undefined, rawFilename: string | undefined, t: string,
  docKind?: 'prd' | 'design' | 'test',
): string | undefined {
  const { target, prdMd, filename, contentHash } = resolvePrdDocTarget(db, projectId, rawPrdMd, rawFilename);
  if (target.action === 'none') return undefined;
  // T05208：调用方未显式标注类型时按文件名推断——「方案设计/测试用例」被当主 PRD 导入时
  // doc_kind 会一律落缺省 'prd'，下游 docs[] 就分不清哪篇是设计文档（实测 T05082 两份均为 prd）。
  // 显式值优先，推断只兜底。
  const kind = docKind ?? inferDocKindFromFilename(filename);
  if (target.action === 'reuse') {
    // 覆盖：更新正文/哈希/时间戳；filename 仅在本次带值时覆盖；status 保留原值（不重置用户确认态）
    // T04897：doc_kind 仅在本次显式带值（非默认 'prd'）时覆盖，避免把已标注 design 的文档误回退成 prd
    // T05208：同上——本轮判不出类型时不把已标注 design/test 的文档降级回 prd
    const prev = db.prepare('SELECT doc_kind FROM prd_docs WHERE id = ?').get(target.id) as { doc_kind: string } | undefined;
    const prevKind = prev?.doc_kind;
    const finalKind = kind === 'prd' && (prevKind === 'design' || prevKind === 'test') ? prevKind : kind;
    db.prepare("UPDATE prd_docs SET content_md = ?, filename = CASE WHEN ? <> '' THEN ? ELSE filename END, origin_hash = ?, doc_kind = ?, updated_at = ? WHERE id = ?")
      .run(prdMd, filename, filename, contentHash, finalKind, t, target.id);
    logService.log('INFO', 'prd', `[PRD导入覆盖] project=${projectId} doc=${target.id} filename=${filename} kind=${finalKind}（同内容/同名复用，不新建）`);
    return target.id;
  }
  const createdId = uuid();
  db.prepare(
    `INSERT INTO prd_docs (id, project_id, filename, content_md, origin_hash, doc_kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(createdId, projectId, filename, prdMd, contentHash, kind, t, t);
  return createdId;
}

/**
 * T04064：多 PRD 导入的文件名规划——每份来源保留原名；同一批内重名按 ` (2)`、` (3)` 区分，
 * 以满足「同名文档也必须各自独立展示」的约束。import 与 preview 共用本函数，两边落点才不会分叉。
 */
function planPrdDocNames(docs: PrdImportDocItem[]): Array<{ filename: string; contentMd: string; docKind: 'prd' | 'design' | 'test' }> {
  const seen = new Map<string, number>();
  return docs.map((d) => {
    const base = (d.filename ?? '').trim() || '未命名 PRD.md';
    // T05208：显式 docKind 优先；缺省时按文件名推断（设计/测试文档被当主 PRD 导入也能贴对类型）
    const docKind = d.docKind ?? inferDocKindFromFilename(base);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    if (n === 1) return { filename: base, contentMd: d.contentMd ?? '', docKind };
    const dot = base.lastIndexOf('.');
    const filename = dot > 0 ? `${base.slice(0, dot)} (${n})${base.slice(dot)}` : `${base} (${n})`;
    return { filename, contentMd: d.contentMd ?? '', docKind };
  });
}

/**
 * T04064：来源文件 → prd_docs 行。多文件时逐份落库并返回与 docs 下标对齐的 id；
 * 未带 prdDocs（旧调用方）时退回单文档口径，行为与 T00763 完全一致。
 */
function persistPrdDocsForImport(
  db: ReturnType<typeof getDb>, projectId: string, input: { prdDocs?: PrdImportDocItem[]; prdMd?: string; prdFilename?: string; demoHtml?: string; demoFilename?: string }, t: string,
): { docIds: string[]; legacyPrdId: string | undefined; demo?: PrdImportDemoRef } {
  const persisted: { docIds: string[]; legacyPrdId: string | undefined; demo?: PrdImportDemoRef } = (() => {
    if (Array.isArray(input.prdDocs) && input.prdDocs.length > 0) {
      const planned = planPrdDocNames(input.prdDocs).map((d) => ({
        ...d,
        id: persistPrdDocForImport(db, projectId, d.contentMd, d.filename, t, d.docKind),
      }));
      const docIds = planned.map((d) => d.id).filter((id): id is string => !!id);
      // T05208（裁决方案 B）：同批导入的「方案设计/测试用例」显式挂到本批主 PRD，无需人工挂接；
      // 单文档口径（prdMd）没有配套文档，不产生边。
      linkImportedPrdDocs(projectId, planned, t);
      return { docIds, legacyPrdId: undefined };
    }
    return { docIds: [] as string[], legacyPrdId: persistPrdDocForImport(db, projectId, input.prdMd, input.prdFilename, t) };
  })();
  // T06417：HTML Demo 只挂本批主 PRD（docIds[0] / 单文档 legacyPrdId）；Demo 本体落稳定目录，
  // 元信息写回 prd_docs，后续任务/计划引用由此反查，不依赖前端临时 URL。
  const primaryPrdId = persisted.docIds[0] ?? persisted.legacyPrdId;
  if (primaryPrdId && typeof input.demoHtml === 'string' && input.demoHtml.trim()) {
    const meta = attachPrdDemo(primaryPrdId, input.demoFilename, input.demoHtml);
    persisted.demo = { prdId: primaryPrdId, filename: meta.filename, size: meta.size, url: meta.url, path: meta.path };
  }
  return persisted;
}

/** T04064：预演文档落点的输出形状——与 previewPrdImport 声明的 prdDocs 字段对齐（判重动作摊平成可选字段） */
type PrdDocPreviewItem = { filename: string; action: 'none' | 'reuse' | 'create'; id?: string; by?: 'hash' | 'name' };

/** T04064：预演侧的文档落点（只读），与 persistPrdDocsForImport 共用同一套文件名规则与判重口径 */
function previewPrdDocs(
  db: ReturnType<typeof getDb>, projectId: string, input: { prdDocs?: PrdImportDocItem[]; prdMd?: string; prdFilename?: string },
): PrdDocPreviewItem[] {
  const toItem = (target: PrdDocTarget, filename: string): PrdDocPreviewItem =>
    target.action === 'reuse'
      ? { filename, action: 'reuse', id: target.id, by: target.by }
      : { filename, action: target.action };
  if (Array.isArray(input.prdDocs) && input.prdDocs.length > 0) {
    return planPrdDocNames(input.prdDocs)
      .map((d) => {
        const { target, filename } = resolvePrdDocTarget(db, projectId, d.contentMd, d.filename);
        return target.action === 'none' ? null : toItem(target, filename);
      })
      .filter((x): x is PrdDocPreviewItem => !!x);
  }
  const { target, filename } = resolvePrdDocTarget(db, projectId, input.prdMd, input.prdFilename);
  return target.action === 'none' ? [] : [toItem(target, filename)];
}

/**
 * T01869：同名计划回传——重导同一份 PRD 时计划按标题新建而不覆盖，列表里会出现两行同名、
 * 状态一行「未开始/0%」一行原值，极易被读成「原有计划的任务被重置」。T01869 只回传事实，
 * T01875 把口径定下来并给出处置（两种都不动已有行）：
 *   new（默认）：撞名的新行换「（N）」区分后缀——与 T01867/T01921 需求编号顺延同构；
 *   reuse     ：撞名不新建，命中未归档同名原行做补写，原行 status/progress 一字不动。
 * planTargets[i] 与 planItems[i] 一一对应：实际落库标题 + 命中的原行 id（null=新建）。
 */
function resolveImportPlanTargets(
  db: ReturnType<typeof getDb>, projectId: string, planItems: PrdImportPlanItem[], reuseMode: boolean,
  planKinds: PlanKind[],
): { planTargets: PrdImportPlanTarget[]; dupPlanTitles: PrdImportDupPlanTitle[] } {
  const planTargets: PrdImportPlanTarget[] = [];
  const dupPlanTitles: PrdImportDupPlanTitle[] = [];
  // T02881：判重按 kind + '\u0000' + title 分键——里程碑标题不得命中 kind=normal 的存量行（反之亦然），
  // 否则传入的里程碑整行不建（数据丢失）；taken 仍按 title 全量，保证让号后缀不造同名行。
  const rows = db.prepare('SELECT id, title, kind FROM plan_tasks WHERE project_id = ? AND archived = 0').all(projectId) as Array<{ id: string; title: string; kind: string }>;
  const firstIdByKindTitle = new Map<string, string>();
  const countByKindTitle = new Map<string, number>();
  const taken = new Set<string>();
  for (const r of rows) {
    const key = r.kind + '\u0000' + r.title;
    if (!firstIdByKindTitle.has(key)) firstIdByKindTitle.set(key, r.id);
    countByKindTitle.set(key, (countByKindTitle.get(key) ?? 0) + 1);
    taken.add(r.title);
  }
  const reported = new Set<string>();
  for (let pi = 0; pi < planItems.length; pi++) {
    const base = planItems[pi].title.trim();
    const key = planKinds[pi] + '\u0000' + base;
    const existing = countByKindTitle.get(key) ?? 0;
    if (existing > 0 && reuseMode) {
      const reuseId = firstIdByKindTitle.get(key)!;
      planTargets.push({ title: base, reuseId });
      if (!reported.has(key)) { reported.add(key); dupPlanTitles.push({ title: base, existing, reusedPlanId: reuseId }); }
      continue;
    }
    // 无撞名时 nextPlanTitle 原样返回；本批内部自己撞名（同一份拆解两条同标题）也一样让号
    const renamed = nextPlanTitle(base, taken);
    taken.add(renamed);
    planTargets.push({ title: renamed, reuseId: null });
    if (renamed !== base && !reported.has(key)) {
      reported.add(key);
      dupPlanTitles.push({ title: base, existing, renamedTo: renamed });
    }
  }
  return { planTargets, dupPlanTitles };
}

/**
 * 需求项（矩阵行）落库。
 * T01995：两个编号空间分开登记——
 *   noToId         落库编号（顺延后的实际编号）→ id，权威；
 *   requestedToId  PRD 原编号 → id，计划条目引用的就是这个空间（T01921 的顺延不断链靠它）。
 * T01867：编号在项目内唯一——AI 每次解析都从 REQ-001 起号，增量导入必与存量撞号，
 * 撞号后「按编号定位需求」（矩阵导出、用例 importDraft 的 reqNo→id 复用）变成不确定命中，
 * 删掉其中一行会连带清掉另一行的引用。故落库前按项目现有最大编号顺延，旧编号一律不改。
 * T02303（裁定口径甲）：`onDuplicatePlan:'reuse'` 时需求侧也幂等——同标题且同内容的存量行直接复用其 id，
 * 不再新建。实测原坑：reuse 只让计划侧幂等，需求行整批新建（35→70）、关联边翻倍（57→114），
 * 等于把 T01869 的「同标题双行被读成 待办/0%」从计划侧搬到了需求侧。
 * 复用命中时绝不改写存量行（status/编号/标题/内容一律不动，与 T01875 对计划行的保护同构）；
 * 同一「标题+内容」键在存量里命中多行时不复用——宁可新建也不静默合并歧义行。
 */
/**
 * T02300：需求侧「判重 + 让号」的**纯读半段**（`importPrd` 与 `previewPrdImport` 共用同一张查找表，
 * 杜绝「preview 里另写一套判重」的分叉——那是本单「边界」段落明令禁止的事）。
 * 判据与 T01867/T01995/T02303 甲一字未改，只是不再 INSERT：每行给出「实际落库编号 + 复用命中的存量 id」，
 * 写侧由 `insertPrdRequirementsForImport` 消费、预演侧直接计数，两侧计数因此不可能分叉。
 * `targetRef` 是行身份替身：复用命中=存量行 id，新建=`:new:<下标>`。可以用占位符是因为
 * `requestedToId`/`noToId`/`linkedReqIds` 三处判定只看「是否同一身份」，新建行的真实 uuid 与占位符
 * 在这些判定里等价（批内互不相同，且不等于任何存量 id）。
 */
interface PrdImportReqPlanRow {
  requested: string;
  reqNo: string;
  reuseId: string | null;
  targetRef: string;
  title: string;
  ambiguousRequested: boolean;
  src: PrdImportReqItem;
}

function resolveImportReqPlan(
  db: ReturnType<typeof getDb>, projectId: string, reqs: PrdImportReqItem[], reuseMode: boolean,
  reqNoMap: Array<{ from: string; to: string }>,
): { rows: PrdImportReqPlanRow[]; willCreate: number; willReuse: number } {
  const usedNos = new Set<string>(
    (db.prepare('SELECT req_no FROM prd_requirements WHERE project_id = ?').all(projectId) as Array<{ req_no: string | null }>)
      .map((r) => String(r.req_no ?? '').trim()).filter(Boolean),
  );
  // T02303 甲的复用查找表：按项目隔离，键 = trim(标题)+trim(内容)；值为 null 表示该键在存量里歧义命中多行
  const reqKey = (title: unknown, content: unknown) => `${scalarText(title ?? '').trim()}\u0000${scalarText(content ?? '').trim()}`;
  const reusable = new Map<string, { id: string; reqNo: string } | null>();
  if (reuseMode) {
    const existRows = db.prepare('SELECT id, req_no, title, content FROM prd_requirements WHERE project_id = ?')
      .all(projectId) as Array<{ id: string; req_no: string | null; title: string; content: string | null }>;
    for (const row of existRows) {
      const k = reqKey(row.title, row.content);
      reusable.set(k, reusable.has(k) ? null : { id: row.id, reqNo: String(row.req_no ?? '').trim() });
    }
  }
  const rows: PrdImportReqPlanRow[] = [];
  const claimedByRequested = new Map<string, string>();
  let willCreate = 0;
  let willReuse = 0;
  reqs.forEach((r, i) => {
    const requested = (r.reqNo ?? '').trim();
    const title = r.title.trim();
    const push = (targetRef: string, reqNo: string, reuseId: string | null) => {
      // T01995 ①：同一原编号被本次两行争用时点名（后登记者仍按既有覆盖口径胜出），不再静默
      let ambiguousRequested = false;
      if (requested) {
        const claimed = claimedByRequested.get(requested);
        ambiguousRequested = claimed !== undefined && claimed !== targetRef;
        claimedByRequested.set(requested, targetRef);
      }
      rows.push({ requested, reqNo, reuseId, targetRef, title, ambiguousRequested, src: r });
    };
    if (reuseMode) {
      const hit = reusable.get(reqKey(r.title, r.content));
      if (hit) {
        // 让号明细照记：请求编号 → 复用到的既有编号（调用方据此知道「这条编号落在了哪一行」）
        if (requested && requested !== hit.reqNo) reqNoMap.push({ from: requested, to: hit.reqNo });
        push(hit.id, hit.reqNo, hit.id);
        willReuse += 1;
        return;
      }
    }
    const reqNo = resolveReqNo(usedNos, requested);
    usedNos.add(reqNo);
    if (requested && requested !== reqNo) reqNoMap.push({ from: requested, to: reqNo });
    push(`:new:${i}`, reqNo, null);
    willCreate += 1;
  });
  return { rows, willCreate, willReuse };
}

/**
 * 需求项（矩阵行）落库——只消费 `resolveImportReqPlan` 的判定结果做写，判据不在这里。
 * T01995：两个编号空间分开登记——
 *   noToId         落库编号（顺延后的实际编号）→ id，权威；
 *   requestedToId  PRD 原编号 → id，计划条目引用的就是这个空间（T01921 的顺延不断链靠它）。
 * T02303 甲：复用命中时绝不改写存量行（status/编号/标题/内容一律不动，与 T01875 对计划行的保护同构）。
 */
function insertPrdRequirementsForImport(
  db: ReturnType<typeof getDb>, projectId: string, plan: { rows: PrdImportReqPlanRow[] }, ctx: {
    t: string;
    /** T04064：与 import prdDocs 下标对齐的文档 id；行内 sourceIndex 命中则取对应文档 */
    prdIds: string[];
    /** 单文档（旧口径）或行未带 sourceIndex 时的归属 */
    fallbackPrdId: string | undefined;
    noToId: Map<string, string>;
    requestedToId: Map<string, string>;
    ambiguousReqNos: Set<string>;
    newReqs: Array<{ id: string; reqNo: string; title: string }>;
    reusedReqs: Array<{ id: string; reqNo: string; title: string }>;
  },
): void {
  const { t, prdIds, fallbackPrdId, noToId, requestedToId, ambiguousReqNos, newReqs, reusedReqs } = ctx;
  const prdIdFor = (src: PrdImportReqItem): string | null => {
    const i = src.sourceIndex;
    if (typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < prdIds.length) return prdIds[i];
    return fallbackPrdId ?? null;
  };
  const maxOrder = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM prd_requirements WHERE project_id = ?').get(projectId) as { m: number }).m;
  let order = maxOrder;
  const insReq = db.prepare(
    `INSERT INTO prd_requirements (id, project_id, req_no, title, content, source_ref, priority, status, sort_order, prd_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?)`,
  );
  for (const row of plan.rows) {
    if (row.reuseId) {
      noToId.set(row.reqNo, row.reuseId);
      if (row.requested) {
        if (row.ambiguousRequested) ambiguousReqNos.add(row.requested);
        requestedToId.set(row.requested, row.reuseId);
      }
      reusedReqs.push({ id: row.reuseId, reqNo: row.reqNo, title: row.title });
      continue;
    }
    const id = uuid();
    order += 1;
    const r = row.src;
    insReq.run(id, projectId, row.reqNo, row.title, r.content ?? '', r.sourceRef ?? '', r.priority ?? 'normal', order, prdIdFor(r), t, t);
    noToId.set(row.reqNo, id);
    // 计划条目仍按 PRD 里的原编号引用：把「请求编号 → 本行 id」登记到原编号空间（顺延后关联不断链，T01921）
    if (row.requested) {
      if (row.ambiguousRequested) ambiguousReqNos.add(row.requested);
      requestedToId.set(row.requested, id);
    }
    newReqs.push({ id, reqNo: row.reqNo, title: row.title });
  }
}

/**
 * T02090 口径 A：补 child 边——按区间规则（里程碑之后、下一里程碑之前的 normal 行）
 *  给子行 deps 并集写入 {id:<里程碑id>,type:'child'}（addChildEdge 已有边原样返回，幂等；
 *  不动 status/progress/日期）。新行与 reuse 行都补边，重导同一份 PRD 不产生重复边。
 *  包络/进度重算**只对新建里程碑**做：reuse 行的 status/progress/起止日期受 T01875 保护
 *  （重导不得打回 0%），其聚合由启动对账 reconcileMilestoneProgresses 权威收敛。
 *  ⚠ 重算必须在**全部边写完之后**统一做：包络/进度都读全量子项，边写一半就重算会漏算后继子项。
 */
/**
 * 2026-11-21：一个 normal 只能有一个 child 父里程碑。
 * 跨阶段任务（如「跨模块集成联调」）常把 M1/M2/M3/M4 都写进 dependsOn，
 * linkBatchDeps 会把每个 milestone 依赖都写成 child，导致同一任务被四个里程碑重复统计。
 * 这里按结构树（parentCode）保留唯一父边，其余 child 边降级为 serial（前置依赖不丢），
 * 随后 applyImportMilestoneChildEdges 再补唯一父边。
 */
function normalizeImportSingleChildParent(
  db: ReturnType<typeof getDb>,
  ctx: {
    planItems: PrdImportPlanItem[];
    planKinds: PlanKind[];
    planTargets: PrdImportPlanTarget[];
    planIds: Array<string | null>;
  },
): Set<string> {
  const { planItems, planKinds, planTargets, planIds } = ctx;
  const removedParents = new Set<string>();
  const skipGapFill = (i: number): boolean => isGapFillPlan({ title: planItems[i]?.title, description: planItems[i]?.description });
  const tree = deriveWbsTree(planItems.map((p, i) => ({ title: p.title, kind: planKinds[i], wbsCode: p.wbsCode, parentCode: p.parentCode })));
  const desiredParentByIndex = new Map<number, string>();
  // 结构优先；没有 wbsCode/parentCode 的旧数据用区间边兜底，保证「一个 normal 一个 child 父」与
  // applyImportMilestoneChildEdges 的补边口径一致（否则补边会再写回第二个 child，去重前功尽弃）。
  const fallbackEdges = tree.hasStructure
    ? structuralChildEdges(
      planItems.map((p, i) => ({
        title: p.title,
        kind: planKinds[i],
        wbsCode: p.wbsCode,
        parentCode: p.parentCode,
      })),
    )
    : intervalChildEdges(planItems.map((_, i) => ({ kind: planKinds[i] })), { skip: skipGapFill });
  for (const edge of fallbackEdges) {
    if (skipGapFill(edge.index)) continue;
    const parentId = planTargets[edge.parentIndex]?.reuseId ?? planIds[edge.parentIndex];
    if (parentId) desiredParentByIndex.set(edge.index, parentId);
  }
  if (desiredParentByIndex.size === 0) return removedParents;
  const updDeps = db.prepare('UPDATE plan_tasks SET deps = ?, updated_at = ? WHERE id = ?');
  for (let i = 0; i < planItems.length; i += 1) {
    if (planKinds[i] !== 'normal' || skipGapFill(i)) continue;
    const childId = planTargets[i]?.reuseId ?? planIds[i];
    if (!childId) continue;
    const row = db.prepare('SELECT deps FROM plan_tasks WHERE id = ?').get(childId) as { deps: string | null } | undefined;
    if (!row?.deps) continue;
    let parsed: Array<{ id?: string; type?: string }>;
    try { parsed = JSON.parse(row.deps) as Array<{ id?: string; type?: string }>; } catch { continue; }
    if (!Array.isArray(parsed)) continue;
    const desiredParent = desiredParentByIndex.get(i);
    let keptChild = false;
    let changed = false;
    const next: Array<{ id: string; type: string }> = [];
    for (const dep of parsed) {
      if (!dep?.id || typeof dep.type !== 'string') continue;
      if (dep.type !== 'child') { next.push({ id: dep.id, type: dep.type }); continue; }
      if (dep.id === desiredParent && !keptChild) {
        keptChild = true;
        next.push({ id: dep.id, type: 'child' });
        continue;
      }
      // 非唯一父边的 child 改成 serial：保留跨阶段前置关系，但不再计入里程碑子项。
      next.push({ id: dep.id, type: 'serial' });
      removedParents.add(dep.id);
      changed = true;
    }
    if (changed || (desiredParent && !keptChild)) {
      // 若 desiredParent 已作为 serial 存在，保留 serial，applyImportMilestoneChildEdges 会补 child；
      // 这里不删除 serial，避免丢失跨阶段前置关系。
      updDeps.run(JSON.stringify(next), now(), childId);
    }
  }
  return removedParents;
}

function applyImportMilestoneChildEdges(
  db: ReturnType<typeof getDb>, ctx: {
    t: string;
    planItems: PrdImportPlanItem[];
    planKinds: PlanKind[];
    planTargets: PrdImportPlanTarget[];
    planIds: Array<string | null>;
    /** 被 normalizeImportSingleChildParent 降级过父边的里程碑；仍需重算包络。 */
    extraParents?: Set<string>;
  },
): void {
  const { t, planItems, planKinds, planTargets, planIds } = ctx;
  // 2026-11-10 质量复核优化⑥：系统补齐占位行不补 child 边（与 milestoneDurations 的跳过口径一致），
  // 否则段尾的补齐行会整批挂到最后一个里程碑下，实测出现「工期 2 / 25 个子项」的失真归属。
  const skipGapFill = (i: number): boolean => isGapFillPlan({ title: planItems[i]?.title, description: planItems[i]?.description });
  // 2026-11-17：结构优先——有 wbsCode/parentCode 时按树补 child 边，行序不再参与父子判定；
  // 无结构字段的旧数据/旧调用方仍按区间兜底，保持兼容。
  const tree = deriveWbsTree(planItems.map((p, i) => ({ title: p.title, kind: planKinds[i], wbsCode: p.wbsCode, parentCode: p.parentCode })));
  const edges = tree.hasStructure
    ? structuralChildEdges(planItems.map((p, i) => ({ title: p.title, kind: planKinds[i], wbsCode: p.wbsCode, parentCode: p.parentCode }))).filter((e) => !skipGapFill(e.index))
    : intervalChildEdges(planItems.map((_, i) => ({ kind: planKinds[i] })), { skip: skipGapFill });
  const updDeps = db.prepare('UPDATE plan_tasks SET deps = ?, updated_at = ? WHERE id = ?');
  const newMs = new Set(planTargets.map((x, i) => (x.reuseId ? null : planIds[i])).filter((x): x is string => !!x));
  const touchedParents = new Set<string>(ctx.extraParents ?? []);
  for (const { index, parentIndex } of edges) {
    // T02881：planIds 只覆盖新建行，reuse 命中行须回退到 planTargets 的 reuseId，否则整段补边被静默跳过
    const childId = planTargets[index]?.reuseId ?? planIds[index];
    const parentId = planTargets[parentIndex]?.reuseId ?? planIds[parentIndex];
    if (!childId || !parentId) continue;
    const cur = db.prepare('SELECT deps FROM plan_tasks WHERE id = ?').get(childId) as { deps: string | null } | undefined;
    if (!cur) continue;
    const next = addChildEdge(cur.deps, parentId);
    if (next !== (cur.deps ?? '')) updDeps.run(next, t, childId);
    touchedParents.add(parentId);
  }
  for (const parentId of touchedParents) {
    if (!newMs.has(parentId)) continue;
    // T01704：里程碑起止/工期取自子任务包络（导入产物不再「止期晚于子任务」）
    recalcMilestoneEnvelope(db, parentId);
    // T02090：进度聚合（新里程碑 + 全新待办子项 → 待开始态/0%，通常零变化；防的是「导完就 0% 常驻」）
    recalcMilestoneProgress(db, parentId);
  }
}

/** 2026-11-17：任务卡内嵌关联需求/验收原文。
 *  计划描述保持 50~90 字，待办 description 追加需求与 AC 原文，AI 执行时不必再翻 PRD。
 *  2026-11-18：任务卡设 800 字上限，超出部分只保留 req_ids 并在卡片里注明去需求矩阵查看，
 *  避免一条测试任务承载 13 条需求、描述膨胀到 1490 字。 */
type PrdTaskReqLookup = { reqNo?: string; title: string; content?: string; type?: string; priority?: string };
const PRD_MAX_TASK_CARD_DESC = 800;
const PRD_MAX_TASK_CARD_REQ_LINES = 6;

/** T06417：计划/待办描述里的 Demo 引用统一走 PrdDemoService.formatPrdDemoReference */

function buildPrdTaskDescription(p: PrdImportPlanItem, reqByNo: Map<string, PrdTaskReqLookup>, demo?: PrdImportDemoRef): string {
  const base = (p.description ?? '').trim();
  // T06417：Demo 引用必须进任务卡本体，AI 只读任务详情时也能立刻发现视觉参考；
  // 放在需求清单之前，避免 800 字预算被长需求挤掉。
  const demoBlock = demo ? `\n\n${formatPrdDemoReference(demo)}` : '';
  const refs = [...new Set(p.reqNos ?? [])];
  if (refs.length === 0) return `${base}${demoBlock}`;
  let total = base.length + demoBlock.length;
  const lines: string[] = [];
  for (const no of refs) {
    const r = reqByNo.get(normalizedReqNoKey(no));
    if (!r) continue;
    const text = (r.content || r.title || '').replaceAll(/\s+/g, ' ').trim().slice(0, 180);
    if (!text) continue;
    // 2026-11-17：P2/P3 需求仍保留在矩阵和 req_ids 里（不制造孤儿），但任务卡必须显式标明
    // 「仅核对、不纳入本轮」，否则像 AC-29 这样的 P2 验收项会和「不包含 P2/P3」的完成定义自相矛盾。
    const p2 = /p[23]/i.test(r.priority ?? '');
    const line = `- ${no}（${r.type === 'AC' ? '验收项' : '需求'}${p2 ? '，P2/P3 仅核对不纳入本轮' : ''}）：${text}`;
    if (lines.length >= PRD_MAX_TASK_CARD_REQ_LINES || total + line.length + 1 > PRD_MAX_TASK_CARD_DESC) {
      continue;
    }
    lines.push(line);
    total += line.length + 1;
  }
  if (lines.length === 0) return `${base}${demoBlock}`;
  // 2026-11-27 P1：一张执行卡最多 6 条关联需求，超载已在 prepare 阶段拆成续卡；
  // 不再生成「另有 N 条关联需求见矩阵」的兜底文案，避免执行 AI 只看到 5 条却误以为已覆盖 30 条。
  return `${base}${demoBlock}\n\n关联需求/验收准则：\n${lines.join('\n')}`;
}

/**
 * WBS → 待办任务（便于 AI 推进执行），待办同样携带 req_ids；返回本次新建的待办条数。
 * T00754：导入的待办必须与计划建立关联（plan_tasks.linked_task_id）——
 * 任务列表的「计划」徽标（TaskService.list 反查）与项目管理页「待办联动」均依赖该字段，
 * 缺失会导致任务无「计划」标签、项目管理页显示「未关联」。
 */
function createPrdImportTodos(
  db: ReturnType<typeof getDb>, ctx: {
    t: string;
    projectId: string;
    createTasks: boolean;
    planItems: PrdImportPlanItem[];
    planKinds: PlanKind[];
    planTargets: PrdImportPlanTarget[];
    planIds: Array<string | null>;
    findReqId: (n: string) => string | null;
    reqByNo: Map<string, PrdTaskReqLookup>;
    demo?: PrdImportDemoRef;
  },
): number {
  const { t, projectId, createTasks, planItems, planKinds, planTargets, planIds, findReqId, reqByNo, demo } = ctx;
  if (!createTasks || planItems.length === 0) return 0;
  const insTask = db.prepare(
    `INSERT INTO tasks (id, task_no, project_id, title, description, priority, status, verified, archived, pinned, req_ids, audit_only, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'todo', 0, 0, 0, ?, ?, ?, ?)`,
  );
  const linkPlan = db.prepare('UPDATE plan_tasks SET linked_task_id = ?, updated_at = ? WHERE id = ? AND linked_task_id IS NULL');
  const updTaskReq = db.prepare('UPDATE tasks SET req_ids = ?, updated_at = ? WHERE id = ?');
  const updTaskDesc = db.prepare('UPDATE tasks SET description = ?, updated_at = ? WHERE id = ?');
  const selPlanDeps = db.prepare('SELECT deps FROM plan_tasks WHERE id = ?');
  const selLinkedTask = db.prepare('SELECT linked_task_id FROM plan_tasks WHERE id = ?');
  const selBlocker = db.prepare('SELECT 1 FROM task_blockers WHERE blocked_id = ? AND blocker_id = ? AND released_at IS NULL');
  const insBlocker = db.prepare('INSERT INTO task_blockers (id, project_id, blocked_id, blocker_id, created_at) VALUES (?, ?, ?, ?, ?)');
  let created = 0;
  let blockers = 0;
  planTargets.forEach((target, i) => {
    const p = planItems[i];
    if (!p) return;
    // 2026-11-17：里程碑是汇总节点，不派生执行待办——否则 20 个里程碑各自一条 todo，
    // 会把「当前排期」污染成「里程碑待办」，且与「先子后父」口径冲突。
    if (planKinds[i] === 'milestone') return;
    const ids = [...new Set((p.reqNos ?? []).map((n) => findReqId(n)).filter((x): x is string => !!x))];
    if (target.reuseId) {
      // T01875 reuse：原行已有派生待办 → 不再造第二条（同标题待办会在任务列表并排重复，
      // 也破坏 T01874 的「一个待办只由一个计划承载」口径）；未归档的那条只把本次需求编号并入 req_ids（只增不减），
      // 已归档的既有承载不擅自复活。
      const linkedTaskId = (db.prepare('SELECT linked_task_id FROM plan_tasks WHERE id = ?').get(target.reuseId) as { linked_task_id: string | null } | undefined)?.linked_task_id;
      if (linkedTaskId) {
        const liveTask = db.prepare('SELECT id, req_ids, description FROM tasks WHERE id = ? AND archived = 0').get(linkedTaskId) as { id: string; req_ids: string | null; description: string | null } | undefined;
        if (liveTask) {
          const curIds = parseLinkIds(liveTask.req_ids);
          const added = ids.filter((x) => !curIds.includes(x));
          if (added.length > 0) updTaskReq.run(JSON.stringify([...curIds, ...added]), t, liveTask.id);
          // T06417：复用已有待办时也要补上 Demo 引用（仅追加，已存在则不重复，避免覆盖用户编辑）
          if (demo && !(liveTask.description ?? '').includes('HTML Demo 参考：')) {
            const desc = `${(liveTask.description ?? '').trim()}${(liveTask.description ?? '').trim() ? '\n\n' : ''}${formatPrdDemoReference(demo)}`;
            updTaskDesc.run(desc, t, liveTask.id);
          }
        }
        return;
      }
    }
    const planId = planIds[i];
    if (!planId) return;
    const taskId = uuid();
    // T01875：待办标题跟随实际落库标题（撞名让号后与计划行保持一致，便于反查）
    // 2026-11-17：description 追加关联 FR/AC 原文；priority 由计划 P0/P1 映射到待办。
    insTask.run(
      taskId,
      nextTaskNo(),
      projectId,
      `[PRD] ${target.title}`,
      buildPrdTaskDescription(p, reqByNo, demo),
      prdTaskPriorityOf(p, reqByNo),
      ids.length ? JSON.stringify(ids) : null,
      p.auditOnly || isAuditPlan(p) ? 1 : 0,
      t,
      t,
    );
    linkPlan.run(taskId, t, planId);
    // 2026-11-17：把计划 serial 边镜像成任务级 blocked_by（child 是父子边，不阻塞执行）。
    // 任务列表由此直接显示前置任务；多 Agent/人工乱序取单时也不会抢跑。
    const planDeps = parsePlanDeps((selPlanDeps.get(planId) as { deps: string | null } | undefined)?.deps ?? '');
    for (const dep of planDeps) {
      if (dep.type !== 'serial') continue;
      const blockerTaskId = (selLinkedTask.get(dep.id) as { linked_task_id: string | null } | undefined)?.linked_task_id;
      if (!blockerTaskId || blockerTaskId === taskId) continue;
      if (selBlocker.get(taskId, blockerTaskId)) continue;
      insBlocker.run(uuid(), projectId, taskId, blockerTaskId, t);
      blockers += 1;
    }
    created += 1;
  });
  if (blockers > 0) notifyChange('tasks');
  return created;
}

/**
 * 按 req_no 定位存量需求行——import 与 preview 共用同一实现，
 * 避免两边各写一份「三层回落」的第三层后在口径上分叉。
 *
 * T04009：查重键走 `normalizedReqNoKey`，与计划侧 `splitReqNoRefs` 同一口径。此前按字面
 * `req_no = ?` 精确匹配，存量行若写作 REQ-001 而新导入写 REQ-1（或反之），第三层回落整条
 * 落空——关联被丢进 unlinkedReqNos，反复导入还会再建一行同义需求。这里只改「怎么找到既有行」，
 * 不合并、不改写存量数据；同键多行（历史双写法）按 sort_order、created_at 取首行，与列表顺序一致。
 */
function makeExistingReqLookup(db: ReturnType<typeof getDb>, projectId: string): (n: string) => string | null {
  const byKey = new Map<string, string>();
  const rows = db.prepare(
    'SELECT id, req_no FROM prd_requirements WHERE project_id = ? ORDER BY sort_order, created_at',
  ).all(projectId) as Array<{ id: string; req_no: string }>;
  for (const row of rows) {
    const key = normalizedReqNoKey(row.req_no);
    if (key && !byKey.has(key)) byKey.set(key, row.id);
  }
  return (n: string): string | null => {
    const key = normalizedReqNoKey(n);
    return key ? byKey.get(key) ?? null : null;
  };
}

/** 段内锚点：该里程碑之后、下一里程碑之前最后一个非里程碑行的 sort_order（没有后继则取里程碑自身） */
function reuseMilestoneAnchor(rows: Array<{ kind: string; sort_order: number }>, milestoneSort: number): number {
  let anchor = milestoneSort;
  for (const r of rows) {
    if (r.sort_order <= milestoneSort) continue;
    if (r.kind === 'milestone') break;
    anchor = r.sort_order;
  }
  return anchor;
}

/** 按「批内最近的前置里程碑」把新建行归到 reuse 命中的里程碑段下（与 intervalChildEdges 同一区间口径） */
function groupRowsByReuseMilestone(
  planKinds: PlanKind[],
  planTargets: PrdImportPlanTarget[],
  planIds: Array<string | null>,
  rows: Array<{ id: string; kind: string; sort_order: number }>,
): Map<string, { anchor: number; rows: string[] }> {
  const ownerOf = new Map<number, number>();
  let lastMs = -1;
  planKinds.forEach((k, i) => {
    if (k === 'milestone') { lastMs = i; return; }
    if (planTargets[i] && !planTargets[i].reuseId) ownerOf.set(i, lastMs);
  });
  const groups = new Map<string, { anchor: number; rows: string[] }>();
  for (const [i, owner] of ownerOf) {
    if (owner < 0) continue;
    const reuseId = planTargets[owner]?.reuseId;
    const rid = planIds[i];
    if (!reuseId || !rid) continue;
    const mrow = rows.find((r) => r.id === reuseId);
    if (!mrow) continue;
    const g = groups.get(reuseId) ?? { anchor: reuseMilestoneAnchor(rows, mrow.sort_order), rows: [] };
    g.rows.push(rid);
    groups.set(reuseId, g);
  }
  return groups;
}

/**
 * T02881 RC3 第三刀（裁定 a）：reuse 命中里程碑时，其段内新行不得一律追加表尾——
 * 列表侧 milestoneMeta 按 sort_order 位置切片（PlanPage.tsx），表尾追加会把新明细错挂给
 * 下一个里程碑。把「批内归属里程碑为 reuse 命中行」的新行插到该里程碑现有分段末尾
 * （该里程碑与下一里程碑之间非里程碑行的最大 sort_order），其余行整体后移让位。
 * 只挪 sort_order 不碰 updated_at，T01869 保护的 status/progress 不受影响；
 * rename/new 模式整批按批次序连排，位置切片天然正确，无需此通道。
 */
function repositionReusedMilestoneRows(
  db: ReturnType<typeof getDb>,
  projectId: string,
  planKinds: PlanKind[],
  planTargets: PrdImportPlanTarget[],
  planIds: Array<string | null>,
): void {
  const rows = db.prepare('SELECT id, kind, sort_order FROM plan_tasks WHERE project_id = ? AND archived = 0 ORDER BY sort_order, created_at')
    .all(projectId) as Array<{ id: string; kind: string; sort_order: number }>;
  const groups = groupRowsByReuseMilestone(planKinds, planTargets, planIds, rows);
  // 从最深的锚点往表头方向插：后面的插入只会整体后移更大 sort_order 的行，
  // 不会打乱已插段的相对位置（多 reuse 里程碑场景两段互不越界）
  const updShift = db.prepare('UPDATE plan_tasks SET sort_order = sort_order + ? WHERE project_id = ? AND archived = 0 AND sort_order > ?');
  const updOrder = db.prepare('UPDATE plan_tasks SET sort_order = ? WHERE id = ?');
  const ordered = [...groups.values()].sort((a, b) => b.anchor - a.anchor);
  for (const g of ordered) {
    if (g.rows.length === 0) continue;
    updShift.run(g.rows.length, projectId, g.anchor);
    g.rows.forEach((rid, j) => updOrder.run(g.anchor + 1 + j, rid));
  }
}

/** better-sqlite3 预编译语句（拆分辅助函数时显式标注，避免 any） */
type PlanStatement = Database.Statement;

/**
 * T01875 reuse：只补差异字段与需求关联——
 * 需求关联取「并集」（只增不减；覆盖式写入会让原行手工加的关联消失），
 * 描述/复杂度仅在原值为空时补填；status、progress、起止日期一律不写
 * （T01869 硬约束：重导不得把已有进度打回 0%／未开始）。
 */
function updateReusedPlanRow(
  db: ReturnType<typeof getDb>,
  updReuse: PlanStatement,
  reuseId: string,
  p: PrdImportPlanItem,
  ids: string[],
  t: string,
  demo?: PrdImportDemoRef,
): void {
  const cur = db.prepare('SELECT description, complexity, req_ids FROM plan_tasks WHERE id = ? AND archived = 0')
    .get(reuseId) as { description: string | null; complexity: number | null; req_ids: string | null } | undefined;
  if (!cur) return;
  let description = (cur.description ?? '').trim() ? cur.description : (p.description ?? '');
  // T06417：复用既有计划时若尚未带 Demo 引用则补写（仅追加，不覆盖用户已有描述）
  if (demo && !(description ?? '').includes('HTML Demo 参考：')) {
    description = `${(description ?? '').trim()}${(description ?? '').trim() ? '\n\n' : ''}${formatPrdDemoReference(demo)}`;
  }
  const complexity = cur.complexity ?? (p.complexity ?? null);
  const curReqIds = parseLinkIds(cur.req_ids);
  const added = ids.filter((x) => !curReqIds.includes(x));
  updReuse.run(description ?? '', complexity, added.length > 0 ? JSON.stringify([...curReqIds, ...added]) : null, t, reuseId);
}

/** 计划行需求关联回写所需的上下文（T00709 / T00712 / T01995 的计数集合一并带入） */
interface ImportPlanLinkCtx {
  t: string;
  planItems: PrdImportPlanItem[];
  planTargets: PrdImportPlanTarget[];
  planIds: Array<string | null>;
  findReqId: (n: string) => string | null;
  unlinkedReqNos: Set<string>;
  linkedReqIds: Set<string>;
  demo?: PrdImportDemoRef;
}

/**
 * T00709（D-1 修复）：按 createBatch 返回的 id（与 planItems 同一下标序，两侧 title 过滤口径一致）回写 req_ids，
 * 废弃按标题 find 匹配——同名计划会命中同一行导致关联互相覆盖丢失。
 * T00712（D-5）：引用了不存在的需求编号 → 记入 unlinkedReqNos 供调用方提示。
 */
function writeBackImportPlanLinks(db: ReturnType<typeof getDb>, ctx: ImportPlanLinkCtx): void {
  const { t, planItems, planTargets, planIds, findReqId, unlinkedReqNos, linkedReqIds, demo } = ctx;
  const updPlan = db.prepare('UPDATE plan_tasks SET req_ids = ?, updated_at = ? WHERE id = ?');
  const updReuse = db.prepare(
    `UPDATE plan_tasks SET description = ?, complexity = ?, req_ids = COALESCE(?, req_ids), updated_at = ?
     WHERE id = ? AND archived = 0`,
  );
  planTargets.forEach((target, i) => {
    const p = planItems[i];
    if (!p) return;
    const rawNos = p.reqNos ?? [];
    for (const n of rawNos) if (!findReqId(n)) unlinkedReqNos.add(n);
    const ids = [...new Set(rawNos.map((n) => findReqId(n)).filter((x): x is string => !!x))];
    for (const rid of ids) linkedReqIds.add(rid); // T01995：零关联清点用
    if (target.reuseId) {
      updateReusedPlanRow(db, updReuse, target.reuseId, p, ids, t, demo);
      return;
    }
    const planId = planIds[i];
    if (planId && ids.length > 0) updPlan.run(JSON.stringify(ids), t, planId);
  });
}

/** createBatch 的入参条目（T00561 各行独立日期 / T01688 可带 depsOn） */
interface PlanBatchItem {
  title: string;
  description?: string;
  startDate?: string;
  durationDays?: number;
  assignee?: string;
  status?: PlanStatus;
  kind?: PlanKind;
  complexity?: number;
  depsOn?: string[];
  reqNos?: string[];
  /** T09173：审计/覆盖核对类计划标记 */
  auditOnly?: boolean;
}

/** 批量落库的共享上下文（语句与查找器都在事务里建一次） */
interface BatchInsertCtx {
  projectId: string;
  t: string;
  cal: WorkdayCal;
  maxOrder: number;
  clean: PlanBatchItem[];
  targets: PrdImportPlanTarget[] | null;
  kindOf: (it: PlanBatchItem) => PlanKind;
  ids: string[];
  warnings: string[];
  ins: PlanStatement;
  updReqIds: PlanStatement;
  updReuse: PlanStatement;
  reqIdOf: (n: string) => string | null;
}

/**
 * T01868 防重入：同一份计划拆解经 AI 通道重复落库会留下并排两套计划（四期 E 系列 / [PRD] M 系列事故）。
 * dupPolicy=block（AI 通道默认）时同名占比过高直接拒写；warn（页面/PRD 导入）只提示不落库行为变更，沿用 T01869 口径。
 */
function warnDuplicateTitles(
  db: ReturnType<typeof getDb>,
  projectId: string,
  clean: PlanBatchItem[],
  opts: { dupPolicy?: 'warn' | 'block' },
  warnings: string[],
): void {
  const titles = new Set(clean.map((it) => it.title.trim()));
  const countSame = db.prepare('SELECT COUNT(*) AS n FROM plan_tasks WHERE project_id = ? AND title = ? AND archived = 0');
  const dups: string[] = [];
  for (const title of titles) {
    if ((countSame.get(projectId, title) as { n: number }).n > 0) dups.push(title);
  }
  if (dups.length === 0) return;
  warnings.push(`本批 ${dups.length}/${titles.size} 个标题与该项目已有计划同名（示例：${dups.slice(0, 3).join('、')}）`);
  if (opts.dupPolicy === 'block' && dups.length >= 3 && dups.length / titles.size >= 0.6) {
    throw new Error(`防重入拦截：本批 ${dups.length}/${titles.size} 个标题与项目已有计划同名，判定为同一份拆解重复落库（示例：${dups.slice(0, 5).join('、')}）。确属新增条目请显式传 allowDuplicates`);
  }
}

/** reuse 命中：不新建，只补差异字段（描述/复杂度仅在原值为空时补填；需求关联取并集；status/progress/日期不动） */
function applyReuseBatchRow(
  db: ReturnType<typeof getDb>,
  ctx: BatchInsertCtx,
  reuseId: string,
  it: PlanBatchItem,
): void {
  const cur = db.prepare('SELECT description, complexity, req_ids FROM plan_tasks WHERE id = ? AND archived = 0')
    .get(reuseId) as { description: string | null; complexity: number | null; req_ids: string | null } | undefined;
  if (!cur) return;
  const description = (cur.description ?? '').trim() ? cur.description : (it.description ?? '');
  const complexity = cur.complexity ?? (it.complexity ?? null);
  const curReqIds = parseLinkIds(cur.req_ids);
  const idsHit = (it.reqNos ?? []).map(ctx.reqIdOf).filter((x): x is string => !!x);
  const added = idsHit.filter((x) => !curReqIds.includes(x));
  ctx.updReuse.run(description ?? '', complexity, added.length > 0 ? JSON.stringify([...curReqIds, ...added]) : null, ctx.t, reuseId);
}

/** 单条新建行：算工期/日期/状态后落库并写需求关联；返回是否带上了需求关联 */
function insertNewBatchRow(ctx: BatchInsertCtx, it: PlanBatchItem, i: number): boolean {
  const duration = Math.max(1, Math.floor(Number(it.durationDays) || 1));
  const status = PLAN_STATUSES.has(it.status as PlanStatus) ? (it.status as PlanStatus) : 'todo';
  // T01001：kind 仅接受里程碑/普通/日常三类，非法值兜底为 normal（不破坏其它批量创建调用）
  const kind = ctx.kindOf(it);
  // T00561：各行日期独立——开始日用自己的（空则今天），end 按工作日计算
  const start = it.startDate && DATE_RE.test(it.startDate) ? it.startDate : fmt(new Date());
  const end = calcEndDate(start, duration, ctx.cal);
  const id = uuid();
  ctx.ids.push(id);
  // T02122：createBatch 复杂度钳位（此前直写 it.complexity ?? null，外部 Agent/Excel 可把 0/7/3.5 原样落库）
  ctx.ins.run(id, ctx.projectId, (ctx.targets ? ctx.targets[i].title : it.title).trim(), it.description ?? '', start, end, duration, status, it.assignee ?? '', ctx.maxOrder + 1 + i, kind, clampComplexity(it.complexity), it.auditOnly ? 1 : 0, ctx.t, ctx.t);
  // 需求关联：编号引用不到的进 unlinked 提示；新建行最终零关联计入回执「未关联」数
  const rawNos = (it.reqNos ?? []).filter((n) => n?.trim());
  const linked = rawNos.map(ctx.reqIdOf).filter((x): x is string => !!x);
  for (const n of rawNos) if (!ctx.reqIdOf(n)) ctx.warnings.push(`条目「${it.title}」引用的需求编号「${n}」未找到（未关联）`);
  if (linked.length > 0) ctx.updReqIds.run(JSON.stringify(linked), ctx.t, id);
  return linked.length > 0;
}

/** 批量插行（事务内）：reuse 命中走补写，其余新建；返回三类回执计数 */
function insertBatchRows(db: ReturnType<typeof getDb>, ctx: BatchInsertCtx): { inserted: number; reused: number; unlinked: number } {
  let inserted = 0;
  let reused = 0;
  let unlinked = 0;
  ctx.clean.forEach((it, i) => {
    const reuseId = ctx.targets?.[i]?.reuseId;
    if (reuseId) {
      applyReuseBatchRow(db, ctx, reuseId, it);
      reused += 1;
      ctx.ids.push(reuseId);
      return;
    }
    const linked = insertNewBatchRow(ctx, it, i);
    inserted += 1;
    if (!linked) unlinked += 1;
  });
  return { inserted, reused, unlinked };
}

/**
 * T01688 项 1：依赖解析与落库（在建行之后：需要全部 id 与标题才能互引）。
 *  - 引用目标为里程碑（kind=milestone）→ type='child'（归属，里程碑按子任务包络收口）；
 *  - 其余 → type='serial'（串行前置，触发排期联动）。
 * 无法解析的引用不静默丢弃：以 warnings 返回，供上层提示「依赖待补」。
 */
function linkBatchDeps(
  db: ReturnType<typeof getDb>,
  ctx: {
    projectId: string;
    clean: PlanBatchItem[];
    ids: string[];
    targets: PrdImportPlanTarget[] | null;
    warnings: string[];
    update: (id: string, patch: { deps: string }) => unknown;
  },
): void {
  const titleToId = new Map<string, string>();
  // T03160：reuse 让号后的实际落库标题也可被引用（同批内 depsOn 用基准标题寻址同样命中）
  ctx.clean.forEach((it, i) => {
    titleToId.set(it.title.trim(), ctx.ids[i]);
    const tt = ctx.targets?.[i]?.title?.trim();
    if (tt) titleToId.set(tt, ctx.ids[i]);
  });
  const rowOf = (id: string) => db.prepare('SELECT kind, title FROM plan_tasks WHERE id = ?').get(id) as { kind: string; title: string } | undefined;
  ctx.clean.forEach((it, i) => {
    const id = ctx.ids[i];
    if (!id || !it.depsOn?.length) return;
    const parsed: Array<{ id: string; type: string }> = [];
    for (const dep of it.depsOn) {
      const key = dep.trim();
      if (!key) continue;
      let target = titleToId.get(key);
      if (!target) {
        const row = db.prepare('SELECT id FROM plan_tasks WHERE project_id = ? AND title = ? AND archived = 0').get(ctx.projectId, key) as { id: string } | undefined;
        target = row?.id;
      }
      if (!target) { ctx.warnings.push(`条目「${it.title}」的依赖「${key}」未解析到（依赖待补）`); continue; }
      // 2026-11-17：里程碑→里程碑的依赖是串行（不是父子）；只有普通任务挂到里程碑才是 child。
      // 旧实现一律按目标 kind 判 child，导致 M2 依赖 M1 被写成 M1 的子项，里程碑工期/排期被放大。
      const targetKind = rowOf(target)?.kind;
      const currentKind = ctx.clean[i]?.kind;
      const depType = targetKind === 'milestone' && currentKind !== 'milestone' ? 'child' : 'serial';
      parsed.push({ id: target, type: depType });
    }
    if (parsed.length > 0) ctx.update(id, { deps: JSON.stringify(parsed) });
  });
}

/** 原文可追溯需求（编号使用原文写法，不把 FR/AC 改写成 REQ-###）。 */
export type PrdSourceRequirement = {
  reqNo: string;
  title: string;
  content: string;
  sourceRef: string;
  priority: string;
  type: string;
};

/** T09174：需求编号统一正则源——支持 [EX-01] 括号写法与 EX01 无连字符前置项，覆盖 FR/NFR/AC/UX/UI/EX/R。 */
const PRD_ID_CORE = '(?:(?:UX|UI|NFR|FR|AC|EX)[-_]?[A-Za-z0-9][A-Za-z0-9._-]*|R[-_][A-Za-z0-9][A-Za-z0-9._-]*)';
const PRD_ID_SRC = `\\[?${PRD_ID_CORE}\\]?`;
const PRD_ID_LINE_RE = new RegExp(`^${PRD_ID_SRC}$`, 'i');

/** T09174：旧格式 PRD 缺优先级列时的可配置默认值（MTASK_PRD_DEFAULT_PRIORITY，缺省 p1）。 */
export function prdDefaultPriority(): string {
  const raw = (process.env.MTASK_PRD_DEFAULT_PRIORITY ?? process.env.MTask_PRD_DEFAULT_PRIORITY ?? '').trim().toLowerCase();
  return /^p[0-3]$/.test(raw) ? raw : 'p1';
}

/** T09174：从标题/单元格/文本中识别优先级（P0~P3 或 高/中/低），识别不到返回 undefined。 */
export function extractPrdPriorityFromText(text: string | undefined | null): string | undefined {
  const raw = (text ?? '').trim();
  if (!raw) return undefined;
  const m = /(?:^|[^A-Za-z0-9])P\s*([0-3])(?![0-9])/i.exec(raw) ?? /[（(]\s*P([0-3])\s*[)）]/i.exec(raw);
  if (m) return `p${m[1]}`;
  if (/^(?:高|高优|高优先|紧急|关键|最高)$/.test(raw)) return 'p0';
  if (/^(?:中|中优|中优先|普通)$/.test(raw)) return 'p1';
  if (/^(?:低|低优|低优先)$/.test(raw)) return 'p2';
  return undefined;
}

/** T09174：编号归一——去空白与 [ ] 括号，保留原文大小写。 */
function normalizePrdId(raw: string): string {
  return (raw ?? '').replaceAll(/\s+/g, '').replace(/^\[+/, '').replace(/\]+$/, '').trim();
}

/** Markdown 表格单元格清洗：去粗体/行内代码/转义竖线，保留原文可读文本。 */
function cleanPrdCell(raw: string): string {
  return raw
    .replaceAll('\\|', '|')
    .replaceAll('**', '')
    .replaceAll('`', '')
    .replaceAll(/<br\s*\/?>/gi, '；')
    .replaceAll(/\s+/g, ' ')
    .trim();
}

/** 拆 Markdown 表格行；未转义的 `|` 才是分隔符。 */
function splitPrdTableRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return body.split(/(?<!\\)\|/).map(cleanPrdCell);
}

/** 从 Markdown 章节标题取定位号；`### 4.1` 优先于 `## 4`。 */
function prdSectionOfHeading(line: string): string {
  const h = /^\s*(##|###)\s+(\d+(?:\.\d+)*)\s*/.exec(line);
  if (!h) return '';
  return `§${h[2]}`;
}

/**
 * 2026-11-27 P0：从 PRD 原文确定性提取 FR/NFR/AC/EX 条目。
 *
 * 背景：模型会把原文 `FR-MAP-01` 改写成 `REQ-001`，或只写少数 FR 让 AC 占满 65 条上限；
 * 旧实现只认 `#### FR-1.1` 标题和 `AC-数字` 表格，`§4.1` 的 58 条 FR 表与 `AC-13b` 全部丢失。
 * 本函数同时扫描 Markdown 表格首列与 `####/### FR-*` 标题，编号保留原文大小写与后缀，
 * 作为需求矩阵的权威行；模型输出只做内容补全与语义补挂，不再决定原文编号。
 */
export function extractPrdSourceRequirementsDetailed(docText: string): { requirements: PrdSourceRequirement[]; warnings: string[] } {
  const out: PrdSourceRequirement[] = [];
  const warnings: string[] = [];
  const defaultPriority = prdDefaultPriority();
  const byKey = new Map<string, PrdSourceRequirement>();
  const add = (row: PrdSourceRequirement): void => {
    const key = normalizedReqNoKey(row.reqNo);
    if (!key) return;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, row);
      out.push(row);
      return;
    }
    // 同号重复（目录/汇总表/详细表）保留信息更完整的一条，但编号与原文标题以首见为准。
    if ((row.content?.length ?? 0) > (prev.content?.length ?? 0)) prev.content = row.content;
    if (!prev.sourceRef && row.sourceRef) prev.sourceRef = row.sourceRef;
  };
  // 2026-11-28 P0：标题定义优先于表格引用。原实现先扫表格，导致 §18.1「RN → FR」
  // 路线图里的 `| FR-17 | v2.1 基础 |` 被当成 FR-17 的标题；且 Windows CRLF 下
  // `(.*)$` 无法越过行尾 `\r`，`### FR-01` 整段标题全部漏读（AirMirror v1.2 实测 20 FR 只剩 7 条）。
  // 现在先按标题建行（权威标题/正文），再用表格补 AC 与缺失编号；表格引用不得改标题。
  let section = '';
  let inFence = false;
  let pending: PrdSourceRequirement | null = null;
  const flush = (): void => {
    if (pending) add(pending);
    pending = null;
  };
  for (const line of docText.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const sec = prdSectionOfHeading(line);
    if (sec) section = sec;
    // 2026-12-04：编号族扩到 UX/UI。MorningBrief Android PRD 用 UX-01~UX-12 / UI-01~UI-06 + NFR-01，
    // 旧口径（FR|NFR|EX）只认出 1 条 NFR，26 条需求里 25 条从未被追溯校验。
    // 2026-12-23：兼容「### 6.1 FR-01 标题」这类带章节号的编号标题——T09225 PRD 的 5 条 FR 全部长这样，
    // 旧正则要求编号紧跟 ###，5 条 FR 整段漏提（矩阵只剩 §10 的 34 条 AC，模型引用的 FR 编号被当不存在）。
    const head = new RegExp(`^\\s*#{3,4}\\s+(?:§?\\d+(?:\\.\\d+)*\\s+)?(${PRD_ID_SRC})\\s*(.*)$`, 'i').exec(line);
    if (head) {
      flush();
      const rawId = normalizePrdId(head[1]);
      const title = cleanPrdCell(head[2]).replaceAll(/[（(]\s*P[0-3]\s*[)）]/ig, '').trim();
      pending = {
        reqNo: rawId,
        title: title || rawId,
        content: '',
        sourceRef: sec || section || '§4',
        priority: extractPrdPriorityFromText(head[2]) ?? defaultPriority,
        type: (/^(UX|UI|NFR|FR|EX)/i.exec(rawId)?.[1] ?? 'FR').toUpperCase(),
      };
      continue;
    }
    if (pending && /^\s*#{1,4}\s/.test(line)) { flush(); continue; }
    // 2026-12-05：PRD 常用「**R-COM-01 标题**：正文」的加粗段落定义需求（猛剧 MengJu 全文 70 条）。
    // 旧口径只认标题/表格/列表项，R-* 族整份漏提，矩阵被模型改写成 FR-* 且原文追溯为 0。
    const paraIdOnly = new RegExp(`^\\s*\\*\\*(${PRD_ID_SRC})\\*\\*\\s+([^*]+?)[：:]\\s*(.*)$`, 'i').exec(line);
    // 2026-12-06：兼容「**R-COM-01 标题**：正文」——编号和标题都在同一对粗体里。
    // 上一版只支持「**R-COM-01** 标题：正文」，与注释和实际 PRD 写法不一致。
    const paraWholeBold = new RegExp(`^\\s*\\*\\*(${PRD_ID_SRC})\\s+([^*]+?)\\*\\*\\s*[：:]\\s*(.*)$`, 'i').exec(line);
    const para = paraWholeBold ?? paraIdOnly;
    if (para) {
      flush();
      const rawId = normalizePrdId(para[1]);
      const title = cleanPrdCell(para[2]).replaceAll(/[（(]\s*P[0-3]\s*[)）]/ig, '').trim();
      add({
        reqNo: rawId,
        title: title || rawId,
        content: line.trim().slice(0, 1000),
        sourceRef: sec || section || '§4',
        priority: extractPrdPriorityFromText(para[2]) ?? defaultPriority,
        type: (/^(UX|UI|NFR|FR|EX|AC)/i.exec(rawId)?.[1] ?? 'FR').toUpperCase(),
      });
      continue;
    }
    // 2026-12-04：列表项里的加粗编号也是需求定义（`- **UX-12a 本机状态（本期，P1）**：…`）。
    // 标题/表格都抓不到这类拆分条目，UX-12a/12b 会在追溯校验里静默漏掉。
    const bulletTitleBold = new RegExp(`^\\s*[-*]\\s+\\*\\*(${PRD_ID_SRC})\\s+([^*]+?)\\*\\*\\s*[：:]`, 'i').exec(line);
    const bulletIdOnly = new RegExp(`^\\s*[-*]\\s+\\*\\*(${PRD_ID_SRC})\\*\\*\\s+([^*]+?)[：:]`, 'i').exec(line);
    const bullet = bulletTitleBold ?? bulletIdOnly;
    if (bullet) {
      const rawId = normalizePrdId(bullet[1]);
      const title = cleanPrdCell(bullet[2]).replaceAll(/[（(]\s*P[0-3]\s*[)）]/ig, '').trim();
      add({
        reqNo: rawId,
        title: title || rawId,
        content: line.trim().slice(0, 1000),
        sourceRef: sec || section || '§4',
        priority: extractPrdPriorityFromText(bullet[2]) ?? defaultPriority,
        type: (/^(UX|UI|NFR|FR|EX|AC)/i.exec(rawId)?.[1] ?? 'FR').toUpperCase(),
      });
      continue;
    }
    if (pending && line.trim()) {
      pending.content = `${pending.content}${pending.content ? '\n' : ''}${line.replaceAll(/^[-*]\s*/gm, '').trim()}`.slice(0, 1000);
    }
  }
  flush();
  // 表格补齐：AC 主要只在验收表里；FR 标题已在上一轮建立，同名表格只做正文增益。
  // T09174：按表头识别「编号 / 标题 / 优先级」列；缺优先级列给 warning + 可配置默认值，不再静默全 p1。
  section = '';
  inFence = false;
  const tableLines = docText.split(/\r?\n/);
  const isSeparatorRow = (cells: string[]): boolean =>
    cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.replaceAll(/\s+/g, '')));
  let header: string[] | null = null;
  const warnedMissingPriority = new Set<string>();
  for (let li = 0; li < tableLines.length; li += 1) {
    const line = tableLines[li];
    if (/^\s*```/.test(line)) { inFence = !inFence; header = null; continue; }
    if (inFence) continue;
    const sec = prdSectionOfHeading(line);
    if (sec) section = sec;
    if (!line.trim().startsWith('|')) { header = null; continue; }
    const cells = splitPrdTableRow(line);
    if (isSeparatorRow(cells)) continue;
    const nextLine = tableLines[li + 1] ?? '';
    const nextIsSeparator = nextLine.trim().startsWith('|') && isSeparatorRow(splitPrdTableRow(nextLine));
    if (!header && nextIsSeparator) { header = cells; continue; }
    const idHeaderIdx = header ? header.findIndex((c) => /^(?:编号|需求编号|编号\s*ID|ID|ID\s*编号|Req\s*ID|需求\s*ID)$/i.test(c.trim())) : -1;
    // 2026-12-23：AC 验收表常见列「编号 | 关联 | 前置/操作 | 期望结果」——「关联」只是 FR 编号引用列，
    // 不能当标题（旧兜底取 idIdx+1，把 34 条 AC 的 title 全抽成「FR-01/FR-04」：同题误报 6 组、
    // 阻断提示里《FR-04》不可读、语义匹配分恒 0）。先排除引用列，再决定标题列。
    const linkColRe = /^(?:关联|关联需求|关联编号|关联需求编号|对应需求|对应编号|对应关系|所属需求|覆盖需求|来源需求|所属模块)$/;
    const titleHeaderIdx = header ? header.findIndex((c, i) => i !== idHeaderIdx && !linkColRe.test(c.trim()) && /(?:标题|需求描述|需求内容|需求名称|需求|描述|名称|title|description)/i.test(c)) : -1;
    const priorityHeaderIdx = header ? header.findIndex((c) => /(?:优先级|priority|级别)/i.test(c)) : -1;
    let idIdx = -1;
    if (idHeaderIdx >= 0 && PRD_ID_LINE_RE.test(cells[idHeaderIdx] ?? '')) idIdx = idHeaderIdx;
    if (idIdx < 0) idIdx = cells.findIndex((c) => PRD_ID_LINE_RE.test(c));
    if (idIdx < 0) continue;
    const rawId = normalizePrdId(cells[idIdx]);
    const opColIdx = header ? header.findIndex((c) => /(?:前置|操作|步骤|场景|输入|触发|动作)/.test(c)) : -1;
    const expectColIdx = header ? header.findIndex((c) => /(?:期望|预期|结果|输出|判定)/.test(c)) : -1;
    let titleIdx = -1;
    if (titleHeaderIdx >= 0 && titleHeaderIdx !== idIdx) titleIdx = titleHeaderIdx;
    else {
      const nextIdx = idIdx + 1;
      const nextHeader = (header?.[nextIdx] ?? '').trim();
      if (nextIdx < cells.length && !(nextHeader && linkColRe.test(nextHeader))) titleIdx = nextIdx;
    }
    let title = '';
    if (titleIdx >= 0) {
      title = cells[titleIdx] ?? '';
    } else {
      // 无独立标题列：用「操作/期望」两列拼出可读标题（如 AC-11 →「…写 result …→ 判定缺失并被拒」）。
      const parts: string[] = [];
      const picked = new Set<number>([idIdx]);
      for (const idx of [opColIdx, expectColIdx]) {
        if (idx < 0 || picked.has(idx) || !(cells[idx] ?? '').trim()) continue;
        if (header && linkColRe.test((header[idx] ?? '').trim())) continue;
        parts.push(cells[idx]);
        picked.add(idx);
      }
      if (parts.length === 0) {
        for (let i = 0; i < cells.length && parts.length < 2; i += 1) {
          if (i === idIdx || !(cells[i] ?? '').trim()) continue;
          if (header && linkColRe.test((header[i] ?? '').trim())) continue;
          if (/^P[0-3]$/i.test(cells[i])) continue;
          parts.push(cells[i]);
        }
      }
      title = parts.join(' → ');
    }
    title = title.length > 60 ? `${title.slice(0, 60)}…` : title;
    if (!title.trim()) continue;
    // 跳过路线图/引用表：首列 RN-* 或标题是版本号（v2.1 / v2.2 全量）时，不是需求定义行。
    if (idIdx > 0 && (/^RN[-_/]/i.test(cells[0] ?? '') || /^v\d+(?:\.\d+)*/i.test(title))) continue;
    const type = (/^(UX|UI|NFR|FR|AC|EX)/i.exec(rawId)?.[1] ?? (/^R[-_]/i.test(rawId) ? 'FR' : '')).toUpperCase();
    let priority: string | undefined;
    let priorityCellIdx = -1;
    if (priorityHeaderIdx >= 0 && priorityHeaderIdx !== idIdx) {
      priorityCellIdx = priorityHeaderIdx;
      const rawPriority = cells[priorityHeaderIdx] ?? '';
      priority = extractPrdPriorityFromText(rawPriority);
      if (!priority) {
        warnings.push(`${section || '§4'} 需求 ${rawId} 的优先级值「${rawPriority || '空'}」无法识别，已按默认优先级 ${defaultPriority} 处理`);
      }
    } else {
      priorityCellIdx = cells.findIndex((c, i) => i !== idIdx && i !== titleIdx && /^P[0-3]$/i.test(c));
      priority = priorityCellIdx >= 0 ? cells[priorityCellIdx].toLowerCase() : undefined;
      if (!priority) {
        const tableKey = `${section || '§4'}|${(header ?? []).join('|')}`;
        if (!warnedMissingPriority.has(tableKey)) {
          warnedMissingPriority.add(tableKey);
          warnings.push(`${section || '§4'} 表格缺少「优先级」列，已按默认优先级 ${defaultPriority} 处理——建议在 PRD 模板中补充「优先级」列`);
        }
      }
    }
    const contentParts = cells.filter((c, i) => i !== idIdx && i !== titleIdx && i !== priorityCellIdx
      && !/^P[0-3]$/i.test(c) && !/^(?:高|中|低|紧急|关键|普通)$/.test(c));
    const content = [title, ...contentParts].filter(Boolean).join('；');
    add({
      reqNo: rawId,
      title,
      content,
      sourceRef: section || '§4',
      priority: priority ?? defaultPriority,
      type,
    });
  }
  return { requirements: out, warnings };
}

/** 兼容旧调用：只返回需求清单（告警走 extractPrdSourceRequirementsDetailed / finalize parseWarnings）。 */
function extractPrdSourceRequirements(docText: string): PrdSourceRequirement[] {
  return extractPrdSourceRequirementsDetailed(docText).requirements;
}

/** 从模型需求中识别「原文没有、解析器自造」的通用编号。 */
function isSyntheticPrdReqNo(reqNo: string): boolean {
  return /^REQ[-_:：]?\d+$/i.test((reqNo ?? '').trim());
}

/** 2026-11-27 P1：计划里的 AC-13B 与库内 AC-13b 是同一编号，查找时按归一键兜底。 */
function findPrdReqId(map: ReadonlyMap<string, string>, raw: string): string | null {
  const key = (raw ?? '').trim();
  if (!key) return null;
  const direct = map.get(key);
  if (direct) return direct;
  const norm = normalizedReqNoKey(key);
  if (!norm) return null;
  for (const [k, v] of map) {
    if (normalizedReqNoKey(k) === norm) return v;
  }
  return null;
}

/** 在原文需求里按标题/章节找同一条（用于把模型自造的 REQ-001 回挂到真实 FR/AC）。 */
function findPrdSourceMatch(
  model: PrdParsePart['requirements'][number],
  source: PrdSourceRequirement[],
): { row: PrdSourceRequirement; score: number } | null {
  const modelGrams = titleBigrams(model.title ?? '');
  let best: PrdSourceRequirement | undefined;
  let bestScore = 0;
  for (const row of source) {
    const score = gramOverlap(modelGrams, titleBigrams(row.title));
    if (score > bestScore) { best = row; bestScore = score; }
  }
  if (best && bestScore >= 0.35) return { row: best, score: bestScore };
  const ref = usableSourceSection(model.sourceRef);
  if (ref) {
    const sameSection = source.filter((row) => usableSourceSection(row.sourceRef) === ref);
    if (sameSection.length === 1) return { row: sameSection[0], score: 0.3 };
  }
  return null;
}

/**
 * 2026-11-27 P0：原文需求为权威，模型需求做合并/回挂。
 *  - 同号：原文标题/编号/章节优先，模型只补更长正文；
 *  - 自造 `REQ-###`：按标题相似度回挂到原文 FR/AC，计划里的 REQ 引用随后重映射；
 *  - 原文有同类编号却对不上的 AC：视为模型重复/臆造行，丢弃；
 *  - 原文完全没有编号时才保留模型 REQ（保持旧 PRD 兼容）。
 */
function reconcilePrdRequirements(
  requirements: PrdParsePart['requirements'],
  docText: string,
): { requirements: PrdParsePart['requirements']; remap: Map<string, string>; sourceCount: number; dropped: number } {
  const source = extractPrdSourceRequirements(docText);
  const remap = new Map<string, string>();
  if (source.length === 0) {
    for (const r of requirements) remap.set(normalizedReqNoKey(r.reqNo ?? ''), r.reqNo ?? '');
    return { requirements, remap, sourceCount: 0, dropped: 0 };
  }
  const sourceByKey = new Map(source.map((r) => [normalizedReqNoKey(r.reqNo), r]));
  // 只有族内唯一的编号才可做 R-/FR- 别名回挂。若原文同时存在 R-COM-01 和 FR-COM-01
  // 两条需求，族键会碰撞；此时任何别名都不该猜其中一条，交给精确编号/标题匹配。
  const familyBuckets = new Map<string, PrdSourceRequirement[]>();
  for (const r of source) {
    const family = prdReqFamilyKey(r.reqNo);
    if (!family) continue;
    const bucket = familyBuckets.get(family);
    if (bucket) bucket.push(r); else familyBuckets.set(family, [r]);
  }
  const sourceByFamily = new Map<string, PrdSourceRequirement>();
  for (const [family, rows] of familyBuckets) {
    if (rows.length === 1) sourceByFamily.set(family, rows[0]);
  }
  const final: PrdParsePart['requirements'] = source.map((r) => ({ ...r }));
  const finalByKey = new Map(final.map((r) => [normalizedReqNoKey(r.reqNo), r]));
  let dropped = 0;
  for (const r of requirements) {
    const key = normalizedReqNoKey(r.reqNo ?? '');
    if (!key) continue;
    const exact = sourceByKey.get(key);
    if (exact) {
      const target = finalByKey.get(key);
      if (!target) continue;
      if ((r.content?.length ?? 0) > (target.content?.length ?? 0)) target.content = r.content;
      if (r.acceptanceRefs?.length) target.acceptanceRefs = r.acceptanceRefs;
      // R-* 段落本身不带优先级时原文默认 P1；模型读出的 P0/P1 更可信，保留它。
      if (/^p[0-3]$/i.test(r.priority ?? '') && (target.priority ?? '').toLowerCase() === 'p1') target.priority = r.priority.toLowerCase();
      remap.set(key, target.reqNo);
      continue;
    }
    // 2026-12-05：原文用 R-域-序号、模型改写成 FR-域-序号时回挂原文编号，避免两套编号并存。
    const family = prdReqFamilyKey(r.reqNo ?? '');
    const familyHit = family ? sourceByFamily.get(family) : undefined;
    if (familyHit) {
      const target = finalByKey.get(normalizedReqNoKey(familyHit.reqNo));
      if (target) {
        if ((r.content?.length ?? 0) > (target.content?.length ?? 0)) target.content = r.content;
        if (r.acceptanceRefs?.length) target.acceptanceRefs = r.acceptanceRefs;
        if (/^p[0-3]$/i.test(r.priority ?? '') && (target.priority ?? '').toLowerCase() === 'p1') target.priority = r.priority.toLowerCase();
        remap.set(key, target.reqNo);
        continue;
      }
    }
    const match = (isSyntheticPrdReqNo(r.reqNo ?? '') || /^AC[-_:：]/.test(r.reqNo ?? ''))
      ? findPrdSourceMatch(r, source)
      : null;
    if (match) {
      if ((r.content?.length ?? 0) > (match.row.content?.length ?? 0)) match.row.content = r.content;
      remap.set(key, match.row.reqNo);
      continue;
    }
    // 原文已有编号体系时，不再把模型自造的通用 REQ 或对不上的 AC 放进矩阵。
    if (isSyntheticPrdReqNo(r.reqNo ?? '') || /^AC[-_:：]/.test(r.reqNo ?? '')) {
      dropped += 1;
      continue;
    }
    if (!finalByKey.has(key)) {
      const row = { ...r, reqNo: r.reqNo ?? '' };
      final.push(row);
      finalByKey.set(key, row);
      remap.set(key, row.reqNo);
    }
  }
  return { requirements: final, remap, sourceCount: source.length, dropped };
}

/** 把计划 reqNos/acceptanceRefs 与描述里的模型编号换成原文编号。 */
function remapPrdPlanRefs(drafts: PrdPlanDraft[], remap: Map<string, string>): void {
  if (remap.size === 0) return;
  const rewriteText = (text: string): string => {
    if (!text) return text;
    return text.replaceAll(/(?:UX|UI|REQ|NFR|FR|EX|AC|R(?=[-_]))[-_:：]?[A-Za-z0-9][A-Za-z0-9._-]*/g, (raw) => {
      const hit = remap.get(normalizedReqNoKey(raw));
      return hit || raw;
    });
  };
  for (const p of drafts) {
    if (p.reqNos?.length) p.reqNos = [...new Set(p.reqNos.map((x) => remap.get(normalizedReqNoKey(x)) || x).filter(Boolean))];
    if (p.acceptanceRefs?.length) p.acceptanceRefs = [...new Set(p.acceptanceRefs.map((x) => remap.get(normalizedReqNoKey(x)) || x).filter(Boolean))];
    if (p.description) p.description = rewriteText(p.description);
  }
}

/**
 * 2026-11-29 P0：计划引用必须落在最终需求矩阵。
 *
 * 模型可能先生成 AC-01…AC-06，但原文只有 NFR 表、没有 AC 编号；reconcilePrdRequirements
 * 会把这类「原文没有的 AC」从矩阵中丢弃，却不会同步清理计划里的 acceptanceRefs/reqNos，
 * 于是前端质量门和服务端导入门都报「计划引用了矩阵中不存在的需求编号」并阻断。
 * 解析收口时按最终 reqKeys 清理；只处理真正丢失引用的计划，合法 AC 保持原样。
 */
function pruneUnmappedPrdPlanRefs(
  requirements: PrdParsePart['requirements'],
  drafts: PrdPlanDraft[],
): number {
  const reqKeys = new Set(
    requirements.map((r) => normalizedReqNoKey(r.reqNo ?? '')).filter(Boolean),
  );
  if (reqKeys.size === 0) return 0;
  let removed = 0;
  for (const p of drafts) {
    const before = prdPlanReqKeys(p);
    const keep = (refs: string[] | undefined): string[] => {
      if (!refs?.length) return [];
      const kept: string[] = [];
      for (const raw of refs) {
        const key = normalizedReqNoKey(raw);
        if (key && reqKeys.has(key)) kept.push(key);
        else removed += 1;
      }
      return [...new Set(kept)];
    };
    p.reqNos = keep(p.reqNos);
    const keptAc = keep(p.acceptanceRefs);
    p.acceptanceRefs = keptAc.length > 0 ? keptAc : undefined;
    const after = new Set(prdPlanReqKeys(p));
    if (!before.some((key) => !after.has(key))) continue;
    if (p.description) {
      p.description = prunePrdPlanDescriptionRefs(p.description, reqKeys)
        .replaceAll(/\s*验收项[:：]\s*[。；;]\s*/g, '')
        .trim();
    }
    if (p.deliverable) p.deliverable = prunePrdPlanDescriptionRefs(p.deliverable, reqKeys);
  }
  return removed;
}

/** 兼容旧调用：只保留 AC 子集，供验收覆盖兜底使用。 */
function extractPrdAcceptanceCriteria(docText: string): Array<{ reqNo: string; title: string; content: string; sourceRef: string; priority: string; type: string }> {
  return extractPrdSourceRequirements(docText).filter((r) => r.type === 'AC');
}

/** 兼容旧调用：把原文需求中尚未出现在矩阵里的行追加进去。 */
function ensurePrdSourceRequirements(
  requirements: PrdParsePart['requirements'],
  docText: string,
): void {
  const reconciled = reconcilePrdRequirements(requirements, docText);
  const existing = new Set(requirements.map((r) => normalizedReqNoKey(r.reqNo ?? '')));
  for (const r of reconciled.requirements) {
    if (existing.has(normalizedReqNoKey(r.reqNo))) continue;
    requirements.push(r);
    existing.add(normalizedReqNoKey(r.reqNo));
  }
}

function titleBigrams(raw: string): Set<string> {
  const s = (raw ?? '')
    .replaceAll(/[“”"'`（）()【】\[\]、，,。.:：!?！？\-—_\s]/g, '')
    .toLowerCase();
  const out = new Set<string>();
  const latin = s.match(/[a-z0-9]+/g) ?? [];
  for (const w of latin) if (w.length >= 2) out.add(w);
  for (let i = 0; i + 1 < s.length; i += 1) out.add(s.slice(i, i + 2));
  return out;
}

function gramOverlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n += 1;
  return n / Math.min(a.size, b.size);
}

/** 2026-11-18：单条 normal 的需求关联上限。超过后不再往同一张执行卡里堆需求，
 *  改为按语义迁移或在独立的「需求追溯与覆盖核对」任务中登记，避免一条测试卡承载整份 PRD。 */
const PRD_MAX_REQS_PER_NORMAL = 6;
/** 覆盖核对任务每组最多承接的需求数；超过则拆成多张核对卡。 */
const PRD_COVERAGE_GROUP_SIZE = 6;
/** 标题 bigram 匹配的最低分。低于该分不强行挂接，避免把无关需求塞进实现任务。 */
const PRD_SEMANTIC_MATCH_MIN = 0.25;

type PrdRequirementLite = {
  reqNo?: string;
  title?: string;
  content?: string;
  sourceRef?: string;
  type?: string;
  priority?: string;
};

/** 覆盖重平衡同时服务于 parse 草稿（字段齐全）和 import payload（字段可选），
 *  所以这里只声明实际会读写的字段，避免把两种行类型强行统一。 */
type PrdCoveragePlan = {
  title: string;
  description?: string;
  wbsCode?: string;
  parentCode?: string;
  phaseCode?: string;
  priority?: string;
  sourceSection?: string;
  deliverable?: string;
  acceptanceRefs?: string[];
  dependsOn?: string[];
  taskType?: string;
  estimateDays?: number;
  durationDays?: number;
  reqNos?: string[];
  kind?: PlanKind;
  complexity?: number;
  status?: PlanStatus;
  startDate?: string;
};

/** §? / 待补 / 未知不是真实章节，不能参与覆盖匹配。 */
function isPlaceholderSourceSection(raw?: string): boolean {
  const s = (raw ?? '').trim();
  if (!s) return true;
  const n = s.replaceAll(/\s/g, '').replaceAll('§', '').toLowerCase();
  return !n || /^(?:\?|待补|待定|未知|无|na|n\/a|none)$/.test(n);
}

function usableSourceSection(raw?: string): string | undefined {
  return isPlaceholderSourceSection(raw) ? undefined : (raw ?? '').trim();
}

/** 需求标题/摘要与计划标题/交付物的 bigram 相似度（0~1）。 */
function prdPlanMatchScore(req: PrdRequirementLite, plan: { title?: string; deliverable?: string }): number {
  const reqText = (req.title ?? '').trim() || (req.content ?? '').trim().slice(0, 80);
  if (!reqText) return 0;
  const planText = `${(plan.title ?? '').trim()} ${(plan.deliverable ?? '').trim()}`;
  return gramOverlap(titleBigrams(reqText), titleBigrams(planText));
}

/** 计划实际承接的需求键：reqNos ∪ acceptanceRefs（AC 也占关联容量，不能只看 reqNos）。 */
function prdPlanReqKeys(p: { reqNos?: string[]; acceptanceRefs?: string[] }): string[] {
  return [...new Set([
    ...(p.reqNos ?? []),
    ...(p.acceptanceRefs ?? []),
  ].map((x) => normalizedReqNoKey(x)).filter(Boolean))];
}

/** 拆分超载执行卡时去掉旧描述里的「验收项」段落，避免子卡继续引用不在本组的 AC。 */
function stripPlanAcceptanceSuffix(description: string): string {
  return (description ?? '')
    .replaceAll(/\s*验收项[:：][^。]*。/g, '')
    .replaceAll(/\s*另有\s*\d+\s*条关联需求\/验收项见需求矩阵[^。]*。?/g, '')
    .trim();
}

/** 描述里出现了原文编号但没进 reqNos/acceptanceRefs → 自动补挂（P1 语义追溯闭环）。 */
function syncPrdPlanLinksFromText(
  rows: PrdImportPlanItem[],
  requirements?: Array<{ reqNo?: string; title?: string; content?: string; sourceRef?: string; type?: string; priority?: string; acceptanceRefs?: string[] }>,
  p2Refs?: ReadonlySet<string>,
): void {
  const byKey = new Map<string, { reqNo: string; type: string }>();
  for (const r of requirements ?? []) {
    const key = normalizedReqNoKey(r.reqNo ?? '');
    if (key) byKey.set(key, { reqNo: r.reqNo ?? '', type: r.type ?? '' });
  }
  if (byKey.size === 0) return;
  for (const p of rows) {
    const linked = new Set(prdPlanReqKeys(p));
    const textRefs = extractPrdRefsFromText(`${p.description ?? ''}\n${p.deliverable ?? ''}`);
    for (const key of textRefs) {
      if (p2Refs?.has(key)) continue; // P2/P3 只留在矩阵，不能因描述提到就回填进排期
      const hit = byKey.get(key);
      if (!hit || linked.has(key)) continue;
      p.reqNos = [...new Set([...(p.reqNos ?? []), hit.reqNo])];
      if (hit.type === 'AC' || /^AC[-_.]/.test(hit.reqNo)) {
        p.acceptanceRefs = [...new Set([...(p.acceptanceRefs ?? []), hit.reqNo])];
      }
      linked.add(key);
    }
  }
}

/** 配额剥掉 P2/P3 引用后，描述里残留的编号也要同步清掉，否则前端会报“描述与 req_ids 不一致”。 */
function stripDeferredPrdRefsFromText(description: string, p2Refs: ReadonlySet<string>): string {
  if (!description || p2Refs.size === 0) return description;
  return description.replaceAll(
    /(?:UX|UI|REQ|NFR|FR|EX|AC|R(?=[-_]))[-_:：]?[A-Za-z0-9][A-Za-z0-9._-]*/g,
    (raw) => (p2Refs.has(normalizedReqNoKey(raw)) ? '' : raw),
  ).replaceAll(/\s*[、,，；;]\s*(?=[、,，；;]|$)/g, '').replaceAll(/\s{2,}/g, ' ').trim();
}

/** 去掉描述中不属于本组需求的编号，避免续卡继续引用别组 AC/FR 造成追溯错位。 */
function prunePrdPlanDescriptionRefs(description: string, allowedKeys: Set<string>): string {
  return (description ?? '').replaceAll(
    /(?:UX|UI|REQ|NFR|FR|EX|AC|R(?=[-_]))[-_:：]?[A-Za-z0-9][A-Za-z0-9._-]*/g,
    (raw) => (allowedKeys.has(normalizedReqNoKey(raw)) ? raw : ''),
  ).replaceAll(/\s*[、,，；;]\s*(?=[、,，；;]|$)/g, '').replaceAll(/\s{2,}/g, ' ').trim();
}

/**
 * 2026-11-27 P1：一张 normal 最多承接 6 条需求（reqNos ∪ acceptanceRefs）。
 * 超出时按标题/交付物语义保留最相关的 6 条，其余按 6 条一组拆成同阶段续卡；
 * 不再把 25 条无关需求塞进同一张「验证类型隔离」卡后在描述里写「另有 25 条」。
 */
function splitOverloadedPrdPlans(
  rows: PrdImportPlanItem[],
  requirements?: Array<{ reqNo?: string; title?: string; content?: string; sourceRef?: string; type?: string; priority?: string }>,
): void {
  const reqByKey = new Map<string, PrdRequirementLite>();
  for (const r of requirements ?? []) {
    const key = normalizedReqNoKey(r.reqNo ?? '');
    if (key && !reqByKey.has(key)) reqByKey.set(key, r);
  }
  const acKeys = new Set((requirements ?? [])
    .filter((r) => (r.type ?? '').toUpperCase() === 'AC' || /^AC[-_.]?\d/i.test(r.reqNo ?? ''))
    .map((r) => normalizedReqNoKey(r.reqNo ?? ''))
    .filter(Boolean));
  const normals = rows.filter((p) => resolvePrdKind(p.title, p.kind, p.wbsCode) === 'normal');
  let normalCount = normals.length;
  const maxSeqOf = (parent: string): number => rows.reduce((max, p) => {
    if ((p.parentCode ?? '') !== parent) return max;
    const m = /(?:^|\.)(\d+)$/.exec((p.wbsCode ?? '').trim());
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const p = rows[i];
    if (resolvePrdKind(p.title, p.kind, p.wbsCode) !== 'normal') continue;
    const refs = prdPlanReqKeys(p);
    if (refs.length <= PRD_MAX_REQS_PER_NORMAL) continue;
    const scored = refs
      .map((no) => {
        const req = reqByKey.get(no);
        return { no, score: req ? prdPlanMatchScore(req, p) : 0 };
      })
      .sort((a, b) => b.score - a.score);
    const groups: string[][] = [];
    for (let k = 0; k < scored.length; k += PRD_MAX_REQS_PER_NORMAL) {
      groups.push(scored.slice(k, k + PRD_MAX_REQS_PER_NORMAL).map((x) => x.no));
    }
    if (groups.length === 0) continue;
    const extra = groups.length - 1;
    // 剩余正常任务配额不足时只做截断，溢出需求由后续覆盖兜底承接（不静默塞回同一张卡）。
    if (normalCount + extra > PRD_PARSE_MAX_NORMALS) {
      p.reqNos = groups[0];
      p.acceptanceRefs = (p.acceptanceRefs ?? []).filter((x) => groups[0].includes(normalizedReqNoKey(x)));
      p.description = prunePrdPlanDescriptionRefs(stripPlanAcceptanceSuffix(p.description ?? ''), new Set(groups[0]));
      continue;
    }
    p.reqNos = groups[0];
    p.acceptanceRefs = (p.acceptanceRefs ?? []).filter((x) => groups[0].includes(normalizedReqNoKey(x)));
    p.description = prunePrdPlanDescriptionRefs(stripPlanAcceptanceSuffix(p.description ?? ''), new Set(groups[0]));
    const parent = (p.parentCode ?? '').trim() || (p.wbsCode ?? '').split('.')[0] || 'M1';
    let seq = maxSeqOf(parent);
    const splitRows: PrdImportPlanItem[] = [];
    for (let g = 1; g < groups.length; g += 1) {
      seq += 1;
      const code = `${parent}.${seq}`;
      const prevCode = g === 1 ? (p.wbsCode ?? '') : splitRows.at(-1)!.wbsCode ?? '';
      splitRows.push({
        ...p,
        title: `${p.title}（续${g}）`.slice(0, 40),
        description: `实现并验收本组需求：${groups[g].join('、')}。边界：只承接本组直接相关的需求，不扩展到其它范围；完成定义：本组每条需求有明确实现/验收结论并留存证据。`,
        reqNos: groups[g],
        acceptanceRefs: groups[g].filter((no) => acKeys.has(no)),
        wbsCode: code,
        parentCode: parent,
        phaseCode: parent,
        dependsOn: prevCode ? [prevCode] : p.dependsOn,
        deliverable: `${(p.deliverable ?? p.title).trim()}（第${g + 1}组）`,
      });
    }
    rows.splice(i + 1, 0, ...splitRows);
    normalCount += extra;
  }
}

/** 在候选 normal 中找语义最接近、且未超载的任务。 */
function findPrdSemanticTarget(
  req: PrdRequirementLite,
  candidates: PrdCoveragePlan[],
  exclude?: PrdCoveragePlan,
  allowOverloaded = false,
): { target: PrdCoveragePlan; score: number } | null {
  let best: PrdCoveragePlan | undefined;
  let bestScore = 0;
  for (const p of candidates) {
    if (p === exclude || (!allowOverloaded && prdPlanReqKeys(p).length >= PRD_MAX_REQS_PER_NORMAL)) continue;
    const score = prdPlanMatchScore(req, p);
    if (score > bestScore) {
      best = p;
      bestScore = score;
    }
  }
  return best && bestScore >= PRD_SEMANTIC_MATCH_MIN ? { target: best, score: bestScore } : null;
}

/** 独立的覆盖核对任务：只做需求—计划归属核对，不把无关实现需求塞进其它执行卡。 */
function createPrdCoveragePlan(
  drafts: PrdCoveragePlan[],
  reqs: PrdRequirementLite[],
): PrdPlanDraft {
  const lastMs = [...drafts].reverse().find((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'milestone');
  const parent = lastMs?.wbsCode?.trim() || 'M1';
  const siblings = drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal'
    && (d.parentCode ?? '').trim() === parent);
  const maxSeq = siblings.reduce((max, d) => {
    const m = /(?:^|\.)(\d+)$/.exec((d.wbsCode ?? '').trim());
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  let seq = maxSeq + 1;
  let code = `${parent}.${seq}`;
  while (drafts.some((d) => (d.wbsCode ?? '').trim() === code)) {
    seq += 1;
    code = `${parent}.${seq}`;
  }
  const existing = drafts.filter((d) => isAuditPlan(d)).length;
  const title = existing === 0 ? '需求追溯与覆盖核对' : `需求追溯与覆盖核对（${existing + 1}）`;
  const refs = reqs.map((r) => normalizedReqNoKey(r.reqNo ?? '')).filter(Boolean);
  const acRefs = reqs.filter((r) => (r.type ?? '').toUpperCase() === 'AC').map((r) => normalizedReqNoKey(r.reqNo ?? '')).filter(Boolean);
  const labels = reqs.map((r) => `${r.reqNo ?? '未编号'}《${(r.title ?? '').slice(0, 18)}》`).join('、');
  const row: PrdPlanDraft = {
    title,
    description: `逐条核对以下需求是否已有计划/待办承接：${labels}。做什么：核对需求矩阵、计划 req_ids 与待办 linked_task_id 的归属；边界：只补关联或登记缺口，不扩展实现范围；完成定义：每条需求有明确计划归属，或登记为缺口并给出补计划建议。`,
    durationDays: 1,
    startDate: '',
    reqNos: refs,
    status: 'todo' as PlanStatus,
    kind: 'normal' as PlanKind,
    complexity: 1,
    wbsCode: code,
    parentCode: parent,
    phaseCode: parent,
    priority: 'p1',
    deliverable: '需求覆盖核对记录',
    acceptanceRefs: acRefs.length > 0 ? acRefs : undefined,
    taskType: 'verify',
    estimateDays: 1,
    auditOnly: true,
  };
  const prevSibling = siblings.at(-1)!?.wbsCode;
  if (prevSibling) row.dependsOn = [prevSibling];
  drafts.push(row);
  return row;
}

/** 2026-11-22：验收项溢出时不能落到「需求追溯与覆盖核对」卡——那只是管理动作，
 *  无法替代验收执行。这里按 6 条一组生成真实的「执行验收」任务，保证 P0/P1 的 AC
 *  始终有实现/验收任务承接，同时避免把几十条 AC 全堆到一条测试卡。 */
function createPrdAcceptancePlan(
  drafts: PrdCoveragePlan[],
  reqs: PrdRequirementLite[],
): PrdPlanDraft {
  const lastMs = [...drafts].reverse().find((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'milestone');
  const parent = lastMs?.wbsCode?.trim() || 'M1';
  const siblings = drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal'
    && (d.parentCode ?? '').trim() === parent);
  const maxSeq = siblings.reduce((max, d) => {
    const m = /(?:^|\.)(\d+)$/.exec((d.wbsCode ?? '').trim());
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  let seq = maxSeq + 1;
  let code = `${parent}.${seq}`;
  while (drafts.some((d) => (d.wbsCode ?? '').trim() === code)) {
    seq += 1;
    code = `${parent}.${seq}`;
  }
  const refs = reqs.map((r) => normalizedReqNoKey(r.reqNo ?? '')).filter(Boolean);
  const first = reqs[0];
  const labels = reqs.map((r) => `${r.reqNo ?? '未编号'}《${(r.title ?? '').slice(0, 18)}》`).join('、');
  const title = `执行验收：${refs[0] ?? 'AC'} 等 ${refs.length || 1} 项`;
  const p0 = reqs.some((r) => /p0/i.test(r.priority ?? ''));
  const row: PrdPlanDraft = {
    title,
    description: `执行以下验收项并留存证据：${labels}。做什么：按 PRD 验收标准逐条执行正常、异常与边界场景，记录实际结果与证据；边界：只做验收执行与缺陷登记，不扩展实现范围；完成定义：每条验收项有明确通过/失败结论，失败项登记缺陷与修复建议。`,
    durationDays: 2,
    startDate: '',
    reqNos: refs,
    status: 'todo' as PlanStatus,
    kind: 'normal' as PlanKind,
    complexity: 3,
    wbsCode: code,
    parentCode: parent,
    phaseCode: parent,
    priority: p0 ? 'p0' : 'p1',
    sourceSection: usableSourceSection(first?.sourceRef) ?? '§11 验收标准',
    deliverable: '验收记录与缺口清单',
    acceptanceRefs: refs,
    taskType: 'test',
    estimateDays: 2,
  };
  const prevSibling = siblings.at(-1)!?.wbsCode;
  if (prevSibling) row.dependsOn = [prevSibling];
  drafts.push(row);
  return row;
}

/** 2026-11-22：P0 的 FR/NFR/EX 找不到任何可承接任务时，不能退化成「需求追溯与覆盖核对」卡。
 *  生成一条可执行的实现任务，保证 P0 在导入后真的有交付动作；只在真实任务配额未满时调用，
 *  配额已满时由调用方把 P0 挂到最接近的真实任务（允许单卡关联超 6 条）。 */
function createPrdRequirementPlan(
  drafts: PrdCoveragePlan[],
  req: PrdRequirementLite,
): PrdPlanDraft {
  const lastMs = [...drafts].reverse().find((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'milestone');
  const parent = lastMs?.wbsCode?.trim() || 'M1';
  const siblings = drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal'
    && (d.parentCode ?? '').trim() === parent);
  const maxSeq = siblings.reduce((max, d) => {
    const m = /(?:^|\.)(\d+)$/.exec((d.wbsCode ?? '').trim());
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  let seq = maxSeq + 1;
  let code = `${parent}.${seq}`;
  while (drafts.some((d) => (d.wbsCode ?? '').trim() === code)) {
    seq += 1;
    code = `${parent}.${seq}`;
  }
  const titleText = `${req.title ?? ''}`.trim() || req.reqNo || 'P0 需求';
  const title = `实现：${titleText.slice(0, 24)}`;
  const body = `${req.reqNo ?? '未编号'}《${titleText.slice(0, 30)}》`;
  const text = `${titleText}\n${req.content ?? ''}`;
  const taskType = /测试|验收|验证|回归|稳定性|性能|内存|兼容/.test(text)
    ? 'test'
    : /界面|页面|主题|图标|交互|托盘|日志/.test(text)
      ? 'frontend'
      : /安装|打包|更新|发布|部署/.test(text)
        ? 'ops'
        : 'backend';
  const row: PrdPlanDraft = {
    title,
    description: `实现并验收 PRD 需求：${body}。做什么：按原文完成功能/非功能约束，补齐正常流程、边界条件与异常处理；边界：不扩展到 P2/P3 范围，不新增无关需求；完成定义：实现可运行、关键路径通过、留下可复核的验收证据。`,
    durationDays: 2,
    startDate: '',
    reqNos: [normalizedReqNoKey(req.reqNo ?? '')].filter(Boolean),
    status: 'todo' as PlanStatus,
    kind: 'normal' as PlanKind,
    complexity: 2,
    wbsCode: code,
    parentCode: parent,
    phaseCode: parent,
    priority: 'p0',
    sourceSection: usableSourceSection(req.sourceRef) ?? '§6',
    deliverable: '需求实现与验收证据',
    taskType,
    estimateDays: 2,
  };
  const prevSibling = siblings.at(-1)!?.wbsCode;
  if (prevSibling) row.dependsOn = [prevSibling];
  drafts.push(row);
  return row;
}

/**
 * 2026-11-18：已落库/已生成计划中，模型或兜底曾把多条需求集中到一条 normal。
 * 这里先按语义把「明显属于别的任务」的需求迁走；迁移后仍超载的，保留最相关的前 N 条，
 * 其余进入覆盖核对任务。迁移只动 reqNos，不改任务标题/工期/范围。
 */
function rebalanceOverloadedPrdPlans(
  requirements: PrdRequirementLite[],
  drafts: PrdCoveragePlan[],
): PrdRequirementLite[] {
  const reqByNo = new Map<string, PrdRequirementLite>();
  for (const r of requirements) {
    const key = normalizedReqNoKey(r.reqNo ?? '');
    if (key && !reqByNo.has(key)) reqByNo.set(key, r);
  }
  const isCoverage = (p: PrdCoveragePlan): boolean => isAuditPlan(p);
  const normals = drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal');
  const pendingLow: PrdRequirementLite[] = [];
  const seenPending = new Set<string>();
  for (const p of normals) {
    if (isCoverage(p)) continue;
    const current = [...new Set(p.reqNos ?? [])];
    if (current.length <= 1) continue;
    const isPerfPlan = /性能|压测/.test(p.title);
    // 性能/验收类任务保留其直接承接的 NFR/性能 AC，不被相似度低但语义正确的项误迁走。
    const isPerformanceReq = (r: PrdRequirementLite): boolean =>
      /性能|耗时|吞吐|并发(?!送)|压测|响应/.test(`${r.title ?? ''} ${r.content ?? ''}`);
    const keepPerformance = (r: PrdRequirementLite): boolean =>
      (p.taskType === 'test' || p.taskType === 'verify' || isPerfPlan)
      && (r.type === 'AC' || r.type === 'NFR')
      && isPerformanceReq(r);
    for (const no of current) {
      const key = normalizedReqNoKey(no);
      const req = reqByNo.get(key);
      if (!req || keepPerformance(req)) continue;
      const currentScore = prdPlanMatchScore(req, p);
      const best = findPrdSemanticTarget(req, normals, p);
      // 性能/压测卡只承接性能类 NFR/AC；非性能需求即使标题有零星重合也迁往语义任务或覆盖核对。
      if (isPerfPlan && !isPerformanceReq(req)) {
        if (best) {
          p.reqNos = (p.reqNos ?? []).filter((x) => normalizedReqNoKey(x) !== key);
          if (!(best.target.reqNos ?? []).includes(no)) {
            best.target.reqNos = [...(best.target.reqNos ?? []), no];
          }
          continue;
        }
        const reqKey = normalizedReqNoKey(req.reqNo ?? '');
        if (reqKey && !seenPending.has(reqKey)) {
          seenPending.add(reqKey);
          pendingLow.push(req);
          p.reqNos = (p.reqNos ?? []).filter((x) => normalizedReqNoKey(x) !== key);
        }
        continue;
      }
      // 新目标明显更相关，且当前任务对该需求并不直接相关时迁移。
      if (best && (currentScore < PRD_SEMANTIC_MATCH_MIN || best.score >= currentScore + 0.1)) {
        p.reqNos = (p.reqNos ?? []).filter((x) => normalizedReqNoKey(x) !== key);
        if (!(best.target.reqNos ?? []).includes(no)) {
          best.target.reqNos = [...(best.target.reqNos ?? []), no];
        }
        continue;
      }
      // 测试/验收任务或已超载任务中，低相关且找不到语义任务的项转入覆盖核对，避免继续污染执行卡。
      if (!best && currentScore < PRD_SEMANTIC_MATCH_MIN
        && (p.taskType === 'test' || p.taskType === 'verify' || current.length > PRD_MAX_REQS_PER_NORMAL)) {
        const reqKey = normalizedReqNoKey(req.reqNo ?? '');
        if (!reqKey || seenPending.has(reqKey)) continue;
        seenPending.add(reqKey);
        pendingLow.push(req);
        p.reqNos = (p.reqNos ?? []).filter((x) => normalizedReqNoKey(x) !== key);
      }
    }
    p.reqNos = [...new Set(p.reqNos ?? [])];
    // 2026-11-18：语义迁移可能把一条 enabler 卡的全部需求都迁走，留下空 req_ids 的「假孤儿」。
    // 保留 1 条原本挂在该卡上的需求作为最低限度溯源（允许同一需求在多个计划出现，矩阵是多对多）。
    if (p.reqNos.length === 0 && current.length > 0) p.reqNos = [current[0]];
  }
  return pendingLow;
}

/** 超载任务保底：按语义分保留前 N 条，其余进入覆盖核对队列。 */
function drainOverloadedPrdPlans(
  requirements: PrdRequirementLite[],
  drafts: PrdCoveragePlan[],
): PrdRequirementLite[] {
  const reqByNo = new Map<string, PrdRequirementLite>();
  for (const r of requirements) {
    const key = normalizedReqNoKey(r.reqNo ?? '');
    if (key && !reqByNo.has(key)) reqByNo.set(key, r);
  }
  const pending: PrdRequirementLite[] = [];
  const seenPending = new Set<string>();
  const normals = drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal');
  for (const p of normals) {
    if (isAuditPlan(p)) continue;
    // 2026-11-18：超载口径按 reqNos ∪ acceptanceRefs 计算，避免「1 条 REQ + 6 条 AC」逃过排水。
    const list = [...new Set([
      ...(p.reqNos ?? []),
      ...(p.acceptanceRefs ?? []),
    ])];
    if (list.length <= PRD_MAX_REQS_PER_NORMAL) continue;
    const scored = list.map((no) => {
      const req = reqByNo.get(normalizedReqNoKey(no));
      return { no, req, score: req ? prdPlanMatchScore(req, p) : 0 };
    }).sort((a, b) => b.score - a.score);
    const keep = scored.slice(0, PRD_MAX_REQS_PER_NORMAL).map((x) => x.no);
    const overflow = scored.slice(PRD_MAX_REQS_PER_NORMAL);
    p.reqNos = keep;
    p.acceptanceRefs = (p.acceptanceRefs ?? []).filter((no) => keep.includes(no));
    for (const x of overflow) {
      if (!x.req) continue;
      const key = normalizedReqNoKey(x.req.reqNo ?? '');
      if (!key || seenPending.has(key)) continue;
      seenPending.add(key);
      pending.push(x.req);
    }
  }
  return pending;
}


function ensurePrdAcceptanceCoverage(
  requirements: PrdParsePart['requirements'],
  drafts: PrdPlanDraft[],
  docText: string,
): void {
  // 2026-11-18：验收覆盖不能只看原文抽取的 AC-xx——分片/低预算模型会把 AC 写成
  // REQ-045、type=AC 或 sourceRef=「验收标准」，原文抽不到时这些行就成了未映射孤儿。
  // 这里把「原文 AC + 需求矩阵里的 AC 型行」合并去重，统一做映射兜底。
  const acMap = new Map<string, PrdParsePart['requirements'][number]>();
  for (const ac of extractPrdAcceptanceCriteria(docText)) {
    const key = normalizedReqNoKey(ac.reqNo);
    if (key) acMap.set(key, ac);
  }
  for (const r of requirements) {
    const isAc = (r.type ?? '').toUpperCase() === 'AC'
      || /^AC[-_.]?\d/i.test(r.reqNo ?? '')
      || /验收标准/.test(r.sourceRef ?? '');
    if (!isAc) continue;
    const key = normalizedReqNoKey(r.reqNo);
    if (key && !acMap.has(key)) acMap.set(key, r);
  }
  if (acMap.size === 0) return;
  const acs = [...acMap.values()];
  const reqSet = new Set(requirements.map((r) => normalizedReqNoKey(r.reqNo)));
  for (const ac of acs) {
    // 用归一 key 判重：模型可能写 AC-1，原文表是 AC-01；直接比较 raw 会补出重复需求行。
    const acKey = normalizedReqNoKey(ac.reqNo);
    if (!reqSet.has(acKey)) {
      requirements.push(ac);
      reqSet.add(acKey);
    }
  }
  const normals = drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal'
    && !isAuditPlan(d));
  const mapped = new Set<string>();
  for (const p of normals) {
    // T06968：只有验收/测试任务能算 AC 已承接；实现任务关联 AC 不能替代独立验收。
    if (p.taskType !== 'test' && p.taskType !== 'verify' && !/验收|回归/.test(p.title)) continue;
    for (const ref of p.acceptanceRefs ?? []) mapped.add(normalizedReqNoKey(ref));
    for (const ref of p.reqNos ?? []) mapped.add(normalizedReqNoKey(ref));
  }
  const unmapped = acs.map((a) => a.reqNo).filter((no) => !mapped.has(normalizedReqNoKey(no)));
  if (unmapped.length === 0) return;
  // 2026-12-05：先挂到已有测试/验收任务的空位，再按 6 条一组新建。
  // 旧实现无论现有验收卡是否有容量都新建「执行验收」卡，猛剧因此多出 2 条任务并越过 45 上限。
  const targets = normals
    .filter((p) => p.taskType === 'test' || p.taskType === 'verify' || /验收|回归/.test(p.title))
    // 2026-12-06：P2/P3 任务会被配额删除，不能作为 AC 的唯一承接目标。
    .filter((p) => !/p[23]/i.test(p.priority ?? ''))
    .sort((a, b) => prdPlanReqKeys(a).length - prdPlanReqKeys(b).length);
  const pending: PrdRequirementLite[] = [];
  for (const no of unmapped) {
    const hit = acMap.get(normalizedReqNoKey(no))
      ?? requirements.find((r) => normalizedReqNoKey(r.reqNo ?? '') === normalizedReqNoKey(no));
    if (!hit) continue;
    const acSection = usableSourceSection(hit.sourceRef);
    const target = targets
      .filter((p) => prdPlanReqKeys(p).length < PRD_MAX_REQS_PER_NORMAL)
      .find((p) => {
        if (!acSection) return prdPlanMatchScore(hit as PrdRequirementLite, p) >= PRD_SEMANTIC_MATCH_MIN;
        const ps = usableSourceSection(p.sourceSection);
        return !!ps && (ps === acSection || ps.startsWith(`${acSection}.`) || acSection.startsWith(`${ps}.`));
      });
    if (target) {
      const key = normalizedReqNoKey(hit.reqNo);
      if (!(target.reqNos ?? []).includes(hit.reqNo)) target.reqNos = [...(target.reqNos ?? []), hit.reqNo];
      if (!(target.acceptanceRefs ?? []).some((x) => normalizedReqNoKey(x) === key)) {
        target.acceptanceRefs = [...(target.acceptanceRefs ?? []), hit.reqNo];
      }
      mapped.add(key);
      continue;
    }
    pending.push(hit as PrdRequirementLite);
  }
  if (pending.length === 0) return;
  // T06968：每条 AC 必须有可验收任务承接。按 6 条一组生成独立验收任务（合并规则：
  // 同组最多 6 条 AC，组内逐条列明编号与标题），不再把几十条 AC 堆到一条测试卡。
  for (let i = 0; i < pending.length; i += PRD_COVERAGE_GROUP_SIZE) {
    const group = pending.slice(i, i + PRD_COVERAGE_GROUP_SIZE);
    if (group.length > 0) createPrdAcceptancePlan(drafts, group);
  }
}

/** T06968：§6.5 REST 契约与 §7 页面入口必须有独立可验收任务；
 *  只承接尚未被任何 normal 任务关联的需求，按 6 条一组生成。 */
function ensurePrdContractAndEntryPlans(
  requirements: PrdParsePart['requirements'],
  drafts: PrdPlanDraft[],
): void {
  const linked = new Set<string>();
  for (const p of drafts) {
    if (resolvePrdKind(p.title, p.kind, p.wbsCode) !== 'normal') continue;
    // 覆盖核对卡是管理动作，不能算作契约/入口需求已经被真实任务承接。
    if (isAuditPlan(p)) continue;
    for (const ref of prdPlanReqKeys(p)) linked.add(normalizedReqNoKey(ref));
  }
  const pick = (test: (r: PrdParsePart['requirements'][number]) => boolean): PrdRequirementLite[] =>
    requirements.filter((r) => /p[01]/i.test(r.priority ?? '')
      && !!r.reqNo
      && !linked.has(normalizedReqNoKey(r.reqNo))
      && test(r)) as PrdRequirementLite[];
  // 2026-12-05：旧实现把「所有含 API/页面关键词」的需求都再生成一张契约/入口卡，
  // 即使它们已经被实现/验收任务关联——猛剧 MengJu 因此多出 2 条重复卡并把总数推过 45。
  // 这里只承接尚未被任何 normal 关联的 P0/P1 需求，且契约/入口两批不重复。
  const rest = pick((r) => /^FR-PROT/i.test(String(r.reqNo ?? ''))
    || /REST|API|接口|端点|契约|协议/i.test(`${r.title ?? ''} ${r.content ?? ''}`));
  const restKeys = new Set(rest.map((r) => normalizedReqNoKey(r.reqNo ?? '')));
  const entry = pick((r) => !restKeys.has(normalizedReqNoKey(r.reqNo ?? ''))
    && /页面|入口|看板|列表|详情|导航|sheet/i.test(`${r.title ?? ''}`));
  if (rest.length === 0 && entry.length === 0) return;
  const emit = (rows: PrdRequirementLite[], kind: 'contract' | 'entry'): void => {
    for (let i = 0; i < rows.length; i += PRD_COVERAGE_GROUP_SIZE) {
      const group = rows.slice(i, i + PRD_COVERAGE_GROUP_SIZE);
      const row = createPrdAcceptancePlan(drafts, group);
      const labels = group.map((r) => `${r.reqNo}《${(r.title ?? '').slice(0, 18)}》`).join('、');
      if (kind === 'contract') {
        row.title = `契约测试：REST API ${group[0]?.reqNo ?? ''} 等 ${group.length} 项`;
        row.description = `按 PRD §6.5 逐端点执行契约测试，覆盖：${labels}。做什么：核对 method/path/参数/状态码/错误码/响应字段与旧路径兼容；边界：只验证契约，不改业务实现；验收步骤：①逐条列出端点与期望；②用 curl/脚本请求并记录状态码与响应；③断言语义与错误码；④失败项登记缺陷。证据要求：请求命令、响应体、状态码截图或日志、断言结果。完成定义：每条端点有通过/失败结论与证据。`;
        row.taskType = 'api';
        row.deliverable = 'REST 契约测试记录与缺陷清单';
      } else {
        row.title = `UI 入口验收：${group[0]?.reqNo ?? ''} 等 ${group.length} 项`;
        row.description = `按 PRD §7 逐页面入口执行 UI 验收，覆盖：${labels}。做什么：从真实导航进入页面，验证入口可见、数据加载、空态/错误态与关键操作；边界：只验收入口与交互，不扩展实现；验收步骤：①记录入口路径与前置数据；②点击进入并核对页面标题/关键控件；③触发主操作并断言结果；④留存截图与异常日志。证据要求：入口路径、页面截图、关键操作结果、无 JS 异常。完成定义：每个入口有通过/失败结论与截图。`;
        row.taskType = 'test';
        row.deliverable = 'UI 入口验收记录与截图';
      }
    }
  };
  emit(rest, 'contract');
  emit(entry, 'entry');
}

/** 2026-12-05：原文没有 AC 编号时，模型可能仍生成「执行验收：AC-01…」卡；reconcile/prune 会
 *  把自造 AC 从矩阵和计划引用里清掉，这类卡就只剩空壳。直接移除，避免质量门再报孤儿任务。 */
function dropUnbackedPrdAcceptancePlans(drafts: PrdPlanDraft[]): number {
  let dropped = 0;
  for (let i = drafts.length - 1; i >= 0; i -= 1) {
    const p = drafts[i];
    if (resolvePrdKind(p.title, p.kind, p.wbsCode) !== 'normal') continue;
    // 允许模型写成「M5.2 执行验收：…」，先去掉 WBS 前缀再识别空壳系统卡。
    const normalizedTitle = p.title.replace(/^M\d+(?:\.\d+)*\s+/, '').trim();
    if (!/^(?:执行验收|契约测试|UI 入口验收|需求承接验收)[：:]/.test(normalizedTitle)) continue;
    if (prdPlanReqKeys(p).length > 0) continue;
    drafts.splice(i, 1);
    dropped += 1;
  }
  return dropped;
}

/** 2026-12-05：45 条可执行任务的最后收口。
 *  ensurePrdRequirementCoverage 只约束自己新增的行，后续 AC/契约/承接兜底仍可能把总数推过 45；
 *  这里在全部兜底、描述补全之后做确定性合并：同阶段、同类型、低关联数的任务两两合并，
 *  合并后 reqNos/acceptanceRefs 取并集（≤6，避免导入侧 splitOverloaded 再拆回去），
 *  所有依赖边改指保留行，不丢需求、不制造孤儿。 */
type PrdQuotaRow = PrdPlanExtras & {
  title: string;
  description?: string;
  durationDays?: number;
  reqNos?: string[];
  kind?: PlanKind;
  complexity?: number;
  status?: PlanStatus;
  startDate?: string;
};
type PrdQuotaResult = { removed: number; remaining: number; converged: boolean };

function ensurePrdExecutableQuota(
  drafts: PrdQuotaRow[],
  p2Refs?: ReadonlySet<string>,
  p0Refs?: ReadonlySet<string>,
  max = PRD_PARSE_MAX_NORMALS,
): PrdQuotaResult {
  const isReal = (p: PrdQuotaRow): boolean =>
    resolvePrdKind(p.title, p.kind, p.wbsCode) === 'normal' && !isAuditPlan(p);
  // 2026-12-05：P2/P3 按范围闸门只留在矩阵。合并低关联任务时若把 P2 行的引用并进 P1 任务，
  // 质量门仍会报「P2/P3 条目进入排期」；这里先剥掉所有 P2/P3 引用，再删除纯 P2/P3 行。
  const deferred = p2Refs ?? new Set<string>();
  const hadRefs = new Set<PrdQuotaRow>();
  for (const p of drafts) if (prdPlanReqKeys(p).length > 0) hadRefs.add(p);
  if (deferred.size > 0) {
    for (const p of drafts) {
      if (p.reqNos?.length) p.reqNos = p.reqNos.filter((x) => !deferred.has(normalizedReqNoKey(x)));
      if (p.acceptanceRefs?.length) {
        p.acceptanceRefs = p.acceptanceRefs.filter((x) => !deferred.has(normalizedReqNoKey(x)));
        if (p.acceptanceRefs.length === 0) p.acceptanceRefs = undefined;
      }
    }
  }
  // 2026-12-06：只有“引用已全部是 P2/P3”的行才能删。若剥离后仍有 P0/P1 引用，
  // 说明它是唯一承接，必须保留并提升优先级，不能因为计划行原本是 P2 就整行删掉。
  // 即使 p2Refs 为空，P2/P3 计划行也必须移除（否则质量门仍报范围违规）。
  for (let i = drafts.length - 1; i >= 0; i -= 1) {
    const p = drafts[i];
    if (!isReal(p)) continue;
    const remaining = prdPlanReqKeys(p);
    if (remaining.length === 0) {
      if (hadRefs.has(p) || /p[23]/i.test(p.priority ?? '')) drafts.splice(i, 1);
      continue;
    }
    if (/p[23]/i.test(p.priority ?? '')) {
      if (deferred.size > 0 && remaining.every((key) => deferred.has(key))) {
        drafts.splice(i, 1);
        continue;
      }
      p.priority = remaining.some((key) => p0Refs?.has(key)) ? 'P0' : 'P1';
    }
  }
  let normals = drafts.filter(isReal);
  let removed = 0;
  const bucketOf = (p: PrdQuotaRow): string => {
    const t = (p.taskType ?? '').toLowerCase();
    if (t === 'test' || t === 'verify' || /验收|回归|测试/.test(p.title)) return 'verify';
    if (t === 'design') return 'design';
    if (t === 'ops') return 'ops';
    return 'build';
  };
  const systemRank = (p: PrdQuotaRow): number =>
    /^(?:实现：|执行验收：|契约测试：|UI 入口验收：|需求承接验收：)/.test(p.title) ? 0 : 1;
  const systemFamily = (p: PrdQuotaRow): string =>
    /^(实现：|执行验收：|契约测试：|UI 入口验收：|需求承接验收：)/.exec(p.title)?.[1] ?? '';
  const refsOf = (p: PrdQuotaRow): string[] => prdPlanReqKeys(p);
  const sectionOf = (p: PrdQuotaRow): string => usableSourceSection((p as { sourceSection?: string }).sourceSection) ?? '';
  const titleSimilarity = (a: PrdQuotaRow, b: PrdQuotaRow): number =>
    gramOverlap(titleBigrams(a.title), titleBigrams(b.title));
  const mergeTitle = (a: string, b: string): string => {
    const clean = (s: string): string => (s ?? '').replace(/^M\d+(?:\.\d+)*\s+/, '').trim();
    const ca = clean(a);
    const cb = clean(b);
    const cut = (s: string): string => {
      const i = s.indexOf('：');
      return i > 0 ? s.slice(0, i + 1) : '';
    };
    const pa = cut(ca);
    const merged = pa && pa === cut(cb) ? `${pa}${ca.slice(pa.length)}、${cb.slice(cut(cb).length)}` : `${ca}、${cb}`;
    return merged.slice(0, 30);
  };
  const mergeInto = (target: PrdQuotaRow, source: PrdQuotaRow): void => {
    const reqNos = [...new Set([...(target.reqNos ?? []), ...(source.reqNos ?? [])])];
    const acRefs = [...new Set([...(target.acceptanceRefs ?? []), ...(source.acceptanceRefs ?? [])])];
    target.title = mergeTitle(target.title, source.title);
    target.description = [target.description, source.description].filter(Boolean).join('\n\n');
    target.reqNos = reqNos;
    target.acceptanceRefs = acRefs.length > 0 ? acRefs : undefined;
    target.durationDays = Math.max(1, target.durationDays || 1, source.durationDays || 1);
    target.complexity = Math.max(target.complexity ?? 1, source.complexity ?? 1);
    if (/p0/i.test(source.priority ?? '')) target.priority = 'P0';
    const sourceCode = (source.wbsCode ?? '').trim();
    const targetCode = (target.wbsCode ?? '').trim();
    const deps = new Set([...(target.dependsOn ?? []), ...(source.dependsOn ?? [])]);
    deps.delete(sourceCode);
    deps.delete(targetCode);
    target.dependsOn = deps.size > 0 ? [...deps] : undefined;
    if (sourceCode && targetCode) {
      for (const p of drafts) {
        if (!p.dependsOn?.length) continue;
        const rewritten = p.dependsOn.map((d) => (d === sourceCode ? targetCode : d));
        p.dependsOn = [...new Set(rewritten)];
      }
    }
    const idx = drafts.indexOf(source);
    if (idx >= 0) drafts.splice(idx, 1);
    removed += 1;
  };
  while (normals.length > max) {
    let best: { target: PrdQuotaRow; source: PrdQuotaRow; score: number } | null = null;
    const groups = new Map<string, PrdQuotaRow[]>();
    for (const p of normals) {
      const key = `${(p.parentCode ?? p.wbsCode?.split('.')[0] ?? '').trim()}|${bucketOf(p)}`;
      const list = groups.get(key) ?? [];
      list.push(p);
      groups.set(key, list);
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const sorted = [...list].sort((a, b) => {
        const sr = systemRank(a) - systemRank(b);
        if (sr !== 0) return sr;
        const rr = refsOf(a).length - refsOf(b).length;
        if (rr !== 0) return rr;
        return (a.wbsCode ?? '').localeCompare(b.wbsCode ?? '', undefined, { numeric: true });
      });
      for (let i = 0; i < sorted.length; i += 1) {
        for (let j = i + 1; j < sorted.length; j += 1) {
          const combined = new Set([...refsOf(sorted[i]), ...refsOf(sorted[j])]);
          if (combined.size > PRD_MAX_REQS_PER_NORMAL) continue;
          const semantic = titleSimilarity(sorted[i], sorted[j]);
          const sameSection = !!sectionOf(sorted[i]) && sectionOf(sorted[i]) === sectionOf(sorted[j]);
          const familyI = systemFamily(sorted[i]);
          const familyJ = systemFamily(sorted[j]);
          // “同系统卡族”必须是同一类管理卡（两个契约测试/两个入口验收），不能把契约测试和 UI 验收
          // 仅因都 rank=0 就合并；“实现：”卡仍必须靠语义/同章节证明可合并。
          const sameSystemFamily = !!familyI && familyI === familyJ && familyI !== '实现：';
          // 2026-12-06：不再为了凑 45 条把两个语义无关的任务硬合并。
          // 同章节/同系统卡族/标题相似度达标才允许合并；否则宁可保留超限让质量门明确报错。
          if (semantic < 0.12 && !sameSection && !sameSystemFamily) continue;
          const score = systemRank(sorted[i]) + systemRank(sorted[j])
            + combined.size / 100 - semantic - (sameSection ? 0.08 : 0);
          if (!best || score < best.score) best = { target: sorted[i], source: sorted[j], score };
        }
      }
    }
    if (best) {
      mergeInto(best.target, best.source);
      normals = drafts.filter(isReal);
      continue;
    }
    // 合并会超 6 条时，退而删除「全部引用都已被其它任务覆盖」的冗余系统卡（不丢需求覆盖）。
    const refCount = new Map<string, number>();
    for (const p of normals) for (const key of refsOf(p)) refCount.set(key, (refCount.get(key) ?? 0) + 1);
    const redundant = normals
      .filter((p) => systemRank(p) === 0 && refsOf(p).length > 0 && refsOf(p).every((key) => (refCount.get(key) ?? 0) > 1))
      .sort((a, b) => refsOf(a).length - refsOf(b).length)[0];
    if (!redundant) break;
    const idx = drafts.indexOf(redundant);
    if (idx < 0) break;
    drafts.splice(idx, 1);
    removed += 1;
    normals = drafts.filter(isReal);
  }
  const remaining = drafts.filter(isReal).length;
  return { removed, remaining, converged: remaining <= max };
}

/** T06968：导入落库前最后一道需求承接兜底——矩阵中每条 P0/P1 需求都必须至少挂到一条 normal 任务。
 *  2026-12-05：P2/P3 按范围闸门只留在矩阵，旧实现把 6 条 P2 也补成「需求承接验收」任务，
 *  既违反范围闸门，又把可执行任务数推过 45；同时先尝试挂到同章节/语义任务，避免只会新建卡。 */
function ensurePrdEveryRequirementLinked(
  requirements: PrdParsePart['requirements'],
  drafts: PrdPlanDraft[],
): void {
  const linked = new Set<string>();
  // 2026-12-05：覆盖核对卡只是管理动作，不能算「需求已有真实任务承接」。
  // 旧实现把覆盖卡里的 P1 也算已关联，导致猛剧 13 条 P1 只挂在覆盖卡上、没有交付任务。
  const normals = drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal'
    && !isAuditPlan(d));
  for (const p of normals) {
    for (const ref of prdPlanReqKeys(p)) linked.add(normalizedReqNoKey(ref));
  }
  const unlinked = requirements.filter((r) =>
    !!r.reqNo
    && !!r.title
    && /p[01]/i.test(r.priority ?? '')
    && !linked.has(normalizedReqNoKey(r.reqNo)));
  if (unlinked.length === 0) return;
  const pending: PrdRequirementLite[] = [];
  for (const raw of unlinked) {
    const r = raw as PrdRequirementLite;
    const own = usableSourceSection(r.sourceRef);
    let target: PrdPlanDraft | undefined;
    if (own) {
      target = normals.find((p) => {
        if (prdPlanReqKeys(p).length >= PRD_MAX_REQS_PER_NORMAL) return false;
        const ps = usableSourceSection(p.sourceSection);
        return !!ps && (ps === own || ps.startsWith(`${own}.`) || own.startsWith(`${ps}.`));
      });
    }
    if (!target) target = findPrdSemanticTarget(r, normals)?.target as PrdPlanDraft | undefined;
    if (target) {
      const key = normalizedReqNoKey(r.reqNo ?? '');
      if (key && !(target.reqNos ?? []).includes(r.reqNo ?? '')) target.reqNos = [...(target.reqNos ?? []), r.reqNo as string];
      linked.add(key);
      continue;
    }
    pending.push(r);
  }
  // T09172：pending 也必须是真实实现/验收任务，不再用模糊的「需求承接验收」核对卡吞缺口。
  for (const r of pending) {
    if ((r.type ?? '').toUpperCase() === 'AC') createPrdAcceptancePlan(drafts, [r]);
    else createPrdRequirementPlan(drafts, r);
  }
}

/** T06968：导入生成的执行任务统一补齐验收步骤与证据要求。 */
function ensurePrdExecutableTaskDescriptions(drafts: PrdPlanDraft[]): void {
  for (const p of drafts) {
    if (resolvePrdKind(p.title, p.kind, p.wbsCode) !== 'normal') continue;
    if (/验收步骤/.test(p.description ?? '')) continue;
    p.description = `${p.description ? `${p.description}\n\n` : ''}验收步骤：①确认前置条件与测试数据；②执行任务描述中的主流程；③覆盖正常、异常与边界场景；④记录实际结果。证据要求：操作命令/页面截图/接口响应/日志至少一种，失败项需附复现步骤与期望结果。完成定义：所有断言通过或失败项已登记。`;
  }
}

/** 2026-12-04：计划侧关联兜底，与 ensurePrdEveryRequirementLinked 对称。
 *  需求侧一直有兜底、计划侧没有：骨架模式提示词明确「不要求 description」，模型也就不写 reqNos，
 *  而 syncPrdPlanLinksFromText 只扫 description/deliverable，对这类输出天然无效，于是
 *  「实现核心埋点事件管线」这类任务零关联、被前端质量门整批阻断（MorningBrief Android PRD 实测 3 条）。
 *  三级处置：①标题×需求标题 bigram 相似度回填；②同章节归属回填；③跨需求验证/回归类标 enabler
 *  继承章节；其余零关联实现卡不再硬挂低分需求，保留给质量门明确阻断，避免虚假追溯。 */
function ensurePrdEveryPlanLinked(
  requirements: PrdParsePart['requirements'],
  drafts: PrdPlanDraft[],
): void {
  const reqs = requirements.filter((r) => !!r.reqNo && !!r.title) as PrdRequirementLite[];
  if (reqs.length === 0) return;
  const normals = drafts.filter((p) => resolvePrdKind(p.title, p.kind, p.wbsCode) === 'normal');
  const orphans = normals.filter((p) => prdPlanReqKeys(p).length === 0);
  if (orphans.length === 0) return;
  const scored: Array<{ no: string; score: number }> = [];
  for (const p of orphans) {
    scored.length = 0;
    for (const r of reqs) {
      const score = prdPlanMatchScore(r, p);
      if (score > 0) scored.push({ no: normalizedReqNoKey(r.reqNo ?? ''), score });
    }
    scored.sort((a, b) => b.score - a.score);
    let refs = scored
      .filter((x) => x.score >= PRD_SEMANTIC_MATCH_MIN)
      .slice(0, 3)
      .map((x) => x.no)
      .filter(Boolean);
    if (refs.length === 0) {
      const own = usableSourceSection(p.sourceSection);
      if (own) {
        refs = reqs
          .filter((r) => {
            const rs = usableSourceSection(r.sourceRef);
            return !!rs && (rs === own || rs.startsWith(`${own}.`) || own.startsWith(`${rs}.`));
          })
          .slice(0, PRD_MAX_REQS_PER_NORMAL)
          .map((r) => normalizedReqNoKey(r.reqNo ?? ''))
          .filter(Boolean);
      }
    }
    if (refs.length > 0) {
      p.reqNos = [...new Set([...(p.reqNos ?? []), ...refs])];
      continue;
    }
    if (/(?:验证|回归|核对|测试|压测|评审|巡检|复核)/.test(p.title)
      && !/验证码|验证器/.test(p.title)) {
      // 2026-12-05：全量/端到端/发布验收类测试是跨需求的阶段动作，模型已标 test/verify 时
      // 旧逻辑不会再改成 enabler，结果「全量AC验收测试」零关联被质量门阻断（猛剧 M5.2）。
      // 只对带范围限定的跨需求验证动作放宽；「录制模块回归测试」这类单功能测试仍按孤儿处理。
      // 2026-12-06：不再用裸「压测/性能测试」放行，单模块压测不能靠改 taskType 绕过孤儿门；
      // 没有 taskType 的普通验证任务也不再自动标 enabler。
      const crossCutting = /全量|整体|端到端|跨模块|发布验收|验收汇总|系统级|系统测试|全量回归|整体回归|系统回归|全量压测|系统压测|性能验收/.test(p.title);
      if (crossCutting) p.taskType = 'enabler';
      if (!usableSourceSection(p.sourceSection)) {
        p.sourceSection = usableSourceSection(normals.find((x) => prdPlanReqKeys(x).length > 0)?.sourceSection)
          ?? usableSourceSection(reqs[0]?.sourceRef)
          ?? '§1 交付范围';
      }
      continue;
    }
    if (scored.length > 0 && scored[0].score >= PRD_SEMANTIC_MATCH_MIN) {
      p.reqNos = [scored[0].no];
    }
  }
}

// T09172：appendUncoveredPrdPlanItems 已清理（旧占位卡会吞掉缺口）；未覆盖 P0/P1 由
// 解析主流程 ensurePrdRequirementCoverage({ autoFillGap: true }) 补真实任务，导入/预览路径由覆盖质量门阻断。

/** 2026-11-17：计划优先级 → 待办优先级。P0 映射 urgent、P1 映射 high，
 *  避免 PRD 导入生成的 33 条待办全部落成 normal，任务列表无法分辨先后。
 *  2026-11-27 P2：若执行卡只承接 P2/P3 需求，待办落 normal，不能借计划行的 P0/P1 伪装高优。 */
function taskPriorityOf(priority?: string): 'urgent' | 'high' | 'normal' {
  if (/p0/i.test(priority ?? '')) return 'urgent';
  if (/p1/i.test(priority ?? '')) return 'high';
  return 'normal';
}

function prdTaskPriorityOf(
  p: PrdImportPlanItem,
  reqByNo: Map<string, PrdTaskReqLookup>,
): 'urgent' | 'high' | 'normal' {
  const linked = (p.reqNos ?? []).map((no) => reqByNo.get(normalizedReqNoKey(no))).filter((x): x is PrdTaskReqLookup => !!x);
  if (linked.some((r) => /p0/i.test(r.priority ?? ''))) return 'urgent';
  if (linked.some((r) => /p1/i.test(r.priority ?? ''))) return 'high';
  if (linked.length > 0 && linked.every((r) => /p[23]/i.test(r.priority ?? ''))) return 'normal';
  return taskPriorityOf(p.priority);
}

/** 2026-11-17：隔离导入识别。只有测试数据目录 + 非生产端口才改写执行边界，
 *  生产/普通项目导入仍保留 PRD 原文里的 39877/39876 生产验收口径。 */
function isolatedTestPort(): string | null {
  const dataDir = (process.env.MTask_DATA_DIR ?? process.env.MTASK_DATA_DIR ?? '').replaceAll('\\', '/').toLowerCase();
  const port = (process.env.MTask_PORT ?? process.env.MTASK_PORT ?? '').trim();
  if (!dataDir.includes('mtask-test-data')) return null;
  if (!/^\d{2,5}$/.test(port) || port === '39877') return null;
  return port;
}

/** 2026-11-17：任务卡执行边界。隔离项目里 CodeBuddy 网关/部署类任务最容易误触生产端口，
 *  统一把「验证 39877/39876」改为当前测试端口，并追加 fake/mock 与禁止写生产的硬边界。
 *  T06325：正则保留旧标题里的 B0 作为兼容检索词，生成文案只出现可读通道名。 */
function applyIsolatedExecutionBoundary(p: { title: string; description?: string }): void {
  const port = isolatedTestPort();
  if (!port) return;
  const raw = (p.description ?? '').trim();
  let next = raw;
  if (/生产构建|部署验证/.test(p.title)) {
    next = next
      .replaceAll('39877/39876', port)
      .replaceAll(/\b39877\b/g, port)
      .replaceAll(/\b39876\b/g, port);
  }
  if (/B0|CodeBuddy 网关|网关|端到端|集成测试|生产构建|部署验证/i.test(`${p.title} ${next}`)
    && !next.includes('执行边界：隔离测试环境')) {
    next = `${next}\n执行边界：隔离测试环境使用 ${port} 端口与 fake/mock CodeBuddy 网关；禁止启动、写入或变更生产 39877/39876；真实 CodeBuddy 网关验收在发布前人工执行。`.trim();
  }
  if (next !== raw) p.description = next;
}

/** 2026-11-18：按任务类型/标题推断复杂度。骨架模式不要求模型输出 complexity，
 *  旧实现一律填 2 天，导致 31 条任务全部 2 天；这里给出可解释的 1~5 级基线。 */
function inferPrdComplexity(title: string, taskType?: string): number {
  const t = `${title} ${taskType ?? ''}`;
  if (taskType === 'test' || taskType === 'verify' || /测试|验收|回归|联调/.test(t)) {
    return /性能|压测|并发|吞吐|安全|迁移/.test(t) ? 4 : 3;
  }
  if (/性能|压测|并发|吞吐|安全|加密|权限|迁移|事务|兼容|回滚/.test(t)) return 4;
  if (taskType === 'design' || /设计|架构|协议|契约|模型|Schema|数据库|审计/.test(t)) return 3;
  if (/部署|发布|上线|运维|调度|服务|接口|API|后端/.test(t)) return 3;
  if (taskType === 'frontend' || /页面|界面|UI|按钮|菜单|卡片|图表|视图|配置/.test(t)) return 2;
  if (/文档|检查|核对|清单|说明|记录|文案/.test(t)) return 1;
  return 2;
}

/** 2026-11-17：按 mtask 计划输出标准钳制普通工作项工期。
 *  2026-11-18：改为按 complexity 差异化：
 *  - 模型显式给 >2 天时保留（3~5）；
 *  - 模型普遍输出 1/2 时按复杂度映射（1→1、2→2、3→3、4→4、5→5），不再全部压成 1/2 天。
 *  里程碑工期仍由子项包络自动汇总。 */
function normalizeNormalPlanDuration(p: {
  title: string;
  kind?: PlanKind;
  wbsCode?: string;
  durationDays?: number;
  estimateDays?: number;
  complexity?: number;
  taskType?: string;
}): void {
  const kind = resolvePrdKind(p.title, p.kind, p.wbsCode);
  if (kind !== 'normal') return;
  const raw = Number(p.durationDays ?? p.estimateDays ?? 0);
  // 2026-11-18：模型常把 normal 工期写成统一的 1/2 天；>2 才视为显式意图，1/2 交给复杂度映射。
  const explicit = Number.isFinite(raw) && raw > 2 ? Math.round(raw) : 0;
  const complexity = clampComplexity(p.complexity) ?? inferPrdComplexity(p.title, p.taskType);
  const mapped = complexity <= 1 ? 1 : complexity >= 3 ? complexity : 2;
  const days = Math.min(5, Math.max(1, explicit || mapped));
  p.durationDays = days;
  p.estimateDays = days;
}

/** 2026-11-17：描述里的「AC-01 至 AC-26」只是模型写的范围，必须与实际 acceptanceRefs 对齐。
 *  统一改成「任务关联的全部验收项（共 N 条）」，避免 26 条验收被误读成固定 3 条。 */
function rewriteAcceptanceRange(p: { description?: string; acceptanceRefs?: string[] }): void {
  const refs = p.acceptanceRefs ?? [];
  if (refs.length === 0) return;
  const range = /\bAC[-_.]?\d+\s*(?:至|~|—|-)\s*AC[-_.]?\d+/i;
  if (!range.test(p.description ?? '')) return;
  p.description = (p.description ?? '').replace(range, `任务关联的全部验收项（共 ${refs.length} 条）`);
}

/** 2026-11-17：全量验收类任务超过 9 条 AC 时自动拆成 2~3 张卡。
 *  目的：一条 26 AC 的验收卡无法在一轮执行中逐项闭环；拆卡后每张卡仍有独立验收范围。
 *  只在 prepare/parse 后处理阶段做确定性拆分，不依赖模型重新输出。 */
function splitOversizedAcceptancePlans(rows: PrdImportPlanItem[]): void {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const p = rows[i];
    const refs = p.acceptanceRefs ?? [];
    const kind = p.kind ?? resolvePrdKind(p.title, p.kind, p.wbsCode);
    if (kind !== 'normal' || refs.length <= 9 || !/全量|验收|回归/.test(p.title)) continue;
    const n = Math.min(3, Math.max(2, Math.ceil(refs.length / 9)));
    const buckets: string[][] = Array.from({ length: n }, () => []);
    refs.forEach((ref, idx) => {
      const bucket = Math.min(n - 1, Math.floor((idx * n) / refs.length));
      buckets[bucket].push(ref);
    });
    const nonAc = (p.reqNos ?? []).filter((no) => !refs.includes(no));
    const baseDuration = Math.max(1, Math.ceil((p.durationDays ?? 1) / n));
    const baseCode = (p.wbsCode ?? `${p.parentCode ?? 'M1'}.1`).trim();
    const splitRows = buckets.map((bucket, j) => ({
      ...p,
      title: `${p.title}（${j + 1}/${n}）`,
      description: p.description,
      durationDays: baseDuration,
      estimateDays: baseDuration,
      reqNos: [...new Set([...(j === 0 ? nonAc : []), ...bucket])],
      acceptanceRefs: bucket,
      kind: 'normal' as PlanKind,
      status: 'todo' as PlanStatus,
      wbsCode: `${baseCode}.${j + 1}`,
      phaseCode: p.parentCode,
      deliverable: `${(p.deliverable ?? p.title).trim()}（第${j + 1}组）`,
    }));
    rows.splice(i, 1, ...splitRows);
  }
}

function fillPlanDescription(
  p: { title: string; description?: string; wbsCode?: string; kind?: PlanKind; deliverable?: string; acceptanceRefs?: string[] },
  p2Refs?: Set<string>,
): void {
  rewriteAcceptanceRange(p);
  const raw = (p.description ?? '').trim();
  const kind = resolvePrdKind(p.title, p.kind, p.wbsCode);
  const deliverable = (p.deliverable ?? '').trim() || p.title;
  const acs = p.acceptanceRefs ?? [];
  const deferredAcs = p2Refs ? acs.filter((no) => p2Refs.has(normalizedReqNoKey(no))) : [];
  const activeAcs = p2Refs ? acs.filter((no) => !p2Refs.has(normalizedReqNoKey(no))) : acs;
  if (kind === 'milestone') {
    if (!/完成定义/.test(raw)) {
      p.description = `${raw} 完成定义：交付${deliverable}，其下全部子任务完成且相关 AC 验收通过。`.trim();
    }
    // 2026-11-27 P2：里程碑是汇总节点，不派生执行待办；在描述里显式标注，
    // 避免用户误以为 5 个里程碑漏建待办，也避免 AI 把阶段汇总当成可执行任务。
    if (!/汇总节点/.test(p.description ?? '')) {
      p.description = `${(p.description ?? '').trim()} 汇总节点：本阶段按子项进度与工期汇总，不派生执行待办。`.trim();
    }
    return;
  }
  const acText = activeAcs.length > 0
    ? (activeAcs.length <= 12 ? activeAcs.join('、') : `${activeAcs.slice(0, 6).join('、')} 等共 ${activeAcs.length} 条`)
    : '';
  const deferredText = deferredAcs.length > 0
    ? `${deferredAcs.join('、')} 属 P2/P3，仅登记核对，不纳入本轮验收`
    : '';
  const suffix: string[] = [];
  if (!/完成定义/.test(raw)) {
    const scope = [acText && `通过 ${acText} 验收`, deferredText].filter(Boolean).join('；');
    suffix.push(`完成定义：产出${deliverable}${scope ? `，${scope}` : ''}。`);
  }
  if (acText && !/验收(?:项|标准)?/.test(raw)) suffix.push(`验收项：${acText}。`);
  if (!/不包含|边界/.test(raw)) suffix.push('不包含 P2/P3 范围，边界以源章节为准。');
  if (suffix.length > 0) p.description = `${raw} ${suffix.join(' ')}`.trim();
}

/** 2026-11-17：执行卡厚度兜底——不再只对不足 50 字的行补，而是保证每条 normal 都有
 *  「完成定义 + 验收项 + 边界」。短描述仍补足，长描述已有完成定义则不重复。 */
function ensurePrdPlanDepth(drafts: PrdPlanDraft[]): void {
  splitOversizedAcceptancePlans(drafts as PrdImportPlanItem[]);
  for (const d of drafts) fillPlanDescription(d);
}

/**
 * 2026-11-27 P0：把导入行按「里程碑 → 其下任务」的 WBS 树展开顺序排序。
 *
 * 模型输出的 39 行通常把 5 个里程碑集中在数组开头、所有明细集中在末尾；`createBatch` 按数组顺序写
 * `sort_order`，计划页的里程碑汇总（`milestoneMeta`）按位置切片，于是前 4 个里程碑显示 Σ0 项、最后
 * 一个吞掉全部 36 项，用户读成「里程碑和任务未关联」——虽然 `deps.child` 边其实已写对。
 * 这里只重排数组（不改任何关联/工期），让落库 sort_order 与 WBS 展示层级一致；无 WBS 结构时保持原序。
 */
function orderPrdPlanRowsForWbs(rows: PrdImportPlanItem[]): void {
  const tree = deriveWbsTree(rows.map((p) => ({
    title: p.title,
    kind: resolvePrdKind(p.title, p.kind, p.wbsCode),
    wbsCode: p.wbsCode,
    parentCode: p.parentCode,
  })));
  if (!tree.hasStructure) return;
  const ordered: PrdImportPlanItem[] = [];
  const visited = new Set<number>();
  const visit = (i: number): void => {
    if (visited.has(i)) return;
    visited.add(i);
    const row = rows[i];
    if (!row) return;
    ordered.push(row);
    for (const child of tree.childrenOf[i] ?? []) visit(child);
  };
  for (const root of tree.roots) visit(root);
  // deriveWbsTree 的兜底不让任何一行丢父边；这里再补一次纯防御，避免异常数据漏行。
  for (let i = 0; i < rows.length; i += 1) visit(i);
  if (ordered.length !== rows.length) return;
  rows.splice(0, rows.length, ...ordered);
}

/**
 * 2026-11-27 P1：需求撞号顺延后，给计划/任务描述补一行「原编号 → 矩阵编号」对照。
 * 任务卡正文仍保留 PRD 原编号（便于回原文核对），但矩阵里已顺延为 REQ-120/AC-38 等；
 * 不补对照时用户会看到「描述写 AC-09、矩阵只有 AC-38」，误判成关联丢失。
 */
function appendPrdReqNoMapNotes(
  rows: PrdImportPlanItem[],
  reqNoMap: Array<{ from: string; to: string }>,
): void {
  const byFrom = new Map<string, string>();
  for (const m of reqNoMap) {
    if (!m.from || !m.to) continue;
    if (normalizedReqNoKey(m.from) !== normalizedReqNoKey(m.to)) {
      byFrom.set(normalizedReqNoKey(m.from), m.to);
    }
  }
  if (byFrom.size === 0) return;
  for (const p of rows) {
    if ((p.description ?? '').includes('矩阵编号对照：')) continue;
    const refs = [...new Set([...(p.reqNos ?? []), ...(p.acceptanceRefs ?? [])])];
    const changed = refs
      .map((ref) => ({ from: ref, to: byFrom.get(normalizedReqNoKey(ref)) }))
      .filter((x): x is { from: string; to: string } => !!x.to);
    if (changed.length === 0) continue;
    const note = `矩阵编号对照：${changed.map((x) => `${x.from}→${x.to}`).join('、')}（保留 PRD 原编号，便于与原文核对）`;
    p.description = `${(p.description ?? '').trim()}${(p.description ?? '').trim() ? '\n\n' : ''}${note}`;
  }
}

/**
 * 2026-11-17：importPrd / previewPrdImport 共用——先拆超载验收卡，再做需求覆盖兜底，
 *  最后把 acceptanceRefs 并入 reqNos（DB 关联字段）并补足 description。
 *  覆盖兜底必须在补描述之前，否则兜底新增的 reqNos 不会进入任务卡内嵌的需求/AC 原文。 */
function preparePrdImportPlanRows(
  rows: PrdImportPlanItem[],
  requirements?: Array<{ reqNo?: string; type?: string; priority?: string; sourceRef?: string; title?: string }>,
): void {
  // 2026-11-21：importPrd/previewPrdImport 都会调用本函数；预览阶段生成的覆盖卡会原样带回导入，
  // 导入再跑一次 ensure 就会生成重复卡。这里先移除模型/预览的覆盖卡，再统一重建一次，保证幂等。
  dropPrdCoveragePlans(rows as PrdCoveragePlan[]);
  dropUnbackedPrdAcceptancePlans(rows as PrdPlanDraft[]);
  splitOversizedAcceptancePlans(rows);
  if (requirements && requirements.length > 0) ensurePrdRequirementCoverage(requirements, rows, { autoFillGap: false });
  // 2026-11-21：重建后立即按唯一引用压缩；不能等到解析收口，否则导入路径会绕过压缩。
  compactPrdCoveragePlans(rows as PrdCoveragePlan[], (requirements ?? []) as PrdRequirementLite[]);
  // T09171/T09175：直接导入/预览不再用「需求承接验收」占位卡吞掉未覆盖 P0/P1；
  // 缺口保留给 validatePrdImportDraft 的覆盖质量门阻断（显式确认后才可放行）。
  // 2026-11-27 P1：先把描述里点到、但没挂进 reqNos 的原文编号补挂，再按 6 条上限拆卡；
  // 这样质量门看到的「描述引用」和「req_ids」始终同源。
  const p2Refs = new Set<string>();
  const p0Refs = new Set<string>();
  for (const r of requirements ?? []) {
    if (!r.reqNo) continue;
    const key = normalizedReqNoKey(r.reqNo);
    if (/p[23]/i.test(r.priority ?? '')) p2Refs.add(key);
    if (/p0/i.test(r.priority ?? '')) p0Refs.add(key);
  }
  syncPrdPlanLinksFromText(rows, requirements, p2Refs);
  // 2026-11-27 P1：无论解析/预览/直接 import 走哪条路径，最终落库前一张 normal 最多 6 条需求；
  // 超载卡按语义拆成续卡，禁止再出现「另有 25 条见矩阵」的兜底描述。
  splitOverloadedPrdPlans(rows, requirements);
  // 2026-12-05：拆卡会新增行，预览/导入路径也必须再过一次 45 条硬闸门；
  // 否则解析阶段 45 条、导入拆成 46 条，用户仍会在质量门被阻断。
  const quota = ensurePrdExecutableQuota(rows, p2Refs, p0Refs);
  if (!quota.converged) {
    console.warn(`[prd] 导入行可执行任务仍超限：${quota.remaining}/${PRD_PARSE_MAX_NORMALS}，交由质量门阻断`);
  }
  for (const p of rows) {
    p.kind = p.kind ?? resolvePrdKind(p.title, p.kind, p.wbsCode);
    p.description = stripDeferredPrdRefsFromText(p.description ?? '', p2Refs);
    p.reqNos = [...new Set([...(p.reqNos ?? []), ...(p.acceptanceRefs ?? [])])];
    fillPlanDescription(p, p2Refs);
    normalizeNormalPlanDuration(p);
    applyIsolatedExecutionBoundary(p);
  }
  // 2026-11-21：覆盖卡增删和 normal 工期归一都会改变里程碑子项集合/合计，必须在质量门前重算；
  // 否则解析预览里 M5=18、导入侧子项变成 24，质量门会误判为「源数据工期不符」而阻断正常导入。
  // ⚠ 顺序不能早于 normalizeNormalPlanDuration：1/2 天 normal 会被改写成 1~5 天，提前汇总必失真。
  const recomputedDurations = milestoneDurations(
    rows.map((p, i) => ({ kind: resolvePrdKind(p.title, p.kind, p.wbsCode), durationDays: p.durationDays, title: p.title, wbsCode: p.wbsCode, parentCode: p.parentCode })),
    (i) => isGapFillPlan({ title: rows[i]?.title, description: rows[i]?.description }),
  );
  for (let i = 0; i < rows.length; i += 1) {
    if (resolvePrdKind(rows[i].title, rows[i].kind, rows[i].wbsCode) !== 'milestone') continue;
    rows[i].durationDays = Math.max(1, recomputedDurations[i] ?? 1);
    rows[i].estimateDays = rows[i].durationDays;
  }
  // 2026-11-27 P0：落库/预览前按 WBS 树展开（里程碑后紧跟其明细），否则计划页按位置切片的里程碑汇总
  // 会把前 4 个阶段显示成 Σ0、最后一个吞下全部任务，视觉上就是「里程碑和任务未关联」。
  orderPrdPlanRowsForWbs(rows);
}


/** 2026-11-18：模型有时把「关联 REQ-008、REQ-010」写进任务描述，却把 reqNos 留空；
 *  这里只从描述/交付物中提取**已存在**的编号回填，避免产生空 req_ids 的「假孤儿」计划。 */
function hydratePlanReqNosFromText(requirements: PrdRequirementLite[], drafts: PrdCoveragePlan[]): void {
  const known = new Map<string, string>();
  for (const r of requirements) {
    if (r.reqNo) known.set(normalizedReqNoKey(r.reqNo), r.reqNo);
  }
  if (known.size === 0) return;
  const refRe = /(?:UX|UI|REQ|NFR|FR|EX|AC|R(?=[-_]))[-_. ]?[A-Za-z0-9][A-Za-z0-9._-]*/gi;
  for (const p of drafts) {
    if (resolvePrdKind(p.title, p.kind, p.wbsCode) !== 'normal') continue;
    if ((p.reqNos?.length ?? 0) > 0) continue;
    const text = `${p.title ?? ''}\n${p.description ?? ''}\n${p.deliverable ?? ''}`;
    const refs = new Set<string>();
    for (const m of text.matchAll(refRe)) {
      const hit = known.get(normalizedReqNoKey(m[0]));
      if (hit) refs.add(hit);
    }
    if (refs.size > 0) p.reqNos = [...refs];
  }
}

/** 2026-11-18：需求覆盖兜底——P0/P1 的 FR/NFR/EX 若未被任何 normal 挂接，
 *  优先按真实 sourceSection 找同章节任务，其次按标题/摘要语义找同域任务；
 *  仍找不到时进入独立的「需求追溯与覆盖核对」任务，避免所有未覆盖需求都堆到最后一条测试卡。
 *  P2/P3 需求不挂计划（按范围闸门只留在需求矩阵）。 */
function ensurePrdRequirementCoverage(
  requirements: PrdRequirementLite[],
  drafts: PrdCoveragePlan[],
  opts: { autoFillGap?: boolean } = {},
): void {
  hydratePlanReqNosFromText(requirements, drafts);
  // 先按「重平衡前」的关联快照判定真正的未覆盖需求；重平衡移除的低相关项不能被误算成孤儿。
  // T09172：审计/覆盖核对卡不是真实交付任务，不参与覆盖与承接容量计算。
  const normals = drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal' && !isAuditPlan(d));
  if (normals.length === 0) return;
  let normalCount = normals.length;
  const linked = new Set<string>();
  for (const p of normals) {
    for (const ref of p.reqNos ?? []) linked.add(normalizedReqNoKey(ref));
    for (const ref of p.acceptanceRefs ?? []) linked.add(normalizedReqNoKey(ref));
  }
  const uncovered = requirements.filter((r) =>
    /p[01]/i.test(r.priority ?? '')
    && !!r.reqNo
    && !linked.has(normalizedReqNoKey(r.reqNo)));
  // 2026-12-23：重平衡/排水只在解析收口（autoFillGap=true）执行——那时抽出的低相关项会被
  // autoFillGap 补成真实任务或归档。直接导入/预览（autoFillGap=false）再跑一次会把解析阶段已校验
  // 通过的「执行验收/verify」卡按标题相似度=0 抽空成仅覆盖核对卡，而前端质量门按同一批行判定
  // 「已覆盖」→ 前后端口径分叉：界面不给确认选项，接口却返回覆盖门阻断（T09225 实测 AC-11/11b/13）。
  // 导入期超载行交给后置 splitOverloadedPrdPlans 拆成续卡（真实任务），不丢真实覆盖。
  const pending: PrdRequirementLite[] = opts.autoFillGap
    ? [...rebalanceOverloadedPrdPlans(requirements, drafts), ...drainOverloadedPrdPlans(requirements, drafts)]
    : [];
  const seenPending = new Set(pending.map((r) => normalizedReqNoKey(r.reqNo ?? '')).filter(Boolean));
  /** 2026-11-22：P0 的唯一出路是真实现/验收任务。依次尝试同章节、语义、验收任务；
   *  都没有时新建一条实现/验收任务；真实任务配额已满则挂到最空的真实任务。 */
  const attachP0ToReal = (r: PrdRequirementLite): boolean => {
    const rs = usableSourceSection(r.sourceRef);
    let target: PrdCoveragePlan | undefined;
    if (rs) {
      target = normals.find((p) => {
        const ps = usableSourceSection(p.sourceSection);
        return !!ps && (ps.includes(rs) || rs.includes(ps));
      });
    }
    if (!target) target = findPrdSemanticTarget(r, normals, undefined, true)?.target;
    if (!target && (r.type ?? '').toUpperCase() === 'AC') {
      target = [...normals]
        .filter((p) => p.taskType === 'test' || p.taskType === 'verify')
        .sort((a, b) => prdPlanReqKeys(a).length - prdPlanReqKeys(b).length)[0];
    }
    if (target) {
      if (r.reqNo && !(target.reqNos ?? []).includes(r.reqNo)) {
        target.reqNos = [...(target.reqNos ?? []), r.reqNo];
      }
      return true;
    }
    if (normalCount < PRD_PARSE_MAX_NORMALS) {
      if ((r.type ?? '').toUpperCase() === 'AC') createPrdAcceptancePlan(drafts, [r]);
      else createPrdRequirementPlan(drafts, r);
      normalCount += 1;
      return true;
    }
    const fallback = [...normals].sort((a, b) => prdPlanReqKeys(a).length - prdPlanReqKeys(b).length)[0];
    if (fallback && r.reqNo && !(fallback.reqNos ?? []).includes(r.reqNo)) {
      fallback.reqNos = [...(fallback.reqNos ?? []), r.reqNo];
      return true;
    }
    return false;
  };
  // 重平衡/排水带出的 P0 也可能只剩覆盖卡；先给它们找真实任务，找得到的就从 pending 移除。
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    if (opts.autoFillGap && /p0/i.test(pending[i].priority ?? '') && attachP0ToReal(pending[i])) pending.splice(i, 1);
  }
  for (const r of uncovered) {
    // 重平衡阶段已进入覆盖队列的需求不重复处理。
    if (seenPending.has(normalizedReqNoKey(r.reqNo ?? ''))) continue;
    // T09171/T09175：直接导入/预览（autoFillGap=false）不把未覆盖需求偷挂到不相关真实任务上，
    // 统一留给覆盖核对卡承载并由覆盖质量门阻断；自动补真实任务只在解析主流程执行。
    if (!opts.autoFillGap) {
      pending.push(r);
      seenPending.add(normalizedReqNoKey(r.reqNo ?? ''));
      continue;
    }
    const isP0 = /p0/i.test(r.priority ?? '');
    const rs = usableSourceSection(r.sourceRef);
    let target: PrdCoveragePlan | undefined;
    if (rs) {
      target = normals.find((p) => {
        const ps = usableSourceSection(p.sourceSection);
        return !!ps && (ps.includes(rs) || rs.includes(ps));
      });
    }
    if (!target) target = findPrdSemanticTarget(r, normals, undefined, isP0)?.target;
    // AC 没有语义命中时，优先落到验收/测试任务；仍没有合适承接才进入覆盖核对。
    if (!target && (r.type ?? '').toUpperCase() === 'AC') {
      target = [...normals]
        .filter((p) => p.taskType === 'test' || p.taskType === 'verify')
        .sort((a, b) => prdPlanReqKeys(a).length - prdPlanReqKeys(b).length)
        .find((p) => prdPlanReqKeys(p).length < PRD_MAX_REQS_PER_NORMAL);
    }
    if (!target) {
      // 2026-11-22：P0 不能退化成覆盖核对卡。优先新建可执行实现任务；真实任务配额已满时，
      // 挂到当前最空的真实任务（允许单卡关联超过 6 条，质量门只告警），而不是制造假覆盖。
      // T09172：解析主流程开启 autoFillGap，对未被真实任务覆盖的 P0/P1 确定性补拆真实实现/验收任务。
      if (isP0 || opts.autoFillGap) {
        if (normalCount < PRD_PARSE_MAX_NORMALS) {
          if ((r.type ?? '').toUpperCase() === 'AC') createPrdAcceptancePlan(drafts, [r]);
          else createPrdRequirementPlan(drafts, r);
          normalCount += 1;
          continue;
        }
        const fallback = [...normals].sort((a, b) => prdPlanReqKeys(a).length - prdPlanReqKeys(b).length)[0];
        if (fallback && r.reqNo && !(fallback.reqNos ?? []).includes(r.reqNo)) {
          fallback.reqNos = [...(fallback.reqNos ?? []), r.reqNo];
          continue;
        }
      }
      pending.push(r);
      seenPending.add(normalizedReqNoKey(r.reqNo ?? ''));
      continue;
    }
    // 2026-11-18：兜底指派也必须按 reqNos ∪ acceptanceRefs 检查容量，
    // 否则「先排水、后补未覆盖」仍可能把第 7/8 条塞回同一张卡（最新一轮 8 条即此路径）。
    // 2026-11-22：P0 例外——宁可让一张真实卡关联 7 条并告警，也不能把 P0 丢进覆盖核对卡。
    if (prdPlanReqKeys(target).length >= PRD_MAX_REQS_PER_NORMAL && !isP0 && !opts.autoFillGap) {
      const key = normalizedReqNoKey(r.reqNo ?? '');
      if (key && !seenPending.has(key)) {
        seenPending.add(key);
        pending.push(r);
      }
      continue;
    }
    // T09172：autoFillGap 模式下容量已满不把缺口丢给覆盖核对卡：新建真实任务（配额已满则挂最空真实任务）。
    if (prdPlanReqKeys(target).length >= PRD_MAX_REQS_PER_NORMAL && opts.autoFillGap) {
      if (normalCount < PRD_PARSE_MAX_NORMALS) {
        if ((r.type ?? '').toUpperCase() === 'AC') createPrdAcceptancePlan(drafts, [r]);
        else createPrdRequirementPlan(drafts, r);
        normalCount += 1;
      } else {
        const fallback = [...normals].sort((a, b) => prdPlanReqKeys(a).length - prdPlanReqKeys(b).length)[0];
        if (fallback && r.reqNo && !(fallback.reqNos ?? []).includes(r.reqNo)) {
          fallback.reqNos = [...(fallback.reqNos ?? []), r.reqNo];
        }
      }
      continue;
    }
    if (r.reqNo && !(target.reqNos ?? []).includes(r.reqNo)) target.reqNos = [...(target.reqNos ?? []), r.reqNo];
  }
  // 覆盖核对任务按 4 条一组拆分；每条任务都显式写 reqNos，AC 同时进 acceptanceRefs。
  // T09172：解析主流程开启 autoFillGap 时，仍未落地的 P0/P1 缺口确定性生成真实实现/验收任务，
  // 不再只塞进「需求追溯与覆盖核对」卡（覆盖卡不得吞掉交付缺口）。
  if (opts.autoFillGap && pending.length > 0) {
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      const r = pending[i];
      if (!/p[01]/i.test(r.priority ?? '') || !r.reqNo) continue;
      let attached = false;
      if (normalCount < PRD_PARSE_MAX_NORMALS) {
        if ((r.type ?? '').toUpperCase() === 'AC') createPrdAcceptancePlan(drafts, [r]);
        else createPrdRequirementPlan(drafts, r);
        normalCount += 1;
        attached = true;
      } else {
        const fallback = [...drafts]
          .filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal' && !isAuditPlan(d))
          .sort((a, b) => prdPlanReqKeys(a).length - prdPlanReqKeys(b).length)[0];
        if (fallback && !(fallback.reqNos ?? []).includes(r.reqNo)) {
          fallback.reqNos = [...(fallback.reqNos ?? []), r.reqNo];
          attached = true;
        }
      }
      if (attached) pending.splice(i, 1);
    }
  }
  for (let i = 0; i < pending.length; i += PRD_COVERAGE_GROUP_SIZE) {
    const group = pending.slice(i, i + PRD_COVERAGE_GROUP_SIZE);
    if (group.length === 0) continue;
    createPrdCoveragePlan(drafts, group);
  }
}

export const PlanService = {
  /** T01058-FR1.3：就绪任务推荐——依赖满足（serial 前置已完成；parallel 不阻塞）或无 deps 的普通执行行；
   *  携带关联待办编号（linked_task_id → tasks.task_no）供「现在做这个」卡片跳转定位。
   *  T01284：判定改为与排水链路（TaskService.readyAndOrder）共用 util/planDeps，避免「推荐说未就绪、排水说就绪」。 */
  readyTasks(projectId: string, limit = 3): Array<{ id: string; title: string; duration_days: number; complexity: number | null; start_date: string; task_no: string | null }> {
    const db = getDb();
    const rows = db.prepare(
      `SELECT id, title, duration_days, complexity, start_date, sort_order, deps, linked_task_id
         FROM plan_tasks WHERE project_id = ? AND archived = 0 AND kind = 'normal' AND status NOT IN ('done','blocked')
        ORDER BY start_date, sort_order`,
    ).all(projectId) as Array<{ id: string; title: string; duration_days: number; complexity: number | null; start_date: string; sort_order: number; deps: string | null; linked_task_id: string | null }>;
    const statusById = new Map(
      (db.prepare('SELECT id, status FROM plan_tasks WHERE project_id = ? AND archived = 0').all(projectId) as Array<{ id: string; status: string }>)
        .map((r) => [r.id, r.status]),
    );
    const taskNoById = new Map(
      (db.prepare("SELECT id, task_no FROM tasks WHERE archived = 0 AND task_no IS NOT NULL").all() as Array<{ id: string; task_no: string }>)
        .map((r) => [r.id, r.task_no]),
    );
    const out: Array<{ id: string; title: string; duration_days: number; complexity: number | null; start_date: string; task_no: string | null }> = [];
    for (const r of rows) {
      if (!depsSatisfied(parsePlanDeps(r.deps), statusById)) continue;
      out.push({ id: r.id, title: r.title, duration_days: r.duration_days, complexity: r.complexity, start_date: r.start_date, task_no: r.linked_task_id ? taskNoById.get(r.linked_task_id) ?? null : null });
      if (out.length >= limit) break;
    }
    return out;
  },

  /** 活跃计划列表（排除已归档；归档条目走 listArchived，T00442 语义：删除=归档） */
  list(projectId: string): PlanTaskRow[] {    const rows = getDb().prepare(
      `SELECT p.*, t.title AS linked_task_title
       FROM plan_tasks p LEFT JOIN tasks t ON t.id = p.linked_task_id
       WHERE p.project_id = ? AND p.archived = 0 AND COALESCE(p.history_at, '') = '' ORDER BY p.sort_order`,
    ).all(projectId) as Array<PlanTaskRow & { linked_task_title: string | null }>;
    return rows.map((r) => ({
      ...r,
      linked_task_missing: r.linked_task_id != null && r.linked_task_title == null,
    }));
  },

  /**
   * 归档计划列表（含项目名）——供「归档」菜单的恢复/彻底删除操作（T00442 扩展）。
   * T02284：支持 keyword（标题/项目名，与归档页原本地过滤同口径）、projectId 服务端筛选与 limit/offset 分页。
   * ⚠ 缺省 limit=全量：MCP（mtask_list_plans 归档分支）与 `scripts/verify-t01874.mjs` 依赖不带分页参数的全量语义。
   */
  listArchived(opts: { keyword?: string; projectId?: string; limit?: number; offset?: number } = {}): Array<PlanTaskRow & { project_name: string }> {
    const where = ['p.archived = 1'];
    const values: unknown[] = [];
    if (opts.projectId) { where.push('p.project_id = ?'); values.push(opts.projectId); }
    if (opts.keyword) {
      // 转义 LIKE 通配符（%/_），让搜索词按字面匹配（与 TaskService.buildTaskFilter 同规则）
      const kw = `%${opts.keyword.replaceAll(/[%_]/g, (m) => '\\' + m)}%`;
      where.push(String.raw`(p.title LIKE ? ESCAPE '\' OR pr.name LIKE ? ESCAPE '\')`);
      values.push(kw, kw);
    }
    let sql = `SELECT p.*, pr.name AS project_name, t.title AS linked_task_title
       FROM plan_tasks p
       JOIN projects pr ON pr.id = p.project_id
       LEFT JOIN tasks t ON t.id = p.linked_task_id
       WHERE ${where.join(' AND ')} ORDER BY p.archived_at DESC, p.project_id, p.sort_order`;
    if (opts.limit) {
      sql += ' LIMIT ? OFFSET ?';
      values.push(opts.limit, opts.offset ?? 0);
    }
    return getDb().prepare(sql).all(...values) as Array<PlanTaskRow & { project_name: string; linked_task_title: string | null }>;
  },

  /** T02284：与 listArchived 同一套过滤条件的总数（归档页服务端分页的「共 N 条」） */
  countArchived(opts: { keyword?: string; projectId?: string } = {}): number {
    const where = ['p.archived = 1'];
    const values: unknown[] = [];
    if (opts.projectId) { where.push('p.project_id = ?'); values.push(opts.projectId); }
    if (opts.keyword) {
      const kw = `%${opts.keyword.replaceAll(/[%_]/g, (m) => '\\' + m)}%`;
      where.push(String.raw`(p.title LIKE ? ESCAPE '\' OR pr.name LIKE ? ESCAPE '\')`);
      values.push(kw, kw);
    }
    const row = getDb().prepare(
      `SELECT COUNT(*) AS n
       FROM plan_tasks p
       JOIN projects pr ON pr.id = p.project_id
       WHERE ${where.join(' AND ')}`,
    ).get(...values) as { n: number };
    return row.n;
  },

  get(id: string): PlanTaskRow | null {
    return (getDb().prepare('SELECT * FROM plan_tasks WHERE id = ?').get(id) as PlanTaskRow | undefined) ?? null;
  },

  /** 新建：追加到序列尾部；首任务用传入 start_date 作锚点，否则全量重排 */
  create(input: { projectId: string; title: string; description?: string; startDate?: string; durationDays?: number; assignee?: string; status?: PlanStatus; kind?: string }): PlanTaskRow {
    const db = getDb();
    const title = String(input.title ?? '').trim();
    if (!title) throw new Error('标题必填');
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(input.projectId)) throw new Error('项目不存在');
    const status = PLAN_STATUSES.has(input.status as PlanStatus) ? (input.status as PlanStatus) : 'todo';
    const duration = Math.max(1, Math.floor(Number(input.durationDays) || 1));
    const maxOrder = (db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM plan_tasks WHERE project_id = ? AND archived = 0').get(input.projectId) as { m: number }).m;
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    // T00764 顺带修复（T00561 引入的缺陷）：非首条计划 start 误置空串 → refreshTaskEnd 抛「日期格式非法」，
    // 同项目第二条计划经 POST /plans 无法创建。各行独立语义下 startDate 恒被尊重，缺省今天。
    let start = input.startDate && dateRe.test(input.startDate) ? input.startDate : fmt(new Date());
    const id = uuid();
    const t = now();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO plan_tasks (id, project_id, title, description, start_date, end_date, duration_days,
           progress, status, assignee, sort_order, linked_task_id, kind, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?, ?, ?)`,
      ).run(id, input.projectId, title, input.description ?? '', start, start, duration, status, input.assignee ?? '', maxOrder + 1, (input as { kind?: string }).kind ?? 'normal', t, t);
      // T00561：去掉默认串行依赖——新任务保持自身日期，不重排他人；显式依赖者（若引用新任务）传播
      refreshTaskEnd(db, id, start, duration);
      // T03186：以 done 状态新建的行同样要有完成时刻，否则燃尽把它算成「未开始就已完成」以外的值
      touchCompletedAt(db, id, status);
    })();
    const created = this.get(id)!;
    try { WebhookService.onPlanEvent(created.status === 'done' ? 'plan.done' : 'plan.created', created); } catch { /* noop */ }
    return created;
  },

  /** 更新：标题/描述/工期/进度/状态/负责人/需求关联；开始日与工期变化会触发从该任务起的时间线重排 */
  update(id: string, patch: { title?: string; description?: string; startDate?: string; durationDays?: number; progress?: number; status?: PlanStatus; assignee?: string; color?: string; deps?: string; kind?: string; reqIds?: string[]; complexity?: number }): PlanTaskRow | null {
    const db = getDb();
    const row = this.get(id);
    if (!row) return null;
    const title = patch.title === undefined ? row.title : String(patch.title).trim();
    if (!title) throw new Error('标题必填');
    const auditPlan = row.audit_only === 1 || isAuditPlanTitle(row.title);
    const oldReqIds = parseLinkIds(row.req_ids);
    const duration = patch.durationDays === undefined ? row.duration_days : Math.max(1, Math.floor(Number(patch.durationDays) || 1));
    let status = row.status;
    let linkedTaskId = row.linked_task_id;
    // reqIds 是全量替换而非追加：调用方通常在纠正错挂/拆分验收职责，追加会让旧关联永远清不掉。
    // 编号统一经项目内需求行解析，未知编号显式失败，避免静默制造孤儿引用。
    let nextReqIds: string[] | undefined;
    if (patch.reqIds !== undefined) {
      const reqRows = db.prepare('SELECT id, req_no FROM prd_requirements WHERE project_id = ? AND archived = 0').all(row.project_id) as
        Array<{ id: string; req_no: string | null }>;
      const byNo = new Map<string, string>();
      for (const r of reqRows) if (r.req_no) byNo.set(normalizedReqNoKey(r.req_no), r.id);
      const resolved: string[] = [];
      const unknown: string[] = [];
      for (const raw of patch.reqIds) {
        const value = String(raw ?? '').trim();
        if (!value) continue;
        const hit = reqRows.some((r) => r.id === value) ? value : byNo.get(normalizedReqNoKey(value));
        if (!hit) unknown.push(value);
        else if (!resolved.includes(hit)) resolved.push(hit);
      }
      if (unknown.length > 0) throw new Error(`需求编号不存在或不属于本项目：${unknown.slice(0, 8).join('、')}`);
      nextReqIds = resolved;
    }
    db.transaction(() => {
      if (nextReqIds !== undefined) {
        const reqIdsJson = nextReqIds.length > 0 ? JSON.stringify(nextReqIds) : null;
        db.prepare('UPDATE plan_tasks SET req_ids = ?, updated_at = ? WHERE id = ?').run(reqIdsJson, now(), id);
        // 镜像待办与计划必须同源；只改计划会让矩阵两侧读数和后续需求状态派生不一致。
        if (linkedTaskId) {
          db.prepare('UPDATE tasks SET req_ids = ?, updated_at = ? WHERE id = ?').run(reqIdsJson, now(), linkedTaskId);
        }
      }
      // 状态变更先落列，再同步关联待办（同步读取最新 plan 状态）
      if (patch.status !== undefined && PLAN_STATUSES.has(patch.status)) status = patch.status;
      db.prepare(
        `UPDATE plan_tasks SET title = ?, description = ?, start_date = ?, duration_days = ?,
           progress = ?, status = ?, assignee = ?, color = ?, deps = ?, kind = ?, complexity = ?, updated_at = ? WHERE id = ?`,
      ).run(
        title,
        patch.description ?? row.description,
        patch.startDate ?? row.start_date,
        duration,
        patch.progress === undefined ? row.progress : Math.min(100, Math.max(0, Math.floor(Number(patch.progress) || 0))),
        status,
        patch.assignee ?? row.assignee,
        patch.color ?? (row.color ?? ''),
        patch.deps ?? (row.deps ?? ''),
        patch.kind ?? (row.kind ?? 'normal'),
        patch.complexity === undefined ? row.complexity : clampComplexity(patch.complexity),
        now(),
        id,
      );
      // T03186（PRD PM-201④ 燃尽实际线）：完成时刻只在迁入 done 时落、迁出 done 时清。
      // 不复用 updated_at——任意编辑（改标题/工期）都会刷新它，拿它当完成时间会让燃尽线随无关改动跳变。
      touchCompletedAt(db, id, status);
      // T00561：去掉默认串行链——变更只影响本任务（end 重算），仅显式配置依赖的任务联动传播
      const cur = this.get(id)!;
      db.prepare('UPDATE plan_tasks SET end_date = ? WHERE id = ?')
        .run(calcEndDate(cur.start_date, cur.duration_days, loadCalendar()), id);
      rescheduleDependents(db, row.project_id, id);
      // T01704：子任务日期/工期变动后，父里程碑按子任务包络收口（止期不再晚于其子任务）。
      // T02090：一行可有多个 child 归属（脏数据/手动挂接），遍历全部父里程碑（旧实现只取第一个）
      for (const pid of new Set(childParentIds(row.deps ?? ''))) recalcMilestoneEnvelope(db, pid);
      if (patch.deps !== undefined) {
        for (const pid of new Set(childParentIds(patch.deps))) recalcMilestoneEnvelope(db, pid);
      }
      // T02090：里程碑进度聚合——本次变更若涉及状态/进度/deps，受影响里程碑按子项 done 数重算。
      // 聚合权威：人工 PATCH 里程碑 status/progress 后，若仍有子项则以子项实况为准
      // （T02042 红线「先把里程碑标完成会让后续进度失去意义」的守卫）。
      if (patch.status !== undefined || patch.progress !== undefined || patch.deps !== undefined) {
        for (const msId of affectedMilestones(row, patch)) recalcMilestoneProgress(db, msId);
      }
      // 审计/覆盖核对计划不向待办传播状态（T09173）；
      // 非审计计划兼容 linked_task_id 同步，且只同步真实待办（不驱动审计待办）。
      if (linkedTaskId && !auditPlan) {
        db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND COALESCE(audit_only, 0) = 0').run(taskStatusForPlan(status), now(), linkedTaskId);
      }
      if (!auditPlan) {
        // T01266：需求追溯维度（req_ids）关联待办的同步（矩阵关联场景）。
        // 仅当本次确实变更了计划状态才传播，避免普通字段编辑（标题/工期等）误触待办回退。
        if (patch.status !== undefined && PLAN_STATUSES.has(patch.status)) {
          const planReqIds = nextReqIds ?? oldReqIds;
          if (planReqIds.length > 0) syncReqLinkedTasks(db, row.project_id, planReqIds, status);
        }
        // T09173 走查：reqIds 全量替换时，被移除旧需求共享的待办要按剩余覆盖关系重算，
        // 否则旧需求已无完成计划承接，其待办却永久停在 done。
        const removedReqIds = nextReqIds === undefined ? [] : oldReqIds.filter((x) => !nextReqIds.includes(x));
        if (removedReqIds.length > 0) rederiveReqLinkedTasks(db, row.project_id, removedReqIds);
      }
      // T02087：需求状态随计划完成度派生；被移除的旧关联也要重算，否则状态可能停留在 doing。
      if (nextReqIds !== undefined) {
        syncReqStatuses(db, row.project_id, [...new Set([...oldReqIds, ...nextReqIds])]);
      } else if (patch.status !== undefined && PLAN_STATUSES.has(patch.status)) {
        syncReqStatuses(db, row.project_id, oldReqIds);
      }
    })();
    const updated = this.get(id);
    // T03196：迁入 done 发 plan.done，其余变更发 plan.updated
    if (updated) {
      const type = updated.status === 'done' && row.status !== 'done' ? 'plan.done' : 'plan.updated';
      try { WebhookService.onPlanEvent(type, updated); } catch { /* noop */ }
    }
    return updated;
  },

  /** 归档（原「删除」语义，T00442 扩展）：软删——从时间线移除并衔接重排，可在归档菜单恢复。
   *  T02090：归档会改变父里程碑的子项分母（done 子项被移出 → 进度可能回落），故重算父里程碑。 */
  archive(id: string): boolean {
    const db = getDb();
    const row = this.get(id);
    if (!row || row.archived) return false;
    db.transaction(() => {
      db.prepare('UPDATE plan_tasks SET archived = 1, archived_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), id);
      recalcMilestonesOfChild(db, id);
    })();
    notifyChange('plans');
    const afterArchive = this.get(id);
    if (afterArchive) { try { WebhookService.onPlanEvent('plan.updated', afterArchive); } catch { /* noop */ } }
    return true;
  },

  /** 恢复：取消归档并插回原排序位衔接重排（前序取恢复位之前最近的未归档任务）。
   *  T02090：恢复即子项重新计入分母，同样重算父里程碑。 */
  restore(id: string): boolean {
    const db = getDb();
    const row = this.get(id);
    if (!row?.archived) return false;
    db.transaction(() => {
      db.prepare('UPDATE plan_tasks SET archived = 0, archived_at = NULL, updated_at = ? WHERE id = ?').run(now(), id);
      recalcMilestonesOfChild(db, id);
    })();
    notifyChange('plans');
    const afterRestore = this.get(id);
    if (afterRestore) { try { WebhookService.onPlanEvent('plan.updated', afterRestore); } catch { /* noop */ } }
    return true;
  },

  /** 彻底删除的连带影响预览（T01874）：删除不可逆，前端确认文案须先写明连带条数。只读，不落库 */
  purgeImpact(id: string): { strippedTasksArchived: number; strippedReqLinks: number } {
    const db = getDb();
    const row = db.prepare('SELECT id, title, req_ids, linked_task_id FROM plan_tasks WHERE id = ?').get(id) as PurgePlanRow | undefined;
    if (!row) return { strippedTasksArchived: 0, strippedReqLinks: 0 };
    return { strippedTasksArchived: derivedTaskOfPurgedPlan(db, row) ? 1 : 0, strippedReqLinks: countLiveReqLinks(db, row.req_ids) };
  },

  /**
   * 彻底删除（归档菜单专用）：物理删除行；已归档行不参与时间线，无需重排。
   * T01874：连带把「仅由该计划派生」的孤儿待办一并归档（不删数据，与「待办删除=归档」同口径，可在归档菜单还原），
   * 并回传破坏面 { strippedTasksArchived, strippedReqLinks }——原实现只返回 boolean，
   * 待办变孤儿、矩阵「已关联计划」列少一条这两处变化全静默（用户报的「RTM 关联需求记录消失」有一半是这个）。
   */
  purge(id: string): { deleted: boolean; reason?: 'not_found' | 'not_archived'; strippedTasksArchived: number; strippedReqLinks: number } {
    const db = getDb();
    const row = db.prepare('SELECT id, title, req_ids, linked_task_id, archived FROM plan_tasks WHERE id = ?').get(id) as
      (PurgePlanRow & { archived: number }) | undefined;
    // P2-8：区分「不存在」与「未归档」——旧实现对两者都回 { deleted:false } + 200，
    // 调用方无法判断是幂等成功还是被拒绝（未归档行被静默保留，用户以为删掉了）。
    if (!row) return { deleted: false, reason: 'not_found', strippedTasksArchived: 0, strippedReqLinks: 0 };
    if (!row.archived) return { deleted: false, reason: 'not_archived', strippedTasksArchived: 0, strippedReqLinks: 0 };
    const derivedTaskId = derivedTaskOfPurgedPlan(db, row);
    const strippedReqLinks = countLiveReqLinks(db, row.req_ids);
    let deleted = false;
    db.transaction(() => {
      deleted = db.prepare('DELETE FROM plan_tasks WHERE id = ? AND archived = 1').run(id).changes > 0;
      if (deleted && derivedTaskId) ArchiveService.archive([derivedTaskId]);
    })();
    if (deleted && derivedTaskId) notifyChange('tasks');
    return { deleted, strippedTasksArchived: deleted && derivedTaskId ? 1 : 0, strippedReqLinks };
  },

  /**
   * 拖拽排序（T00459）：前端传拖拽后的完整 id 顺序，事务内校验覆盖一致后重写 sort_order
   * （0..n 连续化），再全量重排时间线。仅接受活跃计划，防止把归档行卷入。
   */
  reorder(projectId: string, orderedIds: string[]): { reordered: number } {
    if (!getDb().prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('项目不存在');
    const active = getDb().prepare(
      "SELECT id FROM plan_tasks WHERE project_id = ? AND archived = 0 ORDER BY sort_order",
    ).all(projectId) as Array<{ id: string }>;
    const activeIds = new Set(active.map((r) => r.id));
    if (orderedIds.length !== activeIds.size || !orderedIds.every((id) => activeIds.has(id))) {
      throw new Error('orderedIds 必须与当前活跃计划一一对应（数量与成员一致）');
    }
    // 首个顺序变化的位置：之前的行顺序未变 → 其日期链完全不受影响，无需重排（原实现无条件 rescheduleAll）
    const before = active.map((r) => r.id);
    let firstChanged = 0;
    while (firstChanged < orderedIds.length && orderedIds[firstChanged] === before[firstChanged]) firstChanged++;
    if (firstChanged >= orderedIds.length) return { reordered: orderedIds.length }; // 顺序一致，无副作用
    const db = getDb();
    const t = now();
    db.transaction(() => {
      const upd = db.prepare('UPDATE plan_tasks SET sort_order = ?, updated_at = ? WHERE id = ?');
      orderedIds.forEach((id, i) => upd.run(i, t, id));
      // 从首个变化位置起衔接：锚点取该位置前一行的结束日；位置 0 变化时保留首行自身 start_date
      // T00561：排序仅改展示顺序，不再联动日期（去默认串行链）
    })();
    return { reordered: orderedIds.length };
  },

  /**
   * 通用需求 → 计划草稿（PRD INT-5）：把通用需求条目转为计划任务（追加到目标项目计划尾部）。
   * 标题带 [需求] 前缀；同项目查重（同标题已存在则复用既有行，不再返回 400）。
   */
  createFromReq(reqEntryId: string, projectId: string): { plan: PlanTaskRow; reused: boolean } {
    const db = getDb();
    const entry = db.prepare('SELECT title, content FROM req_entries WHERE id = ?').get(reqEntryId) as { title: string; content: string } | undefined;
    if (!entry) throw new Error('通用需求不存在');
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('目标项目不存在');
    const dup = db.prepare(
      "SELECT id FROM plan_tasks WHERE project_id = ? AND title = ? AND archived = 0",
    ).get(projectId, `[需求] ${entry.title}`) as { id: string } | undefined;
    if (dup) {
      const existing = this.get(dup.id);
      if (existing) return { plan: existing, reused: true };
    }
    // T00555 / PRD INT-5：来源标注——描述首行标注来源通用需求，便于计划侧溯源
    this.createBatch(projectId, [{ title: `[需求] ${entry.title}`, description: `来源：通用需求「${entry.title}」\n\n${entry.content ?? ''}` }]);
    return { plan: this.list(projectId).at(-1)!, reused: false };
  },

  /**
   * 任意位置插入（T00459）：在指定行之后插入新计划任务——
   * 事务内后续行 sort_order+1 顺移、新行插入 after+1、全量重排时间线（新行无日期由锚点推导）。
   */
  insertAfter(afterId: string, title: string, description?: string): PlanTaskRow {
    const db = getDb();
    const after = this.get(afterId);
    if (!after || after.archived) throw new Error('插入位置任务不存在或已归档');
    const trimmed = title.trim();
    if (!trimmed) throw new Error('标题必填');
    const id = uuid();
    const t = now();
    db.transaction(() => {
      db.prepare('UPDATE plan_tasks SET sort_order = sort_order + 1 WHERE project_id = ? AND archived = 0 AND sort_order > ?')
        .run(after.project_id, after.sort_order);
      const start = fmt(new Date());
      db.prepare(
        `INSERT INTO plan_tasks (id, project_id, title, description, start_date, end_date, duration_days,
           progress, status, assignee, sort_order, linked_task_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, 0, 'todo', '', ?, NULL, ?, ?)`,
      ).run(id, after.project_id, trimmed, description ?? '', start, start, after.sort_order + 1, t, t);
      // T00561：新插入行保持自身日期（今天起 1 天），不重排后续
      refreshTaskEnd(db, id, start, 1);
    })();
    return this.get(id)!;
  },

  /**

  /** 关联待办：同项目校验 + 按当前计划状态立即同步该待办状态 */
  linkTodo(id: string, taskId: string | null): PlanTaskRow | null {
    const db = getDb();
    const row = this.get(id);
    if (!row) return null;
    if (taskId) {
      const task = db.prepare('SELECT id, project_id FROM tasks WHERE id = ?').get(taskId) as { project_id: string } | undefined;
      if (!task) throw new Error('待办任务不存在');
      if (task.project_id !== row.project_id) throw new Error('仅可关联同项目的待办任务');
    }
    db.transaction(() => {
      db.prepare('UPDATE plan_tasks SET linked_task_id = ?, updated_at = ? WHERE id = ?').run(taskId, now(), id);
      if (taskId) {
        db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?').run(taskStatusForPlan(row.status), now(), taskId);
      }
    })();
    return this.get(id);
  },

  /** 由计划任务创建新待办（接收计划标题/描述），并直接关联。
   *  T00445 教训：多渠道创建易产生重复待办——创建前查同项目同标题，已存在则直接关联既有任务。 */
  createLinkedTodo(id: string): { plan: PlanTaskRow; taskId: string; reused: boolean } {
    const db = getDb();
    const row = this.get(id);
    if (!row) throw new Error('计划任务不存在');
    if (row.linked_task_id) throw new Error('已关联待办，请先解除关联');
    // 同项目查重：规范化标题一致的待办视为已存在，直接关联（避免重复创建）
    const exist = db.prepare('SELECT id FROM tasks WHERE project_id = ? AND REPLACE(title, char(10), \'\') = ? LIMIT 1')
      .get(row.project_id, `[计划] ${row.title}`) as { id: string } | undefined;
    const t = now();
    if (exist) {
      db.transaction(() => {
        db.prepare('UPDATE plan_tasks SET linked_task_id = ?, updated_at = ? WHERE id = ?').run(exist.id, now(), id);
        db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?').run(taskStatusForPlan(row.status), now(), exist.id);
      })();
      return { plan: this.get(id)!, taskId: exist.id, reused: true };
    }
    const taskId = uuid();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO tasks (id, task_no, project_id, title, description, priority, status, verified, archived, pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'normal', ?, 0, 0, 0, ?, ?)`,
      ).run(taskId, nextTaskNo(), row.project_id, `[计划] ${row.title}`, row.description || '', taskStatusForPlan(row.status), t, t);
      db.prepare('UPDATE plan_tasks SET linked_task_id = ?, updated_at = ? WHERE id = ?').run(taskId, now(), id);
    })();
    return { plan: this.get(id)!, taskId, reused: false };
  },

  // ---------- 节假日 ----------

  listHolidays(): Array<{ date: string; name: string; kind: string }> {
    return getDb().prepare('SELECT date, name, kind FROM holidays ORDER BY date').all() as Array<{ date: string; name: string; kind: string }>;
  },

  /** T00764：kind='holiday' 放假日 | 'overtime' 加班日（同日重复添加视为切换类型，upsert 覆盖） */
  addHoliday(date: string, name: string, kind: 'holiday' | 'overtime' = 'holiday'): void {
    if (!DATE_RE.test(date)) throw new Error('日期格式应为 YYYY-MM-DD');
    if (kind !== 'holiday' && kind !== 'overtime') throw new Error('类型非法：应为 holiday 或 overtime');
    getDb().prepare("INSERT INTO holidays (date, name, kind) VALUES (?, ?, ?) ON CONFLICT(date) DO UPDATE SET name = excluded.name, kind = excluded.kind")
      .run(date, name.trim(), kind);
    // 只有「结束日 ≥ 该日期」的计划行可能受影响（该日期前已结束的行工作日计数不变）
    this.rescheduleFromDate(date);
  },

  removeHoliday(date: string): boolean {
    const r = getDb().prepare('DELETE FROM holidays WHERE date = ?').run(date);
    if (r.changes > 0) this.rescheduleFromDate(date);
    return r.changes > 0;
  },

  /**
   * 联网导入国家法定节假日（T00442）：后端代理请求 timor.tech 免费节假日 API（避免浏览器 CORS），
   * 仅导入法定放假日期（holiday=true；调休补班日不导入——当前 isWorkday 把周末固定排除，无法表达补班）。
   * upsert 幂等：重复导入同一年不产生脏数据；导入后全量重排受影响时间线。
   */
  async importNationalHolidays(year: number): Promise<{ imported: number; items: Array<{ date: string; name: string }> }> {
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error('年份非法（应为 2000-2100）');
    const resp = await fetch(`https://timor.tech/api/holiday/year/${year}`, { signal: AbortSignal.timeout(15000) });
    if (!resp.ok) throw new Error(`节假日数据源请求失败：HTTP ${resp.status}（请检查网络）`);
    const data = (await resp.json()) as {
      code?: number;
      holiday?: Record<string, { holiday?: boolean; name?: string; date?: string } | undefined>;
    };
    if (data?.code !== 0 || !data?.holiday) throw new Error('节假日数据源返回异常');
    const items: Array<{ date: string; name: string }> = [];
    for (const [k, v] of Object.entries(data.holiday)) {
      if (v?.holiday !== true) continue; // 跳过调休补班日
      const date = (v.date && /^\d{4}-\d{2}-\d{2}$/.test(v.date)) ? v.date : `${year}-${k}`;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      items.push({ date, name: (v.name ?? '').trim() });
    }
    if (items.length === 0) throw new Error('数据源未返回法定节假日，请稍后重试');
    const db = getDb();
    db.transaction(() => {
      for (const it of items) {
        db.prepare('INSERT INTO holidays (date, name) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET name = excluded.name')
          .run(it.date, it.name);
      }
    })();
    // 以导入的最早日期为界重排（更早的日期之前已结束的行不受影响）
    this.rescheduleFromDate(items.map((i) => i.date).sort((a, b) => a.localeCompare(b))[0]);
    return { imported: items.length, items };
  },

  /**
   * 节假日变更后的时间线重排：只处理「结束日 ≥ sinceDate」的部分。
   *
   * 原实现无条件全量重排**所有项目的所有计划行**（PlanService.rescheduleAllProjects），
   * 节假日多在未来时等于白算一遍全库；实测「新增节假日」单发 30ms@单线程 / 137ms@探针。
   * 传入 sinceDate 后：该日期前已结束的项目整段跳过（firstAffectedOrder 返回 null），
   * 其余项目从首个受影响行起串行重排。不传 sinceDate 时退化为全量重排（保留原语义）。
   */
  rescheduleFromDate(sinceDate?: string): void {
    const db = getDb();
    // T06862：sinceDate 之前已结束的行不受影响（原实现收了参数却没用，节假日每次新增都全表重算）
    const since = sinceDate && isDate(sinceDate) ? sinceDate : '';
    const ids = (db.prepare('SELECT DISTINCT project_id FROM plan_tasks WHERE archived = 0').all() as Array<{ project_id: string }>)
      .map((r) => r.project_id);
    const cal = loadCalendar();
    const upd = db.prepare('UPDATE plan_tasks SET end_date = ?, updated_at = ? WHERE id = ?');
    const selectSql = `SELECT id, start_date, duration_days, end_date FROM plan_tasks WHERE project_id = ? AND archived = 0`
      + (since ? ' AND (end_date IS NULL OR end_date >= ?)' : '');
    const t = now();
    for (const pid of ids) {
      // T00561：新排期模型下任务日期独立——节假日变更只刷新各行 end（start 不动），不触发串行顺延
      const rows = (since ? db.prepare(selectSql).all(pid, since) : db.prepare(selectSql).all(pid)) as Array<{
        id: string; start_date: string; duration_days: number; end_date: string | null;
      }>;
      if (rows.length === 0) continue;
      db.transaction(() => {
        for (const r of rows) {
          if (!isDate(r.start_date)) continue;
          const next = calcEndDate(r.start_date, Math.max(1, r.duration_days), cal);
          // T06862：节假日重复 upsert 时结果大多不变，跳过相同值可避免整表无谓 UPDATE 与其 WAL 放大
          if (r.end_date === next) continue;
          upd.run(next, t, r.id);
        }
      })();
    }
  },

  /** 节假日变更影响所有项目的时间线，全量重排（保留原语义，供需要强一致的场景调用） */
  rescheduleAllProjects(): void {
    this.rescheduleFromDate();
  },

  // ---------- Excel 导入 / 导出 ----------

  /**
   * 导入：逐行校验，任一行失败则整体不入库并返回全部行级错误（约束：事务一致性 + 行号定位）。
   * 返回 { inserted, errors }。
   */
  async importExcel(projectId: string, buffer: Buffer): Promise<{ inserted: number; errors: Array<{ row: number; message: string }> }> {
    if (!getDb().prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('项目不存在');
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    } catch {
      throw new Error('Excel 文件解析失败，请使用导出/模板同构的 .xlsx 文件');
    }
    const ws = wb.worksheets[0];
    if (!ws) throw new Error('Excel 中无工作表');

    const errors: Array<{ row: number; message: string }> = [];
    const parsed: Array<{ title: string; description: string; startDate: string; endDate: string; durationDays: number; assignee: string; status: PlanStatus; kind: PlanKind; complexity: number | null; progress: number }> = [];
    let skippedSample = 0;

    // T00553：按表头名映射列（兼容任意列序）——导出列序调整后固定列序解析会把日期当工期
    const colMap: Record<string, number> = {};
    ws.getRow(1).eachCell((c, n) => {
      const h = cellValueText(c.value).trim();
      if (!h) return;
      if (h.includes('标题') || h.includes('任务名称')) colMap['title'] = n;
      else if (h.includes('描述')) colMap['description'] = n;
      else if (h.includes('开始')) colMap['start'] = n;
      else if (h.includes('结束')) colMap['end'] = n;
      else if (h.includes('工期') || h.includes('工时')) colMap['duration'] = n;
      else if (h.includes('进度')) colMap['progress'] = n;
      else if (h.includes('状态')) colMap['status'] = n;
      else if (h.includes('类型') || h.includes('种类')) colMap['kind'] = n;
      else if (h.includes('复杂度') || h.toLowerCase().includes('complexity')) colMap['complexity'] = n;
      else if (h.includes('负责人')) colMap['assignee'] = n;
    });
    if (!colMap['title'] || !colMap['start']) throw new Error('表头缺少「标题」或「开始日期」列，请使用导出/模板同构的文件');
    const existingTitles = new Set(
      (getDb().prepare('SELECT title FROM plan_tasks WHERE project_id = ?').all(projectId) as Array<{ title: string }>).map((r) => r.title),
    );
    const seenTitles = new Set<string>();

    ws.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return; // 表头
      const cell = (name: string): string => (colMap[name] ? cellValueText(row.getCell(colMap[name]).value).trim() : '');
      const title = cell('title');
      const description = cell('description');
      const startDate = cell('start');
      const endDate = cell('end');
      const durationRaw = cell('duration');
      const assignee = cell('assignee');
      const statusRaw = cell('status').toLowerCase() || 'todo';
      // 模板自带的一行示例（描述里明写「导入前请删除本行」）不应因为用户忘了删就落库成真实计划
      if (description.includes('导入前请删除本行')) { skippedSample += 1; return; }
      if (!title && !description && !startDate && !durationRaw && !endDate) return; // 整行空跳过
      const fail = (message: string) => errors.push({ row: rowNumber, message });

      if (!title) { fail('标题必填'); return; }
      if (existingTitles.has(title) || seenTitles.has(title)) { fail(`标题与现有/前文计划重复：${title}`); return; }
      let start: string;
      try { start = fmt(parseDate(startDate)); } catch { fail(`开始日期非法：${startDate || '(空)'}（应为 YYYY-MM-DD）`); return; }
      // T00553：工期缺失/非法但起止齐全时按自然日差换算（≥1）
      const duration = resolveDuration(durationRaw, start, endDate);
      if (duration === null) { fail(`工期非法：${durationRaw || '(空)'}（应为 ≥1 的整数，或提供开始/结束日期自动换算）`); return; }
      if (!PLAN_STATUSES.has(statusRaw as PlanStatus)) { fail(`状态非法：${statusRaw}（应为 todo/doing/done/blocked）`); return; }
      // 类型/复杂度/进度：导出件回灌时按原值保留，避免「导出→导入」把里程碑降级成普通任务、
      // 把已完成行读成 0%（状态 done + 进度 0 在列表里自相矛盾）。
      const kindRaw = cell('kind');
      const kind: PlanKind = /里程碑|阶段|milestone/i.test(kindRaw) ? 'milestone'
        : /日常|daily/i.test(kindRaw) ? 'daily' : 'normal';
      const cxRaw = Number(cell('complexity'));
      const complexity = Number.isFinite(cxRaw) && cxRaw >= 1 && cxRaw <= 5 ? Math.round(cxRaw) : null;
      const pgRaw = Number(cell('progress'));
      const progress = Number.isFinite(pgRaw) ? Math.min(100, Math.max(0, Math.round(pgRaw))) : (statusRaw === 'done' ? 100 : 0);
      let end = '';
      if (endDate) { try { end = fmt(parseDate(endDate)); } catch { end = ''; } }
      seenTitles.add(title);
      parsed.push({ title, description, startDate: start, endDate: end, durationDays: duration, assignee, status: statusRaw as PlanStatus, kind, complexity, progress });
    });

    if (errors.length > 0) return { inserted: 0, errors };
    if (parsed.length === 0) {
      return {
        inserted: 0,
        errors: [{ row: 0, message: skippedSample > 0 ? '仅含模板示例行（已自动跳过），请填写真实计划后再导入' : '未解析到任何数据行' }],
      };
    }
    if (parsed.length > 5000) throw new Error('单次导入上限 5000 行，请分批导入');

    const db = getDb();
    const t = now();
    db.transaction(() => {
      const maxOrder = (db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM plan_tasks WHERE project_id = ? AND archived = 0').get(projectId) as { m: number }).m;
      const ins = db.prepare(
        `INSERT INTO plan_tasks (id, project_id, title, description, start_date, end_date, duration_days,
           progress, status, assignee, sort_order, linked_task_id, created_at, updated_at, kind, complexity)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
      );
      const cal = loadCalendar();
      parsed.forEach((p, i) => {
        // T00561：各行日期独立——开始日用自己的（空则今天），结束日优先用文件里的值（导出件回灌保真），
        // 文件未给或非法时才按工期+工作日历推算
        const start = p.startDate || fmt(new Date());
        const end = p.endDate || calcEndDate(start, p.durationDays, cal);
        ins.run(uuid(), projectId, p.title, p.description, start, end, p.durationDays, p.progress, p.status, p.assignee, maxOrder + 1 + i, t, t, p.kind, p.complexity);
      });
    })();
    return { inserted: parsed.length, errors: [] };
  },

  /** 导出：sheet1=计划任务（与模板同列序同样式，T00500 验证修正），sheet2=节假日 */
  /** T01071-FR5.3：项目全量 Markdown 导出——任务清单 + WBS 计划 + 需求跟踪矩阵（单文档，人工可读/可归档） */
  exportMarkdown(projectId: string): string {
    const db = getDb();
    const proj = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name: string } | undefined;
    const name = proj?.name ?? projectId;
    // T01361（S6551）：入参具体化为 string|null|undefined——调用点均传 DB TEXT 列值，行为等价
    const esc = (s: string | null | undefined) => (s ?? '').replaceAll('|', String.raw`\|`).replaceAll('\n', ' ');
    const lines: string[] = [];
    const tzLabel = localTzLabel();
    lines.push(`# ${name} · 全量导出`, '', `> 生成时间：${fmtDateTime(new Date())}（${tzLabel}）　|　来源：MTask 项目管理`, '');
    // P2-9：先取需求矩阵条数再拼目录（无需求就不出现死链）
    const reqsForToc = this.listRequirements(projectId);
    lines.push(
      `**目录**：[任务清单](#mtask-tasks)　·　[项目计划 / WBS](#mtask-plans)`
      + (reqsForToc.length > 0 ? '　·　[需求跟踪矩阵](#mtask-reqs)' : ''),
      '',
    );
    // 任务清单
    const tasks = db.prepare(
      `SELECT task_no, title, status, priority, verified FROM tasks WHERE project_id = ? AND archived = 0 ORDER BY task_no`,
    ).all(projectId) as Array<{ task_no: string | null; title: string; status: string; priority: string; verified: number }>;
    pushTaskTable(lines, tasks, esc);
    // WBS 计划
    pushPlanTable(lines, this.list(projectId), esc);
    // 需求跟踪矩阵（目录阶段已取过一次，复用同一份，避免同请求两次全表查询）
    if (reqsForToc.length > 0) pushReqTable(lines, reqsForToc, esc);
    return lines.join('\n');
  },

  async exportExcel(projectId: string): Promise<Buffer> {    const rows = this.list(projectId);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('项目计划', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: '标题', key: 'title', width: 36 },
      { header: '描述', key: 'description', width: 40 },
      { header: '类型', key: 'kind', width: 11 },
      { header: '开始日期', key: 'start_date', width: 14 },
      { header: '结束日期', key: 'end_date', width: 14 },
      { header: '工期(工作日)', key: 'duration_days', width: 14 },
      { header: '进度(%)', key: 'progress', width: 10 },
      { header: '状态', key: 'status', width: 10 },
      { header: '复杂度', key: 'complexity', width: 9 },
      { header: '负责人', key: 'assignee', width: 14 },
    ];
    for (const r of rows) {
      ws.addRow({
        title: r.title, description: r.description, kind: planKindLabel(r.kind),
        start_date: planDateValue(r.start_date), end_date: planDateValue(r.end_date),
        duration_days: r.duration_days, progress: r.progress, status: r.status,
        complexity: r.complexity ?? null, assignee: r.assignee,
      });
    }
    applyPlanSheetStyle(ws, ['kind', 'start_date', 'end_date', 'duration_days', 'progress', 'status', 'complexity']);
    ws.getColumn('start_date').numFmt = 'yyyy-mm-dd';
    ws.getColumn('end_date').numFmt = 'yyyy-mm-dd';
    ws.autoFilter = { from: 'A1', to: 'J1' };
    applyPlanDataStyle(ws, ['description']);
    const hws = wb.addWorksheet('节假日', { views: [{ state: 'frozen', ySplit: 1 }] });
    hws.columns = [{ header: '日期', key: 'date', width: 14 }, { header: '名称', key: 'name', width: 24 }];
    for (const h of this.listHolidays()) hws.addRow({ date: planDateValue(h.date), name: h.name });
    applyPlanSheetStyle(hws, ['date']);
    hws.getColumn('date').numFmt = 'yyyy-mm-dd';
    hws.autoFilter = { from: 'A1', to: 'B1' };
    applyPlanDataStyle(hws, []);
    const out = await wb.xlsx.writeBuffer();
    return Buffer.from(out);
  },

  /** 模板：表头 + 1 行示例（列序与导出完全一致，T00500 验证修正：字段/样式三路径一致）
   *  「类型」「复杂度」随导出一并回灌（里程碑/日常不降级、复杂度不丢）；示例行描述带「导入前请删除本行」标记，
   *  导入时自动跳过——用户忘删也不会落成一条假计划。 */
  async templateExcel(): Promise<Buffer> {    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('项目计划', { views: [{ state: 'frozen', ySplit: 1 }] }); // 冻结表头
    ws.columns = [
      { header: '标题', key: 'title', width: 36 },
      { header: '描述', key: 'description', width: 40 },
      { header: '类型', key: 'kind', width: 11 },
      { header: '开始日期', key: 'start_date', width: 14 },
      { header: '结束日期', key: 'end_date', width: 14 },
      { header: '工期(工作日)', key: 'duration_days', width: 14 },
      { header: '进度(%)', key: 'progress', width: 10 },
      { header: '状态', key: 'status', width: 10 },
      { header: '复杂度', key: 'complexity', width: 9 },
      { header: '负责人', key: 'assignee', width: 14 },
    ];
    ws.addRow({ title: '示例：完成登录模块联调', description: '示例描述（导入前请删除本行）', kind: '任务', start_date: planDateValue('2026-09-14'), end_date: planDateValue('2026-09-16'), duration_days: 3, progress: 0, assignee: '张三', status: 'todo', complexity: 2 });
    applyPlanSheetStyle(ws, ['kind', 'start_date', 'end_date', 'duration_days', 'progress', 'status', 'complexity']);
    ws.getColumn('start_date').numFmt = 'yyyy-mm-dd';
    ws.getColumn('end_date').numFmt = 'yyyy-mm-dd';
    ws.autoFilter = { from: 'A1', to: 'J1' };
    applyPlanDataStyle(ws, ['description']);
    // 示例行：斜体灰字提示 + 浅分隔线（模板专属）
    const sample = ws.getRow(2);
    sample.font = { italic: true, color: { argb: 'FF808080' }, size: 10 };
    sample.eachCell((c) => { c.border = { bottom: { style: 'hair', color: { argb: 'FFD9D9D9' } } }; });
    const out = await wb.xlsx.writeBuffer();
    return Buffer.from(out);
  },

  // ---------- AI 导入（T00438）：任意格式 Excel → 表格文本 → AI 语义解析 → 标准草稿 ----------

  /**
   * xlsx/csv → 行文本（每行一条、单元格以「 | 」分隔），交由 AI 做语义解析。
   * 刻意不做任何字段映射假设——列的含义完全由 AI 识别（任务约束：不得硬编码字段映射）。
   * 老式 .xls（BIFF 二进制）exceljs 不支持，抛出友好提示引导另存为 .xlsx。
   */
  async tableToTextAsync(buffer: Buffer, filename: string): Promise<string> {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.csv')) return csvToText(buffer);
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    } catch {
      throw new Error('文件解析失败：仅支持 .xlsx / .csv；老式 .xls 请先用 Excel 另存为 .xlsx 再导入');
    }
    const ws = wb.worksheets[0];
    if (!ws) throw new Error('Excel 中无工作表');
    const lines: string[] = [];
    ws.eachRow((row) => {
      if (lines.length >= MAX_PARSE_ROWS) return;
      const cells: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell) => {
        // 多行单元格折成一行：去掉正则，改用 split/trim/join（等价于「换行及其两侧空白 → 单个空格」）
        cells.push(cellValueText(cell.value).trim().split('\n').map((seg) => seg.trim()).filter(Boolean).join(' '));
      });
      const line = cells.join(' | ').replace(/[\s|]+$/, '').trim();
      if (line) lines.push(line);
    });
    return lines.join('\n');
  },

  // ---------- 需求文档 → WBS → 项目计划（T00439）：Word/Markdown → 层级文本 → AI 拆分 → 标准草稿 ----------

  /**
   * Word(.docx) → Markdown 层级文本：pizzip 解压 OOXML，从 word/document.xml 提取段落；
   * 标题样式（Heading1-4/内置中文标题）转 # 前缀，保留文档层级供 AI 识别 WBS 结构。
   * 老式 .doc（BIFF 二进制）不支持，抛友好提示。零新依赖（pizzip 为 docxtemplater 既有依赖）。
   */
  docxToMarkdown(buffer: Buffer): string {
    let zip: { file: (name: string) => { asText: () => string } | null };
    try {
      zip = new PizZip(buffer);
    } catch {
      throw new Error('Word 文档解析失败：仅支持 .docx；老式 .doc 请先用 Word 另存为 .docx 再导入');
    }
    const doc = zip.file('word/document.xml');
    if (!doc) throw new Error('Word 文档结构异常（缺少 document.xml），请确认文件为有效的 .docx');
    const xml = doc.asText();
    // 按段落切分：<w:p ...>...</w:p>；每段提取样式与全部 <w:t> 文本
    const paras = xml.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g) ?? [];
    const lines: string[] = [];
    for (const p of paras) {
      const style = /<w:pStyle\s+w:val="([^"]+)"/.exec(p)?.[1] ?? '';
      const text = (p.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) ?? [])
        .map((t) => t.replaceAll(/<[^>]+>/g, '').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>'))
        .join('')
        .trim();
      if (!text) continue;
      // T00814：清洗 Word 域代码（目录/页码/交叉引用），并把「整行都是域码」的行丢弃
      const cleanText = stripWordFieldCodes(text);
      if (!cleanText.trim()) continue;
      // 标题样式识别：Heading1-4 或**纯数字** styleId（中文版 Word 把「标题2」存为 styleId "2"）——统一转 # 前缀保留层级。
      // T00814 修复：原文案里的 `/(\d)/`（任意位置含数字）会把普通段落样式误判成标题——
      // 实测「编号/日期/描述」（styleId 149）、封面（214）、目录行（49/58/36）全部被标成 #~#### 标题，
      // 正文结构被污染。这里只接受「恰好一位数字」的 styleId，不再做模糊兜底。
      const level = Number((/^Heading\s*(\d)$/i.exec(style) ?? /^([1-9])$/.exec(style))?.[1] ?? 0);
      if (level >= 1 && level <= 4) {
        lines.push(`${'#'.repeat(level)} ${cleanText}`);
      } else {
        // 非标题段落直接保留文本（列表编号在文本内，AI 可从编号语义识别层级）
        lines.push(cleanText);
      }
      if (lines.length >= MAX_PARSE_ROWS) break;
    }
    if (lines.length === 0) throw new Error('Word 文档中未提取到任何文本内容');
    return lines.join('\n');
  },

  /**
   * AI WBS 拆分：需求文档（Markdown 层级文本）→ 有序计划条目。
   * 要求 AI 按 WBS 规范拆分（编号表达层级）、估算工期、保留原文关键信息、不虚构。
   * startDate 不输出——保存后由系统工作日串行排期统一生成。
   */
  async aiParseWbs(toolId: string, docText: string): Promise<{
    drafts: Array<{ title: string; description: string; startDate: string; durationDays: number; assignee: string; status: PlanStatus }>;
  }> {
    const system = [
      '你是 MTask 的项目计划 WBS 拆分助手。给定一份需求文档（Markdown 层级文本，# 数量表示标题层级），请：',
      '0. 先识别文档类型：若为「调研报告/PRD/优化建议」类文档（内含多条编号的优化需求/建议清单，如 P0/P1/P2 或 UX-1/AI-1 等），应拆分的是**文档中提出的需求条目**（每条建议=一个任务），而非文档的撰写步骤；若为「功能需求/说明书」类文档，才按功能模块拆分实施任务。',
      '1. 按 WBS（工作分解结构）规范把识别出的内容拆分为有序的计划任务：用标题编号表达层级（如 "1 项目启动"、"1.1 需求评审"）',
      '2. 为每个任务估算工期（工作日数，依据任务范围合理估计）',
      '3. 输出 JSON 数组，每元素为：',
      '{"title":"WBS 编号+任务名","description":"该任务对应的需求要点（保留原文关键信息，Markdown）","durationDays":工期工作日数,"assignee":"","status":"todo"}',
      '要求：',
      '1. 只输出 JSON 数组本身，不要任何解释或 Markdown 代码围栏',
      '2. 保留原文关键信息，不虚构、不删改事实内容；文档中没有的负责人/日期字段留空',
      '3. 粒度适中：建议 5~30 条，任务应可在数个工作日内完成',
      '4. startDate 一律输出空串（保存后由系统按工作日串行排期自动生成）',
      '5. status 一律输出 "todo"',
      // T01688 项 1：依赖列解析——文档含「依赖」章节/「依赖：」行/「← 某某」表述时按此填 depsOn
      '6. depsOn：本条依赖的其它条目的 WBS 编号或完整标题数组；仅当文档明确给出依赖时才填，判断不了就给空数组（严禁编造依赖）',
      '7. 输出元素形如：{"title":"1.1 需求评审","description":"…","durationDays":2,"assignee":"","status":"todo","depsOn":["1 项目启动"]}',
    ].join('\n');
    // T00723：JSON 解析失败/输出截断自动重试 1 次，且解析成败计入 ai_usage（ask-json）
    const ai = await AIService.askJson(toolId, system, `【需求文档】\n${docText}`, (content) =>
      parseJsonArrayWithRecovery(content, 'AI 未返回有效的 WBS 数组，请检查文档内容或更换模型'),
      { cardKey: PLAN_IMPORT_CARD },
    );
    if (!ai.ok) throw new Error(`AI 拆分失败：${ai.error}`);
    const drafts = ai.data as unknown[];
    const items: Array<{ title: string; description: string; startDate: string; durationDays: number; assignee: string; status: PlanStatus; depsOn: string[] }> = [];
    for (const r of drafts) {
      if (!r || typeof r !== 'object') continue;
      const o = r as Record<string, unknown>;
      const title = typeof o.title === 'string' ? o.title.trim() : '';
      if (!title) continue;
      items.push({
        title,
        description: typeof o.description === 'string' ? o.description : '',
        startDate: '',
        durationDays: Math.max(1, Math.floor(Number(o.durationDays) || 1)),
        assignee: typeof o.assignee === 'string' ? o.assignee : '',
        status: 'todo',
        // T01688 项 1：依赖引用原样透出（落库时由 createBatch 解析为 deps；未解析到的会回 warnings「依赖待补」）
        depsOn: Array.isArray(o.depsOn) ? o.depsOn.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) : [],
      });
    }
    if (items.length === 0) throw new Error('AI 未能从文档中拆分出任何任务，请确认文档内容或更换模型');
    return { drafts: items };
  },

  // ---------- T00662：从 PRD 导入（AI 拆 WBS + 需求跟踪矩阵） ----------

  /**
   * T00662：PRD 文档 → 文本（多格式分派）。老式 .doc/.xls 与不可解析 PDF 给出可操作的友好提示。
   * T03730：新增 .html/.htm（Confluence 导出 / Wiki / 网页另存）——与既有分支并列，非 HTML 流程零改动。
   */
  async extractPrdText(buffer: Buffer, filename: string): Promise<string> {
    return (await this.extractPrdTextDetailed(buffer, filename)).text;
  },

  /**
   * T03730：与 extractPrdText 同一分派，额外带回 HTML 的「跳过片段」提示。
   * 提示必须透出到导入界面——无法识别的内容宁可显式告知，也不静默丢弃（T03730 约束⑤）。
   */
  async extractPrdTextDetailed(buffer: Buffer, filename: string): Promise<{ text: string; warnings: string[] }> {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.xhtml')) {
      const r = htmlToMarkdown(decodeHtmlBuffer(buffer));
      return { text: r.markdown, warnings: r.warnings };
    }
    if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) return { text: buffer.toString('utf-8'), warnings: [] };
    if (lower.endsWith('.docx')) return { text: this.docxToMarkdown(buffer), warnings: [] };
    if (lower.endsWith('.xlsx') || lower.endsWith('.csv')) return { text: await this.tableToTextAsync(buffer, filename), warnings: [] };
    if (lower.endsWith('.pdf')) {
      try {
        // 动态导入（编译为 CJS 时保留原生动态 import）：pdf-parse 为纯 JS 解析库，无原生依赖
        const mod = (await import('pdf-parse')) as unknown as { default?: (b: Buffer) => Promise<{ text?: string }> } & ((b: Buffer) => Promise<{ text?: string }>);
        const parse = mod.default ?? mod;
        const r = await parse(buffer);
        const text = String(r?.text ?? '').trim();
        if (!text) throw new Error('未提取到可读文本（可能是扫描件/图片型 PDF）');
        return { text, warnings: [] };
      } catch (e) {
        throw new Error(`PDF 解析失败：${e instanceof Error ? e.message : String(e)}。可将 PDF 另存为 .docx 或 .md 后重试`);
      }
    }
    if (lower.endsWith('.doc')) throw new Error('老式 .doc 暂不支持，请用 Word 另存为 .docx 后导入');
    if (lower.endsWith('.xls')) throw new Error('老式 .xls 暂不支持，请用 Excel 另存为 .xlsx 后导入');
    throw new Error('不支持的文件格式（支持 .docx / .md / .markdown / .txt / .xlsx / .csv / .pdf / .html / .htm）');
  },

  /** PRD 解析：原始计划条目 → 归一化计划草稿数组（reqNos 字符串过滤，durationDays≥1，status 固定为待办初始态）——实现见模块底部 normalizePrdPlans */

  /** T00662：AI 解析 PRD →（需求清单 + WBS 计划草稿，含需求关联）。
   *  2026-11-18：默认「单轮 → 骨架」两段式；分片只在文档超过 200k 字符时自动使用，
   *  不再因单轮截断而静默回退到分片（分片会各自造 WBS，直接拉低结构质量）。 */
  async aiParsePrd(toolId: string, docText: string, opts?: { allowChunked?: boolean }): Promise<{
    requirements: Array<{ reqNo: string; title: string; content: string; sourceRef: string; priority: string; type?: string; acceptanceRefs?: string[] }>;
    drafts: PrdPlanDraft[];
    coverageWarn?: string;
    /** T01156：反向覆盖——需求清单中存在、但未被任何 WBS 计划 reqNos 关联的需求编号（可追溯性缺口）。 */
    uncoveredReqNos?: string[];
    missedReqNos?: string[];
    coverageGate?: PrdCoverageGate;
    parseWarnings?: string[];
    /** T01156：首轮输出被截断、已用精简模式重试（requirements≤20/plans≤24）——数量可能被压缩，需求可能静默丢失。 */
    truncatedNote?: string;
    /** T02270 复议：分片解析成功的**信息性**提示（结果完整，不应作为警示展示）——与 truncatedNote 分开，
     *  否则前端把「已分片并完整合并」也渲染成 ⚠，用户无从区分「有损」与「无损」。 */
    parseNote?: string;
    /** T03700+：有损交付时缺失的分片（含原文），前端据此展示并提供单片补解析 */
    failedChunks?: PrdFailedChunk[];
    /** T03700+：系统自动补齐的计划行对应的需求编号（原缺口需求）——前端播报「已自动补齐 N 条」 */
    autoFilledReqNos?: string[];
    /** 2026-11-10 质量复核优化②：合并后检测到的并行 WBS 套数（>1 提示导入前归一化） */
    wbsGroups?: number;
    /** T05571：源文档条目补齐明细（原文有、解析结果无的 D/R/T/N/O/S/§x.y/Q-xx 编号）——前端播报补齐情况 */
    sourceEntryFilled?: Array<{ id: string; label: string; title: string; description: string; excerpt: string }>;
    /** 2026-11-18：本次实际走的解析路径（single/skeleton/chunked），供前端/日志区分质量来源。 */
    parsePath?: 'single' | 'skeleton' | 'chunked';
    /** 2026-11-18：模型输出预算偏低的提示（preflight 结果，不是阻断错误）。 */
    budgetWarn?: string;
  }> {
    let system = [
      '你是 MTask 的 PRD 结构解析助手。目标不是「把原文每个编号都变成任务」，而是先建立可交付的 WBS 骨架，再给骨架填执行卡。',
      '给定一份 PRD / 需求文档（Markdown 或纯文本），输出**一个 JSON 对象**（不是数组）：',
      '{"requirements":[{"reqNo":"FR-XXX-01","title":"需求简述","content":"原文要点","sourceRef":"§章节","priority":"P0|P1|P2|P3","type":"FR|NFR|AC|EX"},{"reqNo":"AC-01","title":"验收标准简述","content":"Given…When…Then…","sourceRef":"§8","priority":"P0","type":"AC"}],',
      ' "plans":[{"wbsCode":"M1","parentCode":"","phaseCode":"M1","title":"阶段交付名","description":"阶段目标与完成定义","durationDays":10,"reqNos":[],"kind":"milestone","priority":"P0","sourceSection":"§x","deliverable":"阶段可验收产物","acceptanceRefs":[],"dependsOn":[],"estimateDays":10,"taskType":"phase","complexity":3},',
      '          {"wbsCode":"M1.1","parentCode":"M1","phaseCode":"M1","title":"可交付任务名","description":"做什么/边界/完成定义（≥50字）","durationDays":2,"reqNos":["FR-XXX-01"],"kind":"normal","priority":"P0","sourceSection":"§x.y","deliverable":"代码/接口/页面/文档","acceptanceRefs":["AC-01"],"dependsOn":[],"estimateDays":2,"taskType":"design|backend|frontend|test|verify|ops|enabler","complexity":2}]}',
      '硬性要求：',
      '1. **先识别 PRD 的真实骨架**：FR（功能需求）、NFR（非功能要求）、UX（体验需求）、UI（界面需求）、AC（验收标准）、EX（异常场景）六类才是需求（原文用 `R-域-序号` 时，R 视为功能需求族，必须原样沿用）；RISK（风险）、OPEN（待确认问题）、REF（引用/代码路径/§条目）、CONTEXT（背景）不得生成 requirements，更不得生成 plans。**reqNo 必须原样沿用原文编号：FR/R/NFR/UX/UI/AC/EX 有编号时禁止改写成 REQ-001，也禁止把 R-COM-01 改写成 FR-COM-01；原文完全没有编号时才用 REQ-001 起编。**',
      '2. **只建一套 WBS，必须正好 5 个里程碑（M1…M5），且全部为 P0/P1**：wbsCode 用 M1…M5，parentCode 为空；每个里程碑下必须挂 6~8 条 normal 明细，P0/P1 的 normal 总数必须达到 30~40 条。M5 固定为「发布验收与回归」阶段（构建、迁移、全量验收、发布检查；原文有 AC 编号时才包含全量 AC 验收），不得把 M5 留给 P2/P3。禁止再出现 1/2/3 章号、P0-1/P1-2/EX/Q/F/R 等第二套编号，禁止把原文的 §x.y 条目直接当任务。',
      '3. **每个 normal 任务必须是一个可交付动作**：标题以动词开头（设计/实现/改造/联调/验证/补测/上线），写清对象与范围；description ≥50 字，必须包含「做什么 + 边界/不做什么 + 完成定义」；不得只写「实现某功能」「开发某模块」。**每个里程碑至少拆到 6 条**；如果你只写出 3~4 条，说明粒度过粗或漏项，必须继续拆到 30~40 条总量。',
      '4. **结构字段必须齐全**：wbsCode（M1/M1.1）、parentCode（明细指向所属里程碑 code）、phaseCode（同 parentCode）、priority（P0/P1；本期禁止 P2/P3 进入 plans）、sourceSection（对应 PRD 章节）、deliverable（可验收产物）、acceptanceRefs（该任务承接的 AC-xx 验收编号，**不是 REQ-xxx**）、dependsOn（前置任务 wbsCode，数组）、estimateDays（1~5 的整数）、taskType、complexity（1~5）。',
      '5. **范围闸门**：只把 P0/P1 放进 plans；P2/P3 只提取 requirements，**不得生成任何 plan，包括里程碑**。PRD §12 明确 P2/P3 的批量、多平台、平台 token 等内容一律不排进当前 WBS；若某个功能只在 P2/P3，只在 requirements 里保留。',
      '6. **需求关联**：每个 normal 任务只挂它直接实现/验证的 1~3 个 REQ 编号（reqNos）；禁止一个任务挂 4 个以上 REQ，禁止把全部需求挂到里程碑。每条 FR/R/NFR/UX/UI/EX 尽量被一条 normal 任务覆盖；**原文有 AC-xx 编号时，每条 AC-xx 必须出现在某条 normal 的 acceptanceRefs 中**；原文只有行内「验收：」段落时，不得臆造 AC-xx，验收要求写进对应任务的 description/完成定义。最后一条「全量验收与回归」任务可以承接剩余 AC。无法自然归属的需求不要新建核对任务，解析后由系统统一兜底。',
      '7. **依赖**：同一里程碑下按执行顺序给 dependsOn 填前一条任务的 wbsCode；跨里程碑只填真实前置。不得编造依赖。',
      '8. **禁止重复**：同一功能/同一交付物只能出现一次；原文在多个章节重复描述时合并为一条任务，在 sourceSection 里列出多个章节。',
      '9. **不要输出 startDate**；status 一律 "todo"；durationDays 与 estimateDays 保持一致，按工作日计。',
      '10. **输出规模**：requirements 最多 160 条（FR/NFR/AC/EX 全量，AC 与 FR 均不得省略）；plans 必须实际输出 5 个里程碑 + 30~40 条 normal（不是建议，是硬性验收；系统不会替你补齐缺口行）；title ≤30 字。每条 plan 必须写 priority（P0/P1，不得省略/留空）和 wbsCode/parentCode（normal 必须指到所属里程碑）。只输出 JSON 对象本身，不要解释或 Markdown 围栏；必须完整闭合。',
      '11. **AC 强制提取**：PRD 的验收标准章节（通常为 §8 或 §11）里每条 AC-xx（含 AC-13b 这类字母后缀）都必须单独输出为一条 requirement：reqNo 严格沿用原文 AC-xx，type="AC"，content 保留 Given/When/Then，sourceRef 指向验收章节，priority 按它约束的功能优先级（无明确优先级用 P1）。禁止把 AC 合并成一条，禁止只引用不建条目。**仅当原文存在 AC-xx 编号；行内「验收：」段落不是 AC 编号，不要造 AC-01/AC-02。**',
      '12. **输出长度控制（必须遵守，否则会触发截断/分片并破坏 WBS）**：requirements 的 content ≤80 字；每个 plan 的 description 50~90 字；title ≤24 字；每个 normal 的 reqNos ≤2 个、acceptanceRefs ≤3 个（全量验收任务除外）；不要输出解释、不要重复原文长段落。',
      '13. **禁止生成需求追溯/覆盖核对/矩阵核对类计划**：这类任务不是交付物，只会虚增 normal 条数；系统会在解析完成后按需求覆盖情况统一生成兜底卡。模型只输出实现、联调、测试、验收等真实交付任务。',
      // T05572：否定/已闭环口径仍是可追溯需求，但不能仅因出现“不新增/保持不变”就生成开发任务。
      '14. **否定口径约束（必须遵守）**：标题或需求描述命中「不新增 / 不变 / 不改造 / 不实施 / 不修正 / 不实现 / 不删 / 不迁移 / 不做 / 不得 / 废止 / 失效 / 禁止 / 仅移除 / 保持现状 / 保留不删 / 不下线 / 已闭环 / 已落地 / 无需开发 / 不参与 / 不新增下发」的条目，属于约束或无需新增开发的工作，**不得为它们生成 plans 计划行**，但仍须提取到 requirements 供矩阵追溯；若确需验证“不变”的效果，可生成标题明确含“验证”或“回归”的 normal 任务。',
    ].join('\n');
    // 2026-12-05：行内验收 PRD（无 AC-xx 编号）不再要求模型造 AC；否则会产出「全量AC验收测试」这类
    // 无法关联任何 AC 的孤儿任务，质量门只能阻断。这里按原文实况追加一条动态约束。
    const promptSource = extractPrdSourceRequirements(docText);
    if (!promptSource.some((r) => r.type === 'AC')) {
      const inlineAcceptance = countInlineAcceptanceLines(docText);
      system += `\n14. **本文没有 AC-xx 编号${inlineAcceptance > 0 ? `（只有 ${inlineAcceptance} 处行内「验收：」段落）` : ''}**：不得臆造 AC-01/AC-02 等验收编号；requirements 不输出 type=AC 行；plans 的 acceptanceRefs 留空；把行内验收要求写进对应 normal 的 description/完成定义，不要生成「全量AC验收测试」这类无编号可挂的任务。`;
    }
    // T00707：首轮若被截断/解析失败，重试改用精简提示词（压缩到更小规模，确保能完整闭合）
    const systemCompact = [
      system,
      '【精简模式·仅本次重试】上次输出超出长度被截断。本次请大幅压缩：requirements ≤20 条（只输出 reqNo 与 title，content 与 sourceRef 输出空串）、'
      + 'plans ≤24 条（只输出 title 与 reqNos，description 空串，**仍须保留里程碑并尽量带出各里程碑下最重要的 1~2 条明细**）；标题 ≤20 字。宁可少，也必须输出完整可解析的 JSON 对象。',
    ].join('\n');
    // T00723：JSON 解析失败/输出截断自动重试 1 次，且解析成败计入 ai_usage（ask-json）
    // T01156：首轮预算抬到 PRD_PARSE_MIN_OUTPUT_TOKENS，避免长 PRD 触顶 max_tokens 截断 → 触发精简重试硬砍 requirements≤20 静默丢需求
    // T02275：改传 minMaxTokens（下限语义）——工具 max_tokens 配得比 8192 高时**不再被硬覆盖砍回**，
    //   模型管理里把该工具调到 16384 才真正生效；8192 底线保留（T01156 网关 502 教训：不盲目抬默认值）。
    // T02401-F：整次解析一个总预算。首轮 + 精简重试 + 分片多轮串行很可能超过桌面壳 api 代理 /
    // Node fetch 的 300s 默认超时；那种失败在前端只剩 `api proxy error: fetch failed`，真实原因被吞。
    // 这里到点即 abort，并把人话错误抛给路由层，保证前端在代理层掐断前收到可执行提示。
    const totalAc = new AbortController();
    // T03700：预算截止时刻显式下传——分片限流退避用它钳制等待时长，保证退避不把总预算烧穿
    const deadlineAt = Date.now() + PRD_PARSE_TOTAL_TIMEOUT_MS;
    let totalTimedOut = false;
    const totalTimer = setTimeout(() => {
      totalTimedOut = true;
      totalAc.abort();
    }, PRD_PARSE_TOTAL_TIMEOUT_MS);
    try {
      const outputBudget = prdToolOutputBudget(toolId);
      const budgetWarn = outputBudget > 0 && outputBudget < PRD_PARSE_OUTPUT_BUDGET_MIN
        ? `当前模型配置输出预算 ${outputBudget} tokens，低于建议值 ${PRD_PARSE_OUTPUT_BUDGET_MIN}；已切换骨架模式（骨架请求实际按 ${PRD_PARSE_SKELETON_MAX_TOKENS} tokens 发送，供应商拒收才回退到 4K）。建议在「模型管理」把 max_tokens 调到 16K~32K，让单轮路径也可用。`
        : undefined;

      // 2026-11-27 P0：原文有完整 FR/AC 编号目录时，需求清单可由原文确定性重建（无需模型重编编号）。
      // 直接走骨架路径：先建权威需求清单，再单独生成 WBS，避免单轮模型把 58 FR 改写成 13 REQ。
      const sourceCatalog = extractPrdSourceRequirements(docText);
      if (sourceCatalog.length >= 20 && !opts?.allowChunked) {
        const skeleton = await parsePrdSkeleton(toolId, docText, totalAc.signal, budgetWarn);
        if (skeleton) return skeleton;
      }

      // 仅超长文档（>200k 字符）直接分片：单轮输入本身已不可控；其余文档先走单轮/骨架。
      if (docText.length > PRD_DIRECT_CHUNK_CHARS || opts?.allowChunked === true) {
        const direct = await this.aiParsePrdChunked(toolId, docText, system, totalAc.signal, deadlineAt);
        if (direct) {
          // 2026-11-18：分片模型仍可能整片退化成「0 里程碑 / 1 条计划」——这种结果虽然
          // 结构上没有并行 WBS，却无法进入导入；此处按质量下限回退骨架，保证分片路径
          // 与单轮/骨架共用同一条可用性底线（5 个里程碑、至少 20 条 normal）。
          const directMs = direct.drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'milestone').length;
          const directNormals = direct.drafts.filter((d) => resolvePrdKind(d.title, d.kind, d.wbsCode) === 'normal').length;
          if (directMs < 5 || directNormals < 20) {
            const skeleton = await parsePrdSkeleton(toolId, docText, totalAc.signal, budgetWarn);
            if (skeleton) return skeleton;
          }
          return { ...direct, parsePath: 'chunked' as const, budgetWarn };
        }
        if (totalTimedOut) {
          throw new Error(`PRD 解析超过 ${PRD_PARSE_TOTAL_TIMEOUT_MS / 1000}s 总预算已中止——请拆分文档或更换更快的模型后重试`);
        }
        if (opts?.allowChunked === true) {
          throw new PrdParseError('PRD_CHUNKED_PARSE_FAILED', '显式分片解析未产出结果——请检查分片内容或更换模型后重试');
        }
      }

      // 2026-11-18：默认不再在单轮失败后自动落分片。先给单轮一次高预算机会；
      // 低预算模型直接走骨架，避免白跑 1~3 分钟后被截断。
      let singleError = '';
      const shouldTrySingle = !opts?.allowChunked && (outputBudget === 0 || outputBudget >= PRD_PARSE_OUTPUT_BUDGET_MIN);
      if (shouldTrySingle) {
        const ai = await AIService.askJson(toolId, system, `【PRD 文档】\n${docText}`, (content) =>
          parseJsonObjectWithRecovery(content, 'AI 未返回有效的 PRD 解析结果（需 JSON 对象），请检查文档内容或更换模型'),
          {
            timeoutMs: PRD_PARSE_TIMEOUT_MS,
            retrySystem: systemCompact,
            maxTokens: PRD_PARSE_SINGLE_MAX_TOKENS,
            minMaxTokens: PRD_PARSE_MIN_OUTPUT_TOKENS,
            signal: totalAc.signal,
            cardKey: PRD_IMPORT_CARD,
            rateLimitBackoffMs: 15_000,
          },
        );
        // retried=true 说明首轮已截断、第二次是精简模式：这不是可接受的高质量结果，转骨架。
        if (ai.ok && !ai.retried) {
          const obj = ai.data as Record<string, unknown>;
          const requirements = capPrdRequirements(filterPrdRequirements(normalizeRequirements(Array.isArray(obj.requirements) ? obj.requirements : [])));
          const drafts0 = normalizePrdPlans(Array.isArray(obj.plans) ? obj.plans : []);
          if (requirements.length === 0 && drafts0.length === 0) throw new Error('AI 未能从 PRD 中解析出需求或计划，请确认文档内容或更换模型');
          const final = finalizePrdParseResult(requirements, drafts0, docText);
          return { ...final, parsePath: 'single' as const, budgetWarn };
        }
        singleError = ai.ok ? '首轮输出触发精简重试（可能已被截断）' : (ai.error ?? '单轮解析失败');
      }

      if (totalTimedOut) {
        throw new Error(`PRD 解析超过 ${PRD_PARSE_TOTAL_TIMEOUT_MS / 1000}s 总预算已中止——请拆分文档或更换更快的模型后重试`);
      }

      const skeleton = await parsePrdSkeleton(toolId, docText, totalAc.signal, budgetWarn);
      if (skeleton) return skeleton;
      throw new PrdParseError(
        'PRD_PARSE_TRUNCATED',
        `单轮 PRD 解析输出超限${singleError ? `（${singleError}）` : ''}，骨架模式也未成功。`
        + '请先在「模型管理」把该模型的 max_tokens 调到 16K~32K（或更换输出上限更高的模型）后重试；'
        + '如需强制分片解析，请把文档拆小或显式调用分片通道——分片会降低 WBS 结构质量，系统不再自动回退。',
      );
    } finally {
      clearTimeout(totalTimer);
    }
  },

  /**
   * T02401-H：长 PRD 分片多轮解析——首轮单次输出被截断时，把文档按标题边界切成 ≤PRD_CHUNK_MAX 片，
   * 逐片独立提取（每片输出预算同样托底 PRD_PARSE_MIN_OUTPUT_TOKENS），再合并去重、全局重排编号。
   * 片数 ≤1（文档不长，分片无意义）返回 null，调用方回退原单轮路径。
   * T03700：片失败不再整链作废——限流（429）片先退避重试（20s/40s，钳制在剩余预算内）；退避后仍失败的片
   * 记入 failedChunks，与预算中止同样按「有损交付」返回已解析片的合并结果（truncatedNote 显式标注缺失片），
   * 避免 6/7 片已解析成果被一个限流片全数作废。仅当全部片都解析不出内容时才返回 null 回退单轮。
   * `signal` 由调用方的总预算控制：到点即停止后续分片，并尽量返回已解析完的片，不把请求拖到代理层超时。
   * `deadlineAt` 为总预算截止时刻：限流退避等待用它钳制时长，退避不会把 270s 预算烧穿。
   */
  async aiParsePrdChunked(toolId: string, docText: string, system: string, signal?: AbortSignal, deadlineAt?: number): Promise<{
    requirements: Array<{ reqNo: string; title: string; content: string; sourceRef: string; priority: string; type?: string; acceptanceRefs?: string[] }>;
    drafts: PrdPlanDraft[];
    coverageWarn?: string;
    uncoveredReqNos?: string[];
    missedReqNos?: string[];
    coverageGate?: PrdCoverageGate;
    parseWarnings?: string[];
    truncatedNote?: string;
    /** T02270 复议：分片完整跑完时的信息性提示（见 aiParsePrd 同名字段口径） */
    parseNote?: string;
    /** T03700+：缺失分片（含原文）——有损交付时随响应透出，前端展示并提供单片补解析 */
    failedChunks?: PrdFailedChunk[];
    /** T03700+：系统自动补齐的计划行对应的需求编号（原缺口需求） */
    autoFilledReqNos?: string[];
    /** T05571：源文档条目补齐（设计/测试文档独有编号在合并草稿中缺失时生成的 normal 行） */
    sourceEntryFilled?: Array<{ id: string; label: string; title: string; description: string; excerpt: string }>;
    /** 2026-11-10 质量复核优化②：跨片合并后检测到的并行 WBS 套数 */
    wbsGroups?: number;
  } | null> {
    const chunks = splitPrdChunks(docText, PRD_CHUNK_CHARS, PRD_CHUNK_MAX);
    if (chunks.length <= 1) return null;
    // T04010：记录每片在全文中的字符区间——失败片索引入库只存区间，原文按 prd_docs.content_md 现切，
    // 不再为「关窗后还能补解析」另存一份正文（会与 PRD 管理视图的正文双轨）。
    const chunkSpans: Array<{ start: number; end: number }> = [];
    {
      let cursor = 0;
      for (const text of chunks) {
        const at = docText.indexOf(text, cursor);
        const start = at >= 0 ? at : cursor;
        chunkSpans.push({ start, end: start + text.length });
        cursor = start + text.length;
      }
    }
    const n = chunks.length;
    // T02270 复议：槽位按原片序号对齐——并发完成顺序是乱的，若按完成顺序收集，
    // 合并去重的「首见优先」会随网络抖动漂移，同一文档两次解析可能得到不同的编号顺序。
    const slots: Array<PrdParsePart | null> = new Array(n).fill(null);
    let aborted = false;
    // T03700：限流自适应并发——首次撞 429 后把后续波次并发降到 PRD_CHUNK_RATE_CONCURRENCY（本波内不回改），
    // 给免费档供应商的并发/RPM 限制让路；未再撞限流则后续片沿用降档值跑完（宁慢勿废）。
    let waveConcurrency = PRD_CHUNK_CONCURRENCY;
    /** T03700：退避重试后仍失败的片序号——交外层按有损交付，不再抛错作废整链 */
    const failedChunkIdx: number[] = [];
    /** T03700+：失败片的归因（限流/解析错误），用于界面上区分「稍后重试」与「换模型/拆文档」 */
    const failInfo = new Map<number, { reason: PrdFailedChunk['reason']; message?: string }>();
    const parseOne = async (i: number): Promise<void> => {
      // T02983：分片内再加一道输出规模上限——单轮耗时几乎全花在生成上（5 片 × 40 需求 + 60 计划），
      // 把每片压到 32/45 后实测总耗时 106s（不改上限 121s）；按 5 片×32=160 的总容量仍覆盖 128 条需求。
      const sysI = system
        + `\n【分片解析·第 ${i + 1}/${n} 片】本片只是完整文档的一部分：只解析本片出现的需求与计划，不要臆测其它片的内容；`
        + 'requirements 的 reqNo 从 REQ-001 起片内顺序编号（系统合并时会全局去重重排）；plans 的 WBS 编号保留原文写法。'
        + '\n【分片规模控制】本片 requirements 最多 32 条、plans 最多 45 条，保证 JSON 完整闭合优先——宁可少几条也不得输出到被截断。'
        // 2026-11-10 质量复核优化②：每片各产一套完整 WBS 是「7 套并行里程碑」的直接成因
        + '\n【WBS 一致性】只有本片确实包含原文「里程碑/阶段」定义章节时才输出里程碑行；否则只输出 normal 明细任务，'
        + '禁止另起一套 1/2/3 章号或 M1~Mn 里程碑编号——所有分片共用同一套全局 WBS。';
      // T03700：片级解析循环——限流错误退避重试同一片（askJson 内部重试也按 rateLimitBackoffMs 先等再试），
      // 非限流错误保持原语义立即失败；每轮等待前检查剩余预算与中止信号。
      let lastError = '';
      for (let round = 1; round <= PRD_CHUNK_RATE_ROUNDS; round += 1) {
        const ai = await AIService.askJson(toolId, sysI, `【PRD 文档·第 ${i + 1}/${n} 片】\n${chunks[i]}`, (content) =>
          parseJsonObjectWithRecovery(content, 'AI 未返回有效的 PRD 分片解析结果（需 JSON 对象）'),
          // T02983：分片较重试一次时改用**更小规模**的提示词——实测单片 JSON 两次不闭合占 130s+101s 后整单失败，
          // 同规模重试只是白等；压缩到 20/25 条能显著提高闭合率（缺的条目由合并后的覆盖告警暴露，不静默）。
          { timeoutMs: PRD_PARSE_TIMEOUT_MS, minMaxTokens: PRD_PARSE_MIN_OUTPUT_TOKENS, signal, cardKey: PRD_IMPORT_CARD, rateLimitBackoffMs: 15_000, retrySystem: sysI
            + '\n【压缩重试·必须闭合】上次输出无法解析为 JSON：本次 requirements ≤20 条、plans ≤25 条，title ≤20 字、content/description ≤30 字；只输出一个 JSON 对象，禁止解释与代码围栏。' },
        );
        if (ai.ok) {
          const obj = ai.data as Record<string, unknown>;
          slots[i] = {
            requirements: normalizeRequirements(Array.isArray(obj.requirements) ? obj.requirements : []),
            drafts: normalizePrdPlans(Array.isArray(obj.plans) ? obj.plans : []),
          };
          return;
        }
        lastError = ai.error ?? '';
        // 总预算到点导致的停止不该作废已完成的片：标记后由外层收尾，把已解析部分交付给调用方。
        if (signal?.aborted) { aborted = true; return; }
        if (!isRateLimitError(lastError)) {
          failInfo.set(i, { reason: 'error', message: lastError.slice(0, 300) });
          break;
        }
        if (round >= PRD_CHUNK_RATE_ROUNDS) break;
        // 限流退避：降档后续波次并发 + 指数等待（20s/40s，钳制在剩余预算内）；预算不足以再等则放弃该片
        waveConcurrency = Math.min(waveConcurrency, PRD_CHUNK_RATE_CONCURRENCY);
        const wait = rateLimitBackoffMs(round, deadlineAt);
        if (wait <= 0) break;
        await sleepMs(wait, signal);
        if (signal?.aborted) { aborted = true; return; }
      }
      // T03700+：走到这里说明该片最终失败。限流轮次耗尽与「预算不足以再退避」都归类为 rate-limit，
      // 但把原因写进 message，界面可据此提示「稍后重试」还是「换模型/拆文档」。
      failInfo.set(i, {
        reason: isRateLimitError(lastError) ? 'rate-limit' : 'error',
        message: (lastError || '分片解析未成功').slice(0, 300),
      });
      failedChunkIdx.push(i);
    };
    // T02983：有界并发把总时长压到可用预算内；T03700：波次大小改读自适应值——限流降档后下一波自动变小，
    // 已不抛错短路（片失败交给 failedChunks 有损交付），Promise.all 只等本波全部落定。
    let start = 0;
    while (start < n && !aborted) {
      const size = Math.min(waveConcurrency, n - start);
      const batch: Array<Promise<void>> = [];
      for (let i = start; i < start + size; i += 1) batch.push(parseOne(i));
      await Promise.all(batch);
      start += size;
    }
    const parts = slots.filter((p): p is PrdParsePart => p !== null);
    if (parts.length === 0) return null;
    const merged = mergeChunkedPrdParts(parts);
    if (merged.requirements.length === 0 && merged.drafts.length === 0) return null;
    // 2026-11-10 质量复核优化②：跨片按归一化标题去重（reqNos 取并集，不丢关联）；
    // 结构性的「多套 WBS 合并」不在此静默执行——交给导入前用户确认的一键归一化，避免误删业务不同的同题行。
    const deduped = dedupeDraftsByNormalizedTitle(merged.drafts);
    // T05573：多套并行 WBS 自动收敛——检测到多套时把后续套章号顺延到前一套最大章号之后
    const wbsNormalized = normalizeWbsGroups(deduped.drafts);
    // 2026-11-18：仅顺延章号不够（8 片 = 40 个里程碑），再按标题相似度折叠重复阶段到 ≤6 个，
    // normal 按 parentCode / 最近前置里程碑重挂 Mx.y——这是分片结果能过「里程碑 ≤8」硬闸的关键。
    const wbsCollapsed = collapseRepeatedWbsGroups(wbsNormalized.drafts, 6);
    const wbsFinal = wbsCollapsed.drafts;
    const preWbsInfo = detectWbsGroups(wbsFinal);
    const collapseNote = wbsCollapsed.collapsedMilestones > 0
      ? `；已折叠 ${wbsCollapsed.collapsedMilestones} 个重复里程碑（保留 ${wbsCollapsed.milestones} 个阶段）`
      : '';
    const wbsNote = (wbsNormalized.groups > 1
      ? `已自动收敛 ${wbsNormalized.groups} 套并行 WBS（${wbsNormalized.renumberedMilestones} 个里程碑、${wbsNormalized.renumberedNormals} 条明细章号顺延）；${deduped.merged > 0 ? `已按归一化标题合并 ${deduped.merged} 条同题计划` : ''}`
      : formatWbsNote(preWbsInfo.groups, preWbsInfo.milestones, deduped.merged)) + collapseNote;
    // 2026-11-17 结构优化：不再把未挂接需求补成「REQ-xxx 实现/验证」计划行——
    // 这些行没有 wbsCode/parentCode/priority/验收，既造碎片又破坏 30~40 条粒度目标。
    const drafts = wbsFinal as PrdPlanDraft[];
    ensurePrdPlanDepth(drafts);
    const filledReqNos: string[] = [];
    // T03700+：缺失片统一收集（失败 + 因预算中止而未跑的），并带上原文——前端据此展示/复制/单独补解析。
    const failedChunks: PrdFailedChunk[] = [];
    for (let i = 0; i < n; i += 1) {
      if (slots[i]) continue;
      const info = failInfo.get(i);
      failedChunks.push({
        index: i + 1,
        total: n,
        reason: info?.reason ?? (aborted || signal?.aborted ? 'aborted' : 'not-run'),
        message: info?.message,
        chars: chunks[i].length,
        start: chunkSpans[i].start,
        end: chunkSpans[i].end,
        text: chunks[i],
      });
    }
    const complete = !aborted && !signal?.aborted && failedChunks.length === 0;
    // 2026-11-18：分片路径与单轮/骨架共用同一收口——源需求补齐、AC 兜底、P2/P3 范围过滤、
    // normal 上限收敛与反向覆盖都走 finalizePrdParseResult，避免「分片结果绕过质量门」。
    const finalized = finalizePrdParseResult(merged.requirements, drafts, docText);
    const finalDrafts = finalized.drafts;
    const wbsInfo = detectWbsGroups(finalDrafts);
    const uncoveredReqNos = finalized.uncoveredReqNos ?? [];
    const coverageWarn = finalized.coverageWarn ?? '';
    // T02270 复议：分片跑完是**无损**结果（明细比精简模式完整），走 parseNote 普通日志；
    // 只有真的没跑完（预算中止 / 存在失败片）才用 truncatedNote 触发 ⚠——否则用户无法区分「完整分片」与「有损降级」。
    // T03700：失败片显式列出片号与原因类别，缺失内容不静默。
    const failIdx = failedChunks.filter((f) => f.reason === 'rate-limit' || f.reason === 'error').map((f) => f.index);
    const hasError = failedChunks.some((f) => f.reason === 'error');
    const truncatedNote = failIdx.length > 0
      ? `分片解析第 ${failIdx.join('、')} 片失败（${hasError ? '限流重试/解析错误，重试后仍未成功' : '限流退避重试后仍未成功'}），已返回其余 ${parts.length}/${n} 片合并结果——缺失片的内容未包含，可在下方「缺失分片」查看原文并单独补解析（或稍后重试该文档 / 更换模型工具）`
      : complete
        ? ''
        : `文档较长且解析达到 ${PRD_PARSE_TOTAL_TIMEOUT_MS / 1000}s 总预算，已返回前 ${parts.length}/${n} 片合并结果——未解析的片已在下方「缺失分片」列出，可单独补解析或拆分文档后重试`;
    const parseNote = complete
      ? `文档较长，已自动分 ${n} 片解析并合并去重（需求 ${merged.requirements.length} 条、计划 ${finalDrafts.length} 条${filledReqNos.length > 0 ? `，其中自动补齐 ${filledReqNos.length} 条缺口需求` : ''}）`
        + (wbsNote ? `；${wbsNote}` : '')
      : undefined;
    return {
      requirements: merged.requirements,
      drafts: finalDrafts,
      coverageWarn,
      uncoveredReqNos,
      missedReqNos: finalized.missedReqNos,
      coverageGate: finalized.coverageGate,
      parseWarnings: finalized.parseWarnings,
      truncatedNote,
      parseNote,
      failedChunks: failedChunks.length > 0 ? failedChunks : undefined,
      autoFilledReqNos: filledReqNos.length > 0 ? filledReqNos : undefined,
      wbsGroups: wbsInfo.groups,
    };
  },

  /** T00763：导入 PRD 解析结果——事务创建需求项 + 计划（含 req_ids 关联）+ 可选同步生成待办任务。 */
  /** T00712（D-5）：返回 unlinkedReqNos——reqNos 引用了本次导入中不存在的需求编号时不再静默丢弃。 */
  /** T00763：input.prdMd（PRD Markdown 原文）非空时完整落库 prd_docs，并回填需求行 prd_id——供矩阵「查看PRD」与 AI 上下文反查。 */
  /**
   * T01875：重复导入的计划行口径（T01869 只回传事实、不改落库，本单把口径定下来）——
   * 默认 `onDuplicatePlan:'new'`：延续 T01867/T01921 已确立的「已有条目一律不动，新行让号」同构口径，
   *   撞名不再并排同名，新行标题自动带 `（N）` 区分后缀；
   * 显式 `'reuse'`：幂等重跑，按标题命中未归档同名原行补差异与需求关联，**绝不改原行 status/progress**。
   */
  importPrd(projectId: string, input: {
    requirements?: Array<{ reqNo?: string; title: string; content?: string; sourceRef?: string; priority?: string; sourceIndex?: number; type?: string; acceptanceRefs?: string[] }>;
    // T01001：plans 行支持 kind（milestone=里程碑 / normal=普通任务），导入时据此区分，不再全部转成普通任务
    plans?: Array<{ title: string; description?: string; durationDays?: number; startDate?: string; reqNos?: string[]; assignee?: string; kind?: PlanKind; complexity?: number; status?: PlanStatus } & PrdPlanExtras>;
    createTasks?: boolean;
    prdMd?: string;
    prdFilename?: string;
    /** T06417：随本次导入上传的 HTML Demo（挂主 PRD；文件本体落 DATA_DIR/prd-demos） */
    demoHtml?: string;
    demoFilename?: string;
    /** T04064：多文件导入时逐份保留原文与原名，每份一条 prd_docs；T04897：docKind 标注文档类型 */
    prdDocs?: Array<{ filename?: string; contentMd?: string; docKind?: 'prd' | 'design' | 'test' }>;
    onDuplicatePlan?: 'new' | 'reuse';
    /** 2026-11-17：仅供测试/迁移的显式质量门豁免；缺省严格拦截 */
    allowQualityOverride?: boolean;
    /** T09175：存在 P0/P1 未覆盖/仅覆盖核对卡时，必须显式确认放行并记录确认人/时间 */
    confirmCoverage?: boolean;
    confirmCoverageGaps?: boolean;
    confirmedBy?: string;
    confirmedAt?: string;
  }): { requirements: number; requirementsCreated: number; reusedRequirements: number; plans: number; tasks: number; unlinkedReqNos: string[]; prdId?: string; prdIds: string[]; reqNoMap: Array<{ from: string; to: string }>; dupPlanTitles: Array<{ title: string; existing: number; renamedTo?: string; reusedPlanId?: string }>; reusedPlans: number; ambiguousReqNos: string[]; orphanRequirements: Array<{ reqNo: string; title: string }>; planRowIds: Array<string | null>; demo?: PrdImportDemoRef; coverageGate: PrdCoverageGate; uncoveredReqNos: PrdUncoveredRequirement[]; missedReqNos: Array<{ reqNo: string; title: string; priority: string; action: string }>; coverageConfirm?: { confirmedBy: string; confirmedAt: string; reqNos: string[] } } {
    const db = getDb();
    if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) throw new Error('项目不存在');
    const reqs = (input.requirements ?? []).filter((r) => r?.title?.trim());
    const planItems = (input.plans ?? []).filter((p) => p?.title?.trim());
    const reqByNo = new Map<string, PrdTaskReqLookup>();
    for (const r of reqs) {
      const key = normalizedReqNoKey(r.reqNo ?? '');
      if (key && !reqByNo.has(key)) reqByNo.set(key, r);
    }
    preparePrdImportPlanRows(planItems, reqs);
    if (reqs.length === 0 && planItems.length === 0) throw new Error('没有可导入的需求或计划条目');
    // 2026-11-17：质量门在落库前二次校验。带 PRD 结构信号（prdDocs/prdMd/wbsCode/parentCode）才启用，
    // 避免把「无需求的普通计划回写」也按 PRD 标准拦掉。
    const qualitySignal = !!input.prdMd || (input.prdDocs?.length ?? 0) > 0
      || planItems.some((p) => !!p.wbsCode || !!p.parentCode || !!p.sourceSection || !!p.acceptanceRefs?.length);
    const emptyCoverageGate: PrdCoverageGate = { ok: true, blocked: false, needsConfirm: false, blockingReqNos: [], onlyCoverageReqNos: [], uncovered: [], message: '' };
    let importCoverageGate: PrdCoverageGate = qualitySignal ? emptyCoverageGate : buildPrdCoverageGate(reqs, planItems);
    let coverageConfirm: { confirmedBy: string; confirmedAt: string; reqNos: string[] } | undefined;
    const prdDocsText = (input.prdDocs ?? [])
      .filter((d) => !d.docKind || d.docKind === 'prd')
      .map((d) => (d.contentMd ?? '').trim())
      .filter(Boolean);
    // T09171 走查：多文件 PRD 必须合并全部主 PRD 正文做追溯校验；仅取第一份会放过后续文件中被删改的需求。
    const gateDocText = prdDocsText.length > 0
      ? prdDocsText.join('\n\n---\n\n')
      : (input.prdMd ?? '').trim();
    if (qualitySignal) {
      // 2026-11-27 P0：把本次导入的 PRD 原文交给质量门，校验原文编号是否完整进入矩阵、
      // 计划引用是否与 req_ids 同源；旧签名（无原文）保持兼容。
      const gate = validatePrdImportDraft(planItems, reqs, gateDocText);
      importCoverageGate = gate.coverageGate;
      const coverageError = gate.coverageGate.blocked ? gate.coverageGate.message : '';
      const nonCoverageErrors = coverageError ? gate.errors.filter((e) => e !== coverageError) : gate.errors;
      if (nonCoverageErrors.length > 0 && !input.allowQualityOverride) {
        throw new Error(`PRD 导入质量门未通过（${nonCoverageErrors.length} 项）：\n- ${nonCoverageErrors.join('\n- ')}`);
      }
    }
    // T09171/T09175：无论是否带 PRD 结构信号，只要带回计划行，P0/P1 未被真实任务承接就必须阻断；
    // 唯一放行方式：显式 confirmCoverage/confirmCoverageGaps 且提供非空确认人（测试豁免除外），并留痕确认人/时间。
    const coverageApplicable = planItems.length > 0;
    const explicitlyConfirmed = input.confirmCoverageGaps === true || input.confirmCoverage === true;
    const confirmedBy = (input.confirmedBy ?? '').trim();
    if (coverageApplicable && importCoverageGate.blocked && !input.allowQualityOverride) {
      if (!explicitlyConfirmed || !confirmedBy) {
        const detail = importCoverageGate.uncovered.slice(0, 8)
          .map((x) => `${x.reqNo}《${x.title.slice(0, 16)}》${x.onlyCoverage ? '（仅覆盖核对卡）' : '（未覆盖）'}`).join('、');
        // 2026-12-23：面向导入面板用户的文案——不再暴露 confirmCoverageGaps/confirmedBy 等接口参数名；
        // 同时把结构化覆盖门挂到 error 上，路由透传给前端，界面据此渲染「导入阻断」区与勾选放行入口。
        const err = new Error(
          `PRD 导入被未覆盖需求阻断：${importCoverageGate.message}。`
          + `请先补齐真实交付任务，或在导入面板「导入阻断」区勾选「确认放行导入」并填写确认人后重试（${detail}${importCoverageGate.uncovered.length > 8 ? '…' : ''}）`,
        ) as Error & { code?: string; details?: Record<string, unknown> };
        err.code = 'PRD_COVERAGE_BLOCKED';
        err.details = {
          coverageGate: importCoverageGate,
          uncoveredReqNos: importCoverageGate.uncovered,
          missedReqNos: importCoverageGate.blockingReqNos,
        };
        throw err;
      }
    }
    if (coverageApplicable && importCoverageGate.blocked && (input.allowQualityOverride || (explicitlyConfirmed && confirmedBy))) {
      coverageConfirm = {
        confirmedBy: confirmedBy || (input.allowQualityOverride ? 'quality-override' : '未署名确认人'),
        confirmedAt: (input.confirmedAt ?? '').trim() || new Date().toISOString(),
        reqNos: importCoverageGate.blockingReqNos,
      };
      try {
        logService.log('WARN', 'prd', `[PRD导入覆盖放行] ${coverageConfirm.confirmedBy} @ ${coverageConfirm.confirmedAt} 放行未覆盖需求 ${coverageConfirm.reqNos.join('、')}`);
      } catch { /* 日志失败不阻断导入 */ }
    }
    // T01001 二轮：落库前统一汇总里程碑工期（= 其下明细之和），覆盖直接调 import-prd / MCP 未做汇总的路径
    const planKinds = planItems.map((p) => (p.kind ?? resolvePrdKind(p.title, p.kind, p.wbsCode)));
    // 2026-11-10 质量复核优化⑥：工期汇总与 child 归属共用同一「跳过补齐行」判定，杜绝两边口径漂移
    const planDurations = milestoneDurations(
      planItems.map((p, i) => ({ kind: planKinds[i], durationDays: p.durationDays, title: p.title, wbsCode: p.wbsCode, parentCode: p.parentCode })),
      (i) => isGapFillPlan({ title: planItems[i]?.title, description: planItems[i]?.description }),
    );
    // T05440（P0-3）：导入默认排期。AI 只给 durationDays 不给 startDate，旧行为是全部落「今天」
    // （insertNewBatchRow 的空则今天），实测 146/146 条 start_date 同一天，甘特图与里程碑包络全失真。
    // 仅当「所有计划行都没给 startDate」时按 WBS 顺序串行补排（里程碑与明细一起排）：
    // 这样每个里程碑的「日历包络」正好等于其子项工期之和，与 P0-2 的工期口径完全自洽；
    // 任何一行给了 startDate 都视为调用方自己排了期，本段整段跳过，保留手工排期。
    const hasAnyStart = planItems.some((p) => !!p.startDate);
    const planStarts: Array<string | undefined> = planItems.map((p) => p.startDate);
    if (!hasAnyStart) {
      const calSchedule = loadCalendar();
      let cursor = fmt(new Date());
      const tree = deriveWbsTree(planItems.map((p, i) => ({ title: p.title, kind: planKinds[i], wbsCode: p.wbsCode, parentCode: p.parentCode })));
      const scheduled = new Set<number>();
      const durationOf = (i: number): number => Math.max(1, Math.round(Number(planDurations[i]) || 1));
      const scheduleNode = (idx: number): void => {
        if (scheduled.has(idx)) return;
        scheduled.add(idx);
        planStarts[idx] = cursor;
        if (planKinds[idx] === 'milestone') {
          // 里程碑：自身起点 = 第一个子项起点；子项按顺序串行；无子项时给 1 天占位
          const children = tree.childrenOf[idx] ?? [];
          if (children.length === 0) {
            cursor = nextWorkday(calcEndDate(cursor, durationOf(idx), calSchedule), calSchedule);
            return;
          }
          for (const child of children) scheduleNode(child);
          // 守卫：子项工期和与里程碑 duration 不等时，按子项实际包络继续推进（工期已在前面按树汇总）
          const lastEnd = children.reduce((max, child) => {
            const st = planStarts[child] ?? cursor;
            const d = durationOf(child);
            const end = calcEndDate(st, d, calSchedule);
            return end > max ? end : max;
          }, cursor);
          cursor = nextWorkday(lastEnd, calSchedule);
          return;
        }
        cursor = nextWorkday(calcEndDate(cursor, durationOf(idx), calSchedule), calSchedule);
      };
      // 结构优先：从根（里程碑/孤儿任务）按树排期；无结构时退回数组顺序串行
      if (tree.hasStructure) {
        for (const root of tree.roots) scheduleNode(root);
        // 兜底：树构建失败/遗漏的行仍按原顺序补齐，避免出现 undefined startDate
        for (let i = 0; i < planItems.length; i += 1) if (!scheduled.has(i)) scheduleNode(i);
      } else {
        for (let i = 0; i < planItems.length; i += 1) scheduleNode(i);
      }
    }
    const t = now();
    let taskCount = 0;
    const unlinkedReqNos = new Set<string>();
    const reqNoMap: Array<{ from: string; to: string }> = []; // T01867：撞号顺延明细（请求编号 → 实际落库编号）
    // T01995：多来源合并导入的两处静默缺陷补漏——
    // ① ambiguousReqNos：同一「PRD 原编号」被本次 payload 的两行争用（两份 PRD 各自从 REQ-001 起号且调用方未分表重编号）。
    //    旧实现只把歧义静默吸收成「后写覆盖先写」，前一份文档的关联被悄悄改挂到后一份的行上
    //    （实测 mtask四期 前 20 行零关联），这里点名回传；归属仍沿用既有覆盖语义，不改 T01921 已复验的关联口径。
    // ② orphanRequirements：本次新建却零计划/待办关联的需求行。unlinkedReqNos 只校验编号存在性，
    //    「挂错行」因编号存在而完全不报警，这里按行清点，让同类问题不再静默通过。
    const ambiguousReqNos = new Set<string>();
    const newReqs: Array<{ id: string; reqNo: string; title: string }> = [];
    // T02303 甲：reuse 模式下命中的存量需求行（不新建、不改写），供回传 reusedRequirements 计数
    const reusedReqs: Array<{ id: string; reqNo: string; title: string }> = [];
    const linkedReqIds = new Set<string>();
    // T00763 / T01156-3：PRD 原文落库与同名/同内容覆盖复用（口径与逐段说明见 persistPrdDocForImport）
    // T04064：多来源文件逐份落库，需求行按 sourceIndex 回填各自文档；单文档口径保持不变
    const { docIds, legacyPrdId, demo } = persistPrdDocsForImport(db, projectId, input, t);
    const prdId = docIds[0] ?? legacyPrdId;
    // T01869 / T01875：同名计划的处置口径与 planTargets/dupPlanTitles 生成见 resolveImportPlanTargets。
    const reuseMode = input.onDuplicatePlan === 'reuse';
    const { planTargets, dupPlanTitles } = resolveImportPlanTargets(db, projectId, planItems, reuseMode, planKinds);
    const reusedPlans = planTargets.filter((x) => x.reuseId).length;
    // 2026-11-17：结构化依赖——parentCode → 标题，供 createBatch 写 child/serial 边。
    // 里程碑→child、普通→serial 的语义由 createBatch/linkBatchDeps 统一裁决，导入通道不再另写一套。
    const codeToTitle = new Map<string, string>();
    planItems.forEach((p, i) => {
      const code = wbsCodeOf({ title: p.title, wbsCode: p.wbsCode });
      if (code) codeToTitle.set(code, p.title);
      // 兼容「依赖直接写标题」的调用方：标题本身也可作为依赖键
      codeToTitle.set(p.title, planTargets[i]?.title ?? p.title);
    });
    const depsOnOf = (i: number): string[] => {
      const p = planItems[i];
      if (!p) return [];
      const out: string[] = [];
      const parentCode = parentCodeOf({ title: p.title, kind: planKinds[i], wbsCode: p.wbsCode, parentCode: p.parentCode });
      const parentTitle = parentCode ? codeToTitle.get(parentCode) : undefined;
      if (parentTitle && parentTitle !== p.title) out.push(parentTitle);
      // 同一父节点下按 WBS 顺序串行：前一条普通任务是 current 前置（避免 34 条同起点并行执行）
      if (parentCode) {
        for (let j = i - 1; j >= 0; j -= 1) {
          if (planKinds[j] !== 'normal') continue;
          const prev = planItems[j];
          if (!prev) continue;
          if (parentCodeOf({ title: prev.title, kind: planKinds[j], wbsCode: prev.wbsCode, parentCode: prev.parentCode }) !== parentCode) continue;
          const prevTitle = planTargets[j]?.title ?? prev.title;
          if (prevTitle !== p.title) out.push(prevTitle);
          break;
        }
      }
      for (const dep of p.dependsOn ?? []) {
        const key = dep.trim();
        if (!key) continue;
        const title = codeToTitle.get(key) ?? key;
        if (title !== p.title) out.push(title);
      }
      return [...new Set(out)];
    };
    let insertedPlans = 0; // 实际新建的计划行数（reuse 命中的行不计数，返回给调用方区分「新建/复用」）
    // T02131：与 planItems 下标对齐的计划行 id，事务内外都要用（返回值 planRowIds 给调用方回填依赖）
    const planIds: Array<string | null> = new Array(planItems.length).fill(null);
    db.transaction(() => {
      // 1) 需求项（矩阵行）——reqNo → id 映射供计划/待办关联
      // T01995：两个编号空间分开登记——
      //   noToId         落库编号（顺延后的实际编号）→ id，权威；
      //   requestedToId  PRD 原编号 → id，计划条目引用的就是这个空间（T01921 的顺延不断链靠它）。
      // 查号按「原编号空间优先」：原编号 REQ-013 撞上别行的落库新号 REQ-013 属正常顺延产物，
      // 不能被当成歧义误报（否则每次增量导入都会红一片），只有同一原编号被本次两行争用才是真歧义。
      const noToId = new Map<string, string>();
      const requestedToId = new Map<string, string>();
      // T02131：编号解析补第三层回落——计划引用「上一次导入已建好的矩阵行」。
      // 旧实现只认本次 payload 的编号空间，增量回写（计划挂到既有 REQ-021）会被判 unlinkedReqNos
      // 并静默丢关联，正是四期 K1~K8「计划无矩阵、无待办」那类孤儿的成因之一。
      // 项目内 req_no 唯一（T01872 唯一索引），按号定位是确定性的。
      const existingReqId = makeExistingReqLookup(db, projectId);
      const findReqId = (n: string) => findPrdReqId(requestedToId, n) ?? findPrdReqId(noToId, n) ?? existingReqId(n);
      // T01867 / T01995：需求项落库与两个编号空间登记（口径见 insertPrdRequirementsForImport）
      // T02300：判重+让号摘成纯读函数，落库只消费其结果——preview 与 import 从此共用同一张查找表，
      // 「预演报的数」与「实落库的数」不可能分叉（分叉正是 T01869 那类误判的温床）。
      const reqPlan = resolveImportReqPlan(db, projectId, reqs, reuseMode, reqNoMap);
      insertPrdRequirementsForImport(db, projectId, reqPlan, {
        t, prdIds: docIds, fallbackPrdId: legacyPrdId, noToId, requestedToId, ambiguousReqNos, newReqs, reusedReqs,
      });
      // 2026-11-27 P1：落库编号顺延后，计划/任务描述补「原编号→矩阵编号」对照，避免用户把编号错位读成关联丢失。
      appendPrdReqNoMapNotes(planItems, reqNoMap);
      // 2) 计划（含 req_ids 关联）
      // T01875：planIds 与 planItems 下标对齐，元素是该条目实际落库的计划 id——
      // 新建行取 createBatch 返回值，reuse 行指向命中的原行（不新建）。
      // 旧实现（T01869 口径）一律新建且不判重，重导同一份 PRD 会留下并排同名两套计划，无法幂等重跑。
      const newIdx: number[] = [];
      planTargets.forEach((target, i) => { if (!target.reuseId) newIdx.push(i); });
      if (newIdx.length > 0) {
        const created = this.createBatch(projectId, newIdx.map((i) => ({
          title: planTargets[i].title,
          // T06417：计划描述也带 Demo 引用（待办卡是主入口，计划视图/甘特详情同样可发现）
          description: demo ? `${(planItems[i].description ?? '').trim()}${(planItems[i].description ?? '').trim() ? '\n\n' : ''}${formatPrdDemoReference(demo)}` : planItems[i].description,
          startDate: planStarts[i],
          // T01001 二轮：工期用汇总后的值（里程碑 = 其下明细之和），保证导入后两边对得上
          durationDays: planDurations[i],
          assignee: planItems[i].assignee,
          // T02131：经 MCP 计划回写通道进来的条目允许带自身状态（此前一律落到 PlanStatus 默认态「待开始」）；缺省仍是默认态
          status: planItems[i].status ?? ('todo' as PlanStatus),
          complexity: planItems[i].complexity, // T01058-FR2.1：AI 复杂度评级随导入落库
          // T01001：里程碑/普通任务在导入时确定类型，避免全部落入默认 normal；
          // AI 解析路径已由 normalizePrdPlans 推好 kind，此处的兜底覆盖直接调 import-prd/MCP 未显式传 kind 的场景
          kind: planKinds[i],
          // T09173：审计/覆盖核对卡持久化标记，防止后续状态派生/覆盖统计把它当真实交付
          auditOnly: isAuditPlan({ title: planItems[i].title, auditOnly: planItems[i].auditOnly === true }) || undefined,
          // 2026-11-17：把 parentCode/wbsCode 的真实依赖接进 createBatch（此前 PRD 通道没有 depsOn，
          // 121 条 deps 全是 child、0 条 serial，真实执行顺序完全丢失）
          depsOn: depsOnOf(i),
        })));
        insertedPlans = created.inserted;
        created.ids.forEach((id, k) => { const i = newIdx[k]; if (i !== undefined) planIds[i] = id; });
      }
      // T02881 RC3 第三刀（裁定 a）：口径与逐段说明见 repositionReusedMilestoneRows。
      if (reuseMode) repositionReusedMilestoneRows(db, projectId, planKinds, planTargets, planIds);
      // T00709 / T00712 / T01995：计划行需求关联回写（复用并集、新建覆盖，口径见 writeBackImportPlanLinks）
      writeBackImportPlanLinks(db, { t, planItems, planTargets, planIds, findReqId, unlinkedReqNos, linkedReqIds, demo });
      // 2.5) T02090 口径 A：补 child 边 + 新建里程碑的包络/进度重算（口径与逐段说明见
      //  applyImportMilestoneChildEdges；⚠ 必须在全部边写完之后统一重算）
      // 2026-11-21：先把跨阶段任务的重复 child 边降级为 serial，再补唯一父边。
      const extraParents = normalizeImportSingleChildParent(db, { planItems, planKinds, planTargets, planIds });
      applyImportMilestoneChildEdges(db, { t, planItems, planKinds, planTargets, planIds, extraParents });
      // 3) 可选：WBS → 待办任务（便于 AI 推进执行），待办同样携带 req_ids（口径见 createPrdImportTodos）
      taskCount = createPrdImportTodos(db, {
        t, projectId, createTasks: !!input.createTasks, planItems, planKinds, planTargets, planIds, findReqId, reqByNo, demo,
      });
      if (insertedPlans === 0 && reqs.length > 0) {
        // 仅导入需求（无计划）时属合法场景，不抛错
      }
    })();
    // T01995：本次新建却零计划/待办关联的需求行（仅在「有计划条目参与导入」时清点——
    // 只导需求不导计划属合法场景，全部列为零关联会变成噪音）
    const orphanRequirements = planItems.length > 0
      ? newReqs.filter((x) => !linkedReqIds.has(x.id)).map((x) => ({ reqNo: x.reqNo, title: x.title }))
      : [];
    // T02131：把「输入 plans 下标 → 实际落库计划行 id」交还调用方。
    // MCP 计划回写通道需要它来做依赖回填——撞名让号/复用命中都会让「按标题找 id」不可靠，只有下标对齐才准确。
    const planRowIds = planTargets.map((x, i) => x.reuseId ?? planIds[i] ?? null);
    return {
      requirements: reqs.length,
      // T02303 甲：把「本次 payload 需求数」与「实际新建/复用数」分开回传——
      // 旧返回只有 requirements=reqs.length，调用方（含面板/MCP）无法看出 reuse 到底有没有真的幂等，
      // 「补写一次就多出一套同标题需求行」因此长期静默。
      requirementsCreated: newReqs.length,
      reusedRequirements: reusedReqs.length,
      plans: insertedPlans,
      tasks: taskCount,
      unlinkedReqNos: [...unlinkedReqNos],
      prdId,
      prdIds: docIds,
      reqNoMap,
      dupPlanTitles,
      reusedPlans,
      ambiguousReqNos: [...ambiguousReqNos],
      orphanRequirements,
      planRowIds,
      coverageGate: importCoverageGate,
      uncoveredReqNos: importCoverageGate.uncovered,
      missedReqNos: importCoverageGate.uncovered.map((x) => ({
        reqNo: x.reqNo,
        title: x.title,
        priority: x.priority,
        action: coverageConfirm
          ? `显式确认放行，仍缺口（确认人：${coverageConfirm.confirmedBy}）`
          : planItems.length === 0
            ? '仅导入需求、无计划行，未进入覆盖门'
            : '无缺口',
      })),
      ...(coverageConfirm ? { coverageConfirm } : {}),
      ...(demo ? { demo } : {}),
    };
  },

  /**
   * T02300：PRD 导入**预演**（只读）。body 与 `importPrd` 完全一致，同一份 payload 可直接投。
   * 零写库红线：不开 `db.transaction`、全文零 INSERT/UPDATE/DELETE——「点一下预演会不会动数据」正是
   * 这条链路要消灭的顾虑，验收门用「preview 前后全库快照逐字节不变」守它。
   * 判据同源：计划侧 `resolveImportPlanTargets` + 需求侧 `resolveImportReqPlan` + 原文侧 `resolvePrdDocTarget`，
   * 全是 `importPrd` 自己在用的那几个函数；本方法不重复实现任何一条判定（另写一套判重即分叉，本单明令禁止）。
   */
  previewPrdImport(projectId: string, input: {
    requirements?: Array<{ reqNo?: string; title: string; content?: string; sourceRef?: string; priority?: string; sourceIndex?: number; type?: string; acceptanceRefs?: string[] }>;
    plans?: Array<{ title: string; description?: string; durationDays?: number; startDate?: string; reqNos?: string[]; assignee?: string; kind?: PlanKind; complexity?: number; status?: PlanStatus } & PrdPlanExtras>;
    createTasks?: boolean;
    prdMd?: string;
    prdFilename?: string;
    /** T06417：预演同样接收 Demo，只校验文件名/大小并回显，不写文件、不改库 */
    demoHtml?: string;
    demoFilename?: string;
    /** T04064：多文件导入的逐份文档（只读预演同样逐份比对是否新建/复用）；T04897：docKind 标注文档类型 */
    prdDocs?: Array<{ filename?: string; contentMd?: string; docKind?: 'prd' | 'design' | 'test' }>;
    onDuplicatePlan?: 'new' | 'reuse';
  }): {
    willCreatePlans: number; willReusePlans: number; willRenamePlans: number;
    dupPlanTitles: PrdImportDupPlanTitle[];
    requirements: number; willCreateReqs: number; willReuseReqs: number;
    reqNoMap: Array<{ from: string; to: string }>;
    ambiguousReqNos: string[]; unlinkedReqNos: string[];
    orphanRequirements: Array<{ reqNo: string; title: string }>;
    prdDoc: { action: 'none' | 'reuse' | 'create'; id?: string; by?: 'hash' | 'name' };
    prdDocs: Array<{ filename: string; action: 'none' | 'reuse' | 'create'; id?: string; by?: 'hash' | 'name' }>;
    /** 2026-11-10 质量复核优化①：每份来源文档被需求行引用的条数——零引用即「文档未参与生成」的硬证据 */
    docReferences: Array<{ filename: string; docKind: 'prd' | 'design' | 'test'; reqCount: number }>;
    planRowsPreview: Array<{ title: string; reuseId: string | null }>;
    createTasks: boolean;
    /** T06417：本次将关联的 Demo（只读预演回显；不落盘） */
    demo?: { filename: string; size: number; action: 'attach' };
    readOnly: true;
    /** T09175：预览返回结构化未覆盖需求与覆盖门状态，页面据此在预览区阻断/要求确认 */
    coverageGate: PrdCoverageGate;
    uncoveredReqNos: PrdUncoveredRequirement[];
    uncoveredReqNoList: string[];
    onlyCoverageReqNos: string[];
    missedReqNos: string[];
  } {
    const db = getDb();
    if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) throw new Error('项目不存在');
    const reqs = (input.requirements ?? []).filter((r) => r?.title?.trim());
    const planItems = (input.plans ?? []).filter((p) => p?.title?.trim());
    preparePrdImportPlanRows(planItems, reqs);
    if (reqs.length === 0 && planItems.length === 0) throw new Error('没有可导入的需求或计划条目');
    // T09175：预览与导入共用同一覆盖门判定（真实任务才计覆盖，审计/覆盖核对卡只记 only_audit）。
    const coverageGate = buildPrdCoverageGate(reqs, planItems);
    const reuseMode = input.onDuplicatePlan === 'reuse';
    const reqNoMap: Array<{ from: string; to: string }> = [];
    const planKinds = planItems.map((p) => (p.kind ?? resolvePrdKind(p.title, p.kind, p.wbsCode)));
    const { planTargets, dupPlanTitles } = resolveImportPlanTargets(db, projectId, planItems, reuseMode, planKinds);
    const reqPlan = resolveImportReqPlan(db, projectId, reqs, reuseMode, reqNoMap);
    const prdDocsPreview = previewPrdDocs(db, projectId, input);
    const firstDoc = prdDocsPreview[0];
    const prdDoc = firstDoc
      ? { action: firstDoc.action, id: firstDoc.id, by: firstDoc.by }
      : { action: 'none' as const };
    const demo = typeof input.demoHtml === 'string' && input.demoHtml.trim()
      ? { filename: normalizeDemoFilename(input.demoFilename), size: Buffer.byteLength(input.demoHtml, 'utf8'), action: 'attach' as const }
      : undefined;
    // 与 importPrd 的 findReqId 同三层口径：本次原编号空间 → 本次落库编号 → 存量按号定位（T02131 回落）
    const requestedToId = new Map<string, string>();
    const noToId = new Map<string, string>();
    for (const row of reqPlan.rows) {
      noToId.set(row.reqNo, row.targetRef);
      if (row.requested) requestedToId.set(row.requested, row.targetRef);
    }
    const existingReqId = makeExistingReqLookup(db, projectId);
    const findReqId = (n: string) => findPrdReqId(requestedToId, n) ?? findPrdReqId(noToId, n) ?? existingReqId(n);
    const unlinkedReqNos = new Set<string>();
    const linkedRefs = new Set<string>();
    for (const p of planItems) {
      for (const n of p.reqNos ?? []) {
        const ref = findReqId(n);
        if (ref) linkedRefs.add(ref); else unlinkedReqNos.add(n);
      }
    }
    // T01995 ②：本次要新建却零计划引用的需求行（import 侧只对 newReqs 清点，这里同口径）
    const orphanRequirements = planItems.length > 0
      ? reqPlan.rows.filter((x) => !x.reuseId && !linkedRefs.has(x.targetRef)).map((x) => ({ reqNo: x.reqNo, title: x.title }))
      : [];
    const baseTitles = planItems.map((p) => p.title.trim());
    // 2026-11-10 质量复核优化①：逐份统计来源文档的需求引用数。
    // T04897 的关联 design/test 文档只归档、不参与 AI 解析，必然是 0；主 PRD 之外的 prd 文档若为 0
    // 说明该文档虽落库却没有产出任何需求（多来源合并时容易被误认为「两份文档都生成了计划」）。
    const docReferences = (input.prdDocs ?? []).map((d, i) => ({
      filename: d.filename ?? `文档${i + 1}`,
      docKind: d.docKind ?? 'prd',
      reqCount: reqs.filter((r) => (r.sourceIndex ?? 0) === i).length,
    }));
    return {
      willCreatePlans: planTargets.filter((x) => !x.reuseId).length,
      willReusePlans: planTargets.filter((x) => x.reuseId).length,
      // 让号行：新建且实际标题被加了「（N）」后缀（与 dupPlanTitles 的 renamedTo 同源，计数按行）
      willRenamePlans: planTargets.filter((x, i) => !x.reuseId && x.title !== baseTitles[i]).length,
      dupPlanTitles,
      requirements: reqs.length,
      willCreateReqs: reqPlan.willCreate,
      willReuseReqs: reqPlan.willReuse,
      reqNoMap,
      ambiguousReqNos: reqPlan.rows.filter((x) => x.ambiguousRequested).map((x) => x.requested),
      unlinkedReqNos: [...unlinkedReqNos],
      orphanRequirements,
      prdDoc,
      prdDocs: prdDocsPreview,
      docReferences,
      planRowsPreview: planTargets.map((x) => ({ title: x.title, reuseId: x.reuseId })),
      createTasks: input.createTasks === true,
      coverageGate,
      uncoveredReqNos: coverageGate.uncovered,
      uncoveredReqNoList: coverageGate.blockingReqNos,
      onlyCoverageReqNos: coverageGate.onlyCoverageReqNos,
      missedReqNos: coverageGate.blockingReqNos,
      ...(demo ? { demo } : {}),
      readOnly: true,
    };
  },

  // ---------- T00763：PRD 原文文档（存储 / 查看 / 反向更新 / AI 上下文反查） ----------

  /** PRD 文档列表（按项目；不含正文，列表轻量） */
  listPrdDocs(projectId: string): Array<Record<string, unknown>> {
    const db = getDb();
    // T03159（U20）：带出 origin_hash，供前端在「确认版覆盖录入」前识别同源既有文档并给字符数摘要确认
    // T04897：带出 doc_kind（'prd'/'design'/'test'），供 PRD 管理列表与 mtask_get_prd 区分文档类型
    const rows = db.prepare(
      `SELECT id, project_id, filename, status, doc_kind, origin_hash,
              CASE WHEN COALESCE(demo_filename, '') <> '' THEN 1 ELSE 0 END AS has_demo,
              demo_filename, demo_size, demo_mime, demo_updated_at,
              LENGTH(content_md) AS content_chars, created_at, updated_at
       FROM prd_docs WHERE project_id = ? AND archived = 0 ORDER BY created_at DESC`,
    ).all(projectId) as Array<Record<string, unknown>>;
    // T06417：文件被手工清理时 has_demo 不能只信库内文件名——按实际文件存在性回填，避免界面给死链
    return rows.map((row) => ({ ...row, has_demo: getPrdDemoMeta(String(row.id ?? '')) ? 1 : 0 }));
  },

  /** T05080：已归档 PRD 文档列表（归档菜单展示；projectId 为空时返回全部项目） */
  listArchivedPrdDocs(projectId: string): Array<Record<string, unknown>> {
    const db = getDb();
    const where = projectId ? 'project_id = ? AND archived = 1' : 'archived = 1';
    const params = projectId ? [projectId] : [];
    return db.prepare(
      `SELECT id, project_id, filename, status, doc_kind, origin_hash,
              CASE WHEN COALESCE(demo_filename, '') <> '' THEN 1 ELSE 0 END AS has_demo,
              demo_filename, demo_size, demo_mime, demo_updated_at,
              LENGTH(content_md) AS content_chars, created_at, updated_at, archived_at
       FROM prd_docs WHERE ${where} ORDER BY archived_at DESC, created_at DESC`,
    ).all(...params) as Array<Record<string, unknown>>;
  },

  /** T00959：导出件头部需要的项目简要信息（名称缺失时回退「未命名项目」，不抛错以不阻断导出） */
  getProjectBrief(projectId: string): { id: string; name: string } {
    const row = getDb().prepare('SELECT id, name FROM projects WHERE id = ?').get(projectId) as { id: string; name: string } | undefined;
    return row ?? { id: projectId, name: '未命名项目' };
  },

  /** PRD 文档详情（含完整 Markdown 原文） */
  getPrdDoc(id: string): Record<string, unknown> {
    const db = getDb();
    const row = db.prepare('SELECT * FROM prd_docs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) throw new Error('PRD 文档不存在');
    // T06417：详情附带 Demo 元信息（含稳定 URL/文件是否存在）；无 Demo 时为 null，
    // 既有调用方只读 content_md/filename，不受影响。
    return { ...row, demo: getPrdDemoMeta(id) };
  },

  /** 反向更新 PRD 内容（全量覆盖）：AI 或用户经接口把修订后的 Markdown 回写原文 */
  updatePrdDoc(id: string, patch: { contentMd?: string; filename?: string }): Record<string, unknown> {
    const db = getDb();
    const row = db.prepare('SELECT id FROM prd_docs WHERE id = ?').get(id);
    if (!row) throw new Error('PRD 文档不存在');
    const contentMd = typeof patch.contentMd === 'string' ? patch.contentMd : '';
    if (!contentMd.trim()) throw new Error('contentMd 不能为空（反向更新为全量覆盖，请传入完整 Markdown 原文）');
    db.prepare('UPDATE prd_docs SET content_md = ?, filename = COALESCE(?, filename), updated_at = ? WHERE id = ?')
      .run(contentMd, typeof patch.filename === 'string' ? patch.filename : null, now(), id);
    return this.getPrdDoc(id);
  },

  // ---------- T00770：PRD 管理视图（新建 / 删除 / 状态流转 / 待确认问题） ----------

  /** 新建 PRD 文档（空白或导入的 Markdown 原文）；status 缺省 'prd'（草稿/评审中） */
  createPrdDoc(input: { projectId: string; filename: string; contentMd: string; status?: string; originHash?: string }): Record<string, unknown> {
    const db = getDb();
    if (!input.projectId) throw new Error('projectId 必填');
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(input.projectId)) throw new Error('项目不存在');
    const status = input.status === 'confirmed' ? 'confirmed' : 'prd';
    const originHash = input.originHash?.trim() ?? '';
    // T00821：覆盖模式——按同源生成批次(origin_hash)识别已录入的 PRD，命中则覆盖该条（更新正文/文件名/状态）
    // 并替换其待确认问题（先删旧，由调用方随后重新批量插入），不新建记录、不产生重复。
    if (originHash) {
      const existing = db.prepare('SELECT id FROM prd_docs WHERE project_id = ? AND origin_hash = ?').get(input.projectId, originHash) as { id: string } | undefined;
      if (existing) {
        const t = now();
        db.prepare('UPDATE prd_docs SET content_md = ?, filename = ?, status = ?, updated_at = ? WHERE id = ?')
          .run(input.contentMd ?? '', input.filename ?? '', status, t, existing.id);
        db.prepare('DELETE FROM prd_issues WHERE prd_id = ?').run(existing.id);
        logService.log('INFO', 'prd', `[PRD覆盖] project=${input.projectId} doc=${existing.id} filename=${input.filename} 覆盖时间=${t}（操作人留空）`);
        return this.getPrdDoc(existing.id);
      }
    }
    const id = uuid();
    const t = now();
    db.prepare('INSERT INTO prd_docs (id, project_id, filename, content_md, status, origin_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.projectId, input.filename ?? '', input.contentMd ?? '', status, originHash, t, t);
    return this.getPrdDoc(id);
  },

  /** 删除 PRD 文档：改为软删（归档）；待确认问题一并标记删除（T02218 deleted_at 口径） */
  deletePrdDoc(id: string): void {
    const db = getDb();
    if (!db.prepare('SELECT id FROM prd_docs WHERE id = ?').get(id)) throw new Error('PRD 文档不存在');
    const t = now();
    db.transaction(() => {
      db.prepare("UPDATE prd_issues SET deleted_at = ? WHERE prd_id = ? AND COALESCE(deleted_at, '') = ''").run(t, id);
      db.prepare('UPDATE prd_docs SET archived = 1, archived_at = ? WHERE id = ?').run(t, id);
    })();
  },

  /** T05080：还原已归档的 PRD 文档（归档 -> 活动） */
  restorePrdDoc(id: string): boolean {
    const db = getDb();
    const row = db.prepare('SELECT id, archived FROM prd_docs WHERE id = ?').get(id) as { id: string; archived: number } | undefined;
    if (!row?.archived) return false;
      db.prepare('UPDATE prd_docs SET archived = 0, archived_at = NULL, updated_at = ? WHERE id = ?').run(now(), id);
    return true;
  },

  /** T05080：彻底删除已归档的 PRD 文档（物理删，不可逆） */
  purgePrdDoc(id: string): { deleted: number } {
    const db = getDb();
    const row = db.prepare('SELECT id, archived, project_id FROM prd_docs WHERE id = ?').get(id) as { id: string; archived: number; project_id: string } | undefined;
    if (!row?.archived) return { deleted: 0 };
    const deleted = db.prepare('DELETE FROM prd_docs WHERE id = ? AND archived = 1').run(id).changes;
    if (deleted) db.prepare("DELETE FROM prd_issues WHERE prd_id = ?").run(id);
    if (deleted) purgePrdDemoFiles(id, row.project_id);
    return { deleted };
  },

  /** 状态流转：'prd'（草稿/评审中）↔ 'confirmed'（确认版） */
  setPrdDocStatus(id: string, status: string): Record<string, unknown> {
    const db = getDb();
    if (status !== 'prd' && status !== 'confirmed') throw new Error("status 仅支持 'prd' | 'confirmed'");
    if (!db.prepare('SELECT id FROM prd_docs WHERE id = ?').get(id)) throw new Error('PRD 文档不存在');
    db.prepare('UPDATE prd_docs SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id);
    return this.getPrdDoc(id);
  },

  /** 待确认问题列表（按项目；可按文档过滤；T02218：软删除条目不出现在任何列表） */
  listIssues(projectId: string, prdId?: string): Array<Record<string, unknown>> {
    const db = getDb();
    if (prdId) {
      return db.prepare("SELECT * FROM prd_issues WHERE project_id = ? AND prd_id = ? AND COALESCE(deleted_at, '') = '' ORDER BY sort_order, created_at").all(projectId, prdId) as Array<Record<string, unknown>>;
    }
    return db.prepare("SELECT * FROM prd_issues WHERE project_id = ? AND COALESCE(deleted_at, '') = '' ORDER BY sort_order, created_at").all(projectId) as Array<Record<string, unknown>>;
  },

  /** 新增待确认问题（prd_id 可空=项目级泛问题） */
  addIssue(input: { projectId: string; prdId?: string; question: string }): Record<string, unknown> {
    const db = getDb();
    if (!input.projectId) throw new Error('projectId 必填');
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(input.projectId)) throw new Error('项目不存在');
    if (!input.question?.trim()) throw new Error('question 必填');
    if (input.prdId && !db.prepare('SELECT id FROM prd_docs WHERE id = ?').get(input.prdId)) throw new Error('PRD 文档不存在');
    const id = uuid();
    const t = now();
    const max = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM prd_issues WHERE project_id = ?').get(input.projectId) as { m: number };
    db.prepare('INSERT INTO prd_issues (id, project_id, prd_id, question, answer, status, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, \'\', \'open\', ?, ?, ?)')
      .run(id, input.projectId, input.prdId ?? null, input.question.trim(), max.m + 1, t, t);
    return db.prepare('SELECT * FROM prd_issues WHERE id = ?').get(id) as Record<string, unknown>;
  },

  /** 编辑待确认问题（问题内容 / 结论 / 状态 open↔resolved / AI建议；T02218：已软删除的拒绝编辑） */
  updateIssue(id: string, patch: { question?: string; answer?: string; status?: string; suggestion?: string }): Record<string, unknown> {
    const db = getDb();
    const row = db.prepare('SELECT * FROM prd_issues WHERE id = ?').get(id) as
      { status: string; answer: string; deleted_at: string | null } | undefined;
    if (!row) throw new Error('待确认问题不存在');
    if (row.deleted_at) throw new Error('待确认问题已删除，无法编辑');
    if (patch.status !== undefined && patch.status !== 'open' && patch.status !== 'resolved') {
      throw new Error("status 仅支持 'open' | 'resolved'");
    }
    // H-1 修复：以「本次请求生效后的最终 answer」判空——传空串 + resolved 也必须拒绝（原先只查 patch.answer===undefined 分支，空串可绕过并清空已确认结论）
    const finalAnswer = patch.answer ?? row.answer;
    if (patch.status === 'resolved' && !String(finalAnswer).trim()) {
      throw new Error('标记为已确认前请先填写结论（answer）');
    }
    db.prepare('UPDATE prd_issues SET question = COALESCE(?, question), answer = COALESCE(?, answer), status = COALESCE(?, status), suggestion = COALESCE(?, suggestion), updated_at = ? WHERE id = ?')
      .run(patch.question?.trim() ?? null, patch.answer ?? null, patch.status ?? null, patch.suggestion?.trim() ?? null, now(), id);
    return db.prepare('SELECT * FROM prd_issues WHERE id = ?').get(id) as Record<string, unknown>;
  },

  /** T02218：删除改为逻辑删除（deleted_at 置时间）——数据保留，可由管理员在「设置 → 数据维护」恢复；
   *  单条与批量删除共用此通道，操作写入日志（T02218 约束：删除保留操作日志）。 */
  deleteIssue(id: string): void {
    const db = getDb();
    const row = db.prepare('SELECT id, question FROM prd_issues WHERE id = ?').get(id) as { id: string; question: string } | undefined;
    if (!row) throw new Error('待确认问题不存在');
    const t = now();
    db.prepare('UPDATE prd_issues SET deleted_at = ?, updated_at = ? WHERE id = ?').run(t, t, id);
    logService.log('INFO', 'prd', `[待确认问题删除] 软删除 id=${id} question=${row.question.slice(0, 120)}（可在 设置→数据维护 恢复）`);
  },

  /** T00769：批量录入待确认问题（AI 生成的问题清单 + 用户自定义一次入库），返回新建行 */
  addIssuesBatch(input: { projectId: string; prdId?: string; items: Array<{ question: string; answer?: string; level?: string; suggestion?: string }> }): Array<Record<string, unknown>> {
    const db = getDb();
    if (!input.projectId) throw new Error('projectId 必填');
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(input.projectId)) throw new Error('项目不存在');
    if (input.prdId && !db.prepare('SELECT id FROM prd_docs WHERE id = ?').get(input.prdId)) throw new Error('PRD 文档不存在');
    const items = (input.items ?? []).filter((x) => typeof x.question === 'string' && x.question.trim());
    if (items.length === 0) throw new Error('items 不能为空（至少一条非空 question）');
    const LEVELS = new Set(['blocker', 'suggested', 'info', 'custom', '']);
    const max = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM prd_issues WHERE project_id = ?').get(input.projectId) as { m: number }).m;
    const out: Array<Record<string, unknown>> = [];
    const t = now();
    items.forEach((x, i) => {
      const level = typeof x.level === 'string' && LEVELS.has(x.level) ? x.level : '';
      const id = uuid();
      // T00822：结转状态按「是否已填结论」区分——有 answer → resolved(已确认)，空 answer → open(待确认)。
      // 此前统一写死 'open' 导致「已录结论的问题在 PRD 管理视图仍显示待确认」，反馈明确。
      const answer = x.answer?.trim() ?? '';
      const status = answer ? 'resolved' : 'open';
      db.prepare("INSERT INTO prd_issues (id, project_id, prd_id, question, answer, status, level, suggestion, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, input.projectId, input.prdId ?? null, x.question.trim(), answer, status, level, x.suggestion?.trim() ?? '', max + 1 + i, t, t);
      out.push(db.prepare('SELECT * FROM prd_issues WHERE id = ?').get(id) as Record<string, unknown>);
    });
    return out;
  },

  /**
   * T02218：批量回写——逐条复用 writebackIssue（同一套判重/锚点/事务逻辑），
   * 单条失败（未确认/无结论/未关联文档/已回写）不影响其余，原因逐项返回供前端展开；
   * 不做整体事务：批量语义即「部分成功」。
   */
  batchWritebackIssues(ids: string[]): {
    succeeded: Array<{ id: string; question: string; prdId: string; filename: string }>;
    failed: Array<{ id: string; question: string; reason: string }>;
  } {
    const db = getDb();
    const succeeded: Array<{ id: string; question: string; prdId: string; filename: string }> = [];
    const failed: Array<{ id: string; question: string; reason: string }> = [];
    for (const id of ids) {
      const row = db.prepare('SELECT question FROM prd_issues WHERE id = ?').get(id) as { question: string } | undefined;
      const question = row?.question ?? '';
      try {
        const r = this.writebackIssue(id);
        succeeded.push({ id, question, prdId: scalarText(r.doc.id ?? ''), filename: scalarText(r.doc.filename ?? '') });
      } catch (e) {
        failed.push({ id, question, reason: e instanceof Error ? e.message : String(e) });
      }
    }
    return { succeeded, failed };
  },

  /** T02218：批量删除（逻辑删除）——逐条调用 deleteIssue（含操作日志），部分失败不阻断其余 */
  batchDeleteIssues(ids: string[]): {
    succeeded: Array<{ id: string; question: string }>;
    failed: Array<{ id: string; question: string; reason: string }>;
  } {
    const db = getDb();
    const succeeded: Array<{ id: string; question: string }> = [];
    const failed: Array<{ id: string; question: string; reason: string }> = [];
    for (const id of ids) {
      const row = db.prepare('SELECT question FROM prd_issues WHERE id = ?').get(id) as { question: string } | undefined;
      const question = row?.question ?? '';
      try {
        this.deleteIssue(id);
        succeeded.push({ id, question });
      } catch (e) {
        failed.push({ id, question, reason: e instanceof Error ? e.message : String(e) });
      }
    }
    return { succeeded, failed };
  },

  /**
   * 回写：把已确认问题的「问题 + 结论」写入对应 PRD 文档的 Markdown。
   * 规则：文档含「## 待确认问题结论」节 → 条目插入该节标题后（节内最前，保证节内聚合）；
   *       无该节 → 在文档末尾追加节 + 条目。重复回写同一问题会被拒绝（按问题文本判重）。
   */
  writebackIssue(id: string): { doc: Record<string, unknown>; issue: Record<string, unknown> } {
    const db = getDb();
    const issue = db.prepare('SELECT * FROM prd_issues WHERE id = ?').get(id) as
      { id: string; prd_id: string | null; question: string; answer: string; status: string; deleted_at: string | null } | undefined;
    if (!issue) throw new Error('待确认问题不存在');
    if (issue.deleted_at) throw new Error('待确认问题已删除，无法回写');
    if (issue.status !== 'resolved') throw new Error('问题尚未确认（status=resolved）——请先填写结论并确认');
    if (!issue.answer.trim()) throw new Error('结论（answer）为空，无法回写');
    if (!issue.prd_id) throw new Error('该问题未关联 PRD 文档，无法回写');
    const prdId: string = issue.prd_id; // 属性收窄不入闭包（事务回调内引用），此处固化
    const anchor = `<!-- issue:${issue.id} -->`;

    // 走查 L-2：历史数据迁移——文档里已有同文条目但无锚点（锚点机制上线前的历史回写）时，
    // 就地补锚后再判重拒绝。否则该问题日后被编辑文本，锚点/文本双不匹配会写出重复条目。
    // （单条 UPDATE 自身原子，独立于下方写入事务执行——避免迁移随判重 throw 一起回滚）
    const preDoc = this.getPrdDoc(issue.prd_id) as { content_md: string };
    if (!preDoc.content_md.includes(anchor) && preDoc.content_md.includes(`### Q：${issue.question}\n`)) {
      const qIdx = preDoc.content_md.indexOf(`### Q：${issue.question}\n`);
      db.prepare('UPDATE prd_docs SET content_md = ?, updated_at = ? WHERE id = ?')
        .run(preDoc.content_md.slice(0, qIdx) + `${anchor}\n` + preDoc.content_md.slice(qIdx), now(), issue.prd_id);
      throw new Error('该问题的结论已回写至 PRD（历史条目已补锚点），无需重复回写');
    }

    // 走查 M-1：写入包事务——better-sqlite3 同步驱动下当前无让位点，此处为将来引入异步 IO 的防御，
    // 保证「读全文→拼装→写回」不被未来的 await 打断产生丢失更新
    const ts = now();
    const write = db.transaction((): { doc: Record<string, unknown>; issue: Record<string, unknown> } => {
      const doc = this.getPrdDoc(prdId) as { id: string; content_md: string };
      const SECTION = '## 待确认问题结论';
      // T00781：稳定锚点判重——以 issue id 为锚（不依赖可变的 question 文本），
      // 问题被编辑后仍能识别「已回写」，避免同一问题重复写入导致正文堆积重复结论。
      // 兼容：历史数据无锚点时回退按问题文本判定（L-2 已在上一步为命中的历史条目补锚）。
      const entry = `\n\n${anchor}\n### Q：${issue.question}\n\n**结论**：${issue.answer.trim()}\n`;
      if (doc.content_md.includes(anchor) || doc.content_md.includes(`### Q：${issue.question}\n`)) {
        throw new Error('该问题的结论已回写至 PRD（按问题锚点判重），无需重复回写');
      }
      let next: string;
      // T00781：节定位改行首正则——原先 indexOf('\n'+SECTION+'\n') 在「该节位于文档首行」时判不到，
      // 会走到 else 分支追加第二个同名节；正则匹配行首可覆盖该边缘。
      const secMatch = /^##[ \t]+待确认问题结论[ \t]*$/m.exec(doc.content_md);
      if (secMatch) {
        const lineEnd = secMatch.index + secMatch[0].length;
        const insertAt = Math.min(lineEnd + 1, doc.content_md.length); // 越过标题行换行
        next = doc.content_md.slice(0, insertAt) + entry.replace(/^\n\n/, '') + '\n' + doc.content_md.slice(insertAt);
      } else {
        next = `${doc.content_md.replace(/\n*$/, '\n\n')}${SECTION}\n${entry.replace(/^\n\n/, '')}\n`;
      }
      db.prepare('UPDATE prd_docs SET content_md = ?, updated_at = ? WHERE id = ?').run(next, ts, prdId);
      // 走查 L-4：issue 本函数未修改、doc 仅 content_md/updated_at 变化——复用事务内首读对象，省两次查询
      return { doc: { ...doc, content_md: next, updated_at: ts } as Record<string, unknown>, issue: issue as Record<string, unknown> };
    });
    return write();
  },

  // ---------- T00662：需求跟踪矩阵 CRUD ----------

  /** 矩阵行列表（按项目；含关联的计划与待办摘要，供矩阵展示「需求 ← 计划/任务」关联关系） */
  /**
   * T01361：需求跟踪矩阵行（prd_requirements 全列 + 联表摘要）——具体化类型替代
   * `Record<string, unknown>`（Sonar S6551：unknown/object 字符串化无法证明有 toString）。
   */
  listRequirements(projectId: string): RequirementRow[] {
    const db = getDb();
    const reqs = db.prepare('SELECT * FROM prd_requirements WHERE project_id = ? AND archived = 0 ORDER BY sort_order, created_at').all(projectId) as Array<Omit<RequirementRow, 'linkedPlans' | 'linkedTasks' | 'prdDoc'>>;
    const plans = db.prepare('SELECT id, title, status, req_ids FROM plan_tasks WHERE project_id = ? AND archived = 0').all(projectId) as Array<{ id: string; title: string; status: string; req_ids: string | null }>;
    const tasks = db.prepare('SELECT id, task_no, title, status, verified, req_ids FROM tasks WHERE project_id = ? AND archived = 0').all(projectId) as Array<{ id: string; task_no: string | null; title: string; status: string; verified: number; req_ids: string | null }>;
    const parse = (v: string | null): string[] => {
      if (!v) return [];
      try { const a = JSON.parse(v) as unknown; return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
    };
    // T00763：项目内 PRD 文档摘要——矩阵行经 prd_id 关联，前端「查看PRD」按钮按此取文档
    const prdDocs = db.prepare('SELECT id, filename FROM prd_docs WHERE project_id = ? AND archived = 0').all(projectId) as Array<{ id: string; filename: string }>;
    const docById = new Map(prdDocs.map((d) => [d.id, d]));
    // T00784：反向索引替换 O(N×M) 逐需求 filter——原先每个需求都对全量 plans/tasks 重跑
    // JSON.parse（N 需求 × M 计划/任务），压测实测 436 次调用累计 117.6s 事件循环时间，
    // 并拖慢同进程所有其它端点。现改为对 plans/tasks 各遍历一次建 Map<reqId, 摘要[]>，
    // 复杂度降为 O(N+M)，req_ids 仅解析一次。（不改返回结构与字段顺序）
    const plansByReq = new Map<string, Array<{ id: string; title: string; status: string }>>();
    for (const p of plans) {
      for (const id of parse(p.req_ids)) {
        const bucket = plansByReq.get(id);
        const item = { id: p.id, title: p.title, status: p.status };
        if (bucket) bucket.push(item); else plansByReq.set(id, [item]);
      }
    }
    const tasksByReq = new Map<string, Array<{ id: string; taskNo: string | null; title: string; status: string; verified: boolean }>>();
    for (const x of tasks) {
      for (const id of parse(x.req_ids)) {
        const bucket = tasksByReq.get(id);
        const item = { id: x.id, taskNo: x.task_no, title: x.title, status: x.status, verified: !!x.verified };
        if (bucket) bucket.push(item); else tasksByReq.set(id, [item]);
      }
    }
    // T05208（方案 B）：主 PRD → 配套设计文档（SDD）显式关联索引，供矩阵「关联SDD」列按行展示
    const sddByPrd = listSddDocIndex(projectId);
    return reqs.map((r) => {
      const rid = String(r.id);
      const linkedPlans = plansByReq.get(rid) ?? [];
      const linkedTasks = tasksByReq.get(rid) ?? [];
      const prdId = typeof r.prd_id === 'string' ? r.prd_id : null;
      const prdDoc = prdId ? docById.get(prdId) : undefined;
      const sddDoc = prdId ? sddByPrd.get(prdId) : undefined;
      return { ...r, linkedPlans, linkedTasks, prdDoc: prdDoc ?? null, sddDoc: sddDoc ?? null };
    });
  },

  createRequirement(projectId: string, input: { reqNo?: string; title: string; content?: string; sourceRef?: string; priority?: string; status?: string }): Record<string, unknown> {
    const db = getDb();
    if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) throw new Error('项目不存在');
    const t = now();
    const maxOrder = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM prd_requirements WHERE project_id = ?').get(projectId) as { m: number }).m;
    const id = uuid();
    // T01867：手工新增走「显式编号撞号即报错」——用户手打的编号是他引用的名字，静默改号比拒绝更糟；
    // 自动编号（留空）走同一顺延器，不再用 MAX(sort_order)+1（删除中间行/改过排序后会与存量编号重复）。
    const usedNos = new Set<string>(
      (db.prepare('SELECT req_no FROM prd_requirements WHERE project_id = ?').all(projectId) as Array<{ req_no: string | null }>)
        .map((r) => String(r.req_no ?? '').trim()).filter(Boolean),
    );
    const requested = (input.reqNo ?? '').trim();
    // 占用判定按编号同一性（REQ-01 与 REQ-001 是同一个号），否则两种写法能并存、顺延也白做
    if (requested && isReqNoTaken(usedNos, requested)) throw new Error(`需求编号「${requested}」在本项目已存在，请换一个或直接留空由系统顺延`);
    const reqNo = resolveReqNo(usedNos, requested);
    db.prepare(
      `INSERT INTO prd_requirements (id, project_id, req_no, title, content, source_ref, priority, status, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, projectId, reqNo, input.title.trim(), input.content ?? '', input.sourceRef ?? '', input.priority ?? 'normal', input.status ?? 'todo', maxOrder + 1, t, t);
    return db.prepare('SELECT * FROM prd_requirements WHERE id = ?').get(id) as Record<string, unknown>;
  },

  updateRequirement(id: string, patch: { title?: string; content?: string; reqNo?: string; sourceRef?: string; priority?: string; status?: string; sortOrder?: number; prdId?: string }): Record<string, unknown> {
    const db = getDb();
    // T01867：改成已被占用的编号同样拒绝（编号是按编号定位需求的键，两行同号会让关联指向不确定）
    const targetNo = patch.reqNo === undefined ? undefined : String(patch.reqNo).trim();
    if (targetNo) {
      const self = db.prepare('SELECT project_id FROM prd_requirements WHERE id = ?').get(id) as { project_id: string } | undefined;
      if (!self) throw new Error('需求不存在');
      // 同项目其余行按编号同一性判占用（SQL 等值比不出 REQ-01 与 REQ-001 这种混写同号）
      const others = (db.prepare('SELECT req_no FROM prd_requirements WHERE project_id = ? AND id <> ?').all(self.project_id, id) as Array<{ req_no: string | null }>)
        .map((r) => String(r.req_no ?? '').trim()).filter(Boolean);
      if (isReqNoTaken(others, targetNo)) throw new Error(`需求编号「${targetNo}」在本项目已被其他需求占用`);
    }
    const sets: string[] = [];
    const vals: unknown[] = [];
    const map: Array<[keyof typeof patch, string]> = [['title', 'title'], ['content', 'content'], ['reqNo', 'req_no'], ['sourceRef', 'source_ref'], ['priority', 'priority'], ['status', 'status'], ['sortOrder', 'sort_order'], ['prdId', 'prd_id']];
    for (const [k, col] of map) {
      const v = patch[k];
      if (v !== undefined) { sets.push(`${col} = ?`); vals.push(v); }
    }
    if (sets.length === 0) return db.prepare('SELECT * FROM prd_requirements WHERE id = ?').get(id) as Record<string, unknown>;
    sets.push('updated_at = ?');
    vals.push(now(), id);
    const r = db.prepare(`UPDATE prd_requirements SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    if (r.changes === 0) throw new Error('需求不存在');
    return db.prepare('SELECT * FROM prd_requirements WHERE id = ?').get(id) as Record<string, unknown>;
  },

  /** T05080：已归档需求行列表（归档菜单展示；projectId 为空时返回全部项目） */
  listArchivedRequirements(projectId: string): Array<Record<string, unknown>> {
    const db = getDb();
    const where = projectId ? 'project_id = ? AND archived = 1' : 'archived = 1';
    const params = projectId ? [projectId] : [];
    return db.prepare(
      `SELECT id, project_id, req_no, title, priority, status, archived_at
       FROM prd_requirements WHERE ${where} ORDER BY archived_at DESC, sort_order`,
    ).all(...params) as Array<Record<string, unknown>>;
  },

  /**
   * 删除需求行：清理计划/待办上的悬空引用，返回破坏面（T01869）。
   * 原实现全表扫描 plan_tasks/tasks（连项目条件都没有），项目多时每次删一行都要重写
   * 无关项目的 updated_at；现按需求所属项目过滤。test_cases.req_id 是 CASCADE 外键，
   * 删除需求会物理带走其下用例，故把条数一并回传，供调用方核对（前端弹前已有确认文案）。
   */
  deleteRequirement(id: string): { strippedPlans: number; strippedTasks: number; deletedCases: number } {
    const db = getDb();
    const req = db.prepare('SELECT project_id FROM prd_requirements WHERE id = ?').get(id) as { project_id: string } | undefined;
    if (!req) throw new Error('需求不存在');
    const projectId = req.project_id;
    const plans = db.prepare("SELECT id, req_ids FROM plan_tasks WHERE project_id = ? AND COALESCE(req_ids,'') != ''").all(projectId) as Array<{ id: string; req_ids: string }>;
    const tasks = db.prepare("SELECT id, req_ids FROM tasks WHERE project_id = ? AND COALESCE(req_ids,'') != ''").all(projectId) as Array<{ id: string; req_ids: string }>;
    const t = now();
    const archivedCases = (db.prepare('SELECT COUNT(*) AS n FROM test_cases WHERE req_id = ? AND archived = 0').get(id) as { n: number }).n;
    const strip = (json: string): string | null => {
      try {
        const a = (JSON.parse(json) as unknown[]).filter((x) => x !== id);
        return a.length > 0 ? JSON.stringify(a) : null;
      } catch { return null; }
    };
    let strippedPlans = 0;
    let strippedTasks = 0;
    db.transaction(() => {
      for (const p of plans) { const n = strip(p.req_ids); if (n !== p.req_ids) { db.prepare('UPDATE plan_tasks SET req_ids = ?, updated_at = ? WHERE id = ?').run(n, now(), p.id); strippedPlans += 1; } }
      for (const x of tasks) { const n = strip(x.req_ids); if (n !== x.req_ids) { db.prepare('UPDATE tasks SET req_ids = ?, updated_at = ? WHERE id = ?').run(n, now(), x.id); strippedTasks += 1; } }
      // T05080：删除=归档——软删需求及其下用例，保留数据以备归档菜单恢复/彻底删除
      db.prepare('UPDATE test_cases SET archived = 1, archived_at = ? WHERE req_id = ? AND archived = 0').run(t, id);
      db.prepare('UPDATE prd_requirements SET archived = 1, archived_at = ? WHERE id = ?').run(t, id);
    })();
    return { strippedPlans, strippedTasks, deletedCases: archivedCases };
  },

  /** T05080：还原已归档的需求行（归档 -> 活动） */
  restoreRequirement(id: string): boolean {
    const db = getDb();
    const row = db.prepare('SELECT id, archived FROM prd_requirements WHERE id = ?').get(id) as { id: string; archived: number } | undefined;
    if (!row?.archived) return false;
      db.prepare('UPDATE prd_requirements SET archived = 0, archived_at = NULL, updated_at = ? WHERE id = ?').run(now(), id);
    return true;
  },

  /** T05080：彻底删除已归档的需求行（物理删，不可逆） */
  purgeRequirement(id: string): { deleted: number } {
    const db = getDb();
    const row = db.prepare('SELECT id, archived FROM prd_requirements WHERE id = ?').get(id) as { id: string; archived: number } | undefined;
    if (!row?.archived) return { deleted: 0 };
    const deleted = db.prepare('DELETE FROM prd_requirements WHERE id = ? AND archived = 1').run(id).changes;
    return { deleted };
  },

  /** T01867：项目内重复需求编号分组（存量脏数据可见化；新数据已不会再产生） */
  duplicateReqNos(projectId: string): Array<{ reqNo: string; count: number; variants: string[]; ids: string[] }> {
    const db = getDb();
    // T01873：取 id 并按矩阵顺序返回——面板的行内标记与「点提示直达第一组」都依赖 id 与顺序
    const rows = db.prepare('SELECT id, req_no FROM prd_requirements WHERE project_id = ? ORDER BY sort_order, created_at').all(projectId) as Array<{ id: string; req_no: string | null }>;
    return groupDuplicateReqNos(rows);
  },

  /**
   * T04010：失败片索引落库——只存片号/总数/归因/字符区间/文件名，正文不入库；
   * 同项目同一份内容（doc_hash 相同）重新解析时整组替换，传空数组即清空（本次解析无损）。
   * 原文恢复以 prd_docs.content_md + 区间现切，避免与 PRD 管理视图的正文双轨。
   */
  persistParseFailures(projectId: string, filename: string, docText: string, failedChunks: ReadonlyArray<PrdFailedChunk>): string[] {
    const db = getDb();
    const hash = prdDocHash(docText);
    const t = now();
    return db.transaction(() => {
      db.prepare('DELETE FROM prd_parse_failures WHERE project_id = ? AND doc_hash = ?').run(projectId, hash);
      const ins = db.prepare(
        `INSERT INTO prd_parse_failures
           (id, project_id, doc_hash, filename, chunk_index, chunk_total, chunk_start, chunk_end, reason, message, chars, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const ids: string[] = [];
      for (const f of failedChunks) {
        const id = uuid();
        ins.run(id, projectId, hash, filename, f.index, f.total, f.start, f.end, f.reason, f.message ?? '', f.chars, t, t);
        ids.push(id);
      }
      return ids;
    })();
  },

  /**
   * T04010：恢复失败片——按 doc_hash 找到项目内同内容的 prd_docs 行，用落库区间现切原文。
   * 找不到对应文档（尚未导入）或区间越界/失效的行不返回：宁可少一条，不切出别的段落冒充该片。
   */
  listParseFailures(projectId: string): Array<{
    id: string; file: string; prdId: string; index: number; total: number;
    reason: PrdFailedChunk['reason']; message?: string; chars: number; text: string; createdAt: string;
  }> {
    const db = getDb();
    const rows = db.prepare(
      'SELECT id, doc_hash, filename, chunk_index, chunk_total, chunk_start, chunk_end, reason, message, chars, created_at FROM prd_parse_failures WHERE project_id = ? ORDER BY filename, chunk_index',
    ).all(projectId) as Array<{
      id: string; doc_hash: string; filename: string; chunk_index: number; chunk_total: number;
      chunk_start: number; chunk_end: number; reason: string; message: string; chars: number; created_at: string;
    }>;
    if (rows.length === 0) return [];
    // 同内容可能有多份文档（重复导入同一 PRD）；取最近更新的一份，区间按该正文现切
    const docs = db.prepare('SELECT id, filename, content_md FROM prd_docs WHERE project_id = ? ORDER BY updated_at DESC').all(projectId) as Array<{
      id: string; filename: string | null; content_md: string;
    }>;
    const byHash = new Map<string, { id: string; filename: string | null; content_md: string }>();
    for (const d of docs) {
      const h = prdDocHash(d.content_md);
      if (!byHash.has(h)) byHash.set(h, d);
    }
    const out: Array<{
      id: string; file: string; prdId: string; index: number; total: number;
      reason: PrdFailedChunk['reason']; message?: string; chars: number; text: string; createdAt: string;
    }> = [];
    for (const r of rows) {
      const doc = byHash.get(r.doc_hash);
      if (!doc) continue;
      if (r.chunk_start < 0 || r.chunk_end <= r.chunk_start || r.chunk_end > doc.content_md.length) continue;
      out.push({
        id: r.id,
        file: r.filename || doc.filename || '',
        prdId: doc.id,
        index: r.chunk_index,
        total: r.chunk_total,
        reason: r.reason as PrdFailedChunk['reason'],
        message: r.message || undefined,
        chars: r.chars,
        text: doc.content_md.slice(r.chunk_start, r.chunk_end),
        createdAt: r.created_at,
      });
    }
    return out;
  },

  /** T04010：补解析成功后按 id 删除服务端失败片（与前端 sessionStorage 列表同步收口） */
  deleteParseFailures(projectId: string, ids: ReadonlyArray<string>): number {
    if (ids.length === 0) return 0;
    const db = getDb();
    const del = db.prepare('DELETE FROM prd_parse_failures WHERE id = ? AND project_id = ?');
    return db.transaction(() => ids.reduce((n, id) => n + del.run(id, projectId).changes, 0))();
  },

  /** 关联调整：把需求关联到计划/待办（或解除）——矩阵面板的「关联调整」编辑入口 */
  linkRequirement(reqId: string, target: { kind: 'plan' | 'task'; targetId: string; linked: boolean }): void {
    const db = getDb();
    const table = target.kind === 'plan' ? 'plan_tasks' : 'tasks';
    // M6-6.1：目标种类 → 人话名词（原散落各处的三元命名统一后，错误文案不再重复）
    const label = target.kind === 'plan' ? '计划' : '待办';
    // T00710（D-2 修复）：校验需求与目标同项目（对齐 linkTodo 的同项目约束），防矩阵跨项目混入脏关联
    const req = db.prepare('SELECT project_id FROM prd_requirements WHERE id = ?').get(reqId) as { project_id: string } | undefined;
    if (!req) throw new Error('需求不存在');
    const row = db.prepare(`SELECT req_ids, project_id, audit_only FROM ${table} WHERE id = ?`).get(target.targetId) as { req_ids: string | null; project_id: string; audit_only?: number } | undefined;
    if (!row) throw new Error(`${label}不存在`);
    if (req.project_id !== row.project_id) throw new Error(`仅可关联同项目的${label}`);
    const { ids, added } = applyLinkToggle(parseLinkIds(row.req_ids), reqId, target.linked);
    db.prepare(`UPDATE ${table} SET req_ids = ?, updated_at = ? WHERE id = ?`).run(ids.length > 0 ? JSON.stringify(ids) : null, now(), target.targetId);
    if (target.kind === 'task' && added && row.audit_only !== 1) syncTaskCoveredDone(db, row.project_id, target.targetId, reqId);
    // T02087：关联建立/解除都改变该需求的完成度读数（解除后可能从全 done 退回 doing），
    // 与上一行的待办反向同步同一时机重算；无关联项时派生自动跳过（保持人工状态）。
    syncReqStatuses(db, row.project_id, [reqId]);
  },

  /**
   * AI 解析：把表格文本交给所选模型，识别计划条目并输出标准结构草稿（不入库，返回前端预览确认）。
   * 校验与归一化在服务端完成：title 必填、startDate 规范化（非法置空由重排兜底）、durationDays≥1、status 枚举。
   */
  async aiParseDrafts(toolId: string, tableText: string): Promise<{
    drafts: Array<{ title: string; description: string; startDate: string; durationDays: number; assignee: string; status: PlanStatus }>;
    /** T00620：行数守恒提示（输入行数与解析条数差异过大时给出，供前端提示可能被归纳合并） */
    coverageWarn?: string;
  }> {
    const system = [
      '你是 MTask 的项目计划解析助手。给定来自用户上传 Excel 的表格文本（每行一条记录，单元格以「 | 」分隔，列含义未知，可能含表头/说明/汇总行）。',
      '请识别其中的项目计划条目，输出 JSON 数组，每元素为：',
      '{"title":"任务名称(必填)","description":"描述(无则空串)","startDate":"YYYY-MM-DD(无法识别则空串)","durationDays":工期工作日数(默认1),"assignee":"负责人(无则空串)","status":"todo|doing|done|blocked(默认todo)"}',
      '要求：',
      '1. 只输出 JSON 数组本身，不要任何解释或 Markdown 代码围栏',
      '2. 中文/异构日期（如 9月14日、2026.9.14、14/9）转换为 YYYY-MM-DD；无法可靠识别则**给出合理日程建议**：以今天为基准，按条目顺序与工期并行/串行关系推算 startDate（如多条无日期任务可按顺序依次排开），建议值同样输出 YYYY-MM-DD；完全无法推断时才置空串',
      '3. 工期/天数/持续列给出 durationDays；缺失默认 1；不允许小于 1',
      '4. 状态列映射到 todo/doing/done/blocked；无法识别默认 todo',
      '5. 跳过表头行、空行、纯说明/汇总行；不要虚构任务',
      // T00620：行数守恒——源表常出现「同一工作项多行（不同产出物/阶段）」，严禁按标题合并归纳
      '6. **逐行输出：表格中每个数据行都必须生成一个独立条目，严禁把同一工作项的多行合并成一条**；',
      '   同一「工作项」出现多行时，用产出物/阶段信息区分标题（如「XX工具开发（bemp-test-common）」），确保每行可独立识别；',
      '7. 输出条目数应尽量与表格数据行数一致（仅允许因表头/空行/汇总行而减少）',
    ].join('\n');
    // T00551：分块解析——整表一次性交给模型会被 max_tokens 截断（19 条只回 7 条），
    // 按行分块（每块 ≤15 行）逐块解析合并
    // T00620 修复：块内分隔符原为 '\nn'（「换行 + 字母 n」），使除首行外每行开头被字符 n 污染，
    // 干扰 AI 逐行识别——修正为标准换行分隔
    const tLines = tableText.split('\n').map((x) => x.trim()).filter(Boolean);
    const CHUNK = 15;
    const chunks: string[] = [];
    for (let i = 0; i < tLines.length; i += CHUNK) chunks.push(tLines.slice(i, i + CHUNK).join('\n'));
    if (chunks.length === 0) throw new Error('Excel 中未解析到任何数据行');

    const drafts: PlanDraft[] = [];
    // T00620 修复：原按 title 去重，会把「同一工作项的多行」（源表常见：同工作项 × 多产出物/多阶段）
    // 误合并成一条——这是「54 行只解析出 17 条」的根因之一。改为**行级指纹去重**
    // （标题+开始日期+描述+负责人），仅消除跨块重复的同一条记录，保留同工作项的不同行。
    const seen = new Set<string>();
    const parseChunk = async (chunk: string, toolId: string, system: string, dedup: Set<string>): Promise<PlanDraft[]> => {
      const ai = await AIService.ask(toolId, system, `【Excel 表格文本】\n${chunk}`, undefined, undefined, PLAN_IMPORT_CARD);
      if (!ai.ok || !ai.content) return []; // 单块失败跳过，不拖垮整体
      const arr = parseJsonArrayWithRecovery(ai.content, '');
      const out: PlanDraft[] = [];
      for (const r of arr) {
        const d = normalizeDraft(r);
        if (!d) continue;
        const fingerprint = `${d.title}|${d.startDate ?? ''}|${(d.description ?? '').slice(0, 40)}|${d.assignee ?? ''}`;
        if (!dedup.has(fingerprint)) { dedup.add(fingerprint); out.push(d); }
      }
      return out;
    };
    for (const chunk of chunks) {
      drafts.push(...await parseChunk(chunk, toolId, system, seen));
    }
    if (drafts.length === 0) throw new Error('AI 未能从文件中识别出任何计划条目，请确认文件内容或更换模型');
    // T00620：行数守恒提示——输入数据行与解析条数差异过大时附诊断信息（前端可据此提示「可能被模型归纳合并」）
    const coverageWarn = tLines.length > 0 && drafts.length < tLines.length * 0.6
      ? `本次输入 ${tLines.length} 行，解析出 ${drafts.length} 条；若与源表条目数不符，可能被模型归纳合并——请核对后手动补充`
      : '';
    return { drafts, coverageWarn };
  },

  /** 批量创建（AI 导入确认保存/其他批量来源）：事务插入后统一重排；首条用其 startDate 作锚点。
   *  T00709（D-1 修复）：返回 ids 按输入顺序对齐（经 title 清洗过滤后的 clean 数组下标），
   *  供调用方（importPrd）按 id 回写 req_ids 关联——废弃按标题 find 匹配（同名计划会互相覆盖）。 */
  /**
   * 批量创建（T00561 后各行日期独立）。
   * T01688 项 1：items 可带 `depsOn`——按标题引用同批或库内已有条目，创建后解析为 deps 落库：
   *  - 引用目标为里程碑（kind=milestone）→ type='child'（归属，里程碑按子任务包络收口）；
   *  - 其余 → type='serial'（串行前置，触发排期联动）。
   * 无法解析的引用不静默丢弃：以 warnings 返回，供上层提示「依赖待补」。
   */
  createBatch(projectId: string, items: PlanBatchItem[], opts: { dupPolicy?: 'warn' | 'block'; onDuplicate?: 'reuse' } = {}): { inserted: number; reused: number; unlinked: number; ids: string[]; warnings?: string[] } {
    if (!getDb().prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('项目不存在');
    const clean = items.filter((it) => it.title?.trim());
    if (clean.length === 0) throw new Error('没有可创建的计划条目');
    if (clean.length > 5000) throw new Error('单次创建上限 5000 条');
    const db = getDb();
    const t = now();
    const cal = loadCalendar();
    const ids: string[] = [];
    const warnings: string[] = [];
    // T03160（UX-07④⑤）：onDuplicate='reuse'——AI 计划导入通道复用 PRD 导入的同一判重函数
    // resolveImportPlanTargets（kind+标题分键，不另写一套判重）：撞名不新建，命中未归档同名
    // 原行只补写差异字段，原行 status/progress/起止日期一字不动（T01875 口径）；
    // 未命中的正常新建，回执按「新增/跳过重复/未关联」分列。
    const reuseMode = opts.onDuplicate === 'reuse';
    const kindOf = (it: PlanBatchItem): PlanKind => (it.kind === 'milestone' || it.kind === 'daily' ? it.kind : 'normal');
    const targets: PrdImportPlanTarget[] | null = reuseMode
      ? resolveImportPlanTargets(
        db, projectId,
        clean.map((it) => ({ title: it.title, description: it.description, durationDays: it.durationDays, startDate: it.startDate, reqNos: it.reqNos, assignee: it.assignee, kind: it.kind, complexity: it.complexity, status: it.status })),
        true, clean.map(kindOf),
      ).planTargets
      : null;
    // T01868 防重入：口径见 warnDuplicateTitles；reuse 模式判重已接管撞名，不再走占比拦截（否则同一份拆解重导会被误拒）。
    if (!reuseMode) warnDuplicateTitles(db, projectId, clean, opts, warnings);
    const counts = db.transaction(() => {
      const maxOrder = (db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM plan_tasks WHERE project_id = ? AND archived = 0').get(projectId) as { m: number }).m;
      const ins = db.prepare(
        `INSERT INTO plan_tasks (id, project_id, title, description, start_date, end_date, duration_days,
           progress, status, assignee, sort_order, linked_task_id, kind, complexity, audit_only, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      );
      const ctx: BatchInsertCtx = {
        projectId, t, cal, maxOrder, clean, targets, kindOf, ids, warnings,
        ins,
        updReqIds: db.prepare('UPDATE plan_tasks SET req_ids = ?, updated_at = ? WHERE id = ?'),
        updReuse: db.prepare(
          `UPDATE plan_tasks SET description = ?, complexity = ?, req_ids = COALESCE(?, req_ids), updated_at = ?
           WHERE id = ? AND archived = 0`,
        ),
        // T03160：需求编号 → 矩阵行 id（引用库内既有行；与 importPrd 的既有行回落同口径，按项目内唯一 req_no 定位）
        reqIdOf: makeExistingReqLookup(db, projectId),
      };
      return insertBatchRows(db, ctx);
    })();
    // T01688 项 1：依赖解析与落库（在建行之后：需要全部 id 与标题才能互引）
    if (items.some((it) => it.depsOn?.length)) {
      linkBatchDeps(db, { projectId, clean, ids, targets, warnings, update: (id, patch) => this.update(id, patch) });
    }
    notifyChange('plans');
    return { inserted: counts.inserted, reused: counts.reused, unlinked: counts.unlinked, ids, warnings };
  },
};
