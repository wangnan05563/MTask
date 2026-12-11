// T06484 门禁脚本：任务详情关联「测试运行」区块与专属监控入口（PRD AC-13、FR-MON-02）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-task-detail.mts
import { readFileSync } from 'node:fs';

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};

const drawer = readFileSync('web/src/components/TaskDetailDrawer.tsx', 'utf8');
const deep = readFileSync('web/src/ui/testDeepLink.ts', 'utf8');
check('任务详情拉取 monitor 聚合', drawer.includes('/monitor?testType=ui'));
check('非测试任务 404 静默隐藏', drawer.includes('.catch(() => { if (alive) setTestMonitor(null); })'));
check('展示地图节点路径', drawer.includes('节点：') && drawer.includes('testMonitor.nodePath'));
check('展示地图版本 chip', drawer.includes('地图 v') && drawer.includes('testMonitor.map.version'));
check('地图非 active 琥珀提示', drawer.includes('#b26a00'));
check('展示运行次数', drawer.includes('共 {testMonitor.runs.length} 次运行'));
check('展示最近运行状态/进度', drawer.includes('testMonitor.latestRun.status') && drawer.includes('testMonitor.latestRun.progress'));
check('无运行显示「尚未运行」', drawer.includes('尚未运行'));
check('一键打开专属监控页', drawer.includes("openTestDeepLink({ tab: 'test-task-monitor', taskNo: task.task_no! })") && drawer.includes('打开专属监控页'));
check('深链路径 /test/tasks/:taskNo/monitor', deep.includes("`/test/tasks/${encodeURIComponent(taskNo)}/monitor`"));
check('区块可测试锚点', drawer.includes('data-t06484="test-block"'));

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
if (fail > 0) process.exit(1);
