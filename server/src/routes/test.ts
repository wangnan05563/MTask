import { Router } from 'express';
import { existsSync } from 'node:fs'; // T07153：证据文件先判存在再 sendFile，避免裸 ENOENT 冒到全局错误处理器
import { getDb } from '../db/connection';
import { notifyChange } from '../services/ChangeBus';
import {
  getTestContext,
  listReadyTestTasks,
  claimTestTask,
  reportTestRun,
  TestAgentError,
} from '../services/TestAgentService';
import { appendTestStep, attachTestEvidence, listTestRunTimeline, TestStepError } from '../services/TestStepService';
import { deletePerformanceBaseline, listPerformanceBaselines, TestMetricsError } from '../services/TestPerformanceMetricsService';
import { getTestStats } from '../services/TestStatsService';
import { ensureRegressionDraft, regressionDraftOfIssue, TestRegressionError } from '../services/TestRegressionService';
import {
  createRunReport, generateRunReport, retryRunReport, listRunReports, getRunReport, auditReportExport, exportRunReportBundle, TestReportError,
} from '../services/TestRunReportService';
import {
  buildPerformanceMap, publishPerformanceMap, validatePerformanceMap, validateScenarioConfig,
  createPerformanceScenario, publishPerformanceScenario, createTaskFromScenario, listPerformanceScenarios,
  getPerformanceScenario, updatePerformanceScenario, validatePerformanceScenario,
  TestPerformanceError, type ScenarioInput,
} from '../services/TestPerformanceService';
import {
  addManualNode,
  listTombstones,
  patchMapNode,
  writeTestAudit,
  type NodeEditAction,
} from '../services/TestMapService';
import { attachPerfHealthToNodes } from '../services/PerfNodeLinkService'; // T06656：性能地图节点「性能体检」数据源
import {
  getJob,
  getMap,
  getMapNodes,
  listMaps,
  publishMap,
  diffMaps,
  startAnalyze,
  subscribeJob,
  TestMapError,
  type AnalysisJobView,
} from '../services/TestMapAnalyzeService';
import {
  assertEntityTestType,
  emitTestChange,
  resolveTestType,
  scopeOfMap,
  TestProtocolError,
} from '../services/TestProtocolService';
import type { TestType } from '../domain/testEnums';
import { abortRun, finishRun, markRunPassed, redispatchRun, TestRunError, type TerminalRunStatus } from '../services/TestRunService';
import { createIssueFromRun, TestIssueError, updateIssueStatus, type IssueSeverity, type IssueStatus } from '../services/TestIssueService';
import {
  listBatches,
  purgeBatch,
  purgePreview,
  restoreBatch,
  statsForProject,
  TestArchiveError,
} from '../services/TestArchiveService';
import {
  batchUpdateDraftItems,
  confirmDraft,
  createDraft,
  getDraft,
  listDrafts,
  preflightDraft,
  TestDraftError,
  updateDraft,
  type BatchDraftItemsInput,
  type CreateDraftInput,
  type SplitGranularity,
} from '../services/TestDraftService';
import { listTaskTemplates, renderTaskTemplate, type TaskTemplateKey } from '../services/TestTaskTemplateService';
import { listProductScopes, resolveScope, setProductLabel } from '../services/TestScopeService';
import { getTaskMonitor, listRuns, listTestTasks, TestMonitorError } from '../services/TestMonitorService';
import { listTestNotifications } from '../services/TestNotificationService'; // T06486：测试通知按类型隔离
import { actorOf, can, listTestAudits, rbacEnabled, roleOf, TestPermissionError, writePermissionAudit, type TestAction } from '../services/TestPermissionService'; // T06487：RBAC 与审计
import { setSetting } from '../services/AppSettings';
import { assertTestTokenAccess, TestScopeError } from '../services/TestTokenService'; // T06488：test:read/write/admin
import { analyzeIncremental, getIncrementalFeedbackStats, TestIncrementalError } from '../services/TestIncrementalService'; // T06495：增量分析/误报统计
import { attachmentHeader, exportDraft, exportMap } from '../services/TestExportService'; // T06497：地图/草稿导出
import { budgetUsage, getTestBudget, TestBudgetError, updateTestBudget } from '../services/TestBudgetService'; // T06503：预算/熔断
import { buildWeeklyReport } from '../services/TestWeeklyReportService'; // T06504：质量周报
import {
  markProductMapStale,
  refreshProductMapFreshness,
  rollupProductMap,
  TestRollupError,
} from '../services/TestMapRollupService'; // T06854：产品地图 rollup 与 stale 联动

/**
 * T06470（十一期 M1.1）：测试菜单模块 REST。
 *
 * 统一约定：成功 `{ data }`，失败 `{ error, code }`；写接口带 CSRF 头校验（后续统一中间件）。
 * T06474（M1.5）类型契约：读接口 testType 缺省 ui；写接口显式必填；路径实体与请求类型不一致 →
 * TEST_404_TEST_TYPE_MISMATCH；列表 test_type 下推 SQL；变更事件带 testType/scope。
 */
export const testApi = Router();

function fail(res: import('express').Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: message, code });
}

function rawTestType(req: import('express').Request): unknown {
  const body = (req.body ?? {}) as Record<string, unknown>;
  return body.testType ?? req.query.testType;
}

function requestTestType(req: import('express').Request, required: boolean, fallback: TestType = 'ui'): TestType {
  return resolveTestType(rawTestType(req), { required, fallback });
}

function loadMapOfType(req: import('express').Request, mapId: string, required: boolean): { map: Record<string, unknown>; testType: TestType } {
  const map = getMap(mapId);
  if (!map) throw new TestMapError('TEST_404_MAP', `地图不存在：${mapId}`);
  const testType = requestTestType(req, required, 'ui');
  assertEntityTestType(map.test_type, testType, '地图');
  return { map, testType };
}

function handleError(res: import('express').Response, e: unknown, fallbackCode: string): void {
  if (e instanceof TestProtocolError) return fail(res, e.status, e.code, e.message);
  if (e instanceof TestRunError || e instanceof TestIssueError || e instanceof TestArchiveError) {
    return fail(res, e.status, e.code, e.message);
  }
  if (e instanceof TestDraftError) {
    res.status(e.status).json({ error: e.message, code: e.code, ...(e.details ? { details: e.details } : {}) });
    return;
  }
  if (e instanceof TestIncrementalError) {
    res.status(e.status).json({ error: e.message, code: e.code, ...(e.details ? { details: e.details } : {}) });
    return;
  }
  if (e instanceof TestMonitorError) return fail(res, e.status, e.code, e.message);
  if (e instanceof TestPermissionError) return fail(res, e.status, e.code, e.message);
  if (e instanceof TestScopeError) return fail(res, e.status, e.code, e.message);
  if (e instanceof TestRollupError) return fail(res, e.status, e.code, e.message);
  if (e instanceof TestAgentError) return fail(res, e.status, e.code, e.message);
  if (e instanceof TestBudgetError) {
    res.status(e.status).json({ error: e.message, code: e.code, ...(e.detail ? { details: e.detail } : {}) });
    return;
  }
  if (e instanceof TestStepError) return fail(res, e.status, e.code, e.message);
  if (e instanceof TestPerformanceError) {
    res.status(e.status).json({ error: e.message, code: e.code, details: e.details ?? [] });
    return;
  }
  if (e instanceof TestMetricsError) {
    res.status(e.status).json({ error: e.message, code: e.code, details: e.details ?? [] });
    return;
  }
  if (e instanceof TestReportError) return fail(res, e.status, e.code, e.message);
  if (e instanceof TestRegressionError) return fail(res, e.status, e.code, e.message);
  if (e instanceof TestMapError) {
    const status = e.code.startsWith('TEST_404') ? 404 : e.code.startsWith('TEST_409') ? 409 : 422;
    return fail(res, status, e.code, e.message);
  }
  fail(res, 500, fallbackCode, e instanceof Error ? e.message : String(e));
}

/** T06487：请求 → §4.10.1 动作映射；未识别动作不拦截（只读/未来端点保持开放）。 */
function testActionOf(method: string, path: string): TestAction | null {
  const m = method.toUpperCase();
  const p = path.replace(/\/+$/, '') || '/';
  if (m === 'GET') return 'view';
  if (p.startsWith('/budget')) return 'config.budget';
  if (p.startsWith('/maps/rollup')) return 'map.publish';
  if (p.startsWith('/maps/analyze')) return 'map.analyze';
  if (p.includes('/incremental')) return 'map.analyze';
  if (p.includes('/publish') || p.includes('/rollback')) return 'map.publish';
  if (m === 'DELETE' && p.startsWith('/maps')) return 'map.delete';
  if (p.includes('/nodes') || p.startsWith('/maps/')) return 'map.edit';
  if (p.includes('/confirm')) return 'draft.confirm';
  if (p.startsWith('/drafts')) return m === 'POST' ? 'draft.create' : 'draft.confirm';
  if (p.includes('/claim')) return 'run.claim';
  if (p.includes('/abort')) return 'run.abort';
  if (p.includes('/redispatch') || p.includes('/mark-passed')) return 'run.redispatch';
  if (p.includes('/issues')) return m === 'POST' ? 'issue.create' : 'issue.close';
  if (p.includes('/reports') && m === 'POST') return 'report.retry';
  if (p.includes('/baselines')) return 'config.scenario';
  if (p.includes('/purge')) return 'archive.purge';
  if (p.includes('/settings') || p.startsWith('/scopes/product-label')) return 'audit.change';
  return null;
}

