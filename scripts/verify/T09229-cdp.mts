/**
 * T09229 验收脚本专用：最小原生 Chrome DevTools Protocol 客户端（无 Playwright 依赖）。
 * 用 Node 22 内置 WebSocket 连接 headless Chrome，提供导航、求值、点击/输入、网络记录与截图。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface NetRecord {
  id: string;
  url: string;
  method: string;
  postData?: string;
  status?: number;
}

export class Cdp {
  private ws!: WebSocket;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Array<(params: any) => void>>();
  readonly requests: NetRecord[] = [];

  async connect(wsUrl: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.ws = new WebSocket(wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (e: any) => reject(new Error(`CDP WebSocket 连接失败：${e?.message ?? 'error'}`));
      this.ws.onmessage = (ev: MessageEvent) => {
        let msg: any;
        try { msg = JSON.parse(String(ev.data)); } catch { return; }
        if (msg.id) {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`${msg.error.message ?? 'CDP error'} (${msg.error.code ?? ''})`));
          else p.resolve(msg.result);
        } else if (msg.method) {
          for (const fn of this.listeners.get(msg.method) ?? []) {
            try { fn(msg.params); } catch { /* ignore listener error */ }
          }
        }
      };
    });
    this.on('Network.requestWillBeSent', (p) => {
      if (!p?.request?.url) return;
      this.requests.push({ id: String(p.requestId), url: String(p.request.url), method: String(p.request.method ?? 'GET'), postData: p.request.postData });
    });
    this.on('Network.responseReceived', (p) => {
      const rec = this.requests.find((r) => r.id === String(p.requestId));
      if (rec) rec.status = Number(p.response?.status ?? 0);
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable', { maxPostDataSize: 65536 });
  }

  on(method: string, fn: (params: any) => void): void {
    const arr = this.listeners.get(method) ?? [];
    arr.push(fn);
    this.listeners.set(method, arr);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = unknown>(expression: string, awaitPromise = true): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (r?.exceptionDetails) {
      throw new Error(`页面求值失败：${r.exceptionDetails.text ?? ''} ${r.exceptionDetails.exception?.description ?? ''}`);
    }
    return r?.result?.value as T;
  }

  async waitFor(expression: string, timeout = 15000, label = expression.slice(0, 80)): Promise<any> {
    const deadline = Date.now() + timeout;
    let last: any;
    while (Date.now() < deadline) {
      try {
        last = await this.eval(expression);
        if (last) return last;
      } catch { /* page may be navigating */ }
      await sleep(150);
    }
    throw new Error(`等待超时（${timeout}ms）：${label}；最后求值=${JSON.stringify(last)}`);
  }

  async navigate(url: string, readyExpr = `document.readyState === 'complete' && !!document.querySelector('#root') && document.querySelector('#root').children.length > 0`): Promise<void> {
    await this.send('Page.navigate', { url });
    await this.waitFor(readyExpr, 20000, `页面加载 ${url}`);
    await sleep(350);
  }

  async reload(readyExpr = `document.readyState === 'complete' && !!document.querySelector('#root') && document.querySelector('#root').children.length > 0`): Promise<void> {
    await this.send('Page.reload', {});
    await sleep(300);
    await this.waitFor(readyExpr, 20000, '页面刷新');
    await sleep(350);
  }

  async screenshot(filePath: string): Promise<void> {
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    if (!r?.data) throw new Error('截图返回为空');
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, Buffer.from(r.data, 'base64'));
  }

  clearRequests(): void { this.requests.length = 0; }

  apiRequests(filter?: (r: NetRecord) => boolean): NetRecord[] {
    return this.requests.filter((r) => r.url.includes('/api/') && (!filter || filter(r)));
  }

  close(): void {
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

export function findChrome(): string {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter((x): x is string => Boolean(x));
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error('未找到 Chrome / Edge 可执行文件');
  return hit;
}

export async function launchChrome(cdpPort: number, profileDir: string): Promise<{ proc: ChildProcess; cdp: Cdp }> {
  mkdirSync(profileDir, { recursive: true });
  const exe = findChrome();
  const proc = spawn(exe, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-background-networking',
    '--window-size=1440,1000',
    '--force-device-scale-factor=1',
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  const deadline = Date.now() + 20000;
  let list: any[] = [];
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      list = await res.json() as any[];
      if (list.some((t) => t.type === 'page' && t.webSocketDebuggerUrl)) break;
    } catch { /* retry */ }
    await sleep(250);
  }
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) {
    try { proc.kill(); } catch { /* ignore */ }
    throw new Error('headless Chrome 调试端口未就绪');
  }
  const cdp = new Cdp();
  await cdp.connect(page.webSocketDebuggerUrl);
  return { proc, cdp };
}

/** 在页面内用原生 setter 写 React 受控输入框并派发 input/change 事件。 */
export const PAGE_HELPERS = `
window.__t09229 = {
  byText(sel, text) {
    return [...document.querySelectorAll(sel)].find((el) => (el.innerText || el.textContent || '').trim() === text)
      || [...document.querySelectorAll(sel)].find((el) => (el.innerText || el.textContent || '').includes(text)) || null;
  },
  clickText(sel, text) {
    const el = [...document.querySelectorAll(sel)].find((x) => (x.innerText || x.textContent || '').trim() === text)
      || [...document.querySelectorAll(sel)].find((x) => (x.innerText || x.textContent || '').includes(text));
    if (!el) throw new Error('clickText 未找到：' + sel + ' / ' + text);
    el.focus(); el.click(); return true;
  },
  setValue(sel, value) {
    const el = typeof sel === 'string' ? document.querySelector(sel) : sel;
    if (!el) throw new Error('setValue 未找到：' + sel);
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value;
  },
  toastText() {
    return [...document.querySelectorAll('[role="status"], .mt-toast, [data-toast], [class*="toast"]')]
      .map((x) => (x.innerText || '').trim()).filter(Boolean).join(' | ');
  },
  contrastRatio(fgSel, bgIgnored) {
    function parse(c) {
      const m = String(c).match(/rgba?\\(([^)]+)\\)/);
      if (!m) return null;
      const parts = m[1].split(/[,\\s/]+/).filter(Boolean).map(Number);
      const a = parts.length > 3 ? parts[3] : 1;
      return { r: parts[0], g: parts[1], b: parts[2], a };
    }
    function blend(top, bottom) {
      const a = top.a;
      return { r: top.r * a + bottom.r * (1 - a), g: top.g * a + bottom.g * (1 - a), b: top.b * a + bottom.b * (1 - a), a: 1 };
    }
    function bgOf(el) {
      let cur = el;
      let acc = null;
      while (cur) {
        const c = parse(getComputedStyle(cur).backgroundColor);
        if (c && c.a > 0) {
          acc = acc ? blend(acc, c) : c;
          if (acc.a >= 0.999) return acc;
        }
        cur = cur.parentElement;
      }
      return acc || { r: 255, g: 255, b: 255, a: 1 };
    }
    function lum(c) {
      const f = (x) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    }
    const el = typeof fgSel === 'string' ? document.querySelector(fgSel) : fgSel;
    if (!el) return null;
    const fgRaw = parse(getComputedStyle(el).color);
    const bg = bgOf(el);
    const fg = fgRaw.a < 1 ? blend(fgRaw, bg) : fgRaw;
    const l1 = lum(fg), l2 = lum(bg);
    return { ratio: Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100, fg: getComputedStyle(el).color, bg };
  },
};
true;
`;