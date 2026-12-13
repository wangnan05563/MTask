/**
 * 移动端：提示词（取用 / 复制，§5.3）。分类 → 提示词列表；点击复制全文，Toast「已复制」，便于粘贴到他处。
 * T08765：新增列表/卡片模式切换；卡片优先展示附件图，懒加载、失败/无图回落占位，网格按屏宽自适应。
 */
import { EmptyState, pageStyle as page, bodyStyle as body, cardStyle as card } from './ui';
import { useEffect, useState } from 'react';
import { api, imageUrl, type Prompt, type PromptCategory } from '../api/client';
import { Copy, ChevronDown, ChevronUp, MessageSquare, Star, Image as ImageIcon, LayoutGrid, List as ListIcon } from 'lucide-react';
import { FavoriteToggle } from '../ui/FavoriteToggle'; // T03683：与桌面端共用同一收藏组件（size 传大一号做触摸目标）
import { promptExcerpt } from '../ui/promptText';
import { relTime } from '../ui/format';

interface Props { readonly notify: (msg: string) => void; }
type ViewMode = 'list' | 'card';
const VIEW_MODE_KEY = 'mtask.mobile.prompts.viewMode';

/** 卡片图片区：优先附件首图；加载失败或无附件时统一回落灰色占位，避免布局抖动。 */
function PromptThumb({ prompt }: { readonly prompt: Prompt }) {
  const firstImage = prompt.images?.[0];
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [firstImage?.id]);
  if (firstImage && !failed) {
    return <img src={imageUrl(firstImage.id, { thumb: true })} alt={`${prompt.title} 的附件预览`} loading="lazy" decoding="async" style={thumbImg} onError={() => setFailed(true)} />;
  }
  return (
    <div style={thumbEmpty} role="img" aria-label={failed ? '附件图片加载失败' : '暂无附件图片'}>
      <ImageIcon size={30} aria-hidden="true" />
      <span>{failed ? '图片加载失败' : '暂无预览图'}</span>
    </div>
  );
}