/** T06488：API Token 的 test scopes 门禁（主令牌/本地无令牌放行；api_tokens 缺 test:* 直接 403 TEST_403_SCOPE）。 */
testApi.use((req, res, next) => {
  try {
    assertTestTokenAccess({ headers: req.headers as Record<string, unknown>, method: req.method, path: req.path });
    next();
  } catch (e) {
    return handleError(res, e, 'TEST_403_SCOPE');
  }
});

/** RBAC 中间件：rbacEnabled=0 时 owner 全允许；其它角色/Agent 仍按矩阵；越权 403 + 审计。 */
testApi.use((req, res, next) => {
  const action = testActionOf(req.method, req.path);
  if (!action) return next();
  const role = roleOf(req);
  if (can(role, action)) return next();
  const actor = actorOf(req);
  writePermissionAudit({
    role, actor: actor.id, actorType: actor.type, action,
    method: req.method, path: req.path, testType: 'ui', result: 'denied',
    projectId: String((req.body as { projectId?: string } | undefined)?.projectId ?? req.query.projectId ?? ''),
  });
  return fail(res, 403, 'TEST_403_FORBIDDEN', `角色 ${role} 无权执行 ${action}`);
});
testApi.post('/maps/analyze', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = String(body.projectId ?? '').trim();
    if (!projectId) return fail(res, 400, 'TEST_422_PROJECT_REQUIRED', '必须指定 projectId');
    const testType = requestTestType(req, true, 'ui');
    // T08714：UI 地图必须先定拆分范围——默认按 PRD 精准拆分；整工作空间全量拆分仅对绑定了产品标签的项目开放
    const scopeMode = String(body.scopeMode ?? '').trim();
    const prdId = String(body.prdId ?? '').trim();
    let scope: { mode: 'prd' | 'prd-points' | 'workspace'; prdId?: string } | undefined;
    if (testType === 'ui') {
      if (scopeMode === 'workspace') {
        const project = getDb().prepare('SELECT product_key FROM projects WHERE id = ?').get(projectId) as { product_key?: string | null } | undefined;
        if (!project) return fail(res, 404, 'TEST_404_PROJECT', `项目不存在：${projectId}`);
        if (!String(project.product_key ?? '').trim()) {
          return fail(res, 422, 'TEST_422_WORKSPACE_MODE_PRODUCT_ONLY', '非产品类项目必须选择 PRD 文档做精准拆分；整工作空间拆分仅对已绑定产品标签的项目开放');
        }
        scope = { mode: 'workspace' };
      } else {
        if (scopeMode && scopeMode !== 'prd' && scopeMode !== 'prd-points') {
          return fail(res, 422, 'TEST_422_SCOPE_MODE', `不支持的拆分模式：${scopeMode}`);
        }
        if (!prdId) return fail(res, 422, 'TEST_422_PRD_REQUIRED', '请选择该项目的 PRD 文档：按页面拆分走「PRD + 工作空间」，按功能点拆分只读 PRD');
        const doc = getDb().prepare('SELECT id FROM prd_docs WHERE id = ? AND project_id = ? AND archived = 0').get(prdId, projectId);
        if (!doc) return fail(res, 422, 'TEST_422_PRD_NOT_FOUND', 'PRD 文档不存在、已归档或不属于当前项目');
        // T08887：scopeMode=prd-points 走功能点级拆分（不新增页面的后端需求）
        scope = { mode: scopeMode === 'prd-points' ? 'prd-points' : 'prd', prdId };
      }
    }
    // T06493 已完成性能地图发现与 buildPerformanceMap；这里不再按 M1.1 的旧边界拦截 performance。
    const job = startAnalyze({
      projectId,
      testType,
      createdBy: String(body.createdBy ?? 'local'),
      baseMapId: body.baseMapId ? String(body.baseMapId) : undefined,
      scope,
    });
    // 性能分析在 buildPerformanceMap 完成前 mapId 为空，完成后再由轮询/详情读取；空 id 不广播，避免前端拿到无效深链。
    if (job.mapId) emitTestChange('maps', testType, { kind: 'map', id: job.mapId }, { dimension: 'project', projectId });
    res.status(202).json({ data: job, streamUrl: `/api/test/maps/analyze/${job.jobId}/stream` });
  } catch (e) {
    handleError(res, e, 'TEST_500_ANALYZE_START');
  }
});

/** 分析进度 SSE（结束帧后关闭连接）。读接口：testType 缺省 ui，与 job 类型不一致 404。 */
testApi.get('/maps/analyze/:jobId/stream', (req, res) => {
  try {
    const job = getJob(req.params.jobId);
    if (!job) return fail(res, 404, 'TEST_404_JOB', `分析任务不存在或已过期：${req.params.jobId}`);
    assertEntityTestType(job.testType, requestTestType(req, false, 'ui'), '分析任务');

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (view: AnalysisJobView) => {
      res.write(`data: ${JSON.stringify(view)}\n\n`);
      if (view.status !== 'running') {
        res.write('event: done\ndata: {}\n\n');
        res.end();
      }
    };
    send(job);
    if (job.status !== 'running') return;
    const unsubscribe = subscribeJob(job.jobId, send);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  } catch (e) {
    handleError(res, e, 'TEST_500_JOB_STREAM');
  }
});

/** 查询分析 job（SSE 断线后兜底）。 */
testApi.get('/maps/analyze/:jobId', (req, res) => {
  try {
    const job = getJob(req.params.jobId);
    if (!job) return fail(res, 404, 'TEST_404_JOB', '分析任务不存在或已过期');
    assertEntityTestType(job.testType, requestTestType(req, false, 'ui'), '分析任务');
    res.json({ data: job });
  } catch (e) {
    handleError(res, e, 'TEST_500_JOB');
  }
});

/** 地图版本列表：test_type 下推 SQL，缺省只返回 ui；T06854 支持产品维度 productKey。 */
testApi.get('/maps', (req, res) => {
  try {
    const projectId = String(req.query.projectId ?? '').trim() || undefined;
    const productKey = String(req.query.productKey ?? '').trim() || undefined;
    const mapScope = String(req.query.mapScope ?? '').trim() || undefined;
    const testType = requestTestType(req, false, 'ui');
    const status = String(req.query.status ?? '').trim() || undefined;
    const limit = Number(req.query.limit ?? 50) || 50;
    res.json({ data: listMaps({ projectId, productKey, mapScope, testType, status, limit, includeHidden: String(req.query.includeHidden ?? '') === '1' }) });
  } catch (e) {
    handleError(res, e, 'TEST_500_MAP_LIST');
  }
});

/** 地图详情（跨类型 404）；产品地图读取前做惰性 stale 校验（AC-37）。 */
testApi.get('/maps/:id', (req, res) => {
  try {
    refreshProductMapFreshness(req.params.id);
    const { map, testType } = loadMapOfType(req, req.params.id, false);
    const nodes = getMapNodes(req.params.id, testType);
    const projectId = typeof map.project_id === 'string' && map.project_id ? map.project_id : null;
    const decorated = testType === 'performance' ? attachPerfHealthToNodes(projectId, nodes) : nodes;
    res.json({ data: { ...map, nodes: decorated } });
  } catch (e) {
    handleError(res, e, 'TEST_500_MAP_DETAIL');
  }
});

/** 节点树/图：tree 按 parent_id 组装，graph 附带边。 */
testApi.get('/maps/:id/nodes', (req, res) => {
  try {
    const { map, testType } = loadMapOfType(req, req.params.id, false);
    const view = String(req.query.view ?? 'tree') === 'graph' ? 'graph' : 'tree';
    const rawNodes = getMapNodes(req.params.id, testType);
    const projectId = typeof map.project_id === 'string' && map.project_id ? map.project_id : null;
    const nodes = testType === 'performance' ? attachPerfHealthToNodes(projectId, rawNodes) : rawNodes;
    if (view === 'graph') {
      const edges = getDb()
        .prepare('SELECT * FROM test_map_edges WHERE map_id = ? AND test_type = ?')
        .all(req.params.id, map.test_type);
      return res.json({ data: { nodes, edges } });
    }
    const byId = new Map<string, Record<string, unknown> & { children: unknown[] }>(
      nodes.map((n) => [String(n.id), { ...n, children: [] as unknown[] }]),
    );
    const roots: unknown[] = [];
    for (const node of byId.values()) {
      const parentId = node.parent_id ? String(node.parent_id) : '';
      const parent = parentId ? byId.get(parentId) : undefined;
      if (parent) (parent.children as unknown[]).push(node);
      else roots.push(node);
    }
    res.json({ data: { nodes, tree: roots } });
  } catch (e) {
    handleError(res, e, 'TEST_500_MAP_NODES');
  }
});

