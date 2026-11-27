/**
 * T06502（十一期 M5.1 / PRD §4.7 FR-CLOSE-03、AC-20）：
 * 缺陷修复后自动生成回归草稿；回归任务确认后进入常规测试任务池。
 *
 * 口径：
 *  - 一个缺陷只生成一份未丢弃的回归草稿（rules_json.regressionIssueId 幂等）；
 *  - 草稿只包含缺陷来源节点（性能缺陷取场景 service 节点），不扩散到全量；
 *  - 缺陷状态 fixed 时自动触发；手工 POST 可补建；确认/运行仍走既有 draft/claim 流程。
 */
import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';
import { writeTestAudit } from './TestMapService';
import { assertEntityTestType } from './TestProtocolService';

export class TestRegressionError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestRegressionError';
  }
}

const PRIORITY: Record<string, string> = { P0: 'urgent', P1: 'high', P2: 'normal', P3: 'low' };

interface IssueRow {
  id: string; test_type: string; run_id: string; step_id: string | null; task_id: string | null;
  defect_task_id: string | null; severity: string; title: string; status: string;
}

interface OriginRun {
  id: string; task_id: string; project_id: string; map_id: string | null; node_id: string | null; scenario_id: string | null;
}

function nodePath(nodeId: string): string {
  const db = getDb();
  const titles: string[] = [];
  let cur = nodeId;
  for (let i = 0; i < 8 && cur; i += 1) {
    const row = db.prepare('SELECT id,parent_id,title FROM test_map_nodes WHERE id=?').get(cur) as { id: string; parent_id: string | null; title: string } | undefined;
    if (!row) break;
    titles.unshift(row.title);
    cur = row.parent_id ?? '';
  }
  return titles.join(' / ');
}

function findExisting(issue: IssueRow): Record<string, unknown> | null {
  const db = getDb();
  const rows = db.prepare("SELECT * FROM test_drafts WHERE test_type=? AND status IN ('draft','reviewing') ORDER BY created_at DESC").all(issue.test_type) as Array<Record<string, unknown>>;
  for (const row of rows) {
    try {
      const rules = JSON.parse(String(row.rules_json ?? '{}')) as Record<string, unknown>;
      if (String(rules.regressionIssueId ?? '') === issue.id) return row;
    } catch { /* 忽略坏 JSON */ }
  }
  return null;
}

