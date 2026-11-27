/**
 * T06504（十一期 M5.3 / PRD §S6、FR-CLOSE-05、AC-23）：
 * 质量周报：按自然周（周一 00:00 UTC ~ 下周一）聚合测试看板 KPI，一键导出 Markdown / JSON / PDF。
 *
 * 口径：
 *  - KPI 全部复用 `getTestStats` 单源，周报只给定时点与 7 天窗口，不另写公式；
 *  - 0 分母沿用看板 N/A 文案；Top 失败/Flaky/成本取同一份 stats；
 *  - 导出写 `test.weekly_report.export` 审计；聚合态（全部项目/全部产品）只读，导出不触发写操作。
 */
import { existsSync } from 'node:fs';
import { TestMapError, writeTestAudit } from './TestMapService';
import { getTestStats, type KpiValue } from './TestStatsService';

export type WeeklyReportFormat = 'md' | 'json' | 'pdf';

export interface WeeklyReportInput {
  projectId?: string;
  productKey?: string;
  dimension?: string;
  testType?: string;
  weekStart?: string;
  format?: string;
  generatedBy?: string;
}

export interface WeeklyReportResult {
  filename: string;
  content: string | Buffer;
  contentType: string;
  format: WeeklyReportFormat;
  week: { start: string; end: string; label: string };
  stats: Record<string, unknown>;
}

const FORMATS = new Set<WeeklyReportFormat>(['md', 'json', 'pdf']);

function parseFormat(format: unknown): WeeklyReportFormat {
  const f = String(format || 'md').toLowerCase() as WeeklyReportFormat;
  if (!FORMATS.has(f)) throw new TestMapError('TEST_422_REPORT_FORMAT', `非法周报格式：${String(format)}（仅 md|json|pdf）`);
  return f;
}