/** 重分析：显式基于当前版本继承 node_code（M1.4）。写接口：testType 必填且与地图一致。 */
testApi.post('/maps/:id/reanalyze', (req, res) => {
  try {
    const { map, testType } = loadMapOfType(req, req.params.id, true);
    if (!map.project_id) return fail(res, 409, 'TEST_409_MAP_SCOPE', '产品级地图不扫描工作空间，不能直接重分析');
    // T08714：重分析沿用该版本记录的拆分口径；旧版本没记录时按项目是否绑定产品标签兜底，
    // 非产品类项目拒绝隐式全站扫描，要求回到「AI 分析 UI 地图」重新选 PRD。
    let scope: { mode: 'prd' | 'prd-points' | 'workspace'; prdId?: string } | undefined;
    if (testType === 'ui') {
      const source = (() => { try { return JSON.parse(String(map.source_json ?? '{}')) as { prd?: { mode?: string; prdId?: string } }; } catch { return {}; } })();
      const prd = source.prd;
      if (prd?.mode === 'prd' || prd?.mode === 'prd-points') {
        const prdId = String(prd.prdId ?? '').trim();
        if (!prdId) {
          return fail(res, 422, 'TEST_422_PRD_REQUIRED', '该版本记录的 PRD 拆分口径不完整：请点「AI 分析 UI 地图」重新选择 PRD 文档');
        }
        scope = { mode: prd.mode, prdId };
      } else if (prd?.mode === 'workspace') {
        scope = { mode: 'workspace' };
      } else if (prd?.mode) {
        return fail(res, 422, 'TEST_422_SCOPE_INVALID', `该版本记录的拆分口径不受支持：${prd.mode}`);
      } else {
        const project = getDb().prepare('SELECT product_key FROM projects WHERE id = ?').get(String(map.project_id)) as { product_key?: string | null } | undefined;
        if (!String(project?.product_key ?? '').trim()) {
          return fail(res, 422, 'TEST_422_PRD_REQUIRED', '该版本没有记录拆分口径，且项目未绑定产品标签：请点「AI 分析 UI 地图」重新选择 PRD 文档');
        }
        scope = { mode: 'workspace' };
      }
    }
    const job = startAnalyze({
      projectId: String(map.project_id),
      testType,
      createdBy: 'local',
      baseMapId: req.params.id,
      scope,
    });
    notifyChange('projects');
    emitTestChange('maps', testType, { kind: 'map', id: job.mapId }, scopeOfMap(map));
    res.status(202).json({ data: job, streamUrl: `/api/test/maps/analyze/${job.jobId}/stream` });
  } catch (e) {
    handleError(res, e, 'TEST_500_REANALYZE');
  }
});

/** 发布版本（事务；同范围已有 active 返回 409 TEST_409_MAP_ACTIVE_EXISTS）。写接口：testType 必填。 */
testApi.post('/maps/:id/publish', (req, res) => {
  try {
    const { map, testType } = loadMapOfType(req, req.params.id, true);
    const published = publishMap(req.params.id, String((req.body as Record<string, unknown>)?.actor ?? 'local'));
    // T06854（AC-37）：项目地图发布新版本 → 同产品 active 产品地图转 stale，等待重建
    if (String(map.map_scope) === 'project' && map.project_id) {
      markProductMapStale(String(map.project_id), testType);
    }
    notifyChange('projects');
    emitTestChange('maps', testType, { kind: 'map', id: req.params.id }, scopeOfMap(map));
    res.json({ data: published });
  } catch (e) {
    handleError(res, e, 'TEST_500_PUBLISH');
  }
});

/**
 * T06854（P1 / PRD §4.11.2、AC-37）：产品地图 rollup 发布。
 * 输入是同 product_key 下活跃项目的 active 项目地图，按 node_code 合并并立即发布；
 * 不扫描代码，重建期间旧 active 版本仍可读（发布事务内才归档）。
 */
testApi.post('/maps/rollup', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const productKey = String(body.productKey ?? '').trim();
    if (!productKey) return fail(res, 400, 'TEST_422_PRODUCT_REQUIRED', '必须指定 productKey');
    const testType = requestTestType(req, true, 'ui');
    // T06855 P2：draft=true 只生成草稿版本，供人工校正后再走 /maps/:id/publish
    const publish = body.draft !== true;
    const result = rollupProductMap({ productKey, testType, actor: actorOf(req).id, publish });
    notifyChange('projects');
    res.status(201).json({ data: result });
  } catch (e) {
    handleError(res, e, 'TEST_500_ROLLUP');
  }
});

/** 版本差异：两个版本必须同类型。 */
testApi.get('/maps/:id/diff/:baseId', (req, res) => {
  try {
    const { testType } = loadMapOfType(req, req.params.id, false);
    const base = getMap(req.params.baseId);
    if (!base) throw new TestMapError('TEST_404_MAP', `基线地图不存在：${req.params.baseId}`);
    assertEntityTestType(base.test_type, testType, '基线地图');
    res.json({ data: diffMaps(req.params.id, req.params.baseId) });
  } catch (e) {
    handleError(res, e, 'TEST_500_DIFF');
  }
});

/** 节点人工校正（仅 draft；published/stale/archived → 409 TEST_409_MAP_IMMUTABLE）。写接口：testType 必填。 */
testApi.patch('/maps/:mapId/nodes/:nodeId', (req, res) => {
  try {
    const { map, testType } = loadMapOfType(req, req.params.mapId, true);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = patchMapNode(req.params.mapId, req.params.nodeId, {
      action: String(body.action ?? '') as NodeEditAction,
      title: body.title === undefined ? undefined : String(body.title),
      description: body.description === undefined ? undefined : String(body.description),
      targetCode: body.targetCode === undefined ? undefined : String(body.targetCode),
      titles: Array.isArray(body.titles) ? body.titles.map((t) => String(t)) : undefined,
      actor: body.actor === undefined ? undefined : String(body.actor),
    });
    notifyChange('projects');
    emitTestChange('maps', testType, { kind: 'map', id: req.params.mapId }, scopeOfMap(map));
    res.json({ data: result });
  } catch (e) {
    handleError(res, e, 'TEST_500_NODE_EDIT');
  }
});

/** 人工新增节点（仅 draft）。写接口：testType 必填。 */
testApi.post('/maps/:mapId/nodes', (req, res) => {
  try {
    const { map, testType } = loadMapOfType(req, req.params.mapId, true);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const node = addManualNode(req.params.mapId, {
      level: body.level === undefined ? undefined : String(body.level),
      title: body.title === undefined ? undefined : String(body.title),
      parentId: body.parentId === undefined ? undefined : String(body.parentId),
      actor: body.actor === undefined ? undefined : String(body.actor),
    });
    notifyChange('projects');
    emitTestChange('maps', testType, { kind: 'map', id: req.params.mapId }, scopeOfMap(map));
    res.status(201).json({ data: node });
  } catch (e) {
    handleError(res, e, 'TEST_500_NODE_ADD');
  }
});

/** 墓碑列表（合并 / 废弃的 node_code）。读接口：testType 缺省 ui。 */
testApi.get('/maps/:mapId/tombstones', (req, res) => {
  try {
    loadMapOfType(req, req.params.mapId, false);
    res.json({ data: listTombstones(req.params.mapId) });
  } catch (e) {
    handleError(res, e, 'TEST_500_TOMBSTONE');
  }
});

/* ------------------------------------------------------------------ *
 * T06476（M1.6）：拆分粒度与草稿生成
 * ------------------------------------------------------------------ */

/** 生成草稿：基于 active 已发布地图，按 menu/page/function 粒度各节点 1 条。写接口：testType 必填。 */
testApi.post('/drafts', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const mapId = String(body.mapId ?? '').trim();
    if (!mapId) return fail(res, 400, 'TEST_422_MAP_REQUIRED', '必须指定 mapId');
    const result = createDraft({
      mapId,
      testType,
      granularity: String(body.granularity ?? '') as SplitGranularity,
      coverageMode: String(body.coverageMode ?? 'full') === 'incremental' ? 'incremental' : 'full',
      incremental: body.incremental && typeof body.incremental === 'object' ? (body.incremental as CreateDraftInput['incremental']) : undefined,
      name: body.name === undefined ? undefined : String(body.name),
      targetProjectId: body.targetProjectId === undefined ? undefined : String(body.targetProjectId),
      createdBy: body.createdBy === undefined ? undefined : String(body.createdBy),
    });
    emitTestChange('drafts', testType, { kind: 'draft', id: String(result.draft.id) }, { dimension: 'project' });
    res.status(201).json({ data: result });
  } catch (e) {
    handleError(res, e, 'TEST_500_DRAFT_CREATE');
  }
});

/** T06495（M4.1）：增量影响面分析——基线地图 + git 变更/路由变更 → 节点/推荐全量或增量/理由。 */
testApi.post('/maps/:id/incremental/analyze', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = analyzeIncremental({
      mapId: req.params.id,
      testType,
      baseMapId: body.baseMapId === undefined ? undefined : String(body.baseMapId),
      baseCommit: body.baseCommit === undefined ? undefined : String(body.baseCommit),
      headCommit: body.headCommit === undefined ? undefined : String(body.headCommit),
      changedFiles: Array.isArray(body.changedFiles) ? body.changedFiles.map((x) => String(x)) : undefined,
      changedRoutes: Array.isArray(body.changedRoutes) ? body.changedRoutes.map((x) => String(x)) : undefined,
      changedFileRatio: body.changedFileRatio === undefined ? undefined : Number(body.changedFileRatio),
      navChangedRatio: body.navChangedRatio === undefined ? undefined : Number(body.navChangedRatio),
    });
    res.json({ data: result });
  } catch (e) {
    handleError(res, e, 'TEST_500_INCREMENTAL_ANALYZE');
  }
});

