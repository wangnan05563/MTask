/**
 * T09080：带「默认定位项目工作空间」的文件选择控件。
 *
 * - 桌面壳（Electron）下：拦截原生 input 点击，改走 preload 的 mtaskDesktop.openFiles，
 *   把当前项目 workspace_path 作为系统文件对话框的 defaultPath；选中文件由主进程读回并
 *   重新组装成 File，完全复用调用方原有的 onChange 校验/解析/上传逻辑。
 * - 纯浏览器下：浏览器禁止网页把 <input type="file"> 的初始目录指向任意绝对路径，
 *   因此不拦截，保持原生文件选择器（回退系统默认/上次目录），原有行为不受影响。
 */
import { forwardRef, useRef, type ChangeEvent, type InputHTMLAttributes, type MouseEvent } from 'react';
import { FILE_INPUT_SR_ONLY } from './fileInput';
import { desktopApi, type DesktopPickedFile } from './desktop';

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  json: 'application/json',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  html: 'text/html',
  htm: 'text/html',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** 按扩展名补 MIME：IPC 回传只有字节，图片等控件依赖 File.type 做格式校验 */
export function mimeForFilename(name: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(name.trim());
  if (!match) return '';
  return MIME_BY_EXTENSION[match[1].toLowerCase()] ?? '';
}

function toUint8Array(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  const serialized = data as { data?: unknown } | null;
  if (serialized && Array.isArray(serialized.data)) {
    return Uint8Array.from(serialized.data as number[]);
  }
  throw new TypeError('桌面文件数据格式无效');
}

/** 把主进程回传的字节 + 元信息组装为浏览器 File（保留类型与最后修改时间） */
export function fileFromDesktopPicked(picked: DesktopPickedFile): File {
  const bytes = toUint8Array(picked.data);
  const type = mimeForFilename(picked.name);
  const lastModified = Number.isFinite(picked.lastModified) ? picked.lastModified : Date.now();
  return new File([bytes as BlobPart], picked.name, { type, lastModified });
}

export interface WorkspaceFileInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange' | 'value' | 'defaultValue'> {
  /** 当前项目绑定的工作空间绝对路径；空串/缺失时回退操作系统默认目录 */
  workspacePath?: string | null;
  /** 选择完成后的文件列表（桌面壳与浏览器原生选择统一走这里） */
  onFiles: (files: File[]) => void;
  /** 系统对话框打开/读取失败时的用户提示（可选） */
  onPickError?: (message: string) => void;
}

export const WorkspaceFileInput = forwardRef<HTMLInputElement, WorkspaceFileInputProps>(
  function WorkspaceFileInput(
    { workspacePath, onFiles, onPickError, onClick, style, accept, multiple, disabled, ...rest },
    ref,
  ) {
    const busyRef = useRef(false);

    function handleClick(e: MouseEvent<HTMLInputElement>) {
      onClick?.(e);
      if (e.defaultPrevented || disabled) return;
      const desk = desktopApi();
      if (typeof desk?.openFiles !== 'function') return; // 浏览器：保持原生 input 选择器
      e.preventDefault(); // 阻止原生 input 再弹一次文件框
      if (busyRef.current) return;
      busyRef.current = true;
      const defaultPath = (workspacePath ?? '').trim();
      void desk.openFiles({
        ...(rest.title ? { title: rest.title } : {}),
        ...(accept ? { accept } : {}),
        multiple: Boolean(multiple),
        ...(defaultPath ? { defaultPath } : {}),
      }).then((res) => {
        if (!res) { onPickError?.('打开文件选择窗口未返回结果'); return; }
        if (res.cancelled) return;
        // 部分成功（仍有可读取文件）时只回传成功结果，避免 onPickError 让调用方清空已选文件。
        if (res.error && !(res.files?.length)) { onPickError?.(res.error); return; }
        let files: File[];
        try {
          files = (res.files ?? []).map(fileFromDesktopPicked);
        } catch (err) {
          onPickError?.(`处理所选文件失败：${err instanceof Error ? err.message : String(err)}`);
          return;
        }
        if (files.length > 0) {
          try {
            onFiles(files);
          } catch (err) {
            onPickError?.(`处理所选文件失败：${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }).catch((err: unknown) => {
        onPickError?.(`打开文件选择窗口失败：${err instanceof Error ? err.message : String(err)}`);
      }).finally(() => {
        busyRef.current = false;
      });
    }

    function handleChange(e: ChangeEvent<HTMLInputElement>) {
      const files = Array.from(e.target.files ?? []);
      e.target.value = '';
      if (files.length > 0) onFiles(files);
    }

    return (
      <input
        {...rest}
        ref={ref}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        style={style ?? FILE_INPUT_SR_ONLY}
        onClick={handleClick}
        onChange={handleChange}
      />
    );
  },
);