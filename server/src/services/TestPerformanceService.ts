/**
 * T06493（十一期 M3.6 / PRD §4.14.2-4.14.3、FR-PERF-01/02、AC-44/45）：
 * 性能地图（service/api/transaction）与场景配置校验。
 *
 * 口径：
 *  - 性能地图复用 test_maps 版本/active 唯一约束；发布前强校验层级、method/path、证据；
 *  - 场景字段逐项校验，失败统一 TEST_422_SCENARIO_CONFIG 并带 field/code/message；
 *  - 场景发布后才可生成性能任务；claim 前二次校验配置与指纹。
 */
import { createHash, randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import { nextTaskNo } from './TaskService';
import { emitTestChange } from './TestProtocolService';
import { publishMap, getMapNodes } from './TestMapAnalyzeService';

export class TestPerformanceError extends Error {
  code: string;
  status: number;
  details?: Array<{ field: string; code: string; message: string }>;
  constructor(code: string, status: number, message: string, details?: Array<{ field: string; code: string; message: string }>) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestPerformanceError';
    this.details = details;
  }
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const LOAD_MODELS = new Set(['constant', 'ramp', 'step', 'spike']);
const SECRET_KEY = /(?:\bpassword\b|\bpasswd\b|\bsecret\b|\btoken\b|api[_-]?key|authorization)/i;
const SECRET_VALUE = /(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i;
const HEX = /^[0-9a-f]{8,64}$/i;

interface PerfNodeInput {
  level: 'service' | 'api' | 'transaction';
  code?: string;
  title: string;
  environment: string;
  method?: string;
  path?: string;
  transactionName?: string;
  serviceCode?: string;
  sourceRefs?: string[];
  origin?: 'auto' | 'manual';
  apiRefs?: string[];
}

export interface BuildPerformanceMapInput {
  projectId: string;
  productKey?: string;
  createdBy?: string;
  nodes: PerfNodeInput[];
}

function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

function slug(text: string): string {
  return String(text ?? '').trim().toLowerCase().replaceAll(/[^a-z0-9\u4e00-\u9fa5]+/gi, '-').replaceAll(/(?:^-+)|(?:-+$)/g, '') || 'node';
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value === 'string') { try { return JSON.parse(value) as T; } catch { return fallback; } }
  return (value ?? fallback) as T;
}

/** 性能地图节点层级/证据校验；发布前调用。 */
export function validatePerformanceMap(mapId: string): Array<{ field: string; code: string; message: string }> {
  const db = getDb();
  const map = db.prepare('SELECT * FROM test_maps WHERE id=?').get(mapId) as Record<string, unknown> | undefined;
  if (!map) throw new TestPerformanceError('TEST_404_MAP', 404, `地图不存在：${mapId}`);
  if (map.test_type !== 'performance') throw new TestPerformanceError('TEST_404_TEST_TYPE_MISMATCH', 404, '不是性能地图');
  const nodes = db.prepare('SELECT * FROM test_map_nodes WHERE map_id=? AND test_type=? ORDER BY sort_order ASC').all(mapId, 'performance') as Array<Record<string, unknown>>;
  const errors: Array<{ field: string; code: string; message: string }> = [];
  const services = new Set<string>();
  const codeSet = new Set<string>();
  for (const n of nodes) {
    const level = String(n.level);
    if (!['service', 'api', 'transaction'].includes(level)) errors.push({ field: `nodes.${String(n.code)}.level`, code: 'level', message: `性能地图不支持层级 ${level}` });
    if (codeSet.has(String(n.code))) errors.push({ field: 'nodes.code', code: 'duplicate', message: `节点 code 重复：${String(n.code)}` });
    codeSet.add(String(n.code));
    if (!String(n.fingerprint ?? '').trim()) errors.push({ field: `nodes.${String(n.code)}.fingerprint`, code: 'fingerprint', message: '节点缺少指纹' });
    if (!Array.isArray(parseJson(n.source_refs, [])) || parseJson(n.source_refs, []).length === 0 || Number(n.needs_review) === 1) {
      errors.push({ field: `nodes.${String(n.code)}.sourceRefs`, code: 'evidence', message: '节点缺少来源证据，不可发布' });
    }
    if (level === 'service') {
      if (n.parent_id) errors.push({ field: `nodes.${String(n.code)}.parent`, code: 'hierarchy', message: 'service 必须是根节点' });
      const envKey = `${String(n.environment)}:${String(n.title)}`;
      if (services.has(envKey)) errors.push({ field: 'nodes.service', code: 'duplicate', message: `同环境服务重复：${String(n.title)}` });
      services.add(envKey);
    } else if (level === 'api') {
      if (!n.parent_id) errors.push({ field: `nodes.${String(n.code)}.parent`, code: 'hierarchy', message: 'api 必须挂 service' });
      if (!METHODS.has(String(n.method ?? '').toUpperCase())) errors.push({ field: `nodes.${String(n.code)}.method`, code: 'method', message: `method 非法：${String(n.method)}` });
      if (!String(n.path ?? '').startsWith('/')) errors.push({ field: `nodes.${String(n.code)}.path`, code: 'path', message: 'path 必须以 / 开头' });
    } else if (level === 'transaction') {
      if (!n.parent_id) errors.push({ field: `nodes.${String(n.code)}.parent`, code: 'hierarchy', message: 'transaction 必须挂 service' });
      if (!String(n.transaction_name ?? '').trim()) errors.push({ field: `nodes.${String(n.code)}.transactionName`, code: 'transaction', message: 'transactionName 必填' });
    }
  }
  if (!nodes.some((n) => n.level === 'service')) errors.push({ field: 'nodes', code: 'service', message: '至少需要一个 service 节点' });
  return errors;
}

/** 从 OpenAPI/APM/人工录入的节点证据生成性能地图（draft）。 */
export function buildPerformanceMap(input: BuildPerformanceMapInput): { mapId: string; nodeCount: number; nodes: Array<Record<string, unknown>>; errors: Array<{ field: string; code: string; message: string }> } {
  const db = getDb();
  const project = db.prepare('SELECT id,name FROM projects WHERE id=?').get(String(input.projectId ?? '')) as { id: string; name: string } | undefined;
  if (!project) throw new TestPerformanceError('TEST_404_PROJECT', 404, `项目不存在：${input.projectId}`);
  if (!Array.isArray(input.nodes) || input.nodes.length === 0) throw new TestPerformanceError('TEST_422_PERF_MAP', 422, 'nodes 不能为空');
  const ts = new Date().toISOString();
  const mapId = randomUUID();
  const scopeKey = `project:${project.id}`;
  const seq = (db.prepare('SELECT COUNT(*) AS c FROM test_maps WHERE scope_key=? AND test_type=?').get(scopeKey, 'performance') as { c: number }).c + 1;
  const date = new Date();
  const version = `v${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}-${seq}`;
  const errors: Array<{ field: string; code: string; message: string }> = [];
  const serviceIds = new Map<string, string>();
  const nodeIds: Array<{ input: PerfNodeInput; id: string; code: string }> = [];
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO test_maps (id,test_type,product_key,project_id,map_scope,scope_key,is_active,status,version,base_commit,
         workspace_fingerprint,default_project_id,created_by,created_at,updated_at)
       VALUES (?,?,?,?,?,?,0,'draft',?,'{}','',?,?,?,?)`,
    ).run(mapId, 'performance', input.productKey ?? '', project.id, 'project', scopeKey, version, project.id, input.createdBy ?? 'agent', ts, ts);
    input.nodes.forEach((raw, idx) => {
      const level = raw.level;
      if (!['service', 'api', 'transaction'].includes(level)) throw new TestPerformanceError('TEST_422_PERF_MAP', 422, `非法节点层级：${level}`);
      let code = String(raw.code ?? '').trim();
      if (!code) {
        code = level === 'service' ? `service.${slug(raw.title)}`
          : level === 'api' ? `${String(raw.serviceCode ?? 'service')}.${String(raw.method ?? 'GET').toLowerCase()}.${slug(raw.path ?? raw.title)}`
            : `${String(raw.serviceCode ?? 'service')}.tx.${slug(raw.transactionName ?? raw.title)}`;
      }
      let parentId: string | null = null;
      if (level !== 'service') {
        const svcCode = String(raw.serviceCode ?? '').trim();
        parentId = serviceIds.get(svcCode) ?? null;
        if (!parentId) errors.push({ field: `nodes[${idx}].serviceCode`, code: 'hierarchy', message: `${level} 必须引用已定义的 serviceCode：${svcCode}` });
      }
      const id = randomUUID();
      if (level === 'service') serviceIds.set(code, id);
      const sourceRefs = Array.isArray(raw.sourceRefs) ? raw.sourceRefs.filter((x) => String(x).trim()) : [];
      const needsReview = sourceRefs.length === 0 ? 1 : 0;
      const fingerprint = sha1(JSON.stringify({ level, code, env: raw.environment, method: raw.method ?? '', path: raw.path ?? '', tx: raw.transactionName ?? '', refs: sourceRefs.slice().sort((a, b) => String(a).localeCompare(String(b))) }));
      db.prepare(
        `INSERT INTO test_map_nodes (id,test_type,map_id,parent_id,project_id,level,code,title,route,entry,method,path,transaction_name,
           environment,description,source_refs,variants_json,fingerprint,confidence,needs_review,origin,status,sort_order,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,'','',?,?,?,?,'',?,?,?,?,?,?,'active',?,?,?)`,
      ).run(
        id, 'performance', mapId, parentId, project.id, level, code, String(raw.title ?? code),
        String(raw.method ?? '').toUpperCase(), String(raw.path ?? ''), String(raw.transactionName ?? ''),
        String(raw.environment ?? ''), JSON.stringify(sourceRefs), '[]', fingerprint, sourceRefs.length ? 0.9 : 0.3,
        needsReview, raw.origin === 'manual' ? 'manual' : 'auto', idx, ts, ts,
      );
      nodeIds.push({ input: raw, id, code });
    });
    // 依赖边：api depends_on service；transaction covers apiNodes
    for (const item of nodeIds) {      if (item.input.level === 'api') {
        const svc = serviceIds.get(String(item.input.serviceCode ?? ''));
        if (svc) db.prepare('INSERT OR IGNORE INTO test_map_edges (id,test_type,map_id,from_node_id,to_node_id,type,created_at) VALUES (?,?,?,?,?,?,?)')
          .run(randomUUID(), 'performance', mapId, item.id, svc, 'depends_on', ts);
      }
      if (item.input.level === 'transaction') {
        for (const apiCode of item.input.apiRefs ?? []) {
          const api = nodeIds.find((n) => n.input.level === 'api' && n.code === apiCode);
          if (api) db.prepare('INSERT OR IGNORE INTO test_map_edges (id,test_type,map_id,from_node_id,to_node_id,type,created_at) VALUES (?,?,?,?,?,?,?)')
            .run(randomUUID(), 'performance', mapId, item.id, api.id, 'covers', ts);
          else errors.push({ field: `nodes.${item.code}.apiRefs`, code: 'reference', message: `apiRefs 不存在：${apiCode}` });
        }
      }
    }
    db.prepare(`UPDATE test_maps SET node_count=?, service_count=?, api_count=?, transaction_count=?, updated_at=? WHERE id=?`).run(
      nodeIds.length, nodeIds.filter((n) => n.input.level === 'service').length,
      nodeIds.filter((n) => n.input.level === 'api').length, nodeIds.filter((n) => n.input.level === 'transaction').length, ts, mapId,
    );
  });
  tx();
  const mapErrors = validatePerformanceMap(mapId);
  errors.push(...mapErrors);
  emitTestChange('maps', 'performance', { kind: 'map', id: mapId }, { dimension: 'project', projectId: project.id });
  return { mapId, nodeCount: nodeIds.length, nodes: getMapNodes(mapId, 'performance'), errors };
}

/** 发布性能地图：无证据/层级错误直接 422。 */
export function publishPerformanceMap(mapId: string, actor = 'local'): Record<string, unknown> {
  const errors = validatePerformanceMap(mapId);
  if (errors.length) throw new TestPerformanceError('TEST_422_PERF_MAP', 422, `性能地图校验失败（${errors.length} 项）`, errors);
  return publishMap(mapId, actor);
}

export interface ScenarioInput {
  mapId: string;
  serviceNodeId?: string;
  apiNodeId?: string;
  transactionNodeId?: string;
  name: string;
  environment: string;
  loadModel: string;
  concurrency?: number;
  durationSec?: number;
  rampUpSec?: number;
  thinkTimeMs?: number;
  datasetJson?: unknown;
  thresholdsJson?: unknown;
  fingerprint?: string;
}

export interface ScenarioValidation {
  ok: boolean;
  errors: Array<{ field: string; code: string; message: string }>;
  normalized: ScenarioInput;
  fingerprint: string;
}

function containsSecret(value: unknown): boolean {
  if (typeof value === 'string') return SECRET_VALUE.test(value);
  if (Array.isArray(value)) return value.some(containsSecret);
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).some(([k, v]) => SECRET_KEY.test(k) || containsSecret(v));
  }
  return false;
}

function intIn(value: unknown, min: number, max: number, fallback: number): number | null {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

/** 场景配置逐字段校验（AC-45）。 */
export function validateScenarioConfig(input: ScenarioInput): ScenarioValidation {
  const db = getDb();
  const errors: Array<{ field: string; code: string; message: string }> = [];
  const map = db.prepare('SELECT * FROM test_maps WHERE id=?').get(String(input.mapId ?? '')) as Record<string, unknown> | undefined;
  if (!map) errors.push({ field: 'mapId', code: 'not_found', message: '性能地图不存在' });
  else {
    if (map.test_type !== 'performance') errors.push({ field: 'mapId', code: 'type', message: '地图不是 performance 类型' });
    if (map.status !== 'published') errors.push({ field: 'mapId', code: 'status', message: `地图必须已发布，当前 ${String(map.status)}` });
  }
  const name = String(input.name ?? '').trim();
  if (name.length < 1 || name.length > 80) errors.push({ field: 'name', code: 'length', message: 'name 长度必须 1~80' });
  const environment = String(input.environment ?? '').trim();
  if (environment.length < 1 || environment.length > 64) errors.push({ field: 'environment', code: 'length', message: 'environment 长度必须 1~64' });
  const loadModel = String(input.loadModel ?? '');
  if (!LOAD_MODELS.has(loadModel)) errors.push({ field: 'loadModel', code: 'enum', message: `loadModel 必须为 ${[...LOAD_MODELS].join('/')}` });
  const concurrency = intIn(input.concurrency, 1, 10000, 1);
  if (concurrency === null) errors.push({ field: 'concurrency', code: 'range', message: 'concurrency 必须 1~10000 整数' });
  const durationSec = intIn(input.durationSec, 60, 86400, 300);
  if (durationSec === null) errors.push({ field: 'durationSec', code: 'range', message: 'durationSec 必须 60~86400 整数' });
  const rampUpSec = intIn(input.rampUpSec, 0, durationSec ?? 86400, 0);
  if (rampUpSec === null) errors.push({ field: 'rampUpSec', code: 'range', message: 'rampUpSec 必须 0~durationSec 整数' });
  if (loadModel === 'constant' && Number(input.rampUpSec ?? 0) !== 0) errors.push({ field: 'rampUpSec', code: 'constant_ramp', message: 'constant 模型 rampUpSec 必须为 0' });
  const thinkTimeMs = intIn(input.thinkTimeMs, 0, 600000, 0);
  if (thinkTimeMs === null) errors.push({ field: 'thinkTimeMs', code: 'range', message: 'thinkTimeMs 必须 0~600000 整数' });
  const dataset = parseJson<unknown>(input.datasetJson, {});
  if (dataset === null || (typeof dataset !== 'object')) errors.push({ field: 'datasetJson', code: 'type', message: 'datasetJson 必须为 object/array' });
  if (containsSecret(dataset)) errors.push({ field: 'datasetJson', code: 'secret', message: '数据集不得包含明文密码/Token' });
  const thresholds = parseJson<Record<string, unknown>>(input.thresholdsJson, {});
  const thKeys = Object.keys(thresholds ?? {});
  if (!thKeys.length) errors.push({ field: 'thresholdsJson', code: 'required', message: '至少配置一项阈值' });
  for (const k of thKeys) {
    const v = Number((thresholds as Record<string, unknown>)[k]);
    if (!Number.isFinite(v) || v < 0) errors.push({ field: `thresholdsJson.${k}`, code: 'range', message: '阈值必须为非负数' });
    if (k === 'errorRate' && (v < 0 || v > 1)) errors.push({ field: 'thresholdsJson.errorRate', code: 'range', message: 'errorRate 必须 0~1' });
  }
  const nodeChecks: Array<[string, string | undefined, string]> = [
    ['serviceNodeId', input.serviceNodeId, 'service'], ['apiNodeId', input.apiNodeId, 'api'], ['transactionNodeId', input.transactionNodeId, 'transaction'],
  ];
  for (const [field, id, level] of nodeChecks) {
    if (!id) continue;
    const node = db.prepare('SELECT * FROM test_map_nodes WHERE id=?').get(String(id)) as Record<string, unknown> | undefined;
    if (!node || node.test_type !== 'performance' || String(node.map_id) !== String(input.mapId) || node.level !== level) {
      errors.push({ field, code: 'node', message: `${field} 必须是同地图 ${level} 节点` });
      continue;
    }
    if (environment && node.environment && String(node.environment) !== environment) {
      errors.push({ field: 'environment', code: 'node_env', message: `environment 与 ${level} 节点不一致（${String(node.environment)}）` });
    }
  }
  const normalized: ScenarioInput = {
    ...input, name, environment, loadModel,
    concurrency: concurrency ?? 1, durationSec: durationSec ?? 300, rampUpSec: rampUpSec ?? 0, thinkTimeMs: thinkTimeMs ?? 0,
    datasetJson: dataset, thresholdsJson: thresholds,
  };
  const canonical = JSON.stringify({
    mapId: normalized.mapId, serviceNodeId: normalized.serviceNodeId ?? '', apiNodeId: normalized.apiNodeId ?? '',
    transactionNodeId: normalized.transactionNodeId ?? '', name, environment, loadModel,
    concurrency: normalized.concurrency, durationSec: normalized.durationSec, rampUpSec: normalized.rampUpSec,
    thinkTimeMs: normalized.thinkTimeMs, dataset, thresholds,
  });
  const computed = sha1(canonical);
  const fingerprint = String(input.fingerprint ?? '').trim() || computed;
  if (!HEX.test(fingerprint)) errors.push({ field: 'fingerprint', code: 'hex', message: 'fingerprint 必须为 8~64 位十六进制' });
  else if (input.fingerprint && fingerprint.toLowerCase() !== computed.toLowerCase()) errors.push({ field: 'fingerprint', code: 'mismatch', message: 'fingerprint 与配置规范化结果不一致' });
  return { ok: errors.length === 0, errors, normalized, fingerprint: fingerprint.toLowerCase() };
}

function assertScenario(input: ScenarioInput): ScenarioValidation {
  const v = validateScenarioConfig(input);
  if (!v.ok) throw new TestPerformanceError('TEST_422_SCENARIO_CONFIG', 422, `场景配置校验失败（${v.errors.length} 项）`, v.errors);
  return v;
}

/** 创建场景（draft）；同 map/env/fingerprint 幂等返回已有版本。 */
export function createPerformanceScenario(input: ScenarioInput & { projectId?: string; createdBy?: string; createTask?: boolean }): {
  scenario: Record<string, unknown>;
  taskNo?: string | null;
  alreadyExists?: boolean;
} {
  const v = assertScenario(input);
  const db = getDb();
  const map = db.prepare('SELECT * FROM test_maps WHERE id=?').get(input.mapId) as Record<string, unknown>;
  const existing = db.prepare('SELECT * FROM test_performance_scenarios WHERE map_id=? AND environment=? AND fingerprint=?').get(input.mapId, v.normalized.environment, v.fingerprint) as Record<string, unknown> | undefined;
  if (existing) return { scenario: existing, taskNo: null, alreadyExists: true };
  const ts = new Date().toISOString();
  const id = randomUUID();
  const version = (db.prepare('SELECT COALESCE(MAX(version),0) AS v FROM test_performance_scenarios WHERE map_id=? AND environment=?').get(input.mapId, v.normalized.environment) as { v: number }).v + 1;
  db.prepare(
    `INSERT INTO test_performance_scenarios (id,test_type,project_id,product_key,map_id,service_node_id,api_node_id,transaction_node_id,
       name,environment,load_model,concurrency,duration_sec,ramp_up_sec,think_time_ms,dataset_json,thresholds_json,config_snapshot_json,
       fingerprint,version,status,validation_json,created_by,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?,?,?)`,
  ).run(
    id, 'performance', String(map.project_id ?? input.projectId ?? ''), String(map.product_key ?? ''), input.mapId,
    v.normalized.serviceNodeId ?? null, v.normalized.apiNodeId ?? null, v.normalized.transactionNodeId ?? null,
    v.normalized.name, v.normalized.environment, v.normalized.loadModel, v.normalized.concurrency,
    v.normalized.durationSec, v.normalized.rampUpSec, v.normalized.thinkTimeMs,
    JSON.stringify(v.normalized.datasetJson), JSON.stringify(v.normalized.thresholdsJson),
    JSON.stringify(v.normalized), v.fingerprint, version, JSON.stringify({ ok: true }), input.createdBy ?? 'agent', ts, ts,
  );
  const scenario = db.prepare('SELECT * FROM test_performance_scenarios WHERE id=?').get(id) as Record<string, unknown>;
  emitTestChange('scenarios', 'performance', { kind: 'scenario', id }, { dimension: 'project', projectId: String(map.project_id ?? '') });
  let taskNo: string | null = null;
  if (input.createTask) taskNo = createTaskFromScenario(id);
  return { scenario, taskNo };
}

/** 发布场景：发布前再校验，仅 published 可被 claim。 */
export function publishPerformanceScenario(id: string): Record<string, unknown> {
  const db = getDb();
  const row = db.prepare('SELECT * FROM test_performance_scenarios WHERE id=?').get(id) as Record<string, unknown> | undefined;
  if (!row) throw new TestPerformanceError('TEST_404_SCENARIO', 404, `场景不存在：${id}`);
  if (row.status === 'archived') throw new TestPerformanceError('TEST_409_SCENARIO_ARCHIVED', 409, '归档场景不可发布');
  const input = parseJson<ScenarioInput>(row.config_snapshot_json, {} as ScenarioInput);
  const v = assertScenario(input);
  if (v.fingerprint !== String(row.fingerprint).toLowerCase()) throw new TestPerformanceError('TEST_422_SCENARIO_CONFIG', 422, '场景指纹已变化，请重新保存', [{ field: 'fingerprint', code: 'mismatch', message: '当前配置与发布版本不一致' }]);
  const ts = new Date().toISOString();
  db.prepare("UPDATE test_performance_scenarios SET status='published', published_at=?, validation_json=?, updated_at=? WHERE id=?").run(ts, JSON.stringify({ ok: true }), ts, id);
  emitTestChange('scenarios', 'performance', { kind: 'scenario', id }, { dimension: 'project', projectId: String(row.project_id) });
  return db.prepare('SELECT * FROM test_performance_scenarios WHERE id=?').get(id) as Record<string, unknown>;
}

export function listPerformanceScenarios(filter: { projectId?: string; mapId?: string; status?: string }): Array<Record<string, unknown>> {
  const db = getDb();
  const where = ['test_type=?'];
  const args: unknown[] = ['performance'];
  if (filter.projectId) { where.push('project_id=?'); args.push(filter.projectId); }
  if (filter.mapId) { where.push('map_id=?'); args.push(filter.mapId); }
  if (filter.status) { where.push('status=?'); args.push(filter.status); }
  return db.prepare(`SELECT * FROM test_performance_scenarios WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT 200`).all(...args) as Array<Record<string, unknown>>;
}

/** T06964：读取场景详情（按 id，性能固定类型）。 */
export function getPerformanceScenario(id: string): Record<string, unknown> {
  const db = getDb();
  const row = db.prepare("SELECT * FROM test_performance_scenarios WHERE id=? AND test_type='performance'").get(id) as Record<string, unknown> | undefined;
  if (!row) throw new TestPerformanceError('TEST_404_SCENARIO', 404, `场景不存在：${id}`);
  return row;
}

/** 以库内列值还原场景输入，兼容 config_snapshot_json 为空的旧行。 */
function rowToScenarioInput(row: Record<string, unknown>): ScenarioInput {
  return {
    mapId: String(row.map_id ?? ''),
    serviceNodeId: row.service_node_id ? String(row.service_node_id) : undefined,
    apiNodeId: row.api_node_id ? String(row.api_node_id) : undefined,
    transactionNodeId: row.transaction_node_id ? String(row.transaction_node_id) : undefined,
    name: String(row.name ?? ''),
    environment: String(row.environment ?? ''),
    loadModel: String(row.load_model ?? '') as ScenarioInput['loadModel'],
    concurrency: Number(row.concurrency ?? 0),
    durationSec: Number(row.duration_sec ?? 0),
    rampUpSec: Number(row.ramp_up_sec ?? 0),
    thinkTimeMs: Number(row.think_time_ms ?? 0),
    datasetJson: parseJson<Record<string, unknown>>(String(row.dataset_json ?? '{}'), {}),
    thresholdsJson: parseJson<Record<string, number>>(String(row.thresholds_json ?? '{}'), {}),
  };
}

/** T06964：编辑 draft 场景配置（校验通过后原地更新，指纹随配置重算）。 */
export function updatePerformanceScenario(id: string, patch: Partial<ScenarioInput>): Record<string, unknown> {
  const db = getDb();
  const row = getPerformanceScenario(id);
  if (row.status !== 'draft') throw new TestPerformanceError('TEST_409_SCENARIO_IMMUTABLE', 409, `仅 draft 场景可编辑，当前 ${String(row.status)}`);
  const snapshot = parseJson<ScenarioInput>(row.config_snapshot_json, {} as ScenarioInput);
  const current: ScenarioInput = { ...rowToScenarioInput(row), ...snapshot };
  const merged: ScenarioInput = { ...current, ...patch, mapId: String(patch.mapId ?? current.mapId) };
  const v = assertScenario(merged);
  const ts = new Date().toISOString();
  db.prepare(
    `UPDATE test_performance_scenarios SET service_node_id=?,api_node_id=?,transaction_node_id=?,name=?,environment=?,load_model=?,
       concurrency=?,duration_sec=?,ramp_up_sec=?,think_time_ms=?,dataset_json=?,thresholds_json=?,config_snapshot_json=?,fingerprint=?,validation_json=?,updated_at=?
     WHERE id=?`,
  ).run(
    v.normalized.serviceNodeId ?? null, v.normalized.apiNodeId ?? null, v.normalized.transactionNodeId ?? null,
    v.normalized.name, v.normalized.environment, v.normalized.loadModel, v.normalized.concurrency, v.normalized.durationSec,
    v.normalized.rampUpSec, v.normalized.thinkTimeMs, JSON.stringify(v.normalized.datasetJson), JSON.stringify(v.normalized.thresholdsJson),
    JSON.stringify(v.normalized), v.fingerprint, JSON.stringify({ ok: true }), ts, id,
  );
  emitTestChange('scenarios', 'performance', { kind: 'scenario', id }, { dimension: 'project', projectId: String(row.project_id) });
  return getPerformanceScenario(id);
}

/** T06964：仅校验场景当前配置，不启动运行。 */
export function validatePerformanceScenario(id: string): ScenarioValidation {
  const row = getPerformanceScenario(id);
  const snapshot = parseJson<ScenarioInput>(row.config_snapshot_json, {} as ScenarioInput);
  return validateScenarioConfig({ ...rowToScenarioInput(row), ...snapshot });
}

/** 合法场景生成性能任务（粒度 scenario，任务 meta 绑 scenario_id）。 */
export function createTaskFromScenario(scenarioId: string): string {
  const db = getDb();
  const s = db.prepare('SELECT * FROM test_performance_scenarios WHERE id=?').get(scenarioId) as Record<string, unknown> | undefined;
  if (!s) throw new TestPerformanceError('TEST_404_SCENARIO', 404, `场景不存在：${scenarioId}`);
  if (s.status !== 'published') throw new TestPerformanceError('TEST_422_SCENARIO_CONFIG', 422, '仅已发布场景可生成任务');
  const v = assertScenario(parseJson<ScenarioInput>(s.config_snapshot_json, {} as ScenarioInput));
  const existing = db.prepare('SELECT t.task_no FROM test_task_meta m JOIN tasks t ON t.id=m.task_id WHERE m.scenario_id=? AND t.archived=0').get(scenarioId) as { task_no: string } | undefined;
  if (existing) return existing.task_no;
  const ts = new Date().toISOString();
  const taskId = randomUUID();
  const taskNo = nextTaskNo();
  const title = `[性能] ${String(s.name)}｜${String(s.environment)}`;
  const dbTx = db.transaction(() => {
    db.prepare('INSERT INTO tasks (id,task_no,project_id,title,description,priority,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(taskId, taskNo, String(s.project_id), title, `场景：${String(s.name)}\n环境：${String(s.environment)}\n负载：${String(s.load_model)} / 并发 ${Number(s.concurrency)} / ${Number(s.duration_sec)}s`, 'high', 'todo', ts, ts);
    db.prepare('INSERT OR IGNORE INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run(taskId, '测试', ts);
    db.prepare('INSERT OR IGNORE INTO task_tags (task_id,tag,created_at) VALUES (?,?,?)').run(taskId, '性能', ts);
    db.prepare(
      `INSERT INTO test_task_meta (task_id,test_type,draft_item_id,node_id,map_id,scenario_id,environment,fingerprint,product_key,
         granularity,test_kind,run_policy,acceptance_json,req_ids,case_ids,created_at,updated_at)
       VALUES (?,?,NULL,?,?,?,?,?,?,?,?,?,?,'[]','[]',?,?)`,
    ).run(
      taskId, 'performance', s.api_node_id ?? s.service_node_id ?? null, s.map_id, s.id, String(s.environment), v.fingerprint,
      String(s.product_key ?? ''), 'scenario', 'performance', JSON.stringify({ auto_complete_on_pass: false, evidence: 'on_failure' }),
      JSON.stringify(['场景配置校验通过', '指标完整且满足阈值']), ts, ts,
    );
  });
  dbTx();
  emitTestChange('drafts', 'performance', { kind: 'task', id: taskId }, { dimension: 'project', projectId: String(s.project_id) });
  return taskNo;
}

/** claim 前二次校验：场景必须 published 且指纹与配置一致。 */
export function assertRunnableScenario(scenarioId: string): Record<string, unknown> {
  const db = getDb();
  const s = db.prepare('SELECT * FROM test_performance_scenarios WHERE id=?').get(String(scenarioId ?? '')) as Record<string, unknown> | undefined;
  if (!s) throw new TestPerformanceError('TEST_404_SCENARIO', 404, `场景不存在：${scenarioId}`);
  if (s.status !== 'published') throw new TestPerformanceError('TEST_422_SCENARIO_CONFIG', 422, `场景未发布（${String(s.status)}）`, [{ field: 'status', code: 'status', message: '仅 published 场景可运行' }]);
  const v = assertScenario(parseJson<ScenarioInput>(s.config_snapshot_json, {} as ScenarioInput));
  if (v.fingerprint !== String(s.fingerprint).toLowerCase()) throw new TestPerformanceError('TEST_422_SCENARIO_CONFIG', 422, '场景指纹与配置不一致', [{ field: 'fingerprint', code: 'mismatch', message: '启动前复核失败' }]);
  return s;
}
