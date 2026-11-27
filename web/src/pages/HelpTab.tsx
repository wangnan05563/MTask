import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

/**
 * 设置页「帮助文档」Tab：集中展示功能说明、MCP 接口文档、配置 JSON 样例与快速上手。
 * 内容以结构化数据驱动渲染，字段与现有实现（mcp/server.ts、SettingsPage、settings.tsx）对齐，
 * 离线可读、便于维护。样式沿用全局 CSS 变量，自动适配主题与字号。
 *
 * T03715：按当前一级菜单（任务/模型/提示词/通用需求/项目管理/AI 工作台/队列/执行会话/设置）
 * 与设置页三分组重排；MCP 工具清单与 server.ts 注册的 51 个工具逐条对齐（新增工具需同步此处）。
 */

type Sub = 'features' | 'mcp' | 'skill' | 'config' | 'quickstart';
/** T06321 L-4：版本号来自构建注入；非 Vite 环境（单测/脚本）显示「开发构建」，不再硬编码历史版本。 */
const APP_VERSION = typeof __MTASK_VERSION__ === 'string' && __MTASK_VERSION__ ? __MTASK_VERSION__ : '开发构建';
const SUBS: { key: Sub; label: string }[] = [
  { key: 'features', label: '功能说明' },
  { key: 'mcp', label: 'MCP 接口' },
  { key: 'skill', label: '技能与 MCP 使用指南' },
  { key: 'config', label: '配置样例' },
  { key: 'quickstart', label: '快速上手' },
];

/** JSONC 复制时仅去除字符串外的 // 与 /* 注释，URL 中的 // 不受影响。 */
function stripJsonComments(src: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const next = src[i + 1];
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += c;
  }
  return out;
}

function CopyButton({ text, label, compact = false }: { readonly text: string; readonly label: string; readonly compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <button
      type="button"
      className="help-copy"
      data-help-copy
      data-copied={copied ? '1' : '0'}
      aria-label={copied ? `已复制：${label}` : label}
      title={label}
      onClick={(e) => { e.stopPropagation(); void onCopy(); }}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0,
        padding: compact ? 4 : '2px 8px', height: 26, borderRadius: 6,
        border: '1px solid var(--border-strong)', background: 'var(--card-bg)',
        color: copied ? 'var(--accent)' : 'var(--text-secondary)', cursor: 'pointer',
        fontSize: 'var(--fs-xs)', lineHeight: 1,
      }}
    >
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      {!compact && <span>{copied ? '已复制' : '复制'}</span>}
    </button>
  );
}

