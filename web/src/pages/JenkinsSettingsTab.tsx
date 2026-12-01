import { useEffect, useState } from 'react';
import { Eye, EyeOff, RefreshCw, Save, Trash2, Workflow } from 'lucide-react';
import { api } from '../api/client';
import { askConfirm } from '../ui/dialogs';
import { SettingsHelpIcon } from '../ui/settingsHelp';

/**
 * T06676（十一期 PRD-Jenkins CI/CD 集成 §5.1 / FR-1 / AC-01）：
 * 设置 → 数据 → Jenkins 配置表单。
 *
 * 本页只维护连接参数，Token 只以密文落库；页面始终只显示服务端返回的掩码。
 * 连接测试/四项探针、查看原文与审计在后续任务接入，本页先保证「保存即可用」。
 */

export interface JenkinsConfigView {
  url: string;
  username: string;
  tokenConfigured: boolean;
  tokenMasked: string;
  tokenDecryptable: boolean;
  nodeLabel: string;
  jobPrefix: string;
  workspaceRoot: string;
  defaultBranch: string;
  timeoutSec: number;
  pollSec: number;
  configured: boolean;
  healthy: boolean;
  probeHash: string;
  healthCheckedAt: string;
  updatedAt: string;
}

const EMPTY_VIEW: JenkinsConfigView = {
  url: '', username: '', tokenConfigured: false, tokenMasked: '', tokenDecryptable: false,
  nodeLabel: '', jobPrefix: 'MTask-', workspaceRoot: '', defaultBranch: 'main',
  timeoutSec: 600, pollSec: 5, configured: false, healthy: false,
  probeHash: '', healthCheckedAt: '', updatedAt: '',
};

const FIELD: React.CSSProperties = {
  width: '100%', maxWidth: 480, minWidth: 0, minHeight: 36, boxSizing: 'border-box',
  padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 8,
  background: 'var(--bg)', color: 'var(--text)', fontSize: 'var(--fs-s)',
};
const LABEL: React.CSSProperties = {
  display: 'block', fontSize: 'var(--fs-s)', color: 'var(--text-muted)', marginBottom: 4,
};
const BTN: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
  minHeight: 36, boxSizing: 'border-box', padding: '6px 12px', fontSize: 'var(--fs-s)',
  border: '1px solid var(--border)', borderRadius: 8, background: 'var(--card-bg)',
  color: 'var(--text)', cursor: 'pointer',
};
const PRIMARY_BTN: React.CSSProperties = {
  ...BTN, padding: '6px 16px', borderColor: 'var(--accent)', background: 'var(--accent)',
  color: 'var(--on-solid)',
};

function statusOf(view: JenkinsConfigView): { label: string; color: string; bg: string } {
  if (view.configured && view.healthy) {
    return { label: 'Jenkins 已连接', color: 'var(--success, #15803d)', bg: 'rgba(21,128,61,.10)' };
  }
  if (view.configured) {
    return { label: '已保存 · 待检测', color: 'var(--warn, #b45309)', bg: 'rgba(180,83,9,.10)' };
  }
  return { label: '未配置', color: 'var(--text-muted)', bg: 'var(--surface-2, rgba(100,116,139,.08))' };
}

interface ProbeRow {
  key: string;
  label: string;
  ok: boolean;
  value: string;
  hint: string;
}

interface ProbeResponse {
  probes: ProbeRow[];
  allOk: boolean;
  passed: number;
  probeHash: string;
  configured: boolean;
  healthy: boolean;
}

