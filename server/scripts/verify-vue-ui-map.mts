#!/usr/bin/env node
/**
 * Vue 3（vue-router）UI 地图解析回归门禁。
 *
 * 背景：MorningBrief 二期前端在 apps/admin-web（Vue 3 + vue-router + src/views），
 * UI 地图分析器原先只认 React 的 web/src/pages + primaryNavGroups.ts，直接报
 * 「未在工作空间内发现前端工程」。本脚本锁定三条口径：
 *  1. 只取 `meta.title` 且非 `hidden` 的路由，public/login、动态详情不建页面节点；
 *  2. `meta.group` 作为一级导航分组，未分组归「其他页面」；
 *  3. `@/` 别名与相对 import 都能解析到真实 .vue 文件。
 */
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildVueRouteMapGroups,
  extractFunctions,
  parseFlatJsStrings,
  parseVueMenu,
  parseVueRouteMap,
  parseVueRoutes,
  resolveVueComponent,
} from '../src/services/TestMapAnalyzeService.ts';

const ROUTER = `
import { createRouter, createWebHistory } from 'vue-router';

const routes = [
  { path: '/login', component: () => import('../views/login/Login.vue'), meta: { public: true } },
  {
    path: '/',
    component: Layout,
    children: [
      { path: '', redirect: '/review' },
      { path: 'review', component: () => import('../views/review/ReviewList.vue'), meta: { title: '内容审核', group: '内容运营' } },
      { path: 'channels', component: () => import('@/views/channel/ChannelManagement.vue'), meta: { title: '频道管理', group: '内容运营' } },
      { path: 'channels/:id', component: () => import('../views/channel/ChannelDetail.vue'), meta: { title: '频道详情', hidden: true } },
      { path: 'about', component: () => import('../views/about/About.vue'), meta: { title: '关于' } },
    ],
  },
];

export default createRouter({ history: createWebHistory(), routes });
`;

const groups = parseVueRoutes(ROUTER);
assert.equal(groups.length, 2, '应解析出「内容运营」和「其他页面」两个分组');
assert.deepEqual(
  groups.map((g) => g.label),
  ['内容运营', '其他页面'],
  '分组顺序应与路由出现顺序一致',
);
assert.deepEqual(
  groups[0].pages.map((p) => `${p.route}|${p.label}`),
  ['/review|内容审核', '/channels|频道管理'],
  '嵌套在布局 children 下的路由应拼成绝对路径',
);
assert.deepEqual(
  groups[1].pages.map((p) => p.label),
  ['关于'],
  '无 meta.group 的页面归入「其他页面」',
);
assert.ok(
  !groups.some((g) => g.pages.some((p) => p.route === '/login')),
  'public 登录页不建页面节点',
);
assert.ok(
  !groups.some((g) => g.pages.some((p) => p.label === '频道详情')),
  'hidden 动态详情页不建页面节点',
);

// import() 路径解析：相对路径与 @/ 别名都要落到真实文件
const routerFile = 'D:/repo/apps/admin-web/src/router/index.js';
const srcRoot = 'D:/repo/apps/admin-web/src';
assert.equal(
  path.normalize(resolveVueComponent(routerFile, srcRoot, '../views/review/ReviewList.vue')),
  path.normalize('D:/repo/apps/admin-web/src/views/review/ReviewList.vue'),
);
assert.equal(
  path.normalize(resolveVueComponent(routerFile, srcRoot, '@/views/about/About.vue')),
  path.normalize('D:/repo/apps/admin-web/src/views/about/About.vue'),
);

// Vue 模板的功能点提取：el-button @click + el-input placeholder
const fns = extractFunctions(
  'apps/admin-web/src/views/review/ReviewList.vue',
  `<el-button type="primary" @click="handleSave">保存</el-button>
   <el-input v-model="keyword" placeholder="搜索频道" />`,
);
assert.deepEqual(
  fns.map((f) => `${f.title}|${f.symbol}`),
  ['保存|handleSave', '填写搜索频道|el-input:搜索频道'],
  'el-button 的 @click 与 el-input 的 placeholder 都应成为功能点',
);

console.log('[OK] Vue UI 地图解析 3 组断言通过');

