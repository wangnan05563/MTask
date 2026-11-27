/**
 * T06414 真实联调：C 通道 -> 豆包 CLI（真实账号）-> queue -> handle_result。
 * 隔离临时库/工作空间，不触碰生产 39877 数据。
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const TMP = `D:/tmp/t06414-real-${process.pid}`;
const DATA_DIR = join(TMP, 'data');
const WORKSPACE = join(TMP, 'workspace');
process.env.MTask_DATA_DIR = DATA_DIR;
console.log(`[t06414-real] start tmp=${TMP}`);

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, extra?: unknown) => {
  cond ? (pass += 1) : (fail += 1);
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}${cond || extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 4000)}`}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  mkdirSync(DATA_DIR, { recursive: true });
  mkdirSync(WORKSPACE, { recursive: true });

  const schema = await import('../../server/src/db/schema.ts');
  schema.initSchema();
  const conn = await import('../../server/src/db/connection.ts');
  const db = conn.getDb();
  const { cacheClear } = await import('../../server/src/util/ttl-cache.ts');
  const { TaskService } = await import('../../server/src/services/TaskService.ts');
  const policy = await import('../../server/src/services/DispatchPolicy.ts');
  const { PushDispatcher } = await import('../../server/src/services/PushDispatcher.ts');
  const { QueueService } = await import('../../server/src/services/QueueService.ts');
  const { AIService } = await import('../../server/src/services/AIService.ts');
  const { ConfigService } = await import('../../server/src/services/ConfigService.ts');
  const attempts = await import('../../server/src/services/DispatchAttempts.ts');

  const now = new Date().toISOString();
  const projectId = 'p-t06414-real';
  db.prepare(`INSERT OR IGNORE INTO projects (id, name, description, workspace_path, created_at, updated_at)
    VALUES (?, 'T06414 真实豆包 CLI 联调', '', ?, ?, ?)`).run(projectId, WORKSPACE, now, now);

  const cliCmd = process.env.DOUBAO_CLI_PATH;
  if (!cliCmd) throw new Error('缺少 DOUBAO_CLI_PATH');
  const cliJson = JSON.stringify({
    command: cliCmd,
    args: ['-p', '-', '--permission-mode', 'always_allow'],
    promptMode: 'stdin',
    cwd: 'project',
    output: 'text',
    timeoutMs: 120_000,
    probeArgs: ['--version'],
    successExitCodes: [0],
    maxOutputBytes: 1024 * 1024,
  });
  const toolId = 'p-t06414-real-doubao';
  db.prepare(`INSERT INTO ai_tools (id, name, type, purpose, endpoint, model, timeout_ms, enabled, cli_json, created_at, updated_at)
    VALUES (?, 'T06414 真实豆包 CLI', 'doubao-cli', 'develop', 'doubao://cli', '', 120000, 1, ?, ?, ?)`)
    .run(toolId, cliJson, now, now);
  cacheClear('aitools');

  const test = await ConfigService.testConnection(toolId);
  ok('真实豆包 CLI 安装/登录探针通过', test.ok && /登录状态有效/.test(test.message), test);

  policy.savePolicy({
    autoEnabled: true, defaultChannel: 'c', b0ToolId: '', cToolId: toolId,
    scopeProjectIds: [projectId], trigger: 'ready', intervalMs: 30000, cooldownMs: 60000,
    maxPerTick: 5, maxAttempts: 3, allowFallbackA: true, retentionDays: 30,
  });

  db.prepare(`INSERT INTO tasks (id, project_id, title, description, status, priority, created_at, updated_at, archived, ai_state, monitor_ready, shelved, dispatch_auto)
    VALUES (?, ?, ?, ?, 'todo', 'normal', ?, ?, 0, '', 1, 0, NULL)`)
    .run('cli-real', projectId, '只回复 OK', '只回复 OK，不要使用工具、不要执行任何命令、不要修改文件。', now, now);
  db.prepare('UPDATE tasks SET task_no = ? WHERE id = ?').run('TCLI-REAL', 'cli-real');

  const r = await PushDispatcher.dispatch('TCLI-REAL', 'c', { actor: 'manual' });
  ok('真实 C 通道受理为 running 且带 ticket', r.ok && r.channel === 'C' && r.state === 'running' && Boolean(r.attempts[0]?.ticket), r);
  const attempt = attempts.listAttempts({ taskNo: 'TCLI-REAL', limit: 5 })[0];
  ok('真实 C 通道审计落 queue/job', attempt?.channel === 'C' && Boolean(attempt.queue_id && attempt.job_id), attempt);
  const queue = r.attempts[0]?.queueId ? QueueService.getById(r.attempts[0].queueId) : null;
  ok('真实 C 通道复用 dispatch 队列', queue?.kind === 'dispatch', queue);

  let job = r.attempts[0]?.jobId ? QueueService.getJob(r.attempts[0].jobId) : null;
  for (let i = 0; i < 240 && job?.status !== 'success' && job?.status !== 'failed'; i += 1) {
    await sleep(500);
    await QueueService.pollPending(AIService.buildPoller());
    job = r.attempts[0]?.jobId ? QueueService.getJob(r.attempts[0].jobId) : null;
  }
  ok('真实豆包 CLI queue_job 收敛 success', job?.status === 'success', job);
  const task = TaskService.getById('cli-real');
  ok('真实豆包 CLI 回执写入 handle_result', Boolean(task?.handle_result?.includes('OK')), task?.handle_result?.slice(0, 800));
  ok('真实回执标注豆包 CLI 通道', Boolean(task?.handle_result?.includes('通道：豆包 CLI')), task?.handle_result?.slice(-400));

  console.log(`[t06414-real] pass=${pass} fail=${fail} tmp=${TMP}`);
  conn.closeDb();
  if (fail > 0) process.exitCode = 1;
  if (process.env.KEEP_TMP !== '1') rmSync(TMP, { recursive: true, force: true });
}

main().catch((e) => {
  console.error('[t06414-real] fatal', e);
  process.exitCode = 1;
});


