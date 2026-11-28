import { getDb } from '../../db/connection.js';
import { JenkinsClient, JenkinsApiError } from './client.js';
import { getJenkinsConfigView, recordJenkinsAudit } from '../jenkinsSettings.js';
import type { JobRow } from './jobs.js';

/**
 * T06684（十一期 FR-7 / FR-9 / AC-28）：孤儿 Job 定时对账。
 *
 * 只在「配置已保存且健康」时执行；Jenkins 侧 404 的本地 active Job 标记 `unknown`，
 * 写一条 `JENKINS_JOB_NOT_FOUND` 审计，但绝不自动删除本地历史。
 */

const RECONCILE_INTERVAL_MS = 15 * 60 * 1000;

export interface ReconcileResult {
  skipped: boolean;
  scanned: number;
  orphaned: number;
  errors: number;
  items: Array<{ jobId: string; jobFullName: string; result: 'active' | 'orphaned' | 'error'; message?: string }>;
}

export async function reconcileJenkinsJobs(): Promise<ReconcileResult> {
  const view = getJenkinsConfigView();
  if (!view.configured || !view.healthy) {
    return { skipped: true, scanned: 0, orphaned: 0, errors: 0, items: [] };
  }
  const client = new JenkinsClient();
  const rows = getDb().prepare(`SELECT * FROM jenkins_jobs WHERE deleted_at IS NULL ORDER BY updated_at ASC`).all() as JobRow[];
  const items: ReconcileResult['items'] = [];
  let orphaned = 0;
  let errors = 0;
  for (const row of rows) {
    try {
      const exists = await client.jobExists(row.job_full_name);
      if (!exists) {
        if (row.status !== 'unknown') {
          const timestamp = new Date().toISOString();
          getDb().prepare(`UPDATE jenkins_jobs SET status='unknown', updated_at=? WHERE id=?`).run(timestamp, row.id);
          recordJenkinsAudit('job.reconcile', row.job_full_name, {
            code: 'JENKINS_JOB_NOT_FOUND', previousStatus: row.status, action: 'marked-unknown',
          });
        }
        orphaned += 1;
        items.push({ jobId: row.id, jobFullName: row.job_full_name, result: 'orphaned' });
      } else {
        items.push({ jobId: row.id, jobFullName: row.job_full_name, result: 'active' });
      }
    } catch (e) {
      errors += 1;
      const message = e instanceof JenkinsApiError ? `${e.code}: ${e.message}` : (e as Error).message;
      items.push({ jobId: row.id, jobFullName: row.job_full_name, result: 'error', message });
    }
  }
  return { skipped: false, scanned: rows.length, orphaned, errors, items };
}

let timer: NodeJS.Timeout | null = null;

/** 启动对账定时器；重复调用幂等。首次延迟一轮，避免与启动维护抢事件循环。 */
export function startJenkinsReconciler(intervalMs = RECONCILE_INTERVAL_MS): void {
  if (timer) return;
  timer = setInterval(() => {
    void reconcileJenkinsJobs().catch((e) => {
      console.warn('[jenkins] reconcile failed:', e instanceof Error ? e.message : e);
    });
  }, intervalMs);
  timer.unref?.();
}
