/**
 * T08720：AI「短任务」通道的超时策略（纯函数，无依赖，便于门禁断言）。
 *
 * 适用范围只有四条单轮改写：标题美化、标题简化、提示词优化、正文美化。
 * 背景：这四条默认按工具的 60s 超时执行，长详情或思考型模型经常在 60s 附近被掐断，
 * 用户侧只看到「美化失败 / 优化失败」。此处统一放大为 2 倍，其它调用（队列分发、
 * AI 控制台、周报等）仍按各自配置，不受影响。
 */
import type { ToolConfig } from '../adapters/types';

/** 翻倍系数：需求要求「精确翻倍」，不做四舍五入或改写成固定值 */
export const SHORT_TASK_TIMEOUT_FACTOR = 2;
/** 工具超时兜底默认值：与 db/schema.ts 的 timeout_ms DEFAULT 60000、各适配器 `?? 60000` 一致 */
export const DEFAULT_TOOL_TIMEOUT_MS = 60_000;
/** 正文美化的既有下限（T00796 为 120s，翻倍后 240s） */
export const POLISH_TIMEOUT_FLOOR_MS = 120_000;
/** 短任务翻倍后的硬上限：防止工具超时被误配成数小时，一次请求长期占住执行槽 */
export const MAX_SHORT_TASK_TIMEOUT_MS = 10 * 60_000;

const capTimeout = (ms: number) => Math.min(ms, MAX_SHORT_TASK_TIMEOUT_MS);

/** 标题美化 / 标题简化 / 提示词优化：工具超时（缺省 60s）× 2；CLI 通道同步翻倍。 */
export function withDoubledTimeout(config: ToolConfig): ToolConfig {
  const base = config.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
  const next: ToolConfig = { ...config, timeoutMs: capTimeout(base * SHORT_TASK_TIMEOUT_FACTOR) };
  // 豆包 CLI 适配器优先读 cli.timeoutMs；只改顶层会被 CLI 的 60s 默认值覆盖。
  if (config.cli) {
    const cliBase = config.cli.timeoutMs ?? base;
    next.cli = { ...config.cli, timeoutMs: capTimeout(cliBase * SHORT_TASK_TIMEOUT_FACTOR) };
  }
  return next;
}

/** 正文美化：原逻辑 max(工具超时, 120s) 整体再 × 2，并受短任务硬上限约束 */
export function polishTimeoutMs(config: ToolConfig): number {
  return capTimeout(Math.max(config.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS, POLISH_TIMEOUT_FLOOR_MS) * SHORT_TASK_TIMEOUT_FACTOR);
}

/** 正文美化配置版：顶层按 polishTimeoutMs，CLI 通道按自身超时同步放大。 */
export function withPolishTimeout(config: ToolConfig): ToolConfig {
  const timeoutMs = polishTimeoutMs(config);
  const next: ToolConfig = { ...config, timeoutMs };
  if (config.cli) {
    const cliBase = config.cli.timeoutMs ?? config.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    next.cli = {
      ...config.cli,
      timeoutMs: capTimeout(Math.max(cliBase, POLISH_TIMEOUT_FLOOR_MS) * SHORT_TASK_TIMEOUT_FACTOR),
    };
  }
  return next;
}
