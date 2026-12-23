/**
 * T09233 静态门：提示词 / 需求菜单「分组选择下拉框」分组名称悬浮展示 + 无标题图标按钮样式统一。
 *
 * 判据：
 *   A 组 分组选择下拉框（两页）——
 *     A-01 下拉框接入 Design System Tooltip（portal + bottom），悬浮内容带 data-t09233="group-name-tooltip"；
 *     A-02 下拉框带 data-t09233="group-select" 与 aria-busy（加载态暴露给读屏/测试），且不再挂原生 title（避免双气泡）；
 *     A-03 加载完成前：占位项 data-t09233="group-name-pending" 承接当前选中值（disabled、名称为空/失败文案），名称默认隐藏；
 *     A-04 加载完成后：悬浮提示文案为「当前分组：<名称>」；加载中为「分组加载中…」；
 *     A-05 加载态显式化：提示词页复用 categoriesView.phase，需求页新增 categoriesPhase（loading/ready/error）且失败有可见提示。
 *   B 组 无标题图标按钮（两页）——
 *     B-01 顶部工具栏图标按钮全部复用系统统一动效类 tbtn-anim（与任务菜单 tbtn-anim 基准同源）；
 *     B-02 顶部图标按钮尺寸基线统一：padding 6px 7px + 1px 边框 + 6px 圆角（强调/危险/成功色保留语义色）；
 *     B-03 表单保存/取消、行内编辑保存/取消等纯图标按钮也接入 tbtn-anim（不再有无动效的「无标题」按钮）；
 *     B-04 仍复用页面既有 `.tbtn-anim svg` 动效参数（.18s ease / scale(1.2) rotate(8deg) / scale(.88)），未新增独立 CSS 类。
 *
 * 用法：node node_modules/tsx/dist/cli.mjs scripts/tests/verify-t09233-group-select.mts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT_DIR = join(ROOT, '.workbuddy');
const PROMPTS = readFileSync(join(ROOT, 'web/src/pages/PromptsPage.tsx'), 'utf8');
const REQ = readFileSync(join(ROOT, 'web/src/pages/ReqPage.tsx'), 'utf8');

let pass = 0;
let fail = 0;
const lines: string[] = [];
const ok = (name: string, cond: boolean, extra?: unknown) => {
  cond ? (pass += 1) : (fail += 1);
  lines.push(`[${cond ? 'PASS' : 'FAIL'}] ${name}${cond || extra === undefined ? '' : ` → ${JSON.stringify(extra).slice(0, 320)}`}`);
};

const grab = (src: string, start: string, end: string): string => {
  const a = src.indexOf(start);
  if (a < 0) return '';
  const b = src.indexOf(end, a);
  return b < 0 ? src.slice(a) : src.slice(a, b);
};
/** 锚点附近（前后 span 字符内）是否出现目标片段——按钮属性里含箭头函数 `=>`，不能用简单标签正则跨过 */
const near = (src: string, anchor: string, target: string, span = 420): boolean => {
  const i = src.indexOf(anchor);
  if (i < 0) return false;
  return src.slice(Math.max(0, i - span), i + anchor.length + span).includes(target);
};
const nearAll = (src: string, anchor: string, targets: readonly string[], span = 420): boolean => {
  const i = src.indexOf(anchor);
  if (i < 0) return false;
  const win = src.slice(Math.max(0, i - span), i + anchor.length + span);
  return targets.every((t) => win.includes(t));
};

for (const [name, src] of [['提示词页', PROMPTS], ['需求页', REQ]] as const) {
  // A 组：分组选择下拉框
  ok(`A-01 ${name}：下拉框接入 Design System Tooltip（portal + bottom + group-name-tooltip）`,
    /import \{[^}]*\bTooltip\b[^}]*\} from '\.\.\/ui\/components'/.test(src)
    && /<Tooltip portal placement="bottom" content=\{<span data-t09233="group-name-tooltip">\{groupNameTip\}<\/span>\}>\s*<select\s+data-t09233="group-select"/.test(src), {});
  ok(`A-02 ${name}：下拉框带 data-t09233="group-select" + aria-busy，且不再挂原生 title`,
    /<select\s+data-t09233="group-select"[\s\S]{0,260}?aria-busy=\{categoriesLoading \|\| undefined\}/.test(src)
    && !/<select\s+data-t09233="group-select"[\s\S]{0,400}?title=/.test(src), {});
  ok(`A-03 ${name}：加载完成前占位项承接当前值（disabled、名称为空或失败文案），分组名称默认隐藏`,
    /showPendingGroupOption && \(\s*<option data-t09233="group-name-pending" value=\{activeCat\} disabled>\{categoriesUnavailable \? '分组加载失败' : ' '\}<\/option>\s*\)/.test(src)
    && /const showPendingGroupOption = \(categoriesLoading \|\| categoriesUnavailable\) && !isAllFav\(activeCat\);/.test(src), {});
  ok(`A-04 ${name}：悬浮提示加载中为「分组加载中…」/ 加载后为「当前分组：<名称>」`,
    /const groupNameTip = categoriesLoading \? '分组加载中…' : \(activeCatLabel \? `当前分组：\$\{activeCatLabel\}` : '分组加载失败'\);/.test(src), {});
  ok(`A-05 ${name}：加载态/失败态显式（categoriesLoading / categoriesUnavailable）`,
    /const categoriesLoading = .*phase === 'loading' && categories\.length === 0;/i.test(src)
    && /const categoriesUnavailable = .*phase === 'error' && categories\.length === 0;/i.test(src), {});
}