// 无 vue-router 的菜单配置型 Vue（KarpathyWiki 四期）：menuGroupDefs + menuItems
const MENU = `
export const menuGroupDefs: MenuGroupDef[] = [
  { key: 'knowledge', label: '知识' },
  { key: 'system', label: '系统' },
];
export const menuItems: MenuItemDef[] = [
  { key: 'dashboard', label: '仪表盘', group: 'knowledge' },
  { key: 'browse', label: '知识浏览', group: 'knowledge' },
  { key: 'config', label: '配置中心', group: 'system' },
];
`;
const menuGroups = parseVueMenu(MENU);
assert.deepEqual(
  menuGroups.map((g) => g.label),
  ['知识', '系统'],
  '菜单分组应按 menuGroupDefs 顺序输出',
);
assert.deepEqual(
  menuGroups[0].pages.map((p) => `${p.route}|${p.label}`),
  ['#/dashboard|仪表盘', '#/browse|知识浏览'],
  '菜单页 route 应为 #/<key>，且按 menuItems 顺序挂到分组下',
);
assert.equal(menuGroups[1].pages[0].route, '#/config', '系统分组页面 route 应正确');

console.log('[OK] Vue 菜单配置解析断言通过');

// 非标准按钮/输入写法：Ant Design Button、自定义 TipButton、Vue i18n 属性表达式
const antdFns = extractFunctions(
  'frontend/src/pages/Tasks/TaskList.tsx',
  `<Button type="primary" onClick={handleCreate}>新建任务</Button>
   <Input placeholder="搜索任务" />`,
);
assert.deepEqual(
  antdFns.map((f) => `${f.title}|${f.symbol}`),
  ['新建任务|handleCreate', '填写搜索任务|Input:搜索任务'],
  'Ant Design Button/Input 应成为功能点',
);

const dict = new Map([['tb.compare', '开始比对'], ['tb.compareTip', '加载两个包并生成差异']]);
const vueI18nFns = extractFunctions(
  'webui/src/components/ToolBar.vue',
  `<button @click="doCompare" :aria-label="t('tb.compare')" :title="t('tb.compareTip')"></button>`,
  (key) => dict.get(key),
);
assert.deepEqual(
  vueI18nFns.map((f) => `${f.title}|${f.symbol}`),
  ['开始比对|doCompare'],
  'Vue 的 :aria-label="t(key)" 应解析成中文，而不是把 t( 当标题',
);

const tipFns = extractFunctions(
  'frontend/src/pages/Dashboard/index.tsx',
  `<TipButton icon={<RobotOutlined />} onClick={openCopilot} tip="打开只读副驾" />`,
);
assert.deepEqual(
  tipFns.map((f) => `${f.title}|${f.symbol}`),
  ['打开只读副驾|openCopilot'],
  '业务自定义 TipButton 的 tip 文案应成为功能点',
);

console.log('[OK] 非标准按钮与 i18n 文案提取断言通过');

// KarpathyWiki 四期暴露的占位/条件节点：表达式 placeholder、script/注释假按钮、label 关联
const weakFns = extractFunctions(
  'frontend/src/views/Config.vue',
  `<template>
     <el-input :placeholder="p.placeholder" />
     <el-input :placeholder="aiModelPlaceholder" />
     <el-input :placeholder="matchedSharedPreset?.model ?? '请输入模型名称'" />
     <label for="modelName">模型名称</label>
     <el-input id="modelName" :placeholder="aiModelPlaceholder" />
     <div class="filter-label">来源</div>
     <el-select placeholder="来源筛选" />
     <input type="file" placeholder="选择导出文件（.json）" />
     <IconActionButton :label="testRunning ? '停止' : '试运行'" />
   </template>
   <script setup>const fake = '<el-button>脚本假按钮</el-button>';</script>`,
);
assert.deepEqual(
  weakFns.map((f) => `${f.title}|${f.symbol}|${f.quality}`),
  ['填写模型名称|el-input:模型名称|strong', '选择来源|el-select:来源|strong', '选择导出文件（.json）|input:选择导出文件（.json）|fallback'],
  '表达式 placeholder 必须丢弃；有 label 的输入框用 label，选择器/文件框用「选择」而不是「填写」',
);

