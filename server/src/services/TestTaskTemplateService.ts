/**
 * T06478（十一期 M1.8）：任务模板与变量渲染（PRD §4.4.5、FR-SPLIT-09、AC-10/AC-12）。
 *
 * 口径：
 *  - 模板集中在本服务，禁止测试服务/路由各写一套句式；
 *  - 变量以 `{变量名}` 占位，渲染时只替换调用方显式给出的变量；未给出的保留占位，便于前端提示缺口；
 *  - UI 三级粒度各一套：menu/page/function；性能场景模板（scenario）为 P1 预留；
 *  - 标题/优先级不在此服务，仍由草稿服务按 §4.4.6 生成。
 */
import type { TestType } from '../domain/testEnums';

export type TaskTemplateKey = 'ui:menu' | 'ui:page' | 'ui:function' | 'performance:scenario';

export interface TaskTemplateDef {
  key: TaskTemplateKey;
  testType: TestType;
  granularity: 'menu' | 'page' | 'function' | 'scenario';
  label: string;
  variables: string[];
  body: string;
}

export const DEFAULT_ACCEPTANCE_THRESHOLD = 95;

const COMMON_VARS = ['产品', '项目', '地图版本', '测试类型', '验收阈值', '证据要求'];

export const TASK_TEMPLATES: readonly TaskTemplateDef[] = [
  {
    key: 'ui:menu',
    testType: 'ui',
    granularity: 'menu',
    label: 'UI 菜单级模板',
    variables: [...COMMON_VARS, '菜单路径', '页面清单'],
    body: [
      '## 测试目标',
      '对「{菜单路径}」菜单页面，进行全面 UI 测试。',
      '',
      '## 覆盖范围',
      '- 菜单入口可达：从首页可逐级进入，面包屑/页签正确。',
      '- 页面清单：{页面清单}',
      '- 每个页面至少覆盖：首屏渲染、主操作路径、空数据态、异常提示。',
      '',
      '## 执行要求',
      '1. 按页面顺序执行，记录每一步操作、预期、实际与截图。',
      '2. 对生成物进行质量检查：截图完整性、断言有效性、失败原因可定位。',
      '3. 发现问题先登记缺陷，再继续执行，不中断整条任务。',
      '4. 全面优化：对失败步骤做最小修复或给出明确修复建议；优化过程单独记录为「repair」步骤。',
      '5. 循环「执行 → 质量检查 → 优化」直至通过高质量标准。',
      '',
      '## 验收标准',
      '- 通过率 ≥ {验收阈值}（默认 95%），无 P0/P1 未闭环缺陷。',
      '- 每个页面至少 1 张关键截图；失败断言必须有实际值/截图。',
      '- 连续 2 轮运行通过（允许 1 轮优化）。',
      '',
      '## 回写要求',
      '使用 MTask 测试 MCP 工具回写 run/step/assertion/evidence；结束时提交 summary。',
    ].join('\n'),
  },
  {
    key: 'ui:page',
    testType: 'ui',
    granularity: 'page',
    label: 'UI 页面级模板',
    variables: [...COMMON_VARS, '菜单路径', '页面', 'baseUrl', '数据准备说明', '主流程步骤'],
    body: [
      '## 测试目标',
      '对「{菜单路径} → {页面}」进行页面级 UI 自动化测试。',
      '',
      '## 前置条件',
      '- 已登录测试账号；目标环境 {baseUrl}。',
      '- 依赖数据：{数据准备说明}',
      '',
      '## 覆盖范围',
      '1. 页面加载：标题、面包屑、默认 Tab/空态正确。',
      '2. 主流程：{主流程步骤}',
      '3. 表单/筛选：必填校验、边界值、清空/重置。',
      '4. 异常：接口失败/空列表/无权限提示。',
      '5. 视觉：关键元素可见、无遮挡、无溢出（桌面 1280×800 与 1440×900）。',
      '',
      '## 验收标准',
      '- 通过率 ≥ {验收阈值}；P0/P1 缺陷 0；关键路径截图齐全。',
    ].join('\n'),
  },
  {
    key: 'ui:function',
    testType: 'ui',
    granularity: 'function',
    label: 'UI 功能点级模板',
    variables: [...COMMON_VARS, '菜单路径', '页面', '功能点', '前置条件', '页面上下文', '控件证据', '步骤 1', '预期 1', '步骤 2', '预期 2', '反向操作', '边界值'],
    body: [
      '## 测试目标',
      '验证功能点「{功能点}」（所属页面：{页面}）。',
      '',
      '## 前置条件',
      '{前置条件}',
      '',
      '## 页面上下文',
      '{页面上下文}',
      '',
      '## 控件证据',
      '{控件证据}',
      '',
      '## 测试步骤',
      '1. 正向用例：{步骤 1} → 预期：{预期 1}',
      '2. 正向用例（重复执行）：{步骤 2} → 预期：{预期 2}',
      '3. 反向用例：{反向操作} → 预期：{错误提示/不可提交}',
      '4. 边界用例：{边界值} → 预期：{边界行为}',
      '',
      '## 验收标准',
      '- 正向/反向/边界全部执行；断言逐条回写。',
      '- 失败必须附实际结果与截图；修复后回归通过。',
    ].join('\n'),
  },
  {
    key: 'performance:scenario',
    testType: 'performance',
    granularity: 'scenario',
    label: '性能场景模板',
    variables: ['服务 / API / 事务', '环境', '负载模型', 'concurrency', 'durationSec', 'rampUpSec', 'thinkTimeMs', 'dataset', 'fingerprint', '验收阈值'],
    body: [
      '## 测试目标',
      '对「{服务 / API / 事务}」执行性能测试，验证{环境}下{负载模型}场景的延迟、吞吐、错误率与资源使用满足阈值。',
      '',
      '## 场景配置',
      '- 环境：{环境}',
      '- 负载模型：{负载模型}',
      '- 并发：{concurrency}；时长：{durationSec}s；爬坡：{rampUpSec}s；思考时间：{thinkTimeMs}ms',
      '- 数据集：{dataset}',
      '- 指纹：{fingerprint}',
      '',
      '## 指标与基线',
      '- 必采指标：P50 / P95 / P99、吞吐、错误率、资源使用。',
      '- 基线：同场景、同环境、同指纹的最近通过运行；无基线时只展示绝对指标。',
      '- 默认阈值：P95 慢 10%、错误率高 0.5 个百分点、吞吐低 10%、资源高 15%；场景可覆盖。',
      '',
      '## 验收标准',
      '- 配置校验通过后才允许启动；运行指标完整，报告可查看。',
      '- `regressed` 仅表示运行结论，不自动修改 `tasks.status`；质量门按 §4.14.6 独立计算。',
      '- 报告生成失败保留全部指标，可重试且幂等。',
    ].join('\n'),
  },
];