/** T06495/AC-22：增量草稿驳回原因统计（误报率看板口径）。 */
testApi.get('/incremental/stats', (req, res) => {
  try {
    const testType = requestTestType(req, false, 'ui');
    const projectId = req.query.projectId === undefined ? undefined : String(req.query.projectId);
    res.json({ data: getIncrementalFeedbackStats(testType, projectId) });
  } catch (e) {
    handleError(res, e, 'TEST_500_INCREMENTAL_STATS');
  }
});

/** T06497/FR-MAP-08/AC-33：地图导出（md/json/csv），内容直读 DB，写 map.export 审计。 */
testApi.get('/maps/:id/export', (req, res) => {
  try {
    const testType = requestTestType(req, false, 'ui');
    const actor = actorOf(req);
    const result = exportMap(req.params.id, testType, String(req.query.format ?? 'json'), actor.id);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', attachmentHeader(result.filename));
    res.send(result.content);
  } catch (e) {
    handleError(res, e, 'TEST_500_MAP_EXPORT');
  }
});

/** T06497/AC-33：草稿导出（默认 csv；兼容 md/json），写 draft.export 审计。 */
testApi.get('/drafts/:id/export', (req, res) => {
  try {
    const testType = requestTestType(req, false, 'ui');
    const actor = actorOf(req);
    const result = exportDraft(req.params.id, testType, String(req.query.format ?? 'csv'), actor.id);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', attachmentHeader(result.filename));
    res.send(result.content);
  } catch (e) {
    handleError(res, e, 'TEST_500_DRAFT_EXPORT');
  }
});
testApi.get('/scopes', (req, res) => {
  try {
    const testType = requestTestType(req, false, 'ui');
    res.json({ data: { products: listProductScopes(testType) } });
  } catch (e) {
    handleError(res, e, 'TEST_500_SCOPES');
  }
});

/** T06855（R-09）：产品显示名映射——只改展示 label，不改作用域键 product_key。 */
testApi.post('/scopes/product-label', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const productKey = String(body.productKey ?? '').trim();
    const label = String(body.label ?? '');
    const next = setProductLabel(productKey, label);
    writeTestAudit('ui', 'scopes.product_label', 'product', productKey, { label: next }, actorOf(req).id, 'user');
    res.json({ data: { productKey, label: next } });
  } catch (e) {
    handleError(res, e, 'TEST_500_PRODUCT_LABEL');
  }
});

/** 解析当前业务作用域（项目/产品/聚合态 + 可写性 + 原因）。 */
testApi.get('/scopes/resolve', (req, res) => {
  try {
    res.json({
      data: resolveScope({
        dimension: String(req.query.dimension ?? ''),
        projectId: String(req.query.projectId ?? ''),
        productKey: String(req.query.productKey ?? ''),
        testType: String(req.query.testType ?? ''),
      }),
    });
  } catch (e) {
    handleError(res, e, 'TEST_500_SCOPE_RESOLVE');
  }
});

/** T06478（M1.8）：任务模板目录——三级粒度 + 性能场景，返回变量清单供前端预览/校验。 */
testApi.get('/task-templates', (_req, res) => {
  res.json({ data: listTaskTemplates() });
});

/** 模板渲染预览：给定 key + vars，返回渲染后的 Markdown（未知变量保留占位）。 */
testApi.post('/task-templates/:key/render', (req, res) => {
  try {
    const key = String(req.params.key ?? '') as TaskTemplateKey;
    const vars = (req.body?.vars ?? {}) as Record<string, unknown>;
    res.json({ data: { key, markdown: renderTaskTemplate(key, vars) } });
  } catch (e) {
    fail(res, 422, 'TEST_422_TEMPLATE_KEY', e instanceof Error ? e.message : String(e));
  }
});

/** 草稿列表（test_type 下推 SQL，缺省 ui）。 */
testApi.get('/drafts', (req, res) => {
  try {
    const testType = requestTestType(req, false, 'ui');
    res.json({
      data: listDrafts({
        testType,
        mapId: String(req.query.mapId ?? '').trim() || undefined,
        projectId: String(req.query.projectId ?? '').trim() || undefined,
        productKey: String(req.query.productKey ?? '').trim() || undefined,
        status: String(req.query.status ?? '').trim() || undefined,
        limit: Number(req.query.limit ?? 50) || 50,
        includeHidden: String(req.query.includeHidden ?? '') === '1',
      }),
    });
  } catch (e) {
    handleError(res, e, 'TEST_500_DRAFT_LIST');
  }
});

/** 草稿详情 + 条目（跨类型 404）。 */
testApi.get('/drafts/:id', (req, res) => {
  try {
    res.json({ data: getDraft(req.params.id, requestTestType(req, false, 'ui')) });
  } catch (e) {
    handleError(res, e, 'TEST_500_DRAFT_DETAIL');
  }
});

/** 草稿审查：勾选/编辑/驳回（驳回必填原因）；仅 draft/reviewing。写接口：testType 必填。 */
testApi.patch('/drafts/:id', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const items = Array.isArray(body.items)
      ? (body.items as Array<Record<string, unknown>>).map((it) => ({
          itemId: String(it.itemId ?? ''),
          selected: it.selected === undefined ? undefined : Boolean(it.selected),
          title: it.title === undefined ? undefined : String(it.title),
          description: it.description === undefined ? undefined : String(it.description),
          priority: it.priority === undefined ? undefined : String(it.priority),
          rejectReason: it.rejectReason === undefined ? undefined : String(it.rejectReason),
          rejectCode: it.rejectCode === undefined ? undefined : String(it.rejectCode) as '误报' | '已覆盖' | '优先级低' | '其他',
          rejected: it.rejected === undefined ? undefined : Boolean(it.rejected),
        }))
      : undefined;
    const result = updateDraft(req.params.id, testType, {
      status: body.status === undefined ? undefined : (String(body.status) as 'reviewing' | 'draft' | 'discarded'),
      items,
    });
    res.json({ data: result });
  } catch (e) {
    handleError(res, e, 'TEST_500_DRAFT_UPDATE');
  }
});

/** T06969（PRD §6.5）：单条草稿编辑兼容入口（内部复用 updateDraft）。 */
testApi.patch('/drafts/:id/items/:itemId', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = updateDraft(req.params.id, testType, {
      items: [{
        itemId: req.params.itemId,
        selected: body.selected === undefined ? undefined : Boolean(body.selected),
        title: body.title === undefined ? undefined : String(body.title),
        description: body.description === undefined ? undefined : String(body.description),
        priority: body.priority === undefined ? undefined : String(body.priority),
        rejectReason: body.rejectReason === undefined ? undefined : String(body.rejectReason),
        rejectCode: body.rejectCode === undefined ? undefined : String(body.rejectCode) as '误报' | '已覆盖' | '优先级低' | '其他',
        rejected: body.rejected === undefined ? undefined : Boolean(body.rejected),
      }],
    });
    res.json({ data: result });
  } catch (e) { handleError(res, e, 'TEST_500_DRAFT_ITEM_UPDATE'); }
});

/** T06969：放弃草稿（写接口：testType 必填）。 */
testApi.post('/drafts/:id/discard', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    res.json({ data: updateDraft(req.params.id, testType, { status: 'discarded' }) });
  } catch (e) { handleError(res, e, 'TEST_500_DRAFT_DISCARD'); }
});

/** T06507/FR-SPLIT-10：确认前预检（目标项目、权限/产品归属、地图版本、同名/占用、节点归属）。只读。 */
testApi.get('/drafts/:id/preflight', (req, res) => {
  try {
    const testType = requestTestType(req, false, 'ui');
    res.json({ data: preflightDraft(req.params.id, testType) });
  } catch (e) {
    handleError(res, e, 'TEST_500_DRAFT_PREFLIGHT');
  }
});

/** T06507/FR-SPLIT-07：草稿条目批量操作（优先级/目标项目/删除/勾选）。写接口：testType 必填。 */
testApi.post('/drafts/:id/items/batch', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const action = String(body.action ?? '') as BatchDraftItemsInput['action'];
    const result = batchUpdateDraftItems(req.params.id, testType, {
      action,
      itemIds: Array.isArray(body.itemIds) ? body.itemIds.map(String) : undefined,
      priority: body.priority === undefined ? undefined : String(body.priority),
      targetProjectId: body.targetProjectId === undefined ? undefined : String(body.targetProjectId),
    }, String(actorOf(req).id ?? 'local'));
    emitTestChange('drafts', testType, { kind: 'draft', id: req.params.id }, { dimension: 'project' });
    res.json({ data: result });
  } catch (e) {
    handleError(res, e, 'TEST_500_DRAFT_BATCH');
  }
});

/** 确认草稿：事务内建任务 + 标签 + test_task_meta + dedupe 占用；幂等重放返回首次结果。写接口：testType 必填。 */
testApi.post('/drafts/:id/confirm', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = confirmDraft(req.params.id, testType, String(body.actor ?? 'local'), {
      acknowledgeWarnings: body.acknowledgeWarnings === true,
    });
    notifyChange('tasks');
    res.json({ data: result });
  } catch (e) {
    handleError(res, e, 'TEST_500_DRAFT_CONFIRM');
  }
});