/** 代码块：横向可滚动、随主题配色，保持窄屏下不破坏排版；JSONC 复制时自动去注释 */
function Code({ title, lang, code }: { readonly title?: string; readonly lang?: string; readonly code: string }) {
  const copyText = lang?.startsWith('JSONC') ? stripJsonComments(code) : code;
  return (
    <div style={{ margin: '8px 0', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', background: 'var(--card-bg)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--surface)' }}>
        <div style={{ flex: 1, minWidth: 0, fontSize: 'var(--fs-m)', fontWeight: 600 }}>
          {title}{lang ? <span style={{ color: 'var(--text-muted)', fontWeight: 400, marginLeft: 8, whiteSpace: 'nowrap' }}>{lang}</span> : null}
        </div>
        <CopyButton text={copyText} label={`复制代码${title ? '：' + title : ''}`} />
      </div>
      <pre style={{ margin: 0, padding: 12, overflowX: 'auto', fontSize: 'var(--fs-m)', lineHeight: 1.6, color: 'var(--text)', background: 'transparent' }}><code>{code}</code></pre>
    </div>
  );
}

/** 字段/行数据表：列 = 项目 | 说明（可选字段列）；窄屏自动转为字段卡片，避免横向裁切 */
function FieldTable({ head, rows }: { readonly head: string[]; readonly rows: ReactNode[][] }) {
  return (
    <div className="help-table-wrap" style={{ overflowX: 'auto', margin: '8px 0' }}>
      <table className="help-table" style={{ borderCollapse: 'collapse', width: '100%', fontSize: 'var(--fs-m)', minWidth: 420 }}>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} style={{ textAlign: 'left', padding: '6px 10px', border: '1px solid var(--border)', background: 'var(--surface)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} data-label={head[j] ?? ''} style={{ padding: '6px 10px', border: '1px solid var(--border)', verticalAlign: 'top' }}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 帮助页局部样式：子页签换行、窄屏表格卡片化；不引入全局 CSS。 */
const HELP_CSS = `
.help-tabs { display:flex; flex-wrap:wrap; gap:4px; margin-bottom:12px; }
.help-copy:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
@media (max-width: 640px) {
  .help-table-wrap { overflow-x: visible !important; }
  .help-table { min-width:0 !important; width:100% !important; border-collapse:separate !important; border-spacing:0; }
  .help-table thead { display:none; }
  .help-table, .help-table tbody, .help-table tr, .help-table td { display:block; width:100%; }
  .help-table tr { border:1px solid var(--border); border-radius:8px; margin:0 0 8px; background:var(--card-bg); overflow:hidden; }
  .help-table td { border:0 !important; border-bottom:1px dashed var(--border) !important; padding:7px 9px !important; white-space:normal !important; overflow-wrap:anywhere; }
  .help-table td:last-child { border-bottom:0 !important; }
  .help-table td::before { content:attr(data-label); display:block; font-size:var(--fs-xs); color:var(--text-muted); margin-bottom:2px; font-weight:600; }
}`;

/** 功能模块：概述 + 步骤 + 注意事项 */
interface FeatureModule { name: string; overview: string; steps?: string[]; tips?: string[]; }
const FEATURES: FeatureModule[] = [
  {
    name: `十期更新日志（${APP_VERSION}）`,
    overview: '十期面向用户的变化：今日首页、可操作收件箱、任务与 Run 统一搜索、保存视图与模板、Run 追踪与人工审批、主题与无障碍、离线草稿、完整备份与恢复。',
    steps: [
      '首页默认进入「今日」：四格摘要 + 今日行动 / 等我处理 / AI 正在跑三组卡片，可按项目筛选；项目统计按需展开',
      '顶栏新增收件箱：open 数角标 + 未读小圆点；按待决策 / AI 失败 / 待验证 / 系统分类，可认领、忽略、转任务或打开源任务（Ctrl/Cmd+Shift+I 直达）',
      'Ctrl/Cmd+K 统一搜索任务与 Run：支持 type:task/run/all、status:/priority:/project:；零结果给建议，归档 / 历史资产 / 搁置另有命中时给三桶入口',
      '任务页可保存命名视图（列表/看板、筛选、排序、密度），支持共享/私有、复制、删除，刷新后按 URL 恢复；模板可一键实例化任务/项目并按实例撤销',
      '执行会话卡片「追踪」进入 Run 详情：步骤时间线、风险、耗时、成本与失败步骤；待审批卡可查看 diff 并批准/拒绝，决策写审计',
      '设置可选浅色/深色/跟随系统与主题预设、强调色；移动端随手记离线存草稿，恢复网络后自动同步',
    ],
    tips: [
      `版本号 ${APP_VERSION}；全量 AC（首屏/搜索/滚动/硬编码色/无障碍/去重/审计/主题）8/8 通过，证据见发布文档`,
      '表格列宽拖拽、日历视图与批量选择器已在十期交付；真实网关接入仍属后续范围，本手册不承诺已交付',
      '升级安装包前建议先在「设置 → 数据迁移」导出备份；覆盖安装会保留用户数据',
    ],
  },
  {
    name: '首页 · 今日与收件箱',
    overview: '打开应用先看「今天要做什么」；需要你决策、验证或处理的积压统一进收件箱，不再埋在任务列表里。',
    steps: [
      '今日页顶部四格：今天做 / 等我处理 / AI 正在跑 / 告警；下方三组卡片分别给行动项、待处理信号与运行会话',
      '点任务卡片直达任务抽屉；点 AI 卡片或告警切到执行会话；三组都空时显示「今天还没有需要你出手的事」',
      '收件箱页按分类与状态筛选：有源任务的可直接打开；系统条目跳 AI 控制台；无任务条目可「转任务」到指定项目',
      '行内「认领」是排他标记且保持 open，可「取消认领」，也能按「我认领的 / 全部已认领 / 未认领」筛选；认领 30 分钟无动作会自动释放；「忽略」置终态后可在「已忽略」里恢复；打开页面会清未读，但 open 角标只在事项真正解决后下降',
      '收件箱每 60 秒轮询，顶栏角标与列表通过 mtaskInboxChanged 事件即时刷新',
    ],
    tips: [
      '收件箱只收最近 90 天、非归档非搁置的失败/待裁决/待验证/停滞会话；源事件恢复后旧条目会自动收敛为 resolved',
      '未读只影响小圆点，open 数才是角标；同一事件按 event_key 去重，不会重复堆叠',
      '待决策条目请先在任务详情完成裁决，再回收件箱确认状态已收敛',
    ],
  },
  {
    name: '保存视图、模板与导入',
    overview: '把常用筛选保存成视图，把重复工作沉淀成模板，把外部数据带进来且不重复创建。',
    steps: [
      '任务页视图切换右侧「保存视图」：保存当前视图类型、关键词、分类、优先级、字段筛选、排序与密度；可选择项目共享或私有',
      '选中视图立即应用；「复制」自动避让重名，「删除」只删配置不动任务；刷新页面按 URL 参数恢复视图与筛选',
      '工具条「模板」：任务模板在选中项目内生成一条任务；项目模板生成新项目与任务清单；应用后可在实例记录中按实例撤销',
      '导入向导支持字段映射、预览（只读 dry-run）与失败回滚；去重键为「来源 + 外部 ID」，同批次/改名/并发重复均跳过',
      '无外部 ID 时回退按标题去重；导入失败整批回滚，不会留下半条数据',
    ],
    tips: [
      '任务模板不支持宏变量，模板 schema 即落库字段；项目模板最多 50 条任务，内置模板不可改删',
      '项目实例若已被继续编辑（新增任务），整体撤销会被拒绝，避免误删后续工作；任务实例撤销走归档而非物理删除',
      '保存视图名同项目内唯一（忽略大小写），配置上限 20KB；删除视图不影响任何任务',
    ],
  },
  {
    name: 'Run 追踪与人工审批',
    overview: '一次 AI 执行有唯一 Run，可追到每一步；高风险动作在继续前停下来，由人看清影响后批准或拒绝。',
    steps: [
      '执行会话卡片点「追踪」打开 Run 详情；头部显示状态、任务、项目、模型、Prompt 版本、耗时、Token、成本与审批状态',
      '步骤时间线按 seq 排列：失败步骤默认展开，其余点击展开输入/输出/风险；运行中的 Run 每 3 秒静默刷新且保留展开状态',
      '成本卡按步骤类型归因；旧会话无成本记录时显示「未记录成本」并给警告，不伪造 0 元',
      '审批卡出现「处理审批」时，弹窗展示风险等级、动作、请求者、影响范围、diff、执行预览与剩余时间；填备注后批准或拒绝',
      '决策成功写页脚提示并刷新 Run；批准后 Run 继续，拒绝则终止或回滚；审计事件可按 Run 查询',
    ],
    tips: [
      '审批超时按默认拒绝收口：Run 变 failed/approval_timeout，审批步骤失败，写 expired 审计；过期后不能再次批准',
      'Run 详情底部「从失败步骤重跑」当前明确禁用，属后续能力；「导出产物」可导出产物步骤 JSON',
      '风险等级 R0 只读 / R1 可逆写 / R2 覆盖删除批量 / R3 外发部署权限不可逆；项目策略默认 R2 ask、R3 block',
    ],
  },
  {
    name: '主题、无障碍与离线',
    overview: '主题与语义 Token 统一管理，浅色/深色/高对比均可读；移动端弱网或断网时先把内容存本地草稿。',
    steps: [
      '设置 → 通用选择浅色 / 深色 / 跟随系统，或一键应用主题预设（默认浅色、默认深色、海洋、北欧、日暮、玫瑰）并微调强调色',
      '主题切换只改语义 Token，页面不直接引用原始色阶；字号档位与界面语言即时生效',
      '移动端按视口自动加载（或 URL 加 ?m=1 强制）；随手记支持文本/语音/模板/图片，≤3 步建任务',
      '断网提交失败时自动存为本地草稿，顶栏显示「离线」与「待同步 N」；恢复网络后自动 flush，成功后角标即时归零',
      '无障碍：键盘 Tab 可达主导航与关键路径，焦点环 2px；关键 10 页 axe WCAG 2 A/AA 无 serious/critical',
    ],
    tips: [
      '草稿只存本机，换设备或清浏览器数据会丢失；重要内容恢复网络后确认「待同步」已清零',
      '高对比主题当前可由测试侧验证，设置页尚未暴露为可选档位；浅色/深色/跟随系统已对用户开放',
      '主题切换不得闪白；原生壳标题栏/托盘/系统强调色使用同一语义 Token',
    ],
  },
  {
    name: '任务',
    overview: '按项目组织待办的处理中枢：待办/已完成/搁置三态分页、列表与看板双视图、多选批量、详情抽屉，以及「处理 → 回传 → 审核 → 归档」的 AI 状态闭环。',
    steps: [
      '左侧选择项目（支持排序/置顶/重命名/绑定工作空间），右侧按「待办 / 已完成 / 搁置」切换',
      '新建任务：标题必填，可填描述/优先级/分类/自定义字段；支持粘贴截图（单图建议 ≤8MB）',
      '列表与看板随时切换；点列头排序，按下拉筛选分类/优先级/自定义字段，分页触底续载',
      '多选模式勾选后批量操作：完成/重开、优先级、分类、字体颜色、归档、标记验证',
      '展开行或打开详情抽屉：描述、处理结果、AI 摘要、时间线、关联计划、Git、阻塞关系、自定义字段八个标签',
      '已完成任务可「标记验证失败」：弹窗填写原因并附截图，提交后自动回退待办',
      '「AI 美化」重排正文并保留全部语义；「AI 简化」依据正文高度总结为 ≤40 字简洁标题（无正文时置灰）',
    ],
    tips: [
      '任务编号前的 AI 状态由接口显式驱动：running=转圈、unread=待查看圆点、failed=红色警示；读取详情不会自动置为运行中',
      '只有 done+verified 才算验证通过；标记验证失败会清空验证结果并回退待办',
      '非归档任务不可删除，需先归档；归档任务可在「设置 → 归档」还原或彻底删除',
      '详情抽屉「结果历史」保留处理结果的逐版 diff，可回滚到任一历史版本',
      '同一项目内可建子任务（父任务层级），子任务状态与进度在抽屉底部汇总',
    ],
  },
  {
    name: '任务的 AI 辅助与 Git 关联',
    overview: '任务行内的智能能力：分类/优先级建议、工作空间检索与只读问答、Git 提交徽标，以及「未回写」补录闭环。',
    steps: [
      '「AI 分类建议」给出分类 + 优先级 + 一句理由，采纳后才落库；建议入口显隐与采纳率在「设置 → 通用」',
      '项目绑定工作空间后可用「工作空间检索」全文找代码；「工作空间问答」只读作答，引用可跳转源码',
      'Git 徽标显示关联提交简写（多个提交显示最新一条 +N）；未回写的已完成任务显示「未回写」',
      '已完成 tab 顶部「未回写」提示条：可一键复制回写指令，或打开 Git 树弹窗手动关联',
      '「AI 智能关联」让 AI 比对已完成未回写任务与仓库近期提交，给出候选后逐条勾选确认（不自动落库）',
      '任务工具条「Git」开关可整列隐藏徽标，切换页面后保持',
    ],
    tips: [
      '徽标点开：能识别 GitHub/GitLab/Gitee/自建 GitLab 时打开提交页，否则打开详情抽屉的 Git 页',
      'Git 环境不可用（未绑定工作空间 / 非 Git 仓库 / 未装 git / 无 origin）时徽标显示「不可用」，悬浮给出具体原因',
      '「未回写」只统计当前页已加载的已完成任务；任务归档后可能被物理删除，补录窗口有限',
      '只读问答不会 checkout 或改动工作区；未绑定工作空间时入口置灰并说明原因',
    ],
  },
  {
    name: '模型',
    overview: '管理 AI 厂商连接配置：地址、密钥（加密落库、界面脱敏）、模型、用途与默认项；支持连通性测试、模型拉取与用量统计。',
    steps: [
      '「新增配置」选择类型并填写 endpoint / API Key / 模型；编辑时密钥留空即保留原值',
      '操作列「测试连接」校验连通性；「拉取模型」获取该服务可用模型列表',
      '「复制模型」一键复制模型名；「归档」软删除该配置（列表不再显示、记录仍保留）',
      '设为「默认整理」或「默认开发」后，各 AI 功能默认使用该配置',
      '页面下方「用量」面板按模型统计调用次数、Token 与耗时',
    ],
    tips: [
      '支持类型：openai-compatible / claude / ollama / workbuddy / codebuddy-gateway（T05747 CodeBuddy 本地网关直推）',
      '密钥仅加密存储，界面只显示脱敏值；查看原文需二次确认',
      '配置不可用（额度/鉴权失败）时相关 AI 入口可见但禁用，并给出原因与修复动作，不会静默回退',
    ],
  },
  {
    name: '提示词',
    overview: '按分类维护可复用提示词，支持排序检索、复制、复制到待办与智能分类。',
    steps: [
      '「新建分类」组织分组，并维护条目（新建 / 编辑 / 归档）',
      '「复制」到剪贴板；「复制到待办任务」在指定项目生成一条待办',
      '任务页标题分类下拉可启用智能分类；任务页「提示词优化」可对提示词发起优化，运行态切页保持',
    ],
    tips: ['删除分类时其下条目不删除，自动回到未分类', '归档条目数据保留，列表不再显示'],
  },
  {
    name: '通用需求',
    overview: '沉淀「优秀实现 / 解决方案」类通用需求，按分类维护；可一键转待办，也可作为项目计划草稿的来源。',
    steps: [
      '新建分类与条目（新建 / 编辑 / 删除 / 复制）',
      '条目「复制到待办任务」落到指定项目',
      'AI 控制台「提炼通用需求」可批量把任务洞察存为需求条目',
    ],
    tips: [
      '条目带内容指纹（sha256 前 24 位），重复提炼/转存会提示已存在',
      '通用需求转计划草稿时带「[需求]」前缀并自动查重',
      '零散需求走这里，整份 PRD 走「AI 工作台 → 从 PRD 导入项目计划」',
    ],
  },
  {
    name: '项目管理 · 计划与时间线',
    overview: '串行瀑布时间线：计划任务按工作日自动顺排（跳过周末与节假日），支持列表/甘特/时间轴视图、依赖与里程碑、三点估算与 Excel 导入导出。',
    steps: [
      '选择项目后新建计划任务并填工期；首条带开始日期作锚点，其余按工作日自动顺排',
      '视图切换：计划列表 / 甘特 / 纵向时间轴；点列头展开过滤控件',
      '多选批量：改状态、挂接待办、归档、AI 评估、补算复杂度',
      '维护节假日（手动或联网导入法定节假日），时间线随之整表重排',
      '依赖成对维护：serial（串行，顺延后续排期）/ parallel（并行）；里程碑可由子任务包络自动重算起止与工期',
      '「估算视图」录入三点估算（乐观/最可能/悲观），查看 P50/P84 区间并导出 Excel / PDF',
      'Excel 模板导入导出；「分享」下载只读快照图片',
    ],
    tips: [
      '列过滤只隐藏不匹配行，序号与里程碑区间仍按全量计算',
      '计划状态变更会同步关联待办（linked_task_id）；待办完成会回写计划状态与进度',
      '任务层级仅两级（parent_id），不支持三级链',
      'AI 复杂度评级 1~5，≥4 标红并建议拆分',
      '里程碑达成预测依据剩余工作日与子项进度给出结论',
    ],
  },
  {
    name: '项目管理 · 需求与质量视图',
    overview: '项目级的四类结构与视图：PRD 管理、需求跟踪矩阵、测试用例、迭代燃尽，以及项目洞察与 Webhook。',
    steps: [
      '「PRD 管理」查看文档生命周期与待确认问题；T06417 起可上传/预览 HTML Demo，并显示「Demo 已导入/未导入」状态',
      '「需求跟踪矩阵」每条需求挂接计划与待办，一眼看覆盖与进度，可手工新建/关联/调整',
      '「测试用例」按需求维护用例与步骤并显示覆盖率；AI 可从 PRD 生成用例草稿',
      '「迭代与燃尽」按迭代查看剩余工作量与燃尽曲线',
      '「项目洞察」四张图呈现进度、风险与分布；「Webhook」维护订阅与投递日志',
    ],
    tips: [
      '需求状态由关联计划与待办完成度自动派生（done / doing / todo），不需要手工追状态',
      '测试用例与需求挂接后计入覆盖率，孤立用例可单独筛选',
      'PRD 原文可在任务/计划/需求侧反查，作为 AI 处理上下文',
      'HTML Demo 是视觉/交互参考，不参与 PRD 正文解析；文件落数据目录 prd-demos/，预览使用沙箱 iframe',
    ],
  },
  {
    name: 'AI 工作台 · 能力卡片',
    overview: '11 张能力卡集中入口：报表、PRD、计划、测试用例、PPT、讲稿与质量扫描；顶部范围选择器决定项目范围。',
    steps: [
      '「AI 项目计划导入」：上传 Excel / 需求文档，AI 解析为计划草稿，确认后批量入库',
      '「离线报表 / AI 报表」：本地聚合或 AI 撰写洞察，按模板合成 Excel/Word/PDF/PPT（周报/月报）',
      '「原始需求生成 PRD」：上传原始需求，结合项目源码上下文生成 PRD 与待确认问题',
      '「从 PRD 导入项目计划」：AI 拆分 WBS + 逐条提取需求，生成计划与需求跟踪矩阵（可选同步待办）；支持 .docx/.md/.txt/.xlsx/.csv/.pdf/.html/.htm（HTML 可直接用 Confluence 导出页或浏览器另存页）；可同时选择「添加 HTML Demo」（.html/.htm，≤8MB），Demo 挂主 PRD 并写入每个派生待办，供视觉/交互参考；未被任何计划关联的需求会由系统自动补一条「REQ-xxx … 实现/验证」任务（可改标题或取消勾选），解析失败的分片可在面板查看原文并单独补解析',
      '「从 PRD 生成测试用例」：拆分需求 + 分块生成 + 覆盖校验，草稿确认后入库（同一 PRD 重跑幂等）',
      '「启动会 PPT / 阶段总结 PPT」：按项目资料或汇报周期装配原生可编辑 .pptx',
      '「代码评审讲稿」：采集增量 diff，左 diff 右讲稿，锚点可定位',
      '「Git 增量资产提取」：按任务导出源文件 zip / Excel 清单 / Markdown 清单（只读，不耗 AI 额度）',
      '「Sonar 质量扫描」：对关联提交快照扫描，七阶段进度、按严重度分组、高危问题自动回写待办（不耗 AI 额度）',
    ],
    tips: [
      '卡片角标显示运行状态与耗时；执行输出统一在右侧 AI 控制台滚动显示',
      '需要 AI 的卡片在模型不可用时显示禁用与原因（不静默失败）',
      '多项目范围：报表与阶段总结支持合并多项目；启动会 PPT 与导入类以面板内目标项目为准',
      'Git 提取单次上限 2000 文件 / 50MB，同时最多 2 个导出；Sonar 并发默认 1（可调 2），超限不排队',
    ],
  },
  {
    name: 'AI 工作台 · 控制台与用量',
    overview: '右侧 AI 控制台承载所有 AI 任务的执行输出：分析结果 tab 并存、多模型对比、统一用量统计。',
    steps: [
      '选择分析内容（周期要点 / 风险与阻塞 / 改进建议 / 经验教训 / 提炼通用需求 / 自定义）→ 开始分析，结果以 tab 并存',
      '「对比模式」勾选多个模型并行执行同一分析，结果 tab 并列对比',
      '「收起文档区」全屏看控制台日志，「展开文档区」恢复面板',
      '「用量」面板按模型与卡片统计调用量、Token 与耗时',
    ],
    tips: [
      'AI 任务互不阻塞，可随时切换 tab 查看',
      'AI 生成严格基于聚合的真实数据，不虚构；生成的报表文件读取即删除，不在服务端留存',
    ],
  },
  {
    name: '队列',
    overview: '把「任务 + AI 工具」按序组队执行；并行任务池限制同时运行数量，结果需人工采纳才算闭环。',
    steps: [
      '新建今日队列并打开，「加入队列」选择任务与工具',
      '点击发送：同步工具即时返回，异步工具受理后由后台轮询收口',
      '展开行审阅 request/response，可「采纳」或「复制」',
      '回执出现「质量待核」时，采纳前会列出「自述无实时数据 / 占位内容 / 任务要求来源但无链接」等提示，确认后才写入',
      '已采纳的回执可「撤回」：恢复采纳前的处理结果与任务状态；采纳后手改过结果则拒绝自动覆盖',
      '并行任务池显示运行中/排队/上限，可调整上限；单任务可暂停（移出分发池，任务转搁置）',
      '「重试失败」把失败/超时任务重置为待发送',
    ],
    tips: [
      '提交前会固化任务上下文快照，避免任务被改导致回执错位',
      '队列成功只产出回执：任务保持待办并把 AI 状态标为「未读」，采纳后才写入「处理结果」并置完成（默认不再自动完成）',
      '采纳把回执写入任务「处理结果」、置任务完成并把 AI 状态标为已读；异步任务超时按工具 timeoutMs 判定',
      '移动端队列同样可采纳/撤回；增删改排仍在桌面端',
      '删除队列 / 移除任务前有二次确认',
    ],
  },
  {
    name: '执行会话',
    overview: '外部 AI 平台（WorkBuddy / Trae / 中继）执行任务期间的会话观测面板：存活/停滞/已完成三态、阶段、进度、心跳与关联任务。',
    steps: [
      '打开「执行会话」查看顶部三态统计',
      '每条会话展示平台、阶段、进度、最近心跳与关联任务',
      '点右上「刷新」立即拉取；页面每 15 秒自动轮询',
    ],
    tips: [
      '关联任务旁有项目标签：多项目并行时直接看归属，超长项目名悬停看全名，无归属显示「未分配」',
      '停滞口径：最近心跳超过 supervisor.sessionStaleMs（默认 10 分钟）',
      '数据来自外部平台调用 mtask_report_progress 的上报（建议 30~60 秒一次）',
      '面板只读，不提供任何会触发外部平台动作的入口',
      '监督器（Supervisor）可判定就绪任务并分配平台，状态与审计在「设置 → 监督与审计」',
    ],
  },
  {
    name: '设置 · 通用与仪表盘',
    overview: '应用级偏好与统计：主题/主题预设/强调色/字体/字号/界面语言/任务通知/关闭窗口行为/AI 建议开关，以及仪表盘四指标。',
    steps: [
      '「通用」选择主题（浅色/深色/跟随系统）或主题预设，调整强调色、字体字号与界面语言',
      '桌面端可开启「任务通知」：AI 处理完成/失败弹系统通知，点击通知可定位到任务',
      '桌面端可设「关闭窗口行为」：最小化到托盘（应用继续运行，正在跑的 AI 任务不打断，点托盘图标即唤回窗口）或直接关闭；未记住时点关闭按钮会弹窗询问，勾选「记住此选择，下次不再提示」后按所选行为直接执行',
      '「任务分类建议」提供总开关与采纳率（分母为已展示数）',
      '「仪表盘」查看周吞吐、AI 成功率、AI 平均耗时、验证通过率与吞吐趋势，可切换 7/30/90 天与项目',
    ],
    tips: [
      '偏好即时生效并写入 settings.prefs，刷新/重开应用后保持',
      '界面语言为渐进式接入，未覆盖的页面仍显示中文',
    ],
  },
  {
    name: '设置 · 数据管理',
    overview: '仪表盘、任务分类、自定义字段、循环任务、历史版本、归档、记忆管理、数据迁移与数据库维护九个数据页签。',
    steps: [
      '「任务分类」新增/编辑/删除分类；删除后其下任务回到未分类（任务保留）',
      '「自定义字段」按项目定义文本/数字/日期/单选字段与选项；被任务引用的选项禁止硬删',
      '「循环任务」按频率或 cron 表达式定时生成任务副本（标题自动带日期后缀）',
      '「历史版本（历史资产）」把项目整体沉淀为快照，可恢复或归档删除',
      '「归档」批量还原或彻底删除已归档的任务与计划（支持搜索、分类/项目筛选与分页）',
      '「记忆管理」按产品标签查看长期记忆，支持列表/图谱、待确认队列、覆盖度与召回评估',
      '「数据迁移」导出单个 JSON 备份，导入可选合并/保留/覆盖三种策略',
      '「数据库维护」对任意业务表在线增删改查、批量删除、CSV/JSON 导入导出并查看表结构',
    ],
    tips: [
      '循环任务由服务端在启动时与每小时 tick 检查到期生成',
      '历史版本沉淀后项目名被占用：新建同名项目会被拒绝；沉淀不删除任何数据',
      '覆盖导入会清空并替换全部数据，不可恢复；导入在单事务内完成，失败自动回滚',
      '数据库维护的危险操作需输入确认码 CONFIRM_DELETE，表名/列名经白名单校验',
      '任务图片随任务级联归档/删除；归档是软删除区，历史版本是项目级组织过程资产',
    ],
  },
  {
    name: '设置 · 记忆管理',
    overview: '产品维度的 AI 长期记忆：同一产品下的多期项目共享记忆池，跨产品严格隔离；列表编辑、图谱关系、待确认与健康度治理。',
    steps: [
      '按产品标签切换记忆池；同一产品下可切换「列表」编辑与「图谱」查看关系',
      '按类型（偏好/反馈/项目事实/外部参考）、分层、权威筛选；支持新增、编辑、删除与查看来源任务',
      '「待确认」队列收纳疑似个人敏感内容，确认后才入库，驳回则丢弃',
      '记忆摘要 / 召回覆盖评估 / 零访问建议为只读治理视图；评审看板与变更审计可追溯',
      '项目级「自动抽取」开关控制该项目是否自动沉淀记忆',
    ],
    tips: [
      '记忆按产品隔离：未绑定产品标签的项目返回空集提示，不会串到其它产品',
      '疑似身份证/手机号/银行卡/住址内容不会自动入库，先转待确认队列',
      '删除为物理删除，跨产品操作会被服务端拒绝；日常淘汰优先使用失效/到期而非删除',
    ],
  },
  {
    name: '设置 · API 令牌与 SonarQube',
    overview: '外部脚本凭据与 SonarQube 质量扫描的环境配置。',
    steps: [
      '「API 令牌」新建命名凭据并选择只读或读写范围；明文仅在创建时展示一次，可停用或撤销',
      '「SonarQube」填写服务器地址、认证 Token（加密、脱敏、查看需二次确认并留审计）、扫描器路径与各项目 projectKey',
      '「连接测试」可分别校验服务器状态 / 扫描器版本 / 项目键可达性，支持用未保存的草稿值直接测试',
      '扫描并发上限 1~2（默认 1），超出不排队',
    ],
    tips: [
      '只读凭据仅放行 GET（写操作返回 403），适合看板/统计类脚本',
      'Sonar Token 权限给「执行分析 + 浏览」即可，不需要项目管理员',
      '扫描基于提交快照，不 checkout、不改动工作树；Java 环境为只读探测展示',
    ],
  },
  {
    name: '设置 · 运维与诊断',
    overview: '监督与审计、内网穿透与日志三个排障页签。',
    steps: [
      '「监督与审计」查看监督器状态（熔断开关 / tick 周期 / token 预算 / 活跃与停滞会话）、最近决策与审计记录，可调整中继与运行参数',
      '「内网穿透」配置 provider 与访问令牌，启动后获得公网 URL',
      '「日志」按级别与来源筛选、暂停/继续、清空，并可调整轮询间隔',
    ],
    tips: [
      '已配置访问令牌时所有 /api 数据接口需携带 X-Access-Token',
      '打包版使用端口 39877，开发版 39876',
      '监督器熔断关闭时不产生就绪任务，拉取接口返回空',
    ],
  },
  {
    name: '设置 · 关于与版本更新',
    overview: '应用信息与在线更新。',
    steps: [
      '「关于」查看版本、描述与许可信息',
      '「检查更新」拉取最新 Release 并与当前版本比较',
      '桌面端可一键下载并静默安装；下载中断会自动续传，菜单入口的下载进度以全局提示条展示',
    ],
    tips: ['升级前建议先在「数据迁移」导出备份', '更新失败时先确认安装包打包时间是否早于修复提交'],
  },
  {
    name: '命令面板（Ctrl+K / Shift+F）',
    overview: '全局命令面板：一次请求统一搜索任务与 Run，并直达全部主菜单与设置页签；空查询优先页面/项目/提示词直达。',
    steps: [
      '按 Ctrl/Cmd+K 或 Shift+F 打开（Esc 关闭）；Ctrl/Cmd+F 只聚焦当前页搜索框，不再打开面板',
      '输入关键字：任务按标题/编号/正文/处理结果/AI 摘要匹配，Run 按会话 ID/平台/阶段/关联任务匹配；精确标题或编号 > 前缀 > 包含 > 最近更新排序',
      '支持 type:task/run/all、status:/priority:/project: 语法；非法语法降级全文并给出原因；输入 180ms 防抖，迟到响应自动丢弃',
      '↑↓ 选择、Enter 执行（跳转页面并自动定位）、Esc 关闭；任务/项目直达，Run 定位执行会话或关联任务',
    ],
    tips: [
      '零结果给 4 条建议；任务命中为 0 但归档 / 历史资产 / 搁置中有命中时，显示三桶入口并可一键跳转',
      '面板只搜当前可见任务与近期执行会话；@me 因当前无负责人字段不生效，会明示原因',
      'Shift+F 在输入框内不触发（那里是正文）；输入法组合中同样不接管',
    ],
  },
  {
    name: '移动端（随手记）',
    overview: '移动 Web 适配：底部 5 Tab（任务 / 随手记 / 队列 / 提示词 / 更多）。随手记支持文本/语音/模板/图片，离线存本地草稿，重连自动同步。',
    steps: [
      '移动端按视口与触摸判定自动加载移动布局（或 URL 加 ?m=1 强制）',
      '「随手记」≤3 步建任务，支持语音与图片附件',
      '离线创建的任务存为草稿，恢复网络后自动 flush',
    ],
    tips: [
      '只读模块（队列/配置/归档）编辑引导回桌面端',
      '访问令牌缺失时弹出令牌输入框（/health 为探活豁免路径，不作为鉴权判据）',
    ],
  },
];

/** MCP 工具：与 server/src/mcp/server.ts 注册的 51 个工具对齐（参数前 * 为必填） */
interface McpTool { name: string; title: string; desc: string; params: string; }
interface McpGroup { group: string; tools: McpTool[]; }
const MCP_GROUPS: McpGroup[] = [
  {
    group: '任务管理（10）',
    tools: [
      { name: 'mtask_list_projects', title: '列出项目', desc: '返回全部项目', params: '—' },
      { name: 'mtask_create_task', title: '创建任务', desc: '建任务；默认同项目同标题查重，命中返回 reused=true', params: '*title；projectId / projectName / parentId / priority / status / categoryId / dedupe / derivedFrom' },
      { name: 'mtask_update_task', title: '更新任务', desc: '按 id 更新字段，未提供的保持不变', params: 'id / taskNo；title / description / priority / status / verified / pinned / categoryId' },
      { name: 'mtask_list_tasks', title: '列出任务', desc: '按项目/状态/归档态列任务；默认只返回待处理或未验证', params: 'projectId / projectName / status / scope / archived' },
      { name: 'mtask_get_task', title: '查询任务', desc: '返回详情与截图元信息；读取不会自动置为运行中', params: 'id / taskNo；markRunning（显式声明本次读取即开始处理）' },
      { name: 'mtask_get_task_images', title: '读取任务截图', desc: '返回全部截图 dataURL（含验证失败反馈截图）', params: 'id / taskNo；includeData（默认 true）' },
      { name: 'mtask_update_task_result', title: '同步处理结果', desc: '把结论写入任务「处理结果」字段', params: 'id / taskNo；*result' },
      { name: 'mtask_summarize_task', title: '生成总结摘要', desc: '聚合任务全量信息生成 AI 摘要', params: 'id / taskNo；toolId（缺省用默认整理工具）' },
      { name: 'mtask_move_tasks', title: '批量移动项目', desc: '把一组任务移动到目标项目', params: '*taskIds；*projectId' },
      { name: 'mtask_set_tasks_archived', title: '归档 / 还原', desc: '批量归档或还原任务', params: '*taskIds；*archived' },
    ],
  },
  {
    group: '项目计划（4）',
    tools: [
      { name: 'mtask_list_plans', title: '列出项目计划', desc: '返回时间线计划（含依赖、需求锚点、复杂度）；条目多时用 brief', params: 'projectId / projectName / kind / brief / includeArchived' },
      { name: 'mtask_create_plans', title: '批量建计划', desc: 'WBS 拆行批量建计划，首条 startDate 作锚点，其余按工作日顺排', params: '*items；projectId / projectName / requirements / createTasks' },
      { name: 'mtask_update_plan', title: '更新计划条目', desc: '改日期/工期/进度/状态/负责人/类型/依赖；依赖变更会联动后续排期', params: 'id / planId / title / newTitle / startDate / durationDays / progress / status / assignee / kind / deps' },
      { name: 'mtask_delete_plan', title: '删除计划条目', desc: '归档（软删）并从时间线衔接重排，可在归档区恢复', params: 'id / title' },
    ],
  },
  {
    group: '需求与 PRD（8）',
    tools: [
      { name: 'mtask_import_prd', title: '从 PRD 导入计划', desc: '提取文本 → AI 拆 WBS + 逐条提取需求 → 建需求矩阵与计划（可选建待办）；可随导入附带 HTML Demo', params: '*toolId；*filename；*fileBase64；projectId / createTasks / onDuplicatePlan / dryRun / demoFilename / demoBase64' },
      { name: 'mtask_list_matrix', title: '查询需求矩阵', desc: '返回需求及其关联计划/待办的覆盖与进度', params: 'projectId / projectName' },
      { name: 'mtask_update_matrix', title: '维护需求矩阵', desc: '新建/改/删需求或调整关联', params: '*action（create/update/delete/link）；projectId / reqId / reqNo / title / linked' },
      { name: 'mtask_list_testcases', title: '查询测试用例', desc: '返回用例、步骤与覆盖度摘要，可按需求/关键词/结果筛选', params: 'projectId / projectName；reqId / q / module / priority / type / status / orphanOnly / limit / offset' },
      { name: 'mtask_update_testcases', title: '维护测试用例', desc: '新建/改/删/批量改用例', params: '*action；caseId / caseIds / reqId / title / steps / patch' },
      { name: 'mtask_get_prd', title: '查询 PRD 原文', desc: '按任务/计划/需求/项目反查关联 PRD 的完整 Markdown；每篇文档附带 HTML Demo 元信息', params: 'taskId / taskNo / planId / reqId / prdId / projectId / projectName' },
      { name: 'mtask_get_prd_demo', title: '读取 PRD HTML Demo', desc: '按 PRD/任务/计划/需求定位 Demo，返回文件名、预览 URL、本地路径与 HTML 正文（默认最多 12 万字符）', params: 'prdId / taskId / taskNo / planId / reqId / includeContent / maxChars' },
      { name: 'mtask_update_prd', title: '反向更新 PRD', desc: '用修订后的完整 Markdown 全量覆盖指定 PRD', params: '*prdId；*contentMd' },
    ],
  },
  {
    group: '裁决（3）',
    tools: [
      { name: 'mtask_get_ruling_options', title: '获取裁决选项', desc: '返回该单可选的裁决项（服务端单源）', params: 'id / taskNo' },
      { name: 'mtask_mark_ruling', title: '标记待裁决', desc: '给派生单或请求裁决的单打「待裁决」标记', params: 'id / taskNo' },
      { name: 'mtask_submit_ruling', title: '提交裁决', desc: '提交裁决结果并追加到任务详情末尾', params: 'id / taskNo；*result' },
    ],
  },
  {
    group: 'Git 与状态（2）',
    tools: [
      { name: 'mtask_link_git_commit', title: '回写 Git 提交', desc: '提交代码后回写 commit ID（任务↔提交关联主通道）', params: 'taskNo / id；*commits（单个或数组）' },
      { name: 'mtask_write_task_status', title: '回写 AI 状态', desc: '显式设置 running / failed / unread（「未读待查看」）', params: 'taskNo / id；*state' },
    ],
  },
  {
    group: '执行会话与监督（4）',
    tools: [
      { name: 'mtask_report_progress', title: '上报执行进度', desc: '外部平台周期上报会话与进度并刷新心跳（建议 30~60s）', params: '*platform；*session_id；*task_id；pct / phase / note / done / failed' },
      { name: 'mtask_list_ready_tasks', title: '拉取就绪任务', desc: '返回未认领、无未完成前置依赖且平台匹配的待办', params: 'platform / limit' },
      { name: 'mtask_claim_task', title: '原子认领任务', desc: '校验未被认领后原子置 running 并绑定会话', params: '*task_id；*platform；*session_id' },
      { name: 'mtask_supervisor_status', title: '查询监督状态', desc: '返回熔断开关、tick、预算、会话与最近决策（只读）', params: '—' },
    ],
  },
  {
    group: '提示词（6）',
    tools: [
      { name: 'mtask_list_prompt_categories', title: '列出提示词分类', desc: '返回分类及各分类条目数', params: '—' },
      { name: 'mtask_create_prompt_category', title: '创建提示词分类', desc: '新建提示词分类', params: '*name；description' },
      { name: 'mtask_list_prompts', title: '列出提示词', desc: '按分类或关键词列条目', params: 'categoryId / keyword' },
      { name: 'mtask_create_prompt', title: '创建提示词', desc: '在指定分类下建条目', params: '*categoryId；*title；content' },
      { name: 'mtask_update_prompt', title: '更新提示词', desc: '更新标题/内容/分类/置顶', params: '*id；title / content / categoryId / pinned' },
      { name: 'mtask_delete_prompt', title: '删除提示词', desc: '按 id 删除（不可恢复）', params: '*id' },
    ],
  },
  {
    group: '报表（3）',
    tools: [
      { name: 'mtask_gather_report_data', title: '聚合周期数据', desc: '聚合 day/week/month 真实任务数据（只读）', params: '*period（day/week/month）；projectId / projectIds' },
      { name: 'mtask_generate_report', title: '生成周期报表', desc: '按周期与格式生成报表文件（base64）', params: '*period；*format（xlsx/docx/pdf/pptx）；projectId / projectIds / templateId' },
      { name: 'mtask_ai_generate_report', title: 'AI 生成报表', desc: 'AI 撰写洞察并合成文件，返回洞察正文与文件', params: '*period；*format；*toolId；projectId / projectIds' },
    ],
  },
  {
    group: '数据迁移（2）',
    tools: [
      { name: 'mtask_export_data', title: '导出全量数据', desc: '导出全部业务数据为 bundle JSON', params: '—' },
      { name: 'mtask_import_data', title: '导入全量数据', desc: '导入 export 产物；单事务，失败回滚', params: '*data；*mode（overwrite/keep/merge）' },
    ],
  },
  {
    group: '记忆与产品标签（7）',
    tools: [
      { name: 'mtask_save_memory', title: '保存记忆', desc: '写入产品维度长期记忆；疑似个人敏感内容转待确认队列并返回 queued=true', params: 'productKey / projectId / projectName；*type；*title；*content；tags / sourceKind / sourceTaskId / memoryKind / scope / authority / expiredAt' },
      { name: 'mtask_query_memories', title: '召回记忆', desc: '按产品作用域召回，按类型/溯源/访问衰减排序；context=true 返回可注入提示词的参考块', params: 'productKey / projectId / projectName；type / memoryKind / scope / authority / query / taskNo / tag / limit / maxPerTask / ephemeral / context' },
      { name: 'mtask_list_memories', title: '列出记忆（管理）', desc: '分页列出一个产品的全部记忆（含失效行与访问计数），按更新时间倒序', params: 'productKey / projectId / projectName；type / memoryKind / scope / authority / query / taskNo / includeInvalidated / limit / offset' },
      { name: 'mtask_update_memory', title: '编辑记忆', desc: '按 id 修改 type/title/content/tags；跨产品修改会被拒绝，溯源字段不可改', params: 'productKey / projectId / projectName；*id；type / title / content / tags / memoryKind / authority' },
      { name: 'mtask_delete_memory', title: '删除记忆', desc: '物理删除一条记忆（仅管理页/显式调用）；跨产品删除会被拒绝', params: 'productKey / projectId / projectName；*id' },
      { name: 'mtask_list_pending_memories', title: '列出待确认记忆', desc: '返回疑似个人敏感、尚未入库的待确认候选；本工具只读', params: 'productKey / projectId / projectName；limit' },
      { name: 'mtask_list_product_tags', title: '列出产品标签', desc: '返回全部产品标签及其项目数/有效记忆数', params: '—' },
    ],
  },
  {
    group: '估算（3）',
    tools: [
      { name: 'mtask_get_estimates', title: '读取估算汇总', desc: '返回三点加权 E 人天、人月、阶段构成与 P50/P84 区间', params: 'projectId / projectName；full / includeArchived' },
      { name: 'mtask_update_estimates', title: '回写三点估算', desc: '按 planId 或 taskNo 回写乐观/最可能/悲观（校验 O≤M≤P）', params: 'planId / taskNo；*optimistic；*likely；*pessimistic；phase / source / note' },
      { name: 'mtask_export_estimate_workload', title: '导出工作量评估', desc: '生成《项目工作量评估》Excel/PDF 交付件', params: 'projectId / projectName；*format；audience / scope / phases' },
    ],
  },
];

const humanStr = (s: string) => s.replaceAll('**', '');

function FeaturesScreen({ query, onClear }: { readonly query: string; readonly onClear: () => void }) {
  const q = query.trim().toLowerCase();
  const list = useMemo(() => (q
    ? FEATURES.filter((f) => [f.name, f.overview, ...(f.steps ?? []), ...(f.tips ?? [])].join(' ').toLowerCase().includes(q))
    : FEATURES), [q]);
  return (
    <div style={{ maxWidth: 760 }}>
      {q && (
        <div data-help-result style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 'var(--fs-s)', color: 'var(--text-secondary)', marginBottom: 8 }}>
          <span>匹配 {list.length} / {FEATURES.length} 个模块</span>
          <button type="button" onClick={onClear} style={{ padding: '2px 8px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)', cursor: 'pointer', fontSize: 'var(--fs-xs)' }}>清空搜索</button>
        </div>
      )}
      {list.map((f) => (
        <div key={f.name} data-help-feature style={{ marginBottom: 16, padding: 14, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--card-bg)' }}>
          <div style={{ fontSize: 'var(--fs-l)', fontWeight: 600, marginBottom: 6 }}>● {f.name}</div>
          <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 8 }}>{f.overview}</div>
          {f.steps && (
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 'var(--fs-m)', fontWeight: 600, marginBottom: 4 }}>操作步骤</div>
              <ol style={{ margin: 0, paddingLeft: 20, fontSize: 'var(--fs-m)' }}>
                {f.steps.map((s) => <li key={s} style={{ marginBottom: 2 }}>{s}</li>)}
              </ol>
            </div>
          )}
          {f.tips && (
            <div>
              <div style={{ fontSize: 'var(--fs-m)', fontWeight: 600, marginBottom: 4 }}>注意事项</div>
              <ul style={{ margin: 0, paddingLeft: 20, fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
                {f.tips.map((t) => <li key={t} style={{ marginBottom: 2 }}>{t}</li>)}
              </ul>
            </div>
          )}
        </div>
      ))}
      {list.length === 0 && (
        <div data-help-empty style={{ padding: 24, textAlign: 'center', border: '1px dashed var(--border)', borderRadius: 8, color: 'var(--text-secondary)', fontSize: 'var(--fs-m)' }}>
          未找到包含「{query.trim()}」的功能模块，可换个关键词或清空搜索。
        </div>
      )}
    </div>
  );
}

function McpScreen({ query, onClear }: { readonly query: string; readonly onClear: () => void }) {
  const total = MCP_GROUPS.reduce((n, g) => n + g.tools.length, 0);
  const q = query.trim().toLowerCase();
  const groups = useMemo(() => (q
    ? MCP_GROUPS.map((g) => ({ ...g, tools: g.tools.filter((t) => [t.name, t.title, t.desc, t.params].join(' ').toLowerCase().includes(q)) })).filter((g) => g.tools.length > 0)
    : MCP_GROUPS), [q]);
  const matched = groups.reduce((n, g) => n + g.tools.length, 0);
  return (
    <div style={{ maxWidth: 860 }}>
      <p style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
        MTask 通过 <strong>MCP（Model Context Protocol）Streamable HTTP</strong> 暴露能力给外部 AI agent。端点{' '}
        <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>/api/mcp</code>，开发版端口<code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>39876</code>，打包版<code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>39877</code>。已配置访问令牌时，需携带{' '}
        <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>X-Access-Token</code> 请求头（主令牌或「设置 → API 令牌」生成的命名凭据）。
      </p>

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '6px 0 4px' }}>协议与会话</div>
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 8 }}>基于 JSON-RPC 2.0，请求体为 JSON；会话通过 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>mcp-session-id</code> 头部关联。</div>
      <FieldTable head={['时机', '方法', '说明']} rows={[
        ['首次', 'initialize', '握手并建立会话（无 mcp-session-id 时须为首个请求）'],
        ['会话中', 'notifications/initialized + tools/* 等', '凭 mcp-session-id 复用同一传输执行调用'],
        ['结束', 'DELETE /api/mcp', '终止会话并释放连接'],
      ]} />

      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', margin: '12px 0 4px' }}>
        <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)' }}>工具清单（{total} 个，按业务分组）</div>
        {q && (
          <span data-help-result style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-s)', color: 'var(--text-secondary)' }}>
            匹配 {matched} 个
            <button type="button" onClick={onClear} style={{ padding: '2px 8px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)', cursor: 'pointer', fontSize: 'var(--fs-xs)' }}>清空搜索</button>
          </span>
        )}
      </div>
      {groups.map((g) => (
        <div key={g.group} style={{ marginBottom: 10 }} data-help-group>
          <div style={{ fontSize: 'var(--fs-m)', fontWeight: 600, margin: '8px 0 2px' }}>{q ? g.group.replace(/（\d+）$/, `（${g.tools.length}）`) : g.group}</div>
          <FieldTable head={['工具名', '功能', '参数（* 为必填）']} rows={g.tools.map((t) => [
            <span key={t.name} data-help-tool={t.name} style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 4 }}>
              <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>{t.name}</code>
              <CopyButton text={t.name} label={`复制工具名 ${t.name}`} compact />
            </span>,
            `${t.title} · ${t.desc}`,
            humanStr(t.params),
          ])} />
        </div>
      ))}
      {matched === 0 && (
        <div data-help-empty style={{ padding: 24, textAlign: 'center', border: '1px dashed var(--border)', borderRadius: 8, color: 'var(--text-secondary)', fontSize: 'var(--fs-m)' }}>
          未找到包含「{query.trim()}」的工具，可尝试工具名（如 mtask_create_task）或清空搜索。
        </div>
      )}

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '12px 0 4px' }}>请求示例</div>
      <Code lang="JSON-RPC" title="1) 初始化会话" code={`POST /api/mcp HTTP/1.1
Host: 127.0.0.1:39876
Content-Type: application/json
X-Access-Token: <配置的访问令牌>

{ "jsonrpc": "2.0", "id": 1, "method": "initialize",
  "params": { "protocolVersion": "2025-06-18", "capabilities": {},
    "clientInfo": { "name": "my-agent", "version": "1.0.0" } } }`} />
      <Code lang="JSON-RPC" title="2) 调用工具" code={`{ "jsonrpc": "2.0", "id": 2, "method": "tools/call",
  "params": { "name": "mtask_create_task",
    "arguments": { "title": "示例任务", "priority": "high", "projectName": "MTask" } } }`} />
      <Code lang="JSON-RPC" title="响应示例" code={`{ "jsonrpc": "2.0", "id": 2, "result": {
  "content": [ { "type": "text", "text": "{...任务整体 JSON...}" } ],
  "structuredContent": { "task": { "id": "...", "title": "示例任务" } } } }`} />

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '12px 0 4px' }}>错误码</div>
      <FieldTable head={['错误码', '含义', '说明']} rows={[
        ['-32700', '解析错误', '请求体非法 JSON'],
        ['-32600', '无效请求', '缺少会话或非法请求结构'],
        ['-32601', '方法未找到', '调用了未注册的 JSON-RPC 方法'],
        ['-32602', '无效参数', '参数缺失或类型/枚举不合法'],
        ['-32603', '内部错误', '服务端处理失败'],
        ['-32000', '无效会话', 'HTTP 层返回 400：无有效 mcp-session-id'],
        ['401', '未授权', 'X-Access-Token 缺失或不匹配'],
        ['403', '只读凭据越权', '只读 API 令牌调用写操作被拒绝'],
        ['业务', '执行失败', '工具返回 isError:true 及中文错误文本'],
      ]} />
    </div>
  );
}

