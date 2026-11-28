/**
 * T06650（PRD §6.7 / AC-06、AC-07、AC-17）：性能压测错误码单源 + 可执行提示。
 *
 * 所有错误码只在这里维护「标题 / 默认提示 / 处置动作」，阶段机、路由与前端都读同一份；
 * 不在各服务里各写一句文案，避免同一码在不同出口给出互相矛盾的下一步。
 * 本文件是纯函数，不依赖数据库与阶段机，便于门禁独立覆盖。
 */

export type PerfErrorSeverity = 'error' | 'warn';

export interface PerfErrorSpec {
  readonly code: string;
  readonly title: string;
  readonly hint: string;
  readonly action?: string;
  readonly severity: PerfErrorSeverity;
}

/** 错误码目录：覆盖 PRD §6.7 表内全部条目 + 发起/读取类 4xx。 */
export const PERF_ERROR_SPECS: Record<string, PerfErrorSpec> = {
  PERF_ENV_MISSING: {
    code: 'PERF_ENV_MISSING', title: '压测环境缺失', severity: 'error',
    hint: '未找到 Java/JMeter。可切换 auto 用内置回放引擎等价重放，或去设置页配置路径。', action: '去设置页配置 JMeter / JAVA_HOME',
  },
  PERF_TARGET_UNREACHABLE: {
    code: 'PERF_TARGET_UNREACHABLE', title: '目标不可达', severity: 'error',
    hint: '目标地址不可达（健康探针连续失败）。确认服务已启动，或开启沙箱由 MTask 拉起。', action: '检查目标服务 / 开启沙箱',
  },
  PERF_JMX_UNSUPPORTED: {
    code: 'PERF_JMX_UNSUPPORTED', title: '脚本含不支持的采样器', severity: 'error',
    hint: '脚本含 WebSocket/JSR223 采样器，回放引擎不支持；请改用 jmeter 模式或裁剪脚本。', action: '改用原生 JMeter 或裁剪 JMX',
  },
  PERF_JMX_INVALID: {
    code: 'PERF_JMX_INVALID', title: 'JMX 结构不合法', severity: 'error',
    hint: 'JMX 缺少 TestPlan / hashTree 配对失败；请用 JMeter 重新保存合法脚本。', action: '重新保存 JMX',
  },
  PERF_RATE_LIMITED: {
    code: 'PERF_RATE_LIMITED', title: '目标限流未关闭', severity: 'error',
    hint: '压测数据将被污染，已中止；请临时放行目标限流后重试。', action: '临时放行限流后重试',
  },
  PERF_SAMPLE_LOW: {
    code: 'PERF_SAMPLE_LOW', title: '有效样本不足', severity: 'error',
    hint: '可能登录瞬态失败或被中断；已自动重跑一次仍不足。请检查登录态、目标可达性与 min_output_lines。', action: '检查登录态 / 调低 min_output_lines 后重跑',
  },
  PERF_SANDBOX_FAILED: {
    code: 'PERF_SANDBOX_FAILED', title: '沙箱起服失败', severity: 'error',
    hint: '请换一个沙箱端口，或先停掉占用端口的旧实例；确认端口与 dev/生产三分。', action: '更换沙箱端口 / 停旧实例',
  },
  PERF_409_RUN_BUSY: {
    code: 'PERF_409_RUN_BUSY', title: '已有压测在跑', severity: 'warn',
    hint: '上限内不排队，避免两个压测同时打满目标；请等待当前 run 结束后再发起。', action: '等待当前 run 结束',
  },
  PERF_IO_FAILED: {
    code: 'PERF_IO_FAILED', title: '结果写入失败', severity: 'error',
    hint: '检查磁盘剩余空间；HTML 报告额外占用，可先只跑 -l 不带报告。', action: '清理磁盘 / 去掉 HTML 报告',
  },
  PERF_AGGREGATE_FAILED: {
    code: 'PERF_AGGREGATE_FAILED', title: '聚合失败', severity: 'error',
    hint: '样本文件缺失或截断；可重跑，或先只跑 -l 保留原始样本再聚合。', action: '保留原始样本后重跑',
  },
  PERF_RUN_STALE: {
    code: 'PERF_RUN_STALE', title: '运行超时被回收', severity: 'warn',
    hint: '本轮超 30 分钟未心跳，服务端已回收为 failed；请刷新核对进程与端口状态。', action: '刷新进程 / 端口状态',
  },
  PERF_409_NOT_FINISHED: {
    code: 'PERF_409_NOT_FINISHED', title: '压测尚未结束', severity: 'warn',
    hint: '等待阶段⑦报告完成后再查看结果。', action: '等待报告完成',
  },
  PERF_409_NO_REPORT: {
    code: 'PERF_409_NO_REPORT', title: '本轮失败，不提供报告下载', severity: 'warn',
    hint: '先按错误提示处置失败原因并重跑；失败轮次不产出可下载报告，避免把污染数据当结论。', action: '按错误提示处置后重跑',
  },
  PERF_RUN_FAILED: {
    code: 'PERF_RUN_FAILED', title: '压测失败', severity: 'error',
    hint: '查看阶段日志定位失败原因；处置后重跑。', action: '查看阶段日志',
  },
  PERF_400_CONFIRM_REQUIRED: {
    code: 'PERF_400_CONFIRM_REQUIRED', title: '需要二次确认', severity: 'warn',
    hint: '沙箱关闭的写场景必须确认后重试；取消则不发起、不写审计。', action: '确认写目标实例',
  },
  PERF_400_SANDBOX_PORT_COLLISION: {
    code: 'PERF_400_SANDBOX_PORT_COLLISION', title: '沙箱端口冲突', severity: 'warn',
    hint: '沙箱端口必须与 dev/生产三分；请换一个端口后重试。', action: '更换沙箱端口',
  },
  PERF_404_RUN: {
    code: 'PERF_404_RUN', title: '压测运行不存在', severity: 'warn',
    hint: '请检查 runId，或到历史列表重新选择。', action: '到历史列表重新选择',
  },
  PERF_409_PROJECT_READONLY: {
    code: 'PERF_409_PROJECT_READONLY', title: '项目已沉淀/归档，性能历史只读', severity: 'warn',
    hint: '该项目的性能 run 与报告随历史资产保留，但不能发起压测或回写缺陷；恢复项目到活跃态后再操作。', action: '恢复项目到活跃态',
  },
};

