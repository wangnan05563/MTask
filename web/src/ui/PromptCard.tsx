/**
 * T08765：提示词卡片模式。
 *
 * 卡片只负责展示与转发交互，复制/编辑/发起/移动/归档等业务动作仍由 PromptsPage
 * 复用既有实现，避免卡片与列表两套逻辑漂移。图片按需懒加载，失败或无附件时
 * 统一回落到占位图，保证网格高度与视觉稳定。
 */
import { useEffect, useState } from 'react';
import {
  Archive, ChevronDown, ChevronUp, Image as ImageIcon, ListTodo, Loader2, Minimize2, Move,
  Palette, Pencil, Rocket, RotateCcw, Trash2,
} from 'lucide-react';
import { imageUrl, type Prompt } from '../api/client';
import { CopyButton } from './CopyButton';
import { FavoriteToggle } from './FavoriteToggle';
import { FontColorButton } from './FontColorButton';
import { MarkdownContent } from './Markdown';
import { PinToggle } from './PinToggle';
import { RecordImageGallery } from './imageAttachments';
import { TaskMoreMenu, type TaskMoreMenuItem } from './TaskMoreMenu';
import { MergeRowCheckbox } from './aiMerge';
import { relTime } from './format';
import { promptExcerpt } from './promptText';
import { Tooltip } from './components/Tooltip'; // T09078：截断标题悬浮显示全量文本

interface Props {
  readonly prompt: Prompt;
  readonly expanded: boolean;
  readonly selected: boolean;
  readonly sourceLabel?: string;
  readonly onToggleSelected: () => void;
  readonly onToggleExpanded: () => void;
  readonly onToggleFavorite: () => void;
  readonly onTogglePin: () => void;
  readonly onCopyToTask: () => void;
  readonly onEdit: () => void;
  readonly onArchive: () => void;
  readonly onDelete: () => void;
  readonly onLaunch: () => void;
  readonly onMove: () => void;
  readonly onApplyColor: (color: string) => void;
  readonly onResetUsage: () => void;
  readonly onRemoveImage: (imageId: string) => void;
  /** T09120：标题级 AI 简化（结果回填编辑草稿并切到列表定位） */
  readonly onSimplify: () => void;
  readonly simplifying?: boolean;
}

/** 卡片图片区：优先展示第一张附件，加载失败/无附件统一回落占位；整块可键盘展开。 */
function CardMedia({ prompt, expanded, onToggle }: { readonly prompt: Prompt; readonly expanded: boolean; readonly onToggle: () => void }) {
  const firstImage = prompt.images?.[0];
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [firstImage?.id]);
  return (
    <button
      type="button"
      className="prompt-card-media"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-controls={`prompt-card-body-${prompt.id}`}
      aria-label={expanded ? '收起提示词内容' : '展开提示词内容'}
      title="点击展开或收起提示词内容"
      style={{ border: 0, padding: 0, width: '100%', background: 'transparent', cursor: 'pointer', display: 'block' }}
    >
      {firstImage && !failed ? (
        <img
          src={imageUrl(firstImage.id, { thumb: true })}
          alt={`${prompt.title} 的附件预览`}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="prompt-card-placeholder" role="img" aria-label={failed ? '附件图片加载失败' : '暂无附件图片'}>
          <ImageIcon size={28} aria-hidden="true" />
          <span>{failed ? '图片加载失败' : '暂无预览图'}</span>
        </div>
      )}
      {(prompt.images?.length ?? 0) > 1 && (
        <span className="prompt-card-image-count">{(prompt.images?.length ?? 0)} 张</span>
      )}
    </button>
  );
}