/* ------------------------------------------------------------------ *
 * T06483（M2.4）：运行列表与任务专属监控
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * T06960（FR-MON-02）：测试任务中心列表/详情/手动触发
 * ------------------------------------------------------------------ */

/** 测试任务列表：test_task_meta + 任务，按 testType/项目/产品/状态过滤。 */
testApi.get('/tasks', (req, res) => {
  try {
    const testType = requestTestType(req, false, 'ui');
    res.json({
      data: listTestTasks({
        testType: testType as TestType,
        projectId: String(req.query.projectId ?? '').trim() || undefined,
        productKey: String(req.query.productKey ?? '').trim() || undefined,
        status: String(req.query.status ?? '').trim() || undefined,
        limit: Number(req.query.limit ?? 100) || 100,
      }),
    });
  } catch (e) {
    handleError(res, e, 'TEST_500_TASK_LIST');
  }
});

/** 单个测试任务详情：复用任务监控聚合（任务/地图路径/运行/KPI/缺陷）。 */
testApi.get('/tasks/:taskNo', (req, res) => {
  try {
    res.json({ data: getTaskMonitor(req.params.taskNo, String(req.query.testType ?? '') || undefined) });
  } catch (e) {
    handleError(res, e, 'TEST_500_TASK_DETAIL');
  }
});

/** 手动触发测试运行：复用 Agent claim 通道（原子创建 run，任务置 running）。 */
testApi.post('/tasks/:taskNo/runs', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui') as TestType;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = claimTestTask({
      taskNo: req.params.taskNo,
      testType,
      platform: String(body.platform ?? 'manual-ui'),
      sessionId: String(body.sessionId ?? `ui-${Date.now()}`),
      leaseMinutes: body.leaseMinutes === undefined ? undefined : Number(body.leaseMinutes),
    });
    notifyChange('tasks');
    res.json({ data: result });
  } catch (e) {
    handleError(res, e, 'TEST_500_TASK_RUN_CREATE');
  }
});

/** T06963（PRD §6.5）：运行详情别名——timeline 已含 run 头、步骤与证据。 */
testApi.get('/runs/:runId', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    res.json({ data: listTestRunTimeline(req.params.runId, testType) });
  } catch (e) { handleError(res, e, 'TEST_500_RUN_DETAIL'); }
});

/** T06963：步骤分页别名（timeline.steps 为当前全量步骤，后续可加 limit/offset）。 */
testApi.get('/runs/:runId/steps', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const view = listTestRunTimeline(req.params.runId, testType) as { steps?: unknown[] };
    res.json({ data: view.steps ?? [] });
  } catch (e) { handleError(res, e, 'TEST_500_RUN_STEPS'); }
});

/** T06963：性能指标（仅 performance；UI 运行 404）。 */
testApi.get('/runs/:runId/metrics', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    if (testType !== 'performance') return fail(res, 404, 'TEST_404_TEST_TYPE_MISMATCH', '仅性能运行有指标');
    const row = getDb().prepare('SELECT p50_ms,p95_ms,p99_ms,throughput_rps,error_rate,requests,failed_requests,resource_json,metrics_at,metrics_incomplete,baseline_run_id,regression_status FROM test_runs WHERE id=? AND test_type=?').get(req.params.runId, testType) as Record<string, unknown> | undefined;
    if (!row) return fail(res, 404, 'TEST_404_RUN', '运行不存在');
    res.json({ data: row });
  } catch (e) { handleError(res, e, 'TEST_500_RUN_METRICS'); }
});

/** T06963：运行报告汇总（含生成状态），无报告时返回空列表。 */
testApi.get('/runs/:runId/report', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const reports = listRunReports(req.params.runId, testType);
    res.json({ data: { reports, latest: reports[0] ?? null } });
  } catch (e) { handleError(res, e, 'TEST_500_RUN_REPORT'); }
});

/** T06963：报告失败重试别名（body.reportId 缺省取该 run 最新 failed 报告）。 */
testApi.post('/runs/:runId/report/retry', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const body = (req.body ?? {}) as Record<string, unknown>;
    let reportId = String(body.reportId ?? '').trim();
    if (!reportId) {
      const latest = getDb().prepare("SELECT id FROM test_run_reports WHERE run_id=? AND test_type=? AND status='failed' ORDER BY created_at DESC LIMIT 1").get(req.params.runId, testType) as { id?: string } | undefined;
      reportId = String(latest?.id ?? '');
    }
    if (!reportId) return fail(res, 404, 'TEST_404_REPORT', '没有可重试的失败报告');
    res.json({ data: retryRunReport(reportId, testType) });
  } catch (e) { handleError(res, e, 'TEST_500_RUN_REPORT_RETRY'); }
});

/** T06963：报告导出别名（与 /runs/:runId/reports/export 同源）。 */
testApi.get('/runs/:runId/report/export', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const actor = actorOf(req);
    const out = exportRunReportBundle(req.params.runId, testType, String(req.query.format ?? 'html'), actor.id, actor.type);
    res.type(out.mime);
    res.setHeader('Content-Disposition', attachmentHeader(out.fileName));
    res.send(out.content);
  } catch (e) { handleError(res, e, 'TEST_500_RUN_REPORT_EXPORT'); }
});

/** 运行列表：按项目/平台/状态/任务编号筛选，默认隐藏历史沉淀/归档项目的运行。 */
testApi.get('/runs', (req, res) => {
  try {
    res.json({
      data: listRuns({
        testType: String(req.query.testType ?? '') || undefined,
        projectId: String(req.query.projectId ?? '').trim() || undefined,
        productKey: String(req.query.productKey ?? '').trim() || undefined,
        platform: String(req.query.platform ?? '').trim() || undefined,
        status: String(req.query.status ?? '').trim() || undefined,
        taskNo: String(req.query.taskNo ?? '').trim() || undefined,
        limit: Number(req.query.limit ?? 100) || 100,
        includeHidden: String(req.query.includeHidden ?? '') === '1',
      }),
    });
  } catch (e) {
    handleError(res, e, 'TEST_500_RUN_LIST');
  }
});

/** 任务专属监控页聚合：任务头 + 地图节点路径 + 全部 run + 最新进度 + KPI + 缺陷 + 回归。 */
/** T06501/AC-23：看板 KPI 单源聚合（覆盖率/通过率/FPR/Flaky/趋势/Top 失败/成本 + 性能扩展）。 */
testApi.get('/overview', (req, res) => {
  try {
    res.json({
      data: getTestStats({
        testType: String(req.query.testType ?? '').trim() || undefined,
        dimension: String(req.query.dimension ?? '').trim() || undefined,
        projectId: String(req.query.projectId ?? '').trim() || undefined,
        productKey: String(req.query.productKey ?? '').trim() || undefined,
        windowDays: Number(req.query.windowDays ?? 7),
        trendDays: Number(req.query.trendDays ?? 14),
      }),
    });
  } catch (e) { handleError(res, e, 'TEST_500_OVERVIEW'); }
});

/** T06504/FR-CLOSE-05：按自然周聚合质量周报，导出 md/json/pdf。 */
testApi.get('/weekly-report', async (req, res) => {
  try {
    const actor = actorOf(req);
    const report = await buildWeeklyReport({
      projectId: String(req.query.projectId ?? '').trim() || undefined,
      productKey: String(req.query.productKey ?? '').trim() || undefined,
      dimension: String(req.query.dimension ?? '').trim() || undefined,
      testType: String(req.query.testType ?? '').trim() || 'ui',
      weekStart: String(req.query.weekStart ?? '').trim() || undefined,
      format: String(req.query.format ?? 'md').trim(),
      generatedBy: actor.id,
    });
    res.setHeader('Content-Type', report.contentType);
    res.setHeader('Content-Disposition', attachmentHeader(report.filename));
    res.send(report.content);
  } catch (e) { handleError(res, e, 'TEST_500_WEEKLY_REPORT'); }
});

testApi.get('/tasks/:taskNo/monitor', (req, res) => {
  try {
    res.json({ data: getTaskMonitor(req.params.taskNo, String(req.query.testType ?? '') || undefined) });
  } catch (e) {
    handleError(res, e, 'TEST_500_TASK_MONITOR');
  }
});

/** T06486：测试通知列表——testType 严格隔离，另一类型通知不可见。 */
testApi.get('/notifications', (req, res) => {
  try {
    const testType = requestTestType(req, false, 'ui');
    res.json({
      data: listTestNotifications({
        testType,
        projectId: String(req.query.projectId ?? '').trim() || undefined,
        status: String(req.query.status ?? '').trim() || undefined,
        limit: Number(req.query.limit ?? 50) || 50,
      }),
    });
  } catch (e) {
    handleError(res, e, 'TEST_500_NOTIFICATIONS');
  }
});

/** T06487：审计列表（按任务/操作者/动作/时间筛选；只读，无修改接口）。 */
testApi.get('/audits', (req, res) => {
  try {
    res.json({
      data: listTestAudits({
        testType: String(req.query.testType ?? '') === 'performance' ? 'performance' : req.query.testType ? 'ui' : undefined,
        taskId: String(req.query.taskId ?? '').trim() || undefined,
        actor: String(req.query.actor ?? '').trim() || undefined,
        action: String(req.query.action ?? '').trim() || undefined,
        result: String(req.query.result ?? '').trim() || undefined,
        from: String(req.query.from ?? '').trim() || undefined,
        to: String(req.query.to ?? '').trim() || undefined,
        limit: Number(req.query.limit ?? 100) || 100,
      }),
    });
  } catch (e) {
    handleError(res, e, 'TEST_500_AUDITS');
  }
});

