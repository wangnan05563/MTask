"""T06871 gzip 压缩实现 A/B（旧 gzipSync@1KB vs 新 异步gzip+2KB+ETag）。

C15 档（15 并发 × 120 请求），同一端点与同一份数据（两个隔离库副本），
两轮反向顺序（r1 old→new，r2 new→old）抵消进程预热与页缓存偏置。
两组都带 Accept-Encoding: gzip 并解压响应（模拟浏览器真实成本）。
"""
import csv
import gzip
import json
import statistics
import subprocess
import threading
import time
import urllib.request

OUT_DIR = r"d:\code\otherProjects\MTask\perf\out-20261201-t06871"
LEGS = {
    "old": {"port": 39871, "pid": 34716},
    "new": {"port": 39872, "pid": 3344},
}
PATH = "/api/tasks?limit=100"
REQS = 120
CONC = 15


def ws_mb(pid):
    out = subprocess.run(
        ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
        capture_output=True, text=True, encoding="gbk", errors="replace",
    ).stdout.strip()
    try:
        mem = out.split('","')[-1].strip('"').replace(" K", "").replace(",", "").strip()
        return round(int(mem) / 1024, 1)
    except Exception:
        return -1


def one(url):
    t0 = time.perf_counter()
    try:
        req = urllib.request.Request(url, headers={"Accept-Encoding": "gzip"})
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            if r.headers.get("Content-Encoding", "").lower() == "gzip":
                gzip.decompress(raw)
        return (time.perf_counter() - t0) * 1000, ""
    except Exception as e:  # noqa: BLE001
        return (time.perf_counter() - t0) * 1000, str(e)


def run(tag, leg, round_no):
    cfg = LEGS[leg]
    url = f"http://127.0.0.1:{cfg['port']}{PATH}"
    ws0 = ws_mb(cfg["pid"])
    rows = []
    lock = threading.Lock()

    def worker(start):
        for i in range(start, REQS, CONC):
            ms, err = one(url)
            with lock:
                rows.append((i, round(ms, 3), err))

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(CONC)]
    t0 = time.perf_counter()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    total = time.perf_counter() - t0
    ws1 = ws_mb(cfg["pid"])
    lat = sorted(r[1] for r in rows)
    label = f"{leg}-r{round_no}"
    summary = {
        "label": label,
        "leg": leg,
        "round": round_no,
        "requests": len(rows),
        "concurrency": CONC,
        "errors": sum(1 for r in rows if r[2]),
        "rps": round(len(rows) / total, 2),
        "p50_ms": round(statistics.median(lat), 3),
        "p95_ms": round(lat[min(len(lat) - 1, int(len(lat) * 0.95))], 3),
        "p99_ms": round(lat[min(len(lat) - 1, int(len(lat) * 0.99))], 3),
        "max_ms": round(max(lat), 3),
        "ws_before_mb": ws0,
        "ws_after_mb": ws1,
        "ws_delta_mb": round(ws1 - ws0, 1),
    }
    with open(f"{OUT_DIR}/{label}-requests.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["index", "latency_ms", "error"])
        w.writerows(sorted(rows))
    return summary


def main():
    for leg in LEGS:
        one(f"http://127.0.0.1:{LEGS[leg]['port']}{PATH}")  # 预热

    runs = []
    runs.append(run("ab", "old", 1))
    runs.append(run("ab", "new", 1))
    runs.append(run("ab", "new", 2))
    runs.append(run("ab", "old", 2))

    summary = {
        "task": "T06871",
        "date": "2026-12-01",
        "endpoint": PATH,
        "note": "old = HEAD gzipSync + 1KB threshold; new = async zlib.gzip + 2KB + ETag/304",
        "runs": runs,
    }
    with open(f"{OUT_DIR}/ab-summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
