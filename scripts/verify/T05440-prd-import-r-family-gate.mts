/*
 * T05440 门：PRD 导入「R-域-序号」需求族 + 45 条可执行配额 + 零关联阶段验收。
 *
 * 背景（猛剧 MengJu PRD 实测）：原文第 6 章用 `**R-COM-01** 任务状态：…` 加粗段落定义 70 条需求，
 * 旧提取器只认标题/表格/列表里的 FR/NFR/AC，原文需求 0 条；模型把 R-* 改写成 FR-*，
 * 且按「M5 全量 AC 验收」造出零关联任务；兜底又把 P2 拉进计划，最终 48 条可执行任务触发质量门。
 *
 * 本门：
 *  A 组 R-* 加粗段落提取 + FR→R 回挂 + 无 AC 编号不造 AC；
 *  B 组 50 条任务 → 45 条硬配额、P2 不进场、P0/P1 全关联；
 *  C 组 零关联跨需求验收任务转 enabler，前端质量门不阻断；
 *  D 组 兜底骨架标题唯一 / 任务类型合法；
 *  E 组 源码锚（前后端同口径、兜底调用顺序）。
 *
 * 运行：node scripts/tests/run-tsx-abi.mjs scripts/verify/T05440-prd-import-r-family-gate.mts
 * 无需后端、无需浏览器。
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildEmergencyPrdSkeleton, finalizePrdParseResult } from '../../server/src/services/PlanService.ts';
import { evaluateImportReadiness, isPrdCoveragePlan, type QualityPlan, type QualityReq } from '../../web/src/utils/prdQuality';

const ROOT = process.cwd();
let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, detail = '') => {
  if (cond) {
    pass += 1;
    console.log(`[PASS] ${name}${detail ? ` :: ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`[FAIL] ${name} :: ${detail}`);
  }
};
const src = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const normalsOf = (drafts: any[]) => drafts.filter((p) => p.kind !== 'milestone' && !isPrdCoveragePlan(p));
const refsOf = (p: any) => [...(p.reqNos ?? []), ...(p.acceptanceRefs ?? [])].filter(Boolean);

// ── A 组 · R-* 加粗段落 ─────────────────────────────────────────────
const docR = `# 测试 PRD

## 6. 功能需求

**R-COM-01** 任务状态：任务需支持排队、执行、失败重试，列表实时展示状态。

验收：任务状态可在列表实时看到，失败可重试。

**R-P-01** 剧集创建：支持创建剧集并绑定角色。

**R-P-02** 素材上传：支持上传素材并回显进度。

**R-O-05** 导出与发布：支持导出成片并发布到账号。
`;
const rOnly = finalizePrdParseResult([], [], docR);
const rReqs = rOnly.requirements;
ok('A-01 加粗段落 R-* 全部识别为原文需求', rReqs.length === 4 && rReqs.every((r) => /^R-[A-Z]+-\d+$/.test(r.reqNo ?? '')),
  JSON.stringify(rReqs.map((r) => r.reqNo)));
ok('A-02 R-* 视为 FR，包含 R-P-01 / R-O-05', rReqs.every((r) => (r.type ?? '').toUpperCase() === 'FR')
  && rReqs.some((r) => r.reqNo === 'R-P-01') && rReqs.some((r) => r.reqNo === 'R-O-05'));
ok('A-03 行内「验收：」不被臆造成 AC 行', rReqs.every((r) => (r.type ?? '').toUpperCase() !== 'AC'),
  JSON.stringify(rReqs.map((r) => `${r.reqNo}:${r.type}`)));

// A-07：编号和标题整体加粗、列表项只加粗编号，都必须与 ID 单独加粗同口径。
const docRWhole = `# 测试 PRD

## 6. 功能需求

**R-COM-01 任务状态**：任务需支持排队、执行、失败重试。

**R-P-01 剧集创建**：支持创建剧集并绑定角色。

- **R-P-02** 素材上传：支持上传素材并回显进度。
`;
const rWhole = finalizePrdParseResult([], [], docRWhole);
ok('A-07 整体加粗与列表 ID-only 的 R-* 不再漏提',
  rWhole.requirements.length === 3
  && rWhole.requirements.every((r) => (r.type ?? '').toUpperCase() === 'FR'),
  JSON.stringify(rWhole.requirements.map((r) => `${r.reqNo}:${r.type}`)));

const modelMisnumbered: any[] = [
  {
    title: 'M1 入口与校验', description: '完成入口与校验阶段的交付与验收，覆盖正常、异常与边界场景。', durationDays: 5, startDate: '', reqNos: [], status: 'todo', kind: 'milestone',
    wbsCode: 'M1', parentCode: '', priority: 'P0', sourceSection: '§6',
  },
  {
    title: '实现任务状态', description: '实现任务状态机与列表回显，覆盖排队、执行、失败重试与异常提示，完成定义：状态可实时看到且失败可重试。', durationDays: 2, startDate: '', reqNos: ['FR-COM-01'], acceptanceRefs: ['AC-01'], status: 'todo', kind: 'normal',
    wbsCode: 'M1.1', parentCode: 'M1', priority: 'P0', sourceSection: '§6', taskType: 'backend',
  },
];
const mapped = finalizePrdParseResult([
  { reqNo: 'FR-COM-01', title: '任务状态', content: '任务需支持排队、执行、失败重试。', sourceRef: '§6', priority: 'P0', type: 'FR' },
  { reqNo: 'AC-01', title: '验收：任务状态可在列表实时看到', content: '', sourceRef: '§6', priority: 'P0', type: 'AC' },
] as never, modelMisnumbered as never, docR);
const mappedTask = mapped.drafts.find((p) => p.title === '实现任务状态');
ok('A-04 模型 FR-COM-01 回挂为原文 R-COM-01（不并存两套编号）',
  !!mappedTask && (mappedTask.reqNos ?? []).includes('R-COM-01') && !(mappedTask.reqNos ?? []).some((r) => /^FR-/.test(r)),
  JSON.stringify(mappedTask?.reqNos));
ok('A-05 原文无 AC 时模型自造 AC-01 被剪掉，任务不留 AC 引用',
  !!mappedTask && (mappedTask.acceptanceRefs ?? []).every((r) => !/^AC/i.test(r)),
  JSON.stringify(mappedTask?.acceptanceRefs));
ok('A-06 需求矩阵只剩原文 R-*，不残留 FR-*/AC-*', mapped.requirements.every((r) => /^R-/.test(r.reqNo ?? '')),
  JSON.stringify(mapped.requirements.map((r) => r.reqNo)));

