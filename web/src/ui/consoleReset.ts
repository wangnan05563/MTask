/**
 * T01042：AI 工作台「重置」共享逻辑——控制台侧与卡片侧复用同一清空核心（DRY）。
 *
 * 覆盖范围（与 AI 控制台重置按钮等效）：
 *  1. 后端持久化分析任务全清（DELETE /console-jobs）
 *  2. 各能力运行态/产物 store：AI 周报流（reportStream）、原始需求生成 PRD（prdGenStore）、
 *     项目/PRD 导入（aiImportStore）——运行中先中止再重置
 *  3. 关联草稿产物（sessionStorage 产物键；用户偏好如模型选择/周期/格式保留）
 *  4. 广播 CONSOLE_RESET_EVENT——挂载中的 AI 控制台据此同步重置本地状态（任务列表/聚焦 tab/类别）
 *
 * 组件本地 state 不在本模块操作（由调用方/事件监听方自理）；二次确认与加载态属 UI 层，由调用方实现。
 */
import { api } from '../api/client';
import { reportStream } from '../reportStream';
import { prdGenStore } from '../stores/prdGenStore';
import { testCaseGenStore } from '../stores/testCaseGenStore'; // T01491：从 PRD 生成测试用例运行态
import { kickoffPptStore } from '../stores/kickoffPptStore'; // T02109：项目启动会 PPT 逐页装配运行态
import { summaryPptStore } from '../stores/summaryPptStore'; // T02857：阶段性总结汇报 PPT 运行态
import { codeReviewLectureStore } from '../stores/codeReviewLectureStore'; // T02872：代码评审讲稿运行态
import { aiImportStore } from '../stores/aiImportStore';
import { clearSessionState } from './session';

/** 重置广播事件名：AI 控制台挂载时监听，收到后重置本地 state */
export const CONSOLE_RESET_EVENT = 'mtask:console-reset';

/** 关联草稿产物键（sessionStorage）——仅产物/结论类；用户偏好（模型/周期/格式/模板）不清 */
const ARTIFACT_SESSION_KEYS = [
  'prdGen.conclusion', // PrdGenPanel PRD_CONCL_KEY
  'tcgen.draft', // TestCaseGenPanel 草稿快照（§8.7：重置控制台/卡片侧连带清空）
  'kickoff.outline', // KickoffPptPanel 大纲编辑稿（T02109：与 store 运行态同源，重置后不回灌）
  'summaryPpt.outline', // SummaryPptPanel 大纲编辑稿（T02857：同上）
  'summaryPpt.outlineScope', // SummaryPptPanel 大纲对应的周期/范围签名（重置后不能让旧草稿「看似有效」）
  'plan.showPrd', // PrdGenPanel 联动的 PRD 管理视图开关
] as const;

/** 读取 PRD 导入面板当前选中的目标项目（重置前先拿，随后项目键会被清空） */
function selectedPrdImportProject(): string | null {
  try {
    const raw = sessionStorage.getItem('prd-import.project');
    if (!raw) return null;
    const id: unknown = JSON.parse(raw);
    // 只对真实项目清服务端失败片；「收集箱」等特殊 scope 没有 prd_parse_failures 语义
    return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      ? id
      : null;
  } catch {
    return null;
  }
}

/** 清掉 PRD 解析失败片索引（服务端临时态）——否则重新选同一项目时会被「恢复上次失败片」读回旧数据 */
async function purgePrdParseFailures(projectId: string): Promise<void> {
  const r = await api.get<{ items?: Array<{ id?: string }> }>(
    `/plans/prd-parse-failures?projectId=${encodeURIComponent(projectId)}`,
  );
  const ids = (r.items ?? []).map((x) => x.id).filter((x): x is string => Boolean(x));
  if (ids.length > 0) await api.del('/plans/prd-parse-failures', { ids });
}

/** 清空 sessionStorage 产物键（逐键 try/catch，隐私模式等异常不影响其余清理） */
function clearArtifactSession(): void {
  // T06509：PRD 导入的会话键统一按前缀清，避免以后新增子状态时再漏一个键。
  // 走 clearSessionState 而非直接 removeItem，挂载中的 useSessionState 才能同步回初始值。
  const prdKeys: string[] = [];
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k?.startsWith('prd-import.')) prdKeys.push(k);
    }
  } catch { /* 忽略 */ }
  for (const k of prdKeys) {
    try { clearSessionState(k); } catch { /* 忽略 */ }
  }
  for (const k of ARTIFACT_SESSION_KEYS) {
    try { clearSessionState(k); } catch { /* 忽略 */ }
  }
}

/**
 * 重置 AI 工作台产物（控制台任务 + 三能力运行态 + 草稿产物），并广播重置事件。
 * 幂等：无产物时重复调用安全；后端清理失败不阻断本地清理（残留由下次重置兜底，与既有 resetConsole 口径一致）。
 */
export async function resetWorkbenchArtifacts(): Promise<{ ok: boolean; error?: string }> {
  try {
    // 1. 后端持久化分析任务全清（失败不阻断：本地状态照清，残留由下次重置兜底）
    await api.del('/console-jobs').catch(() => { /* 清空失败兜底 */ });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  // 2. 各能力 store：运行中先中止（停止进行中的请求/流），再重置为初始态
  try { reportStream.abort(); } catch { /* 幂等 */ }
  try { prdGenStore.abort(); } catch { /* 幂等 */ }
  try { testCaseGenStore.abort(); } catch { /* 幂等 */ }
  try { kickoffPptStore.abort(); } catch { /* 幂等 */ }
  try { summaryPptStore.abort(); } catch { /* 幂等 */ }
  try { codeReviewLectureStore.abort(); } catch { /* 幂等 */ }
  // T06509：PRD 解析是长请求，reset 只清状态不会中断网络；先按取消句柄真正 abort，
  // 再 reset 递增轮次，旧响应回来时按轮次丢弃，避免重置后又被旧结果填回。
  try { aiImportStore.cancelByUser(); } catch { /* 幂等 */ }
  try { aiImportStore.reset('plan'); } catch { /* 幂等 */ }
  // T06509：PRD 解析失败片是服务端临时态；重置时一并清掉，避免重新选同一项目又被恢复接口填回旧数据
  const prdProjectId = selectedPrdImportProject();
  if (prdProjectId) {
    try { await purgePrdParseFailures(prdProjectId); } catch { /* 失败不阻断本地清理 */ }
  }
  // 3. 草稿产物
  clearArtifactSession();
  // 4. 广播：挂载中的 AI 控制台同步重置本地 state
  try { globalThis.dispatchEvent(new CustomEvent(CONSOLE_RESET_EVENT)); } catch { /* 忽略 */ }
  return { ok: true };
}

/** 二次确认统一文案（控制台侧 / 卡片侧共用基调） */
export const RESET_CONFIRM_CONSOLE = '重置控制台将清空全部分析任务、各能力运行状态与关联草稿产物，不可恢复。确定继续？';
export const RESET_CONFIRM_CARD = '重置将清空控制台任务、该能力的运行状态与关联草稿产物，不可恢复。确定继续？';
