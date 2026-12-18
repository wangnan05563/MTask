/**
 * T09170 门禁：需求页（ReqPage）/ 提示词页（PromptsPage）回车保存。
 *
 * 覆盖：
 * 1) 纯函数键盘判定：标题 Enter 保存、内容普通 Enter 保留换行、内容 Ctrl/Cmd+Enter 保存、
 *    IME 组合/Alt 组合不误触；
 * 2) 保存载荷与校验：标题为空返回错误且不生成保存载荷，只改标题时不重复提交未变化字段；
 * 3) 页面接线：新建/编辑区的标题与内容输入框都接入 handleEnterSaveKey，保存函数使用
 *    buildDraftSavePayload、savingRef 去重，并在保存成功/校验失败给出提示。
 *
 * 运行：node node_modules/tsx/dist/cli.mjs server/scripts/verify-t09170-enter-save.mts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const {
  EMPTY_TITLE_ERROR,
  shouldSaveOnEnter,
  handleEnterSaveKey,
  buildDraftSavePayload,
} = await import('../../web/src/ui/enterSave');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`); }
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// ---- 1. 键盘判定：标题 Enter ----
check('标题 Enter 触发保存', shouldSaveOnEnter('title', { key: 'Enter' }));
check('标题 Shift+Enter 同样保存（单行无换行语义）', shouldSaveOnEnter('title', { key: 'Enter', shiftKey: true } as never));
check('标题 Alt+Enter 不触发（保留组合键）', !shouldSaveOnEnter('title', { key: 'Enter', altKey: true }));
check('标题输入普通字符不触发', !shouldSaveOnEnter('title', { key: 'a' }));

// ---- 1. 键盘判定：内容 Enter / Ctrl(Cmd)+Enter ----
check('内容普通 Enter 不保存（保留换行）', !shouldSaveOnEnter('content', { key: 'Enter' }));
check('内容 Shift+Enter 不保存（保留换行）', !shouldSaveOnEnter('content', { key: 'Enter', shiftKey: true } as never));
check('内容 Ctrl+Enter 触发保存', shouldSaveOnEnter('content', { key: 'Enter', ctrlKey: true }));
check('内容 Cmd(Meta)+Enter 触发保存', shouldSaveOnEnter('content', { key: 'Enter', metaKey: true }));
check('内容 Alt+Enter 不触发', !shouldSaveOnEnter('content', { key: 'Enter', altKey: true }));

// ---- IME 输入法组合态不误触 ----
check('标题 IME 组合态 Enter 不保存', !shouldSaveOnEnter('title', { key: 'Enter', nativeEvent: { isComposing: true, keyCode: 229 } }));
check('内容 IME 组合态 Ctrl+Enter 不保存', !shouldSaveOnEnter('content', { key: 'Enter', ctrlKey: true, nativeEvent: { isComposing: true, keyCode: 229 } }));
check('keyCode 229 兜底不保存', !shouldSaveOnEnter('title', { key: 'Enter', keyCode: 229 }));

// ---- handleEnterSaveKey：阻止默认行为与调用保存 ----
{
  let saved = 0;
  let prevented = 0;
  const hit = handleEnterSaveKey('title', { key: 'Enter', preventDefault: () => { prevented += 1; } }, () => { saved += 1; });
  check('标题 Enter：命中、preventDefault 一次、保存一次', hit && prevented === 1 && saved === 1, `hit=${hit}, prevented=${prevented}, saved=${saved}`);
}
{
  let saved = 0;
  let prevented = 0;
  const hit = handleEnterSaveKey('content', { key: 'Enter', preventDefault: () => { prevented += 1; } }, () => { saved += 1; });
  check('内容普通 Enter：不命中、不阻断默认换行、不保存', !hit && prevented === 0 && saved === 0, `hit=${hit}, prevented=${prevented}, saved=${saved}`);
}
{
  let saved = 0;
  let prevented = 0;
  const hit = handleEnterSaveKey('content', { key: 'Enter', ctrlKey: true, preventDefault: () => { prevented += 1; } }, () => { saved += 1; });
  check('内容 Ctrl+Enter：命中、阻止默认、保存一次', hit && prevented === 1 && saved === 1, `hit=${hit}, prevented=${prevented}, saved=${saved}`);
}
{
  let saved = 0;
  let prevented = 0;
  const hit = handleEnterSaveKey('content', { key: 'Enter', metaKey: true, preventDefault: () => { prevented += 1; } }, () => { saved += 1; });
  check('内容 Cmd+Enter：命中、阻止默认、保存一次', hit && prevented === 1 && saved === 1, `hit=${hit}, prevented=${prevented}, saved=${saved}`);
}

// ---- 2. 校验与保存载荷 ----
const original = { title: '原标题', content: '原内容', category_id: 'cat-1' };
{
  const v = buildDraftSavePayload(undefined, original);
  check('无草稿：校验失败且提示标题为空', !v.ok && v.error === EMPTY_TITLE_ERROR, JSON.stringify(v));
}
{
  const v = buildDraftSavePayload({ title: '   ', content: '原内容', categoryId: 'cat-1' }, original);
  check('空白标题：校验失败且不生成保存载荷', !v.ok && v.error === EMPTY_TITLE_ERROR && !('payload' in v), JSON.stringify(v));
}
{
  const v = buildDraftSavePayload({ title: '  新标题  ', content: '原内容', categoryId: 'cat-1' }, original);
  check('只改标题：payload 仅含 trim 后 title，不重复提交未变化内容/分类', v.ok && JSON.stringify(v.payload) === JSON.stringify({ title: '新标题' }), JSON.stringify(v));
}
{
  const v = buildDraftSavePayload({ title: '原标题', content: '新内容\n第二行', categoryId: 'cat-1' }, original);
  check('改内容：payload 携带当前标题与内容（保留换行）', v.ok && JSON.stringify(v.payload) === JSON.stringify({ title: '原标题', content: '新内容\n第二行' }), JSON.stringify(v));
}
{
  const v = buildDraftSavePayload({ title: '原标题', content: '原内容', categoryId: 'cat-2' }, original);
  check('改分类：payload 携带 categoryId', v.ok && JSON.stringify(v.payload) === JSON.stringify({ title: '原标题', categoryId: 'cat-2' }), JSON.stringify(v));
}
{
  const v = buildDraftSavePayload({ title: '原标题', content: '原内容', categoryId: 'cat-1' }, original);
  check('全部未改：payload 仍有实际 title 字段（不触发服务端「无更新字段」）', v.ok && JSON.stringify(v.payload) === JSON.stringify({ title: '原标题' }), JSON.stringify(v));
}

// ---- 3. 页面接线静态检查 ----
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const count = (src: string, needle: string) => src.split(needle).length - 1;

for (const [label, rel] of [
  ['需求页', 'web/src/pages/ReqPage.tsx'],
  ['提示词页', 'web/src/pages/PromptsPage.tsx'],
] as const) {
  const src = read(rel);
  check(`${label} 导入回车保存工具`, src.includes("from '../ui/enterSave'"));
  check(`${label} 标题输入接入 Enter 保存（新建+行内编辑）`, count(src, "handleEnterSaveKey('title'") >= 2, String(count(src, "handleEnterSaveKey('title'")));
  check(`${label} 内容输入接入 Ctrl/Cmd+Enter 保存（新建+行内编辑）`, count(src, "handleEnterSaveKey('content'") >= 2, String(count(src, "handleEnterSaveKey('content'")));
  check(`${label} 保存草稿使用统一校验与差异载荷`, src.includes('buildDraftSavePayload('));
  check(`${label} 校验失败有明确提示、不直接发保存请求`, src.includes('validation.ok') && src.includes('flash(validation.error, \'error\')'));
  check(`${label} 请求进行中去重（savingRef）`, src.includes('savingRef') && src.includes('savingRef.current.has(') && src.includes('finally'));
  check(`${label} 保存成功有“已保存”反馈`, src.includes("flash('已保存')"));
  check(`${label} 保存后仍刷新列表与分类`, src.includes('void loadCategories()'));
}

// 页面内 textarea 的 onKeyDown 不直接裸写 Enter 判断，避免普通 Enter 被误拦
for (const rel of ['web/src/pages/ReqPage.tsx', 'web/src/pages/PromptsPage.tsx']) {
  const src = read(rel);
  check(`${path.basename(rel)} 内容输入均经 handleEnterSaveKey('content' 判定`, !/onKeyDown=\{[^}]*key\s*===?\s*'Enter'[^}]*\}/.test(src));
}

console.log(`\nT09170 enter-save gate: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);