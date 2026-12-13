/**
 * T08751：记录录入的图片粘贴与附件展示。
 *
 * 任务菜单已有「Ctrl+V 粘贴截图」能力；提示词/通用需求复用同一交互，
 * 录入时按最长边 2400px 缩放（任务截图可传更大的 maxEdge，保留 4K 细节），
 * 仍超 8MB 时再逐级降采样/转码；同时生成 480px 缩略图供列表快速渲染。
 */
import { useRef, useState, type ClipboardEvent } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { imageUrl, type EntityImage } from '../api/client';
import { FILE_INPUT_SR_ONLY } from './fileInput';

export interface PastedImage {
  id: string;
  url: string;
  /** 提交时随原图上传的缩略图 dataURL；生成失败时为空，服务端回退原图 */
  thumb?: string;
}

const MAX_IMAGE_EDGE = 2400;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const THUMB_EDGE = 480;
const THUMB_QUALITY = 0.72;
/** 单条记录附件上限，与服务端 RecordImageService 保持一致 */
export const MAX_PENDING_IMAGES = 12;
export const MAX_PENDING_TOTAL_BYTES = 24 * 1024 * 1024;

export function newPastedImageId(): string {
  return `paste-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function fileToDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('图片读取失败'));
    };
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解析失败'));
    img.src = src;
  });
}

/** base64 解码后的近似字节数（不含 dataURL 前缀） */
function approxDataURLBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return Math.floor((base64.length * 3) / 4);
}

/** 读取图片并按需缩放/转码；返回可直接上传的 dataURL。maxEdge 默认 2400，任务截图可放宽。 */
async function normalizeImage(file: File, maxEdgeLimit = MAX_IMAGE_EDGE): Promise<string> {
  const original = await fileToDataURL(file);
  // GIF 保动画，不做 canvas 转码；超大 GIF 直接交给服务端上限拦截并提示
  if (file.type === 'image/gif') {
    if (approxDataURLBytes(original) > MAX_IMAGE_BYTES) throw new Error('GIF 超过 8MB 上限');
    return original;
  }
  const img = await loadImage(original);
  const maxEdge = Math.max(img.width, img.height);
  // 服务端只接受 PNG/JPEG/WebP/BMP（GIF 上面已放行）；其他格式即使体积小也转码
  const serverFormat = ['image/png', 'image/jpeg', 'image/webp', 'image/bmp'].includes(file.type);
  const needsResize = !serverFormat || maxEdge > maxEdgeLimit || approxDataURLBytes(original) > MAX_IMAGE_BYTES;
  if (!needsResize) return original;

  let scale = Math.min(1, maxEdgeLimit / maxEdge);
  let quality = 0.9;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持图片压缩');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    // PNG 保留无损适合截图文字；其他格式转 JPEG 控制体积
    const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const output = canvas.toDataURL(mime, quality);
    if (approxDataURLBytes(output) <= MAX_IMAGE_BYTES) return output;
    scale *= 0.75;
    quality = Math.max(0.55, quality - 0.1);
  }
  throw new Error('图片过大，压缩后仍超过 8MB');
}

/** 生成列表用缩略图（最长边 480px JPEG）；失败返回空串，由服务端回退原图 */
export async function buildImageThumb(dataUrl: string): Promise<string> {
  try {
    const img = await loadImage(dataUrl);
    const maxEdge = Math.max(img.width, img.height);
    if (maxEdge <= THUMB_EDGE && approxDataURLBytes(dataUrl) <= 256 * 1024) {
      return dataUrl;
    }
    const scale = Math.min(1, THUMB_EDGE / maxEdge);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', THUMB_QUALITY);
  } catch {
    return '';
  }
}

/** 追加待上传图片并做数量/总字节上限校验；超限时不改变列表。 */
export function appendPastedImage(
  images: PastedImage[],
  url: string,
  onError?: (message: string) => void,
): PastedImage[] {
  if (images.length >= MAX_PENDING_IMAGES) {
    onError?.(`单条记录最多 ${MAX_PENDING_IMAGES} 张图片`);
    return images;
  }
  const total = images.reduce((sum, img) => sum + approxDataURLBytes(img.url), 0);
  if (total + approxDataURLBytes(url) > MAX_PENDING_TOTAL_BYTES) {
    onError?.(`图片总大小超过 ${MAX_PENDING_TOTAL_BYTES / 1024 / 1024}MB 上限`);
    return images;
  }
  return [...images, { id: newPastedImageId(), url }];
}

/** 逐个读取图片文件并回调 dataURL（异步压缩不阻塞文本粘贴）；maxEdge 可放宽任务截图尺寸 */
export function readImageFiles(
  files: Iterable<File>,
  onImages: (url: string) => void,
  onError?: (message: string) => void,
  opts: { maxEdge?: number } = {},
): void {
  for (const file of files) {
    void normalizeImage(file, opts.maxEdge ?? MAX_IMAGE_EDGE)
      .then(onImages)
      .catch((e: unknown) => onError?.(e instanceof Error ? e.message : String(e)));
  }
}

/** 从剪贴板读取图片；有图片时阻止默认粘贴并回调，无图片则放行文本粘贴 */
export function readClipboardImages(
  e: ClipboardEvent<HTMLElement>,
  onImages: (url: string) => void,
  onError?: (message: string) => void,
  opts: { maxEdge?: number } = {},
): boolean {
  const files = Array.from(e.clipboardData.items)
    .filter((item) => item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  if (files.length === 0) return false;
  e.preventDefault();
  readImageFiles(files, onImages, onError, opts);
  return true;
}

/** 新建表单里的待上传缩略图（虚线边框 = 尚未落库） */
export function PendingImageStrip({ images, onRemove, onAdd, onError }: {
  readonly images: PastedImage[];
  readonly onRemove: (id: string) => void;
  readonly onAdd: (url: string) => void;
  readonly onError?: (message: string) => void;
}) {
  const [previewId, setPreviewId] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const preview = images.find((img) => img.id === previewId);
  return (
    <div style={{ marginBottom: 8 }}>
      <div aria-label="待上传附件" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {images.map((img) => (
          <div key={img.id} style={{ position: 'relative' }}>
            <button type="button" onClick={() => setPreviewId(previewId === img.id ? '' : img.id)}
              title={previewId === img.id ? '收起大图' : '放大预览该截图'} aria-label={previewId === img.id ? '收起待上传截图预览' : '放大预览待上传截图'}
              style={{ padding: 0, background: 'none', border: previewId === img.id ? '2px solid var(--accent)' : '1px dashed var(--accent)', borderRadius: 4, cursor: 'pointer', lineHeight: 0 }}>
              <img src={img.url} alt="待上传截图" style={{ height: 64, borderRadius: 3, display: 'block' }} />
            </button>
            <button type="button" onClick={() => onRemove(img.id)}
              title="移除截图 — 移除本次粘贴的待上传截图" aria-label="移除待上传截图"
              style={{ position: 'absolute', top: -6, right: -6, lineHeight: '16px', padding: '0 4px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>
              <X size={11} />
            </button>
          </div>
        ))}
        <button type="button" onClick={() => inputRef.current?.click()}
          title="添加图片 — 也可直接在标题/内容框内 Ctrl+V 粘贴截图"
          aria-label="添加图片：从本地选择截图上传"
          style={{ height: 64, minWidth: 76, border: '1px dashed var(--border-strong)', borderRadius: 4, background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', display: 'inline-flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2, fontSize: 'var(--fs-xs)' }}>
          <ImagePlus size={15} />添加图片
        </button>
        <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" multiple
          aria-label="选择本地图片附件" style={FILE_INPUT_SR_ONLY}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) readImageFiles(files, onAdd, onError);
            e.target.value = '';
          }} />
      </div>
      {preview && (
        <div style={{ marginTop: 6 }}>
          <img src={preview.url} alt="待上传截图大图"
            style={{ maxWidth: '100%', maxHeight: 360, border: '1px solid var(--border-strong)', borderRadius: 6 }} />
        </div>
      )}
    </div>
  );
}

/** 已落库附件：缩略图 + 点击放大 + 可选删除 */
export function RecordImageGallery({ images, onRemove }: {
  readonly images: EntityImage[];
  readonly onRemove?: (id: string) => void;
}) {
  const [previewId, setPreviewId] = useState('');
  if (images.length === 0) return null;
  const preview = images.find((img) => img.id === previewId);
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>附件（{images.length}）</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {images.map((img) => (
          <div key={img.id} style={{ position: 'relative' }}>
            <button type="button"
              onClick={() => setPreviewId(previewId === img.id ? '' : img.id)}
              title={previewId === img.id ? '收起大图' : '放大预览该附件'}
              aria-label={previewId === img.id ? '收起附件预览' : '放大预览附件'}
              style={{ padding: 0, background: 'none', border: previewId === img.id ? '2px solid var(--accent)' : '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', lineHeight: 0 }}>
              <img src={imageUrl(img.id, { thumb: true })} alt="记录附件" loading="lazy" decoding="async"
                style={{ height: 64, borderRadius: 3, display: 'block' }} />
            </button>
            {onRemove && (
              <button type="button" onClick={() => onRemove(img.id)}
                title="删除附件 — 从该记录移除这张图片" aria-label="删除该附件"
                style={{ position: 'absolute', top: -6, right: -6, lineHeight: '16px', padding: '0 4px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>
                <X size={10} />
              </button>
            )}
          </div>
        ))}
      </div>
      {preview && (
        <div style={{ marginTop: 6 }}>
          <img src={imageUrl(preview.id)} alt="记录附件大图"
            style={{ maxWidth: '100%', maxHeight: 480, border: '1px solid var(--border-strong)', borderRadius: 6 }} />
        </div>
      )}
    </div>
  );
}
