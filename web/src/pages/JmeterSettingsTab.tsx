import React, { useEffect, useState } from 'react';
import { Gauge, RefreshCw, Save } from 'lucide-react';
import { api, type PerfEnvSettings, type PerfEnvView, type PerfSettingsView, type Project } from '../api/client';
import { SettingsHelpIcon } from '../ui/settingsHelp';
import './jmeterSettingsTab.css';

/**
 * T06649（PRD §5.4 FR-1.7 / AC-29）：设置 → JMeter 独立菜单。
 *
 * 只维护环境类配置（路径/JAVA_HOME/默认模式/沙箱默认值/默认档位/配置文件路径），落 app_settings；
 * 线程档、门禁、缺陷码、端点组、百分位来自 jmeter-config.yml，只读展示，本页不提供第二套编辑表单。
 */

const FIELD: React.CSSProperties = {
  width: '100%', maxWidth: 480, minWidth: 0, minHeight: 36, boxSizing: 'border-box',
  padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 8,
  background: 'var(--bg)', color: 'var(--text)', fontSize: 'var(--fs-s)',
};
const LABEL: React.CSSProperties = { display: 'block', fontSize: 'var(--fs-s)', color: 'var(--text-muted)', marginBottom: 4 };
const BTN: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 36,
  boxSizing: 'border-box', padding: '6px 12px', fontSize: 'var(--fs-s)', border: '1px solid var(--border)',
  borderRadius: 8, background: 'var(--card-bg)', color: 'var(--text)', cursor: 'pointer',
};

const EMPTY_SETTINGS: PerfSettingsView = {
  settings: {
    jmeterPath: '', javaHome: '', defaultMode: 'auto', sandboxEnabled: true,
    sandboxPort: 8011, sandboxCwd: 'perf/sandbox', defaultProfile: '', configPath: '',
  },
  source: {
    explicit: {
      jmeterPath: false, javaHome: false, defaultMode: false, sandboxEnabled: false,
      sandboxPort: false, sandboxCwd: false, defaultProfile: false, configPath: false,
    },
    config: { path: '', exists: false, readonly: true, source: 'default' },
  },
  readonlyConfig: { note: '线程档/门禁/缺陷码/端点组/百分位来自 jmeter-config.yml，只读生效值，不在此处编辑' },
};

export function modeLabel(mode: PerfEnvSettings['defaultMode']): string {
  if (mode === 'jmeter') return '原生 JMeter';
  if (mode === 'python_replay') return 'Python 回放';
  return '自动（有 Java 用 JMeter，否则回放）';
}

export function configSourceLabel(source: PerfSettingsView['source']['config']['source']): string {
  if (source === 'app_settings') return '设置页显式指定';
  if (source === 'project') return '项目 perf/config';
  return '内置默认';
}

export function sourceBadge(explicit: boolean): string {
  return explicit ? '已显式配置' : '默认值';
}

function Card({ title, children, extra }: { readonly title: string; readonly children: React.ReactNode; readonly extra?: React.ReactNode }) {
  return (
    <section style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card-bg)', padding: 12 }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
        <span style={{ fontSize: 'var(--fs-s)', fontWeight: 600 }}>{title}</span>
        {extra && <span style={{ marginLeft: 'auto' }}>{extra}</span>}
      </header>
      {children}
    </section>
  );
}

function ProbeLine({ label, ok, value, hint }: { readonly label: string; readonly ok: boolean; readonly value: string; readonly hint?: string }) {
  return (
    <div style={{ display: 'flex', gap: 7, alignItems: 'flex-start', fontSize: 'var(--fs-xs)', lineHeight: 1.55 }}>
      <span aria-hidden="true" style={{ color: ok ? 'var(--success, var(--accent))' : 'var(--warn)', flex: '0 0 auto' }}>●</span>
      <div style={{ minWidth: 0 }}>
        <div><span style={{ fontWeight: 600 }}>{label}</span> — {value}</div>
        {hint && <div style={{ color: 'var(--text-muted)' }}>{hint}</div>}
      </div>
    </div>
  );
}