const fakeFns = extractFunctions(
  'frontend/src/views/Browse.vue',
  `<!-- <el-button>注释假按钮</el-button> -->
   <template><el-button>真实保存</el-button></template>
   <script setup>const fake = '<el-button>脚本假按钮</el-button>';</script>`,
);
assert.deepEqual(
  fakeFns.map((f) => f.title),
  ['真实保存'],
  'HTML 注释与 <script> 内的按钮不得进入 UI 地图',
);

const stateFns = extractFunctions(
  'frontend/src/views/Browse.vue',
  `<el-button>保存</el-button>
   <div v-if="mode === 'draft'"><el-button>批量发布</el-button></div>
   <el-tab-pane label="AI 配置"><el-button>测试连接</el-button></el-tab-pane>
   <el-dialog title="高级设置"><el-button>确认</el-button></el-dialog>`,
);
const stateOf = (title: string) => stateFns.find((f) => f.title === title);
assert.equal(stateOf('保存')?.requiresState, false, '默认可见按钮不应被标记依赖状态');
assert.equal(stateOf('批量发布')?.requiresState, true, 'v-if 模式分支按钮应标记需前置状态');
assert.match(stateOf('批量发布')?.context ?? '', /草稿审核/, 'mode === draft 应生成可读的切换模式提示');
assert.match(stateOf('测试连接')?.context ?? '', /AI 配置.*页签/, 'el-tab-pane 应生成切换页签提示');
assert.match(stateOf('确认')?.context ?? '', /高级设置.*弹层/, 'el-dialog 应生成打开弹层提示');

console.log('[OK] 占位表达式、script/注释、条件上下文断言通过');

/* ------------------------------------------------------------------ *
 * Vue 2 动态权限路由（BEMP）：router 只有登录壳，页面清单在「路由→组件」映射表
 * ------------------------------------------------------------------ */
const ROUTE_MAP = `
export default {
  '/be/barter/guarntrtrust/guarntrTrustAppl': () => import(/* webpackChunkName: "be" */\`@views/bizViews/be/barter/guarntrtrust/guarntrTrustAppl.vue\`),
  '/ce/acpt/apply': () => import('@/views/bizViews/ce/acpt/apply.vue'),
  // '/old/page': () => import('@/views/bizViews/old/Page.vue'),
};
`;
const routeEntries = parseVueRouteMap(ROUTE_MAP);
assert.deepEqual(
  routeEntries.map((e) => e.route),
  ['/be/barter/guarntrtrust/guarntrTrustAppl', '/ce/acpt/apply'],
  '路由映射表应解析出真实条目，注释掉的行不得进入结果',
);
assert.equal(routeEntries.length, 2, '注释掉的映射不应生成页面');
assert.equal(
  path.normalize(resolveVueComponent('D:/x/src/api/index.js', 'D:/x/src', '@views/bizViews/a/B.vue')),
  path.normalize('D:/x/src/views/bizViews/a/B.vue'),
  'BEMP 的 @views 别名应解析到 src/views',
);

const LEGACY_ROUTES = `
import Login from '@/views/login.vue';
export const constantRouterMap = [
  { path: '/login', component: Login, hidden: true },
  { path: '/main', name: '首页', component: () => import('@/views/mainIndex.vue') },
];
`;
const legacyGroups = parseVueRoutes(LEGACY_ROUTES);
assert.deepEqual(
  legacyGroups.flatMap((g) => g.pages.map((p) => `${p.route}|${p.label}`)),
  ['/main|首页'],
  '旧版 export const 路由应可解析：name 兜底标题、顶层 hidden 不建页面',
);

const ZH_DICT = `// window.zh_cn = {\nexport default { m: { i: { common: { search: "查询" }, billInfo: { billType: "票据类型" } } } } }`;
assert.equal(parseFlatJsStrings(ZH_DICT).get('m.i.common.search'), '查询', '嵌套语言包应扁平化成点分键');

const zhMap = new Map([
  ['m.i.common.search', '查询'],
  ['m.i.billInfo.billType', '票据类型'],
]);
const huiFns = extractFunctions(
  'frontend/src/views/bizViews/be/Demo.vue',
  `<h-form-item :label="$t('m.i.billInfo.billType')"><h-select v-model="form.billType"></h-select></h-form-item>
   <h-button type="primary" @click="formSearch()">{{$t('m.i.common.search')}}</h-button>`,
  (key) => zhMap.get(key),
);
assert.deepEqual(
  huiFns.map((f) => `${f.title}|${f.symbol}`),
  ['查询|button:查询', '选择票据类型|h-select:票据类型'],
  'h-ui 的 h-button/h-select 应结合中文语言包生成可读功能点',
);

const routeDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mtask-vue-route-map-'));
const writePage = async (rel: string, title: string) => {
  const abs = path.join(routeDir, 'src', rel);
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, `<!--${title}-->\n<template><div /></template>`, 'utf8');
  return abs;
};
await writePage('views/be/a.vue', '甲页面');
await writePage('views/be/b.vue', '乙页面');
await writePage('views/ce/c.vue', '丙页面');
await writePage('views/ce/d.vue', '丁页面');
const weakPage = path.join(routeDir, 'src', 'views', 'be', 'payConfirmResponseMain.vue');
await fsp.writeFile(weakPage, '<template><!--查询表单--><div /></template>', 'utf8');
const built = await buildVueRouteMapGroups(
  [
    { route: '/be/a', componentFile: '@views/be/a.vue' },
    { route: '/be/b', componentFile: '@views/be/b.vue' },
    { route: '/ce/c', componentFile: '@views/ce/c.vue' },
    { route: '/ce/d', componentFile: '@views/ce/d.vue' },
  ],
  {
    routeMapFile: path.join(routeDir, 'src/api/index.js'),
    srcRoot: path.join(routeDir, 'src'),
    pageCap: 2,
    routeMapSource: '// /******************************be模块***********************************/',
  },
);
assert.equal(built.candidates, 4, '应按映射表统计候选页面');
assert.equal(built.sampled, 2, 'pageCap 应限制抽样页面数');
assert.deepEqual(
  built.groups.map((g) => `${g.label}|${g.pages.map((p) => p.label).join(',')}`),
  ['be模块|甲页面', 'ce 模块|丙页面'],
  '大型工程应按模块轮转抽样，保证每个业务模块都有覆盖',
);

const builtAll = await buildVueRouteMapGroups(
  [
    { route: '/be/a', componentFile: '@views/be/a.vue' },
    { route: '/be/b', componentFile: '@views/be/b.vue' },
    { route: '/ce/c', componentFile: '@views/ce/c.vue' },
    { route: '/ce/d', componentFile: '@views/ce/d.vue' },
    { route: '/be/payConfirmResponseMain', componentFile: '@views/be/payConfirmResponseMain.vue' },
  ],
  {
    routeMapFile: path.join(routeDir, 'src/api/index.js'),
    srcRoot: path.join(routeDir, 'src'),
    pageCap: 10,
  },
);
const weak = builtAll.groups.flatMap((g) => g.pages).find((p) => p.route === '/be/payConfirmResponseMain');
assert.equal(weak?.quality, 'weak', '<template> 内的 <!--查询表单--> 不得当页面标题，应回退为文件名并标记弱证据');
assert.equal(weak?.label, 'pay Confirm Response Main', '无页面级标题时用文件名兜底');

// PRD 只写页面路径时应按路由证据保留模块，不能因为模块中文名未出现就把整个模块裁掉
const builtScoped = await buildVueRouteMapGroups(
  [
    { route: '/be/a', componentFile: '@views/be/a.vue' },
    { route: '/be/b', componentFile: '@views/be/b.vue' },
    { route: '/ce/c', componentFile: '@views/ce/c.vue' },
    { route: '/ce/d', componentFile: '@views/ce/d.vue' },
  ],
  {
    routeMapFile: path.join(routeDir, 'src/api/index.js'),
    srcRoot: path.join(routeDir, 'src'),
    pageCap: 10,
    routeMapSource: '// /******************************be模块***********************************/',
    prdTerms: ['/ce/c'],
    prdText: '本次范围：/ce/c 页面改造',
  },
);
assert.deepEqual(builtScoped.groups.map((g) => g.label), ['ce 模块'], '路径命中只应保留 ce 模块');
assert.equal(builtScoped.candidates, 4, 'candidates 仍应保留过滤前总数');
assert.deepEqual(builtScoped.pruned, { totalModules: 2, keptModules: 1, droppedEntries: 2 }, '预收敛应返回丢弃统计');
await fsp.rm(routeDir, { recursive: true, force: true });

console.log('[OK] Vue 动态路由映射表与 h-ui 功能点断言通过');