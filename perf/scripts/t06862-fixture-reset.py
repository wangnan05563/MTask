# -*- coding: utf-8 -*-
"""T06862 夹具重置：用 SQLite backup 从 data3 重建 data-t06862，保证 A/B 两轮初始状态一致。"""
import shutil
import sqlite3
from pathlib import Path

root = Path(r'D:/code/otherProjects/MTask/perf/sandbox')
src_db = root / 'data3' / 'mtask.db'
dst_dir = root / 'data-t06862'
dst_db = dst_dir / 'mtask.db'

if not src_db.exists():
    raise SystemExit(f'source fixture missing: {src_db}')

# 旧轮次残留的 -wal/-shm 必须先清掉，否则新库会与旧 WAL 头部错配
if dst_dir.exists():
    shutil.rmtree(dst_dir)
dst_dir.mkdir(parents=True)

src = sqlite3.connect(f'file:{src_db.as_posix()}?mode=ro', uri=True)
dst = sqlite3.connect(dst_db.as_posix())
src.backup(dst)
dst.close()
src.close()

conn = sqlite3.connect(f'file:{dst_db.as_posix()}?mode=ro', uri=True)
for table in ('plan_tasks', 'holidays', 'tasks', 'projects'):
    n = conn.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]
    print(f'{table}={n}')
print('affected_plan_rows(end>=2026-11-11)=',
      conn.execute("SELECT COUNT(*) FROM plan_tasks WHERE archived=0 AND (end_date IS NULL OR end_date >= '2026-11-11')").fetchone()[0])
conn.close()
print('fixture rebuilt at', dst_dir)
