import json
import subprocess
import threading
import time
import urllib.request
import urllib.error

BASE = "http://127.0.0.1:39876/api/settings/export?tables=tasks"
OUT = r"d:\code\otherProjects\MTask\perf\out-20261201-t06873"


def sut_pid():
    out = subprocess.run(["netstat", "-ano"], capture_output=True, text=True, encoding="gbk", errors="replace").stdout
    for line in out.splitlines():
        if ":39876" in line and "LISTENING" in line:
            return int(line.split()[-1])
    return None


PID = sut_pid()


def ws_mb():
    o = subprocess.run(["tasklist", "/FI", f"PID eq {PID}", "/FO", "CSV", "/NH"], capture_output=True, text=True, encoding="gbk", errors="replace").stdout.strip()
    try:
        mem = o.split('","')[-1].strip('"').replace(" K", "").replace(",", "").strip()
        return round(int(mem) / 1024, 1)
    except Exception:
        return -1


class Sampler(threading.Thread):
    def __init__(self):
        super().__init__(daemon=True)
        self.stop_flag = False
        self.peak = ws_mb()

    def run(self):
        while not self.stop_flag:
            v = ws_mb()
            if v > self.peak:
                self.peak = v
            time.sleep(0.08)


def fetch(gzip_ok):
    req = urllib.request.Request(BASE, headers={"Accept-Encoding": "gzip" if gzip_ok else "identity"})
    total = 0
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=300) as r:
        while True:
            chunk = r.read(64 * 1024)
            if not chunk:
                break
            total += len(chunk)
    return round((time.perf_counter() - t0) * 1000, 1), total


def single(label, gzip_ok):
    base = ws_mb()
    s = Sampler()
    s.start()
    ms, wire = fetch(gzip_ok)
    s.stop_flag = True
    s.join()
    return {"label": label, "gzip": gzip_ok, "ms": ms, "wire_bytes": wire,
            "ws_before_mb": base, "ws_peak_mb": s.peak, "ws_delta_mb": round(s.peak - base, 1)}


def concurrent(n, gzip_ok=True):
    results = []
    lock = threading.Lock()

    def worker():
        try:
            req = urllib.request.Request(BASE, headers={"Accept-Encoding": "gzip" if gzip_ok else "identity"})
            t0 = time.perf_counter()
            with urllib.request.urlopen(req, timeout=300) as r:
                total = 0
                while True:
                    chunk = r.read(64 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                with lock:
                    results.append({"status": r.status, "ms": round((time.perf_counter() - t0) * 1000, 1), "wire": total})
        except urllib.error.HTTPError as e:
            with lock:
                body = e.read().decode("utf-8", "replace")[:120]
                results.append({"status": e.code, "retry_after": e.headers.get("Retry-After"), "body": body,
                                "ms": round((time.perf_counter() - t0) * 1000, 1)})
        except Exception as e:  # noqa: BLE001
            with lock:
                results.append({"status": "ERR", "error": str(e)[:120]})

    threads = [threading.Thread(target=worker) for _ in range(n)]
    t0 = time.perf_counter()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return {"concurrency": n, "total_ms": round((time.perf_counter() - t0) * 1000, 1), "results": results}


def main():
    # 预热
    fetch(True)
    single_gzip = single("single-gzip", True)
    single_identity = single("single-identity", False)
    conc = concurrent(8, True)
    summary = {
        "task": "T06873",
        "date": "2026-12-01",
        "endpoint": "/api/settings/export?tables=tasks",
        "fixture": "5000 tasks, description 1.5KB + handle_result 3KB (~22.5MB text)",
        "single": [single_gzip, single_identity],
        "concurrent": conc,
    }
    with open(f"{OUT}/export-resource-summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
