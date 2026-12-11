/**
 * 八期 §3.1.6：任务列表「本页提交摘要」批量取数。
 *
 * 口径（PRD 定死，实现不得自行放宽）：
 *  - 一页（PAGE_SIZE=200）**一次** `POST /git/commit-summaries`，页内零逐行 Git 请求；
 *  - 请求体是「本页唯一 SHA 集合」，服务端按 workspace 分组解析；
 *  - 缓存按「workspace + 仓库 + SHA」逐条键控——翻页/筛选只补本页缺失的 SHA；
 *  - 超限（唯一 SHA > 200）服务端回 `truncated`，页脚据此提示「本页部分提交摘要未解析」。
 *
 * 性能修复（保存卡顿）：提交摘要由 SHA 决定、内容不可变，原先按「整页 SHA 集合」缓存 60s，
 * 导致任何一次列表重取（标题/描述保存后的整页刷新）在 60s 后都要把整页 SHA 重新跑一遍 git
 * ——生产日志里该接口均值 7.5s、最长 292s。现改为**逐 SHA 长缓存**：
 * 只有本页出现缓存里没有的 SHA（或仓库换绑）才发请求，标题/描述/结果保存不再触发 git 批处理。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type GitCommitSummary, type GitDegraded, type GitRemoteInfo, type GitSummaryGroup, type Task } from '../api/client';

/** 提交摘要本身不可变（SHA 决定内容），长缓存；force-push 后取不到由 missing 兜底 */
const SHA_TTL_MS = 30 * 60_000;
/** 该 SHA 在当前仓库取不到：可能只是尚未 fetch，5 分钟后允许重试 */
const MISSING_TTL_MS = 5 * 60_000;
/** 逐 SHA 缓存条数上限，超出按插入顺序淘汰最旧条目 */
const SHA_CACHE_MAX = 4000;

type ShaHit = { at: number; summary: GitCommitSummary };
/** 分组元信息：与具体 SHA 无关，按「workspace + 仓库」复用 */
type GroupMeta = Pick<GitSummaryGroup, 'workspacePath' | 'repoSub' | 'available' | 'kind' | 'message' | 'remote'>;

const shaCache = new Map<string, ShaHit>();
const metaCache = new Map<string, GroupMeta>();
const missingCache = new Map<string, number>();

const groupKeyOf = (workspacePath: string, repoSub: string | undefined): string => `${workspacePath}\u0000${repoSub ?? ''}`;
const shaKeyOf = (workspacePath: string, repoSub: string | undefined, sha: string): string => `${workspacePath}\u0000${repoSub ?? ''}\u0000${sha}`;

/** 简单 LRU：Map 按插入顺序迭代，超限丢最旧；命中时重新插入以刷新位置 */
function pruneShaCache(): void {
  while (shaCache.size > SHA_CACHE_MAX) {
    const oldest = shaCache.keys().next().value;
    if (oldest === undefined) break;
    shaCache.delete(oldest);
  }
}

export interface GitSummaries {
  /** 按 40 位 SHA 取摘要（解析不出来时 undefined → 徽标走「不可用/未解析」口径） */
  summaryOf(sha: string): GitCommitSummary | undefined;
  /** 该任务所属 workspace 的分组回执（含 available/kind/remote） */
  groupOfTask(taskId: string): GitSummaryGroup | undefined;
  /** 该任务的 Git 取数是否整体不可用（no-git / not-a-repo / no-remote / timeout / too-large / no-workspace） */
  degradedOfTask(taskId: string): GitDegraded | undefined;
  /** 该任务所属 workspace 的外链信息（服务端已剥离凭据） */
  remoteOfTask(taskId: string): GitRemoteInfo | undefined;
  /** 本页是否存在被截断未解析的 SHA（§3.1.6 页脚提示） */
  anyTruncated: boolean;
  loading: boolean;
  error: string;
  /** 手动重取（清空逐 SHA 缓存并重新请求） */
  refresh: () => void;
}

/** 空摘要结果：Git 开关关闭或本页无关联提交时用，保证调用方拿到的形态一致 */
const EMPTY: GitSummaries = {
  summaryOf: () => undefined,
  groupOfTask: () => undefined,
  degradedOfTask: () => undefined,
  remoteOfTask: () => undefined,
  anyTruncated: false,
  loading: false,
  error: '',
  refresh: () => undefined,
};