const CFG_FIELDS: string[][] = [
  ['type', 'string', '必填', '适配器类型：openai-compatible / claude / ollama / workbuddy / codebuddy-gateway'],
  ['name', 'string', '必填', '工具显示名'],
  ['endpoint', 'string', '必填', '接口地址；openai-compatible 未带版本段时自动补 /v1'],
  ['apiKey', 'string', '视类型', '接口密钥（加密落库、界面脱敏）；ollama 本地无需'],
  ['model', 'string', '推荐', '默认模型名'],
  ['modelNotes', 'string', '可选', '模型配置说明（给使用者看的备注）'],
  ['purpose', 'string', '可选', 'organize（整理）/ develop（开发）'],
  ['temperature', 'number', '可选', '采样温度，默认 0.2'],
  ['maxTokens', 'number', '可选', '最大输出 token，默认 4096'],
  ['timeoutMs', 'number', '可选', '超时毫秒，默认 60000（workbuddy 作为异步等待上限）'],
  ['enabled', 'boolean', '可选', '是否启用，默认 true'],
  ['remark', 'string', '可选', '配置备注'],
  ['consoleUrl', 'string', '可选', '厂商官方控制台 URL（仅用于跳转展示）'],
];

/** SonarQube 环境配置（设置 → SonarQube，服务端加密存储与审计） */
const SONAR_FIELDS: string[][] = [
  ['serverUrl', 'string', '必填', '服务器地址（http(s)://…），保存时去尾部斜杠并做连通性测试'],
  ['token', 'string', '必填', '认证 Token（加密存储、默认脱敏；查看原文需二次确认并留审计）'],
  ['scannerPath', 'string', '可选', 'sonar-scanner 路径；留空按 PATH 自动探测'],
  ['projectKey', 'string', '按项目', '每个 MTask 项目映射一个 SonarQube projectKey'],
  ['scanLimit', 'number', '可选', '扫描并发上限 1~2（默认 1，超限不排队）'],
];