// ── B 组 · 45 条硬配额 / P2 范围闸门 ────────────────────────────────
const quotaReqs = Array.from({ length: 50 }, (_, i) => ({
  reqNo: `FR-T-${String(i + 1).padStart(2, '0')}`,
  title: `测试需求${i + 1} 功能实现`,
  content: `测试需求${i + 1} 的详细说明，包含正常、异常与边界场景。`,
  sourceRef: `§6.${(i % 5) + 1}`,
  priority: i < 20 ? 'P0' : i < 47 ? 'P1' : 'P2',
  type: 'FR',
}));
const quotaDrafts: any[] = [];
for (let m = 1; m <= 5; m += 1) {
  quotaDrafts.push({
    title: `M${m} 阶段`, description: `M${m} 阶段目标与完成定义，包含交付范围与验收口径，确保本阶段可交付。`, durationDays: 10, startDate: '', reqNos: [], status: 'todo', kind: 'milestone',
    wbsCode: `M${m}`, priority: 'P0', sourceSection: '§6.1',
  });
  for (let k = 1; k <= 10; k += 1) {
    const i = (m - 1) * 10 + k;
    quotaDrafts.push({
      title: `实现测试功能${i}`, description: `实现测试功能${i}，覆盖正常、异常与边界场景，完成定义：需求${i}可验收。`, durationDays: 1, startDate: '', reqNos: [`FR-T-${String(i).padStart(2, '0')}`], status: 'todo', kind: 'normal',
      wbsCode: `M${m}.${k}`, parentCode: `M${m}`, priority: i <= 20 ? 'P0' : 'P1', sourceSection: `§6.${(i % 5) + 1}`, taskType: 'backend',
    });
  }
}
for (let k = 1; k <= 3; k += 1) {
  quotaDrafts.push({
    title: `需求承接验收：P2-0${k}`, description: `兜底承接 P2 需求，逐条核对实现现状并补齐验证，证据要求代码或页面记录。`, durationDays: 2, startDate: '', reqNos: [`FR-T-${48 + k}`], status: 'todo', kind: 'normal',
    wbsCode: `M5.${10 + k}`, parentCode: 'M5', priority: 'P2', sourceSection: '§6.5', taskType: 'test',
  });
}
const quota = finalizePrdParseResult(quotaReqs as never, quotaDrafts as never, '# 测试 PRD\n');
const quotaNormals = normalsOf(quota.drafts);
const linked = new Set<string>();
for (const p of quota.drafts) for (const r of refsOf(p)) linked.add(r);
const p2Refs = new Set(['FR-T-48', 'FR-T-49', 'FR-T-50']);
ok('B-01 可执行任务收敛到 45 条以内', quotaNormals.length <= 45, `normals=${quotaNormals.length}`);
ok('B-02 所有可执行任务都有关联（零孤儿）', quotaNormals.every((p) => refsOf(p).length > 0),
  JSON.stringify(quotaNormals.filter((p) => refsOf(p).length === 0).map((p) => p.title)));