/** T06503：分析与执行预算/熔断（FR-PERM-03）。配置修改仅 config.budget；GET 返回配置+当前用量。 */
testApi.get('/budget', (req, res) => {
  try {
    const projectId = String(req.query.projectId ?? '').trim();
    const testType = req.query.testType === 'performance' ? 'performance' : 'ui';
    const usage = projectId ? budgetUsage(projectId, testType) : { config: getTestBudget() };
    res.json({ data: usage });
  } catch (e) {
    handleError(res, e, 'TEST_500_BUDGET');
  }
});

testApi.put('/budget', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const actor = actorOf(req);
    res.json({ data: updateTestBudget(body, actor.id) });
  } catch (e) {
    handleError(res, e, 'TEST_500_BUDGET');
  }
});

/** T06487：RBAC 开关（默认 0；变更动作本身强制审计）。 */
testApi.get('/settings/rbac', (_req, res) => {
  res.json({ data: { enabled: rbacEnabled() } });
});

testApi.put('/settings/rbac', (req, res) => {
  try {
    const role = roleOf(req);
    if (!can(role, 'audit.change')) return fail(res, 403, 'TEST_403_FORBIDDEN', `角色 ${role} 无权修改 RBAC`);
    const enabled = Boolean((req.body as { enabled?: unknown } | undefined)?.enabled);
    setSetting('test.rbacEnabled', enabled ? '1' : '0');
    const actor = actorOf(req);
    writePermissionAudit({ role, actor: actor.id, actorType: actor.type, action: 'audit.change', method: req.method, path: req.path, testType: 'ui', result: 'ok' });
    res.json({ data: { enabled } });
  } catch (e) {
    handleError(res, e, 'TEST_500_RBAC_SETTING');
  }
});

/* ------------------------------------------------------------------ *
 * T06475（M1.5 续1）：运行收口 / 缺陷联动 / 测试资产归档
 * ------------------------------------------------------------------ */

/** 运行收口（幂等）：写终态 + 统计 + 节点健康度。写接口：testType 必填。 */
testApi.post('/runs/:runId/finish', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const counts = (body.counts ?? {}) as Record<string, unknown>;
    const result = finishRun(req.params.runId, {
      testType,
      status: String(body.status ?? '') as TerminalRunStatus,
      durationMs: body.durationMs === undefined ? undefined : Number(body.durationMs),
      summary: body.summary === undefined ? undefined : String(body.summary),
      qualityScore: body.qualityScore === undefined ? undefined : Number(body.qualityScore),
      counts: {
        totalCases: counts.totalCases === undefined ? undefined : Number(counts.totalCases),
        passed: counts.passed === undefined ? undefined : Number(counts.passed),
        failed: counts.failed === undefined ? undefined : Number(counts.failed),
        blocked: counts.blocked === undefined ? undefined : Number(counts.blocked),
        skipped: counts.skipped === undefined ? undefined : Number(counts.skipped),
        assertionsTotal: counts.assertionsTotal === undefined ? undefined : Number(counts.assertionsTotal),
        assertionsPassed: counts.assertionsPassed === undefined ? undefined : Number(counts.assertionsPassed),
        assertionsFailed: counts.assertionsFailed === undefined ? undefined : Number(counts.assertionsFailed),
      },
      metrics: body.metrics && typeof body.metrics === 'object' ? body.metrics as Record<string, unknown> : undefined,
      metricsIncomplete: body.metricsIncomplete === true,
    });
    res.json({ data: result });
  } catch (e) {
    handleError(res, e, 'TEST_500_RUN_FINISH');
  }
});

/** T06494：显式中止（仅此产生 aborted；会话失联不改终态）。 */
testApi.post('/runs/:runId/abort', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json({ data: abortRun(req.params.runId, testType, String(body.reason ?? '用户中止')) });
  } catch (e) { handleError(res, e, 'TEST_500_RUN_ABORT'); }
});

/** T06498/FR-MON-07：重派——终止当前非终态 run，任务回 ready 等待重新 claim。 */
testApi.post('/runs/:runId/redispatch', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json({ data: redispatchRun(req.params.runId, testType, String(body.reason ?? '人工重派')) });
  } catch (e) { handleError(res, e, 'TEST_500_RUN_REDISPATCH'); }
});

/** T06498/FR-MON-07：人工标记通过（必须给原因），覆盖 failed/aborted 并重算质量门。 */
testApi.post('/runs/:runId/mark-passed', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const actor = actorOf(req);
    res.json({ data: markRunPassed(req.params.runId, testType, String(body.reason ?? ''), actor.id) });
  } catch (e) { handleError(res, e, 'TEST_500_RUN_MARK_PASSED'); }
});

/** 失败运行转缺陷（同一 run+step 幂等；createTask=true 建缺陷任务）。写接口：testType 必填。 */
testApi.post('/runs/:runId/issues', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = createIssueFromRun(req.params.runId, {
      testType,
      stepSeq: body.stepSeq === undefined ? undefined : Number(body.stepSeq),
      title: String(body.title ?? ''),
      severity: (body.severity === undefined ? 'P2' : String(body.severity)) as IssueSeverity,
      detail: body.detail === undefined ? undefined : String(body.detail),
      createTask: body.createTask === undefined ? true : Boolean(body.createTask),
      actor: body.actor === undefined ? undefined : String(body.actor),
    });
    res.status(result.created ? 201 : 200).json({ data: result });
  } catch (e) {
    handleError(res, e, 'TEST_500_ISSUE_CREATE');
  }
});

/** T06969（PRD §6.5）：缺陷列表（按类型/项目/状态/运行过滤）。 */
testApi.get('/issues', (req, res) => {
  try {
    const testType = requestTestType(req, false, 'ui');
    const where: string[] = ['i.test_type = ?'];
    const args: unknown[] = [testType];
    if (req.query.runId) { where.push('i.run_id = ?'); args.push(String(req.query.runId)); }
    if (req.query.status) { where.push('i.status = ?'); args.push(String(req.query.status)); }
    if (req.query.projectId) { where.push('r.project_id = ?'); args.push(String(req.query.projectId)); }
    const rows = getDb().prepare(
      `SELECT i.*, t.task_no, t.title AS task_title, p.name AS project_name
       FROM test_issues i
       LEFT JOIN test_runs r ON r.id = i.run_id
       LEFT JOIN tasks t ON t.id = i.task_id
       LEFT JOIN projects p ON p.id = r.project_id
       WHERE ${where.join(' AND ')} ORDER BY i.created_at DESC LIMIT ?`,
    ).all(...args, Math.min(Math.max(Number(req.query.limit ?? 100), 1), 300));
    res.json({ data: rows });
  } catch (e) { handleError(res, e, 'TEST_500_ISSUE_LIST'); }
});

/** T06969：证据元信息（文件流走 /evidence/:id/file）。 */
testApi.get('/evidence/:id', (req, res) => {
  try {
    const row = getDb().prepare('SELECT id,run_id,step_id,kind,path,url,mime,caption,created_at FROM test_evidence WHERE id=?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!row) return fail(res, 404, 'TEST_404_EVIDENCE', '证据不存在');
    res.json({ data: row });
  } catch (e) { handleError(res, e, 'TEST_500_EVIDENCE'); }
});

/** T06969：按 runId 导出报告（PRD /test/export/report 兼容入口）。 */
testApi.get('/export/report', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const runId = String(req.query.runId ?? '').trim();
    if (!runId) return fail(res, 422, 'TEST_422_RUN_ID', '缺少 runId');
    const actor = actorOf(req);
    const out = exportRunReportBundle(runId, testType, String(req.query.format ?? 'html'), actor.id, actor.type);
    res.type(out.mime);
    res.setHeader('Content-Disposition', attachmentHeader(out.fileName));
    res.send(out.content);
  } catch (e) { handleError(res, e, 'TEST_500_EXPORT_REPORT'); }
});

/** 缺陷状态流转；verified 必须绑定 passed 回归 run，失败回归回退 open。写接口：testType 必填。 */
testApi.patch('/issues/:issueId', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const issue = updateIssueStatus(req.params.issueId, {
      testType,
      status: String(body.status ?? '') as IssueStatus,
      regressionRunId: body.regressionRunId === undefined ? undefined : String(body.regressionRunId),
    });
    res.json({ data: issue });
  } catch (e) {
    handleError(res, e, 'TEST_500_ISSUE_UPDATE');
  }
});

/** T06502/FR-CLOSE-03：缺陷 fixed 后自动回归草稿的查询/补建（幂等）。 */
testApi.get('/issues/:issueId/regression-draft', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    res.json({ data: regressionDraftOfIssue(req.params.issueId, testType) });
  } catch (e) { handleError(res, e, 'TEST_500_REGRESSION_DRAFT_GET'); }
});

testApi.post('/issues/:issueId/regression-draft', (req, res) => {
  try {
    const testType = requestTestType(req, true, 'ui');
    res.status(200).json({ data: ensureRegressionDraft(req.params.issueId, testType, actorOf(req).id, 'manual') });
  } catch (e) { handleError(res, e, 'TEST_500_REGRESSION_DRAFT'); }
});

