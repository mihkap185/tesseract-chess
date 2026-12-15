#!/usr/bin/env python3
"""Give each puzzle a rating: the rating of the weakest Tesseract web level that finds the first
solution move with both of two noise seeds (levels are calibrated against Stockfish, see the site).
Longer solutions add a little. Usage: rate_puzzles.py ENGINE IN.jsonl OUT.jsonl"""
import json, random, subprocess, sys
ENGINE, IN, OUT = sys.argv[1:4]
ELO = {1: 900, 2: 1100, 3: 1200, 4: 1300, 5: 1500, 6: 1800, 7: 2200, 8: 2500, 9: 2700}
MS = {1: 700, 2: 700, 3: 800, 4: 900, 5: 1000, 6: 1000, 7: 1200, 8: 1500, 9: 2000}
p = subprocess.Popen([ENGINE], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
def send(s): p.stdin.write(s + "\n"); p.stdin.flush()
def best(fen, moves, level, seed):
    send(f"setoption name WebLevel value {level}"); send(f"setoption name NoiseSeed value {seed}")
    send("ucinewgame"); send(f"position fen {fen} moves {' '.join(moves)}"); send(f"go movetime {MS[level]}")
    while True:
        l = p.stdout.readline().strip()
        if l.startswith("bestmove"): return l.split()[1]
send("setoption name Hash value 16")
rng = random.Random(3)
with open(OUT, "w") as f:
    for line in open(IN):
        d = json.loads(line)
        want = d["moves"][1]
        found = None
        for lv in range(1, 10):
            if all(best(d["fen"], d["moves"][:1], lv, s) == want for s in (11, 29)):
                found = lv; break
        base = ELO[found] if found else 3000
        n_user = (len(d["moves"])) // 2
        d["rating"] = int(base - 150 + 90 * (n_user - 1) + rng.randint(-60, 60))
        f.write(json.dumps(d) + "\n")
send("quit")