ok('B-03 P0/P1 需求全部被计划承接', quota.requirements.filter((r) => /p[01]/i.test(r.priority ?? '')).every((r) => linked.has(r.reqNo)),
  JSON.stringify(quota.requirements.filter((r) => /p[01]/i.test(r.priority ?? '') && !linked.has(r.reqNo)).map((r) => r.reqNo)));
ok('B-04 P2/P3 不进入本次排期', quotaNormals.every((p) => !refsOf(p).some((r) => p2Refs.has(r))),
  JSON.stringify({
    hit: quotaNormals.filter((p) => refsOf(p).some((r) => p2Refs.has(r))).map((p) => `${p.title}=${JSON.stringify(refsOf(p))}`),
    p2Reqs: quota.requirements.filter((r) => p2Refs.has(r.reqNo)).map((r) => `${r.reqNo}:${r.priority}`),
  }));
ok('B-05 每条任务的需求引用不超过 6 个（防止导入侧再拆回）',
  quotaNormals.every((p) => new Set(refsOf(p)).size <= 6),
  JSON.stringify(quotaNormals.map((p) => new Set(refsOf(p)).size).filter((n) => n > 6)));

// B-06：P2/P3 计划行即使没有任何 P2 引用，也必须被配额清掉；否则质量门仍报范围违规。
const p2PriorityOnly = finalizePrdParseResult(
  [{ reqNo: 'R-A-01', title: '任务状态', content: '任务需支持排队、执行、失败重试。', sourceRef: '§6', priority: 'P0', type: 'FR' }] as never,
  [
    { title: 'M1 阶段', description: '完成阶段交付与验收，覆盖正常、异常与边界场景。', durationDays: 5, startDate: '', reqNos: [], status: 'todo', kind: 'milestone', wbsCode: 'M1', parentCode: '', priority: 'P0', sourceSection: '§6' },
    { title: '维护 P2 范围清单', description: '整理后续批次的 P2 范围与依赖，不纳入本期交付。', durationDays: 1, startDate: '', reqNos: [], status: 'todo', kind: 'normal', wbsCode: 'M1.9', parentCode: 'M1', priority: 'P2', sourceSection: '§9', taskType: 'ops' },
  ] as never,
  '# 测试 PRD\n',
);
const p2PriorityNormals = normalsOf(p2PriorityOnly.drafts);
ok('B-06 P2/P3 计划行无 P2 引用时也被配额移除',
  p2PriorityNormals.every((p) => !/p[23]/i.test(p.priority ?? ''))
  && !p2PriorityNormals.some((p) => p.title === '维护 P2 范围清单'),
  JSON.stringify(p2PriorityNormals.map((p) => `${p.title}:${p.priority}`)));

