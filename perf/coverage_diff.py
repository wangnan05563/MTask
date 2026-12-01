#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Extract the mounted HTTP API surface and compare it with perf test coverage."""
from __future__ import annotations

import argparse
import csv
import re
from collections import Counter
from pathlib import Path

import yaml

VERBS = ("get", "post", "put", "patch", "delete")


def route_methods(text: str, router: str) -> list[tuple[str, str, int]]:
    pattern = re.compile(
        rf"\b{re.escape(router)}\s*\.\s*({'|'.join(VERBS)})\s*\(\s*(['\"])(.*?)\2",
        re.DOTALL,
    )
    return [
        (m.group(1).upper(), m.group(3), text.count("\n", 0, m.start()) + 1)
        for m in pattern.finditer(text)
    ]


def router_name(text: str) -> str | None:
    match = re.search(r"export\s+const\s+(\w+)\s*=\s*(?:express\.)?Router\s*\(", text)
    return match.group(1) if match else None


def imports_from(text: str, source: Path) -> dict[str, Path]:
    out: dict[str, Path] = {}
    pattern = re.compile(r"import\s+([^;]+?)\s+from\s+['\"]([^'\"]+)['\"]", re.DOTALL)
    for match in pattern.finditer(text):
        clause, spec = match.group(1).strip(), match.group(2)
        if not spec.startswith("."):
            continue
        target = (source.parent / spec).resolve()
        if target.suffix != ".ts":
            target = target.with_suffix(".ts")
        if "{" in clause:
            named = clause[clause.find("{") + 1:clause.rfind("}")]
            for item in named.split(","):
                item = item.strip()
                if not item:
                    continue
                parts = re.split(r"\s+as\s+", item)
                out[parts[-1]] = target
        default = clause.split(",", 1)[0].strip()
        if default and "{" not in default:
            out[default] = target
    return out


def normalize_path(prefix: str, path: str) -> str:
    prefix = prefix.rstrip("/")
    if not path.startswith("/"):
        path = "/" + path
    full = prefix + path
    return re.sub(r"/{2,}", "/", full) or "/"


def wildcard(path: str) -> str:
    path = path.split("?", 1)[0].rstrip("/") or "/"
    parts = []
    for segment in path.split("/"):
        if segment.startswith(":") or segment.startswith("{{") or (
            segment.startswith("{") and segment.endswith("}")
        ):
            parts.append("*")
        else:
            parts.append(segment)
    return "/".join(parts)


def route_pattern(path: str) -> tuple[re.Pattern[str], int]:
    segments = path.split("?", 1)[0].rstrip("/").split("/")
    pieces = []
    static_segments = 0
    for segment in segments:
        if segment.startswith(":"):
            pieces.append("[^/]+")
        else:
            pieces.append(re.escape(segment))
            static_segments += bool(segment)
    return re.compile("^" + "/".join(pieces) + "$"), static_segments


def classify(method: str, path: str, source: str) -> str:
    p = path.lower()
    external = (
        "/ai", "/aitools", "/jenkins", "/sonar", "/git", "/update", "/push",
        "/tunnel", "/dispatch", "/console-jobs", "/recurring", "/webhooks",
        "/workspace/ask", "/plans/code-review-lecture", "/plans/ai-",
        "/plans/prd-generate-stream", "/plans/testcase-generate-stream",
        "/report/ai-", "/report/generate", "/tasks/classify", "/merge/",
    )
    if method == "GET" and (p == "/api/events" or "stream" in p or p == "/api/mcp"):
        return "SSE/MCP 长连接"
    if any(token in p for token in external):
        return "外部依赖/重编排"
    if any(token in p for token in (
        "export", "import", "download", "upload", "/images", "/file", "/artifacts",
        "/evidence", "/template", "/report", "/backups", "/settings/export",
    )) or p in ("/api/logs", "/api/fs/dirs"):
        return "文件/重 IO"
    if method != "GET":
        if method == "DELETE" or any(token in p for token in (
            "purge", "clear", "reset", "restore", "rollback", "abort", "stop",
            "decision", "confirm", "cleanup", "force-unclaim", "reopen", "ignore",
        )):
            return "破坏性/一次性写"
        return "本地常规写"
    if any(token in p for token in (
        "search", "stats", "summary", "dashboard", "weekly", "insights", "graph",
        "coverage", "burndown", "audit", "timeline", "history", "diff", "duplicates",
    )):
        return "聚合/搜索读"
    return "本地常规读"


