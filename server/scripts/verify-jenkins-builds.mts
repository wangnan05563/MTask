/**
 * T06690~T06699 服务级端到端验证（隔离数据库 + 假 Jenkins HTTP 服务）。
 *
 * 运行：npx tsx server/scripts/verify-jenkins-builds.mts
 * 覆盖：触发 → queue → 构建号 → running → success；wfapi/日志脱敏；queue 中止；
 *       running 中止（stopCalls=1）；KPI；审计计数。
 * 不覆盖：真实 Jenkins 写入、浏览器 UI 交互、Playwright 视觉回归（需真实环境）。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MTask_DATA_DIR = mkdtempSync(join(tmpdir(), 'mtask-jenkins-builds-'));
const schema = await import('../src/db/jenkinsSchema.ts');
schema.ensureJenkinsSchema();
const settings = await import('../src/services/jenkinsSettings.ts');
const { getDb } = await import('../src/db/connection.ts');
const builds = await import('../src/services/jenkins/builds.ts');
const jobs = await import('../src/services/jenkins/jobs.ts');

let buildResult: string | null = null;
let stopCalls = 0;
let cancelCalls = 0;
let triggerCalls = 0;
let buildStartedAt = Date.now();
const logBody = ['[Pipeline] { (代码拉取)'].concat(
  Array.from({ length: 510 }, (_, i) => `line-${i}`),
  ['token=supersecret', 'password: hunter2', 'Authorization: Basic dTp0', 'Bearer abcdef123', '--token abc123', '{"token":"json-secret"}'],
).join('\n');
const server = http.createServer((req, res) => {
  const url = req.url ?? '';
  const json = (status: number, obj: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const text = (status: number, body: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'text/plain', ...headers });
    res.end(body);
  };
  if (url === '/crumbIssuer/api/json') return json(200, { crumbRequestField: 'Jenkins-Crumb', crumb: 'abc' });
  if (url.startsWith('/job/MTask-demo-dev/buildWithParameters')) {
    triggerCalls += 1;
    // 真实 Jenkins 契约：201 + Location + 空 body；不再依赖响应体传队列地址。
    res.writeHead(201, { location: '/queue/item/7/' });
    res.end('');
    return undefined;
  }
  if (url.startsWith('/queue/item/7/api/json')) return json(200, { executable: { number: 42 } });
  if (url.startsWith('/job/MTask-demo-dev/42/api/json')) {
    return json(200, {
      number: 42, result: buildResult, building: buildResult === null,
      duration: buildResult ? 1234 : 0, timestamp: buildStartedAt,
      url: 'http://jenkins.local/job/MTask-demo-dev/42/',
      artifacts: [{ fileName: 'demo.zip', relativePath: 'dist/demo.zip' }],
    });
  }
  if (url.startsWith('/job/MTask-demo-dev/42/wfapi/describe')) {
    return json(200, { stages: [
      { name: '代码拉取', status: 'SUCCESS', durationMillis: 1000 },
      { name: 'Maven 打包', status: buildResult === 'FAILURE' ? 'FAILED' : 'SUCCESS', durationMillis: 800 },
    ] });
  }
  if (url.startsWith('/job/MTask-demo-dev/42/logText/progressiveText')) {
    const start = Number(new URL(url, 'http://localhost').searchParams.get('start') ?? 0);
    const body = start === 0 ? logBody : '';
    return text(200, body, { 'x-text-size': String(Buffer.byteLength(logBody, 'utf8')) });
  }
  if (url.startsWith('/job/MTask-demo-dev/42/consoleText')) return text(200, logBody);
  if (url.startsWith('/job/MTask-demo-dev/42/stop')) { stopCalls += 1; return text(200, 'ok'); }
  if (url.startsWith('/queue/cancelItem')) { cancelCalls += 1; return text(200, 'ok'); }
  return json(404, {});
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
settings.saveJenkinsConfig({ url: base, username: 'u', token: 't', nodeLabel: 'windows', jobPrefix: 'MTask-', workspaceRoot: 'C:/ws', defaultBranch: 'main', timeoutSec: 600, pollSec: 5 });
const probeHash = settings.computeProbeHash({
  url: base, username: 'u', token: 't', nodeLabel: 'windows', jobPrefix: 'MTask-',
  workspaceRoot: 'C:/ws', defaultBranch: 'main', timeoutSec: 600, pollSec: 5,
});
settings.markJenkinsProbeResult(probeHash, true);

const now = new Date().toISOString();
const db = getDb();
db.prepare(`INSERT INTO jenkins_jobs (id, product_id, product_name, environment, job_name, job_full_name, repo_url, branch,
  install_dir, script_path, node_label, template, stages_json, config_xml, status, created_at, updated_at)
  VALUES ('j-demo', 'p', 'Demo', 'dev', 'MTask-demo-dev', 'MTask-demo-dev', 'https://git.example/demo.git', 'main',
  'C:/deploy/demo', '', 'windows', 'served', ?, '<flow-definition/>', 'idle', ?, ?)`).run(
  JSON.stringify({ code: true, maven: true, sonar: true, backup: true, upload: true, config: true, redis: true, zk: true, serve: true }), now, now,
);

const b1 = await builds.triggerBuild('j-demo', { idempotencyKey: 'idem-1' });
assert.equal(b1.status, 'queue');
assert.equal(b1.queueId, '7');
assert.equal(triggerCalls, 1);
const b1Replay = await builds.triggerBuild('j-demo', { idempotencyKey: 'idem-1' });
assert.equal(b1Replay.id, b1.id, '同一幂等键必须返回同一条构建');
assert.equal(triggerCalls, 1, '同一幂等键不能重复排队');
assert.equal((db.prepare(`SELECT status FROM jenkins_jobs WHERE id='j-demo'`).get() as any).status, 'queue');
assert.ok((db.prepare(`SELECT COUNT(*) AS n FROM jenkins_audit WHERE event='build.trigger'`).get() as any).n >= 1);

const running = await builds.pollBuild(b1.id);
assert.equal(running.buildNumber, 42);
assert.equal(running.status, 'running');
assert.equal(running.stages.length, 2);

buildResult = 'SUCCESS';
const done = await builds.pollBuild(b1.id);
assert.equal(done.status, 'success');
assert.equal(done.durationMs, 1234);
assert.equal(new Date(done.finishedAt as string).getTime(), buildStartedAt + 1234);
assert.equal((db.prepare(`SELECT status FROM jenkins_jobs WHERE id='j-demo'`).get() as any).status, 'success');
const artifacts = builds.listBuildArtifacts(b1.id);
assert.equal(artifacts.length, 1);
assert.equal(artifacts[0].name, 'demo.zip');
assert.ok(artifacts[0].url.endsWith('/artifact/dist/demo.zip'));

const log = await builds.getBuildLog(b1.id);
assert.equal(log.logLineCount, 500);
assert.ok(log.logStartLine > 1);
assert.ok(log.redactedCount >= 6);
assert.ok(!log.logTail.includes('supersecret'), 'token= 值必须脱敏');
assert.ok(!log.logTail.includes('hunter2'), 'password: 值必须脱敏');
assert.ok(!log.logTail.includes('abcdef123'), 'Bearer 值必须脱敏');
assert.ok(!log.logTail.includes('abc123'), '--token 值必须脱敏');
assert.ok(!log.logTail.includes('json-secret'), 'JSON token 值必须脱敏');
assert.ok(log.logTail.includes('Bearer ***'), 'Bearer 前缀应保留并替换值');
assert.ok(log.logTail.includes('--token ***'), 'CLI Token 前缀应保留并替换值');

const configXml = jobs.buildPipelineConfigXml('pipeline { }', 'demo', {
  branch: 'main', environment: 'dev',
  stageEnabled: { code: true, maven: true, sonar: true, backup: true, upload: true, config: true, redis: true, zk: true, serve: true },
});
assert.ok(configXml.includes('<properties>'));
for (const name of ['GIT_BRANCH', 'DEPLOY_ENVIRONMENT', 'FORCE_OVERWRITE', 'SKIP_CODE_PULL', 'SKIP_MAVEN_BUILD', 'SKIP_SONAR', 'SKIP_BACKUP', 'SKIP_UPLOAD', 'SKIP_CONFIG_REPLACE', 'SKIP_REDIS', 'SKIP_ZOOKEEPER', 'SKIP_BEMP_SERVED']) {
  assert.ok(configXml.includes(`<name>${name}</name>`), `config.xml 缺少参数 ${name}`);
}

const b2 = await builds.triggerBuild('j-demo');
await builds.abortBuild(b2.id);
assert.equal(cancelCalls, 1);
assert.equal((await builds.getBuildById(b2.id)).status, 'aborted');

const b3 = await builds.triggerBuild('j-demo');
buildResult = null;
const running3 = await builds.pollBuild(b3.id);
assert.equal(running3.status, 'running');
const abortRequested = await builds.abortBuild(b3.id);
assert.equal(stopCalls, 1);
assert.equal(abortRequested.status, 'running');
assert.ok(abortRequested.abortRequestedAt);
buildResult = 'ABORTED';
const abortDone = await builds.pollBuild(b3.id);
assert.equal(abortDone.status, 'aborted');

const list = builds.listBuilds({ jobId: 'j-demo' });
assert.equal(list.builds.length, 3);
assert.equal(list.kpi.total, 3);
assert.equal(list.kpi.success, 1);
assert.equal(list.kpi.aborted, 2);
assert.equal(list.kpi.avgDurationMs, 1234);
const audit = builds.listBuildAudit({ event: 'build.abort', target: 'MTask-demo-dev' });
assert.equal(audit.length, 2);

server.close();
console.log(JSON.stringify({ ok: true, queueId: b1.queueId, stages: done.stages.length, final: done.status,
  logLines: log.logLineCount, redacted: log.redactedCount, abort: (await builds.getBuildById(b3.id)).status,
  kpi: list.kpi, stopCalls }, null, 2));