export function MobilePrompts({ notify }: Props) {
  const [categories, setCategories] = useState<PromptCategory[]>([]);
  const [activeCat, setActiveCat] = useState('');
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  // T03683：移动端同步提供「全部 / 收藏」两态筛选（票面要求移动端也生效）
  const [favOnly, setFavOnly] = useState(false);
  // T08765：展示模式——列表保持原有轻量查阅，卡片便于按附件图浏览；跨会话记住用户选择
  const [viewMode, setViewModeState] = useState<ViewMode>(() => {
    try { return localStorage.getItem(VIEW_MODE_KEY) === 'card' ? 'card' : 'list'; } catch { return 'list'; }
  });
  const setViewMode = (mode: ViewMode) => {
    setViewModeState(mode);
    try { localStorage.setItem(VIEW_MODE_KEY, mode); } catch { /* 隐私模式禁用存储时仅本会话生效 */ }
  };

  useEffect(() => {
    void (async () => {
      try {
        const cats = await api.get<PromptCategory[]>('/prompt-categories');
        setCategories(cats);
        setActiveCat(cats[0]?.id ?? '');
      } catch (e) { notify(e instanceof Error ? e.message : String(e)); }
    })();
  }, [notify]);

  useEffect(() => {
    if (!activeCat) { setPrompts([]); return; }
    void api.get<Prompt[]>(`/prompts?categoryId=${activeCat}`).then(setPrompts).catch((e) => notify(e instanceof Error ? e.message : String(e)));
  }, [activeCat, notify]);

  async function copy(p: Prompt) {
    // 剪贴板 API 仅在安全上下文（HTTPS / localhost）可用；不可用时直接提示失败，
    // 不回退已弃用的 document.execCommand('copy')（S1874），移动端非安全上下文剪贴板本就受限
    try { await navigator.clipboard.writeText(p.content); notify('已复制'); }
    catch { notify('复制失败'); }
  }

  /** T03683：收藏切换——与桌面端同口径的乐观更新，失败回滚并 Toast */
  async function toggleFavorite(p: Prompt) {
    const next = !p.is_favorited;
    const withFlag = (favorited: boolean) => prompts.map((x) => (x.id === p.id ? { ...x, is_favorited: favorited } : x));
    setPrompts(withFlag(next));
    try { await api.patch(`/prompts/${p.id}`, { isFavorited: next }); }
    catch (e) {
      setPrompts(withFlag(!next));
      notify(`收藏失败，已还原：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const shownPrompts = favOnly ? prompts.filter((p) => Boolean(p.is_favorited)) : prompts;
  const toggleExpanded = (id: string) => setExpanded((cur) => (cur === id ? null : id));

  return (
    <div style={page}>
      <header style={hdr}>提示词</header>
      <div style={{ padding: '10px 12px 0' }}>
        <select value={activeCat} onChange={(e) => setActiveCat(e.target.value)} aria-label="提示词分类" style={sel}>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <div style={toolbar}>
          {/* T08765：移动端展示模式切换，与桌面端同语义但保持大号触摸目标 */}
          <div role="group" aria-label="提示词展示模式" data-t08765="mobile-view-mode" style={modeGroup}>
            <button type="button" aria-pressed={viewMode === 'list'} aria-label="切换到列表模式"
              onClick={() => setViewMode('list')} style={{ ...modeBtn, ...(viewMode === 'list' ? modeBtnActive : {}) }}>
              <ListIcon size={15} />列表
            </button>
            <button type="button" aria-pressed={viewMode === 'card'} aria-label="切换到卡片模式"
              onClick={() => setViewMode('card')} style={{ ...modeBtn, ...(viewMode === 'card' ? modeBtnActive : {}) }}>
              <LayoutGrid size={15} />卡片
            </button>
          </div>
          {/* T03683：显示范围切换（全部显示 / 只看收藏） */}
          <button onClick={() => setFavOnly((v) => !v)} style={{ ...scopeBtn, marginTop: 0, flex: 1, justifyContent: 'center' }}
            title={favOnly ? '当前只看收藏，点击查看全部' : '当前看全部，点击只看收藏'}
            aria-label={favOnly ? '显示范围：当前只看收藏，点击切回全部显示' : '显示范围：当前全部显示，点击只看收藏'}
            aria-pressed={favOnly}>
            <Star size={14} fill={favOnly ? 'currentColor' : 'none'} /> {favOnly ? `收藏（${shownPrompts.length}）` : '全部显示'}
          </button>
        </div>
      </div>
      <div style={body}>
        {shownPrompts.length === 0 && (
          <EmptyState icon={<MessageSquare size={32} />}
            message={favOnly && prompts.length > 0 ? '该分类下暂无收藏，点标题左侧星标加入收藏' : '该分类下暂无提示词'} />
        )}

        {viewMode === 'card' ? (
          <div style={grid} data-t08765="mobile-card-grid">
            {shownPrompts.map((p) => (
              <div key={p.id} style={{ ...card, padding: 0, overflow: 'hidden' }} data-t08765="mobile-card">
                <button type="button" onClick={() => toggleExpanded(p.id)} style={mediaBtn}
                  aria-label={`${p.title}：${expanded === p.id ? '收起' : '展开'}提示词内容`} title="点击展开或收起提示词内容">
                  <PromptThumb prompt={p} />
                  {(p.images?.length ?? 0) > 1 && <span style={imageBadge}>{p.images?.length} 张</span>}
                </button>
                <div style={{ padding: '10px 12px 12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center' }}>
                    <FavoriteToggle favorited={Boolean(p.is_favorited)} onToggle={() => void toggleFavorite(p)} size={18} />
                    <button onClick={() => toggleExpanded(p.id)} style={cardHead} aria-expanded={expanded === p.id}>
                      <span style={{ flex: 1, textAlign: 'left', fontWeight: 600, fontSize: 'var(--fs-xl)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: p.color || undefined }}>{p.title}</span>
                      <span style={{ color: 'var(--accent)', display: 'inline-flex' }}>{expanded === p.id ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</span>
                    </button>
                  </div>
                  <div style={summary}>{promptExcerpt(p.content) || '暂无内容摘要'}</div>
                  <div style={metaRow}>
                    <span>附件 {p.images?.length ?? 0}</span>
                    <span style={{ marginLeft: 'auto' }}>{relTime(p.updated_at)}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                    <button onClick={() => void copy(p)} style={copyBtn}><Copy size={14} /> 复制</button>
                    <button onClick={() => toggleExpanded(p.id)} style={detailBtn}>{expanded === p.id ? '收起' : '查看详情'}</button>
                  </div>
                  {expanded === p.id && <pre style={pre}>{p.content}</pre>}
                </div>
              </div>
            ))}
          </div>
        ) : (
          shownPrompts.map((p) => (
            <div key={p.id} style={card}>
              <div style={{ display: 'flex', alignItems: 'center' }}>
                {/* T03683：星标放在标题按钮的兄弟位（HTML 不允许 button 套 button，同桌面端 T02146 约束） */}
                <FavoriteToggle favorited={Boolean(p.is_favorited)} onToggle={() => void toggleFavorite(p)} size={18} />
                <button onClick={() => toggleExpanded(p.id)} style={cardHead}>
                  <span style={{ flex: 1, textAlign: 'left', fontWeight: 600, fontSize: 'var(--fs-xl)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title}</span>
                  <span style={{ color: 'var(--accent)', display: 'inline-flex' }}>{expanded === p.id ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</span>
                </button>
              </div>
              {expanded === p.id && (
                <div style={{ marginTop: 8 }}>
                  <pre style={pre}>{p.content}</pre>
                  <button onClick={() => void copy(p)} style={copyBtn}><Copy size={14} /> 复制全文</button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

const hdr: React.CSSProperties = { fontSize: 'var(--fs-2xl)', fontWeight: 700, padding: 12, borderBottom: '1px solid var(--border)', background: 'var(--card-bg)' };
const sel: React.CSSProperties = { width: '100%', padding: 10, border: '1px solid var(--border-strong)', borderRadius: 8, fontSize: 'var(--fs-l)', background: 'var(--card-bg)', color: 'var(--text)', boxSizing: 'border-box' };
const toolbar: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 };
const modeGroup: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', border: '1px solid var(--border-strong)', borderRadius: 8, overflow: 'hidden', flexShrink: 0 };
const modeBtn: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '8px 10px', border: 'none', background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--fs-m)' };
const modeBtnActive: React.CSSProperties = { background: 'var(--accent)', color: 'var(--accent-text)' };
// T03683：显示范围切换按钮（分类下拉下方，与列表同宽的一枚 chip）
const scopeBtn: React.CSSProperties = { marginTop: 8, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, background: 'var(--surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-strong)', cursor: 'pointer', fontSize: 'var(--fs-m)' };
const cardHead: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, width: '100%', background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text)' };
const pre: React.CSSProperties = { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', background: 'var(--surface)', borderRadius: 8, padding: 10, margin: '10px 0 0', maxHeight: 280, overflowY: 'auto' };
const copyBtn: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '8px 14px', borderRadius: 8, background: 'var(--accent)', color: 'var(--accent-text)', border: 'none', cursor: 'pointer', fontSize: 'var(--fs-l)' };
const detailBtn: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', padding: '8px 12px', borderRadius: 8, background: 'var(--surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-strong)', cursor: 'pointer', fontSize: 'var(--fs-m)' };
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))', gap: 12 };
const mediaBtn: React.CSSProperties = { position: 'relative', display: 'block', width: '100%', aspectRatio: '16 / 9', padding: 0, border: 'none', background: 'var(--surface-2)', overflow: 'hidden', cursor: 'pointer' };
const thumbImg: React.CSSProperties = { width: '100%', height: '100%', objectFit: 'cover', display: 'block' };
const thumbEmpty: React.CSSProperties = { height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, color: 'var(--text-muted)', fontSize: 'var(--fs-s)' };
const imageBadge: React.CSSProperties = { position: 'absolute', right: 8, bottom: 8, padding: '1px 7px', borderRadius: 10, background: 'rgba(0,0,0,.62)', color: 'var(--on-dark)', fontSize: 'var(--fs-xs)' };
const summary: React.CSSProperties = { marginTop: 6, fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', lineHeight: 1.5, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' };
const metaRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' };