/** T06481：项目测试资产统计（历史卡片/purge 预览同源；按类型拆分）。 */
testApi.get('/project-assets/:projectId', (req, res) => {
  try {
    res.json({ data: statsForProject(req.params.projectId) });
  } catch (e) {
    handleError(res, e, 'TEST_500_PROJECT_ASSETS');
  }
});

/** 测试资产归档批次列表（默认 snapshotted/archived；purged 仅审计筛选）。 */
testApi.get('/archive-batches', (req, res) => {
  try {
    const testType = req.query.testType === undefined ? undefined : requestTestType(req, false, 'ui');
    res.json({
      data: listBatches({
        state: String(req.query.state ?? '').trim() || undefined,
        testType,
        productKey: String(req.query.productKey ?? '').trim() || undefined,
        includePurged: String(req.query.includePurged ?? '') === '1' || String(req.query.state ?? '') === 'purged',
        limit: Number(req.query.limit ?? 50) || 50,
      }),
    });
  } catch (e) {
    handleError(res, e, 'TEST_500_ARCHIVE_LIST');
  }
});

/** T06489：CLI 薄通道（与 MCP mtask_test_* 同源服务层）。 */
testApi.get('/agent/ready', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const tasks = listReadyTestTasks({
      testType,
      projectId: String(req.query.projectId ?? '').trim() || undefined,
      granularity: String(req.query.granularity ?? '').trim() || undefined,
      limit: Number(req.query.limit ?? 50) || 50,
      platform: String(req.query.platform ?? '').trim() || undefined,
    });
    res.json({ data: { testType, tasks } });
  } catch (e) { handleError(res, e, 'TEST_500_AGENT_READY'); }
});

testApi.get('/agent/context', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const data = getTestContext({
      taskNo: String(req.query.taskNo ?? '').trim() || undefined,
      taskId: String(req.query.taskId ?? '').trim() || undefined,
      testType,
      includeHistory: String(req.query.includeHistory ?? '') !== '0',
    });
    res.json({ data });
  } catch (e) { handleError(res, e, 'TEST_500_AGENT_CONTEXT'); }
});

testApi.post('/agent/claim', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const testType = resolveTestType(body.testType, { required: true, fallback: 'ui' });
    res.json({
      data: claimTestTask({
        taskNo: String(body.taskNo ?? ''),
        testType,
        platform: String(body.platform ?? ''),
        sessionId: String(body.sessionId ?? ''),
        leaseMinutes: body.leaseMinutes === undefined ? undefined : Number(body.leaseMinutes),
      }),
    });
  } catch (e) { handleError(res, e, 'TEST_500_AGENT_CLAIM'); }
});

/** T06491：证据文件直出（仅库内登记且入库时已校验路径；文件缺失 404）。 */
testApi.get('/evidence/:id/file', (req, res) => {
  try {
    const ev = getDb().prepare('SELECT path,mime FROM test_evidence WHERE id=?').get(req.params.id) as { path?: string; mime?: string } | undefined;
    if (!ev?.path) { fail(res, 404, 'TEST_404_EVIDENCE_FILE', '证据文件不存在或为外链'); return; }
    // T07153：先判在不在再 sendFile——证据文件可能在临时目录被回收，直接 sendFile 的快路径会把
    // 裸 ENOENT 抛到全局错误处理器；这里提前返回可读 404，且响应体不带本机绝对路径。
    if (!existsSync(ev.path)) {
      console.warn(`[mtask] evidence file missing: id=${req.params.id} path=${ev.path}`);
      fail(res, 404, 'TEST_404_EVIDENCE_FILE', '证据文件已被清理或不可访问，请让执行 Agent 重新回写');
      return;
    }
    // T07153-security：HTML/SVG 等主动内容不能在同源下 inline 渲染，否则证据文件可读取
    // localStorage 中的访问令牌；仅图片/视频/JSON 允许内联，其余强制附件下载。
    const mime = ev.mime || 'application/octet-stream';
    const baseMime = mime.split(';', 1)[0].trim().toLowerCase();
    res.type(mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!/^(image\/(png|jpeg|webp)|video\/mp4|application\/json)$/.test(baseMime)) {
      res.setHeader('Content-Disposition', 'attachment');
    }
    res.sendFile(ev.path, (err) => {
      if (!err) return;
      if (res.headersSent) { res.destroy(); return; }
      console.warn(`[mtask] evidence sendFile failed: id=${req.params.id} err=${(err as NodeJS.ErrnoException).code ?? err.message}`);
      fail(res, 404, 'TEST_404_EVIDENCE_FILE', '证据文件读取失败，请让执行 Agent 重新回写');
    });
  } catch (e) { handleError(res, e, 'TEST_500_EVIDENCE_FILE'); }
});

/** T06491：运行详情（run 头 + 步骤时间线 + 证据），供详情页/监控轮询。 */
testApi.get('/runs/:runId/timeline', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    res.json({ data: listTestRunTimeline(req.params.runId, testType) });
  } catch (e) { handleError(res, e, 'TEST_500_RUN_TIMELINE'); }
});

/** T06494：性能报告列表/创建/重试/查看/导出。 */
testApi.get('/runs/:runId/reports', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    res.json({ data: listRunReports(req.params.runId, testType) });
  } catch (e) { handleError(res, e, 'TEST_500_REPORT_LIST'); }
});

testApi.post('/runs/:runId/reports', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const format = String(body.format ?? 'html').toLowerCase();
    const created = createRunReport(req.params.runId, testType, format);
    if (!created.alreadyExists) setTimeout(() => { try { generateRunReport(String(created.report.id)); } catch { /* 失败已落库 */ } }, 20);
    res.status(created.alreadyExists ? 200 : 202).json({ data: created });
  } catch (e) { handleError(res, e, 'TEST_500_REPORT_CREATE'); }
});

testApi.post('/reports/:id/retry', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    res.json({ data: retryRunReport(req.params.id, testType) });
  } catch (e) { handleError(res, e, 'TEST_500_REPORT_RETRY'); }
});

/** T06505/P2/AC-48：按 run + html/json/csv 一键导出（缺失自动生成，失败提示重试，写导出审计）。 */
testApi.get('/runs/:runId/reports/export', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const actor = actorOf(req);
    const out = exportRunReportBundle(req.params.runId, testType, String(req.query.format ?? 'html'), actor.id, actor.type);
    res.type(out.mime);
    res.setHeader('Content-Disposition', attachmentHeader(out.fileName));
    res.send(out.content);
  } catch (e) { handleError(res, e, 'TEST_500_REPORT_EXPORT'); }
});

testApi.get('/reports/:id', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const row = getDb().prepare('SELECT * FROM test_run_reports WHERE id=?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!row) return fail(res, 404, 'TEST_404_REPORT', '报告不存在');
    if (String(row.test_type) !== testType) return fail(res, 404, 'TEST_404_TEST_TYPE_MISMATCH', '报告类型不匹配');
    res.json({ data: row });
  } catch (e) { handleError(res, e, 'TEST_500_REPORT_GET'); }
});

testApi.get('/reports/:id/content', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const out = getRunReport(req.params.id, testType);
    res.type(out.mime);
    res.setHeader('Content-Disposition', `inline; filename="${out.fileName}"`);
    res.send(out.content);
  } catch (e) { handleError(res, e, 'TEST_500_REPORT_VIEW'); }
});

testApi.get('/reports/:id/download', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    const out = getRunReport(req.params.id, testType);
    const actor = actorOf(req);
    auditReportExport(req.params.id, testType, actor.id, actor.type);
    res.type(out.mime);
    res.setHeader('Content-Disposition', attachmentHeader(out.fileName));
    res.send(out.content);
  } catch (e) { handleError(res, e, 'TEST_500_REPORT_DOWNLOAD'); }
});

testApi.get('/agent/runs/:runId/timeline', (req, res) => {
  try {
    const testType = requestTestType(req, true);
    res.json({ data: listTestRunTimeline(req.params.runId, testType) });
  } catch (e) { handleError(res, e, 'TEST_500_AGENT_TIMELINE'); }
});

testApi.post('/agent/steps', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const testType = resolveTestType(body.testType, { required: true, fallback: 'ui' });
    res.json({
      data: appendTestStep({
        runId: String(body.runId ?? ''), testType, seq: Number(body.seq ?? 0), kind: String(body.kind ?? ''),
        status: String(body.status ?? 'pending'), title: String(body.title ?? ''),
        expected: body.expected === undefined ? undefined : String(body.expected),
        actual: body.actual === undefined ? undefined : String(body.actual),
        durationMs: body.durationMs === undefined ? undefined : Number(body.durationMs),
        screenshotPath: body.screenshotPath === undefined ? undefined : String(body.screenshotPath),
      }),
    });
  } catch (e) { handleError(res, e, 'TEST_500_AGENT_STEP'); }
});

testApi.post('/agent/evidence', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const testType = resolveTestType(body.testType, { required: true, fallback: 'ui' });
    res.json({
      data: attachTestEvidence({
        runId: String(body.runId ?? ''), testType,
        stepSeq: body.stepSeq === undefined ? undefined : Number(body.stepSeq),
        kind: String(body.kind ?? ''), path: body.path === undefined ? undefined : String(body.path),
        url: body.url === undefined ? undefined : String(body.url),
        caption: body.caption === undefined ? undefined : String(body.caption),
      }),
    });
  } catch (e) { handleError(res, e, 'TEST_500_AGENT_EVIDENCE'); }
});

