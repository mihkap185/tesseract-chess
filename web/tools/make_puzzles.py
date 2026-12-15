#!/usr/bin/env python3
"""Make puzzles from Tesseract's own games.

Tesseract plays itself at weaker web levels (so mistakes happen). After every move a full-strength
Tesseract (MultiPV 2) checks the position: when the move just played threw away the game and the
other side now has exactly one clearly winning move, that position becomes a puzzle. The solution
continues while each of the solver's moves stays the only clearly winning one (up to 4 moves).

Output: JSON lines {"fen": <position before the mistake>, "moves": [mistake, s1, r1, s2, ...], "rating": n}
Usage: make_puzzles.py ENGINE GAMES SEED OUT
"""
import random, subprocess, sys, json

ENGINE, GAMES, SEED, OUT = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
rng = random.Random(SEED)
DEPTH = 12
WIN, GAP = 300, 250

class Engine:
    def __init__(self, opts):
        self.p = subprocess.Popen([ENGINE], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        for k, v in opts.items(): self.send(f"setoption name {k} value {v}")
        self.send("isready"); self.wait("readyok")
    def send(self, s): self.p.stdin.write(s + "\n"); self.p.stdin.flush()
    def wait(self, prefix):
        lines = []
        while True:
            l = self.p.stdout.readline()
            if not l: raise RuntimeError("engine died")
            l = l.strip(); lines.append(l)
            if l.startswith(prefix): return lines
    def go(self, moves, cmd):
        self.send("position startpos" + (" moves " + " ".join(moves) if moves else ""))
        self.send(cmd)
        return self.wait("bestmove")
    def fen(self, moves):
        self.send("position startpos" + (" moves " + " ".join(moves) if moves else ""))
        self.send("d")
        for l in self.wait("Fen:"):
            if l.startswith("Fen:"): return l[4:].strip()

def score(line):
    t = line.split()
    i = t.index("score")
    if t[i + 1] == "cp": return int(t[i + 2])
    m = int(t[i + 2]); return 100000 - abs(m) if m > 0 else -100000 + abs(m)

def analyse(eng, moves, multipv=2):
    """returns (lines, depth_found): lines = [(score, move)] best first at the final depth;
    depth_found = first depth from which the final best move stayed best."""
    eng.send(f"setoption name MultiPV value {multipv}")
    out = eng.go(moves, f"go depth {DEPTH}")
    best = out[-1].split()[1]
    if best == "0000": return [], 0
    final = {}
    firsts = []
    for l in out:
        if l.startswith("info depth") and " pv " in l:
            t = l.split(); d = int(t[t.index("depth") + 1])
            k = int(t[t.index("multipv") + 1]) if "multipv" in t else 1
            mv = l.split(" pv ")[1].split()[0]
            if k == 1: firsts.append((d, mv))
            if d == DEPTH or True: final[k] = (score(l), mv, d)
    lines = [final[k][:2] for k in sorted(final)]
    found = DEPTH
    for d, mv in reversed(firsts):
        if mv != best: break
        found = d
    return lines, found

def unique_win(lines):
    if not lines: return False
    if lines[0][0] < WIN: return False
    if len(lines) < 2: return False  # only one legal move: not a puzzle
    return lines[0][0] - lines[1][0] >= GAP and lines[1][0] < 1000

player = Engine({"Hash": 16})
judge = Engine({"Hash": 64})
puzzles = 0
with open(OUT, "w") as f:
    for g in range(GAMES):
        moves = []
        lvl = rng.choice([3, 4, 5, 6, 7])
        player.send(f"setoption name WebLevel value {lvl}")
        player.send(f"setoption name NoiseSeed value {rng.randrange(1 << 30)}")
        player.send("ucinewgame"); judge.send("ucinewgame")
        prev = None  # judge eval of the position before the last move, side-to-move view
        for ply in range(160):
            # opening variety: first plies from level 1 (very noisy)
            if ply < 6: player.send("setoption name WebLevel value 1")
            elif ply == 6: player.send(f"setoption name WebLevel value {lvl}")
            cur, _ = analyse(judge, moves)
            if not cur: break  # game over
            if prev is not None and ply >= 12:
                before = -prev  # eval before the mistake, from the solver's view
                if before <= 150 and unique_win(cur):
                    # build the solution line
                    sol, line, ok = [], moves[:], True
                    lines, found = cur, None
                    depths = []
                    for step in range(4):
                        if not unique_win(lines): break
                        if step == 0: _, found = analyse(judge, line)
                        s = lines[0][1]; sol.append(s); line.append(s)
                        if lines[0][0] >= 99000 and 100000 - lines[0][0] <= 1: break  # mate delivered
                        reply, _ = analyse(judge, line, 1)
                        if not reply: break
                        r = reply[0][1]
                        nxt, _ = analyse(judge, line + [r])
                        if not unique_win(nxt): break
                        sol.append(r); line.append(r); lines = nxt
                    if sol and len(sol) % 2 == 1:
                        n_user = (len(sol) + 1) // 2
                        rating = max(600, min(2700, 650 + 140 * found + 120 * (n_user - 1)))
                        fen = player.fen(moves[:-1])
                        f.write(json.dumps({"fen": fen, "moves": [moves[-1]] + sol, "rating": rating}) + "\n"); f.flush()
                        puzzles += 1
            prev = cur[0][0]
            out = player.go(moves, "go movetime 200")
            bm = out[-1].split()[1]
            if bm == "0000": break
            moves.append(bm)
        print(f"game {g + 1}/{GAMES} plies {len(moves)} puzzles {puzzles}", flush=True)
player.send("quit"); judge.send("quit")
