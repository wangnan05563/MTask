import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtask-t0917x-'));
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
function makeReqs(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    reqNo: `FR-${String(i + 1).padStart(2, '0')}`,
    title: `业务需求 ${i + 1}`,
    content: `业务需求内容 ${i + 1}`,
    sourceRef: '§4',
    priority: i < 40 ? 'P0' : 'P1',
    type: 'FR',
  }));
}
function makeValidPlans(covered: ReturnType<typeof makeReqs>, extra: Array<Record<string, unknown>> = [], withM6 = false) {
  const plans: Array<Record<string, unknown>> = [];
  const normalCounts = [3, 3, 3, 3, 2];
  const longDesc = '按 PRD 范围完成该模块实现、联调与自测，明确边界：不包含本期范围外的 P2/P3 内容；完成定义：代码合入且自测通过并可验收。';
  let cursor = 0;
  for (let m = 1; m <= 5; m += 1) {
    const count = normalCounts[m - 1];
    plans.push({
      title: `阶段 M${m} 交付`, description: longDesc, durationDays: count * 2,
      wbsCode: `M${m}`, parentCode: '', kind: 'milestone', priority: 'P0', sourceSection: '§4',
      taskType: 'phase', complexity: 3,
    });
    for (let c = 1; c <= count; c += 1) {
      const take = Math.min(4, covered.length - cursor);
      const reqNos = covered.slice(cursor, cursor + take).map((r) => r.reqNo);
      cursor += take;
      plans.push({
        title: `实现：业务需求组 ${m}.${c}`, description: longDesc, durationDays: 2,
        wbsCode: `M${m}.${c}`, parentCode: `M${m}`, kind: 'normal', priority: 'P0', sourceSection: '§4',
        reqNos, taskType: 'backend', complexity: 2,
      });
    }
  }
  if (withM6) {
    plans.push({
      title: '阶段 M6 验收', description: longDesc, durationDays: 6,
      wbsCode: 'M6', parentCode: '', kind: 'milestone', priority: 'P1', sourceSection: '§4',
      taskType: 'phase', complexity: 3,
    });
    plans.push({
      title: '实现：业务需求 56 实现', description: longDesc, durationDays: 2,
      wbsCode: 'M6.1', parentCode: 'M6', kind: 'normal', priority: 'P1', sourceSection: '§4',
      reqNos: ['FR-56'], taskType: 'backend', complexity: 2,
    });
    plans.push({
      title: '实现：业务需求 57 实现', description: longDesc, durationDays: 2,
      wbsCode: 'M6.2', parentCode: 'M6', kind: 'normal', priority: 'P1', sourceSection: '§4',
      reqNos: ['FR-57'], taskType: 'backend', complexity: 2,
    });
    plans.push({
      title: '执行验收：业务需求 58 执行验收', description: longDesc, durationDays: 2,
      wbsCode: 'M6.3', parentCode: 'M6', kind: 'normal', priority: 'P1', sourceSection: '§4',
      reqNos: ['FR-58'], taskType: 'verify', complexity: 2,
    });
  }
  return [...plans, ...extra];
}
const auditCard = {
  title: '需求追溯与覆盖核对：FR-56 等 3 项',
  description: '用于需求追溯与覆盖核对的管理卡，核对 FR-56、FR-57、FR-58 是否已被执行计划覆盖，并登记追踪责任人与复核记录；本卡不交付业务功能，不替代真实实现或验收任务。',
  durationDays: 2, wbsCode: 'M5.3', parentCode: 'M5', kind: 'normal', priority: 'P1',
  sourceSection: '§4', reqNos: ['FR-56', 'FR-57', 'FR-58'], taskType: 'verify', complexity: 1,
  auditOnly: true,
};