testApi.post('/agent/finish', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const testType = resolveTestType(body.testType, { required: true, fallback: 'ui' });
    res.json({
      data: finishRun(String(body.runId ?? ''), {
        testType, status: String(body.status ?? '') as TerminalRunStatus,
        counts: body.counts as Record<string, number> | undefined,
        metrics: body.metrics as Record<string, unknown> | undefined,
        optimizeRounds: body.optimizeRounds === undefined ? undefined : Number(body.optimizeRounds),
        durationMs: body.durationMs === undefined ? undefined : Number(body.durationMs),
        summary: body.summary === undefined ? undefined : String(body.summary),
        qualityScore: body.qualityScore === undefined ? undefined : Number(body.qualityScore),
        metricsIncomplete: body.metricsIncomplete === true,
      }),
    });
  } catch (e) { handleError(res, e, 'TEST_500_AGENT_FINISH'); }
});

testApi.post('/agent/report', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const testType = resolveTestType(body.testType, { required: true, fallback: 'ui' });
    res.json({
      data: reportTestRun({
        runId: String(body.runId ?? ''),
        testType,
        status: String(body.status ?? 'running'),
        phase: body.phase === undefined ? undefined : String(body.phase),
        pct: body.pct === undefined ? undefined : Number(body.pct),
        counts: body.counts as Record<string, number> | undefined,
        metrics: body.metrics as Record<string, unknown> | undefined,
        model: body.model === undefined ? undefined : String(body.model),
        tokens: body.tokens === undefined ? undefined : Number(body.tokens),
        cost: body.cost === undefined ? undefined : Number(body.cost),
        summary: body.summary === undefined ? undefined : String(body.summary),
      }),
    });
  } catch (e) { handleError(res, e, 'TEST_500_AGENT_REPORT'); }
});

/** T06493：性能地图生成/校验/发布。 */
testApi.post('/performance/maps', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const built = buildPerformanceMap({
      projectId: String(body.projectId ?? ''),
      productKey: body.productKey === undefined ? undefined : String(body.productKey),
      createdBy: body.createdBy === undefined ? 'local' : String(body.createdBy),
      nodes: (body.nodes ?? []) as Parameters<typeof buildPerformanceMap>[0]['nodes'],
    });
    const published = body.publish === true && built.errors.length === 0 ? publishPerformanceMap(built.mapId, 'local') : null;
    res.status(201).json({ data: { ...built, published } });
  } catch (e) { handleError(res, e, 'TEST_500_PERF_MAP_CREATE'); }
});

testApi.get('/performance/maps/:id/validate', (req, res) => {
  try {
    const errors = validatePerformanceMap(req.params.id);
    res.json({ data: { ok: errors.length === 0, errors } });
  } catch (e) { handleError(res, e, 'TEST_500_PERF_MAP_VALIDATE'); }
});

testApi.post('/performance/maps/:id/publish', (req, res) => {
  try {
    res.json({ data: publishPerformanceMap(req.params.id, 'local') });
  } catch (e) { handleError(res, e, 'TEST_500_PERF_MAP_PUBLISH'); }
});

/** T06493：性能场景校验/创建/发布/任务生成。 */
testApi.post('/performance/scenarios/validate', (req, res) => {
  try {
    const v = validateScenarioConfig((req.body ?? {}) as ScenarioInput);
    res.json({ data: { ok: v.ok, errors: v.errors, fingerprint: v.fingerprint } });
  } catch (e) { handleError(res, e, 'TEST_500_SCENARIO_VALIDATE'); }
});

testApi.get('/performance/scenarios', (req, res) => {
  try {
    res.json({
      data: listPerformanceScenarios({
        projectId: String(req.query.projectId ?? '').trim() || undefined,
        mapId: String(req.query.mapId ?? '').trim() || undefined,
        status: String(req.query.status ?? '').trim() || undefined,
      }),
    });
  } catch (e) { handleError(res, e, 'TEST_500_SCENARIO_LIST'); }
});

/** T06499/AC-47：性能基线列表（可按 scenarioId/mapId/environment/fingerprint 过滤）。 */
testApi.get('/performance/baselines', (req, res) => {
  try {
    res.json({
      data: listPerformanceBaselines({
        scenarioId: String(req.query.scenarioId ?? '').trim() || undefined,
        mapId: String(req.query.mapId ?? '').trim() || undefined,
        environment: String(req.query.environment ?? '').trim() || undefined,
        fingerprint: String(req.query.fingerprint ?? '').trim() || undefined,
      }),
    });
  } catch (e) { handleError(res, e, 'TEST_500_BASELINE_LIST'); }
});

/** T06499/AC-47：删除基线（后续同场景/环境/指纹运行回到 no_baseline，只显示绝对指标）。 */
testApi.delete('/performance/baselines/:scenarioId', (req, res) => {
  try {
    const actor = actorOf(req);
    res.json({
      data: deletePerformanceBaseline(
        req.params.scenarioId,
        String(req.query.environment ?? ''),
        String(req.query.fingerprint ?? ''),
        actor.id,
      ),
    });
  } catch (e) { handleError(res, e, 'TEST_500_BASELINE_DELETE'); }
});

testApi.post('/performance/scenarios', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = createPerformanceScenario({
      ...(body as unknown as ScenarioInput),
      createTask: body.createTask === true,
      createdBy: body.createdBy === undefined ? 'local' : String(body.createdBy),
    });
    res.status(result.alreadyExists ? 200 : 201).json({ data: result });
  } catch (e) { handleError(res, e, 'TEST_500_SCENARIO_CREATE'); }
});

testApi.post('/performance/scenarios/:id/publish', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const scenario = publishPerformanceScenario(req.params.id);
    const taskNo = body.createTask === true ? createTaskFromScenario(req.params.id) : null;
    res.json({ data: { scenario, taskNo } });
  } catch (e) { handleError(res, e, 'TEST_500_SCENARIO_PUBLISH'); }
});

testApi.post('/performance/scenarios/:id/create-task', (req, res) => {
  try {
    res.status(201).json({ data: { taskNo: createTaskFromScenario(req.params.id) } });
  } catch (e) { handleError(res, e, 'TEST_500_SCENARIO_TASK'); }
});

/** T06964（PRD §6.5）：场景详情/编辑/校验/从场景发起 run。 */
testApi.get('/performance/scenarios/:id', (req, res) => {
  try {
    res.json({ data: getPerformanceScenario(req.params.id) });
  } catch (e) { handleError(res, e, 'TEST_500_SCENARIO_DETAIL'); }
});

testApi.patch('/performance/scenarios/:id', (req, res) => {
  try {
    res.json({ data: updatePerformanceScenario(req.params.id, (req.body ?? {}) as Partial<ScenarioInput>) });
  } catch (e) { handleError(res, e, 'TEST_500_SCENARIO_UPDATE'); }
});

testApi.post('/performance/scenarios/:id/validate', (req, res) => {
  try {
    const v = validatePerformanceScenario(req.params.id);
    res.json({ data: { ok: v.ok, errors: v.errors, fingerprint: v.fingerprint } });
  } catch (e) { handleError(res, e, 'TEST_500_SCENARIO_VALIDATE_ONE'); }
});

testApi.post('/performance/scenarios/:id/runs', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const taskNo = createTaskFromScenario(req.params.id);
    const run = claimTestTask({
      taskNo,
      testType: 'performance',
      platform: String(body.platform ?? 'manual-ui'),
      sessionId: String(body.sessionId ?? `ui-${Date.now()}`),
      leaseMinutes: body.leaseMinutes === undefined ? undefined : Number(body.leaseMinutes),
    });
    notifyChange('tasks');
    res.status(201).json({ data: { ...run, taskNo } });
  } catch (e) { handleError(res, e, 'TEST_500_SCENARIO_RUN'); }
});

testApi.get('/archive-batches/:id/preview', (req, res) => {
  try {
    res.json({ data: purgePreview(req.params.id) });
  } catch (e) {
    handleError(res, e, 'TEST_500_ARCHIVE_PREVIEW');
  }
});

/** T06962（PRD §6.5）：彻底删除影响预览别名。 */
testApi.get('/archive-batches/:id/purge-impact', (req, res) => {
  try {
    res.json({ data: purgePreview(req.params.id) });
  } catch (e) { handleError(res, e, 'TEST_500_ARCHIVE_PURGE_IMPACT'); }
});

/** T06962：批次级恢复（快照/归档两种状态），恢复后测试资产保持只读不重跑。 */
testApi.post('/archive-batches/:id/restore', (req, res) => {
  try {
    const actor = actorOf(req).id;
    res.json({ data: restoreBatch(req.params.id, actor) });
  } catch (e) { handleError(res, e, 'TEST_500_ARCHIVE_RESTORE'); }
});

/** 彻底删除测试资产（仅 snapshotted/archived；幂等；不触碰任务/计划/PRD/需求/手工用例）。 */
testApi.delete('/archive-batches/:id', (req, res) => {
  try {
    requestTestType(req, false, 'ui');
    res.json({ data: purgeBatch(req.params.id, String((req.body as Record<string, unknown>)?.actor ?? 'archive')) });
  } catch (e) {
    handleError(res, e, 'TEST_500_ARCHIVE_PURGE');
  }
});
