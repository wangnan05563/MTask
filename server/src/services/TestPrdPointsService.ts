/**
 * T08887：PRD 功能点拆分（测试节点生成）。
 *
 * 背景：T08714 的「按 PRD 精准拆分」本质是「扫前端路由 → 用 PRD 词表筛页面」，
 * 对「本需求不新增页面」的后端业务 PRD（如票据系统客户号合并），产出必然是页面节点，
 * 与 PRD 的业务规则毫无相关性（实测 BEMP12 迭代：160 节点 = 100 页面 + 39 按钮，没有一个对应四项检查/幂等/链式）。
 *
 * 本服务提供第二条通道：只读 PRD 原文，按「章节 → 功能点/规则表 → 测试点」确定性拆出节点：
 *  - menu      = PRD 章（3 功能需求 / 4 共享业务规则 / 6 接口需求 / 8 异常处理汇总 / 11 验收标准）
 *  - capability= PRD 节（3.2 只留一个合并入口 … 4.2 幂等与重复合并处理 …）
 *  - function  = 测试点（异常场景行 / 检查项行 / 状态流转行 / 提示语行 / AC 行 / 数据质量行 / 业务规则条目）
 *
 * 硬约束（与 T08714 的问题正好相反）：
 *  1. 全部节点标题/描述逐字取自 PRD，不做同义改写、不引入 PRD 之外的业务概念；
 *  2. 每条测试点都带 sourceRefs = prd:<prdId>#<章节号>[@L<行号>]，可回溯到原文；
 *  3. 不依赖工作空间、不调 AI——同一份 PRD 多次拆分结果稳定（幂等，便于版本对比）。
 */
import { createHash } from 'node:crypto';
import type { ParsedEdge, ParsedMap, ParsedNode } from './TestMapAnalyzeService';

export interface PrdPointInput {
  prdId: string;
  projectId: string;
  filename: string;
  contentMd: string;
}

export interface PrdPointResult {
  parsed: ParsedMap;
  diagnostics: Record<string, unknown>;
}

/** 参与拆分的章号（其余章节属于说明/台账/附录，不产生测试点）。 */
const POINT_CHAPTERS = new Set(['3', '4', '6', '8', '11']);
const MAX_FUNCTIONS_PER_SECTION = 18;
const MAX_FUNCTIONS_TOTAL = 240;
const MAX_TITLE_CHARS = 48;
const MAX_DESC_CHARS = 240;
const GENERIC_TITLES = new Set(['说明', '其他', '备注', '合计', '小计', '序号', '—', '-', '无']);

const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex');

interface Heading {
  level: number;
  num: string;
  title: string;
  line: number;
}

interface Section {
  id: string;
  title: string;
  chapterNum: string;
  chapterTitle: string;
  chapterLine: number;
  startLine: number;
  endLine: number;
}

interface Point {
  title: string;
  desc: string;
  kind: string;
  line: number;
  confidence: number;
}