export function JmeterSettingsTab({
  initialSettings = null, initialEnv = null, initialProjects = null,
}: {
  readonly initialSettings?: PerfSettingsView | null;
  readonly initialEnv?: PerfEnvView | null;
  readonly initialProjects?: Project[] | null;
} = {}) {
  const [view, setView] = useState<PerfSettingsView>(initialSettings ?? EMPTY_SETTINGS);
  const [env, setEnv] = useState<PerfEnvView | null>(initialEnv);
  const [projects, setProjects] = useState<Project[]>(initialProjects ?? []);
  const [projectId, setProjectId] = useState<string>(initialProjects?.[0]?.id ?? '');
  const [draft, setDraft] = useState<PerfEnvSettings>((initialSettings ?? EMPTY_SETTINGS).settings);
  const [busy, setBusy] = useState<'' | 'load' | 'save' | 'probe'>('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const apply = (next: PerfSettingsView) => {
    setView(next);
    setDraft(next.settings);
  };

  async function loadProjects() {
    if (initialProjects) return;
    try {
      const rows = await api.get<Project[]>('/projects');
      setProjects(rows);
      setProjectId((cur) => cur || rows[0]?.id || '');
    } catch (e) {
      setError(`项目列表读取失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function loadSettings(pid = projectId) {
    setBusy('load');
    setError('');
    try {
      const next = await api.get<PerfSettingsView>(`/settings/perf${pid ? `?projectId=${encodeURIComponent(pid)}` : ''}`);
      if (!initialSettings) apply(next);
    } catch (e) {
      setError(`配置读取失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      // busy 是单槽：先返回的请求不能清掉仍在进行的探测态（否则按钮过早解禁、进度消失）
      setBusy((cur) => (cur === 'load' ? '' : cur));
    }
  }

  async function probe(pid = projectId) {
    if (!pid) { setEnv(null); return; }
    setBusy('probe');
    setError('');
    try {
      setEnv(await api.get<PerfEnvView>(`/perf/env?projectId=${encodeURIComponent(pid)}`));
    } catch (e) {
      setError(`环境探测失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy((cur) => (cur === 'probe' ? '' : cur));
    }
  }

  useEffect(() => {
    void loadProjects();
    if (initialSettings) {
      setDraft(initialSettings.settings);
      setView(initialSettings);
    } else {
      void loadSettings('');
    }
  }, []);

  useEffect(() => {
    if (!projectId) return;
    if (!initialSettings) void loadSettings(projectId);
    if (!initialEnv) void probe(projectId);
  }, [projectId]);

  async function save() {
    setBusy('save');
    setError('');
    setNotice('');
    try {
      const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
      const next = await api.put<PerfSettingsView>(`/settings/perf${q}`, {
        jmeterPath: draft.jmeterPath,
        javaHome: draft.javaHome,
        defaultMode: draft.defaultMode,
        sandboxEnabled: draft.sandboxEnabled,
        sandboxPort: Number(draft.sandboxPort),
        sandboxCwd: draft.sandboxCwd,
        defaultProfile: draft.defaultProfile,
        configPath: draft.configPath,
      });
      apply(next);
      setNotice('已保存。仅刷新卡片未 override 的默认值；不覆盖当前会话配置，也不修改 jmeter-config.yml。');
      await probe(projectId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }

  const config = view.source.config;
  const summary = view.configSummary;

  return (
    <div data-t06649="jmeter-settings" style={{ maxWidth: '100%' }}>
      <div style={{ marginBottom: 12 }}>
        <SettingsHelpIcon icon={Gauge} label="JMeter 环境设置"
          ariaDescription="JMeter 路径、JAVA_HOME、默认执行模式、沙箱默认值与配置文件路径的唯一维护入口；配置默认值只读展示。"
          description="维护环境类配置；线程档、门禁、缺陷码、端点组与百分位仍以 jmeter-config.yml 为唯一真值，本页只读展示。" />
      </div>

      {error && <div role="alert" style={{ marginBottom: 10, padding: '8px 10px', border: '1px solid #fca5a5', borderRadius: 8, color: '#991b1b', fontSize: 'var(--fs-s)' }}>{error}</div>}

      <div className="jmeter-settings-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(320px, .9fr)', gap: 14, alignItems: 'start' }}>
        <div className="jmeter-settings-col" style={{ display: 'grid', gap: 12 }}>
          <Card title="环境类配置（保存到 app_settings）" extra={<span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>不修改 yml</span>}>
            {projects.length > 0 && (
              <label style={{ display: 'block', marginBottom: 10 }}>
                <span style={LABEL}>项目（决定配置文件路径与探测上下文）</span>
                <select aria-label="JMeter 设置所属项目" value={projectId} onChange={(e) => setProjectId(e.target.value)} style={FIELD}>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            )}
            <label style={{ display: 'block', marginBottom: 10 }}>
              <span style={LABEL}>JMeter 路径 / 目录 <span data-t06649="source-jmeterPath">{sourceBadge(view.source.explicit.jmeterPath)}</span></span>
              <input aria-label="JMeter 路径" value={draft.jmeterPath} onChange={(e) => setDraft({ ...draft, jmeterPath: e.target.value })}
                placeholder="留空按 PATH 探测；可填 jmeter.bat 或含 bin/jmeter 的目录" style={FIELD} />
            </label>
            <label style={{ display: 'block', marginBottom: 10 }}>
              <span style={LABEL}>JAVA_HOME <span data-t06649="source-javaHome">{sourceBadge(view.source.explicit.javaHome)}</span></span>
              <input aria-label="JAVA_HOME" value={draft.javaHome} onChange={(e) => setDraft({ ...draft, javaHome: e.target.value })}
                placeholder="留空按 PATH 探测；填 JDK/JRE 根目录" style={FIELD} />
            </label>
            <label style={{ display: 'block', marginBottom: 10 }}>
              <span style={LABEL}>默认执行模式 <span data-t06649="source-defaultMode">{sourceBadge(view.source.explicit.defaultMode)}</span></span>
              <select aria-label="默认执行模式" value={draft.defaultMode}
                onChange={(e) => setDraft({ ...draft, defaultMode: e.target.value as PerfEnvSettings['defaultMode'] })} style={FIELD}>
                <option value="auto">auto — 有 Java 用 JMeter，否则回放</option>
                <option value="jmeter">jmeter — 强制原生 JMeter</option>
                <option value="python_replay">python_replay — 强制 Python 回放</option>
              </select>
              <div style={{ marginTop: 3, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>当前生效：{modeLabel(draft.defaultMode)}</div>
            </label>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
              <label style={{ flex: '1 1 120px', minWidth: 0 }}>
                <span style={LABEL}>沙箱默认开关 <span data-t06649="source-sandboxEnabled">{sourceBadge(view.source.explicit.sandboxEnabled)}</span></span>
                <select aria-label="沙箱默认开关" value={draft.sandboxEnabled ? '1' : '0'}
                  onChange={(e) => setDraft({ ...draft, sandboxEnabled: e.target.value === '1' })} style={FIELD}>
                  <option value="1">开启（独立端口与工作目录）</option>
                  <option value="0">关闭（写场景需二次确认）</option>
                </select>
              </label>
              <label style={{ flex: '1 1 120px', minWidth: 0 }}>
                <span style={LABEL}>默认沙箱端口 <span data-t06649="source-sandboxPort">{sourceBadge(view.source.explicit.sandboxPort)}</span></span>
                <input aria-label="默认沙箱端口" type="number" min={1} max={65535} value={draft.sandboxPort}
                  onChange={(e) => setDraft({ ...draft, sandboxPort: Number(e.target.value) })} style={FIELD} />
              </label>
            </div>
            <label style={{ display: 'block', marginBottom: 10 }}>
              <span style={LABEL}>沙箱工作目录 <span data-t06649="source-sandboxCwd">{sourceBadge(view.source.explicit.sandboxCwd)}</span></span>
              <input aria-label="沙箱工作目录" value={draft.sandboxCwd} onChange={(e) => setDraft({ ...draft, sandboxCwd: e.target.value })} style={FIELD} />
            </label>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
              <label style={{ flex: '1 1 160px', minWidth: 0 }}>
                <span style={LABEL}>默认线程档 <span data-t06649="source-defaultProfile">{sourceBadge(view.source.explicit.defaultProfile)}</span></span>
                <input aria-label="默认线程档" value={draft.defaultProfile} onChange={(e) => setDraft({ ...draft, defaultProfile: e.target.value })}
                  placeholder="如 load50（留空用配置默认档）" style={FIELD} />
              </label>
              <label style={{ flex: '1 1 160px', minWidth: 0 }}>
                <span style={LABEL}>配置文件路径 <span data-t06649="source-configPath">{sourceBadge(view.source.explicit.configPath)}</span></span>
                <input aria-label="配置文件路径" value={draft.configPath} onChange={(e) => setDraft({ ...draft, configPath: e.target.value })}
                  placeholder="留空按项目 perf/config 探测" style={FIELD} />
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" onClick={() => void save()} disabled={busy === 'save'} style={{ ...BTN, borderColor: 'var(--accent)', background: 'var(--accent)', color: 'var(--on-solid)' }}>
                <Save size={13} aria-hidden="true" />{busy === 'save' ? '保存中…' : '保存'}
              </button>
              <button type="button" onClick={() => { if (!initialSettings) void loadSettings(projectId); void probe(projectId); }} disabled={busy !== ''} style={BTN}>
                <RefreshCw size={13} aria-hidden="true" />{busy === 'load' || busy === 'probe' ? '刷新中…' : '刷新探测'}
              </button>
              {notice && <span role="status" style={{ fontSize: 'var(--fs-xs)', color: 'var(--success, #15803d)' }}>{notice}</span>}
            </div>
          </Card>

          <Card title="配置默认值（只读）">
            <div data-t06649="config-summary" style={{ fontSize: 'var(--fs-xs)', lineHeight: 1.7, color: 'var(--text-secondary)' }}>
              <div>路径：<code>{summary?.path || config.path || '—'}</code></div>
              <div>来源：{configSourceLabel(config.source)}；{config.exists ? '文件存在' : '文件不存在，使用内置默认'}</div>
              {summary && summary.exists && <div>大小 {summary.bytes} B · sha {summary.sha256Prefix || '—'}</div>}
              <div>{view.readonlyConfig?.note || EMPTY_SETTINGS.readonlyConfig.note}；本页不提供编辑入口。</div>
            </div>
          </Card>
        </div>

        <div className="jmeter-settings-col" style={{ display: 'grid', gap: 12 }}>
          <Card title="右侧探测结果" extra={<span data-t06649="probe-busy" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{busy === 'probe' ? '探测中…' : env ? (env.ok ? '可用' : '需处理') : '未探测'}</span>}>
            {env ? (
              <div data-t06649="probe" style={{ display: 'grid', gap: 8 }}>
                <ProbeLine label="模式" ok={Boolean(env.mode)} value={env.mode === 'python_replay' ? '回放（非原生）' : env.mode === 'jmeter' ? '原生 JMeter' : '不可用'} hint={`设置：${modeLabel(env.modeSetting)}`} />
                <ProbeLine label="JMeter" ok={env.jmeter.available} value={env.jmeter.available ? `${env.jmeter.version || '—'} · ${env.jmeter.path}` : '未找到'} hint={env.jmeter.hint} />
                <ProbeLine label="Java" ok={env.java.available} value={env.java.available ? `${env.java.version || '—'} · ${env.java.path}` : '未找到'} hint={env.java.hint} />
                <ProbeLine label="Python" ok={env.python.available} value={env.python.available ? `${env.python.version || '—'} · ${env.python.path}` : '未找到'} hint={env.python.hint} />
                <ProbeLine label="脚本" ok={env.jmxCount > 0} value={`${env.jmxCount} 个 JMX`} />
                <ProbeLine label="沙箱" ok={env.sandbox.enabled} value={env.sandbox.enabled ? `端口 ${env.sandbox.port} · ${env.sandbox.cwd}` : '已关闭'} />
                <ProbeLine label="并发占用" ok={!env.busyBy} value={env.busyBy ? `${env.busyBy} 占用中` : '空闲'} />
                {env.reasons.length > 0 && (
                  <div role="alert" style={{ padding: '7px 9px', borderRadius: 8, background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e', fontSize: 'var(--fs-xs)', lineHeight: 1.6 }}>
                    {env.reasons.map((r) => <div key={r}>· {r}</div>)}
                  </div>
                )}
              </div>
            ) : <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>选择项目后自动探测 JMeter / Java / 沙箱与脚本。</div>}
          </Card>

          <Card title="边界说明">
            <div style={{ fontSize: 'var(--fs-xs)', lineHeight: 1.8, color: 'var(--text-secondary)' }}>
              <div>· 本页保存的路径、JAVA_HOME、模式与沙箱默认值落 `app_settings`，仅影响卡片未 override 的默认值。</div>
              <div>· 卡片的线程/时长/门禁 override 保存在浏览器 localStorage，保存设置不会覆盖当前会话。</div>
              <div>· `jmeter-config.yml` 内的线程档/门禁/缺陷码/端点组/百分位只读，本页绝不写回。</div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
