/**
 * T08621：AI 调用的网络出口条。
 *
 * 背景：Node 侧 undici 不读 Windows 系统代理，国际厂商直连会被 TLS 重置（`fetch failed（原因：read ECONNRESET）`），
 * 而浏览器/curl 因为走系统代理是通的——用户只会看到模型行红字，不知道差别在出口。
 * 这里把当前出口常驻在模型页顶部，提供「改代理 / 测出口」两个动作，不改任何厂商配置。
 */
import { useCallback, useEffect, useState } from 'react';
import { Globe, Loader2, PlugZap } from 'lucide-react';
import { api } from '../api/client';
import { askInput } from '../ui/dialogs';

interface ProxyState {
  proxy: string;
  source: 'setting' | 'env' | 'none';
}

export function AIProxyBar() {
  const [state, setState] = useState<ProxyState | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [test, setTest] = useState<{ ok: boolean; msg: string } | null>(null);

  const load = useCallback(() => {
    api.get<ProxyState>('/settings/ai-proxy').then(setState).catch(() => setState(null));
  }, []);
  useEffect(load, [load]);

  const edit = async () => {
    const cur = await askInput({
      title: 'AI 请求网络出口',
      description: '留空 = 直连。支持 http://、https://、socks5://，例如本机 v2rayN / Clash 的 HTTP 代理 http://127.0.0.1:10808。'
        + '只作用于 AI 模型调用，不影响任务队列与网页检索；保存后下一次调用即生效，无需重启。',
      defaultValue: state?.proxy ?? '',
      placeholder: 'http://127.0.0.1:10808',
      allowEmpty: true,
      okText: '保存',
    });
    if (cur === null) return; // 取消；空串是「显式清空 → 直连」
    setBusy('save');
    setTest(null);
    try {
      setState(await api.post<ProxyState>('/settings/ai-proxy', { proxy: cur }));
    } catch (e) {
      setTest({ ok: false, msg: `保存失败：${(e as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  const runTest = async () => {
    setBusy('test');
    setTest(null);
    try {
      const r = await api.post<{ ok: boolean; status?: number; latencyMs: number; error?: string; proxy: string }>(
        '/settings/ai-proxy/test',
        { proxy: state?.proxy ?? '' },
      );
      const via = r.proxy || '直连';
      setTest(r.ok
        ? { ok: true, msg: `出口可用：${via} → HTTP ${r.status}（${r.latencyMs}ms）` }
        : { ok: false, msg: `出口不可用：${via} → ${r.error ?? '未知错误'}（${r.latencyMs}ms）` });
    } catch (e) {
      setTest({ ok: false, msg: `探测失败：${(e as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  if (!state) return null;
  const outlet = state.source === 'none' ? '直连（未设代理）' : `${state.proxy}${state.source === 'env' ? '（环境变量）' : ''}`;

  return (
    <div
      data-t08621="ai-proxy-bar"
      style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 'var(--fs-s)', color: 'var(--text-muted)', marginBottom: 10 }}
    >
      <Globe size={13} style={{ verticalAlign: '-2px' }} />
      <span>
        AI 请求出口：<b style={{ color: state.source === 'none' ? 'var(--text)' : 'var(--accent)' }}>{outlet}</b>
      </span>
      <button
        onClick={edit}
        disabled={busy !== null}
        title="设置 AI 请求网络出口 — 直连被重置时改用本机代理（只影响 AI 调用）"
        aria-label="设置 AI 请求网络出口"
        style={{ fontSize: 'var(--fs-s)', padding: '3px 10px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
      >
        {busy === 'save' ? <Loader2 size={12} className="aispin" /> : null}设置代理
      </button>
      <button
        onClick={runTest}
        disabled={busy !== null}
        title="测出口 — 经当前出口发一个最小请求，只验证链路与 TLS 是否通"
        aria-label="测 AI 出口连通性"
        style={{ fontSize: 'var(--fs-s)', padding: '3px 10px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
      >
        {busy === 'test' ? <Loader2 size={12} className="aispin" /> : <PlugZap size={12} style={{ verticalAlign: '-2px' }} />}测出口
      </button>
      {test && (
        <span role="status" style={{ color: test.ok ? 'var(--success)' : 'var(--danger)' }}>{test.msg}</span>
      )}
    </div>
  );
}