export interface PerfErrorDetail {
  readonly code: string;
  readonly message: string;
  readonly hint: string;
  readonly stage?: string;
  readonly detail?: string;
}

/** 未知码也给出兜底提示，前端不会出现只有码没有下一步的死胡同。 */
export function perfErrorSpec(code: string | null | undefined): PerfErrorSpec {
  const key = String(code ?? '').trim();
  return PERF_ERROR_SPECS[key] ?? {
    code: key || 'PERF_RUN_FAILED',
    title: '压测失败',
    hint: '查看阶段日志与服务端日志定位原因；处置后重跑。',
    action: '查看阶段日志',
    severity: 'error',
  };
}

export function perfErrorHint(code: string | null | undefined): string {
  return perfErrorSpec(code).hint;
}

/** AC-06：preflight 突发探测 / smoke 运行中命中 429，文案必须带突发数与 429 数。 */
export function rateLimitedFailure(stage: 'preflight' | 'smoke', burstCount: number, hits429: number): PerfErrorDetail {
  const burst = Math.max(0, Math.trunc(burstCount));
  const hits = Math.max(0, Math.trunc(hits429));
  const where = stage === 'preflight' ? '预检突发探测' : '冒烟正式采样';
  return {
    code: 'PERF_RATE_LIMITED',
    stage,
    message: `限流未真正关闭（${where}突发 ${burst} 次出现 ${hits} 个 429）。压测数据将被污染，已中止；请临时放行后重试。`,
    hint: perfErrorHint('PERF_RATE_LIMITED'),
    detail: `stage=${stage}; burst=${burst}; http429=${hits}`,
  };
}

/** AC-07：冒烟样本 < min 自动重跑一次，仍不足才报本码；文案必须带实际样本数。 */
export function sampleLowFailure(samples: number, minOutputLines: number, retried = true): PerfErrorDetail {
  const n = Math.max(0, Math.trunc(samples));
  const min = Math.max(1, Math.trunc(minOutputLines));
  return {
    code: 'PERF_SAMPLE_LOW',
    stage: 'smoke',
    message: `有效样本不足（${n} < ${min}），可能登录瞬态失败或被中断；${retried ? '已自动重跑一次，仍不足' : '未达到最小样本数'}。`,
    hint: perfErrorHint('PERF_SAMPLE_LOW'),
    detail: `stage=smoke; samples=${n}; min_output_lines=${min}; retried=${retried ? 1 : 0}`,
  };
}

/** AC-17：沙箱端口被非本次实例占用，必须给 pid 与处置建议。 */
export function sandboxFailedFailure(port: number, pid: number | null, attempts: number): PerfErrorDetail {
  const p = Math.max(1, Math.trunc(port));
  const n = Math.max(0, Math.trunc(attempts));
  const owner = pid && pid > 0 ? `（pid ${pid}）` : '';
  return {
    code: 'PERF_SANDBOX_FAILED',
    stage: 'sandbox',
    message: `沙箱端口 ${p} 被非本次拉起的进程占用${owner}。已尝试清理 ${n} 次；请换端口或先停旧实例。`,
    hint: perfErrorHint('PERF_SANDBOX_FAILED'),
    detail: `stage=sandbox; port=${p}; pid=${pid ?? 'unknown'}; attempts=${n}`,
  };
}

export function ioFailedFailure(remainingGb: number): PerfErrorDetail {
  const gb = Number.isFinite(remainingGb) ? Math.max(0, remainingGb) : 0;
  return {
    code: 'PERF_IO_FAILED',
    stage: 'load',
    message: `结果写入失败（剩余 ${gb.toFixed(1)} GB）。HTML 报告额外占用，可先只跑 -l 不带报告。`,
    hint: perfErrorHint('PERF_IO_FAILED'),
  };
}

export function aggregateFailedFailure(lines: number): PerfErrorDetail {
  return {
    code: 'PERF_AGGREGATE_FAILED',
    stage: 'aggregate',
    message: `聚合失败：样本文件缺失或截断（${Math.max(0, Math.trunc(lines))} 行）。可重跑；或先只跑 -l 保留原始样本再聚合。`,
    hint: perfErrorHint('PERF_AGGREGATE_FAILED'),
  };
}

export function targetUnreachableFailure(retries: number): PerfErrorDetail {
  return {
    code: 'PERF_TARGET_UNREACHABLE',
    stage: 'preflight',
    message: `目标地址不可达（已重试 ${Math.max(1, Math.trunc(retries))} 次）。确认服务已启动，或开启沙箱由 MTask 拉起。`,
    hint: perfErrorHint('PERF_TARGET_UNREACHABLE'),
  };
}

export function staleRunFailure(minutes = 30): PerfErrorDetail {
  return {
    code: 'PERF_RUN_STALE',
    stage: 'heartbeat',
    message: `本轮超 ${Math.max(1, Math.trunc(minutes))} 分钟未心跳，服务端已回收为 failed；进程/端口状态请刷新核对。`,
    hint: perfErrorHint('PERF_RUN_STALE'),
  };
}