// ── C 组 · 零关联跨需求验收任务 ──────────────────────────────────────
const zeroDoc = `# 测试 PRD\n\n## 10. 验收\n\n**FR-COM-01** 任务状态：支持排队、执行、失败重试。\n\n**验收**：状态可在列表实时看到。\n`;
const zeroDrafts: any[] = [
  { title: 'M5 验收与迁移', description: '完成验收与迁移阶段的交付与验收，覆盖全量需求与发布前检查。', durationDays: 5, startDate: '', reqNos: [], status: 'todo', kind: 'milestone', wbsCode: 'M5', parentCode: '', priority: 'P0', sourceSection: '§10' },
  { title: '全量AC验收测试', description: '对本期全部需求执行端到端验收测试，汇总冒烟、回归与发布验收结果，输出测试报告与问题清单，确认可发布。', durationDays: 3, startDate: '', reqNos: [], status: 'todo', kind: 'normal', wbsCode: 'M5.2', parentCode: 'M5', priority: 'P1', sourceSection: '', taskType: 'test' },
  { title: '实现任务状态', description: '实现任务状态机与列表回显，覆盖排队、执行、失败重试与异常提示，完成定义：状态可实时看到且失败可重试。', durationDays: 2, startDate: '', reqNos: ['FR-COM-01'], status: 'todo', kind: 'normal', wbsCode: 'M5.1', parentCode: 'M5', priority: 'P0', sourceSection: '§10', taskType: 'backend' },
];
const zero = finalizePrdParseResult([], zeroDrafts as never, zeroDoc);
const zeroTask = zero.drafts.find((p) => p.title === '全量AC验收测试');
ok('C-01 零关联「全量AC验收测试」被判为跨需求 enabler，而不是 test 孤儿',
  !!zeroTask && zeroTask.taskType === 'enabler', `type=${zeroTask?.taskType}`);
ok('C-02 补齐 sourceSection，保留可追溯章节', !!zeroTask?.sourceSection, `${zeroTask?.sourceSection}`);
const zeroPlans = zero.drafts as unknown as QualityPlan[];
const zeroReqs = zero.requirements as unknown as QualityReq[];
const readiness = evaluateImportReadiness(zeroReqs, zeroPlans, [{ name: '测试 PRD', text: zeroDoc }]);
ok('C-03 前端质量门不再报零关联阻断', !readiness.errors.some((e) => /未关联任何需求/.test(e)),
  JSON.stringify(readiness.errors));
ok('C-04 单功能零关联测试仍按孤儿阻断（放行只针对跨需求动作）', (() => {
  const bad = finalizePrdParseResult([], [
    { title: 'M1 阶段', description: '完成阶段交付与验收，覆盖正常、异常与边界场景。', durationDays: 5, startDate: '', reqNos: [], status: 'todo', kind: 'milestone', wbsCode: 'M1', priority: 'P0', sourceSection: '§1' },
    { title: '录制模块回归测试', description: '对录制模块执行回归测试并输出报告，覆盖正常与异常场景，完成定义：测试通过并留档。', durationDays: 2, startDate: '', reqNos: [], status: 'todo', kind: 'normal', wbsCode: 'M1.1', parentCode: 'M1', priority: 'P1', sourceSection: '§1.1', taskType: 'test' },
  ] as never, '# 测试\n');
  const badTask = bad.drafts.find((p) => p.title === '录制模块回归测试');
  return !!badTask && badTask.taskType === 'test';
})());
ok('C-05 单模块压测不能靠 enabler 放行，仍按零关联阻断', (() => {
  const pressureDoc = '# 测试\n\n**R-P-01** 剧集创建：支持创建剧集并绑定角色。\n';
  const pressure = finalizePrdParseResult([], [
    { title: 'M4 阶段', description: '完成阶段交付与验收，覆盖正常、异常与边界场景。', durationDays: 5, startDate: '', reqNos: [], status: 'todo', kind: 'milestone', wbsCode: 'M4', priority: 'P0', sourceSection: '§4' },
    { title: '配置Provider并发压测', description: '配置 Provider 并发压测环境与负载模型，执行峰值压测并输出容量结论与瓶颈清单，完成定义：压测报告可复核。', durationDays: 4, startDate: '', reqNos: [], status: 'todo', kind: 'normal', wbsCode: 'M4.5', parentCode: 'M4', priority: 'P1', sourceSection: '', taskType: 'test' },
  ] as never, pressureDoc);
  const pressureTask = pressure.drafts.find((p) => p.title === '配置Provider并发压测');
  const readiness = evaluateImportReadiness(
    pressure.requirements as unknown as QualityReq[],
    pressure.drafts as unknown as QualityPlan[],
    [{ name: '测试', text: pressureDoc }],
  );
  return !!pressureTask && pressureTask.taskType === 'test'
    && readiness.errors.some((e) => /未关联任何需求/.test(e));
})());