/** 幂等生成缺陷回归草稿；已存在直接返回。 */
export function ensureRegressionDraft(issueId: string, testType: TestType, actor = 'auto', triggeredBy: 'auto' | 'manual' = 'auto'): { draft: Record<string, unknown>; items: Array<Record<string, unknown>>; created: boolean } {
  const db = getDb();
  const issue = db.prepare('SELECT * FROM test_issues WHERE id=?').get(issueId) as IssueRow | undefined;
  if (!issue) throw new TestRegressionError('TEST_404_ISSUE', 404, `缺陷不存在：${issueId}`);
  assertEntityTestType(issue.test_type, testType, '缺陷');
  if (!['fixed', 'verified'].includes(issue.status)) {
    throw new TestRegressionError('TEST_409_ISSUE_NOT_FIXED', 409, `仅已修复缺陷可生成回归草稿，当前：${issue.status}`);
  }
  const existing = findExisting(issue);
  if (existing) {
    const items = db.prepare('SELECT * FROM test_draft_items WHERE draft_id=? AND test_type=?').all(String(existing.id), testType) as Array<Record<string, unknown>>;
    return { draft: existing, items, created: false };
  }

  const run = db.prepare('SELECT id,task_id,project_id,map_id,node_id,scenario_id FROM test_runs WHERE id=?').get(issue.run_id) as OriginRun | undefined;
  if (!run) throw new TestRegressionError('TEST_404_RUN', 404, '缺陷来源运行不存在');
  let nodeId = String(run.node_id ?? '');
  let scenarioId: string | null = run.scenario_id;
  let mapId = String(run.map_id ?? '');
  let granularity = 'page';
  const meta = db.prepare('SELECT node_id,map_id,scenario_id,granularity,product_key FROM test_task_meta WHERE task_id=? AND test_type=?').get(run.task_id, testType) as
    | { node_id: string | null; map_id: string | null; scenario_id: string | null; granularity: string; product_key: string }
    | undefined;
  if (meta) {
    nodeId = nodeId || String(meta.node_id ?? '');
    mapId = mapId || String(meta.map_id ?? '');
    scenarioId = scenarioId || meta.scenario_id;
    granularity = ['menu', 'page', 'function', 'scenario'].includes(meta.granularity) ? meta.granularity : (testType === 'performance' ? 'scenario' : 'page');
  }
  if (testType === 'performance' && scenarioId) {
    const sc = db.prepare('SELECT service_node_id,map_id FROM test_performance_scenarios WHERE id=?').get(scenarioId) as { service_node_id: string | null; map_id: string } | undefined;
    if (sc) { nodeId = nodeId || String(sc.service_node_id ?? ''); mapId = mapId || sc.map_id; }
    granularity = 'scenario';
  }
  if (!mapId) {
    const active = db.prepare("SELECT id FROM test_maps WHERE test_type=? AND project_id=? AND is_active=1 AND status IN ('published','stale')")
      .get(testType, run.project_id) as { id: string } | undefined;
    mapId = active?.id ?? '';
  }
  if (!mapId || !nodeId) throw new TestRegressionError('TEST_409_REGRESSION_SOURCE', 409, '缺陷来源缺少地图或节点，无法生成回归草稿');
  const node = db.prepare('SELECT id,code,title,fingerprint FROM test_map_nodes WHERE id=? AND map_id=? AND test_type=?').get(nodeId, mapId, testType) as
    | { id: string; code: string; title: string; fingerprint: string }
    | undefined;
  if (!node) throw new TestRegressionError('TEST_404_NODE', 404, '缺陷来源节点不存在于当前地图');
  const map = db.prepare('SELECT id,version,product_key FROM test_maps WHERE id=?').get(mapId) as { id: string; version: string; product_key: string } | undefined;
  if (!map) throw new TestRegressionError('TEST_404_MAP', 404, '地图不存在');

  const ts = new Date().toISOString();
  const draftId = randomUUID();
  const itemId = randomUUID();
  const rules = { mode: 'regression', regressionIssueId: issue.id, originRunId: run.id, originTaskId: run.task_id, severity: issue.severity, triggeredBy };
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO test_drafts (id,test_type,map_id,scenario_id,name,coverage_mode,granularity,base_version,status,rules_json,item_count,selected_count,created_at,updated_at)
       VALUES (?,?,?,?,?, 'full', ?,?, 'draft', ?,1,1,?,?)`,
    ).run(draftId, testType, mapId, scenarioId, `回归 · ${issue.title}`.slice(0, 120), granularity, map.version, JSON.stringify(rules), ts, ts);
    db.prepare(
      `INSERT INTO test_draft_items (id,test_type,draft_id,node_id,scenario_id,node_path,title,description_md,priority,complexity,target_project_id,dedupe_key,selected,status,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,3,?,?,1,'pending',?,?)`,
    ).run(
      itemId, testType, draftId, nodeId, scenarioId,
      nodePath(nodeId), `回归验证 · ${node.title}`,
      `缺陷 ${issue.id}（${issue.severity}）：${issue.title}\n来源运行 ${run.id}；修复后回归，通过则缺陷 verified。`,
      PRIORITY[issue.severity] ?? 'normal', run.project_id, `reg:${issue.id}:${nodeId}`, ts, ts,
    );
  });
  tx();
  writeTestAudit(testType, 'issue.regression_draft', 'issue', issue.id, { draftId, originRunId: run.id, nodeId, mapId, triggeredBy }, actor);
  const draft = db.prepare('SELECT * FROM test_drafts WHERE id=?').get(draftId) as Record<string, unknown>;
  const items = db.prepare('SELECT * FROM test_draft_items WHERE draft_id=?').all(draftId) as Array<Record<string, unknown>>;
  return { draft, items, created: true };
}

/** 缺陷任务完成时的自动触发入口；失败不阻断任务流转。 */
export function autoTriggerRegression(issueId: string, testType: TestType, actor = 'system'): Record<string, unknown> | null {
  try {
    return ensureRegressionDraft(issueId, testType, actor, 'auto').draft;
  } catch {
    return null;
  }
}

export function regressionDraftOfIssue(issueId: string, testType: TestType): Record<string, unknown> | null {
  const issue = getDb().prepare('SELECT * FROM test_issues WHERE id=?').get(issueId) as IssueRow | undefined;
  if (!issue) throw new TestRegressionError('TEST_404_ISSUE', 404, `缺陷不存在：${issueId}`);
  assertEntityTestType(issue.test_type, testType, '缺陷');
  return findExisting(issue);
}
