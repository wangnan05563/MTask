/**
 * T06415 新建项目必填项静态门禁：
 * 防止「名称先建项目、工作空间/产品标签可跳过」的旧两条式流程回潮。
 * 用法：node scripts/tests/verify-t06415-new-project-required.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const failures = [];
const must = (label, ok, detail = '') => {
  if (!ok) failures.push(`${label}${detail ? `：${detail}` : ''}`);
  else console.log(`[PASS] ${label}`);
};

const tasks = read('web/src/pages/TasksPage.tsx');
const dialog = read('web/src/ui/NewProjectDialog.tsx');
const server = read('server/src/routes/index.ts');
const workspace = read('web/src/ui/WorkspaceSelect.tsx');

must('任务页改为挂载创建前的 NewProjectDialog', /import\s+\{[^}]*NewProjectDialog[^}]*\}\s+from\s+'\.\.\/ui\/NewProjectDialog'/.test(tasks) && /<NewProjectDialog[^>]*onSubmit=\{submitNewProject\}/s.test(tasks));
must('任务页旧「跳过，稍后绑定」与可跳过弹窗已移除', !/跳过，稍后绑定/.test(tasks) && !/renderWsPickDialog/.test(tasks) && !/wsPickForNew/.test(tasks));
must('创建项目先完成表单再 POST，不再只传 name', /api\.post<Project>\('\/projects'[\s\S]{0,260}workspacePath:\s*input\.workspacePath[\s\S]{0,120}productKey:\s*input\.productKey/.test(tasks));
must('弹窗包含三个必填字段', ['data-t06415="project-name"', 'data-t06415="workspace-field"', 'data-t06415="product-key-field"'].every((token) => dialog.includes(token)));
must('三字段均有必填提示与 aria-required', /项目名称<span[^>]*>\*/s.test(dialog) && /工作空间<span[^>]*>\*/s.test(dialog) && /产品标签<span[^>]*>\*/s.test(dialog) && /aria-required="true"/.test(dialog));
must('空提交按缺失字段生成错误文案', /missing\.push\('项目名称'\)/.test(dialog) && /missing\.push\('工作空间'\)/.test(dialog) && /missing\.push\('产品标签'\)/.test(dialog) && /请填写必填项：\$\{missing\.join\('、'\)\}/.test(dialog));
must('服务端创建接受 workspacePath 并落库', /const \{[^}]*workspacePath[^}]*\} = body/.test(server) && /INSERT INTO projects[^;]*workspace_path/s.test(server));
must('创建与编辑共用 normalizeWorkspacePath 校验', /function normalizeWorkspacePath/.test(server) && /const ws = normalizeWorkspacePath\(workspacePath\)/.test(server) && /function applyWorkspacePath[^]*normalizeWorkspacePath\(workspacePath\)/.test(server));
must('WorkspaceSelect 面板按钮显式 type=button，嵌入表单不会误提交', (workspace.match(/<button(?![^>]*type="button")/g) ?? []).length === 0);
must('NewProjectDialog 取消/关闭不调用创建接口', !/api\.post/.test(dialog) && /onCancel/.test(dialog));

if (failures.length > 0) {
  console.error(`FAIL=${failures.length}`);
  for (const failure of failures) console.error(`[FAIL] ${failure}`);
  process.exit(1);
}
console.log('PASS=T06415 新建项目必填项静态门禁通过');
