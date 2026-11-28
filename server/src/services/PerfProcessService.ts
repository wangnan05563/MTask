import { execFile } from 'node:child_process';

/**
 * T06651（PRD §6.4 FR-4.7）：定向关停语义。
 *
 * 只允许 `process_match` 命中的单个 pid；`mode=name` 多匹配默认拒绝并告知。
 * 代码层不提供 `taskkill /IM` 或按端口整段杀的全局路径。
 */

export type PerfKillMode = 'pid' | 'name';

export interface PerfProcessCandidate {
  pid: number;
  name: string;
}

export interface PerfKillPlan {
  allowed: boolean;
  mode: PerfKillMode;
  processMatch: string;
  pids: number[];
  code: string;
  message: string;
}

const GLOBAL_PATTERNS = new Set(['*', 'all', 'any', '全部', '所有', '']);

export function planPerfKill(mode: PerfKillMode, processMatch: string, candidates: PerfProcessCandidate[]): PerfKillPlan {
  const match = String(processMatch ?? '').trim();
  const base = { mode, processMatch: match, pids: [] as number[] };
  if (GLOBAL_PATTERNS.has(match.toLowerCase())) {
    return { ...base, allowed: false, code: 'PERF_409_KILL_REFUSED', message: '禁止全局关停：process_match 不能为空或通配，必须指向具体 pid/进程名。' };
  }
  if (mode === 'pid') {
    const pid = Number(match);
    const hit = Number.isInteger(pid) ? candidates.filter((c) => c.pid === pid) : [];
    if (!hit.length) return { ...base, allowed: false, code: 'PERF_404_KILL_TARGET', message: `未找到 process_match 命中的 pid：${match}` };
    return { ...base, allowed: true, pids: [hit[0].pid], code: '', message: `定向关停 pid ${hit[0].pid}（${hit[0].name}）` };
  }
  const hits = candidates.filter((c) => c.name.toLowerCase().includes(match.toLowerCase()));
  if (!hits.length) return { ...base, allowed: false, code: 'PERF_404_KILL_TARGET', message: `未找到 process_match 命中的进程：${match}` };
  if (hits.length > 1) {
    const names = hits.map((c) => `${c.name}(pid ${c.pid})`).join('、');
    return {
      ...base, allowed: false, code: 'PERF_409_KILL_AMBIGUOUS',
      message: `mode=name 匹配到 ${hits.length} 个进程（${names}），默认拒绝关停；请改用具体 pid 或收紧 process_match。`,
    };
  }
  return { ...base, allowed: true, pids: [hits[0].pid], code: '', message: `定向关停 pid ${hits[0].pid}（${hits[0].name}）` };
}

/** 执行已批准的计划；Windows 只对单个 pid 用 taskkill /PID /T /F，绝不用 /IM。 */
export async function killPerfProcess(plan: PerfKillPlan): Promise<{ ok: boolean; pids: number[]; errors: string[] }> {
  if (!plan.allowed || !plan.pids.length) return { ok: false, pids: [], errors: [plan.message || '关停计划未获批准'] };
  const errors: string[] = [];
  for (const pid of plan.pids) {
    if (process.platform === 'win32') {
      await new Promise<void>((resolve) => {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, (err) => {
          if (err) errors.push(`pid ${pid}: ${err.message}`);
          resolve();
        });
      });
    } else {
      try { process.kill(pid, 'SIGTERM'); } catch (e) { errors.push(`pid ${pid}: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }
  return { ok: errors.length === 0, pids: plan.pids, errors };
}
