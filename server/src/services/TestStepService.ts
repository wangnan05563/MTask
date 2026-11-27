/**
 * T06490（十一期 M3.3 / PRD §4.6.3、FR-PROT-05/06、AC-17）：步骤与证据回写。
 *
 * 口径：
 *  - run 必须存在且 testType 一致；终态 run 不可再追加；
 *  - `(run_id, test_type, seq)` 唯一，重复 seq 覆盖同一条（幂等）；
 *  - 证据必须挂 path 或 url；path 限工作空间/数据目录内，单文件 ≤50MB；
 *  - 证据可按 stepSeq 关联步骤，响应可供时间线按 seq 展示。
 */
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import type { TestType } from '../domain/testEnums';
import { assertEntityTestType, emitTestChange } from './TestProtocolService';

export class TestStepError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'TestStepError';
  }
}

const TERMINAL_RUN = new Set(['passed', 'failed', 'blocked', 'aborted']);
const STEP_KINDS = new Set(['action', 'assertion', 'observation', 'repair', 'artifact']);
const STEP_STATUS = new Set(['pending', 'running', 'passed', 'failed', 'skipped', 'blocked']);
const EVIDENCE_KINDS = new Set(['image', 'video', 'log', 'trace', 'html', 'other']);
const MAX_EVIDENCE_BYTES = 50 * 1024 * 1024;

function requireRun(runId: string, testType: TestType): Record<string, unknown> {
  const run = getDb().prepare('SELECT * FROM test_runs WHERE id = ?').get(runId) as Record<string, unknown> | undefined;
  if (!run) throw new TestStepError('TEST_404_RUN', 404, `运行不存在：${runId}`);
  assertEntityTestType(run.test_type, testType, '运行');
  if (TERMINAL_RUN.has(String(run.status))) throw new TestStepError('TEST_409_RUN_FINISHED', 409, `运行已收口（${String(run.status)}），不可再回写`);
  return run;
}

export interface AppendStepInput {
  runId: string;
  testType: TestType;
  seq: number;
  kind: string;
  status: string;
  title: string;
  expected?: string;
  actual?: string;
  durationMs?: number;
  screenshotPath?: string;
  evidence?: Record<string, unknown>;
}

