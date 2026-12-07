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
import path from 'node:path';
import {
  extractFunctions,
  parseVueMenu,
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