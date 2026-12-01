/**
 * T06480：顶栏「项目 / 产品」互斥维度切换（ScopeSwitcher）。
 * 项目维度复用既有 ProjectSwitcher；产品维度只显示产品下拉（全部产品 + 具体产品）。
 */
import { useEffect, useRef, useState } from 'react';
import { Boxes, FolderKanban } from 'lucide-react';
import { api } from '../../api/client';
import { ProjectSwitcher } from './ProjectSwitcher';
import { applyScopeOverride, hasScopeOverride, setScopeDimension, setScopeProduct, setScopeProject, useActiveScope } from '../activeScope';
import { useActiveProject } from '../activeProject';

interface ProductRow {
  productKey: string;
  /** T06855（R-09）：显示名映射；缺省回退 productKey */
  label?: string;
  activeProjectCount: number;
  hasProductMap: boolean;
  readOnly: boolean;
  message?: string;
}

export function ScopeSwitcher({ testGroupActive }: { testGroupActive: boolean }) {
  const [scope] = useActiveScope();
  const [projectId] = useActiveProject();
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [notice, setNotice] = useState('');
  const prevProjectId = useRef(projectId);

  // 深链覆盖本次打开（仅内存，不写回持久化）；先于下方全局项目对齐执行
  useEffect(() => {
    applyScopeOverride();
  }, []);

  // 项目维度沿用全局 useActiveProject：顶栏切换项目后看板/地图随作用域刷新。
  // 深链覆盖生效期间不拿全局默认值覆盖它；用户真正切换顶栏项目（值变化）时再接管。
  useEffect(() => {
    const changed = prevProjectId.current !== projectId;
    prevProjectId.current = projectId;
    if (scope.dimension !== 'project') return;
    if (!changed && hasScopeOverride()) return;
    if (scope.lastProjectId === projectId) return;
    setScopeProject(projectId);
  }, [projectId, scope.dimension, scope.lastProjectId]);

  useEffect(() => {
    void api.get<{ data: { products: ProductRow[] } }>('/test/scopes?testType=ui')
      .then((r) => setProducts(Array.isArray(r?.data?.products) ? r.data.products : []))
      .catch(() => setProducts([]));
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = globalThis.setTimeout(() => setNotice(''), 4000);
    return () => globalThis.clearTimeout(t);
  }, [notice]);

  const switchDimension = (dimension: 'project' | 'product') => {
    if (dimension === scope.dimension) return;
    if (dimension === 'product' && !testGroupActive) {
      // 非测试页签切产品维度：立即收敛回项目维度并说明（PRD §4.11.1）
      setScopeDimension('project');
      setNotice('产品维度仅用于测试模块，已切回项目维度');
      return;
    }
    setScopeDimension(dimension);
  };

  const selectedProduct = scope.lastProductKey;
  const productRow = products.find((p) => p.productKey === selectedProduct);

  return (
    <div data-t06480="scope-switcher" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <div role="group" aria-label="作用域维度" style={{ display: 'inline-flex', border: '1px solid var(--border-strong)', borderRadius: 6, overflow: 'hidden' }}>
        <button
          type="button"
          onClick={() => switchDimension('project')}
          aria-pressed={scope.dimension === 'project'}
          data-scope-dimension="project"
          title="项目维度：任务/计划等既有页面沿用全局项目"
          style={{ border: 'none', padding: '5px 8px', cursor: 'pointer', display: 'inline-flex', gap: 4, alignItems: 'center', background: scope.dimension === 'project' ? 'var(--accent-soft)' : 'transparent', color: 'var(--text)', fontSize: 'var(--fs-s)' }}
        >
          <FolderKanban size={13} />项目
        </button>
        <button
          type="button"
          onClick={() => switchDimension('product')}
          aria-pressed={scope.dimension === 'product'}
          data-scope-dimension="product"
          title="产品维度：按 projects.product_key 聚合活跃项目（仅测试模块）"
          style={{ border: 'none', borderLeft: '1px solid var(--border-strong)', padding: '5px 8px', cursor: 'pointer', display: 'inline-flex', gap: 4, alignItems: 'center', background: scope.dimension === 'product' ? 'var(--accent-soft)' : 'transparent', color: 'var(--text)', fontSize: 'var(--fs-s)' }}
        >
          <Boxes size={13} />产品
        </button>
      </div>

      {scope.dimension === 'project' ? (
        <ProjectSwitcher />
      ) : (
        <select
          value={selectedProduct}
          onChange={(e) => setScopeProduct(e.target.value)}
          aria-label="产品作用域：选择产品"
          data-t06480="product-select"
          title="产品维度下拉：活跃项目 product_key ∪ 已有产品地图"
          style={{ padding: 6, fontSize: 'var(--fs-s)', border: '1px solid var(--border-strong)', borderRadius: 6, maxWidth: 200 }}
        >
          <option value="">全部产品</option>
          {products.map((p) => (
            <option key={p.productKey} value={p.productKey}>
              {`${p.label || p.productKey}（${p.activeProjectCount} 个项目${p.hasProductMap ? ' · 产品地图' : ''}）`}
            </option>
          ))}
        </select>
      )}

      {scope.dimension === 'product' && productRow?.message && (
        <span role="status" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', maxWidth: 260 }}>{productRow.message}</span>
      )}
      {scope.dimension === 'product' && !selectedProduct && (
        <span role="status" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>全部产品为只读聚合</span>
      )}
      {notice && <span role="status" data-t06480="scope-notice" style={{ fontSize: 'var(--fs-xs)', color: 'var(--warning)' }}>{notice}</span>}
    </div>
  );
}
