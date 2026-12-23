/**
 * T09225 修复回归：PRD 导入覆盖门三方一致（需求抽取 / 导入期不再抽空真实覆盖 / 前端可勾选放行）。
 *
 * 背景（用户反馈）：导入「PRD-质保运维功能-T09225.md」时控制台报
 *   「如确认放行请显式传 confirmCoverageGaps=true 并填写确认人 confirmedBy（AC-11《FR-04》…）」
 * 但界面没有勾选放行的入口，且提示里的《FR-04》根本读不懂。
 *
 * 守四件事：
 *   A. 需求抽取修两处：①「### 6.1 FR-01 标题」带章节号的 FR 标题被漏提；②AC 验收表「关联」列被当成标题（全是 FR-xx）。
 *   B. 导入/预览期不再重复跑重平衡/排水（autoFillGap=false），避免把解析期已通过的「执行验收」卡抽成仅覆盖核对卡 → 前后端口径分叉。
 *   C. 服务端真阻断时：error 带 code=PRD_COVERAGE_BLOCKED + 结构化 coverageGate；文案面向用户（不再出现 confirmCoverageGaps/confirmedBy 参数名）；
 *      带 confirmCoverageGaps+confirmedBy 重试可导入并留痕。
 *   D. 前端面板与路由接线：面板消费 PRD_COVERAGE_BLOCKED 把覆盖门回传进「导入阻断」区（可勾选确认放行 + 确认人）；
 *      routes/plans.ts 的 wrap 透传 code/details。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtask-t09225-'));
process.env.MTask_DATA_DIR = tmpDir;
process.env.MTASK_SKIP_STARTUP_MAINTENANCE = '1';
process.env.MTASK_TUNNEL_AUTO_START = '0';

const passed: string[] = [];
const failed: string[] = [];
function ok(name: string, cond: boolean, detail?: string): void {
  if (cond) {
    passed.push(name);
    console.log(`PASS ${name}`);
  } else {
    failed.push(`${name}${detail ? ` :: ${detail}` : ''}`);
    console.log(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}
function src(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

const MINI_PRD = [
  '# 演示 PRD：质保运维',
  '',
  '### 6.1 FR-01 新建项目弹窗增加「是否质保运维」',
  '**需求描述**：新建项目弹窗增加勾选项，提交时携带 projectType。',
  '',
  '### 6.2 FR-02 项目切换器视觉区分',
  '**需求描述**：质保项目在下拉切换器中带盾牌图标。',
  '',
  '## 10. 验收标准',
  '',
  '| 编号 | 关联 | 前置/操作 | 期望结果 |',
  '| --- | --- | --- | --- |',
  '| AC-01 | FR-01 | 打开新建项目弹窗并勾选「是否质保运维」 | 出现说明块，提交请求带 maintenance |',
  '| AC-02 | FR-01 | 不勾选「是否质保运维」直接提交 | 请求体不含 maintenance |',
  '| AC-03 | FR-02 | 展开项目切换器查看质保项目 | 带盾牌图标与文案 |',
  '',
].join('\n');

let closeDb: (() => void) | undefined;
try {
  const { initSchema } = await import('../../server/src/db/schema.ts');
  initSchema();
  const conn = await import('../../server/src/db/connection.ts');
  const db = conn.getDb();
  closeDb = conn.closeDb;
  const { PlanService, finalizePrdParseResult, extractPrdSourceRequirementsDetailed } = await import('../../server/src/services/PlanService.ts');

  const now = () => new Date().toISOString();
  function createProject(name: string): string {
    const id = randomUUID();
    db.prepare('INSERT INTO projects (id, name, description, timezone, product_key, workspace_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, '', '', null, null, now(), now());
    return id;
  }

  /** 长描述：满足最短证据门槛，且不含任何需求编号（不让文本抽链干扰覆盖判定） */
  const DESC = '按演示 PRD 的范围完成该模块的实现、联调与自测，明确边界：不包含本期范围外的后续能力；完成定义：代码合入且自测通过并可按验收标准复核。';

  // ---------------- A. 需求抽取 ----------------
  const ex = extractPrdSourceRequirementsDetailed(MINI_PRD);
  const reqs = ex.requirements as Array<{ reqNo: string; title: string; priority: string; type: string; sourceRef: string; content: string }>;
  const frs = reqs.filter((r) => r.type === 'FR');
  const acs = reqs.filter((r) => r.type === 'AC');
  ok('T09225-A1 带章节号的 FR 标题被识别（### 6.1 FR-01 …）',
    frs.length === 2 && frs.some((r) => r.reqNo === 'FR-01' && r.title === '新建项目弹窗增加「是否质保运维」' && r.sourceRef === '§6.1'),
    JSON.stringify(frs.slice(0, 3)));
  ok('T09225-A2 AC 验收表不再拿「关联」列当标题（标题来自操作→期望，可读且唯一）',
    acs.length === 3
    && acs.every((r) => !/^FR-\d+$/i.test(r.title) && r.title.includes('→'))
    && new Set(acs.map((r) => r.title)).size === acs.length
    && acs.find((r) => r.reqNo === 'AC-01')?.title.startsWith('打开新建项目弹窗并勾选'),
    JSON.stringify(acs.map((r) => [r.reqNo, r.title])));

  const realDoc = path.join(ROOT, 'docs', 'PRD-质保运维功能-T09225.md');
  if (fs.existsSync(realDoc)) {
    const real = extractPrdSourceRequirementsDetailed(fs.readFileSync(realDoc, 'utf8')).requirements;
    const rFrs = real.filter((r) => r.type === 'FR');
    const rAcs = real.filter((r) => r.type === 'AC');
    ok('T09225-A3 真 PRD-质保运维功能-T09225.md：5 条 FR + 34 条 AC，AC 标题无重复且不再是《FR-04》',
      rFrs.length === 5 && rAcs.length === 34
      && new Set(rAcs.map((r) => r.title)).size === rAcs.length
      && rAcs.every((r) => !/^FR-\d+$/i.test(r.title))
      && !rAcs.find((r) => r.reqNo === 'AC-11')?.title.startsWith('FR-'),
      JSON.stringify({ fr: rFrs.map((r) => r.reqNo), acCount: rAcs.length, ac11: rAcs.find((r) => r.reqNo === 'AC-11')?.title }));
  }

  // ---------------- B. 导入期不再抽空「执行验收」卡 ----------------
  function basePlans(): Array<Record<string, unknown>> {
    return [
      { title: 'M1 需求落地', description: DESC, durationDays: 8, wbsCode: 'M1', parentCode: '', kind: 'milestone', priority: 'P0', taskType: 'phase', complexity: 3 },
      { title: '实现：资质校验开关', description: DESC, durationDays: 2, wbsCode: 'M1.1', parentCode: 'M1', kind: 'normal', priority: 'P1', taskType: 'backend', complexity: 2, reqNos: ['FR-01'] },
      { title: '实现：切换器图标', description: DESC, durationDays: 2, wbsCode: 'M1.2', parentCode: 'M1', kind: 'normal', priority: 'P1', taskType: 'backend', complexity: 2, reqNos: ['FR-02'] },
      { title: '实现：弹窗勾选交互', description: DESC, durationDays: 2, wbsCode: 'M1.3', parentCode: 'M1', kind: 'normal', priority: 'P1', taskType: 'frontend', complexity: 2, reqNos: ['AC-01'] },
      // 校验卡：这两条 AC 只在这张 verify 卡里被承接（旧实现导入期重平衡会把它们抽成「仅覆盖核对卡」→ 覆盖门阻断）
      {
        title: '校验结果三要素并执行回归', description: DESC, durationDays: 2, wbsCode: 'M1.4', parentCode: 'M1',
        kind: 'normal', priority: 'P1', taskType: 'verify', complexity: 2,
        reqNos: ['AC-02', 'AC-03'], acceptanceRefs: ['AC-02', 'AC-03'],
      },
    ];
  }

  const p1 = createProject('T09225 导入期不抽空');
  const prev1 = PlanService.previewPrdImport(p1, { requirements: reqs, plans: basePlans(), prdMd: MINI_PRD } as never);
  ok('T09225-B1 预览覆盖门不阻断（verify 卡里的 AC-02/AC-03 仍算真实覆盖）',
    !prev1.coverageGate.blocked, JSON.stringify(prev1.coverageGate));
  let import1Ok = false;
  let import1GateOk = false;
  try {
    const r = PlanService.importPrd(p1, { requirements: reqs, plans: basePlans(), prdMd: MINI_PRD } as never);
    import1Ok = true;
    import1GateOk = r.coverageGate?.ok === true;
  } catch (e) {
    console.log('  import1 failed:', (e as Error).message.slice(0, 300));
  }
  ok('T09225-B2 直接导入通过且不生成「仅覆盖核对卡」阻断', import1Ok && import1GateOk,
    JSON.stringify({ import1Ok, import1GateOk }));

  // ---------------- C. 真阻断：结构化错误 + 用户文案 + 确认放行 ----------------
  const plansGap = basePlans().filter((p) => !p.acceptanceRefs); // 去掉 verify 卡 → AC-02/AC-03 真未覆盖
  const p2 = createProject('T09225 覆盖阻断与放行');
  let err: (Error & { code?: string; details?: Record<string, unknown> }) | null = null;
  try {
    PlanService.importPrd(p2, { requirements: reqs, plans: plansGap, prdMd: MINI_PRD } as never);
  } catch (e) {
    err = e as Error & { code?: string; details?: Record<string, unknown> };
  }
  const gateFromErr = (err?.details?.coverageGate ?? null) as { blocked?: boolean; blockingReqNos?: string[]; uncovered?: Array<{ reqNo: string; title: string }> } | null;
  ok('T09225-C1 覆盖门阻断 error 带 code=PRD_COVERAGE_BLOCKED 与结构化 coverageGate',
    !!err && err.code === 'PRD_COVERAGE_BLOCKED'
    && gateFromErr?.blocked === true
    && (gateFromErr.blockingReqNos ?? []).includes('AC-02')
    && (gateFromErr.blockingReqNos ?? []).includes('AC-03'),
    JSON.stringify({ code: err?.code, keys: err?.details ? Object.keys(err.details) : [] }));
  const msg = err?.message ?? '';
  ok('T09225-C2 阻断文案面向用户：不再出现 confirmCoverageGaps/confirmedBy 参数名，提示导入阻断区勾选与确认人',
    /未覆盖/.test(msg) && /导入阻断/.test(msg) && /确认人/.test(msg)
    && !/confirmCoverageGaps|confirmedBy/.test(msg),
    msg.slice(0, 200));
  ok('T09225-C3 阻断明细用可读标题（AC-02《不勾选「是否质保运维」直接提交…》，不是《FR-01》）',
    msg.includes('AC-02《') && !/AC-02《FR-/.test(msg), msg.slice(0, 260));
  let missConfirmErr = '';
  try {
    PlanService.importPrd(p2, { requirements: reqs, plans: plansGap, prdMd: MINI_PRD, confirmCoverageGaps: true } as never);
  } catch (e) { missConfirmErr = (e as Error).message; }
  ok('T09225-C4 勾选确认但缺确认人仍阻断', /确认人/.test(missConfirmErr) && /未覆盖/.test(missConfirmErr), missConfirmErr.slice(0, 120));
  const confirmed = PlanService.importPrd(p2, {
    requirements: reqs, plans: plansGap, prdMd: MINI_PRD, confirmCoverageGaps: true, confirmedBy: '张三',
  } as never);
  ok('T09225-C5 带 confirmCoverageGaps+confirmedBy 重试可导入并留痕确认人/时间/放行清单',
    confirmed.coverageConfirm?.confirmedBy === '张三'
    && (confirmed.coverageConfirm?.reqNos ?? []).includes('AC-02')
    && !!confirmed.coverageConfirm?.confirmedAt,
    JSON.stringify(confirmed.coverageConfirm));

  // ---------------- D. 前后端接线 ----------------
  const panel = src('web/src/pages/PrdImportPanel.tsx');
  ok('T09225-D1 面板消费 PRD_COVERAGE_BLOCKED 并把服务端覆盖门回传进「导入阻断」区（可勾选确认放行 + 确认人）',
    panel.includes("e.code === 'PRD_COVERAGE_BLOCKED'")
    && panel.includes('setServerCoverageGate(gateFromServer)')
    && panel.includes('const effectiveCoverageGate = liveCoverageGate.blocked ? liveCoverageGate : (serverCoverageGate ?? liveCoverageGate)')
    && /effectiveCoverageGate\.blocked && \(/.test(panel)
    && panel.includes('data-t09175="confirm-coverage"')
    && panel.includes('const effectiveGate = coverageGate.blocked ? coverageGate : (serverCoverageGate ?? coverageGate)')
    && panel.includes('confirmCoverageGaps: true, confirmedBy: confirmedBy.trim()'),
    'panel wiring');
  const routes = src('server/src/routes/plans.ts');
  ok('T09225-D2 routes wrap 透传 code/details（前端才能拿到结构化 coverageGate）',
    routes.includes('body.code = err.code') && routes.includes('Object.assign(body, err.details)'), 'routes wrap');
  const ps = src('server/src/services/PlanService.ts');
  ok('T09225-D3 导入/预览路径（autoFillGap=false）不再重复重平衡/排水',
    /opts\.autoFillGap\s*\n?\s*\?\s*\[\.\.\.rebalanceOverloadedPrdPlans\(requirements, drafts\), \.\.\.drainOverloadedPrdPlans\(requirements, drafts\)\]\s*\n?\s*:\s*\[\]/.test(ps),
    'ensurePrdRequirementCoverage gate');

  console.log(`\nSUMMARY pass=${passed.length} fail=${failed.length}`);
  if (failed.length > 0) {
    console.log('FAILED:');
    for (const f of failed) console.log(' -', f);
  }
  closeDb?.();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exit(failed.length === 0 ? 0 : 1);
} catch (e) {
  console.error('T09225 verify crashed:', e);
  try { closeDb?.(); } catch { /* ignore */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(1);
}