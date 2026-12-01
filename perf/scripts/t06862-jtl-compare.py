# -*- coding: utf-8 -*-
"""T06862 JTL 对比：同口径输出 n/rps/p50/p90/p95/p99/max/err 与 Top 端点耗时占比。"""
import csv
import sys
from collections import Counter, defaultdict


def analyze(path):
    rows = []
    with open(path, newline='', encoding='utf-8') as f:
        for r in csv.DictReader(f):
            try:
                elapsed = int(r['elapsed'])
            except (TypeError, ValueError):
                continue
            rows.append((r.get('label', ''), elapsed, r.get('responseCode', ''), int(r.get('timeStamp', 0))))
    n = len(rows)
    if not n:
        return None
    ts = [r[3] for r in rows]
    wall = (max(ts) - min(ts)) / 1000.0
    lat = sorted(r[1] for r in rows)

    def pct(p):
        idx = min(n - 1, max(0, int(round(p / 100.0 * n)) - 1))
        return lat[idx]

    err = sum(1 for r in rows if not (200 <= int(r[2] or 0) < 400))
    total_ms = sum(r[1] for r in rows)
    by_label = defaultdict(int)
    cnt = Counter()
    for label, elapsed, code, _ in rows:
        by_label[label] += elapsed
        cnt[label] += 1
    top = sorted(((t, l) for l, t in by_label.items()), reverse=True)[:12]
    return {
        'n': n, 'wall': wall, 'rps': n / wall if wall else 0, 'err': err,
        'p50': pct(50), 'p90': pct(90), 'p95': pct(95), 'p99': pct(99), 'max': lat[-1],
        'top': [(l, cnt[l], 100.0 * t / total_ms) for t, l in top],
    }


if __name__ == '__main__':
    for path in sys.argv[1:]:
        res = analyze(path)
        print('==', path)
        if not res:
            print('empty')
            continue
        print('n=%d wall=%.1fs rps=%.1f err=%d p50=%d p90=%d p95=%d p99=%d max=%d' % (
            res['n'], res['wall'], res['rps'], res['err'], res['p50'], res['p90'], res['p95'], res['p99'], res['max']))
        for label, c, share in res['top']:
            print('   %-24s n=%-6d total%%=%.1f' % (label, c, share))
