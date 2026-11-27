/**
 * T06414 验收：派发链路集成豆包 CLI。
 *
 * 全部在隔离临时库/临时工作空间中跑，不触碰真实 MTask 数据：
 * - 豆包 CLI 适配器的安装探针、`auth status --verify` 登录探针、stdin prompt；
 * - C 通道派发 -> queue(kind=dispatch) -> poll -> handle_result 回写；
 * - 自动通道 B0 缺失时走豆包 CLI，且平台偏好 doubao-cli 能被候选查询捞到；
 * - 认证失效、未安装、无工作空间三类错误映射；
 * - 策略只允许 doubao-cli 工具进入 C，不允许 CodeBuddy 工具误配；
 * - 前端命名表/策略面板/派发菜单有 C 锚点。
 *
 * 运行：npm run verify:t06414
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TMP = `D:/tmp/t06414-${process.pid}`;
const DATA_DIR = join(TMP, 'data');
const WORKSPACE = join(TMP, 'workspace');
process.env.MTask_DATA_DIR = DATA_DIR;
console.log(`[t06414] start tmp=${TMP}`);
process.on('uncaughtException', (e) => console.error('[t06414] uncaught', e));
process.on('unhandledRejection', (e) => console.error('[t06414] unhandled', e));

let pass = 0;
let fail = 0;
const lines: string[] = [];
let closeDb: (() => void) | null = null;
const ok = (name: string, cond: boolean, extra?: unknown) => {
  cond ? (pass += 1) : (fail += 1);
  lines.push(`[${cond ? 'PASS' : 'FAIL'}] ${name}${cond || extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 3000)}`}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeCliScript(): string {
  return `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const mode = process.env.FAKE_DOUBAO_MODE || 'ok';
if (args.includes('--version')) {
  console.log('doubao 2.38.4-fake');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  if (mode === 'login') {
    console.error('login_required: 当前未登录，请运行 doubao login 登录');
    process.exit(4);
  }
  console.log('logged_in: fake account');
  process.exit(0);
}
const pIndex = args.indexOf('-p');
if (pIndex >= 0) {
  const prompt = args[pIndex + 1] === '-'
    ? fs.readFileSync(0, 'utf8')
    : String(args[pIndex + 1] || '');
  if (mode === 'login') {
    console.error('login_required: 当前未登录，请运行 doubao login 登录');
    process.exit(4);
  }
  fs.writeFileSync(process.env.FAKE_DOUBAO_MARKER || '${join(TMP, 'marker.txt').replace(/\\/g, '\\\\')}', prompt);
  console.log('FAKE-DOUBAO-CONTENT');
  console.log('task-prompt-has-title=' + prompt.includes('任务-cli-ok'));
  process.exit(0);
}
console.error('fake doubao: unsupported args ' + JSON.stringify(args));
process.exit(2);
`;
}

async function main() {
  mkdirSync(DATA_DIR, { recursive: true });
  mkdirSync(WORKSPACE, { recursive: true });
  const fakeCli = join(TMP, 'fake-doubao.cjs');
  writeFileSync(fakeCli, fakeCliScript(), 'utf8');

  const schema = await import('../../server/src/db/schema.ts');
  schema.initSchema();
  const conn = await import('../../server/src/db/connection.ts');
  const db = conn.getDb();
  closeDb = () => conn.closeDb();
  const { cacheClear } = await import('../../server/src/util/ttl-cache.ts');
  const { TaskService } = await import('../../server/src/services/TaskService.ts');
  const policy = await import('../../server/src/services/DispatchPolicy.ts');
  const { DispatchScheduler } = await import('../../server/src/services/DispatchScheduler.ts');
  const { PushDispatcher } = await import('../../server/src/services/PushDispatcher.ts');
  const { QueueService } = await import('../../server/src/services/QueueService.ts');
  const { AIService } = await import('../../server/src/services/AIService.ts');
  const { ConfigService } = await import('../../server/src/services/ConfigService.ts');
  const attempts = await import('../../server/src/services/DispatchAttempts.ts');

  const now = new Date().toISOString();
  const projectId = 'p-t06414';
  db.prepare(`INSERT OR IGNORE INTO projects (id, name, description, workspace_path, created_at, updated_at)
    VALUES (?, 'T06414 豆包 CLI 测试', '', ?, ?, ?)`).run(projectId, WORKSPACE, now, now);

  const cliJson = JSON.stringify({
    command: fakeCli,
    args: ['-p', '-', '--permission-mode', 'always_allow'],
    promptMode: 'stdin',
    cwd: 'project',
    output: 'markdown',
    timeoutMs: 5000,
    probeArgs: ['--version'],
    successExitCodes: [0],
    maxOutputBytes: 1024 * 1024,
  });
  const toolId = 'p-t06414-doubao';
  db.prepare(`INSERT INTO ai_tools (id, name, type, purpose, endpoint, model, timeout_ms, enabled, cli_json, created_at, updated_at)
    VALUES (?, 'T06414 假豆包 CLI', 'doubao-cli', 'develop', 'doubao://cli', '', 5000, 1, ?, ?, ?)`)
    .run(toolId, cliJson, now, now);
  cacheClear('aitools');

  const mkTask = (id: string, patch: Partial<Record<'monitor_ready' | 'dispatch_auto' | 'monitor_preferred_platform' | 'ai_state', string | number | null>> = {}) => {
    db.prepare(`INSERT INTO tasks (id, project_id, title, status, priority, created_at, updated_at, archived, ai_state, monitor_ready, shelved, dispatch_auto, monitor_preferred_platform)
      VALUES (?, ?, ?, 'todo', 'normal', ?, ?, 0, ?, ?, 0, ?, ?)`)
      .run(id, projectId, `任务-${id}`, now, now, patch.ai_state ?? '', patch.monitor_ready ?? 0, patch.dispatch_auto ?? null, patch.monitor_preferred_platform ?? null);
    db.prepare('UPDATE tasks SET task_no = ? WHERE id = ?').run(`T${id.toUpperCase()}`, id);
  };

  // ---- 工具配置/安装/登录探针 ----
  const test = await ConfigService.testConnection(toolId);
  ok('豆包 CLI 安装探针 --version 成功', test.ok && /登录状态有效/.test(test.message), test);
  const listed = ConfigService.list().find((t) => t.id === toolId);
  ok('豆包 CLI 工具在模型管理中可见', listed?.type === 'doubao-cli' && listed?.enabled === true, listed);

  policy.savePolicy({
    autoEnabled: true, defaultChannel: 'c', b0ToolId: '', cToolId: toolId,
    scopeProjectIds: [projectId], trigger: 'ready', intervalMs: 30000, cooldownMs: 60000,
    maxPerTick: 5, maxAttempts: 3, allowFallbackA: true, retentionDays: 30,
  });
  const view = policy.readConfigView();
  ok('C 状态卡识别工具', view.c.configured && view.c.toolId === toolId, view.c);
  ok('默认通道 c 可运行', view.runnable && view.defaultChannel === 'c', { runnable: view.runnable, reason: view.blockedReason });
  let wrongTool = '';
  const b0Tool = 'p-t06414-codebuddy';
  db.prepare(`INSERT INTO ai_tools (id, name, type, purpose, endpoint, model, timeout_ms, enabled, created_at, updated_at)
    VALUES (?, 'T06414 假网关', 'codebuddy-gateway', 'develop', 'http://127.0.0.1:9', 'codebuddy', 3000, 1, ?, ?)`).run(b0Tool, now, now);
  cacheClear('aitools');
  try { policy.savePolicy({ cToolId: b0Tool }); } catch (e) { wrongTool = e instanceof Error ? e.message : String(e); }
  ok('C 工具类型校验拒绝 codebuddy-gateway', wrongTool.includes('不是豆包 CLI'), wrongTool);
  // 恢复正确工具
  policy.savePolicy({ cToolId: toolId });

  // ---- C 通道完整链路 ----
  mkTask('cli-ok', { monitor_ready: 1 });
  const before = attempts.listAttempts({ taskNo: 'TCLI-OK', limit: 5 }).length;
  const r = await PushDispatcher.dispatch('TCLI-OK', 'c', { actor: 'manual' });
  ok('C 通道受理为 running 且带 ticket', r.ok && r.channel === 'C' && r.state === 'running' && Boolean(r.attempts[0]?.ticket), r);
  const attempt = attempts.listAttempts({ taskNo: 'TCLI-OK', limit: 5 })[0];
  ok('C 审计落 channel=C / queue / job', attempt?.channel === 'C' && Boolean(attempt.queue_id && attempt.job_id), attempt);
  ok('C 审计数量 +1', attempts.listAttempts({ taskNo: 'TCLI-OK', limit: 5 }).length === before + 1);
  const queue = r.attempts[0]?.queueId ? QueueService.getById(r.attempts[0].queueId) : null;
  ok('C 复用内部 dispatch 队列', queue?.kind === 'dispatch', queue);

  // 等待假 CLI 写完、poller 收口（最多 2 秒，避免单次 300ms 在慢机器上抖动）
  let job = r.attempts[0]?.jobId ? QueueService.getJob(r.attempts[0].jobId) : null;
  for (let i = 0; i < 10 && job?.status !== 'success' && job?.status !== 'failed'; i += 1) {
    await sleep(200);
    await QueueService.pollPending(AIService.buildPoller());
    job = r.attempts[0]?.jobId ? QueueService.getJob(r.attempts[0].jobId) : null;
  }
  ok('C queue_job 收敛 success', job?.status === 'success', job);
  const task = TaskService.getById('cli-ok');
  ok('C 回执写入 handle_result', Boolean(task?.handle_result?.includes('FAKE-DOUBAO-CONTENT')), task?.handle_result?.slice(0, 500));
  ok('C 回执标注豆包 CLI 通道', Boolean(task?.handle_result?.includes('通道：豆包 CLI')), task?.handle_result?.slice(-300));
  const promptMarker = join(TMP, 'marker.txt');
  const prompt = (await import('node:fs')).readFileSync(promptMarker, 'utf8');
  ok('C 把任务正文经 stdin 传给豆包 CLI', prompt.includes('任务-cli-ok') && prompt.includes('cli-ok'), prompt.slice(0, 300));

  // ---- 自动链路：B0 未配置 -> C ----
  policy.savePolicy({ defaultChannel: 'auto', b0ToolId: '', cToolId: toolId });
  mkTask('cli-auto', { monitor_ready: 1, monitor_preferred_platform: 'doubao-cli' });
  const cands = DispatchScheduler.candidates({ projectId, limit: 20 });
  ok('候选查询允许 doubao-cli 平台偏好', cands.some((c) => c.id === 'cli-auto'), cands.map((c) => `${c.id}:${c.monitor_preferred_platform}`));
  const auto = await DispatchScheduler.tick({ force: true });
  ok('自动 tick 成功派发 C', auto.success >= 1 && auto.results.some((x) => x.channel === 'C' && x.ok), auto.results);
  await sleep(300);
  await QueueService.pollPending(AIService.buildPoller());
  ok('自动 tick 返回 C 结果', auto.results.some((x) => x.taskNo === 'TCLI-AUTO' && x.channel === 'C'), auto.results);

  // ---- 认证失效：poller 归一化提示 ----
  const loginTool = 'p-t06414-login';
  const loginCliJson = JSON.stringify({
    ...JSON.parse(cliJson),
    env: { FAKE_DOUBAO_MODE: 'login', FAKE_DOUBAO_MARKER: join(TMP, 'login-marker.txt') },
  });
  db.prepare(`INSERT INTO ai_tools (id, name, type, purpose, endpoint, model, timeout_ms, enabled, cli_json, created_at, updated_at)
    VALUES (?, 'T06414 未登录豆包', 'doubao-cli', 'develop', 'doubao://cli', '', 5000, 1, ?, ?, ?)`)
    .run(loginTool, loginCliJson, now, now);
  cacheClear('aitools');
  policy.savePolicy({ defaultChannel: 'c', cToolId: loginTool });
  mkTask('cli-login', { monitor_ready: 1 });
  const loginDispatch = await PushDispatcher.dispatch('TCLI-LOGIN', 'c', { actor: 'manual' });
  ok('未登录工具仍可提交，由 poller 收口', loginDispatch.ok && loginDispatch.state === 'running', loginDispatch);
  let loginJob = loginDispatch.attempts[0]?.jobId ? QueueService.getJob(loginDispatch.attempts[0].jobId) : null;
  for (let i = 0; i < 10 && loginJob?.status !== 'failed' && loginJob?.status !== 'success'; i += 1) {
    await sleep(200);
    await QueueService.pollPending(AIService.buildPoller());
    loginJob = loginDispatch.attempts[0]?.jobId ? QueueService.getJob(loginDispatch.attempts[0].jobId) : null;
  }
  ok('未登录错误带 doubao login 修复提示', Boolean(loginJob?.error?.includes('豆包 CLI 未登录') && loginJob.error.includes('doubao login')), loginJob);
  const loginTask = TaskService.getById('cli-login');
  ok('未登录任务未写入成功回执', !loginTask?.handle_result, loginTask?.handle_result);

  // ---- 未安装：提交期报错 + 错误码 ----
  policy.savePolicy({ defaultChannel: 'c', cToolId: toolId });
  const missingTool = 'p-t06414-missing';
  db.prepare(`INSERT INTO ai_tools (id, name, type, purpose, endpoint, model, timeout_ms, enabled, cli_json, created_at, updated_at)
    VALUES (?, 'T06414 未安装豆包', 'doubao-cli', 'develop', 'doubao://cli', '', 5000, 1, ?, ?, ?)`)
    .run(missingTool, JSON.stringify({ command: join(TMP, 'not-exist-doubao.cjs'), args: ['-p', '-'], promptMode: 'stdin', cwd: 'project', timeoutMs: 5000 }), now, now);
  cacheClear('aitools');
  policy.savePolicy({ cToolId: missingTool });
  mkTask('cli-missing', { monitor_ready: 1 });
  const missing = await PushDispatcher.dispatch('TCLI-MISSING', 'c', { actor: 'manual' });
  ok('未安装映射 C_NOT_INSTALLED', missing.code === 'C_NOT_INSTALLED' && !missing.ok, missing);

  // ---- 无工作空间：适配器拒绝在服务目录执行 ----
  db.prepare("UPDATE projects SET workspace_path = '' WHERE id = ?").run(projectId);
  policy.savePolicy({ cToolId: toolId });
  mkTask('cli-no-workspace');
  const noWs = await PushDispatcher.dispatch('TCLI-NO-WORKSPACE', 'c', { actor: 'manual' });
  ok('无工作空间映射 C_WORKSPACE_MISSING', noWs.code === 'C_WORKSPACE_MISSING' && !noWs.ok, noWs);
  db.prepare('UPDATE projects SET workspace_path = ? WHERE id = ?').run(WORKSPACE, projectId);

  // ---- 源码锚点 ----
  const fs = await import('node:fs');
  const adapterSrc = fs.readFileSync(join(process.cwd(), 'server/src/adapters/doubaoCli.ts'), 'utf8');
  const menuSrc = fs.readFileSync(join(process.cwd(), 'web/src/components/DispatchMenu.tsx'), 'utf8');
  const channelSrc = fs.readFileSync(join(process.cwd(), 'web/src/ui/dispatchChannel.ts'), 'utf8');
  const policyPanelSrc = fs.readFileSync(join(process.cwd(), 'web/src/pages/DispatchPolicyPanel.tsx'), 'utf8');
  ok('适配器使用 auth status --verify', adapterSrc.includes('auth') && adapterSrc.includes('status') && adapterSrc.includes('--verify'));
  ok('适配器默认 stdin 传正文', adapterSrc.includes("['-p', '-', '--permission-mode'") || adapterSrc.includes('promptMode: \'stdin\''));
  ok('派发菜单有豆包 CLI 入口', menuSrc.includes("key: 'c'") && menuSrc.includes('豆包 CLI'));
  ok('前端命名表包含 C', channelSrc.includes("C: {") && channelSrc.includes("C_NOT_INSTALLED"));
  ok('策略面板有 C 工具选择与测试', policyPanelSrc.includes("cToolId") && policyPanelSrc.includes("test('c')"));

  console.log(lines.join('\n'));
  console.log(`\n[t06414] pass=${pass} fail=${fail}`);
  if (fail) process.exitCode = 1;
}

main()
  .catch((e) => {
    fail += 1;
    lines.push(`[FAIL] 验收脚本异常：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    console.error(lines.join('\n'));
    console.error(`\n[t06414] pass=${pass} fail=${fail}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    try { closeDb?.(); } catch { /* ignore */ }
    await sleep(80);
    try { rmSync(TMP, { recursive: true, force: true }); } catch { /* Windows 占用时保留 */ }
  });
