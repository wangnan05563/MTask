import { existsSync, readFileSync } from 'node:fs';

/**
 * T06858（PRD FR-6.3 / P1 曲线图）：资源监控 sidecar CSV 的解析单源。
 * 曲线不是实时采集（PRD 明确非目标），只消费 sidecar 已落盘的 CSV；独立成模块便于
 * 纯函数测试，避免测试被迫加载数据库依赖。
 */

/** 资源 CSV 的时序点（时间列缺失时用样本序号）。 */
export interface PerfResourcePoint {
  t: number;
  rssMb: number | null;
  privateMb: number | null;
  cpuPct: number | null;
}

export interface PerfResourcePeaks {
  available: boolean;
  rssMb: number | null;
  privateMb: number | null;
  cpuPct: number | null;
  samples: number;
  maxRssMb: number | null;
  warn: boolean;
  message: string;
  /** 降采样后的时序（最多 240 点），供结果页画 RSS/CPU 曲线。 */
  series: PerfResourcePoint[];
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') { if (quoted && line[i + 1] === '"') { cur += '"'; i += 1; } else quoted = !quoted; }
    else if (ch === ',' && !quoted) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** 等距降采样；保留首尾点，避免曲线末端峰值被削掉。 */
function downsampleSeries(points: PerfResourcePoint[], maxPoints: number): PerfResourcePoint[] {
  if (points.length <= maxPoints) return points;
  const step = (points.length - 1) / (maxPoints - 1);
  const out: PerfResourcePoint[] = [];
  for (let i = 0; i < maxPoints; i += 1) {
    out.push(points[Math.round(i * step)]);
  }
  return out;
}

/**
 * FR-6.3 / T06858：sidecar CSV 取峰值与时序。文件缺失如实返回 available=false，不编造。
 * 长度超过 240 点按等距降采样，避免结果接口随压测时长无限膨胀。
 */
export function parseResourcePeaks(csvPath: string | null, maxRssMb: number | null): PerfResourcePeaks {
  const base: PerfResourcePeaks = { available: false, rssMb: null, privateMb: null, cpuPct: null, samples: 0, maxRssMb, warn: false, message: '', series: [] };
  if (!csvPath || !existsSync(csvPath)) return { ...base, message: '未启用资源监控 sidecar 或未找到 CSV' };
  const lines = readFileSync(csvPath, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { ...base, message: '资源监控 CSV 为空' };
  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const idx = (name: string) => header.findIndex((h) => h.includes(name));
  const iRss = idx('rss');
  const iPrivate = idx('private');
  const iCpu = idx('cpu');
  if (iRss < 0 && iPrivate < 0 && iCpu < 0) return { ...base, message: '资源监控 CSV 缺少 rss/private/cpu 列' };
  // 时间列：先精确匹配 timestamp/elapsed/ts/time/sec，避免 'rss' 之类被误当成时间
  const iTime = header.findIndex((h) => /^(timestamp|datetime|time|elapsed(_s|_sec|_seconds)?|ts|sec|seconds)$/.test(h));
  let rss: number | null = null;
  let priv: number | null = null;
  let cpu: number | null = null;
  let count = 0;
  const points: PerfResourcePoint[] = [];
  for (const line of lines.slice(1)) {
    const cols = splitCsvLine(line);
    const r = iRss >= 0 ? Number(cols[iRss]) : Number.NaN;
    const p = iPrivate >= 0 ? Number(cols[iPrivate]) : Number.NaN;
    const c = iCpu >= 0 ? Number(cols[iCpu]) : Number.NaN;
    if (!Number.isFinite(r) && !Number.isFinite(p) && !Number.isFinite(c)) continue;
    if (Number.isFinite(r)) rss = rss === null ? r : Math.max(rss, r);
    if (Number.isFinite(p)) priv = priv === null ? p : Math.max(priv, p);
    if (Number.isFinite(c)) cpu = cpu === null ? c : Math.max(cpu, c);
    const rawT = iTime >= 0 ? Number(cols[iTime]) : Number.NaN;
    points.push({
      t: Number.isFinite(rawT) ? rawT : count,
      rssMb: Number.isFinite(r) ? r : null,
      privateMb: Number.isFinite(p) ? p : null,
      cpuPct: Number.isFinite(c) ? c : null,
    });
    count += 1;
  }
  const series = downsampleSeries(points, 240);
  const warn = maxRssMb !== null && rss !== null && rss > maxRssMb;
  return {
    available: true, rssMb: rss, privateMb: priv, cpuPct: cpu, samples: count, maxRssMb, warn, series,
    message: warn
      ? `RSS 峰值 ${rss}MB 超过 max_rss_mb ${maxRssMb}MB，逼近 -Xmx 堆上限，建议降低线程档或抬高 -Xmx`
      : maxRssMb !== null && rss !== null
        ? `RSS 峰值 ${rss}MB，max_rss_mb ${maxRssMb}MB（未超限）`
        : '',
  };
}
