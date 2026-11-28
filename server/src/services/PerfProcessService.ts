import { execFile } from 'node:child_process';

/**
 * T06651/T06652（PRD §6.4 FR-4.7 / AC-18）：定向关停语义。
 *
 * 只允许 `process_match` 命中的单个根 pid 及其进程树；`mode=name|cmd_substr` 多匹配默认拒绝并告知。
 * 代码层不提供 `taskkill /IM` 或按端口整段杀的全局路径；同机其他 java/node 进程必须存活。
 */

export type PerfKillMode = 'pid' | 'name' | 'cmd_substr';

export interface PerfProcessCandidate {
  pid: number;
  name: string;
  parentPid?: number | null;
  command?: string;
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
  const hits = mode === 'name'
    ? candidates.filter((c) => c.name.toLowerCase().includes(match.toLowerCase()))
    : candidates.filter((c) => (c.command ?? '').toLowerCase().includes(match.toLowerCase()));
  if (!hits.length) return { ...base, allowed: false, code: 'PERF_404_KILL_TARGET', message: `未找到 process_match 命中的进程：${match}` };
  if (hits.length > 1) {
    const names = hits.map((c) => `${c.name}(pid ${c.pid})`).join('、');
    return {
      ...base, allowed: false, code: 'PERF_409_KILL_AMBIGUOUS',
      message: `mode=${mode} 匹配到 ${hits.length} 个进程（${names}），默认拒绝关停；请改用具体 pid 或收紧 process_match。`,
    };
  }
  return { ...base, allowed: true, pids: [hits[0].pid], code: '', message: `定向关停 pid ${hits[0].pid}（${hits[0].name}）` };
}

/** AC-18：从根 pid 展开整棵进程树；只含后代，不含父进程与同机兄弟进程。 */
export function buildPerfProcessTree(rootPid: number, candidates: PerfProcessCandidate[]): PerfProcessCandidate[] {
  const wanted = Number(rootPid);
  if (!Number.isInteger(wanted) || wanted <= 0) return [];
  const byParent = new Map<number, PerfProcessCandidate[]>();
  for (const c of candidates) {
    if (!Number.isInteger(c.pid) || c.pid <= 0) continue;
    const parent = c.parentPid ?? -1;
    const list = byParent.get(parent) ?? [];
    list.push(c);
    byParent.set(parent, list);
  }
  const root = candidates.find((c) => c.pid === wanted);
  if (!root) return [];
  const out: PerfProcessCandidate[] = [];
  const seen = new Set<number>();
  let frontier = [root];
  while (frontier.length && out.length <= 256) {
    const next: PerfProcessCandidate[] = [];
    for (const node of frontier) {
      if (seen.has(node.pid)) continue;
      seen.add(node.pid);
      out.push(node);
      for (const child of byParent.get(node.pid) ?? []) if (!seen.has(child.pid)) next.push(child);
    }
    frontier = next;
  }
  return out;
}

/** AC-18：关停计划只覆盖根 pid 树；根不存在或结果为空都拒绝。 */
export function planPerfKillTree(rootPid: number, candidates: PerfProcessCandidate[]): PerfKillPlan {
  const match = String(rootPid ?? '').trim();
  const base = { mode: 'pid' as const, processMatch: match, pids: [] as number[] };
  const wanted = Number(match);
  if (!Number.isInteger(wanted) || wanted <= 0) {
    return { ...base, allowed: false, code: 'PERF_409_KILL_REFUSED', message: '禁止全局关停：根 pid 必须为正整数。' };
  }
  const tree = buildPerfProcessTree(wanted, candidates);
  if (!tree.length) return { ...base, allowed: false, code: 'PERF_404_KILL_TARGET', message: `未找到 process_match 命中的 pid：${match}` };
  const root = tree[0];
  return {
    ...base, allowed: true, pids: tree.map((c) => c.pid), code: '',
    message: `定向关停 pid ${root.pid}（${root.name}）进程树：${tree.map((c) => `${c.name}(pid ${c.pid})`).join('、')}`,
  };
}

/** 解析 Get-CimInstance Win32_Process 的 JSON（ProcessId/ParentProcessId/Name/CommandLine）。 */
export function parseWindowsProcessJson(raw: string): PerfProcessCandidate[] {
  try {
    const parsed = JSON.parse(raw) as any;
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.map((r) => ({
      pid: Number(r.ProcessId ?? r.processId ?? r.pid),
      parentPid: Number(r.ParentProcessId ?? r.parentProcessId ?? -1),
      name: String(r.Name ?? r.name ?? ''),
      command: String(r.CommandLine ?? r.commandLine ?? ''),
    })).filter((c) => Number.isInteger(c.pid) && c.pid > 0);
  } catch {
    return [];
  }
}

/** AC-18：观察同机进程表（Windows 用 CIM 取父 pid；非 Windows 返回空，交由调用方降级）。 */
export async function observePerfProcesses(): Promise<PerfProcessCandidate[]> {
  if (process.platform !== 'win32') return [];
  return await new Promise((resolve) => {
    execFile('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
    ], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? [] : parseWindowsProcessJson(String(stdout)));
    });
  });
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
