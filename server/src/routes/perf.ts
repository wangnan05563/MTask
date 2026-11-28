import { Router } from 'express';
import { probePerfEnv } from '../services/PerfEnvService';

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
