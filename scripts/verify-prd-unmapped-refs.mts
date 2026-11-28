/**
 * 2026-11-29 P0 回归：计划引用了被 reconcile 丢弃的模型 AC，必须在解析收口清理。
 *
 * 症状：源 PRD 只有 NFR 表、没有 AC 编号；模型生成 AC-01/AC-02 并挂到计划，
 * 但 finalize 会把「原文没有的 AC」从矩阵丢弃，计划仍保留 acceptanceRefs，质量门报
 * 「计划引用了矩阵中不存在的需求编号」并阻断导入。
 */
import { finalizePrdParseResult } from '../server/src/services/PlanService';
import { evaluateImportReadiness } from '../web/src/utils/prdQuality';

const fail: string[] = [];

const docWithoutAc = [
  '# 测试 PRD',
  '',
  '## 12. 非功能需求',
  '',
  '| ID | 指标 | 目标 |',
  '| --- | --- | --- |',
  '| NFR-01 | 构建性能 | 1000 页首次 < 60s |',
  '| NFR-02 | 搜索性能 | 1000 页 P95 < 100ms |',
].join('\n');

const reqsWithoutAc = [
  { reqNo: 'NFR-01', title: '构建性能', content: '1000 页首次 < 60s', sourceRef: '§12', priority: 'p0', type: 'NFR' },
  { reqNo: 'NFR-02', title: '搜索性能', content: '1000 页 P95 < 100ms', sourceRef: '§12', priority: 'p0', type: 'NFR' },
  { reqNo: 'AC-01', title: '发布检查', content: 'block 项阻断构建', sourceRef: '§12', priority: 'p1', type: 'AC' },
  { reqNo: 'AC-02', title: '公开阅读', content: '未登录可读', sourceRef: '§12', priority: 'p1', type: 'AC' },
];

const planWithoutAc = {
  title: '实现构建性能校验',
  description: '做什么：实现构建性能校验；边界：不扩展本期范围外功能，不改变既有生产口径；完成定义：交付构建性能校验报告，关联 NFR-01、AC-01，通过 AC-01，并有可复核证据。 验收项：AC-01。',
  durationDays: 2,
  startDate: '',
  reqNos: ['NFR-01', 'AC-01'],
  acceptanceRefs: ['AC-01'],
  status: 'todo' as const,
  kind: 'normal' as const,
  wbsCode: 'M1.1',
  parentCode: 'M1',
  phaseCode: 'M1',
  priority: 'p0',
  estimateDays: 2,
};

const finalWithoutAc = finalizePrdParseResult(
  reqsWithoutAc,
  [
    {
      title: '构建性能阶段',
      description: '阶段目标：交付可复核的构建性能。',
      durationDays: 2,
      startDate: '',
      reqNos: [],
      status: 'todo',
      kind: 'milestone',
      wbsCode: 'M1',
      priority: 'p0',
    },
    planWithoutAc,
  ],
  docWithoutAc,
);
const planA = finalWithoutAc.drafts.find((p) => p.wbsCode === 'M1.1');
const gateA = evaluateImportReadiness(
  finalWithoutAc.requirements as never,
  finalWithoutAc.drafts as never,
  [{ name: 'no-ac.md', text: docWithoutAc, role: 'prd' }],
);
if (finalWithoutAc.requirements.length !== 2) fail.push(`无 AC 原文：需求数 ${finalWithoutAc.requirements.length} != 2`);
if ((planA?.reqNos ?? []).some((x) => /^AC-/.test(x))) fail.push(`计划仍引用 AC：${JSON.stringify(planA?.reqNos)}`);
if ((planA?.acceptanceRefs ?? []).length > 0) fail.push(`计划仍保留 acceptanceRefs：${JSON.stringify(planA?.acceptanceRefs)}`);
if (/AC[-_]?0?1/i.test(planA?.description ?? '')) fail.push('计划描述仍残留 AC-01');
if (gateA.errors.length > 0) fail.push(`无 AC 原文质量门仍阻断：${gateA.errors.join('；')}`);

const docWithAc = [
  docWithoutAc,
  '',
  '## 14. 验收标准',
  '',
  '| 编号 | 标题 | 验收口径 |',
  '| --- | --- | --- |',
  '| AC-01 | 发布检查 | block 项阻断构建 |',
].join('\n');
const reqsWithAc = [
  ...reqsWithoutAc.filter((r) => r.reqNo !== 'AC-02'),
  { reqNo: 'AC-01', title: '发布检查', content: 'block 项阻断构建', sourceRef: '§14', priority: 'p1', type: 'AC' },
];
const finalWithAc = finalizePrdParseResult(
  reqsWithAc,
  [
    {
      title: '发布检查阶段',
      description: '阶段目标：交付可复核的发布检查。',
      durationDays: 2,
      startDate: '',
      reqNos: [],
      status: 'todo',
      kind: 'milestone',
      wbsCode: 'M1',
      priority: 'p0',
    },
    {
      ...planWithoutAc,
      description: '做什么：实现发布检查；边界：不扩展本期范围外功能，不改变既有生产口径；完成定义：交付发布检查报告，关联 NFR-01、AC-01，通过 AC-01，并有可复核证据。 验收项：AC-01。',
      reqNos: ['NFR-01', 'AC-01'],
      acceptanceRefs: ['AC-01'],
    },
  ],
  docWithAc,
);
const planB = finalWithAc.drafts.find((p) => p.wbsCode === 'M1.1');
const gateB = evaluateImportReadiness(
  finalWithAc.requirements as never,
  finalWithAc.drafts as never,
  [{ name: 'with-ac.md', text: docWithAc, role: 'prd' }],
);
if (!(planB?.acceptanceRefs ?? []).includes('AC-01')) fail.push('合法 AC-01 被误删');
if (!/AC[-_]?0?1/i.test(planB?.description ?? '')) fail.push('合法 AC-01 描述被误删');
if (gateB.errors.length > 0) fail.push(`有 AC 原文质量门阻断：${gateB.errors.join('；')}`);

if (fail.length > 0) {
  console.error(`FAIL ${fail.join('; ')}`);
  process.exit(1);
}
console.log('PASS 未落矩阵的 AC 引用已从计划与描述清理；合法 AC 未被误删');
