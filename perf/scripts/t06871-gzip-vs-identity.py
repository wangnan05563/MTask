"""T06871 最终实现（sync gzip level3 + 2KB + ETag≤128KB）的 gzip vs identity 对照。

同实例、同端点、C15，交替 3 轮各 60 请求；gzip 组在客户端解压（模拟浏览器）。
"""
import gzip
import json
import statistics
import threading
import time
import urllib.request

OUT_DIR = r"d:\code\otherProjects\MTask\perf\out-20261201-t06871"
URL = "http://127.0.0.1:39872/api/tasks?limit=100"
REQS = 60
CONC = 15
ROUNDS = 3


def one(headers):
    t0 = time.perf_counter()
    try:
        req = urllib.request.Request(URL, headers=headers)
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            if r.headers.get("Content-Encoding", "").lower() == "gzip":
                gzip.decompress(raw)
        return (time.perf_counter() - t0) * 1000, ""
    except Exception as e:  # noqa: BLE001
        return (time.perf_counter() - t0) * 1000, str(e)


def run(mode, round_no):
    headers = {"Accept-Encoding": "gzip"} if mode == "gzip" else {"Accept-Encoding": "identity"}
    rows = []
    lock = threading.Lock()

    def worker(start):
        for i in range(start, REQS, CONC):
            ms, err = one(headers)
            with lock:
                rows.append((i, round(ms, 3), err))

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(CONC)]
    t0 = time.perf_counter()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    total = time.perf_counter() - t0
    lat = sorted(r[1] for r in rows)
    return {
        "label": f"{mode}-r{round_no}",
        "mode": mode,
        "round": round_no,
        "requests": len(rows),
        "errors": sum(1 for r in rows if r[2]),
        "rps": round(len(rows) / total, 2),
        "p50_ms": round(statistics.median(lat), 3),
        "p95_ms": round(lat[min(len(lat) - 1, int(len(lat) * 0.95))], 3),
        "max_ms": round(max(lat), 3),
    }


def main():
    one({"Accept-Encoding": "gzip"})
    one({"Accept-Encoding": "identity"})
    runs = []
    for r in range(1, ROUNDS + 1):
        order = ("identity", "gzip") if r % 2 == 1 else ("gzip", "identity")
        for mode in order:
            runs.append(run(mode, r))
    summary = {"task": "T06871", "mode": "gzip-vs-identity", "runs": runs}
    for mode in ("identity", "gzip"):
        summary[f"{mode}_median"] = {
            "p95_ms": round(statistics.median([x["p95_ms"] for x in runs if x["mode"] == mode]), 1),
            "rps": round(statistics.median([x["rps"] for x in runs if x["mode"] == mode]), 1),
        }
    with open(f"{OUT_DIR}/gzip-vs-identity-summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
