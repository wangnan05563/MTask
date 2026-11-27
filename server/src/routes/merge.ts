import { Router, type Response } from 'express';
import { MergeError, confirmMerge, listMergeLogs, previewMerge } from '../services/MergeService';

/** T01115：AI 合并预览 / 确认 / 审计（挂载到 /api/merge）。 */
export const mergeApi = Router();

function sendMergeError(res: Response, e: unknown): void {
  if (e instanceof MergeError) {
    res.status(e.statusCode).json({ error: e.message, ...e.payload });
    return;
  }
  res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
}

mergeApi.post('/preview', async (req, res) => {
  try {
    res.json(await previewMerge((req.body ?? {}) as Record<string, unknown>));
  } catch (e) {
    sendMergeError(res, e);
  }
});

mergeApi.post('/confirm', (req, res) => {
  try {
    res.status(201).json(confirmMerge((req.body ?? {}) as Record<string, unknown>));
  } catch (e) {
    sendMergeError(res, e);
  }
});

mergeApi.get('/logs', (req, res) => {
  try {
    const raw = Number(req.query.limit ?? 50);
    res.json(listMergeLogs(Number.isFinite(raw) ? raw : 50));
  } catch (e) {
    sendMergeError(res, e);
  }
});
