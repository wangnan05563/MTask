import { Activity, Boxes, CalendarRange, FlaskConical, Gauge, Home, Inbox, LayoutDashboard, Lightbulb, ListChecks, ListOrdered, ListTodo, Map, Rocket, ScrollText, Settings, Sparkles, type LucideIcon } from 'lucide-react';

/**
 * T03184（PM-102）：页面路由单源。
 *
 * 命令面板的页面直达列表、深链合法页签都从这里生成。
 * T06289 起一级导航收敛为 5 个入口，分组关系见 `ui/nav/primaryNav.ts`；
 * 本表保留全部页面键，确保旧链接、命令面板与深链仍能逐页直达。
 */

export type Tab = 'dashboard' | 'inbox' | 'tasks' | 'test-dashboard' | 'test-map' | 'test-tasks' | 'test-runs' | 'test-run-detail' | 'test-task-monitor' | 'aitools' | 'prompts' | 'req' | 'plan' | 'queue' | 'report' | 'cicd' | 'exec-sessions' | 'settings';

export const TABS: { key: Tab; label: string; icon: LucideIcon }[] = [
  { key: 'dashboard', label: '首页', icon: Home },
  { key: 'inbox', label: '收件箱', icon: Inbox }, // T06295（REQ-032）：首页二级页签
  { key: 'tasks', label: '任务', icon: ListTodo },
  { key: 'test-dashboard', label: '测试看板', icon: LayoutDashboard },
  { key: 'test-map', label: '测试地图', icon: Map },
  { key: 'test-tasks', label: '测试任务', icon: ListChecks },
  { key: 'test-runs', label: '测试运行', icon: Activity },
  { key: 'test-run-detail', label: '测试运行详情', icon: FlaskConical },
  { key: 'test-task-monitor', label: '测试任务监控', icon: Gauge },
  { key: 'aitools', label: '模型', icon: Boxes },
  { key: 'prompts', label: '提示词', icon: ScrollText },
  { key: 'req', label: '通用需求', icon: Lightbulb },
  { key: 'plan', label: '项目管理', icon: CalendarRange }, // T00664：更名——后续定位为项目管理模块
  // T01154：仪表盘入口提升为「首页」；T06289：原 AI 工作台归入「项目 / 能力中心」
  { key: 'report', label: '能力中心', icon: Sparkles },
  { key: 'cicd', label: 'CI/CD', icon: Rocket },
  { key: 'queue', label: '队列', icon: ListOrdered },
  { key: 'exec-sessions', label: '执行会话', icon: Activity }, // T01271-FR1.4：外部平台执行会话观测面板
  { key: 'settings', label: '设置', icon: Settings },
];