ok('A-06 提示词页加载态取自 categoriesView.phase（T02283 可见失败态层复用）',
  /const categoriesLoading = categoriesView\.phase === 'loading' && categories\.length === 0;/.test(PROMPTS)
  && /const categoriesUnavailable = categoriesView\.phase === 'error' && categories\.length === 0;/.test(PROMPTS), {});
ok('A-07 需求页新增 categoriesPhase 状态机（loading/ready/error），失败可见提示不静默为空',
  /const \[categoriesPhase, setCategoriesPhase\] = useState<'loading' \| 'ready' \| 'error'>\('loading'\);/.test(REQ)
  && /setCategoriesPhase\('ready'\);/.test(REQ)
  && /setCategoriesPhase\('error'\);/.test(REQ)
  && /通用需求分类加载失败：/.test(REQ), {});
ok('A-08 两页「★ 全部收藏」首项与 T05687 口径保持不变',
  [PROMPTS, REQ].every((s) => /<option value=\{ALL_FAV\}[^>]*>★ 全部收藏<\/option>/.test(s)), {});

// B 组：无标题图标按钮
const P_TB = grab(PROMPTS, '<FilterBar', '</FilterBar>');
const R_TB = grab(REQ, '<FilterBar', '</FilterBar>');

const P_BTNS: ReadonlyArray<readonly [string, string]> = [
  ['新建分类', 'aria-label="新建分类：新增一个提示词分类"'],
  ['重命名', 'title="重命名 — 修改当前分类名称"'],
  ['删除分类', 'title="删除分类 — 删除当前分类及其下提示词"'],
  ['全部展开', 'aria-label="全部展开或收起提示词内容"'],
  ['新建提示词', "aria-label={creating ? '收起：收起新建提示词表单' : '新建提示词：展开新建提示词表单'}"],
];
const R_BTNS: ReadonlyArray<readonly [string, string]> = [
  ['新建分类', 'aria-label="新建分类：新增一个通用需求分类"'],
  ['重命名', 'title="重命名 — 修改当前分类名称"'],
  ['删除分类', 'title="删除分类 — 删除当前分类及其下通用需求"'],
  ['全部展开', 'aria-label="全部展开或收起通用需求内容"'],
  ['新建通用需求', "aria-label={creating ? '收起：收起新建通用需求表单' : '新建通用需求：展开新建通用需求表单'}"],
  ['归档管理', 'aria-label="归档管理：打开归档管理页"'],
];

for (const [page, tb, btns] of [['提示词页', P_TB, P_BTNS], ['需求页', R_TB, R_BTNS]] as const) {
  const missingAnim = btns.filter(([, anchor]) => !near(tb, anchor, 'tbtn-anim'));
  ok(`B-01 ${page}：顶部工具栏无标题图标按钮全部复用 tbtn-anim（${btns.map(([n]) => n).join('/')}）`,
    btns.length > 0 && missingAnim.length === 0, { missing: missingAnim.map(([n]) => n) });
  const badSize = btns.filter(([, anchor]) => !nearAll(tb, anchor, ["padding: '6px 7px'", 'borderRadius: 6', "border: '1px solid var(--"]));
  ok(`B-02 ${page}：顶部图标按钮尺寸基线统一（padding 6px 7px + 6px 圆角 + 1px 边框）`,
    btns.length > 0 && badSize.length === 0, { bad: badSize.map(([n]) => n) });
  ok(`B-02b ${page}：工具栏不再残留旧内边距 '4px 8px' / 按钮上的 '6px 8px'`,
    !/padding: '4px 8px'/.test(tb)
    && (tb.replace(/<input[\s\S]*?\/>/g, '').match(/padding: '6px 8px'/g) || []).length === 0, {});
}

ok('B-03 提示词页表单保存/取消、行内编辑保存/取消纯图标按钮接入 tbtn-anim',
  near(PROMPTS, 'aria-label="保存：创建这条提示词"', 'tbtn-anim')
  && near(PROMPTS, 'aria-label="取消：放弃新建并收起表单"', 'tbtn-anim')
  && near(PROMPTS, 'aria-label="保存：保存对这条提示词的修改"', 'tbtn-anim')
  && near(PROMPTS, 'aria-label="取消：放弃编辑修改"', 'tbtn-anim'), {});
ok('B-03b 需求页表单保存/取消、行内编辑保存/取消纯图标按钮接入 tbtn-anim',
  near(REQ, 'aria-label="保存：创建这条通用需求"', 'tbtn-anim')
  && near(REQ, 'aria-label="取消：放弃新建并收起表单"', 'tbtn-anim')
  && near(REQ, 'aria-label="保存：保存对这条通用需求的修改"', 'tbtn-anim')
  && near(REQ, 'aria-label="取消：放弃编辑修改"', 'tbtn-anim'), {});
ok('B-04 动效参数沿用既有 .tbtn-anim svg 基准（未新增独立 CSS 类/动效参数）',
  [PROMPTS, REQ].every((s) => /\.tbtn-anim svg \{ transition: transform \.18s ease; \}/.test(s)
    && /\.tbtn-anim:hover svg \{ transform: scale\(1\.2\) rotate\(8deg\); \}/.test(s)
    && /\.tbtn-anim:active svg \{ transform: scale\(\.88\); \}/.test(s)), {});

const body = [`T09233 分组下拉框分组名称悬浮展示 + 无标题按钮样式统一 静态门：PASS ${pass} / FAIL ${fail}`, ...lines].join('\n');
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, 't09233-gate-results.txt'), `${body}\n`, 'utf8');
console.log(body);
process.exit(fail > 0 ? 1 : 0);