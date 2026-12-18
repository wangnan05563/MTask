/**
 * T09080：文件上传控件的原生文件选择对话框决策内核（不依赖 electron，可脱离壳单测）。
 *
 * 目标：点击文件上传控件时，系统文件选择窗口默认定位到当前项目绑定的工作空间目录；
 * 若项目未绑定/目录已不存在/无权限/非法路径，则省略 defaultPath，回退到操作系统默认行为。
 * 这里只负责“入参归一化 + 默认目录校验 + 文件读取”，主进程 main.js 只保留 dialog 调用与 IPC 接线。
 */
const fs = require('node:fs');
const path = require('node:path');

const MAX_PATH_LENGTH = 4096;
const MAX_TITLE_LENGTH = 120;
const MAX_PICK_FILE_BYTES = 30 * 1024 * 1024;
const MAX_PICK_TOTAL_BYTES = 60 * 1024 * 1024;
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico'];
const MIME_EXTENSION_MAP = {
  'application/json': 'json',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'text/html': 'html',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
};

/**
 * 校验工作空间路径能否作为 showOpenDialog 的 defaultPath。
 * 仅接受存在的绝对目录且当前进程可读；任何异常都返回 undefined，让调用方回退系统默认。
 */
function resolveDefaultDirectory(input) {
  if (typeof input !== 'string') return undefined;
  const raw = input.trim();
  if (!raw || raw.length > MAX_PATH_LENGTH) return undefined;
  try {
    if (!path.isAbsolute(raw)) return undefined;
    const resolved = path.resolve(raw);
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) return undefined;
    fs.accessSync(resolved, fs.constants.R_OK);
    return resolved;
  } catch {
    return undefined;
  }
}

/**
 * 把 HTML accept 字符串转成 Electron filters。
 * 返回 null 表示无需过滤（空/通配），调用方不传 filters。
 */
function filtersFromAccept(accept) {
  if (typeof accept !== 'string' || !accept.trim()) return null;
  const extensions = new Set();
  for (const raw of accept.split(',')) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token === '*' || token === '*/*') return null;
    if (token === 'image/*') {
      IMAGE_EXTENSIONS.forEach((ext) => extensions.add(ext));
      continue;
    }
    if (MIME_EXTENSION_MAP[token]) {
      extensions.add(MIME_EXTENSION_MAP[token]);
      continue;
    }
    if (token.includes('/')) continue;
    const ext = token.startsWith('.') ? token.slice(1) : token;
    if (/^[a-z0-9][a-z0-9.+-]*$/.test(ext)) extensions.add(ext);
  }
  if (extensions.size === 0) return null;
  return [
    { name: '支持的文件', extensions: [...extensions] },
    { name: '所有文件', extensions: ['*'] },
  ];
}

/** 归一化渲染进程传参 → Electron dialog.showOpenDialog 选项 */
function buildOpenFilesDialogOptions(input) {
  const src = input && typeof input === 'object' ? input : {};
  const multiple = Boolean(src.multiple);
  const rawTitle = typeof src.title === 'string' ? src.title.trim() : '';
  const title = rawTitle ? rawTitle.slice(0, MAX_TITLE_LENGTH) : '选择文件';
  const properties = ['openFile'];
  if (multiple) properties.push('multiSelections');
  properties.push('dontAddToRecent');
  const options = { title, properties };
  const defaultPath = resolveDefaultDirectory(src.defaultPath);
  if (defaultPath) options.defaultPath = defaultPath;
  const filters = filtersFromAccept(src.accept);
  if (filters) options.filters = filters;
  return options;
}

const formatSize = (bytes) => {
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10}MB`;
  if (bytes >= 1024) return `${Math.round((bytes / 1024) * 10) / 10}KB`;
  return `${bytes}B`;
};

function positiveLimit(value, fallback) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/**
 * 读取用户在系统对话框里选中的文件，返回可经 IPC 传给渲染进程的文件载荷。
 * 非文件项忽略；超过单文件/总大小上限或读取失败时保留其他成功文件并汇总 error 文案。
 */
async function readPickedFiles(filePaths, options = {}) {
  const paths = Array.isArray(filePaths) ? filePaths.filter((p) => typeof p === 'string' && p.trim()) : [];
  const maxFileBytes = positiveLimit(options.maxFileBytes, MAX_PICK_FILE_BYTES);
  const maxTotalBytes = positiveLimit(options.maxTotalBytes, MAX_PICK_TOTAL_BYTES);
  const files = [];
  const errors = [];
  let totalBytes = 0;
  for (const raw of paths) {
    const filePath = path.resolve(raw);
    const base = path.basename(filePath);
    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) continue;
      if (stat.size > maxFileBytes) {
        errors.push(`${base}：文件大小超过 ${formatSize(maxFileBytes)} 上限`);
        continue;
      }
      if (totalBytes + stat.size > maxTotalBytes) {
        errors.push(`${base}：所选文件总大小超过 ${formatSize(maxTotalBytes)} 上限`);
        continue;
      }
      const buf = await fs.promises.readFile(filePath);
      if (buf.byteLength > maxFileBytes || totalBytes + buf.byteLength > maxTotalBytes) {
        errors.push(`${base}：文件读取时大小超过限制`);
        continue;
      }
      totalBytes += buf.byteLength;
      const data = new Uint8Array(buf.byteLength);
      data.set(buf);
      files.push({
        name: base,
        path: filePath,
        size: stat.size,
        lastModified: Math.floor(stat.mtimeMs),
        data,
      });
    } catch (e) {
      errors.push(`${base}：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (errors.length > 0) return { files, error: `读取所选文件失败：${errors.join('；')}` };
  return { files };
}

module.exports = {
  resolveDefaultDirectory,
  filtersFromAccept,
  buildOpenFilesDialogOptions,
  readPickedFiles,
  MAX_PICK_FILE_BYTES,
  MAX_PICK_TOTAL_BYTES,
};