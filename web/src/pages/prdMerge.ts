/**
 * T01995：多份 PRD 解析结果的合并逻辑（从 PrdImportPanel 抽出为无依赖纯函数，便于脚本级断言）。
 *
 * 背景：每份 PRD 的 AI 解析都各自从 REQ-001 起号。合并成一次导入时必须把「文件内旧号」
 * 重映射为「全局新号」，否则后一份文档的 REQ-001 会把前一份的同名旧号覆盖掉，
 * 前一份的 WBS 草稿整体偏移到后一份的需求行上（实测 mtask四期 前 20 行零关联）。
 */

/** T03700+：有损交付时缺失的分片（含原文）——供面板展示/复制/单独补解析 */
export interface PrdFailedChunk {
  index: number;
  total: number;
  reason: 'rate-limit' | 'error' | 'aborted' | 'not-run';
  message?: string;
  chars: number;
  text: string;
}

/** T04010：面板里的缺失片行——带来源文件名、行唯一键与服务端失败片 id（补解析成功后按它删服务端索引） */
export type FailedShardRow = PrdFailedChunk & { file: string; uid: string; serverId?: string };

/** T04010：服务端恢复的缺失片——原文由后端按 prd_docs.content_md + 落库区间现切，库里不存第二份正文 */
export interface RestoredFailedChunk extends PrdFailedChunk {
  id: string;
  file: string;
  prdId: string;
  createdAt: string;
}

/**
 * T04010：关窗/重启后把服务端恢复行并入本地列表——保持「并入而非覆盖」：
 * 同 serverId 或同「来源文件 + 片号」的已在列表中则不重复加，本地已有行（可能刚补解析出新内容）不被覆盖。
 */
export function mergeRestoredFailures(
  local: ReadonlyArray<FailedShardRow>,
  restored: ReadonlyArray<RestoredFailedChunk>,
): FailedShardRow[] {
  const seenIds = new Set(local.map((r) => r.serverId).filter((x): x is string => !!x));
  const seenChunks = new Set(local.map((r) => `${r.file}\u0000${r.index}`));
  const out = [...local];
  for (const r of restored) {
    if (seenIds.has(r.id) || seenChunks.has(`${r.file}\u0000${r.index}`)) continue;
    out.push({ ...r, uid: `srv:${r.id}`, serverId: r.id });
  }
  return out;
}

/** T00662：单文件解析响应（/plans/ai-parse-prd） */
export interface PrdParseResult {
  /** T04064：sourceIndex = 该需求来自第几个来源文件（与 import payload 的 prdDocs 下标对齐） */
  requirements: Array<{ reqNo: string; title: string; content: string; sourceRef: string; priority: string; sourceIndex?: number; type?: string; acceptanceRefs?: string[] }>;
  drafts: Array<{ title: string; description: string; durationDays: number; reqNos: string[]; kind?: 'milestone' | 'normal' | 'daily'; wbsCode?: string; parentCode?: string; phaseCode?: string; priority?: string; sourceSection?: string; deliverable?: string; acceptanceRefs?: string[]; dependsOn?: string[]; taskType?: string; estimateDays?: number; auditOnly?: boolean }>;
  /** T09175：覆盖质量门（P0/P1 未被真实任务承接时 blocked） */
  coverageGate?: { ok: boolean; blocked: boolean; needsConfirm: boolean; blockingReqNos: string[]; onlyCoverageReqNos: string[]; uncovered: Array<{ reqNo: string; title: string; priority: string; coverage: 'only_audit' | 'uncovered'; onlyCoverage: boolean; blocking: boolean }>; message: string };
  /** T09173：审计/覆盖核对类计划标记，不驱动需求 done */
  uncoveredReqNoList?: string[];
  missedReqNos?: string[];
  coverageWarn?: string;
  /** T00908：后端随解析返回的 PRD 提取全文，供确认导入时落库到 PRD 管理视图 */
  textMd?: string;
  /** T01156：首轮输出被截断、已用精简模式重试（需求可能静默丢失） */
  truncatedNote?: string;
  /** T02270 复议：长文档已分片解析并完整合并——信息性提示，不是有损警示（与 truncatedNote 互斥） */
  parseNote?: string;
  /** 2026-11-18：本次解析实际走的路径——single 单轮 / skeleton 骨架 / chunked 分片；
   *  chunked 仅超长文档或显式请求，不再作为单轮失败后的自动回退。 */
  parsePath?: 'single' | 'skeleton' | 'chunked';
  /** 2026-11-18：模型输出预算低于建议值时的提示（低预算会优先走骨架模式） */
  budgetWarn?: string;
  /** T03730：HTML 输入中被跳过、无法转为正文的片段（内嵌页/图表/无 alt 图片等）——必须显式提示用户 */
  parseWarnings?: string[];
  /** T03700+：分片失败/中止时缺失的片（含原文），面板据此提供查看、复制与单片补解析 */
  failedChunks?: PrdFailedChunk[];
  /** T04010：服务端失败片索引 id（与 failedChunks 同序）——用于补解析成功后删除对应索引 */
  failedChunkIds?: string[];
  /** T03700+：服务端自动补齐的计划行对应的需求编号（原缺口需求） */
  autoFilledReqNos?: string[];
  /** T05571：服务端按源文档条目补齐的计划行明细（原文有编号、解析结果未覆盖） */
  sourceEntryFilled?: Array<{ id: string; label: string; title: string; description: string; excerpt: string }>;
  /** 2026-11-10 质量复核优化②：服务端跨片合并后检测到的并行 WBS 套数（>1 需归一化） */
  wbsGroups?: number;
}