const cleanInline = (raw: string): string => String(raw ?? '')
  .replace(/\*\*/g, '')
  .replace(/`/g, '')
  .replace(/\\([|\-*_])/g, '$1')
  .replace(/\s+/g, ' ')
  .trim();

const clip = (raw: string, max: number): string => {
  const text = cleanInline(raw);
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
};

/** 标题截断：优先在标点处收口，避免出现「MERGE_OPERATOR/IMPOR…」这种半个标识符的标题。 */
const clipTitle = (raw: string, max: number): string => {
  const text = cleanInline(raw);
  if (text.length <= max) return text;
  const window = text.slice(0, max);
  const cutAt = Math.max(
    window.lastIndexOf('、'), window.lastIndexOf('，'), window.lastIndexOf('；'),
    window.lastIndexOf(','), window.lastIndexOf(';'), window.lastIndexOf('（'), window.lastIndexOf('('),
    window.lastIndexOf('/'),
  );
  if (cutAt >= Math.floor(max * 0.5)) return `${window.slice(0, cutAt).trimEnd()}…`;
  return `${window.slice(0, max - 1).trimEnd()}…`;
};

const headingNum = (title: string): string => {
  const m = /^(\d+(?:\.\d+)*)/.exec(title.trim());
  return m ? m[1] : '';
};

/** 只去掉行首章号（节点标题不重复编号，parent/entry 里已带 PRD 章节号）。 */
const stripHeadingNum = (title: string): string => cleanInline(title.replace(/^\d+(?:\.\d+)*[.、]?\s*/, ''));

/** 解析标题树：只认 ## / ###（#### 属于节内小标题，不单独成节点）。 */
function parseHeadings(lines: string[]): Heading[] {
  const out: Heading[] = [];
  lines.forEach((line, index) => {
    const m = /^(#{2,3})\s+(.+?)\s*$/.exec(line);
    if (!m) return;
    const level = m[1].length;
    const title = cleanInline(m[2]);
    out.push({ level, num: headingNum(title), title, line: index });
  });
  return out;
}

/** 切节：章 = ## 且章号在 POINT_CHAPTERS；节 = 其下 ### 子节，无子节时章自身成节。 */
function buildSections(lines: string[], headings: Heading[]): { chapters: Heading[]; sections: Section[] } {
  const chapters = headings.filter((h) => h.level === 2 && h.num && POINT_CHAPTERS.has(h.num.split('.')[0]));
  const sections: Section[] = [];
  const usedSectionIds = new Set<string>();
  const nextSectionId = (base: string): string => {
    let id = base;
    let seq = 2;
    while (usedSectionIds.has(id)) id = `${base}-${seq++}`;
    usedSectionIds.add(id);
    return id;
  };
  /** 章结束行 = 下一个 ## 标题（含附录），没有则到文末。 */
  const chapterEnd = (chapter: Heading): number => {
    const next = headings.find((h) => h.level === 2 && h.line > chapter.line);
    return next ? next.line : lines.length;
  };
  for (const chapter of chapters) {
    const end = chapterEnd(chapter);
    const subHeads = headings.filter((h) => h.level === 3 && h.line > chapter.line && h.line < end && h.num.startsWith(`${chapter.num}.`));
    if (subHeads.length === 0) {
      sections.push({
        id: nextSectionId(chapter.num),
        title: chapter.title,
        chapterNum: chapter.num,
        chapterTitle: chapter.title,
        chapterLine: chapter.line,
        startLine: chapter.line,
        endLine: end,
      });
      continue;
    }
    subHeads.forEach((sub, index) => {
      const endLine = index + 1 < subHeads.length ? subHeads[index + 1].line : end;
      sections.push({
        id: nextSectionId(sub.num),
        title: sub.title,
        chapterNum: chapter.num,
        chapterTitle: chapter.title,
        chapterLine: chapter.line,
        startLine: sub.line,
        endLine,
      });
    });
  }
  return { chapters, sections };
}

const splitRow = (line: string): string[] => {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '|') {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && trimmed[j] === '\\'; j -= 1) backslashes += 1;
      if (backslashes % 2 === 0) {
        cells.push(cleanInline(current));
        current = '';
        continue;
      }
    }
    current += ch;
  }
  cells.push(cleanInline(current));
  return cells;
};

const isSeparatorRow = (line: string): boolean => /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-');

type TableKind =
  | 'exception'
  | 'check'
  | 'feature'
  | 'state'
  | 'prompt'
  | 'dataquality'
  | 'ac'
  | 'channel'
  | 'branch'
  | 'normalize'
  | 'field'
  | 'contract'
  | 'baseline'
  | '';

function classifyTable(header: string[]): TableKind {
  const has = (key: string) => header.some((h) => h.includes(key));
  if (has('异常场景') || has('异常类型')) return 'exception';
  if (has('检查项')) return 'check';
  if (has('功能点名称')) return 'feature';
  if (has('当前状态') && has('目标状态')) return 'state';
  if (has('归一规则')) return 'normalize';
  if (has('基准值')) return 'baseline';
  if (has('v3 契约') || has('v5 契约')) return 'contract';
  if (has('要素') && (has('报文位置') || has('必填'))) return 'field';
  if (has('提示语') || has('提示内容')) return 'prompt';
  if (has('处理规则') && has('场景')) return 'dataquality';
  if (has('验收标准')) return 'ac';
  if (has('通道') && has('处置')) return 'channel';
  if (has('分支')) return 'branch';
  return '';
}

const TABLE_LABELS: Record<string, string> = {
  exception: '异常场景',
  check: '检查项',
  feature: '功能点清单',
  state: '状态流转',
  prompt: '提示语',
  dataquality: '数据质量规则',
  ac: '验收标准',
  channel: '触发通道处置',
  branch: '分支处置',
  normalize: '归一规则',
  field: '接口要素',
  contract: '契约差异',
  baseline: '接口契约基准',
};

/** 单元格取列：按表头包含关系取第一个命中列（兼容同义列名）。 */
function cell(header: string[], row: string[], ...keys: string[]): string {
  for (const key of keys) {
    const index = header.findIndex((h) => h.includes(key));
    if (index >= 0 && index < row.length) {
      const value = row[index];
      if (value && value !== '—' && value !== '-') return value;
    }
  }
  return '';
}

function rowToPoint(kind: TableKind, header: string[], row: string[], line: number): Point | null {
  const parts: string[] = [];
  const push = (label: string, value: string) => {
    if (value) parts.push(`${label}：${value}`);
  };
  let title = '';
  switch (kind) {
    case 'exception':
      title = cell(header, row, '异常场景', '异常类型');
      push('触发条件', cell(header, row, '触发条件'));
      push('处理方式', cell(header, row, '处理方式'));
      push('提示', cell(header, row, '提示信息', '用户提示', '提示语'));
      push('日志', cell(header, row, '日志记录'));
      break;
    case 'check':
      title = cell(header, row, '检查项');
      push('判定口径', cell(header, row, '判定口径', '检查内容'));
      push('不通过处理', cell(header, row, '不通过处理', '处理方式'));
      break;
    case 'feature': {
      const name = cell(header, row, '功能点名称');
      const no = cell(header, row, '功能点编号', '编号');
      title = no ? `功能点${no} ${name}` : name;
      push('类型', cell(header, row, '功能点类型'));
      push('涉及系统', cell(header, row, '涉及系统'));
      break;
    }
    case 'state': {
      const from = cell(header, row, '当前状态');
      const to = cell(header, row, '目标状态');
      title = from && to ? `${from} → ${to}` : (from || to);
      push('允许操作', cell(header, row, '允许操作'));
      push('前置条件', cell(header, row, '前置条件'));
      push('操作人', cell(header, row, '操作人'));
      break;
    }
    case 'prompt':
      title = cell(header, row, '场景', '提示场景');
      push('提示语', cell(header, row, '提示语', '提示内容'));
      push('展示位置', cell(header, row, '展示位置'));
      break;
    case 'dataquality':
      title = cell(header, row, '场景');
      push('处理规则', cell(header, row, '处理规则'));
      push('样例证据', clip(cell(header, row, '样例证据'), 60));
      break;
    case 'ac': {
      const ac = cell(header, row, 'AC', '编号');
      const scene = cell(header, row, '场景');
      title = [ac, scene].filter(Boolean).join(' ');
      push('功能点', cell(header, row, '功能点'));
      push('验收标准', cell(header, row, '验收标准'));
      push('对应章节', cell(header, row, '对应章节'));
      break;
    }
    case 'channel':
      title = cell(header, row, '通道');
      push('现有入口', cell(header, row, '现有入口'));
      push('处置', cell(header, row, '处置'));
      push('是否驱动改号', cell(header, row, '是否驱动改号'));
      break;
    case 'branch':
      title = cell(header, row, '分支');
      push('现状', cell(header, row, '现状'));
      push('要求', cell(header, row, 'v5 要求', '要求'));
      break;
    case 'normalize':
      title = cell(header, row, '字段');
      push('样例格式', clip(cell(header, row, '样例格式'), 60));
      push('归一规则', cell(header, row, '归一规则'));
      break;
    case 'field':
      title = cell(header, row, '要素');
      push('报文位置', cell(header, row, '报文位置'));
      push('方向', cell(header, row, '方向'));
      push('必填', cell(header, row, '必填'));
      push('说明', cell(header, row, '说明'));
      break;
    case 'contract':
      title = cell(header, row, '要素');
      push('v3 契约', cell(header, row, 'v3 契约'));
      push('v5 契约', cell(header, row, 'v5 契约'));
      push('依据', cell(header, row, '依据'));
      break;
    case 'baseline':
      title = cell(header, row, '项');
      push('基准值', cell(header, row, '基准值'));
      push('确认结论', cell(header, row, '确认结论', '结论'));
      break;
    default:
      return null;
  }
  title = cleanInline(title);
  if (!title || GENERIC_TITLES.has(title)) return null;
  return { title: clipTitle(title, MAX_TITLE_CHARS), desc: clip(parts.join('；'), MAX_DESC_CHARS), kind, line, confidence: 0.95 };
}

/** 抽节内测试点：先扫表格（结构化证据），表格点不足 2 条时兜底取条目化业务规则。 */
function extractPoints(lines: string[], section: Section): Point[] {
  const points: Point[] = [];
  for (let i = section.startLine + 1; i < section.endLine; i += 1) {
    const line = lines[i];
    if (!/^\s*\|/.test(line)) continue;
    if (i + 1 >= section.endLine || !isSeparatorRow(lines[i + 1])) continue;
    const header = splitRow(line);
    const kind = classifyTable(header);
    let cursor = i + 2;
    while (cursor < section.endLine && /^\s*\|/.test(lines[cursor])) {
      const row = splitRow(lines[cursor]);
      if (kind) {
        const point = rowToPoint(kind, header, row, cursor);
        if (point) points.push(point);
      }
      cursor += 1;
    }
    i = cursor - 1;
  }
  if (points.length >= 2) return points;
  const bullet = /^\s*(?:[-*+]\s+|（\d+）|\(\d+\)|\d+[.)]\s+)(.+)$/;
  lines.slice(section.startLine + 1, section.endLine).forEach((line, offset) => {
    if (/^\s*\|/.test(line) || isSeparatorRow(line)) return;
    const m = bullet.exec(line);
    if (!m) return;
    const text = cleanInline(m[1]);
    if (text.length < 8 || text.startsWith('来源：')) return;
    // 样例数据 / 未决事项不是测试点：它们在 PRD 里用于举证或跟踪，写成节点只会制造噪音
    if (/^(样例|示例|证据|背景|目的|结论|遗留|待确认|开放问题|问题清单)/.test(text)) return;
    // 标题取「冒号前的短标签」（通知通道幂等键 / 事实幂等 / 循环防护）；
    // 标签本身是「触发 / 处理规则 / 结果」这类流程字段名时，改用冒号后的正文，避免标题读起来像章节名。
    const FLOW_LABELS = new Set(['触发', '处理规则', '规则', '结果', '状态变化', '前置条件', '说明', '数据源', '要素']);
    const [head, ...rest] = text.split(/[：:]/);
    const after = rest.join('：').trim();
    const lead = head.trim();
    const sentence = text.split(/[；。]/)[0].trim();
    const rawTitle = FLOW_LABELS.has(lead) && after
      ? (after.split(/[；。]/)[0] || after)
      : (lead.length >= 6 && lead.length <= 30 ? lead : (sentence.length >= 6 ? sentence : text));
    points.push({
      title: clipTitle(rawTitle, MAX_TITLE_CHARS),
      desc: clip(text, MAX_DESC_CHARS),
      kind: 'rule',
      line: section.startLine + 1 + offset,
      confidence: 0.8,
    });
  });
  return points;
}

const normalizeTitle = (title: string): string => title.replace(/[\s·、，,。:：;；（）()【】[\]]/g, '').toLowerCase();

/** 主入口：PRD 原文 → 测试节点（menu/capability/function）+ covers 边 + 诊断。 */
export function buildPrdPointMap(input: PrdPointInput): PrdPointResult {
  const content = String(input.contentMd ?? '');
  if (!content.trim()) throw new Error('PRD 正文为空，无法拆分测试节点');
  const lines = content.split(/\r?\n/);
  const headings = parseHeadings(lines);
  const { chapters, sections } = buildSections(lines, headings);
  if (sections.length === 0) {
    throw new Error('PRD 未识别到可拆分的功能章节（需要「3 功能需求 / 4 共享业务规则 / 6 接口需求 / 8 异常处理 / 11 验收标准」结构）');
  }

  const nodes: ParsedNode[] = [];
  const edges: ParsedEdge[] = [];
  const skippedTables: string[] = [];
  const kindCount: Record<string, number> = {};
  let sortOrder = 0;
  let functionTotal = 0;
  let sectionWithPoints = 0;
  let duplicateSkipped = 0;
  let sectionLimitSkipped = 0;
  let totalLimitSkipped = 0;

  // 先算每节的测试点并完成节内去重/上限判断，再决定是否落节点：
  // 没有可用测试点的节/章不建空 capability/menu；同名测试点只在同一节内去重，避免跨章节误删。
  const sectionPoints = new Map<string, Point[]>();
  for (const section of sections) {
    const rawPoints = extractPoints(lines, section);
    const accepted: Point[] = [];
    const seenInSection = new Set<string>();
    for (const point of rawPoints) {
      const key = normalizeTitle(point.title);
      if (!key) continue;
      if (seenInSection.has(key)) { duplicateSkipped += 1; continue; }
      if (accepted.length >= MAX_FUNCTIONS_PER_SECTION) { sectionLimitSkipped += 1; continue; }
      if (functionTotal >= MAX_FUNCTIONS_TOTAL) { totalLimitSkipped += 1; continue; }
      seenInSection.add(key);
      accepted.push(point);
      functionTotal += 1;
    }
    sectionPoints.set(section.id, accepted);
    if (accepted.length === 0) skippedTables.push(`${section.id} ${section.title}`);
  }

  const usedMenuCodes = new Set<string>();
  const nextMenuCode = (chapterNum: string): string => {
    const base = `menu:prd-${chapterNum}`;
    let code = base;
    let seq = 2;
    while (usedMenuCodes.has(code)) code = `${base}-${seq++}`;
    usedMenuCodes.add(code);
    return code;
  };

  chapters.forEach((chapter) => {
    const ownSections = sections.filter((s) => s.chapterLine === chapter.line);
    const chapterHasPoints = ownSections.some((s) => (sectionPoints.get(s.id) ?? []).length > 0);
    if (!chapterHasPoints) return; // 整章无可测内容（如纯说明章）
    const menuCode = nextMenuCode(chapter.num);
    nodes.push({
      code: menuCode,
      level: 'menu',
      title: clip(stripHeadingNum(chapter.title), MAX_TITLE_CHARS),
      parentCode: null,
      route: '',
      entry: `PRD 第 ${chapter.num} 章`,
      description: clip(`${input.filename} · 第 ${chapter.num} 章 ${chapter.title}`, MAX_DESC_CHARS),
      sourceRefs: [`prd:${input.prdId}#${chapter.num}@L${chapter.line + 1}`],
      fingerprint: sha1(`menu|${chapter.num}|${chapter.title}`),
      confidence: 1,
      sortOrder: sortOrder++,
    });
    ownSections.forEach((section) => {
      const points = sectionPoints.get(section.id) ?? [];
      if (points.length === 0) return;
      const capCode = `capability:prd-${section.id}`;
      nodes.push({
        code: capCode,
        level: 'capability',
        title: clip(stripHeadingNum(section.title), MAX_TITLE_CHARS),
        parentCode: menuCode,
        route: '',
        entry: `PRD ${section.id}`,
        description: clip(`PRD ${section.id} ${section.title}`, MAX_DESC_CHARS),
        sourceRefs: [`prd:${input.prdId}#${section.id}@L${section.startLine + 1}`],
        fingerprint: sha1(`capability|${section.id}|${section.title}`),
        confidence: 1,
        sortOrder: sortOrder++,
      });
      let perSection = 0;
      points.forEach((point, index) => {
        const code = `function:prd-${section.id}-${String(index + 1).padStart(2, '0')}`;
        nodes.push({
          code,
          level: 'function',
          title: point.title,
          parentCode: capCode,
          route: '',
          entry: `PRD ${section.id} · ${TABLE_LABELS[point.kind] ?? '业务规则'}`,
          description: point.desc || point.title,
          sourceRefs: [`prd:${input.prdId}#${section.id}@L${point.line + 1}`],
          fingerprint: sha1(`function|${section.id}|${point.kind}|${point.title}`),
          confidence: point.confidence,
          sortOrder: sortOrder++,
        });
        edges.push({ fromCode: capCode, toCode: code, type: 'covers' });
        perSection += 1;
        kindCount[point.kind] = (kindCount[point.kind] ?? 0) + 1;
      });
      if (perSection > 0) sectionWithPoints += 1;
    });
  });

  if (functionTotal === 0) {
    throw new Error('PRD 章节已识别但未抽出任何测试点：请确认 PRD 是否包含异常场景/检查项/业务规则/验收标准等结构化内容');
  }

  const truncated = sectionLimitSkipped > 0 || totalLimitSkipped > 0;
  const stats = {
    nodes: nodes.length,
    menus: nodes.filter((n) => n.level === 'menu').length,
    pages: 0,
    functions: functionTotal,
    capabilities: nodes.filter((n) => n.level === 'capability').length,
  };

  const parsed: ParsedMap = {
    workspacePath: `prd:${input.filename}`,
    baseCommit: { prd: sha1(content) },
    workspaceFingerprint: sha1(`prd-points|${input.prdId}|${sha1(content)}`),
    nodes,
    edges,
    stats,
    diagnostics: {
      prd: {
        mode: 'prd-points',
        prdId: input.prdId,
        projectId: input.projectId,
        filename: input.filename,
        chapters: chapters.length,
        sections: sections.length,
        sectionsWithPoints: sectionWithPoints,
        kinds: kindCount,
        emptySections: skippedTables.slice(0, 20),
        duplicatesDropped: duplicateSkipped,
        limits: {
          maxFunctionsPerSection: MAX_FUNCTIONS_PER_SECTION,
          maxFunctionsTotal: MAX_FUNCTIONS_TOTAL,
          truncated,
          skippedBySectionLimit: sectionLimitSkipped,
          skippedByTotalLimit: totalLimitSkipped,
        },
      },
    },
  };

  return {
    parsed,
    diagnostics: {
      prd: parsed.diagnostics?.prd,
      prdPoints: {
        total: functionTotal,
        byKind: kindCount,
        duplicatesDropped: duplicateSkipped,
        truncated,
        skippedBySectionLimit: sectionLimitSkipped,
        skippedByTotalLimit: totalLimitSkipped,
      },
    },
  };
}