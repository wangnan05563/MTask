/**
 * T09234 静态门：AI 控制台切换顶栏项目时「范围：」字段跟随切换。
 *
 * 判据：
 *   - 报表页范围状态改用 useWorkspaceProjectIds('report.projects', projects)：顶栏切换工作区 → 范围同步为新项目；
 *     旧的「仅首次进入兜底、之后与顶栏解耦」实现（scopeWasStored / scopeInitialized / legacyProjectScope）已清理；
 *   - 工具条「范围」选择器、能力卡片 scopeHint、AI 控制台「范围：」chip 共用同一 projectIds / scopeLabel；
 *   - 控制台任务与离线/AI 报告提交的 projectIds 均来自该同一状态，避免“显示跟了、实际分析仍用旧项目”；
 *   - useWorkspaceProjectIds 仍保留「同工作区保留手动多选、顶栏切换才重新跟随」语义。
 *
 * 用法：node scripts/tests/verify-t09234-scope-follow-static.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PAGE = read('web/src/pages/ReportPage.tsx');
const CONSOLE = read('web/src/pages/ReportConsole.tsx');
const TOOLBAR = read('web/src/pages/AiAnalysisToolbar.tsx');
const ACTIVE = read('web/src/ui/activeProject.ts');
const T06329 = read('scripts/tests/verify-t06329-static.mjs');

let pass = 0;
let fail = 0;
const out = [];
const ok = (name, cond, extra) => {
  cond ? (pass += 1) : (fail += 1);
  out.push(`[${cond ? 'PASS' : 'FAIL'}] ${name}${cond || extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 400)}`}`);
};

ok('T09234-01 报表页范围改用工作区跟随 hook（useWorkspaceProjectIds(report.projects)）',
  PAGE.includes("const [projectIds, setProjectIds] = useWorkspaceProjectIds('report.projects', projects);"),
  { hasHook: PAGE.includes("useWorkspaceProjectIds('report.projects', projects)") });
ok('T09234-02 旧的“仅首次进入兜底/与顶栏解耦”实现已清理（不再残留一次性初始化）',
  !PAGE.includes('scopeWasStored') && !PAGE.includes('scopeInitialized')
  && !PAGE.includes('legacyProjectScope') && !PAGE.includes('report.project\'')
  && !PAGE.includes('setProjectIds(globalProject ? [globalProject] : [])'),
  { scopeWasStored: PAGE.includes('scopeWasStored'), scopeInitialized: PAGE.includes('scopeInitialized'), legacy: PAGE.includes('legacyProjectScope') });
ok('T09234-03 工具条「范围」选择器与页面 projectIds 同源（onChange 写回 setProjectIds）',
  PAGE.includes('<AiAnalysisToolbar') && PAGE.includes('projectIds={projectIds}')
  && PAGE.includes('onProjectIdsChange={setProjectIds}') && PAGE.includes('scopeLabel={scopeLabel}'),
  {});
ok('T09234-04 AI 控制台「范围：」chip 与工具条共用 scopeLabel（来自 projectIds 而非陈旧快照）',
  PAGE.includes('const scopeLabel = scopeSummary(projectIds.map(')
  && PAGE.includes('<ReportConsole') && PAGE.includes('projectIds={projectIds} scopeLabel={scopeLabel}')
  && CONSOLE.includes('范围：{scopeLabel || `${projectIds.length} 个项目`}'),
  {});
ok('T09234-05 控制台任务提交的 projectIds 取当前范围（显示与实际分析一致）',
  CONSOLE.includes('const body = buildJobBody({ title, prompt: user, category: cat, period: per, projectIds, toolId });'),
  {});
ok('T09234-06 离线 / AI 报告请求同样取当前 projectIds',
  PAGE.includes("api.download('/report/generate', {") && /period,\s*format,\s*projectIds,/.test(PAGE)
  && PAGE.includes('{ period, format, projectIds, toolId: activeToolId, estimate: confirmed }')
  && PAGE.includes("if (projectIds.length > 0) qs.set('projectIds', projectIds.join(','));"),
  {});
ok('T09234-07 能力卡片 scopeHint 使用同一 scopeLabel（切换后卡片回显同步）',
  PAGE.includes('<AiCapabilityCards') && PAGE.includes('scopeLabel={scopeLabel}'),
  {});
ok('T09234-08 useWorkspaceProjectIds 保留“同工作区保留手动选择、顶栏切换才重新跟随”语义',
  ACTIVE.includes('export function useWorkspaceProjectIds(')
  && ACTIVE.includes('const [globalProject] = useActiveProject();')
  && ACTIVE.includes("const [syncedWorkspace, setSyncedWorkspace] = useSessionState<string | null>(`${key}.workspace`, null);")
  && ACTIVE.includes('if (syncedWorkspace === globalProject && areWorkspaceProjectsValid(value, projects, projectsReady)) return;')
  && ACTIVE.includes('setSyncedWorkspace(globalProject);')
  && ACTIVE.includes('const next = target ? [target] : [];'),
  {});
ok('T09234-09 T06329 历史静态门同步为新口径（不再要求已废止的旧解耦标记）',
  T06329.includes("const [projectIds, setProjectIds] = useWorkspaceProjectIds('report.projects', projects);")
  && !T06329.includes("must('报表页', report, 'const scopeWasStored = useMemo(')")
  && !T06329.includes('if (globalProject && projectIds.length === 0)'),
  {});
ok('T09234-10 工具条「范围」标签与选择器仍保留（回归不破坏 T06578）',
  TOOLBAR.includes('<span className="ai-toolbar-label">范围</span>')
  && TOOLBAR.includes('<ProjectScopePicker projects={[...projects]} value={[...projectIds]} onChange={onProjectIdsChange} />'),
  {});

const body = [`T09234 AI 控制台「范围：」随顶栏项目切换 静态门：PASS ${pass} / FAIL ${fail}`, ...out].join('\n');
console.log(body);
process.exit(fail > 0 ? 1 : 0);