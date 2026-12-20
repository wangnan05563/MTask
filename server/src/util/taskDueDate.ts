/**
 * 任务截止日期入参归一（T06302）。REST 与 MCP 必须共用同一真实日期校验，
 * 否则 MCP 可绕过 Web 日历的 2026-02-30 等非法值检查。
 */
export function normalizeDueDateInput(raw: unknown): { value?: string | null; error?: string } {
  if (raw === undefined) return {};
  if (raw === null || raw === '') return { value: null };
  if (typeof raw !== 'string') return { error: 'dueDate 必须为 YYYY-MM-DD 字符串或 null' };
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return { error: `dueDate 格式非法：${raw}（应为 YYYY-MM-DD）` };
  const [year, month, day] = trimmed.split('-').map(Number);
  const parsed = new Date(year, month - 1, day);
  // 形状合法但日期不存在（2026-02-30 / 2026-13-01）也拒收，避免日历把脏值落到相邻月份
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
    return { error: `dueDate 日期不存在：${trimmed}` };
  }
  return { value: trimmed };
}