/** 给定日期归一到该周周一（UTC）；缺省取「上一个完整自然周」。 */
export function resolveWeekStart(input?: string): Date {
  let d: Date;
  if (input) {
    const m = /^\d{4}-\d{2}-\d{2}$/.exec(input);
    if (!m) throw new TestMapError('TEST_422_WEEK_START', `weekStart 需为 YYYY-MM-DD：${input}`);
    d = new Date(`${input}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime())) throw new TestMapError('TEST_422_WEEK_START', `非法日期：${input}`);
  } else {
    d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() - 7);
  }
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - day + 1);
  return d;
}

const pct = (n: number | null) => (n === null ? 'N/A' : `${(n * 100).toFixed(1)}%`);
const money = (n: number | null) => (n === null ? 'N/A' : `¥${Number(n).toFixed(4)}`);
const count = (n: number | null) => (n === null ? 'N/A' : String(n));

function kpiText(k: KpiValue | undefined): string {
  if (!k || k.value === null || k.value === undefined) return 'N/A';
  if (k.unit === '%') return pct(Number(k.value));
  if (k.unit === '元' || k.unit === '元/用例') return money(Number(k.value));
  if (k.unit === 'ms') return `${Number(k.value).toFixed(0)} ms`;
  return `${k.value} ${k.unit}`;
}

function markdownReport(week: { start: string; end: string; label: string }, scope: Record<string, unknown>, stats: Record<string, unknown>, generatedAt: string): string {
  const kpis = stats.kpis as Record<string, any>;
  const coverage = kpis.coverage;
  const trend = (stats.trend as Array<Record<string, unknown>>) ?? [];
  const failures = (stats.topFailures as Array<Record<string, unknown>>) ?? [];
  const flaky = (stats.flaky as Array<Record<string, unknown>>) ?? [];
  const costs = (stats.costs as Array<Record<string, unknown>>) ?? [];
  const lines: string[] = [];
  lines.push(`# 测试质量周报（${week.label}）`);
  lines.push('');
  lines.push(`- 作用域：${String(scope.scopeKey ?? '—')}（${String(stats.scope && (stats.scope as Record<string, unknown>).dimension || 'project')}）`);
  lines.push(`- 测试类型：${String((stats.scope as Record<string, unknown> | undefined)?.testType ?? 'ui')}`);
  lines.push(`- 统计窗口：${week.start} ~ ${week.end}（7 天）`);
  lines.push(`- 生成时间：${generatedAt}`);
  lines.push('');
  lines.push('## KPI');
  lines.push('');
  lines.push('| 指标 | 值 | 分子/分母 | 口径 |');
  lines.push('| --- | --- | --- | --- |');
  const row = (label: string, k: KpiValue | undefined) => {
    const denom = k?.denominator === null || k?.denominator === undefined ? 'N/A' : `${k?.numerator ?? 0}/${k?.denominator}`;
    lines.push(`| ${label} | ${kpiText(k)} | ${denom} | ${k?.formula ?? ''} |`);
  };
  row('加权覆盖率', coverage?.weighted);
  row('执行覆盖率', coverage?.execution);
  row('通过率', kpis.passRate);
  row('断言通过率', kpis.assertionRate);
  row('增量误报率', kpis.fpr);
  row('Flaky 率', kpis.flakyRate);
  row('开放缺陷', kpis.openIssues);
  row('缺陷 MTTR', kpis.mttr);
  row('运行成本', kpis.cost);
  row('Token 消耗', kpis.tokens);
  row('单通过用例成本', kpis.perPassedCase);
  lines.push('');
  lines.push(`- 覆盖率分层：菜单 ${pct(coverage?.menu?.value ?? null)} / 页面 ${pct(coverage?.page?.value ?? null)} / 功能 ${pct(coverage?.function?.value ?? null)}`);
  lines.push(`- Flaky 组合：${count(Number(kpis.flakyCount ?? 0))} 个（可评估 ${count(Number(kpis.flakyEligible ?? 0))} 个）`);
  if (stats.performance) {
    const p = stats.performance as Record<string, any>;
    lines.push(`- 性能：场景 ${count(Number(p.scenarios ?? 0))} 个，P95 均值 ${p.p95 ?? 'N/A'} ms，吞吐 ${p.throughput ?? 'N/A'}，错误率 ${p.errorRate === null ? 'N/A' : pct(Number(p.errorRate))}，回归失败 ${count(Number(p.regressedCount ?? 0))}`);
  }
  lines.push('');
  lines.push('## 失败 Top');
  lines.push('');
  lines.push('| 节点 | 标题 | 失败数 |');
  lines.push('| --- | --- | --- |');
  if (failures.length === 0) lines.push('| — | 本周无失败 | 0 |');
  else for (const f of failures.slice(0, 10)) lines.push(`| ${String(f.nodeTitle || f.nodeId || '—')} | ${String(f.title ?? '')} | ${String(f.failures ?? 0)} |`);
  lines.push('');
  lines.push('## Flaky Top');
  lines.push('');
  lines.push('| 节点 | 任务 | 指纹 | 次数 | 翻转 |');
  lines.push('| --- | --- | --- | --- | --- |');
  if (flaky.length === 0) lines.push('| — | 本周无 Flaky | — | 0 | 0 |');
  else for (const f of flaky.slice(0, 10)) lines.push(`| ${String(f.nodeTitle || f.nodeId || '—')} | ${String(f.taskNo ?? f.taskId ?? '')} | ${String(f.fingerprint ?? '')} | ${String(f.runs ?? '')} | ${String(f.flips ?? '')} |`);
  lines.push('');
  lines.push('## 趋势（近 7 天）');
  lines.push('');
  lines.push('| 日期 | 运行数 | 通过率 |');
  lines.push('| --- | --- | --- |');
  for (const t of trend) lines.push(`| ${String(t.date ?? '')} | ${String(t.runs ?? 0)} | ${t.passRate === null ? 'N/A' : pct(Number(t.passRate))} |`);
  lines.push('');
  lines.push('## 成本');
  lines.push('');
  lines.push('| 平台 | 模型 | 节点 | 运行数 | Tokens | 成本 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  if (costs.length === 0) lines.push('| — | — | — | 0 | 0 | ¥0 |');
  else for (const c of costs.slice(0, 10)) lines.push(`| ${String(c.platform ?? '')} | ${String(c.model ?? '')} | ${String(c.node ?? '')} | ${String(c.runs ?? 0)} | ${String(c.tokens ?? 0)} | ${money(Number(c.cost ?? 0))} |`);
  lines.push('');
  lines.push('> 数据源：`GET /api/test/overview` 单源 KPI；0 分母显示 N/A；周报只读聚合，不触发分析/执行写操作。');
  return `${lines.join('\n')}\n`;
}

async function pdfReport(week: { start: string; end: string; label: string }, stats: Record<string, unknown>, generatedAt: string): Promise<Buffer> {
  const PDFDocument = (await import('pdfkit')).default;
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  const FONT = 'C:/Windows/Fonts/simhei.ttf';
  if (process.platform === 'win32' && existsSync(FONT)) doc.font(FONT);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve) => doc.on('end', () => resolve()));
  const kpis = stats.kpis as Record<string, any>;
  const coverage = kpis.coverage;
  doc.fontSize(18).text(`测试质量周报（${week.label}）`);
  doc.fontSize(10).text(`窗口：${week.start} ~ ${week.end}　生成：${generatedAt}`).moveDown(0.8);
  doc.fontSize(13).text('KPI', { underline: true }).moveDown(0.3);
  const kpisList: Array<[string, KpiValue | undefined]> = [
    ['加权覆盖率', coverage?.weighted], ['执行覆盖率', coverage?.execution], ['通过率', kpis.passRate],
    ['断言通过率', kpis.assertionRate], ['增量误报率', kpis.fpr], ['Flaky 率', kpis.flakyRate],
    ['开放缺陷', kpis.openIssues], ['缺陷 MTTR', kpis.mttr], ['运行成本', kpis.cost],
    ['Token 消耗', kpis.tokens], ['单通过用例成本', kpis.perPassedCase],
  ];
  for (const [label, k] of kpisList) doc.fontSize(10).text(`• ${label}：${kpiText(k)}（${k?.numerator ?? 0}/${k?.denominator ?? 'N/A'}）`);
  doc.moveDown(0.6).fontSize(13).text('失败 Top', { underline: true }).moveDown(0.3);
  const failures = (stats.topFailures as Array<Record<string, unknown>>) ?? [];
  if (!failures.length) doc.fontSize(10).text('本周无失败。');
  else for (const f of failures.slice(0, 10)) doc.fontSize(10).text(`• ${String(f.nodeTitle || f.nodeId || '—')} / ${String(f.title ?? '')}：${String(f.failures ?? 0)} 次`);
  doc.moveDown(0.6).fontSize(13).text('Flaky Top', { underline: true }).moveDown(0.3);
  const flaky = (stats.flaky as Array<Record<string, unknown>>) ?? [];
  if (!flaky.length) doc.fontSize(10).text('本周无 Flaky。');
  else for (const f of flaky.slice(0, 10)) doc.fontSize(10).text(`• ${String(f.nodeTitle || f.nodeId || '—')}：${String(f.runs ?? '')} 次运行 / ${String(f.flips ?? '')} 次翻转`);
  doc.moveDown(0.6).fontSize(10).fillColor('#666666').text('数据源：测试看板单源 KPI；0 分母显示 N/A；周报只读聚合。');
  doc.end();
  await done;
  return Buffer.concat(chunks);
}

export async function buildWeeklyReport(input: WeeklyReportInput): Promise<WeeklyReportResult> {
  const format = parseFormat(input.format);
  const start = resolveWeekStart(input.weekStart);
  const endExclusive = new Date(start.getTime() + 7 * 86400_000);
  const endInclusive = new Date(endExclusive.getTime() - 86400_000);
  const week = {
    start: start.toISOString(),
    end: endInclusive.toISOString().slice(0, 10),
    label: `${start.toISOString().slice(0, 10)} ~ ${endInclusive.toISOString().slice(0, 10)}`,
  };
  const generatedAt = new Date().toISOString();
  const testType = String(input.testType || 'ui');
  const dimension = String(input.dimension || (input.productKey ? 'product' : 'project'));
  const stats = getTestStats({
    testType,
    dimension,
    projectId: input.projectId,
    productKey: input.productKey,
    windowDays: 7,
    trendDays: 7,
    asOf: endExclusive.toISOString(),
  });
  const scope = (stats.scope as Record<string, unknown>) ?? {};
  const base = `test-weekly-${testType}-${start.toISOString().slice(0, 10)}`;
  let content: string | Buffer;
  let contentType: string;
  if (format === 'json') {
    content = JSON.stringify({ week, generatedAt, scope, stats }, null, 2);
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'pdf') {
    content = await pdfReport(week, stats, generatedAt);
    contentType = 'application/pdf';
  } else {
    content = markdownReport(week, scope, stats, generatedAt);
    contentType = 'text/markdown; charset=utf-8';
  }
  writeTestAudit(testType, 'test.weekly_report.export', 'weekly_report', week.start, { format, week, projectId: input.projectId ?? '', productKey: input.productKey ?? '' }, input.generatedBy ?? 'local');
  return { filename: `${base}.${format === 'md' ? 'md' : format}`, content, contentType, format, week, stats };
}
