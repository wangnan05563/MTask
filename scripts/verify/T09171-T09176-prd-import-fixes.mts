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

  // ---------------- T09176 需求菜单批量复制待办 ----------------
  const expressMod = await import('express');
  const express = expressMod.default;
  const { api } = await import('../../server/src/routes/index.ts');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers['x-test-no-perm']) (req as unknown as { auth: Record<string, unknown> }).auth = { canCreateTask: false };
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
    const b1 = batch1.json as { created: number; skipped: number; failed: number; projectName: string; items: Array<{ taskId: string }> };
    const taskRows = db.prepare('SELECT * FROM tasks WHERE project_id=? ORDER BY created_at').all(projectT) as Array<Record<string, unknown>>;
    const t1 = taskRows.find((t) => String(t.description).includes('来源需求：ACME-01'));
    const t2 = taskRows.find((t) => String(t.description).includes('来源需求：REQ-'));
    ok('T09176-03 批量复制创建待办并映射优先级/日期/负责人/来源标注',
      batch1.status === 201 && b1.created === 2 && b1.failed === 0 && b1.projectName === 'T09176 批量项目'
      && t1?.priority === 'urgent' && t1?.start_date === '2026-12-20' && t1?.due_date === '2026-12-25'
      && t1?.assignee === '张三' && String(t1?.title).includes('需求甲') && Boolean(t1?.created_by)
      && t2?.priority === 'normal' && String(t2?.description).includes('来源需求：REQ-'),
      JSON.stringify({ b1, taskRows: taskRows.map((t) => ({ title: t.title, priority: t.priority, start: t.start_date, due: t.due_date, assignee: t.assignee, desc: String(t.description).slice(-40) })) }).slice(0, 900));

    const batch2 = await postJson('/req-entries/batch-to-task', { ids: [id1, id2], projectId: projectT });
    const b2 = batch2.json as { created: number; skipped: number };
    const countAfterSkip = (db.prepare('SELECT COUNT(*) c FROM tasks WHERE project_id=?').get(projectT) as { c: number }).c;
    ok('T09176-04 重复批量复制幂等跳过，不重复建任务',
      batch2.status === 200 && b2.created === 0 && b2.skipped === 2 && countAfterSkip === 2,
      JSON.stringify({ b2, countAfterSkip }));

    await fetch(`${base}/req-entries/${id1}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '需求甲-更新', priority: '低' }) });
    const batch3 = await postJson('/req-entries/batch-to-task', { ids: [id1], projectId: projectT, onDuplicate: 'overwrite' });
    const b3 = batch3.json as { overwritten: number; created: number };
    const updatedTask = db.prepare('SELECT * FROM tasks WHERE project_id=? AND id=?').get(projectT, b1.items[0]?.taskId) as Record<string, unknown> | undefined;
    ok('T09176-05 overwrite 覆盖既有待办且不修改来源需求',
      batch3.status === 201 && b3.overwritten === 1 && b3.created === 0
      && String(updatedTask?.title).includes('需求甲-更新') && updatedTask?.priority === 'low'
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
  } finally {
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