// ── D 组 · 兜底骨架 ────────────────────────────────────────────────
const dupReqs = Array.from({ length: 70 }, (_, i) => ({
  reqNo: `R-${['COM', 'P', 'O', 'A', 'B'][i % 5]}-${String(i + 1).padStart(2, '0')}`,
  title: ['素材', '账号', '生成', '任务', '导出'][i % 5] + (i < 10 ? '' : '管理'),
  content: '',
  sourceRef: `§6.${(i % 7) + 1}`,
  priority: 'P1',
  type: 'FR',
}));
const emergency = buildEmergencyPrdSkeleton(dupReqs as never);
const emergencyNormals = emergency.filter((p) => p.kind === 'normal');
const titles = emergencyNormals.map((p) => p.title);
ok('D-01 兜底骨架产出 35 条左右可执行任务（20~40 区间）', emergencyNormals.length >= 20 && emergencyNormals.length <= 40,
  `normals=${emergencyNormals.length}`);
ok('D-02 兜底骨架标题唯一（同模块同名需求自动加序号）', new Set(titles).size === titles.length,
  JSON.stringify(titles.filter((t, i) => titles.indexOf(t) !== i).slice(0, 5)));
ok('D-03 兜底骨架任务类型合法，不再写 impl', emergencyNormals.every((p) => !['impl', 'phase'].includes(p.taskType ?? ''))
  && emergencyNormals.every((p) => !!p.taskType), JSON.stringify([...new Set(emergencyNormals.map((p) => p.taskType))]));
ok('D-04 兜底骨架每条任务至少关联 1 条需求', emergencyNormals.every((p) => (p.reqNos ?? []).length > 0));

// ── E 组 · 源码锚 ──────────────────────────────────────────────────
const svc = src('server/src/services/PlanService.ts');
const web = src('web/src/utils/prdQuality.ts');
ok('E-01 后端编号族包含 R(?=[-_])（不吃 REST 等单词）', svc.includes('R(?=[-_])'));
ok('E-02 后端扫描加粗段落定义的需求（**R-xxx** …）',
  svc.includes('paraIdOnly') && svc.includes('paraWholeBold') && /加粗段落/.test(svc));
ok('E-03 前后端编号族同口径', /REQ_ID_PREFIX[\s\S]{0,200}R\(\?=\[-_\]\)/.test(web));
ok('E-04 45 条配额在所有兜底之后执行',
  /ensurePrdEveryPlanLinked\(requirements, finalDrafts\);[\s\S]{0,900}ensurePrdExecutableQuota\(finalDrafts[,)]/.test(svc));
ok('E-05 导入准备阶段在 splitOverloaded 之后再次收口',
  /splitOverloadedPrdPlans\([\s\S]{0,320}ensurePrdExecutableQuota\(rows[,)]/.test(svc));
ok('E-06 空壳验收卡在剪掉自造 AC 之后清理',
  /pruneUnmappedPrdPlanRefs\(requirements, drafts\);[\s\S]{0,180}dropUnbackedPrdAcceptancePlans\(drafts\);/.test(svc));
ok('E-07 兜底骨架标题去重与 backend 类型接线', /seenTitles/.test(svc) && /taskType: allAc \? 'verify' : 'backend'/.test(svc));

console.log(`\nPASS=${pass} FAIL=${fail}`);
if (fail > 0) process.exitCode = 1;
