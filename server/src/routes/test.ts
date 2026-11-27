import { Router } from 'express';
import { getDb } from '../db/connection';
import { notifyChange } from '../services/ChangeBus';
import {
  addManualNode,
  listTombstones,
  patchMapNode,
  type NodeEditAction,
} from '../services/TestMapService';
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
import { TEST_TYPES, normalizeEnum, type TestType } from '../domain/testEnums';

/**
 * T06470（十一期 M1.1）：测试菜单模块 REST。
 *
 * 统一约定：成功 `{ data }`，失败 `{ error, code }`；写接口后续统一带 CSRF 头校验。
 * 所有读写按 testType 隔离（默认 ui）；性能专用接口稍后单独挂载。
 */
export const testApi = Router();

const parseTestType = (raw: unknown, fallback: TestType = 'ui'): TestType =>
  normalizeEnum(raw, TEST_TYPES, fallback);

function fail(res: import('express').Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: message, code });
}

/** 发起地图分析（异步 job）。 */
testApi.post('/maps/analyze', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const projectId = String(body.projectId ?? '').trim();
  if (!projectId) return fail(res, 400, 'TEST_422_PROJECT_REQUIRED', '必须指定 projectId');
  const testType = parseTestType(body.testType);
  if (testType !== 'ui') {
    return fail(res, 409, 'TEST_409_NOT_IMPLEMENTED', '性能地图分析在 P1 开放，本期先交付 UI 地图（M1.1）');
  }
  try {
    const job = startAnalyze({ projectId, testType, createdBy: String(body.createdBy ?? 'local'), baseMapId: body.baseMapId ? String(body.baseMapId) : undefined });
    res.status(202).json({ data: job, streamUrl: `/api/test/maps/analyze/${job.jobId}/stream` });
  } catch (e) {
    fail(res, 400, 'TEST_422_ANALYZE_START', e instanceof Error ? e.message : String(e));
  }
});

