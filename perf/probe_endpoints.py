#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单发探针：对「破坏性 / 需全量前置数据 / 一次性」端点逐一单发，测量真实响应码与延迟。

为什么单独跑：这些端点若放进负载循环，固定夹具会在第二次调用起系统性 4xx（404 不存在 /
409 冲突 / 400 已关联），把「夹具耗尽」伪装成「服务错误」，污染错误率口径。
本探针每端点只发一次真实请求，如实记录成功/失败语义。

全部端点、路径、请求体、夹具均来自 config/jmeter-config.yml 的 `probes` / `scenarios.fixtures`
分区 —— 本脚本零业务硬编码。

用法：
  python perf/probe_endpoints.py --config perf/config/jmeter-config.yml
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

try:
    import yaml
except ImportError:
    raise SystemExit("需要 PyYAML")


def expand(value, fixtures: dict):
    """替换 {{fixture}}，保留含逗号的完整夹具值（如 dataURL）。"""
    if not isinstance(value, str):
        return value

    def repl(m):
        key = m.group(1).strip()
        name = key.split(".", 1)[0]
        return str(fixtures.get(name, ""))

    return re.sub(r"\{\{([^}]+)\}\}", repl, value)


def send(method: str, url: str, body, headers: dict, timeout: float, stream_lines: int = 0):
    """单发请求，返回 (状态码, 毫秒, 响应体文本)；流式端点只读指定行数后关闭。"""
    data = None
    hdrs = dict(headers)
    if body is not None:
        if isinstance(body, str):
            if body.strip()[:1] in ("{", "["):
                hdrs.setdefault("Content-Type", "application/json")
            data = body.encode("utf-8")
        else:
            data = body
    req = urllib.request.Request(url, data=data, method=method)
    for k, v in hdrs.items():
        req.add_header(k, v)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if stream_lines:
                chunks = []
                for _ in range(stream_lines):
                    line = resp.readline()
                    if not line:
                        break
                    chunks.append(line)
                raw = b"".join(chunks)
            else:
                raw = resp.read()
            if "gzip" in resp.headers.get("Content-Encoding", "").lower():
                raw = gzip.decompress(raw)
            code = str(resp.status)
    except urllib.error.HTTPError as e:
        raw = b""
        try:
            raw = e.read()
            if "gzip" in e.headers.get("Content-Encoding", "").lower():
                raw = gzip.decompress(raw)
        except Exception:
            pass
        code = str(e.code)
    except Exception as e:
        raw = str(e).encode("utf-8", "replace")
        code = "000"
    el = (time.perf_counter() - t0) * 1000.0
    return code, round(el, 2), raw.decode("utf-8", "replace")