def build_surface(root: Path) -> list[dict]:
    routes_dir = root / "server" / "src" / "routes"
    main_path = routes_dir / "index.ts"
    main_text = main_path.read_text(encoding="utf-8")
    imports = imports_from(main_text, main_path)
    surface: list[dict] = []
    seen: set[tuple[str, str]] = set()

    def add(method: str, path: str, source: Path, line: int) -> None:
        key = (method, wildcard(path))
        if key in seen:
            return
        seen.add(key)
        surface.append({
            "method": method,
            "path": path,
            "source": source.relative_to(root).as_posix(),
            "line": line,
            "class": classify(method, path, source.name),
        })

    main_router = router_name(main_text) or "api"
    for method, path, line in route_methods(main_text, main_router):
        add(method, normalize_path("/api", path), main_path, line)

    for line_no, line in enumerate(main_text.splitlines(), 1):
        match = re.search(r"\bapi\.use\(\s*(['\"])(.*?)\1\s*,\s*(\w+)\s*\)", line)
        if match:
            prefix, symbol = "/api" + match.group(2), match.group(3)
        else:
            match = re.search(r"\bapi\.use\(\s*(\w+)\s*\)", line)
            if not match:
                continue
            prefix, symbol = "/api", match.group(1)
        target = imports.get(symbol)
        if not target or not target.is_file():
            continue
        text = target.read_text(encoding="utf-8")
        child_router = router_name(text)
        if not child_router:
            continue
        for method, path, child_line in route_methods(text, child_router):
            add(method, normalize_path(prefix, path), target, child_line)

    suggest_path = routes_dir / "taskSuggest.ts"
    suggest_text = suggest_path.read_text(encoding="utf-8")
    suggest_router = router_name(suggest_text)
    if suggest_router:
        for method, path, line in route_methods(suggest_text, suggest_router):
            add(method, normalize_path("/api", path), suggest_path, line)

    tunnel_path = routes_dir / "tunnel.ts"
    tunnel_text = tunnel_path.read_text(encoding="utf-8")
    tunnel_router = tunnel_router_name(tunnel_text)
    if tunnel_router:
        for method, path, line in route_methods(tunnel_text, tunnel_router):
            add(method, normalize_path("/api/tunnel", path), tunnel_path, line)

    add("GET", "/api/events", root / "server" / "src" / "index.ts", 184)
    for method, line in (("POST", 57), ("GET", 58), ("DELETE", 59)):
        add(method, "/api/mcp", root / "server" / "src" / "mcp" / "http.ts", line)
    return sorted(surface, key=lambda row: (row["path"], row["method"]))


def tunnel_router_name(text: str) -> str | None:
    match = re.search(r"const\s+(\w+)\s*=\s*(?:express\.)?Router\s*\(", text)
    return match.group(1) if match else None


