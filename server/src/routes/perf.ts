import { Router } from 'express';
import { listPerfJmx, probePerfEnv } from '../services/PerfEnvService';
import { PerfRunError, createPerfRun, previewPerfRun } from '../services/PerfRunService';
import { PerfJmxSelftestError, selftestPerfJmx } from '../services/PerfJmxSelftest';
import { readPerfConfig } from '../services/PerfConfigService';
import { PerfWritebackError, writebackPerfRun } from '../services/PerfWritebackService';
import { perfRunHeader, perfRunReplay, subscribePerfRun } from '../services/PerfRunStreamService';
import { startSseKeepalive } from './sseKeepalive';
import { buildResultView, exportPerfReport, PerfReportError, type PerfReportFormat } from '../services/PerfReportService';
import { listPerfRuns, PerfHistoryError } from '../services/PerfHistoryService';
import { perfErrorHint } from '../services/PerfErrors';
import { PerfControlError, findRunningPerfRun, requestPerfStop } from '../services/PerfRunControlService';
import { getDb } from '../db/connection';
import { redactPerfValue } from '../services/PerfTokenService';
import { PerfProjectStateError } from '../services/PerfArchiveService'; // T06655：沉淀/归档项目只读错误

/**
 * T06630（PRD-JMeter性能测试卡片 §7.2）：/perf/env 环境探测。
 * 读接口统一直接返回环境体；失败 `{ error, code }`。
 */
export const perfApi = Router();

perfApi.get('/perf/env', async (req, res) => {
  const projectId = String(req.query.projectId ?? '').trim();
  try {
    const env = await probePerfEnv(projectId, String(req.query.force ?? '') === '1');
    res.json(env);
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_ENV_FAILED' });
  }
});

/** T06644：GET /perf/config?projectId= —— 只读配置默认值（门禁阈值 / 最小样本数），供卡片标记 override。 */
perfApi.get('/perf/config', (req, res) => {
  const projectId = String(req.query.projectId ?? '').trim();
  if (!projectId) return res.status(400).json({ error: 'projectId 不能为空', code: 'PERF_400_PROJECT_ID' });
  try {
    res.json(readPerfConfig(projectId));
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_CONFIG_FAILED' });
  }
});

/** T06633：GET /perf/jmx?projectId= —— 项目 JMX 清单 + phases 阶段映射。 */
perfApi.get('/perf/jmx', (req, res) => {
  const projectId = String(req.query.projectId ?? '').trim();
  if (!projectId) return res.status(400).json({ error: 'projectId 不能为空', code: 'PERF_400_PROJECT_ID' });
  try {
    const jmx = listPerfJmx(projectId);
    res.json({ ok: true, projectId, jmx, count: jmx.length });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_JMX_LIST_FAILED' });
  }
});

/** T06643：POST /perf/jmx/selftest —— 阶段②自检；失败码与提示直接可展示，不发压测请求。 */
perfApi.post('/perf/jmx/selftest', async (req, res) => {
  const projectId = String((req.body as { projectId?: unknown })?.projectId ?? '').trim();
  const jmxPath = String((req.body as { jmxPath?: unknown })?.jmxPath ?? '').trim();
  try {
    res.json(await selftestPerfJmx(projectId, jmxPath));
  } catch (e) {
    const err = e as PerfJmxSelftestError;
    const code = err.code ?? 'PERF_JMX_SELFTEST_FAILED';
    res.status(err.status ?? 500).json({ error: err.message, code, hint: err.hint ?? perfErrorHint(code) });
  }
});