/** 技能包 mtask 与 MCP 服务的配套使用指南：平台名称/端口/令牌/触发语均与实现一致。 */
function SkillScreen() {
  return (
    <div style={{ maxWidth: 860 }}>
      <p style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
        MTask 随发行版提供技能包 <strong>mtask</strong>（<code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>skills/mtask</code>），配合本应用内置的 MCP 服务使用：在外部 AI Coding 平台的对话框里直接点名任务，由技能驱动 Agent 读取任务、执行、把结论回写到 MTask。技能包与安装包在 GitHub Release 中是两个独立附件，可只下载技能包做集成。
      </p>

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '12px 0 4px' }}>1 · 安装技能包</div>
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 6 }}>
        把 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>skills/mtask</code> 整个目录放到所用平台的技能目录下，保持 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>SKILL.md</code> 在目录根。
      </div>
      <FieldTable head={['平台', '技能目录', '平台标识（执行会话）']} rows={[
        ['WorkBuddy', '用户级 ~/.workbuddy-ai/skills/ 或项目级 <workspace>/.workbuddy-ai/skills/', 'workbuddy'],
        ['Trae', '按该平台自身的项目级技能目录放置（宿主目录名含 .trae-cn）', 'trae'],
        ['Qoder', '按该平台自身的项目级技能目录放置（宿主目录名含 .qoder-cn）', 'qoder'],
      ]} />
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
        平台标识由 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>scripts/mcp-direct-call.py</code> 按脚本所在宿主目录推断（.trae-cn → trae / .qoder-cn → qoder / 其余 → workbuddy），也可用 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>MTASK_PLATFORM</code> 显式覆盖。口径声明见 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>config/config.yaml</code> 的 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>exec-session.platform</code>。
      </div>
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginTop: 6 }}>
        技能包核心文件：<code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>SKILL.md</code>（主文件）、<code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>references/</code>（分层工作流与踩坑库）、<code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>config/config.yaml</code>、<code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>assets/result-template.md</code>、<code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>scripts/</code>（直连回传器 / 计划回写 / 清单解析）。
      </div>

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '16px 0 4px' }}>2 · 配置 MCP 服务</div>
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 6 }}>
        桌面端已在本地提供 MCP 端点，无需另起服务。在平台的 MCP 配置里加入 mtask 条目（WorkBuddy 为 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>~/.workbuddy/mcp.json</code>）：
      </div>
      <Code lang="JSON" title="mcp.json · mtask 条目" code={`{
  "mcpServers": {
    "mtask": {
      "url": "http://127.0.0.1:39877/api/mcp",
      "headers": { "X-Access-Token": "<在 设置 → API 令牌 中生成的令牌>" }
    }
  }
}`} />
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
        端点 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>/api/mcp</code>：打包版端口 <strong>39877</strong>，开发版 <strong>39876</strong>。已开启访问令牌时必须带 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>X-Access-Token</code>（否则 401），未开启时可省略 headers。直连脚本会自动读取此配置，也可用 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>MTASK_MCP_URL</code> / <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>MTASK_MCP_TOKEN</code> 覆盖。
      </div>

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '16px 0 4px' }}>3 · 在对话框中调用</div>
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 6 }}>技能由自然语言触发，无需记命令。SKILL.md 声明的触发语：</div>
      <Code lang="TEXT" title="触发语示例" code={`处理 T05210 任务
mtask 执行 T05210 并回传
按顺序处理待办
处理待办
回传任务`} />
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
        计划类需求（「编写项目计划 / 拆解 WBS / 输出里程碑工期」）转去读 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>references/7-plan-workflow.md</code>，方案回写「项目管理」菜单并强制携带需求关联。
      </div>

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '16px 0 4px' }}>4 · 交互示例：输入「处理 T05210 任务」</div>
      <FieldTable head={['阶段', '系统行为']} rows={[
        ['定位', '解析任务号 → mtask_get_task 取回标题、描述、历史结论与 PRD 上下文'],
        ['开工', '显式置 ai_state=running，同批 progress start 建立执行会话（「执行会话」面板可见）'],
        ['执行', '按 SKILL.md 硬规则逐单闭环：判定归属 / 可落地性 → 实际修改 → 自检验证'],
        ['回写', '独立 Git 提交 → mtask_link_git_commit 关联 SHA → mtask_update_task_result 回传结构化结论（根因 / 影响范围 / 修复 / 验证 / 本次回写）'],
        ['收口', 'progress done 结束会话 → 标注 done（派生单归并归档）；回写后自动进入 unread，界面提示待查阅'],
        ['复核', '回传后再 get 复核 status / verified 实际值，避免「标了但没落库」'],
      ]} />
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
        结论固定回写到任务「处理结果」页签并保留历史版本可对比；全过程不绕过 TaskService 钩子，<strong>严禁 sqlite 直写</strong>。MCP 工具在会话里未注册时，技能走 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>scripts/mcp-direct-call.py</code> 的 HTTP 降级通道（get / list / result / done / status / create / merge / raw / progress）。
      </div>

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '16px 0 4px' }}>5 · 跨平台兼容与配置要点</div>
      <ul style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', lineHeight: 1.8, paddingLeft: 20 }}>
        <li><strong>协议</strong>：标准 MCP Streamable HTTP + JSON-RPC 2.0，任何支持该传输的 Agent 平台均可接入，不依赖特定 IDE 插件。</li>
        <li><strong>端口</strong>：开发版 39876 / 打包版 39877，由 MTask_PORT 控制；改端口需同步改 MCP 配置的 url。</li>
        <li><strong>令牌</strong>：只读令牌无法调用写操作（403）；需回写结论的 Agent 请配可写令牌。凭据只存本地配置，不入库、不随技能包分发。</li>
        <li><strong>隔离测试</strong>：变更类验证用独立实例（MTask_PORT + MTask_DATA_DIR 指向临时目录），并用 MTASK_SESSION_FILE 隔离会话缓存。</li>
        <li><strong>Windows 注意</strong>：scripts/list-todo.ps1 刻意保持纯 ASCII，以兼容 PowerShell 5.1 的 ANSI 代码页；Python 脚本需 UTF-8 环境。</li>
        <li>完整工具清单与错误码见本页「MCP 接口」子页。</li>
      </ul>
    </div>
  );
}