/** 分析进度 SSE（结束帧后关闭连接）。 */
testApi.get('/maps/analyze/:jobId/stream', (req, res) => {
  const jobId = req.params.jobId;
  const job = getJob(jobId);
  if (!job) return fail(res, 404, 'TEST_404_JOB', `分析任务不存在或已过期：${jobId}`);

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
  const unsubscribe = subscribeJob(jobId, send);
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

/** 查询分析 job（SSE 断线后兜底）。 */
testApi.get('/maps/analyze/:jobId', (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job) return fail(res, 404, 'TEST_404_JOB', '分析任务不存在或已过期');
  res.json({ data: job });
});

/** 地图版本列表。 */
testApi.get('/maps', (req, res) => {
  const projectId = String(req.query.projectId ?? '').trim() || undefined;
  const testType = req.query.testType ? parseTestType(req.query.testType) : undefined;
  const status = String(req.query.status ?? '').trim() || undefined;
  const limit = Number(req.query.limit ?? 50) || 50;
  const maps = listMaps({ projectId, testType, status, limit });
  res.json({ data: maps });
});

/** 地图详情。 */
testApi.get('/maps/:id', (req, res) => {
  const map = getMap(req.params.id);
  if (!map) return fail(res, 404, 'TEST_404_MAP', '地图不存在');
  const nodes = getMapNodes(req.params.id, map.test_type as TestType);
  res.json({ data: { ...map, nodes } });
});

/** 节点树/图：tree 按 parent_id 组装，graph 附带边（能力图在 M1.3 交付）。 */
testApi.get('/maps/:id/nodes', (req, res) => {
  const map = getMap(req.params.id);
  if (!map) return fail(res, 404, 'TEST_404_MAP', '地图不存在');
  const view = String(req.query.view ?? 'tree') === 'graph' ? 'graph' : 'tree';
  const nodes = getMapNodes(req.params.id, map.test_type as TestType);
  const db = getDb();
  if (view === 'graph') {
    const edges = db.prepare('SELECT * FROM test_map_edges WHERE map_id = ? AND test_type = ?').all(req.params.id, map.test_type);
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
});

/** 重分析：显式基于当前版本继承 node_code（M1.4 扩展）。 */
testApi.post('/maps/:id/reanalyze', (req, res) => {
  const map = getMap(req.params.id);
  if (!map) return fail(res, 404, 'TEST_404_MAP', '地图不存在');
  if (!map.project_id) return fail(res, 409, 'TEST_409_MAP_SCOPE', '产品级地图不扫描工作空间，不能直接重分析');
  try {
    const job = startAnalyze({
      projectId: String(map.project_id),
      testType: map.test_type as TestType,
      createdBy: 'local',
      baseMapId: req.params.id,
    });
    notifyChange('projects');
    res.status(202).json({ data: job, streamUrl: `/api/test/maps/analyze/${job.jobId}/stream` });
  } catch (e) {
    fail(res, 400, 'TEST_422_ANALYZE_START', e instanceof Error ? e.message : String(e));
  }
});

/** 发布版本（事务；同范围已有 active 返回 409 TEST_409_MAP_ACTIVE_EXISTS）。 */
testApi.post('/maps/:id/publish', (req, res) => {
  try {
    const map = publishMap(req.params.id, String((req.body as Record<string, unknown>)?.actor ?? 'local'));
    notifyChange('projects');
    res.json({ data: map });
  } catch (e) {
    if (e instanceof TestMapError) {
      const status = e.code === 'TEST_404_MAP' ? 404 : e.code === 'TEST_409_MAP_ACTIVE_EXISTS' ? 409 : 422;
      return fail(res, status, e.code, e.message);
    }
    fail(res, 500, 'TEST_500_PUBLISH', e instanceof Error ? e.message : String(e));
  }
});

/** 版本差异。 */
testApi.get('/maps/:id/diff/:baseId', (req, res) => {
  try {
    res.json({ data: diffMaps(req.params.id, req.params.baseId) });
  } catch (e) {
    if (e instanceof TestMapError) return fail(res, e.code === 'TEST_404_MAP' ? 404 : 422, e.code, e.message);
    fail(res, 500, 'TEST_500_DIFF', e instanceof Error ? e.message : String(e));
  }
});

/** 节点人工校正（仅 draft；published/stale/archived → 409 TEST_409_MAP_IMMUTABLE）。 */
testApi.patch('/maps/:mapId/nodes/:nodeId', (req, res) => {
  try {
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
    res.json({ data: result });
  } catch (e) {
    if (e instanceof TestMapError) {
      const status = e.code.startsWith('TEST_404') ? 404 : e.code.startsWith('TEST_409') ? 409 : 422;
      return fail(res, status, e.code, e.message);
    }
    fail(res, 500, 'TEST_500_NODE_EDIT', e instanceof Error ? e.message : String(e));
  }
});

/** 人工新增节点（仅 draft）。 */
testApi.post('/maps/:mapId/nodes', (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const node = addManualNode(req.params.mapId, {
      level: body.level === undefined ? undefined : String(body.level),
      title: body.title === undefined ? undefined : String(body.title),
      parentId: body.parentId === undefined ? undefined : String(body.parentId),
      actor: body.actor === undefined ? undefined : String(body.actor),
    });
    notifyChange('projects');
    res.status(201).json({ data: node });
  } catch (e) {
    if (e instanceof TestMapError) {
      const status = e.code.startsWith('TEST_404') ? 404 : e.code.startsWith('TEST_409') ? 409 : 422;
      return fail(res, status, e.code, e.message);
    }
    fail(res, 500, 'TEST_500_NODE_ADD', e instanceof Error ? e.message : String(e));
  }
});

/** 墓碑列表（合并 / 废弃的 node_code）。 */
testApi.get('/maps/:mapId/tombstones', (req, res) => {
  try {
    res.json({ data: listTombstones(req.params.mapId) });
  } catch (e) {
    if (e instanceof TestMapError) return fail(res, 404, e.code, e.message);
    fail(res, 500, 'TEST_500_TOMBSTONE', e instanceof Error ? e.message : String(e));
  }
});

