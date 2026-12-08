import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

/**
 * 设置页「帮助文档」Tab：集中展示功能说明、MCP 接口文档、配置 JSON 样例与快速上手。
 * 内容以结构化数据驱动渲染，字段与现有实现（mcp/server.ts、SettingsPage、settings.tsx）对齐，
 * 离线可读、便于维护。样式沿用全局 CSS 变量，自动适配主题与字号。
 *
 * T03715：按一级菜单与设置页三分组重排；当前一级入口为「首页 / 任务 / 项目 / 测试 / AI 控制台 / 设置」
 * 六个（能力中心并入「项目」、通用需求并入「项目 → 需求」、测试为新增一级菜单）。
 * MCP 工具清单与 server.ts / perfTools.ts 注册的 79 个工具逐条对齐（新增工具需同步此处）。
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
    name: `本期更新日志（${APP_VERSION}）`,
    overview: '本期把主流程从「需求 → 任务」扩展到「测试与交付」：新增测试一级菜单、JMeter 性能测试、Jenkins CI/CD 与派发策略；一级导航收敛为 6 个入口，能力中心功能卡扩到 11 张。',
    steps: [
      '一级导航收敛为「首页 / 任务 / 项目 / 测试 / AI 控制台 / 设置」六个入口：原「AI 工作台」更名「能力中心」并入「项目」，原「通用需求」并入「项目 → 需求」，原一级「仪表盘」改为「首页 → 概览」（设置里的仪表盘页签保留）',
      '新增「测试」菜单：测试看板 / 测试地图 / 测试任务 / 测试运行，覆盖「生成地图 → 拆分草稿 → 确认任务 → Agent 认领执行 → 缺陷与回归」闭环；页头可在 UI 自动化 / 性能测试之间切换',
      '能力中心新增「JMeter 性能测试」（第 10 张）与「Jenkins 流程编排」（第 11 张）两张功能卡，均为确定性执行、不消耗 AI 额度',
      '新增「项目 → CI/CD」页：流水线列表、顶部 KPI、构建详情（9 阶段 / 日志 / 历史 / 产物）与触发、中止、删除',
      '设置新增「JMeter」「Jenkins」两个环境页签，以及「派发策略」（B0 CodeBuddy 网关 / C 豆包 CLI）',
      '测试资产随项目生命周期联动：项目沉淀为历史资产时测试数据转只读快照，归档页新增「测试资产」sheet，可整体恢复或仅彻底删除测试资产',
    ],
    tips: [
      `版本号 ${APP_VERSION}；本期新增能力的 PRD 与 DEMO 见 docs/PRD-测试菜单模块-T06393.md、docs/PRD-JMeter性能测试卡片-T06418.md、docs/PRD-Jenkins-CICD集成-T06419.md`,
      '升级安装包前建议先在「设置 → 数据迁移」导出备份；覆盖安装会保留用户数据',
      '压测由本地 JMeter 或内置 Python 回放引擎执行，AI 只负责生成地图/草稿与回写结论，不参与压测过程本身',
    ],
  },
  {
    name: '首页 · 概览与收件箱',
    overview: '打开应用先看「今天要做什么」；需要你决策、验证或处理的积压统一进收件箱，不再埋在任务列表里。',
    steps: [
      '「概览」顶部四格：今天做 / 等我处理 / AI 正在跑 / 告警；下方三组卡片分别给行动项、待处理信号与运行会话，可按项目筛选，项目统计按需展开',
      '点任务卡片直达任务抽屉；点 AI 卡片或告警切到执行会话；三组都空时显示「今天还没有需要你出手的事」',
      '「收件箱」按待决策 / AI 失败 / 待验证 / 系统分类，可认领、忽略、转任务或打开源任务（Ctrl/Cmd+Shift+I 直达）',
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
    name: '任务',
    overview: '按项目组织待办的处理中枢：待办/已完成/搁置三态分页、列表与看板双视图、多选批量、详情抽屉，以及「处理 → 回传 → 审核 → 归档」的 AI 状态闭环。',
    steps: [
      '左侧选择项目（支持排序/置顶/重命名/绑定工作空间），右侧按「待办 / 已完成 / 搁置」切换',
      '新建任务：标题必填，可填描述/优先级/分类/自定义字段；支持粘贴截图（单图建议 ≤8MB）',
      '列表与看板随时切换；点列头排序，按下拉筛选分类/优先级/自定义字段，分页触底续载',
      '多选模式勾选后批量操作：完成/重开、优先级、分类、字体颜色、归档、标记验证',
      '展开行或打开详情抽屉：描述、处理结果、AI 摘要、时间线、关联计划、Git、阻塞关系、自定义字段八个标签；测试任务还会显示 testType、关联地图节点/场景与最近运行',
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
    name: '项目 · 计划与时间线',
    overview: '串行瀑布时间线：计划任务按工作日自动顺排（跳过周末与节假日），支持列表/甘特/时间轴视图、依赖与里程碑、三点估算与 Excel 导入导出。',
    steps: [
      '选择项目后新建计划任务并填工期；首条带开始日期作锚点，其余按工作日自动顺排',
      '视图切换：计划列表 / 甘特 / 纵向时间轴；点列头展开过滤控件',
      '多选批量：改状态、挂接待办、归档、AI 评估、补算复杂度',
      '维护节假日（手动或联网导入法定节假日），时间线随之整表重排',
      '依赖成对维护：serial（串行，顺延后续排期）/ parallel（并行）；child 表示里程碑归属，不参与排期。里程碑起止与进度由子任务包络自动重算，聚合作主',
      '「估算视图」录入三点估算（乐观/最可能/悲观），查看 P50/P84 区间并导出 Excel / PDF',
      'Excel 模板导入导出；「分享」下载只读快照图片',
    ],
    tips: [
      '列过滤只隐藏不匹配行，序号与里程碑区间仍按全量计算',
      '计划状态变更会同步关联待办（linked_task_id）；待办完成会回写计划状态与进度',
      '任务层级仅两级（parent_id），不支持三级链',
      'AI 复杂度评级 1~5，≥4 标红并建议拆分',
      '里程碑达成预测依据剩余工作日与子项进度给出结论；子项未动时里程碑不会显示 100%',
    ],
  },
  {
    name: '项目 · 需求（通用需求 / 矩阵 / 用例 / 迭代）',
    overview: '项目级需求与质量视图：通用需求沉淀、PRD 管理、需求跟踪矩阵、测试用例、迭代燃尽，以及项目洞察与 Webhook。',
    steps: [
      '「通用需求」按分类沉淀「优秀实现 / 解决方案」：条目可 AI 美化标题与正文、复制、转计划任务或复制到待办；带内容指纹查重',
      '「PRD 管理」查看文档生命周期与待确认问题；可上传/预览 HTML Demo，并显示「Demo 已导入/未导入」状态',
      '「需求跟踪矩阵」每条需求挂接计划与待办，一眼看覆盖与进度，可手工新建/关联/调整',
      '「测试用例」按需求维护手工用例与步骤并显示覆盖率；AI 可从 PRD 生成用例草稿（能力中心「从 PRD 生成测试用例」）',
      '「迭代与燃尽」按迭代查看剩余工作量与燃尽曲线',
      '「项目洞察」四张图呈现进度、风险与分布；「Webhook」维护订阅与投递日志',
    ],
    tips: [
      '需求状态由关联计划与待办完成度自动派生（done / doing / todo），不需要手工追状态',
      '测试用例与需求挂接后计入覆盖率，孤立用例可单独筛选；AI 自动化执行结果后续回写到用例 last_result',
      'PRD 原文可在任务/计划/需求侧反查，作为 AI 处理上下文',
      'HTML Demo 是视觉/交互参考，不参与 PRD 正文解析；文件落数据目录 prd-demos/，预览使用沙箱 iframe',
    ],
  },
  {
    name: '项目 · 能力中心（11 张卡 + AI 分析能力）',
    overview: '能力中心分两个 Sheet：「AI 分析能力」承载周期分析类任务（含周报生成），「功能卡片」集中 11 张确定性/AI 能力卡；顶部范围选择器决定项目范围。',
    steps: [
      '「AI 分析能力」：选择分析内容（周期要点 / 风险与阻塞 / 改进建议 / 经验教训 / 提炼通用需求 / 清理重复 / 自定义）→ 开始分析，结果以 tab 并存；可勾选多模型「对比模式」，周报生成也在该 Sheet',
      '「AI 项目计划导入」：上传 Excel / 需求文档，AI 解析为计划草稿，确认后批量入库',
      '「原始需求生成 PRD」：上传原始需求，结合项目源码上下文生成 PRD 与待确认问题',
      '「从 PRD 导入项目计划」：AI 拆分 WBS + 逐条提取需求，生成计划与需求跟踪矩阵（可选同步待办）；支持 .docx/.md/.txt/.xlsx/.csv/.pdf/.html/.htm，可附带 HTML Demo；未被任何计划关联的需求会自动补一条「REQ-xxx … 实现/验证」任务（可改标题或取消勾选）',
      '「从 PRD 生成测试用例」：拆分需求 + 分块生成 + 覆盖校验，草稿确认后入库（同一 PRD 重跑幂等）',
      '「启动会 PPT / 阶段总结 PPT」：按项目资料或汇报周期装配原生可编辑 .pptx',
      '「代码评审讲稿」：采集增量 diff，左 diff 右讲稿，锚点可定位',
      '「Git 增量资产提取」：按任务导出源文件 zip / Excel 清单 / Markdown 清单（只读，不耗 AI 额度）',
      '「Sonar 质量扫描」：对关联提交快照扫描，七阶段进度、按严重度分组、高危问题自动回写待办（不耗 AI 额度）',
      '「JMeter 性能测试」：三段式压测面板，实时指标 + 门禁 + 基线 + 缺陷回写（不耗 AI 额度，详见「测试 · JMeter 性能测试」）',
      '「Jenkins 流程编排」：五步向导生成 Jenkinsfile → 预览校验 → 创建/更新 Job（不耗 AI 额度，详见「项目 · CI/CD」）',
    ],
    tips: [
      '卡片角标显示运行状态与耗时；执行输出统一在能力中心右侧的控制台滚动显示',
      '需要 AI 的卡片在模型不可用时显示禁用与原因（不静默失败）；不需要 AI 的卡片在环境缺失时灰化但仍可展开查看修复入口',
      '多项目范围：报表与阶段总结支持合并多项目；启动会 PPT 与导入类以面板内目标项目为准',
      'Git 提取单次上限 2000 文件 / 50MB，同时最多 2 个导出；Sonar 并发默认 1（可调 2），超限不排队',
    ],
  },
  {
    name: '项目 · CI/CD（Jenkins）',
    overview: '把「选产品 → 采集仓库 → 生成 Jenkinsfile → 预览 → 创建 Job → 构建观察」串成一条链：配置在设置、编排在能力卡、运行在 CI/CD 页。',
    steps: [
      '先到「设置 → Jenkins」填地址、用户名、API Token、节点标签、Job 前缀与工作目录，跑通四项探针（服务器版本 / 认证与权限 / 节点可用 / CSRF）',
      '打开能力中心「Jenkins 流程编排」卡，按五步向导走：① 目标产品（自动带出仓库、分支、安装目录建议）② 构建参数（安装目录、打包脚本、节点标签、9 个阶段开关）③ 脚本预览（行号 + 校验，必须勾选「我已确认脚本内容」）④ 创建确认（Job 名 = 前缀 + 产品 + 环境，prod 额外风险提示）⑤ 创建结果（立即构建 / 查看 CI/CD 列表 / 再建一条）',
      '「CI/CD」页查看流水线列表：Job 名 / 产品 / 环境 / 最近构建 / 状态 / 耗时 / 完成时间；顶部 KPI 为运行中、今日成功、今日失败、平均耗时',
      '点「详情」打开构建抽屉：9 阶段条、日志（尾部 500 行、可暂停/复制）、历史（最近 20 次）、产物（部署包与备份目录）；可重新构建或中止',
      '同名且同产品的 Job 会转为「更新」，保留 Jenkins 侧构建历史；跨产品同名禁止覆盖',
    ],
    tips: [
      '「已保存」不等于「已连接」：只有四项探针 4/4 通过且配置指纹未变才视为健康；未健康时创建/删除/构建全部禁用',
      'Token 密文落库、界面只显示掩码，查看原文需二次确认并写审计；日志输出前对 token/password/secret 做脱敏',
      '向导草稿存 sessionStorage，关闭面板不丢失；创建成功后清空',
      '删除 Job 会一并删除 Jenkins 侧构建历史，需二次确认；排队或构建中不可删除',
    ],
  },
  {
    name: '测试 · 测试看板',
    overview: '测试质量的总览页：KPI、分层覆盖率、覆盖率热力图、通过率趋势、Top 失败、Flaky 组合、成本与预算熔断，UI 与性能分开计量。',
    steps: [
      '页头切换「UI 自动化 / 性能测试」，两类的数据、任务与运行严格隔离；看板可聚合但分母与指标分类型展示',
      '查看 KPI：加权覆盖率 / 总体通过率 / 首次通过率 FPR / Flaky 率 / 开放缺陷 / 窗口成本 / 增量误报率',
      '「分层覆盖率」按菜单 / 页面 / 功能 / 执行覆盖率（7 天）展示分子分母，避免用一个比例掩盖空洞',
      '「覆盖率热力图」按节点健康度着色（untested / green / red / flaky / stale），同一行显示层级与关联任务数',
      '「Top 失败」「Flaky 组合」「成本表」定位反复失败与高成本节点；性能类型额外显示场景数、P95 均值、吞吐、错误率、regressed 与基线数',
      '顶部「预算与熔断」显示并发占用、当月成本、连续失败次数；可导出周报 MD / PDF',
    ],
    tips: [
      '覆盖率与通过率由服务端单源计算，前端不二次折算；无样本时显示 N/A 而不是 0',
      '熔断打开后不再产生新的分析/执行任务，需先处理连续失败原因',
      '周报导出与项目周报互不影响，测试周报只统计测试域数据',
    ],
  },
  {
    name: '测试 · 测试地图',
    overview: '测试资产的底座：UI 地图（菜单 → 页面 → 功能点）与性能地图（服务 → API → 事务）都可在页面生成/查看版本；性能地图可校验/发布，UI 地图 draft 可继续在「测试任务」生成草稿；两者都按 testType 隔离。',
    steps: [
      'UI 地图：点「AI 分析 UI 地图」扫描工作空间的导航/页面/功能点并轮询分析进度，完成后在版本下拉中查看 draft；也可由 Agent 直接调用 POST /test/maps/analyze（testType=ui）触发',
      '性能地图：点「AI 分析」扫描工作空间的 OpenAPI/Swagger 与 express/koa/fastify 路由，自动生成 service/api 节点（事务节点仍按 APM/人工证据补录）；也可「生成地图」粘贴完整节点 JSON',
      '「校验」逐项检查层级、method/path、事务、证据与指纹；通过后「发布」，同范围仅保留一个 active 版本',
      '场景：按地图节点填环境、负载模型（constant / ramp / step / spike）、并发、时长、爬坡、思考时间、数据集与阈值 → 创建 draft → 发布后可「生成任务」或被 Agent 领取',
      '「基线」按场景 + 环境 + 指纹展示最近一次通过的运行，可删除；脚本或配置指纹变化后提示基线不可直接对比',
      '「导出」节点清单为 markdown / json / csv；同一范围的历史版本可切换回看，但运行只认 active 版本',
    ],
    tips: [
      'AI 不得凭空造页面：每个节点必须有 sourceRefs，无证据节点标 needs_review 且校验不通过不可发布',
      '已发布版本作为运行基准；需要调整时生成新的草稿版本，避免正在跑的 run 指错节点',
      '产品维度只读汇总，新建/发布需先选具体项目或产品；切到产品维度只在「测试」组生效，离开测试页自动回到项目维度',
      '性能地图的 AI 分析只做静态事实提取（文件+行号证据），不猜接口；未扫描到节点时请检查项目工作空间绑定与后端路由写法',
    ],
  },
  {
    name: '测试 · 测试任务（拆分与确认）',
    overview: '从已发布地图拆分出可执行的测试任务：选粒度与全量/增量 → 生成草稿 → 人工审查 → 预检 → 确认生成任务。',
    steps: [
      '「新建拆分」选择已发布地图，粒度取菜单级 / 页面级 / 功能点级（性能类型按场景粒度）',
      '选「全量」直接生成草稿；选「增量」需先做影响面分析（可粘贴变更文件，留空则按基线 commit 自动 git diff），系统给出可增量 / 推荐全量 / 增量禁用与原因',
      '「生成草稿」后进入草稿审查：逐条勾选、全选/反选、批量改优先级与目标项目、删除条目；不采纳的条目驳回并选原因（误报 / 已覆盖 / 优先级低 / 其他）',
      '「确认预检」检查目标项目权限、同名任务、地图版本是否过期；阻断项必须处理，警告项按需确认',
      '「确认生成任务」在单事务内创建任务 + 测试标签 + test_task_meta + 去重占用；幂等重放不会重复建单',
      '草稿可导出 CSV；同一 PRD/节点跨草稿按 dedupe_key 去重，已占用的条目会标「已存在，占用中」',
    ],
    tips: [
      '推荐全量时若仍要增量，必须勾选「强制增量」并填写原因，原因进入审计',
      '生成的任务带「测试」标签，UI 任务追加「UI自动化」、性能任务追加「性能测试」，在任务菜单里同样可见',
      '驳回原因会进入误报率统计，看板「增量误报率」由此计算',
      '预检通过后地图若又发布新版本，确认会提示版本过期，需重新生成草稿',
    ],
  },
  {
    name: '测试 · 测试运行与监控',
    overview: '运行列表与看板：谁在跑、跑到哪一步、通过率与耗时；进入详情可看步骤时间线、断言、证据与缺陷，任务维度另有专属监控页。',
    steps: [
      '「测试运行」按全部 / 运行中 / 排队 / 通过 / 失败筛选；列显示任务、状态、阶段/进度、通过率、耗时、平台与时间',
      '点运行行进入「测试运行详情」：步骤时间线（动作 / 断言 / 观察 / 修复 / 产物）、证据画廊（截图/录屏/日志/trace）、缺陷列表与收口信息',
      '点任务编号进入「测试任务监控」：该任务全部运行、最新进度、KPI、缺陷与回归记录',
      '运行收口时写终态、计数与指标，并回写节点健康度；failed 不会自动改任务状态，只有 auto_complete_on_pass 且质量门通过才置 done',
      '失败/阻塞/终止的运行可「转缺陷」：按步骤生成缺陷任务（同 run+step 幂等）；缺陷状态 open → fixing → fixed → verified / wontfix',
      '缺陷标记 fixed 后自动生成回归草稿，到「测试任务」页确认并派发；verified 必须挂一条通过的回归 run，回归失败自动 reopen',
    ],
    tips: [
      '运行只由 Agent 认领产生（mtask_test_claim），页面本身不发起执行；Agent 每 30~60 秒上报进度与心跳',
      '租约默认 90 分钟，超时未心跳会回收并释放认领，避免任务被永久占用',
      '终止与失败都保留已回写的指标，不伪造通过率',
      '证据文件限定在工作空间或数据目录内（≤50MB），Token/Cookie 等敏感字段不入证据与日志',
    ],
  },
  {
    name: '测试 · JMeter 性能测试',
    overview: '能力中心第 10 张功能卡：对运行中的目标服务发起分阶段压测，实时 TPS / 响应时间 / 错误率 + P95/P99，门禁判定、基线对比、报告导出与缺陷回写。',
    steps: [
      '先到「设置 → JMeter」配置 JMeter 路径、JAVA_HOME、默认执行模式（auto / jmeter / python_replay）、沙箱默认端口与工作目录，并完成环境探测',
      '展开卡片进入三段式面板：① 压测范围（当前项目 + 目标地址 + JMX 脚本 + 执行模式 + 沙箱）② 参数与门禁（线程档 smoke/load10/load50/load100、ramp、时长、真实缺陷率与 P95 阈值、资源监控、基线对比、缺陷回写开关）③ 执行',
      '点「开始」后走 7 个阶段：预检 → 脚本自检 → 沙箱起服 → 冒烟 → 全量 → 聚合 → 报告；阶段徽标与 SSE 实时帧同步',
      '实时区看 TPS、平均 RT、P95、HTTP 错误率、活跃线程与样本数；控制台保留最后 300 行日志',
      '结束后看结果四块：总览（含真实缺陷率与 429 占比）、关键端点 before/after、全端点表（按错误率降序）、结论声明（模式/脚本指纹/配置快照/样本路径/基线可比性）',
      '可导出 markdown / csv / json；无 Java 时自动回退 Python 回放引擎，等价重放同一脚本',
    ],
    tips: [
      '真实缺陷率与 HTTP 错误率、断言错误率是三套口径，门禁只用真实缺陷率，避免断言写法污染结论',
      '同一项目同时只允许 1 个 run（可配 2），超限返回「不排队」：两个压测同时打满目标会让数据互相污染',
      '沙箱端口必须与 dev/生产三分（如 8011 / 3000 / 8001）；目标有限流时先临时放行，命中 429 会中止并标记限流污染',
      '缺陷回写只针对 000/405/5xx，单次上限 50，超出合并 1 条汇总；7 天内同指纹不重复建单',
      '实时流断开不会丢结论：结论仍会写回，重进面板可从「运行中 run」找回阶段与 runId',
    ],
  },
  {
    name: 'AI 控制台 · 队列',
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
    name: 'AI 控制台 · 执行会话 / Run 追踪 / 人工审批',
    overview: '外部 AI 平台执行任务期间的观测面板；一次执行有唯一 Run，可追到每一步，高风险动作在继续前停下来由人批准。',
    steps: [
      '「执行会话」查看存活/停滞/已完成三态统计；每条会话展示平台、阶段、进度、最近心跳与关联任务，页面每 15 秒轮询，可手动刷新',
      '点会话卡片「追踪」打开 Run 详情：状态、任务、项目、模型、Prompt 版本、耗时、Token、成本与审批状态',
      '步骤时间线按 seq 排列，失败步骤默认展开；运行中的 Run 每 3 秒静默刷新并保留展开状态',
      '成本卡按步骤类型归因；旧会话无成本记录时显示「未记录成本」并给警告，不伪造 0 元',
      '出现「处理审批」时，弹窗展示风险等级、动作、请求者、影响范围、diff、执行预览与剩余时间；填备注后批准或拒绝，决策写审计',
    ],
    tips: [
      '停滞口径：最近心跳超过 supervisor.sessionStaleMs（默认 10 分钟）',
      '审批超时按默认拒绝收口：Run 变 failed/approval_timeout，写 expired 审计，过期后不能再次批准',
      '风险等级 R0 只读 / R1 可逆写 / R2 覆盖删除批量 / R3 外发部署权限不可逆；项目策略默认 R2 ask、R3 block',
      '执行会话面板只读，不提供任何会触发外部平台动作的入口',
    ],
  },
  {
    name: 'AI 控制台 · 提示词',
    overview: '按分类维护可复用提示词，支持排序检索、复制、复制到待办与智能分类。',
    steps: [
      '「新建分类」组织分组，并维护条目（新建 / 编辑 / 归档）',
      '「复制」到剪贴板；「复制到待办任务」在指定项目生成一条待办',
      '任务页标题分类下拉可启用智能分类；任务页「提示词优化」可对提示词发起优化，运行态切页保持',
    ],
    tips: ['删除分类时其下条目不删除，自动回到未分类', '归档条目数据保留，列表不再显示'],
  },
  {
    name: 'AI 控制台 · 模型',
    overview: '管理 AI 厂商连接配置：地址、密钥（加密落库、界面脱敏）、模型、用途与默认项；支持连通性测试、模型拉取与用量统计。',
    steps: [
      '「新增配置」选择类型并填写 endpoint / API Key / 模型；编辑时密钥留空即保留原值',
      '操作列「测试连接」校验连通性；「拉取模型」获取该服务可用模型列表',
      '「复制模型」一键复制模型名；「归档」软删除该配置（列表不再显示、记录仍保留）',
      '设为「默认整理」或「默认开发」后，各 AI 功能默认使用该配置',
      '页面下方「用量」面板按模型统计调用次数、Token 与耗时',
    ],
    tips: [
      '支持类型：openai-compatible / claude / ollama / workbuddy / codebuddy-gateway（CodeBuddy 本地网关直推）',
      '密钥仅加密存储，界面只显示脱敏值；查看原文需二次确认',
      '配置不可用（额度/鉴权失败）时相关 AI 入口可见但禁用，并给出原因与修复动作，不会静默回退',
      'AI 长文本默认 4096 输出 token 容易截断，PRD/报告类任务建议在配置里抬高 maxTokens',
    ],
  },
  {
    name: '设置 · 通用与仪表盘',
    overview: '应用级偏好与统计：主题/主题预设/强调色/字体/字号/界面语言/任务通知/关闭窗口行为/AI 建议开关，以及仪表盘四指标。',
    steps: [
      '「通用」选择主题（浅色/深色/跟随系统）或主题预设，调整强调色、字体字号与界面语言',
      '桌面端可开启「任务通知」：AI 处理完成/失败弹系统通知，点击通知可定位到任务',
      '桌面端可设「关闭窗口行为」：最小化到托盘（应用继续运行，正在跑的 AI 任务不打断）或直接关闭；未记住时点关闭会弹窗询问',
      '「任务分类建议」提供总开关与采纳率（分母为已展示数）',
      '「仪表盘」查看周吞吐、AI 成功率、AI 平均耗时、验证通过率与吞吐趋势，可切换 7/30/90 天与项目',
    ],
    tips: [
      '偏好即时生效并写入 settings.prefs，刷新/重开应用后保持',
      '界面语言为渐进式接入，未覆盖的页面仍显示中文',
      '主题切换只改语义 Token，不闪白；字号档位走 --fs-* 变量',
    ],
  },
  {
    name: '设置 · 数据管理（13 个页签）',
    overview: '数据分组共 13 个页签：仪表盘、任务分类、自定义字段、循环任务、历史版本、归档、记忆管理、数据迁移、数据库维护、API 令牌、SonarQube、JMeter、Jenkins。',
    steps: [
      '「任务分类」新增/编辑/删除分类；删除后其下任务回到未分类（任务保留）',
      '「自定义字段」按项目定义文本/数字/日期/单选字段与选项；被任务引用的选项禁止硬删',
      '「循环任务」按频率或 cron 表达式定时生成任务副本（标题自动带日期后缀）',
      '「历史版本（历史资产）」把项目整体沉淀为快照，可恢复或归档删除；测试资产随之转只读快照',
      '「归档」批量还原或彻底删除已归档的任务与计划；「测试资产」sheet 按归档批次展示地图/草稿/任务/运行统计，可恢复项目或仅彻底删除测试资产',
      '「记忆管理」按产品标签查看长期记忆，支持列表/图谱、待确认队列、覆盖度与召回评估',
      '「数据迁移」导出单个 JSON 备份，导入可选合并/保留/覆盖三种策略',
      '「数据库维护」对任意业务表在线增删改查、批量删除、CSV/JSON 导入导出并查看表结构',
    ],
    tips: [
      '循环任务由服务端在启动时与每小时 tick 检查到期生成',
      '历史版本沉淀后项目名被占用：新建同名项目会被拒绝；沉淀不删除任何数据',
      '覆盖导入会清空并替换全部数据，不可恢复；导入在单事务内完成，失败自动回滚',
      '数据库维护的危险操作需输入确认码 CONFIRM_DELETE，表名/列名经白名单校验',
      '彻底删除测试资产不触碰任务/计划/PRD/手工用例；归档是软删除区，历史版本是项目级组织过程资产',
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
    name: '设置 · API 令牌 / SonarQube / JMeter / Jenkins',
    overview: '外部脚本凭据与三条质量/交付工具链的环境配置；四者的共同约定是「配置与运行分离」——环境只在设置页维护，会话在卡片里调。',
    steps: [
      '「API 令牌」新建命名凭据并选择只读或读写范围；明文仅在创建时展示一次，可停用或撤销',
      '「SonarQube」填写服务器地址、认证 Token（加密、脱敏、查看需二次确认并留审计）、扫描器路径与各项目 projectKey;连接测试可分别校验服务器 / 扫描器 / 项目键',
      '「JMeter」填写 JMeter 路径、JAVA_HOME、默认执行模式、沙箱默认开关/端口/工作目录、默认线程档与配置文件路径；右栏展示探测结果（版本、脚本数、端口占用）',
      '「Jenkins」填写地址、用户名、API Token、节点标签、Job 前缀、工作目录、默认分支、超时与轮询间隔；四项探针全部通过才算「已连接」',
      '保存环境设置只刷新未被会话覆盖的卡片默认值；运行中的 run 使用启动时冻结的配置快照',
    ],
    tips: [
      '只读 API 令牌仅放行 GET（写操作返回 403），适合看板/统计类脚本；回写结论的 Agent 需可写令牌',
      'Sonar Token 权限给「执行分析 + 浏览」即可，不需要项目管理员；扫描基于提交快照，不 checkout',
      'JMeter 配置写 app_settings，不改 jmeter-config.yml；yml 里的线程档/门禁/错误码只读展示',
      'Jenkins Token 权限按「Job 创建/配置/构建 + 节点读取」最小授权；CSRF 已开启时客户端会带 crumb',
    ],
  },
  {
    name: '设置 · 运维与诊断',
    overview: '监督与审计、派发策略、内网穿透与日志四个排障页签。',
    steps: [
      '「监督与审计」查看监督器状态（熔断开关 / tick 周期 / token 预算 / 活跃与停滞会话）、最近决策与审计记录，可调整中继与运行参数',
      '「派发策略」配置自动派发：开启开关、选默认通道（自动 / 仅 CodeBuddy 网关 B0 / 仅豆包 CLI C）、绑定两条通道各自的工具，再设触发方式（就绪标记后 / 定时扫描）、扫描间隔、冷却窗口、每轮上限、最大尝试与审计保留天数',
      '「候选预览」先看本轮会派给谁；「试运行」完整走一遍但不真实提交；确认无误再点「运行」按每轮上限串行提交，避免压垮网关',
      '项目范围为空表示不启用派发；通道旁的连接测试只探测 health / auth，不发送真实任务',
      '「内网穿透」配置 provider 与访问令牌，启动后获得公网 URL',
      '「日志」按级别与来源筛选、暂停/继续、清空，并可调整轮询间隔',
    ],
    tips: [
      '已配置访问令牌时所有 /api 数据接口需携带 X-Access-Token',
      '打包版使用端口 39877，开发版 39876',
      '监督器熔断关闭时不产生就绪任务，拉取接口返回空',
      '自动派发链路永不执行人工确认（硬边界）：人工确认只能在任务详情手动触发；试运行不写任务状态，可放心核对候选集',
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
    overview: '全局命令面板：一次请求统一搜索任务与 Run，并直达 6 个一级入口下的全部页面与设置页签；空查询优先页面/项目/提示词直达。',
    steps: [
      '按 Ctrl/Cmd+K 或 Shift+F 打开（Esc 关闭）；Ctrl/Cmd+F 只聚焦当前页搜索框，不再打开面板',
      '输入关键字：任务按标题/编号/正文/处理结果/AI 摘要匹配，Run 按会话 ID/平台/阶段/关联任务匹配；精确标题或编号 > 前缀 > 包含 > 最近更新排序',
      '支持 type:task/run/all、status:/priority:/project: 语法；非法语法降级全文并给出原因；输入 180ms 防抖，迟到响应自动丢弃',
      '↑↓ 选择、Enter 执行（跳转页面并自动定位）、Esc 关闭；任务/项目直达，Run 定位执行会话或关联任务',
      '设置页签从 settingsTabs.ts 单源生成，新增 JMeter / Jenkins 会自动出现在面板里',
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
      '测试与 CI/CD 目前为桌面端优先，移动端只提供查看入口',
    ],
  },
  {
    name: '主题、无障碍与离线',
    overview: '主题与语义 Token 统一管理，浅色/深色/跟随系统均可读；移动端弱网或断网时先把内容存本地草稿。',
    steps: [
      '设置 → 通用选择浅色 / 深色 / 跟随系统，或一键应用主题预设（默认浅色、默认深色、海洋、北欧、日暮、玫瑰）并微调强调色',
      '主题切换只改语义 Token，页面不直接引用原始色阶；字号档位与界面语言即时生效',
      '移动端按视口自动加载（或 URL 加 ?m=1 强制）；随手记支持文本/语音/模板/图片，≤3 步建任务',
      '断网提交失败时自动存为本地草稿，顶栏显示「离线」与「待同步 N」；恢复网络后自动 flush，成功后角标即时归零',
      '无障碍：键盘 Tab 可达主导航与关键路径，焦点环 2px；关键页面 axe WCAG 2 A/AA 无 serious/critical',
    ],
    tips: [
      '草稿只存本机，换设备或清浏览器数据会丢失；重要内容恢复网络后确认「待同步」已清零',
      '高对比主题当前可由测试侧验证，设置页尚未暴露为可选档位；浅色/深色/跟随系统已对用户开放',
      '主题切换不得闪白；原生壳标题栏/托盘/系统强调色使用同一语义 Token',
    ],
  },
];

/** MCP 工具：与 server/src/mcp/server.ts（73）与 perfTools.ts（6）共 79 个注册工具对齐（参数前 * 为必填） */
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
  {
    group: '测试执行（21）',
    tools: [
      { name: 'mtask_test_get_context', title: '拉取测试上下文', desc: '返回任务/地图节点/验收/环境/最近失败历史；响应 ≤8KB，敏感字段脱敏；需 test:read', params: '*testType（ui / performance）；taskNo / taskId；includeHistory' },
      { name: 'mtask_test_list_ready', title: '列出可领取测试任务', desc: '仅返回已确认、todo、未归档、同 testType 且无活跃 run 的任务；需 test:read', params: '*testType；projectId / granularity（menu/page/function/scenario） / platform / limit' },
      { name: 'mtask_test_claim', title: '领取测试任务', desc: '事务原子领取并创建 running run（默认租约 90 分钟）；只改 ai_state=running，不改 status；重复领取 409；需 test:write', params: '*taskNo；*testType；*platform；*sessionId；leaseMinutes' },
      { name: 'mtask_test_report_run', title: '上报运行进度', desc: '回写状态/阶段/进度/心跳/计数/性能指标；只接受 running / optimizing / failed / blocked；需 test:write', params: '*runId；*testType；*status；phase / pct / counts / metrics / model / tokens / cost / summary' },
      { name: 'mtask_test_append_step', title: '追加步骤', desc: '回写动作/断言/观察/修复/产物步骤；同 run 的 seq 唯一，重复覆盖；终态 run 不可写；需 test:write', params: '*runId；*testType；*seq；*kind；*status；*title；expected / actual / durationMs / screenshotPath' },
      { name: 'mtask_test_attach_evidence', title: '挂证据', desc: '挂截图/录屏/日志/trace；传 path（工作空间或数据目录内，≤50MB）或 url；可按 stepSeq 关联；需 test:write', params: '*runId；*testType；*kind（image/video/log/trace/html/other）；stepSeq / path / url / caption' },
      { name: 'mtask_test_finish_run', title: '运行收口', desc: '写 run 终态/计数/指标，更新任务汇总与节点健康度；failed 不改任务状态；质量门通过且 auto_complete_on_pass 才置 done；需 test:write', params: '*runId；*testType；*status（passed/failed/blocked/aborted）；counts / metrics / durationMs / optimizeRounds / summary / qualityScore / metricsIncomplete' },
      { name: 'mtask_test_abort_run', title: '中止运行', desc: '仅显式中止产生 aborted；保留已回写指标，不改任务业务状态；需 test:write', params: '*runId；*testType；reason' },
      { name: 'mtask_test_run_timeline', title: '读取运行时间线', desc: '按 seq 升序返回步骤及关联证据（详情页/CLI 复核）；需 test:read', params: '*runId；*testType' },
      { name: 'mtask_test_create_issue', title: '失败转缺陷', desc: '失败/阻塞/终止 run 按 stepSeq 生成缺陷；createTask=true 在项目内建缺陷任务；同 (run,step) 幂等；需 test:write', params: '*runId；*testType；*title；stepSeq / severity（P0-P3） / detail / createTask' },
      { name: 'mtask_test_update_issue', title: '更新缺陷状态', desc: 'open → fixing → fixed → verified / wontfix；verified 必须带 passed 回归 run，回归失败自动 reopen；需 test:write', params: '*issueId；*testType；*status；regressionRunId' },
      { name: 'mtask_test_build_perf_map', title: '生成性能地图', desc: '从 OpenAPI/APM/人工录入的 service/api/transaction 证据生成 draft 地图；无证据节点标 needs_review 不可发布；需 test:write', params: '*projectId；*nodes[]（level/title/environment/method/path/sourceRefs…）；productKey / publish' },
      { name: 'mtask_test_validate_perf_map', title: '校验性能地图', desc: '返回层级/method/path/事务/证据/指纹逐项错误；无错误才可发布；需 test:write', params: '*mapId' },
      { name: 'mtask_test_publish_perf_map', title: '发布性能地图', desc: '校验通过后发布并保证同 scope 仅一个 active；无证据/层级错误返回 TEST_422_PERF_MAP；需 test:write', params: '*mapId' },
      { name: 'mtask_test_validate_scenario', title: '校验性能场景', desc: '逐字段校验环境/负载/并发/时长/爬坡/思考时间/数据集/阈值/指纹；失败返回 field/code/message；需 test:write', params: '*mapId；*name；*environment；*loadModel（constant/ramp/step/spike）；serviceNodeId / apiNodeId / transactionNodeId / concurrency / durationSec / rampUpSec / thinkTimeMs / datasetJson / thresholdsJson / fingerprint' },
      { name: 'mtask_test_create_scenario', title: '创建性能场景', desc: '校验通过后创建 draft 场景（同 map/env/fingerprint 幂等）；createTask 仅对已发布场景生效；需 test:write', params: '同 validate_scenario 字段；createTask' },
      { name: 'mtask_test_publish_scenario', title: '发布性能场景', desc: '发布前重新校验配置与指纹；仅 published 场景可生成任务/被领取；需 test:write', params: '*scenarioId；createTask' },
      { name: 'mtask_test_list_scenarios', title: '列出性能场景', desc: '按项目/地图/状态筛选场景；需 test:read', params: 'projectId / mapId / status（draft/published/archived）' },
      { name: 'mtask_test_list_run_reports', title: '列出运行报告', desc: '查看性能 run 的 pending / ready / failed 报告；需 test:read', params: '*runId；*testType' },
      { name: 'mtask_test_create_run_report', title: '创建运行报告', desc: '终态性能 run 创建 html/json/csv/md 报告；同 run+format 已有 pending/ready 幂等；失败可重试；需 test:write', params: '*runId；*testType；format' },
      { name: 'mtask_test_retry_run_report', title: '重试运行报告', desc: 'failed 报告重试为 pending 并重新生成；ready/pending 幂等直返；不改 run 终态/指标；需 test:write', params: '*reportId；*testType' },
    ],
  },
  {
    group: '性能压测（6）',
    tools: [
      { name: 'mtask_perf_env', title: '压测环境探测', desc: '读取项目压测环境（Java/JMeter/Python、JMX 清单、沙箱与 busyBy），只读；需有效 token', params: '*projectId；force（跳过 60s 缓存）' },
      { name: 'mtask_perf_run_start', title: '发起压测 run', desc: '按项目/目标地址/JMX/线程档发起一次 run，返回 runId；与卡片同一份 run 记录；写权限', params: '*projectId；*targetBaseUrl；*scenario；*jmxPath；*threads；*durationSec；rampSec / mode / sandbox / auth / gate / baselineRunId / taskId' },
      { name: 'mtask_perf_run_status', title: '压测 run 状态', desc: '返回状态/阶段/最近总览指标/门禁/中止视图；与卡片同一份记录', params: '*runId' },
      { name: 'mtask_perf_run_report', title: '压测 run 结论', desc: '返回总览/关键端点/全端点/门禁/结论声明/基线/资源；与卡片结论同源', params: '*runId' },
      { name: 'mtask_perf_run_abort', title: '中止压测 run', desc: '发出中止请求并返回回执；确认需 aborted 帧或状态轮询，不提前宣称已回收；写权限', params: '*runId' },
      { name: 'mtask_perf_issue_writeback', title: '压测缺陷回写', desc: '把 run 的真实缺陷按码分布回写为待办，7 天内同指纹去重；写权限', params: '*runId；codes / max' },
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

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '12px 0 4px' }}>权限范围</div>
      <FieldTable head={['凭据', '可调用', '说明']} rows={[
        ['主令牌 / 未开启令牌', '全部工具', '本地单机默认形态；开启访问令牌后必须带 X-Access-Token'],
        ['命名凭据 · 只读', '读类工具（get/list/query/timeline）', '写类返回 403；测试/压测读类同样放行'],
        ['命名凭据 · 读写', '全部工具', '回写结论、领取任务、发起压测需可写凭据'],
        ['测试作用域', 'test:read / test:write / test:admin', 'mtask_test_* 与 mtask_perf_* 写操作需 test:write 或 admin，越权返回 TEST_403_SCOPE'],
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
        ['TEST_403_SCOPE', '测试作用域不足', 'mtask_test_* / mtask_perf_* 写操作缺少 test:write 或 test:admin'],
        ['TEST_422_*', '校验未通过', '地图/场景校验失败或未发布就生成任务，按返回 errors 逐项修复'],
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

/** JMeter 环境配置（设置 → JMeter，写 app_settings；不改 jmeter-config.yml） */
const JMETER_FIELDS: string[][] = [
  ['projectId', 'string', '按项目', '探测与配置的上下文项目；决定配置文件路径与脚本目录'],
  ['jmeterPath', 'string', '可选', 'JMeter 可执行文件或安装目录；留空按 PATH 探测'],
  ['javaHome', 'string', '可选', 'JAVA_HOME；缺失时 auto 模式会回退 Python 回放引擎'],
  ['defaultMode', 'string', '可选', 'auto（默认） / jmeter（强制原生） / python_replay（强制回放）'],
  ['sandboxEnabled', 'boolean', '可选', '沙箱默认开关；开启后使用独立端口与工作目录'],
  ['sandboxPort', 'number', '可选', '沙箱默认端口（须与 dev / 生产三分，如 8011 / 3000 / 8001）'],
  ['sandboxCwd', 'string', '可选', '沙箱工作目录'],
  ['defaultProfile', 'string', '可选', '默认线程档：smoke / load10 / load50 / load100'],
  ['configPath', 'string', '可选', 'jmeter-config.yml 路径；线程档、门禁、错误码、端点组以该文件为只读默认值'],
];

/** Jenkins 环境配置（设置 → Jenkins，Token 密文落库 + 四项探针） */
const JENKINS_FIELDS: string[][] = [
  ['url', 'string', '必填', 'Jenkins 地址（http(s)://…）；去尾斜杠，禁止内嵌账号密码'],
  ['username', 'string', '视实例', '与 API Token 同时必填，或同时留空（匿名实例）'],
  ['token', 'string', '视实例', 'API Token（AES-256-GCM 密文落库，界面只显示掩码；留空=不改动）'],
  ['nodeLabel', 'string', '可选', '对应 agent { label }；留空用控制器默认节点'],
  ['jobPrefix', 'string', '可选', 'Job 名称前缀，默认 MTask-；仅字母数字 - _，长度 ≤20'],
  ['workspaceRoot', 'string', '可选', 'Agent 工作目录根（Windows 绝对路径），保存时统一正斜杠'],
  ['defaultBranch', 'string', '可选', '默认分支，默认 main'],
  ['timeoutSec', 'number', '可选', '请求超时 30–3600 秒，默认 600'],
  ['pollIntervalSec', 'number', '可选', '构建轮询间隔 3–30 秒，默认 5'],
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

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '16px 0 4px' }}>5 · 测试与压测 Agent 接入</div>
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 6 }}>
        测试执行与压测各自有独立技能包与工具组：<code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>skills/mtask-test</code> 驱动 UI / 性能自动化闭环，
        <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>mtask_perf_*</code> 直接操作能力中心同一份压测 run。
      </div>
      <FieldTable head={['阶段', '推荐工具', '说明']} rows={[
        ['取上下文', 'mtask_test_get_context', '任务 / 地图节点 / 验收 / 环境 / 最近 3 条失败历史；≤8KB 且脱敏'],
        ['领取', 'mtask_test_list_ready → mtask_test_claim', '原子领取并创建 running run（默认租约 90 分钟）；重复领取 409'],
        ['执行上报', 'mtask_test_report_run / append_step / attach_evidence', '写阶段、进度、心跳与步骤；证据限工作空间或数据目录内 ≤50MB'],
        ['收口', 'mtask_test_finish_run', '写终态与指标并回写节点健康度；failed 不改任务状态'],
        ['缺陷回归', 'mtask_test_create_issue → mtask_test_update_issue', 'fixed 自动生成回归草稿；verified 必须挂 passed 回归 run'],
        ['压测', 'mtask_perf_env → run_start → run_status / run_report → run_abort / issue_writeback', '与卡片同一份 perf_runs，不另建执行或结论口径'],
      ]} />
      <div style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)' }}>
        权限按 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>test:read</code> / <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>test:write</code> / <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>test:admin</code> 校验，越权返回 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>TEST_403_SCOPE</code>。硬规则：终态 run 不可再写步骤、轨迹不伪造通过率、<strong>严禁 sqlite 直写</strong>。
      </div>

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '16px 0 4px' }}>6 · 跨平台兼容与配置要点</div>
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
        样例标注 JSONC，含 <code style={{ background: 'var(--code-bg)', padding: '1px 4px', borderRadius: 4 }}>{'//'}</code> 说明注释；点代码块右上角「复制」会自动去除注释，得到可直接使用的 JSON。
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

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '14px 0 4px' }}>JMeter 配置（设置 → JMeter）</div>
      <FieldTable head={['字段', '类型', '必填', '说明']} rows={JMETER_FIELDS} />
      <Code lang="说明" title="探测与边界" code={`· 右栏探测结果：JMeter 版本 / Java 版本 / 模式 / 脚本目录与数量 / 沙箱端口占用 / 最近探测时间
· 保存只写 app_settings，不回写 jmeter-config.yml；yml 的线程档、门禁、错误码、端点组为只读默认值
· 运行中的 run 使用启动时冻结的配置快照，设置变更不污染进行中的压测`} />

      <div style={{ fontWeight: 600, fontSize: 'var(--fs-l)', margin: '14px 0 4px' }}>Jenkins 配置（设置 → Jenkins）</div>
      <FieldTable head={['字段', '类型', '必填', '说明']} rows={JENKINS_FIELDS} />
      <Code lang="说明" title="四项探针与门禁" code={`· 探针：服务器版本（/api/json）/ 认证与权限（/me/api/json）/ 节点可用（/computer/api/json）/ CSRF（/crumbIssuer）
· configured 与 healthy 分离：四项 4/4 通过且配置指纹未变才算 healthy；任一项失败仍可保存，但 Job 写操作全禁用
· 连接测试使用草稿值，不必先保存；修改任一字段立即使原探针结果失效
· Token 查看原文需二次确认并写审计；日志输出前对 token/password/secret 脱敏`} />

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
    ['2', '配置模型', '「AI 控制台 → 模型」新增 AI 配置并按「配置样例」填写 endpoint/模型/密钥，测试连接通过后再使用。'],
    ['3', '需求与计划', '「项目 → 能力中心 → 从 PRD 导入项目计划」拆 WBS 与需求矩阵，或在「项目 → 计划」手工建计划与依赖；零散需求先放「项目 → 需求 → 通用需求」。'],
    ['4', 'AI 处理任务', '任务页触发 AI 分类/美化，或加入「AI 控制台 → 队列」按序分发；异步平台由后台轮询收口。'],
    ['5', '结果审阅与回写', '队列行展开审阅并「采纳」；把处理结论回传任务「处理结果」并显式回写 AI 状态。'],
    ['6', 'Git 回写与验证', '提交代码后用 mtask_link_git_commit 回写提交 ID；验证通过后任务标 done+verified。'],
    ['7', '生成测试地图', '「测试 → 测试地图」新建分析生成 UI 或性能地图，人工校正后用 active 版本拆分；性能类型先补节点证据再发布。'],
    ['8', '拆分并执行测试', '「测试 → 测试任务」选地图与粒度生成草稿 → 审查 → 预检 → 确认生成任务；Agent 用 mtask_test_claim 领取执行并上报，结果在「测试运行」与任务监控查看。'],
    ['9', '性能与交付检查', '「能力中心 → JMeter 性能测试」跑分阶段压测并回写缺陷；「能力中心 → Sonar 质量扫描」查高危问题；「项目 → CI/CD」用 Jenkins 卡建流水线并在 CI/CD 页观察构建。'],
    ['10', '报表、沉淀与归档', '「项目 → 能力中心」生成周报/月报、启动会 PPT、阶段总结；项目收口后沉淀为「历史版本（历史资产）」；任务、计划与测试资产归档后可在「设置 → 归档」还原或彻底删除。'],
  ];
  return (
    <div style={{ maxWidth: 720 }}>
      <p style={{ fontSize: 'var(--fs-m)', color: 'var(--text-secondary)', marginBottom: 12 }}>
        一条贯穿主流程的路径：从需求到任务、交给 AI 执行、回写提交，再走「测试地图 → 拆分 → 执行 → 缺陷回归」与交付检查，最后沉淀归档。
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
            placeholder={sub === 'features' ? '搜索功能模块（如：测试地图 / JMeter / Jenkins / 队列 / 移动端）' : '搜索工具名或参数（如：mtask_test_claim）'}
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
