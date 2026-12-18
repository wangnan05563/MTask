/**
 * T08887 / T09078 / T09080 / T09120 会话代码走查修复门禁。
 *
 * 长期门禁脚本：必须随源码入库（server/scripts/verify-*.mts），不能放在被 .gitignore 忽略的 scripts/tests/。
 * 运行：node node_modules/tsx/dist/cli.mjs server/scripts/verify-t08887-prd-points.mts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { buildPrdPointMap } = await import('../src/services/TestPrdPointsService');
const { prdScopeTerms, filterNodesByPrd } = await import('../src/services/TestMapAnalyzeService');

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`); }
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// ---- T08887 标题编号：无空格编号也要能切出章节与子节 ----
const noSpacePrd = [
  '## 3功能需求',
  '### 3.1只留一个合并入口',
  '| 异常场景 | 触发条件 | 处理方式 |',
  '| --- | --- | --- |',
  '| 重复合并 | 同一客户重复提交 | 幂等处理 |',
  '| 参数缺失 | 客户号为空 | 返回校验失败 |',
  '### 3.2状态流转',
  '| 当前状态 | 目标状态 | 允许操作 |',
  '| --- | --- | --- |',
  '| 待处理 | 已处理 | 合并 |',
].join('\n');
const noSpace = buildPrdPointMap({ prdId: 'prd-1', projectId: 'proj-1', filename: 'no-space.md', contentMd: noSpacePrd });
check('无空格章号可识别', noSpace.parsed.nodes.some((n) => n.level === 'menu' && n.code === 'menu:prd-3'));
check('无空格子节号可识别并切分', noSpace.parsed.nodes.filter((n) => n.level === 'capability').length === 2);
check('无空格 PRD 功能点数正确', noSpace.parsed.stats.functions === 3, String(noSpace.parsed.stats.functions));
check('章节/节标题去除编号', noSpace.parsed.nodes.some((n) => n.level === 'capability' && n.title === '只留一个合并入口'));

// ---- T08887 跨章节同名测试点保留 + 节内去重 + 转义竖线 ----
const dupPrd = [
  '## 3 功能需求',
  '### 3.1 甲节',
  '| 异常场景 | 触发条件 | 处理方式 |',
  '| --- | --- | --- |',
  '| 重复合并 | 触发甲 | 处理甲 |',
  '| 重复合并 | 触发甲重复 | 处理甲重复 |',
  '| 合并\\|拆分异常 | 触发竖线 | 处理竖线 |',
  '### 3.2 乙节',
  '| 异常场景 | 触发条件 | 处理方式 |',
  '| --- | --- | --- |',
  '| 重复合并 | 触发乙 | 处理乙 |',
  '### 3.3 空壳检测',
  '| 异常场景 | 触发条件 | 处理方式 |',
  '| --- | --- | --- |',
  '| 说明 | — | — |',
].join('\n');
const dup = buildPrdPointMap({ prdId: 'prd-2', projectId: 'proj-2', filename: 'dup.md', contentMd: dupPrd });
const fnTitles = dup.parsed.nodes.filter((n) => n.level === 'function').map((n) => n.title);
check('跨章节同名测试点不误删', fnTitles.filter((t) => t === '重复合并').length === 2, fnTitles.join(' | '));
check('节内同名测试点去重', dup.diagnostics.prdPoints?.duplicatesDropped === 1, JSON.stringify(dup.diagnostics.prdPoints));
check('Markdown 转义竖线不切错列', fnTitles.includes('合并|拆分异常'), fnTitles.join(' | '));
check('无测试点的节不建空 capability', !dup.parsed.nodes.some((n) => n.level === 'capability' && n.title === '空壳检测'));
check('无测试点的节对应测试点不生成', !fnTitles.includes('说明'));

// ---- T08887 重复编号节 ID 唯一 ----
const dupIdPrd = [
  '## 3 功能需求',
  '### 3.1 甲',
  '| 异常场景 | 触发条件 | 处理方式 |',
  '| --- | --- | --- |',
  '| 场景A | 条件A | 处理A |',
  '### 3.1 乙',
  '| 异常场景 | 触发条件 | 处理方式 |',
  '| --- | --- | --- |',
  '| 场景B | 条件B | 处理B |',
].join('\n');
const dupId = buildPrdPointMap({ prdId: 'prd-3', projectId: 'proj-3', filename: 'dup-id.md', contentMd: dupIdPrd });
const dupCaps = dupId.parsed.nodes.filter((n) => n.level === 'capability');
check('重复节编号仍保留两节', dupCaps.length === 2 && new Set(dupCaps.map((n) => n.code)).size === 2, dupCaps.map((n) => `${n.code}:${n.title}`).join(', '));

// ---- T08887 总量截断诊断 + 不产生空 capability ----
const manySections: string[] = ['## 3 功能需求'];
for (let s = 1; s <= 15; s += 1) {
  manySections.push(`### 3.${s} 第${s}节`, '| 异常场景 | 触发条件 | 处理方式 |', '| --- | --- | --- |');
  for (let r = 1; r <= 18; r += 1) {
    manySections.push(`| 场景${s}-${r} | 条件${s}-${r} | 处理${s}-${r} |`);
  }
}
const capped = buildPrdPointMap({ prdId: 'prd-4', projectId: 'proj-4', filename: 'many.md', contentMd: manySections.join('\n') });
check('功能点总量上限 240', capped.parsed.stats.functions === 240, String(capped.parsed.stats.functions));
check('截断诊断已记录', capped.diagnostics.prdPoints?.truncated === true
  && capped.diagnostics.prdPoints?.skippedByTotalLimit === 30
  && capped.diagnostics.prd?.limits?.truncated === true, JSON.stringify(capped.diagnostics.prdPoints));
check('超限后不创建空 capability', !capped.parsed.nodes.some((n) => n.level === 'capability' && n.title === '第15节'));
check('所有 capability 均有 function 子节点', capped.parsed.nodes.filter((n) => n.level === 'capability').every((cap) =>
  capped.parsed.nodes.some((n) => n.level === 'function' && n.parentCode === cap.code)));

// ---- T08887 路由证据：驼峰、下划线、大写 API 上下文、短数字段 ----
const routeTerms = prdScopeTerms([
  '路由 /bm/cust/custCorp',
  'API: /bm/cust/query_List',
  '接口路径 /api/1/foo10',
  '问题编号 Q20/R5',
].join('\n'));
check('驼峰路由进入证据', routeTerms.includes('/bm/cust/custcorp'), routeTerms.filter((t) => t.startsWith('/')).join(','));
check('大写 API 上下文可识别', routeTerms.includes('/bm/cust/query_list'), routeTerms.filter((t) => t.startsWith('/')).join(','));
check('短数字路径段可识别', routeTerms.includes('/api/1/foo10'), routeTerms.filter((t) => t.startsWith('/')).join(','));
check('问题编号斜杠串不算路由', !routeTerms.some((t) => t === '/q20/r5' || t.endsWith('/r5')), routeTerms.filter((t) => t.startsWith('/')).join(','));

// ---- T08887 重名页面收敛：via 按 code 绑定，证据不再滞后 ----
const pageNode = (code: string, title: string, parentCode: string | null, route = '', description = '') => ({
  code, level: 'page' as const, title, parentCode, route, entry: '', description, sourceRefs: [],
  fingerprint: '', confidence: 1, sortOrder: 0,
});
const scopePrd = [
  '路由 /cust/list',
  '- 定向术语甲乙',
  '- 定向术语丙丁',
].join('\n');
const scopeTerms = prdScopeTerms(scopePrd);
const scopeNodes: unknown[] = [{ code: 'menu-1', level: 'menu', title: '客户模块', parentCode: null, route: '', entry: '', description: '', sourceRefs: [], fingerprint: '', confidence: 1, sortOrder: 0 }];
for (let i = 1; i <= 20; i += 1) {
  if (i === 2) {
    scopeNodes.push(pageNode(`page-${i}`, '同名页面', 'menu-1', '/other/page', '定向术语甲乙 定向术语丙丁'));
  } else if (i <= 13) {
    scopeNodes.push(pageNode(`page-${i}`, i === 1 ? '同名页面' : `页面${i}`, 'menu-1', '/cust/list'));
  } else {
    scopeNodes.push(pageNode(`page-${i}`, `页面${i}`, 'menu-1', '/unrelated/page'));
  }
}
const scoped = filterNodesByPrd(scopeNodes as never, scopeTerms, scopePrd, '重名.md');
check('重名页面 tooMany 收敛按 code 证据剔除 term 命中页', scoped.tightened && scoped.matchedPages === 12
  && !scoped.nodes.some((n) => n.code === 'page-2'), `matched=${scoped.matchedPages}`);
check('收敛后 evidence 与最终范围一致', scoped.evidence.length === 12
  && !scoped.evidence.some((e) => e.via === 'term'), `evidence=${scoped.evidence.length}`);

// ---- 路由静态：重分析保留 prd-points，未知 scopeMode 显式报错 ----
const routeSrc = fs.readFileSync(path.join(root, 'server/src/routes/test.ts'), 'utf8');
const reanalyzeSrc = routeSrc.slice(routeSrc.indexOf("testApi.post('/maps/:id/reanalyze'"), routeSrc.indexOf("testApi.post('/maps/:id/publish'"));
check('重分析识别 prd-points 口径', reanalyzeSrc.includes("prd?.mode === 'prd' || prd?.mode === 'prd-points'") && reanalyzeSrc.includes('mode: prd.mode'));
check('重分析未知口径显式报错', reanalyzeSrc.includes('TEST_422_SCOPE_INVALID'));
check('分析入口未知 scopeMode 显式报错', routeSrc.includes('TEST_422_SCOPE_MODE'));

// ---- 前端静态：能力图/覆盖率、Tooltip、AI 并发与工具口径 ----
const uiSrc = fs.readFileSync(path.join(root, 'web/src/pages/test/TestModulePages.tsx'), 'utf8');
check('能力图兼容 capability 节点', uiSrc.includes('uiUseCapabilityCoverage') && uiSrc.includes('uiCapabilityNodes') && uiSrc.includes('uiGraphNodes'));
check('覆盖率支持能力口径', uiSrc.includes('coverageLabel={uiUseCapabilityCoverage ? \'能力\' : \'页面\'}'));
const tooltipSrc = fs.readFileSync(path.join(root, 'web/src/ui/components/Tooltip.tsx'), 'utf8');
check('Tooltip 顶部兜底切换为 top 锚点', tooltipSrc.includes("transform = 'translate(-50%, 0)';") && tooltipSrc.includes('Math.min(vh - edge - br.height, tr.bottom + gap)'));
check('Tooltip 响应式宽度与依赖修复', tooltipSrc.includes('responsiveMaxWidth') && tooltipSrc.includes('maxWidth, content]'));
check('Tooltip 聚焦子元素描述关联', tooltipSrc.includes("querySelector<HTMLElement>('button, a[href]"));
const promptsSrc = fs.readFileSync(path.join(root, 'web/src/pages/PromptsPage.tsx'), 'utf8');
const reqSrc = fs.readFileSync(path.join(root, 'web/src/pages/ReqPage.tsx'), 'utf8');
const polishSrc = fs.readFileSync(path.join(root, 'web/src/ui/AiPolishButton.tsx'), 'utf8');
check('AI 简化防并发覆盖', promptsSrc.includes('const latest = draftsRef.current[p.id]') && reqSrc.includes('const latest = draftsRef.current[p.id]'));
check('AI 工具选择过滤 enabled+model', polishSrc.includes('enabled !== false') && polishSrc.includes('isUsableAiTool') && promptsSrc.includes('pickAiToolId(ts)'));
const draftSrc = fs.readFileSync(path.join(root, 'server/src/services/TestDraftService.ts'), 'utf8');
check('草稿模板适配 capability 层级', draftSrc.includes('descendantCapabilities') && draftSrc.includes("granularity === 'menu'") && draftSrc.includes('能力清单'));

// ---- T09080：文件大小上限/来源校验/数据格式错误 ----
const require = createRequire(import.meta.url);
const { readPickedFiles, MAX_PICK_FILE_BYTES } = require('../../electron/file-dialog.js');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtask-t08887-'));
try {
  const small = path.join(tmpDir, 'small.txt');
  const big = path.join(tmpDir, 'big.bin');
  fs.writeFileSync(small, 'hello');
  fs.writeFileSync(big, Buffer.alloc(32, 1));
  const ok = await readPickedFiles([small]);
  check('文件选择正常读取', ok.files.length === 1 && ok.files[0].data.byteLength === 5 && !ok.error, JSON.stringify({ count: ok.files.length, error: ok.error }));
  const rejected = await readPickedFiles([small, big], { maxFileBytes: 16 });
  check('单文件超限被拒绝并保留其他文件', rejected.files.length === 1 && /\u4e0a\u9650/.test(rejected.error ?? ''), JSON.stringify({ files: rejected.files.length, error: rejected.error }));
  const totalRejected = await readPickedFiles([small, small], { maxTotalBytes: 7 });
  check('总大小超限被拒绝', totalRejected.files.length === 1 && /\u603b\u5927\u5c0f/.test(totalRejected.error ?? ''), JSON.stringify({ files: totalRejected.files.length, error: totalRejected.error }));
  check('默认单文件上限为 30MB', MAX_PICK_FILE_BYTES === 30 * 1024 * 1024, String(MAX_PICK_FILE_BYTES));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
const mainSrc = fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8');
const inputSrc = fs.readFileSync(path.join(root, 'web/src/ui/WorkspaceFileInput.tsx'), 'utf8');
check('open-files IPC 校验来源并使用发送者窗口', mainSrc.includes('isTrustedRendererUrl(evt.senderFrame?.url') && mainSrc.includes('BrowserWindow.fromWebContents(evt.sender)'));
check('主窗口与监控窗口禁止不可信导航', mainSrc.includes('guardWindowNavigation(mainWin)') && mainSrc.includes('guardWindowNavigation(win)'));
check('桌面文件未知格式显式报错', inputSrc.includes("throw new TypeError('桌面文件数据格式无效')") && !inputSrc.includes('return new Uint8Array(0)'));
check('桌面文件组装不再额外 buffer.slice 拷贝', !inputSrc.includes('bytes.buffer.slice'));

console.log(`\nT08887 修复门禁：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);