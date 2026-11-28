import { Router } from 'express';
import { probePerfEnv } from '../services/PerfEnvService';
import { createPerfRun, PerfRunError } from '../services/PerfRunService';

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
