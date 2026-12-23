/**
 * T06415：新建项目表单——项目名称、工作空间、产品标签在创建前统一收集并做必填校验。
 *
 * 此前「新项目」只输入名称就先建项目，再弹一个可跳过的绑定窗；工作空间和产品标签都能留空，
 * 导致项目在无上下文根路径、无产品归属的情况下进入列表。现在改为一个创建前表单：
 * - 三个字段全部必填；提交时先做前端校验，再由服务端二次校验工作空间路径；
 * - 取消即丢弃草稿，不产生半成品项目；
 * - 工作空间仍复用 WorkspaceSelect（历史/新建/打开本地文件夹），产品标签复用 ProductTagCombobox；
 * - 创建成功后由调用方刷新项目列表并关闭本弹窗。
 */
import { useState, type FormEvent } from 'react';
import { Loader2, X } from 'lucide-react';
import { ProductTagCombobox } from './ProductTagCombobox';
import { WorkspaceSelect } from './WorkspaceSelect';

export interface NewProjectInput {
  readonly name: string;
  readonly workspacePath: string;
  readonly productKey: string;
  /** T09225：项目类型，缺省 standard；质保运维项目为 maintenance */
  readonly projectType?: 'standard' | 'maintenance';
}

export interface NewProjectDialogProps {
  /** 已有产品标签候选（由项目列表 product_key 去重现算） */
  readonly productKeyOptions: readonly string[];
  /** 创建项目；抛错时保留表单并把服务端原因显示在弹窗内 */
  readonly onSubmit: (input: NewProjectInput) => Promise<void>;
  readonly onCancel: () => void;
  readonly flash?: (message: string, kind?: 'info' | 'error') => void;
}

const labelStyle = { display: 'block', fontSize: 'var(--fs-s)', fontWeight: 600, marginBottom: 4 } as const;
const requiredMarkStyle = { color: 'var(--danger)', marginLeft: 2 } as const;
const fieldHintStyle = { fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 3, lineHeight: 1.45 } as const;

