/**
 * T06417：PRD 关联 HTML Demo 的持久化与元信息。
 *
 * 设计口径：
 * - 一份 PRD 对应一个「当前」Demo（上传即替换），文件落 `DATA_DIR/prd-demos/<projectId>/<prdId>/<safe-name>.html`；
 *   数据库只存相对 `DATA_DIR` 的路径，数据目录整体迁移后仍可解析，不把绝对路径写死进库。
 * - Demo 不参与 PRD 正文解析与需求矩阵生成；它是视觉/交互参考资产，只通过元信息 + 沙箱预览 + MCP 按需读取消费。
 * - 元信息随 `prd_docs` 行保存，因此「任务 → 需求 → PRD → Demo」的关联天然稳定，不依赖前端临时链接。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataDir, getDb } from '../db/connection';

/** 单文件上限：HTML demo 通常是自包含页面；超过 8MB 多数是内嵌大图/视频，不适合塞进提示词上下文 */
export const PRD_DEMO_MAX_BYTES = 8 * 1024 * 1024;
/** MCP 读取正文的默认上限（避免一份巨型页面撑爆模型上下文） */
export const PRD_DEMO_CONTENT_LIMIT = 120_000;
/** Demo 对外预览路由（相对 API 根） */
export const prdDemoUrl = (prdId: string): string => `/api/plans/prd-docs/${encodeURIComponent(prdId)}/demo`;

export interface PrdDemoMeta {
  prdId: string;
  filename: string;
  size: number;
  mime: string;
  updatedAt: string;
  /** 稳定的 REST 预览地址（需访问令牌） */
  url: string;
  /** 服务端绝对路径；AI 在 MTask 同机运行时可据此直接读取 */
  path: string;
  available: boolean;
  /** 文件相对 DATA_DIR 的路径（写库值，便于迁移/审计） */
  storagePath: string;
}

/** 注入提示词/任务描述的统一个 Demo 引用文案（稳定引用，不含本机绝对路径） */
export function formatPrdDemoReference(meta: Pick<PrdDemoMeta, 'filename' | 'size' | 'url'>): string {
  const kb = meta.size > 0 ? `，${Math.max(1, Math.round(meta.size / 1024))}KB` : '';
  return `HTML Demo 参考：${meta.filename}${kb}（PRD 管理视图可预览；相对地址 ${meta.url}）——开发前先核对结构、样式与交互，内容经 mtask_get_prd_demo 分段读取`;
}

interface DemoRow {
  id: string;
  project_id: string;
  demo_filename: string | null;
  demo_path: string | null;
  demo_size: number | null;
  demo_mime: string | null;
  demo_updated_at: string | null;
}