/**
 * AC 验收项识别：类型标记、AC 编号或来源章节三者任一命中。
 * 计划里的 `acceptanceRefs` 只写 AC 编号时，也必须算作「已被计划关联」，
 * 否则会把「验收项挂载」误报成「需求没有实现计划」。
 */
export function isAcceptanceReq(
  r: Pick<PrdParseResult['requirements'][number], 'type' | 'reqNo' | 'sourceRef'>,
): boolean {
  return r.type === 'AC'
    || /^AC[-_.]?\d/i.test(r.reqNo ?? '')
    || /验收标准/.test(r.sourceRef ?? '');
}

/**
 * T03700+：按界面最终结果算「未被任何计划关联的需求」——多文件合并会把编号全局重排，
 * 直接引用后端按单文件编号算出的告警会和表格里的行号对不上；这里以合并后的编号为准。
 * 调用方传入的 requirements/drafts 应已按勾选过滤（未勾选的计划不参与导入，其覆盖不算数）。
 * 2026-11-17：`acceptanceRefs` 是 AC 的第一关联字段，必须与 `reqNos` 一起计入覆盖，
 * 否则 AC 明明已挂到验收任务，仍会被报成「30 条需求未关联」。
 */
export function findUncoveredReqs(
  requirements: ReadonlyArray<PrdParseResult['requirements'][number]>,
  drafts: ReadonlyArray<PrdParseResult['drafts'][number]>,
): PrdParseResult['requirements'] {
  const referenced = new Set(drafts.flatMap((d) => [...d.reqNos, ...(d.acceptanceRefs ?? [])]));
  return requirements.filter((r) => r.title.trim() && !referenced.has(r.reqNo));
}

/**
 * T03700+：为未关联需求生成补齐计划草稿（确定性，不经模型）。
 * 提示词一直要求模型自行补「REQ-xxx 相关实现/验证」，但分片计划上限 45 条时补偿行最先被裁掉，
 * 缺口集合因此随每次解析漂移；这里由界面一键生成，每需求一行 normal、工期 1 天，可再编辑/取消勾选。
 */
export function buildGapFillDrafts(
  requirements: ReadonlyArray<PrdParseResult['requirements'][number]>,
): PrdParseResult['drafts'] {
  // AC 是验收标准，不是待开发需求：不能给它补「实现/验证」任务。
  // AC 未承接时应挂到验收任务（服务端 ensurePrdAcceptanceCoverage 负责），
  // 这里只给 FR/NFR/EX 等实现类需求补计划，避免一次点击生成 30 条垃圾任务。
  return requirements.filter((r) => !isAcceptanceReq(r)).map((r) => ({
    title: `${r.reqNo} ${r.title.slice(0, 24)} 实现/验证`,
    description: '自动补齐：该需求在 AI 拆解的 WBS 中没有对应节点（导入前可改标题或取消勾选）',
    durationDays: 1,
    reqNos: [r.reqNo],
    kind: 'normal' as const,
  }));
}

