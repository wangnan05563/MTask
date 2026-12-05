# T06628 项目/产品作用域控件限定测试菜单（2026-12-05）

## 结论

顶栏「项目 / 产品」维度切换与作用域下拉改为**只在「测试」一级菜单下渲染**；
其他菜单（首页 / 任务 / 项目 / AI 控制台 / 设置）不再出现该控件，不占布局、无隐藏占位。

## 改动

- `web/src/App.tsx`：顶栏 `ScopeSwitcher` 与紧随其后的 `ProjectSortButton` 包进
  `activeGroup.key === 'test' && (...)`；离开测试组时 `collapseToProjectDimension()`
  仍保留，持久化的产品维度会自动收敛回项目维度。
- `web/src/ui/nav/ScopeSwitcher.tsx`：去掉 `testGroupActive` 入参与「非测试页点产品维度回弹」
  的死分支（控件已不可能在非测试页挂载），同步删掉 `notice` 状态与提示。

## 验证（隔离预览 + 无头浏览器 DOM）

构建：`npm run build`（`tsc --noEmit` + vite）通过，产物 `index-EhPQs2C7.js`。

预览：`vite preview --port 4173` 伺服新 `dist`，用 Edge headless `--dump-dom` 读渲染结果：

| 深链 | 顶栏分组 | `data-t06480="scope-switcher"` |
| --- | --- | --- |
| `#/project/<id>/tasks` | 任务 | **0（不渲染）** |
| `#/project/<id>/test-dashboard` | 测试 | 1（正常渲染） |

任务页顶栏只剩分组名与二级页签，无项目/产品按钮与下拉；测试页两者齐全。

## 人工抽查步骤

1. 打开任务页，确认顶栏没有「项目 | 产品」按钮组，也没有项目下拉；
2. 切到测试 → 测试看板，确认按钮组与项目下拉出现；
3. 在测试页切到「产品」维度，再切回任务页，确认自动回到项目维度（`scope-collapsed` 提示一次性出现）。