export function PromptCard(props: Readonly<Props>) {
  const { prompt } = props;
  const excerpt = promptExcerpt(prompt.content);
  const simplifying = Boolean(props.simplifying);
  const hasContent = Boolean(prompt.content.trim());
  const menuItems: TaskMoreMenuItem[] = [
    {
      key: 'color', label: '字体颜色', icon: <Palette size={13} />,
      title: '字体颜色 — 修改该提示词标题的颜色',
      trailing: <FontColorButton current={prompt.color ?? ''} onApply={(c) => props.onApplyColor(c)} />,
    },
    {
      key: 'launch', label: '发起', icon: <Rocket size={13} />,
      title: '发起 — 填齐模板变量后在 AI 控制台新建任务执行',
      onClick: () => props.onLaunch(),
    },
    {
      key: 'move', label: '移动', icon: <Move size={13} />,
      title: '移动 — 将该提示词整体移动到其他提示词分组（原分组不再包含）',
      onClick: () => props.onMove(),
    },
    {
      key: 'archive', label: '归档', icon: <Archive size={13} />,
      title: '归档 — 归档这条提示词（数据保留，列表不再显示）',
      onClick: () => props.onArchive(),
    },
    ...((prompt.usage_count ?? 0) > 0 ? [{
      key: 'reset-usage', label: '使用次数归零', icon: <RotateCcw size={13} />,
      title: '归零 — 把该提示词的累计使用次数重置为 0（不影响历史任务）',
      onClick: () => props.onResetUsage(),
    }] : []),
    {
      key: 'delete', label: '删除', icon: <Trash2 size={13} />, danger: true,
      title: '删除 — 彻底删除这条提示词（不可恢复）',
      onClick: () => props.onDelete(),
    },
  ];

  return (
    <li
      data-t08765="card"
      className="prompt-card"
      style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card-bg)', overflow: 'hidden', minWidth: 0, display: 'flex', flexDirection: 'column' }}
    >
      <CardMedia prompt={prompt} expanded={props.expanded} onToggle={props.onToggleExpanded} />
      <div
        style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}
        onClick={(e) => {
          // 卡片空白/正文区域点击展开；按钮、输入框与链接保留自身交互
          if (!(e.target as HTMLElement).closest('button, a, input, select, textarea, label')) props.onToggleExpanded();
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <MergeRowCheckbox checked={props.selected} onChange={props.onToggleSelected} label={`提示词 ${prompt.title}`} />
          <FavoriteToggle favorited={Boolean(prompt.is_favorited)} onToggle={props.onToggleFavorite} />
          <PinToggle pinned={Boolean(prompt.pinned)} onToggle={props.onTogglePin} />
          <button
            type="button"
            onClick={props.onToggleExpanded}
            aria-expanded={props.expanded}
            aria-controls={`prompt-card-body-${prompt.id}`}
            aria-label={props.expanded ? '收起：收起提示词内容' : '展开：展开提示词内容'}
            style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}
          >
            {/* T09078：卡片两行截断时悬浮显示全量标题（portal 挂 body，避免被卡片 overflow 裁剪） */}
            <Tooltip content={<span data-t09078="title-tooltip" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{prompt.title}</span>} portal placement="bottom">
              <span className="prompt-card-title" data-t09078="prompt-card-title" style={{ fontWeight: 600, fontSize: 'var(--fs-l)', color: prompt.color || undefined }}>{prompt.title}</span>
            </Tooltip>
            <span title={props.expanded ? '点击收起提示词内容' : '点击展开提示词内容'} style={{ color: 'var(--accent)', flexShrink: 0, display: 'inline-flex' }} aria-hidden="true">
              {props.expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </span>
          </button>
        </div>

        {props.sourceLabel && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`来源分组：${props.sourceLabel}`}>
            来源：{props.sourceLabel}
          </div>
        )}

        <div className="prompt-card-summary" style={{ fontSize: 'var(--fs-s)', color: 'var(--text-secondary)', minHeight: 36 }}>
          {excerpt || '暂无内容摘要'}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          <span title="累计成功发起次数（发起失败/预检拦截不计）" style={{ padding: '1px 6px', borderRadius: 10, border: '1px solid var(--border-strong)' }}>
            使用 {prompt.usage_count ?? 0} 次
          </span>
          {(prompt.images?.length ?? 0) > 0 && (
            <span title={`附件 ${prompt.images?.length ?? 0} 张`} style={{ padding: '1px 6px', borderRadius: 10, border: '1px solid var(--border-strong)' }}>
              附件 {prompt.images?.length ?? 0}
            </span>
          )}
          <span style={{ marginLeft: 'auto' }} title={`更新于 ${prompt.updated_at}`}>{relTime(prompt.updated_at)}</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 2, borderTop: '1px solid var(--border)', paddingTop: 6 }}>
          <CopyButton
            getText={() => prompt.title + (prompt.content ? `\n${prompt.content}` : '')}
            title="复制 — 复制提示词标题与内容到剪贴板"
            ariaLabel="复制：复制提示词内容"
          />
          <button type="button" onClick={props.onEdit} title="编辑 — 切换到列表模式编辑这条提示词" aria-label="编辑：编辑这条提示词"
            style={{ fontSize: 'var(--fs-s)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}>
            <Pencil size={13} />
          </button>
          <button type="button" onClick={props.onSimplify} disabled={simplifying}
            data-t05811="ai-simplify"
            className={`task-op tbtn-anim${simplifying ? ' task-breathe' : ''}`}
            title={simplifying
              ? 'AI 简化进行中…'
              : hasContent
                ? 'AI 简化 — 依据提示词正文高度概括标题（≤40 字），结果填入编辑草稿后可核对保存'
                : 'AI 简化不可用 — 该提示词暂无正文内容，请先补充后再简化'}
            aria-label={simplifying ? 'AI 简化进行中' : 'AI 简化：依据提示词正文概括标题'}
            style={{
              fontSize: 'var(--fs-s)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px',
              background: simplifying ? 'var(--accent)' : 'transparent',
              color: simplifying ? 'var(--accent-text)' : hasContent ? 'var(--text)' : 'var(--text-muted)',
            }}>
            {simplifying ? <Loader2 size={13} className="aispin" /> : <Minimize2 size={13} />}
          </button>
          <button type="button" onClick={props.onCopyToTask} title="复制到待办任务 — 以该提示词创建一条待办任务" aria-label="复制到待办任务"
            style={{ fontSize: 'var(--fs-s)', display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}>
            <ListTodo size={13} />
          </button>
          <span style={{ flex: 1 }} />
          <TaskMoreMenu taskTitle={prompt.title} triggerTitle="更多操作 — 展开字体颜色、发起、移动、归档等低频功能" items={menuItems} />
        </div>

        {props.expanded && (
          <div id={`prompt-card-body-${prompt.id}`} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
            <MarkdownContent content={prompt.content} showCopy />
            <RecordImageGallery images={prompt.images ?? []} onRemove={props.onRemoveImage} />
          </div>
        )}
      </div>
    </li>
  );
}