/** SSE：订阅单次 run 的 perf.* 事件；断线重连补发最近 100 帧。 */
perfApi.get('/perf/run/stream', (req, res) => {
  const runId = String(req.query.runId ?? '').trim();
  const header = runId ? perfRunHeader(runId) : null;
  if (!runId) return res.status(400).json({ error: 'runId 不能为空', code: 'PERF_400_RUN_ID' });
  if (!header) return res.status(404).json({ error: '压测运行不存在', code: 'PERF_404_RUN' });
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  startSseKeepalive(res);
  const send = (event: string, payload: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  send('perf.job', { runId, mode: header.mode, status: header.status, stage: header.stage, stageIdx: header.stage_idx });
  for (const item of perfRunReplay(runId)) {
    if (item.event !== 'perf.job') send(item.event, item.payload);
  }
  const unsubscribe = subscribePerfRun(runId, send);
  req.on('close', unsubscribe);
  res.on('close', unsubscribe);
});

/** T06648（FR-6.7 / AC-24）：项目历史 run，按时间倒序 ≤ keep_count；只读，不重跑。 */
perfApi.get('/perf/runs', (req, res) => {
  try {
    res.json(listPerfRuns(String(req.query.projectId ?? ''), Number(req.query.limit ?? 10)));
  } catch (e) {
    if (e instanceof PerfHistoryError) {
      res.status(e.status).json({ error: e.message, code: e.code, ...(e.hint ? { hint: e.hint } : {}) });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_HISTORY_FAILED' });
  }
});

/** T06651（FR-4.5 / AC-15）：重进面板找回进行中的 run；不重跑、不重置阶段。 */
perfApi.get('/perf/run/running', (req, res) => {
  const projectId = String(req.query.projectId ?? '').trim();
  if (!projectId) return res.status(400).json({ error: 'projectId 不能为空', code: 'PERF_400_PROJECT_ID', hint: perfErrorHint('PERF_400_PROJECT') });
  try {
    res.json({ ok: true, projectId, run: findRunningPerfRun(projectId) });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_RUNNING_FAILED', hint: perfErrorHint('PERF_RUN_FAILED') });
  }
});

/** T06651（FR-4.4 / AC-13、AC-14）：中止请求只落标记，不谎称已回收。 */
perfApi.post('/perf/run/stop', (req, res) => {
  try {
    const receipt = requestPerfStop(String((req.body as { runId?: unknown })?.runId ?? ''));
    res.status(receipt.requested ? 202 : 200).json(receipt);
  } catch (e) {
    if (e instanceof PerfControlError) {
      res.status(e.status).json({ error: e.message, code: e.code, hint: e.hint || perfErrorHint(e.code) });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_STOP_FAILED', hint: perfErrorHint('PERF_RUN_FAILED') });
  }
});

/** T06653（FR-1.6 / AC-28）：配置快照只读出口，任何历史明文令牌都在出口二次脱敏。 */
perfApi.get('/perf/run/:id/config', (req, res) => {
  const runId = String(req.params.id ?? '').trim();
  const row = getDb().prepare(`SELECT config_snapshot FROM perf_runs WHERE id = ? AND deleted_at IS NULL`)
    .get(runId) as { config_snapshot?: string | null } | undefined;
  if (!row) return res.status(404).json({ error: '压测运行不存在', code: 'PERF_404_RUN' });
  let parsed: unknown = {};
  try { parsed = JSON.parse(String(row.config_snapshot ?? '{}')); } catch { parsed = { raw: String(row.config_snapshot ?? '') }; }
  res.json({ runId, config: redactPerfValue(parsed) });
});

/** T06647（PRD §6.6 / AC-23）：结果四块视图，只读同一份 run + endpoint 聚合。 */
perfApi.get('/perf/run/:id', (req, res) => {
  try {
    res.json(buildResultView(String(req.params.id ?? '')));
  } catch (e) {
    if (e instanceof PerfReportError) {
      res.status(e.status).json({ error: e.message, code: e.code, ...(e.hint ? { hint: e.hint } : {}) });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_REPORT_FAILED' });
  }
});

/** T06647 / FR-6.5：导出 md/csv/json，落 output/results 并回填 report_path。 */
perfApi.get('/perf/run/:id/report', (req, res) => {
  const format = String(req.query.format ?? 'md').toLowerCase() as PerfReportFormat;
  if (!['md', 'csv', 'json'].includes(format)) {
    return res.status(400).json({ error: 'format 仅支持 md/csv/json', code: 'PERF_400_FORMAT' });
  }
  try {
    const file = exportPerfReport(String(req.params.id ?? ''), format);
    const mime = format === 'md' ? 'text/markdown; charset=utf-8' : format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
    res.setHeader('X-Perf-Report-Path', encodeURIComponent(file.absolutePath));
    res.send(file.content);
  } catch (e) {
    if (e instanceof PerfReportError) {
      res.status(e.status).json({ error: e.message, code: e.code, ...(e.hint ? { hint: e.hint } : {}) });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_REPORT_FAILED' });
  }
});

/** T06640：回写真实缺陷为待办；超上限合并 1 条，7 天内同指纹去重。 */
perfApi.post('/perf/run/:id/writeback', (req, res) => {
  try {
    const result = writebackPerfRun(String(req.params.id ?? ''), {
      codes: (req.body?.threshold ?? req.body?.codes) as string[] | undefined,
      max: typeof req.body?.max === 'number' ? req.body.max : Number(req.body?.max ?? 50),
    });
    res.json(result);
  } catch (e) {
    if (e instanceof PerfProjectStateError) {
      res.status(e.status).json({ error: e.message, code: e.code, hint: e.hint || perfErrorHint(e.code) });
      return;
    }
    if (e instanceof PerfWritebackError) {
      res.status(e.status).json({ error: e.message, code: e.code, ...(e.hint ? { hint: e.hint } : {}) });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_WRITEBACK_FAILED' });
  }
});

perfApi.post('/perf/run', async (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.dryRun === true) {
      res.json(await previewPerfRun(body));
      return;
    }
    const row = await createPerfRun(body);
    res.status(201).json({ runId: row.id, run: row });
  } catch (e) {
    if (e instanceof PerfRunError) {
      res.status(e.status).json({ error: e.message, code: e.code, hint: e.hint ?? perfErrorHint(e.code) });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_RUN_FAILED' });
  }
});
