/**
 * T09225 质保运维三要素——前端展示与保存前校验（与服务端 validateMaintenanceResult 同口径）。
 * 仅用于 UX 预校验/展示；最终裁决仍以服务端校验为准。
 */
export const MAINTENANCE_SECTIONS = [
  { key: 'rootCause', label: '根因分析', aliases: ['根因分析', '根因'], tone: 'danger', badge: '根因' },
  { key: 'workaround', label: '临时解决方案', aliases: ['临时解决方案', '临时方案', '止血方案', '临时措施'], tone: 'warn', badge: '临时 · 止血' },
  { key: 'permanentFix', label: '彻底解决方案', aliases: ['彻底解决方案', '彻底方案', '根治方案', '永久解决方案', '长期解决方案'], tone: 'success', badge: '根治' },
] as const;
export type MaintenanceSectionKey = typeof MAINTENANCE_SECTIONS[number]['key'];
export const MAINTENANCE_TEMPLATE_SKELETON = '## 根因分析\n\n## 临时解决方案\n\n## 彻底解决方案\n';
export const MAINTENANCE_TEMPLATE = `## 根因分析
（请补充：触发问题的直接原因与根本原因；有证据链/日志/代码位置时写入）

## 临时解决方案
（请补充：已采取的止血/绕过措施，以及恢复服务所需步骤）

## 彻底解决方案
（请补充：根治措施；尚未完成时写成可执行、有边界、可判完成的行动项，并按需派生任务跟踪）

## 影响范围
（请补充：影响范围）

## 修复
（请补充：代码/配置改动点）

## 验证
（请补充：验证方式与结果）
`;
const PLACEHOLDER_WORDS = new Set(['无', '暂无', '待补充', 'n/a', 'na', '-', 'todo', '略']);
const PLACEHOLDER_PATTERNS = ['请补充', '请填写', '待补充', '占位'];
const MIN_BODY_CHARS = 10;

function normalizeHeading(s: string): string { return s.replace(/\s+/g, ''); }
export function isMaintenanceTask(t?: { project_type?: string } | null): boolean {
  return t?.project_type === 'maintenance';
}

export interface ParsedSection { key: MaintenanceSectionKey; label: string; body: string; hasHeading: boolean }

/** 逐行解析三要素章节（忽略 fenced code；标题支持 ATX 1-4 级或加粗独占行） */
export function parseMaintenanceSections(markdown: string): ParsedSection[] {
  const lines = (markdown ?? '').split(/\r?\n/);
  const headingRe = /^\s{0,3}(#{1,4})\s+(.+?)\s*[:：]?\s*$/;
  const boldRe = /^\s{0,3}\*\*(.+?)\*\*\s*[:：]?\s*$/;
  const anyHeadRe = /^\s{0,3}(#{1,6})\s+/;
  const found: Record<string, { bodyLines: string[]; start: number }> = {};
  let inFence = false;
  let current: string | null = null;
  const flush = () => { current = null; };
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^\s*(```|~~~)/.test(ln)) { inFence = !inFence; flush(); continue; }
    if (inFence) continue;
    let title = '';
    const m = headingRe.exec(ln);
    const b = boldRe.exec(ln);
    if (m) title = m[2];
    else if (b) title = b[1];
    if (title) {
      const norm = normalizeHeading(title);
      const sec = MAINTENANCE_SECTIONS.find((s) => s.aliases.some((a) => normalizeHeading(a) === norm));
      if (sec && !found[sec.key]) {
        current = sec.key;
        found[sec.key] = { bodyLines: [], start: i };
        continue;
      }
      flush();
      continue;
    }
    if (anyHeadRe.test(ln)) { flush(); continue; }
    if (current) found[current].bodyLines.push(ln);
  }
  return MAINTENANCE_SECTIONS.map((s) => ({
    key: s.key, label: s.label, hasHeading: !!found[s.key],
    body: (found[s.key]?.bodyLines.join('\n') ?? '').trim(),
  }));
}

function bodyIsPlaceholder(body: string): boolean {
  const compact = body.replace(/\s+/g, '');
  if (compact.length < MIN_BODY_CHARS) return true;
  const stripped = body.trim().replace(/^[。.;；,，!！?？]+|[。.;；,，!！?？]+$/g, '').toLowerCase();
  if (PLACEHOLDER_WORDS.has(stripped)) return true;
  if (/^（[\s\S]*）$/.test(body.trim()) || /^\([\s\S]*\)$/.test(body.trim())) return true;
  if (PLACEHOLDER_PATTERNS.some((p) => body.includes(p))) return true;
  return false;
}

export function validateMaintenanceResult(markdown: string): { ok: boolean; missing: MaintenanceSectionKey[]; missingLabels: string[]; parsed: ParsedSection[] } {
  const parsed = parseMaintenanceSections(markdown);
  const missing: MaintenanceSectionKey[] = [];
  const missingLabels: string[] = [];
  for (const sec of parsed) {
    if (!sec.hasHeading || bodyIsPlaceholder(sec.body)) { missing.push(sec.key); missingLabels.push(sec.label); }
  }
  return { ok: missing.length === 0, missing, missingLabels, parsed };
}

/** 生成缺失章节的纯标题骨架（已存在标题不重复插入；仅返回需要追加的文本） */
export function missingSkeleton(markdown: string, missing: MaintenanceSectionKey[]): string {
  const parsed = parseMaintenanceSections(markdown);
  const titles = missing
    .map((k) => MAINTENANCE_SECTIONS.find((s) => s.key === k)!)
    .filter((s) => !parsed.find((p) => p.key === s.key)?.hasHeading)
    .map((s) => `## ${s.label}`);
  if (titles.length === 0) return '';
  const base = (markdown ?? '').replace(/\s+$/, '');
  return `${base ? `${base}\n\n` : ''}${titles.join('\n\n')}\n`;
}

export function insertMissingSkeleton(markdown: string, missing: MaintenanceSectionKey[]): string {
  const add = missingSkeleton(markdown, missing);
  return add || markdown;
}