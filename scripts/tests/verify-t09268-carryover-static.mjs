/**
 * T09268 静态门：任务菜单「更多操作」新增「任务结转」。
 *
 * 判据：
 *   - 后端 POST /api/history/carryover：仅允许未完成（todo）且未归档/未沉淀的任务结转；源≠目标且目标须为现行项目；
 *     复用 TaskService.moveProject（只改 project_id，任务行 id/task_no/created_at/description/handle_result/task_images 保留）；
 *     返回 sourceRemaining/sourceCleared 供前端提示源项目可沉淀历史资产；
 *   - 前端任务工具栏「更多操作」moreItems 新增 carryover 项（ArrowRightLeft 图标 + 任务结转），仅 todo 且存在其他项目时可用；
 *   - 结转弹窗列出其他现行项目（排除当前所属项目，支持搜索选择），确认调用 /history/carryover，成功后刷新列表并提示。
 *
 * 用法：node scripts/tests/verify-t09268-carryover-static.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const HISTORY = read('server/src/routes/history.ts');
const PAGE = read('web/src/pages/TasksPage.tsx');
const MENU = read('web/src/ui/TaskMoreMenu.tsx');
const SERVICE = read('server/src/services/TaskService.ts');

let pass = 0;
let fail = 0;
const out = [];
const ok = (name, cond, extra) => {
  cond ? (pass += 1) : (fail += 1);
  out.push(`[${cond ? 'PASS' : 'FAIL'}] ${name}${cond || extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 500)}`}`);
};

ok('T09268-01 后端挂载 POST /history/carryover 并复用 TaskService.moveProject',
  HISTORY.includes("historyApi.post('/carryover'") && HISTORY.includes('TaskService.moveProject([taskId], projectId)')
  && HISTORY.includes("import { TaskService } from '../services/TaskService';"),
  { hasRoute: HISTORY.includes("historyApi.post('/carryover'"), hasMove: HISTORY.includes('TaskService.moveProject') });
ok('T09268-02 后端只允许未完成（todo）且未归档/未沉淀的任务结转',
  HISTORY.includes("if (task.archived || task.history_at) return res.status(400).json({ error: '已归档或已沉淀历史资产的任务不可结转' });")
  && HISTORY.includes("if (task.status !== 'todo') return res.status(400).json({ error: '仅未完成（待办）的遗留任务可结转；已完成任务请随项目沉淀至历史资产' });"),
  {});
ok('T09268-03 后端拒绝同项目/非现行目标项目（已归档或已沉淀不得承接）',
  HISTORY.includes("if (projectId === task.project_id) return res.status(400).json({ error: '目标项目不能与当前项目相同' });")
  && HISTORY.includes("if (target.archived || target.history_at) return res.status(400).json({ error: '目标项目已归档或已沉淀为历史资产，请选择现行项目' });")
  && HISTORY.includes("if (src.archived || src.history_at) return res.status(400).json({ error: '源项目已归档或已沉淀为历史资产，无法结转' });"),
  {});
ok('T09268-04 后端返回源项目剩余待办数并给出可沉淀标识（sourceCleared）',
  HISTORY.includes("COALESCE(history_at, '') = '' AND status = 'todo'")
  && HISTORY.includes('sourceRemaining,') && HISTORY.includes('sourceCleared: sourceRemaining === 0')
  && HISTORY.includes("notifyChange('tasks');") && HISTORY.includes("notifyChange('projects');"),
  {});
const moveStart = SERVICE.indexOf('moveProject(taskIds: string[], projectId: string): void {');
const moveEnd = SERVICE.indexOf('reuse(taskId: string, projectId: string): TaskView', moveStart);
const MOVE_BLOCK = moveStart >= 0 ? SERVICE.slice(moveStart, moveEnd > moveStart ? moveEnd : moveStart + 800) : '';
ok('T09268-05 后端迁移仅切 project_id，保留任务编号/创建时间/描述/附件等原行元数据（TaskService.moveProject）',
  /UPDATE tasks SET project_id = \?, updated_at = \? WHERE id = \?/.test(MOVE_BLOCK)
  && !/INSERT INTO|DELETE FROM/.test(MOVE_BLOCK),
  { hasUpdate: /UPDATE tasks SET project_id/.test(MOVE_BLOCK) });
ok('T09268-06 前端 moreItems 新增 carryover「任务结转」项（ArrowRightLeft 图标 / data-t09268 回归锚 / TaskMoreMenu 承载）',
  PAGE.includes("key: 'carryover', label: '任务结转'") && PAGE.includes("dataAttrs: { 'data-t09268': 'more-carryover' }")
  && PAGE.includes('icon: <ArrowRightLeft size={14} />') && PAGE.includes('ArrowRightLeft, CalendarDays'),
  {});
ok('T09268-07 入口仅对未完成遗留任务且存在其他项目时可用，已完成/无候选禁用并给出原因',
  PAGE.includes('const carryTargets = projects.filter((p) => p.id !== t.project_id);')
  && PAGE.includes("const carryDisabled = t.status !== 'todo' || carryTargets.length === 0 || carryBusy;")
  && PAGE.includes("仅未完成（待办）的遗留任务可结转；已完成任务请随项目沉淀至历史资产")
  && PAGE.includes('暂无可结转的其他现行项目'),
  {});
ok('T09268-08 弹窗列出其他现行项目并支持搜索选择，确认提交 /history/carryover',
  PAGE.includes('data-t09268="carryover-dialog"') && PAGE.includes('data-t09268="carryover-search"')
  && PAGE.includes('role="listbox"') && PAGE.includes("api.post<{ toProject?: { name?: string }; sourceRemaining?: number; sourceCleared?: boolean }>('/history/carryover', { taskId: carryOpen, projectId: carryProjectId })")
  && PAGE.includes('const candidates = projects.filter((p) => p.id !== srcId);'),
  {});
ok('T09268-09 结转成功后刷新任务列表，源项目清空时提示可沉淀为历史资产',
  PAGE.includes('void loadTasks(activeProject);') && PAGE.includes('sourceCleared ?')
  && PAGE.includes('可前往「设置 → 历史版本」沉淀为历史资产'),
  {});
ok('T09268-10 入口沿用 TaskMoreMenu 统一样式与 data-t05712 项锚（风格与周边按钮一致）',
  PAGE.includes('<TaskMoreMenu items={moreItems}') && PAGE.includes('/ 任务结转）"')
  && MENU.includes("data-t05712={`item-${it.key}`}") && MENU.includes('role="menuitem"'),
  {});

const body = [`T09268 任务结转 静态门：PASS ${pass} / FAIL ${fail}`, ...out].join('\n');
console.log(body);
process.exit(fail > 0 ? 1 : 0);