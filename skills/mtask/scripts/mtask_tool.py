#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""mtask 工具直连调用（完整输出，不截断）。

用法：
    python mtask_tool.py <toolName> '<json>'            # 打印 text 内容全文
    python mtask_tool.py <toolName> @args.json          # 参数从文件读
    python mtask_tool.py <toolName> '<json>' --json     # 打印完整 JSON-RPC result
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import importlib.util

spec = importlib.util.spec_from_file_location(
    "mdc", os.path.join(os.path.dirname(os.path.abspath(__file__)), "mcp-direct-call.py"))
mdc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mdc)


def main():
    name = sys.argv[1]
    raw = sys.argv[2] if len(sys.argv) > 2 else "{}"
    if raw.startswith("@"):
        args = json.load(open(raw[1:], encoding="utf-8"))
    else:
        args = json.loads(raw)
    sid = mdc.ensure_session()
    res = mdc.call(sid, name, args, 2)
    if "--json" in sys.argv:
        print(json.dumps(res, ensure_ascii=False, indent=1))
        return
    if not isinstance(res, dict):
        print(res)
        return
    if res.get("isError"):
        print("ERROR")
    for item in res.get("content", []):
        if item.get("type") == "text":
            print(item.get("text", ""))
    sc = res.get("structuredContent")
    if sc:
        print("--- structuredContent ---")
        print(json.dumps(sc, ensure_ascii=False))


if __name__ == "__main__":
    main()