def tunnel_auth_headers(base_url: str, headers: dict, timeout: float) -> dict:
    """本机隧道配置接口会下发当前令牌；仅用于本次进程内请求头。"""
    _, _, full = send("GET", f"{base_url}/api/tunnel/config", None, headers, timeout)
    try:
        token = str(json.loads(full).get("accessToken") or "")
    except Exception:
        token = ""
    result = dict(headers)
    if token:
        result["X-Access-Token"] = token
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--only", default="", help="仅执行指定探针（逗号分隔 name），便于修正后选择性重跑")
    ap.add_argument("--tag", default="", help="本轮标签，用于保留独立结果文件")
    a = ap.parse_args()
    only = {x.strip() for x in a.only.split(",") if x.strip()}

    base_dir = os.path.dirname(os.path.abspath(a.config))
    with open(a.config, encoding="utf-8") as f:
        cfg = yaml.safe_load(f)

    target = cfg.get("target", {})
    base_url = str(target.get("base_url", "")).rstrip("/")
    fixed_headers = dict(target.get("fixed_headers", {}) or {})
    fixtures = (cfg.get("scenarios", {}) or {}).get("fixtures", {}) or {}
    probes = cfg.get("probes", {}) or {}
    plist = probes.get("list", []) or []
    timeout = float(probes.get("timeout_sec", 120) or 120)
    out_dir = cfg.get("report", {}).get("output_dir", base_dir)

    results = []
    suffix = f"-{a.tag}" if a.tag else ""
    json_path = os.path.join(out_dir, f"probe_results{suffix}.json")
    report_path = os.path.join(out_dir, f"probe_results{suffix}.md")
    for p in plist:
        name = p["name"]
        if only and name not in only:
            continue
        method = (p.get("method") or "GET").upper()
        path = expand(p.get("path", "/"), fixtures)
        query = expand(p.get("query", ""), fixtures) or ""
        body = expand(p.get("body"), fixtures)
        dynamic = p.get("dynamic")
        note = str(p.get("note") or "")

        # ---- 动态前置（无响应抽取能力，故按端点语义在探针内做一次显式准备）----
        if dynamic == "plans_reorder":
            _, _, full = send("GET", f"{base_url}/api/plans?projectId={fixtures.get('project_id')}",
                              None, fixed_headers, timeout)
            try:
                ids = [r["id"] for r in json.loads(full)]
            except Exception:
                ids = []
            created = 0
            if not ids:
                payload = json.dumps({"projectId": fixtures.get("project_id"), "title": "perf-reorder-probe"})
                code, _, _ = send("POST", f"{base_url}/api/plans", payload, fixed_headers, timeout)
                if code.startswith("2"):
                    created = 1
                    _, _, full = send("GET", f"{base_url}/api/plans?projectId={fixtures.get('project_id')}",
                                      None, fixed_headers, timeout)
                    try:
                        ids = [r["id"] for r in json.loads(full)]
                    except Exception:
                        ids = []
            body = json.dumps({"projectId": fixtures.get("project_id"), "orderedIds": ids})
            note = f"前置拉取活跃计划 {len(ids)} 条，补建 {created} 条"
        elif dynamic == "db_insert_row":
            now = datetime.now(timezone.utc).isoformat()
            body = json.dumps({"id": f"probe-{uuid.uuid4().hex[:8]}", "name": "probe-row",
                               "sort_weight": 0, "created_at": now, "updated_at": now})
            note = "运行期生成唯一主键（避免 PK 冲突伪缺陷）"
        elif dynamic == "create_project":
            body = json.dumps({"name": f"perf-project-{uuid.uuid4().hex[:8]}",
                               "description": "perf one-shot probe"})
            note = "运行期生成唯一项目名（避免唯一约束冲突伪缺陷）"
        elif dynamic == "settings_import":
            _, _, full = send("GET", f"{base_url}/api/settings/export", None, fixed_headers, timeout)
            try:
                bundle = json.loads(full)
            except Exception:
                bundle = {}
            body = json.dumps({"data": bundle, "mode": "keep"})
            note = f"前置导出({len(full)} 字节) 再以 keep 模式回导（幂等）"
        elif dynamic == "test_budget_preserve":
            _, _, full = send("GET", f"{base_url}/api/test/budget", None, fixed_headers, timeout)
            try:
                config = json.loads(full).get("data", {}).get("config", {})
            except Exception:
                config = {}
            body = json.dumps(config)
            note = "读取当前预算后原值写回（隔离库）"
        elif dynamic == "test_rbac_preserve":
            _, _, full = send("GET", f"{base_url}/api/test/settings/rbac", None, fixed_headers, timeout)
            try:
                enabled = bool(json.loads(full).get("data", {}).get("enabled"))
            except Exception:
                enabled = False
            body = json.dumps({"enabled": enabled})
            note = "读取当前 RBAC 开关后原值写回（隔离库）"
        elif dynamic == "tunnel_start_guard":
            auth_headers = tunnel_auth_headers(base_url, fixed_headers, timeout)
            send("POST", f"{base_url}/api/tunnel/config", json.dumps({"accessToken": ""}), auth_headers, timeout)
            note = "先在隔离库清空访问令牌，验证无令牌启动被 400 闸门拒绝（不启动隧道）"
        elif dynamic == "tunnel_reset_token_clear":
            note = "生成令牌后立即清空，结果不记录明文令牌"
        elif dynamic == "cloudflare_login_stub":
            auth_headers = tunnel_auth_headers(base_url, fixed_headers, timeout)
            _, _, full = send("GET", f"{base_url}/api/tunnel/config", None, auth_headers, timeout)
            try:
                original_binary = json.loads(full).get("binaryPath", "")
            except Exception:
                original_binary = ""
            stub_binary = str(fixtures.get("harmless_binary", ""))
            if not stub_binary:
                raise SystemExit("cloudflare_login_stub 需要 scenarios.fixtures.harmless_binary")
            send("POST", f"{base_url}/api/tunnel/config", json.dumps({"binaryPath": stub_binary}), auth_headers, timeout)
            note = "用配置指定的无害短命二进制替代 cloudflared，仅验证登录路由不触发真实授权"

        url = f"{base_url}{path}{query}"
        hdrs = dict(fixed_headers)
        if path.startswith("/api/tunnel/") and method != "GET":
            hdrs = tunnel_auth_headers(base_url, hdrs, timeout)
        if p.get("content_type"):
            hdrs["Content-Type"] = p["content_type"]
        stream_lines = int(p.get("stream_lines") or 0)
        cleanup_ok = True
        code, el, full = send(method, url, body, hdrs, timeout, stream_lines=stream_lines)
        if dynamic == "tunnel_reset_token_clear":
            cleanup_headers = dict(hdrs)
            try:
                new_token = str(json.loads(full).get("accessToken") or "")
            except Exception:
                new_token = ""
            if new_token:
                cleanup_headers["X-Access-Token"] = new_token
            cleanup_code, _, _ = send("POST", f"{base_url}/api/tunnel/config", json.dumps({"accessToken": ""}), cleanup_headers, timeout)
            cleanup_ok = cleanup_code.startswith("2")
            full = '{"ok":true,"note":"access token cleared"}' if cleanup_ok else '{"ok":false,"note":"cleanup failed"}'
            if not cleanup_ok:
                note += "；访问令牌清理失败"
        elif dynamic == "cloudflare_login_stub":
            cleanup_code, _, _ = send("POST", f"{base_url}/api/tunnel/config", json.dumps({"binaryPath": original_binary}), hdrs, timeout)
            cleanup_ok = cleanup_code.startswith("2")
            full = '{"ok":true,"note":"harmless binary restored"}' if cleanup_ok else '{"ok":false,"note":"cleanup failed"}'
            if not cleanup_ok:
                note += "；无害二进制还原失败"
        expected = {str(item) for item in (p.get("expected_codes") or [])}
        ok = (code in expected if expected else code.startswith(("2", "3"))) and cleanup_ok
        snippet = full[:160].replace("\n", " ")
        results.append({"name": name, "method": method, "url": url, "code": code,
                        "expected_codes": sorted(expected), "ok": ok, "ms": el, "note": note, "resp": snippet})
        os.makedirs(out_dir, exist_ok=True)
        with open(json_path, "w", encoding="utf-8") as f:
            json.dump(results, f, ensure_ascii=False, indent=2)
        if not ok:
            print(f"     response: {snippet}", flush=True)
        print(f"{'OK ' if ok else 'ERR'} {name:24s} {method:6s} {code:4s} {el:9.1f}ms  {note}", flush=True)

    # 落盘（--only 重跑时与既有结果合并，保留其它探针的结论）
    os.makedirs(out_dir, exist_ok=True)
    suffix = f"-{a.tag}" if a.tag else ""
    json_path = os.path.join(out_dir, f"probe_results{suffix}.json")
    report_path = os.path.join(out_dir, f"probe_results{suffix}.md")
    if only and os.path.exists(json_path):
        try:
            with open(json_path, encoding="utf-8") as f:
                prev = {r["name"]: r for r in json.load(f)}
            for r in results:
                prev[r["name"]] = r
            merged = [prev[k] for k in sorted(prev)]
            results = merged
        except Exception:
            pass
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=2)

    lines = ["# 单发探针结果（破坏性 / 一次性端点）", "",
             "| 端点 | 方法 | 响应码 | 耗时(ms) | 结果 | 说明 |", "|---|---|---|---|---|---|"]
    for r in results:
        lines.append(f"| {r['name']} | {r['method']} | {r['code']} | {r['ms']:.1f} | "
                     f"{'通过' if r['ok'] else '失败'} | {r['note']} |")
    with open(report_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print(f"\n[probe] 共 {len(results)} 项，失败 {sum(1 for r in results if not r['ok'])} 项 "
          f"→ {report_path}")


if __name__ == "__main__":
    main()