export function getTaskTemplate(key: TaskTemplateKey): TaskTemplateDef {
  const def = TASK_TEMPLATES.find((t) => t.key === key);
  if (!def) throw new Error(`未知任务模板：${key}`);
  return def;
}

export function templateKeyFor(granularity: 'menu' | 'page' | 'function' | 'scenario', testType: TestType = 'ui'): TaskTemplateKey {
  if (testType === 'performance') return 'performance:scenario';
  if (granularity === 'menu') return 'ui:menu';
  if (granularity === 'page') return 'ui:page';
  return 'ui:function';
}

/** 变量替换：只替换显式给出的键；值统一转字符串，未给出的占位保留。 */
export function renderTaskTemplate(key: TaskTemplateKey, vars: Record<string, unknown> = {}): string {
  const def = getTaskTemplate(key);
  return def.body.replaceAll(/\{([^{}]+)\}/g, (whole, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) return whole;
    const value = vars[name];
    return value === null || value === undefined ? '' : String(value);
  });
}

/** 模板元信息：给 REST/前端展示「这套模板需要哪些变量」。 */
export function listTaskTemplates(): Array<Pick<TaskTemplateDef, 'key' | 'testType' | 'granularity' | 'label' | 'variables'>> {
  return TASK_TEMPLATES.map(({ key, testType, granularity, label, variables }) => ({ key, testType, granularity, label, variables }));
}