let closeDb: (() => void) | undefined;
try {
  const { initSchema } = await import('../../server/src/db/schema.ts');
  initSchema();
  const conn = await import('../../server/src/db/connection.ts');
  const db = conn.getDb();
  closeDb = conn.closeDb;
  const PlanServiceMod = await import('../../server/src/services/PlanService.ts');
  const { PlanService, validatePrdImportDraft, finalizePrdParseResult, extractPrdSourceRequirementsDetailed, extractPrdPriorityFromText } = PlanServiceMod;
  const reqStatusSync = await import('../../server/src/services/reqStatusSync.ts');
  const prdQuality = await import('../../web/src/utils/prdQuality.ts');

  const now = () => new Date().toISOString();
  function createProject(name: string): string {
    const id = randomUUID();
    db.prepare('INSERT INTO projects (id, name, description, timezone, product_key, workspace_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, '', '', null, null, now(), now());
    return id;
  }

  const reqs58 = makeReqs(58);
  const covered55 = reqs58.slice(0, 55);
  const planGap = makeValidPlans(covered55, [auditCard]) as never;

  // ---------------- T09171 质量门 ----------------
  const draftGate = validatePrdImportDraft(planGap, reqs58);
  ok('T09171-01 覆盖门阻断 P0/P1 仅被审计卡承接',
    draftGate.coverageGate.blocked && draftGate.coverageGate.onlyCoverageReqNos.length === 3
    && draftGate.coverageGate.blockingReqNos.length === 3
    && draftGate.errors.some((e) => e.includes('3 条 P0/P1 需求未被真实任务承接')),
    JSON.stringify({ blocked: draftGate.coverageGate.blocked, only: draftGate.coverageGate.onlyCoverageReqNos, errors: draftGate.errors.slice(0, 3) }));
  ok('T09171-02 质量门把仅审计覆盖计为 error 而非 warning',
    draftGate.errors.some((e) => e.includes('未被真实任务承接')) && !draftGate.warnings.some((w) => w.includes('未被真实任务承接')),
    JSON.stringify(draftGate));
  const frontGate = prdQuality.buildCoverageGate(
    reqs58.map((r) => ({ ...r, include: true })),
    (planGap as Array<Record<string, unknown>>).map((p) => ({ ...p, include: true })),
  );
  ok('T09171-03 前端覆盖门与后端同口径阻断', frontGate.blocked && frontGate.blockingReqNos.length === 3, JSON.stringify(frontGate.blockingReqNos));

  const project1 = createProject('T09171 门禁项目');
  let blockedErr = '';
  try {
    PlanService.importPrd(project1, { requirements: reqs58, plans: planGap } as never);
  } catch (e) { blockedErr = e instanceof Error ? e.message : String(e); }
  const project1Counts = {
    reqs: (db.prepare('SELECT COUNT(*) c FROM prd_requirements WHERE project_id=?').get(project1) as { c: number }).c,
    plans: (db.prepare('SELECT COUNT(*) c FROM plan_tasks WHERE project_id=?').get(project1) as { c: number }).c,
  };
  ok('T09171-04 未确认导入被后端拒绝且零落库', /未覆盖/.test(blockedErr) && project1Counts.reqs === 0 && project1Counts.plans === 0,
    JSON.stringify({ blockedErr: blockedErr.slice(0, 120), project1Counts }));

  const plansReal = makeValidPlans(covered55, [], true) as never;
  const importReal = PlanService.importPrd(project1, { requirements: reqs58, plans: plansReal } as never);
  ok('T09171-05 真实任务覆盖后导入成功且覆盖门通过',
    importReal.coverageGate.ok && importReal.requirements === 58 && importReal.plans > 16,
    JSON.stringify({ gate: importReal.coverageGate.ok, reqs: importReal.requirements, plans: importReal.plans }));

  // ---------------- T09172 二轮补拆 ----------------
  const finalized = finalizePrdParseResult(reqs58 as never, makeValidPlans(covered55, []) as never, '');
  const finalPlans = finalized.drafts as Array<Record<string, unknown>>;
  const derivedGapTasks = finalPlans.filter((p) => p.kind === 'normal' && !p.auditOnly
    && ['FR-56', 'FR-57', 'FR-58'].every((no) => (p.reqNos as string[] | undefined)?.includes(no) || p.reqNos !== undefined));
  const gapLinked = ['FR-56', 'FR-57', 'FR-58'].every((no) => finalPlans.some((p) => p.kind === 'normal'
    && !p.auditOnly && (p.reqNos as string[] | undefined)?.includes(no)));
  ok('T09172-01 finalizePrdParseResult 自动生成真实任务补齐缺口',
    finalized.coverageGate.ok && gapLinked
    && finalPlans.some((p) => String(p.title).startsWith('实现：') && (p.reqNos as string[] | undefined)?.includes('FR-56')),
    JSON.stringify({ gate: finalized.coverageGate.ok, gapLinked, derived: derivedGapTasks.length, normals: finalPlans.filter((p) => p.kind === 'normal' && !p.auditOnly).map((p) => p.title).slice(-5) }));
  ok('T09172-02 自动补拆生成的是真实任务而非审计覆盖卡',
    gapLinked && finalPlans.filter((p) => p.kind === 'normal' && !p.auditOnly && ['FR-56', 'FR-57', 'FR-58'].some((no) => (p.reqNos as string[] | undefined)?.includes(no))).every((p) => !/覆盖核对/.test(String(p.title))),
    JSON.stringify(finalPlans.filter((p) => p.kind === 'normal' && !p.auditOnly).slice(-6).map((p) => ({ t: p.title, r: p.reqNos }))));
  const psSrc = src('server/src/services/PlanService.ts');
  ok('T09172-04 applyAutoGapFill/appendUncoveredPrdPlanItems 死代码已清理（无函数定义）',
    !/function\s+applyAutoGapFill\b/.test(psSrc) && !/function\s+appendUncoveredPrdPlanItems\b/.test(psSrc));

  // ---------------- T09173 审计卡不得驱动需求 done ----------------
  const projectAudit = createProject('T09173 审计项目');
  const auditImport = PlanService.importPrd(projectAudit, {
    requirements: reqs58, plans: planGap,
    confirmCoverageGaps: true, confirmedBy: 'tester',
  } as never);
  const auditPersisted = db.prepare("SELECT audit_only FROM plan_tasks WHERE project_id=? AND title LIKE '需求追溯与覆盖核对%' LIMIT 1").get(projectAudit) as { audit_only: number } | undefined;
  ok('T09173-01 导入覆盖核对卡持久化 audit_only=1 且放行留痕',
    auditPersisted?.audit_only === 1 && auditImport.coverageConfirm?.confirmedBy === 'tester',
    JSON.stringify({ auditPersisted, confirm: auditImport.coverageConfirm }));
  ok('T09173-02 存量修复脚本存在且支持 dry-run/apply',
    fs.existsSync(path.join(ROOT, 'server/scripts/repair-audit-only-req-status.mts'))
    && src('server/scripts/repair-audit-only-req-status.mts').includes('--apply')
    && src('server/scripts/repair-audit-only-req-status.mts').includes('--dry-run'));

  const auditReq = db.prepare("SELECT id FROM prd_requirements WHERE project_id=? AND req_no='FR-56'").get(projectAudit) as { id: string } | undefined;
  db.prepare("UPDATE prd_requirements SET status='done' WHERE id=?").run(auditReq?.id ?? '');
  db.prepare("UPDATE plan_tasks SET status='done' WHERE project_id=? AND audit_only=1").run(projectAudit);
  const dry = reqStatusSync.repairAuditOnlyReqStatuses(db, { projectId: projectAudit, dryRun: true });
  const stillDone = (db.prepare('SELECT status FROM prd_requirements WHERE id=?').get(auditReq?.id ?? '') as { status: string } | undefined)?.status;
  const applied = reqStatusSync.repairAuditOnlyReqStatuses(db, { projectId: projectAudit, dryRun: false });
  const nowTodo = (db.prepare('SELECT status FROM prd_requirements WHERE id=?').get(auditReq?.id ?? '') as { status: string } | undefined)?.status;
  ok('T09173-03 审计卡误驱动 done/doing 的存量需求可 dry-run 扫描并 apply 回退 todo',
    dry.length >= 1 && dry.every((r) => r.fromStatus === 'done' && r.toStatus === 'todo') && stillDone === 'done'
    && applied.length >= 1 && nowTodo === 'todo',
    JSON.stringify({ dry: dry.length, stillDone, applied: applied.length, nowTodo }));
  const syncChanged = reqStatusSync.syncReqStatuses(db, projectAudit, [auditReq?.id ?? '']);
  ok('T09173-04 syncReqStatuses 忽略 audit_only 计划', syncChanged.length === 0, JSON.stringify(syncChanged));
  ok('T09173-05 reqStatusSync/reconcile 源码排除 audit_only 计划与待办并执行存量修复',
    src('server/src/services/reqStatusSync.ts').includes('COALESCE(audit_only, 0) = 0')
    && src('server/src/services/reqStatusSync.ts').includes('repairAuditOnlyReqStatuses(db, { dryRun: false })'));

  // ---------------- T09174 模板与抽取 ----------------
  const prioDoc = [
    '## §4 功能需求',
    '| 编号 | 需求描述 | 优先级 |',
    '|---|---|---|',
    '| FR-01 | 基础功能 | P0 |',
    '| [EX-01] | 初始化 input_stats | 高 |',
    '| EX02 | 协议位 MULTI_SYNC_V1 | 中 |',
  ].join('\n');
  const prioExtract = extractPrdSourceRequirementsDetailed(prioDoc);
  const byNo = new Map(prioExtract.requirements.map((r) => [r.reqNo, r]));
  ok('T09174-01 优先级支持 P0/高/中 且 [EX-01]/EX02 编号归一识别',
    byNo.get('FR-01')?.priority === 'p0' && byNo.get('EX-01')?.priority === 'p0' && byNo.get('EX-01')?.type === 'EX'
    && byNo.get('EX02')?.priority === 'p1' && byNo.get('EX02')?.type === 'EX' && prioExtract.warnings.length === 0,
    JSON.stringify({ reqs: prioExtract.requirements, warnings: prioExtract.warnings }));
  process.env.MTASK_PRD_DEFAULT_PRIORITY = 'p2';
  const noPrioDoc = [
    '## §5 非功能需求',
    '| 编号 | 需求描述 | 验收方式 |',
    '|---|---|---|',
    '| NFR-01 | 性能达到目标 | 压测 |',
  ].join('\n');
  const noPrio = extractPrdSourceRequirementsDetailed(noPrioDoc);
  const invalidPrioDoc = [
    '## §5 非功能需求',
    '| 编号 | 需求描述 | 优先级 |',
    '|---|---|---|',
    '| NFR-02 | 非法优先级兜底 | 非常高 |',
  ].join('\n');
  const invalidPrio = extractPrdSourceRequirementsDetailed(invalidPrioDoc);
  ok('T09174-02 缺优先级列/非法优先级产生 warning 并使用默认优先级',
    noPrio.warnings.length > 0 && noPrio.requirements[0]?.priority === 'p2'
    && invalidPrio.warnings.length > 0 && invalidPrio.requirements[0]?.priority === 'p2',
    JSON.stringify({ noPrio: noPrio.requirements, w1: noPrio.warnings, invalid: invalidPrio.requirements, w2: invalidPrio.warnings }));
  delete process.env.MTASK_PRD_DEFAULT_PRIORITY;
  const finWithWarn = finalizePrdParseResult(reqs58 as never, makeValidPlans(covered55, []) as never, noPrioDoc);
  ok('T09174-03 finalizePrdParseResult 透出 parseWarnings',
    Array.isArray(finWithWarn.parseWarnings) && finWithWarn.parseWarnings!.length > 0,
    JSON.stringify(finWithWarn.parseWarnings));
  const skillDoc = src('server/src/skills/prd-generate/SKILL.md');
  const ruleDoc = src('docs/技术方案-HTML-PRD导入解析规则-T03730.md');
  ok('T09174-04 模板与规则文档补齐 T09174 硬要求',
    /NFR 表、AC 验收表必须含「优先级」列/.test(skillDoc) && skillDoc.includes('[EX-01]')
    && skillDoc.includes('input_stats') && skillDoc.includes('M1–M4')
    && ruleDoc.includes('T09174') && ruleDoc.includes('MTASK_PRD_DEFAULT_PRIORITY'));

  // ---------------- T09175 预览与强制确认 ----------------
  const project2 = createProject('T09175 预览项目');
  const preview = PlanService.previewPrdImport(project2, { requirements: reqs58, plans: planGap } as never);
  ok('T09175-01 预览返回结构化未覆盖清单与覆盖门',
    preview.coverageGate.blocked && preview.uncoveredReqNos.length === 3 && preview.uncoveredReqNoList.length === 3
    && preview.onlyCoverageReqNos.length === 3 && preview.uncoveredReqNos.every((x) => x.reqNo && x.priority),
    JSON.stringify({ gate: preview.coverageGate.blocked, unc: preview.uncoveredReqNos, list: preview.uncoveredReqNoList }));
  let missingConfirmErr = '';
  try { PlanService.importPrd(project2, { requirements: reqs58, plans: planGap } as never); } catch (e) { missingConfirmErr = e instanceof Error ? e.message : String(e); }
  let missingByErr = '';
  try { PlanService.importPrd(project2, { requirements: reqs58, plans: planGap, confirmCoverageGaps: true } as never); } catch (e) { missingByErr = e instanceof Error ? e.message : String(e); }
  ok('T09175-02 未确认或缺确认人导入均被阻断', /未覆盖/.test(missingConfirmErr) && /确认人/.test(missingByErr),
    JSON.stringify({ missingConfirmErr: missingConfirmErr.slice(0, 100), missingByErr: missingByErr.slice(0, 100) }));
  const confirmed = PlanService.importPrd(project2, {
    requirements: reqs58, plans: planGap,
    confirmCoverageGaps: true, confirmedBy: ' 张审核 ', confirmedAt: '2026-12-18T10:00:00.000Z',
  } as never);
  ok('T09175-03 显式确认+确认人放行并记录确认信息与 missedReqNos',
    confirmed.coverageGate.blocked && confirmed.uncoveredReqNos.length === 3 && confirmed.missedReqNos.length === 3
    && confirmed.coverageConfirm?.confirmedBy === '张审核' && confirmed.coverageConfirm?.confirmedAt === '2026-12-18T10:00:00.000Z',
    JSON.stringify({ confirm: confirmed.coverageConfirm, missed: confirmed.missedReqNos }));
  const project3 = createProject('T09175 无缺口项目');
  const okPreview = PlanService.previewPrdImport(project3, { requirements: reqs58, plans: plansReal } as never);
  const okImport = PlanService.importPrd(project3, { requirements: reqs58, plans: plansReal } as never);
  ok('T09175-04 无缺口预览/导入通过且不产生确认记录',
    okPreview.coverageGate.ok && okImport.coverageGate.ok && !okImport.coverageConfirm,
    JSON.stringify({ prev: okPreview.coverageGate.ok, imp: okImport.coverageGate.ok }));
  const mcpSrc = src('server/src/mcp/server.ts');
  const panelSrc = src('web/src/pages/PrdImportPanel.tsx');
  const routesPlansSrc = src('server/src/routes/plans.ts');
  ok('T09175-05 MCP/API/预览页强制确认接线齐全',
    mcpSrc.includes('confirmCoverageGaps') && mcpSrc.includes('confirmedBy') && mcpSrc.includes('coverageGate')
    && routesPlansSrc.includes('confirmCoverageGaps') && routesPlansSrc.includes('confirmedBy')
    && panelSrc.includes('data-t09175="coverage-gate"') && panelSrc.includes('data-t09175="confirm-coverage"')
    && panelSrc.includes('coverageConfirmMissing'));

  // -------- 走查全量修复回归：状态传播 / 审计修复 / 计划关联 / 双端口径 --------
  const { TaskService } = await import('../../server/src/services/TaskService.ts');
  const auditPlanRow = db.prepare('SELECT id FROM plan_tasks WHERE project_id=? AND audit_only=1 ORDER BY sort_order LIMIT 1').get(projectAudit) as { id: string };
  PlanService.update(auditPlanRow.id, { status: 'todo' });
  const normalT1 = TaskService.create({ projectId: projectAudit, title: '审计回归普通任务一' });
  PlanService.linkRequirement(auditReq!.id, { kind: 'task', targetId: normalT1.id, linked: true });
  PlanService.update(auditPlanRow.id, { status: 'done' });
  const t1AfterAuditDone = (db.prepare('SELECT status FROM tasks WHERE id=?').get(normalT1.id) as { status: string }).status;
  const reqAfterAuditDone = (db.prepare('SELECT status FROM prd_requirements WHERE id=?').get(auditReq!.id) as { status: string }).status;
  const auditPlanStatus = (db.prepare('SELECT status, audit_only FROM plan_tasks WHERE id=?').get(auditPlanRow.id) as { status: string; audit_only: number });
  ok('R-AUDIT-01 审计计划 done 不向普通待办/需求传播 done，审计卡自身状态可正常更新',
    auditPlanStatus.status === 'done' && auditPlanStatus.audit_only === 1 && t1AfterAuditDone === 'todo' && reqAfterAuditDone === 'todo',
    JSON.stringify({ auditPlanStatus, t1AfterAuditDone, reqAfterAuditDone }));

  const normalT2 = TaskService.create({ projectId: projectAudit, title: '审计回归普通任务二' });
  PlanService.linkRequirement(auditReq!.id, { kind: 'task', targetId: normalT2.id, linked: true });
  const t2AfterLink = (db.prepare('SELECT status FROM tasks WHERE id=?').get(normalT2.id) as { status: string }).status;
  const reqAfterLink2 = (db.prepare('SELECT status FROM prd_requirements WHERE id=?').get(auditReq!.id) as { status: string }).status;
  ok('R-AUDIT-02 审计卡已完成时关联普通待办不会被 syncTaskCoveredDone 反推 done',
    t2AfterLink === 'todo' && reqAfterLink2 === 'todo', JSON.stringify({ t2AfterLink, reqAfterLink2 }));

  const insertReq = (projectId: string, reqNo: string, title: string, status = 'todo'): string => {
    const rid = randomUUID();
    db.prepare(`INSERT INTO prd_requirements (id, project_id, req_no, title, content, source_ref, priority, status, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, '', '', 'P0', ?, 0, ?, ?)`).run(rid, projectId, reqNo, title, status, now(), now());
    return rid;
  };
  const manualReqId = insertReq(projectAudit, 'MANUAL-1', '人工完成需求', 'done');
  const manualAuditPlan = PlanService.create({ projectId: projectAudit, title: '需求追溯与覆盖核对：人工完成留存', kind: 'normal' });
  db.prepare('UPDATE plan_tasks SET audit_only=1, req_ids=? WHERE id=?').run(JSON.stringify([manualReqId]), manualAuditPlan.id);
  const repairDry = reqStatusSync.repairAuditOnlyReqStatuses(db, { projectId: projectAudit, dryRun: true });
  const manualReqStatus = (db.prepare('SELECT status FROM prd_requirements WHERE id=?').get(manualReqId) as { status: string }).status;
  ok('R-AUDIT-03 审计卡仍为 todo 时，存量修复不覆盖人工置 done 的需求',
    !repairDry.some((r) => r.requirementId === manualReqId) && manualReqStatus === 'done',
    JSON.stringify({ repair: repairDry.map((r) => r.requirementId), manualReqStatus }));

  const projectLink = createProject('走查计划关联项目');
  const r1 = insertReq(projectLink, 'LINK-01', '关联需求一');
  const r2 = insertReq(projectLink, 'LINK-02', '关联需求二');
  const linkPlan = PlanService.create({ projectId: projectLink, title: '走查计划关联联动', kind: 'normal' });
  PlanService.update(linkPlan.id, { reqIds: [r1] });
  const linkTask = TaskService.create({ projectId: projectLink, title: '走查联动普通待办' });
  PlanService.linkRequirement(r1, { kind: 'task', targetId: linkTask.id, linked: true });
  PlanService.update(linkPlan.id, { reqIds: [r1], status: 'done' });
  const linkedTaskDone = (db.prepare('SELECT status FROM tasks WHERE id=?').get(linkTask.id) as { status: string }).status;
  const r1Done = (db.prepare('SELECT status FROM prd_requirements WHERE id=?').get(r1) as { status: string }).status;
  PlanService.update(linkPlan.id, { reqIds: [r2], status: 'done' });
  const linkedTaskAfterMove = (db.prepare('SELECT status FROM tasks WHERE id=?').get(linkTask.id) as { status: string }).status;
  const r1AfterMove = (db.prepare('SELECT status FROM prd_requirements WHERE id=?').get(r1) as { status: string }).status;
  ok('R-LINK-01 reqIds 全量替换后旧需求共享待办/需求状态按剩余覆盖重算',
    linkedTaskDone === 'done' && r1Done === 'done' && linkedTaskAfterMove === 'todo' && r1AfterMove === 'todo',
    JSON.stringify({ linkedTaskDone, r1Done, linkedTaskAfterMove, r1AfterMove }));

  const enablerDesc = '按 PRD 范围完成该模块实现、联调与自测，明确边界：不包含本期范围外的 P2/P3 内容；完成定义：代码合入且自测通过并可验收。';
  const verifyPlan = {
    title: '验证：跨模块压测', description: enablerDesc, durationDays: 2, wbsCode: 'M6.4', parentCode: 'M6',
    kind: 'normal', priority: 'P0', sourceSection: '§4', reqNos: [], taskType: 'verify', complexity: 2,
  };
  const designPlan = { ...verifyPlan, title: '设计：接口规范评审', taskType: 'design', wbsCode: 'M6.5' };
  const verifyDraft = validatePrdImportDraft([...(plansReal as unknown as Array<Record<string, unknown>>), verifyPlan], reqs58);
  const designDraft = validatePrdImportDraft([...(plansReal as unknown as Array<Record<string, unknown>>), designPlan], reqs58);
  ok('R-ENABLER-01 服务端与前端同口径：测试/验证零关联仍阻断，设计类可凭章节零关联',
    verifyDraft.errors.some((e) => e.includes('验证：跨模块压测'))
    && !designDraft.errors.some((e) => e.includes('设计：接口规范评审'))
    && prdQuality.isEnablerPlan(verifyPlan as never) === false && prdQuality.isEnablerPlan(designPlan as never) === true,
    JSON.stringify({ ve: verifyDraft.errors.filter((e) => e.includes('验证：跨模块压测')), de: designDraft.errors.filter((e) => e.includes('设计：接口规范评审')) }));

  const dailyGateReq = [{ reqNo: 'FR-DAILY', title: '巡检覆盖需求', priority: 'P0', include: true }];
  const dailyGatePlan = [{ title: '每日巡检', description: '每日例行巡检任务', durationDays: 1, kind: 'daily', include: true, reqNos: ['FR-DAILY'], wbsCode: 'M1.1', parentCode: 'M1' }];
  const feDailyGate = prdQuality.buildCoverageGate(dailyGateReq, dailyGatePlan as never);
  const seDailyGate = PlanServiceMod.buildPrdCoverageGate(dailyGateReq as never, dailyGatePlan as never);
  ok('R-COVERAGE-01 daily 计划两侧均不计入需求覆盖',
    feDailyGate.blocked && seDailyGate.blocked, JSON.stringify({ fe: feDailyGate.blocked, se: seDailyGate.blocked }));

  // ---------------- T09176 需求菜单批量复制待办 ----------------
  const expressMod = await import('express');
  const express = expressMod.default;
  const { api } = await import('../../server/src/routes/index.ts');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers['x-test-no-perm']) (req as unknown as { auth: Record<string, unknown> }).auth = { canCreateTask: false };
    if (req.headers['x-test-empty-auth']) (req as unknown as { auth: Record<string, unknown> }).auth = {};
    next();
  });
  app.use('/api', api);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}/api`;
  const postJson = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() as Record<string, unknown> };
  };
  try {
    const catId = randomUUID();
    db.prepare('INSERT INTO req_categories (id, name, sort_weight, created_at, updated_at) VALUES (?, ?, 0, ?, ?)')
      .run(catId, '批量测试分类', now(), now());
    const projectT = createProject('T09176 批量项目');
    const c1 = await postJson('/req-entries', {
      categoryId: catId, title: '需求甲', content: '需求甲正文',
      reqNo: 'ACME-01', priority: 'P0', planStartDate: '2026-12-20', planEndDate: '2026-12-25', owner: '张三',
    });
    const c2 = await postJson('/req-entries', {
      categoryId: catId, title: '需求乙', content: '需求乙正文', priority: '中',
    });
    const id1 = String(c1.json.id ?? '');
    const id2 = String(c2.json.id ?? '');
    ok('T09176-01 需求创建接口接收编号/优先级/计划起止/负责人元数据',
      c1.status === 201 && c2.status === 201
      && c1.json.req_no === 'ACME-01'
      && c1.json.priority === 'P0'
      && c1.json.plan_start_date === '2026-12-20'
      && c1.json.owner === '张三',
      JSON.stringify({ c1: { status: c1.status, ...c1.json }, c2: { status: c2.status, ...c2.json } }).slice(0, 400));
    const noPerm = await postJson('/req-entries/batch-to-task', { ids: [id1], projectId: projectT }, { 'x-test-no-perm': '1' });
    const empty = await postJson('/req-entries/batch-to-task', { ids: [], projectId: projectT });
    ok('T09176-02 批量接口空勾选 400、无权限 403',
      empty.status === 400 && noPerm.status === 403, JSON.stringify({ empty: empty.status, noPerm: noPerm.status }));

    const batch1 = await postJson('/req-entries/batch-to-task', { ids: [id1, id2], projectId: projectT, onDuplicate: 'skip' });
    const b1 = batch1.json as { created: number; skipped: number; failed: number; projectName: string; items: Array<{ id: string; taskId: string }> };
    const taskRows = db.prepare('SELECT * FROM tasks WHERE project_id=? ORDER BY created_at').all(projectT) as Array<Record<string, unknown>>;
    const t1 = taskRows.find((t) => String(t.description).includes('来源需求：ACME-01'));
    const t2 = taskRows.find((t) => String(t.description).includes('来源需求：REQ-'));
    ok('T09176-03 批量复制创建待办并映射优先级/日期/负责人/来源标注',
      batch1.status === 201 && b1.created === 2 && b1.failed === 0 && b1.projectName === 'T09176 批量项目'
      && t1?.priority === 'urgent' && t1?.start_date === '2026-12-20' && t1?.due_date === '2026-12-25'
      && t1?.assignee === '张三' && String(t1?.title).includes('需求甲') && Boolean(t1?.created_by)
      && String(t1?.description).endsWith(`来源需求ID：${id1}`) && String(t2?.description).endsWith(`来源需求ID：${id2}`)
      && t2?.priority === 'normal' && String(t2?.description).includes('来源需求：REQ-'),
      JSON.stringify({ b1, taskRows: taskRows.map((t) => ({ title: t.title, priority: t.priority, start: t.start_date, due: t.due_date, assignee: t.assignee, desc: String(t.description).slice(-40) })) }).slice(0, 900));

    const batch2 = await postJson('/req-entries/batch-to-task', { ids: [id1, id2], projectId: projectT });
    const b2 = batch2.json as { created: number; skipped: number };
    const countAfterSkip = (db.prepare('SELECT COUNT(*) c FROM tasks WHERE project_id=?').get(projectT) as { c: number }).c;
    ok('T09176-04 重复批量复制幂等跳过，不重复建任务',
      batch2.status === 200 && b2.created === 0 && b2.skipped === 2 && countAfterSkip === 2,
      JSON.stringify({ b2, countAfterSkip }));

    await fetch(`${base}/req-entries/${id1}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '需求甲-更新', priority: '低' }) });
    const item1 = b1.items.find((x) => x.id === id1);
    db.prepare("UPDATE tasks SET status = 'done', verified = 1 WHERE id = ?").run(item1?.taskId);
    const batch3 = await postJson('/req-entries/batch-to-task', { ids: [id1], projectId: projectT, onDuplicate: 'overwrite' });
    const b3 = batch3.json as { overwritten: number; created: number };
    const updatedTask = db.prepare('SELECT * FROM tasks WHERE project_id=? AND id=?').get(projectT, item1?.taskId) as Record<string, unknown> | undefined;
    ok('T09176-05 overwrite 覆盖既有待办且重置完成/验证态、不修改来源需求',
      batch3.status === 201 && b3.overwritten === 1 && b3.created === 0
      && String(updatedTask?.title).includes('需求甲-更新') && updatedTask?.priority === 'low'
      && updatedTask?.status === 'todo' && Number(updatedTask?.verified) === 0
      && (db.prepare('SELECT title FROM req_entries WHERE id=?').get(id1) as { title: string }).title === '需求甲-更新',
      JSON.stringify({ b3, updatedTask }));
    const batch4 = await postJson('/req-entries/batch-to-task', { ids: ['not-exist-id', id2], projectId: projectT });
    const b4 = batch4.json as { failed: number; skipped: number; ok: boolean; failures: Array<{ id: string; error: string }> };
    ok('T09176-06 单项失败不影响其他成功项（部分失败返回 failures）',
      batch4.status === 200 && b4.failed === 1 && b4.skipped === 1 && b4.ok === false
      && b4.failures[0]?.id === 'not-exist-id',
      JSON.stringify(b4));
    const pageSrc = src('web/src/pages/ReqPage.tsx');
    const clientSrc = src('web/src/api/client.ts');
    ok('T09176-07 前端批量条/行勾选/结果栏与入口字段接线齐全',
      pageSrc.includes('data-t09176="batch-bar"') && pageSrc.includes('data-t09176="select-all-current"')
      && pageSrc.includes('data-t09176="batch-copy-btn"') && pageSrc.includes('data-t09176="batch-check"')
      && pageSrc.includes('data-t09176="batch-result"') && pageSrc.includes('操作失败，请重试')
      && clientSrc.includes('req_no?: string') && clientSrc.includes('plan_start_date?: string'));
    ok('T09176-08 后端批量路由与 req_entries 元数据列已落库',
      src('server/src/routes/index.ts').includes("api.post('/req-entries/batch-to-task'")
      && src('server/src/db/schema.ts').includes("ensureColumn('req_entries', 'req_no'"));
  // -------- 走查全量修复回归（批量复制部分） --------
    const emptyAuth = await postJson('/req-entries/batch-to-task', { ids: [id1], projectId: projectT }, { 'x-test-empty-auth': '1' });
    ok('R-BATCH-01 有权限上下文但无可识别权限字段时 fail-closed 403', emptyAuth.status === 403, JSON.stringify(emptyAuth));

    const dupA = await postJson('/req-entries', { categoryId: catId, title: '重号需求甲', reqNo: 'DUP-01' });
    const dupB = await postJson('/req-entries', { categoryId: catId, title: '重号需求乙', reqNo: 'DUP-01' });
    const dupIdA = String(dupA.json.id ?? ''); const dupIdB = String(dupB.json.id ?? '');
    const projectDup = createProject('T09176 重号项目');
    const dupBatch = await postJson('/req-entries/batch-to-task', { ids: [dupIdA, dupIdB], projectId: projectDup, onDuplicate: 'skip' });
    const dupRows = db.prepare('SELECT description FROM tasks WHERE project_id=? ORDER BY created_at').all(projectDup) as Array<{ description: string }>;
    ok('R-BATCH-02 同 req_no 不同需求按需求 id 幂等键区分，两条都创建',
      dupBatch.status === 201 && Number(dupBatch.json.created) === 2 && dupRows.length === 2
      && dupRows.some((t) => t.description.endsWith(`来源需求ID：${dupIdA}`))
      && dupRows.some((t) => t.description.endsWith(`来源需求ID：${dupIdB}`)),
      JSON.stringify({ dupBatch: dupBatch.json, rows: dupRows.map((t) => t.description.slice(-30)) }));

    const cArch = await postJson('/req-entries', { categoryId: catId, title: '归档需求', reqNo: 'ARCH-01' });
    const archId = String(cArch.json.id ?? '');
    const archRes = await fetch(`${base}/req-entries/${archId}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ archived: true }),
    });
    const archBatch = await postJson('/req-entries/batch-to-task', { ids: [archId], projectId: projectT });
    const archFail = (archBatch.json.failures as Array<{ error: string }> | undefined)?.[0]?.error ?? '';
    ok('R-BATCH-03 已归档需求不允许复制为待办',
      archRes.status === 200 && Number(archBatch.json.failed) === 1 && /已归档/.test(archFail),
      JSON.stringify({ archStatus: archRes.status, archBatch: archBatch.json }));

    const badCreate = await postJson('/req-entries', { categoryId: catId, title: '非法日期需求', planEndDate: '2026-02-30' });
    const badPatchRes = await fetch(`${base}/req-entries/${id2}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ planStartDate: '2026/12/01' }),
    });
    const badPatchJson = await badPatchRes.json() as { error?: string };
    ok('R-BATCH-04 需求元数据非法计划日期 POST/PATCH 均 400',
      badCreate.status === 400 && /计划结束日期/.test(String(badCreate.json.error ?? ''))
      && badPatchRes.status === 400 && /计划开始日期/.test(String(badPatchJson.error ?? '')),
      JSON.stringify({ badCreate, badPatchStatus: badPatchRes.status, badPatchJson }));

    const cLegacyBad = await postJson('/req-entries', { categoryId: catId, title: '历史脏日期需求', reqNo: 'LEGACY-DATE' });
    const legacyId = String(cLegacyBad.json.id ?? '');
    db.prepare("UPDATE req_entries SET plan_start_date = '2026-02-30' WHERE id = ?").run(legacyId);
    const legacyBatch = await postJson('/req-entries/batch-to-task', { ids: [legacyId], projectId: projectT });
    const legacyErr = (legacyBatch.json.failures as Array<{ error: string }> | undefined)?.[0]?.error ?? '';
    ok('R-BATCH-05 历史脏日期在复制前拦截并返回明确错误',
      Number(legacyBatch.json.failed) === 1 && /计划开始日期/.test(legacyErr) && /日期不存在/.test(legacyErr),
      JSON.stringify(legacyBatch.json));

    const { normalizeDueDateInput } = await import('../../server/src/util/taskDueDate.ts');
    ok('R-DATE-01 纯空白按清空处理且日历校验不受本地时区影响',
      normalizeDueDateInput('   ').value === null
      && normalizeDueDateInput('2024-02-29', '计划日期').value === '2024-02-29'
      && /日期不存在/.test(normalizeDueDateInput('2025-02-29', '计划日期').error ?? ''),
      JSON.stringify({ leap: normalizeDueDateInput('2024-02-29'), invalid: normalizeDueDateInput('2025-02-29') }));

    // 走查源码接线校验：确认状态指纹、MCP 兼容字段、多 PRD 追溯合并
    const pageSrcAfter = src('web/src/pages/ReqPage.tsx');
    const reviewMcpSrc = src('server/src/mcp/server.ts');
    const reviewPrdSrc = src('server/src/services/PlanService.ts');
    ok('R-UI-01 批量目标收件箱哨兵与隐藏勾选清理已接线',
      pageSrcAfter.includes("BATCH_INBOX = '__default__'") && pageSrcAfter.includes('visibleIdKey')
      && pageSrcAfter.includes('默认记事项目（收集箱）') && !pageSrcAfter.includes("batchProjectId || currentProject ? { projectId: batchProjectId || currentProject }"),
      'ReqPage 批量目标/勾选清理接线缺失');
    ok('R-MCP-01 MCP uncoveredReqNos 兼容 string[] 并新增结构化明细，确认参数说明含 confirmedBy',
      reviewMcpSrc.includes('uncoveredRequirementDetails') && reviewMcpSrc.includes('uncoveredReqNos: uncoveredNoList')
      && reviewMcpSrc.includes('uncoveredReqNos: importedUncoveredNos')
      && reviewMcpSrc.includes('必须同时传非空 confirmedBy'));
    ok('R-PRDSRC-01 多 PRD 文档合并追溯且追溯校验忽略设计来源角色',
      reviewPrdSrc.includes("prdDocsText.join('\\n\\n---\\n\\n')") && reviewPrdSrc.includes("d.docKind === 'prd'")
      && src('web/src/utils/prdQuality.ts').includes("if (s.role && s.role !== 'prd') continue;")
      && src('web/src/pages/PrdImportPanel.tsx').includes('confirmedGateKeyRef'));
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
} catch (e) {
  console.error('FATAL', e);
  failed.push(`FATAL: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  try { closeDb?.(); } catch { /* ignore */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
console.log(`\nSUMMARY pass=${passed.length} fail=${failed.length}`);
if (failed.length > 0) {
  for (const f of failed) console.log(`FAILED: ${f}`);
  process.exit(1);
}
process.exit(0);