import { Router } from 'express';
import {
  JenkinsConfigError,
  clearJenkinsToken,
  getJenkinsConfigView,
  listJenkinsAudit,
  revealJenkinsToken,
  saveJenkinsConfig,
  testJenkinsProbes,
  type SaveJenkinsConfigInput,
} from '../services/jenkinsSettings';

/**
 * T06676（十一期 PRD-Jenkins CI/CD 集成 §7.4）：设置 → 数据 → Jenkins 的配置端点。
 *
 * - GET  /settings/jenkins：配置视图，Token 只回「是否已配置 + 掩码」；
 * - PUT  /settings/jenkins：保存；Token 不传=不改动，`clearToken:true` 才清空；
 * - POST /settings/jenkins/reveal：查看原文，必须 `confirm:true` 且写审计；
 * - POST /settings/jenkins/token/clear：显式清除 Token；
 * - GET  /settings/jenkins/audit：审计流水（写入即可读）。
 *
 * 错误口径：校验失败回 400 + `{error, kind}`，前端按 error 直接行内回显。
 */
export const jenkinsSettingsApi = Router();

function fail(res: import('express').Response, e: unknown): void {
  if (e instanceof JenkinsConfigError) {
    res.status(400).json({ error: e.message, kind: e.kind });
    return;
  }
  res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
}

jenkinsSettingsApi.get('/settings/jenkins', (_req, res) => {
  try {
    res.json(getJenkinsConfigView());
  } catch (e) {
    fail(res, e);
  }
});

jenkinsSettingsApi.put('/settings/jenkins', (req, res) => {
  try {
    res.json(saveJenkinsConfig((req.body ?? {}) as SaveJenkinsConfigInput));
  } catch (e) {
    fail(res, e);
  }
});

jenkinsSettingsApi.post('/settings/jenkins/test', async (req, res) => {
  try {
    res.json(await testJenkinsProbes((req.body ?? {}) as Parameters<typeof testJenkinsProbes>[0]));
  } catch (e) {
    fail(res, e);
  }
});

jenkinsSettingsApi.post('/settings/jenkins/reveal', (req, res) => {
  try {
    res.json(revealJenkinsToken(req.body?.confirm));
  } catch (e) {
    fail(res, e);
  }
});

jenkinsSettingsApi.post('/settings/jenkins/token/clear', (_req, res) => {
  try {
    res.json(clearJenkinsToken());
  } catch (e) {
    fail(res, e);
  }
});

jenkinsSettingsApi.get('/settings/jenkins/audit', (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    res.json({ rows: listJenkinsAudit(limit) });
  } catch (e) {
    fail(res, e);
  }
});
