#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Aggregate native JMeter summaries, raw JTL and sidecars into an endpoint report."""
from __future__ import annotations

import argparse
import collections
import csv
import hashlib
import json
import platform
import re
from pathlib import Path

import psutil
import yaml


def percentile(values, p):
    if not values:
        return None
    values = sorted(values)
    pos = (len(values) - 1) * p / 100
    lo, hi = int(pos), min(int(pos) + 1, len(values) - 1)
    return values[lo] + (values[hi] - values[lo]) * (pos - lo)


def fmt(value, digits=2):
    return "-" if value is None else f"{value:.{digits}f}"


def read_jtl(path, defect_rules):
    rows = []
    defect_codes = {str(x) for x in defect_rules.get("defect_codes", ["000", "405"])}
    prefixes = tuple(str(x) for x in defect_rules.get("defect_prefixes", ["5"]))
    expected = {str(x) for x in defect_rules.get("expected_codes", [])}
    with open(path, encoding="utf-8", errors="replace") as handle:
        for row in csv.DictReader(handle):
            try:
                code = str(row.get("responseCode", ""))
                message = str(row.get("responseMessage", ""))
                if code.startswith("Non HTTP response code"):
                    code = "000"
                elapsed = float(row.get("elapsed", 0))
                timestamp = float(row.get("timeStamp", 0))
                received_bytes = int(row.get("bytes", 0) or 0)
                sent_bytes = int(row.get("sentBytes", 0) or 0)
            except (TypeError, ValueError):
                continue
            defect = code in defect_codes or code.startswith(prefixes)
            if code in expected:
                defect = False
            rows.append({
                "label": row.get("label", ""), "code": code, "message": message,
                "elapsed": elapsed, "timestamp": timestamp,
                "received_bytes": received_bytes, "sent_bytes": sent_bytes,
                "error": not code.startswith(("2", "3")), "defect": defect,
                "timeout": "timed out" in message.lower() or "timeout" in message.lower(),
            })
    return rows


def metrics(rows, duration):
    if not rows:
        return None
    elapsed = [row["elapsed"] for row in rows]
    count = len(rows)
    timestamps = [row["timestamp"] for row in rows if row["timestamp"] > 0]
    observed = (max(timestamps) - min(timestamps)) / 1000 if len(timestamps) > 1 else duration
    return {
        "count": count, "error_rate": 100 * sum(r["error"] for r in rows) / count,
        "defect_rate": 100 * sum(r["defect"] for r in rows) / count,
        "rate_4xx": 100 * sum(r["code"].startswith("4") for r in rows) / count,
        "rate_5xx": 100 * sum(r["code"].startswith("5") for r in rows) / count,
        "rate_000": 100 * sum(r["code"] == "000" for r in rows) / count,
        "timeout_rate": 100 * sum(r["timeout"] for r in rows) / count,
        "avg": sum(elapsed) / count, "p50": percentile(elapsed, 50),
        "p90": percentile(elapsed, 90), "p95": percentile(elapsed, 95),
        "p99": percentile(elapsed, 99), "rps": count / observed if observed > 0 else count,
        "received_mb": sum(r["received_bytes"] for r in rows) / 1024**2,
        "sent_mb": sum(r["sent_bytes"] for r in rows) / 1024**2,
        "codes": dict(collections.Counter(row["code"] for row in rows)),
    }


def resource_metrics(path, duration=None):
    if not path.exists():
        return None
    with path.open(encoding="utf-8") as handle:
        samples = list(csv.DictReader(handle))
    if duration is not None:
        time_key = "elapsed_sec" if "elapsed_sec" in samples[0] else "ts_s" if "ts_s" in samples[0] else None
        if time_key:
            samples = [sample for sample in samples if 0 <= float(sample[time_key]) <= duration]
    if not samples:
        return None
    result = {"count": len(samples)}
    time_key = "elapsed_sec" if "elapsed_sec" in samples[0] else "ts_s" if "ts_s" in samples[0] else None
    if time_key:
        try:
            times = sorted(float(sample[time_key]) for sample in samples)
            result["max_gap_sec"] = max((b - a for a, b in zip(times, times[1:])), default=0)
        except (KeyError, TypeError, ValueError):
            pass
    for key in ("rss_mb", "private_mb", "cpu_percent", "handles", "threads",
                "memory_used_mb", "memory_percent", "disk_read_bps", "disk_write_bps",
                "net_sent_bps", "net_recv_bps", "disk_read_mb", "disk_write_mb",
                "net_sent_mb", "net_recv_mb"):
        values = []
        for sample in samples:
            try:
                values.append(float(sample[key]))
            except (KeyError, TypeError, ValueError):
                pass
        result[key] = {"max": max(values), "avg": sum(values) / len(values)} if values else None
        if values and key.endswith("_mb"):
            result[key]["sum"] = sum(values)
    return result


