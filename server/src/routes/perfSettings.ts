/**
 * T06639（PRD §5.4 / FR-1.7）：「设置 → JMeter」环境配置读写。
 * GET 只读视图 + PUT 保存；配置默认值仍来自 jmeter-config.yml，本路由不提供写 yml 的入口。
 */
import { Router } from 'express';
import {
  PerfSettingsError,
  getPerfEnvSettings,
  readPerfConfigSummary,
  savePerfEnvSettings,
} from '../services/PerfSettingsService';

export const perfSettingsApi = Router();

function fail(res: import('express').Response, e: unknown): void {
  if (e instanceof PerfSettingsError) {
    res.status(e.status).json({ error: e.message, kind: e.kind });
    return;
  }
  res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
}

perfSettingsApi.get('/settings/perf', (req, res) => {
  try {
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    const view = getPerfEnvSettings(projectId);
    res.json({ ...view, configSummary: readPerfConfigSummary(projectId) });
  } catch (e) {
    fail(res, e);
  }
});

perfSettingsApi.put('/settings/perf', (req, res) => {
  try {
    const projectId = typeof req.query.projectId === 'string'
      ? req.query.projectId
      : (typeof req.body?.projectId === 'string' ? req.body.projectId : undefined);
    const view = savePerfEnvSettings((req.body ?? {}) as Record<string, unknown>, projectId);
    res.json({ ...view, configSummary: readPerfConfigSummary(projectId) });
  } catch (e) {
    fail(res, e);
  }
});