interface AuditRow {
  id: string;
  event: string;
  actor: string;
  target: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

function auditLabel(event: string): string {
  if (event === 'settings.jenkins.save') return '保存配置';
  if (event === 'settings.jenkins.token.reveal') return '查看 Token';
  if (event === 'settings.jenkins.token.clear') return '清除 Token';
  if (event === 'settings.jenkins.probe.ok') return '探针通过';
  if (event === 'settings.jenkins.probe.failed') return '探针失败';
  return event;
}

function auditDetail(row: AuditRow): string {
  if (row.event === 'settings.jenkins.token.reveal') {
    return row.detail.ok === true ? '已确认查看（原文不回显在审计中）' : `拒绝：${String(row.detail.note ?? '未确认')}`;
  }
  if (row.event === 'settings.jenkins.token.clear') return '已清空密文并失效配置/健康';
  if (row.event === 'settings.jenkins.save') {
    const changed = Array.isArray(row.detail.changed) ? row.detail.changed as string[] : [];
    return changed.length ? `变更：${changed.join('、')}` : '无字段变更';
  }
  if (row.event.startsWith('settings.jenkins.probe.')) {
    return row.event.endsWith('.ok') ? '4/4 通过' : '未全部通过';
  }
  return '';
}

function ProbeLine({ probe }: { readonly probe: ProbeRow }) {
  return (
    <div style={{ display: 'flex', gap: 7, alignItems: 'flex-start', fontSize: 'var(--fs-xs)', lineHeight: 1.55 }}>
      <span aria-hidden="true" style={{ color: probe.ok ? 'var(--success, #15803d)' : 'var(--danger, #b91c1c)', flex: '0 0 auto' }}>
        {probe.ok ? '●' : '×'}
      </span>
      <div style={{ minWidth: 0 }}>
        <div><span style={{ fontWeight: 600 }}>{probe.label}</span> — {probe.value}</div>
        {probe.hint && <div style={{ color: 'var(--text-muted)' }}>{probe.hint}</div>}
      </div>
    </div>
  );
}

export function JenkinsSettingsTab() {
  const [view, setView] = useState<JenkinsConfigView>(EMPTY_VIEW);
  const [url, setUrl] = useState('');
  const [username, setUsername] = useState('');
  const [tokenDraft, setTokenDraft] = useState('');
  const [nodeLabel, setNodeLabel] = useState('');
  const [jobPrefix, setJobPrefix] = useState('MTask-');
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [defaultBranch, setDefaultBranch] = useState('main');
  const [timeoutSec, setTimeoutSec] = useState(600);
  const [pollSec, setPollSec] = useState(5);
  const [probes, setProbes] = useState<ProbeRow[]>([]);
  const [testing, setTesting] = useState(false);
  const [probeNote, setProbeNote] = useState('');
  const [revealed, setRevealed] = useState('');
  const [tokenBusy, setTokenBusy] = useState<'' | 'reveal' | 'clear'>('');
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');

  function apply(next: JenkinsConfigView) {
    setView(next);
    setUrl(next.url);
    setUsername(next.username);
    setNodeLabel(next.nodeLabel);
    setJobPrefix(next.jobPrefix);
    setWorkspaceRoot(next.workspaceRoot);
    setDefaultBranch(next.defaultBranch);
    setTimeoutSec(next.timeoutSec);
    setPollSec(next.pollSec);
  }

  async function load() {
    setLoading(true);
    try {
      apply(await api.get<JenkinsConfigView>('/settings/jenkins'));
      setLoadError('');
      setError('');
    } catch (e) {
      setLoadError(`配置读取失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }

  /** 连接字段出现草稿变更时，旧的探针结果立即作废，避免显示过期健康态。 */
  function invalidateProbes(): void {
    if (probes.length || probeNote) { setProbes([]); setProbeNote(''); }
  }

  async function refreshAudit() {
    try {
      const r = await api.get<{ rows: AuditRow[] }>('/settings/jenkins/audit?limit=20');
      setAudit(r.rows.slice(0, 5));
    } catch {
      // 审计读取失败不阻断配置页；下一次操作会再次尝试。
    }
  }

  useEffect(() => { void load(); void refreshAudit(); }, []);

  async function test() {
    setTesting(true);
    setError('');
    setNotice('');
    // AC-05：点「重新探测」即视为旧健康结果作废；真实结果由本次探针返回覆盖。
    setView((prev) => ({ ...prev, healthy: false }));
    setProbeNote('四项探针并行请求中…');
    // 四项探针在服务端并行执行；前端先把四行都置为 loading，再一次性回填真实结果。
    setProbes([
      { key: 'version', label: '服务器版本', ok: false, value: '检测中…', hint: '' },
      { key: 'auth', label: '认证与权限', ok: false, value: '检测中…', hint: '' },
      { key: 'node', label: '节点可用', ok: false, value: '检测中…', hint: '' },
      { key: 'csrf', label: 'CSRF', ok: false, value: '检测中…', hint: '' },
    ]);
    try {
      const body: Record<string, unknown> = {
        url, username, nodeLabel, jobPrefix, workspaceRoot, defaultBranch,
        timeoutSec: Number(timeoutSec), pollSec: Number(pollSec),
      };
      if (tokenDraft.trim()) body.token = tokenDraft.trim();
      const r = await api.post<ProbeResponse>('/settings/jenkins/test', body);
      setProbes(r.probes);
      setProbeNote(r.allOk ? `4/4 通过；保存后即为「Jenkins 已连接」` : `${r.passed}/4 通过；可保存，但创建/构建仍被禁用`);
      setView((prev) => ({ ...prev, configured: r.configured, healthy: r.healthy, probeHash: r.probeHash }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setProbeNote('检测失败');
      setProbes([]);
    } finally {
      setTesting(false);
    }
  }

  /** AC-06：查看原文需二次确认，服务端也会写审计并拒绝缺少 confirm 的请求。 */
  async function revealToken() {
    if (!view.tokenConfigured) return;
    const ok = await askConfirm('查看 Jenkins API Token 原文会写入审计记录（谁、何时、看了哪台 Jenkins 的 Token）。确认继续？');
    if (!ok) return;
    setTokenBusy('reveal');
    setError('');
    setNotice('');
    try {
      const r = await api.post<{ token: string; revealedAt: string }>('/settings/jenkins/reveal', { confirm: true });
      setRevealed(r.token);
      setNotice('原文已显示；点「隐藏」恢复掩码');
      await refreshAudit();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await refreshAudit();
    } finally {
      setTokenBusy('');
    }
  }

  function hideToken() {
    setRevealed('');
    setNotice('已恢复掩码显示');
  }

  /** AC-07：清除是显式动作，必须二次确认；清除后配置与健康状态同步失效。 */
  async function clearToken() {
    const ok = await askConfirm('清除已保存的 Jenkins API Token？清除后配置与健康状态立即失效，需要重新录入并重新检测。此动作不可撤销。');
    if (!ok) return;
    setTokenBusy('clear');
    setError('');
    setNotice('');
    try {
      const next = await api.post<JenkinsConfigView>('/settings/jenkins/token/clear');
      apply(next);
      setTokenDraft('');
      setRevealed('');
      setProbes([]);
      setProbeNote('');
      setNotice('Token 已清除；配置与健康状态已失效');
      await refreshAudit();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setTokenBusy('');
    }
  }

  async function save() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const body: Record<string, unknown> = {
        url, username, nodeLabel, jobPrefix, workspaceRoot, defaultBranch,
        timeoutSec: Number(timeoutSec), pollSec: Number(pollSec),
      };
      // Token 留空=不改动既有密文；只有显式输入才提交。
      if (tokenDraft.trim()) body.token = tokenDraft.trim();
      const next = await api.put<JenkinsConfigView>('/settings/jenkins', body);
      apply(next);
      setTokenDraft('');
      invalidateProbes();
      setNotice(next.configured
        ? '已保存；健康状态需通过四项探针后才会变为「已连接」'
        : '已保存；补全地址、用户名、API Token、节点标签与工作目录后才算已配置');
      await refreshAudit();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // AC-05：任一连接字段出现未保存草稿时，健康状态立即失效；不用等用户点保存。
  const formDirty = url !== view.url || username !== view.username || nodeLabel !== view.nodeLabel
    || jobPrefix !== view.jobPrefix || workspaceRoot !== view.workspaceRoot
    || defaultBranch !== view.defaultBranch || Number(timeoutSec) !== view.timeoutSec
    || Number(pollSec) !== view.pollSec || Boolean(tokenDraft.trim());
  const effectiveView = formDirty ? { ...view, healthy: false } : view;
  const status = statusOf(effectiveView);

  return (
    <div data-t06676="jenkins-tab" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16, alignItems: 'start' }}>
      <style>{`
        .jenkins-config-grid { width: 100%; }
        .jenkins-config-left { box-sizing: border-box; border: 1px solid var(--border); border-radius: 10px; padding: 14px; background: var(--card-bg); overflow-x: hidden; }
        .jenkins-config-left input { max-width: 100%; box-sizing: border-box; }
        @media (max-width: 1024px) {
          [data-t06676="jenkins-tab"] { grid-template-columns: minmax(0, 1fr) !important; }
          .jenkins-config-grid { grid-template-columns: minmax(0, 1fr) !important; }
        }
      `}</style>
      <div className="jenkins-config-grid" style={{ gridColumn: '1 / -1', display: 'contents' }}>
        <section className="jenkins-config-left" aria-busy={loading}
          style={{ display: 'flex', flexDirection: 'column', gap: 12, opacity: loading ? 0.65 : 1, pointerEvents: loading ? 'none' : 'auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <SettingsHelpIcon
              icon={Workflow}
              label="Jenkins"
              ariaDescription="Jenkins 连接参数。Token 以 AES-256-GCM 密文保存，页面只显示掩码；保存不等于已连接，需四项探针全部通过。"
              description={<>Jenkins 连接参数。Token 以 AES-256-GCM 密文保存，页面只显示掩码；保存不等于已连接，需四项探针全部通过。</>}
            />
            <span data-t06676="status" title={view.healthCheckedAt ? `最近探测：${view.healthCheckedAt}` : undefined}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: 999, fontSize: 'var(--fs-xs)', color: status.color, background: status.bg }}>
              <span aria-hidden="true">{effectiveView.healthy ? '●' : effectiveView.configured ? '◐' : '○'}</span>
              {status.label}
            </span>
            {formDirty && (
              <span data-t06678="dirty" style={{ fontSize: 'var(--fs-xs)', color: 'var(--warn, #b45309)' }}>
                字段已修改，健康状态已失效；保存后需重新探测
              </span>
            )}
          </div>

          {loadError && (
            <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', border: '1px solid var(--danger, #b91c1c)', borderRadius: 8, background: 'rgba(185,28,28,.08)', color: 'var(--danger, #b91c1c)', fontSize: 'var(--fs-xs)' }}>
              <span>{loadError}</span>
              <button type="button" style={BTN} onClick={() => void load()}>重试读取配置</button>
            </div>
          )}
          <div>
            <label style={LABEL} htmlFor="jenkins-url">Jenkins 地址</label>
            <input id="jenkins-url" data-t06676="url" style={FIELD} value={url}
              onChange={(e) => { setUrl(e.target.value); invalidateProbes(); }} placeholder="http://127.0.0.1:8080" autoComplete="off" />
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
              仅允许 http/https；保存时自动去掉结尾斜杠；凭据不要写进地址。
            </div>
          </div>

          <div>
            <label style={LABEL} htmlFor="jenkins-username">用户名</label>
            <input id="jenkins-username" data-t06676="username" style={FIELD} value={username}
              onChange={(e) => { setUsername(e.target.value); invalidateProbes(); }} autoComplete="username" />
          </div>

          <div>
            <label style={LABEL} htmlFor="jenkins-token">API Token</label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', maxWidth: 640, flexWrap: 'wrap' }}>
              <input id="jenkins-token" data-t06679="token" style={{ ...FIELD, flex: '1 1 260px' }}
                type={revealed ? 'text' : 'password'} value={revealed || tokenDraft}
                onChange={(e) => { setTokenDraft(e.target.value); if (revealed) setRevealed(''); }}
                placeholder={view.tokenConfigured ? `已保存：${view.tokenMasked}` : '未配置'} autoComplete="new-password" />
              {view.tokenConfigured && !revealed && (
                <button type="button" data-t06679="reveal" style={BTN} onClick={() => void revealToken()} disabled={tokenBusy !== ''}>
                  <Eye size={14} aria-hidden="true" />{tokenBusy === 'reveal' ? '读取中…' : '查看原文'}
                </button>
              )}
              {revealed && (
                <button type="button" data-t06679="hide" style={BTN} onClick={hideToken}>
                  <EyeOff size={14} aria-hidden="true" />隐藏
                </button>
              )}
              {view.tokenConfigured && (
                <button type="button" data-t06679="clear" style={BTN} onClick={() => void clearToken()} disabled={tokenBusy !== ''}>
                  <Trash2 size={14} aria-hidden="true" />{tokenBusy === 'clear' ? '清除中…' : '清除'}
                </button>
              )}
            </div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
              {view.tokenConfigured
                ? (view.tokenDecryptable ? `已配置（${view.tokenMasked}）；留空保存不覆盖原 Token` : '密文无法解密（主密钥变更后需重新录入）')
                : '未配置；保存后只存密文，接口不回明文'}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
            <div>
              <label style={LABEL} htmlFor="jenkins-node-label">节点标签</label>
              <input id="jenkins-node-label" data-t06676="node-label" style={FIELD} value={nodeLabel}
                onChange={(e) => { setNodeLabel(e.target.value); invalidateProbes(); }} placeholder="例如：windows" />
            </div>
            <div>
              <label style={LABEL} htmlFor="jenkins-job-prefix">Job 前缀</label>
              <input id="jenkins-job-prefix" data-t06676="job-prefix" style={FIELD} value={jobPrefix}
                onChange={(e) => setJobPrefix(e.target.value)} placeholder="MTask-" />
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
                仅字母、数字、下划线与短横线，最多 20 个字符。
              </div>
            </div>
          </div>

          <div>
            <label style={LABEL} htmlFor="jenkins-workspace">工作目录根</label>
            <input id="jenkins-workspace" data-t06676="workspace-root" style={FIELD} value={workspaceRoot}
              onChange={(e) => setWorkspaceRoot(e.target.value)} placeholder="C:/workspace/mtask" />
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
              Windows 绝对路径，统一使用正斜杠。
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
            <div>
              <label style={LABEL} htmlFor="jenkins-branch">默认分支</label>
              <input id="jenkins-branch" data-t06676="default-branch" style={FIELD} value={defaultBranch}
                onChange={(e) => setDefaultBranch(e.target.value)} placeholder="main" />
            </div>
            <div>
              <label style={LABEL} htmlFor="jenkins-timeout">写请求超时（秒）</label>
              <input id="jenkins-timeout" data-t06676="timeout" style={FIELD} type="number" min={30} max={3600}
                value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value))} />
            </div>
            <div>
              <label style={LABEL} htmlFor="jenkins-poll">轮询（秒）</label>
              <input id="jenkins-poll" data-t06676="poll" style={FIELD} type="number" min={3} max={30}
                value={pollSec} onChange={(e) => setPollSec(Number(e.target.value))} />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="button" data-t06676="save" style={PRIMARY_BTN} onClick={() => void save()} disabled={busy}>
              <Save size={14} aria-hidden="true" />
              {busy ? '保存中…' : '保存配置'}
            </button>
            <button type="button" data-t06677="test" style={BTN} onClick={() => void test()} disabled={testing}>
              <RefreshCw size={14} aria-hidden="true" style={{ animation: testing ? 'spin 1s linear infinite' : undefined }} />
              {testing ? '检测中…' : probes.length ? '重新探测' : '连接测试（四项）'}
            </button>
            {notice && <span role="status" style={{ fontSize: 'var(--fs-xs)', color: 'var(--success, #15803d)' }}>{notice}</span>}
            {error && <span role="alert" style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger, #b91c1c)' }}>{error}</span>}
          </div>
        </section>

        <aside style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          <section data-t06677="probes" aria-live="polite" aria-busy={testing}
            style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card-bg)', padding: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 'var(--fs-s)', fontWeight: 600 }}>自动检测</span>
              <span style={{ marginLeft: 'auto', fontSize: 'var(--fs-xs)', color: probeNote.startsWith('4/4') ? 'var(--success, #15803d)' : 'var(--text-muted)' }}>
                {probeNote}
              </span>
            </div>
            {probes.length === 0 ? (
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.7 }}>
                点「连接测试（四项）」用当前草稿值检测；未保存也能测。四项并行，单项超时 5 秒。
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {probes.map((p) => <ProbeLine key={p.key} probe={p} />)}
              </div>
            )}
          </section>
          <section style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card-bg)', padding: 12 }}>
            <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, marginBottom: 8 }}>配置口径</div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--fs-xs)', lineHeight: 1.7, color: 'var(--text-muted)' }}>
              <li>地址只允许 http/https，保存时去尾斜杠，禁止 URL 内嵌凭据。</li>
              <li>Token 以 AES-256-GCM 密文落库；查看原文必须二次确认并写审计。</li>
              <li>Job 前缀用于隔离 MTask 创建的 Job；跨产品同名 Job 禁止覆盖。</li>
              <li>「已保存」不等于「已连接」：四项探针全部通过后才启用创建/构建。</li>
            </ul>
          </section>
          <section style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card-bg)', padding: 12 }}>
            <div style={{ fontSize: 'var(--fs-s)', fontWeight: 600, marginBottom: 8 }}>当前状态</div>
            <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '5px 10px', fontSize: 'var(--fs-xs)' }}>
              <dt style={{ color: 'var(--text-muted)' }}>配置</dt><dd style={{ margin: 0 }}>{view.configured ? '已配置' : '未配置'}</dd>
              <dt style={{ color: 'var(--text-muted)' }}>健康</dt><dd style={{ margin: 0 }}>{effectiveView.healthy ? '已连接' : '未通过探针'}</dd>
              <dt style={{ color: 'var(--text-muted)' }}>最近探测</dt><dd style={{ margin: 0 }}>{view.healthCheckedAt || '—'}</dd>
              <dt style={{ color: 'var(--text-muted)' }}>更新时间</dt><dd style={{ margin: 0 }}>{view.updatedAt || '—'}</dd>
            </dl>
          </section>
          <section data-t06679="audit" style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card-bg)', padding: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 'var(--fs-s)', fontWeight: 600 }}>审计</span>
              <span style={{ marginLeft: 'auto', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>最近 5 条</span>
            </div>
            {audit.length === 0 ? (
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无审计记录</div>
            ) : (
              <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {audit.map((row) => (
                  <li key={row.id} style={{ fontSize: 'var(--fs-xs)', lineHeight: 1.55, display: 'grid', gridTemplateColumns: '1fr auto', gap: 8 }}>
                    <span style={{ minWidth: 0 }}>
                      <span style={{ fontWeight: 600 }}>{auditLabel(row.event)}</span>
                      {auditDetail(row) && <span style={{ color: 'var(--text-muted)' }}> · {auditDetail(row)}</span>}
                    </span>
                    <time dateTime={row.createdAt} style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                      {row.createdAt.slice(0, 19).replace('T', ' ')}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