function ConfigScreen() {
  return (
    <div style={{ maxWidth: 760 }}>
      <p style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
        以下为「模型」页新增 AI 工具时的配置模板（3 种典型场景），在配置页填写即可；字段含义见下表。
        样例标注 JSONC，含 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>//</code> 说明注释；点代码块右上角「复制」会自动去除注释，得到可直接使用的 JSON。
      </p>

      {[
        ['典型 1 · OpenAI 兼容（DeepSeek / 通义等）', 'JSONC', `{
  "type": "openai-compatible",          // 必填：适配器类型
  "name": "DeepSeek",                    // 必填：显示名
  "endpoint": "https://api.deepseek.com",// 必填：未带版本段时自动补 /v1（自带 /v4 等则不补）
  "apiKey": "sk-xxxx",                   // 必填：接口密钥
  "model": "deepseek-chat",              // 推荐：默认模型
  "purpose": "develop",                  // organize | develop
  "temperature": 0.2, "maxTokens": 4096, "timeoutMs": 60000
}`],
        ['典型 2 · 本地 Ollama', 'JSONC', `{
  "type": "ollama",                      // 本地推理，无需密钥
  "name": "本地 Ollama",
  "endpoint": "http://127.0.0.1:11434",  // 走 /api/chat
  "model": "qwen2.5-coder:7b",
  "purpose": "develop",
  "timeoutMs": 120000
}`],
        ['典型 3 · WorkBuddy 回调中继（异步）', 'JSONC', `{
  "type": "workbuddy",                   // 中继/回调型适配器
  "name": "WorkBuddy 中继",
  "endpoint": "https://your-relay.example.com/mock/workbuddy",
  "purpose": "develop",
  "timeoutMs": 120000                    // 作为异步等待上限（轮询收口）
}`],
      ].map(([t, lang, code]) => (
        <Code key={t} title={t} lang={lang} code={code} />
      ))}

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '14px 0 4px' }}>AI 工具字段说明</div>
      <FieldTable head={['字段', '类型', '必填', '说明']} rows={CFG_FIELDS} />

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '14px 0 4px' }}>SonarQube 配置（设置 → SonarQube）</div>
      <FieldTable head={['字段', '类型', '必填', '说明']} rows={SONAR_FIELDS} />
      <Code lang="说明" title="连接测试与权限" code={`· 三项连接测试：服务器状态 / 扫描器版本 / 项目键可达性（可用未保存的草稿值直接测）
· 认证 Token 权限给「执行分析 + 浏览」即可，不需要项目管理员
· Java 环境为只读探测展示；扫描基于提交快照，不 checkout、不改动工作树`} />

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '14px 0 4px' }}>应用偏好（localStorage）</div>
      <Code lang="JSONC" title="settings.prefs" code={`{
  "theme": "light",       // light | dark | auto（跟随系统）
  "font": "default",      // default | mono | kai | song
  "fontSize": "m",        // s | m | l
  "accent": "",           // #rrggbb；空串 = 跟随主题默认
  "zen": false            // 极简阅读模式（隐藏徽标/计数、放大字号）
}`} />
    </div>
  );
}

