/**
 * T06475（十一期 M1.5 续1）：缺陷任务联动（PRD §4.7、FR-CLOSE-01、AC-19）。
 *
 * 口径：
 *  - 失败/阻塞运行可生成缺陷；同一 (runId, stepSeq) 幂等去重，返回已有缺陷；
 *  - createTask=true 在运行所属项目创建缺陷任务（普通任务，不受测试资产 purge 影响）；
 *  - 缺陷状态 open → fixing → fixed → verified / wontfix；verified 只认回归 run passed，回归失败 reopen。
 */
import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';
import { nextTaskNo } from './TaskService';
import { computeNodeHealth } from './TestRunService'; // T06492：回归验证后按 regression 运行重算节点健康度
import { assertEntityTestType, emitTestChange } from './TestProtocolService';
import { autoTriggerRegression } from './TestRegressionService'; // T06502：fixed 自动生成回归草稿

export type IssueSeverity = 'P0' | 'P1' | 'P2' | 'P3';
export type IssueStatus = 'open' | 'fixing' | 'fixed' | 'verified' | 'wontfix';
const SEVERITIES = new Set(['P0', 'P1', 'P2', 'P3']);
const STATUSES = new Set(['open', 'fixing', 'fixed', 'verified', 'wontfix']);

export class TestIssueError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestIssueError';
  }
}

interface IssueRow {
  id: string;
  test_type: string;
  run_id: string;
  step_id: string | null;
  task_id: string | null;
  defect_task_id: string | null;
  severity: string;
  title: string;
  detail: string;
  status: string;
  regression_run_id: string | null;
  created_at: string;
  updated_at: string;
}

const PRIORITY_BY_SEVERITY: Record<string, string> = { P0: 'urgent', P1: 'high', P2: 'normal', P3: 'low' };

export interface CreateIssueInput {
  testType: TestType;
  stepSeq?: number;
  title: string;
  severity?: IssueSeverity;
  detail?: string;
  createTask?: boolean;
  actor?: string;
}

export interface CreateIssueResult {
  issue: IssueRow;
  created: boolean;
  defectTaskId: string | null;
  defectTaskNo: string | null;
}

/** 失败运行转缺陷（同一 run+step 幂等）。 */
export function createIssueFromRun(runId: string, input: CreateIssueInput): CreateIssueResult {
  const db = getDb();
  const run = db
    .prepare('SELECT id, test_type, task_id, project_id, status FROM test_runs WHERE id = ?')
    .get(runId) as { id: string; test_type: string; task_id: string; project_id: string; status: string } | undefined;
  if (!run) throw new TestIssueError('TEST_404_RUN', 404, `运行不存在：${runId}`);
  assertEntityTestType(run.test_type, input.testType, '运行');
  if (!['failed', 'blocked', 'aborted'].includes(String(run.status))) {
    throw new TestIssueError('TEST_422_RUN_NOT_FAILED', 422, `仅失败/阻塞/终止运行可生成缺陷，当前：${run.status}`);
  }
  const severity = String(input.severity ?? 'P2');
  if (!SEVERITIES.has(severity)) throw new TestIssueError('TEST_422_SEVERITY', 422, `非法严重级别：${severity}`);
  const title = input.title.trim().slice(0, 200);
  if (!title) throw new TestIssueError('TEST_422_TITLE_REQUIRED', 422, '缺陷标题必填');

  const stepId = input.stepSeq
    ? ((db.prepare('SELECT id FROM test_run_steps WHERE run_id = ? AND seq = ? AND test_type = ?').get(
        runId,
        Number(input.stepSeq),
        input.testType,
      ) as { id: string } | undefined)?.id ?? null)
    : null;
  if (input.stepSeq && !stepId) {
    throw new TestIssueError('TEST_404_STEP', 404, `运行步骤不存在：seq=${input.stepSeq}`);
  }

  // 幂等：同一 run + step 只生成一条缺陷
  if (stepId) {
    const existing = db
      .prepare('SELECT * FROM test_issues WHERE run_id = ? AND step_id = ? AND test_type = ?')
      .get(runId, stepId, input.testType) as IssueRow | undefined;
    if (existing) {
      const task = existing.defect_task_id
        ? (db.prepare('SELECT task_no FROM tasks WHERE id = ?').get(existing.defect_task_id) as { task_no: string | null } | undefined)
        : undefined;
      return { issue: existing, created: false, defectTaskId: existing.defect_task_id, defectTaskNo: task?.task_no ?? null };
    }
  }

  const ts = new Date().toISOString();
  const issueId = randomUUID();
  let defectTaskId: string | null = null;
  let defectTaskNo: string | null = null;

  const tx = db.transaction(() => {
    if (input.createTask !== false) {
      defectTaskId = randomUUID();
      db.prepare(
        `INSERT INTO tasks (id, task_no, project_id, title, description, priority, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?, 'todo', ?, ?)`,
      ).run(
        defectTaskId,
        nextTaskNo(),
        run.project_id,
        `[缺陷][${severity}] ${title}`,
        `来源测试运行：${runId}${stepId ? ` / 步骤 ${input.stepSeq}` : ''}\n${String(input.detail ?? '')}`,
        PRIORITY_BY_SEVERITY[severity] ?? 'normal',
        ts,
        ts,
      );
      db.prepare('INSERT OR IGNORE INTO task_tags (task_id, tag, created_at) VALUES (?,?,?)').run(defectTaskId, '缺陷', ts);
      defectTaskNo = (db.prepare('SELECT task_no FROM tasks WHERE id = ?').get(defectTaskId) as { task_no: string | null }).task_no;
    }
    db.prepare(
      `INSERT INTO test_issues (id,test_type,run_id,step_id,task_id,defect_task_id,severity,title,detail,status,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'open', ?, ?)`,
    ).run(issueId, input.testType, runId, stepId, run.task_id, defectTaskId, severity, title, String(input.detail ?? ''), ts, ts);
    emitTestChange('issues', input.testType, { kind: 'issue', id: issueId }, { dimension: 'project', projectId: run.project_id });
  });
  tx();
  const issue = db.prepare('SELECT * FROM test_issues WHERE id = ?').get(issueId) as IssueRow;
  return { issue, created: true, defectTaskId, defectTaskNo };
}

