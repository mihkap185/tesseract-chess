#!/usr/bin/env python3
"""Pack make_puzzles.py output (JSON lines) into site/data/puzzles.json: [[fen, "m0 m1 ...", rating], ...]
Duplicates (same position and solution) are dropped; puzzles are shuffled so ids don't follow game order."""
import json, random, sys
out, ins = sys.argv[1], sys.argv[2:]
seen, rows = set(), []
for p in ins:
    for line in open(p):
        line = line.strip()
        if not line: continue
        d = json.loads(line)
        key = (d["fen"].rsplit(" ", 2)[0], d["moves"][0], d["moves"][1])
        if key in seen: continue
        seen.add(key)
        rows.append([d["fen"], " ".join(d["moves"]), d["rating"]])
random.Random(7).shuffle(rows)
json.dump(rows, open(out, "w"), separators=(",", ":"))
rs = sorted(r[2] for r in rows)
print(f"{len(rows)} puzzles; rating min {rs[0]} median {rs[len(rs)//2]} max {rs[-1]}")
