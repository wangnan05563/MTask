"""T06871 gzip 实现 A/B（交错多轮）：同机同端点，old/new 交替跑 3 轮取中位数，
用于判断新实现（sync+2KB+ETag）是否相对 HEAD（sync+1KB）劣化，避免单轮方差误判。
"""
import csv
import gzip
import json
import statistics
import threading
import time
import urllib.request

OUT_DIR = r"d:\code\otherProjects\MTask\perf\out-20261201-t06871"
LEGS = {"old": 39871, "new": 39872}
PATH = "/api/tasks?limit=100"
REQS = 60
CONC = 15
ROUNDS = 3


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


def run(leg, round_no):
    url = f"http://127.0.0.1:{LEGS[leg]}{PATH}"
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
    lat = sorted(r[1] for r in rows)
    out = {
        "label": f"{leg}-r{round_no}",
        "leg": leg,
        "round": round_no,
        "requests": len(rows),
        "errors": sum(1 for r in rows if r[2]),
        "rps": round(len(rows) / total, 2),
        "p50_ms": round(statistics.median(lat), 3),
        "p95_ms": round(lat[min(len(lat) - 1, int(len(lat) * 0.95))], 3),
        "max_ms": round(max(lat), 3),
    }
    with open(f"{OUT_DIR}/interleave-{leg}-r{round_no}.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["index", "latency_ms", "error"])
        w.writerows(sorted(rows))
    return out


def main():
    for port in LEGS.values():
        one(f"http://127.0.0.1:{port}{PATH}")

    runs = []
    for r in range(1, ROUNDS + 1):
        order = ("old", "new") if r % 2 == 1 else ("new", "old")
        for leg in order:
            runs.append(run(leg, r))

    summary = {"task": "T06871", "mode": "interleaved", "rounds": ROUNDS, "runs": runs}
    for leg in LEGS:
        p95 = statistics.median([x["p95_ms"] for x in runs if x["leg"] == leg])
        rps = statistics.median([x["rps"] for x in runs if x["leg"] == leg])
        summary[f"{leg}_median"] = {"p95_ms": round(p95, 1), "rps": round(rps, 1)}
    with open(f"{OUT_DIR}/interleave-summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
