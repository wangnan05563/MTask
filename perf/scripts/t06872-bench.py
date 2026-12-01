"""T06872 Git 查询缓存 before/after 压测（同夹具同档位）。

before 腿用「skip 变化 + refresh=1」强制每请求走完整 git 取数（等价无缓存原始路径），
after 腿用同参数重复请求（真实前端交互：重复打开弹窗/并发刷新命中缓存）。
输出逐请求明细 CSV 与汇总 JSON，供 perf 报告引用。
"""
import csv
import json
import statistics
import threading
import time
import urllib.request

BASE = "http://127.0.0.1:39876/api/git/log"
OUT_DIR = r"d:\code\otherProjects\MTask\perf\out-20261201-t06872"
PROJECT = "t06872-project"
REQS = 120
CONC = 10


def one(url):
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(url, timeout=120) as r:
            json.load(r)
        return (time.perf_counter() - t0) * 1000, ""
    except Exception as e:  # noqa: BLE001 - 压测需要记录任一失败
        return (time.perf_counter() - t0) * 1000, str(e)


def run(label, url_for):
    rows = []
    lock = threading.Lock()

    def worker(start):
        for i in range(start, REQS, CONC):
            ms, err = one(url_for(i))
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
    summary = {
        "label": label,
        "requests": len(rows),
        "concurrency": CONC,
        "errors": sum(1 for r in rows if r[2]),
        "rps": round(len(rows) / total, 2),
        "p50_ms": round(statistics.median(lat), 3),
        "p95_ms": round(lat[min(len(lat) - 1, int(len(lat) * 0.95))], 3),
        "max_ms": round(max(lat), 3),
        "min_ms": round(min(lat), 3),
        "avg_ms": round(sum(lat) / len(lat), 3),
    }
    with open(f"{OUT_DIR}/{label}-requests.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["index", "latency_ms", "error"])
        w.writerows(sorted(rows))
    return summary


def main():
    # 预热：让 before 腿的首个请求不承担模块加载等一次性成本
    one(f"{BASE}?projectId={PROJECT}&limit=10&refresh=1")
    after = run("after", lambda i: f"{BASE}?projectId={PROJECT}&limit=10")
    before = run(
        "before",
        lambda i: f"{BASE}?projectId={PROJECT}&limit=10&skip={i % 100}&refresh=1",
    )
    summary = {
        "task": "T06872",
        "date": "2026-12-01",
        "instance": "isolated 39876 (server/dist)",
        "fixture": "temp git repo with 2 commits, project t06872-project",
        "note": "before uses skip variation + refresh=1 to force full git path; after uses identical params (cache hit path)",
        "runs": [before, after],
    }
    with open(f"{OUT_DIR}/summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