def covered_calls(config: dict) -> list[dict]:
    calls: list[dict] = []
    scenarios = config.get("scenarios") or {}
    for scenario in scenarios.get("list") or []:
        for sampler in scenario.get("samplers") or []:
            calls.append({
                "name": sampler.get("name") or sampler.get("path"),
                "method": str(sampler.get("method") or "GET").upper(),
                "path": sampler.get("path") or "",
                "kind": scenario.get("name") or "scenario",
            })
    probes = config.get("probes") or {}
    for probe in probes.get("list") or []:
        calls.append({
            "name": probe.get("name") or probe.get("path"),
            "method": str(probe.get("method") or "GET").upper(),
            "path": probe.get("path") or "",
            "kind": "probe",
        })
    return calls


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=str(Path(__file__).resolve().parents[1]))
    parser.add_argument("--config", default=str(Path(__file__).resolve().parent / "config" / "jmeter-config.yml"))
    parser.add_argument("--out-dir", default=str(Path(__file__).resolve().parent / "out-20261130"))
    args = parser.parse_args()

    root = Path(args.root).resolve()
    config_path = Path(args.config).resolve()
    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    config = yaml.safe_load(config_path.read_text(encoding="utf-8")) or {}
    surface = build_surface(root)
    calls = covered_calls(config)

    compiled = [
        (index, route, *route_pattern(route["path"]))
        for index, route in enumerate(surface)
    ]
    matches: list[list[dict]] = [[] for _ in surface]
    for call in calls:
        call_path = call["path"].split("?", 1)[0].rstrip("/") or "/"
        candidates = [
            (specificity, index)
            for index, route, pattern, specificity in compiled
            if route["method"] == call["method"] and pattern.fullmatch(call_path)
        ]
        if not candidates:
            continue
        best = max(specificity for specificity, _ in candidates)
        for specificity, index in candidates:
            if specificity == best:
                matches[index].append(call)

    rows = []
    for index, route in enumerate(surface):
        route_matches = matches[index]
        rows.append({
            **route,
            "covered": bool(route_matches),
            "coverage": "; ".join(str(item["name"]) for item in route_matches),
        })

    counts = Counter(row["class"] for row in rows)
    covered_counts = Counter(row["class"] for row in rows if row["covered"])
    missing = [row for row in rows if not row["covered"]]

    csv_path = out_dir / "api-coverage.csv"
    with csv_path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=[
            "method", "path", "class", "covered", "coverage", "source", "line",
        ])
        writer.writeheader()
        writer.writerows(rows)

    md_path = out_dir / "api-coverage.md"
    lines = [
        "# MTask API 覆盖矩阵",
        "",
        f"- 源码路由：**{len(rows)}** 条（不含 SPA 静态回退与全局 OPTIONS）",
        f"- 已配置覆盖：**{len(rows) - len(missing)}** 条",
        f"- 未覆盖：**{len(missing)}** 条",
        f"- 配置调用条目：**{len(calls)}** 个（含同路径不同查询/请求体）",
        "",
        "## 分类汇总",
        "",
        "| 分类 | 路由数 | 已覆盖 | 未覆盖 |",
        "|---|---:|---:|---:|",
    ]
    for name in sorted(counts):
        lines.append(f"| {name} | {counts[name]} | {covered_counts[name]} | {counts[name] - covered_counts[name]} |")
    lines.extend([
        "",
        "## 未覆盖清单",
        "",
        "| 方法 | 路径 | 分类 | 源码 |",
        "|---|---|---|---|",
    ])
    for row in missing:
        lines.append(
            f"| {row['method']} | `{row['path']}` | {row['class']} | "
            f"`{row['source']}:{row['line']}` |"
        )
    lines.extend([
        "",
        "## 全量清单",
        "",
        "| 方法 | 路径 | 分类 | 覆盖 | 测试条目 | 源码 |",
        "|---|---|---|---|---|---|",
    ])
    for row in rows:
        lines.append(
            f"| {row['method']} | `{row['path']}` | {row['class']} | "
            f"{'是' if row['covered'] else '否'} | {row['coverage'] or '-'} | "
            f"`{row['source']}:{row['line']}` |"
        )
    md_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    print(f"API routes: {len(rows)}")
    print(f"Covered: {len(rows) - len(missing)}")
    print(f"Missing: {len(missing)}")
    print(f"Coverage CSV: {csv_path}")
    print(f"Coverage Markdown: {md_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