def run_context(summary):
    config_path = Path(summary["config"])
    config = yaml.safe_load(config_path.read_text(encoding="utf-8")) or {}
    startup = str((config.get("sandbox") or {}).get("startup_cmd") or "")
    executable = Path(startup.split()[0]).name.lower() if startup else ""
    if "electron" in executable:
        runtime = "Electron embedded Node"
    else:
        match = re.search(r"node[\\/]versions[\\/]([0-9.]+)", startup, re.IGNORECASE)
        runtime = f"Node {match.group(1)}" if match else executable or "unknown"
    headers = {
        str(key).lower(): str(value).lower()
        for key, value in ((config.get("target") or {}).get("fixed_headers") or {}).items()
    }
    encoding = headers.get("accept-encoding", "default")
    return {"runtime": runtime, "encoding": encoding}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    parser.add_argument("--tags", required=True, help="逗号分隔的 summary tag；仅纳入完成的正式轮次")
    parser.add_argument("--probe", default="", help="单发探针 JSON 路径")
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    cfg = yaml.safe_load(Path(args.config).read_text(encoding="utf-8"))
    out_dir = Path(cfg["report"]["output_dir"])
    defect_rules = cfg.get("defect_rules", {})
    phases = {phase["name"]: phase for phase in cfg.get("phases", [])}
    runs = []
    for tag in filter(None, (item.strip() for item in args.tags.split(","))):
        summary_path = out_dir / f"{tag}.summary.json"
        if not summary_path.exists():
            raise SystemExit(f"missing summary: {summary_path}")
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
        if summary.get("jmeter_exit") != 0:
            raise SystemExit(f"excluding failed JMeter run: {tag}")
        rows = read_jtl(summary["jtl"], defect_rules)
        if not rows:
            raise SystemExit(f"empty JTL: {tag}")
        by_label = collections.defaultdict(list)
        for row in rows:
            by_label[row["label"]].append(row)
        runs.append({
            "tag": tag, "summary": summary, "rows": rows,
            "context": run_context(summary),
            "overall": metrics(rows, summary["duration_sec"]),
            "endpoints": {label: metrics(items, summary["duration_sec"]) for label, items in by_label.items()},
            "resource": resource_metrics(Path(summary["resource_csv"]), summary["duration_sec"]),
            "system": resource_metrics(Path(summary["system_csv"]), summary["duration_sec"]),
        })

    lines = ["# MTask 后端 API 性能测试报告", "",
             "## 1. 测试边界与口径", "",
             "- 被测：隔离沙箱 `server/dist/index.js`，专用端口与独立数据目录，不连接生产数据。",
             "- 引擎：Apache JMeter 5.6.3 原生 CLI；每轮 JMX、JTL、日志、SUT/host 资源 CSV 独立留档。",
             "- 错误率：原始响应码非 2xx/3xx；真实缺陷：配置的 `000/405/5xx`，排除业务预期码。",
             "- 超时率：原始 `responseMessage` 含 timeout/timed out；连接失败但不含超时语义的单列 `000`，不冒充超时。",
             "- TPS/RPS：原始样本数除以首末时间戳跨度；百分位由原始 elapsed 计算，不信任 JTL success。",
             "- 同机压测会放大尾延迟；高并发结果用于相对梯度与拐点定位，不等同独立负载机极限吞吐。",
             "- SUT CPU 为单进程累计核占用，4 核机器上超过 100% 表示多核并行，不是采样错误。",
             f"- 环境：{platform.platform()}；{psutil.cpu_count(logical=False)} 物理核 / {psutil.cpu_count(logical=True)} 逻辑核；"
             f"内存 {psutil.virtual_memory().total / 1024**3:.1f} GiB；JMeter 与 SUT 同机。",
             "- 种子：首批 70 项目；补充 memory/perf 夹具后的确认轮 72 项目；均含 951 任务、210 计划行、400 PRD 需求、4,200 工作区符号，确认轮逐轮重建隔离库。", "",
             "## 2. 阶段总览", "",
             "| 轮次 | 运行环境 | 压缩 | 场景 | 并发 | 时长s | 请求数 | 错误率 | 4xx率 | 5xx率 | 000率 | 真实缺陷率 | 超时率 | RPS | Avg ms | P50 | P90 | P95 | P99 | SUT RSS峰值MB | SUT CPU峰值% |",
             "|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for run in runs:
        summary, overall = run["summary"], run["overall"]
        resource = run["resource"] or {}
        rss = (resource.get("rss_mb") or {}).get("max")
        cpu = (resource.get("cpu_percent") or {}).get("max")
        context = run["context"]
        lines.append(f"| {run['tag']} | {context['runtime']} | {context['encoding']} | {summary['phase']} | {summary['threads']} | {summary['duration_sec']} | "
                     f"{overall['count']} | {fmt(overall['error_rate'])}% | {fmt(overall['rate_4xx'])}% | "
                     f"{fmt(overall['rate_5xx'])}% | {fmt(overall['rate_000'])}% | {fmt(overall['defect_rate'])}% | "
                     f"{fmt(overall['timeout_rate'])}% | {fmt(overall['rps'])} | {fmt(overall['avg'])} | "
                     f"{fmt(overall['p50'])} | {fmt(overall['p90'])} | {fmt(overall['p95'])} | {fmt(overall['p99'])} | "
                     f"{fmt(rss)} | {fmt(cpu)} |")

    lines += ["", "### 应用层载荷量", "",
              "| 轮次 | 运行环境 | 压缩 | 接收 MB | 发送 MB | 合计 MB |", "|---|---|---|---:|---:|---:|"]
    for run in runs:
        overall = run["overall"]
        context = run["context"]
        lines.append(f"| {run['tag']} | {context['runtime']} | {context['encoding']} | {fmt(overall['received_mb'])} | {fmt(overall['sent_mb'])} | "
                     f"{fmt(overall['received_mb'] + overall['sent_mb'])} |")

    lines += ["", "## 3. 并发梯度与拐点", ""]
    groups = collections.defaultdict(list)
    for run in runs:
        phase_name = run["summary"]["phase"]
        jmx = phases.get(phase_name, {}).get("jmx", phase_name)
        group = (Path(jmx).stem, run["context"]["runtime"], run["context"]["encoding"])
        groups[group].append(run)
    for (group_name, runtime, encoding), members in groups.items():
        if len(members) < 2:
            continue
        lines += [f"### {group_name}（{runtime}，{encoding}）", "", "| 并发 | RPS | Avg ms | P95 ms | P99 ms | 错误率 | SUT RSS峰值MB |",
                  "|---:|---:|---:|---:|---:|---:|---:|"]
        for run in sorted(members, key=lambda item: item["summary"]["threads"]):
            overall = run["overall"]
            rss = ((run["resource"] or {}).get("rss_mb") or {}).get("max")
            lines.append(f"| {run['summary']['threads']} | {fmt(overall['rps'])} | {fmt(overall['avg'])} | "
                         f"{fmt(overall['p95'])} | {fmt(overall['p99'])} | {fmt(overall['error_rate'])}% | {fmt(rss)} |")
        lines.append("")

    lines += ["## 4. 逐端点结果（按轮次）", ""]
    for run in runs:
        context = run["context"]
        lines += [f"### {run['tag']}（{run['summary']['phase']}，{run['summary']['threads']} 并发，{context['runtime']}，{context['encoding']}）", "",
                  "| 端点 | 请求数 | 错误率 | 真实缺陷率 | 超时率 | Avg ms | P50 | P90 | P95 | P99 | RPS | 响应码 |",
                  "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|"]
        for label, item in sorted(run["endpoints"].items()):
            codes = ",".join(f"{code}:{count}" for code, count in sorted(item["codes"].items()))
            lines.append(f"| {label} | {item['count']} | {fmt(item['error_rate'])}% | {fmt(item['defect_rate'])}% | "
                         f"{fmt(item['timeout_rate'])}% | {fmt(item['avg'])} | {fmt(item['p50'])} | {fmt(item['p90'])} | "
                         f"{fmt(item['p95'])} | {fmt(item['p99'])} | {fmt(item['rps'])} | {codes} |")
        lines.append("")

    lines += ["## 5. 响应码异常清单", "", "| 轮次 | 端点 | 响应码 | 次数 |", "|---|---|---|---:|"]
    anomalies = 0
    for run in runs:
        for label, item in sorted(run["endpoints"].items()):
            for code, count in sorted(item["codes"].items()):
                if not code.startswith(("2", "3")):
                    lines.append(f"| {run['tag']} | {label} | {code} | {count} |")
                    anomalies += 1
    if not anomalies:
        lines.append("| - | - | - | 0 |")

    lines += ["", "## 6. 资源与稳定性", ""]
    for run in runs:
        resource = run["resource"] or {}
        lines.append(f"### {run['tag']}")
        for source, data in (("SUT", resource), ("Host", run["system"])):
            if not data:
                lines.append(f"- {source}：无资源样本。")
                continue
            parts = []
            for key, label in (("rss_mb", "RSS MB"), ("private_mb", "私有 MB"), ("cpu_percent", "CPU %"),
                               ("handles", "句柄"), ("threads", "线程"),
                               ("memory_used_mb", "内存 MB"), ("memory_percent", "内存 %"),
                               ("disk_read_bps", "磁盘读 B/s"), ("disk_write_bps", "磁盘写 B/s"),
                               ("net_sent_bps", "网络发 B/s"), ("net_recv_bps", "网络收 B/s")):
                value = data.get(key)
                if value:
                    parts.append(f"{label} 峰值 {fmt(value['max'])} / 均值 {fmt(value['avg'])}")
            for key, label in (("disk_read_mb", "磁盘读累计 MB"), ("disk_write_mb", "磁盘写累计 MB"),
                               ("net_sent_mb", "网络发累计 MB"), ("net_recv_mb", "网络收累计 MB")):
                value = data.get(key)
                if value and "sum" in value:
                    parts.append(f"{label} {fmt(value['sum'])}")
            gap = data.get("max_gap_sec")
            gap_text = f"，最大采样间隔 {fmt(gap)}s" if gap is not None else ""
            lines.append(f"- {source}（{data['count']} 点{gap_text}）：" + "；".join(parts))
        lines.append("")

    if args.probe:
        probe_path = Path(args.probe)
        probes = json.loads(probe_path.read_text(encoding="utf-8"))
        lines += ["## 7. 单发探针", "",
                  f"来源：`{probe_path.name}`；共 {len(probes)} 项，HTTP 失败 {sum(not p.get('ok') for p in probes)} 项。", "",
                  "| 探针 | 方法 | 响应码 | 耗时ms | HTTP结果 | 验证边界 |", "|---|---|---|---:|---|---|"]
        for probe in probes:
            note = str(probe.get("note", "")).replace("|", "\\|").replace("\n", " ")
            lines.append(f"| {probe['name']} | {probe['method']} | {probe['code']} | {fmt(probe['ms'])} | "
                         f"{'通过' if probe.get('ok') else '失败'} | {note} |")
        lines.append("")

    lines += ["## 8. 覆盖与限制", "",
              "- 路由覆盖矩阵见 `coverage-v3/api-coverage.md` / `coverage-v3/api-coverage.csv`；配置覆盖不等于真实成功路径验证，必须结合响应码和探针结果。",
              "- 外部模型、SSE/MCP 长连接、全局危险操作及缺状态夹具的端点未纳入可重复负载，不能宣称 614/614 全通过。",
              "- 未实施优化，因此本报告不给修复前后收益数字；优化预期只作为后续 A/B 假设，不作为实测结论。", ""]
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text("\n".join(lines), encoding="utf-8")
    endpoint_csv = output.with_name(output.stem + "-endpoints.csv")
    with endpoint_csv.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=[
            "tag", "phase", "runtime", "encoding", "scenario", "threads", "duration_sec", "endpoint", "count",
            "error_rate_pct", "defect_rate_pct", "rate_4xx_pct", "rate_5xx_pct", "rate_000_pct",
            "timeout_rate_pct", "avg_ms", "p50_ms", "p90_ms", "p95_ms", "p99_ms", "rps",
            "received_mb", "sent_mb", "codes",
        ])
        writer.writeheader()
        for run in runs:
            summary = run["summary"]
            scenario = Path(phases.get(summary["phase"], {}).get("jmx", "")).stem
            for label, item in sorted(run["endpoints"].items()):
                writer.writerow({
                    "tag": run["tag"], "phase": summary["phase"],
                    "runtime": run["context"]["runtime"], "encoding": run["context"]["encoding"],
                    "scenario": scenario,
                    "threads": summary["threads"], "duration_sec": summary["duration_sec"],
                    "endpoint": label, "count": item["count"],
                    "error_rate_pct": item["error_rate"], "defect_rate_pct": item["defect_rate"],
                    "rate_4xx_pct": item["rate_4xx"], "rate_5xx_pct": item["rate_5xx"],
                    "rate_000_pct": item["rate_000"], "timeout_rate_pct": item["timeout_rate"],
                    "avg_ms": item["avg"], "p50_ms": item["p50"], "p90_ms": item["p90"],
                    "p95_ms": item["p95"], "p99_ms": item["p99"], "rps": item["rps"],
                    "received_mb": item["received_mb"], "sent_mb": item["sent_mb"],
                    "codes": json.dumps(item["codes"], ensure_ascii=False, sort_keys=True),
                })
    stage_csv = output.with_name(output.stem + "-stages.csv")
    with stage_csv.open("w", encoding="utf-8-sig", newline="") as handle:
        fields = ["tag", "phase", "runtime", "encoding", "scenario", "threads", "duration_sec", "count", "error_rate_pct",
                  "defect_rate_pct", "rate_4xx_pct", "rate_5xx_pct", "rate_000_pct", "timeout_rate_pct",
                  "rps", "avg_ms", "p50_ms", "p90_ms", "p95_ms", "p99_ms", "received_mb", "sent_mb", "codes"]
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for run in runs:
            summary, item = run["summary"], run["overall"]
            scenario = Path(phases.get(summary["phase"], {}).get("jmx", "")).stem
            writer.writerow({
                "tag": run["tag"], "phase": summary["phase"],
                "runtime": run["context"]["runtime"], "encoding": run["context"]["encoding"],
                "scenario": scenario,
                "threads": summary["threads"], "duration_sec": summary["duration_sec"],
                "count": item["count"], "error_rate_pct": item["error_rate"],
                "defect_rate_pct": item["defect_rate"], "rate_4xx_pct": item["rate_4xx"],
                "rate_5xx_pct": item["rate_5xx"], "rate_000_pct": item["rate_000"],
                "timeout_rate_pct": item["timeout_rate"], "rps": item["rps"], "avg_ms": item["avg"],
                "p50_ms": item["p50"], "p90_ms": item["p90"], "p95_ms": item["p95"],
                "p99_ms": item["p99"], "received_mb": item["received_mb"], "sent_mb": item["sent_mb"],
                "codes": json.dumps(item["codes"], ensure_ascii=False, sort_keys=True),
            })
    manifest_csv = output.with_name(output.stem + "-manifest.csv")
    with manifest_csv.open("w", encoding="utf-8-sig", newline="") as handle:
        fields = ["tag", "phase", "runtime", "encoding", "threads", "duration_sec", "jmeter_exit", "jmx", "jmx_sha256",
                  "config", "config_sha256", "jtl", "jtl_sha256", "jmeter_log", "sandbox_stdout",
                  "resource_csv", "system_csv", "summary"]
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for run in runs:
            summary = run["summary"]
            jtl_path = Path(summary["jtl"])
            config_path = Path(summary["config"])
            writer.writerow({
                "tag": run["tag"], "phase": summary["phase"],
                "runtime": run["context"]["runtime"], "encoding": run["context"]["encoding"],
                "threads": summary["threads"],
                "duration_sec": summary["duration_sec"], "jmeter_exit": summary["jmeter_exit"],
                "jmx": summary.get("jmx", ""), "jmx_sha256": summary.get("jmx_sha256", ""),
                "config": summary.get("config", ""),
                "config_sha256": hashlib.sha256(config_path.read_bytes()).hexdigest() if config_path.is_file() else "",
                "jtl": summary["jtl"],
                "jtl_sha256": hashlib.sha256(jtl_path.read_bytes()).hexdigest(),
                "jmeter_log": summary.get("jmeter_log", str(jtl_path.with_suffix(".jmeter.log"))),
                "sandbox_stdout": summary.get("sandbox_stdout", ""),
                "resource_csv": summary.get("resource_csv", ""), "system_csv": summary.get("system_csv", ""),
                "summary": str(out_dir / f"{run['tag']}.summary.json"),
            })
    print(f"wrote {output} ({len(runs)} runs)")
    print(f"wrote {endpoint_csv}")
    print(f"wrote {stage_csv}")
    print(f"wrote {manifest_csv}")


if __name__ == "__main__":
    main()
