// T06479 门禁脚本：一级导航「测试」分组 + 四个二级页签 + 两个深链页（PRD §4.2、FR-MON-01、AC-01/AC-29）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t06393-test-nav.mts
const { NAV_GROUPS, navGroupForTab, visibleNavTabs } = await import('../../web/src/ui/nav/primaryNavGroups');
const { TABS } = await import('../../web/src/ui/tabs');
const { parseTestDeepLink, testRunDetailPath, testTaskMonitorPath } = await import('../../web/src/ui/testDeepLink');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name} :: ${detail}`); }
};

const keys = NAV_GROUPS.map((g) => g.key);
check('一级导航含测试分组', keys.includes('test'), keys.join(','));
check('测试位于项目与 AI 控制台之间', keys.indexOf('project') < keys.indexOf('test') && keys.indexOf('test') < keys.indexOf('ai'), keys.join(' > '));
const testGroup = NAV_GROUPS.find((g) => g.key === 'test');
check('测试默认落点=测试看板', testGroup?.defaultTab === 'test-dashboard', String(testGroup?.defaultTab));
check('二级页签总数 6（4 可见 + 2 深链）', testGroup?.tabs.length === 6, String(testGroup?.tabs.length));
const visible = testGroup ? visibleNavTabs(testGroup) : [];
check('可见二级页签=4', visible.length === 4, visible.map((t) => t.key).join(','));
check('可见页签顺序正确', visible.map((t) => t.key).join(',') === 'test-dashboard,test-map,test-tasks,test-runs', visible.map((t) => t.key).join(','));
check('深链页 hidden=true', testGroup?.tabs.filter((t) => t.hidden).map((t) => t.key).join(',') === 'test-run-detail,test-task-monitor', '');
check('深链页归属测试分组', navGroupForTab('test-run-detail' as never).key === 'test' && navGroupForTab('test-task-monitor' as never).key === 'test', '');
check('浅层测试页归属测试分组', ['test-dashboard', 'test-map', 'test-tasks', 'test-runs'].every((t) => navGroupForTab(t as never).key === 'test'), '');

const tabKeys = TABS.map((t) => t.key);
check('TABS 收全部 6 个测试页面键', ['test-dashboard', 'test-map', 'test-tasks', 'test-runs', 'test-run-detail', 'test-task-monitor'].every((k) => tabKeys.includes(k as never)), '');
check('TABS 标签可读', TABS.find((t) => t.key === ('test-dashboard' as never))?.label === '测试看板', '');

const runId = 'run-abc-123';
const taskNo = 'T00123';
check('运行深链路径格式', testRunDetailPath(runId) === `/test-runs/${runId}`, testRunDetailPath(runId));
check('任务监控深链路径格式', testTaskMonitorPath(taskNo) === `/test/tasks/${taskNo}/monitor`, testTaskMonitorPath(taskNo));
check('路径深链解析运行', parseTestDeepLink(`/test-runs/${runId}`)?.tab === 'test-run-detail', '');
check('hash 深链解析运行', parseTestDeepLink(`#/test-runs/${runId}`)?.tab === 'test-run-detail', '');
check('路径深链解析监控', parseTestDeepLink(`/test/tasks/${taskNo}/monitor`)?.tab === 'test-task-monitor', '');
check('hash 深链解析监控', parseTestDeepLink(`#/test/tasks/${taskNo}/monitor`)?.tab === 'test-task-monitor', '');
const runLink = parseTestDeepLink(`/test-runs/${runId}`);
check('深链保留实体 ID', runLink?.tab === 'test-run-detail' && runLink.runId === runId, JSON.stringify(runLink));
const monitorLink = parseTestDeepLink(`/test/tasks/${taskNo}/monitor`);
check('监控链接保留任务编号', monitorLink?.tab === 'test-task-monitor' && monitorLink.taskNo === taskNo, JSON.stringify(monitorLink));
check('URL 编码实体解码', parseTestDeepLink(`/test-runs/${encodeURIComponent('a/b c')}`)?.tab === 'test-run-detail', '');
check('非测试链接不误判', parseTestDeepLink('/tasks') === null && parseTestDeepLink('#/project/p1/plan') === null, '');
check('缺实体 ID 不匹配', parseTestDeepLink('/test-runs/') === null && parseTestDeepLink('/test/tasks//monitor') === null, '');
check('导航分组回退不为空', navGroupForTab('unknown' as never).key === 'tasks', '');

console.log(`\n结果：PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