export function NewProjectDialog({ productKeyOptions, onSubmit, onCancel, flash }: NewProjectDialogProps) {
  const [name, setName] = useState('');
  const [workspacePath, setWorkspacePath] = useState('');
  const [productKey, setProductKey] = useState('');
  const [isMaintenance, setIsMaintenance] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  /** T06415：字段级错误提示只在三项都补齐后清掉；只填一项时错误清单继续可见。 */
  const clearErrorIfComplete = (nextName: string, nextWorkspace: string, nextProductKey: string) => {
    if (nextName.trim() && nextWorkspace.trim() && nextProductKey.trim()) setError('');
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedWorkspace = workspacePath.trim();
    const trimmedProductKey = productKey.trim();
    const missing: string[] = [];
    if (!trimmedName) missing.push('项目名称');
    if (!trimmedWorkspace) missing.push('工作空间');
    if (!trimmedProductKey) missing.push('产品标签');
    if (missing.length > 0) {
      setError(`请填写必填项：${missing.join('、')}`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSubmit({ name: trimmedName, workspacePath: trimmedWorkspace, productKey: trimmedProductKey, projectType: isMaintenance ? 'maintenance' : 'standard' });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      open
      aria-label="新建项目"
      data-t06415="new-project-dialog"
      onCancel={(event) => event.preventDefault()}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'var(--overlay)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '9vh 16px 24px', width: '100vw', height: '100vh', maxWidth: 'none', maxHeight: 'none', margin: 0, border: 0, boxSizing: 'border-box', overflowY: 'auto' }}
    >
      <form
        onSubmit={(event) => void submit(event)}
        aria-label="新建项目表单"
        style={{ width: 380, maxWidth: 'calc(100vw - 32px)', background: 'var(--card-bg)', color: 'var(--text)', border: '1px solid var(--border-strong)', borderRadius: 10, boxShadow: '0 12px 40px rgba(0,0,0,.25)', padding: 16, boxSizing: 'border-box' }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
          <div>
            <div style={{ fontSize: 'var(--fs-l)', fontWeight: 700 }}>新建项目</div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 3, lineHeight: 1.5 }}>
              项目名称、工作空间与产品标签均为必填项；创建后立即绑定，不再支持跳过。
            </div>
          </div>
          <button
            type="button"
            onClick={() => { if (!busy) onCancel(); }}
            disabled={busy}
            title="关闭新建项目 — 放弃本次录入，不创建项目"
            aria-label="关闭新建项目：放弃本次录入"
            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, padding: 0, border: 'none', borderRadius: 6, background: 'transparent', color: 'var(--text-muted)', cursor: busy ? 'default' : 'pointer', flexShrink: 0 }}
          >
            <X size={15} />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            data-t06415="error"
            style={{ marginTop: 10, padding: '7px 9px', borderRadius: 6, border: '1px solid var(--danger)', background: 'color-mix(in srgb, var(--danger) 8%, transparent)', color: 'var(--danger)', fontSize: 'var(--fs-s)', lineHeight: 1.5 }}
          >
            {error}
          </div>
        )}

        <div style={{ marginTop: 14 }}>
          <label htmlFor="new-project-name" style={labelStyle}>
            项目名称<span aria-hidden="true" style={requiredMarkStyle}>*</span>
          </label>
          <input
            id="new-project-name"
            data-t06415="project-name"
            value={name}
            onChange={(event) => { setName(event.target.value); clearErrorIfComplete(event.target.value, workspacePath, productKey); }}
            placeholder="请输入项目名称"
            aria-label="项目名称（必填）"
            aria-required="true"
            aria-invalid={Boolean(error) && !name.trim()}
            autoFocus
            autoComplete="off"
            disabled={busy}
            style={{ width: '100%', padding: '7px 9px', border: `1px solid ${Boolean(error) && !name.trim() ? 'var(--danger)' : 'var(--border-strong)'}`, borderRadius: 6, background: 'var(--card-bg)', color: 'var(--text)', fontSize: 'var(--fs-m)', boxSizing: 'border-box' }}
          />
        </div>

        <div style={{ marginTop: 12 }} data-t06415="workspace-field">
          <label style={labelStyle}>
            工作空间<span aria-hidden="true" style={requiredMarkStyle}>*</span>
          </label>
          <div
            role="group"
            aria-label="工作空间（必填）"
            aria-required="true"
            style={{ padding: 1, borderRadius: 6, border: `1px solid ${Boolean(error) && !workspacePath.trim() ? 'var(--danger)' : 'transparent'}` }}
          >
            <WorkspaceSelect
              project={{ id: 'new-project-draft', workspace_path: workspacePath }}
              onBind={async (path) => { setWorkspacePath(path); clearErrorIfComplete(name, path, productKey); }}
              flash={flash}
            />
          </div>
          <div
            data-t06415="workspace-path"
            title={workspacePath || undefined}
            style={{ ...fieldHintStyle, wordBreak: 'break-all', color: workspacePath ? 'var(--text)' : 'var(--text-muted)' }}
          >
            {workspacePath || '请选择或新建项目上下文根路径（必填）'}
          </div>
        </div>

        <div style={{ marginTop: 12 }} data-t06415="product-key-field">
          <label htmlFor="new-project-product-key" style={labelStyle}>
            产品标签<span aria-hidden="true" style={requiredMarkStyle}>*</span>
          </label>
          <ProductTagCombobox
            inputId="new-project-product-key"
            value={productKey}
            options={productKeyOptions}
            onChange={(value) => { setProductKey(value); clearErrorIfComplete(name, workspacePath, value); }}
            onCreate={(value) => { setProductKey(value); clearErrorIfComplete(name, workspacePath, value); return true; }}
            placeholder="如：wiki / mtask"
            ariaLabel="产品标签（必填）"
            required
            invalid={Boolean(error) && !productKey.trim()}
            disabled={busy}
          />
          <div style={fieldHintStyle}>
            选择已有标签，或输入新名称；创建项目时会一并绑定。当前候选 {productKeyOptions.length} 个。
          </div>
        </div>

        {/* T09225：是否质保运维（默认否；勾选后展开琥珀说明块，创建后类型不可修改） */}
        <div style={{ marginTop: 12 }} data-t09225="maintenance-field">
          <label htmlFor="new-project-maintenance" style={{ ...labelStyle, display: 'inline-flex', alignItems: 'center', gap: 6, cursor: busy ? 'default' : 'pointer' }}>
            <input
              id="new-project-maintenance"
              data-t09225="maintenance-checkbox"
              type="checkbox"
              checked={isMaintenance}
              onChange={(event) => setIsMaintenance(event.target.checked)}
              disabled={busy}
              aria-label="是否质保运维"
              aria-describedby="new-project-maintenance-hint new-project-maintenance-desc"
              style={{ width: 14, height: 14, margin: 0, accentColor: 'var(--accent)', cursor: busy ? 'default' : 'pointer' }}
            />
            <span>是否质保运维</span>
          </label>
          <div id="new-project-maintenance-hint" style={{ ...fieldHintStyle, marginTop: 4 }}>
            默认否（普通项目）；勾选后项目类型标记为质保运维
          </div>
          {isMaintenance && (
            <div
              id="new-project-maintenance-desc"
              data-t09225="maintenance-desc"
              style={{ marginTop: 8, padding: '8px 10px', borderRadius: 6, border: '1px solid #f59e0b', background: '#fffbeb', color: '#92400e', fontSize: 'var(--fs-s)', lineHeight: 1.55 }}
            >
              质保运维项目用于生产问题的响应与长期治理：任务处理结果必须包含「根因分析 / 临时解决方案 / 彻底解决方案」；不支持项目计划、里程碑、PRD 导入计划等项目管理能力。创建后类型不可修改。
            </div>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
          <button
            type="button"
            onClick={() => { if (!busy) onCancel(); }}
            disabled={busy}
            aria-label="取消新建项目"
            style={{ padding: '6px 13px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'transparent', color: 'var(--text)', fontSize: 'var(--fs-s)', cursor: busy ? 'default' : 'pointer' }}
          >
            取消
          </button>
          <button
            type="submit"
            data-t06415="submit"
            disabled={busy}
            title="创建项目 — 校验通过后一次性创建并绑定工作空间与产品标签"
            aria-label="创建项目"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '6px 15px', borderRadius: 6, border: 'none', background: 'var(--accent)', color: 'var(--on-solid)', fontSize: 'var(--fs-s)', cursor: busy ? 'default' : 'pointer' }}
          >
            {busy && <Loader2 size={13} className="aispin" />}
            {busy ? '创建中…' : '创建项目'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
