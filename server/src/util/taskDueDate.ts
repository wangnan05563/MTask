/**
 * 任务截止日期入参归一（T06302）。REST 与 MCP 必须共用同一真实日期校验，
 * 否则 MCP 可绕过 Web 日历的 2026-02-30 等非法值检查。
 */
export function normalizeDueDateInput(raw: unknown, label = 'dueDate'): { value?: string | null; error?: string } {
  if (raw === undefined) return {};
  if (raw === null) return { value: null };
  if (typeof raw !== 'string') return { error: `${label} 必须为 YYYY-MM-DD 字符串或 null` };
  const trimmed = raw.trim();
  // 纯空白按“清空”处理，避免表单清空后残留空格被判非法。
  if (trimmed === '') return { value: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return { error: `${label} 格式非法：${raw}（应为 YYYY-MM-DD）` };
  const [year, month, day] = trimmed.split('-').map(Number);
  // 纯日历校验，不依赖本地时区 Date 构造（避免午夜夏令时跳变时区的误判）。
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const maxDay = month >= 1 && month <= 12 ? daysInMonth[month - 1] : 0;
  // 形状合法但日期不存在（2026-02-30 / 2026-13-01）也拒收，避免日历把脏值落到相邻月份
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > maxDay) {
    return { error: `${label} 日期不存在：${trimmed}` };
  }
  return { value: trimmed };
}