function safeSegment(value: string, fallback: string): string {
  // 2026-11-27 P1：保留中文等 Unicode 文件名，不再把「测试菜单模块-DEMO-T06393.html」落成「______-DEMO.html」；
  // 仅替换路径分隔符、控制字符与保留符号，仍保证单段路径安全。
  const cleaned = value
    .replaceAll(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return cleaned || fallback;
}

/** 只接受 HTML/HTM；无扩展名时补 `.html`，其余类型拒绝，避免把图片/脚本误存成 Demo */
export function normalizeDemoFilename(raw: string | null | undefined): string {
  const base = (raw ?? '').replaceAll('\\', '/').split('/').pop()?.trim() ?? '';
  const cleaned = base.replaceAll(/[\u0000-\u001f\u007f]/g, '').replaceAll(/[<>:"|?*]/g, '_').slice(0, 120);
  if (!cleaned) return 'demo.html';
  if (/\.html?$/i.test(cleaned)) return cleaned;
  if (!/\.\w+$/.test(cleaned)) return `${cleaned}.html`;
  throw new Error('HTML Demo 仅支持 .html / .htm 文件');
}

function demoRoot(): string {
  const dir = join(dataDir(), 'prd-demos');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 相对路径 -> 绝对路径；拒绝越出 DATA_DIR 的脏库值 */
function absFromStorage(storagePath: string): string | null {
  const root = resolve(dataDir());
  const abs = resolve(dataDir(), storagePath);
  if (abs !== root && !abs.startsWith(root + sep)) return null;
  return abs;
}

function rowOf(prdId: string): (DemoRow & { filename: string }) | null {
  const db = getDb();
  const row = db.prepare(
    `SELECT id, project_id, filename, demo_filename, demo_path, demo_size, demo_mime, demo_updated_at
       FROM prd_docs WHERE id = ?`,
  ).get(prdId) as (DemoRow & { filename: string }) | undefined;
  return row ?? null;
}

/** 读取元信息；无 Demo 或文件已被手工删除时返回 null（界面按「未导入」处理，不给死链） */
export function getPrdDemoMeta(prdId: string): PrdDemoMeta | null {
  const row = rowOf(prdId);
  if (!row?.demo_filename || !row.demo_path) return null;
  const abs = absFromStorage(row.demo_path);
  if (!abs || !existsSync(abs)) return null;
  let size = Number(row.demo_size ?? 0);
  try { size = statSync(abs).size; } catch { /* 保留库内大小，仅作展示 */ }
  return {
    prdId,
    filename: row.demo_filename,
    size,
    mime: row.demo_mime || 'text/html; charset=utf-8',
    updatedAt: row.demo_updated_at ?? '',
    url: prdDemoUrl(prdId),
    path: abs,
    available: true,
    storagePath: row.demo_path,
  };
}

/** 把 HTML Demo 写入稳定目录并更新 PRD 行；同名/新名都覆盖当前 Demo，旧文件在成功后清理 */
export function attachPrdDemo(prdId: string, rawFilename: string | null | undefined, contentHtml: string): PrdDemoMeta {
  if (!contentHtml.trim()) throw new Error('HTML Demo 内容不能为空');
  if (Buffer.byteLength(contentHtml, 'utf8') > PRD_DEMO_MAX_BYTES) {
    throw new Error(`HTML Demo 超过 ${Math.round(PRD_DEMO_MAX_BYTES / 1024 / 1024)}MB 上限，请压缩内嵌资源后再上传`);
  }
  const row = rowOf(prdId);
  if (!row) throw new Error('PRD 文档不存在');
  const filename = normalizeDemoFilename(rawFilename);
  const safeName = safeSegment(filename, 'demo.html');
  const dir = join(demoRoot(), safeSegment(row.project_id, 'project'), safeSegment(prdId, 'prd'));
  mkdirSync(dir, { recursive: true });
  const target = join(dir, safeName);
  const tmp = join(dir, `.${safeName}.${randomUUID()}.tmp`);
  writeFileSync(tmp, contentHtml, 'utf8');
  renameSync(tmp, target);
  const storagePath = relative(dataDir(), target).replaceAll('\\', '/');
  const stat = statSync(target);
  const t = new Date().toISOString();
  // 旧文件与新文件不同名时清理，避免同一 PRD 目录堆积历史大文件；同名的原子覆盖无需删除
  const old = row.demo_path ? absFromStorage(row.demo_path) : null;
  if (old && old !== target) { try { rmSync(old, { force: true }); } catch { /* 旧文件清理失败不影响新文件 */ } }
  getDb().prepare(
    `UPDATE prd_docs SET demo_filename = ?, demo_path = ?, demo_size = ?, demo_mime = ?, demo_updated_at = ?, updated_at = ? WHERE id = ?`,
  ).run(filename, storagePath, stat.size, 'text/html; charset=utf-8', t, t, prdId);
  return {
    prdId,
    filename,
    size: stat.size,
    mime: 'text/html; charset=utf-8',
    updatedAt: t,
    url: prdDemoUrl(prdId),
    path: target,
    available: true,
    storagePath,
  };
}

/** 删除 Demo：先清库（保证界面立即回到未导入），再 best-effort 删文件与空目录 */
export function removePrdDemo(prdId: string): boolean {
  const row = rowOf(prdId);
  if (!row) throw new Error('PRD 文档不存在');
  const had = !!row.demo_filename || !!row.demo_path;
  const abs = row.demo_path ? absFromStorage(row.demo_path) : null;
  getDb().prepare(
    `UPDATE prd_docs SET demo_filename = '', demo_path = '', demo_size = 0, demo_mime = '', demo_updated_at = '', updated_at = ? WHERE id = ?`,
  ).run(new Date().toISOString(), prdId);
  if (abs) {
    try { rmSync(abs, { force: true }); } catch { /* 已手工删除 */ }
    try {
      const dir = dirname(abs);
      if (existsSync(dir) && readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
    } catch { /* 目录清理失败不影响数据面 */ }
  }
  return had;
}

/** 读取完整 HTML 供预览路由使用；不做上下文长度截断 */
export function readPrdDemoHtml(prdId: string): { meta: PrdDemoMeta; content: string } | null {
  const meta = getPrdDemoMeta(prdId);
  if (!meta) return null;
  return { meta, content: readFileSync(meta.path, 'utf8') };
}

/** 读取 Demo 正文（MCP 解析结构/样式/交互用）；超限时截断并显式标注 */
export function readPrdDemo(prdId: string, maxChars = PRD_DEMO_CONTENT_LIMIT): { meta: PrdDemoMeta; content: string; truncated: boolean } | null {
  const meta = getPrdDemoMeta(prdId);
  if (!meta) return null;
  const raw = readFileSync(meta.path, 'utf8');
  if (raw.length <= maxChars) return { meta, content: raw, truncated: false };
  return { meta, content: raw.slice(0, maxChars), truncated: true };
}

/** Demo 结构分段：标题、正文/主区/脚本等锚点，供 MCP 先看目录再按段读取。 */
export interface PrdDemoSection {
  id: string;
  title: string;
  level: number;
  start: number;
  end: number;
  chars: number;
  kind: 'heading' | 'landmark';
}

function stripHtmlText(raw: string): string {
  return raw.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' ').trim();
}

/** 提取 HTML 结构分段；偏移量按 UTF-16 字符索引，与 MCP 的 offset 同口径。 */
export function listPrdDemoSections(content: string): PrdDemoSection[] {
  const out: PrdDemoSection[] = [];
  const push = (sec: Omit<PrdDemoSection, 'chars'>): void => {
    if (sec.end <= sec.start) return;
    out.push({ ...sec, chars: sec.end - sec.start });
  };
  const landmarks: Array<{ id: string; title: string; re: RegExp }> = [
    { id: 'head', title: 'HEAD（样式/元信息）', re: /<head\b[^>]*>[\s\S]*?<\/head>/i },
    { id: 'body', title: 'BODY（页面主体）', re: /<body\b[^>]*>[\s\S]*?<\/body>/i },
    { id: 'main', title: 'MAIN（主内容区）', re: /<main\b[^>]*>[\s\S]*?<\/main>/i },
  ];
  for (const lm of landmarks) {
    const m = lm.re.exec(content);
    if (m?.index != null) push({ id: lm.id, title: lm.title, level: 0, start: m.index, end: m.index + m[0].length, kind: 'landmark' });
  }
  const scriptRe = /<script\b[^>]*>[\s\S]*?<\/script>/gi;
  let sm: RegExpExecArray | null;
  let scriptNo = 0;
  while ((sm = scriptRe.exec(content)) !== null) {
    scriptNo += 1;
    push({
      id: `script-${scriptNo}`,
      title: `SCRIPT ${scriptNo}`,
      level: 0,
      start: sm.index,
      end: sm.index + sm[0].length,
      kind: 'landmark',
    });
  }
  const headingRe = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  const heads: Array<{ start: number; end: number; level: number; title: string }> = [];
  let hm: RegExpExecArray | null;
  while ((hm = headingRe.exec(content)) !== null) {
    heads.push({ start: hm.index, end: hm.index + hm[0].length, level: Number(hm[1]), title: stripHtmlText(hm[2]).slice(0, 120) });
  }
  heads.forEach((h, i) => {
    const end = heads[i + 1]?.start ?? content.length;
    push({ id: `h${h.level}-${i + 1}`, title: h.title || `标题 ${i + 1}`, level: h.level, start: h.start, end, kind: 'heading' });
  });
  return out.sort((a, b) => a.start - b.start || a.level - b.level);
}

/** 按 section/offset/maxChars 读取一段 Demo；不传 section 时按全文读取。 */
export function readPrdDemoSegment(
  prdId: string,
  opts: { section?: string; offset?: number; maxChars?: number } = {},
): {
  meta: PrdDemoMeta;
  content: string;
  totalChars: number;
  start: number;
  end: number;
  truncated: boolean;
  section?: PrdDemoSection;
  sections: PrdDemoSection[];
} | null {
  const meta = getPrdDemoMeta(prdId);
  if (!meta) return null;
  const raw = readFileSync(meta.path, 'utf8');
  const sections = listPrdDemoSections(raw);
  const section = opts.section
    ? sections.find((s) => s.id === opts.section || s.title === opts.section || s.title.includes(opts.section ?? ''))
    : undefined;
  if (opts.section && !section) throw new Error(`未找到 Demo 分段：${opts.section}`);
  const base = section?.start ?? 0;
  const endLimit = section?.end ?? raw.length;
  const offset = Math.max(0, Math.min(endLimit - base, Math.round(opts.offset ?? 0)));
  const start = base + offset;
  const maxChars = Math.max(1, Math.round(opts.maxChars ?? PRD_DEMO_CONTENT_LIMIT));
  const end = Math.min(endLimit, start + maxChars);
  return {
    meta,
    content: raw.slice(start, end),
    totalChars: raw.length,
    start,
    end,
    truncated: end < endLimit,
    section,
    sections,
  };
}

/** 彻底删除 PRD 时清理整目录（归档软删不调用，保持可恢复） */
export function purgePrdDemoFiles(prdId: string, projectId?: string): void {
  const row = rowOf(prdId);
  const project = projectId ?? row?.project_id;
  if (!project) return;
  const dir = join(demoRoot(), safeSegment(project, 'project'), safeSegment(prdId, 'prd'));
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* 删除失败不阻断主删除 */ }
}

/** 任务 → 需求 → PRD 反查 Demo 元信息；一个任务可能关联多篇 PRD，按 PRD 去重 */
export function listPrdDemosForTask(taskId: string): PrdDemoMeta[] {
  const db = getDb();
  const row = db.prepare('SELECT req_ids FROM tasks WHERE id = ?').get(taskId) as { req_ids: string | null } | undefined;
  const ids = (() => {
    try {
      const v = JSON.parse(row?.req_ids ?? 'null') as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch { return []; }
  })();
  if (ids.length === 0) return [];
  const prdIds = db.prepare(
    `SELECT DISTINCT prd_id FROM prd_requirements WHERE id IN (${ids.map(() => '?').join(',')}) AND prd_id <> ''`,
  ).all(...ids) as Array<{ prd_id: string }>;
  return prdIds.map((r) => getPrdDemoMeta(r.prd_id)).filter((m): m is PrdDemoMeta => !!m);
}