export function appendTestStep(input: AppendStepInput): Record<string, unknown> & { alreadyExists?: boolean } {
  const run = requireRun(input.runId, input.testType);
  const seq = Number(input.seq);
  if (!Number.isInteger(seq) || seq < 1) throw new TestStepError('TEST_422_STEP_SEQ', 422, `seq 必须是正整数：${input.seq}`);
  if (!STEP_KINDS.has(input.kind)) throw new TestStepError('TEST_422_STEP_KIND', 422, `非法步骤类型：${input.kind}`);
  if (!STEP_STATUS.has(input.status)) throw new TestStepError('TEST_422_STEP_STATUS', 422, `非法步骤状态：${input.status}`);
  if (!String(input.title ?? '').trim()) throw new TestStepError('TEST_422_STEP_TITLE', 422, '步骤标题不能为空');
  const db = getDb();
  const ts = new Date().toISOString();
  const existing = db.prepare('SELECT * FROM test_run_steps WHERE run_id=? AND test_type=? AND seq=?').get(input.runId, input.testType, seq) as
    | Record<string, unknown>
    | undefined;
  if (existing) {
    db.prepare(
      `UPDATE test_run_steps SET kind=?,status=?,title=?,expected=?,actual=?,duration_ms=?,screenshot_path=?,evidence_json=?,updated_at=?
       WHERE id=?`,
    ).run(
      input.kind, input.status, String(input.title).trim(), String(input.expected ?? ''), String(input.actual ?? ''),
      Math.max(0, Number(input.durationMs ?? 0)), String(input.screenshotPath ?? ''),
      JSON.stringify(input.evidence ?? JSON.parse(String(existing.evidence_json ?? '{}'))), ts, existing.id,
    );
    const row = db.prepare('SELECT * FROM test_run_steps WHERE id=?').get(String(existing.id)) as Record<string, unknown>;
    if (input.screenshotPath) attachTestEvidence({ runId: input.runId, testType: input.testType, stepSeq: seq, kind: 'image', path: input.screenshotPath, caption: String(input.title) });
    emitTestChange('runs', input.testType, { kind: 'run-step', id: String(existing.id) }, { dimension: 'project', projectId: String(run.project_id) });
    return { ...row, alreadyExists: true };
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO test_run_steps (id,test_type,run_id,seq,kind,status,title,expected,actual,duration_ms,screenshot_path,evidence_json,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id, input.testType, input.runId, seq, input.kind, input.status, String(input.title).trim(),
    String(input.expected ?? ''), String(input.actual ?? ''), Math.max(0, Number(input.durationMs ?? 0)),
    String(input.screenshotPath ?? ''), JSON.stringify(input.evidence ?? {}), ts, ts,
  );
  const row = db.prepare('SELECT * FROM test_run_steps WHERE id=?').get(id) as Record<string, unknown>;
  if (input.screenshotPath) attachTestEvidence({ runId: input.runId, testType: input.testType, stepSeq: seq, kind: 'image', path: input.screenshotPath, caption: String(input.title) });
  emitTestChange('runs', input.testType, { kind: 'run-step', id }, { dimension: 'project', projectId: String(run.project_id) });
  return row;
}

function safeEvidencePath(pathValue: string): { abs: string; bytes: number; mime: string } {
  const roots = [process.cwd(), process.env.MTASK_DATA_DIR ?? ''].filter(Boolean).map((p) => resolve(p));
  const abs = isAbsolute(pathValue) ? resolve(pathValue) : resolve(process.cwd(), pathValue);
  const inside = roots.some((root) => {
    const rel = relative(root, abs);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
  if (!inside) throw new TestStepError('TEST_422_EVIDENCE_PATH', 422, `证据路径必须在工作空间或数据目录内：${pathValue}`);
  if (!existsSync(abs)) throw new TestStepError('TEST_404_EVIDENCE_FILE', 404, `证据文件不存在：${pathValue}`);
  const stat = statSync(abs);
  if (!stat.isFile()) throw new TestStepError('TEST_422_EVIDENCE_FILE', 422, `证据不是文件：${pathValue}`);
  if (stat.size > MAX_EVIDENCE_BYTES) throw new TestStepError('TEST_413_EVIDENCE_TOO_LARGE', 413, `单文件超过 50MB：${stat.size}`);
  const ext = abs.split('.').pop()?.toLowerCase() ?? '';
  const mime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp'
    : ext === 'mp4' ? 'video/mp4' : ext === 'json' ? 'application/json' : ext === 'html' ? 'text/html' : 'application/octet-stream';
  return { abs, bytes: stat.size, mime };
}

export interface AttachEvidenceInput {
  runId: string;
  testType: TestType;
  stepSeq?: number;
  kind: string;
  path?: string;
  url?: string;
  caption?: string;
}

export function attachTestEvidence(input: AttachEvidenceInput): Record<string, unknown> & { alreadyExists?: boolean } {
  const run = requireRun(input.runId, input.testType);
  if (!EVIDENCE_KINDS.has(input.kind)) throw new TestStepError('TEST_422_EVIDENCE_KIND', 422, `非法证据类型：${input.kind}`);
  const pathValue = String(input.path ?? '').trim();
  const urlValue = String(input.url ?? '').trim();
  if (!pathValue && !urlValue) throw new TestStepError('TEST_422_EVIDENCE_TARGET', 422, '必须提供 path 或 url');
  if (urlValue && !/^https?:\/\//i.test(urlValue)) throw new TestStepError('TEST_422_EVIDENCE_URL', 422, `url 仅支持 http/https：${urlValue}`);
  let bytes = 0;
  let mime = '';
  let abs = '';
  if (pathValue) {
    const safe = safeEvidencePath(pathValue);
    abs = safe.abs; bytes = safe.bytes; mime = safe.mime;
  }
  const db = getDb();
  let stepId: string | null = null;
  if (input.stepSeq !== undefined) {
    const step = db.prepare('SELECT id FROM test_run_steps WHERE run_id=? AND test_type=? AND seq=?').get(input.runId, input.testType, Number(input.stepSeq)) as { id: string } | undefined;
    if (!step) throw new TestStepError('TEST_404_STEP', 404, `步骤不存在：seq=${input.stepSeq}`);
    stepId = step.id;
  }
  const existing = db.prepare(
    `SELECT * FROM test_evidence WHERE run_id=? AND test_type=? AND kind=? AND path=? AND url=?`,
  ).get(input.runId, input.testType, input.kind, abs, urlValue) as Record<string, unknown> | undefined;
  if (existing) return { ...existing, alreadyExists: true };
  const id = randomUUID();
  const ts = new Date().toISOString();
  db.prepare(
    `INSERT INTO test_evidence (id,test_type,run_id,step_id,kind,path,url,mime,bytes,caption,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, input.testType, input.runId, stepId, input.kind, abs, urlValue, mime, bytes, String(input.caption ?? ''), ts);
  const row = db.prepare('SELECT * FROM test_evidence WHERE id=?').get(id) as Record<string, unknown>;
  emitTestChange('runs', input.testType, { kind: 'evidence', id }, { dimension: 'project', projectId: String(run.project_id) });
  return row;
}

/** 时间线：按 seq 升序返回步骤，证据按 step_id 归集（T06491 详情页复用）。 */
export function listTestRunTimeline(runId: string, testType: TestType): { run: Record<string, unknown>; steps: Array<Record<string, unknown>> } {
  const run = getDb().prepare('SELECT * FROM test_runs WHERE id=?').get(runId) as Record<string, unknown> | undefined;
  if (!run) throw new TestStepError('TEST_404_RUN', 404, `运行不存在：${runId}`);
  assertEntityTestType(run.test_type, testType, '运行');
  const db = getDb();
  const task = db.prepare('SELECT task_no,title,project_id FROM tasks WHERE id=?').get(String(run.task_id)) as
    | { task_no?: string; title?: string; project_id?: string }
    | undefined;
  const project = task?.project_id ? (db.prepare('SELECT name FROM projects WHERE id=?').get(task.project_id) as { name?: string } | undefined) : undefined;
  const steps = db.prepare('SELECT * FROM test_run_steps WHERE run_id=? AND test_type=? ORDER BY seq ASC').all(runId, testType) as Array<Record<string, unknown>>;
  const evidence = db.prepare('SELECT * FROM test_evidence WHERE run_id=? AND test_type=? ORDER BY created_at ASC').all(runId, testType) as Array<Record<string, unknown>>;
  const meta = db.prepare('SELECT health,quality_gate_passed FROM test_task_meta WHERE task_id=? AND test_type=?').get(String(run.task_id), testType) as { health?: string; quality_gate_passed?: number } | undefined;
  return {
    run: {
      ...run, taskNo: task?.task_no ?? '', taskTitle: task?.title ?? '', projectName: project?.name ?? '',
      health: meta?.health ?? null, quality_gate_passed: Number(meta?.quality_gate_passed ?? 0) === 1,
    },
    steps: steps.map((s) => ({
      ...s,
      evidence: evidence.filter((e) => e.step_id === s.id).map((e) => ({
        ...e,
        fileUrl: e.path ? `/api/test/evidence/${encodeURIComponent(String(e.id))}/file` : '',
      })),
    })),
  };
}