function QuickstartScreen() {
  const steps = [
    ['1', '建项目与任务', '在任务页新建项目（项目名称、工作空间、产品标签均必填），再建任务（标题必填，可填描述/优先级/分类/自定义字段）。'],
    ['2', '配置模型', '「模型」页新增 AI 配置并按「配置样例」填写 endpoint/模型/密钥，测试连接通过后再使用。'],
    ['3', '需求与计划', '「AI 工作台 → 从 PRD 导入项目计划」拆 WBS 与需求矩阵，或在「项目管理」手工建计划与依赖。'],
    ['4', 'AI 处理任务', '任务页触发 AI 梳理/美化，或加入「队列」按序分发；异步平台由后台轮询收口。'],
    ['5', '结果审阅与回写', '队列行展开审阅并「采纳」；把处理结论回传任务「处理结果」并显式回写 AI 状态。'],
    ['6', 'Git 回写与验证', '提交代码后用 mtask_link_git_commit 回写提交 ID；验证通过后任务标 done+verified。'],
    ['7', '报表与总结', '「AI 工作台」生成周报/月报、启动会 PPT、阶段总结或质量扫描，观察执行会话与用量。'],
    ['8', '沉淀与归档', '项目收口后沉淀为「历史版本（历史资产）」；任务与计划归档后可在「设置 → 归档」还原或彻底删除。'],
  ];
  return (
    <div style={{ maxWidth: 720 }}>
      <p style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 12 }}>
        一条贯穿主流程的路径：从需求到任务、交给 AI 执行、回写提交并归档沉淀。
      </p>
      {steps.map(([n, t, d]) => (
        <div key={n} style={{ display: 'flex', gap: 12, marginBottom: 12, padding: 14, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--card-bg)' }}>
          <div style={{ flexShrink: 0, width: 28, height: 28, borderRadius: '50%', background: 'var(--accent)', color: 'var(--accent-text)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 600, fontSize: 'var(--fs-m)' }}>{n}</div>
          <div>
            <div style={{ fontWeight: 600, fontSize: 'var(--fs-m)' }}>{t}</div>
            <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginTop: 2 }}>{d}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function HelpTab() {
  const [sub, setSub] = useState<Sub>(() => {
    try {
      const saved = localStorage.getItem('mtask.help.subtab');
      return SUBS.some((t) => t.key === saved) ? saved as Sub : 'features';
    } catch { return 'features'; }
  });
  const [q, setQ] = useState('');
  const chooseSub = (key: Sub) => {
    setSub(key);
    setQ('');
    try { localStorage.setItem('mtask.help.subtab', key); } catch { /* 存储禁用时静默降级 */ }
  };
  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (index + 1) % SUBS.length;
    else if (e.key === 'ArrowLeft') next = (index - 1 + SUBS.length) % SUBS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = SUBS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const key = SUBS[next].key;
    chooseSub(key);
    window.requestAnimationFrame(() => document.getElementById(`help-tab-${key}`)?.focus());
  };
  const showSearch = sub === 'features' || sub === 'mcp';
  return (
    <div>
      <style>{HELP_CSS}</style>
      <nav className="help-tabs" role="tablist" aria-label="帮助文档主题">
        {SUBS.map((t, index) => (
          <button
            key={t.key}
            id={`help-tab-${t.key}`}
            role="tab"
            aria-selected={sub === t.key}
            aria-controls="help-panel"
            tabIndex={sub === t.key ? 0 : -1}
            data-help-tab={t.key}
            onClick={() => chooseSub(t.key)}
            onKeyDown={(e) => onTabKeyDown(e, index)}
            style={{
              fontSize: 'var(--fs-m)', padding: '6px 14px', borderRadius: 6, whiteSpace: 'nowrap',
              background: sub === t.key ? 'var(--accent)' : 'var(--card-bg)',
              color: sub === t.key ? 'var(--accent-text)' : 'var(--text)', cursor: 'pointer',
            }}
          >
            {t.label}
          </button>
        ))}
      </nav>
      {showSearch && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <input
            data-help-search
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="搜索帮助内容"
            placeholder={sub === 'features' ? '搜索功能模块（如：任务 / 队列 / 移动端）' : '搜索工具名或参数（如：mtask_create_task）'}
            style={{ flex: '1 1 260px', maxWidth: 430, padding: '5px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)', fontSize: 'var(--fs-m)' }}
          />
          {q && (
            <button type="button" onClick={() => setQ('')} aria-label="清空帮助搜索"
              style={{ padding: '4px 9px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--fs-xs)' }}>
              清空
            </button>
          )}
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            {sub === 'features' ? '搜索模块名、说明与步骤' : '搜索工具名、功能与参数'}
          </span>
        </div>
      )}
      <div id="help-panel" role="tabpanel" aria-labelledby={`help-tab-${sub}`} data-help-panel tabIndex={0} style={{ outline: 'none' }}>
        {sub === 'features' && <FeaturesScreen query={q} onClear={() => setQ('')} />}
        {sub === 'mcp' && <McpScreen query={q} onClear={() => setQ('')} />}
        {sub === 'skill' && <SkillScreen />}
        {sub === 'config' && <ConfigScreen />}
        {sub === 'quickstart' && <QuickstartScreen />}
      </div>
    </div>
  );
}