export interface UpdateIssueInput {
  testType: TestType;
  status: IssueStatus;
  regressionRunId?: string;
}

/** 缺陷状态流转；verified 必须绑定同类型 passed 回归运行；回归 failed → reopen。 */
export function updateIssueStatus(issueId: string, input: UpdateIssueInput): IssueRow {
  const db = getDb();
  const issue = db.prepare('SELECT * FROM test_issues WHERE id = ?').get(issueId) as IssueRow | undefined;
  if (!issue) throw new TestIssueError('TEST_404_ISSUE', 404, `缺陷不存在：${issueId}`);
  assertEntityTestType(issue.test_type, input.testType, '缺陷');
  const next = String(input.status);
  if (!STATUSES.has(next)) throw new TestIssueError('TEST_422_ISSUE_STATUS', 422, `非法缺陷状态：${next}`);

  const ts = new Date().toISOString();
  if (next === 'verified') {
    const regressionRunId = String(input.regressionRunId ?? '');
    if (!regressionRunId) throw new TestIssueError('TEST_422_REGRESSION_REQUIRED', 422, '标记 verified 必须提供回归 runId');
    const reg = db.prepare('SELECT * FROM test_runs WHERE id = ?').get(regressionRunId) as
      | { test_type: string; status: string; project_id: string; task_id: string; node_id: string | null }
      | undefined;
    if (!reg) throw new TestIssueError('TEST_404_RUN', 404, `回归运行不存在：${regressionRunId}`);
    assertEntityTestType(reg.test_type, input.testType, '回归运行');
    if (reg.status === 'failed') {
      db.prepare(
        `UPDATE test_issues SET status='open', regression_run_id=?, updated_at=? WHERE id=?`,
      ).run(regressionRunId, ts, issueId);
      throw new TestIssueError('TEST_409_REGRESSION_FAILED', 409, '回归运行失败，缺陷已回退为 open');
    }
    if (reg.status !== 'passed') {
      throw new TestIssueError('TEST_409_REGRESSION_NOT_PASSED', 409, `回归运行未通过（${reg.status}），不能置 verified`);
    }
    db.prepare(
      `UPDATE test_issues SET status='verified', regression_run_id=?, closed_at=?, updated_at=? WHERE id=?`,
    ).run(regressionRunId, ts, ts, issueId);
    if (issue.defect_task_id) {
      db.prepare(`UPDATE tasks SET status='done', updated_at=? WHERE id=?`).run(ts, issue.defect_task_id);
    }
    // 回归验证通过：本次运行标记 regression，节点/任务健康按回归结果直接定 green（不把修复前失败算 flaky）
    db.prepare("UPDATE test_runs SET mode='regression', updated_at=? WHERE id=?").run(ts, regressionRunId);
    if (reg.node_id) {
      const health = computeNodeHealth(reg.node_id, input.testType);
      db.prepare('UPDATE test_map_nodes SET health=?, updated_at=? WHERE id=? AND test_type=?').run(health, ts, reg.node_id, input.testType);
      db.prepare('UPDATE test_task_meta SET health=?, updated_at=? WHERE task_id=? AND test_type=?').run(health, ts, reg.task_id, input.testType);
      emitTestChange('runs', input.testType, { kind: 'run', id: regressionRunId }, { dimension: 'project', projectId: reg.project_id });
    }
  } else {
    db.prepare('UPDATE test_issues SET status=?, updated_at=?, closed_at=? WHERE id=?').run(
      next,
      ts,
      ['wontfix'].includes(next) ? ts : null,
      issueId,
    );
    // T06502/FR-CLOSE-03：缺陷修复（fixed）后自动生成回归草稿；幂等，失败可在监控页补建。
    if (next === 'fixed') autoTriggerRegression(issueId, input.testType, 'issue-fixed');
  }
  const updated = db.prepare('SELECT * FROM test_issues WHERE id = ?').get(issueId) as IssueRow;
  emitTestChange('issues', input.testType, { kind: 'issue', id: issueId }, { dimension: 'project' });
  return updated;
}

export interface VerifyIssueInput {
  testType: TestType;
  regressionRunId: string;
}

export function verifyIssue(issueId: string, input: VerifyIssueInput): IssueRow {
  return updateIssueStatus(issueId, { testType: input.testType, status: 'verified', regressionRunId: input.regressionRunId });
}

