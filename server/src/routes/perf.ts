import { Router } from 'express';
import { probePerfEnv } from '../services/PerfEnvService';
import { createPerfRun, PerfRunError } from '../services/PerfRunService';
import { perfRunHeader, perfRunReplay, subscribePerfRun } from '../services/PerfRunStreamService';
import { startSseKeepalive } from './sseKeepalive';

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

/** 发起压测：只校验并落 queued run，执行由阶段机/引擎接管（T06634/T06635）。 */
perfApi.post('/perf/run', async (req, res) => {
  try {
    const row = await createPerfRun((req.body ?? {}) as Record<string, unknown>);
    res.status(201).json({ runId: row.id, run: row });
  } catch (e) {
    if (e instanceof PerfRunError) {
      res.status(e.status).json({ error: e.message, code: e.code, ...(e.hint ? { hint: e.hint } : {}) });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : String(e), code: 'PERF_RUN_FAILED' });
  }
});