/** 来源角色：PRD 决定原文需求与阶段骨架，design/test 只补任务，不另立需求体系。 */
export type PrdSourceRole = 'prd' | 'design' | 'test';

/** 通用词不参与相似度计分，否则「实现/查询/处理」会让任意两条需求被判为相关。 */
const GENERIC_TITLE_GRAMS = new Set([
  '实现', '开发', '新增', '改造', '支持', '功能', '需求', '业务', '系统', '数据', '记录', '任务',
  '处理', '确认', '验证', '测试', '设计', '方案', '优化', '管理', '流程', '规则', '接口', '页面', '查询',
]);

function normalizeTitleForMatch(raw: string): string {
  return (raw ?? '')
    .replace(/^验收标准[:：]/, '')
    .replace(/…$/, '')
    .replaceAll(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
}

function titleBigrams(raw: string): Set<string> {
  const clean = normalizeTitleForMatch(raw);
  const out = new Set<string>();
  for (let i = 0; i < clean.length - 1; i += 1) {
    const gram = clean.slice(i, i + 2);
    if (!GENERIC_TITLE_GRAMS.has(gram)) out.add(gram);
  }
  return out;
}

/** 标题相似度：完全相等 100、包含 60、其余按非通用二元词交集计分。 */
function titleMatchScore(a: string, b: string): number {
  const na = normalizeTitleForMatch(a);
  const nb = normalizeTitleForMatch(b);
  if (!na || !nb) return 0;
  if (na === nb) return 100;
  if (na.includes(nb) || nb.includes(na)) return 60;
  const ga = titleBigrams(a);
  const gb = titleBigrams(b);
  let hit = 0;
  for (const gram of ga) if (gb.has(gram)) hit += 1;
  return hit;
}

/** 设计需求编号 → PRD 已有需求编号：同号优先，其次标题相似度最高且达到阈值的一条。 */
function mapDesignReqNo(title: string, prdReqs: ReadonlyArray<{ reqNo: string; title: string }>): string {
  let best = '';
  let bestScore = 0;
  for (const r of prdReqs) {
    const score = titleMatchScore(title, r.title);
    if (score > bestScore) {
      bestScore = score;
      best = r.reqNo;
    }
  }
  return bestScore >= 2 ? best : '';
}

/** 「全量AC验收（1/2）」「（2/2）」是同一任务的分片，不是两条独立交付；
 *  保留首行并合并关联，避免同一件事被拆成多行占用 45 条上限。 */
function mergeSplitShards(drafts: PrdParseResult['drafts']): PrdParseResult['drafts'] {
  const out: PrdParseResult['drafts'] = [];
  const keptByBase = new Map<string, PrdParseResult['drafts'][number]>();
  for (const d of drafts) {
    const m = d.kind === 'milestone' ? null : /^(.+?)（\d+\s*\/\s*\d+）$/.exec((d.title ?? '').trim());
    if (!m) { out.push(d); continue; }
    const base = m[1].trim();
    const kept = keptByBase.get(base);
    if (!kept) { keptByBase.set(base, d); out.push(d); continue; }
    kept.reqNos = [...new Set([...(kept.reqNos ?? []), ...(d.reqNos ?? [])])];
    const ac = new Set([...(kept.acceptanceRefs ?? []), ...(d.acceptanceRefs ?? [])]);
    kept.acceptanceRefs = ac.size > 0 ? [...ac] : undefined;
  }
  return out;
}

/** 零关联任务补齐：模型常漏写 reqNos，但标题与需求高度相关
 *  （「确认ECIF接口基线」↔「仅保留ECIF为合并入口」）。
 *  先按标题相似度挂，再按阶段内出现最多的需求挂；仍对不上的保留空白，交质量门阻断由人工处置。 */
function ensureZeroLinkedMapped(
  drafts: PrdParseResult['drafts'],
  requirements: PrdParseResult['requirements'],
): void {
  const prdReqs = requirements.map((r) => ({ reqNo: r.reqNo, title: r.title }));
  if (prdReqs.length === 0) return;
  const stageRefCount = new Map<string, Map<string, number>>();
  for (const d of drafts) {
    if (d.kind === 'milestone') continue;
    const parent = (d.parentCode ?? '').trim();
    if (!parent) continue;
    for (const ref of [...(d.reqNos ?? []), ...(d.acceptanceRefs ?? [])]) {
      const m = stageRefCount.get(parent) ?? new Map<string, number>();
      m.set(ref, (m.get(ref) ?? 0) + 1);
      stageRefCount.set(parent, m);
    }
  }
  for (const d of drafts) {
    if (d.kind === 'milestone') continue;
    if ((d.reqNos ?? []).length > 0 || (d.acceptanceRefs ?? []).length > 0) continue;
    const byTitle = mapDesignReqNo(d.title, prdReqs);
    if (byTitle) { d.reqNos = [byTitle]; continue; }
    const parent = (d.parentCode ?? '').trim();
    const m = parent ? stageRefCount.get(parent) : undefined;
    if (m && m.size > 0) d.reqNos = [[...m.entries()].sort((a, b) => b[1] - a[1])[0][0]];
  }
}

/** 标题的连续公共片段长度：设计文档与 PRD 常把同一交付物写成
 *  「开发合并记录查询页面」/「实现合并记录查询接口」，二元词重叠不足以判定，
 *  连续公共片段 ≥4 字（如「合并记录查询」）才是同一交付物的强信号。 */
function longestCommonSubstring(a: string, b: string): number {
  const x = normalizeTitleForMatch(a);
  const y = normalizeTitleForMatch(b);
  if (!x || !y) return 0;
  let best = 0;
  let prev = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i += 1) {
    const cur = new Array<number>(y.length + 1).fill(0);
    for (let j = 1; j <= y.length; j += 1) {
      if (x[i - 1] === y[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      }
    }
    prev = cur;
  }
  return best;
}

/** 设计任务并入后重算里程碑工期：声明工期是解析时按 PRD 自身子项算的，
 *  不重算就会出现「15 天里程碑 + 25 天子项」，导入质量门直接阻断。 */
function recalcMilestoneDurations(drafts: PrdParseResult['drafts']): void {
  const msCodes = new Set(drafts.filter((d) => d.kind === 'milestone').map((d) => (d.wbsCode ?? '').trim()).filter(Boolean));
  if (msCodes.size === 0) return;
  const sum = new Map<string, number>();
  for (const d of drafts) {
    if (d.kind === 'milestone') continue;
    // 系统补齐/覆盖核对卡是管理动作，不计入交付工期（与面板口径一致）。
    if ((d.description ?? '').startsWith('自动补齐：') || /需求追溯与覆盖核对/.test(d.title ?? '')) continue;
    let parent = (d.parentCode ?? '').trim();
    if (!parent) {
      const code = (d.wbsCode ?? '').trim();
      parent = code.includes('.') ? code.slice(0, code.lastIndexOf('.')) : '';
    }
    for (let guard = 0; guard < 16 && parent; guard += 1) {
      if (msCodes.has(parent)) {
        sum.set(parent, (sum.get(parent) ?? 0) + Math.max(1, Math.round(Number(d.durationDays) || 1)));
        break;
      }
      parent = parent.includes('.') ? parent.slice(0, parent.lastIndexOf('.')) : '';
    }
  }
  for (const d of drafts) {
    if (d.kind !== 'milestone') continue;
    const s = sum.get((d.wbsCode ?? '').trim());
    if (s && s > 0) d.durationDays = s;
  }
}

/**
 * T00824：多文件解析结果合并——把每份 WBS 草稿的 `reqNos` 与 `acceptanceRefs`
 * 同步到最终需求编号后再拼接。
 *
 * 2026-11-27 P0：服务端已按原文重建 FR/NFR/AC/EX 编号，前端**不得再无条件全局重排**。
 * 单文件直接保留原文编号（含 `AC-13b` 字母后缀）；只有多来源出现同号冲突时，
 * 才给冲突行生成 `AC-xx`/`REQ-xxx` 备用号，并把对应计划引用同步重映射。
 * T01995：old→new 表**按来源文件分表**，避免后份文档的同名旧号覆盖前份。
 *
 * 2026-12-13：设计/测试文档只补任务，不再另立需求体系——
 * 它们解析出的 REQ-### 原本会与 PRD 的 AC/EX 重复建模，并各造一套 M1~M5；
 * 现在设计需求不进入矩阵，草稿按标题相似度重挂到 PRD 需求与阶段上。
 * 纯设计文档（无 PRD 需求）时退化为旧行为，避免整份无法导入。
 */
export function mergePrdResults(
  list: PrdParseResult[],
  roles?: ReadonlyArray<PrdSourceRole>,
): {
  requirements: PrdParseResult['requirements'];
  drafts: PrdParseResult['drafts'];
} {
  const hasRoles = !!roles && roles.length === list.length;
  const isDesignSource = (i: number): boolean => hasRoles && (roles![i] === 'design' || roles![i] === 'test');
  const prdReqCount = list.reduce((n, r, i) => n + (isDesignSource(i) ? 0 : r.requirements.length), 0);
  // 只有设计文档时没有骨架可挂，保留旧行为（全部视为 PRD），否则导入会整份为空。
  const designOnly = hasRoles && prdReqCount === 0;
  const keepAsPrd = (i: number): boolean => !hasRoles || designOnly || !isDesignSource(i);

  const maps = list.map(() => new Map<string, string>());
  const requirements: PrdParseResult['requirements'] = [];
  const used = new Set<string>();
  let reqSeq = 1;
  let acSeq = 1;
  const keyOf = (raw: string): string => (raw ?? '').trim().toUpperCase().replaceAll('_', '-').replaceAll(' ', '-');
  const nextNo = (ac: boolean): string => {
    for (;;) {
      const candidate = ac
        ? `AC-${String(acSeq++).padStart(2, '0')}`
        : `REQ-${String(reqSeq++).padStart(3, '0')}`;
      if (!used.has(candidate.toUpperCase())) return candidate;
    }
  };
  list.forEach((r, fileIdx) => {
    if (!keepAsPrd(fileIdx)) return;
    for (const x of r.requirements) {
      const ac = isAcceptanceReq(x);
      const original = (x.reqNo ?? '').trim();
      // 原文编号优先：未被其他来源占用的编号原样保留（单文件因此完全不重排）。
      const keep = original && !used.has(keyOf(original));
      const finalNo = keep ? original : nextNo(ac);
      used.add(keyOf(finalNo));
      if (original) maps[fileIdx].set(original, finalNo);
      maps[fileIdx].set(finalNo, finalNo);
      requirements.push({ ...x, reqNo: finalNo, type: ac ? 'AC' : x.type, sourceIndex: fileIdx });
    }
  });
  const drafts: PrdParseResult['drafts'] = [];
  list.forEach((r, fileIdx) => {
    if (!keepAsPrd(fileIdx)) return;
    const map = maps[fileIdx];
    for (const d of r.drafts) {
      // 服务端自动补齐行把原编号写进标题前缀；跨文件全局重排后同步改写前缀，
      // 否则标题里的 REQ-xxx/AC-xx 会与 reqNos 指向的最终编号对不上
      const m = /^(REQ-\d{3}|AC-\d{2,3})\s/.exec(d.title);
      const mapped = m ? map.get(m[1]) : undefined;
      const title = m && mapped ? `${mapped}${d.title.slice(m[1].length)}` : d.title;
      const reqNos = d.reqNos.map((x) => map.get(x) ?? x);
      const acceptanceRefs = (d.acceptanceRefs ?? []).map((x) => map.get(x) ?? x);
      drafts.push({ ...d, title, reqNos, acceptanceRefs: acceptanceRefs.length > 0 ? acceptanceRefs : undefined });
    }
  });

  if (!hasRoles || designOnly) {
    const mergedDrafts = mergeSplitShards(drafts);
    ensureZeroLinkedMapped(mergedDrafts, requirements);
    recalcMilestoneDurations(mergedDrafts);
    return { requirements, drafts: mergedDrafts };
  }

  // 设计来源：需求不进入矩阵；草稿的引用按「同号 → 标题相似」重挂到 PRD 需求。
  const prdReqs = requirements.map((r) => ({ reqNo: r.reqNo, title: r.title }));
  const prdReqKeys = new Set(prdReqs.map((r) => keyOf(r.reqNo)));
  // 设计自己的编号（REQ-001）和 PRD 编号体系对不上，编号本身没有语义；
  // 只有借它对应的设计需求标题才能判断这条任务承接的是哪条 PRD 需求。
  // 按文档隔离：多份设计/测试文档都从 REQ-001 起编号，不能用同一个全局 Map 互相覆盖。
  const designReqTitles = list.map((r, fileIdx) => {
    const map = new Map<string, string>();
    if (!isDesignSource(fileIdx)) return map;
    for (const x of r.requirements) map.set(keyOf(x.reqNo ?? ''), x.title);
    return map;
  });
  const prdMilestones = drafts.filter((d) => d.kind === 'milestone' && (d.wbsCode ?? '').trim());
  // 每个 PRD 阶段已占用的子序号，设计任务续编，避免 M1.1 两套重号。
  const childSeq = new Map<string, number>();
  for (const d of drafts) {
    if (d.kind === 'milestone') continue;
    const parent = (d.parentCode ?? '').trim();
    const tail = /\.(\d+)$/.exec((d.wbsCode ?? '').trim());
    if (parent && tail) childSeq.set(parent, Math.max(childSeq.get(parent) ?? 0, Number(tail[1])));
  }
  const designMilestoneMaps = list.map(() => new Map<string, string>());
  list.forEach((r, fileIdx) => {
    if (!isDesignSource(fileIdx)) return;
    const ms = r.drafts.filter((d) => d.kind === 'milestone');
    ms.forEach((d, idx) => {
      const code = (d.wbsCode ?? '').trim();
      if (!code) return;
      let best = prdMilestones[Math.min(idx, Math.max(prdMilestones.length - 1, 0))];
      let bestScore = 0;
      for (const pm of prdMilestones) {
        const score = titleMatchScore(d.title, pm.title);
        if (score > bestScore) {
          bestScore = score;
          best = pm;
        }
      }
      // 标题能匹配就按语义挂，匹配不上则按阶段顺序兜底，避免全部落到同一阶段。
      const parentCodeValue = (best?.wbsCode ?? '').trim();
      if (parentCodeValue) designMilestoneMaps[fileIdx].set(code, parentCodeValue);
    });
  });
  const lastPrdMilestone = (prdMilestones[prdMilestones.length - 1]?.wbsCode ?? '').trim();
  // PRD 编号常被直接写进任务描述（「通过 AC-09 验收」），比模型给的 reqNos 更贴近真实承接关系；
  // 设计任务原引用的是设计文档自己的编号体系，直接按标题映射会把十几条任务都挂到同一条 AC 上。
  const PRD_REF_RE = /(?:UX|UI|NFR|FR|EX|AC|R(?=[-_]))[-_][A-Za-z0-9][A-Za-z0-9._-]*/g;
  // 设计正文里的编号属于设计自己的体系（AC-01 与 PRD 的 AC-01 同号异义），
  // 原样留在描述里会被追溯校验当成「描述引用了 PRD 编号却没写进 req_ids」而整批阻断。
  const stripDesignRefs = (text: string): string => text.replaceAll(PRD_REF_RE, '（设计编号）');
  // 去重时忽略“实现/开发/页面/设计”等通用交付动词与名词，只比较业务核心词，
  // 避免“实现登录页面设计”和“实现支付页面设计”因共同后缀“页面设计”被误合并。
  const GENERIC_PLAN_TITLE_RE = /实现|开发|完成|搭建|新增|接入|支持|页面|界面|接口|模块|功能|设计|测试|验证|任务|处理|逻辑|优化|改造/g;
  const corePlanTitle = (text: string): string => (text ?? '').replaceAll(GENERIC_PLAN_TITLE_RE, '');
  const prdTasks = drafts.filter((d) => d.kind !== 'milestone');
  list.forEach((r, fileIdx) => {
    if (!isDesignSource(fileIdx)) return;
    const msMap = designMilestoneMaps[fileIdx];
    const designReqTitle = designReqTitles[fileIdx];
    for (const d of r.drafts) {
      if (d.kind === 'milestone') continue;
      const text = `${d.description ?? ''}\n${d.deliverable ?? ''}`;
      // 设计文档可能自带与 PRD 同号的编号（设计 AC-01「合并成功数据落库验证」≠ PRD AC-01「入口唯一」），
      // 因此必须先按设计需求标题映射，映射不到才当作 PRD 编号使用，否则同号异义会把任务全挂到错误需求上。
      const resolveRef = (raw: string): string => {
        const key = keyOf(raw);
        const designTitle = designReqTitle.get(key);
        if (designTitle) return mapDesignReqNo(designTitle, prdReqs);
        return prdReqKeys.has(key) ? raw.trim() : '';
      };
      const textRefs = [...new Set([...text.matchAll(PRD_REF_RE)]
        .map((m) => resolveRef(m[0]))
        .filter(Boolean))].slice(0, 4);
      const remap = (nos: string[]): string[] => [...new Set(nos
        .map((no) => resolveRef(no ?? ''))
        .filter(Boolean))];
      const textAc = textRefs.filter((x) => /^AC/i.test(x));
      const textImpl = textRefs.filter((x) => !/^AC/i.test(x));
      const reqNos = [...new Set([...remap(d.reqNos), ...textImpl, ...textAc])];
      const acceptanceRefs = [...new Set([...remap(d.acceptanceRefs ?? []), ...textAc])];
      if (reqNos.length === 0 && acceptanceRefs.length === 0) {
        const byTitle = mapDesignReqNo(d.title, prdReqs);
        if (byTitle) reqNos.push(byTitle);
      }
      // 同一交付物被两套文档各拆一遍时不再新增行（50 条超限的根源），把设计编号并进 PRD 任务便于回溯。
      const myRefs = new Set([...reqNos, ...acceptanceRefs]);
      const isAcceptanceTask = /验收|测试|回归/.test(d.title);
      const dup = prdTasks.find((t) => longestCommonSubstring(corePlanTitle(d.title), corePlanTitle(t.title)) >= 4
        || titleMatchScore(d.title, t.title) >= 2
        || (isAcceptanceTask && /验收|测试|回归/.test(t.title)
          && [...(t.reqNos ?? []), ...(t.acceptanceRefs ?? [])].some((x) => myRefs.has(x))));
      if (dup) {
        dup.reqNos = [...new Set([...(dup.reqNos ?? []), ...reqNos])];
        const mergedAc = new Set([...(dup.acceptanceRefs ?? []), ...acceptanceRefs]);
        dup.acceptanceRefs = mergedAc.size > 0 ? [...mergedAc] : undefined;
        // 设计正文不并入 PRD 执行卡（编号体系不同，正文拼接只会制造断链误报）；
        // 以设计任务标题留痕即可回溯到原文。
        dup.description += `\n（并入设计来源任务：「${stripDesignRefs(d.title)}」）`;
        continue;
      }
      const designParent = (d.parentCode ?? '').trim();
      const parentCode = (msMap.get(designParent) ?? lastPrdMilestone).trim();
      let wbsCode = (d.wbsCode ?? '').trim();
      if (parentCode) {
        const next = (childSeq.get(parentCode) ?? 0) + 1;
        childSeq.set(parentCode, next);
        wbsCode = `${parentCode}.${next}`;
      }
      const pushed = {
        ...d,
        wbsCode,
        parentCode,
        reqNos,
        acceptanceRefs: acceptanceRefs.length > 0 ? acceptanceRefs : undefined,
        // 设计编号不写回描述（与 PRD 编号同号异义，写回会被追溯校验当成断链）；
        // 以脱敏后的设计任务标题留痕，原文仍可按标题回溯。
        description: stripDesignRefs(d.description)
          + `\n（设计来源任务：「${stripDesignRefs(d.title)}」）`,
      };
      drafts.push(pushed);
      // 后续设计任务也必须与刚追加的设计任务去重（同文档内/跨设计文档重复交付物）。
      prdTasks.push(pushed);
    }
  });
  const dedupedDrafts = mergeSplitShards(drafts);
  ensureZeroLinkedMapped(dedupedDrafts, requirements);
  recalcMilestoneDurations(dedupedDrafts);
  return { requirements, drafts: dedupedDrafts };
}