interface PageGroup {
  workspacePath: string;
  repoSub: string;
  /** 本组在本页出现的唯一 SHA（已去重） */
  shas: string[];
}

interface PageLink {
  taskId: string;
  ws: string;
  repoSub: string;
  sha: string;
}

export function useGitSummaries(tasks: Task[], enabled: boolean, workspaceOf: (t: Task) => string): GitSummaries {
  const [groups, setGroups] = useState<GitSummaryGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [nonce, setNonce] = useState(0);
  /** 任务 id → workspace，分组归属在本地判定（不依赖服务端回传 taskId） */
  const wsByTask = useRef(new Map<string, string>());
  /** T04576：任务 id → 内联最新关联的仓库（空串 = 项目根仓库），用于在同 workspace 的多仓库组里选对组 */
  const repoByTask = useRef(new Map<string, string>());

  // 本页按「workspace + 仓库」分组（分组归属在本地判定），并展开成逐链接清单供缓存判定
  const page = useMemo(() => {
    const links: PageLink[] = [];
    const byGroup = new Map<string, PageGroup>();
    const ws = new Map<string, string>();
    const repos = new Map<string, string>();
    if (enabled) {
      for (const t of tasks) {
        const w = workspaceOf(t);
        ws.set(t.id, w);
        repos.set(t.id, t.gitLinks?.[0]?.repoSub ?? '');
        for (const l of t.gitLinks ?? []) {
          const repoSub = l.repoSub ?? '';
          const key = groupKeyOf(w, repoSub);
          const g = byGroup.get(key) ?? { workspacePath: w, repoSub, shas: [] };
          if (!g.shas.includes(l.sha)) g.shas.push(l.sha);
          byGroup.set(key, g);
          links.push({ taskId: t.id, ws: w, repoSub, sha: l.sha });
        }
      }
    }
    wsByTask.current = ws;
    repoByTask.current = repos;
    return { links, groups: [...byGroup.values()], empty: links.length === 0 };
    // workspaceOf 每次渲染都是新闭包，但它只读 projects 数组——以 tasks 与 enabled 作依赖即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, enabled]);

  useEffect(() => {
    if (!enabled || page.empty) {
      setGroups([]);
      setError('');
      setLoading(false);
      return;
    }

    const now = Date.now();
    const need: { taskId: string; sha: string; repoSub: string }[] = [];
    const seen = new Set<string>();
    const enqueue = (l: PageLink): void => {
      const key = shaKeyOf(l.ws, l.repoSub, l.sha);
      if (seen.has(key)) return;
      seen.add(key);
      need.push({ taskId: l.taskId, sha: l.sha, repoSub: l.repoSub });
    };

    for (const l of page.links) {
      const key = shaKeyOf(l.ws, l.repoSub, l.sha);
      const cached = shaCache.get(key);
      if (cached && now - cached.at < SHA_TTL_MS) {
        // 命中即刷新 LRU 位置，避免整页都在热缓存时被按插入顺序淘汰
        shaCache.delete(key);
        shaCache.set(key, cached);
        continue;
      }
      const missingAt = missingCache.get(key);
      if (missingAt && now - missingAt < MISSING_TTL_MS) continue;
      enqueue(l);
    }
    // 组元信息（available/remote/kind）缺失时至少补一条链接，否则 all-hit 页面会拿不到外链与降级信息
    for (const g of page.groups) {
      if (metaCache.has(groupKeyOf(g.workspacePath, g.repoSub))) continue;
      const l = page.links.find((x) => x.ws === g.workspacePath && x.repoSub === g.repoSub);
      if (l) enqueue(l);
    }

    /** 把逐 SHA 缓存 + 分组元信息还原成调用方需要的 groups 形态 */
    const synthesize = (fetched: GitSummaryGroup[]): GitSummaryGroup[] => {
      const byKey = new Map(fetched.map((g) => [groupKeyOf(g.workspacePath, g.repoSub), g]));
      return page.groups.map((pg) => {
        const key = groupKeyOf(pg.workspacePath, pg.repoSub);
        const hit = byKey.get(key) ?? metaCache.get(key);
        const commits: GitCommitSummary[] = [];
        const missing: string[] = [];
        for (const sha of pg.shas) {
          const k = shaKeyOf(pg.workspacePath, pg.repoSub, sha);
          const summary = shaCache.get(k);
          if (summary) commits.push(summary.summary);
          else if (missingCache.has(k)) missing.push(sha);
        }
        return {
          workspacePath: pg.workspacePath,
          repoSub: pg.repoSub,
          available: hit?.available ?? true,
          kind: hit?.kind,
          message: hit?.message,
          commits,
          missing,
          truncated: byKey.get(key)?.truncated ?? false,
          remote: hit?.remote,
        };
      });
    };

    // 本页 SHA 全在缓存里：直接本地拼装，零网络请求（保存引发的整页重取走的就是这条路径）
    if (need.length === 0) {
      setGroups(synthesize([]));
      setError('');
      setLoading(false);
      return;
    }

    const ac = new AbortController();
    let alive = true;
    setLoading(true);
    setError('');
    void (async () => {
      try {
        const res = await api.post<{ groups: GitSummaryGroup[] }>('/git/commit-summaries', { links: need }, ac.signal);
        if (!alive) return;
        const fetchedAt = Date.now();
        for (const g of res.groups) {
          const key = groupKeyOf(g.workspacePath, g.repoSub);
          metaCache.set(key, {
            workspacePath: g.workspacePath,
            repoSub: g.repoSub ?? '',
            available: g.available,
            kind: g.kind,
            message: g.message,
            remote: g.remote,
          });
          // 本组重新取过：先清掉旧的 missing 标记，再按本次结果落盘（补 fetch 后旧 SHA 可能已可取）
          const pg = page.groups.find((x) => groupKeyOf(x.workspacePath, x.repoSub) === key);
          if (pg) for (const sha of pg.shas) missingCache.delete(shaKeyOf(g.workspacePath, g.repoSub, sha));
          for (const c of g.commits) shaCache.set(shaKeyOf(g.workspacePath, g.repoSub, c.sha), { at: fetchedAt, summary: c });
          for (const sha of g.missing) missingCache.set(shaKeyOf(g.workspacePath, g.repoSub, sha), fetchedAt);
        }
        pruneShaCache();
        setGroups(synthesize(res.groups));
      } catch (e) {
        if (!alive || ac.signal.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        setGroups([]);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
      ac.abort();
    };
  }, [page, enabled, nonce]);

  const bySha = useMemo(() => new Map(groups.flatMap((g) => g.commits).map((c) => [c.sha, c])), [groups]);

  /** 找到某任务对应的分组：先按「workspace + 仓库」精确匹配，再退到同 workspace，最后是 no-workspace 分组 */
  const groupOfTask = useCallback((taskId: string): GitSummaryGroup | undefined => {
    const ws = wsByTask.current.get(taskId) ?? '';
    const repo = repoByTask.current.get(taskId) ?? '';
    return groups.find((g) => g.workspacePath === ws && (g.repoSub ?? '') === repo)
      ?? groups.find((g) => g.workspacePath === ws)
      ?? (ws === '' ? groups.find((g) => g.kind === 'no-workspace') : undefined);
  }, [groups]);

  return useMemo(() => ({
    summaryOf: (sha: string) => bySha.get(sha),
    groupOfTask,
    degradedOfTask: (taskId: string) => {
      const g = groupOfTask(taskId);
      if (!g) return undefined;
      if (g.kind === 'no-workspace') return { kind: 'no-workspace', message: '项目未绑定工作空间，请先绑定仓库目录' };
      if (!g.available && g.kind) return { kind: g.kind, message: g.message ?? 'Git 取数不可用' };
      return undefined;
    },
    remoteOfTask: (taskId: string) => groupOfTask(taskId)?.remote,
    anyTruncated: groups.some((g) => g.truncated),
    loading,
    error,
    refresh: () => {
      shaCache.clear();
      metaCache.clear();
      missingCache.clear();
      setNonce((n) => n + 1);
    },
  }), [bySha, groupOfTask, loading, error]);
}
